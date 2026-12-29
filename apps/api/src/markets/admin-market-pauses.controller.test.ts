/**
 * 거래 일시 중단·재개·조기 마감 (#114, ADR-0102; ADR-0093 decision 1 #173 items 1–4, decision 3 '#114
 * 조기 결과의 공개 시각', the owner's answers Q1·Q2 of 2026-11-02) through the admin routes against
 * the docker `test` profile: a pause by one admin — the `paused` event, the pause row, the record,
 * the published status, the close job kept, anonymous public facts (#24) — and refused for the body, the
 * status, the close by the clock and a publication instant after it; its next path taken by one
 * admin, whoever paused — 재개 back to OPEN, 조기 마감 to CLOSED with the scheduled close kept and
 * its job cancelled, each reason and review (Q1, Q2) — or to CANCELLED when no person filled (#20,
 * ADR-0117: the result type empty, the judgement refused) — with the approval request, the event,
 * the pause's end and the record, and refused for the status, the close, a pause ended since (the
 * one its author saw is named) and what the pause's reason allows (판정 불가 and an early result:
 * the early close alone); a market held for its ledger recovered by a fresh passing check in the
 * same write, refused while the check finds a difference; two pauses in a row; two writes at once;
 * the admin on screen; and the PATCH of a paused market (category and tags, never a version item).
 * The removed
 * one-admin close is admin-markets.controller.test's. And the resting orders (#178, ADR-0113): a
 * pause cancels every one of the market's — people's and the 운영 마켓메이커's — as 일시 중단 at its
 * instant, a refused one none; a `ledger_failure` pause none (an owner's cancel refused), until
 * its 재개 or 조기 마감 cancels them before the status changes. And the 거래 notices
 * (#134, ADR-0158): one `orders_cancelled` per member and pause or its end, one
 * `orders_expired` per member at an early close, none for the 운영 마켓메이커, a refusal or a
 * `ledger_failure` pause, signalled after COMMIT; a crossing fill first keeps its own notice, and
 * a partly filled order's cancel is a notice apart. And 수신 설정 (#56, ADR-0162): the pause's one
 * call filtered per notice by each member's own settings. Skips when TEST_* are unset.
 */
import { randomUUID } from 'node:crypto';
import {
  clockTimestamp,
  lockMarket,
  marketMakerAccountId,
  runMarketReconciliation,
  schema,
} from '@buddha/db';
import {
  balanceOf,
  checkOrderInvariants,
  closeTestMarket,
  completeOnboarding,
  createCategory,
  createFill,
  createMarket,
  createModerationAction,
  createOpenedMarket,
  createPausedMarket,
  createStartGrant,
  createUser,
  createWatch,
  fundMarketMakerFunds,
  ledgerAccountBalance,
  mintTestPairs,
  openOrderIntake,
  placeTestOrder,
  setBotQuoteTiming,
  setReleaseSetting,
  withLedgerGuardsOff,
} from '@buddha/db/test';
import {
  MARKET_NO_FILL_CANCEL_REASON,
  MARKET_PAUSE_DECISION_APPROVAL_KIND,
  floorToMinute,
  marketChannel,
  marketCloseJobId,
  notificationSchema,
  orderSchema,
  placeOrderResultSchema,
  type AdminMarket,
  type Market,
  type Notification,
  type Order,
  type MarketPauseReason,
  type MarketPauseReviewResult,
  type MarketPausePath,
} from '@buddha/shared';
import { Queue } from 'bullmq';
import { and, asc, count, desc, eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminGuard } from '../auth/admin.guard.js';
import { MARKETS_QUEUE, MarketJobs } from '../jobs/market-jobs.service.js';
import { MarketPublisher } from '../realtime/market-publisher.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { setNotificationSetting } from '../test/notification-settings.js';
import { hasTestInfra } from '../test/setup-env.js';
import { sleep, waitForLockWaiter, waitForMessages } from '../test/wait.js';

const jsonHeaders = { origin: 'http://localhost:3000', 'content-type': 'application/json' };
const MINUTE_MS = 60_000;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** A well-formed id that names no market. */
const NO_MARKET = '0b6f6a3e-2c1d-4c8e-9f0a-1b2c3d4e5f60';
/** A well-formed pause id that names no pause. */
const NO_PAUSE = '5c2e8b1d-7a3f-4e6b-8d0c-2f1a3b4c5d6e';

type ErrorBody = {
  error: {
    code: string;
    message: string;
    details?: { path: (string | number)[]; message: string }[];
  };
};
type Res = { statusCode: number; json: <U>() => U; body: string };

/** An ISO instant, `ms` from the epoch. */
const iso = (ms: number) => new Date(ms).toISOString();
/** A whole minute a week ahead: the close the tests' markets start from. */
const week = () => floorToMinute(Date.now()) + 7 * DAY_MS;

const NOTE = '사건 일정이 바뀌어 판정 기준을 검토한다.';
const REASON = '검토를 마쳤다.';

