import { enqueueAdminAlert, schema, type Db } from '@buddha/db';
import { MARKET_REVIEW_APPROVAL_KIND } from '@buddha/shared';
import { and, eq, sql } from 'drizzle-orm';

const { adminAlerts, approvalRequests, draftReviews, issueDraftRuns, markets } = schema;
const type = 'operations_digest';
const hourMs = 3_600_000;

/** The scheduled KST slot owns the receipt, even on a delayed retry. Once a
 * newer slot is due, never backfill old counts with today's queue state. */
export async function recordOperationsDigest(db: Db, scheduledAt: Date) {
  const ms = scheduledAt.getTime();
  const hour = scheduledAt.getUTCHours() + 9;
  if ((hour !== 9 && hour !== 18) || ms % hourMs !== 0) throw new Error('Invalid digest slot');
  const day = scheduledAt.toISOString().slice(0, 10);
  const slot = `${day} ${hour === 9 ? '09' : '18'}:00`;
  const eventKey = `digest:${day}:${hour}`;
  const end = ms + (hour === 9 ? 9 : 15) * hourMs;
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('buddha:operations_digest'),hashtext(${eventKey}))`,
    );
    const now = Date.now();
    if (now < ms || now >= end) return false;
    // An already delivered slot must not acquire new recipients on retry.
    const [prior] = await tx
      .select({ id: adminAlerts.id })
      .from(adminAlerts)
      .where(and(eq(adminAlerts.type, type), eq(adminAlerts.eventKey, eventKey)));
    if (prior) return false;
    // Count checked drafts even before the reminder scan creates their
    // review row. A submitted draft belongs only to the approval queue.
    const {
      rows: [counts],
    } = await tx.execute<{ drafts: number; reviews: number }>(sql`
      SELECT (SELECT count(*)::int FROM ${issueDraftRuns} d
        JOIN ${markets} m ON m.id=d.market_id
        LEFT JOIN ${draftReviews} r ON r.run_id=d.run_id
        WHERE d.lifecycle='active' AND d.draft_checks IS NOT NULL
          AND m.status='draft' AND r.started_at IS NULL) AS drafts,
        (SELECT count(*)::int FROM ${approvalRequests} a
        JOIN ${markets} m ON m.id::text=a.target_id
        WHERE a.status='pending' AND a.kind=${MARKET_REVIEW_APPROVAL_KIND}
          AND a.target_type='market' AND m.status='review') AS reviews`);
    if (!counts) throw new Error('Missing digest counts');
    const { created } = await enqueueAdminAlert(tx, {
      type,
      eventKey,
      urgency: 'regular',
      params: { slot, unreviewedDrafts: counts.drafts, pendingReviews: counts.reviews },
    });
    return created;
  });
}
