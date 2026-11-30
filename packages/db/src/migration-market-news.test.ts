import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';

/*
 * The migration of #82's 관련 소식 (ADR-0184): 0086, generated on top of #146's 0085 (ADR-0184
 * I-21). Found by its journal tag rather than by number, so a later restack that moves it does not
 * break this test.
 */

const STATEMENT_BREAKPOINT = '--> statement-breakpoint';

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

const JOURNAL = JSON.parse(
  readFileSync(new URL('../drizzle/meta/_journal.json', import.meta.url), 'utf8'),
) as { entries: JournalEntry[] };

const ENTRY = JOURNAL.entries.find((entry) => /^\d{4}_market_news$/.test(entry.tag));

const MIGRATION = ENTRY
  ? readFileSync(new URL(`../drizzle/${ENTRY.tag}.sql`, import.meta.url), 'utf8')
  : '';

/** A statement without its `--` comment lines: what it runs. */
const codeOf = (statement: string) =>
  statement
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n')
    .trim();

/** The migration's statements, in order, without their comments. */
const STATEMENTS = MIGRATION.split(STATEMENT_BREAKPOINT)
  .map(codeOf)
  .filter((statement) => statement !== '');

describe('the market news migration (#82, ADR-0184; static)', () => {
  it('is in the journal once, after every migration before it', () => {
    expect(ENTRY).toBeDefined();
    expect(JOURNAL.entries.filter((entry) => entry.tag.endsWith('_market_news'))).toHaveLength(1);
    // 0086, after #146's 0085 (ADR-0184 I-21).
    expect(ENTRY!.idx).toBe(86);
    for (const entry of JOURNAL.entries.filter((other) => other.idx < ENTRY!.idx)) {
      expect(entry.when, entry.tag).toBeLessThan(ENTRY!.when);
    }
  });

  it('heads its file with the hand-edited header naming its number', () => {
    expect(MIGRATION.startsWith('-- #82 ')).toBe(true);
    expect(MIGRATION).toContain('ADR-0184');
    expect(MIGRATION).toContain('-- Number: 0086, ');
  });

  it('is the generated table, its two keys and its index, and nothing else', () => {
    expect(STATEMENTS).toHaveLength(4);
    expect(STATEMENTS[0]).toMatch(/^CREATE TABLE "market_news" \(/);
    for (const constraint of [
      `CONSTRAINT "market_news_title_check" CHECK (btrim("market_news"."title") <> '')`,
      `CONSTRAINT "market_news_source_name_check" CHECK (btrim("market_news"."source_name") <> '')`,
      `CONSTRAINT "market_news_source_url_check" CHECK ("market_news"."source_url" ~* '^https?://')`,
      `CONSTRAINT "market_news_published_at_check" CHECK ("market_news"."published_at" <= coalesce("market_news"."edited_at", "market_news"."created_at"))`,
    ]) {
      expect(STATEMENTS[0]).toContain(constraint);
    }
    expect(STATEMENTS.slice(1)).toEqual([
      'ALTER TABLE "market_news" ADD CONSTRAINT "market_news_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;',
      'ALTER TABLE "market_news" ADD CONSTRAINT "market_news_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;',
      'CREATE INDEX "market_news_market_id_published_at_idx" ON "market_news" USING btree ("market_id","published_at" desc,"created_at" desc,"id" desc);',
    ]);
  });

  it('changes no row and no other table, and no privilege (additive: no reset)', () => {
    const forbidden: [string, RegExp][] = [
      ['UPDATE … SET', /\bUPDATE\b[^;]*\bSET\b/i],
      ['INSERT', /\bINSERT\b/i],
      ['DELETE FROM', /\bDELETE\s+FROM\b/i],
      ['TRUNCATE', /\bTRUNCATE\b/i],
      ['DROP', /\bDROP\b/i],
      ['GRANT', /\bGRANT\b/i],
      ['REVOKE', /\bREVOKE\b/i],
      ['TRIGGER', /\bTRIGGER\b/i],
      ['TYPE', /\bCREATE\s+TYPE\b/i],
    ];
    const hits = STATEMENTS.flatMap((code, index) => [
      ...forbidden
        .filter(([, pattern]) => pattern.test(code))
        .map(([name]) => `statement ${String(index)}: ${name}`),
      ...[...code.matchAll(/\b(?:TABLE|ON)\s+"(\w+)"/g)]
        .filter((match) => match[1] !== 'market_news')
        .map((match) => `statement ${String(index)}: ${match[1]!}`),
    ]);
    expect(hits).toEqual([]);
  });
});

describe.skipIf(!hasTestDb())('the market news migration (#82; integration)', () => {
  let t: TestDb;

  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close(); // undefined when beforeAll timed out waiting for the file lock
  });

  it('is applied to the test database with its index on the public order', async () => {
    const { rows } = await t.db.execute<{ definition: string }>(sql`
      SELECT indexdef AS definition FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'market_news' ORDER BY indexname`);
    expect(rows.map((row) => row.definition)).toEqual([
      'CREATE INDEX market_news_market_id_published_at_idx ON public.market_news USING btree (market_id, published_at DESC, created_at DESC, id DESC)',
      'CREATE UNIQUE INDEX market_news_pkey ON public.market_news USING btree (id)',
    ]);
  });
});
