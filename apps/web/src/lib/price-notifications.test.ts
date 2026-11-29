import {
  MARKET_PRICE_MOVED_NOTIFICATION,
  NOTIFICATION_PARAM_STRING_MAX,
  NOTIFICATION_TYPE_REGISTRY,
  findExcludedText,
} from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import { NOTIFICATION_RENDERERS } from '@/components/notifications/notification-renderers';
import { copy } from '@/copy';
import { SEOUL_TIME_ZONE, formatInTimeZone, formatKst } from './datetime';
import { deltaLabel } from './market-admin';
import { marketPriceMovedTitle } from './price-notifications';
import { notificationTextKeys } from './trade-notifications';

const TITLE = '첫눈이 올까';
/** 2026-09-07 14:05 in Seoul — the owner's example's 체결 14:05 (146-5). */
const FILL_AT = '2026-09-07T05:05:00.000Z';

/** A `format` that shows what it was handed: the title holds the caller's formatting, not its own. */
const marked = (iso: string) => `<${iso}>`;

/** Free text as a market's title may hold it: placeholders and replacement patterns. */
const FREE_TEXTS = ['{x}', '{market} {price} {change} {time}', '$&', "$1 $$ $` $'", '{{x}}'];

/**
 * 가격 변동 알림's words (#146, ADR-0183; owner answer 146-5 — 가격(YES 기준)·24시간 변화(%p)·체결
 * 시각, never a probability; I-15 the sentence with ' · 체결 …').
 */
describe('the 가격 변동 알림 sentence (146-5, I-15)', () => {
  it('is the registry’s, its placeholders the four the title fills', () => {
    expect(copy.notificationMarketPriceMoved).toBe(
      '{market} 시장가격 {price} — 24시간 전보다 {change} · 체결 {time}',
    );
    expect(NOTIFICATION_TYPE_REGISTRY.market_price_moved.text).toEqual([
      copy.notificationMarketPriceMoved,
    ]);
    expect(NOTIFICATION_RENDERERS.market_price_moved.copy).toEqual([
      copy.notificationMarketPriceMoved,
    ]);
    expect(notificationTextKeys(copy.notificationMarketPriceMoved)).toEqual([
      'market',
      'price',
      'change',
      'time',
    ]);
  });

  it('says the owner’s example up and down, the change in the badge’s notation', () => {
    expect(
      marketPriceMovedTitle(
        { marketTitle: TITLE, lastPrice: 62, change: 12, lastFillAt: FILL_AT },
        formatKst,
      ),
    ).toBe('첫눈이 올까 시장가격 62% — 24시간 전보다 +12%p · 체결 2026. 9. 7. 오후 2:05');
    const down = marketPriceMovedTitle(
      { marketTitle: TITLE, lastPrice: 38, change: -12, lastFillAt: FILL_AT },
      formatKst,
    );
    // U+2212, the 24시간 badge's minus — never an ASCII hyphen.
    expect(down).toBe(
      '첫눈이 올까 시장가격 38% — 24시간 전보다 −12%p · 체결 2026. 9. 7. 오후 2:05',
    );
    expect(down).toContain('−');
    expect(down).not.toContain('-12');
    for (const change of [-98, -1, 1, 98]) {
      expect(
        marketPriceMovedTitle(
          { marketTitle: TITLE, lastPrice: 50, change, lastFillAt: FILL_AT },
          marked,
        ),
      ).toContain(`24시간 전보다 ${deltaLabel(change)} ·`);
    }
    expect(
      marketPriceMovedTitle(
        { marketTitle: TITLE, lastPrice: 1, change: -98, lastFillAt: FILL_AT },
        marked,
      ),
    ).toBe(`첫눈이 올까 시장가격 1% — 24시간 전보다 −98%p · 체결 <${FILL_AT}>`);
    expect(
      marketPriceMovedTitle(
        { marketTitle: TITLE, lastPrice: 99, change: 98, lastFillAt: FILL_AT },
        marked,
      ),
    ).toBe(`첫눈이 올까 시장가격 99% — 24시간 전보다 +98%p · 체결 <${FILL_AT}>`);
  });

  it('puts the fill time in the member’s zone, with its offset outside Seoul and no nested parentheses', () => {
    const params = { marketTitle: TITLE, lastPrice: 62, change: 12, lastFillAt: FILL_AT };
    const seoul = marketPriceMovedTitle(params, (iso) => formatInTimeZone(iso, SEOUL_TIME_ZONE));
    expect(seoul).toBe(marketPriceMovedTitle(params, formatKst));
    expect(seoul).not.toMatch(/GMT|\(/);
    const newYork = marketPriceMovedTitle(params, (iso) =>
      formatInTimeZone(iso, 'America/New_York'),
    );
    // 2026-09-07 01:05 in New York (EDT), the marker once at the end — never '((' or '))'.
    expect(newYork).toBe(
      `첫눈이 올까 시장가격 62% — 24시간 전보다 +12%p · 체결 ${formatInTimeZone(FILL_AT, 'America/New_York')}`,
    );
    expect(newYork).toMatch(/ · 체결 2026\. 9\. 7\. 오전 1:05 \(GMT-4\)$/);
    expect(newYork).not.toMatch(/\(\(|\)\)/);
    expect(newYork.match(/\(/g)).toHaveLength(1);
  });

  it('draws no 판정 기준 시간대 line and leaves no placeholder', () => {
    const title = marketPriceMovedTitle(
      { marketTitle: TITLE, lastPrice: 62, change: 12, lastFillAt: FILL_AT },
      formatKst,
    );
    expect(title).not.toContain(copy.rulesJudgementZoneLine);
    expect(title).not.toMatch(/[{}]/);
    expect(title).not.toContain('\n');
  });

  it('inserts a stored title as it is', () => {
    for (const text of FREE_TEXTS) {
      expect(
        marketPriceMovedTitle(
          { marketTitle: text, lastPrice: 62, change: 12, lastFillAt: FILL_AT },
          marked,
        ),
        text,
      ).toBe(`${text} 시장가격 62% — 24시간 전보다 +12%p · 체결 <${FILL_AT}>`);
    }
    const long = '가'.repeat(NOTIFICATION_PARAM_STRING_MAX);
    expect(
      MARKET_PRICE_MOVED_NOTIFICATION.params.safeParse({
        marketTitle: long,
        lastPrice: 62,
        change: 12,
        lastFillAt: FILL_AT,
      }).success,
    ).toBe(true);
    expect(
      marketPriceMovedTitle(
        { marketTitle: long, lastPrice: 62, change: 12, lastFillAt: FILL_AT },
        marked,
      ).startsWith(long),
    ).toBe(true);
  });

  it('never words a price as a probability, a forecast or a surge (146-5, ADR-0061 결정 1의 2)', () => {
    const title = marketPriceMovedTitle(
      { marketTitle: TITLE, lastPrice: 62, change: 12, lastFillAt: FILL_AT },
      formatKst,
    );
    for (const text of [copy.notificationMarketPriceMoved, title]) {
      expect(findExcludedText(text), text).toEqual([]);
      expect(text, text).not.toMatch(/확률|예측|급등|급락|Coin/);
    }
  });
});
