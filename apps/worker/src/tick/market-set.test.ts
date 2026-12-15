import { closeDb, createDb, schema, type Db } from '@buddha/db';
import {
  closeTestMarket,
  connectTestDb,
  createMarket,
  createMarketPause,
  createOpenedMarket,
  createScheduledMarket,
  createUser,
  hasTestDb,
  openOrderIntake,
  passMarketClose,
  placeTestOrder,
  testDbUrls,
  tradeOnce,
  type TestDb,
} from '@buddha/db/test';
import { inArray, sql } from 'drizzle-orm';
import { pino } from 'pino';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { refreshMarketMaker } from '../jobs/market-maker.js';
import type { EnqueueMarketMaker } from '../market-maker-jobs.js';
import type { Publish } from '../realtime.js';
import {
  CHECK_TICK_INTERVAL_MS,
  CHECK_TICK_QUERY_TIMEOUT_MS,
  createCheckTick,
  type CheckTickContext,
  type CheckTickReport,
} from './check-tick.js';
import { loadTickMarketSet } from './market-set.js';

const logger = pino({ level: 'silent' });
const settings = {
  budgetCoin: 10_000n,
  maxLossCoin: 4_000n,
  b: 100,
  levels: 5,
  quantity: 20,
  safetyTicks: 1,
};
const publish = vi.fn<Publish>().mockResolvedValue(undefined);
const enqueue = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
const lease = { acquire: () => Promise.resolve(true), release: () => Promise.resolve() };

/** A pool built as main.ts builds the tick's, optionally on sessions that refuse every write. */
function tickPool(readOnlySessions = false): Db {
  const url = new URL(testDbUrls()!.appUrl);
  if (readOnlySessions) url.searchParams.set('options', '-c default_transaction_read_only=on');
  return createDb(url.toString(), {
    max: 2,
    applicationName: 'buddha-worker-tick',
    queryTimeoutMs: CHECK_TICK_QUERY_TIMEOUT_MS,
  });
}

