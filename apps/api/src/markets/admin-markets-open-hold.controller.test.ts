/**
 * 공개 직전 재확인과 공개 보류 (#406, ADR-0228; N07 §4.4, M15-D12·D9·D14) through the admin routes
 * against the docker `test` profile: a due 개장 예정 market the open's re-check holds shows '공개
 * 보류' with its reasons on the admin detail and list while members keep seeing 개장 예정 — a
 * 승인 버전 changed after the approval (AC1), a treasury shortfall no reason releases (AC2), no
 * liquidity setting (AC3); a 담당 관리자 who lost the admin role is a '공개 준비 경고' that holds
 * nothing (AC4); a market scheduled before #406 opens at its time (AC5); and the '결과 선공개 의심'
 * hold, set by one admin and released by one, with its records. The worker's open is run as its
 * job runs it (`openScheduledMarket`, source `job`). Skips when TEST_* are unset.
 */
import {
  clockTimestamp,
  lockMarket,
  openScheduledMarket,
  schema,
  type OpenSkipReason,
} from '@buddha/db';
import {
  completeOnboarding,
  createMarket,
  createScheduledMarket,
  createSeedScheduledMarket,
  forceContentVersionForTest,
  prepareMarketMakerOpening,
} from '@buddha/db/test';
import {
  KNOWN_RESULT_HOLD_ACTIVE,
  KNOWN_RESULT_HOLD_CHANGED,
  KNOWN_RESULT_HOLD_NOT_ACTIVE,
  OPEN_RECHECK_VERSION,
  adminMarketOpeningsSchema,
  marketOpenJobId,
  type AdminMarket,
  type AdminMarketSummary,
} from '@buddha/shared';
import { Queue } from 'bullmq';
import { asc, eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AdminGuard } from '../auth/admin.guard.js';
import { MARKETS_QUEUE } from '../jobs/market-jobs.service.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { hasTestInfra } from '../test/setup-env.js';

const jsonHeaders = { origin: 'http://localhost:3000', 'content-type': 'application/json' };
const MINUTE_MS = 60_000;

type ErrorBody = {
  error: { code: string; details?: { path: (string | number)[]; message: string }[] };
};
type Res = { statusCode: number; json: <U>() => U };

