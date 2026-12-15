import type { AdminDailyOperations } from '@buddha/shared';
import {
  InfiniteQueryObserver,
  MutationObserver,
  QueryObserver,
  onlineManager,
} from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, isForAnotherAccount } from '@/lib/api';
import { getQueryClient } from '@/lib/query-client';
import {
  dailyCheckOptions,
  dailyOperationsKey,
  dailyOperationsOptions,
  observedDay,
} from './use-admin-daily-operations';
import {
  ADMIN_OPERATIONS_FAILURES_KEY,
  adminOperationsFailuresQueryOptions,
  adminOperationsClosingKey,
} from './use-admin-operations';
import { ME_QUERY_KEY } from './use-me';

const actor = { id: 'admin-a', profile: { role: 'admin' } };
const key = dailyOperationsKey(actor.id);
const today: AdminDailyOperations = {
  day: '2026-12-31',
  asOf: '2026-12-31T14:59:30.000Z',
  check: null,
  reconciliationHolds: 1,
  reconciliationFailures: 0,
  settlementRetries: 1,
  generationFailures: 0,
  unreviewedDrafts: 0,
  pendingReviews: 0,
  openingHolds: 0,
  makerProtections: 0,
  makerFaults: 0,
  urgentStops: 1,
};
const tomorrow = { ...today, day: '2027-01-01', asOf: '2026-12-31T15:00:00.000Z', urgentStops: 0 };
const body = { expectedAccountId: actor.id, expectedDay: today.day };
const check = { day: today.day, checkedAt: '2026-12-31T14:59:40.000Z', checkedBy: 'admin-b' };

function setup() {
  const client = getQueryClient();
  const sessionChanged = vi.fn(isForAnotherAccount);
  client.setQueryData(ME_QUERY_KEY, actor);
  client.setQueryData(key, observedDay(today, performance.now()));
  const options = dailyCheckOptions(client, sessionChanged);
  const write = new MutationObserver(client, options);
  return { client, write, sessionChanged, options };
}

