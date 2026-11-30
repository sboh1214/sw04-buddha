import * as z from 'zod';
import { PRICE_MAX, PRICE_MIN } from './constants.js';
import type { MarketStatus } from './enums.js';
import type { ReleaseSettingReading } from './release-settings.js';

/**
 * 관심 시장 가격 변동 알림 (#146, ADR-0183; N05 §4 '가격 변동: 관심 시장에 대해 사용자가 켠 경우만
 * 제공', owner answers 146-1…146-16 of 2026-11-29): a member turns it on per watched market (off on
 * every new watch, 146-2), and on every order intake whose fills changed the 시장가격 (the YES value
 * of the last fill, 146-6) the market's opted-in watchers are told when that price stands at least
 * the threshold away from the price 24 hours before — the 24시간 badge's own calculation, up or
 * down alike (146-3, 146-11) — at most once per re-alert interval per member and market (146-10),
 * never the member whose order request made that change (146-7, 146-15). The threshold and the
 * interval are two release settings (146-4, release-settings.ts `PRICE_ALERT_SETTINGS`), registered
 * with no value (146-13); nothing is told until two admins have approved both.
 *
 * A price is shown in % and a change in %p, never as a probability (146-5, ADR-0061 결정 1의 2).
 */

/** The smallest threshold the setting takes: a change of 1%p. */
export const PRICE_ALERT_THRESHOLD_MIN_PP = 1;
/** The largest 24h change between two prices in PRICE_MIN..PRICE_MAX (1..99): 98. */
export const PRICE_ALERT_THRESHOLD_MAX_PP = PRICE_MAX - PRICE_MIN;
/** The shortest re-alert interval the setting takes: an hour. */
export const PRICE_ALERT_INTERVAL_MIN_HOURS = 1;
/**
 * 24: a functional bound, not a typo guard (146-13). The interval is counted from the member's own
 * alert rows (@buddha/db `priceAlertAudience`), and `retention.notifications` may be as short as
 * one day (`retentionDaysSchema` min 1), so a longer interval could outlive the row it is counted
 * from. A longer one needs another store — the last alert time per member and market (ADR-0183
 * I-10).
 */
export const PRICE_ALERT_INTERVAL_MAX_HOURS = 24;

/**
 * The rule in force (146-9): the threshold in %p and the re-alert interval in hours, both approved.
 * What the member's answers carry (`WatchState.priceAlertRule`, the watchlist page's meta) — never
 * a 설계 제안 or 시험값 value (docs/SETTINGS.md '웹').
 */
export const priceAlertRuleSchema = z
  .object({
    thresholdPp: z
      .number()
      .int()
      .min(PRICE_ALERT_THRESHOLD_MIN_PP)
      .max(PRICE_ALERT_THRESHOLD_MAX_PP),
    intervalHours: z
      .number()
      .int()
      .min(PRICE_ALERT_INTERVAL_MIN_HOURS)
      .max(PRICE_ALERT_INTERVAL_MAX_HOURS),
  })
  .meta({ id: 'PriceAlertRule' });
export type PriceAlertRule = z.infer<typeof priceAlertRuleSchema>;

/**
 * 146-4: the rule in force only when BOTH readings are '승인됨', and null otherwise — one of them
 * 미정, 설계 제안 or 시험값 (as the retention periods apply '승인됨' only). Null means no alert is
 * made and the switch's place says '준비 중' (146-16).
 */
export function priceAlertRule(
  threshold: ReleaseSettingReading<number>,
  interval: ReleaseSettingReading<number>,
): PriceAlertRule | null {
  if (threshold.status !== 'approved' || interval.status !== 'approved') return null;
  return { thresholdPp: threshold.value, intervalHours: interval.value };
}

/**
 * 146-8's statuses: the public ones before the close — 개장 예정, 거래 중 and 전체 거래 중단 중
 * (scheduled, open, paused). DRAFT and REVIEW are no public market (the routes answer NOT_FOUND).
 */
export const PRICE_ALERT_MARKET_STATUSES = [
  'scheduled',
  'open',
  'paused',
] as const satisfies readonly MarketStatus[];

/**
 * 146-8: whether a market's switch can be turned on (and is shown) — a status of
 * PRICE_ALERT_MARKET_STATUSES AND `now` before `close_at`: the intake's own reading of 마감
 * (`marketTradingRejectReason` refuses an OPEN market from its `close_at` on by the DB clock, before
 * the worker's transition, A-M3-31/A-M5-12; a paused market closes on schedule too) — ADR-0183
 * I-12. Turning off is never refused; a flag left on past the close is kept and never read.
 */
export function canEnablePriceAlert(
  market: { readonly status: MarketStatus; readonly closeAt: Date },
  now: Date,
): boolean {
  return (
    (PRICE_ALERT_MARKET_STATUSES as readonly MarketStatus[]).includes(market.status) &&
    now.getTime() < market.closeAt.getTime()
  );
}
