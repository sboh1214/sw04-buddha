import {
  type MarketStatus,
  type MarketTickEvent,
  type MarketTradeEvent,
  TICKS_MAX_POINTS,
  type TickResolution,
  isPreCloseMarketStatus,
  supersedes,
} from '@buddha/shared';
import { type PriceSeries, type PriceTick, api, unwrap } from './api';
import type { QueryClient } from '@tanstack/react-query';
import { TICKS_KEY, ticksKey } from './market-keys';

/**
 * The probability chart's range toggle, in one place (PLAN 11.4-11.5): what a range asks
 * `GET /markets/:id/ticks` for, and how a live `market:tick` is merged into a series already
 * in the cache. The socket already carries the new value, so PLAN 11.5 forbids refetching the
 * series for it — `appendTickToSeries` is what makes that possible.
 *
 * The merge functions never read the browser clock. The server timestamps
 * each fill, chooses the window and supplies the snapshot watermark.
 */

export const TICK_RANGES = ['1H', '1D', '1W', 'all'] as const;
export type TickRange = (typeof TICK_RANGES)[number];

/** The range a chart opens on when its caller names none (`useMarketTicks`' default). */
export const DEFAULT_TICK_RANGE: TickRange = '1D';

/**
 * The range the detail opens on, and the one the server seeds into the cache (ADR-0135 C1·C4,
 * ADR-0139): 1일 while trading has not ended (개장 예정, 거래 중, 거래 일시 중단) and 전체 — 개장부터
 * 실제 거래 종료까지 — after. Read off the row's status when the page opens only; a status that
 * changes under the reader leaves the range they are on.
 */
export function initialTickRange(status: MarketStatus): TickRange {
  return isPreCloseMarketStatus(status) ? '1D' : 'all';
}

/**
 * How often the detail re-reads an open market's row (ADR-0139): `lastPrice24hAgo`, the 24시간
 * badge's baseline, moves with time and no event carries it. Five minutes.
 */
export const LIVE_REFRESH_MS = 5 * 60_000;

/**
 * Whether the server closed this answer's window before it read it (`asOf > to`, ADR-0139):
 * trading had ended, so no fill can join the window and the answer is whole. An open window ends
 * where it was read (`asOf === to`); a series without `asOf` (an older API) reads as open.
 */
export function isClosedWindow(series: Pick<PriceSeries, 'to'> & { asOf?: string }): boolean {
  if (series.asOf === undefined) return false;
  return Date.parse(series.asOf) > Date.parse(series.to);
}

/** Window a range covers. `all` has none — it sends no `from` and the server fills in `openAt`. */
const RANGE_MS: Record<Exclude<TickRange, 'all'>, number> = {
  '1H': 60 * 60 * 1000,
  '1D': 24 * 60 * 60 * 1000,
  '1W': 7 * 24 * 60 * 60 * 1000,
};

/**
 * The resolution a range asks for. It is a floor, not a promise: the server coarsens it to a
 * grid that fits the window (`tickBucketSeconds`) and reports what it actually served as
 * `bucketSeconds`.
 */
const RANGE_RESOLUTION: Record<TickRange, TickResolution> = {
  '1H': '1m',
  '1D': '1m',
  '1W': '1h',
  all: '1h',
};

/** Query string of `GET /markets/:id/ticks`. `to` is deliberately not a member — see below. */
export interface TicksQuery {
  windowSeconds?: number;
  resolution: TickResolution;
}

/** How far back a range reaches, in seconds; `undefined` for 'all', which reaches to the open. */
export function tickRangeWindowSeconds(range: TickRange): number | undefined {
  return range === 'all' ? undefined : RANGE_MS[range] / 1_000;
}

/**
 * The whole query for a range: a DURATION and nothing else.
 *
 * Neither end is an instant this client names, and that is the fix rather than a simplification.
 * `to` is not sent so the server closes the window on its own clock and the right edge is live by
 * construction. `from` is not sent either — it used to be `Date.now()` minus the range, which
 * measured one end of the window on the visitor's machine and the other on the database's, so a
 * skewed clock got a span wrong by the skew: measured, 25 hours at an hour slow, 23 at an hour
 * fast, and past a full day fast the request inverted and the server clamped it to a single
 * instant. That last case was not merely a short chart — the accessible summary then asserted
 * `시작 61%, 최고 61%, 최저 61%` on a day that opened at 41%, a false reading delivered silently.
 *
 * `windowSeconds` is the same principle A-M4-23 settled for the close gate: the browser is asked
 * only for a DURATION, which its clock measures correctly. It needs no `nowMs`, so it also cannot
 * differ between a server render and its hydration — the reason the old bound was floored onto a
 * stride, now unnecessary.
 */
