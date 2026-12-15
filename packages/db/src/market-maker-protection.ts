import { matchLine, protectionAllowance, runsM15Rules, supplyCapsOf } from '@buddha/shared';
import { eq } from 'drizzle-orm';
import type { Db } from './client.js';
import { lockOrderHolders } from './contracts.js';
import { ledgerHeldMarketIds } from './ledger-held-markets.js';
import { readMarketMakerConfig } from './market-liquidity.js';
import { readMarketMakerRiskSnapshot } from './market-maker-risk.js';
import { readMarketMakerRuntime, requestMarketMakerRefresh } from './market-maker-runtime.js';
import { cancelOrder } from './order-cancel.js';
import { executableBookAt, readLiveBook } from './orders.js';
import { marketMakerProtectionEvents as events, markets } from './schema/index.js';
import { clockTimestamp, lockMarket } from './tx-helpers.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type MarketMakerProtectionInput = Pick<
  typeof events.$inferInsert,
  'marketId' | 'reason' | 'liquidityVersion' | 'controlGeneration'
>;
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

/** #417. Signal sources invoke this inside their transaction. A refresh or
 * runtime control cannot clear the protection event. Publish the changed
 * book and enqueue the returned generation only after the caller commits. */
export async function enterMarketMakerProtection(
  tx: Tx,
  input: MarketMakerProtectionInput,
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

  // Walk the single effective bid side in execution order. A YES bid and
  // NO ask consume the same allowance. Never resize a resting order in
  // place or let a mixed remainder carry the book across neutral.
  const allowance = protectionAllowance(snapshot.book, supplyCapsOf(config));
  const live = book.filter((order) => order.owner.id === ownerId);
  const keep = new Set<string>();
  if (allowance.direction !== null) {
    // The opposite buy line combines direct asks and complementary bids.
    const outcome = allowance.direction === 'yesBids' ? 'NO' : 'YES';
    let room = allowance.qty;
    for (const { order } of matchLine(executableBookAt(live, at), outcome, 'buy')) {
      if (order.remainingQty <= room) {
        keep.add(order.id);
        room -= order.remainingQty;
      }
    }
  }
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
  await tx.insert(events).values({
    marketId,
    reason: input.reason,
    liquidityVersion: config.version,
    controlGeneration: runtime.controlGeneration,
    state: 'protected',
    createdAt: at,
  });
  const refresh = await requestMarketMakerRefresh(tx, marketId);
  if (!refresh) throw new Error('MM protection lost its runtime');
  return {
    outcome: 'entered',
    enteredAt: at,
    generation: refresh.generation,
    bookChanged: cancelledOrderIds.length + expiredOrderIds.length > 0,
    expiredOrderIds,
    cancelledOrderIds,
  };
}
