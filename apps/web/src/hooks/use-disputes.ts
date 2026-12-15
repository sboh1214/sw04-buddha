'use client';

import {
  type QueryClient,
  type QueryKey,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useInstantReached } from '@/hooks/use-instant-reached';
import { ME_QUERY_KEY, refreshOwnMe } from '@/hooks/use-me';
import {
  ApiError,
  type Market,
  type MyDispute,
  type MyMarketDispute,
  type SubmitDisputeBody,
  api,
  isForAnotherAccount,
  unwrap,
} from '@/lib/api';
import {
  MY_DISPUTES_KEY,
  disputeSubmitFailure,
  myDisputesKey,
  myMarketDisputeKey,
  myMarketDisputesKey,
  openDisputeDeadline,
} from '@/lib/disputes';
import { marketKey } from '@/lib/market-keys';
import { isAccessRefusal, readRefusal, restartQueries } from '@/lib/query-client';
import { useSession } from '@/lib/use-session';

/**
 * 판정 이의 (#175, ADR-0104): the member's own disputes and standing, the submission and the 철회,
 * and the one-shot timer that takes the submission link away at the 이의 기한. Private —
 * `['disputes']` is in `PRIVATE_QUERY_ROOTS`, so nothing of it is ever dehydrated into a page — and
 * every read waits for the session like `useMyProposals`: the routes need the cookie, and a
 * signed-out request would take a 401 the retry rule refuses to retry.
 *
 * The query and mutation options are exported apart from the hooks so they can be tested under
 * the node runner (use-disputes.test.ts), as use-proposals.ts does.
 */

type SessionLike = { user: { id: string } } | null;

// An authenticated socket and the cookie actually used by a GET can have
// different owners after a switch in another tab. Check before caching.
function verifyDisputeOwner(expected: string | undefined, actual: string | undefined) {
  if (!expected || !actual)
    throw new ApiError(403, { code: 'FORBIDDEN', message: 'Unverified dispute' });
  if (actual !== expected)
    throw new ApiError(403, {
      code: 'FORBIDDEN',
      message: 'Account changed',
      details: [{ path: ['expectedAccountId'], message: 'Account changed' }],
    });
}

/**
 * `GET /me/disputes/markets/:marketId`: whether the account may dispute the market's current
 * judgement version now, that version, and the account's dispute of it — the submission screen's
 * state. By the market's uuid (the screen read the public market first), under the account the
 * screen shows (`accountId`, `myMarketDisputeKey`): read only once it is known and signed in.
 */
export function myMarketDisputeQueryOptions(
  marketId: string,
  accountId: string | undefined,
  session?: SessionLike,
) {
  return {
    queryKey: myMarketDisputeKey(marketId, accountId),
    queryFn: async (): Promise<MyMarketDispute> => {
      const { data } = unwrap(
        await api.GET('/api/v1/me/disputes/markets/{marketId}', {
          params: { path: { marketId } },
        }),
      );
      verifyDisputeOwner(accountId, data.accountId);
      return data;
    },
    enabled: accountId !== undefined && session?.user.id === accountId,
  };
}

/**
 * Disabling a standing does not cancel a refetch over cached data. Its late answer
 * could clear a market:status invalidation while the observer is disabled, leaving
 * an old decision fresh when the profile recovers. Cancel it and drop the old data.
 */
export function resetBlockedDisputeStanding(client: QueryClient, marketId: string) {
  return client.resetQueries({
    queryKey: myMarketDisputesKey(marketId),
    predicate: (query) => !query.isActive(),
  });
}

/**
 * The session can confirm the same user while the cached profile is wrong or refused.
 * Drop only this market's disabled standings before retrying both identity reads.
 * Once they agree the enabled observer will ask for a new, owner-checked standing.
 */
export async function retryDisputeIdentity(
  client: QueryClient,
  marketId: string,
  refetchSession: () => Promise<void>,
) {
  await resetBlockedDisputeStanding(client, marketId);
  await refreshDisputeAccount(client, refetchSession);
}

// An expired cookie may be the first failure while both identity caches
// still match. Revalidate them, then retry only a still-active private read.
export async function refreshDisputeAccount(
  client: QueryClient,
  refetchSession: () => Promise<void>,
  queryKey?: QueryKey,
) {
  await Promise.allSettled([
    refetchSession(),
    client.refetchQueries({ queryKey: ME_QUERY_KEY, exact: true, type: 'active' }),
  ]);
  if (queryKey) await client.refetchQueries({ queryKey, exact: true, type: 'active' });
}

