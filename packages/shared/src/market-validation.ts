import * as z from 'zod';
import { INT4_MAX } from './constants.js';
import {
  type OpenItemsInput,
  TIME_RELATION_ITEMS,
  type TimeRelationItem,
  missingOpenItems,
  timeRelationMessage,
} from './market-open-items.js';
import { minuteOf, timeRuleViolations } from './market-times.js';
import { SEMANTIC_WARNINGS, type SemanticWarning } from './semantic-review.js';

/**
 * 자동 검증 (#402, ADR-0224; N07 §4.2 '기계적으로 확인 가능한 날짜·필수 필드 검사는 서버가 수행한다',
 * M15-D9·D13): the server's checks of a draft's content version, each an error or a warning.
 *
 * - An error (M15-D9 '오류(승인 버튼 비활성)') blocks the approval, whatever reason is given (N07
 *   §9 '승인 버튼은 필수 오류가 있으면 비활성화한다', '결과가 이미 확정됐거나 … 강제로 공개할 수는
 *   없다'): 필수 항목 누락 (`requiredItems`, the open-items check but its two relation items, with
 *   `seedDraftExempt` as it holds them — M15-D40), 시각 순서 (`timeOrder`) and 선행 마감
 *   (`leadClose`) 위반, 판정 출처 URL 누락 (`sourceUrl`) and 날짜로 확인되는 결과 선공개
 *   (`knownResultByDate`: the 사건 기한 or the 발표 예정 시각 passed by the check or by the scheduled
 *   open, `knownResultDates`).
 * - A warning (M15-D9 '경고(사유를 남기면 진행)') passes with the approving admin's reason: the
 *   title's comparison word against the YES condition's (`titleComparison`, N07 §4.1 '‘넘을까?’와
 *   ‘이상일까?’는 구분한다'), the 예외 칸 missing any of 취소·연기·자료 미발표 (`exceptionCases`,
 *   M15-D13), the 작성 기준 of 배경, 2~4 sentences (`backgroundSentences`, N07 §4.1), a 1차 출처
 *   that is one of the 배경 근거 링크 (`sourceIsEvidence`), unreachable sources, missing publication
 *   times, similar markets and schedule conflicts (#437).
 *
 * The server supplies the findings that need other records or a URL check and runs validation
 * again on the version it approves. A stored run records that decision (ADR-0224).
 */

export const MARKET_VALIDATION_ERROR_CHECKS = [
  'requiredItems',
  'timeOrder',
  'leadClose',
  'sourceUrl',
  'knownResultByDate',
] as const;
export const MARKET_VALIDATION_WARNING_CHECKS = [
  'titleComparison',
  'exceptionCases',
  'backgroundSentences',
  'sourceIsEvidence',
  'sourceUnreachable',
  'evidenceTimeMissing',
  'similarMarkets',
  'scheduleConflict',
  ...SEMANTIC_WARNINGS,
] as const;
/** Server findings for this run. The server supplies detail identifiers, never a severity. */
export type MarketValidationExtras = Partial<
  Record<
    'sourceUnreachable' | 'evidenceTimeMissing' | 'similarMarkets' | SemanticWarning,
    readonly string[]
  >
>;
/** Every check, in the order a run lists them: the errors, then the warnings. */
export const MARKET_VALIDATION_CHECKS = [
  ...MARKET_VALIDATION_ERROR_CHECKS,
  ...MARKET_VALIDATION_WARNING_CHECKS,
] as const;
export type MarketValidationCheckCode = (typeof MARKET_VALIDATION_CHECKS)[number];
export type MarketValidationWarningCheck = (typeof MARKET_VALIDATION_WARNING_CHECKS)[number];
export const marketValidationCheckCodeSchema = z
  .enum(MARKET_VALIDATION_CHECKS)
  .meta({ id: 'MarketValidationCheckCode' });

export const MARKET_VALIDATION_SEVERITIES = ['error', 'warning'] as const;
export type MarketValidationSeverity = (typeof MARKET_VALIDATION_SEVERITIES)[number];

/** A check's severity, fixed per check (M15-D9). */
export function validationSeverity(check: MarketValidationCheckCode): MarketValidationSeverity {
  return (MARKET_VALIDATION_ERROR_CHECKS as readonly string[]).includes(check)
    ? 'error'
    : 'warning';
}

/** A run's result: no check failed, only warnings did, or an error did. */
export const MARKET_VALIDATION_RESULTS = ['passed', 'warnings', 'errors'] as const;
export type MarketValidationResult = (typeof MARKET_VALIDATION_RESULTS)[number];

