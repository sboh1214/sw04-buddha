import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import { INT4_MAX } from './constants.js';
import { ADMIN_ACTION_TYPES, RELEASE_SETTING_STATUSES } from './enums.js';
import {
  DISPUTE_WINDOW_MAX_MINUTES,
  DISPUTE_WINDOW_MIN_MINUTES,
  disputeDeadlineOf,
} from './market-judgement.js';
import {
  BOT_ORDER_TTL_SECONDS_SETTING,
  BOT_ORDER_RENEW_SECONDS_SETTING,
  RECALC_BATCH_MS_SETTING,
  CLAUDE_DAILY_DRAFT_LIMIT,
  CLAUDE_GENERATION_SETTINGS,
  DISPUTE_WINDOW_SETTING,
  EXPIRED_SESSIONS_RETENTION_SETTING,
  JSONB_LONE_SURROGATE_MESSAGE,
  JSONB_NUL_MESSAGE,
  LEAD_CLOSE_GAP_SETTING,
  MARKET_LIQUIDITY_DEFAULT_SETTINGS,
  MARKET_PROPOSALS_RETENTION_SETTING,
  MARKET_VISITS_RETENTION_SETTING,
  NOTIFICATIONS_RETENTION_SETTING,
  MARKET_MAKER_CONCENTRATION_TOP_N_SETTING,
  MARKET_MAKER_SUPPLY_CAP_SETTINGS,
  MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING,
  MARKET_MAKER_MAX_FUNDED_MARKETS_SETTING,
  MARKET_MAKER_MAX_ALLOCATED_COIN_SETTING,
  MARKET_MAKER_MAX_RESERVED_LOSS_COIN_SETTING,
  MARKET_MAKER_LOSS_BUDGET_COIN_SETTING,
  MARKET_MAKER_PLAN_SETTINGS,
  MARKET_MAKER_REQUIRED_SETTINGS,
  MARKET_MAKER_TIMING_SETTINGS,
  MARKET_MAKER_PROTECTION_SETTINGS,
  MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS,
  ORDER_ACCEPTING_SETTING,
  RECONCILIATION_AUTO_PAUSE_SETTING,
  ADMIN_ALERT_OUTBOUND_SETTING,
  ORDER_RATE_LIMIT_SETTING,
  PRICE_ALERT_INTERVAL_SETTING,
  PRICE_ALERT_SETTINGS,
  PRICE_ALERT_THRESHOLD_SETTING,
  PRICE_PROTECTION_TICKS_SETTING,
  RELEASE_SETTINGS,
  RELEASE_SETTING_STATUS_LABELS,
  REGRANT_SETTINGS,
  RETENTION_PERIOD_SETTINGS,
  START_COIN_SETTING,
  defineReleaseSetting,
  defineReleaseSettings,
  isOrderIntakeOpen,
  applyLaunchValuesBodySchema,
  awaitsLaunchValue,
  holdsLaunchValue,
  isReleaseSettingUnchanged,
  jsonbValueIssues,
  parseReleaseSettingChange,
  readReleaseSetting,
  releaseSettingChangeBodySchema,
  releaseSettingChangeListQuerySchema,
  releaseSettingKeySchema,
  releaseSettingState,
  releaseSettingValueJsonSchema,
  type ReleaseSettingValue,
} from './release-settings.js';
import { LEAD_CLOSE_GAP_MAX_MINUTES, timeRuleViolations } from './market-times.js';
import {
  REGRANT_PERIOD_LIMIT_MAX,
  REGRANT_PERIOD_MAX_DAYS,
  REGRANT_TOTAL_CAP_MAX_COIN,
  REGRANT_WAIT_MAX_HOURS,
} from './regrant.js';
import {
  PRICE_ALERT_INTERVAL_MAX_HOURS,
  PRICE_ALERT_INTERVAL_MIN_HOURS,
  PRICE_ALERT_THRESHOLD_MAX_PP,
  PRICE_ALERT_THRESHOLD_MIN_PP,
} from './price-alerts.js';
import {
  POLICY_RETENTION_DAYS,
  RETENTION_PERIODS,
  RETENTION_PERIOD_MAX_DAYS,
} from './retention.js';
import { START_GRANT_MAX_COIN } from './start-grant.js';

/** U+0000: PostgreSQL's jsonb cannot hold it. */
const NUL = String.fromCharCode(0);

const hours = defineReleaseSetting({
  key: 'test.period_hours',
  label: '시험 기간',
  unit: '시간',
  description: '시험용 항목',
  schema: z.number().int().min(1).max(720),
});

const window = defineReleaseSetting({
  key: 'test.window',
  label: '시험 구간',
  unit: null,
  description: '시험용 항목(객체 값)',
  schema: z.object({ from: z.number().int(), to: z.number().int() }).strict(),
});

