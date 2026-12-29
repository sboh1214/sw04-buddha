import { randomUUID } from 'node:crypto';
import { clockTimestamp, schema } from '@buddha/db';
import {
  connectTestDb,
  createCategory,
  createTheme,
  createUser,
  hasTestDb,
  setReleaseSetting,
  waitForLockWaiter,
  type TestDb,
} from '@buddha/db/test';
import { CLAUDE_GENERATION_SETTINGS as keys, koreanDateAt, type SeriesRule } from '@buddha/shared';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runWeeklyPlan } from './weekly-plan.js';
import { runClaudeGeneration } from './claude-generation.js';
import { prepareWeeklyPlan } from './claude-provider.js';

const {
  seriesPlans: plans,
  seriesIdeas: ideas,
  calendarEvents: events,
  claudeRuns: runs,
  series,
  seriesOccurrences: rounds,
} = schema;
const DAY = 86_400_000;
const monday = new Date();
monday.setUTCHours(0, 0, 0, 0);
monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
const at = (days: number) => new Date(monday.getTime() + days * DAY);
const fake = { fake: true };
const idea = {
  categoryId: 7,
  name: '공식 통계',
  question: '지수가 오를까?',
  cadence: '매월',
  targetStart: '2030-01-01',
  targetEnd: '2030-01-09',
};
const response = (payload: unknown) =>
  Response.json({
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    stop_reason: 'end_turn',
    usage: { input_tokens: 200, output_tokens: 20 },
    content: [{ type: 'text', text: JSON.stringify(payload) }],
  });
const prepare = () =>
  prepareWeeklyPlan({
    themes: [],
    events: [],
    categories: [{ id: 7, slug: 'economy' }],
    firstDate: '2030-01-01',
    through: '2030-01-14',
  })!;

it.each(
  [
    [],
    [idea, idea],
    [idea, idea, idea, idea],
    [{ ...idea, categoryId: 9 }],
    [{ ...idea, question: '야구 결승전' }],
    [{ ...idea, cadence: 'https://example.org' }],
    [{ ...idea, name: '<img>' }],
    [{ ...idea, targetStart: '2030-01-10' }],
    [{ ...idea, targetStart: '2029-12-31' }],
    [{ ...idea, targetEnd: '2030-01-15' }],
    [{ ...idea, activate: true }],
  ].map((rows) => [rows] as const),
)('refuses invalid suggestion set %# while retaining usage', async (rows) => {
  const { send } = prepare();
  const result = await send({
    fake: false,
    apiKey: 'stub',
    fetch: () => Promise.resolve(response({ ideas: rows })),
  });
  expect(result).toEqual({ status: 'invalid_response', inputTokens: 200, outputTokens: 20 });
});

