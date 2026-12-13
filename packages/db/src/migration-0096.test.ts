import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { themeMarkets, themes } from './schema/index.js';
import {
  createMarket,
  createOpenedMarket,
  createTheme,
  createThemeMarket,
  createThemeNotice,
  createUser,
} from './test/factories.js';
import { connectTestDb, hasTestDb, testDbUrls, type TestDb } from './test/harness.js';

const STATEMENT_BREAKPOINT = '--> statement-breakpoint';

/** Migration 0096's statements, in order, read from the migration itself. */
function migrationStatements(): string[] {
  const migration = readFileSync(
    new URL('../drizzle/0096_topic_bundles.sql', import.meta.url),
    'utf8',
  );
  const statements = migration
    .split(STATEMENT_BREAKPOINT)
    .map((statement) => statement.replace(/^--[^\n]*\n/gm, '').trim())
    .filter((statement) => statement !== '');
  // Constraints, nullable columns with no default and their indexes: no UPDATE, no trigger.
  expect(statements).toEqual([
    'ALTER TABLE "themes" ALTER COLUMN "start_date" DROP NOT NULL;',
    'ALTER TABLE "themes" ALTER COLUMN "end_date" DROP NOT NULL;',
    'ALTER TABLE "theme_markets" ADD COLUMN "representative_at" timestamp (3) with time zone;',
    'ALTER TABLE "theme_markets" ADD COLUMN "representative_by" text;',
    'ALTER TABLE "themes" ADD COLUMN "featured_position" integer;',
    'ALTER TABLE "theme_markets" ADD CONSTRAINT "theme_markets_representative_by_user_id_fk" FOREIGN KEY ("representative_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;',
    'CREATE UNIQUE INDEX "theme_markets_representative_unique" ON "theme_markets" USING btree ("market_id") WHERE "theme_markets"."representative_at" IS NOT NULL;',
    'CREATE UNIQUE INDEX "themes_featured_position_unique" ON "themes" USING btree ("featured_position") WHERE "themes"."featured_position" IS NOT NULL;',
    'ALTER TABLE "theme_markets" ADD CONSTRAINT "theme_markets_representative_check" CHECK (("theme_markets"."representative_at" IS NULL) = ("theme_markets"."representative_by" IS NULL));',
    'ALTER TABLE "themes" ADD CONSTRAINT "themes_period_halves_check" CHECK (("themes"."start_date" IS NULL) = ("themes"."end_date" IS NULL));',
    'ALTER TABLE "themes" ADD CONSTRAINT "themes_featured_position_check" CHECK ("themes"."featured_position" >= 1);',
  ]);
  return statements;
}

/** Every row of the three theme tables as it stands, with the transaction that last wrote it. */
const THEME_ROWS = `SELECT 'theme' AS kind, id::text AS key, xmin::text AS xmin,
    to_jsonb(t) - 'featured_position' AS row FROM themes t
  UNION ALL SELECT 'link', theme_id || '/' || market_id, xmin::text,
    to_jsonb(l) - 'representative_at' - 'representative_by' FROM theme_markets l
  UNION ALL SELECT 'notice', id::text, xmin::text, to_jsonb(n) FROM theme_notices n
  ORDER BY 1, 2`;

/** The columns 0096 adds, on every row: none set. */
const NEW_COLUMNS = `SELECT
  (SELECT array_agg(featured_position) FROM themes) AS positions,
  (SELECT array_agg(representative_at) FROM theme_markets) AS representative_at,
  (SELECT array_agg(representative_by) FROM theme_markets) AS representative_by`;

/** Every market row as it stands, with its writer. */
const MARKET_ROWS = `SELECT id, xmin::text AS xmin, to_jsonb(m) AS row FROM markets m ORDER BY id`;

/** How many rows the records hold, in one read. */
const COUNTS = `SELECT (SELECT count(*) FROM admin_actions)::int AS actions,
  (SELECT count(*) FROM market_events)::int AS events,
  (SELECT count(*) FROM ledger_entries)::int AS entries,
  (SELECT count(*) FROM treasury_issuances)::int AS issuances,
  (SELECT count(*) FROM market_maker_allocations)::int AS allocations`;

/** The triggers on the two tables, which 0096 leaves as they are. */
const TRIGGERS = `SELECT array_agg(tgname ORDER BY tgname) AS triggers FROM pg_trigger
  WHERE tgrelid IN ('themes'::regclass, 'theme_markets'::regclass) AND NOT tgisinternal`;

