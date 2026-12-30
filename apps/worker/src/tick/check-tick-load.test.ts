import { writeFileSync } from 'node:fs';
import { clockTimestamp, closeDb, createDb, type Db } from '@buddha/db';
import {
  connectTestDb,
  createOpenedMarket,
  createUser,
  decideMarketMakerSettings,
  hasTestDb,
  openOrderIntake,
  TEST_MARKET_MAKER_SETTINGS,
  testDbUrls,
  type TestDb,
} from '@buddha/db/test';
import { sql } from 'drizzle-orm';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { refreshMarketMaker } from '../jobs/market-maker.js';
import type { EnqueueMarketMaker } from '../market-maker-jobs.js';
import type { Publish } from '../realtime.js';
import {
  CHECK_TICK_INTERVAL_MS,
  CHECK_TICK_QUERY_TIMEOUT_MS,
  createCheckTick,
  type CheckTickCheck,
  type CheckTickReport,
} from './check-tick.js';
import { createCheckTickChecks } from './checks.js';
import { loadTickMarketSet } from './market-set.js';

/*
 * #416 AC2 (ADR-0234 결정 9): with as many markets as the bot can fund at once, each opened the real
 * way with C5's liquidity version (A 10,000, L 4,000, b 100, 20 contracts, 안전 간격 1 — ADR-0171) and
 * quoted once by the worker's own cycle, so every market has its runtime, its allocation and its
 * resting bot orders — one tick (the set's reads and the checks) finishes within a second. TICKS
 * ticks run back to back with a read-only check of the set alone, then with the registered checks
 * (#424, #419, #421, #425) — on a pool built as main.ts builds the tick's. CHECK_TICK_LOAD_REPORT (a
 * file path; vitest run directly — turbo's strict env drops it) writes the measurement there.
 * CHECK_TICK_RENEWAL_PROFILE=1 adds a one-minute window at the real cadence for #425, including
 * actual writes by table.
 */
const MARKETS = TEST_MARKET_MAKER_SETTINGS.maxFundedMarkets;
const TICKS = 200;
/** The plan's timing (#424, #425, #426). */
const TIMING = { ttlSeconds: 10, renewSeconds: 5, recalcBatchMs: 250 };
const SETTINGS = {
  budgetCoin: 10_000n,
  maxLossCoin: 4_000n,
  b: 100,
  quantity: 20,
  safetyTicks: 1,
};
const logger = pino({ level: 'silent' });

