import {
  DEFAULT_JUDGEMENT_TIME_ZONE,
  LEAD_CLOSE_GAP_SETTING,
  PRICE_PROTECTION_TICKS_SETTING,
  RELEASE_SETTINGS,
  issueDraftCandidateSchema,
  isOfficialAnnouncementQuestion,
  slugify,
  timeRuleViolations,
  validateMarket,
  type IssueDraftCandidate,
  type OpenItemsInput,
} from '@buddha/shared';
import { and, eq, exists, isNotNull, sql } from 'drizzle-orm';
import { enqueueAdminAlert } from './admin-alerts.js';
import { readCategorySelectability } from './category-selectability.js';
import type { Db } from './client.js';
import { draftSlotAvailable, lockDraftSource, readDraftCategories } from './draft-admission.js';
import { clockTimestamp } from './tx-helpers.js';
import { currentIssueDraft } from './issue-drafts.js';
import { enterDraftReview } from './draft-review-alerts.js';
import { lockIssue, readIssueQueue } from './issue-queue.js';
import { rememberMatchingQuestions } from './issue-stages.js';
import { similarMarketIds } from './market-candidates.js';
import { getReleaseSetting } from './release-settings.js';
import { marketCreationTimestamp } from './role-boundary.js';
import {
  claudeRuns,
  issueDraftRuns as attempts,
  markets,
  marketEvents,
  marketSources,
  urgentIssueRequests,
} from './schema/index.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

