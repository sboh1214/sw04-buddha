import type { UrgentIssueReason } from '@buddha/shared';
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  pgTable,
  primaryKey,
  text,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { user } from './auth.js';
import { collectedItems } from './collected-items.js';
import { createdAt, timestampTz } from './columns.js';
import { issueGroups } from './issue-groups.js';
import { issueDraftRuns } from './issue-draft-runs.js';
import { issueQuestionCandidates } from './issue-stages.js';
import { markets } from './markets.js';

// Only the unclaimed row holds the operator's input. A claim atomically removes
// it and records its start. A stalled worker cannot dispatch the request twice.
export const urgentIssueRequests = pgTable(
  'urgent_issue_requests',
  {
    id: uuid().primaryKey().defaultRandom(),
    adminId: text()
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    kind: varchar({ length: 8, enum: ['link', 'keyword'] }).notNull(),
    input: text(),
    createdAt: createdAt(),
    claimedAt: timestampTz(),
    finishedAt: timestampTz(),
    // A link to a feed archive can arrive before its ordinary classification.
    deferredItemId: uuid().references(() => collectedItems.id, { onDelete: 'restrict' }),
    reason: varchar({ length: 32 }).$type<UrgentIssueReason>(),
  },
  (t) => [
    index('urgent_issue_admin_idx').on(t.adminId, t.createdAt),
    index('urgent_issue_deferred_idx')
      .on(t.deferredItemId)
      .where(sql`${t.deferredItemId} IS NOT NULL`),
    index('urgent_issue_expiry_idx')
      .on(t.createdAt)
      .where(sql`${t.finishedAt} IS NULL`),
    check(
      'urgent_issue_request_check',
      sql`${t.kind} IN ('link','keyword')
    AND (${t.input} IS NOT NULL) = (${t.claimedAt} IS NULL AND ${t.finishedAt} IS NULL)
    AND (${t.input} IS NULL OR length(btrim(${t.input})) BETWEEN 1 AND 500)
    AND (${t.reason} IS NULL OR ${t.finishedAt} IS NOT NULL)
    AND (${t.deferredItemId} IS NULL OR (${t.kind} = 'link' AND ${t.reason} IS NOT DISTINCT FROM 'archive_pending'))
    AND (${t.finishedAt} IS NULL OR ${t.claimedAt} IS NOT NULL OR ${t.reason} IS NOT NULL)`,
    ),
  ],
);

export const urgentIssueResults = pgTable(
  'urgent_issue_results',
  {
    requestId: uuid()
      .notNull()
      .references(() => urgentIssueRequests.id, { onDelete: 'restrict' }),
    issueId: uuid()
      .notNull()
      .references(() => issueGroups.id, { onDelete: 'restrict' }),
    generatedMarketId: uuid().references(() => markets.id, { onDelete: 'restrict' }),
    reason: varchar({ length: 32 }).$type<UrgentIssueReason>(),
  },
  (t) => [
    primaryKey({ columns: [t.requestId, t.issueId] }),
    index('urgent_issue_results_issue_idx').on(t.issueId),
    check(
      'urgent_issue_outcome_check',
      sql`(${t.generatedMarketId} IS NULL) <> (${t.reason} IS NULL)`,
    ),
  ],
);

// A provider result refused specifically because of a match can be retried
// after its dismissal. Other failures keep their original deduplication key.
export const issueDraftMatchBlocks = pgTable(
  'issue_draft_match_blocks',
  {
    runId: uuid()
      .notNull()
      .references(() => issueDraftRuns.runId, { onDelete: 'restrict' }),
    issueId: uuid().notNull(),
    marketId: uuid().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.marketId] }),
    foreignKey({
      name: 'issue_draft_match_candidate_fk',
      columns: [t.issueId, t.marketId],
      foreignColumns: [issueQuestionCandidates.issueId, issueQuestionCandidates.marketId],
    }).onDelete('restrict'),
  ],
);

// A dismissal applies only to this exact issue/market pair. Keep the proposal
// and the admin's reason side by side, including after the market closes.
export const issueQuestionDismissals = pgTable(
  'issue_question_dismissals',
  {
    issueId: uuid().notNull(),
    marketId: uuid().notNull(),
    adminId: text()
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    reason: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.issueId, t.marketId] }),
    foreignKey({
      name: 'issue_question_dismissal_candidate_fk',
      columns: [t.issueId, t.marketId],
      foreignColumns: [issueQuestionCandidates.issueId, issueQuestionCandidates.marketId],
    }).onDelete('restrict'),
    check('issue_question_dismissal_reason_check', sql`length(btrim(${t.reason})) > 0`),
  ],
);
