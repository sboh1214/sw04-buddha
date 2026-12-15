import type { SemanticInput, SemanticReview } from '@buddha/shared';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { draftForMarket, inactiveDraft } from './issue-drafts.js';
import { latestAdminRevocation } from './role-boundary.js';
import {
  adminActions,
  approvalRequests,
  claudeRuns,
  marketSemanticReviews as reviews,
  markets,
  profiles,
} from './schema/index.js';
import { clockTimestamp, lockAdminRoles, lockMarket } from './tx-helpers.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Reader = Pick<Db, 'select'>;
type Version = { id: string; contentVersion: number };

// A manual dispatch that never reached the worker cannot authorize a later
// delivery forever. Once admitted, the spend reservation survives any timeout.
// A dispatch admitted just before its deadline still has a full response window.
const fresh = sql<boolean>`coalesce(${claudeRuns.startedAt}, ${reviews.requestedAt}) > clock_timestamp() - interval '15 minutes'`;
const receipt = {
  runId: reviews.runId,
  marketId: reviews.marketId,
  contentVersion: reviews.contentVersion,
  status: claudeRuns.status,
  warnings: claudeRuns.semanticWarnings,
  fresh,
};

function reviewed(row: { status: string | null; warnings: unknown }) {
  return row.status === 'succeeded' && Array.isArray(row.warnings);
}

/** For the detail, bulk preview and the final locked approval. No model access.
 * A failed or stale attempt must never hide a successful finding. */
export async function readSemanticReviews(db: Reader, versions: readonly Version[]) {
  const results = new Map<string, SemanticReview>();
  if (!versions.length) return results;
  const expected = new Map(versions.map((version) => [version.id, version.contentVersion]));
  const rows = await db
    .select({
      ...receipt,
      marketStatus: markets.status,
      requestId: reviews.requestId,
      approvalStatus: approvalRequests.status,
      role: profiles.role,
      closedAt: profiles.closedAt,
      revoked: sql<boolean>`exists(select 1 from ${adminActions}
        where ${adminActions.type} = 'admin_revoke' and ${adminActions.targetType} = 'user'
          and ${adminActions.targetId} = ${reviews.requestedBy}
          and ${adminActions.createdAt} >= ${reviews.requestedAt})`,
    })
    .from(reviews)
    .innerJoin(markets, eq(markets.id, reviews.marketId))
    .leftJoin(approvalRequests, eq(approvalRequests.id, reviews.requestId))
    .leftJoin(profiles, eq(profiles.userId, reviews.requestedBy))
    .leftJoin(claudeRuns, eq(claudeRuns.id, reviews.runId))
    .where(
      and(
        inArray(reviews.marketId, [...expected.keys()]),
        eq(reviews.contentVersion, markets.contentVersion),
      ),
    )
    .orderBy(desc(reviews.requestedAt), desc(reviews.runId));
  const byMarket = new Map<string, typeof rows>();
  for (const row of rows) {
    if (row.contentVersion !== expected.get(row.marketId)) continue;
    const group = byMarket.get(row.marketId) ?? [];
    group.push(row);
    byMarket.set(row.marketId, group);
  }
  for (const [id, group] of byMarket) {
    const latest = group[0]!;
    const completed = group.filter(reviewed);
    const running = group.find((item) => item.status === 'running' && item.fresh);
    // Unadmitted requests bind to a specific draft or approval. Admission and
    // success bind to the content version even if its workflow advances.
    const queued =
      !running &&
      !completed.length &&
      latest.status === null &&
      latest.fresh &&
      latest.role === 'admin' &&
      !latest.revoked &&
      latest.closedAt === null &&
      (latest.requestId === null
        ? latest.marketStatus === 'draft'
        : latest.marketStatus === 'review' && latest.approvalStatus === 'pending');
    // Preserve the newest receipt that actually reported each warning. Never
    // attribute an old warning to a clean retry or let it hide a running retry.
    const origins = new Map<SemanticReview['warnings'][number], string>();
    for (const item of completed) {
      for (const check of item.warnings!) if (!origins.has(check)) origins.set(check, item.runId);
    }
    results.set(id, {
      runId: (running ?? completed[0] ?? latest).runId,
      status: running || queued ? 'pending' : completed.length ? 'reviewed' : 'unavailable',
      warnings: [...origins.keys()],
      ...(queued && { requeueable: true as const }),
      ...((completed.length > 1 || (running && completed.length)) && {
        origins: [...origins].map(([check, runId]) => ({ check, runId })),
      }),
    });
  }
  return results;
}

