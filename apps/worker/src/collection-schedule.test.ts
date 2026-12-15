import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { expect, it, onTestFinished, vi } from 'vitest';
import {
  collectionScheduledAt,
  createQueue,
  createWorker,
  installJobSchedule,
  JOB_NAMES,
  JOB_SCHEDULES,
} from './queues.js';

const redisTest = it.skipIf(!process.env.TEST_REDIS_URL);
const schedules = JOB_SCHEDULES.filter((s) => s.queue === 'collection');
const morning = schedules.find((s) => s.id === 'collection-scan-day')!;
const eight = Date.parse('2026-12-15T08:00:00+09:00');

async function startQueue(lockDuration = 30_000) {
  const connection = new Redis(process.env.TEST_REDIS_URL!, { maxRetriesPerRequest: null });
  const prefix = `test-collection-${randomUUID()}`;
  const queue = createQueue('collection', connection, { prefix });
  const worker = createWorker('collection', vi.fn(), connection, { prefix, lockDuration });
  onTestFinished(async () => {
    vi.restoreAllMocks();
    await worker.close();
    await queue.obliterate({ force: true });
    await queue.close();
    await connection.quit();
  });
  await worker.waitUntilReady();
  await queue.setGlobalConcurrency(1);
  return { queue, worker, prefix, connection };
}

redisTest(
  'round-trips both collection schedules through Redis without duplicating slots on restart',
  async () => {
    const { queue, worker } = await startQueue();
    for (let boot = 0; boot < 2; boot++) {
      for (const schedule of schedules) await installJobSchedule(queue, schedule);
    }

    const registered = await queue.getJobSchedulers(0, -1, true);
    const delayed = await queue.getDelayed();
    expect(registered).toHaveLength(2);
    expect(delayed).toHaveLength(2);
    for (const { id, name, repeat } of schedules) {
      const saved = registered.find((s) => s.key === id);
      expect(saved).toMatchObject({ name, ...repeat });
      expect(saved?.next).toBeTypeOf('number');
      expect(delayed.find((job) => job.repeatJobKey === id)).toMatchObject({
        name,
        opts: { prevMillis: saved!.next, repeat },
      });
    }

    // Advance only the worker's clock after reading the stored jobs. Both are
    // due at once, so neither scheduler's following slot can overtake them.
    vi.spyOn(Date, 'now').mockReturnValue(registered[1]!.next! + 1);
    for (const { key, next, pattern, tz } of registered) {
      const token = randomUUID();
      const job = await worker.getNextJob(token, { block: false });
      expect(job).toMatchObject({
        queueName: 'collection',
        name: JOB_NAMES.collectionScan,
        repeatJobKey: key,
        opts: { attempts: 1, prevMillis: next, repeat: { pattern, tz } },
      });
      expect(job.data).toEqual({});
      expect(collectionScheduledAt(job)).toEqual(new Date(next!));
      await job.moveToCompleted({}, token, false);
    }
    expect(await queue.getDelayedCount()).toBe(2);
  },
);

redisTest.each(['delayed', 'waiting'] as const)(
  'keeps a %s 08:00 scan on an 08:01 restart and schedules 08:15 on delivery',
  async (state) => {
    const { queue, worker } = await startQueue();
    const now = vi.spyOn(Date, 'now').mockReturnValue(eight - 60_000);
    await installJobSchedule(queue, morning);
    const [pending] = await queue.getDelayed();
    expect(pending?.opts.prevMillis).toBe(eight);

    now.mockReturnValue(eight + 60_000);
    if (state === 'waiting') await pending!.promote();
    await installJobSchedule(queue, morning);
    expect((await queue.getJobs([state])).map((job) => job.id)).toEqual([pending!.id]);
    const token = randomUUID();
    const job = await worker.getNextJob(token, { block: false });
    expect(job.id).toBe(pending!.id);
    expect(collectionScheduledAt(job)).toEqual(new Date(eight));
    await job.moveToCompleted({}, token, false);
    expect((await queue.getDelayed()).map((next) => next.opts.prevMillis)).toEqual([
      eight + 15 * 60_000,
    ]);
  },
);

redisTest('replaces a pending iteration when the configured cron pattern changes', async () => {
  const { queue } = await startQueue();
  vi.spyOn(Date, 'now').mockReturnValue(eight - 60_000);
  await queue.upsertJobScheduler(
    morning.id,
    { ...morning.repeat, pattern: '30 8 * * *' },
    { name: morning.name },
  );
  await installJobSchedule(queue, morning);
  expect((await queue.getDelayed()).map((job) => job.opts.prevMillis)).toEqual([eight]);
});

redisTest(
  'fails a stalled repeatable scan before a second worker can call the processor',
  async () => {
    const { queue, worker, prefix, connection } = await startQueue(100);
    const realNow = Date.now;
    const now = vi.spyOn(Date, 'now').mockReturnValue(eight - 60_000);
    await installJobSchedule(queue, morning);
    const shift = eight + 60_000 - realNow();
    now.mockImplementation(() => realNow() + shift);

    // Simulate a worker disappearing after starting its scan. Do not renew the
    // real Redis lock or acknowledge the job. BullMQ's stalled checker retries it.
    const job = await worker.getNextJob(randomUUID(), { block: false });
    expect(job.attemptsStarted).toBe(1);
    expect(collectionScheduledAt(job)).toEqual(new Date(eight));
    await worker.close();

    const processor = vi.fn(() => Promise.resolve({}));
    const replacement = createWorker('collection', processor, connection, {
      prefix,
      stalledInterval: 50,
    });
    const running = replacement.run();
    try {
      await vi.waitFor(
        async () => {
          const retry = await queue.getJob(job.id!);
          expect(retry?.attemptsStarted).toBe(2);
          expect(retry?.stalledCounter).toBe(1);
          expect(await retry!.getState()).toBe('failed');
        },
        { timeout: 3000 },
      );
      expect(processor).not.toHaveBeenCalled();
      expect((await queue.getDelayed()).map((next) => next.opts.prevMillis)).toEqual([
        eight + 15 * 60_000,
      ]);
    } finally {
      await replacement.close();
      await running;
    }
  },
);
