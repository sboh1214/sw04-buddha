import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import type { OrderQuote } from '@/lib/api';
import type { OrderTerms } from '@/lib/order-panel';
import { byTestId, renderWithQueries, testIdsStartingWith } from '@/test/render';
import { OrderReviewRows } from './order-confirm';

function review(order: Partial<OrderTerms> = {}, estimate: Partial<OrderQuote> = {}) {
  const terms: OrderTerms = { side: 'buy', outcome: 'YES', timeInForce: 'ioc', qty: 2, ...order };
  const quote: OrderQuote = {
    protectedLimitPriceCoin: 62,
    filledQty: 1,
    filledAmountCoin: '60',
    remainingQty: 1,
    unspentCoin: null,
    maxSpendCoin: '124',
    feeCoin: '0',
    status: 'cancelled',
    stop: 'no_quote',
    rejectReason: null,
    cancelReason: 'ioc_remainder',
    ...estimate,
  };
  return renderWithQueries(<OrderReviewRows frozen={{ terms, quote }} />);
}

describe('order confirmation (#463)', () => {
  it('shows the immediate partial fill, the actual protected price and the separate buy figures', () => {
    const html = review();
    expect(byTestId(html, 'order-review-partial')?.text).toContain(
      '요청한 2계약 중 지금은 1계약만',
    );
    expect(byTestId(html, 'order-review-partial')?.text).toContain('남은 1계약은 바로 취소');
    expect(byTestId(html, 'order-review-protection')?.text).toContain(
      '가격 보호 한도인 62.00 Coin',
    );
    expect(byTestId(html, 'order-review-avg')?.text).toContain('60.00 Coin');
    expect(byTestId(html, 'order-review-pay')?.text).toContain('60 Coin');
    expect(byTestId(html, 'order-review-payout-win')?.text).toBe('정답 시 총지급100 Coin');
    expect(byTestId(html, 'order-review-net')?.text).toBe('순이익40 Coin');
    const note = byTestId(html, 'order-review-payout-note')?.text;
    expect(note).toContain('정답 시 총지급액');
    expect(note).toContain('예상 순이익');
    expect(html).toContain(copy.orderReviewAverage);
  });

  it('warns on a budget purchase stopped by the book, but not one with only spare Coin', () => {
    const budget = { qty: undefined, budgetCoin: '100' };
    const estimate = { remainingQty: null, maxSpendCoin: '100', unspentCoin: '40' };
    const limited = review(budget, estimate);
    expect(byTestId(limited, 'order-review-partial')?.text).toContain('매도호가가 부족해 1계약만');
    expect(byTestId(limited, 'order-review-partial')?.text).toContain('미체결분은 바로 취소');
    expect(byTestId(limited, 'order-review-unspent')?.text).toContain('40 Coin');
    const spent = review(budget, {
      ...estimate,
      status: 'filled',
      stop: 'budget_spent',
      cancelReason: null,
    });
    expect(byTestId(spent, 'order-review-partial')).toBeUndefined();
    expect(byTestId(spent, 'order-review-unspent')?.text).toContain('40 Coin');
  });

  it.each(['ioc', 'gtc'] as const)(
    'leads a %s sell with the proceeds of only the currently executable contracts',
    (timeInForce) => {
      const gtc = timeInForce === 'gtc';
      const html = review(
        { side: 'sell', timeInForce, limitPriceCoin: gtc ? 57 : undefined },
        {
          protectedLimitPriceCoin: 57,
          maxSpendCoin: null,
          ...(gtc ? { cancelReason: null, status: 'partially_filled' } : {}),
        },
      );
      expect(testIdsStartingWith(html, 'order-review-').slice(0, 2)).toEqual([
        'order-review-rows',
        'order-review-pay',
      ]);
      expect(byTestId(html, 'order-review-pay')?.text).toBe(
        `${gtc ? copy.orderReceiveImmediate : copy.orderReceive}60 Coin`,
      );
      expect(byTestId(html, 'order-review-protection')?.text).toContain(
        '57.00 Coin보다 싸게 팔지 않습니다.',
      );
      expect(byTestId(html, 'order-review-partial')?.text).toContain(gtc ? '대기' : '취소');
      expect(byTestId(html, 'order-review-payout-note')).toBeUndefined();
      expect(byTestId(html, 'order-review-net')).toBeUndefined();
      expect(byTestId(html, 'order-review-payout-win')).toBeUndefined();
    },
  );

  it('describes a crossing limit order once, and distinguishes a fully waiting order', () => {
    const limit = { timeInForce: 'gtc', limitPriceCoin: 62 } as const;
    const partial = review(limit, { cancelReason: null, status: 'partially_filled' });
    expect(byTestId(partial, 'order-review-immediate-notice')?.text).toBe(
      byTestId(partial, 'order-review-partial')?.text,
    );
    expect(byTestId(partial, 'order-review-partial')?.text).toContain(
      '남은 1계약은 한도가격에 대기',
    );
    expect(byTestId(partial, 'order-review-partial')?.text).toContain(
      copy.orderReviewSelfTradeRisk,
    );
    const crossed = review(limit, {
      filledQty: 2,
      filledAmountCoin: '120',
      remainingQty: 0,
      cancelReason: null,
      stop: 'filled',
      status: 'filled',
    });
    expect(byTestId(crossed, 'order-review-partial')).toBeUndefined();
    expect(byTestId(crossed, 'order-review-immediate-notice')?.text).toContain(
      copy.orderReviewSelfTradeRisk,
    );
    expect(byTestId(partial, 'order-review-pay-full')?.text).toContain('122 Coin');
    expect(byTestId(partial, 'order-review-net')?.text).toContain('78 Coin');
    expect(byTestId(partial, 'order-review-payout-note')?.text).toContain('전량 체결');
    const waiting = review(limit, {
      filledQty: 0,
      filledAmountCoin: '0',
      remainingQty: 2,
      cancelReason: null,
      status: 'open',
    });
    expect(byTestId(waiting, 'order-review-partial')).toBeUndefined();
    expect(byTestId(waiting, 'order-review-immediate-notice')).toBeUndefined();
    expect(byTestId(waiting, 'order-review-waiting')?.text).toContain('전량이 한도가격에 대기');
    expect(waiting).not.toContain(copy.orderReviewAverage);
  });
});
