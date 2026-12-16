import { readFileSync } from 'node:fs';
import {
  InfiniteQueryObserver,
  MutationObserver,
  type QueryClient,
  QueryObserver,
} from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  type Me,
  type MyDispute,
  type MyMarketDispute,
  api,
  isForAnotherAccount,
} from '@/lib/api';
import { myDisputesKey, myMarketDisputeKey } from '@/lib/disputes';
import { isPrivateQueryKey, marketKey } from '@/lib/market-keys';
import { getQueryClient, readRefusal } from '@/lib/query-client';
import { ME_QUERY_KEY, fetchMe } from './use-me';
import {
  type DisputePage,
  type RetractDisputeVariables,
  type SubmitDisputeVariables,
  myDisputesInfiniteQueryOptions,
  myMarketDisputeQueryOptions,
  refreshMyMarketDisputeOnStatus,
  refreshDisputeAccount,
  resetBlockedDisputeLists,
  resetBlockedDisputeStanding,
  retractDisputeOptions,
  retryDisputeIdentity,
  storeDispute,
  submitDisputeOptions,
} from './use-disputes';

/**
 * 판정 이의's member cache (#175, ADR-0104), driven through the REAL QueryClient under node — the
 * options are exported apart from their hooks for this (use-proposals.test.ts does the same).
 */

const MARKET = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
/** The entries of the account the screens below show, 'user-1' (ADR-0091). */
const MINE = myMarketDisputeKey(MARKET, 'user-1');
const session = { user: { id: 'user-1' } };
const eligible: MyMarketDispute = {
  accountId: 'user-1',
  eligibility: 'eligible',
  judgementVersion: 1,
  dispute: null,
};
const answer = (data: unknown) =>
  ({ data: { data }, response: new Response(null, { status: 200 }) }) as never;
const LIST = myDisputesKey('user-1');
const me = (id: string) => ({ id }) as Me;

const dispute = (fields: Partial<MyDispute> = {}): MyDispute => ({
  id: 'd1b07384-d9a0-4c9b-8e2f-2d1c0f8a4b11',
  judgementVersion: 1,
  links: ['https://example.com/a'],
  reason: '규칙의 출처와 다릅니다.',
  status: 'pending',
  submittedAt: '2026-11-30T03:00:00.000Z',
  decidedAt: null,
  decisionReason: null,
  retractedAt: null,
  closedAt: null,
  market: {
    id: MARKET,
    slug: 'first-snow',
    title: '첫눈이 올까?',
    status: 'provisional',
    judgementVersion: 1,
  },
  retractable: true,
  ...fields,
});

const variables = (account = 'user-1'): SubmitDisputeVariables => ({
  marketId: MARKET,
  body: {
    judgementVersion: 1,
    links: ['https://example.com/a'],
    reason: '사유',
    expectedAccountId: account,
  },
});

const refused = (status: number, code: string, details?: unknown) =>
  new ApiError(status, {
    code,
    message: 'x',
    ...(details === undefined ? {} : { details }),
  } as never);
const forAnotherAccount = () =>
  refused(403, 'FORBIDDEN', [{ path: ['expectedAccountId'], message: 'another account' }]);

const invalidated = (queryClient: QueryClient, key: readonly unknown[]) =>
  queryClient.getQueryState(key)?.isInvalidated;

function seed(queryClient: QueryClient, held: MyDispute) {
  queryClient.setQueryData(ME_QUERY_KEY, me('user-1'));
  queryClient.setQueryData<{ pages: DisputePage[]; pageParams: unknown[] }>(LIST, {
    pages: [{ items: [held], nextCursor: null }],
    pageParams: [undefined],
  });
  queryClient.setQueryData(MINE, eligible);
  queryClient.setQueryData(marketKey(MARKET), { id: MARKET });
}

