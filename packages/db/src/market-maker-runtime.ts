import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  projectMarketMakerStage,
  OPEN_RECHECK_VERSION,
  RELEASE_SETTINGS,
  type MarketMakerSettings,
  type ReleaseSettingsRegistry,
} from '@buddha/shared';
import { enqueueAdminAlert } from './admin-alerts.js';
import type { Db } from './client.js';
import { ledgerHeldMarketSql } from './ledger-held-markets.js';
import { monitorMakerIncident } from './market-maker-alerts.js';
import { adminMakerAssetsValidSql } from './market-maker-operation.js';
import {
  marketMakerRuntime,
  marketMakerRuns,
  marketMakerOpenAttempts,
  markets,
} from './schema/index.js';
import { readMarketMakerRiskWithConfig } from './market-maker-risk.js';
import { marketMakerPlanInput, readMarketMakerSettings } from './market-maker-settings.js';
import { readMarketMakerConfig } from './market-liquidity.js';
import { clockTimestamp, lockMarket } from './tx-helpers.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Reader = Pick<Db, 'select'>;
export type MarketMakerRuntimeRow = typeof marketMakerRuntime.$inferSelect;
export type MarketMakerOpenAttemptRow = typeof marketMakerOpenAttempts.$inferSelect;
/** A finished run that left a level out because it would have matched at once. */
export const POST_ONLY_REASON = 'post_only';

export async function readMarketMakerOpenAttempt(
  reader: Reader,
  marketId: string,
): Promise<MarketMakerOpenAttemptRow | null> {
  const [row] = await reader
    .select()
    .from(marketMakerOpenAttempts)
    .where(eq(marketMakerOpenAttempts.marketId, marketId));
  return row ?? null;
}

/** `readMarketMakerOpenAttempt` of each of `marketIds` in one read, by market id. */
export async function readMarketMakerOpenAttempts(
  reader: Reader,
  marketIds: readonly string[],
): Promise<Map<string, MarketMakerOpenAttemptRow>> {
  if (marketIds.length === 0) return new Map();
  const rows = await reader
    .select()
    .from(marketMakerOpenAttempts)
    .where(inArray(marketMakerOpenAttempts.marketId, [...marketIds]));
  return new Map(rows.map((row) => [row.marketId, row]));
}

/**
 * The market's open-attempt record, written at each attempt (one row per market, the last one):
 * `reason` the first reason it was held for (null for the success), `holdReasons` every reason
 * (#406, ADR-0228) — `[]` for the success — and the version of the checks that found them
 * (`recheckVersion`, OPEN_RECHECK_VERSION).
 */
export async function recordMarketMakerOpenAttempt(
  tx: Tx,
  input: {
    marketId: string;
    reason: string | null;
    holdReasons: readonly string[];
    recheckVersion: number;
    requiredCoin: bigint | null;
    availableCoin: bigint | null;
    liquidityVersion: number | null;
    at?: Date;
  },
): Promise<MarketMakerOpenAttemptRow> {
  await lockMarket(tx, input.marketId);
  const at = input.at ?? (await clockTimestamp(tx));
  const prior = await readMarketMakerOpenAttempt(tx, input.marketId);
  // JS timestamps retain milliseconds. A later observation must also be later when two
  // attempts run in the same millisecond; this clock is never used to decide whether to open.
  const lastAttemptAt = new Date(Math.max(at.getTime(), (prior?.lastAttemptAt.getTime() ?? 0) + 1));
  const values = {
    marketId: input.marketId,
    reason: input.reason,
    holdReasons: [...input.holdReasons],
    recheckVersion: input.recheckVersion,
    requiredCoin: input.requiredCoin,
    availableCoin: input.availableCoin,
    liquidityVersion: input.liquidityVersion,
    lastAttemptAt,
    ...(input.reason === null ? { succeededAt: at } : {}),
  };
  const [row] = await tx
    .insert(marketMakerOpenAttempts)
    .values(values)
    .onConflictDoUpdate({ target: marketMakerOpenAttempts.marketId, set: values })
    .returning();
  return row!;
}

export interface MarketMakerOpenAttemptContext {
  marketId: string;
  statusEventId: number | null;
  liquidityVersion: number | null;
  scheduledOpenAt: Date;
  closeAt: Date;
  startedAt: Date;
}

