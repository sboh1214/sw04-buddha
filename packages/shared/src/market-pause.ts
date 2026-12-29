import * as z from 'zod';
import { adminAccountActorSchema } from './admin-accounts.js';
import { approvalReasonSchema } from './approvals.js';
import type { MarketStatus } from './enums.js';
import { expectedAccountIdSchema } from './expected-account.js';
import { hasVisibleText } from './market-news.js';
import { storableInstantSchema } from './market-rules.js';

/**
 * 거래 일시 중단·재개·조기 마감 (#114, ADR-0102; ADR-0093 decision 1 #173 items 1–4·13, decision 2
 * #172 item 14, decision 3 '#114 조기 결과의 공개 시각', and the owner's answers of 2026-11-02):
 *
 * - 일시 중단 (OPEN → PAUSED, `POST /admin/markets/:id/pause`): one admin, at once (#173 item 2),
 *   with one of MARKET_PAUSE_REASONS — these three only (#173 item 3) — and a note saying what
 *   happened; for `early_result` also the publication instant the operator confirmed, kept in UTC
 *   (decision 3). Refused once the close has come, by the clock too. One `market_pauses` row
 *   (@buddha/db) per pause; a market may pause again after a resume. The pending orders are
 *   cancelled at the pause (#173 item 3), in its transaction, as 취소 완료(일시 중단) (#178,
 *   ADR-0113) — for `ledger_failure` at its 재개 or 조기 마감 (its recovery); a `ledger_failure`
 *   market that closed meanwhile keeps them locked until #93's recovery ends them as 만료
 *   (ADR-0107 decision 4). The intake (#119) refuses new orders 일시 중단 (ADR-0112 10-13).
 * - 재개 (PAUSED → OPEN) or 조기 마감 (PAUSED → CLOSED, or CANCELLED with no fill a person's
 *   account is on — #20, market-cancel.ts): one admin decides the next path in one step
 *   (`POST /admin/markets/:id/pause-decisions`, MARKET_PAUSE_PATHS) — the admin who paused may —
 *   with a reason and, for a `basis_change` pause, its review result (MARKET_PAUSE_REVIEW_RESULTS).
 *   The record is a `market_pause_decision` approval request asked for and approved in the same
 *   transaction (approvals.ts). 판정 불가 leaves the early close alone: no reopening on rules that
 *   cannot judge the market, and VOID is the judgement's, after the close (#173 item 4, #152). An
 *   `early_result` pause leaves the early close alone too: every market's rules say 거래 중단 →
 *   조기 마감 → 규칙대로 판정 (M15-D13, ADR-0223). 판정 가능, and a `ledger_failure` pause, leave the
 *   operator the choice (Q1); a schedule moved earlier, the result still unknown, is a
 *   `basis_change` pause reviewed 판정 가능 and closed early (Q2).
 * - The close at `close_at` still comes while PAUSED, on schedule and never later (#173 items 1·3):
 *   the worker closes (or, with no fill a person's account is on, cancels — #20) the market and
 *   ends its pause (`closed_at_close`). An early close keeps `close_at`, the scheduled close (a
 *   rule-version item, #80); the `closed` event's `closedAt` is the actual close.
 *
 * The pause and the decision each write a market event (`paused`; `resumed`, `closed` or
 * `cancelled`, enums.ts) and an `admin_actions` row (`market_pause`, `market_pause_decision`). The
 * public judging record (#24, ADR-0107) reads the pause reason, note, publication instant,
 * pause/end times and completed review from `market_pauses`, without operator identities or the
 * decision's reason.
 */

/** `approval_requests.kind` of a paused market's next path (#171: lower-case words, `_`). */
export const MARKET_PAUSE_DECISION_APPROVAL_KIND = 'market_pause_decision';

// ---- reasons, review results, paths, ends ---------------------------------------------
/**
 * 일시 중단 사유 (ADR-0093 decision 1 #173 item 3: these three only), `market_pauses.reason`:
 * - `early_result`: 사건 선공개 — the result became known before the close (N03 §3, 조기 결과).
 *   The pause records when it was published (`resultPublishedAt`, decision 3), and its next path
 *   is the early close alone (`pauseReasonClosesEarlyOnly`, ADR-0223);
 * - `ledger_failure`: 담보·원장 장애 (N03 §3); its orders keep their locks and are cancelled at
 *   its recovery, the decision of its next path (#178);
 * - `basis_change`: 실질 기준 변경 (N03 §4) — what the market asks changed in substance, or the
 *   event's schedule moved earlier with the result still unknown (Q2). Its next path carries a
 *   review result (`pauseReasonNeedsReview`).
 */
