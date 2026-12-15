import { INT4_MAX, type SeriesCalendarChange } from '@buddha/shared';
import { publicUrl } from '@buddha/shared/public-http';
import { and, asc, eq, gte, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import {
  allowedSources,
  calendarEvents,
  calendarEventSources,
  markets,
  series,
  seriesOccurrences as periods,
  seriesRuleVersions as rules,
  seriesScheduleRuns as runs,
  seriesScheduleResults as results,
} from './schema/index.js';
import { createSeriesDraft } from './series-draft.js';
import { clockTimestamp } from './tx-helpers.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
const WEEK = 7 * 24 * 60 * 60 * 1000;
const REVIEWABLE = ['draft', 'review', 'scheduled', 'open', 'paused'] as const;

// Calendar edits replace the source links under the event row lock and advance updatedAt.
// Keep those rows stable until the schedule confirmation or draft write commits.
export async function readSeriesCalendar(
  tx: Tx,
  row: typeof series.$inferSelect,
  ids: string[],
  lock = true,
) {
  type Calendar = { updatedAt: Date; valid: boolean; change: SeriesCalendarChange };
  if (!ids.length) return new Map<string, Calendar>();
  const query = tx
    .select()
    .from(calendarEvents)
    .where(inArray(calendarEvents.id, ids))
    .orderBy(asc(calendarEvents.id));
  const events = await (lock ? query.for('share') : query);
  const links = await tx
    .select()
    .from(calendarEventSources)
    .where(inArray(calendarEventSources.eventId, ids));
  const withSources = new Set(links.map((link) => link.eventId));
  const matching = new Set(
    links.filter((link) => link.sourceId === row.sourceId).map((link) => link.eventId),
  );
  return new Map<string, Calendar>(
    events.map((event) => {
      const compatible =
        event.categoryId === row.categoryId &&
        (!withSources.has(event.id) || matching.has(event.id));
      return [
        event.id,
        {
          updatedAt: event.updatedAt,
          valid: !event.cancelledAt && compatible,
          change: {
            eventId: event.id,
            eventUpdatedAt: event.updatedAt.toISOString(),
            title: event.title,
            startsAt: event.startsAt.toISOString(),
            endsAt: event.endsAt.toISOString(),
            cancelled: event.cancelledAt !== null,
            compatible,
          },
        },
      ];
    }),
  );
}

async function processOccurrence(
  tx: Tx,
  runId: string,
  slot: Date,
  seriesId: string,
  id: string,
): Promise<boolean> {
  // Follow the admin order. Re-read every condition after the previous
  // writer (manual draft, another timer, schedule correction or pause).
  const [row] = await tx.select().from(series).where(eq(series.id, seriesId)).for('no key update');
  if (!row || row.state !== 'active' || row.revision === INT4_MAX) return false;
  const [period] = await tx
    .select()
    .from(periods)
    .where(and(eq(periods.id, id), eq(periods.seriesId, row.id)))
    .for('no key update');
  if (!period) return false;
  if (period.marketId) {
    const [current] = await tx
      .select({ id: markets.id })
      .from(markets)
      .where(and(eq(markets.id, period.marketId), inArray(markets.status, REVIEWABLE)))
      .for('share');
    if (!current) return false;
  } else if (
    period.scheduledOpenAt < slot ||
    period.scheduledOpenAt.getTime() >= slot.getTime() + WEEK
  )
    return false;

  const event = (await readSeriesCalendar(tx, row, [period.calendarEventId])).get(
    period.calendarEventId,
  );
  if (!event) return false;
  const stamp = { runId, occurrenceId: id, calendarUpdatedAt: event.updatedAt };
  let effect: { calendarChange: SeriesCalendarChange } | { marketId: string };
  if (period.calendarUpdatedAt.getTime() !== event.updatedAt.getTime() || !event.valid) {
    const calendarChange = event.change;
    if (
      period.calendarChange?.eventUpdatedAt === calendarChange.eventUpdatedAt ||
      period.reviewedCalendarAt?.getTime() === event.updatedAt.getTime()
    )
      return false;
    effect = { calendarChange };
    await tx.insert(results).values({ ...stamp, calendarChange });
  } else {
    // Never replace a linked market, even after rejection, discard or
    // manual edits. Template changes have their own review in #446.
    if (period.marketId || period.calendarChange) return false;
    const [rule] = await tx
      .select({ value: rules.rule })
      .from(rules)
      .where(and(eq(rules.seriesId, row.id), eq(rules.version, period.ruleVersion)));
    const [source] = await tx
      .select()
      .from(allowedSources)
      .where(eq(allowedSources.id, row.sourceId))
      .for('share');
    if (!rule || !source || (source.categoryId !== null && source.categoryId !== row.categoryId))
      return false;
    try {
      publicUrl(rule.value.primarySource.url, source.domain);
    } catch {
      return false;
    }
    const draft = await createSeriesDraft(tx, row, period, rule.value);
    if (!draft) return false;
    effect = { marketId: draft.marketId };
    await tx.insert(results).values({ ...stamp, ...draft });
  }
  const now = await clockTimestamp(tx);
  const updatedAt = new Date(
    Math.max(now.getTime(), row.updatedAt.getTime() + 1, period.updatedAt.getTime() + 1),
  );
  await tx
    .update(periods)
    .set({ ...effect, updatedAt })
    .where(eq(periods.id, id));
  await tx
    .update(series)
    .set({ revision: row.revision + 1, updatedAt })
    .where(eq(series.id, row.id));
  return true;
}

/** The scheduled slot is the start of the window even on delayed delivery. */
export async function runSeriesSchedule(db: Db, scheduledAt: Date): Promise<void> {
  // 08:00 KST is 23:00 UTC on the preceding day.
  if (
    !Number.isFinite(scheduledAt.getTime()) ||
    scheduledAt.toISOString().slice(11) !== '23:00:00.000Z'
  )
    throw new Error('invalid_series_slot');
  const [run] = await db.insert(runs).values({ scheduledAt }).returning({ id: runs.id });
  let skipped = 0;
  let failed = 0;
  try {
    const candidates = await db
      .select({ id: periods.id, seriesId: periods.seriesId })
      .from(periods)
      .innerJoin(series, eq(series.id, periods.seriesId))
      .leftJoin(markets, eq(markets.id, periods.marketId))
      .where(
        and(
          eq(series.state, 'active'),
          or(
            and(
              isNull(periods.marketId),
              gte(periods.scheduledOpenAt, scheduledAt),
              lt(periods.scheduledOpenAt, new Date(scheduledAt.getTime() + WEEK)),
            ),
            inArray(markets.status, REVIEWABLE),
          ),
        ),
      )
      .orderBy(asc(periods.scheduledOpenAt), asc(periods.id));
    for (const candidate of candidates) {
      try {
        const changed = await db.transaction((tx) =>
          processOccurrence(tx, run!.id, scheduledAt, candidate.seriesId, candidate.id),
        );
        if (!changed) skipped++;
      } catch {
        // One failed occurrence must not strand the others. Retrying this
        // slot cannot recreate a committed market or the same proposal.
        failed++;
      }
    }
  } catch {
    failed++;
  } finally {
    await db
      .update(runs)
      .set({ finishedAt: sql`clock_timestamp()`, skipped, failed })
      .where(eq(runs.id, run!.id));
  }
  if (failed) throw new Error('series_schedule_failed');
}
