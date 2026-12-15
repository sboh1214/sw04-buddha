import {
  matchLine,
  protectionAllowance,
  runsM15Rules,
  supplyCapsOf,
  type BookOrder,
  type BotBook,
  type SupplyCaps,
} from '@buddha/shared';
import { eq } from 'drizzle-orm';
import { enqueueAdminAlert } from './admin-alerts.js';
import type { Db } from './client.js';
import { burnAvailableMarketMakerPairs } from './market-maker-burn.js';
import { lockOrderHolders } from './contracts.js';
import { ledgerHeldMarketIds } from './ledger-held-markets.js';
import { readMarketMakerConfig } from './market-liquidity.js';
import { monitorMakerIncident } from './market-maker-alerts.js';
import { readMarketMakerRiskSnapshot, type MarketMakerRiskSnapshot } from './market-maker-risk.js';
import { readMarketMakerRuntime, requestMarketMakerRefresh } from './market-maker-runtime.js';
import { cancelOrder } from './order-cancel.js';
import { executableBookAt, readLiveBook } from './orders.js';
import { marketMakerProtectionEvents as events, markets } from './schema/index.js';
import { clockTimestamp, lockMarket } from './tx-helpers.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type MarketMakerProtectionInput = Pick<
  typeof events.$inferInsert,
  'marketId' | 'reason' | 'liquidityVersion' | 'controlGeneration'
> & { incomingOrderId?: string };
export type MarketMakerProtectionResult =
  | {
      outcome: 'entered';
      generation: bigint;
      bookChanged: boolean;
      cancelledOrderIds: string[];
      enteredAt: Date;
      expiredOrderIds: string[];
    }
  | {
      outcome: 'unchanged';
      reason:
        | 'not_trading'
        | 'ledger_hold'
        | 'stale'
        | 'unmarked'
        | 'inactive'
        | 'protected'
        | 'unavailable';
    };

/** Keep whole bot remainders by effective price/time priority. A YES bid
 * and a NO ask consume the same allowance. The caller has removed elapsed
 * quotes and validated every raw lock, including those pending expiry. */
function protectionKeep(
  executable: readonly BookOrder[],
  holdings: BotBook,
  caps: SupplyCaps | null,
) {
  const { direction, qty } = protectionAllowance(holdings, caps);
  const keep = new Set<string>();
  if (direction === null) return keep;
  const outcome = direction === 'yesBids' ? 'NO' : 'YES';
  let room = qty;
  const botOrders = executable.filter((order) => !order.owner.human);
  for (const { order } of matchLine(botOrders, outcome, 'buy')) {
    if (order.remainingQty > room) continue;
    keep.add(order.id);
    room -= order.remainingQty;
  }
  return keep;
}

/** #419. Model the same transition as the tick at the caller's DB instant.
 * A removed remainder cannot reserve room ahead of a better order in the
 * matching projection. Actual cancellations still belong to entry at commit. */
export function pendingProtection<T extends BookOrder>(
  executable: readonly T[],
  snapshot: Extract<MarketMakerRiskSnapshot, { kind: 'ready' }>,
  timer: { deadline: number | null; supplyCaps: SupplyCaps | null } | null,
  at: Date | undefined,
) {
  if (timer?.deadline == null || !at || at.getTime() < timer.deadline) return null;
  const keep = protectionKeep(executable, snapshot.book, timer.supplyCaps);
  const discard = new Set(
    snapshot.liveOrders.filter(({ id }) => !keep.has(id)).map(({ id }) => id),
  );
  return {
    book: executable.filter((order) => order.owner.human || keep.has(order.id)),
    risk: {
      book: snapshot.book,
      limits: snapshot.limits,
      decreaseOnly: true,
      supplyCaps: timer.supplyCaps,
    },
    discard,
  };
}

/** #417. Signal sources invoke this inside their transaction. A refresh or
 * runtime control cannot clear the protection event. Publish the changed
 * book and enqueue the returned generation only after the caller commits. */
