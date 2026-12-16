import * as z from 'zod';

/**
 * The two-person rule (2인 통제, #171): work that needs another admin's approval is first recorded
 * as a request (`approval_requests`), and only an admin other than the one who requested it may
 * approve or reject it — in every environment, with no bypass (owner decision 2026-10-13: local,
 * automated tests and internal deploys use two distinct admins too). Each decision is made once
 * and keeps who decided, when and why; the database refuses a decision by the requester and any
 * change to a decided request. The kinds of ONE_ADMIN_APPROVAL_KINDS alone are decided by one
 * admin, their requester included (ADR-0219): the market review.
 *
 * The rule is shared; applying it is each consumer's issue — market review (#78), a market's rule
 * supplement (#80), a paused market's 재개·조기 마감 (#114), judgement approval (#152), a SCHEDULED
 * market's cancel (#20), post-settlement compensation (#144), bot control (#130), account
 * restriction (#139) and the rest. So is the rest of a request's life: whether it expires, whether
 * its requester can retract it, what a requester who lost the admin role means for it, and which
 * work runs on approval. A consumer names its `kind` and decides inside the transaction that does
 * the approved work (ApprovalService in apps/api). A retraction, where a consumer allows one (#139
 * does), is the requester's own and closes the request as `retracted` — no decision, decided by no
 * one — with its instant (`retracted_at`, migration 0042).
 *
 * A market review (#78, `market_review`, market-review.ts) is one admin's (ADR-0219, N07 §4.3):
 * any admin decides it — its submitter, the market's creator and anyone who edited it too, who are
 * kept as a record only. Its submitter's own 되돌리기 retracts it; anyone else's rejects it.
 * A market's rule supplement (#80, `market_supplement`, market-supplement.ts) excludes the
 * requester alone; its requester may retract it, and it is refused when asked if no admin but the
 * requester could decide it (`no_decider`, as #139 refuses its own). So does a paused market's
 * next path, 재개 or 조기 마감 (#114, `market_pause_decision`, market-pause.ts), and a closed
 * market's judgement (#152, `market_judgement`, market-judgement.ts): the admin who registered it
 * may not approve or reject it (ADR-0093 decision 3 '역할'), and may retract it. So does a
 * SCHEDULED market's cancel (#20, `market_cancel`, market-cancel.ts). A 판정 오류 사건 (#144,
 * `market_judgement_incident`, market-judgement-incident.ts) excludes its requester and the paid
 * judgement version's registrant (`registrant`, a consumer refusal), may be retracted by its
 * requester, and is refused as `no_decider` when no third admin could decide it. So is its
 * compensation (#144, `market_judgement_compensation`, judgement-compensation.ts), whose approval
 * pays in the same transaction — the paid version's registrant is excluded from its approval only
 * (a 반려 is a 정리 목적 반려, ADR-0120 decision 5).
 */

/** Lower-case words joined by `_` (`market_open`); approval_requests.kind is varchar(40). */
export const APPROVAL_KIND_PATTERN = /^[a-z][a-z0-9_]*$/;
export const APPROVAL_KIND_MAX_LENGTH = 40;

/**
 * The kinds one admin decides alone, their requester included (ADR-0219, #398 — N07 §4.3 '관리자 3인
 * 중 1인 승인'): the market review and immediate bot operations (#422, #426). Every other kind is
 * two-person — ApprovalService refuses its requester (`requester`), and the CHECK
 * `approval_requests_decider_not_requester_check` (migration 0088) refuses a decision by it
 * whatever the writer — so a kind not listed here, a new one included, needs another admin. The
 * CHECK names the same kinds (the db schema test holds them equal): an issue that makes another
 * kind one admin's changes both, with its ADR — and, for a kind whose decision a record table of
 * its own keeps (`market_maker_controls`, `treasury_issuances`, `fill_classifications`, the
 * reconciliation tables), that table's own two-admin CHECK, trigger and app check too (ADR-0219
 * decision 1).
 */
export const ONE_ADMIN_APPROVAL_KINDS = ['market_review', 'market_maker_operation'] as const;

/** Whether `kind`'s requester may decide it: one of ONE_ADMIN_APPROVAL_KINDS. */
export function requesterMayDecide(kind: string): boolean {
  return (ONE_ADMIN_APPROVAL_KINDS as readonly string[]).includes(kind);
}

/** A request's or a decision's reason: required, stored in approval_requests. */
export const APPROVAL_REASON_MAX_LENGTH = 500;
export const approvalReasonSchema = z.string().trim().min(1).max(APPROVAL_REASON_MAX_LENGTH);

/**
 * Why a decision or a retraction is refused (APPROVAL_NOT_ALLOWED, `details[0].message`):
 * - `requester`: the decider is the requester, of a kind not in ONE_ADMIN_APPROVAL_KINDS;
 * - `decided`: the request was decided already;
 * - `retracted`: its requester retracted it — it is decided by no one, and retracted once (#139,
 *   ADR-0085: a consumer that lets its requests be retracted);
 * - `not_requester`: a retraction by anyone but the requester;
 * - `creator`, `editor`: a market review's decider created the market, or edited its content
 *   before (#78, #172 item 5) — refused until ADR-0219 made the review one admin's, and sent by
 *   no consumer since. Kept in the list every screen's refusal map is keyed by, so a screen beside
 *   an API from before it still names them;
 * - `no_decider`: a request no admin could decide, asked when there is none but its requester — a
 *   market's rule supplement (#80), a paused market's next path (#114), a judgement (#152) or a
 *   SCHEDULED market's cancel (#20), so no request waits for a decider who does not exist (#139's
 *   account restriction requests say the same with MODERATION_NOT_ALLOWED, moderation.ts).
 * A decider (or a retracting requester) who is not an admin now gets FORBIDDEN.
 */
export const APPROVAL_REFUSALS = [
  'requester',
  'decided',
  'retracted',
  'not_requester',
  'creator',
  'editor',
  'no_decider',
] as const;
export type ApprovalRefusal = (typeof APPROVAL_REFUSALS)[number];
