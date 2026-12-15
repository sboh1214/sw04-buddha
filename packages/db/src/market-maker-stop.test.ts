import {
  MARKET_MAKER_OPERATION_KIND,
  MARKET_MAKER_HALT_AT_BP_SETTING,
  type MarketMakerControlChange,
} from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { waitForLockWaiter } from './test/wait.js';
import { prepareMarketMakerOpening } from './test/ledger.js';
import { openScheduledMarket } from './market-open.js';
import { sqlStateOf } from './error-message.js';
import {
  applyMarketMakerControl,
  prepareMarketMakerControlRequest,
  stopAllMarketMakerOrders,
} from './market-maker-control.js';
import { runMarketMakerCycle } from './market-maker-cycle.js';
import { readMarketMakerRiskSnapshot } from './market-maker-risk.js';
import { readMarketMakerRuntime, requestMarketMakerRefresh } from './market-maker-runtime.js';
import { readLiveBook } from './orders.js';
import { adminActions, approvalRequests, marketMakerControls } from './schema/index.js';
import {
  createApprovalRequest,
  createOpenedMarket,
  createScheduledMarket,
  createUser,
  setReleaseSetting,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { checkOrderInvariants, openOrderIntake, placeTestOrder, tradeOnce } from './test/orders.js';
import { clockTimestamp, lockMarket } from './tx-helpers.js';

describe.skipIf(!hasTestDb())('one-admin maker operations (#422)', () => {
  let t: TestDb;
  let adminId: string;
  const reason = '시장 호가 상태 확인';
  const opened = async (marked = true) =>
    (await createOpenedMarket(t.db, { m15Rules: marked })).market.id;
  const cycle = (marketId: string) =>
    t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId }));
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
  const execute = (marketId: string, change: MarketMakerControlChange, apply = true) =>
    t.db.transaction(async (tx) => {
      const r = (await readMarketMakerRuntime(tx, marketId))!;
      const payload = await prepareMarketMakerControlRequest(tx, marketId, adminId, {
        change,
        baseVersion: r.lastConfigVersion,
        baseControlGeneration: String(r.controlGeneration),
        expectedAccountId: adminId,
        reason,
      });
      const at = await clockTimestamp(tx);
      const a = await createApprovalRequest(tx as unknown as TestDb['db'], {
        kind: MARKET_MAKER_OPERATION_KIND,
        requestedBy: adminId,
        reason,
        requestedAt: new Date(at.getTime() - 1),
        targetType: 'market',
        targetId: marketId,
        payload,
        decision: { status: 'approved', by: adminId, reason, at },
      });
      return apply ? applyMarketMakerControl(tx, { approvalId: a.id }) : null;
    });
  const stopAll = () =>
    t.db.transaction((tx) =>
      stopAllMarketMakerOrders(tx, adminId, reason, () =>
        setReleaseSetting(tx as unknown as TestDb['db'], {
          adminId,
          status: 'undecided',
          key: MARKET_MAKER_HALT_AT_BP_SETTING.key,
          value: null,
        }),
      ),
    );
  it('serializes a scheduled opening with the stop even before the first order', async () => {
    const { market } = await createScheduledMarket(t.db);
    await prepareMarketMakerOpening(t.db, market.id);
    let stop: ReturnType<typeof stopAll> | undefined;
    await t.db.transaction(async (tx) => {
      await lockMarket(tx, market.id);
      expect(
        await openScheduledMarket(tx, {
          market,
          now: await clockTimestamp(tx),
          source: 'job',
          actorId: null,
        }),
      ).toMatchObject({ opened: true });
      stop = stopAll();
      await Promise.race([
        waitForLockWaiter(t.db.$client, 'global stop waits for opening'),
        stop.then(() => {
          throw new Error('stop committed before opening');
        }),
      ]);
    });
    await stop;
    expect(await cycle(market.id)).toMatchObject({
      outcome: 'waiting',
      reason: 'risk_settings_missing',
    });
  });
  it('fences a standalone maker order during a global stop and afterwards on an empty market', async () => {
    const marketId = await opened();
    const risk = await readMarketMakerRiskSnapshot(t.db, marketId);
    if (risk.kind !== 'ready') throw new Error(risk.reason);
    const place = () => placeTestOrder(t.db, { marketId, ownerId: risk.ownerId });
    const refused = { kind: 'bot_risk_rejected', reason: 'unavailable' };
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('buddha:bot_supply'), 1)`);
      expect(await place()).toMatchObject(refused);
    });
    expect((await stopAll()).stoppedMarkets).toBe(0);
    expect(await place()).toMatchObject(refused);
    expect(await readLiveBook(t.db, marketId)).toEqual([]);
  });
  it('executes both directions as one administrator and preserves the actual inventory and limits', async () => {
    const id = await opened();
    const risk = await readMarketMakerRiskSnapshot(t.db, id);
    if (risk.kind !== 'ready') throw new Error(risk.reason);
    await tradeOnce(t.db, id, { yesOwner: risk.ownerId, qty: 2 });
    await cycle(id);
    expect((await readLiveBook(t.db, id)).length).toBeGreaterThan(0);
    const before = await readMarketMakerRiskSnapshot(t.db, id);
    expect(await execute(id, { action: 'stop' })).toMatchObject({
      execution: { action: 'stop', requestedBy: adminId, approvedBy: adminId },
    });
    expect(await readLiveBook(t.db, id)).toEqual([]);
    expect(await readMarketMakerRuntime(t.db, id)).toMatchObject({
      desiredEnabled: false,
      reason: 'operator_stopped',
    });
    expect(await execute(id, { action: 'resume' })).toMatchObject({
      execution: { action: 'resume', requestedBy: adminId, approvedBy: adminId },
    });
    const after = await readMarketMakerRiskSnapshot(t.db, id);
    if (before.kind !== 'ready' || after.kind !== 'ready') throw new Error('inconsistent assets');
    expect(after.book).toEqual(before.book);
    expect(after.limits).toEqual(before.limits);
    expect(after.trialRemainingQty).toBeUndefined();
    expect(await t.db.select().from(marketMakerControls)).toHaveLength(2);
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  });
  it('refuses to commit a pending immediate operation for execution in a later transaction', async () => {
    const marketId = await opened();
    const pending = t.db.transaction(async (tx) => {
      const runtime = (await readMarketMakerRuntime(tx, marketId))!;
      const payload = await prepareMarketMakerControlRequest(tx, marketId, adminId, {
        change: { action: 'stop' },
        baseVersion: runtime.lastConfigVersion,
        baseControlGeneration: String(runtime.controlGeneration),
        expectedAccountId: adminId,
        reason,
      });
      const [inserted] = await tx
        .insert(approvalRequests)
        .values({
          kind: MARKET_MAKER_OPERATION_KIND,
          targetType: 'market',
          targetId: marketId,
          payload,
          requestedBy: adminId,
          requestReason: reason,
          requestedAt: await clockTimestamp(tx),
        })
        .returning();
      expect(inserted?.status).toBe('pending');
    });
    await expect(pending).rejects.toSatisfy((error: unknown) => sqlStateOf(error) === '23514');
    expect(
      await t.db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.kind, MARKET_MAKER_OPERATION_KIND)),
    ).toEqual([]);
    expect(await t.db.select().from(marketMakerControls)).toEqual([]);
    expect((await readMarketMakerRuntime(t.db, marketId))?.controlGeneration).toBe(1n);
  });
  it('does not accept an approval without execution or allow a one-admin treasury increase', async () => {
    const id = await opened();
    await expect(execute(id, { action: 'stop' }, false)).rejects.toThrow();
    const change = {
      action: 'increase',
      additionalCoin: '50',
      demand: {
        from: '2020-01-01T00:00:00.000Z',
        to: '2020-01-02T00:00:00.000Z',
        independentParticipants: '독립 참여 근거',
        bidirectionalTrading: '양방향 거래 근거',
        actualDemand: '실제 수요 근거',
      },
    } as const;
    await expect(execute(id, change)).rejects.toMatchObject({ code: 'approval' });
    expect(await t.db.select().from(marketMakerControls)).toEqual([]);
    expect((await readMarketMakerRuntime(t.db, id))?.controlGeneration).toEqual(1n);
  });
  it('drains an uncommitted quote cycle and blocks later cycles until the risk setting is restored', async () => {
    const first = await opened(),
      second = await opened(false);
    await cycle(first);
    const owner = (await createUser(t.db, { balanceCoin: 1000n })).user.id;
    expect(
      await placeTestOrder(t.db, { marketId: first, ownerId: owner, limitPriceCoin: 1, qty: 1 }),
    ).toMatchObject({ kind: 'placed' });
    const ready = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    const pending = t.db.transaction(async (tx) => {
      await runMarketMakerCycle(tx, { marketId: second });
      ready.resolve();
      await release.promise;
    });
    await Promise.race([ready.promise, pending]);
    const stop = stopAll();
    try {
      const before = await Promise.race([
        stop.then(() => false),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 80)),
      ]);
      expect(before).toBe(true);
    } finally {
      release.resolve();
    }
    await pending;
    const result = await stop;
    expect(result.changedMarketIds.sort()).toEqual([first, second].sort());
    expect(result.stoppedMarkets).toBe(2);
    expect(result.heldMarkets).toBe(0);
    expect(result.refreshes).toHaveLength(2);
    expect(await readLiveBook(t.db, first)).toMatchObject([{ owner: { id: owner } }]);
    expect(await readLiveBook(t.db, second)).toEqual([]);
    for (const id of [first, second]) {
      await t.db.transaction((tx) => requestMarketMakerRefresh(tx, id));
      expect(await cycle(id)).toMatchObject({
        outcome: 'waiting',
        reason: 'risk_settings_missing',
      });
      expect((await readMarketMakerRuntime(t.db, id))?.desiredEnabled).toBe(true);
    }
    expect(
      await t.db.select().from(adminActions).where(eq(adminActions.type, 'market_maker_stop_all')),
    ).toMatchObject([{ adminId, payload: { reason, stoppedMarkets: 2 } }]);
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  });
});
