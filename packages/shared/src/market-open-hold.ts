import * as z from 'zod';
import { adminAccountActorSchema } from './admin-accounts.js';
import { coinAmountSchema } from './api/coin-amount.js';
import { approvalReasonSchema } from './approvals.js';
import { type MarketStatus } from './enums.js';
import { expectedAccountIdSchema } from './expected-account.js';

/*
 * 공개 직전 재확인과 공개 보류 (#406, ADR-0228; N07 §4.4 '공개 직전에 규칙 버전, 일정, 봇 설정,
 * 예산, 결과 선공개 여부를 다시 확인한다. 준비가 안 된 시장은 ‘공개 보류’ 상태로 두고 사유를
 * 표시한다', §9; M15-D12, M15-D9, M15-D14).
 *
 * - The open (`openScheduledMarket`, @buddha/db) checks a due SCHEDULED market again before it
 *   opens it, and a market that fails any check stays SCHEDULED: its reasons go on the market's
 *   existing open-attempt record (`market_maker_open_attempts`), with the rules' version.
 * - '공개 보류' is no status (M15-D12): it is how the admin screens show a SCHEDULED market whose
 *   scheduled open has come but which is not open (`openHoldOf`). Members keep seeing 개장 예정.
 * - '결과 선공개 의심' is the one hold an admin sets: one admin with a reason, any one admin
 *   releases it with a reason (M15-D12) — the market's `known_result_hold_set` and
 *   `known_result_hold_released` events, each the twin of its admin action. A later Claude
 *   recheck may only set it (`KNOWN_RESULT_HOLD_SOURCES`).
 * - Nothing else is released by a reason: a shortfall of the treasury or the budget (M15-D9, §9
 *   '담보가 부족한 상태를 강제로 공개할 수는 없다') waits until it is made good, and the next scan
 *   opens the market.
 * - '공개 준비 경고' (M15-D14): the 담당 관리자 holds the admin role no more. A warning: it does not
 *   hold the open (ADR-0228 I-5).
 */

/**
 * The version of the rules the open checks a due market against (ADR-0228 결정 6), recorded with
 * each attempt the open path writes (`market_maker_open_attempts.recheck_version`). Version 1:
 * the 승인 버전, the dates, the lead close, the '결과 선공개 의심' hold, then the checks the open
 * made before #406 (ledger hold, liquidity, the risk stages, the treasury and the market maker's
 * approval). Version 2 also checks the issue behind a generated question (#442).
 * Version 3 checks the market maker's market count and total allocation limits (#413).
 * Version 4 checks whether the cumulative loss budget has paused new funding (#415).
 * A change of those rules is the next version.
 */
export const OPEN_RECHECK_VERSION = 4;

/**
 * Why a due SCHEDULED market is not open, in the order the screens list them:
 * - `close_passed`: its close has come; it never opens (ADR-0100) — send it back to a draft;
 * - `not_checked`: due for OPEN_CHECK_GRACE_MS and more, and nothing holds it that the open's
 *   last attempt since it became due recorded or the screen reads live — the job and the scan
 *   (each minute) have not reached it (ADR-0228 I-12). Within that time it is no '공개 보류': it
 *   waits for the open, as a '즉시' approval or a released hold does for the next attempt;
 * - the open's checks (`openScheduledMarket`), each recorded on its attempt:
 *   - `ledger_hold`: reconciliation recovery waits for approval (ADR-0124);
 *   - `approved_version_mismatch`: the 내용 버전 is not the one its approval approved (ADR-0220;
 *     an approval from before #399, which names none, passes);
 *   - `known_result_by_date`: the 사건 기한 or the 발표 예정 시각 has passed (M15-D9, ADR-0224's
 *     `knownResultDates`);
 *   - `lead_close_short`: the close is not the 선행 마감 gap before the announcement (#22,
 *     ADR-0098), at the gap the market's submission stored;
 *   - `known_result_hold`: an admin's '결과 선공개 의심' hold is active (M15-D12);
 *   - `issue_review_required`: the issue behind a generated question needs another review
 *     for new evidence, a known result or a matching question already in trading (#442);
 *   - `liquidity_missing`: no liquidity setting (ADR-0122);
 *   - `risk_settings_missing` / `risk_settings_invalid`: the market maker's three risk stage
 *     settings are undecided or invalid;
 *   - `market_maker_approval_missing`, `missing_market_maker`, `market_maker_funds_inconsistent`:
 *     the market maker's allocation found no approval binding, no maker account or inconsistent
 *     funds;
 *   - `market_count_limit`, `allocation_limit`: opening would exceed the market maker's
 *     market count or total allocation limit (#413);
 *   - `loss_budget`: the cumulative loss budget has suspended new funding until an administrator
 *     reviews and increases it (#415);
 *   - `treasury_missing`, `treasury_insufficient`, `treasury_inconsistent`: the treasury holds
 *     too little for the budget, or is not there or inconsistent (M15-D9 '담보·예산 부족');
 *   - `execution_failed`: the open's transaction failed and rolled back (the worker's record).
 */