export function ticksQueryFor(range: TickRange): TicksQuery {
  const resolution = RANGE_RESOLUTION[range];
  const windowSeconds = tickRangeWindowSeconds(range);
  return windowSeconds === undefined ? { resolution } : { windowSeconds, resolution };
}

type FillEvent = MarketTickEvent | MarketTradeEvent;

// A tick announces the intake's cumulative fill count. Each market:trade
// describes one fill, including earlier fills of that same intake. It has
// no counter. Keep the server's own edge distinct from the last live tick.
export interface CachedTick extends PriceTick {
  tradeCount?: number;
  fromTrade?: true;
}

export interface CachedSeries extends Omit<PriceSeries, 'points'> {
  points: CachedTick[];
  snapshot?: { tradeCount: number; lastFillId: string | null };
  needsBoundaryRead?: true;
  // Public fill IDs received since the REST watermark, before sampling.
  received?: string[];
  latestTickId?: string;
}

export function ticksQueryOptions(marketId: string, range: TickRange) {
  return {
    queryKey: ticksKey(marketId, range),
    queryFn: async (): Promise<CachedSeries> =>
      unwrap(
        await api.GET('/api/v1/markets/{id}/ticks', {
          params: { path: { id: marketId }, query: ticksQueryFor(range) },
        }),
      ).data,
  };
}

// A missed socket message can leave the detail row ahead of the chart. Wait
// for normal event delivery before reconciling. Quiet windows advance on the
// server's clock, and closed windows no longer need background reads.
export function tickRefreshInterval(
  series: CachedSeries | undefined,
  range: TickRange,
  currentTradeCount?: number,
): number | false {
  if (!series) return false;
  // A transaction begun before close can commit after an initial
  // post-close read. A higher committed counter still warrants recovery.
  if (currentTradeCount !== undefined && currentTradeCount > series.tradeCount) return 3_000;
  if (isClosedWindow(series)) return false;
  if (series.needsBoundaryRead) return 3_000;
  if (
    series.snapshot &&
    ((series.received?.length ?? 0) !== series.tradeCount - series.snapshot.tradeCount ||
      // A newer trade without its summary cannot stand in for a missing
      // execution at or before the most recently announced count.
      series.received?.some((id) => supersedes(id, series.latestTickId)))
  )
    return 3_000;
  return range === '1H' ? 60_000 : LIVE_REFRESH_MS;
}

function compareFills(a: CachedTick, b: CachedTick) {
  const time = Date.parse(a.ts) - Date.parse(b.ts);
  if (time || a.fillId === b.fillId) return time;
  return supersedes(a.fillId, b.fillId) ? 1 : -1;
}

// UTC buckets match date_bin in the API. Strict inequalities select the
// earliest extremum on a tie. A fill can occupy several roles, but appears
// only once, with its own time and quantity.
function sample(points: CachedTick[], strideMs: number) {
  if (!strideMs) return points;
  const sampled: CachedTick[] = [];
  for (let start = 0; start < points.length;) {
    const bucket = Math.floor(Date.parse(points[start]!.ts) / strideMs);
    let low = start;
    let high = start;
    let end = start + 1;
    while (end < points.length && Math.floor(Date.parse(points[end]!.ts) / strideMs) === bucket) {
      if (points[end]!.pYesBp < points[low]!.pYesBp) low = end;
      if (points[end]!.pYesBp > points[high]!.pYesBp) high = end;
      end++;
    }
    for (let i = start; i < end; i++) {
      if (i === start || i === low || i === high || i === end - 1) sampled.push(points[i]!);
    }
    start = end;
  }
  return sampled;
}

function serverEdge(series: CachedSeries) {
  return (
    series.snapshot ?? {
      tradeCount: series.tradeCount,
      lastFillId: series.points.at(-1)?.fillId ?? null,
    }
  );
}

