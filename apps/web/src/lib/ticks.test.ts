import {
  MARKET_STATUSES,
  type MarketTickEvent,
  type MarketTradeEvent,
  TICKS_MAX_POINTS,
} from '@buddha/shared';
import fc from 'fast-check';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { type PriceSeries, type PriceTick } from './api';
import {
  DEFAULT_TICK_RANGE,
  LIVE_REFRESH_MS,
  type CachedSeries,
  tickRefreshInterval,
  TICK_RANGES,
  appendTickToSeries,
  initialTickRange,
  isClosedWindow,
  joinSeries,
  tickRangeWindowSeconds,
  ticksQueryFor,
  ticksQueryOptions,
} from './ticks';

const originalTz = process.env.TZ;
afterAll(() => {
  process.env.TZ = originalTz;
});

const ZONES = ['UTC', 'Asia/Seoul', 'America/New_York'];
const MARKET_ID = '3f7d0a4c-2b19-4d5e-8a61-0c9e4b7f2d13';
const NOON = Date.parse('2026-09-07T12:00:00.000Z');
const MINUTE = 60 * 1000;

/** A `1m` request the server coarsened to an hourly grid — the ordinary answer for a day. */
function series(overrides: Partial<PriceSeries> = {}): PriceSeries {
  const to = overrides.to ?? '2026-09-07T01:00:00.000Z';
  return {
    resolution: '1m',
    bucketSeconds: 3600,
    from: '2026-09-07T00:00:00.000Z',
    to,
    truncated: false,
    tradeCount: 41,
    // Read where the window ends, as the server answers an open window (`asOf === to`,
    // `isClosedWindow`), unless the override names its own `asOf`.
    asOf: to,
    points: [
      fill('40', 4000, '2026-09-07T00:00:00.000Z'),
      fill('41', 4200, '2026-09-07T01:00:00.000Z'),
    ],
    ...overrides,
  };
}

function tick(ts: string, bp = 5000, tradeCount = 42): MarketTickEvent {
  if (bp % 100 !== 0) throw new Error(`a fill price is a whole percent, not ${String(bp)}bp`);
  return {
    type: 'market:tick',
    marketId: MARKET_ID,
    lastPrice: bp / 100,
    fillId: String(tradeCount),
    quantity: 3,
    volumeCoin: '12000',
    tradeCount,
    traderCount: 5,
    statsRevision: String(tradeCount),
    ts,
  };
}

describe('TICK_RANGES', () => {
  it('opens on a range it actually offers', () => {
    expect(TICK_RANGES).toEqual(['1H', '1D', '1W', 'all']);
    expect(ticksQueryFor('1H')).toEqual({ windowSeconds: 3600, resolution: '1m' });
    expect(DEFAULT_TICK_RANGE).toBe('1D');
  });

  // ADR-0135 C1·C4: 1일 until trading has ended, 전체 (개장~실제 거래 종료) after it.
  it.each([...MARKET_STATUSES])('opens a %s market on its range', (status) => {
    const range = initialTickRange(status);
    expect(TICK_RANGES).toContain(range);
    expect(range).toBe(
      ['draft', 'review', 'scheduled', 'open', 'paused'].includes(status) ? '1D' : 'all',
    );
  });
});

describe('tickRangeWindowSeconds', () => {
  it("answers a DURATION, which is the one thing a visitor's clock measures correctly", () => {
    expect(tickRangeWindowSeconds('1D')).toBe(24 * 60 * 60);
    expect(tickRangeWindowSeconds('1W')).toBe(7 * 24 * 60 * 60);
  });

  it('has no window for the whole life of the market — only the server knows the open', () => {
    expect(tickRangeWindowSeconds('all')).toBeUndefined();
  });
});

