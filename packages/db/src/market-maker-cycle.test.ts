import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BOT_ORDER_TTL_SECONDS_SETTING, ORDER_ACCEPTING_SETTING } from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { marketMakerAccountId } from './account-types.js';
import { runMarketMakerCycle } from './market-maker-cycle.js';
import { burnAvailableMarketMakerPairs } from './market-maker-burn.js';
import * as runtime from './market-maker-runtime.js';
import * as orderIntake from './orders.js';
import { expireBotOrders, expireDueBotOrders } from './order-cancel.js';
import { lockForOrder } from './contracts.js';
import { findLedgerAccount } from './ledger.js';
import {
  balances,
  fills,
  ledgerEntries,
  marketMakerRuns,
  notifications,
  orders,
  positions,
} from './schema/index.js';
import {
  createMarket,
  createMarketPause,
  createOpenedMarket,
  createUser,
  setReleaseSetting,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { contractBook, positionOf } from './test/contracts.js';
import { ledgerAccountBalance, ledgerSupply, mintTestPairs } from './test/ledger.js';
import { setBotQuoteTiming } from './test/market-maker.js';
import { createOrder, openOrderIntake, passMarketClose, placeTestOrder } from './test/orders.js';
import { waitForLockWaiter } from './test/wait.js';
import { clockTimestamp, lockMarket } from './tx-helpers.js';

const SETTINGS = {
  budgetCoin: 10_000n,
  maxLossCoin: 5_000n,
  b: 100_000,
  quantity: 10,
  safetyTicks: 1,
};
describe.skipIf(!hasTestDb())('operating market maker cycle (#129)', () => {
  let t: TestDb;
  let adminId: string;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    vi.restoreAllMocks();
    await t.reset();
    adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    await openOrderIntake(t.db, { adminId });
  });
  const opened = async () =>
    (await createOpenedMarket(t.db, { liquiditySettings: SETTINGS })).market;
  const run = (marketId: string) => t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId }));
  const refresh = (marketId: string) =>
    t.db.transaction((tx) => runtime.requestMarketMakerRefresh(tx, marketId));
  const live = async (marketId: string) =>
    (await orderIntake.readLiveBook(t.db, marketId)).filter((row) => !row.owner.human);
  async function setting(key: string, value: number | boolean | null) {
    await setReleaseSetting(t.db, {
      adminId,
      key,
      value,
      status: value === null ? 'undecided' : 'test',
    });
  }
  async function people() {
    return [
      (await createUser(t.db, { balanceCoin: 4_000n })).user.id,
      (await createUser(t.db, { balanceCoin: 4_000n })).user.id,
    ] as const;
  }

  const setTtl = (seconds: number) => setBotQuoteTiming(t.db, adminId, seconds);
  async function waitUntilDue(marketId: string) {
    const book = await live(marketId);
    expect(book.length).toBeGreaterThan(0);
    const deadline = Math.max(...book.map((o) => o.expiresAt!.getTime()));
    const wait = deadline - (await clockTimestamp(t.db)).getTime();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait + 10));
    return book;
  }

  /** A retry is an ordinary recalculation: it runs at the end of its short batch window. */
  async function waitUntilBatched(marketId: string) {
    const due = (await runtime.readMarketMakerRuntime(t.db, marketId))!.normalDueAt!.getTime();
    const wait = due - (await clockTimestamp(t.db)).getTime();
    if (wait >= 0) await new Promise((resolve) => setTimeout(resolve, wait + 5));
  }

  it('re-quotes after one expiry commit (#424)', async () => {
    const { id } = await opened();
    await setTtl(2);
    await run(id);
    const timed = await waitUntilDue(id);
    const supply = await ledgerSupply(t.db);
    const generation = (await runtime.readMarketMakerRuntime(t.db, id))!.generation;
    const results = await Promise.all([expireBotOrders(t.db, id), expireBotOrders(t.db, id)]);
    expect(results.filter(Boolean)).toMatchObject([{ generation: generation + 1n }]);
    expect(await live(id)).toEqual([]);
    expect(
      await ledgerAccountBalance(t.db, { kind: 'market_maker_funds', marketId: id }),
    ).toMatchObject({ lockedCoin: 0n, availableCoin: 10_000n });
    expect(await ledgerSupply(t.db)).toEqual(supply);
    for (const o of timed) {
      const [row] = await t.db.select().from(orders).where(eq(orders.id, o.id));
      expect(row).toMatchObject({ status: 'expired', cancelReason: null, expiresAt: o.expiresAt });
    }
    expect(await run(id)).toMatchObject({ outcome: 'ready', bookChanged: true });
    expect(await live(id)).toHaveLength(2);
  });

  it('expires before reconciling a dirty generation even after the TTL was unset (#424)', async () => {
    const { id } = await opened();
    await setTtl(2);
    await run(id);
    await setting(BOT_ORDER_TTL_SECONDS_SETTING.key, null);
    const timed = await waitUntilDue(id);
    await refresh(id);
    expect(await run(id)).toMatchObject({
      outcome: 'waiting',
      reason: 'risk_settings_missing',
      cancelledOrderIds: [],
      bookChanged: true,
    });
    expect(await live(id)).toEqual([]);
    for (const o of timed) {
      const [row] = await t.db.select().from(orders).where(eq(orders.id, o.id));
      expect(row?.status).toBe('expired');
    }
    expect(await expireBotOrders(t.db, id)).toBeNull();
  });

  it('records expiry when a pause beats the tick after the deadline (#424)', async () => {
    const { id } = await opened();
    await setTtl(2);
    await run(id);
    const timed = await waitUntilDue(id);
    await createMarketPause(t.db, { marketId: id, by: adminId, reason: 'basis_change' });
    for (const order of timed) {
      const [row] = await t.db.select().from(orders).where(eq(orders.id, order.id));
      expect(row).toMatchObject({ status: 'expired', cancelReason: null });
    }
    expect(await expireBotOrders(t.db, id)).toBeNull();
    expect(
      await ledgerAccountBalance(t.db, { kind: 'market_maker_funds', marketId: id }),
    ).toMatchObject({ lockedCoin: 0n });
  });

  it('leaves a ledger-held market and its locked Coin untouched past the deadline (#424)', async () => {
    const { id } = await opened();
    await setTtl(2);
    await run(id);
    await createMarketPause(t.db, { marketId: id, by: adminId, reason: 'ledger_failure' });
    const timed = await waitUntilDue(id);
    expect(await expireBotOrders(t.db, id)).toBeNull();
    expect(await live(id)).toEqual(timed);
    expect(
      await ledgerAccountBalance(t.db, { kind: 'market_maker_funds', marketId: id }),
    ).toMatchObject({ lockedCoin: 960n });
  });

  it('refuses tick expiry when the locked Coin covers only the due bids (#424)', async () => {
    const { id: marketId } = await opened();
    await setTtl(2);
    await run(marketId);
    const due = await waitUntilDue(marketId);
    // Simulate a lock mismatch before reconciliation records a hold. This additional
    // live bid has no lock and no deadline, so checking just the due orders would pass.
    await createOrder(t.db, { marketId, userId: due[0]!.owner.id });
    const book = await live(marketId);
    const funds = { kind: 'market_maker_funds', marketId } as const;
    const before = await ledgerAccountBalance(t.db, funds);
    const runtimeBefore = await runtime.readMarketMakerRuntime(t.db, marketId);
    await expect(expireBotOrders(t.db, marketId)).rejects.toThrow('coin_lock');
    expect(await live(marketId)).toEqual(book);
    expect(await ledgerAccountBalance(t.db, funds)).toEqual(before);
    expect(await runtime.readMarketMakerRuntime(t.db, marketId)).toEqual(runtimeBefore);
  });

  it('releases only the unfilled contracts of a timed bot sell and leaves the member bid (#424)', async () => {
    const { id: marketId } = await opened();
    const [a, b] = await people();
    const ownerId = (await marketMakerAccountId(t.db))!;
    await mintTestPairs(t.db, { marketId, yesHolderId: ownerId, noHolderId: a, qty: 3 });
    await setTtl(2);
    const sell = await placeTestOrder(t.db, {
      marketId,
      ownerId,
      outcome: 'YES',
      side: 'sell',
      timeInForce: 'gtc',
      limitPriceCoin: 50,
      qty: 3,
      budgetCoin: null,
    });
    if (sell.kind !== 'placed') throw new Error(sell.kind);
    const bid = {
      marketId,
      ownerId: b,
      outcome: 'YES',
      side: 'buy',
      timeInForce: 'gtc',
      limitPriceCoin: 50,
      qty: 1,
      budgetCoin: null,
    } as const;
    expect(await placeTestOrder(t.db, bid)).toMatchObject({ order: { status: 'filled' } });
    expect(await placeTestOrder(t.db, { ...bid, limitPriceCoin: 30 })).toMatchObject({
      order: { status: 'open' },
    });
    expect(await positionOf(t.db, ownerId, marketId, 'YES')).toMatchObject({
      qty: 2,
      lockedQty: 2,
    });
    await waitUntilDue(marketId);
    expect(await expireBotOrders(t.db, marketId)).not.toBeNull();
    expect(await positionOf(t.db, ownerId, marketId, 'YES')).toMatchObject({
      qty: 2,
      lockedQty: 0,
    });
    const [row] = await t.db.select().from(orders).where(eq(orders.id, sell.order.id));
    expect(row).toMatchObject({ status: 'expired', filledQty: 1, cancelReason: null });
    expect(await orderIntake.readLiveBook(t.db, marketId)).toMatchObject([
      { owner: { id: b }, remainingQty: 1 },
    ]);
  });

  it('posts the inventory ladder and keeps unchanged price-time priority on refresh', async () => {
    const market = await opened();
    const result = await run(market.id);
    expect(result).toMatchObject({
      outcome: 'ready',
      generation: 1n,
      cancelledOrderIds: [],
      burnedQty: 0,
      bookChanged: true,
    });
    const first = await live(market.id);
    expect(
      first.map((o) => ({
        outcome: o.outcome,
        side: o.side,
        price: o.priceCoin,
        qty: o.remainingQty,
      })),
    ).toEqual([
      { outcome: 'YES', side: 'buy', price: 48, qty: 10 },
      { outcome: 'NO', side: 'buy', price: 48, qty: 10 },
    ]);
    expect(await t.db.select().from(positions)).toEqual([]);
    await refresh(market.id);
    expect(await run(market.id)).toMatchObject({
      outcome: 'ready',
      orders: [],
      cancelledOrderIds: [],
      bookChanged: false,
    });
    expect(await live(market.id)).toEqual(first);
    expect(await run(market.id)).toMatchObject({ outcome: 'skipped', reason: 'already_completed' });
  });

  it('excludes timed quotes expiring before the cycle commits', async () => {
    const { id: marketId } = await opened();
    await setTtl(2);
    await t.db.transaction(async (tx) => {
      await runMarketMakerCycle(tx, { marketId });
      await tx.execute(sql`SELECT pg_sleep_until(max(expires_at)) FROM orders`);
      expect(await expireDueBotOrders(tx, marketId)).not.toBeNull();
    });
    const rows = await t.db.select().from(orders).where(eq(orders.marketId, marketId));
    expect(rows).toHaveLength(2);
    for (const row of rows)
      expect(row).toMatchObject({ status: 'expired', makerQuoteUnposted: true });
  });

  it('an app writer cannot forge evidence or relabel a committed quote while cancelling it', async () => {
    const { id: marketId } = await opened();
    await run(marketId);
    const [quote] = await live(marketId);
    const userId = (await marketMakerAccountId(t.db))!;
    const invalid = { cause: { code: '23514' } };
    for (const evidence of [
      { makerQuoteInsertTxid: sql`pg_current_xact_id()::text` },
      { makerQuoteUnposted: true },
    ]) {
      await expect(
        t.db.insert(orders).values({
          ...evidence,
          marketId,
          userId,
          side: 'buy',
          outcome: 'YES',
          timeInForce: 'gtc',
          limitPrice: 40,
          protectedLimitPrice: 40,
          qty: 1,
          status: 'open',
          idempotencyKey: 'forged-evidence',
        }),
      ).rejects.toMatchObject(invalid);
      await expect(
        t.db
          .update(orders)
          .set({
            ...evidence,
            status: 'cancelled',
            cancelReason: 'by_owner',
            endedAt: sql`clock_timestamp()`,
          })
          .where(eq(orders.id, quote!.id)),
      ).rejects.toMatchObject(invalid);
    }
    expect(await live(marketId)).toHaveLength(2);
  });

  it('whole-cancels a 10-contract order and reposts exactly 5 when the stage halves the target', async () => {
    const market = await opened();
    await run(market.id);
    const first = await live(market.id);
    await setting('market_maker.reduce_at_bp', 0);
    await refresh(market.id);
    const result = await run(market.id);
    expect(result).toMatchObject({
      outcome: 'ready',
      bookChanged: true,
    });
    expect('cancelledOrderIds' in result && result.cancelledOrderIds).toEqual(
      expect.arrayContaining(first.map((o) => o.id)),
    );
    const after = await live(market.id);
    expect(after).toHaveLength(2);
    for (const order of after) {
      expect(order.priceCoin).toBe(48);
      expect(order.remainingQty).toBe(5);
      expect(first.map((o) => o.id)).not.toContain(order.id);
    }
    const funds = await ledgerAccountBalance(t.db, {
      kind: 'market_maker_funds',
      marketId: market.id,
    });
    expect(funds).toMatchObject({ availableCoin: 9_520n, lockedCoin: 480n, ledgerCoin: 10_000n });
  });

  it.each(['missing', 'invalid'] as const)(
    'cancels its quotes and waits on %s stage settings',
    async (kind) => {
      const market = await opened();
      await run(market.id);
      await setting('market_maker.reduce_at_bp', kind === 'missing' ? null : 9500);
      await refresh(market.id);
      expect(await run(market.id)).toMatchObject({
        outcome: 'waiting',
        reason: `risk_settings_${kind}`,
        bookChanged: true,
      });
      const [last] = await t.db
        .select({ detail: marketMakerRuns.detail })
        .from(marketMakerRuns)
        .where(eq(marketMakerRuns.outcome, 'waiting'));
      expect(last?.detail).toMatchObject({
        missingSettings:
          kind === 'missing'
            ? ['market_maker.reduce_at_bp']
            : ['market_maker.reduce_at_bp', 'market_maker.halt_at_bp'],
      });
      expect(await live(market.id)).toEqual([]);
      expect(await runtime.readMarketMakerRuntime(t.db, market.id)).toMatchObject({
        completedGeneration: 1n,
        generation: 2n,
        desiredEnabled: true,
      });
      expect(
        (await ledgerAccountBalance(t.db, { kind: 'market_maker_funds', marketId: market.id }))
          ?.lockedCoin,
      ).toBe(0n);
    },
  );

  it('preserves resting quotes when order intake is closed and posts no new quote', async () => {
    const market = await opened();
    await run(market.id);
    const first = await live(market.id);
    await setting(ORDER_ACCEPTING_SETTING.key, false);
    await refresh(market.id);
    expect(await run(market.id)).toMatchObject({
      outcome: 'waiting',
      reason: 'intake_closed',
      orders: [],
      cancelledOrderIds: [],
    });
    expect(await live(market.id)).toEqual(first);
  });

  it('does not touch held order locks or burn held pairs, and stops after the close', async () => {
    const market = await opened();
    await run(market.id);
    const first = await live(market.id);
    await createMarketPause(t.db, { marketId: market.id, reason: 'ledger_failure', by: adminId });
    await refresh(market.id);
    const before = await t.db.select().from(balances);
    expect(await run(market.id)).toMatchObject({
      outcome: 'waiting',
      reason: 'ledger_hold',
      burnedQty: 0,
      orders: [],
      cancelledOrderIds: [],
    });
    expect(await live(market.id)).toEqual(first);
    expect(await t.db.select().from(balances)).toEqual(before);
    const other = await opened();
    await run(other.id);
    const otherQuotes = await live(other.id);
    await passMarketClose(t.db, other.id);
    await refresh(other.id);
    expect(await run(other.id)).toMatchObject({
      outcome: 'waiting',
      reason: 'close_passed',
      orders: [],
      cancelledOrderIds: [],
    });
    expect(await live(other.id)).toEqual(otherQuotes);
  });

  it('burns available pairs while PAUSED, without posting new quotes or changing net inventory', async () => {
    const market = await opened();
    const owner = (await marketMakerAccountId(t.db))!;
    const [a, b] = await people();
    await mintTestPairs(t.db, { marketId: market.id, yesHolderId: owner, noHolderId: a, qty: 3 });
    await mintTestPairs(t.db, { marketId: market.id, yesHolderId: b, noHolderId: owner, qty: 2 });
    await createMarketPause(t.db, { marketId: market.id, reason: 'basis_change', by: adminId });
    const supply = await ledgerSupply(t.db);
    expect(await run(market.id)).toMatchObject({
      outcome: 'waiting',
      reason: 'paused',
      burnedQty: 2,
      orders: [],
    });
    expect(await positionOf(t.db, owner, market.id, 'YES')).toMatchObject({ qty: 1, lockedQty: 0 });
    expect(await positionOf(t.db, owner, market.id, 'NO')).toMatchObject({ qty: 0, lockedQty: 0 });
    expect(await ledgerSupply(t.db)).toEqual(supply);
    expect(await contractBook(t.db, market.id)).toMatchObject({
      yes: 3,
      no: 3,
      collateralCoin: 300n,
    });
  });

  it('burns only unlocked pairs, and a repeated burn id never pays again', async () => {
    const market = await opened();
    const owner = (await marketMakerAccountId(t.db))!;
    const [a, b] = await people();
    await mintTestPairs(t.db, { marketId: market.id, yesHolderId: owner, noHolderId: a, qty: 3 });
    await mintTestPairs(t.db, { marketId: market.id, yesHolderId: b, noHolderId: owner, qty: 3 });
    await createOrder(t.db, {
      marketId: market.id,
      userId: owner,
      outcome: 'YES',
      side: 'sell',
      qty: 2,
      limitPriceCoin: 99,
    });
    await t.db.transaction((tx) =>
      lockForOrder(tx, {
        marketId: market.id,
        ownerId: owner,
        lock: { kind: 'contracts', outcome: 'YES', qty: 2 },
      }),
    );
    const burn = () =>
      t.db.transaction((tx) => burnAvailableMarketMakerPairs(tx, market.id, 'unlocked-once'));
    expect(await burn()).toBe(1);
    expect(await burn()).toBe(0);
    expect(await positionOf(t.db, owner, market.id, 'YES')).toMatchObject({ qty: 2, lockedQty: 2 });
    expect(await positionOf(t.db, owner, market.id, 'NO')).toMatchObject({ qty: 2, lockedQty: 0 });
    expect(
      (await t.db.select().from(ledgerEntries)).filter((e) => e.type === 'PAIR_BURN_RETURN'),
    ).toHaveLength(1);
  });

  it('skips only the levels that would match a member sell at once and fills nothing', async () => {
    const market = await opened();
    const [a, b] = await people();
    await mintTestPairs(t.db, { marketId: market.id, yesHolderId: a, noHolderId: b, qty: 1 });
    const sell = await placeTestOrder(t.db, {
      marketId: market.id,
      ownerId: a,
      outcome: 'YES',
      side: 'sell',
      limitPriceCoin: 1,
      qty: 1,
    });
    if (sell.kind !== 'placed') throw new Error(sell.kind);
    const fillsBefore = await t.db.select().from(fills);
    expect(await run(market.id)).toMatchObject({
      outcome: 'ready',
      reason: 'post_only',
      generation: 1n,
      orders: [{ order: { outcome: 'NO', status: 'open' }, fills: [] }],
    });
    expect((await live(market.id)).map((o) => o.outcome)).toEqual(['NO']);
    expect(await t.db.select().from(fills)).toEqual(fillsBefore);
    expect(await t.db.select().from(notifications)).toEqual([]);
    const [row] = await t.db.select().from(orders).where(eq(orders.id, sell.order.id));
    expect(row).toMatchObject({ status: 'open', filledQty: 0 });
    expect(await t.db.select().from(marketMakerRuns)).toMatchObject([
      {
        reason: 'post_only',
        detail: { placedOrders: 1, postOnly: [{ outcome: 'YES', priceCoin: 48, qty: 10 }] },
      },
    ]);
    expect(await runtime.readMarketMakerRuntime(t.db, market.id)).toMatchObject({
      generation: 1n,
      completedGeneration: 1n,
      state: 'ready',
      reason: 'post_only',
    });
  });

  it('skips a level a complementary bid would match, posts the deeper ones and retries once that bid is filled', async () => {
    const { market } = await createOpenedMarket(t.db, {
      liquiditySettings: { ...SETTINGS, b: 100 },
    });
    await run(market.id);
    const ladder = (await live(market.id)).map(({ outcome, priceCoin, remainingQty }) => ({
      outcome,
      priceCoin,
      qty: remainingQty,
    }));
    const yes = ladder.filter((o) => o.outcome === 'YES').sort((a, b) => b.priceCoin - a.priceCoin);
    expect(yes.length).toBeGreaterThan(1);
    // The same bot at the same price, with a member's NO bid at 100 − its best YES bid.
    const { market: other } = await createOpenedMarket(t.db, {
      liquiditySettings: { ...SETTINGS, b: 100 },
    });
    const [a, b] = await people();
    const blocking = await placeTestOrder(t.db, {
      marketId: other.id,
      ownerId: a,
      outcome: 'NO',
      limitPriceCoin: 100 - yes[0]!.priceCoin,
      qty: 1,
    });
    if (blocking.kind !== 'placed') throw new Error(blocking.kind);
    expect(await run(other.id)).toMatchObject({ outcome: 'ready', reason: 'post_only' });
    const posted = async () =>
      (await live(other.id)).map(({ outcome, priceCoin, remainingQty }) => ({
        outcome,
        priceCoin,
        qty: remainingQty,
      }));
    expect(await posted()).toEqual(ladder.filter((o) => o !== yes[0]));
    expect(await t.db.select().from(fills)).toEqual([]);
    // Nothing to retry while the bid stands: an unrelated quote changes no generation.
    await placeTestOrder(t.db, { marketId: other.id, ownerId: b, limitPriceCoin: 1, qty: 1 });
    expect(await runtime.readMarketMakerRuntime(t.db, other.id)).toMatchObject({ generation: 1n });
    await placeTestOrder(t.db, {
      marketId: other.id,
      ownerId: b,
      outcome: 'YES',
      timeInForce: 'ioc',
      limitPriceCoin: yes[0]!.priceCoin,
      qty: 1,
    });
    expect(await runtime.readMarketMakerRuntime(t.db, other.id)).toMatchObject({ generation: 2n });
    await waitUntilBatched(other.id);
    expect(await run(other.id)).toMatchObject({ outcome: 'ready', reason: null });
    expect(await posted()).toEqual(expect.arrayContaining(ladder));
    expect(await posted()).toHaveLength(ladder.length);
  });

  it('the real human intake burns a newly completed MM pair before it commits', async () => {
    const market = await opened();
    const owner = (await marketMakerAccountId(t.db))!;
    const [a] = await people();
    await mintTestPairs(t.db, { marketId: market.id, yesHolderId: owner, noHolderId: a, qty: 1 });
    await placeTestOrder(t.db, {
      marketId: market.id,
      ownerId: owner,
      outcome: 'NO',
      limitPriceCoin: 48,
      qty: 1,
    });
    const supply = await ledgerSupply(t.db);
    const result = await placeTestOrder(t.db, {
      marketId: market.id,
      ownerId: a,
      outcome: 'NO',
      side: 'sell',
      limitPriceCoin: 48,
      qty: 1,
    });
    expect(result.kind).toBe('placed');
    expect(await positionOf(t.db, owner, market.id, 'YES')).toMatchObject({ qty: 0 });
    expect(await positionOf(t.db, owner, market.id, 'NO')).toMatchObject({ qty: 0 });
    expect(await contractBook(t.db, market.id)).toMatchObject({
      yes: 0,
      no: 0,
      collateralCoin: 0n,
    });
    expect(await ledgerSupply(t.db)).toEqual(supply);
    expect(
      (await t.db.select().from(ledgerEntries)).filter((e) => e.type === 'PAIR_BURN_RETURN'),
    ).toHaveLength(1);
    expect(await runtime.readMarketMakerRuntime(t.db, market.id)).toMatchObject({
      generation: 2n,
      completedGeneration: 0n,
    });
  });

  it('rolls every placement and lock back on a later cycle error', async () => {
    const market = await opened();
    const before = await t.db.select().from(balances);
    const original = orderIntake.placeOrder;
    vi.spyOn(orderIntake, 'placeOrder')
      .mockImplementationOnce(original)
      .mockRejectedValueOnce(new Error('second placement failed'));
    await expect(run(market.id)).rejects.toMatchObject({
      name: 'MarketMakerCycleError',
      context: { marketId: market.id, generation: 1n },
      cause: { message: 'second placement failed' },
    });
    expect(await t.db.select().from(orders)).toEqual([]);
    expect(await t.db.select().from(balances)).toEqual(before);
    expect(await t.db.select().from(marketMakerRuns)).toEqual([]);
    expect(await runtime.readMarketMakerRuntime(t.db, market.id)).toMatchObject({
      completedGeneration: 0n,
      generation: 1n,
    });
  });

  it('serializes two cycles for one generation and never duplicates a quote', async () => {
    const market = await opened();
    let release!: () => void;
    let locked!: () => void;
    const acquired = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const unblock = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = t.db.transaction(async (tx) => {
      await lockMarket(tx, market.id);
      locked();
      await unblock;
      return runMarketMakerCycle(tx, { marketId: market.id });
    });
    await acquired;
    const second = run(market.id);
    try {
      await waitForLockWaiter(t.db.$client, 'the second cycle waits for the market');
    } finally {
      release();
    }
    const results = await Promise.all([first, second]);
    expect(results[0]).toMatchObject({ outcome: 'ready' });
    expect(results[1]).toMatchObject({ outcome: 'skipped', reason: 'already_completed' });
    expect(await live(market.id)).toHaveLength(2);
  });

  it('does not wait for a member whose balance another market holds', async () => {
    const market = await opened();
    const [a] = await people();
    await placeTestOrder(t.db, {
      marketId: market.id,
      ownerId: a,
      outcome: 'YES',
      limitPriceCoin: 60,
      qty: 1,
    });
    await t.db.transaction(async (tx) => {
      const account = await findLedgerAccount(tx, { kind: 'user', userId: a });
      await tx.select().from(balances).where(eq(balances.accountId, account!.id)).for('update');
      expect(await run(market.id)).toMatchObject({ outcome: 'ready', reason: 'post_only' });
    });
    expect((await live(market.id)).map((o) => o.outcome)).toEqual(['YES']);
  });

  it('skips an open market whose bot was never funded', async () => {
    const market = await createMarket(t.db);
    expect(await run(market.id)).toEqual({
      outcome: 'skipped',
      marketId: market.id,
      reason: 'no_runtime',
    });
    expect(await t.db.select().from(orders)).toEqual([]);
  });

  it('treats an explicitly stopped runtime as a wait and cancels only its quotes', async () => {
    const market = await opened();
    await run(market.id);
    await refresh(market.id);
    const current = (await runtime.readMarketMakerRuntime(t.db, market.id))!;
    await t.db.transaction(async (tx) =>
      runtime.recordMarketMakerRun(tx, {
        marketId: market.id,
        generation: current.generation,
        controlGeneration: current.controlGeneration,
        outcome: 'error',
        retryExhausted: true,
        error: 'bounded retries exhausted',
        startedAt: new Date(),
      }),
    );
    expect(await run(market.id)).toMatchObject({
      outcome: 'waiting',
      reason: 'stopped',
      bookChanged: true,
    });
    expect(await live(market.id)).toEqual([]);
    expect(await runtime.readMarketMakerRuntime(t.db, market.id)).toMatchObject({
      desiredEnabled: false,
      controlGeneration: 2n,
      state: 'stopped',
      reason: 'retry_exhausted',
      completedGeneration: current.generation + 1n,
    });
  });
});
