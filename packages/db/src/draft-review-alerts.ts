import { ADMIN_ALERT_RECIPIENTS_MAX, DRAFT_REVIEW_TIMING, type IssueSummary } from '@buddha/shared';
import { and, asc, eq, gt, inArray, isNotNull, isNull, lte } from 'drizzle-orm';
import { enqueueAdminAlert } from './admin-alerts.js';
import type { Db } from './client.js';
import { inReviewHours, nextReviewOpening } from './draft-review-clock.js';
import { readIssueQueue, readUrgentIssues } from './issue-queue.js';
import {
  calendarEventAdmins,
  calendarEvents,
  draftReviews as reviews,
  issueDraftRuns as drafts,
  markets,
  profiles,
} from './schema/index.js';
import { clockTimestamp, lockAdminRoles, lockMarket, lockMarkets } from './tx-helpers.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Review = typeof reviews.$inferSelect;
const batch = 30;
const active = and(
  eq(drafts.lifecycle, 'active'),
  isNotNull(drafts.draftChecks),
  inArray(markets.status, ['draft', 'review']),
);

async function duty(tx: Tx, calendarEventId: string | null, now: Date) {
  if (!calendarEventId) return [];
  const rows = await tx
    .select({ id: calendarEventAdmins.adminId })
    .from(calendarEventAdmins)
    .innerJoin(calendarEvents, eq(calendarEvents.id, calendarEventAdmins.eventId))
    .innerJoin(profiles, eq(profiles.userId, calendarEventAdmins.adminId))
    .where(
      and(
        eq(calendarEventAdmins.eventId, calendarEventId),
        isNull(calendarEvents.cancelledAt),
        // An article can still match a historical event. Night duty is
        // only for the current instant in the event's [start, end) window.
        lte(calendarEvents.startsAt, now),
        gt(calendarEvents.endsAt, now),
        eq(profiles.role, 'admin'),
        isNull(profiles.closedAt),
      ),
    )
    .orderBy(asc(calendarEventAdmins.adminId));
  return rows.map((row) => row.id);
}

const runPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// Deliveries can stay pending across several shifts. Releasing or transferring
// the marker does not reset the first start or reopen a reminder.
export async function awaitingDraftReview(tx: Tx, runId: string | null | undefined, claim = false) {
  if (!runId || !runPattern.test(runId)) return false;
  // Never keep a market waiting while acquiring the SMS budget lock.
  // On the final check, serialize with start, transfer and discard through
  // the pending -> sending transition. Release before any provider I/O.
  if (claim) {
    const [draft] = await tx
      .select({ marketId: drafts.marketId })
      .from(drafts)
      .where(eq(drafts.runId, runId));
    if (!draft?.marketId) return false;
    await lockMarket(tx, draft.marketId);
  }
  const [review] = await tx
    .select({ id: reviews.runId })
    .from(reviews)
    .innerJoin(drafts, eq(drafts.runId, reviews.runId))
    .innerJoin(markets, eq(markets.id, drafts.marketId))
    .where(
      and(active, eq(reviews.runId, runId), isNotNull(reviews.urgentAt), isNull(reviews.startedAt)),
    );
  return !!review;
}

// A daytime delivery can hit a retry or backpressure after 23:00.
// Recompute current duty at delivery time without reading contact details.
export async function nextAllowedReviewDelivery(
  tx: Tx,
  runId: string | null | undefined,
  recipientId: string,
  now: Date,
) {
  if (inReviewHours(now)) return null;
  if (runId && runPattern.test(runId)) {
    const [draft] = await tx
      .select({ issueId: drafts.issueId })
      .from(drafts)
      .where(eq(drafts.runId, runId));
    if (draft) {
      const [issue] = await readIssueQueue(tx, draft.issueId);
      if (issue && (await duty(tx, issue.calendarEventId, now)).includes(recipientId)) return null;
    }
  }
  return nextReviewOpening(now);
}