describe('release settings registry', () => {
  it('ships the items the issues that use them registered: the start grant (#70), the re-grant (#74), the lead-close gap (#22), the dispute window (#152), the order intake, rate limit and price-protection width (#119), the price alerts’ two (#146) and the retention periods (#184, #77)', () => {
    expect([...RELEASE_SETTINGS.keys()]).toEqual([
      'grant.start_coin',
      // 제한적 재지급의 여섯 값 (#74, ADR-0155): beside the start grant.
      'grant.regrant_threshold_coin',
      'grant.regrant_amount_coin',
      'grant.regrant_wait_hours',
      'grant.regrant_period_days',
      'grant.regrant_period_limit',
      'grant.regrant_total_cap_coin',
      // 선행 마감 최소 간격 (#22, ADR-0093 #172 item 13): the operating values come first.
      'market.lead_close_gap',
      // 이의 기간 (#152, ADR-0093 #173 item 5): one value for every market.
      'market.dispute_window',
      // 주문 접수·주문 속도 제한·가격 보호 폭 표준값 (#119, ADR-0107 결정 1 #177 2·9항, 결정 3).
      'order.accepting',
      'reconciliation.auto_pause',
      'admin_alert.outbound',
      'order.rate_limit',
      'order.price_protection_ticks',
      'market_maker.default_budget_coin',
      'market_maker.default_max_loss_coin',
      'market_maker.default_b',
      'market_maker.default_quantity',
      'market_maker.default_safety_ticks',
      // 공급 상한 표준값 둘 (#411, ADR-0235): beside the five liquidity standard values they join.
      'market_maker.default_supply_increase_cap',
      'market_maker.default_supply_decrease_cap',
      'market_maker.default_trial_cap',
      'market_maker.max_funded_markets',
      'market_maker.max_allocated_coin',
      'market_maker.max_reserved_loss_coin',
      'market_maker.loss_budget_coin',
      'market_maker.protection_window_seconds',
      'market_maker.protection_min_qty',
      'market_maker.protection_bias_bp',
      'market_maker.protection_loss_coin',
      'market_maker.protection_hold_seconds',
      'market_maker.trial_window_seconds',
      'market_maker.trial_min_qty',
      'market_maker.trial_bias_bp',
      'market_maker.reduce_at_bp',
      'market_maker.halt_at_bp',
      'market_maker.reduce_ratio_bp',
      'market_maker.concentration_top_n',
      'realtime.bot_order_ttl_seconds',
      'realtime.bot_order_renew_seconds',
      'realtime.recalc_batch_ms',
      'trading_anomaly.pair_min_fills',
      'trading_anomaly.pair_window_seconds',
      'trading_anomaly.pair_lookback_seconds',
      'trading_anomaly.round_trip_min_pairs',
      'trading_anomaly.round_trip_window_seconds',
      'trading_anomaly.round_trip_lookback_seconds',
      // 가격 변동 알림의 임계값·재알림 간격 (#146, ADR-0183, 146-4): operating values, after the
      // trading-anomaly ones and before the retention periods; registered with no value (146-13).
      'price_alert.threshold_pp',
      'price_alert.interval_hours',
      'claude.enabled',
      'claude.model',
      'claude.daily_usd',
      'claude.monthly_usd',
      'claude.daily_draft_limit',
      'retention.consent_records',
      'retention.phone_verification_records',
      'retention.deleted_posts',
      'retention.moderation_records',
      'retention.removed_profile_items',
      // 시장 제안 기록 보존기간 (#77, ADR-0087's owner decision 2026-10-24 13).
      'retention.market_proposals',
      // 알림 보존기간 (#53, ADR-0157 53-7): registered with no value.
      'retention.notifications',
      // 방문 기록 보존기간 (#151, ADR-0170, 151-5): registered with no value.
      'retention.market_visits',
      // 만료 세션 보존기간 (#339, ADR-0181, 339-2): registered with no value, last.
      'retention.expired_sessions',
    ]);
    expect(RELEASE_SETTINGS.get('grant.start_coin')).toBe(START_COIN_SETTING);
    expect(RELEASE_SETTINGS.get('market.lead_close_gap')).toBe(LEAD_CLOSE_GAP_SETTING);
    expect(RELEASE_SETTINGS.get('market.dispute_window')).toBe(DISPUTE_WINDOW_SETTING);
    expect(RELEASE_SETTINGS.get('order.accepting')).toBe(ORDER_ACCEPTING_SETTING);
    expect(RELEASE_SETTINGS.get('order.rate_limit')).toBe(ORDER_RATE_LIMIT_SETTING);
    expect(RELEASE_SETTINGS.get('market_maker.concentration_top_n')).toBe(
      MARKET_MAKER_CONCENTRATION_TOP_N_SETTING,
    );
    expect(RELEASE_SETTINGS.get('order.price_protection_ticks')).toBe(
      PRICE_PROTECTION_TICKS_SETTING,
    );
    // The worker reads each period through the very object the registry holds.
    for (const definition of Object.values(RETENTION_PERIOD_SETTINGS)) {
      expect(RELEASE_SETTINGS.get(definition.key)).toBe(definition);
    }
    // And the re-grant reads its six the same way (@buddha/db `applyRegrant`).
    for (const definition of Object.values(REGRANT_SETTINGS)) {
      expect(RELEASE_SETTINGS.get(definition.key)).toBe(definition);
    }
    // And the price alerts their two (@buddha/db `readPriceAlertRule`, #146).
    expect(RELEASE_SETTINGS.get('price_alert.threshold_pp')).toBe(PRICE_ALERT_THRESHOLD_SETTING);
    expect(RELEASE_SETTINGS.get('price_alert.interval_hours')).toBe(PRICE_ALERT_INTERVAL_SETTING);
    expect(Object.values(PRICE_ALERT_SETTINGS)).toEqual([
      PRICE_ALERT_THRESHOLD_SETTING,
      PRICE_ALERT_INTERVAL_SETTING,
    ]);
  });

  it('gives every item a launch value its schema takes, except the order intake', () => {
    expect(
      Object.fromEntries([...RELEASE_SETTINGS.values()].map((d) => [d.key, d.launch])),
    ).toEqual({
      'grant.start_coin': 1_000,
      'grant.regrant_threshold_coin': 100,
      'grant.regrant_amount_coin': 500,
      'grant.regrant_wait_hours': 72,
      'grant.regrant_period_days': 30,
      'grant.regrant_period_limit': 2,
      'grant.regrant_total_cap_coin': 2_000,
      'market.lead_close_gap': 60,
      'market.dispute_window': 1_440,
      // Opened by an action of its own, last (docs/LAUNCH-CHECKLIST.md).
      'order.accepting': undefined,
      'reconciliation.auto_pause': true,
      'admin_alert.outbound': true,
      'order.rate_limit': 20,
      'order.price_protection_ticks': 5,
      'market_maker.default_budget_coin': '40000',
      'market_maker.default_max_loss_coin': '10000',
      'market_maker.default_b': 200,
      'market_maker.default_quantity': 20,
      'market_maker.default_safety_ticks': 1,
      'market_maker.default_supply_increase_cap': 20,
      'market_maker.default_supply_decrease_cap': 100,
      'market_maker.default_trial_cap': 5,
      'market_maker.max_funded_markets': 1,
      'market_maker.max_allocated_coin': 120_000,
      'market_maker.max_reserved_loss_coin': 30_000,
      'market_maker.loss_budget_coin': 30_000,
      'market_maker.protection_window_seconds': 60,
      'market_maker.protection_min_qty': 30,
      'market_maker.protection_bias_bp': 8_000,
      'market_maker.protection_loss_coin': 3_500,
      'market_maker.protection_hold_seconds': 3,
      'market_maker.trial_window_seconds': 60,
      'market_maker.trial_min_qty': 10,
      'market_maker.trial_bias_bp': 4_000,
      'market_maker.reduce_at_bp': 7_000,
      'market_maker.halt_at_bp': 9_000,
      'market_maker.reduce_ratio_bp': 5_000,
      'market_maker.concentration_top_n': 5,
      'realtime.bot_order_ttl_seconds': 10,
      'realtime.bot_order_renew_seconds': 5,
      'realtime.recalc_batch_ms': 250,
      'trading_anomaly.pair_min_fills': 2,
      'trading_anomaly.pair_window_seconds': 604_800,
      'trading_anomaly.pair_lookback_seconds': 604_800,
      'trading_anomaly.round_trip_min_pairs': 2,
      'trading_anomaly.round_trip_window_seconds': 600,
      'trading_anomaly.round_trip_lookback_seconds': 604_800,
      'price_alert.threshold_pp': 10,
      'price_alert.interval_hours': 24,
      'claude.enabled': true,
      'claude.model': 'claude-opus-5-5',
      'claude.daily_usd': 5,
      'claude.monthly_usd': 150,
      'claude.daily_draft_limit': 10,
      'retention.consent_records': 1_095,
      'retention.phone_verification_records': 30,
      'retention.deleted_posts': 90,
      'retention.moderation_records': 90,
      'retention.removed_profile_items': 90,
      'retention.market_proposals': 30,
      'retention.notifications': 30,
      'retention.market_visits': 84,
      'retention.expired_sessions': 30,
    });
    // The privacy policy states the same periods.
    for (const period of RETENTION_PERIODS) {
      expect(RETENTION_PERIOD_SETTINGS[period].launch, period).toBe(POLICY_RETENTION_DAYS[period]);
    }
  });

  it('starts only the five Claude items with the launch value in force, all within the monthly cap (#432)', () => {
    const inForce = [...RELEASE_SETTINGS.values()].filter((d) => d.inForceUnset);
    expect(inForce).toEqual([
      ...Object.values(CLAUDE_GENERATION_SETTINGS),
      CLAUDE_DAILY_DRAFT_LIMIT,
    ]);
    const { dailyUsd, monthlyUsd } = CLAUDE_GENERATION_SETTINGS;
    expect(dailyUsd.launch! * 30).toBe(monthlyUsd.launch);
    for (const definition of RELEASE_SETTINGS.values()) {
      const { key } = definition;
      expect(readReleaseSetting(RELEASE_SETTINGS, definition, undefined), key).toEqual(
        inForce.includes(definition)
          ? { key, status: 'approved', value: definition.launch }
          : { key, status: 'undecided', value: null },
      );
    }
  });

  it('registers the Claude switch, model and budgets (#432)', () => {
    for (const definition of Object.values(CLAUDE_GENERATION_SETTINGS)) {
      expect(RELEASE_SETTINGS.get(definition.key)).toBe(definition);
    }
    const { enabled, model } = CLAUDE_GENERATION_SETTINGS;
    for (const value of [true, false]) expect(enabled.schema.parse(value)).toBe(value);
    for (const value of ['true', 0, 1]) expect(enabled.schema.safeParse(value).success).toBe(false);
    for (const value of ['claude-haiku-5-5', 'claude-opus-5-5']) {
      expect(model.schema.parse(value)).toBe(value);
    }
    expect(model.schema.safeParse('claude-sonnet-5-5').success).toBe(false);
  });

  it('registers a separate count for general issue drafts (#441)', () => {
    const limit = CLAUDE_DAILY_DRAFT_LIMIT;
    expect(RELEASE_SETTINGS.get('claude.daily_draft_limit')).toBe(limit);
    expect(Object.values(CLAUDE_GENERATION_SETTINGS)).not.toContain(limit);
    expect(releaseSettingValueJsonSchema(limit)).toMatchObject({
      type: 'integer',
      minimum: 1,
      maximum: INT4_MAX,
    });
    for (const value of [1, 10, INT4_MAX]) expect(limit.schema.parse(value)).toBe(value);
    for (const value of ['10', true, null, 0, -1, 1.5, INT4_MAX + 1, Infinity, NaN]) {
      expect(limit.schema.safeParse(value).success).toBe(false);
    }
  });

  it('accepts positive whole cents in USD for both Claude budgets (#432)', () => {
    const { dailyUsd, monthlyUsd } = CLAUDE_GENERATION_SETTINGS;
    for (const definition of [dailyUsd, monthlyUsd]) {
      expect(releaseSettingValueJsonSchema(definition)).toMatchObject({
        type: 'number',
        minimum: 0.01,
        maximum: 1_000_000_000,
        multipleOf: 0.01,
      });
      for (const value of [0.01, 0.29, 1.15, 12, 999_999_999.99, 1_000_000_000]) {
        expect(definition.schema.parse(value)).toBe(value);
        const cents = Math.round(value * 100);
        expect(Number.isSafeInteger(cents)).toBe(true);
        expect(cents / 100).toBe(value);
      }
      for (const value of ['1', true, 0, -1, 0.001, 1.001, 1_000_000_000.01, Infinity, NaN]) {
        expect(definition.schema.safeParse(value).success).toBe(false);
      }
    }
  });

  it('allows a reviewed increase beyond the launch loss budget (#415)', () => {
    const budget = MARKET_MAKER_LOSS_BUDGET_COIN_SETTING;
    for (const value of [30_000, 30_001]) {
      expect(readReleaseSetting(RELEASE_SETTINGS, budget, { status: 'test', value }).value).toBe(
        value,
      );
    }
    expect(budget.description).toContain('자동 재개하지 않는다');
  });

  it.each([
    ['market_maker.max_funded_markets', MARKET_MAKER_MAX_FUNDED_MARKETS_SETTING, 3],
    ['market_maker.max_allocated_coin', MARKET_MAKER_MAX_ALLOCATED_COIN_SETTING, 120_000],
    ['market_maker.max_reserved_loss_coin', MARKET_MAKER_MAX_RESERVED_LOSS_COIN_SETTING, 30_000],
    [
      'market_maker.loss_budget_coin',
      MARKET_MAKER_LOSS_BUDGET_COIN_SETTING,
      Number.MAX_SAFE_INTEGER,
    ],
    [
      'market_maker.protection_window_seconds',
      MARKET_MAKER_PROTECTION_SETTINGS.windowSeconds,
      INT4_MAX,
    ],
    ['market_maker.protection_min_qty', MARKET_MAKER_PROTECTION_SETTINGS.minQty, INT4_MAX],
    ['market_maker.protection_bias_bp', MARKET_MAKER_PROTECTION_SETTINGS.biasBp, 10_000],
    [
      'market_maker.protection_loss_coin',
      MARKET_MAKER_PROTECTION_SETTINGS.lossCoin,
      Number.MAX_SAFE_INTEGER,
    ],
    [
      'market_maker.protection_hold_seconds',
      MARKET_MAKER_PROTECTION_SETTINGS.holdSeconds,
      INT4_MAX,
    ],
    [
      'market_maker.trial_window_seconds',
      MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS.windowSeconds,
      INT4_MAX,
    ],
    ['market_maker.trial_min_qty', MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS.minQty, INT4_MAX],
    ['market_maker.trial_bias_bp', MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS.biasBp, 10_000],
  ] as const)(
    'registers %s as an independent, initially undecided limit or threshold (#413–#415, #419, #421)',
    (key, definition, maximum) => {
      const minimum = key === 'market_maker.trial_bias_bp' ? 0 : 1;
      expect(RELEASE_SETTINGS.get(key)).toBe(definition);
      expect(releaseSettingValueJsonSchema(definition)).toMatchObject({
        type: 'integer',
        minimum,
        maximum,
      });
      expect(readReleaseSetting(RELEASE_SETTINGS, definition, undefined)).toEqual({
        key,
        status: 'undecided',
        value: null,
      });
      for (const status of ['proposal', 'test', 'approved'] as const) {
        for (const value of [minimum, maximum]) {
          expect(readReleaseSetting(RELEASE_SETTINGS, definition, { status, value })).toEqual({
            key,
            status,
            value,
          });
        }
      }
      for (const value of [minimum - 1, 1.5, '1', true, null, maximum + 1, Infinity, NaN])
        expect(definition.schema.safeParse(value).success).toBe(false);
    },
  );

  it.each([BOT_ORDER_RENEW_SECONDS_SETTING, RECALC_BATCH_MS_SETTING])(
    'keeps $key undecided until explicitly configured and accepts positive whole units (#425)',
    (definition) => {
      expect(readReleaseSetting(RELEASE_SETTINGS, definition, undefined)).toMatchObject({
        status: 'undecided',
        value: null,
      });
      for (const value of [1, 5, 250, 2_147_483_647])
        expect(definition.schema.safeParse(value).success).toBe(true);
      for (const value of [-1, 0, 1.5, '5', null, 2_147_483_648])
        expect(definition.schema.safeParse(value).success).toBe(false);
    },
  );

  it('takes whole seconds for bot order expiry with no implicit ten-second default (#424)', () => {
    const definition = BOT_ORDER_TTL_SECONDS_SETTING;
    expect(RELEASE_SETTINGS.get('realtime.bot_order_ttl_seconds')).toBe(definition);
    expect(definition).toMatchObject({ label: '봇 주문 유효기간', unit: '초' });
    expect(readReleaseSetting(RELEASE_SETTINGS, definition, undefined)).toEqual({
      key: definition.key,
      status: 'undecided',
      value: null,
    });
    for (const value of [1, 10, 2_147_483_647])
      expect(definition.schema.safeParse(value).success, String(value)).toBe(true);
    for (const value of [-1, 0, 1.5, '10', null, 2_147_483_648])
      expect(definition.schema.safeParse(value).success, String(value)).toBe(false);
  });

  it('takes the price alerts’ threshold in whole %p, 1 to 98, and the re-alert interval in whole hours, 1 to 24 (#146, 146-4, 146-13)', () => {
    expect(PRICE_ALERT_THRESHOLD_SETTING).toMatchObject({
      key: 'price_alert.threshold_pp',
      label: '가격 변동 알림 임계값',
      unit: '%p',
    });
    expect(PRICE_ALERT_INTERVAL_SETTING).toMatchObject({
      key: 'price_alert.interval_hours',
      label: '가격 변동 알림 재알림 간격',
      unit: '시간',
    });
    const accepts = (definition: { schema: z.ZodType }, value: unknown) =>
      definition.schema.safeParse(value).success;
    // 98: the largest change between two prices of 1..99; 24: the shortest notification retention
    // (one day) the interval is counted inside (146-13).
    expect([PRICE_ALERT_THRESHOLD_MIN_PP, PRICE_ALERT_THRESHOLD_MAX_PP]).toEqual([1, 98]);
    expect([PRICE_ALERT_INTERVAL_MIN_HOURS, PRICE_ALERT_INTERVAL_MAX_HOURS]).toEqual([1, 24]);
    for (const value of [1, 5, 98]) {
      expect(accepts(PRICE_ALERT_THRESHOLD_SETTING, value), String(value)).toBe(true);
    }
    for (const value of [0, -1, 99, 1.5, '5', null]) {
      expect(accepts(PRICE_ALERT_THRESHOLD_SETTING, value), String(value)).toBe(false);
    }
    for (const value of [1, 6, 24]) {
      expect(accepts(PRICE_ALERT_INTERVAL_SETTING, value), String(value)).toBe(true);
    }
    for (const value of [0, -1, 25, 1.5, '5', null]) {
      expect(accepts(PRICE_ALERT_INTERVAL_SETTING, value), String(value)).toBe(false);
    }
    for (const definition of Object.values(PRICE_ALERT_SETTINGS)) {
      expect(readReleaseSetting(RELEASE_SETTINGS, definition, undefined)).toEqual({
        key: definition.key,
        status: 'undecided',
        value: null,
      });
      expect(definition.description).toContain('두 값이 모두 승인됨일 때만 알리고');
      expect(definition.description).toContain('#146');
      // A price is never worded as a probability (146-5).
      expect(definition.description).not.toMatch(/확률|가능성|예측|급등/);
    }
    expect(PRICE_ALERT_THRESHOLD_SETTING.description).toContain('위아래 같은 값');
    expect(PRICE_ALERT_THRESHOLD_SETTING.description).toContain(
      '24시간 전까지 체결이 없으면 알리지 않는다',
    );
    expect(PRICE_ALERT_INTERVAL_SETTING.description).toContain('회원별 하루 상한은 없다');
  });

  it('takes the six re-grant numbers as bounded integers, each undecided until entered (#74)', () => {
    // ADR-0155 (owner answers 2026-11-21 1·5·6·12): a bound against a typo, not a decided value.
    const bounds = {
      thresholdCoin: ['Coin', 0, START_GRANT_MAX_COIN],
      amountCoin: ['Coin', 1, START_GRANT_MAX_COIN],
      waitHours: ['시간', 0, REGRANT_WAIT_MAX_HOURS],
      periodDays: ['일', 1, REGRANT_PERIOD_MAX_DAYS],
      periodLimit: ['회', 1, REGRANT_PERIOD_LIMIT_MAX],
      totalCapCoin: ['Coin', 1, REGRANT_TOTAL_CAP_MAX_COIN],
    } as const;
    expect(Object.keys(REGRANT_SETTINGS)).toEqual(Object.keys(bounds));
    for (const [name, [unit, min, max]] of Object.entries(bounds)) {
      const definition = REGRANT_SETTINGS[name as keyof typeof bounds];
      const accepts = (value: unknown) => definition.schema.safeParse(value).success;
      expect(definition.key, name).toMatch(/^grant\.regrant_/);
      expect(definition.label, name).toMatch(/^재지급 /);
      expect(definition.unit, name).toBe(unit);
      // Every description says that one undecided value closes the re-grant (준비 중).
      expect(definition.description, name).toContain('하나라도 미정이면 재지급을 받지 않는다');
      expect([accepts(min), accepts(max)], name).toEqual([true, true]);
      for (const value of [min - 1, max + 1, 1.5, String(max)]) {
        expect(accepts(value), `${name} ${String(value)}`).toBe(false);
      }
      expect(readReleaseSetting(RELEASE_SETTINGS, definition, undefined)).toEqual({
        key: definition.key,
        status: 'undecided',
        value: null,
      });
      expect(
        readReleaseSetting(RELEASE_SETTINGS, definition, { status: 'test', value: max }),
      ).toEqual({ key: definition.key, status: 'test', value: max });
    }
  });

  it('starts all five liquidity suggestions undecided and validates explicit values without numeric Coin rounding', () => {
    const defs = MARKET_LIQUIDITY_DEFAULT_SETTINGS;
    for (const definition of Object.values(defs)) {
      expect(
        readReleaseSetting<ReleaseSettingValue>(RELEASE_SETTINGS, definition, undefined),
      ).toEqual({ key: definition.key, status: 'undecided', value: null });
    }
    for (const definition of [defs.budgetCoin, defs.maxLossCoin]) {
      expect(definition.schema.parse('999999999999999')).toBe('999999999999999');
      for (const value of [0, 100, '0', '-1', '1.5', '1e3', '9223372036854775808']) {
        expect(definition.schema.safeParse(value).success).toBe(false);
      }
      for (const status of ['proposal', 'test', 'approved'] as const) {
        expect(
          readReleaseSetting(RELEASE_SETTINGS, definition, { status, value: '100' }),
        ).toMatchObject({ status, value: '100' });
      }
    }
    for (const value of [1e-100, 0.5, 1e100]) expect(defs.b.schema.parse(value)).toBe(value);
    for (const value of [0, -1, Number.MIN_VALUE, Number.MAX_VALUE, Infinity])
      expect(defs.b.schema.safeParse(value).success).toBe(false);
    expect(defs.safetyTicks.schema.parse(0)).toBe(0);
    expect(defs.quantity.schema.parse(1_000_000)).toBe(1_000_000);
    expect(defs.quantity.schema.safeParse(1_000_001).success).toBe(false);
    for (const definition of [defs.quantity, defs.safetyTicks]) {
      for (const value of [-1, 1.5, '2', Number.MAX_SAFE_INTEGER + 1])
        expect(definition.schema.safeParse(value).success).toBe(false);
    }
  });

  it('takes a retention period in whole days, 1 to RETENTION_PERIOD_MAX_DAYS (#184)', () => {
    expect(Object.keys(RETENTION_PERIOD_SETTINGS)).toEqual([...RETENTION_PERIODS]);
    for (const definition of Object.values(RETENTION_PERIOD_SETTINGS)) {
      const accepts = (value: unknown) => definition.schema.safeParse(value).success;
      expect(definition.unit, definition.key).toBe('일');
      expect(definition.label, definition.key).toMatch(/보존기간$/);
      // Every description says only an approved value deletes (ADR-0069 decision 7).
      expect(definition.description, definition.key).toContain('승인됨일 때만 지우고');
      expect(accepts(1)).toBe(true);
      expect(accepts(365)).toBe(true);
      expect(accepts(RETENTION_PERIOD_MAX_DAYS)).toBe(true);
      for (const value of [0, -1, 1.5, '30', RETENTION_PERIOD_MAX_DAYS + 1]) {
        expect(accepts(value), `${definition.key} ${String(value)}`).toBe(false);
      }
      expect(
        readReleaseSetting(RELEASE_SETTINGS, definition, { status: 'approved', value: 30 }),
      ).toEqual({
        key: definition.key,
        status: 'approved',
        value: 30,
      });
    }
  });

  it('names, where the owner approves the 신고·제재 period, every action the worker deletes under it (#184)', () => {
    // The worker's moderation_actions step takes every type of action on a withdrawn member, the
    // profile actions among them; the screen the owner approves the period on lists them all.
    const { description } = RETENTION_PERIOD_SETTINGS.moderation_records;
    for (const action of [
      '경고',
      '숨김',
      '닉네임 강제 변경',
      '소개 비우기',
      '프로필 이미지 삭제',
      '작성 제한',
      '계정 제한',
    ]) {
      expect(description, action).toContain(action);
    }
  });

  it('tells the owner, where the periods are approved, what the answers of 2026-10-24 and 2026-10-24 (2차) changed (#184)', () => {
    const { moderation_records: moderation, deleted_posts: deleted } = RETENTION_PERIOD_SETTINGS;
    // 1: the reports a withdrawn member received go too; 3: a hidden item is emptied, kept hidden.
    expect(moderation.description).toContain('탈퇴한 회원이 받은 신고와 조치');
    expect(moderation.description).toContain('숨긴 채로 남은 것은 지운 원문처럼 내용을 비우고');
    // 4: what a pending report is about waits for its processing.
    expect(deleted.description).toContain(
      '처리 중인 신고가 있는 글·댓글의 것은 신고가 처리될 때까지',
    );
    // (2차) 2: the hidden item's edit history goes with its content, under the 신고·제재 period —
    // and the edit history's own item says so too, whatever its own status and value: the rule at
    // its end (only an approved value deletes) does not hold it back.
    expect(moderation.description).toContain(
      '그 수정 이력(이전 내용과 그것만 쓰던 이미지)과 숨김 조치도 함께 지운다',
    );
    expect(deleted.description).toContain(
      "숨긴 채로 남은 것의 수정 이력은 이 항목의 상태·값과 상관없이 그 내용을 비울 때('신고·제재 기록 보존기간') 함께 지운다",
    );
    expect(deleted.description).not.toContain('이 기간 전이라도');
    // 13: #187's repeated-link review list, from the later of the flag and its '확인함' mark —
    // whoever wrote the items — while the mark's record keeps the link.
    expect(moderation.description).toContain(
      "반복 링크 검토 목록의 항목은 작성자의 탈퇴와 상관없이 탐지된 시각과 '확인함'으로 표시된 시각 가운데 늦은 쪽부터",
    );
    expect(moderation.description).toContain("('확인함' 운영 기록과 그 주소는 남는다)");
    // #175 (ADR-0087 (6), ADR-0069 #57-18): a withdrawn account's 판정 이의, once decided or
    // retracted, emptied in place from the later of the two instants; a pending one is kept, and
    // an accepted one awaiting its correction counts as under review (the worker keeps it).
    // #176 (ADR-0105): one closed by a correction (정정으로 종결) too, from its closing.
    expect(moderation.description).toContain(
      '탈퇴한 계정이 낸 판정 이의(#175)는 기각·수용되거나 철회된 것과 정정으로 종결된 것(#176)의 근거 링크와 사유를',
    );
    expect(moderation.description).toContain('탈퇴 시각과 처리·철회·종결 시각 가운데 늦은 쪽부터');
    expect(moderation.description).toContain('(이의 건수와 처리 상태는 남는다)');
    expect(moderation.description).toContain(
      '검토 중이거나 수용해 정정을 기다리는 판정 이의는 지우지 않는다',
    );
    // 14: a kind that failed is recorded as such.
    for (const definition of Object.values(RETENTION_PERIOD_SETTINGS)) {
      expect(definition.description, definition.key).toContain(
        '오류로 끝내지 못한 종류는 실패로 남긴다',
      );
    }
  });

  it('names the market proposals’ period as the owner set it: a withdrawn account’s, once processed (#77, ADR-0087’s owner decision 2026-10-24 13)', () => {
    const definition = RETENTION_PERIOD_SETTINGS.market_proposals;
    expect(definition).toBe(MARKET_PROPOSALS_RETENTION_SETTING);
    expect(definition).toMatchObject({
      key: 'retention.market_proposals',
      label: '시장 제안 기록 보존기간',
      unit: '일',
    });
    // From the later of the withdrawal and the processing's end (ADR-0069 decision 7), never while
    // the operators have it to review, and never a live account's.
    expect(definition.description).toContain('탈퇴한 계정의 시장 제안');
    expect(definition.description).toContain('탈퇴 시각과 처리가 끝난 시각');
    expect(definition.description).toContain('늦은 쪽부터');
    expect(definition.description).toContain('처리를 기다리는 제안(접수·검토)');
    expect(definition.description).toContain('탈퇴하지 않은 계정의 제안은 지우지 않는다');
  });

  it('names the notifications’ period as the owner set it: from the 발생 시각, read or not (#53, ADR-0157 53-7, 53-10)', () => {
    const definition = RETENTION_PERIOD_SETTINGS.notifications;
    expect(definition).toBe(NOTIFICATIONS_RETENTION_SETTING);
    expect(definition).toMatchObject({
      key: 'retention.notifications',
      label: '알림 보존기간',
      unit: '일',
    });
    expect(RELEASE_SETTINGS.get('retention.notifications')).toBe(definition);
    // Counted from the 발생 시각 — a merged one's latest event — whether read or not, and a
    // closed account's go whole at its closure.
    expect(definition.description).toContain('알림함의 알림(유형·내용·대상·읽음 여부·발생 시각)');
    expect(definition.description).toContain(
      '발생 시각(묶인 알림은 묶인 사건 가운데 가장 늦은 시각)부터',
    );
    expect(definition.description).toContain('읽음 여부와 상관없이 지운다(#53)');
    expect(definition.description).toContain('탈퇴한 계정의 알림은 탈퇴할 때 모두 지운다');
    expect(definition.description).toContain('상태가 승인됨일 때만 지우고');
    expect(definition.schema.safeParse(30).success).toBe(true);
    expect(definition.schema.safeParse(0).success).toBe(false);
  });

  it('names the visit records’ period as the owner set it: every account’s, from the visit date, kept past a closure (#151, ADR-0170, 151-5)', () => {
    const definition = RETENTION_PERIOD_SETTINGS.market_visits;
    expect(definition).toBe(MARKET_VISITS_RETENTION_SETTING);
    expect(definition).toMatchObject({
      key: 'retention.market_visits',
      label: '방문 기록 보존기간',
      unit: '일',
    });
    expect(RELEASE_SETTINGS.get('retention.market_visits')).toBe(definition);
    expect([...RELEASE_SETTINGS.keys()].at(-2)).toBe('retention.market_visits');
    // Every account's rows, counted from 00:00 KST of the Korean date of the visit (ADR-0167 결정
    // 8의 8), and a closure deletes none (151-5).
    expect(definition.description).toContain(
      '모든 계정의 시장 상세 방문 기록(계정·시장·한국 날짜, #151)을',
    );
    expect(definition.description).toContain(
      '조회한 한국 날짜의 0시(KST)부터 이 기간이 지나면 지운다',
    );
    expect(definition.description).toContain(
      '탈퇴한 계정의 기록도 탈퇴로 지우지 않고 이 기간까지 둔다',
    );
    expect(definition.description).toContain('상태가 승인됨일 때만 지우고');
    for (const value of [1, 83, 84, RETENTION_PERIOD_MAX_DAYS]) {
      expect(definition.schema.safeParse(value).success, String(value)).toBe(true);
    }
    for (const value of [0, -1, 1.5, '30', RETENTION_PERIOD_MAX_DAYS + 1, null]) {
      expect(definition.schema.safeParse(value).success, String(value)).toBe(false);
    }
  });

  it('names the expired sessions’ period as the owner set it: every account’s sessions, from their expiry, kept with the retention items (#339, ADR-0181, 339-1)', () => {
    const definition = RETENTION_PERIOD_SETTINGS.expired_sessions;
    expect(definition).toBe(EXPIRED_SESSIONS_RETENTION_SETTING);
    expect(definition).toMatchObject({
      key: 'retention.expired_sessions',
      label: '만료 세션 보존기간',
      unit: '일',
    });
    expect(RELEASE_SETTINGS.get('retention.expired_sessions')).toBe(definition);
    expect([...RELEASE_SETTINGS.keys()].at(-1)).toBe('retention.expired_sessions');
    // Counted from the session's expiry (339-1); a sign-out and a closure delete at once.
    expect(definition.description).toContain(
      '모든 계정의 로그인 세션(접속 주소·브라우저)을 만료 시각부터 이 기간이 지나면 지운다(#339)',
    );
    expect(definition.description).toContain(
      '로그아웃한 세션과 탈퇴한 계정의 세션은 그때 바로 지운다',
    );
    expect(definition.description).toContain('상태가 승인됨일 때만 지우고');
    for (const value of [1, 30, RETENTION_PERIOD_MAX_DAYS]) {
      expect(definition.schema.safeParse(value).success, String(value)).toBe(true);
    }
    for (const value of [0, -1, 1.5, '30', RETENTION_PERIOD_MAX_DAYS + 1, null]) {
      expect(definition.schema.safeParse(value).success, String(value)).toBe(false);
    }
  });

  it('takes a whole Coin amount for the start grant, up to START_GRANT_MAX_COIN (#70)', () => {
    const accepts = (value: unknown) => START_COIN_SETTING.schema.safeParse(value).success;
    expect(START_COIN_SETTING).toMatchObject({ label: '시작 지급액', unit: 'Coin' });
    expect(accepts(1)).toBe(true);
    expect(accepts(10_000)).toBe(true);
    expect(accepts(START_GRANT_MAX_COIN)).toBe(true);
    // No zero (no grant is not a grant of nothing: leave it undecided), no fraction, no string,
    // nothing above the bound.
    for (const value of [0, -1, 10.5, '10000', START_GRANT_MAX_COIN + 1]) {
      expect(accepts(value), String(value)).toBe(false);
    }
    // Read back as stored: a number in, the same number out.
    expect(
      readReleaseSetting(RELEASE_SETTINGS, START_COIN_SETTING, { status: 'test', value: 5_000 }),
    ).toEqual({ key: 'grant.start_coin', status: 'test', value: 5_000 });
    expect(readReleaseSetting(RELEASE_SETTINGS, START_COIN_SETTING, undefined)).toEqual({
      key: 'grant.start_coin',
      status: 'undecided',
      value: null,
    });
  });

  it('takes the lead-close gap in whole minutes, 0 to a week (#22, ADR-0098)', () => {
    const accepts = (value: unknown) => LEAD_CLOSE_GAP_SETTING.schema.safeParse(value).success;
    expect(LEAD_CLOSE_GAP_SETTING).toMatchObject({ label: '선행 마감 최소 간격', unit: '분' });
    // 0 is a close at or before the announcement; the design proposal is 60 (#172 item 13).
    for (const value of [0, 60, LEAD_CLOSE_GAP_MAX_MINUTES]) expect(accepts(value)).toBe(true);
    expect(LEAD_CLOSE_GAP_MAX_MINUTES).toBe(7 * 24 * 60);
    for (const value of [-1, 0.5, '60', LEAD_CLOSE_GAP_MAX_MINUTES + 1, null]) {
      expect(accepts(value), String(value)).toBe(false);
    }
    expect(
      readReleaseSetting(RELEASE_SETTINGS, LEAD_CLOSE_GAP_SETTING, {
        status: 'proposal',
        value: 60,
      }),
    ).toEqual({ key: 'market.lead_close_gap', status: 'proposal', value: 60 });
    expect(readReleaseSetting(RELEASE_SETTINGS, LEAD_CLOSE_GAP_SETTING, undefined)).toEqual({
      key: 'market.lead_close_gap',
      status: 'undecided',
      value: null,
    });
    // Where the owner enters it, it says what an undecided gap does and that no draft is refused.
    const { description } = LEAD_CLOSE_GAP_SETTING;
    expect(description).toContain('출시 값 60분');
    expect(description).toContain(
      '미정이면 발표 예정 시각이 있는 시장은 선행 마감을 통과하지 못해 검수 제출할 수 없다',
    );
    expect(description).toContain('초안을 만들거나 고칠 때는 거절하지 않는다');
    expect(description).toContain('시장은 검수 제출할 때 읽은 값을 저장해');
    // Only a submission stores the gap: the open neither checks nor stores it (#21, ADR-0100).
    expect(description).not.toContain('열 수 없다');
    // The reading is what the time rules take: undecided is null, which a market with an
    // announcement cannot pass.
    const times = {
      scheduledOpenAt: null,
      closeAt: '2026-11-26T14:59:59.000Z',
      scheduledAnnouncementAt: '2026-11-27T01:00:00.000Z',
      scheduledJudgementAt: null,
      judgementTimeZone: null,
      eventDeadline: null,
    };
    const undecided = readReleaseSetting(RELEASE_SETTINGS, LEAD_CLOSE_GAP_SETTING, undefined);
    expect(timeRuleViolations(times, undecided.value).map(({ rule }) => rule)).toEqual([
      'leadClose',
    ]);
    expect(timeRuleViolations(times, 60)).toEqual([]);
  });

  it('takes the dispute window in whole minutes, a minute to a week (#152, #173 item 5)', () => {
    const accepts = (value: unknown) => DISPUTE_WINDOW_SETTING.schema.safeParse(value).success;
    expect(DISPUTE_WINDOW_SETTING).toMatchObject({ label: '이의 기간', unit: '분' });
    // The approved design proposal is 1,440 (24 hours); 1 is the shortest, which e2e uses.
    for (const value of [DISPUTE_WINDOW_MIN_MINUTES, 1_440, DISPUTE_WINDOW_MAX_MINUTES]) {
      expect(accepts(value), String(value)).toBe(true);
    }
    expect([DISPUTE_WINDOW_MIN_MINUTES, DISPUTE_WINDOW_MAX_MINUTES]).toEqual([1, 7 * 24 * 60]);
    // No zero: a result is never confirmed at its publication.
    for (const value of [0, -1, 1.5, '1440', DISPUTE_WINDOW_MAX_MINUTES + 1, null]) {
      expect(accepts(value), String(value)).toBe(false);
    }
    expect(
      readReleaseSetting(RELEASE_SETTINGS, DISPUTE_WINDOW_SETTING, {
        status: 'approved',
        value: 1_440,
      }),
    ).toEqual({ key: 'market.dispute_window', status: 'approved', value: 1_440 });
    expect(readReleaseSetting(RELEASE_SETTINGS, DISPUTE_WINDOW_SETTING, undefined)).toEqual({
      key: 'market.dispute_window',
      status: 'undecided',
      value: null,
    });
    // Where the owner enters it, it says what the value fixes and what an undecided one does.
    const { description } = DISPUTE_WINDOW_SETTING;
    expect(description).toContain('출시 값 1,440분 = 24시간');
    expect(description).toContain('모든 시장에 같은 값이다');
    expect(description).toContain('승인할 때 이 값을 읽어 그 시장의 이의 기한을 고정하고');
    expect(description).toContain('이미 공개한 시장의 기한은 그대로다');
    expect(description).toContain('미정이면 첫 판정을 등록하거나 승인할 수 없어');
    // A correction (#176, ADR-0105; #173 item 5) reads no value: the first deadline's length.
    expect(description).toContain('판정을 정정하면(#176) 이 값을 다시 읽지 않고');
    expect(description).toContain('그 시장의 첫 기한과 같은 길이의 새 기한을 준다');
    expect(description).not.toMatch(/환불|원금/);
    // The deadline the reading fixes: the publication plus the window, to the millisecond.
    const publishedAt = new Date('2026-11-02T03:04:05.678Z');
    expect(disputeDeadlineOf(publishedAt, 1_440).toISOString()).toBe('2026-11-03T03:04:05.678Z');
  });

  it('registers automatic pauses as a strict boolean with no default (#423)', () => {
    const flag = RECONCILIATION_AUTO_PAUSE_SETTING;
    expect(RELEASE_SETTINGS.get('reconciliation.auto_pause')).toBe(flag);
    expect(readReleaseSetting(RELEASE_SETTINGS, flag, undefined)).toEqual({
      key: flag.key,
      status: 'undecided',
      value: null,
    });
    for (const value of [true, false])
      expect(readReleaseSetting(RELEASE_SETTINGS, flag, { status: 'test', value }).value).toBe(
        value,
      );
    for (const value of [0, 1, 'true', 'false', null])
      expect(flag.schema.safeParse(value).success).toBe(false);
  });

  it('opens order intake only on a value of true, whatever the status (#119, the first boolean item)', () => {
    const accepts = (value: unknown) => ORDER_ACCEPTING_SETTING.schema.safeParse(value).success;
    expect(ORDER_ACCEPTING_SETTING).toMatchObject({ label: '주문 접수', unit: null });
    expect([true, false].map(accepts)).toEqual([true, true]);
    for (const value of ['true', 1, 0, null, {}])
      expect(accepts(value), JSON.stringify(value)).toBe(false);
    const read = (stored: Parameters<typeof readReleaseSetting>[2]) =>
      readReleaseSetting(RELEASE_SETTINGS, ORDER_ACCEPTING_SETTING, stored);
    // Undecided (no row, or a row with no value) and false keep it closed; true opens it, a test
    // value as an approved one.
    expect(isOrderIntakeOpen(read(undefined))).toBe(false);
    expect(isOrderIntakeOpen(read({ status: 'undecided', value: null }))).toBe(false);
    expect(isOrderIntakeOpen(read({ status: 'approved', value: false }))).toBe(false);
    expect(isOrderIntakeOpen(read({ status: 'test', value: true }))).toBe(true);
    expect(isOrderIntakeOpen(read({ status: 'approved', value: true }))).toBe(true);
    expect(read({ status: 'approved', value: true })).toEqual({
      key: 'order.accepting',
      status: 'approved',
      value: true,
    });
    // A change to false is a change from undecided; a stored false is read back as false.
    expect(
      parseReleaseSettingChange(ORDER_ACCEPTING_SETTING, { status: 'approved', value: false }),
    ).toEqual({ success: true, state: { status: 'approved', value: false } });
    expect(isReleaseSettingUnchanged(undefined, { status: 'approved', value: false })).toBe(false);
    expect(releaseSettingValueJsonSchema(ORDER_ACCEPTING_SETTING)).toMatchObject({
      type: 'boolean',
    });
    const { description } = ORDER_ACCEPTING_SETTING;
    expect(description).toContain('미정이거나 거짓이면 새 주문을 운영 마켓메이커의 것까지');
    expect(description).toContain('주문 행 없이 거절');
    expect(description).toContain('첫 시장이 열린 것을 확인한 뒤 마지막에 연다.');
  });

  it('sends admin alerts only on a value of true, whatever the status', () => {
    const flag = ADMIN_ALERT_OUTBOUND_SETTING;
    expect(RELEASE_SETTINGS.get('admin_alert.outbound')).toBe(flag);
    expect(flag).toMatchObject({ label: '관리자 알림 발송', unit: null });
    for (const value of ['true', 1, 0, null])
      expect(flag.schema.safeParse(value).success, String(value)).toBe(false);
    expect(flag.description).toContain('긴급 알림은 문자, 정기 알림은 이메일이다');
    expect(flag.description).toContain('거짓이거나 미정이면 보내지 않고');
  });

  it('takes the order rate limit per account per minute, 1 to 1,000 (#119, #177 9항)', () => {
    const accepts = (value: unknown) => ORDER_RATE_LIMIT_SETTING.schema.safeParse(value).success;
    expect(ORDER_RATE_LIMIT_SETTING).toMatchObject({ label: '주문 속도 제한', unit: '회/분' });
    for (const value of [1, 20, 1_000]) expect(accepts(value), String(value)).toBe(true);
    for (const value of [0, -1, 1.5, '20', 1_001, null]) {
      expect(accepts(value), String(value)).toBe(false);
    }
    const { description } = ORDER_RATE_LIMIT_SETTING;
    expect(description).toContain('출시 값 20');
    expect(description).toContain('취소는 세지 않는다');
    expect(description).toContain('운영 마켓메이커는 세지 않는다');
    expect(description).toContain('미정이면 계정 제한 없이 접속 주소마다 1분 100회 제한만');
  });

  it('takes the price-protection width default in ticks, 1 to 98 (#119, #177 2항)', () => {
    const accepts = (value: unknown) =>
      PRICE_PROTECTION_TICKS_SETTING.schema.safeParse(value).success;
    expect(PRICE_PROTECTION_TICKS_SETTING).toMatchObject({
      key: 'order.price_protection_ticks',
      label: '가격 보호 폭 표준값',
      unit: '틱',
    });
    for (const value of [1, 5, 98]) expect(accepts(value), String(value)).toBe(true);
    for (const value of [0, -1, 1.5, '5', 99, null]) {
      expect(accepts(value), String(value)).toBe(false);
    }
    const { description } = PRICE_PROTECTION_TICKS_SETTING;
    expect(description).toContain('출시 값 5');
    expect(description).toContain('시장을 만들 때 이 값을 시장에 복사하고');
    expect(description).toContain('검수부터 그 시장의 값이 잠긴다');
    expect(description).toContain('미정이면 값이 없는 시장을 검수 제출할 수 없다');
  });

  it('labels every status, and only proposal and test are distinct from approved', () => {
    expect(RELEASE_SETTING_STATUSES).toEqual(['undecided', 'proposal', 'test', 'approved']);
    expect(RELEASE_SETTING_STATUS_LABELS).toEqual({
      undecided: '미정',
      proposal: '설계 제안',
      test: '시험값',
      approved: '승인됨',
    });
  });

  it('keeps registration order and refuses a duplicate or malformed key', () => {
    const registry = defineReleaseSettings([window, hours]);
    expect([...registry.keys()]).toEqual(['test.window', 'test.period_hours']);
    expect(registry.get('test.period_hours')).toBe(hours);

    expect(() => defineReleaseSettings([hours, { ...hours }])).toThrow(/registered twice/);
    for (const key of ['Test.hours', 'test..hours', '1st', 'test-hours', 'test.', 'a'.repeat(65)]) {
      expect(() => defineReleaseSetting({ ...hours, key })).toThrow(/must match/);
    }
    expect(() => defineReleaseSetting({ ...hours, label: ' ' })).toThrow(/label/);
    expect(() => defineReleaseSetting({ ...hours, description: '' })).toThrow(/description/);
    expect(() => defineReleaseSetting({ ...hours, unit: '' })).toThrow(/unit/);
    // A launch value is used without a check of its own, so a bad one never registers.
    for (const launch of [0, 1.5, '24', null, false]) {
      const definition = { ...hours, launch } as unknown as typeof hours;
      expect(() => defineReleaseSetting(definition)).toThrow(/launch value/);
      expect(() => defineReleaseSettings([definition])).toThrow(/launch value/);
    }
    expect(() => defineReleaseSetting({ ...hours, inForceUnset: true })).toThrow(
      /no launch value to have in force/,
    );
  });

  it('records an independent trial contract limit without a fallback (#420)', () => {
    const def = MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING;
    expect(readReleaseSetting(RELEASE_SETTINGS, def, undefined)).toMatchObject({
      status: 'undecided',
      value: null,
    });
    for (const value of [1, 5, 1_000_000]) expect(def.schema.parse(value)).toBe(value);
    for (const value of [null, '5', true, 0, -1, 2.5, 1_000_001])
      expect(def.schema.safeParse(value).success).toBe(false);
  });

  it('lists every value a bot needs before it starts', () => {
    const required = Object.values(MARKET_MAKER_REQUIRED_SETTINGS);
    expect(required.map((definition) => definition.key)).toEqual([
      'market_maker.reduce_at_bp',
      'market_maker.halt_at_bp',
      'market_maker.reduce_ratio_bp',
      'realtime.bot_order_ttl_seconds',
      'realtime.bot_order_renew_seconds',
      'realtime.recalc_batch_ms',
      'market_maker.max_funded_markets',
      'market_maker.max_allocated_coin',
      'market_maker.max_reserved_loss_coin',
      'market_maker.loss_budget_coin',
      'market_maker.protection_window_seconds',
      'market_maker.protection_min_qty',
      'market_maker.protection_bias_bp',
      'market_maker.protection_loss_coin',
      'market_maker.protection_hold_seconds',
      'market_maker.trial_window_seconds',
      'market_maker.trial_min_qty',
      'market_maker.trial_bias_bp',
    ]);
    for (const definition of required) {
      expect(RELEASE_SETTINGS.get(definition.key), definition.key).toBe(definition);
      expect(definition.launch, definition.key).toBeDefined();
      expect(definition.description, definition.key).toContain(
        '미정이면 개장·재개와 봇 호가를 멈춘다.',
      );
    }
    // A change of any of them, or of the order intake, makes the bot plan again.
    expect(MARKET_MAKER_PLAN_SETTINGS).toEqual([...required, ORDER_ACCEPTING_SETTING]);
    for (const definition of MARKET_MAKER_TIMING_SETTINGS) expect(required).toContain(definition);
    // The rest of the market maker's items fill a form or the metrics: each version has its own
    // liquidity values, and the concentration is an observation.
    expect(
      [...RELEASE_SETTINGS.values()].filter(
        ({ key }) =>
          /^(market_maker|realtime)\./.test(key) &&
          !required.some((definition) => definition.key === key),
      ),
    ).toEqual([
      ...Object.values(MARKET_LIQUIDITY_DEFAULT_SETTINGS),
      ...Object.values(MARKET_MAKER_SUPPLY_CAP_SETTINGS),
      MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING,
      MARKET_MAKER_CONCENTRATION_TOP_N_SETTING,
    ]);
  });

  it('records the change as its own admin action type', () => {
    expect(ADMIN_ACTION_TYPES).toContain('release_setting_change');
  });
});

