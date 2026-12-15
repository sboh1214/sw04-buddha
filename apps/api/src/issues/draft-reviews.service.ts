import { Inject, Injectable } from '@nestjs/common';
import { lockMarket, readDraftReview, readDraftReviews, schema, type Db } from '@buddha/db';
import {
  INT4_MAX,
  type ChangeDraftReviewerBody,
  type DraftReview,
  type DraftReviewsQuery,
} from '@buddha/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { AppError } from '../common/errors/app-error.js';
import { clockTimestamp } from '../infra/db/clock.js';
import { DB } from '../infra/db/db.provider.js';
import { requireAdmin } from './issue-triage.service.js';

const { draftReviews, issueDraftRuns, profiles, adminActions } = schema;

function notFound() {
  return new AppError('NOT_FOUND', { message: 'Draft review not found' });
}

function conflict() {
  return new AppError('ISSUE_TRIAGE_CONFLICT', { message: 'The draft or its reviewer changed' });
}

@Injectable()
export class DraftReviewsService {
  constructor(@Inject(DB) private readonly db: Db) {}

  list(query: DraftReviewsQuery) {
    return readDraftReviews(this.db, query);
  }

  async detail(runId: string): Promise<DraftReview> {
    const review = await readDraftReview(this.db, runId);
    if (!review) throw notFound();
    return review;
  }

  change(adminId: string, runId: string, body: ChangeDraftReviewerBody): Promise<DraftReview> {
    return this.db.transaction(async (tx) => {
      // Read only the immutable market identity before taking the same locks as
      // submission, rejection and alert processing. A claim is never an edit lock.
      const [draft] = await tx
        .select({ marketId: issueDraftRuns.marketId })
        .from(issueDraftRuns)
        .where(eq(issueDraftRuns.runId, runId));
      if (!draft?.marketId) throw notFound();
      await lockMarket(tx, draft.marketId);
      await requireAdmin(tx, adminId);
      const [row] = await tx
        .select({
          reviewerId: draftReviews.reviewerId,
          startedAt: draftReviews.startedAt,
          revision: draftReviews.revision,
        })
        .from(draftReviews)
        .where(eq(draftReviews.runId, runId))
        .for('update');
      if (!row) throw notFound();
      const before = row.reviewerId;
      const { action } = body;
      if (
        row.revision !== body.expectedRevision ||
        row.revision === INT4_MAX ||
        (action === 'start' ? before !== null : before === null)
      )
        throw conflict();

      const after = action === 'start' ? adminId : action === 'release' ? null : body.reviewerId;
      if (action === 'transfer') {
        if (before === body.reviewerId) throw conflict();
        const [recipient] = await tx
          .select({ id: profiles.userId })
          .from(profiles)
          .where(
            and(
              eq(profiles.userId, body.reviewerId),
              eq(profiles.role, 'admin'),
              isNull(profiles.closedAt),
            ),
          );
        if (!recipient) throw conflict();
      }

      const now = await clockTimestamp(tx);
      const revision = row.revision + 1;
      await tx
        .update(draftReviews)
        .set({
          reviewerId: after,
          revision,
          startedAt: row.startedAt === null ? now : undefined,
          nextAlertAt: null,
        })
        .where(eq(draftReviews.runId, runId));
      // A draft that left the queue during the wait must roll back the marker too.
      const updated = await readDraftReview(tx, runId);
      if (!updated) throw conflict();
      await tx.insert(adminActions).values({
        adminId,
        type: 'draft_reviewer_change',
        targetType: 'market',
        targetId: draft.marketId,
        createdAt: now,
        payload: {
          runId,
          before,
          after,
          revision,
          action,
          reason: action === 'start' ? null : body.reason,
        },
      });
      return updated;
    });
  }
}
