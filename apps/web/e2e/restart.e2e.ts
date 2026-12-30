import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { APIRequestContext, Page, WebSocket } from '@playwright/test';
import type {
  AdminMarketMaker,
  Order,
  OrderBook,
  Position,
  ReconciliationRun,
  Sellable,
} from '@buddha/shared';
import {
  accountIdOf,
  coinText,
  createDraftMarket,
  dataOf,
  documentSurvived,
  expect,
  freshEmail,
  markDocument,
  meOf,
  openThroughReview,
  placeOrder,
  signUp,
} from './helpers';
import { type BotOrder, botSnapshot, test } from './restart-fixture';

async function memberState(context: APIRequestContext, marketId: string) {
  const [me, orders, positions, sellable] = await Promise.all([
    meOf(context),
    context.get(`/api/v1/me/orders?marketId=${marketId}`).then(dataOf<Order[]>),
    context.get('/api/v1/me/positions?status=open').then(dataOf<Position[]>),
    context.get(`/api/v1/me/markets/${marketId}/sellable`).then(dataOf<Sellable>),
  ]);
  expect(sellable.accountId).toBe(me.id);
  // The executable quote changes during the outage, the member's contracts do not.
  const holdings = sellable.contracts.map(({ outcome, qty, restingSellQty, unlockedQty }) => ({
    outcome,
    qty,
    restingSellQty,
    unlockedQty,
  }));
  return { userId: me.id, balance: me.balance, orders, positions, holdings };
}

async function expectMember(page: Page, before: Awaited<ReturnType<typeof memberState>>) {
  await expect(page.getByTestId('balance-chip')).toContainText(
    coinText(before.balance.availableCoin),
  );
  const yes = page.getByTestId('market-position-yes');
  await expect(yes.getByTestId('position-qty')).toHaveText('2계약');
  await expect(yes.getByTestId('position-locked')).toHaveText('1계약');
  for (const order of before.orders.filter((o) => o.status === 'open')) {
    await expect(page.getByTestId(`market-my-order-${order.id}`)).toBeVisible();
  }
}

// Observe the genuine room subscription and the matching private resnapshot.
// No socket proxy, network mock, synthetic offline event or page navigation.
function observeRecovery(page: Page, marketId: string) {
  const sockets = new Set<WebSocket>();
  const polling = new Set<string>();
  const subscribes = (packet: string) =>
    packet.startsWith('42/ws,["subscribe",') && packet.includes(marketId);
  const pollingId = (url: string) => {
    const { searchParams } = new URL(url);
    return searchParams.has('EIO') && searchParams.get('transport') === 'polling'
      ? searchParams.get('sid')
      : null;
  };
  // A fallback Engine.IO POST can batch the join with other packets. Only
  // count accepted joins. Killing the API breaks the outstanding long poll.
  page.on('response', (res) => {
    const sid = pollingId(res.url());
    if (!sid) return;
    if (!res.ok()) polling.delete(sid);
    else if (
      res.request().method() === 'POST' &&
      res.request().postData()?.split('\x1e').some(subscribes)
    )
      polling.add(sid);
  });
  page.on('requestfailed', (req) => {
    const sid = pollingId(req.url());
    if (sid) polling.delete(sid);
  });
  page.on('websocket', (socket) => {
    if (!socket.url().includes('EIO=')) return;
    const sid = new URL(socket.url()).searchParams.get('sid');
    socket.on('framesent', ({ payload }) => {
      const text = String(payload);
      // An upgrade (Engine.IO packet 5) retains the polling session's
      // subscription. A failed upgrade probe leaves the long poll intact.
      if (subscribes(text) || (text === '5' && sid && polling.delete(sid))) sockets.add(socket);
    });
  });
  const joined = () =>
    polling.size || [...sockets].some((socket) => !socket.isClosed()) ? true : undefined;
  return {
    joined,
    afterLoss() {
      expect(joined()).toBeUndefined();
      const needed = new Set([
        '/api/v1/me',
        '/api/v1/me/orders',
        '/api/v1/me/positions',
        `/api/v1/markets/${marketId}/book`,
      ]);
      page.on('response', (res) => {
        if (!res.ok() || res.request().method() !== 'GET') return;
        const url = new URL(res.url());
        if (
          url.pathname === '/api/v1/me/orders' &&
          (url.searchParams.get('marketId') !== marketId ||
            url.searchParams.get('state') !== 'live')
        )
          return;
        needed.delete(url.pathname);
      });
      return async () => {
        await expect.poll(joined, { timeout: 30_000 }).toBeDefined();
        await expect.poll(() => [...needed], { timeout: 30_000 }).toEqual([]);
        expect(await documentSurvived(page)).toBe(true);
      };
    },
  };
}

