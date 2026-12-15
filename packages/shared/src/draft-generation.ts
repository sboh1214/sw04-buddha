import * as z from 'zod';
import { uuidSchema } from './api/uuid.js';
import { approvalReasonSchema } from './approvals.js';
import { INT4_MAX } from './constants.js';
import { expectedAccountIdSchema } from './expected-account.js';
import { marketValidationCheckSchema } from './market-validation.js';
import { jsonbTextProblem } from './release-settings.js';

// Only the references and metadata of evidence actually supplied to this
// generation appear in the admin detail. Never return a prompt or a raw article.
export const generatedDraftSchema = z
  .object({
    issueId: z.uuid(),
    runId: z.uuid(),
    lifecycleRevision: z.int().nonnegative().max(INT4_MAX),
    state: z.enum([
      'draft',
      'rejected',
      'discarded',
      'requested',
      'replaced',
      'submitted',
      'approved',
    ]),
    tagsPending: z.boolean(),
    proposedTags: z.array(z.string()),
    themeSuggestion: z.string().nullable(),
    evidence: z.array(
      z.object({
        id: z.uuid(),
        title: z.string(),
        url: z.string(),
        sourceName: z.string(),
        publishedAt: z.iso.datetime(),
        collectedAt: z.iso.datetime(),
      }),
    ),
    draftChecks: z.array(marketValidationCheckSchema),
  })
  .meta({ id: 'GeneratedDraft' });
export type GeneratedDraft = z.infer<typeof generatedDraftSchema>;

// A re-request authorizes a single new attempt from a future matching
// observation. It never accepts article content, a prompt or a target URL.
export const draftGenerationBodySchema = z
  .strictObject({
    expectedAccountId: expectedAccountIdSchema,
    runId: uuidSchema,
    lifecycleRevision: z.int().nonnegative().max(INT4_MAX),
    version: z.int().positive().max(INT4_MAX),
    action: z.enum(['discard', 'request']),
    reason: approvalReasonSchema.refine((value) => jsonbTextProblem(value) === null),
  })
  .meta({ id: 'DraftGenerationBody' });
export type DraftGenerationBody = z.infer<typeof draftGenerationBodySchema>;
