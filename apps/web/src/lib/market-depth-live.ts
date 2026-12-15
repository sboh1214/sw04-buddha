import {
  FILLS_RECENT_LIMIT,
  MARKET_IDS_MAX,
  REALTIME_ROOMS_MAX,
  type MarketBookEvent,
  type MarketTradeEvent,
  isPreCloseMarketStatus,
} from '@buddha/shared';
import {
  type QueryClient,
  type Query,
  type QueryKey,
  hashKey,
  partialMatchKey,
  replaceEqualDeep,
} from '@tanstack/react-query';
import { api, unwrap, type Fill, type Market, type MarketSummary, type OrderBook } from './api';
import {
  MARKET_BOOK_KEY,
  MARKET_KEY,
  WATCHLIST_PAGES_KEY,
  holdingMarketIdsOf,
  marketBookKey,
  marketFillsKey,
  marketKey,
} from './market-keys';
import { applyToPages, type MarketPages } from './market-live';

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
    if (action.type === 'fetch') {
      const missed = missedBooks.get(query);
      if (missed) missed.refreshing = !query.state.fetchMeta?.fetchMore;
    }
    // Watchlist reads consume the abort signal. Losing the last observer
    // rolls a refresh back to its pre-fetch pages, before socket updates.
    // Reapply those asks at rollback, before a remount can start a new read.
    if (
      action.type === 'setState' &&
      action.state.fetchStatus === 'idle' &&
      query.promise &&
      partialMatchKey(query.queryKey as QueryKey, WATCHLIST_PAGES_KEY)
    ) {
      const pending = pendingCardBooks.get(query.promise);
      if (pending) {
        const data = applyToPages(query.state.data as MarketPages | undefined, (row) =>
          patchCard(row, pending.get(row.id)),
        );
        if (data) query.setState({ data });
      }
    }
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

type CardBook = Pick<MarketSummary, 'bestAsks'> & {
  statusEventId?: MarketSummary['statusEventId'];
  onOverlap?: (id: string) => void;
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
  onOverlap?: (id: string) => void,
) {
  const { marketId, snapshot } = event;
  if (!snapshot || snapshot.marketId !== marketId) return;
  const yes = snapshot.contracts.find((c) => c.outcome === 'YES');
  const no = snapshot.contracts.find((c) => c.outcome === 'NO');
  if (!yes || !no) return;
  const bestAsks =
    snapshot.marketRejectReason === null ? { yes: yes.bestAskCoin, no: no.bestAskCoin } : undefined;
  writeCardBook(client, roots, marketId, { bestAsks, onOverlap });
}

function writeCardBook(
  client: QueryClient,
  roots: readonly QueryKey[],
  marketId: string,
  book: CardBook,
) {
  // Patch inactive pages too. A tick for a neighbour can keep a cached page
  // fresh through a round trip to the detail, even after this ask was taken.
  const cache = client.getQueryCache();
  for (const queryKey of roots) {
    for (const query of cache.findAll({ queryKey })) {
      const update: CardBook = { ...book };
      const data = applyToPages(query.state.data as MarketPages | undefined, (row) => {
        if (row.id !== marketId) return;
        if (update.statusEventId === undefined) update.statusEventId = row.statusEventId;
        return patchCard(row, update);
      });
      // A book cannot clear a failed page's warning or renew the whole list's staleTime.
      if (data) query.setState({ data });

      // An overlapping list GET must still deliver its membership, page cursors
      // and other rows. Compare just the last asks per market when that read lands.
      const read = query.promise;
      if (!read || query.state.fetchStatus !== 'fetching') continue;
      const pending = pendingCardBooks.get(read);
      const batch = pending ?? new Map<string, CardBook>();
      batch.delete(marketId);
      batch.set(marketId, update);
      if (batch.size > REALTIME_ROOMS_MAX) batch.delete(batch.keys().next().value!);
      if (pending) continue;
      pendingCardBooks.set(read, batch);
      // Pagination carries these pages through from before the fetch. An
      // absent pair on a retained page is not a new refusal by the server.
      const retained = query.state.fetchMeta?.fetchMore
        ? new Set((query.state.data as MarketPages | undefined)?.pageParams)
        : undefined;
      void read.then(
        () => {
          pendingCardBooks.delete(read);
          // TanStack releases the settled promise. A different one belongs
          // to a subsequent fetch, and a removed query must stay removed.
          if ((query.promise && query.promise !== read) || cache.get(query.queryHash) !== query)
            return;
          // Retained pages predate the delivery. For freshly read pages we
          // cannot order the snapshots. In particular, the list may already
          // exclude an expired ask. Settle disagreements with a public read.
          const next = applyToPages(query.state.data as MarketPages | undefined, (row, param) => {
            const book = batch.get(row.id);
            const patch = patchCard(row, book);
            if (!patch || retained?.has(param)) return patch;
            if (row.bestAsks) {
              if (book?.onOverlap) book.onOverlap(row.id);
              else missCardBook(query);
            }
          });
          if (next) query.setState({ data: next });
        },
        () => pendingCardBooks.delete(read),
      );
    }
  }
}

// A tick writes fresh numbers and clears Query's invalidation bit, but is
// not a server read of the book. Remember missed signals until a page read.
const missedBooks = new WeakMap<object, { refreshing: boolean }>();
function missCardBook(query: Query) {
  missedBooks.set(query, { refreshing: false });
  query.invalidate();
}
/** No book event is delivered while the final subscriber is away.
 * Remember only lists that held an affected open card, never MY holdings. */
