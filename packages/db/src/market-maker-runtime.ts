import { eq, inArray, sql } from 'drizzle-orm';
import {
  OPEN_RECHECK_VERSION,
  RECALC_BATCH_MS_SETTING,
  RELEASE_SETTINGS,
  runsM15Rules,
  type ReleaseSettingsRegistry,
} from '@buddha/shared';
import type { Db } from './client.js';
import {
  marketMakerRuntime,
  marketMakerRuns,
  marketMakerOpenAttempts,
  markets,
} from './schema/index.js';
import { readMarketMakerRiskWithConfig } from './market-maker-risk.js';
import { currentMakerPlan } from './market-maker-settings.js';
import { readMarketMakerConfig } from './market-liquidity.js';
import { getReleaseSetting } from './release-settings.js';
import { clockTimestamp, lockMarket } from './tx-helpers.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Reader = Pick<Db, 'select'>;
export type MarketMakerRuntimeRow = typeof marketMakerRuntime.$inferSelect;
export type MarketMakerRunRow = typeof marketMakerRuns.$inferSelect;
export type MarketMakerOpenAttemptRow = typeof marketMakerOpenAttempts.$inferSelect;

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
 * `reason` the first reason it was held for (null for the success), and since #406 (ADR-0228)
 * `holdReasons` every reason — `[]` for the success — and the version of the checks that found
 * them (`recheckVersion`, OPEN_RECHECK_VERSION). Both are written null when not given, as on a row
 * from before migration 0094, which the screens read as `[reason]`.
 */
export async function recordMarketMakerOpenAttempt(
  tx: Tx,
  input: {
    marketId: string;
    reason: string | null;
    holdReasons?: readonly string[] | null;
    recheckVersion?: number | null;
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
    holdReasons:
      input.holdReasons === undefined || input.holdReasons === null ? null : [...input.holdReasons],
    recheckVersion: input.recheckVersion ?? null,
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
    market.scheduledOpenAt === null ||
    market.scheduledOpenAt > now ||
    market.closeAt <= now
  )
    return null;
  await lockMarket(tx, market.id);
  const prior = await readMarketMakerOpenAttempt(tx, market.id);
  return {
    marketId: market.id,
    statusEventId: market.statusEventId,
    liquidityVersion: market.currentLiquidityVersion,
    scheduledOpenAt: market.scheduledOpenAt,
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

/** #425. No timer at all on unmarked markets or for an unapproved value. */
export async function normalRecalcMs(
  tx: Tx,
  marketId: string,
  registry: ReleaseSettingsRegistry = RELEASE_SETTINGS,
) {
  if (
    !registry.has(RECALC_BATCH_MS_SETTING.key) ||
    !runsM15Rules(await readMarketMakerConfig(tx, marketId))
  )
    return null;
  const setting = await getReleaseSetting(tx, registry, RECALC_BATCH_MS_SETTING);
  return setting.status === 'approved' ? setting.value : null;
}

/** Dirty work is durable before enqueue. Urgent changes clear any outstanding
 * delay. Keep the first deadline even when delivery is already late. A fill by
 * the cycle itself dirties the NEXT generation and starts its own window. */
export async function requestMarketMakerRefresh(
  tx: Tx,
  marketId: string,
  options?: {
    normal: true;
    filledAt?: Date;
    registry?: ReleaseSettingsRegistry;
    fromCycle?: boolean;
  },
): Promise<MarketMakerRuntimeRow | null> {
  await lockMarket(tx, marketId);
  let windowMs = options?.normal ? await normalRecalcMs(tx, marketId, options.registry) : null;
  if (windowMs !== null && options?.filledAt) {
    // Projection is taken after the fill, pair burns and all cancellations.
    // Crossing the halt threshold invalidates even an earlier pending timer.
    const { config, snapshot } = await readMarketMakerRiskWithConfig(tx, marketId);
    const plan = await currentMakerPlan(tx, options.registry ?? RELEASE_SETTINGS, config, snapshot);
    if (!plan || plan.stage === 'halt') windowMs = null;
  }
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
      normalDueAt:
        !due || options?.fromCycle
          ? due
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
  configVersion?: number;
  startedAt: Date;
  detail?: Record<string, unknown>;
}

/** Append the attempt and observation together. Errors may follow rollback or a lost COMMIT reply.
 * Final retry exhaustion disables only this bot; cancellation is a separate safe cleanup, so
 * a damaged balance or active hold cannot roll back the stop. Restart belongs to #130 approval.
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
  return { runtime: runtime!, run: run!, stale: false };
}
