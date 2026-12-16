import { BOT_ORDER_TTL_SECONDS_SETTING, bookDepth, quoteOrder } from '@buddha/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runMarketMakerCycle } from './market-maker-cycle.js';
import {
  enterMarketMakerProtection,
  type MarketMakerProtectionInput as Signal,
} from './market-maker-protection.js';
import { readMarketMakerRiskSnapshot } from './market-maker-risk.js';
import {
  readMarketMakerRuntime,
  recordMarketMakerRun,
  requestMarketMakerRefresh,
} from './market-maker-runtime.js';
import { readMarketTradingFacts, readPublicBookSnapshot } from './order-book.js';
import { readLiveBook } from './orders.js';
import {
  balances,
  marketMakerProtectionEvents,
  orders,
  reconciliationHolds,
  reconciliationResults,
} from './schema/index.js';
import {
  createOpenedMarket,
  createUser,
  setReleaseSetting,
  setSupplyCapStandards,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import {
  checkMarketStats,
  checkOrderInvariants,
  openOrderIntake,
  passMarketClose,
  placeTestOrder,
  tradeOnce,
  type PlaceTestOrderInput,
} from './test/orders.js';

const liquiditySettings = {
  budgetCoin: 10_000n,
  maxLossCoin: 5_000n,
  b: 10_000,
  levels: 3,
  quantity: 20,
  safetyTicks: 1,
};
const refusal = { kind: 'bot_risk_rejected', reason: 'loss_limit' };

describe.skipIf(!hasTestDb())('market maker protection (#417)', () => {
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

  async function risk(marketId: string) {
    const result = await readMarketMakerRiskSnapshot(t.db, marketId);
    if (result.kind !== 'ready') throw new Error(result.reason);
    return result;
  }
  async function opened(m15Rules = true) {
    const { market } = await createOpenedMarket(t.db, { m15Rules, liquiditySettings });
    return { marketId: market.id, ownerId: (await risk(market.id)).ownerId };
  }
  async function signal(
    marketId: string,
    reason: Signal['reason'] = 'directional_flow',
  ): Promise<Signal> {
    const row = await readMarketMakerRuntime(t.db, marketId);
    if (!row) throw new Error('Expected an allocated runtime');
    return {
      marketId,
      reason,
      controlGeneration: row.controlGeneration,
      liquidityVersion: row.lastConfigVersion,
    };
  }
  const enter = (input: Signal) => t.db.transaction((tx) => enterMarketMakerProtection(tx, input));
  const cycle = (marketId: string) =>
    t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId }));
  const events = (marketId: string) =>
    t.db
      .select()
      .from(marketMakerProtectionEvents)
      .where(eq(marketMakerProtectionEvents.marketId, marketId));
  async function invariants() {
    expect(await checkOrderInvariants(t.db)).toEqual([]);
    expect(await checkMarketStats(t.db)).toEqual([]);
  }
  async function rest(input: PlaceTestOrderInput) {
    const placed = await placeTestOrder(t.db, input);
    if (placed.kind !== 'placed' || placed.order.status !== 'open')
      throw new Error('Expected a resting order');
    return placed.order.id;
  }
  async function state(marketId: string) {
    return {
      runtime: await readMarketMakerRuntime(t.db, marketId),
      events: await events(marketId),
      risk: await risk(marketId),
      orders: await t.db
        .select()
        .from(orders)
        .where(eq(orders.marketId, marketId))
        .orderBy(orders.arrivalSeq),
      balances: await t.db.select().from(balances).orderBy(balances.accountId),
    };
  }

  it('cancels only risky bot remainders, keeping the best decreasing supply and human orders intact', async () => {
    await setSupplyCapStandards(t.db, { adminId, increase: 20, decrease: 4 });
    const bot = await opened();
    const { marketId } = bot;
    const risky = await rest({ ...bot, qty: 9, limitPriceCoin: 48 });
    expect(
      await placeTestOrder(t.db, {
        marketId,
        ownerId: member,
        outcome: 'NO',
        qty: 6,
        limitPriceCoin: 52,
      }),
    ).toMatchObject({ order: { status: 'filled' } });
    // Six YES held. The older, worse NO price is outside the four-unit cap once
    // the better bid and the economically equivalent YES sell are included.
    const tail = await rest({ ...bot, outcome: 'NO', qty: 2, limitPriceCoin: 30 });
    const bid = await rest({ ...bot, outcome: 'NO', qty: 2, limitPriceCoin: 45 });
    const sell = await rest({ ...bot, side: 'sell', qty: 2, limitPriceCoin: 60 });
    const human = await rest({ marketId, ownerId: member, limitPriceCoin: 25 });
    const before = await state(marketId);
    const input = await signal(marketId);
    const result = await enter(input);
    if (result.outcome !== 'entered') throw new Error(result.reason);
    expect(result.bookChanged).toBe(true);
    expect(result.cancelledOrderIds.slice().sort()).toEqual([risky, tail].sort());
    const after = await state(marketId);
    expect(after.events).toMatchObject([{ ...input, state: 'protected' }]);
    expect(after.runtime).toMatchObject({ desiredEnabled: true, generation: result.generation });
    expect(result.generation).toBeGreaterThan(before.runtime!.generation);
    expect(after.risk.book).toEqual(before.risk.book);
    expect(after.orders.find((o) => o.id === risky)).toMatchObject({
      status: 'cancelled',
      filledQty: 6,
      qty: 9,
    });
    expect(after.orders.find((o) => o.id === tail)?.status).toBe('cancelled');
    for (const id of [bid, sell, human]) {
      expect(after.orders.find((o) => o.id === id)).toEqual(before.orders.find((o) => o.id === id));
    }
    expect(
      await placeTestOrder(t.db, { ...bot, outcome: 'NO', qty: 1, limitPriceCoin: 35 }),
    ).toEqual(refusal);
    expect(await enter(await signal(marketId, 'cumulative_risk'))).toEqual({
      outcome: 'unchanged',
      reason: 'protected',
    });
    expect(await state(marketId)).toEqual(after);
    await invariants();
  });

  it('rolls back the event, dirty generation, order cancellations and lock releases as one transaction', async () => {
    const { marketId } = await opened();
    await cycle(marketId);
    const input = await signal(marketId);
    const before = await state(marketId);
    expect(before.risk.liveOrders).toHaveLength(2);
    await expect(
      t.db.transaction(async (tx) => {
        expect(await enterMarketMakerProtection(tx, input)).toMatchObject({
          outcome: 'entered',
          bookChanged: true,
        });
        expect(await readLiveBook(tx, marketId)).toEqual([]);
        expect(await tx.select().from(marketMakerProtectionEvents)).toHaveLength(1);
        throw new Error('rollback protection transaction');
      }),
    ).rejects.toThrow('rollback protection transaction');
    expect(await state(marketId)).toEqual(before);
    await invariants();
  });

  it('rejects stale signals and admits exactly one concurrent entry even if inventory refreshes intervened', async () => {
    const { marketId } = await opened();
    await cycle(marketId);
    const input = await signal(marketId, 'cumulative_risk');
    const before = await state(marketId);
    for (const stale of [
      { ...input, liquidityVersion: input.liquidityVersion + 1 },
      { ...input, controlGeneration: input.controlGeneration + 1n },
    ]) {
      expect(await enter(stale)).toEqual({ outcome: 'unchanged', reason: 'stale' });
      expect(await state(marketId)).toEqual(before);
    }
    await t.db.transaction((tx) => requestMarketMakerRefresh(tx, marketId));
    const results = await Promise.all([enter(input), enter(input)]);
    expect(results.map((r) => r.outcome).sort()).toEqual(['entered', 'unchanged']);
    expect(results).toContainEqual({ outcome: 'unchanged', reason: 'protected' });
    expect(await events(marketId)).toMatchObject([{ ...input, state: 'protected' }]);
    expect(await readLiveBook(t.db, marketId)).toEqual([]);
    expect(await cycle(marketId)).toMatchObject({ outcome: 'ready', orders: [] });
    expect((await risk(marketId)).liveOrders).toEqual([]);
    await invariants();
  });

  it.each(['unmarked', 'inactive', 'not_trading', 'ledger_hold'] as const)(
    'does not touch existing orders or dirty the runtime when entry is refused: %s',
    async (reason) => {
      const { marketId } = await opened(reason !== 'unmarked');
      await cycle(marketId);
      const input = await signal(marketId);
      if (reason === 'not_trading') await passMarketClose(t.db, marketId);
      if (reason === 'inactive') {
        await t.db.transaction(async (tx) => {
          const pending = (await requestMarketMakerRefresh(tx, marketId))!;
          await recordMarketMakerRun(tx, {
            marketId,
            generation: pending.generation,
            controlGeneration: pending.controlGeneration,
            startedAt: pending.updatedAt,
            outcome: 'error',
            error: 'retry limit',
            retryExhausted: true,
          });
        });
      }
      if (reason === 'ledger_hold') {
        // A reconciliation hold can precede the visible market pause.
        const target = {
          marketId,
          scope: 'market',
          targetKey: `market:${marketId}`,
          userId: null,
        } as const;
        const at = new Date();
        const [failure] = await t.db
          .insert(reconciliationResults)
          .values({
            ...target,
            accountId: null,
            source: 'manual',
            actorId: null,
            passed: false,
            checkedAt: at,
            ledgerCursor: 0,
            findings: [{ code: 'account_balance', expected: '1', actual: '0' }],
            facts: {},
          })
          .returning();
        await t.db.insert(reconciliationHolds).values({
          ...target,
          failureResultId: failure!.id,
          startedAt: at,
        });
      }
      const before = await state(marketId);
      expect(before.risk.liveOrders).toHaveLength(2);
      expect(await enter(input)).toEqual({ outcome: 'unchanged', reason });
      if (reason === 'ledger_hold') {
        expect(await enter({ ...input, marketId: marketId.toUpperCase() })).toEqual({
          outcome: 'unchanged',
          reason,
        });
      }
      const current = await signal(marketId);
      await expect(
        t.db.insert(marketMakerProtectionEvents).values({ ...current, state: 'protected' }),
      ).rejects.toMatchObject({ cause: { code: '23514' } });
      expect(await state(marketId)).toEqual(before);
    },
  );

  it('reports expired quotes separately from live cancellations on entry', async () => {
    await setReleaseSetting(t.db, {
      adminId,
      key: BOT_ORDER_TTL_SECONDS_SETTING.key,
      value: 1,
      status: 'approved',
    });
    const { marketId } = await opened();
    await cycle(marketId);
    const quotes = await readLiveBook(t.db, marketId);
    expect(quotes).toHaveLength(2);
    expect(quotes.every((o) => o.expiresAt !== undefined)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const result = await enter(await signal(marketId));
    expect(result).toMatchObject({
      outcome: 'entered',
      cancelledOrderIds: [],
      bookChanged: true,
    });
    if (result.outcome !== 'entered') throw new Error('expected protection entry');
    expect([...result.expiredOrderIds].sort()).toEqual(quotes.map((o) => o.id).sort());
  });

  it('keeps the uncapped planner and standalone intake within the surviving imbalance across partial fills', async () => {
    const bot = await opened();
    const { marketId } = bot;
    await tradeOnce(t.db, marketId, { yesOwner: bot.ownerId, noOwner: member, qty: 6 });
    expect(await enter(await signal(marketId))).toMatchObject({
      outcome: 'entered',
      bookChanged: false,
      cancelledOrderIds: [],
    });
    expect(await cycle(marketId)).toMatchObject({ outcome: 'ready' });
    const initial = await risk(marketId);
    expect(initial.liveOrders).toMatchObject([{ outcome: 'NO', side: 'buy', qty: 6 }]);
    const order = initial.liveOrders[0]!;
    const take = {
      marketId,
      ownerId: member,
      outcome: 'YES',
      side: 'buy',
      timeInForce: 'ioc',
      limitPriceCoin: 99,
    } as const;
    expect(await placeTestOrder(t.db, { ...take, qty: 2 })).toMatchObject({
      order: { filledQty: 2 },
    });
    const partial = await risk(marketId);
    expect(partial.book).toMatchObject({ yesQty: 4, noQty: 0 });
    expect(partial.liveOrders).toEqual([{ ...order, qty: 4 }]);
    // This one contract would reduce held risk by itself, but not together with
    // the old four. The next worker run must also reserve that old remainder.
    expect(await placeTestOrder(t.db, { ...bot, outcome: 'NO', limitPriceCoin: 30 })).toEqual(
      refusal,
    );
    expect(await cycle(marketId)).toMatchObject({ outcome: 'ready' });
    expect((await risk(marketId)).liveOrders).toMatchObject([{ outcome: 'NO', qty: 4 }]);
    const terms = {
      outcome: 'YES',
      side: 'buy',
      timeInForce: 'ioc',
      qty: 10,
      budgetCoin: null,
      limitPriceCoin: 99,
    } as const;
    const amount = await t.db.transaction(
      async (tx) => {
        const facts = (await readMarketTradingFacts(tx, marketId))!;
        const data = await readPublicBookSnapshot(tx, marketId, facts.now);
        expect(data.risk?.decreaseOnly).toBe(true);
        const depth = bookDepth(data.book, data.risk)[0]!;
        expect(depth.asks).toHaveLength(1);
        expect(depth.asks[0]?.qty).toBe(4);
        expect(depth.bids).toEqual([]);
        const filledAmountCoin = 4n * BigInt(depth.asks[0]!.priceCoin);
        expect(quoteOrder(data.book, facts, terms, null, data.risk)).toMatchObject({
          kind: 'quoted',
          figures: { filledQty: 4, filledAmountCoin },
        });
        return filledAmountCoin;
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    expect(await placeTestOrder(t.db, { marketId, ownerId: member, ...terms })).toMatchObject({
      order: { filledQty: 4, filledAmountCoin: amount },
    });
    expect((await risk(marketId)).book).toMatchObject({ yesQty: 0, noQty: 0 });
    expect(await cycle(marketId)).toMatchObject({ outcome: 'ready', orders: [] });
    expect(await readLiveBook(t.db, marketId)).toEqual([]);
    expect(await placeTestOrder(t.db, { ...bot, qty: 1 })).toEqual(refusal);
    expect(await events(marketId)).toHaveLength(1);
    await invariants();
  });

  it('plans only the immutable decrease cap before neutral and keeps increasing quotes off', async () => {
    await setSupplyCapStandards(t.db, { adminId, increase: 20, decrease: 2 });
    const bot = await opened();
    const { marketId } = bot;
    await tradeOnce(t.db, marketId, { yesOwner: member, noOwner: bot.ownerId, qty: 6 });
    await setSupplyCapStandards(t.db, { adminId, increase: 20, decrease: 10 });
    expect(await enter(await signal(marketId))).toMatchObject({ outcome: 'entered' });
    expect(await cycle(marketId)).toMatchObject({ outcome: 'ready' });
    expect((await risk(marketId)).liveOrders).toMatchObject([
      { outcome: 'YES', side: 'buy', qty: 2 },
    ]);
    expect(await placeTestOrder(t.db, { ...bot, qty: 1 })).toEqual(refusal);
    expect(await placeTestOrder(t.db, { ...bot, outcome: 'NO', qty: 1 })).toEqual(refusal);
    await invariants();
  });

  it('checks standalone bot GTC remainders and entire budget walks before persisting any fill', async () => {
    const bot = await opened();
    const { marketId } = bot;
    await tradeOnce(t.db, marketId, { yesOwner: bot.ownerId, noOwner: member, qty: 3 });
    expect(await enter(await signal(marketId))).toMatchObject({ outcome: 'entered' });
    expect(
      await placeTestOrder(t.db, { ...bot, outcome: 'NO', side: 'sell', qty: 1 }),
    ).toMatchObject({
      order: { status: 'rejected', rejectReason: 'insufficient_contracts' },
    });
    await rest({ marketId, ownerId: member, qty: 1, limitPriceCoin: 55 });
    await rest({ marketId, ownerId: member, qty: 3, limitPriceCoin: 54 });
    const before = await state(marketId);
    const buy = { ...bot, outcome: 'NO', limitPriceCoin: 45 } as const;
    // The first order could fill one and rest three. The second could fill four
    // at 45 then 46. Both would go beyond the three YES available to burn.
    expect(await placeTestOrder(t.db, { ...buy, qty: 4 })).toEqual(refusal);
    expect(await placeTestOrder(t.db, { ...buy, limitPriceCoin: 99, budgetCoin: 200n })).toEqual(
      refusal,
    );
    expect(await state(marketId)).toEqual(before);
    expect(
      await placeTestOrder(t.db, { ...buy, limitPriceCoin: 99, budgetCoin: 137n }),
    ).toMatchObject({
      order: { filledQty: 3, filledAmountCoin: 137n },
      fills: [
        { qty: 1, priceCoin: 45 },
        { qty: 2, priceCoin: 46 },
      ],
    });
    expect((await risk(marketId)).book).toMatchObject({ yesQty: 0, noQty: 0 });
    expect(await readLiveBook(t.db, marketId)).toMatchObject([
      { owner: { human: true }, remainingQty: 1 },
    ]);
    await invariants();
  });
});
