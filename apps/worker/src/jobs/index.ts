import { recordBetaRisk, runSeriesSchedule, type Db } from '@buddha/db';
import { type ObjectStorage } from '@buddha/storage';
import {
  claudeGenerationJobDataSchema,
  marketJobDataSchema,
  marketMakerJobDataSchema,
  urgentIssueJobDataSchema,
  urgentIssueJobId,
  type MarketJobData,
} from '@buddha/shared';
import { UnrecoverableError, type Job, type Processor } from 'bullmq';
import { type Logger } from 'pino';
import * as z from 'zod';
import { runScheduledCollection } from '../collection/scheduled.js';
import { scanSourceAlerts } from '../collection/source-alerts.js';
import { recordOperationsDigest } from './operations-digest.js';
import { runUrgentIssue } from '../collection/urgent.js';
import {
  collectionScheduledAt,
  DEFAULT_JOB_OPTIONS,
  JOB_NAMES,
  seriesScheduledAt,
  operationsScheduledAt,
} from '../queues.js';
import { type EnqueueFinalize } from '../market-jobs.js';
import {
  marketMakerBatchDueAt,
  marketMakerRetryRunId,
  type EnqueueMarketMaker,
} from '../market-maker-jobs.js';
import { refreshMarketMaker, scanMarketMakers } from './market-maker.js';
import { type Publish } from '../realtime.js';
import {
  withMarketMakerRecall,
  type EnqueueMarketMakerRecall,
} from '../market-maker-recall-jobs.js';
import { recallMarketMaker, recallPendingMarketMakers } from './market-maker-recall.js';
import {
  reconcileDueMarkets,
  reconcileLedger,
  reconcileTarget,
  reconciliationBatchSummary,
  type ReconciliationBatch,
} from './reconciliation.js';
import { purgeCommunityRecords } from './community-records-purge.js';
import { runClaudeGeneration } from './claude-generation.js';
import { closeDueMarkets, closeMarket } from './market-close.js';
import { finalizeDueMarkets, finalizeMarket } from './market-finalize.js';
import { openDueMarkets, openMarket } from './market-open.js';
import { resolveDueMarkets, resolveMarket } from './market-resolve.js';
import { removeOrphanMedia } from './media-orphan-cleanup.js';
import { purgeExpiredRecords } from './retention-purge.js';
import { messageOf, type ScanFailure } from './scan.js';
import { withdrawLapsedSeedScheduledMarkets } from './seed-scheduled.js';
import { payPendingStartGrants } from './start-grant-pay.js';
import { runWeeklyPlan } from './weekly-plan.js';

export interface JobContext {
  db: Db;
  collectionDrain?: AbortSignal;
  generation?: Parameters<typeof runClaudeGeneration>[2];
  /** Same database, longer statement timeout (LEDGER_AUDIT_QUERY_TIMEOUT_MS): the audit only. */
  auditDb: Db;
  /** Realtime events after a market job commits (realtime.ts); best effort, never throws. */
  publish: Publish;
  /**
   * `market.finalize` after a confirmation commits (#152, market-jobs.ts); best effort, never
   * throws — the finalize scan is the safety net.
   */
  enqueueFinalize: EnqueueFinalize;
  /** Best effort after a committed open or MM fill; durable generations survive Redis loss. */
  enqueueMarketMaker: EnqueueMarketMaker;
  enqueueMarketMakerRecall: EnqueueMarketMakerRecall;
  /** The media store (#46): the orphan clean-up and the retention purge remove objects from it. */
  storage: ObjectStorage;
  logger: Logger;
}

/** Result shape BullMQ stores for a completed job. */
type JobResult = Record<string, unknown>;

type Handler = (job: Job, context: JobContext) => Promise<JobResult>;

/**
 * `market.open` / `market.close` / `market.resolve` / `market.finalize` / `market.audit` payload (jobs.ts in
 * @buddha/shared). A
 * payload the schema refuses is a producer bug, not a transient failure: retrying it three times
 * with backoff would only delay the failed-set entry, so it is UnrecoverableError. A scheduler job
 * carries `{}` (BullMQ stores an absent template `data` as an empty object) — the scan.
 */
function parseMarketJob(job: Job): MarketJobData {
  const parsed = marketJobDataSchema.safeParse(job.data ?? {});
  if (!parsed.success) {
    throw new UnrecoverableError(
      `Invalid ${job.name} payload (job ${String(job.id)}): ${z.prettifyError(parsed.error)}`,
    );
  }
  return parsed.data;
}

