import {
  DISPUTE_WINDOW_SETTING,
  LEAD_CLOSE_GAP_SETTING,
  MARKET_MAKER_MAX_ALLOCATED_COIN_SETTING,
  MARKET_MAKER_MAX_FUNDED_MARKETS_SETTING,
  MARKET_MAKER_STAGE_SETTINGS,
  OPEN_ITEMS,
  ORDER_ACCEPTING_SETTING,
  PRICE_PROTECTION_TICKS_SETTING,
  SEED_OPENING_NOT_IN_BATCH,
  SEED_OPENING_OTHER_ADMIN_BATCH,
  SEED_OPENING_STATES,
  START_COIN_SETTING,
  type MarketLiquiditySettings,
  type OpenItem,
  type SeedOpeningSkipReason,
  type SeedOpeningState,
  parseCoinAmount,
} from '@buddha/shared';
import { copy } from '@/copy';
import {
  type AdminSeedOpeningBatch,
  type AdminTreasury,
  ApiError,
  type ReleaseSetting,
  type SeedOpeningApproveResult,
  type SeedOpeningError,
  type SeedOpeningPrepareResult,
  isApiError,
  validationField,
} from './api';
import { isoToKstLocal, kstLocalToIso } from './datetime';
import { OPEN_ITEM_LABEL } from './market-admin';
import {
  LIQUIDITY_FIELDS,
  type LiquidityField,
  type LiquidityText,
  liquidityDraft,
  liquidityInitialForm,
  liquidityTexts,
} from './market-liquidity';
import { marketMakerReason } from './market-maker';
import { reviewFailure, reviewReasonDraft } from './market-review';

/**
 * 시드 시장 일괄 개장 (ADR-0213; the owner's request and answers of 2026-12-08, "Bulk admin tool";
 * the seed's drafts and one admin since ADR-0227): what the screen at `/admin/markets/seed-opening`
 * decides without drawing — the category it is narrowed to, the prepare form's draft, the chunked
 * run both steps share (a 429 waits and goes on, any other refusal of a whole request ends the
 * run), the tallies of what came back, and the words for each state, skip, refusal and wait. The
 * server decides every market (SeedOpeningService): nothing here judges one.
 */

/** `?categoryId=`: a positive whole number, or no narrowing. */
export function seedOpeningCategoryOf(value: string | string[] | undefined): number | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  if (raw === undefined || !/^\d{1,9}$/.test(raw)) return undefined;
  const id = Number(raw);
  return id > 0 ? id : undefined;
}

/** `{name}` placeholders of a copy template, numbers in Korean grouping. */
export function fillText(template: string, values: Record<string, string | number>): string {
  return Object.entries(values).reduce(
    (text, [name, value]) =>
      text.replaceAll(
        `{${name}}`,
        typeof value === 'number' ? value.toLocaleString('ko-KR') : value,
      ),
    template,
  );
}

/** `items` in runs of `size`, in order (the last one shorter). */
export function chunk<T>(items: readonly T[], size: number): T[][] {
  const runs: T[][] = [];
  for (let at = 0; at < items.length; at += Math.max(1, size)) {
    runs.push(items.slice(at, at + Math.max(1, size)));
  }
  return runs;
}

// ---- readiness ------------------------------------------------------------------------------

/**
 * The release settings the open and the trading after it read, in the order the screen lists them
 * (the runbook of ADR-0213): order intake, the 가격 보호 폭 the submission copies, the lead-close
 * gap (a market with an announcement needs it), the three risk stages the bot's allocation needs,
 * the start Coin new members trade with, and the dispute window the judgement needs.
 */
export const SEED_OPENING_READINESS_KEYS: readonly string[] = [
  ORDER_ACCEPTING_SETTING.key,
  PRICE_PROTECTION_TICKS_SETTING.key,
  LEAD_CLOSE_GAP_SETTING.key,
  // The three of ADR-0124 결정 4 from their one list (#410, ADR-0232 결정 6): no M15 key.
  ...MARKET_MAKER_STAGE_SETTINGS.map((definition) => definition.key),
  START_COIN_SETTING.key,
  DISPUTE_WINDOW_SETTING.key,
];