/**
 * When a run is stored (`market_validation_runs.occasion`, ADR-0224): at each draft write that
 * makes a new 내용 버전 (the creation's version 1, an edit of a content item, a liquidity version —
 * #402 '초안 버전마다 검증 실행을 기록'), at the review submission, of the version submitted, and at
 * the approval, of the version approved — the run the approval made, stored only when it went
 * through, with the 경고 무시 사유 of its warnings.
 */
export const MARKET_VALIDATION_OCCASIONS = ['draft', 'submission', 'approval'] as const;
export type MarketValidationOccasion = (typeof MARKET_VALIDATION_OCCASIONS)[number];

// ---- the warnings' readings ---------------------------------------------------------------

/**
 * The comparison a text states (N07 §4.1 '95점 이상이면 YES인 질문은 제목도 ‘95점 이상일까?’로'): over
 * (넘다·초과·웃돌다, strictly more), at least (이상), under (미만·밑돌다) and at most (이하).
 */
export const COMPARISON_KINDS = ['over', 'atLeast', 'under', 'atMost'] as const;
export type ComparisonKind = (typeof COMPARISON_KINDS)[number];
const COMPARISON_WORDS: Readonly<Record<ComparisonKind, readonly string[]>> = {
  over: ['넘', '초과', '웃돌'],
  atLeast: ['이상'],
  under: ['미만', '밑돌'],
  atMost: ['이하'],
};

/** The comparison kinds `text` holds a word of, in COMPARISON_KINDS order. */
export function comparisonsIn(text: string): ComparisonKind[] {
  return COMPARISON_KINDS.filter((kind) => COMPARISON_WORDS[kind].some((w) => text.includes(w)));
}

/**
 * The three cases the 예외 칸 must say what happens in (M15-D13 '취소·연기·자료 미발표 처리 … 검증이 세
 * 경우가 모두 적혔는지 확인'): the event cancelled, postponed, and its data never published.
 */
export const EXCEPTION_CASES = ['cancel', 'postpone', 'unpublished'] as const;
export type ExceptionCase = (typeof EXCEPTION_CASES)[number];
const EXCEPTION_CASE_WORDS: Readonly<Record<ExceptionCase, readonly string[]>> = {
  cancel: ['취소'],
  postpone: ['연기', '순연', '미뤄', '미루'],
  unpublished: [
    '미발표',
    '미공표',
    '발표되지 않',
    '발표하지 않',
    '발표가 없',
    '공표되지 않',
    '공표하지 않',
    '공표가 없',
    '공개되지 않',
    '게시되지 않',
    '자료가 없',
  ],
};

/** The cases `text` holds no word of, in EXCEPTION_CASES order. */
export function missingExceptionCases(text: string): ExceptionCase[] {
  return EXCEPTION_CASES.filter((c) => !EXCEPTION_CASE_WORDS[c].some((w) => text.includes(w)));
}

/** 배경's 작성 기준 (N07 §4.1 '확인된 사실 위주 2~4문장'). */
export const BACKGROUND_SENTENCES_MIN = 2;
export const BACKGROUND_SENTENCES_MAX = 4;

/**
 * How many sentences `text` holds: the runs ended by `.`, `?` or `!` (a full-width one too) before
 * a space or the end, and a last run without one — so '3.5%' and an address's dots end none.
 */
export function sentenceCount(text: string): number {
  return text.split(/[.!?。？！]+(?=\s|$)/u).filter((part) => part.trim() !== '').length;
}

// ---- the dates -----------------------------------------------------------------------------

/** The dates `knownResultByDate` reads (M15-D9 '사건 기한·발표 시각 경과'), its `details`. */
export const KNOWN_RESULT_DATES = ['eventDeadline', 'scheduledAnnouncementAt'] as const;
export type KnownResultDate = (typeof KNOWN_RESULT_DATES)[number];

/**
 * The dates that show the result known before trading would begin (M15-D9 '날짜로 확인되는 결과
 * 선공개(사건 기한·발표 시각 경과)'), in KNOWN_RESULT_DATES order: each that has passed by `nowMs` —
 * the instant itself counts — or falls at or before the scheduled open's minute (the unit every
 * order between market times compares, #172 item 12). A market is due to open at the later of the
 * two (the approval opens one past its open at once, #21), so neither a date already passed nor
 * one that passes before that open lets the approval send it to trading with its result known by
 * date, and the reschedule of its open refuses an open these dates come at or before (ADR-0224).
 * An open that has to wait past it (a ledger hold, the liquidity, the risk settings, the treasury,
 * the market maker's approval: `openScheduledMarket`'s skips; a worker running late) is checked
 * again at the open: `openScheduledMarket` calls this before it opens, and
 * `allocateMarketMakerInitial` again at the instant after its treasury lock, and a date passed by
 * then holds the market SCHEDULED as `known_result_by_date` (#406, N07 §4.4 '공개 직전에 … 결과
 * 선공개 여부를 다시 확인한다', ADR-0228 결정 1).
 */
