import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createMarketInReview,
  createOpenedMarket,
  createScheduledMarket,
  createUser,
  setReleaseSetting,
} from './test/factories.js';
import { connectTestDb, hasTestDb, testDbUrls, type TestDb } from './test/harness.js';

const STATEMENT_BREAKPOINT = '--> statement-breakpoint';

/** A migration's statements, in order, without their comment lines. */
function statementsOf(file: string): string[] {
  return readFileSync(new URL(`../drizzle/${file}`, import.meta.url), 'utf8')
    .split(STATEMENT_BREAKPOINT)
    .map((statement) => statement.replace(/^--[^\n]*\n/gm, '').trim())
    .filter((statement) => statement !== '');
}

/** Migration 0099's statements: two nullable columns, their check, then the one guard. */
function migrationStatements(): string[] {
  const statements = statementsOf('0099_supply_caps.sql');
  expect(statements).toHaveLength(4);
  expect(statements.slice(0, 2)).toEqual([
    'ALTER TABLE "market_liquidity_versions" ADD COLUMN "supply_increase_cap" integer;',
    'ALTER TABLE "market_liquidity_versions" ADD COLUMN "supply_decrease_cap" integer;',
  ]);
  expect(statements[2]).toMatch(
    /^ALTER TABLE "market_liquidity_versions" ADD CONSTRAINT "market_liquidity_versions_supply_caps_check" CHECK/,
  );
  expect(statements[3]).toMatch(
    /^CREATE OR REPLACE FUNCTION market_liquidity_versions_check_insert\(\) RETURNS trigger/,
  );
  for (const statement of statements) {
    expect(statement).not.toMatch(
      /\b(UPDATE \w+ SET|INSERT INTO|DELETE FROM|CREATE TRIGGER|DROP|GRANT|REVOKE|DEFAULT)\b/,
    );
  }
  return statements;
}

/** Every liquidity version as it stands: its writer (`xmin`), its columns but the caps, them. */
const VERSION_ROWS = `SELECT market_id, version, xmin::text AS xmin,
  to_jsonb(v) - 'supply_increase_cap' - 'supply_decrease_cap' AS row,
  to_jsonb(v) ? 'supply_increase_cap' AND to_jsonb(v) ? 'supply_decrease_cap' AS has_caps,
  to_jsonb(v)->'supply_increase_cap' AS increase, to_jsonb(v)->'supply_decrease_cap' AS decrease
  FROM market_liquidity_versions v ORDER BY market_id, version`;

interface VersionRow {
  market_id: string;
  version: number;
  xmin: string;
  row: unknown;
  has_caps: boolean;
  increase: unknown;
  decrease: unknown;
}

const MARKET_ROWS = `SELECT id, xmin::text AS xmin, to_jsonb(m) AS row FROM markets m ORDER BY id`;

const COUNTS = `SELECT (SELECT count(*) FROM ledger_entries)::int AS entries,
  (SELECT count(*) FROM treasury_issuances)::int AS issuances,
  (SELECT count(*) FROM market_maker_allocations)::int AS allocations,
  (SELECT count(*) FROM market_maker_runtime)::int AS runtimes,
  (SELECT count(*) FROM market_maker_controls)::int AS controls,
  (SELECT count(*) FROM orders)::int AS orders,
  (SELECT count(*) FROM admin_actions)::int AS actions,
  (SELECT count(*) FROM market_events)::int AS events,
  (SELECT count(*) FROM approval_requests)::int AS requests,
  (SELECT count(*) FROM release_settings)::int AS release_settings`;

const FUNCTION = `SELECT p.proowner::regrole::text AS owner, p.proconfig AS config,
  p.proacl::text[] AS acl FROM pg_proc p WHERE p.proname = 'market_liquidity_versions_check_insert'`;

const TRIGGERS = `SELECT array_agg(tgname ORDER BY tgname) AS triggers FROM pg_trigger
  WHERE tgrelid = 'market_liquidity_versions'::regclass AND NOT tgisinternal`;

/**
 * Migration 0099 (#411, ADR-0235) adds the supply caps to the liquidity version. Run as the
 * migrate role over the table as it stood before 0099 — the check and the two columns dropped and
 * 0097's guard put back, in a transaction that is rolled back — holding a market in review, an
 * approved one and an OPEN one with its bot allocation, the risk stages set and a marked version
 * among them, as production's 547 demo markets are (ADR-0214, all unmarked): every version reads
 * with no caps, no version or market row is rewritten (each keeps its xmin and columns), and no
 * ledger, treasury, allocation, bot, order, record or release setting row is written (#411 AC4,
 * M15-Q6).
 */
describe.skipIf(!hasTestDb())('migration 0099: 공급 상한 (integration)', () => {
  let t: TestDb;
  let migrate: Client;
  beforeAll(async () => {
    t = await connectTestDb();
    migrate = new Client({ connectionString: testDbUrls()!.migrateUrl });
    await migrate.connect();
  });
  afterAll(async () => {
    await migrate?.end();
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
  });

  it('reads every existing version with no caps, rewriting no row', async () => {
    const statements = migrationStatements();
    const { user: admin } = await createUser(t.db, { role: 'admin' });
    for (const [key, value] of [
      ['market_maker.reduce_at_bp', 7000],
      ['market_maker.halt_at_bp', 9000],
      ['market_maker.reduce_ratio_bp', 5000],
    ] as const)
      await setReleaseSetting(t.db, { adminId: admin.id, key, value, status: 'test' });
    await createMarketInReview(t.db, { m15Rules: true });
    await createScheduledMarket(t.db);
    await createOpenedMarket(t.db);
    const before0099 = statementsOf('0097_m15_rules.sql').find((statement) =>
      statement.startsWith('CREATE OR REPLACE FUNCTION market_liquidity_versions_check_insert()'),
    );
    expect(before0099).toBeDefined();
    await migrate.query('BEGIN');
    try {
      await migrate.query(
        'ALTER TABLE market_liquidity_versions DROP CONSTRAINT market_liquidity_versions_supply_caps_check',
      );
      await migrate.query('ALTER TABLE market_liquidity_versions DROP COLUMN supply_increase_cap');
      await migrate.query('ALTER TABLE market_liquidity_versions DROP COLUMN supply_decrease_cap');
      await migrate.query(before0099!);
      const { rows: versions } = await migrate.query<VersionRow>(VERSION_ROWS);
      const { rows: markets } = await migrate.query(MARKET_ROWS);
      const { rows: counts } = await migrate.query(COUNTS);
      const { rows: guard } = await migrate.query(FUNCTION);
      const { rows: triggers } = await migrate.query(TRIGGERS);
      expect(versions).toHaveLength(3);
      expect(versions.every((row) => !row.has_caps)).toBe(true);
      expect(counts[0]).toMatchObject({ allocations: 1, runtimes: 1, release_settings: 3 });

      for (const statement of statements) await migrate.query(statement);

      expect((await migrate.query<VersionRow>(VERSION_ROWS)).rows).toEqual(
        versions.map((row) => ({ ...row, has_caps: true, increase: null, decrease: null })),
      );
      expect((await migrate.query(MARKET_ROWS)).rows).toEqual(markets);
      expect((await migrate.query(COUNTS)).rows).toEqual(counts);
      expect((await migrate.query(FUNCTION)).rows).toEqual(guard);
      expect((await migrate.query(TRIGGERS)).rows).toEqual(triggers);
    } finally {
      await migrate.query('ROLLBACK');
    }
  });
});
