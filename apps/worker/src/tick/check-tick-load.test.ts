import { writeFileSync } from 'node:fs';
import { closeDb, createDb, type Db } from '@buddha/db';
import {
  connectTestDb,
  createOpenedMarket,
  createUser,
  fundTestTreasury,
  hasTestDb,
  openOrderIntake,
  setReleaseSetting,
  testDbUrls,
  type TestDb,
} from '@buddha/db/test';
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

/*
 * #416 AC2 (ADR-0234 결정 9): on test data shaped like production — 547 OPEN markets (ADR-0214),
 * each opened the real way with C5's liquidity version (A 10,000, L 4,000, b 100, 5 levels of 20,
 * 안전 간격 1 — ADR-0171) and the risk stages' 70%·90%·50% as test values, and quoted once by the
 * worker's own cycle, so every market has its runtime, its allocation and its resting bot orders —
 * one tick (the set's reads and the checks) finishes within a second. TICKS ticks run back to back
 * with a read-only check of the set alone, then with the registered checks (#424, #419, #421) — on a
 * pool built as main.ts builds the tick's. About 25 seconds here, most of it the openings, so it
 * runs in CI with the rest. CHECK_TICK_LOAD_REPORT (a file path; vitest run directly — turbo's
 * strict env drops it) writes the measurement there.
 */
const MARKETS = 547;
const TICKS = 200;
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

describe.skipIf(!hasTestDb())('the check tick at 547 markets (#416 AC2)', () => {
  let t: TestDb;
  let tickDb: Db;
  const setupMs = { open: 0, quote: 0 };
  beforeAll(async () => {
    t = await connectTestDb();
    await t.reset();
    const adminId = (await createUser(t.db, { role: 'admin' })).user.id;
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

  /** TICKS ticks back to back with `checks`, each's duration and set read in milliseconds. */
  async function measure(checks: CheckTickCheck[]) {
    const lease = { acquire: () => Promise.resolve(true), release: () => Promise.resolve() };
    const tick = createCheckTick({ checks, db: tickDb, lease, logger });
    const reports: CheckTickReport[] = [];
    for (let i = 0; i < TICKS; i++) reports.push(await tick.runOnce());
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
      loadMs: stats(loads),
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

  it('and with the registered checks on 547 unmarked markets (#424, #419, #421)', async () => {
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
});