// The review row is locked by the caller. Both the outbox entry and the
// transition to the next deadline commit together. Never repeat a fanout
// just because the set of administrators has changed.
async function alert(tx: Tx, review: Review, issue: IssueSummary, marketId: string, now: Date) {
  const runId = review.runId;
  const reminder = review.initialAlertId !== null;
  const recipients = inReviewHours(now) ? undefined : await duty(tx, issue.calendarEventId, now);
  if (recipients?.length === 0) {
    await tx
      .update(reviews)
      .set({ nextAlertAt: nextReviewOpening(now) })
      .where(eq(reviews.runId, runId));
    return;
  }
  // A calendar can name more admins than a single alert input accepts.
  // Reusing the event key adds deliveries to the same outbox row. An
  // omitted list still means all current administrators during the day.
  const size = ADMIN_ALERT_RECIPIENTS_MAX;
  const enqueue = (offset: number) =>
    enqueueAdminAlert(tx, {
      eventKey: 'draft:' + runId + (reminder ? ':reminder' : ':ready'),
      type: reminder ? 'draft_review_reminder' : 'draft_review_ready',
      urgency: 'urgent',
      params: { marketId, issueId: issue.id, runId },
      recipients: recipients?.slice(offset, offset + size),
    });
  const { alertId } = await enqueue(0);
  for (let offset = size; offset < (recipients?.length ?? 0); offset += size) {
    await enqueue(offset);
  }
  await tx
    .update(reviews)
    .set(
      reminder
        ? { reminderAlertId: alertId, nextAlertAt: null }
        : {
            initialAlertId: alertId,
            nextAlertAt: new Date(now.getTime() + DRAFT_REVIEW_TIMING.reminderMinutes * 60_000),
          },
    )
    .where(eq(reviews.runId, runId));
}

// Called after successful validation and settlement, or under the market
// lock to reconcile an earlier deployment or a newly urgent observation.
export async function enterDraftReview(
  tx: Tx,
  runId: string,
  marketId: string,
  issue: IssueSummary,
  enteredAt: Date,
  now = enteredAt,
) {
  const [inserted] = await tx
    .insert(reviews)
    .values({ runId, enteredAt, urgentAt: issue.urgent ? now : null })
    .onConflictDoNothing()
    .returning();
  if (!issue.urgent) return;
  const row =
    inserted ??
    (
      await tx
        .update(reviews)
        .set({ urgentAt: now })
        .where(and(eq(reviews.runId, runId), isNull(reviews.urgentAt)))
        .returning()
    )[0];
  if (row && !row.startedAt) await alert(tx, row, issue, marketId, now);
}

// Keyword urgency can be recorded just after the actual settlement. Use
// market locks in canonical order and re-read active attempts on promotion.
export async function promoteUrgentReviews(tx: Tx, ids: string[], at?: Date) {
  if (!ids.length) return;
  const found = await tx
    .select({ id: markets.id })
    .from(drafts)
    .innerJoin(markets, eq(drafts.marketId, markets.id))
    .where(and(active, inArray(drafts.issueId, ids)));
  if (!found.length) return;
  const marketIds = found.map((row) => row.id);
  await lockMarkets(tx, marketIds);
  await promoteLockedDraftReviews(tx, marketIds, at);
}

// Called with the complete set of market locks acquired before any result
// foreign keys. Never expand the set after taking those locks.
export async function promoteLockedDraftReviews(tx: Tx, marketIds: string[], at?: Date) {
  if (!marketIds.length) return;
  await lockAdminRoles(tx, 'shared');
  const rows = await tx
    .select({
      runId: drafts.runId,
      marketId: markets.id,
      issueId: drafts.issueId,
      created: drafts.generatedAt,
    })
    .from(drafts)
    .innerJoin(markets, eq(drafts.marketId, markets.id))
    .where(and(active, inArray(markets.id, marketIds)));
  for (const draft of rows) {
    const [issue] = await readIssueQueue(tx, draft.issueId);
    if (draft.marketId && draft.created && issue?.urgent) {
      await enterDraftReview(
        tx,
        draft.runId,
        draft.marketId,
        issue,
        draft.created,
        at ?? (await clockTimestamp(tx)),
      );
    }
  }
}

