import { readFileSync } from 'node:fs';
import {
  type InfiniteData,
  InfiniteQueryObserver,
  MutationObserver,
  QueryObserver,
  type QueryClient,
  type QueryObserverResult,
  hashKey,
} from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  api,
  type MarketSummary,
  type Me,
  type PriceAlertRule,
  type WatchState,
  type WatchlistItem,
} from '@/lib/api';
import { applyCardBookSnapshot } from '@/lib/market-depth-live';
import {
  WATCHLIST_PAGES_KEY,
  cardWatchKey,
  watchStateKey,
  watchlistPagesKey,
} from '@/lib/market-keys';
import {
  type MarketPages,
  applyStatus,
  applyTick,
  applyToPages,
  joinMarketPages,
} from '@/lib/market-live';
import { getQueryClient } from '@/lib/query-client';
import { watchPressesOnTheWire } from '@/lib/watch-presses';
import { type WatchButtonView, watchButtonView } from '@/lib/watchlist';
import { ME_QUERY_KEY } from './use-me';
import {
  type PriceAlertVariables,
  WATCH_MUTATION_KEY,
  type WatchVariables,
  type WatchlistPage,
  optimisticWatchState,
  updatePriceAlertOptions,
  updateWatchOptions,
  watchStateQueryOptions,
  watchlistInfiniteQueryOptions,
  withRowPriceAlert,
} from './use-watchlist';

/**
 * The 관심 등록 toggle's cache writes (#89, ADR-0064), driven through the REAL QueryClient
 * (`getQueryClient()` answers a fresh one per call under node). Nothing renders: apps/web runs
 * vitest under `environment: 'node'`, which is why the options are exported apart from their
 * hooks. A `QueryObserver` on the state stands in for the mounted button.
 */

const MARKET = '3F2504E0-4F89-11D3-9A0C-0305E82C3301';
const market = MARKET.toLowerCase();
/** A market no observer or earlier write ever made a state entry for. */
const UNSEEN_MARKET = '9b2e3c1d-4f5a-4b6c-8d7e-0f1a2b3c4d5e';

const me = (id: string): Me => ({
  id,
  email: `${id}@example.com`,
  emailVerified: true,
  profile: {
    publicId: 'k7m2p9qx4z',
    nickname: '테스터',
    role: 'user',
    createdAt: '2026-08-01T00:00:00.000Z',
    timeZone: null,
    nicknameChangeAvailableAt: null,
    interestCategoryIds: [],
    bio: null,
    imageUrl: null,
  },
  balance: { availableCoin: '0', lockedCoin: '0' },
  linkedAccounts: [],
  verification: {
    realName: '홍길동',
    phone: '01012345678',
    verifiedAt: '2026-10-18T00:00:00.000Z',
  },
  startGrant: null,
  firstOrderPlaced: false,
  onboarding: {
    consent: true,
    verification: true,
    nickname: true,
    completed: true,
    interests: true,
    nextStep: null,
    consents: [],
  },
});

/** The account the screen shows, which every press here names unless it says otherwise. */
const ACCOUNT = 'user-1';

/** The rule in force once both settings are approved (146-9): the owner's sample values. */
const RULE: PriceAlertRule = { thresholdPp: 5, intervalHours: 6 };

/** A watch state as the API answers it (#146: the switch off and no rule unless given). */
const stateOf = (
  watched: boolean,
  priceAlert = false,
  priceAlertRule: PriceAlertRule | null = null,
): WatchState => ({ watched, priceAlert, priceAlertRule });

const press = (watched: boolean, account = ACCOUNT): WatchVariables => ({
  marketId: MARKET,
  watched,
  expectedAccountId: account,
});

const outage = () => new ApiError(503, { code: 'INTERNAL', message: 'x' } as never);
const forAnotherAccount = () =>
  new ApiError(403, {
    code: 'FORBIDDEN',
    message: 'x',
    details: [{ path: ['expectedAccountId'], message: 'session belongs to another account' }],
  });

/** A promise the test settles itself, so "what the screen shows while it is out" is explicit. */
function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  return { promise, resolve, reject };
}

/**
 * The button's state observer, whose n-th read (1-based) answers `answer(n)`. Subscribing issues
 * the first read, as the button's mount does.
 */
function stateObserver(queryClient: QueryClient, answer: (read: number) => Promise<WatchState>) {
  let reads = 0;
  const observer = new QueryObserver<WatchState>(queryClient, {
    queryKey: watchStateKey(MARKET, ACCOUNT),
    queryFn: () => {
      reads += 1;
      return answer(reads);
    },
    retry: false,
  });
  const unsubscribe = observer.subscribe(() => undefined);
  return { observer, reads: () => reads, unsubscribe };
}

function toggle(
  queryClient: QueryClient,
  put: (variables: WatchVariables) => Promise<WatchState>,
  onSessionChanged: () => void = () => undefined,
) {
  return new MutationObserver(queryClient, updateWatchOptions(queryClient, onSessionChanged, put));
}

const watchedState = (queryClient: QueryClient, account = ACCOUNT) =>
  queryClient.getQueryData<WatchState>(watchStateKey(MARKET, account))?.watched;

