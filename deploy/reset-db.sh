#!/usr/bin/env bash
# Replace the deployed database with a new, empty one, empty Redis and the media bucket, then run the
# migrations and the seed, by the procedure in docs/RESET.md. Run as root on the host, from an SSM
# session: `sudo bash /data/buddha/reset-db.sh --yes`. Every account, session, market, order, fill,
# ledger entry, release setting and post goes (owner decision, ADR-0048), and with them every image
# in the media bucket (owner decision 2026-10-19, ADR-0073). The only way back for the database is
# the dump this script takes first; the images have none.
#
#   reset-db.sh --yes     # dump, stop api + worker, recreate the database, empty Redis and the
#                         # bucket, migrate + seed, start
#
# The database is dropped and created, not emptied: the migrations then run from the first file, so
# this works whatever schema and migration history the old one had. A database that does not hold
# this repository's migrations from 0000 on cannot be migrated: its deploy stops at the `migrate`
# step, and this script is the way on. The roles and their passwords belong to the server and stay;
# the grants come from 01-roles.sql, as on a first boot. Redis is flushed whole: the delayed
# open/close/resolve jobs and the finalize jobs of the deleted markets would otherwise fail as "not
# found", and the worker re-installs its repeatable jobs when it starts. The media bucket is emptied
# by packages/storage/dist/empty-cli.js in a one-off api container — the api's own MEDIA_S3_* key
# and bucket, nothing on the host — after the database is replaced (never before it: a run that
# failed earlier leaves rows pointing at their images) and while api and worker are stopped (no
# upload lands meanwhile). A deployment with no bucket named yet (MEDIA_S3_BUCKET empty) skips it.
#
# The dump lives exactly as long as it can be needed (owner decision, ADR-0048): deleted once every
# step has succeeded, kept — and its path printed — when any step fails or the run is interrupted,
# for the restore in docs/RESET.md. Safe to re-run after a failure: a second run dumps, recreates
# and seeds again, and deletes only its own dump; the failed run's stays until it is removed by hand.
# If the failed run left no database at all, the second run has nothing to dump and only goes on.
set -euo pipefail

ROOT=/data/buddha
# Where the pre-reset dump goes: the data volume, beside ROOT, as terraform/README.md's manual
# pg_dump does.
DUMPS=/data

if [ "${1:-}" != "--yes" ]; then
  echo "reset-db.sh: this deletes every account and all data on this host, and every image in the media bucket; pass --yes to run it" >&2
  exit 1
fi

# Same guard as deploy.sh: without /data, compose would start an empty postgres on the root disk.
findmnt -rno TARGET /data >/dev/null || { echo "reset-db.sh: /data is not mounted" >&2; exit 1; }
cd "$ROOT"

# Never while a deploy runs: deploy.sh holds the same lock.
exec 9>"$ROOT/.deploy.lock"
flock -w 600 9

docker compose up -d --wait postgres redis

# The api image .env names must run here and carry every file the steps below run or read: the
# bucket's CLI, the migrator and the seed (compose.yaml's `migrate` command) and each migration the
# journal lists, the baseline among them (0009_initial_rows is its last file). A deploy that failed
# before deploy.sh wrote .env leaves this script beside the previous tag, whose image would rebuild
# the old schema. Checked before anything is stopped, so a tag that cannot finish this leaves the
# site serving.
if ! docker compose run --rm --no-deps migrate node --input-type=module -e '
import { readFileSync } from "node:fs";
const check = (file) => {
  const text = readFileSync(file, "utf8");
  if (!text.trim()) throw new Error(`${file} is empty`);
  return text;
};
try {
  const drizzle = "packages/db/drizzle";
  const tags = JSON.parse(check(`${drizzle}/meta/_journal.json`)).entries.map(({ tag }) => tag);
  if (!tags.includes("0009_initial_rows")) throw new Error("the baseline migrations are missing");
  for (const tag of tags) check(`${drizzle}/${tag}.sql`);
  check("packages/storage/dist/empty-cli.js");
  check("packages/db/dist/migrate.js");
  check("packages/db/dist/seed.js");
} catch (error) {
  console.error(error.message);
  process.exit(1);
}'; then
  echo "reset-db.sh: the api image of IMAGE_TAG in $ROOT/.env does not run, or lacks a file this needs; nothing was changed. Deploy a tag that has them all first" >&2
  exit 1
