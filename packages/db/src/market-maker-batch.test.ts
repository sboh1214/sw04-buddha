import {
  BOT_ORDER_RENEW_SECONDS_SETTING,
  MARKET_MAKER_USE_PLANNED_RISK_SETTING,
  MARKET_MAKER_PROTECTION_SETTINGS,
  RECALC_BATCH_MS_SETTING,
} from '@buddha/shared';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makerPlanChangedSql, runMarketMakerCycle } from './market-maker-cycle.js';
import { readMarketMakerRuntime, requestMarketMakerRefresh } from './market-maker-runtime.js';
import { readLiveBook } from './orders.js';
import {
  marketMakerProtectionEvents,
  marketMakerRuns,
  marketMakerRuntime,
  markets,
} from './schema/index.js';
import {
  createOpenedMarket,
  createUser,
  setReleaseSetting,
  setSupplyCapStandards,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { mintTestPairs } from './test/ledger.js';
import {
  checkOrderInvariants,
  openOrderIntake,
  passMarketClose,
  placeTestOrder,
} from './test/orders.js';
import * as clock from './tx-helpers.js';

const liquiditySettings = {
  budgetCoin: 10_000n,
  maxLossCoin: 5_000n,
  b: 100_000,
  levels: 3,
  quantity: 10,
  safetyTicks: 1,
};
describe.skipIf(!hasTestDb())('market-local ordinary recalculation window (#425)', () => {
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
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const open = async (m15Rules = true) =>
    (await createOpenedMarket(t.db, { m15Rules, liquiditySettings })).market.id;
  const run = (marketId: string, batchDueAt?: number) =>
    t.db.transaction((tx) =>
      runMarketMakerCycle(tx, { marketId, ...(batchDueAt === undefined ? {} : { batchDueAt }) }),
    );
  const request = (marketId: string, normal = true) =>
    t.db.transaction((tx) =>
      requestMarketMakerRefresh(tx, marketId, normal ? { normal: true } : undefined),
    );
  const current = async (id: string) => (await readMarketMakerRuntime(t.db, id))!;
  const setting = (status: 'approved' | 'test' | 'undecided' = 'approved') =>
    setReleaseSetting(t.db, {
      adminId,
      key: RECALC_BATCH_MS_SETTING.key,
      value: status === 'undecided' ? null : 250,
      status,
    });
  const fill = (marketId: string) =>
    placeTestOrder(t.db, {
      marketId,
      ownerId: member,
      timeInForce: 'ioc',
      limitPriceCoin: 99,
      qty: 1,
    });
  async function freeze() {
    const base = (await clock.clockTimestamp(t.db)).getTime();
    const spy = vi.spyOn(clock, 'clockTimestamp').mockResolvedValue(new Date(base));
    return {
      at: (ms: number) => new Date(base + ms),
      tick: (ms: number) => spy.mockResolvedValue(new Date(base + ms)),
    };
  }

  it.each([RECALC_BATCH_MS_SETTING.key, BOT_ORDER_RENEW_SECONDS_SETTING.key])(
    'compares completed M15 runs across approval and withdrawal of %s',
    async (key) => {
      const id = await open();
      const legacy = await open(false);
      const changed = async (marketId: string) => {
        const [row] = await t.db
          .select({ changed: makerPlanChangedSql() })
          .from(markets)
          .innerJoin(marketMakerRuntime, eq(marketMakerRuntime.marketId, markets.id))
          .where(eq(markets.id, marketId));
        return row!.changed;
      };
      await run(id);
      await run(legacy);
      expect(await changed(id)).toBe(false);
      await setReleaseSetting(t.db, { adminId, key, status: 'approved', value: 5 });
      expect(await changed(id)).toBe(true);
      expect(await changed(legacy)).toBe(false);
      await request(id, false);
      await run(id);
      expect(await changed(id)).toBe(false);
      await setReleaseSetting(t.db, { adminId, key, status: 'undecided', value: null });
      expect(await changed(id)).toBe(true);
      await request(id, false);
      await run(id);
      expect(await changed(id)).toBe(false);
    },
  );

  it('anchors the window to execution even when the intake took longer than the delay', async () => {
    const id = await open();
    await setting();
    await run(id);
    const { tick, at } = await freeze();
    tick(400);
    const request = await t.db.transaction((tx) =>
      requestMarketMakerRefresh(tx, id, { normal: true, filledAt: at(0) }),
    );
    expect(request?.normalDueAt).toEqual(at(250));
    expect(await run(id)).toMatchObject({ outcome: 'ready' });
  });
  it('bypasses batching when the new planned loss crosses the halt threshold', async () => {
    await setting();
    await setSupplyCapStandards(t.db, { adminId, increase: 10, decrease: 100 });
    await setReleaseSetting(t.db, {
      adminId,
      key: MARKET_MAKER_USE_PLANNED_RISK_SETTING.key,
      status: 'test',
      value: true,
    });
    const {
      market: { id },
    } = await createOpenedMarket(t.db, {
      m15Rules: true,
      liquiditySettings: { ...liquiditySettings, maxLossCoin: 700n },
    });
    await run(id);
    await freeze();
    expect(
      await placeTestOrder(t.db, {
        marketId: id,
        ownerId: member,
        timeInForce: 'ioc',
        outcome: 'YES',
        limitPriceCoin: 99,
        qty: 4,
      }),
    ).toMatchObject({ kind: 'placed', fills: [{ qty: 4 }] });
    expect((await current(id)).normalDueAt).toBeNull();
    expect(await run(id)).toMatchObject({ outcome: 'ready' });
    expect((await readLiveBook(t.db, id)).filter((row) => row.outcome === 'NO')).toEqual([]);
  });
  it.each([0, 1])('does not defer reduction to zero increasing orders at %i bp', async (value) => {
    await setting();
    const {
      market: { id },
    } = await createOpenedMarket(t.db, {
      m15Rules: true,
      liquiditySettings: { ...liquiditySettings, maxLossCoin: 500n },
    });
    await setReleaseSetting(t.db, {
      adminId,
      key: 'market_maker.reduce_ratio_bp',
      status: 'test',
      value,
    });
    await run(id);
    await freeze();
    expect(
      await placeTestOrder(t.db, {
        marketId: id,
        ownerId: member,
        timeInForce: 'ioc',
        outcome: 'YES',
        limitPriceCoin: 99,
        qty: 8,
      }),
    ).toMatchObject({ kind: 'placed', fills: [{ qty: 8 }] });
    expect((await current(id)).normalDueAt).toBeNull();
    expect(await run(id)).toMatchObject({ outcome: 'ready' });
    expect((await readLiveBook(t.db, id)).filter((o) => o.outcome === 'NO')).toEqual([]);
  });
  it('coalesces five real fills without sliding, tolerates early timers and duplicate workers', async () => {
    await setting();
    const id = await open();
    await run(id);
    const { at, tick } = await freeze();
    const dueAt = at(250);
    for (const [i, ms] of [0, 50, 100, 150, 249].entries()) {
      tick(ms);
      expect(await fill(id)).toMatchObject({ kind: 'placed', fills: [{ qty: 1 }] });
      expect(await current(id)).toMatchObject({
        generation: BigInt(i + 2),
        completedGeneration: 1n,
        normalDueAt: dueAt,
      });
      expect(await run(id)).toMatchObject({
        outcome: 'skipped',
        reason: 'batch_pending',
        dueAt,
        delayMs: 250 - ms,
      });
    }
    expect(await t.db.select().from(marketMakerRuns)).toHaveLength(1);
    tick(250);
    const attempts = await Promise.all([run(id, dueAt.getTime()), run(id)]);
    expect(attempts.filter((row) => row.outcome === 'ready')).toHaveLength(1);
    expect(attempts.filter((row) => row.outcome === 'skipped')).toHaveLength(1);
    expect(await current(id)).toMatchObject({
      generation: 6n,
      completedGeneration: 6n,
      normalDueAt: null,
    });
    expect(await t.db.select().from(marketMakerRuns)).toHaveLength(2);
    expect(await checkOrderInvariants(t.db)).toEqual([]);
    tick(251);
    await fill(id);
    expect(await run(id, dueAt.getTime())).toMatchObject({ reason: 'batch_superseded' });
    expect((await current(id)).normalDueAt).toEqual(at(501));
  });
  it('starts a new window when a delayed bot cycle itself fills a resting human order', async () => {
    const id = await open();
    const other = (await createUser(t.db, { balanceCoin: 1000n })).user.id;
    await mintTestPairs(t.db, { marketId: id, yesHolderId: member, noHolderId: other, qty: 1 });
    await placeTestOrder(t.db, {
      marketId: id,
      ownerId: member,
      outcome: 'YES',
      side: 'sell',
      limitPriceCoin: 1,
      qty: 1,
    });
    await setting();
    const { at, tick } = await freeze();
    await request(id);
    expect(await run(id)).toMatchObject({ reason: 'batch_pending', dueAt: at(250) });
    tick(310);
    expect(await run(id, at(250).getTime())).toMatchObject({
      outcome: 'ready',
      generation: 2n,
      nextGeneration: 3n,
    });
    expect(await current(id)).toMatchObject({
      generation: 3n,
      completedGeneration: 2n,
      normalDueAt: at(560),
    });
    expect(await run(id)).toMatchObject({ reason: 'batch_pending', delayMs: 250 });
    tick(560);
    expect(await run(id)).toMatchObject({ outcome: 'ready', generation: 3n });
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  });
  it('never delays a directional protection, its cancellations, or a market close', async () => {
    await setting();
    for (const [name, value] of [
      ['windowSeconds', 60],
      ['minQty', 2],
      ['biasBp', 8000],
    ] as const)
      await setReleaseSetting(t.db, {
        adminId,
        key: MARKET_MAKER_PROTECTION_SETTINGS[name].key,
        value,
        status: 'test',
      });
    const id = await open();
    const closing = await open();
    await run(id);
    await run(closing);
    const { at, tick } = await freeze();
    await fill(id);
    tick(20);
    await fill(closing);
    expect((await current(id)).normalDueAt).toEqual(at(250));
    expect((await current(closing)).normalDueAt).toEqual(at(270));
    const protectedFill = await fill(id);
    expect(protectedFill).toMatchObject({ kind: 'placed', fills: [{ qty: 1 }] });
    expect(await t.db.select().from(marketMakerProtectionEvents)).toMatchObject([
      { marketId: id, state: 'protected', reason: 'directional_flow' },
    ]);
    expect((await current(id)).normalDueAt).toBeNull();
    expect((await readLiveBook(t.db, id)).some((o) => o.outcome === 'NO')).toBe(false);
    expect(await run(id)).toMatchObject({ outcome: 'ready' });
    await passMarketClose(t.db, closing);
    expect(await run(closing)).toMatchObject({ outcome: 'waiting', reason: 'close_passed' });
    expect((await current(closing)).normalDueAt).toBeNull();
    // A waiting cycle leaves dirty work, but consumes its one delayed delivery.
    expect(await run(closing, at(270).getTime())).toMatchObject({ reason: 'batch_superseded' });
  });
  it('bypasses batching on legacy markets, test/unset values, withdrawal and urgent refresh', async () => {
    const marked = await open(),
      legacy = await open(false);
    await run(marked);
    await run(legacy);
    await request(marked);
    expect((await current(marked)).normalDueAt).toBeNull();
    await setting('test');
    await fill(marked);
    expect((await current(marked)).normalDueAt).toBeNull();
    await run(marked);
    await setting();
    await fill(legacy);
    expect((await current(legacy)).normalDueAt).toBeNull();
    await request(legacy);
    expect((await current(legacy)).normalDueAt).toBeNull();
    const { at, tick } = await freeze();
    await request(marked);
    expect(await run(marked)).toMatchObject({ reason: 'batch_pending' });
    tick(25);
    await request(marked, false);
    expect((await current(marked)).normalDueAt).toBeNull();
    expect(await run(marked)).toMatchObject({ outcome: 'ready' });
    // The clock hasn't advanced since the last run. A fill cannot make
    // the new urgent request wait merely because the timestamps coincide.
    await request(marked, false);
    await fill(marked);
    expect((await current(marked)).normalDueAt).toBeNull();
    expect(await run(marked)).toMatchObject({ outcome: 'ready' });
    await request(marked);
    expect((await current(marked)).normalDueAt).toEqual(at(275));
    await setting('undecided');
    expect(await run(marked)).toMatchObject({ outcome: 'ready' });
    expect((await current(marked)).normalDueAt).toBeNull();
  });
});