export const MARKET_PAUSE_REASONS = ['early_result', 'ledger_failure', 'basis_change'] as const;
export type MarketPauseReason = (typeof MARKET_PAUSE_REASONS)[number];
export const marketPauseReasonSchema = z
  .enum(MARKET_PAUSE_REASONS)
  .meta({ id: 'MarketPauseReason' });

/** Whether a pause for `reason` records the result's publication instant: `early_result` alone. */
export function pauseReasonNeedsPublishedAt(reason: MarketPauseReason): boolean {
  return reason === 'early_result';
}

/** Whether the next path of a pause for `reason` carries a review result: `basis_change` alone. */
export function pauseReasonNeedsReview(reason: MarketPauseReason): boolean {
  return reason === 'basis_change';
}

/**
 * Whether a pause for `reason` ends by an early close alone, whatever its review: `early_result`
 * alone. Every market's rules show the same 조기 결과 공개 sentence — 거래 중단 → 조기 마감 → 규칙대로
 * 판정 (M15-D13, ADR-0221 결정 7) — so its 재개 is refused in code (ADR-0223).
 */
export function pauseReasonClosesEarlyOnly(reason: MarketPauseReason): boolean {
  return reason === 'early_result';
}

/**
 * 검토 결과 of a `basis_change` pause (owner answer Q1, 2026-11-02), given with the next path and
 * kept on the pause it ends (`market_pauses.review_result`):
 * - `judgeable`: 기존 규칙으로 판정 가능 — the operator picks 재개 or 조기 마감;
 * - `not_judgeable`: 판정 불가 — 조기 마감 only, and the judgement then applies the VOID rule: its
 *   registration takes VOID alone (#152, `judgementVoidOnly`; #173 item 4: no VOID before the
 *   close).
 */
export const MARKET_PAUSE_REVIEW_RESULTS = ['judgeable', 'not_judgeable'] as const;
export type MarketPauseReviewResult = (typeof MARKET_PAUSE_REVIEW_RESULTS)[number];
export const marketPauseReviewResultSchema = z
  .enum(MARKET_PAUSE_REVIEW_RESULTS)
  .meta({ id: 'MarketPauseReviewResult' });

/** 다음 경로 of a paused market (#173 items 2·4): 재개 or 조기 마감. */
export const MARKET_PAUSE_PATHS = ['resume', 'early_close'] as const;
export type MarketPausePath = (typeof MARKET_PAUSE_PATHS)[number];
export const marketPausePathSchema = z.enum(MARKET_PAUSE_PATHS).meta({ id: 'MarketPausePath' });

/**
 * The status each path takes a PAUSED market to (MARKET_LIFECYCLE_TRANSITIONS' paused edges) — for
 * 조기 마감, of a market with a fill a person's account is on: with none, `endMarketPause`
 * (@buddha/db) takes it to `cancelled` instead (#20, ADR-0107 결정 4 '#120·#20').
 */
export const MARKET_PAUSE_PATH_STATUSES = {
  resume: 'open',
  early_close: 'closed',
} as const satisfies Record<MarketPausePath, MarketStatus>;

/**
 * How a pause ended (`market_pauses.end_kind`, null while it lasts): `resumed` and `early_closed`
 * by an admin's next path (MARKET_PAUSE_PATH_END_KINDS), `closed_at_close` by the worker's close
 * at `close_at` — no review and no decision (#173 items 1·3). It says how the pause ended, not
 * where the market went: an early close or a close at `close_at` that cancels a market with no
 * fill a person's account is on (#20) ends its pause the same way, and the market event says
 * `cancelled`.
 */