// Called only during settlement under the spend lock. Invalid output still
// settles usage. No automated submission, approval, new tag or theme writes.
export async function finishIssueDraft(
  tx: Tx,
  runId: string,
  value: IssueDraftCandidate | undefined,
) {
  const [receipt] = await tx
    .select({ attempt: attempts, fake: claudeRuns.fake })
    .from(attempts)
    .innerJoin(claudeRuns, eq(attempts.runId, claudeRuns.id))
    .where(
      and(
        eq(attempts.runId, runId),
        eq(claudeRuns.kind, 'draft'),
        eq(claudeRuns.status, 'running'),
      ),
    );
  if (!receipt || receipt.attempt.marketId !== null) return false;
  const { attempt, fake } = receipt;
  const parsed = issueDraftCandidateSchema.safeParse(value);
  const source = parsed.success ? await lockDraftSource(tx, attempt, 'settlement') : null;
  await lockIssue(tx, attempt.issueId);
  const previous = await currentIssueDraft(tx, attempt.issueId);
  if (
    (previous?.marketId ?? null) !== attempt.retryOf ||
    (previous && previous.lifecycle !== 'requested')
  )
    return false;
  async function fail() {
    // A manual request is a single attempt, never permission to keep retrying.
    if (previous)
      await tx
        .update(attempts)
        .set({ lifecycle: 'discarded' })
        .where(eq(attempts.runId, previous.runId));
    return false;
  }
  if (!source || typeof source === 'string' || !parsed.success) return fail();
  const candidate = parsed.data;
  if (source.stage === 'considering' && !isOfficialAnnouncementQuestion(candidate)) return fail();
  const {
    categoryId,
    tags,
    themeSuggestion,
    closeAt,
    eventDeadline,
    scheduledJudgementAt,
    scheduledAnnouncementAt,
    ...text
  } = candidate;
  const selected = await readCategorySelectability(tx, categoryId);
  if (
    !selected.found ||
    selected.reason ||
    !(await readDraftCategories(tx)).some((c) => c.id === categoryId)
  )
    return fail();
  const now = await marketCreationTimestamp(tx);
  const [gap, ticks] = await Promise.all([
    getReleaseSetting(tx, RELEASE_SETTINGS, LEAD_CLOSE_GAP_SETTING),
    getReleaseSetting(tx, RELEASE_SETTINGS, PRICE_PROTECTION_TICKS_SETTING),
  ]);
  const leadCloseGapMinutes = gap.status === 'undecided' ? null : gap.value;
  const priceProtectionTicks = ticks.status === 'undecided' ? null : ticks.value;
  const times = {
    closeAt,
    scheduledOpenAt: null,
    scheduledAnnouncementAt,
    scheduledJudgementAt,
    eventDeadline,
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  };
  if (
    Date.parse(closeAt) <= now.getTime() ||
    timeRuleViolations(times, leadCloseGapMinutes ?? 0).length ||
    !(await draftSlotAvailable(tx, now, fake, runId))
  )
    return fail();
  const [issue] = await readIssueQueue(tx, attempt.issueId);
  if (!issue?.eligible) return fail();
  if (
    await rememberMatchingQuestions(
      tx,
      attempt.issueId,
      {
        title: candidate.title,
        yesCondition: candidate.yesCondition,
        eventDeadline: new Date(candidate.eventDeadline),
      },
      null,
      { runId, marketIds: issue.stageReview.sameQuestionMarketIds },
    )
  )
    return fail();
  const { item, actor } = source;
  const primarySource = { url: item.url, name: item.sourceName };
  const backgroundLinks = [item.url];
  const slug = (slugify(text.title) || 'issue') + '-' + runId.slice(0, 12);
  const [market] = await tx
    .insert(markets)
    .values({
      title: text.title,
      description: text.description,
      yesExplanation: text.yesExplanation,
      noExplanation: text.noExplanation,
      yesCondition: text.yesCondition,
      noCondition: text.noCondition,
      judgementAsOf: text.judgementAsOf,
      delayHandling: text.delayHandling,
      longDelayDays: text.longDelayDays,
      slug,
      categoryId,
      backgroundLinks,
      status: 'draft',
      openAt: null,
      legacyOpenItems: false,
      createdBy: actor,
      createdAt: now,
      updatedAt: now,
      priceProtectionTicks,
      closeAt: new Date(closeAt),
      eventDeadline: new Date(eventDeadline),
      scheduledAnnouncementAt: scheduledAnnouncementAt ? new Date(scheduledAnnouncementAt) : null,
      scheduledJudgementAt: new Date(scheduledJudgementAt),
      judgementTimeZone: times.judgementTimeZone,
    })
    .returning();
  if (!market) throw new Error('missing_automated_draft');
  const marketId = market.id;
  await tx.insert(marketSources).values({ marketId, priority: 0, ...primarySource });
  const [event] = await tx
    .insert(marketEvents)
    .values({
      marketId,
      type: 'created',
      actorId: actor,
      toStatus: 'draft',
      createdAt: now,
      payload: {
        ...text,
        ...times,
        slug,
        categoryId,
        backgroundLinks,
        primarySource,
        tags,
        runId,
        issueId: attempt.issueId,
      },
    })
    .returning({ id: marketEvents.id });
  await tx
    .update(markets)
    .set({ statusEventId: event!.id, updatedAt: now })
    .where(eq(markets.id, marketId));
  const input: OpenItemsInput = {
    ...text,
    ...times,
    primarySource,
    backgroundLinks,
    fallbackSources: [],
    fallbackCondition: '',
    priceProtectionTicks,
    leadCloseGapMinutes,
    legacyOpenItems: false,
    liquidityVersion: null,
    assignedAdminId: null,
    categorySelectable: true,
    tagCount: tags.length,
  };
  // Only the feed was fetched. The article URL is first probed during review.
  const draftChecks = validateMarket(input, now.getTime(), {
    similarMarkets: await similarMarketIds(tx, market),
  }).filter((check) => check.check !== 'sourceUnreachable');
  if (previous)
    await tx
      .update(attempts)
      .set({ lifecycle: 'replaced' })
      .where(eq(attempts.runId, previous.runId));
  await tx
    .update(attempts)
    .set({
      marketId,
      generatedAt: now,
      pendingTags: tags,
      themeSuggestion,
      draftChecks,
      lifecycle: 'active',
    })
    .where(eq(attempts.runId, runId));
  await enterDraftReview(tx, runId, marketId, issue, now);
  return true;
}

