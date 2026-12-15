import type { Page } from '@playwright/test';
import {
  createOpenMarket,
  expect,
  freshEmail,
  helperTraders,
  placeOrder,
  signUp,
  subscribed,
  test,
} from './helpers';

function countOrders(page: Page, id: string) {
  let submitted = 0;
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      new URL(request.url()).pathname === `/api/v1/markets/${id}/orders`
    )
      submitted++;
  });
  return () => submitted;
}

async function checkPanel(page: Page, side: 'yes' | 'no', price: string) {
  const small = (page.viewportSize()?.width ?? 0) < 768;
  const panel = page.getByTestId(small ? 'order-sheet' : 'order-area');
  await expect(panel).toBeVisible();
  for (const control of ['order-contract-' + side, 'order-side-buy', 'order-kind-gtc']) {
    await expect(panel.getByTestId(control)).toHaveAttribute('aria-pressed', 'true');
  }
  await expect(panel.getByTestId('order-limit')).toHaveValue(price);
  await expect(page.getByTestId('market-order-book-select-' + side)).toHaveAttribute(
    'aria-pressed',
    'true',
  );
}

test('호가가 없는 카드에서 빈 YES 지정가로 이동하고 제출하지 않는다 (#453)', async ({
  admin,
  page,
}) => {
  const market = await createOpenMarket(admin);
  await signUp(page, freshEmail());
  const submitted = countOrders(page, market.id);
  await page.goto(`/search?q=${market.tag}`);
  const card = page.getByTestId(`market-card-${market.id}`);
  const yes = card.getByTestId('market-card-buy-yes');
  await expect(yes).toHaveText('YES 호가 없음');
  await expect(card.getByTestId('market-card-buy-no')).toHaveText('NO 호가 없음');
  await yes.click();
  await checkPanel(page, 'yes', '');
  expect(submitted()).toBe(0);
});

test('시장 카드에서 실제 최우선 가격과 최근 체결을 읽고 NO 매수로 이동한다 (#453)', async ({
  admin,
  page,
}) => {
  const market = await createOpenMarket(admin);
  const [maker, taker] = await helperTraders(admin);
  await signUp(page, freshEmail());
  const submitted = countOrders(page, market.id);
  const joined = subscribed(page, market.id);
  await page.goto(`/search?q=${market.tag}`);
  const card = page.getByTestId(`market-card-${market.id}`);
  const yes = card.getByTestId('market-card-buy-yes');
  const no = card.getByTestId('market-card-buy-no');
  await expect(no).toHaveText('NO 호가 없음');
  await joined;
  await placeOrder(maker, market.id, crypto.randomUUID(), {
    outcome: 'NO',
    side: 'buy',
    timeInForce: 'gtc',
    limitPriceCoin: 37,
    qty: 2,
  });
  await expect(yes).toHaveText('YES 매수 63 Coin');
  await placeOrder(taker, market.id, crypto.randomUUID(), {
    outcome: 'YES',
    side: 'buy',
    timeInForce: 'ioc',
    limitPriceCoin: 63,
    qty: 1,
  });
  await expect(card.getByTestId('market-card-last-fill')).toBeVisible();
  await placeOrder(taker, market.id, crypto.randomUUID(), {
    outcome: 'YES',
    side: 'buy',
    timeInForce: 'gtc',
    limitPriceCoin: 61,
    qty: 1,
  });
  await expect(no).toHaveText('NO 매수 39 Coin');
  await expect(yes).toHaveText('YES 매수 63 Coin');
  await page.reload();
  await expect(no).toHaveText('NO 매수 39 Coin');
  await expect(yes).toHaveText('YES 매수 63 Coin');
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
  await no.press('Enter');
  await checkPanel(page, 'no', '39');
  expect(submitted()).toBe(0);
});
