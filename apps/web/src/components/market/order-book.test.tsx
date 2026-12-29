import { readFileSync } from 'node:fs';
import { QueryClient, QueryObserver, focusManager, onlineManager } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { type Order, type OrderBook, type OrderBookContract, type OrderBookLevel } from '@/lib/api';
import { formatContracts, formatPricePerContract } from '@/lib/market-admin';
import { type BookSideKey } from '@/lib/order-book-view';
import { applyBookSnapshot } from '@/lib/market-depth-live';
import { MARKET_BOOK_KEY, marketBookKey, marketKey } from '@/lib/market-keys';
import {
  INITIAL_ORDER_PANEL,
  type OrderPanelState,
  type OrderTerms,
  orderPanelReducer,
  orderTermsOf,
} from '@/lib/order-panel';
import {
  type ListView,
  getQueryClient,
  observeResnapshot,
  setResnapshotOwed,
} from '@/lib/query-client';
import { byTagName, byTestId, renderWithQueries, testIdsStartingWith } from '@/test/render';
import { bookHintActive, bookHintFresh } from './book-hint';
import { OrderPanel } from './order-panel';
import type { OrderPanelContextValue } from './order-panel-provider';
import { OrderBookView, bookPanelControls, liquidityTerms } from './order-book';

/**
 * 호가창 (#122, ADR-0138) as drawn: `OrderBookView` from props alone, rendered to HTML (no effects
 * and no clicks run under node), and the wiring `OrderBookSection` holds, pinned in its source as
 * `use-instant-reached.test.ts` pins its hook's. The e2e (orders.spec.ts '공개 호가와 견적 (#179)',
 * market.spec.ts, pause.spec.ts, scheduled-open.spec.ts) watches the real book arrive and move.
 */

const currentPanel = vi.hoisted(() => vi.fn<() => Partial<OrderPanelContextValue>>());
vi.mock('./order-panel-provider', () => ({ useOrderPanel: currentPanel }));

const ID = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
const BOOK_ID = 'market-order-book';

/**
 * orders.spec.ts's book (#179): A's NO bid 40 is the YES ask 60 beside B's sell, one level; A's YES
 * bid 30 is the NO ask 70.
 */
const YES: OrderBookContract = {
  outcome: 'YES',
  asks: [{ priceCoin: 60, qty: 2 }],
  bids: [{ priceCoin: 30, qty: 3 }],
  bestAskCoin: 60,
  bestBidCoin: 30,
};
const NO: OrderBookContract = {
  outcome: 'NO',
  asks: [{ priceCoin: 70, qty: 3 }],
  bids: [{ priceCoin: 40, qty: 1 }],
  bestAskCoin: 70,
  bestBidCoin: 40,
};
const READ = { readStartedAt: '2026-12-01T00:00:00.000Z', asOf: '2026-12-01T00:00:00.000Z' };
const BOOK: OrderBook = { marketId: ID, ...READ, marketRejectReason: null, contracts: [YES, NO] };

const EMPTY_SIDES = { asks: [], bids: [], bestAskCoin: null, bestBidCoin: null };
const EMPTY: OrderBook = {
  marketId: ID,
  ...READ,
  marketRejectReason: null,
  contracts: [
    { outcome: 'YES', ...EMPTY_SIDES },
    { outcome: 'NO', ...EMPTY_SIDES },
  ],
};

const FOLDED: Record<BookSideKey, boolean> = {
  'yes-asks': false,
  'yes-bids': false,
  'no-asks': false,
  'no-bids': false,
};

const draw = (
  book: OrderBook | undefined,
  {
    view = 'ready',
    expanded = FOLDED,
    outcome = 'YES',
    enabled = true,
    active = true,
    terms,
  }: {
    view?: ListView;
    expanded?: typeof FOLDED;
    outcome?: OrderBookContract['outcome'];
    enabled?: boolean;
    active?: boolean;
    terms?: OrderTerms;
  } = {},
) =>
  renderWithQueries(
    <OrderBookView
      view={view}
      book={book}
      showLiquidityHint={active}
      terms={terms}
      outcome={outcome}
      onSelect={enabled ? () => undefined : undefined}
      onPrice={enabled ? () => undefined : undefined}
      expanded={expanded}
      onToggle={() => undefined}
      onRetry={() => undefined}
    />,
  );

