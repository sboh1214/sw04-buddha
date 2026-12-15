import {
  type AdminIssueQueue,
  type FeedReview,
  type IssueSummary,
  feedUrlCarriesCredential,
  postLinkHref,
  promoteIssueBodySchema,
  setFeedApprovalBodySchema,
  sourceFeedUrlSchema,
} from '@buddha/shared';
import { copy } from '@/copy';
import { isApiError, isForAnotherAccount } from './api';

export const issueQueueKey = (operatorId: string, offset = 0) =>
  ['admin', 'issues', operatorId, offset] as const;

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
  { kind: 'promote'; issue: IssueSummary } | { kind: 'feed'; feed: FeedReview };

/** A focus refetch cannot move an open confirmation to new evidence or a different approval. */
export function actionIsCurrent(action: IssueAction, queue: AdminIssueQueue): boolean {
  if (action.kind === 'promote') {
    const { issue } = action;
    const current = queue.issues.find(({ id }) => id === issue.id);
    return (
      !!current &&
      mayPromote(current) &&
      current.reports === issue.reports &&
      current.latestAt === issue.latestAt &&
      current.evidence.length === issue.evidence.length &&
      current.evidence.every(({ id }, i) => id === issue.evidence[i]?.id)
    );
  }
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
) {
  const common = { expectedAccountId: operatorId, reason };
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

export type IssueRequest = NonNullable<ReturnType<typeof issueRequest>>;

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
