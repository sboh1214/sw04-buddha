/**
 * Admin market CRUD and transitions (PLAN 5.2, 5.5, 12; M3 design 3.4) against the docker `test`
 * profile: create/update per status, a transition's instant and lock (the pause's, #114), the
 * one-admin close gone (#114, ADR-0102: admin-market-pauses.controller.test.ts has the pause and
 * its approved early close), list/detail, and the guard surface (401/403/CSRF). The rule items
 * (#23, ADR-0097): every one written trimmed and read back, the sources replaced in order, the
 * entry refusals with their paths, the open-items check naming each at the submission and the
 * `rules_edited` record; an open market's version items refused as a supplement's (#80, ADR-0101:
 * the supplement itself is admin-markets-supplement.controller.test.ts's). The market times' own
 * cases (#22) are admin-markets-times.controller.test.ts's; here a complete draft sends them
 * (`timesFor`). The review and the open it leads to (#78, #21) are
 * admin-markets-review.controller.test.ts's. Skips when TEST_* are unset.
 */
import { datedArticle } from '../test/evidence.js';
import { schema } from '@buddha/db';
import {
  completeOnboarding,
  createCategory,
  createFillRecord,
  createMarket,
  createOpenedMarket,
  createPosition,
  createSeedScheduledMarket,
  createUser,
  setReleaseSetting,
  TEST_PRICE_PROTECTION_TICKS,
} from '@buddha/db/test';
import {
  ADDED_RULE_ITEMS,
  PRICE_PROTECTION_TICKS_SETTING,
  DEFAULT_JUDGEMENT_TIME_ZONE,
  INT4_MAX,
  MARKET_TEXT_MAX,
  RULE_ITEMS,
  STORABLE_INSTANT_MIN,
  STORABLE_INSTANT_TOO_EARLY,
  ceilToMinute,
  floorToMinute,
  marketChannel,
  type AdminMarket,
  type Market,
  type MarketSummary,
} from '@buddha/shared';
import { randomUUID } from 'node:crypto';
import { asc, eq, inArray, ne } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AdminGuard } from '../auth/admin.guard.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { discoverRoutes } from '../test/routes.js';
import { hasTestInfra } from '../test/setup-env.js';
import { sleep, waitForLockWaiter, waitForMessages } from '../test/wait.js';

const jsonHeaders = { origin: 'http://localhost:3000', 'content-type': 'application/json' };
const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60_000;
/** U+0000: Postgres refuses it in text and jsonb, so the pipe must refuse it first. */
const NUL = String.fromCharCode(0);
/** A pause's body (#114): the reason and the note, as the pause dialog sends them. */
const PAUSE_BODY = {
  publicNoticeConfirmed: true,
  nextNoticeAt: new Date(Date.now() + 3_600_000).toISOString(),
  reason: 'basis_change',
  note: '판정 기준을 검토한다.',
};
/** What the direct AMM kept on a market and the admin detail showed (#125 removed them). */
const AMM_FIELDS = ['liquidityB', 'qYes', 'qNo', 'initialProbBp', 'reserveCoin', 'pYesBp'] as const;

type ListPage = { data: MarketSummary[]; meta: { nextCursor: string | null } };
type ErrorBody = {
  error: { code: string; message: string; details?: { path: (string | number)[] }[] };
};