describe('the watchlist queries', () => {
  it('key the state on the canonical id and the account on screen, and wait for that account (ADR-0091)', () => {
    expect(watchStateQueryOptions(MARKET, ACCOUNT).queryKey).toEqual([
      'watchlist',
      'market',
      market,
      ACCOUNT,
    ]);
    expect(watchStateQueryOptions(MARKET, ACCOUNT).enabled).toBe(true);
    // Not known yet — `GET /me` has not answered, or nobody is signed in: never asked.
    expect(watchStateQueryOptions(MARKET, undefined).enabled).toBe(false);
    // Each account's state is an entry of its own: the one read for A is never B's.
    expect(hashKey(watchStateKey(MARKET, 'user-2'))).not.toBe(
      hashKey(watchStateKey(MARKET, ACCOUNT)),
    );
    expect(watchlistInfiniteQueryOptions({}, undefined).enabled).toBe(false);
    expect(watchlistInfiniteQueryOptions({}, { user: {} }).queryKey).toEqual(watchlistPagesKey({}));
    // The home's 관심 시장 view (ADR-0065) is its own entry per order and category, apart from MY's.
    const view = { status: 'open', sort: 'recommended', category: 'economy' } as const;
    expect(watchlistInfiniteQueryOptions(view, { user: {} }).queryKey).toEqual(
      watchlistPagesKey(view),
    );
    expect(hashKey(watchlistPagesKey(view))).not.toBe(
      hashKey(watchlistPagesKey({ ...view, sort: 'watched' })),
    );
    expect(hashKey(watchlistPagesKey(view))).not.toBe(hashKey(watchlistPagesKey({})));
  });

  it('page the list on its cursor until a null one, so every watch is reachable (no cap)', async () => {
    const options = watchlistInfiniteQueryOptions({}, { user: {} });
    expect(options.initialPageParam).toBeUndefined();
    expect(
      options.getNextPageParam({ items: [], nextCursor: null, priceAlertRule: null }),
    ).toBeUndefined();
    expect(
      options.getNextPageParam({ items: [], nextCursor: 'cursor-2', priceAlertRule: RULE }),
    ).toBe('cursor-2');

    const row = (id: string) => ({ id, priceAlert: false }) as WatchlistItem;
    const first: WatchlistPage = {
      items: [row('m2')],
      nextCursor: 'cursor-2',
      priceAlertRule: null,
    };
    const last: WatchlistPage = { items: [row('m1')], nextCursor: null, priceAlertRule: null };
    const queryClient = getQueryClient();
    try {
      // The real queryFn needs a cookie and a server; what is pinned is that the page shape and
      // the two page-param rules compose into a list that ends by itself (use-my-history.test.ts).
      const data = await queryClient.fetchInfiniteQuery({
        queryKey: options.queryKey,
        initialPageParam: options.initialPageParam,
        getNextPageParam: options.getNextPageParam,
        queryFn: ({ pageParam }: { pageParam: string | undefined }) =>
          Promise.resolve(pageParam === undefined ? first : last),
        pages: 3,
      });
      expect(data.pageParams).toEqual([undefined, 'cursor-2']);
      expect(data.pages.flatMap((page) => page.items).map((item) => item.id)).toEqual(['m2', 'm1']);
    } finally {
      queryClient.clear();
    }
  });

  it('join a late list answer like the home grid, so a card is never rolled back', () => {
    // The `structuralSharing` registration on ['watchlist', 'pages'] (query-client.ts).
    const queryClient = getQueryClient();
    const card: MarketSummary = {
      representativeTheme: null,
      series: null,
      id: market,
      slug: 'rate-cut-2026',
      title: '기준금리 인하?',
      category: { slug: 'economy', nameKo: '경제' },
      imageUrl: null,
      status: 'closed',
      judgementDelayed: false,
      disputeUnderReview: false,
      lastPrice: 63,
      lastFillAt: '2026-09-07T00:00:00.000Z',
      volumeCoin: '130000',
      tradeCount: 11,
      traderCount: 5,
      statsRevision: '11',
      closeAt: '2026-10-01T00:00:00.000Z',
      openAt: '2026-09-01T00:00:00.000Z',
      scheduledOpenAt: '2026-09-01T00:00:00.000Z',
      resolvedResult: null,
      judgementVersion: null,
      disputeDeadline: null,
      disputeOpen: false,
      statusEventId: '3',
      createdAt: '2026-08-30T00:00:00.000Z',
    };
    const pages = (row: MarketSummary): MarketPages => ({
      pages: [{ items: [row], nextCursor: null }],
      pageParams: [undefined],
    });
    const key = watchlistPagesKey({});
    queryClient.setQueryData(key, pages(card));
    // An answer that left before the trade and the close it carries.
    queryClient.setQueryData(
      key,
      pages({ ...card, status: 'open', statusEventId: '2', lastPrice: 50, tradeCount: 10 }),
    );
    const held = queryClient.getQueryData<MarketPages>(key)?.pages[0]?.items[0];
    expect(held).toMatchObject({ status: 'closed', lastPrice: 63, tradeCount: 11 });
    // The state under the same root is no page and is never joined as one.
    queryClient.setQueryData(watchStateKey(MARKET, ACCOUNT), stateOf(true));
    queryClient.setQueryData(watchStateKey(MARKET, ACCOUNT), stateOf(false));
    expect(watchedState(queryClient)).toBe(false);
  });
});

