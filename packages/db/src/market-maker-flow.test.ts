import { randomUUID } from 'node:crypto';
import { MARKET_MAKER_PROTECTION_SETTINGS as settings } from '@buddha/shared';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readBetaActivity } from './beta-activity.js';
import {
  checkMarketMakerProtection,
  marketMakerProtectionCandidates,
} from './market-maker-protection-signals.js';
import { readMarketMakerRiskSnapshot } from './market-maker-risk.js';
import { readMarketMakerRuntime } from './market-maker-runtime.js';
import { readPublicBookSnapshot } from './order-book.js';
import { readPublicBestAsks } from './public-best-asks.js';
import { fills, marketMakerProtectionEvents as events, orders } from './schema/index.js';
import { createOpenedMarket, createUser, setReleaseSetting } from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import {
  checkMarketStats,
  checkOrderInvariants,
  openOrderIntake,
  placeTestOrder,
  tradeOnce,
  type PlaceTestOrderInput,
} from './test/orders.js';

const flow = { windowSeconds: 60, minQty: 30, biasBp: 8_000 };
const fields = Object.keys(flow) as (keyof typeof flow)[];
const liquiditySettings = {
  budgetCoin: 10_000n,
  maxLossCoin: 5_000n,
  b: 100,
  quantity: 20,
  safetyTicks: 1,
};

