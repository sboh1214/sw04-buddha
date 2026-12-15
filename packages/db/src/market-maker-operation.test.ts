import { MARKET_MAKER_CONTROL_KIND, type AdminMarketMakerOperation } from '@buddha/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { findLedgerAccount } from './ledger.js';
import { ledgerHeldMarketIds } from './ledger-held-markets.js';
import {
  applyMarketMakerControl,
  prepareMarketMakerControlRequest,
} from './market-maker-control.js';
import { runMarketMakerCycle } from './market-maker-cycle.js';
import {
  readMarketMakerMetrics,
  readMarketMakerMetricsOverview,
  readMarketMakerMetricsPage,
} from './market-maker-metrics.js';
import { enterMarketMakerProtection } from './market-maker-protection.js';
import { readMarketMakerRuntime, recordMarketMakerRun } from './market-maker-runtime.js';
import { runMarketReconciliation } from './reconciliation-audit.js';
import { positions } from './schema/index.js';
import {
  createApprovalRequest,
  createMarketPause,
  createOpenedMarket,
  createUser,
  resumeMarket,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { damageActualCoinForTest, withLedgerGuardsOff } from './test/ledger.js';
import {
  closeTestMarket,
  openOrderIntake,
  passMarketClose,
  placeTestOrder,
  tradeOnce,
} from './test/orders.js';
import { clockTimestamp } from './tx-helpers.js';

const ordinary = { state: null, trialRequired: false, fault: null };
const fault = (reason: AdminMarketMakerOperation['fault']): AdminMarketMakerOperation => ({
  state: 'fault',
  trialRequired: true,
  fault: reason,
});

describe.skipIf(!hasTestDb())('marked market maker operation (#418)', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
  });
  const opened = async (m15Rules = true) =>
    (await createOpenedMarket(t.db, { m15Rules })).market.id;
  const metrics = (marketId: string) =>
    t.db.transaction((tx) => readMarketMakerMetrics(tx, marketId), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
  const operation = async (marketId: string) => (await metrics(marketId))?.operation;
  const audit = (marketId: string) =>
    t.db.transaction((tx) => runMarketReconciliation(tx, marketId, { source: 'manual' }));
  async function damage(marketId: string, delta: bigint) {
    const funds = await findLedgerAccount(t.db, { kind: 'market_maker_funds', marketId });
    await damageActualCoinForTest(funds!.id, delta);
  }
  async function driftTogether(marketId: string) {
    const funds = await findLedgerAccount(t.db, { kind: 'market_maker_funds', marketId });
    await withLedgerGuardsOff((client) =>
      client.query(
        'UPDATE balances SET available_coin=available_coin+1,ledger_coin=ledger_coin+1 WHERE account_id=$1',
        [funds!.id],
      ),
    );
  }
  async function expectExcluded(
    marketId: string,
    reason: 'coin_gap' | 'asset_validation',
    expected: AdminMarketMakerOperation,
  ) {
    const risk = { kind: 'inconsistent', reason };
    const detail = await metrics(marketId);
    expect(detail?.operation).toEqual(expected);
    expect(detail?.risk).toEqual(risk);
    const readOnly = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;
    const { data } = await t.db.transaction((tx) => readMarketMakerMetricsPage(tx), readOnly);
    expect(data[0]?.operation).toEqual(expected);
    expect(data[0]?.risk).toEqual(risk);
    expect(
      await t.db.transaction((tx) => readMarketMakerMetricsOverview(tx), readOnly),
    ).toMatchObject({
      marketCount: '1',
      readyCount: '0',
      complete: false,
      totals: { fundsCoin: '0', investedCoin: '0' },
      missing: [{ marketId, ...risk }],
    });
  }
  async function attempt(marketId: string) {
    const runtime = (await readMarketMakerRuntime(t.db, marketId))!;
    return {
      marketId,
      generation: runtime.generation,
      controlGeneration: runtime.controlGeneration,
      startedAt: runtime.createdAt,
    };
  }
  async function control(marketId: string, action: 'stop' | 'resume') {
    const requestedBy = (await createUser(t.db, { role: 'admin' })).user.id;
    const by = (await createUser(t.db, { role: 'admin' })).user.id;
    return t.db.transaction(async (tx) => {
      const runtime = (await readMarketMakerRuntime(tx, marketId))!;
      const payload = await prepareMarketMakerControlRequest(tx, marketId, requestedBy, {
        expectedAccountId: requestedBy,
        baseVersion: runtime.lastConfigVersion,
        baseControlGeneration: String(runtime.controlGeneration),
        reason: '운영 상태 확인',
        change: { action },
      });
      const at = await clockTimestamp(tx);
      const approval = await createApprovalRequest(tx as unknown as TestDb['db'], {
        kind: MARKET_MAKER_CONTROL_KIND,
        targetType: 'market',
        targetId: marketId,
        requestedBy,
        payload,
        requestedAt: new Date(at.getTime() - 1),
        decision: { status: 'approved', by, at },
      });
      return applyMarketMakerControl(tx, { approvalId: approval.id });
    });
  }

  it('omits the field on unmarked versions and keeps an ordinary marked market distinct from protection', async () => {
    const old = await opened(false);
    expect(await metrics(old)).not.toHaveProperty('operation');
    await createMarketPause(t.db, { marketId: old, reason: 'ledger_failure' });
    expect(await metrics(old)).not.toHaveProperty('operation');
    const marketId = await opened();
    expect(await operation(marketId)).toEqual(ordinary);
    expect(
      await t.db.transaction((tx) =>
        enterMarketMakerProtection(tx, {
          marketId,
          reason: 'directional_flow',
          liquidityVersion: 1,
          controlGeneration: 1n,
        }),
      ),
    ).toMatchObject({ outcome: 'entered' });
    expect(await operation(marketId)).toEqual({
      state: 'protected',
      trialRequired: true,
      fault: null,
    });
  });

  it('distinguishes an explicit ledger failure from an ordinary pause and keeps trial required after recovery', async () => {
    const marketId = await opened();
    await createMarketPause(t.db, { marketId, reason: 'basis_change' });
    expect(await operation(marketId)).toEqual(ordinary);
    await resumeMarket(t.db, marketId);
    expect(await operation(marketId)).toEqual(ordinary);
    // No reconciliation hold yet. The manual ledger failure itself blocks resumption.
    await createMarketPause(t.db, { marketId, reason: 'ledger_failure' });
    expect(await operation(marketId)).toEqual(fault('ledger_failure'));
    expect(await resumeMarket(t.db, marketId)).toMatchObject({ market: { status: 'open' } });
    expect(await ledgerHeldMarketIds(t.db, [marketId])).toEqual(new Set());
    expect(await operation(marketId)).toEqual({ ...ordinary, trialRequired: true });
  });

  it('keeps the independent reconciliation hold on a market paused for another reason, even after a passing retest', async () => {
    const marketId = await opened();
    await createMarketPause(t.db, { marketId, reason: 'basis_change' });
    await damage(marketId, 1n);
    expect(await audit(marketId)).toMatchObject({ result: { passed: false }, statusEvent: null });
    await damage(marketId, -1n);
    expect((await audit(marketId)).result.passed).toBe(true);
    expect(await operation(marketId)).toEqual(fault('ledger_hold'));
    await resumeMarket(t.db, marketId);
    expect(await ledgerHeldMarketIds(t.db, [marketId])).toEqual(new Set());
    expect(await operation(marketId)).toEqual({ ...ordinary, trialRequired: true });
  });

  it.each(['assets', 'ledger_failure', 'ledger_hold'] as const)(
    'excludes a balanced but unverified ledger from every risk read while reporting %s',
    async (reason) => {
      const marketId = await opened();
      if (reason !== 'assets') {
        await createMarketPause(t.db, {
          marketId,
          reason: reason === 'ledger_failure' ? 'ledger_failure' : 'basis_change',
        });
      }
      await driftTogether(marketId);
      if (reason === 'ledger_hold') {
        expect(await audit(marketId)).toMatchObject({
          result: { passed: false },
          statusEvent: null,
        });
      }
      await expectExcluded(marketId, 'coin_gap', fault(reason));
    },
  );

  it.each(['closed', 'cancelled'] as const)(
    'keeps a held immutable Coin discrepancy out of totals after the market becomes %s',
    async (status) => {
      const marketId = await opened();
      await openOrderIntake(t.db, {
        adminId: (await createUser(t.db, { role: 'admin' })).user.id,
      });
      if (status === 'closed') {
        await tradeOnce(t.db, marketId);
      } else {
        // A ledger hold keeps the resting order even through cancellation.
        const ownerId = (await createUser(t.db, { balanceCoin: 1000n })).user.id;
        expect(await placeTestOrder(t.db, { marketId, ownerId, qty: 1 })).toMatchObject({
          kind: 'placed',
        });
      }
      await driftTogether(marketId);
      expect((await audit(marketId)).result.passed).toBe(false);
      await passMarketClose(t.db, marketId);
      expect(await closeTestMarket(t.db, marketId)).toMatchObject({ closed: true, status });
      expect(await ledgerHeldMarketIds(t.db, [marketId])).toEqual(new Set([marketId]));
      await expectExcluded(marketId, 'coin_gap', { ...ordinary, state: 'ended' });
    },
  );

  it('distinguishes a human sell-lock inconsistency from a maker Coin discrepancy', async () => {
    const marketId = await opened();
    await openOrderIntake(t.db, { adminId: (await createUser(t.db, { role: 'admin' })).user.id });
    const { yes } = await tradeOnce(t.db, marketId);
    expect((await metrics(marketId))?.risk.kind).toBe('ready');
    await t.db.update(positions).set({ lockedQty: 1 }).where(eq(positions.userId, yes.userId));
    await expectExcluded(marketId, 'asset_validation', fault('assets'));
  });

  it('reports an inconsistent balance before an audit, then prioritizes the end over pending ledger recovery', async () => {
    const marketId = await opened();
    await damage(marketId, 1n);
    expect(await operation(marketId)).toEqual(fault('assets'));
    expect(await audit(marketId)).toMatchObject({
      result: { passed: false },
      statusEvent: { status: 'paused' },
    });
    // A failed open-market audit records both a hold and a ledger failure pause.
    expect(await operation(marketId)).toEqual(fault('ledger_failure'));
    await passMarketClose(t.db, marketId);
    expect(await operation(marketId)).toEqual({ ...ordinary, state: 'ended' });
    expect(await closeTestMarket(t.db, marketId)).toMatchObject({
      closed: true,
      status: 'cancelled',
    });
    expect(await ledgerHeldMarketIds(t.db, [marketId])).toEqual(new Set([marketId]));
    expect(await operation(marketId)).toEqual({ ...ordinary, state: 'ended' });
  });

  it('distinguishes a transient execution error from an actual retry stop and its later cleanup', async () => {
    const marketId = await opened();
    const current = await attempt(marketId);
    const fail = (retryExhausted: boolean) =>
      t.db.transaction((tx) =>
        recordMarketMakerRun(tx, {
          ...current,
          outcome: 'error',
          reason: 'runtime_error',
          error: 'worker failed',
          retryExhausted,
        }),
      );
    expect(await fail(false)).toMatchObject({ stale: false, runtime: { desiredEnabled: true } });
    expect(await operation(marketId)).toEqual({
      ...ordinary,
      state: 'fault',
      fault: 'execution_failed',
    });
    expect(await fail(true)).toMatchObject({ stale: false, runtime: { desiredEnabled: false } });
    expect(await operation(marketId)).toEqual(fault('retry_exhausted'));
    expect(await t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId }))).toMatchObject({
      outcome: 'waiting',
      reason: 'stopped',
    });
    expect(await operation(marketId)).toEqual(fault('retry_exhausted'));
    await expect(control(marketId, 'resume')).rejects.toMatchObject({ code: 'state' });
    expect(await operation(marketId)).toEqual(fault('retry_exhausted'));
  });

  it('pins every control change in the legacy runtime even after returning to the same desired state (#428)', async () => {
    const marketId = await opened(false);
    const row = async () => {
      const { data } = await t.db.transaction((tx) => readMarketMakerMetricsPage(tx), {
        isolationLevel: 'repeatable read',
        accessMode: 'read only',
      });
      expect(data[0]).not.toHaveProperty('operation');
      expect(data[0]).not.toHaveProperty('operationControlGeneration');
      return data[0]?.runtime;
    };
    expect(await row()).toMatchObject({ controlGeneration: '1', desiredEnabled: true });
    await control(marketId, 'stop');
    expect(await row()).toMatchObject({ controlGeneration: '2', desiredEnabled: false });
    await control(marketId, 'resume');
    expect(await row()).toMatchObject({ controlGeneration: '3', desiredEnabled: true });
  });

  it('keeps manual stop resumable and ignores stale retry evidence from before the approved controls', async () => {
    const marketId = await opened();
    const old = await attempt(marketId);
    expect((await metrics(marketId))?.operationControlGeneration).toBe('1');
    await control(marketId, 'stop');
    expect((await metrics(marketId))?.operationControlGeneration).toBe('2');
    expect(await operation(marketId)).toEqual({ ...ordinary, state: 'manual_stop' });
    await control(marketId, 'resume');
    expect((await metrics(marketId))?.operationControlGeneration).toBe('3');
    const late = await t.db.transaction((tx) =>
      recordMarketMakerRun(tx, {
        ...old,
        outcome: 'error',
        error: 'late old attempt',
        retryExhausted: true,
      }),
    );
    expect(late).toMatchObject({ stale: true, run: { reason: 'retry_exhausted' } });
    expect(await operation(marketId)).toEqual(ordinary);
  });
});
