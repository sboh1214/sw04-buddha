import {
  type MyFill,
  type Order,
  type Position,
  type ReconciliationRun,
  type Sellable,
  formatCoin,
  parseCoinAmount,
} from '@buddha/shared';
import { copy } from '../src/copy';
import { expectOrdersOnMy, fillOrder, openPanel, openReview } from './acceptance';
import {
  accountIdOf,
  createOpenMarket,
  dataOf,
  expect,
  freshEmail,
  helperTraders,
  meOf,
  placeOrder,
  signUp,
  test,
} from './helpers';

// The general profile leaves the book to the members. Seed only the opposing
// orders through the API; both trades and the cancellation use the member UI.
test('지정가 매수 일부 체결 후 중도 매도하고 잔량을 취소하면 자산과 원장이 일치한다 @acM15-6', async ({
  admin,
  page,
}) => {
  const { id: marketId, slug } = await createOpenMarket(admin);
  const [seller, buyer] = await helperTraders(admin);
  await signUp(page, freshEmail());
  const member = page.request;
  const initial = await meOf(member);
  const start = parseCoinAmount(initial.balance.availableCoin);
  expect(initial.balance.lockedCoin).toBe('0');
  const orders = async () =>
    dataOf<Order[]>(await member.get(`/api/v1/me/orders?marketId=${marketId}`));

  // Both contracts execute at 60. Selling one at 70 realizes 10. Locked
  // Coin belongs to the unfilled buy alone and never enters the cost basis.
  const assets = async (qty: number, realized: bigint, locked: bigint) => {
    const basis = 60n * BigInt(qty);
    const available = start - basis + realized - locked;
    expect((await meOf(member)).balance).toMatchObject({
      availableCoin: String(available),
      lockedCoin: String(locked),
    });
    expect(await dataOf<Position[]>(await member.get('/api/v1/me/positions'))).toMatchObject([
      {
        marketId,
        marketStatus: 'open',
        outcome: 'YES',
        qty,
        costBasisCoin: String(basis),
        realizedPnlCoin: String(realized),
      },
    ]);
    const sellable = await dataOf<Sellable>(
      await member.get(`/api/v1/me/markets/${marketId}/sellable`),
    );
    expect(sellable.accountId).toBe(initial.id);
    expect(sellable.contracts).toMatchObject([
      { outcome: 'YES', qty, restingSellQty: 0, unlockedQty: qty },
      { outcome: 'NO', qty: 0, restingSellQty: 0, unlockedQty: 0 },
    ]);
    await page.goto('/my/positions');
    await expect(page.getByTestId('portfolio-available')).toHaveText(formatCoin(available));
    await expect(page.getByTestId('portfolio-locked')).toHaveText(formatCoin(locked));
    const position = page.getByTestId(`portfolio-position-${marketId}-YES`);
    await expect(position.getByTestId('position-qty')).toHaveText(`${qty}계약`);
    await expect(position.getByTestId('position-cost')).toHaveText(formatCoin(basis));
    await expect(position.getByTestId('position-realized')).toHaveText(formatCoin(realized));
    await expect(position.getByTestId('position-locked')).toHaveText('0계약');
  };

  // The NO buy at 40 supplies exactly two YES at 60.
  const ask = await placeOrder(seller, marketId, crypto.randomUUID(), {
    side: 'buy',
    outcome: 'NO',
    timeInForce: 'gtc',
    limitPriceCoin: 40,
    qty: 2,
  });
  expect(ask.order.status).toBe('open');
  await page.goto(`/markets/${slug}`);
  const panel = await openPanel(page, 'YES');
  await fillOrder(panel, { kind: 'gtc', limit: 62, qty: 3 });
  const purchase = await openReview(panel);
  await expect(purchase.getByTestId('order-review-immediate')).toContainText('2계약');
  await expect(purchase.getByTestId('order-review-resting')).toContainText('1계약');
  await expect(purchase.getByTestId('order-review-pay-full')).toContainText('182 Coin');
  await purchase.getByTestId('order-submit').click();
  const result = panel.getByTestId('order-result');
  await expect(result).toHaveAttribute('data-status', 'partially_filled');
  await expect(result.getByTestId('order-result-filled-amount')).toContainText('120 Coin');
  await expect(result.getByTestId('order-result-locked')).toContainText('62 Coin');
  const [buy] = await orders();
  expect(buy).toMatchObject({
    status: 'partially_filled',
    outcome: 'YES',
    side: 'buy',
    qty: 3,
    limitPriceCoin: 62,
    filledQty: 2,
    filledAmountCoin: '120',
    cancelledQty: 0,
  });
  await assets(2, 0n, 62n);

  // Beat the member's own remaining bid, so the sale fills against another person.
  const bid = await placeOrder(buyer, marketId, crypto.randomUUID(), {
    side: 'buy',
    outcome: 'YES',
    timeInForce: 'gtc',
    limitPriceCoin: 70,
    qty: 1,
  });
  expect(bid.order.status).toBe('open');
  await page.goto(`/markets/${slug}`);
  const exit = await openPanel(page, 'YES');
  await exit.getByTestId('order-holding-yes-sell').click();
  await expect(exit.getByTestId('order-side-sell')).toHaveAttribute('aria-pressed', 'true');
  await exit.getByTestId('order-kind-ioc').click();
  await exit.getByTestId('order-qty').fill('1');
  const sale = await openReview(exit);
  await expect(sale.getByTestId('order-review-pay')).toContainText('70 Coin');
  await sale.getByTestId('order-submit').click();
  await expect(exit.getByTestId('order-result')).toHaveAttribute('data-status', 'filled');
  await assets(1, 10n, 62n);

  await page.goto('/my');
  // Among the pending orders: once cancelled, the order is in the history below them.
  const row = page.getByTestId('my-preview-orders').getByTestId(`portfolio-order-${buy!.id}`);
  await expect(row.getByTestId('order-row-status')).toHaveText(copy.orderStatusPartiallyFilled);
  await expect(row.getByTestId('order-row-filled')).toHaveText('2계약');
  await expect(row.getByTestId('order-row-remaining')).toHaveText('1계약');
  await row.getByTestId('order-row-cancel').click();
  await expect(page.getByTestId('order-cancel-remaining')).toHaveText('1계약');
  await page.getByTestId('order-cancel-confirm').click();
  await expect(row).toHaveCount(0);
  await expect(page.getByTestId('portfolio-locked')).toHaveText(formatCoin(0n));
  await expect(page.getByTestId('portfolio-available')).toHaveText(formatCoin(start - 50n));
  await assets(1, 10n, 0n);
  const final = await orders();
  expect(final).toMatchObject([
    { side: 'sell', outcome: 'YES', status: 'filled', filledQty: 1, filledAmountCoin: '70' },
    {
      id: buy!.id,
      status: 'cancelled',
      cancelReason: 'by_owner',
      filledQty: 2,
      filledAmountCoin: '120',
      cancelledQty: 1,
    },
  ]);
  const fills = await dataOf<MyFill[]>(await member.get(`/api/v1/me/fills?marketId=${marketId}`));
  expect(fills).toMatchObject([
    { orderId: final[0]!.id, side: 'sell', priceCoin: 70, qty: 1, realizedPnlCoin: '10' },
    { orderId: buy!.id, side: 'buy', priceCoin: 60, qty: 2, realizedPnlCoin: null },
  ]);
  await expectOrdersOnMy(page, marketId);

  for (const target of [
    { scope: 'account', userId: initial.id },
    { scope: 'market', marketId },
  ]) {
    const check = await dataOf<ReconciliationRun>(
      await admin.post('/api/v1/admin/reconciliation/run', {
        data: { expectedAccountId: await accountIdOf(admin), target },
      }),
    );
    expect(check).toMatchObject({
      result: { ...target, source: 'manual', passed: true, findings: [] },
      hold: null,
    });
  }
});
