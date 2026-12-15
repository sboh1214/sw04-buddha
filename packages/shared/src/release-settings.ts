import * as z from 'zod';
import { type ValidationIssue } from './api/errors.js';
import { cursorQuerySchema } from './api/pagination.js';
import {
  INT4_MAX,
  ORDER_RATE_LIMIT_MAX,
  MAX_COIN_AMOUNT,
  ORDER_QTY_MAX,
  PRICE_PROTECTION_TICKS_MAX,
  PRICE_PROTECTION_TICKS_MIN,
} from './constants.js';
import { approvalReasonSchema } from './approvals.js';
import {
  approvalStatusSchema,
  releaseSettingStatusSchema,
  type ReleaseSettingStatus,
} from './enums.js';
import { expectedAccountBodySchema, expectedAccountIdSchema } from './expected-account.js';
import { disputeWindowMinutesSchema } from './market-judgement.js';
import { liquidityCurveBSchema } from './market-liquidity.js';
import { LEAD_CLOSE_GAP_MAX_MINUTES } from './market-times.js';
import {
  PRICE_ALERT_INTERVAL_MAX_HOURS,
  PRICE_ALERT_INTERVAL_MIN_HOURS,
  PRICE_ALERT_THRESHOLD_MAX_PP,
  PRICE_ALERT_THRESHOLD_MIN_PP,
} from './price-alerts.js';
import {
  REGRANT_PERIOD_LIMIT_MAX,
  REGRANT_PERIOD_MAX_DAYS,
  REGRANT_TOTAL_CAP_MAX_COIN,
  REGRANT_WAIT_MAX_HOURS,
} from './regrant.js';
import { RETENTION_PERIOD_MAX_DAYS, type RetentionPeriod } from './retention.js';
import { START_GRANT_MAX_COIN } from './start-grant.js';

/**
 * Release settings (출시 설정, #170): the values a simulation or an operating approval settles —
 * starting grant, re-grant cadence, objection period, price-protection width, retention and the
 * like (N01 §10, NR 설계 상태). One place holds them, and the server reads a registered item from
 * there only.
 *
 * - WHAT an item is (key, name, unit, meaning, value shape) is code: a definition in
 *   RELEASE_SETTINGS below, registered by the issue that uses the value.
 * - Its VALUE and STATUS live in Postgres (`release_settings`), changed by admins with a reason
 *   (owner decision 2026-10-13: changeable while running, every change recorded) and only so —
 *   one admin at once, or one admin's request and another's approval, as the item's approval rule
 *   says (`approval`, #331, ADR-0175; release-setting-approvals.ts): no
 *   migration or seed writes a value, and every item starts `undecided` after a dev setup or a
 *   reset (owner decision 2026-10-13~14). A missing row is `undecided` with no value. Each change
 *   appends an `admin_actions` row (`release_setting_change`) in the same transaction, and the
 *   database refuses a write without a matching record that no earlier write used (migration
 *   0020). A change that keeps the status and value as they are is refused.
 * - A value applies to work that starts after it changed (owner decision): a consumer reads it
 *   once when its work begins and keeps that reading for the work's whole life.
 */

/** Statuses as the admin screen names them. `proposal` and `test` never read as settled. */
export const RELEASE_SETTING_STATUS_LABELS: Readonly<Record<ReleaseSettingStatus, string>> = {
  undecided: '미정',
  proposal: '설계 제안',
  test: '시험값',
  approved: '승인됨',
};

/**
 * Lower-case words joined by `_`, grouped by `.` (`grant.initial_coin`). Stored in
 * `release_settings.key` and `admin_actions.target_id`, so a key is never renamed once shipped:
 * its stored value and history would stay behind under the old one.
 */
export const RELEASE_SETTING_KEY_PATTERN = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/;
/** release_settings.key is varchar(64). */
export const RELEASE_SETTING_KEY_MAX_LENGTH = 64;

/** `ReleaseSettingChangeBody.reason`: stored in admin_actions, like a refund's reason. */
export const RELEASE_SETTING_REASON_MAX_LENGTH = 500;

/**
 * The `message` of the issue that refuses a string jsonb cannot hold. PostgreSQL refuses U+0000
 * in jsonb (SQLSTATE 22P05) and a UTF-16 surrogate with no partner, which JSON.stringify writes as
 * a `\udXXX` escape that jsonb's parser refuses (22P02). A change stores its reason and value in
 * jsonb (`admin_actions.payload`, `release_settings.value`), so either one carrying such a string
 * would fail the write as INTERNAL rather than be refused as bad input. The NUL message is the
 * one the API's global validation pipe gives, so a NUL reads the same whichever check finds it.
 */
export const JSONB_NUL_MESSAGE = 'must not contain NUL';
export const JSONB_LONE_SURROGATE_MESSAGE = 'must not contain an unpaired surrogate';

/** Why jsonb cannot hold `text` (`JSONB_NUL_MESSAGE`, `JSONB_LONE_SURROGATE_MESSAGE`), or null. */
export function jsonbTextProblem(text: string): string | null {
  if (text.includes('\u0000')) return JSONB_NUL_MESSAGE;
  // In unicode mode a pair is one code point; only a lone surrogate is of category Cs.
  if (/\p{Cs}/u.test(text)) return JSONB_LONE_SURROGATE_MESSAGE;
  return null;
}

/**
 * An issue for every string and object key inside the JSON `value` that jsonb cannot hold, with
 * paths from `path`. A key's issue names its member (`[…, key]`) and says it is the key; a member
 * that is `undefined` is skipped, as JSON drops it.
 */
export function jsonbValueIssues(
  value: unknown,
  path: readonly (string | number)[] = [],
): ValidationIssue[] {
  if (typeof value === 'string') {
    const problem = jsonbTextProblem(value);
    return problem === null ? [] : [{ path: [...path], message: problem }];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => jsonbValueIssues(item, [...path, index]));
  }
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([member, item]) => {
    if (item === undefined) return [];
    const problem = jsonbTextProblem(member);
    return [
      ...(problem === null ? [] : [{ path: [...path, member], message: `key ${problem}` }]),
      ...jsonbValueIssues(item, [...path, member]),
    ];
  });
}

export const releaseSettingKeySchema = z
  .string()
  .max(RELEASE_SETTING_KEY_MAX_LENGTH)
  .regex(RELEASE_SETTING_KEY_PATTERN, 'must be lower-case words joined by _ and .');

/**
 * A JSON value, as `release_settings.value` (jsonb) holds it. Object members may be `undefined`
 * so a value schema can have optional keys; JSON drops them.
 */
export type ReleaseSettingJson =
  | string
  | number
  | boolean
  | null
  | ReleaseSettingJson[]
  | { [key: string]: ReleaseSettingJson | undefined };

/** What a value schema may produce: any JSON but a bare `null`, which means "no value". */
export type ReleaseSettingValue = Exclude<ReleaseSettingJson, null>;

/**
 * The approval groups of ADR-0171 결정 10의 1 (#331, ADR-0175; 339-2, ADR-0181; #146's two in the
 * economic group, 146-14, ADR-0183): 경제 값 (22), 관측 값 (7), 보존기간 (9) and 주문 접수 (1) — and
 * 봇 운영 (19), the market maker keys M15 adds (M15-Q7, ADR-0215 결정 7·I-4·I-6),
 * 즉시 중단 자동화 (1, #423, ADR-0274),
 * and Claude generation (5, #432 and #441, ADR-0237).
 */
export const RELEASE_SETTING_APPROVAL_GROUPS = [
  'economic',
  'observation',
  'retention',
  'order_intake',
  'reconciliation',
  'bot_operation',
  'claude',
] as const;
export type ReleaseSettingApprovalGroup = (typeof RELEASE_SETTING_APPROVAL_GROUPS)[number];

/** Which of the three global risk stages (#129) an item is: their combination is read as one. */
export const RELEASE_SETTING_STAGE_SLOTS = ['reduceAtBp', 'haltAtBp', 'reduceRatioBp'] as const;
export type ReleaseSettingStageSlot = (typeof RELEASE_SETTING_STAGE_SLOTS)[number];

/**
 * An item's approval rule (#331, ADR-0175; owner answers 331-1…331-7). In the Claude group
 * one admin with a reason makes every change, even to 승인됨 (#432, ADR-0237). For every other
 * group, 승인됨 takes two admins (ADR-0171 133-23, 331-6), and a status-only change away takes one.
 * Otherwise:
 * - `observation`: one admin (ADR-0171 결정 6);
 * - `bot_operation`: one admin with the reason every change carries — entering, changing and
 *   clearing a value alike (M15-Q7; ADR-0215 I-6: the observation group's shape). Its `reduce` is
 *   only the record of ADR-0215 결정 7's '줄이는 방향' column (I-4), read by no path;
 * - `order_intake`: closing (false or 미정) is one admin's, opening (true) two (결정 10의 1);
 * - `reconciliation`: enabling automatic pauses takes one admin, disabling or resetting two;
 * - `economic` and `retention`: a value-to-value change is one admin's only in `reduce`'s
 *   direction — `lower` or `higher` (331-1), null for none (always two, 331-1 and 331-3);
 *   `undecided` says what 미정 does (331-5): `stop` (to 미정 one admin, from it two), `loosen`
 *   (the order rate limit: to 미정 lifts the limit — two; from it tightens — one) or `block` (the
 *   dispute window: 미정 blocks judgements — two both ways). `stage` names a risk stage, whose
 *   combination turning from valid to 미정 or invalid is one admin's stop of every bot (331-2)
 *   and back two admins' restart (I-a); a change that keeps it valid, or keeps it 미정·invalid,
 *   takes the direction.
 */
export type ReleaseSettingApprovalRule =
  | { readonly group: 'claude' }
  | { readonly group: 'observation' }
  | { readonly group: 'order_intake' }
  | { readonly group: 'reconciliation' }
  | { readonly group: 'bot_operation'; readonly reduce: 'lower' | 'higher' | null }
  | {
      readonly group: 'economic' | 'retention';
      readonly reduce: 'lower' | 'higher' | null;
      readonly undecided: 'stop' | 'loosen' | 'block';
      readonly stage?: ReleaseSettingStageSlot;
    };

const directedRuleFields = {
  reduce: z.enum(['lower', 'higher']).nullable(),
  undecided: z.enum(['stop', 'loosen', 'block']),
  stage: z.enum(RELEASE_SETTING_STAGE_SLOTS).optional(),
};

/** `ReleaseSetting.approval`: the item's rule as the admin screen previews it. */
export const releaseSettingApprovalRuleSchema = z
  .discriminatedUnion('group', [
    z.object({ group: z.literal('observation') }).strict(),
    z.object({ group: z.literal('order_intake') }).strict(),
    z.object({ group: z.literal('reconciliation') }).strict(),
    z.object({ group: z.literal('bot_operation'), reduce: directedRuleFields.reduce }).strict(),
    z.object({ group: z.literal('claude') }).strict(),
    z.object({ group: z.literal('economic'), ...directedRuleFields }).strict(),
    z.object({ group: z.literal('retention'), ...directedRuleFields }).strict(),
  ])
  .meta({ id: 'ReleaseSettingApprovalRule' });

/** One admin at once, or one admin's request and another admin's approval (#331). */
export const RELEASE_SETTING_CHANGE_PATHS = ['one_admin', 'two_admin'] as const;
export type ReleaseSettingChangePath = (typeof RELEASE_SETTING_CHANGE_PATHS)[number];
export const releaseSettingChangePathSchema = z
  .enum(RELEASE_SETTING_CHANGE_PATHS)
  .meta({ id: 'ReleaseSettingChangePath' });

/**
 * Why a change takes its path (`classifyReleaseSettingChange`), and the path each one means:
 * - `claude` (one): every Claude change, even to 승인됨 (#432, ADR-0237);
 * - `approved_target` (two): any other group's change ends at 승인됨 (133-23, 331-6);
 * - `status_only` (one): the value stays and the status leaves 승인됨, or moves between 설계 제안 and
 *   시험값 (331-5; I-c);
 * - `observation` (one): an observation value (ADR-0171 결정 6);
 * - `bot_operation` (one): a 봇 운영 value, any change but to 승인됨 (M15-Q7, ADR-0215 I-6);
 * - `intake_open` (two) / `intake_close` (one): order intake to true / to false or 미정;
 * - `undecided_stop` (one), `undecided_loosens` (two), `undecided_blocks` (two): a value to 미정
 *   (331-5);
 * - `enter_value` (two) / `enter_tightens` (one): 미정 to a value (331-5);
 * - `stage_stop` (one) / `stage_resume` (two): the risk stages' combination turns from valid to
 *   미정 or invalid (331-2) / from 미정 or invalid to valid (I-a);
 * - `reduce` (one) / `increase` (two): a value moved in / against the item's direction (331-1);
 * - `no_direction` (two): an item with no one-admin direction (331-1, 331-3).
 */
export const RELEASE_SETTING_CHANGE_BASES = [
  'approved_target',
  'status_only',
  'observation',
  'bot_operation',
  'claude',
  'intake_open',
  'intake_close',
  'undecided_stop',
  'undecided_loosens',
  'undecided_blocks',
  'enter_value',
  'enter_tightens',
  'stage_stop',
  'stage_resume',
  'reduce',
  'increase',
  'no_direction',
] as const;
export type ReleaseSettingChangeBasis = (typeof RELEASE_SETTING_CHANGE_BASES)[number];
export const releaseSettingChangeBasisSchema = z
  .enum(RELEASE_SETTING_CHANGE_BASES)
  .meta({ id: 'ReleaseSettingChangeBasis' });

