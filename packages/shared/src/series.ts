import * as z from 'zod';
import { hasAccessParameters } from './allowed-sources.js';
import { uuidSchema } from './api/uuid.js';
import { approvalReasonSchema } from './approvals.js';
import {
  INT4_MAX,
  MARKET_FALLBACK_SOURCES_MAX,
  MARKET_TEXT_MAX,
  MARKET_TITLE_MAX,
} from './constants.js';
import { marketStatusSchema } from './enums.js';
import { expectedAccountIdSchema } from './expected-account.js';
import { createMarketBodySchema } from './market.js';
import { marketTitleSchema, ruleItemFields } from './market-fields.js';
import { contentVersionSchema } from './market-review.js';
import {
  backgroundLinksSchema,
  isBackgroundLink,
  marketLongDelayDaysSchema,
  marketSourceSchema,
  storableInstantSchema,
} from './market-rules.js';
import {
  DEFAULT_JUDGEMENT_TIME_ZONE,
  TIME_RULES,
  TIME_RULE_FIELDS,
  timeRuleIssues,
  timeRuleViolations,
} from './market-times.js';
import { knownResultDates } from './market-validation.js';
import { jsonbTextProblem } from './release-settings.js';
import { MARKET_TAGS_MIN, marketTagsSchema } from './tags.js';
import { THEME_DATE_MAX, THEME_DATE_MIN, THEME_NAME_MAX } from './themes.js';

// #446, M15-D5. The target period identifies the occurrence. Rule versions
// and the content version of its separately reviewed draft are independent.
export const SERIES_STATES = ['draft', 'active', 'paused', 'ended'] as const;
export const seriesStateSchema = z.enum(SERIES_STATES);
export type SeriesState = z.infer<typeof seriesStateSchema>;

/** Why the daily run could not draft a round (`series_occurrences.draft_failure`). */
export const SERIES_DRAFT_FAILURES = [
  /** The calendar event changed or was cancelled after the round's schedule was confirmed. */
  'calendar_changed',
  /** The registered source is filed under another category, or no longer holds the address. */
  'source_changed',
  /** Automatic generation may not use the category. */
  'category_not_allowed',
  /** The question reads as one about sports (M15-D1). */
  'sports',
  /** The template and the schedule give no valid question. */
  'rule_invalid',
  'close_passed',
  /** The close is too near the announcement for `market.lead_close_gap`. */
  'lead_close',
  /** The draft-only account does not exist. */
  'no_automation_account',
  /** The run itself failed. It tries again the next morning. */
  'error',
] as const;
export const seriesDraftFailureSchema = z
  .enum(SERIES_DRAFT_FAILURES)
  .meta({ id: 'SeriesDraftFailure' });
export type SeriesDraftFailure = z.infer<typeof seriesDraftFailureSchema>;

const positiveInt = z.int().positive().max(INT4_MAX);
const expected = {
  expectedAccountId: expectedAccountIdSchema,
  expectedRevision: positiveInt,
};
const plainText = (value: string) =>
  jsonbTextProblem(value) === null && !/<(?:[!?]|\/?[a-z][^>]*>)/iu.test(value);
const singleLine = (value: string) => plainText(value) && !/[\r\n\u2028\u2029]/u.test(value);
const noBraces = (value: string) => !/[{}]/u.test(value);

function sourceAddress(value: string) {
  if (!isBackgroundLink(value) || !plainText(value) || !noBraces(value)) return false;
  try {
    const decoded = decodeURIComponent(value);
    return noBraces(decoded) && !/[\p{Cc}\p{Cf}]/u.test(decoded) && !hasAccessParameters(decoded);
  } catch {
    return false;
  }
}

// Dates are fixed-width Korean calendar dates. Check the expanded length
// even when saving the first version, before there is an occurrence to render.
function expand(text: string, start: string, end: string) {
  return text.replaceAll('{start}', start).replaceAll('{end}', end);
}

