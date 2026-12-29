/**
 * 시드 시장 일괄 개장 (ADR-0213; ADR-0227) through the admin routes against the docker `test`
 * profile: the seed's drafts as it inserted them (ADR-0227) by state, the same for every admin —
 * 손댄 시장 (a Claude 검토 still running), a close within the margin, open items missing, eligible —
 * narrowed to a category and its sub-categories; the prepare of a chunk, one transaction per
 * market, through the single routes' own writes (the scheduled open, liquidity version 1, the
 * submission) with the batch in every record and the request's immutable payload, a skipped or
 * refused market left exactly as it was, a rerun of the chunk and a batch id another admin used;
 * the approval of a batch's reviews through the unchanged single approval: due and funded it opens,
 * short of treasury or not due yet it stays SCHEDULED with why, a request outside the batch or no
 * longer pending refuses that market alone, its preparer may approve it too (the single approval is
 * one admin's, ADR-0219), and a rerun finds it approved; a 담당 관리자 named on a seed draft stays
 * through both, the approval naming the approver on one storing none (#401, ADR-0222 I-4); and one
 * admin alone preparing and approving the seed's drafts (#405 AC2, M15-D40). Skips when TEST_* are
 * unset.
 */
import {
  clockTimestamp,
  lockMarket,
  openScheduledMarket,
  schema,
  setMarketLiquidity,
} from '@buddha/db';
import {
  completeOnboarding,
  createAdminDraftMarket,
  createCategory,
  createMarket,
  createScheduledMarket,
  createSeedDraftMarket,
  prepareMarketMakerOpening,
  setReleaseSetting,
  setSupplyCapStandards,
  TEST_PRICE_PROTECTION_TICKS,
} from '@buddha/db/test';
import {
  SEED_DISPLAY_MARKETS,
  SEED_MARKETS,
  seedDisplayMarkets,
  type SeedMarket,
} from '@buddha/db/test/seed';
import {
  LEAD_CLOSE_GAP_SETTING,
  MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING,
  MARKET_REVIEW_APPROVAL_KIND,
  MARKET_REVIEW_CHECKLIST,
  SEED_OPENING_BATCH_REVIEW,
  WARNING_REASON_REQUIRED,
  PRICE_PROTECTION_TICKS_SETTING,
  SEED_OPENING_CHUNK_MAX,
  floorToMinute,
  marketChannel,
  marketCloseJobId,
  marketOpenJobId,
  type AdminMarket,
  type AdminSeedOpening,
  type AdminSeedOpeningCandidate,
  type AdminSeedOpeningReview,
  type MarketValidationCheck,
  type SeedOpeningApproveAnswer,
  type SeedOpeningPrepareAnswer,
} from '@buddha/shared';
import { Queue } from 'bullmq';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApprovalService } from '../approvals/approval.service.js';
import { AdminGuard } from '../auth/admin.guard.js';
import { AppError } from '../common/errors/app-error.js';
import { MARKETS_QUEUE, MarketJobs } from '../jobs/market-jobs.service.js';
import { completeSemanticReview } from '../test/semantic-review.js';
import { ApprovalWarningRefusal, MarketAdminService } from './market-admin.service.js';
import { offlineProbe } from './review-evidence.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { reviewedOpen } from '../test/review-open.js';
import { hasTestInfra } from '../test/setup-env.js';
import { sleep, waitForMessages } from '../test/wait.js';

const jsonHeaders = { origin: 'http://localhost:3000', 'content-type': 'application/json' };
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** A well-formed id that names nothing. */
const NOTHING = '0b6f6a3e-2c1d-4c8e-9f0a-1b2c3d4e5f60';
const SETTINGS = {
  budgetCoin: '10000',
  maxLossCoin: '5000',
  b: 100,
  quantity: 10,
  safetyTicks: 1,
};
const SUPPLY_CAPS = { increaseQty: 20, decreaseQty: 100 };
const REASON = '시드 시장 일괄 개장';

type ErrorBody = {
  error: {
    code: string;
    message: string;
    details?: { path: (string | number)[]; message: string }[];
  };
};
type Res = { statusCode: number; json: <U>() => U };
type Page<T> = { data: T[]; meta: { nextCursor: string | null } };

const iso = (ms: number) => new Date(ms).toISOString();
/** A whole minute a week ahead: the close the seed markets here have unless a test says. */
const week = () => floorToMinute(Date.now()) + 7 * DAY_MS;

