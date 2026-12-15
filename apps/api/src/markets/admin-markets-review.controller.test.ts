/**
 * 개설 검수 (#78, ADR-0099; ADR-0093 decision 1 #173 items 1·12, decision 2 #172 items 4·5·6·12·13,
 * decision 3 '#78 수정 기록의 사유' and '#21 앞당긴 개장') through the admin routes against the docker
 * `test` profile: the submission behind the open-items check and a close still ahead, with its
 * `market_review` request and the lead-close gap it stores; the approval and the 반려 by any one
 * admin — the creator, an editor and the submitter too (ADR-0219) — the checklist complete, the
 * gate and the close checked again; the 되돌리기 from REVIEW (retracted by the submitter, rejected by
 * anyone else) and from SCHEDULED; the scheduled open moved with a reason; the 검수 대기 queue; what
 * an edit in REVIEW and SCHEDULED still refuses (the edit itself and the approval it releases are
 * #404's, admin-markets-release.controller.test.ts); `AdminMarket.review`; the admin on screen
 * (ADR-0092); an
 * approval and a 되돌리기 at once; and what is published. The open (#21, ADR-0100): an approval or a
 * reschedule that finds the scheduled open come opens the market at once, and the `market.open`
 * and `market.close` jobs the approval, the reschedule and the 되돌리기 register or cancel
 * (inspected with a BullMQ Queue on the test Redis, as the worker sees them); no route opens a
 * market otherwise. Skips when TEST_* are unset.
 */
import {
  draftForMarket,
  lockMarket,
  openScheduledMarket,
  readIssueQueue,
  ensureAutomationAccount,
  runMarketReconciliation,
  schema,
} from '@buddha/db';
import {
  closeAccount,
  completeOnboarding,
  createAdminDraftMarket,
  createCategory,
  createMarket,
  createMarketInReview,
  createPosition,
  createScheduledMarket,
  createSeedScheduledMarket,
  prepareMarketMakerOpening,
  setReleaseSetting,
  TEST_PRICE_PROTECTION_TICKS,
} from '@buddha/db/test';
import {
  ASSIGNED_ADMIN_CHANGE_WITH_REASON,
  ASSIGNED_ADMIN_NOT_ADMIN,
  ASSIGNED_ADMIN_UNCHANGED,
  BACKGROUND_LINK_DUPLICATE,
  PRICE_PROTECTION_TICKS_SETTING,
  JOB_NAMES,
  MARKET_REVIEW_APPROVAL_KIND,
  MARKET_REVIEW_CHECKLIST,
  MARKET_REVIEW_REQUEST_REASON,
  MARKET_VALIDATION_CHECKS,
  OPEN_RECHECK_VERSION,
  SEMANTIC_WARNINGS,
  REVIEW_CHECKLIST_INCOMPLETE,
  REVIEW_VERSION_NOT_LATEST,
  floorToMinute,
  marketChannel,
  marketCloseJobId,
  marketOpenJobId,
  validationSeverity,
  type AdminMarket,
  type AdminMarketReviewItem,
  type Market,
  type MarketStatus,
  type PriceSeries,
} from '@buddha/shared';
import { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AdminGuard } from '../auth/admin.guard.js';
import { MARKETS_QUEUE } from '../jobs/market-jobs.service.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { datedArticle } from '../test/evidence.js';
import { generatedDraftFixture } from '../test/generated-draft.js';
import { discoverRoutes } from '../test/routes.js';
import { hasTestInfra } from '../test/setup-env.js';
import { sleep, waitForLockWaiter, waitForMessages } from '../test/wait.js';

const jsonHeaders = { origin: 'http://localhost:3000', 'content-type': 'application/json' };
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** A well-formed request id that names no request. */
const NO_REQUEST = '0b6f6a3e-2c1d-4c8e-9f0a-1b2c3d4e5f60';
const DAY_MS = 24 * HOUR_MS;

type ErrorBody = {
  error: {
    code: string;
    message: string;
    details?: { path: (string | number)[]; message: string }[];
  };
};
type QueuePage = { data: AdminMarketReviewItem[]; meta: { nextCursor: string | null } };
type Res = { statusCode: number; json: <U>() => U };

/** An ISO instant, `ms` from the epoch. */
const iso = (ms: number) => new Date(ms).toISOString();
/** A whole minute a week ahead: the close the tests' drafts start from. */
const week = () => floorToMinute(Date.now()) + 7 * DAY_MS;

