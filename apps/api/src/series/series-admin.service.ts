import { Inject, Injectable } from '@nestjs/common';
import {
  readSeriesCalendar as calendars,
  lockMarket,
  readCategorySelectability,
  schema,
  type Db,
} from '@buddha/db';
import {
  INT4_MAX,
  renderSeriesDraft,
  type AddSeriesOccurrenceBody,
  type AdminActionType,
  type ChangeSeriesStateBody,
  type CreateSeriesBody,
  type ReviewSeriesCalendarBody,
  type ReviewSeriesChangeBody,
  type SeriesDetail,
  type SeriesList,
  type SeriesRule,
  type SeriesState,
  type SeriesSummary,
  type UpdateSeriesRuleBody,
  type WithoutExpectedAccount,
} from '@buddha/shared';
import { publicUrl } from '@buddha/shared/public-http';
import { and, asc, desc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { isDeepStrictEqual } from 'node:util';
import { ZodError } from 'zod';
import { AppError } from '../common/errors/app-error.js';
import { isPgError, PG_UNIQUE_VIOLATION } from '../common/errors/pg-error.js';
import { clockTimestamp, strictlyAfter } from '../infra/db/clock.js';
import { DB } from '../infra/db/db.provider.js';
import { requireAdmin } from '../issues/issue-triage.service.js';
import { MarketAdminService } from '../markets/market-admin.service.js';
import { fieldError } from '../markets/market-item-rules.js';
import { lockSeriesIdea } from './series-plans.service.js';

const {
  adminActions,
  allowedSources,
  markets,
  series,
  seriesIdeas,
  seriesOccurrences: occurrences,
  seriesRuleVersions: versions,
  seriesScheduleResults,
  themeMarkets,
  themes,
} = schema;

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Row = typeof series.$inferSelect;
type Occurrence = typeof occurrences.$inferSelect;
type StateChange<T = ChangeSeriesStateBody> = T extends ChangeSeriesStateBody
  ? WithoutExpectedAccount<T>
  : never;
type Action = Extract<AdminActionType, `series_${string}`>;

function conflict(message: string) {
  return new AppError('SERIES_CONFLICT', { message });
}

function missing(name: string) {
  return new AppError('NOT_FOUND', { message: `${name} not found` });
}

function summary(row: Row): SeriesSummary {
  return {
    id: row.id,
    name: row.name,
    categoryId: row.categoryId,
    sourceId: row.sourceId,
    themeId: row.themeId,
    state: row.state,
    revision: row.revision,
    ruleVersion: row.ruleVersion,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function schedule(row: Occurrence) {
  return {
    calendarEventId: row.calendarEventId,
    calendarUpdatedAt: row.calendarUpdatedAt.toISOString(),
    targetStart: row.targetStart,
    targetEnd: row.targetEnd,
    scheduledOpenAt: row.scheduledOpenAt.toISOString(),
    closeAt: row.closeAt.toISOString(),
    eventDeadline: row.eventDeadline.toISOString(),
    scheduledAnnouncementAt: row.scheduledAnnouncementAt?.toISOString() ?? null,
    scheduledJudgementAt: row.scheduledJudgementAt.toISOString(),
  };
}

async function detail(tx: Tx, row: Row): Promise<SeriesDetail> {
  const rules = await tx
    .select({ version: versions.version, rule: versions.rule, createdAt: versions.createdAt })
    .from(versions)
    .where(eq(versions.seriesId, row.id))
    .orderBy(desc(versions.version));
  const periods = await tx
    .select({
      occurrence: occurrences,
      marketStatus: markets.status,
      automatic: seriesScheduleResults.marketId,
    })
    .from(occurrences)
    .leftJoin(markets, eq(markets.id, occurrences.marketId))
    .leftJoin(seriesScheduleResults, eq(seriesScheduleResults.marketId, occurrences.marketId))
    .where(eq(occurrences.seriesId, row.id))
    .orderBy(asc(occurrences.targetStart), asc(occurrences.targetEnd));
  // A second edit can arrive after the daily scan, even while paused.
  // Show the current revision so a stale proposal is always resolvable.
  const changes = await calendars(
    tx,
    row,
    periods.flatMap(({ occurrence }) =>
      occurrence.calendarChange ? [occurrence.calendarEventId] : [],
    ),
    false,
  );
  return {
    series: summary(row),
    versions: rules.map((v) => ({ ...v, createdAt: v.createdAt.toISOString() })),
    occurrences: periods.map(({ occurrence: period, marketStatus, automatic }) => ({
      id: period.id,
      seriesId: period.seriesId,
      ruleVersion: period.ruleVersion,
      ...schedule(period),
      marketId: period.marketId,
      autoCreated: automatic !== null,
      calendarChange: period.calendarChange
        ? (changes.get(period.calendarEventId)?.change ?? period.calendarChange)
        : null,
      draftFailure: period.draftFailure,
      draftFailedAt: period.draftFailedAt?.toISOString() ?? null,
      marketStatus,
      pendingRuleVersion: period.pendingRuleVersion,
      pendingContentVersion: period.pendingContentVersion,
      createdAt: period.createdAt.toISOString(),
      updatedAt: period.updatedAt.toISOString(),
    })),
  };
}

// Every writer, including a future scheduler, must first serialize on the series row.
// A schedule edit, pause, or rule revision invalidates any older occurrence command.
async function lockSeries(tx: Tx, id: string, expectedRevision: number) {
  const [row] = await tx.select().from(series).where(eq(series.id, id)).for('no key update');
  if (!row) throw missing('Series');
  if (row.revision !== expectedRevision || row.revision === INT4_MAX)
    throw conflict('The series revision changed');
  if (row.state === 'ended') throw conflict('The series has ended');
  return row;
}

async function ensureReviewsComplete(tx: Tx, row: Row) {
  const [waiting] = await tx
    .select({ id: occurrences.id })
    .from(occurrences)
    .where(and(eq(occurrences.seriesId, row.id), isNotNull(occurrences.pendingRuleVersion)))
    .limit(1);
  if (waiting) throw conflict('Review the previous change first');
}

async function occurrenceOf(tx: Tx, row: Row, id: string) {
  const [period] = await tx
    .select()
    .from(occurrences)
    .where(and(eq(occurrences.seriesId, row.id), eq(occurrences.id, id)))
    .for('no key update');
  if (!period) throw missing('Series occurrence');
  return period;
}

async function ruleOf(tx: Tx, row: Row, version = row.ruleVersion) {
  const [stored] = await tx
    .select({ rule: versions.rule })
    .from(versions)
    .where(and(eq(versions.seriesId, row.id), eq(versions.version, version)));
  if (!stored) throw conflict('The series rule is unavailable');
  return stored.rule;
}

function render(rule: SeriesRule, row: Row, period: Occurrence) {
  try {
    return renderSeriesDraft(rule, row.categoryId, schedule(period));
  } catch (error) {
    if (error instanceof ZodError)
      throw conflict('The rule and schedule no longer form a valid draft');
    throw error;
  }
}

// A registered source may be cited even with collection switched off. This path never fetches it.
async function checkReferences(
  tx: Tx,
  row: Pick<Row, 'categoryId' | 'sourceId'>,
  rule: SeriesRule,
) {
  const category = await readCategorySelectability(tx, row.categoryId);
  if (!category.found) throw missing('Category');
  if (category.reason) throw fieldError('categoryId', 'Category unavailable', category.reason);
  const [source] = await tx
    .select({ domain: allowedSources.domain, categoryId: allowedSources.categoryId })
    .from(allowedSources)
    .where(eq(allowedSources.id, row.sourceId))
    .for('share');
  if (!source) throw missing('Source');
  if (source.categoryId !== null && source.categoryId !== row.categoryId)
    throw fieldError('sourceId', 'Source belongs to another category', 'category mismatch');
  try {
    publicUrl(rule.primarySource.url, source.domain);
  } catch {
    throw fieldError(
      'rule',
      'Use a public source URL on the registered domain',
      'invalid source URL',
    );
  }
}

async function checkSchedules(tx: Tx, row: Row, periods: Occurrence[]) {
  if (periods.length === 0) throw conflict('Confirm a schedule first');
  const events = await calendars(
    tx,
    row,
    periods.map((period) => period.calendarEventId),
  );
  for (const period of periods) {
    const event = events.get(period.calendarEventId);
    if (!event?.valid || event.updatedAt.getTime() !== period.calendarUpdatedAt.getTime())
      throw conflict('The calendar event changed. Confirm the schedule again');
  }
}

// A draft or a change of what the round is made from answers the last daily run's failure.
const NO_FAILURE = { draftFailure: null, draftFailedAt: null } as const;

async function audit(tx: Tx, row: Row, type: Action, payload: Record<string, unknown>) {
  await tx.insert(adminActions).values({
    adminId: row.updatedBy,
    type,
    targetType: 'series',
    targetId: row.id,
    payload: { ...payload, revision: row.revision },
    createdAt: row.updatedAt,
  });
}

async function finish(
  tx: Tx,
  adminId: string,
  row: Row,
  type: Action,
  payload: Record<string, unknown>,
  changes: Partial<Pick<Row, 'state' | 'ruleVersion'>> = {},
) {
  const [updated] = await tx
    .update(series)
    .set({
      ...changes,
      updatedBy: adminId,
      updatedAt: strictlyAfter(await clockTimestamp(tx), row.updatedAt),
      revision: row.revision + 1,
    })
    .where(eq(series.id, row.id))
    .returning();
  if (!updated) throw missing('Series');
  await audit(tx, updated, type, payload);
  return detail(tx, updated);
}

@Injectable()
export class SeriesAdminService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly marketAdmin: MarketAdminService,
  ) {}

  async list(): Promise<SeriesList> {
    const rows = await this.db
      .select()
      .from(series)
      .orderBy(desc(series.updatedAt), asc(series.id));
    return { series: rows.map(summary) };
  }

  get(id: string): Promise<SeriesDetail> {
    return this.db.transaction(
      async (tx) => {
        const [row] = await tx.select().from(series).where(eq(series.id, id));
        if (!row) throw missing('Series');
        return detail(tx, row);
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  create(adminId: string, body: WithoutExpectedAccount<CreateSeriesBody>): Promise<SeriesDetail> {
    return this.db.transaction(async (tx) => {
      await requireAdmin(tx, adminId);
      const { rule, ideaId, ...fields } = body;
      const fromIdea = ideaId ? await lockSeriesIdea(tx, ideaId) : null;
      if (fromIdea) {
        if (
          fromIdea.idea.suggestion.categoryId !== fields.categoryId ||
          (fromIdea.categoryId !== null && fromIdea.categoryId !== fields.categoryId)
        )
          throw fieldError('categoryId', 'Use the suggested category', 'category mismatch');
        if (fromIdea.themeId !== null && fromIdea.themeId !== fields.themeId)
          throw fieldError('themeId', 'Use the requested theme', 'theme mismatch');
      }
      await checkReferences(tx, fields, rule);
      const [theme] = await tx
        .select({ id: themes.id })
        .from(themes)
        .where(eq(themes.id, fields.themeId));
      if (!theme) throw missing('Theme');
      const now = await clockTimestamp(tx);
      const [row] = await tx
        .insert(series)
        .values({
          ...fields,
          createdBy: adminId,
          updatedBy: adminId,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      if (!row) throw new AppError('INTERNAL');
      await tx.insert(versions).values({
        seriesId: row.id,
        version: row.ruleVersion,
        rule,
        createdBy: adminId,
        createdAt: now,
      });
      if (fromIdea) {
        await tx
          .update(seriesIdeas)
          .set({ seriesId: row.id, decidedBy: adminId })
          .where(eq(seriesIdeas.id, fromIdea.idea.id));
      }
      await audit(tx, row, 'series_create', {
        after: summary(row),
        ...(fromIdea ? { ideaId: fromIdea.idea.id, planId: fromIdea.idea.planId } : {}),
      });
      return detail(tx, row);
    });
  }

  changeState(adminId: string, id: string, body: StateChange): Promise<SeriesDetail> {
    return this.db.transaction(async (tx) => {
      const row = await lockSeries(tx, id, body.expectedRevision);
      await requireAdmin(tx, adminId);
      let state: SeriesState;
      if (body.action === 'activate') {
        if (row.state !== 'draft' && row.state !== 'paused') throw conflict('Already active');
        await checkReferences(tx, row, await ruleOf(tx, row));
        const periods = await tx.select().from(occurrences).where(eq(occurrences.seriesId, row.id));
        const pending = periods.filter((period) => period.marketId === null);
        // Historical occurrences already have a market. Their schedules cannot be
        // re-confirmed here and must not block a later resume.
        if (pending.length || !periods.length) await checkSchedules(tx, row, pending);
        state = 'active';
      } else if (body.action === 'pause') {
        if (row.state !== 'active') throw conflict('Only an active series can pause');
        state = 'paused';
      } else {
        await ensureReviewsComplete(tx, row);
        const [waiting] = await tx
          .select({ id: occurrences.id })
          .from(occurrences)
          .where(and(eq(occurrences.seriesId, row.id), isNotNull(occurrences.calendarChange)))
          .limit(1);
        if (waiting) throw conflict('Review the calendar changes first');
        state = 'ended';
      }
      return finish(
        tx,
        adminId,
        row,
        'series_state',
        {
          ...body,
          before: row.state,
          after: state,
        },
        { state },
      );
    });
  }

  saveOccurrence(
    adminId: string,
    id: string,
    body: WithoutExpectedAccount<AddSeriesOccurrenceBody>,
    occurrenceId?: string,
  ): Promise<SeriesDetail> {
    return this.db.transaction(async (tx) => {
      const row = await lockSeries(tx, id, body.expectedRevision);
      await requireAdmin(tx, adminId);
      const current = occurrenceId ? await occurrenceOf(tx, row, occurrenceId) : null;
      if (current?.marketId) throw conflict('The occurrence already has a draft');
      // When a flagged event is replaced, lock both in ID order. The scan's
      // revision and the one the admin last saw can be different.
      const flagged = current?.calendarChange;
      const replacing = flagged && flagged.eventId !== body.calendarEventId;
      const events = await calendars(
        tx,
        row,
        replacing ? [flagged.eventId, body.calendarEventId] : [body.calendarEventId],
      );
      const event = events.get(body.calendarEventId);
      const original = replacing ? events.get(flagged.eventId) : undefined;
      if (
        replacing &&
        (!original ||
          !body.expectedReplacedEventUpdatedAt ||
          original.updatedAt.getTime() !== Date.parse(body.expectedReplacedEventUpdatedAt))
      )
        throw conflict('The replaced event changed. Review both schedules again');
      if (!replacing && body.expectedReplacedEventUpdatedAt !== undefined)
        throw conflict('There is no pending event replacement');
      if (!event) throw missing('Calendar event');
      if (event.updatedAt.getTime() !== Date.parse(body.expectedCalendarUpdatedAt))
        throw conflict('The calendar event changed. Confirm the schedule again');
      if (!event.valid)
        throw fieldError(
          'calendarEventId',
          'Check the event, category and source',
          'incompatible event',
        );
      const now = strictlyAfter(await clockTimestamp(tx), row.updatedAt);
      const fields = {
        calendarEventId: body.calendarEventId,
        calendarUpdatedAt: event.updatedAt,
        calendarChange: null,
        reviewedCalendarAt: null,
        targetStart: body.targetStart,
        targetEnd: body.targetEnd,
        scheduledOpenAt: new Date(body.scheduledOpenAt),
        closeAt: new Date(body.closeAt),
        eventDeadline: new Date(body.eventDeadline),
        scheduledAnnouncementAt:
          body.scheduledAnnouncementAt === null ? null : new Date(body.scheduledAnnouncementAt),
        scheduledJudgementAt: new Date(body.scheduledJudgementAt),
        ...NO_FAILURE,
        updatedAt: now,
      };
      if (fields.closeAt <= now) throw conflict('Trading would already be closed');
      let saved: Occurrence | undefined;
      try {
        [saved] = current
          ? await tx
              .update(occurrences)
              .set(fields)
              .where(eq(occurrences.id, current.id))
              .returning()
          : await tx
              .insert(occurrences)
              .values({
                ...fields,
                seriesId: row.id,
                ruleVersion: row.ruleVersion,
                createdBy: adminId,
                createdAt: now,
              })
              .returning();
      } catch (error) {
        if (isPgError(error, PG_UNIQUE_VIOLATION, 'series_occurrence_period_unique'))
          throw conflict('The series already includes that period');
        throw error;
      }
      if (!saved) throw missing('Series occurrence');
      return finish(tx, adminId, row, 'series_occurrence', {
        occurrenceId: saved.id,
        before: current ? schedule(current) : null,
        reviewedChange: flagged ? (original ?? event).change : null,
        flaggedAtRevision: current?.calendarChange?.eventUpdatedAt ?? null,
        after: schedule(saved),
      });
    });
  }

  createDraft(
    adminId: string,
    id: string,
    occurrenceId: string,
    expectedRevision: number,
  ): Promise<SeriesDetail> {
    return this.db.transaction(async (tx) => {
      const row = await lockSeries(tx, id, expectedRevision);
      await requireAdmin(tx, adminId);
      if (row.state !== 'active') throw conflict('Activate the series first');
      const period = await occurrenceOf(tx, row, occurrenceId);
      if (period.marketId !== null) throw conflict('The occurrence already has a draft');
      const rule = await ruleOf(tx, row, period.ruleVersion);
      await checkReferences(tx, row, rule);
      await checkSchedules(tx, row, [period]);
      // No fetch on a series write. An empty probe map flags every unverified URL.
      const body = render(rule, row, period);
      const draft = await this.marketAdmin.createIn(tx, adminId, body, new Map());
      const now = strictlyAfter(await clockTimestamp(tx), row.updatedAt);
      await tx
        .update(occurrences)
        .set({ marketId: draft.id, ...NO_FAILURE, updatedAt: now })
        .where(eq(occurrences.id, period.id));
      // The new market isn't visible to another theme writer until this transaction commits.
      const link = { themeId: row.themeId, marketId: draft.id };
      await tx.insert(themeMarkets).values({ ...link, createdBy: adminId, createdAt: now });
      await tx.insert(adminActions).values({
        adminId,
        type: 'theme_market_link',
        targetType: 'theme',
        targetId: row.themeId,
        payload: link,
        createdAt: now,
      });
      return finish(tx, adminId, row, 'series_draft', {
        occurrenceId: period.id,
        marketId: draft.id,
        ruleVersion: period.ruleVersion,
      });
    });
  }

  updateRule(
    adminId: string,
    id: string,
    body: WithoutExpectedAccount<UpdateSeriesRuleBody>,
  ): Promise<SeriesDetail> {
    return this.db.transaction(async (tx) => {
      const row = await lockSeries(tx, id, body.expectedRevision);
      await ensureReviewsComplete(tx, row);
      // A scheduled market can return to draft while we wait for another row.
      // Lock it too, then decide eligibility from the locked versions.
      const candidates = await tx
        .select({ id: markets.id, status: markets.status })
        .from(occurrences)
        .innerJoin(markets, eq(markets.id, occurrences.marketId))
        .where(
          and(
            eq(occurrences.seriesId, row.id),
            inArray(markets.status, ['draft', 'review', 'scheduled']),
          ),
        )
        .orderBy(asc(markets.id))
        .for('share', { of: markets });
      const drafts = candidates.filter(({ status }) => status === 'draft' || status === 'review');
      await requireAdmin(tx, adminId);
      await checkReferences(tx, row, body.rule);
      if (isDeepStrictEqual(await ruleOf(tx, row), body.rule))
        throw conflict('The rule is unchanged');
      const next = row.ruleVersion + 1;
      const now = strictlyAfter(await clockTimestamp(tx), row.updatedAt);
      await tx.insert(versions).values({
        seriesId: row.id,
        version: next,
        rule: body.rule,
        createdBy: adminId,
        createdAt: now,
      });
      await tx
        .update(occurrences)
        .set({ ruleVersion: next, ...NO_FAILURE, updatedAt: now })
        .where(and(eq(occurrences.seriesId, row.id), isNull(occurrences.marketId)));
      if (drafts.length) {
        await tx
          .update(occurrences)
          .set({
            pendingRuleVersion: next,
            pendingContentVersion: markets.contentVersion,
            updatedAt: now,
          })
          .from(markets)
          .where(
            and(
              eq(occurrences.marketId, markets.id),
              inArray(
                markets.id,
                drafts.map((draft) => draft.id),
              ),
            ),
          );
      }
      return finish(
        tx,
        adminId,
        row,
        'series_rule',
        {
          before: row.ruleVersion,
          after: next,
          pending: drafts.length,
        },
        { ruleVersion: next },
      );
    });
  }

  reviewCalendar(
    adminId: string,
    id: string,
    occurrenceId: string,
    body: WithoutExpectedAccount<ReviewSeriesCalendarBody>,
  ): Promise<SeriesDetail> {
    return this.db.transaction(async (tx) => {
      const row = await lockSeries(tx, id, body.expectedRevision);
      await requireAdmin(tx, adminId);
      const period = await occurrenceOf(tx, row, occurrenceId);
      const change = period.calendarChange;
      const event = (await calendars(tx, row, [period.calendarEventId])).get(
        period.calendarEventId,
      );
      if (
        !change ||
        change.eventId !== period.calendarEventId ||
        !event ||
        event.updatedAt.getTime() !== Date.parse(body.expectedCalendarUpdatedAt)
      )
        throw conflict('The calendar revision no longer matches the review');
      // An acknowledgement cannot authorize generation from a stale
      // schedule. Only saveOccurrence confirms new dates.
      await tx
        .update(occurrences)
        .set({
          calendarChange: null,
          reviewedCalendarAt: event.updatedAt,
          updatedAt: strictlyAfter(await clockTimestamp(tx), row.updatedAt),
        })
        .where(eq(occurrences.id, period.id));
      return finish(tx, adminId, row, 'series_calendar_review', {
        occurrenceId,
        marketId: period.marketId,
        change: event.change,
        flaggedAtRevision: change.eventUpdatedAt,
        reason: body.reason,
      });
    });
  }

  reviewChange(
    adminId: string,
    id: string,
    occurrenceId: string,
    body: WithoutExpectedAccount<ReviewSeriesChangeBody>,
  ): Promise<SeriesDetail> {
    return this.db.transaction(async (tx) => {
      const row = await lockSeries(tx, id, body.expectedRevision);
      const period = await occurrenceOf(tx, row, occurrenceId);
      const { marketId, pendingRuleVersion, pendingContentVersion } = period;
      if (
        !marketId ||
        pendingRuleVersion === null ||
        pendingContentVersion !== body.expectedContentVersion
      )
        throw conflict('The pending change does not match this review');
      if (body.action === 'apply') await lockMarket(tx, marketId);
      await requireAdmin(tx, adminId);
      const apply = body.action === 'apply';
      if (apply) {
        const original = await ruleOf(tx, row, period.ruleVersion);
        const proposed = await ruleOf(tx, row, pendingRuleVersion);
        await checkReferences(tx, row, proposed);
        await this.marketAdmin.applySeriesRuleIn(
          tx,
          adminId,
          marketId,
          pendingContentVersion,
          render(original, row, period),
          render(proposed, row, period),
          body.reason,
        );
      }
      // A rejection can clear even a stale proposal. It never changes the market.
      const after = apply ? pendingRuleVersion : period.ruleVersion;
      await tx
        .update(occurrences)
        .set({
          ruleVersion: after,
          pendingRuleVersion: null,
          pendingContentVersion: null,
          updatedAt: strictlyAfter(await clockTimestamp(tx), row.updatedAt),
        })
        .where(eq(occurrences.id, period.id));
      return finish(tx, adminId, row, 'series_change_review', {
        occurrenceId: period.id,
        marketId,
        action: body.action,
        reason: body.reason,
        before: period.ruleVersion,
        after,
        pendingRuleVersion,
        pendingContentVersion,
      });
    });
  }
}
