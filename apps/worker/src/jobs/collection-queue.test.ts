import { JOB_NAMES } from '@buddha/shared';
import { Job, UnrecoverableError, type JobSchedulerJobOptions, type Queue } from 'bullmq';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runScheduledCollection } from '../collection/scheduled.js';
import { JOB_SCHEDULES } from '../queues.js';
import { createProcessor, type JobContext } from './index.js';

vi.mock('../collection/scheduled.js', () => ({ runScheduledCollection: vi.fn() }));

const db = {} as JobContext['db'];
const processJob = createProcessor({ db } as JobContext);
const scans = JOB_SCHEDULES.filter((s) => s.queue === 'collection');
const day = scans.find((s) => s.id === 'collection-scan-day')!;
const night = scans.find((s) => s.id === 'collection-scan-night')!;
const at = (clock: string) => Date.parse(`2025-01-01T${clock}:00+09:00`);

// Use BullMQ's actual option decoding: repeatJobKey moves onto the job, while
// prevMillis stays in opts. A local Job needs no queue connection.
function scan(
  schedule: (typeof scans)[number] = day,
  prevMillis = at('08:00'),
  overrides: JobSchedulerJobOptions = {},
  data: unknown = {},
  queueName = 'collection',
  name: string = JOB_NAMES.collectionScan,
) {
  const queue = { name: queueName, toKey: (key: string) => key } as Queue;
  const opts: JobSchedulerJobOptions = {
    attempts: 1,
    repeatJobKey: schedule.id,
    prevMillis,
    repeat: { ...schedule.repeat, count: 1 },
    timestamp: prevMillis - 60_000,
    ...overrides,
  };
  const job = new Job(queue, name, data, opts, `repeat:${schedule.id}:${String(prevMillis)}`);
  return Job.fromJSON(queue, job.asJSON());
}

describe('collection queue dispatch (#438)', () => {
  beforeEach(() => {
    vi.mocked(runScheduledCollection).mockReset();
  });

  it.each([
    [day, '08:00', 'general'],
    [day, '22:45', 'general'],
    [night, '23:00', 'general'],
    [night, '00:00', 'archive'],
    [night, '07:00', 'archive'],
  ] as const)(
    'passes the scheduled instant from %o at %s and returns only counts and status',
    async (schedule, clock, mode) => {
      const summary = {
        mode,
        status: 'succeeded',
        succeeded: 2,
        failed: 0,
        disabled: 1,
        matchedItems: 3,
      } as const;
      const outcome = { ...summary, privateField: 'not for Redis' };
      vi.mocked(runScheduledCollection).mockResolvedValue(outcome);
      const time = at(clock);
      await expect(processJob(scan(schedule, time))).resolves.toEqual(summary);
      expect(runScheduledCollection).toHaveBeenCalledExactlyOnceWith(
        db,
        new Date(time),
        undefined,
        undefined,
      );
    },
  );

  it('refuses other queues, other jobs, and caller-provided inputs', async () => {
    for (const job of [
      scan(day, at('08:00'), {}, {}, 'markets'),
      scan(day, at('08:00'), {}, {}, 'collection', JOB_NAMES.marketOpen),
      scan(day, at('08:00'), {}, { scheduledAt: at('09:00') }),
      scan(day, at('08:00'), {}, { sourceId: 2, url: 'private' }),
      scan(day, at('08:00'), {}, null),
    ]) {
      await expect(processJob(job)).rejects.toBeInstanceOf(UnrecoverableError);
    }
    expect(runScheduledCollection).not.toHaveBeenCalled();
  });

  it('accepts only real slots of the two registered schedules, never a fallback to now', async () => {
    const direct = new Job(
      { name: 'collection', toKey: (key: string) => key } as Queue,
      JOB_NAMES.collectionScan,
      {},
    );
    for (const job of [
      direct,
      scan(day, at('08:00'), { repeatJobKey: 'other' }),
      scan(day, at('08:00'), { repeat: { pattern: '* * * * *', tz: 'Asia/Seoul' } }),
      scan(day, at('08:00'), { repeat: { ...day.repeat, tz: 'UTC' } }),
      scan(day, NaN),
      scan(day, Date.parse('2099-01-01T08:00:00+09:00')),
      scan(day, at('08:00') + 1),
      scan(day, at('07:45')),
      scan(night, at('08:00')),
      scan(night, at('23:15')),
      scan(night, at('00:30')),
    ]) {
      await expect(processJob(job)).rejects.toThrow(
        /^Invalid collection.scan schedule or payload$/,
      );
    }
    expect(runScheduledCollection).not.toHaveBeenCalled();
  });

  it('does not send upstream error text to BullMQ', async () => {
    vi.mocked(runScheduledCollection).mockRejectedValue(new Error('private request details'));
    await expect(processJob(scan())).rejects.toMatchObject({
      name: 'UnrecoverableError',
      message: 'Collection scan failed',
    });
  });
});
