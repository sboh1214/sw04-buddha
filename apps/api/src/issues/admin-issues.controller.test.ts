import { randomUUID } from 'node:crypto';
import { lockAdminRoles, lockIssue, rememberMatchingQuestions, schema, type Db } from '@buddha/db';
import { completeOnboarding, createCategory, createMarket } from '@buddha/db/test';
import {
  ISSUE_PAGE_SIZE,
  ISSUE_EVIDENCE_LIMIT,
  adminIssueQueueSchema,
  urgentIssueRequestSchema,
  urgentIssueListSchema,
  adminIssueDetailSchema,
  type FeedReview,
  type SetIssueStageBody,
  type WithoutExpectedAccount,
} from '@buddha/shared';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MarketJobs } from '../jobs/market-jobs.service.js';
import { AdminGuard } from '../auth/admin.guard.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { generatedDraftFixture } from '../test/generated-draft.js';
import { hasTestInfra } from '../test/setup-env.js';
import { waitForLockWaiter } from '../test/wait.js';

const {
  profiles,
  adminActions,
  allowedSources: sources,
  sourceArticleApprovals: approvals,
  collectedItems,
  issueGroups,
  issueEvidence,
  issuePromotions,
  issueStageDecisions,
} = schema;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
const path = '/api/v1/admin/issues';
const origin = 'http://localhost:3000';
const reason = '원문 이용 범위를 확인했습니다.';
const stageDecision: WithoutExpectedAccount<SetIssueStageBody> = {
  expectedReports: 1,
  expectedDecisionId: null,
  stage: 'considering',
  resultKnown: false,
  reason: '추가 논의가 예정되어 있습니다.',
};

