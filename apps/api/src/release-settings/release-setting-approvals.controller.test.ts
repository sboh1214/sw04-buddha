/**
 * 출시 설정 변경의 묶음별 승인 (#331, ADR-0175; owner answers 331-1…331-7) against the docker `test`
 * profile, with the shipped registry: the server splits a change by the item's approval rule into
 * one admin's at once (`applied`) and a `release_setting_change` request another admin approves —
 * writing it in the same transaction — rejects, or its requester retracts (`requested`); one waits
 * per key, it is refused with no other admin to decide it, and its approval is refused once the
 * item changed (`stale`) or its requester is no longer an admin. A 봇 운영 value (M15-Q7,
 * ADR-0235) is one admin's at once in any direction, 승인됨 two admins'. The rules key by key
 * are @buddha/shared's (release-setting-approvals.test.ts). Skips when TEST_* are unset.
 */
import {
  lockMarket,
  readBotOrderTtlSeconds,
  readMarketMakerRuntime,
  runMarketMakerCycle,
  schema,
} from '@buddha/db';
import {
  completeOnboarding,
  createOpenedMarket,
  openOrderIntake,
  setReleaseSetting,
} from '@buddha/db/test';
import {
  BOT_ORDER_TTL_SECONDS_SETTING,
  CLAUDE_DAILY_DRAFT_LIMIT,
  CLAUDE_GENERATION_SETTINGS,
  MARKET_MAKER_SUPPLY_CAP_SETTINGS,
  MARKET_MAKER_TIMING_SETTINGS,
  MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING,
  MARKET_MAKER_PROTECTION_SETTINGS,
  MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS,
  MARKET_MAKER_USE_PLANNED_RISK_SETTING,
  RECONCILIATION_AUTO_PAUSE_SETTING,
  RELEASE_SETTING_CHANGE_APPROVAL_KIND,
  type ReleaseSetting,
  type ReleaseSettingChange,
  type ReleaseSettingChangeRequest,
  type ReleaseSettingChangeRequestWrite,
  type ReleaseSettingChangeResult,
} from '@buddha/shared';
import { and, asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ApprovalService } from '../approvals/approval.service.js';
import { AdminGuard } from '../auth/admin.guard.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { hasTestInfra } from '../test/setup-env.js';
import { waitForLockWaiter } from '../test/wait.js';

const jsonHeaders = { origin: 'http://localhost:3000', 'content-type': 'application/json' };
const BASE = '/api/v1/admin/release-settings';

const START = 'grant.start_coin';
const CAP = 'grant.regrant_total_cap_coin';
const TOP_N = 'market_maker.concentration_top_n';
const ACCEPTING = 'order.accepting';
const REDUCE_AT = 'market_maker.reduce_at_bp';
const HALT_AT = 'market_maker.halt_at_bp';
const RATIO = 'market_maker.reduce_ratio_bp';
const SUPPLY_INCREASE = MARKET_MAKER_SUPPLY_CAP_SETTINGS.increase.key;
const SUPPLY_DECREASE = MARKET_MAKER_SUPPLY_CAP_SETTINGS.decrease.key;
const TRIAL_CAP = MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING.key;

type ErrorBody = {
  error: {
    code: string;
    details?: { path: (string | number)[]; message: string }[] | { reason: string };
  };
};
type Page<T> = { data: T[]; meta: { nextCursor: string | null } };

