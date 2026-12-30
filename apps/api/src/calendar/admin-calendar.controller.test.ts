import { randomUUID } from 'node:crypto';
import { lockAdminRoles, schema } from '@buddha/db';
import { completeOnboarding, createCategory, createUser } from '@buddha/db/test';
import {
  adminCalendarEventSchema,
  type AdminCalendarEvent,
  type SaveCalendarEventBody,
  type WithoutExpectedAccount,
} from '@buddha/shared';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AdminGuard } from '../auth/admin.guard.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { hasTestInfra } from '../test/setup-env.js';
import { waitForLockWaiter } from '../test/wait.js';

const path = '/api/v1/admin/calendar';
const origin = 'http://localhost:3000';
const {
  adminActions,
  allowedSources,
  calendarEvents,
  calendarEventAdmins,
  calendarEventSources,
  profiles,
} = schema;
type Fields = WithoutExpectedAccount<SaveCalendarEventBody>;

describe.skipIf(!hasTestInfra)('operations calendar for admins (#435)', () => {
  let t: TestApp;
  let actor: TestUser;
  let fields: Fields;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });
  async function grant(user: TestUser) {
    await t.db.update(profiles).set({ role: 'admin' }).where(eq(profiles.userId, user.id));
    await t.app.get(AdminGuard).invalidate(user.id);
  }
  beforeEach(async () => {
    await t.reset();
    actor = await signUpTestUser(t);
    await grant(actor);
    await completeOnboarding(t.db, { userId: actor.id });
    const category = await createCategory(t.db, { nameKo: '교육' });
    fields = {
      title: '시험 결과 발표',
      categoryId: category.id,
      respondFrom: '2027-11-03T14:30:00.000Z',
      startsAt: '2027-11-17T14:30:00.000Z',
      endsAt: '2027-11-17T15:30:00.000Z',
      keywords: ['성적 발표', '교육부'],
      memo: '발표 시각을 확인합니다.',
      sourceIds: [],
      adminIds: [actor.id],
    };
  });

  async function source(domain: string, enabled: boolean) {
    const [row] = await t.db
      .insert(allowedSources)
      .values({
        name: domain,
        kind: 'official',
        domain,
        enabled,
        expectedIntervalMinutes: 60,
      })
      .returning();
    return row!.id;
  }

  function send(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    target: string | AdminCalendarEvent = '',
    body: Fields = fields,
    user: TestUser = actor,
    shown: string = user.id,
  ) {
    // A bare id is used only for malformed or missing resources and access checks.
    const { id, updatedAt: expectedUpdatedAt } =
      typeof target === 'string' ? { id: target, updatedAt: '2027-01-01T00:00:00.000Z' } : target;
    const suffix = id ? '/' + id : '';
    const query =
      method === 'DELETE'
        ? '?' + new URLSearchParams({ expectedAccountId: shown, expectedUpdatedAt }).toString()
        : '';
    return t.app.inject({
      method,
      url: path + suffix + query,
      headers: { origin, cookie: user.cookie },
      ...(method === 'POST' || method === 'PUT'
        ? {
            payload: {
              ...body,
              expectedAccountId: shown,
              ...(method === 'PUT' ? { expectedUpdatedAt } : {}),
            },
          }
        : {}),
    });
  }

  async function create(body = fields): Promise<AdminCalendarEvent> {
    const response = await send('POST', '', body);
    expect(response.statusCode, response.body).toBe(201);
    return adminCalendarEventSchema.parse(response.json<{ data: unknown }>().data);
  }

  async function list(): Promise<AdminCalendarEvent[]> {
    const response = await send('GET');
    expect(response.statusCode, response.body).toBe(200);
    return adminCalendarEventSchema.array().parse(response.json<{ data: unknown }>().data);
  }

  function records() {
    return t.db
      .select()
      .from(adminActions)
      .where(eq(adminActions.targetType, 'calendar_event'))
      .orderBy(asc(adminActions.createdAt));
  }

  it('saves multiple duty admins and source links without enabling collection, auditing only real changes', async () => {
    const second = await signUpTestUser(t);
    await grant(second);
    await completeOnboarding(t.db, { userId: second.id });
    const first = await source('a.example', true);
    const disabled = await source('b.example', false);
    const original = {
      ...fields,
      sourceIds: [first, disabled],
      adminIds: [actor.id, second.id].sort(),
    };
    const event = await create({
      ...original,
      title: '  시험  결과 발표 ',
      keywords: ['성적  발표', '교육부'],
    });
    expect(event).toMatchObject({
      title: fields.title,
      category: { id: fields.categoryId, nameKo: '교육' },
      respondFrom: fields.respondFrom,
      startsAt: fields.startsAt,
      endsAt: fields.endsAt,
      keywords: fields.keywords,
      memo: fields.memo,
      updatedBy: { id: actor.id },
      sources: [
        { id: first, name: 'a.example', domain: 'a.example', enabled: true },
        { id: disabled, name: 'b.example', domain: 'b.example', enabled: false },
      ],
    });
    expect(event.admins.map((admin) => admin.id).sort()).toEqual(original.adminIds);
    expect(event.admins.every((admin) => admin.active)).toBe(true);
    expect(await list()).toEqual([event]);
    const same = await send(
      'PUT',
      event,
      {
        ...original,
        respondFrom: '2027-11-03T14:30:00Z',
        startsAt: '2027-11-17T14:30:00Z',
        sourceIds: [...original.sourceIds].reverse(),
        adminIds: [...original.adminIds].reverse(),
      },
      second,
    );
    expect(same.statusCode, same.body).toBe(200);
    expect(same.json<{ data: AdminCalendarEvent }>().data).toEqual(event);
    expect(await records()).toHaveLength(1);

    const changes = {
      sourceIds: [disabled],
      adminIds: [second.id],
      respondFrom: '2027-11-10T00:00:00.000Z',
      memo: '',
      keywords: ['교육부'],
    };
    const response = await send('PUT', event, { ...original, ...changes }, second);
    expect(response.statusCode, response.body).toBe(200);
    const updated = response.json<{ data: AdminCalendarEvent }>().data;
    expect(updated).toMatchObject({
      id: event.id,
      sources: [{ id: disabled, enabled: false }],
      admins: [{ id: second.id, active: true }],
      respondFrom: changes.respondFrom,
      startsAt: fields.startsAt,
      keywords: changes.keywords,
      memo: '',
      updatedBy: { id: second.id },
    });
    expect(await list()).toEqual([updated]);
    const history = await records();
    expect(history).toMatchObject([
      { type: 'calendar_event_create', targetId: event.id, adminId: actor.id },
      { type: 'calendar_event_update', targetId: event.id, adminId: second.id },
    ]);
    expect(history[0]!.payload).toEqual({ after: original });
    expect(history[0]!.createdAt.toISOString()).toBe(event.updatedAt);
    expect(history[1]!.payload).toEqual({
      before: {
        sourceIds: original.sourceIds,
        adminIds: original.adminIds,
        respondFrom: fields.respondFrom,
        memo: fields.memo,
        keywords: fields.keywords,
      },
      after: changes,
    });
    expect(history[1]!.createdAt.toISOString()).toBe(updated.updatedAt);
  });

  it('orders explicit windows by start and id, including ties and irregular dates', async () => {
    const late = await create();
    const early = await create({
      ...fields,
      respondFrom: '2027-01-06T03:04:05.006Z',
      startsAt: '2027-01-06T03:04:05.006Z',
      endsAt: '2027-01-06T03:04:05.007Z',
      keywords: [],
      memo: '',
    });
    const tie = await create({ ...fields, title: '다른 일정' });
    expect((await list()).map(({ id }) => id)).toEqual([early.id, ...[late.id, tie.id].sort()]);
    const revised = await send('PUT', early, fields);
    expect(revised.statusCode, revised.body).toBe(200);
    expect((await list()).map(({ id }) => id)).toEqual([early.id, late.id, tie.id].sort());
  });

  it('refuses a stale memo edit and cancellation after another admin reassigns night duty', async () => {
    const second = await signUpTestUser(t);
    await grant(second);
    await completeOnboarding(t.db, { userId: second.id });
    const opened = await create();
    const reassigned = { ...fields, adminIds: [second.id] };
    const saved = await send('PUT', opened, reassigned, second);
    expect(saved.statusCode, saved.body).toBe(200);
    const latest = saved.json<{ data: AdminCalendarEvent }>().data;
    expect(Date.parse(latest.updatedAt)).toBeGreaterThan(Date.parse(opened.updatedAt));
    expect(latest.admins).toMatchObject([{ id: second.id, active: true }]);
    for (const response of [
      await send('PUT', opened, { ...fields, memo: '이전 화면의 변경' }),
      await send('PUT', opened, reassigned),
      await send('DELETE', opened),
    ]) {
      expect(response.statusCode, response.body).toBe(409);
      expect(response.json()).toMatchObject({
        error: { code: 'CALENDAR_EDIT_CONFLICT', details: { updatedAt: latest.updatedAt } },
      });
    }
    expect(await list()).toEqual([latest]);
    expect(await records()).toHaveLength(2);
    expect((await send('DELETE', latest)).statusCode).toBe(200);
    expect(await list()).toEqual([]);
  });

  it('checks the revision under the event lock so only one concurrent edit commits', async () => {
    const opened = await create();
    const holder = await t.db.$client.connect();
    const pending: ReturnType<typeof send>[] = [];
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM calendar_events WHERE id = $1 FOR NO KEY UPDATE', [
        opened.id,
      ]);
      for (const memo of ['첫째 변경', '둘째 변경']) {
        pending.push(send('PUT', opened, { ...fields, memo }));
      }
      await waitForLockWaiter(holder, 'both calendar edits behind the same event lock', 2);
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
    const responses = await Promise.all(pending);
    expect(responses.map((res) => res.statusCode).sort()).toEqual([200, 409]);
    const winner = responses
      .find((res) => res.statusCode === 200)!
      .json<{ data: AdminCalendarEvent }>().data;
    expect(responses.find((res) => res.statusCode === 409)!.json()).toMatchObject({
      error: { code: 'CALENDAR_EDIT_CONFLICT', details: { updatedAt: winner.updatedAt } },
    });
    expect(await list()).toEqual([winner]);
    const history = await records();
    expect(history).toHaveLength(2);
    expect(history[1]!.payload).toEqual({
      before: { memo: fields.memo },
      after: { memo: winner.memo },
    });
  });

  it('requires a valid revision in the edit body and cancellation query', async () => {
    const opened = await create();
    const url = path + '/' + opened.id;
    const headers = { origin, cookie: actor.cookie };
    for (const expectedUpdatedAt of [undefined, 'invalid']) {
      const params: Record<string, string> = { expectedAccountId: actor.id };
      if (expectedUpdatedAt !== undefined) params.expectedUpdatedAt = expectedUpdatedAt;
      const query = new URLSearchParams(params);
      for (const response of [
        await t.app.inject({ method: 'PUT', url, headers, payload: { ...fields, ...params } }),
        await t.app.inject({ method: 'DELETE', url: url + '?' + query.toString(), headers }),
      ]) {
        expect(response.statusCode, response.body).toBe(400);
        const { error } = response.json<{
          error: { code: string; details: { path: string[] }[] };
        }>();
        expect(error.code).toBe('VALIDATION_ERROR');
        expect(error.details.map((detail) => detail.path)).toContainEqual(['expectedUpdatedAt']);
      }
    }
    expect(await list()).toEqual([opened]);
    expect(await records()).toHaveLength(1);
  });

  it('cancels once under contention and preserves the event, its links and actor', async () => {
    const linked = await source('calendar.example', false);
    const event = await create({ ...fields, sourceIds: [linked] });
    const responses = await Promise.all([send('DELETE', event), send('DELETE', event)]);
    expect(responses.map((res) => res.statusCode).sort()).toEqual([200, 404]);
    expect(responses.find((res) => res.statusCode === 200)!.json()).toMatchObject({
      data: { id: event.id },
    });
    expect(await list()).toEqual([]);
    expect((await send('PUT', event)).statusCode).toBe(404);
    const [stored] = await t.db.select().from(calendarEvents);
    expect(stored!.cancelledAt).toBeInstanceOf(Date);
    expect(stored!.updatedAt).toEqual(stored!.cancelledAt);
    expect(await t.db.select().from(calendarEventSources)).toEqual([
      { eventId: event.id, sourceId: linked },
    ]);
    expect(await t.db.select().from(calendarEventAdmins)).toEqual([
      { eventId: event.id, adminId: actor.id },
    ]);
    const history = await records();
    expect(history).toHaveLength(2);
    expect(history[1]).toMatchObject({
      type: 'calendar_event_cancel',
      targetId: event.id,
      adminId: actor.id,
      createdAt: stored!.cancelledAt,
      payload: {
        before: { cancelledAt: null },
        after: { cancelledAt: stored!.cancelledAt!.toISOString() },
      },
    });
  });

  it('refuses missing references and invalid windows or links without partial edits', async () => {
    const { user } = await createUser(t.db);
    const linked = await source('calendar.example', true);
    const event = await create({ ...fields, sourceIds: [linked] });
    for (const [field, value, status] of [
      ['categoryId', 2147483647, 404],
      ['sourceIds', [linked, 2147483647], 404],
      ['sourceIds', [linked, linked], 400],
      ['adminIds', [actor.id, user.id], 400],
      ['adminIds', [randomUUID()], 400],
      ['adminIds', [], 400],
      ['adminIds', [actor.id, actor.id], 400],
      ['endsAt', fields.startsAt, 400],
      ['respondFrom', '2027-11-17T14:30:00.001Z', 400],
      ['keywords', ['성과', ' 성과 '], 400],
    ] as const) {
      const bad = { ...fields, title: '저장되지 않는 변경', [field]: value };
      const response = await send('PUT', event, bad);
      expect(response.statusCode, response.body).toBe(status);
      expect(response.json()).toMatchObject({
        error: {
          code: status === 404 ? 'NOT_FOUND' : 'VALIDATION_ERROR',
          details: [{ path: [field] }],
        },
      });
    }
    expect((await send('POST', '', { ...fields, adminIds: [user.id] })).statusCode).toBe(400);
    expect((await send('PUT', 'x')).statusCode).toBe(400);
    expect((await send('DELETE', randomUUID())).statusCode).toBe(404);
    expect(await records()).toHaveLength(1);
    expect(await list()).toEqual([event]);
  });

  it('keeps a former admin visible until reassigned and checks their current role on each save', async () => {
    const { user } = await createUser(t.db, { role: 'admin' });
    const assigned = { ...fields, adminIds: [user.id] };
    const event = await create(assigned);
    await t.db.update(profiles).set({ role: 'user' }).where(eq(profiles.userId, user.id));
    expect(await list()).toMatchObject([{ admins: [{ id: user.id, active: false }] }]);
    expect((await send('PUT', event, assigned)).statusCode).toBe(400);
    const reassigned = await send('PUT', event, fields);
    expect(reassigned.statusCode, reassigned.body).toBe(200);
    expect(await list()).toMatchObject([{ admins: [{ id: actor.id, active: true }] }]);
    expect(await records()).toHaveLength(2);
  });

  it.each(['actor', 'assignee'])(
    'waits for an in-flight revocation of the %s before writing',
    async (who) => {
      const { user } = await createUser(t.db, { role: 'admin' });
      const observer = await t.db.$client.connect();
      const held = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const revoke = t.db.transaction(async (tx) => {
        await lockAdminRoles(tx, 'exclusive');
        await tx
          .update(profiles)
          .set({ role: 'user' })
          .where(eq(profiles.userId, who === 'actor' ? actor.id : user.id));
        held.resolve();
        await release.promise;
      });
      try {
        await Promise.race([held.promise, revoke]);
        const pending = send('POST', '', { ...fields, adminIds: [user.id] });
        await waitForLockWaiter(observer, 'calendar save behind role revocation');
        release.resolve();
        await revoke;
        expect((await pending).statusCode).toBe(who === 'actor' ? 403 : 400);
      } finally {
        release.resolve();
        observer.release();
        await revoke;
      }
      expect(await t.db.select().from(calendarEvents)).toEqual([]);
      expect(await records()).toEqual([]);
    },
  );

  it('checks the session, role, onboarding, origin and account shown for every write', async () => {
    const other = await signUpTestUser(t);
    const id = randomUUID();
    expect((await t.app.inject({ method: 'GET', url: path })).statusCode).toBe(401);
    for (const method of ['GET', 'POST', 'PUT', 'DELETE'] as const) {
      const target = method === 'PUT' || method === 'DELETE' ? id : '';
      expect((await send(method, target, fields, other)).statusCode).toBe(403);
      if (method === 'GET') continue;
      const changed = await send(method, target, fields, actor, other.id);
      expect(changed.statusCode).toBe(403);
      expect(changed.json()).toMatchObject({
        error: { code: 'FORBIDDEN', details: [{ path: ['expectedAccountId'] }] },
      });
    }
    await grant(other);
    expect((await send('GET', '', fields, other)).statusCode).toBe(409);
    expect((await send('POST', '', fields, other)).statusCode).toBe(409);
    const missing = await t.app.inject({
      method: 'DELETE',
      url: path + '/' + id,
      headers: { origin, cookie: actor.cookie },
    });
    expect(missing.statusCode).toBe(400);
    const foreign = await t.app.inject({
      method: 'POST',
      url: path,
      headers: { origin: 'https://other.example', cookie: actor.cookie },
      payload: { ...fields, expectedAccountId: actor.id },
    });
    expect(foreign.statusCode).toBe(403);
    expect(await records()).toEqual([]);
    expect(await list()).toEqual([]);
  });
});
