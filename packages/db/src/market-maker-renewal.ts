import {
  LIVE_ORDER_STATUSES,
  reconcileBotQuotes,
  ORDER_ACCEPTING_SETTING,
  RELEASE_SETTINGS,
  isOrderIntakeOpen,
  trialLiveQty,
  type MarketMakerSettings,
} from '@buddha/shared';
import { and, asc, eq, gt, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { marketMakerAccountId } from './account-types.js';
import type { Db } from './client.js';
import { lockOrderHolders } from './contracts.js';
import { ledgerHeldMarketSql } from './ledger-held-markets.js';
import { trialExpansionSignal } from './market-maker-protection-signals.js';
import { currentMakerPlan, readMarketMakerSettings } from './market-maker-settings.js';
import { readMarketMakerRiskWithConfig } from './market-maker-risk.js';
import { getReleaseSetting } from './release-settings.js';
import { marketMakerRuntime as runtime, markets, orders, releaseSettings } from './schema/index.js';
import { TransactionBusyError } from './transaction-retry.js';
import { clockTimestamp, lockMarkets } from './tx-helpers.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Reader = Pick<Db, 'select'>;
type Timing = Pick<MarketMakerSettings, 'ttlSeconds' | 'renewSeconds'>;

/** The settings of a bot that may quote now: every required value decided and intake open. */
async function quotingSettings(executor: Db | Tx): Promise<MarketMakerSettings | null> {
  if (
    !isOrderIntakeOpen(await getReleaseSetting(executor, RELEASE_SETTINGS, ORDER_ACCEPTING_SETTING))
  )
    return null;
  const read = await readMarketMakerSettings(executor);
  return read.kind === 'ready' ? read.settings : null;
}

/** A dirty or delayed generation still needs a real cycle, never a lease on the old book. */
function readyMarkets(reader: Reader, ids: readonly string[]) {
  return reader
    .select({ id: markets.id, closeAt: markets.closeAt })
    .from(markets)
    .innerJoin(runtime, eq(runtime.marketId, markets.id))
    .where(
      and(
        inArray(markets.id, ids),
        eq(markets.status, 'open'),
        eq(runtime.lastConfigVersion, markets.currentLiquidityVersion),
        eq(runtime.desiredEnabled, true),
        eq(runtime.state, 'ready'),
        eq(runtime.completedGeneration, runtime.generation),
        isNull(runtime.normalDueAt),
        isNull(runtime.lastError),
        eq(runtime.consecutiveFailures, 0),
      ),
    );
}

// After a TTL change, let the existing immutable duration expire. Its new
// value applies only to new quotes. A partial fill never moves the anchor.
function due(ownerId: string, at: Date, { ttlSeconds, renewSeconds }: Timing) {
  const anchor = sql`coalesce(${orders.renewedAt},${orders.createdAt})`;
  return and(
    eq(orders.userId, ownerId),
    eq(orders.timeInForce, 'gtc'),
    inArray(orders.status, [...LIVE_ORDER_STATUSES]),
    gt(orders.expiresAt, at),
    sql`${anchor}<=${new Date(at.getTime() - 1000 * renewSeconds).toISOString()}::timestamptz`,
    sql`${orders.expiresAt}-${anchor}=${ttlSeconds}::integer*interval '1 second'`,
  );
}

/** #425. One scan of the maker's live orders, never one query per market. */
export async function marketMakerRenewalCandidates(
  db: Db,
  ids: readonly string[],
  now: Date,
): Promise<string[]> {
  if (!ids.length) return [];
  const policy = await quotingSettings(db);
  if (!policy) return [];
  const ownerId = await marketMakerAccountId(db);
  if (!ownerId) return [];
  const ready = readyMarkets(db, ids).as('ready');
  const rows = await db
    .selectDistinct({ id: orders.marketId })
    .from(orders)
    .innerJoin(ready, eq(ready.id, orders.marketId))
    .where(and(gt(ready.closeAt, now), due(ownerId, now, policy)))
    .orderBy(orders.marketId);
  return rows.map(({ id }) => id);
}

// A busy quote is reconsidered next tick. Missing the deadline leaves expiry
// and release to #424. An unrelated constraint failure must surface.
function skippedRenewal(error: unknown): boolean {
  if (error instanceof TransactionBusyError) return true;
  if (!(error instanceof Error)) return false;
  if ('code' in error && error.code === '55P03') return true;
  if (
    'constraint' in error &&
    (error.constraint === 'orders_renewal_elapsed' ||
      error.constraint === 'orders_renewal_signal_pending')
  )
    return true;
  return !!error.cause && error.cause !== error && skippedRenewal(error.cause);
}

/** Renew only existing safe quotes. No generation, run, order replacement,
 * ledger or publication: price, displayed quantity and FIFO do not change. */
export async function renewMarketMakerOrders(db: Db, marketId: string): Promise<number> {
  return db
    .transaction(async (tx) => {
      // Follow the global stop and cycle lock order, but never queue behind
      // them. Bound incidental waits (e.g. balance locks) to part of a tick.
      const supply = await tx.execute(sql`SELECT
        pg_try_advisory_xact_lock_shared(hashtext('buddha:bot_supply'),1) AS locked,
        set_config('lock_timeout','100ms',true)`);
      if (!supply.rows[0]?.locked) return 0;
      await lockMarkets(tx, [marketId], { wait: 'nowait' });
      const [market] = await readyMarkets(tx, [marketId]).for('update', {
        of: [markets, runtime],
        noWait: true,
      });
      if (!market) return 0;
      const key = sql`${marketId}::uuid`;
      const [evidence] = await tx
        .select({
          held: ledgerHeldMarketSql(key),
          // Locks every bot setting until the commit; the commit check reads them again.
          settings: sql<boolean>`public.market_maker_settings_ready()`,
          valid: sql<boolean>`public.market_maker_control_assets_valid(${key})`,
        })
        .from(markets)
        .where(eq(markets.id, marketId));
      if (!evidence?.valid || evidence.held || !evidence.settings) return 0;
      // The intake switch withdraws nothing, but closed intake renews nothing either. Never wait
      // for a writer of it: a missed deadline leaves expiry to the tick.
      const intake = await tx
        .select({ key: releaseSettings.key })
        .from(releaseSettings)
        .where(eq(releaseSettings.key, ORDER_ACCEPTING_SETTING.key))
        .for('share', { noWait: true });
      if (!intake.length) return 0;
      const policy = await quotingSettings(tx);
      if (!policy) return 0;
      const ownerId = await marketMakerAccountId(tx);
      if (!ownerId) return 0;
      await lockOrderHolders(tx, marketId, [ownerId]);
      const timed = await tx
        .select({ id: orders.id })
        .from(orders)
        .where(
          and(
            eq(orders.marketId, marketId),
            eq(orders.userId, ownerId),
            isNotNull(orders.expiresAt),
            inArray(orders.status, [...LIVE_ORDER_STATUSES]),
          ),
        )
        .orderBy(asc(orders.arrivalSeq))
        .for('update', { noWait: true });
      if (!timed.length) return 0;
      const { config, snapshot: risk } = await readMarketMakerRiskWithConfig(tx, marketId);
      if (
        !config ||
        risk.kind !== 'ready' ||
        risk.decreaseOnly ||
        (risk.trialRemainingQty !== undefined &&
          trialLiveQty(risk.book, risk.liveOrders) > risk.trialRemainingQty)
      )
        return 0;
      const plan = currentMakerPlan(config, risk, policy);
      if (plan.stage !== 'normal' && reconcileBotQuotes(plan, risk.liveOrders).cancel.length)
        return 0;
      await tx.execute(sql`SELECT public.market_maker_trial_lock_protection()`);
      const at = await clockTimestamp(tx);
      const pending = await trialExpansionSignal(tx, marketId, risk.book, at);
      if (
        pending ||
        market.closeAt <= at ||
        (risk.trialDeadline !== undefined && risk.trialDeadline <= at.getTime())
      )
        return 0;
      const result = await tx.execute(sql`UPDATE ${orders}
      SET renewed_at=${at.toISOString()}::timestamptz,expires_at=${new Date(at.getTime() + policy.ttlSeconds * 1000).toISOString()}::timestamptz
      WHERE ${orders.marketId}=${marketId} AND ${due(ownerId, at, policy)}`);
      return result.rowCount ?? 0;
    })
    .catch((error: unknown) => {
      if (skippedRenewal(error)) return 0;
      throw error;
    });
}
