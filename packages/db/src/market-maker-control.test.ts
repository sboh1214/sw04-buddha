import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import type { MarketMakerControlPayload } from '@buddha/shared';
import { applyMarketMakerControl } from './market-maker-control.js';
import { runMarketMakerCycle } from './market-maker-cycle.js';
import {
  readMarketMakerRuntime,
  requestMarketMakerRefresh,
  recordMarketMakerRun,
} from './market-maker-runtime.js';
import { readMarketMakerConfig } from './market-liquidity.js';
import { errorMessageOf } from './error-message.js';
import { recordLedgerEntry } from './ledger.js';
import * as ledger from './ledger.js';
import { runMarketReconciliation } from './reconciliation-audit.js';
import * as helpers from './tx-helpers.js';
import { clockTimestamp, lockAdminRoles, lockMarket } from './tx-helpers.js';
import {
  approvalRequests,
  balances,
  ledgerEntries,
  marketLiquidityVersions,
  marketMakerControls,
  marketEvents,
  marketMakerRuntime,
  markets,
  notifications,
  orders,
  profiles,
  reconciliationResults,
} from './schema/index.js';
import {
  createMarketPause,
  createOpenedMarket,
  createUser,
  createWatch,
  setReleaseSetting,
  setSupplyCapStandards,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { fundTestTreasury, ledgerAccountBalance, ledgerSupply } from './test/ledger.js';
import {
  applyTestControl,
  approveTestControl,
  prepareTestControl,
  testBudgetIncrease as increase,
  type TestControlChange,
} from './test/market-maker.js';
import {
  openOrderIntake,
  placeTestOrder,
  passMarketClose,
  closeTestMarket,
} from './test/orders.js';
import { waitForLockWaiter } from './test/wait.js';

type Tx = Parameters<Parameters<TestDb['db']['transaction']>[0]>[0];

const settings = {
  budgetCoin: 10_000n,
  maxLossCoin: 5_000n,
  b: 100_000,
  quantity: 10,
  safetyTicks: 1,
};
describe.skipIf(!hasTestDb())('one-admin maker controls (#130, #422)', () => {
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
  const run = (marketId: string) => t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId }));
  const apply = (
    marketId: string,
    change: TestControlChange,
    base?: { baseVersion: number; baseControlGeneration: string },
  ) => applyTestControl(t.db, { marketId, adminId, change, ...base });
  const prepare = (marketId: string, change: TestControlChange) =>
    t.db.transaction((tx) => prepareTestControl(tx, { marketId, adminId, change }));
  /** Applies a stored payload; `during` runs in the same transaction after it. */
  const applyPayload = (
    marketId: string,
    payload: MarketMakerControlPayload,
    during?: (tx: Tx) => Promise<unknown>,
  ) =>
    t.db.transaction(async (tx) => {
      await lockMarket(tx, marketId);
      await lockAdminRoles(tx, 'shared');
      const { id } = await approveTestControl(tx, { marketId, adminId, payload });
      const result = await applyMarketMakerControl(tx, { approvalId: id });
      await during?.(tx);
      return result;
    });
  const settingsChange = {
    action: 'settings',
    settings: {
      b: settings.b,
      maxLossCoin: '4000',
      quantity: 4,
      safetyTicks: 2,
      supplyIncreaseCap: 20,
      supplyDecreaseCap: 100,
      trialCap: 5,
    },
  } as const;
  const operations = () =>
    t.db.select().from(approvalRequests).where(eq(approvalRequests.kind, 'market_maker_operation'));
  const state = async (marketId: string) => ({
    runtime: await readMarketMakerRuntime(t.db, marketId),
    config: await readMarketMakerConfig(t.db, marketId),
    balances: await t.db.select().from(balances).orderBy(balances.accountId),
    orders: await t.db.select().from(orders).orderBy(orders.id),
    ledger: await t.db.select().from(ledgerEntries).orderBy(ledgerEntries.id),
    controls: await t.db.select().from(marketMakerControls).orderBy(marketMakerControls.approvalId),
    approvals: await operations(),
  });

  it('stops only maker orders atomically, conserves assets and permits an explicit resume', async () => {
    const market = await opened();
    await run(market.id);
    const human = (await createUser(t.db, { balanceCoin: 1000n })).user.id;
    const humanOrder = await placeTestOrder(t.db, {
      marketId: market.id,
      ownerId: human,
      outcome: 'YES',
      limitPriceCoin: 1,
      qty: 1,
    });
    expect(humanOrder.kind).toBe('placed');
    const supply = await ledgerSupply(t.db);
    const before = await t.db.select().from(ledgerEntries);
    const result = await apply(market.id, { action: 'stop' });
    expect(result).toMatchObject({
      outcome: 'applied',
      bookChanged: true,
      refreshRequested: false,
    });
    expect(result.cancelledOrderIds).toHaveLength(2);
    expect(await readMarketMakerRuntime(t.db, market.id)).toMatchObject({
      desiredEnabled: false,
      controlGeneration: 2n,
      reason: 'operator_stopped',
    });
    expect(
      (
        await t.db
          .select()
          .from(orders)
          .where(and(eq(orders.marketId, market.id), eq(orders.status, 'open')))
      ).map((o) => o.userId),
    ).toEqual([human]);
    expect(await ledgerSupply(t.db)).toEqual(supply);
    expect(await t.db.select().from(ledgerEntries)).toEqual(before);
    await apply(market.id, { action: 'resume' });
    expect(await readMarketMakerRuntime(t.db, market.id)).toMatchObject({
      desiredEnabled: true,
      controlGeneration: 3n,
      state: 'waiting',
    });
    expect(await t.db.select().from(marketMakerControls)).toHaveLength(2);
  });

  it('tells nobody of the bot-only stop: no market event, no status change, no notice (#54 AC 3)', async () => {
    const market = await opened();
    // A holder of each contract (a person's pair mint) and a watcher: the market's audience.
    const a = (await createUser(t.db, { balanceCoin: 1000n })).user.id;
    const b = (await createUser(t.db, { balanceCoin: 1000n })).user.id;
    const watcher = (await createUser(t.db)).user.id;
    await placeTestOrder(t.db, {
      marketId: market.id,
      ownerId: a,
      outcome: 'NO',
      limitPriceCoin: 60,
    });
    await placeTestOrder(t.db, {
      marketId: market.id,
      ownerId: b,
      outcome: 'YES',
      limitPriceCoin: 40,
    });
    await createWatch(t.db, { userId: watcher, marketId: market.id });
    await run(market.id);
    const events = await t.db.select().from(marketEvents).orderBy(marketEvents.id);
    const notices = await t.db.select().from(notifications).orderBy(notifications.id);
    const result = await apply(market.id, { action: 'stop' });
    expect(result).toMatchObject({ outcome: 'applied' });
    expect(result.cancelledOrderIds.length).toBeGreaterThan(0);
    expect(await readMarketMakerRuntime(t.db, market.id)).toMatchObject({ desiredEnabled: false });
    expect((await t.db.select().from(markets).where(eq(markets.id, market.id)))[0]!.status).toBe(
      'open',
    );
    expect(await t.db.select().from(marketEvents).orderBy(marketEvents.id)).toEqual(events);
    expect(await t.db.select().from(notifications).orderBy(notifications.id)).toEqual(notices);
    expect(
      await t.db.select().from(notifications).where(eq(notifications.category, 'market')),
    ).toEqual([]);
  });

  it('changes the bot settings through a new immutable version without resetting capital or open binding', async () => {
    const market = await opened();
    await run(market.id);
    const before = await ledgerSupply(t.db);
    const applied = await apply(market.id, settingsChange);
    expect(applied.cancelledOrderIds.length).toBeGreaterThan(0);
    const audit = await t.db.execute(sql`SELECT passed, facts->>'liveMakerOrders' AS live
      FROM reconciliation_results WHERE target_key=${'market:' + market.id}
      AND source='manual' ORDER BY id DESC LIMIT 1`);
    expect(audit.rows).toMatchObject([{ passed: true, live: '0' }]);
    expect(await readMarketMakerConfig(t.db, market.id)).toMatchObject({
      version: 2,
      budgetCoin: 10_000n,
      maxLossCoin: 4000n,
      b: settings.b,
      quantity: 4,
    });
    expect((await t.db.select().from(markets).where(eq(markets.id, market.id)))[0]).toMatchObject({
      currentLiquidityVersion: 2,
      openedLiquidityVersion: 1,
      status: 'open',
    });
    expect(await t.db.select().from(marketLiquidityVersions)).toHaveLength(2);
    expect(await ledgerSupply(t.db)).toEqual(before);
  });

  it('keeps the caps, the trial cap and the preset of the opening on an increase (#411, #420, #427)', async () => {
    const { id } = await opened();
    await fundTestTreasury(t.db, 2000n);
    const opening = (await readMarketMakerConfig(t.db, id))!;
    await apply(id, {
      action: 'settings',
      settings: { ...settingsChange.settings, supplyIncreaseCap: 7, trialCap: 3 },
    });
    await setSupplyCapStandards(t.db, { adminId, increase: 9, decrease: 90, trial: 6 });
    await apply(id, increase());
    expect(await readMarketMakerConfig(t.db, id)).toMatchObject({
      version: 3,
      budgetCoin: 11_000n,
      supplyIncreaseCap: 7,
      supplyDecreaseCap: 100,
      trialCap: 3,
      presetId: opening.presetId,
      presetVersion: opening.presetVersion,
    });
  });

  it('names every undecided setting before a resume or an increase, and moves nothing', async () => {
    const { id } = await opened();
    await fundTestTreasury(t.db, 1000n);
    const keys = ['market_maker.reduce_at_bp', 'market_maker.trial_min_qty'];
    for (const key of keys) {
      await setReleaseSetting(t.db, { adminId, key, value: null, status: 'undecided' });
    }
    const before = await state(id);
    await expect(apply(id, increase())).rejects.toMatchObject({ code: 'settings', keys });
    expect(await state(id)).toEqual(before);
    // Stopping and correcting the bot need none of them.
    await apply(id, settingsChange);
    await apply(id, { action: 'stop' });
    const stopped = await state(id);
    await expect(apply(id, { action: 'resume' })).rejects.toMatchObject({ code: 'settings', keys });
    expect(await state(id)).toEqual(stopped);
  });

  it('transfers exactly the fixed additional capital once, preserving issue totals and evidence', async () => {
    const market = await opened();
    await fundTestTreasury(t.db, 2000n);
    const before = await ledgerSupply(t.db);
    const oldFunds = await ledgerAccountBalance(t.db, {
      kind: 'market_maker_funds',
      marketId: market.id,
    });
    await run(market.id);
    const live = await t.db.select().from(orders).where(eq(orders.status, 'open'));
    expect(live.length).toBeGreaterThan(0);
    const result = await apply(market.id, increase());
    expect(result.bookChanged).toBe(true);
    expect(result.cancelledOrderIds.sort()).toEqual(live.map((order) => order.id).sort());
    expect(await t.db.select().from(reconciliationResults)).toMatchObject([
      {
        marketId: market.id,
        actorId: adminId,
        source: 'manual',
        passed: true,
      },
    ]);
    expect(result.execution).toMatchObject({
      action: 'increase',
      additionalCoin: 1000n,
      afterVersion: 2,
    });
    expect(await readMarketMakerConfig(t.db, market.id)).toMatchObject({
      budgetCoin: 11_000n,
      maxLossCoin: 5000n,
    });
    expect(
      await ledgerAccountBalance(t.db, { kind: 'market_maker_funds', marketId: market.id }),
    ).toMatchObject({ availableCoin: oldFunds!.availableCoin + 1000n });
    expect(await ledgerSupply(t.db)).toEqual(before);
    const snapshot = await state(market.id);
    const { approvalId } = result.execution;
    expect(
      await t.db.transaction((tx) => applyMarketMakerControl(tx, { approvalId })),
    ).toMatchObject({ outcome: 'duplicate', bookChanged: false, refreshRequested: false });
    expect(await state(market.id)).toEqual(snapshot);
  });

  it('rejects an audit of an already transferred increase even at the same millisecond', async () => {
    const { id } = await opened();
    await fundTestTreasury(t.db, 1_000n);
    const before = await state(id);
    // Simulate a writer that replaces the approval's audit with one after
    // the transfer. All other authorization and asset checks still pass.
    const record = recordLedgerEntry;
    const reordered = vi
      .spyOn(ledger, 'recordLedgerEntry')
      .mockImplementationOnce(async (tx, input) => {
        const transfer = await record(tx, input);
        expect(transfer.entry.type).toBe('BOT_ALLOCATION');
        const clock = vi
          .spyOn(helpers, 'clockTimestamp')
          .mockResolvedValueOnce(transfer.entry.createdAt);
        try {
          const audit = await runMarketReconciliation(tx, id, {
            source: 'manual',
            actorId: adminId,
          });
          expect(audit.result).toMatchObject({
            passed: true,
            checkedAt: transfer.entry.createdAt,
            ledgerCursor: transfer.entry.id,
          });
        } finally {
          clock.mockRestore();
        }
        return transfer;
      });
    try {
      const failure = await apply(id, increase()).then(() => '', errorMessageOf);
      expect(failure).toMatch(/^23514 .*fresh passing reconciliation/);
      expect(reordered).toHaveBeenCalledOnce();
    } finally {
      reordered.mockRestore();
    }
    expect(await state(id)).toEqual(before);
    expect(await t.db.select().from(reconciliationResults)).toEqual([]);
    expect((await apply(id, increase())).outcome).toBe('applied');
  });

  it('charges only the additional Coin against the global cap, with no new slot (#413)', async () => {
    const market = await opened();
    await fundTestTreasury(t.db, 5000n);
    const limit = (value: number) =>
      setReleaseSetting(t.db, {
        key: 'market_maker.max_allocated_coin',
        status: 'test',
        value,
        adminId,
      });
    await setReleaseSetting(t.db, {
      key: 'market_maker.max_funded_markets',
      status: 'test',
      value: 1,
      adminId,
    });
    await limit(10_999);
    const before = await state(market.id);
    await expect(apply(market.id, increase())).rejects.toMatchObject({ code: 'allocation_limit' });
    expect(await state(market.id)).toEqual(before);
    await limit(11_000);
    const { execution } = await apply(market.id, increase());
    expect(execution).toMatchObject({ action: 'increase', additionalCoin: 1000n });
    await limit(1);
    expect(
      await t.db.transaction((tx) =>
        applyMarketMakerControl(tx, { approvalId: execution.approvalId }),
      ),
    ).toMatchObject({ outcome: 'duplicate' });
  });

  it('serializes two markets increasing against the last available capital (#413)', async () => {
    const a = await opened();
    const b = await opened();
    await fundTestTreasury(t.db, 5000n);
    await setReleaseSetting(t.db, {
      key: 'market_maker.max_allocated_coin',
      status: 'proposal',
      value: 21_000,
      adminId,
    });
    const results = await Promise.allSettled([apply(a.id, increase()), apply(b.id, increase())]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { code: 'allocation_limit' },
    });
    expect(await t.db.select().from(marketMakerControls)).toHaveLength(1);
  });

  it('refuses an increase the treasury cannot pay and applies the same amount once it can', async () => {
    const market = await opened();
    const before = await state(market.id);
    await expect(apply(market.id, increase())).rejects.toMatchObject({
      code: 'insufficient_treasury',
    });
    expect(await state(market.id)).toEqual(before);
    await fundTestTreasury(t.db, 1000n);
    await apply(market.id, increase());
    expect((await t.db.select().from(marketMakerControls))[0]?.additionalCoin).toBe(1000n);
  });

  it('allows ordinary worker generation changes but rejects a stale control base', async () => {
    const market = await opened();
    const base = { baseVersion: 1, baseControlGeneration: '1' };
    await t.db.transaction((tx) => requestMarketMakerRefresh(tx, market.id));
    await run(market.id);
    await apply(market.id, { action: 'stop' }, base);
    const before = await state(market.id);
    await expect(apply(market.id, { action: 'stop' }, base)).rejects.toMatchObject({
      code: 'stale',
    });
    expect(await state(market.id)).toEqual(before);
  });

  it('gives two admins who press at the same time one increase and one transfer', async () => {
    const market = await opened();
    await fundTestTreasury(t.db, 5000n);
    const other = (await createUser(t.db, { role: 'admin' })).user.id;
    const results = await Promise.allSettled(
      [adminId, other].map((by) =>
        applyTestControl(t.db, {
          marketId: market.id,
          adminId: by,
          change: increase(),
          baseVersion: 1,
          baseControlGeneration: '1',
        }),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { code: 'stale' },
    });
    const [control] = await t.db.select().from(marketMakerControls);
    expect(await t.db.select().from(marketMakerControls)).toHaveLength(1);
    expect(control?.requestedBy).toBe(control?.approvedBy);
    expect(await operations()).toHaveLength(1);
    expect(
      await t.db.select().from(ledgerEntries).where(eq(ledgerEntries.refId, control!.approvalId)),
    ).toHaveLength(1);
  });

  it('waits for the market lock and then rejects a control its holder made stale', async () => {
    const market = await opened();
    const payload = await prepare(market.id, { action: 'stop' });
    let second: Promise<unknown> | undefined;
    await applyPayload(market.id, payload, async () => {
      second = applyPayload(market.id, payload).catch((e: unknown) => e);
      await waitForLockWaiter(t.db.$client, 'queued control');
    });
    expect(await second).toMatchObject({ code: 'stale' });
    expect(await t.db.select().from(marketMakerControls)).toHaveLength(1);
  });

  it('requires a current administrator', async () => {
    const market = await opened();
    const payload = await prepare(market.id, { action: 'stop' });
    await t.db.update(profiles).set({ role: 'user' }).where(eq(profiles.userId, adminId));
    await expect(prepare(market.id, { action: 'stop' })).rejects.toMatchObject({
      code: 'forbidden',
    });
    await expect(applyPayload(market.id, payload)).rejects.toBeDefined();
    expect(await t.db.select().from(marketMakerControls)).toEqual([]);
    expect(await operations()).toEqual([]);
  });

  it('allows only stop and settings while normally paused and refuses every control during a ledger hold', async () => {
    const market = await opened();
    await createMarketPause(t.db, { marketId: market.id, by: adminId, reason: 'basis_change' });
    await apply(market.id, settingsChange);
    await expect(apply(market.id, increase())).rejects.toMatchObject({ code: 'state' });
    await apply(market.id, { action: 'stop' });
    await expect(apply(market.id, { action: 'resume' })).rejects.toMatchObject({ code: 'state' });
    const other = await opened();
    await createMarketPause(t.db, { marketId: other.id, by: adminId, reason: 'ledger_failure' });
    const before = await state(other.id);
    for (const change of [{ action: 'stop' }, settingsChange] as const) {
      await expect(apply(other.id, change)).rejects.toMatchObject({ code: 'held' });
    }
    expect(await state(other.id)).toEqual(before);
  });

  it('rejects a raw resume and a transfer without its own control', async () => {
    const market = await opened();
    const stop = await apply(market.id, { action: 'stop' });
    await expect(
      t.db
        .update(marketMakerRuntime)
        .set({ desiredEnabled: true })
        .where(eq(marketMakerRuntime.marketId, market.id)),
    ).rejects.toBeDefined();
    await fundTestTreasury(t.db, 1000n);
    await expect(
      t.db.transaction((tx) =>
        recordLedgerEntry(tx, {
          type: 'BOT_ALLOCATION',
          from: { kind: 'treasury' },
          to: { kind: 'market_maker_funds', marketId: market.id },
          marketId: market.id,
          amountCoin: 1n,
          refType: 'approval_request',
          refId: stop.execution.approvalId,
          idempotencyKey: 'unapproved-raw',
        }),
      ),
    ).rejects.toBeDefined();
  });

  it('rolls an executed stop back when a later statement fails, with prior orders and capital unchanged', async () => {
    const market = await opened();
    await run(market.id);
    const payload = await prepare(market.id, { action: 'stop' });
    const before = await state(market.id);
    await expect(
      applyPayload(market.id, payload, (tx) => tx.execute(sql`SELECT 1/0`)),
    ).rejects.toBeDefined();
    expect(await state(market.id)).toEqual(before);
  });
  it('refuses a later same-transaction hold and rolls back the completed control and cancelled orders', async () => {
    const market = await opened();
    await run(market.id);
    const payload = await prepare(market.id, { action: 'stop' });
    const before = await state(market.id);
    await expect(
      applyPayload(market.id, payload, (tx) =>
        createMarketPause(tx as unknown as TestDb['db'], {
          marketId: market.id,
          by: adminId,
          reason: 'ledger_failure',
        }),
      ),
    ).rejects.toBeDefined();
    expect(await state(market.id)).toEqual(before);
  });

  it('does not let a late retry-exhaustion result disable a later resume', async () => {
    const market = await opened();
    const old = (await readMarketMakerRuntime(t.db, market.id))!;
    await apply(market.id, { action: 'stop' });
    await apply(market.id, { action: 'resume' });
    const before = await readMarketMakerRuntime(t.db, market.id);
    const late = await t.db.transaction((tx) =>
      recordMarketMakerRun(tx, {
        marketId: market.id,
        generation: old.generation,
        controlGeneration: old.controlGeneration,
        outcome: 'error',
        error: 'late old attempt',
        retryExhausted: true,
        startedAt: old.createdAt,
      }),
    );
    expect(late?.stale).toBe(true);
    expect(await readMarketMakerRuntime(t.db, market.id)).toEqual(before);
  });

  it('rejects forged aggregate evidence and preserves every asset', async () => {
    const market = await opened();
    await fundTestTreasury(t.db, 1000n);
    const payload = await prepare(market.id, increase());
    const before = await state(market.id);
    await expect(
      applyPayload(market.id, {
        ...payload,
        demandSnapshot: { ...payload.demandSnapshot!, fillCount: '1' },
      }),
    ).rejects.toBeDefined();
    expect(await state(market.id)).toEqual(before);
    await expect(
      apply(market.id, increase('1000', new Date(Date.now() + 3_600_000).toISOString())),
    ).rejects.toMatchObject({ code: 'invalid' });
    expect((await applyPayload(market.id, payload)).outcome).toBe('applied');
  });
  it('rejects a control after terminal close and leaves recall and settlement work untouched', async () => {
    const market = await opened();
    const payload = await prepare(market.id, { action: 'stop' });
    await passMarketClose(t.db, market.id);
    await closeTestMarket(t.db, market.id);
    const before = await state(market.id);
    await expect(applyPayload(market.id, payload)).rejects.toMatchObject({ code: 'state' });
    expect(await state(market.id)).toEqual(before);
  });

  it('captures the exact human pair-mint legs of the demand period and leaves out later fills', async () => {
    const market = await opened();
    const a = (await createUser(t.db, { balanceCoin: 1000n })).user.id;
    const b = (await createUser(t.db, { balanceCoin: 1000n })).user.id;
    await placeTestOrder(t.db, {
      marketId: market.id,
      ownerId: a,
      outcome: 'NO',
      limitPriceCoin: 60,
      qty: 2,
    });
    await placeTestOrder(t.db, {
      marketId: market.id,
      ownerId: b,
      outcome: 'YES',
      limitPriceCoin: 40,
      qty: 2,
    });
    const to = await t.db.transaction((tx) => clockTimestamp(tx));
    const payload = await prepare(market.id, increase('1000', to.toISOString()));
    expect(payload).toMatchObject({
      demandSnapshot: {
        fillCount: '1',
        humanHumanFillCount: '1',
        humanMakerFillCount: '0',
        distinctHumanAccounts: '2',
        humanBuyQty: '4',
        humanBuyCoin: '200',
        humanSellQty: '0',
      },
    });
    await placeTestOrder(t.db, {
      marketId: market.id,
      ownerId: a,
      outcome: 'NO',
      limitPriceCoin: 60,
      qty: 1,
    });
    await placeTestOrder(t.db, {
      marketId: market.id,
      ownerId: b,
      outcome: 'YES',
      limitPriceCoin: 40,
      qty: 1,
    });
    await fundTestTreasury(t.db, 1000n);
    await applyPayload(market.id, payload);
    expect(await operations()).toMatchObject([{ payload }]);
  });
});
