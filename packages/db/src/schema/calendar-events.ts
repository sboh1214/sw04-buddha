import { CALENDAR_KEYWORDS_MAX, CALENDAR_MEMO_MAX, CALENDAR_TITLE_MAX } from '@buddha/shared';
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { allowedSources } from './allowed-sources.js';
import { user } from './auth.js';
import { categories } from './categories.js';
import { createdAt, timestampTz } from './columns.js';

// #435, ADR-0239. The event itself runs over [startsAt, endsAt), which includes irregular dates.
// Its reports are handled as urgent over [respondFrom, endsAt). Cancellation keeps the event id
// and its links so a series round can still refer to the original event.
export const calendarEvents = pgTable(
  'calendar_events',
  {
    id: uuid().primaryKey().defaultRandom(),
    title: varchar({ length: CALENDAR_TITLE_MAX }).notNull(),
    categoryId: integer()
      .notNull()
      .references(() => categories.id, { onDelete: 'restrict' }),
    /** 대응 시작 시각: news about the event counts from here, before the event itself starts. */
    respondFrom: timestampTz().notNull(),
    startsAt: timestampTz().notNull(),
    endsAt: timestampTz().notNull(),
    memo: varchar({ length: CALENDAR_MEMO_MAX }).notNull().default(''),
    keywords: text()
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    updatedBy: text()
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    createdAt: createdAt(),
    updatedAt: timestampTz().notNull().defaultNow(),
    cancelledAt: timestampTz(),
  },
  (t) => [
    index('calendar_events_window_idx')
      .on(t.startsAt, t.id)
      .where(sql`${t.cancelledAt} IS NULL`),
    check(
      'calendar_events_window_check',
      sql`${t.respondFrom} <= ${t.startsAt} AND ${t.endsAt} > ${t.startsAt}`,
    ),
    check('calendar_events_title_check', sql`length(btrim(${t.title})) > 0`),
    check(
      'calendar_events_keywords_check',
      sql`cardinality(${t.keywords}) <= ${sql.raw(String(CALENDAR_KEYWORDS_MAX))}
    AND array_position(${t.keywords},NULL) IS NULL`,
    ),
  ],
);

// Linking a source never changes its collection eligibility (#434).
export const calendarEventSources = pgTable(
  'calendar_event_sources',
  {
    eventId: uuid()
      .notNull()
      .references(() => calendarEvents.id, { onDelete: 'restrict' }),
    sourceId: integer()
      .notNull()
      .references(() => allowedSources.id, { onDelete: 'restrict' }),
  },
  (t) => [
    primaryKey({ columns: [t.eventId, t.sourceId] }),
    index('calendar_event_sources_source_idx').on(t.sourceId, t.eventId),
  ],
);

// M15-D7: assignment itself is night duty. Role changes keep old assignments visible to the
// operator. Writers check open admin profiles under the same lock as grants and revocations.
export const calendarEventAdmins = pgTable(
  'calendar_event_admins',
  {
    eventId: uuid()
      .notNull()
      .references(() => calendarEvents.id, { onDelete: 'restrict' }),
    adminId: text()
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
  },
  (t) => [
    primaryKey({ columns: [t.eventId, t.adminId] }),
    index('calendar_event_admins_admin_idx').on(t.adminId, t.eventId),
  ],
);