// #450. Both explicit requests and scheduled drafts of urgent issues retain
// their priority through recovery. Both use the same draft template.
export const URGENT_DRAFT_VERSION_SUFFIX = '-urgent';

// Called once when a real run settles, including the recovery path. Urgent
// requests attach issue results only after drafting, possibly after a crash.
// An outbox failure must never undo known usage or reopen an attempted draft.
export async function enqueueGenerationFailure(
  tx: Tx,
  runId: string,
  failureReason?: 'refusal' | 'draft_rejected',
  urgentRequest = false,
): Promise<void> {
  try {
    await tx.transaction(async (savepoint) => {
      const [receipt] = await savepoint
        .select({
          kind: claudeRuns.kind,
          status: claudeRuns.status,
          promptVersion: claudeRuns.promptVersion,
          issueId: attempts.issueId,
          // A deferred archive is classified under the canonical item ID
          // before any issue is attached. Only a completed link qualifies.
          deferred: exists(
            savepoint
              .select({ id: urgentIssueRequests.id })
              .from(urgentIssueRequests)
              .where(
                and(
                  eq(urgentIssueRequests.deferredItemId, claudeRuns.id),
                  isNotNull(urgentIssueRequests.finishedAt),
                  eq(urgentIssueRequests.reason, 'archive_pending'),
                ),
              ),
          ),
        })
        .from(claudeRuns)
        .leftJoin(attempts, eq(attempts.runId, claudeRuns.id))
        .where(and(eq(claudeRuns.id, runId), eq(claudeRuns.fake, false)));
      if (!receipt) return;
      const { kind, status, issueId } = receipt;
      if (status !== 'provider_error' && status !== 'invalid_response') return;
      const urgent =
        urgentRequest ||
        (kind === 'classification' && receipt.deferred === true) ||
        (kind === 'draft' && receipt.promptVersion.endsWith(URGENT_DRAFT_VERSION_SUFFIX)) ||
        (issueId !== null && (await readIssueQueue(savepoint, issueId))[0]?.urgent === true);
      const reason = status === 'invalid_response' ? (failureReason ?? status) : status;
      await enqueueAdminAlert(savepoint, {
        type: reason === 'refusal' ? 'generation_refused' : 'generation_failed',
        eventKey: `claude:${runId}`,
        urgency: urgent ? 'urgent' : 'regular',
        params: { kind, urgent, reason, ...(kind === 'draft' && issueId ? { issueId } : {}) },
      });
    });
  } catch {
    // Never log an exception containing provider, market or recipient data.
    console.warn('Generation alert could not be recorded');
  }
}

// A crashed worker leaves an unanswered dispatch. Keep its entire reservation
// against both USD limits, but release the draft slot and consume the single
// manual request exactly as a provider failure would. The spend lock excludes
// both a new dispatch and a late settlement while we do so.
export async function recoverAbandonedDrafts(db: Db) {
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('buddha:claude-spend'), 0)`);
    const stale = await tx
      .select({ id: claudeRuns.id })
      .from(claudeRuns)
      .innerJoin(attempts, eq(attempts.runId, claudeRuns.id))
      .where(
        and(
          eq(claudeRuns.kind, 'draft'),
          eq(claudeRuns.status, 'running'),
          sql`${claudeRuns.startedAt} <= clock_timestamp() - interval '15 minutes'`,
        ),
      )
      .orderBy(attempts.issueId);
    for (const { id } of stale) {
      await finishIssueDraft(tx, id, undefined);
      await tx
        .update(claudeRuns)
        .set({ status: 'provider_error', finishedAt: await clockTimestamp(tx) })
        .where(eq(claudeRuns.id, id));
      await enqueueGenerationFailure(tx, id);
    }
  });
}
