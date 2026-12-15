import { BP_MAX } from '@buddha/shared';

/**
 * SVG geometry for the probability chart (PLAN 11.4). Presentation only: the market stores YES prices.
 * The optional NO view complements the same fills and always keeps their times and quantities.
 *
 * Everything is laid out in a fixed 1000x300 user-space box that the browser stretches
 * (`preserveAspectRatio="none"` + `vector-effect="non-scaling-stroke"`), so nothing measures
 * the DOM: the same markup is correct on the server, at 375px and at 1280px. Two rules keep
 * the server's and the browser's `d` strings byte-identical — which is what stops React from
 * reporting a hydration mismatch and repainting the very page AC 2 measures. First, every
 * instant is a parameter; there is no `Date.now()`, no `new Date()` and no `Math.random()` in
 * this module (the repo's idiom, `isClosingSoon(market, now)`). Second, every emitted
 * coordinate is rounded, so no float tail can differ between two runtimes. For the same
 * reason there is no `Intl`, no date formatting and no locale-dependent conversion here.
 *
 * The output must also never contain `NaN` or `Infinity`: SVG silently discards a whole path
 * that carries one, so the chart would go blank with no error. Every division below is either
 * structurally safe (the y span has a floor) or passes through `clamp01`, which maps `NaN` to
 * 0 rather than letting it reach a path string.
 */

/** The user-space box every path is drawn in; the browser scales it to the rendered size. */
export const CHART_VIEWBOX = { w: 1000, h: 300 } as const;

/**
 * Smallest y span the axis may show, in basis points (10 percentage points). A-M4-1: neither
 * a fixed 0..100% axis (a 61%->66% market would be a flat line at mid-height) nor a free
 * min/max fit (a 0.2%p ripple would fill the frame and read as a crash, against PLAN 11.1-5).
 */
export const CHART_MIN_SPAN_BP = 1000;

/** Fraction of the box height kept clear above and below the curve, so the stroke never clips. */
export const CHART_PAD = 0.06;

export type ChartSide = 'YES' | 'NO';

/** One actual execution. The id stays a decimal string, including above Number.MAX_SAFE_INTEGER. */
export interface ChartTick {
  readonly ts: string;
  readonly pYesBp: number;
  readonly fillId: string;
  readonly quantity: number;
}

export interface ChartPoint {
  readonly t: number;
  readonly bp: number;
}

export interface ChartFill extends ChartPoint {
  readonly fillId: string;
  readonly quantity: number;
}

/** The window the axes describe. `hi - lo >= CHART_MIN_SPAN_BP` always. */
export interface ChartDomain {
  readonly t0: number;
  readonly t1: number;
  readonly lo: number;
  readonly hi: number;
}

/** A point's position as fractions of the box (0..1), for HTML overlays. */
export interface ChartFraction {
  readonly x: number;
  readonly y: number;
}

export interface ChartGeometry {
  /**
   * The step-after line through the recorded points, from the first one (not the left edge: the
   * window before the first fill is empty, ADR-0135 결정 1의 6) to the last fill; `''` when it
   * has no length — no fill, one fill, or a last fill older than the window (ADR-0139).
   */
  readonly solid: string;
  /**
   * The last fill's level held from it — or from the window's start when it is older — to the
   * window's end: the 무거래 구간 after the last fill (ADR-0135 C3), drawn faint and dashed;
   * `''` when nothing is left of the window after it.
   */
  readonly dotted: string;
  /** Horizontal extent of the same quiet tail as the dashes, in SVG coordinates. */
  readonly shade: { readonly x: number; readonly width: number } | null;
  /** `solid` closed to the baseline, for the flat fill; `''` when `solid` is. */
  readonly area: string;
  /** The last fill's position, or null when it is outside the window (or there is none). */
  readonly dot: ChartFraction | null;
  /**
   * One entry per point, as fractions of the box. The hover dot, the crosshair and the tooltip
   * are HTML positioned with these, never SVG children: `preserveAspectRatio="none"` distorts
   * anything drawn inside the box, so a circle would be an ellipse and text would be sheared.
   */
  readonly at: readonly ChartFraction[];
  readonly domain: ChartDomain;
}

