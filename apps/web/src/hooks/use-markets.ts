'use client';

import {
  type QueryClient,
  hashKey,
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { FILLS_RECENT_LIMIT, MARKET_IDS_MAX } from '@buddha/shared';
import { useEffect, useRef } from 'react';
import { type Fill, type Market, type OrderBook, api, isApiError, unwrap } from '@/lib/api';
import { settlementPollInterval } from '@/lib/market-admin';
import {
  type MarketFilters,
  type MarketSearch,
  type ScheduledListFilters,
  homeMarketsKey,
  homeMarketsQuery,
  holdingMarketsKey,
  marketBookKey,
  marketFillsKey,
  marketKey,
  marketSearchKey,
  marketsKey,
  publicListQuery,
  relatedMarketsKey,
  scheduledListQuery,
  scheduledMarketsKey,
  searchListQuery,
} from '@/lib/market-keys';
import {
  type MarketPage,
  type MarketPages,
  chunkIds,
  forgetHoldingReads,
  holdingChunkStaleTime,
  noteHoldingRead,
} from '@/lib/market-live';
import { homeMarketPages, homeMarketSections } from '@/lib/market-ssr';
import { scheduleActiveRefresh } from '@/lib/query-client';
import { cardRefetchOnMount, deliveredFills, readOnFirstMount } from '@/lib/market-depth-live';
import { THEME_RECONCILE_MS, marketThemesKey } from '@/lib/themes';
import {
  type CachedSeries,
  DEFAULT_TICK_RANGE,
  LIVE_REFRESH_MS,
  type TickRange,
  tickRefreshInterval,
  ticksQueryOptions,
} from '@/lib/ticks';
import { useMarketFills as useMarketFillsQuery } from './use-admin-markets';

/**
 * The public market screens' reads (PLAN 11.4-11.5): the home list and its 개장 예정 section, the
 * detail row, its price series, its fills and its book.
 *
 * Not one query key is declared here. `lib/market-keys.ts` owns them all because the server
 * components seed the cache under those keys, and a server component cannot take a key from a
 * hook module — every export of a `'use client'` module is a client reference, which throws when
 * it is called during the server render. `lib/ticks.ts` owns the series query for the same kind
 * of reason: the module that merges a live `market:tick` into a held series must also be the one
 * that asked for it.
 *
 * What is left is the wiring, and the query-option factories are exported APART from the hooks so
 * that wiring can be tested — a component cannot be executed in this app's test runner (the rule
 * stated in use-admin-markets.ts).
 */

/**
 * One filtered page of `GET /markets`, in the `{ items, nextCursor }` shape that
 * `fetchMarketsPageServer` (api.server.ts) also answers — the SSR prefetch and this queryFn have
 * to produce interchangeable pages, because they write the same key.
 *
 * `initialPageParam` is `undefined as string | undefined` rather than a literal, and that is what
 * lets the dehydrated payload hydrate: the first page is the one fetched with NO cursor, so the
 * page params the server dehydrated (`[undefined]`) are the params this query would have used,
 * and the pages are picked up instead of refetched (decision-ssr-hydration §8).
 * `getNextPageParam` maps the wire's `nextCursor: null` onto `undefined` so the page param stays
 * `string | undefined` from the server render to the last 더 보기.
 *
 * The filter object IS the key: it is normalised once, on the server (`filtersFromSearchParams`),
 * and handed to the client as a prop, so no second entry can exist for one URL. `keepPreviousData`
 * keeps the cards that are on screen while the next category or order loads (admin-markets.tsx:
 * 59-77).
 */
export function marketsInfiniteQueryOptions(filters: MarketFilters) {
  return {
    queryKey: marketsKey(filters),
    queryFn: async ({ pageParam }: { pageParam: string | undefined }): Promise<MarketPage> => {
      // The same query the server twin sends (`publicListQuery`), so the two cannot drift.
      const { data, meta } = unwrap(
        await api.GET('/api/v1/markets', {
          params: { query: publicListQuery(filters, pageParam) },
        }),
      );
      return { items: data, nextCursor: meta.nextCursor };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: MarketPage) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  };
}

/** The home list. Rows are `MarketSummary`, which is everything a card draws. */
export function useMarkets(filters: MarketFilters) {
  return useInfiniteQuery(marketsInfiniteQueryOptions(filters));
}

/** A category change must never keep another category's featured cards. */
export function homeMarketsQueryOptions(filters: MarketFilters) {
  return {
    queryKey: homeMarketsKey(filters),
    // Hydration carries one successful read. After later writes, a socket
    // update for a card shared with another grid may have cleared the
    // inactive section's invalidation without refreshing its membership.
    refetchOnMount: (query: { state: { dataUpdateCount: number }; getObserversCount(): number }) =>
      query.state.dataUpdateCount > 1 ? readOnFirstMount(query) : cardRefetchOnMount(query),
    queryFn: async ({ signal }: { signal: AbortSignal }) =>
      homeMarketPages(
        unwrap(
          await api.GET('/api/v1/home-markets', {
            params: { query: homeMarketsQuery(filters) },
            signal,
          }),
        ).data,
      ),
  };
}

// Eligibility changes with time and with markets outside this tab's rooms.
// A fixed visible cadence cannot be postponed by a run of price updates.
export function scheduleHomeMarketsRefresh(client: QueryClient, filters: MarketFilters) {
  const key = homeMarketsKey(filters);
  const grid = marketsKey(filters);
  const featured = () => {
    const data = client.getQueryData<MarketPages>(key);
    return data ? homeMarketSections(data).featured : [];
  };
  let gridOwed = false;
  return scheduleActiveRefresh(client, async (read) => {
    const prior = featured();
    if (!(await read(key))) return;
    // A vacated slot can expose a card hidden as a duplicate. Its old
    // recommendation may still stand (a small list), or be withdrawn.
    // Only then refresh the active grid. Keep its cursor chain off the timer.
    const current = featured();
    if (prior.some((row) => !current.some((lead) => lead.id === row.id))) gridOwed = true;
    if (!gridOwed) return;
    if (client.getQueryState(grid)?.fetchStatus === 'fetching') await read(grid);
    gridOwed = !(await read(grid));
  });
}

export function useHomeMarkets(filters: MarketFilters) {
  const client = useQueryClient();
  const query = useQuery(homeMarketsQueryOptions(filters));
  const { category, sort } = filters;
  useEffect(() => scheduleHomeMarketsRefresh(client, { category, sort }), [client, category, sort]);
  // Keep structuralSharing on MarketPages. A select would run the page
  // join on the projected HomeMarkets shape too.
  return { ...query, data: query.data && homeMarketSections(query.data) };
}

/**
 * The home's 개장 예정 section (ADR-0210): `GET /markets` for the SCHEDULED markets of the open
 * list's category, by 마감 임박, one page per 더 보기 — the home list's page shape under its root
 * (`['markets', 'scheduled', …]`, market-keys.ts), so the same grid, card and socket reducers serve
 * it. The page reads the first page on the server with the same request
 * (`fetchScheduledMarketsPageServer`) and dehydrates it, so the first paint costs no request; the
 * key holds the category alone, so a change of the open list's order reads nothing here.
 * `keepPreviousData` as the open list: the cards stay while the next category loads.
 */
export function scheduledMarketsInfiniteQueryOptions(filters: ScheduledListFilters) {
  return {
    queryKey: scheduledMarketsKey(filters),
    queryFn: async ({ pageParam }: { pageParam: string | undefined }): Promise<MarketPage> => {
      // The same query the server twin sends (`scheduledListQuery`), so the two cannot drift.
      const { data, meta } = unwrap(
        await api.GET('/api/v1/markets', {
          params: { query: scheduledListQuery(filters, pageParam) },
        }),
      );
      return { items: data, nextCursor: meta.nextCursor };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: MarketPage) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  };
}

export function useScheduledMarkets(filters: ScheduledListFilters) {
  return useInfiniteQuery(scheduledMarketsInfiniteQueryOptions(filters));
}

/**
 * The search screen's results (#15, ADR-0066): `GET /markets` with the term, the status (every
 * public one unless one is picked), the category and the order, one page per 더 보기, in the home
 * list's page shape so the same grid, card and socket reducers serve it (`['markets', 'search',
 * …]` sits under the home's root, market-keys.ts).
 *
 * The search page reads the first page on the server too (`fetchMarketSearchPageServer`, the
 * same request through `searchListQuery`, so the two produce interchangeable pages under one key)
 * and seeds it only when it holds a card (`seedsSearchResults`, owner decision 2026-10-16,
 * ADR-0066). Otherwise this reads it in the browser, so the first load's three outcomes are the
 * browser's own to show and to retry: the skeleton, '검색 결과가 없습니다.', and a failure that is
 * never read as no results (N02 §3). No `keepPreviousData`: a new term or filter is a new search,
 * and its own loading state is what says so, where held cards would show the last search's
 * results under the new term.
 */
export function marketSearchInfiniteQueryOptions(search: MarketSearch) {
  return {
    queryKey: marketSearchKey(search),
    queryFn: async ({ pageParam }: { pageParam: string | undefined }): Promise<MarketPage> => {
      const { data, meta } = unwrap(
        await api.GET('/api/v1/markets', {
          params: { query: searchListQuery(search, pageParam) },
        }),
      );
      return { items: data, nextCursor: meta.nextCursor };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: MarketPage) => last.nextCursor ?? undefined,
  };
}

export function useMarketSearch(search: MarketSearch) {
  return useInfiniteQuery(marketSearchInfiniteQueryOptions(search));
}

/**
 * One server-ranked set of at most three suggestions (#445, ADR-0215 D4).
 * Keep the grid's page shape for SSR hydration and socket updates under ['markets'].
 */
export function relatedMarketsInfiniteQueryOptions(marketId: string) {
  const id = marketId.toLowerCase();
  return {
    queryKey: relatedMarketsKey(id),
    queryFn: async (): Promise<MarketPage> => {
      const { data } = unwrap(
        await api.GET('/api/v1/markets/{id}/suggestions', { params: { path: { id } } }),
      );
      return { items: data.items, nextCursor: null };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: () => undefined,
  };
}

export function useRelatedMarkets(marketId: string) {
  const queryClient = useQueryClient();
  useEffect(() => scheduleSuggestionRefresh(queryClient, marketId), [queryClient, marketId]);
  return useInfiniteQuery(relatedMarketsInfiniteQueryOptions(marketId));
}

// Neither an omitted peer opening nor an admin changing the representative theme
// delivers a socket event here. Read both sides of the recommendation together,
// including on closed markets. Periodically reconcile secondary memberships too.
export function scheduleSuggestionRefresh(queryClient: QueryClient, marketId: string) {
  const key = marketKey(marketId);
  const links = marketThemesKey(marketId);
  const representative = () =>
    hashKey([queryClient.getQueryData<Market>(key)?.representativeTheme]);
  let linked = representative();
  let due = Date.now() + THEME_RECONCILE_MS;
  return scheduleActiveRefresh(queryClient, async (read) => {
    await Promise.all([read(key), read(relatedMarketsKey(marketId))]);
    const current = representative();
    if (current === linked && Date.now() < due) return;
    // Joining a request sent before reassignment cannot verify the new links.
    if (queryClient.getQueryState(links)?.fetchStatus === 'fetching') await read(links);
    if (await read(links)) {
      linked = current;
      due = Date.now() + THEME_RECONCILE_MS;
    }
  });
}

/**
 * One market (`GET /markets/:idOrSlug`), keyed AND requested by the canonical lower-cased uuid —
 * never by the slug the URL carried (A-M3-29). The server component resolves the slug to the row
 * and passes `market.id`, so the entry this screen reads is the entry a `market:tick` (which
 * names its market by uuid) and the ticks/fills routes all write.
 *
 * The path parameter is lower-cased along with the key: a uuid is accepted in either case and the
 * API answers with the row's own lower-case id, so sending it as typed would leave the request
 * and the cache entry naming the same market by two different strings.
 */
export function marketQueryOptions(marketId: string) {
  const id = marketId.toLowerCase();
  return {
    queryKey: marketKey(id),
    queryFn: async (): Promise<Market> =>
      unwrap(await api.GET('/api/v1/markets/{idOrSlug}', { params: { path: { idOrSlug: id } } }))
        .data,
    // A failed payout writes its step after SETTLING without a new status event. Read it while
    // visible, every five seconds until completion, so the public delay flag cannot stay stale.
    refetchInterval: (query: { state: { data: Market | undefined } }) =>
      settlementPollInterval(query.state.data),
  };
}

export function useMarket(marketId: string) {
  return useQuery(marketQueryOptions(marketId));
}

/**
 * The held market ids as MY reads them (#300, ADR-0147): lower-cased, distinct, sorted, in
 * chunks of `MARKET_IDS_MAX` — one `holdingMarketsKey` entry, and one request, per chunk. Sorted
 * so the order the groups are drawn in (the latest change first) never makes a new entry.
 */
export function holdingMarketChunks(marketIds: readonly string[]): string[][] {
  const ids = [...new Set(marketIds.map((id) => id.toLowerCase()))].sort();
  return chunkIds(ids, MARKET_IDS_MAX);
}

/**
 * MY's holdings' market rows (`useHoldings`, #300, ADR-0147): `GET /markets?ids=` for one chunk
 * (`holdingMarketChunks`), kept as the one page of a card list (`MarketPages`, nextCursor null)
 * under `holdingMarketsKey` — up to 50 held markets in one request, where #67 read one
 * `GET /markets/:idOrSlug` each (ADR-0142 결정 2-22's options, now on the chunk):
 *
 * - The rows are `MarketSummary`, never the detail's `Market`: a holding reads price, time, trade
 *   count, status, status key and the two display flags, all of which the summary carries, and
 *   the detail's entry (`['market', id]`, seeded by its server render) is no longer MY's.
 * - No poll. MY draws no payout-delay record; settlement reaches the holder as `user:position`.
 * - A focus re-read only where it can change what is shown (`holdingMarketsRefetchOnFocus`).
 * - `market:status`, the first-read race and a bought-back market re-read it through the
 *   provider (`holdingMarketsHolding`); a reconnect through `MARKETS_KEY`'s resnapshot.
 */
export function holdingMarketsQueryOptions(
  marketIds: readonly string[],
  seed?: () => MarketPages | undefined,
) {
  return {
    queryKey: holdingMarketsKey(marketIds),
    queryFn: async ({
      queryKey,
      signal,
    }: {
      queryKey: readonly unknown[];
      signal?: AbortSignal;
    }): Promise<MarketPages> => {
      const hash = hashKey(queryKey);
      try {
        const { data } = unwrap(
          await api.GET('/api/v1/markets', { params: { query: { ids: [...marketIds] } }, signal }),
        );
        // Only an answer the cache takes stands as the chunk's read: a cancelled one (a restart,
        // a resnapshot) would mark it fresh after a newer reason to read it (codex review).
        if (signal?.aborted !== true) noteHoldingRead(hash, Date.now());
        return { pages: [{ items: data, nextCursor: null }], pageParams: [undefined] };
      } catch (error) {
        // A failed read is a reason to read again, which a neighbour's tick must not clear; a
        // cancelled one is not this chunk's answer either way.
        if (signal?.aborted !== true) forgetHoldingReads(hash);
        throw error;
      }
    },
    // Fresh by the chunk's own last answer, never by `dataUpdatedAt`, which every card write of a
    // neighbour restamps (`holdingReads`, market-live.ts).
    staleTime: holdingChunkStaleTime,
    // A new set of held markets is a new key and a new observer: it starts from the rows the
    // cached chunks hold (`seedHoldingChunk`), so a holding whose market was already read keeps
    // its live price and flags until the answer. Not a read: the chunk's own read is still owed.
    ...(seed === undefined ? {} : { initialData: seed }),
    refetchInterval: false as const,
    refetchOnWindowFocus: holdingMarketsRefetchOnFocus,
  };
}

/**
 * Whether a chunk of held markets is read again when the window regains focus (ADR-0142 결정
 * 2-22, per chunk since #300): when it has no rows or its read failed, and when any of its markets
 * is 거래 마감 or 잠정 결과 — the two statuses whose label moves with time alone ('판정 지연'
 * `readsJudgementDelayed`, '이의 검토 중' `readsDisputeUnderReview`). Any other row's price, time,
 * trade count and status key come with the `GET /me/positions` that focus re-reads anyway, and
 * `markToLiveMarket` takes the later of the two. One request for the chunk however many of its
 * markets are closed. Still subject to `staleTime` — the chunk's own (`holdingChunkStaleTime`).
 */
export function holdingMarketsRefetchOnFocus(query: {
  state: { data: MarketPages | undefined; status: string; fetchFailureCount: number };
}): boolean {
  const { data, status, fetchFailureCount } = query.state;
  // A failure a neighbour's tick has since written over (`status` back to success) still counts:
  // a manual write keeps `fetchFailureCount`, which only a read's own start resets.
  if (data === undefined || status === 'error' || fetchFailureCount > 0) return true;
  return data.pages.some((page) =>
    page.items.some((market) => market.status === 'closed' || market.status === 'provisional'),
  );
}

/**
 * The detail's 5-minute re-read of an open market's row (ADR-0139 결정 2-3): `lastPrice24hAgo`
 * moves with time and no event carries it. A fixed timer, NOT a `refetchInterval`: query-core
 * re-arms an observer's interval on every write to its query (`onQueryUpdate` →
 * `#updateTimers`), so a `market:tick` landing more often than every five minutes pushed the
 * read back forever and the badge kept its first baseline (#64 review).
 *
 * Only the ACTIVE entry is asked — the detail's own observer — and a hidden tab reads nothing,
 * as `refetchIntervalInBackground: false` did. A read already in flight is joined, not
 * cancelled. Answers the cleanup.
 */
export function scheduleMarketBaselineRefresh(
  queryClient: QueryClient,
  marketId: string,
): () => void {
  return scheduleActiveRefresh(
    queryClient,
    async (read) => {
      // The visible suggestions already refresh this same row every 30 seconds.
      const suggestions = queryClient
        .getQueryCache()
        .find({ queryKey: relatedMarketsKey(marketId) });
      if (!suggestions?.isActive()) await read(marketKey(marketId));
    },
    LIVE_REFRESH_MS,
  );
}

/** `scheduleMarketBaselineRefresh` while `open` (거래 중): keyed on the flag, not the row. */
export function useMarketBaselineRefresh(marketId: string, open: boolean): void {
  const queryClient = useQueryClient();
  useEffect(
    () => (open ? scheduleMarketBaselineRefresh(queryClient, marketId) : undefined),
    [queryClient, marketId, open],
  );
}

/**
 * The probability chart's series (a `PriceSeries`, not a bare point array — the window and the
 * stride the server chose are what a live tick is merged against). Thin on purpose: `ticks.ts`
 * owns the key, the window and the resolution, and the detail page seeds the default range under
 * that same key, so the first paint draws without a request.
 */
export function useMarketTicks(
  marketId: string,
  range: TickRange = DEFAULT_TICK_RANGE,
  currentTradeCount?: number,
) {
  const client = useQueryClient();
  const current = useRef(currentTradeCount);
  useEffect(() => {
    current.current = currentTradeCount;
  }, [currentTradeCount]);
  useEffect(
    () => scheduleTickRefresh(client, marketId, range, () => current.current),
    [client, marketId, range],
  );
  return useQuery(ticksQueryOptions(marketId, range));
}

// A setQueryData from a live fill resets TanStack's interval. Keep the
// recovery clock independent of both event writes and component renders.
export function scheduleTickRefresh(
  client: QueryClient,
  marketId: string,
  range: TickRange,
  currentCount: () => number | undefined,
) {
  const key = ticksQueryOptions(marketId, range).queryKey;
  const step = 3_000;
  let elapsed = 0;
  return scheduleActiveRefresh(
    client,
    async (read) => {
      const state = client.getQueryState<CachedSeries>(key);
      if (!state?.data) return;
      const interval = tickRefreshInterval(state.data, range, currentCount());
      if (!interval) return;
      elapsed += step;
      if (elapsed >= interval) {
        elapsed = 0;
        await read(key);
      }
    },
    step,
  );
}

/**
 * Newest 20 fills, anonymous (`GET /markets/:id/fills`). No cursor and no `meta`, so there is no
 * 더 보기 — the route answers one page by design.
 *
 * It delegates to the declaration the admin detail already uses rather than repeating it: the key
 * is SHARED between the two screens, and two declarations of one key mean two query functions, of
 * which whichever observer mounts last owns the fetch (the reason `useLinkedAccounts` lives in
 * use-me.ts). `enabled` defaults to true because a market that reached a public route is public
 * — a draft or one in review is NOT_FOUND there (ADR-0093 decision 1, item 12) — while the admin
 * caller still gates its own (`isPublicMarketStatus`).
 */
export function usePublicMarketFills(marketId: string, enabled = true) {
  const queryClient = useQueryClient();
  const fills = useMarketFillsQuery(marketId, enabled);
  useEffect(
    () => (enabled ? scheduleRecentFillsCheck(queryClient, marketId) : undefined),
    [queryClient, marketId, enabled],
  );
  return fills;
}

/**
 * The shorter name the market components may import; both resolve to the one declaration above,
 * and it is spelled like the admin hook because it is the admin hook.
 */
export { usePublicMarketFills as useMarketFills };

/**
 * A gap can leave a hole even when later fills have pushed the list back to
 * twenty. Compare the market's cumulative count to distinct deliveries on a
 * fixed cadence. Live writes reset TanStack's observer interval. A healthy
 * stream and a quiet market both cost zero extra requests.
 */
export function scheduleRecentFillsCheck(client: QueryClient, marketId: string) {
  const key = marketFillsKey(marketId);
  const market = () => client.getQueryData<Market>(marketKey(marketId));
  const fills = () => client.getQueryCache().find<Fill[]>({ queryKey: key, exact: true });
  let count = market()?.tradeCount;
  const initial = fills();
  let delivered = initial ? deliveredFills(initial) : 0;
  return scheduleActiveRefresh(client, async (read) => {
    const query = fills();
    const rows = query?.state.data;
    const row = market();
    if (!query?.isActive() || query.state.fetchStatus !== 'idle') return;
    const total = deliveredFills(query);
    if (!rows) {
      // An individual trade cannot seed a complete page. Retry transient
      // initial failures on this bounded visible cadence, never per trade.
      const { status, error } = query.state;
      if (status !== 'error' || (isApiError(error) && error.status < 500 && error.status !== 429))
        return;
      if (await read(key)) {
        count = row?.tradeCount;
        delivered = total;
      }
      return;
    }
    if (!row) return;
    const short = rows.length < Math.min(row.tradeCount, FILLS_RECENT_LIMIT);
    const behind =
      row.lastFillAt && rows[0] && Date.parse(rows[0].createdAt) < Date.parse(row.lastFillAt);
    const gap = count !== undefined && row.tradeCount - count > total - delivered;
    if ((short || behind || gap) && !(await read(key))) return;
    count = row.tradeCount;
    delivered = total;
  });
}

/**
 * One public book (#179) shared by the detail and order panel. Re-read after
 * leaving the room, even inside staleTime. Complete socket snapshots (#431)
 * update it directly between reads. Status and resync still use REST.
 */
export function orderBookQueryOptions(marketId: string) {
  const id = marketId.toLowerCase();
  return {
    queryKey: marketBookKey(id),
    queryFn: async ({ signal }: { signal: AbortSignal }): Promise<OrderBook> =>
      unwrap(await api.GET('/api/v1/markets/{id}/book', { params: { path: { id } }, signal })).data,
    refetchOnMount: readOnFirstMount,
  };
}

export function useOrderBook(marketId: string) {
  return useQuery(orderBookQueryOptions(marketId));
}

/**
 * Active categories in display order (`GET /categories`) for the header's category row, the
 * home headline and the sub-category sidebar. Public, and
 * re-exported for the same reason the fills are delegated: `CATEGORIES_QUERY_KEY` is one key, so
 * it deserves one query function.
 */
export { useCategories } from './use-admin-markets';
