import * as z from 'zod';
import { uuidSchema } from './api/uuid.js';
import { INT4_MAX } from './constants.js';
import { expectedAccountIdSchema } from './expected-account.js';
import { jsonbTextProblem } from './release-settings.js';

const category = z.int().positive().max(INT4_MAX);
const instant = z.iso.datetime();
export const seriesScheduleSchema = z.strictObject({
  calendar: z.array(
    z.strictObject({
      id: uuidSchema,
      title: z.string(),
      categoryId: category,
      start: instant,
      end: instant,
    }),
  ),
  occurrences: z.array(
    z.strictObject({
      id: uuidSchema,
      seriesId: uuidSchema,
      name: z.string(),
      open: instant,
      start: z.iso.date(),
      end: z.iso.date(),
    }),
  ),
});
export type SeriesSchedule = z.infer<typeof seriesScheduleSchema>;

// Short, plain text for a human to consider. A suggestion is never a
// complete rule, source, series, calendar entry or confirmed occurrence.
const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(
      (value) => !/[<>\p{Cc}\p{Cf}\u2028\u2029{}]/u.test(value) && jsonbTextProblem(value) === null,
    );
export const seriesIdeaSchema = z
  .strictObject({
    categoryId: category,
    name: line(100),
    question: line(200),
    targetStart: z.iso.date(),
    targetEnd: z.iso.date(),
    cadence: line(100),
  })
  .refine((value) => value.targetStart <= value.targetEnd);
export type SeriesIdea = z.infer<typeof seriesIdeaSchema>;
const inputFields = {
  kind: z.enum(['theme', 'event']),
  targetId: uuidSchema,
  title: z.string().min(1),
  updatedAt: instant,
  startsAt: instant.nullable(),
  endsAt: instant.nullable(),
  approvalId: uuidSchema.nullable(),
  lastRevokedId: uuidSchema.nullable(),
};
export const seriesPlanInputSchema = z.strictObject(inputFields).meta({ id: 'SeriesPlanInput' });
export type SeriesPlanInput = z.infer<typeof seriesPlanInputSchema>;
export const decideSeriesPlanInputBodySchema = z
  .strictObject({
    ...inputFields,
    expectedAccountId: expectedAccountIdSchema,
    decision: z.enum(['approve_public_facts', 'revoke']),
  })
  .meta({ id: 'DecideSeriesPlanInputBody' });
export type DecideSeriesPlanInputBody = z.infer<typeof decideSeriesPlanInputBodySchema>;
export const requestSeriesPlanBodySchema = z
  .strictObject({
    expectedAccountId: expectedAccountIdSchema,
    requestId: uuidSchema,
    themeId: uuidSchema,
    themeApprovalId: uuidSchema,
    categoryId: category,
  })
  .meta({ id: 'RequestSeriesPlanBody' });
export type RequestSeriesPlanBody = z.infer<typeof requestSeriesPlanBodySchema>;
export const dismissSeriesIdeaBodySchema = z
  .strictObject({ expectedAccountId: expectedAccountIdSchema })
  .meta({ id: 'DismissSeriesIdeaBody' });
export type DismissSeriesIdeaBody = z.infer<typeof dismissSeriesIdeaBodySchema>;
const idea = z.strictObject({
  id: uuidSchema,
  suggestion: seriesIdeaSchema,
  dismissed: z.boolean(),
  seriesId: uuidSchema.nullable(),
});
export const seriesPlanSchema = z
  .strictObject({
    requestId: uuidSchema.nullable(),
    id: uuidSchema,
    createdAt: instant,
    scheduledAt: instant.nullable(),
    until: instant,
    themeId: uuidSchema.nullable(),
    themeApprovalId: uuidSchema.nullable(),
    themeName: z.string().nullable(),
    categoryId: category.nullable(),
    schedule: seriesScheduleSchema.nullable(),
    status: z.enum([
      'queued',
      'disabled',
      'no_categories',
      'invalid_input',
      'budget_blocked',
      'running',
      'unavailable',
      'succeeded',
      'invalid_response',
      'provider_error',
    ]),
    ideas: z.array(idea),
  })
  .meta({ id: 'SeriesPlan' });
export type SeriesPlan = z.infer<typeof seriesPlanSchema>;
export const seriesPlansSchema = z
  .strictObject({
    accountId: expectedAccountIdSchema,
    inputs: z.array(seriesPlanInputSchema),
    weekly: seriesPlanSchema.nullable(),
    previous: z.array(seriesPlanSchema),
    manual: z.array(seriesPlanSchema),
  })
  .meta({ id: 'SeriesPlans' });
export type SeriesPlans = z.infer<typeof seriesPlansSchema>;