/** Where `chartGeometry` closes the lines; each defaults from the points (`chartLayout`). */
export interface ChartGeometryOptions {
  /** The window the axes describe; the points' own span when absent. */
  readonly domain?: ChartDomain;
  /** The last fill's instant, which may precede the window; the last point's when absent. */
  readonly lastFillT?: number;
  /** A price already in effect before this window, used only when there are no points. */
  readonly prior?: ChartPoint;
  /** The market is ahead of the series. Do not claim the missing trades never happened. */
  readonly catchingUp?: boolean;
  /** The window's end, where the dotted hold stops; `domain.t1` when absent. */
  readonly end?: number;
}

/** One gridline: where it sits in the box, and the probability it names. */
export interface ChartAxisLabel {
  readonly y: number;
  readonly bp: number;
}

/** The four readings a screen-reader summary quotes. */
export interface ChartExtent {
  readonly first: number;
  readonly min: number;
  readonly max: number;
  readonly last: number;
}

/** The four words `chartSummary` joins its numbers with; they come from `copy` at the call site. */
export interface ChartSummaryLabels {
  readonly start: string;
  readonly high: string;
  readonly low: string;
  readonly current: string;
}

/** Two decimals in the 1000x300 box is finer than a device pixel at every width we render at. */
const PATH_DP = 2;
/** Four decimals on a 0..1 fraction is the same precision expressed as a percentage. */
const FRACTION_DP = 4;

function round(value: number, dp: number): number {
  const factor = 10 ** dp;
  return Math.round(value * factor) / factor;
}

/** A coordinate as it is written into a path string. `-0` stringifies as `0`, so signs are stable. */
function coord(value: number): string {
  return String(round(value, PATH_DP));
}

/**
 * Clamps into 0..1, and — the part that matters — maps `NaN` to 0 rather than passing it on:
 * `!(n > 0)` is false only for a real positive number, so this is the single guard that makes
 * a `NaN` in a path string structurally impossible.
 */
function clamp01(value: number): number {
  if (!(value > 0)) return 0;
  return value > 1 ? 1 : value;
}

function displayedPrice(bp: number, side: ChartSide): number {
  return side === 'NO' ? BP_MAX - bp : bp;
}

/** Only executions are readings. In particular, never reuse another fill's size, or a
 * grid boundary from an older response, to complete an incomplete row. */
export function toChartPoints(ticks: readonly ChartTick[], side: ChartSide = 'YES'): ChartFill[] {
  const points: ChartFill[] = [];
  const seen = new Set<string>();
  for (const { ts, pYesBp, fillId, quantity } of ticks) {
    const t = Date.parse(ts);
    if (
      !Number.isFinite(t) ||
      !Number.isFinite(pYesBp) ||
      pYesBp < 0 ||
      pYesBp > BP_MAX ||
      !Number.isSafeInteger(quantity) ||
      quantity <= 0 ||
      typeof fillId !== 'string' ||
      !/^[1-9]\d*$/.test(fillId) ||
      seen.has(fillId)
    )
      continue;
    seen.add(fillId);
    points.push({ t, bp: displayedPrice(pYesBp, side), fillId, quantity });
  }
  // A multi-fill order can execute at one instant. Keep every distinct fill in
  // execution order, even when timestamp and price are both the same.
  return points.sort(
    (a, b) =>
      a.t - b.t ||
      a.fillId.length - b.fillId.length ||
      (a.fillId < b.fillId ? -1 : a.fillId > b.fillId ? 1 : 0),
  );
}

export interface ChartSeries {
  readonly from: string;
  readonly to: string;
  readonly tradeCount: number;
  readonly points: readonly ChartTick[];
}

export interface ChartRow {
  readonly bp: number | null;
  readonly lastFillAt: string | null;
  readonly tradeCount: number;
}

export interface ChartLayout {
  readonly points: readonly ChartFill[];
  readonly lastFill: ChartPoint | null;
  readonly catchingUp: boolean;
  readonly geometry: ChartGeometry;
}

/** Server time is the only clock. The market snapshot can tell us where the last
 * trade occurred and what it cost. It cannot supply a missing execution's quantity.
 * An earlier fill can therefore support a full-window hold but never a new point
 * at the left edge. When the row leads, keep real points and wait for /ticks. */
