import {
  APPROVAL_REASON_MAX_LENGTH,
  APPROVAL_REFUSALS,
  type ApprovalRefusal,
  type ApproveMarketReviewBody,
  MARKET_REJECT_REASONS,
  MARKET_REVIEW_CHECKLIST,
  type MarketRejectReason,
  type MarketReviewChecklistItem,
  type MarketStatus,
  MARKET_VALIDATION_CHECKS,
  type MarketValidationCheck,
  type MarketValidationCheckCode,
  type MarketValidationRun,
  type MarketValidationSeverity,
  KNOWN_RESULT_HOLD_ACTIVE,
  KNOWN_RESULT_HOLD_CHANGED,
  KNOWN_RESULT_HOLD_NOT_ACTIVE,
  OPEN_AFTER_KNOWN_RESULT,
  OPEN_TIMING_REQUIRED,
  type OpenTiming,
  REVIEW_VERSION_NOT_LATEST,
  SCHEDULED_OPEN_MOVED,
  SCHEDULED_OPEN_NOT_AHEAD,
  SEED_OPENING_BATCH_REVIEW,
  SEMANTIC_WARNINGS,
  SEMANTIC_REVIEW_PENDING,
  TIME_RULE_MESSAGES,
  WARNING_REASON_REQUIRED,
  type TimeRuleInput,
  isCompleteReviewChecklist,
  knownResultDates,
  timeRuleViolations,
} from '@buddha/shared';
import type { Route } from 'next';
import { copy } from '@/copy';
import { nicknameShown } from './account-closure';
import {
  type AdminMarketContentVersion,
  type AdminMarketReview,
  type ApiError,
  type MarketReviewLogEntry,
  isApiError,
  isApiUnreachable,
  isForAnotherAccount,
  validationField,
  validationMessage,
} from './api';
import { isoToKstLocal, kstLocalToIso } from './datetime';
import {
  type EventRow,
  VALIDATION_CHECK_LABEL,
  approvalReleasedRows,
  contentVersionItemList,
  issueStageRefusal,
  marketIdParam,
  openItemsRefused,
  reviewDetailRows,
  validationDetailsText,
} from './market-admin';

/**
 * The pure half of the 개설 검수 screens (#78, ADR-0099; ADR-0093 decision 2 #172 items 4·6): the
 * 만든·수정한·제출한 관리자 record (any one admin decides, ADR-0219), the 검수 기록's rows, what each
 * dialog may send, what a refusal says, what a write that went through says (#21, ADR-0100) and
 * whether a 개장 예정 market's close has passed before it opened. The 질문 검토 화면's panel and
 * dialogs (app/admin/markets/[id]/market-review-*.tsx, drawn by app/admin/markets/reviews/[id]/
 * since #403) draw them; the names of the checklist items and of
 * the 반려 사유 are lib/market-admin.ts's, which the 이벤트 로그 reads too.
 */

/**
 * A market's 질문 검토 화면 (#403, ADR-0225): the 검수 대기 list's rows and the admin detail's 질문 검토
 * card open it. A screen of the 질문 검토 area (ADR-0216 결정 3: the list that opens it is there).
 */
export function marketReviewScreenPath(id: string): Route {
  return `/admin/markets/reviews/${id}` as Route;
}

/**
 * What to confirm for each checklist item, one line under its name in the approval dialog (#172
 * item 4): since #402 (ADR-0224, M15-D9) the three items of meaning — a result already known,
 * an ambiguous criterion and independent judgement (item 3). The server's 자동 검증 checks the
 * rest (`validationLine`).
 */
export const REVIEW_CHECK_HINT: Record<MarketReviewChecklistItem, string> = {
  knownResult: copy.reviewCheckKnownResultHint,
  ambiguity: copy.reviewCheckAmbiguityHint,
  independence: copy.reviewCheckIndependenceHint,
};

// ---- 자동 검증 (#402) -----------------------------------------------------------------------

/**
 * The 자동 검증's one line (#402, ADR-0224; M15-D9), at the head of the 질문 검토 화면's 자동 검증 card
 * (#403, ADR-0225): '자동 검증: 통과', or the result and its failed checks in MARKET_VALIDATION_CHECKS
 * order —
 * '자동 검증: 경고(사유를 남기면 승인할 수 있음) — 제목의 비교어와 YES 조건 불일치'. A run with an
 * error names only the errors under '오류(승인할 수 없음)' and any warnings after them under their
 * own '경고', so no warning reads as an error: '자동 검증: 오류(승인할 수 없음) — 판정 출처 URL 누락
 * / 경고 — 제목의 비교어와 YES 조건 불일치'. Null without a run (a market past REVIEW).
 */
export function validationLine(
  run: MarketValidationRun | null,
  openClearable = false,
): string | null {
  if (run === null) return null;
  const head = `${copy.adminMarketValidation}: `;
  if (run.result === 'passed') return `${head}${copy.adminMarketValidationPassed}`;
  const failed = (severity: MarketValidationSeverity) =>
    MARKET_VALIDATION_CHECKS.filter((code) =>
      run.checks.some(
        (check) => check.check === code && check.severity === severity && !check.passed,
      ),
    )
      .map((code) => VALIDATION_CHECK_LABEL[code])
      .join(' · ');
  const warnings = failed('warning');
  if (run.result === 'warnings') {
    const label = run.checks.some(({ check, passed }) => !passed && check === 'claudeResultKnown')
      ? copy.adminMarketResultWarnings
      : copy.adminMarketValidationWarnings;
    return `${head}${label} — ${warnings}`;
  }
  // #404 (ADR-0226 I-11): errors the approval's 공개 방식 can clear say so, not '승인할 수 없음'.
  const label = openClearable
    ? copy.adminMarketValidationErrorsOpen
    : copy.adminMarketValidationErrors;
  const errors = `${head}${label} — ${failed('error')}`;
  return warnings === ''
    ? errors
    : `${errors} / ${copy.adminMarketValidationAlsoWarnings} — ${warnings}`;
}