describe.skipIf(!hasTestInfra)('admin market review (integration)', () => {
  let t: TestApp;
  /** The worker's view of the `markets` queue: a plain Queue on its own client. */
  let inspector: Redis;
  let jobQueue: Queue;
  /** Creates the drafts and, unless a test says otherwise, submits them. */
  let creator: TestUser;
  let second: TestUser;
  let third: TestUser;
  let category: { id: number; slug: string };
  /** Keeps every draft's YES condition its own, so no two are each other's 중복 by accident. */
  let drafts = 0;

  beforeAll(async () => {
    t = await createTestApp();
    inspector = new Redis(process.env.TEST_REDIS_URL!, { maxRetriesPerRequest: null });
    jobQueue = new Queue(MARKETS_QUEUE, { connection: inspector });
  });
  afterAll(async () => {
    await jobQueue?.close();
    await inspector?.quit();
    await t?.close(); // undefined when beforeAll timed out waiting for the file lock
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
    await datedArticle(t.db);
    // Jobs are keyed by market and instant, so nothing of an earlier test can collide; the queue
    // is still emptied so what a test finds there is what it registered.
    await jobQueue.obliterate({ force: true });
    creator = await makeAdmin();
    second = await makeAdmin();
    third = await makeAdmin();
    category = await createCategory(t.db, { slug: 'economy', nameKo: '경제' });
    // The 가격 보호 폭 default the test environment enters (#119, ADR-0107 결과 3): a market copies
    // it at creation and its review submission needs one (OPEN_ITEMS_MISSING priceProtection).
    await setReleaseSetting(t.db, {
      adminId: creator.id,
      key: PRICE_PROTECTION_TICKS_SETTING.key,
      status: 'test',
      value: TEST_PRICE_PROTECTION_TICKS,
    });
  });

  // Every write names the admin on screen (ADR-0092): `who`'s own account unless the payload
  // names another.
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
  const submit = (id: string, who: TestUser = creator) => post(`${marketUrl(id)}/submit`, who);
  /** The request a decision names (`requestId`): the pending one, or an id no market has. */
  const pendingId = async (marketId: string) =>
    (await requestsFor(marketId)).find((row) => row.status === 'pending')?.id ?? NO_REQUEST;
  /** The market's 내용 버전 now (#399): what a screen reading it now would approve; 1 for none. */
  const versionOf = async (marketId: string) =>
    (
      await t.db
        .select({ version: schema.markets.contentVersion })
        .from(schema.markets)
        .where(eq(schema.markets.id, marketId))
    )[0]?.version ?? 1;
  const approve = async (id: string, who: TestUser, payload: Record<string, unknown> = {}) =>
    post(`${marketUrl(id)}/approve`, who, {
      requestId: await pendingId(id),
      version: await versionOf(id),
      checklist: [...MARKET_REVIEW_CHECKLIST],
      reason: '검수 통과',
      ...payload,
    });
  const reject = async (id: string, who: TestUser, payload: Record<string, unknown> = {}) =>
    post(`${marketUrl(id)}/reject`, who, {
      requestId: await pendingId(id),
      rejectReason: 'ambiguity',
      reason: 'YES 조건의 기준이 모호하다',
      ...payload,
    });
  const revert = (id: string, who: TestUser, payload: Record<string, unknown> = {}) =>
    post(`${marketUrl(id)}/revert`, who, { reason: '규칙을 고친다', ...payload });
  const reschedule = (id: string, who: TestUser, payload: Record<string, unknown>) =>
    post(`${marketUrl(id)}/reschedule`, who, { reason: '발표 일정이 당겨졌다', ...payload });
  const queue = (query = '', who: TestUser = creator) =>
    get(`/api/v1/admin/market-reviews${query}`, who);
  const publicDetail = (id: string) =>
    t.app.inject({ method: 'GET', url: `/api/v1/markets/${id}` });

  /**
   * A complete draft's body closing at `closeMs` (a whole minute): every rule item, the scheduled
   * open two days before the close (still ahead: the submission does not ask it), 사건 기한 a day
   * after the close and the judgement a day after that, the zone, no announcement ('없음'), a tag,
   * a 근거 링크 and the creator as its 담당 관리자 (#401).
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
      delayHandling: '사건이 취소되거나 연기되어 장기 지연 기한까지 발표가 없으면 무효로 판정한다.',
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

  const data = <T>(res: Res) => res.json<{ data: T }>().data;
  const detail = (res: Res) => data<AdminMarket>(res);
  const errorOf = (res: Res) => res.json<ErrorBody>().error;

  const saveLiquidity = (id: string, who: TestUser) =>
    post(`${marketUrl(id)}/liquidity-settings`, who, {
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
  /** Explicit test settings, saved by the creator before review (#72). */
  async function configureLiquidity(id: string, who: TestUser = creator): Promise<AdminMarket> {
    const res = await saveLiquidity(id, who);
    expect(res.statusCode).toBe(200);
    return detail(res);
  }

  /** A draft closing at `closeMs`, made through the route by `who` (the creator by default). */
  async function createDraft(
    overrides: Record<string, unknown> = {},
    who: TestUser = creator,
    closeMs = week(),
  ): Promise<AdminMarket> {
    const res = await post('/api/v1/admin/markets', who, draftBody(closeMs, overrides));
    expect(res.statusCode).toBe(201);
    return configureLiquidity(detail(res).id, who);
  }
  /** A draft made and submitted through the routes. */
  async function submitted(
    overrides: Record<string, unknown> = {},
    who: TestUser = creator,
    closeMs = week(),
  ): Promise<AdminMarket> {
    const draft = await createDraft(overrides, who, closeMs);
    const res = await submit(draft.id, who);
    expect(res.statusCode).toBe(200);
    return detail(res);
  }
  /** A market submitted by the creator and approved by the third admin, through the routes. */
  async function scheduled(overrides: Record<string, unknown> = {}): Promise<AdminMarket> {
    const review = await submitted(overrides);
    const res = await approve(review.id, third);
    expect(res.statusCode).toBe(200);
    return detail(res);
  }

  /**
   * The release setting `market.lead_close_gap` (a test value), written with its change record by
   * the DB factory (the API's two-admin path for it is the release-settings suites', #331).
   */
  async function setGap(value: number) {
    await setReleaseSetting(t.db, {
      adminId: creator.id,
      key: 'market.lead_close_gap',
      status: 'test',
      value,
      reason: '선행 마감 시험값',
    });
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
  /** The market's admin records, oldest first, without the create and the edits. */
  async function reviewActionsFor(marketId: string) {
    const rows = await t.db
      .select()
      .from(schema.adminActions)
      .where(eq(schema.adminActions.targetId, marketId))
      .orderBy(asc(schema.adminActions.createdAt));
    return rows.filter((row) => row.type !== 'market_create' && row.type !== 'market_update');
  }
  async function requestsFor(marketId: string) {
    return t.db
      .select()
      .from(schema.approvalRequests)
      .where(eq(schema.approvalRequests.targetId, marketId))
      .orderBy(asc(schema.approvalRequests.requestedAt));
  }
  /** The market's stored validation runs (#402), oldest first. */
  async function validationRunsFor(marketId: string) {
    return t.db
      .select()
      .from(schema.marketValidationRuns)
      .where(eq(schema.marketValidationRuns.marketId, marketId))
      .orderBy(asc(schema.marketValidationRuns.ranAt));
  }
  const nicknameOf = async (user: TestUser) => {
    const [profile] = await t.db
      .select({ nickname: schema.profiles.nickname })
      .from(schema.profiles)
      .where(eq(schema.profiles.userId, user.id));
    return profile!.nickname;
  };
  const actorOf = async (user: TestUser) => ({ id: user.id, nickname: await nicknameOf(user) });

  function expectRefused(res: Res, status: number, code: string, path: (string | number)[]) {
    expect({ status: res.statusCode, code: errorOf(res).code }).toEqual({ status, code });
    expect(errorOf(res).details?.[0]?.path).toEqual(path);
  }
  /** The `status` refusal every review write gives a status it does not take. */
  function expectWrongStatus(res: Res, status: MarketStatus) {
    expect(res.statusCode).toBe(400);
    expect(errorOf(res)).toEqual({
      code: 'VALIDATION_ERROR',
      message: `Market is ${status}`,
      details: [{ path: ['status'], message: `market is ${status}` }],
    });
  }
  function expectNotAllowed(res: Res, reason: 'decided' | 'retracted') {
    expect(res.statusCode).toBe(409);
    expect(errorOf(res).code).toBe('APPROVAL_NOT_ALLOWED');
    expect(errorOf(res).details).toEqual([{ path: ['request'], message: reason }]);
  }

  /** The ids of the jobs waiting in the `markets` queue, sorted. */
  async function jobIds() {
    const jobs = await jobQueue.getJobs(['delayed', 'waiting', 'active']);
    return jobs.map((job) => job.id).sort();
  }

  /** Subscribes to the market's channel for the length of `body`. */
  async function listening(marketId: string, body: (received: string[]) => Promise<void>) {
    const subscriber = new Redis(process.env.TEST_REDIS_URL!, { maxRetriesPerRequest: 1 });
    const received: string[] = [];
    subscriber.on('message', (_channel, message) => received.push(message));
    await subscriber.subscribe(marketChannel(marketId));
    try {
      await body(received);
    } finally {
      await subscriber.quit();
    }
  }

  // --- submission -----------------------------------------------------------------------------
  it('submits a complete draft: the request, the event, the record and the gap it checked; nothing is public', async () => {
    await setGap(30);
    const close = week();
    const draft = await createDraft(
      { scheduledAnnouncementAt: iso(close + HOUR_MS) },
      creator,
      close,
    );
    expect(draft.leadCloseGapMinutes).toBe(30);
    await listening(draft.id, async (received) => {
      const res = await submit(draft.id);
      expect(res.statusCode).toBe(200);
      const shown = detail(res);
      expect(shown).toMatchObject({
        status: 'review',
        leadCloseGapMinutes: 30,
        missingOpenItems: [],
      });

      const [request] = await requestsFor(draft.id);
      expect(request).toMatchObject({
        kind: MARKET_REVIEW_APPROVAL_KIND,
        targetType: 'market',
        targetId: draft.id,
        // The 내용 버전 submitted (#399): 1 at the creation, 2 with the liquidity version.
        payload: { title: draft.title, version: 2 },
        requestedBy: creator.id,
        requestReason: MARKET_REVIEW_REQUEST_REASON,
        status: 'pending',
        decidedBy: null,
        decidedAt: null,
      });
      const events = await eventsFor(draft.id);
      const event = events.at(-1)!;
      expect(event).toMatchObject({
        type: 'submitted',
        actorId: creator.id,
        fromStatus: 'draft',
        toStatus: 'review',
        payload: { approvalId: request!.id, leadCloseGapMinutes: 30, version: 2 },
      });
      // One instant: the request's, the event's, the record's and the row's.
      expect(event.createdAt).toEqual(request!.requestedAt);
      const row = await marketRow(draft.id);
      expect(row).toMatchObject({
        status: 'review',
        leadCloseGapMinutes: 30,
        statusEventId: event.id,
      });
      expect(row.updatedAt).toEqual(event.createdAt);
      const [action] = await reviewActionsFor(draft.id);
      expect(action).toMatchObject({
        adminId: creator.id,
        type: 'market_submit',
        targetType: 'market',
        payload: { approvalId: request!.id, after: { status: 'review', leadCloseGapMinutes: 30 } },
      });
      expect(action!.createdAt).toEqual(event.createdAt);

      expect(shown.review).toEqual({
        pending: {
          requestId: request!.id,
          requestedBy: await actorOf(creator),
          requestedAt: request!.requestedAt.toISOString(),
        },
        // Made by the creator's liquidity version (`draft.updatedAt` is its instant).
        contentVersion: {
          version: 2,
          changedItems: ['liquidity'],
          by: await actorOf(creator),
          at: draft.updatedAt,
        },
        createdBy: await actorOf(creator),
        editors: [await actorOf(creator)],
        sameCondition: [],
        log: [
          {
            type: 'submitted',
            actor: await actorOf(creator),
            at: event.createdAt.toISOString(),
            fromStatus: 'draft',
            toStatus: 'review',
            reason: null,
            rejectReason: null,
            checklist: null,
            scheduledOpenBefore: null,
            scheduledOpenAfter: null,
            version: 2,
            author: null,
            sinceVersion: null,
            changedItems: null,
            editors: null,
            warnings: null,
            warningReason: null,
            openTiming: null,
          },
        ],
        // #402: the 자동 검증 of the version, read at the answer — every check passed.
        validation: {
          version: 2,
          ranAt: expect.any(String) as unknown,
          result: 'passed',
          // No review was requested. Never label absent Claude findings as passed.
          checks: MARKET_VALIDATION_CHECKS.filter(
            (check) => !SEMANTIC_WARNINGS.some((code) => code === check),
          ).map((check) => ({
            check,
            severity: validationSeverity(check),
            passed: true,
            details: [],
          })),
        },
      });
      // The detail read on the pool says the same (its run read then).
      expect(detail(await get(marketUrl(draft.id))).review).toEqual({
        ...shown.review,
        validation: { ...shown.review.validation, ranAt: expect.any(String) as unknown },
      });
      // Each draft version stored its run (#402: version 1 without liquidity, an error; version 2
      // its liquidity version) and the submission its run of the version submitted, at its
      // instant.
      expect(await validationRunsFor(draft.id)).toEqual([
        expect.objectContaining({
          contentVersion: 1,
          occasion: 'draft',
          result: 'errors',
          ranBy: creator.id,
        }),
        expect.objectContaining({
          contentVersion: 2,
          occasion: 'draft',
          result: 'passed',
          ranBy: creator.id,
        }),
        expect.objectContaining({
          contentVersion: 2,
          occasion: 'submission',
          result: 'passed',
          warningReason: null,
          ranBy: creator.id,
          ranAt: event.createdAt,
        }),
      ]);

      // A market in REVIEW is not public, and nothing told a viewer about it.
      expect((await publicDetail(draft.id)).statusCode).toBe(404);
      await sleep(100);
      expect(received).toEqual([]);
    });

    // No second submission. An edit in REVIEW is the next 내용 버전 since #404 (ADR-0226), the
    // request pending as it is (admin-markets-release.controller.test.ts).
    expectWrongStatus(await submit(draft.id, second), 'review');
    expect(await requestsFor(draft.id)).toHaveLength(1);
  });

  it('refuses a submission the open-items check finds wanting, then a past close, and any status but a draft — writing nothing', async () => {
    // Untagged: OPEN_ITEMS_MISSING with open's details, before the close is looked at.
    const untagged = await createDraft({ tags: [] });
    const missing = await submit(untagged.id);
    expect(missing.statusCode).toBe(422);
    expect(errorOf(missing)).toEqual({
      code: 'OPEN_ITEMS_MISSING',
      message: 'The market misses what it needs to open: tags',
      details: [{ path: ['tags'], message: 'required' }],
    });
    const passed = await createMarket(t.db, {
      createdBy: creator.id,
      categoryId: category.id,
      tags: ['검수'],
      status: 'draft',
      closeAt: new Date(floorToMinute(Date.now()) - MINUTE_MS),
    });
    await configureLiquidity(passed.id);
    const late = await submit(passed.id);
    expect(late.statusCode).toBe(400);
    expect(errorOf(late)).toEqual({
      code: 'VALIDATION_ERROR',
      message: 'closeAt must be in the future',
      details: [{ path: ['closeAt'], message: 'must be in the future' }],
    });
    const open = await createMarket(t.db, {
      createdBy: creator.id,
      categoryId: category.id,
      tags: ['검수'],
    });
    expectWrongStatus(await submit(open.id), 'open');
    for (const id of [untagged.id, passed.id, open.id]) {
      expect(await requestsFor(id)).toEqual([]);
      expect((await eventsFor(id)).map((event) => event.type)).not.toContain('submitted');
      expect(await reviewActionsFor(id)).toEqual([]);
    }
    expect((await marketRow(untagged.id)).status).toBe('draft');
    expect((await marketRow(passed.id)).status).toBe('draft');
    expect((await submit(randomUUID())).statusCode).toBe(404);
  });

  // --- approval -------------------------------------------------------------------------------
  it('approves by an admin who neither created, edited nor submitted it, with the gap the submission stored; public as scheduled', async () => {
    await setGap(30);
    const close = week();
    const review = await submitted(
      { scheduledAnnouncementAt: iso(close + HOUR_MS) },
      creator,
      close,
    );
    // The setting moved on: the approval checks with the 30 minutes the submission stored, which
    // the close still keeps (an hour before the announcement), not with the 120 now in force.
    await setGap(120);
    await listening(review.id, async (received) => {
      const res = await approve(review.id, third, {
        checklist: [...MARKET_REVIEW_CHECKLIST].reverse(),
        reason: '  검수 통과  ',
      });
      expect(res.statusCode).toBe(200);
      const shown = detail(res);
      expect(shown).toMatchObject({
        status: 'scheduled',
        leadCloseGapMinutes: 30,
        missingOpenItems: [],
      });
      expect(shown.review.pending).toBeNull();

      const [request] = await requestsFor(review.id);
      expect(request).toMatchObject({
        status: 'approved',
        decidedBy: third.id,
        decisionReason: '검수 통과',
      });
      const event = (await eventsFor(review.id)).at(-1)!;
      const approval = {
        approvalId: request!.id,
        checklist: [...MARKET_REVIEW_CHECKLIST],
        reason: '검수 통과',
      };
      expect(event).toMatchObject({
        type: 'approved',
        actorId: third.id,
        fromStatus: 'review',
        toStatus: 'scheduled',
        payload: approval,
      });
      expect(event.createdAt).toEqual(request!.decidedAt);
      const [, action] = await reviewActionsFor(review.id);
      expect(action).toMatchObject({
        adminId: third.id,
        type: 'market_approve',
        payload: approval,
      });
      expect(action!.createdAt).toEqual(event.createdAt);
      expect(shown.review.log.map((entry) => [entry.type, entry.actor?.id])).toEqual([
        ['approved', third.id],
        ['submitted', creator.id],
      ]);
      expect(shown.review.log[0]).toMatchObject({
        checklist: [...MARKET_REVIEW_CHECKLIST],
        reason: '검수 통과',
        rejectReason: null,
        warnings: [],
        warningReason: null,
      });
      // #402: the approval's run of the version, stored after the submission's, and named by the
      // event and the record; past REVIEW the detail runs none.
      const runs = (await validationRunsFor(review.id)).filter((run) => run.occasion !== 'draft');
      expect(runs.map((run) => [run.occasion, run.result, run.ranBy])).toEqual([
        ['submission', 'passed', creator.id],
        ['approval', 'passed', third.id],
      ]);
      expect(runs[1]!.ranAt).toEqual(event.createdAt);
      expect(event.payload).toMatchObject({
        validationRunId: runs[1]!.id,
        warnings: [],
        warningReason: null,
      });
      expect(action!.payload).toMatchObject({ validationRunId: runs[1]!.id });
      expect(shown.review.validation).toBeNull();

      // SCHEDULED is public (#173 item 12): the status is published with the transition's key.
      await waitForMessages(received, 1, 'market:status of the approval');
      expect(JSON.parse(received[0]!)).toMatchObject({
        type: 'market:status',
        marketId: review.id,
        status: 'scheduled',
        statusEventId: String(event.id),
      });
      const pub = await publicDetail(review.id);
      expect(pub.statusCode).toBe(200);
      expect(data<Market>(pub).status).toBe('scheduled');
    });
    expect(data<AdminMarketReviewItem[]>(await queue())).toEqual([]);
    // Approved once: a second approval finds the market scheduled.
    expectWrongStatus(await approve(review.id, second), 'scheduled');
  });

  it('lets any one admin decide: the creator, an editor and the submitter too, kept as a record (ADR-0219)', async () => {
    const draft = await createDraft();
    // The second admin edits the creator's draft: an editor from here on, every cycle.
    expect((await patch(marketUrl(draft.id), second, { title: '고친 질문' })).statusCode).toBe(200);
    expect((await submit(draft.id)).statusCode).toBe(200);

    // The creator, who submitted it too, rejects it; the editor submits it again and rejects it.
    expect((await reject(draft.id, creator)).statusCode).toBe(200);
    expect((await submit(draft.id, second)).statusCode).toBe(200);
    const reviewing = detail(await get(marketUrl(draft.id)));
    // Who made, edited and submitted it is shown still: a record, not a refusal.
    expect(reviewing.review).toMatchObject({
      pending: { requestedBy: await actorOf(second) },
      createdBy: await actorOf(creator),
      editors: [await actorOf(creator), await actorOf(second)],
    });
    expect((await reject(draft.id, second)).statusCode).toBe(200);
    // Submitted again by the creator, the editor approves it.
    expect((await submit(draft.id)).statusCode).toBe(200);
    const res = await approve(draft.id, second);
    expect(res.statusCode).toBe(200);
    expect(detail(res).status).toBe('scheduled');
    const requests = await requestsFor(draft.id);
    expect(
      requests.map((request) => [request.status, request.requestedBy, request.decidedBy]),
    ).toEqual([
      ['rejected', creator.id, creator.id],
      ['rejected', second.id, second.id],
      ['approved', creator.id, second.id],
    ]);
    expect(detail(res).review.log.map((entry) => [entry.type, entry.actor?.id])).toEqual([
      ['approved', second.id],
      ['submitted', creator.id],
      ['rejected', second.id],
      ['submitted', second.id],
      ['rejected', creator.id],
      ['submitted', creator.id],
    ]);

    // One admin alone: makes, edits, submits and approves a market of its own.
    const alone = await makeAdmin();
    const own = await createDraft({}, alone);
    expect((await patch(marketUrl(own.id), alone, { title: '혼자 만든 질문' })).statusCode).toBe(
      200,
    );
    expect((await submit(own.id, alone)).statusCode).toBe(200);
    const approved = await approve(own.id, alone, { reason: '혼자 검수했다' });
    expect(approved.statusCode).toBe(200);
    expect(detail(approved)).toMatchObject({
      status: 'scheduled',
      review: { createdBy: await actorOf(alone), editors: [await actorOf(alone)] },
    });
    expect((await requestsFor(own.id)).at(-1)).toMatchObject({
      status: 'approved',
      requestedBy: alone.id,
      decidedBy: alone.id,
      decisionReason: '혼자 검수했다',
    });
  });

  it('decides only the request its admin reviewed: a market sent back and submitted again is a new one', async () => {
    // Codex review of #78: a dialog left open on one submission must not approve or reject the
    // next one, whose content its admin never saw.
    const review = await submitted();
    const [first] = await requestsFor(review.id);
    // Its submitter's 되돌리기 retracts the request; submitted again, the market holds a new one.
    expect((await revert(review.id, creator)).statusCode).toBe(200);
    expect((await submit(review.id)).statusCode).toBe(200);
    expectNotAllowed(await approve(review.id, third, { requestId: first!.id }), 'retracted');
    expectNotAllowed(await reject(review.id, third, { requestId: first!.id }), 'retracted');
    // Another admin's 되돌리기 rejects it: 'decided'.
    const second = (await requestsFor(review.id)).at(-1)!;
    expect((await revert(review.id, await makeAdmin())).statusCode).toBe(200);
    expect((await submit(review.id)).statusCode).toBe(200);
    expectNotAllowed(await approve(review.id, third, { requestId: second.id }), 'decided');
    // No request of this market's review, or none named at all.
    expectRefused(
      await approve(review.id, third, { requestId: NO_REQUEST }),
      400,
      'VALIDATION_ERROR',
      ['requestId'],
    );
    expectRefused(
      await reject(review.id, third, { requestId: undefined }),
      400,
      'VALIDATION_ERROR',
      ['requestId'],
    );
    expect((await marketRow(review.id)).status).toBe('review');
    expect((await requestsFor(review.id)).map((row) => row.status)).toEqual([
      'retracted',
      'rejected',
      'pending',
    ]);
    // The pending one decides, named in any casing (the body lower-cases it, as it is stored).
    const pending = await pendingId(review.id);
    expect((await approve(review.id, third, { requestId: pending.toUpperCase() })).statusCode).toBe(
      200,
    );
  });

  // --- 내용 버전 (#399, ADR-0220) --------------------------------------------------------------
  /** A version error: VALIDATION_ERROR on `version`, 'not the latest version'. */
  function expectNotLatest(res: Res, version: number) {
    expect(res.statusCode).toBe(400);
    expect(errorOf(res)).toEqual({
      code: 'VALIDATION_ERROR',
      message: `The market is at content version ${String(version)}`,
      details: [{ path: ['version'], message: REVIEW_VERSION_NOT_LATEST }],
    });
  }
  /** The `newContentVersion` of the market's creation and edit records, oldest first. */
  async function versionRecordsFor(marketId: string) {
    const rows = await t.db
      .select()
      .from(schema.adminActions)
      .where(eq(schema.adminActions.targetId, marketId))
      .orderBy(asc(schema.adminActions.createdAt));
    return rows
      .filter((row) => row.type === 'market_create' || row.type === 'market_update')
      .map((row) => [row.type, row.adminId, row.payload?.['newContentVersion'] ?? null]);
  }

  function expectGenerationChanged(res: Res) {
    expectRefused(res, 400, 'VALIDATION_ERROR', ['version']);
    expect(errorOf(res).details?.[0]?.message).toBe(REVIEW_VERSION_NOT_LATEST);
  }

  it('keeps evidence and pending tags admin-only until approval of the exact names and order (#441)', async () => {
    const { id, runId, issueId, pendingTags, evidence, draftChecks } = await generatedDraftFixture(
      t.db,
      creator.id,
      category.id,
      week(),
    );
    const read = async () => detail(await get(marketUrl(id)));
    const draft = await read();
    expect(draft.tags).toEqual(pendingTags);
    expect(draft.generatedDraft).toEqual({
      issueId,
      runId,
      lifecycleRevision: 0,
      state: 'draft',
      tagsPending: true,
      proposedTags: ['제안'],
      themeSuggestion: '경제 지표',
      evidence,
      draftChecks,
    });
    expect(draft.missingOpenItems).not.toContain('tags');
    expect(draft.missingOpenItems).toContain('assignedAdmin');
    expect((await publicDetail(id)).statusCode).toBe(404);
    const cleared = detail(await patch(marketUrl(id), second, { tags: [] }));
    expect(cleared.generatedDraft?.tagsPending).toBe(true);
    expect(cleared.missingOpenItems).toContain('tags');
    const edited = await patch(marketUrl(id), second, {
      tags: ['기존', 'AI'],
      assignedAdminId: second.id,
    });
    expect(detail(edited).tags).toEqual(['기존', 'AI']);
    expect(detail(edited).generatedDraft?.proposedTags).toEqual(['AI']);
    expect((await configureLiquidity(id)).tags).toEqual(['기존', 'AI']);
    const submittedDraft = detail(await submit(id));
    expect(submittedDraft.generatedDraft?.state).toBe('submitted');
    expect(submittedDraft.tags).toEqual(['기존', 'AI']);
    const version = submittedDraft.review.contentVersion.version;
    const tags = ['기존', 'AI', '과학'];
    const [updated, stale] = await inTurn(
      id,
      () => patch(marketUrl(id), second, { tags }),
      () => approve(id, third, { generatedTags: submittedDraft.tags, version }),
    );
    expect(updated.statusCode).toBe(200);
    expectGenerationChanged(stale);
    expect(await versionOf(id)).toBe(version);
    for (const generatedTags of [undefined, [...tags].reverse(), ['기존', 'ai', '과학']]) {
      expectGenerationChanged(await approve(id, third, { generatedTags }));
    }
    expect((await read()).tags).toEqual(tags);
    expect((await t.db.select().from(schema.tags)).map((row) => row.name)).toEqual(['기존']);
    expect(await t.db.select().from(schema.marketTags)).toEqual([]);
    expect((await requestsFor(id))[0]?.status).toBe('pending');
    // Another market adopts the tag before this reviewer confirms it.
    await t.db.insert(schema.tags).values({ name: 'ai' });
    expectGenerationChanged(await approve(id, third, { generatedTags: tags }));
    tags[1] = 'ai';
    const refreshed = await read();
    expect(refreshed.tags).toEqual(tags);
    expect(refreshed.generatedDraft?.proposedTags).toEqual(['과학']);
    const approved = await approve(id, third, { generatedTags: tags });
    expect(approved.statusCode, approved.body).toBe(200);
    expect(detail(approved).generatedDraft).toMatchObject({
      state: 'approved',
      tagsPending: false,
      proposedTags: [],
      evidence,
    });
    expect((await draftForMarket(t.db, id))?.pendingTags).toBeNull();
    expect((await reviewActionsFor(id)).at(-1)?.payload).toMatchObject({ generatedTags: tags });
    const published = data<Market>(await publicDetail(id));
    expect(published.tags).toEqual(tags);
    expect(published).not.toHaveProperty('generatedDraft');
    const returned = detail(await revert(id, third));
    expect(returned.tags).toEqual(tags);
    expect(returned.generatedDraft?.tagsPending).toBe(false);
    expect((await submit(id)).statusCode).toBe(200);
    expect((await approve(id, third)).statusCode).toBe(200);
  });

  it('serializes discard and explicit re-request, and freezes inactive generated drafts (#441)', async () => {
    const { id, runId, issueId } = await generatedDraftFixture(
      t.db,
      creator.id,
      category.id,
      week(),
    );
    const url = `${marketUrl(id)}/draft-generation`;
    const discard = {
      runId,
      lifecycleRevision: 0,
      version: 1,
      action: 'discard',
      reason: '자료 확인 필요',
    };
    const request = {
      ...discard,
      lifecycleRevision: 1,
      action: 'request',
      reason: '새 근거로 다시 검토',
    };
    expect((await post(url, await signUpTestUser(t), discard)).statusCode).toBe(403);
    expect(
      (await post(url, creator, { ...discard, expectedAccountId: second.id })).statusCode,
    ).toBe(403);
    expect((await post(url, creator, { ...discard, reason: ' ' })).statusCode).toBe(400);
    for (const invalid of [
      request,
      { ...discard, version: 2 },
      { ...discard, runId: randomUUID() },
    ]) {
      expectGenerationChanged(await post(url, creator, invalid));
    }
    expect(await reviewActionsFor(id)).toEqual([]);
    const [discarded, replay] = await inTurn(
      id,
      () => post(url, creator, discard),
      () => post(url, second, discard),
    );
    expect(discarded.statusCode).toBe(204);
    expectGenerationChanged(replay);
    const assertFrozen = async (state: string) => {
      expect(detail(await get(marketUrl(id))).generatedDraft?.state).toBe(state);
      expectGenerationChanged(await patch(marketUrl(id), creator, { tags: ['무효'] }));
      expectGenerationChanged(await saveLiquidity(id, creator));
      expectGenerationChanged(await submit(id));
      expectGenerationChanged(
        await post(`${marketUrl(id)}/semantic-review`, creator, {
          version: 1,
          requestId: null,
          vetted: true,
        }),
      );
    };
    await assertFrozen('discarded');
    expect((await post(url, second, request)).statusCode).toBe(204);
    expectGenerationChanged(await post(url, second, request));
    await assertFrozen('requested');
    expect(await reviewActionsFor(id)).toMatchObject([
      {
        adminId: creator.id,
        type: 'market_draft_discard',
        payload: { issueId, runId, version: 1, lifecycleRevision: 0, reason: discard.reason },
      },
      {
        adminId: second.id,
        type: 'market_draft_request',
        payload: { issueId, runId, version: 1, lifecycleRevision: 1, reason: request.reason },
      },
    ]);
    await t.db
      .update(schema.issueDraftRuns)
      .set({ lifecycle: 'replaced' })
      .where(eq(schema.issueDraftRuns.runId, runId));
    await assertFrozen('replaced');
    expectGenerationChanged(await post(url, second, request));
    expect(await requestsFor(id)).toEqual([]);
    expect(await t.db.select().from(schema.marketSemanticReviews)).toEqual([]);
    expect(await t.db.select().from(schema.claudeRuns)).toHaveLength(1);
  });

  it('requires fresh discard confirmation after submission and reversion of the same version (#441)', async () => {
    const { id, runId } = await generatedDraftFixture(t.db, creator.id, category.id, week());
    await configureLiquidity(id);
    const draft = detail(await patch(marketUrl(id), creator, { assignedAdminId: creator.id }));
    const url = `${marketUrl(id)}/draft-generation`;
    const discard = {
      runId,
      version: draft.review.contentVersion.version,
      lifecycleRevision: draft.generatedDraft!.lifecycleRevision,
      action: 'discard',
      reason: '근거 재확인 필요',
    };
    expect(discard.lifecycleRevision).toBe(0);
    const submitted = detail(await submit(id));
    expect(submitted.generatedDraft).toMatchObject({ state: 'submitted', lifecycleRevision: 1 });
    const restored = detail(await revert(id, second));
    expect(restored.review.contentVersion.version).toBe(discard.version);
    expect(restored.generatedDraft).toMatchObject({ runId, state: 'draft', lifecycleRevision: 1 });
    expectGenerationChanged(await post(url, creator, discard));
    const current = detail(await get(marketUrl(id)));
    expect(current.generatedDraft).toEqual(restored.generatedDraft);
    const fresh = { ...discard, lifecycleRevision: current.generatedDraft!.lifecycleRevision };
    expect((await post(url, creator, fresh)).statusCode).toBe(204);
    expect(detail(await get(marketUrl(id))).generatedDraft).toMatchObject({
      state: 'discarded',
      lifecycleRevision: 2,
    });
    expect(
      (await reviewActionsFor(id)).filter((row) => row.type === 'market_draft_discard'),
    ).toMatchObject([{ adminId: creator.id, payload: { lifecycleRevision: 1 } }]);
  });

  it.each(['submit', 'approve', 'open', 'announced'] as const)(
    'holds a generated question on a late change before %s (#442)',
    async (step) => {
      const { id, issueId, pendingTags } = await generatedDraftFixture(
        t.db,
        creator.id,
        category.id,
        week(),
      );
      await configureLiquidity(id);
      expect(
        (await patch(marketUrl(id), creator, { assignedAdminId: creator.id })).statusCode,
      ).toBe(200);
      const approval = () => approve(id, third, { generatedTags: pendingTags });
      if (step !== 'submit') expect((await submit(id)).statusCode).toBe(200);
      if (step === 'open' || step === 'announced') expect((await approval()).statusCode).toBe(200);
      const before = await marketRow(id);
      const duplicate =
        step === 'announced' ? null : await createMarket(t.db, { title: before.title });
      if (!duplicate)
        await t.db.insert(schema.issueStageDecisions).values({
          issueId,
          adminId: second.id,
          stage: 'announced',
          resultKnown: true,
          reason: '공식 발표를 확인함',
          reports: 1,
        });
      if (step === 'approve' || step === 'submit') {
        expectRefused(
          await (step === 'approve' ? approval() : submit(id)),
          400,
          'VALIDATION_ERROR',
          ['issueId'],
        );
        expect(
          await t.db.select().from(schema.marketTags).where(eq(schema.marketTags.marketId, id)),
        ).toHaveLength(0);
      } else {
        const result = await t.db.transaction(async (tx) => {
          await lockMarket(tx, id);
          const [row] = await tx
            .select()
            .from(schema.markets)
            .where(eq(schema.markets.id, id))
            .for('update');
          return openScheduledMarket(tx, {
            market: row!,
            now: before.scheduledOpenAt!,
            source: 'job',
            actorId: null,
          });
        });
        expect(result).toMatchObject({ opened: false, reason: 'issue_review_required' });
        const [held] = await t.db
          .select()
          .from(schema.marketMakerOpenAttempts)
          .where(eq(schema.marketMakerOpenAttempts.marketId, id));
        expect(held).toMatchObject({
          reason: 'issue_review_required',
          recheckVersion: OPEN_RECHECK_VERSION,
        });
      }
      expect((await marketRow(id)).status).toBe(before.status);
      expect((await readIssueQueue(t.db, issueId))[0]?.stageReview.sameQuestionMarketIds).toEqual(
        duplicate ? [duplicate.id] : [],
      );
    },
  );

  it('holds a manual opening when a generated question won the opening lock first (#442)', async () => {
    const { id, pendingTags } = await generatedDraftFixture(t.db, creator.id, category.id, week());
    await configureLiquidity(id);
    expect((await patch(marketUrl(id), creator, { assignedAdminId: creator.id })).statusCode).toBe(
      200,
    );
    expect((await submit(id)).statusCode).toBe(200);
    expect((await approve(id, third, { generatedTags: pendingTags })).statusCode).toBe(200);
    await prepareMarketMakerOpening(t.db, id);
    const opened = await reschedule(id, second, {
      scheduledOpenAt: iso(floorToMinute(Date.now()) - HOUR_MS),
    });
    expect(detail(opened).status).toBe('open');
    const { market } = await createScheduledMarket(t.db, { title: (await marketRow(id)).title });
    await prepareMarketMakerOpening(t.db, market.id);
    const attempt = await t.db.transaction(async (tx) => {
      await lockMarket(tx, market.id);
      const [row] = await tx
        .select()
        .from(schema.markets)
        .where(eq(schema.markets.id, market.id))
        .for('update');
      return openScheduledMarket(tx, {
        market: row!,
        now: market.scheduledOpenAt!,
        source: 'job',
        actorId: null,
      });
    });
    expect(attempt).toMatchObject({ opened: false, reason: 'issue_review_required' });
    expect((await marketRow(market.id)).status).toBe('scheduled');
  });

  it('requires the current outcome review at both submission and approval of a generated market (#442)', async () => {
    const { id, issueId, pendingTags } = await generatedDraftFixture(
      t.db,
      creator.id,
      category.id,
      week(),
    );
    await configureLiquidity(id);
    expect((await patch(marketUrl(id), creator, { assignedAdminId: creator.id })).statusCode).toBe(
      200,
    );
    const confirm = async (
      stage: 'announced' | 'reported' | 'considering',
      resultKnown = false,
    ) => {
      await t.db.insert(schema.issueStageDecisions).values({
        issueId,
        adminId: second.id,
        stage,
        resultKnown,
        reports: 1,
        reason: '공개된 근거를 확인했다',
      });
    };
    await confirm('announced');
    expectRefused(await submit(id), 400, 'VALIDATION_ERROR', ['issueId']);
    expect(await requestsFor(id)).toHaveLength(0);
    await confirm('considering');
    expectRefused(await submit(id), 400, 'VALIDATION_ERROR', ['yesCondition']);
    await confirm('reported');
    expect((await submit(id)).statusCode).toBe(200);
    await confirm('reported', true);
    expectRefused(
      await approve(id, third, { generatedTags: pendingTags }),
      400,
      'VALIDATION_ERROR',
      ['issueId'],
    );
    expect((await requestsFor(id))[0]?.status).toBe('pending');
    expect(await t.db.select().from(schema.marketTags)).toHaveLength(0);
    await confirm('reported');
    expect((await approve(id, third, { generatedTags: pendingTags })).statusCode).toBe(200);
  });

  it('allows a human to resubmit a rejected generated draft or request its replacement once (#441)', async () => {
    const { id, runId, pendingTags } = await generatedDraftFixture(
      t.db,
      creator.id,
      category.id,
      week(),
    );
    const version = (await configureLiquidity(id)).review.contentVersion.version;
    expectRefused(await submit(id), 422, 'OPEN_ITEMS_MISSING', ['assignedAdmin']);
    expect((await patch(marketUrl(id), creator, { assignedAdminId: creator.id })).statusCode).toBe(
      200,
    );
    const request = (lifecycleRevision: number) =>
      post(`${marketUrl(id)}/draft-generation`, creator, {
        runId,
        version,
        lifecycleRevision,
        action: 'request',
        reason: '근거를 다시 확인한다',
      });
    expect(detail(await submit(id)).generatedDraft?.lifecycleRevision).toBe(1);
    const rejected = detail(await reject(id, second));
    expect(rejected.tags).toEqual(pendingTags);
    expect(rejected.generatedDraft).toMatchObject({ state: 'rejected', lifecycleRevision: 2 });
    expect(detail(await submit(id)).generatedDraft?.lifecycleRevision).toBe(3);
    expect((await draftForMarket(t.db, id))?.lifecycle).toBe('active');
    expectGenerationChanged(await request(3));
    expect(detail(await reject(id, second)).generatedDraft?.lifecycleRevision).toBe(4);
    expectGenerationChanged(await request(2));
    expect((await request(4)).statusCode).toBe(204);
    expectGenerationChanged(await request(4));
    expectGenerationChanged(await submit(id));
  });

  it('names the automated author from draft to approval and keeps the human edits and decision (#433)', async () => {
    const { id } = await ensureAutomationAccount(t.db);
    const author = { id, nickname: '자동 생성' };
    const closeMs = week();
    const draft = await createAdminDraftMarket(t.db, {
      createdBy: id,
      backgroundLinks: ['https://www.bok.or.kr/portal/main/main.do'],
      categoryId: category.id,
      tags: ['검수'],
      assignedAdminId: creator.id,
      priceProtectionTicks: TEST_PRICE_PROTECTION_TICKS,
      scheduledOpenAt: new Date(closeMs - 2 * DAY_MS),
      closeAt: new Date(closeMs),
    });
    const shown = detail(await get(marketUrl(draft.id)));
    expect(shown.review.createdBy).toEqual(author);
    expect(shown.review.contentVersion).toEqual({
      version: 1,
      changedItems: [],
      by: author,
      at: draft.createdAt.toISOString(),
    });
    expect(shown.review.editors).toEqual([]);
    expect(await versionRecordsFor(draft.id)).toEqual([]);

    const member = await signUpTestUser(t);
    await completeOnboarding(t.db, { userId: member.id });
    const list = await get(`/api/v1/markets?ids=${draft.id}`, member);
    expect(list.statusCode).toBe(200);
    expect(data<Market[]>(list)).toEqual([]);
    expect((await get(`/api/v1/markets/${draft.id}`, member)).statusCode).toBe(404);
    expect((await publicDetail(draft.slug)).statusCode).toBe(404);

    const edited = await configureLiquidity(draft.id, second);
    expect(edited.review.contentVersion).toMatchObject({ version: 2, by: await actorOf(second) });
    expect((await submit(draft.id, creator)).statusCode).toBe(200);
    // Returning to draft also ends this exact pending request.
    const pending = await pendingId(draft.id);
    await expect(
      t.db.transaction(async (tx) => {
        const [event] = await tx
          .insert(schema.marketEvents)
          .values({
            marketId: draft.id,
            type: 'reverted',
            actorId: creator.id,
            fromStatus: 'review',
            toStatus: 'draft',
            payload: { approvalId: pending },
          })
          .returning({ id: schema.marketEvents.id });
        await tx
          .update(schema.markets)
          .set({ status: 'draft', statusEventId: event!.id })
          .where(eq(schema.markets.id, draft.id));
      }),
    ).rejects.toMatchObject({ cause: { code: '23514', constraint: 'markets_automation' } });
    for (const end of [
      () => revert(draft.id, creator),
      () => revert(draft.id, third),
      () => reject(draft.id, third),
    ]) {
      const ended = await end();
      expect(ended.statusCode, ended.body).toBe(200);
      expect((await submit(draft.id, creator)).statusCode).toBe(200);
    }
    expect((await queue()).json<QueuePage>().data).toMatchObject([
      {
        marketId: draft.id,
        createdBy: author,
        requestedBy: await actorOf(creator),
      },
    ]);
    const decision = await approve(draft.id, third);
    expect(decision.statusCode).toBe(200);
    const review = detail(decision).review;
    expect(review.createdBy).toEqual(author);
    expect(review.editors).toEqual([await actorOf(second)]);
    expect(review.log[0]).toMatchObject({
      type: 'approved',
      author,
      actor: await actorOf(third),
      editors: [await actorOf(second)],
    });

    // A new event cannot revive a used approval. A real edit opens a fresh review.
    await expect(
      t.db
        .update(schema.markets)
        .set({ title: '바뀐 제목' })
        .where(eq(schema.markets.id, draft.id)),
    ).rejects.toMatchObject({
      cause: { code: '23514', constraint: 'markets_automation_approval' },
    });
    await expect(
      t.db.delete(schema.marketSources).where(eq(schema.marketSources.marketId, draft.id)),
    ).rejects.toMatchObject({ cause: { code: '23514', constraint: 'market_sources_automation' } });
    const previous = (await requestsFor(draft.id)).find((r) => r.status === 'approved')!.id;
    await expect(
      t.db.transaction(async (tx) => {
        const [event] = await tx
          .insert(schema.marketEvents)
          .values({
            marketId: draft.id,
            type: 'approval_released',
            actorId: third.id,
            fromStatus: 'scheduled',
            toStatus: 'review',
            payload: { approvalId: previous, releasedApprovalId: previous },
          })
          .returning({ id: schema.marketEvents.id });
        await tx
          .update(schema.markets)
          .set({ status: 'review', statusEventId: event!.id })
          .where(eq(schema.markets.id, draft.id));
      }),
    ).rejects.toMatchObject({ cause: { code: '23514', constraint: 'markets_automation' } });
    const changed = await patch(marketUrl(draft.id), second, {
      noCondition: '사건 기한까지 위 조건을 충족하지 않으면 NO.',
      releaseApproval: true,
      reason: 'NO 조건 명확화',
    });
    expect(changed.statusCode, changed.body).toBe(200);
    expect(detail(changed).status).toBe('review');
    expect((await approve(draft.id, third)).statusCode).toBe(200);

    // Publication still permits the reconciliation worker to freeze trading.
    await prepareMarketMakerOpening(t.db, draft.id);
    const opened = await reschedule(draft.id, second, {
      scheduledOpenAt: iso(floorToMinute(Date.now()) - HOUR_MS),
    });
    expect(detail(opened).status).toBe('open');
    await createPosition(t.db, { marketId: draft.id, userId: member.id, outcome: 'YES', qty: 1 });
    const audit = await t.db.transaction((tx) =>
      runMarketReconciliation(tx, draft.id, { source: 'scheduled' }),
    );
    expect(audit.hold).not.toBeNull();
    expect(audit.systemPause).toMatchObject({ marketId: draft.id });
    expect((await eventsFor(draft.id)).at(-1)).toMatchObject({
      type: 'paused',
      actorId: null,
      payload: { reason: 'ledger_failure' },
    });
  });

  it('keeps a closed human author unnamed even with an automation account (#433)', async () => {
    await ensureAutomationAccount(t.db);
    const review = await submitted({}, second);
    await t.db
      .update(schema.profiles)
      .set({ role: 'user' })
      .where(eq(schema.profiles.userId, second.id));
    await closeAccount(t.db, second.id);
    const closed = { id: second.id, nickname: null };
    expect(detail(await get(marketUrl(review.id))).review.createdBy).toEqual(closed);
    expect((await queue()).json<QueuePage>().data[0]?.createdBy).toEqual(closed);
    const decision = await approve(review.id, third);
    expect(decision.statusCode).toBe(200);
    expect(detail(decision).review.log[0]?.author).toEqual(closed);
  });

  it('approves only the 내용 버전 its screen read: after another admin’s edit an old screen is refused as not the latest, and the approval records the changes (#399 인수 1·2)', async () => {
    const draft = await createDraft();
    const review = detail(await submit(draft.id));
    // 1 at the creation, 2 with the creator's liquidity version: what the screen shows.
    expect(review.review.contentVersion).toEqual({
      version: 2,
      changedItems: ['liquidity'],
      by: await actorOf(creator),
      at: draft.updatedAt,
    });
    const seen = {
      requestId: review.review.pending!.requestId,
      version: review.review.contentVersion.version,
    };
    // Another admin sends it back and changes the NO condition: version 3.
    expect((await revert(review.id, second)).statusCode).toBe(200);
    const edited = await patch(marketUrl(review.id), second, { noCondition: '내리지 않으면 NO.' });
    expect(edited.statusCode).toBe(200);
    expect(detail(edited).review.contentVersion).toMatchObject({
      version: 3,
      changedItems: ['noCondition'],
      by: await actorOf(second),
    });
    // The old screen is told the content changed — on the draft, and once submitted again.
    expectNotLatest(await approve(review.id, third, seen), 3);
    expect((await submit(review.id, second)).statusCode).toBe(200);
    expectNotLatest(await approve(review.id, third, seen), 3);
    // The new request with the old version: still the version first.
    expectNotLatest(await approve(review.id, third, { version: seen.version }), 3);
    expect((await marketRow(review.id)).status).toBe('review');
    expect((await requestsFor(review.id)).map((row) => row.status)).toEqual([
      'rejected',
      'pending',
    ]);
    expect((await eventsFor(review.id)).map((event) => event.type)).not.toContain('approved');
    expect((await reviewActionsFor(review.id)).map((row) => row.type)).not.toContain(
      'market_approve',
    );

    // Read again, version 3 is approved: the record names it, its author (the creator, who wrote
    // version 1), its changes and their admins.
    const res = await approve(review.id, third, { version: 3 });
    expect(res.statusCode).toBe(200);
    const [, request] = await requestsFor(review.id);
    const record = {
      approvalId: request!.id,
      version: 3,
      authorId: creator.id,
      sinceVersion: null,
      changedItems: ['noCondition', 'liquidity'],
      editorIds: [creator.id, second.id],
    };
    expect((await eventsFor(review.id)).at(-1)).toMatchObject({
      type: 'approved',
      actorId: third.id,
      payload: record,
    });
    expect((await reviewActionsFor(review.id)).at(-1)).toMatchObject({
      adminId: third.id,
      type: 'market_approve',
      payload: record,
    });
    const shown = detail(res).review;
    expect(shown.createdBy).toEqual(await actorOf(creator));
    expect(shown.log[0]).toMatchObject({
      type: 'approved',
      actor: await actorOf(third),
      version: 3,
      author: await actorOf(creator),
      sinceVersion: null,
      changedItems: ['noCondition', 'liquidity'],
      editors: [await actorOf(creator), await actorOf(second)],
    });
    expect(shown.log.map((entry) => [entry.type, entry.version])).toEqual([
      ['approved', 3],
      ['submitted', 3],
      ['reverted', null],
      ['submitted', 2],
    ]);

    // Sent back from SCHEDULED, its YES condition changed by the third admin (version 4) and
    // approved again: the record counts from the version approved before, 3 — version 4's item
    // and admin alone.
    expect((await revert(review.id, creator)).statusCode).toBe(200);
    expect(
      (await patch(marketUrl(review.id), third, { yesCondition: `${review.yesCondition} 고침` }))
        .statusCode,
    ).toBe(200);
    expect((await submit(review.id, second)).statusCode).toBe(200);
    expectNotLatest(await approve(review.id, second, { version: 3 }), 4);
    const again = await approve(review.id, second, { version: 4 });
    expect(again.statusCode).toBe(200);
    const [, , latest] = await requestsFor(review.id);
    const reapproval = {
      approvalId: latest!.id,
      version: 4,
      authorId: creator.id,
      sinceVersion: 3,
      changedItems: ['yesCondition'],
      editorIds: [third.id],
    };
    expect((await eventsFor(review.id)).at(-1)).toMatchObject({
      type: 'approved',
      actorId: second.id,
      payload: reapproval,
    });
    expect((await reviewActionsFor(review.id)).at(-1)).toMatchObject({
      adminId: second.id,
      type: 'market_approve',
      payload: reapproval,
    });
    expect(detail(again).review.log[0]).toMatchObject({
      type: 'approved',
      actor: await actorOf(second),
      version: 4,
      author: await actorOf(creator),
      sinceVersion: 3,
      changedItems: ['yesCondition'],
      editors: [await actorOf(third)],
    });
    // The earlier approval's record stays as it was written.
    expect(
      detail(again).review.log.find((entry) => entry.version === 3 && entry.type === 'approved'),
    ).toMatchObject({
      sinceVersion: null,
      editors: [await actorOf(creator), await actorOf(second)],
    });
  });

  it('makes a version of a 질문 item, a source, a time and the liquidity — not of the scheduled open, the category, the tags, the slug or an unchanged value (#399)', async () => {
    const draft = await createDraft();
    const close = Date.parse(draft.closeAt);
    const other = await createCategory(t.db, { slug: 'society', nameKo: '사회' });
    for (const body of [
      { scheduledOpenAt: iso(close - 3 * DAY_MS) },
      { tags: ['검수', '버전'] },
      { slug: `content-version-${String(drafts)}` },
      { categoryId: other.id },
      { title: ` ${draft.title} `, noCondition: draft.noCondition },
    ]) {
      const res = await patch(marketUrl(draft.id), second, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(200);
      expect(detail(res).review.contentVersion.version).toBe(2);
    }
    for (const [body, changed] of [
      [{ closeAt: iso(close - HOUR_MS) }, ['closeAt']],
      [{ primarySource: { name: '통계청', url: 'https://kostat.go.kr' } }, ['primarySource']],
      [
        { title: '바꾼 질문', noCondition: '바뀐 NO', scheduledOpenAt: iso(close - 4 * DAY_MS) },
        ['title', 'noCondition'],
      ],
      // #400's items are 질문 items too (ADR-0221, M15-D10).
      [
        { judgementAsOf: '바뀐 판정 기준 시점', yesExplanation: '바뀐 YES 쉬운 설명' },
        ['yesExplanation', 'judgementAsOf'],
      ],
    ] as const) {
      const res = await patch(marketUrl(draft.id), second, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(200);
      expect(detail(res).review.contentVersion).toMatchObject({ changedItems: changed });
    }
    const liquidity = await post(`${marketUrl(draft.id)}/liquidity-settings`, creator, {
      baseVersion: 1,
      reason: '예산을 늘린다',
      settings: {
        budgetCoin: '20000',
        maxLossCoin: '5000',
        b: 100,
        levels: 3,
        quantity: 10,
        safetyTicks: 1,
      },
    });
    expect(liquidity.statusCode).toBe(200);
    expect(detail(liquidity).review.contentVersion).toMatchObject({
      version: 7,
      changedItems: ['liquidity'],
      by: await actorOf(creator),
    });
    expect((await marketRow(draft.id)).contentVersion).toBe(7);
    // The records: a version where one was made, and only there.
    const created = (v: number, items: string[]) => ({ version: v, changedItems: items });
    expect(await versionRecordsFor(draft.id)).toEqual([
      ['market_create', creator.id, created(1, [])],
      ['market_update', creator.id, created(2, ['liquidity'])],
      ['market_update', second.id, null],
      ['market_update', second.id, null],
      ['market_update', second.id, null],
      ['market_update', second.id, null],
      ['market_update', second.id, null],
      ['market_update', second.id, created(3, ['closeAt'])],
      ['market_update', second.id, created(4, ['primarySource'])],
      ['market_update', second.id, created(5, ['title', 'noCondition'])],
      ['market_update', second.id, created(6, ['yesExplanation', 'judgementAsOf'])],
      ['market_update', creator.id, created(7, ['liquidity'])],
    ]);
  });

  it('reads a market approved before #399 as an approval of version 1, and the next approval counts from it (#399 인수 4)', async () => {
    const { market } = await createScheduledMarket(t.db, {
      backgroundLinks: ['https://www.bok.or.kr/portal/main/main.do'],
      createdBy: creator.id,
      categoryId: category.id,
      approvedBy: third.id,
      withoutLiquidity: true,
      scheduledOpenAt: new Date(floorToMinute(Date.now()) + DAY_MS),
    });
    const before = detail(await get(marketUrl(market.id))).review;
    // Its content as migration 0089 found it: version 1, which no record names.
    expect(before.contentVersion).toEqual({ version: 1, changedItems: [], by: null, at: null });
    expect(
      before.log.map((entry) => [
        entry.type,
        entry.version,
        entry.sinceVersion,
        entry.changedItems,
        entry.editors,
      ]),
    ).toEqual([
      ['approved', 1, null, null, null],
      ['submitted', 1, null, null, null],
    ]);
    // Nor its author: the approval recorded none.
    expect(before.log[0]!.author).toBeNull();
    // Sent back, given its liquidity and edited by another admin, then approved again.
    expect((await revert(market.id, second)).statusCode).toBe(200);
    await configureLiquidity(market.id, second);
    expect(
      (await patch(marketUrl(market.id), second, { noCondition: '고친 NO 조건' })).statusCode,
    ).toBe(200);
    expect((await submit(market.id, second)).statusCode).toBe(200);
    const res = await approve(market.id, creator, { version: 3 });
    expect(res.statusCode).toBe(200);
    expect(detail(res).status).toBe('scheduled');
    expect(detail(res).review.log[0]).toMatchObject({
      type: 'approved',
      actor: await actorOf(creator),
      version: 3,
      author: await actorOf(creator),
      sinceVersion: 1,
      changedItems: ['noCondition', 'liquidity'],
      editors: [await actorOf(second)],
    });
  });

  it('records the changes as unrecorded, never as none, when an edit from before #399 falls since the last approval or the creation (#399, ADR-0220 I-7)', async () => {
    /** An edit record as written before #399: no version made, no version in its snapshot. */
    const legacyEdit = (marketId: string, admin: TestUser, at: Date) =>
      t.db.insert(schema.adminActions).values({
        adminId: admin.id,
        type: 'market_update',
        targetType: 'market',
        targetId: marketId,
        payload: {
          before: { noCondition: '예전 NO 조건' },
          after: { noCondition: '고친 NO 조건' },
          reason: '#399 전의 수정',
        },
        createdAt: at,
      });
    // Never approved, edited by another admin before #399: its version approved, its changes
    // unrecorded (the factory's liquidity made version 2 and wrote no record of it).
    const { market: draft } = await createMarketInReview(t.db, {
      backgroundLinks: ['https://www.bok.or.kr/portal/main/main.do'],
      createdBy: creator.id,
      categoryId: category.id,
    });
    await legacyEdit(draft.id, second, new Date(Date.now() - HOUR_MS));
    const version = await versionOf(draft.id);
    const first = await approve(draft.id, third);
    expect(first.statusCode).toBe(200);
    const unrecorded = { authorId: creator.id, changedItems: null, editorIds: null };
    expect((await eventsFor(draft.id)).at(-1)!.payload).toMatchObject({
      ...unrecorded,
      version,
      sinceVersion: null,
    });
    expect(detail(first).review.log[0]).toMatchObject({
      type: 'approved',
      version,
      author: await actorOf(creator),
      sinceVersion: null,
      changedItems: null,
      editors: null,
    });

    // Approved before #399, then sent back and edited before #399 too: the same, from version 1.
    const { market: approved } = await createScheduledMarket(t.db, {
      backgroundLinks: ['https://www.bok.or.kr/portal/main/main.do'],
      createdBy: creator.id,
      categoryId: category.id,
      approvedBy: third.id,
      withoutLiquidity: true,
      scheduledOpenAt: new Date(floorToMinute(Date.now()) + DAY_MS),
    });
    expect((await revert(approved.id, second)).statusCode).toBe(200);
    await legacyEdit(approved.id, second, new Date());
    await configureLiquidity(approved.id, second);
    expect((await submit(approved.id, second)).statusCode).toBe(200);
    const again = await approve(approved.id, creator, { version: 2 });
    expect(again.statusCode).toBe(200);
    expect((await eventsFor(approved.id)).at(-1)!.payload).toMatchObject({
      ...unrecorded,
      version: 2,
      sinceVersion: 1,
    });
    // An edit from before the previous approval is that approval's, not this one's: recorded.
    const earlier = await createScheduledMarket(t.db, {
      backgroundLinks: ['https://www.bok.or.kr/portal/main/main.do'],
      createdBy: creator.id,
      categoryId: category.id,
      approvedBy: third.id,
      withoutLiquidity: true,
      scheduledOpenAt: new Date(floorToMinute(Date.now()) + DAY_MS),
    });
    await legacyEdit(earlier.market.id, second, new Date(Date.now() - DAY_MS));
    expect((await revert(earlier.market.id, second)).statusCode).toBe(200);
    await configureLiquidity(earlier.market.id, second);
    expect((await submit(earlier.market.id, second)).statusCode).toBe(200);
    const recorded = await approve(earlier.market.id, creator, { version: 2 });
    expect(recorded.statusCode).toBe(200);
    expect((await eventsFor(earlier.market.id)).at(-1)!.payload).toMatchObject({
      version: 2,
      sinceVersion: 1,
      changedItems: ['liquidity'],
      editorIds: [second.id],
    });
  });

  it('refuses an incomplete checklist and a blank reason before anything is read', async () => {
    const { market, request } = await createMarketInReview(t.db, {
      createdBy: creator.id,
      categoryId: category.id,
    });
    const draft = await createMarket(t.db, {
      createdBy: creator.id,
      categoryId: category.id,
      status: 'draft',
    });
    const missingOne = MARKET_REVIEW_CHECKLIST.slice(1);
    for (const [payload, path, message] of [
      [{ checklist: missingOne }, ['checklist'], REVIEW_CHECKLIST_INCOMPLETE],
      [{ checklist: [] }, ['checklist'], REVIEW_CHECKLIST_INCOMPLETE],
      [
        { checklist: [...MARKET_REVIEW_CHECKLIST, 'knownResult'] },
        ['checklist'],
        REVIEW_CHECKLIST_INCOMPLETE,
      ],
      [{ checklist: [...missingOne, 'botBudget'] }, ['checklist', missingOne.length], undefined],
      [{ reason: '   ' }, ['reason'], undefined],
      [{ reason: 'x'.repeat(501) }, ['reason'], undefined],
    ] as const) {
      // On a draft too: the body is refused before the market is read.
      for (const id of [market.id, draft.id]) {
        const res = await approve(id, third, payload);
        expectRefused(res, 400, 'VALIDATION_ERROR', [...path]);
        if (message !== undefined) expect(errorOf(res).details?.[0]?.message).toBe(message);
      }
    }
    expect((await requestsFor(market.id)).map((row) => row.status)).toEqual(['pending']);
    expect((await marketRow(market.id)).status).toBe('review');
    expect((await eventsFor(market.id)).map((event) => event.type)).toEqual(['submitted']);
    expect(await reviewActionsFor(market.id)).toEqual([]);
    expect((await requestsFor(market.id))[0]!.id).toBe(request.id);
  });

  it('checks the open-items check and the close again at the approval', async () => {
    const review = await submitted();
    // The category is hidden after the submission: the approval refuses it, and nothing moves.
    await t.db
      .update(schema.categories)
      .set({ isActive: false })
      .where(eq(schema.categories.id, category.id));
    const hidden = await approve(review.id, third);
    expect(hidden.statusCode).toBe(422);
    expect(errorOf(hidden)).toMatchObject({
      code: 'OPEN_ITEMS_MISSING',
      details: [{ path: ['category'], message: 'inactive' }],
    });
    expect(detail(await get(marketUrl(review.id))).missingOpenItems).toEqual(['category']);
    expect((await requestsFor(review.id)).map((row) => row.status)).toEqual(['pending']);
    expect((await marketRow(review.id)).status).toBe('review');
    // A 반려 asks for neither.
    expect((await reject(review.id, third)).statusCode).toBe(200);

    await t.db
      .update(schema.categories)
      .set({ isActive: true })
      .where(eq(schema.categories.id, category.id));
    // Submitted before its close, which passed while it waited: sent back to fix the times.
    const { market: late } = await createMarketInReview(t.db, {
      createdBy: creator.id,
      categoryId: category.id,
      closeAt: new Date(floorToMinute(Date.now()) - MINUTE_MS),
    });
    const past = await approve(late.id, third);
    expectRefused(past, 400, 'VALIDATION_ERROR', ['closeAt']);
    expect(errorOf(past).details?.[0]?.message).toBe('must be in the future');
    // The decision ran and was rolled back with the rest.
    expect((await requestsFor(late.id)).map((row) => [row.status, row.decidedBy])).toEqual([
      ['pending', null],
    ]);
    expect((await marketRow(late.id)).status).toBe('review');
    expect(await reviewActionsFor(late.id)).toEqual([]);
    expect((await revert(late.id, second)).statusCode).toBe(200);
  });

  it('refuses the approval of a market submitted with no 가격 보호 폭, the default entered (ADR-0112 결정 5)', async () => {
    // Submitted before #119: the approval reads the stored width, never the default in its place.
    const { market: legacy } = await createMarketInReview(t.db, {
      createdBy: creator.id,
      categoryId: category.id,
      withoutPriceProtection: true,
    });
    expect(legacy.priceProtectionTicks).toBeNull();
    // Its admin detail shows none and names it missing — the default stands in for a draft only.
    expect(detail(await get(`/api/v1/admin/markets/${legacy.id}`, third))).toMatchObject({
      status: 'review',
      priceProtectionTicks: null,
      missingOpenItems: ['priceProtection'],
    });
    const refused = await approve(legacy.id, third);
    expect(refused.statusCode).toBe(422);
    expect(errorOf(refused)).toMatchObject({
      code: 'OPEN_ITEMS_MISSING',
      details: [{ path: ['priceProtection'] }],
    });
    expect((await requestsFor(legacy.id)).map((row) => [row.status, row.decidedBy])).toEqual([
      ['pending', null],
    ]);
    const row = await marketRow(legacy.id);
    expect(row).toMatchObject({ status: 'review', priceProtectionTicks: null });
    expect(await reviewActionsFor(legacy.id)).toEqual([]);
    // The owner's procedure (docs/OPERATIONS.md '주문 접수'): sent back, and submitted again.
    expect((await revert(legacy.id, second)).statusCode).toBe(200);
    expect((await submit(legacy.id, creator)).statusCode).toBe(200);
    expect(await marketRow(legacy.id)).toMatchObject({
      status: 'review',
      priceProtectionTicks: TEST_PRICE_PROTECTION_TICKS,
    });
  });

  // --- 반려 -----------------------------------------------------------------------------------
  it('rejects with a reason from the list and a description, back to a draft with the gap cleared', async () => {
    await setGap(30);
    const close = week();
    const review = await submitted(
      { scheduledAnnouncementAt: iso(close + HOUR_MS) },
      creator,
      close,
    );
    expectRefused(
      await reject(review.id, third, { rejectReason: 'botBudget' }),
      400,
      'VALIDATION_ERROR',
      ['rejectReason'],
    );
    expectRefused(await reject(review.id, third, { reason: '' }), 400, 'VALIDATION_ERROR', [
      'reason',
    ]);
    await setGap(120);
    await listening(review.id, async (received) => {
      const res = await reject(review.id, third, {
        rejectReason: 'duplicate',
        reason: '같은 조건의 시장이 이미 거래 중이다',
      });
      expect(res.statusCode).toBe(200);
      const shown = detail(res);
      // The gap is cleared: the draft is held to the setting in force, which its lead close fails.
      expect(shown).toMatchObject({
        status: 'draft',
        leadCloseGapMinutes: 120,
        missingOpenItems: ['leadClose'],
      });
      expect((await marketRow(review.id)).leadCloseGapMinutes).toBeNull();
      const [request] = await requestsFor(review.id);
      expect(request).toMatchObject({
        status: 'rejected',
        decidedBy: third.id,
        decisionReason: '같은 조건의 시장이 이미 거래 중이다',
      });
      const rejection = {
        approvalId: request!.id,
        rejectReason: 'duplicate',
        reason: '같은 조건의 시장이 이미 거래 중이다',
      };
      const event = (await eventsFor(review.id)).at(-1)!;
      expect(event).toMatchObject({
        type: 'rejected',
        actorId: third.id,
        fromStatus: 'review',
        toStatus: 'draft',
        payload: rejection,
      });
      expect(event.createdAt).toEqual(request!.decidedAt);
      const [, action] = await reviewActionsFor(review.id);
      expect(action).toMatchObject({
        adminId: third.id,
        type: 'market_reject',
        payload: rejection,
      });
      // The creator reads it in the 검수 기록 (no notification).
      expect(shown.review.log[0]).toEqual({
        type: 'rejected',
        actor: await actorOf(third),
        at: event.createdAt.toISOString(),
        fromStatus: 'review',
        toStatus: 'draft',
        reason: '같은 조건의 시장이 이미 거래 중이다',
        rejectReason: 'duplicate',
        checklist: null,
        scheduledOpenBefore: null,
        scheduledOpenAfter: null,
        version: null,
        author: null,
        sinceVersion: null,
        changedItems: null,
        editors: null,
        warnings: null,
        warningReason: null,
        openTiming: null,
      });
      // A draft is not public before or after: nothing is published.
      await sleep(100);
      expect(received).toEqual([]);
    });
    // A draft again: edited, then submitted again.
    expect((await patch(marketUrl(review.id), creator, { title: '다시 쓴 질문' })).statusCode).toBe(
      200,
    );
    expectWrongStatus(await reject(review.id, third), 'draft');
  });

  // --- 되돌리기 --------------------------------------------------------------------------------
  it('sends a market in review back: its submitter retracts the request, anyone else rejects it', async () => {
    const review = await submitted();
    const own = await revert(review.id, creator, { reason: '  배경을 고친다 ' });
    expect(own.statusCode).toBe(200);
    expect(detail(own)).toMatchObject({ status: 'draft', review: { pending: null } });
    const [retracted] = await requestsFor(review.id);
    expect(retracted).toMatchObject({ status: 'retracted', decidedBy: null, decisionReason: null });
    let event = (await eventsFor(review.id)).at(-1)!;
    expect(event).toMatchObject({
      type: 'reverted',
      actorId: creator.id,
      fromStatus: 'review',
      toStatus: 'draft',
      payload: { approvalId: retracted!.id, reason: '배경을 고친다' },
    });
    expect(event.createdAt).toEqual(retracted!.retractedAt);
    expect((await reviewActionsFor(review.id)).at(-1)).toMatchObject({
      adminId: creator.id,
      type: 'market_revert',
      payload: { approvalId: retracted!.id, reason: '배경을 고친다', from: 'review' },
    });
    // A draft again: the creator edits it and submits it again.
    expect((await patch(marketUrl(review.id), creator, { title: '고친 질문' })).statusCode).toBe(
      200,
    );
    expect((await submit(review.id)).statusCode).toBe(200);

    // Anyone else's 되돌리기 rejects the request with its reason, the creator's included were it
    // not the submitter's: here the second admin's.
    const others = await revert(review.id, second, { reason: '발표 일정이 바뀌었다' });
    expect(others.statusCode).toBe(200);
    const [, rejected] = await requestsFor(review.id);
    expect(rejected).toMatchObject({
      status: 'rejected',
      decidedBy: second.id,
      decisionReason: '발표 일정이 바뀌었다',
      retractedAt: null,
    });
    event = (await eventsFor(review.id)).at(-1)!;
    expect(event).toMatchObject({
      type: 'reverted',
      actorId: second.id,
      payload: { approvalId: rejected!.id, reason: '발표 일정이 바뀌었다' },
    });
    expect(event.createdAt).toEqual(rejected!.decidedAt);
    expect(
      detail(others).review.log.map((entry) => [entry.type, entry.actor?.id, entry.reason]),
    ).toEqual([
      ['reverted', second.id, '발표 일정이 바뀌었다'],
      ['submitted', creator.id, null],
      ['reverted', creator.id, '배경을 고친다'],
      ['submitted', creator.id, null],
    ]);
    // A 되돌리기 edits nothing: the editors are the creator alone, by the edit in between.
    expect(detail(others).review.editors).toEqual([await actorOf(creator)]);
    expectRefused(await revert(review.id, second, { reason: ' ' }), 400, 'VALIDATION_ERROR', [
      'reason',
    ]);
    expectWrongStatus(await revert(review.id, second), 'draft');
  });

  it('sends a scheduled market back: the approval stays as decided and the market leaves the public', async () => {
    const market = await scheduled();
    const [approved] = await requestsFor(market.id);
    await listening(market.id, async (received) => {
      // The creator may: a 되돌리기 is open to every admin.
      const res = await revert(market.id, creator, { reason: '판정 기준을 고친다' });
      expect(res.statusCode).toBe(200);
      const shown = detail(res);
      expect(shown.status).toBe('draft');
      expect(await requestsFor(market.id)).toEqual([approved]);
      const event = (await eventsFor(market.id)).at(-1)!;
      expect(event).toMatchObject({
        type: 'reverted',
        actorId: creator.id,
        fromStatus: 'scheduled',
        toStatus: 'draft',
        payload: { approvalId: approved!.id, reason: '판정 기준을 고친다' },
      });
      expect((await reviewActionsFor(market.id)).at(-1)).toMatchObject({
        type: 'market_revert',
        payload: { approvalId: approved!.id, reason: '판정 기준을 고친다', from: 'scheduled' },
      });
      expect((await marketRow(market.id)).leadCloseGapMinutes).toBeNull();
      // Public → hidden: the status goes out with its new key, and a viewer's refetch finds no
      // market.
      await waitForMessages(received, 1, 'market:status of the 되돌리기');
      expect(JSON.parse(received[0]!)).toMatchObject({
        type: 'market:status',
        marketId: market.id,
        status: 'draft',
        statusEventId: String(event.id),
      });
      expect((await publicDetail(market.id)).statusCode).toBe(404);
    });
    // Sent back twice from one approval: never — the market is a draft.
    expectWrongStatus(await revert(market.id, creator), 'draft');
    // Edited and submitted again, it is a new request.
    expect((await submit(market.id)).statusCode).toBe(200);
    expect((await requestsFor(market.id)).map((row) => row.status)).toEqual([
      'approved',
      'pending',
    ]);
  });

  // --- the seed's 개장 예정 markets (ADR-0210) --------------------------------------------------
  it.each(['created', 'promoted'] as const)(
    'sends a seed 개장 예정 market (%s) back with no approval to name, and it leaves the public (ADR-0210)',
    async (shape) => {
      const market = await createSeedScheduledMarket(t.db, {
        createdBy: creator.id,
        categoryId: category.id,
        shape,
      });
      expect((await publicDetail(market.id)).statusCode).toBe(200);
      await listening(market.id, async (received) => {
        const res = await revert(market.id, second, { reason: '실제 시장으로 다시 검수한다' });
        expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
        expect(detail(res).status).toBe('draft');
        const event = (await eventsFor(market.id)).at(-1)!;
        expect(event).toMatchObject({
          type: 'reverted',
          actorId: second.id,
          fromStatus: 'scheduled',
          toStatus: 'draft',
          payload: { approvalId: null, reason: '실제 시장으로 다시 검수한다' },
        });
        expect(await reviewActionsFor(market.id)).toEqual([
          expect.objectContaining({
            adminId: second.id,
            type: 'market_revert',
            payload: { approvalId: null, reason: '실제 시장으로 다시 검수한다', from: 'scheduled' },
          }),
        ]);
        expect(await requestsFor(market.id)).toEqual([]);
        expect(await marketRow(market.id)).toMatchObject({
          status: 'draft',
          statusEventId: event.id,
          leadCloseGapMinutes: null,
        });
        await waitForMessages(received, 1, 'market:status of the 되돌리기');
        expect(JSON.parse(received[0]!)).toMatchObject({
          type: 'market:status',
          marketId: market.id,
          status: 'draft',
          statusEventId: String(event.id),
        });
        expect((await publicDetail(market.id)).statusCode).toBe(404);
      });
      // The seed registered no job, and the 되돌리기 registers none.
      expect(await jobIds()).toEqual([]);
      expectWrongStatus(await revert(market.id, creator), 'draft');
    },
  );

  it('still refuses as INTERNAL a scheduled market with neither an approval nor the seed event', async () => {
    // A SCHEDULED row written outside the review and the seed (createMarket's): a broken record.
    const market = await createMarket(t.db, {
      createdBy: creator.id,
      categoryId: category.id,
      status: 'scheduled',
      scheduledOpenAt: new Date(floorToMinute(Date.now()) + HOUR_MS),
      closeAt: new Date(week()),
    });
    const before = { row: await marketRow(market.id), events: await eventsFor(market.id) };
    const res = await revert(market.id, second);
    expect(res.statusCode).toBe(500);
    expect(errorOf(res).code).toBe('INTERNAL');
    expect(await marketRow(market.id)).toEqual(before.row);
    expect(await eventsFor(market.id)).toEqual(before.events);
    expect(await reviewActionsFor(market.id)).toEqual([]);
  });

  it.each(['created', 'promoted'] as const)(
    'refuses to move the open of a seed 개장 예정 market (%s) on its status, writing nothing (ADR-0210)',
    async (shape) => {
      const market = await createSeedScheduledMarket(t.db, {
        createdBy: creator.id,
        categoryId: category.id,
        shape,
      });
      const before = {
        row: await marketRow(market.id),
        events: await eventsFor(market.id),
        actions: await reviewActionsFor(market.id),
        jobs: await jobIds(),
      };
      // A time ahead (which would register an open job) and one already come (which would open).
      for (const at of [floorToMinute(Date.now()) + HOUR_MS, floorToMinute(Date.now())]) {
        const res = await reschedule(market.id, second, { scheduledOpenAt: iso(at) });
        expect(res.statusCode).toBe(400);
        expect(errorOf(res)).toEqual({
          code: 'VALIDATION_ERROR',
          message: 'A seed-scheduled market opens only after a revert and a new review',
          details: [{ path: ['status'], message: 'seed scheduled' }],
        });
      }
      expect(await marketRow(market.id)).toEqual(before.row);
      expect(await eventsFor(market.id)).toEqual(before.events);
      expect(await reviewActionsFor(market.id)).toEqual(before.actions);
      expect(await jobIds()).toEqual(before.jobs);
    },
  );

  // --- the scheduled open ---------------------------------------------------------------------
  it.each(['now', 'past'] as const)(
    'refuses moving an unconfigured legacy market to %s with an actionable open-item error and no writes',
    async (when) => {
      const market = await createMarket(t.db, {
        createdBy: creator.id,
        categoryId: category.id,
        status: 'scheduled',
        scheduledOpenAt: new Date(floorToMinute(Date.now()) + HOUR_MS),
        closeAt: new Date(floorToMinute(Date.now()) + DAY_MS),
      });
      expect(market.currentLiquidityVersion).toBeNull();
      const before = {
        row: await marketRow(market.id),
        events: await eventsFor(market.id),
        actions: await reviewActionsFor(market.id),
        jobs: await jobIds(),
      };
      await listening(market.id, async (received) => {
        const res = await reschedule(market.id, second, {
          scheduledOpenAt: iso(floorToMinute(Date.now()) - (when === 'past' ? HOUR_MS : 0)),
        });
        expect(res.statusCode).toBe(422);
        expect(errorOf(res)).toEqual({
          code: 'OPEN_ITEMS_MISSING',
          message: 'The market misses what it needs to open: liquidity',
          details: [{ path: ['liquidity'], message: 'required' }],
        });
        expect(await marketRow(market.id)).toEqual(before.row);
        expect(await eventsFor(market.id)).toEqual(before.events);
        expect(await reviewActionsFor(market.id)).toEqual(before.actions);
        expect(await jobIds()).toEqual(before.jobs);
        await sleep(100);
        expect(received).toEqual([]);
      });
    },
  );

  it('moves a scheduled market’s open with a reason, checks the order again and moves its open job', async () => {
    const market = await scheduled();
    const close = Date.parse(market.closeAt);
    const before = market.scheduledOpenAt!;
    const unchanged = await reschedule(market.id, second, {
      scheduledOpenAt: new Date(before).toISOString().replace('.000Z', 'Z'),
    });
    expect(unchanged.statusCode).toBe(400);
    expect(errorOf(unchanged)).toEqual({
      code: 'VALIDATION_ERROR',
      message: 'The scheduled open is unchanged',
      details: [{ path: ['scheduledOpenAt'], message: 'unchanged' }],
    });
    for (const at of [close, close + 30_000, close + DAY_MS]) {
      const late = await reschedule(market.id, second, { scheduledOpenAt: iso(at) });
      expect(late.statusCode).toBe(400);
      expect(errorOf(late)).toEqual({
        code: 'VALIDATION_ERROR',
        message: 'The market times are out of order: openBeforeClose',
        details: [
          { path: ['scheduledOpenAt'], message: 'must be before closeAt' },
          { path: ['closeAt'], message: 'must be after scheduledOpenAt' },
        ],
      });
    }
    expectRefused(await reschedule(market.id, second, { reason: '' }), 400, 'VALIDATION_ERROR', [
      'scheduledOpenAt',
    ]);
    expectRefused(
      await reschedule(market.id, second, { scheduledOpenAt: iso(close - DAY_MS), reason: ' ' }),
      400,
      'VALIDATION_ERROR',
      ['reason'],
    );
    expect(await reviewActionsFor(market.id)).toHaveLength(2);

    // The approval registered the open job under the stored instant (#21).
    expect(await jobQueue.getJob(marketOpenJobId(market.id, new Date(before)))).toBeDefined();
    // Earlier, still ahead: the market stays SCHEDULED and its open job moves (a past instant opens
    // it at once, below).
    const earlier = iso(close - 3 * DAY_MS);
    await listening(market.id, async (received) => {
      const res = await reschedule(market.id, second, { scheduledOpenAt: earlier });
      expect(res.statusCode).toBe(200);
      const shown = detail(res);
      expect(shown).toMatchObject({
        status: 'scheduled',
        scheduledOpenAt: earlier,
        statusEventId: market.statusEventId,
      });
      const event = (await eventsFor(market.id)).at(-1)!;
      const change = { before, after: earlier, reason: '발표 일정이 당겨졌다' };
      expect(event).toMatchObject({
        type: 'open_rescheduled',
        actorId: second.id,
        fromStatus: null,
        toStatus: null,
        payload: change,
      });
      expect((await reviewActionsFor(market.id)).at(-1)).toMatchObject({
        adminId: second.id,
        type: 'market_reschedule',
        payload: change,
      });
      expect(event.createdAt.toISOString()).toBe(shown.updatedAt);
      // The scheduled open is content (#172 item 7): its mover is an editor from here on.
      expect(shown.review.editors).toEqual([await actorOf(creator), await actorOf(second)]);
      expect(shown.review.log[0]).toEqual({
        type: 'open_rescheduled',
        actor: await actorOf(second),
        at: event.createdAt.toISOString(),
        fromStatus: null,
        toStatus: null,
        reason: '발표 일정이 당겨졌다',
        rejectReason: null,
        checklist: null,
        scheduledOpenBefore: before,
        scheduledOpenAfter: earlier,
        version: null,
        author: null,
        sinceVersion: null,
        changedItems: null,
        editors: null,
        warnings: null,
        warningReason: null,
        openTiming: null,
      });
      // No new 내용 버전 (#399, M15-D10: the scheduled open changes with a reason, not a review).
      expect(shown.review.contentVersion.version).toBe(market.review.contentVersion.version);
      expect((await marketRow(market.id)).contentVersion).toBe(
        market.review.contentVersion.version,
      );
      // The status again with the unchanged key, as an edit of an open market: viewers refetch.
      await waitForMessages(received, 1, 'market:status of the reschedule');
      expect(JSON.parse(received[0]!)).toMatchObject({
        type: 'market:status',
        status: 'scheduled',
        statusEventId: market.statusEventId,
        ts: shown.updatedAt,
      });
      expect(data<Market>(await publicDetail(market.id)).scheduledOpenAt).toBe(earlier);
      // The job of the instant it moved from is gone; one waits for the new instant, delayed from
      // the change's own instant on the database clock (#21, ADR-0100).
      expect(await jobQueue.getJob(marketOpenJobId(market.id, new Date(before)))).toBeUndefined();
      const moved = await jobQueue.getJob(marketOpenJobId(market.id, new Date(earlier)));
      expect(moved).toMatchObject({ name: JOB_NAMES.marketOpen, data: { marketId: market.id } });
      expect(moved!.delay).toBe(Date.parse(earlier) - event.createdAt.getTime());
    });

    // SCHEDULED only.
    const review = await submitted();
    expectWrongStatus(
      await reschedule(review.id, second, { scheduledOpenAt: iso(close - DAY_MS) }),
      'review',
    );
    const draft = await createDraft();
    expectWrongStatus(
      await reschedule(draft.id, second, { scheduledOpenAt: iso(close - DAY_MS) }),
      'draft',
    );

    // A close already passed: back to a draft instead (#172 item 6), as the approval refuses it.
    const lapsed = await scheduled();
    const past = floorToMinute(Date.now()) - HOUR_MS;
    await t.db
      .update(schema.markets)
      .set({ scheduledOpenAt: new Date(past - HOUR_MS), closeAt: new Date(past) })
      .where(eq(schema.markets.id, lapsed.id));
    const passed = await reschedule(lapsed.id, second, {
      scheduledOpenAt: iso(past - 2 * HOUR_MS),
    });
    expect(passed.statusCode).toBe(400);
    expect(errorOf(passed)).toEqual({
      code: 'VALIDATION_ERROR',
      message: 'closeAt must be in the future',
      details: [{ path: ['closeAt'], message: 'must be in the future' }],
    });
    expect((await reviewActionsFor(lapsed.id)).map((row) => row.type)).toEqual([
      'market_submit',
      'market_approve',
    ]);
    // The mover of the open above is an editor of the next cycle's review, and decides it as any
    // admin does (ADR-0219).
    expect((await revert(market.id, creator, { reason: '판정 기준을 고친다' })).statusCode).toBe(
      200,
    );
    expect((await submit(market.id)).statusCode).toBe(200);
    const again = await approve(market.id, second);
    expect(again.statusCode).toBe(200);
    expect(detail(again).review.editors).toContainEqual(await actorOf(second));
  });

  // --- the open (#21) -------------------------------------------------------------------------
  it('opens a market approved past its scheduled open at once: its approver opens it, one status is published, the close job and no open job', async () => {
    await setGap(30);
    const close = week();
    const passed = iso(floorToMinute(Date.now()) - MINUTE_MS);
    // The submission does not ask the scheduled open: one already passed is submitted as any.
    const review = await submitted(
      { scheduledOpenAt: passed, scheduledAnnouncementAt: iso(close + HOUR_MS) },
      creator,
      close,
    );
    // The open checks neither the lead close again nor stores another gap (ADR-0098 7-6).
    await setGap(120);
    await prepareMarketMakerOpening(t.db, review.id);
    await listening(review.id, async (received) => {
      const res = await approve(review.id, third);
      expect(res.statusCode).toBe(200);
      const shown = detail(res);
      const [request] = await requestsFor(review.id);
      const decidedAt = request!.decidedAt!;
      const events = await eventsFor(review.id);
      expect(
        events.map((event) => [event.type, event.actorId, event.fromStatus, event.toStatus]),
      ).toEqual([
        ['created', creator.id, null, 'draft'],
        ['submitted', creator.id, 'draft', 'review'],
        ['approved', third.id, 'review', 'scheduled'],
        ['opened', third.id, 'scheduled', 'open'],
      ]);
      // The approving admin still opens it atomically; the final asset wait can advance time.
      const opened = events.at(-1)!;
      const openedAt = opened.createdAt;
      expect(openedAt.getTime()).toBeGreaterThanOrEqual(decidedAt.getTime());
      expect(opened.payload).toEqual({
        openAt: openedAt.toISOString(),
        closeAt: iso(close),
        source: 'approval',
      });
      expect(events.at(-2)!.createdAt).toEqual(decidedAt);
      expect(shown).toMatchObject({
        status: 'open',
        openAt: openedAt.toISOString(),
        scheduledOpenAt: passed,
        updatedAt: openedAt.toISOString(),
        statusEventId: String(opened.id),
        leadCloseGapMinutes: 30,
        missingOpenItems: [],
        review: { pending: null },
      });
      expect(shown.events[0]).toMatchObject({
        type: 'opened',
        actorId: third.id,
        fromStatus: 'scheduled',
        toStatus: 'open',
      });
      expect(await marketRow(review.id)).toMatchObject({
        status: 'open',
        openAt: openedAt,
        updatedAt: openedAt,
        statusEventId: opened.id,
        leadCloseGapMinutes: 30,
      });
      // The approval's record and the event say who opened it: no record of its own.
      expect(
        (await reviewActionsFor(review.id)).map((action) => [action.type, action.adminId]),
      ).toEqual([
        ['market_submit', creator.id],
        ['market_approve', third.id],
      ]);
      expect(shown.review.log.map((entry) => entry.type)).toEqual(['approved', 'submitted']);
      // One `market:status`: the OPEN status with the `opened` event's key, never SCHEDULED first.
      await waitForMessages(received, 1, 'market:status of the approval that opened');
      await sleep(100);
      expect(received).toHaveLength(1);
      expect(JSON.parse(received[0]!)).toMatchObject({
        type: 'market:status',
        marketId: review.id,
        status: 'open',
        statusEventId: String(opened.id),
        ts: openedAt.toISOString(),
      });
      // The close job at the close, delayed from the decision; no open job — it opened.
      const closeJob = await jobQueue.getJob(marketCloseJobId(review.id, new Date(close)));
      expect(closeJob).toMatchObject({
        name: JOB_NAMES.marketClose,
        data: { marketId: review.id },
        delay: close - decidedAt.getTime(),
      });
      expect(await jobIds()).toEqual([marketCloseJobId(review.id, new Date(close))]);
    });
    // Public now, still without a price or a chart point: an open is not a price (N02 §5).
    const pub = await publicDetail(review.id);
    expect(pub.statusCode).toBe(200);
    expect(data<Market>(pub)).toMatchObject({ status: 'open', lastPrice: null, tradeCount: 0 });
    const chart = await t.app.inject({ method: 'GET', url: `/api/v1/markets/${review.id}/ticks` });
    expect(data<PriceSeries>(chart).points).toEqual([]);
    // The chart is the fills (#121): the open wrote none, and no statistic.
    expect(
      await t.db.select().from(schema.fills).where(eq(schema.fills.marketId, review.id)),
    ).toEqual([]);
    expect(data<Market>(pub)).toMatchObject({ lastFillAt: null, volumeCoin: '0', traderCount: 0 });
    // Open: nothing approves, reschedules or sends it back any more.
    expectWrongStatus(await approve(review.id, second), 'open');
    expectWrongStatus(
      await reschedule(review.id, second, { scheduledOpenAt: iso(close - DAY_MS) }),
      'open',
    );
    expectWrongStatus(await revert(review.id, second), 'open');
  });

  it('approves a market whose scheduled open is ahead as SCHEDULED with its open and close jobs; a 되돌리기 cancels both', async () => {
    const review = await submitted();
    const res = await approve(review.id, third);
    expect(res.statusCode).toBe(200);
    const shown = detail(res);
    expect(shown).toMatchObject({ status: 'scheduled', openAt: null });
    expect((await eventsFor(review.id)).map((event) => event.type)).toEqual([
      'created',
      'submitted',
      'approved',
    ]);
    const [request] = await requestsFor(review.id);
    const decidedAt = request!.decidedAt!.getTime();
    const scheduledOpenAt = new Date(shown.scheduledOpenAt!);
    const closeAt = new Date(shown.closeAt);
    const openId = marketOpenJobId(review.id, scheduledOpenAt);
    const closeId = marketCloseJobId(review.id, closeAt);
    // Each delayed from the decision instant on the database clock, as the worker re-checks it.
    const openJob = await jobQueue.getJob(openId);
    expect(openJob).toMatchObject({
      name: JOB_NAMES.marketOpen,
      data: { marketId: review.id },
      delay: scheduledOpenAt.getTime() - decidedAt,
    });
    expect(openJob!.opts).toMatchObject({
      jobId: openId,
      attempts: 3,
      removeOnComplete: true,
    });
    const closeJob = await jobQueue.getJob(closeId);
    expect(closeJob).toMatchObject({
      name: JOB_NAMES.marketClose,
      data: { marketId: review.id },
      delay: closeAt.getTime() - decidedAt,
    });
    expect(await jobIds()).toEqual([closeId, openId].sort());

    // Sent back to a draft: neither job is left behind.
    expect((await revert(review.id, creator)).statusCode).toBe(200);
    expect(await jobIds()).toEqual([]);
    // Submitted and approved again at the same instants: the same jobs again.
    expect((await submit(review.id)).statusCode).toBe(200);
    expect(await jobIds()).toEqual([]);
    expect((await approve(review.id, third)).statusCode).toBe(200);
    expect(await jobIds()).toEqual([closeId, openId].sort());
  });

  it('opens a scheduled market at once when its open moves to an instant already passed: its mover opens it, the old open job is cancelled', async () => {
    const market = await scheduled();
    await prepareMarketMakerOpening(t.db, market.id);
    const before = market.scheduledOpenAt!;
    const closeId = marketCloseJobId(market.id, new Date(market.closeAt));
    expect(await jobIds()).toEqual([closeId, marketOpenJobId(market.id, new Date(before))].sort());
    // No early-open action (decision 3 '#21 앞당긴 개장'): the scheduled open moves earlier instead.
    const past = iso(floorToMinute(Date.now()) - HOUR_MS);
    await listening(market.id, async (received) => {
      const res = await reschedule(market.id, second, { scheduledOpenAt: past });
      expect(res.statusCode).toBe(200);
      const shown = detail(res);
      const [rescheduled, opened] = (await eventsFor(market.id)).slice(-2);
      expect(rescheduled).toMatchObject({
        type: 'open_rescheduled',
        actorId: second.id,
        fromStatus: null,
        toStatus: null,
        payload: { before, after: past, reason: '발표 일정이 당겨졌다' },
      });
      const at = opened!.createdAt;
      expect(at.getTime()).toBeGreaterThanOrEqual(rescheduled!.createdAt.getTime());
      expect(opened).toMatchObject({
        type: 'opened',
        actorId: second.id,
        fromStatus: 'scheduled',
        toStatus: 'open',
        payload: { openAt: at.toISOString(), closeAt: market.closeAt, source: 'reschedule' },
      });
      expect(shown).toMatchObject({
        status: 'open',
        scheduledOpenAt: past,
        openAt: at.toISOString(),
        updatedAt: at.toISOString(),
        statusEventId: String(opened!.id),
      });
      expect((await reviewActionsFor(market.id)).map((action) => action.type)).toEqual([
        'market_submit',
        'market_approve',
        'market_reschedule',
      ]);
      // One `market:status`, the OPEN status with its new key.
      await waitForMessages(received, 1, 'market:status of the reschedule that opened');
      await sleep(100);
      expect(received).toHaveLength(1);
      expect(JSON.parse(received[0]!)).toMatchObject({
        type: 'market:status',
        status: 'open',
        statusEventId: String(opened!.id),
      });
    });
    // The open job of the old instant is gone and none was added; the approval's close job stays.
    expect(await jobIds()).toEqual([closeId]);
    expect(data<Market>(await publicDetail(market.id)).status).toBe('open');
  });

  it('serves no route that opens a market: the interim open is gone (#21)', async () => {
    expect(discoverRoutes().map((route) => route.key)).not.toContain(
      'POST /admin/markets/:id/open',
    );
    // A draft, and a SCHEDULED market whose scheduled open has come (the factory's, a minute ago):
    // neither is opened by an admin — the worker's job opens the second.
    const draft = await createDraft();
    const { market: due } = await createScheduledMarket(t.db, {
      createdBy: creator.id,
      categoryId: category.id,
      approvedBy: third.id,
    });
    for (const id of [draft.id, due.id]) {
      const res = await post(`${marketUrl(id)}/open`, second);
      expect({ status: res.statusCode, code: errorOf(res).code }).toEqual({
        status: 404,
        code: 'NOT_FOUND',
      });
    }
    expect((await marketRow(draft.id)).status).toBe('draft');
    expect((await marketRow(due.id)).status).toBe('scheduled');
    expect((await eventsFor(due.id)).map((event) => event.type)).toEqual(['submitted', 'approved']);
  });

  // --- what an edit before the open still refuses (#404; the lock of #172 item 6 (a) is gone) ---
  it('keeps the scheduled open and the slug of an approved market from an edit', async () => {
    const { market: approved } = await createScheduledMarket(t.db, {
      createdBy: creator.id,
      categoryId: category.id,
      approvedBy: third.id,
      scheduledOpenAt: new Date(week() - 2 * DAY_MS),
    });
    // M15-D10: the scheduled open moves with a reason (the reschedule), the approval kept.
    const moved = await patch(marketUrl(approved.id), second, {
      scheduledOpenAt: iso(week() - DAY_MS),
    });
    expect(moved.statusCode).toBe(400);
    expect(errorOf(moved).details).toEqual([
      { path: ['scheduledOpenAt'], message: 'change with a reason' },
    ]);
    const slug = await patch(marketUrl(approved.id), second, { slug: 'another-slug' });
    expect(errorOf(slug).details).toEqual([{ path: ['slug'], message: 'immutable while open' }]);
    expect(await marketRow(approved.id)).toMatchObject({
      status: 'scheduled',
      title: approved.title,
      slug: approved.slug,
      scheduledOpenAt: approved.scheduledOpenAt,
      contentVersion: approved.contentVersion,
    });
    expect(await reviewActionsFor(approved.id)).toEqual([]);
    // Neither edit was made, so neither admin became an editor.
    expect(detail(await get(marketUrl(approved.id))).review.editors).toEqual([]);
  });

  // --- the queue ------------------------------------------------------------------------------
  it('lists the pending reviews, the oldest submission first, with a cursor', async () => {
    const base = Date.now() - HOUR_MS;
    const made: string[] = [];
    // Submitted out of creation order, by different admins.
    for (const [offset, submitter] of [
      [2_000, third],
      [0, creator],
      [1_000, second],
    ] as const) {
      const { market } = await createMarketInReview(t.db, {
        createdBy: creator.id,
        categoryId: category.id,
        submittedBy: submitter.id,
        submittedAt: new Date(base + offset),
      });
      made.push(market.id);
    }
    // Not waiting: approved, rejected through the routes, and a draft.
    await createScheduledMarket(t.db, {
      createdBy: creator.id,
      categoryId: category.id,
      approvedBy: third.id,
    });
    const rejected = await submitted();
    expect((await reject(rejected.id, third)).statusCode).toBe(200);
    await createDraft();

    const first = await queue('?limit=2');
    expect(first.statusCode).toBe(200);
    const page = first.json<QueuePage>();
    expect(page.data.map((item) => item.marketId)).toEqual([made[1], made[2]]);
    const [oldest] = page.data;
    const row = await marketRow(made[1]!);
    expect(oldest).toEqual({
      marketId: row.id,
      slug: row.slug,
      title: row.title,
      categoryName: '경제',
      scheduledOpenAt: row.scheduledOpenAt!.toISOString(),
      closeAt: row.closeAt.toISOString(),
      requestedBy: await actorOf(creator),
      requestedAt: new Date(base).toISOString(),
      createdBy: await actorOf(creator),
    });
    expect(page.meta.nextCursor).not.toBeNull();
    const next = (await queue(`?limit=2&cursor=${page.meta.nextCursor!}`)).json<QueuePage>();
    expect(next.data.map((item) => [item.marketId, item.requestedBy.id])).toEqual([
      [made[0], third.id],
    ]);
    expect(next.meta.nextCursor).toBeNull();
    // Any admin reads it; a member and nobody do not.
    expect((await queue('', second)).statusCode).toBe(200);
    const member = await signUpTestUser(t);
    expect((await queue('', member)).statusCode).toBe(403);
    expect(
      (await t.app.inject({ method: 'GET', url: '/api/v1/admin/market-reviews' })).statusCode,
    ).toBe(401);
    expectRefused(await queue('?limit=0'), 400, 'VALIDATION_ERROR', ['limit']);
  });

  // --- the review in the detail ---------------------------------------------------------------
  it('shows the editors first edit first, the unfinished markets with the same conditions and nothing for a blank one', async () => {
    const deadline = new Date(week() + DAY_MS);
    const yesCondition = '사건 기한까지 기준금리가 3% 이하가 되면 YES.';
    const draft = await createDraft({ yesCondition, eventDeadline: deadline.toISOString() });
    for (const [who, title] of [
      [second, '하나'],
      [creator, '둘'],
      [second, '셋'],
    ] as const) {
      expect((await patch(marketUrl(draft.id), who, { title })).statusCode).toBe(200);
    }
    const same = (status: MarketStatus, extra: Parameters<typeof createMarket>[1] = {}) =>
      createMarket(t.db, {
        createdBy: second.id,
        categoryId: category.id,
        yesCondition,
        eventDeadline: deadline,
        status,
        ...extra,
      });
    const made: Awaited<ReturnType<typeof same>>[] = [];
    const listed: { id: string; slug: string; title: string; status: MarketStatus }[] = [];
    for (const status of [
      'review',
      'scheduled',
      'open',
      'paused',
      'closed',
      'provisional',
    ] as const) {
      made.push(await same(status, status === 'provisional' ? { resolvedResult: 'YES' } : {}));
    }
    // The oldest first: by creation instant, then by id — two inserts may share a millisecond.
    made.sort(
      (a, b) =>
        a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    for (const row of made) {
      listed.push({ id: row.id, slug: row.slug, title: row.title, status: row.status });
    }
    // Finished, not yet in review, or with another condition or deadline: not listed.
    await same('draft');
    await same('resolved', { resolvedResult: 'NO', resolvedAt: new Date() });
    await same('settled', { resolvedResult: 'YES', resolvedAt: new Date(), settledAt: new Date() });
    await same('cancelled');
    await same('open', { eventDeadline: new Date(deadline.getTime() + MINUTE_MS) });
    await same('open', { yesCondition: `${yesCondition} 다른 조건` });

    const shown = detail(await get(marketUrl(draft.id)));
    expect(shown.review).toEqual({
      pending: null,
      // 1 at the creation, 2 with the liquidity version, then a version per title (#399).
      contentVersion: {
        version: 5,
        changedItems: ['title'],
        by: await actorOf(second),
        at: shown.updatedAt,
      },
      createdBy: await actorOf(creator),
      editors: [await actorOf(creator), await actorOf(second)],
      sameCondition: listed,
      log: [],
      validation: expect.objectContaining({ version: 5, result: 'passed' }) as unknown,
    });
    // From the open one: the other unfinished ones, never the draft (not yet in review).
    const openOne = listed.find((row) => row.status === 'open')!;
    const other = detail(await get(marketUrl(openOne.id)));
    expect(other.review.sameCondition.map((row) => row.id)).toEqual(
      listed.filter((row) => row.status !== 'open').map((row) => row.id),
    );

    // A blank YES condition is nobody's 중복, however many share it.
    const blank = await createMarket(t.db, {
      createdBy: creator.id,
      categoryId: category.id,
      yesCondition: '',
      eventDeadline: deadline,
    });
    await createMarket(t.db, {
      createdBy: creator.id,
      categoryId: category.id,
      yesCondition: '',
      eventDeadline: deadline,
    });
    expect(detail(await get(marketUrl(blank.id))).review.sameCondition).toEqual([]);
  });

  // --- the admin on screen (ADR-0092) ---------------------------------------------------------
  it('refuses every review write that names another admin than the cookie’s, before anything is written', async () => {
    const draft = await createDraft();
    const { market: review } = await createMarketInReview(t.db, {
      createdBy: creator.id,
      categoryId: category.id,
    });
    const { market: approved } = await createScheduledMarket(t.db, {
      createdBy: creator.id,
      categoryId: category.id,
      approvedBy: second.id,
    });
    // The screen still shows `creator` while the tab's cookie is `third`'s.
    const asShown = { expectedAccountId: creator.id };
    for (const [what, res] of [
      ['submit', await post(`${marketUrl(draft.id)}/submit`, third, asShown)],
      ['approve', await approve(review.id, third, asShown)],
      ['reject', await reject(review.id, third, asShown)],
      ['revert', await revert(approved.id, third, asShown)],
      [
        'reschedule',
        await reschedule(approved.id, third, {
          scheduledOpenAt: iso(approved.closeAt.getTime() - DAY_MS),
          ...asShown,
        }),
      ],
    ] as const) {
      expect({ what, status: res.statusCode }).toEqual({ what, status: 403 });
      expect(errorOf(res).code).toBe('FORBIDDEN');
      expect(errorOf(res).details?.[0]?.path).toEqual(['expectedAccountId']);
    }
    expect((await marketRow(draft.id)).status).toBe('draft');
    expect((await marketRow(review.id)).status).toBe('review');
    expect((await marketRow(approved.id)).status).toBe('scheduled');
    for (const id of [draft.id, review.id, approved.id]) {
      expect(await reviewActionsFor(id)).toEqual([]);
    }
    expect((await requestsFor(review.id)).map((row) => row.status)).toEqual(['pending']);
    expect(await requestsFor(draft.id)).toEqual([]);
  });

  it('is closed to members and anonymous callers', async () => {
    const member = await signUpTestUser(t);
    const { market } = await createMarketInReview(t.db, {
      createdBy: creator.id,
      categoryId: category.id,
    });
    for (const action of ['submit', 'approve', 'reject', 'revert', 'reschedule'] as const) {
      const url = `${marketUrl(market.id)}/${action}`;
      const asMember = await post(url, member);
      expect({ action, status: asMember.statusCode }).toEqual({ action, status: 403 });
      const anonymous = await t.app.inject({
        method: 'POST',
        url,
        headers: jsonHeaders,
        payload: {},
      });
      expect({ action, status: anonymous.statusCode }).toEqual({ action, status: 401 });
    }
    expect((await marketRow(market.id)).status).toBe('review');
  });

  // --- at once --------------------------------------------------------------------------------
  /**
   * `first` and then `second` dispatched while a test connection holds the market's lock, each
   * seen waiting on it before the next goes, then the lock released: they run in that order.
   */
  async function inTurn(
    marketId: string,
    first: () => Promise<Res>,
    then: () => Promise<Res>,
  ): Promise<[Res, Res]> {
    const holder = await t.db.$client.connect();
    let pending: [Promise<Res>, Promise<Res>] | undefined;
    let released = false;
    try {
      await holder.query('SELECT pg_advisory_lock(hashtext($1))', [marketId]);
      const a = first();
      await waitForLockWaiter(holder, 'the first write on the market lock');
      const b = then();
      await waitForLockWaiter(holder, 'the second write on the market lock', 2);
      pending = [a, b];
      await holder.query('SELECT pg_advisory_unlock(hashtext($1))', [marketId]);
      released = true;
      return [await a, await b];
    } finally {
      if (!released) await holder.query('SELECT pg_advisory_unlock_all()');
      holder.release();
      await Promise.allSettled(pending ?? []);
    }
  }

  it('serialises an approval and a 되돌리기 of one market: the second finds the status the first left', async () => {
    // The submitter sends it back while another admin approves: the approval finds a draft.
    const one = await submitted();
    const [reverted, refused] = await inTurn(
      one.id,
      () => revert(one.id, creator),
      () => approve(one.id, third),
    );
    expect(reverted.statusCode).toBe(200);
    expectWrongStatus(refused, 'draft');
    expect((await requestsFor(one.id)).map((row) => row.status)).toEqual(['retracted']);
    expect((await eventsFor(one.id)).map((event) => event.type)).toEqual([
      'created',
      'submitted',
      'reverted',
    ]);

    // The other way round: approved first, the 되돌리기 takes it back from SCHEDULED.
    const two = await submitted();
    const [approvedRes, revertedRes] = await inTurn(
      two.id,
      () => approve(two.id, third),
      () => revert(two.id, second),
    );
    expect(approvedRes.statusCode).toBe(200);
    expect(revertedRes.statusCode).toBe(200);
    expect((await requestsFor(two.id)).map((row) => row.status)).toEqual(['approved']);
    expect(
      (await eventsFor(two.id)).map((event) => [event.type, event.fromStatus, event.toStatus]),
    ).toEqual([
      ['created', null, 'draft'],
      ['submitted', 'draft', 'review'],
      ['approved', 'review', 'scheduled'],
      ['reverted', 'scheduled', 'draft'],
    ]);
    expect((await reviewActionsFor(two.id)).at(-1)!.payload).toMatchObject({ from: 'scheduled' });
  });

  // --- 담당 관리자 and 배경 근거 링크 (#401, ADR-0222) ------------------------------------------
  const assignedAdminUrl = (id: string) => `${marketUrl(id)}/assigned-admin`;
  const changeAssignedAdmin = (id: string, who: TestUser, payload: Record<string, unknown>) =>
    post(assignedAdminUrl(id), who, { reason: '휴가로 운영을 넘긴다', ...payload });
  const refusalMessage = (res: Res) => errorOf(res).details?.[0]?.message;

  it('names an admin alone; a new draft needs a link and a 담당 관리자 (#401 AC 1, 2)', async () => {
    const member = await signUpTestUser(t);
    // A member, or no account at all: refused on the create, nothing written (AC 2).
    for (const assignedAdminId of [member.id, 'no-such-account']) {
      const res = await post(
        '/api/v1/admin/markets',
        creator,
        draftBody(week(), { assignedAdminId }),
      );
      expectRefused(res, 400, 'VALIDATION_ERROR', ['assignedAdminId']);
      expect(refusalMessage(res)).toBe(ASSIGNED_ADMIN_NOT_ADMIN);
    }
    expect(await t.db.select().from(schema.markets)).toHaveLength(0);

    // Neither a link nor a 담당 관리자: saved, and the submission names both (AC 1).
    const bare = await createDraft({ backgroundLinks: [], assignedAdminId: undefined });
    expect(bare.assignedAdmin).toBeNull();
    expect(bare.missingOpenItems).toEqual(['backgroundLinks', 'assignedAdmin']);
    const refused = await submit(bare.id);
    expect(refused.statusCode).toBe(422);
    expect(errorOf(refused).details).toEqual([
      { path: ['backgroundLinks'], message: 'required' },
      { path: ['assignedAdmin'], message: 'required' },
    ]);
    // The draft's edit: a member refused; an admin named, the 내용 버전 where it was (M15-D10).
    expectRefused(
      await patch(marketUrl(bare.id), creator, { assignedAdminId: member.id }),
      400,
      'VALIDATION_ERROR',
      ['assignedAdminId'],
    );
    const version = await versionOf(bare.id);
    const named = detail(await patch(marketUrl(bare.id), creator, { assignedAdminId: second.id }));
    expect(named.assignedAdmin).toEqual({
      id: second.id,
      nickname: await nicknameOf(second),
      source: 'assigned',
      isAdmin: true,
    });
    expect(named.missingOpenItems).toEqual(['backgroundLinks']);
    expect(await versionOf(bare.id)).toBe(version);
    const linked = detail(
      await patch(marketUrl(bare.id), creator, { backgroundLinks: ['https://example.com/news'] }),
    );
    expect(linked.missingOpenItems).toEqual([]);
    expect((await submit(bare.id)).statusCode).toBe(200);
  });

  it('takes absolute http(s) 근거 링크 alone, at most five, none twice (#401)', async () => {
    const create = (backgroundLinks: unknown) =>
      post('/api/v1/admin/markets', creator, draftBody(week(), { backgroundLinks }));
    for (const link of [
      'javascript:alert(1)',
      'data:text/html,hi',
      '/news/1',
      'www.example.com',
      'https://user:pw@example.com/',
      'ftp://example.com/a',
      // A Unicode space or control inside, which the CHECK refuses under the database's locale
      // (en_US.utf8): a field error, not the CHECK's 500.
      'https://news.example.com/a　b',
      'https://example.com/a\u0085b',
      'https://example.com/a b',
    ]) {
      expectRefused(await create([link]), 400, 'VALIDATION_ERROR', ['backgroundLinks', 0]);
    }
    const six = Array.from({ length: 6 }, (_, at) => `https://example.com/${String(at)}`);
    expectRefused(await create(six), 400, 'VALIDATION_ERROR', ['backgroundLinks']);
    const twice = await create(['https://example.com/a', 'https://example.com/a']);
    expectRefused(twice, 400, 'VALIDATION_ERROR', ['backgroundLinks', 1]);
    expect(refusalMessage(twice)).toBe(BACKGROUND_LINK_DUPLICATE);
    expect(await t.db.select().from(schema.markets)).toHaveLength(0);
    // Five, trimmed, in order; shown under 배경 on the public detail once public (AC 4).
    const five = six.slice(0, 5);
    for (const link of five) await datedArticle(t.db, link);
    const market = await scheduled({ backgroundLinks: five.map((link) => ` ${link} `) });
    expect(market.backgroundLinks).toEqual(five);
    expect(data<Market>(await publicDetail(market.id)).backgroundLinks).toEqual(five);
  });

  it('changes the 담당 관리자 past the draft with a reason, approval kept (#401 AC 3)', async () => {
    const member = await signUpTestUser(t);
    const draft = await createDraft();
    expectWrongStatus(
      await changeAssignedAdmin(draft.id, second, { assignedAdminId: second.id }),
      'draft',
    );
    const market = await scheduled();
    expect(market.assignedAdmin).toMatchObject({ id: creator.id, source: 'assigned' });
    const version = await versionOf(market.id);
    const events = await eventsFor(market.id);
    // No reason, the one shown, a member: refused, nothing written.
    expectRefused(
      await post(assignedAdminUrl(market.id), second, { assignedAdminId: second.id }),
      400,
      'VALIDATION_ERROR',
      ['reason'],
    );
    const same = await changeAssignedAdmin(market.id, second, { assignedAdminId: creator.id });
    expectRefused(same, 400, 'VALIDATION_ERROR', ['assignedAdminId']);
    expect(refusalMessage(same)).toBe(ASSIGNED_ADMIN_UNCHANGED);
    const notAdmin = await changeAssignedAdmin(market.id, second, { assignedAdminId: member.id });
    expectRefused(notAdmin, 400, 'VALIDATION_ERROR', ['assignedAdminId']);
    expect(refusalMessage(notAdmin)).toBe(ASSIGNED_ADMIN_NOT_ADMIN);
    expect(
      (await reviewActionsFor(market.id)).filter(
        (row) => row.type === 'market_assigned_admin_change',
      ),
    ).toHaveLength(0);

    // Another admin, with a reason: the market as it was, its approval standing, no new version,
    // no market event — and one record with the before and after.
    const changed = await changeAssignedAdmin(market.id, second, { assignedAdminId: second.id });
    expect(changed.statusCode).toBe(200);
    expect(detail(changed)).toMatchObject({
      status: 'scheduled',
      assignedAdmin: { id: second.id, nickname: await nicknameOf(second), source: 'assigned' },
    });
    expect(await versionOf(market.id)).toBe(version);
    expect((await requestsFor(market.id)).map((row) => row.status)).toEqual(['approved']);
    expect(await eventsFor(market.id)).toEqual(events);
    const records = (await reviewActionsFor(market.id)).filter(
      (row) => row.type === 'market_assigned_admin_change',
    );
    expect(records).toMatchObject([
      {
        adminId: second.id,
        targetType: 'market',
        payload: {
          before: creator.id,
          beforeSource: 'assigned',
          after: second.id,
          reason: '휴가로 운영을 넘긴다',
        },
      },
    ]);

    // An open market's edit does not take it: the change goes with a reason.
    const open = await createMarket(t.db, { status: 'open', createdBy: creator.id });
    const edit = await patch(marketUrl(open.id), creator, { assignedAdminId: second.id });
    expectRefused(edit, 400, 'VALIDATION_ERROR', ['assignedAdminId']);
    expect(refusalMessage(edit)).toBe(ASSIGNED_ADMIN_CHANGE_WITH_REASON);
    expect((await marketRow(open.id)).assignedAdminId).toBe(creator.id);
  });

  it('changes the 담당 관리자 in review and after the end too, the review kept (#401 I-4)', async () => {
    // In REVIEW (M15-D10 '검토 중 … 담당자는 사유를 남기고 재승인 없이 바꿈'): the request stays
    // pending, the 내용 버전 and the events as they were — no review is released.
    const review = await submitted();
    const version = await versionOf(review.id);
    const events = await eventsFor(review.id);
    const requests = await requestsFor(review.id);
    expect(requests.map((row) => row.status)).toEqual(['pending']);
    const changed = await changeAssignedAdmin(review.id, second, { assignedAdminId: second.id });
    expect(changed.statusCode).toBe(200);
    expect(detail(changed)).toMatchObject({
      status: 'review',
      assignedAdmin: { id: second.id, source: 'assigned' },
    });
    expect(await versionOf(review.id)).toBe(version);
    expect(await eventsFor(review.id)).toEqual(events);
    expect(await requestsFor(review.id)).toEqual(requests);
    // The approval of the version the reviewer read goes through and keeps the change: it names
    // no 담당 관리자 of its own, since one is stored.
    const approved = await approve(review.id, third, { version });
    expect(approved.statusCode).toBe(200);
    expect(detail(approved)).toMatchObject({
      status: 'scheduled',
      assignedAdmin: { id: second.id, source: 'assigned' },
    });
    expect(
      (await reviewActionsFor(review.id)).find((row) => row.type === 'market_approve')!.payload,
    ).not.toHaveProperty('assignedAdminId');

    // An ended market (취소), for whoever handles what follows: the same change, its record.
    const cancelled = await createMarket(t.db, { status: 'cancelled', createdBy: creator.id });
    const ended = await changeAssignedAdmin(cancelled.id, second, { assignedAdminId: third.id });
    expect(ended.statusCode).toBe(200);
    expect(detail(ended)).toMatchObject({
      status: 'cancelled',
      assignedAdmin: { id: third.id, source: 'assigned' },
    });
    expect(
      (await reviewActionsFor(cancelled.id)).filter(
        (row) => row.type === 'market_assigned_admin_change',
      ),
    ).toMatchObject([{ adminId: second.id, payload: { before: creator.id, after: third.id } }]);
  });

  it('reads a pre-#401 approval as its approver; the approval fills one (M15-D40)', async () => {
    // Approved before #401, as the markets ADR-0214 opened: none stored, its last approver read —
    // no row rewritten (ADR-0222 I-3).
    const open = await createMarket(t.db, {
      status: 'open',
      createdBy: creator.id,
      legacyOpenItems: true,
      assignedAdminId: null,
    });
    const decidedAt = new Date(Date.now() - DAY_MS);
    const [request] = await t.db
      .insert(schema.approvalRequests)
      .values({
        kind: MARKET_REVIEW_APPROVAL_KIND,
        targetType: 'market',
        targetId: open.id,
        requestedBy: creator.id,
        requestReason: MARKET_REVIEW_REQUEST_REASON,
        requestedAt: new Date(decidedAt.getTime() - HOUR_MS),
      })
      .returning();
    await t.db
      .update(schema.approvalRequests)
      .set({ status: 'approved', decidedBy: third.id, decisionReason: '검수 통과', decidedAt })
      .where(eq(schema.approvalRequests.id, request!.id));
    const read = detail(await get(marketUrl(open.id)));
    expect(read.assignedAdmin).toEqual({
      id: third.id,
      nickname: await nicknameOf(third),
      source: 'approver',
      isAdmin: true,
    });
    expect(read.missingOpenItems).not.toContain('assignedAdmin');
    expect((await marketRow(open.id)).assignedAdminId).toBeNull();
    // Changed, its record says the one it replaced was the approver read.
    const changed = await changeAssignedAdmin(open.id, second, { assignedAdminId: second.id });
    expect(detail(changed).assignedAdmin).toMatchObject({ id: second.id, source: 'assigned' });
    const [record] = (await reviewActionsFor(open.id)).filter(
      (row) => row.type === 'market_assigned_admin_change',
    );
    expect(record!.payload).toMatchObject({ before: third.id, beforeSource: 'approver' });

    // A draft held to the older items (a seed's, or one from before #401) in review: none, and
    // its approval names the approving admin — stored, and in the approval's record.
    const { market: legacy } = await createMarketInReview(t.db, {
      createdBy: creator.id,
      legacyOpenItems: true,
      assignedAdminId: null,
      backgroundLinks: [],
    });
    expect(detail(await get(marketUrl(legacy.id))).assignedAdmin).toBeNull();
    const approved = await approve(legacy.id, third);
    expect(approved.statusCode).toBe(200);
    expect(detail(approved).assignedAdmin).toMatchObject({ id: third.id, source: 'assigned' });
    expect((await marketRow(legacy.id)).assignedAdminId).toBe(third.id);
    const approval = (await reviewActionsFor(legacy.id)).find(
      (row) => row.type === 'market_approve',
    );
    expect(approval!.payload).toMatchObject({ assignedAdminId: third.id });
    // One that names its own keeps it: the approval writes nothing of it.
    const own = await submitted();
    const kept = await approve(own.id, third);
    expect(detail(kept).assignedAdmin).toMatchObject({ id: creator.id, source: 'assigned' });
    expect(
      (await reviewActionsFor(own.id)).find((row) => row.type === 'market_approve')!.payload,
    ).not.toHaveProperty('assignedAdminId');
  });
});
