'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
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
export function useAdminAlerts() {
  return useInfiniteQuery({
    queryKey: ADMIN_ALERTS_KEY,
    queryFn: async ({ pageParam }: { pageParam: string | undefined }): Promise<AdminAlertPage> => {
      const { data, meta } = unwrap(
        await api.GET('/api/v1/admin/alerts', {
          params: { query: pageParam ? { cursor: pageParam } : {} },
        }),
      );
      return { items: data, nextCursor: meta.nextCursor };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: AdminAlertPage) => last.nextCursor ?? undefined,
  });
}