/** The dates `knownResultByDate` reads, as a market holds them (`knownResultDates`). */
export type KnownResultMarket = Pick<TimeRuleInput, 'eventDeadline' | 'scheduledAnnouncementAt'>;

/**
 * Whether every error of the run is `knownResultByDate` found against the stored scheduled open,
 * neither date passed at the run's instant (#404, ADR-0226 I-11; M15-D11): the approval chooses
 * the open — 즉시, or a 예약 before the dates — and the server reads the dates against the open
 * it chooses, so its 공개 방식 can clear them. The approval dialog checks the open chosen
 * (`approveOpenDraft`).
 */
export function validationOpenClearable(
  run: MarketValidationRun | null,
  market: KnownResultMarket,
): boolean {
  if (run === null || run.result !== 'errors') return false;
  const errors = run.checks.filter((check) => check.severity === 'error' && !check.passed);
  const dates = { ...datesOf(market), scheduledOpenAt: null };
  return (
    errors.every((check) => check.check === 'knownResultByDate') &&
    knownResultDates(dates, Date.parse(run.ranAt)).length === 0
  );
}

function datesOf(market: KnownResultMarket): KnownResultMarket {
  return {
    eventDeadline: market.eventDeadline,
    scheduledAnnouncementAt: market.scheduledAnnouncementAt,
  };
}

/**
 * Whether the approval is off for the 자동 검증 (M15-D9 '오류(승인 버튼 비활성)'): the run of the
 * version on screen found an error no 공개 방식 clears (`validationOpenClearable`). The server runs
 * the checks again, at the open the approval chooses, and refuses it too.
 */
export function validationBlocksApproval(
  run: MarketValidationRun | null,
  market: KnownResultMarket,
): boolean {
  return run?.result === 'errors' && !validationOpenClearable(run, market);
}

/**
 * Whether the approval asks for a 경고 무시 사유: the run of the version on screen warns — beside
 * errors too, which only an approval whose 공개 방식 clears them reaches (#404).
 */
export function validationWarns(run: MarketValidationRun | null): boolean {
  return run?.checks.some((check) => check.severity === 'warning' && !check.passed) ?? false;
}

/** A failed check's mark on the 자동 검증 card (#403): M15-D9's 오류 or 경고. */
export const VALIDATION_SEVERITY_LABEL: Readonly<Record<MarketValidationSeverity, string>> = {
  error: copy.validationSeverityError,
  warning: copy.validationSeverityWarning,
};

/** One check of the 자동 검증 card (#403): its name, its severity, whether it passed, and why not. */
export interface ValidationCheckRow {
  check: MarketValidationCheckCode;
  label: string;
  severity: MarketValidationSeverity;
  passed: boolean;
  /** What it names when it failed (`validationDetailsText`), '' when it passed. */
  details: string;
  /** Only a failed similarMarkets check carries links to other admin details. */
  candidateIds: string[];
}

/**
 * The 질문 검토 화면's 자동 검증 card (#403, ADR-0225; N07 §9 '검증 오류'): every check of `run` in
 * MARKET_VALIDATION_CHECKS order — the errors, then the warnings (M15-D9) — each with
 * its severity and what it found; a check the run does not hold is left out. `gapMinutes` is the
 * 선행 마감 gap the check used (`AdminMarket.leadCloseGapMinutes`).
 */
export function validationCheckRows(
  run: Pick<MarketValidationRun, 'checks'>,
  gapMinutes: number | null,
): ValidationCheckRow[] {
  return MARKET_VALIDATION_CHECKS.flatMap((code) => {
    const check = run.checks.find((each) => each.check === code);
    if (check === undefined) return [];
    return [validationRow(check, gapMinutes)];
  });
}

function validationRow(check: MarketValidationCheck, gap: number | null): ValidationCheckRow {
  return {
    check: check.check,
    label: VALIDATION_CHECK_LABEL[check.check],
    severity: check.severity,
    passed: check.passed,
    details: validationDetailsText(check, gap),
    candidateIds:
      check.check === 'similarMarkets' && !check.passed
        ? [...new Set(check.details.map(marketIdParam).filter((id) => id !== undefined))]
        : [],
  };
}

type AcknowledgedFindings = NonNullable<ApproveMarketReviewBody['acknowledgedFindings']>;
export interface ApprovalWarnings {
  line: string;
  rows: ValidationCheckRow[];
  acknowledgedFindings: AcknowledgedFindings;
}

const semanticCheck = ({ check }: { check: string }) =>
  SEMANTIC_WARNINGS.some((code) => code === check);

/** Only the findings a reviewer can identify on screen can be acknowledged (#437). */
function approvalFindings(
  line: string,
  failures: { check: string; details: string[] }[],
): ApprovalWarnings {
  const rows: ValidationCheckRow[] = [];
  const acknowledgedFindings: AcknowledgedFindings = [];
  for (const check of [
    'sourceUnreachable',
    'evidenceTimeMissing',
    'similarMarkets',
    'scheduleConflict',
    ...SEMANTIC_WARNINGS,
  ] as const) {
    const matches = failures.filter((item) => item.check === check);
    if (matches.length === 0) continue;
    const details = [...new Set(matches.flatMap((item) => item.details))];
    const item = {
      check,
      severity: 'warning',
      passed: false,
      details,
    } satisfies MarketValidationCheck;
    const row = validationRow(item, null);
    rows.push(row);
    // Schedule conflicts belong to the reviewed version. The other findings can change.
    if (check === 'scheduleConflict') continue;
    if (semanticCheck(item) && details.length !== 1) continue;
    const visible =
      check === 'similarMarkets'
        ? row.candidateIds
        : details.filter(
            (path) => validationDetailsText({ ...item, details: [path] }, null) !== '',
          );
    if (visible.length) acknowledgedFindings.push({ check, details: visible });
  }
  return { line, rows, acknowledgedFindings };
}

