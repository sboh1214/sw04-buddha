import { Inject, Injectable } from '@nestjs/common';
import {
  lockAdminRoles,
  lockIssue,
  readCollectionSources,
  readIssuePage,
  readIssueQueue,
  recordIssueStage,
  schema,
  type Db,
} from '@buddha/db';
import {
  feedUrlAllowed,
  issuePageEvidence,
  type AdminIssueQueue,
  type FeedReview,
  type SetFeedApprovalBody,
  type SetIssueStageBody,
  type WithoutExpectedAccount,
} from '@buddha/shared';
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { AppError } from '../common/errors/app-error.js';
import { clockTimestamp } from '../infra/db/clock.js';
import { DB } from '../infra/db/db.provider.js';

const {
  adminActions,
  allowedSources: sources,
  issueGroups,
  profiles,
  sourceArticleApprovals: approvals,
} = schema;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export async function requireAdmin(tx: Tx, adminId: string): Promise<void> {
  await lockAdminRoles(tx, 'shared');
  const [actor] = await tx
    .select({ id: profiles.userId })
    .from(profiles)
    .where(
      and(eq(profiles.userId, adminId), eq(profiles.role, 'admin'), isNull(profiles.closedAt)),
    );
  if (!actor) throw new AppError('FORBIDDEN', { message: 'Admin only' });
}

