'use client';
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  ResumeAllMarketMakersBody,
  ResumeAllMarketMakersResult,
  StopAllMarketMakersBody,
  StopAllMarketMakersResult,
} from '@buddha/shared';
import { api, isApiError, unwrap } from '@/lib/api';
import { isAccessRefusal } from '@/lib/query-client';
import { ADMIN_MARKET_MAKER_KEY, MARKET_MAKER_METRICS_KEY } from './use-admin-market-maker';
import { ADMIN_RELEASE_SETTINGS_KEY } from './use-admin-release-settings';
import { CONTROL_KEY, immediateMakerWrite, MakerControlOffline } from './use-market-maker-controls';
import { ME_QUERY_KEY } from './use-me';
import { useSessionChanged } from './use-session-changed';

/** One admin's write over every bot: the stop, or its end. */
function allMakersOptions<Body extends { expectedAccountId: string }, Result>(
  client: QueryClient,
  send: (body: Body) => Promise<Result>,
  done: (result: Result) => void,
  sessionChanged: (error: unknown) => boolean,
  mismatch: () => void,
  onAccessDenied?: () => void,
) {
  const current = (operator: string) =>
    client.getQueryData<{ id: string }>(ME_QUERY_KEY)?.id === operator;
  // Cancel earlier reads first, even when the response was lost after commit.
  async function refresh(operator: string) {
    if (!current(operator)) return false;
    const affected = [
      ADMIN_RELEASE_SETTINGS_KEY,
      ADMIN_MARKET_MAKER_KEY,
      [...CONTROL_KEY, operator],
      [...MARKET_MAKER_METRICS_KEY, operator],
    ];
    await Promise.all(affected.map((queryKey) => client.cancelQueries({ queryKey })));
    if (!current(operator)) return false;
    for (const queryKey of affected) void client.invalidateQueries({ queryKey });
    return true;
  }
  return {
    ...immediateMakerWrite(send),
    onSuccess: async (result: Result, { expectedAccountId: operator }: Body) => {
      if ((await refresh(operator)) && current(operator)) done(result);
    },
    onError: async (error: unknown, { expectedAccountId }: Body) => {
      if (isAccessRefusal(error)) onAccessDenied?.();
      if (!current(expectedAccountId) || error instanceof MakerControlOffline) return;
      if (sessionChanged(error)) return mismatch();
      // A refused restart too: the bots were stopped or restarted since the screen read it.
      if (
        !isApiError(error) ||
        !error.enveloped ||
        error.status >= 500 ||
        isApiError(error, 'MARKET_MAKER_CONTROL_NOT_ALLOWED')
      )
        await refresh(expectedAccountId);
    },
  };
}

export function stopAllOptions(
  client: QueryClient,
  done: (result: StopAllMarketMakersResult) => void,
  sessionChanged: (error: unknown) => boolean,
  mismatch: () => void,
  onAccessDenied?: () => void,
) {
  return allMakersOptions(
    client,
    async (body: StopAllMarketMakersBody) =>
      unwrap(await api.POST('/api/v1/admin/market-makers/stop-all', { body })).data,
    done,
    sessionChanged,
    mismatch,
    onAccessDenied,
  );
}

export function resumeAllOptions(
  client: QueryClient,
  done: (result: ResumeAllMarketMakersResult) => void,
  sessionChanged: (error: unknown) => boolean,
  mismatch: () => void,
  onAccessDenied?: () => void,
) {
  return allMakersOptions(
    client,
    async (body: ResumeAllMarketMakersBody) =>
      unwrap(await api.POST('/api/v1/admin/market-makers/resume-all', { body })).data,
    done,
    sessionChanged,
    mismatch,
    onAccessDenied,
  );
}

export function useStopAllMarketMakers(
  done: (result: StopAllMarketMakersResult) => void,
  mismatch: () => void,
  onAccessDenied?: () => void,
) {
  const client = useQueryClient();
  const sessionChanged = useSessionChanged();
  return useMutation(stopAllOptions(client, done, sessionChanged, mismatch, onAccessDenied));
}

export function useResumeAllMarketMakers(
  done: (result: ResumeAllMarketMakersResult) => void,
  mismatch: () => void,
  onAccessDenied?: () => void,
) {
  const client = useQueryClient();
  const sessionChanged = useSessionChanged();
  return useMutation(resumeAllOptions(client, done, sessionChanged, mismatch, onAccessDenied));
}