describe.skipIf(!hasTestInfra)('admin seed opening (integration)', () => {
  let t: TestApp;
  let inspector: Redis;
  let jobQueue: Queue;
  /** Creates the seed markets. */
  let creator: TestUser;
  /** Prepares them. */
  let second: TestUser;
  /** Approves them. */
  let third: TestUser;
  /** A top level with one sub-category, which the seed markets here are filed under. */
  let parent: { id: number };
  let child: { id: number; nameKo: string };
  /** Another top level: outside `parent`. */
  let other: { id: number };
  const probed: string[] = [];
  const unavailable = new Set<string>();

  beforeAll(async () => {
    t = await createTestApp({
      sourceProbe: async (url) => {
        probed.push(url);
        return !unavailable.has(url) && (await offlineProbe(url));
      },
    });
    inspector = new Redis(process.env.TEST_REDIS_URL!, { maxRetriesPerRequest: null });
    jobQueue = new Queue(MARKETS_QUEUE, { connection: inspector });
  });
  afterAll(async () => {
    await jobQueue?.close();
    await inspector?.quit();
    await t?.close();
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
    probed.length = 0;
    unavailable.clear();
    await t.reset();
    await jobQueue.obliterate({ force: true });
    creator = await makeAdmin();
    second = await makeAdmin();
    third = await makeAdmin();
    parent = await createCategory(t.db, { slug: 'seed-open-parent', nameKo: '시드 개장' });
    child = await createCategory(t.db, {
      slug: 'seed-open-child',
      nameKo: '시드 개장 세부',
      parentId: parent.id,
    });
    other = await createCategory(t.db, { slug: 'seed-open-other', nameKo: '다른 분류' });
    // The 가격 보호 폭 default the submission fills a seed market's empty one with (#119).
    await setReleaseSetting(t.db, {
      adminId: creator.id,
      key: PRICE_PROTECTION_TICKS_SETTING.key,
      status: 'test',
      value: TEST_PRICE_PROTECTION_TICKS,
    });
    // RESET·LAUNCH-CHECKLIST: the three standard caps go in before the bulk prepare too.
    await setSupplyCapStandards(t.db, { adminId: creator.id, increase: 20, decrease: 100 });
  });

  const post = (url: string, who: TestUser, payload: Record<string, unknown> = {}) =>
    t.app.inject({
      method: 'POST',
      url,
      headers: { ...jsonHeaders, cookie: who.cookie },
      payload: { expectedAccountId: who.id, ...payload },
    });
  const get = (url: string, who: TestUser) =>
    t.app.inject({ method: 'GET', url, headers: { cookie: who.cookie } });
  const data = <T>(res: Res) => res.json<{ data: T }>().data;
  const errorOf = (res: Res) => res.json<ErrorBody>().error;

  const base = '/api/v1/admin/seed-opening';
  const summary = (who: TestUser, query = '') => get(`${base}${query}`, who);
  const candidates = (who: TestUser, query: string) => get(`${base}/candidates?${query}`, who);
  const prepare = (
    who: TestUser,
    batchId: string,
    marketIds: string[],
    overrides: Record<string, unknown> = {},
  ) =>
    post(`${base}/prepare`, who, {
      batchId,
      marketIds,
      scheduledOpenAt: iso(floorToMinute(Date.now()) + HOUR_MS),
      settings: SETTINGS,
      reason: REASON,
      ...overrides,
    });
  const reviews = (who: TestUser, batchId: string, query = '') =>
    get(`${base}/batches/${batchId}/reviews${query}`, who);
  const approve = (
    who: TestUser,
    batchId: string,
    items: { marketId: string; requestId: string }[],
    overrides: Record<string, unknown> = {},
  ) =>
    post(`${base}/batches/${batchId}/approve`, who, {
      items,
      checklist: [...MARKET_REVIEW_CHECKLIST],
      reason: '일괄 검수 통과',
      ...overrides,
    });
  const publicDetail = (id: string) =>
    t.app.inject({ method: 'GET', url: `/api/v1/markets/${id}` });

  /** A seed draft (ADR-0227) by `creator` under the sub-category, with a tag. */
  const seedMarket = (overrides: Parameters<typeof createSeedDraftMarket>[1] = {}) =>
    createSeedDraftMarket(t.db, {
      createdBy: creator.id,
      categoryId: child.id,
      closeAt: new Date(week()),
      tags: ['시드'],
      ...overrides,
    });

  /** Asks for a Claude 검토 of the draft, which no worker runs here: what makes it `touched`. */
  async function askSemanticReview(marketId: string) {
    const dispatch = vi
      .spyOn(t.app.get(MarketJobs), 'enqueueSemanticReview')
      .mockResolvedValue(undefined);
    const url = `/api/v1/admin/markets/${marketId}`;
    const { review } = data<AdminMarket>(await get(url, creator));
    const asked = await post(`${url}/semantic-review`, creator, {
      version: review.contentVersion.version,
      requestId: review.pending?.requestId ?? null,
      vetted: true,
    });
    expect(asked.statusCode, asked.body).toBe(204);
    return dispatch.mock.calls.at(-1)![0];
  }

  /** Makes `admin` an editor of the market: the record a draft edit leaves (`marketEditors`). */
  async function recordEdit(marketId: string, admin: TestUser) {
    await t.db.insert(schema.adminActions).values({
      adminId: admin.id,
      type: 'market_update',
      targetType: 'market',
      targetId: marketId,
      payload: { reason: '시드 초안을 고쳤다' },
    });
  }

  /** What a skipped or refused prepare must leave exactly as it was. */
  async function snapshot(marketId: string) {
    const [row] = await t.db.select().from(schema.markets).where(eq(schema.markets.id, marketId));
    return {
      row,
      events: await t.db
        .select()
        .from(schema.marketEvents)
        .where(eq(schema.marketEvents.marketId, marketId))
        .orderBy(asc(schema.marketEvents.id)),
      actions: await t.db
        .select()
        .from(schema.adminActions)
        .where(eq(schema.adminActions.targetId, marketId))
        .orderBy(asc(schema.adminActions.createdAt), asc(schema.adminActions.type)),
      requests: await requestsFor(marketId),
      liquidity: await t.db
        .select()
        .from(schema.marketLiquidityVersions)
        .where(eq(schema.marketLiquidityVersions.marketId, marketId)),
    };
  }
  async function requestsFor(marketId: string) {
    return t.db
      .select()
      .from(schema.approvalRequests)
      .where(eq(schema.approvalRequests.targetId, marketId))
      .orderBy(asc(schema.approvalRequests.requestedAt));
  }
  async function jobIds() {
    const jobs = await jobQueue.getJobs(['delayed', 'waiting', 'active']);
    return jobs.map((job) => job.id).sort();
  }
  const actorOf = async (user: TestUser) => {
    const [profile] = await t.db
      .select({ nickname: schema.profiles.nickname })
      .from(schema.profiles)
      .where(eq(schema.profiles.userId, user.id));
    return { id: user.id, nickname: profile!.nickname };
  };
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

  /** Prepares `marketIds` as `second` and answers each one's request id, all `prepared`. */
  async function prepared(batchId: string, marketIds: string[], overrides = {}) {
    const res = await prepare(second, batchId, marketIds, overrides);
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    const answer = data<SeedOpeningPrepareAnswer>(res);
    expect(answer.results.map((result) => result.outcome)).toEqual(marketIds.map(() => 'prepared'));
    return answer.results.map((result) => ({
      marketId: result.marketId,
      requestId: result.requestId!,
    }));
  }

  it('skips reviewed warnings at preview and preparation, then rechecks late findings at batch approval', async () => {
    const draft = await seedMarket();
    const late = await seedMarket();
    const batch = randomUUID();
    const warn = async (id: string) => {
      const runId = await askSemanticReview(id);
      await completeSemanticReview(t.db, runId, ['claudeResultKnown']);
      return [{ check: 'claudeResultKnown', severity: 'warning', passed: false, details: [runId] }];
    };
    const warnings = await warn(draft.id);
    const page = (await candidates(creator, 'state=validation_warnings')).json<
      Page<AdminSeedOpeningCandidate>
    >();
    expect(page.data).toMatchObject([{ id: draft.id, state: 'validation_warnings', warnings }]);
    expect(probed).toEqual([]);
    const skipped = data<SeedOpeningPrepareAnswer>(await prepare(second, batch, [draft.id]));
    expect(skipped.results).toMatchObject([
      { outcome: 'skipped', reason: 'validation_warnings', warnings },
    ]);
    expect(await requestsFor(draft.id)).toEqual([]);
    const items = await prepared(batch, [late.id]);
    const lateWarnings = await warn(late.id);
    const refused = data<SeedOpeningApproveAnswer>(await approve(third, batch, items));
    expect(refused.results).toMatchObject([
      { outcome: 'refused', warnings: lateWarnings, error: { field: 'warningReason' } },
    ]);
    expect((await requestsFor(late.id)).map((row) => row.status)).toEqual(['pending']);
  });

  it('excludes an unsafe address from the preview without fetching it', async () => {
    const url = 'https://example.com/news?key=12';
    const draft = await seedMarket({ primarySource: { name: '기관', url } });
    const view = data<AdminSeedOpening>(await summary(creator));
    expect(view.counts).toMatchObject({ eligible: 0, validationWarnings: 1 });
    const page = (await candidates(creator, 'state=validation_warnings')).json<
      Page<AdminSeedOpeningCandidate>
    >();
    expect(page.data).toMatchObject([
      {
        id: draft.id,
        state: 'validation_warnings',
        warnings: [
          {
            check: 'sourceUnreachable',
            severity: 'warning',
            passed: false,
            details: ['primarySource'],
          },
        ],
      },
    ]);
    expect(JSON.stringify(page)).not.toContain(url);
    expect(probed).toEqual([]);
  });

  it('checks each link once per chunk, with no probes on preview or replay and no stale approval', async () => {
    const url = 'https://example.com/release';
    const primarySource = { name: '자료', url };
    const ids = [
      (await seedMarket({ primarySource })).id,
      (await seedMarket({ primarySource })).id,
    ];
    const batch = randomUUID();
    expect((await summary(creator)).statusCode).toBe(200);
    expect(probed).toEqual([]);
    unavailable.add(url);
    const skipped = data<SeedOpeningPrepareAnswer>(await prepare(second, batch, ids));
    expect(skipped.results.map((r) => r.reason)).toEqual([
      'validation_warnings',
      'validation_warnings',
    ]);
    for (const result of skipped.results) {
      expect(result.warnings).toEqual([
        {
          check: 'sourceUnreachable',
          severity: 'warning',
          passed: false,
          details: ['primarySource'],
        },
      ]);
    }
    expect(JSON.stringify(skipped)).not.toContain(url);
    expect(probed).toEqual([url]);
    unavailable.clear();
    const items = await prepared(batch, ids);
    await prepare(second, batch, ids);
    await approve(third, randomUUID(), items);
    expect(probed).toEqual([url, url]);
    unavailable.add(url);
    const refused = data<SeedOpeningApproveAnswer>(await approve(third, batch, items));
    expect(refused.results.map((r) => r.error?.field)).toEqual(['warningReason', 'warningReason']);
    expect(refused.results.map((r) => r.warnings)).toEqual(skipped.results.map((r) => r.warnings));
    expect(JSON.stringify(refused)).not.toContain(url);
    expect(probed).toEqual([url, url, url]);
    unavailable.clear();
    const approved = data<SeedOpeningApproveAnswer>(await approve(third, batch, items));
    expect(approved.results.map((r) => r.outcome)).toEqual(['scheduled', 'scheduled']);
    for (const result of approved.results) expect(result).not.toHaveProperty('warnings');
    await approve(third, batch, items);
    expect(probed).toEqual([url, url, url, url]);
  });

  it('preserves all newly failed checks and source paths on a rolled-back approval', async () => {
    const primarySource = { name: '출처', url: 'https://example.com/primary' };
    const fallback = { name: '대체', url: 'https://example.com/fallback' };
    const draft = await seedMarket({ primarySource, fallbackSources: [fallback] });
    const batch = randomUUID();
    const items = await prepared(batch, [draft.id]);
    const duplicate = await createMarket(t.db, { title: draft.title, status: 'draft' });
    unavailable.add(primarySource.url);
    unavailable.add(fallback.url);

    const refused = data<SeedOpeningApproveAnswer>(await approve(third, batch, items));
    expect(refused.results[0]?.warnings).toEqual([
      {
        check: 'sourceUnreachable',
        severity: 'warning',
        passed: false,
        details: ['primarySource', 'fallbackSources.0'],
      },
      {
        check: 'similarMarkets',
        severity: 'warning',
        passed: false,
        details: [duplicate.id],
      },
    ]);
    expect((await requestsFor(draft.id)).map((row) => row.status)).toEqual(['pending']);
  });

  it('keeps a failed check even if it has no detail identifiers', async () => {
    const draft = await seedMarket();
    const batch = randomUUID();
    const items = await prepared(batch, [draft.id]);
    const warning: MarketValidationCheck = {
      check: 'exceptionCases',
      severity: 'warning',
      passed: false,
      details: [],
    };
    vi.spyOn(t.app.get(MarketAdminService), 'approve').mockRejectedValueOnce(
      new ApprovalWarningRefusal([warning]),
    );

    const refused = data<SeedOpeningApproveAnswer>(await approve(third, batch, items));
    expect(refused.results[0]).toMatchObject({ outcome: 'refused', warnings: [warning] });
  });

  // --- the reads ------------------------------------------------------------------------------
  it('counts the seed markets by state, the same for every admin, narrowed to a category and its sub-categories', async () => {
    const eligible = await seedMarket();
    // One an admin changed since the seed (a new 내용 버전) is the single review's, and an admin's
    // own draft is never the tool's.
    const changed = await seedMarket();
    await t.db
      .update(schema.markets)
      .set({ contentVersion: 2 })
      .where(eq(schema.markets.id, changed.id));
    await createMarket(t.db, { createdBy: creator.id, categoryId: child.id, status: 'draft' });
    const touched = await seedMarket();
    await askSemanticReview(touched.id);
    // Edited by `third`: eligible for every reader all the same (the review is one admin's).
    const edited = await seedMarket();
    await recordEdit(edited.id, third);
    const closeSoon = await seedMarket({
      closeAt: new Date(floorToMinute(Date.now()) + 47 * HOUR_MS),
    });
    const missing = await seedMarket({ tags: [] });
    // The 자동 검증 (#402): an event deadline passed (an error), a 예외 칸 that says nothing of
    // postponement or missing data (a warning) — what the bulk approval could not take.
    const known = await seedMarket({ eventDeadline: new Date(Date.now() - HOUR_MS) });
    const warned = await seedMarket({ delayHandling: '경기가 취소되면 무효로 판정한다.' });
    const elsewhere = await seedMarket({ categoryId: other.id });
    // A SCHEDULED market of the review, not the seed's: never a candidate.
    await createScheduledMarket(t.db, { createdBy: creator.id, categoryId: child.id });

    const res = await summary(second, `?categoryId=${String(parent.id)}`);
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    expect(data<AdminSeedOpening>(res)).toEqual({
      minCloseLeadHours: 48,
      chunkMax: SEED_OPENING_CHUNK_MAX,
      counts: {
        eligible: 2,
        touched: 1,
        closeSoon: 1,
        openItemsMissing: 1,
        knownResult: 1,
        validationWarnings: 1,
      },
      missingItems: [{ item: 'tags', count: 1 }],
      batches: [],
    });
    // No category: every seed market; the sub-category alone: the same as its parent here.
    expect(data<AdminSeedOpening>(await summary(second)).counts.eligible).toBe(3);
    const counts = data<AdminSeedOpening>(
      await summary(second, `?categoryId=${String(child.id)}`),
    ).counts;
    expect(counts).toEqual({
      eligible: 2,
      touched: 1,
      closeSoon: 1,
      openItemsMissing: 1,
      knownResult: 1,
      validationWarnings: 1,
    });
    // No state is the reader's: the creator and the editor read the same counts.
    for (const reader of [creator, third]) {
      expect(
        data<AdminSeedOpening>(await summary(reader, `?categoryId=${String(child.id)}`)).counts,
      ).toEqual(counts);
    }

    const state = async (name: string, query = `&categoryId=${String(parent.id)}`) => {
      const page = (await candidates(second, `state=${name}${query}`)).json<
        Page<AdminSeedOpeningCandidate>
      >();
      // Sorted: the markets here close in one minute, so their order is their ids'.
      return page.data.map((candidate) => candidate.id).sort();
    };
    expect(await state('eligible')).toEqual([eligible.id, edited.id].sort());
    expect(await state('eligible', '')).toEqual([eligible.id, edited.id, elsewhere.id].sort());
    expect(await state('touched')).toEqual([touched.id]);
    expect(await state('close_soon')).toEqual([closeSoon.id]);
    expect(await state('known_result')).toEqual([known.id]);
    expect(await state('validation_warnings')).toEqual([warned.id]);
    const [shown] = (await candidates(second, 'state=open_items_missing')).json<
      Page<AdminSeedOpeningCandidate>
    >().data;
    expect(shown).toEqual({
      id: missing.id,
      slug: missing.slug,
      title: missing.title,
      categoryName: child.nameKo,
      closeAt: missing.closeAt.toISOString(),
      scheduledAnnouncementAt: null,
      createdBy: await actorOf(creator),
      state: 'open_items_missing',
      missingItems: ['tags'],
    });
  });

  it('pages the candidates by close, then id', async () => {
    const markets = [
      await seedMarket({ closeAt: new Date(week() + 2 * DAY_MS) }),
      await seedMarket({ closeAt: new Date(week()) }),
      await seedMarket({ closeAt: new Date(week() + DAY_MS) }),
    ];
    const first = (await candidates(second, 'state=eligible&limit=2')).json<
      Page<AdminSeedOpeningCandidate>
    >();
    expect(first.data.map((candidate) => candidate.id)).toEqual([markets[1]!.id, markets[2]!.id]);
    expect(first.meta.nextCursor).not.toBeNull();
    const next = (
      await candidates(
        second,
        `state=eligible&limit=2&cursor=${encodeURIComponent(first.meta.nextCursor!)}`,
      )
    ).json<Page<AdminSeedOpeningCandidate>>();
    expect(next.data.map((candidate) => candidate.id)).toEqual([markets[0]!.id]);
    expect(next.meta.nextCursor).toBeNull();
    // A state the screen does not know, and none at all.
    expect((await candidates(second, 'state=open')).statusCode).toBe(400);
    expect((await get(`${base}/candidates`, second)).statusCode).toBe(400);
  });

  // --- the prepare ----------------------------------------------------------------------------
  it('prepares a chunk: each draft scheduled, given liquidity version 1 and submitted, every record naming the batch, publishing nothing', async () => {
    const market = await seedMarket();
    const next = await seedMarket();
    const batchId = randomUUID();
    const openAt = iso(floorToMinute(Date.now()) + HOUR_MS);
    await listening(market.id, async (received) => {
      const res = await prepare(second, batchId, [market.id, next.id], {
        scheduledOpenAt: openAt,
      });
      expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
      const answer = data<SeedOpeningPrepareAnswer>(res);
      expect(answer.batchId).toBe(batchId);
      expect(answer.results).toEqual(
        [market, next].map((row, index) => ({
          marketId: row.id,
          outcome: 'prepared',
          requestId: answer.results[index]!.requestId,
          reason: null,
          missingItems: [],
          error: null,
        })),
      );
      const requestId = answer.results[0]!.requestId!;
      expect(requestId).not.toBeNull();
      const [request] = await requestsFor(market.id);
      expect(request).toMatchObject({
        id: requestId,
        kind: MARKET_REVIEW_APPROVAL_KIND,
        targetType: 'market',
        targetId: market.id,
        requestedBy: second.id,
        status: 'pending',
      });
      // The batch in the request's immutable payload, with the version the review approves and
      // the 내용 버전 submitted (#399: the seed's 1, 2 with the liquidity version) the batch's
      // approval names.
      expect(request!.payload).toEqual({
        title: market.title,
        version: 2,
        bulkBatchId: batchId,
        liquidityVersion: 1,
      });

      const after = await snapshot(market.id);
      expect(after.row).toMatchObject({
        status: 'review',
        scheduledOpenAt: new Date(openAt),
        currentLiquidityVersion: 1,
        contentVersion: 2,
        priceProtectionTicks: TEST_PRICE_PROTECTION_TICKS,
      });
      expect(
        after.events.map((event) => [event.type, event.actorId, event.fromStatus, event.toStatus]),
      ).toEqual([
        ['created', creator.id, null, 'draft'],
        ['submitted', second.id, 'draft', 'review'],
      ]);
      expect(after.events.at(-1)!.payload).toMatchObject({ approvalId: requestId });
      expect(after.row!.statusEventId).toBe(after.events.at(-1)!.id);
      // The single routes' records, all by the preparer, each with the batch.
      expect(after.actions.map((action) => action.type).sort()).toEqual([
        'market_submit',
        'market_update',
        'market_update',
      ]);
      for (const action of after.actions) {
        expect(action.adminId).toBe(second.id);
        expect(action.payload).toMatchObject({ bulkBatchId: batchId });
      }
      expect(after.liquidity).toEqual([
        expect.objectContaining({
          version: 1,
          budgetCoin: 10_000n,
          maxLossCoin: 5_000n,
          b: 100,
          quantity: 10,
          safetyTicks: 1,
          supplyIncreaseCap: 20,
          supplyDecreaseCap: 100,
          trialCap: 5,
        }),
      ]);
      // Never public, before or after: nothing is published.
      expect((await publicDetail(market.id)).statusCode).toBe(404);
      await sleep(100);
      expect(received).toEqual([]);
    });
  });

  it('displays the pinned preset and deviation on every seed review after archive (#427)', async () => {
    const create = await post('/api/v1/admin/liquidity-presets', second, {
      action: 'create',
      name: '시드 등록 기준',
      settings: {
        ...SETTINGS,
        quantity: 3,
        supplyCaps: { increaseQty: 12, decreaseQty: 54 },
        trialCap: 5,
      },
      reason: REASON,
    });
    expect(create.statusCode).toBe(200);
    const { id, version } = data<{ id: string; version: number }>(create);
    const markets = [await seedMarket(), await seedMarket()];
    const batchId = randomUUID();
    const prepared = await prepare(
      second,
      batchId,
      markets.map((m) => m.id),
      { preset: { id, version } },
    );
    expect(data<SeedOpeningPrepareAnswer>(prepared).results.map((row) => row.outcome)).toEqual([
      'prepared',
      'prepared',
    ]);
    expect(
      (
        await post('/api/v1/admin/liquidity-presets', second, {
          action: 'archive',
          id,
          version,
          reason: '검토 중 보관',
        })
      ).statusCode,
    ).toBe(200);
    const page = (await reviews(third, batchId)).json<Page<AdminSeedOpeningReview>>();
    expect(page.data).toHaveLength(2);
    for (const review of page.data)
      expect(review.liquidity).toMatchObject({
        preset: { id, version, name: '시드 등록 기준', deviated: true },
        quantity: SETTINGS.quantity,
        supplyCaps: { increaseQty: 12, decreaseQty: 54 },
        trialCap: 5,
        reason: REASON,
      });
  });

  it('records the supply caps’ standard values on each market of a chunk, and its review shows them (#411, ADR-0235)', async () => {
    const markets = [await seedMarket(), await seedMarket()];
    const batchId = randomUUID();
    const res = await prepare(
      second,
      batchId,
      markets.map((market) => market.id),
    );
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    expect(data<SeedOpeningPrepareAnswer>(res).results.map(({ outcome }) => outcome)).toEqual([
      'prepared',
      'prepared',
    ]);
    for (const market of markets) {
      const after = await snapshot(market.id);
      expect(after.liquidity).toMatchObject([
        { version: 1, supplyIncreaseCap: 20, supplyDecreaseCap: 100, trialCap: 5 },
      ]);
      expect(after.actions.map((action) => action.payload)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            liquidity: {
              beforeVersion: null,
              afterVersion: 1,
              settings: SETTINGS,
              supplyCaps: SUPPLY_CAPS,
              trialCap: 5,
            },
          }),
        ]),
      );
    }
    const page = (await reviews(third, batchId)).json<Page<AdminSeedOpeningReview>>();
    expect(page.data.map(({ liquidity }) => [liquidity.supplyCaps, liquidity.trialCap])).toEqual([
      [SUPPLY_CAPS, 5],
      [SUPPLY_CAPS, 5],
    ]);
  });

  it('leaves a market as it was while a standard cap is 미정', async () => {
    const market = await seedMarket();
    await setReleaseSetting(t.db, {
      adminId: second.id,
      key: MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING.key,
      status: 'undecided',
      value: null,
    });
    const before = await snapshot(market.id);
    const res = await prepare(second, randomUUID(), [market.id]);
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    expect(data<SeedOpeningPrepareAnswer>(res).results).toMatchObject([
      {
        outcome: 'failed',
        requestId: null,
        error: { code: 'VALIDATION_ERROR', field: 'preset', reason: 'caps_undecided' },
      },
    ]);
    expect(await snapshot(market.id)).toEqual(before);
  });

  it('skips, writing nothing, a market it may not take, and says why', async () => {
    const reviewed = await createScheduledMarket(t.db, {
      createdBy: creator.id,
      categoryId: child.id,
    });
    const touched = await seedMarket();
    await askSemanticReview(touched.id);
    // A seed draft changed since the seed (a new 내용 버전): the single review's, not the tool's.
    const changed = await seedMarket();
    await t.db
      .update(schema.markets)
      .set({ contentVersion: 2 })
      .where(eq(schema.markets.id, changed.id));
    const closeSoon = await seedMarket({
      closeAt: new Date(floorToMinute(Date.now()) + 48 * HOUR_MS + 30 * MINUTE_MS),
    });
    const missing = await seedMarket({ tags: [] });
    // The 자동 검증 (#402, ADR-0224 결정 6(a)): an event deadline passed, one half an hour ahead —
    // before the scheduled open an hour ahead — and a 예외 칸 that misses two of its three cases.
    const known = await seedMarket({ eventDeadline: new Date(Date.now() - HOUR_MS) });
    const beforeOpen = await seedMarket({
      eventDeadline: new Date(floorToMinute(Date.now()) + 30 * MINUTE_MS),
    });
    const warned = await seedMarket({ delayHandling: '경기가 취소되면 무효로 판정한다.' });
    const ids = [
      reviewed.market.id,
      touched.id,
      changed.id,
      closeSoon.id,
      missing.id,
      known.id,
      beforeOpen.id,
      warned.id,
    ];
    const before = await Promise.all(ids.map((id) => snapshot(id)));
    const runs = () => t.db.select().from(schema.marketValidationRuns);
    const runsBefore = await runs();

    // The scheduled open an hour ahead: a close 48½ hours from now is within the margin of it.
    const res = await prepare(second, randomUUID(), [NOTHING, ...ids]);
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    expect(
      data<SeedOpeningPrepareAnswer>(res).results.map((result) => [
        result.outcome,
        result.reason,
        result.missingItems,
        result.requestId,
      ]),
    ).toEqual([
      ['skipped', 'not_found', [], null],
      ['skipped', 'not_seed_draft', [], null],
      ['skipped', 'touched', [], null],
      ['skipped', 'not_seed_draft', [], null],
      ['skipped', 'close_soon', [], null],
      ['skipped', 'open_items_missing', ['tags'], null],
      ['skipped', 'known_result', [], null],
      ['skipped', 'known_result', [], null],
      ['skipped', 'validation_warnings', [], null],
    ]);
    expect(await Promise.all(ids.map((id) => snapshot(id)))).toEqual(before);
    expect(await jobIds()).toEqual([]);
    // Nothing submitted, so no 자동 검증 run stored either.
    expect(await runs()).toEqual(runsBefore);
    // The half-hour deadline is ahead of the preview clock but before the close with no
    // announcement. It now needs individual review.
    const shown = await candidates(second, `state=eligible&categoryId=${String(parent.id)}`);
    expect(shown.json<Page<AdminSeedOpeningCandidate>>().data.map((row) => row.id)).toEqual([
      closeSoon.id,
    ]);

    // Opening at once clears the hard deadline error, leaving the new warning.
    const now = await prepare(second, randomUUID(), [closeSoon.id, beforeOpen.id], {
      scheduledOpenAt: iso(floorToMinute(Date.now())),
    });
    expect(
      data<SeedOpeningPrepareAnswer>(now).results.map(({ outcome, reason }) => [outcome, reason]),
    ).toEqual([
      ['prepared', null],
      ['skipped', 'validation_warnings'],
    ]);
    expect(await snapshot(beforeOpen.id)).toEqual(before[ids.indexOf(beforeOpen.id)]);
  });

  it("takes no admin's own draft and no seed draft whose scheduled open an admin moved, but one whose category alone changed (ADR-0227 I-2)", async () => {
    // An admin's own draft as the admin create writes it — a `created` into a draft like the
    // seed's — with a seed draft's content: the status event's payload alone tells it apart
    // (`isSeedDraftEvent`: the body, no `source`).
    const own = await createAdminDraftMarket(t.db, {
      createdBy: creator.id,
      categoryId: child.id,
      closeAt: new Date(week()),
      tags: ['시드'],
      priceProtectionTicks: null,
      seedDraftExempt: true,
      backgroundLinks: [],
      yesExplanation: '',
      noExplanation: '',
      judgementAsOf: '',
      assignedAdminId: null,
    });
    // Two seed drafts PATCHed through the admin route: the scheduled open, which makes no 내용
    // 버전 (ADR-0220), and the category, which makes none either.
    const moved = await seedMarket();
    const filed = await seedMarket();
    const sibling = await createCategory(t.db, {
      slug: 'seed-open-sibling',
      nameKo: '시드 개장 다른 세부',
      parentId: parent.id,
    });
    const chosenOpen = iso(floorToMinute(Date.now()) + 3 * HOUR_MS);
    const patch = (id: string, payload: Record<string, unknown>) =>
      t.app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/markets/${id}`,
        headers: { ...jsonHeaders, cookie: creator.cookie },
        payload: { expectedAccountId: creator.id, ...payload },
      });
    for (const res of [
      await patch(moved.id, { scheduledOpenAt: chosenOpen }),
      await patch(filed.id, { categoryId: sibling.id }),
    ]) {
      expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    }
    const after = await Promise.all([moved.id, filed.id].map((id) => snapshot(id)));
    expect(after.map((market) => market.row!.contentVersion)).toEqual([1, 1]);

    const counted = data<AdminSeedOpening>(
      await summary(creator, `?categoryId=${String(parent.id)}`),
    ).counts;
    expect(counted).toMatchObject({ eligible: 1, touched: 0, openItemsMissing: 0 });
    const shown = await candidates(creator, `state=eligible&categoryId=${String(parent.id)}`);
    expect(shown.json<Page<AdminSeedOpeningCandidate>>().data.map((row) => row.id)).toEqual([
      filed.id,
    ]);

    const before = await Promise.all([own.id, moved.id].map((id) => snapshot(id)));
    const res = await prepare(creator, randomUUID(), [own.id, moved.id, filed.id]);
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    expect(
      data<SeedOpeningPrepareAnswer>(res).results.map((result) => [result.outcome, result.reason]),
    ).toEqual([
      ['skipped', 'not_seed_draft'],
      ['skipped', 'not_seed_draft'],
      ['prepared', null],
    ]);
    // Left exactly as they were: the admin's scheduled open is not the batch's.
    expect(await Promise.all([own.id, moved.id].map((id) => snapshot(id)))).toEqual(before);
    expect(before[1]!.row!.scheduledOpenAt).toEqual(new Date(chosenOpen));
  });

  it('rolls a refused step of one market back whole, and goes on with the next', async () => {
    const refused = await seedMarket();
    const next = await seedMarket();
    const before = await snapshot(refused.id);
    vi.spyOn(ApprovalService.prototype, 'request').mockRejectedValueOnce(
      new AppError('APPROVAL_NOT_ALLOWED', {
        message: 'refused for the test',
        details: [{ path: ['request'], message: 'decided' }],
      }),
    );
    const res = await prepare(second, randomUUID(), [refused.id, next.id]);
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    expect(data<SeedOpeningPrepareAnswer>(res).results).toEqual([
      {
        marketId: refused.id,
        outcome: 'failed',
        requestId: null,
        reason: null,
        missingItems: [],
        error: {
          code: 'APPROVAL_NOT_ALLOWED',
          field: 'request',
          reason: 'decided',
          missingItems: [],
        },
      },
      expect.objectContaining({ marketId: next.id, outcome: 'prepared' }),
    ]);
    // Not a half-prepared draft: the edits and the liquidity all rolled back.
    expect(await snapshot(refused.id)).toEqual(before);
  });

  it('refuses a malformed prepare, and another account on screen, before anything is written', async () => {
    const market = await seedMarket();
    const before = await snapshot(market.id);
    const ids = Array.from({ length: SEED_OPENING_CHUNK_MAX + 1 }, () => randomUUID());
    const cases: [Record<string, unknown>, string][] = [
      [{ marketIds: ids }, 'marketIds'],
      [{ marketIds: [market.id, market.id] }, 'marketIds'],
      [{ settings: { ...SETTINGS, maxLossCoin: '10001' } }, 'settings'],
      [{ reason: '   ' }, 'reason'],
      [{ batchId: 'batch-1' }, 'batchId'],
    ];
    for (const [overrides, field] of cases) {
      const res = await prepare(second, randomUUID(), [market.id], overrides);
      expect(res.statusCode, field).toBe(400);
      expect(errorOf(res).code).toBe('VALIDATION_ERROR');
      expect(errorOf(res).details?.[0]?.path[0]).toBe(field);
    }
    const foreign = await prepare(second, randomUUID(), [market.id], {
      expectedAccountId: third.id,
    });
    expect(foreign.statusCode).toBe(403);
    expect(errorOf(foreign).details).toEqual([
      { path: ['expectedAccountId'], message: 'session belongs to another account' },
    ]);
    expect(await snapshot(market.id)).toEqual(before);
  });

  // --- the approval ---------------------------------------------------------------------------
  it('approves a batch through the single approval: a due funded market opens, a short treasury and a later open wait with why', async () => {
    const batchId = randomUUID();
    const due = await seedMarket();
    const short = await seedMarket();
    const later = await seedMarket();
    const passed = iso(floorToMinute(Date.now()) - MINUTE_MS);
    const ahead = floorToMinute(Date.now()) + HOUR_MS;
    // Two chunks of one batch, each with its own scheduled open.
    const items = [
      ...(await prepared(batchId, [due.id, short.id], { scheduledOpenAt: passed })),
      ...(await prepared(batchId, [later.id], { scheduledOpenAt: iso(ahead) })),
    ];
    // The stage settings, the 운영 마켓메이커 and a treasury holding one market's budget.
    await prepareMarketMakerOpening(t.db, due.id);

    await listening(due.id, async (received) => {
      const res = await approve(third, batchId, items);
      expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
      expect(data<SeedOpeningApproveAnswer>(res)).toEqual({
        batchId,
        results: [
          { marketId: due.id, outcome: 'opened', waitReason: null, error: null },
          {
            marketId: short.id,
            outcome: 'scheduled',
            waitReason: 'treasury_insufficient',
            error: null,
          },
          { marketId: later.id, outcome: 'scheduled', waitReason: 'not_due', error: null },
        ],
      });
      // One `market:status`: OPEN with the `opened` event's key, never SCHEDULED first.
      await waitForMessages(received, 1, 'market:status of the approval that opened');
      await sleep(100);
      expect(received).toHaveLength(1);
      expect(JSON.parse(received[0]!)).toMatchObject({
        type: 'market:status',
        marketId: due.id,
        status: 'open',
        statusEventId: String((await snapshot(due.id)).row!.statusEventId),
      });
    });
    const opened = await snapshot(due.id);
    // The stored scheduled open stays: the batch approval chooses none.
    expect(opened.row).toMatchObject({
      status: 'open',
      scheduledOpenAt: new Date(passed),
      openedLiquidityVersion: 1,
    });
    // The approval opened it in its own transaction, the approving admin its opener.
    expect(opened.events.slice(-2).map((event) => [event.type, event.actorId])).toEqual([
      ['approved', third.id],
      ['opened', third.id],
    ]);
    expect(opened.events.at(-1)!.payload).toMatchObject({ source: 'approval' });
    expect(opened.events.at(-2)!.payload).toMatchObject({
      openTiming: null,
      scheduledOpenAt: passed,
    });
    // The 내용 버전 the prepare submitted, approved with its author (the seed admin who made it)
    // and what changed since the seed: the preparer's liquidity version (#399, ADR-0220).
    const record = {
      version: 2,
      authorId: creator.id,
      sinceVersion: null,
      changedItems: ['liquidity'],
      editorIds: [second.id],
    };
    expect(opened.events.at(-2)!.payload).toMatchObject(record);
    expect(opened.actions.find((action) => action.type === 'market_approve')).toMatchObject({
      adminId: third.id,
      payload: record,
    });
    // The allocation of the opened one's budget, and none for the market the treasury fell short of.
    const allocations = await t.db
      .select({
        marketId: schema.ledgerEntries.marketId,
        amountCoin: schema.ledgerEntries.amountCoin,
      })
      .from(schema.ledgerEntries)
      .where(eq(schema.ledgerEntries.type, 'BOT_ALLOCATION'));
    expect(allocations).toEqual([{ marketId: due.id, amountCoin: 10_000n }]);
    expect((await snapshot(short.id)).row).toMatchObject({ status: 'scheduled' });
    expect((await requestsFor(short.id)).map((row) => row.status)).toEqual(['approved']);
    // The close jobs the approvals registered, and the open job at the later market's open alone.
    for (const market of [due, short, later]) {
      expect(await jobQueue.getJob(marketCloseJobId(market.id, market.closeAt))).toBeDefined();
    }
    expect(await jobQueue.getJob(marketOpenJobId(later.id, new Date(ahead)))).toBeDefined();
    expect(await jobQueue.getJob(marketOpenJobId(due.id, new Date(passed)))).toBeUndefined();
    expect((await publicDetail(due.id)).statusCode).toBe(200);

    const [batch] = data<AdminSeedOpening>(await summary(second)).batches;
    expect(batch).toMatchObject({
      batchId,
      pending: 0,
      approved: 3,
      opened: 1,
      waiting: [
        { reason: 'not_due', count: 1 },
        { reason: 'treasury_insufficient', count: 1 },
      ],
    });

    // A rerun of the chunk decides nothing again.
    const again = await approve(third, batchId, items);
    expect(data<SeedOpeningApproveAnswer>(again).results.map((result) => result.outcome)).toEqual([
      'already_approved',
      'already_approved',
      'already_approved',
    ]);
    expect((await snapshot(due.id)).events).toEqual(opened.events);
  });

  it('names the approver 담당 관리자 of a seed draft storing none, and keeps one named on the draft (#401, ADR-0222 I-4)', async () => {
    const batchId = randomUUID();
    const plain = await seedMarket();
    const named = await seedMarket();
    const assignedOf = async (id: string) =>
      data<AdminMarket>(await get(`/api/v1/admin/markets/${id}`, second)).assignedAdmin;
    expect(await assignedOf(named.id)).toBeNull();
    const changed = await t.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/markets/${named.id}`,
      headers: { ...jsonHeaders, cookie: second.cookie },
      payload: { expectedAccountId: second.id, assignedAdminId: creator.id },
    });
    expect(changed.statusCode, JSON.stringify(changed.json())).toBe(200);
    // Still the tool's: the 담당 관리자 is no 내용 버전 item.
    expect((await snapshot(named.id)).row).toMatchObject({
      status: 'draft',
      contentVersion: 1,
      assignedAdminId: creator.id,
    });

    // Prepared and approved: the approval fills only the one storing none (M15-D40).
    const items = await prepared(batchId, [plain.id, named.id]);
    const res = await approve(third, batchId, items);
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    expect(data<SeedOpeningApproveAnswer>(res).results.map((result) => result.outcome)).toEqual([
      'scheduled',
      'scheduled',
    ]);
    expect(await assignedOf(plain.id)).toMatchObject({ id: third.id });
    expect(await assignedOf(named.id)).toMatchObject({ id: creator.id });
    const approval = async (id: string) =>
      (await snapshot(id)).actions.find((action) => action.type === 'market_approve')!.payload;
    expect(await approval(plain.id)).toMatchObject({ assignedAdminId: third.id });
    expect(await approval(named.id)).not.toHaveProperty('assignedAdminId');
  });

  it('lets one admin alone prepare and approve seed drafts: each SCHEDULED by its own approved review, naming that admin 담당 관리자 (#405 AC2, ADR-0227)', async () => {
    // The only admin left: the other two lose the role, so nobody else could approve.
    for (const other of [second, third]) {
      await t.db
        .update(schema.profiles)
        .set({ role: 'user' })
        .where(eq(schema.profiles.userId, other.id));
      await t.app.get(AdminGuard).invalidate(other.id);
    }
    const drafts = [await seedMarket(), await seedMarket(), await seedMarket()];
    const ids = drafts.map((draft) => draft.id);
    // A draft is no member's (N07 §1, M15-D15).
    for (const id of ids) expect((await publicDetail(id)).statusCode).toBe(404);
    expect(
      data<AdminSeedOpening>(await summary(creator, `?categoryId=${String(parent.id)}`)).counts,
    ).toMatchObject({ eligible: 3 });

    const batchId = randomUUID();
    const openAt = iso(floorToMinute(Date.now()) + HOUR_MS);
    // What a viewer of the first draft is told, through the prepare and the approval below.
    const subscriber = new Redis(process.env.TEST_REDIS_URL!, { maxRetriesPerRequest: 1 });
    const received: string[] = [];
    subscriber.on('message', (_channel, message) => received.push(message));
    await subscriber.subscribe(marketChannel(ids[0]!));
    const res = await prepare(creator, batchId, ids, { scheduledOpenAt: openAt });
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    expect(data<SeedOpeningPrepareAnswer>(res).results.map((result) => result.outcome)).toEqual([
      'prepared',
      'prepared',
      'prepared',
    ]);
    for (const id of ids) {
      const after = await snapshot(id);
      expect(after.row).toMatchObject({
        status: 'review',
        scheduledOpenAt: new Date(openAt),
        currentLiquidityVersion: 1,
        contentVersion: 2,
        assignedAdminId: null,
      });
      expect(
        after.events.map((event) => [event.type, event.actorId, event.fromStatus, event.toStatus]),
      ).toEqual([
        ['created', creator.id, null, 'draft'],
        ['submitted', creator.id, 'draft', 'review'],
      ]);
      expect(after.actions.map((action) => action.type).sort()).toEqual([
        'market_submit',
        'market_update',
        'market_update',
      ]);
      for (const action of after.actions) {
        expect(action.payload).toMatchObject({ bulkBatchId: batchId });
      }
    }

    // The same admin reads the batch's reviews and approves them.
    const page = (await reviews(creator, batchId)).json<Page<AdminSeedOpeningReview>>();
    const items = page.data.map((review) => ({
      marketId: review.marketId,
      requestId: review.requestId,
    }));
    expect(items.map((item) => item.marketId).sort()).toEqual([...ids].sort());
    const approved = await approve(creator, batchId, items);
    expect(approved.statusCode, JSON.stringify(approved.json())).toBe(200);
    expect(
      data<SeedOpeningApproveAnswer>(approved).results.map((result) => [
        result.outcome,
        result.waitReason,
      ]),
    ).toEqual(items.map(() => ['scheduled', 'not_due']));
    for (const id of ids) {
      const after = await snapshot(id);
      expect(after.row).toMatchObject({ status: 'scheduled', assignedAdminId: creator.id });
      // Its own review, requested and decided by the admin who made it (ADR-0219, M15-D40).
      expect(
        after.requests.map((row) => [row.kind, row.status, row.requestedBy, row.decidedBy]),
      ).toEqual([[MARKET_REVIEW_APPROVAL_KIND, 'approved', creator.id, creator.id]]);
      expect(after.events.at(-1)).toMatchObject({
        type: 'approved',
        actorId: creator.id,
        fromStatus: 'review',
        toStatus: 'scheduled',
      });
      expect(after.actions.filter((action) => action.type === 'market_approve')).toEqual([
        expect.objectContaining({
          adminId: creator.id,
          payload: expect.objectContaining({ assignedAdminId: creator.id }) as unknown,
        }),
      ]);
      // Public as 개장 예정 by its review, its open job at the scheduled open.
      expect((await publicDetail(id)).statusCode).toBe(200);
      expect(await jobQueue.getJob(marketOpenJobId(id, new Date(openAt)))).toBeDefined();
    }
    // A draft was never public, so its prepare published nothing (ADR-0227 결정 5, I-5): the first
    // `market:status` a viewer gets is the approval's, into SCHEDULED.
    try {
      await waitForMessages(received, 1, 'market:status of the approval');
      expect(JSON.parse(received[0]!)).toMatchObject({
        type: 'market:status',
        marketId: ids[0],
        status: 'scheduled',
      });
    } finally {
      await subscriber.quit();
    }
  });

  it('takes the drafts the seed itself inserts from its own lists: one admin alone prepares and approves them, each SCHEDULED by its own review (#405 AC2, ADR-0227)', async () => {
    // The only admin left, as above.
    for (const other of [second, third]) {
      await t.db
        .update(schema.profiles)
        .set({ role: 'user' })
        .where(eq(schema.profiles.userId, other.id));
      await t.app.get(AdminGuard).invalidate(other.id);
    }
    // Every category the two lists name, top-level with no sub-category (the seed files a market
    // under such a category, by its slug — ADR-0231's five), then both lists through the seed's
    // own draft insert (`seedDisplayMarkets`, the rows `seedMarkets` writes too): the rows, sources
    // and tags a new database or a reset gets, with the rewritten texts (ADR-0227 결정 7). Their
    // closes are absolute and pass with the calendar (Q-M3-4), so every instant of every entry
    // moves by one offset that puts the earliest close three days out: each entry is the tool's,
    // whatever day this runs, its times in the seed's own order.
    const seeds = [...SEED_MARKETS, ...SEED_DISPLAY_MARKETS];
    const homes: { id: number; slug: string }[] = [];
    for (const slug of new Set(seeds.map((seed) => seed.category))) {
      homes.push(await createCategory(t.db, { slug, nameKo: `시드 ${slug}` }));
    }
    const earliest = Math.min(...seeds.map((seed) => Date.parse(seed.closeAt)));
    const delta = (await clockTimestamp(t.db)).getTime() + 3 * DAY_MS - earliest;
    const move = (instant: string) => new Date(Date.parse(instant) + delta).toISOString();
    const lists: SeedMarket[] = seeds.map((seed) => ({
      ...seed,
      closeAt: move(seed.closeAt),
      eventDeadline: move(seed.eventDeadline),
      scheduledAnnouncementAt:
        seed.scheduledAnnouncementAt === null ? null : move(seed.scheduledAnnouncementAt),
      scheduledJudgementAt: move(seed.scheduledJudgementAt),
    }));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const seeded = await seedDisplayMarkets(t.db, creator.id, lists);
    // The 선행 마감 gap entered, at the design's 60 minutes (ADR-0093 result 3): while it is 미정 a
    // market with an announcement cannot be submitted (LEAD_CLOSE_GAP_UNDECIDED), seed or not.
    await setReleaseSetting(t.db, {
      adminId: creator.id,
      key: LEAD_CLOSE_GAP_SETTING.key,
      status: 'test',
      value: 60,
    });
    expect(seeded).toEqual({
      inserted: lists.length,
      existed: 0,
      closeSoon: 0,
      noCategory: 0,
      inUse: 0,
    });
    // AC1 '회원 목록에 없다' through the member list itself, not only its status set: under the lists'
    // own categories neither every public status nor the 개장 예정 section's query (the home's,
    // ADR-0210) returns one of them, and none of them comes back by id or by its own route.
    const memberList = async (query: string) => {
      const res = await t.app.inject({ method: 'GET', url: `/api/v1/markets?${query}` });
      expect(res.statusCode, res.body).toBe(200);
      return res.json<Page<{ id: string }>>().data;
    };
    for (const home of homes) {
      expect(await memberList(`status=all&category=${home.slug}`)).toEqual([]);
      expect(await memberList(`status=scheduled&sort=closing&category=${home.slug}`)).toEqual([]);
    }
    const seededIds = (
      await t.db
        .select({ id: schema.markets.id })
        .from(schema.markets)
        .where(
          inArray(
            schema.markets.slug,
            lists.map((seed) => seed.slug),
          ),
        )
    ).map((row) => row.id);
    expect(seededIds).toHaveLength(lists.length);
    expect(
      await memberList(
        seededIds
          .slice(0, 50)
          .map((id) => `ids=${id}`)
          .join('&'),
      ),
    ).toEqual([]);
    expect((await publicDetail(seededIds[0]!)).statusCode).toBe(404);

    // Every seed draft is the tool's and none is held back by what it is: each one eligible — no
    // close too soon, no open item missing, no date showing the result known and no 자동 검증
    // warning (the bulk approval takes no 경고 무시 사유, ADR-0224 I-7).
    const counts: AdminSeedOpening['counts'] = {
      eligible: 0,
      touched: 0,
      closeSoon: 0,
      openItemsMissing: 0,
      knownResult: 0,
      validationWarnings: 0,
    };
    for (const home of homes) {
      const own = data<AdminSeedOpening>(
        await summary(creator, `?categoryId=${String(home.id)}`),
      ).counts;
      for (const key of Object.keys(counts) as (keyof typeof counts)[]) counts[key] += own[key];
    }
    expect(counts).toEqual({
      eligible: lists.length,
      touched: 0,
      closeSoon: 0,
      openItemsMissing: 0,
      knownResult: 0,
      validationWarnings: 0,
    });
    const eligible: string[] = [];
    let cursor: string | null = null;
    for (const home of homes) {
      do {
        const query: string = `state=eligible&limit=100&categoryId=${String(home.id)}`;
        const page: Page<AdminSeedOpeningCandidate> = (
          await candidates(creator, cursor === null ? query : `${query}&cursor=${cursor}`)
        ).json<Page<AdminSeedOpeningCandidate>>();
        eligible.push(...page.data.map((row) => row.id));
        cursor = page.meta.nextCursor;
      } while (cursor !== null);
    }
    expect(eligible).toHaveLength(counts.eligible);

    // Every one of them prepared and approved by that admin, a chunk at a time under one batch, as
    // the screen runs it (ADR-0213).
    const chunks = (list: readonly string[]) =>
      Array.from({ length: Math.ceil(list.length / SEED_OPENING_CHUNK_MAX) }, (_, index) =>
        list.slice(index * SEED_OPENING_CHUNK_MAX, (index + 1) * SEED_OPENING_CHUNK_MAX),
      );
    const batchId = randomUUID();
    const openAt = iso(floorToMinute(Date.now()) + HOUR_MS);
    for (const chunk of chunks(eligible)) {
      const res = await prepare(creator, batchId, chunk, { scheduledOpenAt: openAt });
      expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
      expect(data<SeedOpeningPrepareAnswer>(res).results).toEqual(
        chunk.map(
          (marketId) => expect.objectContaining({ marketId, outcome: 'prepared' }) as unknown,
        ),
      );
    }
    const items: { marketId: string; requestId: string }[] = [];
    cursor = null;
    do {
      const query: string = cursor === null ? '?limit=100' : `?limit=100&cursor=${cursor}`;
      const page: Page<AdminSeedOpeningReview> = (await reviews(creator, batchId, query)).json<
        Page<AdminSeedOpeningReview>
      >();
      items.push(...page.data.map(({ marketId, requestId }) => ({ marketId, requestId })));
      cursor = page.meta.nextCursor;
    } while (cursor !== null);
    expect(items.map((item) => item.marketId).sort()).toEqual([...eligible].sort());
    for (const chunk of chunks(items.map((item) => item.marketId))) {
      const sent = items.filter((item) => chunk.includes(item.marketId));
      const approved = await approve(creator, batchId, sent);
      expect(approved.statusCode, JSON.stringify(approved.json())).toBe(200);
      expect(
        data<SeedOpeningApproveAnswer>(approved).results.map((result) => [
          result.outcome,
          result.waitReason,
        ]),
      ).toEqual(sent.map(() => ['scheduled', 'not_due']));
    }
    // Each SCHEDULED by its own review, requested and decided by that admin, who is its 담당
    // 관리자; the two lists both among them.
    const rows = await t.db
      .select({
        id: schema.markets.id,
        slug: schema.markets.slug,
        status: schema.markets.status,
        scheduledOpenAt: schema.markets.scheduledOpenAt,
        assignedAdminId: schema.markets.assignedAdminId,
      })
      .from(schema.markets)
      .where(inArray(schema.markets.id, eligible));
    expect(rows).toHaveLength(eligible.length);
    for (const row of rows) {
      expect(row, row.slug).toMatchObject({
        status: 'scheduled',
        scheduledOpenAt: new Date(openAt),
        assignedAdminId: creator.id,
      });
    }
    const slugs = new Set(rows.map((row) => row.slug));
    expect(SEED_MARKETS.some((seed) => slugs.has(seed.slug))).toBe(true);
    expect(SEED_DISPLAY_MARKETS.some((seed) => slugs.has(seed.slug))).toBe(true);
    const requests = await t.db
      .select({
        targetId: schema.approvalRequests.targetId,
        kind: schema.approvalRequests.kind,
        status: schema.approvalRequests.status,
        requestedBy: schema.approvalRequests.requestedBy,
        decidedBy: schema.approvalRequests.decidedBy,
      })
      .from(schema.approvalRequests)
      .where(inArray(schema.approvalRequests.targetId, eligible));
    expect(requests).toHaveLength(eligible.length);
    expect(new Set(requests.map((row) => row.targetId)).size).toBe(eligible.length);
    for (const row of requests) {
      expect(row).toMatchObject({
        kind: MARKET_REVIEW_APPROVAL_KIND,
        status: 'approved',
        requestedBy: creator.id,
        decidedBy: creator.id,
      });
    }
    const approvals = await t.db
      .select({ targetId: schema.adminActions.targetId, adminId: schema.adminActions.adminId })
      .from(schema.adminActions)
      .where(
        and(
          eq(schema.adminActions.type, 'market_approve'),
          inArray(schema.adminActions.targetId, eligible),
        ),
      );
    expect(approvals.map((row) => row.targetId).sort()).toEqual([...eligible].sort());
    expect(new Set(approvals.map((row) => row.adminId))).toEqual(new Set([creator.id]));
    // Public as 개장 예정 by its review: the queries that returned none above now return them.
    expect((await publicDetail(eligible[0]!)).statusCode).toBe(200);
    expect(
      (await memberList(`status=scheduled&sort=closing&limit=100&category=${homes[0]!.slug}`))
        .length,
    ).toBeGreaterThan(0);
  }, 180_000);

  it('refuses a request outside the batch or no longer pending, and decides the rest, by its preparer too', async () => {
    const batchId = randomUUID();
    const kept = await seedMarket();
    const stale = await seedMarket();
    const [keptItem, staleItem] = await prepared(batchId, [kept.id, stale.id]);
    // The preparer sends one back (retracting its request) and submits it again alone.
    expect(
      (await post(`/api/v1/admin/markets/${stale.id}/revert`, second, { reason: '다시 본다' }))
        .statusCode,
    ).toBe(200);
    expect((await post(`/api/v1/admin/markets/${stale.id}/submit`, second)).statusCode).toBe(200);
    const resubmitted = (await requestsFor(stale.id)).find((row) => row.status === 'pending')!;
    const notDecided = async () =>
      expect(
        [...(await requestsFor(kept.id)), ...(await requestsFor(stale.id))].map(
          (row) => row.status,
        ),
      ).toEqual(['pending', 'retracted', 'pending']);

    const refusal = (field: string, reason: string, code = 'APPROVAL_NOT_ALLOWED') => ({
      outcome: 'refused',
      waitReason: null,
      error: { code, field, reason, missingItems: [] },
    });
    // Outside the batch: a request of no batch, a request of another market, one that is nothing,
    // and the batch's own under another batch's id.
    const outside = await approve(third, batchId, [
      { marketId: stale.id, requestId: resubmitted.id },
      { marketId: kept.id, requestId: staleItem!.requestId },
    ]);
    expect(data<SeedOpeningApproveAnswer>(outside).results).toEqual([
      { marketId: stale.id, ...refusal('requestId', 'not_in_batch', 'VALIDATION_ERROR') },
      { marketId: kept.id, ...refusal('requestId', 'not_in_batch', 'VALIDATION_ERROR') },
    ]);
    const nothing = await approve(third, randomUUID(), [
      keptItem!,
      { marketId: stale.id, requestId: NOTHING },
    ]);
    expect(
      data<SeedOpeningApproveAnswer>(nothing).results.map((result) => result.error?.reason),
    ).toEqual(['not_in_batch', 'not_in_batch']);
    await notDecided();
    // The batch's retracted request is stale, and the kept one is decided beside it — by the
    // preparer, its editor and submitter: the single approval is one admin's (ADR-0219), and the
    // bulk approval adds no rule of its own (ADR-0213).
    const res = await approve(second, batchId, [staleItem!, keptItem!]);
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    expect(data<SeedOpeningApproveAnswer>(res).results).toEqual([
      { marketId: stale.id, ...refusal('request', 'retracted') },
      { marketId: kept.id, outcome: 'scheduled', waitReason: 'not_due', error: null },
    ]);
    expect(
      (await requestsFor(kept.id)).map((row) => [row.status, row.requestedBy, row.decidedBy]),
    ).toEqual([['approved', second.id, second.id]]);
    expect((await requestsFor(stale.id)).map((row) => row.status)).toEqual([
      'retracted',
      'pending',
    ]);
  });

  it('refuses a market edited and submitted again since its prepare on `version`, as the single approval does (#399, ADR-0220)', async () => {
    const batchId = randomUUID();
    const market = await seedMarket();
    const [item] = await prepared(batchId, [market.id]);
    // The preparer sends it back, changes its NO condition (a new 내용 버전) and submits it again.
    const url = `/api/v1/admin/markets/${market.id}`;
    expect((await post(`${url}/revert`, second, { reason: '다시 본다' })).statusCode).toBe(200);
    const edited = await t.app.inject({
      method: 'PATCH',
      url,
      headers: { ...jsonHeaders, cookie: second.cookie },
      payload: { expectedAccountId: second.id, noCondition: '고친 NO 조건' },
    });
    expect(edited.statusCode, edited.body).toBe(200);
    expect((await post(`${url}/submit`, second)).statusCode).toBe(200);

    // The batch's approval names the version its request recorded: not the latest any more.
    const res = await approve(third, batchId, [item!]);
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    expect(data<SeedOpeningApproveAnswer>(res).results).toEqual([
      {
        marketId: market.id,
        outcome: 'refused',
        waitReason: null,
        error: {
          code: 'VALIDATION_ERROR',
          field: 'version',
          reason: 'not the latest version',
          missingItems: [],
        },
      },
    ]);
    expect((await requestsFor(market.id)).map((row) => row.status)).toEqual([
      'retracted',
      'pending',
    ]);
  });

  it('keeps the liquidity version and the scheduled open a prepare pinned while its market is in review, and opens it on the single approval (#404, ADR-0226 I-9)', async () => {
    const batchId = randomUUID();
    const market = await seedMarket();
    const [item] = await prepared(batchId, [market.id]);
    const url = `/api/v1/admin/markets/${market.id}`;
    const patch = (payload: Record<string, unknown>) =>
      t.app.inject({
        method: 'PATCH',
        url,
        headers: { ...jsonHeaders, cookie: third.cookie },
        payload: { expectedAccountId: third.id, ...payload },
      });
    const row = async () =>
      (await t.db.select().from(schema.markets).where(eq(schema.markets.id, market.id)))[0]!;
    const prepared1 = await row();
    expect(prepared1).toMatchObject({ status: 'review', currentLiquidityVersion: 1 });

    // The request pins liquidity version 1 (the open's allocation checks it): no other is taken.
    const budget = await post(`${url}/liquidity-settings`, third, {
      baseVersion: 1,
      reason: '예산을 늘린다',
      settings: { ...SETTINGS, budgetCoin: '20000' },
    });
    expect(budget.statusCode, budget.body).toBe(400);
    expect(errorOf(budget).details).toEqual([
      { path: ['status'], message: SEED_OPENING_BATCH_REVIEW },
    ]);
    // The bulk approval opens it at the scheduled open the prepare checked: it stays.
    for (const scheduledOpenAt of [iso(floorToMinute(Date.now()) + 2 * HOUR_MS), null]) {
      const moved = await patch({ scheduledOpenAt });
      expect(moved.statusCode, moved.body).toBe(400);
      expect(errorOf(moved).details).toEqual([
        { path: ['scheduledOpenAt'], message: SEED_OPENING_BATCH_REVIEW },
      ]);
    }
    expect(await row()).toEqual(prepared1);

    // Any other item changes as in any market in review: the next 내용 버전, the request as it is.
    const edited = await patch({ noCondition: '고친 NO 조건', reason: 'NO 조건을 바로잡는다' });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(await row()).toMatchObject({
      status: 'review',
      contentVersion: prepared1.contentVersion + 1,
      currentLiquidityVersion: 1,
      scheduledOpenAt: prepared1.scheduledOpenAt,
    });
    expect((await requestsFor(market.id)).map((request) => request.id)).toContain(item!.requestId);

    // A version the API never takes, written past it (the database admits REVIEW):
    // the single approval refuses the request whose pin fell behind, before anything is decided.
    const reason = '시험: API를 거치지 않은 버전';
    const stray = await t.db.transaction(async (tx) => {
      const version = await setMarketLiquidity(tx, {
        marketId: market.id,
        actorId: third.id,
        settings: { ...SETTINGS, budgetCoin: 20000n, maxLossCoin: 5000n },
        baseVersion: 1,
        reason,
      });
      await tx.insert(schema.adminActions).values({
        adminId: third.id,
        type: 'market_update',
        targetType: 'market',
        targetId: market.id,
        payload: {
          reason,
          newContentVersion: {
            version: prepared1.contentVersion + 2,
            changedItems: ['liquidity'],
          },
        },
      });
      return version;
    });
    const single = async (version: number) =>
      post(`${url}/approve`, third, {
        requestId: item!.requestId,
        version,
        checklist: [...MARKET_REVIEW_CHECKLIST],
        reason: '하나씩 검수 통과',
        openTiming: 'immediate',
        expectedScheduledOpenAt: (await row()).scheduledOpenAt!.toISOString(),
      });
    const refused = await single((await row()).contentVersion);
    expect(refused.statusCode, refused.body).toBe(400);
    expect(errorOf(refused).details).toEqual([
      { path: ['requestId'], message: SEED_OPENING_BATCH_REVIEW },
    ]);
    expect((await row()).status).toBe('review');
    expect(
      (await requestsFor(market.id)).find((request) => request.id === item!.requestId)?.status,
    ).toBe('pending');

    // Sent back and submitted one by one, its request pins nothing: the approval checks the
    // version current then, and the worker's open allocates it.
    expect(stray.version).toBe(2);
    expect((await post(`${url}/revert`, second, { reason: '다시 본다' })).statusCode).toBe(200);
    const resubmitted = await post(`${url}/submit`, second);
    expect(resubmitted.statusCode, resubmitted.body).toBe(200);
    const pending = (await requestsFor(market.id)).find((request) => request.status === 'pending')!;
    expect(pending.payload).not.toHaveProperty('liquidityVersion');
    const ok = await post(`${url}/approve`, third, {
      requestId: pending.id,
      version: (await row()).contentVersion,
      checklist: [...MARKET_REVIEW_CHECKLIST],
      reason: '하나씩 검수 통과',
      openTiming: 'immediate',
      expectedScheduledOpenAt: (await row()).scheduledOpenAt!.toISOString(),
    });
    expect(ok.statusCode, ok.body).toBe(200);
    await prepareMarketMakerOpening(t.db, market.id);
    const opened = await t.db.transaction(async (tx) => {
      await lockMarket(tx, market.id);
      const [current] = await tx
        .select()
        .from(schema.markets)
        .where(eq(schema.markets.id, market.id))
        .for('update');
      return openScheduledMarket(tx, {
        market: current!,
        now: await clockTimestamp(tx),
        actorId: null,
        source: 'job',
      });
    });
    expect(opened.opened).toBe(true);
    expect(await row()).toMatchObject({ status: 'open', openedLiquidityVersion: 2 });
  });

  it('names every open item a market misses since its prepare, as the single approval does', async () => {
    const batchId = randomUUID();
    const market = await seedMarket();
    const items = await prepared(batchId, [market.id]);
    // Since the prepare its sub-category was hidden and its tags taken off (as no admin write
    // can do to a market in review; the approval checks again what the submission checked).
    await t.db
      .update(schema.categories)
      .set({ isActive: false })
      .where(eq(schema.categories.id, child.id));
    await t.db.delete(schema.marketTags).where(eq(schema.marketTags.marketId, market.id));

    const res = await approve(third, batchId, items);
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    expect(data<SeedOpeningApproveAnswer>(res).results).toEqual([
      {
        marketId: market.id,
        outcome: 'refused',
        waitReason: null,
        error: {
          code: 'OPEN_ITEMS_MISSING',
          field: 'category',
          reason: 'inactive',
          missingItems: ['category', 'tags'],
        },
      },
    ]);
    expect((await requestsFor(market.id)).map((row) => row.status)).toEqual(['pending']);
  });

  it('checks each market again at the bulk approval and leaves one it warns on, or finds an error in, in review for its own approval (#402)', async () => {
    const batchId = randomUUID();
    const warned = await seedMarket();
    const known = await seedMarket();
    const clean = await seedMarket();
    const items = await prepared(batchId, [warned.id, known.id, clean.id]);
    // The prepare stored each submission's run: it takes no market the 자동 검증 faults.
    const results = await t.db
      .select({
        marketId: schema.marketValidationRuns.marketId,
        result: schema.marketValidationRuns.result,
      })
      .from(schema.marketValidationRuns);
    expect(Object.fromEntries(results.map((row) => [row.marketId, row.result]))).toEqual({
      [warned.id]: 'passed',
      [known.id]: 'passed',
      [clean.id]: 'passed',
    });
    // Since then the event deadline passed, and the version under review fails all three text
    // checks: set by hand, at the version the request names (an admin's edit in review would make
    // the next one, which the bulk approval refuses on `version`). A stored run is a record,
    // never a gate (ADR-0224 결정 2): the approval checks the version it approves again.
    await t.db
      .update(schema.markets)
      .set({
        title: '기준금리가 3%를 넘을까?',
        yesCondition: '사건 기한까지 기준금리가 3% 이상이면 YES.',
        description: '한국은행이 기준금리를 정한다.',
        delayHandling: '회의가 취소되면 무효로 판정한다.',
      })
      .where(eq(schema.markets.id, warned.id));
    await t.db
      .update(schema.markets)
      .set({ eventDeadline: new Date(Date.now() - HOUR_MS) })
      .where(eq(schema.markets.id, known.id));

    // The bulk approval sends no 경고 무시 사유 (ADR-0224 decision 6, I-7).
    const res = await approve(third, batchId, items);
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    const answer = data<SeedOpeningApproveAnswer>(res).results;
    expect(answer.map((result) => [result.marketId, result.outcome, result.error])).toEqual([
      [
        warned.id,
        'refused',
        {
          code: 'VALIDATION_ERROR',
          field: 'warningReason',
          reason: WARNING_REASON_REQUIRED,
          missingItems: [],
        },
      ],
      [
        known.id,
        'refused',
        {
          code: 'MARKET_VALIDATION_FAILED',
          field: 'knownResultByDate',
          reason: 'eventDeadline',
          missingItems: [],
        },
      ],
      [clean.id, expect.stringMatching(/^(opened|scheduled)$/), null],
    ]);
    expect(answer[0]?.warnings).toEqual([
      {
        check: 'titleComparison',
        severity: 'warning',
        passed: false,
        details: ['title:over', 'yesCondition:atLeast'],
      },
      {
        check: 'exceptionCases',
        severity: 'warning',
        passed: false,
        details: ['postpone', 'unpublished'],
      },
      { check: 'backgroundSentences', severity: 'warning', passed: false, details: ['1'] },
    ]);
    for (const id of [warned.id, known.id]) {
      expect((await requestsFor(id)).map((row) => row.status)).toEqual(['pending']);
    }
    // The single approval takes the warned one with a reason.
    const [current] = await t.db
      .select()
      .from(schema.markets)
      .where(eq(schema.markets.id, warned.id));
    const single = await post(`/api/v1/admin/markets/${warned.id}/approve`, third, {
      requestId: items[0]!.requestId,
      version: current!.contentVersion,
      ...reviewedOpen(current!.scheduledOpenAt),
      checklist: [...MARKET_REVIEW_CHECKLIST],
      reason: '하나씩 검수 통과',
      warningReason: '이전 작성 기준으로 만든 문안을 검토했습니다.',
    });
    expect(single.statusCode, single.body).toBe(200);
  });

  it('answers a market an overlapping approve of the same chunk decided as already approved, never refused', async () => {
    const batchId = randomUUID();
    const due = await seedMarket();
    const later = [await seedMarket(), await seedMarket()];
    const items = [
      ...(await prepared(batchId, [due.id], {
        scheduledOpenAt: iso(floorToMinute(Date.now()) - MINUTE_MS),
      })),
      ...(await prepared(
        batchId,
        later.map((market) => market.id),
      )),
    ];
    await prepareMarketMakerOpening(t.db, due.id);
    // The race made sure of: both requests read the first market's request while it is pending,
    // and only then go to the single approval, where one decides it under the market's lock and
    // the other finds the market no longer in review (VALIDATION_ERROR on `status`).
    const markets = t.app.get(MarketAdminService);
    const single = markets.approve.bind(markets);
    let arrived = 0;
    let release!: () => void;
    const both = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(markets, 'approve').mockImplementation(async (...args) => {
      arrived += 1;
      if (arrived === 2) release();
      await both;
      return single(...args);
    });

    const answers = await Promise.all([
      approve(third, batchId, items),
      approve(third, batchId, items),
    ]);
    for (const res of answers) expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    const [first, second] = answers.map((res) => data<SeedOpeningApproveAnswer>(res).results);
    expect(arrived).toBeGreaterThanOrEqual(2);
    // Each market decided once, by one of the two, and the other's answer is already_approved.
    const outcomes = items.map((item, index) =>
      [first![index]!, second![index]!]
        .map((result) => {
          expect(result).toMatchObject({ marketId: item.marketId, error: null });
          return result.outcome;
        })
        .sort(),
    );
    expect(outcomes).toEqual([
      ['already_approved', 'opened'],
      ['already_approved', 'scheduled'],
      ['already_approved', 'scheduled'],
    ]);
    for (const { marketId } of items) {
      expect((await requestsFor(marketId)).map((row) => row.status)).toEqual(['approved']);
      expect(
        (await snapshot(marketId)).actions.filter((action) => action.type === 'market_approve'),
      ).toHaveLength(1);
    }
  });

  it('refuses a malformed approval and another account on screen', async () => {
    const batchId = randomUUID();
    const items = await prepared(batchId, [(await seedMarket()).id]);
    const incomplete = await approve(third, batchId, items, {
      checklist: MARKET_REVIEW_CHECKLIST.slice(1),
    });
    expect(incomplete.statusCode).toBe(400);
    expect(errorOf(incomplete).details?.[0]?.path).toEqual(['checklist']);
    const badBatch = await post(`${base}/batches/batch-1/approve`, third, {
      items,
      checklist: [...MARKET_REVIEW_CHECKLIST],
      reason: '일괄 검수 통과',
    });
    expect(badBatch.statusCode).toBe(400);
    const foreign = await approve(third, batchId, items, { expectedAccountId: second.id });
    expect(foreign.statusCode).toBe(403);
    expect((await requestsFor(items[0]!.marketId)).map((row) => row.status)).toEqual(['pending']);
  });
});
