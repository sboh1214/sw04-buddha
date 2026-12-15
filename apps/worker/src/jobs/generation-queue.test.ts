import { JOB_NAMES, type ClaudeGenerationJobData } from '@buddha/shared';
import { UnrecoverableError, type Job } from 'bullmq';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runClaudeGeneration } from './claude-generation.js';
import { createProcessor, type JobContext } from './index.js';

vi.mock('./claude-generation.js', () => ({ runClaudeGeneration: vi.fn() }));

const runId = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const data: ClaudeGenerationJobData = { runId, kind: 'validation', trigger: 'manual' };
const job = { queueName: 'generation', name: JOB_NAMES.claudeGenerate, data };
const db = {} as JobContext['db'];
const generation = { fake: true };
const processJob = createProcessor({ db, generation } as JobContext);

describe('generation queue dispatch', () => {
  beforeEach(() => {
    vi.mocked(runClaudeGeneration).mockReset();
  });

  it('passes options from the worker and returns only the run id and status to BullMQ', async () => {
    const result = { runId, status: 'succeeded', result: 'private' } as const;
    vi.mocked(runClaudeGeneration).mockResolvedValue(result);
    await expect(processJob(job as Job)).resolves.toEqual({ runId, status: 'succeeded' });
    expect(runClaudeGeneration).toHaveBeenCalledWith(db, data, generation);
  });

  it('refuses generation work on other queues and other jobs on the generation queue', async () => {
    for (const wrong of [
      { ...job, queueName: 'maker' },
      { ...job, name: JOB_NAMES.marketMakerScan, data: {} },
    ]) {
      await expect(processJob(wrong as Job)).rejects.toThrow('Invalid generation queue or job');
    }
    expect(runClaudeGeneration).not.toHaveBeenCalled();
  });

  it('does not include unexpected keys or values in failed-job records', async () => {
    const malformed = { ...job, data: { ...data, privateField: 'raw-input' } };
    await expect(processJob(malformed as unknown as Job)).rejects.toMatchObject({
      name: 'UnrecoverableError',
      message: 'Invalid claude.generate payload',
    });
    expect(runClaudeGeneration).not.toHaveBeenCalled();
  });

  it('suppresses upstream error text and prevents retries after an uncertain outcome', async () => {
    vi.mocked(runClaudeGeneration).mockRejectedValue(new Error('sensitive detail'));
    const failure = processJob(job as Job);
    await expect(failure).rejects.toBeInstanceOf(UnrecoverableError);
    await expect(failure).rejects.toThrow(/^Claude generation failed$/);
  });
});