/** The path each basis means. */
export const RELEASE_SETTING_BASIS_PATH: Readonly<
  Record<ReleaseSettingChangeBasis, ReleaseSettingChangePath>
> = {
  approved_target: 'two_admin',
  status_only: 'one_admin',
  observation: 'one_admin',
  bot_operation: 'one_admin',
  claude: 'one_admin',
  intake_open: 'two_admin',
  intake_close: 'one_admin',
  undecided_stop: 'one_admin',
  undecided_loosens: 'two_admin',
  undecided_blocks: 'two_admin',
  enter_value: 'two_admin',
  enter_tightens: 'one_admin',
  stage_stop: 'one_admin',
  stage_resume: 'two_admin',
  reduce: 'one_admin',
  increase: 'two_admin',
  no_direction: 'two_admin',
};

/** The rule of an economic value whose value change is one admin's only in `reduce`'s direction. */
const economic = (
  reduce: 'lower' | 'higher' | null,
  undecided: 'stop' | 'loosen' | 'block' = 'stop',
  stage?: ReleaseSettingStageSlot,
): ReleaseSettingApprovalRule =>
  stage === undefined
    ? { group: 'economic', reduce, undecided }
    : { group: 'economic', reduce, undecided, stage };
/** An observation value: one admin, save the move to 승인됨. */
const OBSERVATION: ReleaseSettingApprovalRule = { group: 'observation' };
/** A retention period: every value change two admins', either way (331-3); to 미정 one (331-5). */
const RETENTION: ReleaseSettingApprovalRule = {
  group: 'retention',
  reduce: null,
  undecided: 'stop',
};

/**
 * One release setting. Every text is what the admin screen shows (Korean).
 *
 * `schema` validates a value an admin enters and is applied again to the stored value on every
 * read, so it must accept its own output (no transform that changes the type) and its output must
 * be JSON — Coin amounts as decimal strings or numbers, never bigint. A string or key in its
 * output that jsonb cannot hold is refused whatever the schema says (`parseReleaseSettingChange`).
 */
export interface ReleaseSettingDefinition<T extends ReleaseSettingValue = ReleaseSettingValue> {
  readonly key: string;
  /** 이름: what the item is called (`시작 지급액`). */
  readonly label: string;
  /** 단위 (`Coin`, `시간`), or null for a value that has none (a flag, a list). */
  readonly unit: string | null;
  /** 뜻: what the value controls and which issue owns it. */
  readonly description: string;
  readonly schema: z.ZodType<T>;
  /**
   * Who changes it (#331, ADR-0175; ADR-0171 결정 6): its group and, for an economic value or a
   * retention period, which way a value-to-value change is one admin's and what 미정 does
   * (`classifyReleaseSettingChange`).
   */
  readonly approval: ReleaseSettingApprovalRule;
}

/** Definitions by key, in the order the admin screen lists them. */
export type ReleaseSettingsRegistry = ReadonlyMap<string, ReleaseSettingDefinition>;

function assertDefinition(definition: ReleaseSettingDefinition): void {
  const { key, label, unit, description } = definition;
  if (!releaseSettingKeySchema.safeParse(key).success) {
    throw new Error(
      `release setting key '${key}' must match ${String(RELEASE_SETTING_KEY_PATTERN)}`,
    );
  }
  if (label.trim() === '' || description.trim() === '' || unit?.trim() === '') {
    throw new Error(`release setting '${key}' needs a label, a description and a non-blank unit`);
  }
  if (!releaseSettingApprovalRuleSchema.safeParse(definition.approval).success) {
    throw new Error(`release setting '${key}' needs an approval rule (ADR-0175)`);
  }
}

/** Checks one definition and returns it as given; the type of its value follows `schema`. */
export function defineReleaseSetting<T extends ReleaseSettingValue>(
  definition: ReleaseSettingDefinition<T>,
): ReleaseSettingDefinition<T> {
  assertDefinition(definition);
  return definition;
}

/**
 * Builds a registry, refusing a malformed definition or a key used twice. The server reads an item
 * only through the very definition object registered here (`readReleaseSetting` checks it), so a
 * value cannot be read under a definition that is not in the registry.
 */
export function defineReleaseSettings(
  definitions: readonly ReleaseSettingDefinition[],
): ReleaseSettingsRegistry {
  const registry = new Map<string, ReleaseSettingDefinition>();
  for (const definition of definitions) {
    assertDefinition(definition);
    if (registry.has(definition.key)) {
      throw new Error(`release setting '${definition.key}' is registered twice`);
    }
    registry.set(definition.key, definition);
  }
  return registry;
}

/**
 * 시작 지급액 (#70, ADR-0071): the Coin a verified mobile number gets once (start-grant.ts). Read
 * once per grant, when it is paid, inside the paying transaction; whatever the status, a value is
 * paid (ADR-0069 decision 7) and no value leaves the grant `pending` until an admin enters one
 * (decision 4 #70). A changed value applies to the grants paid after the change; granted accounts
 * keep theirs (#57-2). An integer, 1 to START_GRANT_MAX_COIN.
 */
export const START_COIN_SETTING = defineReleaseSetting({
  key: 'grant.start_coin',
  label: '시작 지급액',
  unit: 'Coin',
  description:
    '본인확인한 휴대전화 번호마다 한 번 주는 시작 Coin의 금액(#70). 값이 있으면 상태와 상관없이 그 값으로 주고, 미정이면 지급을 기다리게 했다가 값을 넣으면 기다리던 계정에 준다. 바꾼 값은 그 뒤의 지급부터 적용하고 이미 받은 계정은 그대로다.',
  schema: z.number().int().min(1).max(START_GRANT_MAX_COIN),
  approval: economic('lower'),
});

/**
 * What every re-grant item's description ends with (#74, ADR-0155; owner answers 2026-11-21 12):
 * the six are read together at each request, whatever their status, and one undecided closes it.
 */
const REGRANT_RULES =
  '재지급 신청마다 여섯 값을 함께 읽어 그 신청에 쓴다. 값이 있으면 상태와 상관없이 쓰고, 하나라도 미정이면 재지급을 받지 않는다(지갑에 준비 중). 바꾼 값은 그 뒤의 신청부터 적용하고 이미 준 재지급은 그대로다.';

/**
 * 제한적 재지급 (#74, ADR-0155; N01 §2, owner answers 2026-11-21 1·5·6·12): the six numbers of the
 * re-grant a member applies for in the wallet. Read together (`getReleaseSettings`, one statement)
 * inside the request's transaction, after its locks — a re-grant is done at once, so nothing in
 * progress keeps an older reading (docs/SETTINGS.md). Whatever their status values are used; while
 * any one is undecided every request is refused as `not_ready` ('준비 중'). Integers, each bounded
 * against a typo, not a decided value (#133 decides them):
 * - `thresholdCoin` 소진 기준액: eligible when available Coin is at or below it (0 to
 *   START_GRANT_MAX_COIN);
 * - `amountCoin` 1회 지급액: what one re-grant gives (1 to START_GRANT_MAX_COIN);
 * - `waitHours` 대기기간: since the account's last re-grant, or since its start grant was paid
 *   before the first (0 to REGRANT_WAIT_MAX_HOURS);
 * - `periodDays` 주기 and `periodLimit` 주기 안 횟수: at most that many re-grants within the last
 *   period (1 to REGRANT_PERIOD_MAX_DAYS, 1 to REGRANT_PERIOD_LIMIT_MAX);
 * - `totalCapCoin` 누적 상한: the account's lifetime re-grants, this one included, never above it —
 *   no partial grant (1 to REGRANT_TOTAL_CAP_MAX_COIN).
 */
export const REGRANT_SETTINGS = {
  thresholdCoin: defineReleaseSetting({
    key: 'grant.regrant_threshold_coin',
    label: '재지급 소진 기준액',
    unit: 'Coin',
    description: `가용 Coin이 이 값 이하인 계정만 재지급을 받을 수 있다(#74). 주문에 묶인 Coin은 가용 Coin에 넣지 않는다. ${REGRANT_RULES}`,
    schema: z.number().int().min(0).max(START_GRANT_MAX_COIN),
    approval: economic('lower'),
  }),
  amountCoin: defineReleaseSetting({
    key: 'grant.regrant_amount_coin',
    label: '재지급 1회 지급액',
    unit: 'Coin',
    description: `재지급 한 번에 주는 Coin(#74). 신청이 조건을 모두 채우면 그 요청에서 바로 이 금액을 새로 발행해 준다. 누적 상한을 넘게 되면 남은 만큼 깎아 주지 않고 주지 않는다. ${REGRANT_RULES}`,
    schema: z.number().int().min(1).max(START_GRANT_MAX_COIN),
    approval: economic('lower'),
  }),
  waitHours: defineReleaseSetting({
    key: 'grant.regrant_wait_hours',
    label: '재지급 대기기간',
    unit: '시간',
    description: `마지막 재지급(없으면 시작 지급) 뒤 다음 재지급까지 지나야 하는 시간(#74). 0이면 기다리지 않는다. ${REGRANT_RULES}`,
    schema: z.number().int().min(0).max(REGRANT_WAIT_MAX_HOURS),
    approval: economic('higher'),
  }),
  periodDays: defineReleaseSetting({
    key: 'grant.regrant_period_days',
    label: '재지급 횟수 주기',
    unit: '일',
    description: `재지급 횟수를 세는 기간(#74). 신청 시각부터 거슬러 이 기간 안의 재지급만 센다. ${REGRANT_RULES}`,
    schema: z.number().int().min(1).max(REGRANT_PERIOD_MAX_DAYS),
    approval: economic('higher'),
  }),
  periodLimit: defineReleaseSetting({
    key: 'grant.regrant_period_limit',
    label: '재지급 주기 안 횟수',
    unit: '회',
    description: `한 계정이 최근 주기 안에 받을 수 있는 재지급 횟수의 상한(#74). 다 쓰면 가장 오래된 재지급이 주기 밖으로 나갈 때 다시 받을 수 있다. ${REGRANT_RULES}`,
    schema: z.number().int().min(1).max(REGRANT_PERIOD_LIMIT_MAX),
    approval: economic('lower'),
  }),
  totalCapCoin: defineReleaseSetting({
    key: 'grant.regrant_total_cap_coin',
    label: '재지급 누적 상한',
    unit: 'Coin',
    description: `한 계정이 재지급으로 받는 Coin의 평생 합계 상한(#74). 이번 재지급을 더해 이 값을 넘으면 주지 않는다(남은 만큼 깎아 주지 않는다). ${REGRANT_RULES}`,
    schema: z.number().int().min(1).max(REGRANT_TOTAL_CAP_MAX_COIN),
    approval: economic('lower'),
  }),
} as const;

/**
 * 선행 마감 최소 간격 (#22, ADR-0098; ADR-0093 decision 2 #172 item 13 and result 3): how many
 * minutes a market with an announcement time (발표 예정 시각) must close before it — close ≤
 * announcement − gap, in whole minutes (`timeRuleViolations`'s `leadClose`). The open-items check
 * reads it (`leadClose`), and so does a supplement that changes an open market's close or
 * announcement (#80) when the market has no gap of its own; a draft's create or edit is never
 * refused for it. Whatever the status, a value is used (as the start grant's); while it is
 * undecided a market with an announcement fails `leadClose` and cannot be submitted for review, and
 * one with '없음' is not concerned. The review submission stores the reading on the market
 * (`markets.lead_close_gap_minutes`, #78), and its later checks keep using it — the approval, and
 * an open market's supplements, at the request and again at the approval; the open neither checks
 * nor writes it (#21, ADR-0100; ADR-0098 7-6): work under way keeps the value it started with
 * (docs/SETTINGS.md). The design proposal is 60. An integer, 0 (the close at or before the
 * announcement) to LEAD_CLOSE_GAP_MAX_MINUTES.
 */
export const LEAD_CLOSE_GAP_SETTING = defineReleaseSetting({
  key: 'market.lead_close_gap',
  label: '선행 마감 최소 간격',
  unit: '분',
  description:
    '발표 예정 시각이 있는 시장의 거래 마감이 그 시각보다 적어도 이만큼 앞서야 한다(#22, ADR-0093 #172 13항, 설계 제안 60분). 개설 항목 검사의 선행 마감이 이 값으로 본다. 초안을 만들거나 고칠 때는 거절하지 않는다. 값이 있으면 상태와 상관없이 쓰고, 미정이면 발표 예정 시각이 있는 시장은 선행 마감을 통과하지 못해 검수 제출할 수 없다(발표 예정 시각이 없는 시장은 상관없다). 시장은 검수 제출할 때 읽은 값을 저장해, 승인할 때와 거래 중에 마감을 늦추거나 발표 예정 시각을 고칠 때 그 값으로 다시 본다(저장한 값이 없으면 지금 값). 바꾼 값은 그 뒤의 검사와 검수 제출부터 적용한다.',
  schema: z.number().int().min(0).max(LEAD_CLOSE_GAP_MAX_MINUTES),
  approval: economic(null),
});