const percentile = (sorted: readonly number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;

/** Count real table writes including trigger effects, excluding the fixture setup.
 * Flush each pooled session's pending statistics without resetting shared counters.
 * connectTestDb holds the test database's per-file lock throughout both windows. */
async function writes(t: TestDb, tickDb: Db) {
  for (const db of [t.db, tickDb]) {
    await Promise.all(
      Array.from({ length: db.$client.totalCount }, () =>
        db.execute(sql`SELECT pg_stat_force_next_flush()`),
      ),
    );
  }
  const { rows } = await t.asOwner<{
    relname: string;
    inserted: number;
    updated: number;
    deleted: number;
  }>(`
    SELECT relname, n_tup_ins::int AS inserted, n_tup_upd::int AS updated, n_tup_del::int AS deleted
    FROM pg_stat_user_tables WHERE schemaname='public' ORDER BY relname
  `);
  return new Map(rows.map((row) => [row.relname, row]));
}

function writeDelta(
  before: Awaited<ReturnType<typeof writes>>,
  after: Awaited<ReturnType<typeof writes>>,
) {
  const tables: Record<string, { inserted: number; updated: number; deleted: number }> = {};
  let total = 0;
  for (const [name, row] of after) {
    const first = before.get(name)!;
    const inserted = row.inserted - first.inserted;
    const updated = row.updated - first.updated;
    const deleted = row.deleted - first.deleted;
    if (!inserted && !updated && !deleted) continue;
    tables[name] = { inserted, updated, deleted };
    total += inserted + updated + deleted;
  }
  return { total, tables };
}

describe.skipIf(!hasTestDb())(
  'the check tick with every market the bot can fund (#416 AC2)',
  () => {
    let t: TestDb;
    let tickDb: Db;
    const setupMs = { open: 0, quote: 0 };
    beforeAll(async () => {
      t = await connectTestDb();
      await t.reset();
      const adminId = (await createUser(t.db, { role: 'admin' })).user.id;
      await openOrderIntake(t.db, { adminId });
      await decideMarketMakerSettings(t.db, adminId, TIMING);
      const ids: string[] = [];
      let started = performance.now();
      for (let i = 0; i < MARKETS; i++)
        ids.push((await createOpenedMarket(t.db, { liquiditySettings: SETTINGS })).market.id);
      setupMs.open = performance.now() - started;
      const publish = vi.fn<Publish>().mockResolvedValue(undefined);
      const enqueue = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
      started = performance.now();
      for (const id of ids) await refreshMarketMaker(t.db, id, publish, enqueue, logger);
      setupMs.quote = performance.now() - started;
      const urls = testDbUrls()!;
      tickDb = createDb(urls.appUrl, {
        max: 2,
        applicationName: 'buddha-worker-tick',
        queryTimeoutMs: CHECK_TICK_QUERY_TIMEOUT_MS,
      });
    }, 60_000);
    const measured: Record<string, unknown> = { markets: MARKETS, ticks: TICKS, setupMs };
    afterAll(async () => {
      if (process.env.CHECK_TICK_LOAD_REPORT)
        writeFileSync(process.env.CHECK_TICK_LOAD_REPORT, `${JSON.stringify(measured, null, 2)}\n`);
      if (tickDb) await closeDb(tickDb);
      await t?.close();
    });

    /** TICKS back to back for CI, or a minute of one-second ticks for #425. */
    async function measure(checks: CheckTickCheck[], minute = false) {
      const lease = { acquire: () => Promise.resolve(true), release: () => Promise.resolve() };
      const tick = createCheckTick({ checks, db: tickDb, lease, logger });
      const reports: CheckTickReport[] = [];
      const dbDurations: number[] = [];
      const waitUntil = async (at: number) => {
        const ms = at - performance.now();
        if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
      };
      const start = performance.now();
      for (let i = 0; i < (minute ? 60 : TICKS); i++) {
        if (minute) await waitUntil(start + i * CHECK_TICK_INTERVAL_MS);
        // DB-clock measurements bracket the tick and include the observer round trip.
        // durationMs below is the worker's own monotonic measurement of the same tick.
        const before = minute ? await clockTimestamp(t.db) : null;
        reports.push(await tick.runOnce());
        if (before) dbDurations.push((await clockTimestamp(t.db)).getTime() - before.getTime());
      }
      if (minute) await waitUntil(start + 60_000);
      expect(reports.every((r) => r.kind === 'ran')).toBe(true);
      expect(reports.every((r) => r.checks.every((c) => c.outcome === 'ok'))).toBe(true);
      expect(reports.every((r) => r.markets === MARKETS)).toBe(true);
      const durations = reports.map((r) => r.durationMs).sort((a, b) => a - b);
      const loads = reports.map((r) => r.loadMs!).sort((a, b) => a - b);
      const stats = (sorted: number[]) => ({
        p50: Math.round(percentile(sorted, 50) * 10) / 10,
        p95: Math.round(percentile(sorted, 95) * 10) / 10,
        max: Math.round(sorted.at(-1)! * 10) / 10,
      });
      const result = {
        botOrders: reports[0]!.botOrders,
        durationMs: stats(durations),
        dbDurationMs: minute ? stats(dbDurations.sort((a, b) => a - b)) : undefined,
        loadMs: stats(loads),
        renewalMs: checks.some((c) => c.name === 'bot-order-renewal')
          ? stats(
              reports
                .map((r) => r.checks.find((c) => c.name === 'bot-order-renewal')!.ms)
                .sort((a, b) => a - b),
            )
          : undefined,
      };
      // #416 AC2: one tick within the second, by its p95. The slowest is recorded, not asserted: a
      // shared CI runner's one stall must not fail the job — skipping a second is the design.
      expect(percentile(durations, 95)).toBeLessThan(CHECK_TICK_INTERVAL_MS);
      return result;
    }

    // Representative check of the market set alone, without an order read.
    let seen = 0;
    const marketsCheck: CheckTickCheck = {
      name: 'markets',
      run: ({ markets, now }) => {
        seen = markets.filter((m) => m.closeAt > now && m.runtime.desiredEnabled).length;
        return Promise.resolve();
      },
    };

    it('finishes each tick within a second with the set alone, and records its p95', async () => {
      measured.set = await measure([marketsCheck]);
      expect(seen).toBe(MARKETS);
    }, 300_000);

    it('and with the registered checks, which renew the quotes in place (#424, #419, #421, #425)', async () => {
      const publish = vi.fn<Publish>().mockResolvedValue(undefined);
      const enqueueMarketMaker = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
      const checks = createCheckTickChecks({ publish, enqueueMarketMaker });
      const result = await measure([marketsCheck, ...checks]);
      measured.setWithBotOrders = result;
      // The opening quotes put resting bids on both outcomes.
      expect(result.botOrders).toBeGreaterThanOrEqual(MARKETS * 2);
      expect(publish).not.toHaveBeenCalled();
      expect(enqueueMarketMaker).not.toHaveBeenCalled();
    }, 300_000);

    it.runIf(process.env.CHECK_TICK_RENEWAL_PROFILE === '1')(
      'profiles a full minute of renewals (#425)',
      async () => {
        const publish = vi.fn<Publish>().mockResolvedValue(undefined);
        const enqueueMarketMaker = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
        const checks = createCheckTickChecks({ publish, enqueueMarketMaker });
        const orders = async () =>
          (await loadTickMarketSet(tickDb, { botOrders: true })).markets.flatMap(
            (market) => market.botOrders ?? [],
          );
        const timed = await orders();
        const before = await writes(t, tickDb);
        const start = await clockTimestamp(t.db);
        const result = await measure([...checks], true);
        const elapsedMs = (await clockTimestamp(t.db)).getTime() - start.getTime();
        const changes = writeDelta(before, await writes(t, tickDb));
        const deadlines = new Map((await orders()).map((order) => [order.id, order.expiresAt]));
        expect(deadlines.size).toBe(timed.length);
        for (const order of timed)
          expect(deadlines.get(order.id)?.getTime()).toBeGreaterThan(order.expiresAt.getTime());
        expect(changes.tables.market_maker_runs).toBeUndefined();
        expect(changes.tables.orders?.updated).toBeGreaterThanOrEqual(timed.length);
        expect(publish).not.toHaveBeenCalled();
        expect(enqueueMarketMaker).not.toHaveBeenCalled();
        measured.renewalMinute = {
          ...result,
          ticks: 60,
          elapsedMs,
          timedOrders: timed.length,
          writes: changes,
          rowsPerMinute: Math.round(((changes.total * 60_000) / elapsedMs) * 10) / 10,
          settings: TIMING,
        };
      },
      120_000,
    );
  },
);
