import {
  InfiniteQueryObserver,
  QueryClient,
  QueryObserver,
  focusManager,
} from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type AdminMarket, type AdminTheme, type AdminThemeMarket, api } from '@/lib/api';
import { marketKey, relatedMarketsKey, watchlistPagesKey } from '@/lib/market-keys';
import { TrailingGate } from '@/lib/market-live';
import {
  HOME_THEMES_KEY,
  THEME_LIST_KEY,
  marketThemesKey,
  refreshThemeCountsOnStatus,
  refreshThemeResultsOnStatus,
  themeKey,
  themeMarketsKey,
  themeResultsKey,
} from '@/lib/themes';
import { adminMarketKey, applyMarket } from './use-admin-markets';
import { invalidateAfterSeedOpening } from './use-admin-seed-opening';
import {
  ADMIN_FEATURED_THEMES_KEY,
  ADMIN_THEMES_KEY,
  adminThemeKey,
  adminThemeMarketsKey,
  applyAdminTheme,
  applyAdminThemeMarkets,
  applyAdminFeaturedThemes,
} from './use-admin-themes';
import {
  homeThemesQueryOptions,
  marketThemesQueryOptions,
  scheduleHomeThemesRefresh,
  scheduleThemeRefresh,
  themeListInfiniteQueryOptions,
  themeMarketsInfiniteQueryOptions,
  themeQueryOptions,
  themeResultsInfiniteQueryOptions,
} from './use-themes';

/**
 * 주제 (#81, ADR-0088): the public option factories — keys, requests, page params — and what an
 * admin write marks, through a real QueryClient. Nothing renders (vitest runs with no DOM here).
 */

const ID = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
const MARKET_ID = '9c858901-8a57-4791-81fe-4c455b099bc9';
/** Another theme the market is in (#409): its admin rows name the market's representative. */
const OTHER_THEME_ID = '7b1e4c52-2d3a-4f6e-9b8c-0a1d2e3f4a5b';

const ok = (data: unknown) => ({
  data: { data, meta: { nextCursor: null } },
  response: new Response(null, { status: 200 }),
});

