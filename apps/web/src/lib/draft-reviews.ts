import {
  changeDraftReviewerBodySchema,
  type DraftReview,
  type DraftReviewsQuery,
} from '@buddha/shared';
import { copy } from '@/copy';
import { formatElapsed } from './admin-observation-metrics';
import { type AdminMarket, isApiError, isForAnotherAccount } from './api';

export const DRAFT_REVIEWS_KEY = ['admin', 'draft-reviews'] as const;
export function draftQueueKey(operator: string, queue: DraftReviewsQuery['queue'], offset: number) {
  return [...DRAFT_REVIEWS_KEY, operator, 'list', queue, offset] as const;
}
export function draftReviewerKey(operator: string, marketId: string) {
  return [...DRAFT_REVIEWS_KEY, operator, 'market', marketId] as const;
}

/** Whether an automatic draft, of an issue or of a series, may still wait in a review queue. */
export function inDraftReview(
  market: Pick<AdminMarket, 'status' | 'generatedDraft' | 'seriesDraft'>,
) {
  if (market.status !== 'draft' && market.status !== 'review') return false;
  const state = market.generatedDraft?.state;
  return state === 'draft' || state === 'submitted' || market.seriesDraft !== undefined;
}

export function draftReviewElapsed(review: DraftReview) {
  const elapsed = Date.parse(review.asOf) - Date.parse(review.enteredAt);
  if (!Number.isFinite(elapsed) || elapsed < 0) return copy.adminObservationNone;
  return copy.adminDraftReviewElapsed.replace('{elapsed}', formatElapsed(elapsed));
}

export type ReviewerDialog = { action: 'release' | 'transfer'; review: DraftReview };

export function sameReviewer(target: DraftReview, current: DraftReview) {
  return (
    target.marketId === current.marketId &&
    target.revision === current.revision &&
    target.reviewer?.id === current.reviewer?.id
  );
}

/** This marker pins the review revision, never the publication assignment. */
export function reviewerChange(
  review: DraftReview,
  operatorId: string | undefined,
  action: 'start' | 'release' | 'transfer',
  reason = '',
  reviewerId = '',
) {
  if ((action === 'start') !== (review.reviewer === null)) return null;
  if (action === 'transfer' && (!reviewerId || reviewerId === review.reviewer?.id)) return null;
  const parsed = changeDraftReviewerBodySchema.safeParse({
    expectedRevision: review.revision,
    expectedAccountId: operatorId,
    action,
    ...(action === 'transfer' ? { reviewerId } : {}),
    ...(action === 'start' ? {} : { reason }),
  });
  return parsed.success ? parsed.data : null;
}

export function reviewerFailure(error: unknown) {
  if (isForAnotherAccount(error)) return copy.sessionChanged;
  if (isApiError(error)) {
    if (error.status === 401) return copy.errUnauthenticated;
    if (error.status === 403) return copy.adminOnly;
    if (error.code === 'ONBOARDING_REQUIRED') return copy.errPostOnboarding;
    if (error.status === 404) return copy.adminDraftReviewGone;
    if (error.status === 409) return copy.adminDraftReviewConflict;
    if (error.code === 'VALIDATION_ERROR') return copy.adminDraftReviewInvalid;
  }
  return copy.errUnknown;
}
