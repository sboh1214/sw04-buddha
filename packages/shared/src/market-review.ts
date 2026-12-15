import * as z from 'zod';
import { adminAccountActorSchema } from './admin-accounts.js';
import { uuidSchema } from './api/uuid.js';
import { approvalReasonSchema } from './approvals.js';
import { marketTagsSchema } from './tags.js';
import { jsonbTextProblem } from './release-settings.js';
import { INT4_MAX } from './constants.js';
import { type MarketEventType, type MarketStatus, marketStatusSchema } from './enums.js';
import { expectedAccountIdSchema } from './expected-account.js';
import { RULE_ITEMS, storableInstantSchema } from './market-rules.js';
import { type MarketRuleContent, changedRuleVersionItems } from './market-supplement.js';
import {
  type MarketValidationWarningCheck,
  marketValidationCheckCodeSchema,
  marketValidationRunSchema,
} from './market-validation.js';
import { priceProtectionTicksSchema } from './orders.js';
import { SEMANTIC_WARNINGS, semanticReviewSchema } from './semantic-review.js';

/**
 * 개설 검수 (#78, ADR-0099; ADR-0093 decision 1 #173 items 1·12, decision 2 #172 items 4·5·6·12·13,
 * decision 3 '#78 수정 기록의 사유' and '#21 앞당긴 개장'):
 *
 * - 검수 제출 (DRAFT → REVIEW, `POST /admin/markets/:id/submit`, the body of the close,
 *   `expectedAccountBodySchema`): any admin, once the open-items check (`missingOpenItems`) passes
 *   and the close is still ahead. It opens a `market_review` approval request (#171, approvals.ts).
 *   Since #404 (ADR-0226; M15-D10) the content is not locked by it: an edit in REVIEW makes the
 *   next 내용 버전 and leaves the pending request as it is, and an edit of a version item — or a
 *   new liquidity version — of an approved SCHEDULED market releases its approval (승인 해제,
 *   SCHEDULED → REVIEW with a new request, `approval_released`).
 * - 승인 (REVIEW → SCHEDULED) and 반려 (REVIEW → DRAFT, #173 item 1: no end state of its own): any
 *   one admin, the open-items check passing again — the creator, anyone who edited the market's
 *   content and the submitter too (ADR-0219, N07 §4.3 '관리자 3인 중 1인 승인', which ended #172
 *   item 5's exclusions; ONE_ADMIN_APPROVAL_KINDS in approvals.ts). They stay a record: the
 *   creator, the editors and the submitter are shown with the review (`AdminMarketReview`), and
 *   the 검수 기록 names who decided. An approval
 *   confirms every MARKET_REVIEW_CHECKLIST item with a reason; a 반려 names one of
 *   MARKET_REJECT_REASONS with a description. Since #404 (M15-D11) the approval chooses when the
 *   market opens (`openTiming`): '즉시' (the decision instant is its scheduled open, and the
 *   worker's next open — the job registered at it or the per-minute scan — opens it) or '예약' (a
 *   chosen instant ahead). An approval that chooses neither keeps the stored scheduled open, and
 *   one at or past it opens the market in the same transaction (SCHEDULED → OPEN, #21, ADR-0100;
 *   #172 item 6); otherwise the worker opens it at that time.
 * - 되돌리기 (REVIEW or SCHEDULED → DRAFT): any admin, with a reason, to edit the market and have it
 *   reviewed again (#172 item 6) — the only way on for a SCHEDULED market whose close has passed,
 *   which never opens (#21).
 * - 예정 개장 시각 변경 (SCHEDULED, no status change): any admin, with a reason, without a new review
 *   (M15-D10·D11: the approval stays);
 *   the order rule is checked again (#172 item 6, ADR-0093 decision 3 '#21 앞당긴 개장'). A time
 *   that has already come opens the market at once, in the same transaction (#21): to open early,
 *   move the scheduled open earlier — there is no other early open.
 *
 * Every one writes a `market_events` row of MARKET_REVIEW_EVENT_TYPES and an `admin_actions` row
 * (`market_submit` … `market_reschedule`, enums.ts), and the admin detail shows them back as the
 * 검수 기록 (`AdminMarket.review.log`); an approval or a reschedule that opens the market also
 * writes its own `opened` event, outside the 검수 기록, and no admin action. The bot budget and
 * the complete liquidity configuration are checked before review (#72).
 *
 * 내용 버전 (#399, ADR-0220; N07 §4.3, M15-D10): the market's content before the open is counted
 * (`markets.content_version`, CONTENT_VERSION_ITEMS), the submission and the approval record the
 * version they were about, and the approval names the version its admin saw — refused unless it
 * is the current one (REVIEW_VERSION_NOT_LATEST). The 예정 개장 시각 is no version item.
 */