/**
 * Job handlers by name (PLAN 9). An unknown job must not be retried, so the dispatcher rejects
 * it with UnrecoverableError. `market.trader_count` (stats) is reserved and scheduled by nothing:
 * `markets.trader_count` is kept with each fill in the order intake's transaction (#121, ADR-0116).
 */
const HANDLERS: Partial<Record<string, Handler>> = {
  [JOB_NAMES.marketMakerRecall]: async (job, { db, logger }) => {
    const { marketId } = parseMarketJob(job);
    if (marketId) return recallMarketMaker(db, marketId, logger);
    const { recalled, pending, skipped, failed, failures } = await recallPendingMarketMakers(
      db,
      logger,
    );
    return reportScan(
      { recalled, pending, skipped, failed },
      failures,
      'market maker recall',
      recalled,
      logger,
    );
  },
  [JOB_NAMES.marketMakerRefresh]: async (job, { db, publish, enqueueMarketMaker, logger }) => {
    const parsed = marketMakerJobDataSchema.safeParse(job.data);
    if (!parsed.success) throw new UnrecoverableError(`Invalid ${job.name} payload`);
    // The queued generation identifies the trigger only. The market-locked DB cycle reads the
    // current generation and current stop/hold/status gates; an already completed one is a no-op.
    const key = job.opts?.deduplication?.id;
    const batchDueAt = marketMakerBatchDueAt(parsed.data.marketId, key);
    const retryRunId = marketMakerRetryRunId(parsed.data.marketId, key);
    return refreshMarketMaker(db, parsed.data.marketId, publish, enqueueMarketMaker, logger, {
      ...(batchDueAt === undefined ? {} : { batchDueAt }),
      ...(retryRunId === undefined ? {} : { retryRunId }),
      attempt: (job.attemptsMade ?? 0) + 1,
      maxAttempts: job.opts?.attempts ?? DEFAULT_JOB_OPTIONS.attempts,
    });
  },
  [JOB_NAMES.marketMakerScan]: async (job, { db, enqueueMarketMaker, logger }) => {
    if (
      !z
        .object({})
        .strict()
        .safeParse(job.data ?? {}).success
    ) {
      throw new UnrecoverableError(`Invalid ${job.name} payload`);
    }
    const { queued, skipped, failed, failures } = await scanMarketMakers(db, enqueueMarketMaker);
    return reportScan({ queued, skipped, failed }, failures, 'market maker', queued, logger);
  },
  // #21 (ADR-0100): the delayed job the API registers at a market's scheduled open, or the scan.
  [JOB_NAMES.marketOpen]: async (job, { db, publish, enqueueMarketMaker, logger }) => {
    const { marketId } = parseMarketJob(job);
    if (marketId) {
      const result = await openMarket(db, marketId, publish, enqueueMarketMaker);
      logger.info(result, 'market open');
      return result;
    }
    const { opened, skipped, failed, failures } = await openDueMarkets(
      db,
      publish,
      enqueueMarketMaker,
    );
    return reportScan({ opened, skipped, failed }, failures, 'market open', opened, logger);
  },
  [JOB_NAMES.marketClose]: async (job, { db, publish, logger }) => {
    const { marketId } = parseMarketJob(job);
    if (marketId) {
      const result = await closeMarket(db, marketId, publish);
      logger.info(result, 'market close');
      return result;
    }
    // ADR-0210: the seed's 개장 예정 markets whose close has passed go back to drafts first, on
    // a line of their own. Never in the way of the close: a scan that throws as a whole (its
    // read) is logged and the close runs as before, its line and result unchanged.
    try {
      const seed = await withdrawLapsedSeedScheduledMarkets(db, publish);
      reportScan(
        { withdrawn: seed.withdrawn, skipped: seed.skipped, failed: seed.failed },
        seed.failures,
        'seed scheduled withdraw',
        seed.withdrawn,
        logger,
      );
    } catch (err) {
      logger.error({ err, message: messageOf(err) }, 'seed scheduled withdraw scan failed');
    }
    const { closed, cancelled, skipped, failed, failures } = await closeDueMarkets(db, publish);
    return reportScan(
      { closed, cancelled, skipped, failed },
      failures,
      'market close',
      closed + cancelled,
      logger,
    );
  },
  // #152 (ADR-0103): the delayed job the API registers at a provisional result's dispute
  // deadline — a corrected one's new deadline too (#176, ADR-0105) — and again, with no delay,
  // after the last holding dispute's dismissal past it (#175, ADR-0104) or a correction's 반려 or
  // 철회 past it (#176), or the scan; a confirmation registers its `market.finalize`.
  [JOB_NAMES.marketResolve]: async (job, { db, publish, enqueueFinalize, logger }) => {
    const { marketId } = parseMarketJob(job);
    if (marketId) {
      const result = await resolveMarket(db, marketId, publish, enqueueFinalize);
      logger.info(result, 'market resolve');
      return result;
    }
    const { resolved, skipped, failed, failures } = await resolveDueMarkets(
      db,
      publish,
      enqueueFinalize,
    );
    return reportScan({ resolved, skipped, failed }, failures, 'market resolve', resolved, logger);
  },
  [JOB_NAMES.marketFinalize]: async (job, { db, publish, logger }) => {
    const { marketId } = parseMarketJob(job);
    if (marketId) {
      const result = await finalizeMarket(db, marketId, publish, logger);
      logger.info(toLoggable(result), 'market finalize');
      return toLoggable(result);
    }
    const { settled, skipped, failed, failures } = await finalizeDueMarkets(db, publish, logger);
    return reportScan({ settled, skipped, failed }, failures, 'market finalize', settled, logger);
  },
  [JOB_NAMES.ledgerAudit]: async (_job, { auditDb, publish, logger }) => {
    const result = await reconcileLedger(auditDb, publish, logger);
    const summary = reportReconciliation(result, 'ledger audit', logger, true);
    // Finish every target first, then let BullMQ retry execution failures. Unlike markets,
    // accounts and supply have no per-minute scan. Recorded mismatches already have durable
    // evidence/holds and do not fail the job; only transactions that could not finish do.
    if (result.failed > 0) {
      throw new Error(`Ledger audit could not complete ${String(result.failed)} check(s)`);
    }
    return summary;
  },
  [JOB_NAMES.marketAudit]: async (job, { db, publish, logger }) => {
    const { marketId } = parseMarketJob(job);
    if (marketId) {
      const result = await reconcileTarget(db, { scope: 'market', marketId }, publish, logger);
      logger[result.passed ? 'info' : 'error'](result, 'market audit');
      return { ...result };
    }
    const result = await reconcileDueMarkets(db, publish, logger);
    // #466. Sample after the regular minute scan in a separate transaction.
    // Manual audits don't bias the observations. A metrics failure must
    // neither undo reconciliation nor cause the job to replay its alerts.
    try {
      await recordBetaRisk(db);
    } catch (err) {
      logger.warn({ err }, 'beta risk observation failed');
    }
    return reportReconciliation(result, 'market audit', logger, false);
  },
  [JOB_NAMES.startGrantPay]: async (_job, { db, publish, logger }) => {
    const { undecided, paid, skipped, failed, failures } = await payPendingStartGrants(db, publish);
    // Like a scan's: one error line per grant, the run itself does not fail (the next run, a
    // minute later, tries them again).
    for (const { grantId, err } of failures) {
      logger.error({ grantId, err }, 'start grant payment failed');
    }
    const result = {
      undecided,
      paid,
      skipped,
      failed,
      failures: failures.map(({ grantId, message }) => ({ grantId, message })),
    };
    // Every minute: quiet unless it paid something or failed.
    logger[paid > 0 || failed > 0 ? 'info' : 'debug'](result, 'start grant payment');
    return result;
  },
  [JOB_NAMES.mediaOrphanCleanup]: async (_job, { db, storage, logger }) => {
    const { queued, removed, failed, failures, pending } = await removeOrphanMedia(db, storage);
    // An object the store kept stays queued (media_deletions) and a later run tries it again: one
    // error line each, with how many times the store has refused it, and the run itself does not
    // fail (retrying the job at once would only ask the same store again).
    for (const { storageKey, attempts, err } of failures) {
      logger.error(
        { storageKey, attempts, err },
        'orphan upload object not removed; kept for retry',
      );
    }
    const result = {
      queued,
      removed,
      failed,
      failures: failures.map(({ storageKey, attempts, message }) => ({
        storageKey,
        attempts,
        message,
      })),
      pending,
    };
    logger[queued > 0 || removed > 0 || failed > 0 ? 'info' : 'debug'](
      result,
      'orphan upload clean-up',
    );
    return result;
  },
  [JOB_NAMES.communityRecordsPurge]: async (_job, { db, logger }) => {
    const result = await purgeCommunityRecords(db);
    // Hourly: quiet unless it deleted something.
    logger[result.writeLimitEvents > 0 || result.linkUses > 0 ? 'info' : 'debug'](
      { ...result },
      'community records purge',
    );
    return { ...result };
  },
  [JOB_NAMES.retentionPurge]: async (_job, { db, storage, logger }) => {
    const { ranAt, kinds, failed, failures, kindFailures } = await purgeExpiredRecords(db, storage);
    // As the orphan clean-up's: one error line for each object the store kept, whose key stays
    // queued (`media_deletions`) for `media.orphan_cleanup` — the run does not fail (its rows are
    // gone, and the queue tries the object again).
    for (const { storageKey, err } of failures) {
      logger.error({ storageKey, err }, 'retention purge object not removed');
    }
    // As a scan's market: one error line per kind that failed, and the run itself does not fail —
    // the other kinds went on, and the next day's run tries it again. The failure is recorded
    // (`failed`, owner decision 2026-10-24 14) unless the database refused that too: a line of its
    // own then, for the record the admin screen will not show.
    for (const { kind, err, recordErr } of kindFailures) {
      logger.error({ kind, err }, 'retention purge kind failed');
      if (recordErr !== null) {
        logger.error({ kind, err: recordErr }, 'retention purge failure not recorded');
      }
    }
    const result = {
      ranAt: ranAt.toISOString(),
      kinds,
      failed,
      failures: failures.map(({ storageKey, message }) => ({ storageKey, message })),
      kindFailures: kindFailures.map(({ kind, message, recorded }) => ({
        kind,
        message,
        recorded,
      })),
    };
    // Daily: always a line — what each kind's period was and what it deleted (no personal content).
    logger.info(result, 'retention purge');
    return result;
  },
};

