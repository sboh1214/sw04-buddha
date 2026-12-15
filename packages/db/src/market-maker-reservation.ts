import {
  CONTRACT_TERMS,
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
import { lockMarketMakerLimits, lossBudgetRoom } from './market-maker-loss-budget.js';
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
) {
  if (requested <= before) return { ceiling: before, lossBudget: null, constrained: null };
  const { lossBudget, reservedLimit } = await lockMarketMakerLimits(tx, registry, true);
  // Legacy markets participate in both totals and can exhaust a budget,
  // but only marked quotes are constrained (ADR-0215 I-13).
  let ceiling = requested;
  let constrained: 'loss_budget_limit' | 'reservation_limit' | 'reservation_unavailable' | null =
    null;
  if (marked && reservedLimit !== null) {
    const other = await otherReservedLoss(tx, snapshot.marketId, snapshot.ownerId);
    const room = other === null ? before : reservedLimit - other;
    if (room < ceiling) {
      ceiling = room > before ? room : before;
      constrained = other === null ? 'reservation_unavailable' : 'reservation_limit';
    }
  }
  if (lossBudget !== null) {
    const room = await lossBudgetRoom(tx, lossBudget, { marketId: snapshot.marketId, before });
    if (marked && room === null) {
      ceiling = before;
      constrained = 'reservation_unavailable';
    } else if (
      marked &&
      room !== null &&
      before + room < requested &&
      before + room <= ceiling &&
      constrained !== 'reservation_unavailable'
    ) {
      ceiling = before + room;
      constrained = 'loss_budget_limit';
    }
  }
  return { ceiling, lossBudget, constrained };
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
  const { ceiling, lossBudget, constrained } = await allowance(
    tx,
    registry,
    snapshot,
    before,
    requested,
    input.m15Rules,
  );
  const target =
    requested <= ceiling
      ? plan
      : planMarketMakerQuotes({ ...input, maxReservedLossCoin: ceiling }).plan;
  const reservation: CycleReservation = {
    [authorization]: tx,
    marketId: snapshot.marketId,
    ceiling,
  };
  return { target, reservation, constrained, lossBudget };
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
  let lossBudget: bigint | null = null;
  if (cycle !== undefined) {
    if (cycle[authorization] !== tx || cycle.marketId !== snapshot.marketId)
      throw new Error('Different transaction or market for MM reservation');
    ceiling = cycle.ceiling;
  } else if (requested > before) {
    const marked = runsM15Rules(await readMarketMakerConfig(tx, snapshot.marketId));
    ({ ceiling, lossBudget } = await allowance(tx, registry, snapshot, before, requested, marked));
  }
  return {
    lossBudget,
    accepts: (protectedPrice: number) =>
      (protectedPrice === order.limitPriceCoin ? requested : exposure(protectedPrice)) <= ceiling,
  };
}
