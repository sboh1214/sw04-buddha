'use client';

import {
  queryOptions,
  skipToken,
  useQuery,
  type QueryClient,
  type QueryKey,
  type RefetchOptions,
} from '@tanstack/react-query';
import { api, unwrap } from '@/lib/api';
import { isAccessRefusal } from '@/lib/query-client';

export const ADMIN_MARKET_MAKER_KEY = ['admin', 'market-maker'] as const;
export const adminMarketMakerKey = (id: string) => [...ADMIN_MARKET_MAKER_KEY, id] as const;
/**
 * The bot's figures (use-market-maker-metrics.ts), every market's and the overview. Here, as a write
 * to a market refreshes them from a module the member screens import too.
 */
export const MARKET_MAKER_METRICS_KEY = ['admin', 'market-maker-metrics'] as const;

/** Private observations only, with visible-page polling for worker progress. */
export const consoleMakerKey = (id: string, operator: string) =>
  [...adminMarketMakerKey(id), 'console', operator] as const;

// Separate from the dialog's GET. An acknowledgement must neither cancel that
// read nor count as its success, even when both see the same control generation.
export const consoleGenerationKey = (operator: string, id: string) =>
  ['admin', 'market-maker-console-generation', operator, id] as const;
export function useConsoleGeneration(operator: string, id: string) {
  return useQuery<string>({
    queryKey: consoleGenerationKey(operator, id),
    queryFn: skipToken,
  }).data;
}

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

/** The observer can resolve with its previous success on cancellation, even
 * with throwOnError. Only the new fetch's own promise proves completion. */
export async function freshConsoleRead<T>(
  client: QueryClient,
  queryKey: QueryKey,
  refetch: (options: RefetchOptions) => Promise<T>,
) {
  const query = client.getQueryCache().find({ queryKey, exact: true });
  if (query?.state.fetchStatus !== 'idle') return undefined;
  const result = refetch({ throwOnError: true, cancelRefetch: false });
  const request = query.promise;
  const [observed] = await Promise.all([result, request]);
  if (request && query === client.getQueryCache().find({ queryKey, exact: true })) return observed;
  return undefined;
}

export async function consoleRead<T>(
  client: QueryClient,
  operator: string | undefined,
  signal: AbortSignal,
  read: () => Promise<T>,
) {
  try {
    return await read();
  } catch (error) {
    if (operator && !signal.aborted && isAccessRefusal(error)) denyConsoleAccess(client, operator);
    throw error;
  }
}

export function adminMakerOptions(id: string, consoleOperator?: string) {
  return queryOptions({
    queryKey: consoleOperator ? consoleMakerKey(id, consoleOperator) : adminMarketMakerKey(id),
    enabled: !!id,
    // Inline controls require a fresh operator-specific read after every click.
    ...(consoleOperator && { refetchOnMount: 'always' as const, staleTime: 0, gcTime: 0 }),
    queryFn: ({ signal, client }) =>
      consoleRead(
        client,
        consoleOperator,
        signal,
        async () =>
          unwrap(
            await api.GET('/api/v1/admin/markets/{id}/market-maker', {
              params: { path: { id } },
              signal,
            }),
          ).data,
      ),
    refetchInterval: 10_000,
  });
}

export function useAdminMarketMaker(id: string, consoleOperator?: string) {
  return useQuery(adminMakerOptions(id, consoleOperator));
}
