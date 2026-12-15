import { and, eq, inArray, sql, not } from 'drizzle-orm';
import { marketMakerAccountId, isHumanAccountTypeSql } from './account-types.js';
import type { Db } from './client.js';
import { ledgerHeldMarketSql } from './ledger-held-markets.js';
import { assertMarketMakerControlAdmin, MarketMakerControlError } from './market-maker-control.js';
import { marketMakerRiskOf, makerCapital } from './market-maker-risk.js';
import { currentTrialPolicySql, trialConstraints } from './market-maker-trial-risk.js';
import { liveBookOrderOf, liveBookRows } from './orders.js';
import { prepareMakerOrderStop } from './order-cancel.js';
import { reconcileTradingBatch } from './reconciliation-audit.js';
import {
  marketLiquidityVersions as versions,
  marketMakerRuntime as runtime,
  markets,
  orders,
  balances,
  ledgerAccounts,
  positions,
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
    targets.push(marketId);
  }
  if (!targets.length) return [];
  if (!owner) throw new MarketMakerControlError('assets');
  const expectedOrders = await preflight(tx, targets, owner);

  // Release every remaining bid and ask in one batch before any market
  // audit. An incomplete release or newly held book aborts the whole change.
  const endOrders = await prepareMakerOrderStop(tx, targets);
  const released = await endOrders(await clockTimestamp(tx));
  if (released.heldMarkets) throw new MarketMakerControlError('held');
  if (released.cancelledOrders !== expectedOrders) throw new MarketMakerControlError('assets');
  const changed = new Set(released.changedMarketIds);
  if (!(await reconcileTradingBatch(tx, targets, adminId)))
    throw new MarketMakerControlError('reconciliation');
  // Same urgent refresh as requestMarketMakerRefresh. Market locks already
  // cover all targets, and the returned rows must cover exactly that set.
  const refreshed = await tx
    .update(runtime)
    .set({
      generation: sql`${runtime.generation} + 1`,
      updatedAt: await clockTimestamp(tx),
      normalDueAt: null,
    })
    .where(inArray(runtime.marketId, targets))
    .returning({ marketId: runtime.marketId, generation: runtime.generation });
  if (refreshed.length !== targets.length) throw new MarketMakerControlError('assets');
  const generations = new Map(refreshed.map((row) => [row.marketId, row.generation]));
  return targets.map((marketId) => ({
    marketId,
    generation: generations.get(marketId)!,
    bookChanged: changed.has(marketId),
  }));
}

/** Read the same facts as the individual risk snapshot under the batch
 * locks. Include expired orders and every non-human account, so a wrong
 * owner or an unreleased lock still vetoes the entire change. */
async function preflight(tx: Tx, targets: string[], owner: string) {
  const funds = ledgerAccounts;
  const capital = makerCapital(tx, targets).as('capital');
  const rows = await tx
    .select({
      id: markets.id,
      valid: sql<boolean>`public.market_maker_control_assets_valid(${markets.id})`,
      config: versions,
      policy: currentTrialPolicySql(markets.id),
      account: { id: funds.id, ownerId: funds.ownerId },
      balance: balances,
      capital: { invested: capital.invested, recovered: capital.recovered },
    })
    .from(markets)
    .innerJoin(versions, currentVersion)
    .leftJoin(funds, and(eq(funds.marketId, markets.id), eq(funds.kind, 'market_maker_funds')))
    .leftJoin(balances, eq(balances.accountId, funds.id))
    .leftJoin(capital, eq(capital.marketId, markets.id))
    .where(inArray(markets.id, targets));
  if (rows.length !== targets.length || rows.some((row) => !row.valid))
    throw new MarketMakerControlError('assets');
  const holdings = Map.groupBy(
    await tx
      .select()
      .from(positions)
      .where(and(inArray(positions.marketId, targets), eq(positions.userId, owner))),
    (p) => p.marketId,
  );
  const live = liveBookRows(tx, targets).as('live');
  const books = Map.groupBy(
    await tx
      .select()
      .from(live)
      .where(not(isHumanAccountTypeSql(live.accountType)))
      .orderBy(live.arrival),
    (r) => r.marketId,
  );
  for (const row of rows) {
    const risk = await marketMakerRiskOf({
      marketId: row.id,
      config: row.config,
      ...trialConstraints(row.config, row.policy),
      ownerId: owner,
      funds: row.account,
      book: (books.get(row.id) ?? []).map(liveBookOrderOf),
      holdings: () => holdings.get(row.id) ?? [],
      balance: () => row.balance ?? undefined,
      capital: () => row.capital ?? undefined,
    });
    if (risk.kind !== 'ready') throw new MarketMakerControlError('assets');
  }
  return Array.from(books.values()).reduce((sum, orders) => sum + orders.length, 0);
}
