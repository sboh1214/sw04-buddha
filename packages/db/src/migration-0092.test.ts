import { readFileSync } from 'node:fs';
import { MARKET_VALIDATION_CHECKS, validationSeverity } from '@buddha/shared';
import { sql } from 'drizzle-orm';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { marketValidationRuns } from './schema/index.js';
import {
  createMarket,
  createMarketInReview,
  createOpenedMarket,
  createScheduledMarket,
  createSeedScheduledMarket,
  createUser,
} from './test/factories.js';
import { connectTestDb, hasTestDb, testDbUrls, type TestDb } from './test/harness.js';

/*
 * Migration 0092 (#402, ADR-0224): the 자동 검증 기록 `market_validation_runs`. Found by its number
 * and tag, as 0091's test finds its file.
 */

const STATEMENT_BREAKPOINT = '--> statement-breakpoint';
const FILE = '0092_market_validation_runs.sql';
const MIGRATION = readFileSync(new URL(`../drizzle/${FILE}`, import.meta.url), 'utf8');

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

/**
 * Every market row as it stands, with the transaction that last wrote it (`xmin`): an UPDATE —
 * and so any row trigger — would show as a new xmin.
 */
const MARKET_ROWS = `SELECT id, xmin::text AS xmin, to_jsonb(m) AS row FROM markets m ORDER BY id`;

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

/** A run's checks: every check of the list, `failing` failed. */
function checksOf(failing: readonly string[] = []) {
  return MARKET_VALIDATION_CHECKS.map((check) => ({
    check,
    severity: validationSeverity(check),
    passed: !failing.includes(check),
    details: failing.includes(check) ? ['x'] : [],
  }));
}