export const MARKET_PAUSE_END_KINDS = ['resumed', 'early_closed', 'closed_at_close'] as const;
export type MarketPauseEndKind = (typeof MARKET_PAUSE_END_KINDS)[number];
export const marketPauseEndKindSchema = z
  .enum(MARKET_PAUSE_END_KINDS)
  .meta({ id: 'MarketPauseEndKind' });

/** The end each path gives the pause. */
export const MARKET_PAUSE_PATH_END_KINDS = {
  resume: 'resumed',
  early_close: 'early_closed',
} as const satisfies Record<MarketPausePath, MarketPauseEndKind>;

// ---- refusals -------------------------------------------------------------------------
/**
 * The refusal details of a pause and of a next path (VALIDATION_ERROR, the API's), each message
 * under the path it names:
 * - `status`: a pause of a market that is not OPEN (`notOpen` — a PAUSED one included); a next
 *   path of one that is not PAUSED (`notPaused` — closed at its close, or decided already);
 * - `closeAt`: its close has come — by the clock too, since a market stays OPEN or PAUSED past its
 *   close until the worker closes it (ADR-0101's `closed`);
 * - `pause`: the pause the body names is not the market's current one (`stale`);
 * - `reviewResult`: a `basis_change` pause's next path without one (`required`), another reason's
 *   with one (`basisChangeOnly`);
 * - `path`: 재개 with `not_judgeable`, or of an `early_result` pause (`earlyCloseOnly`);
 * - `resultPublishedAt`: an `early_result` pause without it (`required`), another reason's with
 *   one (`earlyResultOnly`) — both the body's own (`pauseMarketBodySchema`) — or an instant after
 *   the pause's (`afterPause`, the database clock's).
 */
export const MARKET_PAUSE_REFUSALS = {
  nextNoticeAt: { notAfterNow: 'not after now' },
  expectedRevision: { stale: 'stale' },
  status: { notOpen: 'not open', notPaused: 'not paused' },
  closeAt: { closed: 'closed' },
  pause: { stale: 'stale' },
  reviewResult: { required: 'required', basisChangeOnly: 'only for basis_change' },
  path: { earlyCloseOnly: 'early close only' },
  resultPublishedAt: {
    required: 'required',
    earlyResultOnly: 'only for early_result',
    afterPause: 'after the pause',
  },
} as const;

type ReviewResultRefusals = (typeof MARKET_PAUSE_REFUSALS)['reviewResult'];

/** A next path refused for the pause's reason: the path the detail names and its message. */
export type MarketPauseDecisionRefusal =
  | { path: 'reviewResult'; message: ReviewResultRefusals[keyof ReviewResultRefusals] }
  | { path: 'path'; message: typeof MARKET_PAUSE_REFUSALS.path.earlyCloseOnly };

/**
 * Why a next path is refused for a pause of `reason` — the review result first, then the path —
 * or null when it may be taken (Q1, #173 item 4). 재개 is refused, `path` 'early close only',
 * after a review of 판정 불가 and for an `early_result` pause whatever it carries
 * (`pauseReasonClosesEarlyOnly`, ADR-0223). The API refuses with it once the market passed the
 * status, close and stale checks; the screen disables 재개 by it.
 */
export function pauseDecisionRefusal(
  reason: MarketPauseReason,
  decision: { path: MarketPausePath; reviewResult?: MarketPauseReviewResult | null },
): MarketPauseDecisionRefusal | null {
  const reviewResult = decision.reviewResult ?? null;
  if (pauseReasonNeedsReview(reason) && reviewResult === null) {
    return { path: 'reviewResult', message: MARKET_PAUSE_REFUSALS.reviewResult.required };
  }
  if (!pauseReasonNeedsReview(reason) && reviewResult !== null) {
    return { path: 'reviewResult', message: MARKET_PAUSE_REFUSALS.reviewResult.basisChangeOnly };
  }
  if (
    decision.path === 'resume' &&
    (reviewResult === 'not_judgeable' || pauseReasonClosesEarlyOnly(reason))
  ) {
    return { path: 'path', message: MARKET_PAUSE_REFUSALS.path.earlyCloseOnly };
  }
  return null;
}

// ---- bodies ---------------------------------------------------------------------------
const publicPauseNoteSchema = approvalReasonSchema.refine(
  (note) => note === '' || hasVisibleText(note),
  { error: 'required' },
);

