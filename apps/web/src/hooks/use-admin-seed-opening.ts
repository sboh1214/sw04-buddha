'use client';

import { PAGE_LIMIT_MAX, type SeedOpeningState } from '@buddha/shared';
import { type QueryClient, keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  type AdminSeedOpeningCandidate,
  type AdminSeedOpeningReview,
  api,
  unwrap,
} from '@/lib/api';
import { MARKET_KEY, MARKETS_KEY } from '@/lib/market-keys';
import { HOME_THEMES_KEY, THEME_DETAIL_KEY, THEME_RESULTS_KEY } from '@/lib/themes';

/**
 * 시드 시장 일괄 개장 (ADR-0213). Under the `admin` root (`PRIVATE_QUERY_ROOTS`); the summary, the
 * excluded markets' lists and a batch's reviews share this prefix, so one invalidation refreshes
 * them all.
 */
export const ADMIN_SEED_OPENING_KEY = ['admin', 'seed-opening'] as const;
export const seedOpeningSummaryKey = (categoryId: number | undefined) =>
  [...ADMIN_SEED_OPENING_KEY, 'summary', categoryId ?? null] as const;
export const seedOpeningCandidatesKey = (state: SeedOpeningState, categoryId: number | undefined) =>
  [...ADMIN_SEED_OPENING_KEY, 'candidates', state, categoryId ?? null] as const;
export const seedOpeningReviewsKey = (batchId: string) =>
  [...ADMIN_SEED_OPENING_KEY, 'reviews', batchId] as const;

/**
 * The most pages a whole list is read through: the seed's ~550 markets are six pages of
 * PAGE_LIMIT_MAX, so this only stops a cursor that never ends.
 */
const PAGES_MAX = 20;

/**
 * `GET /admin/seed-opening`: the counts by state (the same for every admin since ADR-0227), what
 * the excluded ones miss, who created the eligible ones, and the latest batches. Another
 * category shows the last one's answer until its own comes (`keepPreviousData`, `isPlaceholderData`
 * meanwhile), so the two steps under it stay drawn — their runs live in them.
 */
export function useSeedOpening(categoryId: number | undefined) {
  return useQuery({
    queryKey: seedOpeningSummaryKey(categoryId),
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/admin/seed-opening', {
          params: { query: categoryId === undefined ? {} : { categoryId } },
          signal,
        }),
      ).data,
  });
}

/**
 * Every seed market the tool takes (ADR-0227: the seed's unedited drafts, and the 개장 예정 markets
 * of a seed before it, ADR-0210) in `state` under the category, the earliest close first, read
 * through to the last page. The prepare reads the eligible ones this way when it starts, so it
 * sends what the server counts at that moment; the screen lists the excluded ones
 * (`useSeedOpeningCandidates`).
 */
export async function readSeedOpeningCandidates(
  state: SeedOpeningState,
  categoryId: number | undefined,
  signal?: AbortSignal,
): Promise<AdminSeedOpeningCandidate[]> {
  const items: AdminSeedOpeningCandidate[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < PAGES_MAX; page += 1) {
    const { data, meta } = unwrap(
      await api.GET('/api/v1/admin/seed-opening/candidates', {
        params: {
          query: {
            state,
            limit: PAGE_LIMIT_MAX,
            ...(categoryId === undefined ? {} : { categoryId }),
            ...(cursor === undefined ? {} : { cursor }),
          },
        },
        signal,
      }),
    );
    items.push(...data);
    if (meta.nextCursor === null) break;
    cursor = meta.nextCursor;
  }
  return items;
}

/** The excluded markets of one state, whole, read only while there are some (`enabled`). */
export function useSeedOpeningCandidates(
  state: SeedOpeningState,
  categoryId: number | undefined,
  enabled: boolean,
) {
  return useQuery({
    queryKey: seedOpeningCandidatesKey(state, categoryId),
    enabled,
    queryFn: ({ signal }) => readSeedOpeningCandidates(state, categoryId, signal),
  });
}

/**
 * `GET /admin/seed-opening/batches/:batchId/reviews`: the batch's pending reviews, the oldest
 * submission first, read through to the last page — what the approval sends is every one of them.
 */
export function useSeedOpeningReviews(batchId: string | null) {
  return useQuery({
    queryKey: seedOpeningReviewsKey(batchId ?? ''),
    enabled: batchId !== null,
    queryFn: async ({ signal }): Promise<AdminSeedOpeningReview[]> => {
      const items: AdminSeedOpeningReview[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < PAGES_MAX; page += 1) {
        const { data, meta } = unwrap(
          await api.GET('/api/v1/admin/seed-opening/batches/{batchId}/reviews', {
            params: {
              path: { batchId: batchId ?? '' },
              query: { limit: PAGE_LIMIT_MAX, ...(cursor === undefined ? {} : { cursor }) },
            },
            signal,
          }),
        );
        items.push(...data);
        if (meta.nextCursor === null) break;
        cursor = meta.nextCursor;
      }
      return items;
    },
  });
}

/**
 * After a run of either step, once: every admin list — the markets moved through 검수 중 (the
 * queue, the market list, the details, the work history, the treasury the approvals allocated
 * from) — and the public lists and details, where the prepared markets left 개장 예정 and the
 * approved ones came back 개장 예정 or 거래 중. One invalidation per root, not `invalidateMarket` per
 * market: a run is hundreds of markets. `refetchType` stays `'active'` (PLAN 11.5).
 */
export function invalidateAfterSeedOpening(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ['admin'] }),
    queryClient.invalidateQueries({ queryKey: MARKETS_KEY }),
    queryClient.invalidateQueries({ queryKey: MARKET_KEY }),
    queryClient.invalidateQueries({ queryKey: THEME_RESULTS_KEY }),
    queryClient.invalidateQueries({ queryKey: THEME_DETAIL_KEY }),
    queryClient.invalidateQueries({ queryKey: HOME_THEMES_KEY }),
  ]);
}
