import { ALLOWED_SOURCE_FEED_URL_MAX } from '@buddha/shared';
import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text, unique, uuid, varchar } from 'drizzle-orm/pg-core';
import { allowedSources } from './allowed-sources.js';
import { user } from './auth.js';
import { calendarEvents } from './calendar-events.js';
import { categories } from './categories.js';
import { claudeRuns } from './claude-runs.js';
import { collectedItems } from './collected-items.js';
import { createdAt, timestampTz } from './columns.js';
import { markets } from './markets.js';

// Collection permission alone never authorizes disclosure to Claude. A source edit
// revokes the separate clearance, even when an earlier URL is restored afterwards.
export const sourceArticleApprovals = pgTable(
  'source_article_approvals',
  {
    id: uuid().primaryKey().defaultRandom(),
    sourceId: integer()
      .notNull()
      .references(() => allowedSources.id, { onDelete: 'restrict' }),
    feedUrl: varchar({ length: ALLOWED_SOURCE_FEED_URL_MAX }).notNull(),
    sourceUpdatedAt: timestampTz().notNull(),
    approvedBy: text()
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    reason: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('source_article_approvals_source_key').on(t.sourceId),
    check(
      'source_article_approvals_review_check',
      sql`${t.feedUrl} ~* '^https://' AND length(btrim(${t.reason})) > 0`,
    ),
  ],
);

// Keep one membership for each canonical article. The group's title and other
// metadata come from the first item. Repeated polls do not count as new reports.
export const issueGroups = pgTable(
  'issue_groups',
  {
    id: uuid().primaryKey().defaultRandom(),
    leadItemId: uuid()
      .notNull()
      .references(() => collectedItems.id, { onDelete: 'restrict' }),
    createdAt: createdAt(),
  },
  (t) => [unique('issue_groups_lead_key').on(t.leadItemId)],
);

export const ISSUE_CLASSIFICATIONS = [
  'classified',
  'skipped_no_body',
  'skipped_unapproved',
  'skipped_incomplete',
  'skipped_disabled',
  'skipped_no_categories',
  'skipped_budget',
  'skipped_invalid',
  'failed',
  'pending',
] as const;
export type IssueClassification = (typeof ISSUE_CLASSIFICATIONS)[number];

export const issueEvidence = pgTable(
  'issue_evidence',
  {
    itemId: uuid()
      .primaryKey()
      .references(() => collectedItems.id, { onDelete: 'restrict' }),
    issueId: uuid()
      .notNull()
      .references(() => issueGroups.id, { onDelete: 'restrict' }),
    categoryId: integer().references(() => categories.id, { onDelete: 'restrict' }),
    marketId: uuid().references(() => markets.id, { onDelete: 'restrict' }),
    calendarEventId: uuid().references(() => calendarEvents.id, { onDelete: 'restrict' }),
    calendarMatchKey: varchar({ length: 64 }),
    wire: text(),
    classification: varchar({ length: 32, enum: ISSUE_CLASSIFICATIONS }).notNull(),
    runId: uuid().references(() => claudeRuns.id, { onDelete: 'restrict' }),
    // A revoked permission must no longer authorize sending this title as a candidate.
    // This is the historical approval ID, so revocation does not delete the evidence.
    approvalId: uuid(),
    createdAt: createdAt(),
  },
  (t) => [
    index('issue_evidence_group_idx').on(t.issueId, t.itemId),
    unique('issue_evidence_run_key').on(t.runId),
    check(
      'issue_evidence_classification_check',
      sql`${t.classification} IN (${sql.raw(ISSUE_CLASSIFICATIONS.map((v) => "'" + v + "'").join(', '))})
    AND (${t.classification} <> 'classified' OR (${t.runId} IS NOT NULL AND ${t.approvalId} IS NOT NULL))`,
    ),
  ],
);

export const issuePromotions = pgTable(
  'issue_promotions',
  {
    issueId: uuid()
      .primaryKey()
      .references(() => issueGroups.id, { onDelete: 'restrict' }),
    adminId: text()
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    reason: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [check('issue_promotions_reason_check', sql`length(btrim(${t.reason})) > 0`)],
);
