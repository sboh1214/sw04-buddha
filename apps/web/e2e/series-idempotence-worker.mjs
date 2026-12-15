import { correctionFixtureUrls } from './reconciliation-correction-worker.mjs';

// The timer has no HTTP entry point. Use its real database routine from a native child,
// after the same disposable database checks as the seed-opening fixture. Never connect
// as the migration owner or provide a general-purpose SQL channel to the browser test.
async function replay(slot, seriesId, occurrenceId) {
  const urls = correctionFixtureUrls();
  if (!process.send || new URL(urls.appUrl).username !== 'buddha_app') {
    throw new Error('Series fixture needs the application role and a parent');
  }
  const { createDb, closeDb, runSeriesSchedule } = await import('@buddha/db');
  const db = createDb(urls.appUrl, {
    max: 2,
    applicationName: 'e2e-series-idempotence',
    onPoolError: () => {},
  });
  try {
    const pool = db.$client;
    const {
      rows: [connection],
    } = await pool.query('SELECT current_database() AS name, current_user AS actor');
    if (connection.name !== urls.database || connection.actor !== 'buddha_app') {
      throw new Error('Unexpected series fixture connection');
    }
    // The timer scans every active series. A previously opened round may be present
    // in this shard. Refuse to process unrelated pending drafts or calendar changes.
    const candidates = await pool.query(
      `SELECT s.id AS series, o.id AS occurrence
       FROM series s JOIN series_occurrences o ON o.series_id = s.id
       JOIN calendar_events c ON c.id = o.calendar_event_id
       WHERE s.state = 'active' AND (
         (o.market_id IS NULL AND o.scheduled_open_at >= $1::timestamptz
          AND o.scheduled_open_at < $1::timestamptz + interval '168 hours')
         OR (o.market_id IS NOT NULL AND (o.calendar_updated_at <> c.updated_at OR c.cancelled_at IS NOT NULL))
       )`,
      [slot],
    );
    if (
      candidates.rowCount !== 1 ||
      candidates.rows[0].series !== seriesId ||
      candidates.rows[0].occurrence !== occurrenceId
    ) {
      throw new Error('Expected one isolated series occurrence');
    }
    const completed = async () => {
      const { rows } = await pool.query(
        'SELECT count(*)::int AS n FROM series_schedule_runs WHERE scheduled_at = $1 AND finished_at IS NOT NULL AND failed = 0',
        [slot],
      );
      return rows[0].n;
    };
    const before = await completed();
    await Promise.all([
      runSeriesSchedule(db, new Date(slot)),
      runSeriesSchedule(db, new Date(slot)),
    ]);
    const runs = (await completed()) - before;
    const receipts = await pool.query(
      `SELECT r.market_id AS "marketId", s.scheduled_at AS slot, jsonb_array_length(r.checks) > 0 AS checked
       FROM series_schedule_results r JOIN series_schedule_runs s ON s.id = r.run_id
       WHERE r.occurrence_id = $1`,
      [occurrenceId],
    );
    // Independent of the occurrence link. An orphan draft created by a losing
    // worker would have its own creation event even if only one receipt survived.
    const creations = await pool.query(
      `SELECT e.market_id AS "marketId", e.to_status AS status, u.account_type AS actor,
              EXISTS (SELECT 1 FROM approval_requests a
                      WHERE a.target_type = 'market' AND a.target_id = e.market_id::text) AS requested
       FROM market_events e JOIN "user" u ON u.id = e.actor_id
       WHERE e.type = 'created' AND e.payload->>'seriesId' = $1 AND e.payload->>'occurrenceId' = $2`,
      [seriesId, occurrenceId],
    );
    return { runs, receipts: receipts.rows, creations: creations.rows };
  } finally {
    await closeDb(db);
  }
}

if (process.argv[2] === 'series-idempotence-worker') {
  replay(process.argv[3], process.argv[4], process.argv[5]).then(
    (result) => process.send(result),
    () => {
      // Suppress raw connection errors and parameter values.
      process.exitCode = 1;
    },
  );
}
