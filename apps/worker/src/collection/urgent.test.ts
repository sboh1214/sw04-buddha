import { createHash, randomUUID } from 'node:crypto';
import {
  attachIssue,
  changeDraftGeneration,
  clockTimestamp,
  ensureAutomationAccount,
  failQueuedUrgentRequest,
  lockAdminRoles,
  readIssueQueue,
  schema,
  URGENT_ISSUE_WINDOW_MS,
} from '@buddha/db';
import {
  connectTestDb,
  createCategory,
  createMarket,
  createUser,
  hasTestDb,
  setReleaseSetting,
  waitForLockWaiter,
  type TestDb,
} from '@buddha/db/test';
import { CLAUDE_DAILY_DRAFT_LIMIT, CLAUDE_GENERATION_SETTINGS as keys } from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runIssueDraft } from '../jobs/claude-generation.js';
import { collectUrgentIssue } from './urgent-collect.js';
import { runUrgentIssue } from './urgent.js';

vi.mock('./urgent-collect.js', () => ({ collectUrgentIssue: vi.fn() }));
const collect = vi.mocked(collectUrgentIssue);
const { urgentIssueRequests: requests, urgentIssueResults: results, profiles } = schema;
const fake = { fake: true };
const instant: unknown = expect.any(Date);
const input = 'https://example.org/private-input';

