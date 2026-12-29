import * as z from 'zod';
import { adminAccountActorSchema, adminAccountIdSchema } from './admin-accounts.js';
import { collectionCategorySchema, interestKeywordSchema } from './allowed-sources.js';
import { INT4_MAX } from './constants.js';
import { expectedAccountIdSchema, expectedAccountQuerySchema } from './expected-account.js';
import { storableInstantSchema } from './market-rules.js';
import { jsonbTextProblem } from './release-settings.js';

// #435, ADR-0239. The editor uses Korea time. On the wire, send UTC instants at most as
// precise as timestampTz(), so distinct endpoints cannot round into an empty interval.
export const CALENDAR_TITLE_MAX = 120;
export const CALENDAR_MEMO_MAX = 1000;
export const CALENDAR_KEYWORDS_MAX = 30;
export const CALENDAR_LINKS_MAX = 100;
/** 대응 시작 시각 as the form suggests it: this many days before the event starts. */
export const CALENDAR_RESPOND_DAYS = 14;
const instant = storableInstantSchema.refine(
  (value) => !/\.\d{4,}Z$/.test(value) && Number.isFinite(Date.parse(value)),
  'use a UTC instant with at most millisecond precision',
);
const id = z.int().positive().max(INT4_MAX);
const storable = (value: string) => jsonbTextProblem(value) === null;
const distinct = (values: readonly (string | number)[]) => new Set(values).size === values.length;

const calendarFields = z
  .object({
    title: z
      .string()
      .transform((value) => value.normalize('NFC').trim().replace(/\s+/gu, ' '))
      .pipe(z.string().min(1).max(CALENDAR_TITLE_MAX).refine(storable)),
    categoryId: id,
    /** 대응 시작 시각: news about the event is handled as urgent from here until `endsAt`. */
    respondFrom: instant,
    startsAt: instant,
    endsAt: instant,
    memo: z.string().normalize('NFC').trim().max(CALENDAR_MEMO_MAX).refine(storable),
    keywords: z
      .array(interestKeywordSchema.refine(storable))
      .max(CALENDAR_KEYWORDS_MAX)
      .refine((words) => distinct(words.map((word) => word.toLowerCase())), 'duplicate keyword'),
    sourceIds: z.array(id).max(CALENDAR_LINKS_MAX).refine(distinct, 'duplicate source'),
    adminIds: z
      .array(adminAccountIdSchema.refine((value) => storable(value) && value.trim() === value))
      .min(1)
      .max(CALENDAR_LINKS_MAX)
      .refine(distinct, 'duplicate admin'),
    expectedAccountId: expectedAccountIdSchema,
  })
  .refine((value) => Date.parse(value.endsAt) > Date.parse(value.startsAt), {
    path: ['endsAt'],
    message: 'end must be after start',
  })
  .refine((value) => Date.parse(value.respondFrom) <= Date.parse(value.startsAt), {
    path: ['respondFrom'],
    message: 'must be at or before the start',
  });

export const saveCalendarEventBodySchema = calendarFields.meta({ id: 'SaveCalendarEventBody' });
export type SaveCalendarEventBody = z.infer<typeof saveCalendarEventBodySchema>;

// Compare with the revision the operator saw before editing or confirming cancellation.
export const updateCalendarEventBodySchema = calendarFields
  .safeExtend({ expectedUpdatedAt: instant })
  .meta({ id: 'UpdateCalendarEventBody' });
export type UpdateCalendarEventBody = z.infer<typeof updateCalendarEventBodySchema>;
export const cancelCalendarEventQuerySchema = expectedAccountQuerySchema.extend({
  expectedUpdatedAt: instant,
});
export type CancelCalendarEventQuery = z.infer<typeof cancelCalendarEventQuerySchema>;

// An assignee can lose the role after the event was written. Preserve the assignment in
// the admin list and surface that they cannot be contacted for night duty (M15-D7).
export const adminCalendarEventSchema = z
  .object({
    id: z.uuid(),
    title: z.string(),
    category: collectionCategorySchema,
    respondFrom: z.iso.datetime(),
    startsAt: z.iso.datetime(),
    endsAt: z.iso.datetime(),
    memo: z.string(),
    keywords: z.array(z.string()),
    sources: z.array(
      z.object({ id: z.int(), name: z.string(), domain: z.string(), enabled: z.boolean() }),
    ),
    admins: z.array(
      z.object({ id: z.string(), nickname: z.string().nullable(), active: z.boolean() }),
    ),
    updatedBy: adminAccountActorSchema,
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'AdminCalendarEvent' });
export type AdminCalendarEvent = z.infer<typeof adminCalendarEventSchema>;

export const cancelCalendarEventResultSchema = z
  .object({ id: z.uuid() })
  .meta({ id: 'CancelCalendarEventResult' });
export type CancelCalendarEventResult = z.infer<typeof cancelCalendarEventResultSchema>;
