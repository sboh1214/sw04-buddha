import { BP_MAX } from '@buddha/shared';
import fc from 'fast-check';
import { afterAll, describe, expect, it } from 'vitest';
import {
  CHART_MIN_SPAN_BP,
  CHART_PAD,
  CHART_VIEWBOX,
  type ChartPoint,
  type ChartRow,
  type ChartSeries,
  axisLabels,
  chartDomain,
  chartExtent,
  chartGeometry,
  chartLayout,
  chartSummary,
  formatChartCoin,
  pointerIndex,
  readoutIndex,
  readoutMove,
  sampleForTable,
  toChartPoints,
} from './chart';

const originalTz = process.env.TZ;
afterAll(() => {
  process.env.TZ = originalTz;
});

const BASE = Date.parse('2026-09-07T00:00:00.000Z');
const MINUTE = 60_000;

const point = (minutes: number, bp: number): ChartPoint => ({ t: BASE + minutes * MINUTE, bp });

/** `n` points a minute apart, wandering between 50 and 70 Coin. */
const series = (n: number): ChartPoint[] =>
  Array.from({ length: n }, (_, i) => point(i, 5000 + ((i * 37) % 2000)));

/** How many decimals each number in a path string carries. */
const decimals = (path: string): number[] =>
  [...path.matchAll(/-?\d+(?:\.(\d+))?/g)].map((match) => match[1]?.length ?? 0);

const iso = (minutes: number): string => new Date(BASE + minutes * MINUTE).toISOString();

const wire = (minutes: number, bp: number, id: number, quantity = 3) => ({
  ts: iso(minutes),
  pYesBp: bp,
  quantity,
  fillId: String(id),
});

const answer = (patch: Partial<ChartSeries> = {}): ChartSeries => ({
  from: iso(0),
  to: iso(100),
  tradeCount: 3,
  points: [wire(5, 6000, 1), wire(36, 9100, 2, 7), wire(37, 6100, 3)],
  ...patch,
});

const row = (minutes: number | null, bp: number | null, tradeCount = 3): ChartRow => ({
  bp,
  lastFillAt: minutes === null ? null : iso(minutes),
  tradeCount,
});

const anySeries = fc.array(
  fc.record({ t: fc.integer(), bp: fc.integer({ min: 0, max: BP_MAX }) }),
  { minLength: 1, maxLength: 40 },
);

describe('toChartPoints', () => {
  it('drops malformed or partial executions without manufacturing a time, price or quantity', () => {
    const fill = wire(1, 6100, 1);
    expect(
      toChartPoints([
        { ...fill, ts: 'invalid' },
        { ...fill, pYesBp: NaN },
        { ...fill, pYesBp: BP_MAX + 1 },
        { ...fill, quantity: 0 },
        { ...fill, quantity: 2.5 },
        { ...fill, fillId: '' },
        fill,
        fill,
      ]),
    ).toEqual([{ ...point(1, 6100), quantity: 3, fillId: '1' }]);
  });

  it('keeps distinct executions at the same price and instant in decimal id order', () => {
    const earlier = { ...wire(15, 5100, 3, 11), fillId: '9007199254740992' };
    const later = { ...earlier, fillId: '9007199254740993', quantity: 4 };
    expect(
      toChartPoints([
        later,
        earlier,
        wire(15, 5000, 10, 2),
        wire(15, 5200, 9, 1),
        wire(2, 4800, 8, 5),
      ]).map((p) => p.quantity),
    ).toEqual([5, 1, 2, 11, 4]);
  });
});

