'use client';

import {
  decideSeriesPlanInputBodySchema,
  type RequestSeriesPlanBody,
  type SeriesPlan,
  type SeriesPlanInput,
  type SeriesPlans,
} from '@buddha/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { calendarAccessError } from '@/lib/admin-calendar';
import { api, ApiError, isApiError, unwrap } from '@/lib/api';
import { IdempotencyKeys } from '@/lib/idempotency';
import { ADMIN_CATEGORIES_KEY } from './use-admin-categories';
import { refreshOwnMe } from './use-me';
import { useSessionChanged } from './use-session-changed';

// useSeriesWrite invalidates this root after converting a proposal to a draft.
export const seriesPlansKey = (account: string) => ['admin', 'series', account, 'plans'] as const;

export function planPollMs(plans: SeriesPlans | undefined) {
  if (!plans) return false;
  const rows = [plans.weekly, ...plans.previous, ...plans.manual];
  return rows.some((p) => p?.status === 'running' || p?.status === 'queued') ? 5_000 : 60_000;
}

export async function readPlans(account: string, signal: AbortSignal): Promise<SeriesPlans> {
  const { data } = unwrap(await api.GET('/api/v1/admin/series-plans', { signal }));
  // The request IDs belong to one operator. A cookie can change before /me refreshes.
  if (data.accountId !== account)
    throw new ApiError(403, {
      code: 'FORBIDDEN',
      message: 'Account changed',
      details: [{ path: ['expectedAccountId'], message: 'Account changed' }],
    });
  return data;
}

export function useSeriesPlans(account: string) {
  const sessionChanged = useSessionChanged();
  return useQuery({
    queryKey: seriesPlansKey(account),
    staleTime: 0,
    queryFn: async ({ signal }) => {
      try {
        return await readPlans(account, signal);
      } catch (error) {
        if (!signal.aborted) sessionChanged(error);
        throw error;
      }
    },
    refetchInterval: ({ state }) =>
      calendarAccessError(state.error) ? false : planPollMs(state.data),
  });
}

type Change =
  | ({ kind: 'request'; requestId?: string } & Pick<
      RequestSeriesPlanBody,
      'themeId' | 'themeApprovalId' | 'categoryId'
    >)
  | { kind: 'input'; input: SeriesPlanInput }
  | { kind: 'dismiss'; id: string };

export async function writePlan(
  account: string,
  keys: IdempotencyKeys,
  change: Change,
): Promise<SeriesPlan | void> {
  if (change.kind === 'input') {
    const body = decideSeriesPlanInputBodySchema.parse({
      ...change.input,
      expectedAccountId: account,
      decision: change.input.approvalId === null ? 'approve_public_facts' : 'revoke',
    });
    unwrap(await api.POST('/api/v1/admin/series-plans/inputs', { body }));
    return;
  }
  if (change.kind === 'dismiss')
    return unwrap(
      await api.POST('/api/v1/admin/series-plans/ideas/{id}/dismiss', {
        params: { path: { id: change.id } },
        body: { expectedAccountId: account },
      }),
    ).data;

  const { themeId, themeApprovalId, categoryId } = change;
  const intent = `${themeId}:${themeApprovalId}:${categoryId}`;
  const requestId = change.requestId ?? keys.take(intent);
  try {
    const { data } = unwrap(
      await api.POST('/api/v1/admin/series-plans', {
        body: { themeId, themeApprovalId, categoryId, expectedAccountId: account, requestId },
      }),
    );
    keys.settle(intent, 201, requestId);
    return data;
  } catch (error) {
    // Rate limits and access denials can precede a retry of a committed
    // request whose response was lost. Neither settles that request ID.
    if (
      isApiError(error, 'NOT_FOUND') ||
      isApiError(error, 'VALIDATION_ERROR') ||
      isApiError(error, 'SERIES_CONFLICT')
    )
      keys.settle(intent, error.status, requestId);
    throw error;
  }
}

export function usePlanWrite(account: string) {
  const client = useQueryClient();
  const sessionChanged = useSessionChanged();
  const [keys] = useState(() => new IdempotencyKeys(account, undefined, 'series-plan-key'));
  const queryKey = seriesPlansKey(account);
  const refresh = () => client.invalidateQueries({ queryKey });
  return useMutation({
    mutationFn: (change: Change) => writePlan(account, keys, change),
    onSuccess: refresh,
    onError(error) {
      if (sessionChanged(error)) return;
      if (calendarAccessError(error)) {
        void refreshOwnMe(client, account);
        void client.resetQueries({ queryKey });
        return;
      }
      // An enqueue failure can follow a durable insert. The list exposes the
      // original request to its owner, even when this tab lost the response.
      void refresh();
      if (isApiError(error, 'VALIDATION_ERROR'))
        void client.invalidateQueries({ queryKey: ADMIN_CATEGORIES_KEY });
    },
  });
}

export type PlanWrite = ReturnType<typeof usePlanWrite>;
