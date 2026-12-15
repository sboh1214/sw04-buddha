/**
 * MarketJobs against the docker `test` profile Redis (TEST_REDIS_URL): what the API registers
 * in the `markets` queue is inspected with a second BullMQ Queue, the way the worker will find
 * it — job id, name, data, delay and options — and the best-effort contract (never throws,
 * bounded on a Redis that never answers) is pinned. Skips when TEST_* are unset.
 */
import { randomUUID } from 'node:crypto';
import { JOB_NAMES, marketCloseJobId, marketOpenJobId, marketResolveJobId } from '@buddha/shared';
import { Logger } from '@nestjs/common';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRedisClient } from '../infra/redis/redis.provider.js';
import { hasTestInfra } from '../test/setup-env.js';
import { MARKETS_QUEUE, MARKET_JOB_TIMEOUT_MS, MarketJobs } from './market-jobs.service.js';

const MARKET_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const OTHER_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const HOUR_MS = 60 * 60 * 1000;

describe.skipIf(!hasTestInfra)('MarketJobs (integration)', () => {
  let producer: Redis;
  let inspector: Redis;
  let jobs: MarketJobs;
  /** The worker's view of the queue: a plain Queue on its own client. */
  let queue: Queue;

  beforeAll(() => {
    const url = process.env.TEST_REDIS_URL!;
    producer = createRedisClient(url);
    inspector = new Redis(url, { maxRetriesPerRequest: null });
    queue = new Queue(MARKETS_QUEUE, { connection: inspector });
    jobs = new MarketJobs(producer);
  });
  afterAll(async () => {
    await jobs?.onApplicationShutdown();
    await queue?.close();
    await inspector?.quit();
    await producer?.quit();
  });
  beforeEach(async () => {
    // Every set of the queue, so a job left by an earlier file (or the worker suite, which
    // consumes the same queue name) cannot stand in for one this test registered.
    await queue.obliterate({ force: true });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('deduplicates urgent requests by id and sends only that id on a separate queue (#443)', async () => {
    const urgent = new Queue('urgent', { connection: inspector });
    const requestId = randomUUID();
    const jobId = `issue.urgent.${requestId}`;
    try {
      await jobs.enqueueUrgentIssue(requestId.toUpperCase());
      await jobs.enqueueUrgentIssue(requestId);
      const job = await urgent.getJob(jobId);
      expect(job?.name).toBe(JOB_NAMES.urgentIssue);
      expect(job?.data).toEqual({ requestId });
      expect(job?.opts).toMatchObject({
        jobId,
        attempts: 1,
        removeOnComplete: true,
        removeOnFail: true,
      });
      expect((await urgent.getWaiting()).filter((item) => item.id === jobId)).toHaveLength(1);
    } finally {
      await urgent.remove(jobId);
      await urgent.close();
    }
  });

  it('never passes invalid input or Redis error details to the urgent request caller', async () => {
    const add = vi.spyOn(Queue.prototype, 'add').mockRejectedValue(new Error('secret'));
    await expect(jobs.enqueueUrgentIssue('secret')).rejects.toThrow(/^Invalid urgent request ID$/);
    expect(add).not.toHaveBeenCalled();
    await expect(jobs.enqueueUrgentIssue(randomUUID())).rejects.toThrow(
      /^Could not enqueue urgent issue$/,
    );
  });

  it.each([
    ['validation', 'enqueueSemanticReview'],
    ['weekly', 'enqueueSeriesPlan'],
  ] as const)(
    'queues only a manual %s run ID and deduplicates explicit requeues',
    async (kind, method) => {
      const generation = new Queue('generation', { connection: inspector });
      const runId = randomUUID();
      const jobId = `${JOB_NAMES.claudeGenerate}.${runId}`;
      try {
        await jobs[method](runId.toUpperCase());
        await jobs[method](runId);
        const job = await generation.getJob(jobId);
        expect(job?.name).toBe(JOB_NAMES.claudeGenerate);
        expect(job?.data).toEqual({
          runId,
          kind,
          trigger: 'manual',
          ...(kind === 'weekly' ? { planVersion: 1 } : {}),
        });
        expect(job?.opts).toMatchObject({
          jobId,
          attempts: 1,
          removeOnComplete: true,
          removeOnFail: true,
        });
        expect((await generation.getWaiting()).filter((item) => item.id === jobId)).toHaveLength(1);
      } finally {
        await generation.remove(jobId);
        await generation.close();
      }
    },
  );

  it('keeps invalid manual run IDs out of the generation queue', async () => {
    const add = vi.spyOn(Queue.prototype, 'add');
    await expect(jobs.enqueueSeriesPlan('private text')).rejects.toThrow(
      /^Invalid manual generation run ID$/,
    );
    expect(add).not.toHaveBeenCalled();
  });

  it('registers all affected makers in one bulk request and preserves per-market deduplication', async () => {
    const maker = new Queue<{ marketId: string; generation: string }>('maker', {
      connection: inspector,
    });
    const work = [
      { marketId: randomUUID(), generation: 3n },
      { marketId: randomUUID(), generation: 4n },
    ];
    const bulk = vi.spyOn(Queue.prototype, 'addBulk');
    try {
      await jobs.refreshMarketMakers(work);
      expect(bulk).toHaveBeenCalledOnce();
      await jobs.refreshMarketMakers(work);
      for (const { marketId, generation } of work) {
        const pending = (await maker.getWaiting()).filter((j) => j.data.marketId === marketId);
        expect(pending).toHaveLength(1);
        expect(pending[0]).toMatchObject({
          name: JOB_NAMES.marketMakerRefresh,
          data: { marketId, generation: String(generation) },
          opts: { deduplication: { id: marketId, keepLastIfActive: true } },
        });
        await pending[0]!.remove();
      }
    } finally {
      await maker.close();
    }
  });

  it('registers a separate immediate recall and deduplicates pending terminal triggers', async () => {
    await jobs.recallMarketMaker(MARKET_ID);
    await jobs.recallMarketMaker(MARKET_ID);
    const pending = await queue.getJobs(['waiting', 'delayed']);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      name: JOB_NAMES.marketMakerRecall,
      data: { marketId: MARKET_ID },
      delay: 0,
    });
    expect(pending[0]!.opts).toMatchObject({
      attempts: 3,
      removeOnComplete: true,
      deduplication: { id: `${JOB_NAMES.marketMakerRecall}.${MARKET_ID}` },
    });
  });

  it('registers market.close for the market at closeAt, delayed from the DB instant given', async () => {
    const now = new Date('2026-09-09T00:00:00.000Z');
    const closeAt = new Date(now.getTime() + 3 * HOUR_MS);
    await jobs.scheduleClose(MARKET_ID, closeAt, now);

    const job = await queue.getJob(marketCloseJobId(MARKET_ID, closeAt));
    expect(job).toBeDefined();
    expect(job!.name).toBe(JOB_NAMES.marketClose);
    expect(job!.data).toEqual({ marketId: MARKET_ID });
    // Exactly `closeAt - now` on the clock the caller passed, not on this machine's: the two
    // instants above are far from Date.now() on purpose, so a delay computed from the wall
    // clock would be nowhere near 3 h.
    expect(job!.delay).toBe(3 * HOUR_MS);
    expect(job!.opts).toMatchObject({
      jobId: marketCloseJobId(MARKET_ID, closeAt),
      attempts: 3,
      backoff: { type: 'exponential', delay: 1_000 },
      removeOnComplete: true,
      removeOnFail: { count: 1_000 },
    });
    expect(await queue.getDelayedCount()).toBe(1);
  });

  it('registers market.resolve at the dispute deadline, delayed from the approval’s instant, and a past close is due now (#152)', async () => {
    // ADR-0103: the approval fixed the deadline at its instant plus the window (a day here), so
    // the job waits exactly that long under an id that carries the deadline.
    const publishedAt = new Date('2026-09-09T00:00:00.123Z');
    const disputeDeadline = new Date(publishedAt.getTime() + 24 * HOUR_MS);
    await jobs.scheduleResolve(MARKET_ID, disputeDeadline, publishedAt);
    const resolve = await queue.getJob(marketResolveJobId(MARKET_ID, disputeDeadline));
    expect(resolve).toMatchObject({
      id: `market.resolve.${MARKET_ID}.${String(disputeDeadline.getTime())}`,
      name: JOB_NAMES.marketResolve,
      data: { marketId: MARKET_ID },
      delay: 24 * HOUR_MS,
    });
    expect(resolve!.opts).toMatchObject({
      attempts: 3,
      backoff: { type: 'exponential', delay: 1_000 },
      removeOnComplete: true,
      removeOnFail: { count: 1_000 },
    });
    expect(await queue.getDelayedCount()).toBe(1);
    expect(await queue.getWaitingCount()).toBe(0);
    // Nothing moves a deadline in #152, so nothing takes the job back; and the finalize is the
    // worker's own since #152 (it registers it after its confirmation).
    expect('cancelResolve' in jobs).toBe(false);
    expect('scheduleFinalize' in jobs).toBe(false);

    // A close time that expired before the registration ran: registered without delay rather
    // than refused, so the worker picks it up at once.
    const past = new Date(publishedAt.getTime() - HOUR_MS);
    await jobs.scheduleClose(OTHER_ID, past, publishedAt);
    const due = await queue.getJob(marketCloseJobId(OTHER_ID, past));
    expect(due).toBeDefined();
    expect(due!.delay).toBe(0);
    expect(await queue.getWaitingCount()).toBe(1);
  });

  it('keeps one job per (market, instant): a repeat registration neither throws nor duplicates', async () => {
    const now = new Date();
    const closeAt = new Date(now.getTime() + HOUR_MS);
    await jobs.scheduleClose(MARKET_ID, closeAt, now);
    await jobs.scheduleClose(MARKET_ID, closeAt, new Date(now.getTime() + 1_000));
    expect(await queue.getJobCountByTypes('delayed', 'waiting')).toBe(1);
    // The first registration stands (its delay was computed from the earlier `now`).
    expect((await queue.getJob(marketCloseJobId(MARKET_ID, closeAt)))!.delay).toBe(HOUR_MS);

    // A different instant for the same market is a different job: what a close a supplement
    // extended (#80) relies on.
    const later = new Date(closeAt.getTime() + HOUR_MS);
    await jobs.scheduleClose(MARKET_ID, later, now);
    expect(await queue.getJobCountByTypes('delayed', 'waiting')).toBe(2);
  });

  it('registers market.open at the scheduled open, delayed from the DB instant, and cancels it by (market, instant) (#21)', async () => {
    const now = new Date('2026-11-02T00:00:00.000Z');
    const scheduledOpenAt = new Date(now.getTime() + 2 * HOUR_MS);
    const closeAt = new Date(now.getTime() + 5 * HOUR_MS);
    await jobs.scheduleOpen(MARKET_ID, scheduledOpenAt, now);
    await jobs.scheduleClose(MARKET_ID, closeAt, now);
    await jobs.scheduleOpen(OTHER_ID, scheduledOpenAt, now);

    const job = await queue.getJob(marketOpenJobId(MARKET_ID, scheduledOpenAt));
    expect(job).toMatchObject({
      id: `market.open.${MARKET_ID}.${String(scheduledOpenAt.getTime())}`,
      name: JOB_NAMES.marketOpen,
      data: { marketId: MARKET_ID },
      // `scheduledOpenAt - now` on the clock the caller passed, as the close's.
      delay: 2 * HOUR_MS,
    });
    expect(job!.opts).toMatchObject({
      jobId: marketOpenJobId(MARKET_ID, scheduledOpenAt),
      attempts: 3,
      backoff: { type: 'exponential', delay: 1_000 },
      removeOnComplete: true,
      removeOnFail: { count: 1_000 },
    });
    // A repeat registration of the same instant keeps the one job; another instant is another.
    await jobs.scheduleOpen(MARKET_ID, scheduledOpenAt, new Date(now.getTime() + 1_000));
    expect(await queue.getDelayedCount()).toBe(3);
    const earlier = new Date(scheduledOpenAt.getTime() - HOUR_MS);
    await jobs.scheduleOpen(MARKET_ID, earlier, now);
    expect(await queue.getDelayedCount()).toBe(4);

    // A reschedule removes the job of the instant it moved from; only that one.
    await jobs.cancelOpen(MARKET_ID, scheduledOpenAt);
    expect(await queue.getJob(marketOpenJobId(MARKET_ID, scheduledOpenAt))).toBeUndefined();
    expect(await queue.getJob(marketOpenJobId(MARKET_ID, earlier))).toBeDefined();
    expect(await queue.getJob(marketOpenJobId(OTHER_ID, scheduledOpenAt))).toBeDefined();
    expect(await queue.getJob(marketCloseJobId(MARKET_ID, closeAt))).toBeDefined();
    // Already gone: no throw, no warning.
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await expect(jobs.cancelOpen(MARKET_ID, scheduledOpenAt)).resolves.toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    expect(await queue.getDelayedCount()).toBe(3);
  });

  it('cancels the registered job by (market, instant) and tolerates one that is not there', async () => {
    const now = new Date();
    const closeAt = new Date(now.getTime() + HOUR_MS);
    await jobs.scheduleClose(MARKET_ID, closeAt, now);
    await jobs.scheduleResolve(MARKET_ID, closeAt, now);
    await jobs.scheduleClose(OTHER_ID, closeAt, now);

    await jobs.cancelClose(MARKET_ID, closeAt);
    expect(await queue.getJob(marketCloseJobId(MARKET_ID, closeAt))).toBeUndefined();
    // Only that one: the other market's job at the same instant and this market's resolve at
    // that instant are untouched.
    expect(await queue.getJob(marketCloseJobId(OTHER_ID, closeAt))).toBeDefined();
    expect(await queue.getJob(marketResolveJobId(MARKET_ID, closeAt))).toBeDefined();

    // Already gone (the worker ran it, or it was never added): no throw, nothing else removed.
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await expect(jobs.cancelClose(MARKET_ID, closeAt)).resolves.toBeUndefined();
    await expect(
      jobs.cancelClose(OTHER_ID, new Date(closeAt.getTime() + 1)),
    ).resolves.toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    expect(await queue.getJobCountByTypes('delayed', 'waiting')).toBe(2);
  });

  it('never throws and never parks the caller when Redis is unreachable', async () => {
    // Port 1 refuses every connect; ioredis keeps retrying and BullMQ waits for a `ready` that
    // never comes, so without the bound a transition's HTTP response would hang here after
    // its COMMIT. Both calls must come back on the bound, warning, with nothing thrown.
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const dead = createRedisClient('redis://127.0.0.1:1');
    const isolated = new MarketJobs(dead);
    try {
      const now = new Date();
      const closeAt = new Date(now.getTime() + HOUR_MS);
      const started = Date.now();
      await expect(isolated.scheduleClose(MARKET_ID, closeAt, now)).resolves.toBeUndefined();
      await expect(isolated.cancelClose(MARKET_ID, closeAt)).resolves.toBeUndefined();
      const elapsed = Date.now() - started;
      expect(elapsed).toBeGreaterThanOrEqual(2 * MARKET_JOB_TIMEOUT_MS - 50);
      expect(elapsed).toBeLessThan(2 * MARKET_JOB_TIMEOUT_MS + 2_000);
      const messages = warn.mock.calls.map((call) => String(call[0]));
      expect(messages.some((m) => m.startsWith('could not schedule market.close.'))).toBe(true);
      expect(messages.some((m) => m.startsWith('could not cancel market.close.'))).toBe(true);
      // Nothing reached the real queue.
      expect(await queue.getJobCountByTypes('delayed', 'waiting')).toBe(0);
    } finally {
      await isolated.onApplicationShutdown();
      dead.disconnect();
    }
  });
});
