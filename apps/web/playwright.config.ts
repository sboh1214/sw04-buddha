import path from 'node:path';
import { defineConfig, devices, type ReporterDescription } from '@playwright/test';
import { config as loadEnv } from 'dotenv';

/**
 * E2E (PLAN 14): chromium at 375px (mobile) and 1280px (desktop), both projects running every
 * spec — the detail layout and the bottom tab bar differ by viewport, not by spec.
 *
 * The suite needs a whole stack: Postgres, Redis and Mailpit (`pnpm infra:up`), a migrated and
 * SEEDED database (`pnpm db:migrate && pnpm db:seed` — the specs create their own markets, but
 * the two bootstrap admins (#171) have no route that could make them, and the markets are filed
 * under the seed's category tree, which the specs leave as it is (#17)), the
 * API on :4000, the web server on :3000 and, since M5, the worker. The `webServer` blocks below
 * start the three processes when nothing is listening; the containers and the migrations remain
 * a prerequisite.
 *
 * The repo's root `.env` is read here the way the worker (env.ts) and Next (next.config.ts)
 * read it, so a probe below is aimed at the port the process it waits for actually took —
 * `WORKER_HEALTH_PORT=4200` in `.env` used to leave the probe on 4100 and abort the whole run
 * on the worker's startup timeout. `dotenv` never overrides what is already exported, so CI and
 * a developer's shell still win; a value in neither place falls back to the default
 * `.env.example` documents. Playwright hands `process.env` on to its workers, which is how the
 * specs (helpers.ts) see the same values.
 */
loadEnv({ path: path.join(__dirname, '../../.env'), quiet: true });

/** The web origin under test. */
const baseURL = process.env.E2E_BASE_URL ?? 'http://localhost:3000';

/** The API origin — the same one the browser dials for the Socket.IO handshake (ADR-0017). */
const apiURL = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000').replace(/\/$/, '');

/**
 * The worker's liveness probe (M5). The settlement spec waits on the `market.resolve` job that
 * confirms a 잠정 결과 at its dispute deadline (#152) and the `market.finalize` job after it, which
 * only the worker runs, so a stack without one fails as "지급 완료 never appeared" rather than as
 * "no worker" — the probe turns that into a startup timeout with the worker's name on it.
 *
 * `WORKER_HEALTH_PORT=0` is the documented "no listener" (worker env.ts), and a port nothing
 * will ever answer on cannot be probed: the worker entry is left out below, and the settlement
 * specs skip themselves (helpers.ts `workerProbeDisabled`) instead of waiting on a job whose
 * runner the suite cannot see.
 */
const workerHealthPort = process.env.WORKER_HEALTH_PORT ?? '4100';
const workerProbeDisabled = workerHealthPort === '0';
const workerURL = `http://${process.env.WORKER_HOST ?? 'localhost'}:${workerHealthPort}/health`;

/** `nest start` compiles the whole API and `next dev` compiles a route on first request. */
const SERVER_START_MS = 240_000;

/** Room for the longest kind of test: a sign-up through Mailpit beside a second browser. */
const TEST_TIMEOUT_MS = 180_000;

/** Room for a cold-compiled route to answer; the 1s realtime budget is passed per assertion. */
const EXPECT_TIMEOUT_MS = 15_000;

/** This invocation's `--shard=<i>/<n>` (or `--shard <i>/<n>`) as `<i>-of-<n>`, if any. */
function shardOf(argv: readonly string[]): string | undefined {
  for (const [index, arg] of argv.entries()) {
    const value =
      arg === '--shard'
        ? argv[index + 1]
        : arg.startsWith('--shard=')
          ? arg.slice('--shard='.length)
          : undefined;
    const match = value?.match(/^(\d+)\/(\d+)$/);
    if (match) return `${match[1]}-of-${match[2]}`;
  }
  return undefined;
}

/**
 * The reporters of the configuration named `config` (`general` here; the two dedicated configs
 * pass their own name).
 *
 * `github` annotates the failing lines in the PR; the HTML report is what the CI job uploads from
 * apps/web/playwright-report/ when a job fails (both that folder and test-results/ are gitignored).
 *
 * `json` keeps the run's results (#189, ADR-0178): one file per configuration and shard,
 * `e2e-results/<config>[-shard-<i>-of-<n>].json` under apps/web (gitignored). It sits outside
 * playwright-report/ and test-results/, which every run empties, so the shards of a local run
 * (`--shard=1/7` … `7/7`) keep a file each, and a later run of the same configuration and shard
 * replaces its file the way the HTML report is replaced. CI uploads it after every job, passing
 * ones included, and `scripts/e2e-summary.mjs` reads it. With an output file the reporter writes
 * nothing to stdout, so the console stays what the other reporters print (with none of them
 * printing there, Playwright still adds its `dot`/`line` reporter). `--list` runs no test, so it
 * writes no result. `PLAYWRIGHT_JSON_OUTPUT_FILE` overrides the path.
 */
