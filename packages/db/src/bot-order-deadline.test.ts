import { randomUUID } from 'node:crypto';
import {
  BOT_ORDER_TTL_SECONDS_SETTING,
  RELEASE_SETTINGS,
  bookDepth,
  quoteOrder,
} from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { marketMakerAccountId } from './account-types.js';
import { expireBotOrders } from './order-cancel.js';
import { readMarketTradingFacts, readPublicBook, readPublicBookSnapshot } from './order-book.js';
import { readPublicBestAsks } from './public-best-asks.js';
import { executableBookAt, placeOrder, readLiveBook } from './orders.js';
import { balances, fills, orders } from './schema/index.js';
import { createOpenedMarket, createUser, setReleaseSetting } from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import {
  checkOrderInvariants,
  createOrder,
  openOrderIntake,
  placeTestOrder,
  type PlaceTestOrderInput,
} from './test/orders.js';
import { waitForLockWaiter } from './test/wait.js';
import { clockTimestamp } from './tx-helpers.js';

const bid = {
  outcome: 'NO',
  side: 'buy',
  timeInForce: 'gtc',
  limitPriceCoin: 50,
  qty: 2,
  budgetCoin: null,
} as const;
const take = {
  outcome: 'YES',
  side: 'buy',
  timeInForce: 'ioc',
  limitPriceCoin: 99,
  qty: 1,
  budgetCoin: null,
} as const;

