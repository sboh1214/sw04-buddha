'use client';

import { type DraftReview, type DraftReviews, type DraftReviewsQuery } from '@buddha/shared';
import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { type AdminMarket, type Me, api, isApiError, unwrap } from '@/lib/api';
import { draftQueueKey, draftReviewerKey } from '@/lib/draft-reviews';
import { adminMarketKey } from './use-admin-markets';
import { ME_QUERY_KEY, refreshOwnMe, useMe } from './use-me';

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

type ReviewerTarget = { operator: string; runId: string; marketId: string };

/** A marker may be the first reader to learn another admin submitted or
 * removed the draft. The refreshed market supplies the new actions. */
export function refreshDraftReviewMarket(
  client: QueryClient,
  { operator, runId, marketId }: ReviewerTarget,
  review: DraftReview | undefined,
  error: unknown,
) {
  const actor = client.getQueryData<Me>(ME_QUERY_KEY);
  if (actor?.id !== operator || actor.profile.role !== 'admin') return;
  const queryKey = adminMarketKey(marketId);
  const market = client.getQueryData<AdminMarket>(queryKey);
  if (market?.generatedDraft?.runId !== runId) return;
  if (market.status !== 'draft' && market.status !== 'review') return;
  if (market.generatedDraft.state !== 'draft' && market.generatedDraft.state !== 'submitted')
    return;
  if (error) {
    if (!isApiError(error) || error.status !== 404) return;
  } else if (
    review?.marketId !== marketId ||
    review.runId !== runId ||
    review.status === market.status
  )
    return;
  return client.invalidateQueries({ queryKey, exact: true }, { cancelRefetch: false });
}

export function useDraftReviewer({ operator, runId, marketId }: ReviewerTarget) {
  const client = useQueryClient();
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
  // Only a new marker answer drives this check. Updating or failing the
  // market read itself cannot retrigger it, even when the marker is gone.
  const { data, error } = read;
  useEffect(() => {
    void refreshDraftReviewMarket(client, { operator, runId, marketId }, data, error);
  }, [client, operator, runId, marketId, data, error]);
  return read;
}