function useDisputeIdentity(accountId: string | undefined) {
  const client = useQueryClient();
  const { data: session, isPending: sessionPending, refetch: refetchSession } = useSession();
  const mismatch = !!session && !!accountId && session.user.id !== accountId;
  const blocked = Boolean(
    mismatch ||
    isAccessRefusal(client.getQueryState(ME_QUERY_KEY)?.error) ||
    readRefusal(client, ME_QUERY_KEY),
  );
  return { client, session, sessionPending, refetchSession, mismatch, blocked };
}

// A persistent mismatch must not trigger a new session lookup on every render.
function useDisputeSessionRefresh(
  mismatchedAccount: string | undefined,
  error: unknown,
  refetchSession: () => Promise<void>,
) {
  const expired =
    isAccessRefusal(error) && (error.status === 401 || error.code === 'UNAUTHENTICATED');
  const refresh = mismatchedAccount ?? (expired || isForAnotherAccount(error) ? error : null);
  const lastRefresh = useRef<unknown>(null);
  useEffect(() => {
    if (refresh && refresh !== lastRefresh.current) void refetchSession();
    lastRefresh.current = refresh;
  }, [refresh, refetchSession]);
}

/** The submission screen's standing for `accountId`. `isPending` covers the session lookup too. */
export function useMyMarketDispute(marketId: string, accountId: string | undefined) {
  const { client, session, sessionPending, refetchSession, mismatch, blocked } =
    useDisputeIdentity(accountId);
  const options = myMarketDisputeQueryOptions(
    marketId,
    accountId,
    sessionPending || blocked ? null : session,
  );
  const query = useQuery(options);
  useEffect(() => {
    if (blocked) void resetBlockedDisputeStanding(client, marketId);
  }, [client, marketId, blocked]);
  useDisputeSessionRefresh(mismatch ? accountId : undefined, query.error, refetchSession);
  // A failed refetch keeps old data, even after an access refusal. A later
  // transport error or local mutation must not restore that private standing.
  const refused = Boolean(
    blocked ||
    isAccessRefusal(query.error) ||
    readRefusal(client, options.queryKey) ||
    (query.data && query.data.accountId !== accountId),
  );
  return {
    ...query,
    data: options.enabled && !refused ? query.data : undefined,
    refused,
    retry: () => {
      if (blocked) return retryDisputeIdentity(client, marketId, refetchSession);
      if (refused) return refreshDisputeAccount(client, refetchSession, options.queryKey);
      return query.refetch();
    },
    isPending: sessionPending || (session != null && !refused && query.isPending),
    isLoggedIn: session != null,
  };
}

/** One page of `GET /me/disputes`: newest first, the cursor of the next page. */
export interface DisputePage {
  items: MyDispute[];
  nextCursor: string | null;
}

/**
 * `GET /me/disputes`, one page per 더 보기 press (the API's default page, 20), newest first, under
 * the account the screen shows (`accountId`, `myDisputesKey`).
 */
export function myDisputesInfiniteQueryOptions(
  accountId: string | undefined,
  session?: SessionLike,
) {
  return {
    queryKey: myDisputesKey(accountId),
    queryFn: async ({
      pageParam,
      signal,
    }: {
      pageParam: string | undefined;
      signal?: AbortSignal;
    }): Promise<DisputePage> => {
      const { data, meta } = unwrap(
        await api.GET('/api/v1/me/disputes', {
          signal,
          params: { query: pageParam === undefined ? {} : { cursor: pageParam } },
        }),
      );
      verifyDisputeOwner(accountId, meta?.accountId);
      return { items: data, nextCursor: meta.nextCursor };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: DisputePage) => last.nextCursor ?? undefined,
    enabled: accountId !== undefined && session?.user.id === accountId,
  };
}

// The blocked profile may name a different account from the previous
// observer. Cancel its pending pages too before either identity can return.
export function resetBlockedDisputeLists(client: QueryClient) {
  return client.resetQueries({ queryKey: MY_DISPUTES_KEY, type: 'inactive' });
}

/**
 * MY '판정 이의' for `accountId`. `isPending` covers the session lookup too, as `useMyProposals`
 * does — and the account's: the list waits for `GET /me`.
 */
export function useMyDisputes(accountId: string | undefined) {
  const { client, session, sessionPending, refetchSession, mismatch, blocked } =
    useDisputeIdentity(accountId);
  const options = myDisputesInfiniteQueryOptions(
    accountId,
    sessionPending || blocked ? null : session,
  );
  const query = useInfiniteQuery(options);
  // Close any detail/retraction dialog too. Even a later transport error
  // must not bring the old pages back after access has been refused.
  const refused = Boolean(
    blocked || isAccessRefusal(query.error) || readRefusal(client, options.queryKey),
  );
  useDisputeSessionRefresh(mismatch ? accountId : undefined, query.error, refetchSession);
  useEffect(() => {
    if (blocked) void resetBlockedDisputeLists(client);
  }, [blocked, client]);
  return {
    ...query,
    data: options.enabled && !refused ? query.data : undefined,
    refused,
    retry: () =>
      refreshDisputeAccount(client, refetchSession, blocked ? undefined : options.queryKey),
    isPending: sessionPending || (session != null && !refused && query.isPending),
    isLoggedIn: session != null,
  };
}

