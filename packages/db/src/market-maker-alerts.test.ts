import {
  MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING as cap,
  MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS as observation,
} from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as outbox from './admin-alerts.js';
import { adminAlertRecipientIds } from './admin-alerts.js';
import * as operation from './market-maker-operation.js';
import { readMarketMakerMetrics } from './market-maker-metrics.js';
import { enterMarketMakerProtection } from './market-maker-protection.js';
import { readMarketMakerRiskSnapshot } from './market-maker-risk.js';
import {
  readMarketMakerRuntime,
  recordMarketMakerRun,
  requestMarketMakerRefresh,
} from './market-maker-runtime.js';
import { approveMarketMakerTrial } from './market-maker-trial.js';
import { checkMarketMakerTrial } from './market-maker-trial-observation.js';
import { runMarketReconciliation } from './reconciliation-audit.js';
import {
  adminAlerts,
  adminAlertDeliveries,
  marketMakerProtectionEvents as events,
  marketMakerRuns,
  orders,
  reconciliationHolds,
  reconciliationResults,
} from './schema/index.js';
import {
  createMarketPause,
  createOpenedMarket,
  createUser,
  setReleaseSetting,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { damageActualCoinForTest } from './test/ledger.js';
import { openOrderIntake, passMarketClose, placeTestOrder, tradeOnce } from './test/orders.js';

describe.skipIf(!hasTestDb())('maker incident outbox (#450)', () => {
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
  const open = async (m15Rules = true) => (await createOpenedMarket(t.db, { m15Rules })).market.id;
  const alerts = () => t.db.select().from(adminAlerts);
  const entries = () =>
    t.db.select().from(events).where(eq(events.state, 'protected')).orderBy(events.id);
  async function checkDeliveries() {
    const admins = await adminAlertRecipientIds(t.db);
    expect(admins).toContain(adminId);
    for (const alert of await alerts()) {
      expect(alert.urgency).toBe('urgent');
      expect(
        await t.db
          .select({
            id: adminAlertDeliveries.recipientId,
            channel: adminAlertDeliveries.channel,
            status: adminAlertDeliveries.status,
          })
          .from(adminAlertDeliveries)
          .where(eq(adminAlertDeliveries.alertId, alert.id))
          .orderBy(adminAlertDeliveries.recipientId),
      ).toEqual(admins.map((id) => ({ id, channel: 'sms', status: 'pending' })));
    }
  }
  const signal = (marketId: string) => ({
    marketId,
    controlGeneration: 1n,
    liquidityVersion: 1,
    reason: 'cumulative_risk' as const,
  });
  const protect = (marketId: string) =>
    t.db.transaction((tx) => enterMarketMakerProtection(tx, signal(marketId)));
  async function checkProtection(marketId: string, reasons: string[]) {
    const rows = await entries();
    expect(rows.map((entry) => entry.reason)).toEqual(reasons);
    const actual = await alerts();
    expect(actual).toHaveLength(rows.length);
    for (const entry of rows) {
      const eventId = String(entry.id);
      expect(actual).toContainEqual(
        expect.objectContaining({
          type: 'market_maker_protection',
          eventKey: `market:${marketId}:protection:${eventId}`,
          params: { marketId, eventId, reason: entry.reason },
        }),
      );
    }
    await checkDeliveries();
  }
  it('commits only the winning protection edge and its recipients together', async () => {
    const marketId = await open();
    await expect(
      t.db.transaction(async (tx) => {
        expect(await enterMarketMakerProtection(tx, signal(marketId))).toMatchObject({
          outcome: 'entered',
        });
        expect(await tx.select().from(adminAlerts)).toHaveLength(1);
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(await entries()).toEqual([]);
    expect(await alerts()).toEqual([]);
    expect(await t.db.select().from(adminAlertDeliveries)).toEqual([]);
    const attempts = await Promise.all([protect(marketId), protect(marketId)]);
    expect(attempts.map((a) => a.outcome).sort()).toEqual(['entered', 'unchanged']);
    await checkProtection(marketId, ['cumulative_risk']);
  });

  it.each(['trial_exhausted', 'trial_timeout'])(
    'only re-alerts when the trial returns to protection for %s',
    async (reason) => {
      const set = (key: string, value: number) =>
        setReleaseSetting(t.db, { adminId, key, value, status: 'test' });
      await set(cap.key, 5);
      await set(observation.minQty.key, 10);
      await set(observation.windowSeconds.key, 1);
      if (reason === 'trial_timeout') await set(observation.biasBp.key, 4000);
      const marketId = await open();
      const member = (await createUser(t.db, { balanceCoin: 10_000n })).user.id;
      const risk = await readMarketMakerRiskSnapshot(t.db, marketId);
      if (risk.kind !== 'ready') throw new Error(risk.reason);
      await protect(marketId);
      const metrics = await t.db.transaction((tx) => readMarketMakerMetrics(tx, marketId), {
        isolationLevel: 'repeatable read',
        accessMode: 'read only',
      });
      await t.db.transaction((tx) =>
        approveMarketMakerTrial(tx, {
          marketId,
          adminId,
          baseVersion: 1,
          baseControlGeneration: '1',
          incidentKey: metrics!.operation!.incidentKey!,
          reason: '자산과 신호 재확인',
        }),
      );
      await tradeOnce(t.db, marketId, { yesOwner: risk.ownerId, noOwner: member, qty: 5 });
      if (reason === 'trial_exhausted') {
        await tradeOnce(t.db, marketId, { yesOwner: member, noOwner: risk.ownerId, qty: 5 });
        await set(observation.biasBp.key, 4000);
      } else {
        await t.db.execute(
          sql`SELECT pg_sleep_until(deadline) FROM market_maker_trial_observations`,
        );
      }
      await checkProtection(marketId, ['cumulative_risk']);
      expect(await checkMarketMakerTrial(t.db, marketId)).not.toBeNull();
      expect(await checkMarketMakerTrial(t.db, marketId)).toBeNull();
      await checkProtection(marketId, ['cumulative_risk', reason]);
    },
  );

  async function context(marketId: string) {
    const runtime = (await readMarketMakerRuntime(t.db, marketId))!;
    return {
      marketId,
      generation: runtime.generation,
      controlGeneration: runtime.controlGeneration,
      startedAt: runtime.updatedAt,
    };
  }
  const error = {
    outcome: 'error',
    reason: 'runtime_error',
    error: 'raw exception',
    detail: { trace: 'private' },
  } as const;
  const fail = (input: Awaited<ReturnType<typeof context>>, retryExhausted = false) =>
    t.db.transaction((tx) => recordMarketMakerRun(tx, { ...input, ...error, retryExhausted }));

  it.each(['protection', 'stop', 'monitoring query'])(
    'preserves %s evidence when PostgreSQL aborts alert work',
    async (mode) => {
      const marketId = await open();
      const attempt = await context(marketId);
      const emit = outbox.enqueueAdminAlert;
      const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const fault =
        mode === 'monitoring query'
          ? vi.spyOn(operation, 'adminMakerAssetsValidSql').mockReturnValueOnce(sql<boolean>`1/0=0`)
          : vi.spyOn(outbox, 'enqueueAdminAlert').mockImplementationOnce(async (tx, input) => {
              const alert = await emit(tx, input);
              // Fail the PostgreSQL transaction *after* the outbox insert.
              await tx.execute(sql`SELECT 1/0`);
              return alert;
            });
      try {
        if (mode === 'protection') {
          const risk = await readMarketMakerRiskSnapshot(t.db, marketId);
          if (risk.kind !== 'ready') throw new Error(risk.reason);
          const placed = await placeTestOrder(t.db, {
            marketId,
            ownerId: risk.ownerId,
            limitPriceCoin: 42,
            qty: 1,
          });
          if (placed.kind !== 'placed') throw new Error(placed.kind);
          expect(await protect(marketId)).toMatchObject({
            outcome: 'entered',
            cancelledOrderIds: [placed.order.id],
          });
          expect(await entries()).toMatchObject([{ marketId, state: 'protected' }]);
          expect(await t.db.select().from(orders)).toMatchObject([
            { id: placed.order.id, status: 'cancelled' },
          ]);
          expect((await context(marketId)).generation).toBeGreaterThan(attempt.generation);
        } else {
          await fail(attempt, true);
          expect(await readMarketMakerRuntime(t.db, marketId)).toMatchObject({
            desiredEnabled: false,
            state: 'stopped',
            reason: 'retry_exhausted',
          });
          expect(await t.db.select().from(marketMakerRuns)).toMatchObject([
            { marketId, outcome: 'error', reason: 'retry_exhausted' },
          ]);
        }
        expect(fault).toHaveBeenCalledOnce();
        expect(warning).toHaveBeenCalledExactlyOnceWith('Market maker alert could not be recorded');
        expect(await alerts()).toEqual([]);
        expect(await t.db.select().from(adminAlertDeliveries)).toEqual([]);
      } finally {
        fault.mockRestore();
        warning.mockRestore();
      }
    },
  );

  it.each(['ledger_failure', 'hold'])(
    'suppresses faults on a %s with valid assets, leaving another market unaffected',
    async (mode) => {
      const marketId = await open();
      const other = await open();
      if (mode === 'ledger_failure') {
        await createMarketPause(t.db, { marketId, reason: 'ledger_failure', by: adminId });
      } else {
        const target = { marketId, scope: 'market', targetKey: 'market:' + marketId } as const;
        const at = new Date();
        const [failure] = await t.db
          .insert(reconciliationResults)
          .values({
            ...target,
            source: 'manual',
            passed: false,
            checkedAt: at,
            ledgerCursor: 0,
            findings: [{ code: 'account_balance', expected: '1', actual: '0' }],
            facts: {},
          })
          .returning();
        await t.db.insert(reconciliationHolds).values({
          ...target,
          failureResultId: failure!.id,
          startedAt: at,
        });
      }
      const { rows } = await t.db.execute<{ valid: boolean }>(
        sql`SELECT ${operation.adminMakerAssetsValidSql(marketId)} AS valid`,
      );
      expect(rows[0]?.valid).toBe(true);
      const failed = await context(marketId);
      await fail(failed);
      await fail(failed, true);
      expect(await alerts()).toEqual([]);
      expect((await readMarketMakerRuntime(t.db, marketId))?.desiredEnabled).toBe(false);
      const visible = await fail(await context(other));
      await checkFaults(other, [[visible!.run.id, 'execution_failed']]);
    },
  );

  async function checkFaults(marketId: string, expected: [string, string][]) {
    const actual = await alerts();
    expect(actual).toHaveLength(expected.length);
    for (const [runId, reason] of expected) {
      const alert = actual.find((a) => a.eventKey === `market:${marketId}:run:${runId}`);
      expect(alert?.type).toBe('market_maker_fault');
      expect(alert?.params).toEqual({ marketId, runId, reason });
    }
    await checkDeliveries();
  }
  it('reports concurrent errors once, then a fresh fault after recovery and a single retry stop', async () => {
    const marketId = await open();
    const attempt = await context(marketId);
    const race = await Promise.all([fail(attempt), fail(attempt)]);
    const first = race.find((r) => r?.runtime.consecutiveFailures === 1)!;
    await t.db.transaction((tx) => requestMarketMakerRefresh(tx, marketId));
    const retry = await context(marketId);
    await fail(retry);
    await checkFaults(marketId, [[first.run.id, 'execution_failed']]);
    await t.db.transaction((tx) => recordMarketMakerRun(tx, { ...retry, outcome: 'ready' }));
    expect(await fail(retry, true)).toMatchObject({ stale: true });
    await t.db.transaction((tx) => requestMarketMakerRefresh(tx, marketId));
    const fresh = await context(marketId);
    const again = await fail(fresh);
    const final = await fail(fresh, true);
    expect(await fail(fresh, true)).toMatchObject({ stale: true });
    await fail(await context(marketId)); // cleanup attempt after the stop
    await checkFaults(marketId, [
      [first.run.id, 'execution_failed'],
      [again!.run.id, 'execution_failed'],
      [final!.run.id, 'retry_exhausted'],
    ]);
  });
  it('ignores ordinary waits, ambiguous commit replies and rolled back failures', async () => {
    const marketId = await open(false);
    const attempt = await context(marketId);
    for (const reason of ['ledger_hold', 'loss_budget', 'intake_closed']) {
      const waiting = await t.db.transaction((tx) =>
        recordMarketMakerRun(tx, {
          ...attempt,
          outcome: 'waiting',
          reason,
        }),
      );
      expect(
        await t.db.transaction((tx) =>
          recordMarketMakerRun(tx, {
            ...attempt,
            ...error,
            returnedRunId: waiting!.run.id,
            retryExhausted: true,
          }),
        ),
      ).toMatchObject({ stale: true });
    }
    expect(await alerts()).toEqual([]);
    await expect(
      t.db.transaction(async (tx) => {
        await recordMarketMakerRun(tx, { ...attempt, ...error });
        expect(await tx.select().from(adminAlerts)).toHaveLength(1);
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(await alerts()).toEqual([]);
    const final = await fail(attempt, true);
    await checkFaults(marketId, [[final!.run.id, 'retry_exhausted']]);
  });
  it('leaves damaged assets to the list-only reconciliation watch and ignores ended markets', async () => {
    const ended = await open();
    await passMarketClose(t.db, ended);
    await fail(await context(ended));
    const marketId = await open();
    const risk = await readMarketMakerRiskSnapshot(t.db, marketId);
    if (risk.kind !== 'ready') throw new Error(risk.reason);
    await damageActualCoinForTest(risk.fundsAccountId, -1n);
    const attempt = await context(marketId);
    await fail(attempt);
    expect(await alerts()).toEqual([]);
    await t.db.transaction((tx) => runMarketReconciliation(tx, marketId, { source: 'manual' }));
    const stopped = await fail(attempt, true);
    expect(stopped?.runtime.desiredEnabled).toBe(false);
    expect(await alerts()).toMatchObject([
      { type: 'reconciliation_watch', params: { marketId, cause: 'asset_mismatch' } },
    ]);
    expect(await t.db.select().from(adminAlertDeliveries)).toEqual([]);
  });
});
