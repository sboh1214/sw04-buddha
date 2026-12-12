import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { markets } from './schema/index.js';
import {
  createMarket,
  createMarketInReview,
  createOpenedMarket,
  createScheduledMarket,
  createSeedScheduledMarket,
} from './test/factories.js';
import { connectTestDb, hasTestDb, testDbUrls, type TestDb } from './test/harness.js';

const STATEMENT_BREAKPOINT = '--> statement-breakpoint';

/** Migration 0089's statements, in order, read from the migration itself. */
function migrationStatements(): string[] {
  const migration = readFileSync(
    new URL('../drizzle/0089_content_version.sql', import.meta.url),
    'utf8',
  );
  const statements = migration
    .split(STATEMENT_BREAKPOINT)
    .map((statement) => statement.trim())
    .filter((statement) => statement !== '');
  expect(statements[0]).toContain('ADD COLUMN "content_version" integer DEFAULT 1 NOT NULL');
  return statements;
}

/**
 * Every market row as it stands, but the new column, with the transaction that last wrote it
 * (`xmin`): an UPDATE — and so any row trigger — would show as a new xmin.
 */
const MARKET_ROWS = `SELECT id, xmin::text AS xmin, to_jsonb(m) - 'content_version' AS row
  FROM markets m ORDER BY id`;

/** How many rows the tables the open, the bot and the review write hold, in one read. */
const COUNTS = `SELECT (SELECT count(*) FROM ledger_entries)::int AS entries,
  (SELECT count(*) FROM ledger_accounts)::int AS accounts,
  (SELECT count(*) FROM treasury_issuances)::int AS issuances,
  (SELECT count(*) FROM market_maker_allocations)::int AS allocations,
  (SELECT count(*) FROM market_maker_supply_pending)::int AS supply_pending,
  (SELECT count(*) FROM admin_actions)::int AS actions,
  (SELECT count(*) FROM market_events)::int AS events,
  (SELECT count(*) FROM approval_requests)::int AS requests,
  (SELECT count(*) FROM market_rule_versions)::int AS rule_versions,
  (SELECT count(*) FROM market_liquidity_versions)::int AS liquidity_versions`;

/**
 * Migration 0089 (#399, ADR-0220) is the 내용 버전's backfill: every market there — a draft, one in
 * REVIEW, an approved SCHEDULED one, a seed 개장 예정 one and an OPEN one with its bot allocation,
 * as production's 547 seed markets are (ADR-0214) — is at version 1, and no row is written: not a
 * market (its xmin stays), not a ledger entry, a treasury issuance, an allocation, a supply marker,
 * an admin record, an event or a request. Recreated as it stood before 0089 in a transaction that
 * is rolled back, as the migrate role (the owner), and then the whole file is run there.
 */
describe.skipIf(!hasTestDb())('migration 0089: the 내용 버전 (integration)', () => {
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

  it('makes every market version 1 and writes no row', async () => {
    const statements = migrationStatements();
    await createMarket(t.db, { status: 'draft' });
    await createMarketInReview(t.db);
    await createScheduledMarket(t.db);
    await createSeedScheduledMarket(t.db);
    await createOpenedMarket(t.db);
    await migrate.query('BEGIN');
    try {
      // The schema before 0089.
      await migrate.query('DROP TRIGGER markets_keep_content_version ON markets');
      await migrate.query('DROP FUNCTION markets_keep_content_version()');
      await migrate.query('ALTER TABLE markets DROP CONSTRAINT markets_content_version_check');
      await migrate.query('ALTER TABLE markets DROP COLUMN content_version');
      const { rows: before } = await migrate.query(MARKET_ROWS);
      const { rows: counts } = await migrate.query(COUNTS);
      expect(before).toHaveLength(5);
      expect(counts[0]).toMatchObject({ allocations: 1 });

      for (const statement of statements) await migrate.query(statement);

      expect((await migrate.query(MARKET_ROWS)).rows).toEqual(before);
      expect((await migrate.query(COUNTS)).rows).toEqual(counts);
      const { rows: versions } = await migrate.query<{ version: number; n: number }>(
        'SELECT content_version AS version, count(*)::int AS n FROM markets GROUP BY 1',
      );
      expect(versions).toEqual([{ version: 1, n: 5 }]);
    } finally {
      await migrate.query('ROLLBACK');
    }
  });

  // Migration 0093 (#404) admits REVIEW beside the draft (migration-0093.test.ts), with its
  // message.
  it('lets the version go one up on a draft and never past REVIEW, whoever writes', async () => {
    const draft = await createMarket(t.db, { status: 'draft' });
    const { market: scheduled } = await createScheduledMarket(t.db);
    expect(draft.contentVersion).toBe(1);
    const refused = async (id: string, version: number) => {
      const error = await t.db
        .update(markets)
        .set({ contentVersion: version })
        .where(eq(markets.id, id))
        .then(
          () => undefined,
          (caught: unknown) => caught as { cause?: { message?: string; code?: string } },
        );
      expect(error?.cause).toMatchObject({
        code: '23000',
        message: expect.stringMatching(
          /the version goes one up, on a draft or in review only/,
        ) as unknown,
      });
    };

    await refused(draft.id, 3);
    await refused(draft.id, 0);
    const [next] = await t.db
      .update(markets)
      .set({ contentVersion: 2 })
      .where(eq(markets.id, draft.id))
      .returning();
    expect(next?.contentVersion).toBe(2);
    // The same value is no change; back to an older one is.
    await t.db.update(markets).set({ contentVersion: 2 }).where(eq(markets.id, draft.id));
    await refused(draft.id, 1);
    // Past the draft, never — the owner neither. (The factory's liquidity version made it 2.)
    expect(scheduled.contentVersion).toBe(2);
    await refused(scheduled.id, 3);
    await expect(
      t.asOwner('UPDATE markets SET content_version = 3 WHERE id = $1', [scheduled.id]),
    ).rejects.toThrow(/the version goes one up, on a draft or in review only/);
    await expect(
      t.asOwner('UPDATE markets SET content_version = 3 WHERE id = $1', [draft.id]),
    ).resolves.toMatchObject({ rowCount: 1 });
  });
});
