'use client';

import {
  focusManager,
  onlineManager,
  type QueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import { useLiveConnection } from '@/components/realtime/connection';
import type { Market, OrderBook } from '@/lib/api';
import { marketBookKey, marketKey } from '@/lib/market-keys';
import { observeResnapshot, resnapshotPending } from '@/lib/query-client';

/** Silence actionable guidance when the cached depth might have missed changes.
 * The table and its own reconnect/refresh behavior remain independent. */
export function bookHintActive(client: QueryClient, marketId: string, connected: boolean) {
  return (
    connected &&
    onlineManager.isOnline() &&
    focusManager.isFocused() &&
    !resnapshotPending(client, marketBookKey(marketId))
  );
}

// A socket snapshot accepted after a failed refresh restores success but
// leaves TanStack's historical failureCount in place. Check the current state.
export function bookHintFresh(
  client: QueryClient,
  marketId: string,
  market: Pick<Market, 'id' | 'status' | 'publicReadRejected'> | undefined,
  query: Pick<UseQueryResult<OrderBook>, 'status' | 'fetchStatus' | 'data'>,
  marketPending: boolean,
) {
  // A reconnect refreshes the market and the book independently. The cache
  // may start fetching before the detail observer has rendered that change.
  const detail = client.getQueryState(marketKey(marketId));
  return (
    !marketPending &&
    market?.status === 'open' &&
    !market.publicReadRejected &&
    market.id === marketId &&
    detail?.status === 'success' &&
    detail.fetchStatus === 'idle' &&
    query.status === 'success' &&
    query.fetchStatus === 'idle' &&
    query.data?.marketId === marketId &&
    query.data.marketRejectReason === null
  );
}

/** A single gate for the visible book and the modal, using the same depth. */
export function useBookHintReady(
  client: QueryClient,
  marketId: string,
  market: Market | undefined,
  query: UseQueryResult<OrderBook>,
  marketPending: boolean,
) {
  const connected = useLiveConnection() !== null;
  const subscribe = useCallback(
    (notify: () => void) => {
      const network = onlineManager.subscribe(notify);
      const visibility = focusManager.subscribe(notify);
      const recovery = observeResnapshot(client, notify);
      return () => {
        network();
        visibility();
        recovery();
      };
    },
    [client],
  );
  const active = useSyncExternalStore(
    subscribe,
    () => bookHintActive(client, marketId, connected),
    () => false,
  );
  return active && bookHintFresh(client, marketId, market, query, marketPending);
}
