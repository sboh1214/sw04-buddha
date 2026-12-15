import {
  BOT_ORDER_RENEW_SECONDS_SETTING,
  BOT_ORDER_TTL_SECONDS_SETTING,
  LIVE_ORDER_STATUSES,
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
import { trialExpansionSignal } from './market-maker-protection-signals.js';
import { readMarketMakerRiskSnapshot } from './market-maker-risk.js';
import { getReleaseSettings } from './release-settings.js';
import {
  marketLiquidityVersions as versions,
  marketMakerRuntime as runtime,
  markets,
  orders,
  releaseSettings,
} from './schema/index.js';
import { lockMarket } from './tx-helpers.js';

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

// 0122 checks the old deadline again at commit. A missed deadline leaves
// expiry and release to #424. An unrelated constraint failure must surface.
function elapsed(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if ('constraint' in error && error.constraint === 'orders_renewal_elapsed') return true;
  return !!error.cause && error.cause !== error && elapsed(error.cause);
}

/** Renew only existing safe quotes. No generation, run, order replacement,
 * ledger or publication: price, displayed quantity and FIFO do not change. */
export async function renewMarketMakerOrders(db: Db, marketId: string): Promise<number> {
  return db
    .transaction(async (tx) => {
      // Match the global stop and cycle lock order before looking at live rows.
      await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtext('buddha:bot_supply'),1)`);
      await lockMarket(tx, marketId);
      const [market] = await readyMarkets(tx, [marketId]).for('update', { of: [markets, runtime] });
      if (!market) return 0;
      const locked = await tx
        .select({ key: releaseSettings.key })
        .from(releaseSettings)
        .where(
          inArray(
            releaseSettings.key,
            controls.map(({ key }) => key),
          ),
        )
        .orderBy(releaseSettings.key)
        .for('share');
      if (locked.length !== controls.length) return 0;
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
        .for('update');
      if (!timed.length) return 0;
      const risk = await readMarketMakerRiskSnapshot(tx, marketId);
      if (
        risk.kind !== 'ready' ||
        risk.decreaseOnly ||
        (risk.trialRemainingQty !== undefined &&
          trialLiveQty(risk.book, risk.liveOrders) > risk.trialRemainingQty)
      )
        return 0;
      const { performedAt: at, pending } = await trialExpansionSignal(tx, marketId, risk.book);
      if (
        pending ||
        market.closeAt <= at ||
        (risk.trialDeadline !== undefined && risk.trialDeadline <= at.getTime())
      )
        return 0;
      const result = await tx.execute(sql`UPDATE ${orders}
      SET renewed_at=${at.toISOString()}::timestamptz,expires_at=${new Date(at.getTime() + policy.ttl * 1000).toISOString()}::timestamptz
      WHERE ${orders.marketId}=${marketId} AND ${due(ownerId, at, policy)}`);
      return result.rowCount ?? 0;
    })
    .catch((error: unknown) => {
      if (elapsed(error)) return 0;
      throw error;
    });
}