function validTemplate(max: number) {
  return (value: string) => {
    const expanded = expand(value, THEME_DATE_MIN, THEME_DATE_MAX);
    return noBraces(expanded) && expanded.length <= max && plainText(expanded);
  };
}

const blankable = ruleItemFields.yesCondition.unwrap().refine(validTemplate(MARKET_TEXT_MAX));
const ruleText = blankable.refine((value) => value !== '', 'required');
const source = z.strictObject({
  name: marketSourceSchema.shape.name.min(1).refine(singleLine).refine(noBraces),
  url: marketSourceSchema.shape.url.refine(sourceAddress, 'use a public source URL'),
});

/**
 * Every rule item a question needs (N07 §4.1), so a round's draft lacks only what belongs to one
 * market: its 담당 관리자 and its 유동성. The texts may hold {start} and {end}.
 */
export const seriesRuleSchema = z
  .strictObject({
    title: marketTitleSchema
      .refine(singleLine)
      .refine(
        (value) => value.includes('{start}') || value.includes('{end}'),
        'include {start} or {end}',
      )
      .refine(validTemplate(MARKET_TITLE_MAX)),
    description: ruleText,
    backgroundLinks: backgroundLinksSchema
      .min(1)
      .refine((links) => links.every(sourceAddress), 'use public links'),
    yesExplanation: ruleText,
    noExplanation: ruleText,
    yesCondition: ruleText,
    noCondition: ruleText,
    primarySource: source,
    fallbackSources: z.array(source).max(MARKET_FALLBACK_SOURCES_MAX),
    /** Blank exactly while there is no fallback source. */
    fallbackCondition: blankable,
    judgementAsOf: ruleText,
    longDelayDays: marketLongDelayDaysSchema,
    delayHandling: ruleText,
    tags: marketTagsSchema.min(MARKET_TAGS_MIN),
  })
  .refine((rule) => rule.fallbackSources.length > 0 === (rule.fallbackCondition !== ''), {
    path: ['fallbackCondition'],
    message: 'state when a fallback source is used, and only then',
  })
  .meta({ id: 'SeriesRule' });
export type SeriesRule = z.infer<typeof seriesRuleSchema>;

// Like theme periods, both endpoints are inclusive Korean dates between
// 2000-01-01 and 2100-12-31. The event and market times use UTC instants.
const targetDate = z.iso.date().refine((date) => date >= THEME_DATE_MIN && date <= THEME_DATE_MAX);
const instant = storableInstantSchema.refine(
  (value) => !/\.\d{4,}Z$/.test(value) && Number.isFinite(Date.parse(value)),
  'use a UTC instant with at most millisecond precision',
);
const timing = z.object({
  targetStart: targetDate,
  targetEnd: targetDate,
  scheduledOpenAt: instant,
  closeAt: instant,
  eventDeadline: instant,
  scheduledAnnouncementAt: instant.nullable(),
  scheduledJudgementAt: instant,
});
type SeriesTiming = z.infer<typeof timing>;

function checkTiming(value: SeriesTiming, ctx: z.RefinementCtx) {
  if (value.targetStart > value.targetEnd)
    ctx.addIssue({
      code: 'custom',
      path: ['targetEnd'],
      message: 'must be on or after targetStart',
    });
  // Match the market's whole-minute rules, including a zero minimum lead
  // until the opening review can check the configured gap. Within a minute
  // the stored instants must still be in chronological order.
  const times = { ...value, judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE };
  const violations = timeRuleViolations(times, 0);
  for (const rule of TIME_RULES) {
    const fields = TIME_RULE_FIELDS[rule];
    const [from, to] = fields;
    const later = value[to];
    if (
      later !== null &&
      Date.parse(value[from]) > Date.parse(later) &&
      !violations.some((violation) => violation.rule === rule)
    )
      violations.push({ rule, fields });
  }
  for (const issue of timeRuleIssues(violations, Object.keys(value))) {
    ctx.addIssue({ code: 'custom', ...issue });
  }
  for (const field of knownResultDates(value, Date.parse(value.scheduledOpenAt))) {
    ctx.addIssue({ code: 'custom', path: [field], message: 'must be after scheduledOpenAt' });
  }
}

