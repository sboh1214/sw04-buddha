import {
  closeDb,
  createDb,
  invalidateMakerPlans,
  MarketMakerCycleError,
  readMarketMakerRuntime,
  recordMarketMakerRun,
  requestMarketMakerRefresh,
  runMarketMakerCycle,
  schema,
  setNotificationCategory,
  type Db,
} from '@buddha/db';
import {
  connectTestDb,
  createFillRecord,
  createMarket,
  createMarketPause,
  createOpenedMarket,
  createScheduledMarket,
  createUser,
  createWatch,
  fundTestTreasury,
  hasTestDb,
  mintTestPairs,
  openOrderIntake,
  placeTestOrder,
  prepareMarketMakerOpening,
  resumeMarket,
  setReleaseSetting,
  testDbUrls,
  type TestDb,
} from '@buddha/db/test';
import {
  BOT_ORDER_RENEW_SECONDS_SETTING,
  BOT_ORDER_TTL_SECONDS_SETTING,
  MARKET_MAKER_HALT_AT_BP_SETTING,
  MARKET_SCAN_BATCH_MAX,
  MARKET_MAKER_IDLE_REFRESH_MINUTES,
  PRICE_ALERT_SETTINGS,
  RECALC_BATCH_MS_SETTING,
  userChannel,
} from '@buddha/shared';
import { and, eq, sql } from 'drizzle-orm';
import { pino } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  IDLE_REFRESH_SLACK_SECONDS,
  refreshMarketMaker,
  scanMarketMakers,
} from './market-maker.js';
import { openDueMarkets, openMarket } from './market-open.js';
import type { Publish } from '../realtime.js';
import type { EnqueueMarketMaker } from '../market-maker-jobs.js';

const logger = pino({ level: 'silent' });
const settings = {
  budgetCoin: 10_000n,
  maxLossCoin: 5_000n,
  b: 100_000,
  levels: 3,
  quantity: 10,
  safetyTicks: 1,
};

