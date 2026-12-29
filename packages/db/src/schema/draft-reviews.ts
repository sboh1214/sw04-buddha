import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';
import { adminAlerts } from './admin-alerts.js';
import { user } from './auth.js';
import { timestampTz } from './columns.js';
import { issueDraftRuns } from './issue-draft-runs.js';
import { markets } from './markets.js';

// #444. One review per automatic draft: an issue's (`runId`), or a series round's (none). This
// marker never grants exclusive edit rights and is independent of the market's publication operator.
export const draftReviews = pgTable(
  'draft_reviews',
  {
    marketId: uuid()
      .primaryKey()
      .references(() => markets.id, { onDelete: 'restrict' }),
    runId: uuid().references(() => issueDraftRuns.runId, { onDelete: 'restrict' }),
    enteredAt: timestampTz().notNull(),
    urgentAt: timestampTz(),
    reviewerId: text().references(() => user.id, { onDelete: 'restrict' }),
    startedAt: timestampTz(),
    revision: integer().notNull().default(0),
    nextAlertAt: timestampTz(),
    initialAlertId: uuid().references(() => adminAlerts.id, { onDelete: 'restrict' }),
    reminderAlertId: uuid().references(() => adminAlerts.id, { onDelete: 'restrict' }),
  },
  (t) => [
    index('draft_reviews_due_idx')
      .on(t.nextAlertAt, t.marketId)
      .where(sql`${t.nextAlertAt} is not null`),
    index('draft_reviews_entry_idx').on(t.enteredAt, t.marketId),
    unique('draft_reviews_run_key').on(t.runId),
    check(
      'draft_review_state_check',
      sql`${t.revision} >= 0
  AND (${t.startedAt} IS NOT NULL OR ${t.reviewerId} IS NULL)
  AND (${t.urgentAt} IS NULL OR ${t.runId} IS NOT NULL)
  AND (${t.urgentAt} IS NOT NULL OR (${t.nextAlertAt} IS NULL AND ${t.initialAlertId} IS NULL))
  AND (${t.reminderAlertId} IS NULL OR (${t.initialAlertId} IS NOT NULL AND ${t.nextAlertAt} IS NULL))`,
    ),
  ],
);
