import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { normaliseLink } from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import { datedMarketEvidence, E2E_BACKGROUND_URL } from '../../e2e/market-evidence.mjs';

/**
 * The seed-opening e2e fixture's boundary (ADR-0213; e2e/seed-opening-fixture-worker.mjs): the
 * child validates the database URLs — the correction fixture's rule, a local test profile or the
 * repository's disposable CI service — before it imports anything of the database or connects,
 * and never prints a URL. The notification fixture's boundary, held the same way
 * (notification-e2e-fixture.test.ts).
 */

const WORKER = fileURLToPath(new URL('../../e2e/seed-opening-fixture-worker.mjs', import.meta.url));

function env(port = '5433', database = 'buddha_e2e_fixture'): Partial<NodeJS.ProcessEnv> {
  return {
    DATABASE_URL: `postgres://buddha_app@localhost:${port}/${database}`,
    DATABASE_MIGRATE_URL: `postgres://buddha_migrate@localhost:${port}/${database}`,
  };
}

const run = (urls: Partial<NodeJS.ProcessEnv>, args: string[] = ['seed-opening-fixture-worker']) =>
  spawnSync(process.execPath, [WORKER, ...args], {
    env: { ...process.env, ...urls, CI: '', GITHUB_ACTIONS: '' },
    encoding: 'utf8',
    timeout: 5_000,
  });

describe('seed-opening E2E fixture database boundary', () => {
  it.each([
    env('5432', 'buddha'),
    { ...env(), DATABASE_URL: `${env().DATABASE_URL ?? ''}?host=remote.example&port=5432` },
    { ...env(), DATABASE_MIGRATE_URL: 'postgres://buddha_app@localhost:5433/buddha_e2e_fixture' },
  ])('refuses a development, remote or mismatched database before importing it (%#)', (urls) => {
    const result = run(urls);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('refuses a development, remote, or mismatched owner database');
    expect(result.stderr).not.toContain('postgres://');
  });

  it('refuses an owner URL in the application slot before opening the fixture', () => {
    const result = run({ ...env(), DATABASE_URL: env().DATABASE_MIGRATE_URL });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('requires the application role');
    expect(result.stderr).not.toContain('postgres://');
  });

  it('dates only the shared example and retains the first observation across runs (#437)', () => {
    const row = datedMarketEvidence();
    expect(row.canonicalUrl).toBe(normaliseLink(E2E_BACKGROUND_URL));
    expect(row.canonicalUrl).not.toBe(normaliseLink(E2E_BACKGROUND_URL + '/undated'));
    expect(row.publishedAt.toISOString()).toBe('2026-01-01T00:00:00.000Z');
    expect(row.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    const source = readFileSync(WORKER, 'utf8');
    expect(source).toContain("rows[0]?.app_role !== 'buddha_app'");
    expect(source).toContain(
      '.onConflictDoNothing({ target: schema.collectedItems.canonicalUrl })',
    );
  });

  it('refuses to run without its parent, still before importing the database', () => {
    const result = run(env());
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('requires a parent IPC channel');
    expect(result.stderr).not.toContain('postgres://');
  });

  it('starts nothing when run or imported without its argument', () => {
    const result = run(env(), []);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
  });

  it('imports the database only after the check, and connects with the app URL alone', () => {
    const source = readFileSync(WORKER, 'utf8');
    const checked = source.indexOf('const urls = correctionFixtureUrls();');
    const imported = source.indexOf("import('@buddha/db')");
    expect(checked).toBeGreaterThan(0);
    expect(imported).toBeGreaterThan(checked);
    expect(source).not.toMatch(/^import .*@buddha\/db/m);
    expect(source).toContain('createDb(urls.appUrl,');
    expect(source).not.toContain('urls.migrateUrl');
    // The seed's market as the integration tests make it, never an INSERT of its own.
    expect(source).toContain('createSeedScheduledMarket(db,');
    expect(source).not.toMatch(/INSERT INTO/i);
  });
});
