import { ChakraProvider } from '@chakra-ui/react';
import { QueryObserver } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ConnectionRetryContext } from '@/components/realtime/connection';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import { panelHoldingSnapshot, sellableQueryOptions } from '@/hooks/use-orders-place';
import { copy } from '@/copy';
import {
  ApiError,
  type Me,
  type Order,
  api,
  isForAnotherAccount,
  type SellableContract,
} from '@/lib/api';
import { getQueryClient } from '@/lib/query-client';
import {
  INITIAL_ORDER_PANEL,
  type PendingOrderRequest,
  orderBlock,
  orderPanelReducer,
  orderTermsOf,
} from '@/lib/order-panel';
import { byId, byTestId, renderWithQueries, testIdsStartingWith } from '@/test/render';
import { system } from '@/theme/system';
import { OrderConfirm } from './order-confirm';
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

describe('owner-bound sellable reads (#463)', () => {
  const mine = { accountId: 'a', marketId: 'm', contracts: [yes, no] };
  const query = { data: mine, error: null, isPlaceholderData: false };
  const options = sellableQueryOptions('M', 'a');

  it.each([
    ['b', 'm', true],
    ['a', 'other', false],
  ] as const)(
    'refuses owner %s and market %s before writing the cache',
    async (accountId, marketId, switched) => {
      const client = getQueryClient();
      const get = vi.spyOn(api, 'GET').mockResolvedValue({
        data: { data: { ...mine, accountId, marketId, contracts: [no] } },
        response: new Response(),
      } as never);
      try {
        client.setQueryData(options.queryKey, mine);
        const error = await client
          .fetchQuery({ ...options, staleTime: 0 })
          .catch((cause: unknown) => cause);
        expect(error).toMatchObject({ status: 403 });
        expect(isForAnotherAccount(error)).toBe(switched);
        expect(get).toHaveBeenCalledTimes(1);
        expect(get).toHaveBeenCalledWith('/api/v1/me/markets/{id}/sellable', {
          params: { path: { id: 'm' } },
        });
        expect(client.getQueryData(options.queryKey)).toEqual(mine);
        expect(panelHoldingSnapshot(client, 'm', 'a', 'a', query)).toBeUndefined();
        get.mockResolvedValue({ data: { data: mine }, response: new Response() } as never);
        await client.fetchQuery({ ...options, staleTime: 0 });
        expect(panelHoldingSnapshot(client, 'm', 'a', 'a', query)).toEqual(mine.contracts);
      } finally {
        get.mockRestore();
        client.clear();
      }
    },
  );

  it.each([
    [new Error('offline'), 0, 'sell_none'],
    [new ApiError(429, undefined), 2, 'insufficient_contracts'],
  ] as const)('retains the sell limit after a failed refresh (%s)', async (error, qty, reason) => {
    const client = getQueryClient();
    client.setQueryData(options.queryKey, {
      ...mine,
      contracts: [{ ...yes, unlockedQty: qty, restingSellQty: yes.qty - qty }, no],
    });
    const observer = new QueryObserver(client, {
      ...options,
      retry: false,
      queryFn: () => Promise.reject(error),
    });
    try {
      const result = await observer.refetch();
      expect(result.isSuccess).toBe(false);
      expect(result.isRefetchError).toBe(true);
      const snapshot = panelHoldingSnapshot(client, 'm', 'a', 'a', result);
      const block = orderBlock({
        input: { ...INITIAL_ORDER_PANEL.input, side: 'sell', kind: 'gtc', qty: '3' },
        quote: undefined,
        bestOpposite: null,
        account: null,
        unlockedQty: snapshot?.find((row) => row.outcome === 'YES')?.unlockedQty,
      });
      expect(block).toBe(reason);
      expect(panelHoldingSnapshot(client, 'm', 'b', 'a', result)).toBeUndefined();
      await expect(
        client.fetchQuery({
          ...options,
          retry: false,
          staleTime: 0,
          queryFn: () => Promise.reject(new ApiError(403, undefined)),
        }),
      ).rejects.toMatchObject({ status: 403 });
      // Even another transport failure cannot reauthorize the retained limit.
      const next = await observer.refetch();
      expect(next.error).toBe(error);
      expect(panelHoldingSnapshot(client, 'm', 'a', 'a', next)).toBeUndefined();
    } finally {
      observer.destroy();
      client.clear();
    }
  });

  it.each([401, 403])(
    'hides a successful sellable read after a profile %i, through subsequent errors or cache patches',
    async (status) => {
      const client = getQueryClient();
      const visible = () => panelHoldingSnapshot(client, 'm', 'a', 'a', query);
      const fail = async (error: Error) => {
        await expect(
          client.fetchQuery({
            queryKey: ME_QUERY_KEY,
            queryFn: () => Promise.reject(error),
            retry: false,
            staleTime: 0,
          }),
        ).rejects.toBe(error);
      };
      try {
        client.setQueryData(ME_QUERY_KEY, { id: 'a' });
        expect(visible()).toEqual(mine.contracts);
        await fail(new ApiError(status, undefined));
        expect(visible()).toBeUndefined();
        await fail(new Error('offline'));
        client.setQueryData(ME_QUERY_KEY, { id: 'a' });
        expect(visible()).toBeUndefined();
        await client.fetchQuery({
          queryKey: ME_QUERY_KEY,
          queryFn: () => Promise.resolve({ id: 'a' }),
          staleTime: 0,
        });
        expect(visible()).toEqual(mine.contracts);
      } finally {
        client.clear();
      }
    },
  );

  it('checks the active session, profile, market and response before exposing either contract', () => {
    const client = getQueryClient();
    expect(panelHoldingSnapshot(client, 'm', 'b', 'a', query)).toBeUndefined();
    expect(panelHoldingSnapshot(client, 'm', 'b', 'b', query)).toBeUndefined();
    expect(panelHoldingSnapshot(client, 'm', undefined, 'a', query)).toBeUndefined();
    expect(panelHoldingSnapshot(client, 'other', 'a', 'a', query)).toBeUndefined();
    expect(
      panelHoldingSnapshot(client, 'm', 'a', 'a', { ...query, isPlaceholderData: true }),
    ).toBeUndefined();
    client.clear();
  });
});