afterEach(() => {
  onlineManager.setOnline(true);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('today’s shared operations check', () => {
  it('makes one abortable private read with a server-anchored KST rollover', async () => {
    const get = vi.spyOn(api, 'GET').mockResolvedValue({
      data: { data: today },
      response: new Response(),
    } as never);
    const options = dailyOperationsOptions(actor.id);
    expect(options.queryKey).toEqual(['admin', 'operations', 'today', actor.id]);
    expect(options.queryKey).not.toEqual(dailyOperationsKey('admin-b'));
    expect(options).not.toHaveProperty('refetchInterval');
    const { signal } = new AbortController();
    const snapshot = await options.queryFn({ signal, client: getQueryClient() });
    expect(get).toHaveBeenCalledWith('/api/v1/admin/operations/today', { signal });
    expect(snapshot.clock.serverAt).toBe(Date.parse(today.asOf));
    expect(snapshot.midnight).toBe(tomorrow.asOf);
  });

  it('refreshes the mounted failures list only on a changed retry count, preserving the other queues', async () => {
    const { client } = setup();
    const cached = { pages: [{ items: [], nextCursor: null }], pageParams: [undefined] };
    const closing = adminOperationsClosingKey('24h');
    client.setQueryData(closing, cached);
    client.setQueryData(ADMIN_OPERATIONS_FAILURES_KEY, cached);
    client.setQueryData(key, observedDay({ ...today, settlementRetries: 0 }, performance.now()));
    const response = (data: unknown) =>
      ({ data: { data, meta: { nextCursor: null } }, response: new Response() }) as never;
    const get = vi
      .spyOn(api, 'GET')
      .mockResolvedValueOnce(response(today))
      .mockResolvedValueOnce(response([{ id: 'retry' }]))
      .mockResolvedValueOnce(response(today))
      .mockResolvedValueOnce(response({ ...today, settlementRetries: 0 }));
    const queue = new InfiniteQueryObserver(client, adminOperationsFailuresQueryOptions());
    const stop = queue.subscribe(() => undefined);
    try {
      const options = dailyOperationsOptions(actor.id);
      await client.fetchQuery(options);
      await vi.waitFor(() =>
        expect(queue.getCurrentResult().data?.pages[0]?.items).toEqual([{ id: 'retry' }]),
      );
      expect(get).toHaveBeenNthCalledWith(2, '/api/v1/admin/operations/failures', {
        params: { query: {} },
      });
      await client.fetchQuery(options);
      expect(get).toHaveBeenCalledTimes(3);
      stop();
      await client.fetchQuery(options);
      expect(get).toHaveBeenCalledTimes(4);
      expect(client.getQueryState(ADMIN_OPERATIONS_FAILURES_KEY)?.isInvalidated).toBe(true);
      expect(client.getQueryState(closing)?.isInvalidated).toBe(false);
    } finally {
      stop();
      client.clear();
    }
  });

  it.each([
    [null, true],
    ['more', false],
  ] as const)(
    'on remount compares the cached queue only when complete (cursor %s)',
    async (cursor, stale) => {
      const client = getQueryClient();
      client.setQueryData(ADMIN_OPERATIONS_FAILURES_KEY, {
        pages: [{ items: [], nextCursor: cursor }],
        pageParams: [undefined],
      });
      const get = vi
        .spyOn(api, 'GET')
        .mockResolvedValue({ data: { data: today }, response: new Response() } as never);
      try {
        await client.fetchQuery(dailyOperationsOptions(actor.id));
        expect(client.getQueryState(ADMIN_OPERATIONS_FAILURES_KEY)?.isInvalidated).toBe(stale);
        expect(get).toHaveBeenCalledTimes(1);
      } finally {
        client.clear();
      }
    },
  );

  it('uses the first completer from the API, keeps unrelated counts and asks only this account’s card again', async () => {
    const { client, write } = setup();
    const other = dailyOperationsKey('admin-b');
    client.setQueryData(other, observedDay(today, performance.now()));
    const post = vi
      .spyOn(api, 'POST')
      .mockResolvedValue({ data: { data: check }, response: new Response() });
    try {
      await write.mutate(body);
      expect(post).toHaveBeenCalledWith('/api/v1/admin/operations/today', { body });
      expect(client.getQueryData(key)).toMatchObject({ ...today, check });
      expect(client.getQueryState(key)?.isInvalidated).toBe(true);
      expect(client.getQueryState(other)?.isInvalidated).toBe(false);
      await expect(write.mutate(body)).rejects.toThrow();
      expect(post).toHaveBeenCalledTimes(1);
    } finally {
      client.clear();
    }
  });

  it('re-reads after midnight under the server lock without completing the next day', async () => {
    const { client, write } = setup();
    const get = vi
      .spyOn(api, 'GET')
      .mockResolvedValue({ data: { data: tomorrow }, response: new Response() } as never);
    const read = new QueryObserver(client, {
      ...dailyOperationsOptions(actor.id),
      refetchOnMount: false,
    });
    const stop = read.subscribe(() => undefined);
    const stale = new ApiError(400, {
      code: 'VALIDATION_ERROR',
      message: 'stale',
      details: [{ path: ['expectedDay'], message: 'stale' }],
    });
    const post = vi.spyOn(api, 'POST').mockRejectedValue(stale);
    try {
      await expect(write.mutate(body)).rejects.toBe(stale);
      expect(get).toHaveBeenCalledTimes(1);
      expect(client.getQueryData(key)).toMatchObject(tomorrow);
      expect(post).toHaveBeenCalledTimes(1);
      expect(post).toHaveBeenCalledWith('/api/v1/admin/operations/today', { body });
    } finally {
      stop();
      client.clear();
    }
  });

  it('declines the old day on the timer boundary even when the device clock is wrong', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-01'));
    const { client, write } = setup();
    const post = vi.spyOn(api, 'POST');
    try {
      vi.advanceTimersByTime(30_000);
      await expect(write.mutate(body)).rejects.toThrow();
      expect(post).not.toHaveBeenCalled();
    } finally {
      client.clear();
    }
  });

  it('does not queue an offline press for reconnect', async () => {
    const { client, write, options } = setup();
    const post = vi.spyOn(api, 'POST');
    expect(options).toMatchObject({ networkMode: 'always', retry: false });
    try {
      onlineManager.setOnline(false);
      await expect(write.mutate(body)).rejects.toThrow();
      onlineManager.setOnline(true);
      await client.resumePausedMutations();
      expect(post).not.toHaveBeenCalled();
    } finally {
      client.clear();
    }
  });

  it('rechecks the cached operator, role and previous access denial before sending', async () => {
    const { client, write } = setup();
    const post = vi.spyOn(api, 'POST');
    try {
      client.setQueryData(ME_QUERY_KEY, { ...actor, id: 'admin-c' });
      await expect(write.mutate(body)).rejects.toThrow();
      client.setQueryData(ME_QUERY_KEY, { ...actor, profile: { role: 'member' } });
      await expect(write.mutate(body)).rejects.toThrow();
      client.setQueryData(ME_QUERY_KEY, actor);
      const error = new ApiError(403, undefined);
      await expect(
        client.fetchQuery({ queryKey: key, staleTime: 0, queryFn: () => Promise.reject(error) }),
      ).rejects.toBe(error);
      client.setQueryData(key, observedDay(today, performance.now()));
      await expect(write.mutate(body)).rejects.toThrow();
      expect(post).not.toHaveBeenCalled();
    } finally {
      client.clear();
    }
  });

  it('asks for the session after cookie mismatch without seeding a check', async () => {
    const { client, write, sessionChanged } = setup();
    const mismatch = new ApiError(403, {
      code: 'FORBIDDEN',
      message: 'changed',
      details: [{ path: ['expectedAccountId'], message: 'mismatch' }],
    });
    vi.spyOn(api, 'POST').mockRejectedValue(mismatch);
    try {
      await expect(write.mutate(body)).rejects.toBe(mismatch);
      expect(sessionChanged).toHaveBeenCalledWith(mismatch);
      expect(client.getQueryState(key)?.isInvalidated).toBe(false);
      expect(client.getQueryData(key)).toMatchObject({ check: null });
    } finally {
      client.clear();
    }
  });

  it.each(['operator', 'day'])(
    'drops a completion arriving after the %s changes',
    async (change) => {
      const { client, write } = setup();
      vi.spyOn(api, 'POST').mockImplementationOnce(() => {
        if (change === 'day') client.setQueryData(key, observedDay(tomorrow, performance.now()));
        else client.setQueryData(ME_QUERY_KEY, { ...actor, id: 'admin-c' });
        return Promise.resolve({ data: { data: check }, response: new Response() } as never);
      });
      try {
        await write.mutate(body);
        expect(client.getQueryData(key)).toMatchObject({ check: null });
        expect(client.getQueryState(key)?.isInvalidated).toBe(false);
      } finally {
        client.clear();
      }
    },
  );
});