const price = (priceCoin: number) => formatPricePerContract(priceCoin * 100);
const rowText = (level: OrderBookLevel, cumulativeQty = level.qty) =>
  `${price(level.priceCoin)}${formatContracts(level.qty)}${formatContracts(cumulativeQty)}`;

describe('호가창 (#122)', () => {
  it.each(['YES', 'NO'] as const)(
    'draws only %s without double counting the converted supply (#452)',
    (outcome) => {
      const html = draw(BOOK, { outcome });
      const contract = outcome === 'YES' ? YES : NO;
      const selected = outcome === 'YES' ? 'yes' : 'no';
      const hidden = outcome === 'YES' ? 'no' : 'yes';
      expect(byTagName(html, 'h2').map((h) => h.text)).toEqual([copy.marketOrderBook]);
      expect(byTagName(html, 'h3').map((h) => h.text)).toEqual([outcome]);
      expect(byTestId(html, `${BOOK_ID}-select-${selected}`)?.attributes['aria-pressed']).toBe(
        'true',
      );
      expect(byTestId(html, `${BOOK_ID}-select-${hidden}`)?.attributes['aria-pressed']).toBe(
        'false',
      );
      expect(byTestId(html, `${BOOK_ID}-${hidden}`)).toBeUndefined();
      expect(
        testIdsStartingWith(html, `${BOOK_ID}-${selected}-`).filter((id) =>
          /-(asks|bids)$/.test(id),
        ),
      ).toEqual([`${BOOK_ID}-${selected}-asks`, `${BOOK_ID}-${selected}-bids`]);
      for (const side of ['asks', 'bids'] as const) {
        const prefix = `${BOOK_ID}-${selected}-${side}`;
        const level = contract[side][0]!;
        expect(testIdsStartingWith(html, `${prefix}-level-`)).toEqual([
          `${prefix}-level-${String(level.priceCoin)}`,
        ]);
        expect(byTestId(html, `${prefix}-level-${String(level.priceCoin)}`)?.text).toBe(
          rowText(level),
        );
        expect(byTestId(html, `${prefix}-best`)?.text).toBe(
          `${copy.marketBookBest} ${price(level.priceCoin)}`,
        );
      }
      expect(byTagName(html, 'td')).toHaveLength(6);
      expect(byTagName(html, 'th').map((h) => h.text)).toEqual(
        Array(2).fill([copy.marketBookPrice, copy.marketBookQty, copy.marketBookCumulative]).flat(),
      );
      expect(html.match(/scope="col"/g)).toHaveLength(6);
      expect(html).not.toContain('스프레드');
      expect(byTagName(html, 'meter')).toHaveLength(0);
      expect(byTagName(html, 'progress')).toHaveLength(0);
    },
  );

  it('shows one native, non-submitting button per level and disables stale or blocked picks', () => {
    const picks = (html: string) =>
      byTagName(html, 'button').filter((button) =>
        button.attributes['aria-label']?.endsWith('지정가로 입력'),
      );
    const html = draw(BOOK);
    const buttons = picks(html);
    expect(buttons.map((button) => button.text)).toEqual([price(60), price(30)]);
    expect(buttons.map((button) => button.attributes.type)).toEqual(['button', 'button']);
    // Each row says what a press starts: an ask a buy, a bid a sale (plan 02 §6.1).
    expect(buttons.map((button) => button.attributes['aria-label'])).toEqual([
      `YES 매도호가 ${price(60)} 매수 지정가로 입력`,
      `YES 매수호가 ${price(30)} 매도 지정가로 입력`,
    ]);
    expect(buttons[0]?.attributes.disabled).toBeUndefined();
    expect(html).toContain(copy.marketBookLimitHint);
    for (const disabled of [draw(BOOK, { view: 'stale' }), draw(BOOK, { enabled: false })]) {
      expect(picks(disabled)).toHaveLength(2);
      expect(picks(disabled).every((button) => button.attributes.disabled !== undefined)).toBe(
        true,
      );
      for (const side of ['yes', 'no'])
        expect(byTestId(disabled, `${BOOK_ID}-select-${side}`)?.attributes.disabled).toBeDefined();
      expect(disabled).not.toContain(copy.marketBookLimitHint);
    }
  });

  it('says 호가 없음 on an empty side and borrows nothing from the other side or contract', () => {
    const html = draw({ ...BOOK, contracts: [{ ...YES, asks: [], bestAskCoin: null }, NO] });
    const yesAsks = byTestId(html, `${BOOK_ID}-yes-asks`);
    expect(byTestId(html, `${BOOK_ID}-yes-asks-empty`)?.text).toBe(copy.marketBookEmpty);
    expect(byTestId(html, `${BOOK_ID}-yes-asks-best`)).toBeUndefined();
    expect(testIdsStartingWith(html, `${BOOK_ID}-yes-asks-level-`)).toEqual([]);
    // Not 100 − 30 of the same contract, nor NO's 40 bid made an ask.
    expect(yesAsks?.text).not.toContain(price(70));
    expect(byTestId(html, `${BOOK_ID}-yes`)?.text).not.toContain(price(70));
    expect(yesAsks?.text).not.toContain(price(60));
  });

  it.each(['YES', 'NO'] as const)('shows only the selected %s empty sides', (outcome) => {
    const html = draw(EMPTY, { outcome });
    const key = outcome.toLowerCase();
    expect(testIdsStartingWith(html, BOOK_ID).filter((id) => id.endsWith('-empty'))).toEqual([
      `${BOOK_ID}-${key}-asks-empty`,
      `${BOOK_ID}-${key}-bids-empty`,
    ]);
    expect(byTestId(html, `${BOOK_ID}-reason`)).toBeUndefined();
    expect(byTagName(html, 'table')).toEqual([]);
    expect(html).not.toContain(copy.marketBookLimitHint);
  });

  it('draws one reason line in place of the contracts when the book has a reason', () => {
    const html = draw({ ...EMPTY, marketRejectReason: 'closed' });
    expect(byTestId(html, `${BOOK_ID}-reason`)?.text).toBe(copy.marketBookReasonClosed);
    expect(byTagName(html, 'h2').map((h) => h.text)).toEqual([copy.marketOrderBook]);
    expect(byTagName(html, 'h3')).toEqual([]);
    expect(byTestId(html, `${BOOK_ID}-yes`)).toBeUndefined();
    expect(html).not.toContain(copy.marketBookEmpty);
    // The reason alone decides it: the same contracts with no reason are drawn.
    const open = draw(BOOK);
    expect(byTestId(open, `${BOOK_ID}-reason`)).toBeUndefined();
    expect(byTestId(open, `${BOOK_ID}-yes`)).toBeDefined();
  });

  it('shows five levels a side and a 더 보기 for the rest, opens that side only, and 접기', () => {
    const seven = (from: number): OrderBookLevel[] =>
      Array.from({ length: 7 }, (_, i) => ({ priceCoin: from - i, qty: 1 }));
    const deep: OrderBook = {
      ...BOOK,
      contracts: [
        { ...YES, bids: seven(30), bestBidCoin: 30 },
        { ...NO, asks: seven(70).reverse(), bestAskCoin: 64 },
      ],
    };
    const folded = draw(deep);
    for (const side of ['yes-bids', 'no-asks'] as const) {
      const selected = side === 'yes-bids' ? folded : draw(deep, { outcome: 'NO' });
      expect(testIdsStartingWith(selected, `${BOOK_ID}-${side}-level-`), side).toHaveLength(5);
      const more = byTestId(selected, `${BOOK_ID}-${side}-more`);
      expect(more?.text, side).toBe(copy.marketBookShowAll);
      expect(more?.attributes['aria-expanded'], side).toBe('false');
    }
    expect(byTestId(folded, `${BOOK_ID}-yes-bids-more`)?.attributes['aria-label']).toBe(
      'YES 매수호가 더 보기',
    );
    // The first five are the best five, in the book's order.
    expect(testIdsStartingWith(folded, `${BOOK_ID}-yes-bids-level-`)).toEqual(
      [30, 29, 28, 27, 26].map((p) => `${BOOK_ID}-yes-bids-level-${String(p)}`),
    );
    // A side of one level has no 더 보기.
    expect(byTestId(folded, `${BOOK_ID}-yes-asks-more`)).toBeUndefined();

    const opened = draw(deep, { expanded: { ...FOLDED, 'yes-bids': true } });
    expect(testIdsStartingWith(opened, `${BOOK_ID}-yes-bids-level-`)).toHaveLength(7);
    // The open side keeps its button, now 접기 (owner decision 2026-11-16, ADR-0138): it stays,
    // so the focus stays on it, and it says the side is open.
    const collapse = byTestId(opened, `${BOOK_ID}-yes-bids-more`);
    expect(collapse?.text).toBe(copy.marketBookCollapse);
    expect(collapse?.attributes['aria-expanded']).toBe('true');
    expect(collapse?.attributes['aria-label']).toBe('YES 매수호가 접기');
    expect(byTestId(opened, `${BOOK_ID}-yes-bids-level-24`)?.text).toBe(
      rowText({ priceCoin: 24, qty: 1 }, 7),
    );
    // Switching contracts preserves the other side's folded state and resets the running sum.
    const other = draw(deep, { outcome: 'NO', expanded: { ...FOLDED, 'yes-bids': true } });
    expect(testIdsStartingWith(other, `${BOOK_ID}-no-asks-level-`)).toHaveLength(5);
    const otherMore = byTestId(other, `${BOOK_ID}-no-asks-more`);
    expect(otherMore?.text).toBe(copy.marketBookShowAll);
    expect(otherMore?.attributes['aria-expanded']).toBe('false');
    // A side of five levels or fewer has no button, open or not.
    const shallowOpen = draw(deep, { expanded: { ...FOLDED, 'yes-asks': true } });
    expect(byTestId(shallowOpen, `${BOOK_ID}-yes-asks-more`)).toBeUndefined();
    expect(byTestId(opened, `${BOOK_ID}-yes-asks-more`)).toBeUndefined();
    expect(byTestId(opened, `${BOOK_ID}-no-bids-more`)).toBeUndefined();
  });

  it('keeps the card and its title in every state, and the last book under a stale notice', () => {
    const pending = draw(undefined, { view: 'pending' });
    expect(byTestId(pending, BOOK_ID)).toBeDefined();
    expect(byTagName(pending, 'h2').map((h) => h.text)).toEqual([copy.marketOrderBook]);
    expect(byTestId(pending, `${BOOK_ID}-pending`)).toBeDefined();
    expect(byTestId(pending, `${BOOK_ID}-yes`)).toBeUndefined();

    const failed = draw(undefined, { view: 'failed' });
    expect(byTestId(failed, `${BOOK_ID}-failed`)?.text).toContain(copy.errUnknown);
    expect(byTestId(failed, `${BOOK_ID}-failed`)?.text).toContain(copy.retry);
    expect(byTestId(failed, `${BOOK_ID}-pending`)).toBeUndefined();

    const stale = draw(BOOK, { view: 'stale' });
    expect(byTestId(stale, `${BOOK_ID}-stale`)?.text).toContain(copy.marketRefreshFailed);
    expect(byTestId(stale, `${BOOK_ID}-yes-asks-level-60`)).toBeDefined();

    const ready = draw(BOOK);
    expect(byTestId(ready, `${BOOK_ID}-stale`)).toBeUndefined();
    expect(byTestId(ready, `${BOOK_ID}-pending`)).toBeUndefined();
    expect(byTestId(ready, `${BOOK_ID}-failed`)).toBeUndefined();
  });
});

