import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { categories } from './schema/index.js';
import { createCategory, createMarket, createOpenedMarket } from './test/factories.js';
import { connectTestDb, hasTestDb, testDbUrls, type TestDb } from './test/harness.js';

const STATEMENT_BREAKPOINT = '--> statement-breakpoint';

/** Migration 0095's statements, in order, read from the migration itself. */
function migrationStatements(): string[] {
  const migration = readFileSync(
    new URL('../drizzle/0095_category_auto_generation.sql', import.meta.url),
    'utf8',
  );
  const statements = migration
    .split(STATEMENT_BREAKPOINT)
    .map((statement) => statement.replace(/^--[^\n]*\n/gm, '').trim())
    .filter((statement) => statement !== '');
  // Two columns on `categories`: a constant default for the flag, none for the text; no UPDATE,
  // no constraint, no trigger.
  expect(statements).toEqual([
    'ALTER TABLE "categories" ADD COLUMN "auto_generation_allowed" boolean DEFAULT false NOT NULL;',
    'ALTER TABLE "categories" ADD COLUMN "scope_description" varchar(200);',
  ]);
  return statements;
}

/**
 * Every category row as it stands, with the transaction that last wrote it (`xmin`), its columns
 * but the two 0095 adds, and those two.
 */
const CATEGORY_ROWS = `SELECT id, xmin::text AS xmin,
  to_jsonb(c) - 'auto_generation_allowed' - 'scope_description' AS row,
  to_jsonb(c) ? 'auto_generation_allowed' AS has_flag,
  to_jsonb(c)->'auto_generation_allowed' AS auto_generation_allowed,
  to_jsonb(c)->'scope_description' AS scope_description
  FROM categories c ORDER BY id`;

/** One row of `CATEGORY_ROWS`. */
interface CategoryRow {
  id: number;
  xmin: string;
  row: unknown;
  has_flag: boolean;
  auto_generation_allowed: unknown;
  scope_description: unknown;
}

/** Every market row as it stands, with its writer: the category links among its columns. */
const MARKET_ROWS = `SELECT id, xmin::text AS xmin, to_jsonb(m) AS row FROM markets m ORDER BY id`;

/** How many rows the records a category write or a market leaves hold, in one read. */
const COUNTS = `SELECT (SELECT count(*) FROM admin_actions)::int AS actions,
  (SELECT count(*) FROM market_events)::int AS events,
  (SELECT count(*) FROM ledger_entries)::int AS entries,
  (SELECT count(*) FROM treasury_issuances)::int AS issuances,
  (SELECT count(*) FROM market_maker_allocations)::int AS allocations`;

/** The table's triggers, constraints and indexes, which 0095 leaves as they are. */
const GUARDS = `SELECT
  (SELECT array_agg(tgname ORDER BY tgname) FROM pg_trigger
    WHERE tgrelid = 'categories'::regclass AND NOT tgisinternal) AS triggers,
  (SELECT array_agg(conname ORDER BY conname) FROM pg_constraint
    WHERE conrelid = 'categories'::regclass) AS constraints,
  (SELECT array_agg(indexname ORDER BY indexname) FROM pg_indexes
    WHERE tablename = 'categories') AS indexes`;

/**
 * Migration 0095 (#407, ADR-0229) adds 자동 생성 허용 and 범위 설명 to `categories`. Run as the
 * migrate role (the owner) over the table as it stood before 0095 — the two columns dropped in a
 * transaction that is rolled back — holding a tree (a hidden top-level category, a sub-category)
 * with an OPEN market and a draft filed under it, as production's tree holds the 547 demo markets
 * (ADR-0214): every category reads as off with no 범위 설명, no row is rewritten (each keeps its
 * xmin and columns), no market, record, ledger or treasury row is written, and no trigger,
 * constraint or index is added (#407 AC1, M15-Q6). buddha_app writes the two columns.
 */
describe.skipIf(!hasTestDb())('migration 0095: 자동 생성 허용 and 범위 설명 (integration)', () => {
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

  it('starts every existing category off with no 범위 설명, rewriting no row', async () => {
    const statements = migrationStatements();
    const top = await createCategory(t.db, { nameKo: '정치', sortOrder: 10 });
    const leaf = await createCategory(t.db, { nameKo: '선거', parentId: top.id });
    await createCategory(t.db, { nameKo: '스포츠', sortOrder: 20, isActive: false });
    await createOpenedMarket(t.db, { categoryId: leaf.id });
    await createMarket(t.db, { status: 'draft', categoryId: leaf.id });
    await migrate.query('BEGIN');
    try {
      await migrate.query(
        `ALTER TABLE categories DROP COLUMN auto_generation_allowed, DROP COLUMN scope_description`,
      );
      const { rows: before } = await migrate.query<CategoryRow>(CATEGORY_ROWS);
      const { rows: markets } = await migrate.query(MARKET_ROWS);
      const { rows: counts } = await migrate.query(COUNTS);
      const { rows: guards } = await migrate.query(GUARDS);
      expect(before.length).toBeGreaterThanOrEqual(3);
      expect(before.every((row) => !row.has_flag)).toBe(true);
      expect(markets).toHaveLength(2);

      for (const statement of statements) await migrate.query(statement);

      expect((await migrate.query<CategoryRow>(CATEGORY_ROWS)).rows).toEqual(
        before.map((row) => ({
          ...row,
          has_flag: true,
          auto_generation_allowed: false,
          scope_description: null,
        })),
      );
      expect((await migrate.query(MARKET_ROWS)).rows).toEqual(markets);
      expect((await migrate.query(COUNTS)).rows).toEqual(counts);
      expect((await migrate.query(GUARDS)).rows).toEqual(guards);
      // A category made after 0095 starts off too.
      const { rows: made } = await migrate.query(
        `INSERT INTO categories (slug, name_ko) VALUES ('m0095-new', '새 분류')
          RETURNING auto_generation_allowed, scope_description`,
      );
      expect(made).toEqual([{ auto_generation_allowed: false, scope_description: null }]);
    } finally {
      await migrate.query('ROLLBACK');
    }
  });

  it('lets buddha_app write both columns, and holds the 범위 설명 to 200 characters', async () => {
    const category = await createCategory(t.db);
    const [written] = await t.db
      .update(categories)
      .set({ autoGenerationAllowed: true, scopeDescription: '선거, 정책 발표' })
      .where(eq(categories.id, category.id))
      .returning();
    expect(written).toMatchObject({
      autoGenerationAllowed: true,
      scopeDescription: '선거, 정책 발표',
    });
    await expect(
      t.db
        .update(categories)
        .set({ scopeDescription: '가'.repeat(201) })
        .where(eq(categories.id, category.id)),
    ).rejects.toThrow();
    const { rows } = await migrate.query(
      `SELECT c.column_name AS column, p.privilege,
          has_column_privilege('buddha_app', 'categories', c.column_name, p.privilege) AS held
        FROM unnest(ARRAY['auto_generation_allowed', 'scope_description']) AS c(column_name)
        CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE']) AS p(privilege)
        ORDER BY 1, 2`,
    );
    expect(rows).toHaveLength(6);
    expect(rows.every((row: { held: boolean }) => row.held)).toBe(true);
  });
});
