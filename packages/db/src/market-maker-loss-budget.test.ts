import { randomUUID } from 'node:crypto';
import {
  MARKET_MAKER_LOSS_BUDGET_COIN_SETTING,
  MARKET_MAKER_MAX_RESERVED_LOSS_COIN_SETTING,
} from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { adminAlertRecipientIds, enqueueAdminAlert } from './admin-alerts.js';
import { findLedgerAccount } from './ledger.js';
import { runMarketMakerCycle } from './market-maker-cycle.js';
import { recallMarketMakerFunds } from './market-maker-recall.js';
import { marketMakerLossTotal } from './market-maker-reservation-total.js';
import { readMarketMakerRiskSnapshot } from './market-maker-risk.js';
import {
  readMarketMakerOpenAttempt,
  readMarketMakerRuntime,
  requestMarketMakerRefresh,
} from './market-maker-runtime.js';
import { openScheduledMarket } from './market-open.js';
import { settleMarketPositions } from './market-settlement.js';
import { transitionMarket } from './market-transitions.js';
import { cancelOrder } from './order-cancel.js';
import { placeOrder, readLiveBook } from './orders.js';
import { runMarketReconciliation } from './reconciliation-audit.js';
import {
  applyReconciliationCorrection,
  previewReconciliationCorrections,
} from './reconciliation-correction.js';
import {
  adminActions,
  adminAlertDeliveries,
  adminAlerts,
  approvalRequests,
  marketMakerLossBudgetEvents,
  markets,
  marketSettlementSteps,
} from './schema/index.js';
import {
  createApprovalRequest,
  createMarket,
  createOpenedMarket,
  createScheduledMarket,
  createUser,
  setReleaseSetting,
  setSupplyCapStandards,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import {
  damageActualCoinForTest,
  fundMarketMakerFunds,
  mintTestPairs,
  prepareMarketMakerOpening,
} from './test/ledger.js';
import { createOrder, openOrderIntake, placeTestOrder } from './test/orders.js';
import { waitForLockWaiter } from './test/wait.js';
import { clockTimestamp, lockMarket } from './tx-helpers.js';

// The neutral ladder bids 20 × 48 on each side. Its worst loss is 960 Coin.
const liquiditySettings = {
  budgetCoin: 10_000n,
  maxLossCoin: 5_000n,
  b: 10_000,
  levels: 3,
  quantity: 20,
  safetyTicks: 1,
};
const growthLock = sql`SELECT pg_advisory_xact_lock(hashtext('buddha:market-maker-reservations'))`;
const waiting = { outcome: 'waiting', reason: 'loss_budget' };

describe.skipIf(!hasTestDb())('cumulative market maker loss budget (#415)', () => {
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

  const budget = (value: number, status: 'proposal' | 'test' | 'approved' = 'test') =>
    setReleaseSetting(t.db, {
      adminId,
      key: MARKET_MAKER_LOSS_BUDGET_COIN_SETTING.key,
      value,
      status,
    });
  const opened = async (m15Rules = true) =>
    (await createOpenedMarket(t.db, { m15Rules, liquiditySettings })).market.id;
  const run = (marketId: string) => t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId }));
  const dirty = (marketId: string) =>
    t.db.transaction((tx) => requestMarketMakerRefresh(tx, marketId));
  const total = () => t.db.transaction((tx) => marketMakerLossTotal(tx));
  const events = () => t.db.select().from(marketMakerLossBudgetEvents);
  const alerts = () =>
    t.db.select().from(adminAlerts).where(eq(adminAlerts.type, 'market_maker_loss_budget'));

  async function neutral(marketId: string, qty: number) {
    const risk = await readMarketMakerRiskSnapshot(t.db, marketId);
    if (risk.kind !== 'ready') throw new Error(risk.reason);
    for (const outcome of ['YES', 'NO']) {
      const bids = risk.liveOrders.filter((order) => order.outcome === outcome);
      for (const bid of bids) expect(bid).toMatchObject({ side: 'buy', priceCoin: 48 });
      expect(bids.reduce((sum, bid) => sum + bid.qty, 0)).toBe(qty);
    }
    return risk;
  }

  async function expectStop(budgetCoin: bigint, realizedCoin: bigint, reservedCoin: bigint) {
    const stopped = await events();
    expect(stopped).toMatchObject([
      { stopped: true, budgetCoin, realizedCoin, reservedCoin, changeId: null },
    ]);
    expect(await alerts()).toMatchObject([
      {
        id: stopped[0]!.alertId,
        urgency: 'urgent',
        params: {
          budgetCoin: String(budgetCoin),
          realizedCoin: String(realizedCoin),
          reservedCoin: String(reservedCoin),
        },
      },
    ]);
  }

  async function expectFundingBlocked(m15Rules: boolean, reason = 'loss_budget') {
    const { market } = await createScheduledMarket(t.db, { m15Rules, liquiditySettings });
    await prepareMarketMakerOpening(t.db, market.id);
    const result = await t.db.transaction(async (tx) => {
      await lockMarket(tx, market.id);
      const [row] = await tx.select().from(markets).where(eq(markets.id, market.id)).for('update');
      return openScheduledMarket(tx, {
        market: row!,
        now: await clockTimestamp(tx),
        source: 'job',
        actorId: null,
      });
    });
    expect(result).toEqual({ opened: false, reason, holdReasons: [reason] });
    expect(await readMarketMakerOpenAttempt(t.db, market.id)).toMatchObject({
      reason,
      holdReasons: [reason],
    });
    expect(
      await findLedgerAccount(t.db, { kind: 'market_maker_funds', marketId: market.id }),
    ).toBeNull();
    expect(await readMarketMakerRuntime(t.db, market.id)).toBeNull();
  }

  it('funds a new marked market at 90% but trims its quotes to the remaining 10% and then blocks every opening', async () => {
    // A legacy YES position lost 1,200. Recall the rest before deciding the budget.
    const { id: marketId } = await createMarket(t.db, { status: 'settling', resolvedResult: 'NO' });
    const owner = await fundMarketMakerFunds(t.db, marketId, 2_000n);
    const member = (await createUser(t.db, { balanceCoin: 1_000n })).user.id;
    await mintTestPairs(t.db, {
      marketId,
      yesHolderId: owner,
      noHolderId: member,
      qty: 20,
      yesPriceCoin: 60,
    });
    await t.db.transaction(async (tx) => {
      await settleMarketPositions(tx, marketId);
      const at = await clockTimestamp(tx);
      await tx
        .update(marketSettlementSteps)
        .set({ status: 'done', attempts: 1, completedAt: at })
        .where(eq(marketSettlementSteps.marketId, marketId));
      await transitionMarket(tx, {
        marketId,
        from: 'settling',
        to: 'settled',
        type: 'finalized',
        actorId: null,
        at,
        set: { settledAt: at },
      });
    });
    expect(await t.db.transaction((tx) => recallMarketMakerFunds(tx, { marketId }))).toMatchObject({
      recall: { amountCoin: 800n },
    });
    await budget(2400, 'approved');
    const old = await opened(false);
    await run(old);
    await neutral(old, 20);
    expect(await total()).toEqual({ realized: 1200n, reserved: 960n });
    await setSupplyCapStandards(t.db, { adminId, increase: 20, decrease: 100 });
    const fresh = await opened();
    expect(await events()).toEqual([]);
    expect(await run(fresh)).toMatchObject(waiting);
    await neutral(fresh, 5);
    expect(await total()).toEqual({ realized: 1200n, reserved: 1200n });
    await expectStop(2400n, 1200n, 1200n);
    await expectFundingBlocked(false);
    await expectFundingBlocked(true);
    await expectStop(2400n, 1200n, 1200n);
  });

  it('keeps every stop and manual release append-only and checks the decision against its amounts', async () => {
    const history = marketMakerLossBudgetEvents;
    await expect(t.db.delete(history)).rejects.toMatchObject({ cause: { code: '42501' } });
    await expect(t.db.update(history).set({ stopped: false })).rejects.toMatchObject({
      cause: { code: '42501' },
    });
    const amounts = { budgetCoin: 100n, realizedCoin: 20n, reservedCoin: 80n };
    // A stop must cite the administrator alert. A release must cite an
    // audited decision and cannot be at or above the budget.
    for (const invalid of [
      { ...amounts, stopped: true },
      { ...amounts, stopped: true, alertId: randomUUID(), reservedCoin: 79n },
      { ...amounts, stopped: false, changeId: randomUUID() },
      { ...amounts, stopped: false, reservedCoin: 79n },
      { ...amounts, stopped: true, alertId: randomUUID(), realizedCoin: -1n, reservedCoin: 101n },
    ]) {
      await expect(t.db.insert(history).values(invalid)).rejects.toMatchObject({
        cause: { code: '23514' },
      });
    }
    expect(await events()).toEqual([]);
  });

  it('refuses a matching alert for an undecided or different budget', async () => {
    const incorrect = (id?: bigint) =>
      t.db.transaction(async (tx) => {
        const { alertId } = await enqueueAdminAlert(tx, {
          type: 'market_maker_loss_budget',
          eventKey: `loss:${randomUUID()}`,
          urgency: 'urgent',
          params: { budgetCoin: '100', realizedCoin: '0', reservedCoin: '100' },
        });
        await tx.insert(marketMakerLossBudgetEvents).values({
          ...(id !== undefined ? { id } : {}),
          stopped: true,
          alertId,
          budgetCoin: 100n,
          realizedCoin: 0n,
          reservedCoin: 100n,
        });
      });
    await expect(incorrect()).rejects.toMatchObject({ cause: { code: '23514' } });
    await budget(1200);
    await expect(incorrect()).rejects.toMatchObject({ cause: { code: '23514' } });
    await budget(100);
    await expect(incorrect(9_000_000_000_000_000n)).rejects.toMatchObject({
      cause: { code: '23514' },
    });
    expect(await events()).toEqual([]);
    expect(await alerts()).toEqual([]);
  });

  it('accepts stop evidence from the current transaction inside a savepoint', async () => {
    await budget(960);
    const marketId = await opened();
    await t.db.transaction((tx) =>
      tx.transaction((child) => runMarketMakerCycle(child, { marketId })),
    );
    await expectStop(960n, 0n, 960n);
  });

  it('stops in the correction transaction when repaired funds reveal a breach before recovery', async () => {
    const marketId = await opened();
    await run(marketId);
    const risk = await neutral(marketId, 20);
    await damageActualCoinForTest(risk.fundsAccountId, -1n);
    const audit = await t.db.transaction((tx) =>
      runMarketReconciliation(tx, marketId, { source: 'manual' }),
    );
    await budget(900);
    await expectFundingBlocked(true, 'market_maker_funds_inconsistent');
    expect(await events()).toEqual([]);
    const [candidate] = await t.db.transaction((tx) =>
      previewReconciliationCorrections(tx, audit.result.id),
    );
    expect(candidate).toMatchObject({ accountKind: 'market_maker_funds', mode: 'restore_actual' });
    const approverId = (await createUser(t.db, { role: 'admin' })).user.id;
    const request = await createApprovalRequest(t.db, {
      kind: 'reconciliation_correction',
      targetType: 'ledger_account',
      targetId: candidate!.accountId,
      requestedBy: adminId,
      payload: { failureResultId: String(audit.result.id), candidate, userReason: null },
    });
    await t.db.transaction(async (tx) => {
      await tx
        .update(approvalRequests)
        .set({
          status: 'approved',
          decidedBy: approverId,
          decisionReason: '검증',
          decidedAt: await clockTimestamp(tx),
        })
        .where(eq(approvalRequests.id, request.id));
      await applyReconciliationCorrection(tx, {
        approvalId: request.id,
        requestedBy: adminId,
        approverId,
      });
      expect(await tx.select().from(marketMakerLossBudgetEvents)).toHaveLength(1);
    });
    await expectStop(900n, 0n, 960n);
  });

  it('cannot substitute another before-value for the audited budget at the same instant', async () => {
    await budget(1200);
    const [action] = await t.db
      .select()
      .from(adminActions)
      .where(eq(adminActions.targetId, MARKET_MAKER_LOSS_BUDGET_COIN_SETTING.key));
    await expect(
      t.db.insert(adminActions).values({
        ...action!,
        id: randomUUID(),
        payload: { ...action!.payload, before: { status: 'test', value: 1 } },
      }),
    ).rejects.toMatchObject({
      cause: { code: '23505', constraint: 'admin_actions_loss_budget_change_idx' },
    });
  });

  it('rechecks a potential stop if another market releases its reservation first', async () => {
    await budget(1200);
    const first = await opened();
    const second = await opened();
    await run(first);
    const { liveOrders, ownerId } = await neutral(first, 20);
    let growing!: ReturnType<typeof run>;
    await t.db.transaction(async (tx) => {
      for (const order of liveOrders) {
        await cancelOrder(tx, { ownerId, orderId: order.id, reason: 'by_owner' });
      }
      // Pause the releasing transaction at its deferred check. Growth sees
      // 960 + 240 until we commit, but must not make that snapshot permanent.
      await tx.execute(sql`SET CONSTRAINTS loss_budget_funds_commit IMMEDIATE`);
      growing = run(second);
      await waitForLockWaiter(t.db.$client, 'final stop awaits concurrent cancellation');
    });
    await growing;
    await neutral(second, 5);
    expect(await total()).toEqual({ realized: 0n, reserved: 240n });
    expect(await events()).toEqual([]);
    expect(await alerts()).toEqual([]);
  });

  it('keeps known losses on an incomplete book and does not misreport a valuation failure as exhaustion', async () => {
    const exposed = await opened();
    const next = await opened();
    await run(exposed);
    const legacy = await createMarket(t.db);
    const bot = await fundMarketMakerFunds(t.db, legacy.id, 10000n);
    await createOrder(t.db, { marketId: legacy.id, userId: bot, qty: 1 });
    await budget(2000);
    await expectFundingBlocked(false, 'market_maker_funds_inconsistent');
    expect(await run(next)).toMatchObject({ reason: 'reservation_unavailable' });
    expect(await events()).toEqual([]);
    expect(await alerts()).toEqual([]);
    await budget(900);
    await expectFundingBlocked(true);
    await expectStop(900n, 0n, 960n);
    expect((await alerts())[0]?.params.partial).toBe(true);
    // Neither a pre-existing decision nor a same-transaction unrelated
    // admin action is proof of a fresh increase.
    const earlier = await t.db
      .select()
      .from(adminActions)
      .where(eq(adminActions.targetId, MARKET_MAKER_LOSS_BUDGET_COIN_SETTING.key));
    expect(earlier.length).toBeGreaterThan(0);
    const release = { stopped: false, budgetCoin: 2000n, realizedCoin: 0n, reservedCoin: 960n };
    await expect(
      t.db.insert(marketMakerLossBudgetEvents).values({ ...release, changeId: earlier[0]!.id }),
    ).rejects.toMatchObject({ cause: { code: '23514' } });
    await expect(
      t.db.transaction(async (tx) => {
        const [action] = await tx
          .insert(adminActions)
          .values({ adminId, type: 'login' })
          .returning();
        await tx.insert(marketMakerLossBudgetEvents).values({ ...release, changeId: action!.id });
      }),
    ).rejects.toMatchObject({ cause: { code: '23514' } });
    await expectStop(900n, 0n, 960n);
  });

  it('serializes competing marked increases and fans out a single urgent alert at exact exhaustion', async () => {
    await budget(1200);
    const ids = [await opened(), await opened()];
    const recipients = await adminAlertRecipientIds(t.db);
    let racing!: Promise<Awaited<ReturnType<typeof run>>[]>;
    await t.db.transaction(async (gate) => {
      await gate.execute(growthLock);
      racing = Promise.all(ids.map(run));
      await waitForLockWaiter(t.db.$client, 'both quote cycles wait for loss budget', 2);
    });
    const results = await racing;
    expect(results.map((result) => result.outcome).sort()).toEqual(['ready', 'waiting']);
    for (const result of results) {
      await neutral(result.marketId, result.outcome === 'ready' ? 20 : 5);
    }
    expect(await total()).toEqual({ realized: 0n, reserved: 1200n });
    await expectStop(1200n, 0n, 1200n);
    await Promise.all(ids.map(dirty));
    await Promise.all(ids.map(run));
    await expectStop(1200n, 0n, 1200n);
    const [alert] = await alerts();
    const fanout = await t.db
      .select({
        recipientId: adminAlertDeliveries.recipientId,
        channel: adminAlertDeliveries.channel,
        status: adminAlertDeliveries.status,
      })
      .from(adminAlertDeliveries)
      .where(eq(adminAlertDeliveries.alertId, alert!.id))
      .orderBy(adminAlertDeliveries.recipientId);
    expect(fanout).toEqual(
      recipients.map((recipientId) => ({ recipientId, channel: 'sms', status: 'pending' })),
    );
  });

  it('permits reductions without the growth lock and stays stopped after risk falls to zero', async () => {
    await budget(960);
    const marketId = await opened();
    expect(await run(marketId)).toMatchObject({ outcome: 'ready' });
    await expectStop(960n, 0n, 960n);
    const stage = (key: string, value: number) =>
      setReleaseSetting(t.db, { key, value, adminId, status: 'test' });
    await t.db.transaction(async (gate) => {
      await gate.execute(growthLock);
      for (const [key, qty] of [
        ['market_maker.reduce_at_bp', 10],
        ['market_maker.halt_at_bp', 0],
      ] as const) {
        await stage(key, 0);
        await dirty(marketId);
        await t.db.transaction(async (tx) => {
          await tx.execute(sql`SET LOCAL lock_timeout = '500ms'`);
          expect(await runMarketMakerCycle(tx, { marketId })).toMatchObject({ bookChanged: true });
        });
        await neutral(marketId, qty);
      }
    });
    expect(await total()).toEqual({ realized: 0n, reserved: 0n });
    await stage('market_maker.halt_at_bp', 9000);
    await stage('market_maker.reduce_at_bp', 7000);
    await dirty(marketId);
    expect(await run(marketId)).toMatchObject({ ...waiting, bookChanged: false });
    expect(await readMarketMakerRuntime(t.db, marketId)).toMatchObject({
      state: 'waiting',
      reason: 'loss_budget',
    });
    await neutral(marketId, 0);
    await expectFundingBlocked(false);
    await expectStop(960n, 0n, 960n);
  });

  it('holds standalone quantity and budget orders to the same room and commits the stop with the order', async () => {
    await budget(240);
    const marketId = await opened();
    const { ownerId } = await neutral(marketId, 0);
    const bid = { marketId, ownerId, outcome: 'YES', limitPriceCoin: 48 } as const;
    const refusal = { kind: 'bot_risk_rejected', reason: 'loss_limit' };
    expect(await placeTestOrder(t.db, { ...bid, qty: 6 })).toEqual(refusal);
    expect(await placeTestOrder(t.db, { ...bid, budgetCoin: 241n })).toEqual(refusal);
    expect(await readLiveBook(t.db, marketId)).toEqual([]);
    expect(await events()).toEqual([]);
    await expect(
      t.db.transaction(async (tx) => {
        expect(
          await placeOrder(tx, {
            ...bid,
            requestId: randomUUID(),
            side: 'buy',
            timeInForce: 'gtc',
            qty: 5,
            budgetCoin: null,
          }),
        ).toMatchObject({ order: { status: 'open' } });
        expect(await tx.select().from(marketMakerLossBudgetEvents)).toHaveLength(1);
        throw new Error('roll back the order');
      }),
    ).rejects.toThrow('roll back the order');
    expect(await events()).toEqual([]);
    expect(await alerts()).toEqual([]);
    expect(await total()).toEqual({ realized: 0n, reserved: 0n });
    expect(await placeTestOrder(t.db, { ...bid, qty: 5 })).toMatchObject({
      order: { status: 'open' },
    });
    await expectStop(240n, 0n, 240n);
    expect(await placeTestOrder(t.db, { ...bid, qty: 1 })).toEqual(refusal);
    // Risk does not increase when the same amount is bid on the other outcome.
    expect(await placeTestOrder(t.db, { ...bid, outcome: 'NO', qty: 5 })).toMatchObject({
      order: { status: 'open' },
    });
    await neutral(marketId, 5);
    await expectStop(240n, 0n, 240n);
  });

  it('does not stop on a planned 960 when the first fill improves the price and commits only 900', async () => {
    await budget(960);
    const marketId = await opened();
    const ownerId = (await createUser(t.db, { balanceCoin: 2_000n })).user.id;
    await placeTestOrder(t.db, { marketId, ownerId, outcome: 'NO', limitPriceCoin: 55, qty: 20 });
    expect(await run(marketId)).toMatchObject({
      outcome: 'ready',
      orders: [{ fills: [{ qty: 20 }] }],
    });
    expect(await total()).toEqual({ realized: 0n, reserved: 900n });
    expect(await events()).toEqual([]);
    const next = await opened();
    expect(await run(next)).toMatchObject({ outcome: 'waiting', reason: 'loss_budget_limit' });
    await neutral(next, 1);
    expect(await total()).toEqual({ realized: 0n, reserved: 948n });
    expect(await events()).toEqual([]);
    expect(await alerts()).toEqual([]);
  });

  it('respects a tighter reservation cap and counts unmarked growth even when the budget cannot restrict it', async () => {
    await budget(480, 'proposal');
    await setReleaseSetting(t.db, {
      adminId,
      key: MARKET_MAKER_MAX_RESERVED_LOSS_COIN_SETTING.key,
      value: 240,
      status: 'test',
    });
    const marked = await opened();
    const old = await opened(false);
    await run(marked);
    await neutral(marked, 5);
    expect(await events()).toEqual([]);
    expect(await run(old)).toMatchObject({ outcome: 'ready' });
    await neutral(old, 20);
    await expectStop(480n, 0n, 1200n);
    await expectFundingBlocked(false);
  });
});
