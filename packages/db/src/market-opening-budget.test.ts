import {
  MARKET_MAKER_MAX_FUNDED_MARKETS_SETTING as count,
  MARKET_MAKER_MAX_ALLOCATED_COIN_SETTING as amount,
  MARKET_MAKER_LOSS_BUDGET_COIN_SETTING as loss,
} from '@buddha/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { findLedgerAccount } from './ledger.js';
import { readMarketOpeningBudget } from './market-maker-budget.js';
import { runMarketMakerCycle } from './market-maker-cycle.js';
import { openScheduledMarket } from './market-open.js';
import { adminAlerts, marketMakerLossBudgetEvents, markets } from './schema/index.js';
import {
  createOpenedMarket,
  createScheduledMarket,
  createUser,
  setReleaseSetting,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import {
  damageActualCoinForTest,
  fundTestTreasury,
  prepareMarketMakerOpening,
} from './test/ledger.js';
import { openOrderIntake } from './test/orders.js';
import { clockTimestamp, lockMarket } from './tx-helpers.js';

const readOnly = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;
const liquiditySettings = {
  budgetCoin: 10_000n,
  maxLossCoin: 5_000n,
  b: 10_000,
  levels: 3,
  quantity: 20,
  safetyTicks: 1,
};

describe.skipIf(!hasTestDb())('scheduled market funding preview (#429)', () => {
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
  });
  const preview = () => t.db.transaction((tx) => readMarketOpeningBudget(tx), readOnly);
  const decide = (key: string, value: number | null) =>
    setReleaseSetting(t.db, {
      adminId,
      key,
      value,
      status: value === null ? 'undecided' : 'proposal',
    });
  const scheduled = async () => {
    const { market } = await createScheduledMarket(t.db, { m15Rules: false, liquiditySettings });
    await prepareMarketMakerOpening(t.db, market.id);
    return () =>
      t.db.transaction(async (tx) => {
        await lockMarket(tx, market.id);
        const [row] = await tx
          .select()
          .from(markets)
          .where(eq(markets.id, market.id))
          .for('update');
        return openScheduledMarket(tx, {
          market: row!,
          now: await clockTimestamp(tx),
          actorId: null,
          source: 'job',
        });
      });
  };

  it('distinguishes missing settings, treasury damage and shortfall without reserving funds', async () => {
    const empty = await preview();
    expect(empty(null)).toEqual({
      requiredCoin: null,
      availableCoin: null,
      reason: 'liquidity_missing',
    });
    expect(empty(10_000n)).toEqual({
      requiredCoin: '10000',
      availableCoin: null,
      reason: 'treasury_missing',
    });
    await fundTestTreasury(t.db, 10_000n);
    const ready = await preview();
    expect(ready(null)).toEqual({
      requiredCoin: null,
      availableCoin: '10000',
      reason: 'liquidity_missing',
    });
    expect(ready(10_001n)).toEqual({
      requiredCoin: '10001',
      availableCoin: '10000',
      reason: 'treasury_insufficient',
    });
    // The same as-of balance is evaluated independently even for an entire seeded population.
    for (let i = 0; i < 547; i++) expect(ready(10_000n).reason).toBeNull();
    const treasury = await findLedgerAccount(t.db, { kind: 'treasury' });
    await damageActualCoinForTest(treasury!.id, 1n);
    expect((await preview())(10_000n)).toEqual({
      requiredCoin: '10000',
      availableCoin: null,
      reason: 'treasury_inconsistent',
    });
  });

  it('matches admission on unmarked funding, priority of caps and exact equality', async () => {
    await createOpenedMarket(t.db, { m15Rules: false, liquiditySettings });
    const open = await scheduled();
    await decide(count.key, 1);
    await decide(amount.key, 19_999);
    for (const reason of ['market_count_limit', 'allocation_limit']) {
      expect((await preview())(10_000n).reason).toBe(reason);
      expect(await open()).toMatchObject({ opened: false, reason });
      if (reason === 'market_count_limit') await decide(count.key, 2);
    }
    await decide(amount.key, 20_000);
    const ready = await preview();
    expect(ready(10_000n)).toEqual({ requiredCoin: '10000', availableCoin: '10000', reason: null });
    expect(await open()).toMatchObject({ opened: true });
    expect(ready(10_000n).reason).toBeNull();
    expect((await preview())(10_000n).reason).toBe('market_count_limit');
  });

  it('previews a loss stop without writing it and honors its disabled and latched states', async () => {
    await openOrderIntake(t.db, { adminId });
    const { market } = await createOpenedMarket(t.db, { m15Rules: false, liquiditySettings });
    await t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId: market.id }));
    const open = await scheduled();
    // The active orders reserve 960 Coin. The fixture sets the value without firing the
    // API's budget assessment, so the next real open is responsible for recording the stop.
    await decide(loss.key, 961);
    expect((await preview())(10_000n).reason).toBeNull();
    await decide(loss.key, 960);
    expect((await preview())(10_000n).reason).toBe('loss_budget');
    expect(await t.db.select().from(marketMakerLossBudgetEvents)).toEqual([]);
    expect(await t.db.select().from(adminAlerts)).toEqual([]);
    expect(await open()).toMatchObject({ opened: false, reason: 'loss_budget' });
    await decide(loss.key, null);
    expect((await preview())(10_000n).reason).toBeNull();
    await decide(loss.key, 961);
    expect((await preview())(10_000n).reason).toBe('loss_budget');
    expect(await t.db.select().from(marketMakerLossBudgetEvents)).toHaveLength(1);
  });

  it('fails closed when an active loss limit cannot be assessed', async () => {
    const { market } = await createOpenedMarket(t.db, { liquiditySettings });
    const open = await scheduled();
    const funds = await findLedgerAccount(t.db, {
      kind: 'market_maker_funds',
      marketId: market.id,
    });
    await damageActualCoinForTest(funds!.id, -1n);
    await decide(loss.key, 20_000);
    expect((await preview())(10_000n).reason).toBe('funds_inconsistent');
    expect(await open()).toMatchObject({
      opened: false,
      reason: 'market_maker_funds_inconsistent',
    });
    expect(await t.db.select().from(marketMakerLossBudgetEvents)).toEqual([]);
  });
});