function draw(
  overrides: Partial<OrderPanelContextValue> = {},
  place: 'column' | 'sheet' = 'column',
  retry: (() => void) | null = null,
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
  return renderWithQueries(
    <ConnectionRetryContext value={retry}>
      <OrderPanel place={place} />
    </ConnectionRetryContext>,
  );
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

  it.each(['column', 'sheet'] as const)(
    'keeps the warning, time and re-verification by the disabled %s submit',
    (place) => {
      const state = orderPanelReducer(INITIAL_ORDER_PANEL, {
        type: 'openConfirm',
        requestId: 'one',
        accountId: 'buyer',
        frozen: {
          quotedAt: 0,
          terms: { side: 'buy', outcome: 'YES', timeInForce: 'gtc', limitPriceCoin: 23, qty: 2 },
          quote: {
            protectedLimitPriceCoin: 23,
            filledQty: 0,
            filledAmountCoin: '0',
            remainingQty: 2,
            unspentCoin: null,
            maxSpendCoin: '46',
            feeCoin: '0',
            status: 'open',
            stop: 'no_quote',
            rejectReason: null,
            cancelReason: null,
          },
        },
      });
      const offline = { state, connected: false, lastBookUpdate: '13:42:01' };
      const manual = vi.fn();
      const html = draw(offline, place, manual);
      const bar = byTestId(html, 'order-review-actions')!;
      // The amount rides in the bar with the buttons, once.
      const total = byTestId(html, 'order-review-total')!.text;
      expect(total.replaceAll('\u00a0', ' ')).toBe(`${copy.orderPayFull} 46 Coin`);
      expect(bar.text).toContain(total);
      expect(testIdsStartingWith(html, 'order-review-total')).toHaveLength(1);
      expect(bar.text).toContain('호가 마지막 갱신 13:42:01');
      expect(bar.text).toContain('연결 다시 확인');
      expect(testIdsStartingWith(html, 'order-disconnected')).toEqual(['order-disconnected']);
      const warning = byTestId(html, 'order-disconnected')!;
      expect(byTestId(html, 'order-submit')!.attributes).toMatchObject({
        'aria-describedby': warning.attributes.id,
        disabled: '',
      });
      expect(byTestId(html, 'order-connection-retry')!.attributes.type).toBe('button');
      // Keep the full warning and retry in normal flow on short screens. Read the
      // styles from the same confirmation before renderWithQueries strips them.
      const full = renderToStaticMarkup(
        <ChakraProvider value={system}>
          <ConnectionRetryContext value={manual}>
            <OrderConfirm place={place} closedId="closed" accountLineId="account" />
          </ConnectionRetryContext>
        </ChakraProvider>,
      );
      const selector = `.${bar.attributes.class ?? ''}{`;
      const [short, tall] = full
        .slice(full.indexOf(selector), full.indexOf('</style>', full.indexOf(selector)))
        .split('@media (min-height: 40rem)');
      expect(short).toContain('position:static;');
      expect(tall).toContain(selector);
      expect(tall).toContain('position:sticky;');
      expect(manual).not.toHaveBeenCalled();
      expect(byTestId(draw(offline, place), 'order-connection-retry')).toBeUndefined();
      expect(
        byTestId(draw({ state, connected: true }, place, manual), 'order-disconnected'),
      ).toBeUndefined();
    },
  );

  it.each([false, true])('keeps connection status during recovery (exhausted=%s)', (exhausted) => {
    const request: PendingOrderRequest = {
      requestId: 'request',
      sendId: 'send',
      phase: 'unknown',
      savedAt: 0,
      body: {
        outcome: 'YES',
        side: 'buy',
        timeInForce: 'gtc',
        limitPriceCoin: 40,
        qty: 1,
        expectedAccountId: 'buyer',
      },
    };
    const html = draw({
      connected: false,
      lastBookUpdate: '13:42:01',
      state: {
        ...INITIAL_ORDER_PANEL,
        step: { name: 'recovering', request, attempt: 'lookup', exhausted },
      },
    });
    expect(byTestId(html, 'order-disconnected')?.text).toContain('보낸 주문');
    expect(byTestId(html, 'order-last-update')?.text).toContain('13:42:01');
    expect(byTestId(html, 'order-resend')).toBeUndefined();
    if (exhausted) {
      expect(byTestId(html, 'order-recheck')!.attributes).not.toHaveProperty('disabled');
    } else {
      expect(byTestId(html, 'order-recovering-spinner')).toBeDefined();
    }
  });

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

  it('retains focusable, inactive shortcuts without stale quantities while refreshing', () => {
    const html = draw({ holdings: undefined, pendingHoldings: ['YES', 'NO'] });
    const group = byTestId(html, 'order-holdings')!;
    expect(group.attributes['aria-busy']).toBe('true');
    expect(group.text).not.toMatch(/\d/);
    for (const side of ['yes', 'no']) {
      const action = byTestId(html, `order-holding-${side}-sell`)!;
      expect(action.attributes['aria-disabled']).toBe('true');
      expect(action.attributes).not.toHaveProperty('disabled');
      expect(byId(html, action.attributes['aria-describedby']!)?.text).toContain('불러오는 중');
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
    // The card's price was the NO buy's: another contract and direction starts without it.
    expect(sell.input).toEqual({ ...buy.input, outcome: 'YES', side: 'sell', limit: '' });
    expect(sell.sheet).toEqual(buy.sheet);
    expect(sell.step.name).toBe('editing');
    expect(orderPanelReducer(sell, { ...card, expectedInput: buy.input })).toBe(sell);
  });
});

