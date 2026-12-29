import {
  SERIES_DRAFT_FAILURES,
  type MarketValidationCheck,
  type SeriesCalendarChange,
  type SeriesRule,
} from '@buddha/shared';
import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { allowedSources } from './allowed-sources.js';
import { user } from './auth.js';
import { calendarEvents } from './calendar-events.js';
import { categories } from './categories.js';
import { createdAt, timestampTz } from './columns.js';
import { markets } from './markets.js';
import { themes } from './themes.js';

const actor = () =>
  text()
    .notNull()
    .references(() => user.id, { onDelete: 'restrict' });

// #446. The template can be active while every individual question
// remains unpublished. The revision serializes edits to its schedule too.
export const series = pgTable(
  'series',
  {
    id: uuid().primaryKey().defaultRandom(),
    name: varchar({ length: 100 }).notNull(),
    categoryId: integer()
      .notNull()
      .references(() => categories.id, { onDelete: 'restrict' }),
    themeId: uuid()
      .notNull()
      .references(() => themes.id, { onDelete: 'restrict' }),
    sourceId: integer()
      .notNull()
      .references(() => allowedSources.id, { onDelete: 'restrict' }),
    state: varchar({ length: 10, enum: ['draft', 'active', 'paused', 'ended'] })
      .notNull()
      .default('draft'),
    revision: integer().notNull().default(1),
    ruleVersion: integer().notNull().default(1),
    createdBy: actor(),
    updatedBy: actor(),
    createdAt: createdAt(),
    updatedAt: timestampTz().notNull().defaultNow(),
  },
  (t) => [
    index('series_theme_idx').on(t.themeId, t.id),
    check(
      'series_state_check',
      sql`${t.state} in ('draft','active','paused','ended') AND ${t.revision}>0 AND ${t.ruleVersion}>0 AND length(btrim(${t.name}))>0`,
    ),
  ],
);

export const seriesRuleVersions = pgTable(
  'series_rule_versions',
  {
    seriesId: uuid()
      .notNull()
      .references(() => series.id, { onDelete: 'restrict' }),
    version: integer().notNull(),
    rule: jsonb().$type<SeriesRule>().notNull(),
    createdBy: actor(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.seriesId, t.version] }),
    check('series_rule_check', sql`${t.version}>0 AND jsonb_typeof(${t.rule})='object'`),
  ],
);

// The inclusive Korean dates identify an occurrence across schedule edits,
// regenerated drafts and changes to the template. Both version references
// must point to this series. A change request never creates a second market.
export const seriesOccurrences = pgTable(
  'series_occurrences',
  {
    id: uuid().primaryKey().defaultRandom(),
    seriesId: uuid()
      .notNull()
      .references(() => series.id, { onDelete: 'restrict' }),
    ruleVersion: integer().notNull(),
    calendarEventId: uuid()
      .notNull()
      .references(() => calendarEvents.id, { onDelete: 'restrict' }),
    calendarUpdatedAt: timestampTz().notNull(),
    calendarChange: jsonb().$type<SeriesCalendarChange>(),
    reviewedCalendarAt: timestampTz(),
    targetStart: date({ mode: 'string' }).notNull(),
    targetEnd: date({ mode: 'string' }).notNull(),
    scheduledOpenAt: timestampTz().notNull(),
    closeAt: timestampTz().notNull(),
    eventDeadline: timestampTz().notNull(),
    scheduledAnnouncementAt: timestampTz(),
    scheduledJudgementAt: timestampTz().notNull(),
    marketId: uuid().references(() => markets.id, { onDelete: 'restrict' }),
    pendingRuleVersion: integer(),
    pendingContentVersion: integer(),
    /** Why the last daily run could not draft this round. Cleared once it has a market. */
    draftFailure: varchar({ length: 24, enum: SERIES_DRAFT_FAILURES }),
    draftFailedAt: timestampTz(),
    createdBy: actor(),
    createdAt: createdAt(),
    updatedAt: timestampTz().notNull().defaultNow(),
  },
  (t) => [
    unique('series_occurrence_period_unique').on(t.seriesId, t.targetStart, t.targetEnd),
    unique('series_occurrence_market_unique').on(t.marketId),
    index('series_occurrence_open_idx').on(t.scheduledOpenAt, t.id),
    foreignKey({
      columns: [t.seriesId, t.ruleVersion],
      foreignColumns: [seriesRuleVersions.seriesId, seriesRuleVersions.version],
      name: 'series_occurrence_version_fk',
    }),
    foreignKey({
      columns: [t.seriesId, t.pendingRuleVersion],
      foreignColumns: [seriesRuleVersions.seriesId, seriesRuleVersions.version],
      name: 'series_occurrence_pending_fk',
    }),
    check(
      'series_occurrence_dates_check',
      sql`${t.targetStart}<=${t.targetEnd} AND ${t.scheduledOpenAt}<${t.closeAt} AND ${t.closeAt}<=${t.scheduledJudgementAt}`,
    ),
    check(
      'series_occurrence_failure_check',
      sql`(${t.draftFailure} IS NULL)=(${t.draftFailedAt} IS NULL)
    AND (${t.draftFailure} IS NULL OR (${t.marketId} IS NULL
      AND ${t.draftFailure} IN (${sql.raw(SERIES_DRAFT_FAILURES.map((v) => `'${v}'`).join(', '))})))`,
    ),
    check(
      'series_occurrence_pending_check',
      sql`(${t.pendingRuleVersion} IS NULL)=(${t.pendingContentVersion} IS NULL)
    AND (${t.pendingRuleVersion} IS NULL OR (${t.marketId} IS NOT NULL AND ${t.pendingRuleVersion}>${t.ruleVersion} AND ${t.pendingContentVersion}>0))`,
    ),
  ],
);

// #448. Each invocation records its own completion. An occurrence already
// linked to a market or flagged for the same calendar revision is a no-op.
export const seriesScheduleRuns = pgTable(
  'series_schedule_runs',
  {
    id: uuid().primaryKey().defaultRandom(),
    scheduledAt: timestampTz().notNull(),
    createdAt: createdAt(),
    finishedAt: timestampTz(),
    skipped: integer().notNull().default(0),
    failed: integer().notNull().default(0),
  },
  (t) => [
    index('series_schedule_slot_idx').on(t.scheduledAt, t.id),
    check('series_schedule_counts_check', sql`${t.skipped}>=0 AND ${t.failed}>=0`),
  ],
);

// A committed effect and its receipt are inseparable. Validation here
// belongs to an automated draft, never to a human validation run.
export const seriesScheduleResults = pgTable(
  'series_schedule_results',
  {
    runId: uuid()
      .notNull()
      .references(() => seriesScheduleRuns.id),
    occurrenceId: uuid()
      .notNull()
      .references(() => seriesOccurrences.id),
    calendarUpdatedAt: timestampTz().notNull(),
    marketId: uuid().references(() => markets.id),
    checks: jsonb().$type<MarketValidationCheck[]>(),
    calendarChange: jsonb().$type<SeriesCalendarChange>(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.occurrenceId] }),
    unique('series_schedule_market_unique').on(t.marketId),
    index('series_schedule_occurrence_idx').on(t.occurrenceId),
    check(
      'series_schedule_result_check',
      sql`(${t.marketId} IS NULL)=(${t.checks} IS NULL) AND
          (${t.marketId} IS NULL)=(${t.calendarChange} IS NOT NULL)`,
    ),
  ],
);
