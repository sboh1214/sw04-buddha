import { type SpawnSyncReturns, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/**
 * deploy/reset-db.sh (docs/RESET.md), run for real by bash against stand-ins for `docker`,
 * `findmnt` and `flock`, with its two host paths pointed into a temp directory. What it pins is
 * the owner's rule for the pre-reset dump (ADR-0048): deleted once every step has succeeded,
 * kept — and named — when any step after it fails; what is checked before anything stops (the
 * image's migrations, the migration service's two logins); the database dropped and created, so the
 * migrations run from the first file; and the media bucket emptied after that, under the same `--yes` (owner decision 2026-10-19, ADR-0073; the CLI's own `--yes` and its skip
 * of a deployment with no bucket — compose's empty MEDIA_S3_* — are packages/storage's empty.test.ts,
 * which runs the CLI's `runEmptyCli`). The script lives outside this package;
 * packages/db/turbo.json names it as an input of `test`.
 */

const SCRIPT = readFileSync(new URL('../../../deploy/reset-db.sh', import.meta.url), 'utf8');
const ROOT_LINE = 'ROOT=/data/buddha\n';
const DUMPS_LINE = 'DUMPS=/data\n';
const DUMP_PREFIX = 'buddha-pre-reset-';

/**
 * Logs every call to $CALLS (one line each), fails the one whose arguments contain $FAIL_ON, and
 * answers `pg_dump` with a few bytes so the dump file has something in it. The image check runs
 * for real in $IMAGE, a stand-in for the image's /app; the login check only when $LOGIN_FROM names
 * a directory to run it in; `buddha` exists unless $NO_DATABASE is set.
 */
const DOCKER_STUB = `#!/usr/bin/env bash
printf '%s\\n' "\${*//$'\\n'/ }" >>"$CALLS"
if [ -n "\${FAIL_ON:-}" ] && [[ "$*" == *"$FAIL_ON"* ]]; then exit 1; fi
if [[ "$*" == *pg_dump* ]]; then printf 'PGDMP'; fi
if [[ "$*" == *'migrate sh -c'* ]]; then cd "$IMAGE" && exec sh -c "\${!#}"; fi
if [[ "$*" == *'migrate node'* && -n "\${LOGIN_FROM:-}" ]]; then
  cd "$LOGIN_FROM" && exec node --input-type=module -e "\${!#}"
fi
if [[ "$*" == *pg_database* && -z "\${NO_DATABASE:-}" ]]; then echo 1; fi
exit 0
`;

/** The calls a whole run makes, in order (each a substring of one logged `docker` call). */
const STEPS = [
  'compose up -d --wait postgres redis',
  'compose run --rm --no-deps migrate sh -c test -f packages/db/dist/migrate.js && test -f packages/storage/dist/empty-cli.js && grep -q',
  // The two logins of the migration service, from packages/db, where `pg` resolves.
  'compose run --rm --no-deps -w /app/packages/db migrate node --input-type=module -e',
  // A database an unfinished DROP marked invalid counts as gone: nothing can connect to it.
  "psql -U postgres -d postgres -Atc SELECT 1 FROM pg_database WHERE datname = 'buddha' AND datconnlimit <> -2",
  'compose exec -T postgres pg_dump -U postgres -Fc buddha',
  'compose stop api worker',
  // Dropped and created, not emptied: the migrations run from 0000 whatever history it had.
  'psql -q -U postgres -d postgres -v ON_ERROR_STOP=1 -c DROP DATABASE IF EXISTS buddha WITH (FORCE) -c CREATE DATABASE buddha',
  // The grants of a first boot; the roles belong to the server and stay.
  "sed '/^CREATE ROLE /d' /docker-entrypoint-initdb.d/01-roles.sql | psql -q -U postgres -d buddha",
  'compose exec -T redis redis-cli FLUSHALL',
  // The media bucket, after the database and while api and worker are stopped (owner decision
  // 2026-10-19, ADR-0073), with the api's own variables.
  'compose run --rm --no-deps api node packages/storage/dist/empty-cli.js --yes',
  'compose run --rm migrate',
  'compose up -d --wait --wait-timeout 300',
  'compose ps',
];

let dir: string;
let dumps: string;
let calls: string;
let script: string;
let bin: string;
let image: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'reset-db-'));
  bin = join(dir, 'bin');
  dumps = join(dir, 'data');
  const root = join(dumps, 'buddha');
  mkdirSync(bin);
  mkdirSync(root, { recursive: true });
  calls = join(dir, 'calls.log');
  for (const [name, body] of [
    ['docker', DOCKER_STUB],
    ['findmnt', '#!/bin/sh\nexit 0\n'],
    ['flock', '#!/bin/sh\nexit 0\n'],
  ] as const) {
    writeFileSync(join(bin, name), body);
    chmodSync(join(bin, name), 0o755);
  }
  image = join(dir, 'image');
  for (const file of ['packages/db/dist/migrate.js', 'packages/storage/dist/empty-cli.js']) {
    mkdirSync(dirname(join(image, file)), { recursive: true });
    writeFileSync(join(image, file), '');
  }
  // This checkout's own journal: the script must accept the image built from it.
  writeJournal(readFileSync(new URL('../drizzle/meta/_journal.json', import.meta.url), 'utf8'));
  // A failed replace would run the script against the real /data: refuse instead.
  expect(SCRIPT).toContain(ROOT_LINE);
  expect(SCRIPT).toContain(DUMPS_LINE);
  script = join(dir, 'reset-db.sh');
  writeFileSync(
    script,
    SCRIPT.replace(ROOT_LINE, `ROOT=${root}\n`).replace(DUMPS_LINE, `DUMPS=${dumps}\n`),
  );
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function writeJournal(journal: string): void {
  const meta = join(image, 'packages/db/drizzle/meta');
  mkdirSync(meta, { recursive: true });
  writeFileSync(join(meta, '_journal.json'), journal);
}

