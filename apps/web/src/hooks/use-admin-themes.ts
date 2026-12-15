'use client';

import { type QueryClient, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import {
  type AdminFeaturedTheme,
  type AdminTheme,
  type AdminThemeMarket,
  type AdminThemeSummary,
  api,
  unwrap,
} from '@/lib/api';
import { ADMIN_MARKET_KEY, MARKETS_KEY, MARKET_KEY, WATCHLIST_PAGES_KEY } from '@/lib/market-keys';
import { HOME_THEMES_KEY, THEMES_KEY } from '@/lib/themes';

/**
 * 주제 (#81, ADR-0088) for admins — 주제 on their screens since #409: the list, one theme with its
 * notices, its markets, and the recommended order (ADR-0230). Every key is under the private
 * `['admin']` root, so nothing here is ever dehydrated into a page.
 */

export const ADMIN_THEMES_KEY = ['admin', 'themes'] as const;
export const ADMIN_THEME_KEY = ['admin', 'theme'] as const;
export const ADMIN_THEME_MARKETS_KEY = ['admin', 'theme-markets'] as const;
export const ADMIN_FEATURED_THEMES_KEY = ['admin', 'featured-themes'] as const;

export const adminThemeKey = (id: string) => [...ADMIN_THEME_KEY, id.toLowerCase()] as const;
export const adminThemeMarketsKey = (id: string) =>
  [...ADMIN_THEME_MARKETS_KEY, id.toLowerCase()] as const;

/** Every theme, published or not, the newest first, 20 a page (`GET /admin/themes`). */
export function useAdminThemes() {
  return useInfiniteQuery({
    queryKey: ADMIN_THEMES_KEY,
    queryFn: async ({
      pageParam,
    }: {
      pageParam: string | undefined;
    }): Promise<{ items: AdminThemeSummary[]; nextCursor: string | null }> => {
      const { data, meta } = unwrap(
        await api.GET('/api/v1/admin/themes', {
          params: { query: pageParam === undefined ? {} : { cursor: pageParam } },
        }),
      );
      return { items: data, nextCursor: meta.nextCursor };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: { nextCursor: string | null }) => last.nextCursor ?? undefined,
  });
}

/** One theme with every notice, hidden ones too (`GET /admin/themes/:id`). */
export function useAdminTheme(id: string, enabled: boolean) {
  return useQuery({
    queryKey: adminThemeKey(id),
    queryFn: async (): Promise<AdminTheme> =>
      unwrap(await api.GET('/api/v1/admin/themes/{id}', { params: { path: { id } } })).data,
    enabled,
  });
}

/** The theme's markets in any status, the latest put in first (`GET /admin/themes/:id/markets`). */
export function useAdminThemeMarkets(id: string, enabled: boolean) {
  return useQuery({
    queryKey: adminThemeMarketsKey(id),
    queryFn: async (): Promise<AdminThemeMarket[]> =>
      unwrap(await api.GET('/api/v1/admin/themes/{id}/markets', { params: { path: { id } } })).data,
    enabled,
  });
}

/**
 * 추천 주제 순서 (#409, ADR-0230): every theme in the order, published or not, with its place and
 * public market count (`GET /admin/themes/featured`).
 */
export function useAdminFeaturedThemes() {
  return useQuery({
    queryKey: ADMIN_FEATURED_THEMES_KEY,
    queryFn: async (): Promise<AdminFeaturedTheme[]> =>
      unwrap(await api.GET('/api/v1/admin/themes/featured')).data,
  });
}

/**
 * After the order was written: the order as the answer says, then the admin list, whose rows say
 * each theme's place. The public home reads the filtered version of this order (#445).
 */
export function applyAdminFeaturedThemes(queryClient: QueryClient, fresh: AdminFeaturedTheme[]) {
  queryClient.setQueryData(ADMIN_FEATURED_THEMES_KEY, fresh);
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ADMIN_FEATURED_THEMES_KEY }),
    queryClient.invalidateQueries({ queryKey: ADMIN_THEMES_KEY }),
    queryClient.invalidateQueries({ queryKey: HOME_THEMES_KEY }),
  ]);
}

/**
 * A rename, publication or membership change can change the public representative on cards
 * and breadcrumbs (#445). The server alone knows which grids, watchlists and suggestions hold
 * a market. Mark all of them, so an unmounted screen asks again on its next visit.
 */
function invalidatePublicThemes(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: THEMES_KEY }),
    queryClient.invalidateQueries({ queryKey: MARKETS_KEY }),
    queryClient.invalidateQueries({ queryKey: MARKET_KEY }),
    queryClient.invalidateQueries({ queryKey: ADMIN_MARKET_KEY }),
    queryClient.invalidateQueries({ queryKey: WATCHLIST_PAGES_KEY }),
  ]);
}

/**
 * After a write that answered with the theme (create, edit, publish, unpublish and every notice
 * write): show what the server just committed, then mark the admin list and the public reads. The
 * seed and the invalidations stay in one synchronous block, for the reason `applyMarket` gives
 * (hooks/use-admin-markets.ts): a GET already in flight must not land on top of the seed.
 */
export function applyAdminTheme(queryClient: QueryClient, fresh: AdminTheme) {
  queryClient.setQueryData(adminThemeKey(fresh.id), fresh);
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: adminThemeKey(fresh.id) }),
    queryClient.invalidateQueries({ queryKey: ADMIN_THEMES_KEY }),
    // A publish or an unpublish changes whether the order's public read shows it (#409).
    queryClient.invalidateQueries({ queryKey: ADMIN_FEATURED_THEMES_KEY }),
    // Every theme's markets (#409): a row names its market's representative theme by name, in
    // this theme's list and in the lists of the market's other themes, so a rename moves them.
    queryClient.invalidateQueries({ queryKey: ADMIN_THEME_MARKETS_KEY }),
    invalidatePublicThemes(queryClient),
  ]);
}

/**
 * After a market was put in or taken out, or its representative theme set (#409): the theme's
 * markets as the answer says, then every theme's markets — another theme's rows say how many
 * themes the market is in and its representative — and the recommended order, whose public market
 * counts a link changes. Even setting only the representative changes public cards, the
 * breadcrumb and related suggestions (#445).
 */
export function applyAdminThemeMarkets(
  queryClient: QueryClient,
  themeId: string,
  fresh: AdminThemeMarket[],
) {
  queryClient.setQueryData(adminThemeMarketsKey(themeId), fresh);
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ADMIN_THEME_MARKETS_KEY }),
    queryClient.invalidateQueries({ queryKey: ADMIN_FEATURED_THEMES_KEY }),
    invalidatePublicThemes(queryClient),
  ]);
}