describe('updateWatchOptions', () => {
  it('moves the state on the press, keeps the server’s answer, and refreshes the list and the state', async () => {
    const queryClient = getQueryClient();
    queryClient.setQueryData(ME_QUERY_KEY, me('user-1'));
    const state = stateObserver(queryClient, (read) => Promise.resolve(stateOf(read > 1)));
    // A list MY fetched earlier: the press must mark it for a refetch.
    queryClient.setQueryData(watchlistPagesKey({}), {
      pages: [{ items: [], nextCursor: null }],
      pageParams: [undefined],
    });
    try {
      await state.observer.refetch();
      expect(watchedState(queryClient)).toBe(false);

      const answer = deferred<WatchState>();
      const sent: WatchVariables[] = [];
      const observer = toggle(queryClient, (variables) => {
        sent.push(variables);
        return answer.promise;
      });
      const done = observer.mutate(press(true));
      await new Promise((resolve) => setTimeout(resolve, 0));
      // Optimistic: pressed before the server answered.
      expect(watchedState(queryClient)).toBe(true);
      expect(sent).toEqual([press(true)]);

      answer.resolve(stateOf(true));
      await done;
      expect(watchedState(queryClient)).toBe(true);
      // The state was read again so the screen ends on the server's word; the list is stale.
      expect(state.reads()).toBe(2);
      expect(
        queryClient.getQueryCache().find({ queryKey: watchlistPagesKey({}) })?.state.isInvalidated,
      ).toBe(true);
      expect(queryClient.getQueryCache().findAll({ queryKey: WATCHLIST_PAGES_KEY })).toHaveLength(
        1,
      );
    } finally {
      state.unsubscribe();
    }
  });

  it('puts the state back when the press fails', async () => {
    const queryClient = getQueryClient();
    queryClient.setQueryData(ME_QUERY_KEY, me('user-1'));
    // The read after the failed press fails too (the API is down): a failed refetch keeps what
    // the cache holds, so only the rollback can have put `true` back — not the server's word.
    const state = stateObserver(queryClient, (read) =>
      read === 1 ? Promise.resolve(stateOf(true)) : Promise.reject(outage()),
    );
    try {
      await state.observer.refetch();
      const observer = toggle(queryClient, () => Promise.reject(outage()));
      await expect(observer.mutate(press(false))).rejects.toThrow();
      expect(state.reads()).toBe(2);
      expect(watchedState(queryClient)).toBe(true);
    } finally {
      state.unsubscribe();
    }
  });

  it('drops a state read that left before the press, so its old answer cannot undo the press', async () => {
    // The button accepts a press while a background read is out (a refocus, a reconnect): the
    // read left before the write and would land after the optimistic state with the old one.
    const queryClient = getQueryClient();
    queryClient.setQueryData(ME_QUERY_KEY, me('user-1'));
    const background = deferred<WatchState>();
    const state = stateObserver(queryClient, (read) =>
      read === 1
        ? Promise.resolve(stateOf(false))
        : read === 2
          ? background.promise
          : Promise.resolve(stateOf(true)),
    );
    try {
      await state.observer.refetch();
      void state.observer.refetch();
      expect(state.reads()).toBe(2);

      const answer = deferred<WatchState>();
      const done = toggle(queryClient, () => answer.promise).mutate(press(true));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(watchedState(queryClient)).toBe(true);

      // The old answer lands while the PUT is still out: the press keeps the screen.
      background.resolve(stateOf(false));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(watchedState(queryClient)).toBe(true);

      answer.resolve(stateOf(true));
      await done;
      expect(watchedState(queryClient)).toBe(true);
    } finally {
      state.unsubscribe();
    }
  });

  it('holds no state again when it held none before a failed press, rather than keep the guess', async () => {
    const queryClient = getQueryClient();
    queryClient.setQueryData(ME_QUERY_KEY, me('user-1'));
    let reads = 0;
    const observer = toggle(queryClient, () => Promise.reject(outage()));
    // No state observer has answered: the cache holds nothing for this market.
    const state = new QueryObserver<WatchState>(queryClient, {
      queryKey: watchStateKey(MARKET, ACCOUNT),
      queryFn: () => {
        reads += 1;
        return Promise.resolve(stateOf(false));
      },
      enabled: false,
      retry: false,
    });
    const unsubscribe = state.subscribe(() => undefined);
    try {
      await expect(observer.mutate(press(true))).rejects.toThrow();
      // The optimistic `true` is gone: the entry is back to holding nothing.
      expect(watchedState(queryClient)).toBeUndefined();
      expect(reads).toBe(0);
    } finally {
      unsubscribe();
    }
    // With no entry at all before the press, the optimistic one goes too.
    await expect(observer.mutate({ ...press(true), marketId: UNSEEN_MARKET })).rejects.toThrow();
    expect(queryClient.getQueryState(watchStateKey(UNSEEN_MARKET, ACCOUNT))).toBeUndefined();
  });

  it('draws no button after a failed first read, and the toggle once a later read succeeds', async () => {
    // The API is down: the first read fails, so the button is not drawn at all (owner decision
    // 2026-10-16, ADR-0064) — an unpressed toggle would tell a member who came to unwatch that
    // the market is not watched. The next read (a refocus, a reconnect) answers and brings the
    // toggle with the real state, never the placeholder in between.
    const queryClient = getQueryClient();
    queryClient.setQueryData(ME_QUERY_KEY, me('user-1'));
    const state = stateObserver(queryClient, (read) =>
      read === 1 ? Promise.reject(outage()) : Promise.resolve(stateOf(true)),
    );
    const views: WatchButtonView[] = [];
    const view = (result: QueryObserverResult<WatchState>) =>
      watchButtonView({
        sessionPending: false,
        signedIn: true,
        profileFailed: false,
        state: result,
        saving: false,
      });
    const stopViews = state.observer.subscribe((result) => views.push(view(result)));
    try {
      await state.observer.refetch();
      expect(state.observer.getCurrentResult()).toMatchObject({
        status: 'error',
        isFetched: true,
        data: undefined,
      });
      expect(view(state.observer.getCurrentResult())).toEqual({ kind: 'hidden' });
      views.length = 0;

      await state.observer.refetch();
      expect(state.reads()).toBe(2);
      expect(views.filter((drawn) => drawn.kind === 'placeholder')).toEqual([]);
      expect(view(state.observer.getCurrentResult())).toEqual({
        kind: 'toggle',
        pressed: true,
        press: 'unwatch',
      });
    } finally {
      stopViews();
      state.unsubscribe();
    }
  });

  it('keeps a drawn toggle through a refetch that fails after a success', async () => {
    // TanStack keeps the data it had when a later read fails, so the toggle (which may hold the
    // keyboard focus) is neither hidden nor swapped for the placeholder.
    const queryClient = getQueryClient();
    queryClient.setQueryData(ME_QUERY_KEY, me('user-1'));
    const state = stateObserver(queryClient, (read) =>
      read === 1 ? Promise.resolve(stateOf(false)) : Promise.reject(outage()),
    );
    const views: WatchButtonView[] = [];
    const view = (result: QueryObserverResult<WatchState>) =>
      watchButtonView({
        sessionPending: false,
        signedIn: true,
        profileFailed: false,
        state: result,
        saving: false,
      });
    const stopViews = state.observer.subscribe((result) => views.push(view(result)));
    try {
      await state.observer.refetch();
      views.length = 0;
      await state.observer.refetch();
      expect(state.reads()).toBe(2);
      expect(views.filter((drawn) => drawn.kind !== 'toggle')).toEqual([]);
      expect(view(state.observer.getCurrentResult())).toEqual({
        kind: 'toggle',
        pressed: false,
        press: 'watch',
      });
    } finally {
      stopViews();
      state.unsubscribe();
    }
  });

  it('asks for the session again on a refusal as another account, and puts the state back', async () => {
    const queryClient = getQueryClient();
    queryClient.setQueryData(ME_QUERY_KEY, me('user-1'));
    queryClient.setQueryData(watchStateKey(MARKET, ACCOUNT), stateOf(false));
    let sessions = 0;
    const observer = toggle(
      queryClient,
      () => Promise.reject(forAnotherAccount()),
      () => {
        sessions += 1;
      },
    );
    await expect(observer.mutate(press(true))).rejects.toThrow();
    expect(sessions).toBe(1);
    expect(watchedState(queryClient)).toBe(false);

    // Any other failure does not, and puts the state back too. No observer holds the state, so
    // no read after the failure can stand in for the rollback.
    await expect(
      toggle(
        queryClient,
        () => Promise.reject(outage()),
        () => {
          sessions += 1;
        },
      ).mutate(press(true)),
    ).rejects.toThrow();
    expect(sessions).toBe(1);
    expect(watchedState(queryClient)).toBe(false);
  });

  it('writes only the state of the account the press named, never another account’s (ADR-0091)', async () => {
    // The press names the account whose state the toggle drew, and every write of it — the
    // optimistic state, the answer, the rollback — goes into that account's entry: B's, read
    // after `['me']` turned to B (in place, or after SessionCacheGuard's reset), is left alone.
    // One entry for both would carry A's press into B's toggle.
    const queryClient = getQueryClient();
    queryClient.setQueryData(ME_QUERY_KEY, me('user-1'));
    queryClient.setQueryData(watchStateKey(MARKET, 'user-1'), stateOf(false));
    queryClient.setQueryData(watchStateKey(MARKET, 'user-2'), stateOf(false));
    const answer = deferred<WatchState>();
    const observer = toggle(queryClient, () => answer.promise);
    const done = observer.mutate(press(true, 'user-1'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(watchedState(queryClient, 'user-1')).toBe(true);
    expect(watchedState(queryClient, 'user-2')).toBe(false);

    // The tab switched to user-2 while the press was out.
    queryClient.setQueryData(ME_QUERY_KEY, me('user-2'));
    answer.resolve(stateOf(true));
    await done;
    expect(watchedState(queryClient, 'user-1')).toBe(true);
    expect(watchedState(queryClient, 'user-2')).toBe(false);

    // A failure landing then puts user-1's state back, and leaves user-2's alone.
    const failing = deferred<WatchState>();
    const second = toggle(queryClient, () => failing.promise).mutate(press(false, 'user-1'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(watchedState(queryClient, 'user-1')).toBe(false);
    queryClient.setQueryData(watchStateKey(MARKET, 'user-2'), stateOf(true));
    failing.reject(outage());
    await expect(second).rejects.toThrow();
    expect(watchedState(queryClient, 'user-1')).toBe(true);
    expect(watchedState(queryClient, 'user-2')).toBe(true);
  });
});

describe('the account the toggle draws and names (ADR-0091)', () => {
  it('is the one of the `Me` the detail was drawn from, never the session’s', () => {
    // In the render between the session naming B and SessionCacheGuard's reset the toggle still
    // shows A's state, and a press naming the session's account would be taken with B's cookie:
    // B's watch set to the opposite of A's. No component renders under node, so the wiring is
    // pinned in the sources: the hook offers no account (no session id), the button hands it the
    // header's `Me`'s id — which keys the state (above) — and sends that. e2e watchlist.spec.ts
    // ('탭의 계정이 …', '탭의 세션이 …') drives both orders.
    const source = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
    expect(source('./use-watchlist.ts')).not.toMatch(/user\.id|\bmeBelongsTo\b/);
    const button = source('../components/market/watch-button.tsx');
    expect(button).toContain('const accountId = me.data?.id;');
    expect(button).toContain('useWatch(marketId, accountId)');
    expect(button).toContain('expectedAccountId: accountId');
    expect(button).not.toMatch(/\bwatch\.accountId\b/);
  });

  it('hides the toggle when `GET /me` failed without ever answering, rather than a placeholder for good', () => {
    // The state is read for the `Me`'s account only, so with no answer it is never read: the rung
    // for a state that could not be read (ADR-0064 — nothing drawn) rather than the placeholder.
    // e2e watchlist.spec.ts ('`GET /me`를 읽지 못하면 …') drives it.
    const button = readFileSync(
      new URL('../components/market/watch-button.tsx', import.meta.url),
      'utf8',
    );
    expect(button).toContain(
      'profileFailed: me.isLoggedIn && me.isError && accountId === undefined,',
    );
  });
});

/** A watchlist row (#146): the card's row and the watch's switch. */
const listed = (id: string, priceAlert: boolean): WatchlistItem => ({
  representativeTheme: null,
  series: null,
  id,
  slug: `market-${id}`,
  title: '기준금리 인하?',
  category: { slug: 'economy', nameKo: '경제' },
  imageUrl: null,
  status: 'open',
  judgementDelayed: false,
  disputeUnderReview: false,
  lastPrice: 50,
  lastFillAt: '2026-09-07T00:00:00.000Z',
  volumeCoin: '1000',
  tradeCount: 10,
  traderCount: 4,
  statsRevision: '10',
  closeAt: '2026-10-01T00:00:00.000Z',
  openAt: '2026-09-01T00:00:00.000Z',
  scheduledOpenAt: '2026-09-01T00:00:00.000Z',
  resolvedResult: null,
  judgementVersion: null,
  disputeDeadline: null,
  disputeOpen: false,
  statusEventId: '2',
  createdAt: '2026-08-30T00:00:00.000Z',
  priceAlert,
});

/** MY's pages as `useInfiniteQuery` holds them, every page carrying `rule`. */
const watchlistPages = (
  rows: WatchlistItem[][],
  rule: PriceAlertRule | null = RULE,
): InfiniteData<WatchlistPage> => ({
  pages: rows.map((items, index) => ({
    items,
    nextCursor: index === rows.length - 1 ? null : `cursor-${String(index + 2)}`,
    priceAlertRule: rule,
  })),
  pageParams: rows.map((_, index) => (index === 0 ? undefined : `cursor-${String(index + 1)}`)),
});

const switchPress = (enabled: boolean, account = ACCOUNT): PriceAlertVariables => ({
  marketId: MARKET,
  enabled,
  expectedAccountId: account,
});

describe('card watches and mounted private lists (#454)', () => {
  const pages = watchlistPagesKey({});
  const home = watchlistPagesKey({ status: 'open', sort: 'watched' });
  const detail = watchStateKey(MARKET, ACCOUNT);
  const star = cardWatchKey(MARKET, ACCOUNT);
  const other = listed(UNSEEN_MARKET, false);
  const row = listed(market, true);

  it.each([55, null])(
    'keeps a live ask of %s on an unrelated card when cancellation is followed by a failed read',
    async (yes) => {
      const client = getQueryClient();
      client.setQueryData(ME_QUERY_KEY, me(ACCOUNT));
      const prior = watchlistPages([[row, { ...other, bestAsks: { yes: 34, no: null } }]]);
      client.setQueryData(pages, prior);
      const oldRead = deferred<InfiniteData<WatchlistPage>>();
      const read = vi.fn().mockReturnValueOnce(oldRead.promise).mockRejectedValue(outage());
      const observer = new QueryObserver(client, { queryKey: pages, queryFn: read, retry: false });
      const stop = observer.subscribe(() => undefined);
      try {
        const late = observer.refetch();
        applyCardBookSnapshot(
          client,
          {
            type: 'market:book',
            marketId: other.id,
            ts: other.createdAt,
            snapshot: {
              marketId: other.id,
              readStartedAt: other.createdAt,
              asOf: other.createdAt,
              marketRejectReason: null,
              contracts: (['YES', 'NO'] as const).map((outcome) => ({
                outcome,
                bestAskCoin: outcome === 'YES' ? yes : null,
                bestBidCoin: null,
                asks: [],
                bids: [],
              })),
            },
          },
          [WATCHLIST_PAGES_KEY],
        );
        await toggle(client, () => Promise.resolve(stateOf(false))).mutate(press(false));
        oldRead.resolve(prior);
        await late;
        expect(observer.getCurrentResult().isRefetchError).toBe(true);
        expect(client.getQueryData(pages)).toEqual(
          watchlistPages([[{ ...other, bestAsks: { yes, no: null } }]]),
        );
      } finally {
        stop();
        client.clear();
      }
    },
  );

  it('coalesces ten overlapping removals into one pass over ten loaded pages', async () => {
    const client = getQueryClient();
    client.setQueryData(ME_QUERY_KEY, me(ACCOUNT));
    const removed = Array.from({ length: 10 }, (_, i) => listed('remove-' + String(i), false));
    const kept = removed.map((_, i) => listed('keep-' + String(i), false));
    const prior = watchlistPages(removed.map((item, i) => [item, kept[i]!]));
    const next = watchlistPages(kept.map((item) => [item]));
    client.setQueryData(pages, prior);
    const read = vi.fn(({ pageParam }: { pageParam: string | undefined }) =>
      Promise.resolve(next.pages[next.pageParams.indexOf(pageParam)]!),
    );
    const observer = new InfiniteQueryObserver(client, {
      ...watchlistInfiniteQueryOptions({}, { user: {} }),
      queryFn: read,
    });
    const stop = observer.subscribe(() => undefined);
    try {
      const answers = removed.map(() => deferred<WatchState>());
      const writes = removed.map(({ id }, i) =>
        toggle(client, () => answers[i]!.promise).mutate({ ...press(false), marketId: id }),
      );
      for (let i = 0; i < removed.length; i++) {
        expect(read).not.toHaveBeenCalled();
        answers[i]!.resolve(stateOf(false));
        await writes[i];
      }
      expect(read).toHaveBeenCalledTimes(10);
      expect(client.getQueryData(pages)).toEqual(next);
    } finally {
      stop();
      client.clear();
    }
  });

  it('aborts an old page request and stops its remaining cursor chain', async () => {
    const client = getQueryClient();
    client.setQueryData(ME_QUERY_KEY, me(ACCOUNT));
    client.setQueryData(pages, watchlistPages([[row], [other]]));
    const late = deferred<never>();
    const read = vi.spyOn(api, 'GET').mockReturnValueOnce(late.promise);
    const observer = new InfiniteQueryObserver(client, {
      ...watchlistInfiniteQueryOptions({}, { user: {} }),
      retry: false,
    });
    const stop = observer.subscribe(() => undefined);
    try {
      const old = observer.refetch();
      const signal = (read.mock.calls[0]?.[1] as { signal: AbortSignal } | undefined)?.signal;
      expect(signal?.aborted).toBe(false);
      const answer = (items: WatchlistItem[], nextCursor: string | null) =>
        ({
          data: { data: items, meta: { nextCursor, priceAlertRule: RULE } },
          response: new Response(),
        }) as never;
      read.mockResolvedValue(answer([other], null));
      await toggle(client, () => Promise.resolve(stateOf(false))).mutate(press(false));
      expect(signal?.aborted).toBe(true);
      late.resolve(answer([row], 'discarded-cursor'));
      await old;
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(read).toHaveBeenCalledTimes(2);
      expect(client.getQueryData(pages)).toEqual(watchlistPages([[other]]));
    } finally {
      read.mockRestore();
      stop();
      client.clear();
    }
  });

  it('notifies just the matching market and account even across remounts and grid redraws', async () => {
    const client = getQueryClient();
    const pending = watchPressesOnTheWire(client, market, ACCOUNT);
    const selected = vi.fn();
    const unrelated = vi.fn();
    const stops = [
      pending.subscribe(selected),
      watchPressesOnTheWire(client, market, 'another-account').subscribe(unrelated),
      ...Array.from({ length: 200 }, (_, i) =>
        watchPressesOnTheWire(client, String(i), ACCOUNT).subscribe(unrelated),
      ),
    ];
    try {
      const answer = deferred<WatchState>();
      const write = toggle(client, () => answer.promise).mutate(press(true));
      expect(watchPressesOnTheWire(client, MARKET, ACCOUNT).pending()).toBe(true);
      for (let i = 0; i < 200; i++) toggle(client, () => Promise.resolve(stateOf(false)));
      expect(selected).toHaveBeenCalledOnce();
      answer.resolve(stateOf(true));
      await write;
      expect(pending.pending()).toBe(false);
      expect(selected).toHaveBeenCalledTimes(2);
      expect(unrelated).not.toHaveBeenCalled();
    } finally {
      for (const stop of stops) stop();
      client.clear();
    }
  });

  it('keeps an inactive list stale when an old empty read resolves after a successful addition', async () => {
    const client = getQueryClient();
    client.setQueryData(ME_QUERY_KEY, me(ACCOUNT));
    client.setQueryData(pages, watchlistPages([[]]));
    const oldRead = deferred<InfiniteData<WatchlistPage>>();
    const read = vi
      .fn()
      .mockReturnValueOnce(oldRead.promise)
      .mockResolvedValue(watchlistPages([[row]]));
    const observer = new QueryObserver(client, { queryKey: pages, queryFn: read });
    const stop = observer.subscribe(() => undefined);
    const late = observer.refetch();
    stop();
    await toggle(client, () => Promise.resolve(stateOf(true))).mutate(press(true));
    oldRead.resolve(watchlistPages([[]]));
    await late;
    expect(read).toHaveBeenCalledOnce();
    expect(client.getQueryState(pages)?.isInvalidated).toBe(true);
    const remount = observer.subscribe(() => undefined);
    try {
      await observer.refetch({ cancelRefetch: false });
      expect(read).toHaveBeenCalledTimes(2);
      expect(client.getQueryData(pages)).toEqual(watchlistPages([[row]]));
    } finally {
      remount();
      client.clear();
    }
  });

  it('keeps a requested next page and filters the stale head it carries when the refresh fails', async () => {
    const client = getQueryClient();
    client.setQueryData(ME_QUERY_KEY, me(ACCOUNT));
    const initial = watchlistPages([[row, other], [listed('next', false)]]);
    client.setQueryData(pages, { pages: initial.pages.slice(0, 1), pageParams: [undefined] });
    const more = deferred<WatchlistPage>();
    const read = vi.fn().mockReturnValueOnce(more.promise).mockRejectedValue(outage());
    const observer = new InfiniteQueryObserver(client, {
      ...watchlistInfiniteQueryOptions({}, { user: {} }),
      queryFn: read,
      retry: false,
    });
    const stop = observer.subscribe(() => undefined);
    try {
      const answer = deferred<WatchState>();
      const write = toggle(client, () => answer.promise).mutate(press(false));
      const page = observer.fetchNextPage();
      answer.resolve(stateOf(false));
      await vi.waitFor(() =>
        expect(client.getQueryData<InfiniteData<WatchlistPage>>(pages)?.pages[0]?.items).toEqual([
          other,
        ]),
      );
      expect(observer.getCurrentResult().isFetchingNextPage).toBe(true);
      more.resolve(initial.pages[1]!);
      await Promise.all([page, write]);
      expect(client.getQueryData(pages)).toEqual(
        watchlistPages([[other], initial.pages[1]!.items]),
      );
      expect(observer.getCurrentResult().isRefetchError).toBe(true);
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      stop();
      client.clear();
    }
  });

  it('rolls back both stars on a cookie mismatch without any refetch before the session changes', async () => {
    const client = getQueryClient();
    client.setQueryData(ME_QUERY_KEY, me(ACCOUNT));
    const initial = watchlistPages([[row]]);
    client.setQueryData(pages, initial);
    client.setQueryData(detail, stateOf(true, true, RULE));
    client.setQueryData(star, { watched: true });
    const read = vi.fn().mockResolvedValue(watchlistPages([[other]]));
    const stops = [pages, detail, star].map((queryKey) =>
      new QueryObserver(client, { queryKey, queryFn: read }).subscribe(() => undefined),
    );
    const changed = vi.fn();
    try {
      const mismatch = forAnotherAccount();
      await expect(
        toggle(client, () => Promise.reject(mismatch), changed).mutate(press(false)),
      ).rejects.toBe(mismatch);
      expect(changed).toHaveBeenCalledOnce();
      expect(read).not.toHaveBeenCalled();
      expect(client.getQueryData(star)).toEqual({ watched: true });
      expect(client.getQueryData(detail)).toEqual(stateOf(true, true, RULE));
      expect(client.getQueryData(pages)).toEqual(initial);
      for (const key of [pages, detail, star])
        expect(client.getQueryState(key)?.isInvalidated).toBe(false);
    } finally {
      for (const stop of stops) stop();
      client.clear();
    }
  });

  it('removes an unwatched row and alert across pages even if the old read arrives and refresh fails', async () => {
    const client = getQueryClient();
    client.setQueryData(ME_QUERY_KEY, me(ACCOUNT));
    const prior = watchlistPages([[other], [row]]);
    const oldRead = deferred<InfiniteData<WatchlistPage>>();
    const read = vi.fn().mockReturnValueOnce(oldRead.promise).mockRejectedValue(outage());
    client.setQueryData(pages, prior);
    client.setQueryData(home, watchlistPages([[row, other]]));
    client.setQueryData(star, { watched: true });
    const observer = new QueryObserver(client, { queryKey: pages, queryFn: read, retry: false });
    const stop = observer.subscribe(() => undefined);
    try {
      const late = observer.refetch();
      await toggle(client, () => Promise.resolve(stateOf(false, false, RULE))).mutate(press(false));
      oldRead.resolve(prior);
      await late;
      expect(read).toHaveBeenCalledTimes(2);
      expect(observer.getCurrentResult().isRefetchError).toBe(true);
      expect(client.getQueryData(star)).toEqual({ watched: false });
      expect(client.getQueryData(detail)).toEqual(stateOf(false, false, RULE));
      expect(client.getQueryData(pages)).toEqual(watchlistPages([[other], []]));
      expect(client.getQueryData(home)).toEqual(watchlistPages([[other]]));
      expect(client.getQueryState(home)?.isInvalidated).toBe(true);
    } finally {
      stop();
      client.clear();
    }
  });

  it('does not remove or refetch the next account’s rows when a previous unwatch finishes', async () => {
    const client = getQueryClient();
    client.setQueryData(ME_QUERY_KEY, me(ACCOUNT));
    const answer = deferred<WatchState>();
    const sent = deferred<void>();
    const pending = toggle(client, () => {
      sent.resolve();
      return answer.promise;
    }).mutate(press(false));
    await sent.promise;
    client.setQueryData(ME_QUERY_KEY, me('user-2'));
    const next = watchlistPages([[row, other]]);
    client.setQueryData(pages, next);
    const read = vi.fn().mockResolvedValue(watchlistPages([[]]));
    const stop = new QueryObserver(client, { queryKey: pages, queryFn: read }).subscribe(
      () => undefined,
    );
    try {
      answer.resolve(stateOf(false, false, RULE));
      await pending;
      expect(client.getQueryData(pages)).toEqual(next);
      expect(read).not.toHaveBeenCalled();
    } finally {
      stop();
      client.clear();
    }
  });
});

describe('the watch press and the 가격 변동 알림 switch (#146, ADR-0183)', () => {
  it('keeps the switch on a repeated watch, and draws it off on a new watch or an unwatch', () => {
    // 146-2: a new watch is a new row, off; an unwatch deletes the row; a repeated watch keeps it.
    expect(optimisticWatchState(stateOf(true, true, RULE), true)).toEqual(
      stateOf(true, true, RULE),
    );
    expect(optimisticWatchState(stateOf(false, false, RULE), true)).toEqual(
      stateOf(true, false, RULE),
    );
    expect(optimisticWatchState(stateOf(true, true, RULE), false)).toEqual(
      stateOf(false, false, RULE),
    );
    // Nothing held yet (a press after a failed read): off, and no rule until one is read.
    expect(optimisticWatchState(undefined, true)).toEqual(stateOf(true));
    // The rule is never guessed: the one last read rides along, null included.
    expect(optimisticWatchState(stateOf(true, true, null), true)).toEqual(stateOf(true, true));
  });

  it('writes that state on the press, under the watch mutation key the switch waits on', async () => {
    const queryClient = getQueryClient();
    queryClient.setQueryData(watchStateKey(MARKET, ACCOUNT), stateOf(true, true, RULE));
    const answer = deferred<WatchState>();
    const observer = toggle(queryClient, () => answer.promise);
    expect(updateWatchOptions(queryClient, () => undefined).mutationKey).toEqual(
      WATCH_MUTATION_KEY,
    );
    expect(WATCH_MUTATION_KEY).toEqual(['watchlist', 'watch']);
    const done = observer.mutate(press(true));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(queryClient.getQueryData(watchStateKey(MARKET, ACCOUNT))).toEqual(
      stateOf(true, true, RULE),
    );
    // The detail's switch finds it by the key and the market (`useWatchPressPending`).
    expect(
      queryClient.isMutating({
        mutationKey: WATCH_MUTATION_KEY,
        predicate: (mutation) =>
          (mutation.state.variables as WatchVariables | undefined)?.marketId === MARKET,
      }),
    ).toBe(1);
    answer.resolve(stateOf(true, true, RULE));
    await done;
    expect(queryClient.isMutating({ mutationKey: WATCH_MUTATION_KEY })).toBe(0);
  });

  it('writes a switch answer into the account’s state and the row of every watchlist page, then reads both again', async () => {
    const queryClient = getQueryClient();
    queryClient.setQueryData(ME_QUERY_KEY, me(ACCOUNT));
    const state = stateObserver(queryClient, () => Promise.resolve(stateOf(true, true, RULE)));
    const other = '0f1e2d3c-4b5a-4c6d-8e7f-8a9b0c1d2e3f';
    // MY's tab (two pages) and the home's 관심 시장 view, both holding the market's row.
    queryClient.setQueryData(
      watchlistPagesKey({}),
      watchlistPages([[listed(other, true)], [listed(market, false)]]),
    );
    const view = { status: 'open', sort: 'watched' } as const;
    queryClient.setQueryData(watchlistPagesKey(view), watchlistPages([[listed(market, false)]]));
    try {
      await state.observer.refetch();
      expect(state.reads()).toBe(1);
      queryClient.setQueryData(watchStateKey(MARKET, ACCOUNT), stateOf(true, false, RULE));
      const sent: PriceAlertVariables[] = [];
      const observer = new MutationObserver(
        queryClient,
        updatePriceAlertOptions(
          queryClient,
          () => undefined,
          (variables) => {
            sent.push(variables);
            return Promise.resolve(stateOf(true, true, RULE));
          },
        ),
      );
      await observer.mutate(switchPress(true));
      expect(sent).toEqual([switchPress(true)]);
      expect(queryClient.getQueryData(watchStateKey(MARKET, ACCOUNT))).toEqual(
        stateOf(true, true, RULE),
      );
      const tab = queryClient.getQueryData<InfiniteData<WatchlistPage>>(watchlistPagesKey({}));
      expect(tab?.pages.map((page) => page.items.map((row) => row.priceAlert))).toEqual([
        [true],
        [true],
      ]);
      expect(tab?.pages.map((page) => page.priceAlertRule)).toEqual([RULE, RULE]);
      expect(
        queryClient.getQueryData<InfiniteData<WatchlistPage>>(watchlistPagesKey(view))?.pages[0]
          ?.items[0]?.priceAlert,
      ).toBe(true);
      // Read again so every screen ends on the server's word.
      expect(state.reads()).toBe(2);
      for (const entry of queryClient.getQueryCache().findAll({ queryKey: WATCHLIST_PAGES_KEY })) {
        expect(entry.state.isInvalidated).toBe(true);
      }
    } finally {
      state.unsubscribe();
    }
  });

  it('on a refusal as another account asks for the session again and writes and reads nothing', async () => {
    const queryClient = getQueryClient();
    queryClient.setQueryData(watchStateKey(MARKET, ACCOUNT), stateOf(true, false, RULE));
    queryClient.setQueryData(watchlistPagesKey({}), watchlistPages([[listed(market, false)]]));
    let sessions = 0;
    const observer = new MutationObserver(
      queryClient,
      updatePriceAlertOptions(
        queryClient,
        () => {
          sessions += 1;
        },
        () => Promise.reject(forAnotherAccount()),
      ),
    );
    await expect(observer.mutate(switchPress(true))).rejects.toThrow();
    expect(sessions).toBe(1);
    expect(queryClient.getQueryData(watchStateKey(MARKET, ACCOUNT))).toEqual(
      stateOf(true, false, RULE),
    );
    expect(queryClient.getQueryState(watchStateKey(MARKET, ACCOUNT))?.isInvalidated).toBe(false);
    expect(
      queryClient.getQueryCache().find({ queryKey: watchlistPagesKey({}) })?.state.isInvalidated,
    ).toBe(false);
    expect(
      queryClient.getQueryData<InfiniteData<WatchlistPage>>(watchlistPagesKey({}))?.pages[0]
        ?.items[0]?.priceAlert,
    ).toBe(false);
  });

  it('on any other refusal writes nothing and reads both again, so the place follows the server', async () => {
    const queryClient = getQueryClient();
    queryClient.setQueryData(watchStateKey(MARKET, ACCOUNT), stateOf(true, false, RULE));
    queryClient.setQueryData(watchlistPagesKey({}), watchlistPages([[listed(market, false)]]));
    let sessions = 0;
    const refused = new ApiError(409, {
      code: 'PRICE_ALERT_NOT_ALLOWED',
      message: 'x',
      details: { reason: 'not_watched' },
    } as never);
    const observer = new MutationObserver(
      queryClient,
      updatePriceAlertOptions(
        queryClient,
        () => {
          sessions += 1;
        },
        () => Promise.reject(refused),
      ),
    );
    await expect(observer.mutate(switchPress(true))).rejects.toBe(refused);
    expect(sessions).toBe(0);
    expect(queryClient.getQueryData(watchStateKey(MARKET, ACCOUNT))).toEqual(
      stateOf(true, false, RULE),
    );
    expect(queryClient.getQueryState(watchStateKey(MARKET, ACCOUNT))?.isInvalidated).toBe(true);
    expect(
      queryClient.getQueryCache().find({ queryKey: watchlistPagesKey({}) })?.state.isInvalidated,
    ).toBe(true);
  });

  it('writes only into the state of the account the press named (ADR-0091)', async () => {
    const queryClient = getQueryClient();
    queryClient.setQueryData(watchStateKey(MARKET, 'user-1'), stateOf(true, false, RULE));
    queryClient.setQueryData(watchStateKey(MARKET, 'user-2'), stateOf(true, false, RULE));
    const observer = new MutationObserver(
      queryClient,
      updatePriceAlertOptions(
        queryClient,
        () => undefined,
        () => Promise.resolve(stateOf(true, true, RULE)),
      ),
    );
    await observer.mutate(switchPress(true, 'user-1'));
    expect(queryClient.getQueryData(watchStateKey(MARKET, 'user-1'))).toEqual(
      stateOf(true, true, RULE),
    );
    expect(queryClient.getQueryData(watchStateKey(MARKET, 'user-2'))).toEqual(
      stateOf(true, false, RULE),
    );
  });

  it('changes the row of the market only, and costs no render when nothing changes', () => {
    const other = '0f1e2d3c-4b5a-4c6d-8e7f-8a9b0c1d2e3f';
    const held = watchlistPages([[listed(other, false)], [listed(market, false)]]);
    const after = withRowPriceAlert(held, MARKET, true);
    expect(after?.pages[0]).toBe(held.pages[0]);
    expect(after?.pages[1]?.items[0]).toEqual({ ...listed(market, false), priceAlert: true });
    expect(after?.pages[1]?.priceAlertRule).toEqual(RULE);
    expect(withRowPriceAlert(after, MARKET, true)).toBe(after);
    expect(withRowPriceAlert(held, UNSEEN_MARKET, true)).toBe(held);
    expect(withRowPriceAlert(undefined, MARKET, true)).toBeUndefined();
  });

  it('keeps each row’s switch and each page’s rule through the realtime joins', () => {
    // The provider writes `market:tick` and `market:status` into these pages as into the home's
    // (`applyToPages`), and the list's structural sharing joins a late answer (`joinMarketPages`):
    // each spreads the row and the page it rewrites, so nothing of #146 is dropped.
    const held = watchlistPages([[listed(market, true)]]);
    const ticked = applyToPages(held as unknown as MarketPages, (row) =>
      applyTick(row, {
        marketId: market,
        lastPrice: 63,
        volumeCoin: '1300',
        tradeCount: 11,
        traderCount: 5,
        statsRevision: '11',
        ts: '2026-09-08T00:00:00.000Z',
      }),
    ) as unknown as InfiniteData<WatchlistPage> | undefined;
    expect(ticked?.pages[0]?.items[0]).toMatchObject({ lastPrice: 63, priceAlert: true });
    expect(ticked?.pages[0]?.priceAlertRule).toEqual(RULE);
    const closed = applyToPages(held as unknown as MarketPages, (row) =>
      applyStatus(row, {
        type: 'market:status',
        marketId: market,
        status: 'closed',
        resolvedResult: null,
        statusEventId: '3',
        ts: '2026-09-08T00:00:00.000Z',
      }),
    ) as unknown as InfiniteData<WatchlistPage> | undefined;
    expect(closed?.pages[0]?.items[0]).toMatchObject({ status: 'closed', priceAlert: true });
    expect(closed?.pages[0]?.priceAlertRule).toEqual(RULE);
    // A late answer that left before the tick: the newer price stays, the answer's switch and
    // rule are taken (only a REST answer carries them).
    const late = watchlistPages([[{ ...listed(market, false), lastPrice: 50 }]], null);
    const joined = joinMarketPages(
      ticked as unknown as MarketPages,
      late as unknown as MarketPages,
    ) as unknown as InfiniteData<WatchlistPage>;
    expect(joined.pages[0]?.items[0]).toMatchObject({ lastPrice: 63, priceAlert: false });
    expect(joined.pages[0]?.priceAlertRule).toBeNull();
  });
});
