import { marketListQuerySchema, marketSortSchema, watchlistSortSchema } from '@buddha/shared';
import { type QueryClient } from '@tanstack/react-query';
import { type HomeMarkets, type Market, type PriceSeries } from './api';
import {
  DEFAULT_MARKET_FILTERS,
  DEFAULT_WATCHLIST_VIEW_SORT,
  type HomeFilters,
  type MarketFilters,
  type ScheduledListFilters,
  WATCHLIST_VIEW_PARAM_VALUE,
  homeMarketsKey,
  marketKey,
  relatedMarketsKey,
  scheduledMarketsKey,
  ticksKey,
} from './market-keys';
import { type MarketPage, type MarketPages } from './market-live';
import { type TickRange, initialTickRange } from './ticks';

// One fixed page per section, including empty ones, for the shared card
// reducers, reconnect, status ordering and overlapping book snapshots.
const sections = ['featured', 'closing', 'settled'] as const;
export function homeMarketPages(data: HomeMarkets): MarketPages {
  return {
    pages: sections.map((section) => ({ items: data[section], nextCursor: null })),
    pageParams: [...sections],
  };
}

export function homeMarketSections({ pages }: MarketPages): HomeMarkets {
  const [featured, closing, settled] = pages;
  return {
    featured: featured?.items ?? [],
    closing: closing?.items ?? [],
    settled: settled?.items ?? [],
  };
}

/** Like scheduled markets, these sections are optional and never requested for MY's list. */
export function prefetchHomeMarkets(
  client: QueryClient,
  filters: HomeFilters,
  read: (filters: MarketFilters) => Promise<HomeMarkets>,
): Promise<void> {
  if (filters.watchlist) return Promise.resolve();
  return client.prefetchQuery({
    queryKey: homeMarketsKey(filters),
    queryFn: async () => homeMarketPages(await read(filters)),
    retry: false,
  });
}

/**
 * The seeding and normalising half of the SSR path, kept out of the pages so it can be tested:
 * a server component cannot be executed in this app's test runner (vitest runs with
 * `environment: 'node'`), so every decision the pages make lives here as a pure function.
 */

/**
 * Puts the detail row and its price series into the per-request cache under the keys the client
 * screens read, ready for `dehydratePublic` to carry them into the HTML.
 *
 * Seeded rather than prefetched: the page already holds the row (it had to branch on 404 before
 * rendering anything) and the series was fetched to be drawn, so a `prefetchQuery` would repeat
 * both requests. A query built by `setQueryData` has status 'success', which is exactly what
 * `defaultShouldDehydrateQuery` keeps.
 *
 * The market key is always the row's canonical uuid, never the slug the URL carried (A-M3-29):
 * `market:tick` and the ticks/fills routes all speak uuids, so a cache keyed on the slug would
 * never be written to by the live path.
 *
 * The series is seeded under the range it was read for — the one the chart opens on,
 * `initialTickRange(market.status)` (ADR-0139), the default — so the page passes the `range` it
 * read to both.
 *
 * A `null` series — the ticks read failed, which must not 500 the route (api.server.ts) — seeds
 * NOTHING under the ticks key. Seeding the `null` itself would build a SUCCESSFUL query holding
 * it, and every reader treats a settled ticks query as a served series (`ProbabilityChart` reads
 * `held.points` straight off it). Leaving the key unbuilt is what makes the chart fetch it on the
 * client and fall into its own loading/error rung. The row is seeded either way: it is the page.
 */
export function seedMarketDetail(
  queryClient: QueryClient,
  market: Market,
  series: PriceSeries | null,
  range: TickRange = initialTickRange(market.status),
): void {
  queryClient.setQueryData(marketKey(market.id), market);
  if (series !== null) queryClient.setQueryData(ticksKey(market.id, range), series);
}

/**
 * Seed the detail's suggestions in the same single-page shape as the grid (#445).
 *
 * `retry: false`, and that is the point of having it here: the server client keeps the app's
 * default `retry` (query-client.ts: a 5xx or a network failure twice more, 1 s and then 2 s
 * apart), and query-core turns retries off for a prefetch only when no default names any. This
 * optional section would then hold the detail's whole HTML about 3 s on a failing read, to end
 * in the same failure. A prefetch swallows its failure and a failed query is not dehydrated, so
 * the section reads its page in the browser — with the client's retries — and shows its own
 * failure there; the rest of the detail waits on one attempt and no more.
 */
export function prefetchRelatedMarkets(
  queryClient: QueryClient,
  marketId: string,
  readPage: (marketId: string) => Promise<MarketPage>,
): Promise<void> {
  return queryClient.prefetchInfiniteQuery({
    queryKey: relatedMarketsKey(marketId),
    queryFn: () => readPage(marketId),
    initialPageParam: undefined as string | undefined,
    retry: false,
  });
}