export function noteCardRoomGap(
  client: QueryClient,
  roots: readonly QueryKey[],
  marketIds: readonly string[],
) {
  if (!marketIds.length) return;
  const gone = new Set(marketIds);
  for (const queryKey of roots) {
    for (const query of client.getQueryCache().findAll({ queryKey })) {
      if (holdingMarketIdsOf(query.queryKey).length) continue;
      const pages = query.state.data as MarketPages | undefined;
      if (
        pages?.pages.some((page) =>
          page.items.some((row) => row.status === 'open' && gone.has(row.id)),
        )
      )
        missCardBook(query);
    }
  }
}
export function cardRefetchOnMount(query: object) {
  return missedBooks.has(query) ? ('always' as const) : true;
}
export function noteCardPageRead(client: QueryClient, query: Query<unknown, unknown>) {
  const missed = missedBooks.get(query);
  if (!missed) return;
  if (missed.refreshing) {
    missedBooks.delete(query);
    return;
  }
  // A remount can join the older request before it finishes. Catch up
  // once after it lands. Never issue a private request for a departed tab.
  queueMicrotask(() => {
    if (
      missedBooks.get(query) === missed &&
      !missed.refreshing &&
      query.isActive() &&
      client.getQueryCache().get(query.queryHash) === query &&
      query.state.fetchStatus === 'idle'
    )
      void client.refetchQueries(
        { queryKey: query.queryKey, exact: true, type: 'active' },
        { cancelRefetch: false },
      );
  });
}

/** Opening, resuming and extending the deadline all publish status=open.
 * Only the public row has the actual times. A supplement may extend a close
 * without changing the status revision, but cannot shorten it while open. */
function applyCardTimes(client: QueryClient, roots: readonly QueryKey[], opened: MarketSummary) {
  if (opened.status !== 'open') return;
  for (const queryKey of roots) {
    for (const query of client.getQueryCache().findAll({ queryKey })) {
      const data = applyToPages(query.state.data as MarketPages | undefined, (row) => {
        if (
          row.id !== opened.id ||
          row.status !== 'open' ||
          row.statusEventId !== opened.statusEventId
        )
          return;
        const opening = row.openAt === null && opened.openAt !== null;
        const extended = Date.parse(opened.closeAt) > Date.parse(row.closeAt);
        if (!opening && !extended) return;
        return {
          ...row,
          openAt: row.openAt ?? opened.openAt,
          closeAt: opened.closeAt,
          operatorRecommendation: opened.operatorRecommendation,
        };
      });
      if (data) query.setState({ data });
    }
  }
}

/** Coalesce throttled book recoveries and open-status events into public
 * reads. No private list, cursor chain or MY holdings request is needed. */
export function cardBookRecovery(client: QueryClient, roots: readonly QueryKey[]) {
  const pending = new Set<string>();
  const openStatuses = new Set<string>();
  const reading = new Map<string, symbol>();
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function read(ids: string[]) {
    const token = Symbol();
    const started = generation;
    for (const id of ids) if (pending.has(id)) reading.set(id, token);
    const rows = new Map<string, MarketSummary>();
    try {
      const { data } = unwrap(await api.GET('/api/v1/markets', { params: { query: { ids } } }));
      for (const row of data) rows.set(row.id, row);
    } catch {
      // An unavailable or now private book cannot back the previous buy price.
      // A later signal, snapshot or list read can restore the links.
    }
    if (started !== generation) return;
    for (const id of ids) {
      const row = rows.get(id);
      if (row) applyCardTimes(client, roots, row);
      if (reading.get(id) !== token) continue;
      reading.delete(id);
      writeCardBook(client, roots, id, {
        statusEventId: row?.statusEventId,
        bestAsks: row?.bestAsks,
        onOverlap: onOverlap(),
      });
    }
  }

  function flush() {
    timer = undefined;
    const wanted = new Set<string>();
    for (const queryKey of roots) {
      for (const query of client.getQueryCache().findAll({ queryKey })) {
        if (holdingMarketIdsOf(query.queryKey).length) continue;
        const pages = query.state.data as MarketPages | undefined;
        if (!pages) continue;
        const active = query.isActive();
        for (const page of pages.pages) {
          for (const row of page.items) {
            if (row.status !== 'open') continue;
            if (!pending.has(row.id) && !openStatuses.has(row.id)) continue;
            if (active) wanted.add(row.id);
            else {
              missCardBook(query);
            }
          }
        }
      }
    }
    const ids = [...wanted];
    for (let i = 0; i < ids.length; i += MARKET_IDS_MAX) {
      void read(ids.slice(i, i + MARKET_IDS_MAX));
    }
    pending.clear();
    openStatuses.clear();
  }

  function request(id: string) {
    pending.add(id);
    timer ??= setTimeout(flush, 0);
  }

  function onOverlap() {
    const started = generation;
    return (id: string) => {
      if (started === generation) request(id);
    };
  }

  return {
    request,
    onOverlap,
    opened(id: string) {
      openStatuses.add(id);
      timer ??= setTimeout(flush, 0);
    },
    // A complete socket snapshot supersedes only the ask read.
    cancel(id: string) {
      pending.delete(id);
      reading.delete(id);
    },
    clear() {
      generation++;
      clearTimeout(timer);
      timer = undefined;
      pending.clear();
      openStatuses.clear();
      reading.clear();
    },
  };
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
