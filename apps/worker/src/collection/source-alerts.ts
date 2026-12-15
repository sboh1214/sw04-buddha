import {
  enqueueAdminAlert,
  readCollectionSources,
  schema,
  withTransactionRetry,
  type Db,
} from '@buddha/db';
import { inArray, sql } from 'drizzle-orm';

const { allowedSources, adminAlerts, collectionObservations, collectionRuns } = schema;
const type = 'collection_stale';

type Incident = {
  sourceId: number;
  reason: 'stale' | 'failures';
  eventKey: string;
};

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Target = {
  id: number;
  updated: string;
  alerted: string | null;
  since: string;
  through: string | null;
  runs: string;
  prefix: string;
};
type Checkpoint = Target & {
  changed: string | null;
};

// Only metadata per eligible feed. The append-only run and its observations
// commit together. Count the indexed run keys up to the prior high-water mark:
// a late commit there (even at the same millisecond) invalidates that proof.
const checkpoints = new WeakMap<Db, Map<number, Checkpoint>>();
const pageSize = 128;
type Page = { oldest: string; id: string; changed: string | null; size: number };

/** Start at the newest success and stop on the first page with a change.
 * Include the preceding run in the window even across a page/checkpoint
 * boundary. Only items absent from that run need an older per-item probe. */
async function latestChange(tx: Tx, target: Target, saved?: Checkpoint): Promise<string | null> {
  const { id, since, through } = target;
  if (!through || Date.parse(through) < Date.parse(since)) return null;
  const prior =
    saved?.updated === target.updated &&
    saved.runs === target.prefix &&
    Date.parse(saved.since) <= Date.parse(since)
      ? saved
      : undefined;
  const unchanged =
    prior?.changed && Date.parse(prior.changed) >= Date.parse(since) ? prior.changed : null;
  if (through === prior?.through) return unchanged;

  let cursor: Page | undefined;
  for (;;) {
    const { rows }: { rows: Page[] } = await tx.execute<Page>(sql`
      WITH batch AS MATERIALIZED (
        SELECT r.id, r.created_at FROM ${collectionRuns} r
        WHERE r.source_id = ${id} AND r.status = 'succeeded' AND r.item_count > 0
          AND r.created_at BETWEEN ${since} AND ${through}
          ${prior?.through ? sql`AND r.created_at > ${prior.through}` : sql``}
          ${cursor ? sql`AND (r.created_at, r.id) < (${cursor.oldest}, ${cursor.id})` : sql``}
        ORDER BY r.created_at DESC, r.id DESC LIMIT ${pageSize}
      ), oldest AS (
        SELECT id, created_at FROM batch ORDER BY created_at, id LIMIT 1
      ), context AS (
        SELECT *, true AS current FROM batch
        UNION ALL (
          SELECT r.id, r.created_at, false FROM ${collectionRuns} r
          WHERE r.source_id = ${id} AND r.status = 'succeeded' AND r.item_count > 0
            AND (r.created_at, r.id) < (SELECT created_at, id FROM oldest)
          ORDER BY r.created_at DESC, r.id DESC LIMIT 1
        )
      ), observations AS (
        SELECT r.*, o.item_id, o.fingerprint,
               lag(o.fingerprint) OVER (PARTITION BY o.item_id ORDER BY r.created_at, r.id) AS prior
        FROM context r JOIN ${collectionObservations} o ON o.run_id = r.id
      )
      SELECT id, created_at::text AS oldest, (SELECT count(*)::int FROM batch) AS size,
        (SELECT max(o.created_at)::text FROM observations o
         WHERE o.current AND o.fingerprint IS DISTINCT FROM coalesce(o.prior, (
           SELECT p.fingerprint FROM ${collectionObservations} p
           JOIN ${collectionRuns} r ON r.id = p.run_id
           WHERE r.source_id = ${id} AND p.item_id = o.item_id
             AND (r.created_at, r.id) < (o.created_at, o.id)
           ORDER BY r.created_at DESC, r.id DESC LIMIT 1
         ))) AS changed
      FROM oldest
    `);
    cursor = rows[0];
    if (!cursor || cursor.changed || cursor.size < pageSize) return cursor?.changed ?? unchanged;
  }
}

/** #450, M15-D36. One snapshot for eligibility, observations and the outbox.
 * Publish checkpoints only after commit. A restart or competing worker can
 * always rebuild them from the immutable runs and the latest alert. */
export async function scanSourceAlerts(db: Db): Promise<number> {
  const result = await withTransactionRetry(db, async (tx) => {
    await tx.setTransaction({ isolationLevel: 'serializable' });
    const sources = await readCollectionSources(tx);
    const next = new Map<number, Checkpoint>();
    if (!sources.length) return { created: 0, next };

    // A recovery might have ended while monitoring was down. Look back one
    // interval from the prior alert, or from now on the first scan.
    const prior = checkpoints.get(db);
    const saved = Array.from(prior?.values() ?? [], ({ id, through }) => ({ id, through }));
    const targets = await tx.execute<Target>(sql`
      WITH previous AS (
        SELECT params->>'sourceId' AS source, max(created_at) AS alerted
        FROM ${adminAlerts} WHERE type = ${type} GROUP BY 1
      )
      SELECT s.id, s.updated_at::text AS updated, alerted::text AS alerted,
             greatest(s.updated_at, coalesce(alerted, now()::timestamptz(3))
               - expected_interval_minutes * interval '1 minute')::text AS since,
             keys.*
      FROM ${allowedSources} s
      LEFT JOIN previous ON source = s.id::text AND alerted >= s.updated_at
      LEFT JOIN jsonb_to_recordset(${JSON.stringify(saved)}::jsonb) c(id int, through timestamptz)
        ON c.id = s.id
      CROSS JOIN LATERAL (
        SELECT max(r.created_at)::text AS through, count(*)::text AS runs,
               (count(*) FILTER (WHERE r.created_at <= c.through))::text AS prefix
        FROM ${collectionRuns} r
        WHERE r.source_id = s.id AND r.created_at <= now()::timestamptz(3)
      ) keys
      WHERE ${inArray(
        sql`s.id`,
        sources.map((s) => s.id),
      )}
    `);
    for (const target of targets.rows) {
      const changed = await latestChange(tx, target, prior?.get(target.id));
      next.set(target.id, { ...target, changed });
    }
    const { rows } = await tx.execute<Incident>(sql`
      WITH due AS (
        SELECT s.id, s.updated_at, c.alerted, now()::timestamptz(3) AS at,
               coalesce(c.changed, s.updated_at) + s.expected_interval_minutes * interval '1 minute' AS deadline
        FROM ${allowedSources} s
        JOIN jsonb_to_recordset(${JSON.stringify([...next.values()])}::jsonb)
          c(id int, alerted timestamptz, changed timestamptz) ON c.id = s.id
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
    return { created, next };
  });
  checkpoints.set(db, result.next);
  return result.created;
}