/**
 * The home's 개장 예정 section (ADR-0210), first page, read on the server beside the open list
 * under the key the section's own query uses (`scheduledMarketsKey`, hooks/use-markets.ts), so its
 * cards are in the HTML and the first paint costs no request. `retry: false` for the reason
 * `prefetchRelatedMarkets` gives: an optional section must not hold the home's whole HTML about
 * 3 s on a failing read. A failed prefetch is not dehydrated, and the section then reads its page
 * in the browser and draws nothing until it holds a card. `readPage` is the page's server reader
 * (`fetchScheduledMarketsPageServer`), passed in so this can be tested without the server client.
 */
export function prefetchScheduledMarkets(
  queryClient: QueryClient,
  filters: ScheduledListFilters,
  readPage: (filters: ScheduledListFilters, cursor?: string) => Promise<MarketPage>,
): Promise<void> {
  return queryClient.prefetchInfiniteQuery({
    queryKey: scheduledMarketsKey(filters),
    queryFn: ({ pageParam }: { pageParam: string | undefined }) => readPage(filters, pageParam),
    initialPageParam: undefined as string | undefined,
    retry: false,
  });
}

/**
 * The instant the detail's countdown measures its FIRST render against: the instant the API read
 * the series at on its own `clock_timestamp()` (`asOf`), carried in the payload that is already
 * being dehydrated. Not `to`: on an ended market that is the end of trading (ADR-0139), and the
 * countdown, the dispute deadline's and the next review's timers and the 호가창's close timer
 * all take this value as "now".
 * Never `Date.now()` — a clock read during render puts one string in the server's HTML and
 * another in the browser's first render, which is a hydration mismatch on the page AC 2 measures.
 *
 * `undefined` when there is no series to read it from (a failed ticks read) or when `asOf` will not
 * parse, which `z.iso.datetime()` makes unrealistic but not impossible. Both hand `CountdownBadge`
 * the same absent `now` it already handles by showing the absolute close time until it mounts.
 */
export function detailWindowEnd(series: PriceSeries | null): number | undefined {
  if (series === null) return undefined;
  const asOf = Date.parse(series.asOf);
  return Number.isFinite(asOf) ? asOf : undefined;
}

/**
 * The home page's raw `searchParams`. Every value is `string | string[]` because a repeated
 * param arrives as an array (the idiom at my/settings/page.tsx). `status` and `q` are read by
 * nothing any more — the home lists open markets only (ADR-0061 decision 1, item 13) and search
 * is a screen of its own (item 14, ADR-0066) — and stay in the type only so the test can say that
 * a bookmarked `?status=` or `?q=` is ignored.
 */
export interface MarketSearchParams {
  status?: string | string[];
  sort?: string | string[];
  category?: string | string[];
  q?: string | string[];
  watchlist?: string | string[];
}

/** A repeated param arrives as an array; the first value is the one the filter UI wrote. */
export function firstValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** `category` is normalised by the API's own query schema, never by a local copy. */
const { category: categoryParam } = marketListQuerySchema.shape;

/**
 * Normalises the URL into the filter object that IS the list's cache key, once, on the server;
 * the client receives it as a prop and never re-derives it. Two independent derivations would
 * be one default away from a second cache entry, which reads as a list that fetches itself
 * again the moment it hydrates.
 *
 * Nothing here throws and nothing redirects (the way D23 treats an old address): a value the
 * screen cannot show is dropped and the default stands. A bookmarked `?status=` is ignored — there
 * is no status filter on the home any more. `?sort=volume` is supported again (#132, ADR-0131);
 * an unknown sort falls back to 추천. `?q=` is ignored too:
 * the search is its own screen (`/search`, ADR-0066), and an old `/?q=rain` link is the home, not
 * a redirect to the search. A blank or over-long `category` is dropped instead of being sent — the
 * API's schema refuses it, and an omitted field hashes identically to one set to `undefined`
 * (`hashKey` stringifies, and `JSON.stringify` drops undefined values).
 *
 * `?watchlist=1` is the 관심 시장 view (`WatchlistViewFilters`, ADR-0065); any other value is
 * not. Its sorts are the watchlist's — 최근 관심 등록 순 by default, or one of the public four.
 * `?sort=watched` outside the view is unknown and falls back to 추천.
 */
export function filtersFromSearchParams(searchParams: MarketSearchParams): HomeFilters {
  const category = categoryParam.safeParse(firstValue(searchParams.category));
  const categoryFilter =
    category.success && category.data !== undefined ? { category: category.data } : {};
  if (firstValue(searchParams.watchlist) === WATCHLIST_VIEW_PARAM_VALUE) {
    const sort = watchlistSortSchema.safeParse(firstValue(searchParams.sort));
    return {
      watchlist: true,
      sort: sort.success ? sort.data : DEFAULT_WATCHLIST_VIEW_SORT,
      ...categoryFilter,
    };
  }
  const sort = marketSortSchema.safeParse(firstValue(searchParams.sort));
  return { sort: sort.success ? sort.data : DEFAULT_MARKET_FILTERS.sort, ...categoryFilter };
}