export function chartLayout(
  series: ChartSeries,
  row: ChartRow,
  closed: boolean,
  side: ChartSide = 'YES',
): ChartLayout {
  const from = Date.parse(series.from);
  const to = Date.parse(series.to);
  const all = toChartPoints(series.points, side).filter((p) => !closed || p.t <= to);
  const points = Number.isFinite(from) ? all.filter((p) => p.t >= from) : all;
  const latest = all.at(-1);
  const rowT = Date.parse(row.lastFillAt ?? '');
  const rowFill =
    row.bp !== null &&
    Number.isFinite(row.bp) &&
    Number.isFinite(rowT) &&
    row.tradeCount > 0 &&
    (!closed || rowT <= to)
      ? { t: rowT, bp: displayedPrice(row.bp, side) }
      : null;
  const rowLeads =
    rowFill &&
    (row.tradeCount > series.tradeCount ||
      (row.tradeCount === series.tradeCount && (!latest || rowT > latest.t)));
  const lastFill = rowLeads ? rowFill : (latest ?? null);
  const catchingUp = !!(rowLeads && rowFill.t >= from);
  const end = closed ? to : Math.max(to, lastFill?.t ?? to, latest?.t ?? to);
  const window =
    Number.isFinite(from) && Number.isFinite(end) && from <= end
      ? { t0: from, t1: end }
      : undefined;
  const prior = lastFill && lastFill.t < from && !points.length ? lastFill : undefined;
  const domain = chartDomain(prior ? [prior] : points, window);
  const geometry = chartGeometry(points, { domain, prior, catchingUp });
  return { points, lastFill, catchingUp, geometry };
}

/**
 * The window the axes describe: the given time window — the series' own, `chartLayout` — or else
 * the points' own time span, and their probability span widened to at least `CHART_MIN_SPAN_BP`
 * (A-M4-1).
 *
 * At the 0 and 10000 edges the widened window slides back inside rather than being squashed,
 * so `hi - lo` stays at the floor whatever the data. That is why `yFraction` cannot divide by
 * zero, and why the flat-series special case both designs needed does not exist here. Because
 * the window floats, the text labels from `axisLabels` are mandatory, not decorative.
 */
export function chartDomain(
  points: readonly ChartPoint[],
  window?: { readonly t0: number; readonly t1: number },
): ChartDomain {
  const first = points[0];
  if (first === undefined) {
    return { t0: window?.t0 ?? 0, t1: window?.t1 ?? 0, lo: 0, hi: CHART_MIN_SPAN_BP };
  }
  let lo = first.bp;
  let hi = first.bp;
  let t0 = first.t;
  let t1 = first.t;
  for (const point of points) {
    if (point.bp < lo) lo = point.bp;
    if (point.bp > hi) hi = point.bp;
    if (point.t < t0) t0 = point.t;
    if (point.t > t1) t1 = point.t;
  }
  const grow = (CHART_MIN_SPAN_BP - (hi - lo)) / 2;
  if (grow > 0) {
    lo -= grow;
    hi += grow;
  }
  if (lo < 0) {
    hi -= lo;
    lo = 0;
  }
  if (hi > BP_MAX) {
    lo -= hi - BP_MAX;
    hi = BP_MAX;
  }
  return { t0: window?.t0 ?? t0, t1: window?.t1 ?? t1, lo: lo < 0 ? 0 : lo, hi };
}

/**
 * Use the execution instant, even when consecutive fills are far apart or coincide.
 * A window with no span (a series' own span of one fill, or
 * a burst of fills inside one millisecond) puts every x at 0 rather than at NaN.
 */
function xFraction(t: number, domain: ChartDomain): number {
  return clamp01((t - domain.t0) / (domain.t1 - domain.t0));
}

/** y grows downwards in SVG, so a higher probability is a smaller y. */
function yFraction(bp: number, domain: ChartDomain): number {
  const value = clamp01((bp - domain.lo) / (domain.hi - domain.lo));
  return CHART_PAD + (1 - value) * (1 - 2 * CHART_PAD);
}

/**
 * The lines, the fill and the overlay positions for one series (ADR-0032, ADR-0139).
 *
 * Step-after, not linear: a price does not move between fills, so a diagonal would draw a price
 * nobody traded at. `solid` starts at the first point — `M<x0>,y0`, not the left edge: the
 * window before the first fill is empty — then `H<x> V<y>` per later point, and ends at the last
 * one, the last fill. From there `dotted` holds that level to the window's end, starting at the
 * window's start when the fill is older than it; the area fills under `solid` only.
 */