/** The warning set the original approval dialog shows, before a server refusal. */
export function approvalWarnings(
  run: MarketValidationRun | null,
  market: KnownResultMarket,
): ApprovalWarnings | null {
  if (!run || !validationWarns(run)) return null;
  return approvalFindings(
    validationLine(run, validationOpenClearable(run, market))!,
    run.checks.filter((check) => check.severity === 'warning' && !check.passed),
  );
}

/**
 * Late receipts can add warnings or origins while the dialog is open. Retain the original
 * summary (including text warnings) and live links that only the approval endpoint reported.
 */
export function withCompletedReview(
  held: ApprovalWarnings | null,
  run: MarketValidationRun | null,
  market: KnownResultMarket,
): ApprovalWarnings | null {
  const incoming = run?.checks.filter((item) => !item.passed && semanticCheck(item));
  if (!incoming?.length) return held;
  if (!held) return approvalWarnings(run, market);
  const previous = held.rows.filter(semanticCheck);
  // Each check has one originating run, which may differ from the aggregate run.
  const latest = approvalFindings(held.line, incoming);
  if (
    latest.rows.every((row) =>
      previous.some((old) => old.check === row.check && old.details === row.details),
    )
  )
    return held;
  const retained = ({ check }: { check: string }) =>
    !latest.rows.some((row) => row.check === check);
  return {
    line: previous.length ? held.line : `${copy.adminSemanticNewWarnings} ${held.line}`,
    rows: [...held.rows.filter(retained), ...latest.rows],
    acknowledgedFindings: [
      ...held.acknowledgedFindings.filter(retained),
      ...latest.acknowledgedFindings,
    ],
  };
}

export function approvalOverride(
  reason: string | undefined,
  warnings: ApprovalWarnings | null,
): Pick<ApproveMarketReviewBody, 'warningReason' | 'acknowledgedFindings'> {
  if (reason === undefined || !warnings) return {};
  const { acknowledgedFindings } = warnings;
  return acknowledgedFindings.length
    ? { warningReason: reason, acknowledgedFindings }
    : { warningReason: reason };
}

/** Only a newer successful detail read can resolve a server-side pending refusal. */
export function semanticApprovalBlocked(
  status: NonNullable<AdminMarketReview['semanticReview']>['status'] | undefined,
  pendingAtRead: number | null,
  successfulReads: number | undefined,
): boolean {
  return (
    status === 'pending' ||
    (pendingAtRead !== null && (status === undefined || (successfulReads ?? 0) <= pendingAtRead))
  );
}

export function needsResultConfirmation(warnings: ApprovalWarnings | null): boolean {
  return warnings?.rows.some(({ check }) => check === 'claudeResultKnown') ?? false;
}

/** This attestation must come from the reviewer independently of the warning override. */
export function resultConfirmation(
  warnings: ApprovalWarnings | null,
  confirmed: boolean,
  text: string,
): Pick<ApproveMarketReviewBody, 'resultUnconfirmed' | 'resultUnconfirmedReason'> | null {
  if (!needsResultConfirmation(warnings)) return {};
  const { reason, error } = reviewReasonDraft(text);
  return confirmed && !error ? { resultUnconfirmed: true, resultUnconfirmedReason: reason } : null;
}

/**
 * The places an admin holds in a market's review, in this order: made it, edited its content,
 * submitted the pending request. A record (ADR-0219): none of them keeps the admin from deciding
 * it, as #172 item 5 did before.
 */
const REVIEW_ROLES = ['creator', 'editor', 'requester'] as const;
type ReviewRole = (typeof REVIEW_ROLES)[number];

/** Each place, as the 만든·수정한·제출한 관리자 list names it. */
const REVIEW_ROLE_LABEL: Record<ReviewRole, string> = {
  creator: copy.adminMarketReviewRoleCreator,
  editor: copy.adminMarketReviewRoleEditor,
  requester: copy.adminMarketReviewRoleRequester,
};

/** The parts of `AdminMarket.review` that say who made, edited and submitted it. */
export type ReviewParties = Pick<AdminMarketReview, 'createdBy' | 'editors' | 'pending'>;

/** One account of the 만든·수정한·제출한 관리자 list. */
export interface ReviewParty {
  id: string;
  /** The nickname, or '탈퇴한 사용자' for an account closed since (`nicknameShown`). */
  name: string;
  /** Every place it holds, in REVIEW_ROLES order: '만든 관리자 · 수정한 관리자'. */
  roles: string;
  /** The admin on screen: the row ends '(나)'. */
  viewer: boolean;
}

/**
 * Who made, edited and submitted the market (#78; a record since ADR-0219): the creator, every
 * admin who edited the content (the first edit first) and the submitter while a request is
 * pending — one row per account, the places it holds joined, in the order an account first
 * appears there.
 */
export function reviewParties(
  review: ReviewParties,
  operatorId: string | undefined,
): ReviewParty[] {
  const rows = new Map<string, { name: string; roles: Set<ReviewRole> }>();
  const add = (actor: { id: string; nickname: string | null }, role: ReviewRole) => {
    const row = rows.get(actor.id) ?? { name: nicknameShown(actor.nickname), roles: new Set() };
    row.roles.add(role);
    rows.set(actor.id, row);
  };
  add(review.createdBy, 'creator');
  for (const editor of review.editors) add(editor, 'editor');
  if (review.pending !== null) add(review.pending.requestedBy, 'requester');
  return [...rows].map(([id, row]) => ({
    id,
    name: row.name,
    roles: REVIEW_ROLES.filter((role) => row.roles.has(role))
      .map((role) => REVIEW_ROLE_LABEL[role])
      .join(' · '),
    viewer: id === operatorId,
  }));
}