describe('parseReleaseSettingChange', () => {
  it('takes no value while undecided and requires one otherwise', () => {
    for (const value of [undefined, null]) {
      expect(parseReleaseSettingChange(hours, { status: 'undecided', value })).toEqual({
        success: true,
        state: { status: 'undecided', value: null },
      });
    }
    expect(parseReleaseSettingChange(hours, { status: 'undecided', value: 24 })).toEqual({
      success: false,
      issues: [{ path: ['value'], message: 'must be omitted while the status is undecided' }],
    });
    for (const status of ['proposal', 'test', 'approved'] as const) {
      for (const value of [undefined, null]) {
        expect(parseReleaseSettingChange(hours, { status, value })).toEqual({
          success: false,
          issues: [{ path: ['value'], message: 'is required unless the status is undecided' }],
        });
      }
      expect(parseReleaseSettingChange(hours, { status, value: 24 })).toEqual({
        success: true,
        state: { status, value: 24 },
      });
    }
  });

  it('checks the value against the item, reporting paths under value', () => {
    const outOfRange = parseReleaseSettingChange(hours, { status: 'test', value: 0 });
    expect(outOfRange).toMatchObject({ success: false, issues: [{ path: ['value'] }] });
    expect(parseReleaseSettingChange(hours, { status: 'test', value: '24' }).success).toBe(false);

    const nested = parseReleaseSettingChange(window, {
      status: 'proposal',
      value: { from: 1, to: 'x' },
    });
    expect(nested).toMatchObject({ success: false, issues: [{ path: ['value', 'to'] }] });
    expect(
      parseReleaseSettingChange(window, { status: 'proposal', value: { from: 1, to: 2 } }),
    ).toEqual({ success: true, state: { status: 'proposal', value: { from: 1, to: 2 } } });
  });

  it('refuses a value jsonb cannot hold: NUL or a lone surrogate in a string or a key', () => {
    const json = defineReleaseSetting({
      key: 'test.json',
      label: '시험 JSON',
      unit: null,
      description: '시험용 항목(아무 JSON)',
      schema: z.json() as z.ZodType<ReleaseSettingValue>,
    });
    for (const [value, path, message] of [
      [NUL, ['value'], JSONB_NUL_MESSAGE],
      [`a${NUL}b`, ['value'], JSONB_NUL_MESSAGE],
      ['a\ud800', ['value'], JSONB_LONE_SURROGATE_MESSAGE],
      ['\udc00a', ['value'], JSONB_LONE_SURROGATE_MESSAGE],
      ['\ude00\ud83d', ['value'], JSONB_LONE_SURROGATE_MESSAGE],
      [['ok', [`x${NUL}`]], ['value', 1, 0], JSONB_NUL_MESSAGE],
      [{ list: [{ name: 'a\udbff' }] }, ['value', 'list', 0, 'name'], JSONB_LONE_SURROGATE_MESSAGE],
      [{ [`k${NUL}`]: 1 }, ['value', `k${NUL}`], `key ${JSONB_NUL_MESSAGE}`],
      [
        { inner: { '\ud800': true } },
        ['value', 'inner', '\ud800'],
        `key ${JSONB_LONE_SURROGATE_MESSAGE}`,
      ],
    ] as const) {
      expect(parseReleaseSettingChange(json, { status: 'test', value })).toEqual({
        success: false,
        issues: [{ path, message }],
      });
    }
    // A key and its value are each reported.
    expect(parseReleaseSettingChange(json, { status: 'test', value: { [NUL]: NUL } })).toEqual({
      success: false,
      issues: [
        { path: ['value', NUL], message: `key ${JSONB_NUL_MESSAGE}` },
        { path: ['value', NUL], message: JSONB_NUL_MESSAGE },
      ],
    });
    // Paired surrogates and other control characters are text jsonb holds.
    for (const value of ['😀', { '😀': 'a\u0001\u001f' }]) {
      expect(parseReleaseSettingChange(json, { status: 'test', value })).toEqual({
        success: true,
        state: { status: 'test', value },
      });
    }
    // What is stored is the schema's output: a key it drops is never written.
    const loose = defineReleaseSetting({
      ...window,
      schema: z.object({ from: z.number().int(), to: z.number().int() }),
    });
    expect(
      parseReleaseSettingChange(loose, { status: 'test', value: { from: 1, to: 2, [NUL]: NUL } }),
    ).toEqual({ success: true, state: { status: 'test', value: { from: 1, to: 2 } } });
  });
});

