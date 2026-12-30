import * as z from 'zod';
import { hasAccessParameters, sourceFeedUrlSchema } from './allowed-sources.js';
import { uuidSchema } from './api/uuid.js';
import { approvalReasonSchema } from './approvals.js';
import { INT4_MAX } from './constants.js';
import { expectedAccountIdSchema } from './expected-account.js';
import { storableInstantSchema } from './market-rules.js';
import { jsonbTextProblem } from './release-settings.js';

const confirmedStage = z.enum(['reported', 'considering', 'announced', 'effective']);
export const issueStageReviewSchema = z
  .object({
    stage: confirmedStage.or(z.literal('unclear')),
    resultKnown: z.boolean(),
    confirmed: z.boolean(),
    decisionId: z.uuid().nullable(),
    sameQuestionMarketIds: z.array(z.uuid()),
  })
  .meta({ id: 'IssueStageReview' });
export type IssueStageReview = z.infer<typeof issueStageReviewSchema>;

// The review queue shows the source evidence without the article body or model input.
export const issueSummarySchema = z
  .object({
    id: z.uuid(),
    title: z.string(),
    grade: z.literal([1, 2, 3, 4]),
    independent: z.int().nonnegative(),
    reports: z.int().nonnegative(),
    stageReview: issueStageReviewSchema,
    eligible: z.boolean(),
    promoted: z.boolean(),
    urgent: z.boolean(),
    marketId: z.uuid().nullable(),
    generatedMarketId: z.uuid().optional(),
    calendarEventId: z.uuid().nullable(),
    latestAt: z.iso.datetime(),
    evidence: z.array(
      z.object({
        id: z.uuid(),
        title: z.string(),
        url: z.string(),
        sourceName: z.string(),
        publishedAt: z.iso.datetime(),
        collectedAt: z.iso.datetime(),
        classification: z.string(),
      }),
    ),
  })
  .meta({ id: 'IssueSummary' });
export type IssueSummary = z.infer<typeof issueSummarySchema>;

export const ISSUE_PAGE_SIZE = 30;
export const ISSUE_EVIDENCE_LIMIT = 20;

/** Newest reports first. Keep the original article on screen and in promotion audits. */
export function issuePageEvidence<T extends { id: string }>(
  evidence: readonly T[],
  leadItemId: string,
): T[] {
  const page = evidence.slice(0, ISSUE_EVIDENCE_LIMIT);
  if (!page.some((item) => item.id === leadItemId)) {
    const lead = evidence.find((item) => item.id === leadItemId);
    if (lead) page.push(lead);
  }
  return page;
}

export const feedReviewSchema = z
  .object({
    id: z.int().positive(),
    name: z.string(),
    feedUrl: z.string(),
    updatedAt: z.iso.datetime(),
    approvalId: z.uuid().nullable(),
  })
  .meta({ id: 'FeedReview' });
export type FeedReview = z.infer<typeof feedReviewSchema>;

export const adminIssueQueueQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).max(INT4_MAX).default(0),
});
export type AdminIssueQueueQuery = z.infer<typeof adminIssueQueueQuerySchema>;

export const adminIssueQueueSchema = z
  .object({
    issues: z.array(issueSummarySchema),
    feeds: z.array(feedReviewSchema),
    hasMore: z.boolean(),
  })
  .meta({ id: 'AdminIssueQueue' });
export type AdminIssueQueue = z.infer<typeof adminIssueQueueSchema>;

// Reasons enter both a decision row and the audit trail. Reject pasted URLs,
// credentials and common contact details before either is stored.
const reason = approvalReasonSchema
  .refine((value) => jsonbTextProblem(value) === null)
  .refine(
    (value) =>
      !/https?:\/\/|@|(?:key|token|secret|password)\s*[:=]|bearer\s+\S|01[016789][ -]?\d{3,4}[ -]?\d{4}/iu.test(
        value,
      ),
    'omit links, credentials and contact details',
  );

export const promoteIssueBodySchema = z
  .strictObject({
    expectedAccountId: expectedAccountIdSchema,
    expectedReports: z
      .int()
      .positive()
      .describe('Total reports reviewed, including articles beyond the displayed evidence'),
    reason,
  })
  .meta({ id: 'PromoteIssueBody' });
export type PromoteIssueBody = z.infer<typeof promoteIssueBodySchema>;

export const setFeedApprovalBodySchema = z
  .strictObject({
    expectedAccountId: expectedAccountIdSchema,
    expectedUpdatedAt: storableInstantSchema.refine(
      (value) => !/\.\d{4,}Z$/.test(value) && Number.isFinite(Date.parse(value)),
      'use a UTC instant with at most millisecond precision',
    ),
    expectedApprovalId: uuidSchema.nullable(),
    approved: z.boolean(),
    vetted: z
      .boolean()
      .describe(
        'Explicit privacy review confirmation. Required true for approval and false for revocation.',
      ),
    reason,
  })
  .refine(({ approved, vetted }) => vetted === approved, {
    path: ['vetted'],
    message: 'confirm the privacy review only when granting approval',
  })
  .meta({ id: 'SetFeedApprovalBody' });