/** Capture under the market lock; the token survives an economic rollback, not its writes. */
export async function beginMarketMakerOpenAttempt(
  tx: Tx,
  market: typeof markets.$inferSelect,
  now: Date,
): Promise<MarketMakerOpenAttemptContext | null> {
  if (
    market.status !== 'scheduled' ||
    market.scheduledOpenAt! > now || // set: `markets_approved_terms_check`
    market.closeAt <= now
  )
    return null;
  await lockMarket(tx, market.id);
  const prior = await readMarketMakerOpenAttempt(tx, market.id);
  return {
    marketId: market.id,
    statusEventId: market.statusEventId,
    liquidityVersion: market.currentLiquidityVersion,
    scheduledOpenAt: market.scheduledOpenAt!,
    closeAt: market.closeAt,
    startedAt: new Date(Math.max(now.getTime(), (prior?.lastAttemptAt.getTime() ?? 0) + 1)),
  };
}

/** A separate post-rollback observation only. Never replace a newer attempt or changed schedule. */
export async function recordMarketMakerOpenFailure(
  tx: Tx,
  input: MarketMakerOpenAttemptContext,
): Promise<void> {
  await lockMarket(tx, input.marketId);
  const [market] = await tx.select().from(markets).where(eq(markets.id, input.marketId));
  const now = await clockTimestamp(tx);
  if (
    !market ||
    market.status !== 'scheduled' ||
    market.statusEventId !== input.statusEventId ||
    market.currentLiquidityVersion !== input.liquidityVersion ||
    market.scheduledOpenAt?.getTime() !== input.scheduledOpenAt.getTime() ||
    market.closeAt.getTime() !== input.closeAt.getTime() ||
    market.scheduledOpenAt > now ||
    market.closeAt <= now
  )
    return;
  const prior = await readMarketMakerOpenAttempt(tx, input.marketId);
  // Equality is stale too: a successful/newer skip may have the same millisecond token.
  if (prior && (prior.lastAttemptAt >= input.startedAt || prior.succeededAt !== null)) return;
  const config = await readMarketMakerConfig(tx, input.marketId);
  await recordMarketMakerOpenAttempt(tx, {
    marketId: input.marketId,
    reason: 'execution_failed',
    holdReasons: ['execution_failed'],
    recheckVersion: OPEN_RECHECK_VERSION,
    requiredCoin: config?.budgetCoin ?? null,
    availableCoin: null,
    liquidityVersion: config?.version ?? null,
    at: input.startedAt,
  });
}

export async function readMarketMakerRuntime(
  reader: Reader,
  marketId: string,
): Promise<MarketMakerRuntimeRow | null> {
  const [row] = await reader
    .select()
    .from(marketMakerRuntime)
    .where(eq(marketMakerRuntime.marketId, marketId));
  return row ?? null;
}

/** A stage that adds no supply gets no batch delay. The fill changed the holdings and the planned
 * reserved risk decides the stage, so read the book it left behind. */
async function blocksIncreasingSupply(tx: Tx, marketId: string, settings: MarketMakerSettings) {
  const { config, snapshot } = await readMarketMakerRiskWithConfig(tx, marketId);
  if (!config || snapshot.kind !== 'ready' || snapshot.decreaseOnly) return true;
  const { stage } = projectMarketMakerStage(marketMakerPlanInput(config, snapshot, settings));
  const size = Math.min(config.quantity, config.supplyIncreaseCap);
  return stage === 'halt' || (stage === 'reduce' && size * settings.reduceRatioBp < 10_000);
}

/** Dirty work is durable before enqueue. Urgent changes clear any outstanding
 * delay. Keep the first deadline even when delivery is already late. Without
 * every bot setting there is no batch window: the next cycle removes the quotes. */
export async function requestMarketMakerRefresh(
  tx: Tx,
  marketId: string,
  options?: {
    normal: true;
    filledAt?: Date;
    registry?: ReleaseSettingsRegistry;
  },
): Promise<MarketMakerRuntimeRow | null> {
  await lockMarket(tx, marketId);
  const read = options?.normal
    ? await readMarketMakerSettings(tx, options.registry ?? RELEASE_SETTINGS)
    : null;
  const windowMs =
    read?.kind === 'ready' && !(await blocksIncreasingSupply(tx, marketId, read.settings))
      ? read.settings.recalcBatchMs
      : null;
  const now = await clockTimestamp(tx);
  const due = windowMs === null ? null : new Date((options?.filledAt ?? now).getTime() + windowMs);
  const r = marketMakerRuntime;
  const [row] = await tx
    .update(marketMakerRuntime)
    .set({
      generation: sql`${r.generation}+1`,
      updatedAt: now,
      // A waiting run leaves a dirty generation. Only re-batch after that
      // exact attempt, never over an urgent request in the same millisecond.
      normalDueAt: !due
        ? null
        : sql`CASE
        WHEN NOT ${r.desiredEnabled} THEN NULL
        WHEN ${r.normalDueAt} IS NOT NULL THEN ${r.normalDueAt}
        WHEN ${r.generation} > 1 AND ${r.generation} > ${r.completedGeneration}
          AND NOT EXISTS (
            SELECT 1 FROM ${marketMakerRuns}
            WHERE ${marketMakerRuns.marketId} = ${r.marketId}
              AND ${marketMakerRuns.finishedAt} = ${r.lastAttemptAt}
              AND ${marketMakerRuns.generation} = ${r.generation}
              AND ${marketMakerRuns.outcome} = 'waiting'
          ) THEN NULL
        ELSE ${due.toISOString()}::timestamptz END`,
    })
    .where(eq(marketMakerRuntime.marketId, marketId))
    .returning();
  return row ?? null;
}

