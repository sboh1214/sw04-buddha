import {
  clockTimestamp,
  lockMarket,
  MarketMakerCycleError,
  makerPlanChangedSql,
  recordMarketMakerRun,
  requestMarketMakerRefresh,
  runMarketMakerCycle,
  schema,
  makerBatchRetry,
  type Db,
  type MarketMakerCycleResult,
  type MarketMakerCycleContext,
  type PlaceOrderTouched,
} from '@buddha/db';
import {
  MARKET_MAKER_IDLE_REFRESH_MINUTES,
  MARKET_MAKER_TIMING_SETTINGS,
  MARKET_SCAN_BATCH_MAX,
  marketBookEvent,
  marketChannel,
  marketTickEvent,
  marketTradeEvent,
  notificationEvent,
  serializeCoinAmount,
  userChannel,
  type UserBalanceEvent,
  type UserPositionEvent,
} from '@buddha/shared';
import { and, asc, eq, inArray, max, notInArray, or, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import type { EnqueueMarketMaker } from '../market-maker-jobs.js';
import type { Publish } from '../realtime.js';
import { messageOf, runScan } from './scan.js';

/** Queued generation is a hint. The DB re-reads current work and all gates under market lock. */
export async function refreshMarketMaker(
  db: Db,
  marketId: string,
  publish: Publish,
  enqueue: EnqueueMarketMaker,
  logger: Logger,
  retry: { attempt: number; maxAttempts: number; batchDueAt?: number; retryRunId?: string } = {
    attempt: 1,
    maxAttempts: 3,
  },
): Promise<Record<string, unknown>> {
  if (
    !Number.isSafeInteger(retry.attempt) ||
    !Number.isSafeInteger(retry.maxAttempts) ||
    retry.attempt < 1 ||
    retry.maxAttempts < 1
  )
    throw new RangeError('Invalid market maker retry context');
  let result: MarketMakerCycleResult;
  let commitContext: (MarketMakerCycleContext & { returnedRunId: string }) | undefined;
  try {
    result = await db.transaction(async (tx) => {
      const cycle = await runMarketMakerCycle(tx, {
        marketId,
        ...(retry.batchDueAt === undefined ? {} : { batchDueAt: retry.batchDueAt }),
        ...(retry.retryRunId === undefined ? {} : { retryRunId: retry.retryRunId }),
      });
      if (cycle.outcome !== 'skipped') {
        commitContext = {
          marketId: cycle.marketId,
          generation: cycle.generation,
          controlGeneration: cycle.controlGeneration,
          startedAt: cycle.startedAt,
          returnedRunId: cycle.runId,
          ...(cycle.planStamp ? { planStamp: cycle.planStamp } : {}),
        };
      }
      return cycle;
    });
  } catch (error) {
    // Economic work rolled back, or its COMMIT acknowledgement was lost. Preserve the transport
    // error independently and let BullMQ use its bounded attempts. Only an uncommitted final
    // failure disables this bot; a committed normal waiting result must keep its runtime state.
    // A deferred constraint can fail after the callback returned. Preserve that attempt too;
    // a lost COMMIT reply is distinguished by the exact permanent run UUID. Normal waiting
    // commits too, even though it intentionally leaves completedGeneration unchanged.
    const context = error instanceof MarketMakerCycleError ? error.context : commitContext;
    if (context) {
      try {
        const recorded = await db.transaction((tx) =>
          recordMarketMakerRun(tx, {
            ...context,
            outcome: 'error',
            reason: 'runtime_error',
            retryExhausted: retry.attempt >= retry.maxAttempts,
            detail: {
              ...(context.planStamp ? { planStamp: context.planStamp } : {}),
              ...(retry.retryRunId ? { retryRunId: retry.retryRunId } : {}),
              ...(retry.batchDueAt !== undefined ? { batchDueAt: retry.batchDueAt } : {}),
            },
            error: messageOf(error instanceof MarketMakerCycleError ? error.cause : error).slice(
              0,
              2_000,
            ),
          }),
        );
        if (recorded && !recorded.stale && !recorded.runtime.desiredEnabled) {
          // Stop is durable even if this cleanup finds held/damaged assets. Intake omits this
          // bot immediately, while the scan retries only its unfinished cleanup work. It only
          // cancels the bot's own orders, so it fills nothing and notifies no one (#134).
          try {
            const cleaned = await db.transaction((tx) => runMarketMakerCycle(tx, { marketId }));
            if (cleaned.outcome !== 'skipped') await publishCycle(cleaned, publish);
          } catch (cleanupError) {
            logger.error(
              { marketId, err: cleanupError },
              'stopped market maker cleanup is pending',
            );
          }
        }
      } catch (recordError) {
        logger.error(
          { marketId, err: recordError },
          'market maker failure record could not commit',
        );
      }
    }
    throw error;
  }
  if (result.outcome === 'skipped') {
    if (result.reason !== 'batch_pending') return result;
    const { generation, dueAt } = result;
    // BullMQ applies a relative delay when we enqueue. The commit reply
    // may have consumed all of the remaining window.
    const delayMs = Math.max(0, dueAt.getTime() - (await clockTimestamp(db)).getTime());
    // No sleep while holding a market, a DB connection or the active
    // registration. A late or early job always rechecks under lock.
    await enqueue(marketId, generation, { dueAt, delayMs });
    return {
      outcome: result.outcome,
      reason: result.reason,
      marketId,
      generation: generation.toString(),
      dueAt: dueAt.toISOString(),
    };
  }
  await publishCycle(result, publish);
  if (result.nextGeneration !== null) await enqueue(marketId, result.nextGeneration);
  return {
    outcome: result.outcome,
    marketId,
    generation: result.generation.toString(),
    reason: result.reason,
    startedAt: result.startedAt.toISOString(),
    finishedAt: result.finishedAt.toISOString(),
    placedOrders: result.orders.length,
    cancelledOrders: result.cancelledOrderIds.length,
    fills: result.orders.reduce((count, order) => count + order.fills.length, 0),
    burnedQty: result.burnedQty,
    nextGeneration: result.nextGeneration?.toString() ?? null,
    // #134 (ADR-0158): a count, never the ids — BullMQ stores this result. The order owners a fill
    // notice reached: a member whose 거래 is off is not among them (#56, ADR-0162), and never the
    // watchers a price alert reached (#146, ADR-0183 결정 8; ADR-0064, ADR-0159).
    notifiedMembers: result.fillNotified,
  };
}

/** The idle refresh interval (MARKET_MAKER_IDLE_REFRESH_MINUTES) in milliseconds. */
const IDLE_REFRESH_MS = MARKET_MAKER_IDLE_REFRESH_MINUTES * 60_000;

/**
 * How much short of the idle interval a last attempt may be and still be due (ADR-0213 결정 7).
 * The scan runs on the minute, but the cycle it queues stamps `last_attempt_at` when it finishes,
 * a few seconds later; ten scans on, that attempt is a few seconds short of ten minutes old, so a
 * strict comparison would take the bot only at the eleventh scan. Half a minute absorbs a cycle
 * that finishes within it and leaves the ninth scan, which finds the attempt about nine minutes
 * old, half a minute short; so an idle bot looks again every ten minutes. The scan's select and
 * `idleRefreshDue` under the lock both subtract it. Exported for the tests.
 */
export const IDLE_REFRESH_SLACK_SECONDS = 30;

/** The idle interval less its slack: a last attempt older than this, at the scan, is due. */
const IDLE_REFRESH_DUE_MS = IDLE_REFRESH_MS - IDLE_REFRESH_SLACK_SECONDS * 1_000;

/** What `idleRefreshDue` weighs a completed, enabled runtime against, read under the market lock. */
interface IdleRefreshInputs {
  /** The scan's instant: the database clock unless a test moves it. */
  now: Date;
  /** The latest release setting change (`max(release_settings.updated_at)`), or null if none. */
  settingsChangedAt: Date | null;
  /** The instant of the market's current status event (its `status_event_id`), or null. */
  statusChangedAt: Date | null;
}

/**
 * Whether a completed, enabled runtime is due a new generation (ADR-0213 결정 7): never attempted;
 * or, since its last attempt, touched (`updated_at` — a control or a refresh), a release setting
 * changed (except inactive timing candidates, #426) or its market's status changed
 * (a pause or a 재개); or last attempted more than
 * MARKET_MAKER_IDLE_REFRESH_MINUTES ago, less IDLE_REFRESH_SLACK_SECONDS. So an idle bot sees a
 * change of what its cycle reads at the next scan, as before the throttle, and otherwise looks
 * again every ten minutes. A cycle that read a setting just before the change committed and
 * finished just after its instant is caught by the interval. Marked markets
 * with approved batching or renewal also compare the settings the run saw.
 */
function idleRefreshDue(
  runtime: { lastAttemptAt: Date | null; updatedAt: Date },
  { now, settingsChangedAt, statusChangedAt }: IdleRefreshInputs,
): boolean {
  if (runtime.lastAttemptAt === null) return true;
  const last = runtime.lastAttemptAt.getTime();
  return (
    runtime.updatedAt.getTime() > last ||
    (settingsChangedAt !== null && settingsChangedAt.getTime() > last) ||
    (statusChangedAt !== null && statusChangedAt.getTime() > last) ||
    last < now.getTime() - IDLE_REFRESH_DUE_MS
  );
}

export interface ScanMarketMakersOptions {
  /** The scan's instant for the idle interval; default the database clock. Tests move it. */
  now?: Date;
}

/** Periodic settings changes also need work even when the last inventory generation completed.
 * Dirty/blocked work retains its generation and is picked up every minute, enabled or stopped
 * (ADR-0124 결정 7·8). A completed enabled market gets exactly one new generation under its lock,
 * but only when `idleRefreshDue` (ADR-0213 결정 7): every cycle leaves a permanent run row, so an
 * idle bot with nothing new looks again every MARKET_MAKER_IDLE_REFRESH_MINUTES, not every minute.
 * The select narrows by the same rule, and the lock checks it again, since a run may have finished
 * in between. Queue delivery is after each transaction, never while assets lock.
 */
export async function scanMarketMakers(
  db: Db,
  enqueue: EnqueueMarketMaker,
  options: ScanMarketMakersOptions = {},
) {
  const { marketMakerRuntime: runtime, markets, marketEvents, releaseSettings } = schema;
  const nowSql =
    options.now === undefined
      ? sql`clock_timestamp()`
      : sql`${options.now.toISOString()}::timestamptz`;
  const changedPlan = makerPlanChangedSql();
  // Candidate timing edits cannot wake an idle book either. A withdrawal
  // reconciles and advances the generation in the setting write itself.
  const activeSetting = or(
    eq(releaseSettings.status, 'approved'),
    notInArray(
      releaseSettings.key,
      MARKET_MAKER_TIMING_SETTINGS.map(({ key }) => key),
    ),
  );
  const due = await db
    .select({ id: runtime.marketId })
    .from(runtime)
    .innerJoin(markets, eq(markets.id, runtime.marketId))
    .where(
      and(
        sql`(${runtime.generation} > ${runtime.completedGeneration} OR (${runtime.desiredEnabled} AND (
          ${runtime.lastAttemptAt} IS NULL
          OR ${changedPlan}
          OR ${runtime.updatedAt} > ${runtime.lastAttemptAt}
          OR ${runtime.lastAttemptAt} < (SELECT max(${releaseSettings.updatedAt}) FROM ${releaseSettings} WHERE ${activeSetting})
          OR ${runtime.lastAttemptAt} < (SELECT ${marketEvents.createdAt} FROM ${marketEvents} WHERE ${marketEvents.id} = ${markets.statusEventId})
          OR ${runtime.lastAttemptAt} < ${nowSql} - make_interval(mins => ${MARKET_MAKER_IDLE_REFRESH_MINUTES})
            + make_interval(secs => ${IDLE_REFRESH_SLACK_SECONDS})
        )))`,
        inArray(markets.status, ['open', 'paused']),
      ),
    )
    // A future batch can keep the same lastAttemptAt for many scans. Only
    // spend leftover capacity on re-registering those delayed deliveries.
    .orderBy(
      sql`CASE WHEN ${runtime.normalDueAt} > ${nowSql} AND ${runtime.desiredEnabled}
        AND ${markets.status}='open' AND ${markets.closeAt} > ${nowSql}
        AND NOT ${changedPlan} THEN 1 ELSE 0 END`,
      sql`${runtime.lastAttemptAt} ASC NULLS FIRST`,
      asc(runtime.marketId),
    )
    .limit(MARKET_SCAN_BATCH_MAX);
  const scanned = await runScan(
    due.map((row) => row.id),
    async (marketId) => {
      const work = await db.transaction(async (tx) => {
        await lockMarket(tx, marketId);
        const [market] = await tx
          .select({
            status: markets.status,
            statusChangedAt: marketEvents.createdAt,
            runtime,
            planChanged: changedPlan,
          })
          .from(markets)
          .innerJoin(runtime, eq(runtime.marketId, markets.id))
          .leftJoin(marketEvents, eq(marketEvents.id, markets.statusEventId))
          .where(eq(markets.id, marketId));
        if (!market || !['open', 'paused'].includes(market.status)) return null;
        const current = market.runtime;
        if (current.generation > current.completedGeneration) {
          if (current.normalDueAt && market.planChanged) {
            // A settings write committed but its API wake-up was lost. Keep
            // this urgent generation durable even if the queue is unavailable.
            return {
              generation: (await requestMarketMakerRefresh(tx, marketId))!.generation,
              retry: undefined,
            };
          }
          return {
            generation: current.generation,
            retry: await makerBatchRetry(tx, current),
          };
        }
        if (!current.desiredEnabled) return null;
        // After the lock: a run that completed meanwhile has just attempted.
        const [settings] = await tx
          .select({ changedAt: max(releaseSettings.updatedAt) })
          .from(releaseSettings)
          .where(activeSetting);
        const wake = idleRefreshDue(current, {
          now: options.now ?? (await clockTimestamp(tx)),
          settingsChangedAt: settings?.changedAt ?? null,
          statusChangedAt: market.statusChangedAt,
        });
        if (!wake && !market.planChanged) return null;
        return {
          generation: (await requestMarketMakerRefresh(tx, marketId))!.generation,
          retry: undefined,
        };
      });
      if (!work) return false;
      if (work.retry?.retryRunId)
        await enqueue(marketId, work.generation, { retryRunId: work.retry.retryRunId });
      else if (work.retry?.dueAt)
        await enqueue(marketId, work.generation, { dueAt: work.retry.dueAt, delayMs: 0 });
      else await enqueue(marketId, work.generation);
      return true;
    },
  );
  return {
    queued: scanned.results.filter(Boolean).length,
    skipped: scanned.results.filter((result) => !result).length,
    failed: scanned.failed,
    failures: scanned.failures,
  };
}

function balanceEvent({ balance, entry }: PlaceOrderTouched['balances'][number]): UserBalanceEvent {
  return {
    type: 'user:balance',
    availableCoin: serializeCoinAmount(balance.availableCoin),
    lockedCoin: serializeCoinAmount(balance.lockedCoin),
    ledgerEntryId: String(entry.id),
    ts: entry.createdAt.toISOString(),
  };
}

function positionEvent(row: PlaceOrderTouched['positions'][number]): UserPositionEvent {
  return {
    type: 'user:position',
    marketId: row.marketId,
    outcome: row.outcome,
    qty: row.qty,
    costBasisCoin: serializeCoinAmount(row.costBasisCoin),
    realizedPnlCoin: serializeCoinAmount(row.realizedPnlCoin),
    settled: row.settled,
    version: row.version,
    ts: row.updatedAt.toISOString(),
  };
}

/** One committed snapshot per human/position and one book signal per cycle; fills retain ids.
 * Each member whose resting order a placement filled gets one `user:notification` (#134,
 * ADR-0158: `notifiedUserIds`, delivered by the cycle's `finish()`); none when nothing filled. The
 * watchers a price alert of that placement reached get it too, once each (#146, ADR-0183).
 */
async function publishCycle(
  result: Exclude<MarketMakerCycleResult, { outcome: 'skipped' }>,
  publish: Publish,
): Promise<void> {
  const balances = new Map<string, PlaceOrderTouched['balances'][number]>();
  const positions = new Map<string, PlaceOrderTouched['positions'][number]>();
  let stats = null as (typeof result.orders)[number]['stats'];
  const fills = result.orders.flatMap((order) => order.fills).sort((a, b) => a.id - b.id);
  for (const order of result.orders) {
    if (order.stats) stats = order.stats;
    for (const row of order.touched.balances) {
      if ((balances.get(row.userId)?.entry.id ?? -1) < row.entry.id) balances.set(row.userId, row);
    }
    for (const row of order.touched.positions) {
      const key = `${row.userId}:${row.outcome}`;
      if ((positions.get(key)?.version ?? -1) < row.version) positions.set(key, row);
    }
  }
  await Promise.all([
    stats && publish(marketChannel(result.marketId), marketTickEvent(result.marketId, stats)),
    ...[...balances.values()].map((row) => publish(userChannel(row.userId), balanceEvent(row))),
    ...[...positions.values()].map((row) => publish(userChannel(row.userId), positionEvent(row))),
    result.bookChanged &&
      publish(marketChannel(result.marketId), marketBookEvent(result.marketId, result.finishedAt)),
    ...fills.map((fill) =>
      publish(marketChannel(result.marketId), marketTradeEvent(result.marketId, fill)),
    ),
    ...result.notifiedUserIds.map((userId) =>
      publish(userChannel(userId), notificationEvent(result.finishedAt)),
    ),
  ]);
}
