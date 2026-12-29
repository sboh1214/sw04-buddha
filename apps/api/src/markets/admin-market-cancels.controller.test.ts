/**
 * 시장 취소 of a SCHEDULED market (#20, ADR-0117; ADR-0107 결정 5 '#20 운영자의 취소 경로', '#20
 * CANCELLED 시장의 결과 유형', '#20 CANCELLED의 라벨·공개·필터') through the admin routes against the
 * docker `test` profile: one admin cancels it — the approval request, the `cancelled` event with
 * the reason, the market CANCELLED with its result type empty, the record, `market:status` after
 * COMMIT, the delayed open and close jobs removed — refused for the body, the status (SCHEDULED
 * only: opened, sent back or cancelled since) and one approved again since the screen read it
 * (stale); of two at once one cancels; the admin on screen. Then the cancelled market as the public
 * and the other routes see it: its public detail, the home list without it, the search by its
 * label's status, the related lists without it, a watch accepted, the book empty with its reason
 * and a quote rejected, and every dispute, judgement, delay, pause and supplement route refusing
 * it. Skips when TEST_* are unset.
 */
import {
  clockTimestamp,
  lockMarket,
  openScheduledMarket,
  schema,
  transitionMarket,
} from '@buddha/db';
import {
  completeOnboarding,
  createCategory,
  createMarket,
  createMarketLink,
  createOpenedMarket,
  createScheduledMarket,
  prepareMarketMakerOpening,
} from '@buddha/db/test';
import {
  JOB_NAMES,
  MARKET_CANCEL_APPROVAL_KIND,
  MARKET_STATUSES,
  floorToMinute,
  marketChannel,
  marketCloseJobId,
  marketOpenJobId,
  type AdminMarket,
  type Market,
  type MarketStatus,
  type MarketJobData,
} from '@buddha/shared';
import { Queue } from 'bullmq';
import { and, asc, count, eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminGuard } from '../auth/admin.guard.js';
import { MARKETS_QUEUE, MarketJobs } from '../jobs/market-jobs.service.js';
import { MarketPublisher } from '../realtime/market-publisher.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { hasTestInfra } from '../test/setup-env.js';
import { sleep, waitForMessages } from '../test/wait.js';

const jsonHeaders = { origin: 'http://localhost:3000', 'content-type': 'application/json' };
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** A well-formed id that names no market. */
const NO_MARKET = '0b6f6a3e-2c1d-4c8e-9f0a-1b2c3d4e5f60';

type ErrorBody = {
  error: {
    code: string;
    message: string;
    details?: { path: (string | number)[]; message: string }[];
  };
};
type ListPage = { data: { id: string }[] };
type Res = { statusCode: number; json: <U>() => U; body: string };

/** A whole minute a week ahead: the close the tests' markets start from. */
const week = () => floorToMinute(Date.now()) + 7 * DAY_MS;

const REASON = '사건이 개장 전에 취소되어 거래할 대상이 없다.';

