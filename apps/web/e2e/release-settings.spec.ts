import type { APIResponse } from '@playwright/test';
import type { ReleaseSetting, ReleaseSettingStatus } from '@buddha/shared';
import { copy } from '../src/copy';
import {
  accountIdOf,
  adminAccount,
  expect,
  freshEmail,
  releaseSettingItem,
  signIn,
  signUp,
  test,
} from './helpers';

/**
 * 출시 설정 (#170, ADR-0055) as the shipped build has it, including — 시작 지급액
 * (`grant.start_coin`, #70, ADR-0071), the re-grant's six (`grant.regrant_*`, #74, ADR-0155: 소진
 * 기준액, 1회 지급액, 대기기간, 주기, 주기 안 횟수, 누적 상한), 선행 마감 최소 간격 (`market.lead_close_gap`, #22, ADR-0098), 이의
 * 기간 (`market.dispute_window`, #152, ADR-0103), 주문 접수, 주문 속도 제한 and 가격 보호 폭 표준값 (`order.*`, #119,
 * ADR-0112 — the first a flag), three MM risk-stage items (`#129` risk stages), the MM human
 * concentration N (#182), six anomaly inputs (#98), and the nine retention periods (`retention.*`
 * — #184's five, ADR-0087, #77's market proposals, ADR-0089, #53's notifications, ADR-0157,
 * #151's visit records, ADR-0170, and #339's expired sessions, ADR-0181) —
 * which the screen and the API list alike, in the registry's order. Every rule of a change is
 * fixed by the API suite with injected test items (`createTestApp({ releaseSettings })`),
 * paying the start Coin once a value is entered by the API and worker suites, deleting what a
 * retention period has kept by the worker's suite, the lead-close gap's use by the API suite
 * (admin-markets-times.controller.test.ts) and the dispute window's by the API and worker suites
 * (admin-market-judgements.controller.test.ts, market-resolve.test.ts); a browser cannot register
 * one.
 *
 * The list test changes no item. A value entered in a run would be paid by the worker to every
 * waiting grant — or, for an approved retention period, delete the records older than it at the
 * worker's next daily run; for the lead-close gap, decide which markets with an announcement time
 * may open — and stay for the runs after it, so the spec reads the status the database holds — 미정
 * on a fresh one, as no migration or seed writes a value (docs/SETTINGS.md), save the five Claude
 * items in force without a stored value — and checks the screen against it. The suite writes 34
 * values, by its global setup before any test (global-setup.ts): `claude.enabled` off
 * (`ensureGenerationOff`), and as 시험값 while each is 미정 the dispute window's 1분, the start Coin's
 * 1,000,000 (the e2e accounts' only Coin), the re-grant's six (#74,
 * `ensureRegrantSettings`) and the three order items — intake open, 20 orders a minute and a width
 * of 5 ticks (#119, `ensureOrderSettings`), the admins' alerts on (`ensureAdminAlertsOn`), plus the
 * 21 bot settings no market opens without (market-maker-setup.ts). None of the 34 is 미정 here, none
 * changes while this spec reads the list, and the 미정 count comes from the other items alone. Its
 * change dialogs are opened and cancelled only. Another test changes Claude's daily cap on the
 * screen, which nothing here reads, and puts it back; the launch action is confirmed against an
 * answer of the test's own, since the real one would decide every 미정 item of the shared database.
 */

const LIST = '/api/v1/admin/release-settings';
const CHANGES = '/api/v1/admin/release-settings/changes';

/** The start grant's key (`START_COIN_SETTING`). */
const START_COIN_KEY = 'grant.start_coin';

/**
 * The re-grant's six (`REGRANT_SETTINGS`, #74, ADR-0155) with their names and units, in the
 * registry's order — right after the start grant. Whole numbers each.
 */
const REGRANT_ITEMS = [
  ['grant.regrant_threshold_coin', '재지급 소진 기준액', 'Coin'],
  ['grant.regrant_amount_coin', '재지급 1회 지급액', 'Coin'],
  ['grant.regrant_wait_hours', '재지급 대기기간', '시간'],
  ['grant.regrant_period_days', '재지급 횟수 주기', '일'],
  ['grant.regrant_period_limit', '재지급 주기 안 횟수', '회'],
  ['grant.regrant_total_cap_coin', '재지급 누적 상한', 'Coin'],
] as const;

/**
 * The lead-close gap's key (`LEAD_CLOSE_GAP_SETTING`, #22): how far a market's close must lead its
 * announcement time, in whole minutes.
 */
const LEAD_CLOSE_GAP_KEY = 'market.lead_close_gap';

/**
 * The dispute window's key (`DISPUTE_WINDOW_SETTING`, #152): how long after a 잠정 결과 is
 * published disputes are taken before the worker confirms it, in whole minutes.
 */