type Call = [string, { params: { path?: unknown; query?: unknown }; signal?: AbortSignal }?];

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the public theme reads', () => {
  it('recovers a reapproved first public market and featured theme without a socket room', async () => {
    vi.useFakeTimers();
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false } },
    });
    const row = { id: ID, publicMarketCount: 1 };
    const card = { id: MARKET_ID };
    const readHome = vi.fn(() => [row]);
    const readTheme = vi.fn(() => row);
    const readGrid = vi.fn(() => ({
      pages: [{ items: [card], nextCursor: null }],
      pageParams: [undefined],
    }));
    const stopHome = new QueryObserver(client, {
      queryKey: HOME_THEMES_KEY,
      initialData: [],
      queryFn: readHome,
    }).subscribe(() => undefined);
    const stopTheme = new QueryObserver(client, {
      queryKey: themeKey(ID),
      initialData: { ...row, publicMarketCount: 0 },
      queryFn: readTheme,
    }).subscribe(() => undefined);
    const stopGrid = new QueryObserver(client, {
      queryKey: themeMarketsKey(ID),
      initialData: { pages: [{ items: [], nextCursor: null }], pageParams: [undefined] },
      queryFn: readGrid,
    }).subscribe(() => undefined);
    const stopHomeTimer = scheduleHomeThemesRefresh(client);
    const stopTimer = scheduleThemeRefresh(client, ID.toUpperCase());
    try {
      focusManager.setFocused(false);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(readHome).not.toHaveBeenCalled();
      expect(readTheme).not.toHaveBeenCalled();
      expect(readGrid).not.toHaveBeenCalled();
      focusManager.setFocused(true);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(client.getQueryData(HOME_THEMES_KEY)).toEqual([row]);
      expect(client.getQueryData(themeKey(ID))).toEqual(row);
      expect(client.getQueryData(themeMarketsKey(ID))).toMatchObject({
        pages: [{ items: [card] }],
      });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(readTheme).toHaveBeenCalledTimes(2);
      expect(readHome).toHaveBeenCalledTimes(2);
      expect(readGrid).toHaveBeenCalledOnce();
      stopHomeTimer();
      stopTimer();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(readTheme).toHaveBeenCalledTimes(2);
      expect(readHome).toHaveBeenCalledTimes(2);
    } finally {
      stopHomeTimer();
      stopTimer();
      stopGrid();
      stopTheme();
      stopHome();
      client.clear();
      focusManager.setFocused(undefined);
      vi.useRealTimers();
    }
  });

  it('distinguishes a failed first read from an empty grid when the detail is unchanged', async () => {
    vi.useFakeTimers();
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false } },
    });
    const row = { publicMarketCount: 0 };
    const readGrid = vi
      .fn(() => Promise.resolve({ pages: [{ items: [], nextCursor: null }] }))
      .mockRejectedValueOnce(new Error('offline'));
    const stops = [
      new QueryObserver(client, {
        queryKey: themeKey(ID),
        initialData: row,
        queryFn: () => row,
      }).subscribe(() => undefined),
      new QueryObserver(client, { queryKey: themeMarketsKey(ID), queryFn: readGrid }).subscribe(
        () => undefined,
      ),
      scheduleThemeRefresh(client, ID),
    ];
    try {
      await vi.advanceTimersByTimeAsync(30_000);
      expect(readGrid).toHaveBeenCalledTimes(2);
      expect(client.getQueryState(themeMarketsKey(ID))?.status).toBe('success');
      await vi.advanceTimersByTimeAsync(30_000);
      expect(readGrid).toHaveBeenCalledTimes(2);
    } finally {
      for (const stop of stops) stop();
      client.clear();
      vi.useRealTimers();
    }
  });

  it('retries a missing zero-count grid while a slow results replay is still pending', async () => {
    vi.useFakeTimers();
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false } },
    });
    const pending = Promise.withResolvers<never[]>();
    const readDetail = vi.fn(() => ({ publicMarketCount: 0, name: '바뀐 이름' }));
    const readGrid = vi
      .fn(() => Promise.resolve({ pages: [{ items: [], nextCursor: null }] }))
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline again'));
    const results = vi.fn(() => pending.promise);
    const stops = [
      new QueryObserver(client, {
        queryKey: themeKey(ID),
        initialData: { publicMarketCount: 0, name: '이전 이름' },
        queryFn: readDetail,
      }).subscribe(() => undefined),
      new QueryObserver(client, { queryKey: themeMarketsKey(ID), queryFn: readGrid }).subscribe(
        () => undefined,
      ),
      new QueryObserver(client, {
        queryKey: themeResultsKey(ID),
        initialData: [],
        queryFn: results,
      }).subscribe(() => undefined),
      scheduleThemeRefresh(client, ID),
    ];
    try {
      await vi.advanceTimersByTimeAsync(90_000);
      expect(readDetail).toHaveBeenCalledTimes(3);
      expect(results).toHaveBeenCalledOnce();
      expect(readGrid).toHaveBeenCalledTimes(3);
      expect(client.getQueryState(themeMarketsKey(ID))?.status).toBe('success');
    } finally {
      pending.resolve([]);
      for (const stop of stops) stop();
      client.clear();
      vi.useRealTimers();
    }
  });

  it('replays a partially loaded grid promptly on count changes, retrying failures', async () => {
    vi.useFakeTimers();
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false } },
    });
    let total = 46;
    const initialData = {
      pages: [
        { items: [{ id: MARKET_ID }], nextCursor: 'page-2' },
        { items: [{ id: OTHER_THEME_ID }], nextCursor: 'page-3' },
      ],
      pageParams: [undefined, 'page-2'],
    };
    const readGrid = vi
      .fn(() => Promise.resolve(initialData))
      .mockRejectedValueOnce(new Error('offline'));
    const stopTheme = new QueryObserver(client, {
      queryKey: themeKey(ID),
      initialData: { publicMarketCount: total },
      queryFn: () => ({ publicMarketCount: total }),
    }).subscribe(() => undefined);
    const stopGrid = new QueryObserver(client, {
      queryKey: themeMarketsKey(ID),
      initialData,
      queryFn: readGrid,
    }).subscribe(() => undefined);
    const stop = scheduleThemeRefresh(client, ID);
    try {
      await vi.advanceTimersByTimeAsync(60_000);
      expect(readGrid).not.toHaveBeenCalled();
      total++;
      await vi.advanceTimersByTimeAsync(30_000);
      expect(client.getQueryState(themeMarketsKey(ID))?.status).toBe('error');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(client.getQueryState(themeMarketsKey(ID))?.status).toBe('success');
      expect(readGrid).toHaveBeenCalledTimes(2);
    } finally {
      stop();
      stopTheme();
      stopGrid();
      client.clear();
      vi.useRealTimers();
    }
  });

  it.each([null, 'page-2'])(
    'refreshes results and cards after an equal-count swap with cursor %s',
    async (nextCursor) => {
      vi.useFakeTimers();
      const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
      let row = { publicMarketCount: nextCursor === null ? 1 : 2, name: '주제' };
      const card = () => ({ id: OTHER_THEME_ID, representativeTheme: { name: row.name } });
      const readGrid = vi.fn(() => ({
        pages: [{ items: [card()], nextCursor }],
        pageParams: [undefined],
      }));
      const stopTheme = new QueryObserver(client, {
        queryKey: themeKey(ID),
        initialData: row,
        queryFn: () => ({ ...row }),
      }).subscribe(() => undefined);
      const stopGrid = new QueryObserver(client, {
        queryKey: themeMarketsKey(ID),
        initialData: {
          pages: [{ items: [{ ...card(), id: MARKET_ID }], nextCursor }],
          pageParams: [undefined],
        },
        queryFn: readGrid,
      }).subscribe(() => undefined);
      const stopResults = new QueryObserver(client, {
        queryKey: themeResultsKey(ID),
        initialData: [{ id: MARKET_ID }],
        queryFn: (): { id: string }[] => [],
      }).subscribe(() => undefined);
      const stop = scheduleThemeRefresh(client, ID);
      try {
        await vi.advanceTimersByTimeAsync(120_000);
        expect(readGrid).toHaveBeenCalledOnce();
        expect(client.getQueryData(themeMarketsKey(ID))).toMatchObject({
          pages: [{ items: [card()] }],
        });
        expect(client.getQueryData(themeResultsKey(ID))).toEqual([]);
        row = { ...row, name: '새 이름' };
        await vi.advanceTimersByTimeAsync(30_000);
        expect(client.getQueryData(themeMarketsKey(ID))).toMatchObject({
          pages: [{ items: [card()] }],
        });
      } finally {
        stop();
        stopResults();
        stopGrid();
        stopTheme();
        client.clear();
        vi.useRealTimers();
      }
    },
  );

  it('retries the first page when 더 보기 wins the race with a count-triggered replay', async () => {
    vi.useFakeTimers();
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    const stopTheme = new QueryObserver(client, {
      queryKey: themeKey(ID),
      initialData: { publicMarketCount: 3 },
      queryFn: () => ({ publicMarketCount: 4 }),
    }).subscribe(() => undefined);
    let slow = true;
    const grid = new InfiniteQueryObserver(client, {
      queryKey: themeMarketsKey(ID),
      initialData: {
        pages: [{ items: ['old'], nextCursor: 'second' }],
        pageParams: [undefined],
      },
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (last) => last.nextCursor,
      queryFn: async ({ pageParam }) => {
        if (pageParam === 'second') return { items: ['next'], nextCursor: 'third' };
        if (slow) {
          slow = false;
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
        return { items: ['new'], nextCursor: 'second' };
      },
    });
    const stopGrid = grid.subscribe(() => undefined);
    const stop = scheduleThemeRefresh(client, ID);
    try {
      await vi.advanceTimersByTimeAsync(30_000);
      expect(grid.getCurrentResult().isRefetching).toBe(true);
      await grid.fetchNextPage();
      expect(grid.getCurrentResult().data?.pages.map((page) => page.items)).toEqual([
        ['old'],
        ['next'],
      ]);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(grid.getCurrentResult().data?.pages.map((page) => page.items)).toEqual([
        ['new'],
        ['next'],
      ]);
    } finally {
      stop();
      stopGrid();
      stopTheme();
      client.clear();
      vi.useRealTimers();
    }
  });

  it('keys each read on the lower-cased id and pages by the wire’s cursor', () => {
    expect(themeQueryOptions(ID.toUpperCase()).queryKey).toEqual(themeKey(ID));
    expect(themeMarketsInfiniteQueryOptions(ID.toUpperCase()).queryKey).toEqual(
      themeMarketsKey(ID),
    );
    expect(themeResultsInfiniteQueryOptions(ID.toUpperCase()).queryKey).toEqual(
      themeResultsKey(ID),
    );
    expect(marketThemesQueryOptions(MARKET_ID.toUpperCase()).queryKey).toEqual(
      marketThemesKey(MARKET_ID),
    );
    expect(themeListInfiniteQueryOptions().queryKey).toEqual(THEME_LIST_KEY);
    expect(homeThemesQueryOptions().queryKey).toEqual(HOME_THEMES_KEY);
    for (const options of [
      themeListInfiniteQueryOptions(),
      themeMarketsInfiniteQueryOptions(ID),
      themeResultsInfiniteQueryOptions(ID),
    ]) {
      expect(options.initialPageParam).toBeUndefined();
      expect(options.getNextPageParam({ items: [], nextCursor: 'c' })).toBe('c');
      expect(options.getNextPageParam({ items: [], nextCursor: null })).toBeUndefined();
    }
  });

  it('sends each route with its path and the page’s cursor', async () => {
    // `as never`: one answer for six routes, whose response types the client keeps apart.
    const spy = vi.spyOn(api, 'GET').mockResolvedValue(ok([]) as never);
    await themeListInfiniteQueryOptions().queryFn({ pageParam: 'c1' });
    await homeThemesQueryOptions().queryFn();
    await themeQueryOptions(ID.toUpperCase()).queryFn();
    const { signal } = new AbortController();
    await themeMarketsInfiniteQueryOptions(ID).queryFn({ pageParam: undefined, signal });
    await themeResultsInfiniteQueryOptions(ID).queryFn({ pageParam: 'c2', signal });
    await marketThemesQueryOptions(MARKET_ID).queryFn();
    const calls = spy.mock.calls as unknown as Call[];
    expect(calls[3]?.[1]?.signal).toBe(signal);
    expect(calls[4]?.[1]?.signal).toBe(signal);
    expect(calls.map(([route, init]) => ({ route, ...init?.params }))).toEqual([
      { route: '/api/v1/themes', query: { cursor: 'c1' } },
      { route: '/api/v1/featured-themes' },
      { route: '/api/v1/themes/{idOrSlug}', path: { idOrSlug: ID } },
      { route: '/api/v1/themes/{id}/markets', path: { id: ID }, query: {} },
      { route: '/api/v1/themes/{id}/results', path: { id: ID }, query: { cursor: 'c2' } },
      { route: '/api/v1/markets/{id}/themes', path: { id: MARKET_ID } },
    ]);
  });
});

