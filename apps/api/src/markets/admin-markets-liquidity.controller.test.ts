/** #72: versions, the review's editors (a record, ADR-0219) and opening through the real routes. */
import { schema } from '@buddha/db';
import {
  completeOnboarding,
  createMarket,
  createMarketInReview,
  prepareMarketMakerOpening,
  setReleaseSetting,
  setSupplyCapStandards,
  TEST_PRICE_PROTECTION_TICKS,
} from '@buddha/db/test';
import {
  MARKET_REVIEW_CHECKLIST,
  RELEASE_REASON_REQUIRED,
  type AdminMarket,
  type LiquidityPreset,
} from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AdminGuard } from '../auth/admin.guard.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { datedArticle } from '../test/evidence.js';
import { hasTestInfra } from '../test/setup-env.js';

const headers = { origin: 'http://localhost:3000', 'content-type': 'application/json' };
// Explicit fixture values; none is a launch default.
const settings = {
  budgetCoin: '10000',
  maxLossCoin: '2000',
  b: 100,
  levels: 3,
  quantity: 5,
  safetyTicks: 1,
};
type Response = { statusCode: number; json: <T>() => T };
const detail = (response: Response) => response.json<{ data: AdminMarket }>().data;
const error = (response: Response) =>
  response.json<{
    error: { code: string; details?: { path: (string | number)[]; message: string }[] };
  }>().error;

