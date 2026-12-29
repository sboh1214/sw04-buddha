import { randomUUID } from 'node:crypto';
import {
  MARKET_MAKER_LOSS_BUDGET_COIN_SETTING as lossBudget,
  MARKET_MAKER_MAX_ALLOCATED_COIN_SETTING as allocationLimit,
  MARKET_MAKER_MAX_FUNDED_MARKETS_SETTING as fundingLimit,
  MARKET_MAKER_MAX_RESERVED_LOSS_COIN_SETTING as reservationLimit,
  adminMarketMakerMetricsListItemSchema,
  adminMarketMakerMetricsSchema,
  adminMarketMakerMetricsOverviewSchema,
} from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { marketMakerAccountId } from './account-types.js';
import { lockForOrder } from './contracts.js';
import { ensureLedgerAccount, findLedgerAccount } from './ledger.js';
import { checkMarketMakerBudget } from './market-maker-budget.js';
import { runMarketMakerCycle } from './market-maker-cycle.js';
import { reassessMarketMakerLossBudget } from './market-maker-loss-budget.js';
import { recallMarketMakerFunds } from './market-maker-recall.js';
import { marketMakerLossAssessment, otherReservedLoss } from './market-maker-reservation-total.js';
import * as liquidity from './market-liquidity.js';
import {
  marketMakerControlWindowOpen,
  readMarketMakerMetrics,
  readMarketMakerMetricsOverview,
  readMarketMakerMetricsPage,
} from './market-maker-metrics.js';
import { settleMarketPositions } from './market-settlement.js';
import { transitionMarket } from './market-transitions.js';
import { cancelOrder } from './order-cancel.js';
import { readLiveBook } from './orders.js';
import {
  adminAlerts,
  balances,
  ledgerAccounts,
  ledgerEntries,
  marketMakerLossBudgetEvents,
  markets,
  marketSettlementSteps,
  positions,
  profiles,
} from './schema/index.js';
import {
  createFill,
  createMarket,
  createMarketPause,
  createOpenedMarket,
  createMarketMakerAccount,
  createPosition,
  createUser,
  moveMarketToConfirmed,
  setReleaseSetting,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import {
  damageActualCoinForTest,
  fundMarketMakerFunds,
  fundTestTreasury,
  mintTestPairs,
  recordUnboundMarketMakerCapitalForTest,
} from './test/ledger.js';
import { applyTestControl, setBotQuoteTiming, testBudgetIncrease } from './test/market-maker.js';
import { createOrder, openOrderIntake, placeTestOrder } from './test/orders.js';
import { clockTimestamp } from './tx-helpers.js';

const SETTINGS = {
  budgetCoin: 10_000n,
  maxLossCoin: 1_000n,
  b: 100,
  quantity: 10,
  safetyTicks: 1,
};
const READ_ONLY = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

it('closes the control window exactly at the database deadline for open and paused bots', () => {
  const closeAt = new Date('2026-12-16T01:00:00Z');
  const before = new Date(closeAt.getTime() - 1);
  for (const status of ['open', 'paused'] as const) {
    expect(marketMakerControlWindowOpen({ status, closeAt }, before)).toBe(true);
    expect(marketMakerControlWindowOpen({ status, closeAt }, closeAt)).toBe(false);
  }
  expect(marketMakerControlWindowOpen({ status: 'closed', closeAt }, before)).toBe(false);
});

describe.skipIf(!hasTestDb())('current market maker metrics (#182)', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
  });
  const detail = (id: string) =>
    t.db.transaction((tx) => readMarketMakerMetrics(tx, id), READ_ONLY);
  const overview = () => t.db.transaction((tx) => readMarketMakerMetricsOverview(tx), READ_ONLY);
  const page = (cursor?: string, limit = 1) =>
    t.db.transaction((tx) => readMarketMakerMetricsPage(tx, { cursor, limit }), READ_ONLY);
  const funds = (marketId: string) => ({ kind: 'market_maker_funds' as const, marketId });
  async function configured() {
    const adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    return { market: await createMarket(t.db, { createdBy: adminId }), adminId };
  }
  /** A market whose open funded its bot: the metrics' page and totals list only these. */
  async function opened(budgetCoin = 1_000n) {
    const adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    const maxLossCoin = budgetCoin < SETTINGS.maxLossCoin ? budgetCoin : SETTINGS.maxLossCoin;
    const { market } = await createOpenedMarket(t.db, {
      liquiditySettings: { ...SETTINGS, budgetCoin, maxLossCoin },
    });
    return { market, adminId, owner: (await marketMakerAccountId(t.db))! };
  }
  async function ready(id: string) {
    const result = await detail(id);
    expect(result?.risk.kind).toBe('ready');
    if (!result || result.risk.kind !== 'ready') throw new Error('Expected ready metrics');
    expect(adminMarketMakerMetricsSchema.parse(result)).toEqual(result);
    return { ...result, risk: result.risk };
  }
  async function recallCapital(marketId: string, amountCoin: bigint) {
    // Explicit capital with no recall record: test the reader's inputs, not the recall executor.
    return recordUnboundMarketMakerCapitalForTest({
      type: 'BOT_RECALL',
      from: funds(marketId),
      to: { kind: 'treasury' },
      marketId,
      amountCoin,
      refType: 'market',
      refId: marketId,
      idempotencyKey: randomUUID(),
    });
  }
  async function economicRows() {
    return {
      accounts: await t.db.select().from(ledgerAccounts).orderBy(ledgerAccounts.id),
      money: await t.db.select().from(balances).orderBy(balances.accountId),
      entries: await t.db.select().from(ledgerEntries).orderBy(ledgerEntries.id),
      holdings: await t.db
        .select()
        .from(positions)
        .orderBy(positions.marketId, positions.userId, positions.outcome),
    };
  }
  async function paid(result: 'YES' | 'NO' | 'VOID') {
    const fixture = await opened();
    const { owner } = fixture;
    const human = (await createUser(t.db, { balanceCoin: 1_000n })).user.id;
    await mintTestPairs(t.db, {
      marketId: fixture.market.id,
      yesHolderId: owner,
      noHolderId: human,
      qty: 2,
      yesPriceCoin: 40,
    });
    await moveMarketToConfirmed(t.db, fixture.market.id, { result });
    return { ...fixture, human };
  }

  it('does not invent configuration, accounts, stages or top N during a read', async () => {
    const market = await createMarket(t.db, { status: 'draft' });
    const before = await economicRows();
    expect(await detail(randomUUID())).toBeNull();
    expect(await detail(market.id)).toMatchObject({
      risk: { kind: 'unavailable', reason: 'missing_market_maker' },
      stageLimits: null,
      lastFill: null,
      concentration: {
        setting: { status: 'undecided', value: null },
        YES: { totalQty: '0', topQty: null, topShareBp: null, holders: null },
      },
    });
    const amount = { used: '0', complete: true, cap: null, status: 'undecided' };
    expect(await overview()).toMatchObject({
      marketCount: '0',
      readyCount: '0',
      complete: true,
      treasury: { status: 'uninitialized' },
      totals: { investedCoin: '0', fundsCoin: '0' },
      limits: {
        fundedMarkets: amount,
        allocatedCoin: amount,
        reservedLossCoin: amount,
        lossBudgetCoin: {
          ...amount,
          realizedCoin: '0',
          reservedCoin: '0',
          stopped: false,
          stoppedBudgetCoin: null,
        },
      },
    });
    expect(await economicRows()).toEqual(before);
  });

  it('gives the last fill’s id past the safe integer limit digit for digit', async () => {
    const { market, owner } = await opened();
    // It rounds to 9007199254740992 as a number.
    const id = '9007199254740993';
    await t.asOwner(`SELECT setval(pg_get_serial_sequence('fills', 'id'), ${id}, false)`);
    const fill = await createFill(t.db, {
      marketId: market.id,
      makerId: owner,
      amountCoin: 100n,
      qty: 2,
    });
    expect((await detail(market.id))?.lastFill).toEqual({ id, at: fill.createdAt.toISOString() });
  });

  it('shows locked assets once, adversarial reservations and every converted bot/human depth level', async () => {
    const { market, adminId, owner } = await opened();
    await setReleaseSetting(t.db, {
      adminId,
      key: 'market_maker.reduce_at_bp',
      status: 'undecided',
      value: null,
    });
    const person = (await createUser(t.db, { balanceCoin: 1_000n })).user.id;
    await mintTestPairs(t.db, {
      marketId: market.id,
      yesHolderId: owner,
      noHolderId: person,
      qty: 5,
      yesPriceCoin: 40,
    });
    await mintTestPairs(t.db, {
      marketId: market.id,
      yesHolderId: person,
      noHolderId: owner,
      qty: 3,
      yesPriceCoin: 60,
    });
    await createOrder(t.db, {
      marketId: market.id,
      userId: owner,
      outcome: 'NO',
      qty: 4,
      filledQty: 1,
      status: 'partially_filled',
      limitPriceCoin: 20,
    });
    await createOrder(t.db, {
      marketId: market.id,
      userId: owner,
      side: 'sell',
      outcome: 'YES',
      qty: 2,
      limitPriceCoin: 80,
    });
    await t.db.transaction(async (tx) => {
      await lockForOrder(tx, {
        marketId: market.id,
        ownerId: owner,
        lock: { kind: 'coin', amountCoin: 60n },
      });
      await lockForOrder(tx, {
        marketId: market.id,
        ownerId: owner,
        lock: { kind: 'contracts', outcome: 'YES', qty: 2 },
      });
    });
    await createOrder(t.db, { marketId: market.id, userId: person, qty: 100, limitPriceCoin: 50 });
    await createOrder(t.db, { marketId: market.id, userId: person, qty: 11, limitPriceCoin: 1 });
    await createOrder(t.db, { marketId: market.id, userId: person, qty: 17, status: 'cancelled' });
    const before = await economicRows();
    const current = await ready(market.id);
    expect(current.risk).toMatchObject({
      assets: {
        coin: '680',
        availableCoin: '620',
        lockedCoin: '60',
        yesQty: '5',
        noQty: '3',
        yesLockedQty: '2',
      },
      capital: { investedCoin: '1000', recoveredCoin: '0' },
      pnl: {
        kind: 'scenarios',
        holdings: { YES: '180', NO: '-20', VOID: '80' },
        reserved: { YES: '80', NO: '-20', VOID: '80' },
      },
      worstLossCoin: '20',
      reservedWorstLossCoin: '20',
      utilizationBp: '200',
      stage: null,
      stageStatus: 'undecided',
    });
    expect(current.depth.bot.YES.asks).toEqual([{ priceCoin: 80, qty: '5' }]);
    expect(current.depth.bot.NO.bids).toEqual([{ priceCoin: 20, qty: '3' }]);
    // Count the two real bot remainders once. Other owners, fills and
    // the counter-contract representation cannot add a second order.
    expect((await page()).data[0]?.botOrders).toEqual({ count: '2', remainingQty: '5' });
    expect(current.depth.human.YES.bids).toEqual([
      { priceCoin: 50, qty: '100' },
      { priceCoin: 1, qty: '11' },
    ]);
    expect(current.depth.human.NO.asks).toEqual([
      { priceCoin: 50, qty: '100' },
      { priceCoin: 99, qty: '11' },
    ]);
    expect(await economicRows()).toEqual(before);
    for (const [key, value] of [
      ['market_maker.reduce_at_bp', 100],
      ['market_maker.halt_at_bp', 200],
      ['market_maker.reduce_ratio_bp', 5000],
    ] as const)
      await setReleaseSetting(t.db, { adminId, key, status: 'test', value });
    expect((await ready(market.id)).risk).toMatchObject({ stage: 'halt', stageStatus: 'ready' });
    await setReleaseSetting(t.db, {
      adminId,
      key: 'market_maker.reduce_at_bp',
      status: 'test',
      value: 201,
    });
    expect((await ready(market.id)).risk).toMatchObject({
      stage: null,
      stageStatus: 'invalid',
      worstLossCoin: '20',
    });
  });

  describe('planned risk and the stage (#412)', () => {
    // 20 × 48 per direction → 960 Coin worst loss before any reduction, or 80% of L.
    const settings = { ...SETTINGS, quantity: 20, b: 100_000, maxLossCoin: 1_200n };
    const open = async (budgetCoin = settings.budgetCoin) =>
      (await createOpenedMarket(t.db, { liquiditySettings: { ...settings, budgetCoin } })).market
        .id;

    it('shares one liquidity read between risk, stage and operation per market', async () => {
      const ids = [await open(), await open()];
      const config = vi.spyOn(liquidity, 'readMarketMakerConfig');
      try {
        const one = await ready(ids[0]!);
        expect(one.risk.plannedWorstLossCoin).toBe('960');
        expect(one.stageLimits).toEqual({ reduceAtBp: 7_000, haltAtBp: 9_000 });
        expect(config).toHaveBeenCalledTimes(1);
        config.mockClear();
        const { data } = await page(undefined, 100);
        expect(data).toHaveLength(2);
        expect(data.find((row) => row.marketId === ids[0])).toMatchObject({
          operation: { state: null, trialRequired: false },
          operationControlGeneration: '1',
          botOrders: { count: '0', remainingQty: '0' },
          stageLimits: one.stageLimits,
        });
        expect(config.mock.calls.map(([, id]) => id).sort()).toEqual([...ids].sort());
      } finally {
        config.mockRestore();
      }
    });

    it('uses the unreduced ladder even after a real cycle while totals and utilization track the actual book', async () => {
      const adminId = (await createUser(t.db, { role: 'admin' })).user.id;
      await openOrderIntake(t.db, { adminId });
      const id = await open();
      const before = await economicRows();
      const projected = (await ready(id)).risk;
      expect(projected).toMatchObject({
        stage: 'reduce',
        plannedWorstLossCoin: '960',
        worstLossCoin: '0',
        reservedWorstLossCoin: '0',
      });
      const first = (await page()).data[0]!;
      expect(adminMarketMakerMetricsListItemSchema.parse(first).risk).toEqual(projected);
      expect((await overview()).totals.reservedWorstLossCoin).toBe('0');
      expect(await economicRows()).toEqual(before);
      const run = await t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId: id }));
      expect(run.outcome).toBe('ready');
      const after = await ready(id);
      expect(after.depth.bot.YES.bids).toEqual([{ priceCoin: 48, qty: '10' }]);
      expect(after.risk).toMatchObject({
        worstLossCoin: '0',
        reservedWorstLossCoin: '480',
        utilizationBp: '0',
        plannedWorstLossCoin: '960',
        stage: 'reduce',
      });
      expect((await overview()).totals.reservedWorstLossCoin).toBe('480');
    });
    it('projects no plan while trading is paused or two settings contradict each other', async () => {
      const adminId = (await createUser(t.db, { role: 'admin' })).user.id;
      const paused = await open();
      await createMarketPause(t.db, { marketId: paused, by: adminId, reason: 'basis_change' });
      expect((await ready(paused)).risk).toMatchObject({
        stage: null,
        stageStatus: 'ready',
        plannedWorstLossCoin: null,
      });
      const id = await open();
      await setReleaseSetting(t.db, {
        adminId,
        key: 'market_maker.reduce_at_bp',
        value: 9500,
        status: 'test',
      });
      const invalid = await ready(id);
      expect(invalid.risk).toMatchObject({
        stage: null,
        stageStatus: 'invalid',
        plannedWorstLossCoin: null,
      });
      expect(invalid.stageLimits).toBeNull();
    });
    it('projects only unlocked pair burns and leaves the original assets and reservations unchanged', async () => {
      const marketId = await open(1_200n);
      const owner = await createMarketMakerAccount(t.db);
      const human = (await createUser(t.db, { balanceCoin: 1_200n })).user.id;
      await mintTestPairs(t.db, { marketId, yesHolderId: owner, noHolderId: human, qty: 12 });
      await mintTestPairs(t.db, { marketId, yesHolderId: human, noHolderId: owner, qty: 12 });
      expect((await ready(marketId)).risk).toMatchObject({
        plannedWorstLossCoin: '960',
        stage: 'reduce',
        assets: { coin: '0', yesQty: '12', noQty: '12' },
      });
      await createOrder(t.db, {
        marketId,
        userId: owner,
        outcome: 'YES',
        side: 'sell',
        qty: 6,
        limitPriceCoin: 50,
      });
      await t.db.transaction((tx) =>
        lockForOrder(tx, {
          marketId,
          ownerId: owner,
          lock: { kind: 'contracts', outcome: 'YES', qty: 6 },
        }),
      );
      const before = await economicRows();
      expect((await ready(marketId)).risk).toMatchObject({
        plannedWorstLossCoin: '576',
        stage: 'normal',
        reservedWorstLossCoin: '300',
        assets: { coin: '0', yesQty: '12', noQty: '12', yesLockedQty: '6' },
      });
      expect(await economicRows()).toEqual(before);
    });
    it('leaves an elapsed quote out of the best quotes while its lock stays in the metrics', async () => {
      const adminId = (await createUser(t.db, { role: 'admin' })).user.id;
      await openOrderIntake(t.db, { adminId });
      const marketId = await open();
      await setBotQuoteTiming(t.db, adminId, 2);
      const ownerId = (await marketMakerAccountId(t.db))!;
      const quote = await placeTestOrder(t.db, { marketId, ownerId, qty: 17, limitPriceCoin: 70 });
      if (quote.kind !== 'placed' || !quote.order.expiresAt) throw new Error(quote.kind);
      const live = await ready(marketId);
      expect(live.risk).toMatchObject({ reservedWorstLossCoin: '1190' });
      expect(live.bestQuotes.YES.bid).toEqual({ priceCoin: 70, qty: '17' });
      await t.db.execute(
        sql`SELECT pg_sleep_until(${quote.order.expiresAt.toISOString()}::timestamptz)`,
      );
      const before = await economicRows();
      const elapsed = await ready(marketId);
      expect(elapsed.risk).toMatchObject({
        plannedWorstLossCoin: '960',
        stage: 'reduce',
        reservedWorstLossCoin: '1190',
        assets: { lockedCoin: '1190' },
      });
      expect(elapsed.bestQuotes.YES).toEqual({ bid: null, ask: null });
      expect(await economicRows()).toEqual(before);
    });
  });

  it('keeps human locked holdings and nullable identities in concentration, excluding bot and retired quantities', async () => {
    const { market, adminId } = await configured();
    const owner = await fundMarketMakerFunds(t.db, market.id, 100n);
    const a = (await createUser(t.db)).user.id;
    const b = (await createUser(t.db)).user.id;
    const c = (await createUser(t.db)).user.id;
    await createPosition(t.db, {
      marketId: market.id,
      userId: a,
      outcome: 'YES',
      qty: 7,
      lockedQty: 3,
    });
    await createPosition(t.db, { marketId: market.id, userId: b, outcome: 'YES', qty: 3 });
    await createPosition(t.db, {
      marketId: market.id,
      userId: c,
      outcome: 'YES',
      qty: 20,
      settled: true,
    });
    await createPosition(t.db, { marketId: market.id, userId: owner, outcome: 'YES', qty: 99 });
    expect((await detail(market.id))!.concentration.YES).toEqual({
      totalQty: '10',
      topQty: null,
      topShareBp: null,
      holders: null,
    });
    await setReleaseSetting(t.db, {
      adminId,
      key: 'market_maker.concentration_top_n',
      status: 'test',
      value: 1,
    });
    const current = (await detail(market.id))!;
    expect(current.concentration.YES).toMatchObject({
      totalQty: '10',
      topQty: '7',
      topShareBp: '7000',
      holders: [{ userId: a, qty: '7', shareBp: '7000' }],
    });
    expect(Object.keys(current.concentration.YES.holders![0]!).sort()).toEqual([
      'nickname',
      'qty',
      'shareBp',
      'userId',
    ]);
    expect(current.concentration.NO).toEqual({
      totalQty: '0',
      topQty: '0',
      topShareBp: null,
      holders: [],
    });
    // Missing historical profile cannot silently remove its still-recorded holding.
    await t.db.delete(profiles).where(eq(profiles.userId, a));
    expect((await detail(market.id))!.concentration.YES.holders![0]).toMatchObject({
      userId: a,
      nickname: null,
      qty: '7',
    });
  });

  it.each(['YES', 'NO', 'VOID'] as const)(
    'uses the committed coin step for actual %s profit even before SETTLED',
    async (result) => {
      const { market } = await paid(result);
      expect((await ready(market.id)).risk.pnl.kind).toBe('scenarios');
      await t.db.transaction(async (tx) => {
        await settleMarketPositions(tx, market.id);
        await tx.insert(marketSettlementSteps).values({
          marketId: market.id,
          step: 'coin',
          status: 'done',
          completedAt: await clockTimestamp(tx),
        });
      });
      const current = await ready(market.id);
      expect(current.status).toBe('settling');
      expect(current.risk.assets.yesQty).toBe('0');
      expect(current.risk.pnl).toEqual({
        kind: 'actual',
        reason: 'paid',
        result,
        amountCoin: result === 'YES' ? '120' : result === 'NO' ? '-80' : '20',
      });
    },
  );

  it('does not call a broken done marker or cancelled leftover holdings actual profit', async () => {
    const { market } = await paid('YES');
    await t.db
      .insert(marketSettlementSteps)
      .values({ marketId: market.id, step: 'coin', status: 'done', completedAt: new Date() });
    expect((await detail(market.id))!.risk).toEqual({
      kind: 'inconsistent',
      reason: 'settlement_books',
    });
    const other = await configured();
    const owner = await fundMarketMakerFunds(t.db, other.market.id, 100n);
    await t.db.update(markets).set({ status: 'cancelled' }).where(eq(markets.id, other.market.id));
    expect((await ready(other.market.id)).risk.pnl).toEqual({
      kind: 'actual',
      reason: 'cancelled',
      result: null,
      amountCoin: '0',
    });
    await createPosition(t.db, {
      marketId: other.market.id,
      userId: owner,
      outcome: 'YES',
      qty: 1,
    });
    expect((await detail(other.market.id))!.risk).toEqual({
      kind: 'inconsistent',
      reason: 'cancelled_books',
    });
  });

  it('sums loss without offsetting gains and separates full-domain totals from paginated damaged and recalled rows', async () => {
    const winning = await paid('YES');
    await t.db.transaction(async (tx) => {
      await settleMarketPositions(tx, winning.market.id);
      await tx.insert(marketSettlementSteps).values({
        marketId: winning.market.id,
        step: 'coin',
        status: 'done',
        completedAt: await clockTimestamp(tx),
      });
    });
    const losing = await paid('NO'); // unpaid: 80 Coin is at risk
    const damaged = (await opened(40n)).market; // must remain visible
    await damageActualCoinForTest((await findLedgerAccount(t.db, funds(damaged.id)))!.id, 1n);
    const empty = await configured();
    await createMarketMakerAccount(t.db);
    await t.db.transaction((tx) => ensureLedgerAccount(tx, funds(empty.market.id)));
    await recallCapital(winning.market.id, 1_120n);
    const all = await overview();
    expect(adminMarketMakerMetricsOverviewSchema.parse(all)).toEqual(all);
    expect(all).toMatchObject({
      marketCount: '3',
      readyCount: '2',
      complete: false,
      totals: {
        worstLossCoin: '80',
        maxLossCoin: '2000',
        investedCoin: '2000',
        recoveredCoin: '1120',
        fundsCoin: '920',
      },
      missing: [{ marketId: damaged.id, kind: 'inconsistent', reason: 'coin_gap' }],
    });
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const result = await page(cursor);
      expect(result.data).toHaveLength(1);
      seen.push(result.data[0]!.marketId);
      cursor = result.meta.nextCursor ?? undefined;
    } while (cursor);
    expect(seen.sort()).toEqual([winning.market.id, losing.market.id, damaged.id].sort());
    expect((await page('bad cursor')).data.map((x) => x.marketId)).toEqual(
      (await page()).data.map((x) => x.marketId),
    );
    expect((await ready(winning.market.id)).risk.pnl).toMatchObject({
      kind: 'actual',
      amountCoin: '120',
    });
  });

  it('uses admission scopes across paused and recalled markets without changing exposure or stopping funding (#428)', async () => {
    const adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    const member = (await createUser(t.db, { balanceCoin: 1000n })).user.id;
    await openOrderIntake(t.db, { adminId });
    // A paid loss of 120 still occupies a slot until the recall commits.
    const { market: lost, owner: ownerId } = await opened(200n);
    const terminal = lost.id;
    await mintTestPairs(t.db, {
      marketId: terminal,
      yesHolderId: ownerId,
      noHolderId: member,
      qty: 2,
      yesPriceCoin: 60,
    });
    await moveMarketToConfirmed(t.db, terminal, { result: 'NO' });
    await t.db.transaction(async (tx) => {
      await settleMarketPositions(tx, terminal);
      const at = await clockTimestamp(tx);
      await tx
        .update(marketSettlementSteps)
        .set({ status: 'done', attempts: 1, completedAt: at })
        .where(eq(marketSettlementSteps.marketId, terminal));
      await transitionMarket(tx, {
        marketId: terminal,
        from: 'settling',
        to: 'settled',
        type: 'finalized',
        actorId: null,
        at,
        set: { settledAt: at },
      });
    });
    // No reservation cache. The increase adds capital, never another slot. The held YES risks 80.
    const paused = (await opened(200n)).market.id;
    await fundTestTreasury(t.db, 100n);
    await applyTestControl(t.db, {
      marketId: paused,
      adminId,
      change: testBudgetIncrease('100'),
    });
    await mintTestPairs(t.db, {
      marketId: paused,
      yesHolderId: ownerId,
      noHolderId: member,
      qty: 2,
      yesPriceCoin: 40,
    });
    await createMarketPause(t.db, { marketId: paused, by: adminId, reason: 'basis_change' });
    // Actual outstanding bids reserve 20 × 48 = 960 in the open market.
    const { market } = await createOpenedMarket(t.db, {
      liquiditySettings: { ...SETTINGS, b: 10_000, quantity: 20, maxLossCoin: 5000n },
    });
    await t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId: market.id }));
    expect((await overview()).limits).toMatchObject({
      fundedMarkets: { used: '3' },
      allocatedCoin: { used: '10500' },
      reservedLossCoin: { used: '1160', complete: true },
      lossBudgetCoin: { used: '1160', realizedCoin: '120', reservedCoin: '1040', complete: true },
    });
    await t.db.transaction((tx) => recallMarketMakerFunds(tx, { marketId: terminal }));
    for (const [key, value, status] of [
      [fundingLimit.key, 2, 'proposal'],
      [allocationLimit.key, 10_300, 'test'],
      [reservationLimit.key, 1_040, 'approved'],
      [lossBudget.key, 1_160, 'test'],
    ] as const)
      await setReleaseSetting(t.db, { adminId, key, value, status });
    const before = await economicRows();
    const all = await overview();
    expect(all.marketCount).toBe('3');
    expect(all.limits).toEqual({
      fundedMarkets: { used: '2', cap: '2', complete: true, status: 'proposal' },
      allocatedCoin: { used: '10300', cap: '10300', complete: true, status: 'test' },
      reservedLossCoin: { used: '1040', cap: '1040', complete: true, status: 'approved' },
      lossBudgetCoin: {
        used: '1160',
        cap: '1160',
        complete: true,
        status: 'test',
        realizedCoin: '120',
        reservedCoin: '1040',
        stopped: false,
        stoppedBudgetCoin: null,
      },
    });
    expect(await economicRows()).toEqual(before);
    expect(await t.db.select().from(marketMakerLossBudgetEvents)).toEqual([]);
    expect(await t.db.select().from(adminAlerts)).toEqual([]);
    await t.db.transaction(async (tx) => {
      expect(await checkMarketMakerBudget(tx, 'initial', 1n)).toBe('market_count_limit');
      expect(await checkMarketMakerBudget(tx, 'increase', 1n)).toBe('allocation_limit');
      expect(await otherReservedLoss(tx, market.id, ownerId)).toBe(80n);
      expect(await marketMakerLossAssessment(tx)).toEqual({
        complete: true,
        realized: 120n,
        reserved: 1040n,
      });
    });
    // Only the writer latches the stop. A subsequent decrease and
    // unsetting the key must leave the stopped amount visible.
    expect(await t.db.transaction((tx) => reassessMarketMakerLossBudget(tx))).toBe(0n);
    await t.db.transaction(async (tx) => {
      for (const order of await readLiveBook(tx, market.id))
        await cancelOrder(tx, { ownerId, orderId: order.id, reason: 'by_owner' });
    });
    await setReleaseSetting(t.db, {
      adminId,
      key: lossBudget.key,
      status: 'undecided',
      value: null,
    });
    expect((await overview()).limits.lossBudgetCoin).toEqual({
      used: '200',
      cap: null,
      status: 'undecided',
      complete: true,
      realizedCoin: '120',
      reservedCoin: '80',
      stopped: true,
      stoppedBudgetCoin: '1160',
    });
    expect(await t.db.select().from(marketMakerLossBudgetEvents)).toHaveLength(1);
  });

  it('keeps unavailable assets separate from damaged assets and never hides a bad market in a full total', async () => {
    const { market } = await opened(100n);
    const account = (await findLedgerAccount(t.db, funds(market.id)))!;
    await damageActualCoinForTest(account.id, 1n);
    expect((await detail(market.id))!.risk).toEqual({ kind: 'inconsistent', reason: 'coin_gap' });
    expect(await overview()).toMatchObject({
      marketCount: '1',
      readyCount: '0',
      complete: false,
      totals: { worstLossCoin: '0', fundsCoin: '0' },
      limits: {
        fundedMarkets: { used: '1', complete: true },
        allocatedCoin: { used: '100', complete: true },
        reservedLossCoin: { used: '0', complete: false },
        lossBudgetCoin: { used: '0', complete: false },
      },
      missing: [{ marketId: market.id, kind: 'inconsistent', reason: 'coin_gap' }],
    });
  });

  it('does not block a market writer and holds one read-only snapshot across a capital commit', async () => {
    const { market, adminId } = await opened(100n);
    await fundTestTreasury(t.db, 25n);
    const holder = await t.db.$client.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT pg_advisory_xact_lock(hashtext($1::uuid::text))', [market.id]);
      await holder.query(
        "SELECT pg_advisory_xact_lock(hashtext('buddha:market-maker-reservations'))",
      );
      await t.db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL statement_timeout = '1000ms'`);
        expect((await readMarketMakerMetrics(tx, market.id))!.risk.kind).toBe('ready');
        expect((await readMarketMakerMetricsOverview(tx)).limits.allocatedCoin.used).toBe('100');
      }, READ_ONLY);
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
    const [first, second] = await t.db.transaction(async (tx) => {
      const first = await readMarketMakerMetrics(tx, market.id);
      const limits = (await readMarketMakerMetricsOverview(tx)).limits;
      await applyTestControl(t.db, {
        marketId: market.id,
        adminId,
        change: testBudgetIncrease('25'),
      });
      expect((await readMarketMakerMetricsOverview(tx)).limits).toEqual(limits);
      return [first, await readMarketMakerMetrics(tx, market.id)];
    }, READ_ONLY);
    expect(second!.risk).toEqual(first!.risk);
    expect((await overview()).limits.allocatedCoin.used).toBe('125');
    expect((await ready(market.id)).risk).toMatchObject({
      assets: { coin: '125' },
      capital: { investedCoin: '125' },
    });
  });

  it('keeps cumulative capital wire values exact above the JSON safe-integer range', async () => {
    const { market } = await configured();
    const part = 999_999_999_999_999n;
    for (let i = 0; i < 10; i++) {
      await fundMarketMakerFunds(t.db, market.id, part);
      await recallCapital(market.id, part);
    }
    const current = await ready(market.id);
    expect(current.risk.capital).toEqual({
      investedCoin: String(part * 10n),
      recoveredCoin: String(part * 10n),
    });
  });
});