const DISPUTE_WINDOW_KEY = 'market.dispute_window';

/**
 * The order items (#119): 주문 접수 (`ORDER_ACCEPTING_SETTING`, true or false), 주문 속도 제한
 * (`ORDER_RATE_LIMIT_SETTING`, submissions a minute) and 가격 보호 폭 표준값
 * (`PRICE_PROTECTION_TICKS_SETTING`, ticks), with their names and units.
 */
const ORDER_ITEMS = [
  ['order.accepting', '주문 접수', null, 'boolean'],
  ['order.rate_limit', '주문 속도 제한', '회/분', 'integer'],
  ['order.price_protection_ticks', '가격 보호 폭 표준값', '틱', 'integer'],
] as const;

/** Global risk stages have explicit test values, never migration/seed defaults (#129). */
const MARKET_MAKER_ITEMS = [
  ['market_maker.reduce_at_bp', '마켓메이커 축소 시작 비율'],
  ['market_maker.halt_at_bp', '마켓메이커 중단 시작 비율'],
  ['market_maker.reduce_ratio_bp', '마켓메이커 축소 수량 비율'],
] as const;

/** The five values of the standard liquidity preset (#72). */
const LIQUIDITY_ITEMS = [
  ['market_maker.default_budget_coin', '시장 유동성 예산 표준값', 'Coin', 'string'],
  ['market_maker.default_max_loss_coin', '시장 최대 손실 표준값', 'Coin', 'string'],
  ['market_maker.default_b', '시장 곡선 계수 b 표준값', '계약', 'number'],
  ['market_maker.default_quantity', '시장 기본 물량 표준값', '계약', 'integer'],
  ['market_maker.default_safety_ticks', '시장 안전 간격 표준값', '틱', 'integer'],
] as const;

/**
 * #411 and #420: the standard preset's two directional caps and trial cap, whole contracts. No
 * liquidity version is saved without them, so the global setup enters all three.
 */
const SUPPLY_CAP_ITEMS = [
  ['market_maker.default_supply_increase_cap', '위험 증가 공급 상한 표준값'],
  ['market_maker.default_supply_decrease_cap', '위험 감소 공급 상한 표준값'],
  ['market_maker.default_trial_cap', '시험 공급 상한 표준값'],
] as const;
const AUTO_PAUSE_KEY = 'reconciliation.auto_pause';
const ALERT_OUTBOUND_KEY = 'admin_alert.outbound';
const GLOBAL_LIMIT_ITEMS = [
  ['market_maker.max_funded_markets', '동시 봇 지원 시장 수 한도', '개', 3],
  ['market_maker.max_allocated_coin', '동시 시장 배정 총액 한도', 'Coin', 120_000],
  ['market_maker.max_reserved_loss_coin', '전체 예약 위험 한도', 'Coin', 30_000],
  ['market_maker.loss_budget_coin', '베타 누적 운영 손실 예산', 'Coin', Number.MAX_SAFE_INTEGER],
] as const;
const PROTECTION_AND_TRIAL_ITEMS = [
  ['market_maker.protection_window_seconds', '단기 쏠림 관측 시간', '초', 2_147_483_647],
  ['market_maker.protection_min_qty', '단기 쏠림 최소 체결 수량', '계약', 2_147_483_647],
  ['market_maker.protection_bias_bp', '단기 쏠림 방향 편향 기준', 'bp', 10_000],
  [
    'market_maker.protection_loss_coin',
    '누적 위험 최악 손실 기준',
    'Coin',
    Number.MAX_SAFE_INTEGER,
  ],
  ['market_maker.protection_hold_seconds', '누적 위험 지속 시간', '초', 2_147_483_647],
  ['market_maker.trial_window_seconds', '시험 공급 관측 시간', '초', 2_147_483_647],
  ['market_maker.trial_min_qty', '시험 공급 최소 체결 수량', '계약', 2_147_483_647],
  ['market_maker.trial_bias_bp', '시험 공급 방향 편향 상한', 'bp', 10_000, 0],
] as const;
const CONCENTRATION_ITEM = [
  'market_maker.concentration_top_n',
  '마켓메이커 보유 집중도 상위 인원',
  '명',
] as const;
const BOT_ORDER_TTL_KEY = 'realtime.bot_order_ttl_seconds';
const BOT_TIMING_KEYS = [
  BOT_ORDER_TTL_KEY,
  'realtime.bot_order_renew_seconds',
  'realtime.recalc_batch_ms',
] as const;
const CLAUDE_KEYS = ['claude.enabled', 'claude.model', 'claude.daily_usd', 'claude.monthly_usd'];
const DRAFT_LIMIT_KEY = 'claude.daily_draft_limit';