export function e2eReporters(
  config: string,
  argv: readonly string[] = process.argv,
): ReporterDescription[] {
  const reporters: ReporterDescription[] = process.env.CI
    ? [['github'], ['html', { open: 'never' }]]
    : [['list'], ['html', { open: 'never' }]];
  if (argv.includes('--list')) return reporters;
  const shard = shardOf(argv);
  const file = shard ? `${config}-shard-${shard}` : config;
  return [...reporters, ['json', { outputFile: `e2e-results/${file}.json` }]];
}

export default defineConfig({
  testDir: './e2e',
  // These scenarios must run separately on fresh DB/Redis profiles; see e2e/README.md. This is
  // partitioning. The restart profile also selects its own .e2e.ts file outside the default pattern.
  grepInvert: /@market-maker-quotes|@isolated-treasury/,
  // Once per invocation, after `webServer` answers and before any test (e2e/global-setup.ts): while
  // each is 미정, gives the release setting `market.dispute_window` 1분, so a judgement can be
  // approved and its dispute window waited out (#152, ADR-0103), and `grant.start_coin` 1,000,000
  // Coin, so a new account is paid its start Coin (#116, ADR-0109) — both 시험값 that stay in the
  // database. Then it waits up to 90 s for the worker (`start_grant.pay`) to pay the first seed
  // admin's own grant, which waits on a fresh database. `--list` runs no setup.
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: true,
  // Scenarios such as trading anomalies temporarily change release settings shared by
  // this profile's database. Keep its viewports serial; CI shards use separate databases.
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  timeout: TEST_TIMEOUT_MS,
  expect: { timeout: EXPECT_TIMEOUT_MS },
  reporter: e2eReporters('general'),
  use: {
    baseURL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
  },
  projects: [
    {
      name: 'mobile-375',
      use: { ...devices['Desktop Chrome'], viewport: { width: 375, height: 812 }, isMobile: true },
    },
    {
      name: 'desktop-1280',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
  ],
  /*
   * All three processes, because the specs depend on all three: the web server for the pages,
   * the API directly for `/ws` (a Next rewrite does not proxy a WebSocket upgrade), and since
   * M5 the worker for the open, close, resolve (#152) and finalize jobs — so a run with one of them
   * down fails as "the probability never moved" or "지급 완료 never appeared" rather than as "X is
   * down". The global setup above signs in through the web server, so it runs after these answer.
   * (The worker entry is the one exception, and only when its probe is switched off — above.)
   *
   * `reuseExistingServer` is true even in CI, deliberately. The CI job builds the app and
   * starts its own `next start` before calling this suite (a dev server would measure Turbopack
   * rather than the product), and `!process.env.CI` would then abort the run on a port that is
   * already in use. What that costs locally is that a stale server is reused silently — restart
   * `pnpm dev` after a change, the way the previous version of this file already assumed.
   *
   * The API probe is `/api/health`, which answers 503 while Postgres or Redis is unreachable
   * (health.controller.ts): a timeout here means the containers are not up, not that the
   * server failed to start. The web probe must use `localhost` and never `127.0.0.1` — on
   * Node 24 `next dev --hostname localhost` binds ::1 only.
   */
  webServer: [
    {
      name: 'api',
      command: 'pnpm --filter api dev',
      url: `${apiURL}/api/health`,
      reuseExistingServer: true,
      timeout: SERVER_START_MS,
      stdout: 'pipe',
      stderr: 'pipe',
    },
    {
      name: 'web',
      command: 'pnpm --filter web dev',
      url: baseURL,
      reuseExistingServer: true,
      timeout: SERVER_START_MS,
      stdout: 'pipe',
      stderr: 'pipe',
    },
    // `pnpm dev` already runs one; this only starts a worker when nothing answers the probe.
    // Two workers on one Redis would share the queues harmlessly, but the second one fails on
    // the health port first (EADDRINUSE), which is the louder and therefore better outcome.
    // With the health listener disabled (`WORKER_HEALTH_PORT=0`) there is no probe to wait on,
    // so no entry at all: the api and web entries are unaffected either way.
    ...(workerProbeDisabled
      ? []
      : [
          {
            name: 'worker',
            command: 'pnpm --filter worker dev',
            url: workerURL,
            reuseExistingServer: true,
            timeout: SERVER_START_MS,
            stdout: 'pipe' as const,
            stderr: 'pipe' as const,
          },
        ]),
  ],
});
