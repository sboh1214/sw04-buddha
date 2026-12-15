import {
  JOB_NAMES as SHARED_JOB_NAMES,
  QUEUE_NAMES as SHARED_QUEUE_NAMES,
  type ClaudeGenerationJobData,
} from '@buddha/shared';
import { getNextMillis, Queue, Worker } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';
import {
  BULLMQ_REDIS_OPTIONS,
  createQueue,
  createWorker,
  DEFAULT_JOB_OPTIONS,
  enqueueClaudeGeneration,
  JOB_NAMES,
  JOB_SCHEDULES,
  OUTBOUND_QUEUES,
  QUEUE_JOBS,
  QUEUE_NAMES,
} from './queues.js';

// Exercise the real cron calculation, without constructing Redis connections.
vi.mock('bullmq', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  Queue: vi.fn(),
  Worker: vi.fn(),
}));

describe('queues', () => {
  it('declares all worker queues, including separate generation and collection queues', () => {
    expect(QUEUE_NAMES).toEqual([
      'markets',
      'maker',
      'audit',
      'stats',
      'wallet',
      'media',
      'community',
      'retention',
      'generation',
      'collection',
      'urgent',
    ]);
  });

  it('takes its names from @buddha/shared, the module the API produces with', () => {
    // Identity, not equality: the API's `market.close` add and the worker's handler map must
    // read the same strings from the same module (jobs.ts), or a rename splits them.
    expect(QUEUE_NAMES).toBe(SHARED_QUEUE_NAMES);
    expect(JOB_NAMES).toBe(SHARED_JOB_NAMES);
  });

  it('assigns every job to exactly one queue', () => {
    // The market jobs in their lifecycle order: #152's confirmation between the close and the
    // payout.
    expect(QUEUE_JOBS.markets).toEqual([
      JOB_NAMES.marketMakerRecall,
      JOB_NAMES.marketOpen,
      JOB_NAMES.marketClose,
      JOB_NAMES.marketResolve,
      JOB_NAMES.marketFinalize,
    ]);
    expect(QUEUE_JOBS.audit).toEqual([JOB_NAMES.ledgerAudit, JOB_NAMES.marketAudit]);
    expect(QUEUE_JOBS.stats).toEqual([
      JOB_NAMES.marketTraderCount,
      JOB_NAMES.seriesScan,
      JOB_NAMES.weeklyPlan,
      JOB_NAMES.sourceAlerts,
      JOB_NAMES.operationsDigest,
    ]);
    expect(QUEUE_JOBS.generation).toEqual([JOB_NAMES.claudeGenerate]);
    expect(QUEUE_JOBS.collection).toEqual([JOB_NAMES.collectionScan]);
    expect(QUEUE_JOBS.urgent).toEqual([JOB_NAMES.urgentIssue]);
    expect(OUTBOUND_QUEUES).toEqual(['generation', 'collection', 'urgent', 'stats']);
    const assigned = Object.values(QUEUE_JOBS).flat();
    expect([...assigned].sort()).toEqual([...Object.values(JOB_NAMES)].sort());
    expect(new Set(assigned).size).toBe(assigned.length);
  });

  it('keeps the shared connection unbounded, which is why the publisher has its own', () => {
    // `null` is BullMQ's requirement — a blocking read must not fail on a reconnect — and is
    // exactly what makes this connection unusable for a PUBLISH: ioredis flushes its offline
    // queue with an error only when the option is a number, so a command queued here is never
    // rejected. A `commandTimeout` cannot make up for it either, because ioredis arms that timer
    // for blocking commands too and would reject BRPOPLPUSH/BZPOPMIN every bound. The bounds
    // live on `createPublisherRedis` (realtime.ts) instead; this case is here so the next reader
    // does not try the one-line version.
    expect(BULLMQ_REDIS_OPTIONS.maxRetriesPerRequest).toBeNull();
    expect(BULLMQ_REDIS_OPTIONS).not.toHaveProperty('commandTimeout');
    expect(BULLMQ_REDIS_OPTIONS).not.toHaveProperty('socketTimeout');
    // The 1s..20s backoff BullMQ applies to connections it creates itself.
    expect(BULLMQ_REDIS_OPTIONS.retryStrategy(1)).toBeGreaterThanOrEqual(1_000);
    expect(BULLMQ_REDIS_OPTIONS.retryStrategy(20)).toBe(20_000);
  });

  it('uses 3 attempts with exponential backoff by default', () => {
    expect(DEFAULT_JOB_OPTIONS.attempts).toBe(3);
    expect(DEFAULT_JOB_OPTIONS.backoff).toEqual({ type: 'exponential', delay: 1_000 });
  });

  it('uses the same BullMQ id for one generation run with a single attempt and no schedule', async () => {
    const add = vi.fn<Queue<ClaudeGenerationJobData>['add']>().mockResolvedValue({} as never);
    const queue = { name: 'generation', add };
    const runId = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
    const data = { runId, kind: 'classification', trigger: 'scheduled' } as const;
    await enqueueClaudeGeneration(queue, data);
    await enqueueClaudeGeneration(queue, { ...data, runId: runId.toUpperCase() });
    expect(add).toHaveBeenCalledWith('claude.generate', data, {
      jobId: `claude.generate.${runId}`,
      attempts: 1,
    });
    expect(add.mock.calls[1]![2]).toEqual(add.mock.calls[0]![2]);
    expect(JOB_SCHEDULES.map((schedule) => schedule.queue)).not.toContain('generation');
  });

  it('refuses misrouted or extra generation data and bounds registration failures', async () => {
    const add = vi.fn<Queue<ClaudeGenerationJobData>['add']>();
    const queue = { name: 'generation', add };
    const runId = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
    const data = { runId, kind: 'draft', trigger: 'manual' } as const;
    const extra = { ...data, prompt: 'private' };
    await expect(enqueueClaudeGeneration({ name: 'maker', add }, data)).rejects.toThrow(
      'Invalid generation queue',
    );
    await expect(enqueueClaudeGeneration(queue, extra)).rejects.toThrow(
      /^Invalid claude\.generate payload$/,
    );
    expect(add).not.toHaveBeenCalled();
    add
      .mockRejectedValueOnce(new Error('private'))
      .mockReturnValueOnce(new Promise(() => undefined));
    await expect(enqueueClaudeGeneration(queue, data)).rejects.toThrow(
      /^Could not enqueue claude\.generate$/,
    );
    await expect(enqueueClaudeGeneration(queue, data, 10)).rejects.toThrow(
      /^Could not enqueue claude\.generate$/,
    );
  });

  it.each(['collection', 'urgent'] as const)(
    'gives each %s job a single attempt without stall replay',
    (name) => {
      const processor = vi.fn();
      createQueue(name, {});
      createWorker(name, processor, {});
      expect(Queue).toHaveBeenCalledWith(name, {
        connection: {},
        defaultJobOptions: { ...DEFAULT_JOB_OPTIONS, attempts: 1 },
      });
      expect(Worker).toHaveBeenCalledWith(
        name,
        processor,
        expect.objectContaining({
          concurrency: 1,
          maxStartedAttempts: 1,
          maxStalledCount: 0,
          autorun: false,
        }),
      );
    },
  );

  it('waits for shutdown handlers before weekly planning and retains retries for local scans', () => {
    const processor = vi.fn();
    createQueue('stats', {});
    createWorker('stats', processor, {});
    expect(Queue).toHaveBeenCalledWith('stats', {
      connection: {},
      defaultJobOptions: DEFAULT_JOB_OPTIONS,
    });
    expect(Worker).toHaveBeenCalledWith(
      'stats',
      processor,
      expect.objectContaining({ concurrency: 1, autorun: false }),
    );
  });

  it('keeps scheduler ids stable and assigns only jobs registered on that queue', () => {
    expect(JOB_SCHEDULES.map((schedule) => schedule.id)).toEqual([
      'market-maker-recall-scan',
      'market-maker-scan',
      'ledger-audit-daily',
      'market-audit-scan',
      'market-open-scan',
      'market-close-scan',
      'market-resolve-scan',
      'market-finalize-scan',
      'start-grant-pay',
      'media-orphan-cleanup',
      'community-records-purge',
      'retention-purge-daily',
      'collection-scan-day',
      'collection-scan-night',
      'series-scan-daily',
      'series-weekly-plan',
      'operations-sources',
      'operations-digest',
    ]);
    const byId = Object.fromEntries(JOB_SCHEDULES.map((schedule) => [schedule.id, schedule]));
    expect(byId['series-scan-daily']).toMatchObject({
      queue: 'stats',
      name: JOB_NAMES.seriesScan,
      repeat: { pattern: '0 8 * * *', tz: 'Asia/Seoul' },
    });
    expect(byId['series-weekly-plan']).toMatchObject({
      queue: 'stats',
      name: JOB_NAMES.weeklyPlan,
      repeat: { pattern: '0 9 * * 1', tz: 'Asia/Seoul' },
    });
    expect(byId['operations-sources']).toMatchObject({
      queue: 'stats',
      name: JOB_NAMES.sourceAlerts,
      repeat: { pattern: '*/15 * * * *', tz: 'Asia/Seoul' },
    });
    expect(byId['operations-digest']).toMatchObject({
      queue: 'stats',
      name: JOB_NAMES.operationsDigest,
      repeat: { pattern: '0 9,18 * * *', tz: 'Asia/Seoul' },
    });
    expect(byId['market-maker-scan']).toEqual({
      id: 'market-maker-scan',
      queue: 'maker',
      name: JOB_NAMES.marketMakerScan,
      repeat: { pattern: '* * * * *', tz: 'Asia/Seoul' },
    });
    expect(byId['ledger-audit-daily']).toMatchObject({
      queue: 'audit',
      name: JOB_NAMES.ledgerAudit,
      repeat: { pattern: '0 4 * * *', tz: 'Asia/Seoul' },
    });
    expect(byId['market-audit-scan']).toMatchObject({
      queue: 'audit',
      name: JOB_NAMES.marketAudit,
      repeat: { pattern: '* * * * *', tz: 'Asia/Seoul' },
    });
    // #21 (ADR-0100): the scheduled markets are opened within a minute of their scheduled open.
    expect(byId['market-open-scan']).toMatchObject({
      queue: 'markets',
      name: JOB_NAMES.marketOpen,
      repeat: { pattern: '* * * * *', tz: 'Asia/Seoul' },
    });
    expect(byId['market-close-scan']).toMatchObject({
      queue: 'markets',
      name: JOB_NAMES.marketClose,
      repeat: { pattern: '* * * * *', tz: 'Asia/Seoul' },
    });
    // #152 (ADR-0103): the provisional results are confirmed within a minute of their deadline.
    expect(byId['market-resolve-scan']).toMatchObject({
      queue: 'markets',
      name: JOB_NAMES.marketResolve,
      repeat: { pattern: '* * * * *', tz: 'Asia/Seoul' },
    });
    expect(byId['market-finalize-scan']).toMatchObject({
      queue: 'markets',
      name: JOB_NAMES.marketFinalize,
      repeat: { pattern: '* * * * *', tz: 'Asia/Seoul' },
    });
    // #70 (ADR-0071): the waiting start grants are paid within a minute of an amount being set.
    expect(byId['start-grant-pay']).toMatchObject({
      queue: 'wallet',
      name: JOB_NAMES.startGrantPay,
      repeat: { pattern: '* * * * *', tz: 'Asia/Seoul' },
    });
    // #46 (ADR-0073): the uploads no post took are removed within the hour after their 24 hours.
    expect(byId['media-orphan-cleanup']).toMatchObject({
      queue: 'media',
      name: JOB_NAMES.mediaOrphanCleanup,
      repeat: { pattern: '17 * * * *', tz: 'Asia/Seoul' },
    });
    // #187 (ADR-0083): the write limits' and the link rules' records past their 24-hour windows.
    expect(byId['community-records-purge']).toMatchObject({
      queue: 'community',
      name: JOB_NAMES.communityRecordsPurge,
      repeat: { pattern: '37 * * * *', tz: 'Asia/Seoul' },
    });
    // #184 (ADR-0087): the records past their retention period, once a day in the quiet hours.
    expect(byId['retention-purge-daily']).toMatchObject({
      queue: 'retention',
      name: JOB_NAMES.retentionPurge,
      repeat: { pattern: '30 4 * * *', tz: 'Asia/Seoul' },
    });
    // A scan carries no market id: that is what makes the handler scan (marketJobDataSchema).
    for (const schedule of JOB_SCHEDULES) {
      expect(schedule).not.toHaveProperty('data');
    }
    // Every scheduled job runs on the queue its name belongs to, and ids are unique
    // (`upsertJobScheduler` is keyed by id: a duplicate would silently replace the other).
    for (const schedule of JOB_SCHEDULES) {
      expect(QUEUE_JOBS[schedule.queue]).toContain(schedule.name);
    }
    expect(new Set(JOB_SCHEDULES.map((schedule) => schedule.id)).size).toBe(JOB_SCHEDULES.length);
  });

  it('runs exactly 61 general and eight overnight slots per Seoul day, with no overlap', () => {
    const scans = JOB_SCHEDULES.filter((s) => s.queue === 'collection');
    expect(scans.map((s) => s.repeat)).toEqual([
      { pattern: '*/15 8-22 * * *', tz: 'Asia/Seoul' },
      { pattern: '0 0-7,23 * * *', tz: 'Asia/Seoul' },
    ]);
    const midnight = Date.parse('2026-12-15T00:00:00+09:00');
    const minutes: number[] = [];
    for (const { repeat } of scans) {
      let cursor = midnight - 1;
      for (;;) {
        const next = getNextMillis(cursor, repeat);
        if (next === undefined || next >= midnight + 86_400_000) break;
        minutes.push((next - midnight) / 60_000);
        cursor = next;
      }
    }
    expect(minutes.sort((a, b) => a - b)).toEqual([
      ...Array.from({ length: 8 }, (_, hour) => hour * 60),
      ...Array.from({ length: 61 }, (_, i) => 8 * 60 + i * 15),
    ]);
  });
});
