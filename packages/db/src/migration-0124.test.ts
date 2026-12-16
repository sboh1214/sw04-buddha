import { readFileSync } from 'node:fs';
import { RECONCILIATION_AUTO_PAUSE_SETTING } from '@buddha/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  runMarketReconciliation,
  selectDueMarketReconciliationIds,
} from './reconciliation-audit.js';
import {
  closeMarketEarly,
  createMarketMakerAccount,
  createOpenedMarket,
  createUser,
  setReleaseSetting,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { fundTestTreasury } from './test/ledger.js';
import {
  closeTestMarket,
  createFillRecord,
  openOrderIntake,
  passMarketClose,
  placeTestOrder,
  tradeOnce,
} from './test/orders.js';

const migration = readFileSync(
  new URL('../drizzle/0124_maker_watch.sql', import.meta.url),
  'utf8',
).split('--> statement-breakpoint');
// The deployment in ADR-0214 predates the current scheduled-market seeds.
const count = 547;
const liquiditySettings = {
  budgetCoin: 10_000n,
  maxLossCoin: 4_000n,
  b: 100,
  levels: 5,
  quantity: 20,
  safetyTicks: 1,
};

describe.skipIf(!hasTestDb())('0124 existing demo markets (#423)', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await connectTestDb();
    await t.reset();
  });
  afterAll(async () => {
    await t?.close();
  });

  it('leaves all 547 legacy markets clear when enabled and detects the next late fill', async () => {
    const adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    await openOrderIntake(t.db, { adminId });
    const open = async () =>
      (await createOpenedMarket(t.db, { m15Rules: false, liquiditySettings })).market.id;
    // Bootstrap the shared maker and treasury before concurrent openings.
    const overdue = await open();
    await fundTestTreasury(t.db, liquiditySettings.budgetCoin * BigInt(count - 1));
    const expired = await open();
    const early = await open();
    const maker = await createMarketMakerAccount(t.db);
    const { yes, no, fills } = await tradeOnce(t.db, overdue, { noOwner: maker });
    await tradeOnce(t.db, expired, { noOwner: maker });
    await tradeOnce(t.db, early, { noOwner: maker });
    // Both historical fills now fall after close_at. Only one market has run its close job.
    await passMarketClose(t.db, overdue);
    await passMarketClose(t.db, expired);
    expect(await closeTestMarket(t.db, expired)).toMatchObject({ closed: true, status: 'closed' });
    await closeMarketEarly(t.db, early);
    const live = await open();
    for (let i = 4; i < count; i += 4)
      await Promise.all(Array.from({ length: Math.min(4, count - i) }, open));
    expect(await placeTestOrder(t.db, { marketId: live, ownerId: maker })).toMatchObject({
      kind: 'placed',
      order: { status: 'open' },
    });

    const state = `SELECT
      (SELECT count(*)::int FROM market_liquidity_versions WHERE NOT m15_rules) AS legacy,
      (SELECT count(*)::int FROM market_maker_allocations) AS funded,
      (SELECT count(*)::int FROM fills f JOIN markets m ON m.id=f.market_id WHERE f.created_at>=m.close_at) AS late,
      (SELECT count(*)::int FROM markets WHERE status='closed' AND close_at>now()) AS early,
      (SELECT count(*)::int FROM markets WHERE status='closed' AND close_at<=now()) AS expired,
      (SELECT count(*)::int FROM markets WHERE status='open') AS open,
      (SELECT count(*)::int FROM market_pauses) AS pauses,
      (SELECT count(*)::int FROM admin_alerts) AS alerts,
      (SELECT count(*)::int FROM reconciliation_holds) AS holds`;
    const before = (await t.asOwner(state)).rows;
    expect(before).toEqual([
      {
        legacy: count,
        funded: count,
        late: 2,
        early: 1,
        expired: 1,
        open: count - 2,
        pauses: 1,
        alerts: 0,
        holds: 0,
      },
    ]);
    // Replay the complete migration on the populated pre-0124 schema. Roll back
    // the DDL so the application-role audit uses the harness's original schema.
    await t.asOwner('BEGIN');
    try {
      await t.asOwner(`DROP TRIGGER maker_watch_fill ON fills;
        DROP TRIGGER maker_watch_payout ON ledger_entries;
        DROP TRIGGER maker_watch_void_binding ON position_settlements;
        DROP FUNCTION maker_watch_void_binding();
        DROP TRIGGER maker_watch_strategy ON orders;
        DROP FUNCTION maker_watch_strategy();
        DROP TRIGGER orders_stamp_maker_strategy ON orders;
        DROP FUNCTION maker_watch_position_change() CASCADE;
        DROP FUNCTION maker_watch_fill(), maker_watch_payout(), orders_stamp_maker_strategy(), maker_watch_settlement(uuid);
        DROP TABLE maker_watch_evidence, maker_watch_baseline, maker_watch_position_revisions;
        DROP INDEX ledger_entries_market_payout_idx;
        ALTER TABLE orders DROP COLUMN maker_strategy`);
      for (const statement of migration) await t.asOwner(statement);
      expect((await t.asOwner(state)).rows).toEqual(before);
      expect((await t.asOwner('SELECT * FROM maker_watch_evidence')).rows).toEqual([]);
      expect((await t.asOwner('SELECT * FROM maker_watch_position_revisions')).rows).toEqual([]);
      expect((await t.asOwner('SELECT * FROM maker_watch_baseline')).rows).toEqual([]);
      expect(
        (await t.asOwner('SELECT id FROM orders WHERE maker_strategy IS NOT NULL')).rows,
      ).toEqual([]);
    } finally {
      await t.asOwner('ROLLBACK');
    }

    await setReleaseSetting(t.db, {
      adminId,
      key: RECONCILIATION_AUTO_PAUSE_SETTING.key,
      status: 'test',
      value: true,
    });
    const audit = (id: string) =>
      t.db.transaction((tx) => runMarketReconciliation(tx, id, { source: 'scheduled' }));
    const due = await selectDueMarketReconciliationIds(t.db, { limit: count });
    expect(due).toHaveLength(count);
    for (let i = 0; i < due.length; i += 4) {
      const runs = await Promise.all(due.slice(i, i + 4).map(audit));
      for (const run of runs) expect(run.result.passed).toBe(true);
    }
    expect(await selectDueMarketReconciliationIds(t.db)).toEqual([]);
    expect((await t.asOwner(state)).rows).toEqual(before);

    // Same execution timestamp, but this write crossed the deployment boundary.
    await createFillRecord(t.db, {
      marketId: overdue,
      incomingOwnerId: yes.userId,
      restingOwnerId: no.userId,
      createdAt: fills[0]!.createdAt,
    });
    expect(await selectDueMarketReconciliationIds(t.db)).toEqual([overdue]);
    expect(await audit(overdue)).toMatchObject({
      result: { findings: [{ code: 'post_close_fill' }] },
      systemPause: { marketId: overdue },
    });
    expect(
      (await t.asOwner("SELECT type FROM admin_alerts WHERE type='reconciliation_watch'")).rows,
    ).toHaveLength(1);
  }, 180_000);
});
