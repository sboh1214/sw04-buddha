import type { APIResponse, Locator, Page, Request, Route, WebSocketRoute } from '@playwright/test';
import { type AdminMarket, type Order, formatCoin, parseCoinAmount } from '@buddha/shared';
import { copy } from '../src/copy';
import {
  expectNoExcludedText,
  expectNotCollapsed,
  expectOrdersOnMy,
  fillOrder,
  openPanel,
  openReview,
} from './acceptance';
import {
  E2E_PASSWORD,
  adminAccount,
  createOpenMarket,
  dataOf,
  documentSurvived,
  expect,
  freshEmail,
  helperTraders,
  markDocument,
  meOf,
  placeOrder,
  signIn,
  signUp,
  test,
} from './helpers';

/**
 * 주문 패널과 주문 확인 화면 (#66, ADR-0140; ADR-0135 D1~D13, E3, H6, owner answers 66-Q1~Q4), on
 * markets each test opens for itself, with a fresh browser member M and a fresh counterparty C who
 * makes the book through the API (orders.spec.ts's helpers). C's two buys sum below 100, so C's
 * own orders never cross; each member sends six orders or fewer, under the test intake's 20 a
 * minute (global-setup.ts). The width is read off the market, 5 in the test setup: an immediate
 * YES buy against a YES ask of 60 is sent with 65, an immediate YES sell against a bid of 40 with
 * 35 — never the 99 or 1 a quote starts from.
 *
 * Both projects: below md the panel is the sheet the 매수 bar opens, from md the order column —
 * one state behind both (`OrderPanelProvider`). #189 (ADR-0178) adds the screen acceptance steps:
 * the immediate buy by an amount and by a quantity on both contracts and each path's result on
 * MY's 보유 계약·대기 주문·거래 이력 (기준 1), 확인 shown in full on the 375 project (기준 5, 189-2),
 * and an order whose answer is lost while the connection is down — the context offline and the
 * realtime socket cut through `routeWebSocket` — read back once it is up, with the fill missed
 * meanwhile shown once the socket joins again (기준 3). The 1-hour expiry, the reasons' sentences, the
 * arithmetic of 확인, the debounce and a restricted account are the unit tests'
 * (lib/order-*.test.ts).
 */

const ORDERS_PATH = (marketId: string) => `/api/v1/markets/${marketId}/orders`;

/** The order bodies and request ids this page sends to the market's intake. */
function watchOrders(page: Page, marketId: string): { bodies: unknown[]; keys: string[] } {
  const seen = { bodies: [] as unknown[], keys: [] as string[] };
  page.on('request', (request: Request) => {
    if (request.method() !== 'POST' || !request.url().endsWith(ORDERS_PATH(marketId))) return;
    seen.bodies.push(request.postDataJSON());
    seen.keys.push(request.headers()['idempotency-key'] ?? '');
  });
  return seen;
}

/** M's orders on the market, through the API. */
async function ordersOn(page: Page, marketId: string): Promise<Order[]> {
  return dataOf<Order[]>(await page.request.get(`/api/v1/me/orders?marketId=${marketId}`));
}

/**
 * The page's realtime socket through Playwright (`routeWebSocket`), so a test can cut it as a lost
 * connection does and let it back (#189 기준 3): proxied to the API frame for frame while up; on
 * `cut` every open one is closed, and until `restore` each new one the client opens is closed at
 * once (its polling fallback then meets the context's offline). `joins` counts the frames that ask
 * for `marketId`'s room — one per (re)connect (`subscribed`'s predicate). Set before `goto`.
 */
async function cuttableRealtime(page: Page, marketId: string, holdHandshake = false) {
  let up = true;
  let joins = 0;
  const held: (() => void)[] = [];
  const open: { client: WebSocketRoute; server: WebSocketRoute }[] = [];
  await page.routeWebSocket(
    (url) => url.searchParams.has('EIO'),
    (client) => {
      if (!up) {
        void client.close().catch(() => undefined);
        return;
      }
      const server = client.connectToServer();
      client.onMessage((message) => {
        const text = typeof message === 'string' ? message : message.toString('utf8');
        if (text.includes('subscribe') && text.includes(marketId)) joins += 1;
        server.send(message);
      });
      server.onMessage((message) => {
        if (holdHandshake) held.push(() => client.send(message));
        else client.send(message);
      });
      open.push({ client, server });
    },
  );
  return {
    joins: () => joins,
    async cut(): Promise<void> {
      up = false;
      for (const { client, server } of open.splice(0)) {
        await server.close().catch(() => undefined);
        await client.close().catch(() => undefined);
      }
    },
    restore(): void {
      up = true;
      holdHandshake = false;
      for (const deliver of held.splice(0)) deliver();
    },
  };
}

async function expectSaleProceedsFirst(review: Locator, label: string, amount: string) {
  const proceeds = review
    .getByTestId('order-review-rows')
    .locator(':scope > [data-testid]')
    .first();
  await expect(proceeds).toHaveAttribute('data-testid', 'order-review-pay');
  await expect(proceeds.getByText(label, { exact: true })).toBeVisible();
  await expect(proceeds.getByText(amount, { exact: true })).toBeVisible();
}

async function widthOf(admin: Parameters<typeof createOpenMarket>[0], marketId: string) {
  const market = await dataOf<AdminMarket>(await admin.get(`/api/v1/admin/markets/${marketId}`));
  if (market.priceProtectionTicks === null) throw new Error('no 가격 보호 폭: global-setup.ts');
  return market.priceProtectionTicks;
}

