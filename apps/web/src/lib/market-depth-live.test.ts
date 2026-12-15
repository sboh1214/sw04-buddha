import {
  FILLS_RECENT_LIMIT,
  type MarketBookEvent,
  type MarketTradeEvent,
  marketBookEventSchema,
  marketTradeEventSchema,
} from '@buddha/shared';
import { QueryObserver, focusManager } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { orderBookQueryOptions, scheduleRecentFillsCheck } from '@/hooks/use-markets';
import { ApiError, type Fill, type OrderBook } from './api';
import { instantWait, tickingNow } from './datetime';
import {
  applyBookSnapshot,
  applyRecentFill,
  bookClockCorrection,
  joinRecentFills,
  noteBookClose,
} from './market-depth-live';
import { marketBookKey, marketFillsKey, marketKey } from './market-keys';
import { bookRereadAt } from './order-book-view';
import { getQueryClient, recoverInitialBooks, restartQueries } from './query-client';

const id = 'a1e1c0de-0000-4000-8000-000000000001';
const other = 'a1e1c0de-0000-4000-8000-000000000002';
const ts = '2026-09-07T00:00:00.000Z';
const later = '2026-09-07T00:00:00.001Z';
const bookKey = marketBookKey(id);
const fillsKey = marketFillsKey(id);
const book = (qty: number, asOf = ts): OrderBook => ({
  marketId: id,
  asOf,
  marketRejectReason: qty ? null : 'closed',
  contracts: (['YES', 'NO'] as const).map((outcome) => ({
    outcome,
    bestAskCoin: qty ? 61 : null,
    bestBidCoin: null,
    asks: qty ? [{ priceCoin: 61, qty }] : [],
    bids: [],
  })),
});
function snapshot(qty: number, at = ts, asOf = ts): MarketBookEvent {
  return { type: 'market:book', marketId: id, snapshot: book(qty, asOf), ts: at, confirmedAt: at };
}
const at = (ms: number) => new Date(Date.parse(ts) + ms).toISOString();
function windowBook(qty: number, from: number, to: number): OrderBook {
  return { ...book(qty, at(to)), readStartedAt: at(from) };
}
function timed(qty: number, from: number, to: number): MarketBookEvent {
  return { ...snapshot(qty), snapshot: windowBook(qty, from, to) };
}
function fill(n: number | string, createdAt = ts): Fill {
  return {
    id: String(n),
    outcome: 'NO',
    priceCoin: 38,
    yesPriceCoin: 62,
    qty: 3,
    amountCoin: '114',
    createdAt,
  };
}
function trade(n: number | string, when = ts): MarketTradeEvent {
  const { id: fillId, createdAt, ...rest } = fill(n, when);
  return { type: 'market:trade', marketId: id, fillId, ...rest, ts: createdAt, confirmedAt: later };
}

