import { ChakraProvider } from '@chakra-ui/react';
import { QueryObserver } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ConnectionRetryContext } from '@/components/realtime/connection';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import { panelHoldingSnapshot, sellableQueryOptions } from '@/hooks/use-orders-place';
import { ApiError, api, isForAnotherAccount, type SellableContract } from '@/lib/api';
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
    [undefined, 'm', false],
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
        noWidth: false,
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
    expect(sell.input).toEqual({ ...buy.input, outcome: 'YES', side: 'sell' });
    expect(sell.sheet).toEqual(buy.sheet);
    expect(sell.step.name).toBe('editing');
    expect(orderPanelReducer(sell, { ...card, expectedInput: buy.input })).toBe(sell);
  });
});
