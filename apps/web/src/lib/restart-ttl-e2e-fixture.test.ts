import type { APIRequestContext } from '@playwright/test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { restartTtl } from '../../e2e/restart-ttl';

vi.mock('../../e2e/helpers', () => ({
  accountIdOf: ({ id }: { id: string }) => Promise.resolve(id),
  dataOf: (data: unknown) => data,
  expect,
}));
vi.mock('node:timers/promises', () => ({
  setTimeout: (ms: number) => {
    vi.advanceTimersByTime(ms);
    return Promise.resolve();
  },
}));

// Lose the response before the API finishes waiting on the 30s settings lock.
async function setup(commitAt: number) {
  const key = 'realtime.bot_order_ttl_seconds';
  let reason = '';
  const request = () => ({
    id: 'our-request',
    key,
    requestedBy: { id: 'requester' },
    reason,
    after: { status: 'approved', value: 12 },
  });
  const retract = vi.fn(() => Promise.resolve({ ok: () => true }));
  const approve = vi.fn();
  const patch = vi.fn((_url: string, { data }: { data: { reason: string }; timeout: number }) => {
    reason = data.reason;
    vi.advanceTimersByTime(15_000);
    return Promise.reject(new Error('connection lost'));
  });
  const admin = {
    id: 'requester',
    get: () =>
      Promise.resolve([
        {
          key,
          status: 'undecided',
          updatedAt: null,
          pendingRequest: Date.now() >= commitAt && !retract.mock.calls.length ? request() : null,
        },
      ]),
    patch,
    post: retract,
  };
  const reviewer = { id: 'reviewer', post: approve };
  const ttl = await restartTtl(
    admin as unknown as APIRequestContext,
    reviewer as unknown as APIRequestContext,
  );
  await expect(ttl.activate()).rejects.toThrow('connection lost');
  return { ttl, retract, approve, patch };
}

describe('restart TTL cleanup after a lost PATCH response (#472)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('finds and retracts a request committed after the former 15s + 8s cutoff', async () => {
    const { ttl, retract, approve, patch } = await setup(29_000);
    await ttl.restore(() => Promise.resolve());
    expect(patch).toHaveBeenCalledOnce();
    expect(patch.mock.calls[0]![1].timeout).toBeGreaterThan(35_000);
    expect(approve).not.toHaveBeenCalled();
    expect(retract).toHaveBeenCalledExactlyOnceWith(
      '/api/v1/admin/release-settings/change-requests/our-request/retract',
      expect.objectContaining({ data: { expectedAccountId: 'requester' } }),
    );
  });

  it('fails bounded cleanup if an unchanged setting cannot prove rollback', async () => {
    const { ttl, retract } = await setup(Infinity);
    await expect(ttl.restore(() => Promise.resolve())).rejects.toThrow(
      'Cannot establish the outcome',
    );
    expect(Date.now()).toBeLessThan(45_000);
    expect(retract).not.toHaveBeenCalled();
  });

  it('propagates a lost retraction instead of relying on a split settings read', async () => {
    const { ttl, retract } = await setup(28_000);
    retract.mockRejectedValueOnce(new Error('retraction timed out'));
    await expect(ttl.restore(() => Promise.resolve())).rejects.toThrow('retraction timed out');
  });
});

describe('restart TTL cleanup after a lost approval response (#472)', () => {
  it.each([
    { stale: false, replaced: false },
    { stale: true, replaced: false },
    { stale: true, replaced: true },
  ])(
    'checks history before restoring (stale=$stale, replaced=$replaced)',
    async ({ stale, replaced }) => {
      const key = 'realtime.bot_order_ttl_seconds';
      const original = { key, status: 'undecided', pendingRequest: null, updatedAt: null };
      const requestedBy = { id: 'requester' };
      const actor = { id: 'reviewer' };
      const approved = {
        ...original,
        status: 'approved',
        value: 12,
        updatedBy: actor,
        updatedAt: 'v1',
      };
      let reason = '';
      const patch = vi.fn(
        (_url: string, { data }: { data: { reason: string; status: string } }) => {
          if (data.status === 'undecided')
            return Promise.resolve({ outcome: 'applied', setting: { ...original, value: null } });
          reason = data.reason;
          return Promise.resolve({
            outcome: 'requested',
            request: {
              id: 'ours',
              key,
              requestedBy,
              after: { status: 'approved', value: 12 },
              reason,
            },
          });
        },
      );
      const get = vi.fn().mockResolvedValueOnce([original]);
      if (stale) get.mockResolvedValueOnce([original]);
      get.mockResolvedValueOnce([approved]).mockImplementationOnce(() =>
        Promise.resolve([
          {
            key,
            requestedBy,
            actor,
            reason,
            approvalId: replaced ? 'other' : 'ours',
            createdAt: 'v1',
          },
        ]),
      );
      const retract = vi.fn().mockRejectedValue(new Error('retraction timed out'));
      const ttl = await restartTtl(
        { ...requestedBy, get, patch, post: retract } as unknown as APIRequestContext,
        {
          ...actor,
          post: vi.fn().mockRejectedValue(new Error('lost approval')),
        } as unknown as APIRequestContext,
      );
      await expect(ttl.activate()).rejects.toThrow('lost approval');
      const cleanup = ttl.restore(() => Promise.resolve());
      if (replaced) {
        await expect(cleanup).rejects.toThrow('Refusing to overwrite');
        expect(patch).toHaveBeenCalledOnce();
      } else {
        await cleanup;
        expect(patch).toHaveBeenCalledTimes(2);
        expect(patch.mock.calls[1]![1].data).toMatchObject({
          status: 'undecided',
          expectedUpdatedAt: 'v1',
        });
      }
      expect(retract).toHaveBeenCalledTimes(stale ? 1 : 0);
    },
  );
});
