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
import {
  applyBookSnapshot,
  applyRecentFill,
  joinBook,
  joinRecentFills,
  noteBookClose,
} from './market-depth-live';
import { marketBookKey, marketFillsKey, marketKey } from './market-keys';
import { getQueryClient, restartQueries } from './query-client';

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
    applyBookSnapshot(client, snapshot(4, later));
    const b = new QueryObserver(client, options);
    cleanups.push(b.subscribe(() => undefined));
    applyBookSnapshot(client, snapshot(2, ts, later));
    expect(a.getCurrentResult().data).toEqual(book(2, later));
    expect(a.getCurrentResult().fetchStatus).toBe('fetching');
    first.resolve(book(1));
    await loading;
    expect(a.getCurrentResult().data).toEqual(book(2, later));
    expect(b.getCurrentResult().data).toEqual(book(2, later));
    expect(a.getCurrentResult().fetchStatus).toBe('idle');
    expect(queryFn).toHaveBeenCalledTimes(1);
    const reading = restartQueries(client, bookKey);
    expect(queryFn).toHaveBeenCalledTimes(2);
    applyBookSnapshot(client, snapshot(7, ts, later));
    applyBookSnapshot(client, snapshot(0, ts, later));
    reconnect.resolve(book(6));
    await reading;
    expect(client.getQueryData(bookKey)).toEqual(book(0, later));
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

  it('keeps terminal closes on ties and legacy reads without freezing a pause', () => {
    const closed = book(0);
    const legacy = { ...book(3) };
    delete legacy.asOf;
    expect(joinBook(closed, book(1))).toBe(closed);
    expect(joinBook(closed, book(2, later))).toBe(closed);
    expect(joinBook(closed, legacy)).toBe(closed);
    expect(joinBook(book(2, later), legacy)).toEqual(book(2, later));
    expect(joinBook(book(1), closed)).toEqual(closed);
    const paused = { ...closed, marketRejectReason: 'paused' as const };
    expect(joinBook(paused, book(2, later))).toEqual(book(2, later));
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
