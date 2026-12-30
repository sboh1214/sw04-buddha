import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyTradeFill, lockForOrder, lockOrderHolders } from './contracts.js';
import { findLedgerAccount } from './ledger.js';
import { lossBudgetRoom } from './market-maker-loss-budget.js';
import { recallMarketMakerFunds } from './market-maker-recall.js';
import { marketMakerLossAssessment, otherReservedLoss } from './market-maker-reservation-total.js';
import { settleMarketPositions } from './market-settlement.js';
import { transitionMarket } from './market-transitions.js';
import {
  marketMakerReservations,
  markets,
  marketSettlementSteps,
  positionSettlements,
} from './schema/index.js';
import { createMarket, createUser } from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import {
  damageActualCoinForTest,
  fundTestTreasury,
  fundMarketMakerFunds,
  mintTestPairs,
  recordUnboundCorrectionForTest,
  withLedgerGuardsOff,
} from './test/ledger.js';
import { createFillRecord, createOrder } from './test/orders.js';
import { clockTimestamp, lockMarket } from './tx-helpers.js';

describe.skipIf(!hasTestDb())('cumulative maker losses (#415)', () => {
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

  // Null when a market's book is inconsistent: its amounts are only lower bounds.
  const total = async (except?: string) => {
    const { complete, ...losses } = await t.db.transaction((tx) =>
      marketMakerLossAssessment(tx, except ? { marketId: except, before: 0n } : undefined),
    );
    return complete ? losses : null;
  };
  const recall = (marketId: string) =>
    t.db.transaction((tx) => recallMarketMakerFunds(tx, { marketId }));

  // Funds with no cached reservation. Buys two YES for 120 in total.
  async function holding(result: 'YES' | 'NO' | 'VOID' | 'closed' | 'open', funds = 1_000n) {
    const market = await createMarket(
      t.db,
      result === 'closed' || result === 'open'
        ? { status: result }
        : { status: 'settling', resolvedResult: result },
    );
    const ownerId = await fundMarketMakerFunds(t.db, market.id, funds);
    const person = (await createUser(t.db, { balanceCoin: 1_000n })).user.id;
    await mintTestPairs(t.db, {
      marketId: market.id,
      yesHolderId: ownerId,
      noHolderId: person,
      qty: 2,
      yesPriceCoin: 60,
    });
    return { marketId: market.id, ownerId, person };
  }

  async function pay(marketId: string) {
    await t.db.transaction(async (tx) => {
      await settleMarketPositions(tx, marketId);
      await tx
        .update(marketSettlementSteps)
        .set({ status: 'done', attempts: 1, completedAt: await clockTimestamp(tx) })
        .where(
          and(eq(marketSettlementSteps.marketId, marketId), eq(marketSettlementSteps.step, 'coin')),
        );
    });
  }
  async function finalize(marketId: string) {
    await t.db.transaction(async (tx) => {
      const at = await clockTimestamp(tx);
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
  }

  it('refuses a done marker when the corresponding holdings have not been paid', async () => {
    const { marketId } = await holding('YES');
    await t.db
      .update(marketSettlementSteps)
      .set({
        status: 'done',
        attempts: 1,
        completedAt: new Date(),
      })
      .where(
        and(eq(marketSettlementSteps.marketId, marketId), eq(marketSettlementSteps.step, 'coin')),
      );
    expect(await total()).toBeNull();
  });

  it.each(['settled', 'cancelled'] as const)(
    'rejects a %s maker balance that differs from either its ledger or its immutable last entry',
    async (status) => {
      let marketId: string;
      if (status === 'settled') {
        ({ marketId } = await holding('NO'));
        await pay(marketId);
        await finalize(marketId);
      } else {
        marketId = (await createMarket(t.db, { status })).id;
        await fundMarketMakerFunds(t.db, marketId, 1_000n);
      }
      const account = await findLedgerAccount(t.db, { kind: 'market_maker_funds', marketId });
      const accountId = account!.id;
      const realized = status === 'settled' ? 120n : 0n;
      expect(await total()).toEqual({ realized, reserved: 0n });
      await damageActualCoinForTest(accountId, 1n);
      expect(await total()).toBeNull();
      // Both mutable values agree, but the immutable ledger still disagrees.
      await withLedgerGuardsOff((client) =>
        client.query('UPDATE balances SET ledger_coin=available_coin WHERE account_id=$1', [
          accountId,
        ]),
      );
      expect(await total()).toBeNull();
    },
  );

  it.each([false, true])(
    'checks an open maker against the immutable ledger even when replacing its quotes (cached=%s)',
    async (cached) => {
      const { marketId } = await holding('open');
      await holding('closed');
      expect(await total()).toEqual({ realized: 0n, reserved: 240n });
      expect(await total(marketId)).toEqual({ realized: 0n, reserved: 120n });
      const projection = { marketId, before: 250n };
      expect(await t.db.transaction((tx) => marketMakerLossAssessment(tx, projection))).toEqual({
        complete: true,
        realized: 0n,
        reserved: 370n,
      });
      const account = await findLedgerAccount(t.db, { kind: 'market_maker_funds', marketId });
      // Invent enough Coin to hide the entire live loss without creating a
      // mutable balance gap. Only the last immutable event contradicts it.
      await withLedgerGuardsOff((client) =>
        client.query(
          'UPDATE balances SET available_coin=available_coin+120, ledger_coin=ledger_coin+120 WHERE account_id=$1',
          [account!.id],
        ),
      );
      if (cached) {
        // Balance changes invalidate the old cache. A later computation from
        // these same damaged assets can store an apparently safe zero again.
        await t.db.insert(marketMakerReservations).values({ marketId, reservedWorstLossCoin: 0n });
      }
      expect(await total()).toBeNull();
      expect(await t.db.transaction((tx) => marketMakerLossAssessment(tx))).toEqual({
        complete: false,
        realized: 0n,
        reserved: 120n,
      });
      expect(await t.db.transaction((tx) => lossBudgetRoom(tx, 300n))).toBeNull();
      expect(await total(marketId)).toBeNull();
      // Neither permit growth nor include an unverified pre-cycle amount
      // in the lower bound used to justify a permanent stop.
      expect(await t.db.transaction((tx) => marketMakerLossAssessment(tx, projection))).toEqual({
        complete: false,
        realized: 0n,
        reserved: 120n,
      });
      expect(await t.db.transaction((tx) => lossBudgetRoom(tx, 300n, projection))).toBeNull();
    },
  );

  it('does not accept matching collateral copies that disagree with the last transfer', async () => {
    const { marketId } = await holding('NO');
    await pay(marketId);
    expect(await total()).toEqual({ realized: 120n, reserved: 0n });
    const collateral = { kind: 'market_collateral', marketId } as const;
    const account = await findLedgerAccount(t.db, collateral);
    await fundTestTreasury(t.db, 1n);
    await recordUnboundCorrectionForTest({
      from: { kind: 'treasury' },
      to: collateral,
      amountCoin: 1n,
      refType: 'audit_failure',
      refId: randomUUID(),
      idempotencyKey: randomUUID(),
    });
    await withLedgerGuardsOff((client) =>
      client.query('UPDATE balances SET available_coin=0, ledger_coin=0 WHERE account_id=$1', [
        account!.id,
      ]),
    );
    expect(await total()).toBeNull();
  });

  it('reads recalled losses alongside live exposure without revisiting settlement claims', async () => {
    const { marketId } = await holding('VOID');
    // A prior capital return reduces the final recall, not the trading loss.
    await recordUnboundCorrectionForTest({
      from: { kind: 'market_maker_funds', marketId },
      to: { kind: 'treasury' },
      amountCoin: 100n,
      refType: 'audit_failure',
      refId: randomUUID(),
      idempotencyKey: randomUUID(),
    });
    await pay(marketId);
    await finalize(marketId);
    expect(await recall(marketId)).toMatchObject({ recall: { amountCoin: 880n } });
    await holding('closed');
    // A full settlement recheck would block on the claims table held by this
    // other connection. Reading the permanent recall should not touch it.
    await t.asOwner('BEGIN');
    try {
      await t.asOwner('LOCK TABLE position_settlements IN ACCESS EXCLUSIVE MODE');
      const assessment = await t.db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL lock_timeout = '500ms'`);
        return marketMakerLossAssessment(tx);
      });
      expect(assessment).toEqual({ complete: true, realized: 20n, reserved: 120n });
    } finally {
      await t.asOwner('ROLLBACK');
    }
    // A completed recall certifies zero remaining capital. A later injection
    // invalidates that evidence even if both balance columns match the ledger.
    await fundMarketMakerFunds(t.db, marketId, 10n);
    expect(await total()).toBeNull();
    expect(await t.db.transaction((tx) => marketMakerLossAssessment(tx))).toEqual({
      complete: false,
      realized: 0n,
      reserved: 120n,
    });
  });

  it('moves VOID from reserved to realized at Coin payment, retaining other unpaid holdings and ignoring gains', async () => {
    expect(await total()).toEqual({ realized: 0n, reserved: 0n });
    const closed = await holding('closed');
    const refund = await holding('VOID');
    expect(await total()).toEqual({ realized: 0n, reserved: 240n });
    await pay(refund.marketId);
    expect(await total()).toEqual({ realized: 20n, reserved: 120n });
    await finalize(refund.marketId);
    const gain = await holding('YES');
    await pay(gain.marketId);
    await finalize(gain.marketId);
    expect(await total()).toEqual({ realized: 20n, reserved: 120n });
    expect(await recall(gain.marketId)).toMatchObject({ recall: { amountCoin: 1_080n } });
    expect(await recall(refund.marketId)).toMatchObject({ recall: { amountCoin: 980n } });
    expect(await total()).toEqual({ realized: 20n, reserved: 120n });
    expect(await total(closed.marketId)).toEqual({ realized: 20n, reserved: 0n });
    expect(
      await t.db.transaction((tx) => otherReservedLoss(tx, closed.marketId, closed.ownerId)),
    ).toBe(0n);
  });

  it('retains the whole loss after a zero recall and does not charge for an unused allocation', async () => {
    const loss = await holding('NO', 120n);
    await pay(loss.marketId);
    await finalize(loss.marketId);
    expect(await total()).toEqual({ realized: 120n, reserved: 0n });
    expect(await recall(loss.marketId)).toMatchObject({
      recall: { amountCoin: 0n, ledgerEntryId: null },
    });
    const cancelled = await createMarket(t.db, { status: 'cancelled' });
    await fundMarketMakerFunds(t.db, cancelled.id, 500n);
    expect(await total()).toEqual({ realized: 120n, reserved: 0n });
    expect(await recall(cancelled.id)).toMatchObject({ recall: { amountCoin: 500n } });
    expect(await total()).toEqual({ realized: 120n, reserved: 0n });
  });

  it('counts a sale at a loss even when the bot has no remaining settlement claim', async () => {
    const { marketId, ownerId, person } = await holding('YES');
    const { fill } = await createFillRecord(t.db, {
      marketId,
      incomingOwnerId: person,
      restingOwnerId: ownerId,
      kind: 'trade',
      priceCoin: 45,
      qty: 2,
    });
    // Like mintTestPairs, replay the historical fill while OPEN inside the fixture transaction.
    await t.db.transaction(async (tx) => {
      await lockMarket(tx, marketId);
      await tx.update(markets).set({ status: 'open' }).where(eq(markets.id, marketId));
      await lockOrderHolders(tx, marketId, [ownerId, person]);
      await lockForOrder(tx, {
        marketId,
        ownerId,
        lock: { kind: 'contracts', outcome: 'YES', qty: 2 },
      });
      await lockForOrder(tx, {
        marketId,
        ownerId: person,
        lock: { kind: 'coin', amountCoin: 90n },
      });
      await applyTradeFill(tx, {
        marketId,
        fillId: String(fill.id),
        outcome: 'YES',
        qty: 2,
        priceCoin: 45,
        buyer: { ownerId: person, limitPriceCoin: 45 },
        sellerId: ownerId,
      });
      await tx.update(markets).set({ status: 'settling' }).where(eq(markets.id, marketId));
    });
    expect(await total()).toEqual({ realized: 0n, reserved: 30n });
    await pay(marketId);
    await finalize(marketId);
    expect(
      await t.db.select().from(positionSettlements).where(eq(positionSettlements.userId, ownerId)),
    ).toEqual([]);
    expect(await total()).toEqual({ realized: 30n, reserved: 0n });
    expect(await recall(marketId)).toMatchObject({ recall: { amountCoin: 970n } });
    expect(await total()).toEqual({ realized: 30n, reserved: 0n });
  });

  it('combines exact cached reservations with live misses and fails closed for inconsistent order locks', async () => {
    const uncached = await holding('closed');
    const current = await createMarket(t.db);
    const userId = await fundMarketMakerFunds(t.db, current.id, 500n);
    const cached = 9_007_199_254_740_993n;
    await t.db
      .insert(marketMakerReservations)
      .values({ marketId: current.id, reservedWorstLossCoin: cached });
    expect(await total()).toEqual({ realized: 0n, reserved: cached + 120n });
    expect(await total(current.id)).toEqual({ realized: 0n, reserved: 120n });
    expect(await t.db.transaction((tx) => otherReservedLoss(tx, uncached.marketId, userId))).toBe(
      cached,
    );
    // Invalidates the cached row, but the resting order has no corresponding Coin lock.
    await createOrder(t.db, { marketId: current.id, userId, qty: 1 });
    expect(await total()).toBeNull();
    expect(await total(current.id)).toEqual({ realized: 0n, reserved: 120n });
  });
});
