import { randomUUID } from 'node:crypto';
import { ensureAutomationAccount, runSeriesSchedule, schema } from '@buddha/db';
import {
  completeOnboarding,
  createCategory,
  createMarketInReview,
  createScheduledMarket,
  createTheme,
  setReleaseSetting,
  setSupplyCapStandards,
  TEST_PRICE_PROTECTION_TICKS,
} from '@buddha/db/test';
import {
  PRICE_PROTECTION_TICKS_SETTING,
  draftReviewsSchema,
  seriesDetailSchema,
  seriesListSchema,
  type AdminMarket,
  type CreateSeriesBody,
  type SeriesDetail,
  type SeriesRule,
  type UpdateMarketBody,
  type WithoutExpectedAccount,
} from '@buddha/shared';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminGuard } from '../auth/admin.guard.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { hasTestInfra } from '../test/setup-env.js';
import { waitForLockWaiter } from '../test/wait.js';

const path = '/api/v1/admin/series';
const origin = 'http://localhost:3000';
const { adminActions, allowedSources, calendarEvents, markets, profiles } = schema;
const rule: SeriesRule = {
  title: '한국은행이 {start}부터 {end}까지 기준금리를 내릴까?',
  description: '{start}부터 {end}까지 열리는 금융통화위원회의 기준금리 결정을 다룹니다.',
  backgroundLinks: ['https://www.bok.or.kr/portal/history'],
  yesExplanation: '기준금리를 한 번 이상 내립니다.',
  noExplanation: '기준금리를 유지하거나 올립니다.',
  yesCondition: '{start}부터 {end}까지 한국은행이 기준금리를 내렸으면 YES',
  noCondition: '{start}부터 {end}까지 한국은행이 기준금리를 내리지 않았으면 NO',
  primarySource: { name: '한국은행', url: 'https://www.bok.or.kr/portal/main/main.do' },
  fallbackSources: [],
  fallbackCondition: '',
  judgementAsOf: '한국은행의 발표 시각을 기준으로 합니다.',
  longDelayDays: 14,
  delayHandling: '결정이 {end} 이후로 미뤄지면 무효입니다.',
  tags: ['금리'],
};
const revised: SeriesRule = {
  title: '한국은행의 {start}~{end} 기준금리 인하가 있을까?',
  description: '{start}부터 {end}까지의 기준금리 결정문을 확인합니다.',
  backgroundLinks: ['https://www.bok.or.kr/portal/history', 'https://www.bok.or.kr/portal/minutes'],
  yesExplanation: '인하 결정이 한 건 이상입니다.',
  noExplanation: '인하 결정이 없습니다.',
  yesCondition: '{start}부터 {end}까지 인하 결정이 한 건 이상이면 YES',
  noCondition: '{start}부터 {end}까지 인하 결정이 없으면 NO',
  primarySource: { name: '기준금리 공시', url: 'https://www.bok.or.kr/portal/rates' },
  fallbackSources: [{ name: '한국은행 보도자료', url: 'https://www.bok.or.kr/portal/press' }],
  fallbackCondition: '공시가 {end}까지 열리지 않으면 보도자료로 판정합니다.',
  judgementAsOf: '결정문에 적힌 의결 시각을 기준으로 합니다.',
  longDelayDays: 30,
  delayHandling: '{end}까지 결정이 없으면 무효입니다.',
  tags: ['기준금리'],
};
const activation = {
  action: 'activate',
  repeatable: true,
  sourceConfirmed: true,
  scheduleConfirmed: true,
};
const window = {
  targetStart: '2030-06-01',
  targetEnd: '2030-06-30',
  scheduledOpenAt: '2030-05-27T00:00:00.000Z',
  closeAt: '2030-06-30T14:00:00.000Z',
  eventDeadline: '2030-06-30T14:59:00.000Z',
  scheduledAnnouncementAt: '2030-07-02T01:00:00.000Z',
  scheduledJudgementAt: '2030-07-02T03:00:00.000Z',
};
const reason = '발표 일정과 판정 기준을 대조했습니다.';

