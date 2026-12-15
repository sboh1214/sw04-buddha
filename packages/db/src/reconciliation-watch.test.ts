import { randomUUID } from 'node:crypto';
import { RECONCILIATION_AUTO_PAUSE_SETTING } from '@buddha/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { adminAlertRecipientIds } from './admin-alerts.js';
import { findLedgerAccount, recordLedgerEntry } from './ledger.js';
import { runMarketMakerCycle } from './market-maker-cycle.js';
import {
  runMarketReconciliation,
  selectDueMarketReconciliationIds,
} from './reconciliation-audit.js';
import { adminAlertDeliveries, adminAlerts, markets, orders } from './schema/index.js';
import {
  createFill,
  createMarket,
  createOpenedMarket,
  createUser,
  setReleaseSetting,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { damageActualCoinForTest, mintTestPairs } from './test/ledger.js';
import { openOrderIntake, placeTestOrder } from './test/orders.js';
import { lockMarket } from './tx-helpers.js';

describe.skipIf(!hasTestDb())('reconciliation incident routing and containment (#423)', () => {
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
  const market = async () =>
    (
      await createOpenedMarket(t.db, {
        m15Rules: true,
        liquiditySettings: {
          budgetCoin: 10_000n,
          maxLossCoin: 5_000n,
          b: 100_000,
          levels: 3,
          quantity: 10,
          safetyTicks: 1,
        },
      })
    ).market;
  const person = async () => (await createUser(t.db, { balanceCoin: 1000n })).user.id;
  const setting = (value: boolean) =>
    setReleaseSetting(t.db, {
      adminId,
      key: RECONCILIATION_AUTO_PAUSE_SETTING.key,
      status: 'test',
      value,
    });
  const audit = (id: string) =>
    t.db.transaction((tx) => runMarketReconciliation(tx, id, { source: 'scheduled' }));
  const cycle = (marketId: string) =>
    t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId }));
  const alerts = () =>
    t.db.select().from(adminAlerts).where(eq(adminAlerts.type, 'reconciliation_watch'));
  const deliveries = () => t.db.select().from(adminAlertDeliveries);
  const late = (m: { id: string; closeAt: Date }) =>
    createFill(t.db, { marketId: m.id, amountCoin: 50n, createdAt: m.closeAt });

  it.each(['undecided', 'off'] as const)(
    'routes an incident only to the inbox when %s, with no replay after enabling',
    async (state) => {
      const m = await market();
      if (state === 'off') await setting(false);
      await audit(m.id);
      await late(m);
      expect(await selectDueMarketReconciliationIds(t.db)).toEqual([m.id]);
      const { result, hold, systemPause } = await audit(m.id);
      expect(result.passed).toBe(true);
      expect(hold).toBeNull();
      expect(systemPause).toBeNull();
      expect(await alerts()).toMatchObject([
        {
          params: {
            marketId: m.id,
            resultId: String(result.id),
            cause: 'post_close_fill',
            automaticPause: false,
          },
        },
      ]);
      expect(await deliveries()).toEqual([]);
      expect(await selectDueMarketReconciliationIds(t.db)).toEqual([]);
      await setting(true);
      expect(await audit(m.id)).toMatchObject({ result: { passed: true }, systemPause: null });
      expect(await alerts()).toHaveLength(1);
      expect(await deliveries()).toEqual([]);
      const posting = await cycle(m.id);
      expect('orders' in posting && posting.orders.length > 0).toBe(true);
      await late(m);
      expect(await audit(m.id)).toMatchObject({ systemPause: { marketId: m.id } });
      expect(await alerts()).toHaveLength(2);
    },
  );

  it('rolls back alerts with the pause, then holds only the affected market and its bot', async () => {
    const m = await market();
    const other = await market();
    const ownerId = await person();
    await setting(true);
    await late(m);
    await expect(
      t.db.transaction(async (tx) => {
        const run = await runMarketReconciliation(tx, m.id, { source: 'scheduled' });
        expect(run.systemPause).not.toBeNull();
        throw new Error('abort audit');
      }),
    ).rejects.toThrow('abort audit');
    expect(await alerts()).toEqual([]);
    expect(await deliveries()).toEqual([]);
    const runs = await Promise.all([audit(m.id), audit(m.id)]);
    expect(runs.filter((r) => r.systemPause)).toHaveLength(1);
    expect(runs.every((r) => r.hold !== null)).toBe(true);
    const found = await alerts();
    expect(found).toMatchObject([
      {
        urgency: 'urgent',
        params: { marketId: m.id, cause: 'post_close_fill', automaticPause: true },
      },
    ]);
    const recipients = await adminAlertRecipientIds(t.db);
    const sent = await deliveries();
    expect(sent.map((d) => d.recipientId).sort()).toEqual(recipients.sort());
    for (const row of sent)
      expect(row).toMatchObject({ alertId: found[0]!.id, channel: 'sms', status: 'pending' });
    expect(await cycle(m.id)).toMatchObject({ reason: 'ledger_hold', orders: [] });
    const posting = await cycle(other.id);
    expect('orders' in posting && posting.orders.length > 0).toBe(true);
    expect(await placeTestOrder(t.db, { ownerId, marketId: m.id })).toMatchObject({
      kind: 'placed',
      order: { status: 'rejected', rejectReason: 'paused' },
    });
    expect(
      await placeTestOrder(t.db, { ownerId, marketId: other.id, limitPriceCoin: 10 }),
    ).toMatchObject({ kind: 'placed', order: { status: 'open' } });
    expect(
      await t.db.select({ id: markets.id }).from(markets).where(eq(markets.status, 'paused')),
    ).toEqual([{ id: m.id }]);
  });

  it('preserves the existing ledger hold while undecided without requesting an external delivery', async () => {
    const m = await market();
    const funds = await findLedgerAccount(t.db, { kind: 'market_maker_funds', marketId: m.id });
    await audit(m.id);
    await damageActualCoinForTest(funds!.id, -1n);
    try {
      expect(await selectDueMarketReconciliationIds(t.db)).toEqual([m.id]);
      const run = await audit(m.id);
      expect(run.systemPause).not.toBeNull();
      expect(run.hold).not.toBeNull();
      await audit(m.id);
      expect(await alerts()).toMatchObject([
        { params: { cause: 'asset_mismatch', automaticPause: true } },
      ]);
      expect(await deliveries()).toEqual([]);
    } finally {
      await damageActualCoinForTest(funds!.id, 1n);
    }
  });

  it('selects an unbacked maker bid even with no ledger, balance or strategy event', async () => {
    const m = await market();
    const funds = await findLedgerAccount(t.db, { kind: 'market_maker_funds', marketId: m.id });
    await audit(m.id);
    expect(await selectDueMarketReconciliationIds(t.db)).toEqual([]);
    await t.db.insert(orders).values({
      marketId: m.id,
      userId: funds!.ownerId!,
      idempotencyKey: randomUUID(),
      status: 'open',
      side: 'buy',
      outcome: 'YES',
      timeInForce: 'gtc',
      qty: 1,
      limitPrice: 1,
      protectedLimitPrice: 1,
    });
    expect(await selectDueMarketReconciliationIds(t.db)).toEqual([m.id]);
    expect((await audit(m.id)).result.findings).toMatchObject([{ code: 'coin_lock' }]);
    expect(await alerts()).toMatchObject([{ params: { cause: 'asset_mismatch' } }]);
    expect(await deliveries()).toEqual([]);
  });

  it('records an overlap as one finding even with several levels of the pool', async () => {
    const m = await market();
    await setting(true);
    await cycle(m.id);
    const [quote] = await t.db.select().from(orders).where(eq(orders.marketId, m.id));
    await audit(m.id);
    expect(await alerts()).toEqual([]);
    await t.db.insert(orders).values({
      marketId: m.id,
      userId: quote!.userId,
      makerStrategy: 'secondary',
      idempotencyKey: randomUUID(),
      status: 'open',
      side: 'buy',
      outcome: 'YES',
      timeInForce: 'gtc',
      qty: 1,
      limitPrice: 1,
      protectedLimitPrice: 1,
    });
    expect(await selectDueMarketReconciliationIds(t.db)).toEqual([m.id]);
    const run = await audit(m.id);
    expect(run.result.findings).toContainEqual({
      code: 'duplicate_active_strategy',
      expected: '0',
      actual: '1',
    });
    expect(run.systemPause).not.toBeNull();
    expect(
      (await alerts()).filter((a) => a.params.cause === 'duplicate_active_strategy'),
    ).toHaveLength(1);
  });

  it('distinguishes a repeated settlement credit from other settlement diagnostics', async () => {
    const { id: marketId } = await createMarket(t.db, {
      status: 'settling',
      resolvedResult: 'YES',
      judgementVersion: null,
    });
    const holder = await person();
    await mintTestPairs(t.db, {
      marketId,
      yesHolderId: holder,
      noHolderId: await person(),
      qty: 2,
    });
    for (const key of ['first', 'second'])
      await t.db.transaction(async (tx) => {
        await lockMarket(tx, marketId);
        return recordLedgerEntry(tx, {
          type: 'SETTLEMENT_PAYOUT',
          amountCoin: 50n,
          from: { kind: 'market_collateral', marketId },
          to: { kind: 'user', userId: holder },
          refType: 'market',
          refId: marketId,
          idempotencyKey: key,
          at: new Date('2019-12-31T23:00:00Z'),
        });
      });
    await setting(true);
    const run = await audit(marketId);
    expect(run.result.findings).toContainEqual({
      code: 'duplicate_payout',
      expected: '0',
      actual: '1',
    });
    expect(run.hold).not.toBeNull();
    expect(run.systemPause).toBeNull();
    expect(await alerts()).toContainEqual(
      expect.objectContaining({
        params: expect.objectContaining({ cause: 'duplicate_payout', automaticPause: false }),
      }),
    );
  });
});
