import { readFileSync } from 'node:fs';
import { RULE_VERSION_ITEMS } from '@buddha/shared';
import { eq } from 'drizzle-orm';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { allowRuleSupplement } from './market-rules-content.js';
import { marketRuleVersions, markets } from './schema/index.js';
import {
  createMarket,
  createMarketInReview,
  createOpenedMarket,
  createScheduledMarket,
  createSeedScheduledMarket,
} from './test/factories.js';
import { connectTestDb, hasTestDb, testDbUrls, type TestDb } from './test/harness.js';

const STATEMENT_BREAKPOINT = '--> statement-breakpoint';

/** Migration 0090's statements, in order, read from the migration itself. */
function migrationStatements(): string[] {
  const migration = readFileSync(
    new URL('../drizzle/0090_rule_fields.sql', import.meta.url),
    'utf8',
  );
  const statements = migration
    .split(STATEMENT_BREAKPOINT)
    .map((statement) => statement.trim())
    .filter((statement) => statement !== '');
  expect(statements.join('\n')).toContain(
    'ADD COLUMN "legacy_open_items" boolean DEFAULT true NOT NULL',
  );
  return statements;
}

/** The columns 0090 adds: a row compared before and after leaves them out. */
const ADDED = `'yes_explanation' - 'no_explanation' - 'judgement_as_of' - 'legacy_open_items'`;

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

/** 0053's guard, as it stood before 0090 replaced it (the three new columns are not in it). */
const GUARD_BEFORE_0090 = [
  `CREATE OR REPLACE FUNCTION markets_keep_rule_version() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.rule_version IS NOT NULL
     AND (NEW.title, NEW.description, NEW.yes_condition, NEW.no_condition, NEW.event_deadline,
          NEW.fallback_condition, NEW.long_delay_days, NEW.delay_handling, NEW.scheduled_open_at,
          NEW.close_at, NEW.scheduled_announcement_at, NEW.scheduled_judgement_at,
          NEW.judgement_time_zone, NEW.rule_version)
         IS DISTINCT FROM
         (OLD.title, OLD.description, OLD.yes_condition, OLD.no_condition, OLD.event_deadline,
          OLD.fallback_condition, OLD.long_delay_days, OLD.delay_handling, OLD.scheduled_open_at,
          OLD.close_at, OLD.scheduled_announcement_at, OLD.scheduled_judgement_at,
          OLD.judgement_time_zone, OLD.rule_version)
     AND current_setting('buddha.rule_supplement', true) IS DISTINCT FROM OLD.id::text THEN
    RAISE EXCEPTION
      'market % is at rule version %: its rules change by an approved supplement only',
      OLD.id, OLD.rule_version
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$`,
  'DROP TRIGGER markets_keep_rule_version ON markets',
  `CREATE TRIGGER markets_keep_rule_version
  BEFORE UPDATE OF "title", "description", "yes_condition", "no_condition", "event_deadline",
    "fallback_condition", "long_delay_days", "delay_handling", "scheduled_open_at", "close_at",
    "scheduled_announcement_at", "scheduled_judgement_at", "judgement_time_zone", "rule_version"
  ON "markets"
  FOR EACH ROW EXECUTE FUNCTION markets_keep_rule_version()`,
];

/** RULE_VERSION_ITEMS before #400, as 0053's CHECK listed them. */
const ITEMS_BEFORE_0090 = RULE_VERSION_ITEMS.filter(
  (item) => !['yesExplanation', 'noExplanation', 'judgementAsOf'].includes(item),
);

/**
 * Migration 0090 (#400, ADR-0221) adds three rule items and the flag that holds a market to the
 * open items as they stood (M15-D40). Every market there — a draft, one in REVIEW, an approved
 * SCHEDULED one, a seed 개장 예정 one and an OPEN one with its bot allocation and its v1, as
 * production's 547 seed markets are (ADR-0214) — gets the items blank and the flag true, and no row
 * is written: not a market (its xmin stays), its content version, a rule version, a ledger entry, a
 * treasury issuance, an allocation, a supply marker, an admin record, an event or a request.
 * Recreated as it stood before 0090 in a transaction that is rolled back, as the migrate role (the
 * owner), and then the whole file is run there.
 */
