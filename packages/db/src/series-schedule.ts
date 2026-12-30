import { INT4_MAX, type SeriesCalendarChange, type SeriesDraftFailure } from '@buddha/shared';
import { publicUrl } from '@buddha/shared/public-http';
import { and, asc, eq, gte, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { enqueueAdminAlert } from './admin-alerts.js';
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

// Keep why a round has no draft. One alert for each reason, however many mornings it lasts.
async function recordFailure(
  tx: Tx,
  period: { id: string; seriesId: string },
  failure: SeriesDraftFailure,
) {
  const [saved] = await tx
    .update(periods)
    .set({ draftFailure: failure, draftFailedAt: await clockTimestamp(tx) })
    .where(and(eq(periods.id, period.id), isNull(periods.marketId)))
    .returning({ id: periods.id });
  if (!saved) return;
  await enqueueAdminAlert(tx, {
    type: 'generation_failed',
    eventKey: `series:${period.id}:${failure}`,
    urgency: 'regular',
    params: { kind: 'series', reason: failure, seriesId: period.seriesId },
  });
}

/** 'done' covers a round that has its market, one that is not due and one that was drafted. */
async function processOccurrence(
  tx: Tx,
  runId: string,
  slot: Date,
  seriesId: string,
  id: string,
): Promise<'done' | SeriesDraftFailure> {
  // Follow the admin order. Re-read every condition after the previous
  // writer (manual draft, another timer, schedule correction or pause).
  const [row] = await tx.select().from(series).where(eq(series.id, seriesId)).for('no key update');
  if (!row || row.state !== 'active' || row.revision === INT4_MAX) return 'done';
  const [period] = await tx
    .select()
    .from(periods)
    .where(and(eq(periods.id, id), eq(periods.seriesId, row.id)))
    .for('no key update');
  if (!period) return 'done';
  if (period.marketId) {
    const [current] = await tx
      .select({ id: markets.id })
      .from(markets)
      .where(and(eq(markets.id, period.marketId), inArray(markets.status, REVIEWABLE)))
      .for('share');
    if (!current) return 'done';
  } else if (
    period.scheduledOpenAt < slot ||
    period.scheduledOpenAt.getTime() >= slot.getTime() + WEEK
  )
    return 'done';

  const event = (await readSeriesCalendar(tx, row, [period.calendarEventId])).get(
    period.calendarEventId,
  );
  if (!event) return 'done';
  const stamp = { runId, occurrenceId: id, calendarUpdatedAt: event.updatedAt };
  // Without a market a changed calendar also means that there is no draft.
  const unconfirmed = period.marketId ? 'done' : 'calendar_changed';
  let effect:
    | { calendarChange: SeriesCalendarChange }
    | { marketId: string; draftFailure: null; draftFailedAt: null };
  if (period.calendarUpdatedAt.getTime() !== event.updatedAt.getTime() || !event.valid) {
    const calendarChange = event.change;
    if (
      period.calendarChange?.eventUpdatedAt === calendarChange.eventUpdatedAt ||
      period.reviewedCalendarAt?.getTime() === event.updatedAt.getTime()
    )
      return unconfirmed;
    effect = { calendarChange };
    await tx.insert(results).values({ ...stamp, calendarChange });
  } else {
    // Never replace a linked market, even after rejection, discard or
    // manual edits. Template changes have their own review in #446.
    if (period.marketId) return 'done';
    if (period.calendarChange) return 'calendar_changed';
    const [rule] = await tx
      .select({ value: rules.rule })
      .from(rules)
      .where(and(eq(rules.seriesId, row.id), eq(rules.version, period.ruleVersion)));
    const [source] = await tx
      .select()
      .from(allowedSources)
      .where(eq(allowedSources.id, row.sourceId))
      .for('share');
    if (!rule) return 'rule_invalid';
    if (!source || (source.categoryId !== null && source.categoryId !== row.categoryId))
      return 'source_changed';
    try {
      publicUrl(rule.value.primarySource.url, source.domain);
    } catch {
      return 'source_changed';
    }
    const draft = await createSeriesDraft(tx, row, period, rule.value);
    if (typeof draft === 'string') return draft;
    effect = { marketId: draft.marketId, draftFailure: null, draftFailedAt: null };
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
  return 'marketId' in effect ? 'done' : unconfirmed;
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
        const outcome = await db.transaction(async (tx) => {
          const reason = await processOccurrence(
            tx,
            run!.id,
            scheduledAt,
            candidate.seriesId,
            candidate.id,
          );
          if (reason !== 'done') await recordFailure(tx, candidate, reason);
          return reason;
        });
        if (outcome !== 'done') skipped++;
      } catch {
        // One failed occurrence must not strand the others. Retrying this
        // slot cannot recreate a committed market or the same proposal.
        failed++;
        await db.transaction((tx) => recordFailure(tx, candidate, 'error')).catch(() => undefined);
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