/**
 * Whether the 만든·수정한·제출한 관리자 list is shown: while the market is a draft or in review. Past
 * the decision the 검수 기록 says who decided.
 */
export function showsReviewParties(status: MarketStatus): boolean {
  return status === 'draft' || status === 'review';
}

/** A 내용 버전's name: 'v' and its number ('v3'), composed as copy composes every number. */
export function contentVersionName(version: number): string {
  return `${copy.contentVersionName}${String(version)}`;
}

/**
 * The 승인 칸's one line of the 내용 버전 (#399, ADR-0220; on the 질문 검토 화면 since #403):
 * '내용 버전 v3 · 바뀐 항목: 질문 · 거래 마감' — the items the version changed against the one before,
 * '처음 버전' for version 1, nothing more for a version no record names.
 */
export function contentVersionLine(current: AdminMarketContentVersion): string {
  const head = `${copy.adminMarketReviewContentVersion} ${contentVersionName(current.version)}`;
  if (current.changedItems.length > 0) {
    const items = contentVersionItemList(current.changedItems);
    return `${head} · ${copy.adminMarketReviewContentVersionChanged} ${items}`;
  }
  return current.version === 1 ? `${head} · ${copy.adminMarketReviewContentVersionFirst}` : head;
}

/**
 * A 검수 기록 entry's 내용 버전 rows (#399, ADR-0220): a submission's '제출 버전 v2'; an approval's
 * '승인 버전 v3', then — recorded since #399 — the version its market's previous approval approved
 * ('이전 승인 버전', on a market approved before), its author ('작성자': the creator, who wrote
 * version 1; N07 §4.3), the items changed since ('바뀐 항목', '없음' for none) and the admins who
 * changed them ('고친 관리자'). An approval from before #399 says its version, 1, and nothing of
 * its author or changes, which it did not record; one whose changes an edit from before #399 left
 * unrecorded says no 바뀐 항목 or 고친 관리자 — never '없음'.
 */
function contentVersionRows(entry: MarketReviewLogEntry): EventRow[] {
  if (entry.version === null) return [];
  // #404 (M15-D10): a 승인 해제 names the new version, the released one and the items changed.
  if (entry.type === 'approval_released') {
    return entry.sinceVersion === null || entry.changedItems === null
      ? []
      : approvalReleasedRows(entry.version, entry.sinceVersion, entry.changedItems);
  }
  const version = contentVersionName(entry.version);
  if (entry.type === 'submitted')
    return [{ label: copy.reviewLogSubmittedVersion, value: version }];
  if (entry.type !== 'approved') return [];
  const rows: EventRow[] = [{ label: copy.reviewLogApprovedVersion, value: version }];
  if (entry.sinceVersion !== null) {
    rows.push({ label: copy.reviewLogSinceVersion, value: contentVersionName(entry.sinceVersion) });
  }
  if (entry.author !== null) {
    rows.push({ label: copy.reviewLogAuthor, value: nicknameShown(entry.author.nickname) });
  }
  if (entry.changedItems !== null) {
    rows.push({
      label: copy.reviewLogChangedItems,
      value:
        entry.changedItems.length === 0
          ? copy.reviewLogNone
          : contentVersionItemList(entry.changedItems),
    });
  }
  if (entry.editors !== null) {
    rows.push({
      label: copy.reviewLogEditors,
      value:
        entry.editors.length === 0
          ? copy.reviewLogNone
          : entry.editors.map((editor) => nicknameShown(editor.nickname)).join(' · '),
    });
  }
  return rows;
}

/**
 * One 검수 기록 entry's rows (#78): its status change as the badges name the statuses ('검수 중 →
 * 초안'; none for a reschedule, which changes none), the 내용 버전 a submission or an approval was
 * about with an approval's changes (`contentVersionRows`, #399), then what the record says
 * (`reviewDetailRows`: a 반려's reason and 설명, an approval's checklist and reason with the
 * 자동 검증's warnings it passed and their reason (#402), a reschedule's times and reason, a
 * 되돌리기's reason). `statusLabel` is the badges' MARKET_STATUS_LABEL and
 * `time` renders a reschedule's instants — the panel's `formatKst`, as every admin time.
 */
export function reviewLogRows(
  entry: MarketReviewLogEntry,
  statusLabel: Readonly<Record<MarketStatus, string>>,
  time: (iso: string) => string,
): EventRow[] {
  const change =
    entry.fromStatus !== null && entry.toStatus !== null
      ? [
          {
            label: copy.reviewLogStatus,
            value: `${statusLabel[entry.fromStatus]} → ${statusLabel[entry.toStatus]}`,
          },
        ]
      : [];
  return [
    ...change,
    ...contentVersionRows(entry),
    ...reviewDetailRows(
      {
        type: entry.type,
        openTiming: entry.openTiming,
        rejectReason: entry.rejectReason,
        checklist: entry.checklist,
        scheduledOpenBefore: entry.scheduledOpenBefore,
        scheduledOpenAfter: entry.scheduledOpenAfter,
        reason: entry.reason,
        warnings: entry.warnings,
        warningReason: entry.warningReason,
        resultUnconfirmedReason: entry.resultUnconfirmedReason ?? null,
      },
      time,
    ),
  ];
}

/** Who wrote a 검수 기록 entry: the nickname, '탈퇴한 사용자' for an account gone since. */
export function reviewActorName(actor: MarketReviewLogEntry['actor']): string {
  return nicknameShown(actor?.nickname ?? null);
}

