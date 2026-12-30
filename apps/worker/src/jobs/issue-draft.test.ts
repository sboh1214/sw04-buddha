import { createHash, randomUUID } from 'node:crypto';
import * as db from '@buddha/db';
import {
  attachIssue,
  changeDraftGeneration,
  draftSlotAvailable,
  ensureAutomationAccount,
  readFailedDraft,
  readGeneratedDraft,
  readIssueQueue,
  recoverAbandonedRuns,
  requestDraftRetry,
  similarMarketIds,
  finishIssueDraft,
  lockReleaseSettings,
  schema,
  type DraftObservation,
} from '@buddha/db';
import {
  connectTestDb,
  createCategory,
  createMarket,
  createMarketInReview,
  createUser,
  hasTestDb,
  setReleaseSetting,
  updateMarketRules,
  waitForLockWaiter,
  type TestDb,
} from '@buddha/db/test';
import {
  CLAUDE_DAILY_DRAFT_LIMIT,
  CLAUDE_GENERATION_SETTINGS as keys,
  LEAD_CLOSE_GAP_SETTING,
  type IssueDraftCandidate,
} from '@buddha/shared';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { claudeCostUsdE7, claudePeriods, runIssueDraft } from './claude-generation.js';
import { recordOperationsDigest } from './operations-digest.js';

const opus = 'claude-opus-5-5';
const mocked = { fake: false, apiKey: 'test-only' };
const fake = { fake: true };
const active = () => true;
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const sourceName = '공공자료원';
const privateNote = '운영자만 확인할 검토 사유';
const reply = (candidate: IssueDraftCandidate, outputTokens = 150) =>
  Response.json({
    type: 'message',
    role: 'assistant',
    model: opus,
    stop_reason: 'end_turn',
    usage: { input_tokens: 300, output_tokens: outputTokens },
    content: [{ type: 'text', text: JSON.stringify(candidate) }],
  });

function sentInput(body: unknown): unknown {
  if (typeof body !== 'string') throw new Error('expected a request body');
  const sent = JSON.parse(body) as { messages: [{ content: string }] };
  return JSON.parse(sent.messages[0].content);
}

function candidate(categoryId: number): IssueDraftCandidate {
  const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  return {
    title: '이번 회의에서 기준금리가 3% 이상일까?',
    description: '한국은행이 기준금리를 정한다. 회의 직후 발표를 확인한다.',
    yesExplanation: '기준금리가 3% 이상이다.',
    noExplanation: '기준금리가 3% 미만이다.',
    yesCondition: '결정된 기준금리가 3% 이상이면 YES.',
    noCondition: '결정된 기준금리가 3% 미만이면 NO.',
    judgementAsOf: '회의 직후 처음 나온 공시를 따른다.',
    delayHandling: '취소되면 무효다. 연기되거나 자료가 없으면 7일간 기다린다.',
    themeSuggestion: '금리 정책',
    tags: ['한국은행', '금리'],
    categoryId,
    closeAt: inDays(1),
    eventDeadline: inDays(2),
    scheduledAnnouncementAt: null,
    scheduledJudgementAt: inDays(3),
    longDelayDays: 7,
    primarySourceId: null,
    fallbackSourceIds: [],
    fallbackCondition: null,
  };
}

