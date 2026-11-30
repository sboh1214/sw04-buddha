import type { MarketPriceMovedParams } from '@buddha/shared';
import { copy } from '@/copy';
import type { FormatDateTime } from './judgement-notifications';
import { deltaLabel } from './market-admin';
import { fillNotificationText } from './trade-notifications';

/**
 * 가격 변동 알림 (#146, ADR-0183; N05 §4; owner answers 146-5, 146-15) as the inbox's row words it:
 * the title of `market_price_moved` from the params its definition parsed (@buddha/shared
 * notifications.ts) — the market, its 시장가격 (YES 기준) after the intake, the change from the price
 * 24 hours before the fill and the fill's time. copy.ts' single-brace template filled by
 * `fillNotificationText` (ADR-0158 12-10), which inserts a value as it is — a stored title holding
 * `{x}` or `$&` stays as written. Pure and node-safe, so price-notifications.test.ts runs it; the
 * renderer (components/notifications) only calls it. It leads to the market's detail (`market`
 * target), which this module does not draw.
 *
 * The price is a whole % and the change a whole %p in the detail badge's own notation
 * (`deltaLabel`: '+12%p', '−12%p' with U+2212) — never a probability (146-5, ADR-0061 결정 1의 2).
 * The time is an absolute one in the member's zone (`format`, the renderer's `useFormatDateTime`:
 * ' (GMT-4)' after it outside Seoul), never the market's 판정 기준 시간대 (a fill has none to
 * compare with) — so the sentence joins it with ' · 체결' rather than the owner example's
 * parentheses, which the zone marker would nest (ADR-0183 I-15).
 */
export function marketPriceMovedTitle(
  params: MarketPriceMovedParams,
  format: FormatDateTime,
): string {
  return fillNotificationText(copy.notificationMarketPriceMoved, {
    market: params.marketTitle,
    price: `${String(params.lastPrice)}%`,
    change: deltaLabel(params.change),
    time: format(params.lastFillAt),
  });
}