export const OPEN_HOLD_REASONS = [
  'close_passed',
  'not_checked',
  'ledger_hold',
  'approved_version_mismatch',
  'known_result_by_date',
  'lead_close_short',
  'known_result_hold',
  'issue_review_required',
  'liquidity_missing',
  'risk_settings_missing',
  'risk_settings_invalid',
  'market_maker_approval_missing',
  'missing_market_maker',
  'market_maker_funds_inconsistent',
  'market_count_limit',
  'allocation_limit',
  'loss_budget',
  'treasury_missing',
  'treasury_insufficient',
  'treasury_inconsistent',
  'execution_failed',
] as const;
export type OpenHoldReason = (typeof OPEN_HOLD_REASONS)[number];
export const openHoldReasonSchema = z.enum(OPEN_HOLD_REASONS).meta({ id: 'OpenHoldReason' });

/**
 * How long a due SCHEDULED market with nothing holding it waits for the open before the screens
 * call it '공개 보류: 확인 대기' (`not_checked`, ADR-0228 I-12): the `market.open` job at the
 * scheduled open — and at a '즉시' approval's decision instant (ADR-0226 I-2) or a released hold
 * (I-10) — and the per-minute scan normally attempt it within a minute, so one neither attempted
 * nor opened this long after it became due, or after its last attempt, is one the worker has not
 * reached (stopped, or behind its batch). M15-D12's '열지 못한' is read so: a market the open has
 * not tried yet is not held.
 */
export const OPEN_CHECK_GRACE_MS = 5 * 60_000;

/** Whether `value` is one of OPEN_HOLD_REASONS (a stored text column is read through it). */
export const isOpenHoldReason = (value: unknown): value is OpenHoldReason =>
  typeof value === 'string' && (OPEN_HOLD_REASONS as readonly string[]).includes(value);

/** `reasons` as OPEN_HOLD_REASONS orders them, each once. */
export function sortOpenHoldReasons(reasons: Iterable<OpenHoldReason>): OpenHoldReason[] {
  const kept = new Set(reasons);
  return OPEN_HOLD_REASONS.filter((reason) => kept.has(reason));
}

/** Who may set a '결과 선공개 의심' hold: an admin; a later Claude recheck may set one too. */
export const KNOWN_RESULT_HOLD_SOURCES = ['admin'] as const;
export type KnownResultHoldSource = (typeof KNOWN_RESULT_HOLD_SOURCES)[number];

/** The statuses a '결과 선공개 의심' hold is set in: after the submission, before the open. */
export const KNOWN_RESULT_HOLD_SET_STATUSES = [
  'review',
  'scheduled',
] as const satisfies readonly MarketStatus[];
/** The statuses it is released in: any before the open (a 되돌리기 keeps it, ADR-0228 I-4). */
export const KNOWN_RESULT_HOLD_RELEASE_STATUSES = [
  'draft',
  'review',
  'scheduled',
] as const satisfies readonly MarketStatus[];

/** The detail of a hold asked for while one is active (`status` holds the wrong-status case). */
export const KNOWN_RESULT_HOLD_ACTIVE = 'held';
/** The detail of a release asked for with no hold active. */
export const KNOWN_RESULT_HOLD_NOT_ACTIVE = 'not held';
/**
 * The detail, on `holdId`, of a release whose screen read another hold than the one active now:
 * released and set again meanwhile, by another admin (Codex review of #406). The reason was
 * written for the hold the screen showed, so the new one is read before it is released.
 */
export const KNOWN_RESULT_HOLD_CHANGED = 'changed since read';

