import { correctionFixtureUrls } from './reconciliation-correction-worker.mjs';

// A public book deliberately has neither order IDs nor strategy keys. Read only
// the test market's bot rows through the app role, outside Playwright’s loader.
async function snapshot(marketId) {
  const urls = correctionFixtureUrls();
  if (new URL(urls.appUrl).username !== 'buddha_app') throw new Error('Expected the app role');
  const { createDb, closeDb } = await import('@buddha/db');
  const db = createDb(urls.appUrl, {
    max: 1,
    applicationName: 'e2e-restart',
    onPoolError: () => {},
  });
  try {
    const conn = await db.$client.connect();
    try {
      await conn.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const {
        rows: [actor],
      } = await conn.query('SELECT current_database() AS db, current_user AS role');
      if (actor.db !== urls.database || actor.role !== 'buddha_app')
        throw new Error('Wrong fixture');
      if ((await conn.query('SELECT 1 FROM allowed_sources WHERE enabled LIMIT 1')).rowCount)
        throw new Error('A restart test must never collect live feeds');
      if (!marketId) return null;
      const {
        rows: [clock],
      } = await conn.query(
        `
        SELECT clock_timestamp() AS now, EXISTS (
          SELECT 1 FROM maker_watch_evidence WHERE market_id=$1 AND kind='duplicateStrategy'
        ) AS overlap`,
        [marketId],
      );
      const { rows } = await conn.query(
        `
        SELECT o.id, o.status, o.outcome, o.side, o.limit_price AS price,
          o.qty-o.filled_qty AS remaining, o.maker_strategy AS strategy, o.expires_at AS deadline
        FROM orders o JOIN "user" u ON u.id=o.user_id
        WHERE o.market_id=$1 AND u.account_type='market_maker'
        ORDER BY o.outcome,o.side,o.limit_price,o.arrival_seq`,
        [marketId],
      );
      return { ...clock, rows };
    } finally {
      conn.release(true);
    }
  } finally {
    await closeDb(db);
  }
}

if (process.argv[2] === 'restart-book') {
  snapshot(process.argv[3]).then(
    (result) => process.stdout.write(JSON.stringify(result)),
    () => {
      process.exitCode = 1;
    },
  );
}