describe('public liquidity guidance (#461)', () => {
  const id = 'market-order-book-liquidity-hint';
  const oneSided = {
    ...BOOK,
    contracts: [
      { ...YES, bestAskCoin: null, asks: [] },
      { ...NO, bestBidCoin: null, bids: [] },
    ],
  };

  it('offers a limit wait on the selected empty side without suggesting a market halt or naming a supplier', () => {
    for (const [html, reason] of [
      [draw(oneSided), copy.marketBookNoAsks],
      [draw(oneSided, { outcome: 'NO' }), copy.marketBookNoBids],
      [draw(EMPTY), copy.marketBookNeitherSide],
    ] as const) {
      const hint = byTestId(html, id);
      expect(hint?.attributes.role).toBe('status');
      expect(hint?.text).toBe(`${reason} 지정가로 대기할 수 있습니다.`);
      expect(hint?.text).not.toMatch(/봇|보호|중단|종료|마감|마켓메이커|maker|bot/i);
      expect(byTestId(html, `${BOOK_ID}-reason`)).toBeUndefined();
      expect(byTestId(html, `${BOOK_ID}-select-yes`)?.attributes.disabled).toBeUndefined();
    }
    expect(byTestId(draw(BOOK), id)).toBeUndefined();
  });

  it('warns only above the full displayed side, accounting for limit prices, independently of expansion', () => {
    const asks = Array.from({ length: 6 }, (_, index) => ({ priceCoin: 60 + index, qty: 2 }));
    const book = { ...BOOK, contracts: [{ ...YES, asks }, NO] };
    const buy = { outcome: 'YES', side: 'buy', timeInForce: 'ioc' } as const;
    const hint = (terms: OrderTerms) => byTestId(draw(book, { terms }), id)?.text;
    for (const qty of [10, 11, 12]) expect(hint({ ...buy, qty })).toBeUndefined();
    const partial = `${copy.marketBookPartialBuy} ${copy.marketBookWaitLimit}`;
    expect(hint({ ...buy, qty: 13 })).toBe(partial);
    expect(hint({ ...buy, qty: 5, timeInForce: 'gtc', limitPriceCoin: 61 })).toBe(partial);
    expect(hint({ ...buy, qty: 4, timeInForce: 'gtc', limitPriceCoin: 61 })).toBeUndefined();
    expect(hint({ ...buy, qty: 4, side: 'sell' })).toContain(copy.marketBookPartialSell);
    expect(hint({ ...buy, qty: 3, side: 'sell' })).toBeUndefined();
    expect(hint({ ...buy, qty: 13, outcome: 'NO' })).toBeUndefined();
    expect(hint({ ...buy, budgetCoin: '5000' })).toBeUndefined();
  });

  it('skips partial-fill advice for quantity the member cannot sell', () => {
    const terms = { outcome: 'YES', side: 'sell', timeInForce: 'ioc', qty: 10 } as const;
    const panel = {
      check: { ok: true, terms },
      inputClosed: null,
      block: null,
      shortfall: null,
    } as const;
    expect(liquidityTerms(panel)).toEqual(terms);
    expect(liquidityTerms({ ...panel, block: 'insufficient_contracts' })).toBeUndefined();
  });

  it('omits guidance while inactive, unable to trade or holding a previous answer', () => {
    for (const html of [
      draw(EMPTY, { enabled: false }),
      draw(EMPTY, { active: false }),
      ...(['not_open_yet', 'paused', 'closed'] as const).map((marketRejectReason) =>
        draw({ ...EMPTY, marketRejectReason }),
      ),
      ...(['failed', 'pending', 'stale'] as const).map((view) => draw(EMPTY, { view })),
    ])
      expect(byTestId(html, id)).toBeUndefined();
  });

  it('keeps both hints off when the book recovers before the market, including deferred hydration', async () => {
    const client = new QueryClient();
    const market = { id: ID, status: 'open' } as const;
    const key = marketKey(ID);
    client.setQueryData(key, market);
    let finish!: () => void;
    const reading = client.fetchQuery({
      queryKey: key,
      queryFn: () =>
        new Promise<typeof market>((resolve) => {
          finish = () => resolve(market);
        }),
    });
    const recovered = { status: 'success', fetchStatus: 'idle', data: oneSided } as const;
    const hint = (pending: boolean) => bookHintFresh(client, ID, market, recovered, pending);
    try {
      expect(client.getQueryState(key)).toMatchObject({
        status: 'success',
        fetchStatus: 'fetching',
      });
      expect(hint(true)).toBe(false);
      expect(hint(false)).toBe(false);
      finish();
      await reading;
      expect(hint(true)).toBe(false);
      expect(hint(false)).toBe(true);
    } finally {
      client.clear();
    }
  });

  it('accepts a full socket snapshot after a failed refresh despite retained failureCount', async () => {
    const client = getQueryClient();
    const market = { id: ID, status: 'open' } as const;
    client.setQueryData(marketKey(ID), market);
    client.setQueryData(marketBookKey(ID), {
      ...BOOK,
      readStartedAt: '2026-09-07T00:00:00.000Z',
      asOf: '2026-09-07T00:00:00.000Z',
    });
    const query = new QueryObserver<OrderBook>(client, {
      queryKey: marketBookKey(ID),
      queryFn: () => Promise.reject(new Error('refresh failed')),
      retry: false,
    });
    const unsubscribe = query.subscribe(() => undefined);
    const hint = () => {
      const current = query.getCurrentResult();
      return byTestId(
        draw(current.data, { active: bookHintFresh(client, ID, market, current, false) }),
        id,
      );
    };
    try {
      const failed = await query.refetch();
      expect(failed.isRefetchError).toBe(true);
      expect(bookHintFresh(client, ID, market, failed, false)).toBe(false);
      const ts = '2026-09-07T00:00:00.002Z';
      applyBookSnapshot(client, {
        type: 'market:book',
        marketId: ID,
        ts,
        snapshot: { ...oneSided, readStartedAt: '2026-09-07T00:00:00.001Z', asOf: ts },
      });
      expect(query.getCurrentResult().failureCount).toBe(1);
      expect(hint()?.text).toContain(copy.marketBookNoAsks);
      const recheck = query.refetch();
      expect(hint()).toBeUndefined();
      await recheck;
      expect(hint()).toBeUndefined();
    } finally {
      unsubscribe();
      client.clear();
    }
  });

  it('suppresses guidance while offline, hidden or waiting for a fresh book on reconnect', () => {
    const client = new QueryClient();
    const notify = vi.fn();
    const unsubscribe = observeResnapshot(client, notify);
    const online = onlineManager.isOnline();
    try {
      onlineManager.setOnline(true);
      focusManager.setFocused(true);
      expect(bookHintActive(client, ID, false)).toBe(false);
      expect(bookHintActive(client, ID, true)).toBe(true);
      onlineManager.setOnline(false);
      expect(bookHintActive(client, ID, true)).toBe(false);
      setResnapshotOwed(client, [MARKET_BOOK_KEY]);
      onlineManager.setOnline(true);
      expect(bookHintActive(client, ID, true)).toBe(false);
      setResnapshotOwed(client, null);
      expect(bookHintActive(client, ID, true)).toBe(true);
      expect(notify).toHaveBeenCalledTimes(2);
      focusManager.setFocused(false);
      expect(bookHintActive(client, ID, true)).toBe(false);
    } finally {
      unsubscribe();
      onlineManager.setOnline(online);
      focusManager.setFocused(undefined);
      client.clear();
    }
  });
});

