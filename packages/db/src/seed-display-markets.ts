import type { SeedMarket } from './seed-markets.js';

/**
 * The seed's 개장 예정 markets (ADR-0210), apart from seed.ts so a unit test can read them
 * without running the CLI (seed-display-markets.test.ts): the owner's "Seed them already approved"
 * (2026-12-05). `seedDisplayMarkets` (seed-display.ts) inserts each one straight into SCHEDULED —
 * public as 개장 예정 once the deploy's or a reset's seed commits — with no liquidity setting, no
 * scheduled open and no review record, so none can open as seeded: the database admits a
 * liquidity version on a draft alone, and a null scheduled open never comes. The worker takes each
 * down to a draft at its close (`seed_withdrawn`). Opening one is 되돌리기, its settings as a
 * draft and a new review.
 *
 * Every entry is a `SeedMarket` held to the rules of SEED_MARKETS (seed-markets.ts): a leaf
 * category, every rule item and time, SEED_RULE_NO_DELAY_NO, sources checked with the publisher,
 * a slug no SEED_MARKETS entry has. Its close is on or after SEED_DISPLAY_VISIBLE_UNTIL where the
 * leaf needs it to stay public until then, and never before 2026-12-20 00:00 KST.
 *
 * Generated from the verified research: the body between the brackets below is replaced as a
 * whole, so the brackets stay on lines of their own (prettier would fold the empty list into one).
 */
// prettier-ignore
export const SEED_DISPLAY_MARKETS: readonly SeedMarket[] = [
];

/**
 * How far ahead a 개장 예정 market's close must be for the seed to make it public (ADR-0210): a
 * day. One closing sooner would be taken down by the worker almost at once, so the display insert
 * skips it and the promotion of the seed's drafts leaves it a draft — unlike SEED_MARKETS, whose
 * drafts are inserted however stale (A-M3-31).
 */
export const SEED_DISPLAY_MIN_LEAD_MS = 24 * 60 * 60 * 1_000;

/**
 * Until when every leaf keeps at least 11 개장 예정 markets public (owner answer 2026-12-05,
 * ADR-0210): 2026-12-31 23:59:59 KST. A list entry that counts toward a leaf's 11 closes at or
 * after it; the others may close earlier, though not before 2026-12-20 00:00 KST, and leave the
 * public at their close.
 */
export const SEED_DISPLAY_VISIBLE_UNTIL = '2026-12-31T14:59:59Z';

/**
 * Whether the seed may make a market closing at `closeAt` public as 개장 예정 at `now`, the run's
 * database clock (ADR-0027): its close more than SEED_DISPLAY_MIN_LEAD_MS ahead. The one rule of
 * both ADR-0210 steps — the display insert and the promotion of the seed's drafts.
 */
export function seedDisplayInsertable(closeAt: Date, now: Date): boolean {
  return closeAt.getTime() - now.getTime() > SEED_DISPLAY_MIN_LEAD_MS;
}
