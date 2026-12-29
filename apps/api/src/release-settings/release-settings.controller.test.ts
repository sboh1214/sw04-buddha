/**
 * Release settings (#170) against the docker `test` profile, with a registry of test items
 * injected through `createTestApp({ releaseSettings })` — the shipped one holds the items the
 * issues that use them registered (the start grant, #70; the lead-close gap, #22; the retention
 * periods, #184), checked at the end. Covers
 * register → list → get → change → change log, the reason and value rules (text jsonb cannot hold
 * included), the refusal of a change to the current state and of a stale one, the launch values in
 * one action, the undecided filter, the admin-only surface and that a change and its record commit
 * together. Skips when TEST_* are unset.
 */
import {
  findLedgerAccount,
  lockMarket,
  lockReleaseSettings,
  readLiveBook,
  readMarketMakerRuntime,
  requestMarketMakerRefresh,
  runMarketMakerCycle,
  schema,
} from '@buddha/db';
import {
  applyTestControl,
  checkOrderInvariants,
  completeOnboarding,
  createMarket,
  createMarketPause,
  createOpenedMarket,
  createUser,
  damageActualCoinForTest,
  openOrderIntake,
  placeTestOrder,
  setBotQuoteTiming,
  setReleaseSetting,
  setSupplyCapStandards,
} from '@buddha/db/test';
import {
  ADMIN_ALERT_OUTBOUND_SETTING,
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
  awaitsLaunchValue,
  defineReleaseSetting,
  defineReleaseSettings,
  type ReleaseSetting,
  type ReleaseSettingChange,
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

const hours = defineReleaseSetting({
  key: 'test.period_hours',
  label: '시험 기간',
  unit: '시간',
  description: '시험용 항목: 정수 시간',
  schema: z.number().int().min(1).max(720),
  launch: 48,
});
const window = defineReleaseSetting({
  key: 'test.window',
  label: '시험 구간',
  unit: null,
  description: '시험용 항목: 객체 값',
  schema: z.object({ from: z.number().int(), to: z.number().int() }).strict(),
});
/** A string value: one that reads as JSON text (`"24"`) must come back as that string. */
const code = defineReleaseSetting({
  key: 'test.code',
  label: '시험 코드',
  unit: null,
  description: '시험용 항목: 문자열 값',
  schema: z.string().min(1).max(20),
});
/** A value with keys of the admin's choosing: names to whole numbers. */
const limits = defineReleaseSetting({
  key: 'test.limits',
  label: '시험 한도',
  unit: null,
  description: '시험용 항목: 이름별 정수',
  schema: z.record(z.string(), z.number().int()),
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
  let member: TestUser;
  let adminNickname: string;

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
  });

  const get = (url: string, cookie = admin.cookie) =>
    t.app.inject({ method: 'GET', url, headers: { cookie } });
  /** The item's revision, as the screen shows it. */
  const revision = async (key: string) =>
    (await service().list()).find((item) => item.key === key)?.revision ?? 'unset';
  // A change names the admin on screen (ADR-0092) and the revision there: `who`'s own account and
  // the current one unless the payload names others.
  const patch = async (key: string, payload: Record<string, unknown>, who: TestUser = admin) =>
    t.app.inject({
      method: 'PATCH',
      url: `${BASE}/${key}`,
      headers: { ...jsonHeaders, cookie: who.cookie },
      payload: {
        expectedAccountId: who.id,
        expectedRevision: await revision(key),
        ...payload,
      },
    });
  /** `출시 값 한 번에 적용` by `who`, over the items an admin sees waiting unless named. */
  const applyLaunch = async (payload: Record<string, unknown> = {}, who: TestUser = admin) =>
    t.app.inject({
      method: 'POST',
      url: `${BASE}/launch-values`,
      headers: { ...jsonHeaders, cookie: who.cookie },
      payload: { expectedAccountId: who.id, reason: '출시 값 적용', ...payload },
    });

  const data = <T>(res: { json: <U>() => U }) => res.json<{ data: T }>().data;
  const errorOf = (res: { json: <U>() => U }) => res.json<ErrorBody>().error;
  const service = () => t.app.get(ReleaseSettingsService);
  async function settingRows() {
    return t.db.select().from(schema.releaseSettings).orderBy(asc(schema.releaseSettings.key));
  }
  /** The change records. */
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
      revision: 'unset',
      holdsMakerStop: false,
      launchValue: 48,
    });
    expect(items.slice(1).map((item) => item.launchValue)).toEqual([null, null, null, null]);
    // What the admin screen can tell the value's shape from.
    expect(valueSchema).toMatchObject({ type: 'integer', minimum: 1, maximum: 720 });
    expect(items[1]).toMatchObject({ unit: null, valueSchema: { type: 'object' } });
  });

  it('changes an item with a reason: the row, its record and the answer agree', async () => {
    const res = await patch(hours.key, { status: 'test', value: 48, reason: '  내부 시험  ' });
    expect(res.statusCode).toBe(200);
    const item = data<ReleaseSetting>(res);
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
      },
    });
    // One instant for both: the record says when the value it describes took effect.
    expect(record!.createdAt.getTime()).toBe(row!.updatedAt.getTime());

    // The next change records the previous state as its `before`, and back to undecided too.
    await patch(hours.key, { status: 'approved', value: 72, reason: '승인' });
    const back = await patch(hours.key, { status: 'undecided', reason: '재검토' });
    expect(data<ReleaseSetting>(back)).toMatchObject({ status: 'undecided', value: null });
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
      expect(data<ReleaseSetting>(res).value).toBe(value);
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
    expect(data<ReleaseSetting>(res).value).toEqual(value);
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
    expect(
      (await patch(hours.key, { status: 'approved', value: 24, reason: '승인' })).statusCode,
    ).toBe(200);
    expect(
      (await patch(code.key, { status: 'test', value: '25', reason: '바꿈' })).statusCode,
    ).toBe(200);
    expect(await records()).toHaveLength(before.records.length + 2);
  });

  it('commits one of two concurrent changes of one revision, refusing the other as stale', async () => {
    for (const [key, value] of [
      [hours.key, 10],
      [hours.key, 20],
    ] as const) {
      const expectedRevision = await revision(key);
      const before = (await records()).length;
      const body = { status: 'test', value, reason: '동시', expectedRevision };
      const answers = await Promise.all([patch(key, body), patch(key, body)]);
      expect(answers.map((res) => res.statusCode).sort()).toEqual([200, 409]);
      expect(errorOf(answers.find((res) => res.statusCode === 409)!)).toMatchObject({
        code: 'RELEASE_SETTING_NOT_ALLOWED',
        details: { reason: 'stale' },
      });
      expect(await records()).toHaveLength(before + 1);
      expect(await settingRows()).toMatchObject([{ status: 'test', value }]);
    }
  });

  it('refuses a change from an older revision, and one that names none', async () => {
    const first = data<ReleaseSetting>(
      await patch(hours.key, { status: 'test', value: 24, reason: '시험' }),
    );
    await patch(hours.key, { status: 'test', value: 36, reason: '다른 화면' });
    const before = { rows: await settingRows(), records: await records() };
    for (const expectedRevision of [first.revision, 'unset']) {
      const stale = await patch(hours.key, {
        status: 'approved',
        value: 48,
        reason: '이전 화면',
        expectedRevision,
      });
      expect(stale.statusCode, stale.body).toBe(409);
      expect(errorOf(stale)).toMatchObject({
        code: 'RELEASE_SETTING_NOT_ALLOWED',
        details: { reason: 'stale' },
      });
    }
    const unnamed = await patch(hours.key, {
      status: 'approved',
      value: 48,
      reason: '개정 없음',
      expectedRevision: undefined,
    });
    expect(unnamed.statusCode, unnamed.body).toBe(400);
    expect(errorOf(unnamed).details?.map((detail) => detail.path)).toEqual([['expectedRevision']]);
    expect({ rows: await settingRows(), records: await records() }).toEqual(before);
  });

  describe('출시 값 한 번에 적용', () => {
    it('sets every undecided item that has a launch value, and nothing else', async () => {
      const waiting = [{ key: hours.key, expectedRevision: 'unset', expectedValue: 48 }];
      const res = await applyLaunch({ settings: waiting });
      expect(res.statusCode, res.body).toBe(200);
      const items = data<ReleaseSetting[]>(res);
      expect(items.map((item) => [item.key, item.status, item.value])).toEqual([
        [hours.key, 'approved', 48],
        [window.key, 'undecided', null],
        [code.key, 'undecided', null],
        [limits.key, 'undecided', null],
        [broken.key, 'undecided', null],
      ]);
      expect(await records()).toMatchObject([
        {
          adminId: admin.id,
          targetId: hours.key,
          payload: {
            key: hours.key,
            before: { status: 'undecided', value: null },
            after: { status: 'approved', value: 48 },
            reason: '출시 값 적용',
          },
        },
      ]);
      // The second click finds nothing waiting: the list it names is not the one there is.
      const again = await applyLaunch({ settings: waiting });
      expect(again.statusCode, again.body).toBe(409);
      expect(errorOf(again)).toMatchObject({ details: { reason: 'stale' } });
      expect(await records()).toHaveLength(1);
    });

    it('refuses a list that is not the one waiting, writing nothing', async () => {
      // Decided since, whatever the status: the admin's own value stays.
      await patch(hours.key, { status: 'proposal', value: 5, reason: '제안' });
      const decided = await revision(hours.key);
      const refusals = async (settings: Record<string, unknown>[]) => {
        const res = await applyLaunch({ settings });
        expect(res.statusCode, res.body).toBe(409);
        expect(errorOf(res)).toMatchObject({
          code: 'RELEASE_SETTING_NOT_ALLOWED',
          details: { reason: 'stale' },
        });
      };
      await refusals([{ key: hours.key, expectedRevision: decided, expectedValue: 48 }]);
      await patch(hours.key, { status: 'undecided', reason: '다시 미정' });
      const cleared = await revision(hours.key);
      const before = { rows: await settingRows(), records: await records() };
      // An older revision, an item with no launch value, an unknown one.
      await refusals([{ key: hours.key, expectedRevision: decided, expectedValue: 48 }]);
      await refusals([{ key: hours.key, expectedRevision: 'unset', expectedValue: 48 }]);
      await refusals([{ key: window.key, expectedRevision: 'unset', expectedValue: null }]);
      await refusals([
        { key: hours.key, expectedRevision: cleared, expectedValue: 48 },
        { key: 'test.unknown', expectedRevision: 'unset', expectedValue: 1 },
      ]);
      expect({ rows: await settingRows(), records: await records() }).toEqual(before);
      // Back to 미정 and at the revision on screen, it is one that waits.
      const res = await applyLaunch({
        settings: [{ key: hours.key, expectedRevision: cleared, expectedValue: 48 }],
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(await settingRows()).toMatchObject([{ status: 'approved', value: 48 }]);
    });

    it('sets them once when two admins apply them together', async () => {
      const other = await signUpTestUser(t);
      await t.db
        .update(schema.profiles)
        .set({ role: 'admin' })
        .where(eq(schema.profiles.userId, other.id));
      await completeOnboarding(t.db, { userId: other.id });
      await t.app.get(AdminGuard).invalidate(other.id);
      const settings = [{ key: hours.key, expectedRevision: 'unset', expectedValue: 48 }];
      const answers = await Promise.all([
        applyLaunch({ settings }),
        applyLaunch({ settings }, other),
      ]);
      expect(answers.map((res) => res.statusCode).sort()).toEqual([200, 409]);
      expect(await records()).toHaveLength(1);
    });

    it('takes a reason, a list without a repeat and the account on screen', async () => {
      const settings = [{ key: hours.key, expectedRevision: 'unset', expectedValue: 48 }];
      for (const [payload, path] of [
        [{ settings, reason: ' ' }, ['reason']],
        [{ settings: [] }, ['settings']],
        [{ settings: [...settings, ...settings] }, ['settings']],
        [
          { settings: [{ key: hours.key, expectedValue: 48 }] },
          ['settings', 0, 'expectedRevision'],
        ],
        [
          { settings: [{ key: hours.key, expectedRevision: 'unset' }] },
          ['settings', 0, 'expectedValue'],
        ],
        [{ settings, expectedAccountId: undefined }, ['expectedAccountId']],
      ] as const) {
        const res = await applyLaunch(payload);
        expect(res.statusCode, res.body).toBe(400);
        expect(errorOf(res).details?.[0]?.path).toEqual(path);
      }
      const other = await applyLaunch({ settings, expectedAccountId: member.id });
      expect(other.statusCode, other.body).toBe(403);
      expect(await settingRows()).toEqual([]);
      expect(await records()).toEqual([]);
    });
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
    const approved = data<ReleaseSetting>(
      await patch(hours.key, { status: 'approved', value: 24, reason: '승인' }),
    );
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
      .values({ adminId: admin.id, type: 'market_create', targetType: 'market', targetId: 'x' });

    const first = await get(`${BASE}/changes?limit=2`);
    expect(first.statusCode).toBe(200);
    const page1 = first.json<ChangePage>();
    expect(page1.data.map((c) => [c.key, c.reason])).toEqual([
      ['test.retired', '없어진 항목'],
      [hours.key, '승인'],
    ]);
    expect(page1.data[0]).toMatchObject({ label: null, after: { status: 'test', value: true } });
    const { id, createdAt, ...latest } = page1.data[1]!;
    expect(latest).toEqual({
      key: hours.key,
      label: '시험 기간',
      before: { status: 'proposal', value: 24 },
      after: { status: 'approved', value: 24 },
      reason: '승인',
      actor: { id: admin.id, nickname: adminNickname },
    });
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
    expect(byKey.json<ChangePage>().data.map((c) => c.reason)).toEqual(['승인', '첫 제안']);
    expect((await get(`${BASE}/changes?key=Not-A-Key`)).statusCode).toBe(400);
  });

  it('makes each change of a key later than the last, even when the clock has not passed it', async () => {
    // A change stored a minute ahead of the database clock: the next one is recorded 1 ms after
    // it rather than at the clock's earlier instant (`release_settings_change_recorded` would
    // refuse that UPDATE).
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
    expect(Date.parse(data<ReleaseSetting>(res).updatedAt!)).toBe(next);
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
      ['POST', `${BASE}/launch-values`, { reason: '시험', settings: [] }],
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
  });

  const revision = async (key: string) => (await list()).find((item) => item.key === key)!.revision;
  /** A change by `admin` at the current revision unless the payload names another. */
  const change = async (key: string, payload: Record<string, unknown>) =>
    t.app.inject({
      method: 'PATCH',
      url: `${BASE}/${key}`,
      headers: { ...jsonHeaders, cookie: admin.cookie },
      payload: {
        expectedAccountId: admin.id,
        expectedRevision: await revision(key),
        ...payload,
      },
    });
  const list = async () => {
    const res = await t.app.inject({ method: 'GET', url: BASE, headers: { cookie: admin.cookie } });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<{ data: ReleaseSetting[] }>().data;
  };
  /** What the dialog of `출시 값 한 번에 적용` lists and sends. */
  const waiting = (items: ReleaseSetting[]) =>
    items
      .filter((item) => awaitsLaunchValue(item))
      .map(({ key, revision, launchValue }) => ({
        key,
        expectedRevision: revision,
        expectedValue: launchValue,
      }));
  const applyLaunch = (settings: ReturnType<typeof waiting>) =>
    t.app.inject({
      method: 'POST',
      url: `${BASE}/launch-values`,
      headers: { ...jsonHeaders, cookie: admin.cookie },
      payload: { expectedAccountId: admin.id, reason: '출시 값 적용', settings },
    });
  const changeRecords = () =>
    t.db
      .select()
      .from(schema.adminActions)
      .where(eq(schema.adminActions.type, 'release_setting_change'));

  describe('출시 값 한 번에 적용', () => {
    it('decides every item at its launch value with a record each, leaving the order intake closed', async () => {
      const before = await list();
      const settings = waiting(before);
      // The five Claude settings are in force already and the order intake is opened on its own.
      expect(before.filter((item) => item.launchValue === null).map((item) => item.key)).toEqual([
        ORDER_ACCEPTING_SETTING.key,
      ]);
      expect(before.filter((item) => item.status !== 'undecided').map((item) => item.key)).toEqual(
        [...Object.values(CLAUDE_GENERATION_SETTINGS), CLAUDE_DAILY_DRAFT_LIMIT].map(
          ({ key }) => key,
        ),
      );
      expect(settings).toHaveLength(before.length - 6);
      const res = await applyLaunch(settings);
      expect(res.statusCode, res.body).toBe(200);
      const after = res.json<{ data: ReleaseSetting[] }>().data;
      expect(after).toEqual(await list());
      expect(after.filter((item) => item.status !== 'approved').map((item) => item.key)).toEqual([
        ORDER_ACCEPTING_SETTING.key,
      ]);
      for (const item of after)
        if (item.key !== ORDER_ACCEPTING_SETTING.key)
          expect({ key: item.key, value: item.value }).toEqual({
            key: item.key,
            value: RELEASE_SETTINGS.get(item.key)!.launch,
          });
      const records = await changeRecords();
      expect(records.map((record) => record.targetId).sort()).toEqual(
        settings.map(({ key }) => key).sort(),
      );
      const [instant, ...others] = new Set(records.map((record) => record.createdAt.getTime()));
      expect(others).toEqual([]);
      expect(new Set(after.map((item) => item.updatedAt))).toEqual(
        new Set([null, new Date(instant!).toISOString()]),
      );
      expect(new Set(records.map((record) => record.adminId))).toEqual(new Set([admin.id]));
      // The standard liquidity values are one new version of the 표준 preset, after the empty one.
      const versions = await t.db
        .select()
        .from(schema.liquidityPresetVersions)
        .where(eq(schema.liquidityPresetVersions.name, '표준'))
        .orderBy(schema.liquidityPresetVersions.version);
      expect(versions).toMatchObject([
        { version: 1, budgetCoin: null, quantity: null },
        {
          version: 2,
          budgetCoin: BigInt(MARKET_LIQUIDITY_DEFAULT_SETTINGS.budgetCoin.launch!),
          quantity: MARKET_LIQUIDITY_DEFAULT_SETTINGS.quantity.launch,
        },
      ]);
      expect(await t.db.select().from(schema.approvalRequests)).toEqual([]);
      expect((await applyLaunch(settings)).statusCode).toBe(409);
      expect(await changeRecords()).toHaveLength(records.length);
    });

    it('keeps an admin’s own values and signals the running bots once the batch is committed', async () => {
      const { market } = await createOpenedMarket(t.db);
      // The bot waits for this one, which the launch values decide.
      const cleared = await change(MARKET_MAKER_REDUCE_RATIO_BP_SETTING.key, {
        status: 'undecided',
        reason: '다시 미정',
      });
      expect(cleared.statusCode, cleared.body).toBe(200);
      const own = await change(START_COIN_SETTING.key, {
        status: 'approved',
        value: 5_000,
        reason: '운영자 결정',
      });
      expect(own.statusCode, own.body).toBe(200);
      const refresh = vi.spyOn(t.app.get(MarketJobs), 'refreshMarketMakers').mockResolvedValue();
      const { generation } = (await readMarketMakerRuntime(t.db, market.id))!;
      try {
        const res = await applyLaunch(waiting(await list()));
        expect(res.statusCode, res.body).toBe(200);
        expect(refresh).toHaveBeenCalledExactlyOnceWith([
          expect.objectContaining({ marketId: market.id, generation: generation + 1n }),
        ]);
      } finally {
        refresh.mockRestore();
      }
      const items = await list();
      expect(items.find((item) => item.key === START_COIN_SETTING.key)).toMatchObject({
        status: 'approved',
        value: 5_000,
        updatedAt: own.json<{ data: ReleaseSetting }>().data.updatedAt,
      });
    });

    it('sets nothing when one item was changed since the list on screen', async () => {
      const settings = waiting(await list());
      const own = await change(DISPUTE_WINDOW_SETTING.key, {
        status: 'test',
        value: 5,
        reason: '짧은 시험',
      });
      expect(own.statusCode, own.body).toBe(200);
      const res = await applyLaunch(settings);
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json()).toMatchObject({
        error: { code: 'RELEASE_SETTING_NOT_ALLOWED', details: { reason: 'stale' } },
      });
      expect(await t.db.select().from(schema.releaseSettings)).toMatchObject([
        { key: DISPUTE_WINDOW_SETTING.key, status: 'test', value: 5 },
      ]);
      expect(await changeRecords()).toHaveLength(1);
    });

    it('sets nothing when a release changed one launch value since the list on screen', async () => {
      const settings = waiting(await list());
      const res = await applyLaunch(
        settings.map((item) =>
          item.key === START_COIN_SETTING.key
            ? { ...item, expectedValue: START_COIN_SETTING.launch! + 1 }
            : item,
        ),
      );
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json()).toMatchObject({
        error: { code: 'RELEASE_SETTING_NOT_ALLOWED', details: { reason: 'stale' } },
      });
      expect(await t.db.select().from(schema.releaseSettings)).toEqual([]);
      expect(await changeRecords()).toEqual([]);
    });

    it('takes the items in the order their readers do', async () => {
      const stages = [
        MARKET_MAKER_HALT_AT_BP_SETTING,
        MARKET_MAKER_REDUCE_AT_BP_SETTING,
        MARKET_MAKER_REDUCE_RATIO_BP_SETTING,
      ];
      const settings = waiting(await list());
      const read = (tx: Parameters<Parameters<typeof t.db.transaction>[0]>[0], key: string) =>
        lockReleaseSettings(tx, [key], 'read');
      // A bot and a market opening read in key order (`lockMarketMakerSettings`).
      const applying = await t.db.transaction(async (tx) => {
        // No stage it has yet to read is taken already.
        await tx.execute(sql`SET LOCAL lock_timeout = '500ms'`);
        await read(tx, stages[0]!.key);
        const res = Promise.resolve(applyLaunch(settings));
        await waitForLockWaiter(t.db.$client, 'the launch values wait for a stage');
        await read(tx, stages[1]!.key);
        await read(tx, stages[2]!.key);
        return { res };
      });
      const res = await applying.res;
      expect(res.statusCode, res.body).toBe(200);
    });

    it('starts again when other work holds the items in another order', async () => {
      const settings = waiting(await list());
      const read = (tx: Parameters<Parameters<typeof t.db.transaction>[0]>[0], key: string) =>
        lockReleaseSettings(tx, [key], 'read');
      // The allocation limit, then the loss budget: not the key order.
      const applying = await t.db.transaction(async (tx) => {
        await read(tx, MARKET_MAKER_MAX_ALLOCATED_COIN_SETTING.key);
        const res = Promise.resolve(applyLaunch(settings));
        await waitForLockWaiter(t.db.$client, 'the launch values wait for the allocation limit');
        await read(tx, MARKET_MAKER_LOSS_BUDGET_COIN_SETTING.key);
        return { res };
      });
      const res = await applying.res;
      expect(res.statusCode, res.body).toBe(200);
      expect(waiting(await list())).toEqual([]);
    });

    it.each(['before', 'after'] as const)(
      'answers TRANSACTION_BUSY when every attempt %s the market locks ends in a deadlock',
      async (when) => {
        const service = t.app.get<{
          lockAndRead: () => Promise<unknown>;
          stopTimedQuotes: () => Promise<unknown>;
        }>(ReleaseSettingsService);
        const settings = waiting(await list());
        const { key } = BOT_ORDER_TTL_SECONDS_SETTING;
        const before = { settings: await list(), records: await changeRecords() };
        // The bots' order time takes the market locks, and only a change that takes them stops quotes.
        const deadlock = vi
          .spyOn(service, when === 'before' ? 'lockAndRead' : 'stopTimedQuotes')
          .mockRejectedValue(Object.assign(new Error('deadlock detected'), { code: '40P01' }));
        const answers = [
          await change(key, { status: 'test', value: 47, reason: '바쁜 변경' }),
          await applyLaunch(settings),
        ];
        deadlock.mockRestore();
        for (const res of answers) {
          expect(res.statusCode, res.body).toBe(409);
          expect(res.json()).toMatchObject({ error: { code: 'TRANSACTION_BUSY' } });
        }
        expect({ settings: await list(), records: await changeRecords() }).toEqual(before);
      },
    );
  });

  it('dispatches a changed setting to the running bots only after commit (#425)', async () => {
    const running = (await createOpenedMarket(t.db)).market.id;
    const stopped = (await createOpenedMarket(t.db)).market.id;
    await applyTestControl(t.db, {
      marketId: stopped,
      adminId: admin.id,
      change: { action: 'stop' },
    });
    const generation = async (id: string) => (await readMarketMakerRuntime(t.db, id))!.generation;
    const original = await generation(running);
    const old = await generation(stopped);
    const deliveries: [string, bigint, bigint][] = [];
    const enqueue = vi
      .spyOn(t.app.get(MarketJobs), 'refreshMarketMaker')
      .mockImplementation(async (id, next) => {
        deliveries.push([id, next, await generation(id)]);
      });
    try {
      const { key } = RECALC_BATCH_MS_SETTING;
      const { value } = (await list()).find((item) => item.key === key)!;
      // Every decided value counts, so the status alone changes nothing for a bot.
      const approved = await change(key, { status: 'approved', value, reason: '갱신 주기 승인' });
      expect(approved.statusCode, approved.body).toBe(200);
      expect(deliveries).toEqual([]);
      const changed = await change(key, { status: 'test', value: 250, reason: '갱신 주기 확인' });
      expect(changed.statusCode, changed.body).toBe(200);
      expect(deliveries).toEqual([[running, original + 1n, original + 1n]]);
      const renewed = await change(BOT_ORDER_RENEW_SECONDS_SETTING.key, {
        status: 'approved',
        value: 10,
        reason: '갱신 시점 확인',
      });
      expect(renewed.statusCode, renewed.body).toBe(200);
      expect(deliveries.at(-1)).toEqual([running, original + 2n, original + 2n]);
      expect(await generation(stopped)).toEqual(old);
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

    async function quoted() {
      const { market } = await createOpenedMarket(t.db, {
        liquiditySettings: {
          budgetCoin: 10_000n,
          maxLossCoin: 5_000n,
          b: 100_000,
          quantity: 10,
          safetyTicks: 1,
        },
      });
      const run = await t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId: market.id }));
      expect(run).toMatchObject({ outcome: 'ready', bookChanged: true });
      return market.id;
    }

    const approve = (key: string, value: number) =>
      change(key, { status: 'approved', value, reason: '처리 시간 변경' });

    it('refuses a stale timing approval without waiting for a busy market', async () => {
      const { market } = await createOpenedMarket(t.db);
      const before = await setting(ttl);
      await t.db.transaction(async (tx) => {
        await lockMarket(tx, market.id);
        const stale = await change(ttl, {
          status: 'approved',
          value: 120,
          reason: '이전 화면의 승인',
          expectedRevision: new Date().toISOString(),
        });
        expect(stale.statusCode, stale.body).toBe(409);
      });
      expect(await setting(ttl)).toEqual(before);
      expect(await checks()).toEqual([]);
    });

    it('leaves supply and market locks free for a change of the status alone', async () => {
      await openOrderIntake(t.db, { adminId: admin.id });
      const marketId = await quoted();
      const before = await readMarketMakerRuntime(t.db, marketId);
      const refresh = vi.spyOn(t.app.get(MarketJobs), 'refreshMarketMakers').mockResolvedValue();
      try {
        await t.db.transaction(async (tx) => {
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock_shared(hashtext('buddha:bot_supply'),1)`,
          );
          await lockMarket(tx, marketId);
          for (const key of [ttl, renewal]) {
            const { value } = (await setting(key))!;
            for (const status of ['proposal', 'approved']) {
              const result = await change(key, { status, value, reason: '상태만 변경' });
              expect(result.statusCode, result.body).toBe(200);
              expect(await setting(key)).toMatchObject({ status, value });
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
      'refuses a stale %s edit after another admin’s change',
      async (key) => {
        await setBotQuoteTiming(t.db, admin.id, 60, 5);
        const initial = await change(key, { status: 'test', value: 30, reason: '시험 중' });
        expect(initial.statusCode, initial.body).toBe(200);
        const seen = initial.json<{ data: ReleaseSetting }>().data.revision;
        const approved = await approve(key, 30);
        expect(approved.statusCode, approved.body).toBe(200);
        await openOrderIntake(t.db, { adminId: admin.id });
        const marketId = await quoted();
        const before = await orders();
        const current = await setting(key);
        const runtime = await readMarketMakerRuntime(t.db, marketId);
        expect(current?.status).toBe('approved');
        expect(before).toHaveLength(2);
        for (const expectedRevision of [seen, 'unset']) {
          const stale = await change(key, {
            status: 'test',
            value: 40,
            reason: '이전 시험값 편집',
            expectedRevision,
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
      await setBotQuoteTiming(t.db, admin.id, 120, 5);
      const marketId = await quoted();
      const before = await orders();
      const expectedRevision = await revision(ttl);
      const other = (await createUser(t.db, { role: 'admin' })).user.id;
      let submitted!: Promise<Awaited<ReturnType<typeof change>>>;
      await t.db.transaction(async (tx) => {
        await lockMarket(tx, marketId);
        submitted = Promise.resolve(change(ttl, { ...withdraw, expectedRevision }));
        await waitForLockWaiter(t.db.$client, 'withdrawal waits for a busy market');
        // The first transaction released the setting lock. Simulate a writer
        // completing while the withdrawal waits to acquire all market locks.
        await setReleaseSetting(t.db, {
          adminId: other,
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
      'cancels only the bot’s remainders and signals the committed result once for $key',
      async ({ key, value }) => {
        await openOrderIntake(t.db, { adminId: admin.id });
        await setBotQuoteTiming(t.db, admin.id, 60, 5);
        const marketId = await quoted();
        const member = (await createUser(t.db, { balanceCoin: 1_000n })).user.id;
        const bid = (await readLiveBook(t.db, marketId)).find(
          (o) => o.outcome === 'YES' && o.remainingQty > 1,
        )!;
        expect(
          await placeTestOrder(t.db, {
            marketId,
            ownerId: member,
            outcome: 'NO',
            limitPriceCoin: 100 - bid.priceCoin,
          }),
        ).toMatchObject({ kind: 'placed', order: { status: 'filled' } });
        expect(
          await placeTestOrder(t.db, { marketId, ownerId: member, limitPriceCoin: 1 }),
        ).toMatchObject({ kind: 'placed', order: { status: 'open' } });
        const before = await orders();
        const original = (await readMarketMakerRuntime(t.db, marketId))!;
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
          // The same value under another status leaves every quote as it is.
          const proposed = await change(key, {
            status: 'proposal',
            value: (await setting(key))!.value,
            reason: '상태만 변경',
          });
          expect(proposed.statusCode, proposed.body).toBe(200);
          expect(await orders()).toEqual(before);
          expect(await checks()).toEqual([]);
          expect(await readMarketMakerRuntime(t.db, marketId)).toEqual(original);
          expect(book).not.toHaveBeenCalled();
          expect(refresh).not.toHaveBeenCalled();

          const res = value === null ? await change(key, withdraw) : await approve(key, value);
          expect(res.statusCode, res.body).toBe(200);
          expect(await setting(key)).toMatchObject({
            status: value === null ? 'undecided' : 'approved',
            value,
          });
          expect(publications).toEqual([{ ids: [marketId], status: 'cancelled', value }]);
          expect(deliveries).toEqual([[marketId, expected, expected]]);
          expect(await readMarketMakerRuntime(t.db, marketId)).toMatchObject({
            generation: expected,
            controlGeneration: original.controlGeneration,
            desiredEnabled: true,
          });
          expect(await checks()).toMatchObject([{ marketId, actorId: admin.id, passed: true }]);
          const after = await orders();
          expect(after).toHaveLength(before.length);
          for (const order of before) {
            const actual = after.find((o) => o.id === order.id);
            if (order.userId === member) expect(actual).toEqual(order);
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
      'rolls back every book and setting on %s with live orders',
      async (incident) => {
        await openOrderIntake(t.db, { adminId: admin.id });
        await setBotQuoteTiming(t.db, admin.id, 120, 5);
        // The later market fails after the first cancellation and reconciliation.
        const ids = [await quoted(), await quoted()].sort();
        // Undecided under live quotes, so that the launch values change it too.
        await setReleaseSetting(t.db, {
          adminId: admin.id,
          key: renewal,
          status: 'undecided',
          value: null,
        });
        const marketId = ids[1]!;
        const funds = await findLedgerAccount(t.db, { kind: 'market_maker_funds', marketId });
        if (incident === 'hold')
          await createMarketPause(t.db, { marketId, by: admin.id, reason: 'ledger_failure' });
        expect((await orders()).some((o) => o.marketId === marketId && o.status === 'open')).toBe(
          true,
        );
        const read = async () => ({
          rows: await t.db.select().from(schema.releaseSettings),
          orders: await orders(),
          checks: await checks(),
          runtimes: await Promise.all(ids.map((id) => readMarketMakerRuntime(t.db, id))),
          audit: await t.db
            .select()
            .from(schema.adminActions)
            .where(eq(schema.adminActions.targetId, ttl))
            .orderBy(schema.adminActions.id),
        });
        const refused = (res: Awaited<ReturnType<typeof change>>) => {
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
          refused(await change(ttl, withdraw));
          expect(await read()).toEqual(before);
          refused(await approve(ttl, 180));
          expect(await read()).toEqual(before);
          // The launch values cancel the same books for the renewal: all or nothing.
          refused(await applyLaunch(waiting(await list())));
          expect(await read()).toEqual(before);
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
    const busy = (await createOpenedMarket(t.db)).market.id;
    const available = (await createOpenedMarket(t.db)).market.id;
    const enqueue = vi.spyOn(t.app.get(MarketJobs), 'refreshMarketMakers').mockResolvedValue();
    try {
      const original = (await readMarketMakerRuntime(t.db, busy))!.generation;
      const { generation } = (await readMarketMakerRuntime(t.db, available))!;
      await t.db.transaction(async (tx) => {
        await lockMarket(tx, busy);
        const changed = await change(MARKET_MAKER_REDUCE_RATIO_BP_SETTING.key, {
          status: 'test',
          value: 4_000,
          reason: '축소 비율 변경',
        });
        expect(changed.statusCode, changed.body).toBe(200);
        expect(enqueue).toHaveBeenCalledExactlyOnceWith([
          { marketId: available, generation: generation + 1n },
        ]);
      });
      expect((await readMarketMakerRuntime(t.db, busy))!.generation).toBe(original);
    } finally {
      enqueue.mockRestore();
    }
  });

  it('refreshes at once on a risk change, a batched refresh that waited included (#425)', async () => {
    const { market } = await createOpenedMarket(t.db);
    const enqueue = vi.spyOn(t.app.get(MarketJobs), 'refreshMarketMaker').mockResolvedValue();
    try {
      const waiting = await t.db.transaction((tx) =>
        requestMarketMakerRefresh(tx, market.id, { normal: true }),
      );
      expect(waiting!.normalDueAt).toBeInstanceOf(Date);
      const res = await change(MARKET_MAKER_REDUCE_RATIO_BP_SETTING.key, {
        status: 'test',
        value: 4_000,
        reason: '주문 이후 축소 비율 변경',
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(enqueue).toHaveBeenCalledExactlyOnceWith(market.id, waiting!.generation + 1n);
      expect(await readMarketMakerRuntime(t.db, market.id)).toMatchObject({
        generation: waiting!.generation + 1n,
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
    const decide = async (value: number | null, reason: string) => {
      const payload =
        value === null ? { status: 'undecided', reason } : { status: 'test', value, reason };
      const res = await change(key, payload);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json<{ data: ReleaseSetting }>().data).toMatchObject({
        key,
        status: payload.status,
        value,
      });
    };
    async function reserve() {
      await openOrderIntake(t.db, { adminId: admin.id });
      // Each side bids 20 at 48, so the worst-case reservation is 960 Coin.
      const { market } = await createOpenedMarket(t.db, {
        liquiditySettings: {
          budgetCoin: 10_000n,
          maxLossCoin: 5_000n,
          b: 10_000,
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

    it('keeps a stop across risk reduction, a status move, clearing, and restoring the stopped value until an explicit increase', async () => {
      const marketId = await reserve();
      await decide(960, '현재 예약 위험과 같은 예산');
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
      const approved = await change(key, {
        status: 'approved',
        value: 960,
        reason: '상태만 승인',
      });
      expect(approved.statusCode, approved.body).toBe(200);
      await decide(null, '예산 미정');
      await decide(960, '기존 예산 복원');
      await decide(null, '다시 미정');
      // An initial decision after clearing has no previous amount to increase.
      await decide(30_001, '미정에서 새 예산 결정');
      await decide(959, '예산 축소');
      await decide(960, '중단 당시 예산으로만 복원');
      const missingReason = await change(key, {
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
      await decide(30_001, reason);
      const { release, action } = await resumeRecord();
      expect(release).toMatchObject({ budgetCoin: 30_001n, realizedCoin: 0n, reservedCoin: 0n });
      expect(action).toMatchObject({
        adminId: admin.id,
        payload: {
          reason,
          before: { status: 'test', value: 960 },
          after: { status: 'test', value: 30_001 },
        },
      });
    });

    it('rolls back an increase when another market cannot be valued, then allows it after repair', async () => {
      await reserve();
      const { market } = await createOpenedMarket(t.db);
      const funds = await findLedgerAccount(t.db, {
        kind: 'market_maker_funds',
        marketId: market.id,
      });
      await decide(960, '기존 시장의 예약 위험과 같은 예산');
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
      // The second market would contribute zero on intact books. Its inconsistent
      // balance must not allow a release based on the first market's known risk.
      await damageActualCoinForTest(funds!.id, 1n);
      try {
        for (const status of ['test', 'approved']) {
          const refused = await change(key, { ...increase, status });
          expect(refused.statusCode, refused.body).toBe(409);
          expect(refused.json()).toMatchObject({
            error: {
              code: 'RELEASE_SETTING_NOT_ALLOWED',
              details: { reason: 'loss_budget_unavailable' },
            },
          });
          expect(await read()).toEqual(before);
        }
      } finally {
        await damageActualCoinForTest(funds!.id, -1n);
      }
      const retried = await change(key, { ...increase, status: 'approved' });
      expect(retried.statusCode, retried.body).toBe(200);
      const { release, action } = await resumeRecord();
      expect(release).toMatchObject({ budgetCoin: 961n, reservedCoin: 960n });
      expect(action).toMatchObject({ adminId: admin.id });
    });

    it('checks both current exposure and current budget before releasing', async () => {
      const marketId = await reserve();
      await decide(30_000, '출시 예산');
      expect(await events()).toEqual([]);
      await decide(900, '기존 위험보다 낮은 예산');
      const stopped = await events();
      expect(stopped).toMatchObject([{ stopped: true, budgetCoin: 900n, reservedCoin: 960n }]);
      await decide(960, '증액해도 예산에 여유가 없음');
      expect(await events()).toEqual(stopped);
      await createMarketPause(t.db, { marketId, by: admin.id });
      await decide(950, '중단 예산보다 크지만 지금 예산보다 낮음');

      const reason = '예산 재검토와 증액';
      const res = await change(key, { status: 'approved', value: 961, reason });
      expect(res.statusCode, res.body).toBe(200);
      const { release, action } = await resumeRecord();
      expect(release).toMatchObject({ budgetCoin: 961n, realizedCoin: 0n, reservedCoin: 0n });
      expect(action).toMatchObject({
        adminId: admin.id,
        payload: {
          reason,
          before: { status: 'test', value: 950 },
          after: { status: 'approved', value: 961 },
        },
      });
    });
  });

  it('lists the start grant amount (#70), the re-grant numbers (#74), the lead-close gap (#22), the dispute window (#152), the order intake, rate limit and width (#119), the price-alert pair (#146) and the retention periods (#184), undecided until an admin enters a value, and Claude generation at its launch values', async () => {
    const retention = Object.values(RETENTION_PERIOD_SETTINGS);
    expect([...RELEASE_SETTINGS.keys()]).toEqual([
      START_COIN_SETTING.key,
      ...Object.values(REGRANT_SETTINGS).map(({ key }) => key),
      LEAD_CLOSE_GAP_SETTING.key,
      DISPUTE_WINDOW_SETTING.key,
      ORDER_ACCEPTING_SETTING.key,
      RECONCILIATION_AUTO_PAUSE_SETTING.key,
      ADMIN_ALERT_OUTBOUND_SETTING.key,
      ORDER_RATE_LIMIT_SETTING.key,
      PRICE_PROTECTION_TICKS_SETTING.key,
      ...Object.values(MARKET_LIQUIDITY_DEFAULT_SETTINGS).map(({ key }) => key),
      ...Object.values(MARKET_MAKER_SUPPLY_CAP_SETTINGS).map(({ key }) => key),
      MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING.key,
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
    // 36 at launch + two price alerts, three supply caps, four global limits, five protection
    // thresholds, three trial observations, three clocks, automatic pauses, the admin alerts'
    // sending and five Claude settings.
    expect(RELEASE_SETTINGS.size).toBe(63);
    const res = await t.app.inject({
      method: 'GET',
      url: BASE,
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(200);
    const listed = res.json<{ data: ReleaseSetting[] }>().data;
    expect(listed.map((item) => [item.key, item.launchValue])).toEqual(
      [...RELEASE_SETTINGS.values()].map((definition) => [
        definition.key,
        definition.launch ?? null,
      ]),
    );
    // Nothing was stopped yet: no value ends a stop of the bots.
    expect(listed.filter((item) => item.holdsMakerStop)).toEqual([]);
    expect(
      listed.map(
        ({ launchValue: _launch, revision: _revision, holdsMakerStop: _stop, ...item }) => item,
      ),
    ).toEqual([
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
        key: 'admin_alert.outbound',
        label: '관리자 알림 발송',
        unit: null,
        description: ADMIN_ALERT_OUTBOUND_SETTING.description,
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
      // registered with no value — no alert until an admin decides both.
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
        // In force at its launch value, though nobody changed it.
        status: 'approved',
        value: definition.launch,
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

    const changed = await change('grant.start_coin', {
      status: 'test',
      value: 10_000,
      reason: '내부 시험값',
    });
    expect(changed.statusCode).toBe(200);
    expect(await settings.get(START_COIN_SETTING)).toEqual({
      key: 'grant.start_coin',
      status: 'test',
      value: 10_000,
    });
    // Not a whole positive amount within the bound: refused, nothing written.
    for (const value of [0, 10.5, '10000', 1_000_001]) {
      const refused = await change('grant.start_coin', {
        status: 'approved',
        value,
        reason: '잘못된 값',
      });
      expect(refused.statusCode, String(value)).toBe(400);
    }
    expect((await settings.get(START_COIN_SETTING)).value).toBe(10_000);
  });

  it('reads liquidity defaults without persisting anything and records explicit string Coin suggestions only', async () => {
    const market = await createMarket(t.db, { status: 'draft', createdBy: admin.id });
    await createMarket(t.db, { status: 'draft', createdBy: admin.id });
    await setSupplyCapStandards(t.db, { adminId: admin.id, increase: 20, decrease: 100 });
    const saved = await t.app.inject({
      method: 'POST',
      url: `/api/v1/admin/markets/${market.id}/liquidity-settings`,
      headers: { ...jsonHeaders, cookie: admin.cookie },
      payload: {
        settings: {
          budgetCoin: '700',
          maxLossCoin: '100',
          b: 10,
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
    const patch = (value: unknown) => change(key, { status: 'test', value, reason: '표준값 시험' });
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
      change(key, { status, value, reason: '시험 환경' });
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
    const changed = await change(key, {
      status: 'proposal',
      value: 1_095,
      reason: '설계 제안',
    });
    expect(changed.statusCode).toBe(200);
    // Read with its status: the worker applies only an approved one (ADR-0069 decision 7).
    expect(await settings.get(CONSENT_RECORDS_RETENTION_SETTING)).toEqual({
      key,
      status: 'proposal',
      value: 1_095,
    });
    for (const value of [0, 1.5, '30', RETENTION_PERIOD_MAX_DAYS + 1]) {
      const refused = await change(key, { status: 'approved', value, reason: '잘못된 값' });
      expect(refused.statusCode, String(value)).toBe(400);
    }
    expect((await settings.get(CONSENT_RECORDS_RETENTION_SETTING)).value).toBe(1_095);
  });
});