export type SetFeedApprovalBody = z.infer<typeof setFeedApprovalBodySchema>;

export const setIssueStageBodySchema = z
  .strictObject({
    expectedAccountId: expectedAccountIdSchema,
    expectedReports: z.int().positive().max(INT4_MAX),
    expectedDecisionId: uuidSchema.nullable(),
    stage: confirmedStage,
    resultKnown: z.boolean(),
    reason,
  })
  .meta({ id: 'SetIssueStageBody' });
export type SetIssueStageBody = z.infer<typeof setIssueStageBodySchema>;

export const dismissIssueCandidateBodySchema = z
  .strictObject({
    expectedAccountId: expectedAccountIdSchema,
    marketId: uuidSchema,
    expectedReports: z.int().positive().max(INT4_MAX),
    reason,
  })
  .meta({ id: 'DismissIssueCandidateBody' });
export type DismissIssueCandidateBody = z.infer<typeof dismissIssueCandidateBodySchema>;

/** 초안 다시 만들기: one more attempt after the failed one the admin saw. */
export const retryIssueDraftBodySchema = z
  .strictObject({ expectedAccountId: expectedAccountIdSchema, runId: uuidSchema })
  .meta({ id: 'RetryIssueDraftBody' });
export type RetryIssueDraftBody = z.infer<typeof retryIssueDraftBodySchema>;

// Request input is never included in a response, a job payload or a model prompt.
// The collector checks addresses (including DNS and redirects) at fetch time.
export const createUrgentIssueBodySchema = z
  .strictObject({
    expectedAccountId: expectedAccountIdSchema,
    kind: z.enum(['link', 'keyword']),
    input: z.string().trim().min(1).max(500),
  })
  .refine(
    ({ input, kind }) => {
      if (jsonbTextProblem(input) || /[\p{Cc}\p{Cf}]/u.test(input)) return false;
      if (kind === 'link') {
        const parsed = sourceFeedUrlSchema.safeParse(input);
        if (!parsed.success || parsed.data !== input || /[#\\]/u.test(input)) return false;
        try {
          const decoded = decodeURIComponent(input);
          return !/\{key\}|[\p{Cc}\p{Cf}]/iu.test(decoded) && !hasAccessParameters(decoded);
        } catch {
          return false;
        }
      }
      const keyword = input.normalize('NFKC');
      return (
        keyword.length >= 2 &&
        keyword.length <= 100 &&
        /[\p{L}\p{N}]/u.test(keyword) &&
        !/[:=@/\\]|01[016789][ -]?\d{3,4}[ -]?\d{4}|(?:bearer|sk-ant-)\s*\S/iu.test(keyword)
      );
    },
    {
      path: ['input'],
      message: 'use a public article link or a short keyword without personal data or credentials',
    },
  )
  .meta({ id: 'CreateUrgentIssueBody' });
export type CreateUrgentIssueBody = z.infer<typeof createUrgentIssueBodySchema>;

export const URGENT_ISSUE_REASONS = [
  'no_match',
  'collection_failed',
  'archive_pending',
  'unavailable',
  'draft_failed',
  'budget_blocked',
  'not_approved',
  'expired',
  'outside_hours',
  'review_required',
  'same_question',
  'result_known',
  'insufficient',
  'queue_failed',
  'not_authorized',
  'no_draft',
] as const;
const urgentIssueReasonSchema = z.enum(URGENT_ISSUE_REASONS);
export type UrgentIssueReason = z.infer<typeof urgentIssueReasonSchema>;

export const urgentIssueRequestSchema = z
  .object({
    id: z.uuid(),
    kind: z.enum(['link', 'keyword']),
    createdAt: z.iso.datetime(),
    status: z.enum(['queued', 'running', 'finished', 'failed']),
    reason: urgentIssueReasonSchema.nullable(),
    results: z.array(
      z.object({
        issueId: z.uuid(),
        title: z.string(),
        generatedMarketId: z.uuid().nullable(),
        reason: urgentIssueReasonSchema.nullable(),
      }),
    ),
  })
  .meta({ id: 'UrgentIssueRequest' });
export type UrgentIssueRequest = z.infer<typeof urgentIssueRequestSchema>;

export const urgentIssueListSchema = z
  .object({
    requests: z.array(urgentIssueRequestSchema),
  })
  .meta({ id: 'UrgentIssueList' });
export type UrgentIssueList = z.infer<typeof urgentIssueListSchema>;

export const adminIssueDetailSchema = z
  .object({
    issue: issueSummarySchema,
    candidates: z.array(z.object({ id: z.uuid(), title: z.string() })),
    requests: z.array(urgentIssueRequestSchema),
    /** The last draft attempt while it is a failed one and the issue has no draft. */
    failedDraft: z
      .object({
        runId: z.uuid(),
        failedAt: z.iso.datetime(),
        reason: z.enum(['provider_error', 'invalid_response']),
        /** When an admin allowed one more attempt. */
        retryRequestedAt: z.iso.datetime().nullable(),
      })
      .nullable(),
  })
  .meta({ id: 'AdminIssueDetail' });
export type AdminIssueDetail = z.infer<typeof adminIssueDetailSchema>;