/** A hold's id as the API carries it: its set event's id (`market_events.id`) as text. */
const knownResultHoldIdSchema = z.string().regex(/^[1-9][0-9]{0,18}$/);

/**
 * `POST /admin/markets/:id/known-result-hold` (M15-D12): one admin sets a '결과 선공개 의심' hold
 * with a reason. The market does not open while it is active.
 */
export const setKnownResultHoldBodySchema = z
  .object({ reason: approvalReasonSchema, expectedAccountId: expectedAccountIdSchema })
  .meta({ id: 'SetMarketKnownResultHoldBody' });
export type SetKnownResultHoldBody = z.infer<typeof setKnownResultHoldBodySchema>;

/**
 * `POST /admin/markets/:id/known-result-hold/release` (M15-D12 '1인이 해제'): any one admin — the
 * one who set it too — releases the active hold with a reason. Nothing else is released by it.
 * `holdId` is the hold the screen showed when its dialog opened (`AdminMarketKnownResultHold.id`):
 * the server releases only while it is still the active one — otherwise VALIDATION_ERROR on
 * `holdId`, KNOWN_RESULT_HOLD_CHANGED.
 */
export const releaseKnownResultHoldBodySchema = z
  .object({
    holdId: knownResultHoldIdSchema,
    reason: approvalReasonSchema,
    expectedAccountId: expectedAccountIdSchema,
  })
  .meta({ id: 'ReleaseMarketKnownResultHoldBody' });
export type ReleaseKnownResultHoldBody = z.infer<typeof releaseKnownResultHoldBodySchema>;

/** `known_result_hold_set`'s payload (and `market_known_result_hold_set`'s). */
export interface MarketKnownResultHoldSetPayload {
  reason: string;
  source: KnownResultHoldSource;
}

/**
 * `known_result_hold_released`'s payload (and `market_known_result_hold_release`'s): the reason,
 * and the hold it released — who set it and when (ISO).
 */
export interface MarketKnownResultHoldReleasedPayload {
  reason: string;
  setBy: string | null;
  setAt: string;
}

/**
 * The active '결과 선공개 의심' hold: its id (its set event's, which a release names), who set it,
 * when, why and from where.
 */
export const adminMarketKnownResultHoldSchema = z
  .object({
    id: knownResultHoldIdSchema,
    setBy: adminAccountActorSchema.nullable(),
    setAt: z.iso.datetime(),
    reason: z.string(),
    source: z.enum(KNOWN_RESULT_HOLD_SOURCES),
  })
  .meta({ id: 'AdminMarketKnownResultHold' });
export type AdminMarketKnownResultHold = z.infer<typeof adminMarketKnownResultHoldSchema>;

/**
 * '공개 보류' (M15-D12): a SCHEDULED market whose scheduled open has come and which is not open —
 * its reasons in OPEN_HOLD_REASONS order (at least one), and the attempt they come from: when it
 * was made, the rules' version (null for an attempt from before #406) and, for a treasury reason,
 * the Coin it needed and found.
 */
export const adminMarketOpenHoldSchema = z
  .object({
    reasons: z.array(openHoldReasonSchema).min(1),
    checkedAt: z.iso.datetime().nullable(),
    recheckVersion: z.number().int().positive().nullable(),
    requiredCoin: coinAmountSchema.nullable(),
    availableCoin: coinAmountSchema.nullable(),
  })
  .meta({ id: 'AdminMarketOpenHold' });
export type AdminMarketOpenHold = z.infer<typeof adminMarketOpenHoldSchema>;

/** '공개 준비 경고' (M15-D14): the 담당 관리자 holds the admin role no more. */
export const OPEN_WARNINGS = ['assigned_admin_not_admin'] as const;
export type OpenWarning = (typeof OPEN_WARNINGS)[number];
export const openWarningSchema = z.enum(OPEN_WARNINGS).meta({ id: 'OpenWarning' });

/**
 * The admin's '공개 준비' reading of a market (#406): its '공개 보류' (null unless it is a due
 * SCHEDULED market not open), its active '결과 선공개 의심' hold (any status before the open), and
 * its '공개 준비 경고' (a market before the open whose 담당 관리자 lost the admin role).
 */
