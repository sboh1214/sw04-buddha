import { kstDateOf } from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readBetaRisk, recordBetaRisk } from './beta-risk-daily.js';
import { findLedgerAccount } from './ledger.js';
import { recallMarketMakerFunds } from './market-maker-recall.js';
import * as risk from './market-maker-reservation-total.js';
import { settleMarketPositions } from './market-settlement.js';
import { transitionMarket } from './market-transitions.js';
import { betaRiskDaily, marketMakerReservations, marketSettlementSteps } from './schema/index.js';
import {
  createMarket,
  createMarketMakerAccount,
  createOpenedMarket,
  createPosition,
  createUser,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { fundMarketMakerFunds, mintTestPairs, withLedgerGuardsOff } from './test/ledger.js';
import { cancelTestOrder, createOrder, openOrderIntake, placeTestOrder } from './test/orders.js';
import { decideMarketMakerSettings } from './test/market-maker.js';
import { waitForLockWaiter } from './test/wait.js';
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
      slowLossMarkets: '0',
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
      slowLossMarkets: '0',
    });
  });

  it('counts a failed scan after the snapshot rolls back and still reports the failure', async () => {
    await recordBetaRisk(t.db);
    const scan = vi.spyOn(risk, 'observedMakerLosses').mockImplementationOnce(async (tx) => {
      await tx.execute(sql`SELECT 1 / 0`);
      return null;
    });
    try {
      await expect(recordBetaRisk(t.db)).rejects.toThrow();
    } finally {
      scan.mockRestore();
    }
    expect(await read()).toEqual({
      observations: '1',
      missed: '1',
      maxHeldLossCoin: '0',
      maxReservedLossCoin: '0',
      slowLossMarkets: '0',
    });
  });

  it('preserves both failures if the missed count cannot be written either', async () => {
    const scanError = new Error('failed to read positions');
    const writeError = new Error('failed to save missed count');
    const transaction = vi.spyOn(t.db, 'transaction');
    const scan = vi.spyOn(risk, 'observedMakerLosses').mockImplementationOnce(() => {
      transaction.mockRejectedValueOnce(writeError);
      throw scanError;
    });
    try {
      await expect(recordBetaRisk(t.db)).rejects.toMatchObject({
        name: 'AggregateError',
        errors: [scanError, writeError],
      });
    } finally {
      scan.mockRestore();
      transaction.mockRestore();
    }
    expect(await read()).toMatchObject({ observations: '0', missed: '0' });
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
      slowLossMarkets: '0',
    });

    await fillOne();
    expect(await cancelTestOrder(t.db, { ownerId, orderId: bid.order.id })).toMatchObject({
      kind: 'cancelled',
    });
    await buyNo(2);
    await recordBetaRisk(t.db);
    // Now 120 + 120 held, no pending orders. Adding each market's separate
    // reservation maximum (300 + 120) would report a peak that never occurred.
    const peaks = { maxHeldLossCoin: '240', maxReservedLossCoin: '340', slowLossMarkets: '2' };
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
      slowLossMarkets: '0',
    });
  });

  async function heldMarket() {
    const { id: marketId } = await createMarket(t.db);
    const userId = await fundMarketMakerFunds(t.db, marketId, 1_000n);
    const member = (await createUser(t.db, { balanceCoin: 1_000n })).user.id;
    await mintTestPairs(t.db, {
      marketId,
      yesHolderId: userId,
      noHolderId: member,
      qty: 2,
      yesPriceCoin: 60,
    });
    return { marketId, userId };
  }

  const missed = {
    observations: '0',
    missed: '1',
    maxHeldLossCoin: null,
    maxReservedLossCoin: null,
    slowLossMarkets: '0',
  };

  it.each(['position', 'order'])(
    'rejects the entire observation for a maker %s without funds',
    async (kind) => {
      const { userId } = await heldMarket();
      const { id: marketId } = await createMarket(t.db);
      if (kind === 'order') await createOrder(t.db, { marketId, userId });
      else await createPosition(t.db, { marketId, userId, outcome: 'YES', qty: 1 });
      await recordBetaRisk(t.db);
      expect(await read()).toEqual(missed);
    },
  );

  it('ignores human exposure and retired maker positions on markets without maker funds', async () => {
    const { userId } = await heldMarket();
    const other = await createMarket(t.db);
    const member = (await createUser(t.db)).user.id;
    await createOrder(t.db, { marketId: other.id, userId: member });
    await createPosition(t.db, {
      marketId: other.id,
      userId,
      outcome: 'NO',
      qty: 0,
      settled: true,
    });
    await recordBetaRisk(t.db);
    expect(await read()).toEqual({
      observations: '1',
      missed: '0',
      maxHeldLossCoin: '120',
      maxReservedLossCoin: '120',
      slowLossMarkets: '0',
    });
  });

  it('checks the immutable last entry even when both mutable balances agree', async () => {
    const { marketId } = await heldMarket();
    const funds = await findLedgerAccount(t.db, { kind: 'market_maker_funds', marketId });
    await withLedgerGuardsOff((client) =>
      client.query(
        'UPDATE balances SET available_coin=available_coin+120, ledger_coin=ledger_coin+120 WHERE account_id=$1',
        [funds!.id],
      ),
    );
    await recordBetaRisk(t.db);
    expect(await read()).toEqual(missed);
  });

  it('merges overlapping audit snapshots once each, retaining a peak even if the next read fails', async () => {
    const exposure = await heldMarket();
    const writes: Promise<void>[] = [];
    await t.db.transaction(async (gate) => {
      // Both scans must reach their inserts before either can change the row.
      await gate.execute(sql`LOCK TABLE beta_risk_daily IN SHARE MODE`);
      writes.push(recordBetaRisk(t.db));
      await waitForLockWaiter(t.db.$client, 'first risk sample');
      // A second reading sees a live maker bid without the required Coin lock.
      await createOrder(t.db, exposure);
      writes.push(recordBetaRisk(t.db));
      await waitForLockWaiter(t.db.$client, 'overlapping risk samples', 2);
    });
    await Promise.all(writes);
    expect(await read()).toEqual({
      observations: '1',
      missed: '1',
      maxHeldLossCoin: '120',
      maxReservedLossCoin: '120',
      slowLossMarkets: '0',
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
      slowLossMarkets: '0',
    });
  });

  it('counts the markets whose held loss grew without ever reaching the cumulative-risk limit', async () => {
    const adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    await decideMarketMakerSettings(t.db, adminId, { protectionLossCoin: 300 });
    const members = (await createUser(t.db, { balanceCoin: 10_000n })).user.id;
    const market = async () => {
      const { id } = await createMarket(t.db);
      const maker = await fundMarketMakerFunds(t.db, id, 5_000n);
      return (qty: number) =>
        mintTestPairs(t.db, {
          marketId: id,
          yesHolderId: maker,
          noHolderId: members,
          qty,
          yesPriceCoin: 60,
        });
    };
    const [slow, steady, limited] = [await market(), await market(), await market()];
    for (const lose of [slow, steady, limited]) await lose(1);
    await recordBetaRisk(t.db);
    // Nothing has grown yet: one observation is each market's first.
    expect(await read()).toMatchObject({ observations: '1', slowLossMarkets: '0' });
    await slow(2);
    await limited(4);
    await recordBetaRisk(t.db);
    // 180 grew below the limit of 300, 60 stayed, and 300 reached it.
    expect(await read()).toMatchObject({ observations: '2', slowLossMarkets: '1' });
    const day = kstDateOf(await clockTimestamp(t.db));
    expect(await read(day, day)).toMatchObject({ slowLossMarkets: '0' });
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
      slowLossMarkets: '0',
    });
    expect(await read('2024-02-26', '2024-03-04')).toEqual({
      observations: '4',
      missed: '3',
      maxHeldLossCoin: '40',
      maxReservedLossCoin: String(large),
      slowLossMarkets: '0',
    });
  });
});