/**
 * 이의 기간 (#152, ADR-0103; ADR-0093 decision 1 #173 item 5, result 3): how many minutes after a
 * provisional result is published disputes are taken (#175) before the worker confirms it — one
 * value for every market, not a rule item. The approval that publishes the result reads it once
 * and fixes that market's deadline with it (`market_judgements.dispute_window_minutes` and
 * `dispute_deadline`): a changed value applies to the results published after the change, never
 * to one already published, and a corrected result (#176, ADR-0105) gets a deadline of the
 * length its first one had, counted from the correction's approval — a correction reads no
 * value. Whatever the status, a value is used (as the lead-close gap's); while it is undecided a
 * first judgement can be neither registered nor approved (the safe side: no deadline is fixed
 * from no value), and the market stays CLOSED. The design proposal, which the owner approved, is
 * 1,440 (24 hours). An integer, DISPUTE_WINDOW_MIN_MINUTES to DISPUTE_WINDOW_MAX_MINUTES (a week).
 */
export const DISPUTE_WINDOW_SETTING = defineReleaseSetting({
  key: 'market.dispute_window',
  label: '이의 기간',
  unit: '분',
  description:
    '판정을 승인해 잠정 결과를 공개한 순간부터 이의를 받는 기간(#152·#175, ADR-0093 #173 5항, 설계 제안 1,440분 = 24시간). 모든 시장에 같은 값이다. 승인할 때 이 값을 읽어 그 시장의 이의 기한을 고정하고, 기한이 지나고 처리하지 않은 이의와 대기 중인 정정 요청이 없으면 결과를 자동으로 확정한다. 바꾼 값은 그 뒤에 공개하는 잠정 결과부터 적용하고 이미 공개한 시장의 기한은 그대로다. 판정을 정정하면(#176) 이 값을 다시 읽지 않고, 정정을 승인한 순간부터 그 시장의 첫 기한과 같은 길이의 새 기한을 준다. 값이 있으면 상태와 상관없이 쓰고, 미정이면 첫 판정을 등록하거나 승인할 수 없어 시장이 거래 마감에 남는다.',
  schema: disputeWindowMinutesSchema,
  approval: economic(null, 'block'),
});

/**
 * 주문 접수 (#119, ADR-0112; ADR-0107 결정 3 '주문 접수', 결정 1 #177 7항): whether the server takes
 * new orders at all. Only an explicit `true` opens it (`isOrderIntakeOpen`), whatever the status;
 * undecided or `false` refuses every new order — the 운영 마켓메이커's too — with
 * ORDER_INTAKE_CLOSED and no order row, while resting orders stay and their cancel (#178) and the
 * quote and book reads (#179) go on. Read once per order inside its transaction, so a change
 * applies to the orders taken after it. The owner opens it once the settlement's live-order check
 * (#126) and the reconciliation (#93) are deployed; the test environment opens it with a test
 * value (e2e global setup). The first boolean item.
 */
export const ORDER_ACCEPTING_SETTING = defineReleaseSetting({
  key: 'order.accepting',
  label: '주문 접수',
  unit: null,
  description:
    '참이면 새 주문을 받는다(#119, ADR-0107 결정 3). 미정이거나 거짓이면 새 주문을 운영 마켓메이커의 것까지 주문 행 없이 거절하고, 이미 들어와 있는 주문과 그 취소·호가와 주문장 조회는 그대로다. 상태와 상관없이 값이 참일 때만 연다. 바꾼 값은 그 뒤에 들어오는 주문부터 적용한다. 정산의 대기 주문 확인(#126)과 장부 대사(#93)가 배포된 뒤 오너가 연다.',
  schema: z.boolean(),
  approval: { group: 'order_intake' },
});

/**
 * Whether the reading opens order intake: a value of `true`, whatever the status. Undecided and
 * `false` keep it closed (`ORDER_ACCEPTING_SETTING`).
 */
export function isOrderIntakeOpen(reading: ReleaseSettingReading<boolean>): boolean {
  return reading.status !== 'undecided' && reading.value;
}

/** #423, ADR-0274. This switch extends the existing reconciliation safeguards. */
export const RECONCILIATION_AUTO_PAUSE_SETTING = defineReleaseSetting({
  key: 'reconciliation.auto_pause',
  label: '즉시 중단 자동화',
  unit: null,
  description:
    '참이면 배포 뒤 자산·담보 불일치, 중복 지급, 봇 전략 중복 실행, 마감 후 체결을 새로 감지할 때 해당 시장과 봇만 자동으로 중단하고 관리자에게 알린다. 설계 제안·시험값도 참이면 즉시 적용된다. 거짓·미정이면 새 감지는 관리자 알림함에만 남기고 문자·이메일은 보내지 않는다. 기존 장부 대사와 보류·자동 중단은 항상 유지되며 전체 주문 접수는 관리자가 따로 닫는다.',
  schema: z.boolean(),
  approval: { group: 'reconciliation' },
});

/**
 * 주문 속도 제한 (#119, ADR-0112; ADR-0107 결정 1 #177 9항): how many orders one account may submit
 * per minute, across every market. Counts each submission that reaches the order route — not a
 * cancel (#178) — and never the 운영 마켓메이커's, which takes no HTTP route. Whatever the status,
 * a value is used; undecided, no account limit applies and only the address bucket (100 a minute,
 * rate-limit.ts) does. Read per request, so a change applies to the next submission. The test value
 * is 20. An integer, 1 to ORDER_RATE_LIMIT_MAX.
 */
export const ORDER_RATE_LIMIT_SETTING = defineReleaseSetting({
  key: 'order.rate_limit',
  label: '주문 속도 제한',
  unit: '회/분',
  description:
    '한 계정이 1분에 낼 수 있는 주문 수(#119, ADR-0107 #177 9항, 시험값 20). 모든 시장을 합쳐 세고, 주문 제출만 세며 취소는 세지 않는다. 운영 마켓메이커는 세지 않는다. 값이 있으면 상태와 상관없이 쓰고, 미정이면 계정 제한 없이 접속 주소마다 1분 100회 제한만 둔다. 바꾼 값은 그 뒤의 제출부터 적용한다.',
  schema: z.number().int().min(1).max(ORDER_RATE_LIMIT_MAX),
  approval: economic('lower', 'loosen'),
});

/**
 * 가격 보호 폭 표준값 (#119, ADR-0112; ADR-0107 결정 1 #177 2항, ADR-0093 #172 6항): the default
 * width in ticks of a market's 가격 보호 — an IOC order's limit is narrowed to the best opposite
 * quote at intake ± the market's width. A market copies the value when it is created, and its
 * review submission fills a market that has none (`markets.price_protection_ticks`); from the
 * review on the market's value is fixed, and an open market's changes only through the after-open
 * change with a reason. Whatever the status, a value is used; undecided, a market with no width of
 * its own cannot be submitted for review (OPEN_ITEMS_MISSING `priceProtection`, as ADR-0098 7-5's
 * lead close). A change applies to the markets created or submitted after it. The test value is 5.
 * An integer, PRICE_PROTECTION_TICKS_MIN to PRICE_PROTECTION_TICKS_MAX.
 */
export const PRICE_PROTECTION_TICKS_SETTING = defineReleaseSetting({
  key: 'order.price_protection_ticks',
  label: '가격 보호 폭 표준값',
  unit: '틱',
  description:
    '즉시 거래(IOC) 주문의 한도를 접수 때 반대편 최우선 호가에서 이 틱 수 안으로 좁히는 가격 보호 폭의 표준값(#119, ADR-0107 #177 2항, 시험값 5). 시장을 만들 때 이 값을 시장에 복사하고, 값이 없는 시장은 검수 제출 때 넣으며, 검수부터 그 시장의 값이 잠긴다. 거래 중인 시장의 값은 개장 뒤 변경 절차로만 바꾼다. 값이 있으면 상태와 상관없이 쓰고, 미정이면 값이 없는 시장을 검수 제출할 수 없다. 바꾼 값은 그 뒤에 만드는 시장과, 값 없이 만든 초안을 검수 제출할 때부터 적용한다(이미 값을 복사한 초안은 제 값을 지킨다).',
  schema: z.number().int().min(PRICE_PROTECTION_TICKS_MIN).max(PRICE_PROTECTION_TICKS_MAX),
  approval: economic(null),
});

/** #72: suggestions for the first form only. No seed value, copy on read, or market backfill. */
const LIQUIDITY_DEFAULT_RULES =
  '시장별 유동성 설정이 없는 초안의 최초 입력폼에만 제안한다. 값이 있으면 설계 제안·시험값·승인됨 상태를 함께 보이며, 미정인 칸은 관리자가 직접 입력한다. 저장 전까지 시장에 반영하지 않고 기존 저장값을 덮어쓰지 않는다. 여섯 값을 완성하고 최대 손실이 예산 이하인지 확인한 뒤 저장해야 검수·개장할 수 있다. 운영 수치는 별도 승인한다.';
// Keep a top-level string schema: the generic registry input chooses its text editor by type.
// CoinAmount's named JSON $ref would otherwise select a JSON editor and demand quoted input.
const liquidityCoinDefaultSchema = z
  .string()
  .regex(/^[1-9]\d*$/)
  .refine(
    (value) =>
      /^[1-9]\d*$/.test(value) &&
      value.length <= MAX_COIN_AMOUNT.toString().length &&
      BigInt(value) <= MAX_COIN_AMOUNT,
    'must be positive and no greater than MAX_COIN_AMOUNT',
  );
export const MARKET_LIQUIDITY_DEFAULT_SETTINGS = {
  budgetCoin: defineReleaseSetting({
    key: 'market_maker.default_budget_coin',
    label: '시장 유동성 예산 표준값',
    unit: 'Coin',
    description: `양의 정수 Coin을 십진 문자열로 입력한다. ${LIQUIDITY_DEFAULT_RULES}`,
    schema: liquidityCoinDefaultSchema,
    approval: economic(null),
  }),
  maxLossCoin: defineReleaseSetting({
    key: 'market_maker.default_max_loss_coin',
    label: '시장 최대 손실 표준값',
    unit: 'Coin',
    description: `양의 정수 Coin을 십진 문자열로 입력한다. ${LIQUIDITY_DEFAULT_RULES}`,
    schema: liquidityCoinDefaultSchema,
    approval: economic(null),
  }),
  b: defineReleaseSetting({
    key: 'market_maker.default_b',
    label: '시장 곡선 계수 b 표준값',
    unit: '계약',
    description: `역수와 100배가 유한한 양수이며 소수를 허용한다. 손실 보장값이 아니다. ${LIQUIDITY_DEFAULT_RULES}`,
    schema: liquidityCurveBSchema,
    approval: economic(null),
  }),
  levels: defineReleaseSetting({
    key: 'market_maker.default_levels',
    label: '시장 호가 단계 수 표준값',
    unit: '단계',
    description: `1 이상 안전한 정수로 입력한다. ${LIQUIDITY_DEFAULT_RULES}`,
    schema: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    approval: economic(null),
  }),
  quantity: defineReleaseSetting({
    key: 'market_maker.default_quantity',
    label: '시장 단계별 호가 수량 표준값',
    unit: '계약',
    description: `1부터 ${ORDER_QTY_MAX}까지 정수로 입력한다. ${LIQUIDITY_DEFAULT_RULES}`,
    schema: z.number().int().min(1).max(ORDER_QTY_MAX),
    approval: economic(null),
  }),
  safetyTicks: defineReleaseSetting({
    key: 'market_maker.default_safety_ticks',
    label: '시장 안전 간격 표준값',
    unit: '틱',
    description: `0 이상 안전한 정수로 입력한다. ${LIQUIDITY_DEFAULT_RULES}`,
    schema: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    approval: economic(null),
  }),
} as const;
/**
 * 공급 상한 표준값 (#411, ADR-0235; M15-D19·D20, ADR-0215 결정 7·I-3·I-4): the two caps an admin's
 * new liquidity version with the 'M15 운영 규칙' 표시 records — read once, in the saving transaction,
 * as they stand (`setMarketLiquidity` of @buddha/db, any status but 미정), and both or neither: a
 * version made while either is 미정 gets none and its market plans as today (M15-D6,
 * `planMarketMakerQuotes`). No bot cycle reads them, and an unmarked version never takes them.
 * 봇 운영 group (M15-Q7): one admin with a reason, 승인됨 two. Neither halts an opening or a bot
 * (ADR-0232 결정 6): they are not MARKET_MAKER_STAGE_SETTINGS.
 */
const SUPPLY_CAP_RULES =
  'M15 운영 규칙 표시를 고른 새 유동성 버전을 저장할 때 그 버전에 이 값을 적고(상태와 상관없이), 그 시장의 봇은 그 버전의 값으로 호가한다. 두 값이 모두 있어야 적고, 하나라도 미정이면 상한 없이 지금의 호가 계획이다. 이미 만든 버전과 열린 시장은 바뀌지 않는다. 미정이어도 개장과 봇 호가는 멈추지 않는다.';
