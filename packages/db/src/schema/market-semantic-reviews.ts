import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { approvalRequests } from './approval-requests.js';
import { user } from './auth.js';
import { createdAt } from './columns.js';
import { markets } from './markets.js';

// One immutable authorization per requested run. No article or draft copy.
// A request precedes admission, so claude_runs may not have a receipt yet.
export const marketSemanticReviews = pgTable(
  'market_semantic_reviews',
  {
    runId: uuid().primaryKey().defaultRandom(),
    marketId: uuid()
      .notNull()
      .references(() => markets.id, { onDelete: 'restrict' }),
    contentVersion: integer().notNull(),
    requestId: uuid().references(() => approvalRequests.id, { onDelete: 'restrict' }),
    requestedBy: text()
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    requestedAt: createdAt(),
  },
  (t) => [
    index('market_semantic_reviews_version_idx').on(t.marketId, t.contentVersion, t.requestedAt),
    check('market_semantic_reviews_version_check', sql`${t.contentVersion} >= 1`),
  ],
);
