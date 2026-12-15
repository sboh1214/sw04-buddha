/** One pair of accounts per viewport, under the E2E profile's 20 orders/account/minute. */
export const PAIRS = 20;
export const TARGET_MS = 1000;
export const PROJECTS = ['mobile-375', 'desktop-1280'] as const;
export const TOPICS = ['book', 'trade'] as const;
export type Topic = (typeof TOPICS)[number];

export function elapsed(confirmedAt: string | undefined, rendered: number): number {
  const ms = rendered - Date.parse(confirmedAt ?? '');
  if (!Number.isSafeInteger(ms) || ms < 0) throw new Error('Invalid confirmation or render clock');
  return ms;
}

/** Nearest-rank p95. Missing/invalid samples are an incomplete run even if
 * all remaining observations are fast. Raw observations stay in memory. */
export function aggregate(topic: Topic, observations: readonly number[]) {
  const expected = topic === 'book' ? 2 * PAIRS : PAIRS;
  const valid = observations
    .filter((ms) => Number.isSafeInteger(ms) && ms >= 0)
    .sort((a, b) => a - b);
  const count = valid.length;
  const complete = count === expected && count === observations.length;
  const p95Ms = complete ? valid[Math.ceil(0.95 * count) - 1]! : null;
  const maxMs = valid.at(-1) ?? null;
  return { topic, count, expected, p95Ms, maxMs, passed: p95Ms !== null && p95Ms <= TARGET_MS };
}
