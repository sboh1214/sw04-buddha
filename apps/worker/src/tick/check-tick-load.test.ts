import { writeFileSync } from 'node:fs';
import { clockTimestamp, closeDb, createDb, type Db } from '@buddha/db';
import {
  closeTestMarket,
  connectTestDb,
  createOpenedMarket,
  createUser,
  fundTestTreasury,
  hasTestDb,
  openOrderIntake,
  passMarketClose,
  setReleaseSetting,
  testDbUrls,
  type TestDb,
} from '@buddha/db/test';
import {
  BOT_ORDER_RENEW_SECONDS_SETTING,
  BOT_ORDER_TTL_SECONDS_SETTING,
  RECALC_BATCH_MS_SETTING,
} from '@buddha/shared';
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
 * #416 AC2 (ADR-0234 결정 9): on test data shaped like production — 547 OPEN markets (ADR-0214),
 * each opened the real way with C5's liquidity version (A 10,000, L 4,000, b 100, 5 levels of 20,
 * 안전 간격 1 — ADR-0171) and the risk stages' 70%·90%·50% as test values, and quoted once by the
 * worker's own cycle, so every market has its runtime, its allocation and its resting bot orders —
 * one tick (the set's reads and the checks) finishes within a second. TICKS ticks run back to back
 * with a read-only check of the set alone, then with the registered checks (#424, #419, #421, #425) — on a
 * pool built as main.ts builds the tick's. About 25 seconds here, most of it the openings, so it
 * runs in CI with the rest. CHECK_TICK_LOAD_REPORT (a file path; vitest run directly — turbo's
 * strict env drops it) writes the measurement there. CHECK_TICK_RENEWAL_PROFILE=1 adds two
 * one-minute windows at the real cadence for #425, including actual writes by table.
 */
const MARKETS = 547;
const TICKS = 200;
const TIMED_MARKETS = 3;
const PROFILE_SETTINGS = [
  [BOT_ORDER_TTL_SECONDS_SETTING.key, 10],
  [BOT_ORDER_RENEW_SECONDS_SETTING.key, 5],
  [RECALC_BATCH_MS_SETTING.key, 250],
] as const;
const SETTINGS = {
  budgetCoin: 10_000n,
  maxLossCoin: 4_000n,
  b: 100,
  levels: 5,
  quantity: 20,
  safetyTicks: 1,
};
const logger = pino({ level: 'silent' });

/** Runs `task` over `items`, `width` at a time. */
async function inParallel<T>(items: readonly T[], width: number, task: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: width }, async () => {
      while (next < items.length) await task(items[next++]!);
    }),
  );
}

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

