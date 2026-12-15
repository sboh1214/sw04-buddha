import { freshAssetCategories } from './reconciliation-watch.js';
import { randomUUID } from 'node:crypto';
import { RECONCILIATION_AUTO_PAUSE_SETTING, RECONCILIATION_WATCH_PAUSE_NOTE } from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { adminAlertRecipientIds } from './admin-alerts.js';
import { findLedgerAccount, recordLedgerEntry } from './ledger.js';
import { runMarketMakerCycle } from './market-maker-cycle.js';
import {
  runMarketReconciliation,
  selectDueMarketReconciliationIds,
} from './reconciliation-audit.js';
import {
  adminAlertDeliveries,
  adminAlerts,
  marketPauses,
  markets,
  orders,
} from './schema/index.js';
import {
  createFill,
  createMarket,
  createMarketMakerAccount,
  createOpenedMarket,
  createPosition,
  createUser,
  setReleaseSetting,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { damageActualCoinForTest, mintTestPairs, withLedgerGuardsOff } from './test/ledger.js';
import { createOrder, openOrderIntake, placeTestOrder } from './test/orders.js';
import { waitForLockWaiter } from './test/wait.js';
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

  it.each([false, true])(
    'keeps the initial auto-pause policy (%s) while waiting for a balance lock',
    async (enabled) => {
      const m = await market();
      await setting(enabled);
      await late(m);
      const client = await t.db.$client.connect();
      let waiting: ReturnType<typeof audit> | undefined;
      try {
        await client.query('BEGIN');
        await client.query(
          `SELECT b.account_id FROM balances b JOIN ledger_accounts a ON a.id=b.account_id
        WHERE a.market_id=$1 FOR UPDATE OF b`,
          [m.id],
        );
        waiting = audit(m.id);
        await waitForLockWaiter(client, 'reconciliation blocked after policy snapshot');
        await setting(!enabled);
        await client.query('COMMIT');
        const observed = await waiting;
        expect(observed.result.passed).toBe(!enabled);
        expect(!!observed.systemPause).toBe(enabled);
        expect(await alerts()).toMatchObject([
          { params: { automaticPause: enabled, cause: 'post_close_fill' } },
        ]);
        expect((await deliveries()).length > 0).toBe(enabled);
      } finally {
        await client.query('ROLLBACK');
        client.release();
        await waiting?.catch(() => undefined);
      }
    },
  );

  it('reports the number since the previous audit once and explains a watch-only pause', async () => {
    const m = await market();
    await late(m);
    await audit(m.id);
    await setting(true);
    await late(m);
    await late(m);
    const run = await audit(m.id);
    expect(run.result.findings).toEqual([{ code: 'post_close_fill', expected: '0', actual: '2' }]);
    expect(run.systemPause?.tradeCheck).toBe(true);
    expect(
      (await alerts()).filter((a) => a.params.resultId === String(run.result.id)),
    ).toHaveLength(1);
    const [pause] = await t.db.select().from(marketPauses).where(eq(marketPauses.marketId, m.id));
    expect(pause).toMatchObject({
      reason: 'ledger_failure',
      note: RECONCILIATION_WATCH_PAUSE_NOTE,
    });
  });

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

  it('finds a maker order on a market without any funds account or ledger event', async () => {
    const { id } = await createMarket(t.db);
    await audit(id);
    expect(await selectDueMarketReconciliationIds(t.db)).toEqual([]);
    await createOrder(t.db, { marketId: id, userId: await createMarketMakerAccount(t.db) });
    expect(await selectDueMarketReconciliationIds(t.db)).toEqual([id]);
    expect((await audit(id)).result.findings).toMatchObject([
      { code: 'market_maker_account_missing' },
    ]);
    expect(await alerts()).toMatchObject([{ params: { cause: 'asset_mismatch' } }]);
  });

  it('schedules a balance restored with its stale ledger copy and older timestamp', async () => {
    const m = await market();
    const funds = await findLedgerAccount(t.db, { kind: 'market_maker_funds', marketId: m.id });
    const first = await audit(m.id);
    expect(first.result.passed).toBe(true);
    expect(await selectDueMarketReconciliationIds(t.db)).toEqual([]);
    await withLedgerGuardsOff(async (client) => {
      await client.query(
        `UPDATE balances SET available_coin=available_coin-1, ledger_coin=ledger_coin-1,
        updated_at=updated_at-interval '1 day' WHERE account_id=$1`,
        [funds!.id],
      );
    });
    expect(await selectDueMarketReconciliationIds(t.db)).toEqual([m.id]);
    const next = await audit(m.id);
    expect(next.result.ledgerCursor).toBe(first.result.ledgerCursor);
    expect(next.result.findings.map((f) => f.code)).toEqual([
      'account_balance',
      'account_ledger_copy',
    ]);
    expect(await alerts()).toMatchObject([{ params: { cause: 'asset_mismatch' } }]);
  });

  it('schedules collateral locked without a new ledger entry or balance timestamp', async () => {
    const { id } = await createMarket(t.db);
    await mintTestPairs(t.db, {
      marketId: id,
      yesHolderId: await person(),
      noHolderId: await person(),
      qty: 1,
    });
    expect((await audit(id)).result.passed).toBe(true);
    expect(await selectDueMarketReconciliationIds(t.db)).toEqual([]);
    await t.asOwner(
      `UPDATE balances SET locked_coin=1,available_coin=available_coin-1
      WHERE account_id=(SELECT id FROM ledger_accounts WHERE market_id=$1 AND kind='market_collateral')`,
      [id],
    );
    expect(await selectDueMarketReconciliationIds(t.db)).toEqual([id]);
    expect((await audit(id)).result.findings).toMatchObject([
      { code: 'coin_lock', expected: '0', actual: '1' },
    ]);
    expect(await alerts()).toMatchObject([{ params: { cause: 'asset_mismatch' } }]);
  });

  it('selects a deleted unlocked position even when no surviving row has changed', async () => {
    const { id } = await createMarket(t.db);
    await mintTestPairs(t.db, {
      marketId: id,
      yesHolderId: await person(),
      noHolderId: await person(),
      qty: 3,
    });
    expect((await audit(id)).result.passed).toBe(true);
    expect(await selectDueMarketReconciliationIds(t.db)).toEqual([]);
    await t.asOwner("DELETE FROM positions WHERE market_id=$1 AND outcome='YES'", [id]);
    expect(await selectDueMarketReconciliationIds(t.db)).toEqual([id]);
    expect((await audit(id)).result.passed).toBe(false);
    expect(await alerts()).toMatchObject([{ params: { cause: 'asset_mismatch' } }]);
  });

  it('schedules a cost-only change to an empty position even after an audit in that transaction', async () => {
    const { id } = await createMarket(t.db);
    const row = await createPosition(t.db, {
      marketId: id,
      userId: await person(),
      outcome: 'YES',
      qty: 0,
    });
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`UPDATE positions SET realized_pnl_coin=1 WHERE market_id=${id}`);
      const run = await runMarketReconciliation(tx, id, { source: 'scheduled' });
      expect(run.result.passed).toBe(true);
      expect(await selectDueMarketReconciliationIds(tx)).toEqual([]);
      const changed = await tx.execute<{
        same: boolean;
      }>(sql`UPDATE positions SET cost_basis_coin=7
        WHERE market_id=${id} RETURNING updated_at=${row.updatedAt.toISOString()}::timestamptz AS same`);
      expect(changed.rows).toEqual([{ same: true }]);
    });
    expect(await selectDueMarketReconciliationIds(t.db)).toEqual([id]);
    expect((await audit(id)).result.findings).toMatchObject([
      { code: 'empty_position_cost', actual: '7' },
    ]);
    expect(await alerts()).toMatchObject([{ params: { cause: 'asset_mismatch' } }]);
  });

  it('detects both sides of a move and a sell order with no position change, without scanning holdings', async () => {
    const a = await createMarket(t.db),
      b = await createMarket(t.db);
    const owner = await person();
    await createPosition(t.db, { marketId: a.id, userId: owner, outcome: 'YES', qty: 0 });
    await audit(a.id);
    await audit(b.id);
    expect(await selectDueMarketReconciliationIds(t.db)).toEqual([]);
    await t.db.execute(sql`UPDATE positions SET market_id=${b.id} WHERE market_id=${a.id}`);
    // Any access to positions would wait behind this lock, even on a clean
    // market. The selector should need only one marker per market.
    await t.asOwner('BEGIN');
    try {
      await t.asOwner('LOCK TABLE positions IN ACCESS EXCLUSIVE MODE');
      const due = await t.db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL lock_timeout='300ms'`);
        return selectDueMarketReconciliationIds(tx);
      });
      expect(due.sort()).toEqual([a.id, b.id].sort());
    } finally {
      await t.asOwner('ROLLBACK');
    }
    await audit(a.id);
    await audit(b.id);
    expect(await selectDueMarketReconciliationIds(t.db)).toEqual([]);
    await createOrder(t.db, { marketId: a.id, userId: owner, side: 'sell', qty: 2 });
    expect(await selectDueMarketReconciliationIds(t.db)).toEqual([a.id]);
    expect((await audit(a.id)).result.findings).toMatchObject([
      { code: 'contract_lock', expected: '2', actual: '0' },
    ]);
  });

  it('does not invert a direct writer’s position lock with the market lock or count rolled-back writes', async () => {
    const { id } = await createMarket(t.db);
    await createPosition(t.db, { marketId: id, userId: await person(), outcome: 'YES', qty: 0 });
    await audit(id);
    const mutate = sql`UPDATE positions SET cost_basis_coin=7 WHERE market_id=${id}`;
    await t.db.transaction(async (tx) => {
      await lockMarket(tx, id);
      await expect(
        t.db.transaction(async (other) => {
          await other.execute(sql`SET LOCAL lock_timeout='300ms'`);
          await other.execute(mutate);
        }),
      ).rejects.toMatchObject({
        cause: { code: '55P03', message: 'market busy during position change' },
      });
      expect((await runMarketReconciliation(tx, id, { source: 'scheduled' })).result.passed).toBe(
        true,
      );
    });
    await expect(
      t.db.transaction(async (tx) => {
        await tx.execute(mutate);
        expect(await selectDueMarketReconciliationIds(tx)).toEqual([id]);
        throw new Error('rollback mutation');
      }),
    ).rejects.toThrow('rollback mutation');
    expect(await selectDueMarketReconciliationIds(t.db)).toEqual([]);
  });

  it('does not mark a market dirty on a skipped position insert', async () => {
    const { id } = await createMarket(t.db);
    await createPosition(t.db, { marketId: id, userId: await person(), outcome: 'YES', qty: 0 });
    await audit(id);
    await t.db.execute(sql`INSERT INTO positions SELECT * FROM positions
      WHERE market_id=${id} ON CONFLICT DO NOTHING`);
    expect(await selectDueMarketReconciliationIds(t.db)).toEqual([]);
  });

  it('refuses a cross-market move before the foreign key can wait for the audit', async () => {
    const a = await createMarket(t.db);
    const b = await createMarket(t.db);
    await createPosition(t.db, { marketId: a.id, userId: await person(), outcome: 'YES', qty: 0 });
    await t.db.transaction(async (tx) => {
      await lockMarket(tx, a.id);
      await lockMarket(tx, b.id);
      await tx.execute(sql`SELECT id FROM markets WHERE id IN (${a.id},${b.id}) FOR UPDATE`);
      await expect(
        t.db.transaction(async (other) => {
          await other.execute(sql`SET LOCAL lock_timeout='300ms'`);
          await other.execute(sql`UPDATE positions SET market_id=${b.id} WHERE market_id=${a.id}`);
        }),
      ).rejects.toMatchObject({
        cause: { code: '55P03', message: 'market busy during position change' },
      });
    });
  });

  it('retains the last watch when an older release writes an intervening audit', async () => {
    const m = await market();
    await late(m);
    const run = await audit(m.id);
    expect(run.result.passed).toBe(true);
    await t.db.execute(sql`INSERT INTO reconciliation_results
      (scope,target_key,market_id,source,passed,checked_at,ledger_cursor,findings,facts)
      SELECT scope,target_key,market_id,source,passed,clock_timestamp(),ledger_cursor,findings,facts-'watch'
      FROM reconciliation_results WHERE id=${run.result.id}`);
    await setting(true);
    expect((await audit(m.id)).result.passed).toBe(true);
    expect(await alerts()).toHaveLength(1);
    expect(await deliveries()).toEqual([]);
    await late(m);
    expect((await audit(m.id)).systemPause).not.toBeNull();
  });

  it.each([false, true])(
    'recognizes recurrence after an older worker records a repair (partial %s) without replaying immutable events',
    async (partial) => {
      const m = await market();
      await late(m);
      const maker = (await findLedgerAccount(t.db, {
        kind: 'market_maker_funds',
        marketId: m.id,
      }))!;
      await damageActualCoinForTest(maker.id, -1n);
      if (partial)
        await createOrder(t.db, {
          marketId: m.id,
          userId: maker.ownerId!,
          qty: 1,
          limitPriceCoin: 1,
        });
      const first = await audit(m.id);
      expect(await alerts()).toHaveLength(2);
      // The old worker records a repair of the account balance only.
      // Its immutable result has no watch cursor, even for a passing audit.
      await damageActualCoinForTest(maker.id, 1n);
      const remaining = first.result.findings.filter((f) => f.code !== 'account_balance');
      expect(remaining).toHaveLength(partial ? 1 : 0);
      await t.db.execute(sql`INSERT INTO reconciliation_results
      (scope,target_key,market_id,source,passed,checked_at,ledger_cursor,findings,facts)
      SELECT scope,target_key,market_id,source,${!partial},clock_timestamp(),ledger_cursor,${JSON.stringify(remaining)}::jsonb,facts-'watch'
      FROM reconciliation_results WHERE id=${first.result.id}`);
      await damageActualCoinForTest(maker.id, -1n);
      await setting(true);
      await audit(m.id);
      await audit(m.id);
      const found = await alerts();
      expect(found.filter((a) => a.params.cause === 'asset_mismatch')).toHaveLength(2);
      expect(found.filter((a) => a.params.cause === 'post_close_fill')).toHaveLength(1);
      expect((await deliveries()).length).toBeGreaterThan(0);
    },
  );

  it('never re-alerts a remaining gap after a partial repair but catches a recurrence', async () => {
    const m = await market();
    const maker = (await findLedgerAccount(t.db, { kind: 'market_maker_funds', marketId: m.id }))!;
    await mintTestPairs(t.db, {
      marketId: m.id,
      yesHolderId: await person(),
      noHolderId: await person(),
      qty: 2,
    });
    const collateral = (await findLedgerAccount(t.db, {
      kind: 'market_collateral',
      marketId: m.id,
    }))!;
    await damageActualCoinForTest(maker.id, -1n);
    await damageActualCoinForTest(collateral.id, -2n);
    try {
      await audit(m.id);
      expect(await alerts()).toHaveLength(1);
      await damageActualCoinForTest(maker.id, 1n);
      await audit(m.id);
      expect(await alerts()).toHaveLength(1);
      await damageActualCoinForTest(maker.id, -1n);
      await audit(m.id);
      expect(await alerts()).toHaveLength(2);
    } finally {
      await damageActualCoinForTest(maker.id, 1n);
      await damageActualCoinForTest(collateral.id, 2n);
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
    const duplicate = (await alerts()).find((row) => row.params.cause === 'duplicate_payout');
    expect(duplicate?.params).toMatchObject({ cause: 'duplicate_payout', automaticPause: false });
  });
});

it('groups just the triggering discrepancies once, even for a synthetic recall signature', () => {
  const delta = { expected: '0', actual: '1' };
  const recall = { ...delta, code: 'market_maker_recall', detail: 'recall:remaining' } as const;
  expect(freshAssetCategories([recall])).toEqual(['asset']);
  expect(
    freshAssetCategories(
      [
        recall,
        { ...delta, code: 'pair_collateral' },
        { ...delta, code: 'account_balance', detail: '17' },
        { ...delta, code: 'pair_ledger', detail: 'settlement:payout:3' },
      ],
      17,
    ),
  ).toEqual(['asset', 'collateral', 'settlement']);
});

it.each([
  'retired_position',
  'closed_position_holder',
  'empty_position_cost',
  'contract_lock',
] as const)(
  'treats a holder ID in %s as neither a ledger account nor a settlement diagnostic',
  (code) => {
    for (const detail of ['17:YES', 'settlement:NO']) {
      expect(freshAssetCategories([{ code, detail, expected: '0', actual: '1' }], 17)).toEqual([
        'asset',
      ]);
    }
  },
);

it('distinguishes the collateral balance from another account and settlement-watch totals', () => {
  const delta = { expected: '0', actual: '-1' };
  expect(
    freshAssetCategories([{ ...delta, code: 'negative_coin', detail: '17:available' }], 17),
  ).toEqual(['collateral']);
  expect(
    freshAssetCategories([{ ...delta, code: 'negative_coin', detail: '170:available' }], 17),
  ).toEqual(['asset']);
  expect(
    freshAssetCategories([{ ...delta, code: 'pair_supply', detail: 'settlement:supply' }]),
  ).toEqual(['settlement']);
});