export const MARKET_MAKER_SUPPLY_CAP_SETTINGS = {
  increase: defineReleaseSetting({
    key: 'market_maker.default_supply_increase_cap',
    label: '위험 증가 공급 상한 표준값',
    unit: '계약',
    description: `YES 쪽·NO 쪽마다 위험을 늘리는 봇 호가의 합(모든 가격대와 취소 대기 포함)의 상한이다. 그 시장의 기본 물량을 넘지 않는다 — 기본 물량보다 크면 기본 물량이 상한이다. 위험 축소 단계에서는 그 상한에 축소 비율을 곱하고, 중단 단계와 손실 한도를 넘은 동안은 0이다. 1부터 ${ORDER_QTY_MAX}까지 정수. ${SUPPLY_CAP_RULES}`,
    schema: z.number().int().min(1).max(ORDER_QTY_MAX),
    approval: { group: 'bot_operation', reduce: 'lower' },
  }),
  decrease: defineReleaseSetting({
    key: 'market_maker.default_supply_decrease_cap',
    label: '위험 감소 공급 상한 표준값',
    unit: '계약',
    description: `YES 쪽·NO 쪽마다 위험을 줄이는 봇 호가 — 재고 불균형을 줄이고 최악 손실을 늘리지 않는 것 — 의 합의 상한이다. YES와 NO 보유가 같아지면(중립) 그 뒤의 호가는 위험 증가로 센다. 1부터 ${ORDER_QTY_MAX}까지 정수. ${SUPPLY_CAP_RULES}`,
    schema: z.number().int().min(1).max(ORDER_QTY_MAX),
    approval: { group: 'bot_operation', reduce: null },
  }),
} as const;

/** 시험 공급 (#420, ADR-0269). A marked version freezes this value independently of #411. */
export const MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING = defineReleaseSetting({
  key: 'market_maker.default_trial_cap',
  label: '시험 공급 상한 표준값',
  unit: '계약',
  description: `시험 공급 승인 1회에 위험을 늘리는 방향의 누적 체결량과 살아 있는 주문 잔량을 YES·NO 합쳐 이 값으로 제한한다. 체결분은 다시 채우지 않고 취소가 확인된 잔량만 한도에서 뺀다. 1부터 ${ORDER_QTY_MAX}까지 정수. 운영안은 5계약이다. M15 운영 규칙을 고른 새 유동성 버전을 저장할 때 공급 상한 두 값과 별개로 이 값을 적는다. 미정이면 그 버전에 상한을 적지 않아 시험 공급을 승인할 수 없다. 이미 만든 버전과 열린 시장은 바뀌지 않는다.`,
  schema: z.number().int().min(1).max(ORDER_QTY_MAX),
  approval: { group: 'bot_operation', reduce: 'lower' },
});

/**
 * #412 (ADR-0215 결정 7·I-4): only the stage basis changes. The three economic settings below
 * still own the thresholds and reduction ratio. Enabling (false → true, 'higher') tightens risk.
 */
export const MARKET_MAKER_USE_PLANNED_RISK_SETTING = defineReleaseSetting({
  key: 'market_maker.use_planned_risk',
  label: '예약 위험 단계의 기준',
  unit: null,
  description:
    'M15 운영 규칙 표시와 공급 상한이 모두 있는 시장에 적용한다. true이면 설계 제안·시험값도 적용하며, 축소 전 상한으로 낼 호가까지 포함한 예약 위험으로 단계를 정한다. false이거나 미정이면 기존처럼 보유 위험으로 정한다. 축소·중단 시작 비율과 축소 수량 비율은 기존 설정을 따른다.',
  schema: z.boolean(),
  approval: { group: 'bot_operation', reduce: 'higher' },
});

/** Global limits (#413, ADR-0215 M15-D22, I-13). Each missing value skips only its check. */
export const MARKET_MAKER_MAX_FUNDED_MARKETS_SETTING = defineReleaseSetting({
  key: 'market_maker.max_funded_markets',
  label: '동시 봇 지원 시장 수 한도',
  unit: '개',
  description:
    '1부터 3까지 정수로 입력한다. 개장부터 봇 자금 회수가 끝날 때까지 M15 운영 규칙 표시와 관계없이 모든 봇 지원 시장을 센다. 정산 뒤에도 회수 전이면 포함한다. 설계 제안·시험값도 적용하며 새 배정으로 한도를 넘으면 개장을 보류한다. 미정이면 시장 수를 검사하지 않는다. 1개로 시작해 첫 시장의 정산·회수와 검증을 마친 뒤 두 관리자의 판단으로 3개로 늘린다.',
  schema: z.number().int().min(1).max(3),
  approval: { group: 'bot_operation', reduce: 'lower' },
});

export const MARKET_MAKER_MAX_ALLOCATED_COIN_SETTING = defineReleaseSetting({
  key: 'market_maker.max_allocated_coin',
  label: '동시 시장 배정 총액 한도',
  unit: 'Coin',
  description:
    '1부터 120,000까지 정수로 입력한다. M15 운영 규칙 표시와 관계없이 봇 자금 회수가 끝나지 않은 모든 시장의 첫 배정액과 증액을 합산한다. 설계 제안·시험값도 적용하며 한도를 넘는 새 배정과 증액을 막는다. 미정이면 배정 총액을 검사하지 않는다. 이미 배정한 자금은 그대로 둔다.',
  schema: z.number().int().min(1).max(120_000),
  approval: { group: 'bot_operation', reduce: 'lower' },
});

/** #414, ADR-0215 I-13. Count every funded market, but gate only marked quotes. */
export const MARKET_MAKER_MAX_RESERVED_LOSS_COIN_SETTING = defineReleaseSetting({
  key: 'market_maker.max_reserved_loss_coin',
  label: '전체 예약 위험 한도',
  unit: 'Coin',
  description:
    '1부터 30,000까지 정수로 입력한다. 모든 봇 지원 시장의 예약 위험을 합산한다. M15 운영 규칙 표시가 있는 시장에서만 한도를 넘도록 위험을 늘리는 봇 호가를 제한한다. 설계 제안·시험값도 적용하며 미정이면 전체 예약 위험을 검사하지 않는다.',
  schema: z.number().int().min(1).max(30_000),
  approval: { group: 'bot_operation', reduce: 'lower' },
});

/** #415, ADR-0215 M15-D21. The initial budget can be raised after an explicit review. */
export const MARKET_MAKER_LOSS_BUDGET_COIN_SETTING = defineReleaseSetting({
  key: 'market_maker.loss_budget_coin',
  label: '베타 누적 운영 손실 예산',
  unit: 'Coin',
  description:
    '1 이상 안전한 정수로 입력한다. 출시 예산은 30,000 Coin이다. 종료 시장의 실현 손실만 더하고 이익으로 상쇄하지 않는다. 여기에 진행 시장의 예약 위험을 더한다. 예산에 닿으면 새 시장 지원과 M15 운영 규칙 표시가 있는 시장의 위험 증가 호가를 중단한다. 위험이 줄어도 자동 재개하지 않는다. 재개하려면 관리자가 검토 후 사유를 적고 중단 당시 예산과 현재 합계보다 큰 금액으로 증액해야 한다. 설계 제안·시험값도 적용하며 미정이면 예산을 검사하지 않는다.',
  schema: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  approval: { group: 'bot_operation', reduce: 'lower' },
});

/** #419, ADR-0268. Two independent signals. Launch values are guidance, never defaults. */
const PROTECTION_SCOPE =
  'M15 운영 규칙 표시가 있는 시장에만 적용한다. 설계 제안·시험값도 적용하며 미정으로 바꿔도 이미 시작한 보호는 풀리지 않는다.';
const FLOW_RULES =
  '관측 시간·최소 체결 수량·방향 편향 기준을 모두 정해야 단기 쏠림 신호를 검사한다.';
const LOSS_RULES = '최악 손실 기준과 지속 시간을 모두 정해야 누적 위험 신호를 검사한다.';

export const MARKET_MAKER_PROTECTION_WINDOW_SECONDS_SETTING = defineReleaseSetting({
  key: 'market_maker.protection_window_seconds',
  label: '단기 쏠림 관측 시간',
  unit: '초',
  description: `현재부터 이 시간만큼 거슬러 봇이 참여한 체결만 집계한다. 출시 기준은 60초다. ${FLOW_RULES} ${PROTECTION_SCOPE}`,
  schema: z.number().int().min(1).max(INT4_MAX),
  approval: { group: 'bot_operation', reduce: 'higher' },
});
export const MARKET_MAKER_PROTECTION_MIN_QTY_SETTING = defineReleaseSetting({
  key: 'market_maker.protection_min_qty',
  label: '단기 쏠림 최소 체결 수량',
  unit: '계약',
  description: `관측 시간 안에 봇이 체결한 계약 수가 이 값 이상이고 방향 편향도 기준 이상이면 보호를 시작한다. 출시 기준은 30계약이다. ${FLOW_RULES} ${PROTECTION_SCOPE}`,
  schema: z.number().int().min(1).max(INT4_MAX),
  approval: { group: 'bot_operation', reduce: 'lower' },
});
export const MARKET_MAKER_PROTECTION_BIAS_BP_SETTING = defineReleaseSetting({
  key: 'market_maker.protection_bias_bp',
  label: '단기 쏠림 방향 편향 기준',
  unit: 'bp',
  description: `두 방향의 봇 체결 수량 차이의 절댓값을 전체 봇 체결 수량으로 나눈 비율이다. YES 매도와 NO 매수는 같은 방향으로 센다. 출시 기준은 8,000bp(80%)다. ${FLOW_RULES} ${PROTECTION_SCOPE}`,
  schema: z.number().int().min(1).max(10_000),
  approval: { group: 'bot_operation', reduce: 'lower' },
});
export const MARKET_MAKER_PROTECTION_LOSS_COIN_SETTING = defineReleaseSetting({
  key: 'market_maker.protection_loss_coin',
  label: '누적 위험 최악 손실 기준',
  unit: 'Coin',
  description: `봇의 보유 자산으로 계산한 최악 손실이 기준 미만에서 기준 이상으로 올라간 때부터 지속 시간을 잰다. 미체결 주문은 제외한다. 출시 기준은 3,500 Coin이다. ${LOSS_RULES} ${PROTECTION_SCOPE}`,
  schema: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  approval: { group: 'bot_operation', reduce: 'lower' },
});
export const MARKET_MAKER_PROTECTION_HOLD_SECONDS_SETTING = defineReleaseSetting({
  key: 'market_maker.protection_hold_seconds',
  label: '누적 위험 지속 시간',
  unit: '초',
  description: `보유 자산의 최악 손실이 기준 이상인 상태가 이 시간 이상 이어지면 보호를 시작한다. 출시 기준은 3초다. ${LOSS_RULES} ${PROTECTION_SCOPE}`,
  schema: z.number().int().min(1).max(INT4_MAX),
  approval: { group: 'bot_operation', reduce: 'lower' },
});
export const MARKET_MAKER_PROTECTION_SETTINGS = {
  windowSeconds: MARKET_MAKER_PROTECTION_WINDOW_SECONDS_SETTING,
  minQty: MARKET_MAKER_PROTECTION_MIN_QTY_SETTING,
  biasBp: MARKET_MAKER_PROTECTION_BIAS_BP_SETTING,
  lossCoin: MARKET_MAKER_PROTECTION_LOSS_COIN_SETTING,
  holdSeconds: MARKET_MAKER_PROTECTION_HOLD_SECONDS_SETTING,
} as const;

/** #421, ADR-0270. Both pass conditions and the observation window are independent settings. */
const TRIAL_OBSERVATION_RULES =
  'M15 운영 규칙이 적용된 시장에서 세 값을 모두 정한 뒤 처음 걸린 시험 호가부터 관측한다. 그때의 시간과 기준을 유지하며 이전 체결은 세지 않는다. 통과한 뒤에도 관리자가 확대하기 전까지 시험 공급 상한을 유지한다.';
export const MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS = {
  windowSeconds: defineReleaseSetting({
    key: 'market_maker.trial_window_seconds',
    label: '시험 공급 관측 시간',
    unit: '초',
    description: `시험 공급을 관측할 최대 시간이다. 마감 전에 체결 수량과 편향 조건을 모두 충족하면 즉시 통과한다. 출시 기준은 60초다. ${TRIAL_OBSERVATION_RULES}`,
    schema: z.number().int().min(1).max(INT4_MAX),
    approval: { group: 'bot_operation', reduce: 'lower' },
  }),
  minQty: defineReleaseSetting({
    key: 'market_maker.trial_min_qty',
    label: '시험 공급 최소 체결 수량',
    unit: '계약',
    description: `위험을 줄이는 방향도 포함해 관측 중 봇의 실제 체결 수량이 이 값 이상이어야 한다. 출시 기준은 10계약이다. ${TRIAL_OBSERVATION_RULES}`,
    schema: z.number().int().min(1).max(INT4_MAX),
    approval: { group: 'bot_operation', reduce: 'higher' },
  }),
  biasBp: defineReleaseSetting({
    key: 'market_maker.trial_bias_bp',
    label: '시험 공급 방향 편향 상한',
    unit: 'bp',
    description: `관측 중 두 방향의 봇 체결 수량 차이의 절댓값을 전체 봇 체결 수량으로 나눈 비율이 이 값 이하여야 한다. 0이면 두 수량이 같아야 한다. 출시 기준은 4,000bp(40%)다. ${TRIAL_OBSERVATION_RULES}`,
    schema: z.number().int().min(0).max(10_000),
    approval: { group: 'bot_operation', reduce: 'lower' },
  }),
} as const;

