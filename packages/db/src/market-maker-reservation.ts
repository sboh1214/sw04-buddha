import {
  CONTRACT_TERMS,
  MARKET_MAKER_MAX_RESERVED_LOSS_COIN_SETTING as limit,
  RELEASE_SETTINGS,
  marketMakerPlanReservation,
  reservedPnl,
  runsM15Rules,
  planMarketMakerQuotes,
  worstLoss,
  type OrderTerms,
  type MarketMakerPlanInput,
  type ReleaseSettingsRegistry,
} from '@buddha/shared';
import { sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { readMarketMakerConfig } from './market-liquidity.js';
import type { MarketMakerRiskSnapshot } from './market-maker-risk.js';
import { otherReservedLoss } from './market-maker-reservation-total.js';
import { getReleaseSetting } from './release-settings.js';
import { marketMakerReservations } from './schema/index.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Assets = Extract<MarketMakerRiskSnapshot, { kind: 'ready' }>;

export function currentReservation(snapshot: Assets): bigint {
  return worstLoss(reservedPnl(snapshot.book, snapshot.liveOrders, CONTRACT_TERMS));
}

/** The market lock protects the facts used here. Other changes (including
 * a human filling a resting order) invalidate the cache in the writer's
 * transaction. The next reader reconstructs missing entries, even legacy
 * markets that have no runtime. An unchanged cycle need not rewrite them. */
export async function storeMarketMakerReservation(tx: Tx, snapshot: Assets) {
  const reservedWorstLossCoin = currentReservation(snapshot);
  await tx
    .insert(marketMakerReservations)
    .values({ marketId: snapshot.marketId, reservedWorstLossCoin })
    .onConflictDoUpdate({
      target: marketMakerReservations.marketId,
      set: { reservedWorstLossCoin },
      setWhere: sql`${marketMakerReservations.reservedWorstLossCoin} <> ${reservedWorstLossCoin.toString()}`,
    });
}

// Only an entire cycle can preauthorize a sequence of order placements.
// Bind its allowance to the same market and transaction until commit.
const authorization = Symbol('cycle reservation');
export interface CycleReservation {
  readonly [authorization]: Tx;
  readonly marketId: string;
  readonly ceiling: bigint;
}

/** #414. Called after locking all holders for this market. A cycle may
 * release reservations without waiting, even if the limit has been lowered.
 * Other markets see the OLD (at least as large) committed reservation until
 * this transaction ends. Replacement is judged against the pre-cycle book,
 * not an intermediate state in which old quotes have already been removed. */
async function allowance(
  tx: Tx,
  registry: ReleaseSettingsRegistry,
  snapshot: Assets,
  before: bigint,
  requested: bigint,
  marked: boolean,
): Promise<bigint | null> {
  if (requested <= before) return before;
  if (!registry.has(limit.key)) return requested;

  // Pin the decision, even when no row exists yet, against settings changes.
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock_shared(hashtext(${`release_setting:${limit.key}`}::text))`,
  );
  const cap = await getReleaseSetting(tx, registry, limit);
  if (cap.status === 'undecided') return requested;

  // Serialize all growth, including the legacy quotes that a marked market
  // counts but may not restrict (ADR-0215 I-13). Never take another market's
  // lock. Read the total in a NEW statement after the preceding commit.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('buddha:market-maker-reservations'))`);
  if (!marked) return requested;
  const other = await otherReservedLoss(tx, snapshot.marketId, snapshot.ownerId);
  if (other === null) return null;
  const room = BigInt(cap.value) - other;
  return room > before ? room : before;
}

export async function admitMarketMakerPlan(
  tx: Tx,
  registry: ReleaseSettingsRegistry,
  snapshot: Assets,
  before: bigint,
  input: MarketMakerPlanInput,
) {
  const { plan } = planMarketMakerQuotes(input);
  const requested = marketMakerPlanReservation(plan, snapshot.book, CONTRACT_TERMS);
  const available = await allowance(tx, registry, snapshot, before, requested, input.m15Rules);
  const ceiling = available ?? before;
  const target =
    requested <= ceiling
      ? plan
      : planMarketMakerQuotes({ ...input, maxReservedLossCoin: ceiling }).plan;
  const reservation: CycleReservation = {
    [authorization]: tx,
    marketId: snapshot.marketId,
    ceiling,
  };
  const constrained =
    available === null
      ? 'reservation_unavailable'
      : requested > ceiling
        ? 'reservation_limit'
        : null;
  return { target, reservation, constrained };
}

/** Standalone bot intake follows the same budget. A fill at the limit or
 * better cannot be worse than reserving the entire order at its limit.
 * For a budget IOC the full budget bounds the extra loss. Human orders
 * consume only risk already reserved by resting bot orders. */
export async function prepareBotReservation(
  tx: Tx,
  snapshot: Assets,
  order: OrderTerms,
  cycle?: CycleReservation,
  registry: ReleaseSettingsRegistry = RELEASE_SETTINGS,
) {
  const before = currentReservation(snapshot);
  const exposure = (priceCoin: number) =>
    order.qty === null
      ? before + order.budgetCoin!
      : worstLoss(
          reservedPnl(
            snapshot.book,
            [
              ...snapshot.liveOrders,
              {
                outcome: order.outcome,
                side: order.side,
                priceCoin,
                qty: order.qty,
              },
            ],
            CONTRACT_TERMS,
          ),
        );
  // On a timed book the final IOC reference is known only AFTER waiting.
  // The human-only protected limit bounds the need for a lock. Judge
  // admission at the protected price actually used for the asset lock.
  const requested = exposure(order.limitPriceCoin);
  let ceiling = before;
  if (cycle !== undefined) {
    if (cycle[authorization] !== tx || cycle.marketId !== snapshot.marketId)
      throw new Error('Different transaction or market for MM reservation');
    ceiling = cycle.ceiling;
  } else if (requested > before) {
    const marked = runsM15Rules(await readMarketMakerConfig(tx, snapshot.marketId));
    ceiling = (await allowance(tx, registry, snapshot, before, requested, marked)) ?? before;
  }
  return {
    accepts: (protectedPrice: number) =>
      (protectedPrice === order.limitPriceCoin ? requested : exposure(protectedPrice)) <= ceiling,
  };
}
