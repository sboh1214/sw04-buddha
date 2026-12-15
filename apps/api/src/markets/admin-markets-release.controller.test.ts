/**
 * 승인 해제와 공개 방식 (#404, ADR-0226; N07 §4.3, M15-D10·D11) through the admin routes against the
 * docker `test` profile: an edit in REVIEW makes the next 내용 버전 with the pending request as it is;
 * an edit of an approved SCHEDULED market's 내용 버전 items, with a reason, or a new liquidity version
 * of it, releases its approval — back to REVIEW with a new request, the `approval_released` record,
 * its jobs cancelled and no ledger row — while its category, tags and image, its scheduled open
 * (moved with a reason) and its 담당 관리자 keep it; nothing releases an OPEN market; a draft with no
 * scheduled open is approved '즉시' (opened by the worker's next open) or '예약' (opened at the instant
 * chosen), each refused where its open would break a rule; a request from before #404 approves
 * as before. The worker's open is run as its job runs it (`openScheduledMarket`, source `job`).
 * Skips when TEST_* are unset.
 */
import { datedArticle } from '../test/evidence.js';
import {
  clockTimestamp,
  lockMarket,
  openScheduledMarket,
  schema,
  type OpenSkipReason,
} from '@buddha/db';
import {
  createCategory,
  completeOnboarding,
  createMarketInReview,
  createOpenedMarket,
  createSeedScheduledMarket,
  prepareMarketMakerOpening,
  setReleaseSetting,
  TEST_PRICE_PROTECTION_TICKS,
} from '@buddha/db/test';
import {
  ASSIGNED_ADMIN_CHANGE_WITH_REASON,
  MARKET_REVIEW_APPROVAL_KIND,
  MARKET_REVIEW_CHECKLIST,
  MARKET_REVIEW_RELEASE_REASON,
  OPEN_AFTER_KNOWN_RESULT,
  OPEN_TIMING_REQUIRED,
  PRICE_PROTECTION_TICKS_SETTING,
  RELEASE_REASON_REQUIRED,
  REVIEW_CHANGE_REASON_REQUIRED,
  REVIEW_VERSION_NOT_LATEST,
  SCHEDULED_OPEN_MOVED,
  SCHEDULED_OPEN_NOT_AHEAD,
  floorToMinute,
  marketChannel,
  marketCloseJobId,
  marketOpenJobId,
  type AdminMarket,
} from '@buddha/shared';
import { Queue } from 'bullmq';
import { and, asc, count, eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AdminGuard } from '../auth/admin.guard.js';
import { MARKETS_QUEUE } from '../jobs/market-jobs.service.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { hasTestInfra } from '../test/setup-env.js';
import { sleep, waitForMessages } from '../test/wait.js';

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

/** An ISO instant, `ms` from the epoch. */
const iso = (ms: number) => new Date(ms).toISOString();
/** A whole minute a week ahead: the close the tests' drafts start from. */
const week = () => floorToMinute(Date.now()) + 7 * DAY_MS;

