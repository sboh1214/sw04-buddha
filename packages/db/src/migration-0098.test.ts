import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { allowedSources, interestKeywords } from './schema/index.js';
import { createCategory, createOpenedMarket, createUser } from './test/factories.js';
import { connectTestDb, hasTestDb, testDbUrls, type TestDb } from './test/harness.js';

/*
 * Migration 0098 (#434, ADR-0233): the 허용 출처 and 관심 키워드 tables. Additive — two new tables,
 * DELETE taken from buddha_app on them and UPDATE narrowed to the columns an edit or a switch
 * writes — and it writes no row anywhere.
 */

const STATEMENT_BREAKPOINT = '--> statement-breakpoint';
const FILE = '0098_allowed_sources.sql';
const MIGRATION = readFileSync(new URL(`../drizzle/${FILE}`, import.meta.url), 'utf8');

/** A statement without its `--` comment lines: what it runs. */
const codeOf = (statement: string) =>
  statement
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n')
    .trim();

const STATEMENTS = MIGRATION.split(STATEMENT_BREAKPOINT)
  .map(codeOf)
  .filter((statement) => statement !== '');

const NEW_TABLES = ['allowed_sources', 'interest_keywords'];

/** Every market and category row with the transaction that last wrote it (`xmin`). */
const ROWS = `SELECT 'market' AS kind, id::text, xmin::text AS xmin FROM markets
  UNION ALL SELECT 'category', id::text, xmin::text FROM categories ORDER BY 1, 2`;

/** How many rows the tables a deploy must not touch hold, in one read. */
const COUNTS = `SELECT (SELECT count(*) FROM ledger_entries)::int AS entries,
  (SELECT count(*) FROM market_maker_allocations)::int AS allocations,
  (SELECT count(*) FROM admin_actions)::int AS actions,
  (SELECT count(*) FROM market_events)::int AS events,
  (SELECT count(*) FROM release_settings)::int AS settings`;

