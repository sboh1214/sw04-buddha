import { randomUUID } from 'node:crypto';
import { JOB_NAMES, urgentIssueJobId } from '@buddha/shared';
import { Job, UnrecoverableError, type Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runUrgentIssue } from '../collection/urgent.js';
import { createQueue, createWorker } from '../queues.js';
import { createProcessor, type JobContext } from './index.js';

vi.mock('../collection/urgent.js', () => ({ runUrgentIssue: vi.fn() }));

const db = {} as JobContext['db'];
const generation = { fake: true };
const drain = new AbortController().signal;
const processJob = createProcessor({ db, generation, collectionDrain: drain } as JobContext);
const requestId = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const id = urgentIssueJobId(requestId);
const queue = { name: 'urgent', toKey: (key: string) => key } as Queue;
const job = new Job(queue, JOB_NAMES.urgentIssue, { requestId }, { attempts: 1, jobId: id }, id);

describe('urgent issue queue (#443)', () => {
  beforeEach(() => {
    vi.mocked(runUrgentIssue).mockReset();
  });

  it('dispatches a committed request id with the drain signal and returns no article data', async () => {
    await expect(processJob(Job.fromJSON(queue, job.asJSON()))).resolves.toEqual({});
    expect(runUrgentIssue).toHaveBeenCalledExactlyOnceWith(db, requestId, drain, generation);
  });

  it.skipIf(!process.env.TEST_REDIS_URL)(
    'accepts the Redis delivery once, after boot',
    async () => {
      const connection = new Redis(process.env.TEST_REDIS_URL!, { maxRetriesPerRequest: null });
      const prefix = 'test-urgent-' + randomUUID();
      const urgent = createQueue('urgent', connection, { prefix });
      const worker = createWorker('urgent', processJob, connection, { prefix });
      try {
        await worker.waitUntilReady();
        expect(worker.isRunning()).toBe(false);
        await urgent.setGlobalConcurrency(1);
        for (let i = 0; i < 2; i++) {
          await urgent.add(JOB_NAMES.urgentIssue, { requestId }, { jobId: id, attempts: 1 });
        }
        const token = randomUUID();
        const active = await worker.getNextJob(token, { block: false });
        expect(active.data).toEqual({ requestId });
        await expect(processJob(active)).resolves.toEqual({});
        await active.moveToCompleted({}, token, false);
        expect(await worker.getNextJob(randomUUID(), { block: false })).toBeUndefined();
        expect(runUrgentIssue).toHaveBeenCalledExactlyOnceWith(db, requestId, drain, generation);
      } finally {
        await worker.close();
        await urgent.obliterate({ force: true });
        await urgent.close();
        await connection.quit();
      }
    },
  );

  it('rejects misrouting, forged ids, extra input, retries and scheduled jobs', async () => {
    for (const override of [
      { queueName: 'markets' },
      { queueName: 'collection' },
      { queueName: 'generation' },
      { name: JOB_NAMES.marketOpen },
      { name: JOB_NAMES.collectionScan },
      { name: JOB_NAMES.claudeGenerate },
      { data: { requestId, keyword: 'private' } },
      { data: { requestId, link: 'https://example.org' } },
      { id: 'issue.urgent.private', data: { requestId: 'private' } },
      { id: 'issue.urgent.15cd8eff-f109-4f99-9663-fa1205181918' },
      { id: undefined },
      { opts: { attempts: 1, jobId: 'private' } },
      { opts: { attempts: 2, jobId: id } },
      { opts: { attempts: 1, jobId: id, repeat: { every: 1_000 } } },
      { attemptsMade: 1 },
      { attemptsStarted: 2 },
      { repeatJobKey: 'collection-scan-day' },
    ]) {
      const wrong = { ...job, queueName: queue.name, ...override };
      const result = processJob(wrong as Job);
      await expect(result).rejects.toBeInstanceOf(UnrecoverableError);
      await expect(result).rejects.not.toThrow(/private|example/);
    }
    expect(runUrgentIssue).not.toHaveBeenCalled();
  });

  it('discards upstream errors and causes before BullMQ can store them', async () => {
    vi.mocked(runUrgentIssue).mockRejectedValueOnce(new Error('private link'));
    const result = processJob(job);
    await expect(result).rejects.toBeInstanceOf(UnrecoverableError);
    await expect(result).rejects.toThrow(/^Urgent issue failed$/);
  });
});
