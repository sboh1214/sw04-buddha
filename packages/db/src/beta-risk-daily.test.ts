import { kstDateOf } from '@buddha/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readBetaRisk, recordBetaRisk } from './beta-risk-daily.js';
import { recallMarketMakerFunds } from './market-maker-recall.js';
import { settleMarketPositions } from './market-settlement.js';
import { transitionMarket } from './market-transitions.js';
import { betaRiskDaily, marketMakerReservations, marketSettlementSteps } from './schema/index.js';
import {
  createMarket,
  createMarketMakerAccount,
  createOpenedMarket,
  createUser,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { fundMarketMakerFunds, mintTestPairs } from './test/ledger.js';
import { cancelTestOrder, createOrder, openOrderIntake, placeTestOrder } from './test/orders.js';
import { clockTimestamp } from './tx-helpers.js';

describe.skipIf(!hasTestDb())('observed beta risk peaks (#466)', () => {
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

  const read = (start = '1900-01-01', end = '2100-01-01') =>
    t.db.transaction((tx) => readBetaRisk(tx, start, end), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });

  it('distinguishes no observation from observing an empty portfolio on the database KST day', async () => {
    expect(await read()).toEqual({
      observations: '0',
      missed: '0',
      maxHeldLossCoin: null,
      maxReservedLossCoin: null,
    });
    const before = kstDateOf(await clockTimestamp(t.db));
    await recordBetaRisk(t.db);
    const after = kstDateOf(await clockTimestamp(t.db));
    const rows = await t.db.select().from(betaRiskDaily);
    expect(rows).toHaveLength(1);
    expect([before, after]).toContain(rows[0]!.day);
    expect(await read()).toEqual({
      observations: '1',
      missed: '0',
      maxHeldLossCoin: '0',
      maxReservedLossCoin: '0',
    });
  });

  it('takes independent peaks of simultaneous sums across a partially filled bid and a closed market', async () => {
    const adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    await openOrderIntake(t.db, { adminId });
    const ownerId = await createMarketMakerAccount(t.db);
    const member = (await createUser(t.db, { balanceCoin: 1_000n })).user.id;
    const {
      market: { id: marketId },
    } = await createOpenedMarket(t.db);
    const bid = await placeTestOrder(t.db, { marketId, ownerId, qty: 5, limitPriceCoin: 60 });
    if (bid.kind !== 'placed') throw new Error('Expected a resting maker bid');
    const fillOne = async () => {
      expect(
        await placeTestOrder(t.db, {
          marketId,
          ownerId: member,
          outcome: 'NO',
          limitPriceCoin: 40,
          qty: 1,
        }),
      ).toMatchObject({ order: { status: 'filled' } });
    };
    await fillOne();
    const other = await createMarket(t.db, { status: 'closed' });
    await fundMarketMakerFunds(t.db, other.id, 1_000n);
    const buyNo = (qty: number) =>
      mintTestPairs(t.db, {
        marketId: other.id,
        yesHolderId: member,
        noHolderId: ownerId,
        qty,
        yesPriceCoin: 60,
      });
    await buyNo(1);
    // The reservation-only cache cannot establish the held component.
    await t.db
      .insert(marketMakerReservations)
      .values({ marketId: other.id, reservedWorstLossCoin: 40n });
    await recordBetaRisk(t.db);
    expect(await read()).toEqual({
      observations: '1',
      missed: '0',
      maxHeldLossCoin: '100',
      maxReservedLossCoin: '340',
    });

    await fillOne();
    expect(await cancelTestOrder(t.db, { ownerId, orderId: bid.order.id })).toMatchObject({
      kind: 'cancelled',
    });
    await buyNo(2);
    await recordBetaRisk(t.db);
    // Now 120 + 120 held, no pending orders. Adding each market's separate
    // reservation maximum (300 + 120) would report a peak that never occurred.
    const peaks = { maxHeldLossCoin: '240', maxReservedLossCoin: '340' };
    expect(await read()).toEqual({ observations: '2', missed: '0', ...peaks });

    // One inconsistent live bid (no matching lock) invalidates the entire
    // observation, including the other, still valid market.
    await createOrder(t.db, { marketId, userId: ownerId, qty: 1 });
    await recordBetaRisk(t.db);
    expect(await read()).toEqual({ observations: '2', missed: '1', ...peaks });
  });

  it('never records a partial aggregate when the first observation is incomplete', async () => {
    const { id: marketId } = await createMarket(t.db);
    const userId = await fundMarketMakerFunds(t.db, marketId, 1_000n);
    await createOrder(t.db, { marketId, userId, qty: 1 });
    await recordBetaRisk(t.db);
    expect(await read()).toEqual({
      observations: '0',
      missed: '1',
      maxHeldLossCoin: null,
      maxReservedLossCoin: null,
    });
  });

  it('excludes a realized loss once the remaining funds have been recalled', async () => {
    const { id: marketId } = await createMarket(t.db, { status: 'settling', resolvedResult: 'NO' });
    const maker = await fundMarketMakerFunds(t.db, marketId, 1_000n);
    const member = (await createUser(t.db, { balanceCoin: 1_000n })).user.id;
    await mintTestPairs(t.db, {
      marketId,
      yesHolderId: maker,
      noHolderId: member,
      qty: 2,
      yesPriceCoin: 60,
    });
    await t.db.transaction(async (tx) => {
      await settleMarketPositions(tx, marketId);
      const at = await clockTimestamp(tx);
      await tx
        .update(marketSettlementSteps)
        .set({ status: 'done', attempts: 1, completedAt: at })
        .where(eq(marketSettlementSteps.marketId, marketId));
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
    expect(await t.db.transaction((tx) => recallMarketMakerFunds(tx, { marketId }))).toMatchObject({
      recall: { amountCoin: 880n },
    });
    await recordBetaRisk(t.db);
    expect(await read()).toEqual({
      observations: '1',
      missed: '0',
      maxHeldLossCoin: '0',
      maxReservedLossCoin: '0',
    });
  });

  it('sums counts but takes maxima over half-open day and Monday-to-Monday ranges', async () => {
    const day = (date: string, held: bigint, reserved: bigint) => ({
      day: date,
      observations: 2,
      missed: 0,
      maxHeldLossCoin: held,
      maxReservedLossCoin: reserved,
    });
    const large = 9_007_199_254_740_993n;
    await t.db
      .insert(betaRiskDaily)
      .values([
        day('2024-02-25', large, large + 1n),
        day('2024-02-26', 10n, large),
        { day: '2024-02-29', observations: 0, missed: 3 },
        day('2024-03-03', 40n, 80n),
        day('2024-03-04', large, large + 2n),
      ]);
    expect(await read('2024-02-26', '2024-02-27')).toEqual({
      observations: '2',
      missed: '0',
      maxHeldLossCoin: '10',
      maxReservedLossCoin: String(large),
    });
    expect(await read('2024-02-26', '2024-03-04')).toEqual({
      observations: '4',
      missed: '3',
      maxHeldLossCoin: '40',
      maxReservedLossCoin: String(large),
    });
  });
});
