import {
  koreanDateAt,
  MARKET_REVIEW_APPROVAL_KIND,
  MARKET_REVIEW_REQUEST_REASON,
  type SeriesRule,
  type SeriesState,
} from '@buddha/shared';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureAutomationAccount } from './account-types.js';
import { readOperationsCounts } from './admin-alerts.js';
import { readDraftReviews } from './draft-review-queue.js';
import { transitionMarket } from './market-transitions.js';
import {
  adminActions,
  adminAlertDeliveries,
  adminAlerts,
  allowedSources,
  approvalRequests,
  calendarEventAdmins,
  calendarEventSources,
  calendarEvents,
  categories,
  claudeRuns,
  draftReviews,
  marketEvents,
  markets,
  marketSources,
  marketTags,
  marketValidationRuns,
  series,
  seriesOccurrences as periods,
  seriesRuleVersions,
  seriesScheduleResults as results,
  seriesScheduleRuns as runs,
  tags,
} from './schema/index.js';
import { runSeriesSchedule } from './series-schedule.js';
import { createCategory, createTheme, createUser } from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { waitForLockWaiter } from './test/wait.js';
import { clockTimestamp, lockMarket } from './tx-helpers.js';

type Tx = Parameters<Parameters<TestDb['db']['transaction']>[0]>[0];

const DAY = 86_400_000;
const WEEK = 7 * DAY;
// A delayed delivery of yesterday's slot. Even a scan just before today's 08:00
// must use the scheduled window, while checking the actual close against DB time.
const slot = new Date(Date.parse(koreanDateAt(Date.now()) + 'T08:00:00+09:00') - DAY);
const at = (offset: number) => new Date(slot.getTime() + offset);
const rule: SeriesRule = {
  title: '{start}부터 {end}까지 기준금리가 내려갈까?',
  description: '{end} 회의의 기준금리 결정을 묻습니다.',
  backgroundLinks: ['https://news.example.com/rate'],
  yesExplanation: '{end}까지 금리를 내리면 YES입니다.',
  noExplanation: '{end}까지 금리를 내리지 않으면 NO입니다.',
  yesCondition: '{start} 이후 인하 결정이 있으면 YES',
  noCondition: '{end}까지 인하 결정이 없으면 NO',
  primarySource: { name: '한국은행', url: 'https://www.example.org/rate' },
  fallbackSources: [{ name: '정책 브리핑', url: 'https://www.example.org/briefing' }],
  fallbackCondition: '{end}까지 1차 출처를 열 수 없을 때',
  judgementAsOf: '{end} 첫 공식 발표 기준',
  longDelayDays: 14,
  delayHandling: '{end} 이후 발표가 미뤄지면 새 일정까지 기다립니다.',
  tags: ['금리', 'BOK'],
};