/** Global risk stages (#129). No initial value or economic default is inferred. */
export const MARKET_MAKER_REDUCE_AT_BP_SETTING = defineReleaseSetting({
  key: 'market_maker.reduce_at_bp',
  label: '마켓메이커 축소 시작 비율',
  unit: 'bp',
  description:
    '최대 손실 한도에 대한 위험 비율이 이 값에 이르면 호가 수량을 축소한다. 10,000bp는 100%다. 값이 있으면 설계 제안·시험값을 포함해 상태와 상관없이 적용한다. 세 단계 설정 중 하나라도 미정이거나 축소 시작 비율이 중단 시작 비율보다 크면 봇 호가를 실행하지 않는다. 기존 주문 접수와 시장 보류 조건을 우회하지 않는다.',
  schema: z.number().int().min(0).max(10_000),
  approval: economic('lower', 'stop', 'reduceAtBp'),
});
export const MARKET_MAKER_HALT_AT_BP_SETTING = defineReleaseSetting({
  key: 'market_maker.halt_at_bp',
  label: '마켓메이커 중단 시작 비율',
  unit: 'bp',
  description:
    '최대 손실 한도에 대한 위험 비율이 이 값에 이르면 위험을 늘리는 봇 호가를 중단한다. 10,000bp는 100%다. 축소 시작 비율 이상이어야 한다. 값이 있으면 상태와 상관없이 적용하고, 세 단계 설정 중 하나라도 미정이거나 조합이 잘못되면 봇 호가를 실행하지 않는다. 이 위험 단계는 관리자가 정지한 봇을 재개시키지 않는다.',
  schema: z.number().int().min(0).max(10_000),
  approval: economic('lower', 'stop', 'haltAtBp'),
});
export const MARKET_MAKER_REDUCE_RATIO_BP_SETTING = defineReleaseSetting({
  key: 'market_maker.reduce_ratio_bp',
  label: '마켓메이커 축소 수량 비율',
  unit: 'bp',
  description:
    '축소 단계에서 기존 호가 수량에 곱할 비율이다. 0~5,000bp(최대 50%)이며 0이면 수량을 내지 않는다. 값이 있으면 상태와 상관없이 적용하고, 세 단계 설정 중 하나라도 미정이거나 조합이 잘못되면 봇 호가를 실행하지 않는다. 정해지지 않은 비율을 임의의 기본값으로 채우지 않는다.',
  schema: z.number().int().min(0).max(5_000),
  approval: economic('lower', 'stop', 'reduceRatioBp'),
});

/**
 * The keys whose 미정 or wrong combination holds the opening and stops bot quotes (ADR-0124 결정 4,
 * docs/SETTINGS.md '마켓메이커 위험 단계 설정'): exactly these three, which
 * `readMarketMakerStageSettings` (@buddha/db) reads for the open, the bot cycle and the 재개. No
 * other key joins them (#410, ADR-0232 결정 6; ADR-0215 결정 7 'ADR-0124 결정 4와 다르다'): a key
 * that M15 registers keeps today's behaviour while 미정 (M15-D6) and never holds an opening or
 * stops a bot. release-settings.test.ts freezes the registry as #410 found it: every key
 * registered after #410, whatever its name, must be listed in its M15_KEEPS_TODAY and never added
 * here; of the keys before it, those of the market maker and realtime namespaces are sorted into
 * these three or the 'keeps today's behaviour' list.
 */
export const MARKET_MAKER_STAGE_SETTINGS = [
  MARKET_MAKER_REDUCE_AT_BP_SETTING,
  MARKET_MAKER_HALT_AT_BP_SETTING,
  MARKET_MAKER_REDUCE_RATIO_BP_SETTING,
] as const;

/** Current human concentration (#182); 5 is a test example, never a launch default. */
export const MARKET_MAKER_CONCENTRATION_TOP_N_SETTING = defineReleaseSetting({
  key: 'market_maker.concentration_top_n',
  label: '마켓메이커 보유 집중도 상위 인원',
  unit: '명',
  description:
    '관리자 지표에서 결과별 미정산 계약을 많이 보유한 사람 상위 N명을 닉네임과 관리자 계정 링크로 표시한다. 잠긴 보유를 포함하고 봇은 제외한다. 양의 정수이며 값이 있으면 상태와 상관없이 적용한다. 미정이면 상위 명단과 그 비율을 계산하지 않는다. 시험 예시 5를 기본값으로 넣지 않으며 거래·위험 한도를 바꾸지 않는다.',
  schema: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  approval: OBSERVATION,
});

/**
 * #424 (ADR-0215 결정 7·I-6): only an approved value starts the clock on a new marked bot
 * order. Whole seconds within a signed 32-bit integer keep the deadline representable when
 * converted to milliseconds and added to the database time. N07 §6.1's 10 s is a test value.
 */
export const BOT_ORDER_TTL_SECONDS_SETTING = defineReleaseSetting({
  key: 'realtime.bot_order_ttl_seconds',
  label: '봇 주문 유효기간',
  unit: '초',
  description:
    '승인됨일 때만 M15 운영 규칙 표시가 있는 시장의 새 봇 지정가 주문에 적용한다. DB 시각으로 주문을 만들거나 갱신한 뒤 이 시간이 지나면 호가창과 체결에서 제외한다. 미정·설계 제안·시험값이면 새 주문에 유효기간을 붙이지 않는다. 이 값을 승인하거나 승인된 값을 변경·해제하면 해당 시장의 기존 봇 주문은 취소되고 대기 순서를 잃는다.',
  schema: z.number().int().min(1).max(INT4_MAX),
  approval: { group: 'bot_operation', reduce: 'lower' },
});

/** #425. Both clocks stay off until separately approved (ADR-0215 I-6). */
export const BOT_ORDER_RENEW_SECONDS_SETTING = defineReleaseSetting({
  key: 'realtime.bot_order_renew_seconds',
  label: '봇 주문 유효기간 갱신 시점',
  unit: '초',
  description:
    'M15 시장에서 주문 생성 또는 직전 갱신 후 이 시간이 지나면 기존 봇 주문의 기한을 늘린다. 거래 중이고 봇이 정상이며 갱신 시점과 유효기간이 모두 승인됨일 때만 적용한다. 갱신 시점은 유효기간보다 짧아야 한다. 일상적인 갱신은 주문 번호와 대기 순서를 유지한다. 이 설정을 승인하거나 승인된 값을 변경·해제하면 기존 봇 주문은 취소된다.',
  schema: z.number().int().min(1).max(INT4_MAX),
  approval: { group: 'bot_operation', reduce: null },
});

export const RECALC_BATCH_MS_SETTING = defineReleaseSetting({
  key: 'realtime.recalc_batch_ms',
  label: '봇 일반 재계산 묶음',
  unit: '밀리초',
  description:
    '승인됨일 때만 M15 시장별로 첫 변경부터 이 시간 안의 일반 갱신을 한 번에 계산한다. 위험 증가 차단과 마감은 기다리지 않는다. 미정·설계 제안·시험값이면 기존 주기를 유지한다. 이 설정을 승인하거나 승인된 값을 변경·해제하면 기존 봇 주문은 취소된다.',
  schema: z.number().int().min(1).max(INT4_MAX),
  approval: { group: 'bot_operation', reduce: null },
});

/** #426. Applying or withdrawing these approved timings cancels outstanding maker quotes. */
export const MARKET_MAKER_TIMING_SETTINGS = [
  BOT_ORDER_TTL_SECONDS_SETTING,
  BOT_ORDER_RENEW_SECONDS_SETTING,
  RECALC_BATCH_MS_SETTING,
] as const;

/** #98: no values/defaults; duration bound is the JavaScript Date range in whole seconds. */
const anomalyCountSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const anomalySecondsSchema = z.number().int().min(1).max(8_640_000_000_000);
export const TRADING_ANOMALY_SETTINGS = {
  pairCount: defineReleaseSetting({
    key: 'trading_anomaly.pair_min_fills',
    label: '사람 쌍 반복 최소 체결 수',
    unit: '건',
    description:
      '같은 시장의 같은 두 사람 체결이 시간창 안에서 이 수 이상이면 검토 후보로 표시한다. 방향은 합치고 MM 상대 반복만으로 후보를 만들지 않는다. 값이 있으면 상태와 관계없이 적용하며 미정이면 계산하지 않는다. 자동 판정이나 조치는 없다.',
    schema: anomalyCountSchema,
    approval: OBSERVATION,
  }),
  pairWindow: defineReleaseSetting({
    key: 'trading_anomaly.pair_window_seconds',
    label: '사람 쌍 반복 시간창',
    unit: '초',
    description:
      '같은 사람 쌍 반복을 묶는 최대 시간이다. 조회기간보다 길면 잘못된 설정으로 표시한다. 양의 정수이며 명시한 값만 사용하고 기본값은 없다.',
    schema: anomalySecondsSchema,
    approval: OBSERVATION,
  }),
  pairLookback: defineReleaseSetting({
    key: 'trading_anomaly.pair_lookback_seconds',
    label: '사람 쌍 반복 조회기간',
    unit: '초',
    description:
      '조회 기준시각부터 과거 이 기간의 원체결을 계산한다. 양의 정수이며 미정이면 계산하지 않는다. 기술적 조회 상한으로 잘린 결과는 일부 자료라고 표시한다.',
    schema: anomalySecondsSchema,
    approval: OBSERVATION,
  }),
  roundTripCount: defineReleaseSetting({
    key: 'trading_anomaly.round_trip_min_pairs',
    label: '단기 왕복 최소 체결쌍 수',
    unit: '쌍',
    description:
      '같은 사람·시장·계약의 반대 방향 체결을 시간순 FIFO로 수량 대응한 서로 다른 원체결ID쌍을 센다. 동일 쌍은 한 번만 세고 분할 체결은 쌍 수에 영향을 준다. MM 상대 사람 왕복도 포함한다. 값이 있을 때만 후보를 계산하며 자동 판정이나 조치는 없다.',
    schema: anomalyCountSchema,
    approval: OBSERVATION,
  }),
  roundTripWindow: defineReleaseSetting({
    key: 'trading_anomaly.round_trip_window_seconds',
    label: '단기 왕복 시간창',
    unit: '초',
    description:
      '한 후보에 포함된 왕복 체결쌍의 시작부터 끝까지 최대 시간이다. 조회기간보다 길면 잘못된 설정으로 표시한다. 양의 정수이며 명시한 값만 사용한다.',
    schema: anomalySecondsSchema,
    approval: OBSERVATION,
  }),
  roundTripLookback: defineReleaseSetting({
    key: 'trading_anomaly.round_trip_lookback_seconds',
    label: '단기 왕복 조회기간',
    unit: '초',
    description:
      '조회 기준시각부터 과거 이 기간의 사람 매수·매도 원체결을 계산한다. 양의 정수이며 미정이면 계산하지 않는다. 기술적 조회 상한으로 잘린 결과는 일부 자료라고 표시한다.',
    schema: anomalySecondsSchema,
    approval: OBSERVATION,
  }),
} as const;

/**
 * What both price-alert items' descriptions end with (#146, ADR-0183; 146-4, 146-9): the two apply
 * together and only while both are '승인됨'.
 */
const PRICE_ALERT_RULES =
  '두 값이 모두 승인됨일 때만 알리고, 하나라도 미정·설계 제안·시험값이면 아무에게도 알리지 않는다(146-4). 시장가격을 바꾼 주문 접수마다 두 값을 한 번에 읽고, 바꾼 값은 그 뒤의 체결부터 적용한다. 회원 화면은 승인된 두 값을 켜는 곳 옆에 보인다(146-9).';

/**
 * 가격 변동 알림 임계값 (#146, ADR-0183; owner answers 146-3, 146-4, 146-6, 146-11): how many %p
 * the 시장가격 must stand away from the price 24 hours before, up or down alike, for a watched
 * market's opted-in watchers to be told — judged on each intake whose fills changed the price, by
 * the 24시간 badge's own calculation (no fill 24 hours before, no alert). Read with the interval in
 * one statement inside that intake (@buddha/db `readPriceAlertRule`), and applied only while both
 * are '승인됨' (146-4, `priceAlertRule`). Registered with no value (146-13): the values come with a
 * later record-table ADR. The economic group with no one-admin direction and 미정 stopping the
 * alerts (146-14, as `market.lead_close_gap`): a value-to-value change is two admins', 미정 or a
 * step down from '승인됨' one. An integer, 1 to 98 (the largest change between two prices of 1..99).
 */
export const PRICE_ALERT_THRESHOLD_SETTING = defineReleaseSetting({
  key: 'price_alert.threshold_pp',
  label: '가격 변동 알림 임계값',
  unit: '%p',
  description: `관심 시장에서 체결로 시장가격(YES 기준)이 바뀌었을 때, 24시간 전 시장가격보다 이 값 이상 오르거나 내려 있으면 그 시장의 가격 변동 알림을 켠 회원에게 알린다(#146, 146-3·146-11 — 위아래 같은 값). 시장 상세의 24시간 배지와 같은 계산이고, 24시간 전까지 체결이 없으면 알리지 않는다. 정수 1–98(98은 가격 1–99에서 가장 큰 변화). ${PRICE_ALERT_RULES}`,
  schema: z.number().int().min(PRICE_ALERT_THRESHOLD_MIN_PP).max(PRICE_ALERT_THRESHOLD_MAX_PP),
  approval: economic(null),
});

/**
 * 가격 변동 알림 재알림 간격 (#146, ADR-0183; owner answers 146-4, 146-10, 146-13): the hours that
 * must pass before the same member is told of the same market again — the only limit (146-10: no
 * daily cap per member). Counted from the member's own `market_price_moved` notifications of that
 * market (no other store), so at most 24 hours: `retention.notifications` may be as short as one
 * day (PRICE_ALERT_INTERVAL_MAX_HOURS, 146-13). Read, approved and grouped as the threshold
 * (146-4, 146-14). An integer, 1 to 24.
 */
