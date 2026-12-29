import * as z from 'zod';
import { adminAccountIdSchema } from './admin-accounts.js';
import { approvalReasonSchema } from './approvals.js';
import { INT4_MAX } from './constants.js';
import { expectedAccountIdSchema } from './expected-account.js';
import { jsonbTextProblem } from './release-settings.js';

export const DRAFT_REVIEW_PAGE_SIZE = 30;
export const DRAFT_REVIEW_TIMING = {
  targetMinutes: 15,
  reminderMinutes: 10,
  openingHour: 8,
  closingHour: 23,
} as const;

export const draftReviewSchema = z
  .object({
    marketId: z.uuid(),
    title: z.string(),
    /** What the draft was made from: an issue, or a round of a series (its name as the title). */
    origin: z.object({
      kind: z.enum(['issue', 'series']),
      id: z.uuid(),
      title: z.string(),
    }),
    status: z.enum(['draft', 'review']),
    urgent: z.boolean(),
    enteredAt: z.iso.datetime(),
    startedAt: z.iso.datetime().nullable(),
    targetAt: z.iso.datetime().nullable(),
    overdue: z.boolean(),
    reviewer: z
      .object({ id: z.string(), nickname: z.string().nullable(), isAdmin: z.boolean() })
      .nullable(),
    revision: z.int().nonnegative(),
    asOf: z.iso.datetime(),
  })
  .meta({ id: 'DraftReview' });
export type DraftReview = z.infer<typeof draftReviewSchema>;

export const draftReviewsQuerySchema = z.object({
  queue: z.enum(['urgent', 'general']),
  offset: z.coerce.number().int().min(0).max(INT4_MAX).default(0),
});
export type DraftReviewsQuery = z.infer<typeof draftReviewsQuerySchema>;
export const draftReviewsSchema = z
  .object({
    reviews: z.array(draftReviewSchema),
    hasMore: z.boolean(),
  })
  .meta({ id: 'DraftReviews' });
export type DraftReviews = z.infer<typeof draftReviewsSchema>;

const expected = {
  expectedAccountId: expectedAccountIdSchema,
  expectedRevision: z.int().nonnegative().max(INT4_MAX),
};
const safeText = (value: string) => jsonbTextProblem(value) === null;
const reason = approvalReasonSchema.refine(safeText);
export const changeDraftReviewerBodySchema = z
  .discriminatedUnion('action', [
    z.strictObject({ ...expected, action: z.literal('start') }),
    z.strictObject({ ...expected, action: z.literal('release'), reason }),
    z.strictObject({
      ...expected,
      action: z.literal('transfer'),
      reviewerId: adminAccountIdSchema.refine(safeText),
      reason,
    }),
  ])
  .meta({ id: 'ChangeDraftReviewerBody' });
export type ChangeDraftReviewerBody = z.infer<typeof changeDraftReviewerBodySchema>;