/**
 * A 개장 예정 market whose close has come before it opened (#21, ADR-0100; ADR-0093 decision 2 #172
 * item 6): the worker opens a SCHEDULED market only while its close is ahead, so this one stays
 * 개장 예정 — public as such — until an admin sends it back to a draft to fix its times; the
 * reschedule is refused too (a close already passed). The panel warns in place of its note.
 *
 * Judged at `readAt`, the instant the row was read (the admin query's `dataUpdatedAt`), not at the
 * instant it is drawn: a row read before the close says nothing of what the worker did since — it
 * may have opened the market, and the close job closed it — so only the server's own answer from
 * after the close, still 개장 예정, is a market that will not open (Codex review on #21). The
 * detail re-reads a SCHEDULED market at its close for that answer (`scheduledMarketPollDelay` in
 * market-admin.ts). At the close itself, as the open's rule reads it (`close_at > now` to open), on
 * the browser's clock — as the browser received the row, so a clock running ahead of the
 * database's, or an answer crossing the close in flight, can call lapsed a row the server read a
 * moment before (ADR-0100 7-13).
 */
export function scheduledCloseLapsed(
  market: { status: MarketStatus; closeAt: string },
  readAt: number,
): boolean {
  if (market.status !== 'scheduled') return false;
  const closeAt = new Date(market.closeAt).getTime();
  return !Number.isNaN(closeAt) && closeAt <= readAt;
}

/**
 * A 개장 예정 market the seed made public with no review (ADR-0210): one of the seed's 개장 예정
 * list, inserted straight into SCHEDULED, or a seed draft nobody had touched, which the seed moved
 * there (`seed_scheduled`). Told by its empty 검수 기록: every other way into SCHEDULED is an
 * approval, which leaves its submission and its approval in the record, and the record keeps the
 * newest REVIEW_LOG_LIMIT entries, never fewer. Neither seed event is a review event
 * (MARKET_REVIEW_EVENT_TYPES), and a seed market gains none while it stays SCHEDULED: the
 * reschedule refuses it, and a 되돌리기 makes it a draft. A row built straight into SCHEDULED by a
 * test fixture reads the same, which costs nothing (the note is all that changes).
 *
 * Such a market has no liquidity and no scheduled open, so it never opens as it is, and the
 * worker sends it back to a draft at its close; the panel says so in place of the 개장 예정 note
 * and the lapsed-close warning, and offers no reschedule.
 */
export function isSeedScheduled(market: {
  status: MarketStatus;
  review: { log: readonly unknown[] };
}): boolean {
  return market.status === 'scheduled' && market.review.log.length === 0;
}

// ---- what each dialog may send ---------------------------------------------------------------

/**
 * A reason as typed: trimmed, and why it cannot be sent (blank, or past APPROVAL_REASON_MAX_LENGTH
 * — `approvalReasonSchema`, the one every review write takes), or null when it can.
 */
export function reviewReasonDraft(text: string): { reason: string; error: string | null } {
  const reason = text.trim();
  const ok = reason.length >= 1 && reason.length <= APPROVAL_REASON_MAX_LENGTH;
  return { reason, error: ok ? null : copy.errMarketReviewReason };
}

/**
 * 승인 (#172 item 4): ready only once every checklist item is confirmed (`isCompleteReviewChecklist`,
 * the server's own rule), a reason is typed and — when the version on screen warns (`warns`,
 * #402) — a 경고 무시 사유 too, sent only then. The checklist goes in the checklist's order.
 */
export function approveDraft(
  checked: readonly MarketReviewChecklistItem[],
  reasonText: string,
  warningText = '',
  warns = false,
): {
  ready: boolean;
  checklist: MarketReviewChecklistItem[];
  reason: string;
  warningReason: string | undefined;
} {
  const checklist = MARKET_REVIEW_CHECKLIST.filter((item) => checked.includes(item));
  const { reason, error } = reviewReasonDraft(reasonText);
  const warning = reviewReasonDraft(warningText);
  return {
    ready:
      isCompleteReviewChecklist(checklist) && error === null && (!warns || warning.error === null),
    checklist,
    reason,
    warningReason: warns ? warning.reason : undefined,
  };
}

/**
 * The 공개 방식 a 승인 dialog opens on (#404, M15-D11): 예약 at the market's own scheduled open while
 * that is ahead of `now`, 즉시 once it has passed (an approval past it opened at once before #404),
 * and none for a market with no scheduled open — the admin picks one.
 */
export function initialOpenChoice(
  scheduledOpenAt: string | null,
  now: number,
): { timing: OpenTiming | null; local: string } {
  if (scheduledOpenAt === null) return { timing: null, local: '' };
  const at = new Date(scheduledOpenAt).getTime();
  if (Number.isNaN(at)) return { timing: null, local: '' };
  return at > now
    ? { timing: 'scheduled', local: isoToKstLocal(scheduledOpenAt) }
    : { timing: 'immediate', local: '' };
}

/**
 * Whether the market's stored scheduled open is not the one a 승인 dialog read (#404): in review
 * it changes by an edit that makes no 내용 버전 (ADR-0220), so the version check misses it, and the
 * dialog's 예약 would send the old instant over the new one — the dialog holds its confirm.
 */
export function scheduledOpenMoved(read: string | null, current: string | null): boolean {
  if (read === null || current === null) return read !== current;
  return new Date(read).getTime() !== new Date(current).getTime();
}

/**
 * The 공개 방식 of a 승인 (#404, M15-D11), from the dialog's choice and its KST `datetime-local`:
 * 즉시 is ready as it is; 예약 needs an instant ahead of `now` (SCHEDULED_OPEN_NOT_AHEAD), before
 * the close (the order rule, openBeforeClose) and before the 사건 기한 and the announcement
 * (`knownResultDates`, OPEN_AFTER_KNOWN_RESULT; ADR-0226 I-11) — `atError` says which, under the
 * field. The server checks them again (ADR-0224). The time is compared to the minute, as the field
 * shows it (`isoToKstLocal` drops seconds): a 예약 in the stored scheduled open's minute sends the
 * stored instant itself, so a default left as it was neither moves an open at :30 seconds to :00
 * nor reads it as not ahead in its last minute.
 */