describe.skipIf(!hasTestDb())('the check tick at 547 markets (#416 AC2)', () => {
  let t: TestDb;
  let tickDb: Db;
  let adminId: string;
  const setupMs = { open: 0, quote: 0 };
  beforeAll(async () => {
    t = await connectTestDb();
    await t.reset();
    adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    await openOrderIntake(t.db, { adminId });
    for (const [key, value] of [
      ['market_maker.reduce_at_bp', 7000],
      ['market_maker.halt_at_bp', 9000],
      ['market_maker.reduce_ratio_bp', 5000],
    ] as const)
      await setReleaseSetting(t.db, { adminId, key, value, status: 'test' });
    // The first opening makes the 운영 마켓메이커 account and the treasury; the rest share them,
    // funded at once so that openings side by side never find it short.
    const first = (await createOpenedMarket(t.db, { liquiditySettings: SETTINGS })).market.id;
    await fundTestTreasury(t.db, SETTINGS.budgetCoin * BigInt(MARKETS));
    const ids = [first];
    let started = performance.now();
    await inParallel(
      Array.from({ length: MARKETS - 1 }, (_, i) => i),
      4,
      async () => {
        ids.push((await createOpenedMarket(t.db, { liquiditySettings: SETTINGS })).market.id);
      },
    );
    setupMs.open = performance.now() - started;
    const publish = vi.fn<Publish>().mockResolvedValue(undefined);
    const enqueue = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
    started = performance.now();
    await inParallel(ids, 4, async (marketId) => {
      await refreshMarketMaker(t.db, marketId, publish, enqueue, logger);
    });
    setupMs.quote = performance.now() - started;
    const urls = testDbUrls()!;
    tickDb = createDb(urls.appUrl, {
      max: 2,
      applicationName: 'buddha-worker-tick',
      queryTimeoutMs: CHECK_TICK_QUERY_TIMEOUT_MS,
    });
  }, 900_000);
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

  it('and with the registered checks on 547 unmarked markets (#424, #419, #421, #425)', async () => {
    const publish = vi.fn<Publish>().mockResolvedValue(undefined);
    const enqueueMarketMaker = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
    const checks = createCheckTickChecks({ publish, enqueueMarketMaker });
    const result = await measure([marketsCheck, ...checks]);
    measured.setWithBotOrders = result;
    // C5's five levels a side: the opening quotes put resting bids on both outcomes.
    expect(result.botOrders).toBeGreaterThanOrEqual(MARKETS * 2);
    expect(publish).not.toHaveBeenCalled();
    expect(enqueueMarketMaker).not.toHaveBeenCalled();
  }, 300_000);

  it.runIf(process.env.CHECK_TICK_RENEWAL_PROFILE === '1')(
    'profiles a full minute of 547 legacy markets and another with three timed makers (#425)',
    async () => {
      const publish = vi.fn<Publish>().mockResolvedValue(undefined);
      const enqueueMarketMaker = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
      const checks = createCheckTickChecks({ publish, enqueueMarketMaker });
      async function profile(expectedMarked: number) {
        const { markets } = await loadTickMarketSet(tickDb, { botOrders: true });
        const marked = markets.filter((m) => m.m15Rules);
        expect(marked).toHaveLength(expectedMarked);
        const timed = marked.flatMap((m) => m.botOrders ?? []);
        expect(timed.every((o) => o.expiresAt !== null)).toBe(true);
        expect(timed.length).toBeGreaterThanOrEqual(expectedMarked * 2);
        const before = await writes(t, tickDb);
        const start = await clockTimestamp(t.db);
        const result = await measure([...checks], true);
        const elapsedMs = (await clockTimestamp(t.db)).getTime() - start.getTime();
        const changes = writeDelta(before, await writes(t, tickDb));
        const end = await loadTickMarketSet(tickDb, { botOrders: true });
        expect(end.botOrderCount).toBe(result.botOrders);
        const deadlines = new Map(
          end.markets.flatMap((m) => m.botOrders ?? []).map((o) => [o.id, o.expiresAt]),
        );
        for (const order of timed) {
          expect(deadlines.get(order.id)?.getTime()).toBeGreaterThan(order.expiresAt!.getTime());
        }
        expect(changes.tables.market_maker_runs).toBeUndefined();
        expect(publish).not.toHaveBeenCalled();
        expect(enqueueMarketMaker).not.toHaveBeenCalled();
        return {
          ...result,
          ticks: 60,
          elapsedMs,
          markedMarkets: marked.length,
          timedOrders: timed.length,
          writes: changes,
          rowsPerMinute: Math.round(((changes.total * 60_000) / elapsedMs) * 10) / 10,
        };
      }
      const legacy = await profile(0);
      measured.legacyMinute = legacy;
      expect(legacy.writes.total).toBe(0);
      // Retire three untraded fixtures, then open three marked replacements through
      // the normal paths. The active set and C5 liquidity stay the same size.
      const { markets } = await loadTickMarketSet(tickDb, { botOrders: false });
      for (const { id } of markets.slice(0, TIMED_MARKETS)) {
        await passMarketClose(t.db, id);
        expect(await closeTestMarket(t.db, id)).toMatchObject({ status: 'cancelled' });
      }
      for (const [key, value] of PROFILE_SETTINGS)
        await setReleaseSetting(t.db, { adminId, key, value, status: 'approved' });
      await fundTestTreasury(t.db, SETTINGS.budgetCoin * BigInt(TIMED_MARKETS));
      for (let i = 0; i < TIMED_MARKETS; i++) {
        const { market } = await createOpenedMarket(t.db, {
          m15Rules: true,
          liquiditySettings: SETTINGS,
        });
        await refreshMarketMaker(t.db, market.id, publish, enqueueMarketMaker, logger);
      }
      publish.mockClear();
      enqueueMarketMaker.mockClear();
      const equipped = await profile(TIMED_MARKETS);
      measured.renewalMinute = { ...equipped, settings: Object.fromEntries(PROFILE_SETTINGS) };
      expect(equipped.botOrders).toBe(legacy.botOrders);
      expect(equipped.writes.tables.orders?.updated).toBeGreaterThanOrEqual(equipped.timedOrders);
    },
    300_000,
  );
});