const live = (rows: BotOrder[]) =>
  rows.filter((o) => ['open', 'partially_filled'].includes(o.status));
/** What the rows offer at each price: a fill's top-up is an order of its own beside what it left. */
function levels(rows: BotOrder[]) {
  const offered = new Map<string, number>();
  for (const { outcome, side, price, remaining } of rows) {
    const level = `${outcome}:${side}:${String(price)}`;
    offered.set(level, (offered.get(level) ?? 0) + remaining);
  }
  return Object.fromEntries(offered);
}

test('API와 워커 재시작 후 주문·자산을 복구하고 만료된 봇 호가를 새 묶음 하나로 교체한다 @acM15-9', async ({
  stack,
  admin,
  page,
}) => {
  const market = await createDraftMarket(admin);
  const id = market.id;
  const expectedAccountId = await accountIdOf(admin);
  const book = () => admin.get(`/api/v1/markets/${id}/book`).then(dataOf<OrderBook>);
  await openThroughReview(admin, id);
  await signUp(page, freshEmail());
  await expect
    .poll(async () => (await book()).contracts[0]!.asks.length, { timeout: 60_000 })
    .toBeGreaterThan(0);

  // Own a real filled position, lock one of its contracts and lock Coin
  // separately. Both unmarketable orders must survive with their original IDs.
  const member = page.request;
  const place = (
    side: 'buy' | 'sell',
    timeInForce: 'ioc' | 'gtc',
    limitPriceCoin: number,
    qty: number,
  ) =>
    placeOrder(member, id, randomUUID(), {
      outcome: 'YES',
      side,
      timeInForce,
      limitPriceCoin,
      qty,
    });
  const fill = await place('buy', 'ioc', 99, 2);
  expect(fill.order).toMatchObject({ status: 'filled', filledQty: 2 });
  const bid = await place('buy', 'gtc', 1, 3);
  const ask = await place('sell', 'gtc', 99, 1);
  expect([bid.order.status, ask.order.status]).toEqual(['open', 'open']);
  const before = await memberState(member, id);
  expect(before.balance.lockedCoin).toBe('3');
  expect(before.orders.map((o) => o.id)).toEqual([ask.order.id, bid.order.id, fill.order.id]);
  expect(before.holdings).toContainEqual({
    outcome: 'YES',
    qty: 2,
    restingSellQty: 1,
    unlockedQty: 1,
  });

  const recovery = observeRecovery(page, id);
  await page.goto(`/markets/${market.slug}`);
  await expect.poll(recovery.joined).toBeDefined();
  await expectMember(page, before);
  await markDocument(page);

  // The restart profile's quotes live twelve seconds (market-maker-setup.ts). Read them once the
  // bot has answered the fill.
  await expect
    .poll(
      async () => {
        const { runtime } = await admin
          .get(`/api/v1/admin/markets/${id}/market-maker`)
          .then(dataOf<AdminMarketMaker>);
        return runtime?.state === 'ready' && runtime.completedGeneration === runtime.generation;
      },
      { timeout: 60_000 },
    )
    .toBe(true);
  await expect
    .poll(
      async () => {
        const orders = live((await botSnapshot(id)).rows);
        return orders.length > 0 && orders.every((o) => o.deadline !== null);
      },
      { timeout: 60_000 },
    )
    .toBe(true);
  const quoted = (await book()).contracts;
  const best = quoted[0]!.bestBidCoin!;
  expect(best).toBeGreaterThan(1);
  const botBid = page.getByTestId(`market-order-book-yes-bids-level-${String(best)}`);
  await expect(botBid).toBeVisible();

  await stack.stopApiAndWorker();
  await expect.poll(recovery.joined).toBeUndefined();
  const down = await botSnapshot(id);
  const previous = live(down.rows);
  expect(previous.length).toBeGreaterThan(1);
  expect(down.overlap).toBe(false);
  expect(previous.every((o) => o.strategy === 'pool' && o.deadline && o.deadline > down.now)).toBe(
    true,
  );
  const deadline = Math.max(...previous.map((o) => Date.parse(o.deadline!)));
  await delay(deadline - Date.parse(down.now) + 50);
  const elapsed = await botSnapshot(id);
  expect(Date.parse(elapsed.now)).toBeGreaterThanOrEqual(deadline);
  expect(live(elapsed.rows)).toEqual(previous);

  // Restore the API alone. SQL still has those rows but neither REST nor the
  // resubscribed page may offer expired contracts while the worker is down.
  const recovered = recovery.afterLoss();
  await stack.startApi();
  await recovered();
  const gap = await book();
  expect(gap.marketRejectReason).toBeNull();
  expect(gap.contracts).toEqual([
    {
      outcome: 'YES',
      bids: [{ priceCoin: 1, qty: 3 }],
      asks: [{ priceCoin: 99, qty: 1 }],
      bestBidCoin: 1,
      bestAskCoin: 99,
    },
    // Only the resting YES buy also appears on NO, as a converted ask.
    {
      outcome: 'NO',
      bids: [],
      asks: [{ priceCoin: 99, qty: 3 }],
      bestBidCoin: null,
      bestAskCoin: 99,
    },
  ]);
  for (const contract of gap.contracts) {
    const key = contract.outcome.toLowerCase();
    if (key === 'no') await page.getByTestId('market-order-book-select-no').click();
    for (const side of ['bids', 'asks'] as const) {
      const prefix = `market-order-book-${key}-${side}`;
      const rows = page.getByTestId(prefix).locator(`[data-testid^="${prefix}-level-"]`);
      await expect(rows).toHaveCount(contract[side].length);
      const level = contract[side][0];
      if (!level) {
        await expect(page.getByTestId(prefix + '-empty')).toBeVisible();
        continue;
      }
      await expect(rows).toBeVisible();
      const qty = String(level.qty) + '계약';
      await expect(rows.getByRole('cell')).toHaveText([
        level.priceCoin.toFixed(2) + ' Coin',
        qty,
        qty,
      ]);
    }
  }
  await page.getByTestId('market-order-book-select-yes').click();
  await expectMember(page, before);
  expect(await memberState(member, id)).toEqual(before);

  // The API must have filtered the expired levels without closing them.
  // Only the worker should change their status in the next step.
  const apiOnly = await botSnapshot(id);
  expect(apiOnly.rows).toEqual(elapsed.rows);
  expect(apiOnly.overlap).toBe(false);
  await stack.startWorker();
  await expect.poll(async () => (await book()).contracts, { timeout: 60_000 }).toEqual(quoted);
  await expect(botBid).toBeVisible();
  const after = await botSnapshot(id);
  const fresh = live(after.rows);
  expect(after.overlap).toBe(false);
  for (const old of previous)
    expect(after.rows.find((o) => o.id === old.id)).toMatchObject({
      status: 'expired',
      deadline: old.deadline,
    });
  expect(fresh.every((o) => o.strategy === 'pool' && o.deadline && o.deadline > after.now)).toBe(
    true,
  );
  // One order a level: the new set replaces the old one whole, its top-up included.
  expect(levels(fresh)).toEqual(levels(previous));
  expect(fresh).toHaveLength(Object.keys(levels(previous)).length);
  expect(await memberState(member, id)).toEqual(before);
  await expectMember(page, before);
  expect(await documentSurvived(page)).toBe(true);

  for (const target of [
    { scope: 'market', marketId: id },
    { scope: 'account', userId: before.userId },
    { scope: 'supply' },
  ]) {
    const run = await dataOf<ReconciliationRun>(
      await admin.post('/api/v1/admin/reconciliation/run', {
        data: { expectedAccountId, target },
      }),
    );
    expect(run.result).toMatchObject({ scope: target.scope, passed: true, findings: [] });
    expect(run.hold).toBeNull();
  }
});
