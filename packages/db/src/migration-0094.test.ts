import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { recordMarketMakerOpenAttempt } from './market-maker-runtime.js';
import { marketMakerOpenAttempts } from './schema/index.js';
import {
  createMarket,
  createOpenedMarket,
  createScheduledMarket,
  createSeedScheduledMarket,
} from './test/factories.js';
import { connectTestDb, hasTestDb, testDbUrls, type TestDb } from './test/harness.js';

const STATEMENT_BREAKPOINT = '--> statement-breakpoint';

/** Migration 0094's statements, in order, read from the migration itself. */
function migrationStatements(): string[] {
  const migration = readFileSync(
    new URL('../drizzle/0094_open_recheck.sql', import.meta.url),
    'utf8',
  );
  const statements = migration
    .split(STATEMENT_BREAKPOINT)
    .map((statement) => statement.replace(/^--[^\n]*\n/gm, '').trim())
    .filter((statement) => statement !== '');
  // Two nullable columns on the open-attempt record: no default, no constraint, no row written.
  expect(statements).toEqual([
    'ALTER TABLE "market_maker_open_attempts" ADD COLUMN "hold_reasons" text[];',
    'ALTER TABLE "market_maker_open_attempts" ADD COLUMN "recheck_version" integer;',
  ]);
  return statements;
}

/** Every market row as it stands, with the transaction that last wrote it (`xmin`). */
const MARKET_ROWS = `SELECT id, xmin::text AS xmin, to_jsonb(m) AS row FROM markets m ORDER BY id`;

/** Every open-attempt row, its writer (`xmin`) and its columns but the two 0094 adds. */
const ATTEMPT_ROWS = `SELECT market_id, xmin::text AS xmin,
  to_jsonb(a) - 'hold_reasons' - 'recheck_version' AS row,
  to_jsonb(a) ? 'hold_reasons' AS has_reasons, to_jsonb(a)->'hold_reasons' AS hold_reasons,
  to_jsonb(a)->'recheck_version' AS recheck_version
  FROM market_maker_open_attempts a ORDER BY market_id`;

/** One row of `ATTEMPT_ROWS`. */
interface AttemptRow {
  market_id: string;
  xmin: string;
  row: unknown;
  has_reasons: boolean;
  hold_reasons: unknown;
  recheck_version: unknown;
}

/** How many rows the tables the open, the bot and the review write hold, in one read. */
const COUNTS = `SELECT (SELECT count(*) FROM ledger_entries)::int AS entries,
  (SELECT count(*) FROM ledger_accounts)::int AS accounts,
  (SELECT count(*) FROM treasury_issuances)::int AS issuances,
  (SELECT count(*) FROM market_maker_allocations)::int AS allocations,
  (SELECT count(*) FROM market_maker_open_attempts)::int AS attempts,
  (SELECT count(*) FROM admin_actions)::int AS actions,
  (SELECT count(*) FROM market_events)::int AS events,
  (SELECT count(*) FROM approval_requests)::int AS requests,
  (SELECT count(*) FROM market_rule_versions)::int AS rule_versions`;

/** The table's triggers and constraints, which 0094 leaves as they are. */
const GUARDS = `SELECT
  (SELECT array_agg(tgname ORDER BY tgname) FROM pg_trigger
    WHERE tgrelid = 'market_maker_open_attempts'::regclass AND NOT tgisinternal) AS triggers,
  (SELECT array_agg(conname ORDER BY conname) FROM pg_constraint
    WHERE conrelid = 'market_maker_open_attempts'::regclass) AS constraints`;

/**
 * Migration 0094 (#406, ADR-0228) adds `hold_reasons` and `recheck_version` to the open-attempt
 * record. Run as the migrate role (the owner) over a table as it stood before 0094 — the two
 * columns dropped in a transaction that is rolled back — holding an OPEN market's attempt (as the
 * 547 production markets' are, ADR-0214) and a held SCHEDULED one's: it rewrites no row (each
 * attempt's xmin and columns stay, the new two NULL), writes no market, ledger, treasury, admin or
 * event row, and adds no trigger or constraint. buddha_app writes the new columns under 0069's
 * table grants, and deletes no attempt.
 */