describe('migration 0098: 허용 출처와 관심 키워드 (#434, ADR-0233; static)', () => {
  it('heads its file with the hand-edited header', () => {
    expect(MIGRATION.startsWith('-- #434 ')).toBe(true);
    expect(MIGRATION).toContain('ADR-0233');
  });

  it('is the two tables, their keys and indexes and the narrowed grants, and nothing else', () => {
    expect(STATEMENTS).toHaveLength(14);
    expect(STATEMENTS[0]).toMatch(/^CREATE TABLE "allowed_sources" \(/);
    expect(STATEMENTS[1]).toMatch(/^CREATE TABLE "interest_keywords" \(/);
    expect(STATEMENTS.slice(2)).toEqual([
      'ALTER TABLE "allowed_sources" ADD CONSTRAINT "allowed_sources_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE restrict ON UPDATE no action;',
      'ALTER TABLE "allowed_sources" ADD CONSTRAINT "allowed_sources_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;',
      'ALTER TABLE "interest_keywords" ADD CONSTRAINT "interest_keywords_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE restrict ON UPDATE no action;',
      'ALTER TABLE "interest_keywords" ADD CONSTRAINT "interest_keywords_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;',
      'CREATE UNIQUE INDEX "allowed_sources_feed_url_key" ON "allowed_sources" USING btree ("feed_url");',
      'CREATE UNIQUE INDEX "allowed_sources_domain_no_feed_key" ON "allowed_sources" USING btree ("domain") WHERE "allowed_sources"."feed_url" IS NULL;',
      'CREATE UNIQUE INDEX "allowed_sources_one_wire_on" ON "allowed_sources" USING btree ("kind") WHERE "allowed_sources"."kind" = \'wire\' AND "allowed_sources"."enabled";',
      'CREATE UNIQUE INDEX "interest_keywords_keyword_key" ON "interest_keywords" USING btree (lower("keyword"));',
      'REVOKE DELETE, UPDATE ON TABLE "allowed_sources" FROM buddha_app;',
      'REVOKE DELETE, UPDATE ON TABLE "interest_keywords" FROM buddha_app;',
      'GRANT UPDATE ("name", "kind", "method", "feed_url", "category_id", "night_collection", "expected_interval_minutes", "enabled", "updated_by", "updated_at") ON TABLE "allowed_sources" TO buddha_app;',
      'GRANT UPDATE ("category_id", "enabled", "updated_by", "updated_at") ON TABLE "interest_keywords" TO buddha_app;',
    ]);
  });

  it('writes no row and alters no existing table (additive: no reset)', () => {
    const forbidden: [string, RegExp][] = [
      ['UPDATE … SET', /\bUPDATE\b[^;]*\bSET\b/i],
      ['INSERT', /\bINSERT\b/i],
      ['DELETE FROM', /\bDELETE\s+FROM\b/i],
      ['TRUNCATE', /\bTRUNCATE\b/i],
      ['DROP', /\bDROP\b/i],
      ['TRIGGER', /\bTRIGGER\b/i],
      ['FUNCTION', /\bFUNCTION\b/i],
    ];
    const hits = STATEMENTS.flatMap((code, index) => [
      ...forbidden
        .filter(([, pattern]) => pattern.test(code))
        .map(([name]) => `statement ${String(index)}: ${name}`),
      // A GRANT gives buddha_app back only some of what a REVOKE here took, on a new table.
      ...(/\bGRANT\b/i.test(code) &&
      !/^GRANT UPDATE \([^)]*\) ON TABLE "\w+" TO buddha_app;$/.test(code)
        ? [`statement ${String(index)}: GRANT`]
        : []),
      ...[...code.matchAll(/\b(?:ALTER TABLE|ON TABLE|ON)\s+"(\w+)"/g)]
        .filter((match) => !NEW_TABLES.includes(match[1]!))
        .map((match) => `statement ${String(index)}: ${match[1]!}`),
    ]);
    expect(hits).toEqual([]);
  });
});

/**
 * On a database in use — an OPEN market with its bot allocation, as production's 547 are
 * (ADR-0214), and its categories — the file run again (the two tables dropped in a transaction that
 * is rolled back, as the migrate role) writes no row of any market, category, ledger, allocation,
 * admin record, event or release setting, and leaves the new tables empty.
 */
describe.skipIf(!hasTestDb())('migration 0098 (integration)', () => {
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

  it('adds both tables empty and writes no other row', async () => {
    await createOpenedMarket(t.db);
    await createCategory(t.db, { nameKo: '정치' });
    await migrate.query('BEGIN');
    try {
      await migrate.query('DROP FUNCTION revoke_series_plan_input() CASCADE'); // 0113
      await migrate.query(
        'DROP TABLE series_plan_inputs, series_ideas, series_plans, series_plan_approvals',
      );
      await migrate.query('DROP TABLE series_schedule_results, series_schedule_runs'); // 0112
      await migrate.query('DROP TABLE series_occurrences, series_rule_versions, series'); // 0111
      await migrate.query('DROP TABLE draft_reviews'); // 0110
      // Restore the schema preceding 0098 in this rolled-back transaction: 0102 adds
      // references from the collection tables to allowed_sources.
      await migrate.query(
        'DROP TABLE issue_draft_match_blocks, issue_question_dismissals, urgent_issue_results, urgent_issue_requests',
      ); // 0109
      await migrate.query('DROP TABLE issue_stage_decisions, issue_question_candidates'); // 0108
      await migrate.query('DROP TABLE issue_draft_runs'); // 0107 references issues and items.
      // 0105 references collected items and sources. Remove its children first.
      await migrate.query(
        'DROP TABLE issue_evidence, issue_promotions, issue_groups, source_article_approvals',
      );
      await migrate.query('DROP TABLE calendar_event_sources'); // Also references sources (0103).
      await migrate.query('DROP TABLE collection_observations, collection_runs, collected_items');
      await migrate.query('DROP TABLE allowed_sources, interest_keywords');
      const { rows: before } = await migrate.query(ROWS);
      const { rows: counts } = await migrate.query(COUNTS);
      expect(before.length).toBeGreaterThanOrEqual(3);
      expect(counts[0]).toMatchObject({ allocations: 1 });

      for (const statement of STATEMENTS) await migrate.query(statement);

      expect((await migrate.query(ROWS)).rows).toEqual(before);
      expect((await migrate.query(COUNTS)).rows).toEqual(counts);
      const { rows: empty } = await migrate.query<{ n: number }>(
        'SELECT (SELECT count(*) FROM allowed_sources) + (SELECT count(*) FROM interest_keywords) AS n',
      );
      expect(Number(empty[0]!.n)).toBe(0);
    } finally {
      await migrate.query('ROLLBACK');
    }
  });

  it('holds a source to its lists and bounds, one per address, and a keyword one per text', async () => {
    const admin = (await createUser(t.db, { role: 'admin' })).user.id;
    const insert = (values: Partial<typeof allowedSources.$inferInsert>) =>
      t.db.insert(allowedSources).values({
        name: '한국은행',
        kind: 'official',
        domain: 'bok.or.kr',
        method: 'rss',
        expectedIntervalMinutes: 60,
        updatedBy: admin,
        ...values,
      });
    await insert({});
    const [row] = await t.db.select().from(allowedSources);
    // Off and an admin's own unless said otherwise; no night collection.
    expect(row).toMatchObject({ enabled: false, suggested: false, nightCollection: false });
    // A host holds one source with no address (I-4) …
    await expect(insert({ name: '다른 이름' })).rejects.toMatchObject({
      cause: { code: '23505', constraint: 'allowed_sources_domain_no_feed_key' },
    });
    // … and any number with one each: a gateway serving several bodies' APIs.
    const gateway = 'https://apis.data.go.kr';
    await insert({
      name: '기상청 단기예보',
      domain: 'apis.data.go.kr',
      method: 'api',
      feedUrl: `${gateway}/1360000/VilageFcstInfoService_2.0/getVilageFcst?serviceKey={key}`,
    });
    await insert({
      name: '에어코리아 대기오염정보',
      domain: 'apis.data.go.kr',
      method: 'api',
      feedUrl: `${gateway}/B552584/ArpltnInforInqireSvc/getCtprvnRltmMesureDnsty?serviceKey={key}`,
    });
    await insert({ name: '공공데이터포털', domain: 'apis.data.go.kr' });
    // One source per address, whatever its host says.
    await expect(
      insert({
        name: '정책브리핑',
        domain: 'korea.kr',
        feedUrl: 'https://korea.kr/rss/a.xml',
      }).then(() =>
        insert({ name: '정책 둘', domain: 'news.korea.kr', feedUrl: 'https://korea.kr/rss/a.xml' }),
      ),
    ).rejects.toMatchObject({
      cause: { code: '23505', constraint: 'allowed_sources_feed_url_key' },
    });
    const refused: Partial<typeof allowedSources.$inferInsert>[] = [
      { domain: 'www.korea.kr' },
      { domain: 'Korea.kr' },
      { domain: 'localhost' },
      { domain: '127.0.0.1' },
      { domain: 'korea.kr/briefing' },
      { domain: 'a.kr', kind: 'blog' },
      { domain: 'b.kr', method: 'crawl' },
      { domain: 'c.kr', name: '  ' },
      { domain: 'd.kr', feedUrl: 'ftp://d.kr/feed' },
      { domain: 'e.kr', expectedIntervalMinutes: 14 },
      { domain: 'f.kr', expectedIntervalMinutes: 527041 },
    ];
    for (const values of refused) {
      await expect(insert(values), JSON.stringify(values)).rejects.toMatchObject({
        cause: { code: '23514' },
      });
    }
    await insert({ domain: 'xn--3e0b707e.kr', expectedIntervalMinutes: 527040 });
    await insert({ domain: 'ecos.bok.or.kr', feedUrl: 'HTTPS://ecos.bok.or.kr/api' });
    // M15-Q3 '통신사 1곳': any number of wire services listed, one of them on.
    await insert({ domain: 'yna.co.kr', kind: 'wire', enabled: true });
    await insert({ domain: 'newsis.com', kind: 'wire' });
    await expect(insert({ domain: 'news1.kr', kind: 'wire', enabled: true })).rejects.toMatchObject(
      { cause: { code: '23505', constraint: 'allowed_sources_one_wire_on' } },
    );
    await insert({ domain: 'daily.co.kr', kind: 'press', enabled: true });

    await t.db.insert(interestKeywords).values({ keyword: 'AI' });
    await expect(t.db.insert(interestKeywords).values({ keyword: 'ai' })).rejects.toMatchObject({
      cause: { code: '23505', constraint: 'interest_keywords_keyword_key' },
    });
    await expect(t.db.insert(interestKeywords).values({ keyword: ' ' })).rejects.toMatchObject({
      cause: { code: '23514' },
    });
  });

  it('lets the app change what an edit or a switch writes, never a domain or a text, and never remove a row', async () => {
    await t.db.insert(allowedSources).values({
      name: '연합뉴스',
      kind: 'wire',
      domain: 'yna.co.kr',
      method: 'rss',
      expectedIntervalMinutes: 60,
    });
    await t.db.insert(interestKeywords).values({ keyword: '수능' });
    await t.db.execute(sql`UPDATE allowed_sources SET enabled = true, name = '연합뉴스 전체',
      kind = 'wire', method = 'rss', feed_url = 'https://www.yna.co.kr/rss/news.xml',
      category_id = NULL, night_collection = false, expected_interval_minutes = 30,
      updated_by = NULL, updated_at = now()`);
    await t.db.execute(sql`UPDATE interest_keywords SET enabled = true, category_id = NULL,
      updated_by = NULL, updated_at = now()`);
    // FOR NO KEY UPDATE, as the API locks a row before it writes it.
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT id FROM allowed_sources FOR NO KEY UPDATE`);
      await tx.execute(sql`SELECT id FROM interest_keywords FOR NO KEY UPDATE`);
    });
    for (const write of [
      `UPDATE allowed_sources SET domain = 'yonhapnews.co.kr'`,
      'UPDATE allowed_sources SET suggested = true',
      'UPDATE allowed_sources SET created_at = now()',
      'UPDATE allowed_sources SET id = id + 1',
      `UPDATE interest_keywords SET keyword = '수학능력시험'`,
      'UPDATE interest_keywords SET created_at = now()',
      ...NEW_TABLES.map((table) => `DELETE FROM ${table}`),
    ]) {
      await expect(t.db.execute(sql.raw(write)), write).rejects.toMatchObject({
        cause: { code: '42501' },
      });
    }
  });
});