/** `approval_requests.kind` of a review (#171: lower-case words joined by `_`); target `market`. */
export const MARKET_REVIEW_APPROVAL_KIND = 'market_review';

/**
 * `approval_requests.request_reason` of a review (NOT NULL and non-blank): the submission takes no
 * reason of its own, so the request names what it asks for.
 */
export const MARKET_REVIEW_REQUEST_REASON = '시장 개설 검수';

/**
 * 검수 체크리스트 (ADR-0093 decision 2 #172 item 4), in the screen's order — since #402 (ADR-0224,
 * M15-D9 '기존 8항목 체크리스트는 의미 판단 항목(결과 선공개·모호성·독립성)만 남김') the three items of
 * meaning the admin judges: a question whose result is already known (`knownResult`), an ambiguous
 * criterion (`ambiguity`) and independent judgement (`independence`, #172 item 3: no market's
 * result is a judgement condition). The server's checks took the mechanical ones (자동 검증,
 * market-validation.ts): the required items, the order of the times and the lead close are its
 * errors. An approval confirms every one (`isCompleteReviewChecklist`).
 */
export const MARKET_REVIEW_CHECKLIST = ['knownResult', 'ambiguity', 'independence'] as const;
export type MarketReviewChecklistItem = (typeof MARKET_REVIEW_CHECKLIST)[number];
export const marketReviewChecklistItemSchema = z
  .enum(MARKET_REVIEW_CHECKLIST)
  .meta({ id: 'MarketReviewChecklistItem' });

/**
 * Every item a recorded approval may name: the eight of the checklist before #402 (#78 and #72:
 * the plan's three bans — 결과 선공개, 모호성, 중복 (`duplicate`, MARKET_REVIEW_UNFINISHED_STATUSES) —
 * the required items, the order of the times, the lead close, independent judgement and the
 * liquidity configuration), in that order. The 검수 기록 reads an approval's checklist by it, and
 * the 반려 사유 are its items (MARKET_REJECT_REASONS).
 */
export const MARKET_REVIEW_RECORDED_CHECKLIST = [
  'knownResult',
  'ambiguity',
  'duplicate',
  'requiredItems',
  'timeOrder',
  'leadClose',
  'independence',
  'liquidity',
] as const satisfies readonly string[];
export type MarketReviewRecordedChecklistItem = (typeof MARKET_REVIEW_RECORDED_CHECKLIST)[number];
export const marketReviewRecordedChecklistItemSchema = z
  .enum(MARKET_REVIEW_RECORDED_CHECKLIST)
  .meta({ id: 'MarketReviewRecordedChecklistItem' });

/**
 * 반려 사유 (#172 item 4: one reason from a list and a description): the item the market fails —
 * of the eight the checklist had before #402, which a 반려 still names (ADR-0224) — or `other`.
 * The creator reads it, with the description, in the 검수 기록 (no notification).
 */
export const MARKET_REJECT_REASONS = [...MARKET_REVIEW_RECORDED_CHECKLIST, 'other'] as const;
export type MarketRejectReason = (typeof MARKET_REJECT_REASONS)[number];
export const marketRejectReasonSchema = z
  .enum(MARKET_REJECT_REASONS)
  .meta({ id: 'MarketRejectReason' });

/**
 * The statuses of an unfinished market, the 중복 window (#172 item 4: "검수 중부터 판정 확정
 * 전까지"): from REVIEW until the result is confirmed. The admin detail lists the markets in them
 * with the same YES condition and event deadline (`sameCondition`) as an aid; the reviewer still
 * decides.
 */
export const MARKET_REVIEW_UNFINISHED_STATUSES = [
  'review',
  'scheduled',
  'open',
  'paused',
  'closed',
  'provisional',
] as const satisfies readonly MarketStatus[];
export type MarketReviewUnfinishedStatus = (typeof MARKET_REVIEW_UNFINISHED_STATUSES)[number];

/** Whether a checklist confirms every MARKET_REVIEW_CHECKLIST item, each exactly once. */
export function isCompleteReviewChecklist(checklist: readonly string[]): boolean {
  const confirmed = new Set(checklist);
  return (
    checklist.length === MARKET_REVIEW_CHECKLIST.length &&
    confirmed.size === checklist.length &&
    MARKET_REVIEW_CHECKLIST.every((item) => confirmed.has(item))
  );
}