describe('ticksQueryFor', () => {
  it('asks for the resolution the range means', () => {
    for (const tz of ZONES) {
      process.env.TZ = tz;
      expect(ticksQueryFor('1D').resolution, tz).toBe('1m');
      expect(ticksQueryFor('1W').resolution, tz).toBe('1h');
      expect(ticksQueryFor('all').resolution, tz).toBe('1h');
    }
  });

  it('names NEITHER end of the window as an instant, which is the whole fix', () => {
    // THE HAZARD: `from` used to be `Date.now()` minus the range while the server closed `to` on
    // the DATABASE clock — one end measured on each machine, so the served span was wrong by the
    // visitor's skew (25h an hour slow, 23h an hour fast). Past a full day fast the request
    // inverted, the server clamped it to a single instant, and the chart's accessible summary
    // then asserted `시작 61%, 최고 61%, 최저 61%` on a day that had opened at 41%.
    expect(Object.keys(ticksQueryFor('1D')).sort()).toEqual(['resolution', 'windowSeconds']);
    expect(Object.keys(ticksQueryFor('1W')).sort()).toEqual(['resolution', 'windowSeconds']);
    // 'all' was always immune: it names no lower bound at all.
    expect(Object.keys(ticksQueryFor('all'))).toEqual(['resolution']);
  });

  it('reads the same in every zone and at every instant, so it needs no clock at all', () => {
    // The old bound had to be floored onto a stride so a server render and its hydration agreed;
    // a duration is the same number whenever it is asked for, so that quantisation is gone.
    for (const tz of ZONES) {
      process.env.TZ = tz;
      expect(ticksQueryFor('1D'), tz).toEqual({ windowSeconds: 86_400, resolution: '1m' });
    }
    fc.assert(
      fc.property(fc.integer({ min: 0, max: MINUTE - 1 }), () => {
        expect(ticksQueryFor('1D').windowSeconds).toBe(86_400);
      }),
    );
  });
});

describe('ticksQueryOptions', () => {
  it('keys on the range token, never on the window it means', () => {
    // The bug this pins: a Date.now()-derived `from` in the key changes it every render, so
    // every render is a cache miss and the query refetches forever.
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-09-07T12:00:00.000Z'));
      const first = ticksQueryOptions(MARKET_ID, '1D').queryKey;
      vi.setSystemTime(new Date('2026-09-07T12:00:01.000Z'));
      const aSecondLater = ticksQueryOptions(MARKET_ID, '1D').queryKey;
      // Across a stride boundary too, or a quantised `from` in the key would slip through.
      vi.setSystemTime(new Date('2026-09-07T12:01:30.000Z'));
      const aMinuteLater = ticksQueryOptions(MARKET_ID, '1D').queryKey;

      expect(first).toEqual(['ticks', MARKET_ID, '1D']);
      expect(aSecondLater).toEqual(first);
      expect(aMinuteLater).toEqual(first);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keys each range apart', () => {
    expect(ticksQueryOptions(MARKET_ID, 'all').queryKey).toEqual(['ticks', MARKET_ID, 'all']);
  });
});

const TIME = '2026-09-07T01:30:00.000Z';
const NEXT = '2026-09-07T02:00:00.000Z';
function trade(fillId: string, price: number, qty = 3, ts = TIME): MarketTradeEvent {
  return {
    type: 'market:trade',
    marketId: MARKET_ID,
    fillId,
    outcome: 'YES',
    priceCoin: price,
    yesPriceCoin: price,
    qty,
    amountCoin: String(qty * price),
    ts,
  };
}

function fill(fillId: string, pYesBp: number, ts = TIME, quantity = 3): PriceTick {
  return { ts, fillId, pYesBp, quantity, trigger: 'trade' };
}

function apply(held: CachedSeries, ...events: (MarketTickEvent | MarketTradeEvent)[]) {
  for (const event of events) held = appendTickToSeries(held, event) ?? held;
  return held;
}

