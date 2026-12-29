import * as z from 'zod';
import { approvalReasonSchema } from './approvals.js';
import { expectedAccountIdSchema } from './expected-account.js';
import { marketPauseReviewResultSchema } from './market-pause.js';

/**
 * 거래 없는 시장의 취소 (#20, ADR-0117; ADR-0107 결정 5 '#20·#120 거래가 전혀 없던과 자동
 * CANCELLED', '#20 운영자의 취소 경로', '#20 CANCELLED 시장의 결과 유형', '#20 CANCELLED의
 * 라벨·공개·필터', 결정 4 '#120·#20'; ADR-0093 decision 1 #173 items 1·2·10·13). A market ends
 * CANCELLED by three paths, each the `cancelled` market event (enums.ts) with a `source`:
 *
 * - `job`: the worker's close at `close_at` (`closeMarketAtClose`, @buddha/db) finds no fill with a
 *   person's account on either side — OPEN or PAUSED → CANCELLED instead of CLOSED, actor NULL;
 * - `early_close`: the 조기 마감 of a PAUSED market (`endMarketPause`, #114) finds the same —
 *   PAUSED → CANCELLED instead of CLOSED, its admin the actor;
 * - `operator`: one admin cancels a SCHEDULED market with a reason, in one step — SCHEDULED →
 *   CANCELLED, that admin the actor, the record a `market_cancel` approval request asked for and
 *   approved in the same transaction (approvals.ts). No operator path leaves OPEN, PAUSED or
 *   CLOSED for CANCELLED: an OPEN market ends by its close or by a pause and its early close.
 *
 * The judgement is the fills' (`marketHasHumanFill`, @buddha/db: every fill with a person's
 * account on either side, abnormal or not — #177 13·14항), read in the close's transaction under
 * the market lock — never `trader_count`. A pair mint is one fill; bot preparation and orders that
 * never filled are not trading. CANCELLED is terminal: its result type stays empty (never VOID),
 * and no judgement, 판정 이의 or payout follows. Every remaining order ends 만료 in the same
 * transaction, the 운영 마켓메이커's too, but a market held for a ledger failure keeps its orders
 * locked until #93's recovery (결정 4 #178). Its reason — the system sentence for the automatic two,
 * the admin's for the operator's — is stored in the event's payload, which the public judging
 * record shows (#24).
 */

/** `approval_requests.kind` of a SCHEDULED market's cancel (#171: lower-case words, `_`). */
export const MARKET_CANCEL_APPROVAL_KIND = 'market_cancel';

/**
 * The reason every automatic CANCELLED stores (`job` and `early_close` alike), as text, so a later
 * copy change never rewrites a record: the public judging record shows it (#24, ADR-0107 결정 5
 * '#20 CANCELLED의 라벨·공개·필터' — a system sentence). It says no '사용자': a public sentence must
 * not hint that accounts other than people's trade.
 */
export const MARKET_NO_FILL_CANCEL_REASON =
  '거래가 끝날 때까지 체결이 한 건도 없어 결과를 정하지 않고 시장을 취소했습니다.';

/** Which path cancelled the market: the `cancelled` event's payload `source`. */
export const MARKET_CANCEL_SOURCES = ['job', 'early_close', 'operator'] as const;
export type MarketCancelSource = (typeof MARKET_CANCEL_SOURCES)[number];

// ---- the event ------------------------------------------------------------------------
const cancelledBase = { cancelledAt: z.iso.datetime(), reason: z.string() };

/**
 * `cancelled`'s payload (enums.ts), by its source. Each carries the cancel's instant (ISO) and its
 * reason:
 * - `job`: the system sentence; the actor is NULL (the worker);
 * - `early_close`: the system sentence and `MarketEarlyClosedPayload`'s fields — the pause it
 *   ended, its `market_pause_decision` request and the review result; the actor is the admin who
 *   closed it early;
 * - `operator`: the admin's reason and the `market_cancel` request; the actor is that admin.
 */
export const marketCancelledPayloadSchema = z.discriminatedUnion('source', [
  z.object({ ...cancelledBase, source: z.literal('job') }),
  z.object({
    ...cancelledBase,
    source: z.literal('early_close'),
    pauseId: z.uuid(),
    approvalId: z.uuid(),
    reviewResult: marketPauseReviewResultSchema.nullable(),
  }),
  z.object({
    ...cancelledBase,
    source: z.literal('operator'),
    approvalId: z.uuid(),
  }),
]);
export type MarketCancelledPayload = z.infer<typeof marketCancelledPayloadSchema>;

/** `cancelled`'s payload by the worker's close at `close_at`. */
export type MarketCancelledByJobPayload = Extract<MarketCancelledPayload, { source: 'job' }>;

/** `cancelled`'s payload by an early close (`MarketEarlyClosedPayload`'s fields). */
export type MarketCancelledEarlyPayload = Extract<
  MarketCancelledPayload,
  { source: 'early_close' }
>;

/** `cancelled`'s payload by an admin's cancel of a SCHEDULED market. */
export type MarketCancelledByOperatorPayload = Extract<
  MarketCancelledPayload,
  { source: 'operator' }
>;

// ---- refusals -------------------------------------------------------------------------
/**
 * The refusal details of a cancel (VALIDATION_ERROR, the API's), each message under the path it
 * names:
 * - `status`: the market is not SCHEDULED (`notScheduled` — opened, sent back to a draft or
 *   cancelled since the screen read it);
 * - `cancel`: the market left the SCHEDULED state the screen showed and is SCHEDULED again
 *   (`stale` — sent back to a draft and approved again: `statusEventId` moved). A reschedule is no
 *   transition and keeps it.
 */
export const MARKET_CANCEL_REFUSALS = {
  status: { notScheduled: 'not scheduled' },
  cancel: { stale: 'stale' },
} as const;

// ---- body -----------------------------------------------------------------------------
/**
 * `POST /admin/markets/:id/cancel` (SCHEDULED → CANCELLED, one admin): the SCHEDULED state the
 * screen showed (`statusEventId`, the market's own — null as the market says it), why (`reason`,
 * required and trimmed — the public judging record shows it) and the admin on screen (ADR-0092).
 */
export const cancelMarketBodySchema = z
  .object({
    statusEventId: z.string().nullable(),
    reason: approvalReasonSchema,
    expectedAccountId: expectedAccountIdSchema,
  })
  .meta({ id: 'CancelMarketBody' });
export type CancelMarketBody = z.infer<typeof cancelMarketBodySchema>;

// ---- records --------------------------------------------------------------------------
/**
 * `approval_requests.payload` of a cancel (frozen at the insert by
 * `approval_requests_keep_record`): the market's `status_event_id` — the event that made the
 * SCHEDULED state the cancel ended. The cancel's reason is the request's `reason`.
 */
export interface MarketCancelRequestPayload {
  statusEventId: number;
}

/**
 * `market_cancel`'s payload (admin_actions, target `market`): the approval request, the cancel's
 * reason and `market_update`'s snapshot before and after.
 */
export interface MarketCancelActionPayload {
  approvalId: string;
  reason: string;
  before: unknown;
  after: unknown;
}
