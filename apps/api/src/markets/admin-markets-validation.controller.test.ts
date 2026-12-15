/**
 * 자동 검증 (#402, ADR-0224; M15-D9·D13·D40, N07 §4.2·§9) through the admin routes against the docker
 * `test` profile: the run of the current version on the admin detail, the run each draft version
 * and the submission store, and the approval that runs the checks again on the version it
 * approves — an error refuses it whatever reason is sent (MARKET_VALIDATION_FAILED; a required
 * item, the time order and the lead close as OPEN_ITEMS_MISSING before it, a passed announcement
 * as a passed close), a warning without a 경고 무시 사유 refuses it on `warningReason`, and the run
 * it went through with is stored with the warnings it passed and their reason. A date at or
 * before the scheduled open is a result known by date too, at the approval and the reschedule.
 * The checklist is the three items of meaning. A request pending from before #402 has no stored
 * run: the approval checks it all the same. Skips when TEST_* are unset.
 */
import { randomUUID } from 'node:crypto';
import { datedArticle } from '../test/evidence.js';
import { completeSemanticReview } from '../test/semantic-review.js';
import { schema } from '@buddha/db';
import {
  completeOnboarding,
  createCategory,
  createMarketInReview,
  setReleaseSetting,
  TEST_PRICE_PROTECTION_TICKS,
} from '@buddha/db/test';
import {
  MARKET_REVIEW_CHECKLIST,
  MARKET_REVIEW_RECORDED_CHECKLIST,
  OPEN_AFTER_KNOWN_RESULT,
  PRICE_PROTECTION_TICKS_SETTING,
  REVIEW_VERSION_NOT_LATEST,
  SEMANTIC_WARNINGS,
  WARNING_REASON_REQUIRED,
  floorToMinute,
  type AdminMarket,
} from '@buddha/shared';
import { asc, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminGuard } from '../auth/admin.guard.js';
import { MarketJobs } from '../jobs/market-jobs.service.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { hasTestInfra } from '../test/setup-env.js';

const jsonHeaders = { origin: 'http://localhost:3000', 'content-type': 'application/json' };
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

type ErrorBody = {
  error: {
    code: string;
    message: string;
    details?: { path: (string | number)[]; message: string }[];
  };
};
type Res = { statusCode: number; json: <U>() => U };

const iso = (ms: number) => new Date(ms).toISOString();
/** A whole minute a week ahead: the close the tests' drafts start from. */
const week = () => floorToMinute(Date.now()) + 7 * DAY_MS;

