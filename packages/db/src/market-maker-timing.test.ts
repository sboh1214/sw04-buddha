import {
  BOT_ORDER_RENEW_SECONDS_SETTING as renew,
  BOT_ORDER_TTL_SECONDS_SETTING as ttl,
  RECALC_BATCH_MS_SETTING as batch,
} from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { marketMakerAccountId } from './account-types.js';
import { runMarketMakerCycle } from './market-maker-cycle.js';
import { readMarketMakerRuntime, recordMarketMakerRun } from './market-maker-runtime.js';
import { lockMakerTimingMarkets, reconcileMakerTimingMarkets } from './market-maker-timing.js';
import { readLiveBook } from './orders.js';
import * as reconciliation from './reconciliation-audit.js';
import * as schema from './schema/index.js';
import {
  orders,
  balances,
  markets,
  reconciliationHolds,
  reconciliationResults,
  releaseSettings,
  marketMakerRuntime,
} from './schema/index.js';
import {
  createUser,
  createPosition,
  createOpenedMarket,
  createMarketPause,
  setReleaseSetting,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { setBotQuoteTiming } from './test/market-maker.js';
import {
  openOrderIntake,
  passMarketClose,
  placeTestOrder,
  checkOrderInvariants,
} from './test/orders.js';
import { waitForLockWaiter } from './test/wait.js';

const liquiditySettings = {
  budgetCoin: 10000n,
  maxLossCoin: 4000n,
  b: 100,
  quantity: 20,
  safetyTicks: 1,
};
describe.skipIf(!hasTestDb())('market maker timing changes (#426)', () => {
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
    await setBotQuoteTiming(t.db, adminId, 86_400, 10);
  });
  const open = async () => (await createOpenedMarket(t.db, { liquiditySettings })).market.id;
  const cycle = (marketId: string) =>
    t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId }));
  const current = async (id: string) => (await readMarketMakerRuntime(t.db, id))!;
  const write = (db: TestDb['db'], key: string, value: number) =>
    setReleaseSetting(db, { adminId, key, value, status: 'approved' });
  const change = (key: string = ttl.key, value = 60, abort = false, db = t.db) =>
    db.transaction(async (tx) => {
      const locked = await lockMakerTimingMarkets(tx);
      const results = await reconcileMakerTimingMarkets(tx, locked, adminId);
      await write(tx as unknown as TestDb['db'], key, value);
      if (abort) throw new Error('late failure');
      return results;
    });
  const snapshot = async () => ({
    orders: await t.db.select().from(orders).orderBy(orders.id),
    balances: await t.db.select().from(balances).orderBy(balances.accountId),
    runtime: await t.db.select().from(marketMakerRuntime).orderBy(marketMakerRuntime.marketId),
    settings: await t.db.select().from(releaseSettings).orderBy(releaseSettings.key),
    audits: await t.db.select().from(reconciliationResults).orderBy(reconciliationResults.id),
  });
  it('reconciles every market before the settings write and preserves human orders', async () => {
    const ids = [await open(), await open(), await open()];
    const ownerId = (await createUser(t.db, { balanceCoin: 1000n })).user.id;
    for (const marketId of ids) {
      await cycle(marketId);
      expect(await readLiveBook(t.db, marketId)).toHaveLength(10);
      expect(
        await placeTestOrder(t.db, { marketId, ownerId, qty: 1, limitPriceCoin: 1 }),
      ).toMatchObject({ order: { status: 'open' } });
    }
    const updates = await change();
    expect(updates).toEqual(
      ids.sort().map((marketId) => ({ marketId, generation: 2n, bookChanged: true })),
    );
    for (const id of ids) {
      expect(await readLiveBook(t.db, id)).toMatchObject([{ owner: { id: ownerId } }]);
      expect(await current(id)).toMatchObject({
        generation: 2n,
        completedGeneration: 1n,
        controlGeneration: 1n,
        desiredEnabled: true,
        normalDueAt: null,
      });
    }
    const [setting] = await t.db
      .select()
      .from(releaseSettings)
      .where(eq(releaseSettings.key, ttl.key));
    const audits = await t.db
      .select()
      .from(reconciliationResults)
      .orderBy(reconciliationResults.marketId);
    expect(audits).toMatchObject(
      ids.map((marketId) => ({ marketId, actorId: adminId, source: 'manual', passed: true })),
    );
    expect(audits.every((row) => row.checkedAt <= setting!.updatedAt)).toBe(true);
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  });
  it('keeps the same round trips for 1 or 3 markets and 1, 3 or 30 quotes', async () => {
    const ids: string[] = [];
    // Count through COMMIT on the real pool, including per-market evidence.
    const measure = async (seconds: number) => {
      const queries: string[] = [];
      const db = drizzle({
        client: t.db.$client,
        schema,
        casing: 'snake_case',
        logger: { logQuery: (sql) => queries.push(sql) },
      });
      const updates = await change(ttl.key, seconds, false, db);
      expect(updates).toHaveLength(ids.length);
      expect(updates.every((row) => row.bookChanged)).toBe(true);
      expect(queries.filter((q) => /^update "orders" /i.test(q))).toHaveLength(1);
      return queries.length;
    };
    ids.push(await open());
    const ownerId = (await marketMakerAccountId(t.db))!;
    await placeTestOrder(t.db, { ownerId, marketId: ids[0]!, limitPriceCoin: 1 });
    const single = await measure(120);
    for (let i = 1; i < 3; i++) ids.push(await open());
    for (const marketId of ids)
      expect(await placeTestOrder(t.db, { ownerId, marketId, limitPriceCoin: 1 })).toMatchObject({
        order: { status: 'open' },
      });
    const small = await measure(300);
    expect(small).toBe(single);
    for (const marketId of ids) {
      await cycle(marketId);
      expect(await readLiveBook(t.db, marketId)).toHaveLength(10);
    }
    const many = await measure(60);
    expect(many).toBe(small);
    expect(await t.db.select().from(orders).where(eq(orders.status, 'cancelled'))).toHaveLength(34);
    const audits = await t.db.select().from(reconciliationResults);
    expect(audits).toHaveLength(7);
    expect(audits.every((audit) => audit.passed && audit.facts.liveMakerOrders === '0')).toBe(true);
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  }, 60000);

  it.each([
    ['paused', 'held'],
    ['stopped', 'elapsed'],
  ] as const)(
    'leaves empty inactive markets to their own resume path and wakes an enabled empty book: %s, %s',
    async (...kinds) => {
      const active = await open();
      const others: string[] = [];
      for (const kind of kinds) {
        const marketId = await open();
        others.push(marketId);
        if (kind === 'paused') await createMarketPause(t.db, { marketId, by: adminId });
        if (kind === 'held')
          await createMarketPause(t.db, { marketId, by: adminId, reason: 'ledger_failure' });
        if (kind === 'elapsed') await passMarketClose(t.db, marketId);
        if (kind === 'stopped') {
          const r = await current(marketId);
          await t.db.transaction((tx) =>
            recordMarketMakerRun(tx, {
              marketId,
              generation: r.generation,
              controlGeneration: r.controlGeneration,
              startedAt: r.createdAt,
              outcome: 'error',
              reason: 'runtime_error',
              error: 'failed',
              retryExhausted: true,
            }),
          );
        }
      }
      const inactive = () => Promise.all(others.map(current));
      const before = await inactive();
      expect(await change()).toEqual([{ marketId: active, generation: 2n, bookChanged: false }]);
      expect(await inactive()).toEqual(before);
      expect(await t.db.select().from(reconciliationResults)).toMatchObject([{ marketId: active }]);
    },
  );
  it('rolls back every release on a later setting failure or an affected ledger hold', async () => {
    const first = await open(),
      second = await open();
    await cycle(first);
    await cycle(second);
    await write(t.db, ttl.key, 300);
    const initial = await snapshot();
    await expect(change(ttl.key, 60, true)).rejects.toThrow('late failure');
    expect(await snapshot()).toEqual(initial);
    const held = [first, second].sort()[1]!;
    await createMarketPause(t.db, { marketId: held, by: adminId, reason: 'ledger_failure' });
    const before = await snapshot();
    await expect(change()).rejects.toMatchObject({ code: 'held' });
    expect(await snapshot()).toEqual(before);
  });
  it('drains outstanding quotes after close and preserves an earlier pause and its cancellations', async () => {
    const marketId = await open();
    const paused = await open();
    await write(t.db, ttl.key, 300);
    await cycle(marketId);
    await cycle(paused);
    await createMarketPause(t.db, { marketId: paused, by: adminId });
    await passMarketClose(t.db, marketId);
    const pausedOrders = () =>
      t.db.select().from(orders).where(eq(orders.marketId, paused)).orderBy(orders.id);
    const cancelled = await pausedOrders();
    expect(cancelled).toHaveLength(10);
    expect(await readLiveBook(t.db, paused)).toHaveLength(0);
    const before = await current(marketId);
    expect(await readLiveBook(t.db, marketId)).toHaveLength(10);
    expect(await change(renew.key, 120)).toEqual([
      { marketId, generation: before.generation + 1n, bookChanged: true },
    ]);
    expect(await readLiveBook(t.db, marketId)).toEqual([]);
    expect(await current(marketId)).toMatchObject({
      controlGeneration: before.controlGeneration,
      desiredEnabled: before.desiredEnabled,
    });
    expect(await pausedOrders()).toEqual(cancelled);
    expect(
      await t.db.select({ status: markets.status }).from(markets).where(eq(markets.id, paused)),
    ).toEqual([{ status: 'paused' }]);
  });
  it('refuses broken collateral before release and rolls back if reconciliation fails after release', async () => {
    const marketId = await open();
    const userId = (await createUser(t.db)).user.id;
    await cycle(marketId);
    const before = await snapshot();
    const unbacked = (db: TestDb['db']) =>
      createPosition(db, { marketId, userId, outcome: 'YES', qty: 1 });
    const reconcile = reconciliation.reconcileTradingBatch;
    const fault = vi
      .spyOn(reconciliation, 'reconcileTradingBatch')
      .mockImplementationOnce(async (tx, id, input) => {
        expect(await readLiveBook(tx, id[0]!)).toEqual([]);
        await unbacked(tx as unknown as TestDb['db']);
        return reconcile(tx, id, input);
      });
    try {
      await expect(change()).rejects.toMatchObject({ code: 'reconciliation' });
      expect(fault).toHaveBeenCalledOnce();
    } finally {
      fault.mockRestore();
    }
    expect(await snapshot()).toEqual(before);
    expect(await t.db.select().from(reconciliationHolds)).toEqual([]);
    await unbacked(t.db);
    await expect(change()).rejects.toMatchObject({ code: 'assets' });
    expect(await snapshot()).toEqual(before);
  });
  it('expires elapsed remainders and clears the obsolete ordinary window', async () => {
    const marketId = await open();
    const ownerId = (await createUser(t.db, { balanceCoin: 1000n })).user.id;
    await setBotQuoteTiming(t.db, adminId, 3, 1);
    await write(t.db, batch.key, 60000);
    await cycle(marketId);
    expect(
      await placeTestOrder(t.db, {
        marketId,
        ownerId,
        timeInForce: 'ioc',
        qty: 1,
        limitPriceCoin: 99,
      }),
    ).toMatchObject({ fills: [{ qty: 1 }] });
    expect((await current(marketId)).normalDueAt).toBeInstanceOf(Date);
    const maker = (await marketMakerAccountId(t.db))!;
    await t.db.execute(
      sql`SELECT pg_sleep_until(max(expires_at)) FROM orders WHERE market_id=${marketId} AND user_id=${maker}`,
    );
    expect(await change(batch.key, 250)).toEqual([{ marketId, generation: 3n, bookChanged: true }]);
    const prior = await t.db.select().from(orders).where(eq(orders.userId, maker));
    expect(prior.every((o) => o.status === 'expired' || o.status === 'filled')).toBe(true);
    expect(await current(marketId)).toMatchObject({
      normalDueAt: null,
      controlGeneration: 1n,
      generation: 3n,
    });
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  });
  it('drains earlier postings and fences new openings until the setting commits', async () => {
    const marketId = await open();
    const { pending } = await t.db.transaction(async (tx) => {
      await runMarketMakerCycle(tx, { marketId });
      const pending = change();
      await waitForLockWaiter(t.db.$client, 'timing change behind admitted cycle');
      return { pending };
    });
    expect(await pending).toMatchObject([{ marketId, bookChanged: true }]);
    expect(await readLiveBook(t.db, marketId)).toEqual([]);
    const { next, id } = await t.db.transaction(async (tx) => {
      const locked = await lockMakerTimingMarkets(tx);
      const id = await open();
      const ownerId = (await marketMakerAccountId(t.db))!;
      expect(await placeTestOrder(t.db, { marketId: id, ownerId })).toMatchObject({
        kind: 'bot_risk_rejected',
        reason: 'unavailable',
      });
      const next = cycle(id);
      await waitForLockWaiter(t.db.$client, 'first cycle during a timing change');
      expect(await reconcileMakerTimingMarkets(tx, locked, adminId)).toMatchObject([
        { marketId, bookChanged: false },
      ]);
      await write(tx as unknown as TestDb['db'], ttl.key, 120);
      return { next, id };
    });
    await next;
    const fresh = await t.db.select().from(orders).where(eq(orders.marketId, id));
    expect(fresh.length).toBeGreaterThan(0);
    expect(fresh.every((o) => o.expiresAt!.getTime() - o.createdAt.getTime() === 120000)).toBe(
      true,
    );
  });
  it('requires a current admin and locks from this transaction', async () => {
    const id = await open();
    await cycle(id);
    const member = (await createUser(t.db)).user.id;
    const before = await snapshot();
    const stale = await t.db.transaction((tx) => lockMakerTimingMarkets(tx));
    await expect(
      t.db.transaction((tx) => reconcileMakerTimingMarkets(tx, stale, adminId)),
    ).rejects.toThrow('another transaction');
    await expect(
      t.db.transaction(async (tx) =>
        reconcileMakerTimingMarkets(tx, await lockMakerTimingMarkets(tx), member),
      ),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(await snapshot()).toEqual(before);
  });
});