/** The refusal of an incomplete checklist, on `checklist` (VALIDATION_ERROR). */
export const REVIEW_CHECKLIST_INCOMPLETE = 'every item must be confirmed';

// ---- 내용 버전 -------------------------------------------------------------------------
/**
 * What makes a new 내용 버전 (#399, ADR-0220; M15-D10 '질문 내용 전부(§4.1 항목, 담당자 제외)와
 * 봇 설정·배정 예산'): the rule-version items (RULE_VERSION_ITEMS — the title, the rule items and
 * the times) but the 예정 개장 시각, which changes with a reason and no new review (M15-D10), and
 * `liquidity`, a new liquidity version (#72: the bot's settings and its budget A). The category,
 * the tags, the image and the slug are no version item (#399 '카테고리·태그는 계기가 아님'). A
 * rule item a later issue adds to RULE_ITEMS is one too (market-review.test.ts holds the list to
 * RULE_VERSION_ITEMS).
 */
export const CONTENT_VERSION_ITEMS = [
  'title',
  ...RULE_ITEMS,
  'closeAt',
  'scheduledAnnouncementAt',
  'scheduledJudgementAt',
  'judgementTimeZone',
  'liquidity',
] as const;
export type ContentVersionItem = (typeof CONTENT_VERSION_ITEMS)[number];
export const contentVersionItemSchema = z
  .enum(CONTENT_VERSION_ITEMS)
  .meta({ id: 'ContentVersionItem' });

/** A 내용 버전: 1 from the creation, one more per version-making write (`markets.content_version`). */
export const contentVersionSchema = z.number().int().min(1).max(INT4_MAX);

/**
 * The version a submission or an approval written before #399 is read as: migration 0089 made every
 * market's content as it stood version 1 (ADR-0220), so a request submitted or approved before it
 * was about version 1 — its `submitted`/`approved` payload names none.
 */
export const LEGACY_CONTENT_VERSION = 1;

/**
 * The 내용 버전 a `submitted` or `approved` payload names: its `version`, or LEGACY_CONTENT_VERSION
 * for one written before #399.
 */
export function recordedContentVersion(
  payload: Readonly<Record<string, unknown>> | null | undefined,
): number {
  const version = payload?.['version'];
  return typeof version === 'number' && Number.isInteger(version) && version >= 1
    ? version
    : LEGACY_CONTENT_VERSION;
}

/**
 * The version items whose content differs between two full texts (`changedRuleVersionItems`: the
 * title by its trimmed text, the rule items and the times by value), less the 예정 개장 시각, in
 * CONTENT_VERSION_ITEMS order. A liquidity change is the caller's: it has no text here.
 */
export function changedContentItems(
  before: MarketRuleContent,
  after: MarketRuleContent,
): ContentVersionItem[] {
  return changedRuleVersionItems(before, after).filter(
    (item): item is Exclude<typeof item, 'scheduledOpenAt'> => item !== 'scheduledOpenAt',
  );
}

/**
 * Items in CONTENT_VERSION_ITEMS order, each once: the union of several versions' changes (an
 * approval's `changedItems`).
 */
export function contentItemsInOrder(items: Iterable<ContentVersionItem>): ContentVersionItem[] {
  const seen = new Set(items);
  return CONTENT_VERSION_ITEMS.filter((item) => seen.has(item));
}

/**
 * The record of a write that made a new 내용 버전, under `newContentVersion` in its `admin_actions`
 * payload (`market_create` for version 1, `market_update` for an edit or a liquidity version): the
 * version it made and the items it changed against the one before (none for version 1).
 */
export interface ContentVersionRecord {
  version: number;
  changedItems: ContentVersionItem[];
}

/**
 * The refusal of an approval that names a 내용 버전 the market is no longer at, on `version`
 * (VALIDATION_ERROR): its content changed after the deciding admin's screen read it (N07 §4.3
 * '검토 중인 최신 버전을 승인').
 */
export const REVIEW_VERSION_NOT_LATEST = 'not the latest version';
export const SEMANTIC_REVIEW_PENDING = 'semantic review pending';

// ---- 승인 해제와 공개 방식 (#404, ADR-0226) ----------------------------------------------------
/**
 * When an approved market opens (#404, ADR-0226; M15-D11 '승인할 때 즉시 또는 예약 시각을 고름'):
 * `immediate` 즉시 — the approval's decision instant is its scheduled open, and the worker's next
 * open (the `market.open` job registered at that instant, or the per-minute scan) opens it;
 * `scheduled` 예약 — the instant the approval names (`scheduledOpenAt`), ahead of the decision.
 */
