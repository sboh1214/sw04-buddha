import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setNotificationCategory } from './notifications.js';
import { createMarket, createUser, createWatch } from './test/factories.js';
import { connectTestDb, hasTestDb, testDbUrls, type TestDb } from './test/harness.js';

const STATEMENT_BREAKPOINT = '--> statement-breakpoint';

const MIGRATION = readFileSync(
  new URL('../drizzle/0085_price_alerts.sql', import.meta.url),
  'utf8',
);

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

/** The SQLSTATE of a refusal, through pg's error. */
function stateOf(error: unknown): string | undefined {
  for (let link = error; typeof link === 'object' && link !== null;) {
    const { code, cause } = link as { code?: unknown; cause?: unknown };
    if (typeof code === 'string') return code;
    link = cause;
  }
  return undefined;
}

/**
 * Migration 0085 (#146, ADR-0183) adds the per-watched-market 가격 변동 알림 switch and the fourth
 * notification category, and changes no row that was there: one column with a constant default
 * (every watch reads off, 146-2), its partial index, the two category CHECKs rebuilt with `price`
 * last (every inbox keeps its off-list, so 가격 변동 starts on, ADR-0183 I-2), and buddha_app's
 * UPDATE of a watch narrowed to that column. Hand-ordered market_watches → notification_inboxes →
 * notifications, the order every producer touches them.
 */
describe('migration 0085 shape (static)', () => {
  it('is the generated column, index and CHECKs in the producers’ table order, then the hand-edited privilege narrowing', () => {
    expect(STATEMENTS).toEqual([
      'ALTER TABLE "market_watches" ADD COLUMN "price_alert" boolean DEFAULT false NOT NULL;',
      'CREATE INDEX "market_watches_price_alert_market_id_user_id_idx" ON "market_watches" USING btree ("market_id","user_id") WHERE "market_watches"."price_alert";',
      'ALTER TABLE "notification_inboxes" DROP CONSTRAINT "notification_inboxes_categories_off_check";',
      `ALTER TABLE "notification_inboxes" ADD CONSTRAINT "notification_inboxes_categories_off_check" CHECK ("notification_inboxes"."categories_off" <@ ARRAY['trade', 'market', 'community', 'price']::text[]);`,
      'ALTER TABLE "notifications" DROP CONSTRAINT "notifications_category_check";',
      `ALTER TABLE "notifications" ADD CONSTRAINT "notifications_category_check" CHECK ("notifications"."category" IN ('trade', 'market', 'community', 'price'));`,
      'REVOKE UPDATE ON TABLE "market_watches" FROM buddha_app;',
      'GRANT UPDATE ("price_alert") ON TABLE "market_watches" TO buddha_app;',
    ]);
  });

  it('holds no statement that changes or removes a row, no NOT VALID, and touches the three tables only', () => {
    const forbidden: [string, RegExp][] = [
      ['UPDATE … SET', /\bUPDATE\b[^;]*\bSET\b/i],
      ['INSERT', /\bINSERT\b/i],
      ['DELETE', /\bDELETE\b/i],
      ['TRUNCATE', /\bTRUNCATE\b/i],
      ['NOT VALID', /\bNOT\s+VALID\b/i],
      // A DROP rebuilds a CHECK only: never a table, a column or an index.
      ['DROP but a constraint', /\bDROP\s+(?!CONSTRAINT\b)/i],
    ];
    const tables = ['market_watches', 'notification_inboxes', 'notifications'];
    const hits = STATEMENTS.flatMap((code, index) => [
      ...forbidden
        .filter(([, pattern]) => pattern.test(code))
        .map(([name]) => `statement ${String(index)}: ${name}`),
      ...[...code.matchAll(/\b(?:TABLE|ON(?!\s+TABLE\b))\s+"?(\w+)"?/g)]
        .filter((match) => !tables.includes(match[1]!))
        .map((match) => `statement ${String(index)}: ${match[1]!}`),
    ]);
    expect(hits).toEqual([]);
    // The producers' order (watchers read, the gate, the insert), then the grant tail.
    const tableOf = (code: string) => /\b(?:TABLE|ON)\s+"(\w+)"/.exec(code)?.[1];
    expect(STATEMENTS.map(tableOf)).toEqual([
      'market_watches',
      'market_watches',
      'notification_inboxes',
      'notification_inboxes',
      'notifications',
      'notifications',
      'market_watches',
      'market_watches',
    ]);
  });
});

/**
 * The migration on rows made before it (#146): as the migrate role, in a transaction that is rolled
 * back, what 0085 made is removed — the index, the column, the fourth category of both CHECKs, the
 * narrowing — and the file is run on the watches and inboxes there. Every watch reads off, every
 * inbox keeps its off-list (so 가격 변동 is on), both CHECKs take `price`, a sign-up after it gets
 * the empty list, and the privileges are 0085's.
 */
