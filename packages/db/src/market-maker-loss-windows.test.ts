import { randomUUID } from 'node:crypto';
import { MARKET_MAKER_PROTECTION_SETTINGS as settings } from '@buddha/shared';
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
import {
  checkOrderInvariants,
  openOrderIntake,
  passMarketClose,
  placeTestOrder,
} from './test/orders.js';
import { waitForLockWaiter } from './test/wait.js';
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
  it('constrains a new quote and an existing bid even when the tick has not run yet', async () => {
    await fill('YES', 70);
    await set(settings.holdSeconds.key, 60);
    await fill('NO', 1);
    await fill('YES', 1);
    const bid = await placeTestOrder(t.db, { marketId, ownerId: bot, qty: 2 });
    expect(bid).toMatchObject({ order: { status: 'open' } });
    await t.db.update(windows).set({ aboveSince: sql`clock_timestamp() - interval '60 seconds'` });
    expect(await placeTestOrder(t.db, { marketId, ownerId: bot, qty: 1 })).toMatchObject({
      kind: 'bot_risk_rejected',
    });
    const human = await placeTestOrder(t.db, { marketId, ownerId: member, outcome: 'NO', qty: 2 });
    expect(human).toMatchObject({ order: { status: 'open' }, fills: [] });
    expect(await t.db.select().from(events)).toMatchObject([{ reason: 'cumulative_risk' }]);
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  });

  it('preserves a timely fill when the final protection insert waits past close', async () => {
    await set(settings.minQty.key, 1);
    await set(settings.biasBp.key, 8000);
    await set(settings.windowSeconds.key, 60);
    await placeTestOrder(t.db, { marketId, ownerId: bot, qty: 2 });
    const closeAt = new Date((await clockTimestamp(t.db)).getTime() + 1800);
    await passMarketClose(t.db, marketId, closeAt);
    await t.asOwner('BEGIN');
    let filling!: ReturnType<typeof placeTestOrder>;
    try {
      await t.asOwner('LOCK TABLE market_maker_protection_events IN SHARE MODE');
      filling = placeTestOrder(t.db, { marketId, ownerId: member, outcome: 'NO', qty: 1 });
      await waitForLockWaiter(t.db.$client, 'protection insert after fill');
      await t.db.execute(sql`SELECT pg_sleep_until(${closeAt.toISOString()}::timestamptz)`);
    } finally {
      await t.asOwner('ROLLBACK');
    }
    expect(await filling).toMatchObject({ order: { status: 'filled' }, fills: [{ qty: 1 }] });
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