describe.skipIf(!hasTestDb())('migration 0090: the rule items of N07 §4.1 (integration)', () => {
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

  it('adds the items blank and the flag true on every market, and writes no row', async () => {
    const statements = migrationStatements();
    await createMarket(t.db, { status: 'draft' });
    await createMarketInReview(t.db);
    await createScheduledMarket(t.db);
    await createSeedScheduledMarket(t.db);
    await createOpenedMarket(t.db);
    await migrate.query('BEGIN');
    try {
      // The schema before 0090: the guard, the CHECK and no new column.
      for (const statement of GUARD_BEFORE_0090) await migrate.query(statement);
      await migrate.query(
        'ALTER TABLE market_rule_versions DROP CONSTRAINT market_rule_versions_changed_items_check',
      );
      await migrate.query(
        `ALTER TABLE market_rule_versions ADD CONSTRAINT market_rule_versions_changed_items_check
         CHECK (changed_items <@ ARRAY[${ITEMS_BEFORE_0090.map((item) => `'${item}'`).join(', ')}]::text[])`,
      );
      // A v1 as one recorded before #400 holds it: no key of the new items.
      await migrate.query(
        `ALTER TABLE market_rule_versions DISABLE TRIGGER USER;
         UPDATE market_rule_versions
           SET content = content - 'yesExplanation' - 'noExplanation' - 'judgementAsOf';
         ALTER TABLE market_rule_versions ENABLE TRIGGER USER`,
      );
      for (const column of [
        'yes_explanation',
        'no_explanation',
        'judgement_as_of',
        'legacy_open_items',
      ]) {
        await migrate.query(`ALTER TABLE markets DROP COLUMN ${column}`);
      }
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
         WHERE yes_explanation = '' AND no_explanation = '' AND judgement_as_of = ''
           AND legacy_open_items`,
      );
      expect(added).toEqual([{ n: 5 }]);
      // A market inserted from here on is held to the new open items unless its writer says so.
      const { rows: defaults } = await migrate.query<{ column_name: string; d: string }>(
        `SELECT column_name, column_default AS d FROM information_schema.columns
         WHERE table_name = 'markets' AND column_name IN ('legacy_open_items', 'judgement_as_of')
         ORDER BY column_name`,
      );
      expect(defaults).toEqual([
        { column_name: 'judgement_as_of', d: "''::text" },
        { column_name: 'legacy_open_items', d: 'false' },
      ]);
    } finally {
      await migrate.query('ROLLBACK');
    }
  });

  it('versions the new items after the open: a supplement alone changes them', async () => {
    const { market } = await createOpenedMarket(t.db);
    expect(market.ruleVersion).toBe(1);
    expect(market.legacyOpenItems).toBe(false);
    const [v1] = await t.db
      .select()
      .from(marketRuleVersions)
      .where(eq(marketRuleVersions.marketId, market.id));
    // v1 holds every item, the new ones too.
    expect(Object.keys(v1!.content).sort()).toEqual([...RULE_VERSION_ITEMS].sort());
    for (const set of [
      { yesExplanation: '바뀐 설명' },
      { noExplanation: '바뀐 설명' },
      { judgementAsOf: '다른 시점' },
    ]) {
      await expect(
        t.db.update(markets).set(set).where(eq(markets.id, market.id)),
        JSON.stringify(set),
      ).rejects.toMatchObject({
        cause: {
          code: '23000',
          message: expect.stringMatching(
            /its rules change by an approved supplement only/,
          ) as unknown,
        },
      });
    }
    // The same value is no change; under the supplement's setting, a change is written.
    await t.db
      .update(markets)
      .set({ judgementAsOf: market.judgementAsOf })
      .where(eq(markets.id, market.id));
    await t.db.transaction(async (tx) => {
      await allowRuleSupplement(tx, market.id);
      await tx.update(markets).set({ judgementAsOf: '다른 시점' }).where(eq(markets.id, market.id));
    });
    const [row] = await t.db.select().from(markets).where(eq(markets.id, market.id));
    expect(row?.judgementAsOf).toBe('다른 시점');
  });

  it('takes a v1 recorded without the new keys, and no other key missing', async () => {
    const { market } = await createOpenedMarket(t.db);
    const [v1] = await t.db
      .select()
      .from(marketRuleVersions)
      .where(eq(marketRuleVersions.marketId, market.id));
    const {
      yesExplanation: _yes,
      noExplanation: _no,
      judgementAsOf: _asOf,
      ...older
    } = v1!.content;
    // The content CHECK asks for the keys every version has, so a v1 from before #400 holds.
    const other = await createMarket(t.db, { status: 'open', categoryId: market.categoryId });
    await expect(
      t.asOwner(
        `INSERT INTO market_rule_versions (market_id, version, content, created_at)
         VALUES ($1, 1, $2::jsonb, now())`,
        [other.id, JSON.stringify(older)],
      ),
    ).resolves.toMatchObject({ rowCount: 1 });
    // But not one without an older key.
    const { delayHandling: _delay, ...missing } = older;
    await expect(
      t.asOwner(
        `INSERT INTO market_rule_versions (market_id, version, content, created_at)
         VALUES ($1, 1, $2::jsonb, now())`,
        [(await createMarket(t.db, { status: 'open' })).id, JSON.stringify(missing)],
      ),
    ).rejects.toThrow(/market_rule_versions_content_check/);
  });
});
