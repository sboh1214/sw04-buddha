/**
 * The market lifecycle's allowed transitions (N03 §3, ADR-0093 decision 1 items 1·3·4·10 and
 * decision 2 #172 item 6, result 1; #174). Every writer of `markets.status` — the API's admin
 * actions and the worker's jobs — goes through `transitionMarket` (@buddha/db), which refuses a
 * pair this table does not list, so the table IS the server's state machine. Which actor may
 * take an edge (a timer, one admin, an admin with another's approval) is the action's own rule,
 * made by the issue that adds the action; the table only says which edges exist.
 *
 * Not here, on purpose:
 * - CLOSED → OPEN·PAUSED: no reopening after the close, without exception (item 4).
 * - Any edge into VOID: VOID is a result (`MARKET_RESULTS`), chosen in the judgement (item 4).
 * - RESOLVED → PROVISIONAL: a correction happens in PROVISIONAL only (item 8), so it changes the
 *   result and republishes the status without a status change (#176, ADR-0105: its
 *   `judgement_corrected` event, written beside `transitionMarket`, not through it).
 */
import type { MarketStatus } from './enums.js';

/**
 * The lifecycle ADR-0093 decided, keyed by the status a market leaves. The issue that makes
 * each edge happen is named beside it; until it lands, the edge exists but nothing takes it.
 */
export const MARKET_LIFECYCLE_TRANSITIONS: Readonly<Record<MarketStatus, readonly MarketStatus[]>> =
  {
    // #78: submitted for review once the open-items check passes. The content stays open (#404,
    // ADR-0226): an edit in REVIEW is the next 내용 버전, the request pending.
    // A draft reaches SCHEDULED only by an approval from REVIEW, the seed's drafts included
    // (M15-D15).
    draft: ['review'],
    // #78: approved or rejected (반려) by any one admin — the creator, the editors and the
    // submitter too (ADR-0219, which ended #172 item 5's exclusions) — or sent back (되돌리기) by
    // any admin with a reason (#172 item 6, #173 item 1). Approved at or after its scheduled
    // open, it is scheduled all the same and the approval opens it in the same transaction (#21,
    // #172 item 6): scheduled, then open, two transitions.
    review: ['scheduled', 'draft'],
    // #21: opened by the worker at its scheduled open (actor NULL), or at once by the approval or
    // by #78's reschedule (a move with a reason and no new review) that finds that time already
    // come — never once its close has passed, which an admin fixes by sending it back to a draft
    // (#173 item 1, #172 item 6). #78: sent back to a draft by any admin with a reason, to edit and
    // review again (#172 item 6). #20: ended without opening by one admin with a reason
    // (`market_cancel`, #173 item 10) — the one operator path to CANCELLED. #404 (ADR-0226;
    // M15-D10): back to REVIEW when an admin's edit of its 내용 버전 items or its liquidity releases
    // its approval (`approval_released`, a new review request, in the edit's transaction).
    scheduled: ['open', 'draft', 'cancelled', 'review'],
    // #114: paused by one admin (#173 item 2). At `close_at` the worker closes it (#120), or (#20)
    // cancels it when no fill a person's account is on happened — never an operator directly.
    open: ['paused', 'closed', 'cancelled'],
    // #114: resumed (재개) or closed early (조기 마감), each by one admin (#173 item 4); at
    // `close_at` as above, on schedule and never later (#173 item 3). The 조기 마감 of a market
    // with no such fill cancels it instead (#20).
    paused: ['open', 'closed', 'cancelled'],
    // #152: the judgement published once an admin approves its registration (#173 item 1,
    // ADR-0103); a rejected one leaves the market CLOSED to be judged again.
    closed: ['provisional'],
    // #152: confirmed by the worker (actor NULL) once the dispute deadline has passed with nothing
    // held — no 판정 이의 pending or accepted (#175) and no correction waiting (#176) (#173 item
    // 1). A correction stays PROVISIONAL: a new version, no edge.
    provisional: ['resolved'],
    // #126: the payout starts at once (item 1).
    resolved: ['settling'],
    // #126: every payout and contract retirement reconciled (N03 §7, item 14).
    settling: ['settled'],
    settled: [],
    cancelled: [],
  };

/** Whether the server lets a market go from `from` to `to` (#174 acceptance criterion 3). */
export function canTransitionMarket(from: MarketStatus, to: MarketStatus): boolean {
  return MARKET_LIFECYCLE_TRANSITIONS[from].includes(to);
}

/**
 * Statuses in which a market has not been closed yet: trading has not ended, and `close_at` is
 * still ahead or due (ADR-0093 decision 1 item 3: a paused market closes on schedule). DRAFT
 * and REVIEW count too — nothing has closed them — though only the admin sees them.
 */
export const PRE_CLOSE_MARKET_STATUSES = [
  'draft',
  'review',
  'scheduled',
  'open',
  'paused',
] as const satisfies readonly MarketStatus[];

export function isPreCloseMarketStatus(status: MarketStatus): boolean {
  return (PRE_CLOSE_MARKET_STATUSES as readonly MarketStatus[]).includes(status);
}
