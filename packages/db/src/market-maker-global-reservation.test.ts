import { randomUUID } from 'node:crypto';
import {
  CONTRACT_TERMS,
  MARKET_MAKER_MAX_RESERVED_LOSS_COIN_SETTING,
  reservedPnl,
  worstLoss,
} from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { findLedgerAccount } from './ledger.js';
import { runMarketMakerCycle } from './market-maker-cycle.js';
import { readMarketMakerRiskSnapshot } from './market-maker-risk.js';
import { requestMarketMakerRefresh } from './market-maker-runtime.js';
import { expireBotOrders } from './order-cancel.js';
import { placeOrder, readLiveBook } from './orders.js';
import { balances, marketMakerReservations } from './schema/index.js';
import {
  createMarket,
  createOpenedMarket,
  createUser,
  setReleaseSetting,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { fundMarketMakerFunds, mintTestPairs } from './test/ledger.js';
import { setBotQuoteTiming } from './test/market-maker.js';
import { createOrder, openOrderIntake, passMarketClose, placeTestOrder } from './test/orders.js';
import { waitForLockWaiter } from './test/wait.js';
import { clockTimestamp } from './tx-helpers.js';

// At neutral both bids are 20 contracts at 48. Either side alone can lose 960 Coin.
// Both bids lock 1,920 Coin, but can never lose it on the same settlement.
const liquiditySettings = {
  budgetCoin: 10_000n,
  maxLossCoin: 5_000n,
  b: 10_000,
  quantity: 20,
  safetyTicks: 1,
};
const globalLock = sql`SELECT pg_advisory_xact_lock(hashtext('buddha:market-maker-reservations'))`;

describe.skipIf(!hasTestDb())('global market maker reservation (#414)', () => {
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

  const opened = async () => (await createOpenedMarket(t.db, { liquiditySettings })).market.id;
  const limit = (value: number | null, status: 'proposal' | 'test' | 'approved' = 'test') =>
    setReleaseSetting(t.db, {
      adminId,
      key: MARKET_MAKER_MAX_RESERVED_LOSS_COIN_SETTING.key,
      value,
      status: value === null ? 'undecided' : status,
    });
  /** Halt first when both rise: the bot runs only while 축소 시작 is not above 중단. */
  async function stages(reduce: number, halt: number) {
    for (const [key, value] of [
      ['market_maker.halt_at_bp', halt],
      ['market_maker.reduce_at_bp', reduce],
    ] as const) {
      await setReleaseSetting(t.db, { key, adminId, value, status: 'test' });
    }
  }
  const dirty = (marketId: string) =>
    t.db.transaction((tx) => requestMarketMakerRefresh(tx, marketId));
  const run = (marketId: string) => t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId }));
  // The caller holds a lock in a separate transaction until this one has finished.
  const withoutWaiting = (marketId: string) =>
    t.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '500ms'`);
      return runMarketMakerCycle(tx, { marketId });
    });
  async function cached(marketId: string) {
    const [row] = await t.db
      .select()
      .from(marketMakerReservations)
      .where(eq(marketMakerReservations.marketId, marketId));
    return row?.reservedWorstLossCoin;
  }
  async function actual(marketId: string) {
    const risk = await readMarketMakerRiskSnapshot(t.db, marketId);
    if (risk.kind !== 'ready') throw new Error(risk.reason);
    return {
      ...risk,
      loss: worstLoss(reservedPnl(risk.book, risk.liveOrders, CONTRACT_TERMS)),
    };
  }
  async function neutral(marketId: string, qty: number) {
    const { liveOrders, loss } = await actual(marketId);
    expect(loss).toBe(48n * BigInt(qty));
    for (const outcome of ['YES', 'NO']) {
      const bids = liveOrders.filter((o) => o.outcome === outcome);
      for (const bid of bids) expect(bid).toMatchObject({ side: 'buy', priceCoin: 48 });
      expect(bids.reduce((total, bid) => total + bid.qty, 0)).toBe(qty);
    }
    return liveOrders;
  }
  async function waitUntil(at: Date) {
    const ms = at.getTime() - (await clockTimestamp(t.db)).getTime();
    if (ms > 0) await new Promise<void>((resolve) => setTimeout(resolve, ms + 10));
  }

  it('serializes increases on different markets and spends the last 240 Coin exactly once', async () => {
    await limit(1200);
    const ids = [await opened(), await opened()];
    let races!: Promise<Awaited<ReturnType<typeof run>>[]>;
    await t.db.transaction(async (gate) => {
      await gate.execute(globalLock);
      races = Promise.all(ids.map(run));
      await waitForLockWaiter(t.db.$client, 'both increases at the reservation lock', 2);
    });
    expect((await races).map((r) => r.outcome).sort()).toEqual(['ready', 'waiting']);
    const rows = await t.db
      .select()
      .from(marketMakerReservations)
      .orderBy(marketMakerReservations.reservedWorstLossCoin);
    expect(rows.map((r) => r.reservedWorstLossCoin)).toEqual([240n, 960n]);
    const smaller = rows[0]!.marketId;
    await neutral(rows[1]!.marketId, 20);
    const kept = await neutral(smaller, 5);
    expect(await run(smaller)).toMatchObject({ bookChanged: false, reason: 'reservation_limit' });
    expect(await neutral(smaller, 5)).toEqual(kept);
  });

  it('keeps an empty constrained generation due until another market frees room', async () => {
    await limit(960);
    const first = await opened();
    const second = await opened();
    await run(first);
    expect(await run(second)).toMatchObject({ outcome: 'waiting', reason: 'reservation_limit' });
    await neutral(second, 0);
    await stages(0, 0);
    await dirty(first);
    await run(first);
    await neutral(first, 0);
    await stages(7_000, 9_000);
    expect(await run(second)).toMatchObject({ outcome: 'ready' });
    await neutral(second, 20);
  });

  it('records an asset rejection of the bot whatever the limit', async () => {
    const marketId = await opened();
    const { ownerId } = await actual(marketId);
    await limit(1);
    expect(
      await placeTestOrder(t.db, { marketId, ownerId, side: 'sell', qty: 1, limitPriceCoin: 60 }),
    ).toMatchObject({
      order: { status: 'rejected', rejectReason: 'insufficient_contracts' },
    });
  });

  it('tops up its quotes as the limit rises and withdraws them once it is undecided', async () => {
    await limit(1, 'proposal');
    const id = await opened();
    await run(id);
    await neutral(id, 0);
    await limit(240, 'approved');
    await dirty(id);
    await run(id);
    const kept = await neutral(id, 5);
    await limit(960);
    await dirty(id);
    await run(id);
    // A top-up preserves queue priority and adds the missing 15 on each side.
    expect(await neutral(id, 20)).toEqual(expect.arrayContaining(kept));
    await limit(null);
    await dirty(id);
    await t.db.transaction(async (gate) => {
      await gate.execute(globalLock);
      expect(await withoutWaiting(id)).toMatchObject({
        outcome: 'waiting',
        reason: 'risk_settings_missing',
      });
    });
    await neutral(id, 0);
    expect(await cached(id)).toBe(0n);
  });

  it('keeps resting exposure after a lower limit and can reduce and halt without the global lock', async () => {
    await limit(1200);
    const id = await opened();
    await run(id);
    const before = await neutral(id, 20);
    await limit(1);
    await t.db.transaction(async (gate) => {
      await gate.execute(globalLock);
      await dirty(id);
      expect(await withoutWaiting(id)).toMatchObject({ bookChanged: false });
      expect(await neutral(id, 20)).toEqual(before);
      for (const [key, qty] of [
        ['market_maker.reduce_at_bp', 10],
        ['market_maker.halt_at_bp', 0],
      ] as const) {
        await setReleaseSetting(t.db, { key, adminId, value: 0, status: 'test' });
        await dirty(id);
        expect(await withoutWaiting(id)).toMatchObject({ bookChanged: true });
        await neutral(id, qty);
        expect(await cached(id)).toBe(48n * BigInt(qty));
      }
    });
  });

  it('counts a funded market with uncached holdings without locking its funds', async () => {
    const held = await createMarket(t.db);
    const bot = await fundMarketMakerFunds(t.db, held.id, 10_000n);
    const member = (await createUser(t.db, { balanceCoin: 2_000n })).user.id;
    await mintTestPairs(t.db, {
      marketId: held.id,
      yesHolderId: bot,
      noHolderId: member,
      qty: 20,
      yesPriceCoin: 48,
    });
    expect(await cached(held.id)).toBeUndefined();
    const funds = await findLedgerAccount(t.db, {
      kind: 'market_maker_funds',
      marketId: held.id,
    });
    await limit(1200);
    const id = await opened();
    await t.db.transaction(async (gate) => {
      await gate.select().from(balances).where(eq(balances.accountId, funds!.id)).for('update');
      await withoutWaiting(id);
    });
    await neutral(id, 5);
    expect(await cached(id)).toBe(240n);
  });

  it('refuses growth when uncached order locks cannot be reconciled', async () => {
    await limit(1200);
    const id = await opened();
    const damaged = await createMarket(t.db);
    const bot = await fundMarketMakerFunds(t.db, damaged.id, 10_000n);
    // This resting bid has no matching Coin lock. Even though the amount
    // would fit, an inconsistent book cannot safely supply a reservation.
    await createOrder(t.db, { marketId: damaged.id, userId: bot, qty: 1 });
    expect(await run(id)).toMatchObject({ outcome: 'waiting', reason: 'reservation_unavailable' });
    await neutral(id, 0);
    expect(await cached(damaged.id)).toBeUndefined();
  });

  it('stores only what rests when member quotes stand in the way of the planned levels', async () => {
    await limit(1140);
    const id = await opened();
    const [a, b] = [
      (await createUser(t.db, { balanceCoin: 2_000n })).user.id,
      (await createUser(t.db, { balanceCoin: 2_000n })).user.id,
    ];
    await mintTestPairs(t.db, { marketId: id, yesHolderId: a, noHolderId: b, qty: 1 });
    for (const [ownerId, outcome] of [
      [a, 'YES'],
      [b, 'NO'],
    ] as const) {
      await placeTestOrder(t.db, {
        marketId: id,
        ownerId,
        outcome,
        side: 'sell',
        limitPriceCoin: 48,
        qty: 1,
      });
    }
    // The plan reserved 960 before both of its levels were skipped.
    expect(await run(id)).toMatchObject({ outcome: 'ready', reason: 'post_only', orders: [] });
    expect(await actual(id)).toMatchObject({ loss: 0n, liveOrders: [] });
    expect(await cached(id)).toBe(0n);
    const next = await opened();
    await run(next);
    await neutral(next, 20);
  });

  it('reads a filled market’s actual position after invalidation, including risk-reducing orders while already over the cap', async () => {
    await limit(1200);
    const id = await opened();
    await run(id);
    expect(await cached(id)).toBe(960n);
    const ownerId = (await createUser(t.db, { balanceCoin: 2_000n })).user.id;
    expect(
      await placeTestOrder(t.db, {
        marketId: id,
        ownerId,
        outcome: 'NO',
        limitPriceCoin: 52,
        qty: 20,
      }),
    ).toMatchObject({ order: { filledQty: 20 } });
    expect(await cached(id)).toBeUndefined();
    const next = await opened();
    await run(next);
    await neutral(next, 5);
    await limit(1);
    await stages(0, 0);
    await t.db.transaction(async (gate) => {
      await gate.execute(globalLock);
      expect(await withoutWaiting(id)).toMatchObject({ outcome: 'ready' });
    });
    const held = await actual(id);
    expect(held.book.yesQty).toBe(20);
    expect(held.liveOrders).toMatchObject([{ side: 'buy', outcome: 'NO', qty: 20 }]);
    expect(held.loss).toBe(960n);
    expect(await cached(id)).toBe(held.loss);
  });

  it('guards standalone bot orders but permits the other side without increasing risk', async () => {
    await limit(1200);
    const first = await opened();
    const next = await opened();
    await run(first);
    const { ownerId } = await actual(first);
    const bid = { marketId: next, ownerId, outcome: 'YES', limitPriceCoin: 48 } as const;
    const refusal = { kind: 'bot_risk_rejected', reason: 'loss_limit' };
    expect(await placeTestOrder(t.db, { ...bid, qty: 6 })).toEqual(refusal);
    expect(await readLiveBook(t.db, next)).toEqual([]);
    expect(await placeTestOrder(t.db, { ...bid, qty: 5 })).toMatchObject({
      order: { status: 'open' },
    });
    expect(await placeTestOrder(t.db, { ...bid, qty: 1 })).toEqual(refusal);
    await t.db.transaction(async (gate) => {
      await gate.execute(globalLock);
      await t.db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL lock_timeout = '500ms'`);
        expect(
          await placeOrder(tx, {
            ...bid,
            requestId: randomUUID(),
            outcome: 'NO',
            side: 'buy',
            timeInForce: 'gtc',
            qty: 5,
            budgetCoin: null,
          }),
        ).toMatchObject({ order: { status: 'open' } });
      });
    });
    await neutral(next, 5);
  });

  it('keeps overdue bot orders reserved until expiry commits, then reallocates the freed room', async () => {
    await limit(1200);
    await setBotQuoteTiming(t.db, adminId, 2);
    const expiring = await opened();
    await run(expiring);
    const book = await readLiveBook(t.db, expiring);
    expect(book).toHaveLength(2);
    await setBotQuoteTiming(t.db, adminId, 86_400);
    const next = await opened();
    await waitUntil(new Date(Math.max(...book.map((o) => o.expiresAt!.getTime()))));
    await run(next);
    const kept = await neutral(next, 5);
    expect(await expireBotOrders(t.db, expiring)).not.toBeNull();
    expect(await cached(expiring)).toBeUndefined();
    await dirty(next);
    await run(next);
    expect(await neutral(next, 20)).toEqual(expect.arrayContaining(kept));
  });

  it('replaces timed orders that expire during the wait for an increase', async () => {
    await limit(240);
    await setBotQuoteTiming(t.db, adminId, 2);
    const id = await opened();
    await run(id);
    await neutral(id, 5);
    const before = await readLiveBook(t.db, id);
    await limit(960);
    let waiting!: ReturnType<typeof run>;
    await t.db.transaction(async (gate) => {
      await gate.execute(globalLock);
      waiting = run(id);
      await waitForLockWaiter(t.db.$client, 'top-up at global lock');
      await waitUntil(new Date(Math.max(...before.map((o) => o.expiresAt!.getTime()))));
    });
    expect(await waiting).toMatchObject({ outcome: 'ready' });
    const after = await readLiveBook(t.db, id);
    expect(after).toHaveLength(2);
    expect(after.map((o) => o.remainingQty)).toEqual([20, 20]);
    expect(after.some((order) => before.some((old) => old.id === order.id))).toBe(false);
  });

  it('checks close again when the market reaches its deadline while the reservation lock is busy', async () => {
    await limit(1200);
    const id = await opened();
    let waiting!: ReturnType<typeof run>;
    await t.db.transaction(async (gate) => {
      await gate.execute(globalLock);
      const deadline = new Date((await clockTimestamp(t.db)).getTime() + 1500);
      await passMarketClose(t.db, id, deadline);
      waiting = run(id);
      await waitForLockWaiter(t.db.$client, 'quote increase before the deadline');
      await waitUntil(deadline);
    });
    expect(await waiting).toMatchObject({ outcome: 'waiting', reason: 'close_passed', orders: [] });
    await neutral(id, 0);
  });
});
