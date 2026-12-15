import { and, eq, isNull, lt, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { urgentIssueRequests as requests } from './schema/index.js';

// A queue backlog or a worker interruption must not replay old operator input.
// Claim, completion, read-side expiry and the periodic sweep use this same clock.
export const URGENT_ISSUE_WINDOW_MS = 15 * 60_000;
export const staleUrgentRequest = lt(
  requests.createdAt,
  sql`clock_timestamp() - ${URGENT_ISSUE_WINDOW_MS} * interval '1 millisecond'`,
);

export async function expireUrgentRequests(db: Db) {
  await db
    .update(requests)
    .set({ input: null, reason: 'expired', finishedAt: sql`clock_timestamp()` })
    .where(and(isNull(requests.finishedAt), staleUrgentRequest));
}

export async function failQueuedUrgentRequest(db: Db, requestId: string) {
  await db
    .update(requests)
    .set({ input: null, reason: 'queue_failed', finishedAt: sql`clock_timestamp()` })
    .where(
      and(eq(requests.id, requestId), isNull(requests.claimedAt), isNull(requests.finishedAt)),
    );
}