describe('the member’s 판정 이의 reads', () => {
  it('are private, wait for a session, and name the market by its uuid', async () => {
    // Under the account the screen shows (ADR-0091), read once it is known and signed in.
    const standing = myMarketDisputeQueryOptions(MARKET, 'user-1', session);
    expect(standing.queryKey).toEqual(['disputes', 'market', MARKET.toLowerCase(), 'user-1']);
    expect(isPrivateQueryKey(standing.queryKey)).toBe(true);
    expect(standing.enabled).toBe(true);
    expect(myMarketDisputeQueryOptions(MARKET, 'user-1', null).enabled).toBe(false);
    expect(myMarketDisputeQueryOptions(MARKET, undefined, session).enabled).toBe(false);
    expect(myMarketDisputeQueryOptions(MARKET, 'user-2', session).enabled).toBe(false);
    const list = myDisputesInfiniteQueryOptions('user-1', session);
    expect(list.queryKey).toEqual(['disputes', 'mine', 'user-1']);
    expect(list.enabled).toBe(true);
    expect(myDisputesInfiniteQueryOptions('user-2', session).enabled).toBe(false);
    expect(myDisputesInfiniteQueryOptions('user-1', undefined).enabled).toBe(false);
    expect(myDisputesInfiniteQueryOptions(undefined, session).enabled).toBe(false);
    expect(list.getNextPageParam({ items: [], nextCursor: 'c2' })).toBe('c2');
    expect(list.getNextPageParam({ items: [], nextCursor: null })).toBeUndefined();

    const get = vi.spyOn(api, 'GET').mockResolvedValue({
      data: { data: [], meta: { nextCursor: null, accountId: 'user-1' } },
      response: new Response(null, { status: 200 }),
    } as never);
    try {
      get.mockResolvedValueOnce(answer(eligible));
      await expect(standing.queryFn()).resolves.toEqual(eligible);
      expect(get).toHaveBeenLastCalledWith('/api/v1/me/disputes/markets/{marketId}', {
        params: { path: { marketId: MARKET } },
      });
      await list.queryFn({ pageParam: 'c2' });
      expect(get).toHaveBeenLastCalledWith('/api/v1/me/disputes', {
        params: { query: { cursor: 'c2' } },
      });
    } finally {
      get.mockRestore();
    }
  });

  it.each([undefined, 'user-2'])(
    'never caches private dispute pages from an unverified cookie owner (%s)',
    async (accountId) => {
      const client = getQueryClient();
      const options = myDisputesInfiniteQueryOptions('user-1', session);
      const get = vi.spyOn(api, 'GET').mockResolvedValue({
        data: { data: [dispute()], meta: { nextCursor: 'someone-elses-cursor', accountId } },
        response: new Response(null, { status: 200 }),
      } as never);
      try {
        await expect(client.fetchInfiniteQuery({ ...options, retry: false })).rejects.toMatchObject(
          {
            status: 403,
          },
        );
        expect(client.getQueryData(LIST)).toBeUndefined();
        expect(readRefusal(client, LIST)).toBeDefined();
        await expect(options.queryFn({ pageParam: 'c2' })).rejects.toMatchObject({ status: 403 });
      } finally {
        get.mockRestore();
        client.clear();
      }
    },
  );

  it('drops the previous account’s in-flight pages during a temporary profile mismatch', async () => {
    const client = getQueryClient();
    const active = myDisputesInfiniteQueryOptions('user-1', session);
    const pending = dispute();
    const dismissed = dispute({ status: 'dismissed', retractable: false });
    const page = (item: MyDispute, nextCursor: string | null = null) =>
      ({
        data: { data: [item], meta: { nextCursor, accountId: 'user-1' } },
        response: new Response(null, { status: 200 }),
      }) as never;
    client.setQueryData(LIST, {
      pages: ['c2', 'c3', null].map((nextCursor) => ({ items: [pending], nextCursor })),
      pageParams: [undefined, 'c2', 'c3'],
    });
    const list = new InfiniteQueryObserver(client, active);
    const stop = list.subscribe(() => undefined);
    const late = Promise.withResolvers<never>();
    const get = vi
      .spyOn(api, 'GET')
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce(page(dismissed));
    try {
      const started = list.refetch();
      const expectCancellation = (aborted: boolean) =>
        expect(get.mock.calls).toMatchObject([['/api/v1/me/disputes', { signal: { aborted } }]]);
      expectCancellation(false);
      list.setOptions(myDisputesInfiniteQueryOptions('user-2', session));
      await resetBlockedDisputeLists(client);
      expectCancellation(true);
      late.resolve(page(pending, 'c2'));
      await started;
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(client.getQueryData(LIST)).toBeUndefined();
      expect(get).toHaveBeenCalledTimes(1);
      list.setOptions(active);
      await vi.waitFor(() =>
        expect(list.getCurrentResult().data?.pages[0]?.items).toEqual([dismissed]),
      );
      expect(get).toHaveBeenCalledTimes(2);
    } finally {
      late.resolve(page(pending));
      stop();
      get.mockRestore();
      client.clear();
    }
  });

  it('checks the session and profile on a standing 401 even when both still name the same account', async () => {
    const client = getQueryClient();
    seed(client, dispute());
    const profile = new QueryObserver(client, { queryKey: ME_QUERY_KEY, queryFn: fetchMe });
    const standing = new QueryObserver(
      client,
      myMarketDisputeQueryOptions(MARKET, 'user-1', session),
    );
    const stopProfile = profile.subscribe(() => undefined);
    const stopStanding = standing.subscribe(() => undefined);
    const refresh = vi.fn(async () => {});
    const get = vi
      .spyOn(api, 'GET')
      .mockRejectedValueOnce(refused(401, 'UNAUTHENTICATED'))
      .mockResolvedValueOnce(answer(me('user-1')))
      .mockResolvedValueOnce(answer(eligible));
    try {
      await standing.refetch();
      expect(readRefusal(client, MINE)?.status).toBe(401);
      await refreshDisputeAccount(client, refresh, MINE);
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(get).toHaveBeenCalledTimes(3);
      expect(get).toHaveBeenNthCalledWith(2, '/api/v1/me');
      expect(get).toHaveBeenNthCalledWith(
        3,
        '/api/v1/me/disputes/markets/{marketId}',
        expect.anything(),
      );
      expect(readRefusal(client, MINE)).toBeUndefined();
      expect(standing.getCurrentResult().data).toEqual(eligible);
    } finally {
      stopProfile();
      stopStanding();
      get.mockRestore();
      client.clear();
    }
  });

  it.each([401, 403, 'mismatch'] as const)(
    're-reads both identities on manual retry after %s, then verifies a fresh standing',
    async (block) => {
      const client = getQueryClient();
      seed(client, dispute());
      const profile = new QueryObserver(client, {
        queryKey: ME_QUERY_KEY,
        queryFn: fetchMe,
        retry: false,
      });
      const stopProfile = profile.subscribe(() => undefined);
      const get = vi.spyOn(api, 'GET');
      const accountId = block === 'mismatch' ? 'user-2' : 'user-1';
      const standing = new QueryObserver(
        client,
        myMarketDisputeQueryOptions(MARKET, accountId, null),
      );
      const stopStanding = standing.subscribe(() => undefined);
      const refreshSession = vi
        .fn<() => Promise<void>>()
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValue(undefined);
      try {
        if (block === 'mismatch') {
          client.setQueryData(ME_QUERY_KEY, me(accountId));
        } else {
          get.mockRejectedValueOnce(
            refused(block, block === 401 ? 'UNAUTHENTICATED' : 'FORBIDDEN'),
          );
          await profile.refetch();
          expect(readRefusal(client, ME_QUERY_KEY)?.status).toBe(block);
        }
        get.mockClear();
        get.mockRejectedValueOnce(new Error('offline'));
        await retryDisputeIdentity(client, MARKET, refreshSession);
        expect(refreshSession).toHaveBeenCalledTimes(1);
        expect(get).toHaveBeenCalledTimes(1);
        expect(get).toHaveBeenCalledWith('/api/v1/me');
        expect(client.getQueryData(MINE)).toBeUndefined();
        expect(client.getQueryData(ME_QUERY_KEY)).toEqual(me(accountId));
        if (block !== 'mismatch') expect(readRefusal(client, ME_QUERY_KEY)?.status).toBe(block);

        get.mockResolvedValueOnce(answer(me('user-1')));
        await retryDisputeIdentity(client, MARKET, refreshSession);
        expect(refreshSession).toHaveBeenCalledTimes(2);
        expect(get).toHaveBeenCalledTimes(2);
        expect(get).toHaveBeenLastCalledWith('/api/v1/me');
        expect(client.getQueryData(ME_QUERY_KEY)).toEqual(me('user-1'));
        expect(readRefusal(client, ME_QUERY_KEY)).toBeUndefined();
        expect(client.getQueryData(MINE)).toBeUndefined();

        // As on the screen, the verified session and profile enable the standing.
        const fresh = { ...eligible, eligibility: 'no_fill' };
        get.mockResolvedValueOnce(answer(fresh));
        standing.setOptions(myMarketDisputeQueryOptions(MARKET, 'user-1', session));
        await vi.waitFor(() => expect(client.getQueryData(MINE)).toEqual(fresh));
        expect(get).toHaveBeenCalledTimes(3);
      } finally {
        stopStanding();
        stopProfile();
        get.mockRestore();
        client.clear();
      }
    },
  );

  it.each(['user-2', undefined])(
    'rejects a recovery response owned by %s before caching it',
    async (accountId) => {
      const client = getQueryClient();
      seed(client, dispute());
      const observer = new QueryObserver(
        client,
        myMarketDisputeQueryOptions(MARKET, 'user-1', session),
      );
      const get = vi.spyOn(api, 'GET').mockResolvedValueOnce(
        answer({
          accountId,
          judgementVersion: 1,
          eligibility: 'duplicate',
          dispute: dispute({ reason: 'private other account' }),
        }),
      );
      const stop = observer.subscribe(() => undefined);
      try {
        await refreshMyMarketDisputeOnStatus(client, MARKET);
        expect(get).toHaveBeenCalledTimes(1);
        expect(client.getQueryData(MINE)).toEqual(eligible);
        const refusal = readRefusal(client, MINE);
        expect(refusal).toMatchObject({ status: 403, code: 'FORBIDDEN' });
        expect(isForAnotherAccount(refusal)).toBe(accountId !== undefined);
        // A subsequent transport error must not undo the refusal. Only a verified read can.
        get.mockRejectedValueOnce(new Error('offline'));
        await expect(
          client.fetchQuery({
            ...myMarketDisputeQueryOptions(MARKET, 'user-1', session),
            retry: false,
            staleTime: 0,
          }),
        ).rejects.toThrow('offline');
        expect(readRefusal(client, MINE)).toBe(refusal);
        get.mockResolvedValueOnce(answer(eligible));
        await refreshMyMarketDisputeOnStatus(client, MARKET);
        expect(readRefusal(client, MINE)).toBeUndefined();
      } finally {
        stop();
        client.clear();
        get.mockRestore();
      }
    },
  );

  it('keeps a late standing bound to the account that requested it while the profile switches', async () => {
    const client = getQueryClient();
    const pending = Promise.withResolvers<never>();
    const get = vi.spyOn(api, 'GET').mockReturnValueOnce(pending.promise);
    const other = { ...eligible, accountId: 'user-2' };
    try {
      client.setQueryData(ME_QUERY_KEY, me('user-1'));
      const late = client.fetchQuery(myMarketDisputeQueryOptions(MARKET, 'user-1', session));
      client.setQueryData(ME_QUERY_KEY, me('user-2'));
      client.setQueryData(myMarketDisputeKey(MARKET, 'user-2'), other);
      pending.resolve(answer({ ...other, eligibility: 'duplicate', dispute: dispute() }));
      await expect(late).rejects.toMatchObject({ status: 403 });
      expect(client.getQueryData(MINE)).toBeUndefined();
      expect(client.getQueryData(myMarketDisputeKey(MARKET, 'user-2'))).toEqual(other);
    } finally {
      client.clear();
      get.mockRestore();
    }
  });
});