describe.skipIf(!hasTestInfra)('admin market 공개 보류 (#406, integration)', () => {
  let t: TestApp;
  let inspector: Redis;
  let jobQueue: Queue;
  let first: TestUser;
  let second: TestUser;

  beforeAll(async () => {
    t = await createTestApp();
    inspector = new Redis(process.env.TEST_REDIS_URL!, { maxRetriesPerRequest: null });
    jobQueue = new Queue(MARKETS_QUEUE, { connection: inspector });
  });
  afterAll(async () => {
    await jobQueue?.close();
    await inspector?.quit();
    await t?.close();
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
    first = await makeAdmin();
    second = await makeAdmin();
  });

  const post = (url: string, who: TestUser, payload: Record<string, unknown> = {}) =>
    t.app.inject({
      method: 'POST',
      url,
      headers: { ...jsonHeaders, cookie: who.cookie },
      payload: { expectedAccountId: who.id, ...payload },
    });
  const get = (url: string, who: TestUser = first) =>
    t.app.inject({ method: 'GET', url, headers: { cookie: who.cookie } });
  const marketUrl = (id: string) => `/api/v1/admin/markets/${id}`;
  const openingsUrl = '/api/v1/admin/market-openings';
  async function openings() {
    const res = await get(openingsUrl);
    expect(res.statusCode, res.body).toBe(200);
    return adminMarketOpeningsSchema.parse(res.json<{ data: unknown }>().data);
  }
  const detail = async (id: string) =>
    (await get(marketUrl(id))).json<{ data: AdminMarket }>().data;
  const listed = async (id: string) => {
    const res = await get('/api/v1/admin/markets?limit=100');
    expect(res.statusCode).toBe(200);
    return res.json<{ data: AdminMarketSummary[] }>().data.find((item) => item.id === id);
  };
  const errorOf = (res: Res) => res.json<ErrorBody>().error;
  /** The id of the hold a write's answer shows, as the release dialog reads it. */
  const holdIdOf = (res: Res) =>
    res.json<{ data: AdminMarket }>().data.openReadiness.knownResultHold!.id;
  /** What a member sees: 개장 예정, and nothing of the 공개 보류. */
  async function expectMemberSeesScheduled(id: string) {
    const res = await t.app.inject({ method: 'GET', url: `/api/v1/markets/${id}` });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ data: Record<string, unknown> }>().data;
    expect(body['status']).toBe('scheduled');
    expect(body).not.toHaveProperty('openReadiness');
    expect(JSON.stringify(body)).not.toContain('hold');
  }

  /** The worker's open, as its `market.open` job and per-minute scan run it. */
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

  async function actionsFor(marketId: string) {
    return t.db
      .select()
      .from(schema.adminActions)
      .where(eq(schema.adminActions.targetId, marketId))
      .orderBy(asc(schema.adminActions.createdAt));
  }
  async function eventsFor(marketId: string) {
    return t.db
      .select()
      .from(schema.marketEvents)
      .where(eq(schema.marketEvents.marketId, marketId))
      .orderBy(asc(schema.marketEvents.id));
  }

  it('restricts opening and funding checks to administrators (#429)', async () => {
    const user = await signUpTestUser(t);
    await completeOnboarding(t.db, { userId: user.id });
    expect((await t.app.inject({ method: 'GET', url: openingsUrl })).statusCode).toBe(401);
    expect((await get(openingsUrl, user)).statusCode).toBe(403);
    expect((await openings()).markets).toEqual([]);
  });

  it('keeps an old hold visible beyond the first page and orders upcoming markets by time (#429)', async () => {
    const now = Date.now();
    const old = await createMarket(t.db, { status: 'scheduled', assignedAdminId: first.id });
    await createMarket(t.db, { status: 'draft', createdBy: first.id });
    for (let n = 21; n > 0; n--) {
      await createScheduledMarket(t.db, {
        scheduledOpenAt: new Date(now + n * MINUTE_MS),
        assignedAdminId: first.id,
      });
    }
    const { markets, asOf } = await openings();
    expect(Date.parse(asOf)).toBeGreaterThanOrEqual(now);
    expect(markets).toHaveLength(22);
    expect(markets[0]).toMatchObject({
      id: old.id,
      title: old.title,
      openReadiness: { hold: { reasons: ['liquidity_missing'] } },
      budget: { requiredCoin: null, reason: 'liquidity_missing' },
    });
    const upcoming = markets.slice(1);
    expect(upcoming.map((row) => row.scheduledOpenAt)).toEqual(
      Array.from({ length: 21 }, (_, i) => new Date(now + (i + 1) * MINUTE_MS).toISOString()),
    );
    expect(upcoming.every((row) => row.openReadiness.hold === null)).toBe(true);
    expect(await openings().then((page) => page.markets)).toEqual(markets);
  });

  it('AC5: shows a due market nothing holds as waiting, then 확인 대기 once the worker has not reached it, and opens it as before', async () => {
    // An approval from before #399 (no 승인 버전), no attempt row: a market scheduled before #406.
    // Due a minute ago, it waits for the open: no 공개 보류 (ADR-0228 I-12).
    const { market } = await createScheduledMarket(t.db, { assignedAdminId: first.id });
    expect((await detail(market.id)).openReadiness).toEqual({
      hold: null,
      knownResultHold: null,
      warnings: [],
    });
    // Due ten minutes and approved twenty minutes ago, never attempted: the worker has not
    // reached it.
    const now = Date.now();
    const { market: stale } = await createScheduledMarket(t.db, {
      assignedAdminId: first.id,
      submittedAt: new Date(now - 20 * MINUTE_MS),
      scheduledOpenAt: new Date(now - 10 * MINUTE_MS),
    });
    expect((await detail(stale.id)).openReadiness).toEqual({
      hold: {
        reasons: ['not_checked'],
        checkedAt: null,
        recheckVersion: null,
        requiredCoin: null,
        availableCoin: null,
      },
      knownResultHold: null,
      warnings: [],
    });
    expect((await listed(stale.id))?.openReadiness.hold?.reasons).toEqual(['not_checked']);
    expect((await openings()).markets.map((row) => row.openReadiness.hold?.reasons)).toEqual([
      ['not_checked'],
      undefined,
    ]);
    await prepareMarketMakerOpening(t.db, market.id);
    expect(await workerOpen(market.id)).toBe('opened');
    const opened = await detail(market.id);
    expect(opened.status).toBe('open');
    expect(opened.openReadiness).toEqual({ hold: null, knownResultHold: null, warnings: [] });
  });

  it('AC1: holds a market whose 내용 버전 moved after its approval and says so on the detail and list', async () => {
    const { market } = await createScheduledMarket(t.db, {
      approvedVersion: 'current',
      assignedAdminId: first.id,
    });
    await prepareMarketMakerOpening(t.db, market.id);
    await forceContentVersionForTest(market.id, market.contentVersion + 1);
    expect(await workerOpen(market.id)).toBe('approved_version_mismatch');
    const shown = await detail(market.id);
    expect(shown.status).toBe('scheduled');
    expect(shown.openReadiness.hold).toMatchObject({
      reasons: ['approved_version_mismatch'],
      recheckVersion: OPEN_RECHECK_VERSION,
    });
    expect(shown.openReadiness.hold?.checkedAt).not.toBeNull();
    expect((await listed(market.id))?.openReadiness.hold?.reasons).toEqual([
      'approved_version_mismatch',
    ]);
    await expectMemberSeesScheduled(market.id);
  });

  it('AC2: holds a market the treasury cannot fund, which no reason releases, and opens it once funded', async () => {
    const { market: funded } = await createScheduledMarket(t.db, { assignedAdminId: first.id });
    const { market: short } = await createScheduledMarket(t.db, { assignedAdminId: first.id });
    await prepareMarketMakerOpening(t.db, funded.id);
    await prepareMarketMakerOpening(t.db, short.id);
    const before = await openings();
    expect(before.markets.map((row) => row.budget)).toEqual(
      Array(2).fill({ requiredCoin: '10000', availableCoin: '10000', reason: null }),
    );
    expect(await workerOpen(funded.id)).toBe('opened');
    expect((await openings()).markets).toMatchObject([
      {
        id: short.id,
        budget: { requiredCoin: '10000', availableCoin: '0', reason: 'treasury_insufficient' },
      },
    ]);
    expect(await workerOpen(short.id)).toBe('treasury_insufficient');
    expect((await openings()).markets[0]?.openReadiness).toEqual(
      (await detail(short.id)).openReadiness,
    );
    expect((await detail(short.id)).openReadiness.hold).toMatchObject({
      reasons: ['treasury_insufficient'],
      requiredCoin: '10000',
      availableCoin: '0',
    });
    // No route releases a shortfall: the release asks for a hold, and there is none.
    const none = await post(`${marketUrl(short.id)}/known-result-hold/release`, second, {
      holdId: '1',
      reason: '예산 부족을 풀어 주세요',
    });
    expect(none.statusCode).toBe(400);
    expect(errorOf(none).details).toEqual([
      { path: ['knownResultHold'], message: KNOWN_RESULT_HOLD_NOT_ACTIVE },
    ]);
    // A hold set and released releases that hold alone.
    const set = await post(`${marketUrl(short.id)}/known-result-hold`, first, {
      reason: '제보 확인 중',
    });
    expect(set.statusCode).toBe(200);
    expect(
      (
        await post(`${marketUrl(short.id)}/known-result-hold/release`, second, {
          holdId: holdIdOf(set),
          reason: '확인함',
        })
      ).statusCode,
    ).toBe(200);
    expect(await workerOpen(short.id)).toBe('treasury_insufficient');
    await expectMemberSeesScheduled(short.id);
    await prepareMarketMakerOpening(t.db, short.id);
    expect(await workerOpen(short.id)).toBe('opened');
  });

  it('AC3: shows a market with no liquidity setting held for it, read live as the scan leaves it out', async () => {
    const legacy = await createMarket(t.db, { status: 'scheduled', assignedAdminId: first.id });
    expect((await detail(legacy.id)).openReadiness.hold?.reasons).toEqual(['liquidity_missing']);
    expect((await listed(legacy.id))?.openReadiness.hold?.reasons).toEqual(['liquidity_missing']);
    // Asked directly (a stray job), the open records every reason it finds — here the risk stage
    // settings are undecided too.
    expect(await workerOpen(legacy.id)).toBe('liquidity_missing');
    expect((await detail(legacy.id)).openReadiness.hold).toMatchObject({
      reasons: ['liquidity_missing', 'risk_settings_missing'],
      recheckVersion: OPEN_RECHECK_VERSION,
    });
  });

  it('refuses a reschedule to an instant come of a market with no liquidity setting, a 결과 선공개 의심 hold or not (#406 review)', async () => {
    const legacy = await createMarket(t.db, { status: 'scheduled', assignedAdminId: first.id });
    const minute = Math.floor(Date.now() / MINUTE_MS) * MINUTE_MS;
    const reschedule = (minutesAgo: number) =>
      post(`${marketUrl(legacy.id)}/reschedule`, first, {
        scheduledOpenAt: new Date(minute - minutesAgo * MINUTE_MS).toISOString(),
        reason: '개장 시각을 앞당긴다',
      });
    const expectRefused = (res: Res) => {
      expect(res.statusCode).toBe(422);
      expect(errorOf(res)).toMatchObject({
        code: 'OPEN_ITEMS_MISSING',
        details: [{ path: ['liquidity'], message: 'required' }],
      });
    };
    expectRefused(await reschedule(2));
    // The hold sorts before `liquidity_missing` among the attempt's reasons: refused alike.
    const set = await post(`${marketUrl(legacy.id)}/known-result-hold`, first, {
      reason: '발표가 이미 났다는 제보',
    });
    expect(set.statusCode).toBe(200);
    expectRefused(await reschedule(3));
    const after = await detail(legacy.id);
    expect(after.scheduledOpenAt).toBe(legacy.scheduledOpenAt!.toISOString());
    expect(after.openReadiness.hold?.reasons).toEqual(['known_result_hold', 'liquidity_missing']);
    expect((await actionsFor(legacy.id)).map((row) => row.type)).toEqual([
      'market_known_result_hold_set',
    ]);
  });

  it('AC4: warns when the 담당 관리자 — stored or the approver — lost the admin role, and opens anyway', async () => {
    const stored = await makeAdmin();
    const approver = await makeAdmin();
    const { market: named } = await createScheduledMarket(t.db, {
      assignedAdminId: stored.id,
      scheduledOpenAt: new Date(Date.now() + 60 * MINUTE_MS),
    });
    // One approved before #401 stores none and reads its approver (ADR-0222 I-3).
    const { market: legacy } = await createScheduledMarket(t.db, {
      assignedAdminId: null,
      approvedBy: approver.id,
    });
    for (const id of [named.id, legacy.id]) {
      expect((await detail(id)).openReadiness.warnings).toEqual([]);
    }
    await t.db
      .update(schema.profiles)
      .set({ role: 'user' })
      .where(eq(schema.profiles.userId, stored.id));
    await t.db
      .update(schema.profiles)
      .set({ role: 'user' })
      .where(eq(schema.profiles.userId, approver.id));
    const shown = await detail(named.id);
    expect(shown.assignedAdmin).toMatchObject({
      id: stored.id,
      source: 'assigned',
      isAdmin: false,
    });
    expect(shown.openReadiness).toMatchObject({
      hold: null,
      warnings: ['assigned_admin_not_admin'],
    });
    expect((await listed(named.id))?.openReadiness.warnings).toEqual(['assigned_admin_not_admin']);
    const approved = await detail(legacy.id);
    expect(approved.assignedAdmin).toMatchObject({ id: approver.id, source: 'approver' });
    expect(approved.openReadiness.warnings).toEqual(['assigned_admin_not_admin']);
    // A warning, not a hold (ADR-0228 I-5).
    await prepareMarketMakerOpening(t.db, legacy.id);
    expect(await workerOpen(legacy.id)).toBe('opened');
    expect((await detail(legacy.id)).openReadiness.warnings).toEqual([]);
  });

  it('holds a market on a 결과 선공개 의심 set by one admin, released by another, with their records', async () => {
    const { market } = await createScheduledMarket(t.db, { assignedAdminId: first.id });
    await prepareMarketMakerOpening(t.db, market.id);
    const set = await post(`${marketUrl(market.id)}/known-result-hold`, first, {
      reason: '발표가 이미 났다는 제보',
    });
    expect(set.statusCode).toBe(200);
    const held = set.json<{ data: AdminMarket }>().data;
    expect(held.openReadiness.knownResultHold?.id).toMatch(/^[1-9][0-9]*$/);
    expect(held.openReadiness.knownResultHold).toMatchObject({
      setBy: { id: first.id },
      reason: '발표가 이미 났다는 제보',
      source: 'admin',
    });
    expect(held.openReadiness.hold?.reasons).toEqual(['known_result_hold']);
    expect(held.review.log[0]).toMatchObject({
      type: 'known_result_hold_set',
      actor: { id: first.id },
      reason: '발표가 이미 났다는 제보',
    });
    // One at a time.
    const again = await post(`${marketUrl(market.id)}/known-result-hold`, second, {
      reason: '다시',
    });
    expect(again.statusCode).toBe(400);
    expect(errorOf(again).details).toEqual([
      { path: ['knownResultHold'], message: KNOWN_RESULT_HOLD_ACTIVE },
    ]);
    expect(await workerOpen(market.id)).toBe('known_result_hold');
    expect((await listed(market.id))?.openReadiness.hold?.reasons).toEqual(['known_result_hold']);
    await expectMemberSeesScheduled(market.id);

    const released = await post(`${marketUrl(market.id)}/known-result-hold/release`, second, {
      holdId: held.openReadiness.knownResultHold!.id,
      reason: '제보가 사실이 아님을 확인',
    });
    expect(released.statusCode).toBe(200);
    const after = released.json<{ data: AdminMarket }>().data;
    expect(after.openReadiness.knownResultHold).toBeNull();
    // Released, nothing holds it: it waits for the next check, which the release asks for at once
    // (no 공개 보류 meanwhile, ADR-0228 I-12).
    expect(after.openReadiness.hold).toBeNull();
    expect((await jobQueue.getJobs(['delayed', 'waiting'])).map((job) => job.id)).toContain(
      marketOpenJobId(market.id, new Date(market.scheduledOpenAt!)),
    );
    expect((await actionsFor(market.id)).map((row) => [row.type, row.adminId])).toEqual([
      ['market_known_result_hold_set', first.id],
      ['market_known_result_hold_release', second.id],
    ]);
    const events = (await eventsFor(market.id)).filter((e) => e.type.startsWith('known_result'));
    expect(events.map((event) => [event.type, event.fromStatus, event.toStatus])).toEqual([
      ['known_result_hold_set', null, null],
      ['known_result_hold_released', null, null],
    ]);
    expect(events[1]!.payload).toMatchObject({
      reason: '제보가 사실이 아님을 확인',
      setBy: first.id,
    });
    expect(await workerOpen(market.id)).toBe('opened');
  });

  it('sets the hold in review or 개장 예정 only, keeps it through a 되돌리기 and releases it in a draft', async () => {
    const draft = await createMarket(t.db, { status: 'draft', createdBy: first.id });
    const refused = await post(`${marketUrl(draft.id)}/known-result-hold`, first, {
      reason: '초안에는 걸지 않습니다',
    });
    expect(refused.statusCode).toBe(400);
    expect(errorOf(refused).details?.[0]?.path).toEqual(['status']);

    const { market } = await createScheduledMarket(t.db, {
      assignedAdminId: first.id,
      scheduledOpenAt: new Date(Date.now() + 60 * MINUTE_MS),
    });
    expect(
      (await post(`${marketUrl(market.id)}/known-result-hold`, first, { reason: '제보' }))
        .statusCode,
    ).toBe(200);
    // Not due: no 공개 보류 yet, the hold shown.
    const shown = await detail(market.id);
    expect(shown.openReadiness.hold).toBeNull();
    expect(shown.openReadiness.knownResultHold).not.toBeNull();
    expect((await listed(market.id))?.openReadiness.knownResultHold).not.toBeNull();
    const reverted = await post(`${marketUrl(market.id)}/revert`, second, { reason: '고칩니다' });
    expect(reverted.statusCode).toBe(200);
    expect(reverted.json<{ data: AdminMarket }>().data).toMatchObject({
      status: 'draft',
      openReadiness: { knownResultHold: { reason: '제보' } },
    });
    const released = await post(`${marketUrl(market.id)}/known-result-hold/release`, first, {
      holdId: reverted.json<{ data: AdminMarket }>().data.openReadiness.knownResultHold!.id,
      reason: '고친 뒤 확인함',
    });
    expect(released.statusCode).toBe(200);
    expect(released.json<{ data: AdminMarket }>().data.openReadiness.knownResultHold).toBeNull();
  });

  it('releases only the hold the screen showed: one released and set again meanwhile is refused', async () => {
    const { market } = await createScheduledMarket(t.db, {
      assignedAdminId: first.id,
      scheduledOpenAt: new Date(Date.now() + 60 * MINUTE_MS),
    });
    const shownId = holdIdOf(
      await post(`${marketUrl(market.id)}/known-result-hold`, first, { reason: '첫 제보' }),
    );
    // Another admin releases it and sets a new one while the first admin's dialog stays open.
    expect(
      (
        await post(`${marketUrl(market.id)}/known-result-hold/release`, second, {
          holdId: shownId,
          reason: '첫 제보는 사실이 아님',
        })
      ).statusCode,
    ).toBe(200);
    const newId = holdIdOf(
      await post(`${marketUrl(market.id)}/known-result-hold`, second, { reason: '새 제보' }),
    );
    expect(newId).not.toBe(shownId);
    const stale = await post(`${marketUrl(market.id)}/known-result-hold/release`, first, {
      holdId: shownId,
      reason: '첫 제보를 확인함',
    });
    expect(stale.statusCode).toBe(400);
    expect(errorOf(stale).details).toEqual([
      { path: ['holdId'], message: KNOWN_RESULT_HOLD_CHANGED },
    ]);
    expect((await detail(market.id)).openReadiness.knownResultHold).toMatchObject({
      id: newId,
      reason: '새 제보',
    });
    expect((await actionsFor(market.id)).map((row) => row.type)).toEqual([
      'market_known_result_hold_set',
      'market_known_result_hold_release',
      'market_known_result_hold_set',
    ]);
  });

  it('refuses the hold on a seed 개장 예정 market, as its reschedule (ADR-0210)', async () => {
    const seed = await createSeedScheduledMarket(t.db, { createdBy: first.id });
    const res = await post(`${marketUrl(seed.id)}/known-result-hold`, first, { reason: '제보' });
    expect(res.statusCode).toBe(400);
    expect(errorOf(res).details).toEqual([{ path: ['status'], message: 'seed scheduled' }]);
    // Nothing recorded: its 검수 기록 stays empty, as the screens read a seed 개장 예정 market by.
    const shown = await detail(seed.id);
    expect(shown.review.log).toEqual([]);
    expect(shown.openReadiness.knownResultHold).toBeNull();
    expect(await actionsFor(seed.id)).toEqual([]);
  });

  it('reads nothing of the 공개 준비 on a market past its open', async () => {
    const open = await createMarket(t.db, { status: 'open' });
    expect((await detail(open.id)).openReadiness).toEqual({
      hold: null,
      knownResultHold: null,
      warnings: [],
    });
    const res = await post(`${marketUrl(open.id)}/known-result-hold/release`, first, {
      holdId: '1',
      reason: '해제',
    });
    expect(res.statusCode).toBe(400);
    expect(errorOf(res).details?.[0]?.path).toEqual(['status']);
  });
});