describe.skipIf(!hasTestDb())(
  'migration 0085: the price-alert switch and the fourth category (integration)',
  () => {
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

    const read = async <Row extends object>(text: string, values: unknown[] = []): Promise<Row[]> =>
      (await migrate.query<Row>(text, values)).rows;

    /** buddha_app's UPDATE privilege on the watch table and on each of its columns. */
    const privileges = () =>
      read<{ table: boolean; user_id: boolean; watched_at: boolean; price_alert: boolean | null }>(
        `SELECT has_table_privilege('buddha_app', 'market_watches', 'UPDATE') AS "table",
         has_column_privilege('buddha_app', 'market_watches', 'user_id', 'UPDATE') AS user_id,
         has_column_privilege('buddha_app', 'market_watches', 'watched_at', 'UPDATE')
           AS watched_at,
         CASE WHEN EXISTS (SELECT FROM information_schema.columns
                            WHERE table_name = 'market_watches' AND column_name = 'price_alert')
           THEN has_column_privilege('buddha_app', 'market_watches', 'price_alert', 'UPDATE')
         END AS price_alert`,
      );

    /** The SQLSTATE `text` (one statement) is refused with, or undefined; inside a savepoint. */
    async function refusedByCheck(text: string, values: unknown[]): Promise<string | undefined> {
      await migrate.query('SAVEPOINT probe');
      try {
        await migrate.query(text, values);
        return undefined;
      } catch (error) {
        return stateOf(error);
      } finally {
        await migrate.query('ROLLBACK TO SAVEPOINT probe');
      }
    }

    async function beforeMigration<T>(inside: () => Promise<T>): Promise<T> {
      await migrate.query('BEGIN');
      try {
        await migrate.query('DROP INDEX market_watches_price_alert_market_id_user_id_idx');
        await migrate.query('ALTER TABLE market_watches DROP COLUMN price_alert');
        await migrate.query('GRANT UPDATE ON TABLE market_watches TO buddha_app');
        await migrate.query(
          'ALTER TABLE notification_inboxes DROP CONSTRAINT notification_inboxes_categories_off_check',
        );
        await migrate.query(
          `ALTER TABLE notification_inboxes ADD CONSTRAINT notification_inboxes_categories_off_check
           CHECK (categories_off <@ ARRAY['trade', 'market', 'community']::text[])`,
        );
        await migrate.query(
          'ALTER TABLE notifications DROP CONSTRAINT notifications_category_check',
        );
        await migrate.query(
          `ALTER TABLE notifications ADD CONSTRAINT notifications_category_check
           CHECK (category IN ('trade', 'market', 'community'))`,
        );
        return await inside();
      } finally {
        await migrate.query('ROLLBACK');
      }
    }

    it('reads every watch off and keeps every inbox’s off-list, so 가격 변동 starts on (146-2, ADR-0183 I-2)', async () => {
      const [a, b] = [(await createUser(t.db)).user, (await createUser(t.db)).user];
      const [m1, m2] = [await createMarket(t.db), await createMarket(t.db)];
      await createWatch(t.db, { userId: a.id, marketId: m1.id });
      await createWatch(t.db, { userId: a.id, marketId: m2.id });
      await createWatch(t.db, { userId: b.id, marketId: m1.id });
      // B turned 시장 off before the migration: it stays off, and only it.
      expect(await setNotificationCategory(t.db, b.id, 'market', false)).toEqual(['market']);
      const after = await beforeMigration(async () => {
        // Before: no switch, buddha_app may update the whole watch row, and `price` is refused.
        expect(await privileges()).toEqual([
          { table: true, user_id: true, watched_at: true, price_alert: null },
        ]);
        const setOff = (off: string[]) =>
          refusedByCheck('UPDATE notification_inboxes SET categories_off = $1 WHERE user_id = $2', [
            off,
            a.id,
          ]);
        expect(await setOff(['price'])).toBe('23514');
        const watches = await read<{ user_id: string; market_id: string; watched_at: Date }>(
          'SELECT * FROM market_watches ORDER BY user_id, market_id',
        );
        const inboxes = await read<{ user_id: string; categories_off: string[] }>(
          'SELECT user_id, categories_off FROM notification_inboxes ORDER BY user_id',
        );
        for (const statement of STATEMENTS) await migrate.query(statement);
        // The rows as they were, every watch off — no backfill, no rewrite.
        expect(
          await read<{
            user_id: string;
            market_id: string;
            watched_at: Date;
            price_alert: boolean;
          }>('SELECT * FROM market_watches ORDER BY user_id, market_id'),
        ).toEqual(watches.map((row) => ({ ...row, price_alert: false })));
        expect(
          await read<{ user_id: string; categories_off: string[] }>(
            'SELECT user_id, categories_off FROM notification_inboxes ORDER BY user_id',
          ),
        ).toEqual(inboxes);
        expect(await privileges()).toEqual([
          { table: false, user_id: false, watched_at: false, price_alert: true },
        ]);
        // Both CHECKs take the fourth category now, and still refuse a channel.
        expect(await setOff(['market', 'price'])).toBeUndefined();
        expect(await setOff(['email'])).toBe('23514');
        const check = await read<{ definition: string }>(
          `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
         WHERE conname = 'notifications_category_check'`,
        );
        expect(check[0]!.definition).toContain(`'price'`);
        // A sign-up after it: the trigger's inbox takes the default — every category on.
        await migrate.query(
          `INSERT INTO "user" (id, name, email, email_verified)
         VALUES ('signed-up-after-0085', 'after', 'after-0085@test.local', true)`,
        );
        return read<{ user_id: string; categories_off: string[] }>(
          'SELECT user_id, categories_off FROM notification_inboxes',
        );
      });
      const byId = (x: { user_id: string }, y: { user_id: string }) =>
        x.user_id < y.user_id ? -1 : x.user_id > y.user_id ? 1 : 0;
      const named = new Set([a.id, b.id, 'signed-up-after-0085']);
      expect(after.filter((row) => named.has(row.user_id)).sort(byId)).toEqual(
        [
          { user_id: a.id, categories_off: [] },
          { user_id: b.id, categories_off: ['market'] },
          { user_id: 'signed-up-after-0085', categories_off: [] },
        ].sort(byId),
      );
      // The markets' creators' inboxes (admins) keep every category on too.
      expect(
        after.filter((row) => !named.has(row.user_id)).map((row) => row.categories_off),
      ).toEqual([[], []]);
    });
  },
);
