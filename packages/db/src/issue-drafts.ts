import {
  tagKey,
  type AdminIssueDetail,
  type DraftGenerationBody,
  type GeneratedDraft,
} from '@buddha/shared';
import { and, desc, eq, inArray, isNull, ne } from 'drizzle-orm';
import type { Db } from './client.js';
import { lockIssue } from './issue-queue.js';
import {
  adminActions,
  claudeRuns,
  collectedItems,
  issueDraftRuns as drafts,
  markets,
  profiles,
  tags,
} from './schema/index.js';
import { clockTimestamp, lockAdminRoles, lockMarket } from './tx-helpers.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Reader = Pick<Db, 'select'>;
type Market = Pick<typeof markets.$inferSelect, 'id' | 'status'>;

export async function draftForMarket(db: Reader, id: string) {
  const [row] = await db.select().from(drafts).where(eq(drafts.marketId, id));
  if (row?.pendingTags) {
    row.pendingTags = (await resolveDraftTags(db, row.pendingTags)).names;
  }
  return row;
}

// A catalogue entry keeps its original display spelling. Approval also checks
// the names returned by the actual insert, after concurrent writers commit.
export async function resolveDraftTags(db: Reader, pending: string[]) {
  const existing = new Map(
    pending.length
      ? (
          await db
            .select({ key: tags.nameKey, name: tags.name })
            .from(tags)
            .where(inArray(tags.nameKey, pending.map(tagKey)))
        ).map(({ key, name }) => [key, name] as const)
      : [],
  );
  return {
    names: pending.map((name) => existing.get(tagKey(name)) ?? name),
    proposed: pending.filter((name) => !existing.has(tagKey(name))),
  };
}

export function inactiveDraft(row: Pick<typeof drafts.$inferSelect, 'lifecycle'> | undefined) {
  return (
    row?.lifecycle === 'discarded' ||
    row?.lifecycle === 'requested' ||
    row?.lifecycle === 'replaced'
  );
}

// Admin-only read. Pin the evidence to the observation used for drafting,
// regardless of later group membership, edits to the feed or its removal.
export async function readGeneratedDraft(
  db: Reader,
  market: Market,
): Promise<{ generatedDraft: GeneratedDraft; pendingTags: string[] | null } | undefined> {
  const [row] = await db
    .select({ draft: drafts, item: collectedItems })
    .from(drafts)
    .innerJoin(collectedItems, eq(collectedItems.id, drafts.itemId))
    .where(eq(drafts.marketId, market.id));
  if (!row) return;
  const { draft, item } = row;
  const { names, proposed } = await resolveDraftTags(db, draft.pendingTags ?? []);
  return {
    pendingTags: draft.pendingTags ? names : null,
    generatedDraft: {
      issueId: draft.issueId,
      runId: draft.runId,
      lifecycleRevision: draft.lifecycleRevision,
      state:
        market.status === 'review'
          ? 'submitted'
          : market.status !== 'draft'
            ? 'approved'
            : draft.lifecycle === null || draft.lifecycle === 'active'
              ? 'draft'
              : draft.lifecycle,
      tagsPending: draft.pendingTags !== null,
      proposedTags: proposed,
      themeSuggestion: draft.themeSuggestion,
      evidence: [
        {
          id: item.id,
          title: item.title,
          url: item.url,
          sourceName: item.sourceName,
          publishedAt: item.publishedAt.toISOString(),
          collectedAt: draft.observedAt.toISOString(),
        },
      ],
      draftChecks: draft.draftChecks ?? [],
    },
  };
}

// The market lock serializes with submission and rejection. Issue lock
// serializes with admission/settlement. Neither operation calls the model.
export async function changeDraftGeneration(
  tx: Tx,
  adminId: string,
  marketId: string,
  body: Omit<DraftGenerationBody, 'expectedAccountId'>,
) {
  await lockMarket(tx, marketId);
  const draft = await draftForMarket(tx, marketId);
  if (!draft || draft.runId !== body.runId) return false;
  await lockIssue(tx, draft.issueId);
  await lockAdminRoles(tx, 'shared');
  const [actor] = await tx
    .select({ id: profiles.userId })
    .from(profiles)
    .where(
      and(eq(profiles.userId, adminId), eq(profiles.role, 'admin'), isNull(profiles.closedAt)),
    );
  if (!actor) return false;
  const [market] = await tx
    .select({ id: markets.id })
    .from(markets)
    .where(
      and(
        eq(markets.id, marketId),
        eq(markets.contentVersion, body.version),
        eq(markets.status, 'draft'),
      ),
    );
  if (!market) return false;
  const discard = body.action === 'discard';
  const [updated] = await tx
    .update(drafts)
    .set({ lifecycle: discard ? 'discarded' : 'requested' })
    .where(
      and(
        eq(drafts.runId, body.runId),
        eq(drafts.lifecycleRevision, body.lifecycleRevision),
        discard
          ? eq(drafts.lifecycle, 'active')
          : inArray(drafts.lifecycle, ['rejected', 'discarded']),
      ),
    )
    .returning({ runId: drafts.runId });
  if (!updated) return false;
  await tx.insert(adminActions).values({
    adminId,
    type: discard ? 'market_draft_discard' : 'market_draft_request',
    targetType: 'market',
    targetId: marketId,
    payload: {
      issueId: draft.issueId,
      runId: draft.runId,
      version: body.version,
      lifecycleRevision: body.lifecycleRevision,
      reason: body.reason,
    },
    createdAt: await clockTimestamp(tx),
  });
  return true;
}

export async function currentIssueDraft(db: Reader, issueId: string) {
  const [draft] = await db
    .select()
    .from(drafts)
    .where(and(eq(drafts.issueId, issueId), ne(drafts.lifecycle, 'replaced')));
  return draft;
}

/** The last attempt of an issue that has no draft, when that attempt failed. */
export async function readFailedDraft(
  db: Reader,
  issueId: string,
): Promise<AdminIssueDetail['failedDraft']> {
  if (await currentIssueDraft(db, issueId)) return null;
  const [last] = await db
    .select({
      runId: drafts.runId,
      status: claudeRuns.status,
      failedAt: claudeRuns.finishedAt,
      retryRequestedAt: drafts.retryRequestedAt,
    })
    .from(drafts)
    .innerJoin(claudeRuns, eq(claudeRuns.id, drafts.runId))
    .where(eq(drafts.issueId, issueId))
    .orderBy(desc(claudeRuns.startedAt), desc(claudeRuns.id))
    .limit(1);
  if (!last?.failedAt) return null;
  if (last.status !== 'provider_error' && last.status !== 'invalid_response') return null;
  return {
    runId: last.runId,
    failedAt: last.failedAt.toISOString(),
    reason: last.status,
    retryRequestedAt: last.retryRequestedAt?.toISOString() ?? null,
  };
}

/**
 * 초안 다시 만들기: allow one more attempt after the failed run the admin saw. The caller has
 * checked the admin under the roles' lock, which every issue write of an admin takes first.
 */
export async function requestDraftRetry(tx: Tx, adminId: string, issueId: string, runId: string) {
  await lockIssue(tx, issueId);
  const failed = await readFailedDraft(tx, issueId);
  if (failed?.runId !== runId || failed.retryRequestedAt) return false;
  const now = await clockTimestamp(tx);
  await tx.update(drafts).set({ retryRequestedAt: now }).where(eq(drafts.runId, runId));
  await tx.insert(adminActions).values({
    adminId,
    type: 'issue_draft_retry',
    targetType: 'issue_group',
    targetId: issueId,
    payload: { runId, failure: failed.reason },
    createdAt: now,
  });
  return true;
}
