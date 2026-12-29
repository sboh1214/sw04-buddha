import { randomUUID } from 'node:crypto';
import { schema } from '@buddha/db';
import { completeOnboarding, createCategory, createTheme } from '@buddha/db/test';
import {
  seriesDetailSchema,
  seriesPlanInputSchema,
  seriesPlanSchema,
  seriesPlansSchema,
  type RequestSeriesPlanBody,
  type SeriesIdea,
  type SeriesPlanInput,
  type WithoutExpectedAccount,
} from '@buddha/shared';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminGuard } from '../auth/admin.guard.js';
import { MarketJobs } from '../jobs/market-jobs.service.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { hasTestInfra } from '../test/setup-env.js';
import { waitForLockWaiter } from '../test/wait.js';

const path = '/api/v1/admin/series-plans';
const origin = 'http://localhost:3000';
const {
  adminActions,
  allowedSources,
  calendarEvents,
  claudeRuns,
  profiles,
  seriesIdeas,
  seriesPlans,
  seriesPlanApprovals,
  themes,
} = schema;
const duration = 336 * 3_600_000;
const themeName = '한국은행 기준금리';

describe.skipIf(!hasTestInfra)('admin series plans (#449)', () => {
  let t: TestApp;
  let actor: TestUser;
  let fields: WithoutExpectedAccount<RequestSeriesPlanBody>;
  let themeInput: SeriesPlanInput;
  const enqueue = vi.fn<MarketJobs['enqueueSeriesPlan']>();

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function grant(user: TestUser) {
    await t.db.update(profiles).set({ role: 'admin' }).where(eq(profiles.userId, user.id));
    await t.app.get(AdminGuard).invalidate(user.id);
  }

  async function admin() {
    const user = await signUpTestUser(t);
    await grant(user);
    await completeOnboarding(t.db, { userId: user.id });
    return user;
  }

  beforeEach(async () => {
    await t.reset();
    actor = await admin();
    enqueue.mockReset().mockResolvedValue(undefined);
    vi.spyOn(t.app.get(MarketJobs), 'enqueueSeriesPlan').mockImplementation(enqueue);
    const category = await createCategory(t.db, {
      slug: 'economy',
      nameKo: '경제',
      autoGenerationAllowed: true,
    });
    const theme = await createTheme(t.db, { createdBy: actor.id, name: themeName });
    const initial = (await list()).inputs.find((input) => input.targetId === theme.id)!;
    themeInput = await decided(decide(initial));
    fields = {
      requestId: randomUUID(),
      themeId: theme.id,
      themeApprovalId: themeInput.approvalId!,
      categoryId: category.id,
    };
  });

  function post(url: string, body: object, user = actor) {
    return t.app.inject({
      url,
      method: 'POST',
      headers: { origin, cookie: user.cookie },
      payload: { expectedAccountId: user.id, ...body },
    });
  }
  function get(user = actor) {
    return t.app.inject({ method: 'GET', url: path, headers: { cookie: user.cookie } });
  }
  const dismissUrl = (id: string) => path + '/ideas/' + id + '/dismiss';
  const dismiss = (id: string, user = actor) => post(dismissUrl(id), {}, user);
  const create = (body: object, user = actor) => post('/api/v1/admin/series', body, user);
  const request = (body: object = fields, user = actor) => post(path, body, user);
  const decide = (input: SeriesPlanInput, decision = 'approve_public_facts', user = actor) =>
    post(path + '/inputs', { ...input, decision }, user);
  async function decided(response: ReturnType<typeof post>) {
    const res = await response;
    expect(res.statusCode, res.body).toBe(201);
    return seriesPlanInputSchema.parse(res.json<{ data: unknown }>().data);
  }
  async function event(start: number, end: number, cancelled = false) {
    return t.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(calendarEvents)
        .values({
          title: '기준금리 발표',
          respondFrom: new Date(start),
          startsAt: new Date(start),
          endsAt: new Date(end),
          categoryId: fields.categoryId,
          updatedBy: actor.id,
          memo: 'private internal note',
          keywords: ['private keyword'],
          cancelledAt: cancelled ? new Date() : null,
        })
        .returning();
      await tx.insert(schema.calendarEventAdmins).values({ eventId: row!.id, adminId: actor.id });
      return row!;
    });
  }
  async function list(user = actor) {
    const response = await get(user);
    expect(response.statusCode, response.body).toBe(200);
    const data = seriesPlansSchema.parse(response.json<{ data: unknown }>().data);
    expect(data.accountId).toBe(user.id);
    return data;
  }
  async function plan(response: ReturnType<typeof post>) {
    const res = await response;
    expect(res.statusCode, res.body).toBe(201);
    return seriesPlanSchema.parse(res.json<{ data: unknown }>().data);
  }
  async function conflict(response: ReturnType<typeof post>) {
    const res = await response;
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toMatchObject({ error: { code: 'SERIES_CONFLICT' } });
  }

  function run(
    id: string,
    status: 'succeeded' | 'running' | 'disabled',
    trigger: 'manual' | 'scheduled' = 'manual',
  ): typeof claudeRuns.$inferInsert {
    return {
      id,
      kind: 'weekly',
      trigger,
      status,
      model: status === 'disabled' ? null : 'claude-opus-5-5',
      promptVersion: 'weekly-v1',
      fake: true,
      reservedUsdE7: status === 'disabled' ? 0n : 1n,
      costUsdE7: status === 'running' ? null : 0n,
      inputTokens: status === 'succeeded' ? 1 : null,
      outputTokens: status === 'succeeded' ? 1 : null,
      result: status === 'succeeded' ? { categoryIds: [fields.categoryId] } : null,
      startedAt: new Date(),
      finishedAt: status === 'running' ? null : new Date(),
    };
  }

  async function suggest(planId: string) {
    const suggestion: SeriesIdea = {
      categoryId: fields.categoryId,
      name: '기준금리 동향',
      question: '한국은행이 다음 회의에서 기준금리를 인하할까?',
      targetStart: '2030-06-01',
      targetEnd: '2030-06-30',
      cadence: '금통위 회의마다',
    };
    const [idea] = await t.db.insert(seriesIdeas).values({ planId, suggestion }).returning();
    return idea!;
  }

  async function successfulIdea() {
    const { id } = await plan(request());
    await t.db.insert(claudeRuns).values(run(id, 'succeeded'));
    return suggest(id);
  }

  async function draft(ideaId: string) {
    const [source] = await t.db
      .insert(allowedSources)
      .values({
        name: '한국은행',
        domain: 'bok.or.kr',
        kind: 'official',
        expectedIntervalMinutes: 60,
        enabled: false,
      })
      .returning();
    return {
      ideaId,
      name: '관리자가 정한 금리 시리즈',
      categoryId: fields.categoryId,
      themeId: fields.themeId,
      sourceId: source!.id,
      rule: {
        title: '한국은행이 {start}부터 {end}까지 기준금리를 인하할까?',
        description: '{start}부터 {end}까지 열리는 회의의 기준금리 결정을 다룹니다.',
        backgroundLinks: ['https://www.bok.or.kr/portal/history'],
        yesExplanation: '기준금리를 내립니다.',
        noExplanation: '기준금리를 유지하거나 올립니다.',
        yesCondition: '{start}부터 {end}까지 기준금리를 내리면 YES',
        noCondition: '{start}부터 {end}까지 기준금리를 내리지 않으면 NO',
        primarySource: { name: '한국은행', url: 'https://www.bok.or.kr/portal/main/main.do' },
        fallbackSources: [],
        fallbackCondition: '',
        judgementAsOf: '한국은행의 발표 시각을 기준으로 합니다.',
        longDelayDays: 14,
        delayHandling: '결정이 미뤄지면 무효입니다.',
        tags: ['금리'],
      },
    };
  }

  it('declines unusable source text before it can invalidate other weekly inputs', async () => {
    const row = await createTheme(t.db, { createdBy: actor.id, name: '경제 통계 www.kosis.kr' });
    const input = (await list()).inputs.find((item) => item.targetId === row.id)!;
    expect((await decide(input)).statusCode).toBe(400);
    expect((await list()).inputs.find((item) => item.targetId === row.id)?.approvalId).toBeNull();
  });

  it('stops offering retries on the Korean date of the exclusive plan end', async () => {
    const until = new Date(
      new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10) + 'T23:59:59.999+09:00',
    );
    await t.db.insert(seriesPlans).values({
      ...fields,
      id: randomUUID(),
      themeName,
      requestedBy: actor.id,
      createdAt: new Date(until.getTime() - duration),
      until,
    });
    expect((await plan(request())).status).toBe('unavailable');
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('retires expired queued plans and stale reservations without recharging them', async () => {
    const prior = new Date(Date.now() - 2 * duration);
    const expired = randomUUID();
    await t.db.insert(seriesPlans).values({
      ...fields,
      id: expired,
      themeName,
      requestedBy: actor.id,
      createdAt: prior,
      until: new Date(prior.getTime() + duration),
    });
    const current = await plan(request({ ...fields, requestId: randomUUID() }));
    await t.db
      .insert(claudeRuns)
      .values({ ...run(current.id, 'running'), startedAt: new Date(Date.now() - 600_000) });
    expect((await list()).manual.map((row) => row.status)).toEqual(['unavailable', 'unavailable']);
    expect((await plan(request())).status).toBe('unavailable');
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it('shows a weekly plan as waiting for its call only until the next one replaces it', async () => {
    const weekly = (daysAgo: number) => {
      const scheduledAt = new Date(Date.now() - daysAgo * 86_400_000);
      return {
        scheduledAt,
        until: new Date(scheduledAt.getTime() + duration),
        schedule: { calendar: [], occurrences: [] },
      };
    };
    await t.db.insert(seriesPlans).values([weekly(6), weekly(10)]);
    const plans = await list();
    expect(plans.weekly?.status).toBe('queued');
    expect(plans.previous.map((row) => row.status)).toEqual(['unavailable']);
  });

  it('guards every route and checks the account on screen before every write', async () => {
    const other = await signUpTestUser(t);
    expect((await t.app.inject({ method: 'GET', url: path })).statusCode).toBe(401);
    expect((await get(other)).statusCode).toBe(403);
    for (const [url, body] of [
      [path, fields],
      [path + '/inputs', { ...themeInput, decision: 'revoke' }],
      [dismissUrl(randomUUID()), {}],
    ] as const) {
      expect((await post(url, body, other)).statusCode).toBe(403);
      const changed = await post(url, { ...body, expectedAccountId: other.id });
      expect(changed.statusCode).toBe(403);
      expect(changed.json()).toMatchObject({
        error: { details: [{ path: ['expectedAccountId'] }] },
      });
      const missing = await t.app.inject({
        method: 'POST',
        url,
        headers: { cookie: actor.cookie, origin },
        payload: body,
      });
      expect(missing.statusCode).toBe(400);
    }
    await grant(other);
    expect((await get(other)).statusCode).toBe(409);
    expect((await request(fields, other)).statusCode).toBe(409);
    expect((await decide(themeInput, 'revoke', other)).statusCode).toBe(409);
    expect((await dismiss(randomUUID(), other)).statusCode).toBe(409);
    expect(await list()).toEqual({
      accountId: actor.id,
      inputs: [themeInput],
      weekly: null,
      previous: [],
      manual: [],
    });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('rejects free text, unknown references and categories excluded by the generator', async () => {
    expect((await request({ ...fields, prompt: 'private' })).statusCode).toBe(400);
    expect((await request({ ...fields, themeApprovalId: undefined })).statusCode).toBe(400);
    await conflict(request({ ...fields, themeApprovalId: randomUUID() }));
    expect((await request({ ...fields, requestId: 'invalid' })).statusCode).toBe(400);
    expect((await request({ ...fields, themeId: randomUUID() })).statusCode).toBe(404);
    expect((await request({ ...fields, categoryId: 2_147_483_647 })).statusCode).toBe(404);
    const sports = await createCategory(t.db, { slug: 'sports', autoGenerationAllowed: true });
    const parent = await createCategory(t.db, { isActive: false });
    const alias = await createCategory(t.db, { slug: 'football' });
    for (const category of [
      await createCategory(t.db),
      sports,
      await createCategory(t.db, { nameKo: '국내 야구', autoGenerationAllowed: true }),
      await createCategory(t.db, { parentId: alias.id, autoGenerationAllowed: true }),
      await createCategory(t.db, { parentId: sports.id, autoGenerationAllowed: true }),
      await createCategory(t.db, { parentId: parent.id, autoGenerationAllowed: true }),
      await createCategory(t.db, { isActive: false, autoGenerationAllowed: true }),
    ]) {
      const response = await request({ ...fields, categoryId: category.id });
      expect(response.statusCode, response.body).toBe(400);
      expect(response.json()).toMatchObject({ error: { details: [{ path: ['categoryId'] }] } });
    }
    expect((await dismiss(randomUUID())).statusCode).toBe(404);
    expect(await t.db.select().from(seriesPlans)).toEqual([]);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('requires one decision about the exact saved fields and detects stale tabs across a revoke and reapproval', async () => {
    const other = await admin();
    const saved = await plan(request());
    const fresh = { ...fields, requestId: randomUUID() };
    await conflict(decide({ ...themeInput, title: '다른 제목' }, 'revoke'));
    await conflict(decide({ ...themeInput, startsAt: new Date().toISOString() }, 'revoke'));
    await conflict(decide({ ...themeInput, approvalId: randomUUID() }, 'revoke'));
    expect((await decide({ ...themeInput, targetId: randomUUID() }, 'revoke')).statusCode).toBe(
      404,
    );
    const revoked = await decided(decide(themeInput, 'revoke', other));
    expect(revoked).toEqual({
      ...themeInput,
      approvalId: null,
      lastRevokedId: fields.themeApprovalId,
    });
    await conflict(decide({ ...revoked, lastRevokedId: null }));
    await conflict(decide(revoked, 'revoke'));
    await conflict(request(fresh));
    const current = await decided(decide(revoked));
    expect(current.approvalId).not.toBe(fields.themeApprovalId);
    await conflict(decide(themeInput, 'revoke'));
    await conflict(request(fresh));
    await conflict(request({ ...fields, themeApprovalId: current.approvalId }));
    expect(await plan(request())).toEqual({ ...saved, status: 'invalid_input' });
    expect(enqueue.mock.calls).toEqual([[saved.id]]);
    const next = await plan(request({ ...fresh, themeApprovalId: current.approvalId }));
    expect(next.themeApprovalId).toBe(current.approvalId);
    expect(next.id).not.toBe(saved.id);

    const records = await t.db
      .select()
      .from(adminActions)
      .where(eq(adminActions.type, 'series_input_decide'));
    expect(records).toHaveLength(3);
    expect(records).toContainEqual(
      expect.objectContaining({
        adminId: other.id,
        targetType: 'theme',
        targetId: fields.themeId,
        payload: {
          kind: 'theme',
          decision: 'revoke',
          approvalId: fields.themeApprovalId,
          updatedAt: themeInput.updatedAt,
        },
      }),
    );
    expect(JSON.stringify(records)).not.toContain(themeName);
  });

  it('waits for a concurrent theme edit before authorizing a new request or requeuing a retry', async () => {
    const saved = await plan(request());
    enqueue.mockClear();
    const holder = await t.db.$client.connect();
    let retry: ReturnType<typeof request>;
    let fresh: ReturnType<typeof request>;
    try {
      await holder.query('BEGIN');
      await holder.query('UPDATE themes SET name = $1 WHERE id = $2', [
        '바뀐 이름',
        fields.themeId,
      ]);
      retry = request();
      fresh = request({ ...fields, requestId: randomUUID() });
      await waitForLockWaiter(holder, 'new request and retry behind pending theme edit', 2);
      await holder.query('COMMIT');
    } catch (error) {
      await holder.query('ROLLBACK');
      throw error;
    } finally {
      holder.release();
    }
    expect(await plan(retry)).toEqual({ ...saved, status: 'invalid_input' });
    await conflict(fresh);
    expect(enqueue).not.toHaveBeenCalled();
    expect(await t.db.select().from(seriesPlans)).toHaveLength(1);
  });

  it('rejects approvals from a different theme, after a rename and after restoring the old name', async () => {
    const sameName = await createTheme(t.db, { createdBy: actor.id, name: themeName });
    await conflict(request({ ...fields, themeId: sameName.id }));
    const target = eq(themes.id, fields.themeId);
    await t.db
      .update(themes)
      .set({ name: '바뀐 이름', updatedAt: new Date(themeInput.updatedAt) })
      .where(target);
    await t.db
      .update(themes)
      .set({ name: themeName, updatedAt: new Date(themeInput.updatedAt) })
      .where(target);
    const restored = (await list()).inputs.find((row) => row.targetId === fields.themeId)!;
    expect(restored).toEqual({
      ...themeInput,
      approvalId: null,
      lastRevokedId: fields.themeApprovalId,
    });
    await conflict(request());
    await conflict(decide({ ...restored, title: themeName + ' ' }));
    await conflict(decide({ ...restored, updatedAt: '2010-01-01T00:00:00.000Z' }));
    expect(enqueue).not.toHaveBeenCalled();
    const [left, right] = await Promise.all([decide(restored), decide(restored)]);
    expect([left.statusCode, right.statusCode].sort()).toEqual([201, 409]);
    expect(await t.db.select().from(seriesPlanApprovals)).toHaveLength(2);
  });

  it('shows only reviewable event fields, rejects altered dates and invalidates authorization on a source edit', async () => {
    const now = Date.now();
    const ongoing = await event(now - duration, now + duration);
    const future = await event(now + duration * 2, now + duration * 3);
    await event(now - 2 * duration, now - duration);
    await event(now, now + duration, true);
    const data = await list();
    expect(data.inputs.map((item) => item.targetId)).toEqual([
      fields.themeId,
      ongoing.id,
      future.id,
    ]);
    expect(JSON.stringify(data.inputs)).not.toContain('private');
    const input = data.inputs[1]!;
    expect(input).toEqual({
      kind: 'event',
      targetId: ongoing.id,
      updatedAt: ongoing.updatedAt.toISOString(),
      title: ongoing.title,
      startsAt: ongoing.startsAt.toISOString(),
      endsAt: ongoing.endsAt.toISOString(),
      approvalId: null,
      lastRevokedId: null,
    });
    await conflict(decide({ ...input, startsAt: null }));
    await conflict(decide({ ...input, endsAt: future.endsAt.toISOString() }));
    await conflict(decide({ ...input, title: '다른 발표' }));
    expect(
      (
        await post(path + '/inputs', {
          ...input,
          decision: 'approve_public_facts',
          memo: 'private',
        })
      ).statusCode,
    ).toBe(400);
    const approved = await decided(decide(input));
    expect(approved.approvalId).toBeTruthy();
    const [stored] = await t.db
      .select()
      .from(seriesPlanApprovals)
      .where(eq(seriesPlanApprovals.id, approved.approvalId!));
    expect(stored).toMatchObject({
      targetId: ongoing.id,
      approvedBy: actor.id,
      startsAt: ongoing.startsAt,
      endsAt: ongoing.endsAt,
      updatedAt: ongoing.updatedAt,
      title: ongoing.title,
      kind: 'event',
    });
    await conflict(request({ ...fields, themeApprovalId: approved.approvalId }));
    await t.db
      .update(calendarEvents)
      .set({ endsAt: new Date(now + duration + 60_000) })
      .where(eq(calendarEvents.id, ongoing.id));
    const edited = (await list()).inputs[1]!;
    expect(edited).toMatchObject({ approvalId: null, lastRevokedId: approved.approvalId });
    await conflict(decide(approved, 'revoke'));
    await conflict(decide({ ...edited, endsAt: approved.endsAt }));
    await decided(decide(edited));
    await t.db
      .update(calendarEvents)
      .set({ cancelledAt: new Date() })
      .where(eq(calendarEvents.id, ongoing.id));
    expect((await list()).inputs.map((item) => item.targetId)).toEqual([fields.themeId, future.id]);
    expect((await decide(edited)).statusCode).toBe(404);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('allows revocation of an ended event without permitting a new grant', async () => {
    const now = Date.now();
    const past = await event(now - 2 * duration, now - duration);
    const [grant] = await t.db
      .insert(seriesPlanApprovals)
      .values({
        kind: 'event',
        targetId: past.id,
        title: past.title,
        updatedAt: past.updatedAt,
        startsAt: past.startsAt,
        endsAt: past.endsAt,
        approvedBy: actor.id,
      })
      .returning();
    const input = (await list()).inputs[1]!;
    expect(input.approvalId).toBe(grant!.id);
    const revoked = await decided(decide(input, 'revoke'));
    expect((await list()).inputs).toEqual([themeInput]);
    await conflict(decide(revoked));
  });

  it('commits once before enqueue and recovers the same immutable request after a queue failure', async () => {
    enqueue.mockRejectedValueOnce(new Error('private Redis error'));
    const failed = await request();
    expect(failed.statusCode, failed.body).toBe(500);
    expect(failed.body).not.toContain('private Redis error');
    const saved = (await list()).manual[0]!;
    expect(saved).toMatchObject({
      ...fields,
      themeName,
      schedule: null,
      scheduledAt: null,
      status: 'queued',
      ideas: [],
    });
    expect(Date.parse(saved.until) - Date.parse(saved.createdAt)).toBe(duration);
    const retry = await plan(request({ ...fields, requestId: fields.requestId.toUpperCase() }));
    expect(retry).toEqual(saved);
    expect(enqueue.mock.calls).toEqual([[saved.id], [saved.id]]);
    await conflict(request({ ...fields, categoryId: fields.categoryId + 1 }));
    await conflict(request({ ...fields, themeId: randomUUID() }));
    await conflict(request({ ...fields, themeApprovalId: randomUUID() }));
    await t.db.update(themes).set({ name: '바뀐 이름' }).where(eq(themes.id, fields.themeId));
    expect((await list()).manual[0]).toEqual({ ...saved, status: 'invalid_input' });
    expect(await plan(request())).toEqual({ ...saved, status: 'invalid_input' });
    await t.db.insert(claudeRuns).values(run(saved.id, 'disabled'));
    expect(await plan(request())).toEqual({ ...saved, status: 'disabled' });
    expect(enqueue).toHaveBeenCalledTimes(2);
    const records = await t.db
      .select()
      .from(adminActions)
      .where(eq(adminActions.type, 'series_plan_request'));
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      adminId: actor.id,
      targetType: 'series_plan',
      targetId: saved.id,
      payload: { themeId: fields.themeId, categoryId: fields.categoryId },
    });
    expect(JSON.stringify(records[0])).not.toContain(themeName);
  });

  it('deduplicates concurrent requests per admin and returns only the viewer’s own retry keys', async () => {
    const other = await admin();
    const [a, b] = await Promise.all([plan(request()), plan(request())]);
    expect(a).toEqual(b);
    const c = await plan(request(fields, other));
    expect(c.id).not.toBe(a.id);
    expect(await t.db.select().from(seriesPlans)).toHaveLength(2);
    expect(
      await t.db.select().from(adminActions).where(eq(adminActions.type, 'series_plan_request')),
    ).toHaveLength(2);
    expect((await list()).manual).toEqual(expect.arrayContaining([a, { ...c, requestId: null }]));
    expect((await list(other)).manual).toEqual(
      expect.arrayContaining([c, { ...a, requestId: null }]),
    );
    await t.db.insert(claudeRuns).values(run(a.id, 'running'));
    enqueue.mockClear();
    expect((await plan(request())).status).toBe('running');
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('keeps the latest weekly slot and older unresolved plans, applying the recent limit to whole requests', async () => {
    const schedule = { calendar: [], occurrences: [] };
    const weekly = [7, 14, 21].map((day) => {
      const scheduledAt = new Date(Date.UTC(2030, 0, day));
      return {
        id: randomUUID(),
        scheduledAt,
        until: new Date(scheduledAt.getTime() + duration),
        schedule,
      };
    });
    const manual = Array.from({ length: 24 }, (_, index) => {
      const createdAt = new Date(Date.UTC(2029, 0, 1 + index));
      return {
        ...fields,
        requestId: randomUUID(),
        id: randomUUID(),
        requestedBy: actor.id,
        themeName,
        createdAt,
        until: new Date(createdAt.getTime() + duration),
      };
    });
    await t.db.insert(seriesPlans).values(weekly);
    await t.db.insert(seriesPlans).values(manual);
    await t.db
      .insert(claudeRuns)
      .values([
        run(weekly[0]!.id, 'succeeded', 'scheduled'),
        run(weekly[1]!.id, 'disabled', 'scheduled'),
        run(weekly[2]!.id, 'disabled', 'scheduled'),
        run(manual[0]!.id, 'succeeded'),
        run(manual[1]!.id, 'running'),
        ...manual.slice(3).map((row) => run(row.id, 'disabled')),
      ]);
    const old = await suggest(weekly[0]!.id);
    const first = await suggest(manual[0]!.id);
    const second = await suggest(manual[0]!.id);
    await plan(dismiss(first.id));
    const data = await list();
    expect(data.weekly).toMatchObject({
      id: weekly[2]!.id,
      status: 'disabled',
      schedule,
      requestId: null,
    });
    expect(data.previous.map((row) => row.id)).toEqual([weekly[0]!.id]);
    expect(data.manual.map((row) => row.id)).toEqual([
      ...manual
        .slice(4)
        .reverse()
        .map((row) => row.id),
      manual[2]!.id,
      manual[1]!.id,
      manual[0]!.id,
    ]);
    expect(data.manual.at(-1)?.ideas).toHaveLength(2);
    await plan(dismiss(second.id));
    await plan(dismiss(old.id));
    const updated = await list();
    expect(updated.previous).toEqual([]);
    expect(updated.manual).toHaveLength(22);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('records a single dismissal and prevents conversion or another decision', async () => {
    const idea = await successfulIdea();
    const other = await admin();
    const saved = await plan(dismiss(idea.id, other));
    expect(saved).toMatchObject({
      id: idea.planId,
      requestId: null,
      status: 'succeeded',
      ideas: [{ id: idea.id, dismissed: true, seriesId: null, suggestion: idea.suggestion }],
    });
    await conflict(dismiss(idea.id));
    await conflict(create(await draft(idea.id)));
    expect(await t.db.select().from(schema.series)).toEqual([]);
    const rows = await t.db
      .select()
      .from(adminActions)
      .where(eq(adminActions.type, 'series_idea_dismiss'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      adminId: other.id,
      targetType: 'series_idea',
      targetId: idea.id,
      payload: { planId: idea.planId },
    });
  });

  it('keeps the suggested category and requested theme, letting the admin supply an ordinary draft rule', async () => {
    const idea = await successfulIdea();
    const body = await draft(idea.id);
    const other = await createTheme(t.db, { createdBy: actor.id });
    const category = await createCategory(t.db, { autoGenerationAllowed: true });
    expect((await create({ ...body, ideaId: randomUUID() })).statusCode).toBe(404);
    expect((await create({ ...body, themeId: other.id })).statusCode).toBe(400);
    expect((await create({ ...body, categoryId: category.id })).statusCode).toBe(400);
    expect((await create({ ...body, sourceId: 2_147_483_647 })).statusCode).toBe(404);
    const response = await create(body);
    expect(response.statusCode, response.body).toBe(201);
    const result = seriesDetailSchema.parse(response.json<{ data: unknown }>().data);
    expect(result.series).toMatchObject({
      state: 'draft',
      name: body.name,
      themeId: fields.themeId,
    });
    expect(result.versions[0]?.rule).toEqual(body.rule);
    expect(result.occurrences).toEqual([]);
    expect((await list()).manual[0]?.ideas[0]).toMatchObject({
      id: idea.id,
      seriesId: result.series.id,
      dismissed: false,
    });
    await conflict(create(body));
    await conflict(dismiss(idea.id));
    const actions = await t.db
      .select()
      .from(adminActions)
      .where(eq(adminActions.type, 'series_create'));
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      targetId: result.series.id,
      adminId: actor.id,
      payload: { ideaId: idea.id, planId: idea.planId },
    });
    expect(await t.db.select().from(schema.markets)).toEqual([]);
  });

  it('lets a human place a scheduled suggestion in a theme while keeping its category', async () => {
    const scheduledAt = new Date('2030-01-07T00:00:00Z');
    const id = randomUUID();
    await t.db.insert(seriesPlans).values({
      id,
      scheduledAt,
      until: new Date(scheduledAt.getTime() + duration),
      schedule: { calendar: [], occurrences: [] },
    });
    await t.db.insert(claudeRuns).values(run(id, 'succeeded', 'scheduled'));
    const idea = await suggest(id);
    const body = await draft(idea.id);
    const other = await createCategory(t.db);
    expect((await create({ ...body, categoryId: other.id })).statusCode).toBe(400);
    const response = await create(body);
    expect(response.statusCode, response.body).toBe(201);
    const { series } = seriesDetailSchema.parse(response.json<{ data: unknown }>().data);
    expect(series).toMatchObject({ state: 'draft', themeId: body.themeId });
    expect((await list()).weekly?.ideas[0]?.seriesId).toBe(series.id);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('serializes competing administrators deciding the same suggestion', async () => {
    const idea = await successfulIdea();
    const other = await admin();
    const body = await draft(idea.id);
    const results = await Promise.all([create(body), create(body, other), dismiss(idea.id, other)]);
    expect(results.map((response) => response.statusCode).sort()).toEqual([201, 409, 409]);
    const [stored] = await t.db.select().from(seriesIdeas).where(eq(seriesIdeas.id, idea.id));
    const actions = await t.db
      .select()
      .from(adminActions)
      .where(inArray(adminActions.type, ['series_create', 'series_idea_dismiss']));
    expect(actions).toHaveLength(1);
    expect(stored!.decidedBy).toBe(actions[0]!.adminId);
    expect(stored!.seriesId ?? stored!.id).toBe(actions[0]!.targetId);
    expect(await t.db.select().from(schema.series)).toHaveLength(stored!.seriesId ? 1 : 0);
  });
});
