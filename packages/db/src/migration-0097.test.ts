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

/** Migration 0097's statements: the column with a constant default, then the one guard. */
function migrationStatements(): string[] {
  const statements = statementsOf('0097_m15_rules.sql');
  expect(statements).toHaveLength(2);
  expect(statements[0]).toBe(
    'ALTER TABLE "market_liquidity_versions" ADD COLUMN "m15_rules" boolean DEFAULT false NOT NULL;',
  );
  expect(statements[1]).toMatch(
    /^CREATE OR REPLACE FUNCTION market_liquidity_versions_check_insert\(\) RETURNS trigger/,
  );
  for (const statement of statements) {
    expect(statement).not.toMatch(
      /\b(UPDATE \w+ SET|INSERT INTO|DELETE FROM|CREATE TRIGGER|DROP|GRANT|REVOKE)\b/,
    );
  }
  return statements;
}

/** Every liquidity version as it stands: its writer (`xmin`), its columns but the marker, it. */
const VERSION_ROWS = `SELECT market_id, version, xmin::text AS xmin,
  to_jsonb(v) - 'm15_rules' AS row, to_jsonb(v) ? 'm15_rules' AS has_marker,
  to_jsonb(v)->'m15_rules' AS m15_rules
  FROM market_liquidity_versions v ORDER BY market_id, version`;

interface VersionRow {
  market_id: string;
  version: number;
  xmin: string;
  row: unknown;
  has_marker: boolean;
  m15_rules: unknown;
}

/** Every market row as it stands, with the transaction that last wrote it. */
const MARKET_ROWS = `SELECT id, xmin::text AS xmin, to_jsonb(m) AS row FROM markets m ORDER BY id`;

/** How many rows the records a market, its bot and the settings write hold, in one read. */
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

/** The guard's owner, settings and grants, which CREATE OR REPLACE keeps. */
const FUNCTION = `SELECT p.proowner::regrole::text AS owner, p.proconfig AS config,
  p.proacl::text[] AS acl FROM pg_proc p WHERE p.proname = 'market_liquidity_versions_check_insert'`;

/** The table's triggers, constraints and indexes, which 0097 leaves as they are. */
const GUARDS = `SELECT
  (SELECT array_agg(tgname ORDER BY tgname) FROM pg_trigger
    WHERE tgrelid = 'market_liquidity_versions'::regclass AND NOT tgisinternal) AS triggers,
  (SELECT array_agg(conname ORDER BY conname) FROM pg_constraint
    WHERE conrelid = 'market_liquidity_versions'::regclass) AS constraints,
  (SELECT array_agg(indexname ORDER BY indexname) FROM pg_indexes
    WHERE tablename = 'market_liquidity_versions') AS indexes`;

/**
 * Migration 0097 (#410, ADR-0232) adds the 'M15 운영 규칙' 표시 to the liquidity version. Run as the
 * migrate role (the owner) over the table as it stood before 0097 — the column dropped and 0093's
 * guard put back, in a transaction that is rolled back — holding a market in review, an approved
 * one and an OPEN one with its bot allocation and the risk stages set, as production's 547 demo
 * markets are (ADR-0214): every version reads as unmarked, no version or market row is rewritten
 * (each keeps its xmin and columns), no ledger, treasury, allocation, bot, order, record or release
 * setting row is written, and the table's triggers, constraints and indexes stay as they are
 * (#410 AC1, M15-Q6).
 */
describe.skipIf(!hasTestDb())("migration 0097: the 'M15 운영 규칙' 표시 (integration)", () => {
  let t: TestDb;
  let migrate: Client;
  beforeAll(async () => {
    t = await connectTestDb();
    migrate = new Client({ connectionString: testDbUrls()!.migrateUrl });
    await migrate.connect();
  });
  afterAll(async () => {
    await migrate?.end();
    await t?.close(); // undefined when beforeAll timed out waiting for the file lock
  });
  beforeEach(async () => {
    await t.reset();
  });

  it('reads every existing version as unmarked, rewriting no row', async () => {
    const statements = migrationStatements();
    const { user: admin } = await createUser(t.db, { role: 'admin' });
    for (const [key, value] of [
      ['market_maker.reduce_at_bp', 7000],
      ['market_maker.halt_at_bp', 9000],
      ['market_maker.reduce_ratio_bp', 5000],
    ] as const)
      await setReleaseSetting(t.db, { adminId: admin.id, key, value, status: 'test' });
    await createMarketInReview(t.db);
    await createScheduledMarket(t.db);
    await createOpenedMarket(t.db);
    // 0093's guard, the one 0097 replaces.
    const before0097 = statementsOf('0093_approval_release.sql').find((statement) =>
      statement.startsWith('CREATE OR REPLACE FUNCTION market_liquidity_versions_check_insert()'),
    );
    expect(before0097).toBeDefined();
    await migrate.query('BEGIN');
    try {
      await migrate.query('ALTER TABLE market_liquidity_versions DROP COLUMN m15_rules');
      await migrate.query(before0097!);
      const { rows: versions } = await migrate.query<VersionRow>(VERSION_ROWS);
      const { rows: markets } = await migrate.query(MARKET_ROWS);
      const { rows: counts } = await migrate.query(COUNTS);
      const { rows: guard } = await migrate.query(FUNCTION);
      const { rows: guards } = await migrate.query(GUARDS);
      expect(versions).toHaveLength(3);
      expect(versions.every((row) => !row.has_marker)).toBe(true);
      expect(markets).toHaveLength(3);
      expect(counts[0]).toMatchObject({ allocations: 1, runtimes: 1, release_settings: 3 });

      for (const statement of statements) await migrate.query(statement);

      expect((await migrate.query<VersionRow>(VERSION_ROWS)).rows).toEqual(
        versions.map((row) => ({ ...row, has_marker: true, m15_rules: false })),
      );
      expect((await migrate.query(MARKET_ROWS)).rows).toEqual(markets);
      expect((await migrate.query(COUNTS)).rows).toEqual(counts);
      expect((await migrate.query(FUNCTION)).rows).toEqual(guard);
      expect((await migrate.query(GUARDS)).rows).toEqual(guards);
    } finally {
      await migrate.query('ROLLBACK');
    }
  });
});
