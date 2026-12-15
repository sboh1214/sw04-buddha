import { clockTimestamp, readLiveBook, readMarketMakerRuntime, schema } from '@buddha/db';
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
import { BOT_ORDER_TTL_SECONDS_SETTING, marketBookEvent, marketChannel } from '@buddha/shared';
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

  it('expires the opening quotes, signals the committed book once and queues a fresh generation', async () => {
    await t.reset();
    const adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    await openOrderIntake(t.db, { adminId });
    await setReleaseSetting(t.db, {
      adminId,
      key: BOT_ORDER_TTL_SECONDS_SETTING.key,
      value: 1,
      status: 'approved',
    });
    const { market } = await createOpenedMarket(t.db, {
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
    const id = market.id;
    const logger = pino({ level: 'silent' });
    const publish = vi.fn<Publish>().mockResolvedValue(undefined);
    const enqueueMarketMaker = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
    const refresh = () => refreshMarketMaker(t.db, id, publish, enqueueMarketMaker, logger);
    expect(await refresh()).toMatchObject({ outcome: 'ready', generation: '1', placedOrders: 2 });
    const first = await readLiveBook(t.db, id);
    expect(first).toHaveLength(2);
    const deadline = Math.max(...first.map((order) => order.expiresAt!.getTime()));
    const wait = deadline - (await clockTimestamp(t.db)).getTime();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait + 10));

    // The tick uses the real DB snapshot and writer. Observe their commit from another checkout
    // at delivery time, before processing the queued job.
    publish.mockClear().mockImplementationOnce(async () => {
      expect(await readLiveBook(t.db, id)).toEqual([]);
    });
    enqueueMarketMaker.mockImplementationOnce(async () => {
      expect(await readMarketMakerRuntime(t.db, id)).toMatchObject({
        generation: 2n,
        completedGeneration: 1n,
      });
    });
    const tick = createCheckTick({
      db: t.db,
      checks: createCheckTickChecks({ publish, enqueueMarketMaker }),
      lease: { acquire: () => Promise.resolve(true), release: () => Promise.resolve() },
      logger,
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
