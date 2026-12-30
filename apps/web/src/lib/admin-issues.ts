import {
  type AdminIssueDetail,
  type AdminIssueQueue,
  type FeedReview,
  type IssueSummary,
  type RetryIssueDraftBody,
  type UrgentIssueRequest,
  type UrgentIssueReason,
  dismissIssueCandidateBodySchema,
  feedUrlCarriesCredential,
  postLinkHref,
  promoteIssueBodySchema,
  setFeedApprovalBodySchema,
  setIssueStageBodySchema,
  sourceFeedUrlSchema,
} from '@buddha/shared';
import type { Route } from 'next';
import { copy } from '@/copy';
import { isApiError, isForAnotherAccount } from './api';

export const issueQueueKey = (operatorId: string, offset = 0) =>
  ['admin', 'issues', operatorId, offset] as const;

export const issueDetailKey = (operatorId: string, id: string) =>
  ['admin', 'issues', operatorId, 'detail', id] as const;

export const urgentIssuesKey = (operatorId: string) =>
  ['admin', 'issues', operatorId, 'urgent'] as const;

export function issueDetailPath(id: string): Route {
  return `/admin/issues/${id}` as Route;
}

export const ISSUE_STAGE_LABEL = {
  reported: copy.adminIssueReported,
  considering: copy.adminIssueConsidering,
  announced: copy.adminIssueAnnounced,
  effective: copy.adminIssueEffective,
  unclear: copy.adminIssueUnclear,
} satisfies Record<IssueSummary['stageReview']['stage'], string>;

export const URGENT_STATUS_LABEL = {
  queued: copy.adminIssueQueued,
  running: copy.adminIssueRunning,
  finished: copy.adminIssueFinished,
  failed: copy.adminIssueRequestFailed,
} satisfies Record<UrgentIssueRequest['status'], string>;

export const URGENT_REASON_LABEL = {
  no_match: copy.adminIssueNoMatch,
  collection_failed: copy.adminIssueCollectionFailed,
  archive_pending: copy.adminIssueArchivePending,
  unavailable: copy.adminIssueUnavailable,
  draft_failed: copy.adminIssueDraftFailed,
  budget_blocked: copy.adminIssueBudgetBlocked,
  not_approved: copy.adminIssueNoApprovedArticle,
  expired: copy.adminIssueExpired,
  outside_hours: copy.adminIssueOutsideHours,
  review_required: copy.adminIssueReviewRequired,
  same_question: copy.adminIssueSameQuestion,
  result_known: copy.adminIssueResultKnown,
  insufficient: copy.adminIssueInsufficient,
  queue_failed: copy.adminIssueQueueFailed,
  not_authorized: copy.adminIssueNotAuthorized,
  no_draft: copy.adminIssueNoDraft,
} satisfies Record<UrgentIssueReason, string>;

export function urgentPollDelay(requests?: UrgentIssueRequest[]) {
  return requests?.some(({ status }) => status === 'queued' || status === 'running') ? 3000 : false;
}

/** A submission can cancel the first history read. In that case the first
 * successful read may already show a completed job, with no poll to follow. */
export function urgentCompletionTracker(detail?: AdminIssueDetail) {
  // The detail lists completed matches only. A request may have finished
  // between that snapshot and the operator's first receipt read.
  const issueId = detail?.issue.id;
  let seen = detail && new Set(detail.requests.map(({ id }) => id));
  return {
    submitting() {
      seen ??= new Set();
    },
    hasNewCompletion(requests: UrgentIssueRequest[]) {
      const previous = seen;
      const completed = requests
        .filter(
          ({ status, reason }) =>
            (status === 'finished' || status === 'failed') && reason !== 'archive_pending',
        )
        .filter(({ results }) => !issueId || results.some((row) => row.issueId === issueId))
        .map(({ id }) => id);
      seen = new Set(completed);
      return previous !== undefined && completed.some((id) => !previous.has(id));
    },
  };
}

export const ISSUE_GRADE_LABEL = {
  1: copy.adminIssueGradeMarket,
  2: copy.adminIssueGradeCalendar,
  3: copy.adminIssueGradeIndependent,
  4: copy.adminIssueGradeInsufficient,
} satisfies Record<IssueSummary['grade'], string>;

const classification = new Map([
  ['classified', copy.adminIssueClassified],
  ['pending', copy.adminIssuePending],
  ['skipped_no_body', copy.adminIssueNoBody],
  ['skipped_unapproved', copy.adminIssueUnapproved],
  ['skipped_incomplete', copy.adminIssueIncomplete],
  ['skipped_disabled', copy.adminIssueDisabled],
  ['skipped_no_categories', copy.adminIssueNoCategories],
  ['skipped_budget', copy.adminIssueBudget],
  ['skipped_invalid', copy.adminIssueInvalid],
  ['failed', copy.adminIssueFailed],
]);

export function classificationLabel(value: string) {
  return classification.get(value) ?? copy.adminIssueUnknown;
}