describe('what stands beside the inputs (plan 02 §6.1)', () => {
  const me = { balance: { availableCoin: '1200', lockedCoin: '300' } } as Me;
  const selling = orderPanelReducer(INITIAL_ORDER_PANEL, { type: 'edit', patch: { side: 'sell' } });

  it('shows a buy what can be spent and what other orders lock, and a sale neither', () => {
    expect(byTestId(draw({ me }), 'order-balance')?.text.replace(/\u00a0/g, ' ')).toBe(
      `${copy.walletBalance} 1,200 Coin · ${copy.walletLocked} 300 Coin`,
    );
    expect(byTestId(draw({ me, state: selling }), 'order-balance')).toBeUndefined();
    // Not read yet: no figure, never 0.
    expect(byTestId(draw({ me: undefined }), 'order-balance')).toBeUndefined();
  });

  it('offers 전량 for a held contract only, off while nothing can be sold or it is read again', () => {
    const all = (overrides: Partial<OrderPanelContextValue>) =>
      byTestId(draw({ state: selling, ...overrides }), 'order-qty-all');
    const button = all({ sellable: yes });
    expect(button?.text).toBe(copy.orderSellAll);
    expect(button?.attributes).not.toHaveProperty('disabled');
    expect(button?.attributes).not.toHaveProperty('aria-disabled');
    const html = draw({ state: selling, sellable: yes });
    const note = byId(html, byTestId(html, 'order-qty-all')!.attributes['aria-describedby']!);
    expect(note?.text).toBe(copy.orderSellAllNote);
    expect(all({ holdings: [{ ...yes, unlockedQty: 0 }] })?.attributes).toHaveProperty('disabled');
    // Read again: the keyboard's place stays, the button does nothing.
    const reading = all({ holdings: undefined, pendingHoldings: ['YES'] });
    expect(reading?.attributes['aria-disabled']).toBe('true');
    expect(reading?.attributes).not.toHaveProperty('disabled');
    expect(all({ holdings: [no] })).toBeUndefined();
    expect(byTestId(draw({}), 'order-qty-all')).toBeUndefined();
  });

  it('announces that a book price switched the order to 지정가', () => {
    const switched = orderPanelReducer(INITIAL_ORDER_PANEL, {
      type: 'bookPrice',
      outcome: 'YES',
      side: 'buy',
      priceCoin: 60,
      sheet: false,
    });
    const html = draw({ state: switched });
    expect(byTestId(html, 'order-switched-to-limit')?.text).toBe(copy.orderSwitchedToLimit);
    expect(html).toMatch(/role="status"[^>]*><p[^>]*data-testid="order-switched-to-limit"/);
    expect(byTestId(draw({}), 'order-switched-to-limit')).toBeUndefined();
  });
});