function run(
  args: string[],
  failOn = '',
  env: Record<string, string> = {},
): SpawnSyncReturns<string> {
  return spawnSync('bash', [script, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      CALLS: calls,
      FAIL_ON: failOn,
      IMAGE: image,
      ...env,
    },
  });
}

function loggedCalls(): string[] {
  return existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : [];
}

function dumpFiles(): string[] {
  return readdirSync(dumps)
    .filter((name) => name.startsWith(DUMP_PREFIX))
    .map((name) => join(dumps, name));
}

// The script only ever runs on the Linux host, and this harness is POSIX (a ':'-joined PATH for
// bash, file modes): skipped on a Windows checkout.
describe.skipIf(process.platform === 'win32')('deploy/reset-db.sh (ADR-0048)', () => {
  it('runs every step in order and deletes its dump once the last one has succeeded', () => {
    const result = run(['--yes']);
    expect(result.status, result.stderr).toBe(0);
    const logged = loggedCalls();
    expect(logged).toHaveLength(STEPS.length);
    STEPS.forEach((step, i) => {
      expect(logged[i]).toContain(step);
    });
    expect(dumpFiles()).toEqual([]);
    expect(result.stdout).toContain('deleted the pre-reset dump');
  });

  it.each([
    ['recreating the database', 'DROP DATABASE'],
    ['the grants', '01-roles.sql'],
    ['the Redis flush', 'FLUSHALL'],
    ['emptying the bucket', 'empty-cli.js --yes'],
    ['migrate + seed', 'compose run --rm migrate'],
    ['the restart', '--wait-timeout 300'],
  ])('keeps the dump, owner-only, and says where when %s fails', (_step, failOn) => {
    const result = run(['--yes'], failOn);
    expect(result.status).not.toBe(0);
    const files = dumpFiles();
    expect(files).toHaveLength(1);
    const [dump] = files as [string];
    expect(readFileSync(dump, 'utf8')).toBe('PGDMP');
    expect(statSync(dump).mode & 0o777).toBe(0o600);
    expect(result.stderr).toContain(`the pre-reset dump is kept at ${dump}`);
    // Stopped at the failure: nothing after it ran.
    expect(loggedCalls().at(-1)).toContain(failOn);
  });

  it('drops a dump that did not finish, before anything is stopped', () => {
    const result = run(['--yes'], 'pg_dump');
    expect(result.status).not.toBe(0);
    expect(dumpFiles()).toEqual([]);
    expect(result.stderr).toContain('nothing was changed');
    expect(loggedCalls().join('\n')).not.toContain('stop api worker');
  });

  it('leaves an earlier failed run’s dump alone and names it', () => {
    const earlier = join(dumps, `${DUMP_PREFIX}20261001-000000.dump`);
    writeFileSync(earlier, 'PGDMP');
    const result = run(['--yes']);
    expect(result.status, result.stderr).toBe(0);
    expect(dumpFiles()).toEqual([earlier]);
    expect(result.stdout).toContain(`an earlier run's dump is still on disk: ${earlier}`);
  });

  it('does nothing without --yes, and says the bucket goes too', () => {
    const result = run([]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('every image in the media bucket');
    expect(loggedCalls()).toEqual([]);
    expect(dumpFiles()).toEqual([]);
  });

  it('stops before anything when the image lacks either file, the site still serving', () => {
    const result = run(['--yes'], 'test -f packages/db/dist/migrate.js');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('packages/storage/dist/empty-cli.js');
    expect(loggedCalls().join('\n')).not.toContain('stop api worker');
    expect(dumpFiles()).toEqual([]);
  });

  it('stops before anything when the image is older than the baseline migrations', () => {
    writeJournal(JSON.stringify({ entries: [{ idx: 0, tag: '0000_init' }] }));
    const result = run(['--yes']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('IMAGE_TAG');
    expect(result.stderr).toContain('baseline migrations');
    expect(loggedCalls().join('\n')).not.toContain('stop api worker');
    expect(dumpFiles()).toEqual([]);
  });

  it('stops before anything when the migration service cannot log in, without printing its URL', () => {
    // The check itself, run where `pg` resolves, against a port nothing listens on.
    const result = run(['--yes'], '', {
      LOGIN_FROM: fileURLToPath(new URL('..', import.meta.url)),
      DATABASE_MIGRATE_URL: 'postgres://buddha_migrate:stale-password@127.0.0.1:1/buddha',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('DATABASE_MIGRATE_URL: connect ECONNREFUSED');
    expect(result.stderr).not.toContain('stale-password');
    expect(loggedCalls().join('\n')).not.toContain('stop api worker');
    expect(dumpFiles()).toEqual([]);
  });

  it('goes on without a dump when an earlier run left no database, and keeps that run’s dump', () => {
    const earlier = join(dumps, `${DUMP_PREFIX}20261001-000000.dump`);
    writeFileSync(earlier, 'PGDMP');

    const failed = run(['--yes'], 'compose run --rm migrate', { NO_DATABASE: '1' });
    expect(failed.status).not.toBe(0);
    expect(failed.stderr).toContain('this run took no dump');
    expect(dumpFiles()).toEqual([earlier]);

    rmSync(calls);
    const result = run(['--yes'], '', { NO_DATABASE: '1' });
    expect(result.status, result.stderr).toBe(0);
    const logged = loggedCalls().join('\n');
    expect(logged).not.toContain('pg_dump');
    expect(logged).toContain('CREATE DATABASE buddha');
    expect(dumpFiles()).toEqual([earlier]);
    expect(result.stdout).toContain(`an earlier run's dump is still on disk: ${earlier}`);
  });

  it('runs what exists: the migrator, the bucket’s CLI and the role file the script names', () => {
    for (const source of ['./migrate.ts', '../../storage/src/empty-cli.ts']) {
      expect(existsSync(new URL(source, import.meta.url)), source).toBe(true);
    }
    // Without its CREATE ROLE lines the file must still be the owner and the grants, and must not
    // name a role the server lacks: every other statement runs again on the new database.
    const roles = readFileSync(
      new URL('../../../docker/postgres/init/01-roles.sql', import.meta.url),
      'utf8',
    );
    expect(roles).toMatch(/^CREATE ROLE /m);
    expect(roles).toMatch(/^GRANT /m);
  });
});