export const adminMarketOpenReadinessSchema = z
  .object({
    hold: adminMarketOpenHoldSchema.nullable(),
    knownResultHold: adminMarketKnownResultHoldSchema.nullable(),
    warnings: z.array(openWarningSchema),
  })
  .meta({ id: 'AdminMarketOpenReadiness' });
export type AdminMarketOpenReadiness = z.infer<typeof adminMarketOpenReadinessSchema>;

/** The statuses the '공개 준비' is read in: before the open. */
export const OPEN_READINESS_STATUSES = [
  'draft',
  'review',
  'scheduled',
] as const satisfies readonly MarketStatus[];

export const isBeforeOpen = (status: MarketStatus): boolean =>
  (OPEN_READINESS_STATUSES as readonly MarketStatus[]).includes(status);

/** What `openHoldOf` reads of a market, its last open attempt and its hold. */
export interface OpenHoldInput {
  status: MarketStatus;
  scheduledOpenAt: Date | null;
  closeAt: Date;
  /** Whether it has a current liquidity version (the scan leaves one with none out, ADR-0100). */
  liquidityConfigured: boolean;
  /** When its status event (the approval it stands on) was written. */
  statusEventAt: Date | null;
  attempt: {
    lastAttemptAt: Date;
    reason: string | null;
    holdReasons: readonly string[] | null;
    recheckVersion: number | null;
    requiredCoin: bigint | null;
    availableCoin: bigint | null;
    succeededAt: Date | null;
  } | null;
  knownResultHoldActive: boolean;
}

/**
 * The '공개 보류' of a market at `now`, or null when it has none — anything but a SCHEDULED market
 * whose scheduled open has come:
 * - its close has come: `close_passed` alone (it never opens);
 * - else the reasons of its last attempt, when that attempt was made since the market became due
 *   (at or after both its scheduled open and its status event — an attempt before a 되돌리기 and
 *   a new approval is not this approval's), read live where the record may be behind: the
 *   liquidity setting (the scan does not attempt a market with none, ADR-0100) and the '결과
 *   선공개 의심' hold — added while it is active, left out once released (the next scan opens the
 *   market);
 * - none of them: null while it waits for the open — less than OPEN_CHECK_GRACE_MS since it
 *   became due or since that attempt (a '즉시' approval, a released hold) — and `not_checked`
 *   after (ADR-0228 I-12).
 */
export function openHoldOf(input: OpenHoldInput, now: Date): AdminMarketOpenHold | null {
  const { scheduledOpenAt } = input;
  if (input.status !== 'scheduled' || scheduledOpenAt === null) return null;
  if (scheduledOpenAt.getTime() > now.getTime()) return null;
  const none = { checkedAt: null, recheckVersion: null, requiredCoin: null, availableCoin: null };
  if (input.closeAt.getTime() <= now.getTime()) return { reasons: ['close_passed'], ...none };
  const since = Math.max(scheduledOpenAt.getTime(), input.statusEventAt?.getTime() ?? 0);
  const attempt =
    input.attempt !== null &&
    input.attempt.succeededAt === null &&
    input.attempt.lastAttemptAt.getTime() >= since
      ? input.attempt
      : null;
  const recorded = attempt === null ? [] : (attempt.holdReasons ?? [attempt.reason]);
  const reasons = new Set(recorded.filter(isOpenHoldReason));
  if (input.liquidityConfigured) reasons.delete('liquidity_missing');
  else reasons.add('liquidity_missing');
  if (input.knownResultHoldActive) reasons.add('known_result_hold');
  else reasons.delete('known_result_hold');
  if (reasons.size === 0) {
    // Nothing holds it: it waits for the open, until the worker should have reached it.
    const waiting = Math.max(since, attempt?.lastAttemptAt.getTime() ?? 0);
    if (now.getTime() - waiting < OPEN_CHECK_GRACE_MS) return null;
    reasons.add('not_checked');
  }
  const treasury = [...reasons].some((reason) => reason.startsWith('treasury_'));
  return {
    reasons: sortOpenHoldReasons(reasons),
    checkedAt: attempt?.lastAttemptAt.toISOString() ?? null,
    recheckVersion: attempt?.recheckVersion ?? null,
    requiredCoin: treasury ? (attempt?.requiredCoin?.toString() ?? null) : null,
    availableCoin: treasury ? (attempt?.availableCoin?.toString() ?? null) : null,
  };
}
