import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyTradeFill, lockForOrder, lockOrderHolders } from './contracts.js';
import { recallMarketMakerFunds } from './market-maker-recall.js';
import { marketMakerLossTotal, otherReservedLoss } from './market-maker-reservation-total.js';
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
import { fundMarketMakerFunds, mintTestPairs } from './test/ledger.js';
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

  const total = (except?: string) => t.db.transaction((tx) => marketMakerLossTotal(tx, except));
  const recall = (marketId: string) =>
    t.db.transaction((tx) => recallMarketMakerFunds(tx, { marketId }));

  // Legacy, no configuration or M15 marker. Buys two YES for 120 in total.
  async function holding(result: 'YES' | 'NO' | 'VOID' | 'closed', funds = 1_000n) {
    const market = await createMarket(
      t.db,
      result === 'closed' ? { status: 'closed' } : { status: 'settling', resolvedResult: result },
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
    const legacy = await holding('closed');
    const current = await createMarket(t.db);
    const userId = await fundMarketMakerFunds(t.db, current.id, 500n);
    const cached = 9_007_199_254_740_993n;
    await t.db
      .insert(marketMakerReservations)
      .values({ marketId: current.id, reservedWorstLossCoin: cached });
    expect(await total()).toEqual({ realized: 0n, reserved: cached + 120n });
    expect(await total(current.id)).toEqual({ realized: 0n, reserved: 120n });
    expect(await t.db.transaction((tx) => otherReservedLoss(tx, legacy.marketId, userId))).toBe(
      cached,
    );
    // Invalidates the cached row, but the resting order has no corresponding Coin lock.
    await createOrder(t.db, { marketId: current.id, userId, qty: 1 });
    expect(await total()).toBeNull();
    expect(await total(current.id)).toEqual({ realized: 0n, reserved: 120n });
  });
});