function reportReconciliation(
  result: ReconciliationBatch,
  label: string,
  logger: Logger,
  daily: boolean,
): JobResult {
  for (const { target, err } of result.failures) {
    logger.error({ target, err }, `${label} check failed`);
  }
  const summary = reconciliationBatchSummary(result);
  logger[
    result.mismatched > 0 || result.failed > 0
      ? 'error'
      : daily || result.paused > 0
        ? 'info'
        : 'debug'
  ](summary, label);
  return summary;
}

/**
 * BullMQ stores a job's return value as JSON, and pino serialises the log object the same
 * way: a bigint in either throws. The Coin amount goes out as the decimal string every wire
 * format of this project uses.
 */
function toLoggable(result: Awaited<ReturnType<typeof finalizeMarket>>): JobResult {
  if (result.outcome !== 'settled') return result;
  const { paidCoin, settledAt, ...rest } = result;
  return { ...rest, paidCoin: paidCoin.toString(), settledAt: settledAt.toISOString() };
}

/**
 * A scan's failures do not fail the job (scan.ts: the scan carries on past them, and the
 * next run retries them anyway), so the log is where they must be visible: one error line per
 * market, with the thrown value so the stack and any Postgres code survive. The job result
 * keeps only `{ marketId, message }` of each — BullMQ stores it as JSON, and an Error (or a
 * pg DatabaseError) is not a value to persist that way. The counts line stays at debug when
 * the scan did nothing: it runs every minute.
 */
