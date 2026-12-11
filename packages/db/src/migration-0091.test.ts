import { readFileSync } from 'node:fs';
import { isBackgroundLink, RULE_VERSION_ITEMS } from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { allowRuleSupplement } from './market-rules-content.js';
import { marketRuleVersions, markets, profiles } from './schema/index.js';
import {
  createMarket,
  createMarketInReview,
  createOpenedMarket,
  createScheduledMarket,
  createSeedScheduledMarket,
  createUser,
} from './test/factories.js';
import { connectTestDb, hasTestDb, testDbUrls, type TestDb } from './test/harness.js';

const STATEMENT_BREAKPOINT = '--> statement-breakpoint';

/** A migration's statements, in order, read from the file. */
function statementsOf(file: string): string[] {
  return readFileSync(new URL(`../drizzle/${file}`, import.meta.url), 'utf8')
    .split(STATEMENT_BREAKPOINT)
    .map((statement) => statement.trim())
    .filter((statement) => statement !== '');
}

/** Migration 0091's statements. */
function migrationStatements(): string[] {
  const statements = statementsOf('0091_background_links_assigned_admin.sql');
  expect(statements.join('\n')).toContain(
    `ADD COLUMN "background_links" jsonb DEFAULT '[]'::jsonb NOT NULL`,
  );
  return statements;
}

/** 0090's rule-version guard — its last three statements: the function, DROP and CREATE. */
function guardBefore0091(): string[] {
  const statements = statementsOf('0090_rule_fields.sql');
  const start = statements.findIndex((statement) =>
    statement.includes('CREATE OR REPLACE FUNCTION markets_keep_rule_version()'),
  );
  const guard = statements.slice(start, start + 3);
  expect(guard[2]).toContain('CREATE TRIGGER markets_keep_rule_version');
  expect(guard.join('\n')).not.toContain('background_links');
  return guard;
}

/** The columns 0091 adds: a row compared before and after leaves them out. */
const ADDED = `'background_links' - 'assigned_admin_id'`;

/**
 * Every market row as it stands, but the new columns, with the transaction that last wrote it
 * (`xmin`): an UPDATE — and so any row trigger — would show as a new xmin.
 */
const MARKET_ROWS = `SELECT id, xmin::text AS xmin, to_jsonb(m) - ${ADDED} AS row
  FROM markets m ORDER BY id`;

/** Every rule version as it stands, with its xmin: none is rewritten. */
const VERSION_ROWS = `SELECT market_id, version, xmin::text AS xmin, content, changed_items
  FROM market_rule_versions ORDER BY market_id, version`;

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

/** RULE_VERSION_ITEMS before #401, as 0090's CHECK listed them. */
const ITEMS_BEFORE_0091 = RULE_VERSION_ITEMS.filter((item) => item !== 'backgroundLinks');

const integrity = (pattern: RegExp) => ({
  cause: { code: '23000', message: expect.stringMatching(pattern) as unknown },
});
/** `asOwner` rejects with the driver's error itself. */
const checkViolation = { code: '23514', constraint: 'markets_background_links_check' };

/**
 * Migration 0091 (#401, ADR-0222) adds the 배경 근거 링크 and the 담당 관리자. Every market there —
 * a draft, one in REVIEW, an approved SCHEDULED one, a seed 개장 예정 one and an OPEN one with its
 * bot allocation and its v1, as production's 547 seed markets are (ADR-0214) — gets no links and
 * no 담당 관리자, and no row is written: not a market (its xmin stays), its content version, a rule
 * version, a ledger entry, a treasury issuance, an allocation, a supply marker, an admin record,
 * an event or a request. Recreated as it stood before 0091 in a transaction that is rolled back,
 * as the migrate role (the owner), and then the whole file is run there.
 */
