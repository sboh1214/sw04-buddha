import { Inject, Injectable } from '@nestjs/common';
import { publicUrl } from '@buddha/shared/public-http';
import {
  type Db,
  failQueuedUrgentRequest,
  lockIssue,
  readIssueQueue,
  schema,
  staleUrgentRequest,
} from '@buddha/db';
import type {
  AdminIssueDetail,
  CreateUrgentIssueBody,
  DismissIssueCandidateBody,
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
    })
    .from(requests)
    .where(
      'adminId' in scope
        ? eq(requests.adminId, scope.adminId)
        : inArray(
            requests.id,
            tx
              .select({ id: results.requestId })
              .from(results)
              .where(eq(results.issueId, scope.issueId)),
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
    const reason = row.finishedAt ? row.reason : row.expired ? 'expired' : null;
    return {
      id: row.id,
      kind: row.kind,
      createdAt: row.createdAt.toISOString(),
      reason,
      status: reason
        ? 'failed'
        : row.finishedAt
          ? 'finished'
          : row.claimedAt
            ? 'running'
            : 'queued',
      results: outcomes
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
      return { issue, candidates, requests: await history(tx, { issueId }) };
    }, reads);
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
