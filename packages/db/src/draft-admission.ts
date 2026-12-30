import { createHash } from 'node:crypto';
import {
  CLAUDE_DAILY_DRAFT_LIMIT,
  CLAUDE_GENERATION_SETTINGS,
  LEAD_CLOSE_GAP_SETTING,
  RELEASE_SETTINGS,
  isSportsText,
  marketSourceSchema,
  backgroundLinksSchema,
} from '@buddha/shared';
import { clockTimestamp } from './tx-helpers.js';
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { automationAccountId } from './account-types.js';
import { readDutyAdmins } from './calendar-duty.js';
import { readAutoGenerationCategories } from './category-auto-generation.js';
import { CLAUDE_ATTEMPTS_MAX, countedAttempt } from './claude-outages.js';
import type { Db } from './client.js';
import { currentIssueDraft } from './issue-drafts.js';
import { lockApprovedFeeds } from './issue-intake.js';
import { lockIssue, readIssueQueue } from './issue-queue.js';
import { rememberMatchingQuestions, stageAllowsDraft } from './issue-stages.js';
import { getReleaseSetting, lockReleaseSettings } from './release-settings.js';
import {
  allowedSources,
  categories,
  claudeRuns as runs,
  collectedItems,
  issueDraftRuns as attempts,
  issueDraftMatchBlocks as blocks,
  issueQuestionDismissals as dismissed,
  issueEvidence,
  sourceArticleApprovals,
} from './schema/index.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export type DraftSource = { itemId: string; issueId: string; approvalId: string };