// Use exactly the collector's enabled, usable sources. Cleartext collection
// addresses never qualify for the separate permission to share article text.
async function reviewableSources(tx: Tx) {
  return (await readCollectionSources(tx)).filter((source) => /^https:\/\//i.test(source.feedUrl));
}

async function readFeeds(tx: Tx): Promise<FeedReview[]> {
  const eligible = await reviewableSources(tx);
  const rows = await tx
    .select({
      id: sources.id,
      name: sources.name,
      domain: sources.domain,
      feedUrl: sources.feedUrl,
      updatedAt: sources.updatedAt,
      approvalId: approvals.id,
    })
    .from(sources)
    .leftJoin(
      approvals,
      and(
        eq(approvals.sourceId, sources.id),
        eq(approvals.sourceUpdatedAt, sources.updatedAt),
        eq(approvals.feedUrl, sources.feedUrl),
      ),
    )
    // A category can stop being usable without editing the approved source.
    // Keep that approval revocable even if no feed can currently be approved.
    .where(
      or(
        isNotNull(approvals.id),
        inArray(
          sources.id,
          eligible.map((source) => source.id),
        ),
      ),
    )
    .orderBy(asc(sources.id));
  return rows.map(({ updatedAt, domain, feedUrl, ...row }) => ({
    ...row,
    feedUrl: feedUrl && feedUrlAllowed(feedUrl, domain) ? feedUrl : '',
    updatedAt: updatedAt.toISOString(),
  }));
}

@Injectable()
export class IssueTriageService {
  constructor(@Inject(DB) private readonly db: Db) {}

  list(offset: number): Promise<AdminIssueQueue> {
    return this.db.transaction(
      async (tx) => ({ ...(await readIssuePage(tx, offset)), feeds: await readFeeds(tx) }),
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  promote(
    adminId: string,
    issueId: string,
    expectedReports: number,
    reason: string,
  ): Promise<void> {
    return this.db.transaction(async (tx) => {
      await requireAdmin(tx, adminId);
      // The evidence writer takes this lock too. Recompute after any concurrent
      // report or promotion has committed, without mutating the group.
      await lockIssue(tx, issueId);
      const [issue] = await readIssueQueue(tx, issueId);
      if (!issue) throw new AppError('NOT_FOUND', { message: 'Issue not found' });
      // Evidence is append-only. The full report count also detects a new copy
      // that left the issue at grade 4 and displaced a previously reviewed item.
      if (
        issue.reports !== expectedReports ||
        issue.grade !== 4 ||
        issue.eligible ||
        issue.promoted
      ) {
        throw new AppError('ISSUE_TRIAGE_CONFLICT', { message: 'This issue cannot be promoted' });
      }
      const [group] = await tx
        .select({ leadItemId: issueGroups.leadItemId })
        .from(issueGroups)
        .where(eq(issueGroups.id, issueId));
      const reviewed = issuePageEvidence(issue.evidence, group!.leadItemId);
      const createdAt = await clockTimestamp(tx);
      await tx.insert(schema.issuePromotions).values({ issueId, adminId, reason, createdAt });
      await tx.insert(adminActions).values({
        adminId,
        type: 'issue_promote',
        targetType: 'issue_group',
        targetId: issueId,
        createdAt,
        payload: {
          issueId,
          grade: issue.grade,
          reports: issue.reports,
          itemIds: reviewed.map((item) => item.id),
          reason,
        },
      });
    });
  }

  setStage(
    adminId: string,
    issueId: string,
    body: WithoutExpectedAccount<SetIssueStageBody>,
  ): Promise<void> {
    return this.db.transaction(async (tx) => {
      await requireAdmin(tx, adminId);
      // Evidence and decisions are append-only. Read both after the issue lock
      // so a concurrent report or a second reviewer invalidates this decision.
      await lockIssue(tx, issueId);
      const [issue] = await readIssueQueue(tx, issueId);
      if (!issue) throw new AppError('NOT_FOUND', { message: 'Issue not found' });
      if (
        issue.reports !== body.expectedReports ||
        issue.stageReview.decisionId !== body.expectedDecisionId
      ) {
        throw new AppError('ISSUE_TRIAGE_CONFLICT', {
          message: 'The issue evidence or stage decision has changed',
        });
      }
      await recordIssueStage(tx, adminId, issueId, body);
    });
  }

  setFeedApproval(
    adminId: string,
    sourceId: number,
    fields: WithoutExpectedAccount<SetFeedApprovalBody>,
  ): Promise<void> {
    return this.db.transaction(async (tx) => {
      await requireAdmin(tx, adminId);
      // Source edits and both permission changes serialize on the same row.
      // An intervening revoke and reapproval leave a different approval UUID.
      const [source] = await tx
        .select({ feedUrl: sources.feedUrl, updatedAt: sources.updatedAt })
        .from(sources)
        .where(eq(sources.id, sourceId))
        .for('update');
      if (!source) throw new AppError('NOT_FOUND', { message: 'Source not found' });
      const [current] = await tx
        .select({ id: approvals.id })
        .from(approvals)
        .where(eq(approvals.sourceId, sourceId));
      if (
        source.updatedAt.getTime() !== Date.parse(fields.expectedUpdatedAt) ||
        (current?.id ?? null) !== fields.expectedApprovalId
      ) {
        throw new AppError('ISSUE_TRIAGE_CONFLICT', {
          message: 'The source or its approval has changed',
        });
      }

      const { approved, reason } = fields;
      if (approved) {
        const eligible = (await reviewableSources(tx)).some(
          (feed) => feed.id === sourceId && feed.feedUrl === source.feedUrl,
        );
        if (!eligible)
          throw new AppError('ISSUE_TRIAGE_CONFLICT', { message: 'Feed is not eligible' });
      }
      if (approved === Boolean(current)) return;
      const createdAt = await clockTimestamp(tx);
      let approvalId: string;
      if (current) {
        approvalId = current.id;
        await tx.delete(approvals).where(eq(approvals.id, approvalId));
        // A tab opened before the first grant also saw a null approval ID.
        // Require it to reload and vet again after this revocation.
        await tx
          .update(sources)
          .set({
            updatedBy: adminId,
            updatedAt: sql`greatest(clock_timestamp(), ${sources.updatedAt} + interval '1 millisecond')`,
          })
          .where(eq(sources.id, sourceId));
      } else {
        const [inserted] = await tx
          .insert(approvals)
          .values({
            sourceId,
            sourceUpdatedAt: source.updatedAt,
            feedUrl: source.feedUrl!,
            approvedBy: adminId,
            reason,
            createdAt,
          })
          .returning({ id: approvals.id });
        approvalId = inserted!.id;
      }
      await tx.insert(adminActions).values({
        adminId,
        type: approved ? 'source_article_approve' : 'source_article_revoke',
        targetType: 'allowed_source',
        targetId: String(sourceId),
        createdAt,
        payload: {
          sourceId,
          sourceUpdatedAt: source.updatedAt.toISOString(),
          approvalId,
          vetted: fields.vetted,
          reason,
        },
      });
    });
  }
}