const schedule = timing.superRefine(checkTiming);
const text = ruleItemFields.yesCondition.unwrap();
const draft = createMarketBodySchema.omit({ expectedAccountId: true }).extend({
  description: text.min(1),
  backgroundLinks: backgroundLinksSchema,
  yesExplanation: text.min(1),
  noExplanation: text.min(1),
  yesCondition: text.min(1),
  noCondition: text.min(1),
  primarySource: marketSourceSchema,
  fallbackSources: z.array(marketSourceSchema).max(MARKET_FALLBACK_SOURCES_MAX),
  fallbackCondition: text,
  judgementAsOf: text.min(1),
  longDelayDays: marketLongDelayDaysSchema,
  delayHandling: text.min(1),
  tags: marketTagsSchema,
  scheduledOpenAt: instant,
  eventDeadline: instant,
  scheduledAnnouncementAt: instant.nullable(),
  scheduledJudgementAt: instant,
  judgementTimeZone: z.literal(DEFAULT_JUDGEMENT_TIME_ZONE),
});

/** Fill the two dates into the texts. No evaluation, fetching, or approval. */
export function renderSeriesDraft(rule: SeriesRule, categoryId: number, occurrence: SeriesTiming) {
  const template = seriesRuleSchema.parse(rule);
  const { targetStart, targetEnd, ...times } = schedule.parse(occurrence);
  const render = (text: string) => expand(text, targetStart, targetEnd);
  return draft.parse({
    ...times,
    categoryId,
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
    title: render(template.title),
    description: render(template.description),
    backgroundLinks: template.backgroundLinks,
    yesExplanation: render(template.yesExplanation),
    noExplanation: render(template.noExplanation),
    yesCondition: render(template.yesCondition),
    noCondition: render(template.noCondition),
    primarySource: template.primarySource,
    fallbackSources: template.fallbackSources,
    fallbackCondition: render(template.fallbackCondition),
    judgementAsOf: render(template.judgementAsOf),
    longDelayDays: template.longDelayDays,
    delayHandling: render(template.delayHandling),
    tags: template.tags,
  });
}
export type SeriesDraft = ReturnType<typeof renderSeriesDraft>;

const seriesFields = {
  name: z.string().trim().min(1).max(THEME_NAME_MAX).refine(singleLine),
  categoryId: positiveInt,
  themeId: uuidSchema,
  sourceId: positiveInt,
};

export const createSeriesBodySchema = z
  .strictObject({
    ...seriesFields,
    ideaId: uuidSchema.optional(),
    rule: seriesRuleSchema,
    expectedAccountId: expectedAccountIdSchema,
  })
  .meta({ id: 'CreateSeriesBody' });
export type CreateSeriesBody = z.infer<typeof createSeriesBodySchema>;

export const addSeriesOccurrenceBodySchema = z
  .strictObject({
    ...expected,
    calendarEventId: uuidSchema,
    expectedCalendarUpdatedAt: instant,
    expectedReplacedEventUpdatedAt: instant.optional(),
    ...timing.shape,
  })
  .superRefine(checkTiming)
  .meta({ id: 'AddSeriesOccurrenceBody' });
export type AddSeriesOccurrenceBody = z.infer<typeof addSeriesOccurrenceBodySchema>;

export const changeSeriesStateBodySchema = z
  .discriminatedUnion('action', [
    z.strictObject({
      ...expected,
      action: z.literal('activate'),
      repeatable: z.literal(true),
      sourceConfirmed: z.literal(true),
      scheduleConfirmed: z.literal(true),
    }),
    z.strictObject({ ...expected, action: z.literal('pause') }),
    z.strictObject({ ...expected, action: z.literal('end') }),
  ])
  .meta({ id: 'ChangeSeriesStateBody' });
