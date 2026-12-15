import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  BOT_ORDER_RENEW_SECONDS_SETTING,
  BOT_ORDER_TTL_SECONDS_SETTING,
  RECONCILIATION_AUTO_PAUSE_SETTING,
  type ReconciliationFinding,
} from '@buddha/shared';
import { and, eq, sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ledgerKeys, lockCoin, recordLedgerEntry } from './ledger.js';
import {
  watchAssets,
  watchSignature,
  readPriorMakerWatch,
  makerWatchDelta,
  makerWatchDueSql,
  readMakerWatch,
} from './maker-watch.js';
import { runMarketMakerCycle } from './market-maker-cycle.js';
import { renewMarketMakerOrders } from './market-maker-renewal.js';
import { checkMarketSettlementBooks, settleMarketPositions } from './market-settlement.js';
import { transitionMarket } from './market-transitions.js';
import {
  reconcileTradingBatch,
  runMarketReconciliation,
  selectDueMarketReconciliationIds,
} from './reconciliation-audit.js';
import {
  adminAlertDeliveries,
  adminAlerts,
  makerWatchBaseline,
  makerWatchEvidence,
  makerWatchPositionRevisions,
  markets,
  orders,
  positionSettlements,
  positions,
  reconciliationResults,
} from './schema/index.js';
import { readSettlementWatch } from './settlement-watch.js';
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
import {
  damageActualCoinForTest,
  fundMarketMakerFunds,
  fundTestTreasury,
  mintTestPairs,
  recordLegacyCorrectionForTest,
} from './test/ledger.js';
import { createOrder, openOrderIntake, passMarketClose } from './test/orders.js';
import { waitForLockWaiter } from './test/wait.js';
import { clockTimestamp, lockMarket } from './tx-helpers.js';

const filterMakerWatchFindings = async (
  db: TestDb['db'],
  id: string,
  findings: readonly ReconciliationFinding[],
) => (await watchAssets(db, id, findings, await readPriorMakerWatch(db, id))).active;

const migration = readFileSync(
  new URL('../drizzle/0124_maker_watch.sql', import.meta.url),
  'utf8',
).split('--> statement-breakpoint');
const clear = { postCloseFill: null, duplicateStrategy: null, duplicatePayout: null };

