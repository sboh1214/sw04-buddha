import { and, asc, eq, gt, isNull, lte } from 'drizzle-orm';
import type { Db } from './client.js';
import { matchesCalendar } from './issue-matching.js';
import { calendarMatchFields } from './issue-queue.js';
import { calendarEventAdmins, calendarEvents, profiles } from './schema/index.js';

type Reader = Pick<Db, 'select'>;

// The admins on duty now: those assigned to an event from its response start
// until its end. An article can still match a past event, but nobody is on duty then.
const onDuty = (now: Date) =>
  and(
    isNull(calendarEvents.cancelledAt),
    lte(calendarEvents.respondFrom, now),
    gt(calendarEvents.endsAt, now),
    eq(profiles.role, 'admin'),
    isNull(profiles.closedAt),
  );

/** The admins on duty for one event at this instant, in id order. */
export async function readDutyAdmins(db: Reader, eventId: string | null, now: Date) {
  if (!eventId) return [];
  const rows = await db
    .select({ id: calendarEventAdmins.adminId })
    .from(calendarEventAdmins)
    .innerJoin(calendarEvents, eq(calendarEvents.id, calendarEventAdmins.eventId))
    .innerJoin(profiles, eq(profiles.userId, calendarEventAdmins.adminId))
    .where(and(eq(calendarEventAdmins.eventId, eventId), onDuty(now)))
    .orderBy(asc(calendarEventAdmins.adminId));
  return rows.map((row) => row.id);
}

/** Every event with at least one admin on duty at this instant. */
export async function readDutyEvents(db: Reader, now: Date) {
  const rows = await db
    .select({ event: calendarMatchFields })
    .from(calendarEventAdmins)
    .innerJoin(calendarEvents, eq(calendarEvents.id, calendarEventAdmins.eventId))
    .innerJoin(profiles, eq(profiles.userId, calendarEventAdmins.adminId))
    .where(onDuty(now))
    .orderBy(asc(calendarEvents.endsAt), asc(calendarEvents.id));
  return [...new Map(rows.map(({ event }) => [event.id, event])).values()];
}

export type DutyEvents = Awaited<ReturnType<typeof readDutyEvents>>;

/** Whether a feed can carry reports about one of these events. */
export function servesDuty(events: DutyEvents, categoryId: number | null) {
  return events.some((event) => categoryId === null || event.categoryId === categoryId);
}

/** Whether an article is about one of these events, by the rule that gives it priority. */
export function matchesDuty(
  events: DutyEvents,
  article: Parameters<typeof matchesCalendar>[0] & { sourceCategoryId: number | null },
  body: string,
) {
  return events.some((event) => matchesCalendar(article, article.sourceCategoryId, event, body));
}
