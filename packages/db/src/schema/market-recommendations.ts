import { sql } from 'drizzle-orm';
import { bigint, check, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { user } from './auth.js';
import { timestampTz } from './columns.js';
import { markets } from './markets.js';

/**
 * The current assignment, not a popularity measure (#455, ADR-0260). Admin actions hold
 * the history. A new id on each change protects against overwriting a more recent edit.
 * Nullable UNIQUE slots permit any number of recommendations outside the three leads.
 * Bind each assignment to one open interval. A resume cannot restore an old placement.
 */
export const marketRecommendations = pgTable(
  'market_recommendations',
  {
    marketId: uuid()
      .primaryKey()
      .references(() => markets.id, { onDelete: 'restrict' }),
    id: uuid().notNull().unique().defaultRandom(),
    slot: integer().unique(),
    statusEventId: bigint({ mode: 'number' }),
    startsAt: timestampTz().notNull(),
    expiresAt: timestampTz().notNull(),
    createdBy: text()
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
  },
  (t) => [
    check('market_recommendations_slot_check', sql`${t.slot} BETWEEN 1 AND 3`),
    check(
      'market_recommendations_duration_check',
      sql`${t.expiresAt} - ${t.startsAt} BETWEEN interval '1 hour' AND interval '72 hours'`,
    ),
  ],
);