/**
 * `POST /admin/markets/:id/pause` (one admin, OPEN → PAUSED): the reason, the note saying what
 * happened (required and trimmed, approvals.ts; public in #24), the result's publication instant —
 * required for `early_result` and refused for any other reason (null or left out), from
 * STORABLE_INSTANT_MIN on, not after the pause (the service's) — and the admin on screen
 * (ADR-0092).
 */
export const pauseMarketBodySchema = z
  .object({
    reason: marketPauseReasonSchema,
    note: publicPauseNoteSchema,
    /** The note is public, so it needs an explicit acknowledgement. */
    publicNoticeConfirmed: z.literal(true),
    nextNoticeAt: storableInstantSchema,
    resultPublishedAt: storableInstantSchema.nullish(),
    expectedAccountId: expectedAccountIdSchema,
  })
  .superRefine((body, ctx) => {
    const given = body.resultPublishedAt != null;
    if (pauseReasonNeedsPublishedAt(body.reason) && !given) {
      ctx.addIssue({
        code: 'custom',
        path: ['resultPublishedAt'],
        message: MARKET_PAUSE_REFUSALS.resultPublishedAt.required,
      });
    } else if (!pauseReasonNeedsPublishedAt(body.reason) && given) {
      ctx.addIssue({
        code: 'custom',
        path: ['resultPublishedAt'],
        message: MARKET_PAUSE_REFUSALS.resultPublishedAt.earlyResultOnly,
      });
    }
  })
  .meta({ id: 'PauseMarketBody' });
export type PauseMarketBody = z.infer<typeof pauseMarketBodySchema>;

export const appendPauseNoticeBodySchema = z
  .object({
    pauseId: z.uuid(),
    expectedRevision: z.int32().nonnegative(),
    note: publicPauseNoteSchema,
    publicNoticeConfirmed: z.literal(true),
    nextNoticeAt: storableInstantSchema,
    expectedAccountId: expectedAccountIdSchema,
  })
  .meta({ id: 'AppendPauseNoticeBody' });
export type AppendPauseNoticeBody = z.infer<typeof appendPauseNoticeBodySchema>;

/** One public notice of a pause. Public fields only. */
export const marketPauseNoticeSchema = z
  .object({
    revision: z.int32().positive(),
    note: z.string(),
    confirmedAt: z.iso.datetime(),
    nextNoticeAt: z.iso.datetime(),
  })
  .meta({ id: 'MarketPauseNotice' });
export type MarketPauseNotice = z.infer<typeof marketPauseNoticeSchema>;

/**
 * `POST /admin/markets/:id/pause-decisions` (PAUSED → OPEN, CLOSED or CANCELLED, one admin): the
 * pause it decides — the one the screen showed (`AdminMarket.pause.history[0]`), as #80's
 * supplements name their base version — the next path, the review result (null or left out but for
 * a `basis_change` pause), why (`reason`, required and trimmed) and the admin on screen. A pause
 * that is not the market's lasting one is refused (`pause` 'stale'): a screen opened on a pause
 * since resumed, the market paused again, decides nothing of the new pause, whose reason may allow
 * other paths. The body checks shapes alone: whether its pause is the lasting one and what that
 * pause's reason allows (`pauseDecisionRefusal`) are the service's, which reads the pause.
 */
export const pauseDecisionBodySchema = z
  .object({
    pauseId: z.uuid(),
    path: marketPausePathSchema,
    reviewResult: marketPauseReviewResultSchema.nullish(),
    reason: approvalReasonSchema,
    expectedAccountId: expectedAccountIdSchema,
  })
  .meta({ id: 'PauseDecisionBody' });
export type PauseDecisionBody = z.infer<typeof pauseDecisionBodySchema>;

// ---- records --------------------------------------------------------------------------
/**
 * `approval_requests.payload` of a next path (frozen at the insert by
 * `approval_requests_keep_record`): the pause it decides, the path, the review result (null but
 * for `basis_change`) and, on a market held for its ledger, the hold and the failure the recovery
 * answers (`recovery`, null with no hold; the server's, never a client's). The reason is the
 * request's `reason`.
 */
