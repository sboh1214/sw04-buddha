import { MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING, bookDepth, quoteOrder } from '@buddha/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runMarketMakerCycle } from './market-maker-cycle.js';
import { readMarketMakerMetricsOverview } from './market-maker-metrics.js';
import { readAdminMarketMakerOperation } from './market-maker-operation.js';
import { enterMarketMakerProtection } from './market-maker-protection.js';
import { readMarketMakerRiskSnapshot } from './market-maker-risk.js';
import { readMarketMakerRuntime, requestMarketMakerRefresh } from './market-maker-runtime.js';
import { approveMarketMakerTrial } from './market-maker-trial.js';
import { trialRoom } from './market-maker-trial-risk.js';
import { readMarketTradingFacts, readPublicBookSnapshot } from './order-book.js';
import { readLiveBook } from './orders.js';
import { readPublicBestAsks } from './public-best-asks.js';
import {
  createOpenedMarket,
  createPosition,
  createUser,
  setReleaseSetting,
  setSupplyCapStandards,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import {
  cancelTestOrder,
  checkMarketStats,
  checkOrderInvariants,
  openOrderIntake,
  placeTestOrder,
  tradeOnce,
} from './test/orders.js';
import { clockTimestamp } from './tx-helpers.js';

const liquiditySettings = {
  budgetCoin: 10_000n,
  maxLossCoin: 5_000n,
  b: 10_000,
  levels: 3,
  quantity: 20,
  safetyTicks: 1,
};
const refusal = { kind: 'bot_risk_rejected', reason: 'loss_limit' };
const immediate = {
  side: 'buy',
  timeInForce: 'ioc',
  limitPriceCoin: 99,
  budgetCoin: null,
} as const;

it('distinguishes exhaustion from impossible or over-limit trial totals', () => {
  const book = { coin: 1_000n, invested: 1_000n, recovered: 0n, yesQty: 0, noQty: 0 };
  const room = (total: bigint) =>
    trialRoom(book, { total, net: 0n, start: 0, limit: 5, deadline: null, passed: false });
  expect(room(10n)).toBe(0);
  expect(room(9n)).toBeNull();
  expect(room(12n)).toBeNull();
});

describe.skipIf(!hasTestDb())('trial supply across fills and live orders (#420)', () => {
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
    await setReleaseSetting(t.db, {
      adminId,
      key: MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING.key,
      value: 5,
      status: 'test',
    });
  });
  async function risk(marketId: string) {
    const snapshot = await readMarketMakerRiskSnapshot(t.db, marketId);
    if (snapshot.kind !== 'ready') throw new Error(snapshot.reason);
    return snapshot;
  }
  async function startTrial(initialYes = 0) {
    const { market } = await createOpenedMarket(t.db, { m15Rules: true, liquiditySettings });
    const marketId = market.id;
    const { ownerId } = await risk(marketId);
    if (initialYes > 0) {
      await tradeOnce(t.db, marketId, { yesOwner: ownerId, noOwner: member, qty: initialYes });
    }
    const runtime = (await readMarketMakerRuntime(t.db, marketId))!;
    expect(
      await t.db.transaction((tx) =>
        enterMarketMakerProtection(tx, {
          marketId,
          controlGeneration: runtime.controlGeneration,
          liquidityVersion: runtime.lastConfigVersion,
          reason: 'directional_flow',
        }),
      ),
    ).toMatchObject({ outcome: 'entered' });
    const operation = () =>
      t.db.transaction(
        async (tx) => {
          const current = (await readMarketMakerRuntime(tx, marketId))!;
          const { operation } = await readAdminMarketMakerOperation(
            tx,
            market,
            current,
            await clockTimestamp(tx),
          );
          return operation;
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      );
    const protectedState = await operation();
    expect(protectedState?.state).toBe('protected');
    expect(protectedState?.incidentKey).toMatch(/^[a-f0-9]{64}$/);
    await t.db.transaction((tx) =>
      approveMarketMakerTrial(tx, {
        marketId,
        adminId,
        baseVersion: runtime.lastConfigVersion,
        baseControlGeneration: String(runtime.controlGeneration),
        incidentKey: protectedState!.incidentKey!,
        reason: '보호 상태와 재고 확인 후 시험 공급 승인',
      }),
    );
    const usage = async (filledQty: number, liveQty: number) => {
      expect(await operation()).toMatchObject({
        state: 'trial',
        trial: { limitQty: 5, filledQty, liveQty, remainingQty: 5 - filledQty - liveQty },
      });
      // The matcher subtracts live orders itself. The snapshot must not deduct them twice.
      expect(await risk(marketId)).toMatchObject({ trialRemainingQty: 5 - filledQty });
    };
    await usage(0, 0);
    return { marketId, bot: { ownerId, marketId }, usage, operation };
  }
  const cycle = (marketId: string) =>
    t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId }));
  async function invariants() {
    expect(await checkOrderInvariants(t.db)).toEqual([]);
    expect(await checkMarketStats(t.db)).toEqual([]);
  }

  it('uses one allowance on both sides, preserving a full reservation through repeat cycles', async () => {
    await setSupplyCapStandards(t.db, { adminId, increase: 20, decrease: 10 });
    const { marketId, bot, usage } = await startTrial();
    expect(await cycle(marketId)).toMatchObject({ outcome: 'ready' });
    const initial = (await risk(marketId)).liveOrders;
    expect(initial).toHaveLength(2);
    expect(initial).toContainEqual(expect.objectContaining({ outcome: 'YES', qty: 3 }));
    expect(initial).toContainEqual(expect.objectContaining({ outcome: 'NO', qty: 2 }));
    await usage(0, 5);
    await t.db.transaction((tx) => requestMarketMakerRefresh(tx, marketId));
    expect(await cycle(marketId)).toMatchObject({ outcome: 'ready', bookChanged: false });
    expect((await risk(marketId)).liveOrders).toEqual(initial);
    for (const outcome of ['YES', 'NO'] as const) {
      expect(await placeTestOrder(t.db, { ...bot, outcome, qty: 1, limitPriceCoin: 30 })).toEqual(
        refusal,
      );
    }
    await t.db.transaction(
      async (tx) => {
        const facts = (await readMarketTradingFacts(tx, marketId))!;
        const { book, risk } = await readPublicBookSnapshot(tx, marketId, facts.now);
        expect(risk?.trialRemainingQty).toBe(5);
        const depth = bookDepth(book, risk);
        expect(depth).toMatchObject([
          { outcome: 'YES', asks: [{ qty: 2 }], bids: [{ qty: 3 }] },
          { outcome: 'NO', asks: [{ qty: 3 }], bids: [{ qty: 2 }] },
        ]);
        expect((await readPublicBestAsks(tx, [marketId], facts.now)).get(marketId)).toEqual({
          yes: depth[0]!.bestAskCoin,
          no: depth[1]!.bestAskCoin,
        });
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    await invariants();
  });

  it('isolates impossible trial inventory in batch reads and blocks matching against it', async () => {
    const { marketId, bot } = await startTrial();
    const healthy = await startTrial();
    for (const id of [marketId, healthy.marketId]) {
      expect(await cycle(id)).toMatchObject({ outcome: 'ready' });
    }
    const ids = [marketId, healthy.marketId];
    const before = await readPublicBestAsks(t.db, ids);
    expect(before.size).toBe(2);
    const quotes = await readLiveBook(t.db, marketId);
    expect(quotes).toHaveLength(2);
    // Both trials began at neutral and no order has filled. A stray YES
    // passes the lock checks, but cannot be explained by the trial history.
    await createPosition(t.db, { marketId, userId: bot.ownerId, outcome: 'YES', qty: 1 });
    const damaged = { kind: 'inconsistent', marketId, reason: 'asset_validation' };
    expect(await readMarketMakerRiskSnapshot(t.db, marketId)).toEqual(damaged);
    expect(await readPublicBestAsks(t.db, ids)).toEqual(
      new Map([[healthy.marketId, before.get(healthy.marketId)]]),
    );
    const overview = await t.db.transaction((tx) => readMarketMakerMetricsOverview(tx), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
    expect(overview).toMatchObject({
      marketCount: '2',
      readyCount: '1',
      complete: false,
      missing: [damaged],
      totals: { investedCoin: String(liquiditySettings.budgetCoin) },
    });
    await expect(
      placeTestOrder(t.db, { ...immediate, marketId, ownerId: member, qty: 1 }),
    ).rejects.toThrow('Market maker risk snapshot is inconsistent: asset_validation');
    expect(await readLiveBook(t.db, marketId)).toEqual(quotes);
  });

  it('rejects a same-parity loss of two contracts after five YES fills instead of reusing one unit of approval', async () => {
    const { marketId, bot, usage } = await startTrial();
    await tradeOnce(t.db, marketId, { yesOwner: bot.ownerId, noOwner: member, qty: 5 });
    await usage(5, 0);
    expect(
      await placeTestOrder(t.db, { ...bot, outcome: 'NO', qty: 3, limitPriceCoin: 45 }),
    ).toMatchObject({ order: { status: 'open' } });
    expect((await readPublicBestAsks(t.db, [marketId])).has(marketId)).toBe(true);
    await t.asOwner(
      "UPDATE positions SET qty=3 WHERE market_id=$1 AND user_id=$2 AND outcome='YES'",
      [marketId, bot.ownerId],
    );
    // The unsigned formula would allow (5 + 3) / 2 = 4 used, but the
    // actual signed history is +5 YES, never +3.
    expect(await readMarketMakerRiskSnapshot(t.db, marketId)).toEqual({
      kind: 'inconsistent',
      marketId,
      reason: 'asset_validation',
    });
    expect((await readPublicBestAsks(t.db, [marketId])).has(marketId)).toBe(false);
    await expect(placeTestOrder(t.db, { ...bot, qty: 1, limitPriceCoin: 40 })).rejects.toThrow(
      'asset_validation',
    );
  });

  it.each(['YES', 'NO'] as const)(
    'keeps checking signed %s inventory after re-entry, allowing genuine reducing sales',
    async (outcome) => {
      const { marketId, bot, usage, operation } = await startTrial();
      await tradeOnce(t.db, marketId, {
        yesOwner: outcome === 'YES' ? bot.ownerId : member,
        noOwner: outcome === 'NO' ? bot.ownerId : member,
        qty: 5,
      });
      await usage(5, 0);
      const r = (await readMarketMakerRuntime(t.db, marketId))!;
      await t.db.transaction((tx) =>
        enterMarketMakerProtection(tx, {
          marketId,
          controlGeneration: r.controlGeneration,
          liquidityVersion: r.lastConfigVersion,
          reason: 'directional_flow',
        }),
      );
      const incident = await operation();
      expect(incident).toMatchObject({ state: 'protected', trialRequired: true });
      expect((await risk(marketId)).trialRemainingQty).toBeUndefined();
      const sale = { ...bot, outcome, side: 'sell' } as const;
      const buyer = { marketId, ownerId: member, outcome, qty: 1 };
      // One resting maker sale and one incoming maker sale. The remaining
      // ask still reduces the imbalance, despite the exhausted trial.
      await placeTestOrder(t.db, { ...sale, qty: 2, limitPriceCoin: 60 });
      await placeTestOrder(t.db, { ...buyer, limitPriceCoin: 60 });
      await placeTestOrder(t.db, { ...buyer, limitPriceCoin: 50 });
      await placeTestOrder(t.db, { ...sale, qty: 1, limitPriceCoin: 50 });
      expect(await risk(marketId)).toMatchObject({
        decreaseOnly: true,
        book: outcome === 'YES' ? { yesQty: 3 } : { noQty: 3 },
        liveOrders: [{ side: 'sell', outcome, qty: 1 }],
      });
      expect((await readPublicBestAsks(t.db, [marketId])).has(marketId)).toBe(true);
      await invariants();
      // Keep aggregate quantities, collateral and live locks intact. Only
      // the signed execution history exposes the unrecorded transfer.
      await t.asOwner(
        'UPDATE positions SET qty=qty+CASE WHEN user_id=$1 THEN -2 ELSE 2 END WHERE market_id=$2 AND outcome=$3 AND user_id IN ($1,$4)',
        [bot.ownerId, marketId, outcome, member],
      );
      await invariants();
      expect(await readMarketMakerRiskSnapshot(t.db, marketId)).toEqual({
        kind: 'inconsistent',
        marketId,
        reason: 'asset_validation',
      });
      expect((await readPublicBestAsks(t.db, [marketId])).has(marketId)).toBe(false);
      await expect(
        t.db.transaction((tx) =>
          approveMarketMakerTrial(tx, {
            marketId,
            adminId,
            baseVersion: r.lastConfigVersion,
            baseControlGeneration: String(r.controlGeneration),
            incidentKey: incident!.incidentKey!,
            reason: '재고 재확인',
          }),
        ),
      ).rejects.toMatchObject({ code: 'assets' });
    },
  );

  it('serializes competing maker placements and excludes unrelated human fills', async () => {
    const { marketId, bot, usage } = await startTrial();
    const bid = { ...bot, qty: 3, limitPriceCoin: 30 };
    const results = await Promise.all([
      placeTestOrder(t.db, { ...bid, outcome: 'YES' }),
      placeTestOrder(t.db, { ...bid, outcome: 'NO' }),
    ]);
    expect(results.map((r) => r.kind).sort()).toEqual(['bot_risk_rejected', 'placed']);
    expect(results).toContainEqual(refusal);
    await usage(0, 3);
    // The human pair at 50 cannot cross a maker bid at 30.
    await tradeOnce(t.db, marketId, { yesOwner: member, qty: 7 });
    await usage(0, 3);
    expect(await placeTestOrder(t.db, { ...bid, qty: 2 })).toMatchObject({
      order: { status: 'open' },
    });
    await usage(0, 5);
    await invariants();
  });

  it('releases just a cancelled remainder and charges a later fill only beyond neutral', async () => {
    const { marketId, bot, usage } = await startTrial();
    const placed = await placeTestOrder(t.db, { ...bot, qty: 5, limitPriceCoin: 45 });
    if (placed.kind !== 'placed') throw new Error('Expected the trial quote to rest');
    await usage(0, 5);
    expect(
      await placeTestOrder(t.db, {
        ...immediate,
        ownerId: member,
        marketId,
        outcome: 'NO',
        qty: 2,
      }),
    ).toMatchObject({ order: { filledQty: 2 } });
    await usage(2, 3);
    expect(await placeTestOrder(t.db, { ...bot, qty: 1 })).toEqual(refusal);
    expect(
      await cancelTestOrder(t.db, { ownerId: bot.ownerId, orderId: placed.order.id }),
    ).toMatchObject({ kind: 'cancelled' });
    await usage(2, 0);
    // Two YES contracts reduce to neutral. The remaining three use all the approval.
    const reverse = { ...bot, outcome: 'NO', limitPriceCoin: 44 } as const;
    expect(await placeTestOrder(t.db, { ...reverse, qty: 6 })).toEqual(refusal);
    expect(await placeTestOrder(t.db, { ...reverse, qty: 5 })).toMatchObject({
      order: { status: 'open' },
    });
    await usage(2, 3);
    const take = { ...immediate, outcome: 'YES', qty: 10 } as const;
    await t.db.transaction(
      async (tx) => {
        const facts = (await readMarketTradingFacts(tx, marketId))!;
        const { book, risk } = await readPublicBookSnapshot(tx, marketId, facts.now);
        expect(risk?.trialRemainingQty).toBe(3);
        expect(bookDepth(book, risk)[0]?.asks).toEqual([{ priceCoin: 56, qty: 5 }]);
        expect(quoteOrder(book, facts, take, null, risk)).toMatchObject({
          kind: 'quoted',
          figures: { filledQty: 5, filledAmountCoin: 280n },
        });
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    expect(await placeTestOrder(t.db, { ...take, ownerId: member, marketId })).toMatchObject({
      order: { filledQty: 5, filledAmountCoin: 280n },
    });
    await usage(5, 0);
    expect((await risk(marketId)).book).toMatchObject({ yesQty: 0, noQty: 3 });
    expect(await cycle(marketId)).toMatchObject({ outcome: 'ready' });
    expect((await risk(marketId)).liveOrders).toMatchObject([{ outcome: 'YES', qty: 3 }]);
    await usage(5, 0);
    expect(
      await placeTestOrder(t.db, { ...take, ownerId: member, marketId, outcome: 'NO' }),
    ).toMatchObject({
      order: { filledQty: 3 },
    });
    expect((await risk(marketId)).book).toMatchObject({ yesQty: 0, noQty: 0 });
    await usage(5, 0);
    expect(await cycle(marketId)).toMatchObject({ outcome: 'ready', orders: [] });
    expect(await readLiveBook(t.db, marketId)).toEqual([]);
    expect(await placeTestOrder(t.db, { ...bot, qty: 1 })).toEqual(refusal);
    await invariants();
  });

  it('excludes pre-approval inventory fills and rejects over-budget growth before any partial write', async () => {
    const { marketId, bot, usage } = await startTrial(2);
    const human = { marketId, ownerId: member };
    await placeTestOrder(t.db, { ...human, qty: 3, limitPriceCoin: 55 });
    await placeTestOrder(t.db, { ...human, qty: 5, limitPriceCoin: 54 });
    const before = await readLiveBook(t.db, marketId);
    // At 45, two reduce and one increases. At 46, only four more may fill.
    const buy = { ...bot, outcome: 'NO', limitPriceCoin: 99 } as const;
    expect(await placeTestOrder(t.db, { ...buy, budgetCoin: 365n })).toEqual(refusal);
    expect(await readLiveBook(t.db, marketId)).toEqual(before);
    await usage(0, 0);
    expect(await placeTestOrder(t.db, { ...buy, budgetCoin: 319n })).toMatchObject({
      order: { filledQty: 7, filledAmountCoin: 319n },
      fills: [
        { qty: 3, priceCoin: 45 },
        { qty: 4, priceCoin: 46 },
      ],
    });
    await usage(5, 0);
    expect(await placeTestOrder(t.db, { ...buy, budgetCoin: 46n })).toEqual(refusal);
    expect(await readLiveBook(t.db, marketId)).toMatchObject([{ remainingQty: 1 }]);
    await invariants();
  });
});
