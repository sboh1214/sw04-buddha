'use client';
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { StopAllMarketMakersBody, StopAllMarketMakersResult } from '@buddha/shared';
import { api, unwrap } from '@/lib/api';
import { ADMIN_MARKET_MAKER_KEY } from './use-admin-market-maker';
import { ADMIN_RELEASE_SETTINGS_KEY } from './use-admin-release-settings';
import { CONTROL_KEY } from './use-market-maker-controls';
import { MARKET_MAKER_METRICS_KEY } from './use-market-maker-metrics';
import { ME_QUERY_KEY } from './use-me';
import { useSessionChanged } from './use-session-changed';

export function stopAllOptions(
  client: QueryClient,
  done: (result: StopAllMarketMakersResult) => void,
  sessionChanged: (error: unknown) => boolean,
  mismatch: () => void,
) {
  const current = (operator: string) =>
    client.getQueryData<{ id: string }>(ME_QUERY_KEY)?.id === operator;
  return {
    retry: false,
    mutationFn: async (body: StopAllMarketMakersBody) =>
      unwrap(await api.POST('/api/v1/admin/market-makers/stop-all', { body })).data,
    onSuccess: async (
      result: StopAllMarketMakersResult,
      { expectedAccountId: operator }: StopAllMarketMakersBody,
    ) => {
      if (!current(operator)) return;
      // A global stop changes one setting and can clear quotes in every market.
      const affected = [
        ADMIN_RELEASE_SETTINGS_KEY,
        ADMIN_MARKET_MAKER_KEY,
        [...CONTROL_KEY, operator],
        [...MARKET_MAKER_METRICS_KEY, operator],
      ];
      await Promise.all(affected.map((queryKey) => client.cancelQueries({ queryKey })));
      if (!current(operator)) return;
      for (const queryKey of affected) void client.invalidateQueries({ queryKey });
      done(result);
    },
    onError: (error: unknown, { expectedAccountId }: StopAllMarketMakersBody) => {
      if (current(expectedAccountId) && sessionChanged(error)) mismatch();
    },
  };
}
export function useStopAllMarketMakers(
  done: (result: StopAllMarketMakersResult) => void,
  mismatch: () => void,
) {
  const client = useQueryClient();
  const sessionChanged = useSessionChanged();
  return useMutation(stopAllOptions(client, done, sessionChanged, mismatch));
}