export interface MarketPauseDecisionRequestPayload {
  pauseId: string;
  path: MarketPausePath;
  reviewResult: MarketPauseReviewResult | null;
  recovery: { holdId: string; failureResultId: string | null } | null;
}

/**
 * `paused`'s payload (enums.ts): the pause row, its reason and the publication instant (ISO; null
 * but for `early_result`). The event's actor is the admin who paused; the note is the pause row's
 * and `market_pause`'s alone.
 */
export interface MarketPausedPayload {
  pauseId: string;
  reason: MarketPauseReason;
  resultPublishedAt: string | null;
}

/**
 * `resumed`'s payload: the pause it ended, its approval request and the review result (null but
 * for `basis_change`). The event's actor is the admin who resumed it.
 */
export interface MarketResumedPayload {
  pauseId: string;
  approvalId: string;
  reviewResult: MarketPauseReviewResult | null;
}

/**
 * `closed`'s payload for an early close (`source: 'early_close'`): the actual close instant (ISO;
 * `close_at` keeps the scheduled one) and `resumed`'s fields. The event's actor is the admin who
 * closed it. The worker's close at `close_at` writes `{closedAt, source: 'job'}`, a PAUSED
 * market's too. An early close of a market with no fill a person's account is on writes
 * `cancelled` with the same fields instead (`MarketCancelledPayload`, market-cancel.ts; #20).
 */
export interface MarketEarlyClosedPayload {
  closedAt: string;
  source: 'early_close';
  pauseId: string;
  approvalId: string;
  reviewResult: MarketPauseReviewResult | null;
}

/**
 * `market_pause`'s payload (admin_actions, target `market`): the pause row and what the body gave,
 * with `market_update`'s snapshot of the market before and after.
 */
export interface MarketPauseActionPayload {
  pauseId: string;
  reason: MarketPauseReason;
  note: string;
  nextNoticeAt: string;
  resultPublishedAt: string | null;
  before: unknown;
  after: unknown;
}

export interface MarketPauseNoticeActionPayload {
  pauseId: string;
  revision: number;
  note: string;
  nextNoticeAt: string;
}

/**
 * `market_pause_decision`'s payload: the approval request, the pause it ended, the path, the
 * review result, the reason and `market_update`'s snapshot before and after.
 */
export interface MarketPauseDecisionActionPayload {
  approvalId: string;
  pauseId: string;
  path: MarketPausePath;
  reviewResult: MarketPauseReviewResult | null;
  reason: string;
  before: unknown;
  after: unknown;
}

// ---- read models ----------------------------------------------------------------------
/**
 * One pause as the admin detail shows it (`AdminMarket.pause.history`): the reason, the note, the
 * publication instant (null but for `early_result`), who paused and when, its notices (none for a
 * ledger stop no admin has written one for), the review result (null but for a `basis_change`
 * pause an admin ended), and how, when, by whom and why it ended (all null while it lasts;
 * `endedBy` and `endReason` null for `closed_at_close`, the worker's). An account closed since
 * keeps its id with a null nickname.
 */
export const adminMarketPauseSchema = z
  .object({
    id: z.uuid(),
    reason: marketPauseReasonSchema,
    note: z.string(),
    resultPublishedAt: z.iso.datetime().nullable(),
    pausedAt: z.iso.datetime(),
    pausedBy: adminAccountActorSchema.nullable(),
    notices: z.array(marketPauseNoticeSchema),
    reviewResult: marketPauseReviewResultSchema.nullable(),
    endKind: marketPauseEndKindSchema.nullable(),
    endedAt: z.iso.datetime().nullable(),
    endedBy: adminAccountActorSchema.nullable(),
    endReason: z.string().nullable(),
  })
  .meta({ id: 'AdminMarketPause' });
export type AdminMarketPause = z.infer<typeof adminMarketPauseSchema>;

/** `AdminMarket.pause`, in every status (#114): the pauses. */
export const adminMarketPauseStateSchema = z
  .object({
    /**
     * Every pause of the market, the newest first: the first is the current one while it has no
     * end (`endedAt` null) — at most one has none.
     */
    history: z.array(adminMarketPauseSchema),
  })
  .meta({ id: 'AdminMarketPauseState' });
export type AdminMarketPauseState = z.infer<typeof adminMarketPauseStateSchema>;