export const PRICE_ALERT_INTERVAL_SETTING = defineReleaseSetting({
  key: 'price_alert.interval_hours',
  label: '가격 변동 알림 재알림 간격',
  unit: '시간',
  description: `같은 회원에게 같은 시장의 가격 변동 알림을 다시 보내기 전에 지나야 하는 시간(#146, 146-10 — 회원별 하루 상한은 없다). 회원의 알림함에 남은 그 시장의 가격 변동 알림으로 세는데, 알림 보존기간이 1일까지 짧아질 수 있어 정수 1–24시간이다 — 24시간보다 긴 간격은 다른 저장이 있어야 한다. ${PRICE_ALERT_RULES}`,
  schema: z.number().int().min(PRICE_ALERT_INTERVAL_MIN_HOURS).max(PRICE_ALERT_INTERVAL_MAX_HOURS),
  approval: economic(null),
});

/** #146's two, as the producer and the member answers read them together (`readPriceAlertRule`). */
export const PRICE_ALERT_SETTINGS = {
  thresholdPp: PRICE_ALERT_THRESHOLD_SETTING,
  intervalHours: PRICE_ALERT_INTERVAL_SETTING,
} as const;

// #432 (ADR-0237): a USD cap in whole cents. At most 10^11 cents (safe as a JS integer),
// or 10^18 nanodollars (fits PostgreSQL bigint). The upper bound is a storage limit only.
const claudeUsdSchema = z.number().min(0.01).max(1_000_000_000).multipleOf(0.01);
const CLAUDE_REQUIREMENTS =
  '실제 호출에는 API 키가 필요하며 생성 켜기(true), 분류 모델, 하루·월 비용 상한이 모두 승인됨이어야 한다.';

/** Claude generation (#432). The model choice affects only the 15-minute classification. */
export const CLAUDE_GENERATION_SETTINGS = {
  enabled: defineReleaseSetting({
    key: 'claude.enabled',
    label: 'Claude 생성 켜기',
    unit: null,
    description: `true로 켜고 false로 끈다(#432). ${CLAUDE_REQUIREMENTS}`,
    schema: z.boolean(),
    approval: { group: 'claude' },
  }),
  model: defineReleaseSetting({
    key: 'claude.model',
    label: 'Claude 이슈 분류 모델',
    unit: null,
    description: `15분마다 이슈를 분류할 때 claude-haiku-5-5 또는 claude-opus-5-5를 쓴다. 초안 작성·자동 검증·주간 편성은 항상 claude-opus-5-5로 한다(#432). ${CLAUDE_REQUIREMENTS}`,
    schema: z.enum(['claude-haiku-5-5', 'claude-opus-5-5']),
    approval: { group: 'claude' },
  }),
  dailyUsd: defineReleaseSetting({
    key: 'claude.daily_usd',
    label: 'Claude 하루 비용 상한',
    unit: 'USD',
    description: `하루 동안 Claude 호출에 쓸 수 있는 금액이다. 미국 달러로 소수점 아래 두 자리까지 입력한다(#432). ${CLAUDE_REQUIREMENTS}`,
    schema: claudeUsdSchema,
    approval: { group: 'claude' },
  }),
  monthlyUsd: defineReleaseSetting({
    key: 'claude.monthly_usd',
    label: 'Claude 월 비용 상한',
    unit: 'USD',
    description: `한 달 동안 Claude 호출에 쓸 수 있는 금액이다. 미국 달러로 소수점 아래 두 자리까지 입력한다(#432). ${CLAUDE_REQUIREMENTS}`,
    schema: claudeUsdSchema,
    approval: { group: 'claude' },
  }),
} as const;

/** #441. Only general issue drafts use this count. The four common prerequisites stay separate. */
export const CLAUDE_DAILY_DRAFT_LIMIT = defineReleaseSetting({
  key: 'claude.daily_draft_limit',
  label: '일반 이슈 하루 초안 상한',
  unit: '개',
  description:
    '한국 시간(KST) 기준 하루에 새로 만들 일반 이슈 초안 수를 정한다. 승인됨일 때만 초안을 만들고 상한에 도달하면 남은 이슈는 다음 날로 미룬다. 10개는 설계 제안이며 초기값은 없다. 미정·설계 제안·시험값이면 일반 이슈 초안 생성만 꺼진다.',
  schema: z.number().int().min(1).max(INT4_MAX),
  approval: { group: 'claude' },
});

/**
 * A retention period (#184, retention.ts): whole days, 1 to RETENTION_PERIOD_MAX_DAYS. Days, the
 * unit every count of this project's periods uses (a day is 24 hours of the database clock), so
 * one value says exactly when a record is due; a year is entered as its days.
 */
const retentionDaysSchema = z.number().int().min(1).max(RETENTION_PERIOD_MAX_DAYS);

/**
 * What every retention item's description ends with: the rules ADR-0069 decision 7 and ADR-0055 set
 * for all of them.
 */
const RETENTION_RULES =
  '상태가 승인됨일 때만 지우고, 미정·설계 제안·시험값이면 지우지 않는다(보존된다). 매일 한 번 처리하고 바꾼 값은 그 뒤의 처리부터 적용한다. 처리마다 종류·건수·시각을 운영 기록으로 남기고, 오류로 끝내지 못한 종류는 실패로 남긴다.';

/**
 * 동의 기록의 보존기간 (#184): a withdrawn account's consent records (`consent_records`, ADR-0072 —
 * the item, the version, the answer, the time, the client address and the browser), deleted once
 * this period has passed since the withdrawal. A live account's records are its standing consent:
 * never deleted.
 */
export const CONSENT_RECORDS_RETENTION_SETTING = defineReleaseSetting({
  key: 'retention.consent_records',
  label: '동의 기록 보존기간',
  unit: '일',
  description: `탈퇴한 계정의 약관 동의 기록(항목·판·동의 여부·시각·접속 주소·브라우저)을 탈퇴 시각부터 이 기간이 지나면 지운다(#184). 탈퇴하지 않은 계정의 기록은 지우지 않는다. ${RETENTION_RULES}`,
  schema: retentionDaysSchema,
  approval: RETENTION,
});

/**
 * 본인확인 기록의 보존기간 (#184): a withdrawn account's code sends (`phone_verification_codes`,
 * ADR-0070 — the number, the real name, the code's hash, the times and the client address, kept in
 * plain text past the withdrawal by the owner's exception to #57-18), deleted once this period has
 * passed since the withdrawal. A live account keeps them.
 */
export const PHONE_VERIFICATION_RECORDS_RETENTION_SETTING = defineReleaseSetting({
  key: 'retention.phone_verification_records',
  label: '본인확인 기록 보존기간',
  unit: '일',
  description: `탈퇴한 계정의 휴대전화 본인확인 발송 기록(번호·실명·인증번호의 해시·시각·접속 주소)을 탈퇴 시각부터 이 기간이 지나면 지운다(#184). 탈퇴하지 않은 계정의 기록은 지우지 않는다. ${RETENTION_RULES}`,
  schema: retentionDaysSchema,
  approval: RETENTION,
});

/**
 * 지운 글 원문의 보존기간 (#184): what an author deleted — a post, a 댓글 or a 대댓글 — emptied once
 * this period has passed since the deletion (since the withdrawal for a withdrawn author), with the
 * images only it used; and, with the same period (ADR-0069 decision 7), each operator-only earlier
 * version of a post or a comment, deleted once the period has passed since an edit replaced it,
 * whether or not the author withdrew, with the images only those versions used — save that a
 * withdrawn member's post or comment an operator still hides loses what is left of its versions
 * when its content is emptied under the 신고·제재 period, whatever this item's status or value
 * (owner decision 2026-10-24 (2차) 2: undecided, it keeps every other version). Nothing about an
 * item a pending report is about, or a pending account restriction request cites, is deleted until
 * it is processed, decided or retracted (owner decisions 2026-10-24 4 and 12); the period still
 * counts from the deletion or the replacement.
 */
export const DELETED_POSTS_RETENTION_SETTING = defineReleaseSetting({
  key: 'retention.deleted_posts',
  label: '지운 글 원문·수정 이력 보존기간',
  unit: '일',
  description: `작성자가 지운 근거 글·댓글·대댓글의 원문(그것만 쓰던 이미지 포함)을 지운 시각부터(탈퇴한 작성자는 탈퇴 시각부터), 글·댓글의 운영자 전용 수정 이력(이전 내용과 그것만 쓰던 이미지)을 바뀐 시각부터 이 기간이 지나면 지운다(#184). 탈퇴한 회원의 글·댓글 가운데 운영자가 숨긴 채로 남은 것의 수정 이력은 이 항목의 상태·값과 상관없이 그 내용을 비울 때('신고·제재 기록 보존기간') 함께 지운다. 처리 중인 신고가 있는 글·댓글과 결정을 기다리는 계정 제한 요청이 근거로 든 글·댓글의 것은 신고가 처리되거나 요청이 결정·철회될 때까지 지우지 않는다(기간은 그대로 지운 시각·바뀐 시각부터 센다). ${RETENTION_RULES}`,
  schema: retentionDaysSchema,
  approval: RETENTION,
});

/**
 * 신고·제재 기록의 보존기간 (#184): the reports a withdrawn account sent or a withdrawn member received
 * (owner decision 2026-10-24 1), and the actions on a withdrawn member (warnings, hidings, the
 * profile actions — nickname reset, 소개 clearing, image removal — and writing and account
 * restrictions, with their end changes and their approval requests), deleted once this period has
 * passed since the later of the withdrawal and the processing (ADR-0069 decision 7). A withdrawn
 * member's post or comment an operator still hides is emptied then, as a deleted original is, and
 * its hiding deleted with it — it stays hidden (owner decision 2026-10-24 3) — and so is its
 * operator-only edit history, with the images only that used, whatever the edit history's own
 * period (owner decision 2026-10-24 (2차) 2). A pending one, and a
 * restriction that has not ended, are kept; so are a live member's actions and the reports between
 * live accounts (owner decision 2026-10-24 2). What a profile action took away is the removed
 * items' period (REMOVED_PROFILE_ITEMS_RETENTION_SETTING); its action stays while that is kept.
 * #187's repeated-link review list (`link_flags`, ADR-0083) follows this period too, whoever wrote
 * the items it names: each entry from the later of its flagging and the operator's '확인함' mark
 * that covered it (owner decision 2026-10-24 13) — the mark itself, with the link, is an
 * operational record and stays (owner decision 2026-10-22 (2차) 3). A withdrawn account's 판정
 * 이의 (#175, ADR-0104; ADR-0087 (6)) decided, retracted or closed by a correction (정정으로 종결,
 * #176, ADR-0105) follows it too, from the later of the withdrawal and the decision, the
 * retraction or the closing: its links and reason are emptied in place, so the count and the
 * statuses stay; a pending one is kept, and so is an accepted one while its version is the
 * market's current one (it waits for its correction).
 */
export const MODERATION_RECORDS_RETENTION_SETTING = defineReleaseSetting({
  key: 'retention.moderation_records',
  label: '신고·제재 기록 보존기간',
  unit: '일',
  description: `탈퇴한 계정이 낸 신고, 탈퇴한 회원이 받은 신고와 조치(경고·숨김·닉네임 강제 변경·소개 비우기·프로필 이미지 삭제·작성 제한·계정 제한과 그 감경·해제·승인 요청)를 탈퇴 시각과 처리 시각 가운데 늦은 쪽부터 이 기간이 지나면 지운다(#184). 탈퇴한 회원의 글·댓글 가운데 운영자가 숨긴 채로 남은 것은 지운 원문처럼 내용을 비우고(글은 계속 숨긴 채) 그 수정 이력(이전 내용과 그것만 쓰던 이미지)과 숨김 조치도 함께 지운다. 프로필 조치가 가져간 항목 자체는 '운영자가 지운 프로필 항목 보존기간'을 따르고, 그 항목이 남아 있는 동안 조치도 남는다. 탈퇴한 계정이 낸 판정 이의(#175)는 기각·수용되거나 철회된 것과 정정으로 종결된 것(#176)의 근거 링크와 사유를 탈퇴 시각과 처리·철회·종결 시각 가운데 늦은 쪽부터 이 기간이 지나면 비운다(이의 건수와 처리 상태는 남는다). 처리 중인 신고·요청이 있는 것, 끝나지 않은 제한과 검토 중이거나 수용해 정정을 기다리는 판정 이의는 지우지 않는다. 탈퇴하지 않은 회원이 받은 조치와 탈퇴하지 않은 계정끼리의 신고는 지우지 않는다. 반복 링크 검토 목록의 항목은 작성자의 탈퇴와 상관없이 탐지된 시각과 '확인함'으로 표시된 시각 가운데 늦은 쪽부터 이 기간이 지나면 지운다('확인함' 운영 기록과 그 주소는 남는다). ${RETENTION_RULES}`,
  schema: retentionDaysSchema,
  approval: RETENTION,
});

/**
 * 운영자가 지운 프로필 항목의 보존기간 (#184): the nickname, 소개 or profile image an operator took
 * away (#37-10, `profile_item_removals` — the image's row and object), deleted once this period has
 * passed since the action (since the withdrawal for a withdrawn member).
 */
export const REMOVED_PROFILE_ITEMS_RETENTION_SETTING = defineReleaseSetting({
  key: 'retention.removed_profile_items',
  label: '운영자가 지운 프로필 항목 보존기간',
  unit: '일',
  description: `운영자가 지운 닉네임·소개·프로필 이미지를 지운 시각부터(탈퇴한 회원은 탈퇴 시각부터) 이 기간이 지나면 지운다(#184). ${RETENTION_RULES}`,
  schema: retentionDaysSchema,
  approval: RETENTION,
});