describe('chartGeometry', () => {
  it('emits a well-formed solid line, its fill and the dotted hold at every series size', () => {
    const flat = Array.from({ length: 20 }, (_, i) => point(i, 6300));
    for (const points of [series(2), series(500), flat]) {
      const last = points.at(-1)!;
      // A window wider than the points on both sides: the first fill is not on the left edge.
      const domain = chartDomain(points, { t0: BASE - 10 * MINUTE, t1: last.t + 10 * MINUTE });
      const geometry = chartGeometry(points, { domain, lastFillT: last.t });
      const size = String(points.length);
      // SVG silently discards a whole `d` that carries one, so the chart would go blank.
      for (const d of [geometry.solid, geometry.dotted, geometry.area]) {
        expect(d, size).not.toMatch(/NaN|Infinity/);
        // Two decimals everywhere, so the server and the browser emit the same bytes.
        expect(Math.max(...decimals(d)), size).toBeLessThanOrEqual(2);
      }
      // The solid line starts at the first point, not on the left edge (x0 > 0), and ends at
      // the last fill, where the dot is; the dotted hold runs from there to the window's end.
      const x0 = geometry.at[0]!.x * CHART_VIEWBOX.w;
      const xLast = geometry.at.at(-1)!.x * CHART_VIEWBOX.w;
      expect(x0, size).toBeGreaterThan(0);
      expect(geometry.solid.startsWith(`M${String(Math.round(x0 * 100) / 100)},`), size).toBe(true);
      expect(geometry.dotted.startsWith(`M${String(Math.round(xLast * 100) / 100)},`), size).toBe(
        true,
      );
      expect(geometry.dotted.endsWith(`H${String(CHART_VIEWBOX.w)}`), size).toBe(true);
      // The fill is under the solid line only, closed back at its own start.
      expect(
        geometry.area.endsWith(
          `V${String(CHART_VIEWBOX.h)} H${String(Math.round(x0 * 100) / 100)} Z`,
        ),
        size,
      ).toBe(true);
      expect(geometry.dot, size).toEqual(geometry.at.at(-1));
      expect(geometry.at, size).toHaveLength(points.length);
    }
  });

  it('draws nothing at all for an empty series', () => {
    const geometry = chartGeometry([]);
    expect(geometry.solid).toBe('');
    expect(geometry.dotted).toBe('');
    expect(geometry.area).toBe('');
    expect(geometry.dot).toBeNull();
    expect(geometry.at).toEqual([]);
    expect(geometry.domain.hi - geometry.domain.lo).toBe(CHART_MIN_SPAN_BP);
  });

  it('scales x by time, never by index', () => {
    const geometry = chartGeometry([point(0, 6000), point(1, 6100), point(100, 6200)]);
    expect(geometry.at.map((cell) => cell.x)).toEqual([0, 0.01, 1]);
  });

  it('draws one fill as a dot and a dotted hold, with no solid line and no fill', () => {
    // ADR-0135 C3 at one fill: nothing to draw a line between. A burst inside one millisecond
    // has no span either, and stays free of NaN.
    const domain = chartDomain([point(10, 6300)], { t0: BASE, t1: BASE + 100 * MINUTE });
    const one = chartGeometry([point(10, 6300)], { domain });
    expect(one.solid).toBe('');
    expect(one.area).toBe('');
    expect(one.dot?.x).toBe(0.1);
    expect(one.dotted.startsWith('M100,')).toBe(true);
    expect(one.dotted.endsWith('H1000')).toBe(true);
    // A fill 3 seconds before a day's window ends is inside the last x step (1e-4 of a day is
    // 8.64s), so both rounded ends are 1000 — the hold is decided on the unrounded fractions and
    // stays, as a path too short to see; the e2e's dotted count opens 1일 seconds after a fill.
    const day = { t0: BASE, t1: BASE + 24 * 60 * MINUTE };
    const late = [{ t: day.t1 - 3_000, bp: 6300 }];
    const fresh = chartGeometry(late, { domain: chartDomain(late, day) });
    expect(fresh.dotted).not.toBe('');
    expect(fresh.dot).not.toBeNull();
    const burst = chartGeometry([point(0, 6300), point(0, 6400), point(0, 6200)]);
    expect(burst.at.every((cell) => cell.x === 0)).toBe(true);
    expect(`${burst.solid}${burst.dotted}${burst.area}`).not.toMatch(/NaN|Infinity/);
  });

  it('inverts y and keeps both extremes inside the padded box', () => {
    const ys = chartGeometry([point(0, 0), point(1, 5000), point(2, BP_MAX)]).at.map(
      (cell) => cell.y,
    );
    // A higher probability is a smaller y, so an ascending series descends the box.
    expect([...ys].sort((a, b) => b - a)).toEqual(ys);
    for (const y of ys) {
      expect(y).toBeGreaterThanOrEqual(CHART_PAD);
      expect(y).toBeLessThanOrEqual(1 - CHART_PAD);
    }
  });

  it('never writes NaN or Infinity into a path, whatever the series', () => {
    fc.assert(
      fc.property(anySeries, fc.integer(), fc.integer(), (points, a, b) => {
        const window = { t0: Math.min(a, b), t1: Math.max(a, b) };
        const own = chartGeometry(points);
        const windowed = chartGeometry(points, {
          domain: chartDomain(points, window),
          lastFillT: a,
        });
        return [own, windowed].every(
          (g) => !/NaN|Infinity/.test(`${g.solid}|${g.dotted}|${g.area}`),
        );
      }),
      { numRuns: 1000 },
    );
  });

  it('emits byte-identical paths whatever zone the machine is in', () => {
    // The SSR/CSR-identity proxy: a locale or zone leak here is a hydration mismatch and a
    // repaint of the page AC 2 measures.
    const ticks = {
      from: '2026-09-07T00:00:00.000Z',
      to: '2026-09-07T12:00:00.000Z',
      tradeCount: 3,
      points: [
        wire(0, 6100, 1),
        wire(270, 6633, 2),
        { ...wire(555, 5977, 3), ts: '2026-09-07T09:15:30.500Z' },
      ],
    };
    const fill = { bp: 6000, lastFillAt: '2026-09-07T09:15:30.500Z', tradeCount: 3 };
    const paths = new Set<string>();
    for (const tz of ['UTC', 'Asia/Seoul', 'America/New_York']) {
      process.env.TZ = tz;
      const { geometry } = chartLayout(ticks, fill, false);
      paths.add(`${geometry.solid}|${geometry.dotted}|${geometry.area}`);
    }
    expect(paths.size).toBe(1);
  });
});

