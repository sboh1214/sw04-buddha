import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, uuid, varchar } from 'drizzle-orm/pg-core';
import { user } from './auth.js';
import { timestampTz } from './columns.js';
import { approvalStatusEnum } from './enums.js';

/**
 * Approval requests (approvals.ts in @buddha/shared). One row records the request and its decision.
 * `kind` names the work (APPROVAL_KIND_PATTERN) and the consumer that registers it owns `target_*`
 * and `payload`.
 *
 * `approval_requests_start_pending` requires a pending INSERT without a decision and
 * `approval_requests_keep_record` freezes the request columns. Every UPDATE takes the shared
 * admin-roles lock before locking the row, as ApprovalService does. Triggers check the decider's
 * current admin role and prevent changing a decided row. The CHECKs tie the decision columns to the
 * status. The admin who made a request may decide it. buddha_app cannot DELETE a row, so the table
 * records who requested, who decided, when and why. Only the API's ApprovalService writes it.
 *
 * A request may instead be retracted by its requester before any decision, where its consumer
 * allows that: `retracted`, with its instant (`retracted_at`) and no decision — decided by no one,
 * and as final as a decision (the triggers above refuse any change of a row no longer pending). Who
 * retracted it is its requester: ApprovalService lets no one else.
 *
 * Consumers: the market review (#78, ADR-0099) — `kind` `market_review` (target `market`, the
 * market's id as text; payload `{title, version}` — the 내용 버전 submitted, #399, ADR-0220 — and
 * `{title, version, bulkBatchId, liquidityVersion}` for a seed 일괄 준비, ADR-0213): the submission's
 * request, pending exactly while the market is in REVIEW. The approval (→ SCHEDULED) approves it
 * and a 반려 (→ DRAFT) rejects it, each by any one admin — the creator, the market's editors and the
 * submitter too; a 되돌리기 in REVIEW retracts it when its requester sends the market back, and
 * rejects it with the 되돌리기's reason when another admin does. The market's `market_events` rows
 * name the request (`approvalId`); nothing references it by a foreign key.
 *
 * The rule supplement (#80, ADR-0101; ADR-0093 decision 2 #172 item 15) — `kind`
 * `market_supplement` (target `market`, the market's id as text; payload `{baseVersion, changes,
 * settlementImpact}`, the supplement's reason the request's): at most one waits per market, which
 * the API holds under the market lock. An admin, its requester included, approves it — the
 * market's next rule version, whose row references it (`market_rule_versions.approval_id`) — or
 * rejects it, and its requester may retract it, in any status.
 *
 * The next path of a paused market (#114, ADR-0102; ADR-0093 decision 1 #173 item 4) — `kind`
 * `market_pause_decision` (target `market`, the market's id as text; payload `{pauseId, path,
 * reviewResult, recovery}`): 재개 or 조기 마감 of the pause it names, requested and approved by the
 * same admin with the same reason in the transaction that ends the pause, whose row references it
 * (`market_pauses.end_approval_id`). None is ever left waiting. `recovery` names the ledger hold
 * the end recovers (`{holdId, failureResultId}`, null without one).
 *
 * A CLOSED market's judgement (#152, ADR-0103; ADR-0093 decision 1 #173 item 1, decision 3 the
 * #152 rows), or a PROVISIONAL one's 판정 정정 (#176, ADR-0105; #173 items 2·8) — `kind`
 * `market_judgement` (target `market`, the market's id as text; payload `{result, source,
 * fallbackReason, voidReason, evidence, ruleVersion, correction}`, the registration with the
 * source's name and address copied from the rules, `correction` null for a first judgement and
 * `{baseVersion, reason, disputeIds}` for a correction; the
 * request's reason the description of what was confirmed): at most one waiting per market, which
 * the API holds under the market lock, and while one waits the market's confirmation is held
 * (`confirmationHold`, by the two indexes below). An admin, its registrant included,
 * approves it — CLOSED → PROVISIONAL, or the next version of a PROVISIONAL market, and the
 * market's next judgement, whose row references it (`market_judgements.approval_id`) — or rejects
 * it, and its registrant may retract it, in any status; a market that left the status it needs
 * refuses its approval.
 *
 * A SCHEDULED market's cancel (#20, ADR-0117; ADR-0107 결정 5 '#20 운영자의 취소 경로') — `kind`
 * `market_cancel` (target `market`, the market's id as text; payload `{statusEventId}`, the
 * market's status event it ended; the reason the cancel's public one): requested and approved by
 * the same admin in the transaction of SCHEDULED → CANCELLED, whose `cancelled` event names it
 * (`approvalId`). None is ever left waiting.
 *
 * A maker stop, resume (#422), settings change (#426) or budget increase uses
 * `market_maker_operation`. The same admin requests and approves it with the same reason in one
 * transaction. The execution in market_maker_controls references its approval.
 *
 * #184's retention deletes none of them.
 */
export const approvalRequests = pgTable(
  'approval_requests',
  {
    id: uuid().primaryKey().defaultRandom(),
    kind: varchar({ length: 40 }).notNull(),
    targetType: varchar({ length: 32 }),
    targetId: text(),
    payload: jsonb().$type<Record<string, unknown>>(),
    requestedBy: text()
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    requestReason: text().notNull(),
    /** Written explicitly, from the database clock. */
    requestedAt: timestampTz().notNull(),
    status: approvalStatusEnum().notNull().default('pending'),
    /**
     * The deciding admin, its reason and instant: all three null exactly while `pending` and once
     * `retracted` (no one decided it).
     */
    decidedBy: text().references(() => user.id, { onDelete: 'restrict' }),
    decisionReason: text(),
    decidedAt: timestampTz(),
    /**
     * When its requester retracted it: set exactly when `retracted`, from the database clock.
     */
    retractedAt: timestampTz(),
  },
  (t) => [
    /** Every decision names its admin, its reason and its instant. */
    check(
      'approval_requests_decision_check',
      sql`(${t.status}::text IN ('pending', 'retracted')) = (${t.decidedAt} IS NULL) AND (${t.decidedAt} IS NULL) = (${t.decisionReason} IS NULL) AND (${t.decidedAt} IS NULL) = (${t.decidedBy} IS NULL) AND (${t.status}::text = 'retracted') = (${t.retractedAt} IS NOT NULL)`,
    ),
    check(
      'approval_requests_reasons_check',
      sql`btrim(${t.requestReason}) <> '' AND btrim(${t.decisionReason}) IS DISTINCT FROM ''`,
    ),
    /**
     * A target's requests — `target_id` is text — and a market's waiting `market_judgement`
     * request, the confirmation's hold (#176, `marketConfirmationHeld`).
     */
    index('approval_requests_target_idx').on(t.targetType, t.targetId),
    /**
     * The requests waiting for a decision, the oldest first — and the waiting `market_judgement`
     * ones the worker's confirmation scan hashes (#176).
     */
    index('approval_requests_pending_requested_at_idx')
      .on(t.requestedAt, t.id)
      .where(sql`${t.status} = 'pending'`),
  ],
);
