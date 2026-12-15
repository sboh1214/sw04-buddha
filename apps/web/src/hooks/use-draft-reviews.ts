'use client';

import { type DraftReview, type DraftReviews, type DraftReviewsQuery } from '@buddha/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { api, isApiError, unwrap } from '@/lib/api';
import { draftQueueKey, draftReviewerKey } from '@/lib/draft-reviews';
import { refreshOwnMe, useMe } from './use-me';

// These reads show another admin's progress. Never send a start on navigation
// or polling. An account or role change drops the whole review component.
const refresh = {
  gcTime: 0,
  retry: false,
  refetchInterval: 15_000,
} as const;

export function useDraftReviewOperator() {
  const me = useMe();
  return !me.isError && me.data?.profile.role === 'admin' ? me.data.id : undefined;
}

function useAccessCheck(operator: string, error: unknown) {
  const client = useQueryClient();
  const denied =
    isApiError(error) &&
    (error.status === 401 || error.status === 403 || error.code === 'ONBOARDING_REQUIRED');
  useEffect(() => {
    if (denied) void refreshOwnMe(client, operator);
  }, [client, denied, operator]);
}

export function useDraftQueue(operator: string, queue: DraftReviewsQuery['queue'], offset: number) {
  const read = useQuery({
    ...refresh,
    queryKey: draftQueueKey(operator, queue, offset),
    queryFn: async ({ signal }): Promise<DraftReviews> =>
      unwrap(
        await api.GET('/api/v1/admin/draft-reviews', {
          params: { query: { queue, offset } },
          signal,
        }),
      ).data,
  });
  useAccessCheck(operator, read.error);
  return read;
}

export function useDraftReviewer(operator: string, runId: string) {
  const read = useQuery({
    ...refresh,
    queryKey: draftReviewerKey(operator, runId),
    queryFn: async ({ signal }): Promise<DraftReview> =>
      unwrap(
        await api.GET('/api/v1/admin/draft-reviews/{id}', {
          params: { path: { id: runId } },
          signal,
        }),
      ).data,
    refetchInterval: ({ state }) =>
      isApiError(state.error, 'NOT_FOUND') ? false : refresh.refetchInterval,
  });
  useAccessCheck(operator, read.error);
  return read;
}