export const OPEN_TIMINGS = ['immediate', 'scheduled'] as const;
export type OpenTiming = (typeof OPEN_TIMINGS)[number];
export const openTimingSchema = z.enum(OPEN_TIMINGS).meta({ id: 'OpenTiming' });

/**
 * The refusal on `openTiming` (VALIDATION_ERROR) of an approval that chooses no open timing for a
 * market with no stored scheduled open: an approval without one keeps the stored instant (#404).
 */
export const OPEN_TIMING_REQUIRED = 'required without a scheduled open';
/**
 * The refusal on `scheduledOpenAt` (VALIDATION_ERROR) of a '예약' at or before the decision instant
 * (#404): the open chosen must be ahead — '즉시' is the choice for now.
 */
export const SCHEDULED_OPEN_NOT_AHEAD = 'must be in the future';
/**
 * The refusal on `scheduledOpenAt` of an edit (`PATCH`) of an approved SCHEDULED market's
 * scheduled open (#404; M15-D10 '예정 개장 시각과 담당자는 사유를 남기고 재승인 없이 바꿈'): it moves by
 * the reschedule, with a reason, and the approval stays.
 */
export const SCHEDULED_OPEN_CHANGE_WITH_REASON = 'change with a reason';
/**
 * The reason of the `market_review` request an approval's release opens (#404): the request a
 * submission opens says MARKET_REVIEW_REQUEST_REASON.
 */
export const MARKET_REVIEW_RELEASE_REASON = '승인 뒤 변경으로 다시 검수';
/**
 * The refusal on `reason` (VALIDATION_ERROR) of an edit (`PATCH`) that would release an approved
 * SCHEDULED market's approval without a reason (#404, ADR-0226 I-10; ADR-0093 decision 3 '검수 제출
 * 뒤의 변경에는 사유가 필수'): it takes a 개장 예정 market off as a 되돌리기 does, which names one.
 * Also on `releaseApproval` of such an edit or of a liquidity save that does not say it knows it
 * releases one: a screen read in REVIEW must not release an approval given since.
 */
export const RELEASE_REASON_REQUIRED = 'required to release the approval';
/**
 * The refusal on `reason` (VALIDATION_ERROR) of an edit (`PATCH`) of a market in REVIEW that makes
 * the next 내용 버전 or moves its scheduled open without a reason (#404, ADR-0226 I-10; ADR-0093
 * decision 3 '#78 검수 제출 뒤의 변경에는 사유가 필수', M15-D10 '예정 개장 시각과 담당자는 사유를
 * 남기고'): a change after the submission names why, as every other one does.
 */
export const REVIEW_CHANGE_REASON_REQUIRED = 'required after the submission';
/**
 * The refusal on `expectedScheduledOpenAt` (VALIDATION_ERROR) of an approval whose screen read
 * another stored scheduled open (#404, ADR-0226 I-6): an edit in REVIEW moves it without a new 내용
 * 버전, so `version` does not tell, and the approval's 예약 default would put the old one back.
 */
export const SCHEDULED_OPEN_MOVED = 'moved since read';

// ---- bodies ---------------------------------------------------------------------------
/**
 * `POST /admin/markets/:id/approve` (#78): every checklist item confirmed, each once, in any order
 * (`isCompleteReviewChecklist`, refused on `checklist` before anything is read), the approving
 * admin's reason (approvals.ts: required, trimmed), the open timing (#404) and the admin on screen
 * (ADR-0092). The answer is the market after it: SCHEDULED, or — an approval that chose no open
 * timing — OPEN when its stored scheduled open had already come: the approval opened it at once
 * (#21, ADR-0100; ADR-0093 decision 2 #172 item 6).
 */
