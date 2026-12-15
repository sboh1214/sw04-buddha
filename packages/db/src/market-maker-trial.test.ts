import {
  MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING as cap,
  MARKET_MAKER_PROTECTION_SETTINGS as settings,
  MARKET_MAKER_STAGE_SETTINGS,
} from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prepareMarketMakerControlRequest } from './market-maker-control.js';
import { readMarketMakerMetrics } from './market-maker-metrics.js';
import { enterMarketMakerProtection } from './market-maker-protection.js';
import {
  checkMarketMakerProtection,
  marketMakerProtectionCandidates,
} from './market-maker-protection-signals.js';
import { readMarketMakerRiskSnapshot } from './market-maker-risk.js';
import { readMarketMakerRuntime, recordMarketMakerRun } from './market-maker-runtime.js';
import { approveMarketMakerTrial } from './market-maker-trial.js';
import { marketMakerProtectionEvents as events, adminActions } from './schema/index.js';
import {
  createMarketPause,
  createOpenedMarket,
  createUser,
  resumeMarket,
  setReleaseSetting,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { openOrderIntake, passMarketClose, tradeOnce } from './test/orders.js';
import { waitForLockWaiter } from './test/wait.js';
import { clockTimestamp } from './tx-helpers.js';

describe.skipIf(!hasTestDb())('trial approval and incident fencing (#420)', () => {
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
  const set = (key: string, value: number) =>
    setReleaseSetting(t.db, { adminId, key, value, status: 'test' });
  const open = async (marked = true, configured = true) => {
    if (configured) await set(cap.key, 5);
    return (await createOpenedMarket(t.db, { m15Rules: marked })).market.id;
  };
  const enter = (marketId: string) =>
    t.db.transaction((tx) =>
      enterMarketMakerProtection(tx, {
        marketId,
        liquidityVersion: 1,
        controlGeneration: 1n,
        reason: 'directional_flow',
      }),
    );
  const operation = async (marketId: string) =>
    (
      await t.db.transaction((tx) => readMarketMakerMetrics(tx, marketId), {
        isolationLevel: 'repeatable read',
        accessMode: 'read only',
      })
    )?.operation;
  const input = async (marketId: string) => ({
    marketId,
    adminId,
    baseVersion: 1,
    baseControlGeneration: String(
      (await readMarketMakerRuntime(t.db, marketId))!.controlGeneration,
    ),
    incidentKey: (await operation(marketId))?.incidentKey ?? '0'.repeat(64),
    reason: '확인한 원인과 장부를 재점검함',
  });
  const approve = (request: Awaited<ReturnType<typeof input>>) =>
    t.db.transaction((tx) => approveMarketMakerTrial(tx, request));
  const resume = (request: Awaited<ReturnType<typeof input>>) =>
    t.db.transaction((tx) =>
      prepareMarketMakerControlRequest(tx, request.marketId, adminId, {
        expectedAccountId: adminId,
        baseVersion: 1,
        baseControlGeneration: request.baseControlGeneration,
        reason: request.reason,
        change: { action: 'resume' },
      }),
    );
  it('applies one concurrent approval, rolls back invalid or stale requests and keeps immutable evidence', async () => {
    const marketId = await open();
    await expect(approve(await input(marketId))).rejects.toMatchObject({ code: 'stale' });
    await enter(marketId);
    const request = await input(marketId);
    await expect(resume(request)).rejects.toMatchObject({ code: 'state' });
    await expect(approve({ ...request, baseVersion: 2 })).rejects.toMatchObject({ code: 'stale' });
    await expect(approve({ ...request, reason: '   ' })).rejects.toMatchObject({
      code: 'approval',
    });
    const results = await Promise.allSettled([approve(request), approve(request)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { code: 'stale' },
    });
    await expect(approve({ ...request, baseControlGeneration: '2' })).rejects.toMatchObject({
      code: 'stale',
    });
    const actions = await t.db
      .select()
      .from(adminActions)
      .where(eq(adminActions.type, 'market_maker_trial_approve'));
    expect(actions).toMatchObject([
      { adminId, targetId: marketId, payload: { limitQty: 5, incidentKey: request.incidentKey } },
    ]);
    expect(await t.db.select().from(events).orderBy(events.id)).toMatchObject([
      { state: 'protected' },
      { state: 'trial', trialActionId: actions[0]!.id, trialFaultCount: 0n, trialAfterFillId: 0n },
    ]);
    await expect(
      t.db.update(events).set({ trialStartImbalance: 2 }).where(eq(events.state, 'trial')),
    ).rejects.toThrow();
    await expect(t.db.delete(events).where(eq(events.state, 'trial'))).rejects.toThrow();
    expect(await operation(marketId)).toMatchObject({
      state: 'trial',
      trialRequired: false,
      trial: { limitQty: 5, remainingQty: 5 },
    });
  });
  it.each([
    [false, true],
    [true, false],
  ])('refuses marked=%s and configured=%s when either is missing', async (marked, configured) => {
    const marketId = await open(marked, configured);
    if (marked) await enter(marketId);
    expect((await operation(marketId))?.incidentKey).toBeUndefined();
    await expect(approve(await input(marketId))).rejects.toMatchObject({ code: 'settings' });
  });
  it('rejects a previously fetched incident while a worker failure is unresolved', async () => {
    const marketId = await open();
    await enter(marketId);
    const request = await input(marketId);
    expect(request.incidentKey).not.toBe('0'.repeat(64));
    const r = (await readMarketMakerRuntime(t.db, marketId))!;
    await t.db.transaction((tx) =>
      recordMarketMakerRun(tx, {
        marketId,
        generation: r.generation,
        controlGeneration: r.controlGeneration,
        startedAt: r.createdAt,
        outcome: 'error',
        reason: 'runtime_error',
        error: 'failed',
      }),
    );
    const failed = await readMarketMakerRuntime(t.db, marketId);
    expect(failed).toMatchObject({
      state: 'error',
      desiredEnabled: true,
      controlGeneration: r.controlGeneration,
    });
    const current = await operation(marketId);
    expect(current).toMatchObject({ state: 'fault', fault: 'execution_failed' });
    expect(current?.incidentKey).toBeUndefined();
    await expect(approve(request)).rejects.toMatchObject({ code: 'state' });
    expect(await readMarketMakerRuntime(t.db, marketId)).toEqual(failed);
    expect(await t.db.select().from(events)).toMatchObject([{ state: 'protected' }]);
  });
  it('serializes withdrawal of every required stage setting through approval commit', async () => {
    const marketId = await open();
    await enter(marketId);
    const request = await input(marketId);
    const unset = (key: string) =>
      setReleaseSetting(t.db, { adminId, key, status: 'undecided', value: null });
    const reduce = MARKET_MAKER_STAGE_SETTINGS[0].key;
    await unset(reduce);
    await expect(approve(request)).rejects.toMatchObject({ code: 'settings' });
    await set(reduce, 7000);
    let pending: Promise<void>[] = [];
    try {
      await t.db.transaction(async (tx) => {
        await approveMarketMakerTrial(tx, request);
        pending = MARKET_MAKER_STAGE_SETTINGS.map(({ key }) => unset(key));
        await waitForLockWaiter(t.db.$client, 'stage changes behind approval', pending.length);
      });
    } finally {
      await Promise.all(pending);
    }
    expect(await t.db.select().from(events).orderBy(events.id)).toMatchObject([
      { state: 'protected' },
      { state: 'trial' },
    ]);
  });
  it('refuses and rolls back the audit if the trial event insert waits past close', async () => {
    const marketId = await open();
    await enter(marketId);
    const request = await input(marketId);
    const before = await readMarketMakerRuntime(t.db, marketId);
    const closeAt = new Date((await clockTimestamp(t.db)).getTime() + 1800);
    await passMarketClose(t.db, marketId, closeAt);
    await t.asOwner('BEGIN');
    let pending!: Promise<unknown>;
    try {
      await t.asOwner('LOCK TABLE market_maker_protection_events IN SHARE MODE');
      pending = approve(request).catch((error: unknown) => error);
      await waitForLockWaiter(t.db.$client, 'trial event insert after audit');
      await t.db.execute(sql`SELECT pg_sleep_until(${closeAt.toISOString()}::timestamptz)`);
    } finally {
      await t.asOwner('ROLLBACK');
    }
    expect(await pending).toMatchObject({ code: 'close_passed' });
    expect(await readMarketMakerRuntime(t.db, marketId)).toEqual(before);
    expect(await t.db.select().from(events)).toMatchObject([{ state: 'protected' }]);
    expect(
      await t.db
        .select()
        .from(adminActions)
        .where(eq(adminActions.type, 'market_maker_trial_approve')),
    ).toEqual([]);
  });
  it('requires a new decision after each actual retry stop or resolved ledger failure', async () => {
    const marketId = await open();
    const r = (await readMarketMakerRuntime(t.db, marketId))!;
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
    const first = await input(marketId);
    await expect(resume(first)).rejects.toMatchObject({ code: 'state' });
    await approve(first);
    expect(await operation(marketId)).toMatchObject({ state: 'trial', trialRequired: false });
    await createMarketPause(t.db, { marketId, reason: 'ledger_failure' });
    await expect(approve(await input(marketId))).rejects.toMatchObject({ code: 'state' });
    await resumeMarket(t.db, marketId);
    const next = await input(marketId);
    expect(next.incidentKey).not.toBe(first.incidentKey);
    await expect(resume(next)).rejects.toMatchObject({ code: 'state' });
    await createMarketPause(t.db, { marketId, reason: 'ledger_failure' });
    await resumeMarket(t.db, marketId);
    await expect(approve(next)).rejects.toMatchObject({ code: 'stale' });
    await approve(await input(marketId));
    expect(await operation(marketId)).toMatchObject({ state: 'trial', trialRequired: false });
  });
  it('keeps the rolling directional signal active through trial approval', async () => {
    const marketId = await open();
    const bot = await readMarketMakerRiskSnapshot(t.db, marketId);
    if (bot.kind !== 'ready') throw new Error(bot.reason);
    const other = (await createUser(t.db, { balanceCoin: 10000n })).user.id;
    await tradeOnce(t.db, marketId, { yesOwner: bot.ownerId, noOwner: other, qty: 3 });
    await enter(marketId);
    const prior = await input(marketId);
    await approve(prior);
    await set(settings.windowSeconds.key, 60);
    await set(settings.minQty.key, 3);
    await set(settings.biasBp.key, 8000);
    expect(
      await marketMakerProtectionCandidates(t.db, [marketId], await clockTimestamp(t.db)),
    ).toEqual([marketId]);
    expect(await checkMarketMakerProtection(t.db, marketId)).not.toBeNull();
    expect(await operation(marketId)).toMatchObject({ state: 'protected', trialRequired: true });
    expect((await input(marketId)).incidentKey).not.toEqual(prior.incidentKey);
  });
});
