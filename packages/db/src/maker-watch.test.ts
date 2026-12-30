import { randomUUID } from 'node:crypto';
import {
  BOT_ORDER_RENEW_SECONDS_SETTING,
  BOT_ORDER_TTL_SECONDS_SETTING,
  RECONCILIATION_AUTO_PAUSE_SETTING,
  type ReconciliationFinding,
} from '@buddha/shared';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ledgerKeys, recordLedgerEntry } from './ledger.js';
import {
  makerWatchDelta,
  makerWatchDueSql,
  readMakerWatch,
  watchAssets,
  watchSignature,
} from './maker-watch.js';
import { runMarketMakerCycle } from './market-maker-cycle.js';
import { renewMarketMakerOrders } from './market-maker-renewal.js';
import { settleMarketPositions } from './market-settlement.js';
import { transitionMarket } from './market-transitions.js';
import {
  reconcileTradingBatch,
  runMarketReconciliation,
  selectDueMarketReconciliationIds,
} from './reconciliation-audit.js';
import {
  adminAlertDeliveries,
  adminAlerts,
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
  moveMarketToConfirmed,
  setReleaseSetting,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { fundTestTreasury, mintTestPairs, recordUnboundCorrectionForTest } from './test/ledger.js';
import { createOrder, openOrderIntake, passMarketClose } from './test/orders.js';
import { waitForLockWaiter } from './test/wait.js';
import { clockTimestamp, lockMarket } from './tx-helpers.js';

const clear = { postCloseFill: null, duplicateStrategy: null, duplicatePayout: null };

describe.skipIf(!hasTestDb())('maker watch (#423)', () => {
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
  const watchAlerts = () =>
    t.db.select().from(adminAlerts).where(eq(adminAlerts.type, 'reconciliation_watch'));

  it.each(['enabled', 'disabled', 'batch'])(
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
      await recordUnboundCorrectionForTest({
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
      if (mode === 'enabled') await enable();
      const { entry } = await pay(id, await person(), 'offset-surplus');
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
        mode === 'batch' ? undefined : ['settlement'],
      );
      const blocks = mode === 'enabled';
      expect(checked.result.findings).toEqual(blocks ? [payout] : []);
      expect(checked.result.passed).toBe(!blocks);
      expect(checked.hold !== null).toBe(blocks);
      expect(checked.systemPause?.marketId).toBe(blocks ? id : undefined);
      expect(await watchAlerts()).toMatchObject([
        { params: { cause: 'asset_mismatch', automaticPause: blocks } },
      ]);
      if (mode === 'disabled') await enable();
      expect((await reconcile(id)).result.findings).toEqual([]);
      expect(await watchAlerts()).toHaveLength(1);
    },
  );

  it('rejects forged evidence and revision rows, member origins and rewritten bot identities', async () => {
    const { id } = await createMarket(t.db);
    const denied = { cause: { code: '42501' } };
    await expect(
      t.db.insert(makerWatchEvidence).values({ marketId: id, kind: 'postCloseFill', recordId: 1n }),
    ).rejects.toMatchObject(denied);
    await expect(
      t.db.insert(makerWatchPositionRevisions).values({ marketId: id, revision: 1n }),
    ).rejects.toMatchObject(denied);
    await expect(t.db.delete(makerWatchPositionRevisions)).rejects.toMatchObject(denied);
    await expect(
      t.db.update(makerWatchPositionRevisions).set({ revision: 9n }),
    ).rejects.toMatchObject(denied);
    await expect(t.db.delete(makerWatchEvidence)).rejects.toMatchObject(denied);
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
      liquiditySettings: {
        budgetCoin: 10_000n,
        maxLossCoin: 5000n,
        b: 100_000,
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
            ledgerKeys.settlement(marketId, 1, a, outcome),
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
            judgementVersion: 1,
            ruleVersion: ruleVersion!,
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
    await moveMarketToConfirmed(t.db, marketId, { result: 'VOID' });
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
          ledgerKeys.settlement(marketId, 1, a, outcome),
          BigInt(p!.qty) * 50n,
        );
        if (earlyFlush) await tx.execute(sql`SET CONSTRAINTS maker_watch_payout IMMEDIATE`);
        const settlementPnlCoin = entry.amountCoin - p!.costBasisCoin;
        await tx.insert(positionSettlements).values({
          marketId,
          userId: a,
          outcome,
          judgementVersion: 1,
          ruleVersion: ruleVersion!,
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
      expect(await readSettlementWatch(t.db, marketId)).toEqual([]);
      const first = await reconcile(marketId);
      expect(first.result.findings).toContainEqual({
        code: 'retired_position',
        detail: a + ':YES',
        expected: '0',
        actual: '1',
      });
      expect(await watchAlerts()).toHaveLength(1);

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
        { params: { marketId, cause: 'asset_mismatch' } },
      ]);
    },
  );

  it('alerts once for a paid claim restored from an unsettled snapshot', async () => {
    const { marketId, a } = await partialVoidSettlement();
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
          ledgerKeys.settlement(marketId, 1, a, 'YES'),
          100n,
        );
        const no = await credit(
          tx,
          marketId,
          a,
          ledgerKeys.settlement(marketId, 1, a, 'NO'),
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

  it('compares settling claims to principal and outstanding collateral, and alerts on each change once', async () => {
    const { id, createdBy } = await createMarket(t.db);
    const holder = await person();
    await mintTestPairs(t.db, {
      marketId: id,
      yesHolderId: holder,
      noHolderId: await person(),
      qty: 2,
    });
    await moveMarketToConfirmed(t.db, id);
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
    await setReleaseSetting(t.db, {
      adminId: createdBy,
      key: RECONCILIATION_AUTO_PAUSE_SETTING.key,
      status: 'test',
      value: true,
    });
    const first = await reconcile(id);
    expect(first.result.findings.map((f) => f.code)).toEqual(['settlement_books']);
    expect(first.hold).not.toBeNull();
    expect(await watchAlerts()).toHaveLength(1);
    await setQty(4);
    const changed = await reconcile(id);
    expect(changed.result.findings.map((f) => f.code)).toEqual(['settlement_books']);
    expect(changed.systemPause).toBeNull();
    const alerts = await watchAlerts();
    expect(alerts).toHaveLength(2);
    for (const alert of alerts)
      expect(alert).toMatchObject({
        urgency: 'urgent',
        params: { marketId: id, cause: 'asset_mismatch' },
      });
    expect(
      await t.db
        .select()
        .from(adminAlertDeliveries)
        .where(eq(adminAlertDeliveries.alertId, alerts[0]!.id)),
    ).toContainEqual(expect.objectContaining({ status: 'pending', recipientId: createdBy }));
    await reconcile(id);
    expect(await watchAlerts()).toHaveLength(2);
    await setQty(2);
    expect((await reconcile(id)).result.passed).toBe(true);
    await setQty(3);
    await reconcile(id);
    expect(await watchAlerts()).toHaveLength(3);
  });

  it.each(['YES', 'NO', 'VOID'] as const)(
    'alerts no known pair discrepancy again when %s settlement starts',
    async (result) => {
      const { id, createdBy } = await createMarket(t.db);
      const holder = await person();
      await mintTestPairs(t.db, {
        marketId: id,
        yesHolderId: holder,
        noHolderId: await person(),
        qty: 1,
      });
      await moveMarketToConfirmed(t.db, id, { status: 'resolved', result });
      // The YES example leaves principal intact. The others also exercise the
      // independent principal and collateral checks with mismatched supply.
      const outcome = result === 'YES' ? 'NO' : 'YES';
      const setQty = (qty: number) =>
        t.db
          .update(positions)
          .set({ qty })
          .where(and(eq(positions.marketId, id), eq(positions.outcome, outcome)));
      await setQty(2);
      const observed = await reconcile(id);
      expect(await watchAlerts()).toHaveLength(1);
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
      expect(await watchAlerts()).toHaveLength(1);
      await setQty(3);
      await reconcile(id);
      expect(await watchAlerts()).toHaveLength(2);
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
    await moveMarketToConfirmed(t.db, id, { status: 'resolved' });
    expect((await reconcile(id)).result.findings.map((f) => f.code)).toEqual(['retired_position']);
    expect(await watchAlerts()).toHaveLength(1);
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
    expect(await watchAlerts()).toHaveLength(1);
  });

  it('alerts an unmatched credit once through a resolved audit and the settlement', async () => {
    const { id } = await createMarket(t.db);
    const holder = await person();
    await mintTestPairs(t.db, {
      marketId: id,
      yesHolderId: holder,
      noHolderId: await person(),
      qty: 3,
    });
    await moveMarketToConfirmed(t.db, id, { status: 'resolved' });
    const { entry } = await pay(id, holder, 'unbound');
    expect(await readSettlementWatch(t.db, id)).toEqual([
      { code: 'pair_ledger', detail: 'settlement:payout:' + entry.id, expected: '0', actual: '50' },
    ]);
    const before = await reconcile(id);
    expect(before.result.findings.map((f) => f.code)).toEqual(['pair_collateral']);
    expect(await watchAlerts()).toHaveLength(1);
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
    expect(await watchAlerts()).toHaveLength(1);
    await pay(id, await person(), 'new-unbound');
    await reconcile(id);
    expect(await watchAlerts()).toMatchObject([
      { params: { cause: 'asset_mismatch' } },
      { params: { cause: 'asset_mismatch' } },
    ]);
  });

  it('retains the hold without an asset alert on a missing judgement and otherwise balanced claims', async () => {
    const { id } = await createMarket(t.db);
    await mintTestPairs(t.db, {
      marketId: id,
      yesHolderId: await person(),
      noHolderId: await person(),
      qty: 2,
    });
    await moveMarketToConfirmed(t.db, id);
    await t.db.update(markets).set({ judgementVersion: 2 }).where(eq(markets.id, id));
    expect(await readSettlementWatch(t.db, id)).toEqual([]);
    const run = await reconcile(id);
    expect(run.hold).not.toBeNull();
    expect(run.result.findings.map((f) => f.code)).toEqual(['settlement_books']);
    expect(await watchAlerts()).toEqual([]);
  });

  it('tells retired positions apart by both holder and outcome', async () => {
    const { id } = await createMarket(t.db, { status: 'settled', resolvedResult: 'YES' });
    const userId = await person();
    for (const outcome of ['YES', 'NO'] as const)
      await createPosition(t.db, { marketId: id, userId, outcome, qty: 1, settled: true });
    const run = await reconcile(id);
    expect(
      run.result.findings
        .filter((f) => f.code === 'retired_position')
        .map((f) => f.detail)
        .sort(),
    ).toEqual([userId + ':NO', userId + ':YES']);
    expect(await watchAlerts()).toHaveLength(1);
    const setQty = (outcome: 'YES' | 'NO') =>
      t.db
        .update(positions)
        .set({ qty: 2 })
        .where(and(eq(positions.marketId, id), eq(positions.outcome, outcome)));
    await setQty('NO');
    await reconcile(id);
    expect(await watchAlerts()).toHaveLength(2);
    // The same quantity on the other outcome is a new mismatch.
    await setQty('YES');
    await reconcile(id);
    await reconcile(id);
    expect(await watchAlerts()).toHaveLength(3);
  });

  it.each(['YES', 'VOID'] as const)(
    'detects repeated %s payment to one holder on different keys, including a backdated credit',
    async (resolvedResult) => {
      const { id: marketId } = await createMarket(t.db, {
        status: 'settling',
        resolvedResult,
      });
      const a = await person(),
        b = await person();
      await mintTestPairs(t.db, { marketId, yesHolderId: a, noHolderId: b, qty: 5 });
      const first = ledgerKeys.settlement(marketId, 1, a, 'YES');
      await pay(marketId, a, first);
      await pay(marketId, b, ledgerKeys.settlement(marketId, 1, b, 'NO'));
      const prior = await read(marketId);
      expect(prior.duplicatePayout).toBeNull();
      await pay(marketId, a, ledgerKeys.settlement(marketId, 2, a, 'YES'));
      const latest = await read(marketId);
      expect(latest.duplicatePayout).toMatch(/^\d+:1$/);
      expect(await due(marketId, prior)).toBe(true);
      expect(await due(marketId, latest)).toBe(false);
    },
  );

  it('keeps the sign and the full precision of a variance', () => {
    const variance = (expected: string, actual: string) =>
      makerWatchDelta({ code: 'pair_supply', expected, actual });
    expect(variance('9007199254740994', '9007199254740993')).toBe('-1');
    expect(variance('9007199254740994', '9007199254740995')).toBe('1');
    expect(variance('reconciled', 'message')).toBe('message');
  });
});

describe('watched discrepancies', () => {
  // Neither a settlement nor a retired holding needs a read: a query here fails the test.
  const reader = {
    execute: () => {
      throw new Error('unexpected read');
    },
  } as unknown as Parameters<typeof watchAssets>[0];
  const watched = (findings: ReconciliationFinding[]) =>
    watchAssets(reader, '00000000-0000-4000-8000-000000000001', findings);
  const gap = (
    code: ReconciliationFinding['code'],
    detail: string | undefined,
    expected: string,
    actual: string,
  ): ReconciliationFinding => ({ code, expected, actual, ...(detail ? { detail } : {}) });

  it('replaces the settlement summary with the settlement’s own findings', async () => {
    const own = [
      gap('pair_supply', 'settlement:supply', '2', '3'),
      gap('pair_ledger', 'settlement:payout:7', '0', '50'),
    ];
    expect(
      await watched([gap('settlement_books', undefined, 'reconciled', 'unbalanced'), ...own]),
    ).toEqual(own);
    expect(await watched([gap('settlement_books', undefined, 'reconciled', 'unbalanced')])).toEqual(
      [],
    );
  });

  it.each([
    ['pair_supply', 'settlement:supply'],
    ['pair_ledger', 'settlement:principal'],
    ['pair_collateral', 'settlement:remaining'],
  ] as const)(
    'keeps the identity of a %s gap when the settlement repeats it as %s',
    (code, detail) => {
      const before = watchSignature(gap(code, undefined, '200', '150'));
      // The totals shrink as claims are paid; the signed difference is what stays.
      expect(watchSignature(gap(code, detail, '100', '50'))).toBe(before);
      expect(watchSignature(gap(code, detail, '100', '49'))).not.toBe(before);
      expect(watchSignature(gap(code, detail, '50', '100'))).not.toBe(before);
    },
  );

  it('tells the settlement’s other findings and each unmatched payout apart', () => {
    const signatures = [
      gap('pair_ledger', undefined, '0', '50'),
      gap('pair_ledger', 'settlement:claims', '0', '50'),
      gap('pair_ledger', 'settlement:payout:7', '0', '50'),
      gap('pair_ledger', 'settlement:payout:8', '0', '50'),
      gap('pair_collateral', undefined, '0', '50'),
      gap('pair_collateral', 'settlement:ledger', '0', '50'),
    ].map(watchSignature);
    expect(new Set(signatures).size).toBe(signatures.length);
  });

  it('watches a retired holding by its holder, outcome and quantity', async () => {
    const holdings = [
      gap('retired_position', 'a:YES', '0', '1'),
      gap('retired_position', 'a:NO', '0', '1'),
      gap('retired_position', 'b:YES', '0', '1'),
      gap('retired_position', 'a:YES', '0', '2'),
    ];
    expect(await watched(holdings)).toEqual(holdings);
    expect(new Set(holdings.map(watchSignature)).size).toBe(holdings.length);
  });
});
