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
  failed: string | null;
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
        SELECT DISTINCT ON (params->>'sourceId') params->>'sourceId' AS source, created_at AS alerted,
               split_part(event_key, ':', 3) AS revision,
               substring(event_key FROM ':failure:([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$') AS failed
        FROM ${adminAlerts} WHERE type = ${type}
        ORDER BY params->>'sourceId', created_at DESC, id DESC
      )
      SELECT s.id, s.updated_at::text AS updated, alerted::text AS alerted, failed,
             greatest(s.updated_at, coalesce(alerted, now()::timestamptz(3))
               - expected_interval_minutes * interval '1 minute')::text AS since,
             keys.*
      FROM ${allowedSources} s
      LEFT JOIN previous ON source = s.id::text AND alerted >= s.updated_at
        AND previous.revision = (extract(epoch from s.updated_at) * 1000)::bigint::text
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
    // An alert pins the newest failed run it saw. Even if a preceding
    // success commits late, or more failures accumulate, only a streak break
    // *after* that marker while the feed was fresh can rearm this incident.
    const { rows } = await tx.execute<Incident>(sql`
      WITH due AS (
        SELECT s.id, s.updated_at, c.alerted, now()::timestamptz(3) AS at,
               marker.created_at AS failed_at, marker.id AS failed_id,
               coalesce(c.changed, s.updated_at) + s.expected_interval_minutes * interval '1 minute' AS deadline
        FROM ${allowedSources} s
        JOIN jsonb_to_recordset(${JSON.stringify([...next.values()])}::jsonb)
          c(id int, alerted timestamptz, failed uuid, changed timestamptz) ON c.id = s.id
        LEFT JOIN ${collectionRuns} marker ON marker.id = c.failed AND marker.source_id = s.id
      ), incidents AS (
        SELECT d.id AS "sourceId", CASE WHEN d.at > d.deadline THEN 'stale' ELSE 'failures' END AS reason,
               'source:' || d.id || ':' || (extract(epoch from d.updated_at)*1000)::bigint || ':' ||
               coalesce('failure:' || streak.latest, recovery.id::text, 'initial') AS "eventKey"
        FROM due d
        LEFT JOIN LATERAL (
          SELECT r.id, r.created_at FROM ${collectionRuns} r
          WHERE r.source_id = d.id AND r.status = 'succeeded'
            AND r.created_at BETWEEN coalesce(d.failed_at, d.updated_at) AND least(d.deadline, d.at)
          ORDER BY r.created_at DESC, r.id DESC LIMIT 1
        ) recovery ON true
        LEFT JOIN LATERAL (
          SELECT (array_agg(id ORDER BY created_at DESC, id DESC))[1] AS latest FROM (
            SELECT r.id, r.created_at, r.status FROM ${collectionRuns} r
            WHERE r.source_id = d.id AND r.created_at BETWEEN d.updated_at AND d.at
            ORDER BY r.created_at DESC, r.id DESC LIMIT 3
          ) recent HAVING count(*) = 3 AND bool_and(status = 'failed')
        ) streak ON true
        WHERE (d.alerted IS NULL OR d.alerted <= d.deadline)
          AND (d.failed_id IS NULL OR (recovery.created_at, recovery.id) > (d.failed_at, d.failed_id))
          AND (d.at > d.deadline OR streak.latest IS NOT NULL)
      )
      SELECT i.* FROM incidents i
      WHERE NOT EXISTS (
        SELECT FROM ${adminAlerts} a WHERE a.type = ${type} AND a.event_key = i."eventKey"
      ) ORDER BY i."sourceId"
    `);

    // Once stale, even a successful replay cannot end the incident.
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