function pending<T>() {
  let resolve!: (data: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('live public books and fills (#431)', () => {
  const client = getQueryClient();
  const cleanups: (() => void)[] = [];
  const rows = () => client.getQueryData<Fill[]>(fillsKey);
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    client.clear();
    focusManager.setFocused(undefined);
    vi.useRealTimers();
  });

  it('accepts only public fields for the same market and accepts legacy signals', () => {
    const raw = book(3);
    const contracts = raw.contracts.map((contract) => ({
      ...contract,
      asks: contract.asks.map((level) => ({ ...level, owner: 'private' })),
    }));
    const parsed = marketBookEventSchema.parse({ ...snapshot(3), snapshot: { ...raw, contracts } });
    expect(parsed.snapshot).toEqual(raw);
    expect(marketBookEventSchema.safeParse({ ...snapshot(3), marketId: other }).success).toBe(
      false,
    );
    expect(marketBookEventSchema.safeParse({ ...snapshot(3), snapshot: undefined }).success).toBe(
      true,
    );
    expect(marketTradeEventSchema.parse({ ...trade(9), orderId: 'private' })).toEqual(trade(9));
  });

  it.each([true, false])(
    'only repairs active depth after a delayed first connect (retry or slow handshake: %s)',
    async (delayed) => {
      const next = pending<OrderBook>();
      const queryFn = vi.fn().mockReturnValue(next.promise);
      const now = Date.now();
      client.setQueryData(bookKey, windowBook(1, 1, 2), { updatedAt: now });
      const inactive = marketBookKey(other);
      client.setQueryData(inactive, book(2));
      const detail = vi.fn();
      client.setQueryData(marketKey(id), { id, status: 'open' });
      const depth = new QueryObserver(client, { queryKey: bookKey, queryFn });
      cleanups.push(depth.subscribe(() => undefined));
      const market = new QueryObserver(client, { queryKey: marketKey(id), queryFn: detail });
      cleanups.push(market.subscribe(() => undefined));

      // A normal first handshake makes no extra request.
      await recoverInitialBooks(client, false, now - 1);
      expect(queryFn).not.toHaveBeenCalled();
      const read = recoverInitialBooks(client, delayed, delayed ? now - 1 : now);
      expect(queryFn).toHaveBeenCalledTimes(1);
      expect(depth.getCurrentResult().fetchStatus).toBe('fetching');
      expect(client.getQueryState(bookKey)?.isInvalidated).toBe(false);
      next.resolve(windowBook(4, 3, 4));
      await read;
      expect(depth.getCurrentResult().data).toEqual(windowBook(4, 3, 4));
      expect(detail).not.toHaveBeenCalled();
      expect(client.getQueryState(inactive)?.isInvalidated).toBe(false);
    },
  );

  it('replaces a first read started during a failed handshake, even without prior depth', async () => {
    const first = pending<OrderBook>();
    const queryFn = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(windowBook(7, 3, 4));
    const depth = new QueryObserver(client, { queryKey: bookKey, queryFn });
    cleanups.push(depth.subscribe(() => undefined));
    await recoverInitialBooks(client, true, Date.now() - 3000);
    expect(queryFn).toHaveBeenCalledTimes(2);
    first.resolve(windowBook(1, 1, 2));
    await first.promise;
    expect(depth.getCurrentResult().data).toEqual(windowBook(7, 3, 4));
  });

  it('joins first and reconnect reads by snapshot time, independently of delivery or trigger time', async () => {
    const first = pending<OrderBook>();
    const reconnect = pending<OrderBook>();
    const queryFn = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(reconnect.promise);
    const options = { ...orderBookQueryOptions(id.toUpperCase()), queryFn };
    const a = new QueryObserver(client, options);
    cleanups.push(a.subscribe(() => undefined));
    const loading = a.refetch({ cancelRefetch: false });
    applyBookSnapshot(client, timed(4, 2, 3));
    const b = new QueryObserver(client, options);
    cleanups.push(b.subscribe(() => undefined));
    applyBookSnapshot(client, timed(2, 3, 4));
    expect(a.getCurrentResult().data).toEqual(windowBook(2, 3, 4));
    expect(a.getCurrentResult().fetchStatus).toBe('fetching');
    first.resolve(book(1));
    await loading;
    expect(a.getCurrentResult().data).toEqual(windowBook(2, 3, 4));
    expect(b.getCurrentResult().data).toEqual(windowBook(2, 3, 4));
    expect(a.getCurrentResult().fetchStatus).toBe('idle');
    expect(queryFn).toHaveBeenCalledTimes(1);
    const reading = restartQueries(client, bookKey);
    expect(queryFn).toHaveBeenCalledTimes(2);
    applyBookSnapshot(client, timed(7, 6, 7));
    applyBookSnapshot(client, timed(0, 7, 8));
    reconnect.resolve(windowBook(6, 4, 5));
    await reading;
    expect(client.getQueryData(bookKey)).toEqual(windowBook(0, 7, 8));
    expect(queryFn).toHaveBeenCalledTimes(2);
  });

  it('keeps a newer REST book and refuses executable snapshots during a post-close read', async () => {
    client.setQueryData(bookKey, book(5, later));
    client.setQueryData(marketKey(id), { id, status: 'open', closeAt: later });
    const closing = pending<OrderBook>();
    const queryFn = vi.fn(() => closing.promise);
    const observer = new QueryObserver(client, { queryKey: bookKey, queryFn });
    cleanups.push(observer.subscribe(() => undefined));
    const previous = client.getQueryState(bookKey)?.dataUpdateCount;
    applyBookSnapshot(client, snapshot(6, later, ts));
    expect(client.getQueryState(bookKey)?.dataUpdateCount).toBe(previous);
    expect(observer.getCurrentResult().data).toEqual(book(5, later));

    noteBookClose(client, id, later);
    const reading = restartQueries(client, bookKey);
    applyBookSnapshot(client, snapshot(7, ts, later));
    expect(observer.getCurrentResult().data).toEqual(book(5, later));
    expect(observer.getCurrentResult().fetchStatus).toBe('fetching');
    closing.resolve(book(0, later));
    await reading;
    expect(observer.getCurrentResult().data).toEqual(book(0, later));
    applyBookSnapshot(client, snapshot(8, later, ts));
    expect(observer.getCurrentResult().data).toEqual(book(0, later));
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it('rearms a premature close from a fresh REST clock and accepts subsequent socket updates', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(at(60_000));
    const market = { id, status: 'open', closeAt: at(10_000) } as const;
    const deadline = bookRereadAt(market)!;
    expect(instantWait(deadline, Date.now())).toBeNull();
    client.setQueryData(marketKey(id), market);
    client.setQueryData(bookKey, windowBook(5, 0, 1));
    const queryFn = vi
      .fn()
      .mockResolvedValueOnce(windowBook(4, 10, 20))
      .mockResolvedValueOnce(windowBook(0, 11_000, 11_001));
    const observer = new QueryObserver(client, { queryKey: bookKey, queryFn });
    cleanups.push(observer.subscribe(() => undefined));
    noteBookClose(client, id, market.closeAt);
    await restartQueries(client, bookKey);
    const correction = bookClockCorrection(client, id)!;
    expect(correction.serverAt).toBe(Date.parse(at(20)));
    const now = () =>
      tickingNow(correction.serverAt, performance.now() - correction.observedAt, Date.now());
    expect(instantWait(deadline, now())).toBe(10_980);
    await vi.advanceTimersByTimeAsync(5_000);
    applyBookSnapshot(client, timed(6, 5000, 5001));
    expect(observer.getCurrentResult().data).toEqual(windowBook(6, 5000, 5001));
    expect(bookClockCorrection(client, id)).toBe(correction);
    expect(instantWait(deadline, now())).toBe(5_980);
    await vi.advanceTimersByTimeAsync(5_980);
    expect(instantWait(deadline, now())).toBeNull();
    noteBookClose(client, id, market.closeAt);
    await restartQueries(client, bookKey);
    applyBookSnapshot(client, timed(7, 11_002, 11_003));
    expect(observer.getCurrentResult().data).toEqual(windowBook(0, 11_000, 11_001));
    expect(queryFn).toHaveBeenCalledTimes(2);
  });

  it('rejects a pre-timer read as clock evidence and lets a retry clear a premature close', async () => {
    const market = { id, status: 'open', closeAt: at(90) };
    client.setQueryData(marketKey(id), market);
    client.setQueryData(bookKey, windowBook(5, 0, 1));
    const old = pending<OrderBook>();
    const queryFn = vi
      .fn()
      .mockReturnValueOnce(old.promise)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(windowBook(8, 30, 40));
    const observer = new QueryObserver(client, { queryKey: bookKey, queryFn, retry: false });
    cleanups.push(observer.subscribe(() => undefined));
    const inFlight = observer.refetch();
    noteBookClose(client, id, market.closeAt);
    old.resolve(windowBook(3, 5, 7));
    await inFlight;
    expect(bookClockCorrection(client, id)).toBeUndefined();
    await restartQueries(client, bookKey);
    expect(observer.getCurrentResult().isError).toBe(true);
    expect(bookClockCorrection(client, id)).toBeUndefined();
    await observer.refetch();
    expect(bookClockCorrection(client, id)?.serverAt).toBe(Date.parse(at(40)));
    applyBookSnapshot(client, timed(7, 50, 60));
    expect(observer.getCurrentResult().data).toEqual(windowBook(7, 50, 60));
  });

  it('accepts a fresh legacy resync but rejects a legacy response overtaken by a socket', async () => {
    const first = pending<OrderBook>();
    const recovery = pending<OrderBook>();
    const old = book(1);
    delete old.asOf;
    const paused = { ...old, marketRejectReason: 'paused' as const, contracts: book(0).contracts };
    const queryFn = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(recovery.promise)
      .mockResolvedValueOnce(old);
    const observer = new QueryObserver(client, { queryKey: bookKey, queryFn });
    cleanups.push(observer.subscribe(() => undefined));
    const reading = observer.refetch({ cancelRefetch: false });
    applyBookSnapshot(client, timed(4, 2, 3));
    first.resolve(old);
    await reading;
    expect(client.getQueryData(bookKey)).toEqual(windowBook(4, 2, 3));
    expect(queryFn).toHaveBeenCalledTimes(2);
    recovery.resolve(paused);
    await observer.refetch({ cancelRefetch: false });
    expect(client.getQueryData(bookKey)).toEqual(paused);
    await restartQueries(client, bookKey);
    expect(client.getQueryData(bookKey)).toEqual(old);
    expect(queryFn).toHaveBeenCalledTimes(3);
  });

  it.each(['paused', 'scheduled'] as const)(
    'recovers the latest book when a delayed %s row finally opens',
    async (status) => {
      const initial = { id, status, closeAt: at(99), statusEventId: '1' };
      client.setQueryData(marketKey(id), initial);
      const market = pending<
        typeof initial | { status: 'open'; id: string; closeAt: string; statusEventId: string }
      >();
      const marketFn = vi.fn(() => market.promise);
      const details = new QueryObserver(client, { queryKey: marketKey(id), queryFn: marketFn });
      const queryFn = vi
        .fn()
        .mockResolvedValueOnce(windowBook(1, 1, 2))
        .mockResolvedValue(windowBook(8, 8, 9));
      const depth = new QueryObserver(client, { queryKey: bookKey, queryFn });
      cleanups.push(
        details.subscribe(() => undefined),
        depth.subscribe(() => undefined),
      );
      const reconnect = status === 'paused' ? details.refetch() : null;
      await depth.refetch({ cancelRefetch: false });
      applyBookSnapshot(client, timed(3, 3, 4));
      applyBookSnapshot(client, timed(5, 5, 6));
      expect(depth.getCurrentResult().data).toEqual(windowBook(1, 1, 2));
      expect(marketFn).toHaveBeenCalledTimes(1);
      market.resolve({ ...initial, status: 'open', statusEventId: '2' });
      await (reconnect ?? details.refetch({ cancelRefetch: false }));
      await Promise.resolve();
      expect(queryFn).toHaveBeenCalledTimes(2);
      expect(depth.getCurrentResult().data).toEqual(windowBook(8, 8, 9));
    },
  );

  it('pins a close to that deadline, then accepts executable books after an approved extension', async () => {
    const market = { id, status: 'open', closeAt: at(1) };
    client.setQueryData(marketKey(id), market);
    client.setQueryData(bookKey, windowBook(0, 2, 3));
    const queryFn = vi
      .fn()
      .mockResolvedValueOnce(windowBook(2, 4, 5))
      .mockResolvedValue(windowBook(6, 8, 9));
    const depth = new QueryObserver(client, { queryKey: bookKey, queryFn });
    cleanups.push(depth.subscribe(() => undefined));
    noteBookClose(client, id, market.closeAt);
    await depth.refetch();
    expect(depth.getCurrentResult().data).toEqual(windowBook(0, 2, 3));
    applyBookSnapshot(client, timed(3, 6, 7));
    expect(depth.getCurrentResult().data).toEqual(windowBook(0, 2, 3));
    client.setQueryData(marketKey(id), { ...market, closeAt: at(99) });
    await Promise.resolve();
    expect(queryFn).toHaveBeenCalledTimes(2);
    await depth.refetch({ cancelRefetch: false });
    expect(depth.getCurrentResult().data).toEqual(windowBook(6, 8, 9));
    applyBookSnapshot(client, timed(9, 10, 11));
    expect(depth.getCurrentResult().data).toEqual(windowBook(9, 10, 11));
  });

  it('keeps a real terminal status closed across newer REST reads and socket deliveries', async () => {
    client.setQueryData(marketKey(id), { id, status: 'closed', closeAt: at(9) });
    client.setQueryData(bookKey, windowBook(0, 1, 2));
    const queryFn = vi.fn().mockResolvedValue(windowBook(3, 5, 6));
    const depth = new QueryObserver(client, { queryKey: bookKey, queryFn });
    cleanups.push(depth.subscribe(() => undefined));
    applyBookSnapshot(client, timed(1, 3, 4));
    await depth.refetch();
    expect(depth.getCurrentResult().data).toEqual(windowBook(0, 1, 2));
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it('does not attach an old deadline’s late closing read to the extension already in cache', async () => {
    const market = { id, status: 'open', closeAt: at(2) };
    client.setQueryData(marketKey(id), market);
    const first = pending<OrderBook>();
    const fresh = pending<OrderBook>();
    const queryFn = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(fresh.promise);
    const depth = new QueryObserver(client, { queryKey: bookKey, queryFn });
    cleanups.push(depth.subscribe(() => undefined));
    const reading = depth.refetch({ cancelRefetch: false });
    client.setQueryData(marketKey(id), { ...market, closeAt: at(99) });
    first.resolve(windowBook(0, 3, 4));
    await reading;
    expect(queryFn).toHaveBeenCalledTimes(2);
    fresh.resolve(windowBook(5, 6, 7));
    await depth.refetch({ cancelRefetch: false });
    expect(depth.getCurrentResult().data).toEqual(windowBook(5, 6, 7));
    expect(queryFn).toHaveBeenCalledTimes(2);
  });

  it('reconciles a slow REST read whose later DB clock sample hides an older snapshot', async () => {
    const first = pending<OrderBook>();
    const fresh = pending<OrderBook>();
    const queryFn = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(fresh.promise);
    const observer = new QueryObserver(client, { queryKey: bookKey, queryFn });
    cleanups.push(observer.subscribe(() => undefined));
    const reading = observer.refetch({ cancelRefetch: false });
    applyBookSnapshot(client, timed(3, 2, 3));
    applyBookSnapshot(client, timed(4, 4, 5));
    first.resolve(windowBook(1, 1, 6));
    await reading;
    expect(observer.getCurrentResult().data).toEqual(windowBook(4, 4, 5));
    expect(queryFn).toHaveBeenCalledTimes(2);
    fresh.resolve(windowBook(7, 7, 8));
    await observer.refetch({ cancelRefetch: false });
    expect(observer.getCurrentResult().data).toEqual(windowBook(7, 7, 8));
    expect(queryFn).toHaveBeenCalledTimes(2);
  });

  it('coalesces tied or overlapping socket conflicts with REST and never loops on a tied reread', async () => {
    client.setQueryData(bookKey, windowBook(2, 2, 4));
    const queryFn = vi.fn().mockResolvedValue(windowBook(7, 4, 4));
    const observer = new QueryObserver(client, { queryKey: bookKey, queryFn });
    cleanups.push(observer.subscribe(() => undefined));
    applyBookSnapshot(client, timed(2, 2, 4)); // equal content
    await Promise.resolve();
    expect(queryFn).not.toHaveBeenCalled();
    // Take a definitive sequential REST read before the conflict.
    await observer.refetch();
    for (let i = 0; i < 10; i++) applyBookSnapshot(client, timed(8 + i, 4, 4));
    await Promise.resolve();
    expect(queryFn).toHaveBeenCalledTimes(2);
    await Promise.resolve();
    expect(observer.getCurrentResult().data).toEqual(windowBook(7, 4, 4));
    expect(queryFn).toHaveBeenCalledTimes(2);
  });

  it('orders a pending read against an equal socket delivery even with no cached timestamp', async () => {
    const legacy = book(1);
    delete legacy.asOf;
    client.setQueryData(bookKey, legacy);
    const first = pending<OrderBook>();
    const queryFn = vi.fn(() => first.promise);
    const observer = new QueryObserver(client, { queryKey: bookKey, queryFn });
    cleanups.push(observer.subscribe(() => undefined));
    const started = observer.refetch();
    applyBookSnapshot(client, timed(1, 4, 5));
    first.resolve(windowBook(2, 2, 3));
    await started;
    expect(client.getQueryData(bookKey)).toEqual(legacy);
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it('keeps a trailing recovery when a reconnect outlasts its timer', async () => {
    vi.useFakeTimers();
    client.setQueryData(bookKey, windowBook(2, 1, 10));
    const reconnect = pending<OrderBook>();
    const queryFn = vi
      .fn()
      .mockResolvedValueOnce(windowBook(3, 4, 8))
      .mockReturnValueOnce(reconnect.promise)
      .mockResolvedValue(windowBook(7, 16, 17));
    const observer = new QueryObserver(client, { queryKey: bookKey, queryFn });
    cleanups.push(observer.subscribe(() => undefined));
    applyBookSnapshot(client, timed(4, 2, 3));
    await vi.advanceTimersByTimeAsync(0);
    applyBookSnapshot(client, timed(5, 5, 7));
    await vi.advanceTimersByTimeAsync(1);
    const started = observer.refetch();
    applyBookSnapshot(client, timed(6, 6, 7));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(queryFn).toHaveBeenCalledTimes(2);
    reconnect.resolve(windowBook(3, 6, 10));
    await started;
    await vi.advanceTimersByTimeAsync(0);
    expect(queryFn).toHaveBeenCalledTimes(3);
    expect(client.getQueryData(bookKey)).toEqual(windowBook(7, 16, 17));
  });

  it('retains the full REST bound across a shorter equal delivery', async () => {
    client.setQueryData(bookKey, windowBook(2, 1, 10));
    const queryFn = vi.fn().mockResolvedValue(windowBook(9, 11, 12));
    const observer = new QueryObserver(client, { queryKey: bookKey, queryFn });
    cleanups.push(observer.subscribe(() => undefined));
    applyBookSnapshot(client, timed(2, 2, 3));
    expect(client.getQueryData(bookKey)).toEqual(windowBook(2, 1, 10));
    applyBookSnapshot(client, timed(5, 4, 5));
    expect(client.getQueryData(bookKey)).toEqual(windowBook(2, 1, 10));
    await Promise.resolve();
    await observer.refetch({ cancelRefetch: false });
    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(client.getQueryData(bookKey)).toEqual(windowBook(9, 11, 12));
  });

  it('limits continuous overlapping reads to one trailing recovery per three seconds', async () => {
    vi.useFakeTimers();
    client.setQueryData(bookKey, windowBook(2, 1, 12));
    const read = pending<OrderBook>();
    const queryFn = vi
      .fn()
      .mockReturnValueOnce(read.promise)
      .mockResolvedValue(windowBook(10, 20, 21));
    const observer = new QueryObserver(client, { queryKey: bookKey, queryFn });
    cleanups.push(observer.subscribe(() => undefined));
    applyBookSnapshot(client, timed(3, 2, 3));
    await vi.advanceTimersByTimeAsync(0);
    expect(queryFn).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 20; i++) applyBookSnapshot(client, timed(i + 4, 5, 6));
    read.resolve(windowBook(7, 4, 8));
    await vi.advanceTimersByTimeAsync(2_999);
    expect(queryFn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(queryFn).toHaveBeenCalledTimes(2);
    expect(client.getQueryData(bookKey)).toEqual(windowBook(10, 20, 21));
  });

  it('retries a joined pre-open detail read and bounds retries until opening', async () => {
    vi.useFakeTimers();
    const paused = { id, status: 'paused', closeAt: at(99), statusEventId: '1' };
    client.setQueryData(marketKey(id), paused);
    client.setQueryData(bookKey, windowBook(0, 1, 2));
    const first = pending<typeof paused>();
    const marketFn = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(paused)
      .mockResolvedValue({ ...paused, status: 'open', statusEventId: '2' });
    const bookFn = vi.fn().mockResolvedValue(windowBook(6, 10, 11));
    const details = new QueryObserver(client, { queryKey: marketKey(id), queryFn: marketFn });
    const depth = new QueryObserver(client, { queryKey: bookKey, queryFn: bookFn });
    cleanups.push(
      details.subscribe(() => undefined),
      depth.subscribe(() => undefined),
    );
    const stale = details.refetch();
    applyBookSnapshot(client, timed(3, 2, 3));
    first.resolve(paused);
    await stale;
    await vi.advanceTimersByTimeAsync(0);
    expect(marketFn).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 20; i++) applyBookSnapshot(client, timed(i + 4, 5, 6));
    await vi.advanceTimersByTimeAsync(2_999);
    expect(marketFn).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(marketFn).toHaveBeenCalledTimes(3);
    expect(bookFn).toHaveBeenCalledTimes(1);
    expect(client.getQueryData(bookKey)).toEqual(windowBook(6, 10, 11));
  });

  it('orders disjoint windows and serial gateway snapshots without another GET', async () => {
    client.setQueryData(bookKey, windowBook(5, 4, 6));
    const queryFn = vi.fn().mockResolvedValue(windowBook(12, 9, 9));
    const observer = new QueryObserver(client, { queryKey: bookKey, queryFn });
    cleanups.push(observer.subscribe(() => undefined));
    applyBookSnapshot(client, timed(3, 2, 3));
    expect(observer.getCurrentResult().data).toEqual(windowBook(5, 4, 6));
    for (let i = 0; i < 100; i++) applyBookSnapshot(client, timed(10 + i, 7, 7));
    expect(observer.getCurrentResult().data).toEqual(windowBook(109, 7, 7));
    await Promise.resolve();
    expect(queryFn).not.toHaveBeenCalled();
    await observer.refetch();
    expect(observer.getCurrentResult().data).toEqual(windowBook(12, 9, 9));
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it('lets a disjoint newer GET overtake socket data, and drops queued work after unmount', async () => {
    const first = pending<OrderBook>();
    const queryFn = vi.fn().mockReturnValueOnce(first.promise);
    const observer = new QueryObserver(client, { queryKey: bookKey, queryFn });
    const stop = observer.subscribe(() => undefined);
    const reading = observer.refetch({ cancelRefetch: false });
    applyBookSnapshot(client, timed(2, 2, 3));
    first.resolve(windowBook(4, 4, 5));
    await reading;
    expect(client.getQueryData(bookKey)).toEqual(windowBook(4, 4, 5));
    applyBookSnapshot(client, timed(8, 4, 6));
    stop();
    await Promise.resolve();
    expect(client.getQueryData(bookKey)).toEqual(windowBook(4, 4, 5));
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it('keeps off-screen caches stale and never creates a query on behalf of a socket', async () => {
    applyBookSnapshot(client, snapshot(1));
    applyRecentFill(client, trade(2));
    expect(client.getQueryCache().getAll()).toHaveLength(0);
    client.setQueryData(bookKey, book(3));
    client.setQueryData(fillsKey, [fill(1)]);
    const queryFn = vi.fn().mockResolvedValue([fill(2)]);
    const disabled = new QueryObserver(client, { queryKey: fillsKey, queryFn, enabled: false });
    cleanups.push(disabled.subscribe(() => undefined));
    applyBookSnapshot(client, snapshot(4));
    applyRecentFill(client, trade(3));
    expect(client.getQueryData(bookKey)).toEqual(book(3));
    expect(rows()).toEqual([fill(1)]);
    expect(client.getQueryState(bookKey)?.isInvalidated).toBe(true);
    expect(client.getQueryState(fillsKey)?.isInvalidated).toBe(true);
    expect(queryFn).not.toHaveBeenCalled();
    const read = vi.fn().mockResolvedValue(book(5));
    const observer = new QueryObserver(client, { ...orderBookQueryOptions(id), queryFn: read });
    cleanups.push(observer.subscribe(() => undefined));
    await observer.refetch({ cancelRefetch: false });
    expect(client.getQueryData(bookKey)).toEqual(book(5));
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('orders by time then numeric id, deduplicates and bounds the page like listFills', () => {
    const big = '9007199254740993';
    const recent = joinRecentFills(
      [fill('9007199254740992'), fill(9)],
      [fill(big), fill(10), fill(9), fill(1, later)],
    );
    expect(recent.map((f) => f.id)).toEqual(['1', big, '9007199254740992', '10', '9']);
    expect(joinRecentFills(recent, [fill(10)])).toBe(recent);
    const many = Array.from({ length: 2 * FILLS_RECENT_LIMIT }, (_, n) => fill(n + 1));
    expect(joinRecentFills([], many)).toEqual(many.reverse().slice(0, FILLS_RECENT_LIMIT));
  });

  it('buffers first-read trades once, never creating a partial result or triggering a second GET', async () => {
    const first = pending<Fill[]>();
    const queryFn = vi.fn(() => first.promise);
    const observer = new QueryObserver(client, { queryKey: fillsKey, queryFn });
    cleanups.push(observer.subscribe(() => undefined));
    applyRecentFill(client, trade(4));
    applyRecentFill(client, trade(2));
    applyRecentFill(client, trade(3));
    applyRecentFill(client, trade(4));
    expect(rows()).toBeUndefined();
    first.resolve([fill(2), fill(1)]);
    await observer.refetch({ cancelRefetch: false });
    expect(rows()).toEqual([fill(4), fill(3), fill(2), fill(1)]);
    const before = client.getQueryState(fillsKey)?.dataUpdateCount;
    applyRecentFill(client, trade(4));
    expect(client.getQueryState(fillsKey)?.dataUpdateCount).toBe(before);
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it('discards only the cancelled first-read buffer after a reconnect', async () => {
    const first = pending<Fill[]>();
    const fresh = pending<Fill[]>();
    const queryFn = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(fresh.promise);
    const observer = new QueryObserver(client, { queryKey: fillsKey, queryFn });
    cleanups.push(observer.subscribe(() => undefined));
    applyRecentFill(client, trade(2));
    const reading = restartQueries(client, fillsKey);
    applyRecentFill(client, trade(4));
    first.resolve([fill(1)]);
    await first.promise;
    expect(rows()).toBeUndefined();
    fresh.resolve([fill(3)]);
    await reading;
    expect(rows()).toEqual([fill(4), fill(3)]);
    expect(queryFn).toHaveBeenCalledTimes(2);
  });

  it('shows new fills immediately and joins the missing rows from a stale resync', async () => {
    client.setQueryData(fillsKey, [fill(1)]);
    const refresh = pending<Fill[]>();
    const queryFn = vi.fn(() => refresh.promise);
    const observer = new QueryObserver(client, { queryKey: fillsKey, queryFn });
    cleanups.push(observer.subscribe(() => undefined));
    const reading = restartQueries(client, fillsKey);
    applyRecentFill(client, trade(3));
    expect(rows()).toEqual([fill(3), fill(1)]);
    refresh.resolve([fill(2), fill(1)]);
    await reading;
    expect(rows()).toEqual([fill(3), fill(2), fill(1)]);
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it('keeps a failed resync visible after a later trade', async () => {
    client.setQueryData(fillsKey, [fill(1)]);
    const queryFn = vi.fn().mockRejectedValue(new Error('offline'));
    const observer = new QueryObserver(client, { queryKey: fillsKey, queryFn, retry: false });
    cleanups.push(observer.subscribe(() => undefined));
    await restartQueries(client, fillsKey);
    applyRecentFill(client, trade(3));
    expect(rows()).toEqual([fill(3), fill(1)]);
    expect(observer.getCurrentResult().isRefetchError).toBe(true);
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it('recovers an initial failed history on a bounded active cadence, even in a burst', async () => {
    vi.useFakeTimers();
    const queryFn = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue([fill(3), fill(2), fill(1)]);
    const observer = new QueryObserver(client, { queryKey: fillsKey, queryFn, retry: false });
    cleanups.push(
      observer.subscribe(() => undefined),
      scheduleRecentFillsCheck(client, id),
    );
    await observer.refetch({ cancelRefetch: false });
    expect(observer.getCurrentResult().isLoadingError).toBe(true);
    focusManager.setFocused(false);
    for (let i = 0; i < 100; i++) applyRecentFill(client, trade(3));
    await vi.advanceTimersByTimeAsync(60_000);
    focusManager.setFocused(true);
    applyRecentFill(client, trade(3));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(rows()).toBeUndefined();
    expect(queryFn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(rows()).toEqual([fill(3), fill(2), fill(1)]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(queryFn).toHaveBeenCalledTimes(2);
  });

  it('leaves refused or inactive initial reads alone', async () => {
    vi.useFakeTimers();
    const queryFn = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(404, undefined))
      .mockRejectedValue(new Error('offline'));
    const observer = new QueryObserver(client, { queryKey: fillsKey, queryFn, retry: false });
    const unsubscribe = observer.subscribe(() => undefined);
    cleanups.push(scheduleRecentFillsCheck(client, id));
    await observer.refetch({ cancelRefetch: false });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(queryFn).toHaveBeenCalledTimes(1);
    await observer.refetch();
    unsubscribe();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(queryFn).toHaveBeenCalledTimes(2);
  });

  it('detects a missed middle fill under continuous writes, skipping healthy or hidden reads', async () => {
    vi.useFakeTimers();
    const count = (tradeCount: number) =>
      client.setQueryData(marketKey(id), {
        id,
        tradeCount,
        statsRevision: String(tradeCount),
        lastFillAt: ts,
      });
    count(20);
    client.setQueryData(
      fillsKey,
      Array.from({ length: 20 }, (_, n) => fill(20 - n)),
    );
    const queryFn = vi.fn().mockResolvedValue(Array.from({ length: 20 }, (_, n) => fill(27 - n)));
    const observer = new QueryObserver(client, { queryKey: fillsKey, queryFn });
    cleanups.push(
      observer.subscribe(() => undefined),
      scheduleRecentFillsCheck(client, id),
    );
    for (let n = 21; n <= 27; n++) {
      count(n);
      if (n !== 25) applyRecentFill(client, trade(n));
      if (n === 27) focusManager.setFocused(false);
      await vi.advanceTimersByTimeAsync(9_000);
    }
    expect(queryFn).not.toHaveBeenCalled();
    expect(rows()?.some((row) => row.id === '25')).toBe(false);
    focusManager.setFocused(true);
    await vi.advanceTimersByTimeAsync(27_000);
    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(rows()?.slice(0, 4)).toEqual([fill(27), fill(26), fill(25), fill(24)]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(queryFn).toHaveBeenCalledTimes(1);
  });
});
