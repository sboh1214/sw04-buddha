import {
  CONTRACT_TERMS,
  RELEASE_SETTINGS,
  marketMakerPlanReservation,
  reservedPnl,
  planMarketMakerQuotes,
  worstLoss,
  type BotOrder,
  type MarketMakerPlanInput,
  type ReleaseSettingsRegistry,
} from '@buddha/shared';
import { sql } from 'drizzle-orm';
import type { Db } from './client.js';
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
 * transaction. The next reader reconstructs missing entries. An unchanged
 * cycle need not rewrite them. */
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
 * not an intermediate state in which old quotes have already been removed.
 * A limit withdrawn since the settings were read leaves no room at all. */
async function allowance(
  tx: Tx,
  registry: ReleaseSettingsRegistry,
  snapshot: Assets,
  before: bigint,
  requested: bigint,
) {
  if (requested <= before) return { ceiling: before, lossBudget: null, constrained: null };
  const { lossBudget, reservedLimit } = await lockMarketMakerLimits(tx, registry);
  if (lossBudget === null || reservedLimit === null)
    return { ceiling: before, lossBudget, constrained: 'risk_settings_missing' as const };
  let ceiling = requested;
  let constrained: 'loss_budget_limit' | 'reservation_limit' | 'reservation_unavailable' | null =
    null;
  const other = await otherReservedLoss(tx, snapshot.marketId, snapshot.ownerId);
  const free = other === null ? before : reservedLimit - other;
  if (free < ceiling) {
    ceiling = free > before ? free : before;
    constrained = other === null ? 'reservation_unavailable' : 'reservation_limit';
  }
  const room = await lossBudgetRoom(tx, lossBudget, { marketId: snapshot.marketId, before });
  if (room === null) {
    ceiling = before;
    constrained = 'reservation_unavailable';
  } else if (
    before + room < requested &&
    before + room <= ceiling &&
    constrained !== 'reservation_unavailable'
  ) {
    ceiling = before + room;
    constrained = 'loss_budget_limit';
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

/** Standalone bot intake follows the same budget. The bot posts limit GTC
 * orders only, so the whole quantity can rest at its limit. Human orders
 * consume only risk already reserved by resting bot orders. */
export async function prepareBotReservation(
  tx: Tx,
  snapshot: Assets,
  order: BotOrder,
  cycle?: CycleReservation,
  registry: ReleaseSettingsRegistry = RELEASE_SETTINGS,
) {
  const before = currentReservation(snapshot);
  const requested = worstLoss(
    reservedPnl(snapshot.book, [...snapshot.liveOrders, order], CONTRACT_TERMS),
  );
  if (cycle !== undefined) {
    if (cycle[authorization] !== tx || cycle.marketId !== snapshot.marketId)
      throw new Error('Different transaction or market for MM reservation');
    return { lossBudget: null, accepted: requested <= cycle.ceiling };
  }
  const { ceiling, lossBudget } = await allowance(tx, registry, snapshot, before, requested);
  return { lossBudget, accepted: requested <= ceiling };
}