/**
 * 시장 제안 기록의 보존기간 (#77, ADR-0089; ADR-0087's owner decision 2026-10-24 13 and 결과 5): a
 * withdrawn account's market proposals (`market_proposals` — the form as submitted, the keyed hash of
 * the number, the status, the operators' reasons, memos and internal memo), deleted once this period
 * has passed since the later of the withdrawal and the end of their processing — the 채택 or 반려,
 * a market linked to a 채택 later, or the 철회 (ADR-0069 decision 7). One waiting for the operators
 * (접수, 검토) is never deleted: the operators still review it (decision 4 #140). A live account's
 * proposals are its own record: never. Who reviewed and decided stays in the operational records
 * (`admin_actions`), with no period.
 */
export const MARKET_PROPOSALS_RETENTION_SETTING = defineReleaseSetting({
  key: 'retention.market_proposals',
  label: '시장 제안 기록 보존기간',
  unit: '일',
  description: `탈퇴한 계정의 시장 제안(낸 양식·상태·반려 사유와 설명·채택 메모·운영자 내부 메모)을 탈퇴 시각과 처리가 끝난 시각(채택·반려, 채택 뒤 나중에 이은 시장, 철회) 가운데 늦은 쪽부터 이 기간이 지나면 지운다(#77). 처리를 기다리는 제안(접수·검토)과 탈퇴하지 않은 계정의 제안은 지우지 않는다. ${RETENTION_RULES}`,
  schema: retentionDaysSchema,
  approval: RETENTION,
});

/**
 * 알림 보존기간 (#53, ADR-0157; owner answers 53-7 and 53-10): every account's notifications —
 * type, parameters, target, whether read and 발생 시각, with the dedupe keys of the events they
 * hold — deleted once this period has passed since their 발생 시각, read or not. A merged one
 * counts from its latest event (its 발생 시각 rises with each, 134-2): the age the member sees on
 * the row. A closed account's notifications are deleted whole by the closure (53-7), not here.
 */
export const NOTIFICATIONS_RETENTION_SETTING = defineReleaseSetting({
  key: 'retention.notifications',
  label: '알림 보존기간',
  unit: '일',
  description: `알림함의 알림(유형·내용·대상·읽음 여부·발생 시각)을 발생 시각(묶인 알림은 묶인 사건 가운데 가장 늦은 시각)부터 이 기간이 지나면 읽음 여부와 상관없이 지운다(#53). 탈퇴한 계정의 알림은 탈퇴할 때 모두 지운다. ${RETENTION_RULES}`,
  schema: retentionDaysSchema,
  approval: RETENTION,
});

/**
 * 방문 기록 보존기간 (#151, ADR-0170; owner answer 151-5, ADR-0167 결정 6 and 결정 8의 8): every
 * account's market-detail visit rows (`market_visits` — account, market and Korean date, nothing
 * else), deleted once this period has passed since 00:00 KST of the visit's date. A closure deletes
 * none of them: a closed account's rows stay linked to it, for the metrics, until their period has
 * passed. Registered with no value — the owner enters it in /admin/settings, and nothing is deleted
 * before it is approved (151-5). The key is never renamed after deploy (docs/SETTINGS.md).
 */
export const MARKET_VISITS_RETENTION_SETTING = defineReleaseSetting({
  key: 'retention.market_visits',
  label: '방문 기록 보존기간',
  unit: '일',
  description: `모든 계정의 시장 상세 방문 기록(계정·시장·한국 날짜, #151)을 조회한 한국 날짜의 0시(KST)부터 이 기간이 지나면 지운다. 탈퇴한 계정의 기록도 탈퇴로 지우지 않고 이 기간까지 둔다. ${RETENTION_RULES}`,
  schema: retentionDaysSchema,
  approval: RETENTION,
});

/**
 * 만료 세션 보존기간 (#339, ADR-0181; owner answers 339-1 and 339-2): every account's better-auth
 * sessions (`session` — the token, the IP address and the browser it was made with), deleted once
 * this period has passed since their expiry (`expires_at`). A session is deleted at once when its
 * member signs out, when its account is closed, or when an expired cookie comes back; this is for
 * the expired ones nobody returns to. Registered with no value, in the retention group's approval
 * rule (339-2): nothing is deleted before two admins approve one. The key is never renamed after
 * deploy (docs/SETTINGS.md).
 */
export const EXPIRED_SESSIONS_RETENTION_SETTING = defineReleaseSetting({
  key: 'retention.expired_sessions',
  label: '만료 세션 보존기간',
  unit: '일',
  description: `모든 계정의 로그인 세션(접속 주소·브라우저)을 만료 시각부터 이 기간이 지나면 지운다(#339). 로그아웃한 세션과 탈퇴한 계정의 세션은 그때 바로 지운다. ${RETENTION_RULES}`,
  schema: retentionDaysSchema,
  approval: RETENTION,
});

/** The retention items by period (retention.ts): the worker's job reads each once per run. */
export const RETENTION_PERIOD_SETTINGS: Readonly<
  Record<RetentionPeriod, ReleaseSettingDefinition<number>>
> = {
  consent_records: CONSENT_RECORDS_RETENTION_SETTING,
  phone_verification_records: PHONE_VERIFICATION_RECORDS_RETENTION_SETTING,
  deleted_posts: DELETED_POSTS_RETENTION_SETTING,
  moderation_records: MODERATION_RECORDS_RETENTION_SETTING,
  removed_profile_items: REMOVED_PROFILE_ITEMS_RETENTION_SETTING,
  market_proposals: MARKET_PROPOSALS_RETENTION_SETTING,
  notifications: NOTIFICATIONS_RETENTION_SETTING,
  market_visits: MARKET_VISITS_RETENTION_SETTING,
  expired_sessions: EXPIRED_SESSIONS_RETENTION_SETTING,
};

/**
 * The shipped registry, in the order the admin screen lists it: the operating values, then the
 * retention periods. #170 built the mechanism, and each value is registered by the issue that uses
 * it (#70 the start grant, #74 the re-grant's six, #22 the lead-close gap, #152 the dispute window,
 * #119 the order intake, the order rate limit and the price-protection width, #184 the retention
 * periods, #77 the market proposals' retention period, #53 the notifications', #151 the visit
 * records', #339 the expired sessions', #146 the price alerts' threshold and re-alert interval —
 * operating values, after the trading-anomaly ones, ADR-0183 …) — define it with
 * `defineReleaseSetting` and list it here, then update every test that pins the list
 * (docs/SETTINGS.md, 항목 등록하기).
 * Tests inject their own registry (`createTestApp({ releaseSettings })` in apps/api).
 */
export const RELEASE_SETTINGS: ReleaseSettingsRegistry = defineReleaseSettings([
  START_COIN_SETTING,
  ...Object.values(REGRANT_SETTINGS),
  LEAD_CLOSE_GAP_SETTING,
  DISPUTE_WINDOW_SETTING,
  ORDER_ACCEPTING_SETTING,
  RECONCILIATION_AUTO_PAUSE_SETTING,
  ORDER_RATE_LIMIT_SETTING,
  PRICE_PROTECTION_TICKS_SETTING,
  ...Object.values(MARKET_LIQUIDITY_DEFAULT_SETTINGS),
  ...Object.values(MARKET_MAKER_SUPPLY_CAP_SETTINGS),
  MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING,
  MARKET_MAKER_USE_PLANNED_RISK_SETTING,
  MARKET_MAKER_MAX_FUNDED_MARKETS_SETTING,
  MARKET_MAKER_MAX_ALLOCATED_COIN_SETTING,
  MARKET_MAKER_MAX_RESERVED_LOSS_COIN_SETTING,
  MARKET_MAKER_LOSS_BUDGET_COIN_SETTING,
  ...Object.values(MARKET_MAKER_PROTECTION_SETTINGS),
  ...Object.values(MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS),
  MARKET_MAKER_REDUCE_AT_BP_SETTING,
  MARKET_MAKER_HALT_AT_BP_SETTING,
  MARKET_MAKER_REDUCE_RATIO_BP_SETTING,
  MARKET_MAKER_CONCENTRATION_TOP_N_SETTING,
  ...MARKET_MAKER_TIMING_SETTINGS,
  ...Object.values(TRADING_ANOMALY_SETTINGS),
  ...Object.values(PRICE_ALERT_SETTINGS),
  ...Object.values(CLAUDE_GENERATION_SETTINGS),
  CLAUDE_DAILY_DRAFT_LIMIT,
  CONSENT_RECORDS_RETENTION_SETTING,
  PHONE_VERIFICATION_RECORDS_RETENTION_SETTING,
  DELETED_POSTS_RETENTION_SETTING,
  MODERATION_RECORDS_RETENTION_SETTING,
  REMOVED_PROFILE_ITEMS_RETENTION_SETTING,
  MARKET_PROPOSALS_RETENTION_SETTING,
  NOTIFICATIONS_RETENTION_SETTING,
  MARKET_VISITS_RETENTION_SETTING,
  EXPIRED_SESSIONS_RETENTION_SETTING,
]);

/** A stored status and value: `value` is null exactly when `status` is `undecided`. */
export interface ReleaseSettingState {
  status: ReleaseSettingStatus;
  value: unknown;
}

/** What server code gets for an item: no value while undecided, a typed one otherwise. */
export type ReleaseSettingReading<T extends ReleaseSettingValue = ReleaseSettingValue> =
  | { key: string; status: 'undecided'; value: null }
  | { key: string; status: Exclude<ReleaseSettingStatus, 'undecided'>; value: T };

/**
 * The reading of `definition` from its stored row (`undefined`: no row, so `undecided`). Every
 * server read ends here — `ReleaseSettingsService.get` in apps/api and `getReleaseSetting` of
 * @buddha/db (the worker) — so it throws when `definition` is not the very object `registry`
 * holds under its key (an unlisted item, or a copy of a listed one), when the row breaks the
 * status/value rule, or when its value no longer fits the schema: a stale value after a
 * definition changed is a fault to surface, not a value to use.
 */
export function readReleaseSetting<T extends ReleaseSettingValue>(
  registry: ReleaseSettingsRegistry,
  definition: ReleaseSettingDefinition<T>,
  stored: ReleaseSettingState | undefined,
): ReleaseSettingReading<T> {
  const { key } = definition;
  if (registry.get(key) !== definition) {
    throw new Error(`release setting '${key}' is not registered`);
  }
  if (stored === undefined || stored.status === 'undecided') {
    if (stored !== undefined && stored.value !== null) {
      throw new Error(`release setting '${key}' is undecided but holds a value`);
    }
    return { key, status: 'undecided', value: null };
  }
  const parsed = definition.schema.safeParse(stored.value);
  if (!parsed.success) {
    throw new Error(`release setting '${key}': the stored value does not fit its schema`, {
      cause: parsed.error,
    });
  }
  return { key, status: stored.status, value: parsed.data };
}

/**
 * Whether two JSON values are one value, as jsonb compares them: deep, with object members in any
 * order (jsonb does not keep it) and a member that is `undefined` the same as an absent one (JSON
 * drops it).
 */
export function sameReleaseSettingJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => sameReleaseSettingJson(item, b[index]))
    );
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const present = (record: Record<string, unknown>) =>
    Object.keys(record).filter((member) => record[member] !== undefined);
  const members = present(left);
  return (
    members.length === present(right).length &&
    members.every((member) => sameReleaseSettingJson(left[member], right[member]))
  );
}

/**
 * Whether a change would leave an item as it stands (`current`, undefined for no row: `undecided`
 * with no value): the same status and the same value (`sameReleaseSettingJson`). Such a change is
 * refused — nothing written, nothing recorded (owner decision 2026-10-13~14, #170).
 */
export function isReleaseSettingUnchanged(
  current: ReleaseSettingState | undefined,
  next: ReleaseSettingState,
): boolean {
  return (
    (current?.status ?? 'undecided') === next.status &&
    sameReleaseSettingJson(current?.value ?? null, next.value ?? null)
  );
}

/**
 * The `message` of the VALIDATION_ERROR issue that refuses an unchanged change. Its path is the
 * whole body (`[]`): status and value together, neither one field. The admin screen tells this
 * refusal apart by the message.
 */
export const RELEASE_SETTING_UNCHANGED_MESSAGE = 'is the current status and value';

/** `parseReleaseSettingChange`: the state to store, or why the change is refused. */
export type ReleaseSettingChangeParse =
  | { success: true; state: { status: ReleaseSettingStatus; value: ReleaseSettingValue | null } }
  | { success: false; issues: ValidationIssue[] };

/**
 * Checks a change against the item: `undecided` takes no value (omitted or null), every other
 * status requires one, and a value must fit the item's schema. What the schema makes of it is
 * the value stored in jsonb, so a string or object key in it that jsonb cannot hold is refused
 * too (`jsonbValueIssues`) — a key the schema drops does not count. Issues are paths into the
 * request body (`['value', …]`), as the validation pipe reports them.
 */
