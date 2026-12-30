/**
 * Guards of the market maker's rows that no feature test reaches, written past the library: the
 * 유동성 버전 outside a draft and a review, open attempts, reservations and protection entries
 * (drizzle/0005_market_maker_guards.sql, 0008_privileges.sql).
 */
import { randomUUID } from 'node:crypto';
import { OPEN_RECHECK_VERSION } from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { lockCoin, releaseCoin } from './ledger.js';
import { closeMarketAtClose } from './market-close.js';
import { recallMarketMakerFunds } from './market-maker-recall.js';
import { recordMarketMakerOpenAttempt, requestMarketMakerRefresh } from './market-maker-runtime.js';
import {
  marketLiquidityVersions,
  marketMakerOpenAttempts,
  marketMakerProtectionEvents as events,
  marketMakerReservations as reservations,
  orders,
  positions,
} from './schema/index.js';
import {
  createMarket,
  createMarketInReview,
  createOpenedMarket,
  createPosition,
  createScheduledMarket,
  createUser,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { fundMarketMakerFunds, recordUnboundCorrectionForTest } from './test/ledger.js';
import { testProtectionSignal } from './test/market-maker.js';
import { closeTestMarket, createOrder, passMarketClose } from './test/orders.js';
import { waitForLockWaiter } from './test/wait.js';
import { lockMarket } from './tx-helpers.js';

const funds = (marketId: string) => ({ kind: 'market_maker_funds' as const, marketId });
const entry = (marketId: string) => ({
  marketId,
  state: 'protected' as const,
  reason: 'directional_flow' as const,
  signal: testProtectionSignal('directional_flow'),
  liquidityVersion: 1,
  controlGeneration: 1n,
});
/** A second entry, for the other reason. */
const loss = {
  reason: 'cumulative_risk' as const,
  signal: testProtectionSignal('cumulative_risk'),
};
const invalid = { cause: { code: '23514' } };

describe.skipIf(!hasTestDb())('market maker guards (integration)', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close(); // undefined when beforeAll timed out waiting for the file lock
  });
  beforeEach(async () => {
    await t.reset();
  });

  it('takes no liquidity version in SCHEDULED or OPEN, and moves the pointer to a recorded one only', async () => {
    const { user: admin } = await createUser(t.db, { role: 'admin' });
    const { market: review } = await createMarketInReview(t.db);
    const { market: scheduled } = await createScheduledMarket(t.db);
    const { market: opened } = await createOpenedMarket(t.db);
    for (const market of [scheduled, opened]) {
      const [current] = await t.db
        .select()
        .from(marketLiquidityVersions)
        .where(eq(marketLiquidityVersions.marketId, market.id));
      await expect(
        t.db.insert(marketLiquidityVersions).values({
          ...current!,
          version: 2,
          createdBy: admin.id,
          createdAt: new Date(),
        }),
      ).rejects.toMatchObject({
        cause: {
          message: expect.stringContaining(
            'liquidity version requires the next version of a draft',
          ) as unknown,
        },
      });
    }
    for (const market of [review, scheduled, opened]) {
      await expect(
        t.asOwner('UPDATE markets SET current_liquidity_version = 2 WHERE id = $1', [market.id]),
      ).rejects.toThrow(/current liquidity changes only to the next recorded version/);
    }
  });

  it('lets buddha_app write an open attempt and delete none', async () => {
    const { market } = await createScheduledMarket(t.db);
    await t.db.transaction((tx) =>
      recordMarketMakerOpenAttempt(tx, {
        marketId: market.id,
        reason: 'treasury_insufficient',
        holdReasons: ['treasury_insufficient'],
        recheckVersion: OPEN_RECHECK_VERSION,
        requiredCoin: 10_000n,
        availableCoin: 0n,
        liquidityVersion: 1,
      }),
    );
    const mine = eq(marketMakerOpenAttempts.marketId, market.id);
    const [written] = await t.db
      .update(marketMakerOpenAttempts)
      .set({ holdReasons: ['issue_review_required'], recheckVersion: 2 })
      .where(mine)
      .returning();
    expect(written).toMatchObject({ holdReasons: ['issue_review_required'], recheckVersion: 2 });
    await expect(t.db.delete(marketMakerOpenAttempts).where(mine)).rejects.toMatchObject({
      cause: { code: '42501' },
    });
  });

  describe('the reservation cache (market_maker_reservations_invalidate, #414)', () => {
    const save = (marketId: string, reservedWorstLossCoin = 77n) =>
      t.db
        .insert(reservations)
        .values({ marketId, reservedWorstLossCoin })
        .onConflictDoUpdate({ target: reservations.marketId, set: { reservedWorstLossCoin } });
    const read = async (marketId: string) =>
      (await t.db.select().from(reservations).where(eq(reservations.marketId, marketId)))[0]
        ?.reservedWorstLossCoin;
    async function funded() {
      const { id } = await createMarket(t.db);
      const userId = await fundMarketMakerFunds(t.db, id, 1_000n);
      return { marketId: id, userId };
    }

    it('allows exact 38-digit upserts, refusing invalid amounts, unknown markets, app DELETE and function access', async () => {
      const { id } = await createMarket(t.db);
      const large = 10n ** 38n - 1n;
      await save(id, 0n);
      await save(id, large);
      expect(await read(id)).toBe(large);
      await expect(save(id, -1n)).rejects.toMatchObject({ cause: { code: '23514' } });
      await expect(
        t.db.execute(sql`UPDATE market_maker_reservations SET reserved_worst_loss_coin='NaN'`),
      ).rejects.toMatchObject({ cause: { code: '23514' } });
      await expect(save(randomUUID())).rejects.toMatchObject({ cause: { code: '23503' } });
      await expect(t.db.delete(reservations)).rejects.toMatchObject({ cause: { code: '42501' } });
      const { rows } = await t.db.execute(sql`
        SELECT p.proowner::regrole::text AS owner, p.prosecdef AS definer, p.proconfig AS config,
               has_function_privilege(current_user, p.oid, 'EXECUTE') AS executable
        FROM pg_proc p WHERE p.oid = 'market_maker_reservations_invalidate()'::regprocedure`);
      expect(rows).toEqual([
        {
          owner: 'buddha_migrate',
          definer: true,
          config: ['search_path=pg_catalog, public, pg_temp'],
          executable: false,
        },
      ]);
      expect(await read(id)).toBe(large);
    });

    it('isolates the fund owner’s live order, partial fill and expiry from people and other markets', async () => {
      const a = await funded();
      const b = await funded();
      await save(a.marketId);
      await save(b.marketId);
      await createOrder(t.db, { marketId: a.marketId });
      await createOrder(t.db, { ...a, status: 'rejected' });
      expect(await read(a.marketId)).toBe(77n);
      const order = await createOrder(t.db, { ...a, qty: 3 });
      expect(await read(a.marketId)).toBeUndefined();
      await save(a.marketId);
      await t.db
        .update(orders)
        .set({ status: 'partially_filled', filledQty: 1, filledAmountCoin: 50n })
        .where(eq(orders.id, order.id));
      expect(await read(a.marketId)).toBeUndefined();
      await save(a.marketId);
      await t.db
        .update(orders)
        .set({ status: 'expired', endedAt: new Date() })
        .where(eq(orders.id, order.id));
      expect(await read(a.marketId)).toBeUndefined();
      expect(await read(b.marketId)).toBe(77n);
    });

    it('tracks the old and new owner of a position and its removal, ignoring human holdings', async () => {
      const a = await funded();
      const b = await funded();
      const human = (await createUser(t.db)).user.id;
      await save(a.marketId);
      await save(b.marketId);
      await createPosition(t.db, { marketId: a.marketId, userId: human, outcome: 'NO', qty: 2 });
      expect(await read(a.marketId)).toBe(77n);
      await createPosition(t.db, { ...a, outcome: 'YES', qty: 3 });
      expect(await read(a.marketId)).toBeUndefined();
      expect(await read(b.marketId)).toBe(77n);
      await save(a.marketId);
      await t.db
        .update(positions)
        .set({ marketId: b.marketId })
        .where(eq(positions.userId, a.userId));
      expect(await read(a.marketId)).toBeUndefined();
      expect(await read(b.marketId)).toBeUndefined();
      await save(b.marketId);
      await t.db.delete(positions).where(eq(positions.userId, a.userId));
      expect(await read(b.marketId)).toBeUndefined();
    });

    it('invalidates within the transaction, rolls back with the balance and keeps a later upsert through commit', async () => {
      const { marketId } = await funded();
      const ref = funds(marketId);
      await save(marketId);
      await expect(
        t.db.transaction(async (tx) => {
          await lockMarket(tx, marketId);
          await lockCoin(tx, ref, 10n);
          expect(await tx.select().from(reservations)).toEqual([]);
          throw new Error('roll back the lock');
        }),
      ).rejects.toThrow('roll back the lock');
      expect(await read(marketId)).toBe(77n);
      await t.db.transaction(async (tx) => {
        await lockMarket(tx, marketId);
        await lockCoin(tx, ref, 10n);
        await releaseCoin(tx, ref, 10n);
        await tx.insert(reservations).values({ marketId, reservedWorstLossCoin: 23n });
      });
      expect(await read(marketId)).toBe(23n);
    });

    it('drops the affected reservation on a capital allocation and a treasury correction', async () => {
      const a = await funded();
      const b = await funded();
      await save(a.marketId);
      await save(b.marketId);
      await fundMarketMakerFunds(t.db, a.marketId, 10n);
      expect(await read(a.marketId)).toBeUndefined();
      await save(a.marketId);
      await recordUnboundCorrectionForTest({
        from: funds(a.marketId),
        to: { kind: 'treasury' },
        amountCoin: 1n,
        refType: 'audit_failure',
        refId: randomUUID(),
        idempotencyKey: randomUUID(),
      });
      expect(await read(a.marketId)).toBeUndefined();
      expect(await read(b.marketId)).toBe(77n);
    });

    it('clears a terminal zero recall even without a balance change or ledger entry', async () => {
      const { id } = await createMarket(t.db, { status: 'cancelled' });
      await save(id);
      expect(
        await t.db.transaction((tx) => recallMarketMakerFunds(tx, { marketId: id })),
      ).toMatchObject({
        outcome: 'recalled',
        recall: { amountCoin: 0n, ledgerEntryId: null },
      });
      expect(await read(id)).toBeUndefined();
    });
  });

  describe('protection entries (market_maker_protection_events_guard, #417)', () => {
    const opened = async () => (await createOpenedMarket(t.db)).market.id;

    it('enforces the version, control generation, state, reason and its signal even for direct inserts', async () => {
      const candidate = entry(await opened());
      for (const bad of [
        { liquidityVersion: 2 },
        { controlGeneration: 2n },
        { state: sql`'normal'` },
        { reason: sql`'operator_stopped'` },
        { reason: 'cumulative_risk' as const },
        { signal: null },
      ]) {
        await expect(t.db.insert(events).values({ ...candidate, ...bad })).rejects.toMatchObject(
          invalid,
        );
      }
      expect(await t.db.select().from(events)).toEqual([]);
      await t.db.insert(events).values({ ...candidate, ...loss });
      await expect(t.db.update(events).set({ reason: 'directional_flow' })).rejects.toMatchObject({
        cause: { code: '42501' },
      });
      await expect(t.db.delete(events)).rejects.toMatchObject({ cause: { code: '42501' } });
      expect(await t.db.select().from(events)).toMatchObject([{ ...candidate, ...loss }]);
      const { rows } = await t.db.execute(sql`SELECT has_function_privilege(
        current_user, 'market_maker_protection_events_guard()', 'EXECUTE') AS executable`);
      expect(rows).toEqual([{ executable: false }]);
    });

    it('accepts only one entry, preserving the evidence through refresh, closure and recall', async () => {
      const marketId = await opened();
      const candidate = entry(marketId);
      const writes = await Promise.allSettled([
        t.db.insert(events).values(candidate),
        t.db.insert(events).values({ ...candidate, ...loss }),
      ]);
      expect(writes.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(writes.find((result) => result.status === 'rejected')).toMatchObject({
        reason: { cause: { code: '23505' } },
      });
      const history = await t.db.select().from(events);
      expect(history).toMatchObject([{ marketId, state: 'protected' }]);
      expect(typeof history[0]!.id).toBe('bigint');
      expect(history[0]!.createdAt).toBeInstanceOf(Date);
      await t.db.transaction((tx) => requestMarketMakerRefresh(tx, marketId));
      await passMarketClose(t.db, marketId);
      expect(await closeTestMarket(t.db, marketId)).toMatchObject({
        closed: true,
        status: 'cancelled',
      });
      expect(
        await t.db.transaction((tx) => recallMarketMakerFunds(tx, { marketId })),
      ).toMatchObject({
        outcome: 'recalled',
      });
      expect(await t.db.select().from(events)).toEqual(history);
    });

    it('takes the market lock and rejects an entry that waited through close', async () => {
      const marketId = await opened();
      await passMarketClose(t.db, marketId);
      let waiting!: Promise<unknown>;
      await t.db.transaction(async (gate) => {
        await lockMarket(gate, marketId);
        waiting = expect(
          t.db.insert(events).values(entry(marketId)).execute(),
        ).rejects.toMatchObject(invalid);
        await waitForLockWaiter(t.db.$client, 'protection entry before close');
        expect(await closeMarketAtClose(gate, marketId)).toMatchObject({ closed: true });
      });
      await waiting;
      expect(await t.db.select().from(events)).toEqual([]);
    });
  });
});
