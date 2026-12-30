'use client';
import {
  onlineManager,
  useInfiniteQuery,
  type QueryClient,
  type QueryKey,
} from '@tanstack/react-query';
import { api, unwrap, type AdminMarketMaker, type MarketMakerControlWrite } from '@/lib/api';
import { operationTimeDelta } from '@/lib/market-maker';
import { adminMarketMakerKey, consoleGenerationKey } from './use-admin-market-maker';
import { adminMarketKey } from './use-admin-markets';
import { makerMetricsKey, makerMetricsListKey, makerOverviewKey } from './use-market-maker-metrics';
import { treasuryBalanceKey } from './use-treasury';
export const CONTROL_KEY = ['admin', 'market-maker-controls'] as const;
export class MakerControlOffline extends Error {}

/** A control is only authorized at confirmation time. TanStack's
 * default network mode would postpone even a first attempt until reconnect. */
export function immediateMakerWrite<T, R>(send: (input: T) => Promise<R>) {
  return {
    networkMode: 'always' as const,
    retry: false,
    mutationFn: async (input: T) => {
      if (!onlineManager.isOnline() || globalThis.navigator?.onLine === false)
        throw new MakerControlOffline();
      return send(input);
    },
  };
}

export function currentMaker(old: AdminMarketMaker | undefined, fresh: AdminMarketMaker) {
  if (!old?.runtime || !fresh.runtime) return old?.runtime && !fresh.runtime ? old : fresh;
  const a = old.runtime;
  const b = fresh.runtime;
  if (BigInt(a.controlGeneration) > BigInt(b.controlGeneration)) return old;
  if (a.controlGeneration === b.controlGeneration) {
    if (BigInt(a.generation) > BigInt(b.generation) || a.updatedAt > b.updatedAt) return old;
    // A hold can change the operation without any change to the worker row.
    if (
      a.generation === b.generation &&
      a.updatedAt === b.updatedAt &&
      operationTimeDelta(old.operationAsOf, fresh.operationAsOf) > 0
    )
      return old;
  }
  return fresh;
}
export async function applyControlWrite(
  client: QueryClient,
  operator: string,
  fresh: MarketMakerControlWrite | AdminMarketMaker,
) {
  if (client.getQueryData<{ id: string }>(['me'])?.id !== operator) return false;
  const snapshot = 'execution' in fresh ? fresh.marketMaker : fresh;
  const action = 'execution' in fresh ? fresh.execution.action : 'trial';
  const generation = snapshot.runtime?.controlGeneration;
  if (generation) {
    client.setQueryData<string>(consoleGenerationKey(operator, snapshot.marketId), (previous) =>
      previous && BigInt(previous) > BigInt(generation) ? previous : generation,
    );
  }
  const changedReads: QueryKey[] = [
    makerMetricsKey(operator, snapshot.marketId),
    makerOverviewKey(operator),
    makerMetricsListKey(operator),
  ];
  if (action === 'settings' || action === 'increase')
    changedReads.push(adminMarketKey(snapshot.marketId));
  if (action === 'increase') changedReads.push(treasuryBalanceKey);
  await Promise.all([
    client.cancelQueries({ queryKey: [...CONTROL_KEY, operator] }),
    // A new console dialog owns its own uncached GET. Only replace the
    // ordinary detail snapshot below, never cancel that independent read.
    client.cancelQueries({ queryKey: adminMarketMakerKey(snapshot.marketId), exact: true }),
    ...changedReads.map((queryKey) => client.cancelQueries({ queryKey, exact: true })),
  ]);
  if (client.getQueryData<{ id: string }>(['me'])?.id !== operator) return false;
  const maker = currentMaker(
    client.getQueryData<AdminMarketMaker>(adminMarketMakerKey(snapshot.marketId)),
    snapshot,
  );
  client.setQueryData(adminMarketMakerKey(maker.marketId), maker);
  // Cancel the old GETs first; active views refresh, while unmounted views become stale.
  // Keep the authoritative control/maker response if any dependent refresh fails.
  for (const queryKey of changedReads) void client.invalidateQueries({ queryKey, exact: true });
  return true;
}
export function useMarketMakerControlHistory(operator: string | undefined, marketId: string) {
  return useInfiniteQuery({
    queryKey: [...CONTROL_KEY, operator, marketId, 'history'],
    enabled: !!operator,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      const { data, meta } = unwrap(
        await api.GET('/api/v1/admin/markets/{marketId}/market-maker/control-history', {
          params: { path: { marketId }, query: pageParam ? { cursor: pageParam } : {} },
          signal,
        }),
      );
      return { items: data, nextCursor: meta.nextCursor };
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}