describe('jsonbValueIssues', () => {
  it('walks strings, arrays and object members, skipping undefined members as JSON does', () => {
    expect(jsonbValueIssues([1, true, null, 'ok', { a: 'b' }])).toEqual([]);
    expect(jsonbValueIssues({ [NUL]: undefined, a: undefined })).toEqual([]);
    expect(jsonbValueIssues(`${NUL}`, ['reason'])).toEqual([
      { path: ['reason'], message: JSONB_NUL_MESSAGE },
    ]);
  });
});

describe('isReleaseSettingUnchanged (owner decision: a change to the current state is refused)', () => {
  it('reads no row as undecided with no value', () => {
    expect(isReleaseSettingUnchanged(undefined, { status: 'undecided', value: null })).toBe(true);
    expect(isReleaseSettingUnchanged(undefined, { status: 'test', value: 24 })).toBe(false);
    const undecided = { status: 'undecided', value: null } as const;
    expect(isReleaseSettingUnchanged(undecided, { status: 'undecided', value: null })).toBe(true);
  });

  it('is a change when either the status or the value differs', () => {
    const current = { status: 'test', value: 24 } as const;
    expect(isReleaseSettingUnchanged(current, { status: 'test', value: 24 })).toBe(true);
    expect(isReleaseSettingUnchanged(current, { status: 'approved', value: 24 })).toBe(false);
    expect(isReleaseSettingUnchanged(current, { status: 'test', value: 25 })).toBe(false);
    expect(isReleaseSettingUnchanged(current, { status: 'undecided', value: null })).toBe(false);
    // A string that reads as the number is another value.
    expect(isReleaseSettingUnchanged(current, { status: 'test', value: '24' })).toBe(false);
  });

  it('compares values as jsonb does: deep, members in any order, undefined members absent', () => {
    const current = { status: 'proposal', value: { from: 1, to: [2, { at: 'x' }] } } as const;
    for (const value of [
      { to: [2, { at: 'x' }], from: 1 },
      { from: 1, to: [2, { at: 'x' }], note: undefined },
    ]) {
      expect(isReleaseSettingUnchanged(current, { status: 'proposal', value })).toBe(true);
    }
    for (const value of [
      { from: 1, to: [{ at: 'x' }, 2] },
      { from: 1, to: [2, { at: 'y' }] },
      { from: 1, to: [2, { at: 'x' }], note: null },
      { from: 1 },
      [1, [2, { at: 'x' }]],
    ]) {
      expect(isReleaseSettingUnchanged(current, { status: 'proposal', value })).toBe(false);
    }
    const list = { status: 'test', value: [1, 2] } as const;
    expect(isReleaseSettingUnchanged(list, { status: 'test', value: [1, 2] })).toBe(true);
    expect(isReleaseSettingUnchanged(list, { status: 'test', value: [1, 2, 3] })).toBe(false);
    expect(isReleaseSettingUnchanged(list, { status: 'test', value: { 0: 1, 1: 2 } })).toBe(false);
  });
});

