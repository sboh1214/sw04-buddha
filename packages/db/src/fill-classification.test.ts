import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { placeOrder } from './orders.js';
import type { FillClassificationAction } from '@buddha/shared';
import { applyFillClassification, FILL_CLASSIFICATION_KIND } from './fill-classification.js';
import { isFillExcludedSql } from './fill-classification-read.js';
import { settleMarketPositions } from './market-settlement.js';
import { transitionMarket } from './market-transitions.js';
import { hasMarketFill } from './market-dispute.js';
import { lockAdminRoles, lockMarket } from './tx-helpers.js';
import {
  approvalRequests,
  balances,
  fillClassifications,
  fills,
  ledgerEntries,
  markets,
  orders,
  positions,
  profiles,
} from './schema/index.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import {
  createApprovalRequest,
  createMarket,
  createMarketPause,
  createUser,
} from './test/factories.js';
import { approveFillClassification, classifyFill } from './test/observation.js';
import { checkMarketStats, openOrderIntake, placeTestOrder } from './test/orders.js';
import { mintTestPairs, withLedgerGuardsOff } from './test/ledger.js';

describe.skipIf(!hasTestDb())('immutable individual fill classifications (#132)', () => {
  let t: TestDb;
  let admin: string, a: string, b: string, marketId: string, fillId: number;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
    admin = (await createUser(t.db, { role: 'admin' })).user.id;
    a = (await createUser(t.db, { balanceCoin: 10_000n })).user.id;
    b = (await createUser(t.db, { balanceCoin: 10_000n })).user.id;
    await openOrderIntake(t.db, { adminId: admin });
    marketId = (await createMarket(t.db, { createdBy: admin })).id;
    fillId = await pair();
  });
  async function pair(other = b) {
    const first = await placeTestOrder(t.db, {
      ownerId: other,
      marketId,
      outcome: 'NO',
      side: 'buy',
      limitPriceCoin: 40,
      qty: 1,
      timeInForce: 'gtc',
    });
    expect(first.kind).toBe('placed');
    const second = await placeTestOrder(t.db, {
      ownerId: a,
      marketId,
      outcome: 'YES',
      side: 'buy',
      limitPriceCoin: 60,
      qty: 1,
      timeInForce: 'gtc',
    });
    if (second.kind !== 'placed' || second.fills.length !== 1)
      throw new Error('expected actual pair fill');
    return second.fills[0]!.id;
  }
  const input = (action: FillClassificationAction = 'mark', target = fillId) => ({
    fillId: target,
    marketId,
    action,
    adminId: admin,
  });
  const classify = (action?: FillClassificationAction, target?: number) =>
    classifyFill(t.db, input(action, target));
  const approvals = () =>
    t.db.select().from(approvalRequests).where(eq(approvalRequests.kind, FILL_CLASSIFICATION_KIND));
  const market = async () =>
    (await t.db.select().from(markets).where(eq(markets.id, marketId)))[0]!;
  const economics = async () => ({
    fills: await t.db.select().from(fills).orderBy(fills.id),
    orders: await t.db.select().from(orders).orderBy(orders.id),
    positions: await t.db
      .select()
      .from(positions)
      .orderBy(positions.userId, positions.marketId, positions.outcome),
    ledger: await t.db.select().from(ledgerEntries).orderBy(ledgerEntries.id),
    balances: await t.db.select().from(balances).orderBy(balances.accountId),
  });
  it('marks and clears without changing raw economic history, prices or eligibility', async () => {
    const before = await economics(),
      m = await market();
    const marked = await classify();
    expect(marked.stats).toMatchObject({
      marketId,
      traderCount: 0,
      statsRevision: String(m.statsRevision + 1n),
    });
    expect(await economics()).toEqual(before);
    expect(await market()).toMatchObject({
      lastPrice: m.lastPrice,
      lastFillAt: m.lastFillAt,
      volumeCoin: m.volumeCoin,
      tradeCount: m.tradeCount,
      traderCount: 0,
    });
    expect(await hasMarketFill(t.db, a, marketId)).toBe(true);
    expect(await checkMarketStats(t.db)).toEqual([]);
    await classify('clear');
    expect((await market()).traderCount).toBe(2);
    expect(await economics()).toEqual(before);
    expect(await t.db.select().from(fillClassifications)).toHaveLength(2);
  });
  it('counts a participant with another normal fill and restores a previously excluded person on a new fill', async () => {
    const c = (await createUser(t.db, { balanceCoin: 10_000n })).user.id;
    const second = await pair(c);
    await classify('mark', fillId);
    expect((await market()).traderCount).toBe(2); // a and c remain, b has no normal fill.
    await classify('mark', second);
    expect((await market()).traderCount).toBe(0);
    await pair();
    expect((await market()).traderCount).toBe(2);
    await classify('clear', fillId);
    expect((await market()).traderCount).toBe(2);
    expect(await checkMarketStats(t.db)).toEqual([]);
  });
  it('keeps a committed decision cutoff stable through a later clear', async () => {
    const marked = await classify();
    await classify('clear');
    const [row] = await t.db
      .select({
        old: isFillExcludedSql(sql`${fillId}`, sql`${marked.execution.revision}`),
        current: isFillExcludedSql(sql`${fillId}`),
      })
      .from(fills)
      .limit(1);
    expect(row).toEqual({ old: true, current: false });
  });
  it('lets one of two decisions on the same reading through and refuses the other as stale', async () => {
    const same = { ...input(), baseRevision: '0' };
    const results = await Promise.allSettled([classifyFill(t.db, same), classifyFill(t.db, same)]);
    const refused = results.filter((r) => r.status === 'rejected');
    expect(refused).toHaveLength(1);
    expect(refused[0]!.reason).toMatchObject({ code: 'stale' });
    expect(await t.db.select().from(fillClassifications)).toHaveLength(1);
    expect(await approvals()).toHaveLength(1);
    expect(await checkMarketStats(t.db)).toEqual([]);
  });
  it('writes the request, its approval and the record as the one admin who classified', async () => {
    const { execution } = await classify();
    expect(execution.performedBy).toBe(admin);
    expect(await approvals()).toEqual([
      expect.objectContaining({
        id: execution.approvalId,
        status: 'approved',
        requestedBy: admin,
        decidedBy: admin,
      }),
    ]);
  });
  it('refuses an account without the admin role and leaves no request', async () => {
    await t.db.transaction(async (tx) => {
      await lockAdminRoles(tx, 'exclusive');
      await tx.update(profiles).set({ role: 'user' }).where(eq(profiles.userId, admin));
    });
    await expect(classify()).rejects.toThrow();
    expect(await approvals()).toEqual([]);
    expect(await t.db.select().from(fillClassifications)).toEqual([]);
  });
  it('refuses approval-only commits, immutable record changes and wrong fill bindings', async () => {
    await expect(
      t.db.transaction((tx) => approveFillClassification(tx, input())),
    ).rejects.toHaveProperty(
      'cause.message',
      'approved classification requires immutable decision',
    );
    const completed = await classify();
    await expect(
      t.db
        .update(fillClassifications)
        .set({ action: 'clear' })
        .where(eq(fillClassifications.revision, completed.execution.revision)),
    ).rejects.toThrow();
    await expect(
      t.db
        .delete(fillClassifications)
        .where(eq(fillClassifications.revision, completed.execution.revision)),
    ).rejects.toThrow();
  });
  it('rolls back approval, record and participant projection after later failure', async () => {
    const before = await market(),
      books = await economics();
    await expect(
      t.db.transaction(async (tx) => {
        await applyFillClassification(tx, (await approveFillClassification(tx, input())).id);
        throw new Error('later failure');
      }),
    ).rejects.toThrow('later failure');
    expect(await market()).toEqual(before);
    expect(await economics()).toEqual(books);
    expect(await t.db.select().from(fillClassifications)).toEqual([]);
  });
  it('rechecks a classified market after a forced constraint flush and later corrupt projection', async () => {
    const before = await market(),
      books = await economics();
    await expect(
      t.db.transaction(async (tx) => {
        await applyFillClassification(tx, (await approveFillClassification(tx, input())).id);
        await tx.execute(sql`SET CONSTRAINTS ALL IMMEDIATE`);
        await tx
          .update(markets)
          .set({ traderCount: 7, statsRevision: before.statsRevision })
          .where(eq(markets.id, marketId));
      }),
    ).rejects.toHaveProperty('cause.message', 'classification requires participant projection');
    expect(await market()).toEqual(before);
    expect(await economics()).toEqual(books);
    expect(await t.db.select().from(fillClassifications)).toEqual([]);
    expect(await approvals()).toEqual([]);
  });
  it('allows a normal fill after a classification constraint flush and preserves its newer participant revision', async () => {
    await placeTestOrder(t.db, {
      marketId,
      ownerId: b,
      outcome: 'NO',
      side: 'buy',
      limitPriceCoin: 40,
      qty: 1,
      timeInForce: 'gtc',
    });
    await t.db.transaction(async (tx) => {
      await applyFillClassification(tx, (await approveFillClassification(tx, input())).id);
      await tx.execute(
        sql`SET CONSTRAINTS fill_classifications_complete,fill_classification_market_stats_complete IMMEDIATE`,
      );
      const placed = await placeOrder(tx, {
        marketId,
        ownerId: a,
        requestId: randomUUID(),
        outcome: 'YES',
        side: 'buy',
        limitPriceCoin: 60,
        qty: 1,
        budgetCoin: null,
        timeInForce: 'gtc',
      });
      expect(placed.kind).toBe('placed');
      if (placed.kind !== 'placed') throw Error('expected actual fill');
      expect(placed.fills).toHaveLength(1);
    });
    expect(await market()).toMatchObject({ tradeCount: 2, traderCount: 2, statsRevision: 3n });
    expect(await checkMarketStats(t.db)).toEqual([]);
  });
  it('does not require or repair economic assets when classifying a damaged book', async () => {
    await withLedgerGuardsOff((client) =>
      client.query(
        'DELETE FROM balances WHERE account_id=(SELECT id FROM ledger_accounts WHERE kind=$1 AND owner_id=$2)',
        ['user', a],
      ),
    );
    const before = await economics();
    await classify();
    expect((await market()).traderCount).toBe(0);
    expect(await economics()).toEqual(before);
  });
  it('does not accept temp-table approval or participant projections in place of the public records', async () => {
    const pending = await createApprovalRequest(t.db, {
      kind: FILL_CLASSIFICATION_KIND,
      targetType: 'fill',
      targetId: String(fillId),
      payload: { fillId: String(fillId), marketId, action: 'mark', baseRevision: '0' },
      requestedBy: admin,
    });
    const before = await economics();
    const [market] = await t.db.select().from(markets).where(eq(markets.id, marketId));
    await expect(
      t.db.transaction(async (tx) => {
        await tx.execute(
          sql`CREATE TEMP TABLE approval_requests (LIKE public.approval_requests INCLUDING DEFAULTS) ON COMMIT DROP`,
        );
        await tx.execute(
          sql`INSERT INTO pg_temp.approval_requests SELECT * FROM public.approval_requests WHERE id=${pending.id}::uuid`,
        );
        await tx.execute(
          sql`UPDATE pg_temp.approval_requests SET status='approved',decided_by=${admin},decision_reason='forged',decided_at=clock_timestamp() WHERE id=${pending.id}::uuid`,
        );
        await tx.execute(
          sql`CREATE TEMP TABLE markets (LIKE public.markets INCLUDING DEFAULTS) ON COMMIT DROP`,
        );
        await tx.execute(
          sql`INSERT INTO pg_temp.markets SELECT * FROM public.markets WHERE id=${marketId}::uuid`,
        );
        await tx.execute(sql`INSERT INTO public.fill_classifications
        (revision,approval_id,fill_id,market_id,action,base_revision,before_stats_revision,after_stats_revision,performed_by,performed_at,applied_txid)
        VALUES(1,${pending.id}::uuid,${fillId},${marketId}::uuid,'mark',0,${market!.statsRevision},${market!.statsRevision + 1n},${admin},clock_timestamp(),pg_current_xact_id()::text)`);
        await tx.execute(
          sql`UPDATE pg_temp.markets SET trader_count=0,stats_revision=stats_revision+1 WHERE id=${marketId}::uuid`,
        );
      }),
    ).rejects.toHaveProperty('cause.message', 'classification approved request binding');
    expect(await economics()).toEqual(before);
    expect(await t.db.select().from(fillClassifications)).toEqual([]);
    expect(
      (await t.db.select().from(approvalRequests).where(eq(approvalRequests.id, pending.id)))[0]
        ?.status,
    ).toBe('pending');
  });
  it('keeps ledger holds, pause history and market status intact while excluding only statistics', async () => {
    await createMarketPause(t.db, { marketId, by: admin, reason: 'ledger_failure' });
    const before = await market(),
      books = await economics();
    await classify();
    expect(await market()).toMatchObject({
      status: before.status,
      statusEventId: before.statusEventId,
      tradeCount: before.tradeCount,
      volumeCoin: before.volumeCoin,
      traderCount: 0,
    });
    expect(await economics()).toEqual(books);
  });
  it('classifies a settled historical fill without changing payout or position settlement records', async () => {
    const settling = await createMarket(t.db, {
      createdBy: admin,
      status: 'settling',
      resolvedResult: 'YES',
    });
    marketId = settling.id;
    await mintTestPairs(t.db, {
      marketId,
      yesHolderId: a,
      noHolderId: b,
      qty: 1,
      yesPriceCoin: 60,
    });
    fillId = (await t.db.select().from(fills).where(eq(fills.marketId, marketId)))[0]!.id;
    await t.db.transaction(async (tx) => {
      await lockMarket(tx, marketId);
      const paid = await settleMarketPositions(tx, marketId);
      await transitionMarket(tx, {
        marketId,
        from: 'settling',
        to: 'settled',
        type: 'finalized',
        actorId: null,
        payload: {
          result: 'YES',
          settledAccounts: paid.settledAccounts,
          paidAccounts: paid.paidAccounts,
          paidCoin: paid.paidCoin.toString(),
          positions: paid.positions,
        },
        at: paid.at,
        set: { settledAt: paid.at },
      });
    });
    const before = await market(),
      books = await economics();
    const records = (
      await t.db.execute(sql`SELECT * FROM position_settlements ORDER BY market_id,user_id,outcome`)
    ).rows;
    await classify();
    expect(await market()).toMatchObject({
      status: 'settled',
      settledAt: before.settledAt,
      statusEventId: before.statusEventId,
      traderCount: 0,
    });
    expect(await economics()).toEqual(books);
    expect(
      (
        await t.db.execute(
          sql`SELECT * FROM position_settlements ORDER BY market_id,user_id,outcome`,
        )
      ).rows,
    ).toEqual(records);
  });
});
