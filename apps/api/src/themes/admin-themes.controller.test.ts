/**
 * 테마 (#81) for admins against the docker `test` profile: making, editing, publishing and
 * unpublishing a theme, putting markets in and taking them out, and the page's notices
 * (`/admin/themes`). Owner decisions under test (ADR-0069 decision 4, the #81 rows): admins only;
 * free composition (any market status, no cap, a market in several themes, editable after the
 * period); unpublished, never deleted; the admin and the time recorded for every change and
 * nothing else; a theme touches none of its markets. And of 2026-10-19 (ADR-0088): the period in
 * Korean dates, a notice hidden and never deleted, the slug chosen at creation and fixed once
 * published, a publish only with a market in it. And: every write that changes nothing records
 * nothing. Skips when TEST_* are unset.
 */
import { clockTimestamp, schema } from '@buddha/db';
import {
  closeAccount,
  completeOnboarding,
  createCategory,
  createMarket,
  createTheme,
  createThemeMarket,
  createThemeNotice,
  TEST_PRICE_PROTECTION_TICKS,
  giveFixtureLiquidity,
} from '@buddha/db/test';
import {
  PUBLIC_MARKET_STATUSES,
  koreanDateAt,
  type AdminFeaturedTheme,
  type AdminTheme,
  type AdminThemeMarket,
  type AdminThemeSummary,
  type Theme,
} from '@buddha/shared';
import { randomUUID } from 'node:crypto';
import { asc, eq, like } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminGuard } from '../auth/admin.guard.js';
import type * as Clock from '../infra/db/clock.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { hasTestInfra } from '../test/setup-env.js';
import { waitForLockWaiter } from '../test/wait.js';
import { ThemeAdminService } from './theme-admin.service.js';
import { dateOfEpochDay, epochDayOf } from './theme-rows.js';

/**
 * The database clock as the services read it (`clockTimestamp`), moved by `clock.shiftMs` — a
 * negative shift is a clock that stepped back — and, for the next read alone, held after it by
 * `clock.hold`: a write that has read its clock and not yet written (#409).
 */
const clock = vi.hoisted(() => ({
  shiftMs: 0,
  hold: null as (() => Promise<void>) | null,
}));
vi.mock('../infra/db/clock.js', async (importOriginal) => {
  const actual = await importOriginal<typeof Clock>();
  return {
    ...actual,
    clockTimestamp: async (tx: Clock.StatementExecutor) => {
      const read = new Date((await actual.clockTimestamp(tx)).getTime() + clock.shiftMs);
      const hold = clock.hold;
      clock.hold = null;
      await hold?.();
      return read;
    },
  };
});

const ORIGIN = 'http://localhost:3000';
const jsonHeaders = { origin: ORIGIN, 'content-type': 'application/json' };

type ErrorBody = {
  error: { code: string; message: string; details?: { path: (string | number)[] }[] };
};