describe('dispute mutations during identity recovery', () => {
  it.each(['submit', 'retract'] as const)(
    'restarts the first standing read when a %s commits after it started',
    async (operation) => {
      const client = getQueryClient();
      const held = dispute();
      const pending = { ...eligible, eligibility: 'duplicate', dispute: held };
      const before = operation === 'submit' ? eligible : pending;
      const after =
        operation === 'submit'
          ? pending
          : {
              ...pending,
              dispute: dispute({ status: 'retracted', retractable: false }),
            };
      client.setQueryData(MINE, before);
      const active = myMarketDisputeQueryOptions(MARKET, 'user-1', session);
      const observer = new QueryObserver(client, active);
      const stop = observer.subscribe(() => undefined);
      const late = Promise.withResolvers<never>();
      const get = vi
        .spyOn(api, 'GET')
        .mockReturnValueOnce(late.promise)
        .mockResolvedValueOnce(answer(after));
      const write = Promise.withResolvers<MyDispute>();
      const post = vi.fn(() => write.promise);
      try {
        const saved =
          operation === 'submit'
            ? new MutationObserver(client, submitDisputeOptions(client, vi.fn(), post)).mutate(
                variables(),
              )
            : new MutationObserver(client, retractDisputeOptions(client, vi.fn(), post)).mutate({
                id: held.id,
                marketId: MARKET,
                expectedAccountId: 'user-1',
              });
        await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
        observer.setOptions(myMarketDisputeQueryOptions(MARKET, 'user-1', null));
        await resetBlockedDisputeStanding(client, MARKET);
        observer.setOptions(active);
        expect(get).toHaveBeenCalledTimes(1);
        expect(client.getQueryData(MINE)).toBeUndefined();

        write.resolve(after.dispute);
        await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(2));
        late.resolve(answer(before));
        await saved;
        expect(observer.getCurrentResult().data).toEqual(after);
        expect(post).toHaveBeenCalledTimes(1);
      } finally {
        late.resolve(answer(before));
        stop();
        get.mockRestore();
        client.clear();
      }
    },
  );
});