async function currentInput(
  tx: Tx,
  adminId: string,
  marketId: string,
  version: number,
  requestId: string | null,
): Promise<SemanticInput | null> {
  await lockAdminRoles(tx, 'shared');
  const [actor] = await tx
    .select({ id: profiles.userId })
    .from(profiles)
    .where(
      and(eq(profiles.userId, adminId), eq(profiles.role, 'admin'), isNull(profiles.closedAt)),
    );
  if (!actor) return null;
  if (inactiveDraft(await draftForMarket(tx, marketId))) return null;
  const [row] = await tx
    .select({
      title: markets.title,
      yesCondition: markets.yesCondition,
      noCondition: markets.noCondition,
      closeAt: markets.closeAt,
      eventDeadline: markets.eventDeadline,
      scheduledAnnouncementAt: markets.scheduledAnnouncementAt,
      scheduledJudgementAt: markets.scheduledJudgementAt,
      judgementTimeZone: markets.judgementTimeZone,
    })
    .from(markets)
    .where(
      and(
        eq(markets.id, marketId),
        eq(markets.contentVersion, version),
        eq(markets.status, requestId ? 'review' : 'draft'),
      ),
    );
  if (!row || !row.title.trim() || !row.yesCondition.trim() || !row.noCondition.trim()) return null;
  if (requestId) {
    const [pending] = await tx
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.id, requestId),
          eq(approvalRequests.kind, 'market_review'),
          eq(approvalRequests.targetType, 'market'),
          eq(approvalRequests.targetId, marketId),
          eq(approvalRequests.status, 'pending'),
        ),
      );
    if (!pending) return null;
  }
  return {
    ...row,
    closeAt: row.closeAt.toISOString(),
    eventDeadline: row.eventDeadline?.toISOString() ?? null,
    scheduledAnnouncementAt: row.scheduledAnnouncementAt?.toISOString() ?? null,
    scheduledJudgementAt: row.scheduledJudgementAt?.toISOString() ?? null,
  };
}

function requestsFor(tx: Tx, marketId: string, version: number) {
  return tx
    .select({
      ...receipt,
      requestId: reviews.requestId,
      requestedBy: reviews.requestedBy,
      requestedAt: reviews.requestedAt,
    })
    .from(reviews)
    .leftJoin(claudeRuns, eq(claudeRuns.id, reviews.runId))
    .where(and(eq(reviews.marketId, marketId), eq(reviews.contentVersion, version)))
    .orderBy(desc(reviews.requestedAt), desc(reviews.runId));
}

/** Caller verified the explicit vetting flag. Only a dispatch with no receipt
 * can be retried with its original ID. Never roll a clean answer to erase a warning. */
export async function requestSemanticReview(
  tx: Tx,
  adminId: string,
  marketId: string,
  version: number,
  requestId: string | null,
  retryRunId?: string,
) {
  await lockMarket(tx, marketId);
  if (!(await currentInput(tx, adminId, marketId, version, requestId))) return null;
  const prior = await requestsFor(tx, marketId, version);
  if (prior.some(reviewed)) return null;
  const latest = prior[0];
  // A stale retry must not fall through to a second paid run, including
  // when the first receipt arrived while the admin was reading the dialog.
  if (retryRunId !== undefined) {
    if (
      latest?.runId !== retryRunId ||
      latest.requestId !== requestId ||
      !(await loadSemanticInput(tx, retryRunId))
    )
      return null;
    return { runId: retryRunId, requeued: true };
  }
  if (latest?.status === 'running' && latest.fresh) return null;
  if (
    latest?.status === null &&
    latest.fresh &&
    latest.requestId === requestId &&
    latest.requestedBy === adminId
  ) {
    const revoked = await latestAdminRevocation(tx, adminId);
    if (!revoked || revoked < latest.requestedAt) return { runId: latest.runId, requeued: true };
  }
  const now = await clockTimestamp(tx);
  const requestedAt =
    latest && latest.requestedAt >= now ? new Date(latest.requestedAt.getTime() + 1) : now;
  const [created] = await tx
    .insert(reviews)
    .values({ marketId, contentVersion: version, requestId, requestedBy: adminId, requestedAt })
    .returning({ runId: reviews.runId });
  return { runId: created!.runId, requeued: false };
}

/** Called only by the worker within the short budget transaction. */
export async function loadSemanticInput(tx: Tx, runId: string): Promise<SemanticInput | null> {
  const [task] = await tx.select().from(reviews).where(eq(reviews.runId, runId));
  if (!task) return null;
  await lockMarket(tx, task.marketId);
  const prior = await requestsFor(tx, task.marketId, task.contentVersion);
  if (
    prior[0]?.runId !== runId ||
    !prior[0].fresh ||
    prior[0].status !== null ||
    prior.some(reviewed)
  )
    return null;
  const input = await currentInput(
    tx,
    task.requestedBy,
    task.marketId,
    task.contentVersion,
    task.requestId,
  );
  if (!input) return null;
  const revoked = await latestAdminRevocation(tx, task.requestedBy);
  if (revoked && revoked >= task.requestedAt) return null;
  // The role lock may itself have queued behind a change.
  const now = await clockTimestamp(tx);
  return now.getTime() - task.requestedAt.getTime() < 15 * 60_000 ? input : null;
}

// Serialize publication of a warning with the approving transaction. The HTTP
// request itself runs after admission and before this lock, without holding a DB connection.
export async function lockSemanticSettlement(tx: Tx, runId: string) {
  const [task] = await tx
    .select({ marketId: reviews.marketId })
    .from(reviews)
    .where(eq(reviews.runId, runId));
  if (task) await lockMarket(tx, task.marketId);
}