export function chartGeometry(
  points: readonly ChartPoint[],
  options: ChartGeometryOptions = {},
): ChartGeometry {
  const domain = options.domain ?? chartDomain(points);
  const at: ChartFraction[] = points.map((point) => ({
    x: round(xFraction(point.t, domain), FRACTION_DP),
    y: round(yFraction(point.bp, domain), FRACTION_DP),
  }));
  const first = at[0];
  const last = at.at(-1);
  const lastPoint = points.at(-1) ?? options.prior;
  // Empty `d` strings rather than a lone moveto, which some renderers still paint as a dot.
  if (lastPoint === undefined) {
    return { solid: '', dotted: '', area: '', dot: null, shade: null, at, domain };
  }
  const { w, h } = CHART_VIEWBOX;
  let solid = '';
  if (first && at.length > 1) {
    solid = `M${coord(first.x * w)},${coord(first.y * h)}`;
    for (const cell of at.slice(1)) {
      solid += ` H${coord(cell.x * w)} V${coord(cell.y * h)}`;
    }
  }
  // The outline closed down to the baseline and back, so the fill is one path with no seam.
  const area = !first || solid === '' ? '' : `${solid} V${String(h)} H${coord(first.x * w)} Z`;
  const lastFillT = options.lastFillT ?? lastPoint.t;
  const end = options.end ?? domain.t1;
  // Decided on the unrounded fractions, so a fill seconds before the window's end still has its
  // hold — a path too short to see — and written rounded, as every other coordinate.
  const holdFrom = xFraction(Math.max(lastFillT, domain.t0), domain);
  const holdTo = xFraction(end, domain);
  const startX = round(round(holdFrom, FRACTION_DP) * w, PATH_DP);
  const endX = round(round(holdTo, FRACTION_DP) * w, PATH_DP);
  const quiet = !options.catchingUp && holdTo > holdFrom;
  const y = last?.y ?? round(yFraction(lastPoint.bp, domain), FRACTION_DP);
  const dotted = quiet ? `M${String(startX)},${coord(y * h)} H${String(endX)}` : '';
  const shade = quiet ? { x: startX, width: round(endX - startX, PATH_DP) } : null;
  const dot =
    !options.catchingUp && last && lastFillT >= domain.t0 && lastFillT <= domain.t1 ? last : null;
  return { solid, dotted, area, dot, shade, at, domain };
}

/**
 * The three gridlines for the current window, top to bottom. They are text, not decoration:
 * the y window floats, so an unlabelled axis would be a lie. Each sits on a whole percent
 * (ADR-0139) — the highest and the lowest inside the window and the one nearest their middle —
 * and the line is drawn where that value is, so the label and its line agree.
 */
export function axisLabels(domain: ChartDomain): readonly ChartAxisLabel[] {
  const top = Math.floor(domain.hi / 100) * 100;
  const bottom = Math.ceil(domain.lo / 100) * 100;
  const mid = Math.round((top + bottom) / 200) * 100;
  return [top, mid, bottom].map((bp) => ({
    y: round(yFraction(bp, domain), FRACTION_DP),
    bp,
  }));
}

/** The four readings a summary quotes; `undefined` when there is nothing to summarise. */
export function chartExtent(points: readonly ChartPoint[]): ChartExtent | undefined {
  const first = points[0];
  const last = points[points.length - 1];
  if (first === undefined || last === undefined) return undefined;
  let min = first.bp;
  let max = first.bp;
  for (const point of points) {
    if (point.bp < min) min = point.bp;
    if (point.bp > max) max = point.bp;
  }
  return { first: first.bp, min, max, last: last.bp };
}

/**
 * The chart's number: a whole percent, 6300 → '63%' (ADR-0135 결과 4, ADR-0139) — its axis, its
 * readout, its table and its summary. The fills are whole percents.
 */
export function formatChartPct(bp: number): string {
  return `${String(Math.round(bp / 100))}%`;
}

const percent = formatChartPct;

/**
 * One sentence for the chart's accessible name — '시작 61%, 최고 66%, 최저 60%, 현재 63%' — so a
 * screen reader gets the shape of the series before the sampled table. `''` when empty.
 *
 * The four words are passed in rather than read from `copy` here: this module stays free of
 * every import that could differ between the server and the browser, and the labels are the
 * caller's copy keys anyway (`copy.chartSummaryStart` and its three siblings).
 */
export function chartSummary(points: readonly ChartPoint[], labels: ChartSummaryLabels): string {
  const extent = chartExtent(points);
  if (extent === undefined) return '';
  return [
    `${labels.start} ${percent(extent.first)}`,
    `${labels.high} ${percent(extent.max)}`,
    `${labels.low} ${percent(extent.min)}`,
    `${labels.current} ${percent(extent.last)}`,
  ].join(', ');
}

/** A compact chronological table, preserving the first, last, highest and lowest
 * executions whenever four rows fit. Space the remaining samples over the series. */