describe('live fill sampling', () => {
  it('keeps the first, earliest minimum, earliest maximum and last actual executions in order', () => {
    const held = series();
    const before = structuredClone(held);
    const merged = apply(
      held,
      tick(TIME, 4600, 47),
      trade('44', 80, 4),
      trade('42', 20, 2),
      trade('46', 80, 6),
      trade('45', 20, 5),
      trade('43', 50),
      trade('47', 46),
    );
    expect(held).toEqual(before);
    expect(merged.points).toMatchObject([
      ...held.points,
      fill('42', 2000, TIME, 2),
      fill('44', 8000, TIME, 4),
      fill('47', 4600),
    ]);
    expect(merged.tradeCount).toBe(47);
    expect(merged.to).toBe(TIME);
    expect(merged.from).toBe(held.from);
    expect(merged.bucketSeconds).toBe(held.bucketSeconds);
    expect(appendTickToSeries(merged, trade('47', 46))).toBeUndefined();
    expect(appendTickToSeries(merged, tick(TIME, 4600, 47))).toBeUndefined();
    expect(appendTickToSeries(merged, trade('45', 20))).toBeUndefined();
  });

  it('matches a chronological bucket reduction across arbitrary prices and reversed delivery', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 99 }), { minLength: 1, maxLength: 24 }),
        (prices) => {
          const events = prices.map((p, i) => trade(String(42 + i), p, i + 1, NEXT));
          const final = events.at(-1)!;
          const summary = {
            ...tick(NEXT, final.yesPriceCoin * 100, 41 + prices.length),
            quantity: final.qty,
          };
          const wanted = new Set([
            0,
            prices.indexOf(Math.min(...prices)),
            prices.indexOf(Math.max(...prices)),
            prices.length - 1,
          ]);
          const expected = events
            .filter((_, i) => wanted.has(i))
            .map((event) => [event.fillId, event.yesPriceCoin * 100, event.qty]);
          for (const result of [
            apply(series(), summary, ...events.toReversed()),
            apply(series(), ...events, summary),
          ]) {
            expect(result.tradeCount).toBe(summary.tradeCount);
            expect(result.points.slice(2).map((p) => [p.fillId, p.pYesBp, p.quantity])).toEqual(
              expected,
            );
          }
        },
      ),
    );
  });

  it('compares decimal fill IDs numerically without losing precision at a shared timestamp', () => {
    const held = series({ points: [], tradeCount: 0, resolution: 'raw', bucketSeconds: 0 });
    const ids = ['9', '10', '9007199254740992', '9007199254740993'];
    const newest = { ...tick(TIME, 6500, 4), fillId: ids[3]! };
    const arrived = apply(held, ...ids.toReversed().map((id) => trade(id, 65)));
    expect(arrived.tradeCount).toBe(0);
    const merged = apply(arrived, newest);
    expect(merged.tradeCount).toBe(4);
    expect(merged.points.map((p) => p.fillId)).toEqual(ids);
    expect(merged.points.at(-1)?.tradeCount).toBe(4);
  });

  it('bins by absolute UTC boundaries, preserves different quantities at identical prices, and leaves raw fills unbucketed', () => {
    const before = '2026-09-07T01:59:59.999Z';
    const merged = apply(
      series(),
      trade('42', 42, 9, before),
      trade('43', 42, 8, NEXT),
      trade('44', 42, 2, NEXT),
      trade('45', 42, 7, NEXT),
    );
    expect(merged.points).toMatchObject([
      ...series().points,
      fill('42', 4200, before, 9),
      fill('43', 4200, NEXT, 8),
      fill('45', 4200, NEXT, 7),
    ]);
    const raw = apply(
      series({ resolution: 'raw', bucketSeconds: 0 }),
      trade('42', 42),
      trade('43', 42),
      trade('44', 42),
    );
    expect(raw.points.map((point) => point.fillId)).toEqual(['40', '41', '42', '43', '44']);
  });

  it('ignores late summaries, already sampled trades, no-price and malformed events and closed windows', () => {
    const held = series();
    for (const event of [
      tick(NEXT, 5000, 41),
      tick(NEXT, 5000, 40),
      trade('41', 42),
      trade('39', 50),
      tick('bad'),
      trade('42', 50, 0),
      { ...tick(TIME), lastPrice: null },
      { ...tick(TIME), quantity: 0 },
      tick('2026-09-06T23:59:59.999Z'),
    ]) {
      expect(appendTickToSeries(held, event)).toBeUndefined();
    }
    expect(appendTickToSeries(undefined, tick(TIME))).toBeUndefined();
    expect(appendTickToSeries(series({ asOf: NEXT }), tick(TIME))).toBeUndefined();
    expect(appendTickToSeries(series({ points: [] }), tick(TIME))?.points).toMatchObject([
      fill('42', 5000),
    ]);
    const legacy = { ...held, tradeCount: undefined } as unknown as PriceSeries;
    expect(appendTickToSeries(legacy, tick(TIME))).toBeDefined();
    expect(appendTickToSeries(legacy, tick(held.to))).toBeUndefined();
  });

  it('takes a later fill even if the server clock was already ahead, without erasing same-ms executions', () => {
    const held = series({ to: '2026-09-07T01:00:00.004Z' });
    const next = appendTickToSeries(held, tick(held.points[1]!.ts, 6300))!;
    expect(next.points).toMatchObject([...held.points, fill('42', 6300, held.points[1]!.ts)]);
    expect(next.to).toBe(held.to);
    expect(next.tradeCount).toBe(42);
  });

  it('keeps a partially clipped bucket intact until the server restores its true opening fill', () => {
    const second = (n: number) =>
      new Date(Date.parse('2026-09-07T00:00:00.000Z') + n * 1000).toISOString();
    const old = series({
      bucketSeconds: 60,
      points: [
        fill('38', 1000, second(1)),
        fill('40', 7000, second(3)),
        fill('41', 4000, second(4)),
      ],
    });
    const live = appendTickToSeries(old, tick(second(3602)), '1H')!;
    expect(live.from).toBe(old.from);
    expect(live.points[0]?.pYesBp).toBe(1000);
    expect(tickRefreshInterval(live, '1H')).toBe(3_000);
    const exact = series({
      from: second(2),
      to: second(3602),
      bucketSeconds: 60,
      tradeCount: 42,
      points: [fill('39', 2000, second(2)), ...live.points.slice(1)],
    });
    expect(joinSeries(live, exact)).toBe(exact);
    expect(tickRefreshInterval(exact, '1H')).toBe(MINUTE);
  });

  it('slides only relative windows and retains the inclusive left endpoint', () => {
    const merged = appendTickToSeries(series(), tick(NEXT), '1H')!;
    expect(merged.from).toBe(series().to);
    expect(merged.points.map((p) => p.fillId)).toEqual(['41', '42']);
    expect(appendTickToSeries(series(), tick(NEXT), 'all')!.from).toBe(series().from);
  });

  it('preserves the oldest all-range fill when coarsening, but bounds raw by the newest fills', () => {
    const points = Array.from({ length: TICKS_MAX_POINTS }, (_, i) =>
      fill(String(i + 1), 4000 + i, new Date(NOON + i * MINUTE).toISOString()),
    );
    const at = new Date(NOON + TICKS_MAX_POINTS * MINUTE).toISOString();
    const held = series({
      bucketSeconds: 60,
      tradeCount: TICKS_MAX_POINTS,
      points,
      to: points.at(-1)!.ts,
    });
    const event = tick(at, 6300, TICKS_MAX_POINTS + 1);
    const coarse = apply(held, event);
    expect(coarse.points.length).toBeLessThanOrEqual(TICKS_MAX_POINTS);
    expect(coarse.points[0]).toEqual(points[0]);
    expect(coarse.points.at(-1)?.ts).toBe(at);
    const raw = apply({ ...held, resolution: 'raw', bucketSeconds: 0 }, event);
    expect(raw.points).toHaveLength(TICKS_MAX_POINTS);
    expect(raw.points[0]).toEqual(points[1]);
    expect(raw.truncated).toBe(true);
  });
});

