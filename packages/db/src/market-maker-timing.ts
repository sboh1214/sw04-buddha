import { and, eq, inArray, sql } from 'drizzle-orm';
import { marketMakerAccountId } from './account-types.js';
import type { Db } from './client.js';
import { ledgerHeldMarketSql } from './ledger-held-markets.js';
import { assertMarketMakerControlAdmin, MarketMakerControlError } from './market-maker-control.js';
import { readMarketMakerRiskSnapshot } from './market-maker-risk.js';
import { requestMarketMakerRefresh } from './market-maker-runtime.js';
import { prepareMakerOrderStop } from './order-cancel.js';
import { runMarketReconciliation } from './reconciliation-audit.js';
import {
  marketLiquidityVersions as versions,
  marketMakerRuntime as runtime,
  markets,
  orders,
} from './schema/index.js';
import { clockTimestamp, lockMarkets } from './tx-helpers.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
const timingLock = Symbol('maker timing');
export interface LockedMakerTimingMarkets {
  readonly [timingLock]: Tx;
  readonly marketIds: readonly string[];
}
export interface MakerTimingRefresh {
  marketId: string;
  generation: bigint;
  bookChanged: boolean;
}
const markedTrading = and(eq(versions.m15Rules, true), inArray(markets.status, ['open', 'paused']));
const currentVersion = and(
  eq(versions.marketId, markets.id),
  eq(versions.version, markets.currentLiquidityVersion),
);

/** #426. Take before role, release setting and approval locks. Drain active
 * cycles and renewals before taking market advisory keys in hash order.
 * An opening that commits after the scan cannot have a live quote: its
 * first cycle waits behind the same supply lock and sees the new policy.
 * A standalone maker intake uses a nonblocking shared lock after lockMarket.
 */
export async function lockMakerTimingMarkets(tx: Tx): Promise<LockedMakerTimingMarkets> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('buddha:bot_supply'), 1)`);
  const rows = await tx
    .select({ id: markets.id })
    .from(markets)
    .innerJoin(versions, currentVersion)
    .where(markedTrading);
  const marketIds = rows.map(({ id }) => id);
  await lockMarkets(tx, marketIds, { batch: true });
  return { [timingLock]: tx, marketIds };
}

/** Call only for an effective timing change, in the transaction that will
 * write the new release setting. A refusal rolls back every affected book.
 * Preserve each bot's control generation, enabled state and trial policy.
 * The caller publishes and enqueues the returned work only after commit.
 */
export async function reconcileMakerTimingMarkets(
  tx: Tx,
  locked: LockedMakerTimingMarkets,
  adminId: string,
): Promise<MakerTimingRefresh[]> {
  if (locked[timingLock] !== tx)
    throw new Error('Maker timing locks belong to another transaction');
  await assertMarketMakerControlAdmin(tx, adminId);
  if (!locked.marketIds.length) return [];
  const owner = await marketMakerAccountId(tx);
  // Re-read both membership and live orders after all lock waits. An order
  // already past its expiry still has a lock until the batch expires it.
  const rows = await tx
    .select({
      marketId: markets.id,
      status: markets.status,
      closeAt: markets.closeAt,
      enabled: runtime.desiredEnabled,
      held: ledgerHeldMarketSql(markets.id),
      hasOrders: sql<boolean>`EXISTS (SELECT 1 FROM ${orders} o
      WHERE o.market_id=${markets.id} AND o.user_id=${owner} AND o.status IN ('open','partially_filled'))`,
    })
    .from(markets)
    .innerJoin(versions, currentVersion)
    .leftJoin(runtime, eq(runtime.marketId, markets.id))
    .where(and(markedTrading, inArray(markets.id, [...locked.marketIds])))
    .orderBy(markets.id);
  const targets: string[] = [];
  let expectedOrders = 0;
  const now = await clockTimestamp(tx);
  for (const row of rows) {
    const { marketId } = row;
    // Empty inactive markets need no replacement. A later resume requests
    // a fresh cycle. Still drain live orders even if trading has since paused.
    if (
      !row.hasOrders &&
      (row.held || row.status !== 'open' || row.closeAt <= now || row.enabled === false)
    )
      continue;
    if (row.held) throw new MarketMakerControlError('held');
    if (row.enabled === null) throw new MarketMakerControlError('assets');
    const risk = await readMarketMakerRiskSnapshot(tx, marketId);
    if (risk.kind !== 'ready') throw new MarketMakerControlError('assets');
    const { rows: evidence } = await tx.execute<{ valid: boolean }>(
      sql`SELECT public.market_maker_control_assets_valid(${marketId}::uuid) AS valid`,
    );
    if (!evidence[0]?.valid) throw new MarketMakerControlError('assets');
    targets.push(marketId);
    expectedOrders += risk.liveOrders.length;
  }
  if (!targets.length) return [];

  // Release every remaining bid and ask in one batch before any market
  // audit. An incomplete release or newly held book aborts the whole change.
  const endOrders = await prepareMakerOrderStop(tx, targets);
  const released = await endOrders(await clockTimestamp(tx));
  if (released.heldMarkets) throw new MarketMakerControlError('held');
  if (released.cancelledOrders !== expectedOrders) throw new MarketMakerControlError('assets');
  const changed = new Set(released.changedMarketIds);
  const updates: MakerTimingRefresh[] = [];
  for (const marketId of targets) {
    const checked = await runMarketReconciliation(tx, marketId, {
      source: 'manual',
      actorId: adminId,
    });
    if (!checked.result.passed || checked.hold || checked.systemPause !== null)
      throw new MarketMakerControlError('reconciliation');
    const refresh = await requestMarketMakerRefresh(tx, marketId);
    if (!refresh) throw new MarketMakerControlError('assets');
    updates.push({
      marketId,
      generation: refresh.generation,
      bookChanged: changed.has(marketId),
    });
  }
  return updates;
}
