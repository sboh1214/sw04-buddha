import {
  clockTimestamp,
  lockMarket,
  readLiveBook,
  readMarketMakerRuntime,
  schema,
} from '@buddha/db';
import {
  connectTestDb,
  createOpenedMarket,
  createUser,
  hasTestDb,
  ledgerAccountBalance,
  openOrderIntake,
  setReleaseSetting,
  type TestDb,
} from '@buddha/db/test';
import {
  BOT_ORDER_RENEW_SECONDS_SETTING,
  BOT_ORDER_TTL_SECONDS_SETTING,
  marketBookEvent,
  marketChannel,
} from '@buddha/shared';
import { eq } from 'drizzle-orm';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { refreshMarketMaker } from '../jobs/market-maker.js';
import type { EnqueueMarketMaker } from '../market-maker-jobs.js';
import type { Publish } from '../realtime.js';
import { createCheckTick } from './check-tick.js';
import { createCheckTickChecks } from './checks.js';

describe.skipIf(!hasTestDb())('registered bot order expiry on the worker tick (#424)', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });

  const open = () =>
    createOpenedMarket(t.db, {
      m15Rules: true,
      liquiditySettings: {
        budgetCoin: 10_000n,
        maxLossCoin: 5_000n,
        b: 100_000,
        levels: 3,
        quantity: 10,
        safetyTicks: 1,
      },
    });

  async function quotedMarket(ttl: number, renew?: number) {
    await t.reset();
    const adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    await openOrderIntake(t.db, { adminId });
    await setReleaseSetting(t.db, {
      adminId,
      key: BOT_ORDER_TTL_SECONDS_SETTING.key,
      value: ttl,
      status: 'approved',
    });
    if (renew !== undefined) {
      await setReleaseSetting(t.db, {
        adminId,
        key: BOT_ORDER_RENEW_SECONDS_SETTING.key,
        value: renew,
        status: 'approved',
      });
    }
    const { market } = await open();
    const id = market.id;
    const logger = pino({ level: 'silent' });
    const publish = vi.fn<Publish>().mockResolvedValue(undefined);
    const enqueueMarketMaker = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
    const refresh = () => refreshMarketMaker(t.db, id, publish, enqueueMarketMaker, logger);
    expect(await refresh()).toMatchObject({ outcome: 'ready', generation: '1', placedOrders: 2 });
    const first = await readLiveBook(t.db, id);
    expect(first).toHaveLength(2);
    publish.mockClear();
    enqueueMarketMaker.mockClear();
    const tick = createCheckTick({
      db: t.db,
      checks: createCheckTickChecks({ publish, enqueueMarketMaker }),
      lease: { acquire: () => Promise.resolve(true), release: () => Promise.resolve() },
      logger,
    });
    return { id, first, publish, enqueueMarketMaker, tick, refresh };
  }

  it('renews a healthy second market while the first remains locked, then retries the first next tick (#425)', async () => {
    const { id, tick, publish, enqueueMarketMaker } = await quotedMarket(20, 1);
    const other = (await open()).market.id;
    const logger = pino({ level: 'silent' });
    await refreshMarketMaker(t.db, other, publish, enqueueMarketMaker, logger);
    publish.mockClear();
    // The candidate query sorts by market UUID. Hold its first advisory
    // lock for the entire tick, so progress cannot depend on its release.
    const busy = id < other ? id : other;
    const healthy = id < other ? other : id;
    const rows = () => t.db.select().from(schema.orders);
    const before = await rows();
    expect(before).toHaveLength(4);
    const wait =
      Math.max(...before.map((o) => o.createdAt.getTime())) +
      1_000 -
      (await clockTimestamp(t.db)).getTime();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait + 10));
    await t.db.transaction(async (tx) => {
      await lockMarket(tx, busy);
      const report = await tick.runOnce();
      expect(report.checks.at(-1)).toMatchObject({ name: 'bot-order-renewal', outcome: 'ok' });
      for (const row of await rows()) expect(!!row.renewedAt).toBe(row.marketId === healthy);
    });
    expect((await tick.runOnce()).checks.at(-1)?.outcome).toBe('ok');
    for (const row of await rows()) expect(row.renewedAt).not.toBeNull();
    expect(publish).not.toHaveBeenCalled();
    expect(enqueueMarketMaker).not.toHaveBeenCalled();
  });

  it('renews the opening quotes in place without signaling, running or requesting another generation (#425)', async () => {
    const { id, tick, publish, enqueueMarketMaker } = await quotedMarket(20, 1);
    const orders = () =>
      t.db
        .select()
        .from(schema.orders)
        .where(eq(schema.orders.marketId, id))
        .orderBy(schema.orders.arrivalSeq);
    const funds = () => ledgerAccountBalance(t.db, { kind: 'market_maker_funds', marketId: id });
    const before = await orders();
    const balance = await funds();
    const runtime = await readMarketMakerRuntime(t.db, id);
    const runs = await t.db.select().from(schema.marketMakerRuns);
    const supply = await t.db.select().from(schema.marketMakerSupplyStates);
    const due = Math.max(...before.map((o) => o.createdAt.getTime())) + 1_000;
    const wait = due - (await clockTimestamp(t.db)).getTime();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait + 10));
    const report = await tick.runOnce();
    expect(report.checks.at(-1)).toMatchObject({ name: 'bot-order-renewal', outcome: 'ok' });
    const renewed = await orders();
    expect(renewed).toHaveLength(before.length);
    for (const [i, order] of renewed.entries()) {
      expect(before[i]!.renewedAt).toBeNull();
      expect(order.renewedAt!.getTime()).toBeGreaterThanOrEqual(due);
      expect(order.expiresAt!.getTime()).toBe(order.renewedAt!.getTime() + 20_000);
      expect(order.expiresAt!.getTime()).toBeGreaterThan(before[i]!.expiresAt!.getTime());
      expect(order).toEqual({
        ...before[i]!,
        renewedAt: order.renewedAt,
        expiresAt: order.expiresAt,
      });
    }
    expect(await funds()).toEqual(balance);
    expect(await readMarketMakerRuntime(t.db, id)).toEqual(runtime);
    expect(await t.db.select().from(schema.marketMakerRuns)).toEqual(runs);
    expect(await t.db.select().from(schema.marketMakerSupplyStates)).toEqual(supply);
    expect(publish).not.toHaveBeenCalled();
    expect(enqueueMarketMaker).not.toHaveBeenCalled();
  });

  it('expires the opening quotes, signals the committed book once and queues a fresh generation', async () => {
    const { id, first, tick, publish, enqueueMarketMaker, refresh } = await quotedMarket(1);
    const deadline = Math.max(...first.map((order) => order.expiresAt!.getTime()));
    const wait = deadline - (await clockTimestamp(t.db)).getTime();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait + 10));

    // The tick uses the real DB snapshot and writer. Observe their commit from another checkout
    // at delivery time, before processing the queued job.
    publish.mockImplementationOnce(async () => {
      expect(await readLiveBook(t.db, id)).toEqual([]);
    });
    enqueueMarketMaker.mockImplementationOnce(async () => {
      expect(await readMarketMakerRuntime(t.db, id)).toMatchObject({
        generation: 2n,
        completedGeneration: 1n,
      });
    });
    const report = await tick.runOnce();
    expect(report).toMatchObject({ kind: 'ran', markets: 1, botOrders: 2 });
    expect(report.checks.find((c) => c.name === 'bot-order-expiry')?.outcome).toBe('ok');
    const ended = await t.db.select().from(schema.orders).where(eq(schema.orders.marketId, id));
    expect(ended).toHaveLength(2);
    const expiredAt = ended[0]!.endedAt!;
    expect(expiredAt.getTime()).toBeGreaterThanOrEqual(deadline);
    for (const order of ended) {
      expect(order).toMatchObject({ status: 'expired', endedAt: expiredAt, cancelReason: null });
    }
    expect(
      await ledgerAccountBalance(t.db, { kind: 'market_maker_funds', marketId: id }),
    ).toMatchObject({ availableCoin: 10_000n, lockedCoin: 0n });
    expect(publish).toHaveBeenCalledExactlyOnceWith(
      marketChannel(id),
      marketBookEvent(id, expiredAt),
    );
    expect(enqueueMarketMaker).toHaveBeenCalledExactlyOnceWith(id, 2n);

    expect(await refresh()).toMatchObject({ outcome: 'ready', generation: '2', placedOrders: 2 });
    const next = await readLiveBook(t.db, id);
    expect(next).toHaveLength(2);
    for (const order of next) {
      expect(first.some((old) => old.id === order.id)).toBe(false);
      expect(order.expiresAt!.getTime()).toBeGreaterThan(expiredAt.getTime());
    }
  });
});