describe('submitDisputeOptions', () => {
  it('puts the dispute in the standing, then reads the disputes and the market again', async () => {
    const queryClient = getQueryClient();
    seed(queryClient, dispute({ id: 'other' }));
    const answered = dispute();
    const post = vi.fn((_: SubmitDisputeVariables) => Promise.resolve(answered));
    const observer = new MutationObserver(
      queryClient,
      submitDisputeOptions(queryClient, () => undefined, post),
    );
    await observer.mutate(variables());
    expect(post.mock.calls[0]?.[0]).toEqual(variables());
    // The one per version: the standing is `duplicate` with the dispute at once.
    expect(queryClient.getQueryData(MINE)).toEqual({
      accountId: 'user-1',
      eligibility: 'duplicate',
      judgementVersion: 1,
      dispute: answered,
    });
    expect(invalidated(queryClient, LIST)).toBe(true);
    // The market reads '이의 검토 중' now.
    expect(invalidated(queryClient, marketKey(MARKET))).toBe(true);
    queryClient.clear();
  });

  it('asks for the session, ["me"] or the standing by what the refusal says', async () => {
    const queryClient = getQueryClient();
    seed(queryClient, dispute());
    const sessionChanged = vi.fn();
    const failWith = (error: Error) =>
      new MutationObserver(
        queryClient,
        submitDisputeOptions(queryClient, sessionChanged, () => Promise.reject(error)),
      );

    await expect(failWith(forAnotherAccount()).mutate(variables())).rejects.toThrow();
    expect(sessionChanged).toHaveBeenCalledTimes(1);
    expect(invalidated(queryClient, MINE)).toBe(false);

    await expect(
      failWith(refused(409, 'ONBOARDING_REQUIRED')).mutate(variables()),
    ).rejects.toThrow();
    expect(invalidated(queryClient, ME_QUERY_KEY)).toBe(true);

    await expect(
      failWith(refused(409, 'DISPUTE_NOT_ALLOWED', { reason: 'deadline_passed' })).mutate(
        variables(),
      ),
    ).rejects.toThrow();
    expect(invalidated(queryClient, MINE)).toBe(true);
    expect(sessionChanged).toHaveBeenCalledTimes(1);
    queryClient.clear();
  });
});