function mergeFills(
  series: CachedSeries,
  additions: CachedTick[],
  tradeCount: number,
  from: string,
  to: string,
): CachedSeries {
  const byId = new Map(series.points.map((point) => [point.fillId, point]));
  for (const point of additions) byId.set(point.fillId, point);
  const cutoff = Date.parse(from);
  // Removing an extremum from part of a sampled bucket would invent a
  // new opening price or low. Retain that bucket until REST can resample
  // its exact left edge from the original fills. Whole buckets can slide.
  const stride = series.bucketSeconds * 1_000;
  const boundary = stride ? Math.floor(cutoff / stride) * stride : cutoff;
  const partial =
    boundary < cutoff &&
    series.points.some((p) => Date.parse(p.ts) >= boundary && Date.parse(p.ts) < cutoff) &&
    series.points.some((p) => Date.parse(p.ts) >= cutoff && Date.parse(p.ts) < boundary + stride);
  const start = partial ? Math.max(Date.parse(series.from), boundary) : cutoff;
  const sorted = [...byId.values()].filter((p) => Date.parse(p.ts) >= start).sort(compareFills);
  let bucketSeconds = series.bucketSeconds;
  let points = sample(sorted, bucketSeconds * 1_000);
  // A long-lived 'all' chart can outgrow its original resolution. Merge
  // adjacent buckets on the same UTC grid so the oldest fill stays visible.
  while (bucketSeconds > 0 && points.length > TICKS_MAX_POINTS) {
    bucketSeconds *= 2;
    points = sample(points, bucketSeconds * 1_000);
  }
  return {
    ...series,
    snapshot: serverEdge(series),
    ...(partial ? { needsBoundaryRead: true as const } : {}),
    from: partial ? new Date(start).toISOString() : from,
    to,
    tradeCount,
    bucketSeconds,
    truncated: series.truncated || points.length > TICKS_MAX_POINTS,
    points: points.length > TICKS_MAX_POINTS ? points.slice(-TICKS_MAX_POINTS) : points,
  };
}

/** Undefined means no cache write, including for duplicate trade/tick echoes. */
export function appendTickToSeries(
  held: CachedSeries | undefined,
  event: FillEvent,
  range: TickRange = 'all',
): CachedSeries | undefined {
  if (!held || isClosedWindow(held)) return undefined;
  const at = Date.parse(event.ts);
  if (!Number.isFinite(at) || at < Date.parse(held.from)) return undefined;
  const { fillId, ts } = event;
  const quantity = event.type === 'market:tick' ? event.quantity : event.qty;
  const price = event.type === 'market:tick' ? event.lastPrice : event.yesPriceCoin;
  if (
    price == null ||
    !/^[1-9]\d*$/.test(fillId) ||
    !Number.isSafeInteger(quantity) ||
    quantity <= 0
  )
    return undefined;
  const edge = serverEdge(held);
  if (event.type === 'market:tick') {
    if (typeof held.tradeCount === 'number') {
      if (!supersedes(event.tradeCount, held.tradeCount)) return undefined;
    } else if (at <= Date.parse(held.to)) return undefined;
  } else {
    // Comparing against the LIVE last fill would discard every other fill
    // in an intake when the summary arrives first.
    if (
      !supersedes(fillId, edge.lastFillId) ||
      held.received?.includes(fillId) ||
      held.points.some((p) => p.fillId === fillId)
    )
      return undefined;
  }
  const point: CachedTick = {
    ts,
    fillId,
    quantity,
    pYesBp: price * 100,
    trigger: 'trade',
    ...(event.type === 'market:tick' ? { tradeCount: event.tradeCount } : { fromTrade: true }),
  };
  const to = at > Date.parse(held.to) ? ts : held.to;
  const cutoff = range === 'all' ? -Infinity : Date.parse(to) - RANGE_MS[range];
  const from = cutoff > Date.parse(held.from) ? new Date(cutoff).toISOString() : held.from;
  const next = mergeFills(held, [point], point.tradeCount ?? held.tradeCount, from, to);
  // Remember even an interior execution which does not alter the plot.
  // A summary and its trade share one identity. Bound the live tail and
  // let the next active reconciliation checkpoint very busy markets.
  const received = new Set(held.received);
  received.add(fillId);
  next.received = [...received].slice(-TICKS_MAX_POINTS);
  if (event.type === 'market:tick') next.latestTickId = fillId;
  return next;
}

