import * as z from 'zod';
import { uuidSchema } from './api/uuid.js';
import { INT4_MAX } from './constants.js';
import { expectedAccountIdSchema } from './expected-account.js';

// Findings contain no free text. The UI supplies the approved wording.
export const SEMANTIC_WARNINGS = [
  'claudeTitleMismatch',
  'claudeAllegationAsFact',
  'claudeResultKnown',
] as const;
export const semanticWarningSchema = z.enum(SEMANTIC_WARNINGS);
export type SemanticWarning = z.infer<typeof semanticWarningSchema>;

export const requestSemanticReviewBodySchema = z
  .strictObject({
    expectedAccountId: expectedAccountIdSchema,
    version: z.int().positive().max(INT4_MAX),
    requestId: uuidSchema.nullable(),
    retryRunId: uuidSchema.optional(),
    vetted: z.literal(true),
  })
  .meta({ id: 'RequestSemanticReviewBody' });
export type RequestSemanticReviewBody = z.infer<typeof requestSemanticReviewBodySchema>;

export const semanticReviewSchema = z
  .object({
    runId: z.uuid(),
    status: z.enum(['pending', 'unavailable', 'reviewed']),
    warnings: z.array(semanticWarningSchema),
    requeueable: z.literal(true).optional(),
    origins: z.array(z.object({ check: semanticWarningSchema, runId: z.uuid() })).optional(),
  })
  .meta({ id: 'SemanticReview' });
export type SemanticReview = z.infer<typeof semanticReviewSchema>;

// The worker projects the saved version onto this closed list. In particular
// scheduledOpenAt may change independently of a content revision.
export interface SemanticInput {
  title: string;
  yesCondition: string;
  noCondition: string;
  closeAt: string;
  eventDeadline: string | null;
  scheduledAnnouncementAt: string | null;
  scheduledJudgementAt: string | null;
  judgementTimeZone: string | null;
}

export function semanticFindings(review: SemanticReview | null | undefined) {
  const findings: Partial<Record<SemanticWarning, string[]>> = {};
  if (review?.status === 'reviewed') {
    for (const warning of review.warnings) {
      findings[warning] = [
        review.origins?.find(({ check }) => check === warning)?.runId ?? review.runId,
      ];
    }
  }
  return findings;
}