export const approveMarketReviewBodySchema = z
  .object({
    /**
     * The pending request the deciding admin reviewed (`AdminMarket.review.pending.requestId`): a
     * market sent back and submitted again since is a new request on content they never saw, so
     * the server decides nothing unless this is still the pending one (Codex review of #78).
     * Lower-cased (`uuidSchema`), as the stored id is, so the comparison holds for any casing.
     */
    requestId: uuidSchema,
    /**
     * The 내용 버전 the deciding admin's screen read (`AdminMarket.review.contentVersion.version`,
     * #399, ADR-0220): the server approves only the market's current version — otherwise
     * VALIDATION_ERROR on `version`, REVIEW_VERSION_NOT_LATEST, checked before `requestId`.
     */
    version: contentVersionSchema,
    checklist: z
      .array(marketReviewChecklistItemSchema)
      .refine(isCompleteReviewChecklist, REVIEW_CHECKLIST_INCOMPLETE),
    reason: approvalReasonSchema,
    /**
     * 경고 무시 사유 (#402, ADR-0224; M15-D9 '경고(사유를 남기면 진행)', N07 §9): required when the
     * server's run of the version at the approval finds a warning — else VALIDATION_ERROR on
     * `warningReason`, WARNING_REASON_REQUIRED — and recorded with the warnings it passed. One
     * reason for every warning of the version (a reading, ADR-0224 I-8). Not recorded when there
     * is none. No reason passes an error: the approval is refused (MARKET_VALIDATION_FAILED).
     */
    warningReason: approvalReasonSchema.optional(),
    generatedTags: marketTagsSchema.optional(),
    resultUnconfirmed: z.literal(true).optional(),
    resultUnconfirmedReason: approvalReasonSchema
      .refine((value) => jsonbTextProblem(value) === null)
      .optional(),
    /** Only findings that can change without a new content version (#437). */
    acknowledgedFindings: z
      .array(
        z.strictObject({
          check: z.enum([
            'sourceUnreachable',
            'similarMarkets',
            'evidenceTimeMissing',
            ...SEMANTIC_WARNINGS,
          ]),
          details: z.array(z.string().min(1).max(64)).min(1).max(9),
        }),
      )
      .max(3 + SEMANTIC_WARNINGS.length)
      .optional(),
    /**
     * 공개 방식 (#404, ADR-0226; M15-D11): `immediate` 즉시 or `scheduled` 예약, the latter with its
     * `scheduledOpenAt` — ahead of the decision instant (SCHEDULED_OPEN_NOT_AHEAD), before the
     * close in whole minutes and not at or after the 사건 기한 or the announcement
     * (OPEN_AFTER_KNOWN_RESULT), each on `scheduledOpenAt`. The approval stores the open it chose
     * as the market's scheduled open and opens nothing itself: the worker does at that instant.
     * Absent, the approval keeps the stored scheduled open as before #404 — the seed opening's bulk
     * approval (ADR-0213) and API callers — and a market with none is refused on `openTiming`
     * (OPEN_TIMING_REQUIRED).
     */
    openTiming: openTimingSchema.optional(),
    /** 예약 시각: required with `scheduled`, refused with anything else. */
    scheduledOpenAt: storableInstantSchema.optional(),
    /**
     * The stored scheduled open the deciding admin's screen read (`AdminMarket.scheduledOpenAt`,
     * null for none; #404, ADR-0226 I-6): an edit in REVIEW moves it without a new 내용 버전, so
     * the server approves only while it is still the stored one, by its moment — otherwise
     * VALIDATION_ERROR on `expectedScheduledOpenAt`, SCHEDULED_OPEN_MOVED, before anything is
     * decided. Absent — the seed opening's bulk approval (ADR-0213) and API callers — nothing is
     * compared.
     */
    expectedScheduledOpenAt: storableInstantSchema.nullable().optional(),
    expectedAccountId: expectedAccountIdSchema,
  })
  .superRefine((body, ctx) => {
    if (body.openTiming === 'scheduled' && body.scheduledOpenAt === undefined) {
      ctx.addIssue({ code: 'custom', path: ['scheduledOpenAt'], message: 'required' });
    }
    if (body.openTiming !== 'scheduled' && body.scheduledOpenAt !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['scheduledOpenAt'],
        message: 'only with a scheduled open timing',
      });
    }
  })
  .meta({ id: 'ApproveMarketReviewBody' });
export type ApproveMarketReviewBody = z.infer<typeof approveMarketReviewBodySchema>;

/**
 * `POST /admin/markets/:id/reject` (#78, 반려): one of MARKET_REJECT_REASONS and the description
 * the creator reads (`reason`, required — the request's decision reason too), and the admin on
 * screen.
 */
export const rejectMarketReviewBodySchema = z
  .object({
    /** The pending request the deciding admin reviewed, as the approval names it. */
    requestId: uuidSchema,
    rejectReason: marketRejectReasonSchema,
    reason: approvalReasonSchema,
    expectedAccountId: expectedAccountIdSchema,
  })
  .meta({ id: 'RejectMarketReviewBody' });
export type RejectMarketReviewBody = z.infer<typeof rejectMarketReviewBodySchema>;

/**
 * `POST /admin/markets/:id/revert` (#78, 되돌리기, from REVIEW or SCHEDULED): why, required — every
 * change after the submission records one (ADR-0093 decision 3 '#78 수정 기록의 사유') — and the
 * admin on screen.
 */