describe.skipIf(!hasTestDb())('weekly plan (#449)', () => {
  let t: TestDb;
  let admin: string;
  let categoryId: number;
  let themeId: string;
  let grant: string;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('no network')));
    await t.reset();
    admin = (await createUser(t.db, { role: 'admin' })).user.id;
    categoryId = (
      await createCategory(t.db, {
        slug: 'economy',
        nameKo: '경제',
        autoGenerationAllowed: true,
        scopeDescription: '분류 메모',
      })
    ).id;
    themeId = (
      await createTheme(t.db, { createdBy: admin, name: '공개 전 주제', intro: '내부 소개' })
    ).id;
    const [theme] = await t.db.select().from(schema.themes).where(eq(schema.themes.id, themeId));
    const [consent] = await t.db
      .insert(schema.seriesPlanApprovals)
      .values({
        kind: 'theme',
        targetId: themeId,
        title: theme!.name,
        updatedAt: theme!.updatedAt,
        approvedBy: admin,
      })
      .returning();
    grant = consent!.id;
  });
  afterEach(() => vi.unstubAllGlobals());
  async function configure(daily = 10) {
    for (const [key, value] of [
      [keys.enabled.key, true],
      [keys.model.key, 'claude-haiku-5-5'],
      [keys.dailyUsd.key, daily],
      [keys.monthlyUsd.key, 100],
    ] as const) {
      await setReleaseSetting(t.db, { adminId: admin, key, value, status: 'approved' });
    }
  }
  const turnOff = () =>
    setReleaseSetting(t.db, {
      adminId: admin,
      key: keys.enabled.key,
      value: false,
      status: 'approved',
    });
  async function manual() {
    const [plan] = await t.db
      .insert(plans)
      .values({
        themeId,
        themeApprovalId: grant,
        themeName: '공개 전 주제',
        categoryId,
        requestId: randomUUID(),
        requestedBy: admin,
        until: new Date(Date.now() + 14 * DAY),
      })
      .returning();
    return { runId: plan!.id, kind: 'weekly', trigger: 'manual' } as const;
  }
  async function calendar() {
    return t.db.transaction(async (tx) => {
      const rows = await tx
        .insert(events)
        .values(
          [
            { title: '내부 일정', start: -1, end: 1 },
            { title: '만료', start: -1, end: 0 },
            { title: '경계', start: 14, end: 15 },
            { title: '취소', start: 1, end: 2 },
            { title: '마지막 날', start: 13, end: 15 },
          ].map(({ title, start, end }) => ({
            title,
            respondFrom: at(start),
            startsAt: at(start),
            endsAt: at(end),
            updatedBy: admin,
            categoryId,
            memo: '담당자 메모',
            cancelledAt: title === '취소' ? new Date() : null,
          })),
        )
        .returning();
      await tx
        .insert(schema.calendarEventAdmins)
        .values(rows.map((row) => ({ eventId: row.id, adminId: admin })));
      return rows;
    });
  }

  it('keeps the 14 day local schedule when generation is disabled and ignores cancelled or inactive rows', async () => {
    await turnOff();
    const [event] = await calendar();
    const rule: SeriesRule = {
      title: '{start} 통계 발표',
      description: '매달 나오는 통계다.',
      backgroundLinks: ['https://example.org/schedule'],
      yesExplanation: '늘었다.',
      noExplanation: '늘지 않았다.',
      yesCondition: '증가',
      noCondition: '유지',
      primarySource: { name: '통계', url: 'https://example.org/rate' },
      fallbackSources: [],
      fallbackCondition: '',
      judgementAsOf: '처음 나온 값을 따른다.',
      longDelayDays: 7,
      delayHandling: '늦어지면 7일간 기다린다.',
      tags: ['통계', '경제'],
    };
    const [source] = await t.db
      .insert(schema.allowedSources)
      .values({
        name: '통계',
        domain: 'example.org',
        categoryId,
        kind: 'official',
        expectedIntervalMinutes: 60,
        enabled: false,
      })
      .returning();
    for (const state of ['active', 'draft', 'paused', 'ended'] as const) {
      const [row] = await t.db
        .insert(series)
        .values({
          name: state,
          categoryId,
          themeId,
          sourceId: source!.id,
          state,
          createdBy: admin,
          updatedBy: admin,
        })
        .returning();
      await t.db
        .insert(schema.seriesRuleVersions)
        .values({ seriesId: row!.id, version: 1, rule, createdBy: admin });
      await t.db.insert(rounds).values(
        [-1, 0, 13, 14].map((offset) => ({
          seriesId: row!.id,
          ruleVersion: 1,
          calendarEventId: event!.id,
          calendarUpdatedAt: event!.updatedAt,
          targetStart: koreanDateAt(at(offset)),
          targetEnd: koreanDateAt(at(offset)),
          scheduledOpenAt: at(offset),
          closeAt: at(20),
          eventDeadline: at(21),
          scheduledJudgementAt: at(22),
          createdBy: admin,
        })),
      );
    }
    await runWeeklyPlan(t.db, monday, fake);
    await t.db.update(events).set({ title: '바뀜' }).where(eq(events.id, event!.id));
    await runWeeklyPlan(t.db, monday, fake);
    const rows = await t.db.select().from(plans);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      scheduledAt: monday,
      until: at(14),
      schedule: {
        calendar: [{ title: '내부 일정' }, { title: '마지막 날' }],
        occurrences: [
          { name: 'active', open: at(0).toISOString() },
          { name: 'active', open: at(13).toISOString() },
        ],
      },
    });
    expect(JSON.stringify(rows)).not.toContain('담당자 메모');
    expect(await t.db.select().from(runs)).toMatchObject([{ status: 'disabled' }]);
    expect(await t.db.select().from(ideas)).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('replays a concurrent slot once without creating or activating any series', async () => {
    await configure();
    await calendar();
    await Promise.all([runWeeklyPlan(t.db, monday, fake), runWeeklyPlan(t.db, monday, fake)]);
    await runWeeklyPlan(t.db, monday, fake);
    expect(await t.db.select().from(plans)).toHaveLength(1);
    expect(await t.db.select().from(runs)).toMatchObject([
      {
        kind: 'weekly',
        trigger: 'scheduled',
        status: 'succeeded',
        model: 'claude-opus-5-5',
        promptVersion: 'weekly-v1',
      },
    ]);
    expect(await t.db.select().from(ideas)).toMatchObject([
      { suggestion: { categoryId }, seriesId: null, decidedBy: null },
    ]);
    expect(await t.db.select().from(series)).toEqual([]);
    expect(await t.db.select().from(rounds)).toEqual([]);
    expect(await t.db.select().from(schema.markets)).toEqual([]);
  });
  it('rejects a forged run, mismatched trigger, expired slot and a timer off the hour', async () => {
    await configure();
    const input = await manual();
    for (const data of [
      { ...input, runId: randomUUID() },
      { ...input, trigger: 'scheduled' },
    ] as const) {
      expect((await runClaudeGeneration(t.db, data, fake)).status).toBe('invalid_input');
    }
    for (const days of [-14, -7, 7]) await runWeeklyPlan(t.db, at(days), fake);
    await expect(runWeeklyPlan(t.db, at(1 / 24), fake)).rejects.toThrow();
    expect(await t.db.select().from(plans)).toHaveLength(1);
    expect(await t.db.select().from(ideas)).toEqual([]);
  });
  it.each(['theme', 'category'] as const)(
    'rechecks eligibility after waiting for a %s lock',
    async (lock) => {
      await configure();
      const input = await manual();
      let pending!: ReturnType<typeof runClaudeGeneration>;
      await t.db.transaction(async (tx) => {
        if (lock === 'theme') {
          await tx.select().from(schema.themes).where(eq(schema.themes.id, themeId)).for('update');
        } else {
          await tx
            .update(schema.categories)
            .set({ autoGenerationAllowed: false })
            .where(eq(schema.categories.id, categoryId));
        }
        pending = runClaudeGeneration(t.db, input, { fake: false, apiKey: 'stub' });
        await waitForLockWaiter(t.db.$client, 'weekly request waits for ' + lock);
        if (lock === 'theme') {
          await turnOff();
        }
      });
      expect((await pending).status).toBe(lock === 'theme' ? 'disabled' : 'no_categories');
      expect(fetch).not.toHaveBeenCalled();
      expect(await t.db.select().from(schema.seriesPlanInputs)).toHaveLength(0);
    },
  );

  it('holds manual suggestions to the selected eligible category and daily budget', async () => {
    await configure(0.1);
    const input = await manual();
    expect((await runClaudeGeneration(t.db, input, fake)).status).toBe('budget_blocked');
    await t.db
      .update(schema.categories)
      .set({ nameKo: '프로야구' })
      .where(eq(schema.categories.id, categoryId));
    expect((await runClaudeGeneration(t.db, await manual(), fake)).status).toBe('no_categories');
    expect(await t.db.select().from(ideas)).toEqual([]);
  });
  it.each(['revoke', 'restore'] as const)(
    'refuses stale manual consent after %s, even on replay',
    async (mode) => {
      await configure();
      const input = await manual();
      if (mode === 'revoke')
        await t.db
          .update(schema.seriesPlanApprovals)
          .set({ revokedAt: new Date() })
          .where(eq(schema.seriesPlanApprovals.id, grant));
      else {
        await t.db.update(schema.themes).set({ name: '편집' }).where(eq(schema.themes.id, themeId));
        await t.db
          .update(schema.themes)
          .set({ name: '공개 전 주제' })
          .where(eq(schema.themes.id, themeId));
      }
      for (let n = 0; n < 2; n++)
        expect(
          (await runClaudeGeneration(t.db, input, { apiKey: 'stub', fake: false })).status,
        ).toBe('invalid_input');
      expect(fetch).not.toHaveBeenCalled();
      expect(await t.db.select().from(runs)).toMatchObject([{ reservedUsdE7: 0n }]);
    },
  );
  describe('while Claude gives no answers', () => {
    const live = { fake: false, apiKey: 'stub' };
    const { claudeOutages } = schema;
    /** An outage of the last two hours whose next try is due in that many minutes. */
    async function outage(minutes: number) {
      const since = new Date(Date.now() - 2 * 3_600_000);
      const [row] = await t.db
        .insert(claudeOutages)
        .values({
          fake: false,
          cause: 'auth',
          startedAt: since,
          failedAt: since,
          waitMinutes: 60,
          retryAt: new Date(Date.now() + minutes * 60_000),
        })
        .returning();
      return row!;
    }
    const refuse = () => vi.mocked(fetch).mockResolvedValueOnce(new Response('', { status: 401 }));

    it('keeps the plan of a week that began in an outage for a later morning', async () => {
      await configure();
      await outage(30);
      await runWeeklyPlan(t.db, monday, live);
      expect(fetch).not.toHaveBeenCalled();
      await runWeeklyPlan(t.db, at(1), live);
      expect(fetch).not.toHaveBeenCalled();
      const [plan] = await t.db.select().from(plans);
      expect(plan).toMatchObject({ scheduledAt: monday });
      // No receipt: the plan still waits for its one call.
      expect(await t.db.select().from(runs)).toEqual([]);

      await t.db.update(claudeOutages).set({ endedAt: new Date() });
      const date = koreanDateAt(at(13));
      vi.mocked(fetch).mockResolvedValue(
        response({ ideas: [{ ...idea, categoryId, targetStart: date, targetEnd: date }] }),
      );
      for (const day of [2, 3]) await runWeeklyPlan(t.db, at(day), live);
      expect(fetch).toHaveBeenCalledOnce();
      expect(await t.db.select().from(plans)).toEqual([plan]);
      expect(await t.db.select().from(runs)).toMatchObject([
        { id: plan!.id, trigger: 'scheduled', status: 'succeeded' },
      ]);
      expect(await t.db.select().from(ideas)).toMatchObject([{ planId: plan!.id }]);
    });

    it('never sends the plan of an earlier week, however late its retry arrives', async () => {
      await configure();
      const [plan] = await t.db
        .insert(plans)
        .values({
          scheduledAt: at(-7),
          until: at(7),
          schedule: { calendar: [], occurrences: [] },
        })
        .returning();
      // Last Sunday's job, kept in the queue until this week's plan was due.
      await runWeeklyPlan(t.db, at(-1), live);
      expect(await t.db.select().from(runs)).toEqual([]);
      // Admission checks it again, since the hour may pass while it waits for a lock.
      const late = { runId: plan!.id, kind: 'weekly', trigger: 'scheduled' } as const;
      expect((await runClaudeGeneration(t.db, late, live)).status).toBe('invalid_input');
      expect(fetch).not.toHaveBeenCalled();
      await runWeeklyPlan(t.db, monday, fake);
      expect(await t.db.select().from(ideas)).toHaveLength(1);
    });

    it('takes the next try of the outage and says when the week got no answer', async () => {
      await configure();
      const { id } = await outage(-1);
      refuse();
      await runWeeklyPlan(t.db, monday, live);
      expect(await t.db.select().from(runs)).toMatchObject([
        { status: 'provider_error', failure: 'auth' },
      ]);
      expect(await t.db.select().from(claudeOutages)).toMatchObject([
        { id, waitMinutes: 120, endedAt: null },
      ]);
      // Unlike an article or a draft, this plan is not tried again.
      const alerts = await t.db.select().from(schema.adminAlerts);
      expect(alerts.filter((row) => row.type !== 'claude_unavailable')).toMatchObject([
        { type: 'generation_failed', params: { kind: 'weekly', reason: 'provider_error' } },
      ]);
    });

    it.each([30, -1])(
      'sends what an admin asks for and leaves the next try, due in %i minutes, alone',
      async (minutes) => {
        await configure();
        const open = await outage(minutes);
        refuse();
        expect((await runClaudeGeneration(t.db, await manual(), live)).status).toBe(
          'provider_error',
        );
        expect(fetch).toHaveBeenCalledOnce();
        expect(await t.db.select().from(claudeOutages)).toEqual([open]);
      },
    );
  });

  it('writes no plan on another day of the week', async () => {
    await configure();
    await runWeeklyPlan(t.db, at(1), fake);
    expect(await t.db.select().from(plans)).toEqual([]);
    expect(await t.db.select().from(runs)).toEqual([]);
  });

  it.each(['scheduled', 'manual'] as const)(
    'projects only exact approved inputs for %s and records invalid billed output',
    async (trigger) => {
      await configure();
      await createTheme(t.db, { createdBy: admin, name: '미승인 이름' });
      const rows = await calendar();
      const event = rows.at(-1)!;
      await t.db.insert(schema.seriesPlanApprovals).values({
        kind: 'event',
        targetId: event.id,
        title: event.title,
        updatedAt: event.updatedAt,
        approvedBy: admin,
        startsAt: event.startsAt,
        endsAt: event.endsAt,
      });
      const answer = vi
        .fn()
        .mockResolvedValue(
          response({ ideas: [{ ...idea, categoryId, name: '계정@example.com' }] }),
        );
      vi.stubGlobal('fetch', answer);
      const options = { apiKey: 'stub', fake: false };
      const before = await t.db.transaction((tx) => clockTimestamp(tx));
      if (trigger === 'scheduled') await runWeeklyPlan(t.db, monday, options);
      else await runClaudeGeneration(t.db, await manual(), options);
      expect(answer).toHaveBeenCalledOnce();
      expect(await t.db.select().from(schema.seriesPlanInputs)).toHaveLength(2);
      const [job] = await t.db.select().from(runs);
      const [plan] = await t.db.select().from(plans);
      const raw = (answer.mock.calls[0]![1] as RequestInit).body;
      if (typeof raw !== 'string') throw new Error('Expected JSON request');
      const body = JSON.parse(raw) as {
        messages: { content: string }[];
      };
      expect(JSON.parse(body.messages[0]!.content)).toEqual({
        categories: [{ id: categoryId, slug: 'economy' }],
        themes: ['공개 전 주제'],
        events: [
          {
            title: event.title,
            startsAt: event.startsAt.toISOString(),
            endsAt: event.endsAt.toISOString(),
          },
        ],
        firstDate: expect.stringMatching(
          new RegExp('^(' + koreanDateAt(before) + '|' + koreanDateAt(job!.startedAt) + ')$'),
        ) as unknown,
        through: koreanDateAt(plan!.until.getTime() - DAY),
      });
      expect(await t.db.select().from(ideas)).toEqual([]);
      expect(await t.db.select().from(runs)).toMatchObject([
        { status: 'invalid_response', costUsdE7: 12000n, result: null },
      ]);
    },
  );
});