/** ADR-0263. The pre-reset demo uses unmarked versions with both global
 * limits off. The launch checklist requires both limits after reset, even
 * on unmarked markets. Don't understate the target if the read failed. */
export function seedOpeningReserve(
  m15Rules: boolean,
  settings: readonly Pick<ReleaseSetting, 'key' | 'status'>[] | undefined,
): bigint {
  const global = settings?.some(
    ({ key, status }) =>
      (key === MARKET_MAKER_MAX_ALLOCATED_COIN_SETTING.key ||
        key === MARKET_MAKER_MAX_FUNDED_MARKETS_SETTING.key) &&
      status !== 'undecided',
  );
  return m15Rules || global !== false ? 10_000n : 4_000n;
}

/**
 * The treasury the approval of `markets` markets at `budgetCoin` each needs: their budgets and the
 * 예비분 after them, or nothing for none.
 */
export function requiredTreasury(markets: number, budgetCoin: bigint, reserve: bigint): bigint {
  if (markets <= 0) return 0n;
  return BigInt(markets) * budgetCoin + reserve;
}

/**
 * The treasury there is to allocate, as the screen weighs it against the need: before the first
 * issuance there is no treasury account (`uninitialized`, which the open's allocation reads as
 * `treasury_missing`), so nothing — 0, and the shortage shows where it matters most; an account
 * without its balance (`inconsistent`, no available Coin) or a treasury not read yet is no number
 * (null), and no shortage is claimed.
 */
export function seedOpeningTreasuryAvailable(treasury: AdminTreasury | undefined): bigint | null {
  if (treasury === undefined) return null;
  if (treasury.status === 'uninitialized') return 0n;
  return treasury.availableCoin === null ? null : parseCoinAmount(treasury.availableCoin);
}

// ---- the prepare form -----------------------------------------------------------------------

/** The phrase the prepare's confirmation asks for, typed as it is. */
export const SEED_OPENING_PREPARE_CONFIRMATION = '일괄 준비';

/** The open time the form starts on: now, floored to the minute, as a KST `datetime-local`. */
export function defaultOpenAtLocal(nowMs: number): string {
  return isoToKstLocal(new Date(Math.floor(nowMs / 60_000) * 60_000).toISOString());
}

/**
 * The prepare form as it would be sent: the scheduled open (a KST minute), the liquidity version 1
 * every market records (`liquidityDraft`, the single dialog's own rules) and the reason. Ready once
 * all three are whole; the server checks the open against each market's close.
 */
export function seedOpeningPrepareDraft(
  local: string,
  liquidity: LiquidityText,
  reasonText: string,
): {
  ready: boolean;
  scheduledOpenAt: string | null;
  openAtError: string | null;
  liquidity: ReturnType<typeof liquidityDraft>;
  reason: string;
  reasonError: string | null;
} {
  const scheduledOpenAt = kstLocalToIso(local);
  const openAtError = scheduledOpenAt === null ? copy.errMarketReviewRescheduleTime : null;
  const settings = liquidityDraft(liquidity, reasonText, null);
  const { reason, error } = reviewReasonDraft(reasonText);
  return {
    ready: scheduledOpenAt !== null && settings.settings !== null && error === null,
    scheduledOpenAt,
    openAtError,
    liquidity: settings,
    reason,
    reasonError: error,
  };
}

// ---- the chunked run --------------------------------------------------------------------------

/** The wait a 429 names none of: the address limit's window is a minute; a little of it. */
export const SEED_OPENING_RATE_LIMIT_DEFAULT_WAIT_MS = 5_000;

/**
 * How long a whole request refused with `error` waits before it is sent again, or undefined when it
 * is not sent again: only a 429 RATE_LIMITED — the address's 100 a minute, which the screen's own
 * reads share (`RATE_LIMIT_BUCKETS.default`) — at its `details.retryAfterSeconds`. Every other
 * refusal ends the run (`runChunks`).
 */