describe.skipIf(!hasTestInfra)('admin markets (integration)', () => {
  let t: TestApp;
  let admin: TestUser;
  let member: TestUser;
  let category: { id: number; slug: string };

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t?.close(); // undefined when beforeAll timed out waiting for the file lock
  });
  beforeEach(async () => {
    await t.reset();
    await datedArticle(t.db);
    admin = await signUpTestUser(t);
    member = await signUpTestUser(t);
    await t.db
      .update(schema.profiles)
      .set({ role: 'admin' })
      .where(eq(schema.profiles.userId, admin.id));
    // An admin finishes the onboarding like any account before /admin answers it (ADR-0072).
    await completeOnboarding(t.db, { userId: admin.id });
    // The guard caches roles for 60 s (PLAN 10.5); the promotion above happened behind it.
    await t.app.get(AdminGuard).invalidate(admin.id);
    category = await createCategory(t.db, { slug: 'economy', nameKo: '경제' });
    // The 가격 보호 폭 default the test environment enters (#119, ADR-0107 결과 3): a market copies
    // it at creation and its review submission needs one (OPEN_ITEMS_MISSING priceProtection).
    await setReleaseSetting(t.db, {
      adminId: admin.id,
      key: PRICE_PROTECTION_TICKS_SETTING.key,
      status: 'test',
      value: TEST_PRICE_PROTECTION_TICKS,
    });
  });

  const future = () => new Date(Date.now() + 7 * DAY_MS).toISOString();

  /** Every rule item filled in (#23), as the form sends a complete one: no fallback ('없음'). */
  const ruleItems = () => ({
    description:
      '한국은행 금융통화위원회는 해마다 여덟 번 기준금리를 정한다. 다음 결정은 사건 기한 전에 나온다.',
    backgroundLinks: ['https://www.bok.or.kr/portal/main/main.do'],
    yesExplanation: '기준금리가 3% 이하로 내려간다.',
    noExplanation: '기준금리가 3%보다 높게 남는다.',
    yesCondition: '사건 기한까지 한국은행이 기준금리를 3% 이하로 내리면 YES.',
    noCondition: '사건 기한까지 3% 이하로 내리지 않으면 NO.',
    eventDeadline: new Date(Date.now() + 8 * DAY_MS).toISOString(),
    primarySource: { name: '한국은행 보도자료', url: 'https://www.bok.or.kr' },
    fallbackSources: [],
    fallbackCondition: '',
    judgementAsOf: '한국은행 보도자료 게시 시점 기준.',
    longDelayDays: 14,
    delayHandling: '사건이 취소되거나 연기되어 장기 지연 기한까지 발표가 없으면 무효로 판정한다.',
  });

  /**
   * The times a complete draft sends (#22), from the body's final close and 사건 기한: the scheduled
   * open a minute ago, floored, so an approval would open it at once (#21); the judgement 24 hours
   * after the later of the two, raised to the minute (ADR-0098); the zone the form pre-fills; and
   * no announcement ('없음'), so the undecided lead-close gap never blocks the submission.
   */
  const timesFor = (body: Record<string, unknown>) => {
    const ends = [body.closeAt, body.eventDeadline]
      .map((value) => (typeof value === 'string' ? Date.parse(value) : Number.NaN))
      .filter(Number.isFinite);
    return {
      scheduledOpenAt: new Date(floorToMinute(Date.now()) - MINUTE_MS).toISOString(),
      ...(ends.length > 0 && {
        scheduledJudgementAt: new Date(ceilToMinute(Math.max(...ends)) + DAY_MS).toISOString(),
      }),
      judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
    };
  };

  // Every rule item and time, tagged and with its 담당 관리자 (#17, #23, #22, #401); raw creation
  // still needs an explicit liquidity version (#72). A time the overrides give wins.
  const createBody = (overrides: Record<string, unknown> = {}) => {
    const body = {
      title: '기준금리 3% 이하로 인하?',
      ...ruleItems(),
      categoryId: category.id,
      closeAt: future(),
      tags: ['금리', '한국은행'],
      assignedAdminId: admin.id,
      ...overrides,
    };
    return { ...timesFor(body), ...body };
  };

  // Every write names the admin on screen (ADR-0092): `who`'s own account unless the payload
  // names another.
  const post = (url: string, payload: Record<string, unknown> = {}, who: TestUser = admin) =>
    t.app.inject({
      method: 'POST',
      url,
      headers: { ...jsonHeaders, cookie: who.cookie },
      payload: { expectedAccountId: who.id, ...payload },
    });
  const patch = (url: string, payload: Record<string, unknown>, who: TestUser = admin) =>
    t.app.inject({
      method: 'PATCH',
      url,
      headers: { ...jsonHeaders, cookie: who.cookie },
      payload: { expectedAccountId: who.id, ...payload },
    });
  const get = (url: string, cookie = admin.cookie) =>
    t.app.inject({ method: 'GET', url, headers: { cookie } });

  const create = (overrides: Record<string, unknown> = {}) =>
    post('/api/v1/admin/markets', createBody(overrides));
  /** Explicit test settings for a draft that this case intends to submit (#72). */
  async function configureLiquidity(id: string): Promise<AdminMarket> {
    const res = await post(`/api/v1/admin/markets/${id}/liquidity-settings`, {
      baseVersion: null,
      reason: '검수 시험용 유동성 설정',
      settings: {
        budgetCoin: '10000',
        maxLossCoin: '5000',
        b: 100,
        levels: 3,
        quantity: 10,
        safetyTicks: 1,
      },
    });
    expect(res.statusCode).toBe(200);
    return detail(res);
  }
  /** 검수 제출 (#78): the gate of the open-items check (OPEN_ITEMS_MISSING). */
  const submit = (id: string) => post(`/api/v1/admin/markets/${id}/submit`);
  /** 거래 일시 중단 (#114): one admin, at once — the transition these tests watch. */
  const pause = (id: string) => post(`/api/v1/admin/markets/${id}/pause`, PAUSE_BODY);

  /**
   * A market row written by the factory (no events, no tick) owned by the test admin, with one
   * tag (#17). It intentionally has no liquidity configuration, as a legacy row (#72).
   */
  const market = (input: Parameters<typeof createMarket>[1] = {}) =>
    createMarket(t.db, {
      createdBy: admin.id,
      categoryId: category.id,
      tags: ['테스트'],
      ...input,
    });

  const data = <T>(res: { json: <U>() => U }) => res.json<{ data: T }>().data;
  const detail = (res: { json: <U>() => U }) => data<AdminMarket>(res);
  const errorOf = (res: { json: <U>() => U }) => res.json<ErrorBody>().error;
  const detailPath = (res: { json: <U>() => U }) => errorOf(res).details?.[0]?.path;

  /** Every record but the width default's `beforeEach` entered (#119): what a route wrote. */
  async function routeActions() {
    return t.db
      .select()
      .from(schema.adminActions)
      .where(ne(schema.adminActions.type, 'release_setting_change'));
  }

  async function actionsFor(targetId: string) {
    return t.db
      .select()
      .from(schema.adminActions)
      .where(eq(schema.adminActions.targetId, targetId))
      .orderBy(asc(schema.adminActions.createdAt));
  }
  async function marketRow(id: string) {
    const [row] = await t.db.select().from(schema.markets).where(eq(schema.markets.id, id));
    return row!;
  }
  async function eventsFor(marketId: string) {
    return t.db
      .select()
      .from(schema.marketEvents)
      .where(eq(schema.marketEvents.marketId, marketId))
      .orderBy(asc(schema.marketEvents.id));
  }
  /** The market's `market_sources` rows in priority order (#23). */
  async function sourcesOf(marketId: string) {
    return t.db
      .select({
        priority: schema.marketSources.priority,
        name: schema.marketSources.name,
        url: schema.marketSources.url,
      })
      .from(schema.marketSources)
      .where(eq(schema.marketSources.marketId, marketId))
      .orderBy(asc(schema.marketSources.priority));
  }
  /** The rule items of a DTO, in RULE_ITEMS order. */
  const itemsOf = (market: Market) =>
    Object.fromEntries(RULE_ITEMS.map((item) => [item, market[item]]));
  /** The payload of the newest `rules_edited` event the detail shows. */
  const lastRulesEdit = (market: AdminMarket) =>
    market.events.find((event) => event.type === 'rules_edited')?.payload;
  // --- create ---------------------------------------------------------------------------
  it('creates a draft with no price and an audit trail', async () => {
    const res = await create({ slug: 'rate-cut-2026' });
    expect(res.statusCode).toBe(201);
    const created = detail(res);
    expect(created).toMatchObject({
      slug: 'rate-cut-2026',
      title: '기준금리 3% 이하로 인하?',
      status: 'draft',
      category: { slug: 'economy', nameKo: '경제' },
      // No fill yet, so no price (N02 §5): nothing stands in for one.
      lastPrice: null,
      lastFillAt: null,
      lastPrice24hAgo: null,
      volumeCoin: '0',
      tradeCount: 0,
      openAt: null,
      createdBy: admin.id,
      openInterest: { yes: 0, no: 0 },
      settlementSteps: [],
      primarySource: { name: '한국은행 보도자료', url: 'https://www.bok.or.kr' },
      fallbackSources: [],
      imageUrl: null,
      // In the order sent (#17); liquidity remains unset until explicitly configured (#72).
      tags: ['금리', '한국은행'],
      missingOpenItems: ['liquidity'],
    });
    for (const field of AMM_FIELDS) expect(created).not.toHaveProperty(field);
    expect(created.events.map((event) => event.type)).toEqual(['created']);
    // The row's birth names the status it starts in and no status it left (#174); the payload
    // is the body as sent, tags included.
    expect(created.events[0]).toMatchObject({
      actorId: admin.id,
      fromStatus: null,
      toStatus: 'draft',
      payload: { slug: 'rate-cut-2026', tags: ['금리', '한국은행'] },
    });
    expect(await eventsFor(created.id)).toMatchObject([
      { type: 'created', actorId: admin.id, fromStatus: null, toStatus: 'draft' },
    ]);
    // Keyed from birth (M5): the `created` event is the row's first transition event.
    expect(created.statusEventId).toBe(created.events[0]!.id);
    expect((await marketRow(created.id)).statusEventId).toBe(Number(created.events[0]!.id));

    const [action] = await actionsFor(created.id);
    expect(action).toMatchObject({
      adminId: admin.id,
      type: 'market_create',
      targetType: 'market',
    });
    // jsonb payloads are JSON-safe: Coin amounts crossed as strings, never bigint.
    const after = (action!.payload as { after: Record<string, unknown> }).after;
    expect(after).toMatchObject({
      slug: 'rate-cut-2026',
      status: 'draft',
      lastPrice: null,
      tags: ['금리', '한국은행'],
      // The rule items as stored (#23), the sources with them.
      ...itemsOf(created),
    });
    for (const field of [...AMM_FIELDS, 'rules', 'resolutionSource']) {
      expect(after).not.toHaveProperty(field);
    }
    expect(typeof after.volumeCoin).toBe('string');

    // Drafts are the admin's alone.
    expect((await get(`/api/v1/admin/markets/${created.id}`)).statusCode).toBe(200);
    expect(
      (await t.app.inject({ method: 'GET', url: `/api/v1/markets/${created.id}` })).statusCode,
    ).toBe(404);
  });

  it('records creation strictly after the latest role boundary even if the wall clock is behind', async () => {
    const boundary = new Date(Date.now() + 60_000);
    await t.db.insert(schema.adminActions).values({
      adminId: admin.id,
      type: 'admin_revoke',
      targetType: 'user',
      targetId: member.id,
      payload: { reason: '기록 시각 경계 회귀' },
      createdAt: boundary,
    });
    const response = await create();
    expect(response.statusCode, response.body).toBe(201);
    const created = detail(response);
    const row = await marketRow(created.id);
    expect(row.createdAt.getTime()).toBe(boundary.getTime() + 1);
    expect(row.updatedAt).toEqual(row.createdAt);
    expect((await eventsFor(created.id))[0]?.createdAt).toEqual(row.createdAt);
    expect((await actionsFor(created.id))[0]?.createdAt).toEqual(row.createdAt);
  });

  it('derives a slug from the title when none is given, or from a tag alone', async () => {
    const fromTitle = detail(await create({ title: '비트코인 10만 달러 돌파?' }));
    expect(fromTitle.slug).toMatch(/^비트코인-10만-달러-돌파-[a-z0-9]{4}$/);
    const fromTag = detail(await create({ title: '🚀🚀🚀' }));
    expect(fromTag.slug).toMatch(/^market-[a-z0-9]{4}$/);
    // Two markets with one title get two slugs.
    const twin = detail(await create({ title: '비트코인 10만 달러 돌파?' }));
    expect(twin.slug).not.toBe(fromTitle.slug);
  });

  it('refuses a taken, uuid-shaped or malformed slug naming the field; stores NFC', async () => {
    await market({ slug: 'taken-slug' });
    const taken = await create({ slug: 'taken-slug' });
    expect(taken.statusCode).toBe(400);
    expect(errorOf(taken).code).toBe('VALIDATION_ERROR');
    expect(detailPath(taken)).toEqual(['slug']);
    // Nothing of the refused create is left behind.
    expect(await routeActions()).toHaveLength(0);

    for (const slug of [randomUUID(), 'ab', 'Upper-Case', 'has space', 'a'.repeat(81)]) {
      const res = await create({ slug });
      expect({ slug, status: res.statusCode }).toEqual({ slug, status: 400 });
      expect(detailPath(res)).toEqual(['slug']);
    }

    const nfd = '한글-슬러그'.normalize('NFD');
    const created = detail(await create({ slug: nfd }));
    expect(created.slug).toBe('한글-슬러그');
    expect((await marketRow(created.id)).slug).toBe('한글-슬러그');
  });

  it('refuses a category id past the int4 range at the boundary, not with a 500', async () => {
    // categories.id is serial (int4). Without the schema cap the id reaches Postgres as an
    // out-of-range parameter (SQLSTATE 22003), which no handler recognises: malformed input
    // came back as 500 INTERNAL instead of the documented refusal (A-M3-18).
    const draft = detail(await create());
    for (const value of [INT4_MAX + 1, Number.MAX_SAFE_INTEGER]) {
      const created = await create({ categoryId: value });
      expect({ value, code: created.statusCode }).toEqual({ value, code: 400 });
      expect(errorOf(created).code).toBe('VALIDATION_ERROR');
      expect(detailPath(created)).toEqual(['categoryId']);

      const patched = await patch(`/api/v1/admin/markets/${draft.id}`, { categoryId: value });
      expect({ value, code: patched.statusCode }).toEqual({ value, code: 400 });
      expect(detailPath(patched)).toEqual(['categoryId']);
    }

    // The largest id the column can hold still reaches the lookup and gets the 404.
    const edge = await create({ categoryId: INT4_MAX });
    expect(edge.statusCode).toBe(404);
    expect(detailPath(edge)).toEqual(['categoryId']);
  });

  it('validates the category, the close time and the body; a draft may have blank rule items', async () => {
    const unknown = await create({ categoryId: 999_999 });
    expect(unknown.statusCode).toBe(404);
    expect(detailPath(unknown)).toEqual(['categoryId']);

    const retired = await createCategory(t.db, { isActive: false });
    const inactive = await create({ categoryId: retired.id });
    expect(inactive.statusCode).toBe(400);
    expect(errorOf(inactive)).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'This category is disabled',
      details: [{ path: ['categoryId'], message: 'inactive' }],
    });

    const past = await create({ closeAt: new Date(Date.now() - 1_000).toISOString() });
    expect(past.statusCode).toBe(400);
    expect(detailPath(past)).toEqual(['closeAt']);

    for (const bad of [
      { title: '' },
      { imageUrl: 'javascript:alert(1)' },
      { closeAt: 'tomorrow' },
    ]) {
      const res = await create(bad);
      expect({ bad, status: res.statusCode }).toEqual({ bad, status: 400 });
    }
    // A NUL inside otherwise valid text is bad input naming the field, not a driver 500.
    const nul = await create({ title: `기준금리${NUL} 인하?` });
    expect(nul.statusCode).toBe(400);
    expect(errorOf(nul)).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [{ path: ['title'], message: 'must not contain NUL' }],
    });
    expect(await t.db.select().from(schema.markets)).toHaveLength(0);

    // Trimmed at entry (#23): the check names it, the draft is saved.
    const blank = detail(await create({ yesCondition: '   ' }));
    expect(blank).toMatchObject({
      status: 'draft',
      yesCondition: '',
      missingOpenItems: ['yesCondition', 'liquidity'],
    });
  });

  it('refuses a category no new market may be filed under, naming categoryId with the reason', async () => {
    // #17 (ADR-0093 decision 2 #172 item 1): hidden, under a hidden parent, or a top level that has
    // an active sub-category. Create and a category change alike; nothing is written.
    const retiredParent = await createCategory(t.db, { slug: 'retired', nameKo: '은퇴' });
    const underRetired = await createCategory(t.db, {
      slug: 'under-retired',
      nameKo: '은퇴 하위',
      parentId: retiredParent.id,
    });
    await t.db
      .update(schema.categories)
      .set({ isActive: false })
      .where(eq(schema.categories.id, retiredParent.id));
    const hidden = await createCategory(t.db, { slug: 'hidden', nameKo: '숨김', isActive: false });
    const top = await createCategory(t.db, { slug: 'top', nameKo: '상위' });
    const leaf = await createCategory(t.db, { slug: 'leaf', nameKo: '하위', parentId: top.id });
    const draft = detail(await create());
    const live = await market({ status: 'open' });
    for (const [categoryId, reason, message] of [
      [hidden.id, 'inactive', 'This category is disabled'],
      [underRetired.id, 'parent_inactive', 'This category is under a disabled category'],
      [
        top.id,
        'subcategories',
        'This category has sub-categories: file the market under one of them',
      ],
    ] as const) {
      for (const [what, res] of [
        ['create', await create({ categoryId })],
        ['draft', await patch(`/api/v1/admin/markets/${draft.id}`, { categoryId })],
        ['open', await patch(`/api/v1/admin/markets/${live.id}`, { categoryId })],
      ] as const) {
        expect({ what, reason, status: res.statusCode }).toEqual({ what, reason, status: 400 });
        expect(errorOf(res)).toMatchObject({
          code: 'VALIDATION_ERROR',
          message,
          details: [{ path: ['categoryId'], message: reason }],
        });
      }
    }
    expect(await t.db.select().from(schema.markets)).toHaveLength(2);
    expect((await marketRow(draft.id)).categoryId).toBe(category.id);
    expect((await marketRow(live.id)).categoryId).toBe(category.id);
    expect((await actionsFor(live.id)).map((row) => row.type)).toEqual([]);
    // A sub-category is where such a market goes.
    expect(detail(await create({ categoryId: leaf.id })).category).toEqual({
      slug: 'leaf',
      nameKo: '하위',
    });
  });

  it('names a past close time before the category on create, and the category first on a PATCH', async () => {
    // The category's rows are read FOR SHARE before the clock (clock.ts: the instant after every
    // lock), but each refusal is thrown where it always stood: create checks the close time
    // first, a PATCH the category change.
    const hidden = await createCategory(t.db, { slug: 'hidden', nameKo: '숨김', isActive: false });
    const past = new Date(Date.now() - 1_000).toISOString();
    const created = await create({ categoryId: hidden.id, closeAt: past });
    expect(created.statusCode).toBe(400);
    expect(detailPath(created)).toEqual(['closeAt']);
    const draft = detail(await create());
    const patched = await patch(`/api/v1/admin/markets/${draft.id}`, {
      categoryId: hidden.id,
      closeAt: past,
    });
    expect(patched.statusCode).toBe(400);
    expect(errorOf(patched).details).toEqual([{ path: ['categoryId'], message: 'inactive' }]);
    expect(await t.db.select().from(schema.markets)).toHaveLength(1);
  });

  it('keeps a category hidden after the market was filed: naming the current one again is no change', async () => {
    // #172 item 1: an existing market keeps its category when it is hidden later, so a PATCH that
    // sends the current categoryId back (the edit form sends the whole form) is not checked.
    const draft = detail(await create());
    const live = await market({ status: 'open' });
    await t.db
      .update(schema.categories)
      .set({ isActive: false })
      .where(eq(schema.categories.id, category.id));
    for (const id of [draft.id, live.id]) {
      const res = await patch(`/api/v1/admin/markets/${id}`, {
        categoryId: category.id,
        imageUrl: 'https://example.com/kept-category.png',
      });
      expect({ id, status: res.statusCode }).toEqual({ id, status: 200 });
      expect(detail(res)).toMatchObject({
        imageUrl: 'https://example.com/kept-category.png',
        category: { slug: 'economy' },
      });
      expect(detail(res).missingOpenItems).toContain('category');
    }
    // A new market cannot be filed there any more.
    const refused = await create();
    expect(refused.statusCode).toBe(400);
    expect(errorOf(refused).details).toEqual([{ path: ['categoryId'], message: 'inactive' }]);
  });

  // --- tags (#17) -------------------------------------------------------------------------
  it('stores the tags in the order sent; a name that exists in another case or spacing links that tag', async () => {
    // ADR-0093 decision 2 #172 item 2: one tag per name ignoring case and spaces, shared by every
    // category; the spelling it was first made with is the one every market shows.
    const first = detail(await create({ tags: ['AI', '반도체 산업', 'K-팝'] }));
    expect(first.tags).toEqual(['AI', '반도체 산업', 'K-팝']);
    const other = await createCategory(t.db, { slug: 'society', nameKo: '사회' });
    const second = detail(
      await create({ categoryId: other.id, tags: ['  반도체   산업 ', 'ai', '신규 태그'] }),
    );
    expect(second.tags).toEqual(['반도체 산업', 'AI', '신규 태그']);
    // The created event keeps the body as sent (normalised by the schema); the record keeps what
    // was stored.
    expect(second.events[0]!.payload).toMatchObject({ tags: ['반도체 산업', 'ai', '신규 태그'] });
    const [created] = await actionsFor(second.id);
    expect(created!.payload).toMatchObject({ after: { tags: ['반도체 산업', 'AI', '신규 태그'] } });
    const stored = await t.db
      .select({ name: schema.tags.name, nameKey: schema.tags.nameKey })
      .from(schema.tags);
    expect(stored.sort((x, y) => (x.name < y.name ? -1 : 1))).toEqual([
      { name: 'AI', nameKey: 'ai' },
      { name: 'K-팝', nameKey: 'k-팝' },
      { name: '반도체 산업', nameKey: '반도체 산업' },
      { name: '신규 태그', nameKey: '신규 태그' },
    ]);
    const links = await t.db
      .select({ position: schema.marketTags.position })
      .from(schema.marketTags)
      .where(eq(schema.marketTags.marketId, second.id))
      .orderBy(asc(schema.marketTags.position));
    expect(links.map((link) => link.position)).toEqual([1, 2, 3]);
    // Without tags a draft has none (the open-items check counts them missing).
    const bare = detail(await create({ tags: undefined }));
    expect(bare).toMatchObject({ tags: [], missingOpenItems: ['tags', 'liquidity'] });
    // Two creates making the same new tags at once, in opposite orders: one row per tag.
    const [a, b] = await Promise.all([
      create({ tags: ['동시 태그 가', '동시 태그 나'] }),
      create({ tags: ['동시 태그 나', '동시 태그 가'] }),
    ]);
    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    expect(detail(b).tags).toEqual(['동시 태그 나', '동시 태그 가']);
    const concurrent = await t.db
      .select()
      .from(schema.tags)
      .where(inArray(schema.tags.name, ['동시 태그 가', '동시 태그 나']));
    expect(concurrent).toHaveLength(2);
  });

  it('refuses duplicate, malformed or more than five tags naming the field, writing nothing', async () => {
    for (const [tags, path, message] of [
      [['AI', ' ai '], ['tags', 1], 'duplicate tag'],
      [['반도체 산업', '반도체  산업', '금리'], ['tags', 1], 'duplicate tag'],
      [['#AI'], ['tags', 0], undefined],
      [['a'.repeat(21)], ['tags', 0], undefined],
      [['   '], ['tags', 0], undefined],
      [['하나', '둘', '셋', '넷', '다섯', '여섯'], ['tags'], undefined],
    ] as const) {
      const res = await create({ tags });
      expect({ tags, status: res.statusCode }).toEqual({ tags, status: 400 });
      expect(errorOf(res).code).toBe('VALIDATION_ERROR');
      expect(errorOf(res).details?.[0]).toMatchObject({ path, ...(message ? { message } : {}) });
    }
    expect(await t.db.select().from(schema.markets)).toHaveLength(0);
    expect(await t.db.select().from(schema.tags)).toHaveLength(0);
    // The edit refuses the same, before anything is written.
    const draft = detail(await create({ tags: ['금리'] }));
    const dup = await patch(`/api/v1/admin/markets/${draft.id}`, { tags: ['금리', '금리 '] });
    expect(dup.statusCode).toBe(400);
    expect(detailPath(dup)).toEqual(['tags', 1]);
    expect(detail(await get(`/api/v1/admin/markets/${draft.id}`)).tags).toEqual(['금리']);
    expect((await actionsFor(draft.id)).map((row) => row.type)).toEqual(['market_create']);
  });

  it('replaces the whole ordered set on an edit that sends tags, and keeps it on one that does not', async () => {
    const draft = detail(await create({ tags: ['금리', '한국은행'] }));
    const retitled = detail(await patch(`/api/v1/admin/markets/${draft.id}`, { title: '새 제목' }));
    expect(retitled.tags).toEqual(['금리', '한국은행']);
    const reordered = detail(
      await patch(`/api/v1/admin/markets/${draft.id}`, { tags: ['한국은행', '물가', '금리'] }),
    );
    expect(reordered.tags).toEqual(['한국은행', '물가', '금리']);
    const actions = await actionsFor(draft.id);
    expect(actions.at(-1)!.payload).toMatchObject({
      before: { tags: ['금리', '한국은행'] },
      after: { tags: ['한국은행', '물가', '금리'] },
    });
    // A draft may be edited down to none (it cannot be submitted that way).
    const cleared = detail(await patch(`/api/v1/admin/markets/${draft.id}`, { tags: [] }));
    expect(cleared).toMatchObject({ tags: [], missingOpenItems: ['tags', 'liquidity'] });
    expect(
      await t.db.select().from(schema.marketTags).where(eq(schema.marketTags.marketId, draft.id)),
    ).toEqual([]);
    // Tags another market uses stay; an unused one stays too (tags are never deleted).
    expect(await t.db.select().from(schema.tags)).toHaveLength(3);
    // Statuses other than draft and open refuse a tag edit naming status, like any other field.
    const closed = await market({ status: 'closed' });
    const refused = await patch(`/api/v1/admin/markets/${closed.id}`, { tags: ['금리'] });
    expect(refused.statusCode).toBe(400);
    expect(detailPath(refused)).toEqual(['status']);
  });

  it('logs a tag edit of an open market with its before and after, and republishes its status', async () => {
    // ADR-0093 decision 2 #172 item 14: category and tags may change after the open, recorded with
    // who, when, before and after (the `market_update` record); viewers refetch on the repeat.
    const row = await market({ status: 'open', tags: ['AI', '반도체'] });
    const subscriber = new Redis(process.env.TEST_REDIS_URL!, { maxRetriesPerRequest: 1 });
    const received: string[] = [];
    subscriber.on('message', (_channel, message) => received.push(message));
    await subscriber.subscribe(marketChannel(row.id));
    try {
      const res = await patch(`/api/v1/admin/markets/${row.id}`, { tags: ['반도체', '엔비디아'] });
      expect(res.statusCode).toBe(200);
      const edited = detail(res);
      expect(edited).toMatchObject({ status: 'open', tags: ['반도체', '엔비디아'] });
      await waitForMessages(received, 1, 'market:status of the tag edit');
      expect(JSON.parse(received[0]!)).toMatchObject({
        type: 'market:status',
        marketId: row.id,
        status: 'open',
        ts: edited.updatedAt,
      });
      const [action] = await actionsFor(row.id);
      expect(action).toMatchObject({ adminId: admin.id, type: 'market_update' });
      expect(action!.payload).toMatchObject({
        before: { tags: ['AI', '반도체'] },
        after: { tags: ['반도체', '엔비디아'] },
      });
      // The public detail shows the new set.
      const pub = await t.app.inject({ method: 'GET', url: `/api/v1/markets/${row.id}` });
      expect(data<Market>(pub).tags).toEqual(['반도체', '엔비디아']);

      // The same tags in another case are no change: nothing rewritten, nothing published, the
      // stored spelling kept.
      const same = await patch(`/api/v1/admin/markets/${row.id}`, {
        tags: [' 반도체', '엔비디아'],
      });
      expect(detail(same).tags).toEqual(['반도체', '엔비디아']);
      const upper = await patch(`/api/v1/admin/markets/${row.id}`, { tags: ['반도체', 'ai'] });
      expect(detail(upper).tags).toEqual(['반도체', 'AI']);
      await waitForMessages(received, 2, 'market:status of the second tag edit');
      await sleep(100);
      expect(received).toHaveLength(2);
    } finally {
      await subscriber.quit();
    }
    // An open market keeps at least one: none is refused naming tags, before anything is written.
    const emptied = await patch(`/api/v1/admin/markets/${row.id}`, { tags: [] });
    expect(emptied.statusCode).toBe(400);
    expect(errorOf(emptied)).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Tags cannot be removed while the market is open',
      details: [{ path: ['tags'], message: 'required while open' }],
    });
    expect(detail(await get(`/api/v1/admin/markets/${row.id}`)).tags).toEqual(['반도체', 'AI']);
  });

  it('searches the admin list by title only, never by tag', async () => {
    // #17 choice 12: the 관련 시장 picker's `q` stays a title partial match (ADR-0068).
    const tagged = await market({ title: '코스피 3000 돌파?', tags: ['AI'] });
    const titled = await market({ title: 'AI 반도체 수출 증가?', tags: ['수출'] });
    const ids = async (q: string) =>
      data<MarketSummary[]>(await get(`/api/v1/admin/markets?q=${encodeURIComponent(q)}`)).map(
        (row) => row.id,
      );
    expect(await ids('AI')).toEqual([titled.id]);
    expect(await ids('코스피')).toEqual([tagged.id]);
    expect(await ids('수출')).toEqual([titled.id]);
    // Summaries carry no tags (the card has none).
    const [summary] = data<MarketSummary[]>(await get('/api/v1/admin/markets?q=AI'));
    expect(summary).not.toHaveProperty('tags');
  });

  // --- update ---------------------------------------------------------------------------
  it('edits a draft, logs a rule-item edit, and lets its slug and category change', async () => {
    const draft = detail(await create());
    const res = await patch(`/api/v1/admin/markets/${draft.id}`, {
      yesCondition: '새 YES 조건: 한국은행 홈페이지 공지 기준.',
      description: '배경 추가',
    });
    expect(res.statusCode).toBe(200);
    const updated = detail(res);
    expect(updated).toMatchObject({
      lastPrice: null,
      yesCondition: '새 YES 조건: 한국은행 홈페이지 공지 기준.',
      description: '배경 추가',
    });
    expect(updated.events.map((event) => event.type)).toEqual(['rules_edited', 'created']);
    // The items it changed in RULE_ITEMS order, each before and after (#23): 배경 counts.
    expect(updated.events[0]!.payload).toEqual({
      items: ['description', 'yesCondition'],
      before: { description: draft.description, yesCondition: draft.yesCondition },
      after: {
        description: '배경 추가',
        yesCondition: '새 YES 조건: 한국은행 홈페이지 공지 기준.',
      },
    });
    // A rule-item edit changes no status, so it names none (#174) and leaves the key alone.
    expect(updated.events[0]).toMatchObject({ fromStatus: null, toStatus: null });
    expect(updated.statusEventId).toBe(draft.statusEventId);

    const actions = await actionsFor(draft.id);
    expect(actions.map((action) => action.type)).toEqual(['market_create', 'market_update']);
    expect(actions[1]!.payload).toMatchObject({
      before: { yesCondition: draft.yesCondition, description: draft.description },
      after: {
        yesCondition: '새 YES 조건: 한국은행 홈페이지 공지 기준.',
        description: '배경 추가',
      },
    });

    // The same text up to surrounding space is no rule-item edit, and the title is none either.
    const again = await patch(`/api/v1/admin/markets/${draft.id}`, {
      yesCondition: '새 YES 조건: 한국은행 홈페이지 공지 기준. ',
      title: '제목만 바뀐다',
    });
    expect(again.statusCode).toBe(200);
    expect(detail(again).events.filter((event) => event.type === 'rules_edited')).toHaveLength(1);

    // Slug and category can change while draft; a taken slug is refused naming it.
    const other = await createCategory(t.db, { slug: 'society', nameKo: '사회' });
    const moved = await patch(`/api/v1/admin/markets/${draft.id}`, {
      slug: 'rate-cut-2027',
      categoryId: other.id,
    });
    expect(detail(moved)).toMatchObject({
      slug: 'rate-cut-2027',
      category: { slug: 'society', nameKo: '사회' },
    });
    await market({ slug: 'other-slug' });
    const collision = await patch(`/api/v1/admin/markets/${draft.id}`, { slug: 'other-slug' });
    expect(collision.statusCode).toBe(400);
    expect(detailPath(collision)).toEqual(['slug']);
    // A body of nothing but the removed AMM inputs is a body of nothing: they are not fields.
    for (const empty of [{}, { initialProbBp: 7_000, liquidityB: 2_000 }]) {
      const res = await patch(`/api/v1/admin/markets/${draft.id}`, empty);
      expect({ empty, status: res.statusCode }).toEqual({ empty, status: 400 });
    }
    const missing = await patch(`/api/v1/admin/markets/${randomUUID()}`, { title: 'x' });
    expect(missing.statusCode).toBe(404);
  });

  it('lets an open market change its category, tags and image, not its slug, and its rule version’s items by a supplement alone', async () => {
    // #80, ADR-0093 decision 2 #172 item 14: after the open the title, the rule items and the
    // times change by an approved supplement (admin-markets-supplement.controller.test.ts); the
    // category and the tags change here, recorded with their before and after.
    const row = await market({
      status: 'open',
      scheduledAnnouncementAt: new Date(Date.now() + 8 * DAY_MS),
    });
    const url = `/api/v1/admin/markets/${row.id}`;
    const other = await createCategory(t.db, { slug: 'society', nameKo: '사회' });
    const ok = await patch(url, {
      categoryId: other.id,
      tags: ['새 태그'],
      imageUrl: 'https://example.com/cover.png',
    });
    expect(ok.statusCode).toBe(200);
    expect(detail(ok)).toMatchObject({
      category: { slug: 'society' },
      tags: ['새 태그'],
      imageUrl: 'https://example.com/cover.png',
      status: 'open',
    });

    // Each version item changed is refused naming it, set or cleared, whatever else is sent. This
    // market opened before rule versions (`createMarket`: `rule_version` null, D4) and takes no
    // supplement, so the message says the item cannot change until the close; the detail is the
    // one a versioned market's refusal carries (below).
    expect(row.ruleVersion).toBeNull();
    const later = (ms: number) => new Date(row.closeAt.getTime() + ms).toISOString();
    for (const [item, value] of [
      ['title', '제목 수정'],
      ['description', null],
      ['yesExplanation', '고친 YES 쉬운 설명'],
      ['noExplanation', '고친 NO 쉬운 설명'],
      ['yesCondition', '고친 YES 조건'],
      ['noCondition', '고친 NO 조건'],
      ['eventDeadline', later(DAY_MS / 2)],
      ['primarySource', { name: '새 1차 출처', url: 'https://example.com/new' }],
      ['fallbackSources', [{ name: '대체 출처', url: 'https://example.com/fallback' }]],
      ['fallbackCondition', '대체 출처로 넘어간다'],
      ['judgementAsOf', '고친 판정 기준 시점'],
      ['longDelayDays', 30],
      ['delayHandling', '고친 처리'],
      ['scheduledOpenAt', null],
      ['closeAt', later(MINUTE_MS)],
      ['scheduledAnnouncementAt', null],
      ['scheduledJudgementAt', later(3 * DAY_MS)],
      ['judgementTimeZone', 'Asia/Tokyo'],
    ] as const) {
      const res = await patch(url, { [item]: value, tags: ['다른 태그'] });
      expect({ item, status: res.statusCode }).toEqual({ item, status: 400 });
      expect(errorOf(res)).toEqual({
        code: 'VALIDATION_ERROR',
        message: `${item} cannot change until the close: the market opened before rule versions`,
        details: [{ path: [item], message: 'supplement only while open' }],
      });
    }
    // Several at once, in RULE_VERSION_ITEMS order.
    const several = await patch(url, {
      judgementTimeZone: 'Asia/Tokyo',
      closeAt: later(MINUTE_MS),
      title: '제목 수정',
      primarySource: null,
    });
    expect(errorOf(several).details).toEqual(
      ['title', 'primarySource', 'closeAt', 'judgementTimeZone'].map((item) => ({
        path: [item],
        message: 'supplement only while open',
      })),
    );
    // The form sends every field back: the stored value again — padded text, an instant however
    // spelled — is no change, so only what changed counts.
    const resent = await patch(url, {
      title: ` ${row.title} `,
      description: row.description,
      yesCondition: `${row.yesCondition} `,
      eventDeadline: row.eventDeadline!.toISOString().replace('.000Z', 'Z'),
      fallbackSources: [],
      fallbackCondition: '',
      scheduledOpenAt: row.scheduledOpenAt!.toISOString(),
      closeAt: row.closeAt.toISOString(),
      scheduledAnnouncementAt: row.scheduledAnnouncementAt!.toISOString(),
      judgementTimeZone: row.judgementTimeZone,
      imageUrl: 'https://example.com/cover-2.png',
    });
    expect(resent.statusCode).toBe(200);
    expect(detail(resent)).toMatchObject({
      title: row.title,
      closeAt: row.closeAt.toISOString(),
      imageUrl: 'https://example.com/cover-2.png',
    });

    const renamed = await patch(url, { slug: 'new-slug' });
    expect(renamed.statusCode).toBe(400);
    expect(errorOf(renamed)).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'slug cannot change while the market is open',
    });
    expect(detailPath(renamed)).toEqual(['slug']);
    // The slug comes first, then the version items, then the tags.
    expect(detailPath(await patch(url, { slug: 'new-slug', yesCondition: '' }))).toEqual(['slug']);
    expect(detailPath(await patch(url, { tags: [], yesCondition: '' }))).toEqual(['yesCondition']);
    // Refused before anything is written: the two edits' audit rows, no rule event.
    expect((await actionsFor(row.id)).map((action) => action.type)).toEqual([
      'market_update',
      'market_update',
    ]);
    expect(await eventsFor(row.id)).toEqual([]);
    expect((await marketRow(row.id)).slug).toBe(row.slug);

    // A market opened through the review (rule v1, migration 0053's guard on its rules): the
    // refusal is the API's, never the database's, and says a supplement changes the item; its tags
    // still change.
    const { market: versioned } = await createOpenedMarket(t.db, {
      createdBy: admin.id,
      categoryId: category.id,
    });
    const versionedUrl = `/api/v1/admin/markets/${versioned.id}`;
    expect(errorOf(await patch(versionedUrl, { yesCondition: '고친 YES 조건' }))).toEqual({
      code: 'VALIDATION_ERROR',
      message: 'yesCondition change by a supplement alone while the market is open',
      details: [{ path: ['yesCondition'], message: 'supplement only while open' }],
    });
    expect((await patch(versionedUrl, { tags: ['버전', '태그'] })).statusCode).toBe(200);

    const closed = await market({ status: 'closed' });
    const refused = await patch(`/api/v1/admin/markets/${closed.id}`, { title: '늦은 수정' });
    expect(refused.statusCode).toBe(400);
    expect(detailPath(refused)).toEqual(['status']);
    expect(errorOf(refused)).toMatchObject({ message: 'Market is closed' });
  });

  it('publishes the unchanged status after an edit that moves an open market, and only then', async () => {
    // The ONLY delivery a descriptive edit has: no event carries the image or the category, and
    // the web takes them from a REST answer alone, so `update` republishes `market:status` and the
    // client's handler turns that into the refetch (A-M4-36). Three assertions on one
    // subscription: an edit that MOVED an open row publishes exactly one, a resave of the same
    // values publishes none, and a draft — which no public route shows — publishes none either.
    // (A supplement's approval republishes the same way, #80.)
    const row = await market({ status: 'open' });
    const draft = await market({ status: 'draft' });
    const subscriber = new Redis(process.env.TEST_REDIS_URL!, { maxRetriesPerRequest: 1 });
    const received: [string, string][] = [];
    subscriber.on('message', (channel, message) => received.push([channel, message]));
    await subscriber.subscribe(marketChannel(row.id), marketChannel(draft.id));
    try {
      const image = 'https://example.com/new-cover.png';
      const res = await patch(`/api/v1/admin/markets/${row.id}`, { imageUrl: image });
      expect(res.statusCode).toBe(200);
      const edited = detail(res);
      expect(edited.imageUrl).toBe(image);
      await waitForMessages(received, 1, 'market:status of the image edit');
      await sleep(100);
      expect(received).toHaveLength(1);
      expect(received[0]![0]).toBe(marketChannel(row.id));
      // The status is deliberately the one the market already had, and `ts` is this edit's
      // post-lock database clock — the same instant the row and its audit entry carry.
      expect(JSON.parse(received[0]![1])).toMatchObject({
        type: 'market:status',
        marketId: row.id,
        status: 'open',
        ts: edited.updatedAt,
      });

      // A PATCH that writes the same values moves `updated_at` and the audit row and nothing on
      // the wire: the gate is the audit projection, not "the body was non-empty". A draft edit
      // publishes nothing either — there is no room anyone could have joined.
      const resaved = await patch(`/api/v1/admin/markets/${row.id}`, {
        title: row.title,
        imageUrl: 'https://example.com/new-cover.png',
      });
      expect(resaved.statusCode).toBe(200);
      const drafted = await patch(`/api/v1/admin/markets/${draft.id}`, { title: '초안 제목' });
      expect(drafted.statusCode).toBe(200);
      await sleep(100);
      expect(received).toHaveLength(1);
    } finally {
      await subscriber.quit();
    }
  });

  it('lets a draft be edited down to missing rule items, which the submission names', async () => {
    // #23: a draft may be saved with them missing (it cannot be submitted that way). An open
    // market keeps what it had filled through the supplement's RULES_REQUIRED (#80,
    // admin-markets-supplement.controller.test.ts): its PATCH changes no rule item at all.
    const draft = await market({ status: 'draft' });
    const blanked = await patch(`/api/v1/admin/markets/${draft.id}`, {
      yesCondition: '',
      primarySource: null,
      longDelayDays: null,
    });
    expect(blanked.statusCode).toBe(200);
    expect(detail(blanked)).toMatchObject({
      yesCondition: '',
      primarySource: null,
      longDelayDays: null,
      missingOpenItems: ['yesCondition', 'primarySource', 'longDelayDays', 'liquidity'],
    });
  });

  it('stamps every transition row with the instant the transition happened (ADR-0027)', async () => {
    // market_events.created_at used to fall back to the column default `now()`, which is the
    // transaction START — fixed before the transaction waits on the market lock. The event
    // log then sorted a transition below an edit that committed while it queued. Every row a
    // transition writes now carries the post-lock database clock, so the row, its payload and
    // the market column all name one instant. (The open's instant — `open_at`, the `opened` event,
    // the row — is the approval's, in admin-markets-review.controller.test.ts, #21; an approved
    // next path's is the decision's, in admin-market-pauses.controller.test.ts, #114.)
    const row = await market({ status: 'open' });
    const paused = detail(await pause(row.id));
    const pauseEvent = (await eventsFor(row.id)).find((event) => event.type === 'paused')!;
    expect(pauseEvent.createdAt.toISOString()).toBe(paused.updatedAt);
    expect((await marketRow(row.id)).updatedAt.toISOString()).toBe(paused.updatedAt);
    expect(paused.pause.history[0]!.pausedAt).toBe(paused.updatedAt);
    const pauseAction = (await actionsFor(row.id)).find(
      (action) => action.type === 'market_pause',
    )!;
    expect(pauseAction.createdAt.toISOString()).toBe(paused.updatedAt);
  });

  it('keeps a transition above an edit that commits while it waits on the market lock', async () => {
    // The pause begins (its transaction-start `now()` is fixed) and queues on the market
    // lock; a tag PATCH, which takes only the market row, commits meanwhile. The pause then
    // commits with the later instant and must be recorded as the later write: its event and its
    // record carry the post-lock clock, after the edit's record. (An open market's rule items
    // change by a supplement alone since #80, which queues on the market lock itself.)
    const row = await market({ status: 'open' });
    const holder = await t.db.$client.connect();
    let pending: ReturnType<typeof pause> | undefined;
    let released = false;
    try {
      await holder.query('SELECT pg_advisory_lock(hashtext($1))', [row.id]);
      pending = pause(row.id);
      await waitForLockWaiter(holder, 'the pause on the market lock');
      const edited = await patch(`/api/v1/admin/markets/${row.id}`, { tags: ['중단 전 태그'] });
      expect(edited.statusCode).toBe(200);
      await holder.query('SELECT pg_advisory_unlock(hashtext($1))', [row.id]);
      released = true;
      expect((await pending).statusCode).toBe(200);
    } finally {
      if (!released) await holder.query('SELECT pg_advisory_unlock_all()');
      holder.release();
      await pending?.catch(() => undefined);
    }

    const [editAction, pauseAction] = await actionsFor(row.id);
    expect([editAction!.type, pauseAction!.type]).toEqual(['market_update', 'market_pause']);
    const pauseEvent = (await eventsFor(row.id)).find((event) => event.type === 'paused')!;
    expect(pauseEvent.createdAt.getTime()).toBeGreaterThanOrEqual(editAction!.createdAt.getTime());
    expect(pauseAction!.createdAt).toEqual(pauseEvent.createdAt);
    // What the admin screen renders: the pause, with the tags the edit left.
    const shown = detail(await get(`/api/v1/admin/markets/${row.id}`));
    expect(shown.events.map((event) => event.type)).toEqual(['paused']);
    expect(shown.tags).toEqual(['중단 전 태그']);
  });

  // --- the rule items (#23) ----------------------------------------------------------------
  it('writes every rule item trimmed, reads it back, replaces the sources in order and clears with null', async () => {
    const one = { name: '대체 출처 하나', url: 'https://example.com/one' };
    const two = { name: '대체 출처 둘', url: 'https://example.com/two' };
    const res = await create({
      description: '  배경 문장  ',
      // #401: each link trimmed, in the order sent.
      backgroundLinks: [' https://kostat.go.kr/news ', 'http://example.com/a?b=c#d'],
      yesExplanation: '  쉬운 YES 설명 ',
      noExplanation: '쉬운 NO 설명\n',
      yesCondition: '\n YES 조건 ',
      noCondition: ' NO 조건\n',
      eventDeadline: '2026-12-31T14:59:00Z',
      primarySource: { name: ' 통계청 ', url: ' https://kostat.go.kr/board ' },
      // Half-filled: stored, and the open-items check names it.
      fallbackSources: [one, { name: '대체 출처 둘', url: '' }],
      fallbackCondition: ' 1차 출처에 발표가 없으면 대체 출처를 순서대로 본다. ',
      judgementAsOf: ' 통계청 게시 시점 기준. ',
      longDelayDays: 30,
      delayHandling: ' 장기 지연 기한까지 발표가 없으면 무효로 판정한다. ',
    });
    expect(res.statusCode).toBe(201);
    const created = detail(res);
    expect(itemsOf(created)).toEqual({
      description: '배경 문장',
      backgroundLinks: ['https://kostat.go.kr/news', 'http://example.com/a?b=c#d'],
      yesExplanation: '쉬운 YES 설명',
      noExplanation: '쉬운 NO 설명',
      yesCondition: 'YES 조건',
      noCondition: 'NO 조건',
      eventDeadline: '2026-12-31T14:59:00.000Z',
      primarySource: { name: '통계청', url: 'https://kostat.go.kr/board' },
      fallbackSources: [one, { name: '대체 출처 둘', url: '' }],
      fallbackCondition: '1차 출처에 발표가 없으면 대체 출처를 순서대로 본다.',
      judgementAsOf: '통계청 게시 시점 기준.',
      longDelayDays: 30,
      delayHandling: '장기 지연 기한까지 발표가 없으면 무효로 판정한다.',
    });
    expect(created.missingOpenItems).toEqual(['fallbackSources', 'liquidity']);
    // Priority 0 the primary source, 1..n the fallbacks in the order sent.
    expect(await sourcesOf(created.id)).toEqual([
      { priority: 0, name: '통계청', url: 'https://kostat.go.kr/board' },
      { priority: 1, ...one },
      { priority: 2, name: '대체 출처 둘', url: '' },
    ]);
    expect((await marketRow(created.id)).eventDeadline?.toISOString()).toBe(
      '2026-12-31T14:59:00.000Z',
    );
    // The created event keeps the body as parsed, the record what was stored.
    expect(created.events[0]!.payload).toMatchObject({
      eventDeadline: '2026-12-31T14:59:00Z',
      primarySource: { name: '통계청', url: 'https://kostat.go.kr/board' },
      longDelayDays: 30,
    });
    const [createAction] = await actionsFor(created.id);
    expect(createAction!.payload).toMatchObject({ after: itemsOf(created) });

    // An edit with the fallbacks replaces the whole ordered list; the primary source stays.
    const url = `/api/v1/admin/markets/${created.id}`;
    const reordered = detail(await patch(url, { fallbackSources: [two, one] }));
    expect(reordered).toMatchObject({
      primarySource: { name: '통계청', url: 'https://kostat.go.kr/board' },
      fallbackSources: [two, one],
      missingOpenItems: ['liquidity'],
    });
    expect(await sourcesOf(created.id)).toEqual([
      { priority: 0, name: '통계청', url: 'https://kostat.go.kr/board' },
      { priority: 1, ...two },
      { priority: 2, ...one },
    ]);
    expect(lastRulesEdit(reordered)).toEqual({
      items: ['fallbackSources'],
      before: { fallbackSources: [one, { name: '대체 출처 둘', url: '' }] },
      after: { fallbackSources: [two, one] },
    });

    // #400's items edit like the others (ADR-0221): blanked, this draft — made here, a new path
    // (M15-D40) — misses it, and the edit is recorded; filled again, it misses nothing.
    const asOfBlank = detail(await patch(url, { judgementAsOf: '  ' }));
    expect(asOfBlank).toMatchObject({
      judgementAsOf: '',
      missingOpenItems: ['judgementAsOf', 'liquidity'],
    });
    expect(lastRulesEdit(asOfBlank)).toEqual({
      items: ['judgementAsOf'],
      before: { judgementAsOf: '통계청 게시 시점 기준.' },
      after: { judgementAsOf: '' },
    });
    expect(
      detail(await patch(url, { judgementAsOf: '통계청 게시 시점 기준.' })).missingOpenItems,
    ).toEqual(['liquidity']);

    // Null clears a nullable item: 배경, the event deadline, the primary source (its row goes, the
    // fallbacks keep theirs) and the long delay.
    const cleared = detail(
      await patch(url, {
        description: null,
        eventDeadline: null,
        primarySource: null,
        longDelayDays: null,
      }),
    );
    expect(cleared).toMatchObject({
      description: null,
      eventDeadline: null,
      primarySource: null,
      fallbackSources: [two, one],
      longDelayDays: null,
      missingOpenItems: [
        'description',
        'eventDeadline',
        'primarySource',
        'longDelayDays',
        'liquidity',
      ],
    });
    expect((await sourcesOf(created.id)).map((row) => row.priority)).toEqual([1, 2]);
    expect(lastRulesEdit(cleared)).toEqual({
      items: ['description', 'eventDeadline', 'primarySource', 'longDelayDays'],
      before: {
        description: '배경 문장',
        eventDeadline: '2026-12-31T14:59:00.000Z',
        primarySource: { name: '통계청', url: 'https://kostat.go.kr/board' },
        longDelayDays: 30,
      },
      after: { description: null, eventDeadline: null, primarySource: null, longDelayDays: null },
    });
    // The same sources again are no change: no rows rewritten, no event (four so far: the order,
    // the 판정 기준 시점 blanked and filled again, the clearing).
    const resaved = detail(await patch(url, { primarySource: null, fallbackSources: [two, one] }));
    expect(resaved.events.filter((event) => event.type === 'rules_edited')).toHaveLength(4);
    // An item a PATCH does not send keeps its value.
    const retitled = detail(await patch(url, { title: '제목만 바꾼다' }));
    expect(itemsOf(retitled)).toEqual(itemsOf(cleared));
    expect((await actionsFor(created.id)).at(-1)!.payload).toMatchObject({
      before: { fallbackSources: [two, one], primarySource: null },
      after: { fallbackSources: [two, one], primarySource: null },
    });
  });

  it('refuses a malformed rule item naming its path, on a create and on an edit, writing nothing', async () => {
    // #23 (design 2.3): VALIDATION_ERROR with the nested path of the source or the item.
    const draft = detail(await create());
    const source = { name: '출처', url: 'https://example.com/source' };
    const tooLong = 'ㄱ'.repeat(MARKET_TEXT_MAX + 1);
    for (const [body, path, message] of [
      [
        { primarySource: { name: '출처', url: 'ftp://example.com' } },
        ['primarySource', 'url'],
        'Invalid URL',
      ],
      [
        { primarySource: { name: '출처', url: 'javascript:alert(1)' } },
        ['primarySource', 'url'],
        'Invalid URL',
      ],
      [
        { primarySource: { name: '출처', url: 'www.bok.or.kr' } },
        ['primarySource', 'url'],
        'Invalid URL',
      ],
      [
        { primarySource: { name: '출처', url: `https://example.com/${'a'.repeat(481)}` } },
        ['primarySource', 'url'],
        undefined,
      ],
      [
        { primarySource: { name: 'ㄱ'.repeat(501), url: '' } },
        ['primarySource', 'name'],
        undefined,
      ],
      [{ primarySource: { name: '  ', url: ' ' } }, ['primarySource'], 'empty source'],
      [
        { fallbackSources: [source, { name: '대체', url: 'mailto:a@example.com' }] },
        ['fallbackSources', 1, 'url'],
        'Invalid URL',
      ],
      [
        { fallbackSources: [source, { name: '', url: '' }] },
        ['fallbackSources', 1],
        'empty source',
      ],
      [{ fallbackSources: [source, source, source, source] }, ['fallbackSources'], undefined],
      [{ longDelayDays: 0 }, ['longDelayDays'], undefined],
      [{ longDelayDays: 366 }, ['longDelayDays'], undefined],
      [{ longDelayDays: 1.5 }, ['longDelayDays'], undefined],
      [{ longDelayDays: '14' }, ['longDelayDays'], undefined],
      [{ eventDeadline: '2026-12-31' }, ['eventDeadline'], undefined],
      [{ eventDeadline: '2026-12-31T09:00:00+09:00' }, ['eventDeadline'], undefined],
      // 0001-01-01 00:00 KST from the form: year 0000, which Postgres refuses (22008, a 500 before
      // ADR-0097); a year below 100 Postgres keeps but drizzle reads back as 19xx or 20xx.
      [{ eventDeadline: '0000-12-31T15:00:00Z' }, ['eventDeadline'], STORABLE_INSTANT_TOO_EARLY],
      [
        { eventDeadline: '0099-12-31T23:59:59.999Z' },
        ['eventDeadline'],
        STORABLE_INSTANT_TOO_EARLY,
      ],
      [{ yesCondition: null }, ['yesCondition'], undefined],
      [{ description: tooLong }, ['description'], undefined],
      [{ yesCondition: tooLong }, ['yesCondition'], undefined],
      [{ noCondition: tooLong }, ['noCondition'], undefined],
      [{ fallbackCondition: tooLong }, ['fallbackCondition'], undefined],
      [{ delayHandling: tooLong }, ['delayHandling'], undefined],
    ] as const) {
      for (const [what, res] of [
        ['create', await create(body)],
        ['edit', await patch(`/api/v1/admin/markets/${draft.id}`, body)],
      ] as const) {
        expect({ what, path, status: res.statusCode }).toEqual({ what, path, status: 400 });
        expect(errorOf(res).code).toBe('VALIDATION_ERROR');
        expect(errorOf(res).details?.[0]).toMatchObject({ path, ...(message ? { message } : {}) });
      }
    }
    // At the limits, taken: 5,000 characters of text after the trim, 500 of a name and an address.
    const atLimit = await create({
      yesCondition: ` ${'ㄱ'.repeat(MARKET_TEXT_MAX)} `,
      primarySource: { name: 'ㄱ'.repeat(500), url: `https://example.com/${'a'.repeat(480)}` },
      longDelayDays: 365,
    });
    expect(atLimit.statusCode).toBe(201);
    expect((await create({ longDelayDays: 1 })).statusCode).toBe(201);
    // The first and the last instant the deadline takes, each stored and read back unchanged —
    // with the scheduled judgement at the last one, which it may not precede (#22, A1).
    const last = '9999-12-31T23:59:59.999Z';
    for (const eventDeadline of [STORABLE_INSTANT_MIN, last]) {
      const res = await create({ eventDeadline, scheduledJudgementAt: last });
      expect(res.statusCode).toBe(201);
      expect(detail(res)).toMatchObject({ eventDeadline, scheduledJudgementAt: last });
      expect((await marketRow(detail(res).id)).eventDeadline?.toISOString()).toBe(eventDeadline);
      expect((await marketRow(detail(res).id)).scheduledJudgementAt?.toISOString()).toBe(last);
    }
    expect(await t.db.select().from(schema.markets)).toHaveLength(5);
    expect((await actionsFor(draft.id)).map((row) => row.type)).toEqual(['market_create']);
    expect((await marketRow(draft.id)).eventDeadline?.toISOString()).toBe(draft.eventDeadline);

    // A switch condition with no fallback source to switch to: the service's, on the stored
    // values with the body over them — on a create, the body alone.
    const lone = await create({ fallbackCondition: '대체 출처로 넘어가는 조건' });
    expect(lone.statusCode).toBe(400);
    expect(errorOf(lone)).toEqual({
      code: 'VALIDATION_ERROR',
      message: 'A switch condition needs a fallback source to switch to',
      details: [{ path: ['fallbackCondition'], message: 'no fallback source' }],
    });
    const url = `/api/v1/admin/markets/${draft.id}`;
    const alone = await patch(url, { fallbackCondition: '대체 출처로 넘어가는 조건' });
    expect(alone.statusCode).toBe(400);
    expect(detailPath(alone)).toEqual(['fallbackCondition']);
    const withFallback = await patch(url, {
      fallbackSources: [source],
      fallbackCondition: '1차 출처에 발표가 없으면 대체 출처를 본다.',
    });
    expect(withFallback.statusCode).toBe(200);
    // Taking away the fallbacks but not the condition is refused; both together are taken —
    // what the form sends.
    const dropped = await patch(url, { fallbackSources: [] });
    expect(dropped.statusCode).toBe(400);
    expect(detailPath(dropped)).toEqual(['fallbackCondition']);
    const both = await patch(url, { fallbackSources: [], fallbackCondition: '' });
    expect(both.statusCode).toBe(200);
    expect(detail(both)).toMatchObject({
      fallbackSources: [],
      fallbackCondition: '',
      missingOpenItems: ['liquidity'],
    });
    expect(await sourcesOf(draft.id)).toEqual([
      { priority: 0, name: '한국은행 보도자료', url: 'https://www.bok.or.kr' },
    ]);
    // A row stored that way by another writer blocks no edit that leaves both alone.
    const stored = await market({ status: 'draft', fallbackCondition: '대체 출처 없이 남은 조건' });
    const unrelated = await patch(`/api/v1/admin/markets/${stored.id}`, { title: '다른 수정' });
    expect(unrelated.statusCode).toBe(200);
  });

  it('records a draft’s source edit as rules_edited with its before and after, publishing nothing; an open market’s is a supplement’s', async () => {
    const old = { name: '옛 1차 출처', url: 'https://example.com/old' };
    const draft = await market({ status: 'draft', primarySource: old });
    const live = await market({ status: 'open', primarySource: old });
    const subscriber = new Redis(process.env.TEST_REDIS_URL!, { maxRetriesPerRequest: 1 });
    const received: [string, string][] = [];
    subscriber.on('message', (channel, message) => received.push([channel, message]));
    await subscriber.subscribe(marketChannel(draft.id), marketChannel(live.id));
    const fresh = { name: '새 1차 출처', url: 'https://example.com/new' };
    try {
      const res = await patch(`/api/v1/admin/markets/${draft.id}`, { primarySource: fresh });
      expect(res.statusCode).toBe(200);
      // The same sources again change nothing.
      const resaved = await patch(`/api/v1/admin/markets/${draft.id}`, {
        primarySource: fresh,
        fallbackSources: [],
      });
      expect(resaved.statusCode).toBe(200);
      // An open market's sources are its rule version's (#80): refused, nothing written.
      const refused = await patch(`/api/v1/admin/markets/${live.id}`, { primarySource: fresh });
      expect(errorOf(refused).details).toEqual([
        { path: ['primarySource'], message: 'supplement only while open' },
      ]);
      await sleep(100);
      expect(received).toEqual([]);
    } finally {
      await subscriber.quit();
    }
    // The record keeps the sources before and after; the event names the item.
    const [action] = await actionsFor(draft.id);
    expect(action!.payload).toMatchObject({
      before: { primarySource: old, fallbackSources: [] },
      after: { primarySource: fresh, fallbackSources: [] },
    });
    const events = (await eventsFor(draft.id)).filter((event) => event.type === 'rules_edited');
    expect(events.map((event) => [event.type, event.fromStatus, event.toStatus])).toEqual([
      ['rules_edited', null, null],
    ]);
    expect(events[0]!.payload).toEqual({
      items: ['primarySource'],
      before: { primarySource: old },
      after: { primarySource: fresh },
    });
    expect(await sourcesOf(live.id)).toEqual([{ priority: 0, ...old }]);
    expect(await actionsFor(live.id)).toEqual([]);
  });

  // --- the open-items check at the submission (#17, #78) -------------------------------------
  it('copies the 가격 보호 폭 into a market at creation, fills it at the submission and needs one there (#119)', async () => {
    const width = (value: number | null) =>
      setReleaseSetting(t.db, {
        adminId: admin.id,
        key: PRICE_PROTECTION_TICKS_SETTING.key,
        status: value === null ? 'undecided' : 'test',
        value,
      });
    // Created while the default is entered: the market keeps its own copy.
    const copied = await configureLiquidity(detail(await create({ slug: 'width-copied' })).id);
    expect(copied.priceProtectionTicks).toBe(TEST_PRICE_PROTECTION_TICKS);
    expect((await marketRow(copied.id)).priceProtectionTicks).toBe(TEST_PRICE_PROTECTION_TICKS);

    // Created while it is undecided: none, and the submission is refused naming it, writing nothing
    // (ADR-0098 7-5's lead close the precedent).
    await width(null);
    const bare = await configureLiquidity(detail(await create({ slug: 'width-bare' })).id);
    expect(bare).toMatchObject({
      priceProtectionTicks: null,
      missingOpenItems: ['priceProtection'],
    });
    const refused = await submit(bare.id);
    expect(refused.statusCode).toBe(422);
    expect(errorOf(refused)).toMatchObject({
      code: 'OPEN_ITEMS_MISSING',
      details: [{ path: ['priceProtection'], message: 'required' }],
    });
    expect((await marketRow(bare.id)).status).toBe('draft');
    // Once entered, a draft with none shows the default and the submission stores it; a draft
    // with its own copy keeps it (shown and submitted); from the review on the market keeps it
    // whatever the setting becomes.
    await width(7);
    expect(detail(await get(`/api/v1/admin/markets/${bare.id}`))).toMatchObject({
      priceProtectionTicks: 7,
      missingOpenItems: [],
    });
    expect(detail(await get(`/api/v1/admin/markets/${copied.id}`)).priceProtectionTicks).toBe(
      TEST_PRICE_PROTECTION_TICKS,
    );
    expect((await submit(bare.id)).statusCode).toBe(200);
    expect((await marketRow(bare.id)).priceProtectionTicks).toBe(7);
    // The copied draft submitted under the new default stores its own copy, not the 7.
    expect((await submit(copied.id)).statusCode).toBe(200);
    expect(await marketRow(copied.id)).toMatchObject({
      status: 'review',
      priceProtectionTicks: TEST_PRICE_PROTECTION_TICKS,
    });
    await width(3);
    expect(detail(await get(`/api/v1/admin/markets/${bare.id}`)).priceProtectionTicks).toBe(7);
    expect((await marketRow(copied.id)).priceProtectionTicks).toBe(TEST_PRICE_PROTECTION_TICKS);
  });

  it('refuses to submit a draft the open-items check finds wanting (OPEN_ITEMS_MISSING), naming every item in order', async () => {
    // #17, #23, #22: the title, every rule item, the required times, a category a new market may be
    // filed under, 1..5 tags — all named at once, in OPEN_ITEMS order. Here: no rule item but a
    // blank YES condition and a fallback with no address, no time but the close, a top-level
    // category that got a sub-category after the draft was filed, and no tags.
    const created = await post('/api/v1/admin/markets', {
      title: '규칙 항목이 빈 초안',
      yesCondition: '  \n ',
      fallbackSources: [{ name: '이름만 적은 대체 출처', url: '' }],
      categoryId: category.id,
      closeAt: future(),
    });
    expect(created.statusCode).toBe(201);
    const blank = detail(created);
    const blankItems = [
      'description',
      'backgroundLinks',
      'yesExplanation',
      'noExplanation',
      'yesCondition',
      'noCondition',
      'eventDeadline',
      'primarySource',
      'fallbackSources',
      'fallbackCondition',
      'judgementAsOf',
      'longDelayDays',
      'delayHandling',
      // No scheduled open since #404 (M15-D11: the approval chooses it).
      'scheduledJudgementAt',
      'judgementTimeZone',
    ];
    // #401: and no 담당 관리자, last (OPEN_ITEMS).
    expect(blank.missingOpenItems).toEqual([...blankItems, 'tags', 'liquidity', 'assignedAdmin']);
    const leaf = await createCategory(t.db, {
      slug: 'rates',
      nameKo: '금리',
      parentId: category.id,
    });
    const res = await submit(blank.id);
    expect(res.statusCode).toBe(422);
    const named = [...blankItems, 'category', 'tags', 'liquidity', 'assignedAdmin'];
    expect(errorOf(res)).toEqual({
      code: 'OPEN_ITEMS_MISSING',
      message: `The market misses what it needs to open: ${named.join(', ')}`,
      details: [
        ...blankItems.map((item) => ({ path: [item], message: 'required' })),
        { path: ['category'], message: 'subcategories' },
        { path: ['tags'], message: 'required' },
        { path: ['liquidity'], message: 'required' },
        { path: ['assignedAdmin'], message: 'required' },
      ],
    });
    // The detail reports the same, read without the submission's locks.
    expect(detail(await get(`/api/v1/admin/markets/${blank.id}`)).missingOpenItems).toEqual([
      ...blankItems,
      'category',
      'tags',
      'liquidity',
      'assignedAdmin',
    ]);
    // Nothing written: still a draft, no event, no record, no review request.
    expect((await marketRow(blank.id)).status).toBe('draft');
    expect((await eventsFor(blank.id)).map((event) => event.type)).toEqual(['created']);
    expect((await actionsFor(blank.id)).map((row) => row.type)).toEqual(['market_create']);
    expect(await t.db.select().from(schema.approvalRequests)).toHaveLength(0);

    await configureLiquidity(blank.id);

    // Each fixed in turn leaves the rest named: no RULES_REQUIRED at the submission. A fallback
    // needs its address and then its switch condition; with none, no condition is asked for.
    const draftUrl = `/api/v1/admin/markets/${blank.id}`;
    const fallback = { name: '이름만 적은 대체 출처', url: '' };
    const items = ruleItems();
    await patch(draftUrl, {
      ...items,
      ...timesFor({ closeAt: blank.closeAt, ...items }),
      fallbackSources: [fallback],
      fallbackCondition: '',
      assignedAdminId: admin.id,
    });
    expect(errorOf(await submit(blank.id)).details).toEqual([
      { path: ['fallbackSources'], message: 'required' },
      { path: ['fallbackCondition'], message: 'required' },
      { path: ['category'], message: 'subcategories' },
      { path: ['tags'], message: 'required' },
    ]);
    await patch(draftUrl, { fallbackSources: [{ ...fallback, url: 'https://example.com/fb' }] });
    expect(errorOf(await submit(blank.id)).details?.map((issue) => issue.path)).toEqual([
      ['fallbackCondition'],
      ['category'],
      ['tags'],
    ]);
    await patch(draftUrl, { fallbackSources: [], fallbackCondition: '' });
    expect(errorOf(await submit(blank.id)).details).toEqual([
      { path: ['category'], message: 'subcategories' },
      { path: ['tags'], message: 'required' },
    ]);
    await patch(`/api/v1/admin/markets/${blank.id}`, { categoryId: leaf.id });
    const tagless = await submit(blank.id);
    expect(errorOf(tagless)).toMatchObject({
      code: 'OPEN_ITEMS_MISSING',
      details: [{ path: ['tags'], message: 'required' }],
    });
    await patch(`/api/v1/admin/markets/${blank.id}`, { tags: ['금리'] });
    const submitted = await submit(blank.id);
    expect(submitted.statusCode).toBe(200);
    expect(detail(submitted)).toMatchObject({
      status: 'review',
      tags: ['금리'],
      missingOpenItems: [],
    });
    // The submission's record carries the tags like every snapshot.
    const submitAction = (await actionsFor(blank.id)).find((row) => row.type === 'market_submit')!;
    expect(submitAction.payload).toMatchObject({ after: { status: 'review', tags: ['금리'] } });

    // A hidden category, and a sub-category under a hidden parent, are missing the same way —
    // the reason as the message.
    const hidden = await createCategory(t.db, { slug: 'hidden', nameKo: '숨김' });
    const hiddenDraft = await market({ status: 'draft', categoryId: hidden.id });
    const orphanParent = await createCategory(t.db, { slug: 'retired-parent', nameKo: '은퇴' });
    const orphan = await createCategory(t.db, {
      slug: 'orphan',
      nameKo: '고아',
      parentId: orphanParent.id,
    });
    const orphanDraft = await market({ status: 'draft', categoryId: orphan.id });
    await t.db
      .update(schema.categories)
      .set({ isActive: false })
      .where(eq(schema.categories.id, hidden.id));
    await t.db
      .update(schema.categories)
      .set({ isActive: false })
      .where(eq(schema.categories.id, orphanParent.id));
    await configureLiquidity(hiddenDraft.id);
    await configureLiquidity(orphanDraft.id);
    for (const [row, reason] of [
      [hiddenDraft, 'inactive'],
      [orphanDraft, 'parent_inactive'],
    ] as const) {
      const refused = await submit(row.id);
      expect({ reason, status: refused.statusCode }).toEqual({ reason, status: 422 });
      expect(errorOf(refused).details).toEqual([{ path: ['category'], message: reason }]);
      expect((await marketRow(row.id)).status).toBe('draft');
      expect(detail(await get(`/api/v1/admin/markets/${row.id}`)).missingOpenItems).toEqual([
        'category',
      ]);
    }

    // What the market lacks comes before the past close time — a rule item as much as a tag;
    // with nothing missing, the close time is what refuses it.
    const stale = await market({
      status: 'draft',
      closeAt: new Date(Date.now() - 1_000),
      tags: [],
    });
    const lacking = await submit(stale.id);
    expect(lacking.statusCode).toBe(422);
    expect(errorOf(lacking).code).toBe('OPEN_ITEMS_MISSING');
    const staleRules = await market({
      status: 'draft',
      categoryId: leaf.id,
      closeAt: new Date(Date.now() - 1_000),
      eventDeadline: null,
    });
    await configureLiquidity(staleRules.id);
    const undated = await submit(staleRules.id);
    expect(undated.statusCode).toBe(422);
    expect(errorOf(undated).details).toEqual([{ path: ['eventDeadline'], message: 'required' }]);
    const staleTagged = await market({
      status: 'draft',
      categoryId: leaf.id,
      closeAt: new Date(Date.now() - 1_000),
    });
    await configureLiquidity(staleTagged.id);
    const past = await submit(staleTagged.id);
    expect(past.statusCode).toBe(400);
    expect(detailPath(past)).toEqual(['closeAt']);
    expect((await marketRow(staleTagged.id)).status).toBe('draft');

    expect((await submit(randomUUID())).statusCode).toBe(404);
    expect((await submit('not-a-uuid')).statusCode).toBe(400);
  });

  it('reports what the open-items check finds missing on the admin detail, for every status', async () => {
    const draft = detail(await create({ yesCondition: '', tags: [] }));
    expect(draft.missingOpenItems).toEqual(['yesCondition', 'tags', 'liquidity']);
    expect(detail(await get(`/api/v1/admin/markets/${draft.id}`)).missingOpenItems).toEqual([
      'yesCondition',
      'tags',
      'liquidity',
    ]);
    // An open market whose category was hidden after it was filed reports it too, as does one
    // written before tags existed, and one opened before the rule items (#23) every item of them
    // but the fallbacks ('없음' is none missing); the public detail carries neither.
    const live = await market({ status: 'open', tags: [] });
    expect(detail(await get(`/api/v1/admin/markets/${live.id}`)).missingOpenItems).toEqual([
      'tags',
      'liquidity',
    ]);
    // Opened before #23, so before #400 too: 0090 left it legacy_open_items (ADR-0221).
    const legacy = await market({ status: 'open', blankRuleItems: true, legacyOpenItems: true });
    expect(detail(await get(`/api/v1/admin/markets/${legacy.id}`)).missingOpenItems).toEqual([
      'description',
      'yesCondition',
      'noCondition',
      'eventDeadline',
      'primarySource',
      'longDelayDays',
      'delayHandling',
      'liquidity',
    ]);
    // #400's items (ADR-0221, M15-D40): a draft made here — a new path — is asked for them, in
    // RULE_ITEMS order; one from before them (as 0090 left every market) or the seed's is not.
    const plain = detail(
      await create({ yesExplanation: '', noExplanation: ' ', judgementAsOf: '\n' }),
    );
    expect(plain.missingOpenItems).toEqual([
      'yesExplanation',
      'noExplanation',
      'judgementAsOf',
      'liquidity',
    ]);
    expect((await marketRow(plain.id)).legacyOpenItems).toBe(false);
    for (const older of [
      await market({
        status: 'draft',
        legacyOpenItems: true,
        yesExplanation: '',
        noExplanation: '',
        judgementAsOf: '',
      }),
      await createSeedScheduledMarket(t.db, { createdBy: admin.id, categoryId: category.id }),
    ]) {
      const missing = detail(await get(`/api/v1/admin/markets/${older.id}`)).missingOpenItems;
      for (const item of ADDED_RULE_ITEMS) expect(missing, older.slug).not.toContain(item);
    }
    // A blank title, which no route stores, is named first (the check is N03 §2's list).
    await t.db.update(schema.markets).set({ title: '   ' }).where(eq(schema.markets.id, legacy.id));
    expect(detail(await get(`/api/v1/admin/markets/${legacy.id}`)).missingOpenItems[0]).toBe(
      'title',
    );
    await t.db
      .update(schema.categories)
      .set({ isActive: false })
      .where(eq(schema.categories.id, category.id));
    expect(detail(await get(`/api/v1/admin/markets/${live.id}`)).missingOpenItems).toEqual([
      'category',
      'tags',
      'liquidity',
    ]);
    expect(detail(await get(`/api/v1/admin/markets/${draft.id}`)).missingOpenItems).toEqual([
      'yesCondition',
      'category',
      'tags',
      'liquidity',
    ]);
    const pub = data<Market>(
      await t.app.inject({ method: 'GET', url: `/api/v1/markets/${live.id}` }),
    );
    expect(pub).not.toHaveProperty('missingOpenItems');
    // A top level whose only sub-category is hidden holds markets again.
    await t.db
      .update(schema.categories)
      .set({ isActive: true })
      .where(eq(schema.categories.id, category.id));
    await createCategory(t.db, {
      slug: 'hidden-leaf',
      nameKo: '숨은 하위',
      parentId: category.id,
      isActive: false,
    });
    expect(detail(await get(`/api/v1/admin/markets/${live.id}`)).missingOpenItems).toEqual([
      'tags',
      'liquidity',
    ]);
  });

  it('serves no route that closes a market at once: the one-admin close is gone (#114)', async () => {
    // ADR-0093 decision 1 #173 items 2·4, #172 item 14 (ADR-0102): a market closes at its close
    // (the worker's job, OPEN or PAUSED), or early from PAUSED by another admin's approval of a
    // next path (admin-market-pauses.controller.test.ts) — never by one admin at once.
    expect(discoverRoutes().map((route) => route.key)).not.toContain(
      'POST /admin/markets/:id/close',
    );
    // An open market, and one past its close the worker has not closed yet (A-M3-31: the worker's
    // per-minute scan is the way out now).
    const open = await market({ status: 'open' });
    const late = await market({ status: 'open', closeAt: new Date(Date.now() - 60_000) });
    for (const id of [open.id, late.id]) {
      const res = await post(`/api/v1/admin/markets/${id}/close`);
      expect({ status: res.statusCode, code: errorOf(res).code }).toEqual({
        status: 404,
        code: 'NOT_FOUND',
      });
      expect((await marketRow(id)).status).toBe('open');
      expect(await eventsFor(id)).toEqual([]);
      expect(await actionsFor(id)).toEqual([]);
    }
  });

  it.each([
    ['submit', 'draft', submit],
    ['pause', 'open', pause],
  ] as const)(
    '%s waits for the market advisory lock before touching the row (PLAN 0.2)',
    async (_name, status, transition) => {
      // A session-level lock on the same key from another connection stands in for another
      // writer (a transition, a worker job) holding the transaction-level one. The row `FOR UPDATE`
      // alone would not show this: the fixture row is unlocked, so a transition that skipped
      // `lockMarket` would go straight through.
      const row = await market({ status });
      if (status === 'draft') await configureLiquidity(row.id);
      const beforeActions = await actionsFor(row.id);
      const holder = await t.db.$client.connect();
      let released = false;
      try {
        await holder.query('SELECT pg_advisory_lock(hashtext($1))', [row.id]);
        // light-my-request dispatches lazily: `.then` is what sends the request.
        const pending = transition(row.id).then((res) => res);
        await sleep(300);
        expect((await marketRow(row.id)).status).toBe(status);
        expect(await actionsFor(row.id)).toEqual(beforeActions);

        await holder.query('SELECT pg_advisory_unlock(hashtext($1))', [row.id]);
        released = true;
        const res = await pending;
        expect(res.statusCode).toBe(200);
        expect((await marketRow(row.id)).status).not.toBe(status);
        expect(await actionsFor(row.id)).toHaveLength(beforeActions.length + 1);
      } finally {
        if (!released) await holder.query('SELECT pg_advisory_unlock_all()');
        holder.release();
      }
    },
  );

  // --- list / detail --------------------------------------------------------------------
  it('lists every status including drafts and reviews, newest first, with a keyset cursor', async () => {
    const ids: string[] = [];
    const base = Date.now() - 60 * 60 * 1000;
    const rows: { id: string; createdAt: Date }[] = [];
    for (const [i, status] of (
      ['draft', 'review', 'closed', 'draft', 'cancelled'] as const
    ).entries()) {
      const row = await market({ status });
      ids.push(row.id);
      // Pairs share a created_at, so the id half of the keyset is what orders them.
      const createdAt = new Date(base + Math.floor(i / 2) * 1_000);
      await t.db.update(schema.markets).set({ createdAt }).where(eq(schema.markets.id, row.id));
      rows.push({ id: row.id, createdAt });
    }
    const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const expected = [...rows]
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || byId(b, a))
      .map((row) => row.id);

    const all = await get('/api/v1/admin/markets?limit=3');
    expect(all.statusCode).toBe(200);
    const first = all.json<ListPage>();
    expect(first.data).toHaveLength(3);
    expect(first.meta.nextCursor).toBeTypeOf('string');
    const second = get(
      `/api/v1/admin/markets?limit=3&cursor=${encodeURIComponent(first.meta.nextCursor!)}`,
    );
    const rest = (await second).json<ListPage>();
    expect(rest.data).toHaveLength(2);
    expect(rest.meta.nextCursor).toBeNull();
    const seen = [...first.data, ...rest.data].map((row) => row.id);
    expect(new Set(seen).size).toBe(5);
    // Exact order: created_at desc, id desc as the tiebreak (the public list's keyset).
    expect(seen).toEqual(expected);
    expect([...seen].sort()).toEqual([...ids].sort());

    const drafts = get('/api/v1/admin/markets?status=draft');
    expect((await drafts).json<ListPage>().data.map((row) => row.status)).toEqual([
      'draft',
      'draft',
    ]);
    const reviews = await get('/api/v1/admin/markets?status=review');
    expect(reviews.json<ListPage>().data.map((row) => row.id)).toEqual([ids[1]]);
    expect((await get('/api/v1/admin/markets?status=nope')).statusCode).toBe(400);
  });

  it('shows open interest, the 시장가격 a day ago and the event log on the detail, and no AMM collection (#121)', async () => {
    const row = await market({ status: 'open', lastPrice: 55, tradeCount: 2 });
    const trader = (await createUser(t.db)).user.id;
    await createPosition(t.db, {
      userId: trader,
      marketId: row.id,
      outcome: 'YES',
      qty: 12,
      costBasisCoin: 600n,
    });
    await createPosition(t.db, {
      userId: trader,
      marketId: row.id,
      outcome: 'NO',
      qty: 5,
      costBasisCoin: 200n,
    });
    // Settled rows are not open interest.
    await createPosition(t.db, {
      userId: (await createUser(t.db)).user.id,
      marketId: row.id,
      outcome: 'YES',
      qty: 7,
      costBasisCoin: 300n,
      settled: true,
    });
    // Two fills of the trader's orders against resting orders of another account, each recorded
    // as the intake records it: a buy of 12 at 50 a day and an hour ago, a sell of 2 at 55 an hour
    // ago — so the price a day ago is 50, the panel reading what the public detail reads.
    const counterparty = (await createUser(t.db)).user.id;
    const now = Date.now();
    await createFillRecord(t.db, {
      marketId: row.id,
      incomingOwnerId: trader,
      restingOwnerId: counterparty,
      side: 'buy',
      priceCoin: 50,
      qty: 12,
      createdAt: new Date(now - 25 * 60 * 60 * 1_000),
    });
    await createFillRecord(t.db, {
      marketId: row.id,
      incomingOwnerId: trader,
      restingOwnerId: counterparty,
      side: 'sell',
      priceCoin: 55,
      qty: 2,
      createdAt: new Date(now - 60 * 60 * 1_000),
    });
    await t.db.insert(schema.marketEvents).values([
      {
        marketId: row.id,
        type: 'created',
        actorId: admin.id,
        toStatus: 'draft',
        payload: { source: 'test' },
      },
      {
        marketId: row.id,
        type: 'opened',
        actorId: null,
        fromStatus: 'draft',
        toStatus: 'open',
        payload: null,
      },
    ]);

    const res = await get(`/api/v1/admin/markets/${row.id}`);
    expect(res.statusCode).toBe(200);
    const shown = detail(res);
    expect(shown).toMatchObject({
      id: row.id,
      lastPrice: 55,
      lastPrice24hAgo: 50,
      tradeCount: 2,
      createdBy: admin.id,
      openInterest: { yes: 12, no: 5 },
      settlementSteps: [],
    });
    // Σ incoming buys − Σ incoming sells was the AMM's collection; a CLOB market collects nothing
    // of its own (#121, ADR-0116: the collateral is #93's reconciliation).
    expect(shown).not.toHaveProperty('netCollectedCoin');
    for (const field of AMM_FIELDS) expect(shown).not.toHaveProperty(field);
    expect(
      shown.events.map((event) => [event.type, event.actorId, event.fromStatus, event.toStatus]),
    ).toEqual([
      ['opened', null, 'draft', 'open'],
      ['created', admin.id, null, 'draft'],
    ]);
    expect(shown.events[1]!.payload).toEqual({ source: 'test' });

    expect((await get(`/api/v1/admin/markets/${randomUUID()}`)).statusCode).toBe(404);
    expect((await get('/api/v1/admin/markets/nope')).statusCode).toBe(400);
  });

  // --- the admin on screen (ADR-0092) --------------------------------------------------
  /** A second admin, whose cookie a tab that switched accounts would carry. */
  async function anotherAdmin(): Promise<TestUser> {
    const other = await signUpTestUser(t);
    await t.db
      .update(schema.profiles)
      .set({ role: 'admin' })
      .where(eq(schema.profiles.userId, other.id));
    await completeOnboarding(t.db, { userId: other.id });
    await t.app.get(AdminGuard).invalidate(other.id);
    return other;
  }

  it('refuses every write that names another admin than the cookie’s, before anything is written', async () => {
    const other = await anotherAdmin();
    const draft = await market({ status: 'draft' });
    const open = await market({ status: 'open', closeAt: new Date(Date.now() + DAY_MS) });
    // The screen still shows `admin` while the tab's cookie is `other`'s.
    const asShown = { expectedAccountId: admin.id };
    for (const [what, res] of [
      ['create', await post('/api/v1/admin/markets', { ...createBody(), ...asShown }, other)],
      [
        'update',
        await patch(`/api/v1/admin/markets/${draft.id}`, { title: '바뀜', ...asShown }, other),
      ],
      ['submit', await post(`/api/v1/admin/markets/${draft.id}/submit`, asShown, other)],
      [
        'pause',
        await post(`/api/v1/admin/markets/${open.id}/pause`, { ...PAUSE_BODY, ...asShown }, other),
      ],
    ] as const) {
      expect({ what, status: res.statusCode }).toEqual({ what, status: 403 });
      expect(errorOf(res).code).toBe('FORBIDDEN');
      expect(detailPath(res)).toEqual(['expectedAccountId']);
    }
    // Nothing was written: no new market, the two as they were, no event, no record.
    expect(await t.db.select().from(schema.markets)).toHaveLength(2);
    expect(await marketRow(draft.id)).toMatchObject({ status: 'draft', title: draft.title });
    expect((await marketRow(open.id)).status).toBe('open');
    expect(await t.db.select().from(schema.marketEvents)).toEqual([]);
    expect(await routeActions()).toEqual([]);
  });

  it('asks every write for the admin on screen, and takes the cookie’s own', async () => {
    const draft = await market({ status: 'draft' });
    const unnamed = (method: 'POST' | 'PATCH', url: string, payload: Record<string, unknown>) =>
      t.app.inject({ method, url, headers: { ...jsonHeaders, cookie: admin.cookie }, payload });
    for (const [what, res] of [
      ['create', await unnamed('POST', '/api/v1/admin/markets', createBody())],
      ['update', await unnamed('PATCH', `/api/v1/admin/markets/${draft.id}`, { title: 'x' })],
      ['submit', await unnamed('POST', `/api/v1/admin/markets/${draft.id}/submit`, {})],
      ['pause', await unnamed('POST', `/api/v1/admin/markets/${draft.id}/pause`, PAUSE_BODY)],
    ] as const) {
      expect({ what, status: res.statusCode }).toEqual({ what, status: 400 });
      expect(errorOf(res).code).toBe('VALIDATION_ERROR');
      expect(detailPath(res)).toEqual(['expectedAccountId']);
    }
    // A write with no body at all: the same 400, but the schema's own issue (no object) names no
    // field — `details[0].path` is [].
    const bodyless = await t.app.inject({
      method: 'POST',
      url: `/api/v1/admin/markets/${draft.id}/submit`,
      headers: { origin: jsonHeaders.origin, cookie: admin.cookie },
    });
    expect(bodyless.statusCode).toBe(400);
    expect(errorOf(bodyless).code).toBe('VALIDATION_ERROR');
    expect(detailPath(bodyless)).toEqual([]);
    expect((await marketRow(draft.id)).status).toBe('draft');
    expect(await routeActions()).toEqual([]);
    // The account checked is never stored: the `created` event keeps the fields as sent.
    const created = detail(await create({ slug: 'named-admin' }));
    expect(created.events[0]!.payload).not.toHaveProperty('expectedAccountId');
    const [event] = await eventsFor(created.id);
    expect(event!.payload).not.toHaveProperty('expectedAccountId');
    expect(
      (await patch(`/api/v1/admin/markets/${created.id}`, { yesCondition: '규칙' })).statusCode,
    ).toBe(200);
    await configureLiquidity(created.id);
    expect((await submit(created.id)).statusCode).toBe(200);
    expect((await actionsFor(created.id)).map((row) => [row.type, row.adminId])).toEqual([
      ['market_create', admin.id],
      ['market_update', admin.id],
      ['market_update', admin.id], // explicit liquidity version
      ['market_submit', admin.id],
    ]);
    const live = await market({ status: 'open' });
    expect((await pause(live.id)).statusCode).toBe(200);
    expect((await actionsFor(live.id)).map((row) => [row.type, row.adminId])).toEqual([
      ['market_pause', admin.id],
    ]);
  });

  // --- guards ---------------------------------------------------------------------------
  it('is closed to members and anonymous callers, on reads and writes alike', async () => {
    const row = await market({ status: 'draft' });
    for (const [method, url, payload] of [
      ['GET', '/api/v1/admin/markets', undefined],
      ['GET', `/api/v1/admin/markets/${row.id}`, undefined],
      ['POST', '/api/v1/admin/markets', createBody()],
      ['PATCH', `/api/v1/admin/markets/${row.id}`, { title: 'x' }],
      ['POST', `/api/v1/admin/markets/${row.id}/submit`, undefined],
      ['POST', `/api/v1/admin/markets/${row.id}/pause`, PAUSE_BODY],
    ] as const) {
      const asMember = await t.app.inject({
        method,
        url,
        headers: { ...jsonHeaders, cookie: member.cookie },
        payload,
      });
      expect({ method, url, status: asMember.statusCode }).toEqual({ method, url, status: 403 });
      expect(errorOf(asMember).code).toBe('FORBIDDEN');

      const anonymous = await t.app.inject({ method, url, headers: jsonHeaders, payload });
      expect({ method, url, status: anonymous.statusCode }).toEqual({ method, url, status: 401 });
      expect(errorOf(anonymous).code).toBe('UNAUTHENTICATED');
    }
    expect((await marketRow(row.id)).status).toBe('draft');
    expect(await t.db.select().from(schema.markets)).toHaveLength(1);
    expect(await routeActions()).toHaveLength(0);
  });

  it('refuses a cookie-authenticated mutation whose Origin is not ours (CSRF)', async () => {
    const row = await market({ status: 'draft' });
    for (const origin of ['https://evil.example', 'null']) {
      const created = await t.app.inject({
        method: 'POST',
        url: '/api/v1/admin/markets',
        headers: { origin, 'content-type': 'application/json', cookie: admin.cookie },
        payload: createBody(),
      });
      expect({ origin, status: created.statusCode }).toEqual({ origin, status: 403 });
      expect(errorOf(created).code).toBe('FORBIDDEN');
      const submitted = await t.app.inject({
        method: 'POST',
        url: `/api/v1/admin/markets/${row.id}/submit`,
        headers: { origin, cookie: admin.cookie },
      });
      expect(submitted.statusCode).toBe(403);
    }
    expect(await t.db.select().from(schema.markets)).toHaveLength(1);
    expect((await marketRow(row.id)).status).toBe('draft');
    expect(await routeActions()).toHaveLength(0);

    // No Origin at all (curl, a server) is not a browser and passes; reads are never checked.
    await configureLiquidity(row.id);
    const curl = await t.app.inject({
      method: 'POST',
      url: `/api/v1/admin/markets/${row.id}/submit`,
      headers: { cookie: admin.cookie, 'content-type': 'application/json' },
      payload: { expectedAccountId: admin.id },
    });
    expect(curl.statusCode).toBe(200);
    const read = await t.app.inject({
      method: 'GET',
      url: '/api/v1/admin/markets',
      headers: { origin: 'https://evil.example', cookie: admin.cookie },
    });
    expect(read.statusCode).toBe(200);
  });
});