export function approveOpenDraft(
  timing: OpenTiming | null,
  local: string,
  market: RescheduleMarket,
  now: number,
): {
  ready: boolean;
  openTiming: OpenTiming | null;
  scheduledOpenAt: string | null;
  atError: string | null;
} {
  if (timing !== 'scheduled') {
    return { ready: timing !== null, openTiming: timing, scheduledOpenAt: null, atError: null };
  }
  const stored = market.scheduledOpenAt;
  const scheduledOpenAt =
    stored !== null && local !== '' && local === isoToKstLocal(stored)
      ? new Date(stored).toISOString()
      : kstLocalToIso(local);
  let atError: string | null = null;
  if (local !== '' && scheduledOpenAt === null) atError = copy.errMarketReviewRescheduleTime;
  else if (scheduledOpenAt !== null && new Date(scheduledOpenAt).getTime() <= now) {
    atError = copy.errMarketReviewOpenNotAhead;
  } else if (
    scheduledOpenAt !== null &&
    timeRuleViolations({ ...market, scheduledOpenAt }, market.leadCloseGapMinutes).some(
      (violation) => violation.rule === 'openBeforeClose',
    )
  ) {
    atError = copy.errMarketTimeOpenBeforeClose;
  } else if (
    scheduledOpenAt !== null &&
    knownResultDates({ ...datesOf(market), scheduledOpenAt }, now).length > 0
  ) {
    atError = copy.errMarketReviewRescheduleKnownResult;
  }
  return {
    ready: scheduledOpenAt !== null && atError === null,
    openTiming: timing,
    scheduledOpenAt,
    atError,
  };
}

/** A 반려 사유 as the select holds it ('' for none picked), or null. */
export function rejectReasonOf(value: string): MarketRejectReason | null {
  return MARKET_REJECT_REASONS.find((reason) => reason === value) ?? null;
}

/** 반려 (#172 item 4): ready once a reason is picked from the list and the 설명 is typed. */
export function rejectDraft(
  value: string,
  descriptionText: string,
): { ready: boolean; rejectReason: MarketRejectReason | null; reason: string } {
  const rejectReason = rejectReasonOf(value);
  const { reason, error } = reviewReasonDraft(descriptionText);
  return { ready: rejectReason !== null && error === null, rejectReason, reason };
}

/** 되돌리기 (#172 item 6): ready once its reason is typed. */
export function revertDraft(reasonText: string): { ready: boolean; reason: string } {
  const { reason, error } = reviewReasonDraft(reasonText);
  return { ready: error === null, reason };
}

/** The times the reschedule's order rule reads: the market's, the new scheduled open in them. */
export type RescheduleMarket = TimeRuleInput & { leadCloseGapMinutes: number | null };

/**
 * 예정 개장 시각 변경 (#172 item 6, ADR-0093 decision 3 '#21 앞당긴 개장'), from the dialog's KST
 * `datetime-local` and its reason:
 * - `scheduledOpenAt`: the instant typed, or null while it is blank or unreadable;
 * - `atError`: what is said under the field — an unreadable date, or the order rule the server
 *   checks again on the merged times (`timeRuleViolations` at the market's gap: of the rules only
 *   openBeforeClose can move, in whole minutes). A past instant is allowed, and opens the market
 *   at once (#21, ADR-0100: `reviewWriteSuccess`);
 * - `unchanged`: the instant the market holds already, which the server refuses ('unchanged') — not
 *   said, since the field opens on it: the confirm stays off until it moves;
 * - `ready`: a new, ordered instant and a reason.
 */
export function rescheduleDraft(
  local: string,
  reasonText: string,
  market: RescheduleMarket,
): {
  ready: boolean;
  scheduledOpenAt: string | null;
  atError: string | null;
  unchanged: boolean;
  reason: string;
} {
  const { reason, error } = reviewReasonDraft(reasonText);
  const scheduledOpenAt = kstLocalToIso(local);
  let atError: string | null = null;
  if (local !== '' && scheduledOpenAt === null) atError = copy.errMarketReviewRescheduleTime;
  else if (
    scheduledOpenAt !== null &&
    timeRuleViolations({ ...market, scheduledOpenAt }, market.leadCloseGapMinutes).some(
      (violation) => violation.rule === 'openBeforeClose',
    )
  ) {
    atError = copy.errMarketTimeOpenBeforeClose;
  }
  const stored = market.scheduledOpenAt === null ? null : new Date(market.scheduledOpenAt);
  const unchanged =
    scheduledOpenAt !== null &&
    stored !== null &&
    !Number.isNaN(stored.getTime()) &&
    stored.toISOString() === scheduledOpenAt;
  return {
    ready: scheduledOpenAt !== null && atError === null && !unchanged && error === null,
    scheduledOpenAt,
    atError,
    unchanged,
    reason,
  };
}

// ---- what a write that went through says -----------------------------------------------------

/** The two review writes that can open the market (#21): 승인 and 예정 개장 시각 변경. */
export type OpeningReviewWrite = 'approve' | 'reschedule';

/**
 * The toast of a 승인 or an 예정 개장 시각 변경 that went through (#21, ADR-0100), from the status of
 * the market the write answered with. `open` when the scheduled open had come by the write's own
 * instant, so the same transaction opened the market (an approval past the scheduled open opens at
 * once, ADR-0093 decision 2 #172 item 6; a scheduled open moved to now or earlier opens it,
 * decision 3 '#21 앞당긴 개장'): the toast says it opened. Otherwise the market is 개장 예정, which
 * the worker opens at its scheduled open, and the toast is the write's own.
 */
