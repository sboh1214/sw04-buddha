import { randomUUID } from 'node:crypto';
import type * as Database from '@buddha/db';
import { runSeriesSchedule } from '@buddha/db';
import { JOB_NAMES } from '@buddha/shared';
import { Job, UnrecoverableError, type JobSchedulerJobOptions, type Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueue, createWorker, installJobSchedule, JOB_SCHEDULES } from '../queues.js';
import { createProcessor, type JobContext } from './index.js';
import { runWeeklyPlan } from './weekly-plan.js';

vi.mock('@buddha/db', async (original) => ({
  ...(await original<typeof Database>()),
  runSeriesSchedule: vi.fn(),
}));

vi.mock('./weekly-plan.js', () => ({ runWeeklyPlan: vi.fn() }));

const daily = JOB_SCHEDULES.find((s) => s.id === 'series-scan-daily')!;
const weekly = JOB_SCHEDULES.find((s) => s.id === 'series-weekly-plan')!;
const retry = JOB_SCHEDULES.find((s) => s.id === 'series-weekly-retry')!;
const db = {} as JobContext['db'];
const generation = { fake: true };
const processJob = createProcessor({ db, generation } as JobContext);
const DAY = 86_400_000;

describe.each([
  {
    schedule: daily,
    slot: Date.parse('2025-01-06T08:00:00+09:00'),
    interval: DAY,
    run: runSeriesSchedule,
    other: weekly,
    failure: 'Series scan failed',
    otherDays: [],
  },
  {
    schedule: weekly,
    slot: Date.parse('2025-01-06T09:00:00+09:00'),
    interval: 7 * DAY,
    run: runWeeklyPlan,
    other: daily,
    failure: 'Weekly plan failed',
    otherDays: [DAY, -DAY],
  },
  {
    // The first morning after Monday.
    schedule: retry,
    slot: Date.parse('2025-01-07T09:00:00+09:00'),
    interval: DAY,
    run: runWeeklyPlan,
    other: daily,
    failure: 'Weekly plan failed',
    otherDays: [-DAY, 6 * DAY],
  },
])('$schedule.id dispatch', ({ schedule, slot, interval, run, other, failure, otherDays }) => {
  const isWeekly = schedule.name === weekly.name;
  const args = isWeekly ? [db, new Date(slot), generation] : [db, new Date(slot)];

  function scan(
    prevMillis = slot,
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

  beforeEach(() => {
    vi.mocked(runSeriesSchedule).mockReset();
    vi.mocked(runWeeklyPlan).mockReset();
  });

  it('passes the scheduled instant to its own handler and generation settings only to weekly', async () => {
    await expect(processJob(scan())).resolves.toEqual({});
    expect(run).toHaveBeenCalledExactlyOnceWith(...args);
    expect(isWeekly ? runSeriesSchedule : runWeeklyPlan).not.toHaveBeenCalled();
  });

  it('rejects misrouting, direct calls, forged iteration ids and caller data', async () => {
    for (const job of [
      scan(slot, {}, {}, 'collection'),
      scan(slot, {}, {}, 'markets'),
      scan(slot, {}, {}, 'generation'),
      scan(slot, {}, {}, 'stats', other.name),
      scan(slot, {}, {}, 'stats', JOB_NAMES.marketOpen),
      scan(slot, {}, {}, 'stats', JOB_NAMES.claudeGenerate),
      scan(slot, {}, {}, 'stats', schedule.name, 'forged'),
      scan(slot, { jobId: 'forged' }),
      scan(slot, { repeatJobKey: 'collection-scan-day' }),
      scan(slot, { repeatJobKey: other.id }),
      scan(slot, { repeatJobKey: undefined, repeat: undefined }),
      scan(slot, {}, { scheduledAt: slot }),
      scan(slot, {}, { runId: randomUUID(), trigger: 'manual', kind: 'weekly' }),
      scan(slot, {}, { seriesId: randomUUID() }),
      scan(slot, {}, null),
    ]) {
      await expect(processJob(job)).rejects.toBeInstanceOf(UnrecoverableError);
    }
    expect(runSeriesSchedule).not.toHaveBeenCalled();
    expect(runWeeklyPlan).not.toHaveBeenCalled();
  });

  it('requires a real elapsed Seoul slot with the registered cron metadata', async () => {
    for (const job of [
      scan(slot, { repeat: { ...schedule.repeat, tz: 'UTC' } }),
      scan(slot, { repeat: other.repeat }),
      scan(slot, { repeat: { ...schedule.repeat, every: 60_000 } }),
      scan(slot, { prevMillis: undefined }),
      scan(NaN),
      scan(slot - 1),
      scan(slot + 1),
      scan(slot + 3_600_000),
      ...otherDays.map((days) => scan(slot + days)),
      scan(slot + 5_200 * 7 * DAY),
    ]) {
      await expect(processJob(job)).rejects.toThrow(`Invalid ${schedule.name} schedule or payload`);
    }
    expect(runSeriesSchedule).not.toHaveBeenCalled();
    expect(runWeeklyPlan).not.toHaveBeenCalled();
  });

  it('can retry the same local slot without recording private database errors in Redis', async () => {
    vi.mocked(run).mockRejectedValueOnce(new Error('private draft details'));
    await expect(processJob(scan())).rejects.toMatchObject({
      name: 'Error',
      message: failure,
    });
    await expect(processJob(scan())).resolves.toEqual({});
    expect(vi.mocked(run).mock.calls).toEqual([args, args]);
  });

  it.skipIf(!process.env.TEST_REDIS_URL).each(['waiting', 'delayed'] as const)(
    'keeps a due %s iteration through restart and schedules the next slot',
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
        const now = vi.spyOn(Date, 'now').mockReturnValue(slot - 60_000);
        await installJobSchedule(queue, other);
        await installJobSchedule(queue, schedule);
        const pending = (await queue.getDelayed()).find((job) => job.repeatJobKey === schedule.id);
        expect(pending?.opts.prevMillis).toBe(slot);
        now.mockReturnValue(slot + 60_000);
        if (state === 'waiting') await pending!.promote();
        await installJobSchedule(queue, schedule);
        await installJobSchedule(queue, other);
        expect(await queue.getJobSchedulers()).toHaveLength(2);
        const due = (await queue.getJobs([state])).filter(
          (job) => job.repeatJobKey === schedule.id,
        );
        expect(due.map((job) => job.id)).toEqual([pending!.id]);
        const token = randomUUID();
        const job = await worker.getNextJob(token, { block: false });
        expect(job).toMatchObject({
          id: pending!.id,
          name: schedule.name,
          data: {},
          opts: { attempts: 3, prevMillis: slot, repeat: schedule.repeat },
        });
        await expect(processJob(job)).resolves.toEqual({});
        await job.moveToCompleted({}, token, false);
        expect(run).toHaveBeenCalledExactlyOnceWith(...args);
        expect(isWeekly ? runSeriesSchedule : runWeeklyPlan).not.toHaveBeenCalled();
        const delayed = await queue.getDelayed();
        expect(delayed).toHaveLength(2);
        expect(delayed.find((next) => next.repeatJobKey === schedule.id)?.opts.prevMillis).toBe(
          slot + interval,
        );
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
