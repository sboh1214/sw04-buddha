'use client';

import { type QueryClient, useQuery } from '@tanstack/react-query';
import { ADMIN_CALENDAR_KEY } from '@/hooks/use-admin-calendar';
import { type AdminAllowedSource, type AdminInterestKeyword, api, unwrap } from '@/lib/api';

/**
 * 허용 출처와 관심 키워드 (#434, ADR-0233) for admins. Both keys are under the private `['admin']`
 * root, so they are never dehydrated into a page. A write's answer replaces its row in place; a
 * refused one reads the list again. Nothing polls (ADR-0138).
 */
export const ADMIN_SOURCES_KEY = ['admin', 'sources'] as const;
export const ADMIN_INTEREST_KEYWORDS_KEY = ['admin', 'interest-keywords'] as const;

/** `GET /admin/sources`: every source, turned-off and suggested ones too, in the order added. */
export const adminSourcesQueryOptions = () => ({
  queryKey: ADMIN_SOURCES_KEY,
  queryFn: async (): Promise<AdminAllowedSource[]> =>
    unwrap(await api.GET('/api/v1/admin/sources')).data,
});

export function useAdminSources() {
  return useQuery(adminSourcesQueryOptions());
}

/** `GET /admin/interest-keywords`: every keyword, turned-off ones too, in the order added. */
export const adminInterestKeywordsQueryOptions = () => ({
  queryKey: ADMIN_INTEREST_KEYWORDS_KEY,
  queryFn: async (): Promise<AdminInterestKeyword[]> =>
    unwrap(await api.GET('/api/v1/admin/interest-keywords')).data,
});

export function useAdminInterestKeywords() {
  return useQuery(adminInterestKeywordsQueryOptions());
}

/** A list with `row` in its place, or last when it is new (the API lists in id order). */
export function withRow<T extends { id: number }>(rows: readonly T[] | undefined, row: T): T[] {
  const list = rows ?? [];
  return list.some((each) => each.id === row.id)
    ? list.map((each) => (each.id === row.id ? row : each))
    : [...list, row];
}

/** A source write's answer: its row replaced, then the list marked to be read again. */
export async function applyAdminSource(queryClient: QueryClient, row: AdminAllowedSource) {
  queryClient.setQueryData<AdminAllowedSource[]>(ADMIN_SOURCES_KEY, (rows) => withRow(rows, row));
  // The calendar shows the linked source's current name and switch (#435).
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ADMIN_SOURCES_KEY }),
    queryClient.invalidateQueries({ queryKey: ADMIN_CALENDAR_KEY }),
  ]);
}

export function refreshAdminSources(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: ADMIN_SOURCES_KEY });
}

export async function applyAdminInterestKeyword(
  queryClient: QueryClient,
  row: AdminInterestKeyword,
) {
  queryClient.setQueryData<AdminInterestKeyword[]>(ADMIN_INTEREST_KEYWORDS_KEY, (rows) =>
    withRow(rows, row),
  );
  await queryClient.invalidateQueries({ queryKey: ADMIN_INTEREST_KEYWORDS_KEY });
}

export function refreshAdminInterestKeywords(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: ADMIN_INTEREST_KEYWORDS_KEY });
}
