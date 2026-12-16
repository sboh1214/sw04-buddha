import { enqueueAdminAlert, readOperationsCounts, schema, type Db } from '@buddha/db';
import { and, eq, sql } from 'drizzle-orm';

const { adminAlerts } = schema;
const type = 'operations_digest';
const hourMs = 3_600_000;

/** BullMQ produces the next cron job when the current one starts. On
 * recovery it can skip several slots. Record only the latest one due. */
export async function recordOperationsDigest(db: Db, scheduledAt: Date) {
  const ms = scheduledAt.getTime();
  if (![0, 9].includes(scheduledAt.getUTCHours()) || ms % hourMs !== 0)
    throw new Error('Invalid digest slot');
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('buddha:operations_digest'),1)`);
    const now = Date.now();
    if (now < ms) return false;
    // Seoul 09:00 and 18:00 are 00:00 and 09:00 UTC respectively.
    const current = new Date(now);
    const hour = current.getUTCHours() < 9 ? 9 : 18;
    const day = current.toISOString().slice(0, 10);
    const slot = `${day} ${hour === 9 ? '09' : '18'}:00`;
    const eventKey = `digest:${day}:${hour}`;
    // An already delivered slot must not acquire new recipients on retry.
    const [prior] = await tx
      .select({ id: adminAlerts.id })
      .from(adminAlerts)
      .where(and(eq(adminAlerts.type, type), eq(adminAlerts.eventKey, eventKey)));
    if (prior) return false;
    const counts = await readOperationsCounts(tx);
    const { created } = await enqueueAdminAlert(tx, {
      type,
      eventKey,
      urgency: 'regular',
      params: { slot, unreviewedDrafts: counts.drafts, pendingReviews: counts.reviews },
    });
    return created;
  });
}