describe.skipIf(!hasTestInfra)('release setting change approvals (integration)', () => {
  let t: TestApp;
  let a: TestUser;
  let b: TestUser;
  let c: TestUser;
  let member: TestUser;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t?.close(); // undefined when beforeAll timed out waiting for the file lock
  });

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
  async function revoke(user: TestUser) {
    await t.db
      .update(schema.profiles)
      .set({ role: 'user' })
      .where(eq(schema.profiles.userId, user.id));
    await t.app.get(AdminGuard).invalidate(user.id);
  }

  beforeEach(async () => {
    await t.reset();
    a = await makeAdmin();
    b = await makeAdmin();
    c = await makeAdmin();
    member = await signUpTestUser(t);
  });

  const data = <T>(res: { json: <U>() => U }) => res.json<{ data: T }>().data;
  const errorOf = (res: { json: <U>() => U }) => res.json<ErrorBody>().error;
  const patch = (key: string, payload: Record<string, unknown>, who: TestUser = a) =>
    t.app.inject({
      method: 'PATCH',
      url: `${BASE}/${key}`,
      headers: { ...jsonHeaders, cookie: who.cookie },
      payload: { expectedAccountId: who.id, ...payload },
    });
  const decide = (
    id: string,
    decision: 'approve' | 'reject' | 'retract',
    who: TestUser,
    reason: string | undefined = '확인했습니다',
  ) =>
    t.app.inject({
      method: 'POST',
      url: `${BASE}/change-requests/${id}/${decision}`,
      headers: { ...jsonHeaders, cookie: who.cookie },
      payload: {
        expectedAccountId: who.id,
        ...(decision === 'retract' ? {} : { reason }),
      },
    });
  const get = (url: string, who: TestUser = a) =>
    t.app.inject({ method: 'GET', url, headers: { cookie: who.cookie } });

  async function itemOf(key: string): Promise<ReleaseSetting> {
    return data<ReleaseSetting[]>(await get(BASE)).find((item) => item.key === key)!;
  }
  async function rowOf(key: string) {
    const [row] = await t.db
      .select()
      .from(schema.releaseSettings)
      .where(eq(schema.releaseSettings.key, key));
    return row;
  }
  async function actions(type?: string) {
    return t.db
      .select()
      .from(schema.adminActions)
      .where(type === undefined ? undefined : eq(schema.adminActions.type, type))
      .orderBy(asc(schema.adminActions.createdAt), asc(schema.adminActions.id));
  }
  it('reads and checks future intake revisions on rollback before this version writes them (#429)', async () => {
    const close = () =>
      setReleaseSetting(t.db, { adminId: c.id, key: ACCEPTING, status: 'test', value: false });
    await close();
    const before = await itemOf(ACCEPTING);
    const reason = '주문 접수 재개';
    const [pending] = await t.db
      .insert(schema.approvalRequests)
      .values({
        kind: RELEASE_SETTING_CHANGE_APPROVAL_KIND,
        targetType: 'release_setting',
        targetId: ACCEPTING,
        payload: {
          key: ACCEPTING,
          before: { status: 'test', value: false },
          after: { status: 'approved', value: true },
          basis: 'approved_target',
          expectedUpdatedAt: before.updatedAt,
          reason,
        },
        requestedBy: a.id,
        requestReason: reason,
        requestedAt: new Date(),
      })
      .returning();
    expect((await itemOf(ACCEPTING)).pendingRequest).toMatchObject({
      id: pending!.id,
      stale: false,
    });
    await setReleaseSetting(t.db, {
      adminId: c.id,
      key: ACCEPTING,
      status: 'undecided',
      value: null,
    });
    await close();
    expect((await itemOf(ACCEPTING)).pendingRequest).toMatchObject({
      id: pending!.id,
      stale: true,
    });
    expectNotAllowed(
      await decide(pending!.id, 'approve', b),
      'RELEASE_SETTING_NOT_ALLOWED',
      'stale',
    );
    expect((await decide(pending!.id, 'retract', a)).statusCode).toBe(200);
  });

  async function requestRows() {
    return t.db
      .select()
      .from(schema.approvalRequests)
      .where(eq(schema.approvalRequests.kind, RELEASE_SETTING_CHANGE_APPROVAL_KIND))
      .orderBy(asc(schema.approvalRequests.requestedAt));
  }
  /** A two-admin change by `who`: answers its request. */
  async function request(key: string, payload: Record<string, unknown>, who: TestUser = a) {
    const res = await patch(key, payload, who);
    expect(res.statusCode, res.body).toBe(200);
    const result = data<ReleaseSettingChangeResult>(res);
    expect(result.outcome).toBe('requested');
    return result.request!;
  }
  function expectNotAllowed(
    res: { statusCode: number; json: <U>() => U; body: string },
    code: string,
    reason: string,
  ) {
    expect(res.statusCode, res.body).toBe(409);
    const error = errorOf(res);
    expect(error.code).toBe(code);
    if (code === 'APPROVAL_NOT_ALLOWED') {
      expect(error.details).toEqual([{ path: ['request'], message: reason }]);
    } else {
      expect(error.details).toEqual({ reason });
    }
  }

  it('enables automatic pauses directly but requires a second admin for false, reset or approval (#423)', async () => {
    const { key } = RECONCILIATION_AUTO_PAUSE_SETTING;
    const off = { status: 'test', value: false, reason: '관리자 알림만 사용' };
    const on = { status: 'test', value: true, reason: '시장별 즉시 중단 적용' };
    expect((await patch(key, { status: 'test', value: true })).statusCode).toBe(400);
    expect((await patch(key, { ...off, value: 'false' })).statusCode).toBe(400);
    const first = await request(key, off);
    expect(first.basis).toBe('enter_value');
    expect((await decide(first.id, 'approve', a)).statusCode).toBe(409);
    expect(await rowOf(key)).toBeUndefined();
    expect((await decide(first.id, 'approve', b)).statusCode).toBe(200);
    expect(await rowOf(key)).toMatchObject({ status: 'test', value: false, updatedBy: b.id });

    const enabled = await patch(key, on);
    expect(data<ReleaseSettingChangeResult>(enabled)).toMatchObject({
      outcome: 'applied',
      setting: { key, status: 'test', value: true },
      request: null,
    });
    expect((await actions('release_setting_change')).at(-1)?.payload).toMatchObject({
      key,
      path: 'one_admin',
      basis: 'reduce',
      reason: on.reason,
    });
    const approved = await request(key, { ...on, status: 'approved' });
    expect(approved.basis).toBe('approved_target');
    expect((await decide(approved.id, 'approve', b)).statusCode).toBe(200);
    const disabled = await request(key, off);
    expect(disabled.basis).toBe('increase');
    expect(await itemOf(key)).toMatchObject({ status: 'approved', value: true });
    expect((await decide(disabled.id, 'approve', b)).statusCode).toBe(200);
    const reset = await request(key, { status: 'undecided', reason: '미정으로 복귀' });
    expect(reset.basis).toBe('undecided_loosens');
    expect(await itemOf(key)).toMatchObject({ status: 'test', value: false });
    expect((await decide(reset.id, 'approve', b)).statusCode).toBe(200);
    expect(await rowOf(key)).toMatchObject({ status: 'undecided', value: null, updatedBy: b.id });
    expect(await rowOf(ACCEPTING)).toBeUndefined();
  });

  it('pins a supplied intake revision through approval even after the value returns (#429)', async () => {
    const close = () =>
      setReleaseSetting(t.db, { adminId: c.id, key: ACCEPTING, status: 'test', value: false });
    await close();
    const expectedUpdatedAt = (await itemOf(ACCEPTING)).updatedAt;
    const pending = await request(ACCEPTING, {
      expectedUpdatedAt,
      status: 'approved',
      value: true,
      reason: '주문 접수 재개',
    });
    expect(pending.stale).toBe(false);
    expect((await requestRows())[0]!.payload).toMatchObject({ expectedUpdatedAt });
    await setReleaseSetting(t.db, {
      adminId: c.id,
      key: ACCEPTING,
      status: 'undecided',
      value: null,
    });
    await close();
    expect((await itemOf(ACCEPTING)).pendingRequest).toMatchObject({ id: pending.id, stale: true });
    expectNotAllowed(
      await decide(pending.id, 'approve', b),
      'RELEASE_SETTING_NOT_ALLOWED',
      'stale',
    );
    expect(await itemOf(ACCEPTING)).toMatchObject({ status: 'test', value: false });
  });

  it('requires a fresh intake confirmation after a concurrent close, even if the same state returns (#429)', async () => {
    await setReleaseSetting(t.db, {
      adminId: a.id,
      key: ACCEPTING,
      value: true,
      status: 'approved',
    });
    const reviewed = (await itemOf(ACCEPTING)).updatedAt;
    expect(reviewed).not.toBeNull();
    const close = (expectedUpdatedAt: string | null) =>
      patch(ACCEPTING, {
        expectedUpdatedAt,
        status: 'test',
        value: false,
        reason: '신규 주문 중단',
      });
    // An existing caller without the revision can still close intake.
    const withdrawn = await patch(ACCEPTING, { status: 'undecided', reason: '주문 접수 중단' }, b);
    expect(withdrawn.statusCode, withdrawn.body).toBe(200);
    const afterWithdraw = await rowOf(ACCEPTING);
    const audit = await actions('release_setting_change');
    for (const revision of [reviewed, null]) {
      expectNotAllowed(await close(revision), 'RELEASE_SETTING_NOT_ALLOWED', 'stale');
    }
    expect(await rowOf(ACCEPTING)).toEqual(afterWithdraw);
    expect(await actions('release_setting_change')).toEqual(audit);
    expect(await requestRows()).toEqual([]);
    const reopen = await request(ACCEPTING, {
      status: 'approved',
      value: true,
      reason: '접수 재개',
    });
    expect((await decide(reopen.id, 'approve', b)).statusCode).toBe(200);
    expectNotAllowed(await close(reviewed), 'RELEASE_SETTING_NOT_ALLOWED', 'stale');
    const current = await itemOf(ACCEPTING);
    expect(current).toMatchObject({ status: 'approved', value: true });
    const closed = await close(current.updatedAt);
    expect(closed.statusCode, closed.body).toBe(200);
    expect(data<ReleaseSettingChangeResult>(closed)).toMatchObject({
      outcome: 'applied',
      setting: { status: 'test', value: false, updatedBy: { id: a.id } },
    });
  });

  describe('maker timing approvals (#426)', () => {
    const ttl = BOT_ORDER_TTL_SECONDS_SETTING.key;
    const proposal = { status: 'approved', value: 30, reason: '적용 기준 확인' };
    const submit = async (key: string) =>
      request(key, { ...proposal, expectedUpdatedAt: (await itemOf(key)).updatedAt });
    const expectStaleWhileSupplyBusy = (id: string) =>
      t.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtext('buddha:bot_supply'),1)`);
        expectNotAllowed(await decide(id, 'approve', b), 'RELEASE_SETTING_NOT_ALLOWED', 'stale');
      });

    it.each(MARKET_MAKER_TIMING_SETTINGS.map(({ key }) => key))(
      'keeps %s stale when an intervening writer restores the exact prior state',
      async (key) => {
        await openOrderIntake(t.db, { adminId: a.id });
        const { market } = await createOpenedMarket(t.db, { m15Rules: true });
        const { id } = market;
        const cycle = await t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId: id }));
        expect(cycle).toMatchObject({ outcome: 'ready', bookChanged: true });
        const snapshot = async () => ({
          runtime: await readMarketMakerRuntime(t.db, id),
          orders: await t.db.select().from(schema.orders).orderBy(schema.orders.arrivalSeq),
          checks: await t.db.select().from(schema.reconciliationResults),
        });
        const original = await snapshot();
        expect(original.orders.length).toBeGreaterThan(0);
        const restore = key === ttl ? { status: 'undecided' } : { status: 'test', value: 10 };
        if (key !== ttl)
          await setReleaseSetting(t.db, { adminId: c.id, key, status: 'test', value: 10 });
        const reviewed = (await itemOf(key)).updatedAt;
        expect(reviewed === null).toBe(key === ttl);
        const pending = await submit(key);
        expect(pending.stale).toBe(false);
        expect((await requestRows())[0]!.payload).toMatchObject({ expectedUpdatedAt: reviewed });
        expect((await actions('release_setting_change_request'))[0]!.payload).toMatchObject({
          approvalId: pending.id,
          expectedUpdatedAt: reviewed,
        });
        // A valid request can already be waiting for a market when an
        // inactive edit commits. Only the second check under locks is final.
        let deciding!: Promise<Awaited<ReturnType<typeof decide>>>;
        await t.db.transaction(async (tx) => {
          await lockMarket(tx, id);
          deciding = Promise.resolve(decide(pending.id, 'approve', b));
          await waitForLockWaiter(t.db.$client, 'timing approval waits for market');
          for (const change of [{ status: 'test', value: 20 }, restore]) {
            const res = await patch(
              key,
              {
                ...change,
                reason: '시험값 변경',
                expectedUpdatedAt: (await itemOf(key)).updatedAt,
              },
              c,
            );
            expect(res.statusCode, res.body).toBe(200);
          }
        });
        expectNotAllowed(await deciding, 'RELEASE_SETTING_NOT_ALLOWED', 'stale');
        const current = await itemOf(key);
        expect(current.updatedAt).not.toBe(reviewed);
        expect(current).toMatchObject({
          ...pending.before,
          pendingRequest: { id: pending.id, stale: true },
        });
        const listed = data<ReleaseSettingChangeRequest[]>(
          await get(`${BASE}/change-requests?status=pending`),
        );
        expect(listed).toMatchObject([{ id: pending.id, stale: true }]);
        await expectStaleWhileSupplyBusy(pending.id);
        expect((await requestRows())[0]!.status).toBe('pending');
        expect(await snapshot()).toEqual(original);
      },
    );

    it('keeps an unversioned legacy request visible and retractable but never approvable', async () => {
      const [pending] = await t.db
        .insert(schema.approvalRequests)
        .values({
          kind: RELEASE_SETTING_CHANGE_APPROVAL_KIND,
          targetType: 'release_setting',
          targetId: ttl,
          payload: {
            key: ttl,
            before: { status: 'undecided', value: null },
            after: { status: 'approved', value: proposal.value },
            basis: 'approved_target',
            reason: proposal.reason,
          },
          requestedBy: a.id,
          requestReason: proposal.reason,
          requestedAt: new Date(),
        })
        .returning();
      expect((await itemOf(ttl)).pendingRequest).toMatchObject({ id: pending!.id, stale: true });
      await expectStaleWhileSupplyBusy(pending!.id);
      expect((await decide(pending!.id, 'retract', a)).statusCode).toBe(200);
      expect(await rowOf(ttl)).toBeUndefined();
    });

    it('refuses self-approval, retracted and decided requests while supply is busy', async () => {
      const first = await submit(ttl);
      await t.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtext('buddha:bot_supply'),1)`);
        expectNotAllowed(await decide(first.id, 'approve', a), 'APPROVAL_NOT_ALLOWED', 'requester');
        expect((await decide(first.id, 'retract', a)).statusCode).toBe(200);
        expectNotAllowed(await decide(first.id, 'approve', b), 'APPROVAL_NOT_ALLOWED', 'retracted');
        const next = await submit(ttl);
        expect((await decide(next.id, 'reject', b)).statusCode).toBe(200);
        expectNotAllowed(await decide(next.id, 'approve', c), 'APPROVAL_NOT_ALLOWED', 'decided');
      });
    });

    it('reports a concurrent decision before a stale timing revision', async () => {
      const pending = await submit(ttl);
      await setReleaseSetting(t.db, { adminId: c.id, key: ttl, status: 'test', value: 40 });
      let deciding!: Promise<Awaited<ReturnType<typeof decide>>>;
      await t.db.transaction(async (tx) => {
        await t.app.get(ApprovalService).reject(c.id, pending.id, '기준 재검토', tx);
        deciding = Promise.resolve(decide(pending.id, 'approve', b));
        await waitForLockWaiter(t.db.$client, 'stale approval waits for an uncommitted decision');
      });
      expectNotAllowed(await deciding, 'APPROVAL_NOT_ALLOWED', 'decided');
    });

    it('rechecks decisions when a requester retracts during the supply lock wait', async () => {
      const pending = await submit(ttl);
      let deciding!: Promise<Awaited<ReturnType<typeof decide>>>;
      await t.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtext('buddha:bot_supply'),1)`);
        deciding = Promise.resolve(decide(pending.id, 'approve', b));
        await waitForLockWaiter(t.db.$client, 'timing approval waits for supply');
        expect((await decide(pending.id, 'retract', a)).statusCode).toBe(200);
      });
      expectNotAllowed(await deciding, 'APPROVAL_NOT_ALLOWED', 'retracted');
      expect(await rowOf(ttl)).toBeUndefined();
    });
  });

  describe('one admin, at once', () => {
    it('applies an observation value, a lowering, closing intake and a status-only move, recording the path', async () => {
      const observed = await patch(TOP_N, { status: 'test', value: 5, reason: '관측 시험' });
      expect(observed.statusCode, observed.body).toBe(200);
      expect(data<ReleaseSettingChangeResult>(observed)).toMatchObject({
        outcome: 'applied',
        setting: { key: TOP_N, status: 'test', value: 5, pendingRequest: null },
        request: null,
      });

      await setReleaseSetting(t.db, { adminId: c.id, key: START, status: 'test', value: 1000 });
      const lowered = await patch(START, { status: 'test', value: 900, reason: '낮추기' });
      expect(data<ReleaseSettingChangeResult>(lowered).outcome).toBe('applied');

      await setReleaseSetting(t.db, { adminId: c.id, key: ACCEPTING, status: 'test', value: true });
      const closed = await patch(ACCEPTING, { status: 'test', value: false, reason: '닫기' });
      expect(data<ReleaseSettingChangeResult>(closed).outcome).toBe('applied');

      await setReleaseSetting(t.db, { adminId: c.id, key: CAP, status: 'approved', value: 500 });
      const down = await patch(CAP, { status: 'test', value: 500, reason: '승인됨에서 내림' });
      expect(data<ReleaseSettingChangeResult>(down).outcome).toBe('applied');

      const records = (await actions('release_setting_change')).filter(
        (row) => row.adminId === a.id,
      );
      expect(records.map((row) => [row.targetId, row.payload])).toEqual([
        [TOP_N, expect.objectContaining({ path: 'one_admin', basis: 'observation' })],
        [START, expect.objectContaining({ path: 'one_admin', basis: 'reduce' })],
        [ACCEPTING, expect.objectContaining({ path: 'one_admin', basis: 'intake_close' })],
        [CAP, expect.objectContaining({ path: 'one_admin', basis: 'status_only' })],
      ]);
      expect(await requestRows()).toEqual([]);
      // The change log tells a one-admin change apart (331-4).
      const log = (await get(`${BASE}/changes?key=${START}`)).json<Page<ReleaseSettingChange>>();
      expect(log.data[0]).toMatchObject({
        path: 'one_admin',
        basis: 'reduce',
        actor: { id: a.id },
        requestedBy: null,
        approvalId: null,
        approvalReason: null,
      });
    });

    it('lets the last admin stop every bot through the risk stages, but not restart them (331-2, I-a)', async () => {
      for (const [key, value] of [
        [REDUCE_AT, 7000],
        [HALT_AT, 9000],
        [RATIO, 3000],
      ] as const) {
        await setReleaseSetting(t.db, { adminId: c.id, key, status: 'test', value });
      }
      await revoke(b);
      await revoke(c);
      // 축소 시작 raised above 중단 시작: invalid, every bot stops — one admin, no decider needed.
      const stop = await patch(REDUCE_AT, { status: 'test', value: 9500, reason: '전체 봇 멈춤' });
      expect(stop.statusCode, stop.body).toBe(200);
      expect(data<ReleaseSettingChangeResult>(stop).outcome).toBe('applied');
      expect((await actions('release_setting_change')).at(-1)?.payload).toMatchObject({
        basis: 'stage_stop',
      });
      // While the bots stand stopped a change stops nothing: the direction rule (331-1). A raise
      // is two admins' — a later restart must not carry one no second admin approved.
      expectNotAllowed(
        await patch(RATIO, { status: 'test', value: 4000, reason: '멈춘 동안 높이기' }),
        'APPROVAL_NOT_ALLOWED',
        'no_decider',
      );
      expect(await rowOf(RATIO)).toMatchObject({ value: 3000 });
      const lower = await patch(RATIO, { status: 'test', value: 2000, reason: '멈춘 동안 낮추기' });
      expect(lower.statusCode, lower.body).toBe(200);
      expect((await actions('release_setting_change')).at(-1)?.payload).toMatchObject({
        basis: 'reduce',
      });
      // Back to a valid combination restarts them: two admins, and none is left to decide.
      expectNotAllowed(
        await patch(REDUCE_AT, { status: 'test', value: 7000, reason: '다시 열기' }),
        'APPROVAL_NOT_ALLOWED',
        'no_decider',
      );
      expect(await requestRows()).toEqual([]);
      expect(await rowOf(REDUCE_AT)).toMatchObject({ value: 9500 });
    });
  });

  describe('Claude generation (#432, ADR-0237)', () => {
    it('lets the only admin approve, edit and clear each value with a reason and audit trail', async () => {
      await revoke(b);
      await revoke(c);
      const { enabled, model, dailyUsd, monthlyUsd } = CLAUDE_GENERATION_SETTINGS;
      for (const [key, first, next] of [
        [enabled.key, false, true],
        [model.key, 'claude-haiku-5-5', 'claude-opus-5-5'],
        [dailyUsd.key, 0.29, 1.15],
        [monthlyUsd.key, 100, 120.05],
        [CLAUDE_DAILY_DRAFT_LIMIT.key, 10, 5],
      ] as const) {
        const missingReason = await patch(key, { status: 'approved', value: first, reason: '  ' });
        expect(missingReason.statusCode).toBe(400);
        expect(await rowOf(key)).toBeUndefined();
        const changes = [
          { status: 'approved', value: first, reason: '최초 승인' },
          { status: 'approved', value: next, reason: '승인값 변경' },
          { status: 'undecided', reason: '생성 중지' },
        ] as const;
        for (const change of changes) {
          const res = await patch(key, change);
          expect(res.statusCode, res.body).toBe(200);
          expect(data<ReleaseSettingChangeResult>(res)).toMatchObject({
            outcome: 'applied',
            request: null,
            setting: {
              key,
              status: change.status,
              value: 'value' in change ? change.value : null,
              pendingRequest: null,
              updatedBy: { id: a.id },
            },
          });
        }
        const log = (await get(`${BASE}/changes?key=${key}`)).json<Page<ReleaseSettingChange>>();
        expect(log.data.map((change) => change.reason)).toEqual([
          '생성 중지',
          '승인값 변경',
          '최초 승인',
        ]);
        expect(log.data[1]).toMatchObject({
          before: { status: 'approved', value: first },
          after: { status: 'approved', value: next },
        });
        for (const change of log.data) {
          expect(change).toMatchObject({
            key,
            path: 'one_admin',
            basis: 'claude',
            actor: { id: a.id },
            requestedBy: null,
            approvalId: null,
          });
        }
      }
      expect(await requestRows()).toEqual([]);
      expect(await actions('release_setting_change_request')).toEqual([]);
      const records = await actions('release_setting_change');
      expect(records).toHaveLength(15);
      for (const record of records) {
        // A rolled-back API accepts the existing path and an absent optional basis.
        expect(record.payload).toMatchObject({ path: 'one_admin' });
        expect(record.payload).not.toHaveProperty('basis');
      }
    });
  });

  describe('봇 운영 values (M15-Q7, ADR-0235 결정 5)', () => {
    it('records all nine protection and trial values with individual reasons and approvals (#419–#421)', async () => {
      const { windowSeconds, minQty, biasBp, lossCoin, holdSeconds } =
        MARKET_MAKER_PROTECTION_SETTINGS;
      for (const [{ key }, value] of [
        [windowSeconds, 60],
        [minQty, 30],
        [biasBp, 8_000],
        [lossCoin, 3_500],
        [holdSeconds, 3],
        [MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING, 5],
        [MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS.windowSeconds, 60],
        [MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS.minQty, 10],
        [MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS.biasBp, 4_000],
      ] as const) {
        expect((await patch(key, { status: 'test', value })).statusCode).toBe(400);
        expect(await rowOf(key)).toBeUndefined();
        const res = await patch(key, {
          status: 'test',
          value,
          reason: '보호 신호와 시험 공급 설정',
        });
        expect(res.statusCode, res.body).toBe(200);
        expect(data<ReleaseSettingChangeResult>(res)).toMatchObject({
          outcome: 'applied',
          setting: { key, status: 'test', value },
          request: null,
        });
        const pending = await request(key, { status: 'approved', value, reason: '출시 기준' });
        expect(pending.basis).toBe('approved_target');
        expect(await rowOf(key)).toMatchObject({ status: 'test', value, updatedBy: a.id });
        expect((await decide(pending.id, 'approve', b)).statusCode).toBe(200);
        expect(await rowOf(key)).toMatchObject({ status: 'approved', value, updatedBy: b.id });
      }
    });

    it('distinguishes even trial flow from an undecided bias threshold (#421)', async () => {
      const { key } = MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS.biasBp;
      const zero = await patch(key, {
        status: 'test',
        value: 0,
        reason: '양방향 체결량이 같을 때만 통과',
      });
      expect(data<ReleaseSettingChangeResult>(zero)).toMatchObject({
        outcome: 'applied',
        setting: { key, status: 'test', value: 0 },
      });
      expect(await itemOf(key)).toMatchObject({ status: 'test', value: 0 });
      const clear = await patch(key, {
        status: 'undecided',
        reason: '다음 시험 공급부터 관측 중지',
      });
      expect(data<ReleaseSettingChangeResult>(clear)).toMatchObject({
        outcome: 'applied',
        setting: { key, status: 'undecided', value: null },
      });
    });

    it('lets one admin change the stage basis with a reason and requires two to approve it (#412)', async () => {
      const { key } = MARKET_MAKER_USE_PLANNED_RISK_SETTING;
      expect((await patch(key, { status: 'test', value: true })).statusCode).toBe(400);
      expect((await patch(key, { status: 'test', value: 'true', reason: '켜기' })).statusCode).toBe(
        400,
      );
      expect(await rowOf(key)).toBeUndefined();
      for (const step of [
        { status: 'proposal', value: true, reason: '계획한 예약 위험 적용' },
        { status: 'test', value: false, reason: '보유 위험으로 복귀' },
        { status: 'test', value: true, reason: '계획한 예약 위험 재시험' },
        { status: 'undecided', reason: '미정으로' },
      ] as const) {
        const res = await patch(key, step);
        expect(res.statusCode, res.body).toBe(200);
        expect(data<ReleaseSettingChangeResult>(res)).toMatchObject({
          outcome: 'applied',
          setting: { key, status: step.status, value: 'value' in step ? step.value : null },
        });
        expect((await actions('release_setting_change')).at(-1)?.payload).toMatchObject({
          key,
          reason: step.reason,
          path: 'one_admin',
          basis: 'bot_operation',
        });
      }
      const pending = await request(key, { status: 'approved', value: true, reason: '출시 기준' });
      expect(pending.basis).toBe('approved_target');
      expect(await itemOf(key)).toMatchObject({ status: 'undecided', value: null });
      expect((await decide(pending.id, 'approve', b)).statusCode).toBe(200);
      expect(await rowOf(key)).toMatchObject({ status: 'approved', value: true, updatedBy: b.id });
    });

    it('uses the bot order lifetime only while two admins have approved it (#424, ADR-0215 I-6)', async () => {
      const { key } = BOT_ORDER_TTL_SECONDS_SETTING;
      expect(await readBotOrderTtlSeconds(t.db)).toBeNull();
      const change = await patch(key, {
        status: 'test',
        value: 10,
        reason: '유효기간 시험',
        expectedUpdatedAt: null,
      });
      expect(data<ReleaseSettingChangeResult>(change).outcome).toBe('applied');
      expect(await readBotOrderTtlSeconds(t.db)).toBeNull();
      const pending = await request(key, {
        status: 'approved',
        value: 10,
        reason: '경합 시험 통과',
        expectedUpdatedAt: (await itemOf(key)).updatedAt,
      });
      expect(pending.basis).toBe('approved_target');
      expect(await readBotOrderTtlSeconds(t.db)).toBeNull();
      expect((await decide(pending.id, 'approve', b)).statusCode).toBe(200);
      expect(await readBotOrderTtlSeconds(t.db)).toBe(10);
      const downgraded = await patch(key, {
        status: 'proposal',
        value: 10,
        reason: '재검토',
        expectedUpdatedAt: (await itemOf(key)).updatedAt,
      });
      expect(data<ReleaseSettingChangeResult>(downgraded).outcome).toBe('applied');
      expect(await readBotOrderTtlSeconds(t.db)).toBeNull();
    });

    it('lets the last admin enter, raise, lower and clear one at once, recording the basis', async () => {
      // Production's one admin: a 봇 운영 value's change needs no decider.
      await revoke(b);
      await revoke(c);
      const steps = [
        { status: 'test', value: 20, reason: '넣기' },
        { status: 'test', value: 30, reason: '올리기' },
        { status: 'proposal', value: 10, reason: '낮추기' },
        { status: 'undecided', reason: '미정으로' },
      ] as const;
      for (const key of [SUPPLY_INCREASE, SUPPLY_DECREASE, TRIAL_CAP]) {
        for (const step of steps) {
          const res = await patch(key, step);
          expect(res.statusCode, res.body).toBe(200);
          expect(data<ReleaseSettingChangeResult>(res)).toMatchObject({
            outcome: 'applied',
            setting: {
              key,
              status: step.status,
              value: 'value' in step ? step.value : null,
              pendingRequest: null,
            },
            request: null,
          });
        }
      }
      expect(await requestRows()).toEqual([]);
      const records = await actions('release_setting_change');
      expect(records.map((row) => [row.targetId, row.adminId, row.payload])).toEqual(
        [SUPPLY_INCREASE, SUPPLY_DECREASE, TRIAL_CAP].flatMap((key) =>
          steps.map((step): unknown[] => [
            key,
            a.id,
            expect.objectContaining({
              key,
              reason: step.reason,
              path: 'one_admin',
              basis: 'bot_operation',
            }),
          ]),
        ),
      );
      // The change log reads the basis back (331-4).
      const log = (await get(`${BASE}/changes?key=${SUPPLY_DECREASE}`)).json<
        Page<ReleaseSettingChange>
      >();
      expect(log.data.map((change) => change.reason).sort()).toEqual(
        steps.map((step) => step.reason).sort(),
      );
      for (const change of log.data) {
        expect(change).toMatchObject({
          path: 'one_admin',
          basis: 'bot_operation',
          actor: { id: a.id },
          requestedBy: null,
          approvalId: null,
        });
      }
    });

    it('makes a move to 승인됨 two admins’, refused with no other admin to decide it', async () => {
      // As docs/RESET.md '#149 첫 개장 전' 5 enters them: one admin's request, another's approval.
      const req = await request(SUPPLY_INCREASE, {
        status: 'approved',
        value: 20,
        reason: 'ADR-0215·ADR-0235',
      });
      expect(req).toMatchObject({ basis: 'approved_target', stale: false });
      expect(await rowOf(SUPPLY_INCREASE)).toBeUndefined();
      const approved = await decide(req.id, 'approve', b);
      expect(approved.statusCode, approved.body).toBe(200);
      expect(await rowOf(SUPPLY_INCREASE)).toMatchObject({
        status: 'approved',
        value: 20,
        updatedBy: b.id,
      });
      const log = (await get(`${BASE}/changes?key=${SUPPLY_INCREASE}`)).json<
        Page<ReleaseSettingChange>
      >();
      expect(log.data).toMatchObject([
        {
          path: 'two_admin',
          basis: 'approved_target',
          actor: { id: b.id },
          requestedBy: { id: a.id },
          approvalId: req.id,
        },
      ]);
      // Once 승인됨, one admin's change still applies at once — and is no longer 승인됨 (331-6).
      const lowered = await patch(SUPPLY_INCREASE, { status: 'test', value: 10, reason: '낮춤' });
      expect(data<ReleaseSettingChangeResult>(lowered)).toMatchObject({
        outcome: 'applied',
        setting: { status: 'test', value: 10 },
      });
      expect((await actions('release_setting_change')).at(-1)?.payload).toMatchObject({
        path: 'one_admin',
        basis: 'bot_operation',
      });

      // A waiting request turns stale when one admin changes the value under it.
      const pending = await request(SUPPLY_DECREASE, {
        status: 'approved',
        value: 100,
        reason: 'ADR-0215·ADR-0235',
      });
      const entered = await patch(
        SUPPLY_DECREASE,
        { status: 'test', value: 50, reason: '시험값' },
        b,
      );
      expect(data<ReleaseSettingChangeResult>(entered).outcome).toBe('applied');
      expect((await itemOf(SUPPLY_DECREASE)).pendingRequest).toMatchObject({
        id: pending.id,
        stale: true,
      });
      expectNotAllowed(
        await decide(pending.id, 'approve', c),
        'RELEASE_SETTING_NOT_ALLOWED',
        'stale',
      );
      expect(await rowOf(SUPPLY_DECREASE)).toMatchObject({ status: 'test', value: 50 });
      expect((await decide(pending.id, 'reject', c)).statusCode).toBe(200);

      // The last admin alone: 승인됨 is refused, and nothing is written.
      await revoke(b);
      await revoke(c);
      const before = await actions();
      expectNotAllowed(
        await patch(SUPPLY_DECREASE, { status: 'approved', value: 50, reason: '혼자' }),
        'APPROVAL_NOT_ALLOWED',
        'no_decider',
      );
      expect(await actions()).toEqual(before);
      expect(await rowOf(SUPPLY_DECREASE)).toMatchObject({ status: 'test', value: 50 });
    });
  });

  describe('two admins', () => {
    it('records a request that changes nothing, then another admin’s approval writes it', async () => {
      const before = await itemOf(START);
      const requested = await patch(START, {
        status: 'test',
        value: 1000,
        reason: '  시작 지급  ',
      });
      expect(requested.statusCode, requested.body).toBe(200);
      const result = data<ReleaseSettingChangeResult>(requested);
      expect(result).toMatchObject({
        outcome: 'requested',
        setting: { key: START, status: 'undecided', value: null },
        request: {
          key: START,
          label: '시작 지급액',
          before: { status: 'undecided', value: null },
          after: { status: 'test', value: 1000 },
          reason: '시작 지급',
          basis: 'enter_value',
          requestedBy: { id: a.id },
          status: 'pending',
          decidedBy: null,
          stale: false,
        },
      });
      expect(result.setting.pendingRequest?.id).toBe(result.request!.id);
      expect(await rowOf(START)).toBeUndefined();
      expect(await itemOf(START)).toMatchObject({
        status: before.status,
        pendingRequest: { id: result.request!.id },
      });
      const [row] = await requestRows();
      expect(row).toMatchObject({
        kind: 'release_setting_change',
        targetType: 'release_setting',
        targetId: START,
        requestedBy: a.id,
        requestReason: '시작 지급',
        status: 'pending',
        payload: {
          key: START,
          before: { status: 'undecided', value: null },
          after: { status: 'test', value: 1000 },
          reason: '시작 지급',
          basis: 'enter_value',
        },
      });
      const [recorded] = await actions('release_setting_change_request');
      expect(recorded).toMatchObject({
        adminId: a.id,
        targetType: 'release_setting',
        targetId: START,
        payload: { approvalId: row!.id, key: START, basis: 'enter_value' },
      });
      expect(recorded!.createdAt.getTime()).toBe(row!.requestedAt.getTime());
      expect(await actions('release_setting_change')).toEqual([]);

      // The requester never decides it.
      expectNotAllowed(await decide(row!.id, 'approve', a), 'APPROVAL_NOT_ALLOWED', 'requester');
      const approved = await decide(row!.id, 'approve', b, '값과 사유를 확인했습니다');
      expect(approved.statusCode, approved.body).toBe(200);
      expect(data<ReleaseSettingChangeRequestWrite>(approved)).toMatchObject({
        request: {
          status: 'approved',
          decidedBy: { id: b.id },
          decisionReason: '값과 사유를 확인했습니다',
        },
        setting: { status: 'test', value: 1000, updatedBy: { id: b.id }, pendingRequest: null },
      });
      // Written by the approver (migration 0020: the record's admin is the row's writer), with the
      // request's reason and its requester (I-e).
      expect(await rowOf(START)).toMatchObject({ status: 'test', value: 1000, updatedBy: b.id });
      const [change] = await actions('release_setting_change');
      expect(change).toMatchObject({
        adminId: b.id,
        payload: {
          key: START,
          before: { status: 'undecided', value: null },
          after: { status: 'test', value: 1000 },
          reason: '시작 지급',
          path: 'two_admin',
          basis: 'enter_value',
          approval: {
            id: row!.id,
            requestedBy: a.id,
            requestedAt: row!.requestedAt.toISOString(),
            decisionReason: '값과 사유를 확인했습니다',
          },
        },
      });
      const log = (await get(`${BASE}/changes?key=${START}`)).json<Page<ReleaseSettingChange>>();
      expect(log.data[0]).toMatchObject({
        path: 'two_admin',
        basis: 'enter_value',
        actor: { id: b.id },
        requestedBy: { id: a.id },
        approvalId: row!.id,
        approvalReason: '값과 사유를 확인했습니다',
      });
      // Decided once.
      expectNotAllowed(await decide(row!.id, 'approve', c), 'APPROVAL_NOT_ALLOWED', 'decided');
      expectNotAllowed(await decide(row!.id, 'reject', c), 'APPROVAL_NOT_ALLOWED', 'decided');
    });

    it('makes every change to 승인됨 two admins’, a lowering included (331-6)', async () => {
      await setReleaseSetting(t.db, { adminId: c.id, key: START, status: 'test', value: 1000 });
      const req = await request(START, { status: 'approved', value: 900, reason: '승인' });
      expect(req.basis).toBe('approved_target');
      const observation = await request(TOP_N, { status: 'approved', value: 5, reason: '승인' });
      expect(observation.basis).toBe('approved_target');
    });

    it('takes one waiting request per key; another key, and a one-admin change, go on', async () => {
      await setReleaseSetting(t.db, { adminId: c.id, key: START, status: 'test', value: 1000 });
      const first = await request(START, { status: 'test', value: 2000, reason: '올리기' });
      // Another admin's two-admin change of the same key waits for that one to be decided.
      expectNotAllowed(
        await patch(START, { status: 'test', value: 3000, reason: '다른 요청' }, b),
        'RELEASE_SETTING_NOT_ALLOWED',
        'request_pending',
      );
      await request(CAP, { status: 'test', value: 500, reason: '다른 항목' });
      // A one-admin change is never blocked (I-d): the request then cannot be approved.
      const lowered = await patch(START, { status: 'test', value: 900, reason: '급히 낮춤' }, b);
      expect(data<ReleaseSettingChangeResult>(lowered).outcome).toBe('applied');
      expect((await itemOf(START)).pendingRequest).toMatchObject({ id: first.id, stale: true });
      expectNotAllowed(
        await decide(first.id, 'approve', c),
        'RELEASE_SETTING_NOT_ALLOWED',
        'stale',
      );
      // Refused in its transaction: the request still waits, the value as it is.
      expect((await requestRows()).find((row) => row.id === first.id)?.status).toBe('pending');
      expect(await rowOf(START)).toMatchObject({ value: 900, updatedBy: b.id });
      // 반려 clears it.
      const rejected = await decide(first.id, 'reject', c, '값이 바뀌었습니다');
      expect(rejected.statusCode, rejected.body).toBe(200);
      expect(data<ReleaseSettingChangeRequestWrite>(rejected)).toMatchObject({
        request: { status: 'rejected', stale: false, decidedBy: { id: c.id } },
        setting: { value: 900, pendingRequest: null },
      });
      expect((await actions('release_setting_change_reject')).map((row) => row.payload)).toEqual([
        { approvalId: first.id, key: START, reason: '값이 바뀌었습니다' },
      ]);
      expect(await rowOf(START)).toMatchObject({ value: 900 });
    });

    it('refuses a risk stage’s approval once another stage changed what it would do', async () => {
      for (const [key, value] of [
        [REDUCE_AT, 7000],
        [HALT_AT, 9000],
        [RATIO, 3000],
      ] as const) {
        await setReleaseSetting(t.db, { adminId: c.id, key, status: 'test', value });
      }
      // A raise of 중단 시작 inside a running combination: two admins' `increase`.
      const raise = await request(HALT_AT, { status: 'test', value: 9500, reason: '중단 늦추기' });
      expect(raise).toMatchObject({ basis: 'increase', stale: false });
      // One admin stops every bot by raising 축소 시작 above 중단 시작 (331-2).
      const stop = await patch(
        REDUCE_AT,
        { status: 'test', value: 9200, reason: '전체 봇 멈춤' },
        b,
      );
      expect(data<ReleaseSettingChangeResult>(stop).outcome).toBe('applied');
      // 중단 시작 itself still holds 9000, but approving the raise would now restart every bot
      // with 축소 시작 at 9200, which no second admin approved: stale.
      expect((await itemOf(HALT_AT)).pendingRequest).toMatchObject({ id: raise.id, stale: true });
      const listed = data<ReleaseSettingChangeRequest[]>(
        await get(`${BASE}/change-requests?status=pending`),
      );
      expect(listed.find((item) => item.id === raise.id)).toMatchObject({ stale: true });
      expectNotAllowed(
        await decide(raise.id, 'approve', c),
        'RELEASE_SETTING_NOT_ALLOWED',
        'stale',
      );
      expect(await rowOf(HALT_AT)).toMatchObject({ value: 9000 });
      expect((await requestRows()).find((row) => row.id === raise.id)?.status).toBe('pending');
      // Once the stop is undone the request does what it asked again, and is approved.
      const back = await patch(REDUCE_AT, { status: 'test', value: 7000, reason: '되돌림' }, b);
      expect(data<ReleaseSettingChangeResult>(back).outcome).toBe('requested');
      const backRequest = data<ReleaseSettingChangeResult>(back).request!;
      expect((await decide(backRequest.id, 'approve', c)).statusCode).toBe(200);
      expect((await itemOf(HALT_AT)).pendingRequest).toMatchObject({ id: raise.id, stale: false });
      const approved = await decide(raise.id, 'approve', c);
      expect(approved.statusCode, approved.body).toBe(200);
      expect(await rowOf(HALT_AT)).toMatchObject({ value: 9500, updatedBy: c.id });
    });

    it('lets only its requester retract it, and then takes a new one', async () => {
      const req = await request(START, { status: 'test', value: 1000, reason: '시작 지급' });
      expectNotAllowed(await decide(req.id, 'retract', b), 'APPROVAL_NOT_ALLOWED', 'not_requester');
      const retracted = await decide(req.id, 'retract', a);
      expect(retracted.statusCode, retracted.body).toBe(200);
      expect(data<ReleaseSettingChangeRequestWrite>(retracted).request.status).toBe('retracted');
      expect((await actions('release_setting_change_retract')).map((row) => row.payload)).toEqual([
        { approvalId: req.id, key: START },
      ]);
      expectNotAllowed(await decide(req.id, 'approve', b), 'APPROVAL_NOT_ALLOWED', 'retracted');
      await request(START, { status: 'test', value: 1000, reason: '다시 요청' });
      expect(await rowOf(START)).toBeUndefined();
    });

    it('closes a request whose key a release dropped, answering with no item', async () => {
      // A request as an earlier release left it, for a key this one no longer registers
      // (approval_requests keeps what was requested, so it is written so from the start).
      const retired = async () => {
        const [row] = await t.db
          .insert(schema.approvalRequests)
          .values({
            kind: RELEASE_SETTING_CHANGE_APPROVAL_KIND,
            targetType: 'release_setting',
            targetId: 'retired.key',
            payload: {
              key: 'retired.key',
              before: { status: 'undecided', value: null },
              after: { status: 'test', value: 1 },
              reason: '없어진 항목',
              basis: 'enter_value',
            },
            requestedBy: a.id,
            requestReason: '없어진 항목',
            requestedAt: new Date(),
          })
          .returning();
        return row!;
      };
      const first = await retired();
      // Its approval has nothing to write: NOT_FOUND, and it still waits.
      const approve = await decide(first.id, 'approve', b);
      expect(approve.statusCode, approve.body).toBe(404);
      expect((await requestRows()).find((row) => row.id === first.id)?.status).toBe('pending');
      // 반려 commits and says so — the item is gone, not the request.
      const rejected = await decide(first.id, 'reject', b, '항목이 없어졌습니다');
      expect(rejected.statusCode, rejected.body).toBe(200);
      expect(data<ReleaseSettingChangeRequestWrite>(rejected)).toMatchObject({
        request: { id: first.id, key: 'retired.key', label: null, status: 'rejected' },
        setting: null,
      });
      const second = await retired();
      const retracted = await decide(second.id, 'retract', a);
      expect(retracted.statusCode, retracted.body).toBe(200);
      expect(data<ReleaseSettingChangeRequestWrite>(retracted)).toMatchObject({
        request: { id: second.id, status: 'retracted' },
        setting: null,
      });
    });

    it('refuses a request no other admin could decide, writing nothing', async () => {
      await revoke(b);
      await revoke(c);
      expectNotAllowed(
        await patch(START, { status: 'test', value: 1000, reason: '혼자' }),
        'APPROVAL_NOT_ALLOWED',
        'no_decider',
      );
      expect(await requestRows()).toEqual([]);
      expect(await actions()).toEqual([]);
    });

    it('refuses the approval once its requester is no longer an admin; a 반려 still closes it', async () => {
      const req = await request(START, { status: 'test', value: 1000, reason: '시작 지급' });
      await revoke(a);
      expectNotAllowed(
        await decide(req.id, 'approve', b),
        'RELEASE_SETTING_NOT_ALLOWED',
        'requester_ineligible',
      );
      expect(await rowOf(START)).toBeUndefined();
      expect((await decide(req.id, 'reject', b)).statusCode).toBe(200);
    });

    it('answers another kind’s request as not found', async () => {
      const [other] = await t.db
        .insert(schema.approvalRequests)
        .values({
          kind: 'market_cancel',
          targetType: 'market',
          targetId: 'x',
          requestedBy: a.id,
          requestReason: '다른 종류',
          requestedAt: new Date(),
        })
        .returning();
      for (const decision of ['approve', 'reject', 'retract'] as const) {
        const res = await decide(other!.id, decision, decision === 'retract' ? a : b);
        expect(res.statusCode, decision).toBe(404);
      }
    });

    it('serialises two requests of one key: one waits, the other is refused', async () => {
      const answers = await Promise.all([
        patch(START, { status: 'test', value: 1000, reason: 'A' }, a),
        patch(START, { status: 'test', value: 2000, reason: 'B' }, b),
      ]);
      expect(answers.map((res) => res.statusCode).sort()).toEqual([200, 409]);
      expect(await requestRows()).toHaveLength(1);
    });
  });

  it('lists the requests newest first, by status and key, a page at a time', async () => {
    const first = await request(START, { status: 'test', value: 1000, reason: '첫째' });
    const second = await request(CAP, { status: 'test', value: 500, reason: '둘째' });
    expect((await decide(first.id, 'approve', b)).statusCode).toBe(200);
    const third = await request(TOP_N, { status: 'approved', value: 5, reason: '셋째' });

    const all = (await get(`${BASE}/change-requests`)).json<Page<ReleaseSettingChangeRequest>>();
    expect(all.data.map((row) => row.id)).toEqual([third.id, second.id, first.id]);
    const pending = (await get(`${BASE}/change-requests?status=pending`)).json<
      Page<ReleaseSettingChangeRequest>
    >();
    expect(pending.data.map((row) => row.id)).toEqual([third.id, second.id]);
    const byKey = (await get(`${BASE}/change-requests?key=${START}`)).json<
      Page<ReleaseSettingChangeRequest>
    >();
    expect(byKey.data).toMatchObject([
      { id: first.id, status: 'approved', decidedBy: { id: b.id } },
    ]);
    const page1 = (await get(`${BASE}/change-requests?limit=2`)).json<
      Page<ReleaseSettingChangeRequest>
    >();
    expect(page1.data.map((row) => row.id)).toEqual([third.id, second.id]);
    const page2 = (
      await get(
        `${BASE}/change-requests?limit=2&cursor=${encodeURIComponent(page1.meta.nextCursor!)}`,
      )
    ).json<Page<ReleaseSettingChangeRequest>>();
    expect(page2.data.map((row) => row.id)).toEqual([first.id]);
    expect(page2.meta.nextCursor).toBeNull();
    expect((await get(`${BASE}/change-requests?status=final`)).statusCode).toBe(400);
  });

  it('is closed to members and anonymous callers, and to a body naming another admin', async () => {
    const req = await request(START, { status: 'test', value: 1000, reason: '시작 지급' });
    for (const [method, url, payload] of [
      ['GET', `${BASE}/change-requests`, undefined],
      ['POST', `${BASE}/change-requests/${req.id}/approve`, { reason: '확인' }],
      ['POST', `${BASE}/change-requests/${req.id}/reject`, { reason: '확인' }],
      ['POST', `${BASE}/change-requests/${req.id}/retract`, {}],
    ] as const) {
      const asMember = await t.app.inject({
        method,
        url,
        headers: { ...jsonHeaders, cookie: member.cookie },
        payload: payload && { ...payload, expectedAccountId: member.id },
      });
      expect({ url, status: asMember.statusCode }).toEqual({ url, status: 403 });
      const anonymous = await t.app.inject({ method, url, headers: jsonHeaders, payload });
      expect({ url, status: anonymous.statusCode }).toEqual({ url, status: 401 });
    }
    for (const decision of ['approve', 'reject', 'retract'] as const) {
      const refused = await t.app.inject({
        method: 'POST',
        url: `${BASE}/change-requests/${req.id}/${decision}`,
        headers: { ...jsonHeaders, cookie: b.cookie },
        payload: { reason: '확인', expectedAccountId: c.id },
      });
      expect(refused.statusCode, decision).toBe(403);
      expect(errorOf(refused).details).toEqual([
        expect.objectContaining({ path: ['expectedAccountId'] }),
      ]);
    }
    const [row] = await t.db
      .select()
      .from(schema.approvalRequests)
      .where(
        and(eq(schema.approvalRequests.id, req.id), eq(schema.approvalRequests.status, 'pending')),
      );
    expect(row).toBeDefined();
  });
});