describe.skipIf(!hasTestInfra)('admin series and confirmed occurrences (#446)', () => {
  let t: TestApp;
  let actor: TestUser;
  let fields: WithoutExpectedAccount<CreateSeriesBody>;
  let event: typeof calendarEvents.$inferSelect;
  const sourceProbe = vi.fn((url: string) => Promise.resolve(url !== rule.primarySource.url));

  beforeAll(async () => {
    t = await createTestApp({ sourceProbe });
  });
  afterAll(async () => {
    await t?.close();
  });

  async function grant(user: TestUser) {
    await t.db.update(profiles).set({ role: 'admin' }).where(eq(profiles.userId, user.id));
    await t.app.get(AdminGuard).invalidate(user.id);
  }

  async function calendar() {
    return t.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(calendarEvents)
        .values({
          title: '기준금리 변동 내역 발표',
          categoryId: fields.categoryId,
          respondFrom: new Date('2030-06-18T00:00:00Z'),
          startsAt: new Date('2030-07-02T00:00:00Z'),
          endsAt: new Date('2030-07-02T02:00:00Z'),
          updatedBy: actor.id,
        })
        .returning();
      await tx
        .insert(schema.calendarEventSources)
        .values({ eventId: row!.id, sourceId: fields.sourceId });
      await tx.insert(schema.calendarEventAdmins).values({ eventId: row!.id, adminId: actor.id });
      return row!;
    });
  }

  beforeEach(async () => {
    await t.reset();
    sourceProbe.mockClear();
    actor = await signUpTestUser(t);
    await grant(actor);
    await completeOnboarding(t.db, { userId: actor.id });
    await setSupplyCapStandards(t.db, { adminId: actor.id, increase: 20, decrease: 100 });
    const category = await createCategory(t.db, {
      slug: 'economy',
      nameKo: '경제',
      autoGenerationAllowed: true,
    });
    const theme = await createTheme(t.db, { createdBy: actor.id, startDate: null, endDate: null });
    const [source] = await t.db
      .insert(allowedSources)
      .values({
        name: '한국은행',
        domain: 'bok.or.kr',
        kind: 'official',
        expectedIntervalMinutes: 60,
        enabled: false,
        categoryId: category.id,
      })
      .returning();
    fields = {
      name: '월간 기준금리',
      categoryId: category.id,
      themeId: theme.id,
      sourceId: source!.id,
      rule,
    };
    event = await calendar();
  });

  function send(method: 'GET' | 'POST' | 'PUT', suffix = '', body: object = {}, user = actor) {
    return t.app.inject({
      url: path + suffix,
      method,
      headers: { origin, cookie: user.cookie },
      ...(method === 'GET' ? {} : { payload: { expectedAccountId: user.id, ...body } }),
    });
  }

  type Request = ReturnType<typeof send>;
  async function detail(request: Request, status = 201): Promise<SeriesDetail> {
    const res = await request;
    expect(res.statusCode, res.body).toBe(status);
    return seriesDetailSchema.parse(res.json<{ data: unknown }>().data);
  }
  async function conflict(request: Request) {
    const res = await request;
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toMatchObject({ error: { code: 'SERIES_CONFLICT' } });
  }
  const create = () => detail(send('POST', '', fields));
  const read = (value: SeriesDetail) => detail(send('GET', '/' + value.series.id), 200);
  const edit = ({ series }: SeriesDetail, suffix: string, body: object = {}) =>
    send(suffix === '/rule' ? 'PUT' : 'POST', '/' + series.id + suffix, {
      expectedRevision: series.revision,
      ...body,
    });
  const occurrence = (source = event) => ({
    ...window,
    calendarEventId: source.id,
    expectedCalendarUpdatedAt: source.updatedAt.toISOString(),
  });
  const confirm = ({ series, occurrences }: SeriesDetail) =>
    send('PUT', `/${series.id}/occurrences/${occurrences[0]!.id}`, {
      ...occurrence(),
      ...(occurrences[0]?.calendarChange &&
        occurrences[0].calendarChange.eventId !== event.id && {
          expectedReplacedEventUpdatedAt: occurrences[0].calendarChange.eventUpdatedAt,
        }),
      expectedRevision: series.revision,
    });
  const schedule = async () => detail(edit(await create(), '/occurrences', occurrence()));
  const activate = async () => detail(edit(await schedule(), '/state', activation));
  const draftPath = (value: SeriesDetail) => `/occurrences/${value.occurrences[0]!.id}/draft`;
  async function draft() {
    const active = await activate();
    return detail(edit(active, draftPath(active)));
  }
  const review = (value: SeriesDetail, action: 'apply' | 'reject', version?: number) => {
    const row = value.occurrences[0]!;
    return edit(value, `/occurrences/${row.id}/review`, {
      expectedContentVersion: version ?? row.pendingContentVersion,
      action,
      reason,
    });
  };
  const logs = () =>
    t.db
      .select()
      .from(adminActions)
      .where(eq(adminActions.targetType, 'series'))
      .orderBy(asc(adminActions.createdAt));
  const stored = async () => (await t.db.select().from(markets))[0]!;
  async function patchDraft(value: SeriesDetail, patch: WithoutExpectedAccount<UpdateMarketBody>) {
    const res = await t.app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/markets/' + value.occurrences[0]!.marketId!,
      headers: { origin, cookie: actor.cookie },
      payload: { expectedAccountId: actor.id, ...patch },
    });
    expect(res.statusCode, res.body).toBe(200);
    return stored();
  }
  async function tagNames(marketId: string) {
    const tags = await t.db
      .select({ name: schema.tags.name })
      .from(schema.marketTags)
      .innerJoin(schema.tags, eq(schema.tags.id, schema.marketTags.tagId))
      .where(eq(schema.marketTags.marketId, marketId));
    return tags.map(({ name }) => name);
  }

  it('requires an onboarded admin and checks the displayed account for every write', async () => {
    const other = await signUpTestUser(t);
    const id = '/' + randomUUID();
    const row = id + '/occurrences/' + randomUUID();
    const writes = [
      ['POST', '', fields],
      ['POST', id + '/state', activation],
      ['POST', id + '/occurrences', occurrence()],
      ['PUT', row, occurrence()],
      ['PUT', id + '/rule', { rule }],
      ['POST', row + '/draft', {}],
      ['POST', row + '/review', { expectedContentVersion: 1, action: 'apply', reason }],
      [
        'POST',
        row + '/calendar-review',
        { expectedCalendarUpdatedAt: event.updatedAt.toISOString(), reason },
      ],
    ] as const;
    expect((await t.app.inject({ method: 'GET', url: path })).statusCode).toBe(401);
    for (const suffix of ['', id])
      expect((await send('GET', suffix, {}, other)).statusCode).toBe(403);
    for (const [method, suffix, body] of writes) {
      const payload = suffix ? { expectedRevision: 1, ...body } : body;
      expect((await send(method, suffix, payload, other)).statusCode).toBe(403);
      const changed = await send(method, suffix, { ...payload, expectedAccountId: other.id });
      expect(changed.statusCode, changed.body).toBe(403);
      expect(changed.json()).toMatchObject({
        error: { code: 'FORBIDDEN', details: [{ path: ['expectedAccountId'] }] },
      });
    }
    await grant(other);
    expect((await send('POST', '', fields, other)).statusCode).toBe(409);
    const missing = await t.app.inject({
      method: 'POST',
      url: path,
      headers: { origin, cookie: actor.cookie },
      payload: fields,
    });
    expect(missing.statusCode).toBe(400);
    expect(await logs()).toEqual([]);
    expect(await t.db.select().from(schema.series)).toEqual([]);
  });

  it('rejects missing references and unrelated source domains without storing a partial rule', async () => {
    expect((await send('POST', '', { ...fields, themeId: randomUUID() })).statusCode).toBe(404);
    const wrong = {
      ...rule,
      primarySource: { ...rule.primarySource, url: 'https://other.go.kr/news' },
    };
    const res = await send('POST', '', { ...fields, rule: wrong });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
    expect(await t.db.select().from(schema.seriesRuleVersions)).toEqual([]);
    expect(await logs()).toEqual([]);
  });

  it('refuses a private hostname even on the registered domain', async () => {
    const [source] = await t.db
      .insert(allowedSources)
      .values({
        name: '내부 공지',
        domain: 'stats.internal',
        kind: 'official',
        expectedIntervalMinutes: 60,
        enabled: false,
      })
      .returning();
    const result = await send('POST', '', {
      ...fields,
      sourceId: source!.id,
      rule: { ...rule, primarySource: { name: '내부 자료', url: 'https://stats.internal/report' } },
    });
    expect(result.statusCode, result.body).toBe(400);
    expect(await t.db.select().from(schema.series)).toEqual([]);
  });

  it('activates only a confirmed schedule and records the three checks, pause, resume and terminal end', async () => {
    const initial = await create();
    expect(initial.series).toMatchObject({ state: 'draft', revision: 1, ruleVersion: 1 });
    expect(initial.versions).toMatchObject([{ version: 1, rule }]);
    await conflict(edit(initial, '/state', activation));
    const ready = await detail(edit(initial, '/occurrences', occurrence()));
    expect(ready.occurrences).toMatchObject([
      {
        ...window,
        calendarEventId: event.id,
        calendarUpdatedAt: event.updatedAt.toISOString(),
        ruleVersion: 1,
        marketId: null,
      },
    ]);
    await conflict(edit(ready, draftPath(ready)));
    for (const check of ['repeatable', 'sourceConfirmed', 'scheduleConfirmed']) {
      const response = await edit(ready, '/state', { ...activation, [check]: false });
      expect(response.statusCode, response.body).toBe(400);
    }
    const active = await detail(edit(ready, '/state', activation));
    expect(active.series).toMatchObject({ state: 'active', revision: 3 });
    const paused = await detail(edit(active, '/state', { action: 'pause' }));
    expect(paused.series.state).toBe('paused');
    await conflict(edit(paused, draftPath(paused)));
    const resumed = await detail(edit(paused, '/state', activation));
    const ended = await detail(edit(resumed, '/state', { action: 'end' }));
    expect(ended.series).toMatchObject({ state: 'ended', revision: 6 });
    await conflict(edit(ended, '/state', activation));
    await conflict(edit(ended, draftPath(ended)));
    expect(await read(ended)).toEqual(ended);
    const list = await send('GET');
    expect(seriesListSchema.parse(list.json<{ data: unknown }>().data).series).toEqual([
      ended.series,
    ]);
    const records = await logs();
    expect(records.map((record) => record.type)).toEqual([
      'series_create',
      'series_occurrence',
      'series_state',
      'series_state',
      'series_state',
      'series_state',
    ]);
    expect(
      records.every(
        ({ targetId, adminId }) => targetId === ended.series.id && adminId === actor.id,
      ),
    ).toBe(true);
    expect(records[2]!.payload).toMatchObject({ ...activation, revision: 3 });
    expect(records[4]!.payload).toMatchObject({ ...activation, revision: 5 });
    expect(await t.db.select().from(markets)).toEqual([]);
  });

  it('keeps one target period even with a different calendar event and rule version', async () => {
    const ready = await schedule();
    const changed = await detail(edit(ready, '/rule', { rule: revised }), 200);
    expect(changed.occurrences).toMatchObject([{ ruleVersion: 2, pendingRuleVersion: null }]);
    await conflict(edit(changed, '/occurrences', occurrence(await calendar())));
    expect(await read(changed)).toEqual(changed);
    expect(await t.db.select().from(schema.seriesOccurrences)).toHaveLength(1);
  });

  it('rechecks the captured calendar revision at activation and cancellation before drafting', async () => {
    const ready = await schedule();
    const [updated] = await t.db
      .update(calendarEvents)
      .set({
        memo: '일정 재확인 필요',
        updatedAt: sql`${calendarEvents.updatedAt} + interval '1 second'`,
      })
      .where(eq(calendarEvents.id, event.id))
      .returning();
    await conflict(edit(ready, '/state', activation));
    await conflict(confirm(ready));
    event = updated!;
    const confirmed = await detail(confirm(ready), 200);
    expect(confirmed.occurrences[0]!.id).toBe(ready.occurrences[0]!.id);
    expect(confirmed.occurrences[0]!.calendarUpdatedAt).not.toBe(
      ready.occurrences[0]!.calendarUpdatedAt,
    );
    await conflict(confirm(ready));
    const active = await detail(edit(confirmed, '/state', activation));
    await t.db
      .update(calendarEvents)
      .set({ cancelledAt: new Date() })
      .where(eq(calendarEvents.id, event.id));
    await conflict(edit(active, draftPath(active)));
    expect(await t.db.select().from(markets)).toEqual([]);
    expect((await logs()).some(({ type }) => type === 'series_draft')).toBe(false);
  });

  it('resumes without re-confirming an immutable schedule for an existing market', async () => {
    const original = await draft();
    const paused = await detail(edit(original, '/state', { action: 'pause' }));
    await t.db
      .update(calendarEvents)
      .set({ cancelledAt: new Date() })
      .where(eq(calendarEvents.id, event.id));
    const resumed = await detail(edit(paused, '/state', activation));
    expect(resumed.occurrences).toEqual(original.occurrences);
    await conflict(edit(resumed, draftPath(resumed)));
  });

  it('serializes two manual requests and creates a single unpublished draft without fetching the source', async () => {
    const active = await activate();
    const row = active.occurrences[0]!;
    const holder = await t.db.$client.connect();
    const pending: Request[] = [];
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM series WHERE id = $1 FOR UPDATE', [active.series.id]);
      for (let i = 0; i < 2; i++) pending.push(edit(active, draftPath(active)));
      await waitForLockWaiter(holder, 'both manual drafts behind the series lock', 2);
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
    const responses = await Promise.all(pending);
    expect(responses.map((res) => res.statusCode).sort()).toEqual([201, 409]);
    expect(responses.find((res) => res.statusCode === 409)!.json()).toMatchObject({
      error: { code: 'SERIES_CONFLICT' },
    });
    const current = await read(active);
    const market = await stored();
    expect(current.series.revision).toBe(4);
    expect(current.occurrences).toMatchObject([
      { id: row.id, marketId: market.id, marketStatus: 'draft' },
    ]);
    await conflict(edit(current, draftPath(current)));
    await conflict(confirm(current));
    expect(await t.db.select().from(markets)).toMatchObject([
      {
        id: market.id,
        status: 'draft',
        openAt: null,
        categoryId: fields.categoryId,
        title: '한국은행이 2030-06-01부터 2030-06-30까지 기준금리를 내릴까?',
        yesCondition: '2030-06-01부터 2030-06-30까지 한국은행이 기준금리를 내렸으면 YES',
        scheduledOpenAt: new Date(window.scheduledOpenAt),
        closeAt: new Date(window.closeAt),
      },
    ]);
    expect(await t.db.select().from(schema.marketSources)).toMatchObject([
      { marketId: market.id, priority: 0, ...rule.primarySource },
    ]);
    expect(await t.db.select().from(schema.themeMarkets)).toMatchObject([
      { themeId: fields.themeId, marketId: market.id },
    ]);
    expect((await logs()).filter(({ type }) => type === 'series_draft')).toHaveLength(1);
    expect(
      (await t.app.inject({ method: 'GET', url: '/api/v1/markets/' + market.id })).statusCode,
    ).toBe(404);
    expect(await t.db.select().from(schema.approvalRequests)).toEqual([]);
    expect(await t.db.select().from(schema.claudeRuns)).toEqual([]);
    expect(await t.db.select().from(schema.collectionRuns)).toEqual([]);
    expect(await t.db.select().from(allowedSources)).toMatchObject([{ enabled: false }]);
  });

  const slot = new Date('2030-05-26T23:00:00.000Z');
  async function reviseCalendar() {
    const [updated] = await t.db
      .update(calendarEvents)
      .set({
        startsAt: sql`${calendarEvents.startsAt}+interval '1 minute'`,
        endsAt: sql`${calendarEvents.endsAt}+interval '1 minute'`,
        updatedAt: sql`${calendarEvents.updatedAt}+interval '1 second'`,
      })
      .where(eq(calendarEvents.id, event.id))
      .returning();
    event = updated!;
  }

  it('acknowledges only the latest calendar proposal without authorizing stale times', async () => {
    await ensureAutomationAccount(t.db);
    const active = await activate();
    const original = active.occurrences[0]!;
    const path = '/occurrences/' + original.id + '/calendar-review';
    await reviseCalendar();
    await runSeriesSchedule(t.db, slot);
    const first = await read(active);
    expect(first.occurrences[0]!.calendarChange).toMatchObject({
      eventId: event.id,
      eventUpdatedAt: event.updatedAt.toISOString(),
      startsAt: event.startsAt.toISOString(),
    });
    await conflict(edit(first, '/state', { action: 'end' }));
    const old = { expectedCalendarUpdatedAt: event.updatedAt.toISOString(), reason };
    await reviseCalendar();
    await conflict(edit(first, path, old));
    await runSeriesSchedule(t.db, slot);
    const latest = await read(active);
    await conflict(edit(latest, path, old));
    const ack = { expectedCalendarUpdatedAt: event.updatedAt.toISOString(), reason };
    const reviewed = await detail(edit(latest, path, ack));
    expect(reviewed.occurrences[0]).toMatchObject({
      calendarChange: null,
      calendarUpdatedAt: original.calendarUpdatedAt,
      marketId: null,
    });
    expect((await logs()).at(-1)).toMatchObject({
      type: 'series_calendar_review',
      adminId: actor.id,
      payload: { occurrenceId: original.id, reason },
    });
    await conflict(edit(reviewed, path, ack));
    await runSeriesSchedule(t.db, slot);
    // Only the time of the last attempt moves. The round waits for a confirmed schedule.
    const waiting = await read(active);
    const { draftFailedAt } = waiting.occurrences[0]!;
    expect(waiting.occurrences[0]).toMatchObject({ draftFailure: 'calendar_changed' });
    expect(waiting).toEqual({
      ...reviewed,
      occurrences: [{ ...reviewed.occurrences[0]!, draftFailedAt }],
    });
    await conflict(edit(reviewed, draftPath(reviewed)));
    const confirmed = await detail(confirm(reviewed), 200);
    expect(confirmed.occurrences[0]).toMatchObject({ draftFailure: null, draftFailedAt: null });
    await runSeriesSchedule(t.db, slot);
    expect((await read(active)).occurrences[0]).toMatchObject({
      autoCreated: true,
      marketStatus: 'draft',
    });
  });

  it('audits the calendar version confirmed after a second edit, separately from the scan', async () => {
    const active = await activate();
    await reviseCalendar();
    await runSeriesSchedule(t.db, slot);
    const flaggedAtRevision = event.updatedAt.toISOString();
    await reviseCalendar();
    await detail(confirm(await read(active)), 200);
    expect((await logs()).at(-1)).toMatchObject({
      type: 'series_occurrence',
      payload: {
        reviewedChange: { eventUpdatedAt: event.updatedAt.toISOString() },
        flaggedAtRevision,
      },
    });
  });

  it('keeps the flagged event separate when a replacement is selected', async () => {
    const active = await activate();
    await reviseCalendar();
    await runSeriesSchedule(t.db, slot);
    const original = event;
    const stale = await read(active);
    const [cancelled] = await t.db
      .update(calendarEvents)
      .set({
        cancelledAt: new Date(),
        updatedAt: sql`date_trunc('second',${calendarEvents.updatedAt})+interval '2 seconds'`,
      })
      .where(eq(calendarEvents.id, original.id))
      .returning();
    event = await calendar();
    await conflict(confirm(stale));
    const fresh = await read(active);
    const change = fresh.occurrences[0]!.calendarChange!;
    change.eventUpdatedAt = change.eventUpdatedAt.replace('.000Z', 'Z');
    await detail(confirm(fresh), 200);
    expect((await logs()).at(-1)).toMatchObject({
      type: 'series_occurrence',
      payload: {
        reviewedChange: {
          eventId: original.id,
          eventUpdatedAt: cancelled!.updatedAt.toISOString(),
          cancelled: true,
        },
        flaggedAtRevision: original.updatedAt.toISOString(),
        after: { calendarEventId: event.id },
      },
    });
  });

  it('shows a newer event revision for review even when no scan runs while paused', async () => {
    const active = await activate();
    await reviseCalendar();
    await runSeriesSchedule(t.db, slot);
    const flagged = await read(active);
    const paused = await detail(edit(flagged, '/state', { action: 'pause' }));
    const occurrence = paused.occurrences[0]!;
    const action = '/occurrences/' + occurrence.id + '/calendar-review';
    const old = occurrence.calendarChange!.eventUpdatedAt;
    await reviseCalendar();
    await conflict(edit(paused, action, { expectedCalendarUpdatedAt: old, reason }));
    const refreshed = await read(paused);
    const expectedCalendarUpdatedAt = event.updatedAt.toISOString();
    expect(refreshed.occurrences[0]!.calendarChange?.eventUpdatedAt).toBe(
      expectedCalendarUpdatedAt,
    );
    const reviewed = await detail(edit(refreshed, action, { expectedCalendarUpdatedAt, reason }));
    expect(reviewed.series.state).toBe('paused');
    expect(reviewed.occurrences[0]!.calendarChange).toBeNull();
    expect((await detail(edit(reviewed, '/state', { action: 'end' }))).series.state).toBe('ended');
  });

  it('leaves the automatic draft private and links the theme only at human submission', async () => {
    await ensureAutomationAccount(t.db);
    await setReleaseSetting(t.db, {
      adminId: actor.id,
      key: PRICE_PROTECTION_TICKS_SETTING.key,
      status: 'test',
      value: TEST_PRICE_PROTECTION_TICKS,
    });
    const active = await activate();
    await runSeriesSchedule(t.db, slot);
    const made = await read(active);
    const id = made.occurrences[0]!.marketId!;
    expect(made.occurrences[0]).toMatchObject({ autoCreated: true, marketStatus: 'draft' });
    expect(await t.db.select().from(schema.themeMarkets)).toEqual([]);
    expect((await t.app.inject({ method: 'GET', url: '/api/v1/markets/' + id })).statusCode).toBe(
      404,
    );
    const before = await stored();
    await reviseCalendar();
    await runSeriesSchedule(t.db, slot);
    const flagged = await read(active);
    const item = flagged.occurrences[0]!;
    const reviewed = await detail(
      edit(flagged, '/occurrences/' + item.id + '/calendar-review', {
        expectedCalendarUpdatedAt: item.calendarChange!.eventUpdatedAt,
        reason,
      }),
    );
    expect(await stored()).toEqual(before);
    await patchDraft(reviewed, {
      assignedAdminId: actor.id,
      description: '한국은행의 기준금리 발표를 확인합니다.',
      backgroundLinks: [rule.primarySource.url],
      yesExplanation: '금리를 한 번 이상 인하합니다.',
      noExplanation: '금리를 유지하거나 올립니다.',
      judgementAsOf: '한국은행의 발표 시각을 기준으로 합니다.',
      longDelayDays: 14,
      delayHandling: '일정 취소나 연기, 자료 미발표가 이어지면 무효입니다.',
      scheduledAnnouncementAt: null,
    });
    const post = async (action: string, body: object = {}) => {
      const res = await t.app.inject({
        method: 'POST',
        url: '/api/v1/admin/markets/' + id + '/' + action,
        headers: { origin, cookie: actor.cookie },
        payload: { expectedAccountId: actor.id, ...body },
      });
      expect(res.statusCode, res.body).toBe(200);
    };
    await post('liquidity-settings', {
      baseVersion: null,
      reason,
      settings: {
        budgetCoin: '10000',
        maxLossCoin: '5000',
        b: 100,
        quantity: 10,
        safetyTicks: 1,
      },
    });
    await post('submit');
    expect(await t.db.select().from(schema.themeMarkets)).toMatchObject([
      { marketId: id, themeId: fields.themeId, createdBy: actor.id },
    ]);
    await post('revert', { reason });
    const removed = await t.app.inject({
      method: 'DELETE',
      url: '/api/v1/admin/themes/' + fields.themeId + '/markets/' + id,
      headers: { origin, cookie: actor.cookie },
      query: { expectedAccountId: actor.id },
    });
    expect(removed.statusCode, removed.body).toBe(200);
    await post('submit');
    expect(await t.db.select().from(schema.themeMarkets)).toEqual([]);
  });

  it('puts the automatic draft in the general review queue, where an admin takes and returns it', async () => {
    await ensureAutomationAccount(t.db);
    const active = await activate();
    const reviews = '/api/v1/admin/draft-reviews';
    const queue = async () => {
      const res = await t.app.inject({
        method: 'GET',
        url: reviews + '?queue=general',
        headers: { cookie: actor.cookie },
      });
      return draftReviewsSchema.parse(res.json<{ data: unknown }>().data).reviews;
    };
    // A draft an admin makes by hand is that admin's own work.
    expect(await queue()).toEqual([]);
    await runSeriesSchedule(t.db, slot);
    const id = (await read(active)).occurrences[0]!.marketId!;
    const queued = {
      marketId: id,
      origin: { kind: 'series', id: active.series.id, title: fields.name },
      status: 'draft',
      urgent: false,
      targetAt: null,
      overdue: false,
      reviewer: null,
      revision: 0,
    };
    expect(await queue()).toMatchObject([queued]);
    // The question's own screen names the series and offers the same review controls.
    const market = await t.app.inject({
      method: 'GET',
      url: '/api/v1/admin/markets/' + id,
      headers: { cookie: actor.cookie },
    });
    expect(market.json<{ data: AdminMarket }>().data.seriesDraft).toEqual({
      seriesId: active.series.id,
      name: fields.name,
    });
    const change = (body: object) =>
      t.app.inject({
        method: 'PUT',
        url: reviews + '/' + id,
        headers: { origin, cookie: actor.cookie },
        payload: { expectedAccountId: actor.id, ...body },
      });
    expect((await change({ action: 'start', expectedRevision: 0 })).statusCode).toBe(200);
    expect(await queue()).toMatchObject([{ ...queued, reviewer: { id: actor.id }, revision: 1 }]);
    const released = await change({ action: 'release', expectedRevision: 1, reason });
    expect(released.statusCode, released.body).toBe(200);
    expect(await queue()).toMatchObject([{ ...queued, revision: 2 }]);
  });

  it('warns on every unverified source at creation and on a title-only revision without probing', async () => {
    const original = await draft();
    const id = original.occurrences[0]!.marketId!;
    const warning = {
      check: 'sourceUnreachable',
      severity: 'warning',
      passed: false,
      details: ['primarySource'],
    };
    const runs = () =>
      t.db
        .select()
        .from(schema.marketValidationRuns)
        .where(eq(schema.marketValidationRuns.marketId, id))
        .orderBy(asc(schema.marketValidationRuns.contentVersion));
    expect((await runs())[0]!.checks).toContainEqual({
      ...warning,
      details: ['primarySource', 'backgroundLinks.0'],
    });
    expect(sourceProbe).not.toHaveBeenCalled();

    // Only the ordinary PATCH probes. Its failed primary must stay flagged and the
    // successful fallback and evidence cannot vouch for the next content version.
    await patchDraft(original, {
      fallbackSources: [{ name: '대체 출처', url: 'https://www.bok.or.kr/portal/statistics' }],
      fallbackCondition: '주요 출처가 발표하지 않으면 전환한다.',
      backgroundLinks: ['https://www.bok.or.kr/portal/news'],
    });
    expect(sourceProbe).toHaveBeenCalledTimes(3);
    expect((await runs())[1]!.checks).toContainEqual(warning);
    sourceProbe.mockClear();
    const changed = await detail(
      edit(original, '/rule', { rule: { ...rule, title: revised.title } }),
      200,
    );
    await detail(review(changed, 'apply'));
    const unverified = {
      ...warning,
      details: ['primarySource', 'fallbackSources.0', 'backgroundLinks.0'],
    };
    const storedRuns = await runs();
    expect(storedRuns.map(({ contentVersion }) => contentVersion)).toEqual([1, 2, 3]);
    expect(storedRuns[2]!.checks).toContainEqual(unverified);
    const result = await t.app.inject({
      method: 'GET',
      url: '/api/v1/admin/markets/' + id,
      headers: { cookie: actor.cookie },
    });
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json<{ data: AdminMarket }>().data.review.validation?.checks).toContainEqual(
      unverified,
    );
    expect(sourceProbe).not.toHaveBeenCalled();
  });

  it.each(['apply', 'reject'] as const)(
    'requires a decision to %s a pending change on the original draft',
    async (action) => {
      const original = await draft();
      const market = await stored();
      const changed = await detail(edit(original, '/rule', { rule: revised }), 200);
      expect(changed.series.ruleVersion).toBe(2);
      expect(changed.occurrences).toMatchObject([
        {
          marketId: market.id,
          ruleVersion: 1,
          pendingRuleVersion: 2,
          pendingContentVersion: market.contentVersion,
        },
      ]);
      expect(await stored()).toEqual(market);
      await conflict(edit(changed, '/rule', { rule }));
      await conflict(edit(changed, '/state', { action: 'end' }));
      await conflict(review(changed, action, market.contentVersion + 1));
      const decided = await detail(review(changed, action));
      const apply = action === 'apply';
      expect(decided.occurrences).toMatchObject([
        {
          marketId: market.id,
          ruleVersion: apply ? 2 : 1,
          pendingRuleVersion: null,
          pendingContentVersion: null,
        },
      ]);
      expect(await t.db.select().from(markets)).toMatchObject([
        {
          id: market.id,
          status: 'draft',
          title: apply ? '한국은행의 2030-06-01~2030-06-30 기준금리 인하가 있을까?' : market.title,
          yesCondition: apply
            ? '2030-06-01부터 2030-06-30까지 인하 결정이 한 건 이상이면 YES'
            : market.yesCondition,
          noCondition: apply
            ? '2030-06-01부터 2030-06-30까지 인하 결정이 없으면 NO'
            : market.noCondition,
          description: apply
            ? '2030-06-01부터 2030-06-30까지의 기준금리 결정문을 확인합니다.'
            : market.description,
          yesExplanation: apply ? revised.yesExplanation : market.yesExplanation,
          noExplanation: apply ? revised.noExplanation : market.noExplanation,
          fallbackCondition: apply
            ? '공시가 2030-06-30까지 열리지 않으면 보도자료로 판정합니다.'
            : '',
          judgementAsOf: apply ? revised.judgementAsOf : market.judgementAsOf,
          delayHandling: apply ? '2030-06-30까지 결정이 없으면 무효입니다.' : market.delayHandling,
          contentVersion: market.contentVersion + (apply ? 1 : 0),
        },
      ]);
      const kept = apply ? revised : rule;
      expect(
        await t.db.select().from(schema.marketSources).orderBy(asc(schema.marketSources.priority)),
      ).toMatchObject(
        [kept.primarySource, ...kept.fallbackSources].map((source, priority) => ({
          marketId: market.id,
          priority,
          ...source,
        })),
      );
      expect((await stored()).longDelayDays).toBe(kept.longDelayDays);
      expect((await stored()).backgroundLinks).toEqual(kept.backgroundLinks);
      expect(await tagNames(market.id)).toEqual(kept.tags);
      const decisions = (await logs()).filter(({ type }) => type === 'series_change_review');
      expect(decisions).toMatchObject([
        {
          payload: {
            action,
            reason,
            marketId: market.id,
            occurrenceId: changed.occurrences[0]!.id,
          },
        },
      ]);
      await conflict(review(changed, action));
      expect(await read(decided)).toEqual(decided);
    },
  );

  it('does not overwrite an admin edit made after the change was queued', async () => {
    const original = await draft();
    const changed = await detail(edit(original, '/rule', { rule: revised }), 200);
    const edited = await patchDraft(changed, { title: '한국은행은 6월까지 기준금리를 인하할까?' });
    expect(edited.contentVersion).toBeGreaterThan(changed.occurrences[0]!.pendingContentVersion!);
    await conflict(review(changed, 'apply'));
    expect(await stored()).toEqual(edited);
    expect((await read(changed)).occurrences).toEqual(changed.occurrences);
    const rejected = await detail(review(changed, 'reject'));
    expect(rejected.occurrences).toMatchObject([{ ruleVersion: 1, pendingRuleVersion: null }]);
    expect(await stored()).toEqual(edited);
  });

  it('lacks only the settings that belong to one market, whoever makes the draft', async () => {
    await draft();
    const market = await stored();
    expect(market).toMatchObject({
      description:
        '2030-06-01부터 2030-06-30까지 열리는 금융통화위원회의 기준금리 결정을 다룹니다.',
      backgroundLinks: rule.backgroundLinks,
      yesExplanation: rule.yesExplanation,
      noExplanation: rule.noExplanation,
      fallbackCondition: '',
      judgementAsOf: rule.judgementAsOf,
      longDelayDays: rule.longDelayDays,
      delayHandling: '결정이 2030-06-30 이후로 미뤄지면 무효입니다.',
    });
    const [run] = await t.db.select().from(schema.marketValidationRuns);
    expect(run!.checks.find(({ check }) => check === 'requiredItems')?.details).toEqual([
      'priceProtection',
      'liquidity',
      'assignedAdmin',
    ]);
  });

  it('blocks a rule that would replace manually edited sources', async () => {
    const original = await draft();
    const primarySource = { name: '한국은행 공보', url: 'https://www.bok.or.kr/portal/notice' };
    const edited = await patchDraft(original, { primarySource });
    const changed = await detail(edit(original, '/rule', { rule: revised }), 200);
    await conflict(review(changed, 'apply'));
    expect(await stored()).toEqual(edited);
  });

  it('shows why the daily run made no draft until a draft or a new rule answers it', async () => {
    await ensureAutomationAccount(t.db);
    const failed = async (active: SeriesDetail) => {
      await runSeriesSchedule(t.db, slot);
      const row = (await read(active)).occurrences[0]!;
      expect(row).toMatchObject({ marketId: null, draftFailure: 'category_not_allowed' });
      expect(Date.parse(row.draftFailedAt!)).toBeLessThanOrEqual(Date.now());
    };
    const active = await activate();
    await t.db.update(schema.categories).set({ autoGenerationAllowed: false });
    await failed(active);
    const changed = await detail(edit(active, '/rule', { rule: revised }), 200);
    expect(changed.occurrences[0]).toMatchObject({ draftFailure: null, draftFailedAt: null });
    await failed(active);
    // An admin may still make it by hand.
    const made = await detail(edit(changed, draftPath(changed)));
    expect(made.occurrences[0]).toMatchObject({
      marketStatus: 'draft',
      autoCreated: false,
      draftFailure: null,
      draftFailedAt: null,
    });
  });

  it('blocks a rule that would replace manually edited tags despite an unchanged content version', async () => {
    const original = await draft();
    const market = await stored();
    const tags = ['통화정책'];
    const edited = await patchDraft(original, { tags });
    expect(edited.contentVersion).toBe(market.contentVersion);
    const changed = await detail(
      edit(original, '/rule', { rule: { ...rule, tags: revised.tags } }),
      200,
    );
    expect(changed.occurrences[0]!.pendingContentVersion).toBe(market.contentVersion);
    await conflict(review(changed, 'apply'));
    expect(await tagNames(market.id)).toEqual(tags);
    expect(await read(changed)).toEqual(changed);
  });

  it('preserves an earlier title edit when applying only a new YES condition', async () => {
    const original = await draft();
    const title = '한국은행은 6월까지 기준금리를 인하할까?';
    const edited = await patchDraft(original, { title });
    const changed = await detail(
      edit(original, '/rule', { rule: { ...rule, yesCondition: revised.yesCondition } }),
      200,
    );
    const applied = await detail(review(changed, 'apply'));
    expect(applied.occurrences).toMatchObject([{ ruleVersion: 2, pendingRuleVersion: null }]);
    expect(await stored()).toMatchObject({
      title,
      contentVersion: edited.contentVersion + 1,
      yesCondition: '2030-06-01부터 2030-06-30까지 인하 결정이 한 건 이상이면 YES',
      noCondition: edited.noCondition,
    });
  });

  it('queues a rule change after a concurrent scheduled-to-draft transition commits', async () => {
    const active = await activate();
    const { market } = await createScheduledMarket(t.db, {
      createdBy: actor.id,
      categoryId: fields.categoryId,
    });
    await t.db
      .update(schema.seriesOccurrences)
      .set({ marketId: market.id })
      .where(eq(schema.seriesOccurrences.id, active.occurrences[0]!.id));
    const holder = await t.db.$client.connect();
    let pending: Request;
    try {
      await holder.query('BEGIN');
      await holder.query(
        "UPDATE markets SET status = 'draft', lead_close_gap_minutes = NULL WHERE id = $1",
        [market.id],
      );
      pending = edit(active, '/rule', { rule: revised });
      await waitForLockWaiter(holder, 'rule change behind the reverting market');
      await holder.query('COMMIT');
    } catch (error) {
      await holder.query('ROLLBACK');
      throw error;
    } finally {
      holder.release();
    }
    const changed = await detail(pending, 200);
    expect(changed.occurrences).toMatchObject([
      {
        marketStatus: 'draft',
        pendingRuleVersion: 2,
        pendingContentVersion: market.contentVersion,
      },
    ]);
  });

  it.each(['review', 'scheduled'] as const)(
    'keeps a %s market untouched when the series rule changes',
    async (status) => {
      const active = await activate();
      const make = status === 'review' ? createMarketInReview : createScheduledMarket;
      const { market } = await make(t.db, { createdBy: actor.id, categoryId: fields.categoryId });
      // Use a complete review/approval fixture with its original request and events.
      await t.db
        .update(schema.seriesOccurrences)
        .set({ marketId: market.id })
        .where(eq(schema.seriesOccurrences.id, active.occurrences[0]!.id));
      const before = await stored();
      const changed = await detail(edit(active, '/rule', { rule: revised }), 200);
      expect(changed.occurrences).toMatchObject([
        {
          marketId: market.id,
          marketStatus: status,
          ruleVersion: 1,
          pendingRuleVersion: status === 'review' ? 2 : null,
          pendingContentVersion: status === 'review' ? market.contentVersion : null,
        },
      ]);
      if (status === 'review') {
        await conflict(review(changed, 'apply'));
        await detail(review(changed, 'reject'));
      }
      expect(await stored()).toEqual(before);
    },
  );
});