const theme: AdminTheme = {
  id: ID,
  slug: '2026-election',
  name: '선거 주간',
  startDate: '2026-10-20',
  endDate: '2026-11-03',
  status: 'upcoming',
  publishedAt: '2026-10-19T00:00:00.000Z',
  firstPublishedAt: '2026-10-19T00:00:00.000Z',
  createdAt: '2026-10-19T00:00:00.000Z',
  updatedAt: '2026-10-19T00:00:00.000Z',
  intro: '소개',
  createdBy: { id: 'admin-1', nickname: '운영자' },
  notices: [],
  featuredPosition: null,
};

/** A client holding one entry of each theme read, none mounted. */
function heldClient() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  for (const key of [
    THEME_LIST_KEY,
    HOME_THEMES_KEY,
    themeKey(ID),
    themeResultsKey(ID),
    marketThemesKey(MARKET_ID),
    themeMarketsKey(ID),
    marketKey(MARKET_ID),
    adminMarketKey(MARKET_ID),
    relatedMarketsKey(MARKET_ID),
    watchlistPagesKey({}),
    ADMIN_THEMES_KEY,
    adminThemeMarketsKey(ID),
    ADMIN_FEATURED_THEMES_KEY,
  ]) {
    queryClient.setQueryData(key, { held: true });
  }
  const invalidated = (key: readonly unknown[]) =>
    queryClient.getQueryState(key)?.isInvalidated === true;
  return { queryClient, invalidated };
}

