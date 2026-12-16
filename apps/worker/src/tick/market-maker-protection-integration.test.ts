import { clockTimestamp, readLiveBook, readMarketMakerRuntime, schema } from '@buddha/db';
import {
  checkOrderInvariants,
  connectTestDb,
  createOpenedMarket,
  createUser,
  hasTestDb,
  openOrderIntake,
  placeTestOrder,
  setReleaseSetting,
  type TestDb,
} from '@buddha/db/test';
import { MARKET_MAKER_PROTECTION_SETTINGS, marketBookEvent, marketChannel } from '@buddha/shared';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { refreshMarketMaker } from '../jobs/market-maker.js';
import type { EnqueueMarketMaker } from '../market-maker-jobs.js';
import type { Publish } from '../realtime.js';
import { createCheckTick } from './check-tick.js';
import { createCheckTickChecks } from './checks.js';

describe.skipIf(!hasTestDb())('market maker protection on the worker tick (#419)', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });

  it('protects a sustained loss without a second fill and announces committed cancellations once', async () => {
    await t.reset();
    const adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    const member = (await createUser(t.db, { balanceCoin: 1_000n })).user.id;
    await openOrderIntake(t.db, { adminId });
    const { lossCoin, holdSeconds } = MARKET_MAKER_PROTECTION_SETTINGS;
    for (const { key } of [lossCoin, holdSeconds]) {
      await setReleaseSetting(t.db, { adminId, key, value: 1, status: 'approved' });
    }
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
    expect(await refreshMarketMaker(t.db, id, publish, enqueueMarketMaker, logger)).toMatchObject({
      outcome: 'ready',
      placedOrders: 2,
    });

    // The maker acquires one YES. Its remaining YES bid increases risk, and the
    // whole NO bid is too large to retain without passing through neutral.
    const result = await placeTestOrder(t.db, {
      marketId: id,
      ownerId: member,
      outcome: 'NO',
      qty: 1,
      limitPriceCoin: 99,
    });
    expect(result).toMatchObject({ kind: 'placed', order: { status: 'filled' } });
    expect(await readLiveBook(t.db, id)).toHaveLength(2);
    expect(await t.db.select().from(schema.marketMakerProtectionEvents)).toEqual([]);
    const [pending] = await t.db.select().from(schema.marketMakerLossWindows);
    expect(pending).toMatchObject({ marketId: id });
    const deadline = pending!.aboveSince.getTime() + 1_000;
    const wait = deadline - (await clockTimestamp(t.db)).getTime();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait + 10));

    const generation = (await readMarketMakerRuntime(t.db, id))!.generation + 1n;
    // Check from another connection at delivery, before a refresh can run.
    publish.mockClear().mockImplementationOnce(async () => {
      expect(await readLiveBook(t.db, id)).toEqual([]);
    });
    enqueueMarketMaker.mockClear().mockImplementationOnce(async () => {
      expect(await readMarketMakerRuntime(t.db, id)).toMatchObject({ generation });
    });
    const tick = createCheckTick({
      db: t.db,
      checks: createCheckTickChecks({ publish, enqueueMarketMaker }),
      lease: { acquire: () => Promise.resolve(true), release: () => Promise.resolve() },
      logger,
    });
    for (let i = 0; i < 2; i++) {
      const report = await tick.runOnce();
      expect(report.checks.find((c) => c.name === 'market-maker-protection')?.outcome).toBe('ok');
    }
    const events = await t.db.select().from(schema.marketMakerProtectionEvents);
    expect(events).toMatchObject([{ marketId: id, state: 'protected', reason: 'cumulative_risk' }]);
    const at = events[0]!.createdAt;
    expect(at.getTime()).toBeGreaterThanOrEqual(deadline);
    expect(publish).toHaveBeenCalledExactlyOnceWith(marketChannel(id), marketBookEvent(id, at));
    expect(enqueueMarketMaker).toHaveBeenCalledExactlyOnceWith(id, generation);
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  });
});