export { appendTickToSeries as appendTick };

/**
 * React Query calls this for local writes and HTTP responses alike. A local
 * write has already merged its fills. A server read supersedes only the
 * trades its snapshot could see, even if its clock is ahead of their times.
 */
export function joinSeries(held: CachedSeries | undefined, incoming: CachedSeries): CachedSeries {
  if (!held || incoming.snapshot || isClosedWindow(incoming)) return incoming;
  const edge = serverEdge(held);
  if (edge.tradeCount > incoming.tradeCount) return held;
  if (isClosedWindow(held)) {
    // A deadline extension may commit after the old window was read as closed.
    // Only a later server read whose open edge passed that read can reopen it.
    return incoming.to === incoming.asOf && Date.parse(incoming.to) > Date.parse(held.asOf)
      ? incoming
      : held;
  }
  const cutoff = Date.parse(incoming.to);
  const from = Date.parse(held.from) > Date.parse(incoming.from) ? held.from : incoming.from;
  const lastId = incoming.points.at(-1)?.fillId;
  const keep = held.points.filter((point) => {
    const at = Date.parse(point.ts);
    if (!Number.isFinite(at) || at < Date.parse(from)) return false;
    if (at > cutoff) return true;
    if (point.tradeCount !== undefined) return point.tradeCount > incoming.tradeCount;
    return point.fromTrade && supersedes(point.fillId, lastId);
  });
  const to = Date.parse(held.to) > cutoff ? held.to : incoming.to;
  if (!keep.length && from === incoming.from)
    return to === incoming.to ? incoming : { ...incoming, to };
  // A later trade can evict the last summary's interior point before its
  // own tick arrives. Keep the known count while the live edge survives.
  const count = keep.length ? Math.max(incoming.tradeCount, held.tradeCount) : incoming.tradeCount;
  const merged = mergeFills(incoming, keep, count, from, to);
  // An empty rolling window has no last ID to filter against. Only
  // executions still inside the joined window can then count as live.
  merged.received =
    lastId && held.received
      ? held.received.filter((id) => supersedes(id, lastId))
      : keep.map((p) => p.fillId);
  if (held.latestTickId && held.tradeCount > incoming.tradeCount)
    merged.latestTickId = held.latestTickId;
  return held.needsBoundaryRead && cutoff < Date.parse(held.to)
    ? { ...merged, needsBoundaryRead: true }
    : merged;
}

// On a range's first read there is no window to patch. Buffer only until
// that exact fetch succeeds, without manufacturing a series or restarting
// a slow fetch on every fill. A cancelled/failed read publishes nothing.
const pending = new WeakMap<Promise<unknown>, FillEvent[]>();
export function applyLiveFill(client: QueryClient, event: FillEvent) {
  for (const query of client
    .getQueryCache()
    .findAll({ queryKey: [...TICKS_KEY, event.marketId] })) {
    const key = query.queryKey;
    const range = key[2] as TickRange;
    // A reconnect marks off-screen ranges stale. A live write would clear
    // that marker before the next mount could fetch the missing history.
    if (query.state.isInvalidated && !query.isActive()) continue;
    const apply = (events: FillEvent[]) => {
      client.setQueryData<CachedSeries>(key, (held) => {
        let next = held;
        for (const fill of events) next = appendTickToSeries(next, fill, range) ?? next;
        return next === held ? undefined : next;
      });
    };
    if (query.state.data !== undefined) {
      apply([event]);
      continue;
    }
    const promise = query.promise;
    if (!promise || query.state.fetchStatus !== 'fetching') continue;
    const buffered = pending.get(promise);
    if (buffered) {
      if (buffered.length <= TICKS_MAX_POINTS) buffered.push(event);
      continue;
    }
    const events = [event];
    pending.set(promise, events);
    void promise.then(
      () => {
        pending.delete(promise);
        if (client.getQueryCache().get(query.queryHash) !== query) return;
        if (events.length > TICKS_MAX_POINTS) {
          void client.invalidateQueries({ queryKey: key, exact: true }, { cancelRefetch: false });
        } else apply(events);
      },
      () => pending.delete(promise),
    );
  }
}
