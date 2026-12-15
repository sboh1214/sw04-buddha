import {
  FILLS_RECENT_LIMIT,
  type MarketBookEvent,
  type MarketTradeEvent,
  isPreCloseMarketStatus,
} from '@buddha/shared';
import { type QueryClient, type Query, hashKey, replaceEqualDeep } from '@tanstack/react-query';
import { type Fill, type Market, type OrderBook } from './api';
import {
  MARKET_BOOK_KEY,
  MARKET_KEY,
  marketBookKey,
  marketFillsKey,
  marketKey,
} from './market-keys';

/** Rejoining a room can miss changes, even inside staleTime. A second panel watching
 * the same live query shares its current read. TanStack adds the observer before this check. */
export function readOnFirstMount(query: { getObserversCount(): number }) {
  return query.getObserversCount() <= 1 ? ('always' as const) : false;
}

// Per query, so a remount, another panel and a retry share the same
// ordering decisions. Eviction also forgets every outstanding obligation.
interface BookState {
  reading?: { version: number; closeAt: string | undefined; equalDelivery?: OrderBook };
  live?: boolean;
  publishing?: OrderBook;
  closingAt?: string;
  beforeClose?: Promise<unknown> | undefined;
  correction?: { serverAt: number; observedAt: number };
  waitingForOpen?: boolean;
}
const books = new WeakMap<object, BookState>();
function stateFor(query: object) {
  let state = books.get(query);
  if (!state) {
    state = {};
    books.set(query, state);
  }
  return state;
}

function findBook(client: QueryClient, marketId: string) {
  return client.getQueryCache().get<OrderBook>(hashKey(marketBookKey(marketId)));
}

export function noteBookClose(client: QueryClient, marketId: string, closeAt: string) {
  const query = findBook(client, marketId);
  if (!query) return;
  const state = stateFor(query);
  state.closingAt = closeAt;
  // A GET already in flight cannot tell us the local timer fired early.
  state.beforeClose = query.state.fetchStatus === 'idle' ? undefined : query.promise;
}

/** The corrected clock stays fixed across subsequent socket deliveries. */
export function bookClockCorrection(client: QueryClient, marketId: string) {
  const query = findBook(client, marketId);
  return query && books.get(query)?.correction;
}

// A GET in flight when the conflict occurred cannot settle it. Keep one
// trailing recovery per query, with the same minimum interval as book signals.
// Never read on behalf of an evicted query or an inactive panel.
const recoveries = new WeakMap<
  object,
  { queued: boolean; next: number; pending?: Promise<unknown> }
>();
const RECOVERY_INTERVAL_MS = 3_000;
function reconcile<T>(client: QueryClient, query: Query<T>, needed?: () => boolean) {
  const cadence = recoveries.get(query) ?? { queued: false, next: 0 };
  // Remember which read predates the *latest* request, including one that
  // arrived after the timer was armed. A different, later GET covers it.
  if (query.state.fetchStatus !== 'idle' && query.promise) cadence.pending = query.promise;
  else delete cadence.pending;
  if (cadence.queued) return;
  recoveries.set(query, cadence);
  cadence.queued = true;
  const read = () => {
    cadence.queued = false;
    if (
      client.getQueryCache().get(query.queryHash) !== query ||
      !query.isActive() ||
      (needed && !needed())
    )
      return;
    // A reconnect may have started while the timer was running. It may
    // predate the last coalesced conflict. Keep the trailing obligation.
    if (query.state.fetchStatus !== 'idle') {
      const pending = query.promise;
      if (pending && pending === cadence.pending) {
        cadence.queued = true;
        void pending.then(read, read);
      }
      return;
    }
    const now = performance.now();
    if (now < cadence.next) {
      cadence.queued = true;
      setTimeout(read, Math.ceil(cadence.next - now));
      return;
    }
    cadence.next = now + RECOVERY_INTERVAL_MS;
    void client.refetchQueries({ queryKey: query.queryKey, exact: true }, { cancelRefetch: false });
  };
  const prior = query.state.fetchStatus === 'fetching' && query.promise;
  if (prior) void prior.then(read, read);
  else if (needed) read();
  else queueMicrotask(read);
}

export function observeBooks(client: QueryClient) {
  client.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated') return;
    const { query, action } = event;
    const [root, id] = query.queryKey as readonly unknown[];
    if (root === MARKET_BOOK_KEY[0] && action.type === 'fetch' && typeof id === 'string') {
      stateFor(query).reading = {
        version: query.state.dataUpdateCount,
        closeAt: client.getQueryData<Market>(marketKey(id))?.closeAt,
      };
    }
    if (root !== MARKET_KEY[0] || action.type !== 'success') return;
    const market = query.state.data as Market;
    if (!market.id || market.status !== 'open') return;
    const depth = findBook(client, market.id);
    const state = depth && books.get(depth);
    if (!depth || !state || (state.closingAt && state.closingAt === market.closeAt)) return;
    // The market and book reconnect independently. A delayed open or an
    // approved extension can make a previously blocked snapshot usable.
    if (!state.waitingForOpen && !state.closingAt) return;
    state.waitingForOpen = false;
    delete state.closingAt;
    delete state.beforeClose;
    if (depth.isActive()) reconcile(client, depth);
    else depth.invalidate();
  });
}

