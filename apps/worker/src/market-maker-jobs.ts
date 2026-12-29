import { randomUUID } from 'node:crypto';
import { JOB_NAMES, marketMakerJobId, type MarketMakerJobData } from '@buddha/shared';
import type { Queue } from 'bullmq';
import type { Logger } from 'pino';
import { ENQUEUE_TIMEOUT_MS } from './market-jobs.js';

export type EnqueueMarketMaker = (
  marketId: string,
  generation: bigint,
  batch?:
    | { dueAt: Date; delayMs: number; retryRunId?: never }
    | { retryRunId: string; dueAt?: never; delayMs?: never },
) => Promise<void>;

// A delayed registration must never occupy the ordinary market key: a
// protection, cancellation or control can arrive while this timer waits.
const batchPrefix = (marketId: string) => `${marketId}.normal.`;
const retryPrefix = (marketId: string) => `${marketId}.retry.`;
export function marketMakerRetryRunId(marketId: string, key?: string) {
  const prefix = retryPrefix(marketId);
  return key?.startsWith(prefix) ? key.slice(prefix.length) : undefined;
}
export function marketMakerBatchDueAt(marketId: string, key?: string) {
  const prefix = batchPrefix(marketId);
  if (!key?.startsWith(prefix)) return undefined;
  const at = Number(key.slice(prefix.length));
  return Number.isSafeInteger(at) && at > 0 ? at : undefined;
}

/** Best effort after COMMIT. A failed registration never undoes a committed market/fill. */
export function createEnqueueMarketMaker(
  queue: Pick<Queue<MarketMakerJobData>, 'add'>,
  logger: Logger,
  timeoutMs = ENQUEUE_TIMEOUT_MS,
): EnqueueMarketMaker {
  return async (marketId, generation, batch) => {
    const jobId = marketMakerJobId(marketId, generation, randomUUID());
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`add ${jobId} timed out`)), timeoutMs);
      });
      const add = queue.add(
        JOB_NAMES.marketMakerRefresh,
        { marketId, generation: generation.toString() },
        {
          jobId,
          // A member's fill can dirty the market and enqueue while this job is still active.
          // Keep one latest follow-up instead of discarding it until the minute scan; its
          // queued generation is only a hint and the locked cycle reads current durable work.
          ...(batch?.dueAt ? { delay: batch.delayMs } : {}),
          deduplication: {
            id: batch?.dueAt
              ? batchPrefix(marketId) + batch.dueAt.getTime()
              : batch?.retryRunId
                ? retryPrefix(marketId) + batch.retryRunId
                : marketId,
            keepLastIfActive: true,
          },
          removeOnComplete: true,
        },
      );
      add.catch(() => undefined);
      await Promise.race([add, timeout]);
    } catch (err) {
      logger.warn(
        { err, jobId, marketId },
        'market maker not enqueued; the minute scan retries durable work',
      );
    } finally {
      clearTimeout(timer);
    }
  };
}