export function reviewWriteSuccess(
  write: OpeningReviewWrite,
  status: MarketStatus,
  timing?: OpenTiming,
): string {
  const opened = status === 'open';
  if (write === 'approve') {
    if (opened) return copy.adminMarketReviewApprovedOpened;
    // #404 (M15-D11): 즉시 opens at the next open scan, not in the approval's own write.
    return timing === 'immediate'
      ? copy.adminMarketReviewApprovedImmediate
      : copy.adminMarketReviewApproved;
  }
  return opened ? copy.adminMarketReviewRescheduledOpened : copy.adminMarketReviewRescheduled;
}

// ---- what a refusal says ---------------------------------------------------------------------

/**
 * The approval refusals as the review says them, every approval screen's words. A review meets
 * `decided` and `retracted` alone since ADR-0219 made it one admin's: `requester`, `creator` and
 * `editor` are an API from before it; `no_decider` is a supplement request's (#80).
 */
const REVIEW_REFUSAL_MESSAGES: Readonly<Record<ApprovalRefusal, string>> = {
  requester: copy.errApprovalRequester,
  creator: copy.errApprovalCreator,
  editor: copy.errApprovalEditor,
  decided: copy.errApprovalDecided,
  retracted: copy.errApprovalRetracted,
  not_requester: copy.errApprovalNotRequester,
  no_decider: copy.errApprovalNoDecider,
};

/** The fields of the review dialogs a refusal can land under. */
export type ReviewField =
  | 'reason'
  | 'rejectReason'
  | 'scheduledOpenAt'
  | 'checklist'
  | 'warningReason'
  | 'resultUnconfirmedReason'
  | 'openTiming';

/**
 * Where a refused review write is said (#78):
 * - `field`: under the input it is about — the reason (or a 반려's 설명), the 반려 사유, the checklist,
 *   the new scheduled open ('unchanged', or the order rule: TIME_RULE_MESSAGES.openBeforeClose),
 *   the 경고 무시 사유 (#402: a warning the screen had not read). `refresh` on 'unchanged' and on the
 *   warning: what is on screen is behind the server, so the detail — and the dialog's 현재 line or
 *   its 경고 무시 사유 field — is read again;
 * - `alert`: in the dialog, which stays — APPROVAL_NOT_ALLOWED by its reason, OPEN_ITEMS_MISSING at
 *   the approval ('…초안으로 되돌려 고쳐 주세요: 카테고리'), MARKET_VALIDATION_FAILED by its checks
 *   (#402: '…초안으로 되돌려 고쳐 주세요: 판정 출처 URL 누락'), a close already passed, a status another
 *   admin moved, a scheduled open another admin moved (#404), the market gone, a session ended or
 *   a role revoked, a request that never reached the API. `refresh` when the screen behind is out
 *   of date: the caller reads the detail again;
 * - `toast`: the cookie of another account (ADR-0092): nothing was done, the dialog closes — the
 *   page drops it once the session names the admin really signed in — and the session is asked
 *   again.
 */
export type ReviewFailure =
  | { kind: 'field'; field: ReviewField; message: string; refresh: boolean }
  | { kind: 'alert'; message: string; refresh: boolean }
  | { kind: 'toast'; message: string };

