import { correctionFixtureUrls } from './reconciliation-correction-worker.mjs';

// Only the owner of the schema can replace a function, and only on a database that
// `correctionFixtureUrls` accepts: a local test profile or the disposable CI service.
async function countNoFundedMarkets() {
  const urls = correctionFixtureUrls();
  const { createDb, closeDb } = await import('@buddha/db');
  const db = createDb(urls.migrateUrl, {
    max: 1,
    applicationName: 'e2e-market-maker-funding',
    onPoolError: () => {},
  });
  try {
    const { rows } = await db.$client.query(
      'SELECT current_database() AS name, current_user AS owner_role',
    );
    if (rows[0]?.name !== urls.database || rows[0]?.owner_role !== 'buddha_migrate')
      throw new Error('Wrong fixture');
    await db.$client.query(`
      CREATE OR REPLACE FUNCTION market_maker_funding(OUT funded bigint, OUT allocated numeric)
      LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp
      AS $$ SELECT 0::bigint, 0::numeric $$`);
  } finally {
    await closeDb(db);
  }
}

if (process.argv[2] === 'market-maker-funding') {
  countNoFundedMarkets().catch(() => {
    process.exitCode = 1;
  });
}