describe.skipIf(!hasTestDb())('bot order deadline at intake and on the public book (#424)', () => {
  let t: TestDb;
  let adminId: string;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
    adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    await openOrderIntake(t.db, { adminId });
  });

  const key = BOT_ORDER_TTL_SECONDS_SETTING.key;
  const ttl = (value: number, status: 'approved' | 'proposal' | 'test' = 'approved') =>
    setReleaseSetting(t.db, { adminId, key, value, status });
  const member = async () => (await createUser(t.db, { balanceCoin: 1_000n })).user.id;
  async function setup(m15Rules = true, maxLossCoin = 5_000n) {
    const { market } = await createOpenedMarket(t.db, {
      priceProtectionTicks: 5,
      liquiditySettings: {
        budgetCoin: 10_000n,
        maxLossCoin,
        b: 100,
        levels: 3,
        quantity: 10,
        safetyTicks: 1,
      },
      m15Rules,
    });
    return { marketId: market.id, bot: (await marketMakerAccountId(t.db))! };
  }
  async function placed(input: PlaceTestOrderInput) {
    const result = await placeTestOrder(t.db, input);
    if (result.kind !== 'placed') throw new Error(result.kind);
    return result.order;
  }
  const row = async (id: string) => (await t.db.select().from(orders).where(eq(orders.id, id)))[0]!;

  it('uses the approved seconds at creation on marked bot GTC only and keeps the deadline on a partial fill', async () => {
    const { marketId, bot } = await setup();
    const post = { marketId, ownerId: bot, ...bid };
    await ttl(10);
    const order = await placed(post);
    expect(order.expiresAt!.getTime() - order.createdAt.getTime()).toBe(10_000);
    const raw = await readLiveBook(t.db, marketId);
    expect(executableBookAt(raw, new Date(order.expiresAt!.getTime() - 1))).toHaveLength(1);
    expect(executableBookAt(raw, order.expiresAt!)).toEqual([]);
    await ttl(60);
    const buyer = await member();
    const filled = await placed({ marketId, ownerId: buyer, ...take });
    expect(filled).toMatchObject({ status: 'filled', expiresAt: null });
    expect(await row(order.id)).toMatchObject({
      status: 'partially_filled',
      filledQty: 1,
      expiresAt: order.expiresAt,
    });
    expect(await placeTestOrder(t.db, { ...post, requestId: order.idempotencyKey })).toMatchObject({
      kind: 'replayed',
      order: { expiresAt: order.expiresAt },
    });
    const second = await placed(post);
    expect(second.expiresAt!.getTime() - second.createdAt.getTime()).toBe(60_000);
    const person = await t.db.transaction((tx) =>
      placeOrder(
        tx,
        { ...post, requestId: randomUUID(), ownerId: buyer },
        { botOrderTtlSeconds: 10 },
      ),
    );
    expect(person).toMatchObject({ kind: 'placed', order: { status: 'open', expiresAt: null } });
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  });

  it('preserves the loss reservation until the elapsed order actually releases its lock', async () => {
    const { marketId, bot } = await setup(true, 100n);
    const post = { marketId, ownerId: bot, ...bid };
    await ttl(1);
    const first = await placed(post);
    const wait = first.expiresAt!.getTime() - (await clockTimestamp(t.db)).getTime();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait + 10));
    expect(await readPublicBook(t.db, marketId)).toEqual([]);
    expect(await placeTestOrder(t.db, post)).toMatchObject({
      kind: 'bot_risk_rejected',
      reason: 'loss_limit',
    });
    expect(await expireBotOrders(t.db, marketId)).not.toBeNull();
    expect(await placed(post)).toMatchObject({ status: 'open' });
  });

  it('keeps old behaviour on missing, proposal, test and unmarked configurations', async () => {
    const { marketId, bot } = await setup();
    const post = { marketId, ownerId: bot, ...bid };
    expect((await placed(post)).expiresAt).toBeNull();
    for (const status of ['proposal', 'test'] as const) {
      await ttl(10, status);
      expect((await placed(post)).expiresAt).toBeNull();
    }
    await ttl(10);
    const registry = new Map(RELEASE_SETTINGS);
    registry.delete(key);
    const old = await t.db.transaction((tx) =>
      placeOrder(tx, { ...post, requestId: randomUUID() }, { registry }),
    );
    expect(old).toMatchObject({ kind: 'placed', order: { expiresAt: null } });
    const plain = await setup(false);
    expect((await placed({ ...post, marketId: plain.marketId })).expiresAt).toBeNull();
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  });

  it('rejects a deadline on a member or unmarked bot, a retroactive edit and a fill at the exact deadline (0100)', async () => {
    const { marketId, bot } = await setup();
    const person = await member();
    const unmarked = await setup(false);
    const createdAt = await clockTimestamp(t.db);
    const expiresAt = new Date(createdAt.getTime() + 10_000);
    const direct = (market: string, userId: string, deadline: Date) =>
      t.db.insert(orders).values({
        marketId: market,
        userId,
        outcome: 'NO',
        side: 'buy',
        timeInForce: 'gtc',
        limitPrice: 50,
        protectedLimitPrice: 50,
        qty: 1,
        status: 'open',
        createdAt,
        expiresAt: deadline,
        idempotencyKey: randomUUID(),
      });
    const refused = { cause: { constraint: 'orders_check_expiry' } };
    await expect(direct(marketId, person, expiresAt)).rejects.toMatchObject(refused);
    await expect(direct(unmarked.marketId, bot, expiresAt)).rejects.toMatchObject(refused);
    await expect(direct(marketId, bot, createdAt)).rejects.toMatchObject({
      cause: { constraint: 'orders_expiry_check' },
    });
    await ttl(10);
    const resting = await placed({ marketId, ownerId: bot, ...bid });
    await expect(
      t.db.update(orders).set({ expiresAt: null }).where(eq(orders.id, resting.id)),
    ).rejects.toMatchObject(refused);
    const incoming = await createOrder(t.db, {
      userId: person,
      marketId,
      status: 'filled',
      filledQty: 1,
      createdAt: resting.expiresAt!,
    });
    await expect(
      t.db.insert(fills).values({
        marketId,
        kind: 'pair_mint',
        incomingOrderId: incoming.id,
        restingOrderId: resting.id,
        incomingOwnerId: person,
        restingOwnerId: bot,
        incomingAccountType: 'member',
        restingAccountType: 'market_maker',
        outcome: 'YES',
        side: 'buy',
        qty: 1,
        priceCoin: 50,
        yesPriceCoin: 50,
        amountCoin: 50n,
        createdAt: resting.expiresAt!,
      }),
    ).rejects.toMatchObject({ cause: { constraint: 'fills_check' } });
  });

  it('does not wait for a holder beyond the reachable human prefix on a timed book', async () => {
    const { marketId, bot } = await setup();
    const maker = await member();
    const distant = await member();
    const buyer = await member();
    await placed({ marketId, ownerId: maker, ...bid });
    await placed({ marketId, ownerId: distant, ...bid, limitPriceCoin: 1 });
    await ttl(10);
    await placed({ marketId, ownerId: bot, ...bid, limitPriceCoin: 35 });
    await t.db.transaction(async (locker) => {
      await locker.select().from(balances).where(eq(balances.userId, distant)).for('update');
      const result = await t.db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL lock_timeout = '500ms'`);
        return placeOrder(tx, { marketId, ownerId: buyer, requestId: randomUUID(), ...take });
      });
      expect(result).toMatchObject({
        kind: 'placed',
        order: { status: 'filled', filledAmountCoin: 50n },
      });
    });
  });

  it('uses the gate clock for both market close and quote expiry within one snapshot', async () => {
    const { marketId, bot } = await setup();
    await ttl(1);
    const quote = await placed({ marketId, ownerId: bot, ...bid });
    await t.db.transaction(
      async (tx) => {
        const facts = (await readMarketTradingFacts(tx, marketId))!;
        const deadline = quote.expiresAt!;
        expect(facts.now.getTime()).toBeLessThan(deadline.getTime());
        await new Promise((resolve) =>
          setTimeout(resolve, deadline.getTime() - facts.now.getTime() + 10),
        );
        expect((await readPublicBookSnapshot(tx, marketId, facts.now)).book).toHaveLength(1);
        expect((await readPublicBookSnapshot(tx, marketId, deadline)).book).toEqual([]);
        expect(await readPublicBook(tx, marketId)).toEqual([]);
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  });

  it('uses the first eligible quote after a balance wait past expiry, even with no tick or worker', async () => {
    const { marketId, bot } = await setup();
    const maker = await member();
    const buyer = await member();
    const next = await placed({ marketId, ownerId: maker, ...bid, limitPriceCoin: 35 });
    await ttl(2);
    const first = await placed({ marketId, ownerId: bot, ...bid });
    const expiry = first.expiresAt!;
    const incoming = { marketId, ownerId: buyer, ...take };
    let result!: ReturnType<typeof placed>;
    await t.db.transaction(async (tx) => {
      await tx.select().from(balances).where(eq(balances.userId, buyer)).for('update');
      result = placed(incoming);
      await waitForLockWaiter(t.db.$client, 'the incoming order waits on a balance before expiry');
      expect((await clockTimestamp(tx)).getTime()).toBeLessThan(expiry.getTime());
      while ((await clockTimestamp(tx)) < expiry)
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
    });
    const taken = await result;
    expect(taken.createdAt.getTime()).toBeGreaterThanOrEqual(expiry.getTime());
    expect(taken).toMatchObject({
      status: 'filled',
      referencePrice: 65,
      protectedLimitPrice: 70,
      filledAmountCoin: 65n,
    });
    expect(await row(first.id)).toEqual(first);
    expect(await row(next.id)).toMatchObject({ status: 'partially_filled', filledQty: 1 });
    // The bot still holds its Coin, yet offers no depth. A fresh bid at 40 is executable
    // alongside the human one even though the accounting snapshot must include both bot locks.
    expect(await readPublicBook(t.db, marketId)).toMatchObject([{ id: next.id }]);
    expect((await readPublicBestAsks(t.db, [marketId])).get(marketId)).toEqual({
      yes: 65,
      no: null,
    });
    await ttl(60);
    const fresh = await placed({ marketId, ownerId: bot, ...bid, limitPriceCoin: 40 });
    await t.db.transaction(
      async (tx) => {
        const facts = (await readMarketTradingFacts(tx, marketId))!;
        const { book, risk } = await readPublicBookSnapshot(tx, marketId, facts.now);
        expect(book.map((o) => o.id)).toEqual([next.id, fresh.id]);
        expect((await readPublicBestAsks(tx, [marketId])).get(marketId)).toEqual({
          yes: 60,
          no: null,
        });
        expect(bookDepth(book, risk)[0]!.asks).toEqual([
          { priceCoin: 60, qty: 2 },
          { priceCoin: 65, qty: 1 },
        ]);
        expect(quoteOrder(book, facts, take, null, risk)).toMatchObject({
          kind: 'quoted',
          figures: { protectedLimitPriceCoin: 65, filledAmountCoin: 60n },
        });
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    expect(await placed(incoming)).toMatchObject({
      status: 'filled',
      referencePrice: 60,
      protectedLimitPrice: 65,
      filledAmountCoin: 60n,
    });
    expect(await row(first.id)).toEqual(first);
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  });
});