/**
 * The member's standing on a market after its `market:status` (#175, ADR-0104): a 기각 or 수용 —
 * or a submission or 철회 in another tab — republishes the event with the status unchanged, and
 * neither the decision nor its reason is in any event, so an open submission screen asks again.
 * A refetch the event cannot spare (realtime-provider's RULE, its first kind); `restartQueries`
 * asks only where the screen is open, and a first read begun before the decision is asked again.
 */
export function refreshMyMarketDisputeOnStatus(
  queryClient: QueryClient,
  marketId: string,
): Promise<void> {
  return restartQueries(queryClient, myMarketDisputesKey(marketId));
}

/**
 * Puts one dispute the server answered with into the caches that hold it — the MY list's pages and
 * its market's standing — so the screen shows its new status at once: the refetch that follows may
 * fail, and the 철회 button must not stay on a dispute that is not pending any more. Only into the
 * entries of `account` — the `expectedAccountId` the server compared with the cookie
 * (`myDisputesKey`, `myMarketDisputeKey`): an answer that lands after the tab switched accounts
 * writes nothing into what another account's screen draws.
 */
export function storeDispute(queryClient: QueryClient, dispute: MyDispute, account: string) {
  const list = myDisputesKey(account);
  const standing = myMarketDisputeKey(dispute.market.id, account);
  // A refetch over cached data can outlive its screen. Stop it before writing
  // the answer, since the invalidation below only refetches active observers.
  void queryClient.cancelQueries({ queryKey: list, exact: true });
  void queryClient.cancelQueries({ queryKey: standing, exact: true });
  queryClient.setQueryData<{ pages: DisputePage[]; pageParams: unknown[] }>(list, (held) =>
    held === undefined
      ? held
      : {
          ...held,
          pages: held.pages.map((page) => ({
            ...page,
            items: page.items.map((item) => (item.id === dispute.id ? dispute : item)),
          })),
        },
  );
  queryClient.setQueryData<MyMarketDispute>(standing, (held) =>
    held?.accountId !== account || held.judgementVersion !== dispute.judgementVersion
      ? held
      : // The one per version: once one is submitted the standing is `duplicate`, retracted or not.
        { ...held, eligibility: 'duplicate', dispute },
  );
}

// Recovery can start a first GET while the write is pending. With no data
// to patch, merely invalidating would accept that pre-write response.
async function refreshDisputeReads(client: QueryClient, marketId: string, account: string) {
  await Promise.all([
    restartQueries(client, myMarketDisputeKey(marketId, account)),
    restartQueries(client, myDisputesKey(account)),
    restartQueries(client, marketKey(marketId)),
  ]);
}

/** What a submission sends: the market and the body (the version, the links, the reason). */
export interface SubmitDisputeVariables {
  marketId: string;
  body: SubmitDisputeBody;
}

async function postDispute({ marketId, body }: SubmitDisputeVariables): Promise<MyDispute> {
  return unwrap(
    await api.POST('/api/v1/markets/{id}/disputes', { params: { path: { id: marketId } }, body }),
  ).data;
}

/**
 * `POST /markets/:id/disputes` as mutation options. The answer — the dispute, 검토 중 — goes into
 * the standing (`storeDispute`), then the member's disputes and the market are read again: the
 * market reads '이의 검토 중' now (the API republishes `market:status` too, which an open detail
 * follows). A refusal that says the screen is out of date asks for what it is out of date about:
 * the session when the cookie is another account's (`onSessionChanged`), `['me']` when the
 * onboarding is not done any more — the onboarding gate follows it — and the standing for a
 * DISPUTE_NOT_ALLOWED (the deadline came, the version was replaced, a dispute sent elsewhere).
 */