describe.skipIf(!hasTestDb())('daily series schedule (#448)', () => {
  let t: TestDb;
  let admin: string;
  let categoryId: number;
  let themeId: string;
  let sourceId: number;
  let event: typeof calendarEvents.$inferSelect;

  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
    admin = (await createUser(t.db, { role: 'admin' })).user.id;
    categoryId = (
      await createCategory(t.db, { slug: 'economy', nameKo: '경제', autoGenerationAllowed: true })
    ).id;
    themeId = (await createTheme(t.db, { createdBy: admin })).id;
    const [source] = await t.db
      .insert(allowedSources)
      .values({
        name: rule.primarySource.name,
        domain: 'example.org',
        categoryId,
        kind: 'official',
        expectedIntervalMinutes: 60,
        enabled: false,
      })
      .returning();
    sourceId = source!.id;
    event = await t.db.transaction(async (tx) => {
      const [saved] = await tx
        .insert(calendarEvents)
        .values({
          title: '기준금리 발표',
          categoryId,
          respondFrom: at(-DAY),
          startsAt: at(13 * DAY),
          endsAt: at(14 * DAY),
          updatedBy: admin,
        })
        .returning();
      await tx.insert(calendarEventAdmins).values({ eventId: saved!.id, adminId: admin });
      await tx.insert(calendarEventSources).values({ eventId: saved!.id, sourceId });
      return saved!;
    });
  });

  async function template(state: SeriesState = 'active', value = rule) {
    const [row] = await t.db
      .insert(series)
      .values({
        name: '기준금리 발표',
        categoryId,
        themeId,
        sourceId,
        state,
        createdBy: admin,
        updatedBy: admin,
      })
      .returning();
    await t.db.insert(seriesRuleVersions).values({
      seriesId: row!.id,
      version: 1,
      rule: value,
      createdBy: admin,
    });
    return row!;
  }

  async function occurrence(seriesId: string, offset = 0, index = 0) {
    const [period] = await t.db
      .insert(periods)
      .values({
        seriesId,
        ruleVersion: 1,
        calendarEventId: event.id,
        calendarUpdatedAt: event.updatedAt,
        targetStart: koreanDateAt(at((7 + index) * DAY)),
        targetEnd: koreanDateAt(at((8 + index) * DAY)),
        scheduledOpenAt: at(offset),
        closeAt: at(11 * DAY),
        eventDeadline: at(12 * DAY),
        scheduledAnnouncementAt: at(13 * DAY),
        scheduledJudgementAt: at(14 * DAY),
        createdBy: admin,
      })
      .returning();
    return period!;
  }

  /** The draft submitted for its review, as ApprovalService.request writes it. */
  async function submit(tx: Tx, marketId: string) {
    await lockMarket(tx, marketId);
    const [draft] = await tx.select().from(markets).where(eq(markets.id, marketId)).for('update');
    const at = await clockTimestamp(tx);
    const [request] = await tx
      .insert(approvalRequests)
      .values({
        kind: MARKET_REVIEW_APPROVAL_KIND,
        targetType: 'market',
        targetId: marketId,
        payload: { title: draft!.title },
        requestedBy: admin,
        requestReason: MARKET_REVIEW_REQUEST_REASON,
        requestedAt: at,
      })
      .returning();
    const approvalId = request!.id;
    await transitionMarket(tx, {
      marketId,
      from: 'draft',
      to: 'review',
      type: 'submitted',
      actorId: admin,
      at,
      payload: { approvalId },
    });
    return { at, approvalId };
  }

  async function readPeriod(id: string) {
    const [row] = await t.db.select().from(periods).where(eq(periods.id, id));
    return row!;
  }

  it('uses the half-open seven-day window and serializes competing scans and a retry', async () => {
    await ensureAutomationAccount(t.db);
    const active = await template();
    const before = await occurrence(active.id, -1);
    const start = await occurrence(active.id, 0, 1);
    const last = await occurrence(active.id, WEEK - 1, 2);
    const end = await occurrence(active.id, WEEK, 3);
    await Promise.all([runSeriesSchedule(t.db, slot), runSeriesSchedule(t.db, slot)]);
    await runSeriesSchedule(t.db, slot);
    expect((await readPeriod(before.id)).marketId).toBeNull();
    expect((await readPeriod(end.id)).marketId).toBeNull();
    const receipts = await t.db.select().from(results);
    expect(receipts.map((row) => row.occurrenceId).sort()).toEqual([start.id, last.id].sort());
    for (const receipt of receipts) {
      expect(receipt.marketId).toBeTruthy();
      expect((await readPeriod(receipt.occurrenceId)).marketId).toBe(receipt.marketId);
    }
    expect(await t.db.select().from(markets)).toHaveLength(2);
    expect(await t.db.select().from(series)).toMatchObject([{ revision: 3, updatedBy: admin }]);
    const invocations = await t.db.select().from(runs);
    expect(invocations).toHaveLength(3);
    expect(
      invocations.every(
        (r) => r.finishedAt && r.failed === 0 && r.scheduledAt.getTime() === slot.getTime(),
      ),
    ).toBe(true);
    // A round that already has its draft is not a skipped one.
    expect(invocations.reduce((sum, r) => sum + r.skipped, 0)).toBe(0);
  });

  it('creates only the automation author’s private draft, template tags, source, creation event and local validation', async () => {
    const actor = await ensureAutomationAccount(t.db);
    const row = await template();
    const period = await occurrence(row.id);
    await runSeriesSchedule(t.db, slot);
    const id = (await readPeriod(period.id)).marketId!;
    const [draft] = await t.db.select().from(markets);
    expect(draft).toMatchObject({
      id,
      createdBy: actor.id,
      categoryId,
      status: 'draft',
      openAt: null,
      assignedAdminId: null,
      contentVersion: 1,
      title: `${period.targetStart}부터 ${period.targetEnd}까지 기준금리가 내려갈까?`,
      yesCondition: `${period.targetStart} 이후 인하 결정이 있으면 YES`,
      noCondition: `${period.targetEnd}까지 인하 결정이 없으면 NO`,
      description: `${period.targetEnd} 회의의 기준금리 결정을 묻습니다.`,
      backgroundLinks: rule.backgroundLinks,
      yesExplanation: `${period.targetEnd}까지 금리를 내리면 YES입니다.`,
      noExplanation: `${period.targetEnd}까지 금리를 내리지 않으면 NO입니다.`,
      fallbackCondition: `${period.targetEnd}까지 1차 출처를 열 수 없을 때`,
      judgementAsOf: `${period.targetEnd} 첫 공식 발표 기준`,
      longDelayDays: 14,
      delayHandling: `${period.targetEnd} 이후 발표가 미뤄지면 새 일정까지 기다립니다.`,
      scheduledOpenAt: slot,
      closeAt: period.closeAt,
      eventDeadline: period.eventDeadline,
      scheduledAnnouncementAt: period.scheduledAnnouncementAt,
      scheduledJudgementAt: period.scheduledJudgementAt,
      judgementTimeZone: 'Asia/Seoul',
    });
    expect(await t.db.select().from(marketEvents)).toMatchObject([
      {
        id: draft!.statusEventId,
        actorId: actor.id,
        marketId: id,
        type: 'created',
        toStatus: 'draft',
        payload: { seriesId: row.id, occurrenceId: period.id, ruleVersion: 1, tags: rule.tags },
      },
    ]);
    expect(
      await t.db.select().from(marketSources).orderBy(asc(marketSources.priority)),
    ).toMatchObject([
      { marketId: id, priority: 0, ...rule.primarySource },
      { marketId: id, priority: 1, ...rule.fallbackSources[0] },
    ]);
    const linked = await t.db
      .select({ name: tags.name })
      .from(marketTags)
      .innerJoin(tags, eq(tags.id, marketTags.tagId))
      .where(eq(marketTags.marketId, id))
      .orderBy(asc(marketTags.position));
    expect(linked.map(({ name }) => name)).toEqual(rule.tags);
    const [receipt] = await t.db.select().from(results);
    expect(receipt).toMatchObject({ occurrenceId: period.id, marketId: id, calendarChange: null });
    expect(receipt!.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ check: 'timeOrder', passed: true }),
        // The template carries every text and source. Only the admin's own choices are left.
        expect.objectContaining({
          check: 'requiredItems',
          passed: false,
          details: ['priceProtection', 'liquidity', 'assignedAdmin'],
        }),
        expect.objectContaining({
          check: 'sourceUnreachable',
          passed: false,
          details: ['primarySource', 'fallbackSources.0'],
        }),
      ]),
    );
    expect(await t.db.select().from(marketValidationRuns)).toEqual([]);
    expect(await t.db.select().from(adminActions)).toEqual([]);
    expect(await t.db.select().from(approvalRequests)).toEqual([]);
    expect(await t.db.select().from(claudeRuns)).toEqual([]);
    // It waits in the regular review queue without an alert of its own.
    expect(await t.db.select().from(draftReviews)).toMatchObject([
      { marketId: id, runId: null, urgentAt: null, reviewerId: null },
    ]);
    expect(await readDraftReviews(t.db, { queue: 'general', offset: 0 })).toMatchObject({
      reviews: [
        {
          marketId: id,
          urgent: false,
          origin: { kind: 'series', id: row.id, title: row.name },
        },
      ],
    });
    expect(await t.db.select().from(adminAlertDeliveries)).toEqual([]);
  });

  it('proposes a revised calendar once on both linked and unlinked occurrences without editing the market or confirmed schedule', async () => {
    await ensureAutomationAccount(t.db);
    const row = await template();
    const linked = await occurrence(row.id);
    await runSeriesSchedule(t.db, slot);
    const before = await readPeriod(linked.id);
    const unlinked = await occurrence(row.id, 2 * DAY, 1);
    const marketRows = await t.db.select().from(markets);
    const updatedAt = new Date(event.updatedAt.getTime() + 1_000);
    await t.db
      .update(calendarEvents)
      .set({
        title: '발표 시각 변경',
        startsAt: at(13 * DAY + 3_600_000),
        updatedAt,
      })
      .where(eq(calendarEvents.id, event.id));
    // The linked market's scheduled open now precedes the new slot.
    await runSeriesSchedule(t.db, at(DAY));
    await runSeriesSchedule(t.db, at(DAY));
    for (const period of [before, unlinked]) {
      const current = await readPeriod(period.id);
      expect(current).toMatchObject({
        marketId: period.marketId,
        scheduledOpenAt: period.scheduledOpenAt,
        scheduledAnnouncementAt: period.scheduledAnnouncementAt,
        calendarUpdatedAt: event.updatedAt,
        calendarChange: {
          eventId: event.id,
          title: '발표 시각 변경',
          eventUpdatedAt: updatedAt.toISOString(),
          startsAt: at(13 * DAY + 3_600_000).toISOString(),
          compatible: true,
          cancelled: false,
        },
      });
    }
    expect(await t.db.select().from(markets)).toEqual(marketRows);
    expect(
      await t.db.select().from(results).where(eq(results.calendarUpdatedAt, updatedAt)),
    ).toHaveLength(2);
    await t.db
      .update(periods)
      .set({ calendarChange: null, reviewedCalendarAt: updatedAt })
      .where(eq(periods.id, linked.id));
    await runSeriesSchedule(t.db, at(DAY));
    expect((await readPeriod(linked.id)).calendarChange).toBeNull();
    expect(await t.db.select().from(results)).toHaveLength(3);
  });

  it('counts a draft submitted during the count once, as the draft or as the review', async () => {
    await ensureAutomationAccount(t.db);
    const period = await occurrence((await template()).id);
    await runSeriesSchedule(t.db, slot);
    const marketId = (await readPeriod(period.id)).marketId!;
    let counted: ReturnType<typeof readOperationsCounts> | undefined;
    await t.db.transaction(async (tx) => {
      // The count of the submitted reviews waits here until the submission has committed.
      await tx.execute(sql`LOCK TABLE approval_requests IN ACCESS EXCLUSIVE MODE`);
      await submit(tx, marketId);
      counted = readOperationsCounts(t.db);
      await waitForLockWaiter(t.db.$client, 'the count behind the submission');
    });
    expect(await counted).toEqual({ drafts: 0, reviews: 1 });
  });

  it('never regenerates a linked draft after a real review rejection', async () => {
    await ensureAutomationAccount(t.db);
    const period = await occurrence((await template()).id);
    await runSeriesSchedule(t.db, slot);
    const marketId = (await readPeriod(period.id)).marketId!;
    expect(await readOperationsCounts(t.db)).toEqual({ drafts: 1, reviews: 0 });
    await t.db.transaction(async (tx) => {
      const { at, approvalId } = await submit(tx, marketId);
      expect(await readOperationsCounts(tx)).toEqual({ drafts: 0, reviews: 1 });
      const decidedAt = new Date(at.getTime() + 1);
      await tx
        .update(approvalRequests)
        .set({
          status: 'rejected',
          decidedAt,
          decidedBy: admin,
          decisionReason: '자료 보완 필요',
        })
        .where(eq(approvalRequests.id, approvalId));
      await transitionMarket(tx, {
        marketId,
        from: 'review',
        to: 'draft',
        type: 'rejected',
        actorId: admin,
        payload: { approvalId, reason: '자료 보완 필요' },
        at: decidedAt,
      });
    });
    const rejected = await t.db.select().from(markets);
    expect(await readOperationsCounts(t.db)).toEqual({ drafts: 0, reviews: 0 });
    await runSeriesSchedule(t.db, slot);
    expect(await t.db.select().from(markets)).toEqual(rejected);
    expect((await readPeriod(period.id)).marketId).toBe(marketId);
    expect(await t.db.select().from(results)).toHaveLength(1);
    expect(await t.db.select().from(marketEvents)).toHaveLength(3);
  });

  it('ignores draft, paused and ended series and blocks sports text and an off-domain source', async () => {
    await ensureAutomationAccount(t.db);
    for (const state of ['draft', 'paused', 'ended'] as const)
      await occurrence((await template(state)).id);
    await occurrence(
      (await template('active', { ...rule, title: '{end}까지 축구 월드컵에서 승리할까?' })).id,
    );
    await occurrence(
      (
        await template('active', {
          ...rule,
          primarySource: { ...rule.primarySource, url: 'https://other.example.net/rate' },
        })
      ).id,
    );
    await runSeriesSchedule(t.db, slot);
    expect(await t.db.select().from(runs)).toMatchObject([{ skipped: 2, failed: 0 }]);
    const failures = (await t.db.select().from(periods)).map((period) => period.draftFailure);
    expect(failures.sort()).toEqual(['source_changed', 'sports', null, null, null].sort());
    expect(await t.db.select().from(markets)).toEqual([]);
    expect(await t.db.select().from(results)).toEqual([]);
  });

  it('fails closed without a configured author or an enabled category', async () => {
    await occurrence((await template()).id);
    await runSeriesSchedule(t.db, slot);
    await ensureAutomationAccount(t.db);
    await t.db
      .update(categories)
      .set({ autoGenerationAllowed: false })
      .where(eq(categories.id, categoryId));
    await runSeriesSchedule(t.db, slot);
    expect(await t.db.select().from(runs)).toMatchObject([
      { skipped: 1, failed: 0 },
      { skipped: 1, failed: 0 },
    ]);
    expect(await t.db.select().from(markets)).toEqual([]);
    expect(await t.db.select().from(results)).toEqual([]);
  });

  it('keeps why a round has no draft and alerts once for each reason', async () => {
    const row = await template();
    const period = await occurrence(row.id, 2 * DAY);
    const alerts = async () =>
      (await t.db.select().from(adminAlerts).orderBy(asc(adminAlerts.createdAt))).map(
        ({ type, params }) => ({ type, params }),
      );
    const failed = (reason: string) => ({
      type: 'generation_failed',
      params: { kind: 'series', reason, seriesId: row.id },
    });
    await runSeriesSchedule(t.db, slot);
    const first = await readPeriod(period.id);
    expect(first).toMatchObject({ marketId: null, draftFailure: 'no_automation_account' });
    expect(first.draftFailedAt).toBeInstanceOf(Date);
    // The same reason the next morning and on a redelivery.
    await runSeriesSchedule(t.db, at(DAY));
    await runSeriesSchedule(t.db, at(DAY));
    expect(await alerts()).toEqual([failed('no_automation_account')]);
    await ensureAutomationAccount(t.db);
    await t.db
      .update(categories)
      .set({ autoGenerationAllowed: false })
      .where(eq(categories.id, categoryId));
    await runSeriesSchedule(t.db, at(DAY));
    expect(await alerts()).toEqual([
      failed('no_automation_account'),
      failed('category_not_allowed'),
    ]);
    await t.db
      .update(categories)
      .set({ autoGenerationAllowed: true })
      .where(eq(categories.id, categoryId));
    await runSeriesSchedule(t.db, at(DAY));
    expect(await readPeriod(period.id)).toMatchObject({
      marketId: expect.any(String) as string,
      draftFailure: null,
      draftFailedAt: null,
    });
    expect(await alerts()).toHaveLength(2);
  });

  it('names a changed calendar for a round without a draft and says nothing for an unchanged one', async () => {
    await ensureAutomationAccount(t.db);
    const row = await template();
    const linked = await occurrence(row.id);
    await runSeriesSchedule(t.db, slot);
    const waiting = await occurrence(row.id, 2 * DAY, 1);
    await t.db
      .update(calendarEvents)
      .set({ title: '발표 시각 변경', updatedAt: new Date(event.updatedAt.getTime() + 1_000) })
      .where(eq(calendarEvents.id, event.id));
    await runSeriesSchedule(t.db, at(DAY));
    await runSeriesSchedule(t.db, at(DAY));
    expect((await readPeriod(linked.id)).draftFailure).toBeNull();
    expect((await readPeriod(waiting.id)).draftFailure).toBe('calendar_changed');
    expect(await t.db.select().from(adminAlerts)).toMatchObject([
      { params: { kind: 'series', reason: 'calendar_changed', seriesId: row.id } },
    ]);
  });

  it('rolls back a draft whose receipt failed, finishes the next occurrence, and retries only the missing result', async () => {
    await ensureAutomationAccount(t.db);
    const row = await template();
    const first = await occurrence(row.id);
    const next = await occurrence(row.id, DAY, 1);
    // The receipt follows the market, tags, source and event in the same transaction.
    // Refuse this occurrence's receipt only. The fixture id is a DB-generated UUID.
    await t.asOwner(`ALTER TABLE series_schedule_results
      ADD CONSTRAINT test_refuse_series_receipt CHECK (occurrence_id <> '${first.id}'::uuid)`);
    try {
      await expect(runSeriesSchedule(t.db, slot)).rejects.toThrow('series_schedule_failed');
    } finally {
      await t.asOwner(
        'ALTER TABLE series_schedule_results DROP CONSTRAINT test_refuse_series_receipt',
      );
    }
    expect(await readPeriod(first.id)).toEqual({
      ...first,
      draftFailure: 'error',
      draftFailedAt: expect.any(Date) as Date,
    });
    const committed = await readPeriod(next.id);
    expect(committed.marketId).toBeTruthy();
    expect(await t.db.select().from(markets)).toMatchObject([{ id: committed.marketId }]);
    expect(await t.db.select().from(marketEvents)).toMatchObject([
      { marketId: committed.marketId },
    ]);
    expect(await t.db.select().from(marketSources)).toMatchObject([
      { marketId: committed.marketId },
      { marketId: committed.marketId },
    ]);
    expect(await t.db.select().from(marketTags)).toHaveLength(rule.tags.length);
    expect(await t.db.select().from(results)).toMatchObject([{ occurrenceId: next.id }]);
    expect(await t.db.select().from(series)).toMatchObject([{ revision: 2 }]);
    const partial = await t.db.select().from(runs);
    expect(partial).toMatchObject([{ failed: 1, skipped: 0 }]);
    expect(partial[0]!.finishedAt).toBeInstanceOf(Date);

    await runSeriesSchedule(t.db, slot);
    expect((await readPeriod(first.id)).marketId).toBeTruthy();
    expect(await readPeriod(next.id)).toEqual(committed);
    expect(await t.db.select().from(markets)).toHaveLength(2);
    expect(await t.db.select().from(results)).toHaveLength(2);
    expect(await t.db.select().from(series)).toMatchObject([{ revision: 3 }]);
    const retry = await t.db.select().from(runs).where(eq(runs.failed, 0));
    expect(retry).toMatchObject([{ skipped: 0 }]);
    expect(retry[0]!.finishedAt).toBeInstanceOf(Date);
  });

  it('refuses an invalid scheduled instant before recording any run', async () => {
    for (const time of [new Date(NaN), at(-1), at(1), at(3_600_000)]) {
      await expect(runSeriesSchedule(t.db, time)).rejects.toThrow('invalid_series_slot');
    }
    expect(await t.db.select().from(runs)).toEqual([]);
  });
});