describe('readReleaseSetting', () => {
  const registry = defineReleaseSettings([hours, window]);

  it('reads no row, or an undecided one, as undecided with no value', () => {
    const undecided = { key: 'test.period_hours', status: 'undecided', value: null };
    expect(readReleaseSetting(registry, hours, undefined)).toEqual(undecided);
    expect(readReleaseSetting(registry, hours, { status: 'undecided', value: null })).toEqual(
      undecided,
    );
  });

  it('types and returns a stored value with its status', () => {
    const reading = readReleaseSetting(registry, hours, { status: 'test', value: 48 });
    expect(reading).toEqual({ key: 'test.period_hours', status: 'test', value: 48 });
    if (reading.status !== 'undecided') {
      // Compile-time: the value is the schema's output type.
      const value: number = reading.value;
      expect(value).toBe(48);
    }
  });

  it('refuses a stored row that breaks the rule or no longer fits the schema', () => {
    expect(() => readReleaseSetting(registry, hours, { status: 'undecided', value: 24 })).toThrow(
      /undecided but holds a value/,
    );
    expect(() => readReleaseSetting(registry, hours, { status: 'approved', value: 'x' })).toThrow(
      /does not fit its schema/,
    );
  });

  it('reads only the very definition the registry holds', () => {
    const stored = { status: 'test', value: 48 } as const;
    // Another key, a copy of a registered definition, and the shipped registry (which lists the
    // start grant, not this suite's item).
    const unlisted = defineReleaseSetting({ ...hours, key: 'test.unlisted' });
    for (const [inRegistry, definition] of [
      [registry, unlisted],
      [registry, { ...hours }],
      [RELEASE_SETTINGS, hours],
    ] as const) {
      expect(() => readReleaseSetting(inRegistry, definition, stored)).toThrow(/is not registered/);
      expect(() => readReleaseSetting(inRegistry, definition, undefined)).toThrow(
        /is not registered/,
      );
    }
  });
});