export function submitDisputeOptions(
  queryClient: QueryClient,
  onSessionChanged: () => void,
  post: (variables: SubmitDisputeVariables) => Promise<MyDispute> = postDispute,
) {
  return {
    mutationFn: post,
    onSuccess: async (dispute: MyDispute, variables: SubmitDisputeVariables) => {
      storeDispute(queryClient, dispute, variables.body.expectedAccountId);
      await refreshDisputeReads(queryClient, variables.marketId, variables.body.expectedAccountId);
    },
    onError: async (error: Error, variables: SubmitDisputeVariables) => {
      const failure = disputeSubmitFailure(error);
      if (failure.kind === 'session') onSessionChanged();
      if (failure.kind === 'onboarding') {
        await refreshOwnMe(queryClient, variables.body.expectedAccountId);
      }
      if (failure.kind === 'refusal' && failure.refresh) {
        await Promise.all([
          restartQueries(
            queryClient,
            myMarketDisputeKey(variables.marketId, variables.body.expectedAccountId),
          ),
          restartQueries(queryClient, marketKey(variables.marketId)),
        ]);
      }
    },
  };
}

/**
 * The submission screen's submit. Its body names the account the form was drawn for — the `Me` it
 * was drawn from — never the session's (ADR-0091, as `useCreateProposal`): the form waits for
 * `GET /me` and is keyed by that account.
 */
export function useSubmitDispute() {
  const queryClient = useQueryClient();
  const { refetch: refetchSession } = useSession();
  return useMutation(submitDisputeOptions(queryClient, () => void refetchSession()));
}

/** What a 철회 press sends: the dispute, its market and the account the screen shows. */
export interface RetractDisputeVariables {
  id: string;
  marketId: string;
  expectedAccountId: string;
}

async function postRetract({ id, expectedAccountId }: RetractDisputeVariables): Promise<MyDispute> {
  return unwrap(
    await api.POST('/api/v1/me/disputes/{disputeId}/retract', {
      params: { path: { disputeId: id } },
      body: { expectedAccountId },
    }),
  ).data;
}

/**
 * `POST /me/disputes/:id/retract` as mutation options: the answer goes into the caches
 * (`storeDispute`), then the member's disputes and the market are read again — on a refusal too,
 * since a 철회 refused for its status or its deadline means the screen is out of date. The
 * onboarding never refuses a 철회 (signed in is enough, as a proposal's), so nothing here asks for
 * `['me']`; a cookie of another account asks for the session.
 */
export function retractDisputeOptions(
  queryClient: QueryClient,
  onSessionChanged: () => void,
  post: (variables: RetractDisputeVariables) => Promise<MyDispute> = postRetract,
) {
  return {
    mutationFn: post,
    onSuccess: async (dispute: MyDispute, variables: RetractDisputeVariables) => {
      storeDispute(queryClient, dispute, variables.expectedAccountId);
      await refreshDisputeReads(queryClient, variables.marketId, variables.expectedAccountId);
    },
    onError: async (error: Error, variables: RetractDisputeVariables) => {
      if (isForAnotherAccount(error)) onSessionChanged();
      await refreshDisputeReads(queryClient, variables.marketId, variables.expectedAccountId);
    },
  };
}

/**
 * A dispute's 철회 (the submission screen's and MY's). Its body names the account whose screen it
 * is — the `Me` it was drawn from — never the session's (ADR-0091). So it offers no account of its
 * own.
 */
export function useRetractDispute() {
  const queryClient = useQueryClient();
  const { refetch: refetchSession } = useSession();
  return useMutation(retractDisputeOptions(queryClient, () => void refetchSession()));
}

/**
 * Whether the market takes 판정 이의 now, as a screen shows it (#173 items 5·6, ADR-0104): the API's
 * `disputeOpen` — the server's clock at the read — until its 이의 기한 comes on this screen's
 * clock. A held market publishes nothing at its deadline (the worker skips it), so a one-shot timer
 * takes the link and the note away then, without a reload (`useInstantReached`, whose core this
 * was before #142 waited for a next review time the same way); a later read that says otherwise
 * wins (an approved correction's new deadline, #176, ADR-0105, starts a new wait).
 *
 * `anchor` is the server's own instant at the read when the screen has one (the detail's `now`,
 * `detailWindowEnd`): the deadline is then judged at that instant plus the time elapsed since, as
 * the countdown measures (`tickingNow`), so a browser clock that runs ahead does not take the link
 * away early. Without one, the browser's clock. Never a clock read in render: the first render
 * — the server's HTML — is the API's flag alone, and the timer runs in an effect. `onClosed` runs
 * once the deadline comes on screen (the detail reads the market again then, for its label).
 */
export function useDisputeOpen(
  market: Pick<Market, 'disputeOpen' | 'disputeDeadline'>,
  anchor?: number,
  onClosed?: () => void,
): boolean {
  const deadline = openDisputeDeadline(market);
  // Open again for a new deadline (another read, another version): the timer waits for it afresh.
  const closed = useInstantReached(deadline, anchor, onClosed);
  return deadline !== null && !closed;
}