describe('retractDisputeOptions', () => {
  it('does not let an unmounted screen’s old refetch undo a successful retraction', async () => {
    const client = getQueryClient();
    const held = dispute();
    const before = { ...eligible, eligibility: 'duplicate', dispute: held };
    const retracted = dispute({ status: 'retracted', retractable: false });
    client.setQueryData(MINE, before);
    const observer = new QueryObserver(
      client,
      myMarketDisputeQueryOptions(MARKET, 'user-1', session),
    );
    const stop = observer.subscribe(() => undefined);
    const late = Promise.withResolvers<never>();
    const get = vi.spyOn(api, 'GET').mockReturnValueOnce(late.promise);
    try {
      const reading = observer.refetch();
      stop();
      await new MutationObserver(
        client,
        retractDisputeOptions(client, vi.fn(), () => Promise.resolve(retracted)),
      ).mutate({
        id: held.id,
        marketId: MARKET,
        expectedAccountId: 'user-1',
      });
      late.resolve(answer(before));
      await reading;
      expect(client.getQueryData<MyMarketDispute>(MINE)?.dispute).toEqual(retracted);
      expect(invalidated(client, MINE)).toBe(true);
      expect(get).toHaveBeenCalledTimes(1);
    } finally {
      stop();
      get.mockRestore();
      client.clear();
    }
  });

  it('shows 철회 at once in MY and the standing, then reads both again — on a refusal too', async () => {
    const queryClient = getQueryClient();
    const held = dispute();
    seed(queryClient, held);
    queryClient.setQueryData<MyMarketDispute>(MINE, {
      accountId: 'user-1',
      eligibility: 'duplicate',
      judgementVersion: 1,
      dispute: held,
    });
    const answered = dispute({
      status: 'retracted',
      retractedAt: '2026-11-30T04:00:00.000Z',
      retractable: false,
    });
    const post = vi.fn((_: RetractDisputeVariables) => Promise.resolve(answered));
    const retract: RetractDisputeVariables = {
      id: held.id,
      marketId: MARKET,
      expectedAccountId: 'user-1',
    };
    await new MutationObserver(
      queryClient,
      retractDisputeOptions(queryClient, () => undefined, post),
    ).mutate(retract);
    const pages = queryClient.getQueryData<{ pages: DisputePage[] }>(LIST)?.pages;
    expect(pages?.[0]?.items).toEqual([answered]);
    expect(queryClient.getQueryData<MyMarketDispute>(MINE)?.dispute).toEqual(answered);
    expect(invalidated(queryClient, LIST)).toBe(true);
    expect(invalidated(queryClient, marketKey(MARKET))).toBe(true);

    // Refused as another account's: the session is asked again, and the lists read again.
    const sessionChanged = vi.fn();
    const fresh = getQueryClient();
    seed(fresh, held);
    await expect(
      new MutationObserver(
        fresh,
        retractDisputeOptions(fresh, sessionChanged, () => Promise.reject(forAnotherAccount())),
      ).mutate(retract),
    ).rejects.toThrow();
    expect(sessionChanged).toHaveBeenCalledTimes(1);
    expect(invalidated(fresh, LIST)).toBe(true);
    queryClient.clear();
    fresh.clear();
  });

  it('writes nothing into another account’s cache (an answer landing after the tab turned)', () => {
    const queryClient = getQueryClient();
    const held = dispute();
    seed(queryClient, held);
    storeDispute(queryClient, dispute({ status: 'retracted', retractable: false }), 'user-2');
    const pages = queryClient.getQueryData<{ pages: DisputePage[] }>(LIST)?.pages;
    expect(pages?.[0]?.items).toEqual([held]);
    // A dispute of another version leaves the standing of the current one alone.
    storeDispute(queryClient, dispute({ judgementVersion: 2 }), 'user-1');
    expect(queryClient.getQueryData<MyMarketDispute>(MINE)?.eligibility).toBe('eligible');
    // `['me']` turned to user-2 in place, before the session (no reset): user-2's screen reads its
    // own entry, and a late answer for user-1 — the submission's — never lands in it.
    queryClient.setQueryData(ME_QUERY_KEY, me('user-2'));
    const other: MyMarketDispute = { ...eligible, accountId: 'user-2' };
    queryClient.setQueryData<MyMarketDispute>(myMarketDisputeKey(MARKET, 'user-2'), other);
    storeDispute(queryClient, dispute(), 'user-1');
    expect(queryClient.getQueryData(myMarketDisputeKey(MARKET, 'user-2'))).toEqual(other);
    expect(queryClient.getQueryData<MyMarketDispute>(MINE)?.dispute).toEqual(dispute());
    queryClient.clear();
  });
});

