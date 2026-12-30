import { type Db, schema, clockTimestamp, weeklyPlanReplaced } from '@buddha/db';
import { and, asc, eq, gt, gte, isNull, lt } from 'drizzle-orm';
import { runClaudeGeneration } from './claude-generation.js';

const { seriesPlans, calendarEvents: events, series, seriesOccurrences: rounds } = schema;

const DAY = 86_400_000;

// One immutable local snapshot per Monday slot. Redis retries can recover an
// interruption between the snapshot and admission. The run id stays the same.
// The other mornings only send the week's plan if it still waits for its call,
// as one does that an outage of Claude held back.
export async function runWeeklyPlan(
  db: Db,
  at: Date,
  options: Parameters<typeof runClaudeGeneration>[2],
) {
  if (at.getTime() % DAY !== 0) throw new Error('Invalid weekly slot');
  const daysLate = (at.getUTCDay() + 6) % 7;
  const scheduledAt = new Date(at.getTime() - daysLate * DAY);
  const until = new Date(scheduledAt.getTime() + 14 * DAY);
  // The queue can keep a job for days. One that comes after the next plan was due is too late.
  const now = await clockTimestamp(db);
  if (now < scheduledAt || weeklyPlanReplaced(scheduledAt, now)) return;
  const find = async () =>
    (
      await db
        .select({ id: seriesPlans.id })
        .from(seriesPlans)
        .where(eq(seriesPlans.scheduledAt, scheduledAt))
    )[0];
  let plan = await find();
  if (!plan && daysLate) return;
  if (!plan) {
    // Both lists describe the same instant. Insert outside REPEATABLE READ so
    // a concurrent winner can be read without a serialization failure.
    const schedule = await db.transaction(
      async (tx) => {
        const calendar = await tx
          .select({
            id: events.id,
            title: events.title,
            start: events.startsAt,
            end: events.endsAt,
            categoryId: events.categoryId,
          })
          .from(events)
          .where(
            and(
              isNull(events.cancelledAt),
              lt(events.startsAt, until),
              gt(events.endsAt, scheduledAt),
            ),
          )
          .orderBy(asc(events.startsAt), asc(events.id));
        const occurrences = await tx
          .select({
            id: rounds.id,
            seriesId: series.id,
            name: series.name,
            open: rounds.scheduledOpenAt,
            start: rounds.targetStart,
            end: rounds.targetEnd,
          })
          .from(rounds)
          .innerJoin(series, eq(series.id, rounds.seriesId))
          .where(
            and(
              eq(series.state, 'active'),
              gte(rounds.scheduledOpenAt, scheduledAt),
              lt(rounds.scheduledOpenAt, until),
            ),
          )
          .orderBy(asc(rounds.scheduledOpenAt), asc(rounds.id));
        return {
          calendar: calendar.map((row) => ({
            ...row,
            start: row.start.toISOString(),
            end: row.end.toISOString(),
          })),
          occurrences: occurrences.map((row) => ({ ...row, open: row.open.toISOString() })),
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    const [saved] = await db
      .insert(seriesPlans)
      .values({ scheduledAt, until, schedule })
      .onConflictDoNothing({ target: seriesPlans.scheduledAt })
      .returning({ id: seriesPlans.id });
    plan = saved ?? (await find());
  }
  if (!plan) throw new Error('Missing weekly plan');
  await runClaudeGeneration(db, { runId: plan.id, kind: 'weekly', trigger: 'scheduled' }, options);
}
