import {
  MARKET_MAKER_OPERATION_KIND,
  MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS as policy,
  type ApplyMarketMakerSettingsBody,
} from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { errorMessageOf } from './error-message.js';
import { readMarketMakerConfig, type MarketLiquidityVersionRow } from './market-liquidity.js';
import {
  applyMarketMakerControl,
  prepareMarketMakerControlRequest,
} from './market-maker-control.js';
import { runMarketMakerCycle } from './market-maker-cycle.js';
import { readMarketMakerMetrics } from './market-maker-metrics.js';
import { enterMarketMakerProtection } from './market-maker-protection.js';
import { readMarketMakerRuntime } from './market-maker-runtime.js';
import { readMarketMakerRiskSnapshot } from './market-maker-risk.js';
import { approveMarketMakerTrial, expandMarketMakerTrial } from './market-maker-trial.js';
import { cancelOrder } from './order-cancel.js';
import { readLiveBook } from './orders.js';
import * as reconciliation from './reconciliation-audit.js';
import {
  approvalRequests,
  balances,
  marketLiquidityVersions,
  marketMakerControls,
  marketMakerProtectionEvents,
  marketMakerRuntime,
  markets,
  orders,
  positions,
  reconciliationHolds,
  reconciliationResults,
} from './schema/index.js';
import {
  createApprovalRequest,
  createMarketPause,
  createOpenedMarket,
  createPosition,
  createUser,
  setReleaseSetting,
  setSupplyCapStandards,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { checkOrderInvariants, openOrderIntake, placeTestOrder, tradeOnce } from './test/orders.js';
import { clockTimestamp, lockMarket } from './tx-helpers.js';

const initial = {
  budgetCoin: 10_000n,
  maxLossCoin: 5_000n,
  b: 100_000,
  levels: 3,
  quantity: 10,
  safetyTicks: 1,
};
const reason = '호가와 한도를 다시 확인함';
const volume = { maxLossCoin: '5000', levels: 3, quantity: 10, safetyTicks: 1 };
const caps = { supplyIncreaseCap: 15, supplyDecreaseCap: 50, trialCap: 4 };

describe.skipIf(!hasTestDb())('market maker settings database guards (#426)', () => {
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
    await setReleaseSetting(t.db, {
      adminId,
      key: 'market_maker.default_trial_cap',
      value: 5,
      status: 'test',
    });
    await setSupplyCapStandards(t.db, { adminId, increase: 20, decrease: 100 });
  });
  const opened = async (m15Rules = true) =>
    (await createOpenedMarket(t.db, { liquiditySettings: initial, m15Rules })).market.id;

  const apply = (
    marketId: string,
    settings: ApplyMarketMakerSettingsBody['change']['settings'],
    baseVersion = 1,
    baseControlGeneration = '1',
  ) =>
    t.db.transaction(async (tx) => {
      const payload = await prepareMarketMakerControlRequest(tx, marketId, adminId, {
        expectedAccountId: adminId,
        baseVersion,
        baseControlGeneration,
        reason,
        change: { action: 'settings', settings },
      });
      const at = await clockTimestamp(tx);
      const request = await createApprovalRequest(tx as unknown as TestDb['db'], {
        kind: MARKET_MAKER_OPERATION_KIND,
        targetType: 'market',
        targetId: marketId,
        requestedBy: adminId,
        requestedAt: new Date(at.getTime() - 1),
        reason,
        payload,
        decision: { status: 'approved', by: adminId, reason, at },
      });
      return applyMarketMakerControl(tx, { approvalId: request.id });
    });

  it('cancels only bot remainders, reconciles and saves exactly one revision in a race', async () => {
    const marketId = await opened();
    await t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId }));
    const ownerId = (await createUser(t.db, { balanceCoin: 1_000n })).user.id;
    const quote = (await readLiveBook(t.db, marketId)).find(
      (o) => o.outcome === 'YES' && o.remainingQty > 1,
    )!;
    expect(
      await placeTestOrder(t.db, {
        marketId,
        ownerId,
        outcome: 'NO',
        limitPriceCoin: 100 - quote.priceCoin,
        qty: 1,
      }),
    ).toMatchObject({ kind: 'placed', order: { status: 'filled' } });
    await placeTestOrder(t.db, { marketId, ownerId, qty: 1, limitPriceCoin: 1 });
    const old = await readLiveBook(t.db, marketId);
    const human = old.filter((order) => order.owner.human);
    expect(human).toHaveLength(1);
    const results = await Promise.allSettled([
      apply(marketId, { ...volume, ...caps }),
      apply(marketId, { ...volume, ...caps }),
    ]);
    expect(results.filter((r) => r.status === 'rejected')).toMatchObject([
      { reason: { code: 'stale' } },
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toMatchObject([
      {
        value: {
          outcome: 'applied',
          refreshRequested: true,
          bookChanged: true,
          cancelledOrderIds: old.filter((o) => !o.owner.human).map((o) => o.id),
          execution: {
            action: 'settings',
            requestedBy: adminId,
            approvedBy: adminId,
            afterVersion: 2,
            afterControlGeneration: 2n,
          },
        },
      },
    ]);
    expect(await readLiveBook(t.db, marketId)).toEqual(human);
    expect(await t.db.select().from(orders).where(eq(orders.id, quote.id))).toMatchObject([
      { status: 'cancelled', filledQty: 1 },
    ]);
    expect(await readMarketMakerConfig(t.db, marketId)).toMatchObject({
      ...initial,
      ...caps,
      version: 2,
      reason,
    });
    expect(await checkOrderInvariants(t.db)).toEqual([]);
    expect(await t.db.select().from(reconciliationResults)).toMatchObject([
      { actorId: adminId, passed: true },
    ]);
  });

  it('validates the actual group, stale generation, marker and trading pause before writing', async () => {
    const marketId = await opened();
    await expect(apply(marketId, volume)).rejects.toMatchObject({ code: 'unchanged' });
    await expect(apply(marketId, { ...volume, b: 200, ...caps })).rejects.toMatchObject({
      code: 'mixed_settings',
    });
    await expect(apply(marketId, { ...volume, b: 200 })).rejects.toMatchObject({
      code: 'pause_required',
    });
    await expect(apply(marketId, { ...volume, ...caps }, 1, '2')).rejects.toMatchObject({
      code: 'stale',
    });
    await expect(apply(marketId, { ...volume, maxLossCoin: '10001' })).rejects.toMatchObject({
      code: 'settings',
    });
    await expect(apply(await opened(false), { ...volume, ...caps })).rejects.toMatchObject({
      code: 'settings',
    });
    await createMarketPause(t.db, { marketId, by: adminId });
    await expect(apply(marketId, { ...volume, b: 200, quantity: 3 })).rejects.toMatchObject({
      code: 'mixed_settings',
    });
    await apply(marketId, { ...volume, b: 200 });
    await apply(
      marketId,
      { ...volume, levels: 2, safetyTicks: 2, quantity: 4, maxLossCoin: '3000' },
      2,
      '2',
    );
    expect(await readMarketMakerConfig(t.db, marketId)).toMatchObject({
      b: 200,
      levels: 2,
      safetyTicks: 2,
      quantity: 4,
      maxLossCoin: 3000n,
      budgetCoin: initial.budgetCoin,
      trialCap: 5,
      supplyIncreaseCap: 20,
      supplyDecreaseCap: 100,
      version: 3,
    });
    expect(await t.db.select().from(markets).where(eq(markets.id, marketId))).toMatchObject([
      { status: 'paused', openedLiquidityVersion: 1 },
    ]);
  });

  it('rolls back quote releases, approval and the new version when reconciliation fails', async () => {
    const id = await opened();
    await t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId: id }));
    const member = (await createUser(t.db)).user.id;
    const snapshot = async () => ({
      runtime: await readMarketMakerRuntime(t.db, id),
      orders: await t.db.select().from(orders).orderBy(orders.id),
      balances: await t.db.select().from(balances).orderBy(balances.accountId),
      requests: await t.db.select().from(approvalRequests).orderBy(approvalRequests.id),
    });
    const before = await snapshot();
    expect(before.orders.length).toBeGreaterThan(0);
    const reconcile = reconciliation.runMarketReconciliation;
    const fault = vi
      .spyOn(reconciliation, 'runMarketReconciliation')
      .mockImplementationOnce(async (tx, marketId, input) => {
        expect(await readLiveBook(tx, marketId)).toEqual([]);
        expect((await readMarketMakerConfig(tx, marketId))?.version).toBe(1);
        // Inject an unbacked claim at the boundary and exercise the real reconciliation.
        await createPosition(tx as unknown as TestDb['db'], {
          marketId,
          userId: member,
          outcome: 'YES',
          qty: 1,
        });
        return reconcile(tx, marketId, input);
      });
    try {
      await expect(apply(id, { ...volume, ...caps })).rejects.toMatchObject({
        code: 'reconciliation',
      });
      expect(fault).toHaveBeenCalledOnce();
    } finally {
      fault.mockRestore();
    }
    expect(await snapshot()).toEqual(before);
    expect(await t.db.select().from(positions)).toEqual([]);
    expect(await t.db.select().from(reconciliationHolds)).toEqual([]);
    expect(await t.db.select().from(reconciliationResults)).toEqual([]);
    expect(await t.db.select().from(marketMakerControls)).toEqual([]);
    expect(await t.db.select().from(marketLiquidityVersions)).toHaveLength(1);
  });

  // Exercise the database directly, without the application's settings validation
  // or applyMarketMakerControl. Command and version can disagree independently.
  const write = (
    marketId: string,
    claimed: Record<string, unknown>,
    version: Partial<MarketLiquidityVersionRow>,
    options: {
      skipCheck?: boolean;
      lateCancel?: { ownerId: string; orderId: string };
      by?: string;
      increase?: boolean;
      extra?: Record<string, unknown>;
    } = {},
  ) =>
    t.db.transaction(async (tx) => {
      await lockMarket(tx, marketId);
      const v = (await readMarketMakerConfig(tx, marketId))!;
      const r = (await readMarketMakerRuntime(tx, marketId))!;
      const decisionAt = await clockTimestamp(tx);
      const action = options.increase ? 'increase' : 'settings';
      const request = await createApprovalRequest(tx as unknown as TestDb['db'], {
        kind: MARKET_MAKER_OPERATION_KIND,
        requestedBy: adminId,
        reason,
        requestedAt: new Date(decisionAt.getTime() - 1),
        targetType: 'market',
        targetId: marketId,
        payload: {
          baseVersion: v.version,
          baseControlGeneration: String(r.controlGeneration),
          beforeConfig: {
            budgetCoin: String(v.budgetCoin),
            maxLossCoin: String(v.maxLossCoin),
            b: v.b,
            levels: v.levels,
            quantity: v.quantity,
            safetyTicks: v.safetyTicks,
          },
          beforeDesiredEnabled: r.desiredEnabled,
          demandSnapshot: null,
          change: { action, settings: claimed, ...options.extra },
        },
        decision: { status: 'approved', by: adminId, reason, at: decisionAt },
      });
      if (!options.skipCheck) {
        const audit = await reconciliation.runMarketReconciliation(tx, marketId, {
          source: 'manual',
          actorId: options.by ?? adminId,
        });
        expect(audit.result.passed).toBe(true);
        if (options.lateCancel) {
          expect(audit.result.facts.liveMakerOrders).toBe('1');
          expect(
            await cancelOrder(tx, { ...options.lateCancel, reason: 'by_owner' }),
          ).toMatchObject({ kind: 'cancelled' });
        }
      }
      const performedAt = await clockTimestamp(tx);
      await tx.insert(marketMakerControls).values({
        approvalId: request.id,
        marketId,
        action,
        requestedBy: adminId,
        approvedBy: adminId,
        beforeVersion: v.version,
        afterVersion: v.version + 1,
        beforeControlGeneration: r.controlGeneration,
        afterControlGeneration: r.controlGeneration + 1n,
        beforeGeneration: r.generation,
        afterGeneration: r.generation + 1n,
        beforeDesiredEnabled: r.desiredEnabled,
        afterDesiredEnabled: r.desiredEnabled,
        performedAt,
        appliedTxid: sql`pg_current_xact_id()::text`,
      });
      await tx.insert(marketLiquidityVersions).values({
        ...v,
        version: v.version + 1,
        createdAt: performedAt,
        createdBy: adminId,
        reason,
        ...version,
      });
      await tx
        .update(markets)
        .set({ currentLiquidityVersion: v.version + 1, updatedAt: sql`${markets.updatedAt}` })
        .where(eq(markets.id, marketId));
      await tx
        .update(marketMakerRuntime)
        .set({
          controlGeneration: r.controlGeneration + 1n,
          generation: r.generation + 1n,
          state: r.desiredEnabled ? 'waiting' : 'stopped',
          reason: r.desiredEnabled ? null : r.reason,
          normalDueAt: null,
          updatedAt: performedAt,
        })
        .where(eq(marketMakerRuntime.marketId, marketId));
    });
  async function refused(promise: Promise<void>, message: RegExp) {
    const failure = await promise.then(() => '', errorMessageOf);
    expect(failure).toMatch(/^23514 /);
    expect(failure).toMatch(message);
  }

  it('keeps the original preset on a live control even when the standard has changed (#427)', async () => {
    const id = await opened();
    const before = (await readMarketMakerConfig(t.db, id))!;
    expect(before.presetVersion).not.toBeNull();
    await setReleaseSetting(t.db, {
      adminId,
      key: 'market_maker.default_quantity',
      value: 11,
      status: 'test',
    });
    const settings = { ...volume, quantity: 6 };
    await refused(
      write(id, settings, { quantity: 6, presetVersion: before.presetVersion! + 1 }),
      /original preset/,
    );
    // A legacy writer omits both references. The live version inherits the
    // opening pin even though the standard has since advanced.
    await write(id, settings, { quantity: 6, presetId: null, presetVersion: null });
    expect(await readMarketMakerConfig(t.db, id)).toMatchObject({
      version: 2,
      quantity: 6,
      presetId: before.presetId,
      presetVersion: before.presetVersion,
    });
    await apply(id, { ...settings, quantity: 7 }, 2, '2');
    expect(await readMarketMakerConfig(t.db, id)).toMatchObject({
      version: 3,
      quantity: 7,
      presetId: before.presetId,
      presetVersion: before.presetVersion,
    });
  });

  it('accepts only the approved volume values and preserves opening terms and capital', async () => {
    const id = await opened();
    await write(id, { ...volume, ...caps, quantity: 6, b: initial.b }, { ...caps, quantity: 6 });
    expect(await readMarketMakerConfig(t.db, id)).toMatchObject({
      ...caps,
      quantity: 6,
      version: 2,
      budgetCoin: initial.budgetCoin,
    });
    expect(await t.db.select().from(markets)).toMatchObject([
      { openedLiquidityVersion: 1, currentLiquidityVersion: 2, status: 'open' },
    ]);
    expect(await t.db.select().from(reconciliationResults)).toMatchObject([
      { marketId: id, actorId: adminId, passed: true },
    ]);
    await refused(write(id, { ...volume, quantity: 7 }, { quantity: 8 }), /one authorized group/);
    await refused(write(id, { ...volume, quantity: 6 }, {}), /one authorized group/);
    await refused(write(id, volume, { quantity: 10, budgetCoin: 11000n }), /one authorized group/);
    await refused(
      write(id, volume, { quantity: 10 }, { extra: { additionalCoin: '50' } }),
      /one authorized group/,
    );
    await refused(
      write(id, volume, { quantity: 10 }, { increase: true }),
      /current authorized approval/,
    );
    expect(await t.db.select().from(marketMakerControls)).toHaveLength(1);
    expect((await readMarketMakerRuntime(t.db, id))?.controlGeneration).toBe(2n);
  });

  it('changes sensitivity only by itself during a trading pause and never reopens the market', async () => {
    const id = await opened();
    const b = 200;
    await refused(write(id, { ...volume, b }, { b }), /requires paused trading/);
    await createMarketPause(t.db, { marketId: id, by: adminId });
    await refused(write(id, { ...volume, b, levels: 4 }, { b, levels: 4 }), /one authorized group/);
    await refused(write(id, { ...volume, b, ...caps }, { b, ...caps }), /one authorized group/);
    await refused(write(id, volume, { b }), /one authorized group/);
    await refused(write(id, { ...volume, b }, { b: b + 1 }), /one authorized group/);
    await write(id, { ...volume, b }, { b });
    await write(id, { ...volume, ...caps }, caps);
    expect(await readMarketMakerConfig(t.db, id)).toMatchObject({ ...caps, b, version: 3 });
    expect(await t.db.select().from(markets)).toMatchObject([
      { openedLiquidityVersion: 1, currentLiquidityVersion: 3, status: 'paused' },
    ]);
  });

  it('rejects a partial pair, dropped limits, cap substitution and unmarked cap requests', async () => {
    const id = await opened();
    await refused(
      write(id, { ...volume, supplyIncreaseCap: 15 }, { supplyIncreaseCap: 15 }),
      /supply caps/,
    );
    await refused(
      write(id, { ...volume, ...caps }, { ...caps, supplyDecreaseCap: 40 }),
      /supply caps/,
    );
    await refused(write(id, { ...volume, ...caps }, { ...caps, trialCap: 6 }), /trial cap/);
    await refused(write(id, { ...volume, trialCap: null }, { trialCap: null }), /trial cap/);
    await refused(
      write(id, volume, { supplyIncreaseCap: null, supplyDecreaseCap: null }),
      /supply caps/,
    );
    const old = await opened(false);
    await refused(
      write(old, { ...volume, ...caps, quantity: 6 }, { quantity: 6 }),
      /one authorized group/,
    );
    await refused(
      write(old, { ...volume, ...caps }, { m15Rules: true, ...caps }),
      /M15 rules marker/,
    );
    expect(await t.db.select().from(marketMakerControls)).toEqual([]);
  });

  it('requires fresh reconciliation by the deciding admin after cancelling outstanding orders', async () => {
    const id = await opened();
    const change = () => write(id, { ...volume, ...caps }, caps, { skipCheck: true });
    const failure = /fresh passing reconciliation/;
    await refused(change(), failure);
    await t.db.transaction((tx) =>
      reconciliation.runMarketReconciliation(tx, id, { source: 'manual', actorId: adminId }),
    );
    await refused(change(), failure);
    const by = (await createUser(t.db, { role: 'admin' })).user.id;
    await refused(write(id, { ...volume, ...caps }, caps, { by }), failure);
    await t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId: id }));
    const before = await readLiveBook(t.db, id);
    expect(before.length).toBeGreaterThan(0);
    await refused(write(id, { ...volume, ...caps }, caps), failure);
    expect(await readLiveBook(t.db, id)).toEqual(before);
    expect(await t.db.select().from(marketMakerControls)).toEqual([]);
    expect(await t.db.select().from(reconciliationResults)).toHaveLength(1);
  });

  const operation = (marketId: string) =>
    t.db.transaction(async (tx) => (await readMarketMakerMetrics(tx, marketId))?.operation, {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });

  it('rejects an audit taken before the only sell lock was released', async () => {
    const marketId = await opened();
    const risk = await readMarketMakerRiskSnapshot(t.db, marketId);
    if (risk.kind !== 'ready') throw new Error(risk.reason);
    const { ownerId } = risk;
    await tradeOnce(t.db, marketId, { yesOwner: ownerId });
    const placed = await placeTestOrder(t.db, {
      marketId,
      ownerId,
      side: 'sell',
      limitPriceCoin: 70,
    });
    if (placed.kind !== 'placed') throw new Error(placed.kind);
    expect(placed.order.status).toBe('open');
    await refused(
      write(marketId, { ...volume, ...caps }, caps, {
        lateCancel: { ownerId, orderId: placed.order.id },
      }),
      /fresh passing reconciliation/,
    );
    expect(await readLiveBook(t.db, marketId)).toMatchObject([
      { id: placed.order.id, side: 'sell' },
    ]);
    expect(await t.db.select().from(reconciliationResults)).toEqual([]);
    expect((await apply(marketId, { ...volume, ...caps })).cancelledOrderIds).toEqual([
      placed.order.id,
    ]);
    expect(await t.db.select().from(reconciliationResults)).toMatchObject([
      { passed: true, facts: { liveMakerOrders: '0' } },
    ]);
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  });

  async function startTrial() {
    const marketId = await opened();
    const protect = (controlGeneration: bigint) =>
      t.db.transaction((tx) =>
        enterMarketMakerProtection(tx, {
          marketId,
          liquidityVersion: 1,
          controlGeneration,
          reason: 'directional_flow',
        }),
      );
    expect((await protect(1n)).outcome).toBe('entered');
    const first = await operation(marketId);
    expect(first?.state).toBe('protected');
    expect(first?.trialCapLocked).toBeUndefined();
    const incident = await t.db.execute<{ key: string }>(
      sql`SELECT market_maker_trial_incident(${marketId}::uuid) AS key`,
    );
    await t.db.transaction((tx) =>
      approveMarketMakerTrial(tx, {
        marketId,
        adminId,
        baseVersion: 1,
        baseControlGeneration: '1',
        reason,
        incidentKey: incident.rows[0]!.key,
      }),
    );
    expect(await operation(marketId)).toMatchObject({ state: 'trial', trialCapLocked: true });
    return { marketId, protect };
  }

  it('preserves the latest unexpanded trial cap even after a return to protection', async () => {
    const { marketId, protect } = await startTrial();
    const change = () => write(marketId, { ...volume, trialCap: 6 }, { trialCap: 6 });
    await refused(change(), /unexpanded trial/);
    await expect(apply(marketId, { ...volume, trialCap: 6 }, 1, '2')).rejects.toMatchObject({
      code: 'trial_locked',
    });
    expect((await protect(2n)).outcome).toBe('entered');
    const returned = await operation(marketId);
    expect(returned).toMatchObject({
      state: 'protected',
      trialRequired: true,
      trialCapLocked: true,
    });
    expect(returned?.trial).toBeUndefined();
    const evidence = await t.db
      .select()
      .from(marketMakerProtectionEvents)
      .orderBy(marketMakerProtectionEvents.id);
    await refused(change(), /unexpanded trial/);
    await expect(apply(marketId, { ...volume, trialCap: 6 }, 1, '2')).rejects.toMatchObject({
      code: 'trial_locked',
    });
    await apply(marketId, { ...volume, quantity: 6 }, 1, '2');
    expect((await readMarketMakerConfig(t.db, marketId))?.trialCap).toBe(5);
    expect(
      await t.db.select().from(marketMakerProtectionEvents).orderBy(marketMakerProtectionEvents.id),
    ).toEqual(evidence);
    expect(
      await t.db.select().from(marketLiquidityVersions).orderBy(marketLiquidityVersions.version),
    ).toMatchObject([{ trialCap: 5 }, { trialCap: 5 }]);
  });

  it('requires explicit expansion before a passed trial can change its cap', async () => {
    const limits = { windowSeconds: 60, minQty: 2, biasBp: 0 };
    for (const key of ['windowSeconds', 'minQty', 'biasBp'] as const)
      await setReleaseSetting(t.db, {
        adminId,
        key: policy[key].key,
        value: limits[key],
        status: 'test',
      });
    const { marketId } = await startTrial();
    const risk = await readMarketMakerRiskSnapshot(t.db, marketId);
    if (risk.kind !== 'ready') throw new Error(risk.reason);
    const member = (await createUser(t.db, { balanceCoin: 1_000n })).user.id;
    for (const outcome of ['YES', 'NO'] as const) {
      const bid = { marketId, qty: 1, limitPriceCoin: 50 };
      expect(await placeTestOrder(t.db, { ...bid, outcome, ownerId: risk.ownerId })).toMatchObject({
        order: { status: 'open' },
      });
      expect(
        await placeTestOrder(t.db, {
          ...bid,
          outcome: outcome === 'YES' ? 'NO' : 'YES',
          ownerId: member,
        }),
      ).toMatchObject({ fills: [{ qty: 1 }] });
    }
    const changed = { ...volume, trialCap: 6 };
    await refused(write(marketId, changed, { trialCap: 6 }), /unexpanded trial/);
    await expect(apply(marketId, changed, 1, '2')).rejects.toMatchObject({ code: 'trial_locked' });
    await t.db.transaction((tx) =>
      expandMarketMakerTrial(tx, {
        marketId,
        adminId,
        reason,
        baseVersion: 1,
        baseControlGeneration: '2',
      }),
    );
    const expanded = await operation(marketId);
    expect(expanded?.state).toBeNull();
    expect(expanded?.trialCapLocked).toBeUndefined();
    await apply(marketId, changed, 1, '3');
    expect((await readMarketMakerConfig(t.db, marketId))?.trialCap).toBe(6);
  });
});