export const revertMarketBodySchema = z
  .object({ reason: approvalReasonSchema, expectedAccountId: expectedAccountIdSchema })
  .meta({ id: 'RevertMarketBody' });
export type RevertMarketBody = z.infer<typeof revertMarketBodySchema>;

/**
 * `POST /admin/markets/:id/reschedule` (#78, SCHEDULED only): the new 예정 개장 시각 — an instant as
 * the create and update bodies take it, required; before the close in whole minutes (the
 * service's, `timeRuleViolations`), and a past one is allowed: the reschedule then opens the market
 * at once, in the same transaction, and answers the OPEN market (#21, ADR-0100) — and why,
 * required (ADR-0093 decision 3 '#21 앞당긴 개장').
 */
export const rescheduleMarketOpenBodySchema = z
  .object({
    scheduledOpenAt: storableInstantSchema,
    reason: approvalReasonSchema,
    expectedAccountId: expectedAccountIdSchema,
  })
  .meta({ id: 'RescheduleMarketOpenBody' });
export type RescheduleMarketOpenBody = z.infer<typeof rescheduleMarketOpenBodySchema>;

/**
 * `POST /admin/markets/:id/price-protection` (#119, ADR-0112; OPEN or PAUSED only): the market's
 * new 가격 보호 폭 in ticks — one admin, with the reason (ADR-0107 결정 1 #177 2항 '개장 뒤 변경',
 * the #172 14항 precedent) — and the admin on screen. Recorded with the value before and after;
 * applies to the orders taken after it, never to resting ones.
 */
export const changePriceProtectionBodySchema = z
  .object({
    priceProtectionTicks: priceProtectionTicksSchema,
    reason: approvalReasonSchema,
    expectedAccountId: expectedAccountIdSchema,
  })
  .meta({ id: 'ChangePriceProtectionBody' });
export type ChangePriceProtectionBody = z.infer<typeof changePriceProtectionBodySchema>;

// ---- records --------------------------------------------------------------------------
/** The market event types the review writes (enums.ts documents each), the 검수 기록's entries. */
export const MARKET_REVIEW_EVENT_TYPES = [
  'submitted',
  'approved',
  'rejected',
  'reverted',
  'open_rescheduled',
  'approval_released',
  // #406 (ADR-0228; M15-D12): the '결과 선공개 의심' hold and its release, with their reasons.
  'known_result_hold_set',
  'known_result_hold_released',
] as const satisfies readonly MarketEventType[];
export type MarketReviewEventType = (typeof MARKET_REVIEW_EVENT_TYPES)[number];
export const marketReviewEventTypeSchema = z
  .enum(MARKET_REVIEW_EVENT_TYPES)
  .meta({ id: 'MarketReviewEventType' });

/**
 * `submitted`'s payload: the request it opened, the lead-close gap the check used and the 내용 버전
 * submitted (#399; none before it — `recordedContentVersion`).
 */
export interface MarketSubmittedPayload {
  approvalId: string;
  /** Null while the release setting is undecided and no announcement needs it. */
  leadCloseGapMinutes: number | null;
  version: number;
}
/**
 * `approved`'s payload (and `market_approve`'s). Since #399 (ADR-0220; N07 §4.3 '작성자·변경
 * 내용·승인자·승인 버전을 모두 기록한다') also the 승인 버전, its 작성자 and what changed to it: the
 * market's creator (`authorId`, who wrote version 1), the version the market's previous approval
 * approved (`sinceVersion`, null on its first — then counted from version 1, the creation), the
 * items the versions after it changed (`changedItems`) and the admins who made them
 * (`editorIds`, the first first). Both of the last two are null — unrecorded, never said as none —
 * when an edit written before #399, which made no version, falls after the previous approval (or
 * anywhere, on a first approval). An approval from before #399 has none of the five: version 1,
 * its author and changes unrecorded. Since #401 (ADR-0222; M15-D40 '담당자는 승인한 관리자로
 * 채운다') `assignedAdminId`, the 담당 관리자 the approval named — the approving admin, on a market
 * that had none (a seed draft or one from before #401); absent when it had one already.
 */