describe('chartDomain', () => {
  it('widens a narrow span to exactly the floor, centred on the data', () => {
    // 61 to 66 Coin must not read as a flat line, and a 0.2 Coin ripple must not read as a crash.
    expect(chartDomain([point(0, 6100), point(1, 6600)])).toMatchObject({ lo: 5850, hi: 6850 });
    expect(chartDomain([point(0, 6290), point(1, 6310)])).toMatchObject({ lo: 5800, hi: 6800 });
  });

  it('leaves a span wider than the floor alone', () => {
    expect(chartDomain([point(0, 0), point(1, BP_MAX)])).toMatchObject({ lo: 0, hi: BP_MAX });
  });

  it('slides the window back inside the axis rather than squashing it', () => {
    expect(chartDomain([point(0, 0), point(1, 100)])).toMatchObject({ lo: 0, hi: 1000 });
    expect(chartDomain([point(0, 9950), point(1, BP_MAX)])).toMatchObject({
      lo: 9000,
      hi: BP_MAX,
    });
  });

  it('reports the points own time span, or the window it is given', () => {
    expect(chartDomain([point(5, 6000), point(0, 6100)])).toMatchObject({
      t0: BASE,
      t1: BASE + 5 * MINUTE,
    });
    // The series' window (ADR-0139): the x axis is the window, not the fills' span.
    const window = { t0: BASE - MINUTE, t1: BASE + 9 * MINUTE };
    expect(chartDomain([point(5, 6000), point(0, 6100)], window)).toMatchObject(window);
    expect(chartDomain([], window)).toMatchObject(window);
  });

  it('never leaves the axis and never collapses, for any series', () => {
    fc.assert(
      fc.property(anySeries, (points) => {
        const domain = chartDomain(points);
        // The floor is what makes the y divide-by-zero structurally impossible.
        return domain.lo >= 0 && domain.hi <= BP_MAX && domain.hi - domain.lo >= CHART_MIN_SPAN_BP;
      }),
      { numRuns: 1000 },
    );
  });
});