/** The snapshot is taken somewhere inside [readStartedAt, asOf]. Clock
 * samples at the end of two overlapping reads do not tell which saw the
 * commit. Serial gateway deliveries need no extra GET, nor do serial REST
 * reads. A GET begun after the held socket update is also authoritative,
 * even on millisecond ties and from a server without either clock. */
export function joinBook(
  held: OrderBook | undefined,
  incoming: OrderBook,
  client: QueryClient,
  live = false,
): OrderBook {
  const query = findBook(client, incoming.marketId);
  if (!query) return incoming;
  const state = stateFor(query);
  if (state.publishing === incoming) return incoming;

  if (
    held &&
    incoming.asOf &&
    held.readStartedAt &&
    Date.parse(incoming.asOf) < Date.parse(held.readStartedAt)
  )
    return held;
  const market = client.getQueryData<Market>(marketKey(incoming.marketId));
  const reading = !live && query.state.fetchStatus === 'fetching' ? state.reading : undefined;
  if (held) {
    const unchanged = reading?.version === query.state.dataUpdateCount;
    const delivery = unchanged ? reading?.equalDelivery : undefined;
    const bound = delivery || held;
    if (
      delivery?.readStartedAt &&
      incoming.asOf &&
      Date.parse(incoming.asOf) < Date.parse(delivery.readStartedAt)
    )
      return held;
    const freshRead = unchanged && !delivery;
    const newer =
      bound.asOf &&
      incoming.readStartedAt &&
      Date.parse(incoming.readStartedAt) > Date.parse(bound.asOf);
    if (!freshRead && !newer) {
      const crossSource = Boolean(state.live || delivery) !== live;
      const complete = incoming.readStartedAt && bound.readStartedAt;
      if (crossSource) {
        // Identical levels do not prove order. Keep the original window and
        // source so a later delivery cannot use this tie as an ordering bound.
        if (
          held.marketRejectReason === incoming.marketRejectReason &&
          replaceEqualDeep(held.contracts, incoming.contracts) === held.contracts
        ) {
          // The levels stayed equal, but a pending GET must still be ordered
          // against this delivery, independently of the held REST window.
          if (live && query.state.fetchStatus === 'fetching' && state.reading)
            state.reading.equalDelivery = incoming;
          return held;
        }
        reconcile(client, query);
        // A legacy REST server might be missing one or both bounds. A
        // subsequent read can settle that race, just like a complete tie.
        if (
          incoming.marketRejectReason !== 'closed' &&
          (complete ||
            !live ||
            (held.asOf && (!incoming.asOf || Date.parse(incoming.asOf) < Date.parse(held.asOf))))
        )
          return held;
      }
    }
    if (
      held.marketRejectReason === 'closed' &&
      incoming.marketRejectReason !== 'closed' &&
      (market
        ? !isPreCloseMarketStatus(market.status) ||
          (state.closingAt && state.closingAt === market.closeAt)
        : !freshRead && !newer)
    )
      return held;
  }
  state.live = live;
  if (
    reading &&
    query.promise !== state.beforeClose &&
    market?.status === 'open' &&
    state.closingAt === market.closeAt &&
    incoming.marketRejectReason === null &&
    incoming.asOf &&
    Date.parse(incoming.asOf) < Date.parse(market.closeAt)
  ) {
    // A fresh REST read after the local close shows the database still accepts orders.
    // Rearm from its clock. A socket delivery alone cannot establish this ordering.
    delete state.closingAt;
    delete state.beforeClose;
    state.correction = { serverAt: Date.parse(incoming.asOf), observedAt: performance.now() };
    if (state.waitingForOpen) reconcile(client, query);
    state.waitingForOpen = false;
  }
  if (market && incoming.marketRejectReason === 'closed') {
    // The old deadline's closing GET can land even after the extension's
    // market row. Do not pin that answer to the newly approved deadline.
    if (market.status === 'open' && reading?.closeAt && reading.closeAt !== market.closeAt)
      reconcile(client, query);
    else if (!incoming.asOf || Date.parse(incoming.asOf) >= Date.parse(market.closeAt))
      state.closingAt = market.closeAt;
  }
  return incoming;
}

export function applyBookSnapshot(client: QueryClient, event: MarketBookEvent) {
  if (!event.snapshot || event.snapshot.marketId !== event.marketId) return;
  const queryKey = marketBookKey(event.marketId);
  const query = findBook(client, event.marketId);
  if (!query?.isActive()) {
    query?.invalidate();
    return;
  }
  const state = stateFor(query);
  const market = client.getQueryData<Market>(marketKey(event.marketId));
  if (
    event.snapshot.marketRejectReason === null &&
    ((market && market.status !== 'open') ||
      (state.closingAt && (!market || state.closingAt === market.closeAt)))
  ) {
    if (market && isPreCloseMarketStatus(market.status)) {
      state.waitingForOpen = true;
      const detail = client.getQueryCache().get<Market>(hashKey(marketKey(event.marketId)));
      if (detail)
        reconcile(
          client,
          detail,
          () =>
            state.waitingForOpen === true &&
            query.isActive() &&
            isPreCloseMarketStatus(detail.state.data?.status ?? 'closed'),
        );
    }
    return;
  }

  const next = joinBook(query.state.data, event.snapshot, client, true);
  if (next === query.state.data) return;
  // This synchronous write passes through structuralSharing too.
  state.publishing = next;
  try {
    client.setQueryData(queryKey, next);
  } finally {
    delete state.publishing;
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