export interface MarketApprovedPayload {
  approvalId: string;
  checklist: MarketReviewChecklistItem[];
  reason: string;
  version: number;
  authorId: string;
  sinceVersion: number | null;
  changedItems: ContentVersionItem[] | null;
  editorIds: string[] | null;
  assignedAdminId?: string;
  /**
   * Since #402 (ADR-0224): the run the approval made of the version (`market_validation_runs.id`),
   * the warnings it passed (none on a run that passed) and their 경고 무시 사유 (null with none).
   */
  validationRunId: string;
  warnings: MarketValidationWarningCheck[];
  warningReason: string | null;
  resultUnconfirmed?: true;
  resultUnconfirmedReason?: string | null;
  /**
   * Since #404 (ADR-0226; M15-D11): the open timing the approval chose (absent when it chose none
   * and kept the stored scheduled open) and the scheduled open it left the market with, ISO.
   */
  openTiming?: OpenTiming;
  scheduledOpenAt?: string;
}
/** `rejected`'s payload (and `market_reject`'s). */
export interface MarketRejectedPayload {
  approvalId: string;
  rejectReason: MarketRejectReason;
  reason: string;
}
/** `reverted`'s payload; `market_revert` adds `from`, the status it left. */
export interface MarketRevertedPayload {
  /**
   * The request it ended (REVIEW) or the approved one (SCHEDULED); null for a seed 개장 예정
   * market (ADR-0210), which reached SCHEDULED through the seed and no review.
   */
  approvalId: string | null;
  reason: string;
}
/**
 * `approval_released`'s payload (#404, ADR-0226; N07 §4.3 '승인 후 변경되면 승인을 해제하고 다시
 * 검토한다', M15-D10): an edit of an approved SCHEDULED market's version items, or a new liquidity
 * version of it, sent it back to REVIEW — the request it opened (`approvalId`, as a submission's),
 * the approved request it released and the version that one approved (`releasedVersion`), the
 * version the edit made, which the new request is for, the items it changed (in
 * CONTENT_VERSION_ITEMS order), the edit's reason (the edit's own, RELEASE_REASON_REQUIRED, or the
 * liquidity version's) and the lead-close gap the market keeps from its submission. The edit's own
 * `market_update` record names the release too (`approvalReleased`).
 */
export interface MarketApprovalReleasedPayload {
  approvalId: string;
  releasedApprovalId: string;
  releasedVersion: number;
  version: number;
  changedItems: ContentVersionItem[];
  reason: string;
  leadCloseGapMinutes: number | null;
}
/** `open_rescheduled`'s payload (and `market_reschedule`'s): ISO instants. */
export interface MarketOpenRescheduledPayload {
  before: string;
  after: string;
  reason: string;
}

/**
 * One entry of the 검수 기록 (`AdminMarket.review.log`): a review event as the admin detail shows
 * it — who (null when the account behind the event's actor is gone), when, the status change (both
 * null for `open_rescheduled`) and what the event's payload says, each field null where its type
 * carries none: the reason of an approval, a 반려, a 되돌리기 or a reschedule (null for a
 * submission), a 반려's reason from the list, an approval's checklist, and a reschedule's times.
 * Since #399 (ADR-0220) a submission's and an approval's 내용 버전 (`version` — 1 for one from
 * before it, `recordedContentVersion`), and an approval's author and changes to it
 * (`MarketApprovedPayload`): `author`, `sinceVersion`, `changedItems` and `editors` (each id as
 * the admin records name it) — all four null for an approval from before #399, which recorded
 * none, and the last two for one whose changes went partly unrecorded (an edit from before #399).
 * Since #404 (ADR-0226) an approval's open timing (`openTiming`, null when it chose none) and the
 * scheduled open it left (`scheduledOpenAfter`), and a release (`approval_released`): the version
 * the edit made (`version`), the version the released approval approved (`sinceVersion`) and the
 * items that released it (`changedItems`), its actor the admin whose edit it was.
 */
export const marketReviewLogEntrySchema = z
  .object({
    type: marketReviewEventTypeSchema,
    actor: adminAccountActorSchema.nullable(),
    at: z.iso.datetime(),
    fromStatus: marketStatusSchema.nullable(),
    toStatus: marketStatusSchema.nullable(),
    reason: z.string().nullable(),
    rejectReason: marketRejectReasonSchema.nullable(),
    checklist: z.array(marketReviewRecordedChecklistItemSchema).nullable(),
    scheduledOpenBefore: z.iso.datetime().nullable(),
    scheduledOpenAfter: z.iso.datetime().nullable(),
    version: contentVersionSchema.nullable(),
    author: adminAccountActorSchema.nullable(),
    sinceVersion: contentVersionSchema.nullable(),
    changedItems: z.array(contentVersionItemSchema).nullable(),
    editors: z.array(adminAccountActorSchema).nullable(),
    /**
     * An approval's warnings it passed and its 경고 무시 사유 (#402, ADR-0224): `[]` and null for one
     * whose run passed; both null for an approval from before #402 and for any other entry.
     */
    warnings: z.array(marketValidationCheckCodeSchema).nullable(),
    warningReason: z.string().nullable(),
    resultUnconfirmed: z.literal(true).optional(),
    resultUnconfirmedReason: z.string().nullable().optional(),
    openTiming: openTimingSchema.nullable(),
  })
  .meta({ id: 'MarketReviewLogEntry' });