describe('launch values', () => {
  const waiting = defineReleaseSetting({ ...hours, key: 'test.waiting', launch: 24 });
  const inForce = defineReleaseSetting({ ...waiting, key: 'test.in_force', inForceUnset: true });

  it('waits for the launch action, unless the item has it in force from the start', () => {
    const undecided = { status: 'undecided', value: null };
    expect(releaseSettingState(hours, undefined)).toEqual(undecided);
    expect(releaseSettingState(waiting, undefined)).toEqual(undecided);
    expect(releaseSettingState(inForce, undefined)).toEqual({ status: 'approved', value: 24 });
    // A key no longer registered.
    expect(releaseSettingState(undefined, undefined)).toEqual(undecided);
  });

  it('never replaces a stored row, one set to 미정 included', () => {
    const registry = defineReleaseSettings([inForce]);
    for (const stored of [
      { status: 'undecided', value: null },
      { status: 'approved', value: 12 },
      { status: 'test', value: 24 },
    ] as const) {
      expect(releaseSettingState(inForce, stored)).toEqual(stored);
      expect(readReleaseSetting(registry, inForce, stored)).toEqual({
        key: inForce.key,
        ...stored,
      });
    }
  });

  it('refuses a first change that keeps a value in force, and takes any other', () => {
    const before = releaseSettingState(inForce, undefined);
    expect(isReleaseSettingUnchanged(before, { status: 'approved', value: 24 })).toBe(true);
    for (const after of [
      { status: 'approved', value: 25 },
      { status: 'test', value: 24 },
      { status: 'undecided', value: null },
    ] as const) {
      expect(isReleaseSettingUnchanged(before, after)).toBe(false);
    }
  });

  it('tells a value in force from one an admin entered by its missing change time', () => {
    const updatedAt = '2027-01-01T00:00:00.000Z';
    expect(holdsLaunchValue({ status: 'approved', updatedAt: null })).toBe(true);
    expect(holdsLaunchValue({ status: 'approved', updatedAt })).toBe(false);
    expect(holdsLaunchValue({ status: 'undecided', updatedAt: null })).toBe(false);
  });

  it('is set by the launch action only while the item is 미정', () => {
    expect(awaitsLaunchValue({ status: 'undecided', launchValue: 24 })).toBe(true);
    // `false` and 0 are values.
    expect(awaitsLaunchValue({ status: 'undecided', launchValue: false })).toBe(true);
    expect(awaitsLaunchValue({ status: 'undecided', launchValue: null })).toBe(false);
    for (const status of ['proposal', 'test', 'approved'] as const)
      expect(awaitsLaunchValue({ status, launchValue: 24 })).toBe(false);
  });

  it('names each confirmed item once, with the revision and the value on screen', () => {
    const body = {
      reason: '출시 값 입력',
      expectedAccountId: 'admin-1',
      settings: [
        { key: 'grant.start_coin', expectedRevision: 'unset', expectedValue: 1000 },
        {
          key: 'order.rate_limit',
          expectedRevision: '2027-01-01T00:00:00.000Z',
          expectedValue: false,
        },
      ],
    };
    expect(applyLaunchValuesBodySchema.parse(body)).toEqual(body);
    for (const bad of [
      { ...body, settings: [] },
      { ...body, settings: [body.settings[0], body.settings[0]] },
      { ...body, settings: [{ key: 'grant.start_coin', expectedValue: 1000 }] },
      { ...body, settings: [{ key: 'grant.start_coin', expectedRevision: 'unset' }] },
      { ...body, settings: [{ ...body.settings[0], value: 5 }] },
      { ...body, reason: ' ' },
      { ...body, expectedAccountId: undefined },
    ])
      expect(applyLaunchValuesBodySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
});

describe('DTO schemas', () => {
  it('requires the revision on screen', () => {
    const body = { status: 'undecided', reason: '갱신 중지', expectedAccountId: 'admin-1' };
    const named = { ...body, expectedRevision: '2026-12-16T01:02:03.456Z' };
    expect(releaseSettingChangeBodySchema.parse(named)).toEqual(named);
    for (const bad of [
      body,
      { ...body, expectedRevision: '' },
      { ...body, expectedRevision: null },
    ])
      expect(
        releaseSettingChangeBodySchema.safeParse(bad).error?.issues.map(({ path }) => path),
      ).toEqual([['expectedRevision']]);
  });
  it('requires a trimmed, non-empty reason of at most 500 characters', () => {
    const body = {
      status: 'test',
      value: 24,
      expectedAccountId: 'admin-1',
      expectedRevision: 'unset',
    };
    expect(
      releaseSettingChangeBodySchema.parse({ ...body, reason: '  시뮬레이션 반영  ' }),
    ).toEqual({
      ...body,
      reason: '시뮬레이션 반영',
    });
    for (const reason of [undefined, '', '   ', 'x'.repeat(501)]) {
      expect(releaseSettingChangeBodySchema.safeParse({ ...body, reason }).success).toBe(false);
    }
    expect(
      releaseSettingChangeBodySchema.safeParse({
        status: 'final',
        reason: 'x',
        expectedAccountId: 'admin-1',
        expectedRevision: 'unset',
      }).success,
    ).toBe(false);
  });

  it('names the admin on screen (ADR-0092)', () => {
    const parsed = releaseSettingChangeBodySchema.safeParse({
      status: 'test',
      value: 24,
      reason: '시뮬레이션 반영',
      expectedRevision: 'unset',
    });
    expect(parsed.error?.issues.map(({ path }) => path)).toEqual([['expectedAccountId']]);
  });

  it('refuses a reason jsonb cannot hold, naming the reason (Codex #201)', () => {
    const body = {
      status: 'test',
      value: 24,
      expectedAccountId: 'admin-1',
      expectedRevision: 'unset',
    };
    for (const [reason, message] of [
      [NUL, JSONB_NUL_MESSAGE],
      [`  ${NUL}  `, JSONB_NUL_MESSAGE],
      [`사유${NUL}끝`, JSONB_NUL_MESSAGE],
      ['사유\ud800', JSONB_LONE_SURROGATE_MESSAGE],
      ['\udc00사유', JSONB_LONE_SURROGATE_MESSAGE],
      ['\ude00\ud83d', JSONB_LONE_SURROGATE_MESSAGE],
    ] as const) {
      const parsed = releaseSettingChangeBodySchema.safeParse({ ...body, reason });
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.map(({ path, message: m }) => ({ path, message: m }))).toEqual([
        { path: ['reason'], message },
      ]);
    }
    // Paired surrogates and other control characters are text jsonb holds.
    for (const reason of ['😀', '사유\u0001\u001f끝']) {
      expect(releaseSettingChangeBodySchema.parse({ ...body, reason }).reason).toBe(reason);
    }
  });

  it('validates the key of a change-log filter like a registry key', () => {
    expect(releaseSettingKeySchema.safeParse('grant.initial_coin').success).toBe(true);
    expect(releaseSettingChangeListQuerySchema.parse({ key: 'test.period_hours' })).toEqual({
      key: 'test.period_hours',
      limit: 20,
    });
    expect(releaseSettingChangeListQuerySchema.safeParse({ key: 'DROP TABLE' }).success).toBe(
      false,
    );
  });

  it('describes the value an admin enters as JSON Schema', () => {
    expect(releaseSettingValueJsonSchema(hours)).toMatchObject({
      type: 'integer',
      minimum: 1,
      maximum: 720,
    });
    expect(releaseSettingValueJsonSchema(window)).toMatchObject({
      type: 'object',
      required: ['from', 'to'],
    });
  });
});