test.describe('주문 패널 (#66)', () => {
  test('#463 첫 연결 전과 재연결 중에는 새 주문만 보류하고 자동 제출하지 않는다', async ({
    admin,
    page,
  }) => {
    const market = await createOpenMarket(admin);
    await signUp(page, freshEmail());
    const pending = (
      await placeOrder(page.request, market.id, crypto.randomUUID(), {
        side: 'buy',
        outcome: 'YES',
        qty: 1,
        timeInForce: 'gtc',
        limitPriceCoin: 12,
      })
    ).order;
    // Hold the initial server handshake until the member opens the review.
    // Only the realtime transport is affected, never prices or cancels.
    const realtime = await cuttableRealtime(page, market.id, true);
    await page.route(
      (url) => url.searchParams.has('EIO') && url.searchParams.get('transport') === 'polling',
      (route) => route.abort(),
    );
    const sent = watchOrders(page, market.id);
    await page.goto(`/markets/${market.slug}`);
    const panel = await openPanel(page, 'YES');
    const warning = panel.getByTestId('order-disconnected');
    await expect(warning).toBeVisible();
    await expect(panel.getByTestId('order-last-update')).toHaveText(
      /호가 마지막 갱신.*\d{1,2}:\d\d/,
    );
    await fillOrder(panel, { kind: 'gtc', qty: 2, limit: 23 });
    const review = await openReview(panel);
    const submit = review.getByTestId('order-submit');
    await expect(submit).toBeDisabled();
    expect(sent.keys).toEqual([]);
    realtime.restore();
    await expect(submit).toBeEnabled({ timeout: 20_000 });
    await expect(warning).toBeHidden();
    expect(sent.keys).toEqual([]);
    // Scroll a long review until the top is outside the sheet/column.
    await review.getByTestId('first-order-guide-toggle').click();
    await review
      .getByTestId('order-review-payout-note')
      .evaluate((note) => note.scrollIntoView({ block: 'start', behavior: 'instant' }));
    await expect(review.getByRole('heading', { name: copy.orderReviewTitle })).not.toBeInViewport();
    await realtime.cut();
    await expect(submit).toBeDisabled();
    const actions = review.getByTestId('order-review-actions');
    await expect(actions.getByTestId('order-disconnected')).toBeInViewport({ ratio: 0.95 });
    await expect(actions.getByTestId('order-last-update')).toBeInViewport({ ratio: 0.95 });
    await expect(submit).toBeInViewport({ ratio: 0.95 });
    const portrait = page.viewportSize();
    if (portrait && portrait.width < 768) {
      await page.setViewportSize({ width: 667, height: 375 });
      await expect(actions).toHaveCSS('position', 'static');
      // A sticky warning can cover a row while it still intersects the scrollport.
      // Check what would actually receive a tap at the centre of each scrolled row.
      for (const name of ['limit', 'pay-full', 'payout-note']) {
        const row = review.getByTestId(`order-review-${name}`);
        await row.evaluate((node) => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
        await expectNotCollapsed(row, name);
        const exposed = await row.evaluate((node) => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return node.contains(document.elementFromPoint(x + width / 2, y + height / 2));
        });
        expect(exposed, name).toBe(true);
      }
      await expectNotCollapsed(actions.getByTestId('order-disconnected'), '연결 상태');
      await submit.scrollIntoViewIfNeeded();
      await expect(submit).toBeInViewport({ ratio: 0.95 });
      await expect(submit).toBeDisabled();
      await page.setViewportSize(portrait);
      await expect(actions).toHaveCSS('position', 'sticky');
      expect(sent.keys).toEqual([]);
    }
    await review.getByTestId('order-review-edit').click();
    await fillOrder(panel, { kind: 'gtc', qty: 3, limit: 24 });
    await expect((await openReview(panel)).getByTestId('order-submit')).toBeDisabled();
    // Same offline socket, independent authenticated HTTP cancellation.
    await page.goto('/my/orders');
    const row = page.getByTestId(`portfolio-order-${pending.id}`);
    await row.getByTestId('order-row-cancel').click();
    await page.getByTestId('order-cancel-confirm').click();
    await expect(row).toHaveCount(0);
    expect(sent.keys).toEqual([]);
    expect(await ordersOn(page, market.id)).toMatchObject([
      { id: pending.id, status: 'cancelled' },
    ]);
  });

  test('즉시 거래 네 경로와 금액·수량 매수: 확인 화면의 한도가 보내는 한도이고, 남은 수량은 취소되며, 두 번 눌러도 주문은 하나이며, 결과가 MY에 있다 @ac189-1 @ac189-11', async ({
    admin,
    browser,
    page,
  }) => {
    const market = await createOpenMarket(admin);
    const width = await widthOf(admin, market.id);
    const cContext = await browser.newContext();
    try {
      const cPage = await cContext.newPage();
      await signUp(cPage, freshEmail());
      await signUp(page, freshEmail());
      const c = cPage.request;
      // C: a NO bid of 40 is a YES ask of 60 (one), and a YES bid of 40 is a NO ask of 60 (three).
      const gtc = { timeInForce: 'gtc', limitPriceCoin: 40 } as const;
      await placeOrder(c, market.id, crypto.randomUUID(), {
        ...gtc,
        outcome: 'NO',
        side: 'buy',
        qty: 1,
      });
      await placeOrder(c, market.id, crypto.randomUUID(), {
        ...gtc,
        outcome: 'YES',
        side: 'buy',
        qty: 3,
      });
      const sent = watchOrders(page, market.id);
      await page.goto(`/markets/${market.slug}`);
      // The header's 가용 코인 before any order, as `GET /me` has it.
      const chip = page.getByTestId('balance-chip');
      const coinBefore = parseCoinAmount((await meOf(page.request)).balance.availableCoin);
      await expect(chip).toContainText(formatCoin(coinBefore));

      // --- YES 수량 매수 2 against one: 1 fills, the rest is cancelled (즉시 거래 잔량).
      let panel = await openPanel(page, 'YES');
      await fillOrder(panel, { qty: 2 });
      let review = await openReview(panel);
      for (const row of [
        'contract',
        'kind',
        'size',
        'limit',
        'filled',
        'avg',
        'pay',
        'max-spend',
      ]) {
        await expect(review.getByTestId(`order-review-${row}`), row).toBeVisible();
      }
      for (const row of ['fee', 'payout-win', 'net', 'payout-lose', 'payout-void', 'unfilled']) {
        await expect(review.getByTestId(`order-review-${row}`), row).toBeVisible();
      }
      const buyLimit = Math.min(99, 60 + width);
      await expect(review.getByTestId('order-review-limit')).toContainText(
        `${buyLimit.toFixed(2)} Coin`,
      );
      // #463: the price boundary, partial fill and cancellation describe the same frozen buy.
      await expect(review.getByTestId('order-review-protection')).toHaveText(
        copy.orderReviewProtectionBuy.replace('{price}', `${buyLimit.toFixed(2)} Coin`),
      );
      await expect(review.getByTestId('order-review-partial')).toContainText(
        '요청한 2계약 중 지금은 1계약만 체결될 수 있습니다. 예상대로 체결되면 남은 1계약은 바로 취소됩니다.',
      );
      await expect(review.getByTestId('order-review-avg')).toContainText('60.00 Coin');
      await expect(review.getByTestId('order-review-pay')).toContainText('60 Coin');
      // 66-Q1: on the expected fill, one contract.
      await expect(review.getByTestId('order-review-payout-note')).toHaveText(
        copy.orderReviewPayoutIoc,
      );
      await expect(review.getByTestId('order-review-payout-win')).toContainText('100 Coin');
      await expect(review.getByTestId('order-review-net')).toContainText('40 Coin');
      await expect(review.getByTestId('order-review-payout-void')).toContainText('합계 50 Coin');
      // Prices are Coin per contract: no probability anywhere in 확인.
      await expect(review).not.toContainText('%');
      // #189 기준 11: no probability input, score or rank on the panel and its 확인.
      await expectNoExcludedText(page);
      // A double press sends one order.
      await review.getByTestId('order-submit').dblclick();
      let result = panel.getByTestId('order-result');
      await expect(result).toHaveAttribute('data-status', 'cancelled');
      await expect(panel.getByTestId('order-result-reason')).toContainText('즉시 거래 잔량');
      await expect(panel.getByTestId('order-result-filled-qty')).toContainText('1계약');
      await expect(panel.getByTestId('order-result-cancelled')).toContainText('1계약');
      // The way to the order's 주문 상세 (#123, ADR-0141).
      await expect(panel.getByTestId('order-result-detail')).toHaveAttribute(
        'href',
        /^\/my\/orders\/[0-9a-f-]{36}$/,
      );
      expect(sent.bodies).toHaveLength(1);
      expect(sent.bodies[0]).toMatchObject({
        outcome: 'YES',
        side: 'buy',
        limitPriceCoin: buyLimit,
      });
      expect((await ordersOn(page, market.id)).length).toBe(1);
      // The result reads `me` again: the header's 가용 코인 is the server's, the fill paid.
      const coinAfter = parseCoinAmount((await meOf(page.request)).balance.availableCoin);
      expect(coinAfter).toBeLessThan(coinBefore);
      await expect(chip).toContainText(formatCoin(coinAfter));

      // --- C makes more YES supply (a NO bid of 40 is three YES asks of 60).
      await placeOrder(c, market.id, crypto.randomUUID(), {
        ...gtc,
        outcome: 'NO',
        side: 'buy',
        qty: 3,
      });

      // --- NO 금액 매수: too little for one contract is blocked by the quote's reason, then 100.
      await panel.getByTestId('order-new').click();
      panel = await openPanel(page, 'NO');
      await fillOrder(panel, { budget: 30 });
      await expect(panel.getByTestId('order-block')).toHaveAttribute(
        'data-reason',
        'budget_too_small',
      );
      await expect(panel.getByTestId('order-confirm-open')).toBeDisabled();
      await panel.getByTestId('order-budget').fill('100');
      review = await openReview(panel);
      await expect(review.getByTestId('order-review-size')).toContainText('100 Coin');
      await expect(review.getByTestId('order-review-unspent')).toContainText('40 Coin');
      await expect(review.getByTestId('order-review-partial')).toHaveCount(0);
      await review.getByTestId('order-submit').click();
      result = panel.getByTestId('order-result');
      await expect(result).toHaveAttribute('data-status', 'filled');
      await expect(panel.getByTestId('order-result-unspent')).toContainText('40 Coin');
      expect(sent.bodies[1]).toMatchObject({
        outcome: 'NO',
        budgetCoin: '100',
        limitPriceCoin: buyLimit,
      });

      // --- YES 즉시 매도 1 against C's bid of 40: sent with 40 − the width, never 1.
      await panel.getByTestId('order-new').click();
      // #463: from a NO buy, the YES holding switches both choices without sending an order.
      panel = await openPanel(page, 'NO');
      await fillOrder(panel, { qty: 1 });
      await expect(panel.getByTestId('order-holding-no')).toContainText('NO 보유 수량 1계약');
      const sellYes = panel.getByTestId('order-holding-yes-sell');
      await expect(sellYes).toBeEnabled();
      await sellYes.press('Enter');
      await expect(panel.getByTestId('order-side-sell')).toBeFocused();
      await expect(panel.getByTestId('order-side-sell')).toHaveAttribute('aria-pressed', 'true');
      await expect(panel.getByTestId('order-contract-yes')).toHaveAttribute('aria-pressed', 'true');
      await expect(panel.getByTestId('order-qty')).toHaveValue('1');
      await expect(panel.getByTestId('order-review')).toHaveCount(0);
      expect(sent.bodies).toHaveLength(2);
      await expect(panel.getByTestId('order-sellable')).toContainText('매도 가능 1계약');
      review = await openReview(panel);
      const sellLimit = Math.max(1, 40 - width);
      await expect(review.getByTestId('order-review-limit')).toContainText(
        `${sellLimit.toFixed(2)} Coin`,
      );
      await expect(review.getByTestId('order-review-protection')).toHaveText(
        copy.orderReviewProtectionSell.replace('{price}', `${sellLimit.toFixed(2)} Coin`),
      );
      await expectSaleProceedsFirst(review, copy.orderReceive, '40 Coin');
      // No 최소 수령, no payout or VOID on a sell.
      for (const row of ['min-receive', 'payout-win', 'net', 'payout-void', 'payout-note']) {
        await expect(review.getByTestId(`order-review-${row}`), row).toHaveCount(0);
      }
      await review.getByTestId('order-submit').click();
      await expect(panel.getByTestId('order-result')).toHaveAttribute('data-status', 'filled');
      expect(sent.bodies[2]).toMatchObject({
        outcome: 'YES',
        side: 'sell',
        limitPriceCoin: sellLimit,
      });

      // --- NO 즉시 매도 1 against C's NO bids of 40.
      await panel.getByTestId('order-new').click();
      panel = await openPanel(page, 'NO');
      await fillOrder(panel, { side: 'sell', qty: 1 });
      review = await openReview(panel);
      await review.getByTestId('order-submit').click();
      await expect(panel.getByTestId('order-result')).toHaveAttribute('data-status', 'filled');
      expect(sent.bodies[3]).toMatchObject({
        outcome: 'NO',
        side: 'sell',
        limitPriceCoin: sellLimit,
      });
      expect(sent.bodies).toHaveLength(4);
      expect(new Set(sent.keys).size).toBe(4);
      expect((await ordersOn(page, market.id)).length).toBe(4);

      // --- #189 기준 1: an immediate buy goes by an amount and by a quantity on both contracts.
      // YES 금액 매수 100 against C's two NO bids of 40 left (YES asks of 60): one contract, 40 back.
      await panel.getByTestId('order-new').click();
      panel = await openPanel(page, 'YES');
      await fillOrder(panel, { budget: 100 });
      review = await openReview(panel);
      await expect(review.getByTestId('order-review-size')).toContainText('100 Coin');
      await review.getByTestId('order-submit').click();
      await expect(panel.getByTestId('order-result')).toHaveAttribute('data-status', 'filled');
      await expect(panel.getByTestId('order-result-unspent')).toContainText('40 Coin');
      expect(sent.bodies[4]).toMatchObject({
        outcome: 'YES',
        side: 'buy',
        budgetCoin: '100',
        limitPriceCoin: buyLimit,
      });
      // NO 수량 매수 1 against C's YES bid of 40 left (a NO ask of 60).
      await panel.getByTestId('order-new').click();
      panel = await openPanel(page, 'NO');
      await fillOrder(panel, { qty: 1 });
      review = await openReview(panel);
      await expect(review.getByTestId('order-review-size')).toContainText('1계약');
      await review.getByTestId('order-submit').click();
      await expect(panel.getByTestId('order-result')).toHaveAttribute('data-status', 'filled');
      await expect(panel.getByTestId('order-result-filled-qty')).toContainText('1계약');
      expect(sent.bodies[5]).toMatchObject({
        outcome: 'NO',
        side: 'buy',
        qty: 1,
        limitPriceCoin: buyLimit,
      });
      expect(sent.bodies).toHaveLength(6);
      expect(new Set(sent.keys).size).toBe(6);
      expect((await ordersOn(page, market.id)).length).toBe(6);

      // --- MY (#189 범위 '결과가 MY의 보유 계약·대기 주문·거래 이력에 보인다'): one YES and one NO
      // held, no order left waiting, and the six ended orders with their fills.
      await expectOrdersOnMy(page, market.id);
      await expectNoExcludedText(page);
    } finally {
      await cContext.close();
    }
  });

  test('모바일 폭의 주문 확인은 즉시 수량·금액 매수와 지정가 매수에서 가격·수량·금액을 접힌 영역에 두지 않고 화면 안에 보인다 @ac189-5', async ({
    admin,
    browser,
    page,
  }) => {
    // 189-2: the 375 Chromium project alone. From md 확인 is the order column's, no sheet, so the
    // desktop run skips rather than count as this criterion's.
    test.skip(
      (page.viewportSize()?.width ?? 0) >= 768,
      '#189 기준 5 is the mobile-375 project (189-2)',
    );
    const market = await createOpenMarket(admin);
    const cContext = await browser.newContext();
    try {
      const cPage = await cContext.newPage();
      await signUp(cPage, freshEmail());
      await signUp(page, freshEmail());
      // C: a NO bid of 40 is a YES ask of 60, a YES bid of 40 a NO ask of 60 — one each, so both
      // immediate buys have a quote.
      for (const outcome of ['NO', 'YES'] as const) {
        await placeOrder(cPage.request, market.id, crypto.randomUUID(), {
          outcome,
          side: 'buy',
          timeInForce: 'gtc',
          limitPriceCoin: 40,
          qty: 1,
        });
      }
      await page.goto(`/markets/${market.slug}`);

      // N02 §4 (ADR-0135 D:16472): in each 확인 the price, the quantity or amount and what it pays
      // are shown in full — no folded region around them, on screen once scrolled to. Nothing is
      // sent: 수정 goes back to the panel each time.
      const reviews = [
        {
          name: 'YES 즉시 수량 매수',
          contract: 'YES',
          order: { qty: 1 },
          rows: ['size', 'limit', 'filled', 'avg', 'pay', 'max-spend'],
        },
        {
          name: 'NO 즉시 금액 매수',
          contract: 'NO',
          order: { budget: 100 },
          rows: ['size', 'limit', 'filled', 'pay', 'unspent'],
        },
        {
          name: 'YES 지정가 매수',
          contract: 'YES',
          order: { kind: 'gtc', qty: 2, limit: 50 },
          rows: ['size', 'limit', 'immediate', 'resting', 'pay', 'pay-full'],
        },
      ] as const;
      for (const { name, contract, order, rows } of reviews) {
        const panel = await openPanel(page, contract);
        await fillOrder(panel, order);
        const review = await openReview(panel);
        for (const row of rows) {
          await expectNotCollapsed(review.getByTestId(`order-review-${row}`), `${name} ${row}`);
        }
        await review.getByTestId('order-review-edit').click();
        await expect(review).toHaveCount(0);
      }
      expect(await ordersOn(page, market.id)).toHaveLength(0);
    } finally {
      await cContext.close();
    }
  });

  test('지정가 네 경로: 즉시 체결분과 대기분을 나누고(D8), 확인 중 호가가 바뀌면 알리되 고정한 숫자로 제출하며, 결과가 MY의 보유 계약·대기 주문·거래 이력에 있다(D7) @ac189-1 @ac189-11', async ({
    admin,
    browser,
    page,
  }) => {
    const market = await createOpenMarket(admin);
    const width = await widthOf(admin, market.id);
    const cContext = await browser.newContext();
    try {
      const cPage = await cContext.newPage();
      await signUp(cPage, freshEmail());
      await signUp(page, freshEmail());
      const c = cPage.request;
      await placeOrder(c, market.id, crypto.randomUUID(), {
        outcome: 'NO',
        side: 'buy',
        timeInForce: 'gtc',
        limitPriceCoin: 40,
        qty: 1,
      });
      // C's YES bid of 40 is a NO ask of 60: M buys one NO now, to sell it with a limit.
      await placeOrder(c, market.id, crypto.randomUUID(), {
        outcome: 'YES',
        side: 'buy',
        timeInForce: 'gtc',
        limitPriceCoin: 40,
        qty: 1,
      });
      const sent = watchOrders(page, market.id);
      await page.goto(`/markets/${market.slug}`);

      // --- NO 즉시 매수 1, then NO 지정가 매도 1 at 90: above every NO bid, so it rests.
      let panel = await openPanel(page, 'NO');
      await fillOrder(panel, { qty: 1 });
      let review = await openReview(panel);
      await review.getByTestId('order-submit').click();
      await expect(panel.getByTestId('order-result')).toHaveAttribute('data-status', 'filled');
      expect(sent.bodies.at(-1)).toMatchObject({
        outcome: 'NO',
        side: 'buy',
        limitPriceCoin: Math.min(99, 60 + width),
      });
      await panel.getByTestId('order-new').click();
      panel = await openPanel(page, 'NO');
      await fillOrder(panel, { side: 'sell', kind: 'gtc', qty: 1, limit: 90 });
      review = await openReview(panel);
      await expectSaleProceedsFirst(review, copy.orderReceiveImmediate, '0 Coin');
      await expect(review.getByTestId('order-review-min-receive')).toContainText('90 Coin');
      await expect(review.getByTestId('order-review-waiting')).toHaveText(copy.orderReviewWaiting);
      await expect(review.getByTestId('order-review-partial')).toHaveCount(0);
      await review.getByTestId('order-submit').click();
      await expect(panel.getByTestId('order-result')).toHaveAttribute('data-status', 'open');
      expect(sent.bodies.at(-1)).toMatchObject({
        outcome: 'NO',
        side: 'sell',
        timeInForce: 'gtc',
        limitPriceCoin: 90,
      });

      // --- YES 지정가 매수 1 at 50: below the ask of 60, so it rests.
      await panel.getByTestId('order-new').click();
      panel = await openPanel(page, 'YES');
      await fillOrder(panel, { kind: 'gtc', qty: 1, limit: 50 });
      review = await openReview(panel);
      await expect(review.getByTestId('order-review-immediate')).toContainText('0계약');
      await expect(review.getByTestId('order-review-resting')).toContainText('1계약');
      await expect(review.getByTestId('order-review-pay-full')).toContainText('50 Coin');
      await expect(review.getByTestId('order-review-immediate-notice')).toHaveCount(0);
      await review.getByTestId('order-submit').click();
      await expect(panel.getByTestId('order-result')).toHaveAttribute('data-status', 'open');
      expect(sent.bodies.at(-1)).toMatchObject({ timeInForce: 'gtc', limitPriceCoin: 50 });

      // --- YES 지정가 매수 2 at 62: crosses the ask of 60 — one now, one rests (D8).
      await panel.getByTestId('order-new').click();
      panel = await openPanel(page, 'YES');
      await fillOrder(panel, { kind: 'gtc', qty: 2, limit: 62 });
      await expect(panel.getByTestId('order-immediate-notice')).toBeVisible();
      review = await openReview(panel);
      await expect(review.getByTestId('order-review-immediate-notice')).toContainText('1계약');
      await expect(review.getByTestId('order-review-immediate')).toContainText('1계약');
      await expect(review.getByTestId('order-review-resting')).toContainText('1계약');
      await expect(review.getByTestId('order-review-partial')).toContainText(
        `남은 1계약은 한도가격에 대기할 수 있습니다. ${copy.orderReviewSelfTradeRisk}`,
      );
      await expect(review.getByTestId('order-review-protection')).toHaveText(
        copy.orderReviewLimitBuy.replace('{price}', '62.00 Coin'),
      );
      await expect(review.getByTestId('order-review-payout-note')).toHaveText(
        copy.orderReviewPayoutGtc,
      );
      // 60 now and 62 for the rest; the whole pays 200, so 순이익 is 200 − 122.
      await expect(review.getByTestId('order-review-pay-full')).toContainText('122 Coin');
      await expect(review.getByTestId('order-review-net')).toContainText('78 Coin');
      await review.getByTestId('order-submit').click();
      await expect(panel.getByTestId('order-result')).toHaveAttribute(
        'data-status',
        'partially_filled',
      );

      // --- YES 지정가 매도 1 at 90: rests, and the holding it locks is shown apart (D11).
      await panel.getByTestId('order-new').click();
      panel = await openPanel(page, 'YES');
      await fillOrder(panel, { side: 'sell', kind: 'gtc', qty: 1, limit: 90 });
      review = await openReview(panel);
      await expect(review.getByTestId('order-review-min-receive')).toContainText('90 Coin');
      await review.getByTestId('order-submit').click();
      await expect(panel.getByTestId('order-result')).toHaveAttribute('data-status', 'open');
      await panel.getByTestId('order-new').click();
      panel = await openPanel(page, 'YES');
      await expect(panel.getByTestId('order-holding-yes')).toContainText('YES 보유 수량 1계약');
      await expect(panel.getByTestId('order-holding-yes-sell')).toBeDisabled();
      await panel.getByTestId('order-side-sell').click();
      await expect(panel.getByTestId('order-sellable')).toHaveText(
        '매도 가능 0계약(대기 매도 잠금 1계약)',
      );
      await expect(panel.getByTestId('order-qty')).toBeDisabled();

      // --- NO 지정가 매수 1 at 30, under 확인 while C moves the book (D7).
      panel = await openPanel(page, 'NO');
      await fillOrder(panel, { kind: 'gtc', qty: 1, limit: 30 });
      await expect(panel.getByTestId('order-quote')).toBeVisible();
      review = await openReview(panel);
      // The baseline is in — a book read that answered after the frozen quote — before C moves.
      await expect(review).toHaveAttribute('data-baseline', 'true');
      const frozenLimit = await review.getByTestId('order-review-limit').textContent();
      // C's YES bid of 20 is a NO ask of 80, beside M's own NO ask of 90: the side M's NO buy
      // meets has moved.
      await placeOrder(c, market.id, crypto.randomUUID(), {
        outcome: 'YES',
        side: 'buy',
        timeInForce: 'gtc',
        limitPriceCoin: 20,
        qty: 1,
      });
      await expect(review.getByTestId('order-review-book-changed')).toContainText(
        copy.orderBookChanged,
        { timeout: 15_000 },
      );
      // The line and 다시 견적 ride in the sticky bar above the buttons: never under it.
      const bar = review.getByTestId('order-review-actions');
      await expect(bar.getByTestId('order-review-book-changed')).toBeVisible();
      await expect(bar.getByTestId('order-review-requote')).toBeVisible();
      // The numbers stay frozen, and 주문 제출 is not blocked.
      await expect(review.getByTestId('order-review-limit')).toHaveText(frozenLimit ?? '');
      await expect(review.getByTestId('order-submit')).toBeEnabled();
      // 다시 견적 makes a new confirmation (its new request id is pinned in the provider's static
      // test): said in the bar's line, and the focus goes back to 확인's title.
      await review.getByTestId('order-review-requote').click();
      await expect(bar.getByTestId('order-review-requoted')).toHaveText(copy.orderRequoted);
      await expect(review.getByRole('heading', { name: copy.orderReviewTitle })).toBeFocused();
      await expect(review.getByTestId('order-submit')).toBeEnabled();
      await review.getByTestId('order-submit').click();
      await expect(panel.getByTestId('order-result')).toHaveAttribute('data-status', 'open');
      expect(sent.bodies.at(-1)).toMatchObject({
        outcome: 'NO',
        timeInForce: 'gtc',
        limitPriceCoin: 30,
      });
      expect(new Set(sent.keys).size).toBe(sent.keys.length);
      await expectNoExcludedText(page);

      // --- MY (#189 기준 1): the NO and the YES held, each locked by its resting sell; the five
      // resting orders — the 62 one with its one left — on 대기 주문; the filled NO buy in the
      // history; every fill.
      await expectOrdersOnMy(page, market.id);
      await expectNoExcludedText(page);
    } finally {
      await cContext.close();
    }
  });

  test('호가 없음 방향의 즉시 거래는 막고 지정가를 안내하며, 보유 없는 매도는 꺼지고, 관리자에게는 견적까지 보이고 주문 확인만 끈다(D2·D9·D11·D13) @ac189-4', async ({
    admin,
    browser,
    page,
  }) => {
    const market = await createOpenMarket(admin);
    const cContext = await browser.newContext();
    const adminContext = await browser.newContext();
    try {
      const cPage = await cContext.newPage();
      await signUp(cPage, freshEmail());
      await signUp(page, freshEmail());
      // Only YES has asks: C's NO bid of 40 is a YES ask of 60; NO has none.
      await placeOrder(cPage.request, market.id, crypto.randomUUID(), {
        outcome: 'NO',
        side: 'buy',
        timeInForce: 'gtc',
        limitPriceCoin: 40,
        qty: 1,
      });
      const sent = watchOrders(page, market.id);
      await page.goto(`/markets/${market.slug}`);

      // D2: the best ask, or 호가 없음 — on the bar below md, on the contract buttons from md.
      if ((page.viewportSize()?.width ?? 0) < 768) {
        await expect(page.getByTestId('order-entry-yes-price')).toHaveText('60.00 Coin');
        await expect(page.getByTestId('order-entry-no-price')).toHaveText(copy.marketBookEmpty);
      }
      const panel = await openPanel(page, 'NO');
      await expect(panel.getByTestId('order-contract-yes')).toContainText('60.00 Coin');
      await expect(panel.getByTestId('order-contract-no')).toContainText(copy.marketBookEmpty);

      // D9: an immediate NO buy meets nothing — blocked, with the way to a limit order.
      await fillOrder(panel, { qty: 1 });
      await expect(panel.getByTestId('order-block')).toHaveAttribute('data-reason', 'no_quote');
      await expect(panel.getByTestId('order-block')).toContainText(copy.orderBlockNoQuote);
      await expect(panel.getByTestId('order-confirm-open')).toBeDisabled();
      // 호가 없음 is not a market that stopped: no input-closed line, the input stays on.
      await expect(panel.getByTestId('order-input-closed')).toHaveCount(0);
      await expect(panel.getByTestId('order-qty')).toBeEnabled();
      // A budget the same way.
      await panel.getByTestId('order-size-budget').click();
      await panel.getByTestId('order-budget').fill('100');
      await expect(panel.getByTestId('order-block')).toHaveAttribute('data-reason', 'no_quote');
      await panel.getByTestId('order-switch-gtc').click();
      await expect(panel.getByTestId('order-kind-gtc')).toHaveAttribute('aria-pressed', 'true');
      await expect(panel.getByTestId('order-block')).toHaveCount(0);

      // D11: nothing held, nothing to sell.
      await panel.getByTestId('order-side-sell').click();
      await expect(panel.getByTestId('order-sellable')).toHaveText(
        '매도 가능 0계약(대기 매도 잠금 0계약)',
      );
      await expect(panel.getByTestId('order-qty')).toBeDisabled();
      await expect(panel.getByTestId('order-confirm-open')).toBeDisabled();
      expect(sent.bodies).toHaveLength(0);

      // D13 (owner answer 66-Q3): an admin reads the book and a quote; 주문 확인 and the sell entry
      // are off, and one line says why.
      const adminPage = await adminContext.newPage();
      await signIn(adminPage, adminAccount.email, adminAccount.password);
      await adminPage.goto(`/markets/${market.slug}`);
      const adminPanel = await openPanel(adminPage, 'YES');
      await expect(adminPanel.getByTestId('order-account-blocked')).toContainText(copy.orderAdmin);
      await expect(adminPanel.getByTestId('order-side-sell')).toBeDisabled();
      // The sell entry points at that line too (결정 2-23).
      await expect(adminPanel.getByTestId('order-side-sell')).toHaveAttribute(
        'aria-describedby',
        /order-account-blocked/,
      );
      await adminPanel.getByTestId('order-qty').fill('1');
      await expect(adminPanel.getByTestId('order-quote')).toBeVisible();
      await expect(adminPanel.getByTestId('order-confirm-open')).toBeDisabled();
      await expect(adminPanel.getByTestId('order-confirm-open')).toHaveAttribute(
        'aria-describedby',
        /order-account-blocked/,
      );
    } finally {
      await cContext.close();
      await adminContext.close();
    }
  });

  test('비로그인 입력은 견적까지 되고, 로그인한 뒤 같은 탭에서만 되살아나며 저절로 제출하지 않는다(D3·D4·66-Q4)', async ({
    admin,
    browser,
    page,
  }) => {
    const market = await createOpenMarket(admin);
    const memberContext = await browser.newContext();
    try {
      // An account to sign in with, made elsewhere.
      const email = freshEmail();
      await signUp(await memberContext.newPage(), email);
      const sent = watchOrders(page, market.id);
      await page.goto(`/markets/${market.slug}`);

      let panel = await openPanel(page, 'YES');
      await fillOrder(panel, { kind: 'gtc', qty: 3, limit: 40 });
      await expect(panel.getByTestId('order-quote')).toBeVisible();
      await panel.getByTestId('order-confirm-open').click();
      await expect(panel.getByTestId('order-sign-in')).toContainText(copy.orderSignIn);
      const back = `/markets/${market.slug}`;
      await expect(panel.getByTestId('order-sign-in-login')).toHaveAttribute(
        'href',
        `/login?next=${encodeURIComponent(back)}`,
      );

      // Another tab of the same browser signs in by that link and comes back to the market: its
      // sessionStorage is its own, so nothing is given back there — while the first tab's draft
      // is still kept.
      const other = await page.context().newPage();
      await other.goto(`/login?next=${encodeURIComponent(back)}`);
      await other.getByLabel(copy.email).fill(email);
      await other.getByLabel(copy.password, { exact: true }).fill(E2E_PASSWORD);
      await other.getByRole('button', { name: copy.loginWithEmail }).click();
      await expect(other).toHaveURL(back);
      // No contract pressed: a press is an edit, which would take a restored notice away.
      const otherPanel = await openPanel(other);
      await expect(otherPanel.getByTestId('order-restored')).toHaveCount(0);
      await expect(otherPanel.getByTestId('order-qty')).toHaveValue('');
      const draftsIn = (tab: Page) =>
        tab.evaluate(() =>
          Object.keys(window.sessionStorage).filter((key) => key.startsWith('buddha.orderDraft:')),
        );
      expect(await draftsIn(other)).toEqual([]);
      expect(await draftsIn(page)).toHaveLength(1);
      await other.close();

      // The first tab opens the market again, signed in by the same cookie: the input is given
      // back, and nothing is sent.
      await page.goto(back);
      panel =
        (page.viewportSize()?.width ?? 0) >= 768
          ? page.getByTestId('order-area')
          : page.getByTestId('order-sheet');
      // Below md the sheet opens by itself on the restored contract.
      await expect(panel.getByTestId('order-restored')).toHaveText(copy.orderRestored);
      await expect(panel.getByTestId('order-kind-gtc')).toHaveAttribute('aria-pressed', 'true');
      await expect(panel.getByTestId('order-qty')).toHaveValue('3');
      await expect(panel.getByTestId('order-limit')).toHaveValue('40');
      await expect(panel.getByTestId('order-review')).toHaveCount(0);
      expect(await draftsIn(page)).toEqual([]);

      // And a reload of it gives nothing back twice.
      await page.reload();
      panel = await openPanel(page);
      await expect(panel.getByTestId('order-restored')).toHaveCount(0);
      expect(sent.bodies).toHaveLength(0);
    } finally {
      await memberContext.close();
    }
  });

  test('닫힌 접수와 폭 없음은 문장으로, 답을 잃은 주문은 같은 요청 ID로 다시 읽고 다시 보내 한 건만 남기며, 응답 전에는 체결 소식이 와도 접수 중이다 @ac189-3', async ({
    admin,
    browser,
    page,
  }) => {
    const market = await createOpenMarket(admin);
    const cContext = await browser.newContext();
    try {
      const cPage = await cContext.newPage();
      await signUp(cPage, freshEmail());
      await signUp(page, freshEmail());
      // Supply for immediate YES buys: a NO bid of 40 is five YES asks of 60.
      await placeOrder(cPage.request, market.id, crypto.randomUUID(), {
        outcome: 'NO',
        side: 'buy',
        timeInForce: 'gtc',
        limitPriceCoin: 40,
        qty: 5,
      });
      const sent = watchOrders(page, market.id);
      await page.goto(`/markets/${market.slug}`);
      const intake = `**${ORDERS_PATH(market.id)}`;

      // --- (a) D12: closed intake, no details — its sentence, the input kept.
      await page.route(intake, (route) =>
        route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'ORDER_INTAKE_CLOSED', message: 'closed' } }),
        }),
      );
      let panel = await openPanel(page, 'YES');
      await fillOrder(panel, { qty: 1 });
      let review = await openReview(panel);
      await review.getByTestId('order-submit').click();
      await expect(panel.getByTestId('order-error')).toHaveAttribute(
        'data-code',
        'ORDER_INTAKE_CLOSED',
      );
      await expect(panel.getByTestId('order-error')).toContainText(copy.orderIntakeClosed);
      await panel.getByTestId('order-new').click();
      await expect(panel.getByTestId('order-qty')).toHaveValue('1');
      await page.unroute(intake);

      // --- (b) A market with no 가격 보호 폭: its immediate quote refused — that only is off.
      const quotePath = `**/api/v1/markets/${market.id}/quote`;
      await page.route(quotePath, async (route) => {
        const body = route.request().postDataJSON() as { timeInForce?: string };
        if (body.timeInForce !== 'ioc') return route.continue();
        return route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            error: {
              code: 'ORDER_INTAKE_CLOSED',
              message: 'no width',
              details: [{ path: ['priceProtection'], message: 'undecided' }],
            },
          }),
        });
      });
      await panel.getByTestId('order-qty').fill('2');
      await expect(panel.getByTestId('order-block')).toHaveAttribute('data-reason', 'no_width');
      await panel.getByTestId('order-switch-gtc').click();
      await panel.getByTestId('order-limit').fill('40');
      await expect(panel.getByTestId('order-block')).toHaveCount(0);
      await expect(panel.getByTestId('order-confirm-open')).toBeEnabled();
      await page.unroute(quotePath);

      // --- (c) The answer lost after the server took it: read back by the same id, one order.
      await page.route(intake, async (route) => {
        await route.fetch();
        await route.abort('connectionreset');
      });
      await panel.getByTestId('order-kind-ioc').click();
      await panel.getByTestId('order-qty').fill('1');
      review = await openReview(panel);
      const readBack = page.waitForRequest((request) =>
        request.url().includes('/api/v1/me/orders/request/'),
      );
      await review.getByTestId('order-submit').click();
      // '다시 확인하는 중' may last no longer than the first read: the result is what counts.
      await expect(panel.getByTestId('order-result')).toHaveAttribute('data-status', 'filled');
      await page.unroute(intake);
      // Read back by the id it was sent with, and never sent again: one POST each for (a) and (c).
      expect((await readBack).url()).toContain(`/api/v1/me/orders/request/${sent.keys.at(-1)}`);
      expect(sent.bodies).toHaveLength(2);
      expect(new Set(sent.keys).size).toBe(2);
      expect((await ordersOn(page, market.id)).length).toBe(1);

      // --- (d) Lost again, and the page reloaded while the read-back waits: it reads, never sends.
      await panel.getByTestId('order-new').click();
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const lookups: string[] = [];
      await page.route('**/api/v1/me/orders/request/*', async (route: Route) => {
        lookups.push(route.request().url());
        await gate;
        await route.continue().catch(() => undefined);
      });
      await page.route(intake, async (route) => {
        await route.fetch();
        await route.abort('connectionreset');
      });
      panel = await openPanel(page, 'YES');
      await fillOrder(panel, { qty: 1 });
      review = await openReview(panel);
      await review.getByTestId('order-submit').click();
      await expect(panel.getByTestId('order-recovering')).toBeVisible();
      await page.unroute(intake);
      const postsBefore = sent.bodies.length;
      const lookedUp = page.waitForRequest((request) =>
        request.url().includes('/api/v1/me/orders/request/'),
      );
      await page.reload();
      await lookedUp;
      release();
      // Below md the sheet is closed after the reload, so the result ends where no panel shows it:
      // its toast, kept until it is closed (결정 2-7). Waited for before the sheet opens — a
      // result that landed after it would raise none.
      const narrow = (page.viewportSize()?.width ?? 0) < 768;
      // The result card is a status too: the toast is the one in the notifications region.
      const toast = page
        .getByRole('region', { name: /Notifications/ })
        .getByRole('status')
        .filter({ hasText: copy.orderResultTitle });
      if (narrow) await expect(toast).toBeVisible();
      // No contract pressed: the panel holds the result, which has no contract buttons.
      panel = await openPanel(page);
      await expect(panel.getByTestId('order-result')).toHaveAttribute('data-status', 'filled');
      expect(sent.bodies.length).toBe(postsBefore);
      // The toast stands above the open sheet, never on what the sheet asks for (결정 2-24): the
      // next order below is typed and sent under it.
      if (narrow) {
        await expect
          .poll(async () => {
            const [toastBox, sheetBox] = await Promise.all([
              toast.boundingBox(),
              panel.boundingBox(),
            ]);
            if (toastBox === null || sheetBox === null) return null;
            return toastBox.y >= 0 && toastBox.y + toastBox.height <= sheetBox.y;
          })
          .toBe(true);
      }
      expect(lookups.length).toBeGreaterThanOrEqual(1);
      await page.unroute('**/api/v1/me/orders/request/*');
      expect((await ordersOn(page, market.id)).length).toBe(2);

      // --- (e) Never reached the server: three NOT_FOUNDs, the card with what was sent, then the
      // original arrives late and 같은 요청 다시 보내기 answers it — one order, replayed.
      await panel.getByTestId('order-new').click();
      let held: { key: string; body: unknown } | null = null;
      await page.route(intake, async (route) => {
        held = {
          key: route.request().headers()['idempotency-key'] ?? '',
          body: route.request().postDataJSON(),
        };
        await route.abort('connectionreset');
      });
      panel = await openPanel(page, 'YES');
      await fillOrder(panel, { qty: 1 });
      review = await openReview(panel);
      await review.getByTestId('order-submit').click();
      const unsent = panel.getByTestId('order-unsent');
      await expect(unsent).toBeVisible({ timeout: 20_000 });
      await expect(panel.getByTestId('order-unsent-size')).toContainText('1계약');
      await expect(panel.getByTestId('order-unsent-limit')).toContainText('Coin');
      await expect(panel.getByTestId('order-discard-warning')).toHaveText(copy.orderDiscardWarning);
      await page.unroute(intake);
      const original = held as { key: string; body: unknown } | null;
      if (original === null) throw new Error('the order was never sent');
      await page.request.post(ORDERS_PATH(market.id), {
        headers: { 'Idempotency-Key': original.key },
        data: original.body,
      });
      const replayed = page.waitForResponse(
        (response) =>
          response.url().endsWith(ORDERS_PATH(market.id)) && response.request().method() === 'POST',
      );
      await panel.getByTestId('order-resend').click();
      const answer = (await (await replayed).json()) as { data: { replayed: boolean } };
      expect(answer.data.replayed).toBe(true);
      await expect(panel.getByTestId('order-result')).toHaveAttribute('data-status', 'filled');
      expect((await ordersOn(page, market.id)).length).toBe(3);
      expect(sent.keys.at(-1)).toBe(original.key);

      // --- (f) 접수 중 until the answer: the server took the order and its fill reaches the page
      // (`market:trade`) before the answer does; the card then shows the server's row.
      await panel.getByTestId('order-new').click();
      const fillRows = page.getByTestId('market-fills').locator('[data-testid^="market-fill-"]');
      const fillsBefore = await dataOf<unknown[]>(
        await page.request.get(`/api/v1/markets/${market.id}/fills`),
      );
      let tookIt: (response: APIResponse) => void = () => undefined;
      const serverTook = new Promise<APIResponse>((resolve) => {
        tookIt = resolve;
      });
      let letAnswer: () => void = () => undefined;
      const answerHeld = new Promise<void>((resolve) => {
        letAnswer = resolve;
      });
      await page.route(intake, async (route) => {
        const response = await route.fetch();
        tookIt(response);
        await answerHeld;
        await route.fulfill({ response });
      });
      panel = await openPanel(page, 'YES');
      await fillOrder(panel, { qty: 1 });
      review = await openReview(panel);
      await review.getByTestId('order-submit').click();
      await serverTook;
      await expect(fillRows).toHaveCount(fillsBefore.length + 1, { timeout: 15_000 });
      await expect(panel.getByTestId('order-submitting')).toBeVisible();
      await expect(panel.getByTestId('order-submit')).toHaveAttribute('aria-busy', 'true');
      await expect(panel.getByTestId('order-result')).toHaveCount(0);
      letAnswer();
      await expect(panel.getByTestId('order-result')).toHaveAttribute('data-status', 'filled');
      await expect(panel.getByTestId('order-result-filled-qty')).toContainText('1계약');
      await page.unroute(intake);
      expect((await ordersOn(page, market.id)).length).toBe(4);
    } finally {
      await cContext.close();
    }
  });

  test('연결이 끊긴 사이에 답을 잃은 주문은 연결이 돌아온 뒤 같은 요청 ID로 다시 읽어 서버의 결과 하나로 보이고, 끊긴 동안의 체결은 소켓이 다시 붙으면 리프레시 없이 보인다 @ac189-3', async ({
    admin,
    browser,
    page,
  }) => {
    const market = await createOpenMarket(admin);
    // Another member, for the fill made while M is cut off: the helper's taker (helpers.ts).
    const [, taker] = await helperTraders(admin);
    const cContext = await browser.newContext();
    try {
      const cPage = await cContext.newPage();
      await signUp(cPage, freshEmail());
      await signUp(page, freshEmail());
      // C: a NO bid of 40 (a YES ask of 60) that M's order meets, and one of 30 (a YES ask of 70)
      // that the taker's meets while M is cut off.
      for (const limitPriceCoin of [40, 30]) {
        await placeOrder(cPage.request, market.id, crypto.randomUUID(), {
          outcome: 'NO',
          side: 'buy',
          timeInForce: 'gtc',
          limitPriceCoin,
          qty: 1,
        });
      }
      const realtime = await cuttableRealtime(page, market.id);
      const sent = watchOrders(page, market.id);
      await page.goto(`/markets/${market.slug}`);
      await expect.poll(realtime.joins).toBeGreaterThan(0);
      await markDocument(page);
      const price = page.getByTestId('market-probability-value');
      const fillRows = page.getByTestId('market-fills').locator('[data-testid^="market-fill-"]');

      // --- The intake takes M's order, and the connection is lost before its answer: the
      // context goes offline and the realtime socket is cut, as a dropped network does.
      const intake = `**${ORDERS_PATH(market.id)}`;
      await page.route(intake, async (route) => {
        await route.fetch();
        await page.context().setOffline(true);
        await realtime.cut();
        await route.abort('internetdisconnected');
      });
      const panel = await openPanel(page, 'YES');
      await fillOrder(panel, { qty: 1 });
      const review = await openReview(panel);
      await review.getByTestId('order-submit').click();
      // Offline the read-backs by its id fail too: no result is made up, and once the three reads
      // have failed the panel waits for 다시 확인 (결정 2-6).
      await expect(panel.getByTestId('order-recheck')).toBeVisible({ timeout: 20_000 });
      await expect(panel.getByTestId('order-result')).toHaveCount(0);
      await page.unroute(intake);

      // --- While M is cut off, the taker's fill: YES 70 against C's NO bid of 30.
      const missed = await placeOrder(taker, market.id, crypto.randomUUID(), {
        outcome: 'YES',
        side: 'buy',
        timeInForce: 'ioc',
        limitPriceCoin: 99,
        qty: 1,
      });
      expect(missed.order.status).toBe('filled');

      // --- The connection back: the socket joins the market's room again and reads what it
      // missed — the price and the recent fills move with no reload — and 다시 확인 reads the
      // order by the id it was sent with. One order, the server's, never sent again.
      const joinsBefore = realtime.joins();
      realtime.restore();
      await page.context().setOffline(false);
      await expect.poll(realtime.joins, { timeout: 20_000 }).toBeGreaterThan(joinsBefore);
      await expect(price.getByText(`${copy.yes} 70 Coin`, { exact: true })).toHaveCount(1);
      await expect(fillRows).toHaveCount(2);
      const readBack = page.waitForRequest((request) =>
        request.url().includes(`/api/v1/me/orders/request/${sent.keys[0] ?? ''}`),
      );
      await panel.getByTestId('order-recheck').click();
      await readBack;
      await expect(panel.getByTestId('order-result')).toHaveAttribute('data-status', 'filled');
      await expect(panel.getByTestId('order-result-filled-qty')).toContainText('1계약');
      expect(sent.bodies).toHaveLength(1);
      expect((await ordersOn(page, market.id)).length).toBe(1);
      expect(await documentSurvived(page)).toBe(true);
    } finally {
      await page.context().setOffline(false);
      await cContext.close();
    }
  });

  test('마감 경합의 결과는 서버 행대로 보이고, 거래 중인데 호가가 마감을 말하면 입력이 꺼진다(ADR-0140 결정 2-16)', async ({
    admin,
    page,
  }) => {
    const market = await createOpenMarket(admin);
    await signUp(page, freshEmail());
    const base: Order = {
      id: crypto.randomUUID(),
      requestId: crypto.randomUUID(),
      marketId: market.id,
      marketSlug: market.slug,
      marketTitle: market.title,
      outcome: 'YES',
      side: 'buy',
      timeInForce: 'gtc',
      limitPriceCoin: 40,
      protectedLimitPriceCoin: 40,
      qty: 2,
      budgetCoin: null,
      filledQty: 0,
      filledAmountCoin: '0',
      cancelledQty: 0,
      unspentCoin: null,
      status: 'rejected',
      rejectReason: 'closed',
      cancelReason: null,
      createdAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      awaitingRecovery: false,
    };
    const answers: Order[] = [
      base,
      // A limit order the close met after one fill: the rest expires (ADR-0115), its quantity
      // in `cancelledQty`, with no cancel reason.
      {
        ...base,
        filledQty: 1,
        filledAmountCoin: '40',
        cancelledQty: 1,
        status: 'expired',
        rejectReason: null,
        cancelReason: null,
      },
    ];
    const intake = `**${ORDERS_PATH(market.id)}`;
    await page.route(intake, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data: { order: answers.shift(), replayed: false } }),
      }),
    );
    await page.goto(`/markets/${market.slug}`);

    // A 마감 row: what the server decided at the fill instant.
    let panel = await openPanel(page, 'YES');
    await fillOrder(panel, { kind: 'gtc', qty: 2, limit: 40 });
    let review = await openReview(panel);
    await review.getByTestId('order-submit').click();
    await expect(panel.getByTestId('order-result')).toHaveAttribute('data-status', 'rejected');
    await expect(panel.getByTestId('order-result-reason')).toHaveText(copy.orderRejectClosed);
    // A fill before the close and the rest expired at it.
    await panel.getByTestId('order-new').click();
    panel = await openPanel(page, 'YES');
    review = await openReview(panel);
    await review.getByTestId('order-submit').click();
    await expect(panel.getByTestId('order-result')).toHaveAttribute('data-status', 'expired');
    await expect(panel.getByTestId('order-result-filled-qty')).toContainText('1계약');
    await expect(panel.getByTestId('order-result-cancelled')).toContainText('1계약');
    await page.unroute(intake);

    // Open, but the book says 마감 (the window before the worker's close): the input goes off.
    await page.route(`**/api/v1/markets/${market.id}/book`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: {
            marketId: market.id,
            marketRejectReason: 'closed',
            contracts: [
              { outcome: 'YES', asks: [], bids: [], bestAskCoin: null, bestBidCoin: null },
              { outcome: 'NO', asks: [], bids: [], bestAskCoin: null, bestBidCoin: null },
            ],
          },
        }),
      }),
    );
    await page.reload();
    // No contract pressed: its buttons are off with the rest of the input.
    panel = await openPanel(page);
    await expect(panel.getByTestId('order-input-closed')).toHaveText(copy.marketBookReasonClosed);
    // The contract buttons name the reason where the price stands, not '호가 없음' (결정 2-23).
    await expect(panel.getByTestId('order-contract-yes')).toContainText(
      copy.orderClosedShortClosed,
    );
    await expect(panel.getByTestId('order-contract-yes')).not.toContainText(copy.marketBookEmpty);
    await expect(panel.getByTestId('order-qty')).toBeDisabled();
    await expect(panel.getByTestId('order-confirm-open')).toBeDisabled();
    // The button it turns off points at that line.
    const closedId = await panel.getByTestId('order-input-closed').getAttribute('id');
    expect(closedId).toBeTruthy();
    await expect(panel.getByTestId('order-confirm-open')).toHaveAttribute(
      'aria-describedby',
      closedId ?? '',
    );
  });
});