function reportScan(
  counts: Record<string, number>,
  failures: ScanFailure[],
  what: string,
  done: number,
  logger: Logger,
): JobResult {
  for (const { marketId, err } of failures) {
    logger.error({ marketId, err }, `${what} failed in scan`);
  }
  const result = {
    ...counts,
    failures: failures.map(({ marketId, message }) => ({ marketId, message })),
  };
  logger[done > 0 || failures.length > 0 ? 'info' : 'debug'](result, `${what} scan`);
  return result;
}

export function createProcessor({ generation, ...context }: JobContext): Processor {
  const committedContext = {
    ...context,
    publish: withMarketMakerRecall(context.publish, context.enqueueMarketMakerRecall),
  };
  return async (job) => {
    // Keep the credential out of all other handlers, and reject misrouted jobs before dispatch.
    if (job.queueName === 'generation' || job.name === JOB_NAMES.claudeGenerate) {
      if (job.queueName !== 'generation' || job.name !== JOB_NAMES.claudeGenerate) {
        throw new UnrecoverableError('Invalid generation queue or job');
      }
      const parsed = claudeGenerationJobDataSchema.safeParse(job.data);
      if (!parsed.success) throw new UnrecoverableError('Invalid claude.generate payload');
      try {
        const { runId, status } = await runClaudeGeneration(
          context.db,
          parsed.data,
          generation ?? { fake: false },
        );
        return { runId, status };
      } catch {
        // BullMQ persists the failure and main logs it. Drop upstream error text and causes.
        throw new UnrecoverableError('Claude generation failed');
      }
    }
    if (job.name === JOB_NAMES.sourceAlerts || job.name === JOB_NAMES.operationsDigest) {
      const at = operationsScheduledAt(job);
      if (job.queueName !== 'stats' || !at || !z.strictObject({}).safeParse(job.data).success)
        throw new UnrecoverableError('Invalid monitoring job');
      try {
        if (job.name === JOB_NAMES.sourceAlerts) await scanSourceAlerts(context.db);
        else await recordOperationsDigest(context.db, at);
        return {};
      } catch {
        throw new Error('Operations monitoring failed');
      }
    }
    const weekly = job.name === JOB_NAMES.weeklyPlan;
    if (job.queueName === 'stats' || job.name === JOB_NAMES.seriesScan || weekly) {
      if (job.queueName !== 'stats' || (job.name !== JOB_NAMES.seriesScan && !weekly)) {
        throw new UnrecoverableError('Invalid series queue or job');
      }
      const scheduledAt = seriesScheduledAt(job);
      if (!scheduledAt || !z.strictObject({}).safeParse(job.data).success) {
        throw new UnrecoverableError(`Invalid ${job.name} schedule or payload`);
      }
      try {
        if (weekly) await runWeeklyPlan(context.db, scheduledAt, generation ?? { fake: false });
        else await runSeriesSchedule(context.db, scheduledAt);
        return {};
      } catch {
        // Keep SQL, provider errors and draft data out of Redis.
        throw new Error(weekly ? 'Weekly plan failed' : 'Series scan failed');
      }
    }
    if (job.queueName === 'collection' || job.name === JOB_NAMES.collectionScan) {
      if (job.queueName !== 'collection' || job.name !== JOB_NAMES.collectionScan) {
        throw new UnrecoverableError('Invalid collection queue or job');
      }
      const scheduledAt = collectionScheduledAt(job);
      if (!scheduledAt || !z.strictObject({}).safeParse(job.data).success) {
        throw new UnrecoverableError('Invalid collection.scan schedule or payload');
      }
      try {
        const { status, mode, succeeded, failed, disabled, matchedItems } =
          await runScheduledCollection(
            context.db,
            scheduledAt,
            context.collectionDrain,
            generation,
          );
        return { status, mode, succeeded, failed, disabled, matchedItems };
      } catch {
        // Never let a request URL or source data reach Redis or the failed-job logger.
        throw new UnrecoverableError('Collection scan failed');
      }
    }
    if (job.queueName === 'urgent' || job.name === JOB_NAMES.urgentIssue) {
      if (job.queueName !== 'urgent' || job.name !== JOB_NAMES.urgentIssue) {
        throw new UnrecoverableError('Invalid urgent queue or job');
      }
      const parsed = urgentIssueJobDataSchema.safeParse(job.data);
      if (
        !parsed.success ||
        job.id !== urgentIssueJobId(parsed.data.requestId) ||
        job.opts?.jobId !== job.id ||
        job.opts.attempts !== 1 ||
        job.attemptsMade > 0 ||
        job.attemptsStarted > 1 ||
        job.repeatJobKey ||
        'repeat' in job.opts
      ) {
        throw new UnrecoverableError('Invalid issue.urgent request');
      }
      try {
        await runUrgentIssue(
          context.db,
          parsed.data.requestId,
          context.collectionDrain,
          generation,
        );
        return {};
      } catch {
        throw new UnrecoverableError('Urgent issue failed');
      }
    }
    const handler = HANDLERS[job.name];
    if (!handler) {
      throw new UnrecoverableError(
        `No handler registered for job "${job.name}" on queue "${job.queueName}"`,
      );
    }
    return handler(job, committedContext);
  };
}