const TRADING_ANOMALY_KEYS = [
  'trading_anomaly.pair_min_fills',
  'trading_anomaly.pair_window_seconds',
  'trading_anomaly.pair_lookback_seconds',
  'trading_anomaly.round_trip_min_pairs',
  'trading_anomaly.round_trip_window_seconds',
  'trading_anomaly.round_trip_lookback_seconds',
] as const;

/**
 * #146 (ADR-0183; 146-4): the 가격 변동 알림's two, after the trading-pattern six — key, label, unit and
 * bounds. Their status is not asserted: 미정 on a fresh database (146-13), 시험값 once
 * price-alerts.spec.ts has stepped its '승인됨' down (I-20).
 */
const PRICE_ALERT_ITEMS = [
  ['price_alert.threshold_pp', '가격 변동 알림 임계값', '%p', 1, 98],
  ['price_alert.interval_hours', '가격 변동 알림 재알림 간격', '시간', 1, 24],
] as const;

const RETENTION_ITEMS = [
  ['retention.consent_records', '동의 기록 보존기간'],
  ['retention.phone_verification_records', '본인확인 기록 보존기간'],
  ['retention.deleted_posts', '지운 글 원문·수정 이력 보존기간'],
  ['retention.moderation_records', '신고·제재 기록 보존기간'],
  ['retention.removed_profile_items', '운영자가 지운 프로필 항목 보존기간'],
  // #77 (ADR-0087's owner decision 2026-10-24 13): a withdrawn account's market proposals, once
  // processed.
  ['retention.market_proposals', '시장 제안 기록 보존기간'],
  // #53 (ADR-0157, owner answers 53-7 and 53-10): every account's notifications, by their 발생
  // 시각. The global setup enters no value for it: an approved one would have the worker delete
  // what notifications.spec.ts reads.
  ['retention.notifications', '알림 보존기간'],
  // #151 (ADR-0170, owner answer 151-5): every account's market-detail visit rows, from 00:00 KST
  // of the visit's date. The global setup enters no value for it either: an approved one would
  // have the worker delete what observation-metrics.spec.ts counts.
  ['retention.market_visits', '방문 기록 보존기간'],
  // #339 (ADR-0181, owner answers 339-1 and 339-2): every account's sessions, from their expiry.
  // The global setup enters no value for it either, as for every retention period.
  ['retention.expired_sessions', '만료 세션 보존기간'],
] as const;

/**
 * Every key the shipped registry holds, in its order (`RELEASE_SETTINGS`): the operating values
 * first, then the retention periods.
 */
const SHIPPED_KEYS = [
  START_COIN_KEY,
  ...REGRANT_ITEMS.map(([key]) => key),
  LEAD_CLOSE_GAP_KEY,
  DISPUTE_WINDOW_KEY,
  ORDER_ITEMS[0][0],
  AUTO_PAUSE_KEY,
  ALERT_OUTBOUND_KEY,
  ...ORDER_ITEMS.slice(1).map(([key]) => key),
  ...LIQUIDITY_ITEMS.map(([key]) => key),
  ...SUPPLY_CAP_ITEMS.map(([key]) => key),
  ...GLOBAL_LIMIT_ITEMS.map(([key]) => key),
  ...PROTECTION_AND_TRIAL_ITEMS.map(([key]) => key),
  ...MARKET_MAKER_ITEMS.map(([key]) => key),
  CONCENTRATION_ITEM[0],
  ...BOT_TIMING_KEYS,
  ...TRADING_ANOMALY_KEYS,
  ...PRICE_ALERT_ITEMS.map(([key]) => key),
  ...CLAUDE_KEYS,
  DRAFT_LIMIT_KEY,
  ...RETENTION_ITEMS.map(([key]) => key),
];

/**
 * The badge names (`RELEASE_SETTING_STATUS_LABELS`), restated: these specs import only types from
 * `@buddha/shared` (helpers.ts).
 */
const STATUS_LABEL: Readonly<Record<ReleaseSettingStatus, string>> = {
  undecided: '미정',
  proposal: '설계 제안',
  test: '시험값',
  approved: '승인됨',
};

/** `{ data }` out of the success envelope, with the body in the message on a failure. */
async function dataOf<T>(response: APIResponse): Promise<T> {
  const body = await response.text();
  if (!response.ok()) {
    throw new Error(`${response.url()} -> ${String(response.status())} ${body}`);
  }
  return (JSON.parse(body) as { data: T }).data;
}

async function expectForbidden(response: APIResponse): Promise<void> {
  expect(response.status(), response.url()).toBe(403);
  expect(((await response.json()) as { error: { code: string } }).error.code).toBe('FORBIDDEN');
}

