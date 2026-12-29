import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ledgerAccounts, ledgerEntries } from './schema/index.js';
import { createMarket, createUser } from './test/factories.js';
import { connectTestDb, hasTestDb, testDbUrls, type TestDb } from './test/harness.js';
import { WIPE_PUBLIC_TABLES_SQL } from './wipe.js';

describe('the wipe statement (#149)', () => {
  it('is what `pnpm --filter @buddha/db run db:wipe` runs', () => {
    const cli = readFileSync(new URL('./wipe-cli.ts', import.meta.url), 'utf8');
    expect(cli).toContain('sql.raw(WIPE_PUBLIC_TABLES_SQL)');
  });

  it('names no table: the list is read from pg_tables when it runs', () => {
    expect(WIPE_PUBLIC_TABLES_SQL).toContain('FROM pg_tables');
    expect(WIPE_PUBLIC_TABLES_SQL).toContain("WHERE schemaname = 'public'");
    expect(WIPE_PUBLIC_TABLES_SQL).toContain('RESTART IDENTITY CASCADE');
    expect(WIPE_PUBLIC_TABLES_SQL).not.toMatch(/"(user|markets|ledger_entries)"/);
  });
});

describe.skipIf(!hasTestDb())('the wipe statement (integration, docker test profile)', () => {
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

  async function rowCounts(): Promise<Record<string, number>> {
    const { rows } = await t.db.execute<{ tablename: string }>(
      sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
    );
    const counts: Record<string, number> = {};
    for (const { tablename } of rows) {
      const result = await t.db.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM ${sql.identifier(tablename)}`,
      );
      counts[tablename] = result.rows[0]?.n ?? -1;
    }
    return counts;
  }

  async function appliedMigrations(): Promise<number> {
    const { rows } = await migrate.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations',
    );
    return rows[0]?.n ?? -1;
  }

  it('empties every public table, accounts included, and restarts their sequences', async () => {
    // With Coin, so the ledger has a row to empty: a new account starts with none (#70).
    await createUser(t.db, { balanceCoin: 100n });
    await createMarket(t.db);
    const before = await rowCounts();
    expect(before.user).toBeGreaterThan(0);
    expect(before.ledger_entries).toBeGreaterThan(0);
    const migrations = await appliedMigrations();
    expect(migrations).toBeGreaterThan(0);

    // As the migrate role, exactly as deploy/reset-db.sh runs it.
    await migrate.query(WIPE_PUBLIC_TABLES_SQL);

    const after = await rowCounts();
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
    for (const [table, count] of Object.entries(after)) expect(count, table).toBe(0);
    // The migration journal lives in another schema and is left alone.
    expect(await appliedMigrations()).toBe(migrations);
    // RESTART IDENTITY: the next account's first ledger account and entry are row 1 again.
    const { user: u } = await createUser(t.db, { balanceCoin: 100n });
    const entries = await t.db.select().from(ledgerEntries);
    expect(entries).toEqual([
      expect.objectContaining({ id: 1, type: 'START_GRANT', fromAccountId: null, toAccountId: 1 }),
    ]);
    expect(await t.db.select().from(ledgerAccounts)).toEqual([
      expect.objectContaining({ id: 1, kind: 'user', ownerId: u.id }),
    ]);
  });
});
