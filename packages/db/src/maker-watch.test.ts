import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  BOT_ORDER_RENEW_SECONDS_SETTING,
  BOT_ORDER_TTL_SECONDS_SETTING,
  RECONCILIATION_AUTO_PAUSE_SETTING,
  type ReconciliationFinding,
} from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ledgerKeys, lockCoin, recordLedgerEntry } from './ledger.js';
import {
  filterMakerWatchFindings,
  makerWatchDelta,
  makerWatchDueSql,
  readMakerWatch,
} from './maker-watch.js';
import { runMarketMakerCycle } from './market-maker-cycle.js';
import { renewMarketMakerOrders } from './market-maker-renewal.js';
import { settleMarketPositions } from './market-settlement.js';
import {
  runMarketReconciliation,
  selectDueMarketReconciliationIds,
} from './reconciliation-audit.js';
import { makerWatchBaseline, makerWatchEvidence, orders, positions } from './schema/index.js';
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
import { damageActualCoinForTest, fundMarketMakerFunds, mintTestPairs } from './test/ledger.js';
import { createOrder, openOrderIntake, passMarketClose } from './test/orders.js';
import { waitForLockWaiter } from './test/wait.js';
import { clockTimestamp, lockMarket } from './tx-helpers.js';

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
  const pay = async (marketId: string, userId: string, key: string) =>
    t.db.transaction(async (tx) => {
      await lockMarket(tx, marketId);
      return recordLedgerEntry(tx, {
        type: 'SETTLEMENT_PAYOUT',
        amountCoin: 50n,
        from: { kind: 'market_collateral', marketId },
        to: { kind: 'user', userId },
        refType: 'market',
        refId: marketId,
        idempotencyKey: key,
        at: new Date('2019-12-31T23:00:00.000Z'),
      });
    });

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
    await pay(id, holder, 'legacy-a');
    await pay(id, holder, 'legacy-b');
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
        'DROP FUNCTION maker_watch_fill(), maker_watch_payout(), maker_watch_strategy(), orders_stamp_maker_strategy() CASCADE',
      );
      await t.asOwner('DROP INDEX ledger_entries_market_payout_idx');
      await t.asOwner('ALTER TABLE orders DROP COLUMN maker_strategy');
      await t.asOwner('DROP TABLE maker_watch_baseline,maker_watch_evidence');
      for (const statement of migration) await t.asOwner(statement);
      expect((await t.asOwner('SELECT * FROM maker_watch_evidence')).rows).toEqual([]);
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

  it('allows both VOID credits per holder, independent of amount and holder count', async () => {
    const { id: marketId } = await createMarket(t.db, {
      status: 'settling',
      resolvedResult: 'VOID',
      judgementVersion: null,
    });
    const a = await person(),
      b = await person();
    await mintTestPairs(t.db, { marketId, yesHolderId: a, noHolderId: b, qty: 2 });
    await mintTestPairs(t.db, { marketId, yesHolderId: b, noHolderId: a, qty: 2 });
    expect(await t.db.transaction((tx) => settleMarketPositions(tx, marketId))).toMatchObject({
      positions: 4,
      paidCoin: 400n,
    });
    expect((await read(marketId)).duplicatePayout).toBeNull();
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
    expect(audit.result.facts.watch).toMatchObject({ assetMismatch: null });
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