describe.skipIf(!hasTestInfra)('admin market pauses (integration)', () => {
  let t: TestApp;
  /** The worker's view of the `markets` queue: a plain Queue on its own client. */
  let inspector: Redis;
  let jobQueue: Queue;
  /** Pauses the markets and takes their next paths unless a test says otherwise. */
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
  const patch = (url: string, who: TestUser, payload: Record<string, unknown>) =>
    t.app.inject({
      method: 'PATCH',
      url,
      headers: { ...jsonHeaders, cookie: who.cookie },
      payload: { expectedAccountId: who.id, ...payload },
    });
  const get = (url: string, who: TestUser = admin) =>
    t.app.inject({ method: 'GET', url, headers: { cookie: who.cookie } });

  const marketUrl = (id: string) => `/api/v1/admin/markets/${id}`;
  const decisionsUrl = (id: string) => `${marketUrl(id)}/pause-decisions`;
  const noticeBody = (pauseId: string, expectedRevision = 0) => ({
    pauseId,
    expectedRevision,
    note: '안내를 다시 확인했습니다.',
    publicNoticeConfirmed: true,
    nextNoticeAt: iso(Date.now() + HOUR_MS),
  });
  const append = (id: string, body: Record<string, unknown>, who = admin) =>
    post(`${marketUrl(id)}/pause-notices`, who, body);
  /** 거래 일시 중단: a basis change and the note unless the payload says otherwise. */
  const pause = (id: string, who: TestUser = admin, payload: Record<string, unknown> = {}) =>
    post(`${marketUrl(id)}/pause`, who, {
      publicNoticeConfirmed: true,
      nextNoticeAt: iso(Date.now() + HOUR_MS),
      reason: 'basis_change',
      note: NOTE,
      ...payload,
    });
  /**
   * 재개 or 조기 마감: `decision` holds the path and, for a basis change, the review result. It names
   * the pause the admin detail shows (`shownPause`) unless the payload names another.
   */
  const decide = async (
    id: string,
    decision: Record<string, unknown>,
    who: TestUser = admin,
    payload: Record<string, unknown> = {},
  ) =>
    post(decisionsUrl(id), who, {
      pauseId: await shownPause(id),
      reason: REASON,
      ...decision,
      ...payload,
    });
  const publicDetail = (id: string) =>
    t.app.inject({ method: 'GET', url: `/api/v1/markets/${id}` });

  /**
   * A market opened at its scheduled open as the worker leaves it (`createOpenedMarket`: rule v1
   * recorded), created by `admin`, closing a week ahead unless `input` says otherwise.
   */
  async function opened(input: Parameters<typeof createOpenedMarket>[1] = {}) {
    const { market } = await createOpenedMarket(t.db, {
      createdBy: admin.id,
      categoryId: category.id,
      tags: ['중단'],
      closeAt: new Date(week()),
      ...input,
    });
    return market;
  }
  /** `opened`'s market paused by `admin` for a basis change unless `input` says otherwise. */
  async function paused(input: Parameters<typeof createPausedMarket>[1] = {}) {
    return createPausedMarket(t.db, {
      createdBy: admin.id,
      categoryId: category.id,
      tags: ['중단'],
      closeAt: new Date(week()),
      by: admin.id,
      ...input,
    });
  }

  /**
   * One fill between two members recorded on the market (`createFill`: rows only, no live order
   * left), as a trade before the pause: its early close then takes it to CLOSED, not CANCELLED
   * (#20).
   */
  const traded = (marketId: string) => createFill(t.db, { marketId, amountCoin: 50n, qty: 1 });

  /**
   * The worker's close at `close_at` (apps/worker market-close.ts → `closeMarketAtClose`, #120),
   * once the clock has passed it: OPEN or PAUSED → CLOSED with `{closedAt, source: 'job'}` and no
   * actor — CANCELLED with no fill a person's account is on (#20) — ending a paused market's pause
   * (`endPauseAtClose`) and expiring the live orders of a market not held. A close still ahead
   * skips, and fails the test.
   */
  async function workerClose(marketId: string) {
    const done = await closeTestMarket(t.db, marketId);
    expect(done).toMatchObject({ closed: true });
  }

  const data = <T>(res: Res) => res.json<{ data: T }>().data;
  const detail = (res: Res) => data<AdminMarket>(res);
  const errorOf = (res: Res) => res.json<ErrorBody>().error;

  /** An account as the admin screens name it: its id and its nickname. */
  const actorOf = async (user: TestUser) => {
    const [profile] = await t.db
      .select({ nickname: schema.profiles.nickname })
      .from(schema.profiles)
      .where(eq(schema.profiles.userId, user.id));
    return { id: user.id, nickname: profile!.nickname };
  };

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
  /** The market's pauses, the newest first. */
  async function pausesOf(marketId: string) {
    return t.db
      .select()
      .from(schema.marketPauses)
      .where(eq(schema.marketPauses.marketId, marketId))
      .orderBy(desc(schema.marketPauses.pausedAt));
  }
  /**
   * The pause a decision's author saw, as the admin detail shows it (`pause.history[0]`): the
   * market's newest pause — the lasting one while it is PAUSED — or, for a market never paused, a
   * well-formed id naming none.
   */
  async function shownPause(marketId: string) {
    const [newest] = await pausesOf(marketId);
    return newest?.id ?? NO_PAUSE;
  }
  /** The market's next-path approval requests, oldest first. */
  async function requestsFor(marketId: string) {
    return t.db
      .select()
      .from(schema.approvalRequests)
      .where(
        and(
          eq(schema.approvalRequests.kind, MARKET_PAUSE_DECISION_APPROVAL_KIND),
          eq(schema.approvalRequests.targetId, marketId),
        ),
      )
      .orderBy(asc(schema.approvalRequests.requestedAt));
  }
  /** The market's pause records, oldest first. */
  async function pauseActionsFor(marketId: string) {
    const rows = await t.db
      .select()
      .from(schema.adminActions)
      .where(eq(schema.adminActions.targetId, marketId))
      .orderBy(asc(schema.adminActions.createdAt));
    return rows.filter((row) => row.type.startsWith('market_pause'));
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

  // --- the pause --------------------------------------------------------------------------------
  it('refuses old-client or non-boolean publication confirmation before any write or event', async () => {
    const market = await opened();
    const before = {
      market: await marketRow(market.id),
      events: await eventsFor(market.id),
      pauses: await pausesOf(market.id),
      actions: await pauseActionsFor(market.id),
    };
    await listening(market.id, async (received) => {
      for (const publicNoticeConfirmed of [undefined, false, 'true']) {
        const res = await pause(market.id, admin, { publicNoticeConfirmed });
        expect(res.statusCode, res.body).toBe(400);
        expect(errorOf(res)).toMatchObject({
          code: 'VALIDATION_ERROR',
          details: [{ path: ['publicNoticeConfirmed'] }],
        });
      }
      expect({
        market: await marketRow(market.id),
        events: await eventsFor(market.id),
        pauses: await pausesOf(market.id),
        actions: await pauseActionsFor(market.id),
      }).toEqual(before);
      await sleep(50);
      expect(received).toEqual([]);
    });
  });

  it('pauses an open market at once: the event, pause, record, status published, close job kept and anonymous public pause facts', async () => {
    const market = await opened();
    // The approval (#78) registered the close job at the close; the pause leaves it (#173 item 3).
    await t.app.get(MarketJobs).scheduleClose(market.id, market.closeAt, new Date());
    await listening(market.id, async (received) => {
      const nextNoticeAt = iso(Date.now() + HOUR_MS);
      const res = await pause(market.id, admin, { note: `  ${NOTE}  `, nextNoticeAt });
      expect(res.statusCode).toBe(200);
      const answer = detail(res);
      const [row] = await pausesOf(market.id);
      const events = await eventsFor(market.id);
      expect(events.map((event) => event.type)).toEqual([
        'submitted',
        'approved',
        'opened',
        'paused',
      ]);
      const event = events.at(-1)!;
      expect(event).toMatchObject({
        actorId: admin.id,
        fromStatus: 'open',
        toStatus: 'paused',
        payload: {
          pauseId: row!.id,
          reason: 'basis_change',
          resultPublishedAt: null,
        },
      });
      expect(row).toMatchObject({
        marketId: market.id,
        reason: 'basis_change',
        note: NOTE,
        resultPublishedAt: null,
        pausedAt: event.createdAt,
        pausedBy: admin.id,
        pauseEventId: event.id,
        reviewResult: null,
        endKind: null,
        endedAt: null,
        endedBy: null,
        endEventId: null,
        endApprovalId: null,
      });
      const at = event.createdAt.toISOString();
      expect(answer).toMatchObject({
        status: 'paused',
        statusEventId: String(event.id),
        updatedAt: at,
        closeAt: market.closeAt.toISOString(),
        ruleVersion: 1,
      });
      expect(answer.events[0]).toMatchObject({ type: 'paused', actorId: admin.id });
      expect(answer.pause).toEqual({
        history: [
          {
            id: row!.id,
            reason: 'basis_change',
            note: NOTE,
            resultPublishedAt: null,
            pausedAt: at,
            notices: [{ revision: 1, note: NOTE, confirmedAt: at, nextNoticeAt }],
            pausedBy: await actorOf(admin),
            reviewResult: null,
            endKind: null,
            endedAt: null,
            endedBy: null,
            endReason: null,
          },
        ],
      });
      // The market's times stay: the close still comes at `close_at` (#173 item 3), and `open_at`
      // is the open's.
      expect(await marketRow(market.id)).toMatchObject({
        status: 'paused',
        closeAt: market.closeAt,
        openAt: market.openAt,
        statusEventId: event.id,
      });
      const actions = await pauseActionsFor(market.id);
      expect(actions).toHaveLength(1);
      expect(actions[0]).toMatchObject({
        adminId: admin.id,
        type: 'market_pause',
        targetType: 'market',
        createdAt: event.createdAt,
        payload: {
          pauseId: row!.id,
          reason: 'basis_change',
          note: NOTE,
          nextNoticeAt,
          resultPublishedAt: null,
          before: { status: 'open', closeAt: market.closeAt.toISOString() },
          after: { status: 'paused', closeAt: market.closeAt.toISOString() },
        },
      });
      // Published once after COMMIT: the PAUSED status and the event's key.
      await waitForMessages(received, 1, 'market:status of the pause');
      await sleep(100);
      expect(received.map((message) => JSON.parse(message) as unknown)).toEqual([
        {
          type: 'market:status',
          marketId: market.id,
          status: 'paused',
          resolvedResult: null,
          statusEventId: String(event.id),
          ts: at,
        },
      ]);
    });
    expect(await jobQueue.getJob(marketCloseJobId(market.id, market.closeAt))).toBeDefined();

    // #24 publishes pause facts and the note, while the operator's identity stays private.
    const pub = await publicDetail(market.slug);
    expect(pub.statusCode).toBe(200);
    expect(data<Market>(pub).status).toBe('paused');
    expect(data<Market>(pub)).not.toHaveProperty('pause');
    const [publicPause] = await pausesOf(market.id);
    expect(data<Market>(pub).judgingRecord.pauses).toEqual([
      expect.objectContaining({
        reason: 'basis_change',
        note: NOTE,
        pausedAt: publicPause!.pausedAt.toISOString(),
      }),
    ]);
    expect(pub.body).not.toContain(admin.id);
  });

  it('records an early result’s publication instant, in UTC, on the pause and its event', async () => {
    const market = await opened();
    // Ninety minutes before the pause, as the admin entered it in KST (the screen's).
    const publishedAt = new Date(Date.now() - 90 * MINUTE_MS + 123);
    const res = await pause(market.id, otherAdmin, {
      reason: 'early_result',
      note: '결과가 마감 전에 발표되었다.',
      resultPublishedAt: publishedAt.toISOString(),
    });
    expect(res.statusCode).toBe(200);
    const [row] = await pausesOf(market.id);
    expect(row).toMatchObject({ reason: 'early_result', resultPublishedAt: publishedAt });
    expect(detail(res).pause.history[0]).toMatchObject({
      reason: 'early_result',
      resultPublishedAt: publishedAt.toISOString(),
      pausedBy: await actorOf(otherAdmin),
    });
    expect((await eventsFor(market.id)).at(-1)!.payload).toEqual({
      pauseId: row!.id,
      reason: 'early_result',
      resultPublishedAt: publishedAt.toISOString(),
    });
    expect((await pauseActionsFor(market.id))[0]!.payload).toMatchObject({
      reason: 'early_result',
      resultPublishedAt: publishedAt.toISOString(),
    });
    // Any other reason records none.
    const other = await opened();
    const now = await pause(other.id, admin, { reason: 'ledger_failure' });
    expect(now.statusCode).toBe(200);
    expect(detail(now).pause.history[0]).toMatchObject({
      reason: 'ledger_failure',
      resultPublishedAt: null,
    });
  });

  it('refuses a pause for its body, then in order: status, the close by the clock, a publication after the pause', async () => {
    const market = await opened();
    // The body's own: the reason (these three only), the note, the publication instant's rule.
    const cases: [Record<string, unknown>, string, string | null][] = [
      [{ nextNoticeAt: undefined }, 'nextNoticeAt', null],
      [{ nextNoticeAt: null }, 'nextNoticeAt', null],
      [{ nextNoticeAt: '내일' }, 'nextNoticeAt', null],
      [{ nextNoticeAt: iso(Date.now() - MINUTE_MS) }, 'nextNoticeAt', 'not after now'],
      [{ reason: 'bot_stop' }, 'reason', null],
      [{ note: '   ' }, 'note', null],
      [{ note: '\u3164\u200b' }, 'note', null],
      [{ note: 'x'.repeat(501) }, 'note', null],
      [{ reason: 'early_result' }, 'resultPublishedAt', 'required'],
      [{ reason: 'early_result', resultPublishedAt: null }, 'resultPublishedAt', 'required'],
      [
        { reason: 'ledger_failure', resultPublishedAt: iso(Date.now() - MINUTE_MS) },
        'resultPublishedAt',
        'only for early_result',
      ],
      [{ reason: 'early_result', resultPublishedAt: '어제 저녁' }, 'resultPublishedAt', null],
    ];
    for (const [payload, path, message] of cases) {
      const res = await pause(market.id, admin, payload);
      expect({ payload, status: res.statusCode }).toEqual({ payload, status: 400 });
      const details = errorOf(res).details ?? [];
      expect(details.map((issue) => issue.path)).toEqual([[path]]);
      if (message !== null) expect(details[0]!.message).toBe(message);
    }
    // Not OPEN: every other status, a PAUSED market included — even past its close.
    for (const status of [
      'draft',
      'review',
      'scheduled',
      'paused',
      'closed',
      'provisional',
      'resolved',
      'cancelled',
    ] as const) {
      const other = await createMarket(t.db, {
        createdBy: admin.id,
        categoryId: category.id,
        status,
        closeAt: new Date(Date.now() - MINUTE_MS),
      });
      expectRefused(
        await pause(other.id, admin, { nextNoticeAt: iso(Date.now() - MINUTE_MS) }),
        'status',
        'not open',
      );
      expect(await pausesOf(other.id)).toEqual([]);
    }
    // Its close has come, by the clock, while the worker has not closed it (A-M3-31): before the
    // publication instant.
    const late = await createMarket(t.db, {
      createdBy: admin.id,
      categoryId: category.id,
      status: 'open',
      closeAt: new Date(Date.now() - MINUTE_MS),
    });
    expectRefused(
      await pause(late.id, admin, {
        reason: 'early_result',
        resultPublishedAt: iso(Date.now() + HOUR_MS),
        nextNoticeAt: iso(Date.now() - MINUTE_MS),
      }),
      'closeAt',
      'closed',
    );
    // Published after the pause (the database clock's instant).
    expectRefused(
      await pause(market.id, admin, {
        reason: 'early_result',
        resultPublishedAt: iso(Date.now() + HOUR_MS),
        nextNoticeAt: iso(Date.now() - MINUTE_MS),
      }),
      'resultPublishedAt',
      'after the pause',
    );
    // Nothing was written by any refusal.
    for (const id of [market.id, late.id]) {
      expect((await marketRow(id)).status).toBe('open');
      expect(await pausesOf(id)).toEqual([]);
      expect(await pauseActionsFor(id)).toEqual([]);
    }
    expect((await eventsFor(market.id)).map((event) => event.type)).toEqual([
      'submitted',
      'approved',
      'opened',
    ]);
    // A paused market is paused again by nobody: its next path is the way on.
    expect((await pause(market.id)).statusCode).toBe(200);
    expectRefused(await pause(market.id, otherAdmin), 'status', 'not open');
    expect(await pausesOf(market.id)).toHaveLength(1);
    // Unknown market.
    expect((await pause(NO_MARKET)).statusCode).toBe(404);
  });

  // --- pause notices (#462) -------------------------------------------------------------------
  it('publishes a manual ledger pause and each confirmed revision, preserving the original and the status key', async () => {
    const market = await opened();
    await createWatch(t.db, { userId: otherAdmin.id, marketId: market.id });
    const firstAt = iso(Date.now() + HOUR_MS);
    const initial = await pause(market.id, admin, {
      reason: 'ledger_failure',
      nextNoticeAt: firstAt,
    });
    expect(initial.statusCode, initial.body).toBe(200);
    const current = detail(initial).pause.history[0]!;
    const first = { revision: 1, note: NOTE, confirmedAt: current.pausedAt, nextNoticeAt: firstAt };
    expect(current.notices).toEqual([first]);
    const events = await eventsFor(market.id);
    const notifications = await t.db.select().from(schema.notifications);
    expect(notifications).toHaveLength(1);
    const body = { ...noticeBody(current.id, 1), nextNoticeAt: iso(Date.now() + 2 * HOUR_MS) };
    const publisher = t.app.get(MarketPublisher);
    const deliveries: number[] = [];
    const sent = vi.spyOn(publisher, 'publishMarket').mockImplementation(async () => {
      // A different connection already sees both records at publish time.
      deliveries.push((await pauseActionsFor(market.id)).length);
    });
    try {
      const res = await append(market.id, { ...body, note: `  ${body.note}  ` }, otherAdmin);
      expect(res.statusCode, res.body).toBe(200);
      const [latest, prior] = detail(res).pause.history[0]!.notices;
      expect(prior).toEqual(first);
      const [, action] = await pauseActionsFor(market.id);
      expect(latest).toEqual({
        revision: 2,
        confirmedAt: action!.createdAt.toISOString(),
        note: body.note,
        nextNoticeAt: body.nextNoticeAt,
      });
      expect(action).toMatchObject({
        adminId: otherAdmin.id,
        type: 'market_pause_notice',
        targetType: 'market',
        targetId: market.id,
        payload: {
          pauseId: current.id,
          revision: 2,
          note: body.note,
          nextNoticeAt: body.nextNoticeAt,
        },
      });
      const pub = await publicDetail(market.slug);
      const history = data<Market>(pub).judgingRecord.pauses;
      expect(history).toEqual(detail(res).judgingRecord.pauses);
      expect(history[0]).toMatchObject({ note: NOTE, notices: [latest, first] });
      expect(history[0]!.notices).toEqual([latest, first]);
      for (const secret of [
        current.id,
        admin.id,
        otherAdmin.id,
        action!.id,
        'adminId',
        'pauseId',
      ]) {
        expect(pub.body).not.toContain(secret);
      }
      expect(await eventsFor(market.id)).toEqual(events);
      expect(await t.db.select().from(schema.notifications)).toEqual(notifications);
      expect(deliveries).toEqual([2]);
      expect(sent.mock.calls).toEqual([
        [
          market.id,
          {
            type: 'market:status',
            marketId: market.id,
            status: 'paused',
            resolvedResult: null,
            statusEventId: detail(initial).statusEventId,
            ts: detail(initial).updatedAt,
          },
        ],
      ]);
    } finally {
      sent.mockRestore();
    }
  });

  it('adds the first notice of a pause that had none, then refuses one of a pause that ended or was replaced', async () => {
    const { market, pause: current } = await paused();
    const body = noticeBody(current.id);
    const res = await append(market.id, body);
    expect(res.statusCode, res.body).toBe(200);
    const pub = await publicDetail(market.slug);
    expect(data<Market>(pub).judgingRecord.pauses[0]).toMatchObject({
      note: current.note,
      notices: [{ revision: 1, note: body.note, nextNoticeAt: body.nextNoticeAt }],
    });
    expect(
      (await decide(market.id, { path: 'resume', reviewResult: 'judgeable' })).statusCode,
    ).toBe(200);
    expectRefused(await append(market.id, noticeBody(current.id, 1)), 'status', 'not paused');
    expect((await pause(market.id)).statusCode).toBe(200);
    expectRefused(await append(market.id, noticeBody(current.id, 1)), 'pause', 'stale');
    const renewed = data<Market>(await publicDetail(market.slug)).judgingRecord.pauses;
    expect(renewed.map((p) => p.notices.map((n) => n.note))).toEqual([[NOTE], [body.note]]);
  });

  it('requires an admin, explicit publication, a fresh revision and a future notice time before writing', async () => {
    const { market, pause: current } = await paused();
    const body = noticeBody(current.id);
    const member = await signUpTestUser(t);
    const sent = vi.spyOn(t.app.get(MarketPublisher), 'publishMarket');
    try {
      expect((await append(market.id, body, member)).statusCode).toBe(403);
      expect((await append(NO_MARKET, body)).statusCode).toBe(404);
      for (const [key, value] of [
        ['publicNoticeConfirmed', false],
        ['publicNoticeConfirmed', 'true'],
        ['note', '  '],
        ['note', '\u3164\u200b'],
        ['expectedRevision', -1],
        ['expectedRevision', undefined],
        ['nextNoticeAt', undefined],
      ] as const) {
        const res = await append(market.id, { ...body, [key]: value });
        expect(res.statusCode).toBe(400);
        expect(errorOf(res).details?.map((d) => d.path)).toEqual([[key]]);
      }
      expectRefused(
        await append(market.id, { ...body, nextNoticeAt: iso(Date.now() - MINUTE_MS) }),
        'nextNoticeAt',
        'not after now',
      );
      expectRefused(
        await append(market.id, { ...body, expectedRevision: 1 }),
        'expectedRevision',
        'stale',
      );
      expectRefused(await append(market.id, noticeBody(NO_PAUSE)), 'pause', 'stale');
      expect(await pauseActionsFor(market.id)).toEqual([]);
      expect(await t.db.select().from(schema.marketPauseNotices)).toEqual([]);
      expect(sent).not.toHaveBeenCalled();
    } finally {
      sent.mockRestore();
    }
  });

  it('rejects an update that expired while the publishing admin profile was locked', async () => {
    const { market, pause: current } = await paused();
    const holder = await t.db.$client.connect();
    let queued: Promise<Res> | undefined;
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT user_id FROM profiles WHERE user_id=$1 FOR UPDATE', [
        otherAdmin.id,
      ]);
      const nextNoticeAt = iso(Date.now() + 1500);
      queued = append(market.id, { ...noticeBody(current.id), nextNoticeAt }, otherAdmin);
      await waitForLockWaiter(holder, 'notice waiting on the profile lock');
      await holder.query('SELECT pg_sleep_until($1::timestamptz)', [nextNoticeAt]);
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
    expectRefused(await queued, 'nextNoticeAt', 'not after now');
    expect(await t.db.select().from(schema.marketPauseNotices)).toEqual([]);
    expect(await pauseActionsFor(market.id)).toEqual([]);
  });

  it('checks the role again when access is revoked while waiting for the market lock', async () => {
    const { market, pause: current } = await paused();
    const holder = await t.db.$client.connect();
    let queued: Promise<Res> | undefined;
    try {
      await holder.query('SELECT pg_advisory_lock(hashtext($1))', [market.id]);
      queued = append(market.id, noticeBody(current.id), otherAdmin);
      await waitForLockWaiter(holder, 'notice waiting on the market lock');
      await t.db
        .update(schema.profiles)
        .set({ role: 'user' })
        .where(eq(schema.profiles.userId, otherAdmin.id));
    } finally {
      await holder.query('SELECT pg_advisory_unlock_all()');
      holder.release();
    }
    expect((await queued).statusCode).toBe(403);
    expect(await pauseActionsFor(market.id)).toEqual([]);
  });

  // --- 재개 and 조기 마감 ------------------------------------------------------------------------
  it('refuses a next path in order: status, close, a stale pause, then what the pause’s reason allows, writing nothing', async () => {
    // Not PAUSED — before the pause the body names (these were never paused: it names none).
    for (const status of ['draft', 'scheduled', 'open', 'closed'] as const) {
      const other = await createMarket(t.db, {
        createdBy: admin.id,
        categoryId: category.id,
        status,
      });
      expectRefused(
        await decide(other.id, { path: 'resume', reviewResult: 'judgeable' }),
        'status',
        'not paused',
      );
    }
    const { market: basis, pause: current } = await paused();
    // The reason's rules (owner answer Q1; #173 item 4): a basis change is ended with its review
    // result, and 판정 불가 closes early alone; the other reasons carry none.
    expectRefused(await decide(basis.id, { path: 'resume' }), 'reviewResult', 'required');
    expectRefused(
      await decide(basis.id, { path: 'early_close', reviewResult: null }),
      'reviewResult',
      'required',
    );
    expectRefused(
      await decide(basis.id, { path: 'resume', reviewResult: 'not_judgeable' }),
      'path',
      'early close only',
    );
    for (const reason of ['early_result', 'ledger_failure'] as const) {
      const { market: other } = await paused({ reason });
      expectRefused(
        await decide(other.id, { path: 'resume', reviewResult: 'judgeable' }),
        'reviewResult',
        'only for basis_change',
      );
    }
    // The body's own shapes.
    for (const [payload, path] of [
      [{ path: 'reopen' }, 'path'],
      [{ path: 'resume', reviewResult: 'maybe' }, 'reviewResult'],
      [{ path: 'resume', reviewResult: 'judgeable', reason: ' ' }, 'reason'],
      [{ path: 'resume', reviewResult: 'judgeable', pauseId: 'x' }, 'pauseId'],
    ] as const) {
      const res = await decide(basis.id, payload);
      expect({ payload, status: res.statusCode }).toEqual({ payload, status: 400 });
      expect(errorOf(res).details?.map((issue) => issue.path)).toEqual([[path]]);
    }
    // A pause that is not the market's lasting one, before the reason's rules.
    expectRefused(
      await decide(basis.id, { path: 'resume' }, admin, { pauseId: NO_PAUSE }),
      'pause',
      'stale',
    );
    // Admins only, and an unknown market.
    const member = await signUpTestUser(t);
    expect(
      (await decide(basis.id, { path: 'resume', reviewResult: 'judgeable' }, member)).statusCode,
    ).toBe(403);
    expect((await decide(NO_MARKET, { path: 'resume' })).statusCode).toBe(404);
    expect(await requestsFor(basis.id)).toEqual([]);
    expect(await pauseActionsFor(basis.id)).toEqual([]);
    expect(await marketRow(basis.id)).toEqual(basis);
    expect((await pausesOf(basis.id))[0]).toEqual(current);
  });

  // A ledger failure is a fault: until its next trial the bot adds no supply, so nothing is batched.
  it.each([
    { reason: 'basis_change', decision: { reviewResult: 'judgeable' }, batched: true },
    { reason: 'ledger_failure', decision: {}, batched: false },
  ])(
    'queues the bot on the resume of a $reason pause, batched: $batched (#425)',
    async ({ reason, decision, batched }) => {
      const market = await opened();
      const send = vi
        .spyOn(t.app.get(MarketJobs), 'refreshMarketMaker')
        .mockResolvedValue(undefined);
      try {
        expect((await pause(market.id, admin, { reason })).statusCode).toBe(200);
        expect(send).not.toHaveBeenCalled();
        expect((await decide(market.id, { path: 'resume', ...decision })).statusCode).toBe(200);
        const [runtime] = await t.db
          .select()
          .from(schema.marketMakerRuntime)
          .where(eq(schema.marketMakerRuntime.marketId, market.id));
        expect(runtime!.normalDueAt !== null).toBe(batched);
        expect(send).toHaveBeenCalledExactlyOnceWith(market.id, runtime!.generation);
      } finally {
        send.mockRestore();
      }
    },
  );

  it('refuses a next path naming a pause that has ended since: stale, writing nothing', async () => {
    // The body names the pause its author saw, as #80's supplements their base version: one taken
    // on a pause since resumed, the market paused again, decides nothing of the new pause — even
    // when the new pause's reason would take the same path.
    const market = await opened();
    expect((await pause(market.id, admin, { reason: 'ledger_failure' })).statusCode).toBe(200);
    const [first] = await pausesOf(market.id);
    expect((await decide(market.id, { path: 'resume' })).statusCode).toBe(200);
    expect((await pause(market.id, otherAdmin, { reason: 'ledger_failure' })).statusCode).toBe(200);
    const [second] = await pausesOf(market.id);
    const state = async () => ({
      market: await marketRow(market.id),
      pauses: await pausesOf(market.id),
      requests: await requestsFor(market.id),
      actions: await pauseActionsFor(market.id),
      events: await eventsFor(market.id),
    });
    const before = await state();
    expect(before.requests.map((row) => row.status)).toEqual(['approved']);
    await listening(market.id, async (received) => {
      expectRefused(
        await decide(market.id, { path: 'early_close' }, admin, { pauseId: first!.id }),
        'pause',
        'stale',
      );
      expect(await state()).toEqual(before);
      await sleep(100);
      expect(received).toEqual([]);
    });
    // The pause the market shows now is the one to end.
    const closed = await decide(market.id, { path: 'early_close' }, admin, {
      pauseId: second!.id,
    });
    expect(closed.statusCode, closed.body).toBe(200);
    expect(detail(closed).pause.history[0]).toMatchObject({
      id: second!.id,
      endKind: 'early_closed',
      endedBy: await actorOf(admin),
    });
  });

  it('resumes a paused market by the admin who paused it: OPEN again, the approval request, the event, the pause ended, the record, the status published, the close job kept', async () => {
    // A ledger failure's: an early result's 재개 is refused (ADR-0223, the tests below).
    const { market, pause: current } = await paused({ reason: 'ledger_failure' });
    await t.app.get(MarketJobs).scheduleClose(market.id, market.closeAt, new Date());
    await listening(market.id, async (received) => {
      const res = await decide(market.id, { path: 'resume', reason: ' 재개가 맞다 ' });
      expect(res.statusCode, res.body).toBe(200);
      const answer = detail(res);
      const requests = await requestsFor(market.id);
      expect(requests).toHaveLength(1);
      const request = requests[0]!;
      const at = request.decidedAt!;
      expect(request).toMatchObject({
        kind: MARKET_PAUSE_DECISION_APPROVAL_KIND,
        targetType: 'market',
        targetId: market.id,
        status: 'approved',
        payload: {
          pauseId: current.id,
          path: 'resume',
          reviewResult: null,
          recovery: { holdId: expect.any(String) as unknown },
        },
        requestedBy: admin.id,
        requestReason: '재개가 맞다',
        decidedBy: admin.id,
        decisionReason: '재개가 맞다',
      });
      const event = (await eventsFor(market.id)).at(-1)!;
      expect(event).toMatchObject({
        type: 'resumed',
        actorId: admin.id,
        fromStatus: 'paused',
        toStatus: 'open',
        createdAt: at,
        payload: { pauseId: current.id, approvalId: request.id, reviewResult: null },
      });
      expect((await pausesOf(market.id))[0]).toMatchObject({
        id: current.id,
        endKind: 'resumed',
        endedAt: at,
        endedBy: admin.id,
        endEventId: event.id,
        endApprovalId: request.id,
        reviewResult: null,
      });
      expect(answer).toMatchObject({
        status: 'open',
        statusEventId: String(event.id),
        updatedAt: at.toISOString(),
      });
      expect(answer.pause.history[0]).toMatchObject({
        id: current.id,
        endKind: 'resumed',
        endedAt: at.toISOString(),
        endedBy: await actorOf(admin),
        endReason: '재개가 맞다',
      });
      // The first open's `open_at` and the scheduled close stay (the 신규 order reads the first).
      expect(await marketRow(market.id)).toMatchObject({
        status: 'open',
        openAt: market.openAt,
        closeAt: market.closeAt,
      });
      expect((await pauseActionsFor(market.id)).at(-1)).toMatchObject({
        adminId: admin.id,
        type: 'market_pause_decision',
        createdAt: at,
        payload: {
          approvalId: request.id,
          pauseId: current.id,
          path: 'resume',
          reviewResult: null,
          reason: '재개가 맞다',
          before: { status: 'paused' },
          after: { status: 'open' },
        },
      });
      // OPEN again goes back in rank: the key orders it (A-M3-19).
      await waitForMessages(received, 1, 'market:status of the resume');
      await sleep(100);
      expect(received.map((message) => JSON.parse(message) as unknown)).toEqual([
        {
          type: 'market:status',
          marketId: market.id,
          status: 'open',
          resolvedResult: null,
          statusEventId: String(event.id),
          ts: at.toISOString(),
        },
      ]);
      expect(BigInt(answer.statusEventId!)).toBeGreaterThan(BigInt(market.statusEventId!));
    });
    expect(await jobQueue.getJob(marketCloseJobId(market.id, market.closeAt))).toBeDefined();
    const pub = await publicDetail(market.id);
    expect(data<Market>(pub).status).toBe('open');
    // The reason of the end is the operators' alone.
    expect(pub.body).not.toContain('재개가 맞다');
  });

  it('closes a paused market early by one admin: CLOSED, the scheduled close kept, the close job cancelled, judged as any closed market', async () => {
    const { market, pause: current } = await paused();
    // Traded before the pause: CLOSED (the twin below has no fill and is cancelled, #20).
    await traded(market.id);
    await t.app.get(MarketJobs).scheduleClose(market.id, market.closeAt, new Date());
    await listening(market.id, async (received) => {
      const res = await decide(
        market.id,
        { path: 'early_close', reviewResult: 'not_judgeable' },
        otherAdmin,
      );
      expect(res.statusCode, res.body).toBe(200);
      const answer = detail(res);
      const [request] = await requestsFor(market.id);
      const at = request!.decidedAt!;
      const event = (await eventsFor(market.id)).at(-1)!;
      expect(event).toMatchObject({
        type: 'closed',
        actorId: otherAdmin.id,
        fromStatus: 'paused',
        toStatus: 'closed',
        createdAt: at,
        payload: {
          closedAt: at.toISOString(),
          source: 'early_close',
          pauseId: current.id,
          approvalId: request!.id,
          reviewResult: 'not_judgeable',
        },
      });
      expect((await pausesOf(market.id))[0]).toMatchObject({
        endKind: 'early_closed',
        endedAt: at,
        endedBy: otherAdmin.id,
        endEventId: event.id,
        endApprovalId: request!.id,
        reviewResult: 'not_judgeable',
      });
      // The scheduled close is a rule-version item (#80): it stays; `closedAt` is the actual one.
      expect(answer).toMatchObject({
        status: 'closed',
        closeAt: market.closeAt.toISOString(),
        statusEventId: String(event.id),
      });
      expect(answer.pause.history[0]).toMatchObject({
        endKind: 'early_closed',
        reviewResult: 'not_judgeable',
        endedBy: await actorOf(otherAdmin),
        endReason: REASON,
      });
      expect((await pauseActionsFor(market.id)).at(-1)).toMatchObject({
        adminId: otherAdmin.id,
        type: 'market_pause_decision',
        payload: {
          path: 'early_close',
          reviewResult: 'not_judgeable',
          before: { status: 'paused' },
          after: { status: 'closed', closeAt: market.closeAt.toISOString() },
        },
      });
      await waitForMessages(received, 1, 'market:status of the early close');
      await sleep(100);
      expect(received.map((message) => JSON.parse(message) as { status: string })).toEqual([
        expect.objectContaining({ status: 'closed', statusEventId: String(event.id) }),
      ]);
    });
    // The close job under the scheduled close is cancelled (hygiene).
    expect(await jobQueue.getJob(marketCloseJobId(market.id, market.closeAt))).toBeUndefined();
    // Never reopened (#173 item 4): nothing pauses or resumes it again, and the judgement takes it as
    // any closed market — VOID alone, reviewed 판정 불가 ("판정이 VOID 규칙을 따른다", #152,
    // ADR-0103; admin-market-judgements.controller.test has the rest).
    expectRefused(await pause(market.id), 'status', 'not open');
    expectRefused(
      await decide(market.id, { path: 'resume', reviewResult: 'judgeable' }),
      'status',
      'not paused',
    );
    const pub = data<Market>(await publicDetail(market.id));
    expect(pub).toMatchObject({ status: 'closed', closeAt: market.closeAt.toISOString() });
    await setReleaseSetting(t.db, {
      adminId: admin.id,
      key: 'market.dispute_window',
      status: 'test',
      value: 1_440,
      reason: '이의 기간 시험값',
    });
    const judgements = `${marketUrl(market.id)}/judgements`;
    const evidence = {
      links: ['https://example.com/schedule'],
      collectedAt: new Date(Date.now() - MINUTE_MS).toISOString(),
    };
    expectRefused(
      await post(judgements, otherAdmin, {
        result: 'NO',
        source: { priority: 0 },
        evidence,
        description: '사건 일정이 바뀌었다.',
      }),
      'result',
      'void only',
    );
    const registered = await post(judgements, otherAdmin, {
      result: 'VOID',
      source: null,
      voidReason: '조기 마감 검토에서 판정 불가로 보았다.',
      evidence,
      description: '사건 일정이 바뀌어 규칙으로 판정할 수 없다.',
    });
    expect(registered.statusCode, registered.body).toBe(200);
    const judged = await post(
      `${judgements}/${detail(registered).judgement.pending!.requestId}/approve`,
      admin,
      { reason: '판정 불가가 맞다.', eventDeadlineConfirmed: true },
    );
    expect(judged.statusCode, judged.body).toBe(200);
    expect(detail(judged)).toMatchObject({ status: 'provisional', resolvedResult: 'VOID' });
  });

  it('cancels a paused market nobody traded on at its early close: CANCELLED, the result empty, the close job cancelled, no judgement (#20)', async () => {
    // ADR-0107 결정 4 '#120·#20': PAUSED → CANCELLED, the result type empty, no judgement, 판정
    // 이의 or payout; the pause ends `early_closed` all the same, its review result kept.
    const { market, pause: current } = await paused();
    await t.app.get(MarketJobs).scheduleClose(market.id, market.closeAt, new Date());
    await listening(market.id, async (received) => {
      const res = await decide(
        market.id,
        { path: 'early_close', reviewResult: 'not_judgeable' },
        otherAdmin,
      );
      expect(res.statusCode, res.body).toBe(200);
      const answer = detail(res);
      const [request] = await requestsFor(market.id);
      const at = request!.decidedAt!;
      const event = (await eventsFor(market.id)).at(-1)!;
      expect(event).toMatchObject({
        type: 'cancelled',
        actorId: otherAdmin.id,
        fromStatus: 'paused',
        toStatus: 'cancelled',
        createdAt: at,
        payload: {
          cancelledAt: at.toISOString(),
          source: 'early_close',
          reason: MARKET_NO_FILL_CANCEL_REASON,
          pauseId: current.id,
          approvalId: request!.id,
          reviewResult: 'not_judgeable',
        },
      });
      expect((await pausesOf(market.id))[0]).toMatchObject({
        endKind: 'early_closed',
        endedAt: at,
        endedBy: otherAdmin.id,
        endEventId: event.id,
        endApprovalId: request!.id,
        reviewResult: 'not_judgeable',
      });
      expect(answer).toMatchObject({
        status: 'cancelled',
        resolvedResult: null,
        closeAt: market.closeAt.toISOString(),
        statusEventId: String(event.id),
      });
      expect((await pauseActionsFor(market.id)).at(-1)).toMatchObject({
        adminId: otherAdmin.id,
        type: 'market_pause_decision',
        payload: {
          path: 'early_close',
          before: { status: 'paused' },
          after: { status: 'cancelled' },
        },
      });
      await waitForMessages(received, 1, 'market:status of the early close');
      await sleep(100);
      // No order expired (the pause cancelled them): the status alone.
      expect(received.map((message) => JSON.parse(message) as unknown)).toEqual([
        expect.objectContaining({
          type: 'market:status',
          status: 'cancelled',
          resolvedResult: null,
          statusEventId: String(event.id),
        }),
      ]);
    });
    expect(await jobQueue.getJob(marketCloseJobId(market.id, market.closeAt))).toBeUndefined();
    // Public with its label's status (#174), and nothing follows: no pause, no next path, no
    // judgement — even a VOID one (result type empty, never VOID).
    expect(data<Market>(await publicDetail(market.id))).toMatchObject({
      status: 'cancelled',
      resolvedResult: null,
    });
    expectRefused(await pause(market.id), 'status', 'not open');
    expectRefused(
      await decide(market.id, { path: 'resume', reviewResult: 'judgeable' }),
      'status',
      'not paused',
    );
    expectRefused(
      await post(`${marketUrl(market.id)}/judgements`, otherAdmin, {
        result: 'VOID',
        source: null,
        voidReason: '조기 마감 검토에서 판정 불가로 보았다.',
        evidence: {
          links: ['https://example.com/schedule'],
          collectedAt: new Date(Date.now() - MINUTE_MS).toISOString(),
        },
        description: '사건 일정이 바뀌어 규칙으로 판정할 수 없다.',
      }),
      'status',
      'not closed',
    );
  });

  it.each([
    // Q1: a basis change reviewed 판정 가능 leaves the operator the path.
    ['basis_change', 'resume', 'judgeable', 'open'],
    // Q2: an event's schedule moved earlier — a basis change reviewed 판정 가능, closed early.
    ['basis_change', 'early_close', 'judgeable', 'closed'],
    ['basis_change', 'early_close', 'not_judgeable', 'closed'],
    // The other reasons carry no review: a ledger failure's either path is the operator's, an
    // early result's the early close alone (ADR-0223 — its 재개 is refused, the tests below).
    ['early_result', 'early_close', null, 'closed'],
    ['ledger_failure', 'resume', null, 'open'],
    ['ledger_failure', 'early_close', null, 'closed'],
  ] as const)(
    'takes a %s pause’s %s reviewed %s to %s',
    async (
      reason: MarketPauseReason,
      path: MarketPausePath,
      reviewResult: MarketPauseReviewResult | null,
      status: string,
    ) => {
      const { market } = await paused({ reason });
      // A person traded before the pause, so an early close is a CLOSED one (#20).
      await traded(market.id);
      const res = await decide(market.id, {
        path,
        ...(reviewResult === null ? {} : { reviewResult }),
      });
      expect(res.statusCode).toBe(200);
      expect(detail(res).status).toBe(status);
      expect(detail(res).pause.history[0]).toMatchObject({
        reason,
        reviewResult,
        endKind: path === 'resume' ? 'resumed' : 'early_closed',
      });
      expect((await eventsFor(market.id)).at(-1)!.type).toBe(
        path === 'resume' ? 'resumed' : 'closed',
      );
    },
  );

  // #20: with no fill, every reason and review result's early close cancels the market alike.
  it.each([
    ['basis_change', 'judgeable'],
    ['basis_change', 'not_judgeable'],
    ['early_result', null],
    ['ledger_failure', null],
  ] as const)(
    'cancels a %s pause’s early close reviewed %s when nobody traded (#20)',
    async (reason: MarketPauseReason, reviewResult: MarketPauseReviewResult | null) => {
      const { market } = await paused({ reason });
      const res = await decide(market.id, {
        path: 'early_close',
        ...(reviewResult === null ? {} : { reviewResult }),
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(detail(res)).toMatchObject({ status: 'cancelled', resolvedResult: null });
      expect(detail(res).pause.history[0]).toMatchObject({
        reason,
        reviewResult,
        endKind: 'early_closed',
      });
      expect((await eventsFor(market.id)).at(-1)).toMatchObject({
        type: 'cancelled',
        payload: { source: 'early_close', reason: MARKET_NO_FILL_CANCEL_REASON, reviewResult },
      });
    },
  );

  // ADR-0223 — the owner's answer of 2026-12-12 to ADR-0221 결과 5, '코드에서 막기': every
  // market's rules say an early result is 거래 중단 → 조기 마감 → 규칙대로 판정 (M15-D13), so an
  // `early_result` pause is not resumed.
  it('refuses the 재개 of an early_result pause, writing nothing, and closes it early as before', async () => {
    const { market, pause: current } = await paused({ reason: 'early_result' });
    await traded(market.id);
    const state = async () => ({
      market: await marketRow(market.id),
      pauses: await pausesOf(market.id),
      requests: await requestsFor(market.id),
      actions: await pauseActionsFor(market.id),
      events: await eventsFor(market.id),
    });
    const before = await state();
    await listening(market.id, async (received) => {
      // Whoever takes it, with no review result as with null: the same refusal as 판정 불가's 재개.
      expectRefused(await decide(market.id, { path: 'resume' }), 'path', 'early close only');
      expectRefused(
        await decide(market.id, { path: 'resume', reviewResult: null }, otherAdmin),
        'path',
        'early close only',
      );
      expect(await state()).toEqual(before);
      expect(before.requests).toEqual([]);
      await sleep(100);
      expect(received).toEqual([]);
    });
    // Its early close is taken as any pause's: CLOSED, the pause ended early.
    const res = await decide(market.id, { path: 'early_close' });
    expect(res.statusCode).toBe(200);
    expect(detail(res).status).toBe('closed');
    expect(detail(res).pause.history[0]).toMatchObject({
      id: current.id,
      reason: 'early_result',
      reviewResult: null,
      endKind: 'early_closed',
    });
  });

  it('refuses a next path once the close has come by the clock, and after the worker closed the market at its close', async () => {
    // #173 items 1·3: the close comes on schedule while PAUSED. Until the worker runs the market
    // is PAUSED past its close.
    const closeAt = new Date(Date.now() + 2_000);
    const { market, pause: current } = await paused({ closeAt });
    const { market: other } = await paused({ reason: 'ledger_failure', closeAt });
    await sleep(Math.max(0, closeAt.getTime() - Date.now()) + 50);
    expect((await marketRow(market.id)).status).toBe('paused');
    // The close by the clock, before a stale pause.
    expectRefused(
      await decide(market.id, { path: 'early_close', reviewResult: 'judgeable' }),
      'closeAt',
      'closed',
    );
    expectRefused(
      await decide(market.id, { path: 'resume', reviewResult: 'judgeable' }, admin, {
        pauseId: NO_PAUSE,
      }),
      'closeAt',
      'closed',
    );
    // A notice is still allowed while the ledger pause is active past its scheduled close.
    expect((await append(other.id, noticeBody(await shownPause(other.id)))).statusCode).toBe(200);
    // The worker ends it at its close (`source: 'job'`) — nobody traded, so it cancels it (#20) —
    // and ends the pause.
    await workerClose(market.id);
    expect((await pausesOf(market.id))[0]).toMatchObject({
      id: current.id,
      endKind: 'closed_at_close',
      endedBy: null,
      endApprovalId: null,
      reviewResult: null,
    });
    expectRefused(
      await decide(market.id, { path: 'early_close', reviewResult: 'judgeable' }),
      'status',
      'not paused',
    );
    expect(detail(await get(marketUrl(market.id))).pause).toEqual({
      history: [
        expect.objectContaining({ endKind: 'closed_at_close', endedBy: null, endReason: null }),
      ],
    });
    // The worker's cancel is the only end event, and no early close was recorded.
    const closes = (await eventsFor(market.id)).filter((event) =>
      ['closed', 'cancelled'].includes(event.type),
    );
    expect(closes.map((event) => [event.actorId, event.payload?.source])).toEqual([[null, 'job']]);
    expect(await requestsFor(market.id)).toEqual([]);
    expect(await pauseActionsFor(market.id)).toEqual([]);
  });

  // --- two pauses, at once, a held market ---------------------------------------------------------
  it('pauses a market again after a resume, keeping every pause and its end, the newest first', async () => {
    const market = await opened();
    await traded(market.id);
    expect((await pause(market.id, admin, { reason: 'ledger_failure' })).statusCode).toBe(200);
    expect((await decide(market.id, { path: 'resume' }, otherAdmin)).statusCode).toBe(200);
    expect((await pause(market.id, otherAdmin)).statusCode).toBe(200);
    const closed = await decide(market.id, {
      path: 'early_close',
      reviewResult: 'judgeable',
      reason: '일정이 앞당겨졌다.',
    });
    expect(closed.statusCode, closed.body).toBe(200);
    const [second, first] = await pausesOf(market.id);
    expect(detail(closed).pause.history).toEqual([
      expect.objectContaining({
        id: second!.id,
        reason: 'basis_change',
        pausedBy: await actorOf(otherAdmin),
        reviewResult: 'judgeable',
        endKind: 'early_closed',
        endedBy: await actorOf(admin),
        endReason: '일정이 앞당겨졌다.',
      }),
      expect.objectContaining({
        id: first!.id,
        reason: 'ledger_failure',
        pausedBy: await actorOf(admin),
        reviewResult: null,
        endKind: 'resumed',
        endedBy: await actorOf(otherAdmin),
        endReason: REASON,
      }),
    ]);
    expect((await eventsFor(market.id)).map((event) => event.type)).toEqual([
      'submitted',
      'approved',
      'opened',
      'paused',
      'resumed',
      'paused',
      'closed',
    ]);
    // The admin detail read on its own says the same.
    expect(detail(await get(marketUrl(market.id))).pause).toEqual(detail(closed).pause);
  });

  it('serialises two writes of one market’s pause: one pause, one notice and one next path are taken', async () => {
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

    const market = await opened();
    // Two pauses at once: the second finds the market PAUSED.
    const [pausedFirst, pausedAgain] = await inTurn(
      market.id,
      () => pause(market.id),
      () => pause(market.id, otherAdmin, { reason: 'ledger_failure' }),
    );
    expect(pausedFirst.statusCode).toBe(200);
    expectRefused(pausedAgain, 'status', 'not open');
    const body = noticeBody(await shownPause(market.id), 1);
    const [added, superseded] = await inTurn(
      market.id,
      () => append(market.id, body),
      () => append(market.id, { ...body, note: '동시에 보낸 다른 안내' }, otherAdmin),
    );
    expect(added.statusCode).toBe(200);
    expectRefused(superseded, 'expectedRevision', 'stale');
    expect(detail(await get(marketUrl(market.id))).pause.history[0]!.notices).toHaveLength(2);
    const [taken, late] = await inTurn(
      market.id,
      () => decide(market.id, { path: 'resume', reviewResult: 'judgeable' }),
      () => decide(market.id, { path: 'early_close', reviewResult: 'judgeable' }, otherAdmin),
    );
    expect(taken.statusCode).toBe(200);
    expectRefused(late, 'status', 'not paused');
    expect((await requestsFor(market.id)).map((row) => row.status)).toEqual(['approved']);
    expect((await pauseActionsFor(market.id)).map((action) => action.type)).toEqual([
      'market_pause',
      'market_pause_notice',
      'market_pause_decision',
    ]);
    expect((await eventsFor(market.id)).filter((event) => event.type === 'resumed')).toHaveLength(
      1,
    );
    expect(await pausesOf(market.id)).toHaveLength(1);
    expect((await marketRow(market.id)).status).toBe('open');
  });

  // #93, ADR-0107 결정 5: a market held for its ledger is ended by the same one action, which runs
  // the check again in its own transaction.
  it.each(['resume', 'early_close'] as const)(
    'recovers a ledger failure’s hold with a fresh passing check in the same write as its %s, and refuses while the check finds a difference',
    async (path) => {
      const market = await opened();
      const holder = async () => (await createUser(t.db, { balanceCoin: 1_000n })).user.id;
      await mintTestPairs(t.db, {
        marketId: market.id,
        yesHolderId: await holder(),
        noHolderId: await holder(),
        qty: 1,
        yesPriceCoin: 50,
      });
      await traded(market.id);
      expect((await pause(market.id, admin, { reason: 'ledger_failure' })).statusCode).toBe(200);
      /** The market's collateral moved off its ledger by `delta`: the check then finds it. */
      const tamper = (delta: number) =>
        withLedgerGuardsOff((client) =>
          client.query(
            "UPDATE balances SET available_coin = available_coin + $1 WHERE account_id = (SELECT id FROM ledger_accounts WHERE kind = 'market_collateral' AND market_id = $2)",
            [delta, market.id],
          ),
        );
      const state = async () => ({
        market: await marketRow(market.id),
        pauses: await pausesOf(market.id),
        requests: await requestsFor(market.id),
        actions: await pauseActionsFor(market.id),
        events: await eventsFor(market.id),
        holds: await t.db.select().from(schema.reconciliationHolds),
      });
      const before = await state();
      await tamper(1);
      expectRefused(await decide(market.id, { path }), 'reconciliation', 'not_passed');
      expect(await state()).toEqual(before);
      expect(before.requests).toEqual([]);
      await tamper(-1);

      const res = await decide(market.id, { path });
      expect(res.statusCode, res.body).toBe(200);
      expect(detail(res).status).toBe(path === 'resume' ? 'open' : 'closed');
      const [request] = await requestsFor(market.id);
      const holds = await t.db.select().from(schema.reconciliationHolds);
      expect(holds).toHaveLength(1);
      expect(request!.payload).toMatchObject({ recovery: { holdId: holds[0]!.id } });
      const recoveries = await t.db.select().from(schema.reconciliationRecoveries);
      expect(recoveries).toMatchObject([
        { holdId: holds[0]!.id, approvalId: request!.id, recoveredBy: admin.id },
      ]);
      expect(holds[0]).toMatchObject({
        pauseId: before.pauses[0]!.id,
        recoveredAt: recoveries[0]!.recoveredAt,
      });
      const [check] = await t.db
        .select()
        .from(schema.reconciliationResults)
        .where(eq(schema.reconciliationResults.id, recoveries[0]!.resultId));
      expect(check).toMatchObject({ passed: true, source: 'recovery', actorId: admin.id });
    },
  );

  it.each(['resume', 'early_close'] as const)(
    'recovers the hold a check opened on a market paused for another reason with its %s, once of two at the same time',
    async (path) => {
      const market = await opened();
      const holder = async () => (await createUser(t.db, { balanceCoin: 1_000n })).user.id;
      await mintTestPairs(t.db, {
        marketId: market.id,
        yesHolderId: await holder(),
        noHolderId: await holder(),
        qty: 1,
        yesPriceCoin: 50,
      });
      await traded(market.id);
      expect((await pause(market.id)).statusCode).toBe(200);
      /** The market's collateral moved off its ledger by `delta`. */
      const tamper = (delta: number) =>
        withLedgerGuardsOff((client) =>
          client.query(
            "UPDATE balances SET available_coin = available_coin + $1 WHERE account_id = (SELECT id FROM ledger_accounts WHERE kind = 'market_collateral' AND market_id = $2)",
            [delta, market.id],
          ),
        );
      await tamper(1);
      const failed = await t.db.transaction((tx) =>
        runMarketReconciliation(tx, market.id, { source: 'manual', actorId: admin.id }),
      );
      expect(failed.result.passed).toBe(false);
      const decision = { path, reviewResult: 'judgeable' };
      expectRefused(await decide(market.id, decision), 'reconciliation', 'not_passed');
      expect((await marketRow(market.id)).status).toBe('paused');
      expect(await requestsFor(market.id)).toEqual([]);
      expect(await t.db.select().from(schema.reconciliationRecoveries)).toEqual([]);
      await tamper(-1);

      const both = await Promise.all([
        decide(market.id, decision),
        decide(market.id, decision, otherAdmin),
      ]);
      expect(both.map((res) => res.statusCode).sort()).toEqual([200, 400]);
      expectRefused(
        both.find((res) => res.statusCode === 400)!,
        'status',
        'not paused',
      );
      expect((await marketRow(market.id)).status).toBe(path === 'resume' ? 'open' : 'closed');
      const requests = await requestsFor(market.id);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.payload).toMatchObject({
        recovery: { holdId: failed.hold!.id, failureResultId: String(failed.result.id) },
      });
      expect(await t.db.select().from(schema.reconciliationRecoveries)).toMatchObject([
        { holdId: failed.hold!.id, approvalId: requests[0]!.id },
      ]);
    },
  );

  // --- the admin on screen, and the PATCH -------------------------------------------------------
  it('asks every pause write for the admin on screen, before anything is read or written', async () => {
    const market = await opened();
    const { market: held } = await paused();
    for (const res of [
      await pause(market.id, admin, { expectedAccountId: otherAdmin.id }),
      await append(held.id, {
        ...noticeBody(await shownPause(held.id)),
        expectedAccountId: otherAdmin.id,
      }),
      await decide(held.id, { path: 'early_close', reviewResult: 'judgeable' }, admin, {
        expectedAccountId: otherAdmin.id,
      }),
    ]) {
      expect(res.statusCode).toBe(403);
      expect(errorOf(res).details?.map((issue) => issue.path)).toEqual([['expectedAccountId']]);
    }
    // And a write that names none is the pipe's 400 on the field.
    const unnamed = (url: string, payload: Record<string, unknown>) =>
      t.app.inject({
        method: 'POST',
        url,
        headers: { ...jsonHeaders, cookie: admin.cookie },
        payload,
      });
    for (const res of [
      await unnamed(`${marketUrl(market.id)}/pause`, {
        publicNoticeConfirmed: true,
        nextNoticeAt: iso(Date.now() + HOUR_MS),
        reason: 'basis_change',
        note: NOTE,
      }),
      await unnamed(`${marketUrl(held.id)}/pause-notices`, noticeBody(await shownPause(held.id))),
      await unnamed(decisionsUrl(held.id), {
        pauseId: await shownPause(held.id),
        path: 'resume',
        reviewResult: 'judgeable',
        reason: REASON,
      }),
    ]) {
      expect(res.statusCode).toBe(400);
      expect(errorOf(res).details?.map((issue) => issue.path)).toEqual([['expectedAccountId']]);
    }
    expect((await marketRow(market.id)).status).toBe('open');
    expect((await marketRow(held.id)).status).toBe('paused');
    expect(await requestsFor(held.id)).toEqual([]);
    expect(await pauseActionsFor(held.id)).toEqual([]);
    expect(await pauseActionsFor(market.id)).toEqual([]);
  });

  it('edits a paused market’s category and tags with the record, and refuses its version items, slug and last tag as an open market’s', async () => {
    // #172 item 14: '개장 뒤' includes the pause — category and tags change directly with the
    // person, the time and both values; the rule version's items by a supplement alone.
    const { market } = await paused();
    const politics = await createCategory(t.db, { slug: 'politics', nameKo: '정치' });
    await listening(market.id, async (received) => {
      const res = await patch(marketUrl(market.id), admin, {
        categoryId: politics.id,
        tags: ['중단 중 태그', '정치'],
      });
      expect(res.statusCode).toBe(200);
      expect(detail(res)).toMatchObject({
        status: 'paused',
        category: { slug: 'politics' },
        tags: ['중단 중 태그', '정치'],
        statusEventId: String(market.statusEventId),
      });
      const [action] = (
        await t.db
          .select()
          .from(schema.adminActions)
          .where(eq(schema.adminActions.targetId, market.id))
          .orderBy(desc(schema.adminActions.createdAt))
      ).filter((row) => row.type === 'market_update');
      expect(action).toMatchObject({
        adminId: admin.id,
        payload: {
          before: { categoryId: category.id, tags: ['중단'], status: 'paused' },
          after: { categoryId: politics.id, tags: ['중단 중 태그', '정치'], status: 'paused' },
        },
      });
      // PAUSED is public: viewers are told to refetch, the status and key unchanged.
      await waitForMessages(received, 1, 'market:status of the paused market’s edit');
      await sleep(100);
      expect(received.map((message) => JSON.parse(message) as unknown)).toEqual([
        expect.objectContaining({
          status: 'paused',
          statusEventId: String(market.statusEventId),
        }),
      ]);
    });
    // The version items, as an open market's (#80).
    const items = await patch(marketUrl(market.id), admin, {
      title: '새 제목',
      closeAt: iso(week() + DAY_MS),
    });
    expect(errorOf(items)).toEqual({
      code: 'VALIDATION_ERROR',
      message: 'title, closeAt change by a supplement alone while the market is paused',
      details: [
        { path: ['title'], message: 'supplement only while open' },
        { path: ['closeAt'], message: 'supplement only while open' },
      ],
    });
    const slug = await patch(marketUrl(market.id), admin, { slug: 'paused-slug' });
    expect(errorOf(slug)).toEqual({
      code: 'VALIDATION_ERROR',
      message: 'slug cannot change while the market is paused',
      details: [{ path: ['slug'], message: 'immutable while open' }],
    });
    const untagged = await patch(marketUrl(market.id), admin, { tags: [] });
    expect(errorOf(untagged)).toEqual({
      code: 'VALIDATION_ERROR',
      message: 'Tags cannot be removed while the market is paused',
      details: [{ path: ['tags'], message: 'required while open' }],
    });
    expect(await marketRow(market.id)).toMatchObject({
      title: market.title,
      slug: market.slug,
      closeAt: market.closeAt,
      status: 'paused',
    });
  });
  // --- the resting orders (#178) ----------------------------------------------------------------
  describe('resting orders (#178, ADR-0113)', () => {
    /** An onboarded member with 1,000 Coin. */
    async function member(): Promise<TestUser> {
      const user = await signUpTestUser(t);
      await completeOnboarding(t.db, { userId: user.id });
      await createStartGrant(t.db, { userId: user.id, amountCoin: 1_000n });
      return user;
    }
    /** A GTC order through the intake, resting. */
    async function rest(
      marketId: string,
      ownerId: string,
      input: Partial<Parameters<typeof placeTestOrder>[1]> = {},
    ) {
      const result = await placeTestOrder(t.db, { marketId, ownerId, ...input });
      if (result.kind !== 'placed' || result.order.status !== 'open') {
        throw new Error(`expected a resting order, got ${result.kind}`);
      }
      return result.order;
    }
    async function orderOf(id: string) {
      const [row] = await t.db.select().from(schema.orders).where(eq(schema.orders.id, id));
      return row!;
    }
    const expectSound = async () => expect(await checkOrderInvariants(t.db)).toEqual([]);
    const cancelAsOwner = (who: TestUser, orderId: string) =>
      post(`/api/v1/me/orders/${orderId}/cancel`, who);
    /** The member's inbox (#53), newest first: its 거래 notices (#134). */
    const inboxOf = async (who: TestUser) => {
      const res = await get('/api/v1/me/notifications', who);
      expect(res.statusCode, res.body).toBe(200);
      return notificationSchema.array().parse(data<Notification[]>(res));
    };

    beforeEach(async () => {
      await openOrderIntake(t.db, { adminId: admin.id });
    });

    it('cancels every resting order of the market at the pause, people’s and the 운영 마켓메이커’s, their locks back; a refused pause none', async () => {
      const market = await opened();
      const elsewhere = await opened();
      const [a, b] = [await member(), await member()];
      const marketMaker = await fundMarketMakerFunds(t.db, market.id, 1_000n);
      const orders = [
        await rest(market.id, a.id, { limitPriceCoin: 40, qty: 2 }),
        await rest(market.id, b.id, { outcome: 'NO', limitPriceCoin: 30 }),
        await rest(market.id, marketMaker, { limitPriceCoin: 45, qty: 3 }),
      ];
      const kept = await rest(elsewhere.id, a.id);
      // A refused pause (an early result published after it) cancels nothing.
      const refused = await pause(market.id, admin, {
        reason: 'early_result',
        resultPublishedAt: iso(Date.now() + HOUR_MS),
      });
      expectRefused(refused, 'resultPublishedAt', 'after the pause');
      expectRefused(
        await pause(market.id, admin, { nextNoticeAt: iso(Date.now() - MINUTE_MS) }),
        'nextNoticeAt',
        'not after now',
      );
      for (const order of orders) expect((await orderOf(order.id)).status).toBe('open');

      await listening(market.id, async (received) => {
        const res = await pause(market.id);
        expect(res.statusCode, res.body).toBe(200);
        const [row] = await pausesOf(market.id);
        for (const order of orders) {
          expect(await orderOf(order.id)).toMatchObject({
            status: 'cancelled',
            cancelReason: 'paused',
            filledQty: 0,
            endedAt: row!.pausedAt,
          });
        }
        // The status, then the book's signal (#179: the cancels changed the public book); a lock
        // given back has no event of its own.
        await waitForMessages(received, 2, 'market:status and market:book of the pause');
        await sleep(100);
        expect(received.map((message) => JSON.parse(message) as unknown)).toEqual([
          expect.objectContaining({ type: 'market:status', status: 'paused' }),
          {
            type: 'market:book',
            marketId: market.id,
            ts: row!.pausedAt.toISOString(),
            confirmedAt: expect.stringMatching(ISO_INSTANT) as string,
          },
        ]);
      });
      expect(await balanceOf(t.db, a.id)).toMatchObject({ availableCoin: 950n, lockedCoin: 50n });
      expect(await balanceOf(t.db, b.id)).toMatchObject({ availableCoin: 1_000n, lockedCoin: 0n });
      expect(await orderOf(kept.id)).toMatchObject({ status: 'open' });
      // The record is the pause's as before: its cancels are derived (paused, at its instant).
      const [action] = await pauseActionsFor(market.id);
      expect(Object.keys(action!.payload as object).sort()).toEqual(
        [
          'after',
          'before',
          'note',
          'pauseId',
          'reason',
          'resultPublishedAt',
          'nextNoticeAt',
        ].sort(),
      );
      await expectSound();
    });

    it.each(['pause', 'resume', 'early_close'] as const)(
      'expires an overdue bot bid during %s and signals the book without a bot notice (#424)',
      async (path) => {
        const market = await opened({
          liquiditySettings: {
            budgetCoin: 10_000n,
            maxLossCoin: 5_000n,
            b: 100,
            quantity: 20,
            safetyTicks: 1,
          },
        });
        await setBotQuoteTiming(t.db, admin.id, 2, 1);
        // A mixed batch must still notify its member. The other two cases have only a bot
        // order, so the book signal must include the expiry even without a cancellation.
        const person = path === 'resume' ? await member() : null;
        const bid = person ? await rest(market.id, person.id, { limitPriceCoin: 40 }) : null;
        const bot = (await marketMakerAccountId(t.db))!;
        const timed = await rest(market.id, bot, { limitPriceCoin: 45 });
        if (path !== 'pause') {
          const held = await pause(market.id, admin, { reason: 'ledger_failure' });
          expect(held.statusCode, held.body).toBe(200);
          expect(await orderOf(timed.id)).toEqual(timed);
        }
        const wait = timed.expiresAt!.getTime() - (await clockTimestamp(t.db)).getTime();
        if (wait > 0) await sleep(wait + 10);
        await listening(market.id, async (received) => {
          const res = path === 'pause' ? await pause(market.id) : await decide(market.id, { path });
          expect(res.statusCode, res.body).toBe(200);
          const event = (await eventsFor(market.id)).at(-1)!;
          expect(await orderOf(timed.id)).toMatchObject({
            status: 'expired',
            cancelReason: null,
            endedAt: event.createdAt,
          });
          await waitForMessages(received, 2, 'market status and book after bot expiry');
          expect(received.map((message) => JSON.parse(message) as unknown)).toEqual([
            expect.objectContaining({
              type: 'market:status',
              status: path === 'pause' ? 'paused' : path === 'resume' ? 'open' : 'cancelled',
            }),
            {
              type: 'market:book',
              marketId: market.id,
              ts: event.createdAt.toISOString(),
              confirmedAt: expect.stringMatching(ISO_INSTANT) as string,
            },
          ]);
        });
        expect(
          await ledgerAccountBalance(t.db, { kind: 'market_maker_funds', marketId: market.id }),
        ).toMatchObject({ lockedCoin: 0n });
        expect(await t.db.select().from(schema.notifications)).toMatchObject(
          person ? [{ userId: person.id, type: 'orders_cancelled' }] : [],
        );
        if (person && bid) {
          expect(await orderOf(bid.id)).toMatchObject({
            status: 'cancelled',
            cancelReason: 'paused',
          });
          expect(await inboxOf(person)).toMatchObject([
            { type: 'orders_cancelled', params: { orderCount: 1 }, target: { orderId: bid.id } },
          ]);
        }
        await expectSound();
      },
    );

    it('keeps a ledger failure’s orders locked, refusing the owner’s cancel, until its 재개 or 조기 마감 cancels them first', async () => {
      const a = await member();
      for (const path of ['resume', 'early_close'] as const) {
        const market = await opened();
        const order = await rest(market.id, a.id, { limitPriceCoin: 40, qty: 2 });
        const res = await pause(market.id, admin, { reason: 'ledger_failure' });
        expect(res.statusCode, res.body).toBe(200);
        const before = await orderOf(order.id);
        expect(before.status).toBe('open');
        const refusal = await cancelAsOwner(a, order.id);
        expect(refusal.statusCode, refusal.body).toBe(409);
        expect(errorOf(refusal)).toMatchObject({
          code: 'MARKET_NOT_OPEN',
          details: [{ path: ['market'], message: 'paused' }],
        });
        expect(await orderOf(order.id)).toEqual(before);
        expect(await balanceOf(t.db, a.id)).toMatchObject({ lockedCoin: 80n });

        // A refused decision cancels nothing.
        expectRefused(
          await decide(market.id, { path }, admin, { pauseId: NO_PAUSE }),
          'pause',
          'stale',
        );
        expect(await orderOf(order.id)).toEqual(before);

        let received: string[] = [];
        await listening(market.id, async (messages) => {
          const ended = await decide(market.id, { path });
          expect(ended.statusCode, ended.body).toBe(200);
          await waitForMessages(messages, 2, 'market:status and market:book of the recovery');
          received = messages;
        });
        const event = (await eventsFor(market.id)).at(-1)!;
        // Nobody filled the order: the early close cancels the market (#20), after the
        // recovery's cancels, as ADR-0107 결정 4 '#120·#20' has it.
        expect(event.type).toBe(path === 'resume' ? 'resumed' : 'cancelled');
        // The recovery's cancels changed the public book (#179): its signal after the status.
        expect(received.map((message) => JSON.parse(message) as unknown)).toEqual([
          expect.objectContaining({
            type: 'market:status',
            status: path === 'resume' ? 'open' : 'cancelled',
          }),
          {
            type: 'market:book',
            marketId: market.id,
            ts: event.createdAt.toISOString(),
            confirmedAt: expect.stringMatching(ISO_INSTANT) as string,
          },
        ]);
        // At the decision's instant, which is the event's: cancelled before the status changed.
        expect(await orderOf(order.id)).toMatchObject({
          status: 'cancelled',
          cancelReason: 'paused',
          endedAt: event.createdAt,
        });
        expect(await balanceOf(t.db, a.id)).toMatchObject({
          availableCoin: 1_000n,
          lockedCoin: 0n,
        });
        await expectSound();
      }
    });

    it('expires an order still live at the early close of a market not held, as the close at close_at does (#120)', async () => {
      // ADR-0107 결정 5 '#120 조기 마감과 CLOSED 뒤 재개': the early close gets the close's
      // processing. A pause cancels every order (#178), so the leftover is built by hand: an
      // order rested while the market is set back to OPEN under the lasting pause.
      const a = await member();
      const market = await opened();
      expect((await pause(market.id)).statusCode).toBe(200);
      const setStatus = (status: 'open' | 'paused') =>
        t.db.update(schema.markets).set({ status }).where(eq(schema.markets.id, market.id));
      await setStatus('open');
      const order = await rest(market.id, a.id, { limitPriceCoin: 40, qty: 2 });
      await setStatus('paused');
      let received: string[] = [];
      await listening(market.id, async (messages) => {
        const ended = await decide(market.id, { path: 'early_close', reviewResult: 'judgeable' });
        expect(ended.statusCode, ended.body).toBe(200);
        await waitForMessages(messages, 2, 'market:status and market:book of the early close');
        await sleep(100);
        received = messages;
      });
      const event = (await eventsFor(market.id)).at(-1)!;
      // The order never filled: no trade, so the early close cancels the market (#20), and the
      // expiry is the same.
      expect(event).toMatchObject({ type: 'cancelled', toStatus: 'cancelled' });
      // 만료 at the decision's instant, after the status changed — not 취소 완료(일시 중단).
      expect(await orderOf(order.id)).toMatchObject({
        status: 'expired',
        cancelReason: null,
        filledQty: 0,
        endedAt: event.createdAt,
      });
      expect(await balanceOf(t.db, a.id)).toMatchObject({
        availableCoin: 1_000n,
        lockedCoin: 0n,
      });
      expect(received.map((message) => JSON.parse(message) as unknown)).toEqual([
        expect.objectContaining({ type: 'market:status', status: 'cancelled' }),
        {
          type: 'market:book',
          marketId: market.id,
          ts: event.createdAt.toISOString(),
          confirmedAt: expect.stringMatching(ISO_INSTANT) as string,
        },
      ]);
      await expectSound();
    });

    it('serialises a pause with the owner’s cancel on the market lock: one of the two ends the order', async () => {
      const a = await member();
      for (const pauseFirst of [true, false]) {
        const market = await opened();
        const order = await rest(market.id, a.id, { limitPriceCoin: 40 });
        const observer = await t.db.$client.connect();
        let release = () => {};
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        let held = () => {};
        const holding = new Promise<void>((resolve) => {
          held = resolve;
        });
        const holder = t.db.transaction(async (tx) => {
          await lockMarket(tx, market.id);
          held();
          await gate;
        });
        try {
          await holding;
          const first = pauseFirst ? pause(market.id) : cancelAsOwner(a, order.id);
          await waitForLockWaiter(observer, 'the first write behind the market lock');
          const second = pauseFirst ? cancelAsOwner(a, order.id) : pause(market.id);
          await waitForLockWaiter(observer, 'the second write behind the market lock', 2);
          release();
          await holder;
          const answers = await Promise.all([first, second]);
          for (const res of answers) expect(res.statusCode, res.body).toBe(200);
        } finally {
          release();
          await holder.catch(() => undefined);
          observer.release();
        }
        expect(await orderOf(order.id)).toMatchObject({
          status: 'cancelled',
          cancelReason: pauseFirst ? 'paused' : 'by_owner',
        });
        expect(await balanceOf(t.db, a.id)).toMatchObject({ lockedCoin: 0n });
        // #134 (52-3): the pause's cancel notified once (the first round); the owner's own none.
        expect(await inboxOf(a)).toEqual([
          expect.objectContaining({
            type: 'orders_cancelled',
            params: expect.objectContaining({ reason: 'paused', orderCount: 1 }) as unknown,
          }),
        ]);
        await expectSound();
      }
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    /**
     * `MarketPublisher.publishUser` watched: each `user:notification` as [account, ts, the
     * account's notifications committed when it was sent] — read on another connection, so a
     * signal sent before COMMIT would count none.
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
    /** A member's order through the API (`POST /markets/:id/orders`), answered. */
    async function orderVia(who: TestUser, marketId: string, body: Record<string, unknown>) {
      const res = await t.app.inject({
        method: 'POST',
        url: `/api/v1/markets/${marketId}/orders`,
        headers: { ...jsonHeaders, cookie: who.cookie, 'idempotency-key': randomUUID() },
        payload: { expectedAccountId: who.id, outcome: 'YES', side: 'buy', qty: 1, ...body },
      });
      expect(res.statusCode, res.body).toBe(200);
      return placeOrderResultSchema.parse(data(res)).order;
    }
    /** B's IOC YES buy of one at 99: a pair mint against a resting NO bid. */
    const crossing = (who: TestUser, marketId: string) =>
      orderVia(who, marketId, { timeInForce: 'ioc', limitPriceCoin: 99 });
    /**
     * An inbox's rows sorted by type: the notices of one event share its instant, and their order
     * falls to a random id (#54 — find them by type, never by position).
     */
    const byType = (rows: readonly Notification[]) =>
      [...rows].sort((x, y) => x.type.localeCompare(y.type));
    /** The #54 notice of `type` with `params`, leading to the market's detail (54-4). */
    const marketNotice = (
      market: Pick<Market, 'slug'>,
      type: string,
      params: Record<string, unknown>,
      occurredAt?: string,
    ): unknown =>
      expect.objectContaining({
        type,
        category: 'market',
        params,
        target: { kind: 'market', slug: market.slug },
        eventCount: 1,
        readAt: null,
        ...(occurredAt === undefined ? {} : { occurredAt }),
      });

    describe('trade notifications (#134, ADR-0158)', () => {
      const notices = (type: string, params: unknown, target: unknown): unknown =>
        expect.objectContaining({ type, category: 'trade', params, target, eventCount: 1 });

      it('notifies each member once of the pause’s cancel — N = 1 its order, N > 1 the market’s ended orders — the 운영 마켓메이커 none, after COMMIT; a refused pause none', async () => {
        const market = await opened();
        const [a, b] = [await member(), await member()];
        const marketMaker = await fundMarketMakerFunds(t.db, market.id, 1_000n);
        // Nothing crosses: A's YES 40 and NO 30, B's YES 35, the bot's YES 45.
        await rest(market.id, a.id, { limitPriceCoin: 40 });
        await rest(market.id, a.id, { outcome: 'NO', limitPriceCoin: 30 });
        const bOrder = await rest(market.id, b.id, { limitPriceCoin: 35 });
        await rest(market.id, marketMaker, { limitPriceCoin: 45 });
        const sent = signals();
        const refused = await pause(market.id, admin, {
          reason: 'early_result',
          resultPublishedAt: iso(Date.now() + HOUR_MS),
        });
        expectRefused(refused, 'resultPublishedAt', 'after the pause');
        expect(await t.db.select().from(schema.notifications)).toEqual([]);
        expect(sent()).toEqual([]);

        const res = await pause(market.id);
        expect(res.statusCode, res.body).toBe(200);
        const event = (await eventsFor(market.id)).at(-1)!;
        expect(event.type).toBe('paused');
        const at = event.createdAt.toISOString();
        const params = { reason: 'paused', marketCount: 1, marketTitle: market.title };
        expect(await inboxOf(a)).toEqual([
          {
            id: expect.any(String) as unknown,
            type: 'orders_cancelled',
            category: 'trade',
            params: { ...params, orderCount: 2 },
            target: { kind: 'order_history', marketId: market.id },
            eventCount: 1,
            occurredAt: at,
            readAt: null,
          },
        ]);
        expect(await inboxOf(b)).toEqual([
          notices(
            'orders_cancelled',
            { ...params, orderCount: 1 },
            {
              kind: 'order',
              orderId: bOrder.id,
            },
          ),
        ]);
        // Every row is a member's: the bot has no inbox (53-5). Each keyed by the pause's event.
        const rows = await t.db.select().from(schema.notifications);
        expect(rows.map((row) => row.userId).sort()).toEqual([a.id, b.id].sort());
        const keys = await t.db.select().from(schema.notificationKeys);
        expect(keys.map((key) => key.eventKey)).toEqual([
          `market_event:${String(event.id)}`,
          `market_event:${String(event.id)}`,
        ]);
        // After COMMIT, one signal per notified member, each seeing its committed row.
        expect(sent()).toEqual(
          [
            [a.id, at, 1],
            [b.id, at, 1],
          ].sort(([x], [y]) => String(x).localeCompare(String(y))),
        );
      });

      it('notifies an order-only member nothing at a ledger failure’s pause, and the 일시 중단 cancel at its 재개 or 조기 마감 — the recovery (52-3)', async () => {
        for (const path of ['resume', 'early_close'] as const) {
          const a = await member();
          const market = await opened();
          const order = await rest(market.id, a.id, { limitPriceCoin: 40 });
          const sent = signals();
          expect((await pause(market.id, admin, { reason: 'ledger_failure' })).statusCode).toBe(
            200,
          );
          expect(await inboxOf(a)).toEqual([]);
          expect(sent()).toEqual([]);
          const decided = await decide(market.id, { path });
          expect(decided.statusCode, decided.body).toBe(200);
          const event = (await eventsFor(market.id)).at(-1)!;
          // Nobody filled: the early close cancels the market (#20) after the recovery's cancel.
          expect(event.type).toBe(path === 'resume' ? 'resumed' : 'cancelled');
          const at = event.createdAt.toISOString();
          expect(await inboxOf(a)).toEqual([
            {
              id: expect.any(String) as unknown,
              type: 'orders_cancelled',
              category: 'trade',
              params: {
                reason: 'paused',
                orderCount: 1,
                marketCount: 1,
                marketTitle: market.title,
              },
              target: { kind: 'order', orderId: order.id },
              eventCount: 1,
              occurredAt: at,
              readAt: null,
            },
          ]);
          expect(sent()).toEqual([[a.id, at, 1]]);
          vi.restoreAllMocks();
        }
      });

      it('notifies the early close’s 만료 per member — 시장 취소 with no person’s fill, 거래 마감 after one (52-4·52-5)', async () => {
        for (const withFill of [false, true]) {
          const [a, b] = [await member(), await member()];
          const market = await opened();
          if (withFill) await traded(market.id);
          // The leftover orders of a market not held, built by hand: a pause cancels every order.
          expect((await pause(market.id)).statusCode).toBe(200);
          const setStatus = (status: 'open' | 'paused') =>
            t.db.update(schema.markets).set({ status }).where(eq(schema.markets.id, market.id));
          await setStatus('open');
          await rest(market.id, a.id, { limitPriceCoin: 40 });
          await rest(market.id, a.id, { limitPriceCoin: 41 });
          const bOrder = await rest(market.id, b.id, { limitPriceCoin: 30 });
          await setStatus('paused');
          const sent = signals();
          const decided = await decide(market.id, {
            path: 'early_close',
            reviewResult: 'judgeable',
          });
          expect(decided.statusCode, decided.body).toBe(200);
          const event = (await eventsFor(market.id)).at(-1)!;
          const cause = withFill ? 'closed' : 'cancelled';
          expect(event.type).toBe(cause);
          const at = event.createdAt.toISOString();
          const params = { marketTitle: market.title, cause };
          expect(await inboxOf(a)).toEqual([
            {
              id: expect.any(String) as unknown,
              type: 'orders_expired',
              category: 'trade',
              params: { ...params, orderCount: 2 },
              target: { kind: 'order_history', marketId: market.id },
              eventCount: 1,
              occurredAt: at,
              readAt: null,
            },
          ]);
          expect(await inboxOf(b)).toEqual([
            notices(
              'orders_expired',
              { ...params, orderCount: 1 },
              {
                kind: 'order',
                orderId: bOrder.id,
              },
            ),
          ]);
          expect(sent()).toEqual(
            [
              [a.id, at, 1],
              [b.id, at, 1],
            ].sort(([x], [y]) => String(x).localeCompare(String(y))),
          );
          vi.restoreAllMocks();
        }
      });

      it('serialises a pause with a crossing order on the market lock: a fill first keeps its notice and the pause notifies only what was still live (AC 3·4)', async () => {
        for (const fillFirst of [false, true]) {
          const [a, b] = [await member(), await member()];
          const market = await opened();
          // A's NO bid of one at 40, which B's IOC YES buy fills whole, and a YES bid at 30
          // nothing meets.
          const bid = await rest(market.id, a.id, { outcome: 'NO', limitPriceCoin: 40 });
          const other = await rest(market.id, a.id, { limitPriceCoin: 30 });
          const observer = await t.db.$client.connect();
          let release = () => {};
          const gate = new Promise<void>((resolve) => {
            release = resolve;
          });
          let held = () => {};
          const holding = new Promise<void>((resolve) => {
            held = resolve;
          });
          const holder = t.db.transaction(async (tx) => {
            await lockMarket(tx, market.id);
            held();
            await gate;
          });
          let cross: Order;
          try {
            await holding;
            const first = fillFirst ? crossing(b, market.id) : pause(market.id);
            await waitForLockWaiter(observer, 'the first write behind the market lock');
            const second = fillFirst ? pause(market.id) : crossing(b, market.id);
            await waitForLockWaiter(observer, 'the second write behind the market lock', 2);
            release();
            await holder;
            const [one, two] = await Promise.all([first, second]);
            const [crossed, paused] = fillFirst ? [one, two] : [two, one];
            expect((paused as Res).statusCode, (paused as Res).body).toBe(200);
            cross = orderSchema.parse(crossed);
          } finally {
            release();
            await holder.catch(() => undefined);
            observer.release();
          }
          const cancelled = { reason: 'paused', marketCount: 1, marketTitle: market.title };
          const paused = marketNotice(market, 'market_paused', {
            marketTitle: market.title,
            reason: 'basis_change',
          });
          if (fillFirst) {
            expect(cross).toMatchObject({ status: 'filled', filledQty: 1 });
            expect(await orderOf(bid.id)).toMatchObject({ status: 'filled' });
            // Newest first: the pause's cancel of the one still live and, A holding the NO the
            // fill gave, the pause's market notice (#54), then the fill's notice.
            const inbox = await inboxOf(a);
            expect(byType(inbox.slice(0, 2))).toEqual([
              paused,
              notices(
                'orders_cancelled',
                { ...cancelled, orderCount: 1 },
                {
                  kind: 'order',
                  orderId: other.id,
                },
              ),
            ]);
            expect(inbox.slice(2)).toEqual([
              notices('order_filled', expect.objectContaining({ fullyFilled: true, qty: '1' }), {
                kind: 'order',
                orderId: bid.id,
              }),
            ]);
            // B holds the YES: told of the pause, as a holder (52-1).
            expect(await inboxOf(b)).toEqual([paused]);
          } else {
            // The pause first: B's order meets a paused market and fills nothing.
            expect(cross).toMatchObject({ status: 'rejected', filledQty: 0 });
            expect(await inboxOf(a)).toEqual([
              notices(
                'orders_cancelled',
                { ...cancelled, orderCount: 2 },
                {
                  kind: 'order_history',
                  marketId: market.id,
                },
              ),
            ]);
            // Nobody holds: B's order filled nothing.
            expect(await inboxOf(b)).toEqual([]);
          }
          await expectSound();
        }
      });

      it('notifies a partly filled order’s cancel apart from its fill, leading to the order that shows both (AC 7·11)', async () => {
        const [a, b] = [await member(), await member()];
        const market = await opened();
        const bid = await rest(market.id, a.id, { outcome: 'NO', limitPriceCoin: 40, qty: 3 });
        expect(await crossing(b, market.id)).toMatchObject({ status: 'filled', filledQty: 1 });
        const [filled] = await inboxOf(a);
        expect(filled).toMatchObject({
          type: 'order_filled',
          params: { qty: '1', fullyFilled: false, orderQty: '3', orderFilledQty: '1' },
          target: { kind: 'order', orderId: bid.id },
        });
        expect((await pause(market.id)).statusCode).toBe(200);
        // A second, separate notice (53-4: another type is its own), newest first — beside the
        // pause's market notice to A, who holds the NO that filled (#54, 52-1).
        const inbox = await inboxOf(a);
        expect(byType(inbox.slice(0, 2))).toEqual([
          marketNotice(market, 'market_paused', {
            marketTitle: market.title,
            reason: 'basis_change',
          }),
          notices(
            'orders_cancelled',
            { reason: 'paused', orderCount: 1, marketCount: 1, marketTitle: market.title },
            { kind: 'order', orderId: bid.id },
          ),
        ]);
        expect(inbox.slice(2)).toEqual([filled]);
        // Its target, the order's detail: what filled and what the cancel ended (#123, ADR-0141).
        const res = await get(`/api/v1/me/orders/${bid.id}`, a);
        expect(res.statusCode, res.body).toBe(200);
        expect(orderSchema.parse(data<Order>(res))).toMatchObject({
          status: 'cancelled',
          cancelReason: 'paused',
          qty: 3,
          filledQty: 1,
          cancelledQty: 2,
        });
      });
    });

    describe('market notifications (#54, ADR-0159)', () => {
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
      /** A member's rows of one type, newest first. */
      const ofType = async (who: TestUser, type: string) =>
        (await inboxOf(who)).filter((row) => row.type === type);
      /** The pause's or approved end's event: the market's last, and its instant. */
      async function lastEvent(marketId: string) {
        const event = (await eventsFor(marketId)).at(-1)!;
        return { event, at: event.createdAt.toISOString() };
      }
      /** `signals()`'s entries for `[who, at, rows]`, sorted as it sorts them. */
      const signalled = (entries: [TestUser, string, number][]) =>
        entries
          .map(([who, at, n]): [string, string, number] => [who.id, at, n])
          .sort(([x], [y]) => x.localeCompare(y));

      it('tells a pause, with its reason, to every watcher and holder — admins, the acting admin and a restricted member too; an order-only member its cancel alone; nobody unwatched, elsewhere or the bot; after COMMIT; a refused pause nothing (52-1·52-9, 53-5·53-6, 54-8, AC 2·5)', async () => {
        const market = await opened();
        const elsewhere = await opened();
        const [a, b, c, h, w, u, r, x] = [
          await member(),
          await member(),
          await member(),
          await member(),
          await member(),
          await member(),
          await member(),
          await member(),
        ];
        const marketMaker = await fundMarketMakerFunds(t.db, market.id, 1_000n);
        // H holds a YES against the bot's NO, which the bot then holds: the gate skips it (53-5).
        await rest(market.id, marketMaker, { outcome: 'NO', limitPriceCoin: 45 });
        expect(await crossing(h, market.id)).toMatchObject({ status: 'filled' });
        // A's NO bid of two at 40, one filled by B: A holds a NO with one still resting, B a YES.
        await rest(market.id, a.id, { outcome: 'NO', limitPriceCoin: 40, qty: 2 });
        expect(await crossing(b, market.id)).toMatchObject({ status: 'filled' });
        // C rests a bid nothing meets and does not watch: no holder, no watcher (52-1).
        await rest(market.id, c.id, { limitPriceCoin: 10 });
        await setWatch(w, market.id, true);
        await setWatch(a, market.id, true);
        // U watched and unwatched before the event (AC 5); X watches another market.
        await setWatch(u, market.id, true);
        await setWatch(u, market.id, false);
        await setWatch(x, elsewhere.id, true);
        // An admin (53-5) and the admin who pauses (54-8) watch it.
        await setWatch(otherAdmin, market.id, true);
        await setWatch(admin, market.id, true);
        // A restricted member who watches (53-6).
        await createWatch(t.db, { userId: r.id, marketId: market.id });
        await createModerationAction(t.db, {
          userId: r.id,
          createdBy: otherAdmin.id,
          type: 'account_restriction',
        });

        const before = await t.db.select().from(schema.notifications);
        const sent = signals();
        const refused = await pause(market.id, admin, {
          reason: 'early_result',
          resultPublishedAt: iso(Date.now() + HOUR_MS),
        });
        expectRefused(refused, 'resultPublishedAt', 'after the pause');
        expect(await t.db.select().from(schema.notifications)).toEqual(before);
        expect(sent()).toEqual([]);

        const res = await pause(market.id);
        expect(res.statusCode, res.body).toBe(200);
        // The answer names nobody told (ADR-0064).
        for (const who of [a, b, c, h, w, r]) expect(res.body).not.toContain(who.id);
        const { event, at } = await lastEvent(market.id);
        expect(event.type).toBe('paused');
        const paused = marketNotice(
          market,
          'market_paused',
          { marketTitle: market.title, reason: 'basis_change' },
          at,
        );
        for (const who of [b, h, w, r, otherAdmin, admin]) {
          expect(await inboxOf(who), who.id).toEqual([paused]);
        }
        // A watches and holds: one market notice (53-4), beside its cancel, after its fill.
        const aInbox = await inboxOf(a);
        expect(aInbox.map((row) => row.type).slice(2)).toEqual(['order_filled']);
        expect(byType(aInbox.slice(0, 2))).toEqual([
          paused,
          expect.objectContaining({ type: 'orders_cancelled', occurredAt: at }),
        ]);
        expect(await inboxOf(c)).toEqual([
          expect.objectContaining({ type: 'orders_cancelled', occurredAt: at }),
        ]);
        expect(await inboxOf(u)).toEqual([]);
        expect(await inboxOf(x)).toEqual([]);
        expect(
          await t.db
            .select()
            .from(schema.notifications)
            .where(eq(schema.notifications.userId, marketMaker)),
        ).toEqual([]);
        // Every key the pause wrote is its event's.
        const keys = await t.db
          .select()
          .from(schema.notificationKeys)
          .where(eq(schema.notificationKeys.type, 'market_paused'));
        expect(keys).toHaveLength(7);
        expect(new Set(keys.map((key) => key.eventKey))).toEqual(
          new Set([`market_event:${String(event.id)}`]),
        );
        expect(sent()).toEqual(
          signalled([
            [a, at, 3],
            [b, at, 1],
            [c, at, 1],
            [h, at, 1],
            [w, at, 1],
            [r, at, 1],
            [otherAdmin, at, 1],
            [admin, at, 1],
          ]),
        );
      });

      it('tells a ledger failure’s pause to the watchers and holders, no cancel, and its 재개 or 조기 마감 — the recovery — with the reason ledger_failure (52-8·52-9, 54-2)', async () => {
        for (const path of ['resume', 'early_close'] as const) {
          const market = await opened();
          const [a, b, w] = [await member(), await member(), await member()];
          // A holds a NO with one more resting, B a YES; W only watches.
          await rest(market.id, a.id, { outcome: 'NO', limitPriceCoin: 40, qty: 2 });
          expect(await crossing(b, market.id)).toMatchObject({ status: 'filled' });
          await setWatch(w, market.id, true);
          const sent = signals();
          expect((await pause(market.id, admin, { reason: 'ledger_failure' })).statusCode).toBe(
            200,
          );
          const pausedAt = (await lastEvent(market.id)).at;
          const paused = marketNotice(
            market,
            'market_paused',
            { marketTitle: market.title, reason: 'ledger_failure' },
            pausedAt,
          );
          for (const who of [a, b, w]) expect(await ofType(who, 'market_paused')).toEqual([paused]);
          // Its orders wait, live and locked, for the recovery: no cancel yet.
          expect(await ofType(a, 'orders_cancelled')).toEqual([]);
          expect(sent()).toEqual(
            signalled([
              [a, pausedAt, 2],
              [b, pausedAt, 1],
              [w, pausedAt, 1],
            ]),
          );
          vi.restoreAllMocks();

          const ended = signals();
          const decided = await decide(market.id, { path });
          expect(decided.statusCode, decided.body).toBe(200);
          const { event, at } = await lastEvent(market.id);
          // B's fill is a person's: the early close closes (#20).
          expect(event.type).toBe(path === 'resume' ? 'resumed' : 'closed');
          const notice =
            path === 'resume'
              ? marketNotice(
                  market,
                  'market_resumed',
                  { marketTitle: market.title, reason: 'ledger_failure' },
                  at,
                )
              : marketNotice(
                  market,
                  'market_closed',
                  { marketTitle: market.title, early: true },
                  at,
                );
          const type = path === 'resume' ? 'market_resumed' : 'market_closed';
          for (const who of [a, b, w]) expect(await ofType(who, type)).toEqual([notice]);
          // The recovery cancelled A's held order first (#134), under the same event.
          expect(await ofType(a, 'orders_cancelled')).toEqual([
            expect.objectContaining({ occurredAt: at }),
          ]);
          expect(ended()).toEqual(
            signalled([
              [a, at, 4],
              [b, at, 2],
              [w, at, 2],
            ]),
          );
          vi.restoreAllMocks();
        }
      });

      it('tells the 재개, with the ended pause’s reason, to the audience at the decision — not who unwatched during the pause, and who watched since; a re-sent 재개 nothing (52-9, 54-2, AC 5·6)', async () => {
        const market = await opened();
        const [h, b, w, u, n] = [
          await member(),
          await member(),
          await member(),
          await member(),
          await member(),
        ];
        await rest(market.id, h.id, { outcome: 'NO', limitPriceCoin: 40 });
        expect(await crossing(b, market.id)).toMatchObject({ status: 'filled' });
        await setWatch(w, market.id, true);
        await setWatch(u, market.id, true);
        expect((await pause(market.id)).statusCode).toBe(200);
        const pausedAt = (await lastEvent(market.id)).at;
        // During the pause: U unwatches, N watches.
        await setWatch(u, market.id, false);
        await setWatch(n, market.id, true);
        const sent = signals();
        const resume = await decide(market.id, { path: 'resume', reviewResult: 'judgeable' });
        expect(resume.statusCode, resume.body).toBe(200);
        const { event, at } = await lastEvent(market.id);
        expect(event.type).toBe('resumed');
        const resumed = marketNotice(
          market,
          'market_resumed',
          { marketTitle: market.title, reason: 'basis_change' },
          at,
        );
        for (const who of [h, b, w, n])
          expect(await ofType(who, 'market_resumed')).toEqual([resumed]);
        expect(await inboxOf(u)).toEqual([
          marketNotice(
            market,
            'market_paused',
            { marketTitle: market.title, reason: 'basis_change' },
            pausedAt,
          ),
        ]);
        expect(await inboxOf(n)).toEqual([resumed]);
        expect(sent()).toEqual(
          signalled([
            [h, at, 3],
            [b, at, 2],
            [w, at, 2],
            [n, at, 1],
          ]),
        );
        vi.restoreAllMocks();

        // The 재개 again: refused, nothing written or signalled (AC 6).
        const rows = await t.db.select().from(schema.notifications);
        const again = signals();
        expectRefused(
          await decide(market.id, { path: 'resume', reviewResult: 'judgeable' }),
          'status',
          'not paused',
        );
        expect(await t.db.select().from(schema.notifications)).toEqual(rows);
        expect(again()).toEqual([]);
      });

      it('filters a pause’s one call per notice by each member’s own settings — 거래 off keeps the 시장 notice, 시장 off keeps the cancel — and a category turned on again gets the 재개 (#56, ADR-0162; 52-22)', async () => {
        const market = await opened();
        const [a, c] = [await member(), await member()];
        // Both rest a bid nothing meets and watch: each would get both notices of the pause.
        const aOrder = await rest(market.id, a.id, { outcome: 'NO', limitPriceCoin: 30 });
        const cOrder = await rest(market.id, c.id, { outcome: 'NO', limitPriceCoin: 30 });
        await setWatch(a, market.id, true);
        await setWatch(c, market.id, true);
        await setNotificationSetting(t, a, 'trade', false);
        await setNotificationSetting(t, c, 'market', false);

        const sent = signals();
        expect((await pause(market.id)).statusCode).toBe(200);
        const pausedAt = (await lastEvent(market.id)).at;
        // Both orders were cancelled as always; each member got only its on category's notice.
        expect((await orderOf(aOrder.id)).status).toBe('cancelled');
        expect((await orderOf(cOrder.id)).status).toBe('cancelled');
        const paused = marketNotice(
          market,
          'market_paused',
          { marketTitle: market.title, reason: 'basis_change' },
          pausedAt,
        );
        expect(await inboxOf(a)).toEqual([paused]);
        expect(await inboxOf(c)).toEqual([
          expect.objectContaining({
            type: 'orders_cancelled',
            category: 'trade',
            target: { kind: 'order', orderId: cOrder.id },
            occurredAt: pausedAt,
          }),
        ]);
        expect(sent()).toEqual(
          signalled([
            [a, pausedAt, 1],
            [c, pausedAt, 1],
          ]),
        );
        vi.restoreAllMocks();

        // C turns 시장 on again: the 재개 reaches both (A's 시장 was on all along).
        await setNotificationSetting(t, c, 'market', true);
        expect(
          (await decide(market.id, { path: 'resume', reviewResult: 'judgeable' })).statusCode,
        ).toBe(200);
        const resumedAt = (await lastEvent(market.id)).at;
        const resumed = marketNotice(
          market,
          'market_resumed',
          { marketTitle: market.title, reason: 'basis_change' },
          resumedAt,
        );
        expect(await ofType(a, 'market_resumed')).toEqual([resumed]);
        expect(await ofType(c, 'market_resumed')).toEqual([resumed]);
        // The pause's notice C did not get stays never made (52-22: no catch-up).
        expect(await ofType(c, 'market_paused')).toEqual([]);
      });

      it('tells an early close as 조기 마감 to the watchers and holders, and one with no person’s fill as 시장 취소 to its watchers, never both (52-5·52-8)', async () => {
        for (const withFill of [true, false]) {
          const market = await opened();
          const [a, b, w] = [await member(), await member(), await member()];
          if (withFill) {
            await rest(market.id, a.id, { outcome: 'NO', limitPriceCoin: 40 });
            expect(await crossing(b, market.id)).toMatchObject({ status: 'filled' });
          }
          await setWatch(w, market.id, true);
          expect((await pause(market.id)).statusCode).toBe(200);
          const sent = signals();
          const decided = await decide(market.id, {
            path: 'early_close',
            reviewResult: 'judgeable',
          });
          expect(decided.statusCode, decided.body).toBe(200);
          const { event, at } = await lastEvent(market.id);
          expect(event.type).toBe(withFill ? 'closed' : 'cancelled');
          if (withFill) {
            const closed = marketNotice(
              market,
              'market_closed',
              { marketTitle: market.title, early: true },
              at,
            );
            for (const who of [a, b, w]) {
              expect(await ofType(who, 'market_closed')).toEqual([closed]);
              expect(await ofType(who, 'market_cancelled')).toEqual([]);
            }
            expect(sent()).toEqual(
              signalled([
                [a, at, 3],
                [b, at, 2],
                [w, at, 2],
              ]),
            );
          } else {
            expect(await ofType(w, 'market_cancelled')).toEqual([
              marketNotice(market, 'market_cancelled', { marketTitle: market.title }, at),
            ]);
            expect(await ofType(w, 'market_closed')).toEqual([]);
            expect(await inboxOf(a)).toEqual([]);
            expect(await inboxOf(b)).toEqual([]);
            expect(sent()).toEqual(signalled([[w, at, 2]]));
          }
          vi.restoreAllMocks();
        }
      });
    });
  });
});
