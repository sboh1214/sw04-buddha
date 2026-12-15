import { ISSUE_PAGE_SIZE, issuePageEvidence, type IssueSummary } from '@buddha/shared';
import { and, desc, eq, exists, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { independentSources, issueGrade, matchesCalendar } from './issue-matching.js';
import { stageReviews } from './issue-stages.js';
import { CLOSABLE_STATUSES } from './market-close.js';
import {
  calendarEvents,
  calendarEventSources,
  collectedItems,
  claudeRuns,
  collectionObservations,
  collectionRuns,
  issueEvidence,
  issueDraftRuns,
  issueGroups,
  issuePromotions,
  markets,
  urgentIssueResults,
} from './schema/index.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

// Read event fields and their source restrictions in one snapshot, without
// multiplying the report count by the number of sources assigned to the event.
export const calendarMatchFields = {
  id: calendarEvents.id,
  startsAt: calendarEvents.startsAt,
  endsAt: calendarEvents.endsAt,
  categoryId: calendarEvents.categoryId,
  title: calendarEvents.title,
  keywords: calendarEvents.keywords,
  cancelledAt: calendarEvents.cancelledAt,
  sourceIds: sql<
    number[]
  >`array(select ${calendarEventSources.sourceId} from ${calendarEventSources}
    where ${calendarEventSources.eventId} = ${calendarEvents.id})`,
};

/** Serialize each promotion with concurrent evidence. No UPDATE privilege on issues. */
export async function lockIssue(tx: Tx, id: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('buddha:issue'), hashtext(${id}::uuid::text))`,
  );
}

/**
 * Keep every report in a group together. A market can close or an event be cancelled
 * between intake and review. Neither a stale grade nor a previous eligibility decision
 * is authority to draft (ADR-0215 D8). The queue and the single-issue gate use one read.
 */
export function readIssueQueue(db: Db | Tx, id?: string) {
  return summaries(db, id);
}

export async function readUrgentIssues(db: Db | Tx, ids: string[]) {
  return ids.length ? summaries(db, ids) : [];
}

/** Use the same full-group eligibility and ordering for the current observations. */
export async function readDraftQueue(db: Db | Tx, issueIds: string[]) {
  if (!issueIds.length) return [];
  return (await summaries(db, issueIds)).filter((issue) => issue.eligible);
}

// Select whole groups first. The caller reads both queries in the same snapshot.
// Never count a partial page of articles when deciding a group's eligibility.
export async function readIssuePage(db: Db | Tx, offset: number) {
  const groups = await db
    .select({ id: issueEvidence.issueId })
    .from(issueEvidence)
    .innerJoin(collectedItems, eq(issueEvidence.itemId, collectedItems.id))
    .groupBy(issueEvidence.issueId)
    .orderBy(desc(sql`max(${collectedItems.collectedAt})`), issueEvidence.issueId)
    .offset(offset)
    .limit(ISSUE_PAGE_SIZE + 1);
  const ids = groups.slice(0, ISSUE_PAGE_SIZE).map((group) => group.id);
  return {
    issues: ids.length ? await summaries(db, ids) : [],
    hasMore: groups.length > ISSUE_PAGE_SIZE,
  };
}

async function summaries(db: Db | Tx, scope?: string | string[]): Promise<IssueSummary[]> {
  const rows = await db
    .select({
      issueId: issueGroups.id,
      draftId: sql<string | null>`(select ${issueDraftRuns.marketId} from ${issueDraftRuns}
        where ${issueDraftRuns.issueId} = ${issueGroups.id} and ${issueDraftRuns.marketId} is not null
          and ${issueDraftRuns.lifecycle} <> 'replaced')`,
      lead: issueGroups.leadItemId,
      item: collectedItems,
      // The first observation owns the stored article. An emergency submission of
      // that URL later changes urgency, never the publisher or number of reports.
      emergency: exists(
        db
          .select({ id: collectionRuns.id })
          .from(collectionObservations)
          .innerJoin(collectionRuns, eq(collectionRuns.id, collectionObservations.runId))
          .where(
            and(
              eq(collectionObservations.itemId, collectedItems.id),
              eq(collectionRuns.origin, 'admin'),
              eq(collectionRuns.status, 'succeeded'),
            ),
          ),
      ),
      wire: issueEvidence.wire,
      marketId: markets.id,
      calendar: calendarMatchFields,
      originalEventId: issueEvidence.calendarEventId,
      categoryId: issueEvidence.categoryId,
      calendarMatchKey: issueEvidence.calendarMatchKey,
      promotion: issuePromotions.issueId,
      classification: issueEvidence.classification,
      stage: claudeRuns.articleStage,
      resultKnown: claudeRuns.articleResultKnown,
    })
    .from(issueGroups)
    .innerJoin(issueEvidence, eq(issueGroups.id, issueEvidence.issueId))
    .innerJoin(collectedItems, eq(collectedItems.id, issueEvidence.itemId))
    .leftJoin(claudeRuns, eq(claudeRuns.id, issueEvidence.runId))
    .leftJoin(issuePromotions, eq(issueGroups.id, issuePromotions.issueId))
    .leftJoin(
      markets,
      and(
        eq(markets.id, issueEvidence.marketId),
        inArray(markets.status, CLOSABLE_STATUSES),
        gt(markets.closeAt, sql`statement_timestamp()`),
      ),
    )
    .leftJoin(
      calendarEvents,
      and(
        or(
          isNull(issueEvidence.categoryId),
          eq(calendarEvents.categoryId, issueEvidence.categoryId),
        ),
        isNull(calendarEvents.cancelledAt),
        lte(calendarEvents.startsAt, collectedItems.publishedAt),
        gt(calendarEvents.endsAt, collectedItems.publishedAt),
      ),
    )
    .where(
      Array.isArray(scope)
        ? inArray(issueGroups.id, scope)
        : scope === undefined
          ? undefined
          : eq(issueGroups.id, scope),
    )
    .orderBy(
      desc(collectedItems.collectedAt),
      collectedItems.id,
      desc(sql`${calendarEvents.id} = ${issueEvidence.calendarEventId}`),
      desc(calendarEvents.startsAt),
      calendarEvents.id,
    );

  // Collapse overlapping events back to one report. Prefer its original match,
  // then use intake order. Only that original event can rely on a discarded body.
  const byItem = Map.groupBy(rows, (row) => row.item.id);
  const groups = Map.groupBy(byItem.values(), (options) => options[0]!.issueId);
  if (!groups.size) return [];
  const stageReview = await stageReviews(db, [...groups.keys()]);
  const requested = new Set(
    (
      await db
        .selectDistinct({ id: urgentIssueResults.issueId })
        .from(urgentIssueResults)
        .where(inArray(urgentIssueResults.issueId, [...groups.keys()]))
    ).map((row) => row.id),
  );
  const queue: IssueSummary[] = [];
  for (const [issueId, items] of groups) {
    const reports = items.map((options) => options[0]!);
    const first = reports[0]!;
    const marketId = reports.find((row) => row.marketId)?.marketId ?? null;
    let calendarEventId: string | null = null;
    for (const options of items) {
      const match = options.find(
        ({ calendar, item, categoryId, originalEventId, calendarMatchKey }) =>
          calendar &&
          matchesCalendar(
            item,
            categoryId,
            calendar,
            undefined,
            calendar.id === originalEventId ? calendarMatchKey : null,
          ),
      );
      if (match?.calendar) {
        calendarEventId = match.calendar.id;
        break;
      }
    }
    const independent = independentSources(reports.map(({ item, wire }) => ({ ...item, wire })));
    const grade = issueGrade(!!marketId, !!calendarEventId, independent);
    const promoted = first.promotion !== null;
    const evidence = reports.map(({ item, classification }) => ({
      id: item.id,
      title: item.title,
      url: item.url,
      sourceName: item.sourceName,
      publishedAt: item.publishedAt.toISOString(),
      collectedAt: item.collectedAt.toISOString(),
      classification,
    }));
    queue.push({
      id: issueId,
      ...(first.draftId && { generatedMarketId: first.draftId }),
      title: (reports.find((row) => row.item.id === first.lead) ?? first).item.title,
      grade,
      independent,
      reports: reports.length,
      stageReview: stageReview(issueId, reports),
      promoted,
      eligible: grade < 4 || promoted,
      urgent:
        grade <= 2 ||
        reports.some(({ item, emergency }) => item.sourceKind === 'admin' || emergency) ||
        requested.has(issueId),
      marketId,
      calendarEventId,
      latestAt: first.item.collectedAt.toISOString(),
      evidence: Array.isArray(scope) ? issuePageEvidence(evidence, first.lead) : evidence,
    });
  }
  return queue.sort(
    (a, b) =>
      a.grade - b.grade ||
      (a.grade === 4 ? b.reports - a.reports : 0) ||
      b.latestAt.localeCompare(a.latestAt) ||
      a.id.localeCompare(b.id),
  );
}

export async function issueEligibleForDraft(db: Db | Tx, id: string) {
  return (await readIssueQueue(db, id))[0]?.eligible === true;
}
