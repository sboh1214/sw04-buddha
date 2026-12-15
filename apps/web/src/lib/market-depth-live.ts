import {
  FILLS_RECENT_LIMIT,
  REALTIME_ROOMS_MAX,
  type MarketBookEvent,
  type MarketTradeEvent,
} from '@buddha/shared';
import { type QueryClient, type QueryKey } from '@tanstack/react-query';
import { type Fill, type MarketSummary, type OrderBook } from './api';
import { marketBookKey, marketFillsKey } from './market-keys';
import { applyToPages, type MarketPages } from './market-live';

/** Rejoining a room can miss changes, even inside staleTime. A second panel watching
 * the same live query shares its current read. TanStack adds the observer before this check. */
export function readOnFirstMount(query: { getObserversCount(): number }) {
  return query.getObserversCount() <= 1 ? ('always' as const) : false;
}

/** The gateway serializes complete books by market. The trigger and post-commit
 * timestamps don't order those reads. Cancel synchronously before writing so an
 * older GET, including the first one, cannot land on top of a later snapshot. */
export function applyBookSnapshot(client: QueryClient, event: MarketBookEvent) {
  if (!event.snapshot || event.snapshot.marketId !== event.marketId) return;
  const queryKey = marketBookKey(event.marketId);
  const query = client.getQueryCache().find({ queryKey, exact: true });
  if (!query?.isActive()) {
    query?.invalidate();
    return;
  }
  if (query.state.fetchStatus !== 'idle') void client.cancelQueries({ queryKey, exact: true });
  client.setQueryData<OrderBook>(queryKey, event.snapshot);
}

type CardBook = Pick<MarketSummary, 'bestAsks'> & {
  statusEventId?: MarketSummary['statusEventId'];
};
const pendingCardBooks = new WeakMap<Promise<unknown>, Map<string, CardBook>>();

/** Only the two executable asks belong on a card. The last fill, participants,
 * pagination, sort order and private queries have independent ownership. */
function patchCard(row: MarketSummary, book?: CardBook): MarketSummary | undefined {
  if (!book || row.status !== 'open') return;
  if (book.statusEventId !== undefined && row.statusEventId !== book.statusEventId) return;
  const asks = book.bestAsks;
  if (row.bestAsks?.yes === asks?.yes && row.bestAsks?.no === asks?.no) return;
  return { ...row, bestAsks: asks };
}

export function applyCardBookSnapshot(
  client: QueryClient,
  event: MarketBookEvent,
  roots: readonly QueryKey[],
) {
  const { marketId, snapshot } = event;
  if (!snapshot || snapshot.marketId !== marketId) return;
  const yes = snapshot.contracts.find((c) => c.outcome === 'YES');
  const no = snapshot.contracts.find((c) => c.outcome === 'NO');
  if (!yes || !no) return;
  const bestAsks =
    snapshot.marketRejectReason === null ? { yes: yes.bestAskCoin, no: no.bestAskCoin } : undefined;
  const cache = client.getQueryCache();
  for (const queryKey of roots) {
    for (const query of cache.findAll({ queryKey, type: 'active' })) {
      const update: CardBook = { bestAsks };
      const data = applyToPages(query.state.data as MarketPages | undefined, (row) => {
        if (row.id !== marketId) return;
        update.statusEventId = row.statusEventId;
        return patchCard(row, update);
      });
      // A book cannot clear a failed page's warning or renew the whole list's staleTime.
      if (data) query.setState({ data });

      // An overlapping list GET must still deliver its membership, page cursors
      // and other rows. Replay just the last asks per market when that read lands.
      const read = query.promise;
      if (!read || query.state.fetchStatus !== 'fetching') continue;
      const pending = pendingCardBooks.get(read);
      const batch = pending ?? new Map<string, CardBook>();
      batch.delete(marketId);
      batch.set(marketId, update);
      if (batch.size > REALTIME_ROOMS_MAX) batch.delete(batch.keys().next().value!);
      if (pending) continue;
      pendingCardBooks.set(read, batch);
      void read.then(
        () => {
          pendingCardBooks.delete(read);
          // TanStack releases the settled promise. A different one belongs
          // to a subsequent fetch, and a removed query must stay removed.
          if (
            (query.promise && query.promise !== read) ||
            cache.get(query.queryHash) !== query ||
            !query.isActive()
          )
            return;
          // A page that withholds trading (e.g. a ledger hold) takes priority
          // over a concurrent snapshot with no comparable read watermark.
          const next = applyToPages(query.state.data as MarketPages | undefined, (row) =>
            row.bestAsks ? patchCard(row, batch.get(row.id)) : undefined,
          );
          if (next) query.setState({ data: next });
        },
        () => pendingCardBooks.delete(read),
      );
    }
  }
}

// GET /markets/:id/fills orders by createdAt DESC, numeric id DESC. IDs are
// decimal strings that can exceed MAX_SAFE_INTEGER. Fills are immutable, so a
// reconnect can supply missing rows while trades continue to arrive.
export function joinRecentFills(held: Fill[] | undefined, incoming: Fill[]): Fill[] {
  const rows = new Map<string, Fill>();
  for (const row of held ?? []) rows.set(row.id, row);
  for (const row of incoming) rows.set(row.id, row);
  const next = [...rows.values()]
    .sort(
      (a, b) =>
        Date.parse(b.createdAt) - Date.parse(a.createdAt) ||
        b.id.length - a.id.length ||
        b.id.localeCompare(a.id),
    )
    .slice(0, FILLS_RECENT_LIMIT);
  return held && held.length === next.length && held.every((row, i) => row.id === next[i]?.id)
    ? held
    : next;
}

// Keep at most one page per first read. A failed or cancelled read cannot
// populate a new cache entry or publish a partial list as a complete history.
const pending = new WeakMap<Promise<unknown>, Fill[]>();
const deliveries = new WeakMap<object, number>();

export function deliveredFills(query: object) {
  return deliveries.get(query) ?? 0;
}

export function applyRecentFill(client: QueryClient, event: MarketTradeEvent) {
  const queryKey = marketFillsKey(event.marketId);
  const query = client.getQueryCache().find<Fill[]>({ queryKey, exact: true });
  if (!query?.isActive()) {
    query?.invalidate();
    return;
  }
  const fill: Fill = {
    id: event.fillId,
    outcome: event.outcome,
    priceCoin: event.priceCoin,
    yesPriceCoin: event.yesPriceCoin,
    qty: event.qty,
    amountCoin: event.amountCoin,
    createdAt: event.ts,
  };
  const apply = (rows: Fill[]) => {
    const held = query.state.data;
    if (!held || !query.isActive()) return;
    const next = joinRecentFills(held, rows);
    if (next === held) return;
    const added = next.filter((row) => !held.some((prior) => prior.id === row.id)).length;
    deliveries.set(query, deliveredFills(query) + added);
    // A trade cannot repair a failed resync. Keep the stale warning and retry action.
    if (query.state.status === 'error') query.setState({ data: next });
    else client.setQueryData(queryKey, next);
  };
  if (query.state.data !== undefined) {
    apply([fill]);
    return;
  }
  const promise = query.promise;
  if (!promise || query.state.fetchStatus !== 'fetching') return;
  const batch = pending.get(promise);
  pending.set(promise, joinRecentFills(batch, [fill]));
  if (batch) return;
  void promise.then(
    () => {
      const rows = pending.get(promise);
      pending.delete(promise);
      if (rows && client.getQueryCache().get(query.queryHash) === query) apply(rows);
    },
    () => pending.delete(promise),
  );
}
