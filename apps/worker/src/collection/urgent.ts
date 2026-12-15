import {
  type Db,
  clockTimestamp,
  lockAdminRoles,
  lockMarkets,
  promoteLockedDraftReviews,
  readUrgentIssues,
  schema,
  URGENT_ISSUE_WINDOW_MS,
} from '@buddha/db';
import { type IssueSummary, type UrgentIssueReason } from '@buddha/shared';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { collectUrgentIssue } from './urgent-collect.js';
import type { ClassifierConfig } from './triage.js';

const {
  urgentIssueRequests: requests,
  urgentIssueResults: results,
  profiles,
  issueDraftRuns,
  markets,
} = schema;

// No Redis-delivered value identifies a source. Consume the input once, under
// the same role lock as admin writes. Release the connection before any fetch.
async function claim(db: Db, id: string) {
  return db.transaction(async (tx) => {
    await lockAdminRoles(tx, 'shared');
    const [request] = await tx
      .select()
      .from(requests)
      .where(and(eq(requests.id, id), isNull(requests.claimedAt), isNull(requests.finishedAt)))
      .for('update');
    if (!request?.input) return;
    const [actor] = await tx
      .select({ id: profiles.userId })
      .from(profiles)
      .where(
        and(
          eq(profiles.userId, request.adminId),
          eq(profiles.role, 'admin'),
          isNull(profiles.closedAt),
        ),
      );
    const now = await clockTimestamp(tx);
    const expires = request.createdAt.getTime() + URGENT_ISSUE_WINDOW_MS;
    if (!actor || now.getTime() >= expires) {
      await tx
        .update(requests)
        .set({ input: null, finishedAt: now, reason: actor ? 'expired' : 'not_authorized' })
        .where(eq(requests.id, id));
      return;
    }
    await tx.update(requests).set({ input: null, claimedAt: now }).where(eq(requests.id, id));
    return { kind: request.kind, input: request.input, expires };
  });
}

function reasonFor(issue: IssueSummary, fallback: UrgentIssueReason | null): UrgentIssueReason {
  const { stageReview: review } = issue;
  if (review.sameQuestionMarketIds.length) return 'same_question';
  if (review.resultKnown || review.stage === 'effective' || review.stage === 'announced')
    return 'result_known';
  if (fallback) return fallback;
  if (!issue.eligible) return 'insufficient';
  if (review.stage === 'unclear') return 'review_required';
  return 'no_draft';
}

export async function runUrgentIssue(
  db: Db,
  requestId: string,
  drain?: AbortSignal,
  options: ClassifierConfig = { fake: false },
): Promise<void> {
  const request = await claim(db, requestId);
  if (!request) return;
  const active = () => !drain?.aborted && Date.now() < request.expires;
  let outcome: Awaited<ReturnType<typeof collectUrgentIssue>>;
  try {
    outcome = active()
      ? await collectUrgentIssue(db, request, active, options)
      : { issueIds: [], reason: 'expired' };
  } catch {
    // The collector returns partial matches with per-issue reasons. Never
    // expose operator input or feed contents from an unhandled exception.
    outcome = { issueIds: [], reason: 'collection_failed' };
  }
  await db.transaction(async (tx) => {
    const [open] = await tx
      .select({ id: requests.id })
      .from(requests)
      .where(and(eq(requests.id, requestId), isNull(requests.finishedAt)))
      .for('update');
    if (!open) return;
    const issues = await readUrgentIssues(tx, outcome.issueIds);
    // The issue page keeps a link to the predecessor even if replacement
    // failed. An urgent receipt may link only a still-active draft or review.
    const findDrafts = (ids?: string[]) =>
      tx
        .select({ issueId: issueDraftRuns.issueId, marketId: markets.id })
        .from(issueDraftRuns)
        .innerJoin(markets, eq(markets.id, issueDraftRuns.marketId))
        .where(
          and(
            inArray(issueDraftRuns.issueId, outcome.issueIds),
            ids ? inArray(markets.id, ids) : undefined,
            eq(issueDraftRuns.lifecycle, 'active'),
            inArray(markets.status, ['draft', 'review']),
          ),
        );
    const marketIds = issues.length ? (await findDrafts()).map((row) => row.marketId) : [];
    // Acquire every advisory lock before the result FK can take a market
    // KEY SHARE lock. A concurrent review locks the market in that order.
    if (marketIds.length) await lockMarkets(tx, marketIds);
    // A market may have left review during the wait. Only record the
    // still-active attempts whose market locks we hold.
    const activeDrafts = marketIds.length ? await findDrafts(marketIds) : [];
    const drafts = new Map(activeDrafts.map((row) => [row.issueId, row.marketId]));
    const rows = issues.map((issue) => {
      const generatedMarketId = drafts.get(issue.id) ?? null;
      return {
        requestId,
        issueId: issue.id,
        generatedMarketId,
        reason: generatedMarketId
          ? null
          : reasonFor(
              issue,
              outcome.reasons?.has(issue.id) ? outcome.reasons.get(issue.id)! : outcome.reason,
            ),
      };
    });
    // A match survives a later collection failure, but never an expired
    // request. Check the history/sweeper predicate under the completion
    // lock after resolving the matches, before recording any urgency.
    // statement_timestamp() gives the assignment, reason and archive link
    // the same instant on the server, including after a stalled client.
    const stale = sql`${requests.createdAt} + ${URGENT_ISSUE_WINDOW_MS} * interval '1 millisecond' <= statement_timestamp()`;
    const reason =
      outcome.reason === 'collection_failed'
        ? 'collection_failed'
        : rows.length
          ? null
          : (outcome.reason ?? 'no_match');
    const [saved] = await tx
      .update(requests)
      .set({
        finishedAt: sql`statement_timestamp()`,
        reason: sql`case when ${stale} then 'expired' else ${reason} end`,
        deferredItemId:
          reason === 'archive_pending'
            ? sql`case when ${stale} then null else ${outcome.deferredItemId ?? null}::uuid end`
            : null,
      })
      .where(eq(requests.id, requestId))
      .returning({ reason: requests.reason });
    if (saved && saved.reason !== 'expired' && rows.length) {
      await tx.insert(results).values(rows);
      await promoteLockedDraftReviews(
        tx,
        activeDrafts.map((row) => row.marketId),
      );
    }
  });
}
