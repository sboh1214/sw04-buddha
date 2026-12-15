import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { lockCoin, releaseCoin } from './ledger.js';
import { recallMarketMakerFunds } from './market-maker-recall.js';
import { marketMakerReservations as reservations, orders, positions } from './schema/index.js';
import {
  createMarket,
  createMarketMakerAccount,
  createOpenedMarket,
  createPosition,
  createUser,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { fundMarketMakerFunds, recordLegacyCorrectionForTest } from './test/ledger.js';
import { createOrder } from './test/orders.js';
import { lockMarket } from './tx-helpers.js';

const migration = readFileSync(
  new URL('../drizzle/0115_market_maker_reservations.sql', import.meta.url),
  'utf8',
).split('--> statement-breakpoint');
const funds = (marketId: string) => ({ kind: 'market_maker_funds' as const, marketId });

describe.skipIf(!hasTestDb())('0115 market maker reservation cache (#414)', () => {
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

  it('upgrades a populated database without guessing reservations or rewriting source rows', async () => {
    const { market } = await createOpenedMarket(t.db);
    const bot = await createMarketMakerAccount(t.db);
    await createOrder(t.db, { marketId: market.id, userId: bot });
    await createPosition(t.db, { marketId: market.id, userId: bot, outcome: 'YES', qty: 1 });
    const source =
      [
        'markets',
        'orders',
        'positions',
        'balances',
        'ledger_entries',
        'market_maker_allocations',
        'market_maker_runtime',
        'release_settings',
      ]
        .map(
          (table) =>
            `SELECT '${table}' AS source, r.xmin::text, to_jsonb(r) AS row FROM ${table} r`,
        )
        .join(' UNION ALL ') + ' ORDER BY 1, 3';
    // Rebuild 0114 and run the production statements as the migration owner.
    // The harness keeps these calls on one connection. Always undo the DDL.
    await t.asOwner('BEGIN');
    try {
      await t.asOwner('DROP FUNCTION market_maker_reservations_invalidate() CASCADE');
      await t.asOwner('DROP TABLE market_maker_reservations');
      const before = (await t.asOwner(source)).rows;
      for (const statement of migration) await t.asOwner(statement);
      expect((await t.asOwner('SELECT * FROM market_maker_reservations')).rows).toEqual([]);
      expect((await t.asOwner(source)).rows).toEqual(before);
    } finally {
      await t.asOwner('ROLLBACK');
    }
  });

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
    await recordLegacyCorrectionForTest({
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
