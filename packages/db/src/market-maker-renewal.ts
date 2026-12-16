import {
  BOT_ORDER_RENEW_SECONDS_SETTING,
  BOT_ORDER_TTL_SECONDS_SETTING,
  LIVE_ORDER_STATUSES,
  MARKET_MAKER_STAGE_SETTINGS,
  MARKET_MAKER_USE_PLANNED_RISK_SETTING,
  reconcileBotQuotes,
  ORDER_ACCEPTING_SETTING,
  RELEASE_SETTINGS,
  isOrderIntakeOpen,
  trialLiveQty,
} from '@buddha/shared';
import { and, asc, eq, gt, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { marketMakerAccountId } from './account-types.js';
import type { Db } from './client.js';
import { lockOrderHolders } from './contracts.js';
import { ledgerHeldMarketSql } from './ledger-held-markets.js';
import { latestTrial, pinTrialCriteria } from './market-maker-trial-observation.js';
import { trialExpansionSignal } from './market-maker-protection-signals.js';
import { currentMakerPlan } from './market-maker-settings.js';
import { readMarketMakerRiskWithConfig } from './market-maker-risk.js';
import { getReleaseSettings } from './release-settings.js';
import {
  marketLiquidityVersions as versions,
  marketMakerRuntime as runtime,
  markets,
  orders,
  releaseSettings,
} from './schema/index.js';
import { TransactionBusyError } from './transaction-retry.js';
import { clockTimestamp, lockMarkets } from './tx-helpers.js';

type Reader = Pick<Db, 'select'>;
type Timing = { ttl: number; renew: number };
const controls = [
  BOT_ORDER_TTL_SECONDS_SETTING,
  BOT_ORDER_RENEW_SECONDS_SETTING,
  ORDER_ACCEPTING_SETTING,
] as const;

async function timing(reader: Reader): Promise<Timing | null> {
  const [ttl, renew, intake] = await getReleaseSettings(reader, RELEASE_SETTINGS, controls);
  if (
    ttl.status !== 'approved' ||
    renew.status !== 'approved' ||
    renew.value >= ttl.value ||
    !isOrderIntakeOpen(intake)
  )
    return null;
  return { ttl: ttl.value, renew: renew.value };
}

/** A dirty or delayed generation still needs a real cycle, never a lease on the old book. */
function readyMarkets(reader: Reader, ids: readonly string[]) {
  return reader
    .select({ id: markets.id, closeAt: markets.closeAt })
    .from(markets)
    .innerJoin(runtime, eq(runtime.marketId, markets.id))
    .innerJoin(
      versions,
      and(eq(versions.marketId, markets.id), eq(versions.version, markets.currentLiquidityVersion)),
    )
    .where(
      and(
        inArray(markets.id, ids),
        eq(markets.status, 'open'),
        eq(versions.m15Rules, true),
        eq(runtime.lastConfigVersion, versions.version),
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
function due(ownerId: string, at: Date, { ttl, renew }: Timing) {
  const anchor = sql`coalesce(${orders.renewedAt},${orders.createdAt})`;
  return and(
    eq(orders.userId, ownerId),
    eq(orders.timeInForce, 'gtc'),
    inArray(orders.status, [...LIVE_ORDER_STATUSES]),
    gt(orders.expiresAt, at),
    sql`${anchor}<=${new Date(at.getTime() - 1000 * renew).toISOString()}::timestamptz`,
    sql`${orders.expiresAt}-${anchor}=${ttl}::integer*interval '1 second'`,
  );
}

/** #425. One scan of the maker's live orders, never one query per market. */
export async function marketMakerRenewalCandidates(
  db: Db,
  ids: readonly string[],
  now: Date,
): Promise<string[]> {
  if (!ids.length) return [];
  const policy = await timing(db);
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
      // Include first writes for the optional basis, even before a row exists.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock_shared(hashtext(${'release_setting:' + MARKET_MAKER_USE_PLANNED_RISK_SETTING.key}::text))`,
      );
      const locked = await tx
        .select({ key: releaseSettings.key })
        .from(releaseSettings)
        .where(
          inArray(
            releaseSettings.key,
            [
              ...controls,
              ...MARKET_MAKER_STAGE_SETTINGS,
              MARKET_MAKER_USE_PLANNED_RISK_SETTING,
            ].map(({ key }) => key),
          ),
        )
        .orderBy(releaseSettings.key)
        .for('share', { noWait: true });
      if (controls.some((c) => !locked.some((r) => r.key === c.key))) return 0;
      const policy = await timing(tx);
      if (!policy) return 0;
      const key = sql`${marketId}::uuid`;
      const [evidence] = await tx
        .select({
          held: ledgerHeldMarketSql(key),
          stages: sql<boolean>`public.market_maker_trial_stages_ready()`,
          valid: sql<boolean>`public.market_maker_control_assets_valid(${key})`,
        })
        .from(markets)
        .where(eq(markets.id, marketId));
      if (!evidence?.valid || evidence.held || !evidence.stages) return 0;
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
        risk.kind !== 'ready' ||
        risk.decreaseOnly ||
        (risk.trialRemainingQty !== undefined &&
          trialLiveQty(risk.book, risk.liveOrders) > risk.trialRemainingQty)
      )
        return 0;
      // Only a new intake can start observation. Even after it starts,
      // let older quotes expire. PostgreSQL compares exact FIFO positions
      // (including same-ms arrivals) in the one market-wide update.
      const trial = risk.trialRemainingQty !== undefined ? await latestTrial(tx, marketId) : null;
      const firstOrderId = trial?.window?.firstOrderId;
      if (trial && !firstOrderId && (await pinTrialCriteria(tx))) return 0;
      const observed = firstOrderId
        ? sql`${orders.arrivalSeq} >= (SELECT arrival_seq FROM orders WHERE id=${firstOrderId})`
        : undefined;
      const plan = await currentMakerPlan(tx, RELEASE_SETTINGS, config, risk);
      if (
        !plan ||
        (plan.stage !== 'normal' && reconcileBotQuotes(plan, risk.liveOrders).cancel.length)
      )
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
      SET renewed_at=${at.toISOString()}::timestamptz,expires_at=${new Date(at.getTime() + policy.ttl * 1000).toISOString()}::timestamptz
      WHERE ${orders.marketId}=${marketId} AND ${and(due(ownerId, at, policy), observed)}`);
      return result.rowCount ?? 0;
    })
    .catch((error: unknown) => {
      if (skippedRenewal(error)) return 0;
      throw error;
    });
}
