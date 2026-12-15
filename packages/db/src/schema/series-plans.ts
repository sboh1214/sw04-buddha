import type { SeriesIdea, SeriesSchedule } from '@buddha/shared';
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { user } from './auth.js';
import { categories } from './categories.js';
import { createdAt, timestampTz } from './columns.js';
import { series } from './series.js';
import { themes } from './themes.js';

// Historical grants are immutable except for their revocation time. A new
// approval gets a new id even if the text was edited back to its old value.
export const seriesPlanApprovals = pgTable(
  'series_plan_approvals',
  {
    id: uuid().primaryKey().defaultRandom(),
    kind: varchar({ length: 5, enum: ['theme', 'event'] }).notNull(),
    targetId: uuid().notNull(),
    title: text().notNull(),
    updatedAt: timestampTz().notNull(),
    startsAt: timestampTz(),
    endsAt: timestampTz(),
    approvedBy: text()
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    createdAt: createdAt(),
    revokedAt: timestampTz(),
  },
  (t) => [
    uniqueIndex('series_plan_active_input_idx')
      .on(t.kind, t.targetId)
      .where(sql`${t.revokedAt} IS NULL`),
    check(
      'series_plan_approval_kind_check',
      sql`length(btrim(${t.title}))>0 AND (
    (${t.kind}='theme' AND ${t.startsAt} IS NULL AND ${t.endsAt} IS NULL)
    OR (${t.kind}='event' AND ${t.startsAt} IS NOT NULL AND ${t.endsAt} IS NOT NULL AND ${t.endsAt}>${t.startsAt})
  )`,
    ),
  ],
);

// A plan precedes even a disabled Claude run. Only the local UI reads the
// calendar snapshot. Manual requests are deduplicated per admin and key.
export const seriesPlans = pgTable(
  'series_plans',
  {
    id: uuid().primaryKey().defaultRandom(),
    scheduledAt: timestampTz().unique(),
    until: timestampTz().notNull(),
    schedule: jsonb().$type<SeriesSchedule>(),
    requestedBy: text().references(() => user.id, { onDelete: 'restrict' }),
    requestId: uuid(),
    themeId: uuid().references(() => themes.id, { onDelete: 'restrict' }),
    themeApprovalId: uuid().references(() => seriesPlanApprovals.id, { onDelete: 'restrict' }),
    themeName: varchar({ length: 100 }),
    categoryId: integer().references(() => categories.id, { onDelete: 'restrict' }),
    createdAt: createdAt(),
  },
  (t) => [
    index('series_plan_created_idx').on(t.createdAt, t.id),
    unique('series_plan_request_unique').on(t.requestedBy, t.requestId),
    check(
      'series_plan_kind_check',
      sql`(
    ${t.scheduledAt} IS NOT NULL AND ${t.themeApprovalId} IS NULL AND ${t.until}=${t.scheduledAt} + interval '336 hours'
    AND ${t.schedule} IS NOT NULL AND ${t.requestedBy} IS NULL AND ${t.requestId} IS NULL
    AND ${t.themeId} IS NULL AND ${t.themeName} IS NULL AND ${t.categoryId} IS NULL
  ) OR (
    ${t.scheduledAt} IS NULL AND ${t.themeApprovalId} IS NOT NULL AND ${t.schedule} IS NULL AND ${t.requestedBy} IS NOT NULL
    AND ${t.requestId} IS NOT NULL AND ${t.themeId} IS NOT NULL AND ${t.themeName} IS NOT NULL
    AND ${t.categoryId} IS NOT NULL AND ${t.until}>${t.createdAt}
  )`,
    ),
  ],
);

// One immutable receipt per grant actually included at admission. The
// provider never sees these ids or a snapshot of the complete plan.
export const seriesPlanInputs = pgTable(
  'series_plan_inputs',
  {
    planId: uuid()
      .notNull()
      .references(() => seriesPlans.id, { onDelete: 'restrict' }),
    approvalId: uuid()
      .notNull()
      .references(() => seriesPlanApprovals.id, { onDelete: 'restrict' }),
  },
  (t) => [primaryKey({ columns: [t.planId, t.approvalId] })],
);

export const seriesIdeas = pgTable(
  'series_ideas',
  {
    id: uuid().primaryKey().defaultRandom(),
    planId: uuid()
      .notNull()
      .references(() => seriesPlans.id, { onDelete: 'restrict' }),
    suggestion: jsonb().$type<SeriesIdea>().notNull(),
    dismissedAt: timestampTz(),
    seriesId: uuid()
      .unique()
      .references(() => series.id, { onDelete: 'restrict' }),
    decidedBy: text().references(() => user.id, { onDelete: 'restrict' }),
  },
  (t) => [
    index('series_idea_plan_idx').on(t.planId, t.id),
    check(
      'series_idea_decision_check',
      sql`num_nonnulls(${t.dismissedAt},${t.seriesId})=CASE WHEN ${t.decidedBy} IS NULL THEN 0 ELSE 1 END`,
    ),
  ],
);
