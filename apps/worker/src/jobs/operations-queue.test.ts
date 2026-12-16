import { Job, UnrecoverableError, type JobSchedulerJobOptions, type Queue } from 'bullmq';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { scanSourceAlerts } from '../collection/source-alerts.js';
import { JOB_SCHEDULES } from '../queues.js';
import { createProcessor, type JobContext } from './index.js';
import { recordOperationsDigest } from './operations-digest.js';

vi.mock('./operations-digest.js', () => ({ recordOperationsDigest: vi.fn() }));
vi.mock('../collection/source-alerts.js', () => ({ scanSourceAlerts: vi.fn() }));

const db = {} as JobContext['db'];
const processJob = createProcessor({ db } as JobContext);
const digest = JOB_SCHEDULES.find((s) => s.id === 'operations-digest')!;
const sources = JOB_SCHEDULES.find((s) => s.id === 'operations-sources')!;

describe.each([digest, sources])('$name dispatch (#450)', (schedule) => {
  const slot = Date.parse('2026-02-03T09:00:00+09:00');
  const handler = schedule === digest ? recordOperationsDigest : scanSourceAlerts;
  function job(time = slot, data: unknown = {}, name = 'stats', forged = false) {
    const id = forged ? 'other' : `repeat:${schedule.id}:${String(time)}`;
    const queue = { name, toKey: (k: string) => k } as Queue;
    const opts: JobSchedulerJobOptions = {
      jobId: id,
      repeatJobKey: schedule.id,
      prevMillis: time,
      repeat: { ...schedule.repeat, count: 1 },
      timestamp: time - 10000,
    };
    return Job.fromJSON(queue, new Job(queue, schedule.name, data, opts, id).asJSON());
  }
  beforeEach(() => vi.resetAllMocks());

  it('dispatches the scheduler iteration without a caller clock or recipient', async () => {
    for (const time of [slot, slot + 9 * 3600000]) {
      await expect(processJob(job(time))).resolves.toEqual({});
      if (schedule === digest)
        expect(recordOperationsDigest).toHaveBeenLastCalledWith(db, new Date(time));
      else expect(scanSourceAlerts).toHaveBeenLastCalledWith(db);
    }
    expect(handler).toHaveBeenCalledTimes(2);
    expect(schedule === digest ? scanSourceAlerts : recordOperationsDigest).not.toHaveBeenCalled();
  });

  it('rejects untrusted inputs and forged slots before reading the database', async () => {
    for (const bad of [
      job(slot, { recipient: 'user' }),
      job(slot, {}, 'collection'),
      job(slot + 60000),
      job(slot, {}, 'stats', true),
    ]) {
      await expect(processJob(bad)).rejects.toBeInstanceOf(UnrecoverableError);
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it('keeps database errors out of retry records', async () => {
    vi.mocked(handler).mockRejectedValueOnce(new Error('private query'));
    await expect(processJob(job())).rejects.toThrow(/^Operations monitoring failed$/);
  });
});