// New evidence or a calendar edit can move an already generated draft
// into grades 1–2. Scan one page of ordinary drafts per tick, then check
// matches again under the market locks. The cursor is only a performance
// hint. Restarting or running a second dispatcher cannot repeat an alert.
const cursors = new WeakMap<Db, string>();
async function reconcilePriorities(db: Db, at?: Date) {
  const cursor = cursors.get(db);
  const page = await db
    .select({ runId: reviews.runId, issueId: drafts.issueId })
    .from(reviews)
    .innerJoin(drafts, eq(drafts.runId, reviews.runId))
    .innerJoin(markets, eq(markets.id, drafts.marketId))
    .where(and(active, isNull(reviews.urgentAt), cursor ? gt(reviews.runId, cursor) : undefined))
    .orderBy(reviews.runId)
    .limit(batch);
  if (page.length === batch) cursors.set(db, page[batch - 1]!.runId);
  else cursors.delete(db);
  const changed = (
    await readUrgentIssues(
      db,
      page.map((row) => row.issueId),
    )
  ).filter((issue) => issue.urgent);
  if (changed.length)
    await db.transaction((tx) =>
      promoteUrgentReviews(
        tx,
        changed.map((issue) => issue.id),
        at,
      ),
    );
}

// Drain a bounded set each tick, including rows committed by an older worker
// during rolling deployment. Never hold locks over SMS or mail I/O.
export async function processDraftReviewAlerts(db: Db, at?: Date): Promise<void> {
  const now = at ?? (await clockTimestamp(db));
  const missing = await db
    .select({ runId: drafts.runId, marketId: markets.id })
    .from(drafts)
    .innerJoin(markets, eq(markets.id, drafts.marketId))
    .leftJoin(reviews, eq(reviews.runId, drafts.runId))
    .where(and(active, isNull(reviews.runId)))
    .orderBy(drafts.generatedAt, drafts.runId)
    .limit(batch);
  const due = await db
    .select({ runId: reviews.runId, marketId: markets.id })
    .from(reviews)
    .innerJoin(drafts, eq(drafts.runId, reviews.runId))
    .innerJoin(markets, eq(markets.id, drafts.marketId))
    .where(lte(reviews.nextAlertAt, now))
    .orderBy(asc(reviews.nextAlertAt), reviews.runId)
    .limit(batch);
  for (const { runId, marketId } of [...due, ...missing]) {
    await db.transaction(async (tx) => {
      await lockMarket(tx, marketId);
      await lockAdminRoles(tx, 'shared');
      const [review] = await tx
        .select()
        .from(reviews)
        .where(eq(reviews.runId, runId))
        .for('update');
      const instant = at ?? (await clockTimestamp(tx));
      if (review && (!review.nextAlertAt || review.nextAlertAt > instant)) return;
      const [draft] = await tx
        .select({ issueId: drafts.issueId, created: drafts.generatedAt })
        .from(drafts)
        .innerJoin(markets, eq(markets.id, drafts.marketId))
        .where(and(active, eq(drafts.runId, runId)));
      if (!draft?.created || review?.startedAt || review?.reminderAlertId) {
        if (review)
          await tx.update(reviews).set({ nextAlertAt: null }).where(eq(reviews.runId, runId));
        return;
      }
      const [issue] = await readIssueQueue(tx, draft.issueId);
      if (!issue) return;
      if (!review) await enterDraftReview(tx, runId, marketId, issue, draft.created, instant);
      else await alert(tx, review, issue, marketId, instant);
    });
  }
  await reconcilePriorities(db, at);
}
