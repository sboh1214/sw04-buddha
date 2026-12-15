import { TICKS_MAX_POINTS } from './constants.js';
import { type TickResolution } from './market.js';

/**
 * UTC bucket widths in seconds. Even the widest absolute range (four-digit ISO
 * years) fits the last width, so a whole-market request keeps its oldest fills.
 * These are durations, independent of calendar days and daylight saving time.
 */
export const TICK_BUCKET_SECONDS = [
  60, 300, 900, 3_600, 14_400, 86_400, 604_800, 2_592_000, 31_536_000, 315_360_000, 3_153_600_000,
] as const;
export type TickBucketSeconds = (typeof TICK_BUCKET_SECONDS)[number];

/** Seconds a resolution asks for; 0 = no bucketing. */
export const TICK_RESOLUTION_SECONDS = {
  raw: 0,
  '1m': 60,
  '1h': 3_600,
} as const satisfies Record<TickResolution, number>;

/**
 * Preserve up to four distinct fills per UTC bucket (first, low, high, last).
 * An inclusive range can touch ceil(span / width) + 1 buckets, since the
 * first may already be partly elapsed. Reserve that extra bucket even when
 * the end is exactly on the next boundary. Raw retains its own scan limit.
 */
export function tickBucketSeconds(
  resolution: TickResolution,
  rangeMs: number,
  maxPoints: number = TICKS_MAX_POINTS,
): TickBucketSeconds | 0 {
  const requested = TICK_RESOLUTION_SECONDS[resolution];
  if (requested === 0) return 0;
  const budget = Math.max(1, Math.floor(maxPoints / 4) - 1);
  const span = Math.max(0, rangeMs);
  return (
    TICK_BUCKET_SECONDS.find(
      (seconds) => seconds >= requested && Math.ceil(span / (1_000 * seconds)) <= budget,
    ) ?? TICK_BUCKET_SECONDS[TICK_BUCKET_SECONDS.length - 1]!
  );
}
