import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, uuid, varchar } from 'drizzle-orm/pg-core';
import { user } from './auth.js';
import { timestampTz } from './columns.js';
import { approvalStatusEnum } from './enums.js';

/**
 * Approval requests (#171, approvals.ts in @buddha/shared). One row records the request and
 * its decision. `kind` names the work (APPROVAL_KIND_PATTERN) and the
 * consumer that registers it owns `target_*` and `payload`.
 *
 * Migration 0021 requires a pending INSERT without a decision and freezes the request
 * columns. Every UPDATE takes the shared admin-roles lock before locking the row, as
 * ApprovalService does. Triggers check the decider's current admin role and prevent
 * changing a decided row. The CHECKs tie the decision columns to the status. Only
 * market review and immediate maker operations permit a requester decision
 * (ADR-0219, ADR-0271, #426). buddha_app cannot DELETE a row, so the table records
 * who requested, who decided, when and why. Only the API's ApprovalService writes it.
 *
 * A request may instead be retracted by its requester before any decision, where its consumer
 * allows that (#139, migration 0042): `retracted`, with its instant (`retracted_at`) and no
 * decision — decided by no one, and as final as a decision (the triggers above refuse any change
 * of a row no longer pending). Who retracted it is its requester: ApprovalService lets no one else.
 *
 * Consumers: the account restriction (#139, ADR-0085) — `kind` `account_restriction` (target
 * `user`, the member), `account_restriction_shorten`, `account_restriction_lift` and
 * `account_restriction_cancel` (target `moderation_action`, the restriction); the action rows its
 * approvals bring in name them (`moderation_actions.approval_id`, `cancel_approval_id`,
 * `restriction_end_changes.approval_id`, migration 0042). Its requests may be retracted.
 *
 * The market review (#78, ADR-0099) — `kind` `market_review` (target `market`, the market's id as
 * text; payload `{title, version}` — the 내용 버전 submitted, #399, ADR-0220 — and `{title, version,
 * bulkBatchId, liquidityVersion}` for a seed 일괄 준비, ADR-0213; one written before #399 has no
 * `version` and is read as version 1, `recordedContentVersion`): the submission's request, pending
 * exactly while the market is in REVIEW. The approval (→ SCHEDULED) approves it and a 반려 (→ DRAFT)
 * rejects it, each by any one admin — the creator, the market's editors and the submitter too
 * (ADR-0219, which ended ADR-0093 decision 2 #172 item 5's exclusions; the CHECK below lets its
 * requester decide it); a 되돌리기 in REVIEW retracts it when its requester sends the market back, and
 * rejects it with the 되돌리기's reason when another admin does. The market's `market_events` rows name
 * the request (`approvalId`); nothing references it by a foreign key.
 *
 * The rule supplement (#80, ADR-0101; ADR-0093 decision 2 #172 item 15) — `kind`
 * `market_supplement` (target `market`, the market's id as text; payload `{baseVersion, changes,
 * settlementImpact}`, the supplement's reason the request's): at most one waits per market, which
 * the API holds under the market lock. An admin other than its requester approves it — the
 * market's next rule version, whose row references it (`market_rule_versions.approval_id`,
 * migration 0053) — or rejects it, and its requester may retract it, in any status.
 *
 * The next path of a paused market (#114, ADR-0102; ADR-0093 decision 1 #173 items 2·4) — `kind`
 * `market_pause_decision` (target `market`, the market's id as text; payload `{pauseId, path,
 * reviewResult}`, the request's reason the requester's): 재개 or 조기 마감 of the pause it names, at
 * most one waiting per market, which the API holds under the market lock. An admin other than its
 * requester approves it — the pause's end, whose row references it
 * (`market_pauses.end_approval_id`, migration 0054) — or rejects it, and its requester may retract
 * it, in any status; once the market left that pause (closed at its close) its approval is refused.
 *
 * A CLOSED market's judgement (#152, ADR-0103; ADR-0093 decision 1 #173 item 1, decision 3 the
 * #152 rows), or a PROVISIONAL one's 판정 정정 (#176, ADR-0105; #173 items 2·8) — `kind`
 * `market_judgement` (target `market`, the market's id as text; payload `{result, source,
 * fallbackReason, voidReason, evidence, ruleVersion, correction}`, the registration with the
 * source's name and address copied from the rules, `correction` null for a first judgement and
 * `{baseVersion, reason, disputeIds}` for a correction — a row before #176 has no key; the
 * request's reason the description of what was confirmed): at most one waiting per market, which
 * the API holds under the market lock, and while one waits the market's confirmation is held
 * (`confirmationHold`, by the two indexes below). An admin other than its registrant
 * approves it — CLOSED → PROVISIONAL, or the next version of a PROVISIONAL market, and the
 * market's next judgement, whose row references it (`market_judgements.approval_id`, migration
 * 0055) — or rejects it, and its registrant may retract it, in any status; a market that left the
 * status it needs refuses its approval.
 *
 * A SCHEDULED market's cancel (#20, ADR-0117; ADR-0107 결정 5 '#20 운영자의 취소 경로') — `kind`
 * `market_cancel` (target `market`, the market's id as text; payload `{statusEventId}`, the
 * market's status event when it was asked; the request's reason the cancel's public one): at most
 * one waiting per market, which the API holds under the market lock. An admin other than its
 * requester approves it — SCHEDULED → CANCELLED, whose `cancelled` event names it (`approvalId`)
 * — or rejects it, and its requester may retract it, in any status; once the market left that
 * SCHEDULED state (opened, or sent back to a draft and approved again) its approval is refused.
 *
 * An immediate maker stop, resume (#422) or settings change (#426) uses `market_maker_operation`. The same
 * admin requests and approves it with the same reason in one transaction. The older
 * `market_maker_control` requests still need a second admin, including for settings and
 * funding changes. The execution in market_maker_controls references its approval.
 *
 * #184's retention deletes none of the market kinds (migration 0044 names the account
 * restriction's kinds alone).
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
     * `retracted` (no one decided it). A request about a member who closed their account while it
     * waited is `rejected` by no admin (#140, owner decision 2026-10-23, ADR-0085 결과 5): the
     * reason '탈퇴' and the instant of the closure, and `decided_by` null — the one rejection without
     * a decider, which migration 0043's trigger allows for such a request only.
     */
    decidedBy: text().references(() => user.id, { onDelete: 'restrict' }),
    decisionReason: text(),
    decidedAt: timestampTz(),
    /**
     * When its requester retracted it (#139, migration 0042): set exactly when `retracted`, from
     * the database clock.
     */
    retractedAt: timestampTz(),
  },
  (t) => [
    /**
     * `status` compared as text: migration 0042 adds `retracted` to the enum in the batch that
     * replaces this CHECK, which cannot name the new value as the enum (55P04, migration 0014).
     * Migration 0043 lets a rejection go without a decider (#140: the closure's); every other
     * decision names its admin.
     */
    check(
      'approval_requests_decision_check',
      sql`(${t.status}::text IN ('pending', 'retracted')) = (${t.decidedAt} IS NULL) AND (${t.decidedAt} IS NULL) = (${t.decisionReason} IS NULL) AND (${t.decidedBy} IS NULL OR ${t.decidedAt} IS NOT NULL) AND (${t.decidedBy} IS NOT NULL OR ${t.status}::text <> 'approved') AND (${t.status}::text = 'retracted') = (${t.retractedAt} IS NOT NULL)`,
    ),
    /**
     * Migrations 0088 and 0121 allow the two entries in ONE_ADMIN_APPROVAL_KINDS
     * (market review and immediate maker stop or resume). Every other kind needs
     * a different admin, including new kinds. Migration 0021 fixes `kind` at INSERT.
     */
    check(
      'approval_requests_decider_not_requester_check',
      sql`${t.kind} IN ('market_review','market_maker_operation') OR ${t.decidedBy} IS DISTINCT FROM ${t.requestedBy}`,
    ),
    check(
      'approval_requests_reasons_check',
      sql`btrim(${t.requestReason}) <> '' AND btrim(${t.decisionReason}) IS DISTINCT FROM ''`,
    ),
    /**
     * A target's requests (#139, migration 0042): a member's account restriction requests on their
     * moderation page, and a restriction's own — `target_id` is text, the member's account id or
     * the action's uuid — and a market's waiting `market_judgement` request, the confirmation's
     * hold (#176, `marketConfirmationHeld`).
     */
    index('approval_requests_target_idx').on(t.targetType, t.targetId),
    /**
     * The requests waiting for a decision, the oldest first (#139's queue of requests) — and the
     * waiting `market_judgement` ones the worker's confirmation scan hashes (#176).
     */
    index('approval_requests_pending_requested_at_idx')
      .on(t.requestedAt, t.id)
      .where(sql`${t.status} = 'pending'`),
  ],
);