describe.skipIf(!hasTestDb())('the check tick over the test database (#416)', () => {
  let t: TestDb;
  let pools: Db[] = [];
  const pool = (readOnlySessions = false) => {
    const db = tickPool(readOnlySessions);
    pools.push(db);
    return db;
  };
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
    const adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    await openOrderIntake(t.db, { adminId });
  });
  afterEach(async () => {
    await Promise.all(pools.map((db) => closeDb(db)));
    pools = [];
  });

  describe('loadTickMarketSet', () => {
    it('is every open or paused market with a bot, its runtime and its 표시 — no other', async () => {
      const plain = (await createOpenedMarket(t.db, { liquiditySettings: settings })).market;
      const marked = (
        await createOpenedMarket(t.db, { liquiditySettings: settings, m15Rules: true })
      ).market;
      const paused = (await createOpenedMarket(t.db, { liquiditySettings: settings })).market;
      await createMarketPause(t.db, { marketId: paused.id });
      // Not in it: a closed and a cancelled market with a bot (a member's fill makes the close
      // CLOSED, none makes it CANCELLED — #20), a scheduled one (no runtime yet), an open one
      // without a bot.
      const closed = (await createOpenedMarket(t.db, { liquiditySettings: settings })).market;
      await tradeOnce(t.db, closed.id);
      const cancelled = (await createOpenedMarket(t.db, { liquiditySettings: settings })).market;
      for (const id of [closed.id, cancelled.id]) await passMarketClose(t.db, id);
      expect(await closeTestMarket(t.db, closed.id)).toMatchObject({ status: 'closed' });
      expect(await closeTestMarket(t.db, cancelled.id)).toMatchObject({ status: 'cancelled' });
      const ended = await t.db
        .select({ id: schema.marketMakerRuntime.marketId })
        .from(schema.marketMakerRuntime)
        .where(inArray(schema.marketMakerRuntime.marketId, [closed.id, cancelled.id]));
      expect(ended).toHaveLength(2);
      await createScheduledMarket(t.db, {
        liquiditySettings: settings,
        scheduledOpenAt: new Date(Date.now() + 3_600_000),
      });
      await createMarket(t.db, { status: 'open' });

      const before = Date.now();
      const loaded = await loadTickMarketSet(pool(), { botOrders: false });
      expect(loaded.now.getTime()).toBeGreaterThanOrEqual(before - 5_000);
      expect(loaded.botOrderCount).toBe(0);
      const expected = [plain, marked, paused].sort((a, b) => a.id.localeCompare(b.id));
      expect(loaded.markets.map((m) => m.id)).toEqual(expected.map((m) => m.id));
      const byId = new Map(loaded.markets.map((m) => [m.id, m]));
      expect(byId.get(plain.id)).toEqual({
        id: plain.id,
        status: 'open',
        closeAt: plain.closeAt,
        m15Rules: false,
        runtime: {
          desiredEnabled: true,
          state: expect.any(String) as string,
          generation: 1n,
          completedGeneration: 0n,
          lastAttemptAt: null,
          lastConfigVersion: 1,
        },
      });
      expect(byId.get(marked.id)?.m15Rules).toBe(true);
      expect(byId.get(paused.id)?.status).toBe('paused');
      expect(loaded.markets.every((m) => m.botOrders === undefined)).toBe(true);
    });

    it('loads the bot’s live orders when asked — not a member’s, not an ended one', async () => {
      const quoted = (await createOpenedMarket(t.db, { liquiditySettings: settings })).market;
      const quiet = (await createOpenedMarket(t.db, { liquiditySettings: settings })).market;
      await refreshMarketMaker(t.db, quoted.id, publish, enqueue, logger);
      const member = (await createUser(t.db, { balanceCoin: 10_000n })).user.id;
      const resting = await placeTestOrder(t.db, {
        marketId: quoted.id,
        ownerId: member,
        outcome: 'YES',
        limitPriceCoin: 2,
        qty: 1,
      });
      expect(resting).toMatchObject({ kind: 'placed', order: { status: 'open' } });
      const live = await t.db
        .select({ id: schema.orders.id, status: schema.orders.status })
        .from(schema.orders)
        .where(
          sql`${schema.orders.marketId} = ${quoted.id} AND ${schema.orders.userId} <> ${member}
            AND ${schema.orders.status} IN ('open', 'partially_filled')`,
        )
        .orderBy(schema.orders.arrivalSeq);
      expect(live.length).toBeGreaterThanOrEqual(2);

      const loaded = await loadTickMarketSet(pool(), { botOrders: true });
      const orders = loaded.markets.find((m) => m.id === quoted.id)?.botOrders;
      expect(orders?.map((o) => o.id)).toEqual(live.map((o) => o.id));
      expect(orders?.every((o) => o.marketId === quoted.id && o.side === 'buy')).toBe(true);
      expect(orders?.every((o) => o.expiresAt === null)).toBe(true);
      expect(loaded.markets.find((m) => m.id === quiet.id)?.botOrders).toEqual([]);
      expect(loaded.botOrderCount).toBe(live.length);

      // A market that closes (here CANCELLED — no member's fill) takes its bot orders with it:
      // they end 만료 (ADR-0115).
      await passMarketClose(t.db, quoted.id);
      await closeTestMarket(t.db, quoted.id);
      const after = await loadTickMarketSet(pool(), { botOrders: true });
      expect(after.markets.map((m) => m.id)).toEqual([quiet.id]);
      expect(after.botOrderCount).toBe(0);
    });
  });

  it('with no registered check opens no database connection at all (AC3)', async () => {
    await createOpenedMarket(t.db, { liquiditySettings: settings });
    const db = pool();
    const reports: CheckTickReport[] = [];
    const tick = createCheckTick({ checks: [], db, logger, onTick: (r) => reports.push(r) });
    for (let i = 0; i < 5; i++) await tick.runOnce();
    tick.start();
    await new Promise((resolve) => setTimeout(resolve, 2_200));
    await tick.stop();
    expect(reports.length).toBeGreaterThanOrEqual(7);
    expect(reports.every((r) => r.kind === 'idle')).toBe(true);
    // node-postgres connects on first use: the pool never made one.
    expect(db.$client.totalCount).toBe(0);
  });

  it('reads only: on sessions where Postgres refuses every write, every tick runs (AC3)', async () => {
    const market = (await createOpenedMarket(t.db, { liquiditySettings: settings })).market;
    await refreshMarketMaker(t.db, market.id, publish, enqueue, logger);
    const seen: CheckTickContext[] = [];
    const tick = createCheckTick({
      checks: [
        { name: 'reader', botOrders: true, run: (c) => Promise.resolve(void seen.push(c)) },
        {
          // The premise: a write on these sessions is refused, so the tick's own reads are not.
          name: 'writer',
          run: async ({ db }) => {
            await db.execute(sql`CREATE TEMPORARY TABLE tick_write_probe (id int)`);
          },
        },
      ],
      db: pool(true),
      lease,
      logger,
    });
    const reports: CheckTickReport[] = [];
    for (let i = 0; i < 3; i++) reports.push(await tick.runOnce());
    expect(reports.map((r) => r.kind)).toEqual(['ran', 'ran', 'ran']);
    expect(reports.map((r) => r.checks.map((c) => c.outcome))).toEqual(
      Array(3).fill(['ok', 'failed']),
    );
    expect(seen.map((c) => c.markets.map((m) => m.id))).toEqual(Array(3).fill([market.id]));
    expect(seen[0]!.markets[0]!.botOrders?.length).toBeGreaterThanOrEqual(2);
  });

  it('ticks on whole seconds of the real clock, every skipped one accounted for', async () => {
    await createOpenedMarket(t.db, { liquiditySettings: settings });
    const reports: CheckTickReport[] = [];
    // The count as each tick reports, its own skipped seconds included (counted with it): they show
    // in the gap to the next tick, so the count at a report is the gaps up to the next one; the
    // last tick's own show in no gap.
    const skippedAt: number[] = [];
    const tick = createCheckTick({
      checks: [{ name: 'noop', run: () => Promise.resolve() }],
      db: pool(),
      lease,
      logger,
      onTick: (r) => {
        reports.push(r);
        skippedAt.push(tick.status().skippedTicks);
      },
    });
    tick.start();
    await new Promise((resolve) => setTimeout(resolve, 3_500));
    await tick.stop();
    expect(reports.length).toBeGreaterThanOrEqual(2);
    // A stalled runner may skip a second (the designed behaviour), never two ticks for one: each
    // gap is a whole number of seconds, and the ones beyond the first are the skipped ticks.
    let skipped = 0;
    for (const [i, report] of reports.entries()) {
      expect(report.kind).toBe('ran');
      expect(report.markets).toBe(1);
      expect(report.scheduledAt % CHECK_TICK_INTERVAL_MS).toBe(0);
      if (i === 0) continue;
      const gap = report.scheduledAt - reports[i - 1]!.scheduledAt;
      expect(gap).toBeGreaterThanOrEqual(CHECK_TICK_INTERVAL_MS);
      skipped += gap / CHECK_TICK_INTERVAL_MS - 1;
      expect(skippedAt[i - 1]).toBe(skipped);
    }
    // Nothing is counted after the last report.
    expect(tick.status().skippedTicks).toBe(skippedAt.at(-1));
  });
});
