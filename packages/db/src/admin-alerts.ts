import {
  MARKET_REVIEW_APPROVAL_KIND,
  ADMIN_ALERT_CHANNEL_OF,
  adminAlertInputSchema,
  type AdminAlertInput,
  type AdminAlertUrgency,
} from '@buddha/shared';
import { and, asc, count, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { queuedReview } from './draft-review-queue.js';
import {
  adminAlertDeliveries,
  adminAlerts,
  profiles,
  approvalRequests,
  draftReviews,
  issueDraftRuns,
  markets,
} from './schema/index.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Executor = Db | Tx;

/*
 * 관리자 알림 발송함 (#397, ADR-0218): the ONE write path of admin alerts, for every process —
 * the API and the worker call it with their own connection (both as buddha_app), in the
 * transaction of the event they tell, and the API's dispatcher (apps/api `AdminAlertDispatcher`)
 * sends what it wrote. Nothing here sends or reads a phone number or an address.
 *
 * - One alert per (type, event key), for good — no time window: a later call, however long after,
 *   finds the first (`created: false`) and adds a delivery for each named admin the first did not
 *   have — never a second one for the same admin ('같은 사건 키로 두 번 넣어도 관리자마다 한
 *   번만'). So the key names one occurrence, not a condition that can come back (a market stale
 *   again is a new key; ADMIN_ALERT_EVENT_KEY_PATTERN). Its urgency, parameters and channel stay
 *   the first call's. Concurrent calls with one key wait on the unique index: one alert.
 * - Recipients (M15-D7): every account holding the admin role now (`profiles.role`, an open
 *   account) when none are named, else the named accounts that hold it — a named account that
 *   does not is `skipped`, no delivery. The dispatcher checks the role again when it sends. An
 *   empty list names nobody: the alert alone, on the admin list only (ADR-0215 I-11).
 * - The channel is the urgency's (M15-Q5): `urgent` by SMS, `regular` by email.
 * - Anything thrown (an input the schema refuses, a database error) rolls back with the caller's
 *   transaction: a producer that wants its event to stand without the alert writes it apart.
 */

/** What one `enqueueAdminAlert` did. */
export interface AdminAlertEnqueued {
  readonly alertId: string;
  /** False when the (type, event key) was already written: this call reused that alert. */
  readonly created: boolean;
  /** The alert's urgency: the first call's when `created` is false. */
  readonly urgency: AdminAlertUrgency;
  /** The accounts a delivery was written for by this call. */
  readonly delivered: readonly string[];
  /** Admins the alert already had a delivery for. */
  readonly duplicate: readonly string[];
  /** Named accounts that do not hold the admin role: no delivery. */
  readonly skipped: readonly string[];
}

/** Every account that holds the admin role now (an open account), in id order. */
export async function adminAlertRecipientIds(executor: Executor): Promise<string[]> {
  const rows = await executor
    .select({ userId: profiles.userId })
    .from(profiles)
    .where(and(eq(profiles.role, 'admin'), isNull(profiles.closedAt)))
    .orderBy(asc(profiles.userId));
  return rows.map((row) => row.userId);
}

/**
 * Writes an alert for the admins and a `pending` delivery for each (see the file's comment). Call
 * it on the caller's transaction handle, after the event's own writes; nothing is sent before it
 * commits, and the dispatcher sends within ADMIN_ALERT_TIMING.dispatchIntervalMs after.
 */
export async function enqueueAdminAlert(
  executor: Executor,
  input: AdminAlertInput,
): Promise<AdminAlertEnqueued> {
  const parsed = adminAlertInputSchema.parse(input);
  const [inserted] = await executor
    .insert(adminAlerts)
    .values({
      type: parsed.type,
      eventKey: parsed.eventKey,
      urgency: parsed.urgency,
      params: parsed.params ?? {},
    })
    .onConflictDoNothing({ target: [adminAlerts.type, adminAlerts.eventKey] })
    .returning({ id: adminAlerts.id, urgency: adminAlerts.urgency });
  const alert =
    inserted ??
    (
      await executor
        .select({ id: adminAlerts.id, urgency: adminAlerts.urgency })
        .from(adminAlerts)
        .where(and(eq(adminAlerts.type, parsed.type), eq(adminAlerts.eventKey, parsed.eventKey)))
    )[0];
  // Only under a snapshot older than the conflicting commit (REPEATABLE READ): retry the event.
  if (alert === undefined) throw new Error('admin alert: the existing alert is not visible');
  const urgency = alert.urgency as AdminAlertUrgency;

  const admins = await adminAlertRecipientIds(executor);
  const wanted = parsed.recipients === undefined ? admins : [...new Set(parsed.recipients)].sort();
  const adminSet = new Set(admins);
  const targets = wanted.filter((id) => adminSet.has(id));
  const skipped = wanted.filter((id) => !adminSet.has(id));
  const written =
    targets.length === 0
      ? []
      : await executor
          .insert(adminAlertDeliveries)
          .values(
            targets.map((recipientId) => ({
              alertId: alert.id,
              recipientId,
              channel: ADMIN_ALERT_CHANNEL_OF[urgency],
            })),
          )
          .onConflictDoNothing({
            target: [adminAlertDeliveries.alertId, adminAlertDeliveries.recipientId],
          })
          .returning({ recipientId: adminAlertDeliveries.recipientId });
  const delivered = new Set(written.map((row) => row.recipientId));
  return {
    alertId: alert.id,
    created: inserted !== undefined,
    urgency,
    delivered: targets.filter((id) => delivered.has(id)),
    duplicate: targets.filter((id) => !delivered.has(id)),
    skipped,
  };
}

/** The deliveries of `alertIds`, for a reader that lists them (the API's admin list). */
export async function adminAlertDeliveriesOf(executor: Executor, alertIds: readonly string[]) {
  if (alertIds.length === 0) return [];
  return executor
    .select({
      alertId: adminAlertDeliveries.alertId,
      recipientId: adminAlertDeliveries.recipientId,
      nickname: profiles.nickname,
      channel: adminAlertDeliveries.channel,
      status: adminAlertDeliveries.status,
      reason: adminAlertDeliveries.reason,
      attempts: adminAlertDeliveries.attempts,
      finishedAt: adminAlertDeliveries.finishedAt,
    })
    .from(adminAlertDeliveries)
    .leftJoin(profiles, eq(profiles.userId, adminAlertDeliveries.recipientId))
    .where(inArray(adminAlertDeliveries.alertId, [...alertIds]))
    .orderBy(asc(adminAlertDeliveries.alertId), asc(adminAlertDeliveries.recipientId));
}

/**
 * The drafts that wait for a review to start and the reviews that wait for a decision. One
 * statement counts both, so a draft submitted meanwhile is counted once.
 */
export async function readOperationsCounts(reader: Executor) {
  // A draft waits until someone starts its review. A submitted one belongs
  // only to the approval queue.
  const waiting = reader
    .select({ drafts: count().as('drafts') })
    .from(draftReviews)
    .innerJoin(markets, eq(markets.id, draftReviews.marketId))
    .leftJoin(issueDraftRuns, eq(issueDraftRuns.runId, draftReviews.runId))
    .where(and(queuedReview, eq(markets.status, 'draft'), isNull(draftReviews.startedAt)))
    .as('waiting');
  const submitted = reader
    .select({ reviews: count().as('reviews') })
    .from(approvalRequests)
    .innerJoin(markets, eq(sql`${markets.id}::text`, approvalRequests.targetId))
    .where(
      and(
        eq(approvalRequests.status, 'pending'),
        eq(approvalRequests.kind, MARKET_REVIEW_APPROVAL_KIND),
        eq(approvalRequests.targetType, 'market'),
        eq(markets.status, 'review'),
      ),
    )
    .as('submitted');
  const [counts] = await reader
    .select({ drafts: waiting.drafts, reviews: submitted.reviews })
    .from(waiting)
    .crossJoin(submitted);
  return counts!;
}