/** A bot level that would have matched at once was skipped behind a member's quote. Once that
 * quote is gone, plan again; without a skipped level this changes nothing. */
export async function retrySkippedQuotes(
  tx: Tx,
  marketId: string,
  registry?: ReleaseSettingsRegistry,
): Promise<MarketMakerRuntimeRow | null> {
  const r = marketMakerRuntime;
  const [skipped] = await tx
    .select({ marketId: r.marketId })
    .from(r)
    .where(
      and(
        eq(r.marketId, marketId),
        eq(r.desiredEnabled, true),
        eq(r.state, 'ready'),
        eq(r.reason, POST_ONLY_REASON),
        eq(r.generation, r.completedGeneration),
      ),
    );
  return skipped
    ? requestMarketMakerRefresh(tx, marketId, { normal: true, ...(registry ? { registry } : {}) })
    : null;
}

export interface RecordMarketMakerRunInput {
  marketId: string;
  /** Captured under the market lock before this run; never complete a later dirty generation. */
  generation: bigint;
  /** Captured independently of inventory refreshes; a late failure cannot undo a restart. */
  controlGeneration?: bigint;
  /** Only the worker's final bounded attempt can request a system stop. */
  retryExhausted?: boolean;
  /** A successful cycle callback returned this UUID before COMMIT acknowledgement failed. */
  returnedRunId?: string;
  outcome: 'ready' | 'waiting' | 'error';
  reason?: string | null;
  error?: string | null;
  /** The liquidity version this run calculated with; a `ready` run always names one. */
  configVersion?: number;
  startedAt: Date;
  detail?: Record<string, unknown>;
}

/** Append the attempt and observation together. Errors may follow rollback or a lost COMMIT reply.
 * Final retry exhaustion disables only this bot; cancellation is a separate safe cleanup, so
 * a damaged balance or active hold cannot roll back the stop. Only an approved trial restarts it.
 */