export function rateLimitWaitMs(error: unknown): number | undefined {
  if (!isApiError(error, 'RATE_LIMITED') || error.status !== 429) return undefined;
  const { details } = error;
  const seconds =
    typeof details === 'object' && details !== null && 'retryAfterSeconds' in details
      ? (details as { retryAfterSeconds?: unknown }).retryAfterSeconds
      : undefined;
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0
    ? Math.ceil(seconds * 1_000)
    : SEED_OPENING_RATE_LIMIT_DEFAULT_WAIT_MS;
}

/** How a run ended: every chunk sent, stopped before the next, or a whole request refused. */
export type ChunkRunEnd =
  | { kind: 'done'; next: number }
  | { kind: 'stopped'; next: number }
  | { kind: 'failed'; next: number; error: unknown };

/**
 * Sends `items` from `from` in chunks of `size`, one request after another (each chunk is one
 * request of the address's limit, and the server takes each market in its own transaction): the
 * answer of each goes to `onResults` with where the next chunk starts. A 429 waits the time it
 * names (`onWait` says how long, then null) and sends the same chunk again; any other failure of a
 * whole request ends the run there — the chunks before it are done, and `next` is where a later
 * run goes on. `stopped` is asked before every chunk and through every wait, so 멈추기 ends the run
 * after the chunk on its way.
 */
export async function runChunks<I, R>(input: {
  items: readonly I[];
  from?: number;
  size: number;
  send: (chunk: I[]) => Promise<R[]>;
  onResults: (results: R[], next: number) => void;
  onWait?: (ms: number | null) => void;
  stopped: () => boolean;
  sleep?: (ms: number, stopped: () => boolean) => Promise<void>;
}): Promise<ChunkRunEnd> {
  const { items, size, send, onResults, onWait, stopped, sleep = waitOrStop } = input;
  let at = input.from ?? 0;
  while (at < items.length) {
    if (stopped()) return { kind: 'stopped', next: at };
    const run = items.slice(at, at + Math.max(1, size));
    try {
      const results = await send(run);
      at += run.length;
      onResults(results, at);
    } catch (error) {
      const wait = rateLimitWaitMs(error);
      if (wait === undefined) return { kind: 'failed', next: at, error };
      onWait?.(wait);
      await sleep(wait, stopped);
      onWait?.(null);
    }
  }
  return { kind: 'done', next: at };
}

/**
 * `task` (a read the run makes before it sends — the eligible markets), sent again after a 429's
 * wait as a chunk is (`runChunks`); any other failure, or one once `stopped`, is thrown.
 */
export async function retryOnRateLimit<T>(
  task: () => Promise<T>,
  stopped: () => boolean,
  onWait?: (ms: number | null) => void,
  sleep: (ms: number, stopped: () => boolean) => Promise<void> = waitOrStop,
): Promise<T> {
  for (;;) {
    try {
      return await task();
    } catch (error) {
      const wait = rateLimitWaitMs(error);
      if (wait === undefined || stopped()) throw error;
      onWait?.(wait);
      await sleep(wait, stopped);
      onWait?.(null);
      if (stopped()) throw error;
    }
  }
}

/** Waits `ms`, or less once `stopped` turns true (asked every `tickMs`). */
export function waitOrStop(ms: number, stopped: () => boolean, tickMs = 250): Promise<void> {
  return new Promise((resolve) => {
    const end = Date.now() + ms;
    const tick = () => {
      if (stopped() || Date.now() >= end) {
        resolve();
        return;
      }
      setTimeout(tick, Math.min(tickMs, Math.max(0, end - Date.now())));
    };
    tick();
  });
}

/**
 * What a whole request's refusal says, under the run: the batch another admin's prepare used
 * (VALIDATION_ERROR on `batchId`), else what the single review's writes say of the same refusal
 * (`reviewFailure`: the other account's cookie, a session ended, a role revoked, the API not
 * reached, …).
 */