describe.skipIf(!hasTestDb())('urgent request consumption and receipts (#443)', () => {
  let t: TestDb;
  let adminId: string;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
    adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    collect.mockReset().mockResolvedValue({ issueIds: [], reason: 'no_match' });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network disabled')));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function enqueue(kind: 'link' | 'keyword' = 'link', age = 0) {
    const id = randomUUID();
    const createdAt = new Date((await clockTimestamp(t.db)).getTime() - age);
    await t.db.insert(requests).values({
      id,
      adminId,
      kind,
      createdAt,
      input: kind === 'link' ? input : '일정',
    });
    return id;
  }
  const run = (id: string, signal?: AbortSignal) => runUrgentIssue(t.db, id, signal, fake);
  const receipt = async (id: string) =>
    (await t.db.select().from(requests).where(eq(requests.id, id)))[0];

  it('commits a single claim and erases the input before collection, even with concurrent deliveries', async () => {
    const id = await enqueue();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    collect.mockImplementationOnce(async () => {
      entered.resolve();
      await release.promise;
      return { issueIds: [], reason: 'no_match' };
    });
    // Hold both deliveries behind one row lock before letting them race.
    let deliveries!: Promise<void>[];
    await t.db.transaction(async (tx) => {
      await tx.select().from(requests).where(eq(requests.id, id)).for('update');
      deliveries = [run(id), run(id)];
      await waitForLockWaiter(t.db.$client, 'both deliveries wait for the request', 2);
    });
    try {
      await entered.promise;
      await Promise.race(deliveries);
      await failQueuedUrgentRequest(t.db, id);
      expect(await receipt(id)).toMatchObject({
        input: null,
        claimedAt: instant,
        finishedAt: null,
        reason: null,
      });
    } finally {
      release.resolve();
      await Promise.all(deliveries);
    }
    await run(id);
    expect(collect).toHaveBeenCalledExactlyOnceWith(
      t.db,
      expect.objectContaining({ kind: 'link', input }),
      expect.any(Function),
      fake,
    );
    expect(await receipt(id)).toMatchObject({
      input: null,
      finishedAt: instant,
      reason: 'no_match',
    });
  });

  it('ignores missing, expired, cancelled and already consumed deliveries', async () => {
    const stale = await enqueue('link', URGENT_ISSUE_WINDOW_MS + 1_000);
    const failed = await enqueue();
    await failQueuedUrgentRequest(t.db, failed);
    for (const id of [randomUUID(), stale, failed, stale]) await run(id);
    expect(await receipt(stale)).toMatchObject({
      input: null,
      claimedAt: null,
      finishedAt: instant,
      reason: 'expired',
    });
    expect(await receipt(failed)).toMatchObject({
      claimedAt: null,
      input: null,
      reason: 'queue_failed',
    });
    expect(collect).not.toHaveBeenCalled();
  });

  it('checks admin authority after a concurrent role removal commits', async () => {
    const id = await enqueue();
    let pending!: Promise<void>;
    await t.db.transaction(async (tx) => {
      await lockAdminRoles(tx, 'exclusive');
      pending = run(id);
      await waitForLockWaiter(t.db.$client, 'urgent claim waits for the admin role');
      await tx.update(profiles).set({ role: 'user' }).where(eq(profiles.userId, adminId));
    });
    await pending;
    expect(await receipt(id)).toMatchObject({
      input: null,
      claimedAt: null,
      finishedAt: instant,
      reason: 'not_authorized',
    });
    expect(collect).not.toHaveBeenCalled();
  });

  it('does not start collection while draining', async () => {
    const id = await enqueue();
    await run(id, AbortSignal.abort());
    expect(collect).not.toHaveBeenCalled();
    expect(await receipt(id)).toMatchObject({ input: null, reason: 'expired' });
  });

  it('records a fixed failure code without the URL or thrown details and never retries', async () => {
    const id = await enqueue();
    collect.mockRejectedValueOnce(new Error(input + ' private failure'));
    await run(id);
    await run(id);
    expect(collect).toHaveBeenCalledOnce();
    expect(await receipt(id)).toMatchObject({
      input: null,
      claimedAt: instant,
      finishedAt: instant,
      reason: 'collection_failed',
    });
    expect(await t.db.select().from(results)).toEqual([]);
  });

  async function article(title: string) {
    // Random digit runs in URLs can resemble contact details.
    const domain = randomUUID().replace(/[0-9]/g, 'x') + '.example.org';
    const feedUrl = 'https://' + domain + '/feed';
    const url = 'https://' + domain + '/item';
    const [source] = await t.db
      .insert(schema.allowedSources)
      .values({
        domain,
        feedUrl,
        kind: 'official',
        enabled: true,
        name: '공식 자료',
        expectedIntervalMinutes: 60,
      })
      .returning();
    const body = title + ' 관련 공개 자료';
    const [item] = await t.db
      .insert(schema.collectedItems)
      .values({
        sourceId: source!.id,
        sourceName: source!.name,
        sourceKind: 'official',
        url,
        canonicalUrl: url,
        title,
        titleFingerprint: createHash('sha256').update(title).digest('hex'),
        excerpt: '공개 요약',
        fingerprint: createHash('sha256').update(body).digest('hex'),
        publishedAt: new Date(Date.now() - 120_000),
        collectedAt: new Date(Date.now() - 60_000),
      })
      .returning();
    const issueId = await attachIssue(t.db, item!, { classification: 'skipped_unapproved' });
    if (!issueId) throw new Error('missing test issue');
    return { issueId, source: source!, feedUrl, body, title, itemId: item!.id };
  }

  it('does not overwrite a terminal expiry with a late issue or mark it urgent', async () => {
    const { issueId } = await article('청문회 개최 일정');
    const id = await enqueue('keyword');
    collect.mockImplementationOnce(async () => {
      // The periodic sweep wins while the collector is in flight.
      await t.db
        .update(requests)
        .set({
          finishedAt: await clockTimestamp(t.db),
          reason: 'expired',
        })
        .where(eq(requests.id, id));
      return { issueIds: [issueId], reason: null };
    });
    await run(id);
    expect(await receipt(id)).toMatchObject({ reason: 'expired', claimedAt: instant });
    expect(await t.db.select().from(results)).toEqual([]);
    expect(await readIssueQueue(t.db, issueId)).toMatchObject([{ urgent: false }]);
  });

  it('rechecks expiry under the completion lock even before the periodic sweep', async () => {
    const { issueId } = await article('청문회 개최 일정');
    const id = await enqueue('keyword', URGENT_ISSUE_WINDOW_MS - 2_000);
    const matched = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    collect.mockImplementationOnce(async () => {
      matched.resolve();
      await release.promise;
      return { issueIds: [issueId], reason: null };
    });
    const pending = run(id);
    await Promise.race([matched.promise, pending]);
    expect(collect).toHaveBeenCalledOnce();
    await t.db.transaction(async (tx) => {
      await tx.select().from(requests).where(eq(requests.id, id)).for('update');
      release.resolve();
      await waitForLockWaiter(t.db.$client, 'completion waits for the urgent request');
      // Hold the request until the actual database deadline. The receipt
      // is append-only, so a test cannot backdate an already claimed row.
      await tx.execute(sql`select pg_sleep_until(
        ${requests.createdAt} + ${URGENT_ISSUE_WINDOW_MS + 1} * interval '1 millisecond'
      ) from ${requests} where ${requests.id} = ${id}`);
    });
    await pending;
    await run(id);
    expect(collect).toHaveBeenCalledOnce();
    expect(await receipt(id)).toMatchObject({
      input: null,
      claimedAt: instant,
      finishedAt: instant,
      reason: 'expired',
    });
    expect(await t.db.select().from(results)).toEqual([]);
    expect(await readIssueQueue(t.db, issueId)).toMatchObject([{ urgent: false }]);
  });

  it('records a per-issue failure in preference to the batch reason', async () => {
    const first = await article('이사회 회의 일정');
    const second = await article('위성 발사 계획');
    const id = await enqueue('keyword');
    collect.mockResolvedValueOnce({
      issueIds: [first.issueId, second.issueId],
      reason: 'outside_hours',
      reasons: new Map([[first.issueId, 'draft_failed']]),
    });
    await run(id);
    const rows = await t.db.select().from(results);
    expect(Object.fromEntries(rows.map((row) => [row.issueId, row.reason]))).toEqual({
      [first.issueId]: 'draft_failed',
      [second.issueId]: 'outside_hours',
    });
  });

  async function existingDraft() {
    const { source, ...observation } = await article('공공기관 발표 일정');
    const { issueId, feedUrl } = observation;
    await ensureAutomationAccount(t.db);
    await createCategory(t.db, { slug: 'science', nameKo: '과학', autoGenerationAllowed: true });
    const set = (key: string, value: boolean | number | string) =>
      setReleaseSetting(t.db, { adminId, key, value, status: 'approved' });
    await set(keys.enabled.key, true);
    await set(keys.model.key, 'claude-haiku-5-5');
    await set(keys.dailyUsd.key, 10);
    await set(keys.monthlyUsd.key, 100);
    await set(CLAUDE_DAILY_DRAFT_LIMIT.key, 10);
    const approvalId = randomUUID();
    await t.db.insert(schema.sourceArticleApprovals).values({
      id: approvalId,
      approvedBy: adminId,
      reason: '공개 자료 확인',
      feedUrl,
      sourceId: source.id,
      sourceUpdatedAt: source.updatedAt,
    });
    await t.db.insert(schema.issuePromotions).values({ issueId, adminId, reason: '공식 일정' });
    await t.db.insert(schema.issueStageDecisions).values({
      issueId,
      adminId,
      stage: 'reported',
      resultKnown: false,
      reason: '보도 확인',
      reports: 1,
    });
    const draft = await runIssueDraft(
      t.db,
      randomUUID(),
      fake,
      {
        ...observation,
        approvalId,
        observedAt: new Date(),
      },
      () => true,
    );
    expect(draft.status).toBe('succeeded');
    const [market] = await t.db.select().from(schema.markets);
    expect(market?.status).toBe('draft');
    return {
      issueId,
      market: market!,
      runId: draft.runId,
      observation: { ...observation, approvalId },
    };
  }

  it('persists an existing draft link from the issue, even if the collector reports a deferral', async () => {
    const { issueId, market } = await existingDraft();
    const requestId = await enqueue('keyword');
    collect.mockResolvedValueOnce({ issueIds: [issueId], reason: 'unavailable' });
    await run(requestId);
    expect(await receipt(requestId)).toMatchObject({
      input: null,
      reason: null,
      finishedAt: instant,
    });
    expect(await t.db.select().from(results)).toEqual([
      { requestId, issueId, reason: null, generatedMarketId: market.id },
    ]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps earlier draft links, per-issue failures and urgency after a partial keyword failure', async () => {
    const { issueId, market } = await existingDraft();
    const blocked = await article('연구비 지원 사업');
    const interrupted = await article('가을 축제 참가 신청');
    const completed = await article('도서관 개관 일정');
    const requestId = await enqueue('keyword');
    collect.mockResolvedValueOnce({
      issueIds: [issueId, blocked.issueId, interrupted.issueId, completed.issueId],
      reason: 'collection_failed',
      reasons: new Map([
        [blocked.issueId, 'budget_blocked'],
        [completed.issueId, null],
      ]),
    });
    await run(requestId);
    expect(await receipt(requestId)).toMatchObject({
      input: null,
      finishedAt: instant,
      reason: 'collection_failed',
    });
    const rows = await t.db.select().from(results);
    expect(rows).toHaveLength(4);
    expect(rows).toContainEqual({
      requestId,
      issueId: completed.issueId,
      generatedMarketId: null,
      reason: 'insufficient',
    });
    expect(rows).toContainEqual({ requestId, issueId, generatedMarketId: market.id, reason: null });
    expect(rows).toContainEqual({
      requestId,
      issueId: blocked.issueId,
      generatedMarketId: null,
      reason: 'budget_blocked',
    });
    expect(rows).toContainEqual({
      requestId,
      issueId: interrupted.issueId,
      generatedMarketId: null,
      reason: 'collection_failed',
    });
    const queue = await readIssueQueue(t.db);
    expect(queue.filter((item) => item.urgent)).toHaveLength(4);
  });

  it.each(['rejected', 'discarded', 'requested'] as const)(
    'keeps the failure instead of linking a %s predecessor',
    async (lifecycle) => {
      const { issueId, runId } = await existingDraft();
      await t.db
        .update(schema.issueDraftRuns)
        .set({ lifecycle })
        .where(eq(schema.issueDraftRuns.runId, runId));
      const requestId = await enqueue('keyword');
      collect.mockResolvedValueOnce({ issueIds: [issueId], reason: 'unavailable' });
      await run(requestId);
      expect(await t.db.select().from(results)).toEqual([
        { requestId, issueId, reason: 'unavailable', generatedMarketId: null },
      ]);
    },
  );

  it('records a failed replacement even though the issue still refers to the previous market', async () => {
    const { issueId, runId, market, observation } = await existingDraft();
    for (const action of ['discard', 'request'] as const) {
      const changed = await t.db.transaction((tx) =>
        changeDraftGeneration(tx, adminId, market.id, {
          runId,
          action,
          lifecycleRevision: action === 'discard' ? 0 : 1,
          version: market.contentVersion,
          reason: '근거 보완',
        }),
      );
      expect(changed).toBe(true);
    }
    const requestId = await enqueue('keyword');
    collect.mockImplementationOnce(async () => {
      // Fetch is stubbed to throw. Settlement discards the predecessor on failure.
      const result = await runIssueDraft(
        t.db,
        randomUUID(),
        { fake: false, apiKey: 'test-only' },
        { ...observation, observedAt: new Date(Date.now() + 1_000) },
        () => true,
      );
      return {
        issueIds: [issueId],
        reason: null,
        reasons: new Map([
          [issueId, result.status === 'provider_error' ? 'draft_failed' : 'no_draft'],
        ]),
      };
    });
    await run(requestId);
    expect(fetch).toHaveBeenCalledOnce();
    expect(await readIssueQueue(t.db, issueId)).toMatchObject([{ generatedMarketId: market.id }]);
    expect(await t.db.select().from(results)).toEqual([
      { requestId, issueId, reason: 'draft_failed', generatedMarketId: null },
    ]);
  });

  it('marks only matched issues urgent and prioritizes same-question and known-result blocks over fallback errors', async () => {
    const market = await createMarket(t.db, { title: '다음 회의에서 기준금리가 변동될까?' });
    const match = await article(market.title);
    const known = await article('교육부 수능 연기 공식 발표');
    const blocked = await article('국제 대회 개최지 선정');
    const unrelated = await article('반도체 수출 세부 통계');
    await t.db.insert(schema.issueStageDecisions).values({
      issueId: known.issueId,
      adminId,
      reports: 1,
      stage: 'announced',
      resultKnown: true,
      reason: '공식 발표 완료',
    });
    // The trading market already confers urgency. The request adds it to
    // the other two matched groups, without conferring draft eligibility.
    const initial = await readIssueQueue(t.db);
    expect(initial.filter((issue) => issue.urgent).map((issue) => issue.id)).toEqual([
      match.issueId,
    ]);
    const requestId = await enqueue('keyword');
    const issueIds = [match.issueId, known.issueId, blocked.issueId];
    collect.mockResolvedValueOnce({
      issueIds,
      reason: null,
      reasons: new Map(issueIds.map((id) => [id, 'budget_blocked' as const])),
    });
    await run(requestId);
    await run(requestId);
    expect(collect).toHaveBeenCalledOnce();
    const rows = await t.db.select().from(results);
    expect(rows.map((row) => [row.requestId, row.generatedMarketId])).toEqual(
      issueIds.map(() => [requestId, null]),
    );
    expect(Object.fromEntries(rows.map((row) => [row.issueId, row.reason]))).toEqual({
      [match.issueId]: 'same_question',
      [known.issueId]: 'result_known',
      [blocked.issueId]: 'budget_blocked',
    });
    const queue = await readIssueQueue(t.db);
    expect(
      queue.find((issue) => issue.id === match.issueId)?.stageReview.sameQuestionMarketIds,
    ).toEqual([market.id]);
    expect(queue.find((issue) => issue.id === blocked.issueId)).toMatchObject({
      urgent: true,
      eligible: false,
      grade: 4,
    });
    expect(queue.filter((issue) => !issue.urgent).map((issue) => issue.id)).toEqual([
      unrelated.issueId,
    ]);
  });
});