export function sampleForTable<T extends ChartPoint>(points: readonly T[], max: number): T[] {
  if (max <= 0) return [];
  if (points.length <= max) return [...points];
  if (max === 1) return points.slice(-1);
  const indexes = new Set([0, points.length - 1]);
  if (max >= 4) {
    const extent = chartExtent(points)!;
    indexes.add(points.findIndex((p) => p.bp === extent.min));
    indexes.add(points.findIndex((p) => p.bp === extent.max));
  }
  const step = (points.length - 1) / (max - 1);
  for (let i = 1; i < max && indexes.size < max; i++) indexes.add(Math.round(i * step));
  return points.filter((_, index) => indexes.has(index));
}

/** Intersecting fills are common on a narrow screen. Use vertical distance to
 * distinguish prices in the same horizontal pixel. The keyboard still visits
 * every single fill, even at exactly the same price and time. */
export function pointerIndex(
  at: readonly ChartFraction[],
  x: number,
  y: number,
  width: number,
): number {
  const position = clamp01(x);
  let nearest = -1;
  let distance = Infinity;
  let vertical = Infinity;
  for (const [index, point] of at.entries()) {
    const dx = Math.round(Math.abs(point.x - position) * width);
    const dy = Math.abs(point.y - y);
    if (dx < distance || (dx === distance && dy < vertical)) {
      nearest = index;
      distance = dx;
      vertical = dy;
    }
  }
  return nearest;
}

/** What a keypress does to the readout: move it, clear it, or leave the key to the page. */
export type ReadoutMove = { kind: 'move'; index: number } | { kind: 'clear' } | { kind: 'ignore' };

/**
 * The index a held readout resolves to against the series ON SCREEN NOW, or -1 for "nothing to
 * read".
 *
 * THE HAZARD: a hover index points into an array the chart does not own. `['ticks', id, range]`
 * is a ROLLING window — `ticksQueryFor` sends a duration and the server closes it on its own
 * clock — so the SAME range answers FEWER points as old fills slide off the left edge. A focus refetch
 * past the 30s staleTime, a reconnect resnapshot or a `market:status` restart lands it. The
 * keyboard ENTERS at the last index, so a single dropped boundary is enough to put a parked
 * readout past the end, and both the reading and the crosshair vanish with nothing said.
 *
 * Clamped at READ rather than reset in state, twice over: `set-state-in-effect` and
 * `set-state-in-render` are both errors here, and a reset would be worse than the bug — the
 * count changes by one on ordinary refetches, so it would routinely discard a still-valid
 * selection. The last index is exactly where End and ArrowRight already put the readout, so
 * clamping keeps it naming a real point instead of blanking.
 *
 * A NEGATIVE held index stays -1: it means nothing was selected, and lifting it to 0 would
 * invent a selection the reader never made.
 */
export function readoutIndex(held: number | null, length: number): number {
  if (held === null || held < 0 || length <= 0) return -1;
  return Math.min(held, length - 1);
}

/**
 * Where an arrow, Home, End or Escape moves the readout, measured against the CURRENT series.
 *
 * `held === null` enters at the right edge — the newest reading, which is the one a chart is
 * usually asked about. A held index past the end is clamped BEFORE it is stepped, and that
 * ordering is the whole point: ArrowLeft used to decrement a number the series no longer had,
 * one press at a time, so a shrink of a few dozen points left the readout blank for that many
 * dead presses. Every other handled key already recovered in one (ArrowRight and End clamp to
 * the last index, Home to 0, Escape clears), which is why only ArrowLeft showed the symptom.
 *
 * An empty series answers `ignore`, not a clamp to -1: -1 would LATCH in state and kill the
 * readout for the rest of the mount even once the series arrived, and the arrow keys must still
 * scroll the page when there is nothing to read.
 */
export function readoutMove(key: string, held: number | null, length: number): ReadoutMove {
  if (length <= 0) return { kind: 'ignore' };
  const last = length - 1;
  const current = held === null || held < 0 ? last : Math.min(held, last);
  switch (key) {
    case 'ArrowLeft':
      return { kind: 'move', index: Math.max(0, current - 1) };
    case 'ArrowRight':
      return { kind: 'move', index: Math.min(last, current + 1) };
    case 'Home':
      return { kind: 'move', index: 0 };
    case 'End':
      return { kind: 'move', index: last };
    case 'Escape':
      return { kind: 'clear' };
    default:
      return { kind: 'ignore' };
  }
}