describe('joinSeries', () => {
  const live = () => apply(series(), tick(TIME, 6000, 44), trade('43', 90), trade('42', 20));
  it('retains uncommitted-to-the-snapshot fills and their exact timestamps under a refetch', () => {
    const held = live();
    const lagging = series({ to: NEXT, truncated: true });
    const joined = joinSeries(held, lagging);
    expect(joined.points).toEqual(held.points);
    expect(joined.tradeCount).toBe(44);
    expect(joined.truncated).toBe(true);
    expect(joined.to).toBe(NEXT);
    expect(joinSeries(joined, lagging)).toEqual(joined);
    expect(joinSeries(joined, series()).to).toBe(NEXT);
  });

  it('keeps same-ms fills beyond an older right edge and accepts the authoritative catch-up exactly once', () => {
    const held = live();
    expect(joinSeries(held, series()).points).toEqual(held.points);
    const caught = series({
      tradeCount: 44,
      to: NEXT,
      points: [...series().points, fill('42', 2000), fill('43', 9000), fill('44', 6000)],
    });
    expect(joinSeries(held, caught)).toBe(caught);
    expect(joinSeries(undefined, caught)).toBe(caught);
    expect(joinSeries(caught, series())).toBe(caught);
    expect(appendTickToSeries(caught, trade('42', 20))).toBeUndefined();
    expect(appendTickToSeries(caught, tick(TIME, 6000, 44))).toBeUndefined();
  });

  it('retains a trade before its summary and discards it when a later snapshot omits an interior fill', () => {
    const partial = apply(series(), trade('42', 50));
    const lagging = series({ to: NEXT });
    const joined = joinSeries(partial, lagging);
    expect(joined.points.at(-1)?.fillId).toBe('42');
    expect(joined.tradeCount).toBe(41);
    const caught = series({
      to: NEXT,
      tradeCount: 43,
      points: [...series().points, fill('43', 6300)],
    });
    expect(joinSeries(joined, caught)).toBe(caught);
    expect(appendTickToSeries(caught, trade('42', 50))).toBeUndefined();
  });

  it('keeps a counter if a later trade displaces its summary before the next tick', () => {
    const held = apply(series(), tick(TIME, 5000, 42), trade('43', 60));
    expect(held.points.map((point) => point.fillId)).toEqual(['40', '41', '43']);
    const joined = joinSeries(held, series({ to: NEXT }));
    expect(joined.tradeCount).toBe(42);
    expect(joined.points).toEqual(held.points);
    const caught = apply(joined, tick(TIME, 6000, 43));
    expect(caught.tradeCount).toBe(43);
    expect(caught.points.map((point) => point.fillId)).toEqual(['40', '41', '43']);
  });

  it('does not resurrect expired points or publish an older open answer after a close', () => {
    const slid = series({
      from: '2026-09-08T00:00:00.000Z',
      to: '2026-09-08T01:00:00.000Z',
      points: [],
    });
    expect(joinSeries(live(), slid)).toBe(slid);
    const closed = series({ asOf: NEXT });
    expect(isClosedWindow(closed)).toBe(true);
    expect(isClosedWindow(live())).toBe(false);
    expect(joinSeries(live(), closed)).toBe(closed);
    expect(joinSeries(closed, series())).toBe(closed);
    expect(joinSeries(series({ to: NEXT }), series()).to).toBe(NEXT);
  });

  it('reopens after a later read proves the trading deadline was extended', () => {
    const closed = series({ asOf: TIME });
    expect(tickRefreshInterval(closed, '1D', 42)).toBe(3_000);
    expect(appendTickToSeries(closed, tick(NEXT))).toBeUndefined();
    const extended = series({
      to: NEXT,
      tradeCount: 42,
      points: [...closed.points, fill('42', 5000, NEXT)],
    });
    const recovered = joinSeries(closed, extended);
    expect(recovered).toBe(extended);
    expect(tickRefreshInterval(recovered, '1D', 42)).toBe(LIVE_REFRESH_MS);
    expect(appendTickToSeries(recovered, tick(NEXT, 5100, 43))?.tradeCount).toBe(43);
    // The extension itself need not add a trade, but neither clock nor count may regress.
    expect(joinSeries(closed, series({ to: NEXT })).to).toBe(NEXT);
    expect(joinSeries(closed, series({ to: TIME }))).toBe(closed);
    expect(joinSeries(closed, series({ to: NEXT, tradeCount: 40 }))).toBe(closed);
  });

  it('uses the incoming stride while keeping a bounded raw tail', () => {
    const raw = series({ tradeCount: 0, bucketSeconds: 0, resolution: 'raw', points: [] });
    const events = Array.from({ length: TICKS_MAX_POINTS + 1 }, (_, i) =>
      trade(String(i + 1), 42, 3, new Date(NOON + i * MINUTE).toISOString()),
    );
    const held = apply(raw, ...events);
    const joined = joinSeries(held, raw);
    expect(joined.points).toHaveLength(TICKS_MAX_POINTS);
    expect(joined.points.at(-1)?.fillId).toBe(events.at(-1)?.fillId);
    const coarser = joinSeries(held, { ...raw, bucketSeconds: 3600, resolution: '1h' });
    expect(coarser.points.length).toBeLessThan(25);
    expect(coarser.to).toBe(held.to);
  });
});