describe('book and panel controls (#452)', () => {
  const visitor = {
    state: INITIAL_ORDER_PANEL,
    viewer: 'visitor',
    accountKnown: true,
    accountFailed: false,
    account: null,
    orderArea: true,
    inputClosed: null,
    opening: false,
    mdUp: true,
    edit: vi.fn(),
    pickBookPrice: vi.fn(),
  } satisfies Parameters<typeof bookPanelControls>[0];

  it('puts the selected contract’s quantity warning in the modal input only while actionable', () => {
    const id = 'order-sheet-liquidity-hint';
    const render = (
      props: Partial<OrderPanelContextValue> = {},
      place: 'sheet' | 'column' = 'sheet',
    ) => {
      const input = { ...INITIAL_ORDER_PANEL.input, qty: '3' };
      const state = { ...INITIAL_ORDER_PANEL, input };
      currentPanel.mockReturnValue({
        ...visitor,
        state,
        mdUp: place === 'column',
        check: orderTermsOf(input),
        book: BOOK,
        bookHintReady: true,
        block: null,
        shortfall: null,
        ...props,
      });
      return renderWithQueries(<OrderPanel place={place} />);
    };
    const html = render();
    const hint = byTestId(html, id)!;
    expect(hint.attributes.role).toBe('status');
    expect(hint.text).toBe(`${copy.marketBookPartialBuy} ${copy.marketBookWaitLimit}`);
    expect(html.indexOf('order-qty')).toBeLessThan(html.indexOf(id));
    expect(html.indexOf(id)).toBeLessThan(html.indexOf('order-confirm-open'));
    const sell = { ...INITIAL_ORDER_PANEL.input, outcome: 'NO', side: 'sell', qty: '2' } as const;
    const selling = render({
      state: { ...INITIAL_ORDER_PANEL, input: sell },
      check: orderTermsOf(sell),
    });
    expect(byTestId(selling, id)?.text).toBe(
      `${copy.marketBookPartialSell} ${copy.marketBookWaitLimit}`,
    );
    for (const hidden of [
      render({}, 'column'),
      render({ bookHintReady: false }),
      render({ inputClosed: 'closed' }),
      render({ account: 'restricted' }),
      render({ opening: true }),
      render({ block: 'insufficient_contracts' }),
      // Enough asks for this buy. Missing bids are irrelevant in the sheet.
      render({
        book: {
          ...BOOK,
          contracts: [
            { ...YES, asks: [{ priceCoin: 60, qty: 3 }], bestBidCoin: null, bids: [] },
            NO,
          ],
        },
      }),
    ])
      expect(byTestId(hidden, id)).toBeUndefined();
  });

  it('lets a visitor pick a limit and updates only the panel outcome on a contract change', () => {
    const controls = bookPanelControls(visitor);
    expect(controls.outcome).toBe('YES');
    expect(controls.onPrice).toBe(visitor.pickBookPrice);
    controls.onSelect?.('YES');
    controls.onSelect?.('NO');
    expect(visitor.edit.mock.calls).toEqual([[{ outcome: 'NO' }]]);
    expect(visitor.pickBookPrice).not.toHaveBeenCalled();
    const input = { ...visitor.state.input, outcome: 'NO' as const };
    const member = bookPanelControls({
      ...visitor,
      viewer: 'member',
      mdUp: false,
      state: { ...visitor.state, input },
    });
    expect(member.outcome).toBe('NO');
    expect(member.onPrice).toBe(visitor.pickBookPrice);
  });

  it('keeps the public contract choice available to an account blocked from order entry', () => {
    for (const account of ['restricted', 'admin'] as const) {
      const controls = bookPanelControls({ ...visitor, viewer: 'member', account });
      expect(controls.onSelect).toBeDefined();
      expect(controls.onPrice).toBeUndefined();
    }
  });

  it('keeps a separate read-only selection when a member profile read fails', () => {
    const onSelect = vi.fn();
    const edit = vi.fn();
    const controls = bookPanelControls(
      { ...visitor, viewer: 'member', accountKnown: false, accountFailed: true, edit },
      { outcome: 'NO', onSelect },
    );
    expect(controls.outcome).toBe('NO');
    expect(controls.onPrice).toBeUndefined();
    controls.onSelect?.('YES');
    expect(onSelect).toHaveBeenCalledWith('YES');
    expect(edit).not.toHaveBeenCalled();
  });

  it('withholds edits while the panel is unavailable or a confirmation is opening', () => {
    for (const unavailable of [
      { viewer: 'unknown' },
      { viewer: 'member', accountKnown: false },
      { opening: true },
      { orderArea: false },
      { mdUp: null },
      { inputClosed: 'paused' },
      { inputClosed: 'closed' },
    ] as const) {
      expect(bookPanelControls({ ...visitor, ...unavailable })).toEqual({ outcome: 'YES' });
    }
  });

  it('takes presses again once a result is left for the market', () => {
    const result: OrderPanelState = {
      ...INITIAL_ORDER_PANEL,
      step: { name: 'result', order: {} as Order, replayed: false },
    };
    expect(bookPanelControls({ ...visitor, state: result })).toEqual({ outcome: 'YES' });
    const back = orderPanelReducer(result, { type: 'backToMarket' });
    const controls = bookPanelControls({ ...visitor, state: back });
    expect(controls.onPrice).toBe(visitor.pickBookPrice);
    expect(controls.onSelect).toBeDefined();
  });
});

