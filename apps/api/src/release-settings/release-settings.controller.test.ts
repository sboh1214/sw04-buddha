/**
 * Release settings (#170) against the docker `test` profile, with a registry of test items
 * injected through `createTestApp({ releaseSettings })` — the shipped one holds the items the
 * issues that use them registered (the start grant, #70; the lead-close gap, #22; the retention
 * periods, #184), checked at the end. Covers
 * register → list → get → change → change log, the reason and value rules (text jsonb cannot hold
 * included), the refusal of a change to the current state, the undecided filter, the admin-only
 * surface and that a change and its record commit together. Skips when TEST_* are unset.
 */
import {
  findLedgerAccount,
  lockMarket,
  readLiveBook,
  readMarketMakerRuntime,
  runMarketMakerCycle,
  schema,
} from '@buddha/db';
import {
  checkOrderInvariants,
  completeOnboarding,
  createMarket,
  createMarketPause,
  createOpenedMarket,
  createUser,
  damageActualCoinForTest,
  openOrderIntake,
  placeTestOrder,
  setReleaseSetting,
} from '@buddha/db/test';
import {
  BOT_ORDER_TTL_SECONDS_SETTING,
  BOT_ORDER_RENEW_SECONDS_SETTING,
  RECALC_BATCH_MS_SETTING,
  CLAUDE_DAILY_DRAFT_LIMIT,
  CLAUDE_GENERATION_SETTINGS,
  CONSENT_RECORDS_RETENTION_SETTING,
  DISPUTE_WINDOW_SETTING,
  JSONB_LONE_SURROGATE_MESSAGE,
  JSONB_NUL_MESSAGE,
  LEAD_CLOSE_GAP_SETTING,
  MARKET_LIQUIDITY_DEFAULT_SETTINGS,
  MARKET_MAKER_REDUCE_AT_BP_SETTING,
  MARKET_MAKER_HALT_AT_BP_SETTING,
  MARKET_MAKER_REDUCE_RATIO_BP_SETTING,
  MARKET_MAKER_CONCENTRATION_TOP_N_SETTING,
  MARKET_MAKER_SUPPLY_CAP_SETTINGS,
  MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING,
  MARKET_MAKER_USE_PLANNED_RISK_SETTING,
  MARKET_MAKER_MAX_FUNDED_MARKETS_SETTING,
  MARKET_MAKER_MAX_ALLOCATED_COIN_SETTING,
  MARKET_MAKER_MAX_RESERVED_LOSS_COIN_SETTING,
  MARKET_MAKER_LOSS_BUDGET_COIN_SETTING,
  MARKET_MAKER_PROTECTION_SETTINGS,
  MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS,
  TRADING_ANOMALY_SETTINGS,
  ORDER_ACCEPTING_SETTING,
  RECONCILIATION_AUTO_PAUSE_SETTING,
  ORDER_RATE_LIMIT_SETTING,
  PRICE_ALERT_INTERVAL_MAX_HOURS,
  PRICE_ALERT_SETTINGS,
  PRICE_ALERT_THRESHOLD_MAX_PP,
  PRICE_PROTECTION_TICKS_SETTING,
  REGRANT_PERIOD_LIMIT_MAX,
  REGRANT_PERIOD_MAX_DAYS,
  REGRANT_SETTINGS,
  REGRANT_TOTAL_CAP_MAX_COIN,
  REGRANT_WAIT_MAX_HOURS,
  RELEASE_SETTINGS,
  RELEASE_SETTING_UNCHANGED_MESSAGE,
  RETENTION_PERIOD_MAX_DAYS,
  RETENTION_PERIOD_SETTINGS,
  START_COIN_SETTING,
  defineReleaseSetting,
  defineReleaseSettings,
  type ReleaseSetting,
  type ReleaseSettingChange,
  type ReleaseSettingChangeRequestWrite,
  type ReleaseSettingChangeResult,
} from '@buddha/shared';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MarketJobs } from '../jobs/market-jobs.service.js';
import { MarketPublisher } from '../realtime/market-publisher.js';
import * as z from 'zod';
import { AdminGuard } from '../auth/admin.guard.js';
import { NUL_MESSAGE } from '../common/pipes/validation.pipe.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { hasTestInfra } from '../test/setup-env.js';
import { waitForLockWaiter } from '../test/wait.js';
import { ReleaseSettingsService } from './release-settings.service.js';

const jsonHeaders = { origin: 'http://localhost:3000', 'content-type': 'application/json' };
const BASE = '/api/v1/admin/release-settings';

/**
 * The test items are observation values (#331): one admin changes them at once, save the move to
 * 승인됨 — a request another admin approves (`approvedChange`). The two-admin paths of the shipped
 * items are release-setting-approvals.controller.test's.
 */
const OBSERVATION = { group: 'observation' } as const;

const hours = defineReleaseSetting({
  key: 'test.period_hours',
  label: '시험 기간',
  unit: '시간',
  description: '시험용 항목: 정수 시간',
  schema: z.number().int().min(1).max(720),
  approval: OBSERVATION,
});
const window = defineReleaseSetting({
  key: 'test.window',
  label: '시험 구간',
  unit: null,
  description: '시험용 항목: 객체 값',
  schema: z.object({ from: z.number().int(), to: z.number().int() }).strict(),
  approval: OBSERVATION,
});
/** A string value: one that reads as JSON text (`"24"`) must come back as that string. */
const code = defineReleaseSetting({
  key: 'test.code',
  label: '시험 코드',
  unit: null,
  description: '시험용 항목: 문자열 값',
  schema: z.string().min(1).max(20),
  approval: OBSERVATION,
});
/** A value with keys of the admin's choosing: names to whole numbers. */
const limits = defineReleaseSetting({
  key: 'test.limits',
  label: '시험 한도',
  unit: null,
  description: '시험용 항목: 이름별 정수',
  schema: z.record(z.string(), z.number().int()),
  approval: OBSERVATION,
});
/**
 * Broken on purpose: its schema answers JSON null, which the type of a definition forbids and the
 * CHECK of release_settings refuses — the write that fails AFTER the record was inserted.
 */
const broken = defineReleaseSetting({
  key: 'test.broken',
  label: '깨진 항목',
  unit: null,
  description: '시험용 항목: 기록 뒤 쓰기가 실패한다',
  schema: z.number().transform(() => null) as unknown as z.ZodType<number>,
  approval: OBSERVATION,
});

/** U+0000: PostgreSQL's jsonb cannot hold it. */
const NUL = String.fromCharCode(0);

type ErrorBody = {
  error: { code: string; details?: { path: (string | number)[]; message: string }[] };
};
type ChangePage = { data: ReleaseSettingChange[]; meta: { nextCursor: string | null } };