export async function recordMarketMakerRun(tx: Tx, input: RecordMarketMakerRunInput) {
  await lockMarket(tx, input.marketId);
  const current = await readMarketMakerRuntime(tx, input.marketId);
  if (!current) return null;
  if (input.generation < 1n || input.generation > current.generation)
    throw new RangeError('Invalid runtime generation');
  if (!Number.isFinite(input.startedAt.getTime())) throw new RangeError('Invalid run start');
  if ((input.outcome === 'error') !== (typeof input.error === 'string' && input.error.length > 0))
    throw new RangeError('Only an error observation carries an error');
  if (input.retryExhausted && (input.outcome !== 'error' || input.controlGeneration === undefined))
    throw new RangeError('Retry exhaustion requires an error and its captured control generation');
  const controlGeneration = input.controlGeneration ?? current.controlGeneration;
  let returnedRunCommitted = false;
  if (input.outcome === 'error' && input.returnedRunId) {
    const [returned] = await tx
      .select()
      .from(marketMakerRuns)
      .where(eq(marketMakerRuns.id, input.returnedRunId));
    returnedRunCommitted = Boolean(
      returned &&
      returned.marketId === input.marketId &&
      returned.generation === input.generation &&
      returned.controlGeneration === controlGeneration &&
      returned.startedAt.getTime() === input.startedAt.getTime() &&
      (returned.outcome === 'ready' || returned.outcome === 'waiting'),
    );
  }
  const reason = input.retryExhausted ? 'retry_exhausted' : (input.reason ?? null);
  const now = await clockTimestamp(tx);
  const finishedAt = new Date(Math.max(now.getTime(), input.startedAt.getTime()));
  const [run] = await tx
    .insert(marketMakerRuns)
    .values({
      marketId: input.marketId,
      generation: input.generation,
      controlGeneration,
      liquidityVersion: input.configVersion ?? null,
      outcome: input.outcome,
      reason,
      error: input.error ?? null,
      detail: input.detail ?? {},
      startedAt: input.startedAt,
      finishedAt,
    })
    .returning();
  // An ambiguous reply may belong to this exact committed ready/waiting run, or an older
  // attempt may report after newer success. Keep error evidence without changing that runtime.
  if (
    returnedRunCommitted ||
    input.generation <= current.completedGeneration ||
    controlGeneration !== current.controlGeneration
  )
    return { runtime: current, run: run!, stale: true };
  const stopping = input.retryExhausted === true && current.desiredEnabled;
  const cleanedStop =
    !current.desiredEnabled && input.outcome === 'waiting' && input.reason === 'stopped';
  const [runtime] = await tx
    .update(marketMakerRuntime)
    .set({
      state: stopping || !current.desiredEnabled ? 'stopped' : input.outcome,
      reason: !current.desiredEnabled ? current.reason : reason,
      lastAttemptAt: finishedAt,
      updatedAt: finishedAt,
      // Keep a later fill's window. A rolled-back attempt can retry the
      // original deadline. A final stop always bypasses ordinary batching.
      ...(stopping || (input.outcome !== 'error' && current.generation === input.generation)
        ? { normalDueAt: null }
        : {}),
      lastConfigVersion: input.configVersion ?? current.lastConfigVersion,
      ...(stopping
        ? {
            desiredEnabled: false,
            generation: current.generation + 1n,
            controlGeneration: current.controlGeneration + 1n,
          }
        : {}),
      ...(cleanedStop ? { completedGeneration: input.generation } : {}),
      ...(input.outcome === 'ready'
        ? {
            completedGeneration:
              input.generation > current.completedGeneration
                ? input.generation
                : current.completedGeneration,
            lastSuccessAt: finishedAt,
            lastError: null,
            consecutiveFailures: 0,
          }
        : input.outcome === 'error'
          ? {
              lastFailureAt: finishedAt,
              lastError: input.error!,
              consecutiveFailures: current.consecutiveFailures + 1,
            }
          : {}),
    })
    .where(eq(marketMakerRuntime.marketId, input.marketId))
    .returning();
  // #450. The market lock serializes the first error and a possible later
  // retry stop. A failed cleanup of a stopped bot is neither transition.
  // Normal waits (including #415) and stale/lost commit replies stay silent.
  if (
    input.outcome === 'error' &&
    current.desiredEnabled &&
    (current.state !== 'error' || stopping)
  ) {
    const { marketId } = input;
    // A cycle can fail on damaged assets before the audit runs. Leave those
    // incidents to #423 and its list-only policy (ADR-0215 I-11).
    await monitorMakerIncident(tx, async (savepoint) => {
      const [market] = await savepoint
        .select({
          active: sql<boolean>`${markets.status} IN ('open', 'paused') AND ${markets.closeAt} > ${now}`,
          held: ledgerHeldMarketSql(sql`${marketId}::uuid`),
          valid: adminMakerAssetsValidSql(marketId),
        })
        .from(markets)
        .where(eq(markets.id, marketId));
      if (!market?.active || market.held || !market.valid) return;
      const runId = run!.id;
      await enqueueAdminAlert(savepoint, {
        type: 'market_maker_fault',
        eventKey: `market:${marketId}:run:${runId}`,
        urgency: 'urgent',
        params: { marketId, runId, reason: stopping ? 'retry_exhausted' : 'execution_failed' },
      });
    });
  }
  return { runtime: runtime!, run: run!, stale: false };
}

/** #425. One post-commit invalidation, independent of the number of markets.
 * A holder of a market or runtime lock must not delay the other markets.
 * The worker compares setting versions for any row skipped here. */
export async function invalidateMakerPlans(db: Db, onlyPending: boolean) {
  const { rows } = await db.execute<{ id: string; generation: string }>(sql`
    WITH eligible AS MATERIALIZED (
      SELECT m.id FROM markets m
      JOIN market_maker_runtime r ON r.market_id=m.id
      WHERE m.status='open' AND r.desired_enabled
        AND (NOT ${onlyPending}::boolean OR r.normal_due_at IS NOT NULL)
    ), available AS MATERIALIZED (
      SELECT r.market_id FROM market_maker_runtime r JOIN eligible e ON e.id=r.market_id
      WHERE pg_try_advisory_xact_lock(hashtext(e.id::text))
      FOR UPDATE OF r SKIP LOCKED
    )
    UPDATE market_maker_runtime r SET generation=r.generation+1, normal_due_at=NULL,
      updated_at=clock_timestamp()::timestamptz(3)
    FROM available a WHERE r.market_id=a.market_id AND r.desired_enabled
      AND (NOT ${onlyPending}::boolean OR r.normal_due_at IS NOT NULL)
    RETURNING r.market_id AS id,r.generation::text`);
  return rows.map((row) => ({ marketId: row.id, generation: BigInt(row.generation) }));
}