describe('OrderBookSection', () => {
  const source = readFileSync(new URL('./order-book.tsx', import.meta.url), 'utf8');
  const section = source.slice(
    source.indexOf('export function OrderBookSection('),
    source.indexOf('export interface OrderBookViewProps'),
  );

  it('reads the public book through the one hook and its four states', () => {
    expect(section).toContain('const query = useOrderBook(marketId);');
    expect(section).toContain(
      "view={staleDepth ? (query.isFetching ? 'pending' : 'failed') : listView(query)}",
    );
    expect(section).toContain('book={query.data}');
  });

  it('reads the book again a second past an open market’s close, from the server’s anchor', () => {
    expect(section).toContain('const clock = bookClockCorrection(queryClient, marketId) ?? now;');
    expect(section).toContain('useInstantReached(bookRereadAt(market), clock, () => {');
    expect(section).toContain('if (market) noteBookClose(queryClient, marketId, market.closeAt);');
    expect(section).toContain('query.data?.marketRejectReason === null');
    expect(section).toContain('!isPreCloseMarketStatus(market.status)');
    expect(section).toContain('void restartQueries(queryClient, marketBookKey(marketId));');
  });

  it('keeps one 더 보기 state per side, which its button flips', () => {
    for (const side of Object.keys(FOLDED)) expect(section).toContain(`'${side}': false`);
    expect(section).toContain('[key]: !previous[key]');
    expect(section).toContain('onToggle={toggleSide}');
    expect(source).toContain('memo(function BookContract(');
  });

  // The static HTML drops the styles, so which header row shows is pinned in the source: one per
  // contract, over 매도호가's table, or 매수호가's when there is no ask (the `scope="col"` count
  // above holds every header, shown or not).
  it('shows one header row per contract, over its first table', () => {
    expect(source).toContain("showsHead={side === 'asks' || contract.asks.length === 0}");
    expect(source).toContain('<Table.Header {...(showsHead ? {} : { srOnly: true })}>');
  });

  // The button stays as its side opens (it turns into 접기), so the focus stays on it and nothing
  // moves it — clicks do not run under node, so the e2e watches the focus stay.
  it('keeps the button drawn on an open side and moves no focus', () => {
    expect(source).toContain('if (hiddenCount === 0) return null;');
    expect(source).not.toContain('flushSync');
    expect(source).not.toContain('.focus()');
    expect(source).not.toContain('tabIndex');
  });

  it('shares the order panel selection and only fills an editable limit', () => {
    expect(section).toContain('const panel = useOrderPanel();');
    expect(section).toContain(
      '{...bookPanelControls(panel, { outcome: inspected, onSelect: inspect })}',
    );
    expect(source).not.toMatch(/\.submit\(|\.openConfirm\(/);
  });
});