describe.skipIf(!hasTestInfra)('themes for admins (integration)', () => {
  let t: TestApp;
  let admin: TestUser;
  let other: TestUser;
  let member: TestUser;
  let category: { id: number };

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t?.close(); // undefined when beforeAll timed out waiting for the file lock
  });
  beforeEach(async () => {
    clock.shiftMs = 0;
    clock.hold = null;
    await t.reset();
    admin = await signUpTestUser(t);
    other = await signUpTestUser(t);
    member = await signUpTestUser(t);
    for (const user of [admin, other]) {
      await t.db
        .update(schema.profiles)
        .set({ role: 'admin' })
        .where(eq(schema.profiles.userId, user.id));
      // The guard caches roles for 60 s (PLAN 10.5); the promotion above happened behind it.
      await t.app.get(AdminGuard).invalidate(user.id);
      // Past the onboarding, as every /admin route asks of an admin (ADR-0072, admin-access.test).
      await completeOnboarding(t.db, { userId: user.id });
    }
    category = await createCategory(t.db, { slug: 'economy', nameKo: '경제' });
  });

  const market = (input: Parameters<typeof createMarket>[1] = {}) =>
    createMarket(t.db, { createdBy: admin.id, categoryId: category.id, ...input });

  /** The account a cookie of this suite signs in as; none for a visitor. */
  const accountOf = (cookie: string | null) =>
    [admin, other, member].find((user) => user.cookie === cookie)?.id;
  /**
   * A request as the screen sends it. A write names the admin on screen (ADR-0092) — the cookie's
   * own account unless `shown` says another, `null` for none: in the body of a POST, a PATCH or a
   * PUT (the bodiless transitions too), in the query of a DELETE.
   */
  const send = (
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    payload?: object,
    /** `null` for a visitor with no session; the admin's by default. */
    cookie: string | null = admin.cookie,
    shown: string | null | undefined = accountOf(cookie),
  ) => {
    const named = method === 'GET' || shown == null ? undefined : shown;
    const body =
      (method === 'POST' || method === 'PATCH' || method === 'PUT') && named !== undefined
        ? { ...payload, expectedAccountId: named }
        : payload;
    const query =
      method === 'DELETE' && named !== undefined
        ? `?expectedAccountId=${encodeURIComponent(named)}`
        : '';
    return t.app.inject({
      method,
      url: `/api/v1${url}${query}`,
      headers: {
        ...(body === undefined ? { origin: ORIGIN } : jsonHeaders),
        ...(cookie ? { cookie } : {}),
      },
      ...(body === undefined ? {} : { payload: body }),
    });
  };

  const data = <T>(res: { json: <U>() => U }) => res.json<{ data: T }>().data;
  const errorOf = (res: { json: <U>() => U }) => res.json<ErrorBody>().error;

  /** The Korean date `days` from `date`. */
  const shift = (date: string, days: number) => dateOfEpochDay(epochDayOf(date) + days);
  /** A period of Korean dates around today (KST): 진행 중 from yesterday for a week. */
  async function period(offsetDays = 0) {
    const today = shift(koreanDateAt(await clockTimestamp(t.db)), offsetDays);
    return { startDate: shift(today, -1), endDate: shift(today, 7) };
  }

  let slugs = 0;
  async function create(input: Partial<{ slug: string; name: string; intro: string }> = {}) {
    slugs += 1;
    const res = await send('POST', '/admin/themes', {
      slug: input.slug ?? `theme-${String(slugs)}`,
      name: input.name ?? '노벨상 주간',
      intro: input.intro ?? '수상자를 두고 거래하는 시장 모음',
      ...(await period()),
    });
    expect(res.statusCode).toBe(201);
    return data<AdminTheme>(res);
  }

  /** Puts a fresh open market in the theme without a record, so the theme may be published. */
  async function withMarket(themeId: string) {
    const linked = await market();
    await createThemeMarket(t.db, { themeId, marketId: linked.id, createdBy: admin.id });
    return linked;
  }

  async function actions() {
    return t.db
      .select()
      .from(schema.adminActions)
      .where(like(schema.adminActions.type, 'theme_%'))
      .orderBy(asc(schema.adminActions.createdAt));
  }
  const types = async () => (await actions()).map((row) => row.type);

  async function nicknameOf(userId: string) {
    const [row] = await t.db
      .select({ nickname: schema.profiles.nickname })
      .from(schema.profiles)
      .where(eq(schema.profiles.userId, userId));
    return row!.nickname;
  }

  /** The public page's status code: 200 while published, 404 otherwise. */
  const publicStatus = async (id: string) =>
    (await t.app.inject({ method: 'GET', url: `/api/v1/themes/${id}` })).statusCode;

  it('creates an unpublished theme and records who and when, with what it wrote', async () => {
    const theme = await create({
      slug: '2026-노벨상',
      name: '  노벨상 주간 ',
      intro: '첫 줄\n둘째 줄',
    });
    expect(theme).toMatchObject({
      slug: '2026-노벨상',
      name: '노벨상 주간',
      intro: '첫 줄\n둘째 줄',
      status: 'ongoing',
      publishedAt: null,
      firstPublishedAt: null,
      createdBy: { id: admin.id, nickname: await nicknameOf(admin.id) },
      notices: [],
    });
    // Not public until it is published.
    expect(await publicStatus(theme.id)).toBe(404);

    const [audit] = await actions();
    expect(audit).toMatchObject({
      adminId: admin.id,
      type: 'theme_create',
      targetType: 'theme',
      targetId: theme.id,
      payload: {
        slug: '2026-노벨상',
        name: '노벨상 주간',
        intro: '첫 줄\n둘째 줄',
        startDate: theme.startDate,
        endDate: theme.endDate,
      },
    });
    // One clock reading for the row and its record; no reason is asked or kept, and the keys
    // are the ones ADMIN_ACTION_TYPES documents.
    expect(audit!.createdAt.toISOString()).toBe(theme.createdAt);
    expect(Object.keys(audit!.payload ?? {}).sort()).toEqual([
      'endDate',
      'intro',
      'name',
      'slug',
      'startDate',
    ]);
  });

  it('refuses a theme without its fields, with a period that ends before it starts or a taken slug', async () => {
    const { startDate, endDate } = await period();
    const base = { slug: 'nobel-week', name: '테마', intro: '소개', startDate, endDate };
    for (const body of [
      { ...base, name: ' ' },
      { ...base, intro: '' },
      { slug: 'nobel-week', name: '테마', intro: '소개', startDate },
      { name: '테마', intro: '소개', startDate, endDate },
      { ...base, slug: 'No Spaces' },
      { ...base, endDate: shift(startDate, -1) },
      { ...base, startDate: `${startDate}T00:00:00Z` },
    ]) {
      const res = await send('POST', '/admin/themes', body);
      expect(res.statusCode).toBe(400);
      expect(errorOf(res).code).toBe('VALIDATION_ERROR');
    }
    const backwards = await send('POST', '/admin/themes', {
      ...base,
      endDate: shift(startDate, -1),
    });
    expect(errorOf(backwards).details?.map((detail) => detail.path)).toEqual([['endDate']]);
    expect(await t.db.select().from(schema.themes)).toEqual([]);
    expect(await actions()).toEqual([]);
    // A one-day theme is a period: both days are in it.
    const oneDay = await send('POST', '/admin/themes', { ...base, endDate: startDate });
    expect(oneDay.statusCode).toBe(201);
    // The address is one theme's: another theme asking for it is told which field.
    const taken = await send('POST', '/admin/themes', { ...base, name: '다른 테마' });
    expect(taken.statusCode).toBe(400);
    expect(errorOf(taken).details).toEqual([{ path: ['slug'], message: 'already exists' }]);
    expect(await types()).toEqual(['theme_create']);
  });

  it('takes the dates from 2000-01-01 to 2100-12-31 and refuses others naming the field, the year 0000 too and not as a 500 (owner decision 2026-10-19, second round)', async () => {
    const base = { slug: 'far-dates', name: '테마', intro: '소개' };
    for (const [field, body] of [
      ['startDate', { startDate: '1999-12-31', endDate: '2026-10-20' }],
      ['endDate', { startDate: '2026-10-20', endDate: '2101-01-01' }],
      ['startDate', { startDate: '0000-01-01', endDate: '2026-10-20' }],
      ['endDate', { startDate: '2000-01-01', endDate: '9999-12-31' }],
    ] as const) {
      const res = await send('POST', '/admin/themes', { ...base, ...body });
      expect(res.statusCode).toBe(400);
      expect(errorOf(res).code).toBe('VALIDATION_ERROR');
      expect(errorOf(res).details).toContainEqual({
        path: [field],
        message: 'must be between 2000-01-01 and 2100-12-31',
      });
    }
    expect(await t.db.select().from(schema.themes)).toEqual([]);
    const far = await send('POST', '/admin/themes', {
      ...base,
      startDate: '2000-01-01',
      endDate: '2100-12-31',
    });
    expect(far.statusCode).toBe(201);
    const stored = data<AdminTheme>(far);
    expect(stored).toMatchObject({ startDate: '2000-01-01', endDate: '2100-12-31' });
    for (const [field, body] of [
      ['startDate', { startDate: '1999-12-31' }],
      ['endDate', { endDate: '2101-01-01' }],
      ['startDate', { startDate: '0000-06-01' }],
      ['endDate', { endDate: '9999-12-31' }],
    ] as const) {
      const edited = await send('PATCH', `/admin/themes/${stored.id}`, body);
      expect(edited.statusCode).toBe(400);
      expect(errorOf(edited).details).toEqual([
        { path: [field], message: 'must be between 2000-01-01 and 2100-12-31' },
      ]);
    }
    expect(await types()).toEqual(['theme_create']);
  });

  it('edits any field at any time, records only what changed, before and after', async () => {
    const theme = await create();
    const renamed = await send('PATCH', `/admin/themes/${theme.id}`, { name: '새 이름' });
    expect(renamed.statusCode).toBe(200);
    expect(data<AdminTheme>(renamed)).toMatchObject({ name: '새 이름', intro: theme.intro });
    const [, update] = await actions();
    expect(update).toMatchObject({
      type: 'theme_update',
      targetId: theme.id,
      payload: { before: { name: '노벨상 주간' }, after: { name: '새 이름' } },
    });

    // The same values again change nothing and record nothing.
    const same = await send('PATCH', `/admin/themes/${theme.id}`, {
      name: '새 이름',
      startDate: theme.startDate,
      slug: theme.slug,
    });
    expect(same.statusCode).toBe(200);
    expect(await types()).toEqual(['theme_create', 'theme_update']);

    // After the period, too (ADR-0069 decision 4, '끝난 뒤에도 편성 수정'): moved into the past, it
    // is 종료 and still edited.
    const past = {
      startDate: shift(theme.startDate!, -30),
      endDate: shift(theme.startDate!, -20),
    };
    const moved = await send('PATCH', `/admin/themes/${theme.id}`, past);
    expect(data<AdminTheme>(moved)).toMatchObject({ ...past, status: 'ended' });
    const edited = await send('PATCH', `/admin/themes/${theme.id}`, { intro: '끝난 뒤 고친 소개' });
    expect(data<AdminTheme>(edited)).toMatchObject({ intro: '끝난 뒤 고친 소개', status: 'ended' });
    const records = await actions();
    expect(records.map((row) => row.payload)).toEqual([
      expect.anything(),
      expect.anything(),
      { before: { startDate: theme.startDate, endDate: theme.endDate }, after: past },
      { before: { intro: theme.intro }, after: { intro: '끝난 뒤 고친 소개' } },
    ]);
  });

  it('checks a period half sent alone against the other as stored, naming the half sent', async () => {
    const theme = await create();
    const late = shift(theme.endDate!, 1);
    const early = shift(theme.startDate!, -1);
    const startAfterEnd = await send('PATCH', `/admin/themes/${theme.id}`, { startDate: late });
    expect(startAfterEnd.statusCode).toBe(400);
    // The words of THEME_REFUSALS, which the edit form reads to say which half is out of order.
    expect(errorOf(startAfterEnd).details).toEqual([
      { path: ['startDate'], message: 'must not be after endDate' },
    ]);
    const endBeforeStart = await send('PATCH', `/admin/themes/${theme.id}`, { endDate: early });
    expect(errorOf(endBeforeStart).details).toEqual([
      { path: ['endDate'], message: 'must not be before startDate' },
    ]);
    const bothBackwards = await send('PATCH', `/admin/themes/${theme.id}`, {
      startDate: theme.endDate,
      endDate: early,
    });
    expect(errorOf(bothBackwards).details).toEqual([
      { path: ['endDate'], message: 'must not be before startDate' },
    ]);
    expect(await types()).toEqual(['theme_create']);
    // The end on the start's own day is a one-day period, not a refusal.
    const oneDay = await send('PATCH', `/admin/themes/${theme.id}`, { endDate: theme.startDate });
    expect(data<AdminTheme>(oneDay).endDate).toBe(theme.startDate);
    expect((await send('PATCH', `/admin/themes/${randomUUID()}`, { name: 'x' })).statusCode).toBe(
      404,
    );
  });

  it('publishes only a theme with a public market in it, and any admin may then empty it (owner decisions 2026-10-19)', async () => {
    const refusedFor = {
      path: ['markets'],
      message: 'at least one public market (not a draft or under review) is required to publish',
    };
    // Another theme holds a market: the count is this theme's own.
    const busy = await create();
    await withMarket(busy.id);
    const theme = await create();
    const empty = await send('POST', `/admin/themes/${theme.id}/publish`);
    expect(empty.statusCode).toBe(400);
    expect(errorOf(empty)).toMatchObject({ code: 'VALIDATION_ERROR', details: [refusedFor] });
    expect(await publicStatus(theme.id)).toBe(404);
    // A draft does not count (second round), nor a review (#174): neither is on a public page, so
    // the theme would go public as an empty page.
    const draft = await market({
      status: 'draft',
      priceProtectionTicks: TEST_PRICE_PROTECTION_TICKS,
    });
    const review = await market({ status: 'review' });
    await send('POST', `/admin/themes/${theme.id}/markets`, { marketId: draft.id });
    await send('POST', `/admin/themes/${theme.id}/markets`, { marketId: review.id });
    const draftOnly = await send('POST', `/admin/themes/${theme.id}/publish`);
    expect(draftOnly.statusCode).toBe(400);
    expect(errorOf(draftOnly)).toMatchObject({ code: 'VALIDATION_ERROR', details: [refusedFor] });
    expect(await publicStatus(theme.id)).toBe(404);
    // Once the draft opens, it counts.
    await giveFixtureLiquidity(t.db, draft);
    await t.db
      .update(schema.markets)
      .set({ status: 'open', openAt: new Date(), ruleVersion: 1 })
      .where(eq(schema.markets.id, draft.id));
    const published = await send('POST', `/admin/themes/${theme.id}/publish`);
    expect(published.statusCode).toBe(200);
    // Taking every market out afterwards is allowed; the theme stays public.
    await send('DELETE', `/admin/themes/${theme.id}/markets/${draft.id}`);
    expect(await publicStatus(theme.id)).toBe(200);
    expect(await types()).toEqual([
      'theme_create',
      'theme_create',
      'theme_market_link',
      'theme_market_link',
      'theme_publish',
      'theme_market_unlink',
    ]);
    // Already public, so a publish again is no change and no refusal.
    expect((await send('POST', `/admin/themes/${theme.id}/publish`)).statusCode).toBe(200);
  });

  it('counts every public status toward a publish, a cancelled or ended market too, and never a draft or a review', async () => {
    for (const status of PUBLIC_MARKET_STATUSES) {
      const theme = await create();
      // A draft and a review beside it change nothing either way.
      const draft = await market({ status: 'draft' });
      const review = await market({ status: 'review' });
      const shown = await market({ status });
      for (const linked of [draft, review, shown]) {
        await createThemeMarket(t.db, {
          themeId: theme.id,
          marketId: linked.id,
          createdBy: admin.id,
        });
      }
      const res = await send('POST', `/admin/themes/${theme.id}/publish`);
      expect(res.statusCode, status).toBe(200);
    }
  });

  it('refuses an edit to another theme’s slug naming slug, as a create is refused', async () => {
    await create({ slug: 'first-address' });
    const second = await create({ slug: 'other-address' });
    const taken = await send('PATCH', `/admin/themes/${second.id}`, { slug: 'first-address' });
    expect(taken.statusCode).toBe(400);
    expect(errorOf(taken)).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [{ path: ['slug'], message: 'already exists' }],
    });
    expect(data<AdminTheme>(await send('GET', `/admin/themes/${second.id}`)).slug).toBe(
      'other-address',
    );
    expect(await types()).toEqual(['theme_create', 'theme_create']);
  });

  it('changes the slug until the first publish and never after, unpublished or not (owner decision 2026-10-19)', async () => {
    const theme = await create({ slug: 'first-address' });
    const moved = await send('PATCH', `/admin/themes/${theme.id}`, { slug: 'second-address' });
    expect(data<AdminTheme>(moved).slug).toBe('second-address');
    expect((await actions()).at(-1)?.payload).toEqual({
      before: { slug: 'first-address' },
      after: { slug: 'second-address' },
    });
    await withMarket(theme.id);
    const published = data<AdminTheme>(await send('POST', `/admin/themes/${theme.id}/publish`));
    expect(published.firstPublishedAt).toBe(published.publishedAt);
    expect(await publicStatus('second-address')).toBe(200);
    // The address may have been announced: fixed from the first publish on, through an unpublish.
    await send('POST', `/admin/themes/${theme.id}/unpublish`);
    const fixed = await send('PATCH', `/admin/themes/${theme.id}`, {
      slug: 'third-address',
      name: '함께 보낸 이름',
    });
    expect(fixed.statusCode).toBe(400);
    expect(errorOf(fixed).details).toEqual([{ path: ['slug'], message: 'fixed once published' }]);
    // The same slug again is no change, so a form that sends every field still saves.
    const same = await send('PATCH', `/admin/themes/${theme.id}`, {
      slug: 'second-address',
      name: '새 이름',
    });
    expect(data<AdminTheme>(same)).toMatchObject({ slug: 'second-address', name: '새 이름' });
    // A second publish keeps the first one's time as the fixing time.
    const again = data<AdminTheme>(await send('POST', `/admin/themes/${theme.id}/publish`));
    expect(again.firstPublishedAt).toBe(published.publishedAt);
    expect(again.publishedAt).not.toBe(published.publishedAt);
  });

  it('publishes and unpublishes, each once, and never deletes', async () => {
    const theme = await create();
    await withMarket(theme.id);
    const published = data<AdminTheme>(await send('POST', `/admin/themes/${theme.id}/publish`));
    expect(published.publishedAt).not.toBeNull();
    expect(await publicStatus(theme.id)).toBe(200);
    // Again: nothing changes, nothing is recorded, the first publish time stays.
    const again = data<AdminTheme>(await send('POST', `/admin/themes/${theme.id}/publish`));
    expect(again.publishedAt).toBe(published.publishedAt);

    const unpublished = data<AdminTheme>(await send('POST', `/admin/themes/${theme.id}/unpublish`));
    expect(unpublished.publishedAt).toBeNull();
    expect(await publicStatus(theme.id)).toBe(404);
    expect((await send('POST', `/admin/themes/${theme.id}/unpublish`)).statusCode).toBe(200);
    expect(await types()).toEqual(['theme_create', 'theme_publish', 'theme_unpublish']);
    const [, publish, unpublish] = await actions();
    expect(publish).toMatchObject({ adminId: admin.id, targetId: theme.id, payload: null });
    expect(publish!.createdAt.toISOString()).toBe(published.publishedAt);
    expect(unpublish).toMatchObject({ targetId: theme.id, payload: null });

    // Kept for the admin, and there is no route that deletes it.
    const list = data<AdminThemeSummary[]>(await send('GET', '/admin/themes'));
    expect(list.map((row) => row.id)).toEqual([theme.id]);
    expect((await send('DELETE', `/admin/themes/${theme.id}`)).statusCode).toBe(404);
    expect(await t.db.select().from(schema.themes)).toHaveLength(1);
    // Another admin may publish it again: any admin may.
    const republished = await send(
      'POST',
      `/admin/themes/${theme.id}/publish`,
      undefined,
      other.cookie,
    );
    expect(data<AdminTheme>(republished).publishedAt).not.toBeNull();
    expect((await actions()).at(-1)).toMatchObject({ type: 'theme_publish', adminId: other.id });
  });

  it('records one publish when two admins publish at once', async () => {
    const theme = await create();
    await withMarket(theme.id);
    const answers = await Promise.all([
      send('POST', `/admin/themes/${theme.id}/publish`),
      send('POST', `/admin/themes/${theme.id}/publish`, undefined, other.cookie),
      send('POST', `/admin/themes/${theme.id}/publish`),
    ]);
    expect(answers.map((res) => res.statusCode)).toEqual([200, 200, 200]);
    expect(await types()).toEqual(['theme_create', 'theme_publish']);
  });

  it('puts markets of any status in and takes them out, each change once, naming who put it in', async () => {
    const theme = await create();
    const draft = await market({ status: 'draft' });
    const open = await market();
    const cancelled = await market({ status: 'cancelled' });
    for (const linked of [draft, open, cancelled]) {
      const res = await send('POST', `/admin/themes/${theme.id}/markets`, { marketId: linked.id });
      expect(res.statusCode).toBe(200);
    }
    const rows = data<AdminThemeMarket[]>(await send('GET', `/admin/themes/${theme.id}/markets`));
    // The latest put in first, every status, who and when.
    expect(rows.map((row) => row.id)).toEqual([cancelled.id, open.id, draft.id]);
    expect(rows[0]).toMatchObject({
      status: 'cancelled',
      linkedBy: { id: admin.id, nickname: await nicknameOf(admin.id) },
    });
    // Again, upper-cased: the same market, nothing written.
    const again = await send('POST', `/admin/themes/${theme.id}/markets`, {
      marketId: open.id.toUpperCase(),
    });
    expect(data<AdminThemeMarket[]>(again)).toHaveLength(3);

    const removed = await send('DELETE', `/admin/themes/${theme.id}/markets/${open.id}`);
    expect(data<AdminThemeMarket[]>(removed).map((row) => row.id)).toEqual([
      cancelled.id,
      draft.id,
    ]);
    expect((await send('DELETE', `/admin/themes/${theme.id}/markets/${open.id}`)).statusCode).toBe(
      200,
    );
    expect(await types()).toEqual([
      'theme_create',
      'theme_market_link',
      'theme_market_link',
      'theme_market_link',
      'theme_market_unlink',
    ]);
    const unlink = (await actions()).at(-1);
    expect(unlink).toMatchObject({
      adminId: admin.id,
      targetType: 'theme',
      targetId: theme.id,
      payload: { themeId: theme.id, marketId: open.id },
    });
    const stored = await t.db
      .select()
      .from(schema.themeMarkets)
      .where(eq(schema.themeMarkets.marketId, cancelled.id));
    expect(rows[0]!.linkedAt).toBe(stored[0]!.createdAt.toISOString());
  });

  it('puts one market in several themes, and any number of markets in one', async () => {
    const [one, two] = [await create(), await create({ name: '두 번째' })];
    const shared = await market();
    for (const theme of [one, two]) {
      await send('POST', `/admin/themes/${theme.id}/markets`, { marketId: shared.id });
    }
    // No cap (ADR-0069 decision 4, '시장 수 상한 없음'): 30 more in the first.
    for (let i = 0; i < 30; i += 1) {
      const linked = await market();
      expect(
        (await send('POST', `/admin/themes/${one.id}/markets`, { marketId: linked.id })).statusCode,
      ).toBe(200);
    }
    expect(
      data<AdminThemeMarket[]>(await send('GET', `/admin/themes/${one.id}/markets`)),
    ).toHaveLength(31);
    expect(
      data<AdminThemeMarket[]>(await send('GET', `/admin/themes/${two.id}/markets`)).map(
        (row) => row.id,
      ),
    ).toEqual([shared.id]);

    // Taking it out of one theme leaves it in the other.
    const removed = await send('DELETE', `/admin/themes/${one.id}/markets/${shared.id}`);
    expect(removed.statusCode).toBe(200);
    const left = data<AdminThemeMarket[]>(removed);
    expect(left).toHaveLength(30);
    expect(left.map((row) => row.id)).not.toContain(shared.id);
    expect(
      data<AdminThemeMarket[]>(await send('GET', `/admin/themes/${two.id}/markets`)).map(
        (row) => row.id,
      ),
    ).toEqual([shared.id]);
    const rows = await t.db
      .select()
      .from(schema.themeMarkets)
      .where(eq(schema.themeMarkets.marketId, shared.id));
    expect(rows.map((row) => row.themeId)).toEqual([two.id]);
    expect((await actions()).at(-1)).toMatchObject({
      type: 'theme_market_unlink',
      targetId: one.id,
      payload: { themeId: one.id, marketId: shared.id },
    });
  });

  it('records one link when two admins put the same market in at once, and one unlink likewise', async () => {
    const theme = await create();
    const linked = await market();
    const url = `/admin/themes/${theme.id}/markets`;
    const links = await Promise.all([
      send('POST', url, { marketId: linked.id }),
      send('POST', url, { marketId: linked.id }, other.cookie),
      send('POST', url, { marketId: linked.id }),
    ]);
    expect(links.map((res) => res.statusCode)).toEqual([200, 200, 200]);
    const unlinks = await Promise.all([
      send('DELETE', `${url}/${linked.id}`),
      send('DELETE', `${url}/${linked.id}`, undefined, other.cookie),
    ]);
    expect(unlinks.map((res) => res.statusCode)).toEqual([200, 200]);
    expect(await types()).toEqual(['theme_create', 'theme_market_link', 'theme_market_unlink']);
  });

  it('refuses unknown themes, markets and notices, naming the field that sent them', async () => {
    const theme = await create();
    const linked = await market();
    const unknown = randomUUID();
    const body = await send('POST', `/admin/themes/${theme.id}/markets`, { marketId: unknown });
    expect(body.statusCode).toBe(404);
    expect(errorOf(body).details?.[0]?.path).toEqual(['marketId']);
    const path = await send('DELETE', `/admin/themes/${theme.id}/markets/${unknown}`);
    expect(path.statusCode).toBe(404);
    expect(errorOf(path).details?.[0]?.path).toEqual(['marketId']);
    for (const res of [
      await send('POST', `/admin/themes/${unknown}/markets`, { marketId: linked.id }),
      await send('GET', `/admin/themes/${unknown}`),
      await send('GET', `/admin/themes/${unknown}/markets`),
      await send('POST', `/admin/themes/${unknown}/publish`),
      await send('POST', `/admin/themes/${unknown}/notices`, { title: '안내', body: '내용' }),
    ]) {
      expect(res.statusCode).toBe(404);
      expect(errorOf(res).details).toBeUndefined();
    }
    // A notice of another theme is not this theme's.
    const second = await create({ name: '다른 테마' });
    const withNotice = data<AdminTheme>(
      await send('POST', `/admin/themes/${second.id}/notices`, { title: '안내', body: '내용' }),
    );
    const foreign = await send(
      'PATCH',
      `/admin/themes/${theme.id}/notices/${withNotice.notices[0]!.id}`,
      { title: '바꿈' },
    );
    expect(foreign.statusCode).toBe(404);
    expect(errorOf(foreign).details?.[0]?.path).toEqual(['noticeId']);
    // Malformed ids are bad input, not a 500.
    expect((await send('GET', '/admin/themes/nope')).statusCode).toBe(400);
    expect(
      (await send('POST', `/admin/themes/${theme.id}/markets`, { marketId: 'nope' })).statusCode,
    ).toBe(400);
    expect(await types()).toEqual(['theme_create', 'theme_create', 'theme_notice_create']);
  });

  it('writes, edits, hides and shows notices, keeping the earlier text in the record only', async () => {
    const theme = await create();
    await withMarket(theme.id);
    await send('POST', `/admin/themes/${theme.id}/publish`);
    const first = data<AdminTheme>(
      await send('POST', `/admin/themes/${theme.id}/notices`, {
        title: ' 일정 안내 ',
        body: '첫 줄\n둘째 줄',
      }),
    );
    const notice = first.notices[0]!;
    expect(notice).toMatchObject({
      title: '일정 안내',
      body: '첫 줄\n둘째 줄',
      editedAt: null,
      hiddenAt: null,
      createdBy: { id: admin.id, nickname: await nicknameOf(admin.id) },
    });
    const second = data<AdminTheme>(
      await send('POST', `/admin/themes/${theme.id}/notices`, { title: '둘째', body: '내용' }),
    );
    // Newest first.
    expect(second.notices.map((row) => row.title)).toEqual(['둘째', '일정 안내']);

    const editedTheme = data<AdminTheme>(
      await send('PATCH', `/admin/themes/${theme.id}/notices/${notice.id}`, { body: '고친 내용' }),
    );
    const edited = editedTheme.notices.find((row) => row.id === notice.id)!;
    expect(edited).toMatchObject({ title: '일정 안내', body: '고친 내용' });
    expect(edited.editedAt).not.toBeNull();
    // The same text again is no edit.
    await send('PATCH', `/admin/themes/${theme.id}/notices/${notice.id}`, { body: '고친 내용' });

    const hidden = data<AdminTheme>(
      await send('POST', `/admin/themes/${theme.id}/notices/${notice.id}/hide`),
    );
    expect(hidden.notices.find((row) => row.id === notice.id)?.hiddenAt).not.toBeNull();
    // Hiding is not an edit, and hiding twice records once.
    expect(hidden.notices.find((row) => row.id === notice.id)?.editedAt).toBe(edited.editedAt);
    await send('POST', `/admin/themes/${theme.id}/notices/${notice.id}/hide`);
    const page = async () =>
      data<Theme>(await t.app.inject({ method: 'GET', url: `/api/v1/themes/${theme.id}` }));
    expect((await page()).notices.map((row) => row.title)).toEqual(['둘째']);

    await send('POST', `/admin/themes/${theme.id}/notices/${notice.id}/show`);
    expect((await page()).notices).toEqual([
      expect.objectContaining({ title: '둘째', editedAt: null }),
      {
        id: notice.id,
        title: '일정 안내',
        body: '고친 내용',
        createdAt: notice.createdAt,
        editedAt: edited.editedAt,
      },
    ]);

    const records = (await actions()).filter((row) => row.type.startsWith('theme_notice_'));
    expect(records.map((row) => [row.type, row.payload])).toEqual([
      ['theme_notice_create', { noticeId: notice.id, title: '일정 안내', body: '첫 줄\n둘째 줄' }],
      ['theme_notice_create', expect.objectContaining({ title: '둘째' })],
      [
        'theme_notice_update',
        { noticeId: notice.id, before: { body: '첫 줄\n둘째 줄' }, after: { body: '고친 내용' } },
      ],
      ['theme_notice_hide', { noticeId: notice.id }],
      ['theme_notice_show', { noticeId: notice.id }],
    ]);
    // Never deleted: there is no route for it.
    expect(
      (await send('DELETE', `/admin/themes/${theme.id}/notices/${notice.id}`)).statusCode,
    ).toBe(404);
    expect(await t.db.select().from(schema.themeNotices)).toHaveLength(2);
  });

  it('commits a change and its record together or not at all', async () => {
    // The record is written, then the transaction fails: neither may remain (AUDITED's rule,
    // admin-audit.test.ts).
    const service = t.app.get<ThemeAdminService, { audit: (...args: unknown[]) => Promise<void> }>(
      ThemeAdminService,
    );
    const original = service.audit.bind(service);
    const failAfterRecord = () =>
      vi.spyOn(service, 'audit').mockImplementationOnce(async (...args) => {
        await original(...args);
        throw new Error('injected failure');
      });

    const creating = failAfterRecord();
    const failedCreate = await send('POST', '/admin/themes', {
      slug: 'failing',
      name: '실패',
      intro: '소개',
      ...(await period()),
    });
    creating.mockRestore();
    expect(failedCreate.statusCode).toBe(500);
    expect(await t.db.select().from(schema.themes)).toEqual([]);
    expect(await actions()).toEqual([]);

    const theme = await create();
    // In without a record, so the publish below gets as far as its record.
    const kept = await withMarket(theme.id);
    const linked = await market();
    for (const [method, url, payload] of [
      ['POST', `/admin/themes/${theme.id}/publish`, undefined],
      ['POST', `/admin/themes/${theme.id}/markets`, { marketId: linked.id }],
      ['PATCH', `/admin/themes/${theme.id}`, { name: '바뀌지 않음' }],
      ['POST', `/admin/themes/${theme.id}/notices`, { title: '안내', body: '내용' }],
    ] as const) {
      const failing = failAfterRecord();
      const res = await send(method, url, payload);
      failing.mockRestore();
      expect({ url, status: res.statusCode }).toEqual({ url, status: 500 });
    }
    const after = data<AdminTheme>(await send('GET', `/admin/themes/${theme.id}`));
    expect(after).toMatchObject({ name: theme.name, publishedAt: null, notices: [] });
    expect((await t.db.select().from(schema.themeMarkets)).map((row) => row.marketId)).toEqual([
      kept.id,
    ]);
    expect(await types()).toEqual(['theme_create']);
  });

  it('touches none of its markets: no row, rule, status or event moves', async () => {
    const theme = await create();
    const traded = await market({ lastPrice: 61, tradeCount: 3, volumeCoin: 700n });
    const closed = await market({ status: 'closed' });
    const row = async (id: string) =>
      (await t.db.select().from(schema.markets).where(eq(schema.markets.id, id)))[0];
    const before = [await row(traded.id), await row(closed.id)];
    for (const linked of [traded, closed]) {
      await send('POST', `/admin/themes/${theme.id}/markets`, { marketId: linked.id });
    }
    await send('POST', `/admin/themes/${theme.id}/publish`);
    await send('PATCH', `/admin/themes/${theme.id}`, await period(-30));
    await send('POST', `/admin/themes/${theme.id}/unpublish`);
    await send('DELETE', `/admin/themes/${theme.id}/markets/${traded.id}`);
    expect([await row(traded.id), await row(closed.id)]).toEqual(before);
    expect(await t.db.select().from(schema.marketEvents)).toEqual([]);
  });

  it('lists every theme for the admin, newest first, page by page', async () => {
    const now = (await clockTimestamp(t.db)).getTime();
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const theme = await createTheme(t.db, {
        createdBy: admin.id,
        createdAt: new Date(now - i * 1000),
        publishedAt: i % 2 === 0 ? new Date() : null,
      });
      ids.push(theme.id);
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
      const res = await send('GET', `/admin/themes?limit=2${query}`);
      expect(res.statusCode).toBe(200);
      const page = res.json<{ data: AdminThemeSummary[]; meta: { nextCursor: string | null } }>();
      seen.push(...page.data.map((row) => row.id));
      cursor = page.meta.nextCursor;
    } while (cursor);
    expect(seen).toEqual(ids);
    const [first] = data<AdminThemeSummary[]>(await send('GET', '/admin/themes?limit=1'));
    expect(first).toMatchObject({ id: ids[0], status: 'ongoing' });
    expect(first!.publishedAt).not.toBeNull();
  });

  it('answers the admin market list of a theme with markets in any status', async () => {
    const theme = await createTheme(t.db, { createdBy: admin.id });
    const draft = await market({ status: 'draft' });
    await createThemeMarket(t.db, { themeId: theme.id, marketId: draft.id, createdBy: other.id });
    const rows = data<AdminThemeMarket[]>(await send('GET', `/admin/themes/${theme.id}/markets`));
    expect(rows).toEqual([
      expect.objectContaining({
        id: draft.id,
        status: 'draft',
        linkedBy: { id: other.id, nickname: await nicknameOf(other.id) },
      }),
    ]);
  });

  it('names an admin who has closed the account since by id alone, with no nickname (#140)', async () => {
    // A former admin: the role revoked, then the account closed (ADR-0086) — the theme, the market
    // it put in and the notice it wrote stay, and the admin screen names it as AdminAccountActor
    // does for every closed account (the screen shows '탈퇴한 사용자').
    const theme = await createTheme(t.db, { createdBy: other.id });
    const linked = await market();
    await createThemeMarket(t.db, { themeId: theme.id, marketId: linked.id, createdBy: other.id });
    await createThemeNotice(t.db, { themeId: theme.id, createdBy: other.id });
    await t.db
      .update(schema.profiles)
      .set({ role: 'user' })
      .where(eq(schema.profiles.userId, other.id));
    await closeAccount(t.db, other.id);

    const read = data<AdminTheme>(await send('GET', `/admin/themes/${theme.id}`));
    expect(read.createdBy).toEqual({ id: other.id, nickname: null });
    expect(read.notices.map((notice) => notice.createdBy)).toEqual([
      { id: other.id, nickname: null },
    ]);
    const rows = data<AdminThemeMarket[]>(await send('GET', `/admin/themes/${theme.id}/markets`));
    expect(rows.map((row) => row.linkedBy)).toEqual([{ id: other.id, nickname: null }]);
  });

  it('is the admin’s alone: members and visitors are refused, and a foreign Origin too', async () => {
    const theme = await create();
    const linked = await market();
    const notice = data<AdminTheme>(
      await send('POST', `/admin/themes/${theme.id}/notices`, { title: '안내', body: '내용' }),
    ).notices[0]!;
    const routes = [
      ['GET', '/admin/themes', undefined],
      [
        'POST',
        '/admin/themes',
        { slug: 'refused', name: '테마', intro: '소개', ...(await period()) },
      ],
      ['GET', `/admin/themes/${theme.id}`, undefined],
      ['PATCH', `/admin/themes/${theme.id}`, { name: '바꿈' }],
      ['POST', `/admin/themes/${theme.id}/publish`, undefined],
      ['POST', `/admin/themes/${theme.id}/unpublish`, undefined],
      ['GET', `/admin/themes/${theme.id}/markets`, undefined],
      ['POST', `/admin/themes/${theme.id}/markets`, { marketId: linked.id }],
      ['DELETE', `/admin/themes/${theme.id}/markets/${linked.id}`, undefined],
      ['POST', `/admin/themes/${theme.id}/notices`, { title: '안내', body: '내용' }],
      ['PATCH', `/admin/themes/${theme.id}/notices/${notice.id}`, { title: '바꿈' }],
      ['POST', `/admin/themes/${theme.id}/notices/${notice.id}/hide`, undefined],
      ['POST', `/admin/themes/${theme.id}/notices/${notice.id}/show`, undefined],
      ['GET', '/admin/themes/featured', undefined],
      ['PUT', '/admin/themes/featured', { themeIds: [theme.id], expectedThemeIds: [] }],
      ['PUT', `/admin/themes/${theme.id}/markets/${linked.id}/representative`, undefined],
    ] as const;
    const recorded = await types();
    for (const [method, url, payload] of routes) {
      const asMember = await send(method, url, payload, member.cookie);
      expect({ method, url, status: asMember.statusCode }).toEqual({ method, url, status: 403 });
      const anonymous = await send(method, url, payload, null);
      expect({ method, url, status: anonymous.statusCode }).toEqual({ method, url, status: 401 });
    }
    for (const [method, url, payload] of routes.filter(([method]) => method !== 'GET')) {
      const foreign = await t.app.inject({
        method,
        url: `/api/v1${url}`,
        headers: {
          origin: 'https://evil.example',
          cookie: admin.cookie,
          ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(payload === undefined ? {} : { payload }),
      });
      expect({ method, url, status: foreign.statusCode }).toEqual({ method, url, status: 403 });
    }
    expect(await types()).toEqual(recorded);
    expect(await t.db.select().from(schema.themeMarkets)).toEqual([]);
  });

  it('refuses every write that names another admin than the cookie’s, and one that names none, before anything is read (ADR-0092)', async () => {
    const theme = await create();
    const linked = await withMarket(theme.id);
    const spare = await market();
    const notice = data<AdminTheme>(
      await send('POST', `/admin/themes/${theme.id}/notices`, { title: '안내', body: '내용' }),
    ).notices[0]!;
    const writes = [
      [
        'POST',
        '/admin/themes',
        { slug: 'refused', name: '테마', intro: '소개', ...(await period()) },
      ],
      ['PATCH', `/admin/themes/${theme.id}`, { name: '바꿈' }],
      ['POST', `/admin/themes/${theme.id}/publish`, undefined],
      ['POST', `/admin/themes/${theme.id}/unpublish`, undefined],
      ['POST', `/admin/themes/${theme.id}/markets`, { marketId: spare.id }],
      ['DELETE', `/admin/themes/${theme.id}/markets/${linked.id}`, undefined],
      ['POST', `/admin/themes/${theme.id}/notices`, { title: '둘째', body: '내용' }],
      ['PATCH', `/admin/themes/${theme.id}/notices/${notice.id}`, { title: '바꿈' }],
      ['POST', `/admin/themes/${theme.id}/notices/${notice.id}/hide`, undefined],
      ['POST', `/admin/themes/${theme.id}/notices/${notice.id}/show`, undefined],
      ['PUT', '/admin/themes/featured', { themeIds: [theme.id], expectedThemeIds: [] }],
      ['PUT', `/admin/themes/${theme.id}/markets/${linked.id}/representative`, undefined],
    ] as const;
    const recorded = await actions();
    const before = {
      themes: await t.db.select().from(schema.themes),
      markets: await t.db.select().from(schema.themeMarkets),
      notices: await t.db.select().from(schema.themeNotices),
    };
    for (const [method, url, payload] of writes) {
      // The screen still shows `admin` while the tab's cookie is `other`'s.
      const refused = await send(method, url, payload, other.cookie, admin.id);
      expect({ method, url, status: refused.statusCode }).toEqual({ method, url, status: 403 });
      expect(errorOf(refused).code).toBe('FORBIDDEN');
      expect(errorOf(refused).details?.[0]?.path).toEqual(['expectedAccountId']);
      // No account at all: a validation error naming the field (a bodiless POST sends `{}`).
      const unnamed = await send(
        method,
        url,
        (method === 'POST' || method === 'PUT') && payload === undefined ? {} : payload,
        admin.cookie,
        null,
      );
      expect({ method, url, status: unnamed.statusCode }).toEqual({ method, url, status: 400 });
      expect(errorOf(unnamed).details?.map((detail) => detail.path)).toEqual([
        ['expectedAccountId'],
      ]);
    }
    expect(await actions()).toEqual(recorded);
    expect({
      themes: await t.db.select().from(schema.themes),
      markets: await t.db.select().from(schema.themeMarkets),
      notices: await t.db.select().from(schema.themeNotices),
    }).toEqual(before);
    // An edit that names only the account names no field.
    const empty = await send('PATCH', `/admin/themes/${theme.id}`, {});
    expect(empty.statusCode).toBe(400);
    const emptyNotice = await send('PATCH', `/admin/themes/${theme.id}/notices/${notice.id}`, {});
    expect(emptyNotice.statusCode).toBe(400);
    // The cookie's own account is taken, and recorded as the one who acted.
    const published = await send(
      'POST',
      `/admin/themes/${theme.id}/publish`,
      undefined,
      other.cookie,
    );
    expect(published.statusCode, published.body).toBe(200);
    expect((await actions()).at(-1)).toMatchObject({ type: 'theme_publish', adminId: other.id });
  });
  // ---- #409 (ADR-0230): 주제 with no period, 대표 주제, 추천 주제 순서 ------------------------------

  it('creates a theme with no period, both dates absent or null, and refuses a lone date naming the missing one (#409)', async () => {
    const ai = await send('POST', '/admin/themes', {
      slug: 'topic-ai',
      name: 'AI',
      intro: 'AI 질문 모음',
    });
    expect(ai.statusCode, ai.body).toBe(201);
    const created = data<AdminTheme>(ai);
    expect(created).toMatchObject({
      name: 'AI',
      startDate: null,
      endDate: null,
      status: 'ongoing',
      publishedAt: null,
      featuredPosition: null,
    });
    const [record] = await actions();
    expect(record).toMatchObject({
      type: 'theme_create',
      targetId: created.id,
      payload: {
        slug: 'topic-ai',
        name: 'AI',
        intro: 'AI 질문 모음',
        startDate: null,
        endDate: null,
      },
    });
    const nulls = await send('POST', '/admin/themes', {
      slug: 'nvidia',
      name: '엔비디아',
      intro: '소개',
      startDate: null,
      endDate: null,
    });
    expect(nulls.statusCode).toBe(201);
    const { startDate, endDate } = await period();
    for (const [body, missing] of [
      [{ startDate }, 'endDate'],
      [{ endDate }, 'startDate'],
      [{ startDate, endDate: null }, 'endDate'],
      [{ startDate: null, endDate }, 'startDate'],
    ] as const) {
      const res = await send('POST', '/admin/themes', {
        slug: 'lone-date',
        name: '테마',
        intro: '소개',
        ...body,
      });
      expect(res.statusCode).toBe(400);
      expect(errorOf(res).details).toEqual([
        {
          path: [missing],
          message: missing === 'startDate' ? 'required with endDate' : 'required with startDate',
        },
      ]);
    }
    expect(await types()).toEqual(['theme_create', 'theme_create']);
  });

  it('gives a dated theme no period and a theme with none a period, both dates together, recorded before and after (#409)', async () => {
    const theme = await create();
    const cleared = await send('PATCH', `/admin/themes/${theme.id}`, {
      startDate: null,
      endDate: null,
    });
    expect(cleared.statusCode, cleared.body).toBe(200);
    expect(data<AdminTheme>(cleared)).toMatchObject({
      startDate: null,
      endDate: null,
      status: 'ongoing',
    });
    expect((await actions()).at(-1)).toMatchObject({
      type: 'theme_update',
      payload: {
        before: { startDate: theme.startDate, endDate: theme.endDate },
        after: { startDate: null, endDate: null },
      },
    });
    // One half alone: against the stored halves, naming the one the result would lack.
    const { startDate, endDate } = await period();
    const lone = await send('PATCH', `/admin/themes/${theme.id}`, { startDate });
    expect(errorOf(lone).details).toEqual([
      { path: ['endDate'], message: 'required with startDate' },
    ]);
    const restored = await send('PATCH', `/admin/themes/${theme.id}`, { startDate, endDate });
    expect(data<AdminTheme>(restored)).toMatchObject({ startDate, endDate, status: 'ongoing' });
    const half = await send('PATCH', `/admin/themes/${theme.id}`, { endDate: null });
    expect(errorOf(half).details).toEqual([
      { path: ['endDate'], message: 'required with startDate' },
    ]);
    const both = await send('PATCH', `/admin/themes/${theme.id}`, { startDate: null, endDate });
    expect(errorOf(both).details).toEqual([
      { path: ['startDate'], message: 'required with endDate' },
    ]);
    expect(await types()).toEqual(['theme_create', 'theme_update', 'theme_update']);
    // The database holds the rule too: never one date alone.
    await expect(
      t.db.update(schema.themes).set({ endDate: null }).where(eq(schema.themes.id, theme.id)),
    ).rejects.toThrow();
  });

  it('sets a market’s representative theme among the themes it is in, one at a time, recorded before and after (#409)', async () => {
    // Neither theme is published: a link to one counts, and it may be the representative too
    // (ADR-0230 I-10).
    const first = await create({ name: '수능' });
    const second = await create({ name: '입시' });
    const linked = await market();
    const alone = await market();
    for (const theme of [first, second]) {
      await createThemeMarket(t.db, {
        themeId: theme.id,
        marketId: linked.id,
        createdBy: admin.id,
      });
    }
    await createThemeMarket(t.db, { themeId: first.id, marketId: alone.id, createdBy: admin.id });
    const marketBefore = await t.db
      .select()
      .from(schema.markets)
      .where(eq(schema.markets.id, linked.id));
    const rowOf = (rows: AdminThemeMarket[], id: string) => rows.find((row) => row.id === id)!;

    // Before any is set: how many themes each is in, and none set.
    const listed = data<AdminThemeMarket[]>(await send('GET', `/admin/themes/${first.id}/markets`));
    expect(rowOf(listed, linked.id)).toMatchObject({ themeCount: 2, representative: null });
    expect(rowOf(listed, alone.id)).toMatchObject({ themeCount: 1, representative: null });

    const url = (themeId: string, marketId: string) =>
      `/admin/themes/${themeId}/markets/${marketId}/representative`;
    const set = await send('PUT', url(first.id, linked.id));
    expect(set.statusCode, set.body).toBe(200);
    const nickname = await nicknameOf(admin.id);
    const afterSet = rowOf(data<AdminThemeMarket[]>(set), linked.id);
    expect(afterSet.representative).toMatchObject({
      themeId: first.id,
      themeName: '수능',
      setBy: { id: admin.id, nickname },
    });
    let records = await actions();
    expect(records.at(-1)).toMatchObject({
      adminId: admin.id,
      type: 'theme_market_representative',
      targetType: 'theme',
      targetId: first.id,
      payload: { marketId: linked.id, before: null, after: first.id },
    });
    expect(records.at(-1)!.createdAt.toISOString()).toBe(afterSet.representative!.setAt);
    // The other theme's list says the same representative.
    const fromSecond = data<AdminThemeMarket[]>(
      await send('GET', `/admin/themes/${second.id}/markets`),
    );
    expect(rowOf(fromSecond, linked.id).representative?.themeId).toBe(first.id);

    // The same again changes nothing; another admin moves it, and the first is cleared.
    expect((await send('PUT', url(first.id, linked.id))).statusCode).toBe(200);
    expect((await actions()).length).toBe(records.length);
    const moved = await send('PUT', url(second.id, linked.id), undefined, other.cookie);
    expect(rowOf(data<AdminThemeMarket[]>(moved), linked.id).representative).toMatchObject({
      themeId: second.id,
      setBy: { id: other.id },
    });
    records = await actions();
    expect(records.at(-1)).toMatchObject({
      adminId: other.id,
      type: 'theme_market_representative',
      targetId: second.id,
      payload: { marketId: linked.id, before: first.id, after: second.id },
    });
    const links = await t.db
      .select()
      .from(schema.themeMarkets)
      .where(eq(schema.themeMarkets.marketId, linked.id));
    expect(
      links.filter((link) => link.representativeAt !== null).map((link) => link.themeId),
    ).toEqual([second.id]);

    // Not in the theme: refused naming the market; an unknown market is NOT_FOUND naming it.
    const outside = await send('PUT', url(second.id, alone.id));
    expect(outside.statusCode).toBe(400);
    expect(errorOf(outside).details).toEqual([
      { path: ['marketId'], message: 'not in this theme' },
    ]);
    const unknown = await send('PUT', url(first.id, randomUUID()));
    expect(unknown.statusCode).toBe(404);
    expect(errorOf(unknown).details?.map((detail) => detail.path)).toEqual([['marketId']]);
    expect((await send('PUT', url(randomUUID(), linked.id))).statusCode).toBe(404);
    // A market in one theme may have it set too (ADR-0230 I-4).
    expect((await send('PUT', url(first.id, alone.id))).statusCode).toBe(200);
    expect((await actions()).length).toBe(records.length + 1);

    // Taking the market out of its representative theme clears it, recorded beside the unlink.
    const unlinked = await send('DELETE', `/admin/themes/${second.id}/markets/${linked.id}`);
    expect(unlinked.statusCode).toBe(200);
    const tail = (await actions()).slice(-2);
    expect(tail.map((row) => [row.type, row.payload])).toEqual([
      ['theme_market_unlink', { themeId: second.id, marketId: linked.id }],
      ['theme_market_representative', { marketId: linked.id, before: second.id, after: null }],
    ]);
    const left = data<AdminThemeMarket[]>(await send('GET', `/admin/themes/${first.id}/markets`));
    // No other theme becomes it: the market is in one theme now, with none set.
    expect(rowOf(left, linked.id)).toMatchObject({ themeCount: 1, representative: null });
    // Taking out a market that was no theme's representative records the unlink alone.
    await send('DELETE', `/admin/themes/${first.id}/markets/${linked.id}`);
    expect((await actions()).at(-1)?.type).toBe('theme_market_unlink');
    // Nothing of the market moved (N05 §7).
    expect(
      await t.db.select().from(schema.markets).where(eq(schema.markets.id, linked.id)),
    ).toEqual(marketBefore);
  });

  it('keeps one representative theme when two admins set different ones at once (#409)', async () => {
    const one = await create();
    const two = await create();
    const linked = await market();
    for (const theme of [one, two]) {
      await createThemeMarket(t.db, {
        themeId: theme.id,
        marketId: linked.id,
        createdBy: admin.id,
      });
    }
    const url = (themeId: string) => `/admin/themes/${themeId}/markets/${linked.id}/representative`;
    const answers = await Promise.all([
      send('PUT', url(one.id)),
      send('PUT', url(two.id), undefined, other.cookie),
    ]);
    expect(answers.map((res) => res.statusCode)).toEqual([200, 200]);
    const set = (
      await t.db
        .select()
        .from(schema.themeMarkets)
        .where(eq(schema.themeMarkets.marketId, linked.id))
    ).filter((link) => link.representativeAt !== null);
    expect(set).toHaveLength(1);
    // The records chain: the second's before is the first's after.
    const records = (await actions()).filter((row) => row.type === 'theme_market_representative');
    expect(records).toHaveLength(2);
    const [earlier, later] = records.map((row) => row.payload as { before: string; after: string });
    expect(earlier!.before).toBeNull();
    expect(later!.before).toBe(earlier!.after);
    expect(later!.after).toBe(set[0]!.themeId);
  });

  it('records the clearing of a representative after its setting when the unlink waited on it (#409)', async () => {
    const one = await create();
    const two = await create();
    const linked = await market();
    for (const theme of [one, two]) {
      await createThemeMarket(t.db, {
        themeId: theme.id,
        marketId: linked.id,
        createdBy: admin.id,
      });
    }
    // The setting holds the market's links until released, before it reads its clock.
    const service = t.app.get<
      ThemeAdminService,
      { lockMarketLinks: (...args: unknown[]) => Promise<unknown> }
    >(ThemeAdminService);
    const original = service.lockMarketLinks.bind(service);
    let locked!: () => void;
    const holding = new Promise<void>((resolve) => (locked = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const spy = vi.spyOn(service, 'lockMarketLinks').mockImplementationOnce(async (...args) => {
      const rows = await original(...args);
      locked();
      await released;
      return rows;
    });
    const poll = await t.db.$client.connect();
    try {
      const setting = send('PUT', `/admin/themes/${one.id}/markets/${linked.id}/representative`);
      await holding;
      // Another admin takes the market out of that theme: the unlink waits on the link's row.
      const unlinking = send(
        'DELETE',
        `/admin/themes/${one.id}/markets/${linked.id}`,
        undefined,
        other.cookie,
      );
      await waitForLockWaiter(poll, 'the unlink, on the link the setting holds');
      release();
      const [set, unlinked] = await Promise.all([setting, unlinking]);
      expect(set.statusCode, set.body).toBe(200);
      expect(unlinked.statusCode, unlinked.body).toBe(200);
    } finally {
      release();
      spy.mockRestore();
      poll.release();
    }
    // In time order the records chain: set (none → one), then cleared by the unlink (one →
    // none), strictly after — the state they end on is the stored one, none set.
    const records = await actions();
    const representative = records.filter((row) => row.type === 'theme_market_representative');
    expect(representative.map((row) => row.payload)).toEqual([
      { marketId: linked.id, before: null, after: one.id },
      { marketId: linked.id, before: one.id, after: null },
    ]);
    const [setAt, clearedAt] = representative.map((row) => row.createdAt.getTime());
    expect(clearedAt).toBeGreaterThan(setAt!);
    const unlinkRecord = records.find((row) => row.type === 'theme_market_unlink');
    expect(unlinkRecord?.createdAt.getTime()).toBe(clearedAt);
    expect(
      await t.db
        .select()
        .from(schema.themeMarkets)
        .where(eq(schema.themeMarkets.marketId, linked.id)),
    ).toMatchObject([{ themeId: two.id, representativeAt: null }]);
  });

  it('keeps a market’s link records in the order of the changes should the clock step back (#409)', async () => {
    const one = await create();
    const two = await create();
    const linked = await market();
    for (const theme of [one, two]) {
      await createThemeMarket(t.db, {
        themeId: theme.id,
        marketId: linked.id,
        createdBy: admin.id,
      });
    }
    const representative = (themeId: string) =>
      send('PUT', `/admin/themes/${themeId}/markets/${linked.id}/representative`);
    const unlink = (themeId: string) =>
      send('DELETE', `/admin/themes/${themeId}/markets/${linked.id}`);
    expect((await representative(one.id)).statusCode).toBe(200);
    // Taking the market out of the set theme clears it: the row with its time is gone.
    expect((await unlink(one.id)).statusCode).toBe(200);
    const record = async (type: string) => (await actions()).filter((row) => row.type === type);
    const [cleared] = (await record('theme_market_representative')).slice(-1);
    expect(cleared?.payload).toEqual({ marketId: linked.id, before: one.id, after: null });
    const clearedAt = cleared!.createdAt.getTime();
    // From here on the clock reads a minute earlier: each record goes 1 ms after the one it
    // follows rather than before it — the setting after that clearing, the unlink after the
    // setting it clears, the link back after that unlink.
    clock.shiftMs = -60_000;
    expect((await representative(two.id)).statusCode).toBe(200);
    const [set] = (await record('theme_market_representative')).slice(-1);
    expect(set).toMatchObject({ payload: { marketId: linked.id, before: null, after: two.id } });
    expect(set!.createdAt.getTime()).toBe(clearedAt + 1);
    expect((await unlink(two.id)).statusCode).toBe(200);
    const [unlinked] = (await record('theme_market_unlink')).slice(-1);
    expect(unlinked).toMatchObject({ targetId: two.id });
    expect(unlinked!.createdAt.getTime()).toBe(clearedAt + 2);
    const linkedBack = await send('POST', `/admin/themes/${two.id}/markets`, {
      marketId: linked.id,
    });
    expect(linkedBack.statusCode).toBe(200);
    const [relinked] = (await record('theme_market_link')).slice(-1);
    expect(relinked).toMatchObject({ targetId: two.id });
    expect(relinked!.createdAt.getTime()).toBe(clearedAt + 3);
    expect(
      await t.db
        .select()
        .from(schema.themeMarkets)
        .where(eq(schema.themeMarkets.marketId, linked.id)),
    ).toMatchObject([{ themeId: two.id, representativeAt: null }]);
  });

  it('keeps the link and unlink records of a market in a theme in the order of the changes when the two race (#409)', async () => {
    const theme = await create();
    const linked = await market();
    const url = `/admin/themes/${theme.id}/markets`;
    expect((await send('POST', url, { marketId: linked.id })).statusCode).toBe(200);
    // One admin's link of the market already in it reads its clock and is held there; another
    // admin's unlink comes then. The link holds the market's links, so the unlink waits on it.
    let read!: () => void;
    const reading = new Promise<void>((resolve) => (read = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    clock.hold = async () => {
      read();
      await released;
    };
    const poll = await t.db.$client.connect();
    try {
      const linking = send('POST', url, { marketId: linked.id });
      await reading;
      const unlinking = send('DELETE', `${url}/${linked.id}`, undefined, other.cookie);
      // A link that read its clock before any lock would let the unlink through at once, and then
      // put the market back in with a record before the unlink's.
      await waitForLockWaiter(poll, 'the unlink, on the link the held link locked');
      release();
      const answers = await Promise.all([linking, unlinking]);
      expect(answers.map((res) => res.statusCode)).toEqual([200, 200]);
    } finally {
      release();
      clock.hold = null;
      poll.release();
    }
    // Replayed in time order, the records give the rows as they stand, and no two share a time.
    const records = (await actions()).filter(
      (row) => row.type === 'theme_market_link' || row.type === 'theme_market_unlink',
    );
    const times = records.map((row) => row.createdAt.getTime());
    expect(new Set(times).size).toBe(times.length);
    const replayed = records.reduce((isIn, row) => {
      expect(row.type).toBe(isIn ? 'theme_market_unlink' : 'theme_market_link');
      return row.type === 'theme_market_link';
    }, false);
    const rows = await t.db
      .select()
      .from(schema.themeMarkets)
      .where(eq(schema.themeMarkets.marketId, linked.id));
    expect(rows.length > 0).toBe(replayed);
    expect(records.map((row) => row.type)).toEqual(['theme_market_link', 'theme_market_unlink']);
  });

  it('sets the recommended order, any theme, recorded before and after with no target, refusing an order read before another write (#409)', async () => {
    const a = await create({ name: 'AI' });
    const b = await create({ name: '수능' });
    const c = await create({ name: '지방선거' });
    await withMarket(a.id);
    await withMarket(b.id);
    expect((await send('POST', `/admin/themes/${a.id}/publish`)).statusCode).toBe(200);
    const featured = () => send('GET', '/admin/themes/featured');
    expect(data<AdminFeaturedTheme[]>(await featured())).toEqual([]);
    // Each theme's `updated_at` by id: an UPDATE moves a row, so the table's order is no key.
    const updatedAts = async () =>
      Object.fromEntries(
        (await t.db.select().from(schema.themes)).map((row) => [row.id, row.updatedAt]),
      );
    const updatedBefore = await updatedAts();

    const put = (themeIds: string[], expectedThemeIds: string[], cookie = admin.cookie) =>
      send('PUT', '/admin/themes/featured', { themeIds, expectedThemeIds }, cookie);
    const first = await put([b.id, a.id, c.id], []);
    expect(first.statusCode, first.body).toBe(200);
    const rows = data<AdminFeaturedTheme[]>(first);
    expect(rows.map((row) => [row.id, row.featuredPosition, row.publicMarketCount])).toEqual([
      [b.id, 1, 1],
      [a.id, 2, 1],
      [c.id, 3, 0],
    ]);
    expect(data<AdminFeaturedTheme[]>(await featured())).toEqual(rows);
    // The admin list says each theme's place.
    const list = data<AdminThemeSummary[]>(await send('GET', '/admin/themes'));
    expect(Object.fromEntries(list.map((row) => [row.id, row.featuredPosition]))).toEqual({
      [a.id]: 2,
      [b.id]: 1,
      [c.id]: 3,
    });
    let records = (await actions()).filter((row) => row.type === 'theme_featured_order');
    expect(records).toEqual([
      expect.objectContaining({
        adminId: admin.id,
        targetType: null,
        targetId: null,
        payload: { before: [], after: [b.id, a.id, c.id] },
      }),
    ]);
    // The public answer: only the published one with a public market (a), in its place.
    const shown = await t.app.inject({ method: 'GET', url: '/api/v1/featured-themes' });
    expect(shown.json<{ data: { id: string }[] }>().data.map((row) => row.id)).toEqual([a.id]);
    // A place is no edit of the theme.
    expect(await updatedAts()).toEqual(updatedBefore);

    // Another admin reorders and drops one; an order read before that is refused, nothing written.
    const second = await put([a.id, b.id], [b.id, a.id, c.id], other.cookie);
    expect(data<AdminFeaturedTheme[]>(second).map((row) => [row.id, row.featuredPosition])).toEqual(
      [
        [a.id, 1],
        [b.id, 2],
      ],
    );
    const stale = await put([c.id], [b.id, a.id, c.id]);
    expect(stale.statusCode).toBe(400);
    expect(errorOf(stale).details).toEqual([
      { path: ['expectedThemeIds'], message: 'the recommended order changed since it was read' },
    ]);
    // The same order again writes nothing; an unknown theme is NOT_FOUND naming the list.
    expect((await put([a.id, b.id], [a.id, b.id])).statusCode).toBe(200);
    const unknown = await put([a.id, randomUUID()], [a.id, b.id]);
    expect(unknown.statusCode).toBe(404);
    expect(errorOf(unknown).details?.map((detail) => detail.path)).toEqual([['themeIds']]);
    // Repeats and more than FEATURED_THEMES_MAX are the schema's to refuse.
    expect((await put([a.id, a.id], [a.id, b.id])).statusCode).toBe(400);
    records = (await actions()).filter((row) => row.type === 'theme_featured_order');
    expect(records.map((row) => [row.adminId, row.payload])).toEqual([
      [admin.id, { before: [], after: [b.id, a.id, c.id] }],
      [other.id, { before: [b.id, a.id, c.id], after: [a.id, b.id] }],
    ]);
    // Empty clears it.
    const cleared = await put([], [a.id, b.id]);
    expect(data<AdminFeaturedTheme[]>(cleared)).toEqual([]);
    expect(
      (await t.db.select().from(schema.themes)).every((row) => row.featuredPosition === null),
    ).toBe(true);
  });

  it('orders one write after another when two admins set the recommended order at once (#409)', async () => {
    const a = await create();
    const b = await create();
    const answers = await Promise.all([
      send('PUT', '/admin/themes/featured', { themeIds: [a.id], expectedThemeIds: [] }),
      send(
        'PUT',
        '/admin/themes/featured',
        { themeIds: [b.id, a.id], expectedThemeIds: [] },
        other.cookie,
      ),
    ]);
    // One wins; the other read the order the first wrote and is refused, not merged.
    expect(answers.map((res) => res.statusCode).sort()).toEqual([200, 400]);
    expect((await actions()).filter((row) => row.type === 'theme_featured_order')).toHaveLength(1);
  });
});