export function evidenceHref(value: string) {
  const href = postLinkHref(value);
  return href && !feedUrlCarriesCredential(href) && !/(?:\{|%7b)key(?:\}|%7d)/i.test(href)
    ? href
    : undefined;
}

/** The operator must see the exact address the server will authorize, including any key slot. */
export function reviewableFeed(feed: FeedReview): boolean {
  const url = sourceFeedUrlSchema.safeParse(feed.feedUrl);
  return (
    url.success &&
    url.data === feed.feedUrl &&
    /^https:\/\/[^/?#@\\]+(?:[/?][^#\\]*)?$/i.test(feed.feedUrl)
  );
}

export function mayPromote(issue: IssueSummary) {
  return issue.grade === 4 && !issue.promoted && !issue.eligible;
}

export type IssueAction =
  | { kind: 'promote'; issue: IssueSummary }
  | { kind: 'feed'; feed: FeedReview }
  | { kind: 'stage'; issue: IssueSummary }
  | { kind: 'dismiss'; issue: IssueSummary; candidate: AdminIssueDetail['candidates'][number] };

/** A focus refetch cannot move an open confirmation to new evidence or a different approval. */
export function actionIsCurrent(
  action: IssueAction,
  queue: AdminIssueQueue | AdminIssueDetail,
): boolean {
  if (action.kind !== 'feed') {
    const { issue } = action;
    const current = 'issue' in queue ? queue.issue : queue.issues.find(({ id }) => id === issue.id);
    if (
      !current ||
      current.id !== issue.id ||
      current.reports !== issue.reports ||
      current.latestAt !== issue.latestAt ||
      current.evidence.length !== issue.evidence.length ||
      current.evidence.some(({ id }, i) => id !== issue.evidence[i]?.id)
    )
      return false;
    if (action.kind === 'promote') return mayPromote(current);
    if (!('issue' in queue) || current.stageReview.decisionId !== issue.stageReview.decisionId)
      return false;
    if (action.kind === 'stage') return true;
    return queue.candidates.some(
      ({ id, title }) => id === action.candidate.id && title === action.candidate.title,
    );
  }
  if (!('feeds' in queue)) return false;
  const { feed } = action;
  const current = queue.feeds.find(({ id }) => id === feed.id);
  return (
    !!current &&
    current.feedUrl === feed.feedUrl &&
    current.updatedAt === feed.updatedAt &&
    current.approvalId === feed.approvalId
  );
}

export function issueRequest(
  action: IssueAction,
  operatorId: string | undefined,
  reason: string,
  vetted: boolean,
  decision?: { stage: string; known: string },
) {
  const common = { expectedAccountId: operatorId, reason };
  if (action.kind === 'stage') {
    if (decision?.known !== 'yes' && decision?.known !== 'no') return null;
    const result = setIssueStageBodySchema.safeParse({
      ...common,
      expectedReports: action.issue.reports,
      expectedDecisionId: action.issue.stageReview.decisionId,
      stage: decision.stage,
      resultKnown: decision.known === 'yes',
    });
    return result.success
      ? { kind: 'stage' as const, id: action.issue.id, body: result.data }
      : null;
  }
  if (action.kind === 'dismiss') {
    if (!action.issue.stageReview.sameQuestionMarketIds.includes(action.candidate.id)) return null;
    const result = dismissIssueCandidateBodySchema.safeParse({
      ...common,
      expectedReports: action.issue.reports,
      marketId: action.candidate.id,
    });
    return result.success
      ? { kind: 'dismiss' as const, id: action.issue.id, body: result.data }
      : null;
  }
  if (action.kind === 'promote') {
    const result = promoteIssueBodySchema.safeParse({
      ...common,
      expectedReports: action.issue.reports,
    });
    return mayPromote(action.issue) && result.success
      ? { kind: 'promote' as const, id: action.issue.id, body: result.data }
      : null;
  }
  const { feed } = action;
  const approved = feed.approvalId === null;
  if (approved && (!vetted || !reviewableFeed(feed))) return null;
  const result = setFeedApprovalBodySchema.safeParse({
    ...common,
    approved,
    vetted,
    expectedUpdatedAt: feed.updatedAt,
    expectedApprovalId: feed.approvalId,
  });
  return result.success
    ? { kind: 'feed' as const, sourceId: String(feed.id), body: result.data }
    : null;
}

export type IssueRequest =
  | NonNullable<ReturnType<typeof issueRequest>>
  | { kind: 'retry'; id: string; body: RetryIssueDraftBody };

export function issueFailure(error: unknown) {
  if (isForAnotherAccount(error)) return copy.sessionChanged;
  if (!isApiError(error)) return copy.errUnknown;
  if (error.code === 'ONBOARDING_REQUIRED') return copy.errPostOnboarding;
  if (error.status === 401) return copy.errUnauthenticated;
  if (error.status === 403) return copy.adminOnly;
  if (error.status === 409 || error.status === 404) return copy.adminIssueConflict;
  if (error.code === 'VALIDATION_ERROR') return copy.adminIssueBadReason;
  return copy.errUnknown;
}