describe.skipIf(!hasTestInfra)('admin market cancels (integration)', () => {
  let t: TestApp;
  /** The worker's view of the `markets` queue: a plain Queue on its own client. */
  let inspector: Redis;
  let jobQueue: Queue<MarketJobData>;
  /** Cancels unless a test says otherwise. */
  let admin: TestUser;
  let otherAdmin: TestUser;
  let category: { id: number; slug: string };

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
    await jobQueue.obliterate({ force: true });
    admin = await makeAdmin();
    otherAdmin = await makeAdmin();
    category = await createCategory(t.db, { slug: 'economy', nameKo: '경제' });
  });

  // Every write names the admin on screen (ADR-0092): `who`'s own account unless the payload
  // names another.
  const post = (url: string, who: TestUser, payload: Record<string, unknown> = {}) =>
    t.app.inject({
      method: 'POST',
      url,
      headers: { ...jsonHeaders, cookie: who.cookie },
      payload: {
        expectedAccountId: who.id,
        ...(/\/judgements(?:$|\/[^/]+\/approve$)|\/disputes\/[^/]+\/(?:accept|dismiss)$/.test(url)
          ? { noConflictConfirmed: true }
          : {}),
        ...payload,
      },
    });
  const get = (url: string, who: TestUser | null = admin) =>
    t.app.inject({ method: 'GET', url, headers: who ? { cookie: who.cookie } : {} });

  const marketUrl = (id: string) => `/api/v1/admin/markets/${id}`;
  const cancelUrl = (id: string) => `${marketUrl(id)}/cancel`;
  /** 시장 취소 of the market as the screen shows it now: REASON unless the payload says otherwise. */
  const cancel = async (
    id: string,
    who: TestUser = admin,
    payload: Record<string, unknown> = {},
  ) => {
    const [row] = await t.db.select().from(schema.markets).where(eq(schema.markets.id, id));
    const statusEventId = row?.statusEventId == null ? null : String(row.statusEventId);
    return post(cancelUrl(id), who, { statusEventId, reason: REASON, ...payload });
  };

  /**
   * A market approved for opening (`createScheduledMarket`), created by `admin`, its scheduled
   * open a day ahead and its close a week ahead unless `input` says otherwise.
   */
  async function scheduled(input: Parameters<typeof createScheduledMarket>[1] = {}) {
    const { market } = await createScheduledMarket(t.db, {
      createdBy: admin.id,
      categoryId: category.id,
      tags: ['취소'],
      scheduledOpenAt: new Date(floorToMinute(Date.now()) + DAY_MS),
      closeAt: new Date(week()),
      ...input,
    });
    return market;
  }

  const data = <T>(res: Res) => res.json<{ data: T }>().data;
  const detail = (res: Res) => data<AdminMarket>(res);
  const errorOf = (res: Res) => res.json<ErrorBody>().error;

  /** A refusal VALIDATION_ERROR naming `path` with `message`. */
  function expectRefused(res: Res, path: string, message: string) {
    expect({ status: res.statusCode, details: errorOf(res).details }).toEqual({
      status: 400,
      details: [{ path: [path], message }],
    });
    expect(errorOf(res).code).toBe('VALIDATION_ERROR');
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
  /** The market's cancel requests, oldest first. */
  async function requestsFor(marketId: string) {
    return t.db
      .select()
      .from(schema.approvalRequests)
      .where(
        and(
          eq(schema.approvalRequests.kind, MARKET_CANCEL_APPROVAL_KIND),
          eq(schema.approvalRequests.targetId, marketId),
        ),
      )
      .orderBy(asc(schema.approvalRequests.requestedAt));
  }
  /** The market's cancel records, oldest first. */
  async function cancelActionsFor(marketId: string) {
    const rows = await t.db
      .select()
      .from(schema.adminActions)
      .where(eq(schema.adminActions.targetId, marketId))
      .orderBy(asc(schema.adminActions.createdAt));
    return rows.filter((row) => row.type.startsWith('market_cancel'));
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

  /** A raw status change as a route or the worker writes it, under the market lock. */
  async function moveStatus(
    marketId: string,
    from: MarketStatus,
    to: MarketStatus,
    type: 'submitted' | 'approved',
  ) {
    await t.db.transaction(async (tx) => {
      await lockMarket(tx, marketId);
      const [before] = await tx
        .select({ payload: schema.marketEvents.payload })
        .from(schema.marketEvents)
        .where(and(eq(schema.marketEvents.marketId, marketId), eq(schema.marketEvents.type, type)));
      await transitionMarket(tx, {
        marketId,
        from,
        to,
        type,
        actorId: otherAdmin.id,
        payload: before!.payload,
        at: await clockTimestamp(tx),
      });
    });
  }

  // --- the cancel -------------------------------------------------------------------------------
  it('cancels a scheduled market by one admin: CANCELLED, the result empty, the request, the record, the status published, the jobs removed', async () => {
    const market = await scheduled();
    const jobs = t.app.get(MarketJobs);
    await jobs.scheduleOpen(market.id, market.scheduledOpenAt!, new Date());
    await jobs.scheduleClose(market.id, market.closeAt, new Date());
    expect(
      await jobQueue.getJob(marketOpenJobId(market.id, market.scheduledOpenAt!)),
    ).toBeDefined();
    await listening(market.id, async (received) => {
      const res = await cancel(market.id);
      expect(res.statusCode, res.body).toBe(200);
      const requests = await requestsFor(market.id);
      expect(requests).toHaveLength(1);
      const request = requests[0]!;
      const at = request.decidedAt!;
      expect(request).toMatchObject({
        kind: 'market_cancel',
        targetType: 'market',
        payload: { statusEventId: market.statusEventId },
        status: 'approved',
        requestedBy: admin.id,
        requestReason: REASON,
        decidedBy: admin.id,
        decisionReason: REASON,
      });
      const event = (await eventsFor(market.id)).at(-1)!;
      expect(event).toMatchObject({
        type: 'cancelled',
        actorId: admin.id,
        fromStatus: 'scheduled',
        toStatus: 'cancelled',
        createdAt: at,
        payload: {
          cancelledAt: at.toISOString(),
          source: 'operator',
          reason: REASON,
          approvalId: request.id,
        },
      });
      expect(detail(res)).toMatchObject({
        status: 'cancelled',
        resolvedResult: null,
        statusEventId: String(event.id),
        closeAt: market.closeAt.toISOString(),
      });
      expect(await marketRow(market.id)).toMatchObject({
        status: 'cancelled',
        statusEventId: event.id,
        resolvedResult: null,
        resolvedAt: null,
        updatedAt: at,
      });
      expect(await cancelActionsFor(market.id)).toMatchObject([
        {
          adminId: admin.id,
          type: 'market_cancel',
          targetType: 'market',
          createdAt: at,
          payload: {
            approvalId: request.id,
            reason: REASON,
            before: { status: 'scheduled' },
            after: { status: 'cancelled' },
          },
        },
      ]);
      await waitForMessages(received, 1, 'market:status of the cancel');
      await sleep(100);
      // No order expired (a SCHEDULED market takes none): the status alone.
      expect(received.map((message) => JSON.parse(message) as unknown)).toEqual([
        {
          type: 'market:status',
          marketId: market.id,
          status: 'cancelled',
          resolvedResult: null,
          statusEventId: String(event.id),
          ts: at.toISOString(),
        },
      ]);
    });
    // The review approval's jobs are removed (hygiene: both skip a cancelled market anyway).
    expect(
      await jobQueue.getJob(marketOpenJobId(market.id, market.scheduledOpenAt!)),
    ).toBeUndefined();
    expect(await jobQueue.getJob(marketCloseJobId(market.id, market.closeAt))).toBeUndefined();
    const recalls = (await jobQueue.getJobs(['waiting', 'delayed'])).filter(
      (job) => job.name === JOB_NAMES.marketMakerRecall && job.data.marketId === market.id,
    );
    expect(recalls).toHaveLength(1);
    expect((await marketRow(market.id)).status).toBe('cancelled');
    expect(await t.db.select().from(schema.marketMakerRecalls)).toEqual([]);
    // Terminal: nothing more to cancel.
    expectRefused(await cancel(market.id, otherAdmin), 'status', 'not scheduled');
  });

  it.each(MARKET_STATUSES.filter((status) => status !== 'scheduled'))(
    'refuses a %s market, writing nothing: an operator cancels a SCHEDULED market alone',
    async (status) => {
      const market = await createMarket(t.db, {
        createdBy: admin.id,
        categoryId: category.id,
        status,
      });
      expectRefused(await cancel(market.id), 'status', 'not scheduled');
      expect(await requestsFor(market.id)).toEqual([]);
      expect(await cancelActionsFor(market.id)).toEqual([]);
      expect(await marketRow(market.id)).toEqual(market);
    },
  );

  it('refuses a bad body and an unknown market', async () => {
    const market = await scheduled();
    const blank = await cancel(market.id, admin, { reason: '   ' });
    expect(blank.statusCode).toBe(400);
    expect(errorOf(blank).details?.map((issue) => issue.path)).toEqual([['reason']]);
    const unknown = await cancel(NO_MARKET);
    expect(unknown.statusCode).toBe(404);
    expect(errorOf(unknown).code).toBe('NOT_FOUND');
    expect(await requestsFor(market.id)).toEqual([]);
  });

  it('cancels once of two at the same time', async () => {
    const market = await scheduled();
    const both = await Promise.all([cancel(market.id), cancel(market.id, otherAdmin)]);
    expect(both.map((res) => res.statusCode).sort()).toEqual([200, 400]);
    expectRefused(
      both.find((res) => res.statusCode === 400)!,
      'status',
      'not scheduled',
    );
    expect((await eventsFor(market.id)).filter((event) => event.type === 'cancelled')).toHaveLength(
      1,
    );
    expect(await requestsFor(market.id)).toHaveLength(1);
    expect(await cancelActionsFor(market.id)).toHaveLength(1);
  });

  it('refuses a screen older than the open, and one older than a 되돌리기 and a new approval', async () => {
    // Opened by the worker while the screen was up: no operator's cancel any more.
    const opening = await scheduled({ scheduledOpenAt: new Date(Date.now() - MINUTE_MS) });
    await prepareMarketMakerOpening(t.db, opening.id);
    await t.db.transaction(async (tx) => {
      await lockMarket(tx, opening.id);
      const opened = await openScheduledMarket(tx, {
        market: await marketRow(opening.id),
        now: await clockTimestamp(tx),
        actorId: null,
        source: 'job',
      });
      expect(opened).toMatchObject({ opened: true });
    });
    const seen = (market: { statusEventId: number | null }) => ({
      statusEventId: String(market.statusEventId),
    });
    expectRefused(await cancel(opening.id, admin, seen(opening)), 'status', 'not scheduled');
    expect((await marketRow(opening.id)).status).toBe('open');

    const market = await scheduled();
    const reverted = await post(`${marketUrl(market.id)}/revert`, otherAdmin, {
      reason: '시각을 고친다.',
    });
    expect(reverted.statusCode, reverted.body).toBe(200);
    expectRefused(await cancel(market.id, admin, seen(market)), 'status', 'not scheduled');
    await moveStatus(market.id, 'draft', 'review', 'submitted');
    await moveStatus(market.id, 'review', 'scheduled', 'approved');
    expectRefused(await cancel(market.id, admin, seen(market)), 'cancel', 'stale');
    expectRefused(await cancel(market.id, admin, { statusEventId: null }), 'cancel', 'stale');
    expect((await marketRow(market.id)).status).toBe('scheduled');
    expect(await requestsFor(market.id)).toEqual([]);
    expect((await cancel(market.id)).statusCode).toBe(200);
    expect((await marketRow(market.id)).status).toBe('cancelled');
  });

  it('keeps a cancelled market public with its status, out of the home list and the related lists, found by its label, watchable, its book empty, and refused by every judgement route', async () => {
    const market = await scheduled();
    const hub = await createOpenedMarket(t.db, {
      createdBy: admin.id,
      categoryId: category.id,
      closeAt: new Date(week()),
    });
    await createMarketLink(t.db, { marketId: hub.market.id, relatedMarketId: market.id });
    expect((await cancel(market.id)).statusCode).toBe(200);

    // The public detail (ADR-0107 결정 5: a SCHEDULED-cancelled market keeps one), the result
    // type empty; #24 shows the reason.
    const publicDetail = await get(`/api/v1/markets/${market.id}`, null);
    expect(publicDetail.statusCode).toBe(200);
    expect(data<Market>(publicDetail)).toMatchObject({
      id: market.id,
      status: 'cancelled',
      resolvedResult: null,
      judgingRecord: {
        cancellation: {
          reason: REASON,
          cancelledAt: (await eventsFor(market.id)).at(-1)!.createdAt.toISOString(),
        },
      },
    });
    expect(publicDetail.body).not.toContain(admin.id);
    // Home lists OPEN alone; the search finds it by its label's status, and in `all`.
    const ids = async (query: string) =>
      (await get(`/api/v1/markets${query}`, null)).json<ListPage>().data.map((row) => row.id);
    expect(await ids('')).toEqual([hub.market.id]);
    expect(await ids('?status=cancelled')).toEqual([market.id]);
    expect(await ids('?status=all')).toContain(market.id);
    // Related lists leave a cancelled market out, on either side.
    const suggested = await get(`/api/v1/markets/${hub.market.id}/suggestions`, null);
    expect(suggested.json()).toEqual({ data: { items: [] } });
    // A watch is accepted (watch and discussion stay open on a cancelled market).
    const member = await signUpTestUser(t);
    await completeOnboarding(t.db, { userId: member.id });
    const watch = await t.app.inject({
      method: 'PUT',
      url: `/api/v1/me/watchlist/${market.id}`,
      headers: { ...jsonHeaders, cookie: member.cookie },
      payload: { watched: true, expectedAccountId: member.id },
    });
    expect(watch.statusCode, watch.body).toBe(200);
    // No order: the book is empty with its reason, a quote rejected as 마감 (#177 8항).
    const book = await get(`/api/v1/markets/${market.id}/book`, null);
    expect(data<{ marketRejectReason: string | null }>(book).marketRejectReason).toBe('closed');
    const quote = await t.app.inject({
      method: 'POST',
      url: `/api/v1/markets/${market.id}/quote`,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ outcome: 'YES', side: 'buy', timeInForce: 'ioc', qty: 1 }),
    });
    expect(data<{ status: string; rejectReason: string | null }>(quote)).toMatchObject({
      status: 'rejected',
      rejectReason: 'closed',
    });

    // No 판정 이의 (nothing provisional to dispute) …
    const dispute = await post(`/api/v1/markets/${market.id}/disputes`, member, {
      judgementVersion: 1,
      links: ['https://example.com/notice'],
      reason: '결과가 틀렸다.',
    });
    expect({ status: dispute.statusCode, error: errorOf(dispute) }).toMatchObject({
      status: 409,
      error: { code: 'DISPUTE_NOT_ALLOWED', details: { reason: 'not_provisional' } },
    });
    // … and no judgement, delay, pause or supplement: the result type stays empty (never VOID).
    expectRefused(
      await post(`${marketUrl(market.id)}/judgements`, admin, {
        result: 'VOID',
        source: null,
        voidReason: '개장 전에 사건이 취소되었다.',
        evidence: {
          links: ['https://example.com/notice'],
          collectedAt: new Date(Date.now() - MINUTE_MS).toISOString(),
        },
        description: '사건이 열리지 않았다.',
      }),
      'status',
      'not closed',
    );
    expectRefused(
      await post(`${marketUrl(market.id)}/judgement-delays`, admin, {
        reason: '출처가 발표를 미뤘다.',
        nextReviewAt: new Date(Date.now() + DAY_MS).toISOString(),
      }),
      'status',
      'not awaiting a judgement',
    );
    expectRefused(
      await post(`${marketUrl(market.id)}/pause`, admin, {
        publicNoticeConfirmed: true,
        nextNoticeAt: new Date(Date.now() + 3_600_000).toISOString(),
        reason: 'basis_change',
        note: '기준이 바뀌었다.',
      }),
      'status',
      'not open',
    );
    expectRefused(
      await post(`${marketUrl(market.id)}/supplements`, admin, {
        baseVersion: 1,
        changes: { description: '고친 배경' },
        reason: '보충한다.',
        settlementImpact: '정산에 영향이 없다.',
      }),
      'status',
      'not open or paused',
    );
    expect(await marketRow(market.id)).toMatchObject({ status: 'cancelled', resolvedResult: null });
  });

  // --- the admin on screen ----------------------------------------------------------------------
  it('asks for the admin on screen, before anything is read or written', async () => {
    const market = await scheduled();
    const foreign = await cancel(market.id, admin, { expectedAccountId: otherAdmin.id });
    expect(foreign.statusCode).toBe(403);
    expect(errorOf(foreign).details?.map((issue) => issue.path)).toEqual([['expectedAccountId']]);
    // And a write that names none is the pipe's 400 on the field.
    const unnamed = await t.app.inject({
      method: 'POST',
      url: cancelUrl(market.id),
      headers: { ...jsonHeaders, cookie: admin.cookie },
      payload: { statusEventId: String(market.statusEventId), reason: REASON },
    });
    expect(unnamed.statusCode).toBe(400);
    expect(errorOf(unnamed).details?.map((issue) => issue.path)).toEqual([['expectedAccountId']]);
    // Admins only.
    const member = await signUpTestUser(t);
    expect((await cancel(market.id, member)).statusCode).toBe(403);
    expect((await marketRow(market.id)).status).toBe('scheduled');
    expect(await requestsFor(market.id)).toEqual([]);
    expect(await cancelActionsFor(market.id)).toEqual([]);
  });

  // --- the notice (#54) -------------------------------------------------------------------------
  describe('market notifications (#54, ADR-0159; 52-5)', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    /**
     * `MarketPublisher.publishUser` watched: each `user:notification` as [account, ts, the
     * account's notifications committed when it was sent], sorted by account.
     */
    function signals() {
      const sent: [string, string, number][] = [];
      vi.spyOn(t.app.get(MarketPublisher), 'publishUser').mockImplementation(
        async (userId, event) => {
          if (event.type !== 'user:notification') return;
          const [row] = await t.db
            .select({ n: count() })
            .from(schema.notifications)
            .where(eq(schema.notifications.userId, userId));
          sent.push([userId, event.ts, row!.n]);
        },
      );
      return () => [...sent].sort(([x], [y]) => x.localeCompare(y));
    }
    /** A member who finished the onboarding. */
    async function member(): Promise<TestUser> {
      const user = await signUpTestUser(t);
      await completeOnboarding(t.db, { userId: user.id });
      return user;
    }
    /** Watch (`true`) or unwatch (`false`) through the API (`PUT /me/watchlist/:id`, #89). */
    async function setWatch(who: TestUser, marketId: string, watched: boolean) {
      const res = await t.app.inject({
        method: 'PUT',
        url: `/api/v1/me/watchlist/${marketId}`,
        headers: { ...jsonHeaders, cookie: who.cookie },
        payload: { expectedAccountId: who.id, watched },
      });
      expect(res.statusCode, res.body).toBe(200);
    }

    it('tells the SCHEDULED market’s watchers of its cancel — the acting admin too when watching (54-8) — after COMMIT; an unwatched member, another market’s watcher, a refused or re-sent cancel nothing (52-5, AC 5·6·7)', async () => {
      const market = await scheduled();
      const elsewhere = await scheduled();
      const [w, u, x] = [await member(), await member(), await member()];
      await setWatch(w, market.id, true);
      await setWatch(admin, market.id, true);
      await setWatch(u, market.id, true);
      await setWatch(u, market.id, false);
      await setWatch(x, elsewhere.id, true);
      const sent = signals();
      expectRefused(await cancel(market.id, admin, { statusEventId: '1' }), 'cancel', 'stale');
      expect(await t.db.select().from(schema.notifications)).toEqual([]);
      expect(sent()).toEqual([]);

      const res = await cancel(market.id);
      expect(res.statusCode, res.body).toBe(200);
      // The answer names nobody told (ADR-0064).
      for (const who of [w, u, x]) expect(res.body).not.toContain(who.id);
      const event = (await eventsFor(market.id)).at(-1)!;
      expect(event.type).toBe('cancelled');
      const rows = (await t.db.select().from(schema.notifications)).sort((x, y) =>
        x.userId.localeCompare(y.userId),
      );
      expect(rows.map(({ id: _id, createdAt: _at, ...row }) => row)).toEqual(
        [w.id, admin.id]
          .sort((x, y) => x.localeCompare(y))
          .map((userId) => ({
            userId,
            type: 'market_cancelled',
            category: 'market',
            params: { marketTitle: market.title },
            // The detail stays public in CANCELLED (AC 7).
            target: { kind: 'market', slug: market.slug },
            mergeKey: null,
            eventCount: 1,
            occurredAt: event.createdAt,
            readAt: null,
          })),
      );
      const keys = await t.db.select().from(schema.notificationKeys);
      expect(keys.map((key) => key.eventKey)).toEqual([
        `market_event:${String(event.id)}`,
        `market_event:${String(event.id)}`,
      ]);
      const at = event.createdAt.toISOString();
      expect(sent()).toEqual(
        [
          [w.id, at, 1],
          [admin.id, at, 1],
        ].sort(([x], [y]) => String(x).localeCompare(String(y))),
      );
      const shown = await t.app.inject({ method: 'GET', url: `/api/v1/markets/${market.slug}` });
      expect(shown.statusCode, shown.body).toBe(200);
      expect(data<Market>(shown).status).toBe('cancelled');

      // The cancel again: refused, nothing new (AC 6).
      vi.restoreAllMocks();
      const again = signals();
      expectRefused(await cancel(market.id), 'status', 'not scheduled');
      expect(await t.db.select().from(schema.notifications)).toHaveLength(2);
      expect(again()).toEqual([]);
    });
  });
});
