import type { MarketValidationCheck } from '@buddha/shared';
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { claudeRuns } from './claude-runs.js';
import { collectedItems } from './collected-items.js';
import { timestampTz } from './columns.js';
import { issueGroups } from './issue-groups.js';
import { markets } from './markets.js';

// #441. The attempt reserves one slot when its Claude receipt is admitted.
// A successful response creates an automation-authored draft in the same
// transaction as settlement. No body, credentials or unvalidated reply here.
export const issueDraftRuns = pgTable(
  'issue_draft_runs',
  {
    runId: uuid()
      .primaryKey()
      .references(() => claudeRuns.id, { onDelete: 'restrict' }),
    issueId: uuid()
      .notNull()
      .references(() => issueGroups.id, { onDelete: 'restrict' }),
    itemId: uuid()
      .notNull()
      .references(() => collectedItems.id, { onDelete: 'restrict' }),
    // A later revocation must not delete a historical receipt.
    approvalId: uuid().notNull(),
    observedAt: timestampTz().notNull(),
    retryOf: uuid().references(() => markets.id, { onDelete: 'restrict' }),
    marketId: uuid().references(() => markets.id, { onDelete: 'restrict' }),
    generatedAt: timestampTz(),
    // Persist the ordered suggestions separately until a human approves the
    // market. Null after adoption, including when it reverts to draft.
    pendingTags: text().array(),
    themeSuggestion: text(),
    draftChecks: jsonb().$type<MarketValidationCheck[]>(),
    lifecycleRevision: integer().notNull().default(0),
    requestedAt: timestampTz(),
    /** An admin allowed one more attempt after this failed one (초안 다시 만들기). */
    retryRequestedAt: timestampTz(),
    lifecycle: varchar({
      length: 16,
      enum: ['active', 'rejected', 'discarded', 'requested', 'replaced'],
    }),
  },
  (t) => [
    unique('issue_draft_market_key').on(t.marketId),
    uniqueIndex('issue_draft_current_idx')
      .on(t.issueId)
      .where(sql`${t.marketId} is not null and ${t.lifecycle} <> 'replaced'`),
    index('issue_draft_issue_idx').on(t.issueId, t.generatedAt),
    index('issue_draft_created_idx').on(t.generatedAt),
    check(
      'issue_draft_content_check',
      sql`
     (${t.marketId} IS NOT NULL) = (${t.generatedAt} IS NOT NULL)
     AND (${t.marketId} IS NOT NULL) = (${t.lifecycle} IS NOT NULL)
     AND (${t.marketId} IS NOT NULL) = (${t.draftChecks} IS NOT NULL)
     AND (${t.lifecycle} IS NULL OR ${t.lifecycle} IN ('active','rejected','discarded','requested','replaced'))
     AND ${t.lifecycleRevision} >= 0
     AND (${t.lifecycle} IS NOT DISTINCT FROM 'requested') = (${t.requestedAt} IS NOT NULL)
     AND (${t.retryRequestedAt} IS NULL OR ${t.marketId} IS NULL)
     AND (${t.pendingTags} IS NULL OR (${t.marketId} IS NOT NULL AND cardinality(${t.pendingTags}) <= 5))
     AND (${t.themeSuggestion} IS NULL OR ${t.marketId} IS NOT NULL)
     AND (${t.draftChecks} IS NULL OR jsonb_typeof(${t.draftChecks})='array')`,
    ),
  ],
);
