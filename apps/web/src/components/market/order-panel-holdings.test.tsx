import { describe, expect, it, vi } from 'vitest';
import type { SellableContract } from '@/lib/api';
import { INITIAL_ORDER_PANEL, orderPanelReducer, orderTermsOf } from '@/lib/order-panel';
import { byId, byTestId, renderWithQueries, testIdsStartingWith } from '@/test/render';
import { OrderPanel } from './order-panel';
import type { OrderPanelContextValue } from './order-panel-provider';

const panel = vi.hoisted(() => vi.fn<() => Partial<OrderPanelContextValue>>());
vi.mock('./order-panel-provider', () => ({ useOrderPanel: panel }));

const yes: SellableContract = {
  outcome: 'YES',
  qty: 3,
  unlockedQty: 2,
  restingSellQty: 1,
  quote: null,
};
const no: SellableContract = {
  outcome: 'NO',
  qty: 1,
  unlockedQty: 1,
  restingSellQty: 0,
  quote: null,
};

function draw(
  overrides: Partial<OrderPanelContextValue> = {},
  place: 'column' | 'sheet' = 'column',
) {
  const state = overrides.state ?? INITIAL_ORDER_PANEL;
  panel.mockReturnValue({
    state,
    viewer: 'member',
    accountKnown: true,
    account: null,
    restrictionEndsAt: null,
    inputClosed: null,
    block: null,
    shortfall: null,
    opening: false,
    check: orderTermsOf(state.input),
    holdings: [yes, no],
    ...overrides,
  });
  return renderWithQueries(<OrderPanel place={place} />);
}

describe('order panel holdings (#463)', () => {
  it.each(['column', 'sheet'] as const)(
    'shows each holding and unlocked quantity above the %s inputs',
    (place) => {
      const html = draw({}, place);
      expect(html.indexOf('order-holdings')).toBeLessThan(html.indexOf('order-contract-yes'));
      const holding = byTestId(html, 'order-holding-yes')!;
      expect(holding.text).toContain('YES 보유 수량 3계약');
      expect(holding.text).toContain('매도 가능 2계약(대기 매도 잠금 1계약)');
      expect(byTestId(html, 'order-holding-no')?.text).toContain('NO 보유 수량 1계약');
      const action = byTestId(html, 'order-holding-yes-sell')!;
      expect(action.attributes).toMatchObject({ type: 'button', 'aria-label': 'YES 중도 매도' });
      expect(action.attributes).not.toHaveProperty('disabled');
      expect(byId(html, action.attributes['aria-describedby']!)?.text).toContain('매도 가능 2계약');
      expect(byTestId(html, 'order-holding-no-sell')?.attributes['aria-label']).toBe(
        'NO 중도 매도',
      );
      expect(byTestId(html, 'order-submit')).toBeUndefined();
    },
  );

  it('omits private holdings during account changes and with no current figures or positive position', () => {
    for (const html of [
      draw({ viewer: 'visitor' }),
      draw({ viewer: 'unknown' }),
      draw({ accountKnown: false }),
      draw({ accountFailed: true }),
      draw({ holdings: undefined }),
      draw({ holdings: [{ ...no, qty: 0, unlockedQty: 0 }] }),
    ]) {
      expect(testIdsStartingWith(html, 'order-holding')).toEqual([]);
    }
  });

  it('keeps stale figures out of the sellable line and refusal during a refresh', () => {
    const state = orderPanelReducer(INITIAL_ORDER_PANEL, { type: 'edit', patch: { side: 'sell' } });
    const sellable = { ...yes, qty: 0, unlockedQty: 0, restingSellQty: 0 };
    const none = draw({ state, holdings: undefined, sellable, block: 'sell_none' });
    expect(byTestId(none, 'order-sellable')).toBeUndefined();
    const short = draw({
      state,
      holdings: undefined,
      sellable: yes,
      block: 'insufficient_contracts',
    });
    expect(byTestId(short, 'order-block')?.text).toContain('보유량 부족');
    expect(byTestId(short, 'order-block')?.text).not.toContain('2계약');
  });

  it('keeps both holdings visible when the account or market blocks editing and describes why', () => {
    for (const overrides of [
      { account: 'restricted' },
      { account: 'admin' },
      { inputClosed: 'closed' },
    ] as const) {
      const html = draw(overrides);
      const reason = byTestId(
        html,
        'account' in overrides ? 'order-account-blocked' : 'order-input-closed',
      )!;
      for (const side of ['yes', 'no']) {
        const action = byTestId(html, `order-holding-${side}-sell`)!;
        expect(action.attributes).toHaveProperty('disabled');
        expect(action.attributes['aria-describedby']).toBe(reason.attributes.id);
      }
    }
    expect(byTestId(draw({ opening: true }), 'order-holding-no-sell')?.attributes).toHaveProperty(
      'disabled',
    );
  });

  it('keeps the sellable line unique when locked, including a selected contract with no holding', () => {
    const state = orderPanelReducer(INITIAL_ORDER_PANEL, { type: 'edit', patch: { side: 'sell' } });
    for (const qty of [3, 0]) {
      const sellable = { ...yes, qty, unlockedQty: 0, restingSellQty: qty };
      const html = draw({ holdings: [sellable, no], state, sellable, block: 'sell_none' });
      expect(testIdsStartingWith(html, 'order-sellable')).toEqual(['order-sellable']);
      expect(byTestId(html, 'order-sellable')?.text).toBe(
        `매도 가능 0계약(대기 매도 잠금 ${String(qty)}계약)`,
      );
      const action = byTestId(html, 'order-holding-yes-sell');
      if (qty > 0) expect(action?.attributes).toHaveProperty('disabled');
      else expect(action).toBeUndefined();
      expect(byTestId(html, 'order-holding-no-sell')?.attributes).not.toHaveProperty('disabled');
    }
  });

  it('keeps card entry a buy until an explicit edit and discards a late card response', () => {
    const card = {
      type: 'cardBuy',
      expectedInput: INITIAL_ORDER_PANEL.input,
      outcome: 'NO',
      price: 40,
      sheet: true,
    } as const;
    const buy = orderPanelReducer(INITIAL_ORDER_PANEL, card);
    const html = draw({ state: buy }, 'sheet');
    expect(byTestId(html, 'order-side-buy')?.attributes['aria-pressed']).toBe('true');
    expect(byTestId(html, 'order-contract-no')?.attributes['aria-pressed']).toBe('true');
    expect(byTestId(html, 'order-limit')?.attributes.value).toBe('40');
    const sell = orderPanelReducer(buy, { type: 'edit', patch: { outcome: 'YES', side: 'sell' } });
    expect(sell.input).toEqual({ ...buy.input, outcome: 'YES', side: 'sell' });
    expect(sell.sheet).toEqual(buy.sheet);
    expect(sell.step.name).toBe('editing');
    expect(orderPanelReducer(sell, { ...card, expectedInput: buy.input })).toBe(sell);
  });
});
