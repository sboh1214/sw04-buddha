import * as z from 'zod';

/**
 * Approval requests: work an admin confirms is recorded as a request (`approval_requests`) and a
 * decision on it. One admin is enough for every kind: the admin who asked may also decide, and so
 * may any other admin. Each decision is made once and keeps who decided, when and why; the database
 * refuses any change to a decided request.
 *
 * A consumer names its `kind` and either records request and decision in one transaction
 * (`ApprovalService.requestAndApprove`, one action on the screen) or leaves the request pending to
 * be looked at first and decides it later. Expiry, retraction (`retracted`, the requester's own,
 * with its instant and no decision) and the work that runs on approval are the consumer's.
 */

/** Lower-case words joined by `_` (`market_open`); approval_requests.kind is varchar(40). */
export const APPROVAL_KIND_PATTERN = /^[a-z][a-z0-9_]*$/;
export const APPROVAL_KIND_MAX_LENGTH = 40;

/** A request's or a decision's reason: required, stored in approval_requests. */
export const APPROVAL_REASON_MAX_LENGTH = 500;
export const approvalReasonSchema = z.string().trim().min(1).max(APPROVAL_REASON_MAX_LENGTH);

/**
 * Why a decision or a retraction is refused (APPROVAL_NOT_ALLOWED, `details[0].message`):
 * - `decided`: the request was decided already;
 * - `retracted`: its requester retracted it — it is decided by no one, and retracted once;
 * - `not_requester`: a retraction by anyone but the requester.
 *
 * A decider (or a retracting requester) who is not an admin at that moment gets FORBIDDEN.
 */
export const APPROVAL_REFUSALS = ['decided', 'retracted', 'not_requester'] as const;
export type ApprovalRefusal = (typeof APPROVAL_REFUSALS)[number];
