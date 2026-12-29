import { and, desc, eq, gt, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import { CLAUDE_ATTEMPTS_MAX, countedAttempt } from './claude-outages.js';
import type { Db } from './client.js';
import { readCollectionSources } from './collection-targets.js';
import { calendarMatchFields, calendarRunning, lockIssue } from './issue-queue.js';
import {
  calendarMatchKey,
  matchesCalendar,
  namesCalendarEvent,
  relatedHeadlines,
  wireOrigin,
} from './issue-matching.js';
import { rememberMatchingQuestions } from './issue-stages.js';
import { CLOSABLE_STATUSES } from './market-close.js';
import {
  allowedSources,
  calendarEvents,
  categories,
  claudeRuns,
  collectedItems,
  issueEvidence,
  issueGroups,
  markets,
  sourceArticleApprovals,
  type IssueClassification,
} from './schema/index.js';

type Article = typeof collectedItems.$inferSelect;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const receiptClassifications = {
  succeeded: 'classified',
  provider_error: 'failed',
  invalid_response: 'failed',
  running: 'pending',
  disabled: 'skipped_disabled',
  no_categories: 'skipped_no_categories',
  budget_blocked: 'skipped_budget',
  invalid_input: 'skipped_invalid',
} as const satisfies Record<typeof claudeRuns.$inferSelect.status, IssueClassification>;

function lockObservation(tx: Tx, id: string) {
  return tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('buddha:issue-item'), hashtext(${id}::uuid::text))`,
  );
}

/** All approval mutations lock the source first. Re-read after the wait, including
 * collection eligibility, so a revoked or replaced grant cannot authorize an
 * article or a candidate title after waiting on the spend lock. No lock over HTTP. */
export async function lockArticleApprovals(tx: Tx, approvalIds: readonly string[], itemId: string) {
  if (!approvalIds.length) return false;
  await lockObservation(tx, itemId);
  if (await existingIssue(tx, itemId)) return false;
  return lockApprovedFeeds(tx, approvalIds);
}

// A draft uses evidence that has already been classified and attached.
export async function lockApprovedFeeds(tx: Tx, approvalIds: readonly string[]) {
  if (!approvalIds.length) return false;
  const ids = [...new Set(approvalIds)];
  const approvals = sourceArticleApprovals;
  const sources = allowedSources;
  const locked = await tx
    .select({ id: sources.id, categoryId: sources.categoryId })
    .from(sources)
    .innerJoin(approvals, eq(approvals.sourceId, sources.id))
    .where(inArray(approvals.id, ids))
    .orderBy(sources.id)
    .for('share', { of: sources });
  if (locked.length !== ids.length) return false;
  // Category writers take a parent before its children. Preserve that order
  // across the primary and candidate feeds, then recompute leaf eligibility.
  const categoryIds = locked.flatMap((row) => (row.categoryId === null ? [] : [row.categoryId]));
  if (categoryIds.length) {
    const tree = await tx
      .select({ parent: categories.parentId })
      .from(categories)
      .where(inArray(categories.id, categoryIds));
    const all = [
      ...categoryIds,
      ...tree.flatMap((row) => (row.parent === null ? [] : [row.parent])),
    ];
    await tx
      .select({ id: categories.id })
      .from(categories)
      .where(inArray(categories.id, all))
      .orderBy(sql`${categories.parentId} IS NOT NULL`, categories.id)
      .for('share');
  }
  const current = await tx
    .select({ id: sources.id })
    .from(sources)
    .innerJoin(approvals, eq(approvals.sourceId, sources.id))
    .where(
      and(
        inArray(approvals.id, ids),
        eq(approvals.feedUrl, sources.feedUrl),
        eq(approvals.sourceUpdatedAt, sources.updatedAt),
      ),
    );
  const eligible = new Set((await readCollectionSources(tx)).map((s) => s.id));
  return current.length === ids.length && current.every((row) => eligible.has(row.id));
}

export interface IssueDecision {
  classification: IssueClassification;
  runId?: string;
  approvalId?: string;
  issueId?: string | null;
  marketId?: string | null;
}

/** How long after it was first collected an article waits for a call that failed or was too dear. */
export const ARTICLE_WAIT_HOURS = 72;

/**
 * The article's latest classification run, which decides what becomes of it. `retry` says that
 * another run may follow, so the article waits for it. Without one it is grouped as it is.
 */
export async function readArticleReceipt(db: Db | Tx, itemId: string) {
  const receipts = await db
    .select({
      id: claudeRuns.id,
      status: claudeRuns.status,
      recent: sql<boolean>`coalesce(${claudeRuns.finishedAt}, ${claudeRuns.startedAt}) >= statement_timestamp() - interval '2 minutes'`,
      approvalId: claudeRuns.articleApprovalId,
      issueId: claudeRuns.matchedIssueId,
      marketId: claudeRuns.matchedMarketId,
      sameQuestion: claudeRuns.sameQuestionMarketId,
      result: claudeRuns.result,
      counted: sql<boolean>`coalesce(${countedAttempt(db)}, false)`,
      young: sql<boolean>`${collectedItems.collectedAt} > statement_timestamp() - ${ARTICLE_WAIT_HOURS} * interval '1 hour'`,
    })
    .from(claudeRuns)
    .innerJoin(collectedItems, eq(collectedItems.id, claudeRuns.itemId))
    .where(eq(claudeRuns.itemId, itemId))
    .orderBy(desc(claudeRuns.startedAt), desc(claudeRuns.id));
  const [latest] = receipts;
  if (!latest) return;
  const retry =
    latest.young &&
    (latest.status === 'budget_blocked' ||
      (latest.status === 'provider_error' &&
        receipts.filter((run) => run.counted).length < CLAUDE_ATTEMPTS_MAX));
  return { ...latest, retry };
}

export async function existingIssue(db: Db | Tx, itemId: string) {
  const [row] = await db
    .select({ id: issueEvidence.issueId })
    .from(issueEvidence)
    .where(eq(issueEvidence.itemId, itemId));
  return row?.id;
}

// Calendar metadata stays in the database. Match the publication time, never
// a crawler's arrival time, including for reports that arrived after an event.
// Of two matches take the one still running: only that has an admin on duty.
async function calendarFor(tx: Tx, item: Article, categoryId: number | null, body?: string) {
  const events = await tx
    .select(calendarMatchFields)
    .from(calendarEvents)
    .where(
      and(
        isNull(calendarEvents.cancelledAt),
        lte(calendarEvents.respondFrom, item.publishedAt),
        gt(calendarEvents.endsAt, item.publishedAt),
        categoryId === null ? undefined : eq(calendarEvents.categoryId, categoryId),
      ),
    )
    .orderBy(desc(calendarRunning), calendarEvents.endsAt, calendarEvents.id);
  return events.find((event) => matchesCalendar(item, categoryId, event, body));
}

async function marketFor(tx: Tx, item: Article, suggested?: string | null) {
  const open = and(
    inArray(markets.status, CLOSABLE_STATUSES),
    gt(markets.closeAt, sql`statement_timestamp()`),
  );
  if (suggested) {
    const [match] = await tx
      .select({ id: markets.id })
      .from(markets)
      .where(and(open, eq(markets.id, suggested)));
    if (match) return match.id;
  }
  const nearby = await tx
    .select({ id: markets.id, title: markets.title })
    .from(markets)
    .where(open)
    .orderBy(desc(sql`similarity(${markets.title}, ${item.title})`), markets.id)
    .limit(12);
  return nearby.find((row) => relatedHeadlines(item.title, row.title))?.id ?? null;
}

async function groupFor(tx: Tx, item: Article, suggested?: string | null) {
  // A syndicated copy is the same story even when an outlet changed its headline.
  const [same] = await tx
    .select({ id: issueEvidence.issueId })
    .from(collectedItems)
    .innerJoin(issueEvidence, eq(issueEvidence.itemId, collectedItems.id))
    .where(eq(collectedItems.fingerprint, item.fingerprint))
    .orderBy(issueEvidence.createdAt, issueEvidence.itemId)
    .limit(1);
  if (same) return same.id;
  if (suggested) {
    const [match] = await tx
      .select({ id: issueGroups.id })
      .from(issueGroups)
      .where(eq(issueGroups.id, suggested));
    if (match) return match.id;
  }
  // A recurring headline on another date need not refer to the same event.
  const distance = 7 * 24 * 60 * 60_000;
  const nearby = await tx
    .select({ id: issueEvidence.issueId, title: collectedItems.title })
    .from(issueEvidence)
    .innerJoin(collectedItems, eq(issueEvidence.itemId, collectedItems.id))
    .where(
      and(
        gte(collectedItems.publishedAt, new Date(item.publishedAt.getTime() - distance)),
        lte(collectedItems.publishedAt, new Date(item.publishedAt.getTime() + distance)),
      ),
    )
    .orderBy(
      desc(sql`similarity(${collectedItems.title},${item.title})`),
      desc(issueEvidence.createdAt),
      issueEvidence.itemId,
    )
    .limit(16);
  return nearby.find((row) => relatedHeadlines(item.title, row.title))?.id;
}

/**
 * Keep local grouping atomic across feeds. This short critical section does not
 * hold any connection over an HTTP or model call. Both the promotion gate and
 * this writer lock a group before changing the evidence supporting its grade.
 * Answers undefined while the article still waits for its classification.
 */
export function attachIssue(
  db: Db,
  item: Article,
  decision: IssueDecision,
  body?: string,
): Promise<string | undefined> {
  return db.transaction(async (tx) => {
    await lockObservation(tx, item.id);
    // A redelivery can lack the body or see a different approval. The latest
    // article receipt owns the outcome, even for an unsettled reservation.
    const receipt = await readArticleReceipt(tx, item.id);
    if (!receipt && (decision.runId || decision.classification === 'classified')) {
      throw new Error('missing_article_receipt');
    }
    // Leave a recent attachment to the owner of the in-flight or just settled run.
    const own = decision.runId !== undefined && decision.runId === receipt?.id;
    if (receipt?.recent && (!own || receipt.status === 'running')) return;
    // Any other decision means the article is not going to be sent again.
    if (receipt?.retry && (own || decision.classification === 'pending')) return;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('buddha:issue-intake'),0)`);
    const prior = await existingIssue(tx, item.id);
    if (prior) return prior;
    let issueId = await groupFor(tx, item, receipt ? receipt.issueId : decision.issueId);
    if (!issueId) {
      const [created] = await tx
        .insert(issueGroups)
        .values({ leadItemId: item.id })
        .returning({ id: issueGroups.id });
      issueId = created!.id;
    }
    await lockIssue(tx, issueId);
    // The first observation owns its source category. A later edit must not
    // override this receipt's original model category on all-category feeds.
    const categoryId = item.sourceCategoryId ?? receipt?.result?.categoryIds[0] ?? null;
    const calendar = await calendarFor(tx, item, categoryId, body);
    await rememberMatchingQuestions(tx, issueId, item, receipt?.sameQuestion);
    await tx.insert(issueEvidence).values({
      issueId,
      itemId: item.id,
      categoryId,
      wire: item.wire ?? wireOrigin(item, body),
      classification: receipt ? receiptClassifications[receipt.status] : decision.classification,
      runId: receipt?.id ?? null,
      approvalId: receipt?.status === 'succeeded' ? receipt.approvalId : null,
      marketId: await marketFor(tx, item, receipt ? receipt.marketId : decision.marketId),
      calendarEventId: calendar?.id ?? null,
      calendarMatchKey:
        calendar && namesCalendarEvent(item, calendar, body) ? calendarMatchKey(calendar) : null,
    });
    return issueId;
  });
}
