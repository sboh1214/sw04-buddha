import {
  DRAFT_REVIEW_PAGE_SIZE,
  type DraftReview,
  type DraftReviews,
  type DraftReviewsQuery,
} from '@buddha/shared';
import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { reviewTarget } from './draft-review-clock.js';
import { draftReviews, issueDraftRuns, markets, profiles } from './schema/index.js';

type Reader = Pick<Db, 'select'>;

// List, detail and changes use the same definition of a queued draft. A completed
// check can report missing settings that the reviewing admin still needs to supply.
async function readQueue(
  db: Reader,
  scope: DraftReviewsQuery | { runId: string },
): Promise<DraftReviews> {
  const page = 'queue' in scope;
  const urgent = page && scope.queue === 'urgent';
  const rows = await db
    .select({
      runId: draftReviews.runId,
      issueId: issueDraftRuns.issueId,
      marketId: markets.id,
      title: markets.title,
      status: sql<DraftReview['status']>`${markets.status}`,
      enteredAt: draftReviews.enteredAt,
      urgentAt: draftReviews.urgentAt,
      startedAt: draftReviews.startedAt,
      reviewerId: draftReviews.reviewerId,
      nickname: profiles.nickname,
      role: profiles.role,
      closedAt: profiles.closedAt,
      revision: draftReviews.revision,
      // One snapshot and one database instant for every item on this page.
      asOfMs: sql`(extract(epoch from statement_timestamp()) * 1000)::bigint`.mapWith(Number),
    })
    .from(draftReviews)
    .innerJoin(issueDraftRuns, eq(issueDraftRuns.runId, draftReviews.runId))
    .innerJoin(markets, eq(markets.id, issueDraftRuns.marketId))
    .leftJoin(profiles, eq(profiles.userId, draftReviews.reviewerId))
    .where(
      and(
        eq(issueDraftRuns.lifecycle, 'active'),
        isNotNull(issueDraftRuns.draftChecks),
        inArray(markets.status, ['draft', 'review']),
        !page
          ? eq(draftReviews.runId, scope.runId)
          : urgent
            ? isNotNull(draftReviews.urgentAt)
            : isNull(draftReviews.urgentAt),
      ),
    )
    .orderBy(asc(urgent ? draftReviews.urgentAt : draftReviews.enteredAt), asc(draftReviews.runId))
    .offset(page ? scope.offset : 0)
    .limit(page ? DRAFT_REVIEW_PAGE_SIZE + 1 : 1);

  const reviews = rows.slice(0, DRAFT_REVIEW_PAGE_SIZE).map((row): DraftReview => {
    const targetAt = row.urgentAt && reviewTarget(row.urgentAt);
    return {
      runId: row.runId,
      issueId: row.issueId,
      marketId: row.marketId,
      title: row.title,
      status: row.status,
      urgent: row.urgentAt !== null,
      enteredAt: (row.urgentAt ?? row.enteredAt).toISOString(),
      startedAt: row.startedAt?.toISOString() ?? null,
      targetAt: targetAt?.toISOString() ?? null,
      overdue: targetAt !== null && (row.startedAt?.getTime() ?? row.asOfMs) > targetAt.getTime(),
      reviewer:
        row.reviewerId === null
          ? null
          : {
              id: row.reviewerId,
              nickname: row.nickname,
              isAdmin: row.role === 'admin' && row.closedAt === null,
            },
      revision: row.revision,
      asOf: new Date(row.asOfMs).toISOString(),
    };
  });
  return { reviews, hasMore: rows.length > DRAFT_REVIEW_PAGE_SIZE };
}

export function readDraftReviews(db: Reader, query: DraftReviewsQuery): Promise<DraftReviews> {
  return readQueue(db, query);
}

export async function readDraftReview(db: Reader, runId: string): Promise<DraftReview | undefined> {
  return (await readQueue(db, { runId })).reviews[0];
}