describe.skipIf(!hasTestInfra)(
  'admin market approval release and open timing (integration)',
  () => {
    let t: TestApp;
    let inspector: Redis;
    let jobQueue: Queue;
    /** Creates and submits the drafts. */
    let creator: TestUser;
    /** Edits them after the submission or the approval. */
    let second: TestUser;
    /** Approves them. */
    let third: TestUser;
    let category: { id: number; slug: string };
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
      await jobQueue.obliterate({ force: true });
      creator = await makeAdmin();
      second = await makeAdmin();
      third = await makeAdmin();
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
    const publicDetail = (id: string) =>
      t.app.inject({ method: 'GET', url: `/api/v1/markets/${id}` });

    const marketUrl = (id: string) => `/api/v1/admin/markets/${id}`;
    const data = <T>(res: Res) => res.json<{ data: T }>().data;
    const detail = (res: Res) => data<AdminMarket>(res);
    const errorOf = (res: Res) => res.json<ErrorBody>().error;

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
    async function requestsFor(marketId: string) {
      return t.db
        .select()
        .from(schema.approvalRequests)
        .where(eq(schema.approvalRequests.targetId, marketId))
        .orderBy(asc(schema.approvalRequests.requestedAt));
    }
    async function actionsFor(marketId: string) {
      return t.db
        .select()
        .from(schema.adminActions)
        .where(eq(schema.adminActions.targetId, marketId))
        .orderBy(asc(schema.adminActions.createdAt));
    }
    async function ledgerRows() {
      const [row] = await t.db.select({ n: count() }).from(schema.ledgerEntries);
      return row!.n;
    }
    async function jobIds() {
      const jobs = await jobQueue.getJobs(['delayed', 'waiting', 'active']);
      return jobs.map((job) => job.id).sort();
    }
    const pendingId = async (marketId: string) =>
      (await requestsFor(marketId)).find((row) => row.status === 'pending')?.id;

    /** The approval as the 질문 검토 화면 sends it: the version and the request on screen. */
    const approve = async (id: string, who: TestUser, payload: Record<string, unknown> = {}) =>
      post(`${marketUrl(id)}/approve`, who, {
        requestId: await pendingId(id),
        version: (await marketRow(id)).contentVersion,
        checklist: [...MARKET_REVIEW_CHECKLIST],
        reason: '검수 통과',
        ...payload,
      });

    /**
     * The worker's open of one market as its `market.open` job and its per-minute scan run it
     * (apps/worker market-open.ts): under the market lock, at the database clock, source `job`.
     */
    async function workerOpen(id: string): Promise<'opened' | OpenSkipReason> {
      return t.db.transaction(async (tx) => {
        await lockMarket(tx, id);
        const [current] = await tx
          .select()
          .from(schema.markets)
          .where(eq(schema.markets.id, id))
          .for('update');
        const now = await clockTimestamp(tx);
        const result = await openScheduledMarket(tx, {
          market: current!,
          now,
          actorId: null,
          source: 'job',
        });
        return result.opened ? 'opened' : result.reason;
      });
    }

    /** A complete draft's body closing at `closeMs`, its scheduled open two days before. */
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
          '사건이 취소되거나 연기되어 장기 지연 기한까지 발표가 없으면 무효로 판정한다.',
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
    const liquidity = (budgetCoin = '10000') => ({
      budgetCoin,
      maxLossCoin: '5000',
      b: 100,
      levels: 3,
      quantity: 10,
      safetyTicks: 1,
    });
    /** A liquidity save; `releaseApproval` as a dialog opened on a 개장 예정 market sends it. */
    const setLiquidity = (
      id: string,
      who: TestUser,
      baseVersion: number | null,
      budget?: string,
      releaseApproval?: boolean,
    ) =>
      post(`${marketUrl(id)}/liquidity-settings`, who, {
        baseVersion,
        reason: '봇 예산 조정',
        settings: liquidity(budget),
        ...(releaseApproval === undefined ? {} : { releaseApproval }),
      });

    /** A draft made by the creator, its liquidity version 1, submitted for review. */
    async function submitted(overrides: Record<string, unknown> = {}): Promise<AdminMarket> {
      const created = await post('/api/v1/admin/markets', creator, draftBody(week(), overrides));
      expect(created.statusCode).toBe(201);
      const id = detail(created).id;
      expect((await setLiquidity(id, creator, null)).statusCode).toBe(200);
      const res = await post(`${marketUrl(id)}/submit`, creator);
      expect(res.statusCode).toBe(200);
      return detail(res);
    }
    /** A market approved by the third admin with a 예약 two days before its close. */
    async function approved(overrides: Record<string, unknown> = {}): Promise<AdminMarket> {
      const review = await submitted(overrides);
      const res = await approve(review.id, third, {
        openTiming: 'scheduled',
        scheduledOpenAt: iso(week() - 2 * DAY_MS),
      });
      expect(res.statusCode).toBe(200);
      expect(detail(res).status).toBe('scheduled');
      return detail(res);
    }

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

    // --- acceptance 1: a YES condition changed after the approval --------------------------------
    it('sends an approved market back to review when its YES condition changes, recording the release', async () => {
      const market = await approved();
      const approvedRequest = (await requestsFor(market.id))[0]!;
      const opensAt = new Date(market.scheduledOpenAt!);
      const closesAt = new Date(market.closeAt);
      expect(await jobIds()).toEqual(
        [marketOpenJobId(market.id, opensAt), marketCloseJobId(market.id, closesAt)].sort(),
      );
      expect((await publicDetail(market.id)).statusCode).toBe(200);
      const version = market.review.contentVersion.version;
      const ledger = await ledgerRows();
      const yesCondition = '사건 기한까지 한국은행이 기준금리를 2.75% 이하로 내리면 YES.';

      // Taking the 개장 예정 market off names why, as a 되돌리기 does (ADR-0226 I-10).
      const unexplained = await patch(marketUrl(market.id), second, { yesCondition });
      expect(unexplained.statusCode).toBe(400);
      expect(errorOf(unexplained).details).toEqual([
        { path: ['reason'], message: RELEASE_REASON_REQUIRED },
      ]);
      expect((await marketRow(market.id)).status).toBe('scheduled');
      expect(await requestsFor(market.id)).toHaveLength(1);
      // And it says it knows of the release: a reason alone is a form read in review, whose save
      // names one too (I-10) — refused before anything is written.
      const unaware = await patch(marketUrl(market.id), second, {
        yesCondition,
        reason: '기준 금리를 2.75%로 고친다',
      });
      expect(unaware.statusCode).toBe(400);
      expect(errorOf(unaware).details).toEqual([
        { path: ['releaseApproval'], message: RELEASE_REASON_REQUIRED },
      ]);
      expect((await marketRow(market.id)).status).toBe('scheduled');
      expect(await requestsFor(market.id)).toHaveLength(1);

      await listening(market.id, async (received) => {
        const res = await patch(marketUrl(market.id), second, {
          yesCondition,
          reason: '기준 금리를 2.75%로 고친다',
          releaseApproval: true,
        });
        expect(res.statusCode).toBe(200);
        const shown = detail(res);
        expect(shown).toMatchObject({ status: 'review' });
        expect(shown.review.contentVersion).toMatchObject({
          version: version + 1,
          changedItems: ['yesCondition'],
        });
        // A viewer is told: the 개장 예정 market is no longer public.
        await waitForMessages(received, 1, 'market:status');
        expect(JSON.parse(received[0]!)).toMatchObject({ type: 'market:status', status: 'review' });
      });
      expect((await publicDetail(market.id)).statusCode).toBe(404);

      // The approved request stays approved; a new one waits, the editor's, for the new version.
      const requests = await requestsFor(market.id);
      expect(requests.map((row) => [row.id, row.status])).toEqual([
        [approvedRequest.id, 'approved'],
        [expect.any(String), 'pending'],
      ]);
      const released = requests[1]!;
      expect(released).toMatchObject({
        kind: MARKET_REVIEW_APPROVAL_KIND,
        requestedBy: second.id,
        requestReason: MARKET_REVIEW_RELEASE_REASON,
        payload: { title: market.title, version: version + 1 },
      });
      // The release record: who, which version, which items.
      const events = await eventsFor(market.id);
      const release = events.find((event) => event.type === 'approval_released')!;
      expect(release).toMatchObject({
        actorId: second.id,
        fromStatus: 'scheduled',
        toStatus: 'review',
        payload: {
          approvalId: released.id,
          releasedApprovalId: approvedRequest.id,
          releasedVersion: version,
          version: version + 1,
          changedItems: ['yesCondition'],
          reason: '기준 금리를 2.75%로 고친다',
          leadCloseGapMinutes: null,
        },
      });
      expect(release.createdAt).toEqual(released.requestedAt);
      // The edit's own record names the release and the version it made.
      const update = (await actionsFor(market.id)).at(-1)!;
      expect(update).toMatchObject({
        adminId: second.id,
        type: 'market_update',
        payload: {
          before: { status: 'scheduled', contentVersion: version },
          after: { status: 'review', contentVersion: version + 1 },
          newContentVersion: { version: version + 1, changedItems: ['yesCondition'] },
          approvalReleased: { approvalId: released.id, releasedApprovalId: approvedRequest.id },
          reason: '기준 금리를 2.75%로 고친다',
        },
      });
      expect(update.createdAt).toEqual(release.createdAt);
      // The 검수 기록 shows it, newest first; no ledger row; the approval's jobs are cancelled.
      const read = detail(await get(marketUrl(market.id)));
      expect(read.review.pending?.requestId).toBe(released.id);
      expect(read.review.log[0]).toMatchObject({
        type: 'approval_released',
        actor: { id: second.id },
        fromStatus: 'scheduled',
        toStatus: 'review',
        version: version + 1,
        sinceVersion: version,
        changedItems: ['yesCondition'],
        reason: '기준 금리를 2.75%로 고친다',
        openTiming: null,
      });
      expect(await ledgerRows()).toBe(ledger);
      expect(await jobIds()).toEqual([]);

      // Reviewed again: the approval names the new version and what changed since the released one.
      const again = await approve(market.id, third, { openTiming: 'immediate' });
      expect(again.statusCode).toBe(200);
      expect(detail(again).status).toBe('scheduled');
      // Due at its decision instant, it waits for the worker's open: no 공개 보류 (#406, ADR-0228
      // I-12).
      expect(detail(again).openReadiness.hold).toBeNull();
      const approval = (await eventsFor(market.id)).at(-1)!;
      expect(approval).toMatchObject({
        type: 'approved',
        payload: {
          approvalId: released.id,
          version: version + 1,
          sinceVersion: version,
          changedItems: ['yesCondition'],
          editorIds: [second.id],
          openTiming: 'immediate',
        },
      });
    });

    // --- acceptance 2: the bot's settings or budget after the approval ---------------------------
    it('releases the approval when the bot budget changes, but not for a category, tag or image', async () => {
      const market = await approved();
      const version = market.review.contentVersion.version;
      const ledger = await ledgerRows();
      // A save from a dialog read while the market was in review (no `releaseApproval`) releases
      // nothing: refused before anything is written (ADR-0226 I-10).
      const unconfirmed = await setLiquidity(market.id, second, 1, '20000');
      expect(unconfirmed.statusCode).toBe(400);
      expect(errorOf(unconfirmed).details).toEqual([
        { path: ['releaseApproval'], message: RELEASE_REASON_REQUIRED },
      ]);
      expect(await marketRow(market.id)).toMatchObject({
        status: 'scheduled',
        currentLiquidityVersion: 1,
        contentVersion: version,
      });
      expect((await requestsFor(market.id)).map((row) => row.status)).toEqual(['approved']);

      const res = await setLiquidity(market.id, second, 1, '20000', true);
      expect(res.statusCode).toBe(200);
      expect(detail(res)).toMatchObject({
        status: 'review',
        liquidity: { current: { version: 2, budgetCoin: '20000' } },
      });
      expect(detail(res).review.contentVersion).toMatchObject({
        version: version + 1,
        changedItems: ['liquidity'],
      });
      const release = (await eventsFor(market.id)).find(
        (event) => event.type === 'approval_released',
      );
      expect(release?.payload).toMatchObject({
        releasedVersion: version,
        version: version + 1,
        changedItems: ['liquidity'],
        // The liquidity version's own reason.
        reason: '봇 예산 조정',
      });
      const update = (await actionsFor(market.id)).at(-1)!;
      expect(update.payload).toMatchObject({
        liquidity: { beforeVersion: 1, afterVersion: 2 },
        approvalReleased: { releasedApprovalId: (await requestsFor(market.id))[0]!.id },
      });
      expect(await ledgerRows()).toBe(ledger);
      expect(await jobIds()).toEqual([]);

      // Approved again, '즉시': the worker opens it on the new budget, the allocation bound to
      // the new approval (packages/db market-maker-allocation.ts; migration 0088's trigger).
      const releasedApprovalId = (await requestsFor(market.id))[0]!.id;
      const again = await approve(market.id, third, { openTiming: 'immediate' });
      expect(again.statusCode).toBe(200);
      expect(detail(again).status).toBe('scheduled');
      const reapproval = (await requestsFor(market.id)).at(-1)!;
      expect(reapproval).toMatchObject({ status: 'approved' });
      expect(reapproval.id).not.toBe(releasedApprovalId);
      const events = await eventsFor(market.id);
      expect(events.map((event) => event.type)).toEqual([
        'created',
        'submitted',
        'approved',
        'approval_released',
        'approved',
      ]);
      await prepareMarketMakerOpening(t.db, market.id);
      expect(await workerOpen(market.id)).toBe('opened');
      expect(await marketRow(market.id)).toMatchObject({
        status: 'open',
        currentLiquidityVersion: 2,
        openedLiquidityVersion: 2,
      });
      const allocations = await t.db
        .select()
        .from(schema.ledgerEntries)
        .where(
          and(
            eq(schema.ledgerEntries.marketId, market.id),
            eq(schema.ledgerEntries.type, 'BOT_ALLOCATION'),
          ),
        );
      expect(allocations).toEqual([
        expect.objectContaining({
          amountCoin: 20_000n,
          refType: 'approval_request',
          refId: reapproval.id,
        }),
      ]);
      const [allocation] = await t.db
        .select()
        .from(schema.marketMakerAllocations)
        .where(eq(schema.marketMakerAllocations.marketId, market.id));
      expect(allocation).toMatchObject({
        approvalId: reapproval.id,
        approvedEventId: events.at(-1)!.id,
        liquidityVersion: 2,
        amountCoin: 20_000n,
        ledgerEntryId: allocations[0]!.id,
      });

      // Another approved market: its category, tags and image are no version items.
      const other = await approved();
      const otherCategory = await createCategory(t.db, { slug: 'society', nameKo: '사회' });
      const kept = await patch(marketUrl(other.id), second, {
        categoryId: otherCategory.id,
        tags: ['검수', '금리'],
        imageUrl: 'https://example.com/a.png',
      });
      expect(kept.statusCode).toBe(200);
      expect(detail(kept)).toMatchObject({
        status: 'scheduled',
        category: { slug: 'society' },
        tags: ['검수', '금리'],
      });
      expect(detail(kept).review.contentVersion.version).toBe(other.review.contentVersion.version);
      expect((await requestsFor(other.id)).map((row) => row.status)).toEqual(['approved']);
      expect((await eventsFor(other.id)).map((event) => event.type)).not.toContain(
        'approval_released',
      );
      // A public market keeps a tag.
      const untagged = await patch(marketUrl(other.id), second, { tags: [] });
      expect(errorOf(untagged).details).toEqual([
        { path: ['tags'], message: 'required while open' },
      ]);
    });

    // --- acceptance 3: the scheduled open and the 담당 관리자 move with a reason ----------------------
    it('keeps the approval when the scheduled open or the assigned admin changes with a reason', async () => {
      const market = await approved();
      const [request] = await requestsFor(market.id);
      const later = week() - DAY_MS;
      const moved = await post(`${marketUrl(market.id)}/reschedule`, second, {
        scheduledOpenAt: iso(later),
        reason: '발표 일정이 미뤄졌다',
      });
      expect(moved.statusCode).toBe(200);
      expect(detail(moved)).toMatchObject({ status: 'scheduled', scheduledOpenAt: iso(later) });
      const changed = await post(`${marketUrl(market.id)}/assigned-admin`, second, {
        assignedAdminId: third.id,
        reason: '담당 교대',
      });
      expect(changed.statusCode).toBe(200);
      expect(detail(changed).status).toBe('scheduled');
      expect(await requestsFor(market.id)).toEqual([request]);
      expect((await eventsFor(market.id)).map((event) => event.type)).toEqual([
        'created',
        'submitted',
        'approved',
        'open_rescheduled',
      ]);
      expect(await jobIds()).toEqual(
        [
          marketOpenJobId(market.id, new Date(later)),
          marketCloseJobId(market.id, new Date(market.closeAt)),
        ].sort(),
      );
      // In REVIEW too the 담당 관리자 changes with a reason alone, never by the edit.
      const review = await submitted();
      const refused = await patch(marketUrl(review.id), second, { assignedAdminId: third.id });
      expect(errorOf(refused).details).toEqual([
        { path: ['assignedAdminId'], message: ASSIGNED_ADMIN_CHANGE_WITH_REASON },
      ]);
    });

    // --- an edit in REVIEW -----------------------------------------------------------------------
    it('makes the next version of a market in review with a reason, its request pending as it is', async () => {
      const review = await submitted();
      const [request] = await requestsFor(review.id);
      const version = review.review.contentVersion.version;
      // A change after the submission names why (ADR-0226 I-10; ADR-0093 decision 3 '#78'): a
      // version item, or the scheduled open alone (M15-D10) — refused before anything is written.
      for (const change of [{ title: '기준금리 2.75% 이하로 인하?' }, { scheduledOpenAt: null }]) {
        const unexplained = await patch(marketUrl(review.id), second, change);
        expect(unexplained.statusCode).toBe(400);
        expect(errorOf(unexplained).details).toEqual([
          { path: ['reason'], message: REVIEW_CHANGE_REASON_REQUIRED },
        ]);
      }
      expect(await marketRow(review.id)).toMatchObject({
        contentVersion: version,
        scheduledOpenAt: new Date(review.scheduledOpenAt!),
      });
      // The slug, the category, the tags and the image are neither: no reason asked.
      const slugged = await patch(marketUrl(review.id), second, { slug: 'bok-rate-cut' });
      expect(slugged.statusCode).toBe(200);
      expect(detail(slugged).review.contentVersion.version).toBe(version);
      const why = '질문의 기준 금리를 바로잡는다';
      const res = await patch(marketUrl(review.id), second, {
        title: '기준금리 2.75% 이하로 인하?',
        scheduledOpenAt: null,
        reason: why,
      });
      expect(res.statusCode).toBe(200);
      expect(detail(res)).toMatchObject({
        status: 'review',
        slug: 'bok-rate-cut',
        scheduledOpenAt: null,
        review: { pending: { requestId: request!.id }, contentVersion: { version: version + 1 } },
      });
      // The reason stays with the edit's record.
      expect((await actionsFor(review.id)).at(-1)).toMatchObject({
        adminId: second.id,
        type: 'market_update',
        payload: {
          newContentVersion: { version: version + 1, changedItems: ['title'] },
          reason: why,
        },
      });
      expect(await requestsFor(review.id)).toEqual([request]);
      expect((await eventsFor(review.id)).map((event) => event.type)).not.toContain(
        'approval_released',
      );
      // The version's 자동 검증 run is stored, as a draft's.
      const runs = await t.db
        .select()
        .from(schema.marketValidationRuns)
        .where(eq(schema.marketValidationRuns.marketId, review.id));
      expect(runs.filter((run) => run.contentVersion === version + 1)).toEqual([
        expect.objectContaining({ occasion: 'draft', ranBy: second.id }),
      ]);
      // A screen that read the earlier version is told; the latest is approved.
      const stale = await approve(review.id, third, { version, openTiming: 'immediate' });
      expect(errorOf(stale).details).toEqual([
        { path: ['version'], message: REVIEW_VERSION_NOT_LATEST },
      ]);
      const ok = await approve(review.id, third, { openTiming: 'immediate' });
      expect(ok.statusCode).toBe(200);
    });

    it('refuses an approval whose screen read another scheduled open (ADR-0226 I-6)', async () => {
      const review = await submitted();
      const read = review.scheduledOpenAt!;
      // Another admin moves the scheduled open, with a reason: no new 내용 버전.
      const later = iso(week() - DAY_MS);
      const moved = await patch(marketUrl(review.id), second, {
        scheduledOpenAt: later,
        reason: '발표 일정이 미뤄졌다',
      });
      expect(moved.statusCode).toBe(200);
      expect(detail(moved).review.contentVersion.version).toBe(
        review.review.contentVersion.version,
      );
      // The screen that read the earlier one is told, before anything is decided.
      const stale = await approve(review.id, third, {
        openTiming: 'scheduled',
        scheduledOpenAt: read,
        expectedScheduledOpenAt: read,
      });
      expect(stale.statusCode).toBe(400);
      expect(errorOf(stale).details).toEqual([
        { path: ['expectedScheduledOpenAt'], message: SCHEDULED_OPEN_MOVED },
      ]);
      expect(await marketRow(review.id)).toMatchObject({
        status: 'review',
        scheduledOpenAt: new Date(later),
      });
      expect((await requestsFor(review.id)).map((row) => row.status)).toEqual(['pending']);
      // The one it reads now — however spelt — is approved; none is compared when none is sent.
      const fresh = await approve(review.id, third, {
        openTiming: 'scheduled',
        scheduledOpenAt: later,
        expectedScheduledOpenAt: later.replace('.000Z', 'Z'),
      });
      expect(fresh.statusCode).toBe(200);
      expect(detail(fresh)).toMatchObject({ status: 'scheduled', scheduledOpenAt: later });
      // None stored: null is what the screen read.
      const none = await submitted({ scheduledOpenAt: null });
      expect(
        errorOf(
          await approve(none.id, third, {
            openTiming: 'immediate',
            expectedScheduledOpenAt: read,
          }),
        ).details,
      ).toEqual([{ path: ['expectedScheduledOpenAt'], message: SCHEDULED_OPEN_MOVED }]);
      const immediate = await approve(none.id, third, {
        openTiming: 'immediate',
        expectedScheduledOpenAt: null,
      });
      expect(immediate.statusCode).toBe(200);
    });

    // --- acceptance 4: '즉시' and '예약' -------------------------------------------------------------
    it("opens a draft with no scheduled open approved '즉시' at the worker's next open", async () => {
      const review = await submitted({ scheduledOpenAt: null });
      expect(review.missingOpenItems).toEqual([]);
      // No open timing and none stored: refused before anything is decided.
      const missing = await approve(review.id, third);
      expect(missing.statusCode).toBe(400);
      expect(errorOf(missing).details).toEqual([
        { path: ['openTiming'], message: OPEN_TIMING_REQUIRED },
      ]);
      expect((await requestsFor(review.id)).map((row) => row.status)).toEqual(['pending']);

      const res = await approve(review.id, third, { openTiming: 'immediate' });
      expect(res.statusCode).toBe(200);
      const event = (await eventsFor(review.id)).at(-1)!;
      expect(event.type).toBe('approved');
      // The decision instant is the scheduled open; the approval itself opens nothing.
      expect(detail(res)).toMatchObject({
        status: 'scheduled',
        scheduledOpenAt: event.createdAt.toISOString(),
      });
      expect(event.payload).toMatchObject({
        openTiming: 'immediate',
        scheduledOpenAt: event.createdAt.toISOString(),
      });
      expect(detail(res).review.log[0]).toMatchObject({
        type: 'approved',
        openTiming: 'immediate',
        scheduledOpenAfter: event.createdAt.toISOString(),
      });
      // The open job at that instant, due at once; the worker's open takes it.
      expect(await jobIds()).toContain(marketOpenJobId(review.id, event.createdAt));
      await prepareMarketMakerOpening(t.db, review.id);
      expect(await workerOpen(review.id)).toBe('opened');
      expect((await marketRow(review.id)).status).toBe('open');
    });

    it("opens a market approved '예약' at the instant chosen, refusing one that breaks a rule", async () => {
      const review = await submitted({ scheduledOpenAt: null });
      const close = new Date(review.closeAt).getTime();
      const refusals: [string, string][] = [
        [iso(Date.now() - MINUTE_MS), SCHEDULED_OPEN_NOT_AHEAD],
        [iso(close), 'must be before closeAt'],
      ];
      for (const [scheduledOpenAt, message] of refusals) {
        const res = await approve(review.id, third, { openTiming: 'scheduled', scheduledOpenAt });
        expect(res.statusCode).toBe(400);
        expect(errorOf(res).details?.[0]).toEqual({ path: ['scheduledOpenAt'], message });
      }
      // A 사건 기한 at or before the open: the result is known by date.
      const early = await submitted({ scheduledOpenAt: null, eventDeadline: iso(week() - DAY_MS) });
      const known = await approve(early.id, third, {
        openTiming: 'scheduled',
        scheduledOpenAt: iso(week() - DAY_MS + MINUTE_MS),
      });
      expect(errorOf(known).details).toEqual([
        { path: ['scheduledOpenAt'], message: OPEN_AFTER_KNOWN_RESULT },
      ]);
      // Nothing was decided.
      expect((await requestsFor(review.id)).map((row) => row.status)).toEqual(['pending']);
      expect((await marketRow(review.id)).status).toBe('review');

      // Far enough ahead that the approval and the first open attempt land before it under load;
      // that attempt runs first, as `not_due` is the open's first check after the status.
      const opensAt = new Date(Date.now() + 10_000);
      const res = await approve(review.id, third, {
        openTiming: 'scheduled',
        scheduledOpenAt: opensAt.toISOString(),
      });
      expect(res.statusCode).toBe(200);
      expect(await workerOpen(review.id)).toBe('not_due');
      expect(detail(res)).toMatchObject({
        status: 'scheduled',
        scheduledOpenAt: opensAt.toISOString(),
      });
      expect(await jobIds()).toContain(marketOpenJobId(review.id, opensAt));
      await prepareMarketMakerOpening(t.db, review.id);
      await sleep(Math.max(0, opensAt.getTime() - Date.now()) + 200);
      expect(await workerOpen(review.id)).toBe('opened');
    }, 60_000);

    it('approves a request from before #404 as before, with or without an open timing', async () => {
      // The factory's request names its title alone, as one submitted before #399 and #404.
      const { market: old } = await createMarketInReview(t.db, {
        backgroundLinks: ['https://www.bok.or.kr/portal/main/main.do'],
        createdBy: creator.id,
        categoryId: category.id,
        scheduledOpenAt: new Date(week() - 2 * DAY_MS),
        assignedAdminId: creator.id,
      });
      const kept = await approve(old.id, third);
      expect(kept.statusCode).toBe(200);
      expect(detail(kept)).toMatchObject({
        status: 'scheduled',
        scheduledOpenAt: iso(week() - 2 * DAY_MS),
      });
      const { market: chosen } = await createMarketInReview(t.db, {
        backgroundLinks: ['https://www.bok.or.kr/portal/main/main.do'],
        createdBy: creator.id,
        categoryId: category.id,
        assignedAdminId: creator.id,
      });
      const res = await approve(chosen.id, third, {
        openTiming: 'scheduled',
        scheduledOpenAt: iso(week() - DAY_MS),
      });
      expect(res.statusCode).toBe(200);
      expect(detail(res).scheduledOpenAt).toBe(iso(week() - DAY_MS));
    });

    // --- what nothing releases -------------------------------------------------------------------
    it('never releases an open market, nor edits a seed 개장 예정 one', async () => {
      const { market: opened } = await createOpenedMarket(t.db, {
        createdBy: creator.id,
        categoryId: category.id,
      });
      const rule = await patch(marketUrl(opened.id), second, { yesCondition: '바꾼 YES 조건' });
      expect(rule.statusCode).toBe(400);
      expect(errorOf(rule).details?.[0]?.path).toEqual(['yesCondition']);
      const budget = await setLiquidity(opened.id, second, opened.currentLiquidityVersion, '20000');
      expect(budget.statusCode).toBe(400);
      expect(errorOf(budget).details).toEqual([{ path: ['status'], message: 'market is open' }]);
      expect((await marketRow(opened.id)).status).toBe('open');
      expect((await eventsFor(opened.id)).map((event) => event.type)).not.toContain(
        'approval_released',
      );
      expect((await requestsFor(opened.id)).map((row) => row.status)).toEqual(['approved']);

      const seed = await createSeedScheduledMarket(t.db, { createdBy: creator.id });
      for (const res of [
        await patch(marketUrl(seed.id), second, { title: '바꾼 질문' }),
        await setLiquidity(seed.id, second, null),
      ]) {
        expect(res.statusCode).toBe(400);
        expect(errorOf(res).details).toEqual([{ path: ['status'], message: 'seed scheduled' }]);
      }
      expect(await marketRow(seed.id)).toMatchObject({ status: 'scheduled', title: seed.title });
    });
  },
);