describe.skipIf(!hasTestDb())('migration 0094: the open recheck (integration)', () => {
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

  it('adds two nullable columns, rewriting no row and touching nothing else', async () => {
    const statements = migrationStatements();
    await createMarket(t.db, { status: 'draft' });
    await createSeedScheduledMarket(t.db);
    await createOpenedMarket(t.db);
    const { market: held } = await createScheduledMarket(t.db);
    // An attempt as the code before 0094 wrote it: one reason, no list, no version.
    await t.db.transaction((tx) =>
      recordMarketMakerOpenAttempt(tx, {
        marketId: held.id,
        reason: 'treasury_insufficient',
        requiredCoin: 10_000n,
        availableCoin: 0n,
        liquidityVersion: 1,
      }),
    );
    await migrate.query('BEGIN');
    try {
      await migrate.query(
        `ALTER TABLE market_maker_open_attempts DROP COLUMN hold_reasons, DROP COLUMN recheck_version`,
      );
      const { rows: markets } = await migrate.query(MARKET_ROWS);
      const { rows: attempts } = await migrate.query<AttemptRow>(ATTEMPT_ROWS);
      const { rows: counts } = await migrate.query(COUNTS);
      const { rows: guards } = await migrate.query(GUARDS);
      expect(markets).toHaveLength(4);
      expect(attempts).toHaveLength(2);
      expect(attempts.every((row) => row.has_reasons === false)).toBe(true);
      expect(counts[0]).toMatchObject({ allocations: 1, attempts: 2 });

      for (const statement of statements) await migrate.query(statement);

      expect((await migrate.query(MARKET_ROWS)).rows).toEqual(markets);
      expect((await migrate.query<AttemptRow>(ATTEMPT_ROWS)).rows).toEqual(
        attempts.map((row) => ({
          ...row,
          has_reasons: true,
          hold_reasons: null,
          recheck_version: null,
        })),
      );
      expect((await migrate.query(COUNTS)).rows).toEqual(counts);
      expect((await migrate.query(GUARDS)).rows).toEqual(guards);
    } finally {
      await migrate.query('ROLLBACK');
    }
  });

  it('lets buddha_app write the two columns and delete no attempt (0069)', async () => {
    const { market } = await createScheduledMarket(t.db);
    await t.db.transaction((tx) =>
      recordMarketMakerOpenAttempt(tx, {
        marketId: market.id,
        reason: 'treasury_insufficient',
        requiredCoin: 10_000n,
        availableCoin: 0n,
        liquidityVersion: 1,
      }),
    );
    const [written] = await t.db
      .update(marketMakerOpenAttempts)
      .set({ holdReasons: ['treasury_insufficient'], recheckVersion: 1 })
      .where(eq(marketMakerOpenAttempts.marketId, market.id))
      .returning();
    expect(written).toMatchObject({ holdReasons: ['treasury_insufficient'], recheckVersion: 1 });
    // One privilege per call: a list is true when any one of them is held.
    const { rows } = await migrate.query(
      `SELECT c.column_name AS column, p.privilege,
          has_column_privilege('buddha_app', 'market_maker_open_attempts', c.column_name,
            p.privilege) AS held
        FROM unnest(ARRAY['hold_reasons', 'recheck_version']) AS c(column_name)
        CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE']) AS p(privilege)
        ORDER BY 1, 2`,
    );
    expect(rows).toHaveLength(6);
    expect(rows.every((row: { held: boolean }) => row.held)).toBe(true);
    const { rows: deletes } = await migrate.query(
      `SELECT has_table_privilege('buddha_app', 'market_maker_open_attempts', 'DELETE') AS held`,
    );
    expect(deletes).toEqual([{ held: false }]);
  });
});