describe.skipIf(!hasTestInfra)('release settings (integration)', () => {
  let t: TestApp;
  let admin: TestUser;
  let approver: TestUser;
  let member: TestUser;
  let adminNickname: string;
  let approverNickname: string;

  beforeAll(async () => {
    t = await createTestApp({
      releaseSettings: defineReleaseSettings([hours, window, code, limits, broken]),
    });
  });
  afterAll(async () => {
    await t?.close(); // undefined when beforeAll timed out waiting for the file lock
  });
  beforeEach(async () => {
    await t.reset();
    admin = await signUpTestUser(t);
    member = await signUpTestUser(t);
    const [profile] = await t.db
      .update(schema.profiles)
      .set({ role: 'admin' })
      .where(eq(schema.profiles.userId, admin.id))
      .returning();
    // An admin finishes the onboarding like any account before /admin answers it (ADR-0072).
    await completeOnboarding(t.db, { userId: admin.id });
    adminNickname = profile!.nickname!;
    // The guard caches roles for 60 s (PLAN 10.5); the promotion above happened behind it.
    await t.app.get(AdminGuard).invalidate(admin.id);
    // The other admin, who approves a change to 승인됨 (#331).
    approver = await signUpTestUser(t);
    const [other] = await t.db
      .update(schema.profiles)
      .set({ role: 'admin' })
      .where(eq(schema.profiles.userId, approver.id))
      .returning();
    await completeOnboarding(t.db, { userId: approver.id });
    approverNickname = other!.nickname!;
    await t.app.get(AdminGuard).invalidate(approver.id);
  });

  const get = (url: string, cookie = admin.cookie) =>
    t.app.inject({ method: 'GET', url, headers: { cookie } });
  // A change names the admin on screen (ADR-0092): `who`'s own account unless the payload names
  // another.
  const patch = (key: string, payload: Record<string, unknown>, who: TestUser = admin) =>
    t.app.inject({
      method: 'PATCH',
      url: `${BASE}/${key}`,
      headers: { ...jsonHeaders, cookie: who.cookie },
      payload: { expectedAccountId: who.id, ...payload },
    });

  const data = <T>(res: { json: <U>() => U }) => res.json<{ data: T }>().data;
  const errorOf = (res: { json: <U>() => U }) => res.json<ErrorBody>().error;
  const service = () => t.app.get(ReleaseSettingsService);
  /** The item a one-admin change answers (`applied`). */
  const applied = (res: { json: <U>() => U }) => {
    const result = data<ReleaseSettingChangeResult>(res);
    expect(result.outcome).toBe('applied');
    return result.setting;
  };

  /**
   * A change to 승인됨 (#331, 331-6): `admin` asks, `approver` approves with a reason. Answers the
   * approval and the item as it then is.
   */
  async function approvedChange(key: string, payload: Record<string, unknown>) {
    const requested = await patch(key, payload);
    expect(requested.statusCode, requested.body).toBe(200);
    const result = data<ReleaseSettingChangeResult>(requested);
    expect(result.outcome).toBe('requested');
    const res = await t.app.inject({
      method: 'POST',
      url: `${BASE}/change-requests/${result.request!.id}/approve`,
      headers: { ...jsonHeaders, cookie: approver.cookie },
      payload: { reason: '승인 확인', expectedAccountId: approver.id },
    });
    expect(res.statusCode, res.body).toBe(200);
    // An approval always answers with its item (only a dropped key has none, and is NOT_FOUND).
    return { res, setting: data<ReleaseSettingChangeRequestWrite>(res).setting! };
  }

  async function settingRows() {
    return t.db.select().from(schema.releaseSettings).orderBy(asc(schema.releaseSettings.key));
  }
  /** The change records (the requests' own records are release-setting-approvals' to read). */
  async function records() {
    return t.db
      .select()
      .from(schema.adminActions)
      .where(eq(schema.adminActions.type, 'release_setting_change'))
      .orderBy(asc(schema.adminActions.createdAt), asc(schema.adminActions.id));
  }

  it('lists every registered item, in registry order, as undecided before any change', async () => {
    const res = await get(BASE);
    expect(res.statusCode).toBe(200);
    const items = data<ReleaseSetting[]>(res);
    expect(items.map((item) => [item.key, item.status, item.value])).toEqual([
      [hours.key, 'undecided', null],
      [window.key, 'undecided', null],
      [code.key, 'undecided', null],
      [limits.key, 'undecided', null],
      [broken.key, 'undecided', null],
    ]);
    const { valueSchema, ...first } = items[0]!;
    expect(first).toEqual({
      key: 'test.period_hours',
      label: '시험 기간',
      unit: '시간',
      description: '시험용 항목: 정수 시간',
      status: 'undecided',
      value: null,
      updatedAt: null,
      updatedBy: null,
      approval: OBSERVATION,
      pendingRequest: null,
    });
    // What the admin screen can tell the value's shape from.
    expect(valueSchema).toMatchObject({ type: 'integer', minimum: 1, maximum: 720 });
    expect(items[1]).toMatchObject({ unit: null, valueSchema: { type: 'object' } });
  });

  it('changes an item with a reason: the row, its record and the answer agree', async () => {
    const res = await patch(hours.key, { status: 'test', value: 48, reason: '  내부 시험  ' });
    expect(res.statusCode).toBe(200);
    const item = applied(res);
    expect(item).toMatchObject({
      key: hours.key,
      status: 'test',
      value: 48,
      updatedBy: { id: admin.id, nickname: adminNickname },
    });

    const [row] = await settingRows();
    expect(row).toMatchObject({ key: hours.key, status: 'test', value: 48, updatedBy: admin.id });
    expect(item.updatedAt).toBe(row!.updatedAt.toISOString());
    const [record] = await records();
    expect(record).toMatchObject({
      adminId: admin.id,
      type: 'release_setting_change',
      targetType: 'release_setting',
      targetId: hours.key,
      payload: {
        key: hours.key,
        before: { status: 'undecided', value: null },
        after: { status: 'test', value: 48 },
        reason: '내부 시험',
        path: 'one_admin',
        basis: 'observation',
      },
    });
    // One instant for both: the record says when the value it describes took effect.
    expect(record!.createdAt.getTime()).toBe(row!.updatedAt.getTime());

    // The next change records the previous state as its `before`, and back to undecided too.
    await approvedChange(hours.key, { status: 'approved', value: 72, reason: '승인' });
    const back = await patch(hours.key, { status: 'undecided', reason: '재검토' });
    expect(applied(back)).toMatchObject({ status: 'undecided', value: null });
    expect((await records()).map((r) => r.payload)).toEqual([
      expect.anything(),
      expect.objectContaining({
        before: { status: 'test', value: 48 },
        after: { status: 'approved', value: 72 },
      }),
      expect.objectContaining({
        before: { status: 'approved', value: 72 },
        after: { status: 'undecided', value: null },
      }),
    ]);
    expect(await settingRows()).toMatchObject([{ status: 'undecided', value: null }]);
  });

  it('hands server code a typed reading of registered items only', async () => {
    expect(await service().get(hours)).toEqual({
      key: hours.key,
      status: 'undecided',
      value: null,
    });
    await patch(window.key, { status: 'proposal', value: { from: 1, to: 3 }, reason: '설계 제안' });
    const reading = await service().get(window);
    expect(reading).toEqual({ key: window.key, status: 'proposal', value: { from: 1, to: 3 } });
    if (reading.status !== 'undecided') {
      const to: number = reading.value.to; // typed by the definition's schema
      expect(to).toBe(3);
    }
    // Inside a caller's transaction as well.
    await t.db.transaction(async (tx) => {
      expect((await service().get(window, tx)).status).toBe('proposal');
    });

    // A definition the registry does not hold — another key, or a copy of a registered one.
    const unregistered = defineReleaseSetting({ ...hours, key: 'test.unregistered' });
    for (const definition of [unregistered, { ...hours }]) {
      await expect(service().get(definition)).rejects.toMatchObject({ code: 'INTERNAL' });
    }
  });

  it('keeps a string value that reads as JSON text a string, everywhere it is read', async () => {
    for (const value of ['24', 'null', '"x"', '{}']) {
      const res = await patch(code.key, { status: 'test', value, reason: '문자열' });
      expect(applied(res).value).toBe(value);
      expect(await service().get(code)).toEqual({ key: code.key, status: 'test', value });
      const listed = data<ReleaseSetting[]>(await get(`${BASE}?status=test`));
      expect(listed.map((item) => item.value)).toEqual([value]);
      const [latest] = (await get(`${BASE}/changes?limit=1`)).json<ChangePage>().data;
      expect(latest!.after).toEqual({ status: 'test', value });
    }
    // Each change recorded the previous string as its `before`, unchanged.
    const [latest] = (await get(`${BASE}/changes?limit=1`)).json<ChangePage>().data;
    expect(latest!.before).toEqual({ status: 'test', value: '"x"' });
  });

  it('refuses a change without a reason, writing nothing', async () => {
    for (const reason of [undefined, '', '   ', 'x'.repeat(501), 7]) {
      const res = await patch(hours.key, { status: 'test', value: 24, reason });
      expect({ reason, status: res.statusCode }).toEqual({ reason, status: 400 });
      expect(errorOf(res)).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(errorOf(res).details?.[0]?.path).toEqual(['reason']);
    }
    expect(await settingRows()).toEqual([]);
    expect(await records()).toEqual([]);
  });

  it('refuses a reason or a value jsonb cannot hold as bad input, writing nothing', async () => {
    // Codex #201: PostgreSQL's jsonb refuses U+0000 and a lone surrogate, so such text in the
    // reason or the value (admin_actions.payload, release_settings.value) failed the write as a
    // 500. It is now a VALIDATION_ERROR naming the field, before anything is written.
    const lone = JSONB_LONE_SURROGATE_MESSAGE;
    for (const [key, body, path, message] of [
      [hours.key, { value: 24, reason: NUL }, ['reason'], JSONB_NUL_MESSAGE],
      [hours.key, { value: 24, reason: `  사유${NUL}  ` }, ['reason'], JSONB_NUL_MESSAGE],
      [hours.key, { value: 24, reason: '사유\ud800' }, ['reason'], lone],
      [hours.key, { value: 24, reason: '\udc00사유' }, ['reason'], lone],
      [code.key, { value: `a${NUL}`, reason: '시험' }, ['value'], JSONB_NUL_MESSAGE],
      [code.key, { value: 'a\ud800', reason: '시험' }, ['value'], lone],
      [
        limits.key,
        { value: { [`a${NUL}`]: 1 }, reason: '시험' },
        ['value', `a${NUL}`],
        `key ${JSONB_NUL_MESSAGE}`,
      ],
      [
        limits.key,
        { value: { 'a\udbff': 1 }, reason: '시험' },
        ['value', 'a\udbff'],
        `key ${lone}`,
      ],
    ] as const) {
      const res = await patch(key, { status: 'test', ...body });
      expect({ body, status: res.statusCode }).toEqual({ body, status: 400 });
      expect(errorOf(res)).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: [{ path, message }],
      });
    }
    expect(await settingRows()).toEqual([]);
    expect(await records()).toEqual([]);
    // A NUL reads the same whether the body schema or the global pipe's sweep finds it.
    expect(JSONB_NUL_MESSAGE).toBe(NUL_MESSAGE);

    // Paired surrogates and the other control characters are text jsonb holds: stored as sent.
    const value = { '😀': 1, 'a\u0001': 2 };
    const res = await patch(limits.key, { status: 'test', value, reason: '😀\u001f사유' });
    expect(res.statusCode).toBe(200);
    expect(applied(res).value).toEqual(value);
    expect(await records()).toMatchObject([
      { payload: { after: { status: 'test', value }, reason: '😀\u001f사유' } },
    ]);
  });

  it('checks the value against the status rule and the item, writing nothing', async () => {
    for (const [key, body, path] of [
      [hours.key, { status: 'test', value: 0 }, ['value']],
      [hours.key, { status: 'test', value: 1.5 }, ['value']],
      [hours.key, { status: 'test', value: '24' }, ['value']],
      [hours.key, { status: 'approved' }, ['value']],
      [hours.key, { status: 'approved', value: null }, ['value']],
      [hours.key, { status: 'undecided', value: 24 }, ['value']],
      [window.key, { status: 'test', value: { from: 1, to: 'x' } }, ['value', 'to']],
      [window.key, { status: 'test', value: { from: 1, to: 2, extra: 3 } }, ['value']],
      [hours.key, { status: 'final', value: 24 }, ['status']],
    ] as const) {
      const res = await patch(key, { ...body, reason: '시험' });
      expect({ body, status: res.statusCode }).toEqual({ body, status: 400 });
      expect(errorOf(res).code).toBe('VALIDATION_ERROR');
      expect(errorOf(res).details?.[0]?.path).toEqual(path);
    }
    expect(await settingRows()).toEqual([]);
    expect(await records()).toEqual([]);
  });

  it('refuses a change to the current status and value, writing and recording nothing', async () => {
    const unchanged = { path: [], message: RELEASE_SETTING_UNCHANGED_MESSAGE };
    async function expectUnchanged(key: string, body: Record<string, unknown>) {
      const res = await patch(key, { ...body, reason: '같은 값' });
      expect({ body, status: res.statusCode }).toEqual({ body, status: 400 });
      expect(errorOf(res)).toMatchObject({ code: 'VALIDATION_ERROR', details: [unchanged] });
    }

    // No row is undecided with no value: going "back" to undecided changes nothing.
    await expectUnchanged(hours.key, { status: 'undecided' });
    await expectUnchanged(hours.key, { status: 'undecided', value: null });
    expect(await settingRows()).toEqual([]);
    expect(await records()).toEqual([]);

    await patch(hours.key, { status: 'test', value: 24, reason: '시험' });
    await patch(window.key, { status: 'proposal', value: { from: 1, to: 3 }, reason: '제안' });
    await patch(code.key, { status: 'test', value: '24', reason: '문자열' });
    const before = { rows: await settingRows(), records: await records() };

    await expectUnchanged(hours.key, { status: 'test', value: 24 });
    // The same object with its members in another order (jsonb does not keep the order).
    await expectUnchanged(window.key, { status: 'proposal', value: { to: 3, from: 1 } });
    await expectUnchanged(code.key, { status: 'test', value: '24' });
    expect(await settingRows()).toEqual(before.rows);
    expect(await records()).toEqual(before.records);

    // A new status with the same value, or a new value of the same type, is a change.
    await approvedChange(hours.key, { status: 'approved', value: 24, reason: '승인' });
    expect(
      (await patch(code.key, { status: 'test', value: '25', reason: '바꿈' })).statusCode,
    ).toBe(200);
    expect(await records()).toHaveLength(before.records.length + 2);
  });

  it('refuses the second of two identical concurrent changes: it found the first done', async () => {
    const body = { status: 'test', value: 10, reason: '동시' };
    const answers = await Promise.all([patch(hours.key, body), patch(hours.key, body)]);
    expect(answers.map((res) => res.statusCode).sort()).toEqual([200, 400]);
    const refused = answers.find((res) => res.statusCode === 400)!;
    expect(errorOf(refused).details).toEqual([
      { path: [], message: RELEASE_SETTING_UNCHANGED_MESSAGE },
    ]);
    expect(await records()).toHaveLength(1);
    expect(await settingRows()).toMatchObject([{ status: 'test', value: 10 }]);
  });

  it('answers 404 for a key no item has and 400 for a malformed one', async () => {
    const unknown = await patch('test.unknown', { status: 'test', value: 1, reason: '시험' });
    expect(unknown.statusCode).toBe(404);
    expect(errorOf(unknown).code).toBe('NOT_FOUND');
    const malformed = await patch('Test-Key', { status: 'test', value: 1, reason: '시험' });
    expect(malformed.statusCode).toBe(400);
    expect(errorOf(malformed).code).toBe('VALIDATION_ERROR');
    expect(await records()).toEqual([]);
  });

  it('lists only the undecided items, or those of any one status', async () => {
    await patch(hours.key, { status: 'test', value: 24, reason: '시험' });
    const keys = async (query: string) =>
      data<ReleaseSetting[]>(await get(`${BASE}${query}`)).map((item) => item.key);
    expect(await keys('?status=undecided')).toEqual([window.key, code.key, limits.key, broken.key]);
    expect(await keys('?status=test')).toEqual([hours.key]);
    expect(await keys('?status=approved')).toEqual([]);
    expect((await get(`${BASE}?status=final`)).statusCode).toBe(400);
  });

  it('pages the change records newest first, with the actor, and by key', async () => {
    await patch(hours.key, { status: 'proposal', value: 24, reason: '첫 제안' });
    await patch(window.key, { status: 'test', value: { from: 0, to: 1 }, reason: '시험값' });
    const { setting: approved } = await approvedChange(hours.key, {
      status: 'approved',
      value: 24,
      reason: '승인',
    });
    // A record of a key the registry no longer holds keeps its place, with no label — written
    // 1 ms after the last change, so the order below does not hang on the clock's resolution.
    await t.db.insert(schema.adminActions).values({
      adminId: admin.id,
      type: 'release_setting_change',
      targetType: 'release_setting',
      targetId: 'test.retired',
      payload: {
        key: 'test.retired',
        before: { status: 'undecided', value: null },
        after: { status: 'test', value: true },
        reason: '없어진 항목',
      },
      createdAt: new Date(Date.parse(approved.updatedAt!) + 1),
    });
    // Another type in the same log is not a release setting change.
    await t.db
      .insert(schema.adminActions)
      .values({ adminId: admin.id, type: 'market_open', targetType: 'market', targetId: 'x' });

    const first = await get(`${BASE}/changes?limit=2`);
    expect(first.statusCode).toBe(200);
    const page1 = first.json<ChangePage>();
    expect(page1.data.map((c) => [c.key, c.reason])).toEqual([
      ['test.retired', '없어진 항목'],
      [hours.key, '승인'],
    ]);
    expect(page1.data[0]).toMatchObject({ label: null, after: { status: 'test', value: true } });
    const { id, createdAt, approvalId, ...latest } = page1.data[1]!;
    // Written by the approver, with the request's reason, its requester and the approval (#331).
    expect(latest).toEqual({
      key: hours.key,
      label: '시험 기간',
      before: { status: 'proposal', value: 24 },
      after: { status: 'approved', value: 24 },
      reason: '승인',
      actor: { id: approver.id, nickname: approverNickname },
      path: 'two_admin',
      basis: 'approved_target',
      requestedBy: { id: admin.id, nickname: adminNickname },
      approvalReason: '승인 확인',
    });
    expect(approvalId).toEqual(expect.any(String));
    const [record] = await t.db
      .select()
      .from(schema.adminActions)
      .where(eq(schema.adminActions.id, id));
    expect(record!.createdAt.toISOString()).toBe(createdAt);
    expect(page1.meta.nextCursor).not.toBeNull();

    const second = await get(
      `${BASE}/changes?limit=2&cursor=${encodeURIComponent(page1.meta.nextCursor!)}`,
    );
    const page2 = second.json<ChangePage>();
    expect(page2.data.map((c) => [c.key, c.reason])).toEqual([
      [window.key, '시험값'],
      [hours.key, '첫 제안'],
    ]);
    expect(page2.meta.nextCursor).toBeNull();

    const byKey = await get(`${BASE}/changes?key=${hours.key}`);
    expect(byKey.json<ChangePage>().data.map((c) => [c.reason, c.path])).toEqual([
      ['승인', 'two_admin'],
      ['첫 제안', 'one_admin'],
    ]);
    // A record written before #331 (or by the DB factory) has no path.
    expect(page1.data[0]).toMatchObject({ path: null, basis: null, requestedBy: null });
    expect((await get(`${BASE}/changes?key=Not-A-Key`)).statusCode).toBe(400);
  });

  it('serialises concurrent changes of one key: both commit, each recording the other', async () => {
    const [a, b] = await Promise.all([
      patch(hours.key, { status: 'test', value: 10, reason: 'A' }),
      patch(hours.key, { status: 'test', value: 20, reason: 'B' }),
    ]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    const rows = await records();
    // Strictly later, even within one millisecond of the first: the order is the commit order.
    expect(rows).toHaveLength(2);
    expect(rows[1]!.createdAt.getTime()).toBeGreaterThan(rows[0]!.createdAt.getTime());
    const payloads = rows.map((r) => r.payload as { before: unknown; after: unknown });
    // The second to commit saw the first's value as its `before`; the row holds the second.
    expect(payloads[0]!.before).toEqual({ status: 'undecided', value: null });
    expect(payloads[1]!.before).toEqual(payloads[0]!.after);
    expect((await settingRows())[0]).toMatchObject({
      value: (payloads[1]!.after as { value: number }).value,
    });
  });

  it('makes each change of a key later than the last, even when the clock has not passed it', async () => {
    // A change stored a minute ahead of the database clock: the next one is recorded 1 ms after
    // it rather than at the clock's earlier instant (migration 0020 would refuse that UPDATE).
    const ahead = new Date(Date.now() + 60_000);
    const stored = { status: 'test', value: 10 } as const;
    await t.db.transaction(async (tx) => {
      await tx.insert(schema.adminActions).values({
        adminId: admin.id,
        type: 'release_setting_change',
        targetType: 'release_setting',
        targetId: hours.key,
        payload: {
          key: hours.key,
          before: { status: 'undecided', value: null },
          after: stored,
          reason: '앞선 시각',
        },
        createdAt: ahead,
      });
      await tx
        .insert(schema.releaseSettings)
        .values({ key: hours.key, ...stored, updatedAt: ahead, updatedBy: admin.id });
    });

    const res = await patch(hours.key, { status: 'test', value: 20, reason: '다음 변경' });
    expect(res.statusCode).toBe(200);
    const next = ahead.getTime() + 1;
    expect(Date.parse(applied(res).updatedAt!)).toBe(next);
    const [, record] = await records();
    expect(record!.createdAt.getTime()).toBe(next);
    expect(record!.payload).toMatchObject({ before: stored, after: { status: 'test', value: 20 } });
    expect((await settingRows())[0]!.updatedAt.getTime()).toBe(next);
  });

  it('commits a change and its record together or not at all', async () => {
    // The record is inserted first, then the row write fails (the CHECK refuses JSON null):
    // the whole transaction rolls back and no record is left describing a change that never was.
    const res = await patch(broken.key, { status: 'test', value: 1, reason: '시험' });
    expect(res.statusCode).toBe(500);
    expect(errorOf(res).code).toBe('INTERNAL');
    expect(await settingRows()).toEqual([]);
    expect(await records()).toEqual([]);
  });

  it('is closed to members and anonymous callers, on reads and writes alike', async () => {
    await patch(hours.key, { status: 'test', value: 24, reason: '시험' });
    for (const [method, url, payload] of [
      ['GET', BASE, undefined],
      ['GET', `${BASE}?status=undecided`, undefined],
      ['GET', `${BASE}/changes`, undefined],
      ['PATCH', `${BASE}/${hours.key}`, { status: 'approved', value: 72, reason: '시험' }],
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
    // A cookie-authenticated change from a foreign Origin (CSRF) is refused as well.
    const foreign = await t.app.inject({
      method: 'PATCH',
      url: `${BASE}/${hours.key}`,
      headers: { ...jsonHeaders, origin: 'https://evil.example', cookie: admin.cookie },
      payload: { status: 'approved', value: 72, reason: '시험' },
    });
    expect(foreign.statusCode).toBe(403);
    expect(await settingRows()).toMatchObject([{ status: 'test', value: 24 }]);
    expect(await records()).toHaveLength(1);
  });

  it('refuses a change that names another admin than the cookie’s, or none, before the item is read (ADR-0092)', async () => {
    const other = await signUpTestUser(t);
    await t.db
      .update(schema.profiles)
      .set({ role: 'admin' })
      .where(eq(schema.profiles.userId, other.id));
    await completeOnboarding(t.db, { userId: other.id });
    await t.app.get(AdminGuard).invalidate(other.id);
    await patch(hours.key, { status: 'test', value: 24, reason: '시험' });
    const before = { rows: await settingRows(), records: await records() };
    // The screen still shows `admin` while the tab's cookie is `other`'s — on an unknown key
    // too: refused before the key is looked up.
    for (const key of [hours.key, 'test.unknown']) {
      const refused = await patch(
        key,
        { status: 'approved', value: 72, reason: '다른 운영자', expectedAccountId: admin.id },
        other,
      );
      expect(refused.statusCode, refused.body).toBe(403);
      expect(errorOf(refused).code).toBe('FORBIDDEN');
      expect(errorOf(refused).details?.[0]?.path).toEqual(['expectedAccountId']);
    }
    // No account at all: a validation error naming the field.
    const unnamed = await patch(hours.key, {
      status: 'approved',
      value: 72,
      reason: '이름 없음',
      expectedAccountId: undefined,
    });
    expect(unnamed.statusCode, unnamed.body).toBe(400);
    expect(errorOf(unnamed).details?.map((detail) => detail.path)).toEqual([['expectedAccountId']]);
    expect({ rows: await settingRows(), records: await records() }).toEqual(before);
    // The cookie's own account is taken, and recorded as the one who changed it.
    const own = await patch(hours.key, { status: 'test', value: 72, reason: '시험' }, other);
    expect(own.statusCode, own.body).toBe(200);
    expect((await records()).at(-1)?.adminId).toBe(other.id);
  });
});

describe.skipIf(!hasTestInfra)('the shipped registry (integration)', () => {
  let t: TestApp;
  let admin: TestUser;
  let approver: TestUser;

  beforeAll(async () => {
    // No `releaseSettings`: the app runs what production ships (RELEASE_SETTINGS).
    t = await createTestApp();
  });
  afterAll(async () => {
    await t?.close(); // undefined when beforeAll timed out waiting for the file lock
  });
  beforeEach(async () => {
    await t.reset();
    admin = await signUpTestUser(t);
    await t.db
      .update(schema.profiles)
      .set({ role: 'admin' })
      .where(eq(schema.profiles.userId, admin.id));
    // An admin finishes the onboarding like any account before /admin answers it (ADR-0072).
    await completeOnboarding(t.db, { userId: admin.id });
    await t.app.get(AdminGuard).invalidate(admin.id);
    approver = await signUpTestUser(t);
    await t.db
      .update(schema.profiles)
      .set({ role: 'admin' })
      .where(eq(schema.profiles.userId, approver.id));
    await completeOnboarding(t.db, { userId: approver.id });
    await t.app.get(AdminGuard).invalidate(approver.id);
  });

  const patchShipped = (key: string, payload: Record<string, unknown>) =>
    t.app.inject({
      method: 'PATCH',
      url: `${BASE}/${key}`,
      headers: { ...jsonHeaders, cookie: admin.cookie },
      payload: { expectedAccountId: admin.id, ...payload },
    });

  const approveShipped = (requestId: string) =>
    t.app.inject({
      method: 'POST',
      url: `${BASE}/change-requests/${requestId}/approve`,
      headers: { ...jsonHeaders, cookie: approver.cookie },
      payload: { reason: '승인 확인', expectedAccountId: approver.id },
    });

  /**
   * A change by `admin` (#331): applied at once when the item's rule lets one admin, otherwise the
   * request `approver` approves. Answers the last response (the PATCH's when it was refused).
   */
  async function changeThrough(key: string, payload: Record<string, unknown>) {
    const res = await patchShipped(key, payload);
    if (res.statusCode !== 200) return res;
    const result = res.json<{ data: ReleaseSettingChangeResult }>().data;
    if (result.outcome === 'applied') return res;
    return approveShipped(result.request!.id);
  }

  it('dispatches an approved setting change to enabled M15 markets only after commit (#425)', async () => {
    const marked = (await createOpenedMarket(t.db, { m15Rules: true })).market.id;
    const legacy = (await createOpenedMarket(t.db, { m15Rules: false })).market.id;
    const generation = async (id: string) => (await readMarketMakerRuntime(t.db, id))!.generation;
    const original = await generation(marked);
    const old = await generation(legacy);
    const deliveries: [string, bigint, bigint][] = [];
    const enqueue = vi
      .spyOn(t.app.get(MarketJobs), 'refreshMarketMaker')
      .mockImplementation(async (id, next) => {
        deliveries.push([id, next, await generation(id)]);
      });
    try {
      const body = { reason: '갱신 주기 확인', value: 250 };
      const key = RECALC_BATCH_MS_SETTING.key;
      const test = await patchShipped(key, { ...body, status: 'test', expectedUpdatedAt: null });
      expect(test.statusCode).toBe(200);
      const res = await patchShipped(key, {
        ...body,
        status: 'approved',
        expectedUpdatedAt: test.json<{ data: ReleaseSettingChangeResult }>().data.setting.updatedAt,
      });
      const pending = res.json<{ data: ReleaseSettingChangeResult }>().data;
      expect(pending.outcome).toBe('requested');
      expect(deliveries).toEqual([]);
      expect((await approveShipped(pending.request!.id)).statusCode).toBe(200);
      expect(deliveries).toEqual([[marked, original + 1n, original + 1n]]);
      const renewed = await changeThrough(BOT_ORDER_TTL_SECONDS_SETTING.key, {
        status: 'approved',
        value: 10,
        reason: '유효기간 확인',
        expectedUpdatedAt: null,
      });
      expect(renewed.statusCode).toBe(200);
      expect(deliveries.at(-1)).toEqual([marked, original + 2n, original + 2n]);
      expect(await generation(legacy)).toEqual(old);
    } finally {
      enqueue.mockRestore();
    }
  });

  describe('effective maker timing changes (#426)', () => {
    const ttl = BOT_ORDER_TTL_SECONDS_SETTING.key;
    const renewal = BOT_ORDER_RENEW_SECONDS_SETTING.key;
    const batch = RECALC_BATCH_MS_SETTING.key;
    const withdraw = { status: 'undecided', reason: '처리 시간 적용 중단' };
    const setting = async (key: string) =>
      (
        await t.db.select().from(schema.releaseSettings).where(eq(schema.releaseSettings.key, key))
      )[0];
    const orders = () => t.db.select().from(schema.orders).orderBy(schema.orders.arrivalSeq);
    const checks = () =>
      t.db.select().from(schema.reconciliationResults).orderBy(schema.reconciliationResults.id);

    async function quoted(m15Rules: boolean) {
      const { market } = await createOpenedMarket(t.db, {
        m15Rules,
        liquiditySettings: {
          budgetCoin: 10_000n,
          maxLossCoin: 5_000n,
          b: 100_000,
          levels: 3,
          quantity: 10,
          safetyTicks: 1,
        },
      });
      const run = await t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId: market.id }));
      expect(run).toMatchObject({ outcome: 'ready', bookChanged: true });
      return market.id;
    }

    async function reviewed(key: string, body: Record<string, unknown>) {
      return patchShipped(key, {
        ...body,
        expectedUpdatedAt: (await setting(key))?.updatedAt.toISOString() ?? null,
      });
    }
    async function propose(key: string, value: number) {
      const res = await reviewed(key, { status: 'approved', value, reason: '처리 시간 변경' });
      expect(res.statusCode, res.body).toBe(200);
      const pending = res.json<{ data: ReleaseSettingChangeResult }>().data;
      expect(pending.outcome).toBe('requested');
      return pending.request!.id;
    }

    it('submits a timing proposal without locking live markets until approval (#426)', async () => {
      const { market } = await createOpenedMarket(t.db, { m15Rules: true });
      await t.db.transaction(async (tx) => {
        await lockMarket(tx, market.id);
        await propose(ttl, 120);
        expect(await setting(ttl)).toBeUndefined();
        expect(await checks()).toEqual([]);
      });
    });

    it('leaves supply and market locks free for edits between inactive values', async () => {
      await openOrderIntake(t.db, { adminId: admin.id });
      await setReleaseSetting(t.db, {
        adminId: admin.id,
        key: batch,
        status: 'approved',
        value: 1000,
      });
      const marketId = await quoted(true);
      const before = await readMarketMakerRuntime(t.db, marketId);
      const refresh = vi.spyOn(t.app.get(MarketJobs), 'refreshMarketMakers').mockResolvedValue();
      try {
        await t.db.transaction(async (tx) => {
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock_shared(hashtext('buddha:bot_supply'),1)`,
          );
          await lockMarket(tx, marketId);
          for (const key of [ttl, renewal]) {
            for (const status of ['test', 'proposal']) {
              const result = await reviewed(key, {
                status,
                value: status === 'test' ? 10 : 20,
                reason: '검토용 수치 변경',
              });
              expect(result.statusCode, result.body).toBe(200);
              expect(await setting(key)).toMatchObject({ status });
            }
          }
        });
        expect(refresh).not.toHaveBeenCalled();
        expect(await checks()).toEqual([]);
        expect(await readMarketMakerRuntime(t.db, marketId)).toEqual(before);
      } finally {
        refresh.mockRestore();
      }
    });

    it.each([ttl, renewal, batch])(
      'refuses a stale or unversioned %s edit after another admin approves',
      async (key) => {
        const initial = await reviewed(key, { status: 'test', value: 30, reason: '시험 중' });
        expect(initial.statusCode, initial.body).toBe(200);
        const revision = initial.json<{ data: ReleaseSettingChangeResult }>().data.setting
          .updatedAt;
        const approved = await approveShipped(await propose(key, 30));
        expect(approved.statusCode, approved.body).toBe(200);
        await openOrderIntake(t.db, { adminId: admin.id });
        const marketId = await quoted(true);
        const before = await orders();
        const current = await setting(key);
        const runtime = await readMarketMakerRuntime(t.db, marketId);
        expect(current?.status).toBe('approved');
        expect(before).toHaveLength(2);
        for (const expectedUpdatedAt of [revision, null, undefined]) {
          const stale = await patchShipped(key, {
            status: 'test',
            value: 40,
            reason: '이전 시험값 편집',
            expectedUpdatedAt,
          });
          expect(stale.statusCode, stale.body).toBe(409);
          expect(stale.json()).toMatchObject({
            error: { code: 'RELEASE_SETTING_NOT_ALLOWED', details: { reason: 'stale' } },
          });
        }
        expect(await setting(key)).toEqual(current);
        expect(await orders()).toEqual(before);
        expect(await checks()).toEqual([]);
        expect(await readMarketMakerRuntime(t.db, marketId)).toEqual(runtime);
      },
    );

    it('checks the revision again after restarting a withdrawal in supply-first order', async () => {
      await openOrderIntake(t.db, { adminId: admin.id });
      await setReleaseSetting(t.db, {
        adminId: admin.id,
        key: ttl,
        status: 'approved',
        value: 120,
      });
      const marketId = await quoted(true);
      const before = await orders();
      const expectedUpdatedAt = (await setting(ttl))!.updatedAt.toISOString();
      let submitted!: Promise<Awaited<ReturnType<typeof patchShipped>>>;
      await t.db.transaction(async (tx) => {
        await lockMarket(tx, marketId);
        submitted = Promise.resolve(patchShipped(ttl, { ...withdraw, expectedUpdatedAt }));
        await waitForLockWaiter(t.db.$client, 'withdrawal waits for a busy market');
        // The first transaction released the setting lock. Simulate a writer
        // completing while the withdrawal waits to acquire all market locks.
        await setReleaseSetting(t.db, {
          adminId: approver.id,
          key: ttl,
          status: 'approved',
          value: 90,
        });
      });
      const res = await submitted;
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json()).toMatchObject({
        error: { code: 'RELEASE_SETTING_NOT_ALLOWED', details: { reason: 'stale' } },
      });
      expect(await setting(ttl)).toMatchObject({ status: 'approved', value: 90 });
      expect(await checks()).toEqual([]);
      expect(await orders()).toEqual(before);
    });

    it.each([
      { key: ttl, value: 120 },
      { key: renewal, value: 8 },
      { key: batch, value: null },
    ])(
      'cancels only marked bot remainders and signals the committed result once for $key',
      async ({ key, value }) => {
        await openOrderIntake(t.db, { adminId: admin.id });
        if (key !== ttl)
          await setReleaseSetting(t.db, {
            adminId: admin.id,
            key: ttl,
            status: 'approved',
            value: 120,
          });
        if (key === renewal)
          await setReleaseSetting(t.db, { adminId: admin.id, key, status: 'approved', value: 5 });
        if (key === batch)
          await setReleaseSetting(t.db, { adminId: admin.id, key, status: 'approved', value: 250 });
        const marked = await quoted(true);
        const legacy = await quoted(false);
        const member = (await createUser(t.db, { balanceCoin: 1_000n })).user.id;
        const bid = (await readLiveBook(t.db, marked)).find(
          (o) => o.outcome === 'YES' && o.remainingQty > 1,
        )!;
        expect(
          await placeTestOrder(t.db, {
            marketId: marked,
            ownerId: member,
            outcome: 'NO',
            limitPriceCoin: 100 - bid.priceCoin,
          }),
        ).toMatchObject({ kind: 'placed', order: { status: 'filled' } });
        expect(
          await placeTestOrder(t.db, { marketId: marked, ownerId: member, limitPriceCoin: 1 }),
        ).toMatchObject({ kind: 'placed', order: { status: 'open' } });
        const before = await orders();
        const original = (await readMarketMakerRuntime(t.db, marked))!;
        const unmarked = await readMarketMakerRuntime(t.db, legacy);
        const expected = original.generation + 1n;
        // Capture what an independent reader can see at each callback, outside the writer's transaction.
        const publications: { ids: string[]; status: string | undefined; value: unknown }[] = [];
        const deliveries: [string, bigint, bigint][] = [];
        const book = vi
          .spyOn(t.app.get(MarketPublisher), 'publishBook')
          .mockImplementation(async (ids) => {
            publications.push({
              ids: [...ids],
              status: (await orders()).find((o) => o.id === bid.id)?.status,
              value: (await setting(key))?.value,
            });
          });
        const refresh = vi
          .spyOn(t.app.get(MarketJobs), 'refreshMarketMaker')
          .mockImplementation(async (id, next) => {
            deliveries.push([id, next, (await readMarketMakerRuntime(t.db, id))!.generation]);
          });
        try {
          if (key === ttl) {
            // A test value is not active even though it is written immediately.
            const test = await reviewed(key, {
              status: 'test',
              value,
              reason: '처리 시간 시험',
            });
            expect(test.statusCode, test.body).toBe(200);
            expect(await setting(key)).toMatchObject({ status: 'test' });
          }
          const previous = await setting(key);
          const pending = value === null ? null : await propose(key, value);
          expect(await orders()).toEqual(before);
          expect(await checks()).toEqual([]);
          expect(await setting(key)).toEqual(previous);
          expect(await readMarketMakerRuntime(t.db, marked)).toEqual(original);
          expect(book).not.toHaveBeenCalled();
          expect(refresh).not.toHaveBeenCalled();

          const res = pending ? await approveShipped(pending) : await reviewed(key, withdraw);
          expect(res.statusCode, res.body).toBe(200);
          expect(await setting(key)).toMatchObject({
            status: pending ? 'approved' : 'undecided',
            value,
          });
          expect(publications).toEqual([{ ids: [marked], status: 'cancelled', value }]);
          expect(deliveries).toEqual([[marked, expected, expected]]);
          expect(await readMarketMakerRuntime(t.db, legacy)).toEqual(unmarked);
          expect(await readMarketMakerRuntime(t.db, marked)).toMatchObject({
            generation: expected,
            controlGeneration: original.controlGeneration,
            desiredEnabled: true,
          });
          expect(await checks()).toMatchObject([
            { marketId: marked, actorId: pending ? approver.id : admin.id, passed: true },
          ]);
          const after = await orders();
          expect(after).toHaveLength(before.length);
          for (const order of before) {
            const actual = after.find((o) => o.id === order.id);
            if (order.marketId === legacy || order.userId === member) expect(actual).toEqual(order);
            else expect(actual).toMatchObject({ status: 'cancelled', filledQty: order.filledQty });
          }
          expect(after.find((o) => o.id === bid.id)).toMatchObject({
            status: 'cancelled',
            filledQty: 1,
          });
          expect(await checkOrderInvariants(t.db)).toEqual([]);
        } finally {
          book.mockRestore();
          refresh.mockRestore();
        }
      },
    );

    it.each(['damage', 'hold'] as const)(
      'rolls back every book, setting and approval on %s with live orders',
      async (incident) => {
        await openOrderIntake(t.db, { adminId: admin.id });
        await setReleaseSetting(t.db, {
          adminId: admin.id,
          key: ttl,
          status: 'approved',
          value: 120,
        });
        // The later market fails after the first cancellation and reconciliation.
        const ids = [await quoted(true), await quoted(true)].sort();
        const marketId = ids[1]!;
        const funds = await findLedgerAccount(t.db, { kind: 'market_maker_funds', marketId });
        if (incident === 'hold')
          await createMarketPause(t.db, { marketId, by: admin.id, reason: 'ledger_failure' });
        expect((await orders()).some((o) => o.marketId === marketId && o.status === 'open')).toBe(
          true,
        );
        const read = async () => ({
          row: await setting(ttl),
          orders: await orders(),
          checks: await checks(),
          runtimes: await Promise.all(ids.map((id) => readMarketMakerRuntime(t.db, id))),
          audit: await t.db
            .select()
            .from(schema.adminActions)
            .where(eq(schema.adminActions.targetId, ttl))
            .orderBy(schema.adminActions.id),
          approvals: await t.db
            .select()
            .from(schema.approvalRequests)
            .where(eq(schema.approvalRequests.targetId, ttl)),
        });
        const refused = (res: Awaited<ReturnType<typeof patchShipped>>) => {
          expect(res.statusCode, res.body).toBe(409);
          expect(res.json()).toMatchObject({
            error: {
              code: 'RELEASE_SETTING_NOT_ALLOWED',
              details: { reason: 'maker_timing_unavailable' },
            },
          });
        };
        const book = vi.spyOn(t.app.get(MarketPublisher), 'publishBook').mockResolvedValue();
        const refresh = vi.spyOn(t.app.get(MarketJobs), 'refreshMarketMaker').mockResolvedValue();
        if (incident === 'damage') await damageActualCoinForTest(funds!.id, 1n);
        try {
          const before = await read();
          refused(await reviewed(ttl, withdraw));
          expect(await read()).toEqual(before);
          const id = await propose(ttl, 180);
          const pending = await read();
          expect(pending.approvals).toMatchObject([{ id, status: 'pending' }]);
          refused(await approveShipped(id));
          expect(await read()).toEqual(pending);
          expect(book).not.toHaveBeenCalled();
          expect(refresh).not.toHaveBeenCalled();
        } finally {
          book.mockRestore();
          refresh.mockRestore();
          if (incident === 'damage') await damageActualCoinForTest(funds!.id, -1n);
        }
        expect(await checkOrderInvariants(t.db)).toEqual([]);
      },
    );
  });

  it('does not queue behind a busy market when applying a risk setting (#425)', async () => {
    const busy = (await createOpenedMarket(t.db, { m15Rules: true })).market.id;
    const available = (await createOpenedMarket(t.db, { m15Rules: true })).market.id;
    const enqueue = vi.spyOn(t.app.get(MarketJobs), 'refreshMarketMakers').mockResolvedValue();
    try {
      const enabled = await changeThrough(RECALC_BATCH_MS_SETTING.key, {
        status: 'approved',
        value: 250,
        reason: '묶음 활성화',
        expectedUpdatedAt: null,
      });
      expect(enabled.statusCode, enabled.body).toBe(200);
      const original = (await readMarketMakerRuntime(t.db, busy))!.generation;
      enqueue.mockClear();
      await t.db.transaction(async (tx) => {
        await lockMarket(tx, busy);
        const changed = await changeThrough(MARKET_MAKER_USE_PLANNED_RISK_SETTING.key, {
          status: 'test',
          value: true,
          reason: '위험 단계 설정 변경',
        });
        expect(changed.statusCode, changed.body).toBe(200);
        expect(enqueue).toHaveBeenCalledExactlyOnceWith([
          { marketId: available, generation: original + 1n },
        ]);
      });
      expect((await readMarketMakerRuntime(t.db, busy))!.generation).toBe(original);
    } finally {
      enqueue.mockRestore();
    }
  });

  it('invalidates the live generation on a risk change when only renewal is approved (#425)', async () => {
    const { market } = await createOpenedMarket(t.db, { m15Rules: true });
    const enqueue = vi.spyOn(t.app.get(MarketJobs), 'refreshMarketMaker').mockResolvedValue();
    try {
      for (const [key, value] of [
        [BOT_ORDER_TTL_SECONDS_SETTING.key, 10],
        [BOT_ORDER_RENEW_SECONDS_SETTING.key, 5],
      ] as const) {
        const res = await changeThrough(key, {
          status: 'approved',
          value,
          reason: '갱신만 사용',
          expectedUpdatedAt: null,
        });
        expect(res.statusCode, res.body).toBe(200);
      }
      const previous = (await readMarketMakerRuntime(t.db, market.id))!.generation;
      enqueue.mockClear();
      const res = await changeThrough(MARKET_MAKER_USE_PLANNED_RISK_SETTING.key, {
        status: 'test',
        value: true,
        reason: '주문 이후 위험 단계 변경',
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(enqueue).toHaveBeenCalledWith(market.id, previous + 1n);
      expect(await readMarketMakerRuntime(t.db, market.id)).toMatchObject({
        generation: previous + 1n,
        normalDueAt: null,
      });
    } finally {
      enqueue.mockRestore();
    }
  });

  describe('cumulative loss budget decisions (#415)', () => {
    const { key } = MARKET_MAKER_LOSS_BUDGET_COIN_SETTING;
    const events = () =>
      t.db
        .select()
        .from(schema.marketMakerLossBudgetEvents)
        .orderBy(asc(schema.marketMakerLossBudgetEvents.id));
    const change = async (value: number | null, reason: string) => {
      const payload =
        value === null ? { status: 'undecided', reason } : { status: 'test', value, reason };
      const res = await patchShipped(key, payload);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json<{ data: ReleaseSettingChangeResult }>().data).toMatchObject({
        outcome: 'applied',
        request: null,
        setting: { key, status: payload.status, value },
      });
    };
    async function reserve() {
      await openOrderIntake(t.db, { adminId: admin.id });
      // Each side bids 20 at 48, so the worst-case reservation is 960 Coin.
      const { market } = await createOpenedMarket(t.db, {
        m15Rules: true,
        liquiditySettings: {
          budgetCoin: 10_000n,
          maxLossCoin: 5_000n,
          b: 10_000,
          levels: 3,
          quantity: 20,
          safetyTicks: 1,
        },
      });
      const run = await t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId: market.id }));
      expect(run).toMatchObject({ outcome: 'ready', bookChanged: true });
      return market.id;
    }
    async function resumeRecord() {
      const all = await events();
      expect(all).toHaveLength(2);
      const release = all[1]!;
      expect(release).toMatchObject({ stopped: false, alertId: null });
      const [action] = await t.db
        .select()
        .from(schema.adminActions)
        .where(eq(schema.adminActions.id, release.changeId!));
      expect(action).toMatchObject({
        type: 'release_setting_change',
        targetType: 'release_setting',
        targetId: key,
      });
      return { release, action };
    }

    it('keeps a stop across risk reduction, approval, clearing, and restoring the stopped value until an explicit increase', async () => {
      const marketId = await reserve();
      await change(960, '현재 예약 위험과 같은 예산');
      const stopped = await events();
      expect(stopped).toMatchObject([
        {
          stopped: true,
          budgetCoin: 960n,
          realizedCoin: 0n,
          reservedCoin: 960n,
          changeId: null,
        },
      ]);
      expect(stopped[0]!.alertId).not.toBeNull();

      await createMarketPause(t.db, { marketId, by: admin.id });
      const approved = await changeThrough(key, {
        status: 'approved',
        value: 960,
        reason: '상태만 승인',
      });
      expect(approved.statusCode, approved.body).toBe(200);
      await change(null, '예산 미정');
      await change(960, '기존 예산 복원');
      await change(null, '다시 미정');
      // An initial decision after clearing has no previous amount to increase.
      await change(30_001, '미정에서 새 예산 결정');
      await change(959, '예산 축소');
      await change(960, '중단 당시 예산으로만 복원');
      const missingReason = await patchShipped(key, {
        status: 'test',
        value: 30_001,
        reason: '   ',
      });
      expect(missingReason.statusCode).toBe(400);
      expect(await events()).toEqual(stopped);
      const alerts = await t.db
        .select()
        .from(schema.adminAlerts)
        .where(eq(schema.adminAlerts.type, 'market_maker_loss_budget'));
      expect(alerts).toMatchObject([
        {
          id: stopped[0]!.alertId,
          urgency: 'urgent',
          params: { budgetCoin: '960', realizedCoin: '0', reservedCoin: '960' },
        },
      ]);

      const reason = '중단 원인과 잔여 위험 검토 후 예산 증액';
      await change(30_001, reason);
      const { release, action } = await resumeRecord();
      expect(release).toMatchObject({ budgetCoin: 30_001n, realizedCoin: 0n, reservedCoin: 0n });
      expect(action).toMatchObject({
        adminId: admin.id,
        payload: {
          path: 'one_admin',
          basis: 'bot_operation',
          reason,
          before: { status: 'test', value: 960 },
          after: { status: 'test', value: 30_001 },
        },
      });
    });

    it('rolls back a direct increase or approval when another market cannot be valued, then allows the same request after repair', async () => {
      await reserve();
      const { market } = await createOpenedMarket(t.db, { m15Rules: false });
      const funds = await findLedgerAccount(t.db, {
        kind: 'market_maker_funds',
        marketId: market.id,
      });
      await change(960, '기존 시장의 예약 위험과 같은 예산');
      const read = async () => ({
        setting: await t.db
          .select()
          .from(schema.releaseSettings)
          .where(eq(schema.releaseSettings.key, key)),
        audit: await t.db
          .select()
          .from(schema.adminActions)
          .where(eq(schema.adminActions.targetId, key))
          .orderBy(schema.adminActions.id),
        requests: await t.db
          .select()
          .from(schema.approvalRequests)
          .where(eq(schema.approvalRequests.targetId, key)),
        events: await events(),
        alerts: await t.db
          .select()
          .from(schema.adminAlerts)
          .where(eq(schema.adminAlerts.type, 'market_maker_loss_budget')),
      });
      const before = await read();
      expect(before.events).toMatchObject([
        { stopped: true, budgetCoin: 960n, reservedCoin: 960n },
      ]);
      const increase = { value: 961, reason: '중단 사유 검토 후 증액' };
      const unavailable = {
        error: {
          code: 'RELEASE_SETTING_NOT_ALLOWED',
          details: { reason: 'loss_budget_unavailable' },
        },
      };
      // The second market would contribute zero on intact books. Its inconsistent
      // balance must not allow a release based on the first market's known risk.
      await damageActualCoinForTest(funds!.id, 1n);
      let requestId: string;
      try {
        const direct = await patchShipped(key, { ...increase, status: 'test' });
        expect(direct.statusCode, direct.body).toBe(409);
        expect(direct.json()).toMatchObject(unavailable);
        expect(await read()).toEqual(before);

        const requested = await patchShipped(key, { ...increase, status: 'approved' });
        expect(requested.statusCode, requested.body).toBe(200);
        requestId = requested.json<{ data: ReleaseSettingChangeResult }>().data.request!.id;
        const pending = await read();
        expect(pending.requests).toMatchObject([{ id: requestId, status: 'pending' }]);
        const refused = await approveShipped(requestId);
        expect(refused.statusCode, refused.body).toBe(409);
        expect(refused.json()).toMatchObject(unavailable);
        expect(await read()).toEqual(pending);
      } finally {
        await damageActualCoinForTest(funds!.id, -1n);
      }
      const retried = await approveShipped(requestId);
      expect(retried.statusCode, retried.body).toBe(200);
      const { release, action } = await resumeRecord();
      expect(release).toMatchObject({ budgetCoin: 961n, reservedCoin: 960n });
      expect(action).toMatchObject({
        adminId: approver.id,
        payload: { approval: { id: requestId } },
      });
    });

    it('checks both current exposure and current budget before releasing and links approval to the deciding admin', async () => {
      const marketId = await reserve();
      await change(30_000, '출시 예산');
      expect(await events()).toEqual([]);
      await change(900, '기존 위험보다 낮은 예산');
      const stopped = await events();
      expect(stopped).toMatchObject([{ stopped: true, budgetCoin: 900n, reservedCoin: 960n }]);
      await change(960, '증액해도 예산에 여유가 없음');
      expect(await events()).toEqual(stopped);
      await createMarketPause(t.db, { marketId, by: admin.id });
      await change(950, '중단 예산보다 크지만 지금 예산보다 낮음');

      const reason = '예산 재검토와 증액 요청';
      const res = await patchShipped(key, { status: 'approved', value: 961, reason });
      expect(res.statusCode, res.body).toBe(200);
      const result = res.json<{ data: ReleaseSettingChangeResult }>().data;
      expect(result).toMatchObject({ outcome: 'requested', request: { basis: 'approved_target' } });
      expect(await events()).toEqual(stopped);
      const requestId = result.request!.id;
      const decided = await approveShipped(requestId);
      expect(decided.statusCode, decided.body).toBe(200);
      const { release, action } = await resumeRecord();
      expect(release).toMatchObject({ budgetCoin: 961n, realizedCoin: 0n, reservedCoin: 0n });
      expect(action).toMatchObject({
        adminId: approver.id,
        payload: {
          path: 'two_admin',
          basis: 'approved_target',
          reason,
          approval: { id: requestId, requestedBy: admin.id, decisionReason: '승인 확인' },
          before: { status: 'test', value: 950 },
          after: { status: 'approved', value: 961 },
        },
      });
    });
  });

  it('lists the start grant amount (#70), the re-grant numbers (#74), the lead-close gap (#22), the dispute window (#152), the order intake, rate limit and width (#119), the price-alert pair (#146) and the retention periods (#184), undecided until an admin enters a value', async () => {
    const retention = Object.values(RETENTION_PERIOD_SETTINGS);
    expect([...RELEASE_SETTINGS.keys()]).toEqual([
      START_COIN_SETTING.key,
      ...Object.values(REGRANT_SETTINGS).map(({ key }) => key),
      LEAD_CLOSE_GAP_SETTING.key,
      DISPUTE_WINDOW_SETTING.key,
      ORDER_ACCEPTING_SETTING.key,
      RECONCILIATION_AUTO_PAUSE_SETTING.key,
      ORDER_RATE_LIMIT_SETTING.key,
      PRICE_PROTECTION_TICKS_SETTING.key,
      ...Object.values(MARKET_LIQUIDITY_DEFAULT_SETTINGS).map(({ key }) => key),
      ...Object.values(MARKET_MAKER_SUPPLY_CAP_SETTINGS).map(({ key }) => key),
      MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING.key,
      MARKET_MAKER_USE_PLANNED_RISK_SETTING.key,
      MARKET_MAKER_MAX_FUNDED_MARKETS_SETTING.key,
      MARKET_MAKER_MAX_ALLOCATED_COIN_SETTING.key,
      MARKET_MAKER_MAX_RESERVED_LOSS_COIN_SETTING.key,
      MARKET_MAKER_LOSS_BUDGET_COIN_SETTING.key,
      ...Object.values(MARKET_MAKER_PROTECTION_SETTINGS).map((d) => d.key),
      ...Object.values(MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS).map((d) => d.key),
      MARKET_MAKER_REDUCE_AT_BP_SETTING.key,
      MARKET_MAKER_HALT_AT_BP_SETTING.key,
      MARKET_MAKER_REDUCE_RATIO_BP_SETTING.key,
      MARKET_MAKER_CONCENTRATION_TOP_N_SETTING.key,
      BOT_ORDER_TTL_SECONDS_SETTING.key,
      BOT_ORDER_RENEW_SECONDS_SETTING.key,
      RECALC_BATCH_MS_SETTING.key,
      ...Object.values(TRADING_ANOMALY_SETTINGS).map(({ key }) => key),
      PRICE_ALERT_SETTINGS.thresholdPp.key,
      PRICE_ALERT_SETTINGS.intervalHours.key,
      'claude.enabled',
      'claude.model',
      'claude.daily_usd',
      'claude.monthly_usd',
      'claude.daily_draft_limit',
      ...retention.map((definition) => definition.key),
    ]);
    // 37 at launch + two price alerts, three supply caps, stage basis, four global limits,
    // five protection thresholds, three trial observations, three clocks, automatic pauses and five Claude settings.
    expect(RELEASE_SETTINGS.size).toBe(64);
    const res = await t.app.inject({
      method: 'GET',
      url: BASE,
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(200);
    const listed = res.json<{ data: ReleaseSetting[] }>().data;
    // Each item carries its approval rule (#331, pinned in @buddha/shared) and no waiting request.
    expect(listed.map((item) => [item.key, item.approval, item.pendingRequest])).toEqual(
      [...RELEASE_SETTINGS.values()].map((definition) => [
        definition.key,
        definition.approval,
        null,
      ]),
    );
    expect(listed.map(({ approval: _rule, pendingRequest: _none, ...item }) => item)).toEqual([
      {
        key: 'grant.start_coin',
        label: '시작 지급액',
        unit: 'Coin',
        description: START_COIN_SETTING.description,
        valueSchema: expect.objectContaining({
          type: 'integer',
          minimum: 1,
          maximum: 1_000_000,
        }) as unknown,
        status: 'undecided',
        value: null,
        updatedAt: null,
        updatedBy: null,
      },
      // 제한적 재지급 (#74, ADR-0155): six whole numbers within their bounds, right after the
      // start grant's amount.
      ...(
        [
          ['grant.regrant_threshold_coin', REGRANT_SETTINGS.thresholdCoin, 'Coin', 0, 1_000_000],
          ['grant.regrant_amount_coin', REGRANT_SETTINGS.amountCoin, 'Coin', 1, 1_000_000],
          [
            'grant.regrant_wait_hours',
            REGRANT_SETTINGS.waitHours,
            '시간',
            0,
            REGRANT_WAIT_MAX_HOURS,
          ],
          [
            'grant.regrant_period_days',
            REGRANT_SETTINGS.periodDays,
            '일',
            1,
            REGRANT_PERIOD_MAX_DAYS,
          ],
          [
            'grant.regrant_period_limit',
            REGRANT_SETTINGS.periodLimit,
            '회',
            1,
            REGRANT_PERIOD_LIMIT_MAX,
          ],
          [
            'grant.regrant_total_cap_coin',
            REGRANT_SETTINGS.totalCapCoin,
            'Coin',
            1,
            REGRANT_TOTAL_CAP_MAX_COIN,
          ],
        ] as const
      ).map(([key, definition, unit, minimum, maximum]) => ({
        key,
        label: definition.label,
        unit,
        description: definition.description,
        valueSchema: expect.objectContaining({ type: 'integer', minimum, maximum }) as unknown,
        status: 'undecided',
        value: null,
        updatedAt: null,
        updatedBy: null,
      })),
      {
        key: 'market.lead_close_gap',
        label: '선행 마감 최소 간격',
        unit: '분',
        description: LEAD_CLOSE_GAP_SETTING.description,
        // Whole minutes, 0 (the close at or before the announcement) to a week (ADR-0098).
        valueSchema: expect.objectContaining({
          type: 'integer',
          minimum: 0,
          maximum: 10_080,
        }) as unknown,
        status: 'undecided',
        value: null,
        updatedAt: null,
        updatedBy: null,
      },
      {
        key: 'market.dispute_window',
        label: '이의 기간',
        unit: '분',
        description: DISPUTE_WINDOW_SETTING.description,
        // Whole minutes, one (never confirmed at its publication) to a week (ADR-0103).
        valueSchema: expect.objectContaining({
          type: 'integer',
          minimum: 1,
          maximum: 10_080,
        }) as unknown,
        status: 'undecided',
        value: null,
        updatedAt: null,
        updatedBy: null,
      },
      {
        // The first boolean item (#119): intake opens only on true.
        key: 'order.accepting',
        label: '주문 접수',
        unit: null,
        description: ORDER_ACCEPTING_SETTING.description,
        valueSchema: expect.objectContaining({ type: 'boolean' }) as unknown,
        status: 'undecided',
        value: null,
        updatedAt: null,
        updatedBy: null,
      },
      {
        key: 'reconciliation.auto_pause',
        label: '즉시 중단 자동화',
        unit: null,
        description: RECONCILIATION_AUTO_PAUSE_SETTING.description,
        valueSchema: expect.objectContaining({ type: 'boolean' }) as unknown,
        status: 'undecided',
        value: null,
        updatedAt: null,
        updatedBy: null,
      },
      {
        key: 'order.rate_limit',
        label: '주문 속도 제한',
        unit: '회/분',
        description: ORDER_RATE_LIMIT_SETTING.description,
        valueSchema: expect.objectContaining({
          type: 'integer',
          minimum: 1,
          maximum: 1_000,
        }) as unknown,
        status: 'undecided',
        value: null,
        updatedAt: null,
        updatedBy: null,
      },
      {
        key: 'order.price_protection_ticks',
        label: '가격 보호 폭 표준값',
        unit: '틱',
        description: PRICE_PROTECTION_TICKS_SETTING.description,
        valueSchema: expect.objectContaining({
          type: 'integer',
          minimum: 1,
          maximum: 98,
        }) as unknown,
        status: 'undecided',
        value: null,
        updatedAt: null,
        updatedBy: null,
      },
      ...Object.entries(MARKET_LIQUIDITY_DEFAULT_SETTINGS).map(([field, definition]) => ({
        key: definition.key,
        label: definition.label,
        unit: definition.unit,
        description: definition.description,
        valueSchema: expect.objectContaining({
          type:
            field === 'budgetCoin' || field === 'maxLossCoin'
              ? 'string'
              : field === 'b'
                ? 'number'
                : 'integer',
        }) as unknown,
        status: 'undecided',
        value: null,
        updatedAt: null,
        updatedBy: null,
      })),
      // #411 and #420: whole contracts within one order's size, undecided (M15-D6).
      ...[
        ...Object.values(MARKET_MAKER_SUPPLY_CAP_SETTINGS),
        MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING,
      ].map((definition) => ({
        key: definition.key,
        label: definition.label,
        unit: '계약',
        description: definition.description,
        valueSchema: expect.objectContaining({
          type: 'integer',
          minimum: 1,
          maximum: 1_000_000,
        }) as unknown,
        status: 'undecided',
        value: null,
        updatedAt: null,
        updatedBy: null,
      })),
      {
        key: 'market_maker.use_planned_risk',
        label: '예약 위험 단계의 기준',
        unit: null,
        description: MARKET_MAKER_USE_PLANNED_RISK_SETTING.description,
        valueSchema: expect.objectContaining({ type: 'boolean' }) as unknown,
        status: 'undecided',
        value: null,
        updatedAt: null,
        updatedBy: null,
      },
      ...(
        [
          [MARKET_MAKER_MAX_FUNDED_MARKETS_SETTING, 3],
          [MARKET_MAKER_MAX_ALLOCATED_COIN_SETTING, 120_000],
          [MARKET_MAKER_MAX_RESERVED_LOSS_COIN_SETTING, 30_000],
          [MARKET_MAKER_LOSS_BUDGET_COIN_SETTING, Number.MAX_SAFE_INTEGER],
          [MARKET_MAKER_PROTECTION_SETTINGS.windowSeconds, 2_147_483_647],
          [MARKET_MAKER_PROTECTION_SETTINGS.minQty, 2_147_483_647],
          [MARKET_MAKER_PROTECTION_SETTINGS.biasBp, 10_000],
          [MARKET_MAKER_PROTECTION_SETTINGS.lossCoin, Number.MAX_SAFE_INTEGER],
          [MARKET_MAKER_PROTECTION_SETTINGS.holdSeconds, 2_147_483_647],
          [MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS.windowSeconds, 2_147_483_647],
          [MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS.minQty, 2_147_483_647],
          [MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS.biasBp, 10_000, 0],
        ] as const
      ).map(([definition, maximum, minimum = 1]) => ({
        key: definition.key,
        label: definition.label,
        unit: definition.unit,
        description: definition.description,
        valueSchema: expect.objectContaining({ type: 'integer', minimum, maximum }) as unknown,
        status: 'undecided',
        value: null,
        updatedAt: null,
        updatedBy: null,
      })),
      ...[
        MARKET_MAKER_REDUCE_AT_BP_SETTING,
        MARKET_MAKER_HALT_AT_BP_SETTING,
        MARKET_MAKER_REDUCE_RATIO_BP_SETTING,
      ].map((definition) => ({
        key: definition.key,
        label: definition.label,
        unit: 'bp',
        description: definition.description,
        valueSchema: expect.objectContaining({
          type: 'integer',
          minimum: 0,
          maximum: definition === MARKET_MAKER_REDUCE_RATIO_BP_SETTING ? 5_000 : 10_000,
        }) as unknown,
        status: 'undecided',
        value: null,
        updatedAt: null,
        updatedBy: null,
      })),
      {
        key: MARKET_MAKER_CONCENTRATION_TOP_N_SETTING.key,
        label: MARKET_MAKER_CONCENTRATION_TOP_N_SETTING.label,
        unit: '명',
        description: MARKET_MAKER_CONCENTRATION_TOP_N_SETTING.description,
        valueSchema: expect.objectContaining({
          type: 'integer',
          minimum: 1,
          maximum: Number.MAX_SAFE_INTEGER,
        }) as unknown,
        status: 'undecided',
        value: null,
        updatedAt: null,
        updatedBy: null,
      },
      {
        key: 'realtime.bot_order_ttl_seconds',
        label: '봇 주문 유효기간',
        unit: '초',
        description: BOT_ORDER_TTL_SECONDS_SETTING.description,
        valueSchema: expect.objectContaining({
          type: 'integer',
          minimum: 1,
          maximum: 2_147_483_647,
        }) as unknown,
        status: 'undecided',
        value: null,
        updatedAt: null,
        updatedBy: null,
      },
      {
        key: 'realtime.bot_order_renew_seconds',
        label: '봇 주문 유효기간 갱신 시점',
        unit: '초',
        description: BOT_ORDER_RENEW_SECONDS_SETTING.description,
        valueSchema: expect.objectContaining({
          type: 'integer',
          minimum: 1,
          maximum: 2_147_483_647,
        }) as unknown,
        status: 'undecided',
        value: null,
        updatedAt: null,
        updatedBy: null,
      },
      {
        key: 'realtime.recalc_batch_ms',
        label: '봇 일반 재계산 묶음',
        unit: '밀리초',
        description: RECALC_BATCH_MS_SETTING.description,
        valueSchema: expect.objectContaining({
          type: 'integer',
          minimum: 1,
          maximum: 2_147_483_647,
        }) as unknown,
        status: 'undecided',
        value: null,
        updatedAt: null,
        updatedBy: null,
      },
      ...Object.values(TRADING_ANOMALY_SETTINGS).map((definition) => ({
        key: definition.key,
        label: definition.label,
        unit: definition.unit,
        description: definition.description,
        valueSchema: expect.objectContaining({ type: 'integer', minimum: 1 }) as unknown,
        status: 'undecided',
        value: null,
        updatedAt: null,
        updatedBy: null,
      })),
      // 가격 변동 알림 (#146, ADR-0183; 146-4·146-13): whole %p 1–98 and whole hours 1–24,
      // registered with no value — no alert until two admins approve both.
      ...(
        [
          [
            'price_alert.threshold_pp',
            '가격 변동 알림 임계값',
            PRICE_ALERT_SETTINGS.thresholdPp,
            '%p',
            PRICE_ALERT_THRESHOLD_MAX_PP,
          ],
          [
            'price_alert.interval_hours',
            '가격 변동 알림 재알림 간격',
            PRICE_ALERT_SETTINGS.intervalHours,
            '시간',
            PRICE_ALERT_INTERVAL_MAX_HOURS,
          ],
        ] as const
      ).map(([key, label, definition, unit, maximum]) => ({
        key,
        label,
        unit,
        description: definition.description,
        valueSchema: expect.objectContaining({ type: 'integer', minimum: 1, maximum }) as unknown,
        status: 'undecided',
        value: null,
        updatedAt: null,
        updatedBy: null,
      })),
      ...(
        [
          [CLAUDE_GENERATION_SETTINGS.enabled, { type: 'boolean' }],
          [
            CLAUDE_GENERATION_SETTINGS.model,
            {
              type: 'string',
              enum: ['claude-haiku-5-5', 'claude-opus-5-5'],
            },
          ],
          [
            CLAUDE_GENERATION_SETTINGS.dailyUsd,
            { type: 'number', minimum: 0.01, multipleOf: 0.01 },
          ],
          [
            CLAUDE_GENERATION_SETTINGS.monthlyUsd,
            { type: 'number', minimum: 0.01, multipleOf: 0.01 },
          ],
          [CLAUDE_DAILY_DRAFT_LIMIT, { type: 'integer', minimum: 1, maximum: 2_147_483_647 }],
        ] as const
      ).map(([definition, valueSchema]) => ({
        key: definition.key,
        label: definition.label,
        unit: definition.unit,
        description: definition.description,
        valueSchema: expect.objectContaining(valueSchema) as unknown,
        status: 'undecided',
        value: null,
        updatedAt: null,
        updatedBy: null,
      })),
      ...retention.map((definition) => ({
        key: definition.key,
        label: definition.label,
        unit: '일',
        description: definition.description,
        valueSchema: expect.objectContaining({
          type: 'integer',
          minimum: 1,
          maximum: RETENTION_PERIOD_MAX_DAYS,
        }) as unknown,
        status: 'undecided',
        value: null,
        updatedAt: null,
        updatedBy: null,
      })),
    ]);
    const settings = t.app.get(ReleaseSettingsService);
    expect(await settings.get(START_COIN_SETTING)).toEqual({
      key: 'grant.start_coin',
      status: 'undecided',
      value: null,
    });

    const change = await changeThrough('grant.start_coin', {
      status: 'test',
      value: 10_000,
      reason: '내부 시험값',
    });
    expect(change.statusCode).toBe(200);
    expect(await settings.get(START_COIN_SETTING)).toEqual({
      key: 'grant.start_coin',
      status: 'test',
      value: 10_000,
    });
    // Not a whole positive amount within the bound: refused, nothing written.
    for (const value of [0, 10.5, '10000', 1_000_001]) {
      const refused = await t.app.inject({
        method: 'PATCH',
        url: `${BASE}/grant.start_coin`,
        headers: { ...jsonHeaders, cookie: admin.cookie },
        payload: { status: 'approved', value, reason: '잘못된 값', expectedAccountId: admin.id },
      });
      expect(refused.statusCode, String(value)).toBe(400);
    }
    expect((await settings.get(START_COIN_SETTING)).value).toBe(10_000);
  });

  it('reads liquidity defaults without persisting anything and records explicit string Coin suggestions only', async () => {
    const market = await createMarket(t.db, { status: 'draft', createdBy: admin.id });
    await createMarket(t.db, { status: 'draft', createdBy: admin.id });
    const saved = await t.app.inject({
      method: 'POST',
      url: `/api/v1/admin/markets/${market.id}/liquidity-settings`,
      headers: { ...jsonHeaders, cookie: admin.cookie },
      payload: {
        settings: {
          budgetCoin: '700',
          maxLossCoin: '100',
          b: 10,
          levels: 2,
          quantity: 1,
          safetyTicks: 0,
        },
        baseVersion: null,
        reason: '기존 시장의 시험 설정',
        expectedAccountId: admin.id,
      },
    });
    expect(saved.statusCode).toBe(200);
    const marketsBefore = await t.db.select().from(schema.markets).orderBy(schema.markets.id);
    const before = await t.db.select().from(schema.releaseSettings);
    const versionsBefore = await t.db.select().from(schema.marketLiquidityVersions);
    const actionsBefore = await t.db.select().from(schema.adminActions);
    for (let n = 0; n < 2; n++) {
      const response = await t.app.inject({
        method: 'GET',
        url: BASE,
        headers: { cookie: admin.cookie },
      });
      expect(response.statusCode).toBe(200);
    }
    expect(await t.db.select().from(schema.releaseSettings)).toEqual(before);
    expect(await t.db.select().from(schema.marketLiquidityVersions)).toEqual(versionsBefore);
    expect(await t.db.select().from(schema.markets).orderBy(schema.markets.id)).toEqual(
      marketsBefore,
    );
    expect(await t.db.select().from(schema.adminActions)).toEqual(actionsBefore);
    const key = MARKET_LIQUIDITY_DEFAULT_SETTINGS.budgetCoin.key;
    const patch = (value: unknown) =>
      changeThrough(key, { status: 'test', value, reason: '표준값 시험' });
    expect((await patch('999999999999999')).statusCode).toBe(200);
    for (const value of [100, '0', '-1', '1.5', '9223372036854775808'])
      expect((await patch(value)).statusCode).toBe(400);
    const read = await t.app.inject({
      method: 'GET',
      url: BASE,
      headers: { cookie: admin.cookie },
    });
    expect(
      read.json<{ data: ReleaseSetting[] }>().data.find((row) => row.key === key),
    ).toMatchObject({ status: 'test', value: '999999999999999' });
    expect(await t.db.select().from(schema.marketLiquidityVersions)).toEqual(versionsBefore);
    expect(await t.db.select().from(schema.markets).orderBy(schema.markets.id)).toEqual(
      marketsBefore,
    );
  });

  it('takes the order intake as true or false, refusing anything else (#119, the first boolean)', async () => {
    const settings = t.app.get(ReleaseSettingsService);
    const key = ORDER_ACCEPTING_SETTING.key;
    const patchAccepting = (value: unknown, status = 'test') =>
      changeThrough(key, { status, value, reason: '시험 환경' });
    // false is a value (closed, as undecided is), then true opens it.
    expect((await patchAccepting(false)).statusCode).toBe(200);
    expect(await settings.get(ORDER_ACCEPTING_SETTING)).toEqual({
      key,
      status: 'test',
      value: false,
    });
    expect((await patchAccepting(true)).statusCode).toBe(200);
    expect((await settings.get(ORDER_ACCEPTING_SETTING)).value).toBe(true);
    for (const value of ['true', 1, 0, {}]) {
      expect((await patchAccepting(value, 'approved')).statusCode, JSON.stringify(value)).toBe(400);
    }
    expect((await settings.get(ORDER_ACCEPTING_SETTING)).value).toBe(true);
  });

  it('takes a retention period in whole days and keeps its status as given (#184)', async () => {
    const settings = t.app.get(ReleaseSettingsService);
    const key = CONSENT_RECORDS_RETENTION_SETTING.key;
    const change = await changeThrough(key, {
      status: 'proposal',
      value: 1_095,
      reason: '설계 제안',
    });
    expect(change.statusCode).toBe(200);
    // Read with its status: the worker applies only an approved one (ADR-0069 decision 7).
    expect(await settings.get(CONSENT_RECORDS_RETENTION_SETTING)).toEqual({
      key,
      status: 'proposal',
      value: 1_095,
    });
    for (const value of [0, 1.5, '30', RETENTION_PERIOD_MAX_DAYS + 1]) {
      const refused = await t.app.inject({
        method: 'PATCH',
        url: `${BASE}/${key}`,
        headers: { ...jsonHeaders, cookie: admin.cookie },
        payload: { status: 'approved', value, reason: '잘못된 값', expectedAccountId: admin.id },
      });
      expect(refused.statusCode, String(value)).toBe(400);
    }
    expect((await settings.get(CONSENT_RECORDS_RETENTION_SETTING)).value).toBe(1_095);
  });
});