export function seedOpeningRunFailure(error: unknown): string {
  if (isApiError(error, 'VALIDATION_ERROR') && validationField(error) === 'batchId') {
    return copy.adminSeedOpeningOtherAdminBatch;
  }
  if (isApiError(error, 'VALIDATION_ERROR') && validationField(error) === 'preset')
    return copy.liquidityPresetStale;
  return reviewFailure(error).message;
}

// ---- what came back ---------------------------------------------------------------------------

/** The prepare's tally: submitted (now or by an earlier send of this batch), left, refused. */
export function summarizePrepare(results: readonly SeedOpeningPrepareResult[]): {
  prepared: number;
  alreadyPrepared: number;
  skipped: number;
  failed: number;
} {
  const tally = { prepared: 0, alreadyPrepared: 0, skipped: 0, failed: 0 };
  for (const { outcome } of results) {
    if (outcome === 'prepared') tally.prepared += 1;
    else if (outcome === 'already_prepared') tally.alreadyPrepared += 1;
    else if (outcome === 'skipped') tally.skipped += 1;
    else tally.failed += 1;
  }
  return tally;
}

/** The approval's tally: opened at once, approved and waiting by why, already approved, refused. */
export function summarizeApprove(results: readonly SeedOpeningApproveResult[]): {
  opened: number;
  scheduled: number;
  alreadyApproved: number;
  refused: number;
  waiting: { reason: string; count: number }[];
} {
  const tally = { opened: 0, scheduled: 0, alreadyApproved: 0, refused: 0 };
  const waiting = new Map<string, number>();
  for (const { outcome, waitReason } of results) {
    if (outcome === 'opened') tally.opened += 1;
    else if (outcome === 'already_approved') tally.alreadyApproved += 1;
    else if (outcome === 'refused') tally.refused += 1;
    else {
      tally.scheduled += 1;
      const reason = waitReason ?? SEED_OPENING_WAIT_PENDING;
      waiting.set(reason, (waiting.get(reason) ?? 0) + 1);
    }
  }
  return {
    ...tally,
    waiting: [...waiting.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([reason, count]) => ({ reason, count })),
  };
}

/**
 * The toast a prepare run that sent every chunk ends with: a success only when every market was
 * submitted (now or by an earlier send of the batch); with some left as they were or refused, how
 * many, pointing at the table that says why for each — and when none was submitted, a warning
 * that says so rather than '0개를 검수 제출했습니다'.
 */
export function prepareEndToast(results: readonly SeedOpeningPrepareResult[]): {
  type: 'success' | 'info' | 'warning';
  title: string;
  description?: string;
} {
  const tally = summarizePrepare(results);
  const submitted = tally.prepared + tally.alreadyPrepared;
  const left = tally.skipped + tally.failed;
  const title =
    submitted === 0
      ? copy.adminSeedOpeningPreparedNone
      : fillText(copy.adminSeedOpeningPrepared, { n: submitted });
  if (left === 0) return { type: submitted === 0 ? 'warning' : 'success', title };
  return {
    type: submitted === 0 ? 'warning' : 'info',
    title,
    description: fillText(copy.adminSeedOpeningPreparedLeft, { n: left }),
  };
}

/**
 * The toast an approve run that sent every chunk ends with, the counts as the card's tally gives
 * them: how many opened, then how many wait as 개장 예정, were approved before (an earlier send
 * whose answer was lost, another tab, another admin — so they are not called unopened) and were
 * refused. A success when the run approved something, none was refused and every one that waits
 * waits only for its scheduled open (`not_due` — an approval with a later open is a finished one);
 * one that waits for something else (the treasury, the risk stages, a job not run yet) or a refusal
 * makes it an info. Its title says how many opened, or, when none opened but some were approved to
 * open later, how many were approved — never a green '0개가 열렸습니다'.
 */
