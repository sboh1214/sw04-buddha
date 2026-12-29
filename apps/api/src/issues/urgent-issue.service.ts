import { Inject, Injectable } from '@nestjs/common';
import { publicUrl } from '@buddha/shared/public-http';
import {
  type Db,
  failQueuedUrgentRequest,
  lockIssue,
  readFailedDraft,
  readIssueQueue,
  requestDraftRetry,
  schema,
  staleUrgentRequest,
} from '@buddha/db';
import type {
  AdminIssueDetail,
  CreateUrgentIssueBody,
  DismissIssueCandidateBody,
  RetryIssueDraftBody,
  UrgentIssueList,
  UrgentIssueRequest,
  WithoutExpectedAccount,
} from '@buddha/shared';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { AppError } from '../common/errors/app-error.js';
import { clockTimestamp } from '../infra/db/clock.js';
import { DB } from '../infra/db/db.provider.js';
import { MarketJobs } from '../jobs/market-jobs.service.js';
import { requireAdmin } from './issue-triage.service.js';

const {
  urgentIssueRequests: requests,
  urgentIssueResults: results,
  issueQuestionDismissals: dismissals,
  issueGroups,
  issueEvidence,
  issueDraftRuns,
  markets,
  collectedItems,
  adminActions,
} = schema;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
const reads = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

// Select public receipt fields explicitly. An issue's history only contains
// that issue, even if the same keyword matched several unrelated reports.
async function history(
  tx: Tx,
  scope: { adminId: string } | { issueId: string },
): Promise<UrgentIssueRequest[]> {
  const issueId = 'issueId' in scope ? scope.issueId : undefined;
  const rows = await tx
    .select({
      id: requests.id,
      kind: requests.kind,
      createdAt: requests.createdAt,
      claimedAt: requests.claimedAt,
      finishedAt: requests.finishedAt,
      reason: requests.reason,
      expired: sql<boolean>`${staleUrgentRequest}`,
      matchedIssue: issueEvidence.issueId,
      matchedTitle: collectedItems.title,
      activeDraft: markets.id,
    })
    .from(requests)
    // An archived link can become evidence on a later feed pass. Resolve by
    // exact item only, before limiting history. One membership per item and
    // one active draft per issue keep this at one row per immutable receipt.
    .leftJoin(
      issueEvidence,
      and(
        eq(issueEvidence.itemId, requests.deferredItemId),
        issueId ? eq(issueEvidence.issueId, issueId) : undefined,
      ),
    )
    .leftJoin(issueGroups, eq(issueGroups.id, issueEvidence.issueId))
    .leftJoin(collectedItems, eq(collectedItems.id, issueGroups.leadItemId))
    .leftJoin(
      issueDraftRuns,
      and(
        eq(issueDraftRuns.issueId, issueEvidence.issueId),
        eq(issueDraftRuns.lifecycle, 'active'),
      ),
    )
    .leftJoin(
      markets,
      and(eq(markets.id, issueDraftRuns.marketId), inArray(markets.status, ['draft', 'review'])),
    )
    .where(
      'adminId' in scope
        ? eq(requests.adminId, scope.adminId)
        : inArray(
            requests.id,
            tx
              .select({ id: results.requestId })
              .from(results)
              .where(eq(results.issueId, scope.issueId))
              .unionAll(
                tx
                  .select({ id: requests.id })
                  .from(issueEvidence)
                  .innerJoin(requests, eq(requests.deferredItemId, issueEvidence.itemId))
                  .where(eq(issueEvidence.issueId, scope.issueId)),
              ),
          ),
    )
    .orderBy(desc(requests.createdAt), desc(requests.id))
    .limit(10);
  if (!rows.length) return [];
  const outcomes = await tx
    .select({
      requestId: results.requestId,
      issueId: results.issueId,
      title: collectedItems.title,
      generatedMarketId: results.generatedMarketId,
      reason: results.reason,
    })
    .from(results)
    .innerJoin(issueGroups, eq(issueGroups.id, results.issueId))
    .innerJoin(collectedItems, eq(collectedItems.id, issueGroups.leadItemId))
    .where(
      and(
        inArray(
          results.requestId,
          rows.map((row) => row.id),
        ),
        issueId ? eq(results.issueId, issueId) : undefined,
      ),
    )
    .orderBy(results.issueId);
  return rows.map((row) => {
    const match =
      row.matchedIssue && row.matchedTitle
        ? {
            issueId: row.matchedIssue,
            title: row.matchedTitle,
            generatedMarketId: row.activeDraft,
            reason: row.activeDraft ? null : ('no_draft' as const),
          }
        : null;
    const reason = match ? null : row.finishedAt ? row.reason : row.expired ? 'expired' : null;
    return {
      id: row.id,
      kind: row.kind,
      createdAt: row.createdAt.toISOString(),
      reason,
      status:
        reason && reason !== 'archive_pending'
          ? 'failed'
          : row.finishedAt
            ? 'finished'
            : row.claimedAt
              ? 'running'
              : 'queued',
      results: match
        ? [match]
        : outcomes
            .filter((result) => result.requestId === row.id)
            .map(({ issueId, title, generatedMarketId, reason }) => ({
              issueId,
              title,
              generatedMarketId,
              reason,
            })),
    };
  });
}