describe('where a result leads (plan 02 §6.2, §7.1)', () => {
  const order: Order = {
    id: '11111111-1111-4111-8111-111111111111',
    requestId: '6f9619ff-8b86-4011-b42d-00c04fc964ff',
    marketId: '22222222-2222-4222-8222-222222222222',
    marketSlug: 'm',
    marketTitle: 'M',
    outcome: 'YES',
    side: 'buy',
    timeInForce: 'gtc',
    limitPriceCoin: 65,
    protectedLimitPriceCoin: 65,
    qty: 2,
    budgetCoin: null,
    filledQty: 1,
    filledAmountCoin: '60',
    cancelledQty: 0,
    unspentCoin: null,
    status: 'partially_filled',
    rejectReason: null,
    cancelReason: null,
    createdAt: '2026-11-16T00:00:00.000Z',
    endedAt: null,
    awaitingRecovery: false,
  };
  const result = (over: Partial<Order>, open = false) =>
    draw(
      {
        state: {
          ...INITIAL_ORDER_PANEL,
          step: { name: 'result', order: { ...order, ...over }, replayed: false },
        },
        sheet: { open, contract: 'YES' },
      },
      open ? 'sheet' : 'column',
    );

  it('leads to the resting rest, the holding and the wallet’s rows of the fill', () => {
    const html = result({});
    expect(byTestId(html, 'order-result-detail')).toMatchObject({
      text: copy.orderRestOrCancel,
      attributes: { href: `/my/orders/${order.id}` },
    });
    expect(byTestId(html, 'order-result-holding')?.attributes.href).toBe('/my/positions');
    expect(byTestId(html, 'order-result-ledger')?.attributes.href).toBe(
      `/my/wallet?kind=buy-fill&market=${order.marketId}`,
    );
    expect(byTestId(result({ side: 'sell' }), 'order-result-ledger')?.attributes.href).toBe(
      `/my/wallet?kind=sell-fill&market=${order.marketId}`,
    );
  });

  it('leads to the detail alone when nothing filled or rests', () => {
    const none = { filledQty: 0, filledAmountCoin: '0', status: 'rejected' } as const;
    const html = result({ ...none, rejectReason: 'insufficient_coin' });
    expect(byTestId(html, 'order-result-detail')?.text).toBe(copy.orderDetail);
    expect(byTestId(html, 'order-result-holding')).toBeUndefined();
    expect(byTestId(html, 'order-result-ledger')).toBeUndefined();
  });

  it('goes back to the market from the sheet that covers it', () => {
    expect(byTestId(result({}, true), 'order-back-to-market')?.text).toBe(copy.orderBackToMarket);
    expect(byTestId(result({}), 'order-back-to-market')).toBeUndefined();
  });
});
