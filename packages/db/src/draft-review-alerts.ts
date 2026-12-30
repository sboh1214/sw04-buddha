import { ADMIN_ALERT_RECIPIENTS_MAX, DRAFT_REVIEW_TIMING, type IssueSummary } from '@buddha/shared';
import { and, asc, eq, gt, inArray, isNotNull, isNull, lte } from 'drizzle-orm';
import { enqueueAdminAlert } from './admin-alerts.js';
import { readDutyAdmins } from './calendar-duty.js';
import type { Db } from './client.js';
import { inReviewHours, nextReviewOpening } from './draft-review-clock.js';
import { readIssueQueue, readUrgentIssues } from './issue-queue.js';
import { draftReviews as reviews, issueDraftRuns as drafts, markets } from './schema/index.js';
import { clockTimestamp, lockAdminRoles, lockMarket, lockMarkets } from './tx-helpers.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Review = typeof reviews.$inferSelect;
const batch = 30;
const active = and(
  eq(drafts.lifecycle, 'active'),
  isNotNull(drafts.draftChecks),
  inArray(markets.status, ['draft', 'review']),
);

const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// Deliveries can stay pending across several shifts. Releasing or transferring
// the marker does not reset the first start or reopen a reminder.
export async function awaitingDraftReview(
  tx: Tx,
  marketId: string | null | undefined,
  claim = false,
) {
  if (!marketId || !uuidPattern.test(marketId)) return false;
  // Never keep a market waiting while acquiring the SMS budget lock.
  // On the final check, serialize with start, transfer and discard through
  // the pending -> sending transition. Release before any provider I/O.
  if (claim) await lockMarket(tx, marketId);
  const [review] = await tx
    .select({ id: reviews.marketId })
    .from(reviews)
    .innerJoin(drafts, eq(drafts.runId, reviews.runId))
    .innerJoin(markets, eq(markets.id, reviews.marketId))
    .where(
      and(
        active,
        eq(reviews.marketId, marketId),
        isNotNull(reviews.urgentAt),
        isNull(reviews.startedAt),
      ),
    );
  return !!review;
}

// A daytime delivery can hit a retry or backpressure after 23:00.
// Recompute current duty at delivery time without reading contact details.
export async function nextAllowedReviewDelivery(
  tx: Tx,
  marketId: string | null | undefined,
  recipientId: string,
  now: Date,
) {
  if (inReviewHours(now)) return null;
  if (marketId && uuidPattern.test(marketId)) {
    const [draft] = await tx
      .select({ issueId: drafts.issueId })
      .from(drafts)
      .where(eq(drafts.marketId, marketId));
    if (draft) {
      const [issue] = await readIssueQueue(tx, draft.issueId);
      if (issue && (await readDutyAdmins(tx, issue.calendarEventId, now)).includes(recipientId))
        return null;
    }
  }
  return nextReviewOpening(now);
}

// The review row is locked by the caller. Both the outbox entry and the
// transition to the next deadline commit together. Never repeat a fanout
// just because the set of administrators has changed.
async function alert(tx: Tx, review: Review, issue: IssueSummary, now: Date) {
  const { marketId } = review;
  const reminder = review.initialAlertId !== null;
  const recipients = inReviewHours(now)
    ? undefined
    : await readDutyAdmins(tx, issue.calendarEventId, now);
  if (recipients?.length === 0) {
    await tx
      .update(reviews)
      .set({ nextAlertAt: nextReviewOpening(now) })
      .where(eq(reviews.marketId, marketId));
    return;
  }
  // A calendar can name more admins than a single alert input accepts.
  // Reusing the event key adds deliveries to the same outbox row. An
  // omitted list still means all current administrators during the day.
  const size = ADMIN_ALERT_RECIPIENTS_MAX;
  const enqueue = (offset: number) =>
    enqueueAdminAlert(tx, {
      eventKey: 'draft:' + marketId + (reminder ? ':reminder' : ':ready'),
      type: reminder ? 'draft_review_reminder' : 'draft_review_ready',
      urgency: 'urgent',
      params: { marketId, issueId: issue.id },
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
    .where(eq(reviews.marketId, marketId));
}

/**
 * Put an automatic draft in the review queue, in the transaction that creates it. Only an issue's
 * draft can be urgent. Under the market lock it also promotes one that became urgent later.
 */
export async function enterDraftReview(
  tx: Tx,
  marketId: string,
  origin: { runId: string; issue: IssueSummary } | null,
  enteredAt: Date,
  now = enteredAt,
) {
  const urgent = origin?.issue.urgent === true;
  const [inserted] = await tx
    .insert(reviews)
    .values({
      marketId,
      runId: origin?.runId ?? null,
      enteredAt,
      urgentAt: urgent ? now : null,
    })
    .onConflictDoNothing()
    .returning();
  if (!urgent) return;
  const row =
    inserted ??
    (
      await tx
        .update(reviews)
        .set({ urgentAt: now })
        .where(and(eq(reviews.marketId, marketId), isNull(reviews.urgentAt)))
        .returning()
    )[0];
  if (row && !row.startedAt) await alert(tx, row, origin.issue, now);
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
        draft.marketId,
        { runId: draft.runId, issue },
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
    .select({ marketId: reviews.marketId, issueId: drafts.issueId })
    .from(reviews)
    .innerJoin(drafts, eq(drafts.runId, reviews.runId))
    .innerJoin(markets, eq(markets.id, reviews.marketId))
    .where(and(active, isNull(reviews.urgentAt), cursor ? gt(reviews.marketId, cursor) : undefined))
    .orderBy(reviews.marketId)
    .limit(batch);
  if (page.length === batch) cursors.set(db, page[batch - 1]!.marketId);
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

// Send what is due, a bounded set each tick. Never hold locks over SMS or mail I/O.
export async function processDraftReviewAlerts(db: Db, at?: Date): Promise<void> {
  const now = at ?? (await clockTimestamp(db));
  const due = await db
    .select({ marketId: reviews.marketId })
    .from(reviews)
    .where(lte(reviews.nextAlertAt, now))
    .orderBy(asc(reviews.nextAlertAt), reviews.marketId)
    .limit(batch);
  for (const { marketId } of due) {
    await db.transaction(async (tx) => {
      await lockMarket(tx, marketId);
      await lockAdminRoles(tx, 'shared');
      const [review] = await tx
        .select()
        .from(reviews)
        .where(eq(reviews.marketId, marketId))
        .for('update');
      const instant = at ?? (await clockTimestamp(tx));
      if (!review?.nextAlertAt || review.nextAlertAt > instant) return;
      const [draft] = await tx
        .select({ issueId: drafts.issueId })
        .from(drafts)
        .innerJoin(markets, eq(markets.id, drafts.marketId))
        .where(and(active, eq(drafts.marketId, marketId)));
      if (!draft || review.startedAt || review.reminderAlertId) {
        await tx.update(reviews).set({ nextAlertAt: null }).where(eq(reviews.marketId, marketId));
        return;
      }
      const [issue] = await readIssueQueue(tx, draft.issueId);
      if (issue) await alert(tx, review, issue, instant);
    });
  }
  await reconcilePriorities(db, at);
}