describe.skipIf(!hasTestDb())('migration 0091: 근거 링크 and 담당 관리자 (integration)', () => {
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

  it('adds no links and no 담당 관리자 on every market, and writes no row', async () => {
    const statements = migrationStatements();
    await createMarket(t.db, { status: 'draft' });
    await createMarketInReview(t.db);
    await createScheduledMarket(t.db);
    await createSeedScheduledMarket(t.db);
    await createOpenedMarket(t.db);
    await migrate.query('BEGIN');
    try {
      // The schema before 0091: 0090's guard and CHECK, and no new column or trigger.
      for (const statement of guardBefore0091()) await migrate.query(statement);
      await migrate.query(
        `DROP TRIGGER markets_assigned_admin_is_admin_insert ON markets;
         DROP TRIGGER markets_assigned_admin_is_admin_update ON markets;
         DROP FUNCTION markets_assigned_admin_is_admin()`,
      );
      await migrate.query(
        'ALTER TABLE market_rule_versions DROP CONSTRAINT market_rule_versions_changed_items_check',
      );
      // A v1 as one recorded before #401 holds it: no key of the new item.
      await migrate.query(
        `ALTER TABLE market_rule_versions DISABLE TRIGGER USER;
         UPDATE market_rule_versions SET content = content - 'backgroundLinks';
         ALTER TABLE market_rule_versions ENABLE TRIGGER USER`,
      );
      await migrate.query(
        `ALTER TABLE market_rule_versions ADD CONSTRAINT market_rule_versions_changed_items_check
         CHECK (changed_items <@ ARRAY[${ITEMS_BEFORE_0091.map((item) => `'${item}'`).join(', ')}]::text[])`,
      );
      await migrate.query(
        `ALTER TABLE markets DROP COLUMN background_links;
         ALTER TABLE markets DROP COLUMN assigned_admin_id`,
      );
      const { rows: before } = await migrate.query(MARKET_ROWS);
      const { rows: versions } = await migrate.query(VERSION_ROWS);
      const { rows: counts } = await migrate.query(COUNTS);
      expect(before).toHaveLength(5);
      expect(versions).toHaveLength(1);
      expect(counts[0]).toMatchObject({ allocations: 1, rule_versions: 1 });

      for (const statement of statements) await migrate.query(statement);

      expect((await migrate.query(MARKET_ROWS)).rows).toEqual(before);
      expect((await migrate.query(VERSION_ROWS)).rows).toEqual(versions);
      expect((await migrate.query(COUNTS)).rows).toEqual(counts);
      const { rows: added } = await migrate.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM markets
         WHERE background_links = '[]'::jsonb AND assigned_admin_id IS NULL`,
      );
      expect(added).toEqual([{ n: 5 }]);
      // content_version and rule_version as they were: in `before`, compared above.
    } finally {
      await migrate.query('ROLLBACK');
    }
  });

  it('versions the links after the open: a supplement alone changes them', async () => {
    const { market } = await createOpenedMarket(t.db);
    expect(market.ruleVersion).toBe(1);
    const [v1] = await t.db
      .select()
      .from(marketRuleVersions)
      .where(eq(marketRuleVersions.marketId, market.id));
    expect(Object.keys(v1!.content).sort()).toEqual([...RULE_VERSION_ITEMS].sort());
    expect(v1!.content.backgroundLinks).toEqual(market.backgroundLinks);
    await expect(
      t.db
        .update(markets)
        .set({ backgroundLinks: ['https://example.com/other'] })
        .where(eq(markets.id, market.id)),
    ).rejects.toMatchObject(integrity(/its rules change by an approved supplement only/));
    // The same value is no change; under the supplement's setting, a change is written.
    await t.db
      .update(markets)
      .set({ backgroundLinks: market.backgroundLinks })
      .where(eq(markets.id, market.id));
    await t.db.transaction(async (tx) => {
      await allowRuleSupplement(tx, market.id);
      await tx
        .update(markets)
        .set({ backgroundLinks: ['https://example.com/other'] })
        .where(eq(markets.id, market.id));
    });
    const [row] = await t.db.select().from(markets).where(eq(markets.id, market.id));
    expect(row?.backgroundLinks).toEqual(['https://example.com/other']);
  });

  it('stores only up to five http(s) addresses without credentials', async () => {
    const market = await createMarket(t.db, { status: 'draft' });
    const write = (value: unknown) =>
      t.asOwner('UPDATE markets SET background_links = $2::jsonb WHERE id = $1', [
        market.id,
        JSON.stringify(value),
      ]);
    for (const value of [
      [],
      ['https://example.com/a', 'HTTP://EXAMPLE.COM'],
      ['https://example.com/a?b=c@d#e'],
      Array.from({ length: 5 }, (_, i) => `https://example.com/${i}`),
    ]) {
      await expect(write(value), JSON.stringify(value)).resolves.toMatchObject({ rowCount: 1 });
    }
    for (const value of [
      ['javascript:alert(1)'],
      ['data:text/html,x'],
      ['//example.com/a'],
      ['https://user:pass@example.com/'],
      ['https://user@example.com/'],
      ['https://exa mple.com/'],
      ['https://example.com/a\nb'],
      [1],
      [null],
      { url: 'https://example.com' },
      'https://example.com',
      Array.from({ length: 6 }, (_, i) => `https://example.com/${i}`),
    ]) {
      await expect(write(value), JSON.stringify(value)).rejects.toMatchObject(checkViolation);
    }
  });

  it('refuses no link the API takes: the API refuses every character the CHECK does', async () => {
    // The CHECK's [:space:] and [:cntrl:] follow the database's locale — under en_US.utf8, as here
    // and in production, C1, U+2000–U+200A, U+2028/2029, U+205F and U+3000 too. A link the API
    // took with one of them inside would fail the write with 23514, a 500 (ADR-0222 decision 3).
    // Every code point, in the path and in the host, read through the CHECK's own expression.
    const {
      rows: [constraint],
    } = await migrate.query<{ expr: string }>(
      `SELECT pg_get_expr(conbin, conrelid) AS expr FROM pg_constraint
       WHERE conname = 'markets_background_links_check'`,
    );
    for (const [before, after] of [
      ['https://example.com/a', 'b'],
      ['https://exa', 'mple.com/'],
    ] as const) {
      const { rows } = await migrate.query<{ cp: number }>(
        `SELECT cp FROM generate_series(1, 1114111) AS cp
         CROSS JOIN LATERAL (
           SELECT jsonb_build_array($1::text || chr(cp) || $2::text) AS background_links
         ) AS probe
         WHERE cp NOT BETWEEN 55296 AND 57343 AND NOT (${constraint!.expr})
         ORDER BY cp`,
        [before, after],
      );
      const refused = rows.map((row) => row.cp);
      expect(refused).toEqual(expect.arrayContaining([0x09, 0x0a, 0x20, 0x7f]));
      const taken = refused.filter((cp) =>
        isBackgroundLink(`${before}${String.fromCodePoint(cp)}${after}`),
      );
      expect(taken.map((cp) => `U+${cp.toString(16).padStart(4, '0')}`)).toEqual([]);
    }
  });

  it('names only an account that holds the admin role now', async () => {
    const admin = (await createUser(t.db, { role: 'admin' })).user.id;
    const member = (await createUser(t.db)).user.id;
    // An INSERT naming a member, or no account at all, is refused; naming none is not.
    await expect(
      createMarket(t.db, { createdBy: admin, assignedAdminId: member }),
    ).rejects.toThrow();
    await expect(
      createMarket(t.db, { createdBy: admin, assignedAdminId: 'no-such-account' }),
    ).rejects.toThrow();
    const market = await createMarket(t.db, { createdBy: admin, assignedAdminId: null });
    expect(market.assignedAdminId).toBeNull();
    const set = (assignedAdminId: string | null) =>
      t.db.update(markets).set({ assignedAdminId }).where(eq(markets.id, market.id));
    await expect(set(member)).rejects.toMatchObject(integrity(/not an admin account/));
    await set(admin);
    // The role lost afterwards leaves the market as it is: another write passes, and so does the
    // same value again; a new naming of that account does not.
    await t.db.update(profiles).set({ role: 'user' }).where(eq(profiles.userId, admin));
    await t.db.update(markets).set({ title: '다른 제목' }).where(eq(markets.id, market.id));
    await set(admin);
    await set(null);
    await expect(set(admin)).rejects.toMatchObject(integrity(/not an admin account/));
  });

  it('reads the real profiles: a temporary one naming a member an admin is not read', async () => {
    const admin = (await createUser(t.db, { role: 'admin' })).user.id;
    const member = (await createUser(t.db)).user.id;
    const market = await createMarket(t.db, { createdBy: admin, assignedAdminId: null });
    // As the app's role (buddha_app), which may create temporary tables: pg_temp comes first on a
    // session's own search_path, so a guard that left it unpinned would read this table.
    await expect(
      t.db.transaction(async (tx) => {
        await tx.execute(
          sql`CREATE TEMP TABLE profiles (user_id text, role text, closed_at timestamptz)
              ON COMMIT DROP`,
        );
        await tx.execute(sql`INSERT INTO pg_temp.profiles VALUES (${member}, 'admin', NULL)`);
        await tx.update(markets).set({ assignedAdminId: member }).where(eq(markets.id, market.id));
      }),
    ).rejects.toMatchObject(integrity(/not an admin account/));
    const [row] = await t.db.select().from(markets).where(eq(markets.id, market.id));
    expect(row?.assignedAdminId).toBeNull();
  });
});