// Serialize admission and settlement with the existing Claude spend lock.
// Count actual creation instants as well as unsettled arrivals. A bill for
// invalid output is still a USD charge, but consumes no completed draft slot.
export async function draftSlotAvailable(tx: Tx, at: Date, fake: boolean, excludeRun?: string) {
  const limit = await getReleaseSetting(tx, RELEASE_SETTINGS, CLAUDE_DAILY_DRAFT_LIMIT);
  if (limit.status !== 'approved' || typeof limit.value !== 'number') return false;
  const localDay = new Date(at.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
  const start = new Date(localDay + 'T00:00:00+09:00').toISOString();
  const end = new Date(Date.parse(start) + 86_400_000).toISOString();
  const [count] = await tx
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(attempts)
    .innerJoin(runs, eq(attempts.runId, runs.id))
    .where(
      and(
        eq(runs.fake, fake),
        excludeRun ? ne(runs.id, excludeRun) : undefined,
        sql`((${attempts.generatedAt} >= ${start}::timestamptz and ${attempts.generatedAt}<${end}::timestamptz)
       or (${runs.status}='running' and ${runs.startedAt} >= ${start}::timestamptz and ${runs.startedAt}<${end}::timestamptz))`,
      ),
    );
  return count!.n < limit.value;
}

// Never include operator descriptions in the prompt. Also inspect public
// names and the parent so a second sports category cannot bypass the slug rule.
export async function readDraftCategories(tx: Tx) {
  const options = await readAutoGenerationCategories(tx);
  if (!options.length) return [];
  const parent = alias(categories, 'draft_parent');
  const rows = await tx
    .select({ id: categories.id, slug: parent.slug, name: parent.nameKo })
    .from(categories)
    .leftJoin(parent, eq(parent.id, categories.parentId))
    .where(
      inArray(
        categories.id,
        options.map((c) => c.id),
      ),
    );
  const byId = new Map(rows.map((row) => [row.id, row]));
  return options
    .filter((c) => {
      const row = byId.get(c.id);
      return (
        row && ![c.nameKo, c.slug, row.name, row.slug].some((value) => value && isSportsText(value))
      );
    })
    .map(({ id, slug }) => ({ id, slug }));
}

const JUDGEMENT_SOURCES_MAX = 100;

/** An official source as a market cites it: the body and its site, never one article or feed. */
export const judgementSource = ({ name, domain }: { name: string; domain: string }) => ({
  name,
  url: `https://${domain}/`,
});

/** The official sources in use. A draft may name only these as its judgement sources. */
export async function readJudgementSources(tx: Tx) {
  const rows = await tx
    .select({ id: allowedSources.id, name: allowedSources.name, domain: allowedSources.domain })
    .from(allowedSources)
    .where(and(eq(allowedSources.kind, 'official'), eq(allowedSources.enabled, true)))
    .orderBy(asc(allowedSources.id));
  return rows
    .filter((row) => marketSourceSchema.safeParse(judgementSource(row)).success)
    .slice(0, JUDGEMENT_SOURCES_MAX);
}

// Hold the exact source authorization, not just some currently approved
// feed. The item must be an original observation of that feed and a member
// of this group. Call before spending and again before publishing a draft.
// A failed observation permits a fallback to an older report. An issue-wide
// refusal skips that group, and a scan-wide refusal stops this collection.
export type DraftDeferral = 'observation' | 'issue' | 'scan';

export async function lockDraftSource(
  tx: Tx,
  source: DraftSource,
  phase: 'admission' | 'settlement' = 'admission',
) {
  if (!(await lockApprovedFeeds(tx, [source.approvalId]))) return 'observation' as const;
  await lockIssue(tx, source.issueId);
  const [row] = await tx
    .select({ item: collectedItems, feedUrl: sourceArticleApprovals.feedUrl })
    .from(collectedItems)
    .innerJoin(issueEvidence, eq(issueEvidence.itemId, collectedItems.id))
    .innerJoin(sourceArticleApprovals, eq(sourceArticleApprovals.sourceId, collectedItems.sourceId))
    .where(
      and(
        eq(collectedItems.id, source.itemId),
        eq(issueEvidence.issueId, source.issueId),
        eq(sourceArticleApprovals.id, source.approvalId),
      ),
    );
  if (!row) return 'observation' as const;
  const [issue] = await readIssueQueue(tx, source.issueId);
  if (issue?.stageReview.sameQuestionMarketIds.length) {
    // The read-only queue can discover a match before the next write.
    await rememberMatchingQuestions(tx, source.issueId, row.item);
  }
  if (!issue?.eligible) return 'issue' as const;
  // During settlement finish all independent validity checks before making
  // an attempt retryable. Admission never spends with an outstanding match.
  const review = issue.stageReview;
  if (!stageAllowsDraft(phase === 'settlement' ? { ...review, sameQuestionMarketIds: [] } : review))
    return 'issue' as const;
  const actor = await automationAccountId(tx);
  return actor ? { ...row, actor, stage: issue.stageReview.stage } : ('scan' as const);
}

// Two attempts at one article are at least this far apart.
const ATTEMPT_GAP_MS = 15 * 60_000;

function readAttempts(tx: Tx, issueId: string, fingerprint: string, observedAt: Date) {
  return tx
    .select({
      status: runs.status,
      startedAt: runs.startedAt,
      retryRequestedAt: attempts.retryRequestedAt,
      same: sql<boolean>`${collectedItems.fingerprint} = ${fingerprint}`,
      counted: sql<boolean>`coalesce(${countedAttempt(tx)}, false)`,
      // An attempt stopped only by matching markets counts for nothing once
      // an admin has dismissed every one of those matches.
      released: sql<boolean>`exists (
        SELECT 1 FROM ${blocks}
        LEFT JOIN ${dismissed} ON ${dismissed.issueId}=${blocks.issueId} AND ${dismissed.marketId}=${blocks.marketId}
        WHERE ${blocks.runId}=${attempts.runId}
        HAVING count(*)=count(${dismissed.marketId}) AND max(${dismissed.createdAt})<${observedAt.toISOString()}::timestamptz
      )`,
    })
    .from(attempts)
    .innerJoin(runs, eq(runs.id, attempts.runId))
    .innerJoin(collectedItems, eq(collectedItems.id, attempts.itemId))
    .where(eq(attempts.issueId, issueId));
}
type Attempt = Awaited<ReturnType<typeof readAttempts>>[number];

// An answer that could not be used ends the automatic attempts for every reprint
// of the same body in this issue. A provider failure leaves it a few more.
const failedAttempts = (previous: Attempt[]) => {
  const failed = previous.filter((run) => run.same && !run.released);
  const over =
    failed.some((run) => run.status !== 'provider_error') ||
    failed.filter((run) => run.counted).length >= CLAUDE_ATTEMPTS_MAX;
  return { failed, over };
};

/** Whether the collector tries the article of this failed attempt again by itself. */
export async function draftTriedAgain(tx: Tx, runId: string) {
  const [attempt] = await tx
    .select({ row: attempts, fingerprint: collectedItems.fingerprint })
    .from(attempts)
    .innerJoin(collectedItems, eq(collectedItems.id, attempts.itemId))
    .where(eq(attempts.runId, runId));
  if (!attempt || attempt.row.retryOf) return false;
  const { issueId, observedAt } = attempt.row;
  return !failedAttempts(await readAttempts(tx, issueId, attempt.fingerprint, observedAt)).over;
}

// An approved retry replaces one explicit, immutable predecessor. After failures an
// admin can also allow one more attempt (초안 다시 만들기).
async function draftOpportunity(tx: Tx, source: DraftObservation, fingerprint: string, at: Date) {
  const { issueId, observedAt } = source;
  const current = await currentIssueDraft(tx, issueId);
  if (current && current.lifecycle !== 'requested') return 'issue' as const;
  if (current && (!current.requestedAt || observedAt <= current.requestedAt))
    return 'observation' as const;
  const previous = await readAttempts(tx, issueId, fingerprint, observedAt);
  if (previous.some((run) => run.status === 'running')) return 'issue' as const;
  if (current) return { retryOf: current.marketId, requested: true };
  const requested = previous.some(
    ({ retryRequestedAt }) =>
      retryRequestedAt !== null &&
      retryRequestedAt < observedAt &&
      previous.every((run) => run.startedAt <= retryRequestedAt),
  );
  if (requested) return { retryOf: null, requested };
  const { failed, over } = failedAttempts(previous);
  if (over || failed.some((run) => at.getTime() - run.startedAt.getTime() < ATTEMPT_GAP_MS))
    return 'observation' as const;
  return { retryOf: null, requested };
}

/** Only the collector holds the original title and current in-memory body. */
export type DraftObservation = DraftSource & {
  title: string;
  body: string;
  feedUrl: string;
  observedAt: Date;
  /** At night a draft has a reviewer only while an admin is on duty for the issue's event. */
  night?: boolean;
};

export async function planIssueDraft(tx: Tx, observation: DraftObservation, fake: boolean) {
  const { itemId, issueId, approvalId, observedAt, title, body } = observation;
  if (!body.trim() || !title.trim() || !Number.isFinite(observedAt.getTime()))
    return 'observation' as const;
  const at = await clockTimestamp(tx);
  if (!(await draftSlotAvailable(tx, at, fake))) return 'scan' as const;
  const source = await lockDraftSource(tx, observation);
  if (typeof source === 'string') return source;
  if (source.feedUrl !== observation.feedUrl) return 'observation' as const;
  const { item } = source;
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  if (
    item.titleFingerprint !== hash(title) ||
    item.fingerprint !== hash(body) ||
    !item.sourceName.trim() ||
    !marketSourceSchema.safeParse({ name: item.sourceName, url: item.url }).success ||
    !backgroundLinksSchema.safeParse([item.url]).success ||
    isSportsText(title)
  )
    return 'observation' as const;
  const opportunity = await draftOpportunity(
    tx,
    observation,
    item.fingerprint,
    await clockTimestamp(tx),
  );
  if (typeof opportunity === 'string') return opportunity;
  const categories = await readDraftCategories(tx);
  if (!categories.length) return 'scan' as const;
  const sources = await readJudgementSources(tx);

  // Pin the settings through reservation. They are read again after the
  // source, issue and category waits, never held over provider I/O.
  const { enabled, model, dailyUsd, monthlyUsd } = CLAUDE_GENERATION_SETTINGS;
  const keys = [
    enabled,
    model,
    dailyUsd,
    monthlyUsd,
    CLAUDE_DAILY_DRAFT_LIMIT,
    LEAD_CLOSE_GAP_SETTING,
  ].map((d) => d.key);
  await lockReleaseSettings(tx, keys, 'read');
  // A market or calendar link can expire even while we own the issue lock.
  const [issue] = await readIssueQueue(tx, issueId);
  if (!issue?.eligible) return 'issue' as const;
  if (
    observation.night &&
    !(await readDutyAdmins(tx, issue.calendarEventId, await clockTimestamp(tx))).length
  )
    return 'issue' as const;
  if (await rememberMatchingQuestions(tx, issueId, item)) return 'issue' as const;
  const gap = await getReleaseSetting(tx, RELEASE_SETTINGS, LEAD_CLOSE_GAP_SETTING);
  return {
    // Snapshot urgency with eligibility. A linked market may close before
    // the run settles or an abandoned reservation is recovered.
    urgent: issue.urgent,
    reservation: { itemId, issueId, approvalId, observedAt, retryOf: opportunity.retryOf },
    /** An admin asked for this attempt. */
    requested: opportunity.requested,
    categories,
    sources,
    /** How long before an announcement trading has to close. Null until the owner decides it. */
    leadCloseMinutes: gap.status === 'undecided' ? null : gap.value,
    evidence: {
      title,
      body,
      url: item.url,
      source: item.sourceName,
      publishedAt: item.publishedAt.toISOString(),
      collectedAt: observedAt.toISOString(),
    },
  };
}
export type DraftPlan = Exclude<Awaited<ReturnType<typeof planIssueDraft>>, DraftDeferral>;
export async function reserveIssueDraft(tx: Tx, runId: string, plan: DraftPlan) {
  await tx.insert(attempts).values({ runId, ...plan.reservation });
}