describe.skipIf(!hasTestDb())('directional protection from actual bot fills (#419)', () => {
  let t: TestDb;
  let adminId: string;
  let member: string;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
    adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    member = (await createUser(t.db, { balanceCoin: 10_000n })).user.id;
    await openOrderIntake(t.db, { adminId });
  });

  const set = (field: keyof typeof flow, value: number | null = flow[field]) =>
    setReleaseSetting(t.db, {
      adminId,
      key: settings[field].key,
      status: value === null ? 'undecided' : 'test',
      value,
    });
  /** `quiet` leaves the minimum quantity out of reach until the test sets it. */
  async function open({ quiet = false } = {}) {
    for (const field of fields) if (!quiet || field !== 'minQty') await set(field);
    const { market } = await createOpenedMarket(t.db, { liquiditySettings });
    const snapshot = await readMarketMakerRiskSnapshot(t.db, market.id);
    if (snapshot.kind !== 'ready') throw new Error(snapshot.reason);
    return { marketId: market.id, ownerId: snapshot.ownerId };
  }
  async function placed(input: PlaceTestOrderInput) {
    const result = await placeTestOrder(t.db, input);
    if (result.kind !== 'placed') throw new Error(result.kind);
    return result;
  }
  const history = (marketId: string) =>
    t.db.select().from(events).where(eq(events.marketId, marketId));
  const generation = async (marketId: string) =>
    (await readMarketMakerRuntime(t.db, marketId))!.generation;
  const candidates = (id: string, at: Date) => marketMakerProtectionCandidates(t.db, [id], at);
  const check = (id: string) => checkMarketMakerProtection(t.db, id);
  async function invariants() {
    expect(await checkOrderInvariants(t.db)).toEqual([]);
    expect(await checkMarketStats(t.db)).toEqual([]);
  }

  it('enters at 27:3, withdraws the tail of the filled quote and requests one refresh', async () => {
    const bot = await open();
    const { marketId, ownerId } = bot;
    const first = await tradeOnce(t.db, marketId, { yesOwner: member, noOwner: ownerId, qty: 3 });
    const unsafe = await placed({ ...bot, limitPriceCoin: 40 });
    const safe = await placed({ ...bot, outcome: 'NO', limitPriceCoin: 40 });
    const [whole, tail] = [
      await placed({ ...bot, qty: 19 }),
      await placed({ ...bot, qty: 12 }),
    ] as const;
    const before = await generation(marketId);
    // Two rows at the same timestamp are separate fills of a single request.
    const input = {
      marketId,
      ownerId: member,
      outcome: 'NO',
      requestId: randomUUID(),
      qty: 27,
    } as const;
    const result = await placed(input);
    expect(result.fills.map((f) => f.qty)).toEqual([19, 8]);
    expect(result.order).toMatchObject({ status: 'filled', filledQty: 27 });
    expect([...result.cancelledBotOrderIds].sort()).toEqual(
      [unsafe.order.id, tail.order.id].sort(),
    );
    expect(result.marketMakerGeneration).toBe(before + 1n);
    expect(await history(marketId)).toMatchObject([
      {
        reason: 'directional_flow',
        state: 'protected',
        signal: {
          kind: 'flow',
          windowSeconds: 60,
          totalQty: '30',
          netQty: '24',
          biasBp: 8_000,
          minQty: 30,
          limitBp: 8_000,
        },
      },
    ]);
    const row = async (id: string) =>
      (await t.db.select().from(orders).where(eq(orders.id, id)))[0];
    expect(await row(whole.order.id)).toMatchObject({ status: 'filled', filledQty: 19 });
    for (const [order, filledQty] of [
      [unsafe.order, 0],
      [tail.order, 8],
    ] as const) {
      expect(await row(order.id)).toMatchObject({
        status: 'cancelled',
        cancelReason: 'by_owner',
        filledQty,
        makerQuoteInsertTxid: order.makerQuoteInsertTxid,
        makerQuoteUnposted: false,
      });
    }
    const to = new Date(result.order.endedAt!.getTime() + 1);
    expect(
      await t.db.transaction((tx) => readBetaActivity(tx, first.no.createdAt, to)),
    ).toMatchObject({ botPostedQty: '36', botFilledQty: '30' });
    expect(await readMarketMakerRiskSnapshot(t.db, marketId)).toMatchObject({
      kind: 'ready',
      decreaseOnly: true,
      book: { yesQty: 24, noQty: 0 },
      liveOrders: [{ id: safe.order.id }],
    });
    expect(await placeTestOrder(t.db, input)).toEqual({ kind: 'replayed', order: result.order });
    expect(await check(marketId)).toBeNull();
    expect(await candidates(marketId, result.order.createdAt)).toEqual([]);
    expect(await generation(marketId)).toBe(before + 1n);
    expect(await history(marketId)).toHaveLength(1);
    expect(await t.db.select().from(fills)).toHaveLength(3);
    await invariants();
  });

  it('combines the YES sale and the NO bid of the bot and cancels the resting tail', async () => {
    const bot = await open();
    const { marketId, ownerId } = bot;
    await tradeOnce(t.db, marketId, { yesOwner: ownerId, noOwner: member, qty: 3 });
    const sale = await placed({ ...bot, side: 'sell', qty: 3 });
    const bid = await placed({ ...bot, outcome: 'NO', qty: 26 });
    const before = await generation(marketId);
    const result = await placed({ marketId, ownerId: member, qty: 27 });
    expect(result.fills).toMatchObject([
      { qty: 3, restingAccountType: 'market_maker' },
      { qty: 24, restingAccountType: 'market_maker' },
    ]);
    expect(result.cancelledBotOrderIds).toEqual([bid.order.id]);
    const rows = await t.db
      .select()
      .from(orders)
      .where(inArray(orders.id, [sale.order.id, bid.order.id]))
      .orderBy(orders.arrivalSeq);
    expect(rows).toMatchObject([
      { status: 'filled', filledQty: 3, makerQuoteUnposted: false },
      { status: 'cancelled', qty: 26, filledQty: 24, makerQuoteUnposted: false },
    ]);
    expect(await history(marketId)).toMatchObject([{ reason: 'directional_flow' }]);
    expect(await generation(marketId)).toBe(before + 1n);
    await invariants();
  });

  it('counts the direction of the bot, so 26 YES against 4 NO do not trigger', async () => {
    const { marketId, ownerId } = await open();
    await tradeOnce(t.db, marketId, { yesOwner: member, noOwner: ownerId, qty: 4 });
    const last = await tradeOnce(t.db, marketId, { yesOwner: ownerId, noOwner: member, qty: 26 });
    expect(await candidates(marketId, last.yes.createdAt)).toEqual([]);
    expect(await check(marketId)).toBeNull();
    expect(await history(marketId)).toEqual([]);
  });

  it('counts 29 bot contracts only once despite replay and 30 human-only contracts', async () => {
    const bot = await open();
    const { marketId } = bot;
    const other = (await createUser(t.db, { balanceCoin: 10_000n })).user.id;
    const human = await tradeOnce(t.db, marketId, { yesOwner: member, noOwner: other, qty: 30 });
    expect(await candidates(marketId, human.yes.createdAt)).toEqual([]);
    expect(await check(marketId)).toBeNull();
    await placed({ ...bot, qty: 29 });
    const input = {
      marketId,
      ownerId: member,
      outcome: 'NO',
      requestId: randomUUID(),
      qty: 29,
    } as const;
    const result = await placed(input);
    expect(result.order.filledQty).toBe(29);
    expect(await placeTestOrder(t.db, input)).toEqual({ kind: 'replayed', order: result.order });
    expect(await t.db.select().from(fills)).toHaveLength(2);
    expect(await candidates(marketId, result.order.createdAt)).toEqual([]);
    expect(await check(marketId)).toBeNull();
    expect(await history(marketId)).toEqual([]);
    expect(await generation(marketId)).toBe(result.marketMakerGeneration);
  });

  it.each(fields)(
    'waits while %s is undecided and scans a left-open, right-closed window once it is set',
    async (missing) => {
      const { marketId, ownerId } = await open({ quiet: true });
      const trade = await tradeOnce(t.db, marketId, {
        yesOwner: ownerId,
        noOwner: member,
        qty: 30,
      });
      await set('minQty');
      await set(missing, null);
      const at = (ms: number) => new Date(trade.fills[0]!.createdAt.getTime() + ms);
      expect(await candidates(marketId, at(0))).toEqual([]);
      expect(await check(marketId)).toBeNull();
      expect(await history(marketId)).toEqual([]);
      await set(missing);
      expect(await candidates(marketId, at(-1))).toEqual([]);
      expect(await candidates(marketId, at(0))).toEqual([marketId]);
      expect(await candidates(marketId, at(59_999))).toEqual([marketId]);
      expect(await candidates(marketId, at(60_000))).toEqual([]);
      const before = await generation(marketId);
      const results = await Promise.all([check(marketId), check(marketId)]);
      expect(results.filter(Boolean)).toMatchObject([
        { generation: before + 1n, bookChanged: false },
      ]);
      expect(await history(marketId)).toHaveLength(1);
      expect(await generation(marketId)).toBe(before + 1n);
    },
  );

  it('rechecks the locked DB clock before acting on a candidate with an expired contrary fill', async () => {
    const { marketId, ownerId } = await open();
    const contrary = await tradeOnce(t.db, marketId, {
      yesOwner: member,
      noOwner: ownerId,
      qty: 5,
    });
    const recent = await tradeOnce(t.db, marketId, { yesOwner: ownerId, noOwner: member, qty: 30 });
    const increasing = await placed({
      marketId,
      ownerId,
      outcome: 'YES',
      limitPriceCoin: 40,
      qty: 3,
    });
    const expires = new Date(contrary.yes.createdAt.getTime() + 60_000);
    expect(
      (await readPublicBookSnapshot(t.db, marketId, new Date(expires.getTime() - 1))).book.map(
        (o) => o.id,
      ),
    ).toContain(increasing.order.id);
    expect((await readPublicBookSnapshot(t.db, marketId, expires)).book).toEqual([]);
    expect((await readPublicBestAsks(t.db, [marketId], expires)).get(marketId)).toEqual({
      yes: null,
      no: null,
    });
    expect(await candidates(marketId, recent.yes.createdAt)).toEqual([]);
    expect(await candidates(marketId, expires)).toEqual([marketId]);
    // The actual DB clock still includes all 35 contracts.
    expect(await check(marketId)).toBeNull();
    expect(await history(marketId)).toEqual([]);
  });

  it('counts the existing flow before an offsetting fill and burns pairs released by entry', async () => {
    const bot = await open({ quiet: true });
    const { marketId, ownerId } = bot;
    await tradeOnce(t.db, marketId, { yesOwner: ownerId, noOwner: member, qty: 30 });
    const ask = await placed({ ...bot, side: 'sell', outcome: 'YES', limitPriceCoin: 60, qty: 30 });
    const bid = await placed({ ...bot, outcome: 'NO', limitPriceCoin: 50, qty: 30 });
    const increase = await placed({ ...bot, outcome: 'YES', limitPriceCoin: 40, qty: 3 });
    await set('minQty');
    const snapshot = await readPublicBookSnapshot(t.db, marketId);
    expect(snapshot.book.map((o) => o.id)).toEqual([bid.order.id]);
    expect((await readPublicBestAsks(t.db, [marketId])).get(marketId)).toEqual({
      yes: 50,
      no: null,
    });
    const fill = await placed({ marketId, ownerId: member, outcome: 'YES', qty: 30 });
    expect(fill.fills.map((f) => f.qty)).toEqual([30]);
    expect(fill.cancelledBotOrderIds.sort()).toEqual([ask.order.id, increase.order.id].sort());
    expect(await history(marketId)).toMatchObject([{ reason: 'directional_flow' }]);
    expect(await readMarketMakerRiskSnapshot(t.db, marketId)).toMatchObject({
      kind: 'ready',
      decreaseOnly: true,
      book: { yesQty: 0, noQty: 0 },
      liveOrders: [],
    });
    await invariants();
  });

  it('refuses the same malformed window on cards, public quotes and intake even without fills', async () => {
    const bot = await open();
    await placed({ ...bot, qty: 2, limitPriceCoin: 45 });
    await setReleaseSetting(t.db, {
      adminId,
      key: settings.windowSeconds.key,
      status: 'test',
      value: 0,
    });
    const invalid = 'the stored value does not fit its schema';
    await expect(readPublicBookSnapshot(t.db, bot.marketId)).rejects.toThrow(invalid);
    await expect(readPublicBestAsks(t.db, [bot.marketId])).rejects.toThrow(invalid);
    await expect(placed({ ...bot, qty: 1 })).rejects.toThrow(invalid);
  });
});