describe.skipIf(!hasTestInfra)('admin market liquidity (integration)', () => {
  let t: TestApp;
  let creator: TestUser;
  let editor: TestUser;
  let reviewer: TestUser;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });
  async function makeAdmin() {
    const user = await signUpTestUser(t);
    await t.db
      .update(schema.profiles)
      .set({ role: 'admin' })
      .where(eq(schema.profiles.userId, user.id));
    await completeOnboarding(t.db, { userId: user.id });
    await t.app.get(AdminGuard).invalidate(user.id);
    return user;
  }
  beforeEach(async () => {
    await t.reset();
    await datedArticle(t.db);
    creator = await makeAdmin();
    editor = await makeAdmin();
    reviewer = await makeAdmin();
  });
  const url = (id: string) => `/api/v1/admin/markets/${id}`;
  const get = (id: string) =>
    t.app.inject({ method: 'GET', url: url(id), headers: { cookie: creator.cookie } });
  const post = (path: string, user: TestUser, payload: Record<string, unknown> = {}) =>
    t.app.inject({
      method: 'POST',
      url: path,
      headers: { ...headers, cookie: user.cookie },
      payload: { expectedAccountId: user.id, ...payload },
    });
  const save = (id: string, payload: Record<string, unknown> = {}, user = editor) =>
    post(`${url(id)}/liquidity-settings`, user, {
      settings,
      baseVersion: null,
      reason: '예산과 손실 한도를 검토했다',
      ...payload,
    });
  const draft = (overrides: Parameters<typeof createMarket>[1] = {}) =>
    createMarket(t.db, {
      status: 'draft',
      createdBy: creator.id,
      tags: ['유동성'],
      backgroundLinks: ['https://www.bok.or.kr/portal/main/main.do'],
      priceProtectionTicks: TEST_PRICE_PROTECTION_TICKS,
      ...overrides,
    });
  const versions = (id: string) =>
    t.db
      .select()
      .from(schema.marketLiquidityVersions)
      .where(eq(schema.marketLiquidityVersions.marketId, id));
  const submit = (id: string) => post(`${url(id)}/submit`, creator);
  const approve = (market: AdminMarket, user = reviewer) =>
    post(`${url(market.id)}/approve`, user, {
      requestId: market.review.pending!.requestId,
      version: market.review.contentVersion.version,
      checklist: [...MARKET_REVIEW_CHECKLIST],
      reason: '규칙과 예산을 독립 검수했다',
    });

  const presetsUrl = '/api/v1/admin/liquidity-presets';
  const list = async () =>
    (
      await t.app.inject({ method: 'GET', url: presetsUrl, headers: { cookie: editor.cookie } })
    ).json<{ data: { items: LiquidityPreset[] } }>().data.items;
  const custom = { ...settings, supplyCaps: { increaseQty: 15, decreaseQty: 80 }, trialCap: 4 };
  const create = {
    action: 'create',
    name: '낮은 공급량',
    settings: custom,
    reason: '개장 전 물량 검토',
  };
  const savedPreset = (response: Response) => response.json<{ data: LiquidityPreset }>().data;

  it('keeps presets admin-only and refuses another operator, blank reasons, manual prices and mixed groups (#427)', async () => {
    expect((await t.app.inject({ method: 'GET', url: presetsUrl })).statusCode).toBe(401);
    const member = await signUpTestUser(t);
    await completeOnboarding(t.db, { userId: member.id });
    expect((await post(presetsUrl, member, create)).statusCode).toBe(403);
    expect(
      (await t.app.inject({ method: 'GET', url: presetsUrl, headers: { cookie: member.cookie } }))
        .statusCode,
    ).toBe(403);
    expect(
      (await post(presetsUrl, editor, { ...create, expectedAccountId: creator.id })).statusCode,
    ).toBe(403);
    for (const body of [
      { ...create, reason: '   ' },
      { ...create, settings: { ...custom, price: 30 } },
      { ...create, name: '표준' },
    ])
      expect((await post(presetsUrl, editor, body)).statusCode).toBe(400);
    expect(await list()).toMatchObject([{ name: '표준', standard: true }]);
    const res = await post(presetsUrl, editor, create);
    expect(res.statusCode, res.body).toBe(200);
    const { id, version } = savedPreset(res);
    expect((await post(presetsUrl, creator, create)).statusCode).toBe(400);
    for (const changes of [
      { b: 50, quantity: 8 },
      { b: 50, budgetCoin: '20000' },
      { b: 50, safetyTicks: 2 },
      {},
    ]) {
      const refused = await post(presetsUrl, creator, {
        action: 'revise',
        id,
        version,
        settings: { ...custom, ...changes },
        reason: '민감도 조정',
      });
      expect(refused.statusCode, refused.body).toBe(400);
    }
    expect(await list()).toMatchObject([
      { standard: true },
      { id, version: 1, createdBy: editor.id, reason: create.reason, settings: custom },
    ]);
  });

  it('pins an exact version, requires a reason for deviations and preserves the original through edits and archive (#427)', async () => {
    const market = await draft();
    const initial = savedPreset(await post(presetsUrl, editor, create));
    const { id, version } = initial;
    const preset = { id, version };
    const changed = { ...settings, quantity: 8 };
    const bad = await save(market.id, { settings: changed, preset, reason: ' ' });
    expect(bad.statusCode, bad.body).toBe(400);
    expect(await versions(market.id)).toEqual([]);
    const exact = await save(market.id, { preset, m15Rules: true });
    expect(exact.statusCode, exact.body).toBe(200);
    expect(detail(exact).liquidity.current).toMatchObject({
      preset: { id, version: 1, name: create.name, deviated: false },
      supplyCaps: custom.supplyCaps,
      trialCap: 4,
    });
    const reason = '이 시장의 예상 체결 수량을 반영';
    const different = await save(market.id, { settings: changed, baseVersion: 1, reason });
    expect(detail(different).liquidity.current).toMatchObject({
      preset: { id, version: 1, name: create.name, deviated: true },
      reason,
      quantity: 8,
    });
    const revise = {
      action: 'revise',
      ...preset,
      settings: { ...custom, b: 50 },
      reason: '민감도 변경',
    };
    const next = await post(presetsUrl, creator, revise);
    expect(savedPreset(next)).toMatchObject({ id, version: 2, settings: { b: 50 } });
    expect((await post(presetsUrl, creator, revise)).statusCode).toBe(400);
    const other = await draft();
    expect((await save(other.id, { preset })).statusCode).toBe(400);
    const end = await post(presetsUrl, editor, {
      action: 'archive',
      id,
      version: 2,
      reason: '새 시장에 적용 중지',
    });
    expect(savedPreset(end)).toMatchObject({ id, archived: true });
    const { adminActions } = schema;
    const events = await t.db
      .select({
        adminId: adminActions.adminId,
        targetType: adminActions.targetType,
        targetId: adminActions.targetId,
        payload: adminActions.payload,
        createdAt: adminActions.createdAt,
      })
      .from(adminActions)
      .where(eq(adminActions.type, 'liquidity_preset_change'))
      .orderBy(sql`(${adminActions.payload}->>'version')::integer`);
    expect(events).toEqual(
      (
        [
          [initial, editor, 'create', create.reason],
          [savedPreset(next), creator, 'revise', revise.reason],
          [savedPreset(end), editor, 'archive', '새 시장에 적용 중지'],
        ] as const
      ).map(([row, user, action, reason], index) => ({
        adminId: user.id,
        targetType: 'liquidity_preset',
        targetId: id,
        payload: {
          action,
          name: create.name,
          previousVersion: index || null,
          version: index + 1,
          reason,
        },
        createdAt: new Date(row.createdAt!),
      })),
    );
    expect(
      (await save(other.id, { preset: { id, version: savedPreset(end).version } })).statusCode,
    ).toBe(400);
    expect(await versions(other.id)).toEqual([]);
    expect(detail(await get(market.id)).liquidity.history).toMatchObject([
      { version: 2, b: 100, quantity: 8, preset: { id, version: 1, deviated: true } },
      { version: 1, b: 100, quantity: 5, preset: { id, version: 1, deviated: false } },
    ]);
  });

  it('requires explicit liquidity before review and stores exact Coin strings without moving funds', async () => {
    const market = await draft();
    expect(detail(await get(market.id)).liquidity).toEqual({
      current: null,
      openedVersion: null,
      history: [],
    });
    expect(error(await submit(market.id))).toMatchObject({
      code: 'OPEN_ITEMS_MISSING',
      details: [{ path: ['liquidity'], message: 'required' }],
    });
    const balances = await t.db.select().from(schema.balances);
    const ledger = await t.db.select().from(schema.ledgerEntries);
    const response = await save(market.id, {
      settings: { ...settings, budgetCoin: '1000000000000000' },
    });
    expect(response.statusCode).toBe(200);
    expect(detail(response).liquidity.current).toMatchObject({
      ...settings,
      budgetCoin: '1000000000000000',
      version: 1,
      createdBy: { id: editor.id },
    });
    expect(detail(response).missingOpenItems).not.toContain('liquidity');
    expect(await t.db.select().from(schema.balances)).toEqual(balances);
    expect(await t.db.select().from(schema.ledgerEntries)).toEqual(ledger);
  });

  it('appends history and audit with the prior version; rejects unchanged and stale forms', async () => {
    const market = await draft();
    expect((await save(market.id)).statusCode).toBe(200);
    const second = await save(market.id, {
      baseVersion: 1,
      settings: { ...settings, b: 150 },
      reason: '곡선 기울기를 다시 검토했다',
    });
    expect(second.statusCode).toBe(200);
    expect(detail(second).liquidity.history.map((row) => [row.version, row.b])).toEqual([
      [2, 150],
      [1, 100],
    ]);
    expect(error(await save(market.id, { baseVersion: 1 }))).toMatchObject({
      details: [{ path: ['baseVersion'], message: 'stale' }],
    });
    expect(
      error(await save(market.id, { baseVersion: 2, settings: { ...settings, b: 150 } })),
    ).toMatchObject({ details: [{ path: ['settings'], message: 'unchanged' }] });
    expect(await versions(market.id)).toHaveLength(2);
    const audit = await t.db
      .select()
      .from(schema.adminActions)
      .where(eq(schema.adminActions.targetId, market.id));
    expect(audit.map((row) => row.payload)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          liquidity: {
            beforeVersion: 1,
            afterVersion: 2,
            settings: { ...settings, b: 150 },
            m15Rules: false,
            supplyCaps: null,
            trialCap: null,
          },
          reason: '곡선 기울기를 다시 검토했다',
        }),
      ]),
    );
  });

  it("records the 'M15 운영 규칙' 표시 an admin chooses with a new version, and opens with it (#410)", async () => {
    const market = await draft();
    // Unmarked unless chosen (today's rules), as every version before migration 0097.
    const first = await save(market.id);
    expect(first.statusCode).toBe(200);
    expect(detail(first).liquidity.current).toMatchObject({ version: 1, m15Rules: false });
    // The marker alone is a new version, by one admin with the version's reason (M15-Q7).
    const marked = await save(market.id, {
      baseVersion: 1,
      m15Rules: true,
      reason: '재초기화 뒤 시장이라 M15 운영 규칙을 고른다',
    });
    expect(marked.statusCode).toBe(200);
    expect(detail(marked).liquidity.current).toMatchObject({
      version: 2,
      m15Rules: true,
      createdBy: { id: editor.id },
      reason: '재초기화 뒤 시장이라 M15 운영 규칙을 고른다',
    });
    expect(detail(marked).liquidity.history.map((row) => [row.version, row.m15Rules])).toEqual([
      [2, true],
      [1, false],
    ]);
    expect(error(await save(market.id, { baseVersion: 2, m15Rules: true }))).toMatchObject({
      details: [{ path: ['settings'], message: 'unchanged' }],
    });
    expect(error(await save(market.id, { baseVersion: 2, m15Rules: 'yes' }))).toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    // A client that leaves it out (a script, a stale screen) keeps the current version's marker
    // (ADR-0232 I-2): the same settings are unchanged, new ones a version that is still marked.
    expect(error(await save(market.id, { baseVersion: 2 }))).toMatchObject({
      details: [{ path: ['settings'], message: 'unchanged' }],
    });
    const kept = await save(market.id, { baseVersion: 2, settings: { ...settings, b: 150 } });
    expect(kept.statusCode).toBe(200);
    expect(detail(kept).liquidity.current).toMatchObject({ version: 3, m15Rules: true });
    expect((await versions(market.id)).map((row) => row.m15Rules).sort()).toEqual([
      false,
      true,
      true,
    ]);
    const audit = await t.db
      .select()
      .from(schema.adminActions)
      .where(eq(schema.adminActions.targetId, market.id));
    expect(audit.map((row) => row.payload)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          liquidity: {
            beforeVersion: 1,
            afterVersion: 2,
            settings,
            m15Rules: true,
            supplyCaps: null,
            trialCap: null,
          },
        }),
        expect.objectContaining({
          liquidity: {
            beforeVersion: 2,
            afterVersion: 3,
            settings: { ...settings, b: 150 },
            m15Rules: true,
            supplyCaps: null,
            trialCap: null,
          },
        }),
      ]),
    );
    // Reviewed and opened, the market keeps the version it was approved with, marker and all.
    const submitted = await submit(market.id);
    expect(submitted.statusCode).toBe(200);
    await prepareMarketMakerOpening(t.db, market.id);
    const opened = await approve(detail(submitted));
    expect(opened.statusCode).toBe(200);
    expect(detail(opened)).toMatchObject({
      status: 'open',
      liquidity: { openedVersion: 3, current: { version: 3, m15Rules: true } },
    });
  });

  it('records the supply caps’ standard values on a marked version and in its record (#411, ADR-0235)', async () => {
    const market = await draft();
    // While either standard value is 미정, a marked version has no caps: today's quote plan.
    const marked = await save(market.id, { m15Rules: true });
    expect(detail(marked).liquidity.current).toMatchObject({
      m15Rules: true,
      supplyCaps: null,
      trialCap: null,
    });
    await setReleaseSetting(t.db, {
      adminId: editor.id,
      key: 'market_maker.default_trial_cap',
      status: 'proposal',
      value: 5,
    });
    await setSupplyCapStandards(t.db, { adminId: editor.id, increase: 20, decrease: 100 });
    // The same six values and marker take a new version that records the caps.
    const capped = await save(market.id, { baseVersion: 1, m15Rules: true });
    expect(capped.statusCode).toBe(200);
    expect(detail(capped).liquidity.current).toMatchObject({
      version: 2,
      m15Rules: true,
      supplyCaps: { increaseQty: 20, decreaseQty: 100 },
      trialCap: 5,
    });
    // An unmarked version never takes them.
    const unmarked = await save(market.id, { baseVersion: 2, m15Rules: false });
    expect(detail(unmarked).liquidity.history.map((row) => row.trialCap)).toEqual([null, 5, null]);
    expect(detail(unmarked).liquidity.history.map((row) => row.supplyCaps)).toEqual([
      null,
      { increaseQty: 20, decreaseQty: 100 },
      null,
    ]);
    const audit = await t.db
      .select()
      .from(schema.adminActions)
      .where(eq(schema.adminActions.targetId, market.id));
    expect(audit.map((row) => row.payload)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          liquidity: {
            beforeVersion: 1,
            afterVersion: 2,
            settings,
            m15Rules: true,
            supplyCaps: { increaseQty: 20, decreaseQty: 100 },
            trialCap: 5,
          },
        }),
      ]),
    );
  });

  it('serializes competing first saves so exactly one version and audit survive', async () => {
    const market = await draft();
    const responses = await Promise.all([
      save(market.id),
      save(market.id, { settings: { ...settings, b: 200 } }, reviewer),
    ]);
    expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 400]);
    expect(error(responses.find((response) => response.statusCode === 400)!)).toMatchObject({
      details: [{ path: ['baseVersion'], message: 'stale' }],
    });
    expect(await versions(market.id)).toHaveLength(1);
    expect(
      await t.db
        .select()
        .from(schema.adminActions)
        .where(eq(schema.adminActions.targetId, market.id)),
    ).toHaveLength(1);
  });

  it.each([
    ['budgetCoin', '0'],
    ['maxLossCoin', '10001'],
    ['budgetCoin', 10000],
    ['b', 0],
    ['b', 1e308],
    ['levels', 0],
    ['quantity', 1.5],
    ['safetyTicks', -1],
  ])('rejects invalid %s without a version or audit', async (key, value) => {
    const market = await draft();
    const response = await save(market.id, { settings: { ...settings, [key]: value } });
    expect(response.statusCode).toBe(400);
    expect(error(response).code).toBe('VALIDATION_ERROR');
    expect(await versions(market.id)).toEqual([]);
    expect(
      await t.db
        .select()
        .from(schema.adminActions)
        .where(eq(schema.adminActions.targetId, market.id)),
    ).toEqual([]);
  });

  it('rejects an account switch, a non-admin and a missing reason before writing', async () => {
    const market = await draft();
    const switched = await save(market.id, { expectedAccountId: creator.id });
    expect(switched.statusCode).toBe(403);
    expect(error(switched).details?.[0]?.path).toEqual(['expectedAccountId']);
    const user = await signUpTestUser(t);
    await completeOnboarding(t.db, { userId: user.id });
    expect((await save(market.id, {}, user)).statusCode).toBe(403);
    expect((await save(market.id, { reason: ' ' })).statusCode).toBe(400);
    expect(await versions(market.id)).toEqual([]);
  });

  it('keeps a liquidity editor as a review editor who may approve, and freezes the exact version at opening', async () => {
    const market = await draft();
    expect((await save(market.id)).statusCode).toBe(200);
    const submitted = await submit(market.id);
    expect(submitted.statusCode).toBe(200);
    // The save is a `market_update`, so its admin is the review's editor: a record that refuses
    // nothing, the review being one admin's (ADR-0219, #398).
    expect(detail(submitted).review.editors.map((admin) => admin.id)).toEqual([editor.id]);
    // #404 (ADR-0226; M15-D10): in REVIEW a new version is the next 내용 버전, the request as it
    // was; the approval of the version submitted is then refused, the latest approved.
    const reviewed = await save(market.id, { baseVersion: 1, settings: { ...settings, b: 200 } });
    expect(reviewed.statusCode).toBe(200);
    expect(detail(reviewed)).toMatchObject({
      status: 'review',
      liquidity: { current: { version: 2, b: 200 } },
      review: { pending: detail(submitted).review.pending },
    });
    expect((await approve(detail(submitted), editor)).statusCode).toBe(400);
    await prepareMarketMakerOpening(t.db, market.id);
    const opened = await approve(detail(await get(market.id)), editor);
    expect(opened.statusCode).toBe(200);
    expect(detail(opened)).toMatchObject({
      status: 'open',
      liquidity: { openedVersion: 2, current: { version: 2, b: 200 } },
    });
    expect(
      (await save(market.id, { baseVersion: 2, settings: { ...settings, b: 250 } })).statusCode,
    ).toBe(400);
    expect(await versions(market.id)).toHaveLength(2);
    const publicDetail = await t.app.inject({ method: 'GET', url: `/api/v1/markets/${market.id}` });
    expect(publicDetail.statusCode).toBe(200);
    const publicMarket = publicDetail.json<{ data: Record<string, unknown> }>().data;
    for (const field of [
      'liquidity',
      'currentLiquidityVersion',
      'openedLiquidityVersion',
      'budgetCoin',
      'maxLossCoin',
    ])
      expect(publicMarket).not.toHaveProperty(field);
  });

  it('releases a scheduled market to review on a new setting version, and a revert still takes it back', async () => {
    const market = await draft({
      scheduledOpenAt: new Date(Math.floor(Date.now() / 60_000) * 60_000 + 86_400_000),
    });
    await save(market.id);
    const submitted = detail(await submit(market.id));
    const scheduled = detail(await approve(submitted));
    expect(scheduled.status).toBe('scheduled');
    expect(scheduled.liquidity.openedVersion).toBeNull();
    // A dialog read while the market was in review never says it releases the approval: refused
    // before anything is written (ADR-0226 I-10).
    const unconfirmed = await save(market.id, {
      baseVersion: 1,
      settings: { ...settings, b: 150 },
    });
    expect(unconfirmed.statusCode).toBe(400);
    expect(error(unconfirmed).details).toEqual([
      { path: ['releaseApproval'], message: RELEASE_REASON_REQUIRED },
    ]);
    expect(detail(await get(market.id))).toMatchObject({
      status: 'scheduled',
      liquidity: { current: { version: 1 } },
      review: { contentVersion: { version: scheduled.review.contentVersion.version } },
    });
    expect(await versions(market.id)).toHaveLength(1);
    // #404 (ADR-0226; M15-D10 '해제 대상은 … 봇 설정·배정 예산'): the approval is released first.
    const released = await save(market.id, {
      baseVersion: 1,
      settings: { ...settings, b: 150 },
      releaseApproval: true,
    });
    expect(released.statusCode).toBe(200);
    expect(detail(released)).toMatchObject({
      status: 'review',
      liquidity: { current: { version: 2, b: 150 }, openedVersion: null },
    });
    expect(detail(released).review.log[0]).toMatchObject({
      type: 'approval_released',
      changedItems: ['liquidity'],
    });
    expect(
      (
        await post(`${url(market.id)}/revert`, creator, {
          reason: '개장 전에 예산을 다시 검토한다',
        })
      ).statusCode,
    ).toBe(200);
    const changed = await save(market.id, { baseVersion: 2, settings: { ...settings, b: 175 } });
    expect(changed.statusCode).toBe(200);
    expect(detail(changed)).toMatchObject({
      status: 'draft',
      liquidity: { current: { version: 3, b: 175 }, openedVersion: null },
    });
  });

  it('rechecks the liquidity gate when approving a legacy review without settings', async () => {
    const { market } = await createMarketInReview(t.db, {
      createdBy: creator.id,
      withoutLiquidity: true,
    });
    const before = detail(await get(market.id));
    const response = await approve(before);
    expect(response.statusCode).toBe(422);
    expect(error(response)).toMatchObject({
      code: 'OPEN_ITEMS_MISSING',
      details: [{ path: ['liquidity'], message: 'required' }],
    });
    const after = detail(await get(market.id));
    expect(after.status).toBe('review');
    expect(after.review.pending).toEqual(before.review.pending);
    expect(after.liquidity).toEqual({ current: null, openedVersion: null, history: [] });
  });

  it('serializes a setting edit with review submission without changing the submitted version later', async () => {
    const market = await draft();
    expect((await save(market.id)).statusCode).toBe(200);
    const [edited, submitted] = await Promise.all([
      save(market.id, { baseVersion: 1, settings: { ...settings, b: 150 } }),
      submit(market.id),
    ]);
    // #404: a draft's and a REVIEW market's settings both take a new version, so the edit lands
    // whichever goes first; the submission names the 내용 버전 it submitted, the edit's or the one
    // before, and the market moves on to the edit's.
    expect(submitted.statusCode).toBe(200);
    expect(edited.statusCode).toBe(200);
    const shown = detail(submitted);
    const before = shown.liquidity.current!.version === 1;
    expect(shown).toMatchObject({
      status: 'review',
      liquidity: { current: { version: before ? 1 : 2, b: before ? 100 : 150 } },
    });
    const [request] = await t.db
      .select()
      .from(schema.approvalRequests)
      .where(eq(schema.approvalRequests.targetId, market.id));
    expect(request!.payload).toMatchObject({ version: shown.review.contentVersion.version });
    const now = detail(await get(market.id));
    expect(now).toMatchObject({ status: 'review', liquidity: { current: { version: 2, b: 150 } } });
    expect(now.review.contentVersion.version).toBe(
      shown.review.contentVersion.version + (before ? 1 : 0),
    );
    expect(await versions(market.id)).toHaveLength(2);
  });
});