export function parseReleaseSettingChange(
  definition: ReleaseSettingDefinition,
  change: { status: ReleaseSettingStatus; value?: unknown },
): ReleaseSettingChangeParse {
  const { status, value } = change;
  const absent = value === undefined || value === null;
  if (status === 'undecided') {
    return absent
      ? { success: true, state: { status, value: null } }
      : {
          success: false,
          issues: [{ path: ['value'], message: 'must be omitted while the status is undecided' }],
        };
  }
  if (absent) {
    return {
      success: false,
      issues: [{ path: ['value'], message: 'is required unless the status is undecided' }],
    };
  }
  const parsed = definition.schema.safeParse(value);
  if (!parsed.success) {
    return {
      success: false,
      issues: parsed.error.issues.map((issue) => ({
        path: [
          'value',
          ...issue.path.map((segment) => (typeof segment === 'number' ? segment : String(segment))),
        ],
        message: issue.message,
      })),
    };
  }
  const unstorable = jsonbValueIssues(parsed.data, ['value']);
  if (unstorable.length > 0) return { success: false, issues: unstorable };
  return { success: true, state: { status, value: parsed.data } };
}

/**
 * The JSON Schema of the value an admin enters for `definition` (its input side), so the admin
 * screen can say what shape is expected without knowing the item. Parts JSON Schema cannot say
 * (a refine, a transform) become `{}`; the server still checks them.
 */
export function releaseSettingValueJsonSchema(
  definition: ReleaseSettingDefinition,
): Record<string, unknown> {
  return z.toJSONSchema(definition.schema, { io: 'input', unrepresentable: 'any' });
}

// ---- DTOs ---------------------------------------------------------------------------

/**
 * Who changed an item: the admin's account id and nickname — null once that account closed (#140:
 * an admin closes once the role is revoked, and the nickname goes with the closure).
 */
export const releaseSettingActorSchema = z
  .object({ id: z.string(), nickname: z.string().nullable() })
  .meta({ id: 'ReleaseSettingActor' });
export type ReleaseSettingActor = z.infer<typeof releaseSettingActorSchema>;

/** A status and value, before or after a change: `value` is null exactly while `undecided`. */
export const releaseSettingStateSchema = z
  .object({ status: releaseSettingStatusSchema, value: z.unknown().nullable() })
  .meta({ id: 'ReleaseSettingState' });

/** approval_requests.kind of a two-admin release setting change (#331, ADR-0175). */
export const RELEASE_SETTING_CHANGE_APPROVAL_KIND = 'release_setting_change';

/**
 * The payload of a `release_setting_change` approval request: the key, the state the request saw
 * (`before` — the approval is refused as `stale` once the item no longer holds it), the state
 * asked for, the request's reason and why it needs the approval.
 */
export const releaseSettingChangeRequestPayloadSchema = z
  .object({
    key: z.string(),
    before: releaseSettingStateSchema,
    after: releaseSettingStateSchema,
    reason: z.string(),
    basis: releaseSettingChangeBasisSchema,
    /** #426, #429. Required for new timing approvals and optional on
     * order intake. Null means the item was never set. */
    expectedUpdatedAt: z.iso.datetime().nullable().optional(),
  })
  .strict()
  .refine(
    (payload) =>
      !('expectedUpdatedAt' in payload) ||
      payload.key === ORDER_ACCEPTING_SETTING.key ||
      MARKET_MAKER_TIMING_SETTINGS.some(({ key }) => key === payload.key),
  );
export type ReleaseSettingChangeRequestPayload = z.infer<
  typeof releaseSettingChangeRequestPayloadSchema
>;

/**
 * A two-admin change request (#331): what it asks and why, who asked and when, and its decision
 * or retraction once there is one. `stale`: it waits, and the item no longer holds the state the
 * request saw (or, for a risk stage, the other stages changed what it would do) — another change
 * came first, so it cannot be approved; reject or retract it.
 */
export const releaseSettingChangeRequestSchema = z
  .object({
    id: z.uuid(),
    key: z.string(),
    /** The item's name today; null once the key is no longer registered. */
    label: z.string().nullable(),
    before: releaseSettingStateSchema,
    after: releaseSettingStateSchema,
    reason: z.string(),
    basis: releaseSettingChangeBasisSchema,
    requestedBy: releaseSettingActorSchema,
    requestedAt: z.iso.datetime(),
    status: approvalStatusSchema,
    decidedBy: releaseSettingActorSchema.nullable(),
    decisionReason: z.string().nullable(),
    decidedAt: z.iso.datetime().nullable(),
    retractedAt: z.iso.datetime().nullable(),
    stale: z.boolean(),
  })
  .meta({ id: 'ReleaseSettingChangeRequest' });
export type ReleaseSettingChangeRequest = z.infer<typeof releaseSettingChangeRequestSchema>;

/** `GET /admin/release-settings` item and the item of a change's answer. */
export const releaseSettingSchema = z
  .object({
    key: z.string(),
    label: z.string(),
    unit: z.string().nullable(),
    description: z.string(),
    /** JSON Schema of the value to enter (`releaseSettingValueJsonSchema`). */
    valueSchema: z.record(z.string(), z.unknown()),
    status: releaseSettingStatusSchema,
    /** The stored value; null exactly while `undecided`. */
    value: z.unknown().nullable(),
    /** The last change; null for an item never changed (no row: `undecided`). */
    updatedAt: z.iso.datetime().nullable(),
    updatedBy: releaseSettingActorSchema.nullable(),
    /** Who changes it (#331, ADR-0175): the screen previews a change's path with it. */
    approval: releaseSettingApprovalRuleSchema,
    /** The two-admin change of this item that waits for its decision (one at most), or null. */
    pendingRequest: releaseSettingChangeRequestSchema.nullable(),
  })
  .meta({ id: 'ReleaseSetting' });
export type ReleaseSetting = z.infer<typeof releaseSettingSchema>;

/** `GET /admin/release-settings`: every registered item, or only those with one status. */
export const releaseSettingListQuerySchema = z.object({
  status: releaseSettingStatusSchema.optional(),
});
export type ReleaseSettingListQuery = z.infer<typeof releaseSettingListQuerySchema>;

/**
 * `PATCH /admin/release-settings/:key`: the new status and value, and why (required). The value is
 * omitted (or null) for `undecided` and required otherwise; `parseReleaseSettingChange` checks it
 * against the item. The reason is stored in jsonb, so it must be text jsonb can hold
 * (`jsonbTextProblem`): refused here, before anything is written. And the admin on screen
 * (`expectedAccountId`, ADR-0092).
 */
export const releaseSettingChangeBodySchema = z
  .object({
    status: releaseSettingStatusSchema,
    value: z.unknown().optional(),
    reason: z
      .string()
      .trim()
      .min(1)
      .max(RELEASE_SETTING_REASON_MAX_LENGTH)
      .superRefine((reason, ctx) => {
        const problem = jsonbTextProblem(reason);
        if (problem !== null) ctx.addIssue({ code: 'custom', message: problem });
      }),
    expectedAccountId: expectedAccountIdSchema,
    /** Required for maker timing keys. Null means the key had never been set. */
    expectedUpdatedAt: z.iso.datetime().nullable().optional(),
  })
  .meta({ id: 'ReleaseSettingChangeBody' });
export type ReleaseSettingChangeBody = z.infer<typeof releaseSettingChangeBodySchema>;

/**
 * `admin_actions.payload` of a `release_setting_change` row. Since #331 (ADR-0175) the API adds
 * the path and its basis, and for a two-admin change the approval (its request's id, requester
 * and time, and the decision's reason) — the change's reason is the request's. Records written
 * before #331, and the test factory's, have none of them.
 */
export const releaseSettingChangePayloadSchema = z.object({
  key: z.string(),
  before: releaseSettingStateSchema,
  after: releaseSettingStateSchema,
  reason: z.string(),
  path: releaseSettingChangePathSchema.optional(),
  basis: releaseSettingChangeBasisSchema.optional(),
  approval: z
    .object({
      id: z.uuid(),
      requestedBy: z.string(),
      requestedAt: z.iso.datetime(),
      decisionReason: z.string(),
    })
    .optional(),
});
export type ReleaseSettingChangePayload = z.infer<typeof releaseSettingChangePayloadSchema>;

/**
 * `PATCH /admin/release-settings/:key`'s answer (#331): `applied` — one admin's change, done, with
 * the item as it now is; `requested` — a two-admin change, recorded as a request that waits for
 * another admin (`request`), the item unchanged.
 */
export const releaseSettingChangeResultSchema = z
  .object({
    outcome: z.enum(['applied', 'requested']),
    setting: releaseSettingSchema,
    request: releaseSettingChangeRequestSchema.nullable(),
  })
  .meta({ id: 'ReleaseSettingChangeResult' });
export type ReleaseSettingChangeResult = z.infer<typeof releaseSettingChangeResultSchema>;

/**
 * A request's approval, rejection or retraction: the request as it is now, and its item — null
 * when a release dropped the key while the request waited (it can still be rejected or retracted;
 * an approval of it is NOT_FOUND).
 */
export const releaseSettingChangeRequestWriteSchema = z
  .object({ request: releaseSettingChangeRequestSchema, setting: releaseSettingSchema.nullable() })
  .meta({ id: 'ReleaseSettingChangeRequestWrite' });
export type ReleaseSettingChangeRequestWrite = z.infer<
  typeof releaseSettingChangeRequestWriteSchema
>;

/** Another admin's approval or rejection of a change request, with a reason. */
export const releaseSettingDecisionBodySchema = expectedAccountBodySchema
  .extend({ reason: approvalReasonSchema })
  .strict()
  .meta({ id: 'ReleaseSettingDecisionBody' });
export type ReleaseSettingDecisionBody = z.infer<typeof releaseSettingDecisionBodySchema>;

/** `GET /admin/release-settings/change-requests`: a cursor page, newest first. */
export const releaseSettingChangeRequestListQuerySchema = cursorQuerySchema.extend({
  status: approvalStatusSchema.optional(),
  key: releaseSettingKeySchema.optional(),
});
export type ReleaseSettingChangeRequestListQuery = z.infer<
  typeof releaseSettingChangeRequestListQuerySchema
>;

/**
 * Why a release setting write is refused (RELEASE_SETTING_NOT_ALLOWED, 409, `details.reason`;
 * #331, ADR-0175):
 * - `request_pending`: a two-admin change of a key whose request waits already (one at a time);
 * - `stale`: a missing or outdated maker timing revision on an edit, an approval of a
 *   request whose item no longer holds the state the request saw, or
 *   (a risk stage) whose change the other stages now make do something else — another basis;
 * - `requester_ineligible`: an approval of a request whose requester is no longer an open admin;
 * - `maker_timing_unavailable`: an affected maker cannot be cancelled and reconciled.
 * - `loss_budget_unavailable`: an incomplete loss assessment prevents releasing a budget stop.
 */
export const RELEASE_SETTING_REFUSALS = [
  'request_pending',
  'stale',
  'requester_ineligible',
  'loss_budget_unavailable',
  'maker_timing_unavailable',
] as const;
export type ReleaseSettingRefusal = (typeof RELEASE_SETTING_REFUSALS)[number];
export const releaseSettingNotAllowedDetailsSchema = z.object({
  reason: z.enum(RELEASE_SETTING_REFUSALS),
});
export type ReleaseSettingNotAllowedDetails = z.infer<typeof releaseSettingNotAllowedDetailsSchema>;

/** One entry of `GET /admin/release-settings/changes`, newest first. */
export const releaseSettingChangeSchema = z
  .object({
    /** The admin_actions row. */
    id: z.uuid(),
    key: z.string(),
    /** The item's name today; null once the key is no longer registered. */
    label: z.string().nullable(),
    before: releaseSettingStateSchema,
    after: releaseSettingStateSchema,
    reason: z.string(),
    /** Who wrote it: the admin of a one-admin change, the approver of a two-admin one. */
    actor: releaseSettingActorSchema,
    createdAt: z.iso.datetime(),
    /** One admin at once or two (#331, 331-4); null for a record written before #331. */
    path: releaseSettingChangePathSchema.nullable(),
    basis: releaseSettingChangeBasisSchema.nullable(),
    /** A two-admin change's requester; null otherwise. */
    requestedBy: releaseSettingActorSchema.nullable(),
    /** A two-admin change's request and the approval's reason; null otherwise. */
    approvalId: z.uuid().nullable(),
    approvalReason: z.string().nullable(),
  })
  .meta({ id: 'ReleaseSettingChange' });
export type ReleaseSettingChange = z.infer<typeof releaseSettingChangeSchema>;

/** `GET /admin/release-settings/changes`: a cursor page, of one item when `key` is given. */
export const releaseSettingChangeListQuerySchema = cursorQuerySchema.extend({
  key: releaseSettingKeySchema.optional(),
});
export type ReleaseSettingChangeListQuery = z.infer<typeof releaseSettingChangeListQuerySchema>;

// Only inputs to live plans. Standard values copied on a new version,
// concentration reports, and the renewal clock have no effect on a plan.
export const MARKET_MAKER_PLAN_SETTINGS = [
  ...MARKET_MAKER_STAGE_SETTINGS,
  ...Object.values(MARKET_MAKER_PROTECTION_SETTINGS),
  ...Object.values(MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS),
  MARKET_MAKER_USE_PLANNED_RISK_SETTING,
  MARKET_MAKER_MAX_RESERVED_LOSS_COIN_SETTING,
  MARKET_MAKER_LOSS_BUDGET_COIN_SETTING,
  BOT_ORDER_TTL_SECONDS_SETTING,
  ORDER_ACCEPTING_SETTING,
  RECALC_BATCH_MS_SETTING,
] as const;
