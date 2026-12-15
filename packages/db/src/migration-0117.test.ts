import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closeMarketAtClose } from './market-close.js';
import { recallMarketMakerFunds } from './market-maker-recall.js';
import { requestMarketMakerRefresh } from './market-maker-runtime.js';
import { marketMakerProtectionEvents as events } from './schema/index.js';
import { createOpenedMarket } from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { closeTestMarket, passMarketClose } from './test/orders.js';
import { waitForLockWaiter } from './test/wait.js';
import { lockMarket } from './tx-helpers.js';

const migration = readFileSync(
  new URL('../drizzle/0117_market_maker_protection_events.sql', import.meta.url),
  'utf8',
).split('--> statement-breakpoint');
const entry = (marketId: string) => ({
  marketId,
  state: 'protected' as const,
  reason: 'directional_flow' as const,
  liquidityVersion: 1,
  controlGeneration: 1n,
});
const invalid = { cause: { code: '23514' } };

describe.skipIf(!hasTestDb())('0117 market maker protection (#417)', () => {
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
  const opened = async (m15Rules = true) =>
    (await createOpenedMarket(t.db, { m15Rules })).market.id;

  it('adds an empty history without rewriting live markets or their runtime', async () => {
    await opened(false);
    await opened(true);
    const snapshot = `SELECT m.id, m.xmin::text, to_jsonb(m) AS market,
      r.xmin::text AS runtime_xmin, to_jsonb(r) AS runtime,
      v.xmin::text AS version_xmin, to_jsonb(v) AS version
      FROM markets m JOIN market_maker_runtime r ON r.market_id=m.id
      JOIN market_liquidity_versions v ON v.market_id=m.id ORDER BY m.id, v.version`;
    await t.asOwner('BEGIN');
    try {
      // 0120 references the protection history. Recreate the earlier schema
      // inside this rollback-only migration test without dropping other objects.
      await t.asOwner('DROP TABLE market_maker_trial_observations');
      await t.asOwner('DROP TABLE market_maker_protection_events');
      await t.asOwner('DROP FUNCTION market_maker_protection_events_guard()');
      const before = (await t.asOwner(snapshot)).rows;
      expect(before).toHaveLength(2);
      for (const statement of migration) await t.asOwner(statement);
      expect((await t.asOwner('SELECT * FROM market_maker_protection_events')).rows).toEqual([]);
      expect((await t.asOwner(snapshot)).rows).toEqual(before);
    } finally {
      await t.asOwner('ROLLBACK');
    }
  });

  it('enforces the marker, version, control generation, state and reason even for direct inserts', async () => {
    const old = await opened(false);
    await expect(t.db.insert(events).values(entry(old))).rejects.toMatchObject(invalid);
    const candidate = entry(await opened());
    for (const bad of [
      { liquidityVersion: 2 },
      { controlGeneration: 2n },
      { state: sql`'normal'` },
      { reason: sql`'operator_stopped'` },
    ]) {
      await expect(t.db.insert(events).values({ ...candidate, ...bad })).rejects.toMatchObject(
        invalid,
      );
    }
    expect(await t.db.select().from(events)).toEqual([]);
    await t.db.insert(events).values({ ...candidate, reason: 'cumulative_risk' });
    await expect(t.db.update(events).set({ reason: 'directional_flow' })).rejects.toMatchObject({
      cause: { code: '42501' },
    });
    await expect(t.db.delete(events)).rejects.toMatchObject({ cause: { code: '42501' } });
    expect(await t.db.select().from(events)).toMatchObject([
      { ...candidate, reason: 'cumulative_risk' },
    ]);
    const { rows } = await t.db.execute(sql`SELECT has_function_privilege(
      current_user, 'market_maker_protection_events_guard()', 'EXECUTE') AS executable`);
    expect(rows).toEqual([{ executable: false }]);
  });

  it('accepts only one entry, preserving the evidence through refresh, closure and recall', async () => {
    const marketId = await opened();
    const candidate = entry(marketId);
    const writes = await Promise.allSettled([
      t.db.insert(events).values(candidate),
      t.db.insert(events).values({ ...candidate, reason: 'cumulative_risk' }),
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
    expect(await t.db.transaction((tx) => recallMarketMakerFunds(tx, { marketId }))).toMatchObject({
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
      waiting = expect(t.db.insert(events).values(entry(marketId)).execute()).rejects.toMatchObject(
        invalid,
      );
      await waitForLockWaiter(t.db.$client, 'protection entry before close');
      expect(await closeMarketAtClose(gate, marketId)).toMatchObject({ closed: true });
    });
    await waiting;
    expect(await t.db.select().from(events)).toEqual([]);
  });
});
