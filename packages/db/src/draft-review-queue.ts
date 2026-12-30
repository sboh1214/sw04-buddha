import {
  DRAFT_REVIEW_PAGE_SIZE,
  type DraftReview,
  type DraftReviews,
  type DraftReviewsQuery,
} from '@buddha/shared';
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { reviewTarget } from './draft-review-clock.js';
import {
  collectedItems,
  draftReviews,
  issueDraftRuns,
  issueGroups,
  marketEvents,
  markets,
  profiles,
  series,
  seriesOccurrences,
} from './schema/index.js';

type Reader = Pick<Db, 'select'>;

/**
 * An automatic draft that still belongs to the review queue: a draft or in review, and not yet
 * rejected, nor discarded or replaced as an issue's can be. The list, one review, its changes and
 * the operations counts all use this. Join issue_draft_runs on the left.
 */
export const queuedReview = and(
  inArray(markets.status, ['draft', 'review']),
  or(
    eq(issueDraftRuns.lifecycle, 'active'),
    and(
      isNull(draftReviews.runId),
      sql`not exists (select 1 from ${marketEvents}
        where ${marketEvents.marketId} = ${draftReviews.marketId} and ${marketEvents.type} = 'rejected')`,
    ),
  ),
)!;

// A completed check can report missing settings that the reviewing admin still needs to supply.
async function readQueue(
  db: Reader,
  scope: DraftReviewsQuery | { marketId: string },
): Promise<DraftReviews> {
  const page = 'queue' in scope;
  const urgent = page && scope.queue === 'urgent';
  const rows = await db
    .select({
      marketId: markets.id,
      issueId: issueDraftRuns.issueId,
      issueTitle: collectedItems.title,
      seriesId: series.id,
      seriesName: series.name,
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
    .innerJoin(markets, eq(markets.id, draftReviews.marketId))
    .leftJoin(issueDraftRuns, eq(issueDraftRuns.runId, draftReviews.runId))
    .leftJoin(issueGroups, eq(issueGroups.id, issueDraftRuns.issueId))
    .leftJoin(collectedItems, eq(collectedItems.id, issueGroups.leadItemId))
    .leftJoin(seriesOccurrences, eq(seriesOccurrences.marketId, draftReviews.marketId))
    .leftJoin(series, eq(series.id, seriesOccurrences.seriesId))
    .leftJoin(profiles, eq(profiles.userId, draftReviews.reviewerId))
    .where(
      and(
        queuedReview,
        !page
          ? eq(draftReviews.marketId, scope.marketId)
          : urgent
            ? isNotNull(draftReviews.urgentAt)
            : isNull(draftReviews.urgentAt),
      ),
    )
    .orderBy(
      asc(urgent ? draftReviews.urgentAt : draftReviews.enteredAt),
      asc(draftReviews.marketId),
    )
    .offset(page ? scope.offset : 0)
    .limit(page ? DRAFT_REVIEW_PAGE_SIZE + 1 : 1);

  const reviews = rows.slice(0, DRAFT_REVIEW_PAGE_SIZE).map((row): DraftReview => {
    const targetAt = row.urgentAt && reviewTarget(row.urgentAt);
    return {
      marketId: row.marketId,
      title: row.title,
      origin:
        row.issueId === null
          ? { kind: 'series', id: row.seriesId!, title: row.seriesName! }
          : { kind: 'issue', id: row.issueId, title: row.issueTitle! },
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

export async function readDraftReview(
  db: Reader,
  marketId: string,
): Promise<DraftReview | undefined> {
  return (await readQueue(db, { marketId })).reviews[0];
}
