'use client';
import {
  onlineManager,
  useInfiniteQuery,
  useQuery,
  type InfiniteData,
  type QueryClient,
  type QueryKey,
} from '@tanstack/react-query';
import {
  api,
  unwrap,
  type AdminMarketMaker,
  type MarketMakerControlRequest,
  type MarketMakerControlWrite,
} from '@/lib/api';
import { operationTimeDelta } from '@/lib/market-maker';
import { adminMarketMakerKey, consoleGenerationKey } from './use-admin-market-maker';
import { adminMarketKey } from './use-admin-markets';
import { makerMetricsKey, makerMetricsListKey, makerOverviewKey } from './use-market-maker-metrics';
import { treasuryBalanceKey } from './use-treasury';
export const CONTROL_KEY = ['admin', 'market-maker-controls'] as const;
export class MakerControlOffline extends Error {}

/** A stop or restart is only authorized at confirmation time. TanStack's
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

export const controlDetailKey = (operator: string | undefined, marketId: string, id: string) =>
  [...CONTROL_KEY, operator, marketId, 'detail', id] as const;
type Pages = InfiniteData<
  { items: MarketMakerControlRequest[]; nextCursor: string | null },
  string | undefined
>;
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
  // Only the committed execution changes assets/configuration. Pending/cleanup responses
  // must not refresh economic reads, even when a cached request is already approved.
  const snapshot = 'request' in fresh ? fresh.marketMaker : fresh;
  const action = !('request' in fresh)
    ? 'trial'
    : fresh.request.status === 'approved'
      ? fresh.request.execution?.action
      : undefined;
  const generation = snapshot.runtime?.controlGeneration;
  if (action && generation) {
    client.setQueryData<string>(consoleGenerationKey(operator, snapshot.marketId), (previous) =>
      previous && BigInt(previous) > BigInt(generation) ? previous : generation,
    );
  }
  const changedReads: QueryKey[] = action
    ? [
        makerMetricsKey(operator, snapshot.marketId),
        makerOverviewKey(operator),
        makerMetricsListKey(operator),
      ]
    : [];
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
  // A trial is a single-operator action with no two-operator request row.
  if ('request' in fresh) applyRequest(client, operator, fresh, maker);
  // Cancel the old GETs first; active views refresh, while unmounted views become stale.
  // Keep the authoritative control/maker response if any dependent refresh fails.
  for (const queryKey of changedReads) void client.invalidateQueries({ queryKey, exact: true });
  return true;
}
function applyRequest(
  client: QueryClient,
  operator: string,
  fresh: MarketMakerControlWrite,
  maker: AdminMarketMaker,
) {
  const key = controlDetailKey(operator, fresh.request.marketId, fresh.request.id);
  const old = client.getQueryData<MarketMakerControlWrite>(key);
  let request =
    old && old.request.status !== 'pending' && fresh.request.status === 'pending'
      ? old.request
      : fresh.request;
  for (const query of client.getQueryCache().findAll({ queryKey: [...CONTROL_KEY, operator] })) {
    if (query.queryKey[4] !== 'list') continue;
    const prior = (query.state.data as Pages | undefined)?.pages
      .flatMap((page) => page.items)
      .find((row) => row.id === request.id);
    if (prior && prior.status !== 'pending' && request.status === 'pending') request = prior;
  }
  client.setQueryData(key, { request, marketMaker: maker });
  for (const query of client.getQueryCache().findAll({ queryKey: [...CONTROL_KEY, operator] })) {
    if (query.queryKey[4] !== 'list') continue;
    const marketId = query.queryKey[3];
    if (marketId && marketId !== request.marketId) continue;
    const all = query.queryKey[5] === true;
    client.setQueryData<Pages>(query.queryKey, (oldPages) => {
      if (!oldPages?.pages[0]) return oldPages;
      let found = false;
      const pages = oldPages.pages.map((page) => ({
        ...page,
        items: page.items.flatMap((row) => {
          if (row.id !== request.id) return [row];
          if (found) return [];
          found = true;
          const r = row.status !== 'pending' && request.status === 'pending' ? row : request;
          return all || r.status === 'pending' ? [r] : [];
        }),
      }));
      if (!found && (all || request.status === 'pending'))
        pages[0] = { ...pages[0]!, items: [request, ...pages[0]!.items] };
      return { ...oldPages, pages };
    });
  }
}
export function useMarketMakerControlRequests(
  operator: string | undefined,
  marketId: string | undefined,
  all: boolean,
) {
  return useInfiniteQuery({
    queryKey: [...CONTROL_KEY, operator, marketId, 'list', all],
    enabled: !!operator,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      const query = {
        status: all ? ('all' as const) : ('pending' as const),
        ...(pageParam ? { cursor: pageParam } : {}),
      };
      const response = marketId
        ? await api.GET('/api/v1/admin/markets/{marketId}/market-maker/control-requests', {
            params: { path: { marketId }, query },
            signal,
          })
        : await api.GET('/api/v1/admin/market-maker/control-requests', {
            params: { query },
            signal,
          });
      const { data, meta } = unwrap(response);
      return { items: data, nextCursor: meta.nextCursor };
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}
export function useMarketMakerControl(
  operator: string | undefined,
  marketId: string,
  requestId: string,
) {
  return useQuery({
    queryKey: controlDetailKey(operator, marketId, requestId),
    enabled: !!operator,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET(
          '/api/v1/admin/markets/{marketId}/market-maker/control-requests/{requestId}',
          { params: { path: { marketId, requestId } }, signal },
        ),
      ).data,
  });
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