describe('migration 0092: 자동 검증 기록 (#402, ADR-0224; static)', () => {
  it('heads its file with the hand-edited header', () => {
    expect(MIGRATION.startsWith('-- #402 ')).toBe(true);
    expect(MIGRATION).toContain('ADR-0224');
  });

  it('is the table, its two keys, its index and the append-only grant, and nothing else', () => {
    expect(STATEMENTS).toHaveLength(5);
    expect(STATEMENTS[0]).toMatch(/^CREATE TABLE "market_validation_runs" \(/);
    expect(STATEMENTS.slice(1)).toEqual([
      'ALTER TABLE "market_validation_runs" ADD CONSTRAINT "market_validation_runs_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;',
      'ALTER TABLE "market_validation_runs" ADD CONSTRAINT "market_validation_runs_ran_by_user_id_fk" FOREIGN KEY ("ran_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;',
      'CREATE INDEX "market_validation_runs_market_id_idx" ON "market_validation_runs" USING btree ("market_id","content_version","ran_at");',
      'REVOKE UPDATE, DELETE ON TABLE "market_validation_runs" FROM buddha_app;',
    ]);
  });

  it('changes no row, no other table and no trigger (additive: no reset)', () => {
    const forbidden: [string, RegExp][] = [
      ['UPDATE … SET', /\bUPDATE\b[^;]*\bSET\b/i],
      ['INSERT', /\bINSERT\b/i],
      ['DELETE FROM', /\bDELETE\s+FROM\b/i],
      ['TRUNCATE', /\bTRUNCATE\b/i],
      ['DROP', /\bDROP\b/i],
      ['GRANT', /\bGRANT\b/i],
      ['TRIGGER', /\bTRIGGER\b/i],
      ['FUNCTION', /\bFUNCTION\b/i],
      ['TYPE', /\bCREATE\s+TYPE\b/i],
    ];
    const hits = STATEMENTS.flatMap((code, index) => [
      ...forbidden
        .filter(([, pattern]) => pattern.test(code))
        .map(([name]) => `statement ${String(index)}: ${name}`),
      ...[...code.matchAll(/\b(?:TABLE|ON)\s+"(\w+)"/g)]
        .filter((match) => match[1] !== 'market_validation_runs')
        .map((match) => `statement ${String(index)}: ${match[1]!}`),
    ]);
    expect(hits).toEqual([]);
  });
});

/**
 * Every market there — a draft, one in REVIEW, an approved SCHEDULED one, a seed 개장 예정 one and an
 * OPEN one with its bot allocation and its v1, as production's 547 seed markets are (ADR-0214) —
 * stays as it is, and no row is written: not a market (its xmin stays), a rule version, a ledger
 * entry, a treasury issuance, an allocation, a supply marker, an admin record, an event or a
 * request. The table dropped in a transaction that is rolled back, as the migrate role (the owner),
 * and then the whole file is run there.
 */
describe.skipIf(!hasTestDb())('migration 0092: 자동 검증 기록 (integration)', () => {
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

  it('adds the table empty and writes no row of any market', async () => {
    await createMarket(t.db, { status: 'draft' });
    await createMarketInReview(t.db);
    await createScheduledMarket(t.db);
    await createSeedScheduledMarket(t.db);
    await createOpenedMarket(t.db);
    await migrate.query('BEGIN');
    try {
      await migrate.query('DROP TABLE market_validation_runs');
      const { rows: before } = await migrate.query(MARKET_ROWS);
      const { rows: counts } = await migrate.query(COUNTS);
      expect(before).toHaveLength(5);
      expect(counts[0]).toMatchObject({ allocations: 1, rule_versions: 1 });

      for (const statement of STATEMENTS) await migrate.query(statement);

      expect((await migrate.query(MARKET_ROWS)).rows).toEqual(before);
      expect((await migrate.query(COUNTS)).rows).toEqual(counts);
      const { rows: runs } = await migrate.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM market_validation_runs',
      );
      expect(runs).toEqual([{ n: 0 }]);
    } finally {
      await migrate.query('ROLLBACK');
    }
  });

  it('holds a run to its occasion: an approval with no error, its 경고 무시 사유 exactly', async () => {
    const admin = (await createUser(t.db, { role: 'admin' })).user.id;
    const market = await createMarket(t.db, { status: 'draft', createdBy: admin });
    const run = (values: Partial<typeof marketValidationRuns.$inferInsert>) =>
      t.db.insert(marketValidationRuns).values({
        marketId: market.id,
        contentVersion: 1,
        occasion: 'submission',
        result: 'passed',
        checks: checksOf(),
        ranBy: admin,
        ...values,
      });
    // A draft version and a submission are stored whatever they found; an approval passed or
    // with its reason.
    await run({ occasion: 'draft', result: 'errors', checks: checksOf(['requiredItems']) });
    await run({});
    await run({ result: 'errors', checks: checksOf(['knownResultByDate']) });
    await run({ result: 'warnings', checks: checksOf(['exceptionCases']) });
    await run({ occasion: 'approval' });
    await run({
      occasion: 'approval',
      result: 'warnings',
      checks: checksOf(['titleComparison']),
      warningReason: '제목은 운영 관행대로 둔다',
    });
    const refused = [
      { contentVersion: 0 },
      { occasion: 'opening' },
      { result: 'failed' },
      { checks: { requiredItems: [] } as never },
      // An approval with an error went through: never.
      { occasion: 'approval', result: 'errors' },
      // The reason: on an approval with warnings, and only there, never blank.
      { occasion: 'approval', result: 'warnings' },
      { occasion: 'approval', result: 'warnings', warningReason: '  ' },
      { occasion: 'approval', warningReason: '경고 없음' },
      { result: 'warnings', warningReason: '제출에는 사유가 없다' },
      { occasion: 'draft', result: 'warnings', warningReason: '초안에는 사유가 없다' },
    ];
    for (const values of refused) {
      await expect(run(values), JSON.stringify(values)).rejects.toMatchObject({
        cause: { code: '23514' },
      });
    }
    // RESTRICT both ways: no market or account it names is removed under it.
    await expect(run({ ranBy: 'no-such-account' })).rejects.toMatchObject({
      cause: { code: '23503' },
    });
  });

  it('is append-only for the app: a run is never changed or removed', async () => {
    const admin = (await createUser(t.db, { role: 'admin' })).user.id;
    const market = await createMarket(t.db, { status: 'draft', createdBy: admin });
    await t.db.insert(marketValidationRuns).values({
      marketId: market.id,
      contentVersion: 1,
      occasion: 'submission',
      result: 'passed',
      checks: checksOf(),
      ranBy: admin,
    });
    await expect(
      t.db.execute(sql`UPDATE market_validation_runs SET result = 'errors'`),
    ).rejects.toMatchObject({ cause: { code: '42501' } });
    await expect(t.db.execute(sql`DELETE FROM market_validation_runs`)).rejects.toMatchObject({
      cause: { code: '42501' },
    });
  });
});
