import { randomUUID } from 'node:crypto';
import type * as Database from '@buddha/db';
import { runSeriesSchedule } from '@buddha/db';
import { JOB_NAMES } from '@buddha/shared';
import { Job, UnrecoverableError, type JobSchedulerJobOptions, type Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueue, createWorker, installJobSchedule, JOB_SCHEDULES } from '../queues.js';
import { createProcessor, type JobContext } from './index.js';

vi.mock('@buddha/db', async (original) => ({
  ...(await original<typeof Database>()),
  runSeriesSchedule: vi.fn(),
}));

const schedule = JOB_SCHEDULES.find((s) => s.id === 'series-scan-daily')!;
const db = {} as JobContext['db'];
const processJob = createProcessor({ db, generation: { fake: true } } as JobContext);
const eight = Date.parse('2025-01-06T08:00:00+09:00');

function scan(
  prevMillis = eight,
  options: JobSchedulerJobOptions = {},
  data: unknown = {},
  queueName: string = schedule.queue,
  name: string = schedule.name,
  id = `repeat:${schedule.id}:${String(prevMillis)}`,
) {
  const queue = { name: queueName, toKey: (key: string) => key } as Queue;
  const opts: JobSchedulerJobOptions = {
    jobId: id,
    repeatJobKey: schedule.id,
    prevMillis,
    repeat: { ...schedule.repeat, count: 1 },
    timestamp: prevMillis - 60_000,
    ...options,
  };
  return Job.fromJSON(queue, new Job(queue, name, data, opts, id).asJSON());
}

describe('daily series scan (#448)', () => {
  beforeEach(() => {
    vi.mocked(runSeriesSchedule).mockReset();
  });

  it('passes only the database and scheduled instant to the local draft scan', async () => {
    await expect(processJob(scan())).resolves.toEqual({});
    expect(runSeriesSchedule).toHaveBeenCalledExactlyOnceWith(db, new Date(eight));
  });

  it('rejects misrouting, direct calls, forged iteration ids and caller data', async () => {
    for (const job of [
      scan(eight, {}, {}, 'collection'),
      scan(eight, {}, {}, 'markets'),
      scan(eight, {}, {}, 'generation'),
      scan(eight, {}, {}, 'stats', JOB_NAMES.marketOpen),
      scan(eight, {}, {}, 'stats', JOB_NAMES.claudeGenerate),
      scan(eight, {}, {}, 'stats', schedule.name, 'forged'),
      scan(eight, { jobId: 'forged' }),
      scan(eight, { repeatJobKey: 'collection-scan-day' }),
      scan(eight, { repeatJobKey: undefined, repeat: undefined }),
      scan(eight, {}, { scheduledAt: eight }),
      scan(eight, {}, { seriesId: randomUUID() }),
      scan(eight, {}, null),
    ]) {
      await expect(processJob(job)).rejects.toBeInstanceOf(UnrecoverableError);
    }
    expect(runSeriesSchedule).not.toHaveBeenCalled();
  });

  it('requires a real elapsed 08:00 Seoul slot with the registered cron metadata', async () => {
    for (const job of [
      scan(eight, { repeat: { ...schedule.repeat, tz: 'UTC' } }),
      scan(eight, { repeat: { ...schedule.repeat, pattern: '0 9 * * 1' } }),
      scan(eight, { repeat: { ...schedule.repeat, every: 60_000 } }),
      scan(eight, { prevMillis: undefined }),
      scan(NaN),
      scan(eight - 1),
      scan(eight + 1),
      scan(eight + 3_600_000),
      scan(Date.parse('2099-01-01T08:00:00+09:00')),
    ]) {
      await expect(processJob(job)).rejects.toThrow(/^Invalid series.scan schedule or payload$/);
    }
    expect(runSeriesSchedule).not.toHaveBeenCalled();
  });

  it('can retry the same local slot without recording private database errors in Redis', async () => {
    vi.mocked(runSeriesSchedule).mockRejectedValueOnce(new Error('private draft details'));
    await expect(processJob(scan())).rejects.toMatchObject({
      name: 'Error',
      message: 'Series scan failed',
    });
    await expect(processJob(scan())).resolves.toEqual({});
    expect(vi.mocked(runSeriesSchedule).mock.calls).toEqual([
      [db, new Date(eight)],
      [db, new Date(eight)],
    ]);
  });

  it.skipIf(!process.env.TEST_REDIS_URL).each(['waiting', 'delayed'] as const)(
    'keeps a due %s iteration through restart and schedules tomorrow at 08:00',
    async (state) => {
      const connection = new Redis(process.env.TEST_REDIS_URL!, { maxRetriesPerRequest: null });
      const prefix = 'test-series-' + randomUUID();
      const queue = createQueue(schedule.queue, connection, { prefix });
      const worker = createWorker(schedule.queue, processJob, connection, {
        prefix,
        autorun: false,
      });
      try {
        await worker.waitUntilReady();
        const now = vi.spyOn(Date, 'now').mockReturnValue(eight - 60_000);
        await installJobSchedule(queue, schedule);
        const [pending] = await queue.getDelayed();
        expect(pending?.opts.prevMillis).toBe(eight);
        now.mockReturnValue(eight + 60_000);
        if (state === 'waiting') await pending!.promote();
        await installJobSchedule(queue, schedule);
        expect((await queue.getJobs([state])).map((job) => job.id)).toEqual([pending!.id]);
        const token = randomUUID();
        const job = await worker.getNextJob(token, { block: false });
        expect(job).toMatchObject({
          id: pending!.id,
          name: JOB_NAMES.seriesScan,
          data: {},
          opts: { attempts: 3, prevMillis: eight, repeat: schedule.repeat },
        });
        await expect(processJob(job)).resolves.toEqual({});
        await job.moveToCompleted({}, token, false);
        expect(runSeriesSchedule).toHaveBeenCalledExactlyOnceWith(db, new Date(eight));
        expect((await queue.getDelayed()).map((next) => next.opts.prevMillis)).toEqual([
          eight + 86_400_000,
        ]);
      } finally {
        vi.restoreAllMocks();
        await worker.close();
        await queue.obliterate({ force: true });
        await queue.close();
        await connection.quit();
      }
    },
  );
});