test.describe('출시 설정 (#170)', () => {
  test('관리자 메뉴에서 열면 시작 지급액·재지급 여섯 항목·선행 마감 최소 간격·이의 기간, 주문·MM 각 세 항목·유동성 표준값 다섯·공급 상한 표준값 셋·전역 배정 한도 둘·전체 예약 위험 한도·누적 운영 손실 예산·보호 신호 다섯 항목·시험 공급 세 항목·집중도 인원·봇 주문 유효기간·거래 패턴 여섯 항목·가격 변동 알림 두 항목·아홉 보존기간이 보이고, 미정만 보기는 그 상태대로 거른다', async ({
    page,
    admin,
  }) => {
    // The API: every registered item, including liquidity defaults and basis-point risk stages.
    const items = await dataOf<ReleaseSetting[]>(await admin.get(LIST));
    expect(items.map((item) => item.key)).toEqual(SHIPPED_KEYS);
    expect(SHIPPED_KEYS).toHaveLength(63);
    const autoPause = items.find((item) => item.key === AUTO_PAUSE_KEY);
    expect(autoPause).toMatchObject({
      label: '즉시 중단 자동화',
      unit: null,
      valueSchema: { type: 'boolean' },
      launchValue: true,
    });
    const alertOutbound = items.find((item) => item.key === ALERT_OUTBOUND_KEY);
    expect(alertOutbound).toMatchObject({
      label: '관리자 알림 발송',
      unit: null,
      valueSchema: { type: 'boolean' },
      launchValue: true,
    });
    expect(alertOutbound?.status).not.toBe('undecided');
    for (const [key, label, unit, maximum] of GLOBAL_LIMIT_ITEMS) {
      expect(
        items.find((item) => item.key === key),
        key,
      ).toMatchObject({
        label,
        unit,
        valueSchema: { type: 'integer', minimum: 1, maximum },
      });
    }
    for (const [key, label, unit, maximum, minimum = 1] of PROTECTION_AND_TRIAL_ITEMS) {
      expect(
        items.find((item) => item.key === key),
        key,
      ).toMatchObject({
        label,
        unit,
        valueSchema: { type: 'integer', minimum, maximum },
      });
    }
    for (const key of CLAUDE_KEYS) {
      expect(items.find((item) => item.key === key)).toMatchObject({
        unit: key.endsWith('_usd') ? 'USD' : null,
      });
    }
    expect(items.find((entry) => entry.key === DRAFT_LIMIT_KEY)).toMatchObject({
      label: '일반 이슈 하루 초안 상한',
      unit: '개',
      valueSchema: { type: 'integer', minimum: 1, maximum: 2_147_483_647 },
    });
    const ttl = items.find((entry) => entry.key === BOT_ORDER_TTL_KEY);
    expect(ttl).toMatchObject({
      label: '봇 주문 유효기간',
      unit: '초',
      valueSchema: { type: 'integer', minimum: 1, maximum: 2_147_483_647 },
    });
    for (const [key, unit] of [
      ['realtime.bot_order_renew_seconds', '초'],
      ['realtime.recalc_batch_ms', '밀리초'],
    ] as const) {
      expect(items.find((entry) => entry.key === key)).toMatchObject({
        unit,
        valueSchema: { type: 'integer', minimum: 1, maximum: 2_147_483_647 },
      });
    }
    expect(ttl?.description).toContain('상태와 상관없이 적용한다');
    for (const [key, label] of SUPPLY_CAP_ITEMS) {
      const item = items.find((entry) => entry.key === key);
      expect(item, key).toMatchObject({ key, label, unit: '계약' });
      expect(item?.valueSchema).toMatchObject({ type: 'integer', minimum: 1, maximum: 1_000_000 });
    }
    // #146's two: whole numbers in their bounds.
    for (const [key, label, unit, minimum, maximum] of PRICE_ALERT_ITEMS) {
      const item = items.find((entry) => entry.key === key);
      expect(item, key).toMatchObject({ key, label, unit });
      expect(item?.valueSchema.type, key).toBe('integer');
      expect(item?.valueSchema.minimum, key).toBe(minimum);
      expect(item?.valueSchema.maximum, key).toBe(maximum);
    }
    const startCoin = items.find((item) => item.key === START_COIN_KEY);
    if (startCoin === undefined) throw new Error('unreachable');
    expect(startCoin).toMatchObject({ key: START_COIN_KEY, label: '시작 지급액', unit: 'Coin' });
    expect(startCoin.valueSchema.type).toBe('integer');
    // Like the dispute window below, it has a value whatever the database (global-setup.ts, #116).
    expect(startCoin.status).not.toBe('undecided');
    // The re-grant's six too (#74: `ensureRegrantSettings`), each a whole number with its unit.
    for (const [key, label, unit] of REGRANT_ITEMS) {
      const item = items.find((entry) => entry.key === key);
      expect(item, key).toMatchObject({ key, label, unit });
      expect(item?.valueSchema.type, key).toBe('integer');
      expect(item?.status, key).not.toBe('undecided');
    }
    const leadCloseGap = items.find((item) => item.key === LEAD_CLOSE_GAP_KEY);
    expect(leadCloseGap).toMatchObject({ label: '선행 마감 최소 간격', unit: '분' });
    expect(leadCloseGap?.valueSchema.type).toBe('integer');
    // The dispute window has a value whatever the database: the global setup entered one while it
    // was 미정 (global-setup.ts), or an earlier run or a developer did.
    const disputeWindow = items.find((item) => item.key === DISPUTE_WINDOW_KEY);
    expect(disputeWindow).toMatchObject({ label: '이의 기간', unit: '분' });
    expect(disputeWindow?.valueSchema.type).toBe('integer');
    expect(disputeWindow?.status).not.toBe('undecided');
    for (const [key, label, unit, type] of [...ORDER_ITEMS, ...LIQUIDITY_ITEMS]) {
      const item = items.find((entry) => entry.key === key);
      expect(item, key).toMatchObject({ key, label, unit });
      expect(item?.valueSchema.type, key).toBe(type);
    }
    // The setup enters the three order settings and what a bot needs. The five liquidity defaults
    // stay unseeded: their actual state/value is checked against the screen below.
    for (const key of [
      ...[
        ...ORDER_ITEMS,
        ...SUPPLY_CAP_ITEMS,
        ...GLOBAL_LIMIT_ITEMS,
        ...PROTECTION_AND_TRIAL_ITEMS,
      ].map(([key]) => key),
      ...BOT_TIMING_KEYS,
    ]) {
      expect(items.find((item) => item.key === key)?.status, key).not.toBe('undecided');
    }
    for (const [key, label] of RETENTION_ITEMS) {
      const item = items.find((entry) => entry.key === key);
      expect(item, key).toMatchObject({ key, label, unit: '일' });
      expect(item?.valueSchema.type, key).toBe('integer');
      // ADR-0069 decision 7, in each item's own words: only an approved value deletes.
      expect(item?.description, key).toContain('승인됨일 때만 지우고');
    }
    for (const [key, label] of MARKET_MAKER_ITEMS) {
      const item = items.find((entry) => entry.key === key);
      expect(item, key).toMatchObject({ key, label, unit: 'bp' });
      expect(item?.valueSchema.type, key).toBe('integer');
      expect(item?.status, key).not.toBe('undecided');
    }
    const concentration = items.find((item) => item.key === CONCENTRATION_ITEM[0]);
    expect(concentration).toMatchObject({ label: CONCENTRATION_ITEM[1], unit: '명' });
    expect(concentration?.valueSchema.type).toBe('integer');
    expect(concentration?.valueSchema.minimum).toBe(1);
    if (concentration?.status === 'undecided') expect(concentration.value).toBeNull();
    // There is no seeded N or fallback 5: the screen follows this registry reading.
    for (const item of items)
      expect(item.status === 'undecided', item.key).toBe(item.value === null);
    const undecidedKeys = items
      .filter((item) => item.status === 'undecided')
      .map((item) => item.key);
    expect(
      (await dataOf<ReleaseSetting[]>(await admin.get(`${LIST}?status=undecided`))).map(
        (item) => item.key,
      ),
    ).toEqual(undecidedKeys);
    const unknown = await admin.patch(`${LIST}/e2e.unregistered`, {
      data: {
        status: 'undecided',
        reason: 'e2e',
        expectedAccountId: await accountIdOf(admin),
        expectedRevision: 'unset',
      },
    });
    expect(unknown.status()).toBe(404);

    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto('/admin/markets');
    await page
      .getByTestId('admin-nav')
      .getByRole('link', { name: copy.adminReleaseSettings, exact: true })
      .click();
    await expect(page).toHaveURL('/admin/settings');

    // The screen: every item with its name, key, status, value and unit, in the registry's order —
    // and nothing else.
    await expect(page.getByTestId('release-settings-empty')).toHaveCount(0);
    await expect(page.getByTestId('release-settings-count')).toHaveText(
      `전체 ${String(SHIPPED_KEYS.length)}개 · 미정 ${String(undecidedKeys.length)}개`,
    );
    const editButtons = page.locator('[data-testid^="release-setting-edit-"]');
    await expect(editButtons).toHaveCount(SHIPPED_KEYS.length);
    expect(
      await editButtons.evaluateAll((buttons) =>
        buttons.map((button) =>
          button.getAttribute('data-testid')?.replace('release-setting-edit-', ''),
        ),
      ),
    ).toEqual(SHIPPED_KEYS);
    for (const item of items) {
      const row = page.getByTestId(`release-setting-${item.key}`);
      await expect(row).toContainText(item.label);
      await expect(row).toContainText(item.key);
      await expect(row).toContainText(item.description);
      await expect(row.getByTestId('release-setting-status')).toHaveText(STATUS_LABEL[item.status]);
      if (item.status === 'undecided') {
        await expect(row.getByTestId('release-setting-value')).toHaveText('—');
      }
      // 출시 값 적용 중: decided, though no admin changed it.
      await expect(row.getByTestId('release-setting-launch')).toHaveCount(
        item.status !== 'undecided' && item.updatedAt === null ? 1 : 0,
      );
      await expect(row).toContainText(`${copy.adminReleaseSettingUnit}${item.unit ?? '—'}`);
      if (item.launchValue === null) {
        await expect(row.getByTestId('release-setting-launch-value')).toHaveText(
          copy.adminReleaseSettingNoLaunchValue,
        );
      } else {
        await expect(row.getByTestId('release-setting-launch-value')).not.toHaveText(
          copy.adminReleaseSettingNoLaunchValue,
        );
      }
    }
    // The legend names all four statuses, so 설계 제안 and 시험값 never pass for 승인됨.
    const legend = page.getByTestId('release-settings-legend');
    for (const hint of [
      copy.adminReleaseSettingUndecidedHint,
      copy.adminReleaseSettingProposalHint,
      copy.adminReleaseSettingTestHint,
      copy.adminReleaseSettingApprovedHint,
    ]) {
      await expect(legend).toContainText(hint);
    }

    // A change dialog takes a value as one line of JSON (a whole number), once a status with a
    // value is picked — the start grant's, the lead-close gap's in 분 and a retention period's in
    // 일 alike; cancelled, nothing is written.
    for (const [key, label, unit] of [
      [START_COIN_KEY, '시작 지급액', 'Coin'],
      [LEAD_CLOSE_GAP_KEY, '선행 마감 최소 간격', '분'],
      [RETENTION_ITEMS[0][0], RETENTION_ITEMS[0][1], '일'],
      [MARKET_MAKER_ITEMS[0][0], MARKET_MAKER_ITEMS[0][1], 'bp'],
      CONCENTRATION_ITEM,
    ] as const) {
      await page.getByTestId(`release-setting-edit-${key}`).click();
      const dialog = page.getByTestId('release-setting-dialog');
      await expect(dialog).toContainText(label);
      await dialog.getByTestId('release-setting-status-test').click();
      const valueInput = dialog.getByTestId('release-setting-value-input');
      await expect(valueInput).toBeVisible();
      if (key === CONCENTRATION_ITEM[0] && concentration?.status === 'undecided')
        await expect(valueInput).toHaveValue('');
      expect(await valueInput.evaluate((element) => element.tagName)).toBe('INPUT');
      await expect(dialog).toContainText(`${copy.adminReleaseSettingValue}(${unit})`);
      await expect(dialog).toContainText(copy.adminReleaseSettingValueJsonHint);
      await dialog.getByTestId('release-setting-cancel').click();
      await expect(dialog).toHaveCount(0);
    }
    // Coin defaults use exact string text, while the curve accepts JSON numbers. No values
    // are saved: merely opening the first-market suggestion registry has no write effects.
    for (const [key, label, , type] of LIQUIDITY_ITEMS) {
      await page.getByTestId(`release-setting-edit-${key}`).click();
      const dialog = page.getByTestId('release-setting-dialog');
      await expect(dialog).toContainText(label);
      await dialog.getByTestId('release-setting-status-test').click();
      await expect(dialog.getByTestId('release-setting-value-input')).toBeVisible();
      if (type === 'string')
        await expect(dialog).not.toContainText(copy.adminReleaseSettingValueJsonHint);
      else await expect(dialog).toContainText(copy.adminReleaseSettingValueJsonHint);
      await dialog.getByTestId('release-setting-cancel').click();
      await expect(dialog).toHaveCount(0);
    }
    // The first flag (#119 주문 접수): 참 or 거짓 to pick, nothing to type, and no unit.
    await page.getByTestId(`release-setting-edit-${ORDER_ITEMS[0][0]}`).click();
    const flagDialog = page.getByTestId('release-setting-dialog');
    await expect(flagDialog).toContainText(ORDER_ITEMS[0][1]);
    await flagDialog.getByTestId('release-setting-status-test').click();
    await expect(flagDialog.getByTestId('release-setting-value-true')).toHaveText(
      copy.adminReleaseSettingTrue,
    );
    await expect(flagDialog.getByTestId('release-setting-value-false')).toHaveText(
      copy.adminReleaseSettingFalse,
    );
    await expect(flagDialog.getByTestId('release-setting-value-input')).toHaveCount(0);
    await expect(flagDialog).not.toContainText(copy.adminReleaseSettingValueFormat);
    await expect(
      flagDialog.getByText(copy.adminReleaseSettingValue, { exact: true }),
    ).toBeVisible();
    await flagDialog.getByTestId('release-setting-cancel').click();
    await expect(flagDialog).toHaveCount(0);
    expect(await dataOf<ReleaseSetting[]>(await admin.get(LIST))).toEqual(items);

    // 미정만 보기 keeps the items that are 미정 and hides the rest, or says none is 미정.
    const toggle = page.getByTestId('release-settings-undecided-only');
    await toggle.getByText(copy.adminReleaseSettingsUndecidedOnly).click();
    await expect(toggle.locator('input')).toBeChecked();
    if (undecidedKeys.length === 0) {
      await expect(page.getByTestId('release-settings-empty')).toHaveText(
        copy.adminReleaseSettingsNoUndecided,
      );
    }
    for (const item of items) {
      await expect(page.getByTestId(`release-setting-${item.key}`)).toHaveCount(
        item.status === 'undecided' ? 1 : 0,
      );
    }

    // A fresh database has no record; a persistent one may hold records of changes a developer
    // made — shown, either way, under its heading.
    const changes = page.getByTestId('release-setting-changes');
    await expect(
      changes.getByRole('heading', { name: copy.adminReleaseSettingChanges }),
    ).toBeVisible();
    await expect(
      changes
        .getByTestId('release-setting-changes-empty')
        .or(changes.locator('[data-testid^="release-setting-change-"]').first()),
    ).toBeVisible();
  });

  test('관리자 한 명이 값과 사유를 적고 바뀔 내용을 확인하면 바로 적용되고, 창을 연 뒤 바뀐 항목은 적용하지 않는다', async ({
    page,
    admin,
  }) => {
    const key = 'claude.daily_usd';
    // In force without a stored value on a fresh database, or what a run before this one left.
    const original = await releaseSettingItem(admin, key);
    const change = async (target: { status: ReleaseSettingStatus; value?: unknown }) => {
      const { revision } = await releaseSettingItem(admin, key);
      return dataOf<ReleaseSetting>(
        await admin.patch(`${LIST}/${key}`, {
          data: {
            ...target,
            reason: 'e2e: 하루 상한 시험',
            expectedAccountId: await accountIdOf(admin),
            expectedRevision: revision,
          },
        }),
      );
    };
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto('/admin/settings');
    const row = page.getByTestId(`release-setting-${key}`);
    await expect(row.getByTestId('release-setting-launch')).toHaveCount(
      original.updatedAt === null ? 1 : 0,
    );
    const dialog = page.getByTestId('release-setting-dialog');
    try {
      // A raise and 미정 alike: one admin's, at once.
      for (const [status, value, reason] of [
        ['approved', 1.25, 'e2e: 하루 상한 승인'],
        ['approved', 2.5, 'e2e: 하루 상한 인상'],
        ['undecided', null, 'e2e: 하루 상한 미정'],
      ] as const) {
        await page.getByTestId(`release-setting-edit-${key}`).click();
        await dialog.getByTestId(`release-setting-status-${status}`).click();
        if (value !== null) {
          await dialog.getByTestId('release-setting-value-input').fill(String(value));
        }
        await dialog.getByTestId('release-setting-reason').fill(reason);
        await dialog.getByTestId('release-setting-next').click();
        // Nothing is written before the change has been read and confirmed.
        await expect(dialog.getByTestId('release-setting-review')).toContainText(reason);
        await expect(dialog.getByTestId('release-setting-review-diff')).toContainText(
          value === null ? '미정' : String(value),
        );
        expect((await releaseSettingItem(admin, key)).value).not.toBe(value);
        await dialog.getByTestId('release-setting-submit').click();
        await expect(dialog).toHaveCount(0);
        await expect(row.getByTestId('release-setting-status')).toHaveText(STATUS_LABEL[status]);
        await expect(row.getByTestId('release-setting-launch')).toHaveCount(0);
        expect(await releaseSettingItem(admin, key)).toMatchObject({ status, value });
        const latest = page
          .locator('[data-testid^="release-setting-change-"]')
          .filter({ hasText: reason });
        await expect(latest.first()).toContainText(key);
      }

      // Another change while the dialog is open: refused as stale, and the later one stands.
      await page.getByTestId(`release-setting-edit-${key}`).click();
      await dialog.getByTestId('release-setting-status-approved').click();
      await dialog.getByTestId('release-setting-value-input').fill('4');
      await dialog.getByTestId('release-setting-reason').fill('e2e: 오래된 창');
      await dialog.getByTestId('release-setting-next').click();
      await change({ status: 'approved', value: 3 });
      await dialog.getByTestId('release-setting-submit').click();
      await expect(
        page.locator('[data-scope="toast"]').getByText(copy.errReleaseSettingStale),
      ).toBeVisible();
      await expect(dialog).toHaveCount(0);
      await expect(row.getByTestId('release-setting-value')).toHaveText('3');
      expect(await releaseSettingItem(admin, key)).toMatchObject({ status: 'approved', value: 3 });
    } finally {
      const { status, value } = await releaseSettingItem(admin, key);
      if (status !== original.status || value !== original.value) {
        await change(
          original.status === 'undecided'
            ? { status: 'undecided' }
            : { status: original.status, value: original.value },
        );
      }
    }
  });

  test('출시 값 한 번에 적용은 적용할 항목과 미정으로 남는 항목을 모두 보이고, 확인한 그 목록만 보낸다', async ({
    page,
    admin,
  }) => {
    const items = await dataOf<ReleaseSetting[]>(await admin.get(LIST));
    const undecided = items.filter((item) => item.status === 'undecided');
    const applied = undecided.filter((item) => item.launchValue !== null);
    const left = undecided.filter((item) => item.launchValue === null);
    test.skip(applied.length === 0, 'this database holds no 미정 item with a launch value');

    await signIn(page, adminAccount.email, adminAccount.password);
    // The answer is this test's own: a real one would decide the shared database's settings.
    const sent: unknown[] = [];
    await page.route(
      (url) => url.pathname === `${LIST}/launch-values`,
      async (route) => {
        sent.push(route.request().postDataJSON());
        await route.fulfill({
          status: 409,
          json: {
            error: {
              code: 'RELEASE_SETTING_NOT_ALLOWED',
              message: 'stale',
              details: { reason: 'stale' },
            },
          },
        });
      },
    );
    await page.goto('/admin/settings');
    await expect(page.getByTestId('launch-values-hint')).toHaveText(
      copy.adminLaunchValuesHint.replace('{count}', String(applied.length)),
    );
    await page.getByTestId('launch-values-open').click();
    const dialog = page.getByTestId('launch-values-dialog');
    await expect(dialog.getByTestId('launch-values-applied').locator('li')).toHaveCount(
      applied.length,
    );
    for (const item of applied) {
      await expect(dialog.getByTestId('launch-values-applied')).toContainText(item.label);
    }
    // The order intake is among what stays: opening it is an action of its own.
    expect(items.find((item) => item.key === ORDER_ITEMS[0][0])?.launchValue).toBeNull();
    await expect(dialog.getByTestId('launch-values-left').locator('li')).toHaveCount(left.length);
    const confirm = dialog.getByTestId('launch-values-dialog-confirm');
    await expect(confirm).toBeDisabled();
    const reason = 'e2e: 출시 값 확인';
    await dialog.getByTestId('launch-values-reason').fill(reason);
    await confirm.click();
    await expect(
      page.locator('[data-scope="toast"]').getByText(copy.errReleaseSettingStale),
    ).toBeVisible();
    await expect(dialog).toHaveCount(0);
    expect(sent).toEqual([
      {
        reason,
        expectedAccountId: await accountIdOf(admin),
        settings: applied.map(({ key, revision, launchValue }) => ({
          key,
          expectedRevision: revision,
          expectedValue: launchValue,
        })),
      },
    ]);
    expect(await dataOf<ReleaseSetting[]>(await admin.get(LIST))).toEqual(items);
  });

  test('관리자가 아닌 계정은 /admin/settings를 열 수 없고, API는 목록·변경·기록을 거절한다', async ({
    page,
  }) => {
    // Signed out: the admin gate sends the visitor to sign in, and back here afterwards.
    await page.goto('/admin/settings');
    await page.waitForURL(/\/login\?/);
    expect(new URL(page.url()).searchParams.get('next')).toBe('/admin/settings');

    // A member: the admin layout sends it home without rendering the screen.
    await signUp(page, freshEmail());
    await page.goto('/admin/settings');
    await expect(page).toHaveURL('/');
    await expect(page.getByTestId('release-settings')).toHaveCount(0);

    // And the API refuses the member whatever the screen does (N04 §6: the records included).
    await expectForbidden(await page.request.get(LIST));
    await expectForbidden(await page.request.get(`${LIST}?status=undecided`));
    await expectForbidden(await page.request.get(CHANGES));
    await expectForbidden(
      await page.request.post(`${LIST}/launch-values`, { data: { reason: 'e2e', settings: [] } }),
    );
    await expectForbidden(
      await page.request.patch(`${LIST}/e2e.unregistered`, {
        data: { status: 'undecided', reason: 'e2e' },
      }),
    );
    // Least of all the amount every waiting account would be paid (#70), or a period after which
    // the worker deletes records (#184).
    await expectForbidden(
      await page.request.patch(`${LIST}/${START_COIN_KEY}`, {
        data: { status: 'test', value: 1, reason: 'e2e' },
      }),
    );
    await expectForbidden(
      await page.request.patch(`${LIST}/${RETENTION_ITEMS[0][0]}`, {
        data: { status: 'approved', value: 1, reason: 'e2e' },
      }),
    );
  });
});
