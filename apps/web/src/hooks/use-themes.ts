'use client';

import {
  type QueryClient,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useEffect } from 'react';
import { type Theme, type ThemeSummary, api, unwrap } from '@/lib/api';
import { type MarketPage, type MarketPages } from '@/lib/market-live';
import { scheduleActiveRefresh } from '@/lib/query-client';
import {
  HOME_THEMES_KEY,
  THEME_LIST_KEY,
  type ThemeListPage,
  type ThemeResultPage,
  marketThemesKey,
  themeKey,
  themeMarketsKey,
  themePageQuery,
  themeResultsKey,
} from '@/lib/themes';

/**
 * 주제 (#81, ADR-0088) in public: the list, the explore home's theme row, a theme's page, its
 * markets and its results, and the themes a market is in. Every key, request shape and SSR seed is
 * lib/themes.ts's — a module the server pages can call — and the query-option factories are
 * exported apart from the hooks so the unit tests reach them without React (use-markets.ts gives
 * the same reason).
 *
 * All public: the server pages read the first page of each without a cookie and dehydrate it, so
 * the first paint costs no request, and a read that failed there is read here.
 */

/** The public list (`GET /themes`), 20 a page in the API's order (진행 중 → 예정 → 종료). */
export function themeListInfiniteQueryOptions() {
  return {
    queryKey: THEME_LIST_KEY,
    queryFn: async ({ pageParam }: { pageParam: string | undefined }): Promise<ThemeListPage> => {
      const { data, meta } = unwrap(
        await api.GET('/api/v1/themes', { params: { query: themePageQuery(pageParam) } }),
      );
      return { items: data, nextCursor: meta.nextCursor };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: ThemeListPage) => last.nextCursor ?? undefined,
  };
}

export function useThemeList() {
  return useInfiniteQuery(themeListInfiniteQueryOptions());
}

/** Recommended themes in the admin's order (#445), independent of /themes pagination. */
export function homeThemesQueryOptions() {
  return {
    queryKey: HOME_THEMES_KEY,
    queryFn: async () => unwrap(await api.GET('/api/v1/featured-themes')).data,
  };
}

export function useHomeThemes() {
  const client = useQueryClient();
  useEffect(() => scheduleHomeThemesRefresh(client), [client]);
  return useQuery(homeThemesQueryOptions());
}

export function scheduleHomeThemesRefresh(client: QueryClient) {
  return scheduleActiveRefresh(client, async (read) => {
    await read(HOME_THEMES_KEY);
  });
}

/**
 * A theme's page (`GET /themes/:idOrSlug`), keyed and asked by the row's lower-cased id: the
 * server page read it by the address's slug and seeded it under the id (`seedTheme`).
 */
export function themeQueryOptions(themeId: string) {
  const id = themeId.toLowerCase();
  return {
    queryKey: themeKey(id),
    queryFn: async (): Promise<Theme> =>
      unwrap(await api.GET('/api/v1/themes/{idOrSlug}', { params: { path: { idOrSlug: id } } }))
        .data,
  };
}

export function useTheme(themeId: string) {
  const client = useQueryClient();
  useEffect(() => scheduleThemeRefresh(client, themeId), [client, themeId]);
  return useQuery(themeQueryOptions(themeId));
}

// After the last card goes back to draft we leave its room, so its reapproval
// cannot reach this tab. Poll the count independently. Avoid replaying every
// loaded page unless the count changes or the grid disagrees with it.
export function scheduleThemeRefresh(client: QueryClient, themeId: string) {
  const key = themeKey(themeId);
  const gridKey = themeMarketsKey(themeId);
  const count = () => client.getQueryData<Theme>(key)?.publicMarketCount;
  let synced = count();
  return scheduleActiveRefresh(client, async (read) => {
    if (!(await read(key))) return;
    const total = count();
    const grid = client.getQueryState<MarketPages>(gridKey);
    if (total === undefined || grid?.fetchStatus !== 'idle') return;
    const pages = grid.data?.pages ?? [];
    const loaded = pages.reduce((sum, page) => sum + page.items.length, 0);
    const partial = pages.at(-1)?.nextCursor != null;
    const mismatch = partial ? loaded >= total || synced !== total : loaded !== total;
    if ((!grid.data || mismatch) && !(await read(gridKey))) return;
    synced = total;
  });
}

/**
 * A theme's markets (`GET /themes/:id/markets`) as the home's cards, 20 a page — under the public
 * market lists' root (`['markets', 'theme', id]`), so the card join, the socket's card writes and
 * the reconnect's re-read reach them as they reach 관련 시장 (lib/themes.ts says why).
 */
export function themeMarketsInfiniteQueryOptions(themeId: string) {
  const id = themeId.toLowerCase();
  return {
    queryKey: themeMarketsKey(id),
    queryFn: async ({ pageParam }: { pageParam: string | undefined }): Promise<MarketPage> => {
      const { data, meta } = unwrap(
        await api.GET('/api/v1/themes/{id}/markets', {
          params: { path: { id }, query: themePageQuery(pageParam) },
        }),
      );
      return { items: data, nextCursor: meta.nextCursor };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: MarketPage) => last.nextCursor ?? undefined,
  };
}

export function useThemeMarkets(themeId: string) {
  return useInfiniteQuery(themeMarketsInfiniteQueryOptions(themeId));
}

/** A theme's results list (`GET /themes/:id/results`), the latest decided first, 20 a page. */
export function themeResultsInfiniteQueryOptions(themeId: string) {
  const id = themeId.toLowerCase();
  return {
    queryKey: themeResultsKey(id),
    queryFn: async ({ pageParam }: { pageParam: string | undefined }): Promise<ThemeResultPage> => {
      const { data, meta } = unwrap(
        await api.GET('/api/v1/themes/{id}/results', {
          params: { path: { id }, query: themePageQuery(pageParam) },
        }),
      );
      return { items: data, nextCursor: meta.nextCursor };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: ThemeResultPage) => last.nextCursor ?? undefined,
  };
}

export function useThemeResults(themeId: string) {
  return useInfiniteQuery(themeResultsInfiniteQueryOptions(themeId));
}

/** The published themes a market is in (`GET /markets/:id/themes`), for its detail's links. */
export function marketThemesQueryOptions(marketId: string) {
  const id = marketId.toLowerCase();
  return {
    queryKey: marketThemesKey(id),
    queryFn: async (): Promise<ThemeSummary[]> =>
      unwrap(await api.GET('/api/v1/markets/{id}/themes', { params: { path: { id } } })).data,
  };
}

export function useMarketThemes(marketId: string) {
  return useQuery(marketThemesQueryOptions(marketId));
}
