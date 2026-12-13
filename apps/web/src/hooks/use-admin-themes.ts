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
import { THEMES_KEY, THEME_MARKETS_KEY } from '@/lib/themes';

/**
 * 테마 (#81, ADR-0088) for admins — 주제 on their screens since #409: the list, one theme with its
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
 * each theme's place. No member screen reads the order yet (#445), so no public key is marked.
 */
export function applyAdminFeaturedThemes(queryClient: QueryClient, fresh: AdminFeaturedTheme[]) {
  queryClient.setQueryData(ADMIN_FEATURED_THEMES_KEY, fresh);
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ADMIN_FEATURED_THEMES_KEY }),
    queryClient.invalidateQueries({ queryKey: ADMIN_THEMES_KEY }),
  ]);
}

/**
 * The public theme reads a theme write can change: the list and the home's row (name, period,
 * publication), a page (its notices) and the market detail's links — all under `['themes']` —
 * and, for a write that puts a market in or takes one out, the theme's cards under
 * `['markets', 'theme']`. Marked rather than written: `refetchType` stays `'active'`, so only a
 * mounted list asks again and the rest ask on their next mount (PLAN 11.5).
 */
function invalidatePublicThemes(queryClient: QueryClient, markets: boolean) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: THEMES_KEY }),
    markets ? queryClient.invalidateQueries({ queryKey: THEME_MARKETS_KEY }) : undefined,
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
    invalidatePublicThemes(queryClient, false),
  ]);
}

/**
 * After a market was put in or taken out, or its representative theme set (#409): the theme's
 * markets as the answer says, then every theme's markets — another theme's rows say how many
 * themes the market is in and its representative — and the recommended order, whose public market
 * counts a link changes; and for a link, the public cards, results and the detail links of the
 * market (`['themes', 'market', id]`). A representative changes no public read yet (#445).
 */
export function applyAdminThemeMarkets(
  queryClient: QueryClient,
  themeId: string,
  fresh: AdminThemeMarket[],
  publicReads = true,
) {
  queryClient.setQueryData(adminThemeMarketsKey(themeId), fresh);
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ADMIN_THEME_MARKETS_KEY }),
    queryClient.invalidateQueries({ queryKey: ADMIN_FEATURED_THEMES_KEY }),
    publicReads ? invalidatePublicThemes(queryClient, true) : undefined,
  ]);
}
