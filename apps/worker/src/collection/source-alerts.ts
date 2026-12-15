import {
  enqueueAdminAlert,
  readCollectionSources,
  schema,
  withTransactionRetry,
  type Db,
} from '@buddha/db';
import { inArray, sql, type SQL } from 'drizzle-orm';

const { allowedSources, adminAlerts, collectionObservations, collectionRuns } = schema;
const type = 'collection_stale';

type Incident = {
  sourceId: number;
  reason: 'stale' | 'failures';
  eventKey: string;
};

// Probe older history only for the first observation per (feed, item) in
// this range. The item might have been collected first from another feed.
function changesIn(range: SQL) {
  return sql`
    SELECT source_id, max(created_at) AS changed FROM (
      SELECT r.source_id, r.created_at, r.id, o.item_id, o.fingerprint,
             lag(o.fingerprint) OVER (
               PARTITION BY r.source_id, o.item_id ORDER BY r.created_at, r.id
             ) AS prior
      FROM targets t
      JOIN ${collectionRuns} r ON r.source_id = t.id AND r.status = 'succeeded'
        AND r.created_at >= t.updated_at AND ${range}
      JOIN ${collectionObservations} o ON o.run_id = r.id
    ) o
    WHERE o.fingerprint IS DISTINCT FROM coalesce(o.prior, (
      SELECT p.fingerprint FROM ${collectionObservations} p
      JOIN ${collectionRuns} r ON r.id = p.run_id
      WHERE r.source_id = o.source_id AND p.item_id = o.item_id
        AND (r.created_at, r.id) < (o.created_at, o.id)
      ORDER BY r.created_at DESC, r.id DESC LIMIT 1
    ))
    GROUP BY source_id
  `;
}

/** #450, M15-D36. One snapshot for target eligibility, the feed's observations
 * and the outbox. A concurrent writer of the same alert retries with a new snapshot. */
export function scanSourceAlerts(db: Db): Promise<number> {
  return withTransactionRetry(db, async (tx) => {
    await tx.setTransaction({ isolationLevel: 'serializable' });
    const sources = await readCollectionSources(tx);
    if (!sources.length) return 0;

    // Check the current interval first. Only a now-stale feed with a prior
    // alert needs a look further back. It could have recovered between scans,
    // even if that entire healthy interval passed while the monitor was down.
    const { rows } = await tx.execute<Incident>(sql`
      WITH previous AS (
        SELECT params->>'sourceId' AS source, max(created_at) AS alerted
        FROM ${adminAlerts} WHERE type = ${type} GROUP BY 1
      ), targets AS (
        SELECT id, updated_at, alerted, now()::timestamptz(3) AS at,
               expected_interval_minutes * interval '1 minute' AS period
        FROM ${allowedSources}
        LEFT JOIN previous ON source = id::text AND alerted >= updated_at
        WHERE ${inArray(
          allowedSources.id,
          sources.map((s) => s.id),
        )}
      ), recent AS (
        ${changesIn(sql`r.created_at BETWEEN t.at - t.period AND t.at`)}
      ), earlier AS (
        ${changesIn(sql`t.alerted IS NOT NULL
          AND NOT EXISTS (SELECT FROM recent WHERE source_id = t.id)
          AND r.created_at >= t.alerted - t.period AND r.created_at < t.at - t.period`)}
      ), due AS (
        SELECT t.*, coalesce(c.changed, e.changed, t.updated_at) + t.period AS deadline
        FROM targets t LEFT JOIN recent c ON t.id = c.source_id
        LEFT JOIN earlier e ON t.id = e.source_id
      ), incidents AS (
        SELECT id AS "sourceId", CASE WHEN at > deadline THEN 'stale' ELSE 'failures' END AS reason,
               'source:' || id || ':' || (extract(epoch from updated_at)*1000)::bigint || ':' ||
               coalesce((
                 SELECT r.id::text FROM ${collectionRuns} r
                 WHERE r.source_id = d.id AND r.status <> 'failed'
                   AND r.created_at BETWEEN d.updated_at AND least(d.deadline,d.at)
                 ORDER BY r.created_at DESC, r.id DESC LIMIT 1
               ), 'initial') AS "eventKey"
        FROM due d
        WHERE (alerted IS NULL OR alerted <= deadline) AND (
          at > deadline OR (
            SELECT count(*) = 3 AND bool_and(status = 'failed') FROM (
              SELECT status FROM ${collectionRuns} r
              WHERE r.source_id = d.id AND r.created_at BETWEEN d.updated_at AND d.at
              ORDER BY r.created_at DESC, r.id DESC LIMIT 3
            ) recent
          )
        )
      )
      SELECT i.* FROM incidents i
      WHERE NOT EXISTS (
        SELECT FROM ${adminAlerts} a WHERE a.type = ${type} AND a.event_key = i."eventKey"
      ) ORDER BY i."sourceId"
    `);

    // The last streak break at or before the deadline identifies both kinds
    // of alert. Once stale, even a successful replay cannot end the incident.
    // Never re-fan-out to new admins on every scan of an unresolved incident.
    let created = 0;
    for (const { sourceId, reason, eventKey } of rows) {
      const result = await enqueueAdminAlert(tx, {
        type,
        eventKey,
        urgency: 'regular',
        params: { sourceId, reason },
      });
      if (result.created) created++;
    }
    return created;
  });
}