describe.skipIf(!hasTestInfra)('admin issue triage, stage reviews and feed permissions', () => {
  let t: TestApp;
  let actor: TestUser;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  async function grant(user: TestUser) {
    await t.db.update(profiles).set({ role: 'admin' }).where(eq(profiles.userId, user.id));
    await t.app.get(AdminGuard).invalidate(user.id);
  }
  beforeEach(async () => {
    await t.reset();
    actor = await signUpTestUser(t);
    await grant(actor);
    await completeOnboarding(t.db, { userId: actor.id });
  });

  function send(
    method: 'GET' | 'POST' | 'PUT',
    suffix = '',
    body?: object,
    user = actor,
    from = origin,
  ) {
    return t.app.inject({
      method,
      url: path + suffix,
      headers: { origin: from, cookie: user.cookie },
      ...(body ? { payload: { expectedAccountId: user.id, ...body } } : {}),
    });
  }
  async function list(offset?: number) {
    const res = await send('GET', offset === undefined ? '' : '?offset=' + String(offset));
    expect(res.statusCode, res.body).toBe(200);
    const data = res.json<{ data: unknown }>().data;
    const parsed = adminIssueQueueSchema.parse(data);
    expect(data).toEqual(parsed);
    return parsed;
  }
  function promote(id: string, expectedReports = 1) {
    return send('POST', '/' + id + '/promote', { expectedReports, reason: '  ' + reason + '  ' });
  }
  function decision(feed: FeedReview, approved: boolean) {
    return {
      expectedUpdatedAt: feed.updatedAt,
      expectedApprovalId: feed.approvalId,
      approved,
      vetted: approved,
      reason,
    };
  }
  function set(feed: FeedReview, approved: boolean) {
    return send('PUT', '/feeds/' + String(feed.id), decision(feed, approved));
  }
  function audit() {
    return t.db
      .select()
      .from(adminActions)
      .where(
        inArray(adminActions.type, [
          'issue_promote',
          'issue_stage_set',
          'issue_question_dismiss',
          'issue_draft_retry',
          'issue_urgent_request',
          'source_article_approve',
          'source_article_revoke',
        ]),
      );
  }

  async function source(
    domain = 'news.example',
    enabled = true,
    feedUrl = 'https://' + domain + '/rss',
  ) {
    const [row] = await t.db
      .insert(sources)
      .values({
        name: domain,
        kind: 'official',
        domain,
        feedUrl,
        enabled,
        expectedIntervalMinutes: 60,
      })
      .returning();
    return {
      id: row!.id,
      name: domain,
      feedUrl,
      updatedAt: row!.updatedAt.toISOString(),
      approvalId: null,
    };
  }
  async function article(domain: string, hash: string, title = '발표 일정 확정') {
    const feed = await source(domain);
    const url = 'https://' + domain + '/article';
    const [item] = await t.db
      .insert(collectedItems)
      .values({
        sourceId: feed.id,
        sourceName: feed.name,
        sourceKind: 'official',
        title,
        excerpt: '검토 목록에 포함하지 않는 내용',
        publishedAt: new Date(),
        canonicalUrl: url,
        url,
        fingerprint: hash.repeat(64),
        titleFingerprint: hash.repeat(64),
      })
      .returning();
    return item!;
  }
  async function issue(title?: string) {
    const lead = await article('first.example', 'a', title);
    const [group] = await t.db.insert(issueGroups).values({ leadItemId: lead.id }).returning();
    await t.db
      .insert(issueEvidence)
      .values({ issueId: group!.id, itemId: lead.id, classification: 'skipped_unapproved' });
    return { id: group!.id, lead };
  }

  async function reports(count: number) {
    const feed = await source();
    const start = Date.parse('2026-11-19T00:00:00Z');
    const items = await t.db
      .insert(collectedItems)
      .values(
        Array.from({ length: count }, (_, i) => {
          const url = 'https://news.example/article/' + String(i);
          const time = new Date(start + i * 60_000);
          return {
            sourceId: feed.id,
            sourceName: feed.name,
            sourceKind: 'official' as const,
            title: '소식 ' + String(i),
            excerpt: '요약',
            url,
            canonicalUrl: url,
            fingerprint: i.toString(16).padStart(64, '0'),
            titleFingerprint: i.toString(16).padStart(64, '0'),
            publishedAt: time,
            collectedAt: time,
          };
        }),
      )
      .returning();
    return items.sort((a, b) => a.collectedAt.getTime() - b.collectedAt.getTime());
  }

  // Commit the competing change only after the API has reached its lock.
  async function afterChange(
    change: (tx: Tx) => Promise<void>,
    request: () => ReturnType<typeof send>,
  ) {
    const observer = await t.db.$client.connect();
    let pending!: ReturnType<typeof send>;
    try {
      await t.db.transaction(async (tx) => {
        await change(tx);
        pending = request();
        await waitForLockWaiter(observer, 'admin issue write');
      });
      return await pending;
    } finally {
      observer.release();
    }
  }

  it('keeps urgent text out of receipts, queue payloads and audits and lists only the requester’s jobs', async () => {
    const input = '지역 물가 통계';
    const queue = vi.spyOn(t.app.get(MarketJobs), 'enqueueUrgentIssue').mockResolvedValue();
    const reply = await send('POST', '/urgent', { kind: 'keyword', input });
    expect(reply.statusCode, reply.body).toBe(202);
    const receipt = urgentIssueRequestSchema.parse(reply.json<{ data: unknown }>().data);
    expect(queue.mock.calls).toEqual([[receipt.id]]);
    expect(receipt).toMatchObject({ status: 'queued', results: [], reason: null });
    const entries = await audit();
    expect(entries).toMatchObject([
      { type: 'issue_urgent_request', adminId: actor.id, targetId: receipt.id },
    ]);
    const own = await send('GET', '/urgent');
    expect(urgentIssueListSchema.parse(own.json<{ data: unknown }>().data).requests).toEqual([
      receipt,
    ]);
    expect(JSON.stringify([entries, reply.body, own.body])).not.toContain(input);
    const other = await signUpTestUser(t);
    await completeOnboarding(t.db, { userId: other.id });
    expect((await send('GET', '/urgent', undefined, other)).statusCode).toBe(403);
    await grant(other);
    expect(
      urgentIssueListSchema.parse(
        (await send('GET', '/urgent', undefined, other)).json<{ data: unknown }>().data,
      ).requests,
    ).toEqual([]);
  });

  it('rejects credentials and stale accounts before enqueue, then clears input when enqueue fails', async () => {
    const queue = vi
      .spyOn(t.app.get(MarketJobs), 'enqueueUrgentIssue')
      .mockRejectedValue(new Error('queue offline'));
    const input = 'https://news.example/article';
    for (const body of [
      { kind: 'keyword', input: '010-1234-5678' },
      { kind: 'link', input: input + '?apiKey=example' },
      { kind: 'link', input: input + '?signature=example' },
      { kind: 'link', input: input + ';jsessionid=example' },
      { kind: 'link', input: input + '?auth=example' },
      { kind: 'link', input: 'http://localhost/index.html' },
      { kind: 'link', input, expectedAccountId: 'other-account' },
      { kind: 'link', input, approved: true },
    ])
      expect((await send('POST', '/urgent', body)).statusCode).toBeGreaterThanOrEqual(400);
    expect(queue).not.toHaveBeenCalled();
    expect(await audit()).toEqual([]);
    const res = await send('POST', '/urgent', { kind: 'link', input });
    expect(res.statusCode).toBe(202);
    expect(res.json<{ data: unknown }>().data).toMatchObject({
      status: 'failed',
      reason: 'queue_failed',
    });
    expect(await t.db.select().from(schema.urgentIssueRequests)).toMatchObject([
      { input: null, claimedAt: null, reason: 'queue_failed' },
    ]);
    expect(res.body).not.toContain(input);
  });

  async function receipts(issueId?: string) {
    const response = await send('GET', issueId ? '/' + issueId : '/urgent');
    expect(response.statusCode, response.body).toBe(200);
    const data = response.json<{ data: unknown }>().data;
    const parsed = issueId ? adminIssueDetailSchema.parse(data) : urgentIssueListSchema.parse(data);
    // Receipt fields must not expose the archive id, input or other internal columns.
    expect(data).toEqual(parsed);
    return parsed.requests;
  }

  it('follows the exact archived item into its issue and current draft without rewriting the receipt', async () => {
    const archived = await article('archive.example', 'b', '관련 기관 일정');
    const [request] = await t.db
      .insert(schema.urgentIssueRequests)
      .values({
        kind: 'link',
        adminId: actor.id,
        claimedAt: new Date(),
        finishedAt: new Date(),
        deferredItemId: archived.id,
        reason: 'archive_pending',
      })
      .returning();
    // Another item with the very same title must not make this a match.
    const duplicate = await article('second.example', 'c', archived.title);
    const [other] = await t.db.insert(issueGroups).values({ leadItemId: duplicate.id }).returning();
    await t.db.insert(issueEvidence).values({
      issueId: other!.id,
      itemId: duplicate.id,
      classification: 'skipped_unapproved',
    });
    const pending = await receipts();
    expect(pending).toMatchObject([
      {
        id: request!.id,
        kind: 'link',
        status: 'finished',
        reason: 'archive_pending',
        results: [],
      },
    ]);
    expect(JSON.stringify(pending)).not.toContain(archived.id);
    expect(await receipts(other!.id)).toEqual([]);

    const category = await createCategory(t.db);
    const draft = await generatedDraftFixture(
      t.db,
      actor.id,
      category.id,
      Date.now() + 7 * 86_400_000,
    );
    expect(await receipts(draft.issueId)).toEqual([]);
    // The scheduled feed pass adds the archived item to a group with a different lead.
    await t.db.insert(issueEvidence).values({
      issueId: draft.issueId,
      itemId: archived.id,
      classification: 'skipped_unapproved',
    });
    const matched = {
      issueId: draft.issueId,
      title: draft.evidence[0]!.title,
      generatedMarketId: draft.id,
      reason: null,
    };
    const visible = [{ ...pending[0]!, status: 'finished', reason: null, results: [matched] }];
    expect(await receipts()).toEqual(visible);
    expect(await receipts(draft.issueId)).toEqual(visible);
    expect(await receipts(other!.id)).toEqual([]);
    expect((await list()).issues.find((row) => row.id === draft.issueId)?.urgent).toBe(true);

    await t.db
      .update(schema.issueDraftRuns)
      .set({ lifecycle: 'discarded' })
      .where(eq(schema.issueDraftRuns.runId, draft.runId));
    const inactive = [
      {
        ...visible[0]!,
        results: [{ ...matched, generatedMarketId: null, reason: 'no_draft' }],
      },
    ];
    expect(await receipts()).toEqual(inactive);
    expect(await receipts(draft.issueId)).toEqual(inactive);
    expect(await t.db.select().from(schema.urgentIssueRequests)).toEqual([request]);
    expect(await t.db.select().from(schema.urgentIssueResults)).toEqual([]);
  });

  it('keeps partial matches on a failed collection and scopes each detail to its own result', async () => {
    const { id, lead } = await issue();
    const other = await article('other.example', 'b', '다른 회의 일정');
    const [group] = await t.db.insert(issueGroups).values({ leadItemId: other.id }).returning();
    await t.db.insert(issueEvidence).values({
      issueId: group!.id,
      itemId: other.id,
      classification: 'skipped_unapproved',
    });
    const [request] = await t.db
      .insert(schema.urgentIssueRequests)
      .values({
        kind: 'keyword',
        adminId: actor.id,
        claimedAt: new Date(),
        finishedAt: new Date(),
        reason: 'collection_failed',
      })
      .returning();
    const market = await createMarket(t.db, { status: 'draft' });
    await t.db.insert(schema.urgentIssueResults).values([
      { requestId: request!.id, issueId: id, generatedMarketId: market.id },
      { requestId: request!.id, issueId: group!.id, reason: 'no_draft' },
    ]);
    const summary = { id: request!.id, status: 'failed', reason: 'collection_failed' };
    const matches = [
      { issueId: id, title: lead.title, generatedMarketId: market.id, reason: null },
      { issueId: group!.id, title: other.title, generatedMarketId: null, reason: 'no_draft' },
    ];
    const recent = await receipts();
    expect(recent).toMatchObject([summary]);
    expect(recent[0]!.results).toEqual(expect.arrayContaining(matches));
    expect(recent[0]!.results).toHaveLength(2);
    for (const match of matches) {
      expect(await receipts(match.issueId)).toMatchObject([{ ...summary, results: [match] }]);
    }
  });

  it('keeps the results and draft link on issue detail after the operator input is cleared', async () => {
    const { id, lead } = await issue();
    const market = await createMarket(t.db, { status: 'draft' });
    const [request] = await t.db
      .insert(schema.urgentIssueRequests)
      .values({
        kind: 'keyword',
        adminId: actor.id,
        claimedAt: new Date(),
        finishedAt: new Date(),
      })
      .returning();
    await t.db
      .insert(schema.urgentIssueResults)
      .values({ requestId: request!.id, issueId: id, generatedMarketId: market.id });
    const res = await send('GET', '/' + id);
    expect(res.statusCode, res.body).toBe(200);
    expect(adminIssueDetailSchema.parse(res.json<{ data: unknown }>().data)).toMatchObject({
      issue: { id, urgent: true, grade: 4 },
      candidates: [],
      requests: [
        {
          status: 'finished',
          results: [{ issueId: id, title: lead.title, generatedMarketId: market.id, reason: null }],
        },
      ],
    });
    expect(res.body).not.toContain(lead.excerpt);
    expect((await send('GET', '/' + randomUUID())).statusCode).toBe(404);
  });

  it('dismisses only the reviewed match, even after another identical headline arrives', async () => {
    const { id, lead } = await issue('이번 회의에서 기준금리가 바뀔까?');
    const first = await createMarket(t.db, { title: lead.title });
    const other = await createMarket(t.db, { title: '다음 회의 일정은 언제일까?' });
    const match = (marketId?: string) =>
      t.db.transaction(async (tx) => {
        await lockIssue(tx, id);
        return rememberMatchingQuestions(tx, id, lead, marketId);
      });
    expect(await match(other.id)).toBe(true);
    const detail = async () =>
      adminIssueDetailSchema.parse((await send('GET', '/' + id)).json<{ data: unknown }>().data);
    expect((await detail()).candidates).toHaveLength(2);
    const dismiss = (marketId: string, expectedReports = 1, why = reason) =>
      send('POST', '/' + id + '/dismiss', { marketId, expectedReports, reason: why });
    expect((await dismiss(first.id, 1, ' ')).statusCode).toBe(400);
    expect((await dismiss(first.id, 2)).statusCode).toBe(409);
    expect((await dismiss(randomUUID())).statusCode).toBe(409);
    const writes = await Promise.all([dismiss(first.id), dismiss(first.id)]);
    expect(writes.map((r) => r.statusCode).sort()).toEqual([204, 409]);
    expect(await match()).toBe(false);
    expect((await detail()).candidates).toEqual([{ id: other.id, title: other.title }]);
    expect((await dismiss(other.id)).statusCode).toBe(204);
    expect(await match(other.id)).toBe(false);
    expect((await detail()).issue.stageReview.sameQuestionMarketIds).toEqual([]);
    expect(await t.db.select().from(schema.issueQuestionCandidates)).toHaveLength(2);
    expect(await audit()).toHaveLength(2);
    expect(await t.db.select().from(schema.issueQuestionDismissals)).toMatchObject([
      { reason },
      { reason },
    ]);
  });

  it('dismisses a live headline match first discovered by a read without modifying GET state', async () => {
    const { id, lead } = await issue('도시철도 개통예정일이 변경될까?');
    const market = await createMarket(t.db, { title: lead.title });
    const detail = async () =>
      adminIssueDetailSchema.parse((await send('GET', '/' + id)).json<{ data: unknown }>().data);
    expect((await detail()).candidates).toEqual([{ id: market.id, title: market.title }]);
    expect(await t.db.select().from(schema.issueQuestionCandidates)).toEqual([]);
    const response = await send('POST', '/' + id + '/dismiss', {
      marketId: market.id,
      expectedReports: 1,
      reason,
    });
    expect(response.statusCode, response.body).toBe(204);
    expect((await detail()).candidates).toEqual([]);
    expect((await list()).issues[0]!.stageReview.sameQuestionMarketIds).toEqual([]);
    expect(await t.db.select().from(schema.issueQuestionCandidates)).toMatchObject([
      { issueId: id, marketId: market.id, basis: 'title' },
    ]);
    expect(await t.db.select().from(schema.issueQuestionDismissals)).toMatchObject([
      { issueId: id, marketId: market.id, adminId: actor.id, reason },
    ]);
  });

  it('allows one more draft after the failed attempt the admin saw, and only one', async () => {
    const category = await createCategory(t.db);
    const { id, lead } = await issue();
    const failed = async (minutesAgo: number, status: 'provider_error' | 'invalid_response') => {
      const at = new Date(Date.now() - minutesAgo * 60_000);
      const answered = status === 'invalid_response';
      const [run] = await t.db
        .insert(schema.claudeRuns)
        .values({
          id: randomUUID(),
          kind: 'draft',
          trigger: 'scheduled',
          model: 'claude-opus-5-5',
          status,
          failure: answered ? null : 'server',
          promptVersion: 'draft-v3',
          fake: true,
          reservedUsdE7: 100n,
          costUsdE7: answered ? 10n : 0n,
          inputTokens: answered ? 1 : null,
          outputTokens: answered ? 1 : null,
          startedAt: at,
          finishedAt: at,
        })
        .returning();
      await t.db.insert(schema.issueDraftRuns).values({
        runId: run!.id,
        issueId: id,
        itemId: lead.id,
        approvalId: randomUUID(),
        observedAt: at,
      });
      return { runId: run!.id, failedAt: at.toISOString(), reason: status, retryRequestedAt: null };
    };
    const shown = async () =>
      adminIssueDetailSchema.parse((await send('GET', '/' + id)).json<{ data: unknown }>().data)
        .failedDraft;
    const retry = (runId: string, issueId = id, body: object = {}) =>
      send('POST', '/' + issueId + '/draft-retry', { runId, ...body });

    expect(await shown()).toBeNull();
    expect((await retry(randomUUID())).statusCode).toBe(409);
    const first = await failed(60, 'provider_error');
    const last = await failed(30, 'invalid_response');
    expect(await shown()).toEqual(last);
    expect((await retry(first.runId)).statusCode).toBe(409);
    expect((await retry(last.runId, randomUUID())).statusCode).toBe(404);
    expect((await retry('run')).statusCode).toBe(400);
    expect((await retry(last.runId, id, { expectedAccountId: 'other-account' })).statusCode).toBe(
      403,
    );
    expect(await audit()).toEqual([]);

    const writes = await Promise.all([retry(last.runId), retry(last.runId)]);
    expect(writes.map((res) => res.statusCode).sort()).toEqual([204, 409]);
    const allowed = await shown();
    expect(allowed).toMatchObject({ ...last, retryRequestedAt: expect.any(String) as string });
    expect(await audit()).toMatchObject([
      {
        type: 'issue_draft_retry',
        adminId: actor.id,
        targetType: 'issue_group',
        targetId: id,
        payload: { runId: last.runId, failure: 'invalid_response' },
      },
    ]);

    // An issue with a draft has nothing to retry, whatever failed before it.
    const drafted = await generatedDraftFixture(
      t.db,
      actor.id,
      category.id,
      Date.now() + 7 * 86_400_000,
    );
    const detail = await send('GET', '/' + drafted.issueId);
    expect(detail.json<{ data: { failedDraft: unknown } }>().data.failedDraft).toBeNull();
    expect((await retry(drafted.runId, drafted.issueId)).statusCode).toBe(409);
  });

  it('allows no retry to an admin whose role ended while the request waited', async () => {
    const { id } = await issue();
    const res = await afterChange(
      async (tx) => {
        await lockAdminRoles(tx, 'exclusive');
        await tx.update(profiles).set({ role: 'user' }).where(eq(profiles.userId, actor.id));
      },
      () => send('POST', '/' + id + '/draft-retry', { runId: randomUUID() }),
    );
    expect(res.statusCode).toBe(403);
    expect(await audit()).toEqual([]);
  });

  it('promotes one grade 4 issue once, preserving the evidence and recording only IDs and reason', async () => {
    const { id, lead } = await issue();
    expect((await list()).issues).toMatchObject([
      {
        id,
        grade: 4,
        eligible: false,
        promoted: false,
        independent: 1,
        reports: 1,
        evidence: [{ id: lead.id, url: lead.url, classification: 'skipped_unapproved' }],
      },
    ]);
    const writes = await Promise.all([promote(id), promote(id)]);
    expect(writes.map((res) => res.statusCode).sort()).toEqual([204, 409]);
    expect(writes.find((res) => res.statusCode === 204)!.body).toBe('');
    expect(writes.find((res) => res.statusCode === 409)!.json()).toMatchObject({
      error: { code: 'ISSUE_TRIAGE_CONFLICT' },
    });
    expect((await list()).issues).toMatchObject([{ id, promoted: true, eligible: true }]);
    expect(await t.db.select().from(issuePromotions)).toMatchObject([
      { issueId: id, adminId: actor.id, reason },
    ]);
    const records = await audit();
    expect(records).toMatchObject([
      { type: 'issue_promote', targetType: 'issue_group', targetId: id, adminId: actor.id },
    ]);
    expect(records[0]!.payload).toEqual({
      issueId: id,
      grade: 4,
      reports: 1,
      itemIds: [lead.id],
      reason,
    });
    expect(await t.db.select().from(schema.markets)).toEqual([]);
  });

  it('recomputes priority after waiting for the next independent report', async () => {
    const { id } = await issue();
    const second = await article('second.example', 'b');
    const response = await afterChange(
      async (tx) => {
        await lockIssue(tx, id);
        await tx
          .insert(issueEvidence)
          .values({ issueId: id, itemId: second.id, classification: 'skipped_unapproved' });
      },
      () => promote(id),
    );
    expect(response.statusCode).toBe(409);
    expect((await list()).issues).toMatchObject([
      { id, grade: 3, eligible: true, promoted: false },
    ]);
    expect((await promote(id, 2)).statusCode).toBe(409);
    expect(await audit()).toEqual([]);
    expect(await t.db.select().from(issuePromotions)).toEqual([]);
  });

  it('rejects a newly appended copy even when the issue is still grade 4', async () => {
    const { id } = await issue();
    const copy = await article('second.example', 'a');
    const suffix = '/' + id + '/promote';
    for (const expectedReports of [undefined, 0, -1, 1.5, '1']) {
      expect((await send('POST', suffix, { reason, expectedReports })).statusCode).toBe(400);
    }
    const response = await afterChange(
      async (tx) => {
        await lockIssue(tx, id);
        await tx.insert(issueEvidence).values({
          issueId: id,
          itemId: copy.id,
          classification: 'skipped_unapproved',
        });
      },
      () => promote(id),
    );
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: { code: 'ISSUE_TRIAGE_CONFLICT' } });
    expect(await audit()).toEqual([]);
    const reviewed = (await list()).issues[0]!;
    expect(reviewed).toMatchObject({ id, grade: 4, reports: 2, promoted: false });
    expect((await promote(id, reviewed.reports)).statusCode).toBe(204);
  });

  it('pages the latest issue groups and validates the offset', async () => {
    const items = await reports(ISSUE_PAGE_SIZE + 1);
    const groups = await t.db
      .insert(issueGroups)
      .values(items.map((item) => ({ leadItemId: item.id })))
      .returning();
    await t.db.insert(issueEvidence).values(
      groups.map((group) => ({
        issueId: group.id,
        itemId: group.leadItemId,
        classification: 'skipped_unapproved' as const,
      })),
    );
    const first = await list();
    expect(first.hasMore).toBe(true);
    expect(first.issues.map((issue) => issue.title)).toEqual(
      items
        .slice(1)
        .reverse()
        .map((item) => item.title),
    );
    expect(await list(0)).toEqual(first);
    expect(await list(ISSUE_PAGE_SIZE)).toMatchObject({
      hasMore: false,
      issues: [{ title: items[0]!.title }],
      feeds: first.feeds,
    });
    expect(await list(items.length)).toMatchObject({ hasMore: false, issues: [] });
    for (const invalid of ['-1', '1.5', 'abc', '2147483648']) {
      expect((await send('GET', '?offset=' + invalid)).statusCode).toBe(400);
    }
  });

  it('pins the total count while showing and auditing only recent evidence and the lead', async () => {
    const items = await reports(ISSUE_EVIDENCE_LIMIT + 2);
    const [group] = await t.db.insert(issueGroups).values({ leadItemId: items[0]!.id }).returning();
    const id = group!.id;
    await t.db.insert(issueEvidence).values(
      items.map((item) => ({
        issueId: id,
        itemId: item.id,
        classification: 'skipped_unapproved' as const,
      })),
    );
    const reviewed = (await list()).issues[0]!;
    const visible = [...items.slice(-ISSUE_EVIDENCE_LIMIT).reverse(), items[0]!].map(
      (item) => item.id,
    );
    expect(reviewed.evidence.map((item) => item.id)).toEqual(visible);
    expect(reviewed.reports).toBe(items.length);
    expect((await promote(id, visible.length)).statusCode).toBe(409);
    expect((await promote(id, reviewed.reports)).statusCode).toBe(204);
    expect((await audit())[0]!.payload).toMatchObject({ reports: items.length, itemIds: visible });
  });

  it('records an explicit stage and result decision without promoting or generating a market', async () => {
    const { id, lead } = await issue('공개 자료 모음');
    const initial = (await list()).issues[0]!;
    expect(initial.stageReview).toEqual({
      stage: 'unclear',
      resultKnown: false,
      confirmed: false,
      decisionId: null,
      sameQuestionMarketIds: [],
    });
    const url = '/' + id + '/stage';
    const response = await send('PUT', url, {
      ...stageDecision,
      reason: '  ' + stageDecision.reason + '  ',
    });
    expect(response.statusCode, response.body).toBe(204);
    expect(response.body).toBe('');
    const reviewed = (await list()).issues[0]!;
    const { decisionId } = reviewed.stageReview;
    expect(decisionId).toBeTruthy();
    expect(reviewed).toEqual({
      ...initial,
      stageReview: {
        stage: 'considering',
        resultKnown: false,
        confirmed: true,
        decisionId,
        sameQuestionMarketIds: [],
      },
    });
    const decision = {
      issueId: id,
      stage: 'considering',
      resultKnown: false,
      reports: 1,
      reason: stageDecision.reason,
    };
    expect(await t.db.select().from(issueStageDecisions)).toMatchObject([
      { ...decision, id: decisionId, adminId: actor.id },
    ]);
    const records = await audit();
    expect(records).toMatchObject([
      { type: 'issue_stage_set', targetType: 'issue_group', targetId: id, adminId: actor.id },
    ]);
    expect(records[0]!.payload).toEqual({ ...decision, decisionId });
    expect(JSON.stringify(reviewed)).not.toContain(stageDecision.reason);
    expect(JSON.stringify(reviewed)).not.toContain(lead.excerpt);
    expect(await t.db.select().from(issuePromotions)).toEqual([]);
    expect(await t.db.select().from(schema.markets)).toEqual([]);
    expect(await t.db.select().from(schema.claudeRuns)).toEqual([]);
  });

  it('serializes two reviewers and requires the winning decision ID for a correction', async () => {
    const second = await signUpTestUser(t);
    await grant(second);
    await completeOnboarding(t.db, { userId: second.id });
    const { id } = await issue();
    const url = '/' + id + '/stage';
    const announced = {
      ...stageDecision,
      stage: 'announced',
      resultKnown: true,
      reason: '공식 발표에서 결과를 확인했습니다.',
    };
    const [first, other] = await Promise.all([
      send('PUT', url, stageDecision),
      send('PUT', url, announced, second),
    ]);
    expect([first.statusCode, other.statusCode].sort()).toEqual([204, 409]);
    const won = first.statusCode === 204;
    expect((won ? other : first).json()).toMatchObject({
      error: { code: 'ISSUE_TRIAGE_CONFLICT' },
    });
    const winner = won ? stageDecision : announced;
    const current = (await list()).issues[0]!.stageReview;
    expect(current).toMatchObject({
      stage: winner.stage,
      resultKnown: winner.resultKnown,
      confirmed: true,
    });
    expect(current.decisionId).toBeTruthy();
    expect(await t.db.select().from(issueStageDecisions)).toMatchObject([
      { id: current.decisionId, adminId: won ? actor.id : second.id, reason: winner.reason },
    ]);
    expect((await send('PUT', url, winner)).statusCode).toBe(409);
    expect(await audit()).toHaveLength(1);
    const correction = {
      ...announced,
      expectedDecisionId: current.decisionId,
      stage: 'effective',
      reason: '공식 효력 발생을 확인했습니다.',
    };
    expect((await send('PUT', url, correction)).statusCode).toBe(204);
    const latest = (await list()).issues[0]!.stageReview;
    expect(latest).toMatchObject({ stage: 'effective', resultKnown: true, confirmed: true });
    expect(latest.decisionId).toBeTruthy();
    expect(latest.decisionId).not.toBe(current.decisionId);
    expect((await send('PUT', url, correction)).statusCode).toBe(409);
    expect(await t.db.select().from(issueStageDecisions)).toHaveLength(2);
    expect(await audit()).toHaveLength(2);
  });

  it('invalidates confirmation even for a new copy and requires review of the new total', async () => {
    const { id } = await issue();
    const url = '/' + id + '/stage';
    expect((await send('PUT', url, stageDecision)).statusCode).toBe(204);
    const before = (await list()).issues[0]!;
    const expectedDecisionId = before.stageReview.decisionId;
    const next = { ...stageDecision, expectedDecisionId, stage: 'reported' };
    const copy = await article('second.example', 'a');
    const stale = await afterChange(
      async (tx) => {
        await lockIssue(tx, id);
        await tx.insert(issueEvidence).values({
          issueId: id,
          itemId: copy.id,
          classification: 'skipped_unapproved',
        });
      },
      () => send('PUT', url, next),
    );
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: { code: 'ISSUE_TRIAGE_CONFLICT' } });
    const refreshed = (await list()).issues[0]!;
    expect(refreshed).toMatchObject({
      reports: 2,
      grade: before.grade,
      stageReview: { confirmed: false, decisionId: expectedDecisionId },
    });
    const reviewed = { ...next, expectedReports: refreshed.reports };
    expect((await send('PUT', url, { ...reviewed, expectedDecisionId: null })).statusCode).toBe(
      409,
    );
    expect(await audit()).toHaveLength(1);
    expect((await send('PUT', url, reviewed)).statusCode).toBe(204);
    const confirmed = (await list()).issues[0]!.stageReview;
    expect(confirmed).toMatchObject({ stage: 'reported', resultKnown: false, confirmed: true });
    expect(confirmed.decisionId).not.toBe(expectedDecisionId);
    expect(await audit()).toHaveLength(2);
    expect(
      await t.db
        .select()
        .from(issueStageDecisions)
        .where(eq(issueStageDecisions.id, confirmed.decisionId!)),
    ).toMatchObject([{ issueId: id, reports: 2 }]);
  });

  it('accepts only explicit stage decisions and never accepts caller-provided matches', async () => {
    const { id } = await issue();
    const url = '/' + id + '/stage';
    for (const fields of [
      { stage: 'unclear' },
      { stage: undefined },
      { resultKnown: undefined },
      { resultKnown: 'false' },
      { expectedReports: 0 },
      { expectedReports: '1' },
      { expectedDecisionId: undefined },
      { expectedDecisionId: 'invalid' },
      { sameQuestionMarketIds: [randomUUID()] },
      { confirmed: true },
    ]) {
      const result = await send('PUT', url, { ...stageDecision, ...fields });
      expect(result.statusCode, result.body).toBe(400);
    }
    expect(await t.db.select().from(issueStageDecisions)).toEqual([]);
    expect(await audit()).toEqual([]);
  });

  it('allows only the exact enabled HTTPS collection address and never accepts a caller-supplied replacement', async () => {
    const feed = await source();
    const rejected = [
      await source('off.example', false),
      await source('http.example', true, 'http://http.example/rss'),
      await source('other.example', true, 'https://different.example/rss'),
      await source('key.example', true, 'https://key.example/rss?token=placeholder'),
    ];
    expect((await list()).feeds).toEqual([feed]);
    for (const row of rejected) expect((await set(row, true)).statusCode).toBe(409);
    const url = '/feeds/' + String(feed.id);
    expect(
      (await send('PUT', url, { ...decision(feed, true), feedUrl: 'https://other.example/rss' }))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await send('PUT', url, {
          approved: true,
          vetted: true,
          expectedUpdatedAt: feed.updatedAt,
          reason,
        })
      ).statusCode,
    ).toBe(400);
    expect(await t.db.select().from(approvals)).toEqual([]);
    expect(await audit()).toEqual([]);
  });

  it('retains a dormant category approval for revocation without allowing another grant', async () => {
    const category = await createCategory(t.db, { autoGenerationAllowed: true });
    const feed = await source();
    await t.db.update(sources).set({ categoryId: category.id }).where(eq(sources.id, feed.id));
    const review = (await list()).feeds[0]!;
    expect((await set(review, true)).statusCode).toBe(204);
    const current = (await list()).feeds[0]!;
    expect(current.approvalId).toBeTruthy();
    await t.db
      .update(schema.categories)
      .set({ autoGenerationAllowed: false })
      .where(eq(schema.categories.id, category.id));
    expect((await list()).feeds).toEqual([current]);
    expect((await set(current, true)).statusCode).toBe(409);
    expect((await set(current, false)).statusCode).toBe(204);
    expect((await list()).feeds).toEqual([]);
    expect(await t.db.select().from(approvals)).toEqual([]);
    expect(await audit()).toHaveLength(2);
  });

  it('requires explicit privacy vetting to approve and a false acknowledgement to revoke', async () => {
    const feed = await source();
    const url = '/feeds/' + String(feed.id);
    for (const vetted of [undefined, false, 'true']) {
      const res = await send('PUT', url, { ...decision(feed, true), vetted });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({
        error: { code: 'VALIDATION_ERROR', details: [{ path: ['vetted'] }] },
      });
    }
    expect(await t.db.select().from(approvals)).toEqual([]);
    expect(await audit()).toEqual([]);
    expect((await send('PUT', url, { ...decision(feed, true), vetted: true })).statusCode).toBe(
      204,
    );
    const current = (await list()).feeds[0]!;
    for (const vetted of [undefined, true]) {
      expect((await send('PUT', url, { ...decision(current, false), vetted })).statusCode).toBe(
        400,
      );
    }
    expect((await list()).feeds).toEqual([current]);
    expect(
      (await send('PUT', url, { ...decision(current, false), vetted: false })).statusCode,
    ).toBe(204);
    expect((await list()).feeds).toMatchObject([{ id: feed.id, approvalId: null }]);
    expect(await audit()).toHaveLength(2);
  });

  it('serializes competing approvals and rejects a stale revocation after reapproval', async () => {
    const feed = await source();
    const results = await Promise.all([set(feed, true), set(feed, true)]);
    expect(results.map((res) => res.statusCode).sort()).toEqual([204, 409]);
    const current = (await list()).feeds[0]!;
    expect(current.approvalId).toBeTruthy();
    expect(await t.db.select().from(approvals)).toMatchObject([
      {
        id: current.approvalId,
        sourceId: feed.id,
        feedUrl: feed.feedUrl,
        approvedBy: actor.id,
        reason,
        sourceUpdatedAt: new Date(feed.updatedAt),
      },
    ]);
    expect((await set(current, true)).statusCode).toBe(204);
    expect((await set(current, false)).statusCode).toBe(204);
    const reloadedFeed = (await list()).feeds[0]!;
    expect(reloadedFeed).toEqual({ ...feed, updatedAt: reloadedFeed.updatedAt, approvalId: null });
    expect(Date.parse(reloadedFeed.updatedAt)).toBeGreaterThan(Date.parse(feed.updatedAt));
    const records = await audit();
    expect(records.map((record) => record.type).sort()).toEqual([
      'source_article_approve',
      'source_article_revoke',
    ]);
    for (const record of records) {
      expect(record).toMatchObject({
        targetType: 'allowed_source',
        targetId: String(feed.id),
        adminId: actor.id,
      });
      expect(record.payload).toEqual({
        sourceId: feed.id,
        approvalId: current.approvalId,
        sourceUpdatedAt: feed.updatedAt,
        vetted: record.type === 'source_article_approve',
        reason,
      });
    }
    expect((await set(feed, true)).statusCode).toBe(409);
    expect((await set(reloadedFeed, true)).statusCode).toBe(204);
    const next = (await list()).feeds[0]!;
    expect(next.approvalId).not.toBe(current.approvalId);
    expect((await set(current, false)).statusCode).toBe(409);
    expect((await list()).feeds).toEqual([next]);
    expect(await audit()).toHaveLength(3);
  });

  it('detects source edits under lock and revokes permission when a source is disabled', async () => {
    const feed = await source();
    const response = await afterChange(
      async (tx) => {
        await tx
          .update(sources)
          .set({
            feedUrl: feed.feedUrl + '/new',
            updatedAt: new Date(Date.parse(feed.updatedAt) + 1_000),
          })
          .where(eq(sources.id, feed.id));
      },
      () => set(feed, true),
    );
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: { code: 'ISSUE_TRIAGE_CONFLICT' } });
    expect(await audit()).toEqual([]);
    const edited = (await list()).feeds[0]!;
    expect((await set(edited, true)).statusCode).toBe(204);
    const approved = (await list()).feeds[0]!;
    await t.db.update(sources).set({ enabled: false }).where(eq(sources.id, feed.id));
    expect(await t.db.select().from(approvals)).toEqual([]);
    expect((await list()).feeds).toEqual([]);
    expect((await set(approved, false)).statusCode).toBe(409);
    await t.db.update(sources).set({ enabled: true }).where(eq(sources.id, feed.id));
    expect((await list()).feeds[0]!.approvalId).toBeNull();
    expect(await audit()).toHaveLength(1);
  });

  it('checks session, role, onboarding, origin and expected account for all decisions', async () => {
    const member = await signUpTestUser(t);
    const requests = [
      ['POST', '/' + randomUUID() + '/promote', { reason, expectedReports: 1 }],
      ['PUT', '/' + randomUUID() + '/stage', stageDecision],
      [
        'PUT',
        '/feeds/1',
        {
          reason,
          expectedUpdatedAt: new Date().toISOString(),
          expectedApprovalId: null,
          approved: true,
          vetted: true,
        },
      ],
    ] as const;
    expect((await t.app.inject({ method: 'GET', url: path })).statusCode).toBe(401);
    expect((await send('GET', '', undefined, member)).statusCode).toBe(403);
    for (const [method, url, body] of requests) {
      const anonymous = await t.app.inject({
        method,
        url: path + url,
        headers: { origin },
        payload: { ...body, expectedAccountId: actor.id },
      });
      expect(anonymous.statusCode).toBe(401);
      expect((await send(method, url, body, member)).statusCode).toBe(403);
      expect((await send(method, url, body, actor, 'https://foreign.example')).statusCode).toBe(
        403,
      );
      const wrong = await send(method, url, { ...body, expectedAccountId: member.id });
      expect(wrong.statusCode).toBe(403);
      expect(wrong.json()).toMatchObject({ error: { details: [{ path: ['expectedAccountId'] }] } });
      for (const invalid of [
        ' ',
        'a'.repeat(501),
        'https://news.example/rss',
        'person@example.org',
        'token=placeholder',
      ]) {
        expect((await send(method, url, { ...body, reason: invalid })).statusCode).toBe(400);
      }
      expect((await send(method, url, body)).statusCode).toBe(404);
    }
    await grant(member);
    for (const [method, url, body] of requests) {
      expect((await send(method, url, body, member)).statusCode).toBe(409);
    }
    expect(await audit()).toEqual([]);
  });

  it.each(['feed', 'stage'])(
    'rechecks a revoked actor after the role lock for a %s decision',
    async (kind) => {
      const feed = await source();
      const { id } = await issue();
      const response = await afterChange(
        async (tx) => {
          await lockAdminRoles(tx, 'exclusive');
          await tx.update(profiles).set({ role: 'user' }).where(eq(profiles.userId, actor.id));
        },
        () => (kind === 'feed' ? set(feed, true) : send('PUT', '/' + id + '/stage', stageDecision)),
      );
      expect(response.statusCode).toBe(403);
      expect(await t.db.select().from(approvals)).toEqual([]);
      expect(await t.db.select().from(issueStageDecisions)).toEqual([]);
      expect(await audit()).toEqual([]);
    },
  );
});