describe('chartLayout', () => {
  it('keeps an intrahour high at the actual instant in the one-day window', () => {
    const layout = chartLayout(answer({ to: iso(24 * 60) }), row(37, 6100), false);
    expect(layout.points).toEqual([
      { ...point(5, 6000), fillId: '1', quantity: 3 },
      { ...point(36, 9100), fillId: '2', quantity: 7 },
      { ...point(37, 6100), fillId: '3', quantity: 3 },
    ]);
    expect(layout.geometry.at[1]).toEqual({ x: 0.025, y: CHART_PAD });
    expect(layout.geometry.solid).toContain('H25 V18');
    expect(layout.lastFill).toMatchObject(point(37, 6100));
  });

  it('draws a step only between executions, then dots and shades just the tail', () => {
    const { geometry } = chartLayout(answer(), row(37, 6100), false);
    expect(geometry.domain).toMatchObject({ t0: BASE, t1: BASE + 100 * MINUTE });
    expect(geometry.dot?.x).toBe(0.37);
    expect(geometry.solid).toMatch(/^M50,.* H360 V18 H370 V/);
    expect(geometry.dotted).toMatch(/^M370,.* H1000$/);
    expect(geometry.shade).toEqual({ x: 370, width: 630 });
    const atEnd = chartLayout(answer({ to: iso(37) }), row(37, 6100), false);
    expect(atEnd.geometry).toMatchObject({ dot: { x: 1 }, dotted: '', shade: null });
  });

  it('complements the same fills, including both extrema and every quantity, for NO', () => {
    const { points, geometry } = chartLayout(answer(), row(37, 6100), false, 'NO');
    expect(points.map((p) => p.bp)).toEqual([4000, 900, 3900]);
    expect(points.map((p) => formatChartCoin(p.bp))).toEqual(['40 Coin', '9 Coin', '39 Coin']);
    expect(points[1]).toEqual({ ...point(36, 900), fillId: '2', quantity: 7 });
    expect(geometry.at[1]).toEqual({ x: 0.36, y: 1 - CHART_PAD });
    expect(geometry.shade).toEqual({ x: 370, width: 630 });
  });

  it('shows a single real dot for one fill and nothing for a never-traded market', () => {
    const one = chartLayout(
      answer({ points: [wire(37, 6100, 1)], tradeCount: 1 }),
      row(37, 6100, 1),
      false,
    );
    expect(one.geometry).toMatchObject({
      solid: '',
      area: '',
      dot: { x: 0.37 },
      shade: { x: 370, width: 630 },
    });
    const none = chartLayout(answer({ tradeCount: 0, points: [] }), row(null, null, 0), false);
    expect(none.lastFill).toBeNull();
    expect(none.points).toEqual([]);
    expect(none.geometry).toMatchObject({
      solid: '',
      dotted: '',
      area: '',
      dot: null,
      shade: null,
      at: [],
    });
  });

  it('holds an older fill over the whole quiet window, with no point on its left edge', () => {
    for (const points of [[], [wire(-30, 6000, 3)]]) {
      const quiet = chartLayout(answer({ points }), row(-30, 6000), false, 'NO');
      expect(quiet.points).toEqual([]);
      expect(quiet.lastFill).toMatchObject(point(-30, 4000));
      expect(quiet.geometry).toMatchObject({
        solid: '',
        dot: null,
        at: [],
        dotted: 'M0,150 H1000',
        shade: { x: 0, width: 1000 },
      });
    }
  });

  it('never uses a newer snapshot to invent a fill size or assert there were no trades', () => {
    for (const minutes of [37, 45, 120]) {
      const stale = chartLayout(answer(), row(minutes, 7300, 4), false);
      expect(stale.catchingUp).toBe(true);
      expect(stale.lastFill).toEqual(point(minutes, 7300));
      expect(stale.points.at(-1)).toMatchObject({ ...point(37, 6100), quantity: 3 });
      expect(stale.geometry).toMatchObject({ dot: null, dotted: '', shade: null });
      expect(stale.geometry.domain.t1).toBe(BASE + Math.max(100, minutes) * MINUTE);
    }
    const first = chartLayout(answer({ points: [], tradeCount: 0 }), row(3, 5300, 1), false);
    expect(first.points).toEqual([]);
    expect(first.catchingUp).toBe(true);
    expect(first.geometry.dot).toBeNull();
  });

  it('lets an actual live execution extend an open window but never a closed window', () => {
    const series = answer({ tradeCount: 4, points: [...answer().points, wire(120, 6500, 4)] });
    const live = chartLayout(series, row(37, 6100, 3), false);
    expect(live.geometry.domain.t1).toBe(BASE + 120 * MINUTE);
    expect(live.lastFill).toMatchObject(point(120, 6500));
    expect(live.geometry.dot?.x).toBe(1);
    const ended = chartLayout(series, row(120, 6500, 4), true);
    expect(ended.geometry.domain.t1).toBe(BASE + 100 * MINUTE);
    expect(ended.lastFill).toMatchObject(point(37, 6100));
    expect(ended.geometry.dot?.x).toBe(0.37);
  });
});