export function knownResultDates(
  times: Pick<OpenItemsInput, KnownResultDate | 'scheduledOpenAt'>,
  nowMs: number,
): KnownResultDate[] {
  const open = times.scheduledOpenAt === null ? null : minuteOf(times.scheduledOpenAt);
  return KNOWN_RESULT_DATES.filter((field) => {
    const iso = times[field];
    if (iso === null) return false;
    return Date.parse(iso) <= nowMs || (open !== null && minuteOf(iso) <= open);
  });
}

/**
 * The refusal of a reschedule whose open the 사건 기한 or the 발표 예정 시각 comes at or before, or
 * that comes after either has passed (`knownResultDates`): VALIDATION_ERROR on `scheduledOpenAt`.
 */
export const OPEN_AFTER_KNOWN_RESULT = 'at or after a date that shows the result known';

/**
 * These schedules warrant review (#437). A statistic may be released after its observation
 * period, so the period ending before the close is allowed (ADR-0098 A1). With a release time,
 * `leadClose` already checks the gap before publication. As in `timeRuleViolations`, compare
 * whole minutes only when both dates are set.
 */
function scheduleConflicts(input: OpenItemsInput): string[] {
  const { closeAt, eventDeadline, scheduledAnnouncementAt, scheduledJudgementAt } = input;
  if (scheduledAnnouncementAt === null) {
    return eventDeadline !== null && minuteOf(closeAt) > minuteOf(eventDeadline)
      ? ['closeAfterDeadline']
      : [];
  }
  return scheduledJudgementAt !== null &&
    minuteOf(scheduledJudgementAt) < minuteOf(scheduledAnnouncementAt)
    ? ['judgementBeforeAnnouncement']
    : [];
}

// ---- a run ---------------------------------------------------------------------------------

/**
 * One check of a run: its severity, whether it passed and, when not, what it names (`details`):
 * - `requiredItems`: the missing OPEN_ITEMS, in their order;
 * - `timeOrder`: the broken order rules (`closeByJudgement`…); `leadClose`: 'leadClose', or 'gap
 *   undecided' while the release setting is undecided (`timeRelationMessage`);
 * - `sourceUrl`: `primarySource` (none, or no address) and `fallbackSources` (one without);
 * - `knownResultByDate`: `eventDeadline` and `scheduledAnnouncementAt`, whichever has passed by the
 *   check or by the scheduled open (`knownResultDates`);
 * - `titleComparison`: the title's comparison kinds as `title:<kind>`, then the YES condition's as
 *   `yesCondition:<kind>`;
 * - `exceptionCases`: the EXCEPTION_CASES the 예외 칸 names no word of;
 * - `backgroundSentences`: the sentence count;
 * - `sourceIsEvidence`: `primarySource`;
 * - `sourceUnreachable`: `primarySource` or a fallback path such as `fallbackSources.0`;
 * - `evidenceTimeMissing`: zero-based evidence indexes, as strings;
 * - `similarMarkets`: candidate market ids;
 * - `scheduleConflict`: `closeAfterDeadline` or `judgementBeforeAnnouncement`.
 */
export const marketValidationCheckSchema = z
  .object({
    check: marketValidationCheckCodeSchema,
    severity: z.enum(MARKET_VALIDATION_SEVERITIES),
    passed: z.boolean(),
    details: z.array(z.string()),
  })
  .meta({ id: 'MarketValidationCheck' });
export type MarketValidationCheck = z.infer<typeof marketValidationCheckSchema>;

/**
 * A validation run of a market's 내용 버전 (`version`) at `ranAt`: server checks and reported semantic findings of
 * MARKET_VALIDATION_CHECKS in order, and the result. `AdminMarket.review.validation` is the run of
 * the current version at the read; a draft write making a new version, the submission and the
 * approval store theirs (`market_validation_runs`, ADR-0224).
 */
export const marketValidationRunSchema = z
  .object({
    version: z.number().int().min(1).max(INT4_MAX),
    ranAt: z.iso.datetime(),
    result: z.enum(MARKET_VALIDATION_RESULTS),
    checks: z.array(marketValidationCheckSchema),
  })
  .meta({ id: 'MarketValidationRun' });
export type MarketValidationRun = z.infer<typeof marketValidationRunSchema>;

const blank = (text: string | null | undefined) => (text ?? '').trim() === '';

/** The sources without an address: the primary (none counts) and any fallback. */
function sourcesWithoutUrl(input: OpenItemsInput): string[] {
  const missing: string[] = [];
  if (input.primarySource === null || blank(input.primarySource.url)) missing.push('primarySource');
  if (input.fallbackSources.some((source) => blank(source.url))) missing.push('fallbackSources');
  return missing;
}

