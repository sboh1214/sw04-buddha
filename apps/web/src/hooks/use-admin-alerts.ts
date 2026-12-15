'use client';

import type { AdminAlertsFilter } from '@buddha/shared';
import { infiniteQueryOptions, useInfiniteQuery } from '@tanstack/react-query';
import { type AdminAlert, api, unwrap } from '@/lib/api';

/**
 * 관리자 알림 (#397, ADR-0218). Under the `admin` root (`PRIVATE_QUERY_ROOTS`): an operational
 * record, for admins only.
 */
export const ADMIN_ALERTS_KEY = ['admin', 'alerts'] as const;

interface AdminAlertPage {
  items: AdminAlert[];
  nextCursor: string | null;
}

/**
 * The admin alerts (`GET /admin/alerts`), newest first, 20 per page with 더 보기 (A-M2-5), each with
 * its deliveries. Read-only: producers write the alerts and the API's dispatcher their results.
 */
export function adminAlertsOptions(filter?: AdminAlertsFilter) {
  return infiniteQueryOptions({
    queryKey: filter ? [...ADMIN_ALERTS_KEY, filter.group, filter.day] : ADMIN_ALERTS_KEY,
    // A freshly read daily count can change inside the inbox's normal cache window.
    ...(filter && { refetchOnMount: 'always' as const }),
    queryFn: async ({
      pageParam,
      signal,
    }: {
      pageParam: string | undefined;
      signal: AbortSignal;
    }): Promise<AdminAlertPage> => {
      const { data, meta } = unwrap(
        await api.GET('/api/v1/admin/alerts', {
          signal,
          params: { query: pageParam ? { ...filter, cursor: pageParam } : { ...filter } },
        }),
      );
      return { items: data, nextCursor: meta.nextCursor };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: AdminAlertPage) => last.nextCursor ?? undefined,
  });
}

export function useAdminAlerts(filter?: AdminAlertsFilter) {
  return useInfiniteQuery(adminAlertsOptions(filter));
}