export async function enterMarketMakerProtection(
  tx: Tx,
  input: MarketMakerProtectionInput,
  /** A fill must not re-admit an order already excluded at the deadline. */
  discard?: ReadonlySet<string>,
): Promise<MarketMakerProtectionResult> {
  await lockMarket(tx, input.marketId);
  const [market] = await tx
    .select({ id: markets.id, status: markets.status, closeAt: markets.closeAt })
    .from(markets)
    .where(eq(markets.id, input.marketId))
    .for('update');
  if (market?.status !== 'open') return { outcome: 'unchanged', reason: 'not_trading' };
  const marketId = market.id;
  const config = await readMarketMakerConfig(tx, marketId);
  if (!config || !runsM15Rules(config)) return { outcome: 'unchanged', reason: 'unmarked' };
  const runtime = await readMarketMakerRuntime(tx, marketId);
  if (!runtime?.desiredEnabled) return { outcome: 'unchanged', reason: 'inactive' };
  if (
    config.version !== input.liquidityVersion ||
    runtime.controlGeneration !== input.controlGeneration
  )
    return { outcome: 'unchanged', reason: 'stale' };
  if ((await ledgerHeldMarketIds(tx, [marketId])).has(marketId))
    return { outcome: 'unchanged', reason: 'ledger_hold' };
  const book = await readLiveBook(tx, marketId);
  const snapshot = await readMarketMakerRiskSnapshot(tx, marketId, book);
  if (snapshot.kind !== 'ready') return { outcome: 'unchanged', reason: 'unavailable' };
  if (snapshot.decreaseOnly) return { outcome: 'unchanged', reason: 'protected' };
  const { ownerId } = snapshot;
  await lockOrderHolders(tx, marketId, [ownerId]);
  const at = await clockTimestamp(tx);
  if (market.closeAt <= at) return { outcome: 'unchanged', reason: 'not_trading' };

  const live = book.filter((order) => order.owner.id === ownerId);
  const keep = protectionKeep(
    executableBookAt(live, at).filter((order) => !discard?.has(order.id)),
    snapshot.book,
    supplyCapsOf(config),
  );
  const cancelledOrderIds: string[] = [];
  const expiredOrderIds: string[] = [];
  for (const order of live) {
    if (keep.has(order.id)) continue;
    const result = await cancelOrder(tx, { ownerId, orderId: order.id, reason: 'by_owner' });
    if (result.kind !== 'cancelled')
      throw new Error('MM protection could not remove an unsafe order');
    if (result.order.status === 'expired') expiredOrderIds.push(order.id);
    else cancelledOrderIds.push(order.id);
  }
  const [event] = await tx
    .insert(events)
    .values({
      marketId,
      reason: input.reason,
      liquidityVersion: config.version,
      controlGeneration: runtime.controlGeneration,
      state: 'protected',
      // Older quotes withdrawn alongside this intake were already posted.
      unpostedOrderId:
        input.incomingOrderId &&
        (cancelledOrderIds.includes(input.incomingOrderId) ||
          expiredOrderIds.includes(input.incomingOrderId))
          ? input.incomingOrderId
          : null,
      createdAt: at,
    })
    .returning({ id: events.id });
  if (cancelledOrderIds.length + expiredOrderIds.length > 0)
    await burnAvailableMarketMakerPairs(tx, marketId, `protection:${event!.id}`);
  const refresh = await requestMarketMakerRefresh(tx, marketId);
  if (!refresh) throw new Error('MM protection lost its runtime');
  // #450. Every path, including a failed trial, converges on this immutable
  // transition. A repeated signal while protected never reaches the outbox.
  const eventId = String(event!.id);
  await monitorMakerIncident(tx, async (savepoint) => {
    await enqueueAdminAlert(savepoint, {
      type: 'market_maker_protection',
      eventKey: `market:${marketId}:protection:${eventId}`,
      urgency: 'urgent',
      params: { marketId, eventId, reason: input.reason },
    });
  });
  return {
    outcome: 'entered',
    enteredAt: at,
    generation: refresh.generation,
    bookChanged: cancelledOrderIds.length + expiredOrderIds.length > 0,
    expiredOrderIds,
    cancelledOrderIds,
  };
}