export function approveEndToast(results: readonly SeedOpeningApproveResult[]): {
  type: 'success' | 'info';
  title: string;
  description?: string;
} {
  const tally = summarizeApprove(results);
  const rest = [
    tally.scheduled > 0 ? fillText(copy.adminSeedOpeningWaiting, { n: tally.scheduled }) : null,
    tally.alreadyApproved > 0
      ? fillText(copy.adminSeedOpeningAlreadyApproved, { n: tally.alreadyApproved })
      : null,
    tally.refused > 0 ? fillText(copy.adminSeedOpeningRefused, { n: tally.refused }) : null,
  ].filter((line) => line !== null);
  const onlyNotDue = tally.waiting.every(({ reason }) => reason === SEED_OPENING_WAIT_NOT_DUE);
  const approved = tally.opened + tally.scheduled;
  return {
    type: approved > 0 && tally.refused === 0 && onlyNotDue ? 'success' : 'info',
    title:
      tally.opened === 0 && tally.scheduled > 0
        ? fillText(copy.adminSeedOpeningApprovedCount, { n: tally.scheduled })
        : fillText(copy.adminSeedOpeningOpened, { n: tally.opened }),
    ...(rest.length === 0 ? {} : { description: rest.join(' ') }),
  };
}

/**
 * The fields of a review's liquidity version that differ from the release settings' 표준값 as the
 * prepare form takes them (`liquidityInitialForm`: a value with a status other than 미정, valid for
 * its field), in LIQUIDITY_FIELDS order — what the approving admin weighs against C5 before the
 * checklist's '봇 예산·유동성 설정'. A field with no such 표준값 is not compared; nothing is while
 * the settings are not read.
 */
export function liquidityOffDefaults(
  liquidity: MarketLiquiditySettings,
  defaults: readonly ReleaseSetting[] | undefined,
): LiquidityField[] {
  if (defaults === undefined) return [];
  const standard = liquidityInitialForm(null, defaults).text;
  const held = liquidityTexts(liquidity);
  return LIQUIDITY_FIELDS.filter(
    (field) => standard[field] !== '' && standard[field] !== held[field],
  );
}

/**
 * The approval's results its '열리지 않은 시장' table lists, in the order sent: the scheduled ones
 * (why each waits) and the refused (why). Not `opened`, and not `already_approved` either — that
 * market's request was decided before (by an earlier run, another tab or another admin) and it may
 * well be open by now, so it is counted in the tally alone and never called unopened.
 */
export function approveResultsLeft(
  results: readonly SeedOpeningApproveResult[],
): SeedOpeningApproveResult[] {
  return results.filter(
    (result) => result.outcome !== 'opened' && result.outcome !== 'already_approved',
  );
}

/** The batch to show first: the latest with a review still waiting, else the latest. */
export function defaultBatchId(batches: readonly AdminSeedOpeningBatch[]): string | null {
  return (batches.find((batch) => batch.pending > 0) ?? batches[0])?.batchId ?? null;
}

// ---- words ------------------------------------------------------------------------------------

/**
 * The states the counts show, in SEED_OPENING_STATES order: every one but `no_approver`, which the
 * server never counts since ADR-0227 (the tool is one admin's) and keeps in the contract alone.
 */
export const SEED_OPENING_SHOWN_STATES: readonly SeedOpeningState[] = SEED_OPENING_STATES.filter(
  (state) => state !== 'no_approver',
);

/** Each state's line in the counts, as the prepare treats it (`no_approver`'s is never shown). */
export const SEED_OPENING_STATE_LABEL: Readonly<Record<SeedOpeningState, string>> = {
  eligible: copy.adminSeedOpeningCountEligible,
  touched: copy.adminSeedOpeningCountTouched,
  no_approver: copy.adminSeedOpeningCountNoApprover,
  close_soon: copy.adminSeedOpeningCountCloseSoon,
  open_items_missing: copy.adminSeedOpeningCountOpenItems,
  known_result: copy.adminSeedOpeningCountKnownResult,
  validation_warnings: copy.adminSeedOpeningCountValidationWarnings,
};