describe.skipIf(!hasTestDb())('maker watch deployment boundary (#423, 0124)', () => {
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
  const read = async (id: string, at?: Date) =>
    readMakerWatch(t.db, id, at ?? (await clockTimestamp(t.db)));
  const due = async (id: string, watch: unknown) =>
    (
      await t.db.execute<{ due: boolean }>(
        sql`SELECT ${makerWatchDueSql(sql`m.id`, sql`${JSON.stringify({ watch })}::jsonb`)} AS due FROM markets m WHERE m.id=${id}`,
      )
    ).rows[0]!.due;
  const terms = (
    marketId: string,
    userId: string,
    makerStrategy: string | null,
    at?: Date,
  ): typeof orders.$inferInsert => ({
    marketId,
    userId,
    makerStrategy,
    idempotencyKey: randomUUID(),
    status: 'open',
    side: 'buy',
    outcome: 'YES',
    timeInForce: 'gtc',
    qty: 3,
    limitPrice: 40,
    protectedLimitPrice: 40,
    ...(at ? { createdAt: at, expiresAt: new Date(at.getTime() + 240000) } : {}),
  });
  const quote = async (...args: Parameters<typeof terms>) =>
    (
      await t.db
        .insert(orders)
        .values(terms(...args))
        .returning()
    )[0]!;
  const cancel = async (id: string) =>
    t.db
      .update(orders)
      .set({ status: 'cancelled', cancelReason: 'by_owner', endedAt: await clockTimestamp(t.db) })
      .where(eq(orders.id, id));
  const person = async () => (await createUser(t.db, { balanceCoin: 1000n })).user.id;
  const credit = (
    tx: Parameters<typeof recordLedgerEntry>[0],
    marketId: string,
    userId: string,
    key: string,
    amountCoin = 50n,
  ) =>
    recordLedgerEntry(tx, {
      type: 'SETTLEMENT_PAYOUT',
      amountCoin,
      from: { kind: 'market_collateral', marketId },
      to: { kind: 'user', userId },
      refType: 'market',
      refId: marketId,
      idempotencyKey: key,
      at: new Date('2019-12-31T23:00:00.000Z'),
    });
  const pay = async (marketId: string, userId: string, key: string) =>
    t.db.transaction(async (tx) => {
      await lockMarket(tx, marketId);
      return credit(tx, marketId, userId, key);
    });
  const reconcile = (id: string) =>
    t.db.transaction((tx) => runMarketReconciliation(tx, id, { source: 'scheduled' }));
  const applyBaseline = () =>
    t.asOwner(migration.find((s) => s.includes('INSERT INTO maker_watch_baseline'))!);
  const watchAlerts = () =>
    t.db.select().from(adminAlerts).where(eq(adminAlerts.type, 'reconciliation_watch'));

  it.each([false, true])(
    'revisits a pre-revision passing audit once, including a pre-deployment position deletion (%s)',
    async (deleted) => {
      const { id } = await createMarket(t.db);
      if (deleted)
        await mintTestPairs(t.db, {
          marketId: id,
          yesHolderId: await person(),
          noHolderId: await person(),
          qty: 1,
        });
      const { rows } = await t.db.execute<{ cursor: string }>(sql`INSERT INTO reconciliation_results
        (scope,target_key,market_id,source,passed,checked_at,ledger_cursor,findings,facts)
        SELECT 'market','market:'||${id}::text,${id},'scheduled',true,clock_timestamp(),
          (SELECT coalesce(max(id),0) FROM ledger_entries WHERE market_id=${id}), '[]',
          jsonb_build_object('accounts',coalesce(jsonb_agg(jsonb_build_object(
            'accountId',a.id::text,'ledgerCoin',b.ledger_coin::text)),'[]'))
          FROM ledger_accounts a JOIN balances b ON b.account_id=a.id WHERE a.market_id=${id}
        RETURNING ledger_cursor::text AS cursor`);
      if (deleted) {
        // Simulate a deletion in the gap before the revision triggers existed.
        await t.asOwner("DELETE FROM positions WHERE market_id=$1 AND outcome='YES'", [id]);
        await t.asOwner('DELETE FROM maker_watch_position_revisions WHERE market_id=$1', [id]);
        await applyBaseline();
      }
      expect(await selectDueMarketReconciliationIds(t.db)).toEqual([id]);
      const checked = await reconcile(id);
      expect(checked.result.facts).toHaveProperty('positionRevision', null);
      expect(checked.result.ledgerCursor).toBe(Number(rows[0]!.cursor));
      expect(checked.result.passed).toBe(!deleted);
      if (deleted) expect(checked.result.findings.map((f) => f.code)).toContain('pair_supply');
      else expect(await selectDueMarketReconciliationIds(t.db)).toEqual([]);
      expect(await watchAlerts()).toEqual([]);
    },
  );

  it.each(['enabled', 'disabled', 'legacy', 'batch'])(
    'detects an unmatched payout that exactly offsets a collateral surplus (%s)',
    async (mode) => {
      const { id, createdBy } = await createMarket(t.db);
      await mintTestPairs(t.db, {
        marketId: id,
        yesHolderId: await person(),
        noHolderId: await person(),
        qty: 1,
      });
      await fundTestTreasury(t.db, 50n);
      await recordLegacyCorrectionForTest({
        amountCoin: 50n,
        from: { kind: 'treasury' },
        to: { kind: 'market_collateral', marketId: id },
        refType: 'audit_failure',
        refId: randomUUID(),
        idempotencyKey: randomUUID(),
      });
      const enable = () =>
        setReleaseSetting(t.db, {
          adminId: createdBy,
          key: RECONCILIATION_AUTO_PAUSE_SETTING.key,
          status: 'test',
          value: true,
        });
      if (mode === 'enabled' || mode === 'legacy') await enable();
      if (mode !== 'legacy') await applyBaseline();
      const { entry } = await pay(id, await person(), 'offset-surplus');
      if (mode === 'legacy') await applyBaseline();
      const payout = {
        code: 'pair_ledger',
        detail: 'settlement:payout:' + entry.id,
        expected: '0',
        actual: '50',
      };
      expect(await readSettlementWatch(t.db, id)).toEqual([payout]);
      expect(await read(id)).toEqual(clear);
      if (mode === 'batch') {
        expect(await t.db.transaction((tx) => reconcileTradingBatch(tx, [id], createdBy))).toBe(
          true,
        );
        const [saved] = await t.db
          .select()
          .from(reconciliationResults)
          .where(eq(reconciliationResults.marketId, id));
        expect(saved).toMatchObject({
          passed: true,
          findings: [],
          facts: { newMismatchCategories: ['settlement'], watch: { settlement: [payout] } },
        });
        expect(await watchAlerts()).toMatchObject([
          { params: { resultId: String(saved!.id), cause: 'asset_mismatch' } },
        ]);
      }
      const checked = await reconcile(id);
      expect(checked.result.facts.newMismatchCategories).toEqual(
        mode === 'batch' || mode === 'legacy' ? undefined : ['settlement'],
      );
      const blocks = mode === 'enabled';
      expect(checked.result.findings).toEqual(blocks ? [payout] : []);
      expect(checked.result.passed).toBe(!blocks);
      expect(checked.hold !== null).toBe(blocks);
      expect(checked.systemPause?.marketId).toBe(blocks ? id : undefined);
      expect(await watchAlerts()).toMatchObject(
        mode === 'legacy' ? [] : [{ params: { cause: 'asset_mismatch', automaticPause: blocks } }],
      );
      if (mode === 'disabled') await enable();
      expect((await reconcile(id)).result.findings).toEqual([]);
      expect(await watchAlerts()).toHaveLength(mode === 'legacy' ? 0 : 1);
    },
  );

  it('upgrades populated books with existing late fills, bot levels, discrepancies and repeated payouts without replaying any event', async () => {
    const { id } = await createMarket(t.db, {
      status: 'settling',
      resolvedResult: 'YES',
      judgementVersion: null,
    });
    const holder = await person();
    await mintTestPairs(t.db, {
      marketId: id,
      yesHolderId: holder,
      noHolderId: await person(),
      qty: 3,
    });
    const first = await pay(id, holder, 'legacy-a');
    const second = await pay(id, holder, 'legacy-b');
    const { id: marketId } = await createMarket(t.db);
    await createFill(t.db, { marketId, amountCoin: 30n });
    await passMarketClose(t.db, marketId);
    await createFill(t.db, { marketId, amountCoin: 70n });
    const bot = await createMarketMakerAccount(t.db);
    await createOrder(t.db, { marketId, userId: bot });
    const trading = await createMarket(t.db);
    await createOrder(t.db, { marketId: trading.id, userId: bot });
    await createPosition(t.db, { marketId, userId: holder, outcome: 'YES', qty: 1, lockedQty: 1 });
    expect((await read(id)).duplicatePayout).not.toBeNull();
    expect((await read(marketId)).postCloseFill).not.toBeNull();
    await t.asOwner('BEGIN');
    try {
      await t.asOwner(
        'DROP FUNCTION maker_watch_position_change(), maker_watch_fill(), maker_watch_payout(), maker_watch_void_binding(), maker_watch_strategy(), orders_stamp_maker_strategy(), maker_watch_settlement(uuid) CASCADE',
      );
      await t.asOwner('DROP INDEX ledger_entries_market_payout_idx');
      await t.asOwner('ALTER TABLE orders DROP COLUMN maker_strategy');
      await t.asOwner(
        'DROP TABLE maker_watch_baseline,maker_watch_evidence,maker_watch_position_revisions',
      );
      for (const statement of migration) await t.asOwner(statement);
      expect((await t.asOwner('SELECT * FROM maker_watch_evidence')).rows).toEqual([]);
      expect(
        (
          await t.asOwner(
            'SELECT code,detail,delta FROM maker_watch_baseline WHERE market_id=$1 ORDER BY code,detail',
            [id],
          )
        ).rows,
      ).toEqual([
        { code: 'pair_collateral', detail: 'settlement:remaining', delta: '-100' },
        ...[first, second]
          .map((p) => 'settlement:payout:' + p.entry.id)
          .sort()
          .map((detail) => ({ code: 'pair_ledger', detail, delta: '50' })),
      ]);
      expect((await t.asOwner('SELECT DISTINCT maker_strategy FROM orders')).rows).toEqual([
        { maker_strategy: null },
      ]);
      expect(
        (
          await t.asOwner(
            'SELECT code,detail,delta FROM maker_watch_baseline WHERE market_id=$1 ORDER BY code',
            [marketId],
          )
        ).rows,
      ).toEqual([
        { code: 'contract_lock', detail: holder + ':YES', delta: '1' },
        { code: 'market_maker_account_missing', detail: '', delta: 'missing' },
        { code: 'pair_collateral', detail: '', delta: '-100' },
        { code: 'pair_ledger', detail: '', delta: '-100' },
        { code: 'pair_supply', detail: '', delta: '-1' },
      ]);
      // Use the same connection as the migration so the original maker
      // really has no strategy stamp. Its quote and the new pool may coexist.
      const probe = new PgDialect().sqlToQuery(
        sql`SELECT ${makerWatchDueSql(sql`m.id`)} AS due FROM markets m WHERE m.id=${trading.id}`,
      );
      const scheduled = async () =>
        (await t.asOwner<{ due: boolean }>(probe.sql, probe.params)).rows[0]!.due;
      const add = (strategy: string) =>
        t.asOwner(
          `INSERT INTO orders(market_id,user_id,maker_strategy,idempotency_key,status,side,outcome,
          time_in_force,qty,limit_price,protected_limit_price)
          VALUES ($1,$2,$3,$4,'open','buy','YES','gtc',1,40,40)`,
          [trading.id, bot, strategy, randomUUID()],
        );
      await add('pool');
      expect(await scheduled()).toBe(false);
      await add('second');
      expect(await scheduled()).toBe(true);
    } finally {
      await t.asOwner('ROLLBACK');
    }
  });

  it('excludes market row lockers before the baseline can request a foreign-key lock', async () => {
    await t.asOwner('BEGIN');
    try {
      await t.asOwner(migration[0]!);
      // SELECT FOR UPDATE takes ROW SHARE on the table. Reproduce that
      // part of a concurrent pause request without a blocking row wait.
      await expect(
        t.db.transaction(async (tx) => {
          await tx.execute(sql`LOCK TABLE markets IN ROW SHARE MODE NOWAIT`);
        }),
      ).rejects.toMatchObject({ cause: { code: '55P03' } });
    } finally {
      await t.asOwner('ROLLBACK');
    }
  });

  it('rejects forged evidence and baseline rows, member origins and rewritten bot identities', async () => {
    const { id } = await createMarket(t.db);
    const denied = { cause: { code: '42501' } };
    await expect(
      t.db.insert(makerWatchEvidence).values({ marketId: id, kind: 'postCloseFill', recordId: 1n }),
    ).rejects.toMatchObject(denied);
    await expect(
      t.db
        .insert(makerWatchBaseline)
        .values({ marketId: id, code: 'pair_supply', detail: '', delta: '-1', lastResultId: 0n }),
    ).rejects.toMatchObject(denied);
    await expect(
      t.db.insert(makerWatchPositionRevisions).values({ marketId: id, revision: 1n }),
    ).rejects.toMatchObject(denied);
    await expect(t.db.delete(makerWatchPositionRevisions)).rejects.toMatchObject(denied);
    await expect(
      t.db.update(makerWatchPositionRevisions).set({ revision: 9n }),
    ).rejects.toMatchObject(denied);
    await expect(t.db.delete(makerWatchEvidence)).rejects.toMatchObject(denied);
    await expect(t.db.update(makerWatchBaseline).set({ delta: '1' })).rejects.toMatchObject(denied);
    const member = await person();
    expect((await quote(id, member, null)).makerStrategy).toBeNull();
    const refused = { cause: { constraint: 'orders_stamp_maker_strategy' } };
    await expect(quote(id, member, 'pool')).rejects.toMatchObject(refused);
    const bot = await createMarketMakerAccount(t.db);
    await expect(quote(id, bot, '')).rejects.toMatchObject(refused);
    const first = await quote(id, bot, null);
    expect(first.makerStrategy).toBe('pool');
    await expect(
      t.db
        .update(orders)
        .set({
          makerStrategy: 'other',
          status: 'partially_filled',
          filledQty: 1,
          filledAmountCoin: 40n,
        })
        .where(eq(orders.id, first.id)),
    ).rejects.toMatchObject(refused);
    expect(await read(id)).toEqual(clear);
  });

  it('uses the close at execution, includes equality and schedules a fresh incident even without a ledger entry', async () => {
    const { id: marketId } = await createMarket(t.db);
    const audit = () =>
      t.db.transaction((tx) => runMarketReconciliation(tx, marketId, { source: 'scheduled' }));
    await createFill(t.db, { marketId, amountCoin: 45n });
    const close = new Date('2020-06-01T01:00:00Z');
    await passMarketClose(t.db, marketId, close);
    await createFill(t.db, { marketId, amountCoin: 48n, createdAt: new Date(close.getTime() - 1) });
    expect(await read(marketId)).toEqual(clear);
    await audit();
    expect(await selectDueMarketReconciliationIds(t.db)).not.toContain(marketId);
    const first = await createFill(t.db, { marketId, amountCoin: 50n, createdAt: close });
    expect(await selectDueMarketReconciliationIds(t.db)).toContain(marketId);
    const observed = await read(marketId);
    expect(observed).toEqual({ ...clear, postCloseFill: first.id + ':1' });
    await audit();
    expect(await selectDueMarketReconciliationIds(t.db)).not.toContain(marketId);
    await createFill(t.db, { marketId, amountCoin: 55n, createdAt: new Date(close.getTime() + 1) });
    await passMarketClose(t.db, marketId, new Date(close.getTime() + 60_000));
    expect((await read(marketId)).postCloseFill).not.toEqual(observed.postCloseFill);
    expect(await selectDueMarketReconciliationIds(t.db)).toContain(marketId);
  });

  it('schedules a live member bid on a settled market without a market ledger or position change', async () => {
    const member = await person();
    const { id } = await createMarket(t.db, {
      status: 'settled',
      resolvedResult: 'YES',
      judgementVersion: null,
    });
    const before = await reconcile(id);
    expect(before.result.passed).toBe(true);
    expect(await selectDueMarketReconciliationIds(t.db)).toEqual([]);
    await quote(id, member, null);
    expect(await selectDueMarketReconciliationIds(t.db)).toEqual([id]);
    const after = await reconcile(id);
    expect(after.result.ledgerCursor).toBe(before.result.ledgerCursor);
    expect(after.result.facts.positionRevision).toBe(before.result.facts.positionRevision);
    expect(after.result.findings).toEqual([
      { code: 'settled_live_orders', expected: '0', actual: '1' },
    ]);
    expect(await watchAlerts()).toMatchObject([
      { params: { marketId: id, cause: 'asset_mismatch' } },
    ]);
  });

  it('captures a backdated fill after actual early close even when scheduled close remains in the future', async () => {
    const { id: marketId } = await createMarket(t.db, { status: 'closed' });
    const fill = await createFill(t.db, {
      marketId,
      amountCoin: 50n,
      createdAt: new Date('2018-01-01T00:00:00Z'),
    });
    expect(await read(marketId)).toEqual({ ...clear, postCloseFill: fill.id + ':1' });
  });

  it('recognizes overlapping maker origins without counting sides, levels, partial fills, members or other markets', async () => {
    const { id } = await createMarket(t.db);
    const bot = await createMarketMakerAccount(t.db);
    await createOrder(t.db, {
      marketId: id,
      userId: bot,
      qty: 3,
      filledQty: 2,
      status: 'partially_filled',
    });
    await createOrder(t.db, { marketId: id, userId: bot, outcome: 'NO', limitPriceCoin: 42 });
    await createOrder(t.db, { marketId: id, userId: bot, side: 'sell', limitPriceCoin: 60 });
    await createOrder(t.db, { marketId: id });
    const other = await createMarket(t.db);
    await quote(other.id, bot, 'second');
    expect(await read(id)).toEqual(clear);
    expect(await read(other.id)).toEqual(clear);
    const one = await quote(id, bot, 'second');
    const overlap = await read(id);
    expect(overlap.duplicateStrategy).toBe(one.arrivalSeq + ':1');
    expect(await due(id, clear)).toBe(true);
    const two = await quote(id, bot, 'second');
    await t.db
      .update(orders)
      .set({ status: 'partially_filled', filledQty: 1, filledAmountCoin: 40n })
      .where(eq(orders.id, one.id));
    expect(await read(id)).toEqual(overlap);
    expect(await due(id, overlap)).toBe(false);
    await cancel(one.id);
    const replacement = await quote(id, bot, 'second');
    const third = await quote(id, bot, 'third');
    await cancel(two.id);
    await cancel(third.id);
    await cancel(replacement.id);
    expect(await read(id)).toEqual(overlap);
    expect(await due(id, overlap)).toBe(false);
    const again = await quote(id, bot, 'second');
    expect((await read(id)).duplicateStrategy).toBe(again.arrivalSeq + ':2');
    expect(await due(id, overlap)).toBe(true);
  });

  it('preserves a short overlap for a later audit, ignores a replay after enabling and detects recurrence without an intervening audit', async () => {
    const { id } = await createMarket(t.db);
    const bot = await createMarketMakerAccount(t.db);
    const adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    const audit = () =>
      t.db.transaction((tx) => runMarketReconciliation(tx, id, { source: 'scheduled' }));
    const episode = async () => {
      const a = await quote(id, bot, 'secondary');
      const b = await quote(id, bot, null);
      await cancel(a.id);
      await cancel(b.id);
      return b.arrivalSeq;
    };
    await audit();
    const first = await episode();
    expect(await selectDueMarketReconciliationIds(t.db)).toEqual([id]);
    expect((await audit()).result.facts.watch).toMatchObject({ duplicateStrategy: first + ':1' });
    await setReleaseSetting(t.db, {
      adminId,
      key: RECONCILIATION_AUTO_PAUSE_SETTING.key,
      status: 'test',
      value: true,
    });
    expect(await selectDueMarketReconciliationIds(t.db)).toEqual([]);
    expect(await audit()).toMatchObject({ result: { passed: true }, systemPause: null });
    const second = await episode();
    expect(await selectDueMarketReconciliationIds(t.db)).toEqual([id]);
    const found = await audit();
    expect(found.result.facts.watch).toMatchObject({ duplicateStrategy: second + ':2' });
    expect(found.result.findings.map((row) => row.code)).toEqual(['duplicate_active_strategy']);
    expect(found.systemPause?.marketId).toBe(id);
  });

  it('records one edge for a multi-row insert and ignores both skipped and rolled back orders', async () => {
    const { id } = await createMarket(t.db);
    const bot = await createMarketMakerAccount(t.db);
    const [first, second] = await t.db
      .insert(orders)
      .values(['secondary', 'third', 'third', 'fourth'].map((key) => terms(id, bot, key)))
      .returning();
    expect((await read(id)).duplicateStrategy).toBe(second!.arrivalSeq + ':1');
    const { id: other } = await createMarket(t.db);
    const pool = await quote(other, bot, null);
    const knock = terms(other, bot, 'second');
    await t.db
      .insert(orders)
      .values({ ...knock, idempotencyKey: pool.idempotencyKey })
      .onConflictDoNothing();
    expect(await read(other)).toEqual(clear);
    await expect(
      t.db.transaction(async (tx) => {
        await tx.insert(orders).values(knock);
        expect(
          (await readMakerWatch(tx, other, await clockTimestamp(tx))).duplicateStrategy,
        ).not.toBeNull();
        throw new Error('abort overlap');
      }),
    ).rejects.toThrow('abort overlap');
    expect(await read(other)).toEqual(clear);
    expect(first!.arrivalSeq).toBeLessThan(second!.arrivalSeq);
  });

  it('detects a later statement using a lower reserved sequence in the same transaction', async () => {
    const { id } = await createMarket(t.db);
    const bot = await createMarketMakerAccount(t.db);
    const lower = await t.db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ n: string }>(sql`
        SELECT nextval(pg_get_serial_sequence('orders','arrival_seq'))::text AS n`);
      const reserved = rows[0]!.n;
      const [first] = await tx
        .insert(orders)
        .values(terms(id, bot, 'pool'))
        .returning();
      expect(first!.arrivalSeq).toBeGreaterThan(Number(reserved));
      await tx.execute(sql`INSERT INTO orders
        (market_id,user_id,maker_strategy,idempotency_key,status,side,outcome,
          time_in_force,qty,limit_price,protected_limit_price,arrival_seq)
        OVERRIDING SYSTEM VALUE VALUES
          (${id},${bot},'secondary',${randomUUID()},'open','buy','YES','gtc',1,40,40,${reserved})`);
      await tx.insert(orders).values(terms(id, bot, 'third'));
      return reserved;
    });
    expect((await read(id)).duplicateStrategy).toBe(lower + ':1');
  });

  it('serializes concurrent direct writers even if identity allocation precedes the market lock', async () => {
    const { id } = await createMarket(t.db);
    const bot = await createMarketMakerAccount(t.db);
    const { pending, pool } = await t.db.transaction(async (tx) => {
      await lockMarket(tx, id);
      const pending = quote(id, bot, 'second');
      await waitForLockWaiter(t.db.$client, 'secondary strategy waiting behind posting pool');
      const [pool] = await tx
        .insert(orders)
        .values(terms(id, bot, null))
        .returning();
      return { pending, pool };
    });
    const second = await pending;
    expect(second.arrivalSeq).toBeLessThan(pool!.arrivalSeq);
    expect((await read(id)).duplicateStrategy).toBe(second.arrivalSeq + ':1');
  });

  it('ignores renewal and elapsed rows, but retains an overlap that expires before the next audit', async () => {
    const {
      market: { id },
    } = await createOpenedMarket(t.db, {
      m15Rules: true,
      liquiditySettings: {
        budgetCoin: 10_000n,
        maxLossCoin: 5000n,
        b: 100_000,
        levels: 3,
        quantity: 10,
        safetyTicks: 1,
      },
    });
    const adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    await openOrderIntake(t.db, { adminId });
    await setReleaseSetting(t.db, {
      adminId,
      key: BOT_ORDER_TTL_SECONDS_SETTING.key,
      status: 'approved',
      value: 240,
    });
    await setReleaseSetting(t.db, {
      adminId,
      key: BOT_ORDER_RENEW_SECONDS_SETTING.key,
      status: 'approved',
      value: 1,
    });
    const bot = await createMarketMakerAccount(t.db);
    await t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId: id }));
    expect(await read(id)).toEqual(clear);
    await t.db.execute(
      sql`SELECT pg_sleep_until(max(created_at)+interval '1 second') FROM orders WHERE market_id=${id}`,
    );
    expect(await renewMarketMakerOrders(t.db, id)).toBeGreaterThan(0);
    const pool = await t.db.select().from(orders).where(eq(orders.marketId, id));
    expect(pool.every((o) => o.makerStrategy === 'pool' && o.renewedAt !== null)).toBe(true);
    expect(await read(id)).toEqual(clear);
    const now = await clockTimestamp(t.db);
    await quote(id, bot, 'old', new Date(now.getTime() - 300000));
    expect(await read(id)).toEqual(clear);
    const [timed] = await t.db
      .insert(orders)
      .values({
        ...terms(id, bot, 'secondary'),
        expiresAt: sql`clock_timestamp()+interval '1 second'`,
      })
      .returning();
    await t.db.execute(sql`SELECT pg_sleep_until(${timed!.expiresAt!.toISOString()}::timestamptz)`);
    const ended = await read(id);
    expect(ended.duplicateStrategy).toBe(timed!.arrivalSeq + ':1');
    expect(await due(id, clear)).toBe(true);
    const repeated = await quote(id, bot, 'secondary');
    expect((await read(id)).duplicateStrategy).toBe(repeated.arrivalSeq + ':2');
    expect(await due(id, ended)).toBe(true);
  });

  it.each([2, 3])(
    'allows both bound VOID credits per holder including %i contracts on the reverse leg',
    async (qty) => {
      const { id: marketId } = await createMarket(t.db, {
        status: 'settling',
        resolvedResult: 'VOID',
        judgementVersion: null,
      });
      const a = await person(),
        b = await person();
      await mintTestPairs(t.db, { marketId, yesHolderId: a, noHolderId: b, qty: 2 });
      await mintTestPairs(t.db, { marketId, yesHolderId: b, noHolderId: a, qty });
      expect(await readSettlementWatch(t.db, marketId)).toEqual([]);
      const paid = await t.db.transaction(async (tx) => {
        if (qty === 3) await tx.execute(sql`SET CONSTRAINTS maker_watch_payout IMMEDIATE`);
        return settleMarketPositions(tx, marketId);
      });
      expect(paid).toMatchObject({
        positions: 4,
        paidCoin: BigInt(2 + qty) * 100n,
      });
      expect((await read(marketId)).duplicatePayout).toBeNull();
      expect(await readSettlementWatch(t.db, marketId)).toEqual([]);
    },
  );

  it('blocks premature duplicate evidence when a VOID recipient binds the second credit first', async () => {
    const { id: marketId, ruleVersion } = await createMarket(t.db, {
      status: 'settling',
      resolvedResult: 'VOID',
      judgementVersion: null,
    });
    const a = await person(),
      b = await person();
    await mintTestPairs(t.db, { marketId, yesHolderId: a, noHolderId: b, qty: 2 });
    await mintTestPairs(t.db, { marketId, yesHolderId: b, noHolderId: a, qty: 1 });
    const reverse = (flush: boolean) =>
      t.db.transaction(async (tx) => {
        await lockMarket(tx, marketId);
        const claims = [];
        for (const outcome of ['YES', 'NO'] as const) {
          const where = and(
            eq(positions.marketId, marketId),
            eq(positions.userId, a),
            eq(positions.outcome, outcome),
          );
          const [holding] = await tx.select().from(positions).where(where).for('update');
          const { entry } = await credit(
            tx,
            marketId,
            a,
            ledgerKeys.settlement(marketId, null, a, outcome),
            BigInt(holding!.qty) * 50n,
          );
          claims.push({ entry, holding: holding!, where });
        }
        for (const { entry, holding, where } of claims.reverse()) {
          const settlementPnlCoin = entry.amountCoin - holding.costBasisCoin;
          await tx.insert(positionSettlements).values({
            marketId,
            userId: a,
            outcome: holding.outcome,
            judgementVersion: null,
            ruleVersion,
            result: 'VOID',
            qty: holding.qty,
            costBasisCoin: holding.costBasisCoin,
            realizedPnlBeforeCoin: holding.realizedPnlCoin,
            payoutPerContractCoin: 50,
            payoutCoin: entry.amountCoin,
            settlementPnlCoin,
            ledgerEntryId: entry.id,
            settledAt: entry.createdAt,
          });
          await tx
            .update(positions)
            .set({
              qty: 0,
              costBasisCoin: 0n,
              settled: true,
              realizedPnlCoin: holding.realizedPnlCoin + settlementPnlCoin,
            })
            .where(where);
          if (flush && holding.outcome === 'NO')
            await tx.execute(sql`SET CONSTRAINTS maker_watch_payout IMMEDIATE`);
        }
      });
    await expect(reverse(true)).rejects.toMatchObject({
      cause: { code: '23514', message: 'defer maker_watch_payout until VOID claims are bound' },
    });
    expect((await read(marketId)).duplicatePayout).toBeNull();
    expect(await t.db.select().from(positionSettlements)).toEqual([]);
    await reverse(false);
    expect((await read(marketId)).duplicatePayout).toBeNull();
    expect(await readSettlementWatch(t.db, marketId)).toEqual([]);
  });

  async function partialVoidSettlement() {
    const { id: marketId, ruleVersion } = await createMarket(t.db);
    const a = await person(),
      b = await person();
    await mintTestPairs(t.db, { marketId, yesHolderId: a, noHolderId: b, qty: 2 });
    await mintTestPairs(t.db, { marketId, yesHolderId: b, noHolderId: a, qty: 1 });
    await t.db
      .update(markets)
      .set({ status: 'settling', resolvedResult: 'VOID', judgementVersion: null })
      .where(eq(markets.id, marketId));
    // Simulate the first preserved claim of a recovery. The remaining
    // collateral must be 200 Coin, even though the original principal is 300.
    const bind = (outcome: 'YES' | 'NO', earlyFlush = false) =>
      t.db.transaction(async (tx) => {
        await lockMarket(tx, marketId);
        const claim = and(
          eq(positions.marketId, marketId),
          eq(positions.userId, a),
          eq(positions.outcome, outcome),
        );
        const [p] = await tx.select().from(positions).where(claim).for('update');
        const { entry } = await credit(
          tx,
          marketId,
          a,
          ledgerKeys.settlement(marketId, null, a, outcome),
          BigInt(p!.qty) * 50n,
        );
        if (earlyFlush) await tx.execute(sql`SET CONSTRAINTS maker_watch_payout IMMEDIATE`);
        const settlementPnlCoin = entry.amountCoin - p!.costBasisCoin;
        await tx.insert(positionSettlements).values({
          marketId,
          userId: a,
          outcome,
          judgementVersion: null,
          ruleVersion,
          result: 'VOID',
          qty: p!.qty,
          costBasisCoin: p!.costBasisCoin,
          realizedPnlBeforeCoin: p!.realizedPnlCoin,
          payoutPerContractCoin: 50,
          payoutCoin: entry.amountCoin,
          settlementPnlCoin,
          ledgerEntryId: entry.id,
          settledAt: entry.createdAt,
        });
        await tx
          .update(positions)
          .set({
            qty: 0,
            costBasisCoin: 0n,
            settled: true,
            realizedPnlCoin: p!.realizedPnlCoin + settlementPnlCoin,
          })
          .where(claim);
      });
    await bind('YES');
    return { marketId, a, b, bind };
  }

  it.each([true, false])(
    'keeps a paid holder’s retired remainder from hiding another holder’s missing claim (settled=%s)',
    async (settled) => {
      const { marketId, a, b } = await partialVoidSettlement();
      // A's permanent YES claim for two contracts already represents this row.
      // A's separate NO and B's outstanding YES must both still count.
      await t.db
        .update(positions)
        .set({ qty: 1, settled })
        .where(
          and(
            eq(positions.marketId, marketId),
            eq(positions.userId, a),
            eq(positions.outcome, 'YES'),
          ),
        );
      await applyBaseline();
      expect(await t.db.select().from(makerWatchBaseline)).toMatchObject([
        { marketId, code: 'retired_position', detail: a + ':YES', delta: '1' },
      ]);
      if (!settled) {
        // A rollback worker had no specific finding for the restored
        // position. Its settlement error cannot establish a repair.
        const findings = [
          {
            code: 'settlement_books',
            expected: 'reconciled',
            actual: `Market ${marketId} settlement: recorded holding is not retired`,
          },
        ];
        await t.db.execute(sql`INSERT INTO reconciliation_results
          (scope,target_key,market_id,source,passed,checked_at,ledger_cursor,findings,facts)
          VALUES('market','market:'||${marketId}::text,${marketId},'scheduled',false,clock_timestamp(),0,${JSON.stringify(findings)}::jsonb,'{"status":"settling"}')`);
      }
      expect(await readSettlementWatch(t.db, marketId)).toEqual([]);
      const legacy = await reconcile(marketId);
      expect(legacy.result.findings).toContainEqual({
        code: 'retired_position',
        detail: a + ':YES',
        expected: '0',
        actual: '1',
      });
      expect(await watchAlerts()).toEqual([]);

      await t.asOwner("DELETE FROM positions WHERE market_id=$1 AND user_id=$2 AND outcome='YES'", [
        marketId,
        b,
      ]);
      expect(await readSettlementWatch(t.db, marketId)).toEqual([
        { code: 'pair_collateral', detail: 'settlement:remaining', expected: '100', actual: '200' },
        { code: 'pair_ledger', detail: 'settlement:principal', expected: '200', actual: '300' },
        { code: 'pair_supply', detail: 'settlement:supply', expected: '2', actual: '3' },
      ]);
      await reconcile(marketId);
      await reconcile(marketId);
      expect(await watchAlerts()).toMatchObject([
        { params: { marketId, cause: 'asset_mismatch' } },
      ]);
    },
  );

  it.each([
    'contract supply does not match pair collateral',
    'settlement record does not match its position or judgement',
  ])(
    'rearms a restored paid holding when the rollback audit passed the holdings loop before reporting %s',
    async (reason) => {
      const { marketId, a, b } = await partialVoidSettlement();
      const setHolding = (qty: number) =>
        t.db
          .update(positions)
          .set({ qty, settled: qty === 0 })
          .where(
            and(
              eq(positions.marketId, marketId),
              eq(positions.userId, a),
              eq(positions.outcome, 'YES'),
            ),
          );
      await setHolding(1);
      await t.asOwner("DELETE FROM positions WHERE market_id=$1 AND user_id=$2 AND outcome='YES'", [
        marketId,
        b,
      ]);
      await applyBaseline();
      expect((await reconcile(marketId)).result.facts.watch).toMatchObject({ assets: [] });

      // A's quantity was repaired. An old worker can still fail in
      // record validation or in the subsequent aggregate checks.
      await setHolding(0);
      if (reason.startsWith('settlement record')) {
        await t.db
          .update(positions)
          .set({ realizedPnlCoin: sql`${positions.realizedPnlCoin} + 1` })
          .where(
            and(
              eq(positions.marketId, marketId),
              eq(positions.userId, a),
              eq(positions.outcome, 'YES'),
            ),
          );
      }
      const actual = `Market ${marketId} settlement: ${reason}`;
      await expect(
        t.db.transaction(async (tx) => {
          const [market] = await tx.select().from(markets).where(eq(markets.id, marketId));
          const holdings = await tx
            .select()
            .from(positions)
            .where(eq(positions.marketId, marketId));
          const records = await tx
            .select()
            .from(positionSettlements)
            .where(eq(positionSettlements.marketId, marketId));
          await checkMarketSettlementBooks(tx, market!, holdings, records, false, true);
        }),
      ).rejects.toThrow(actual);
      const findings = [{ code: 'settlement_books', expected: 'reconciled', actual }];
      await t.db.execute(sql`INSERT INTO reconciliation_results
      (scope,target_key,market_id,source,passed,checked_at,ledger_cursor,findings,facts)
      VALUES('market','market:'||${marketId}::text,${marketId},'scheduled',false,clock_timestamp(),0,${JSON.stringify(findings)}::jsonb,'{"status":"settling"}')`);
      await setHolding(1);
      const repeated = await reconcile(marketId);
      expect(repeated.result.facts.newMismatchCategories).toEqual(['asset']);
      expect(repeated.result.facts.watch).toMatchObject({
        assets: [
          watchSignature({
            code: 'retired_position',
            detail: a + ':YES',
            expected: '0',
            actual: '1',
          }),
        ],
      });
      await reconcile(marketId);
      expect(await watchAlerts()).toMatchObject([
        { params: { marketId, cause: 'asset_mismatch' } },
      ]);
    },
  );

  it('preserves a restored paid holding through an old resolved audit that only counted permanent records', async () => {
    const { marketId, a } = await partialVoidSettlement();
    await t.db.update(markets).set({ status: 'resolved' }).where(eq(markets.id, marketId));
    const holding = and(
      eq(positions.marketId, marketId),
      eq(positions.userId, a),
      eq(positions.outcome, 'YES'),
    );
    await t.db
      .update(positions)
      .set({ qty: 2, settled: false, costBasisCoin: 100n })
      .where(holding);
    await applyBaseline();
    const findings = [
      { code: 'unexpected_settlement_records', expected: '0', actual: '1' },
      { code: 'pair_collateral', expected: '300', actual: '200' },
    ];
    await t.db.execute(sql`INSERT INTO reconciliation_results
      (scope,target_key,market_id,source,passed,checked_at,ledger_cursor,findings,facts)
      VALUES('market','market:'||${marketId}::text,${marketId},'scheduled',false,clock_timestamp(),0,${JSON.stringify(findings)}::jsonb,'{"status":"resolved"}')`);
    const unchanged = await reconcile(marketId);
    expect(unchanged.result.findings).toContainEqual({
      code: 'retired_position',
      detail: a + ':YES',
      expected: '0',
      actual: '2',
    });
    expect(unchanged.result.facts.watch).toMatchObject({ assets: [] });
    expect(await watchAlerts()).toEqual([]);
  });

  it.each([0, 1, 2])(
    'rearms a restored two-contract NO holding only when an old total excludes it (total=%i)',
    async (previous) => {
      const { marketId, a, b, bind } = await partialVoidSettlement();
      await bind('NO');
      await t.db.update(markets).set({ status: 'resolved' }).where(eq(markets.id, marketId));
      const holding = (userId: string, outcome: 'YES' | 'NO') =>
        and(
          eq(positions.marketId, marketId),
          eq(positions.userId, userId),
          eq(positions.outcome, outcome),
        );
      // Isolate this NO quantity. All YES holdings and the paid claims
      // stay the same across both audits.
      await t.db.update(positions).set({ qty: 2 }).where(holding(b, 'YES'));
      await t.db.update(positions).set({ qty: 0, costBasisCoin: 0n }).where(holding(b, 'NO'));
      const restore = (qty: number) =>
        t.db
          .update(positions)
          .set({ qty, settled: qty === 0 })
          .where(holding(a, 'NO'));
      await restore(2);
      await applyBaseline();
      const initial = await reconcile(marketId);
      expect(initial.result.facts.watch).toMatchObject({ assets: [] });
      await restore(previous);
      // Pre-0124 counted the permanent records but didn't link them
      // to a restored position with a missing settled flag.
      const findings = initial.result.findings.filter((f) => f.code !== 'retired_position');
      if (previous !== 2)
        findings.push({ code: 'pair_supply', expected: '2', actual: String(previous) });
      const facts = { status: 'resolved', yesQty: '2', noQty: String(previous) };
      await t.db.execute(sql`INSERT INTO reconciliation_results
      (scope,target_key,market_id,source,passed,checked_at,ledger_cursor,findings,facts)
      VALUES('market','market:'||${marketId}::text,${marketId},'scheduled',false,clock_timestamp(),0,${JSON.stringify(findings)}::jsonb,${JSON.stringify(facts)}::jsonb)`);
      await restore(2);
      const repeated = await reconcile(marketId);
      expect(repeated.result.facts.newMismatchCategories).toEqual(
        previous < 2 ? ['asset'] : undefined,
      );
      expect((await reconcile(marketId)).result.facts.newMismatchCategories).toBeUndefined();
      expect(await watchAlerts()).toHaveLength(previous < 2 ? 1 : 0);
    },
  );

  it('alerts once for a paid claim restored from an unsettled snapshot after deployment', async () => {
    const { marketId, a } = await partialVoidSettlement();
    await applyBaseline();
    expect((await reconcile(marketId)).result.passed).toBe(true);
    await t.db
      .update(positions)
      .set({ qty: 2, costBasisCoin: 100n, settled: false })
      .where(
        and(
          eq(positions.marketId, marketId),
          eq(positions.userId, a),
          eq(positions.outcome, 'YES'),
        ),
      );
    expect(await selectDueMarketReconciliationIds(t.db)).toEqual([marketId]);
    expect(await readSettlementWatch(t.db, marketId)).toEqual([]);
    const audit = await reconcile(marketId);
    expect(audit.result.findings).toMatchObject([
      { code: 'retired_position', detail: a + ':YES', expected: '0', actual: '2' },
      { code: 'settlement_books' },
    ]);
    expect(audit.hold).not.toBeNull();
    await reconcile(marketId);
    expect(await watchAlerts()).toMatchObject([{ params: { marketId, cause: 'asset_mismatch' } }]);
  });

  it.each(['between', 'after'] as const)(
    'counts one excess payout %s the bound VOID credits and saves both variances',
    async (order) => {
      const { marketId, a, bind } = await partialVoidSettlement();
      if (order === 'after') await bind('NO');
      const extra = await pay(marketId, a, 'unbound-extra');
      const marker = extra.entry.id + ':1';
      expect((await read(marketId)).duplicatePayout).toBe(marker);
      await reconcile(marketId);
      if (order === 'between') await bind('NO');
      expect((await read(marketId)).duplicatePayout).toBe(marker);
      const audit = await reconcile(marketId);
      expect(audit.hold).not.toBeNull();
      expect(audit.result.findings.map((f) => f.code)).toEqual(['settlement_books']);
      expect(audit.result.facts.watch).toMatchObject({
        settlement: [
          {
            code: 'pair_collateral',
            detail: 'settlement:remaining',
            expected: '150',
            actual: '100',
          },
          {
            code: 'pair_ledger',
            detail: 'settlement:payout:' + extra.entry.id,
            expected: '0',
            actual: '50',
          },
        ],
        duplicatePayout: marker,
      });
      expect((await watchAlerts()).map((alert) => alert.params.cause).sort()).toEqual([
        'asset_mismatch',
        'duplicate_payout',
      ]);
    },
  );

  it('retains a paid VOID claim through a partial settlement and accepts the opposite claim on retry', async () => {
    const { marketId, bind } = await partialVoidSettlement();
    // A flush between credit and binding must fail atomically, leaving
    // no permanent evidence against the legitimate retry below.
    await expect(bind('NO', true)).rejects.toMatchObject({
      cause: { code: '23514', message: 'defer maker_watch_payout until VOID claims are bound' },
    });
    expect((await read(marketId)).duplicatePayout).toBeNull();
    expect(await readSettlementWatch(t.db, marketId)).toEqual([]);
    await t.db.transaction((tx) => settleMarketPositions(tx, marketId));
    expect((await read(marketId)).duplicatePayout).toBeNull();
    expect(await readSettlementWatch(t.db, marketId)).toEqual([]);
  });

  it.each(['no second claim', 'wrong amount'] as const)(
    'does not exempt two canonical VOID keys with %s, even in one commit',
    async (kind) => {
      const { id: marketId } = await createMarket(t.db, {
        status: 'settling',
        resolvedResult: 'VOID',
        judgementVersion: null,
      });
      const a = await person(),
        b = await person();
      await mintTestPairs(t.db, { marketId, yesHolderId: a, noHolderId: b, qty: 2 });
      if (kind === 'wrong amount')
        await mintTestPairs(t.db, { marketId, yesHolderId: b, noHolderId: a, qty: 1 });
      const [first, second] = await t.db.transaction(async (tx) => {
        await lockMarket(tx, marketId);
        const yes = await credit(
          tx,
          marketId,
          a,
          ledgerKeys.settlement(marketId, null, a, 'YES'),
          100n,
        );
        const no = await credit(
          tx,
          marketId,
          a,
          ledgerKeys.settlement(marketId, null, a, 'NO'),
          kind === 'wrong amount' ? 100n : 50n,
        );
        return [yes, no] as const;
      });
      expect((await read(marketId)).duplicatePayout).toBe(second.entry.id + ':1');
      const variances = await readSettlementWatch(t.db, marketId);
      for (const { entry } of [first, second])
        expect(variances).toContainEqual({
          code: 'pair_ledger',
          detail: 'settlement:payout:' + entry.id,
          expected: '0',
          actual: String(entry.amountCoin),
        });
      expect(variances).toContainEqual({
        code: 'pair_collateral',
        detail: 'settlement:remaining',
        expected: kind === 'wrong amount' ? '300' : '200',
        actual: kind === 'wrong amount' ? '100' : '50',
      });
    },
  );

  it('compares settling claims to principal and outstanding collateral, baselines the signed deltas and delivers on a change', async () => {
    const { id, createdBy } = await createMarket(t.db);
    const holder = await person();
    await mintTestPairs(t.db, {
      marketId: id,
      yesHolderId: holder,
      noHolderId: await person(),
      qty: 2,
    });
    await t.db
      .update(markets)
      .set({ status: 'settling', resolvedResult: 'YES' })
      .where(eq(markets.id, id));
    const setQty = (qty: number) =>
      t.db
        .update(positions)
        .set({ qty })
        .where(and(eq(positions.marketId, id), eq(positions.userId, holder)));
    await setQty(3);
    const discrepancies = await readSettlementWatch(t.db, id);
    expect(discrepancies).toEqual([
      { code: 'pair_collateral', detail: 'settlement:remaining', expected: '300', actual: '200' },
      { code: 'pair_ledger', detail: 'settlement:principal', expected: '300', actual: '200' },
      { code: 'pair_supply', detail: 'settlement:supply', expected: '3', actual: '2' },
    ]);
    await applyBaseline();
    await setReleaseSetting(t.db, {
      adminId: createdBy,
      key: RECONCILIATION_AUTO_PAUSE_SETTING.key,
      status: 'test',
      value: true,
    });
    const legacy = await reconcile(id);
    expect(legacy.result.findings.map((f) => f.code)).toEqual(['settlement_books']);
    expect(legacy.result.facts.watch).toMatchObject({ assets: [] });
    expect(legacy.hold).not.toBeNull();
    expect(await watchAlerts()).toEqual([]);
    await setQty(4);
    const changed = await reconcile(id);
    expect(changed.result.findings.map((f) => f.code)).toEqual(['settlement_books']);
    expect(changed.systemPause).toBeNull();
    expect(await watchAlerts()).toMatchObject([
      { urgency: 'urgent', params: { marketId: id, cause: 'asset_mismatch' } },
    ]);
    const [alert] = await watchAlerts();
    expect(
      await t.db
        .select()
        .from(adminAlertDeliveries)
        .where(eq(adminAlertDeliveries.alertId, alert!.id)),
    ).toContainEqual(expect.objectContaining({ status: 'pending', recipientId: createdBy }));
    await reconcile(id);
    expect(await watchAlerts()).toHaveLength(1);
    await setQty(2);
    expect((await reconcile(id)).result.passed).toBe(true);
    await setQty(3);
    await reconcile(id);
    expect(await watchAlerts()).toHaveLength(2);
  });

  it.each(['YES', 'NO', 'VOID'] as const)(
    'keeps existing signed pair discrepancies when %s settlement starts',
    async (result) => {
      const { id, createdBy } = await createMarket(t.db);
      const holder = await person();
      await mintTestPairs(t.db, {
        marketId: id,
        yesHolderId: holder,
        noHolderId: await person(),
        qty: 1,
      });
      await t.db
        .update(markets)
        .set({ status: 'resolved', resolvedResult: result, judgementVersion: null })
        .where(eq(markets.id, id));
      // The YES example leaves principal intact. The others also exercise the
      // independent principal and collateral checks with mismatched supply.
      const outcome = result === 'YES' ? 'NO' : 'YES';
      const setQty = (qty: number) =>
        t.db
          .update(positions)
          .set({ qty })
          .where(and(eq(positions.marketId, id), eq(positions.outcome, outcome)));
      await setQty(2);
      if (result !== 'VOID') await applyBaseline();
      const observed = await reconcile(id);
      expect(await watchAlerts()).toHaveLength(result === 'VOID' ? 1 : 0);
      await setReleaseSetting(t.db, {
        adminId: createdBy,
        key: RECONCILIATION_AUTO_PAUSE_SETTING.key,
        status: 'test',
        value: true,
      });
      await t.db.transaction(async (tx) => {
        await lockMarket(tx, id);
        await transitionMarket(tx, {
          marketId: id,
          from: 'resolved',
          to: 'settling',
          type: 'settling',
          actorId: null,
          payload: { source: 'job' },
          at: await clockTimestamp(tx),
        });
      });
      const after = await reconcile(id);
      expect(after.result.findings.map((f) => f.code)).toEqual(['settlement_books']);
      expect(after.result.facts.watch).toEqual({
        ...(observed.result.facts.watch as object),
        settlement: await readSettlementWatch(t.db, id),
      });
      expect(await watchAlerts()).toHaveLength(result === 'VOID' ? 1 : 0);
      await setQty(3);
      await reconcile(id);
      expect(await watchAlerts()).toHaveLength(result === 'VOID' ? 2 : 1);
    },
  );

  it('retains the payout identity even when the collateral check also fails', async () => {
    const { id, createdBy } = await createMarket(t.db);
    await mintTestPairs(t.db, {
      marketId: id,
      yesHolderId: await person(),
      noHolderId: await person(),
      qty: 1,
    });
    await setReleaseSetting(t.db, {
      adminId: createdBy,
      key: RECONCILIATION_AUTO_PAUSE_SETTING.key,
      status: 'test',
      value: true,
    });
    const { entry } = await pay(id, await person(), 'collateral-gap');
    const run = await reconcile(id);
    expect(run.result.findings).toMatchObject([
      { code: 'pair_collateral' },
      { code: 'pair_ledger', detail: 'settlement:payout:' + entry.id, expected: '0', actual: '50' },
    ]);
  });

  it('keeps a malformed retired holding in both supply equations across the settlement boundary', async () => {
    const { id } = await createMarket(t.db);
    await mintTestPairs(t.db, {
      marketId: id,
      yesHolderId: await person(),
      noHolderId: await person(),
      qty: 1,
    });
    await t.db.execute(
      sql`UPDATE positions SET settled=true WHERE market_id=${id} AND outcome='YES'`,
    );
    await t.db
      .update(markets)
      .set({ status: 'resolved', resolvedResult: 'YES', judgementVersion: null })
      .where(eq(markets.id, id));
    await applyBaseline();
    expect((await reconcile(id)).result.findings.map((f) => f.code)).toEqual(['retired_position']);
    await t.db.transaction(async (tx) => {
      await lockMarket(tx, id);
      await transitionMarket(tx, {
        marketId: id,
        from: 'resolved',
        to: 'settling',
        type: 'settling',
        actorId: null,
        payload: { source: 'job' },
        at: await clockTimestamp(tx),
      });
    });
    expect(await readSettlementWatch(t.db, id)).toEqual([]);
    await reconcile(id);
    expect(await watchAlerts()).toEqual([]);
  });

  it('keeps a legacy unmatched credit through a resolved audit, rollback gap and settlement', async () => {
    const { id } = await createMarket(t.db);
    const holder = await person();
    await mintTestPairs(t.db, {
      marketId: id,
      yesHolderId: holder,
      noHolderId: await person(),
      qty: 3,
    });
    await t.db
      .update(markets)
      .set({ status: 'resolved', resolvedResult: 'YES', judgementVersion: null })
      .where(eq(markets.id, id));
    const { entry } = await pay(id, holder, 'legacy-unbound');
    await applyBaseline();
    expect(await readSettlementWatch(t.db, id)).toEqual([
      { code: 'pair_ledger', detail: 'settlement:payout:' + entry.id, expected: '0', actual: '50' },
    ]);
    const before = await reconcile(id);
    expect(before.result.findings.map((f) => f.code)).toEqual(['pair_collateral']);
    expect(await watchAlerts()).toEqual([]);
    // An older worker could see the aggregate shortage but not an individual
    // payout before settlement. Such an audit cannot prove the credit went away.
    await t.db.execute(sql`INSERT INTO reconciliation_results
      (scope,target_key,market_id,source,passed,checked_at,ledger_cursor,findings,facts)
      SELECT scope,target_key,market_id,source,passed,clock_timestamp(),ledger_cursor,findings,facts-'watch'
      FROM reconciliation_results WHERE id=${before.result.id}`);
    await t.db.transaction(async (tx) => {
      await lockMarket(tx, id);
      await transitionMarket(tx, {
        marketId: id,
        from: 'resolved',
        to: 'settling',
        type: 'settling',
        actorId: null,
        payload: { source: 'job' },
        at: await clockTimestamp(tx),
      });
    });
    const after = await reconcile(id);
    expect(after.result.findings.map((f) => f.code)).toEqual(['settlement_books']);
    expect(after.result.facts.watch).toEqual({
      ...(before.result.facts.watch as object),
      settlement: [
        { code: 'pair_collateral', detail: 'settlement:remaining', expected: '300', actual: '250' },
        {
          code: 'pair_ledger',
          detail: 'settlement:payout:' + entry.id,
          expected: '0',
          actual: '50',
        },
      ],
    });
    expect(await watchAlerts()).toEqual([]);
    await pay(id, await person(), 'new-unbound');
    await reconcile(id);
    expect(await watchAlerts()).toMatchObject([{ params: { cause: 'asset_mismatch' } }]);
  });

  it('retains the hold without an asset alert on a missing judgement and otherwise balanced claims', async () => {
    const { id } = await createMarket(t.db);
    await mintTestPairs(t.db, {
      marketId: id,
      yesHolderId: await person(),
      noHolderId: await person(),
      qty: 2,
    });
    await t.db
      .update(markets)
      .set({ status: 'settling', resolvedResult: null })
      .where(eq(markets.id, id));
    expect(await readSettlementWatch(t.db, id)).toEqual([]);
    const run = await reconcile(id);
    expect(run.hold).not.toBeNull();
    expect(run.result.findings.map((f) => f.code)).toEqual(['settlement_books']);
    expect(await watchAlerts()).toEqual([]);
  });

  it('keeps a repair observed before settlement even with another malformed retired position', async () => {
    const { id } = await createMarket(t.db);
    const holder = await person();
    await mintTestPairs(t.db, {
      marketId: id,
      yesHolderId: holder,
      noHolderId: await person(),
      qty: 1,
    });
    await t.db.execute(
      sql`UPDATE positions SET settled=true WHERE market_id=${id} AND outcome='YES'`,
    );
    await t.db.execute(sql`UPDATE positions SET qty=2 WHERE market_id=${id} AND outcome='NO'`);
    await t.db
      .update(markets)
      .set({ status: 'resolved', resolvedResult: 'YES', judgementVersion: null })
      .where(eq(markets.id, id));
    await applyBaseline();
    // The old worker counted both positions in RESOLVED. Its retired-position
    // finding is all that remained after NO was repaired to one contract.
    const retired = [{ code: 'retired_position', expected: '0', actual: '1', detail: holder }];
    await t.db.execute(sql`INSERT INTO reconciliation_results
      (scope,target_key,market_id,source,passed,checked_at,ledger_cursor,findings,facts)
      VALUES('market','market:'||${id}::text,${id},'scheduled',false,clock_timestamp(),0,${JSON.stringify(retired)}::jsonb,'{"status":"resolved"}')`);
    await t.db.transaction(async (tx) => {
      await lockMarket(tx, id);
      await transitionMarket(tx, {
        marketId: id,
        from: 'resolved',
        to: 'settling',
        type: 'settling',
        actorId: null,
        payload: { source: 'job' },
        at: await clockTimestamp(tx),
      });
    });
    await reconcile(id);
    expect(await watchAlerts()).toMatchObject([{ params: { cause: 'asset_mismatch' } }]);
  });

  it('matches retired-position baselines by both holder and outcome', async () => {
    const { id } = await createMarket(t.db, { status: 'settled', resolvedResult: 'YES' });
    const userId = await person();
    for (const outcome of ['YES', 'NO'] as const)
      await createPosition(t.db, { marketId: id, userId, outcome, qty: 1, settled: true });
    await applyBaseline();
    const oldAudit = async (actual: string[]) => {
      const findings = actual.map((amount) => ({
        code: 'retired_position',
        expected: '0',
        actual: amount,
        detail: userId,
      }));
      await t.db.execute(sql`INSERT INTO reconciliation_results
        (scope,target_key,market_id,source,passed,checked_at,ledger_cursor,findings,facts)
        VALUES('market','market:'||${id}::text,${id},'scheduled',false,clock_timestamp(),0,${JSON.stringify(findings)}::jsonb,'{"status":"settled"}')`);
    };
    await oldAudit(['1', '1']);
    const run = await reconcile(id);
    expect(
      run.result.findings
        .filter((f) => f.code === 'retired_position')
        .map((f) => f.detail)
        .sort(),
    ).toEqual([userId + ':NO', userId + ':YES']);
    expect(run.result.facts.watch).toMatchObject({ assets: [] });
    expect(await watchAlerts()).toEqual([]);
    await t.db
      .update(positions)
      .set({ qty: 2 })
      .where(and(eq(positions.marketId, id), eq(positions.outcome, 'NO')));
    await reconcile(id);
    expect(await watchAlerts()).toMatchObject([
      { params: { marketId: id, cause: 'asset_mismatch' } },
    ]);
    await oldAudit(['2', '1']);
    await reconcile(id);
    expect(await watchAlerts()).toHaveLength(1);
    // The same quantity on the other outcome is a new mismatch.
    await t.db
      .update(positions)
      .set({ qty: 2 })
      .where(and(eq(positions.marketId, id), eq(positions.outcome, 'YES')));
    await reconcile(id);
    expect(await watchAlerts()).toHaveLength(2);
  });

  it.each(['YES', 'VOID'] as const)(
    'detects repeated %s payment to one holder on different keys, including a backdated credit',
    async (resolvedResult) => {
      const { id: marketId } = await createMarket(t.db, {
        status: 'settling',
        resolvedResult,
        judgementVersion: null,
      });
      const a = await person(),
        b = await person();
      await mintTestPairs(t.db, { marketId, yesHolderId: a, noHolderId: b, qty: 5 });
      const first = ledgerKeys.settlement(marketId, null, a, 'YES');
      await pay(marketId, a, first);
      await pay(marketId, b, ledgerKeys.settlement(marketId, null, b, 'NO'));
      const prior = await read(marketId);
      expect(prior.duplicatePayout).toBeNull();
      await pay(marketId, a, ledgerKeys.settlement(marketId, 2, a, 'YES'));
      const latest = await read(marketId);
      expect(latest.duplicatePayout).toMatch(/^\d+:1$/);
      expect(await due(marketId, prior)).toBe(true);
      expect(await due(marketId, latest)).toBe(false);
    },
  );

  it('matches the existing ledger audit per account, including both an asset gap and a partial buy lock', async () => {
    const { id: marketId } = await createMarket(t.db);
    const userId = await fundMarketMakerFunds(t.db, marketId, 1_000n);
    const { accountId } = await t.db.transaction((tx) =>
      lockCoin(tx, { kind: 'market_maker_funds', marketId }, 25n),
    );
    await createOrder(t.db, { marketId, userId, qty: 3, filledQty: 1, status: 'partially_filled' });
    await damageActualCoinForTest(accountId, -7n);
    await t.asOwner(migration.find((s) => s.includes('INSERT INTO maker_watch_baseline'))!);
    const audit = await t.db.transaction((tx) =>
      runMarketReconciliation(tx, marketId, { source: 'scheduled' }),
    );
    expect(audit.result.passed).toBe(false);
    expect(audit.result.findings.map((f) => [f.code, f.detail, makerWatchDelta(f)])).toEqual([
      ['account_balance', String(accountId), '-7'],
      ['coin_lock', String(accountId), '-75'],
    ]);
    expect(await filterMakerWatchFindings(t.db, marketId, audit.result.findings)).toEqual([]);
    expect(audit.result.facts.watch).toMatchObject({ assets: [] });
  });

  it('uses the deployment result boundary to ignore an earlier pass but recognize a later repair by the old worker', async () => {
    const oldPass = async (id: string) =>
      t.db.execute(sql`INSERT INTO reconciliation_results
      (scope,target_key,market_id,source,passed,checked_at,ledger_cursor,findings,facts)
      VALUES('market','market:'||${id}::text,${id},'scheduled',true,clock_timestamp(),0,'[]','{}')`);
    const { id } = await createMarket(t.db);
    await oldPass(id);
    const holder = await person();
    await createPosition(t.db, { marketId: id, userId: holder, outcome: 'YES', qty: 1 });
    await applyBaseline();
    const gap: ReconciliationFinding = { code: 'pair_supply', expected: '1', actual: '0' };
    expect(await filterMakerWatchFindings(t.db, id, [gap])).toEqual([]);
    await t.db.update(positions).set({ qty: 0 }).where(eq(positions.marketId, id));
    await oldPass(id);
    await t.db.update(positions).set({ qty: 1 }).where(eq(positions.marketId, id));
    const result = await reconcile(id);
    expect(result.result.facts.watch).toMatchObject({ baseline: [] });
    expect(await watchAlerts()).toMatchObject([{ params: { cause: 'asset_mismatch' } }]);
  });

  it('suppresses only an uninterrupted exact deployment variance, independent of later balanced transfers', async () => {
    const { id: marketId } = await createMarket(t.db);
    const userId = await person();
    await createPosition(t.db, { marketId, userId, outcome: 'YES', qty: 1 });
    const baseline = migration.find((s) => s.includes('INSERT INTO maker_watch_baseline'))!;
    await t.asOwner(baseline);
    const signal: ReconciliationFinding = {
      code: 'pair_supply',
      expected: '9007199254740994',
      actual: '9007199254740993',
    };
    const changed = { ...signal, actual: '9007199254740995' };
    const sibling: ReconciliationFinding = {
      code: 'contract_lock',
      expected: '2',
      actual: '1',
      detail: userId + ':NO',
    };
    const opaque: ReconciliationFinding = {
      code: 'settlement_books',
      expected: 'reconciled',
      actual: 'message',
    };
    const candidates = [signal, changed, sibling, opaque];
    expect(makerWatchDelta(signal)).toBe('-1');
    expect(await filterMakerWatchFindings(t.db, marketId, candidates)).toEqual([changed, sibling]);
    await t.db.update(positions).set({ qty: 0 }).where(eq(positions.marketId, marketId));
    const audit = await t.db.transaction((tx) =>
      runMarketReconciliation(tx, marketId, { source: 'scheduled' }),
    );
    expect(audit.result.passed).toBe(true);
    expect(await filterMakerWatchFindings(t.db, marketId, candidates)).toEqual([
      signal,
      changed,
      sibling,
    ]);
  });
});