describe.skipIf(!hasTestDb())('maker worker transactions and delivery (#129)', () => {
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
  });
  const opened = async () =>
    (await createOpenedMarket(t.db, { liquiditySettings: settings })).market;
  /**
   * The scan `seconds` after the runtime's last attempt, as if that much time had passed and
   * nothing had changed since (the idle interval reads the scan's instant, ADR-0213 결정 7).
   */
  const scanLater = async (marketId: string, seconds: number, enqueue: EnqueueMarketMaker) => {
    const { lastAttemptAt } = (await readMarketMakerRuntime(t.db, marketId))!;
    return scanMarketMakers(t.db, enqueue, {
      now: new Date(lastAttemptAt!.getTime() + seconds * 1_000),
    });
  };

  it('registers an early batch only after commit and ignores its timer after an urgent change (#425)', async () => {
    const { market } = await createOpenedMarket(t.db, {
      liquiditySettings: settings,
      m15Rules: true,
    });
    const { id } = market;
    await setReleaseSetting(t.db, {
      adminId,
      key: RECALC_BATCH_MS_SETTING.key,
      status: 'approved',
      value: 30_000,
    });
    const publish = vi.fn<Publish>().mockResolvedValue(undefined);
    const scheduled = vi
      .fn<EnqueueMarketMaker>()
      .mockImplementation(async (_id, generation, batch) => {
        expect(await readMarketMakerRuntime(t.db, id)).toMatchObject({
          generation,
          normalDueAt: batch?.dueAt,
        });
      });
    const dirty = await t.db.transaction((tx) =>
      requestMarketMakerRefresh(tx, id, { normal: true }),
    );
    const dueAt = dirty!.normalDueAt!;
    const early = await refreshMarketMaker(t.db, id, publish, scheduled, logger);
    expect(early).toMatchObject({
      outcome: 'skipped',
      reason: 'batch_pending',
      generation: '2',
      dueAt: dueAt.toISOString(),
    });
    expect(() => JSON.stringify(early)).not.toThrow();
    expect(scheduled.mock.calls).toMatchObject([[id, 2n, { dueAt }]]);
    expect(scheduled.mock.calls[0]![2]!.delayMs).toBeGreaterThan(0);
    expect(publish).not.toHaveBeenCalled();
    expect(await t.db.select().from(schema.marketMakerRuns)).toEqual([]);
    await t.db.transaction((tx) => requestMarketMakerRefresh(tx, id));
    expect(
      await refreshMarketMaker(t.db, id, publish, scheduled, logger, {
        attempt: 1,
        maxAttempts: 3,
        batchDueAt: dueAt.getTime(),
      }),
    ).toMatchObject({ reason: 'batch_superseded' });
    expect(await refreshMarketMaker(t.db, id, publish, scheduled, logger)).toMatchObject({
      outcome: 'ready',
      generation: '3',
    });
    expect(scheduled).toHaveBeenCalledTimes(1);
    expect(await t.db.select().from(schema.marketMakerRuns)).toHaveLength(1);
  });

  it('does not start a second delay after a late commit acknowledgement (#425)', async () => {
    const {
      market: { id },
    } = await createOpenedMarket(t.db, { liquiditySettings: settings, m15Rules: true });
    await setReleaseSetting(t.db, {
      adminId,
      key: RECALC_BATCH_MS_SETTING.key,
      status: 'approved',
      value: 1000,
    });
    const dirty = await t.db.transaction((tx) =>
      requestMarketMakerRefresh(tx, id, { normal: true }),
    );
    const dueAt = dirty!.normalDueAt!;
    const delayed = new Proxy(t.db, {
      get(target, prop, receiver) {
        if (prop !== 'transaction') return Reflect.get(target, prop, receiver) as unknown;
        return async (callback: Parameters<Db['transaction']>[0]) => {
          const result = await target.transaction(callback);
          await target.execute(sql`SELECT pg_sleep_until(${dueAt.toISOString()}::timestamptz)`);
          return result;
        };
      },
    });
    const enqueue = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
    await refreshMarketMaker(delayed, id, vi.fn(), enqueue, logger);
    expect(enqueue).toHaveBeenCalledExactlyOnceWith(id, dirty!.generation, { dueAt, delayMs: 0 });
  });

  it('recovers the original timer and its retry budget unless the plan changed (#425)', async () => {
    const {
      market: { id },
    } = await createOpenedMarket(t.db, { liquiditySettings: settings, m15Rules: true });
    await setReleaseSetting(t.db, {
      adminId,
      key: RECALC_BATCH_MS_SETTING.key,
      status: 'approved',
      value: 250,
    });
    const enqueue = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
    await refreshMarketMaker(t.db, id, vi.fn(), enqueue, logger);
    const dirty = (await t.db.transaction((tx) =>
      requestMarketMakerRefresh(tx, id, { normal: true }),
    ))!;
    const dueAt = dirty.normalDueAt!;
    await t.db.execute(sql`SELECT pg_sleep_until(${dueAt.toISOString()}::timestamptz)`);
    const batchDueAt = dueAt.getTime();
    await expect(
      refreshMarketMaker(failOneTransaction(), id, vi.fn(), enqueue, logger, {
        attempt: 1,
        maxAttempts: 3,
        batchDueAt,
      }),
    ).rejects.toThrow('rolled-back fixture failure');
    const failed = await readMarketMakerRuntime(t.db, id);
    expect(failed).toMatchObject({
      state: 'error',
      normalDueAt: dueAt,
      generation: dirty.generation,
    });
    enqueue.mockClear();
    expect(await scanMarketMakers(t.db, enqueue)).toMatchObject({ queued: 1, failed: 0 });
    expect(enqueue).toHaveBeenCalledExactlyOnceWith(id, dirty.generation, { dueAt, delayMs: 0 });
    expect(await refreshMarketMaker(t.db, id, vi.fn(), enqueue, logger)).toMatchObject({
      reason: 'batch_superseded',
    });
    expect(await readMarketMakerRuntime(t.db, id)).toEqual(failed);
    const later = await t.db.transaction((tx) =>
      requestMarketMakerRefresh(tx, id, { normal: true }),
    );
    expect(later).toMatchObject({ generation: dirty.generation + 1n, normalDueAt: dueAt });
    enqueue.mockClear();
    await scanMarketMakers(t.db, enqueue);
    expect(enqueue).toHaveBeenCalledExactlyOnceWith(id, later!.generation, { dueAt, delayMs: 0 });
    expect(await refreshMarketMaker(t.db, id, vi.fn(), enqueue, logger)).toMatchObject({
      reason: 'batch_superseded',
    });
    expect(await readMarketMakerRuntime(t.db, id)).toEqual(later);
    await expect(
      refreshMarketMaker(failOneTransaction(), id, vi.fn(), enqueue, logger, {
        attempt: 2,
        maxAttempts: 3,
        batchDueAt,
      }),
    ).rejects.toThrow('rolled-back fixture failure');
    await setReleaseSetting(t.db, {
      adminId,
      key: RECALC_BATCH_MS_SETTING.key,
      status: 'approved',
      value: 500,
    });
    enqueue.mockClear();
    await scanMarketMakers(t.db, enqueue);
    expect(enqueue).toHaveBeenCalledExactlyOnceWith(id, later!.generation + 1n);
    expect(await readMarketMakerRuntime(t.db, id)).toMatchObject({ normalDueAt: null });
  });

  it('an old waiting retry cannot exhaust another generation after its first failure (#425)', async () => {
    const { id } = await opened();
    const runtime = (await readMarketMakerRuntime(t.db, id))!;
    const run = await t.db.transaction((tx) =>
      recordMarketMakerRun(tx, {
        marketId: id,
        generation: runtime.generation,
        controlGeneration: runtime.controlGeneration,
        startedAt: runtime.createdAt,
        outcome: 'waiting',
        reason: 'ledger_hold',
        detail: { normalBatch: true },
      }),
    );
    const retryRunId = run!.run.id;
    for (const attempt of [1, 2]) {
      await expect(
        refreshMarketMaker(failOneTransaction(), id, vi.fn(), vi.fn(), logger, {
          attempt,
          maxAttempts: 3,
          retryRunId,
        }),
      ).rejects.toThrow('rolled-back fixture failure');
      const failed = await readMarketMakerRuntime(t.db, id);
      const enqueue = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
      await scanMarketMakers(t.db, enqueue);
      expect(enqueue).toHaveBeenCalledExactlyOnceWith(id, runtime.generation, { retryRunId });
      expect(await refreshMarketMaker(t.db, id, vi.fn(), enqueue, logger)).toMatchObject({
        reason: 'batch_superseded',
      });
      expect(await readMarketMakerRuntime(t.db, id)).toEqual(failed);
    }
    await t.db.transaction((tx) => requestMarketMakerRefresh(tx, id));
    await expect(
      refreshMarketMaker(failOneTransaction(), id, vi.fn(), vi.fn(), logger),
    ).rejects.toThrow('rolled-back fixture failure');
    const before = await readMarketMakerRuntime(t.db, id);
    expect(before).toMatchObject({ desiredEnabled: true, state: 'error' });
    expect(
      await refreshMarketMaker(t.db, id, vi.fn(), vi.fn(), logger, {
        attempt: 3,
        maxAttempts: 3,
        retryRunId,
      }),
    ).toMatchObject({ reason: 'batch_superseded' });
    expect(await readMarketMakerRuntime(t.db, id)).toEqual(before);
  });

  it('keeps idle and partially filled batched books on schedule across inactive timing edits (#426)', async () => {
    const {
      market: { id },
    } = await createOpenedMarket(t.db, { liquiditySettings: settings, m15Rules: true });
    await setReleaseSetting(t.db, {
      adminId,
      key: RECALC_BATCH_MS_SETTING.key,
      status: 'approved',
      value: 120_000,
    });
    const enqueue = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
    const refresh = () => refreshMarketMaker(t.db, id, vi.fn(), enqueue, logger);
    const scan = () => scanMarketMakers(t.db, enqueue);
    const ttl = (status: 'test' | 'proposal' | 'approved' | 'undecided', value: number | null) =>
      setReleaseSetting(t.db, { adminId, key: BOT_ORDER_TTL_SECONDS_SETTING.key, status, value });
    expect(await refresh()).toMatchObject({ outcome: 'ready', placedOrders: 2 });
    const idle = await readMarketMakerRuntime(t.db, id);
    await ttl('test', 10);
    expect(await scan()).toMatchObject({ queued: 0, failed: 0 });
    expect(await readMarketMakerRuntime(t.db, id)).toEqual(idle);

    const [bid] = await t.db.select().from(schema.orders).where(eq(schema.orders.outcome, 'YES'));
    const human = (await createUser(t.db, { balanceCoin: 1000n })).user.id;
    expect(
      await placeTestOrder(t.db, {
        marketId: id,
        ownerId: human,
        outcome: 'NO',
        qty: 1,
        limitPriceCoin: 100 - bid!.limitPrice,
      }),
    ).toMatchObject({ kind: 'placed', order: { status: 'filled' } });
    const pending = (await readMarketMakerRuntime(t.db, id))!;
    expect(pending.normalDueAt).toBeInstanceOf(Date);
    const orders = () => t.db.select().from(schema.orders).orderBy(schema.orders.arrivalSeq);
    const before = await orders();
    expect(before.find((o) => o.id === bid!.id)?.status).toBe('partially_filled');
    for (const [status, value] of [
      ['proposal', 20],
      ['undecided', null],
    ] as const) {
      await ttl(status, value);
      expect(await scan()).toMatchObject({ queued: 1, failed: 0 });
      expect(await readMarketMakerRuntime(t.db, id)).toEqual(pending);
      expect(await refresh()).toMatchObject({ reason: 'batch_pending' });
      expect(await orders()).toEqual(before);
    }
    // A lost API wake-up for an approved change must still be recovered.
    await ttl('approved', 20);
    expect(await scan()).toMatchObject({ queued: 1, failed: 0 });
    expect(await readMarketMakerRuntime(t.db, id)).toMatchObject({
      generation: pending.generation + 1n,
      normalDueAt: null,
    });
  });

  it('wakes an outstanding batch if a risk change committed after the plan lost its API refresh (#425)', async () => {
    const {
      market: { id },
    } = await createOpenedMarket(t.db, {
      liquiditySettings: settings,
      m15Rules: true,
    });
    await setReleaseSetting(t.db, {
      adminId,
      key: RECALC_BATCH_MS_SETTING.key,
      status: 'approved',
      value: 120_000,
    });
    const publish = vi.fn<Publish>().mockResolvedValue(undefined);
    const enqueue = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
    const run = () => refreshMarketMaker(t.db, id, publish, enqueue, logger);
    const scan = () => scanMarketMakers(t.db, enqueue);
    // The setting's updated_at precedes the run's finished_at, although
    // the plan still saw the previous value. No TTL, hence no expiry wake.
    const racing = new Proxy(t.db, {
      get(target, prop, receiver) {
        if (prop !== 'transaction') return Reflect.get(target, prop, receiver) as unknown;
        return (callback: Parameters<Db['transaction']>[0]) =>
          target.transaction(async (tx) => {
            const result = await callback(tx);
            expect(await run()).toMatchObject({ outcome: 'ready', placedOrders: 2 });
            const pending = await target.transaction((write) =>
              requestMarketMakerRefresh(write, id, { normal: true }),
            );
            expect(pending?.normalDueAt).toBeInstanceOf(Date);
            // A scan which sees the same plan leaves the first deadline in place.
            expect(await scan()).toMatchObject({ queued: 1, failed: 0 });
            expect(await readMarketMakerRuntime(t.db, id)).toEqual(pending);
            return result;
          });
      },
    });
    await setReleaseSetting(racing, {
      adminId,
      key: MARKET_MAKER_HALT_AT_BP_SETTING.key,
      status: 'undecided',
      value: null,
    });
    const prior = (await readMarketMakerRuntime(t.db, id))!;
    expect(await run()).toMatchObject({ reason: 'batch_pending' });
    enqueue.mockClear();
    expect(await scan()).toMatchObject({ queued: 1, failed: 0 });
    expect(await scan()).toMatchObject({ queued: 1, failed: 0 });
    expect(enqueue.mock.calls).toEqual([
      [id, prior.generation + 1n],
      [id, prior.generation + 1n],
    ]);
    expect(await readMarketMakerRuntime(t.db, id)).toMatchObject({ normalDueAt: null });
    expect(await run()).toMatchObject({
      outcome: 'waiting',
      reason: 'risk_settings_missing',
      cancelledOrders: 2,
    });
    expect((await t.db.select().from(schema.orders)).map((order) => order.status)).toEqual([
      'cancelled',
      'cancelled',
    ]);
  });

  it.each([RECALC_BATCH_MS_SETTING.key, BOT_ORDER_RENEW_SECONDS_SETTING.key])(
    'recovers a completed plan skipped by invalidation with only %s approved (#425)',
    async (key) => {
      const {
        market: { id },
      } = await createOpenedMarket(t.db, { liquiditySettings: settings, m15Rules: true });
      await setReleaseSetting(t.db, { adminId, key, status: 'approved', value: 5 });
      // The settings writer stamps its row first. Commit it after the old
      // plan finishes but before the cycle releases the market lock.
      await t.db.transaction(async (cycle) => {
        await t.db.transaction(async (write) => {
          await setReleaseSetting(write as unknown as Db, {
            adminId,
            key: MARKET_MAKER_HALT_AT_BP_SETTING.key,
            status: 'undecided',
            value: null,
          });
          expect(await runMarketMakerCycle(cycle, { marketId: id })).toMatchObject({
            outcome: 'ready',
          });
        });
        expect(await invalidateMakerPlans(t.db, false)).toEqual([]);
      });
      const runtime = (await readMarketMakerRuntime(t.db, id))!;
      expect(runtime).toMatchObject({ generation: 1n, completedGeneration: 1n, normalDueAt: null });
      const [setting] = await t.db
        .select()
        .from(schema.releaseSettings)
        .where(eq(schema.releaseSettings.key, MARKET_MAKER_HALT_AT_BP_SETTING.key));
      expect(setting!.updatedAt.getTime()).toBeLessThanOrEqual(runtime.lastAttemptAt!.getTime());
      const enqueue = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
      for (let retry = 0; retry < 2; retry++) {
        expect(await scanMarketMakers(t.db, enqueue)).toMatchObject({ queued: 1, failed: 0 });
      }
      expect(enqueue.mock.calls).toEqual([
        [id, 2n],
        [id, 2n],
      ]);
      expect(await refreshMarketMaker(t.db, id, vi.fn(), enqueue, logger)).toMatchObject({
        outcome: 'waiting',
        reason: 'risk_settings_missing',
        cancelledOrders: 2,
      });
    },
  );

  it('keeps urgent recovery ahead of a full scan of older future batches (#425)', async () => {
    const open = async () =>
      (await createOpenedMarket(t.db, { liquiditySettings: settings, m15Rules: true })).market.id;
    const first = await open();
    await fundTestTreasury(t.db, settings.budgetCoin * BigInt(MARKET_SCAN_BATCH_MAX));
    await setReleaseSetting(t.db, {
      adminId,
      key: RECALC_BATCH_MS_SETTING.key,
      status: 'approved',
      value: 3_600_000,
    });
    // Reuse one real plan stamp for the older, otherwise equivalent runs.
    await t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId: first }));
    const [run] = await t.db.select().from(schema.marketMakerRuns);
    const planStamp = run!.detail.planStamp;
    expect(planStamp).toBeTypeOf('string');
    await t.db.transaction((tx) => requestMarketMakerRefresh(tx, first, { normal: true }));
    async function delayed() {
      const marketId = await open();
      await t.db.transaction(async (tx) => {
        await recordMarketMakerRun(tx, {
          marketId,
          generation: 1n,
          outcome: 'ready',
          startedAt: run!.startedAt,
          detail: { planStamp },
        });
        await requestMarketMakerRefresh(tx, marketId, { normal: true });
      });
    }
    for (let i = 1; i < MARKET_SCAN_BATCH_MAX; i += 4)
      await Promise.all(Array.from({ length: Math.min(4, MARKET_SCAN_BATCH_MAX - i) }, delayed));
    const urgent = await open();
    await t.db.transaction(async (tx) => {
      await runMarketMakerCycle(tx, { marketId: urgent });
      await requestMarketMakerRefresh(tx, urgent);
    });
    const enqueue = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
    expect(await scanMarketMakers(t.db, enqueue)).toMatchObject({
      queued: MARKET_SCAN_BATCH_MAX,
      failed: 0,
    });
    expect(enqueue.mock.calls[0]).toEqual([urgent, 2n]);
    expect((await readMarketMakerRuntime(t.db, first))?.normalDueAt).toBeInstanceOf(Date);
  }, 180_000);

  it('publishes one committed book, no trade/tick for quotes, and a duplicate publishes nothing', async () => {
    const market = await opened();
    const publish = vi.fn<Publish>().mockImplementation(async () => {
      expect((await readMarketMakerRuntime(t.db, market.id))?.completedGeneration).toBe(1n);
      expect(
        await t.db.select().from(schema.orders).where(eq(schema.orders.marketId, market.id)),
      ).toHaveLength(2);
    });
    const enqueue = vi.fn().mockResolvedValue(undefined);
    expect(await refreshMarketMaker(t.db, market.id, publish, enqueue, logger)).toMatchObject({
      outcome: 'ready',
      placedOrders: 2,
      // Quotes fill nobody's resting order: no notice, no signal (#134).
      notifiedMembers: 0,
    });
    expect(publish.mock.calls.map(([, event]) => event.type)).toEqual(['market:book']);
    publish.mockClear();
    expect(await refreshMarketMaker(t.db, market.id, publish, enqueue, logger)).toMatchObject({
      outcome: 'skipped',
      reason: 'already_completed',
    });
    expect(publish).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('opens a market one admin made, submitted and approved alone at its open, funded, and quotes it (ADR-0219)', async () => {
    // #398 인수 조건 1: the review is one admin's (migration 0088). The only admin creates, edits,
    // submits and approves; the scheduled open is still ahead, then comes (a minute's scan).
    const alone = { createdBy: adminId, editedBy: [adminId], submittedBy: adminId };
    const ahead = await createScheduledMarket(t.db, {
      ...alone,
      approvedBy: adminId,
      liquiditySettings: settings,
      scheduledOpenAt: new Date(Date.now() + 60 * 60_000),
    });
    const { market, request } = await createScheduledMarket(t.db, {
      ...alone,
      approvedBy: adminId,
      liquiditySettings: settings,
    });
    expect(request).toMatchObject({ status: 'approved', requestedBy: adminId, decidedBy: adminId });
    await prepareMarketMakerOpening(t.db, market.id);
    const publish = vi.fn<Publish>().mockResolvedValue(undefined);
    expect(await openMarket(t.db, ahead.market.id, publish)).toMatchObject({
      outcome: 'skipped',
      reason: 'not_due',
    });
    const enqueue = vi.fn().mockResolvedValue(undefined);
    expect(await openDueMarkets(t.db, publish, enqueue)).toMatchObject({ opened: 1 });
    const [row] = await t.db
      .select({ status: schema.markets.status })
      .from(schema.markets)
      .where(eq(schema.markets.id, market.id));
    expect(row?.status).toBe('open');
    // The open-time allocation takes the self-decided approval (the INSERT trigger too).
    const allocations = await t.db
      .select()
      .from(schema.marketMakerAllocations)
      .where(eq(schema.marketMakerAllocations.marketId, market.id));
    expect(allocations).toEqual([
      expect.objectContaining({ approvalId: request.id, amountCoin: settings.budgetCoin }),
    ]);
    // And the bot posts its quotes.
    expect(await refreshMarketMaker(t.db, market.id, publish, enqueue, logger)).toMatchObject({
      outcome: 'ready',
      placedOrders: 2,
    });
    expect(
      await t.db.select().from(schema.orders).where(eq(schema.orders.marketId, market.id)),
    ).toHaveLength(2);
  });

  it('publishes a committed immediate fill once and enqueues the newer durable generation', async () => {
    const market = await opened();
    const a = (await createUser(t.db, { balanceCoin: 4_000n })).user.id;
    const b = (await createUser(t.db, { balanceCoin: 4_000n })).user.id;
    await mintTestPairs(t.db, { marketId: market.id, yesHolderId: a, noHolderId: b, qty: 1 });
    const resting = await placeTestOrder(t.db, {
      marketId: market.id,
      ownerId: a,
      outcome: 'YES',
      side: 'sell',
      limitPriceCoin: 1,
      qty: 1,
    });
    if (resting.kind !== 'placed') throw new Error('Resting sell fixture was not placed');
    const preparedFillCount = (await t.db.select().from(schema.fills)).length;
    const fillNotices = () =>
      t.db
        .select()
        .from(schema.notifications)
        .where(
          and(eq(schema.notifications.userId, a), eq(schema.notifications.type, 'order_filled')),
        );
    const publish = vi.fn<Publish>().mockImplementation(async (_channel, event) => {
      expect(await t.db.select().from(schema.fills)).toHaveLength(preparedFillCount + 1);
      expect(await readMarketMakerRuntime(t.db, market.id)).toMatchObject({
        completedGeneration: 1n,
        generation: 2n,
      });
      // The signal finds the notice committed (ADR-0157 결정 8).
      if (event.type === 'user:notification') expect(await fillNotices()).toHaveLength(1);
    });
    const enqueue = vi.fn().mockImplementation(async () => {
      expect(await readMarketMakerRuntime(t.db, market.id)).toMatchObject({
        completedGeneration: 1n,
        generation: 2n,
      });
    });
    const result = await refreshMarketMaker(t.db, market.id, publish, enqueue, logger);
    expect(result).toMatchObject({
      generation: '1',
      fills: 1,
      nextGeneration: '2',
      notifiedMembers: 1,
    });
    // BullMQ stores the job's result: the count, never whom it notified.
    expect(JSON.stringify(result)).not.toContain(a);
    for (const type of ['market:book', 'market:tick', 'market:trade']) {
      expect(publish.mock.calls.filter(([, event]) => event.type === type)).toHaveLength(1);
    }
    // #134 (ADR-0158): the bot filled A's resting sell, so A — and only A — gets the inbox
    // signal at the cycle's finish, beside A's balance and position snapshots.
    expect(publish.mock.calls.filter(([, event]) => event.type === 'user:notification')).toEqual([
      [userChannel(a), { type: 'user:notification', ts: result.finishedAt }],
    ]);
    // The same notice a member's fill gives (AC 8: nothing says the bot was the other side).
    expect(await fillNotices()).toEqual([
      expect.objectContaining({
        category: 'trade',
        target: { kind: 'order', orderId: resting.order.id },
        mergeKey: resting.order.id,
        params: expect.objectContaining({
          outcome: 'YES',
          side: 'sell',
          qty: '1',
          amountCoin: '1',
          fullyFilled: true,
        }) as unknown,
      }),
    ]);
    expect(enqueue).toHaveBeenCalledExactlyOnceWith(market.id, 2n);
    const publicEvents = publish.mock.calls.filter(([, event]) => event.type.startsWith('market:'));
    for (const [, event] of publicEvents) {
      expect(JSON.stringify(event)).not.toMatch(
        /generation|desiredEnabled|lastConfigVersion|riskReason/,
      );
    }
  });

  it('tells a resting owner whose 거래 is off nothing of the bot’s fill, its unread notice unchanged (#56, ADR-0162; 52-22·56-1)', async () => {
    const market = await opened();
    const a = (await createUser(t.db, { balanceCoin: 4_000n })).user.id;
    const b = (await createUser(t.db, { balanceCoin: 4_000n })).user.id;
    await mintTestPairs(t.db, { marketId: market.id, yesHolderId: a, noHolderId: b, qty: 2 });
    const resting = await placeTestOrder(t.db, {
      marketId: market.id,
      ownerId: a,
      outcome: 'YES',
      side: 'sell',
      limitPriceCoin: 1,
      qty: 2,
    });
    if (resting.kind !== 'placed') throw new Error('Resting sell fixture was not placed');
    // B takes one of A's two: A's notice (체결 1회), unread.
    const taken = await placeTestOrder(t.db, {
      marketId: market.id,
      ownerId: b,
      timeInForce: 'ioc',
      limitPriceCoin: 99,
      qty: 1,
    });
    expect(taken).toMatchObject({ kind: 'placed', order: { status: 'filled' } });
    const notices = () =>
      t.db.select().from(schema.notifications).where(eq(schema.notifications.userId, a));
    const before = await notices();
    expect(before).toEqual([
      expect.objectContaining({ type: 'order_filled', eventCount: 1, readAt: null }),
    ]);
    expect(await setNotificationCategory(t.db, a, 'trade', false)).toEqual(['trade']);
    const publish = vi.fn<Publish>().mockResolvedValue(undefined);
    const result = await refreshMarketMaker(t.db, market.id, publish, vi.fn(), logger);
    // The bot filled A's last one; nothing reached A — no merge, no signal, not counted.
    expect(result).toMatchObject({ fills: 1, notifiedMembers: 0 });
    const [order] = await t.db
      .select()
      .from(schema.orders)
      .where(eq(schema.orders.id, resting.order.id));
    expect(order).toMatchObject({ status: 'filled', filledQty: 2 });
    expect(await notices()).toEqual(before);
    expect(publish.mock.calls.filter(([, event]) => event.type === 'user:notification')).toEqual(
      [],
    );
  });

  describe('가격 변동 알림 of a bot fill (#146, ADR-0183)', () => {
    const HOUR = 3_600_000;
    /**
     * Both settings 승인됨 (5%p, 6 hours — 146-4), a bot market whose 시장가격 was 50 a day ago
     * and is 50 now, A's resting YES sell at 1 that the bot's first buy fills (a fill at YES 1,
     * −49%p), and A and a watcher W who does not trade, both with the market's switch on.
     */
    const prepared = async () => {
      for (const [definition, value] of [
        [PRICE_ALERT_SETTINGS.thresholdPp, 5],
        [PRICE_ALERT_SETTINGS.intervalHours, 6],
      ] as const) {
        await setReleaseSetting(t.db, { adminId, key: definition.key, status: 'approved', value });
      }
      const market = await opened();
      const user = async () => (await createUser(t.db, { balanceCoin: 4_000n })).user.id;
      const [x, y, a, b, w] = [
        await user(),
        await user(),
        await user(),
        await user(),
        await user(),
      ];
      await createFillRecord(t.db, {
        marketId: market.id,
        incomingOwnerId: x,
        restingOwnerId: y,
        priceCoin: 50,
        createdAt: new Date(Date.now() - 25 * HOUR),
      });
      await t.db
        .update(schema.markets)
        .set({ lastPrice: 50, lastFillAt: new Date(Date.now() - HOUR) })
        .where(eq(schema.markets.id, market.id));
      await mintTestPairs(t.db, { marketId: market.id, yesHolderId: a, noHolderId: b, qty: 1 });
      const resting = await placeTestOrder(t.db, {
        marketId: market.id,
        ownerId: a,
        outcome: 'YES',
        side: 'sell',
        limitPriceCoin: 1,
        qty: 1,
      });
      if (resting.kind !== 'placed') throw new Error('Resting sell fixture was not placed');
      for (const userId of [a, w])
        await createWatch(t.db, { userId, marketId: market.id, priceAlert: true });
      return { market, a, w };
    };
    const typesOf = async (userId: string) =>
      (
        await t.db
          .select({ type: schema.notifications.type })
          .from(schema.notifications)
          .where(eq(schema.notifications.userId, userId))
      )
        .map((row) => row.type)
        .sort();
    const signalled = (publish: Mock<Publish>) =>
      publish.mock.calls
        .filter(([, event]) => event.type === 'user:notification')
        .map(([channel]) => channel)
        .sort();

    it('signals the alerted watchers after COMMIT and counts only the fill notice (ADR-0183 결정 8)', async () => {
      const { market, a, w } = await prepared();
      const publish = vi.fn<Publish>().mockImplementation(async (channel, event) => {
        // The signal finds the alert committed (ADR-0157 결정 8).
        if (event.type === 'user:notification' && channel === userChannel(w))
          expect(await typesOf(w)).toEqual(['market_price_moved']);
      });
      const result = await refreshMarketMaker(
        t.db,
        market.id,
        publish,
        vi.fn().mockResolvedValue(undefined),
        logger,
      );
      // A's fill notice alone: W's alert — and A's own — would tell how many turned the switch on.
      expect(result).toMatchObject({ outcome: 'ready', fills: 1, notifiedMembers: 1 });
      expect(JSON.stringify(result)).not.toContain(a);
      expect(JSON.stringify(result)).not.toContain(w);
      expect(signalled(publish)).toEqual([userChannel(a), userChannel(w)].sort());
      for (const [, event] of publish.mock.calls.filter(
        ([, event]) => event.type === 'user:notification',
      ))
        expect(event).toEqual({ type: 'user:notification', ts: result.finishedAt });
      expect(await typesOf(a)).toEqual(['market_price_moved', 'order_filled']);
      const [alert] = await t.db
        .select()
        .from(schema.notifications)
        .where(
          and(
            eq(schema.notifications.userId, w),
            eq(schema.notifications.type, 'market_price_moved'),
          ),
        );
      expect(alert?.params).toEqual(expect.objectContaining({ lastPrice: 1, change: -49 }));
    });

    it('sends a watcher whose 가격 변동 is off no alert and no signal, the count unchanged (#56)', async () => {
      const { market, a, w } = await prepared();
      expect(await setNotificationCategory(t.db, w, 'price', false)).toEqual(['price']);
      const publish = vi.fn<Publish>().mockResolvedValue(undefined);
      const result = await refreshMarketMaker(t.db, market.id, publish, vi.fn(), logger);
      expect(result).toMatchObject({ fills: 1, notifiedMembers: 1 });
      expect(await typesOf(w)).toEqual([]);
      expect(await typesOf(a)).toEqual(['market_price_moved', 'order_filled']);
      expect(signalled(publish)).toEqual([userChannel(a)]);
    });

    it('counts nobody when the filled owner has 거래 off, though the price alert reaches and signals them', async () => {
      const { market, a, w } = await prepared();
      expect(await setNotificationCategory(t.db, a, 'trade', false)).toEqual(['trade']);
      const publish = vi.fn<Publish>().mockResolvedValue(undefined);
      const result = await refreshMarketMaker(t.db, market.id, publish, vi.fn(), logger);
      expect(result).toMatchObject({ fills: 1, notifiedMembers: 0 });
      expect(await typesOf(a)).toEqual(['market_price_moved']);
      expect(signalled(publish)).toEqual([userChannel(a), userChannel(w)].sort());
    });
  });

  it('rolls back economic writes before recording an error, emits nothing, and retries the same work', async () => {
    const market = await opened();
    const before = await t.db.select().from(schema.balances);
    let fail = true;
    const failing = new Proxy(t.db, {
      get(target, prop, receiver) {
        if (prop !== 'transaction') return Reflect.get(target, prop, receiver) as unknown;
        return (callback: Parameters<Db['transaction']>[0]) =>
          target.transaction(async (tx) => {
            const value = await callback(tx);
            if (fail) {
              fail = false;
              throw new Error('commit-boundary fixture failure');
            }
            return value;
          });
      },
    });
    const publish = vi.fn<Publish>().mockResolvedValue(undefined);
    const enqueue = vi.fn().mockResolvedValue(undefined);
    await expect(refreshMarketMaker(failing, market.id, publish, enqueue, logger)).rejects.toThrow(
      'commit-boundary fixture failure',
    );
    expect(await t.db.select().from(schema.orders)).toEqual([]);
    expect(await t.db.select().from(schema.balances)).toEqual(before);
    expect(await readMarketMakerRuntime(t.db, market.id)).toMatchObject({
      generation: 1n,
      completedGeneration: 0n,
      state: 'error',
      consecutiveFailures: 1,
      desiredEnabled: true,
    });
    expect(await t.db.select().from(schema.marketMakerRuns)).toHaveLength(1);
    expect(publish).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
    expect(await refreshMarketMaker(t.db, market.id, publish, enqueue, logger)).toMatchObject({
      outcome: 'ready',
      generation: '1',
    });
    expect(await readMarketMakerRuntime(t.db, market.id)).toMatchObject({
      completedGeneration: 1n,
      state: 'ready',
      consecutiveFailures: 0,
    });
  });

  it('the periodic scan preserves dirty generations, creates new work after settings change, and never backfills legacy markets', async () => {
    const market = await opened();
    const legacy = await createMarket(t.db, { status: 'open' });
    const enqueue = vi.fn().mockImplementation(async (id: string, generation: bigint) => {
      expect((await readMarketMakerRuntime(t.db, id))?.generation).toBe(generation);
    });
    expect(await scanMarketMakers(t.db, enqueue)).toMatchObject({ queued: 1, failed: 0 });
    expect(enqueue).toHaveBeenLastCalledWith(market.id, 1n);
    await scanMarketMakers(t.db, enqueue);
    expect(enqueue).toHaveBeenLastCalledWith(market.id, 1n);
    await refreshMarketMaker(t.db, market.id, () => Promise.resolve(), enqueue, logger);
    for (const key of [
      'market_maker.reduce_at_bp',
      'market_maker.halt_at_bp',
      'market_maker.reduce_ratio_bp',
    ]) {
      await setReleaseSetting(t.db, { adminId, key, value: 0, status: 'test' });
    }
    // A release setting changed since the idle bot's last cycle: it looks again at the next scan
    // (ADR-0213 결정 7; the idle interval's own tests are below).
    await scanMarketMakers(t.db, enqueue);
    expect(enqueue).toHaveBeenLastCalledWith(market.id, 2n);
    expect(await readMarketMakerRuntime(t.db, legacy.id)).toBeNull();
    const publish = vi.fn<Publish>().mockResolvedValue(undefined);
    await refreshMarketMaker(t.db, market.id, publish, enqueue, logger);
    expect(publish.mock.calls.map(([, event]) => event.type)).toEqual(['market:book']);
  });

  function failOneTransaction(afterCommit = false) {
    let first = true;
    return new Proxy(t.db, {
      get(target, prop, receiver) {
        if (prop !== 'transaction') return Reflect.get(target, prop, receiver) as unknown;
        return async (callback: Parameters<Db['transaction']>[0]) => {
          if (!first) return target.transaction(callback);
          first = false;
          if (afterCommit) {
            await target.transaction(callback);
            throw new Error('lost commit reply');
          }
          return target.transaction(async (tx) => {
            await callback(tx);
            throw new Error('rolled-back fixture failure');
          });
        };
      },
    });
  }

  it.each([
    { outcome: 'ready', attempt: 1 },
    { outcome: 'ready', attempt: 3 },
    { outcome: 'waiting', attempt: 1 },
    { outcome: 'waiting', attempt: 3 },
  ] as const)(
    'preserves the captured context when $outcome finalization fails in PostgreSQL on attempt $attempt',
    async ({ outcome, attempt }) => {
      const market = await opened();
      if (outcome === 'waiting') {
        await createMarketPause(t.db, {
          marketId: market.id,
          reason: 'ledger_failure',
          by: adminId,
        });
      }
      const before = (await readMarketMakerRuntime(t.db, market.id))!;
      const economicState = async () => ({
        balances: await t.db.select().from(schema.balances).orderBy(schema.balances.accountId),
        orders: await t.db.select().from(schema.orders).orderBy(schema.orders.id),
        fills: await t.db.select().from(schema.fills).orderBy(schema.fills.id),
        ledger: await t.db.select().from(schema.ledgerEntries).orderBy(schema.ledgerEntries.id),
        positions: await t.db
          .select()
          .from(schema.positions)
          .orderBy(schema.positions.marketId, schema.positions.userId, schema.positions.outcome),
      });
      const economicBefore = await economicState();
      const owner = createDb(testDbUrls()!.migrateUrl, {
        max: 1,
        applicationName: 'buddha-test-finish-boundary',
      });
      const publish = vi.fn<Publish>().mockResolvedValue(undefined);
      const enqueue = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
      try {
        // Fail the real INSERT in finish(), after any quote/lock writes. Only this first
        // transaction carries the test flag; rollback and the independent error record use
        // the real application path. The owner fixture never weakens a production guard.
        await owner.execute(
          sql.raw(`CREATE FUNCTION maker_test_finish_failure() RETURNS trigger
          LANGUAGE plpgsql AS $$ BEGIN
            IF current_setting('buddha.test_finish_failure', true) = 'on' THEN
              RAISE EXCEPTION 'cycle finish fixture rejection' USING ERRCODE = 'check_violation';
            END IF;
            RETURN NEW;
          END $$`),
        );
        await owner.execute(
          sql.raw(`CREATE TRIGGER maker_test_finish_failure
          BEFORE INSERT ON market_maker_runs
          FOR EACH ROW EXECUTE FUNCTION maker_test_finish_failure()`),
        );
        let first = true;
        const failing = new Proxy(t.db, {
          get(target, prop, receiver) {
            if (prop !== 'transaction') return Reflect.get(target, prop, receiver) as unknown;
            return (callback: Parameters<Db['transaction']>[0]) =>
              target.transaction(async (tx) => {
                if (first) {
                  first = false;
                  await tx.execute(sql`SET LOCAL buddha.test_finish_failure = 'on'`);
                }
                return callback(tx);
              });
          },
        });
        const error: unknown = await refreshMarketMaker(
          failing,
          market.id,
          publish,
          enqueue,
          logger,
          { attempt, maxAttempts: 3 },
        ).catch((cause: unknown) => cause);
        expect(await economicState()).toEqual(economicBefore);
        const stopped = attempt === 3;
        expect(await readMarketMakerRuntime(t.db, market.id)).toMatchObject({
          desiredEnabled: !stopped,
          state: stopped ? 'stopped' : 'error',
          reason: stopped ? 'retry_exhausted' : 'runtime_error',
          consecutiveFailures: before.consecutiveFailures + 1,
          generation: before.generation + (stopped ? 1n : 0n),
          controlGeneration: before.controlGeneration + (stopped ? 1n : 0n),
        });
        expect(error).toBeInstanceOf(MarketMakerCycleError);
        const captured = error as MarketMakerCycleError;
        expect(captured.context).toMatchObject({
          marketId: market.id,
          generation: before.generation,
          controlGeneration: before.controlGeneration,
        });
        expect(captured.cause).toMatchObject({
          cause: { code: '23514', message: 'cycle finish fixture rejection' },
        });
        const runs = await t.db.select().from(schema.marketMakerRuns);
        expect(runs.filter((run) => run.outcome === 'ready')).toHaveLength(0);
        expect(runs.filter((run) => run.outcome === 'error')).toEqual([
          expect.objectContaining({
            marketId: market.id,
            generation: before.generation,
            controlGeneration: before.controlGeneration,
            startedAt: captured.context.startedAt,
            reason: stopped ? 'retry_exhausted' : 'runtime_error',
          }),
        ]);
        // The held case keeps cleanup pending; a normal stopped market finishes its empty
        // cleanup. Neither branch publishes the rolled-back quotes or requeues failed work.
        expect((await readMarketMakerRuntime(t.db, market.id))?.completedGeneration).toBe(
          stopped && outcome === 'ready' ? before.generation + 1n : before.completedGeneration,
        );
        expect(publish).not.toHaveBeenCalled();
        expect(enqueue).not.toHaveBeenCalled();
      } finally {
        await owner.execute(
          sql.raw('DROP TRIGGER IF EXISTS maker_test_finish_failure ON market_maker_runs'),
        );
        await owner.execute(sql.raw('DROP FUNCTION IF EXISTS maker_test_finish_failure()'));
        await closeDb(owner);
      }
    },
  );

  it('exhaustion stops only this bot, safely clears its quotes, and never auto-restarts', async () => {
    const market = await opened();
    const other = await opened();
    const publish = vi.fn<Publish>().mockResolvedValue(undefined);
    const enqueue = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
    await refreshMarketMaker(t.db, market.id, publish, enqueue, logger);
    const person = (await createUser(t.db, { balanceCoin: 1_000n })).user.id;
    const humanOrder = await placeTestOrder(t.db, {
      marketId: market.id,
      ownerId: person,
      outcome: 'YES',
      side: 'buy',
      limitPriceCoin: 1,
      qty: 1,
    });
    if (humanOrder.kind !== 'placed') throw new Error('Human order fixture was not placed');
    // #54 (AC 3): a watcher and two holders of the market, whom the bot's stop tells nothing.
    const watcher = (await createUser(t.db)).user.id;
    await createWatch(t.db, { userId: watcher, marketId: market.id });
    await mintTestPairs(t.db, {
      marketId: market.id,
      yesHolderId: (await createUser(t.db, { balanceCoin: 1_000n })).user.id,
      noHolderId: (await createUser(t.db, { balanceCoin: 1_000n })).user.id,
      qty: 1,
    });
    const marketEvents = () =>
      t.db.select().from(schema.marketEvents).where(eq(schema.marketEvents.marketId, market.id));
    const eventsBefore = await marketEvents();
    await t.db.transaction((tx) => requestMarketMakerRefresh(tx, market.id));
    const before = (await readMarketMakerRuntime(t.db, market.id))!;
    publish.mockClear();
    for (const attempt of [1, 2, 3]) {
      await expect(
        refreshMarketMaker(failOneTransaction(), market.id, publish, enqueue, logger, {
          attempt,
          maxAttempts: 3,
        }),
      ).rejects.toThrow('rolled-back fixture failure');
      expect((await readMarketMakerRuntime(t.db, market.id))?.desiredEnabled).toBe(attempt < 3);
    }
    expect(await readMarketMakerRuntime(t.db, market.id)).toMatchObject({
      desiredEnabled: false,
      state: 'stopped',
      reason: 'retry_exhausted',
      controlGeneration: 2n,
      generation: before.generation + 1n,
      completedGeneration: before.generation + 1n,
      consecutiveFailures: 3,
    });
    const rows = await t.db
      .select()
      .from(schema.orders)
      .where(eq(schema.orders.marketId, market.id));
    expect(rows.filter((row) => row.status === 'open').map((row) => row.id)).toEqual([
      humanOrder.order.id,
    ]);
    // The stop cleanup cancels the bot's quotes only: no fill, so no user:notification (#134).
    expect(publish.mock.calls.map(([, event]) => event.type)).toEqual(['market:book']);
    // The bot's stop is no market state (N01 §8, #54 AC 3): no event, no notice to anyone.
    expect(await marketEvents()).toEqual(eventsBefore);
    expect(await t.db.select().from(schema.notifications)).toEqual([]);
    expect(await readMarketMakerRuntime(t.db, other.id)).toMatchObject({
      desiredEnabled: true,
      controlGeneration: 1n,
    });
    enqueue.mockClear();
    await scanMarketMakers(t.db, enqueue);
    expect(enqueue.mock.calls.map(([id]) => id)).toEqual([other.id]);
    const counterparty = (await createUser(t.db, { balanceCoin: 1_000n })).user.id;
    const humanTrade = await placeTestOrder(t.db, {
      marketId: market.id,
      ownerId: counterparty,
      outcome: 'NO',
      side: 'buy',
      limitPriceCoin: 99,
      qty: 1,
    });
    if (humanTrade.kind !== 'placed') throw new Error('Human trade fixture was not placed');
    expect(humanTrade.fills).toHaveLength(1);
    expect(humanTrade.fills[0]!.restingOrderId).toBe(humanOrder.order.id);
    expect(
      (await t.db.select().from(schema.markets).where(eq(schema.markets.id, market.id)))[0]!.status,
    ).toBe('open');
    expect(await refreshMarketMaker(t.db, market.id, publish, enqueue, logger)).toMatchObject({
      outcome: 'skipped',
    });
    await expect(
      t.db
        .update(schema.marketMakerRuntime)
        .set({ desiredEnabled: true })
        .where(eq(schema.marketMakerRuntime.marketId, market.id)),
    ).rejects.toThrow();
  });

  it('a lost success reply on the final attempt records evidence without stopping the committed generation', async () => {
    const market = await opened();
    await expect(
      refreshMarketMaker(failOneTransaction(true), market.id, vi.fn(), vi.fn(), logger, {
        attempt: 3,
        maxAttempts: 3,
      }),
    ).rejects.toThrow('lost commit reply');
    expect(await readMarketMakerRuntime(t.db, market.id)).toMatchObject({
      desiredEnabled: true,
      state: 'ready',
      controlGeneration: 1n,
      completedGeneration: 1n,
    });
    expect(await t.db.select().from(schema.marketMakerRuns)).toHaveLength(2);
  });

  it('keeps held locks after stopping, ignores old control failures, and leaves cleanup pending', async () => {
    const market = await opened();
    const publish = vi.fn<Publish>().mockResolvedValue(undefined);
    const enqueue = vi.fn().mockResolvedValue(undefined);
    await refreshMarketMaker(t.db, market.id, publish, enqueue, logger);
    await t.db.transaction((tx) => requestMarketMakerRefresh(tx, market.id));
    const current = (await readMarketMakerRuntime(t.db, market.id))!;
    await createMarketPause(t.db, { marketId: market.id, reason: 'ledger_failure', by: adminId });
    const ordersBefore = await t.db.select().from(schema.orders);
    const balancesBefore = await t.db.select().from(schema.balances);
    publish.mockClear();
    await expect(
      refreshMarketMaker(failOneTransaction(), market.id, publish, enqueue, logger, {
        attempt: 3,
        maxAttempts: 3,
      }),
    ).rejects.toThrow('rolled-back fixture failure');
    expect(await t.db.select().from(schema.orders)).toEqual(ordersBefore);
    expect(await t.db.select().from(schema.balances)).toEqual(balancesBefore);
    expect(publish).not.toHaveBeenCalled();
    const stopped = (await readMarketMakerRuntime(t.db, market.id))!;
    expect(stopped).toMatchObject({
      desiredEnabled: false,
      state: 'stopped',
      reason: 'retry_exhausted',
      controlGeneration: 2n,
    });
    expect(stopped.generation).toBeGreaterThan(stopped.completedGeneration);
    const late = await t.db.transaction((tx) =>
      recordMarketMakerRun(tx, {
        marketId: market.id,
        generation: current.generation,
        controlGeneration: current.controlGeneration,
        outcome: 'error',
        retryExhausted: true,
        error: 'late old-control failure',
        startedAt: new Date(),
      }),
    );
    expect(late?.stale).toBe(true);
    expect(await readMarketMakerRuntime(t.db, market.id)).toEqual(stopped);
    await scanMarketMakers(t.db, enqueue);
    expect(enqueue).toHaveBeenLastCalledWith(market.id, stopped.generation);
  });

  // --- the idle refresh (ADR-0213 결정 7) ------------------------------------------------------
  it('gives an idle completed bot a new generation at the tenth scan after its last cycle, not the ninth', async () => {
    const market = await opened();
    const enqueue = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
    await refreshMarketMaker(t.db, market.id, vi.fn(), enqueue, logger);
    expect(await readMarketMakerRuntime(t.db, market.id)).toMatchObject({
      generation: 1n,
      completedGeneration: 1n,
    });
    enqueue.mockClear();
    // Just completed: nothing, and no generation spent.
    expect(await scanMarketMakers(t.db, enqueue)).toMatchObject({ queued: 0, failed: 0 });
    expect(enqueue).not.toHaveBeenCalled();
    // The scan this many seconds after the last cycle, and whether the bot is due then. A cycle
    // finishes a few seconds after the scan that queued it, so the tenth scan finds it a few
    // seconds short of the interval: the slack takes it there rather than at the eleventh, and the
    // ninth, a minute short, stays clear of it.
    const interval = MARKET_MAKER_IDLE_REFRESH_MINUTES * 60;
    for (const [seconds, due] of [
      [interval - 60, false],
      [interval - IDLE_REFRESH_SLACK_SECONDS, false],
      [interval - 5, true],
      [interval, true],
      [interval + 60, true],
    ] as const) {
      const { generation } = (await readMarketMakerRuntime(t.db, market.id))!;
      enqueue.mockClear();
      expect(await scanLater(market.id, seconds, enqueue), `${seconds} s`).toMatchObject({
        queued: due ? 1 : 0,
        failed: 0,
      });
      expect(enqueue.mock.calls, `${seconds} s`).toEqual(due ? [[market.id, generation + 1n]] : []);
      if (!due) {
        expect((await readMarketMakerRuntime(t.db, market.id))?.generation).toBe(generation);
        continue;
      }
      // The new generation is dirty, so every minute's scan takes it until a cycle completes it.
      await scanMarketMakers(t.db, enqueue);
      expect(enqueue).toHaveBeenLastCalledWith(market.id, generation + 1n);
      await refreshMarketMaker(t.db, market.id, vi.fn(), vi.fn(), logger);
      expect(await readMarketMakerRuntime(t.db, market.id)).toMatchObject({
        generation: generation + 1n,
        completedGeneration: generation + 1n,
      });
    }
  });

  it('picks up at the next scan a completed bot touched since its last attempt', async () => {
    const market = await opened();
    const enqueue = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
    await refreshMarketMaker(t.db, market.id, vi.fn(), enqueue, logger);
    enqueue.mockClear();
    // A write to the runtime the last cycle did not see (`updated_at` after `last_attempt_at`).
    await t.db
      .update(schema.marketMakerRuntime)
      .set({ updatedAt: sql`${schema.marketMakerRuntime.lastAttemptAt} + interval '1 second'` })
      .where(eq(schema.marketMakerRuntime.marketId, market.id));
    await scanMarketMakers(t.db, enqueue);
    expect(enqueue.mock.calls).toEqual([[market.id, 2n]]);
  });

  it('wakes an idle bot at the next scan when a release setting changes after its last cycle', async () => {
    const market = await opened();
    const other = await opened();
    const enqueue = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
    await refreshMarketMaker(t.db, market.id, vi.fn(), enqueue, logger);
    await refreshMarketMaker(t.db, other.id, vi.fn(), enqueue, logger);
    enqueue.mockClear();
    await scanMarketMakers(t.db, enqueue);
    expect(enqueue).not.toHaveBeenCalled();
    // Any change wakes every idle bot once: here a risk stage moved within its valid range.
    await setReleaseSetting(t.db, {
      adminId,
      key: 'market_maker.halt_at_bp',
      value: 9500,
      status: 'test',
    });
    await scanMarketMakers(t.db, enqueue);
    expect(enqueue.mock.calls).toEqual(
      expect.arrayContaining([
        [market.id, 2n],
        [other.id, 2n],
      ]),
    );
    expect(enqueue).toHaveBeenCalledTimes(2);
    // Each looks once: after its cycle the change is behind it again.
    expect(await refreshMarketMaker(t.db, market.id, vi.fn(), enqueue, logger)).toMatchObject({
      outcome: 'ready',
    });
    enqueue.mockClear();
    await scanMarketMakers(t.db, enqueue);
    expect(enqueue.mock.calls).toEqual([[other.id, 2n]]);
    // The emergency stop of every bot (331-2) is such a change: the idle bot does not wait the
    // interval, and its next cycle stops quoting.
    await setReleaseSetting(t.db, {
      adminId,
      key: 'market_maker.halt_at_bp',
      value: 0,
      status: 'test',
    });
    enqueue.mockClear();
    await scanMarketMakers(t.db, enqueue);
    expect(enqueue).toHaveBeenCalledWith(market.id, 3n);
    expect(await refreshMarketMaker(t.db, market.id, vi.fn(), enqueue, logger)).toMatchObject({
      outcome: 'waiting',
    });
  });

  it('wakes an idle bot at the next scan when its market resumes (재개) after its last cycle', async () => {
    const market = await opened();
    const enqueue = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
    await refreshMarketMaker(t.db, market.id, vi.fn(), enqueue, logger);
    enqueue.mockClear();
    // A pause and its approved 재개 (the pause cancelled the bot's quotes), within the interval.
    await resumeMarket(t.db, market.id);
    expect(await readMarketMakerRuntime(t.db, market.id)).toMatchObject({
      generation: 1n,
      completedGeneration: 1n,
    });
    await scanMarketMakers(t.db, enqueue);
    expect(enqueue.mock.calls).toEqual([[market.id, 2n]]);
  });

  it('weighs the rule again under the lock: a cycle that completes after the select is not woken again', async () => {
    const market = await opened();
    const enqueue = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
    await refreshMarketMaker(t.db, market.id, vi.fn(), enqueue, logger);
    // A release setting changed after its last cycle: the scan's select picks the bot.
    await setReleaseSetting(t.db, {
      adminId,
      key: 'market_maker.halt_at_bp',
      value: 9500,
      status: 'test',
    });
    // Between that select and the scan's lock of the market, a refresh (a control, or the job an
    // earlier scan queued) runs a cycle that reads the change and completes.
    let raced = false;
    const racing = new Proxy(t.db, {
      get(target, prop, receiver) {
        if (prop !== 'transaction') return Reflect.get(target, prop, receiver) as unknown;
        return async (callback: Parameters<Db['transaction']>[0]) => {
          if (!raced) {
            raced = true;
            await target.transaction((tx) => requestMarketMakerRefresh(tx, market.id));
            await refreshMarketMaker(target, market.id, vi.fn(), vi.fn(), logger);
          }
          return target.transaction(callback);
        };
      },
    });
    enqueue.mockClear();
    expect(await scanMarketMakers(racing, enqueue)).toMatchObject({
      queued: 0,
      skipped: 1,
      failed: 0,
    });
    expect(raced).toBe(true);
    expect(enqueue).not.toHaveBeenCalled();
    // The raced cycle's generation, completed; the scan spent none.
    expect(await readMarketMakerRuntime(t.db, market.id)).toMatchObject({
      generation: 2n,
      completedGeneration: 2n,
    });
  });

  it('keeps scanning a dirty bot every minute, waiting, failed or stopped, however fresh its last attempt', async () => {
    const waiting = await opened();
    const failed = await opened();
    const stopped = await opened();
    const enqueue = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
    // A failed attempt, retried: its generation is not completed.
    await expect(
      refreshMarketMaker(failOneTransaction(), failed.id, vi.fn(), enqueue, logger, {
        attempt: 1,
        maxAttempts: 3,
      }),
    ).rejects.toThrow('rolled-back fixture failure');
    // Waiting on a hold: the generation stays dirty, the attempt just made.
    await createMarketPause(t.db, { marketId: waiting.id, reason: 'ledger_failure', by: adminId });
    expect(await refreshMarketMaker(t.db, waiting.id, vi.fn(), enqueue, logger)).toMatchObject({
      outcome: 'waiting',
      reason: 'ledger_hold',
    });
    // Stopped by exhaustion with its cleanup still pending (held locks of a paused market).
    await refreshMarketMaker(t.db, stopped.id, vi.fn(), enqueue, logger);
    await t.db.transaction((tx) => requestMarketMakerRefresh(tx, stopped.id));
    await createMarketPause(t.db, { marketId: stopped.id, reason: 'ledger_failure', by: adminId });
    await expect(
      refreshMarketMaker(failOneTransaction(), stopped.id, vi.fn(), enqueue, logger, {
        attempt: 3,
        maxAttempts: 3,
      }),
    ).rejects.toThrow('rolled-back fixture failure');
    const runtimes = {
      waiting: (await readMarketMakerRuntime(t.db, waiting.id))!,
      failed: (await readMarketMakerRuntime(t.db, failed.id))!,
      stopped: (await readMarketMakerRuntime(t.db, stopped.id))!,
    };
    expect(runtimes.waiting.generation).toBeGreaterThan(runtimes.waiting.completedGeneration);
    expect(runtimes.failed).toMatchObject({ desiredEnabled: true, state: 'error' });
    expect(runtimes.failed.lastAttemptAt).not.toBeNull();
    expect(runtimes.failed.generation).toBeGreaterThan(runtimes.failed.completedGeneration);
    expect(runtimes.stopped).toMatchObject({ desiredEnabled: false, state: 'stopped' });
    expect(runtimes.stopped.generation).toBeGreaterThan(runtimes.stopped.completedGeneration);
    enqueue.mockClear();
    for (let minute = 0; minute < 2; minute++) {
      await scanMarketMakers(t.db, enqueue);
    }
    const calls = (id: string) => enqueue.mock.calls.filter(([marketId]) => marketId === id);
    expect(calls(waiting.id)).toEqual([
      [waiting.id, runtimes.waiting.generation],
      [waiting.id, runtimes.waiting.generation],
    ]);
    expect(calls(failed.id)).toEqual([
      [failed.id, runtimes.failed.generation],
      [failed.id, runtimes.failed.generation],
    ]);
    expect(calls(stopped.id)).toEqual([
      [stopped.id, runtimes.stopped.generation],
      [stopped.id, runtimes.stopped.generation],
    ]);
  });

  it('normal final-attempt waiting never stops the bot or increments failures', async () => {
    const market = await opened();
    await createMarketPause(t.db, { marketId: market.id, reason: 'ledger_failure', by: adminId });
    expect(
      await refreshMarketMaker(t.db, market.id, vi.fn(), vi.fn(), logger, {
        attempt: 3,
        maxAttempts: 3,
      }),
    ).toMatchObject({ outcome: 'waiting', reason: 'ledger_hold' });
    expect(await readMarketMakerRuntime(t.db, market.id)).toMatchObject({
      desiredEnabled: true,
      consecutiveFailures: 0,
      controlGeneration: 1n,
    });
  });

  it.each([0, 2])(
    'a lost waiting reply on the final attempt preserves its committed runtime after %i prior failures',
    async (priorFailures) => {
      const market = await opened();
      await createMarketPause(t.db, { marketId: market.id, reason: 'ledger_failure', by: adminId });
      for (let attempt = 1; attempt <= priorFailures; attempt++) {
        await expect(
          refreshMarketMaker(failOneTransaction(), market.id, vi.fn(), vi.fn(), logger, {
            attempt,
            maxAttempts: 3,
          }),
        ).rejects.toThrow('rolled-back fixture failure');
      }
      const before = (await readMarketMakerRuntime(t.db, market.id))!;
      const publish = vi.fn<Publish>().mockResolvedValue(undefined);
      const enqueue = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
      await expect(
        refreshMarketMaker(failOneTransaction(true), market.id, publish, enqueue, logger, {
          attempt: 3,
          maxAttempts: 3,
        }),
      ).rejects.toThrow('lost commit reply');
      expect(await readMarketMakerRuntime(t.db, market.id)).toMatchObject({
        desiredEnabled: true,
        state: 'waiting',
        reason: 'ledger_hold',
        generation: before.generation,
        controlGeneration: before.controlGeneration,
        completedGeneration: before.completedGeneration,
        consecutiveFailures: before.consecutiveFailures,
        lastFailureAt: before.lastFailureAt,
        lastError: before.lastError,
      });
      const runs = await t.db.select().from(schema.marketMakerRuns);
      expect(runs.filter((run) => run.outcome === 'waiting')).toHaveLength(1);
      expect(runs.filter((run) => run.outcome === 'error')).toHaveLength(priorFailures + 1);
      expect(publish).not.toHaveBeenCalled();
      expect(enqueue).not.toHaveBeenCalled();
    },
  );

  it('an older waiting run does not disguise a later real rollback of the same generation', async () => {
    const market = await opened();
    await createMarketPause(t.db, { marketId: market.id, reason: 'ledger_failure', by: adminId });
    await refreshMarketMaker(t.db, market.id, vi.fn(), vi.fn(), logger);
    const [prior] = await t.db.select().from(schema.marketMakerRuns);
    const before = (await readMarketMakerRuntime(t.db, market.id))!;
    expect(prior!.outcome).toBe('waiting');
    await expect(
      refreshMarketMaker(failOneTransaction(), market.id, vi.fn(), vi.fn(), logger, {
        attempt: 3,
        maxAttempts: 3,
      }),
    ).rejects.toThrow('rolled-back fixture failure');
    expect(await readMarketMakerRuntime(t.db, market.id)).toMatchObject({
      desiredEnabled: false,
      state: 'stopped',
      reason: 'retry_exhausted',
      controlGeneration: before.controlGeneration + 1n,
      consecutiveFailures: before.consecutiveFailures + 1,
    });
    const kept = await t.db
      .select()
      .from(schema.marketMakerRuns)
      .where(eq(schema.marketMakerRuns.id, prior!.id));
    expect(kept).toEqual([prior]);
  });

  it('a supplied UUID from another market cannot suppress a real final failure', async () => {
    const other = await opened();
    await createMarketPause(t.db, { marketId: other.id, reason: 'ledger_failure', by: adminId });
    await refreshMarketMaker(t.db, other.id, vi.fn(), vi.fn(), logger);
    const [prior] = await t.db.select().from(schema.marketMakerRuns);
    const market = await opened();
    const current = (await readMarketMakerRuntime(t.db, market.id))!;
    const recorded = await t.db.transaction((tx) =>
      recordMarketMakerRun(tx, {
        marketId: market.id,
        generation: current.generation,
        controlGeneration: current.controlGeneration,
        returnedRunId: prior!.id,
        startedAt: prior!.startedAt,
        outcome: 'error',
        retryExhausted: true,
        error: 'different market attempt',
      }),
    );
    expect(recorded?.stale).toBe(false);
    expect(recorded?.runtime).toMatchObject({ desiredEnabled: false, consecutiveFailures: 1 });
  });

  it('checks the current hold before stale queued work and preserves its locks and public silence', async () => {
    const market = await opened();
    await refreshMarketMaker(
      t.db,
      market.id,
      () => Promise.resolve(),
      () => Promise.resolve(),
      logger,
    );
    await t.db.transaction((tx) => requestMarketMakerRefresh(tx, market.id));
    await createMarketPause(t.db, { marketId: market.id, reason: 'ledger_failure', by: adminId });
    const before = await t.db.select().from(schema.orders);
    const balances = await t.db.select().from(schema.balances);
    const publish = vi.fn<Publish>().mockResolvedValue(undefined);
    expect(
      await refreshMarketMaker(t.db, market.id, publish, () => Promise.resolve(), logger),
    ).toMatchObject({ outcome: 'waiting', generation: '2', reason: 'ledger_hold' });
    expect(await t.db.select().from(schema.orders)).toEqual(before);
    expect(await t.db.select().from(schema.balances)).toEqual(balances);
    expect(publish).not.toHaveBeenCalled();
  });
});