describe('the deadline’s timer (useDisputeOpen)', () => {
  it('starts from the API’s flag and a timer in an effect, never a clock read in render', () => {
    // No component renders under node with effects, so the hook's wiring is pinned in its source:
    // the first render is the server's `disputeOpen` alone (the detail's HTML), and the one-shot
    // timer (`useInstantReached`, use-instant-reached.test.ts) closes it at the deadline.
    const source = readFileSync(new URL('./use-disputes.ts', import.meta.url), 'utf8');
    const hook = source.slice(source.indexOf('export function useDisputeOpen('));
    expect(hook).toContain('const deadline = openDisputeDeadline(market);');
    expect(hook).toContain('const closed = useInstantReached(deadline, anchor, onClosed);');
    expect(hook).toContain('return deadline !== null && !closed;');
    expect(hook.slice(0, hook.indexOf('\n}\n'))).not.toContain('Date.now()');
  });
});

describe('the standing after a market:status (refreshMyMarketDisputeOnStatus)', () => {
  it('discards a pre-decision refetch even if the profile recovers without a manual retry', async () => {
    const client = getQueryClient();
    const pending = { ...eligible, eligibility: 'duplicate', dispute: dispute() };
    const dismissed = { ...pending, dispute: dispute({ status: 'dismissed', retractable: false }) };
    client.setQueryData(ME_QUERY_KEY, me('user-1'));
    client.setQueryData(MINE, pending);
    const profile = new QueryObserver(client, { queryKey: ME_QUERY_KEY, queryFn: fetchMe });
    const active = myMarketDisputeQueryOptions(MARKET, 'user-1', session);
    const standing = new QueryObserver(client, active);
    const stopProfile = profile.subscribe(() => undefined);
    const stopStanding = standing.subscribe(() => undefined);
    const late = Promise.withResolvers<never>();
    const get = vi
      .spyOn(api, 'GET')
      .mockReturnValueOnce(late.promise)
      .mockRejectedValueOnce(refused(403, 'FORBIDDEN'))
      .mockResolvedValueOnce(answer(me('user-1')))
      .mockResolvedValueOnce(answer(dismissed));
    try {
      const started = standing.refetch();
      await profile.refetch();
      expect(readRefusal(client, ME_QUERY_KEY)?.status).toBe(403);
      standing.setOptions(myMarketDisputeQueryOptions(MARKET, 'user-1', null));
      await resetBlockedDisputeStanding(client, MARKET);

      await refreshMyMarketDisputeOnStatus(client, MARKET);
      late.resolve(answer(pending));
      await started;
      expect(invalidated(client, MINE)).toBe(true);
      expect(client.getQueryData(MINE)).toBeUndefined();
      expect(get).toHaveBeenCalledTimes(2);

      await profile.refetch();
      expect(readRefusal(client, ME_QUERY_KEY)).toBeUndefined();
      standing.setOptions(active);
      await vi.waitFor(() => expect(standing.getCurrentResult().data).toEqual(dismissed));
      expect(get).toHaveBeenCalledTimes(4);
    } finally {
      stopStanding();
      stopProfile();
      get.mockRestore();
      client.clear();
    }
  });

  it('asks again for the member’s standing on that market only — a decision is in no event', async () => {
    const queryClient = getQueryClient();
    const here = 'A1E1C0DE-0000-4000-8000-0000000000AA';
    const there = 'a1e1c0de-0000-4000-8000-0000000000bb';
    queryClient.setQueryData(myMarketDisputeKey(here, 'user-1'), eligible);
    queryClient.setQueryData(myMarketDisputeKey(here, 'user-2'), {
      ...eligible,
      accountId: 'user-2',
    });
    queryClient.setQueryData(myMarketDisputeKey(there, 'user-1'), eligible);
    queryClient.setQueryData(LIST, { pages: [], pageParams: [] });
    await refreshMyMarketDisputeOnStatus(queryClient, here);
    // Whichever account the entry is under: the event names none.
    expect(invalidated(queryClient, myMarketDisputeKey(here, 'user-1'))).toBe(true);
    expect(invalidated(queryClient, myMarketDisputeKey(here, 'user-2'))).toBe(true);
    expect(invalidated(queryClient, myMarketDisputeKey(there, 'user-1'))).toBe(false);
    expect(invalidated(queryClient, LIST)).toBe(false);
    queryClient.clear();
  });
});