export type ChangeSeriesStateBody = z.infer<typeof changeSeriesStateBodySchema>;

export const updateSeriesRuleBodySchema = z
  .strictObject({ ...expected, rule: seriesRuleSchema })
  .meta({ id: 'UpdateSeriesRuleBody' });
export type UpdateSeriesRuleBody = z.infer<typeof updateSeriesRuleBodySchema>;

export const createSeriesDraftBodySchema = z
  .strictObject(expected)
  .meta({ id: 'CreateSeriesDraftBody' });
export type CreateSeriesDraftBody = z.infer<typeof createSeriesDraftBodySchema>;

export const reviewSeriesChangeBodySchema = z
  .strictObject({
    ...expected,
    expectedContentVersion: contentVersionSchema,
    action: z.enum(['apply', 'reject']),
    reason: approvalReasonSchema.refine(plainText),
  })
  .meta({ id: 'ReviewSeriesChangeBody' });
export type ReviewSeriesChangeBody = z.infer<typeof reviewSeriesChangeBodySchema>;

export const seriesCalendarChangeSchema = z
  .object({
    eventId: z.uuid(),
    eventUpdatedAt: z.iso.datetime(),
    title: z.string(),
    startsAt: z.iso.datetime(),
    endsAt: z.iso.datetime(),
    cancelled: z.boolean(),
    compatible: z.boolean(),
  })
  .meta({ id: 'SeriesCalendarChange' });
export type SeriesCalendarChange = z.infer<typeof seriesCalendarChangeSchema>;

export const reviewSeriesCalendarBodySchema = z
  .strictObject({
    ...expected,
    expectedCalendarUpdatedAt: instant,
    reason: approvalReasonSchema.refine(plainText),
  })
  .meta({ id: 'ReviewSeriesCalendarBody' });
export type ReviewSeriesCalendarBody = z.infer<typeof reviewSeriesCalendarBodySchema>;

export const seriesSummarySchema = z
  .object({
    ...seriesFields,
    id: z.uuid(),
    state: seriesStateSchema,
    revision: positiveInt,
    ruleVersion: positiveInt,
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'SeriesSummary' });
export type SeriesSummary = z.infer<typeof seriesSummarySchema>;

export const seriesListSchema = z
  .object({ series: z.array(seriesSummarySchema) })
  .meta({ id: 'SeriesList' });
export type SeriesList = z.infer<typeof seriesListSchema>;

export const seriesOccurrenceSchema = z
  .object({
    ...timing.shape,
    id: z.uuid(),
    seriesId: z.uuid(),
    ruleVersion: positiveInt,
    calendarEventId: z.uuid(),
    calendarUpdatedAt: z.iso.datetime(),
    calendarChange: seriesCalendarChangeSchema.nullable(),
    /** Why the last daily run could not draft this round, and when. Null once it has a draft. */
    draftFailure: seriesDraftFailureSchema.nullable(),
    draftFailedAt: z.iso.datetime().nullable(),
    autoCreated: z.boolean(),
    marketId: z.uuid().nullable(),
    marketStatus: marketStatusSchema.nullable(),
    pendingRuleVersion: positiveInt.nullable(),
    pendingContentVersion: contentVersionSchema.nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'SeriesOccurrence' });
export type SeriesOccurrence = z.infer<typeof seriesOccurrenceSchema>;

export const seriesRuleVersionSchema = z
  .object({ version: positiveInt, rule: seriesRuleSchema, createdAt: z.iso.datetime() })
  .meta({ id: 'SeriesRuleVersion' });
export type SeriesRuleVersion = z.infer<typeof seriesRuleVersionSchema>;

export const seriesDetailSchema = z
  .object({
    series: seriesSummarySchema,
    versions: z.array(seriesRuleVersionSchema),
    occurrences: z.array(seriesOccurrenceSchema),
  })
  .meta({ id: 'SeriesDetail' });
export type SeriesDetail = z.infer<typeof seriesDetailSchema>;