fi

# The migrate service must log in with its own two URLs: everything below but the migrations and
# the seed runs as the local superuser and would not notice a stale password until the data is
# gone. Asked of the database `postgres`, because `buddha` may be missing (below).
if ! docker compose run --rm --no-deps -w /app/packages/db migrate node --input-type=module -e '
import pg from "pg";
for (const name of ["DATABASE_MIGRATE_URL", "DATABASE_URL"]) {
  try {
    const url = new URL(process.env[name]);
    url.pathname = "/postgres";
    const client = new pg.Client({ connectionString: url.href, connectionTimeoutMillis: 10000 });
    await client.connect();
    await client.end();
  } catch (error) {
    console.error(`${name}: ${error.message}`);
    process.exit(1);
  }
}'; then
  echo "reset-db.sh: the migrate service cannot log in to postgres; nothing was changed. Make the role's password and $ROOT/.env agree first (terraform/README.md)" >&2
  exit 1
fi

# Empty when a run stopped between DROP and CREATE below, or inside the DROP (postgres then marks
# the database invalid, datconnlimit -2, and nothing can connect to it).
HAS_DATABASE=$(docker compose exec -T postgres psql -U postgres -d postgres -Atc \
  "SELECT 1 FROM pg_database WHERE datname = 'buddha' AND datconnlimit <> -2")

# The dump holds the testers' emails, names and phone numbers: owner-only. It sits on /data, so
# the daily snapshots carry it while it exists.
umask 077
DUMP=
if [ -n "$HAS_DATABASE" ]; then
  DUMP="$DUMPS/buddha-pre-reset-$(date +%Y%m%d-%H%M%S).dump"
  # A dump that did not finish restores nothing, and nothing has been touched yet: any way out of
  # this step, a failure or an interruption, drops it.
  trap 'rm -f "$DUMP"' EXIT
  if ! docker compose exec -T postgres pg_dump -U postgres -Fc buddha >"$DUMP"; then
    echo "reset-db.sh: pg_dump failed; nothing was changed" >&2
    exit 1
  fi
  echo "reset-db.sh: dump written to $DUMP"
  WAY_BACK="the pre-reset dump is kept at $DUMP"
else
  echo "reset-db.sh: there is no database buddha to dump: an earlier run stopped while replacing it. Going on; that run's dump stays"
  WAY_BACK="this run took no dump (no database buddha); the earlier run's is $DUMPS/buddha-pre-reset-*.dump"
fi

# From here on the dump is the way back. EXIT rather than ERR: an interrupted run (Ctrl-C, a
# dropped SSM session) keeps it too.
trap 'echo "reset-db.sh: failed; $WAY_BACK, for the restore in docs/RESET.md. api and worker may be stopped: fix the cause and re-run. Do not start them by hand: $ROOT/.env may already name a release this database cannot run" >&2' EXIT

docker compose stop api worker
docker compose exec -T postgres psql -q -U postgres -d postgres -v ON_ERROR_STOP=1 \
  -c 'DROP DATABASE IF EXISTS buddha WITH (FORCE)' -c 'CREATE DATABASE buddha'
# The owner and the grants of a first boot; the roles exist already.
docker compose exec -T postgres sh -c "set -o pipefail; sed '/^CREATE ROLE /d' /docker-entrypoint-initdb.d/01-roles.sql | psql -q -U postgres -d buddha -v ON_ERROR_STOP=1"
docker compose exec -T redis redis-cli FLUSHALL
# The images the deleted rows pointed at (skipped when no bucket is named).
docker compose run --rm --no-deps api node packages/storage/dist/empty-cli.js --yes
# The service's own command: every migration, then the seed.
docker compose run --rm migrate
docker compose up -d --wait --wait-timeout 300

# Every step succeeded: the data the dump held is gone on purpose, so the dump goes too.
trap - EXIT
if [ -n "$DUMP" ]; then
  rm -f "$DUMP"
  echo "reset-db.sh: deleted the pre-reset dump $DUMP"
fi
docker compose ps
echo "reset-db.sh: done. Check the site (docs/RESET.md)."
# A failed run's dump outlives the re-run that finished its job; name it, never delete it here.
for kept in "$DUMPS"/buddha-pre-reset-*.dump; do
  if [ -e "$kept" ]; then echo "reset-db.sh: an earlier run's dump is still on disk: $kept"; fi
done
