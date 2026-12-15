import { MARKET_IDS_MAX } from '@buddha/shared';
import type { NotifyOnChangeProps, QueryClient, QueryFunctionContext } from '@tanstack/react-query';
import { api, isApiError, isForAnotherAccount, unwrap, type WatchState } from './api';
import { cardWatchKey } from './market-keys';

/** An omitted id may no longer be public. It is distinct from a known, empty star. */
export type CardWatch = Pick<WatchState, 'watched'> | null;

interface Pending {
  id: string;
  signal: AbortSignal;
  resolve: (state: CardWatch) => void;
  reject: (error: unknown) => void;
}

// React Query owns each card's actual state, cancellation and lifetime. Share only
// this turn's network trip, never its result, across distinct cards of one account.
const queues = new WeakMap<QueryClient, Map<string, Pending[]>>();

async function read(requests: Pending[], expectedAccountId: string, onSessionChanged: () => void) {
  try {
    const ids = requests.map(({ id }) => id);
    const { data } = unwrap(
      await api.GET('/api/v1/me/watchlist/states', {
        params: { query: { ids, expectedAccountId } },
      }),
    );
    const result = new Map(data.items.map(({ marketId, watched }) => [marketId, { watched }]));
    for (const request of requests) request.resolve(result.get(request.id) ?? null);
  } catch (error) {
    for (const request of requests) request.reject(error);
    if (
      (isForAnotherAccount(error) || isApiError(error, 'UNAUTHENTICATED')) &&
      requests.some(({ signal }) => !signal.aborted)
    )
      onSessionChanged();
  }
}

export function cardWatchQueryOptions(
  marketId: string,
  accountId: string | undefined,
  onSessionChanged: () => void,
) {
  const id = marketId.toLowerCase();
  return {
    queryKey: cardWatchKey(id, accountId),
    enabled: accountId !== undefined,
    // A denied re-read can retain identical data. Wake the observer for that
    // error and for its recovery as well, so readRefusal can gate the star.
    notifyOnChangeProps: ['data', 'isFetched', 'error'] satisfies NotifyOnChangeProps,
    queryFn: ({ client, signal }: QueryFunctionContext) =>
      new Promise<CardWatch>((resolve, reject) => {
        if (accountId === undefined) return resolve(null);
        const queue = queues.get(client) ?? new Map<string, Pending[]>();
        queues.set(client, queue);
        const request = { id, signal, resolve, reject };
        const batch = queue.get(accountId);
        if (batch) {
          batch.push(request);
          return;
        }
        const pending = [request];
        queue.set(accountId, pending);
        setTimeout(() => {
          queue.delete(accountId);
          const active: Pending[] = [];
          for (const item of pending) {
            if (item.signal.aborted) item.resolve(null);
            else active.push(item);
          }
          for (let i = 0; i < active.length; i += MARKET_IDS_MAX) {
            void read(active.slice(i, i + MARKET_IDS_MAX), accountId, onSessionChanged);
          }
        }, 0);
      }),
  };
}
