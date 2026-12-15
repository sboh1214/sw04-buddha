import { DrizzleQueryError } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeDb, createDb } from './client.js';
import { migrationsFolder, runMigrations } from './migrator.js';

// No connection is checked out. Simulate the error Drizzle propagates after rollback.
vi.mock(import('drizzle-orm/node-postgres/migrator'));
vi.mock(import('./client.js'), { spy: true });

const url = 'postgresql://unused.invalid/test';
const apply = vi.mocked(migrate);
const driverError = (code: string) => Object.assign(new Error('database error'), { code });
const wrapped = (code: string) => new DrizzleQueryError('migration', [], driverError(code));

describe('runMigrations', () => {
  afterEach(() => {
    vi.clearAllMocks();
    apply.mockReset();
  });

  it('applies the pending files once on success', async () => {
    apply.mockResolvedValueOnce();
    await runMigrations(url);
    expect(createDb).toHaveBeenCalledOnce();
    const db = apply.mock.calls[0]![0];
    expect(createDb).toHaveReturnedWith(db);
    expect(apply).toHaveBeenCalledExactlyOnceWith(db, {
      migrationsFolder,
      migrationsTable: '__drizzle_migrations',
      migrationsSchema: 'drizzle',
    });
    expect(closeDb).toHaveBeenCalledExactlyOnceWith(db);
  });

  it('restarts the full migration after wrapped lock contention and a deadlock', async () => {
    apply
      .mockRejectedValueOnce(wrapped('55P03'))
      .mockRejectedValueOnce(new Error('outer', { cause: wrapped('40P01') }))
      .mockResolvedValueOnce();
    await runMigrations(url);
    expect(apply).toHaveBeenCalledTimes(3);
    expect(apply.mock.calls[1]).toEqual(apply.mock.calls[0]);
    expect(apply.mock.calls[2]).toEqual(apply.mock.calls[0]);
    expect(closeDb).toHaveBeenCalledOnce();
  });

  it('bounds persistent contention at three attempts and throws the final failure', async () => {
    const last = wrapped('55P03');
    apply
      .mockRejectedValueOnce(driverError('40P01'))
      .mockRejectedValueOnce(wrapped('55P03'))
      .mockRejectedValueOnce(last);
    await expect(runMigrations(url)).rejects.toBe(last);
    expect(apply).toHaveBeenCalledTimes(3);
    expect(closeDb).toHaveBeenCalledOnce();
  });

  it.each(['40001', '57014', '08006', '23505', 'ECONNRESET'])(
    'does not retry other failures (%s)',
    async (code) => {
      const failure = wrapped(code);
      apply.mockRejectedValueOnce(failure);
      await expect(runMigrations(url)).rejects.toBe(failure);
      expect(apply).toHaveBeenCalledOnce();
      expect(closeDb).toHaveBeenCalledOnce();
    },
  );

  it('does not infer a SQLSTATE from a message after a retry', async () => {
    const failure = new Error('55P03');
    apply.mockRejectedValueOnce(wrapped('40P01')).mockRejectedValueOnce(failure);
    await expect(runMigrations(url)).rejects.toBe(failure);
    expect(apply).toHaveBeenCalledTimes(2);
    expect(closeDb).toHaveBeenCalledOnce();
  });
});