export function reviewFailure(error: unknown): ReviewFailure {
  const alert = (message: string, refresh = false): ReviewFailure => ({
    kind: 'alert',
    message,
    refresh,
  });
  const field = (name: ReviewField, message: string, refresh = false): ReviewFailure => ({
    kind: 'field',
    field: name,
    message,
    refresh,
  });
  if (isForAnotherAccount(error)) return { kind: 'toast', message: copy.sessionChanged };
  if (isApiError(error, 'UNAUTHENTICATED')) return alert(copy.errUnauthenticated);
  // Not the account check above: AdminGuard's, once another admin revoked this one's role.
  if (isApiError(error, 'FORBIDDEN')) return alert(copy.adminOnly);
  if (isApiError(error, 'APPROVAL_NOT_ALLOWED')) {
    const refusal = APPROVAL_REFUSALS.find((reason) => reason === validationMessage(error));
    return alert(refusal === undefined ? copy.errUnknown : REVIEW_REFUSAL_MESSAGES[refusal], true);
  }
  if (isApiError(error, 'OPEN_ITEMS_MISSING')) {
    const items = openItemsRefused(error);
    return alert(
      items === ''
        ? `${copy.errMarketReviewOpenItems}.`
        : `${copy.errMarketReviewOpenItems}: ${items}`,
      true,
    );
  }
  if (isApiError(error, 'MARKET_VALIDATION_FAILED')) {
    const checks = validationChecksRefused(error);
    return alert(
      checks === ''
        ? `${copy.errMarketReviewValidation}.`
        : `${copy.errMarketReviewValidation}: ${checks}`,
      true,
    );
  }
  if (isApiError(error, 'NOT_FOUND')) return alert(copy.adminMarketNotFound, true);
  if (isApiError(error, 'VALIDATION_ERROR')) {
    const stage = issueStageRefusal(error);
    if (stage) return alert(stage, true);
    switch (validationField(error)) {
      case 'status':
        // #404 (ADR-0226 I-9): a seed batch's market in review keeps the liquidity it pinned.
        return validationMessage(error) === SEED_OPENING_BATCH_REVIEW
          ? alert(copy.errMarketSeedBatchReview, true)
          : alert(copy.errMarketStatus, true);
      // #404 (ADR-0226 I-9): a seed batch's request whose pinned liquidity version fell behind.
      case 'requestId':
        return validationMessage(error) === SEED_OPENING_BATCH_REVIEW
          ? alert(copy.errMarketSeedBatchStale, true)
          : alert(copy.errMarketInvalid);
      // #399: the content changed after the screen read it — read it again. A `version` the body
      // lacks or malformed is no such refusal: this screen always sends the one it read.
      case 'version':
        if (validationMessage(error) === SEMANTIC_REVIEW_PENDING)
          return alert(copy.adminSemanticWaitForApproval, true);
        return validationMessage(error) === REVIEW_VERSION_NOT_LATEST
          ? alert(copy.errMarketReviewVersionNotLatest, true)
          : alert(copy.errMarketInvalid, true);
      // #404 (ADR-0226 I-6): the stored scheduled open moved after the dialog read it (an edit in
      // review makes no new version) — read it again; the dialog then holds its confirm.
      case 'expectedScheduledOpenAt':
        return validationMessage(error) === SCHEDULED_OPEN_MOVED
          ? alert(copy.adminMarketReviewOpenMoved, true)
          : alert(copy.errMarketInvalid, true);
      case 'closeAt':
        return alert(copy.errMarketReviewCloseAtPassed, true);
      // #406 (Codex review): the hold the release dialog showed was released and another set
      // since — read it again before releasing it.
      case 'holdId':
        return validationMessage(error) === KNOWN_RESULT_HOLD_CHANGED
          ? alert(copy.errKnownResultHoldChanged, true)
          : alert(copy.errMarketInvalid, true);
      // #406 (M15-D12): another admin set or released the hold after the screen read it.
      case 'knownResultHold':
        return validationMessage(error) === KNOWN_RESULT_HOLD_ACTIVE
          ? alert(copy.errKnownResultHoldActive, true)
          : validationMessage(error) === KNOWN_RESULT_HOLD_NOT_ACTIVE
            ? alert(copy.errKnownResultHoldNotActive, true)
            : alert(copy.errMarketInvalid, true);
      case 'checklist':
        return field('checklist', copy.errMarketReviewChecklist);
      case 'reason':
        return field('reason', copy.errMarketReviewReason);
      case 'rejectReason':
        return field('rejectReason', copy.errMarketReviewRejectReason);
      case 'warningReason':
        return field('warningReason', copy.errMarketReviewWarningReason, true);
      case 'resultUnconfirmed':
      case 'resultUnconfirmedReason':
        return field('resultUnconfirmedReason', copy.errSemanticResult, true);
      // #404 (M15-D11): a market with no scheduled open is approved with a 공개 방식.
      case 'openTiming':
        return validationMessage(error) === OPEN_TIMING_REQUIRED
          ? field('openTiming', copy.errMarketReviewOpenTiming, true)
          : alert(copy.errMarketInvalid);
      case 'scheduledOpenAt': {
        const message = validationMessage(error);
        if (message === 'unchanged') {
          return field('scheduledOpenAt', copy.errMarketReviewRescheduleUnchanged, true);
        }
        // #402 (ADR-0224; M15-D9): the 사건 기한 or the announcement passed, or comes at or before
        // the open asked for — a result known by date.
        if (message === OPEN_AFTER_KNOWN_RESULT) {
          return field('scheduledOpenAt', copy.errMarketReviewRescheduleKnownResult, true);
        }
        // #404 (M15-D11): a 예약 공개 at a time already passed.
        if (message === SCHEDULED_OPEN_NOT_AHEAD) {
          return field('scheduledOpenAt', copy.errMarketReviewOpenNotAhead);
        }
        return field(
          'scheduledOpenAt',
          message === TIME_RULE_MESSAGES.openBeforeClose.scheduledOpenAt
            ? copy.errMarketTimeOpenBeforeClose
            : copy.errMarketReviewRescheduleTime,
        );
      }
      default:
        return alert(copy.errMarketInvalid);
    }
  }
  return alert(isApiUnreachable(error) ? copy.errNetwork : copy.errUnknown);
}

/** The refusal has all current variable findings, even if the next GET reuses a passing run. */
export function approvalWarningRefusal(
  error: unknown,
  run?: MarketValidationRun | null,
): ApprovalWarnings | null {
  if (!isApiError(error, 'VALIDATION_ERROR') || !Array.isArray(error.details)) return null;
  const field = validationField(error);
  const known = field === 'resultUnconfirmed' || field === 'resultUnconfirmedReason';
  if (
    !known &&
    !(field === 'warningReason' && validationMessage(error) === WARNING_REASON_REQUIRED)
  )
    return null;
  const failures = (error.details as unknown[]).flatMap((issue) => {
    if (typeof issue !== 'object' || issue === null || !('path' in issue) || !('message' in issue))
      return [];
    const { path, message } = issue;
    if (
      !Array.isArray(path) ||
      path[0] !== 'validation' ||
      typeof path[1] !== 'string' ||
      typeof message !== 'string'
    )
      return [];
    return [{ check: path[1], details: message.split(',').map((part) => part.trim()) }];
  });
  const fresh = approvalFindings(copy.adminMarketReviewApprovalWarnings, failures);
  if (known && !needsResultConfirmation(fresh)) return null;
  // The refusal refreshes #437 and #440. Earlier content checks still apply to this version.
  const fixed = (run?.checks ?? [])
    .filter(
      ({ check, passed }) =>
        !passed &&
        (check === 'titleComparison' ||
          check === 'exceptionCases' ||
          check === 'backgroundSentences'),
    )
    .map((item) => validationRow(item, null));
  return { ...fresh, rows: [...fixed, ...fresh.rows] };
}

/** The checks a MARKET_VALIDATION_FAILED names, in MARKET_VALIDATION_CHECKS order. */
function validationChecksRefused(error: ApiError): string {
  const named = Array.isArray(error.details)
    ? (error.details as unknown[]).map((issue) => {
        const path: unknown =
          typeof issue === 'object' && issue !== null
            ? (issue as { path?: unknown }).path
            : undefined;
        return Array.isArray(path) ? (path[0] as unknown) : undefined;
      })
    : [];
  return MARKET_VALIDATION_CHECKS.filter((code) => named.includes(code))
    .map((code) => VALIDATION_CHECK_LABEL[code])
    .join(' · ');
}