describe.skipIf(!hasTestDb())('issue draft admission and settlement (#441)', () => {
  let t: TestDb;
  let adminId: string;
  let actor: string;
  let categoryId: number;
  const set = (
    key: string,
    value: number | boolean | string,
    status: 'approved' | 'test' = 'approved',
  ) => setReleaseSetting(t.db, { adminId, key, value, status });
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network disabled')));
    await t.reset();
    adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    actor = (await ensureAutomationAccount(t.db)).id;
    categoryId = (
      await createCategory(t.db, {
        slug: 'economy',
        nameKo: '경제',
        autoGenerationAllowed: true,
        scopeDescription: privateNote,
      })
    ).id;
    await set(keys.enabled.key, true);
    await set(keys.model.key, 'claude-haiku-5-5');
    await set(keys.dailyUsd.key, 100);
    await set(keys.monthlyUsd.key, 200);
    await set(CLAUDE_DAILY_DRAFT_LIMIT.key, 10);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // The initial collection is local. A subsequent scan has the same full body
  // in memory, plus explicit permission to send this particular version of the feed.
  async function observe(title = '한국은행 정례 회의 일정 공고', promote = true, rest = '') {
    // Numeric UUID segments can resemble a contact number in a URL.
    // These fixtures exercise admission, not private-information rejection.
    const domain = randomUUID().replace(/[0-9]/g, 'x') + '.example.org';
    const feedUrl = 'https://' + domain + '/feed';
    const url = 'https://' + domain + '/article';
    const [source] = await t.db
      .insert(schema.allowedSources)
      .values({
        domain,
        feedUrl,
        name: sourceName,
        kind: 'official',
        enabled: true,
        expectedIntervalMinutes: 60,
        updatedAt: new Date(),
      })
      .returning();
    const body =
      title + '에 관한 상세 자료입니다. 이 문장은 서버에 보관하지 않는 원문 뒷부분입니다.' + rest;
    const [item] = await t.db
      .insert(schema.collectedItems)
      .values({
        sourceId: source!.id,
        sourceName,
        sourceKind: 'official',
        url,
        canonicalUrl: url,
        title,
        titleFingerprint: hash(title),
        fingerprint: hash(body),
        excerpt: '공개 요약',
        publishedAt: new Date(Date.now() - 120_000),
        collectedAt: new Date(Date.now() - 60_000),
      })
      .returning();
    const issueId = await attachIssue(t.db, item!, { classification: 'skipped_unapproved' });
    if (!issueId) throw new Error('missing test issue');
    if (promote)
      await t.db.insert(schema.issuePromotions).values({ issueId, adminId, reason: privateNote });
    const [issue] = await readIssueQueue(t.db, issueId);
    await t.db.insert(schema.issueStageDecisions).values({
      issueId,
      adminId,
      reason: privateNote,
      stage: 'reported',
      resultKnown: false,
      reports: issue!.reports,
    });
    const [approval] = await t.db
      .insert(schema.sourceArticleApprovals)
      .values({
        sourceId: source!.id,
        feedUrl,
        sourceUpdatedAt: source!.updatedAt,
        approvedBy: adminId,
        reason: privateNote,
      })
      .returning();
    const observation: DraftObservation = {
      issueId,
      itemId: item!.id,
      title,
      body,
      approvalId: approval!.id,
      feedUrl,
      observedAt: new Date(),
    };
    return { observation, item: item!, source: source! };
  }

  const run = (observation: DraftObservation, id: string = randomUUID()) =>
    runIssueDraft(t.db, id, mocked, observation, active);
  /** The same attempt, admitted and settled that many minutes ago. */
  async function runEarlier(minutes: number, observation: DraftObservation) {
    const clock = vi
      .spyOn(db, 'clockTimestamp')
      .mockResolvedValue(new Date(Date.now() - minutes * 60_000));
    try {
      return await run(observation);
    } finally {
      clock.mockRestore();
    }
  }
  const askAgain = (issueId: string, runId: string) =>
    t.db.transaction((tx) => requestDraftRetry(tx, adminId, issueId, runId));
  const retryActions = () =>
    t.db
      .select()
      .from(schema.adminActions)
      .where(eq(schema.adminActions.type, 'issue_draft_retry'));
  const attempts = () => t.db.select().from(schema.issueDraftRuns);
  const receipts = () => t.db.select().from(schema.claudeRuns);
  const markets = () => t.db.select().from(schema.markets);
  async function expectNoPublicTags() {
    expect(await t.db.select().from(schema.tags)).toEqual([]);
    expect(await t.db.select().from(schema.marketTags)).toEqual([]);
    expect(await t.db.select().from(schema.themes)).toEqual([]);
    expect(await t.db.select().from(schema.themeMarkets)).toEqual([]);
  }

  async function decide(
    issueId: string,
    stage: 'reported' | 'considering' | 'announced' | 'effective',
    resultKnown = false,
  ) {
    await t.db.insert(schema.issueStageDecisions).values({
      issueId,
      adminId,
      stage,
      resultKnown,
      reports: 1,
      reason: privateNote,
    });
  }

  it.each([
    ['reported', true],
    ['announced', false],
    ['effective', false],
  ] as const)('blocks %s before reserving a slot (known=%s)', async (stage, known) => {
    const { observation } = await observe();
    await decide(observation.issueId, stage, known);
    expect((await run(observation)).status).toBe('deferred');
    expect(await receipts()).toEqual([]);
    expect(await attempts()).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not save an outcome announced during dispatch, even when the prior review was clear', async () => {
    const { observation } = await observe();
    vi.mocked(fetch).mockImplementationOnce(async () => {
      await decide(observation.issueId, 'announced', true);
      return reply(candidate(categoryId));
    });
    expect((await run(observation)).status).toBe('invalid_response');
    expect(await markets()).toEqual([]);
    expect((await receipts())[0]!.costUsdE7).toBeGreaterThan(0n);
  });

  it.each([true, false])(
    'requires an official announcement by the observed deadline for a proposal (correct=%s)',
    async (correct) => {
      const { observation } = await observe('교육 일정 조정안 논의 시작');
      await decide(observation.issueId, 'considering');
      const draft = candidate(categoryId);
      const kst = new Date(Date.parse(draft.eventDeadline) + 9 * 3_600_000);
      const day = String(kst.getUTCMonth() + 1) + '월 ' + String(kst.getUTCDate()) + '일까지';
      draft.title = day + ' 교육부가 수능 연기를 공식 발표할까?';
      draft.yesCondition =
        day + (correct ? ' 교육부가 수능 연기를 공식 발표하면 YES.' : ' 수능 연기를 보도하면 YES.');
      draft.noCondition = '기한까지 교육부가 연기 사실을 발표하지 않으면 NO.';
      draft.description = '교육부가 시험 일정을 논의하고 있다. 공개 발표 시점을 확인한다.';
      draft.yesExplanation = '교육부가 시험을 미룬다고 발표한다.';
      draft.noExplanation = '시험을 미루겠다는 발표가 없다.';
      vi.mocked(fetch).mockResolvedValueOnce(reply(draft));
      expect((await run(observation)).status).toBe(correct ? 'succeeded' : 'invalid_response');
      expect(await markets()).toHaveLength(correct ? 1 : 0);
      expect(vi.mocked(fetch).mock.calls[0]![1]!.body).not.toContain(privateNote);
    },
  );

  it('counts unchecked-by-admin drafts and pending reviews once per Seoul slot (#450)', async () => {
    const { observation } = await observe();
    const runId = randomUUID();
    vi.mocked(fetch).mockResolvedValueOnce(reply(candidate(categoryId)));
    expect(await run(observation, runId)).toMatchObject({ status: 'succeeded' });
    await createMarketInReview(t.db, { createdBy: adminId });
    const morning = new Date('2026-12-01T09:00:00+09:00');
    const evening = new Date('2026-12-01T18:00:00+09:00');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(morning.getTime() + 60000);
    try {
      const digest = (at: Date) => recordOperationsDigest(t.db, at);
      expect(await digest(evening)).toBe(false);
      expect((await Promise.all([digest(morning), digest(morning)])).sort()).toEqual([false, true]);
      await t.db
        .update(schema.draftReviews)
        .set({ startedAt: new Date(), reviewerId: adminId })
        .where(eq(schema.draftReviews.runId, runId));
      expect(await digest(morning)).toBe(false);
      clock.mockReturnValue(evening.getTime() + 5 * 60000);
      // A delayed morning iteration runs at 18:05 after a worker outage.
      expect(await digest(morning)).toBe(true);
      expect(await digest(evening)).toBe(false);
      const receipts = await t.db
        .select()
        .from(schema.adminAlerts)
        .orderBy(schema.adminAlerts.createdAt);
      expect(receipts).toMatchObject([
        {
          type: 'operations_digest',
          urgency: 'regular',
          params: { slot: '2026-12-01 09:00', unreviewedDrafts: 1, pendingReviews: 1 },
        },
        {
          type: 'operations_digest',
          urgency: 'regular',
          params: { slot: '2026-12-01 18:00', unreviewedDrafts: 0, pendingReviews: 1 },
        },
      ]);
      const deliveries = await t.db.select().from(schema.adminAlertDeliveries);
      expect(deliveries).toHaveLength(2);
      expect(deliveries.every((row) => row.channel === 'email' && row.status === 'pending')).toBe(
        true,
      );
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });

  it('captures the approved observation and creates only an automation-owned draft, once', async () => {
    const { observation, item, source } = await observe();
    const runId = randomUUID();
    const input = {
      ...observation,
      observedAt: new Date(observation.observedAt),
      memo: privateNote,
    };
    const draft = { ...candidate(categoryId), primarySourceId: source.id };
    vi.mocked(fetch).mockResolvedValueOnce(reply(draft));
    const pending = run(input, runId);
    input.body = privateNote;
    input.observedAt.setTime(0);
    const result = await pending;
    expect(result).toStrictEqual({ runId, status: 'succeeded' });
    expect(await run(observation, runId)).toStrictEqual(result);
    expect(await run(observation)).toMatchObject({ status: 'deferred', scope: 'issue' });
    expect(fetch).toHaveBeenCalledTimes(1);
    const body = vi.mocked(fetch).mock.calls[0]![1]?.body;
    expect(body).not.toContain(privateNote);
    expect(body).not.toContain(observation.feedUrl);
    expect(sentInput(body)).toStrictEqual({
      categories: [{ id: categoryId, slug: 'economy' }],
      sources: [{ id: item.sourceId, name: sourceName, domain: source.domain }],
      evidence: {
        title: observation.title,
        body: observation.body,
        url: item.url,
        source: sourceName,
        publishedAt: item.publishedAt.toISOString(),
        collectedAt: observation.observedAt.toISOString(),
      },
    });

    const [market, ...other] = await markets();
    expect(other).toEqual([]);
    expect(market).toMatchObject({
      title: draft.title,
      categoryId,
      status: 'draft',
      createdBy: actor,
      openAt: null,
      scheduledOpenAt: null,
      assignedAdminId: null,
      backgroundLinks: [item.url],
      judgementTimeZone: 'Asia/Seoul',
    });
    expect(await t.db.select().from(schema.marketSources)).toMatchObject([
      { marketId: market!.id, priority: 0, name: sourceName, url: `https://${source.domain}/` },
    ]);
    const events = await t.db.select().from(schema.marketEvents);
    expect(market!.statusEventId).toBe(events[0]!.id);
    expect(events).toMatchObject([
      {
        actorId: actor,
        marketId: market!.id,
        type: 'created',
        toStatus: 'draft',
        payload: { runId, issueId: observation.issueId },
      },
    ]);
    const history = await attempts();
    expect(history).toMatchObject([
      {
        runId,
        issueId: observation.issueId,
        itemId: item.id,
        approvalId: observation.approvalId,
        marketId: market!.id,
        lifecycle: 'active',
        retryOf: null,
        pendingTags: draft.tags,
        themeSuggestion: draft.themeSuggestion,
      },
    ]);
    expect(history[0]!.draftChecks?.length).toBeGreaterThan(0);
    expect(history[0]!.draftChecks!.some((row) => row.check === 'sourceUnreachable')).toBe(false);
    expect((await readGeneratedDraft(t.db, market!))?.generatedDraft).toMatchObject({
      runId,
      state: 'draft',
      tagsPending: true,
      proposedTags: draft.tags,
      evidence: [{ id: item.id, url: item.url, collectedAt: observation.observedAt.toISOString() }],
    });
    const logs = await receipts();
    expect(logs).toMatchObject([
      {
        id: runId,
        model: opus,
        kind: 'draft',
        trigger: 'scheduled',
        promptVersion: 'draft-v3',
        status: 'succeeded',
        result: { categoryIds: [categoryId] },
        costUsdE7: claudeCostUsdE7(opus, 300, 150),
      },
    ]);
    expect(logs[0]!.result).toStrictEqual({ categoryIds: [categoryId] });
    expect(
      JSON.stringify([market, events, history, logs], (_, value: unknown) =>
        typeof value === 'bigint' ? String(value) : value,
      ),
    ).not.toContain(observation.body);
    await expectNoPublicTags();
  });

  it('requires the exact feed, item, title and body fingerprints, issue eligibility and an open slot', async () => {
    const { observation, source } = await observe();
    const other = (await observe('수도권 신설 철도 개통 안내', false)).observation;
    for (const invalid of [
      other,
      { ...observation, title: observation.title + ' 변경' },
      { ...observation, body: observation.body + ' 변경' },
      { ...observation, body: '' },
      { ...observation, feedUrl: other.feedUrl },
      { ...observation, issueId: other.issueId },
      { ...observation, itemId: other.itemId },
      { ...observation, approvalId: other.approvalId, feedUrl: other.feedUrl },
    ])
      expect((await run(invalid)).status).toBe('deferred');
    expect((await runIssueDraft(t.db, randomUUID(), mocked, observation, () => false)).status).toBe(
      'deferred',
    );
    await t.db
      .update(schema.allowedSources)
      .set({ updatedAt: new Date(source.updatedAt.getTime() + 1_000) })
      .where(eq(schema.allowedSources.id, source.id));
    expect((await run(observation)).status).toBe('deferred');
    expect(fetch).not.toHaveBeenCalled();
    expect(await receipts()).toEqual([]);
    expect(await attempts()).toEqual([]);
    expect(await markets()).toEqual([]);
  });

  it('keeps charges for invalid outputs but creates no draft and consumes no completed day slot', async () => {
    await set(CLAUDE_DAILY_DRAFT_LIMIT.key, 1);
    const sports = await createCategory(t.db, {
      slug: 'leisure',
      nameKo: '프로야구',
      autoGenerationAllowed: true,
    });
    const parent = await createCategory(t.db, { slug: 'outdoor', nameKo: '축구' });
    const child = await createCategory(t.db, {
      slug: 'clubs',
      nameKo: '구단',
      parentId: parent.id,
      autoGenerationAllowed: true,
    });
    const cases: [string, Partial<IssueDraftCandidate>][] = [
      ['국제 통상 협상 소식', { categoryId: 2_147_483_647 }],
      ['미세먼지 대책 발표', { categoryId: sports.id }],
      ['항만 운항시간 조정', { categoryId: child.id }],
      ['공공임대주택 입주자 모집', { title: '한화 이글스가 우승할까?' }],
      ['가을 단풍 축제', { tags: ['가', '나', '다', '라', '마', '바'] }],
      ['여름철 전력 수급 현황', { closeAt: '2000-01-01T00:00:00.000Z' }],
    ];
    for (const [title, patch] of cases) {
      const { observation } = await observe(title);
      vi.mocked(fetch).mockResolvedValueOnce(reply({ ...candidate(categoryId), ...patch }));
      expect((await run(observation)).status).toBe('invalid_response');
      expect((await run(observation)).status).toBe('deferred');
    }
    expect(fetch).toHaveBeenCalledTimes(cases.length);
    for (const [, init] of vi.mocked(fetch).mock.calls) {
      expect(sentInput(init?.body)).toMatchObject({
        categories: [{ id: categoryId, slug: 'economy' }],
      });
    }
    const logs = await receipts();
    expect(logs).toHaveLength(cases.length);
    for (const row of logs)
      expect(row).toMatchObject({
        status: 'invalid_response',
        result: null,
        inputTokens: 300,
        outputTokens: 150,
        costUsdE7: claudeCostUsdE7(opus, 300, 150),
      });
    expect(await markets()).toEqual([]);
    await expectNoPublicTags();
    vi.mocked(fetch).mockResolvedValueOnce(reply(candidate(categoryId)));
    expect((await run((await observe()).observation)).status).toBe('succeeded');
  });

  it.each(['disable', 'daily', 'monthly', 'count'] as const)(
    'checks %s after waiting for the feed and before authorizing an Opus charge',
    async (change) => {
      const { observation, source } = await observe();
      let pending!: ReturnType<typeof run>;
      await t.db.transaction(async (tx) => {
        await tx
          .select({ id: schema.allowedSources.id })
          .from(schema.allowedSources)
          .where(eq(schema.allowedSources.id, source.id))
          .for('update');
        pending = run(observation);
        await waitForLockWaiter(t.db.$client, 'draft waits for approved source');
        if (change === 'disable') await set(keys.enabled.key, false);
        else if (change === 'count') await set(CLAUDE_DAILY_DRAFT_LIMIT.key, 1, 'test');
        else await set((change === 'daily' ? keys.dailyUsd : keys.monthlyUsd).key, 0.1);
      });
      const stopped = change === 'disable' || change === 'count';
      expect(await pending).toMatchObject(
        stopped ? { status: 'deferred', scope: 'scan' } : { status: 'budget_blocked' },
      );
      expect(fetch).not.toHaveBeenCalled();
      expect(await attempts()).toHaveLength(0);
      expect((await receipts()).some((row) => row.reservedUsdE7 > 0n)).toBe(false);
    },
  );

  it('tells a used-up cap from one too small for this draft, with one record until another starts', async () => {
    await set(keys.dailyUsd.key, 0.45);
    const large = (await observe('항만 운항시간 조정', true, ' 자료'.repeat(5_000))).observation;
    const small = (await observe()).observation;
    const next = (await observe('과학 위성 발사 예정')).observation;
    const first = await run(large);
    expect(first).toMatchObject({ status: 'budget_blocked', exhausted: false });
    expect(await run(large)).toEqual(first);
    expect(await receipts()).toMatchObject([{ id: first.runId, status: 'budget_blocked' }]);
    // This answer costs just over 0.1 USD.
    vi.mocked(fetch).mockResolvedValueOnce(reply(candidate(categoryId), 5_000));
    expect((await run(small)).status).toBe('succeeded');
    const second = await run(large);
    expect(second).toMatchObject({ status: 'budget_blocked', exhausted: false });
    expect(second.runId).not.toBe(first.runId);
    await set(keys.dailyUsd.key, 0.1);
    expect(await run(next)).toEqual({ ...second, exhausted: true });
    expect(await receipts()).toHaveLength(3);
    expect(fetch).toHaveBeenCalledOnce();
    const alerts = await t.db.select().from(schema.adminAlerts);
    expect(alerts.filter((row) => row.type === 'claude_budget_limit')).toMatchObject([
      { params: { period: 'daily', reason: 'insufficient_headroom' } },
      { params: { period: 'daily', reason: 'reached' } },
    ]);
  });

  it('reserves the last daily slot in flight and leaves deferred work available for a later scan', async () => {
    const first = (await observe()).observation;
    const second = (await observe('과학 위성 발사 예정')).observation;
    const firstId = randomUUID();
    const secondId = randomUUID();
    await set(CLAUDE_DAILY_DRAFT_LIMIT.key, 1, 'test');
    expect((await run(first, firstId)).status).toBe('deferred');
    await set(CLAUDE_DAILY_DRAFT_LIMIT.key, 1);
    const release = Promise.withResolvers<Response>();
    vi.mocked(fetch).mockReturnValueOnce(release.promise);
    const pending = run(first, firstId);
    try {
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
      expect(await run(first, firstId)).toStrictEqual({ runId: firstId, status: 'running' });
      expect((await run(second, secondId)).status).toBe('deferred');
      expect(await receipts()).toHaveLength(1);
    } finally {
      release.resolve(reply(candidate(categoryId)));
    }
    expect((await pending).status).toBe('succeeded');
    expect(await run(second, secondId)).toMatchObject({ status: 'deferred', scope: 'scan' });
    expect(await attempts()).toHaveLength(1);
    const { endDay } = claudePeriods((await attempts())[0]!.generatedAt!);
    await t.db.transaction(async (tx) => {
      expect(await draftSlotAvailable(tx, new Date(endDay.getTime() - 1), false)).toBe(false);
      expect(await draftSlotAvailable(tx, endDay, false)).toBe(true);
    });
    await set(CLAUDE_DAILY_DRAFT_LIMIT.key, 2);
    vi.mocked(fetch).mockResolvedValueOnce(reply(candidate(categoryId)));
    expect((await run(second, secondId)).status).toBe('succeeded');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(await markets()).toHaveLength(2);
  });

  it('recognizes a failed scheduled draft of an already urgent issue, without an alert on replay', async () => {
    const { observation } = await observe();
    const now = new Date();
    const [request] = await t.db
      .insert(schema.urgentIssueRequests)
      .values({
        adminId,
        kind: 'keyword',
        claimedAt: now,
        finishedAt: now,
      })
      .returning();
    await t.db.insert(schema.urgentIssueResults).values({
      requestId: request!.id,
      issueId: observation.issueId,
      reason: 'no_draft',
    });
    const result = await run(observation);
    expect(result.status).toBe('provider_error');
    expect(await run(observation, result.runId)).toEqual(result);
    expect(fetch).toHaveBeenCalledOnce();
    const alerts = await t.db.select().from(schema.adminAlerts);
    expect(alerts).toMatchObject([
      {
        type: 'generation_failed',
        eventKey: 'claude:' + result.runId,
        urgency: 'urgent',
      },
    ]);
    expect(alerts[0]!.params).toStrictEqual({
      kind: 'draft',
      issueId: observation.issueId,
      urgent: true,
      reason: 'provider_error',
    });
    expect(await t.db.select().from(schema.adminAlertDeliveries)).toMatchObject([
      { alertId: alerts[0]!.id, recipientId: adminId, channel: 'sms', status: 'pending' },
    ]);
  });

  it.each(['explicit request', 'scheduled grade 1'] as const)(
    'keeps urgent dispatch provenance across crash recovery (%s)',
    async (mode) => {
      const scheduled = mode === 'scheduled grade 1';
      const title = '중앙은행 기준금리 결정 발표';
      const now = Date.now();
      const linked = scheduled
        ? await createMarket(t.db, {
            createdBy: adminId,
            title: title + ' 예정',
            openAt: new Date(now - 3_600_000),
            scheduledOpenAt: new Date(now - 3_600_000),
            closeAt: new Date(now + 3_600_000),
          })
        : null;
      const { observation } = scheduled ? await observe(title, false) : await observe();
      const issue = async () => (await readIssueQueue(t.db, observation.issueId))[0];
      expect((await issue())?.urgent).toBe(scheduled);
      if (linked) expect(await issue()).toMatchObject({ grade: 1, marketId: linked.id });
      const id = randomUUID();
      const late = Promise.withResolvers<Response>();
      vi.mocked(fetch).mockReturnValueOnce(late.promise);
      // Age the reservation before insert, since the receipt is immutable.
      const admission = vi
        .spyOn(db, 'clockTimestamp')
        .mockResolvedValue(new Date(Date.now() - 16 * 60_000));
      const pending = runIssueDraft(t.db, id, mocked, observation, active, !scheduled);
      try {
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
        expect(await receipts()).toMatchObject([
          { id, promptVersion: 'draft-v3-urgent', status: 'running' },
        ]);
        expect(await t.db.select().from(schema.urgentIssueResults)).toEqual([]);
        if (linked) {
          await updateMarketRules(t.db, linked.id, { closeAt: new Date(now - 60_000) });
          expect((await issue())?.urgent).toBe(false);
        }
        await recoverAbandonedRuns(t.db);
        await recoverAbandonedRuns(t.db);
      } finally {
        admission.mockRestore();
        late.resolve(reply(candidate(categoryId)));
        await pending;
      }
      expect(await pending).toEqual({ runId: id, status: 'provider_error' });
      expect(await run(observation, id)).toEqual({ runId: id, status: 'provider_error' });
      expect(fetch).toHaveBeenCalledOnce();
      expect((await markets()).map((market) => market.id)).toEqual(linked ? [linked.id] : []);
      const sent = vi.mocked(fetch).mock.calls[0]![1]!.body as string;
      const reservedUsdE7 = claudeCostUsdE7(opus, Buffer.byteLength(sent) + 8_192, 16_000);
      expect(await receipts()).toMatchObject([
        { id, status: 'provider_error', costUsdE7: null, reservedUsdE7 },
      ]);
      const alerts = await t.db.select().from(schema.adminAlerts);
      expect(alerts).toMatchObject([
        {
          type: 'generation_failed',
          eventKey: 'claude:' + id,
          urgency: 'urgent',
          params: { kind: 'draft', urgent: true, reason: 'provider_error' },
        },
      ]);
      expect(await t.db.select().from(schema.adminAlertDeliveries)).toMatchObject([
        { alertId: alerts[0]!.id, recipientId: adminId, channel: 'sms', status: 'pending' },
      ]);
    },
  );

  it('identifies malformed provider output separately from rejection at local settlement', async () => {
    const { observation } = await observe();
    vi.mocked(fetch).mockResolvedValueOnce(
      reply({ ...candidate(categoryId), tags: ['a', 'b', 'c', 'd', 'e', 'f'] }),
    );
    const { runId, status } = await run(observation);
    expect(status).toBe('invalid_response');
    expect(await t.db.select().from(schema.adminAlerts)).toMatchObject([
      {
        type: 'generation_failed',
        eventKey: 'claude:' + runId,
        params: { kind: 'draft', urgent: false, reason: 'invalid_response' },
      },
    ]);
  });

  it('does not pay again for the same failed body at a second canonical URL', async () => {
    const { observation } = await observe();
    const { observation: reprint } = await observe(observation.title, false);
    expect(reprint.itemId).not.toBe(observation.itemId);
    expect(reprint.issueId).toBe(observation.issueId);
    expect((await run(observation)).status).toBe('provider_error');
    expect(await run(reprint)).toMatchObject({ status: 'deferred', scope: 'observation' });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await attempts()).toHaveLength(1);
  });

  it('tries a report again after provider failures, three times, and once more when an admin asks', async () => {
    const { observation } = await observe();
    const { issueId } = observation;
    const failures: string[] = [];
    for (const minutes of [90, 60, 30]) {
      const failed = await runEarlier(minutes, observation);
      expect(failed.status).toBe('provider_error');
      // Claude answers somebody else in between, so this is no outage.
      const at = new Date(Date.now() - (minutes - 5) * 60_000);
      await t.db.insert(schema.claudeRuns).values({
        id: randomUUID(),
        kind: 'weekly',
        trigger: 'scheduled',
        model: opus,
        promptVersion: 'weekly-v1',
        fake: false,
        status: 'invalid_response',
        reservedUsdE7: 1n,
        costUsdE7: 1n,
        inputTokens: 1,
        outputTokens: 1,
        startedAt: at,
        finishedAt: at,
      });
      failures.push(failed.runId);
    }
    expect(await t.db.select().from(schema.claudeOutages)).toEqual([]);
    expect(await run(observation)).toMatchObject({ status: 'deferred', scope: 'observation' });
    expect(fetch).toHaveBeenCalledTimes(3);
    // Only the last failure needs somebody.
    const alerts = await t.db.select().from(schema.adminAlerts);
    expect(alerts.map((row) => row.eventKey)).toEqual(['claude:' + failures[2]!]);

    const failed = { reason: 'provider_error', retryRequestedAt: null };
    expect(await readFailedDraft(t.db, issueId)).toMatchObject({ runId: failures[2], ...failed });
    expect(await askAgain(issueId, failures[1]!)).toBe(false);
    const clicks = [askAgain(issueId, failures[2]!), askAgain(issueId, failures[2]!)];
    expect((await Promise.all(clicks)).sort()).toEqual([false, true]);
    expect(await retryActions()).toMatchObject([
      {
        adminId,
        type: 'issue_draft_retry',
        targetType: 'issue_group',
        targetId: issueId,
        payload: { runId: failures[2], failure: 'provider_error' },
      },
    ]);
    // The admin asked for a report collected from now on.
    expect((await run(observation)).status).toBe('deferred');
    const fresh = { ...observation, observedAt: new Date(Date.now() + 1_000) };
    vi.mocked(fetch).mockResolvedValueOnce(reply(candidate(categoryId)));
    const last = await run(fresh);
    expect(last.status).toBe('succeeded');
    expect((await receipts()).find((row) => row.id === last.runId)).toMatchObject({
      trigger: 'manual',
    });
    expect(await readFailedDraft(t.db, issueId)).toBeNull();
    expect(await askAgain(issueId, last.runId)).toBe(false);
  });

  it('waits a while before it tries the same report again', async () => {
    const { observation } = await observe();
    expect((await runEarlier(10, observation)).status).toBe('provider_error');
    expect(await run(observation)).toMatchObject({ status: 'deferred', scope: 'observation' });
    expect(fetch).toHaveBeenCalledOnce();
    expect(await t.db.select().from(schema.adminAlerts)).toEqual([]);
  });

  it('spends once more after an unusable answer for each request of an admin', async () => {
    const { observation } = await observe();
    const { issueId } = observation;
    const unusable = () => reply({ ...candidate(categoryId), closeAt: '2000-01-01T00:00:00.000Z' });
    vi.mocked(fetch).mockImplementation(() => Promise.resolve(unusable()));
    const first = await runEarlier(60, observation);
    expect(first.status).toBe('invalid_response');
    expect((await run(observation)).status).toBe('deferred');
    expect(await askAgain(issueId, first.runId)).toBe(true);
    const fresh = { ...observation, observedAt: new Date(Date.now() + 1_000) };
    const second = await run(fresh);
    expect(second.status).toBe('invalid_response');
    expect((await run(fresh)).status).toBe('deferred');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(await askAgain(issueId, first.runId)).toBe(false);
    expect(await askAgain(issueId, second.runId)).toBe(true);
    // The limits apply to a request as to any other draft.
    await set(CLAUDE_DAILY_DRAFT_LIMIT.key, 1, 'test');
    expect(await run({ ...observation, observedAt: new Date(Date.now() + 2_000) })).toMatchObject({
      status: 'deferred',
      scope: 'scan',
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  const openChecks = async () =>
    (await attempts())[0]!.draftChecks!.flatMap((row) => (row.passed ? [] : [row.check]));

  async function official(domain: string, name: string, change: { enabled?: boolean } = {}) {
    const [row] = await t.db
      .insert(schema.allowedSources)
      .values({
        domain,
        name,
        kind: 'official',
        enabled: true,
        expectedIntervalMinutes: 60,
        updatedAt: new Date(),
        ...change,
      })
      .returning();
    return row!.id;
  }

  it('cites the registered official sources Claude chose, never the report itself', async () => {
    const { observation, item, source } = await observe();
    const bank = await official('bok.or.kr', '한국은행');
    const statistics = await official('kostat.go.kr', '국가데이터처');
    const twin = await official('data.bok.or.kr', '한국은행 통계');
    const off = await official('moef.go.kr', '기획재정부', { enabled: false });
    vi.mocked(fetch).mockImplementationOnce(async (_url, init) => {
      const { sources } = sentInput(init?.body) as { sources: { id: number }[] };
      expect(sources.map(({ id }) => id)).toEqual([source.id, bank, statistics, twin]);
      expect(sources.map(({ id }) => id)).not.toContain(off);
      // It stops being official before the answer arrives.
      await t.db
        .update(schema.allowedSources)
        .set({ kind: 'wire' })
        .where(eq(schema.allowedSources.id, twin));
      return reply({
        ...candidate(categoryId),
        primarySourceId: bank,
        fallbackSourceIds: [twin, statistics],
        fallbackCondition: '한국은행 누리집을 볼 수 없을 때 확인한다.',
      });
    });
    expect((await run(observation)).status).toBe('succeeded');
    const [market] = await markets();
    expect(market).toMatchObject({
      backgroundLinks: [item.url],
      fallbackCondition: '한국은행 누리집을 볼 수 없을 때 확인한다.',
    });
    const cited = await t.db
      .select()
      .from(schema.marketSources)
      .orderBy(schema.marketSources.priority);
    expect(cited).toMatchObject([
      { priority: 0, name: '한국은행', url: 'https://bok.or.kr/' },
      { priority: 1, name: '국가데이터처', url: 'https://kostat.go.kr/' },
    ]);
    expect(await openChecks()).not.toContain('sourceUrl');
  });

  it('cites no source that was turned off while Claude answered', async () => {
    const { observation } = await observe();
    const [bank, statistics, weather] = [
      await official('bok.or.kr', '한국은행'),
      await official('kostat.go.kr', '국가데이터처'),
      await official('kma.go.kr', '기상청'),
    ];
    vi.mocked(fetch).mockImplementationOnce(async () => {
      await t.db
        .update(schema.allowedSources)
        .set({ enabled: false })
        .where(inArray(schema.allowedSources.id, [bank, statistics]));
      return reply({
        ...candidate(categoryId),
        primarySourceId: bank,
        fallbackSourceIds: [statistics, weather],
        fallbackCondition: '한국은행 누리집을 볼 수 없을 때 확인한다.',
      });
    });
    expect((await run(observation)).status).toBe('succeeded');
    expect(await t.db.select().from(schema.marketSources)).toMatchObject([
      { priority: 1, name: '기상청', url: 'https://kma.go.kr/' },
    ]);
    expect(await openChecks()).toContain('sourceUrl');
  });

  it('leaves the judgement source open when no official source fits', async () => {
    const { observation } = await observe();
    vi.mocked(fetch).mockResolvedValueOnce(reply(candidate(categoryId)));
    expect((await run(observation)).status).toBe('succeeded');
    expect(await t.db.select().from(schema.marketSources)).toEqual([]);
    expect(await openChecks()).toContain('sourceUrl');
  });

  it('tells Claude the lead time, and keeps a draft that misses it for the reviewer', async () => {
    await set(LEAD_CLOSE_GAP_SETTING.key, 120);
    const { observation } = await observe();
    const draft = candidate(categoryId);
    draft.scheduledAnnouncementAt = new Date(Date.parse(draft.closeAt) + 60 * 60_000).toISOString();
    vi.mocked(fetch).mockResolvedValueOnce(reply(draft));
    expect((await run(observation)).status).toBe('succeeded');
    expect(vi.mocked(fetch).mock.calls[0]![1]!.body).toContain('at least 120 minutes before');
    expect(await markets()).toMatchObject([{ closeAt: new Date(draft.closeAt) }]);
    expect(await openChecks()).toContain('leadClose');
  });

  async function dismiss(issueId: string, marketId: string, createdAt?: Date) {
    const [row] = await t.db
      .insert(schema.issueQuestionDismissals)
      .values({ issueId, marketId, adminId, reason: privateNote, createdAt })
      .returning();
    return row!.createdAt;
  }

  it('allows one fresh observation after dismissal of a match found only in a paid response (#443)', async () => {
    const { observation, item } = await observe();
    const { issueId } = observation;
    const original = { ...observation, observedAt: item.collectedAt };
    const draft = candidate(categoryId);
    const live = await createMarket(t.db, { title: draft.title });
    expect(live.title).not.toBe(observation.title);
    vi.mocked(fetch).mockResolvedValueOnce(reply(draft));
    const blocked = await run(original);
    expect(blocked.status).toBe('invalid_response');
    expect(await receipts()).toMatchObject([
      { id: blocked.runId, costUsdE7: claudeCostUsdE7(opus, 300, 150), result: null },
    ]);
    expect(await attempts()).toMatchObject([{ runId: blocked.runId, marketId: null }]);
    expect(await markets()).toMatchObject([{ id: live.id, status: 'open' }]);
    expect(await t.db.select().from(schema.issueQuestionCandidates)).toMatchObject([
      { issueId, marketId: live.id, basis: 'title' },
    ]);
    expect(await t.db.select().from(schema.issueDraftMatchBlocks)).toEqual([
      { issueId, marketId: live.id, runId: blocked.runId },
    ]);
    expect((await run(original)).status).toBe('deferred');

    const dismissedAt = await dismiss(issueId, live.id);
    for (const observedAt of [original.observedAt, dismissedAt]) {
      expect((await run({ ...observation, observedAt })).status).toBe('deferred');
    }
    expect(fetch).toHaveBeenCalledOnce();
    expect(await receipts()).toHaveLength(1);

    const fresh = { ...observation, observedAt: new Date(dismissedAt.getTime() + 1) };
    vi.mocked(fetch).mockResolvedValueOnce(reply(draft));
    const results = await Promise.all([run(fresh), run(fresh)]);
    expect(results.map((result) => result.status).sort()).toEqual(['deferred', 'succeeded']);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(await receipts()).toHaveLength(2);
    const generated = (await markets()).filter((row) => row.id !== live.id);
    expect(generated).toMatchObject([{ title: draft.title, status: 'draft', createdBy: actor }]);
    expect(await readIssueQueue(t.db, issueId)).toMatchObject([
      { generatedMarketId: generated[0]!.id, stageReview: { sameQuestionMarketIds: [] } },
    ]);
  });

  it('requires an observation after the last dismissal when two matching headlines open in flight (#443)', async () => {
    const { observation } = await observe();
    const { issueId, title } = observation;
    vi.mocked(fetch).mockImplementationOnce(async () => {
      await createMarket(t.db, { title });
      await createMarket(t.db, { title: title + '?' });
      return reply(candidate(categoryId));
    });
    const blocked = await run(observation);
    expect(blocked.status).toBe('invalid_response');
    const ids = (await markets()).map((row) => row.id).sort();
    expect(ids).toHaveLength(2);
    const blocks = await t.db.select().from(schema.issueDraftMatchBlocks);
    expect(blocks).toHaveLength(2);
    for (const marketId of ids)
      expect(blocks).toContainEqual({ runId: blocked.runId, issueId, marketId });

    const first = await dismiss(issueId, ids[0]!);
    const between = { ...observation, observedAt: new Date(first.getTime() + 1) };
    expect((await run(between)).status).toBe('deferred');
    const last = await dismiss(issueId, ids[1]!, new Date(first.getTime() + 2));
    expect((await run(between)).status).toBe('deferred');
    expect(fetch).toHaveBeenCalledOnce();
    vi.mocked(fetch).mockResolvedValueOnce(reply(candidate(categoryId)));
    const fresh = { ...observation, observedAt: new Date(last.getTime() + 1) };
    expect((await run(fresh)).status).toBe('succeeded');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('a closed, undismissed second match cannot authorize new spending (#443)', async () => {
    const { observation } = await observe();
    const draft = candidate(categoryId);
    const first = await createMarket(t.db, { title: draft.title });
    const earlier = new Date(Date.now() - 3_600_000);
    const other = await createMarket(t.db, {
      title: draft.title,
      openAt: earlier,
      scheduledOpenAt: earlier,
    });
    vi.mocked(fetch).mockResolvedValueOnce(reply(draft));
    expect((await run(observation)).status).toBe('invalid_response');
    expect(await t.db.select().from(schema.issueDraftMatchBlocks)).toHaveLength(2);
    const at = await dismiss(observation.issueId, first.id);
    await updateMarketRules(t.db, other.id, { closeAt: new Date(Date.now() - 60_000) });
    expect((await run({ ...observation, observedAt: new Date(at.getTime() + 1) })).status).toBe(
      'deferred',
    );
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('an invalid close during a concurrent title match never creates a retry exception (#443)', async () => {
    const { observation } = await observe();
    vi.mocked(fetch).mockImplementationOnce(async () => {
      await createMarket(t.db, { title: observation.title });
      return reply({ ...candidate(categoryId), closeAt: '2000-01-01T00:00:00.000Z' });
    });
    expect((await run(observation)).status).toBe('invalid_response');
    expect(await t.db.select().from(schema.issueQuestionCandidates)).toHaveLength(1);
    expect(await t.db.select().from(schema.issueDraftMatchBlocks)).toEqual([]);
  });

  it('does not reopen an unrelated invalid response when a different match is dismissed (#443)', async () => {
    const { observation } = await observe();
    const { issueId } = observation;
    vi.mocked(fetch).mockResolvedValueOnce(
      reply({ ...candidate(categoryId), closeAt: '2000-01-01T00:00:00.000Z' }),
    );
    expect((await run(observation)).status).toBe('invalid_response');
    expect(await t.db.select().from(schema.issueQuestionCandidates)).toEqual([]);
    expect(await t.db.select().from(schema.issueDraftMatchBlocks)).toEqual([]);
    const live = await createMarket(t.db, { title: '한국은행 정례 회의가 연기될까?' });
    await t.db
      .insert(schema.issueQuestionCandidates)
      .values({ issueId, marketId: live.id, basis: 'classification' });
    const dismissedAt = await dismiss(issueId, live.id);
    const fresh = { ...observation, observedAt: new Date(dismissedAt.getTime() + 1) };
    expect((await run(fresh)).status).toBe('deferred');
    expect(fetch).toHaveBeenCalledOnce();
    expect(await attempts()).toHaveLength(1);
    expect(await markets()).toMatchObject([{ id: live.id }]);
  });

  it.each(['admission', 'settlement'] as const)(
    'rechecks a linked market that closes during %s',
    async (phase) => {
      const now = Date.now();
      const title = '중앙은행 기준금리 결정 발표';
      const linked = await createMarket(t.db, {
        title: title + ' 예정',
        openAt: new Date(now - 3_600_000),
        scheduledOpenAt: new Date(now - 3_600_000),
        closeAt: new Date(now + 3_600_000),
      });
      const { observation } = await observe(title, false);
      vi.mocked(fetch).mockResolvedValueOnce(reply(candidate(categoryId)));
      let pending!: ReturnType<typeof run>;
      await t.db.transaction(async (tx) => {
        if (phase === 'admission') {
          await lockReleaseSettings(tx, [keys.enabled.key], 'write');
        } else {
          await tx
            .select({ id: schema.categories.id })
            .from(schema.categories)
            .where(eq(schema.categories.id, categoryId))
            .for('update');
        }
        pending = run(observation);
        await waitForLockWaiter(t.db.$client, 'draft waits for ' + phase);
        await tx.execute(sql`SELECT set_config('buddha.rule_supplement', ${linked.id}, true)`);
        await tx
          .update(schema.markets)
          .set({ closeAt: new Date(now - 60_000) })
          .where(eq(schema.markets.id, linked.id));
      });
      expect((await pending).status).toBe(phase === 'admission' ? 'deferred' : 'invalid_response');
      expect(fetch).toHaveBeenCalledTimes(phase === 'admission' ? 0 : 1);
      expect(await markets()).toHaveLength(1);
    },
  );

  it('serializes concurrent observations and requires an explicit single-use request after discard', async () => {
    const { observation } = await observe();
    const reprint = (await observe(observation.title, false)).observation;
    expect(reprint.issueId).toBe(observation.issueId);
    expect(reprint.itemId).not.toBe(observation.itemId);
    const generate = (article = observation) =>
      runIssueDraft(t.db, randomUUID(), fake, article, active);
    const results = await Promise.all([generate(), generate(reprint)]);
    expect(results.map((r) => r.status).sort()).toEqual(['deferred', 'succeeded']);
    const runId = results.find((r) => r.status === 'succeeded')!.runId;
    const [market] = await markets();
    const change = (action: 'discard' | 'request') =>
      t.db.transaction((tx) =>
        changeDraftGeneration(tx, adminId, market!.id, {
          runId,
          action,
          lifecycleRevision: action === 'request' ? 1 : 0,
          version: market!.contentVersion,
          reason: privateNote,
        }),
      );
    expect(await change('request')).toBe(false);
    expect(await change('discard')).toBe(true);
    expect((await generate()).status).toBe('deferred');
    expect(await change('request')).toBe(true);
    expect((await generate()).status).toBe('deferred');
    const replacement = await generate({
      ...observation,
      observedAt: new Date(Date.now() + 1_000),
    });
    expect(replacement.status).toBe('succeeded');
    expect((await generate()).status).toBe('deferred');
    expect(await runIssueDraft(t.db, runId, fake, observation, active)).toEqual({
      runId,
      status: 'succeeded',
    });
    const current = (await markets()).find((row) => row.id !== market!.id)!;
    expect(await similarMarketIds(t.db, current)).toEqual([]);
    const history = await attempts();
    expect(history).toHaveLength(2);
    expect(history.find((row) => row.runId === runId)).toMatchObject({
      lifecycle: 'replaced',
      marketId: market!.id,
    });
    expect(history.find((row) => row.runId === replacement.runId)).toMatchObject({
      lifecycle: 'active',
      retryOf: market!.id,
    });
    expect((await receipts()).find((row) => row.id === replacement.runId)).toMatchObject({
      trigger: 'manual',
    });
    expect(await markets()).toHaveLength(2);
    expect(fetch).not.toHaveBeenCalled();
    await expectNoPublicTags();
  });

  it('keeps the charge for an abandoned request and rejects late replies and stale admin replays', async () => {
    const { observation } = await observe();
    vi.mocked(fetch).mockResolvedValueOnce(reply(candidate(categoryId)));
    const first = await run(observation);
    expect(first.status).toBe('succeeded');
    const [market] = await markets();
    const change = (action: 'discard' | 'request', lifecycleRevision: number) =>
      t.db.transaction((tx) =>
        changeDraftGeneration(tx, adminId, market!.id, {
          runId: first.runId,
          action,
          lifecycleRevision,
          version: market!.contentVersion,
          reason: privateNote,
        }),
      );
    expect(await change('discard', 0)).toBe(true);
    expect(await change('request', 1)).toBe(true);
    const id = randomUUID();
    const startedAt = new Date(Date.now() - 16 * 60_000);
    const reservedUsdE7 = 3_700_000n;
    await t.db.insert(schema.claudeRuns).values({
      id,
      startedAt,
      reservedUsdE7,
      kind: 'draft',
      trigger: 'manual',
      model: opus,
      promptVersion: 'draft-v3',
      fake: false,
      status: 'running',
    });
    const { issueId, itemId, approvalId } = observation;
    await t.db.insert(schema.issueDraftRuns).values({
      runId: id,
      issueId,
      itemId,
      approvalId,
      observedAt: startedAt,
      retryOf: market!.id,
    });
    await recoverAbandonedRuns(t.db);
    await recoverAbandonedRuns(t.db);
    expect(await t.db.select().from(schema.adminAlerts)).toMatchObject([
      {
        type: 'generation_failed',
        eventKey: 'claude:' + id,
        urgency: 'regular',
        params: { kind: 'draft', urgent: false, reason: 'provider_error' },
      },
    ]);
    expect((await receipts()).find((row) => row.id === id)).toMatchObject({
      status: 'provider_error',
      costUsdE7: null,
      reservedUsdE7,
    });
    expect((await attempts()).find((row) => row.runId === first.runId)).toMatchObject({
      lifecycle: 'discarded',
      lifecycleRevision: 3,
      requestedAt: null,
    });
    expect(await change('request', 1)).toBe(false);
    expect(await change('request', 3)).toBe(true);
    expect(await t.db.transaction((tx) => finishIssueDraft(tx, id, candidate(categoryId)))).toBe(
      false,
    );
    expect((await attempts()).find((row) => row.runId === first.runId)?.lifecycle).toBe(
      'requested',
    );
    vi.mocked(fetch).mockResolvedValueOnce(reply(candidate(categoryId)));
    expect((await run({ ...observation, observedAt: new Date(Date.now() + 1_000) })).status).toBe(
      'succeeded',
    );
    expect(await markets()).toHaveLength(2);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each(['source', 'category'] as const)(
    'rechecks the %s after dispatch, before saving',
    async (change) => {
      const { observation, source } = await observe();
      vi.mocked(fetch).mockImplementationOnce(async () => {
        if (change === 'source') {
          await t.db
            .update(schema.allowedSources)
            .set({ enabled: false })
            .where(eq(schema.allowedSources.id, source.id));
        } else {
          await t.db
            .update(schema.categories)
            .set({ autoGenerationAllowed: false })
            .where(eq(schema.categories.id, categoryId));
        }
        return reply(candidate(categoryId));
      });
      const result = await run(observation);
      expect(result.status).toBe('invalid_response');
      expect(await t.db.select().from(schema.adminAlerts)).toMatchObject([
        {
          type: 'generation_failed',
          eventKey: 'claude:' + result.runId,
          params: { kind: 'draft', urgent: false, reason: 'draft_rejected' },
        },
      ]);
      expect(await receipts()).toMatchObject([
        { status: 'invalid_response', result: null, costUsdE7: claudeCostUsdE7(opus, 300, 150) },
      ]);
      expect(await attempts()).toMatchObject([{ marketId: null, pendingTags: null }]);
      expect(await markets()).toEqual([]);
      await expectNoPublicTags();
    },
  );
});