@Injectable()
export class UrgentIssueService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly jobs: MarketJobs,
  ) {}

  async request(
    adminId: string,
    input: WithoutExpectedAccount<CreateUrgentIssueBody>,
  ): Promise<UrgentIssueRequest> {
    if (input.kind === 'link') {
      // Same non-network checks as the collector, before any storage.
      try {
        publicUrl(input.input);
      } catch {
        throw new AppError('VALIDATION_ERROR', {
          message: 'Invalid public article URL',
          details: [{ path: ['input'], message: 'use a public article link' }],
        });
      }
    }
    const request = await this.db.transaction(async (tx) => {
      await requireAdmin(tx, adminId);
      const createdAt = await clockTimestamp(tx);
      const [row] = await tx
        .insert(requests)
        .values({ ...input, adminId, createdAt })
        .returning({ id: requests.id });
      const id = row!.id;
      await tx.insert(adminActions).values({
        adminId,
        type: 'issue_urgent_request',
        targetType: 'urgent_issue_request',
        targetId: id,
        createdAt,
        payload: { requestId: id, kind: input.kind },
      });
      return { id, kind: input.kind, createdAt: createdAt.toISOString() };
    });
    // BullMQ may accept an add even though the acknowledgement is lost.
    // Only fail an unclaimed request. Its delayed job will see a terminal row.
    try {
      await this.jobs.enqueueUrgentIssue(request.id);
    } catch {
      await failQueuedUrgentRequest(this.db, request.id);
      const [row] = await this.db
        .select({ reason: requests.reason })
        .from(requests)
        .where(eq(requests.id, request.id));
      if (row?.reason === 'queue_failed')
        return { ...request, reason: 'queue_failed', status: 'failed', results: [] };
    }
    return { ...request, reason: null, status: 'queued', results: [] };
  }

  async list(adminId: string): Promise<UrgentIssueList> {
    return this.db.transaction(async (tx) => ({ requests: await history(tx, { adminId }) }), reads);
  }

  detail(issueId: string): Promise<AdminIssueDetail> {
    return this.db.transaction(async (tx) => {
      const [issue] = await readIssueQueue(tx, issueId);
      if (!issue) throw new AppError('NOT_FOUND', { message: 'Issue not found' });
      const candidates = await tx
        .select({ id: markets.id, title: markets.title })
        .from(markets)
        .where(inArray(markets.id, issue.stageReview.sameQuestionMarketIds))
        .orderBy(markets.id);
      return {
        issue,
        candidates,
        requests: await history(tx, { issueId }),
        failedDraft: await readFailedDraft(tx, issueId),
      };
    }, reads);
  }

  /** 초안 다시 만들기. The next collection of an approved article makes the attempt. */
  retryDraft(
    adminId: string,
    issueId: string,
    { runId }: WithoutExpectedAccount<RetryIssueDraftBody>,
  ): Promise<void> {
    return this.db.transaction(async (tx) => {
      await requireAdmin(tx, adminId);
      const [issue] = await tx
        .select({ id: issueGroups.id })
        .from(issueGroups)
        .where(eq(issueGroups.id, issueId));
      if (!issue) throw new AppError('NOT_FOUND', { message: 'Issue not found' });
      if (!(await requestDraftRetry(tx, adminId, issueId, runId)))
        throw new AppError('ISSUE_TRIAGE_CONFLICT', {
          message: 'The last attempt changed or a retry is already allowed',
        });
    });
  }

  dismiss(
    adminId: string,
    issueId: string,
    body: WithoutExpectedAccount<DismissIssueCandidateBody>,
  ): Promise<void> {
    return this.db.transaction(async (tx) => {
      await requireAdmin(tx, adminId);
      await lockIssue(tx, issueId);
      const [issue] = await readIssueQueue(tx, issueId);
      if (!issue) throw new AppError('NOT_FOUND', { message: 'Issue not found' });
      const { expectedReports, marketId, reason } = body;
      if (
        issue.reports !== expectedReports ||
        !issue.stageReview.sameQuestionMarketIds.includes(marketId)
      )
        throw new AppError('ISSUE_TRIAGE_CONFLICT', {
          message: 'Review the current evidence and market',
        });
      const createdAt = await clockTimestamp(tx);
      // A live title match may have appeared on a read since the last intake.
      // Keep it in the audit history before recording the decision.
      await tx
        .insert(schema.issueQuestionCandidates)
        .values({ issueId, marketId, basis: 'title', createdAt })
        .onConflictDoNothing();
      await tx.insert(dismissals).values({ issueId, marketId, reason, adminId, createdAt });
      await tx.insert(adminActions).values({
        adminId,
        type: 'issue_question_dismiss',
        targetType: 'issue_group',
        targetId: issueId,
        createdAt,
        payload: { issueId, marketId, reason, reports: expectedReports },
      });
    });
  }
}
