import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setMarketLiquidity } from './market-liquidity.js';
import { marketLiquidityVersions, markets } from './schema/index.js';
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

/** Migration 0093's statements, in order, read from the migration itself. */
function migrationStatements(): string[] {
  const migration = readFileSync(
    new URL('../drizzle/0093_approval_release.sql', import.meta.url),
    'utf8',
  );
  const statements = migration
    .split(STATEMENT_BREAKPOINT)
    .map((statement) => statement.trim())
    .filter((statement) => statement !== '');
  expect(statements).toHaveLength(3);
  for (const statement of statements) {
    // Function replacements alone: no table, row, trigger or grant statement.
    expect(statement).toMatch(/^((--[^\n]*)?\n)*CREATE OR REPLACE FUNCTION /);
    expect(statement).not.toMatch(
      /\b(UPDATE \w+ SET|INSERT INTO|DELETE FROM|ALTER TABLE|CREATE TRIGGER|DROP|GRANT|REVOKE)\b/,
    );
  }
  return statements;
}

/** Every market row as it stands, with the transaction that last wrote it (`xmin`). */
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
  (SELECT count(*) FROM market_liquidity_versions)::int AS liquidity_versions,
  (SELECT count(*) FROM market_validation_runs)::int AS validation_runs`;

/** The three functions' owner, settings and grants, which CREATE OR REPLACE keeps. */
const FUNCTIONS = `SELECT p.proname AS name, p.proowner::regrole::text AS owner,
  p.proconfig AS config, p.proacl::text[] AS acl
  FROM pg_proc p WHERE p.proname IN ('markets_keep_content_version',
    'market_liquidity_versions_check_insert', 'markets_keep_liquidity_versions')
  ORDER BY p.proname`;

const settings = {
  budgetCoin: 10_000n,
  maxLossCoin: 5_000n,
  b: 100,
  levels: 3,
  quantity: 10,
  safetyTicks: 1,
};

/**
 * Migration 0093 (#404, ADR-0226) replaces three guards in place so a market in REVIEW is edited as
 * a draft is — its 내용 버전 one up per edit, a new liquidity version — while SCHEDULED, OPEN and
 * every later status keep refusing both. Run over a draft, one in REVIEW, an approved SCHEDULED
 * one, a seed 개장 예정 one and an OPEN one with its bot allocation (production's seed markets are
 * OPEN, ADR-0214), it writes no row: not a market (its xmin stays), a ledger entry, a treasury
 * issuance, an allocation, a supply marker, an admin record, an event, a request or a version.
 * Run again as the migrate role (the owner) in a transaction that is rolled back.
 */
describe.skipIf(!hasTestDb())('migration 0093: the approval release (integration)', () => {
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

  it('replaces the three guards in place and writes no row', async () => {
    const statements = migrationStatements();
    await createMarket(t.db, { status: 'draft' });
    await createMarketInReview(t.db);
    await createScheduledMarket(t.db);
    await createSeedScheduledMarket(t.db);
    await createOpenedMarket(t.db);
    await migrate.query('BEGIN');
    try {
      const { rows: before } = await migrate.query(MARKET_ROWS);
      const { rows: counts } = await migrate.query(COUNTS);
      const { rows: functions } = await migrate.query(FUNCTIONS);
      expect(before).toHaveLength(5);
      expect(counts[0]).toMatchObject({ allocations: 1 });
      expect(functions).toHaveLength(3);

      for (const statement of statements) await migrate.query(statement);

      expect((await migrate.query(MARKET_ROWS)).rows).toEqual(before);
      expect((await migrate.query(COUNTS)).rows).toEqual(counts);
      expect((await migrate.query(FUNCTIONS)).rows).toEqual(functions);
    } finally {
      await migrate.query('ROLLBACK');
    }
  });

  it('lets the version go one up on a draft or in REVIEW and nothing else, whoever writes', async () => {
    const { market: review } = await createMarketInReview(t.db);
    const { market: scheduled } = await createScheduledMarket(t.db);
    const { market: opened } = await createOpenedMarket(t.db);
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
    // The factory's liquidity version made each one version 2.
    expect(review.contentVersion).toBe(2);
    await refused(review.id, 4);
    const [next] = await t.db
      .update(markets)
      .set({ contentVersion: 3 })
      .where(eq(markets.id, review.id))
      .returning();
    expect(next).toMatchObject({ status: 'review', contentVersion: 3 });
    await refused(review.id, 2);
    // SCHEDULED and OPEN never — the owner neither.
    await refused(scheduled.id, 3);
    await refused(opened.id, 3);
    await expect(
      t.asOwner('UPDATE markets SET content_version = 3 WHERE id = $1', [scheduled.id]),
    ).rejects.toThrow(/the version goes one up, on a draft or in review only/);
  });

  it('takes a new liquidity version in REVIEW and none in SCHEDULED or later', async () => {
    const { user: admin } = await createUser(t.db, { role: 'admin' });
    const { market: review } = await createMarketInReview(t.db);
    const { market: scheduled } = await createScheduledMarket(t.db);
    const { market: opened } = await createOpenedMarket(t.db);
    // The library: the next version of a market in REVIEW, its 내용 버전 one up with it.
    const version = await t.db.transaction((tx) =>
      setMarketLiquidity(tx, {
        marketId: review.id,
        actorId: admin.id,
        baseVersion: 1,
        reason: '검토 중 변경',
        settings: { ...settings, budgetCoin: 20_000n },
      }),
    );
    expect(version.version).toBe(2);
    const [after] = await t.db.select().from(markets).where(eq(markets.id, review.id));
    expect(after).toMatchObject({
      status: 'review',
      currentLiquidityVersion: 2,
      contentVersion: review.contentVersion + 1,
    });
    // An approved or open market: refused by the library and by the database.
    for (const market of [scheduled, opened]) {
      await expect(
        t.db.transaction((tx) =>
          setMarketLiquidity(tx, {
            marketId: market.id,
            actorId: admin.id,
            baseVersion: 1,
            reason: '승인 뒤 변경',
            settings: { ...settings, budgetCoin: 20_000n },
          }),
        ),
      ).rejects.toMatchObject({ code: 'non_draft' });
      const direct = await t.db
        .insert(marketLiquidityVersions)
        .values({
          marketId: market.id,
          version: 2,
          ...settings,
          reason: '시험',
          createdBy: admin.id,
          createdAt: new Date(),
        })
        .then(
          () => null,
          (error: unknown) => (error as { cause?: { message?: string } }).cause?.message ?? '',
        );
      expect(direct).toMatch('liquidity version requires the next version of a draft');
    }
    // The pointer moves in REVIEW only to a recorded version, and never with the status.
    await expect(
      t.asOwner('UPDATE markets SET current_liquidity_version = 3 WHERE id = $1', [review.id]),
    ).rejects.toThrow(/current liquidity changes only to the next recorded version/);
    await expect(
      t.asOwner('UPDATE markets SET current_liquidity_version = 2 WHERE id = $1', [scheduled.id]),
    ).rejects.toThrow(/current liquidity changes only to the next recorded version/);
    const rows = await t.db
      .select({ version: marketLiquidityVersions.version })
      .from(marketLiquidityVersions)
      .where(eq(marketLiquidityVersions.marketId, scheduled.id));
    expect(rows).toEqual([{ version: 1 }]);
  });
});