describe('what an admin theme write marks', () => {
  it('refreshes the home after a reorder without writing admin-only rows into the public cache', async () => {
    const { queryClient, invalidated } = heldClient();
    await applyAdminFeaturedThemes(queryClient, []);
    expect(invalidated(HOME_THEMES_KEY)).toBe(true);
    expect(queryClient.getQueryData(HOME_THEMES_KEY)).toEqual({ held: true });
    expect(invalidated(THEME_LIST_KEY)).toBe(false);
  });

  it('marks every public theme read, card and breadcrumb after renaming or unpublishing', async () => {
    const { queryClient, invalidated } = heldClient();
    queryClient.setQueryData(adminThemeMarketsKey(OTHER_THEME_ID), { held: true });
    await applyAdminTheme(queryClient, theme);
    expect(queryClient.getQueryData(adminThemeKey(ID))).toEqual(theme);
    for (const key of [
      ADMIN_THEMES_KEY,
      THEME_LIST_KEY,
      HOME_THEMES_KEY,
      themeKey(ID),
      themeResultsKey(ID),
      marketThemesKey(MARKET_ID),
    ]) {
      expect(invalidated(key), JSON.stringify(key)).toBe(true);
    }
    for (const key of [
      themeMarketsKey(ID),
      marketKey(MARKET_ID),
      adminMarketKey(MARKET_ID),
      relatedMarketsKey(MARKET_ID),
      watchlistPagesKey({}),
    ]) {
      expect(invalidated(key), JSON.stringify(key)).toBe(true);
    }
    // The admin's market rows name each market's representative theme (#409): a rename moves
    // them, in this theme's list and in the market's other themes'.
    expect(invalidated(adminThemeMarketsKey(ID))).toBe(true);
    expect(invalidated(adminThemeMarketsKey(OTHER_THEME_ID))).toBe(true);
    // Marked, never written: the public entries keep what they held until they ask again.
    expect(queryClient.getQueryData(themeKey(ID))).toEqual({ held: true });
  });

  it('refreshes cards, suggestions, links and public counts after membership or representative changes', async () => {
    const { queryClient, invalidated } = heldClient();
    const fresh: AdminThemeMarket[] = [];
    await applyAdminThemeMarkets(queryClient, ID, fresh);
    expect(queryClient.getQueryData(adminThemeMarketsKey(ID))).toBe(fresh);
    for (const key of [
      themeMarketsKey(ID),
      themeResultsKey(ID),
      marketThemesKey(MARKET_ID),
      themeKey(ID),
      HOME_THEMES_KEY,
      marketKey(MARKET_ID),
      adminMarketKey(MARKET_ID),
      relatedMarketsKey(MARKET_ID),
      watchlistPagesKey({}),
    ]) {
      expect(invalidated(key), JSON.stringify(key)).toBe(true);
    }
  });

  it('refreshes theme counts, cards and home eligibility after bulk opening', async () => {
    const { queryClient, invalidated } = heldClient();
    await invalidateAfterSeedOpening(queryClient);
    for (const key of [HOME_THEMES_KEY, themeKey(ID), themeMarketsKey(ID)]) {
      expect(invalidated(key)).toBe(true);
    }
  });

  it('marks every theme’s cards and results when an admin moves a market', async () => {
    // A market's status decides whether it is a result, and its title is on its card: which
    // themes hold it is the server's to say, so every one is marked.
    const { queryClient, invalidated } = heldClient();
    await applyMarket(queryClient, MARKET_ID, {
      id: MARKET_ID,
    } as unknown as AdminMarket);
    for (const key of [themeMarketsKey(ID), themeResultsKey(ID), adminThemeMarketsKey(ID)]) {
      expect(invalidated(key), JSON.stringify(key)).toBe(true);
    }
    // 추천 주제 순서 (#409): whether the public read shows a theme hangs on its public markets,
    // which a market's status decides — a draft approved, or a market reverted to one.
    expect(invalidated(ADMIN_FEATURED_THEMES_KEY)).toBe(true);
    expect(invalidated(HOME_THEMES_KEY)).toBe(true);
    expect(invalidated(themeKey(ID))).toBe(true);
    expect(invalidated(THEME_LIST_KEY)).toBe(false);
  });
});