describe.skipIf(!hasTestInfra)('admin market 자동 검증 (integration)', () => {
  let t: TestApp;
  let creator: TestUser;
  let reviewer: TestUser;
  let category: { id: number; slug: string };
  let drafts = 0;
  const fetched: string[] = [];
  const unavailable = new Set<string>();

  beforeAll(async () => {
    t = await createTestApp({
      sourceProbe: (url) => {
        fetched.push(url);
        return Promise.resolve(!unavailable.has(url));
      },
    });
  });
  afterAll(async () => {
    await t?.close(); // undefined when beforeAll timed out waiting for the file lock
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** An admin who finished the onboarding (ADR-0072), past the guard's role cache. */
  async function makeAdmin(): Promise<TestUser> {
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
    fetched.length = 0;
    unavailable.clear();
    await datedArticle(t.db);
    creator = await makeAdmin();
    reviewer = await makeAdmin();
    category = await createCategory(t.db, { slug: 'economy', nameKo: '경제' });
    await setReleaseSetting(t.db, {
      adminId: creator.id,
      key: PRICE_PROTECTION_TICKS_SETTING.key,
      status: 'test',
      value: TEST_PRICE_PROTECTION_TICKS,
    });
  });

  const post = (url: string, who: TestUser, payload: Record<string, unknown> = {}) =>
    t.app.inject({
      method: 'POST',
      url,
      headers: { ...jsonHeaders, cookie: who.cookie },
      payload: { expectedAccountId: who.id, ...payload },
    });
  const patch = (url: string, who: TestUser, payload: Record<string, unknown>) =>
    t.app.inject({
      method: 'PATCH',
      url,
      headers: { ...jsonHeaders, cookie: who.cookie },
      payload: { expectedAccountId: who.id, ...payload },
    });
  const get = (url: string, who: TestUser = creator) =>
    t.app.inject({ method: 'GET', url, headers: { cookie: who.cookie } });
  const marketUrl = (id: string) => `/api/v1/admin/markets/${id}`;
  const data = <T>(res: Res) => res.json<{ data: T }>().data;
  const detail = (res: Res) => data<AdminMarket>(res);
  const errorOf = (res: Res) => res.json<ErrorBody>().error;

  async function marketRow(id: string) {
    const [row] = await t.db.select().from(schema.markets).where(eq(schema.markets.id, id));
    return row!;
  }
  async function requestsFor(marketId: string) {
    return t.db
      .select()
      .from(schema.approvalRequests)
      .where(eq(schema.approvalRequests.targetId, marketId))
      .orderBy(asc(schema.approvalRequests.requestedAt));
  }
  async function runsFor(marketId: string) {
    return t.db
      .select()
      .from(schema.marketValidationRuns)
      .where(eq(schema.marketValidationRuns.marketId, marketId))
      .orderBy(asc(schema.marketValidationRuns.ranAt));
  }
  async function approvalsRecorded(marketId: string) {
    const rows = await t.db
      .select()
      .from(schema.adminActions)
      .where(eq(schema.adminActions.targetId, marketId));
    return rows.filter((row) => row.type === 'market_approve');
  }
  const pendingId = async (marketId: string) =>
    (await requestsFor(marketId)).find((row) => row.status === 'pending')!.id;
  const approve = async (id: string, payload: Record<string, unknown> = {}) =>
    post(`${marketUrl(id)}/approve`, reviewer, {
      requestId: await pendingId(id),
      version: (await marketRow(id)).contentVersion,
      checklist: [...MARKET_REVIEW_CHECKLIST],
      reason: '검수 통과',
      ...payload,
    });

  /**
   * A complete draft's body closing at `closeMs`, which passes every check: 2 sentences of 배경,
   * the YES condition's comparison word in the title, and the 예외 칸's three cases.
   */
  const draftBody = (closeMs: number, overrides: Record<string, unknown> = {}) => {
    drafts += 1;
    return {
      title: `기준금리 3% 이하로 인하? ${String(drafts)}`,
      description:
        '한국은행 금융통화위원회는 해마다 여덟 번 기준금리를 정한다. 다음 결정은 사건 기한 전에 나온다.',
      backgroundLinks: ['https://www.bok.or.kr/portal/main/main.do'],
      yesExplanation: '기준금리가 3% 이하로 내려간다.',
      noExplanation: '기준금리가 3%보다 높게 남는다.',
      yesCondition: `사건 기한까지 한국은행이 기준금리를 3% 이하로 내리면 YES. (${String(drafts)})`,
      noCondition: '사건 기한까지 3% 이하로 내리지 않으면 NO.',
      eventDeadline: iso(closeMs + DAY_MS),
      primarySource: { name: '한국은행 보도자료', url: 'https://www.bok.or.kr' },
      judgementAsOf: '한국은행 보도자료 게시 시점 기준.',
      longDelayDays: 14,
      delayHandling:
        '회의가 취소되거나 연기되어 장기 지연 기한까지 결정이 발표되지 않으면 무효로 판정한다.',
      categoryId: category.id,
      scheduledOpenAt: iso(closeMs - 2 * DAY_MS),
      closeAt: iso(closeMs),
      scheduledJudgementAt: iso(closeMs + 2 * DAY_MS),
      judgementTimeZone: 'Asia/Seoul',
      tags: ['검수'],
      assignedAdminId: creator.id,
      ...overrides,
    };
  };

  /** A draft made through the route, with its liquidity. */
  async function draftWithLiquidity(overrides: Record<string, unknown> = {}): Promise<string> {
    const created = await post('/api/v1/admin/markets', creator, draftBody(week(), overrides));
    expect(created.statusCode, created.body).toBe(201);
    const id = detail(created).id;
    const liquidity = await post(`${marketUrl(id)}/liquidity-settings`, creator, {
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
    expect(liquidity.statusCode, liquidity.body).toBe(200);
    // The draft's detail runs the checks of its current version too.
    expect(detail(liquidity).review.validation?.version).toBe(2);
    return id;
  }

  async function submitted(overrides: Record<string, unknown> = {}): Promise<AdminMarket> {
    const id = await draftWithLiquidity(overrides);
    const res = await post(`${marketUrl(id)}/submit`, creator);
    expect(res.statusCode, res.body).toBe(200);
    return detail(res);
  }

  /** The runs past the draft's: the submission's and the approval's. */
  const reviewRunsFor = async (marketId: string) =>
    (await runsFor(marketId)).filter((run) => run.occasion !== 'draft');

  /** The market and its request as they were: nothing of a refused approval stays. */
  async function expectUntouched(id: string) {
    expect((await marketRow(id)).status).toBe('review');
    expect((await requestsFor(id)).map((row) => [row.status, row.decidedBy])).toEqual([
      ['pending', null],
    ]);
    // The draft's two versions (its creation and its liquidity) and the submission.
    expect((await runsFor(id)).map((run) => run.occasion)).toEqual([
      'draft',
      'draft',
      'submission',
    ]);
    expect(await approvalsRecorded(id)).toEqual([]);
  }

  const semanticUrl = (id: string) => `${marketUrl(id)}/semantic-review`;
  const mockDispatch = () =>
    vi.spyOn(t.app.get(MarketJobs), 'enqueueSemanticReview').mockResolvedValue(undefined);

  it('requires an explicit vetted admin request for the saved version and current pending review', async () => {
    const dispatch = mockDispatch();
    const market = await submitted();
    const url = semanticUrl(market.id);
    const body = { version: 2, requestId: await pendingId(market.id), vetted: true };
    expect((await post(url, await signUpTestUser(t), body)).statusCode).toBe(403);
    expect((await post(url, creator, { ...body, expectedAccountId: reviewer.id })).statusCode).toBe(
      403,
    );
    for (const override of [
      { vetted: undefined },
      { vetted: false },
      { title: '다른 제목' },
      { version: 1 },
      { requestId: null },
      { requestId: randomUUID() },
    ]) {
      expect((await post(url, creator, { ...body, ...override })).statusCode).toBe(400);
    }
    const stale = await post(url, creator, { ...body, version: 1 });
    expect(errorOf(stale)).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [{ path: ['version'], message: REVIEW_VERSION_NOT_LATEST }],
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(await t.db.select().from(schema.marketSemanticReviews)).toEqual([]);
    expect((await approve(market.id)).statusCode).toBe(200);
    expect((await post(url, creator, body)).statusCode).toBe(400);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('commits a draft request before dispatch, requeues the same ID and drops its findings on edit', async () => {
    const dispatch = mockDispatch();
    const created = await post('/api/v1/admin/markets', creator, draftBody(week()));
    const { id } = detail(created);
    const url = semanticUrl(id);
    const body = { version: 1, requestId: null, vetted: true };
    expect(dispatch).not.toHaveBeenCalled();
    const observed: string[] = [];
    dispatch.mockImplementationOnce(async () => {
      const requests = await t.db.select().from(schema.marketSemanticReviews);
      observed.push(...requests.map(({ runId }) => runId));
      throw new Error('queue unavailable');
    });
    const failed = await post(url, creator, body);
    expect(failed.statusCode).toBe(500);
    expect(failed.body).not.toContain('queue unavailable');
    const runId = observed[0]!;
    expect(observed).toHaveLength(1);
    const stale = await post(url, creator, { ...body, retryRunId: randomUUID() });
    expect(stale.statusCode).toBe(400);
    const retried = await post(url, creator, { ...body, retryRunId: runId });
    expect(retried.statusCode).toBe(204);
    expect(retried.body).toBe('');
    expect(dispatch.mock.calls).toEqual([[runId], [runId]]);
    const actions = await t.db
      .select()
      .from(schema.adminActions)
      .where(eq(schema.adminActions.type, 'market_semantic_review'));
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ adminId: creator.id, targetId: id, targetType: 'market' });
    expect(actions[0]?.payload).toEqual({ runId, ...body });
    const pending = detail(await get(marketUrl(id))).review;
    expect(pending.semanticReview).toEqual({
      runId,
      status: 'pending',
      requeueable: true,
      warnings: [],
    });
    expect(pending.validation?.checks.some(({ check }) => check.startsWith('claude'))).toBe(false);
    await completeSemanticReview(t.db, runId, ['claudeTitleMismatch']);
    expect(detail(await get(marketUrl(id))).review.semanticReview?.status).toBe('reviewed');
    expect((await post(url, creator, body)).statusCode).toBe(400);
    const edited = detail(
      await patch(marketUrl(id), creator, { title: '기준금리가 3% 이하로 낮아질까?' }),
    );
    expect(edited.review.semanticReview).toBeUndefined();
    expect(edited.review.validation?.checks.some(({ check }) => check.startsWith('claude'))).toBe(
      false,
    );
    expect((await post(url, creator, body)).statusCode).toBe(400);
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it('does not hold approval for a queued draft request that can no longer run', async () => {
    mockDispatch();
    const id = await draftWithLiquidity();
    expect(
      (await post(semanticUrl(id), creator, { version: 2, requestId: null, vetted: true }))
        .statusCode,
    ).toBe(204);
    const submitted = await post(`${marketUrl(id)}/submit`, creator);
    expect(detail(submitted).review.semanticReview?.status).toBe('unavailable');
    expect((await approve(id)).statusCode).toBe(200);
  });

  it('leaves unavailable reviews unscored and carries a successful retry from draft through submission', async () => {
    const dispatch = mockDispatch();
    const id = await draftWithLiquidity();
    const request = () =>
      post(semanticUrl(id), creator, { version: 2, requestId: null, vetted: true });
    expect((await request()).statusCode).toBe(204);
    const first = dispatch.mock.calls[0]![0];
    await t.db.insert(schema.claudeRuns).values({
      id: first,
      kind: 'validation',
      trigger: 'manual',
      promptVersion: 'semantic-v1',
      fake: true,
      status: 'disabled',
      reservedUsdE7: 0n,
      costUsdE7: 0n,
      startedAt: new Date(),
      finishedAt: new Date(),
    });
    const review = detail(await get(marketUrl(id))).review;
    expect(review.semanticReview).toEqual({ runId: first, status: 'unavailable', warnings: [] });
    const stale = await post(semanticUrl(id), creator, {
      version: 2,
      requestId: null,
      vetted: true,
      retryRunId: first,
    });
    expect(stale.statusCode).toBe(400);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(review.validation?.checks.some(({ check }) => check.startsWith('claude'))).toBe(false);
    expect((await request()).statusCode).toBe(204);
    const runId = dispatch.mock.calls[1]![0];
    expect(runId).not.toBe(first);
    await completeSemanticReview(t.db, runId, ['claudeAllegationAsFact']);
    expect((await post(`${marketUrl(id)}/submit`, creator)).statusCode).toBe(200);
    const finding = { check: 'claudeAllegationAsFact', details: [runId] };
    expect((await reviewRunsFor(id))[0]?.checks).toContainEqual({
      ...finding,
      passed: false,
      severity: 'warning',
    });
    const warningReason = '보도 출처와 표현을 다시 확인했습니다.';
    expect((await approve(id, { warningReason })).statusCode).toBe(400);
    const decision = await approve(id, { warningReason, acknowledgedFindings: [finding] });
    expect(decision.statusCode, decision.body).toBe(200);
    expect((await reviewRunsFor(id)).at(-1)?.resultUnconfirmedReason).toBeNull();
    expect(detail(decision).review.log[0]).not.toHaveProperty('resultUnconfirmed');
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it('rechecks late findings at approval and records a separate result confirmation in the run and history', async () => {
    const dispatch = mockDispatch();
    const { id } = await submitted();
    const requested = await post(semanticUrl(id), reviewer, {
      version: 2,
      requestId: await pendingId(id),
      vetted: true,
    });
    expect(requested.statusCode).toBe(204);
    expect(detail(await get(marketUrl(id))).review.validation?.result).toBe('passed');
    const pendingDecision = await approve(id, {});
    expect(pendingDecision.statusCode).toBe(400);
    expect(errorOf(pendingDecision).details?.[0]?.path).toEqual(['version']);
    await expectUntouched(id);
    const runId = dispatch.mock.calls[0]![0];
    const warnings = [...SEMANTIC_WARNINGS];
    await completeSemanticReview(t.db, runId, warnings);
    const warningReason = '작성 근거와 양쪽 조건을 다시 확인했습니다.';
    const acknowledgedFindings = warnings.map((check) => ({ check, details: [runId] }));
    const resultUnconfirmedReason = '공식 발표처에서 결과가 아직 나오지 않았음을 확인했습니다.';
    const confirmed = { resultUnconfirmed: true, resultUnconfirmedReason };
    const unseen = await approve(id, {
      warningReason,
      ...confirmed,
      acknowledgedFindings: acknowledgedFindings.map(({ check }) => ({
        check,
        details: [randomUUID()],
      })),
    });
    expect(unseen.statusCode).toBe(400);
    expect(errorOf(unseen).details).toEqual([
      { path: ['warningReason'], message: WARNING_REASON_REQUIRED },
      ...warnings.map((check) => ({ path: ['validation', check], message: runId })),
    ]);
    const review = detail(await get(marketUrl(id))).review;
    expect(review.semanticReview).toEqual({ runId, status: 'reviewed', warnings });
    const failed = acknowledgedFindings.map((finding) => ({
      ...finding,
      severity: 'warning',
      passed: false,
    }));
    expect(review.validation?.checks.filter((check) => !check.passed)).toEqual(failed);
    const body = { warningReason, acknowledgedFindings, ...confirmed };
    expect(
      (await approve(id, { ...body, resultUnconfirmedReason: 'invalid \ud800' })).statusCode,
    ).toBe(400);
    for (const field of ['warningReason', 'resultUnconfirmed', 'resultUnconfirmedReason']) {
      const refused = await approve(id, { ...body, [field]: undefined });
      expect(refused.statusCode).toBe(400);
      expect(errorOf(refused).details?.[0]?.path).toEqual([field]);
    }
    await expectUntouched(id);
    const approved = await approve(id, body);
    expect(approved.statusCode, approved.body).toBe(200);
    const run = (await reviewRunsFor(id)).at(-1)!;
    expect(run).toMatchObject({
      occasion: 'approval',
      result: 'warnings',
      warningReason,
      resultUnconfirmedReason,
    });
    expect(run.checks.filter((check) => !check.passed)).toEqual(failed);
    const recorded = { warnings, warningReason, ...confirmed };
    expect((await approvalsRecorded(id))[0]?.payload).toMatchObject({
      validationRunId: run.id,
      ...recorded,
    });
    expect(detail(approved).review.log[0]).toMatchObject({ type: 'approved', ...recorded });
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('passes a clean version: the run on the detail, one stored per draft version, submission and approval', async () => {
    const market = await submitted();
    expect(market.review.validation).toMatchObject({ version: 2, result: 'passed' });
    const res = await approve(market.id, { warningReason: '경고가 없으면 남지 않는다' });
    expect(res.statusCode, res.body).toBe(200);
    const runs = await runsFor(market.id);
    // Version 1 had no liquidity yet (a required item); version 2, its liquidity version, passed.
    expect(
      runs.map((run) => [run.occasion, run.contentVersion, run.result, run.warningReason]),
    ).toEqual([
      ['draft', 1, 'errors', null],
      ['draft', 2, 'passed', null],
      ['submission', 2, 'passed', null],
      ['approval', 2, 'passed', null],
    ]);
    expect(runs[0]!.checks.find((check) => !check.passed)).toEqual({
      check: 'requiredItems',
      severity: 'error',
      passed: false,
      details: ['liquidity'],
    });
    expect(runs.map((run) => run.ranBy)).toEqual([creator.id, creator.id, creator.id, reviewer.id]);
    // An approved market is not validated again.
    expect(detail(res).review.validation).toBeNull();
    expect(detail(res).review.log[0]).toMatchObject({ warnings: [], warningReason: null });
  });

  it('records unreachable rule and evidence URLs by path and retries them on approval (#437)', async () => {
    const rule = 'https://www.bok.or.kr';
    const link = 'https://www.bok.or.kr/portal/main/main.do';
    unavailable.add(rule);
    unavailable.add(link);
    const market = await submitted({
      fallbackSources: [{ name: '대체 출처', url: rule }],
      fallbackCondition: '1차 출처가 발표하지 않으면 전환한다.',
    });
    const warning = {
      check: 'sourceUnreachable',
      severity: 'warning',
      passed: false,
      details: ['primarySource', 'fallbackSources.0', 'backgroundLinks.0'],
    };
    expect(
      (await runsFor(market.id)).map((run) => run.checks.find((c) => c.check === warning.check)),
    ).toEqual([warning, warning, warning]);
    expect(fetched.filter((url) => url === rule)).toHaveLength(3);
    fetched.length = 0;
    const read = detail(await get(marketUrl(market.id)));
    expect(read.review.validation?.checks).toContainEqual(warning);
    expect(fetched).toEqual([]);
    const refused = await approve(market.id);
    expect(refused.statusCode).toBe(400);
    expect(errorOf(refused).details).toContainEqual({
      path: ['warningReason'],
      message: WARNING_REASON_REQUIRED,
    });
    expect(fetched).toEqual([rule, link]);
    await expectUntouched(market.id);
    unavailable.clear();
    expect((await approve(market.id)).statusCode).toBe(200);
    expect((await runsFor(market.id)).at(-1)?.result).toBe('passed');
  });

  it('reports approval-time failures even when submission passed, requiring a per-market reason', async () => {
    const market = await submitted();
    unavailable.add('https://www.bok.or.kr');
    const refused = await approve(market.id);
    expect(errorOf(refused).details).toEqual([
      { path: ['warningReason'], message: WARNING_REASON_REQUIRED },
      { path: ['validation', 'sourceUnreachable'], message: 'primarySource' },
    ]);
    await expectUntouched(market.id);
    const warningReason = '다른 경로에서 원문 확인';
    const decision = await approve(market.id, {
      warningReason,
      acknowledgedFindings: [{ check: 'sourceUnreachable', details: ['primarySource'] }],
    });
    expect(decision.statusCode).toBe(200);
    expect(detail(decision).review.log[0]).toMatchObject({
      warnings: ['sourceUnreachable'],
      warningReason,
    });
  });

  it('matches dated evidence by canonical URL and warns only for unmatched evidence', async () => {
    const missing = 'https://example.com/publication';
    const market = await submitted({
      backgroundLinks: ['https://www.bok.or.kr/portal/main/main.do?utm_source=review', missing],
    });
    expect(market.review.validation?.checks).toContainEqual({
      check: 'evidenceTimeMissing',
      severity: 'warning',
      passed: false,
      details: ['1'],
    });
    expect((await approve(market.id)).statusCode).toBe(400);
    await datedArticle(t.db, missing);
    expect((await approve(market.id)).statusCode).toBe(200);
  });

  it('rechecks duplicate candidates at decision time even when a matching draft came later', async () => {
    const market = await submitted();
    const created = await post(
      '/api/v1/admin/markets',
      creator,
      draftBody(week(), { title: market.title }),
    );
    expect(created.statusCode).toBe(201);
    const duplicate = detail(created);
    expect(detail(await get(marketUrl(market.id))).review.validation?.checks).toContainEqual({
      check: 'similarMarkets',
      severity: 'warning',
      passed: false,
      details: [duplicate.id],
    });
    expect((await approve(market.id)).statusCode).toBe(400);
    const warningReason = '대상 기간이 다릅니다.';
    const acknowledgedFindings = [{ check: 'similarMarkets', details: [duplicate.id] }];
    expect((await approve(market.id, { warningReason, acknowledgedFindings })).statusCode).toBe(
      200,
    );
  });

  it('requires fresh acknowledgement of new warnings and changed fields on the same version', async () => {
    const market = await submitted({ backgroundLinks: ['https://example.com/missing'] });
    const warningReason = '원문을 직접 확인했습니다.';
    const evidence = { check: 'evidenceTimeMissing', details: ['0'] };
    unavailable.add('https://www.bok.or.kr');
    const refused = await approve(market.id, { warningReason, acknowledgedFindings: [evidence] });
    expect(refused.statusCode).toBe(400);
    expect(errorOf(refused).details).toContainEqual({
      path: ['validation', 'sourceUnreachable'],
      message: 'primarySource',
    });
    const failed = { check: 'sourceUnreachable', details: ['primarySource'] };
    unavailable.add('https://example.com/missing');
    const acknowledge = () =>
      approve(market.id, { warningReason, acknowledgedFindings: [evidence, failed] });
    expect((await acknowledge()).statusCode).toBe(400);
    await expectUntouched(market.id);
    failed.details.push('backgroundLinks.0');
    expect((await acknowledge()).statusCode).toBe(200);
  });

  it('warns without replacing hard time errors when trading runs past an unannounced deadline', async () => {
    const market = await submitted({ eventDeadline: iso(week() - HOUR_MS) });
    expect(market.review.validation?.checks).toContainEqual({
      check: 'scheduleConflict',
      severity: 'warning',
      passed: false,
      details: ['closeAfterDeadline'],
    });
    expect((await approve(market.id)).statusCode).toBe(400);
    expect(
      (await approve(market.id, { warningReason: '관측일 이후 통계가 발표됩니다.' })).statusCode,
    ).toBe(200);
  });

  it('stores a run per draft version: an edit of a content item makes one, of the tags none', async () => {
    const created = await post('/api/v1/admin/markets', creator, draftBody(week()));
    expect(created.statusCode, created.body).toBe(201);
    const id = detail(created).id;
    // The tags are no 내용 버전 item (ADR-0220): no version, no run.
    unavailable.add('https://www.bok.or.kr');
    fetched.length = 0;
    const tagged = await patch(marketUrl(id), creator, {
      tags: ['검수', '자동'],
      title: ` ${detail(created).title} `,
    });
    expect(tagged.statusCode).toBe(200);
    expect(fetched).toEqual([]);
    expect(detail(tagged).review.validation?.checks).toEqual(
      detail(await get(marketUrl(id))).review.validation?.checks,
    );
    unavailable.clear();
    const edited = await patch(marketUrl(id), reviewer, { title: '기준금리가 3%를 넘을까?' });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(fetched.length).toBeGreaterThan(0);
    expect(detail(edited).review.validation).toMatchObject({ version: 2, result: 'errors' });
    const runs = await runsFor(id);
    expect(runs.map((run) => [run.occasion, run.contentVersion, run.result, run.ranBy])).toEqual([
      ['draft', 1, 'errors', creator.id],
      ['draft', 2, 'errors', reviewer.id],
    ]);
    // The run the answer showed, at the edit's instant (its record's).
    expect(runs[1]!.checks).toEqual(detail(edited).review.validation?.checks);
    expect(runs[1]!.ranAt.toISOString()).toBe(detail(edited).review.validation?.ranAt);
    const [edit] = (
      await t.db.select().from(schema.adminActions).where(eq(schema.adminActions.targetId, id))
    ).filter(
      (row) =>
        row.type === 'market_update' &&
        (row.payload as Record<string, unknown>).newContentVersion !== undefined,
    );
    expect(runs[1]!.ranAt).toEqual(edit!.createdAt);
    expect(runs[1]!.checks.filter((check) => !check.passed).map((check) => check.check)).toEqual([
      'requiredItems',
      'titleComparison',
    ]);
  });

  it("warns on a '넘을까' title with an '이상' YES condition: no approval without a reason (AC 2)", async () => {
    const market = await submitted({
      title: '기준금리가 3%를 넘을까?',
      yesCondition: '사건 기한까지 기준금리가 3% 이상이면 YES.',
    });
    expect(market.review.validation?.result).toBe('warnings');
    expect(market.review.validation?.checks.find((c) => c.check === 'titleComparison')).toEqual({
      check: 'titleComparison',
      severity: 'warning',
      passed: false,
      details: ['title:over', 'yesCondition:atLeast'],
    });
    // The submission stored the run it found.
    expect((await reviewRunsFor(market.id)).map((run) => run.result)).toEqual(['warnings']);

    const bare = await approve(market.id);
    expect(bare.statusCode).toBe(400);
    expect(errorOf(bare)).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [{ path: ['warningReason'], message: WARNING_REASON_REQUIRED }],
    });
    await expectUntouched(market.id);

    const res = await approve(market.id, { warningReason: ' 제목은 관행대로 넘을까로 둔다 ' });
    expect(res.statusCode, res.body).toBe(200);
    expect(detail(res).status).toBe('scheduled');
    const [, run] = await reviewRunsFor(market.id);
    expect(run).toMatchObject({
      occasion: 'approval',
      result: 'warnings',
      warningReason: '제목은 관행대로 넘을까로 둔다',
      ranBy: reviewer.id,
    });
    const [action] = await approvalsRecorded(market.id);
    expect(action!.payload).toMatchObject({
      validationRunId: run!.id,
      warnings: ['titleComparison'],
      warningReason: '제목은 관행대로 넘을까로 둔다',
    });
    expect(detail(res).review.log[0]).toMatchObject({
      type: 'approved',
      warnings: ['titleComparison'],
      warningReason: '제목은 관행대로 넘을까로 둔다',
    });
  });

  it('warns when the 예외 칸 has no postponement, and on a 배경 of one sentence (AC 3)', async () => {
    const market = await submitted({
      description: '한국은행이 기준금리를 정한다.',
      delayHandling: '회의가 취소되면 무효다. 결정이 발표되지 않으면 무효로 판정한다.',
    });
    const failed = market.review.validation?.checks.filter((check) => !check.passed);
    expect(failed).toEqual([
      { check: 'exceptionCases', severity: 'warning', passed: false, details: ['postpone'] },
      { check: 'backgroundSentences', severity: 'warning', passed: false, details: ['1'] },
    ]);
    const bare = await approve(market.id);
    expect(errorOf(bare).details).toEqual([
      { path: ['warningReason'], message: WARNING_REASON_REQUIRED },
    ]);
    await expectUntouched(market.id);
    // One reason covers every warning of the version.
    const res = await approve(market.id, { warningReason: '연기는 다음 회의로 본다' });
    expect(res.statusCode, res.body).toBe(200);
    expect(detail(res).review.log[0]).toMatchObject({
      warnings: ['exceptionCases', 'backgroundSentences'],
    });
  });

  it('refuses a version whose event deadline has passed, whatever reason is sent (AC 4)', async () => {
    // No order holds the deadline to the close (owner answer A1): it may pass before the close.
    const market = await submitted({ eventDeadline: iso(Date.now() - HOUR_MS) });
    expect(market.review.validation).toMatchObject({ result: 'errors' });
    expect(market.review.validation?.checks.find((c) => !c.passed)).toEqual({
      check: 'knownResultByDate',
      severity: 'error',
      passed: false,
      details: ['eventDeadline'],
    });
    // The submission is not refused for it: its stored run says so.
    expect((await reviewRunsFor(market.id)).map((run) => run.result)).toEqual(['errors']);
    for (const payload of [{}, { warningReason: '결과는 아직 발표되지 않았다' }]) {
      const res = await approve(market.id, payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(422);
      expect(errorOf(res)).toMatchObject({
        code: 'MARKET_VALIDATION_FAILED',
        details: [{ path: ['knownResultByDate'], message: 'eventDeadline' }],
      });
      await expectUntouched(market.id);
    }
  });

  it('refuses a version whose announcement has passed, whatever reason is sent: a passed close (AC 4)', async () => {
    // The lead close puts the close at least the gap before the announcement, so a passed
    // announcement is a passed close too: the approval refuses it on `closeAt` before the 자동
    // 검증 runs, and the detail's run names it — 승인 is off there.
    const announced = floorToMinute(Date.now()) - HOUR_MS;
    const { market } = await createMarketInReview(t.db, {
      backgroundLinks: ['https://www.bok.or.kr/portal/main/main.do'],
      createdBy: creator.id,
      categoryId: category.id,
      scheduledOpenAt: new Date(announced - DAY_MS),
      closeAt: new Date(announced - HOUR_MS),
      scheduledAnnouncementAt: new Date(announced),
      leadCloseGapMinutes: 60,
    });
    const shown = detail(await get(marketUrl(market.id), reviewer));
    expect(shown.review.validation?.result).toBe('errors');
    expect(shown.review.validation?.checks.filter((check) => !check.passed)).toEqual([
      {
        check: 'knownResultByDate',
        severity: 'error',
        passed: false,
        details: ['scheduledAnnouncementAt'],
      },
    ]);
    for (const payload of [{}, { warningReason: '발표가 아직 나오지 않았다' }]) {
      const res = await approve(market.id, payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      expect(errorOf(res)).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: [{ path: ['closeAt'], message: 'must be in the future' }],
      });
      expect((await marketRow(market.id)).status).toBe('review');
      expect((await requestsFor(market.id)).map((row) => row.status)).toEqual(['pending']);
      expect(await runsFor(market.id)).toEqual([]);
      expect(await approvalsRecorded(market.id)).toEqual([]);
    }
  });

  it('refuses a version whose event deadline comes at or before its scheduled open, though ahead (M15-D9)', async () => {
    // Approved now, it would open after its 사건 기한, so the dates show its result known by then.
    // The approval refuses it as the earlier gate; since #406 the open would hold it too
    // (ADR-0228 결정 1, `known_result_by_date`).
    const close = week();
    const market = await submitted({
      eventDeadline: iso(close - 3 * DAY_MS),
      scheduledOpenAt: iso(close - 2 * DAY_MS),
    });
    expect(market.review.validation?.checks.filter((check) => !check.passed)).toEqual([
      { check: 'knownResultByDate', severity: 'error', passed: false, details: ['eventDeadline'] },
      {
        check: 'scheduleConflict',
        severity: 'warning',
        passed: false,
        details: ['closeAfterDeadline'],
      },
    ]);
    const res = await approve(market.id, { warningReason: '기한 뒤에 열어도 된다' });
    expect(res.statusCode).toBe(422);
    expect(errorOf(res)).toMatchObject({
      code: 'MARKET_VALIDATION_FAILED',
      details: [{ path: ['knownResultByDate'], message: 'eventDeadline' }],
    });
    await expectUntouched(market.id);
  });

  it('refuses a reschedule to an open the event deadline comes at or before (M15-D9)', async () => {
    const close = week();
    const opens = close - 3 * DAY_MS;
    const deadline = close - 2 * DAY_MS;
    const market = await submitted({ eventDeadline: iso(deadline), scheduledOpenAt: iso(opens) });
    expect((await approve(market.id, { warningReason: '관측 뒤에 발표한다' })).statusCode).toBe(
      200,
    );
    const reschedule = (at: number) =>
      post(`${marketUrl(market.id)}/reschedule`, reviewer, {
        scheduledOpenAt: iso(at),
        reason: '개장 시각을 옮긴다',
      });
    for (const at of [deadline, deadline + DAY_MS]) {
      const res = await reschedule(at);
      expect(res.statusCode, iso(at)).toBe(400);
      expect(errorOf(res)).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: [{ path: ['scheduledOpenAt'], message: OPEN_AFTER_KNOWN_RESULT }],
      });
    }
    expect((await marketRow(market.id)).scheduledOpenAt).toEqual(new Date(opens));
    // A minute before the deadline is no result known by date.
    const moved = await reschedule(deadline - MINUTE_MS);
    expect(moved.statusCode, moved.body).toBe(200);
    expect(detail(moved).status).toBe('scheduled');
  });

  it('refuses a close that breaks the lead close as an error before the reason (AC 1)', async () => {
    // A close after the scheduled judgement is no row the database stores (its CHECK); a close
    // inside the lead gap of the announcement is: the order error the approval refuses.
    const closeAt = new Date(week());
    const { market } = await createMarketInReview(t.db, {
      backgroundLinks: ['https://www.bok.or.kr/portal/main/main.do'],
      createdBy: creator.id,
      categoryId: category.id,
      closeAt,
      scheduledAnnouncementAt: new Date(closeAt.getTime() + 10 * MINUTE_MS),
      leadCloseGapMinutes: 60,
    });
    const shown = detail(await get(marketUrl(market.id), reviewer));
    expect(shown.review.validation).toMatchObject({ result: 'errors' });
    expect(shown.review.validation?.checks.find((c) => !c.passed)).toMatchObject({
      check: 'leadClose',
      severity: 'error',
    });
    const res = await approve(market.id, { warningReason: '발표 직후에도 거래한다' });
    expect(res.statusCode).toBe(422);
    expect(errorOf(res)).toMatchObject({
      code: 'OPEN_ITEMS_MISSING',
      details: [{ path: ['leadClose'], message: 'leadClose' }],
    });
    expect((await marketRow(market.id)).status).toBe('review');
    expect(await runsFor(market.id)).toEqual([]);
  });

  it('checks a request pending from before #402, which stored no run, all the same', async () => {
    const { market } = await createMarketInReview(t.db, {
      backgroundLinks: ['https://www.bok.or.kr/portal/main/main.do'],
      createdBy: creator.id,
      categoryId: category.id,
      description: '배경이 한 문장이다.',
    });
    expect(await runsFor(market.id)).toEqual([]);
    const bare = await approve(market.id);
    expect(errorOf(bare).details).toEqual([
      { path: ['warningReason'], message: WARNING_REASON_REQUIRED },
    ]);
    const res = await approve(market.id, { warningReason: '배경은 질문으로 충분하다' });
    expect(res.statusCode, res.body).toBe(200);
    expect((await runsFor(market.id)).map((run) => [run.occasion, run.result])).toEqual([
      ['approval', 'warnings'],
    ]);
  });

  it('holds a market to the open items it is held to: M15-D40 (legacy)', async () => {
    const { market } = await createMarketInReview(t.db, {
      backgroundLinks: ['https://www.bok.or.kr/portal/main/main.do'],
      createdBy: creator.id,
      categoryId: category.id,
      legacyOpenItems: true,
      yesExplanation: '',
      noExplanation: '',
      judgementAsOf: '',
    });
    const shown = detail(await get(marketUrl(market.id), reviewer));
    expect(shown.review.validation?.result).toBe('passed');
    expect((await approve(market.id)).statusCode).toBe(200);
  });

  it('asks the three items of meaning and refuses the eight of before (AC 5)', async () => {
    const market = await submitted();
    const old = await approve(market.id, { checklist: [...MARKET_REVIEW_RECORDED_CHECKLIST] });
    expect(old.statusCode).toBe(400);
    expect(errorOf(old).code).toBe('VALIDATION_ERROR');
    expect(errorOf(old).details?.[0]?.path[0]).toBe('checklist');
    await expectUntouched(market.id);
    expect(MARKET_REVIEW_CHECKLIST).toEqual(['knownResult', 'ambiguity', 'independence']);
    expect((await approve(market.id)).statusCode).toBe(200);
  });
});
