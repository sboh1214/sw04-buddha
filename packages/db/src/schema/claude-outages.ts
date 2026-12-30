import { CLAUDE_FAILURES, CLAUDE_OUTAGE_WAITS } from '@buddha/shared';
import { sql } from 'drizzle-orm';
import { boolean, check, integer, pgTable, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { timestampTz } from './columns.js';

// A stretch in which calls to Claude fail. While one is open no scheduled call starts before
// `retryAt`. Then one call tries again: an answer ends the outage, another failure waits longer.
export const claudeOutages = pgTable(
  'claude_outages',
  {
    id: uuid().primaryKey().defaultRandom(),
    fake: boolean().notNull(),
    /** What the first failure was. The one alert of this outage names it. */
    cause: varchar({ length: 16, enum: CLAUDE_FAILURES }).notNull(),
    startedAt: timestampTz().notNull(),
    /** The last failure counted. A call that began before it says nothing new. */
    failedAt: timestampTz().notNull(),
    waitMinutes: integer().notNull(),
    retryAt: timestampTz().notNull(),
    endedAt: timestampTz(),
  },
  (t) => [
    uniqueIndex('claude_outages_open_idx')
      .on(t.fake)
      .where(sql`${t.endedAt} is null`),
    check(
      'claude_outages_state_check',
      sql`${t.cause} IN (${sql.raw(
        CLAUDE_FAILURES.filter((v) => v !== 'stopped')
          .map((v) => `'${v}'`)
          .join(', '),
      )})
      AND ${t.waitMinutes} IN (${sql.raw(CLAUDE_OUTAGE_WAITS.join(', '))})
      AND ${t.failedAt} >= ${t.startedAt} AND ${t.retryAt} > ${t.startedAt}
      AND (${t.endedAt} IS NULL OR ${t.endedAt} >= ${t.startedAt})`,
    ),
  ],
);