/**
 * Migration 0096 (#409, ADR-0230) widens 테마 into 주제: a theme may have no period, a market's
 * link may be its representative theme, a theme may have a place in the recommended order. Run
 * as the migrate role (the owner) over the tables as they stood before 0096 — its columns and
 * constraints undone in a transaction that is rolled back — holding a dated published theme with
 * an OPEN market in two themes, a draft and a notice, as production may hold themes beside the
 * 547 demo markets (ADR-0214): every theme keeps its dates, status and publication, every link
 * reads as no representative set, no row is rewritten (each keeps its xmin), and no market,
 * record, ledger or treasury row is written (#409 AC4, M15-Q6).
 */
describe.skipIf(!hasTestDb())('migration 0096: 주제 묶음 (integration)', () => {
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

  it('keeps every theme, link and notice as it was, rewriting no row', async () => {
    const statements = migrationStatements();
    const admin = (await createUser(t.db, { role: 'admin' })).user.id;
    const one = await createTheme(t.db, { createdBy: admin, publishedAt: new Date() });
    const two = await createTheme(t.db, { createdBy: admin });
    const { market: open } = await createOpenedMarket(t.db);
    const draft = await createMarket(t.db, { status: 'draft' });
    for (const theme of [one, two]) {
      await createThemeMarket(t.db, { themeId: theme.id, marketId: open.id, createdBy: admin });
    }
    await createThemeMarket(t.db, { themeId: one.id, marketId: draft.id, createdBy: admin });
    await createThemeNotice(t.db, { themeId: one.id, createdBy: admin });
    await migrate.query('BEGIN');
    try {
      await migrate.query(`ALTER TABLE theme_markets
        DROP COLUMN representative_at, DROP COLUMN representative_by`);
      await migrate.query(`ALTER TABLE themes DROP CONSTRAINT themes_period_halves_check,
        DROP COLUMN featured_position,
        ALTER COLUMN start_date SET NOT NULL, ALTER COLUMN end_date SET NOT NULL`);
      const { rows: before } = await migrate.query(THEME_ROWS);
      const { rows: markets } = await migrate.query(MARKET_ROWS);
      const { rows: counts } = await migrate.query(COUNTS);
      const { rows: triggers } = await migrate.query(TRIGGERS);
      expect(before).toHaveLength(6);

      for (const statement of statements) await migrate.query(statement);

      expect((await migrate.query(THEME_ROWS)).rows).toEqual(before);
      expect((await migrate.query(NEW_COLUMNS)).rows).toEqual([
        {
          positions: [null, null],
          representative_at: [null, null, null],
          representative_by: [null, null, null],
        },
      ]);
      expect((await migrate.query(MARKET_ROWS)).rows).toEqual(markets);
      expect((await migrate.query(COUNTS)).rows).toEqual(counts);
      expect((await migrate.query(TRIGGERS)).rows).toEqual(triggers);
    } finally {
      await migrate.query('ROLLBACK');
    }
  });

  it('holds both dates or neither, one representative per market and one theme per place', async () => {
    const admin = (await createUser(t.db, { role: 'admin' })).user.id;
    const dateless = await createTheme(t.db, { createdBy: admin, startDate: null, endDate: null });
    expect(dateless).toMatchObject({ startDate: null, endDate: null, featuredPosition: null });
    await expect(createTheme(t.db, { createdBy: admin, endDate: null })).rejects.toThrow();
    await expect(createTheme(t.db, { createdBy: admin, startDate: null })).rejects.toThrow();
    // The period's order still holds when there is one.
    await expect(
      createTheme(t.db, { createdBy: admin, startDate: '2026-12-02', endDate: '2026-12-01' }),
    ).rejects.toThrow();

    const other = await createTheme(t.db, { createdBy: admin, featuredPosition: 1 });
    await expect(createTheme(t.db, { createdBy: admin, featuredPosition: 1 })).rejects.toThrow();
    await expect(createTheme(t.db, { createdBy: admin, featuredPosition: 0 })).rejects.toThrow();

    const { market } = await createOpenedMarket(t.db);
    await createThemeMarket(t.db, {
      themeId: dateless.id,
      marketId: market.id,
      createdBy: admin,
      representativeBy: admin,
    });
    await expect(
      createThemeMarket(t.db, {
        themeId: other.id,
        marketId: market.id,
        createdBy: admin,
        representativeBy: admin,
      }),
    ).rejects.toThrow();
    // Not set, beside the set one: as many as the market's themes.
    await createThemeMarket(t.db, { themeId: other.id, marketId: market.id, createdBy: admin });
    // Who and when together.
    await expect(
      t.db
        .update(themeMarkets)
        .set({ representativeBy: null })
        .where(eq(themeMarkets.themeId, dateless.id)),
    ).rejects.toThrow();
    // buddha_app writes the new columns (the test's own connection is buddha_app's).
    const [moved] = await t.db
      .update(themes)
      .set({ featuredPosition: 2 })
      .where(eq(themes.id, dateless.id))
      .returning();
    expect(moved?.featuredPosition).toBe(2);
  });
});
