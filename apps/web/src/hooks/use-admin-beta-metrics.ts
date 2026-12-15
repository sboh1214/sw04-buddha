'use client';

import {
  type AdminBetaMetrics,
  type AdminBetaMetricsQuery,
  kstDateOf,
  kstDatePlusDays,
  kstStartOfDate,
} from '@buddha/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, unwrap } from '@/lib/api';
import { isAccessRefusal, readRefusal } from '@/lib/query-client';
import { useInstantReached } from './use-instant-reached';

export function betaMetricsOptions(operator: string, query: AdminBetaMetricsQuery) {
  return {
    queryKey: ['admin', 'beta-metrics', operator, query] as const,
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const data: AdminBetaMetrics = unwrap(
        await api.GET('/api/v1/admin/observation-metrics/beta', { params: { query }, signal }),
      ).data;
      return {
        data,
        clock: { serverAt: Date.parse(data.asOf), observedAt: performance.now() },
      };
    },
    // Never reuse another selection after navigation or a change of role.
    staleTime: 0,
    gcTime: 0,
    retry: false,
  };
}

export function useAdminBetaMetrics(operator: string, query: AdminBetaMetricsQuery) {
  const client = useQueryClient();
  const options = betaMetricsOptions(operator, query);
  const read = useQuery(options);
  const denied =
    readRefusal(client, options.queryKey) ?? (isAccessRefusal(read.error) ? read.error : null);
  // The date picker follows the server's calendar. At midnight, renew the
  // default report and date ceiling, keeping explicit historical selections.
  const today = read.data && kstDateOf(new Date(read.data.data.asOf));
  const expired = useInstantReached(
    !denied && today ? kstStartOfDate(kstDatePlusDays(today, 1)).toISOString() : null,
    read.data?.clock,
    () => void read.refetch(),
  );
  return { read, denied, today, expired };
}
