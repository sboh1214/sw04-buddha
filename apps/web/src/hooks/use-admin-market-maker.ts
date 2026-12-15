'use client';

import { queryOptions, skipToken, useQuery, type QueryClient } from '@tanstack/react-query';
import { api, unwrap } from '@/lib/api';
import { isAccessRefusal } from '@/lib/query-client';

export const ADMIN_MARKET_MAKER_KEY = ['admin', 'market-maker'] as const;
export const adminMarketMakerKey = (id: string) => [...ADMIN_MARKET_MAKER_KEY, id] as const;

/** Private observations only, with visible-page polling for worker progress. */
export const consoleMakerKey = (id: string, operator: string) =>
  [...adminMarketMakerKey(id), 'console', operator] as const;

// The dialog has gcTime zero and a write can finish after it unmounts.
// Keep only the operator's refusal until an explicit access check succeeds.
export const consoleAccessKey = (operator: string | undefined) =>
  ['admin', 'market-maker-console-access', operator] as const;
type ConsoleAccess = { denied: boolean; revision: number };
export function useConsoleAccess(operator: string | undefined) {
  return useQuery<ConsoleAccess>({
    queryKey: consoleAccessKey(operator),
    queryFn: skipToken,
    gcTime: Infinity,
  }).data;
}

export function denyConsoleAccess(client: QueryClient, operator: string) {
  client.setQueryData<ConsoleAccess>(consoleAccessKey(operator), (previous) => ({
    denied: true,
    revision: (previous?.revision ?? 0) + 1,
  }));
}

export function restoreConsoleAccess(
  client: QueryClient,
  operator: string,
  checked: ConsoleAccess | undefined,
) {
  // A newer refusal supersedes even three successful in-flight retries.
  const key = consoleAccessKey(operator);
  if (client.getQueryData(key) !== checked) return false;
  if (checked?.denied) client.setQueryData(key, { ...checked, denied: false });
  return true;
}

export function adminMakerOptions(id: string, consoleOperator?: string) {
  return queryOptions({
    queryKey: consoleOperator ? consoleMakerKey(id, consoleOperator) : adminMarketMakerKey(id),
    enabled: !!id,
    // Inline controls require a fresh operator-specific read after every click.
    ...(consoleOperator && { refetchOnMount: 'always' as const, staleTime: 0, gcTime: 0 }),
    queryFn: async ({ signal, client }) => {
      try {
        return unwrap(
          await api.GET('/api/v1/admin/markets/{id}/market-maker', {
            params: { path: { id } },
            signal,
          }),
        ).data;
      } catch (error) {
        if (consoleOperator && !signal.aborted && isAccessRefusal(error))
          denyConsoleAccess(client, consoleOperator);
        throw error;
      }
    },
    refetchInterval: 10_000,
  });
}

export function useAdminMarketMaker(id: string, consoleOperator?: string) {
  return useQuery(adminMakerOptions(id, consoleOperator));
}