/** One page has one address here, whatever its host's case, trailing slash or fragment. */
function pageOf(address: string): string {
  if (!URL.canParse(address)) return address;
  const { origin, pathname, search } = new URL(address);
  return origin + pathname.replace(/\/+$/, '') + search;
}

/** Whether the result would be read from an article the question rests on, not from its source. */
function sourceIsEvidence({ primarySource, backgroundLinks }: OpenItemsInput): boolean {
  if (primarySource === null || blank(primarySource.url)) return false;
  const source = pageOf(primarySource.url);
  return (backgroundLinks ?? []).some((link) => pageOf(link) === source);
}

/** Each failing check's details, empty when it passes (see `marketValidationCheckSchema`). */
function findings(
  input: OpenItemsInput,
  nowMs: number,
  extra: MarketValidationExtras,
): Record<MarketValidationCheckCode, string[]> {
  const missing = missingOpenItems(input);
  const violations = timeRuleViolations(input, input.leadCloseGapMinutes);
  const relation = (item: TimeRelationItem) =>
    missing.includes(item) ? timeRelationMessage(item, violations).split(', ') : [];
  const titleKinds = comparisonsIn(input.title);
  const yesKinds = comparisonsIn(input.yesCondition);
  const mismatch =
    titleKinds.length > 0 &&
    yesKinds.length > 0 &&
    !titleKinds.some((kind) => yesKinds.includes(kind));
  const sentences = blank(input.description) ? null : sentenceCount(input.description ?? '');
  return {
    requiredItems: missing.filter(
      (item) => !(TIME_RELATION_ITEMS as readonly string[]).includes(item),
    ),
    timeOrder: relation('timeOrder'),
    leadClose: relation('leadClose'),
    sourceUrl: sourcesWithoutUrl(input),
    knownResultByDate: knownResultDates(input, nowMs),
    titleComparison: mismatch
      ? [...titleKinds.map((k) => `title:${k}`), ...yesKinds.map((k) => `yesCondition:${k}`)]
      : [],
    // A blank 예외 칸 or 배경 is a missing required item, named there once.
    exceptionCases: blank(input.delayHandling) ? [] : missingExceptionCases(input.delayHandling),
    backgroundSentences:
      sentences === null ||
      (sentences >= BACKGROUND_SENTENCES_MIN && sentences <= BACKGROUND_SENTENCES_MAX)
        ? []
        : [String(sentences)],
    sourceIsEvidence: sourceIsEvidence(input) ? ['primarySource'] : [],
    sourceUnreachable: [...(extra.sourceUnreachable ?? [])],
    evidenceTimeMissing: [...(extra.evidenceTimeMissing ?? [])],
    similarMarkets: [...(extra.similarMarkets ?? [])],
    scheduleConflict: scheduleConflicts(input),
    claudeTitleMismatch: [...(extra.claudeTitleMismatch ?? [])],
    claudeAllegationAsFact: [...(extra.claudeAllegationAsFact ?? [])],
    claudeResultKnown: [...(extra.claudeResultKnown ?? [])],
  };
}

/**
 * The checks of a market's content as `input` holds it (the open-items check's input, with the gap
 * and the 가격 보호 폭 it is held to) at `nowMs`. A missing model result is never a passing check.
 */
export function validateMarket(
  input: OpenItemsInput,
  nowMs: number,
  extra: MarketValidationExtras = {},
): MarketValidationCheck[] {
  const found = findings(input, nowMs, extra);
  return MARKET_VALIDATION_CHECKS.filter(
    (check) => !(SEMANTIC_WARNINGS as readonly string[]).includes(check) || found[check].length > 0,
  ).map((check) => ({
    check,
    severity: validationSeverity(check),
    passed: found[check].length === 0,
    details: found[check],
  }));
}

/** The checks of `severity` that failed, in order. */
export function failedChecks(
  checks: readonly MarketValidationCheck[],
  severity: MarketValidationSeverity,
): MarketValidationCheck[] {
  return checks.filter((check) => !check.passed && check.severity === severity);
}

/** A run's result from its checks: `errors` over `warnings` over `passed`. */
export function validationResult(checks: readonly MarketValidationCheck[]): MarketValidationResult {
  if (failedChecks(checks, 'error').length > 0) return 'errors';
  return failedChecks(checks, 'warning').length > 0 ? 'warnings' : 'passed';
}

/**
 * The refusal of an approval whose version has warnings and no 경고 무시 사유, on `warningReason`
 * (VALIDATION_ERROR): M15-D9 '경고(사유를 남기면 진행)'.
 */
export const WARNING_REASON_REQUIRED = 'required while the version has warnings';