describe('tickRefreshInterval', () => {
  it('counts distinct received IDs even if repeated prices remove interior chart points', () => {
    const full = apply(
      series(),
      tick(TIME, 4200, 44),
      trade('44', 42),
      trade('43', 42),
      trade('42', 42),
      trade('43', 42),
    );
    expect(full.points.map((p) => p.fillId)).toEqual(['40', '41', '44']);
    expect(tickRefreshInterval(full, 'all', 44)).toBe(LIVE_REFRESH_MS);
    expect(tickRefreshInterval(joinSeries(full, series()), 'all', 44)).toBe(LIVE_REFRESH_MS);
  });
  it('never substitutes a newer trade for a lost execution from the last summary', () => {
    const live = apply(series(), tick(TIME, 4200, 43), trade('44', 42));
    expect(tickRefreshInterval(live, 'all', 43)).toBe(3_000);
    const caught = apply(live, trade('42', 60), tick(TIME, 4200, 44));
    expect(tickRefreshInterval(caught, 'all', 44)).toBe(LIVE_REFRESH_MS);
  });
  it('drops expired IDs when a live tail is joined to an empty intervening window', () => {
    const live = apply(series(), tick(TIME, 4200, 42), tick('2026-09-07T04:00:00.000Z', 4500, 43));
    const empty = series({
      tradeCount: 42,
      points: [],
      from: NEXT,
      to: '2026-09-07T03:00:00.000Z',
    });
    const joined = joinSeries(live, empty);
    expect(joined.received).toEqual(['43']);
    expect(tickRefreshInterval(joined, '1H', 43)).toBe(MINUTE);
  });
  it('detects a missing interior trade after the cumulative count has advanced', () => {
    const jump = appendTickToSeries(series(), tick(TIME, 6000, 43))!;
    expect(tickRefreshInterval(jump, 'all', 43)).toBe(3_000);
    const full = appendTickToSeries(jump, trade('42', 90))!;
    expect(tickRefreshInterval(full, 'all', 43)).toBe(LIVE_REFRESH_MS);
  });
  it('permits a quiet window or missed-fill refresh and stops at close', () => {
    expect(tickRefreshInterval(series(), '1H', 41)).toBe(MINUTE);
    expect(tickRefreshInterval(series(), '1D')).toBe(5 * MINUTE);
    expect(tickRefreshInterval(series(), 'all', 42)).toBe(3_000);
    expect(tickRefreshInterval(series({ asOf: NEXT }), '1W', 42)).toBe(3_000);
    expect(tickRefreshInterval(series({ asOf: NEXT }), '1W', 41)).toBe(false);
    expect(tickRefreshInterval(undefined, '1H')).toBe(false);
  });
});