/** The open items as one line of labels, in OPEN_ITEMS order. */
export function openItemLine(items: readonly OpenItem[]): string {
  return OPEN_ITEMS.filter((item) => items.includes(item))
    .map((item) => OPEN_ITEM_LABEL[item])
    .join(' · ');
}

const SKIP_LABEL: Readonly<Record<SeedOpeningSkipReason, string>> = {
  not_found: copy.adminSeedOpeningSkipNotFound,
  not_seed_scheduled: copy.adminSeedOpeningSkipNotSeedScheduled,
  touched: copy.adminSeedOpeningSkipTouched,
  no_approver: copy.adminSeedOpeningSkipNoApprover,
  close_soon: copy.adminSeedOpeningSkipCloseSoon,
  open_items_missing: copy.adminSeedOpeningSkipOpenItems,
  known_result: copy.adminSeedOpeningSkipKnownResult,
  validation_warnings: copy.adminSeedOpeningSkipValidationWarnings,
};

/** Why the prepare left a market as it was; the missing items after their sentence. */
export function seedOpeningSkipText(
  reason: SeedOpeningSkipReason,
  missingItems: readonly OpenItem[] = [],
): string {
  const line = openItemLine(missingItems);
  return reason === 'open_items_missing' && line !== ''
    ? `${SKIP_LABEL[reason]}: ${line}`
    : `${SKIP_LABEL[reason]}.`;
}

/**
 * Why one market's write was refused, in the single review's words (`reviewFailure`): a request
 * decided or retracted since, the open items — every one the refusal names (`missingItems`), as
 * the single review lists them — the 자동 검증's error (#402: the first check it names), a close
 * passed, a status another admin moved. A 자동 검증 warning, which the bulk approval takes no
 * reason for, in its own words: approve that market on its own detail. The single review
 * is one admin's (ADR-0219), so it refuses no creator, editor or submitter; `creator`·`editor`·
 * `requester` keep their words for an API from before it. The one refusal of the bulk route's
 * own — a request this batch did not make (`not_in_batch`) — in its own words.
 */
export function seedOpeningRefusalText(error: SeedOpeningError): string {
  if (error.code === 'VALIDATION_ERROR' && error.field === 'preset')
    return copy.liquidityPresetStale;
  if (error.reason === SEED_OPENING_NOT_IN_BATCH) return copy.adminSeedOpeningNotInBatch;
  if (error.reason === SEED_OPENING_OTHER_ADMIN_BATCH) return copy.adminSeedOpeningOtherAdminBatch;
  // #402 (ADR-0224): the bulk approval sends no 경고 무시 사유, so a market the 자동 검증 warns on is
  // left in review for its own approval.
  if (error.code === 'VALIDATION_ERROR' && error.field === 'warningReason') {
    return copy.adminSeedOpeningValidationWarnings;
  }
  const details =
    error.code === 'OPEN_ITEMS_MISSING' && error.missingItems.length > 0
      ? error.missingItems.map((item) => ({ path: [item], message: '' }))
      : error.field === null && error.reason === null
        ? undefined
        : [{ path: error.field === null ? [] : [error.field], message: error.reason ?? '' }];
  return reviewFailure(new ApiError(400, { code: error.code, message: '', details })).message;
}

/** An approved market still SCHEDULED whose scheduled open is ahead (the server's word). */
export const SEED_OPENING_WAIT_NOT_DUE = 'not_due';
/** One whose open job has not run since the approval (the server's word). */
export const SEED_OPENING_WAIT_PENDING = 'pending';

/**
 * Why an approved market waits as 개장 예정: before its scheduled open, its open job not run yet, or
 * the last open attempt's reason in the bot panel's words (`marketMakerReason` — a historical
 * string, never a claim about now).
 */
export function seedOpeningWaitText(reason: string): string {
  if (reason === SEED_OPENING_WAIT_NOT_DUE) return copy.adminSeedOpeningWaitNotDue;
  if (reason === SEED_OPENING_WAIT_PENDING) return copy.adminSeedOpeningWaitPending;
  return marketMakerReason(reason);
}