describe('pointerIndex', () => {
  const at = [
    { x: 0.1, y: 0.2 },
    { x: 0.5, y: 0.7 },
    { x: 0.9, y: 0.2 },
  ];
  it('uses the plot coordinates and clamps the gutter to the last execution', () => {
    expect(pointerIndex(at, 0.49, 0, 240)).toBe(1);
    expect(pointerIndex(at, -1, 1, 240)).toBe(0);
    expect(pointerIndex(at, 2, 0, 240)).toBe(2);
    expect(pointerIndex(at, NaN, 0, 240)).toBe(0);
    expect(pointerIndex([], 0.5, 0.5, 240)).toBe(-1);
  });

  it('selects an extreme by height when several fills share a pixel on a narrow screen', () => {
    const at = [
      { x: 0.5, y: 0.2 },
      { x: 0.5, y: 0.7 },
      { x: 0.501, y: 0.4 },
    ];
    expect(pointerIndex(at, 0.5, 0.95, 240)).toBe(1);
    expect(pointerIndex(at, 0.5, 0, 240)).toBe(0);
    expect(pointerIndex(at, 0.5, 0.45, 240)).toBe(2);
  });
});

describe('axisLabels', () => {
  it('names whole Coin values at the top, middle and bottom of the floating window', () => {
    // Mandatory, not decorative: the window floats, so an unlabelled axis would be a lie. The
    // window is 58.5 to 68.5 Coin; the labels are whole Coin values inside it (ADR-0139), each drawn
    // where its value is.
    const rows = axisLabels(chartDomain([point(0, 6100), point(1, 6600)]));
    expect(rows.map((row) => row.bp)).toEqual([6800, 6400, 5900]);
    expect(rows.map((row) => formatChartCoin(row.bp))).toEqual(['68 Coin', '64 Coin', '59 Coin']);
    expect(rows[0]?.y).toBeCloseTo(CHART_PAD + 0.05 * (1 - 2 * CHART_PAD), 4);
    expect(rows[1]?.y).toBeCloseTo(CHART_PAD + 0.45 * (1 - 2 * CHART_PAD), 4);
    expect(rows[2]?.y).toBeCloseTo(CHART_PAD + 0.95 * (1 - 2 * CHART_PAD), 4);
  });
});

describe('chartSummary', () => {
  const labels = { start: '시작', high: '최고', low: '최저', current: '현재' };

  it('reads the whole series as one sentence', () => {
    const points = [point(0, 6100), point(1, 6600), point(2, 6000), point(3, 6300)];
    expect(chartSummary(points, labels)).toBe(
      '시작 61 Coin, 최고 66 Coin, 최저 60 Coin, 현재 63 Coin',
    );
    expect(chartExtent(points)).toEqual({ first: 6100, min: 6000, max: 6600, last: 6300 });
    // An ended market's last word is '마지막' (ADR-0139); every number is in whole Coin.
    expect(chartSummary(points, { ...labels, current: '마지막' })).toBe(
      '시작 61 Coin, 최고 66 Coin, 최저 60 Coin, 마지막 63 Coin',
    );
    expect([6300, 6349, 6350].map(formatChartCoin)).toEqual(['63 Coin', '63 Coin', '64 Coin']);
  });

  it('says nothing about an empty series', () => {
    expect(chartSummary([], labels)).toBe('');
    expect(chartExtent([])).toBeUndefined();
  });
});

