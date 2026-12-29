/**
 * Empties every table in schema `public` — accounts, sessions and categories included — and
 * restarts their sequences. The schema, the grants and `drizzle.__drizzle_migrations` (another
 * schema) are left alone, so `db:migrate` has nothing to redo and the seed refills the rest. The
 * table list is read from `pg_tables` when the statement runs, so a table a later migration
 * adds is never missed.
 *
 * `pnpm --filter @buddha/db run db:wipe` runs it on a development database (wipe-cli.ts), and the
 * test harness's `reset()` before every DB-backed case. A deployed database is dropped and created
 * instead (deploy/reset-db.sh).
 * TRUNCATE is the table owner's privilege: run it as buddha_migrate (or the superuser), never as
 * buddha_app.
 */
export const WIPE_PUBLIC_TABLES_SQL = `DO $$
DECLARE
  table_list text;
BEGIN
  SELECT string_agg(format('%I.%I', schemaname, tablename), ', ' ORDER BY tablename)
    INTO table_list
    FROM pg_tables
   WHERE schemaname = 'public';
  IF table_list IS NOT NULL THEN
    EXECUTE 'TRUNCATE TABLE ' || table_list || ' RESTART IDENTITY CASCADE';
  END IF;
END
$$;`;
