import { randomUUID } from 'node:crypto';
import { readMarketMakerMetrics } from './market-maker-metrics.js';
import { approveMarketMakerTrial } from './market-maker-trial.js';
import {
  MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING,
  MARKET_MAKER_PROTECTION_SETTINGS as settings,
} from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  checkMarketMakerProtection,
  marketMakerProtectionCandidates,
} from './market-maker-protection-signals.js';
import { readMarketMakerRiskSnapshot } from './market-maker-risk.js';
import { readMarketMakerRuntime } from './market-maker-runtime.js';
import { placeOrder } from './orders.js';
import {
  marketMakerLossWindows as windows,
  marketMakerProtectionEvents as events,
} from './schema/index.js';
import { createOpenedMarket, createUser, setReleaseSetting } from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { checkOrderInvariants, openOrderIntake, placeTestOrder } from './test/orders.js';
import { clockTimestamp } from './tx-helpers.js';

describe.skipIf(!hasTestDb())('real-time holdings loss window (#419)', () => {
  let t: TestDb;
  let adminId: string;
  let member: string;
  let bot: string;
  let marketId: string;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  const set = (key: string, value: number | null) =>
    setReleaseSetting(t.db, { adminId, key, value, status: value === null ? 'undecided' : 'test' });
  beforeEach(async () => {
    await t.reset();
    adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    member = (await createUser(t.db, { balanceCoin: 100_000n })).user.id;
    await openOrderIntake(t.db, { adminId });
    await set(MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING.key, 5);
    await set(settings.lossCoin.key, 3500);
    await set(settings.holdSeconds.key, 3);
    const { market } = await createOpenedMarket(t.db, {
      m15Rules: true,
      liquiditySettings: {
        budgetCoin: 10_000n,
        maxLossCoin: 5000n,
        b: 10000,
        levels: 3,
        quantity: 20,
        safetyTicks: 1,
      },
    });
    marketId = market.id;
    const snapshot = await readMarketMakerRiskSnapshot(t.db, marketId);
    if (snapshot.kind !== 'ready') throw new Error(snapshot.reason);
    bot = snapshot.ownerId;
  });
  const pending = async () => (await t.db.select().from(windows))[0];
  const check = () => checkMarketMakerProtection(t.db, marketId);
  const candidates = (at: Date) => marketMakerProtectionCandidates(t.db, [marketId], at);
  async function fill(outcome: 'YES' | 'NO', qty: number) {
    const order = { marketId, qty, limitPriceCoin: 50 };
    await placeTestOrder(t.db, { ...order, ownerId: bot, outcome });
    const result = await placeTestOrder(t.db, {
      ...order,
      ownerId: member,
      outcome: outcome === 'YES' ? 'NO' : 'YES',
    });
    if (result.kind !== 'placed' || result.fills.length !== 1)
      throw new Error('expected one maker fill');
    return result.fills[0]!.createdAt;
  }
  // Only age the test's transient observation, never a fill or ledger row.
  const mature = () =>
    t.db
      .update(windows)
      .set({ aboveSince: sql`clock_timestamp() - interval '3 seconds'` })
      .where(eq(windows.marketId, marketId));

  it('starts at 3,500 held Coin, keeps the first instant and commits once after a missed tick', async () => {
    await fill('YES', 69);
    expect(await pending()).toBeUndefined();
    const first = await fill('YES', 1);
    expect((await pending())?.aboveSince).toEqual(first);
    await fill('YES', 1);
    expect((await pending())?.aboveSince).toEqual(first);
    expect(await candidates(new Date(first.getTime() + 2999))).toEqual([]);
    expect(await candidates(new Date(first.getTime() + 3000))).toEqual([marketId]);
    await mature();
    const prior = (await readMarketMakerRuntime(t.db, marketId))!;
    const results = await Promise.all([check(), check()]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await readMarketMakerRuntime(t.db, marketId))?.generation).toBe(prior.generation + 1n);
    expect(await t.db.select().from(events)).toMatchObject([
      { reason: 'cumulative_risk', marketId },
    ]);
    expect(await pending()).toBeUndefined();
    expect(await candidates(await clockTimestamp(t.db))).toEqual([]);
  });
  it('requires a fresh crossing after an approval at 3,600 and selects the trial on the next tick (#420)', async () => {
    await fill('YES', 72);
    await mature();
    expect(await check()).not.toBeNull();
    const detail = await t.db.transaction((tx) => readMarketMakerMetrics(tx, marketId), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
    await t.db.transaction((tx) =>
      approveMarketMakerTrial(tx, {
        marketId,
        adminId,
        baseVersion: 1,
        baseControlGeneration: '1',
        incidentKey: detail!.operation!.incidentKey!,
        reason: '누적 위험 재확인',
      }),
    );
    expect(await pending()).toBeUndefined();
    await fill('NO', 2);
    expect(await pending()).toBeUndefined();
    expect(await check()).toBeNull();
    await fill('NO', 1);
    const next = await fill('YES', 1);
    expect((await pending())?.aboveSince).toEqual(next);
    expect(await candidates(new Date(next.getTime() + 2999))).toEqual([]);
    expect(await candidates(new Date(next.getTime() + 3000))).toEqual([marketId]);
    await mature();
    expect(await check()).not.toBeNull();
    expect(await t.db.select({ state: events.state }).from(events).orderBy(events.id)).toEqual([
      { state: 'protected' },
      { state: 'trial' },
      { state: 'protected' },
    ]);
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  });
  it('a brief crossing clears on a reducing fill and must start anew', async () => {
    await set(settings.holdSeconds.key, 120);
    const first = await fill('YES', 70);
    await fill('NO', 1);
    expect(await pending()).toBeUndefined();
    expect(await check()).toBeNull();
    const next = await fill('YES', 1);
    expect((await pending())?.aboveSince).toEqual(next);
    expect(next.getTime()).toBeGreaterThan(first.getTime());
    expect(await t.db.select().from(events)).toEqual([]);
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  });
  it('a drop after the full interval cannot erase an already matured signal', async () => {
    await fill('YES', 70);
    await mature();
    await fill('NO', 1);
    expect(await t.db.select().from(events)).toMatchObject([{ reason: 'cumulative_risk' }]);
    expect(await pending()).toBeUndefined();
  });
  it('invalidates disabled time even if the same value is decided again above the threshold', async () => {
    await fill('YES', 70);
    await mature();
    await set(settings.holdSeconds.key, null);
    expect(await check()).toBeNull();
    await set(settings.holdSeconds.key, 3);
    expect(await candidates(await clockTimestamp(t.db))).toEqual([]);
    expect(await check()).toBeNull();
    await fill('YES', 1);
    expect(await check()).toBeNull();
    await fill('NO', 2);
    const next = await fill('YES', 1);
    expect((await pending())?.aboveSince).toEqual(next);
  });
  it('a resting bid is not a holding, and a rolled back fill cannot start the timer', async () => {
    await placeTestOrder(t.db, { marketId, ownerId: bot, qty: 70 });
    expect(await pending()).toBeUndefined();
    await expect(
      t.db.transaction(async (tx) => {
        await placeOrder(tx, {
          marketId,
          ownerId: member,
          outcome: 'NO',
          side: 'buy',
          timeInForce: 'gtc',
          limitPriceCoin: 50,
          qty: 70,
          budgetCoin: null,
          requestId: randomUUID(),
        });
        expect(await tx.select().from(windows)).toHaveLength(1);
        throw new Error('rollback after fill');
      }),
    ).rejects.toThrow('rollback after fill');
    expect(await pending()).toBeUndefined();
    expect(await t.db.select().from(events)).toEqual([]);
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  });
});