describe('what a market status event marks (realtime-provider.tsx)', () => {
  const OTHER_ID = '5d2f2a38-91f3-4c3e-8a7e-1f1c0d6f0a11';

  it.each(['draft', 'review', 'scheduled', 'open'] as const)(
    'coalesces count, card and home reads when many markets become %s',
    async (status) => {
      vi.useFakeTimers();
      const { queryClient, invalidated } = heldClient();
      const gate = new TrailingGate(1000);
      const calls = vi.spyOn(queryClient, 'invalidateQueries');
      try {
        refreshThemeCountsOnStatus(queryClient, 'closed', gate);
        await vi.advanceTimersByTimeAsync(1000);
        expect(calls).not.toHaveBeenCalled();
        for (let i = 0; i < 25; i++) refreshThemeCountsOnStatus(queryClient, status, gate);
        await vi.advanceTimersByTimeAsync(1000);
        expect(calls).toHaveBeenCalledTimes(3);
        for (const key of [HOME_THEMES_KEY, themeKey(ID), themeMarketsKey(ID)]) {
          expect(invalidated(key)).toBe(true);
        }
      } finally {
        gate.cancel();
        queryClient.clear();
        vi.useRealTimers();
      }
    },
  );

  it('marks every theme’s results when a market’s result is confirmed, paid or settled', async () => {
    // THEME_RESULT_STATUSES (ADR-0093 decision 3, the #174 row): 결과 확정·지급 중·지급 완료.
    for (const status of ['resolved', 'settling', 'settled'] as const) {
      const { queryClient, invalidated } = heldClient();
      queryClient.setQueryData(themeResultsKey(OTHER_ID), { held: true });
      await refreshThemeResultsOnStatus(queryClient, status);
      // Which themes hold the market is the server's to say.
      for (const key of [themeResultsKey(ID), themeResultsKey(OTHER_ID)]) {
        expect(invalidated(key), `${status} ${JSON.stringify(key)}`).toBe(true);
      }
      // Nothing else of a theme: the cards move with the event itself.
      for (const key of [THEME_LIST_KEY, themeKey(ID), themeMarketsKey(ID)]) {
        expect(invalidated(key), `${status} ${JSON.stringify(key)}`).toBe(false);
      }
    }
  });

  it('marks nothing for a status before a confirmed result, nor for a cancelled market', () => {
    // A provisional result may still be corrected (not in the list), and a cancelled market has
    // no result at all.
    for (const status of [
      'draft',
      'scheduled',
      'open',
      'paused',
      'closed',
      'provisional',
      'cancelled',
    ] as const) {
      const { queryClient, invalidated } = heldClient();
      expect(refreshThemeResultsOnStatus(queryClient, status)).toBeUndefined();
      expect(invalidated(themeResultsKey(ID)), status).toBe(false);
    }
  });
});