export type MarketReviewLogEntry = z.infer<typeof marketReviewLogEntrySchema>;

/** The pending review request: who submitted the market and when. */
export const marketReviewPendingSchema = z
  .object({
    requestId: z.uuid(),
    requestedBy: adminAccountActorSchema,
    requestedAt: z.iso.datetime(),
  })
  .meta({ id: 'MarketReviewPending' });
export type MarketReviewPending = z.infer<typeof marketReviewPendingSchema>;

/** An unfinished market with the same YES condition and event deadline (the 중복 aid). */
export const marketReviewSameConditionSchema = z
  .object({
    id: z.uuid(),
    slug: z.string(),
    title: z.string(),
    status: marketStatusSchema,
  })
  .meta({ id: 'MarketReviewSameCondition' });
export type MarketReviewSameCondition = z.infer<typeof marketReviewSameConditionSchema>;

/**
 * The market's current 내용 버전 (#399, ADR-0220) and the write that made it: the items it changed
 * against the version before (none for version 1), who made it and when. `by` and `at` are null
 * where no record names them — version 1 of a market from before #399, its content as migration
 * 0089 found it — and `by` is null too once the account is gone.
 */
export const adminMarketContentVersionSchema = z
  .object({
    version: contentVersionSchema,
    changedItems: z.array(contentVersionItemSchema),
    by: adminAccountActorSchema.nullable(),
    at: z.iso.datetime().nullable(),
  })
  .meta({ id: 'AdminMarketContentVersion' });
export type AdminMarketContentVersion = z.infer<typeof adminMarketContentVersionSchema>;

/**
 * `AdminMarket.review`, in every status (#78): what the reviewer reads, and who made, edited and
 * submitted the market — a record, not a refusal (ADR-0219: any one admin decides).
 */
export const adminMarketReviewSchema = z
  .object({
    /** The pending `market_review` request: set exactly while the market is in REVIEW. */
    pending: marketReviewPendingSchema.nullable(),
    /** The current 내용 버전, which an approval names (`approveMarketReviewBodySchema.version`). */
    contentVersion: adminMarketContentVersionSchema,
    /** The creator (`AdminMarket.createdBy` is its id). */
    createdBy: adminAccountActorSchema,
    /**
     * Every admin with a `market_update` or `market_reschedule` record on the market, the first
     * edit first — the creator too when they edited it. A record: an editor decides the review as
     * any admin does (ADR-0219).
     */
    editors: z.array(adminAccountActorSchema),
    /**
     * The other markets in MARKET_REVIEW_UNFINISHED_STATUSES with exactly the same YES condition
     * (trimmed) and event deadline (the same instant), the checklist's 중복 aid; empty while
     * either is blank.
     */
    sameCondition: z.array(marketReviewSameConditionSchema),
    /** The 검수 기록, newest first. */
    log: z.array(marketReviewLogEntrySchema),
    /**
     * 자동 검증 (#402, ADR-0224): the run of the current 내용 버전 at this read, while the market is
     * a draft or in review — what the approval runs again; null in any other status (an approved
     * market is not validated again).
     */
    validation: marketValidationRunSchema.nullable(),
    semanticReview: semanticReviewSchema.nullable().optional(),
  })
  .meta({ id: 'AdminMarketReview' });
export type AdminMarketReview = z.infer<typeof adminMarketReviewSchema>;

// ---- the queue ------------------------------------------------------------------------
/**
 * One row of `GET /admin/market-reviews` (검수 대기, #78; query `cursorQuerySchema`): a market in
 * REVIEW and its pending request, the oldest request first. `categoryName` is the category's
 * `nameKo`.
 */
export const adminMarketReviewItemSchema = z
  .object({
    marketId: z.uuid(),
    slug: z.string(),
    title: z.string(),
    categoryName: z.string(),
    scheduledOpenAt: z.iso.datetime().nullable(),
    closeAt: z.iso.datetime(),
    requestedBy: adminAccountActorSchema,
    requestedAt: z.iso.datetime(),
    createdBy: adminAccountActorSchema,
  })
  .meta({ id: 'AdminMarketReviewItem' });
export type AdminMarketReviewItem = z.infer<typeof adminMarketReviewItemSchema>;