describe('sampleForTable', () => {
  it('caps the screen-reader table while keeping both ends', () => {
    const points = series(500);
    const rows = sampleForTable(points, 12);
    expect(rows).toHaveLength(12);
    expect(rows[0]).toEqual(points[0]);
    expect(rows[11]).toEqual(points[499]);
    expect(chartExtent(rows)).toEqual(chartExtent(points));
    expect(new Set(rows.map((row) => row.t)).size).toBe(12);
  });

  it('returns a short series unchanged, without handing back the caller array', () => {
    const points = series(3);
    const rows = sampleForTable(points, 12);
    expect(rows).toEqual(points);
    expect(rows).not.toBe(points);
  });

  it('keeps the newest reading when there is room for one row', () => {
    const points = series(5);
    expect(sampleForTable(points, 1)).toEqual([points[4]]);
    expect(sampleForTable(points, 0)).toEqual([]);
  });
});

describe('readoutIndex', () => {
  it('resolves a held index against the series that is on screen NOW', () => {
    // THE HAZARD: `['ticks', id, range]` is a ROLLING window — the client sends a duration and
    // the server closes it on its own clock — and the sampler keeps only the boundaries whose
    // value changed plus the ends. So the SAME range answers FEWER points as old changes slide
    // off the left edge, on any focus refetch past the 30s staleTime. A readout parked at the
    // right edge (where the keyboard enters) then pointed past the end and both the reading and
    // the crosshair vanished with nothing said.
    expect(readoutIndex(212, 182)).toBe(181);
    expect(readoutIndex(217, 218)).toBe(217);
  });

  it('never invents a selection the reader did not make', () => {
    // `null` is "nothing selected" and must stay that; a negative is the same statement. Lifting
    // either to 0 would draw a crosshair on the oldest point of a chart nobody pointed at.
    expect(readoutIndex(null, 182)).toBe(-1);
    expect(readoutIndex(-1, 182)).toBe(-1);
    expect(readoutIndex(5, 0)).toBe(-1);
  });

  it('always lands inside the series, for any index and any length', () => {
    fc.assert(
      fc.property(fc.nat({ max: 10_000 }), fc.integer({ min: 1, max: 5_000 }), (held, length) => {
        const index = readoutIndex(held, length);
        expect(index).toBeGreaterThanOrEqual(0);
        expect(index).toBeLessThan(length);
      }),
    );
  });
});

describe('readoutMove', () => {
  it('clamps a stale index BEFORE stepping it, which is the whole repair', () => {
    // THE REGRESSION: the component computed `current - 1` from the index it was still holding,
    // so after a 218 -> 182 shrink ArrowLeft walked 211, 210, 209 … — 31 presses that each moved
    // a number the series no longer had and left the readout blank. Clamping first means one
    // press moves one point, from the right edge where the readout actually is.
    expect(readoutMove('ArrowLeft', 212, 182)).toEqual({ kind: 'move', index: 180 });
    expect(readoutMove('ArrowLeft', 0, 182)).toEqual({ kind: 'move', index: 0 });
  });

  it('recovers in one press on every other handled key, as it always did', () => {
    // These three already clamped, which is why only ArrowLeft showed the symptom — worth
    // pinning so the repair cannot regress them into the same walk.
    expect(readoutMove('ArrowRight', 212, 182)).toEqual({ kind: 'move', index: 181 });
    expect(readoutMove('End', 212, 182)).toEqual({ kind: 'move', index: 181 });
    expect(readoutMove('Home', 212, 182)).toEqual({ kind: 'move', index: 0 });
    expect(readoutMove('Escape', 212, 182)).toEqual({ kind: 'clear' });
  });

  it('enters at the right edge, and cannot overshoot it', () => {
    expect(readoutMove('ArrowLeft', null, 182)).toEqual({ kind: 'move', index: 180 });
    expect(readoutMove('ArrowRight', null, 182)).toEqual({ kind: 'move', index: 181 });
  });

  it('leaves an unhandled key, and an empty series, to the page', () => {
    // The empty case must answer `ignore` rather than clamp to -1: -1 LATCHES in state and kills
    // the readout for the rest of the mount even once the series arrives, and the arrow keys
    // have to keep scrolling the page while there is nothing to move through.
    expect(readoutMove('a', 5, 182)).toEqual({ kind: 'ignore' });
    for (const key of ['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape']) {
      expect(readoutMove(key, 3, 0), key).toEqual({ kind: 'ignore' });
    }
  });
});
