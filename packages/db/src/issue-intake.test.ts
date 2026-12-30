import { createHash, randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureAutomationAccount } from './account-types.js';
import { attachIssue as attach, existingIssue, readArticleReceipt } from './issue-intake.js';
import { lockIssue, readDraftQueue, readIssueQueue } from './issue-queue.js';
import { issueBlocksOpening, reviewGeneratedQuestion } from './issue-review.js';
import { recordIssueStage, rememberMatchingQuestions } from './issue-stages.js';
import {
  allowedSources,
  calendarEventAdmins,
  calendarEventSources,
  calendarEvents,
  claudeOutages,
  claudeRuns,
  collectedItems,
  collectionObservations,
  collectionRuns,
  issueEvidence,
  issueGroups,
  issuePromotions,
  issueQuestionCandidates,
  issueStageDecisions,
  sourceArticleApprovals,
  urgentIssueRequests,
  urgentIssueResults,
} from './schema/index.js';
import { createCategory, createMarket, createUser, updateMarketRules } from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';

const skipped = { classification: 'skipped_unapproved' } as const;
const published = new Date('2026-11-19T00:00:00.000Z');
const minutesLater = (minutes: number) => new Date(published.getTime() + minutes * 60_000);
type Item = typeof collectedItems.$inferSelect;

async function attachIssue(...input: Parameters<typeof attach>) {
  const id = await attach(...input);
  if (!id) throw new Error('unexpected pending classification');
  return id;
}

describe.skipIf(!hasTestDb())('issue intake and current draft eligibility (#439)', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
  });

  // Each article has its own publisher unless the stored credit or fingerprint connects it.
  async function article(
    title: string,
    minutes = 1,
    fields: Partial<
      Pick<Item, 'collectedAt' | 'fingerprint' | 'publishedAt' | 'sourceCategoryId' | 'wire'>
    > = {},
  ) {
    const domain = randomUUID() + '.example';
    const [source] = await t.db
      .insert(allowedSources)
      .values({
        domain,
        name: domain,
        kind: 'official',
        enabled: true,
        feedUrl: 'https://' + domain + '/rss',
        expectedIntervalMinutes: 60,
      })
      .returning();
    const url = 'https://' + domain + '/article';
    const [item] = await t.db
      .insert(collectedItems)
      .values({
        sourceKind: 'official',
        sourceName: domain,
        sourceId: source!.id,
        title,
        titleFingerprint: createHash('sha256').update(title).digest('hex'),
        url,
        canonicalUrl: url,
        publishedAt: published,
        collectedAt: minutesLater(minutes),
        excerpt: '짧은 요약',
        fingerprint: createHash('sha256').update(url).digest('hex'),
        ...fields,
      })
      .returning();
    return item!;
  }

  const eligible = async (id: string) => (await readDraftQueue(t.db, [id])).length === 1;

  async function approvalFor(item: Item) {
    const [source] = await t.db
      .select()
      .from(allowedSources)
      .where(eq(allowedSources.id, item.sourceId!));
    return {
      sourceId: source!.id,
      sourceUpdatedAt: source!.updatedAt,
      feedUrl: source!.feedUrl!,
      reason: '공개 자료 검토 완료',
    };
  }

  // An article-v2 run can settle before a crash prevents attaching its
  // evidence. The next worker has only these structured fields and the item.
  async function classifiedReceipt(
    item: Item,
    matches: Partial<
      Pick<
        typeof claudeRuns.$inferInsert,
        | 'articleStage'
        | 'articleResultKnown'
        | 'matchedIssueId'
        | 'matchedMarketId'
        | 'sameQuestionMarketId'
      >
    >,
  ) {
    const { user } = await createUser(t.db, { role: 'admin' });
    const [approval] = await t.db
      .insert(sourceArticleApprovals)
      .values({
        ...(await approvalFor(item)),
        approvedBy: user.id,
        createdAt: sql`statement_timestamp() - interval '5 minutes'`,
      })
      .returning();
    await t.db.insert(claudeRuns).values({
      id: item.id,
      itemId: item.id,
      kind: 'classification',
      promptVersion: 'article-v2',
      trigger: 'scheduled',
      model: 'claude-haiku-5-5',
      fake: true,
      status: 'succeeded',
      reservedUsdE7: 1000n,
      costUsdE7: 300n,
      inputTokens: 10,
      outputTokens: 4,
      articleApprovalId: approval!.id,
      articleStage: 'reported',
      articleResultKnown: false,
      ...matches,
      result: { categoryIds: [] },
      startedAt: sql`statement_timestamp() - interval '4 minutes'`,
      finishedAt: sql`statement_timestamp() - interval '3 minutes'`,
    });
    return approval!.id;
  }

  async function eventFor(
    item: Item,
    options: { categoryId?: number; endsAt?: Date; keywords?: string[]; title?: string } = {},
  ) {
    const { user } = await createUser(t.db, { role: 'admin' });
    const categoryId = options.categoryId ?? (await createCategory(t.db)).id;
    return t.db.transaction(async (tx) => {
      const [event] = await tx
        .insert(calendarEvents)
        .values({
          title: options.title ?? '입시 공지',
          keywords: options.keywords ?? ['정시 모집'],
          categoryId,
          respondFrom: published,
          startsAt: minutesLater(120),
          endsAt: options.endsAt ?? minutesLater(180),
          updatedBy: user.id,
        })
        .returning();
      await tx.insert(calendarEventAdmins).values({ eventId: event!.id, adminId: user.id });
      await tx
        .insert(calendarEventSources)
        .values({ eventId: event!.id, sourceId: item.sourceId! });
      return event!;
    });
  }

  it('rejects the automation account as either the feed approver or the promoting admin', async () => {
    const { id } = await ensureAutomationAccount(t.db);
    const item = await article('해양 조사 일정 공지');
    const issueId = await attachIssue(t.db, item, skipped);
    const approval = await approvalFor(item);
    const promotion = { issueId, reason: '관련성 확인' };
    await expect(
      t.db.insert(sourceArticleApprovals).values({ ...approval, approvedBy: id }),
    ).rejects.toMatchObject({
      cause: { code: '23514', constraint: 'source_article_approvals_no_automation' },
    });
    await expect(
      t.db.insert(issuePromotions).values({ ...promotion, adminId: id }),
    ).rejects.toMatchObject({
      cause: { code: '23514', constraint: 'issue_promotions_no_automation' },
    });

    // The same complete records are legal with a human actor. Even a writer
    // with UPDATE privilege cannot replace that actor with the automation ID.
    const { user } = await createUser(t.db, { role: 'admin' });
    await t.db.insert(sourceArticleApprovals).values({ ...approval, approvedBy: user.id });
    await t.db.insert(issuePromotions).values({ ...promotion, adminId: user.id });
    await expect(
      t.asOwner('UPDATE source_article_approvals SET approved_by = $1 WHERE source_id = $2', [
        id,
        approval.sourceId,
      ]),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'source_article_approvals_no_automation',
    });
    await expect(
      t.asOwner('UPDATE issue_promotions SET admin_id = $1 WHERE issue_id = $2', [id, issueId]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'issue_promotions_no_automation' });
  });

  it('recovers the matches of an unclear stage, which needs a review for the current reports', async () => {
    // Distinct headlines and fingerprints cannot produce these matches via local grouping.
    const lead = await article('공공시설 개관 준비');
    const issueId = await attachIssue(t.db, lead, skipped);
    const item = await article('도시철도 특별 운행 안내');
    const category = await createCategory(t.db, { autoGenerationAllowed: true });
    const market = await createMarket(t.db, {
      categoryId: category.id,
      status: 'open',
      title: '봄 축제는 예정대로 개최될까?',
    });
    const { user } = await createUser(t.db, { role: 'admin' });
    const [approval] = await t.db
      .insert(sourceArticleApprovals)
      .values({
        ...(await approvalFor(item)),
        approvedBy: user.id,
        createdAt: sql`statement_timestamp() - interval '5 minutes'`,
      })
      .returning();
    await t.db.insert(claudeRuns).values({
      id: item.id,
      itemId: item.id,
      kind: 'classification',
      promptVersion: 'article-v2',
      trigger: 'scheduled',
      model: 'claude-haiku-5-5',
      fake: true,
      status: 'succeeded',
      reservedUsdE7: 1000n,
      costUsdE7: 300n,
      inputTokens: 10,
      outputTokens: 4,
      articleApprovalId: approval!.id,
      matchedIssueId: issueId,
      matchedMarketId: market.id,
      articleStage: 'unclear',
      articleResultKnown: false,
      result: { categoryIds: [category.id] },
      startedAt: sql`statement_timestamp() - interval '4 minutes'`,
      finishedAt: sql`statement_timestamp() - interval '3 minutes'`,
    });
    // A later revocation cannot erase the historical decision. Recovery only
    // links that receipt to the item, with no further provider call.
    await t.db.delete(sourceArticleApprovals).where(eq(sourceArticleApprovals.id, approval!.id));
    expect(await existingIssue(t.db, item.id)).toBeUndefined();
    expect(await attachIssue(t.db, item, { classification: 'skipped_no_body' })).toBe(issueId);
    expect(
      await t.db.select().from(issueEvidence).where(eq(issueEvidence.itemId, item.id)),
    ).toMatchObject([
      {
        itemId: item.id,
        classification: 'classified',
        runId: item.id,
        approvalId: approval!.id,
        issueId,
        marketId: market.id,
        categoryId: category.id,
      },
    ]);
    expect(await readIssueQueue(t.db)).toMatchObject([
      {
        id: issueId,
        reports: 2,
        grade: 1,
        marketId: market.id,
        stageReview: {
          stage: 'unclear',
          resultKnown: false,
          confirmed: false,
          decisionId: null,
          sameQuestionMarketIds: [],
        },
      },
    ]);
    await t.db.transaction(async (tx) => {
      await lockIssue(tx, issueId);
      await recordIssueStage(tx, user.id, issueId, {
        expectedReports: 2,
        expectedDecisionId: null,
        stage: 'considering',
        resultKnown: false,
        reason: '공식 문서에서 검토 단계임을 확인',
      });
    });
    const [decision] = await t.db.select().from(issueStageDecisions);
    expect(await readIssueQueue(t.db, issueId)).toMatchObject([
      { stageReview: { stage: 'considering', confirmed: true, decisionId: decision!.id } },
    ]);
    const followUp = await article('시설 보수 일정 안내', 3);
    await attachIssue(t.db, followUp, { ...skipped, issueId });
    expect(await readIssueQueue(t.db, issueId)).toMatchObject([
      { reports: 3, stageReview: { stage: 'unclear', confirmed: false, decisionId: decision!.id } },
    ]);
  });

  it('recovers article-v2 stage and duplicate independently of the market affected by the news', async () => {
    const item = await article('공식 점검 일정 조정 논의');
    const impact = await createMarket(t.db, { title: '여름철 전력 수요가 최대치를 넘을까?' });
    const duplicate = await createMarket(t.db, {
      status: 'paused',
      title: '시설 정기 검사를 연기한다고 공식 발표할까?',
    });
    const approvalId = await classifiedReceipt(item, {
      articleStage: 'considering',
      matchedMarketId: impact.id,
      sameQuestionMarketId: duplicate.id,
    });
    await t.db.delete(sourceArticleApprovals).where(eq(sourceArticleApprovals.id, approvalId));
    const issueId = await attachIssue(t.db, item, { classification: 'skipped_no_body' });
    expect(await attachIssue(t.db, item, skipped)).toBe(issueId);
    expect(await t.db.select().from(issueEvidence)).toMatchObject([
      { issueId, classification: 'classified', runId: item.id, approvalId, marketId: impact.id },
    ]);
    expect(await t.db.select().from(issueQuestionCandidates)).toMatchObject([
      { issueId, marketId: duplicate.id, basis: 'classification' },
    ]);
    expect(await readIssueQueue(t.db, issueId)).toMatchObject([
      {
        reports: 1,
        grade: 1,
        marketId: impact.id,
        stageReview: {
          stage: 'considering',
          resultKnown: false,
          confirmed: false,
          decisionId: null,
          sameQuestionMarketIds: [duplicate.id],
        },
      },
    ]);
  });

  it('never treats bare impact as a duplicate or lets a follow-up erase an established result', async () => {
    const impact = await createMarket(t.db, { title: '다음 달 소비자 물가가 오를까?' });
    const item = await article('대중교통 요금 인상 시행');
    await classifiedReceipt(item, {
      matchedMarketId: impact.id,
      articleStage: 'effective',
      articleResultKnown: true,
    });
    const issueId = await attachIssue(t.db, item, skipped);
    const followUp = await article('교통비 부담 관련 논의', 2);
    await classifiedReceipt(followUp, { matchedIssueId: issueId, articleStage: 'reported' });
    expect(await attachIssue(t.db, followUp, skipped)).toBe(issueId);
    expect(await t.db.select().from(issueQuestionCandidates)).toEqual([]);
    expect(await readIssueQueue(t.db, issueId)).toMatchObject([
      {
        reports: 2,
        marketId: impact.id,
        stageReview: {
          stage: 'effective',
          resultKnown: true,
          confirmed: false,
          sameQuestionMarketIds: [],
        },
      },
    ]);
  });

  it.each(['closed', 'expired'] as const)(
    'excludes a %s market even when both its title and its classification match',
    async (kind) => {
      const item = await article('기상 관측 위성 발사 일정');
      const now = Date.now();
      const market = await createMarket(t.db, {
        title: item.title,
        status: kind === 'closed' ? 'closed' : 'open',
        openAt: new Date(now - 3_600_000),
        scheduledOpenAt: new Date(now - 3_600_000),
        closeAt: new Date(now + (kind === 'expired' ? -60_000 : 3_600_000)),
      });
      await classifiedReceipt(item, { sameQuestionMarketId: market.id });
      const issueId = await attachIssue(t.db, item, skipped);
      expect(await t.db.select().from(issueQuestionCandidates)).toEqual([]);
      expect(await readIssueQueue(t.db, issueId)).toMatchObject([
        { stageReview: { stage: 'reported', sameQuestionMarketIds: [] } },
      ]);
    },
  );

  it('matches compact titles without collapsing different signs or decimal points', async () => {
    const item = await article('KOSPI 2,500선에서 −1.5% 하락할까？');
    const same = await createMarket(t.db, { title: 'ＫＯＳＰＩ2500선에서-1.5%하락할까' });
    for (const threshold of ['+1.5', '-15', '1.5']) {
      await createMarket(t.db, { title: `KOSPI 2,500선에서 ${threshold}% 하락할까?` });
    }
    const issueId = await attachIssue(t.db, item, skipped);
    expect(await t.db.select().from(issueQuestionCandidates)).toMatchObject([
      { issueId, marketId: same.id, basis: 'title' },
    ]);
  });

  it('checks earlier evidence for a market opened after intake, even for a paraphrased draft', async () => {
    const item = await article('통화정책회의가 이번에 기준금리를 올릴까?');
    const issueId = await attachIssue(t.db, item, skipped);
    expect(await t.db.select().from(issueQuestionCandidates)).toEqual([]);
    const late = await createMarket(t.db, { title: item.title });
    expect(await readIssueQueue(t.db, issueId)).toMatchObject([
      { eligible: false, stageReview: { sameQuestionMarketIds: [late.id] } },
    ]);
    expect(await t.db.select().from(issueQuestionCandidates)).toEqual([]);
    expect(
      await t.db.transaction((tx) =>
        reviewGeneratedQuestion(tx, issueId, {
          title: '다음 회의 기준금리 인상 여부는?',
          yesCondition: '기준금리 인상',
          eventDeadline: null,
        }),
      ),
    ).toBe('issue');
    expect(await t.db.select().from(issueQuestionCandidates)).toMatchObject([
      { issueId, marketId: late.id, basis: 'title' },
    ]);
  });

  it('holds the opening lock through a manual opening too', async () => {
    const manual = await createMarket(t.db, { status: 'scheduled' });
    await t.db.transaction(async (tx) => {
      expect(await issueBlocksOpening(tx, manual.id)).toBe(false);
      const { rows } = await t.db.transaction((other) =>
        other.execute(
          sql`select pg_try_advisory_xact_lock(hashtext('buddha:generated-market-open'), 0) as acquired`,
        ),
      );
      expect(rows[0]).toMatchObject({ acquired: false });
    });
  });

  it('does not link different events by a shared deadline and generic YES rule', async () => {
    const issueId = await attachIssue(t.db, await article('교육부 정례 브리핑'), skipped);
    const eventDeadline = new Date(Date.now() + 10 * 86_400_000);
    const question = { title: '교육부가 수능 연기를 공식 발표할까?', eventDeadline };
    for (const yesCondition of [
      '11월 11일까지 공식 발표가 있으면 YES.',
      '2027-11-11 18:30까지 공식 연기 발표가 나올 경우 YES.',
      '사건 기한까지 공식 발표하면 YES.',
      '기한 내 조건을 충족하면 YES.',
    ]) {
      await createMarket(t.db, {
        title: '이사회가 대표 사임을 공식 발표할까?',
        eventDeadline,
        yesCondition,
      });
      expect(
        await t.db.transaction((tx) =>
          rememberMatchingQuestions(tx, issueId, { ...question, yesCondition }),
        ),
      ).toBe(false);
    }
    const same = await createMarket(t.db, {
      eventDeadline,
      title: '교육부의 수능 일정에 변동이 있을까?',
      yesCondition: '공식 발표된 수능 일자가 변경되면 YES.',
    });
    expect(
      await t.db.transaction((tx) =>
        rememberMatchingQuestions(tx, issueId, { ...question, yesCondition: same.yesCondition }),
      ),
    ).toBe(true);
    expect(await t.db.select().from(issueQuestionCandidates)).toMatchObject([
      { issueId, marketId: same.id, basis: 'condition' },
    ]);
  });

  it('matches an identical YES condition only with the same event deadline', async () => {
    const item = await article('중앙은행 회의 일정 확정');
    const issueId = await attachIssue(t.db, item, skipped);
    const yesCondition = '기준금리가 3% 이상으로 결정되면 YES.';
    const eventDeadline = new Date(Date.now() + 10 * 86_400_000);
    const same = await createMarket(t.db, { yesCondition, eventDeadline });
    await createMarket(t.db, {
      yesCondition,
      eventDeadline: new Date(eventDeadline.getTime() + 86_400_000),
    });
    await createMarket(t.db, { yesCondition: '기준금리가 3%를 넘으면 YES.', eventDeadline });
    const matched = await t.db.transaction(async (tx) => {
      await lockIssue(tx, issueId);
      return rememberMatchingQuestions(tx, issueId, {
        title: '다음 회의에서 기준금리가 3% 이상일까?',
        yesCondition,
        eventDeadline,
      });
    });
    expect(matched).toBe(true);
    const paraphrase = await createMarket(t.db, {
      title: '기준금리가 다음 달 3% 이상일까?',
      yesCondition,
      eventDeadline,
    });
    const otherId = await attachIssue(t.db, await article('한국은행 정례 브리핑', 2), skipped);
    await t.db.transaction((tx) =>
      rememberMatchingQuestions(tx, otherId, {
        title: '한국은행이 금리를 3% 이상으로 정할까?',
        yesCondition,
        eventDeadline,
      }),
    );
    const linked = await t.db.select().from(issueQuestionCandidates);
    expect(linked).toHaveLength(2);
    expect(linked).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ issueId, marketId: same.id, basis: 'condition' }),
        expect.objectContaining({ issueId: otherId, marketId: paraphrase.id, basis: 'condition' }),
      ]),
    );
    expect(await readIssueQueue(t.db, issueId)).toMatchObject([
      { stageReview: { sameQuestionMarketIds: [same.id] } },
    ]);
  });

  it('requires a human stage reviewer and protects decision and candidate history from edits', async () => {
    const item = await article('국립공원 개방 일정 공지');
    const issueId = await attachIssue(t.db, item, skipped);
    const automation = await ensureAutomationAccount(t.db);
    const fields = {
      issueId,
      reports: 1,
      stage: 'announced' as const,
      resultKnown: true,
      reason: '공식 공지 확인',
    };
    await expect(
      t.db.insert(issueStageDecisions).values({ ...fields, adminId: automation.id }),
    ).rejects.toMatchObject({
      cause: { code: '23514', constraint: 'issue_stage_decisions_no_automation' },
    });
    const { user } = await createUser(t.db, { role: 'admin' });
    await t.db.insert(issueStageDecisions).values({ ...fields, adminId: user.id });
    await expect(
      t.asOwner('UPDATE issue_stage_decisions SET admin_id = $1 WHERE issue_id = $2', [
        automation.id,
        issueId,
      ]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'issue_stage_decisions_no_automation' });
    const market = await createMarket(t.db);
    await t.db
      .insert(issueQuestionCandidates)
      .values({ issueId, marketId: market.id, basis: 'title' });
    const denied = { cause: { code: '42501' } };
    await expect(
      t.db.update(issueStageDecisions).set({ resultKnown: false }),
    ).rejects.toMatchObject(denied);
    await expect(t.db.delete(issueStageDecisions)).rejects.toMatchObject(denied);
    await expect(
      t.db.update(issueQuestionCandidates).set({ basis: 'condition' }),
    ).rejects.toMatchObject(denied);
    await expect(t.db.delete(issueQuestionCandidates)).rejects.toMatchObject(denied);
  });

  it.each([
    ['running', 'pending'],
    ['provider_error', 'failed'],
    ['invalid_response', 'failed'],
    ['disabled', 'skipped_disabled'],
    ['no_categories', 'skipped_no_categories'],
    ['budget_blocked', 'skipped_budget'],
    ['invalid_input', 'skipped_invalid'],
  ] as const)(
    'recovers an expired %s receipt as %s with its run and source category',
    async (status, classification) => {
      const category = await createCategory(t.db);
      const item = await article('원문 보존 기간 만료', 1, { sourceCategoryId: category.id });
      const metered = status === 'invalid_response';
      const reserved = metered || status === 'running' || status === 'provider_error';
      await t.db.insert(claudeRuns).values({
        id: item.id,
        itemId: item.id,
        kind: 'classification',
        promptVersion: 'article-v2',
        trigger: 'scheduled',
        model: 'claude-haiku-5-5',
        fake: true,
        status,
        failure: status === 'provider_error' ? 'timeout' : null,
        reservedUsdE7: reserved ? 1000n : 0n,
        costUsdE7: metered ? 300n : reserved ? null : 0n,
        inputTokens: metered ? 10 : null,
        outputTokens: metered ? 4 : null,
        startedAt: sql`statement_timestamp() - interval '4 minutes'`,
        finishedAt: status === 'running' ? null : sql`statement_timestamp() - interval '3 minutes'`,
      });
      const id = await attachIssue(t.db, item, { classification: 'skipped_no_body' });
      expect(await t.db.select().from(issueEvidence)).toMatchObject([
        {
          itemId: item.id,
          classification,
          runId: item.id,
          categoryId: category.id,
          approvalId: null,
        },
      ]);
      expect(await readIssueQueue(t.db, id)).toMatchObject([{ evidence: [{ classification }] }]);
    },
  );

  it('leaves recent work to its owner but never attaches a grant to a failed attempt', async () => {
    const item = await article('기관별 공지 사항');
    await t.db.insert(claudeRuns).values({
      id: item.id,
      itemId: item.id,
      kind: 'classification',
      promptVersion: 'article-v2',
      trigger: 'scheduled',
      model: 'claude-haiku-5-5',
      fake: true,
      status: 'provider_error',
      failure: 'timeout',
      reservedUsdE7: 1000n,
      startedAt: sql`statement_timestamp() - interval '1 minute'`,
      finishedAt: sql`statement_timestamp()`,
    });
    expect(await attach(t.db, item, { classification: 'skipped_no_body' })).toBeUndefined();
    expect(await existingIssue(t.db, item.id)).toBeUndefined();
    await attachIssue(t.db, item, {
      classification: 'failed',
      runId: item.id,
      approvalId: randomUUID(),
    });
    expect(await t.db.select().from(issueEvidence)).toMatchObject([
      {
        classification: 'failed',
        runId: item.id,
        approvalId: null,
      },
    ]);
  });

  const failedRun = (item: Item, status: 'provider_error' | 'budget_blocked', hoursAgo: number) => {
    const at = new Date(Date.now() - hoursAgo * 3_600_000);
    const id = randomUUID();
    return {
      id,
      itemId: item.id,
      kind: 'classification' as const,
      promptVersion: 'article-v2',
      trigger: 'scheduled' as const,
      model: 'claude-haiku-5-5' as const,
      fake: true,
      status,
      ...(status === 'provider_error'
        ? { failure: 'server' as const, reservedUsdE7: 1000n, costUsdE7: 0n }
        : { reservedUsdE7: 0n, costUsdE7: 0n }),
      startedAt: at,
      finishedAt: at,
    };
  };

  it.each([
    ['provider_error', 'failed'],
    ['budget_blocked', 'skipped_budget'],
  ] as const)(
    'lets a recent article wait after %s, but not one that is no longer sent',
    async (status, classification) => {
      const item = await article('부처 합동 발표 예고', 1, { collectedAt: new Date() });
      const receipt = failedRun(item, status, 1);
      await t.db.insert(claudeRuns).values(receipt);
      const own = { classification, runId: receipt.id };
      expect(await attach(t.db, item, own)).toBeUndefined();
      expect(await attach(t.db, item, { classification: 'pending' })).toBeUndefined();
      expect(await existingIssue(t.db, item.id)).toBeUndefined();
      // The article left its feed. Its last receipt still says what happened.
      await attachIssue(t.db, item, { classification: 'skipped_no_body' });
      expect(await t.db.select().from(issueEvidence)).toMatchObject([
        { classification, runId: receipt.id },
      ]);

      const old = await article('지난 주 안내', 1, {
        collectedAt: new Date(Date.now() - 73 * 3_600_000),
      });
      const last = failedRun(old, status, 1);
      await t.db.insert(claudeRuns).values(last);
      expect(await readArticleReceipt(t.db, old.id)).toMatchObject({ id: last.id, retry: false });
      await attachIssue(t.db, old, { classification, runId: last.id });
    },
  );

  it('files an article after three failures of its own, not after failures of an outage', async () => {
    const item = await article('부처 합동 발표 예고', 1, { collectedAt: new Date() });
    await t.db.insert(claudeOutages).values({
      fake: true,
      cause: 'server',
      startedAt: new Date(Date.now() - 5.5 * 3_600_000),
      failedAt: new Date(Date.now() - 3.5 * 3_600_000),
      waitMinutes: 60,
      retryAt: new Date(Date.now() - 3 * 3_600_000),
      endedAt: new Date(Date.now() - 2.5 * 3_600_000),
    });
    // Hours 5, 4 and 3 fall within the outage.
    for (const hours of [7, 6, 5, 4, 3]) {
      await t.db.insert(claudeRuns).values(failedRun(item, 'provider_error', hours));
    }
    expect(await readArticleReceipt(t.db, item.id)).toMatchObject({ retry: true });
    const last = failedRun(item, 'provider_error', 1);
    await t.db.insert(claudeRuns).values(last);
    expect(await readArticleReceipt(t.db, item.id)).toMatchObject({
      id: last.id,
      retry: false,
    });
    await attachIssue(t.db, item, { classification: 'pending' });
    expect(await t.db.select().from(issueEvidence)).toMatchObject([
      { classification: 'failed', runId: last.id },
    ]);
  });

  it('retains the stored wire across overnight recovery and a later changed body', async () => {
    const title = '우주 관측 위성 발사';
    const first = await article(title, 1, { wire: 'yonhap' });
    const second = await article(title, 2, { wire: 'yonhap' });
    const id = await attachIssue(t.db, first, { classification: 'skipped_no_body' });
    expect(await attachIssue(t.db, second, skipped, '출처: 로이터')).toBe(id);
    expect(await readIssueQueue(t.db, id)).toMatchObject([
      {
        reports: 2,
        independent: 1,
        grade: 4,
        eligible: false,
      },
    ]);
  });

  it.each([-1, 1])(
    'includes exactly seven days in either arrival order (direction %i)',
    async (direction) => {
      const week = 7 * 86_400_000;
      for (const distance of [week, week + 1]) {
        const title = '발표 일정 ' + String(distance);
        const first = await article(title);
        const second = await article(title, 8 * 24 * 60, {
          publishedAt: new Date(published.getTime() + direction * distance),
        });
        const id = await attachIssue(t.db, first, skipped);
        const other = await attachIssue(t.db, second, skipped);
        expect(other === id).toBe(distance === week);
      }
    },
  );

  it('serializes concurrent redeliveries and groups copies by fingerprint despite rewritten headlines', async () => {
    const first = await article('연구기관 신기술 개발 계획');
    const copy = await article('내년 상반기 예산 집행 시작', 2, { fingerprint: first.fingerprint });
    const results = await Promise.all(
      [first, copy, first, copy].map((item) => attachIssue(t.db, item, skipped)),
    );
    const id = results[0]!;
    expect(new Set(results)).toEqual(new Set([id]));
    expect(await existingIssue(t.db, copy.id)).toBe(id);
    expect(await t.db.select().from(issueGroups)).toHaveLength(1);
    expect(await t.db.select().from(issueEvidence)).toHaveLength(2);
    expect(await readIssueQueue(t.db)).toMatchObject([
      {
        id,
        independent: 1,
        reports: 2,
        grade: 4,
        promoted: false,
        eligible: false,
        evidence: [{ id: copy.id }, { id: first.id }],
      },
    ]);
    expect(await eligible(id)).toBe(false);
  });

  it('counts publishers crediting one wire once and keeps the grade 4 gate closed until promotion', async () => {
    const first = await article('서울 지하철 신규 노선 개통');
    const second = await article('수도권 교통 대책 발표', 2);
    const body = '현장 소식 '.repeat(60) + '출처: 연합뉴스';
    const id = await attachIssue(t.db, first, skipped, body);
    expect(await attachIssue(t.db, second, { ...skipped, issueId: id }, '원문: 연합뉴스')).toBe(id);
    expect(await t.db.select({ wire: issueEvidence.wire }).from(issueEvidence)).toEqual([
      { wire: 'yonhap' },
      { wire: 'yonhap' },
    ]);
    const queue = await readIssueQueue(t.db, id);
    expect(queue).toMatchObject([
      { title: first.title, grade: 4, reports: 2, independent: 1, eligible: false },
    ]);
    expect(JSON.stringify(queue)).not.toContain('현장 소식');
    expect(await eligible(id)).toBe(false);
    const { user } = await createUser(t.db, { role: 'admin' });
    await t.db.transaction(async (tx) => {
      await lockIssue(tx, id);
      await tx
        .insert(issuePromotions)
        .values({ issueId: id, adminId: user.id, reason: '추가 확인' });
    });
    expect(await readIssueQueue(t.db, id)).toMatchObject([
      { grade: 4, promoted: true, eligible: true },
    ]);
    expect(await eligible(id)).toBe(true);
    expect(await eligible(randomUUID())).toBe(false);
  });

  it('automatically admits a second independent report and keeps the first title', async () => {
    const lead = await article('교육부 대학 입시 일정 발표');
    const id = await attachIssue(t.db, lead, skipped);
    expect(await eligible(id)).toBe(false);
    const followUp = await article('[종합] 교육부 대학 입시 일정 발표', 2);
    expect(await attachIssue(t.db, followUp, skipped)).toBe(id);
    expect(await readIssueQueue(t.db, id)).toMatchObject([
      {
        title: lead.title,
        independent: 2,
        reports: 2,
        grade: 3,
        eligible: true,
        promoted: false,
        urgent: false,
        latestAt: followUp.collectedAt.toISOString(),
      },
    ]);
    expect(await eligible(id)).toBe(true);
    expect(await t.db.select().from(issuePromotions)).toEqual([]);
  });

  it('marks a previously scheduled URL urgent after emergency submissions without duplicating its report', async () => {
    const item = await article('회견 일정 공고');
    const id = await attachIssue(t.db, item, skipped);
    const observe = async (origin: 'source' | 'admin', minutes: number) => {
      const [run] = await t.db
        .insert(collectionRuns)
        .values({
          origin,
          sourceId: origin === 'source' ? item.sourceId : null,
          status: 'succeeded',
          itemCount: 1,
          createdAt: minutesLater(minutes),
        })
        .returning();
      await t.db.insert(collectionObservations).values({
        runId: run!.id,
        itemId: item.id,
        fingerprint: item.fingerprint,
      });
    };
    await observe('source', 1);
    expect(await readIssueQueue(t.db, id)).toMatchObject([{ urgent: false }]);
    await observe('admin', 2);
    await observe('admin', 3);
    // A raw observation may precede expiry. Only a committed match is urgent.
    expect(await readIssueQueue(t.db, id)).toMatchObject([{ urgent: false }]);
    const { user } = await createUser(t.db, { role: 'admin' });
    const [request] = await t.db
      .insert(urgentIssueRequests)
      .values({
        adminId: user.id,
        kind: 'link',
        claimedAt: minutesLater(2),
        finishedAt: minutesLater(3),
      })
      .returning();
    await t.db
      .insert(urgentIssueResults)
      .values({ requestId: request!.id, issueId: id, reason: 'not_approved' });
    expect(await readIssueQueue(t.db)).toMatchObject([
      {
        id,
        grade: 4,
        urgent: true,
        eligible: false,
        reports: 1,
        independent: 1,
        evidence: [{ id: item.id, sourceName: item.sourceName }],
      },
    ]);
    expect(await eligible(id)).toBe(false);
    await attachIssue(t.db, await article('관련 기관 자료', 4), { ...skipped, issueId: id });
    expect(await readIssueQueue(t.db, id)).toMatchObject([
      {
        grade: 3,
        urgent: true,
        eligible: true,
        reports: 2,
        independent: 2,
      },
    ]);
  });

  it.each(['cancel', 'edit'] as const)(
    'rechecks overlapping events after %s without sharing the original body match',
    async (action) => {
      const { id: categoryId } = await createCategory(t.db);
      const item = await article('학생 선발 요강', 1, { sourceCategoryId: categoryId });
      const original = await eventFor(item, { categoryId });
      // Same terms and category as the first event, but absent from the stored text.
      await eventFor(item, { categoryId, endsAt: minutesLater(181) });
      const other = await eventFor(item, {
        categoryId,
        endsAt: minutesLater(182),
        keywords: [action === 'cancel' ? '학생 선발' : '짧은 요약'],
      });
      const id = await attachIssue(t.db, item, skipped, '짧은 요약 이후의 정시 모집');
      expect(await readIssueQueue(t.db)).toMatchObject([
        { id, calendarEventId: original.id, grade: 2, reports: 1, independent: 1 },
      ]);
      await t.db
        .update(calendarEvents)
        .set(action === 'cancel' ? { cancelledAt: new Date() } : { keywords: ['결과 공시'] })
        .where(eq(calendarEvents.id, original.id));
      expect(await readIssueQueue(t.db, id)).toMatchObject([
        {
          calendarEventId: other.id,
          grade: 2,
          urgent: true,
          eligible: true,
          reports: 1,
          independent: 1,
          evidence: [{ id: item.id }],
        },
      ]);
      expect(await eligible(id)).toBe(true);
      await t.db
        .update(calendarEvents)
        .set({ cancelledAt: new Date() })
        .where(eq(calendarEvents.id, other.id));
      expect(await readIssueQueue(t.db, id)).toMatchObject([
        {
          calendarEventId: null,
          grade: 4,
          urgent: false,
          eligible: false,
        },
      ]);
    },
  );

  it('takes the event that still runs when an earlier one has ended', async () => {
    const tomorrow = new Date(Date.now() + 86_400_000);
    const item = await article('학생 선발 요강');
    const ended = await eventFor(item);
    const running = await eventFor(item, { endsAt: tomorrow, keywords: ['원서 접수'] });
    // Only the discarded body names the events, so intake has to choose the right one.
    const id = await attachIssue(t.db, item, skipped, '정시 모집과 원서 접수 안내');
    expect(await t.db.select().from(issueEvidence)).toMatchObject([
      { calendarEventId: running.id },
    ]);
    expect(await readIssueQueue(t.db, id)).toMatchObject([{ calendarEventId: running.id }]);

    // An event can also end after intake, in the same report or in another one of the issue.
    const title = '정시 모집 마감 안내';
    const first = await article(title, 1, { wire: 'yonhap' });
    const other = await attachIssue(t.db, first, skipped);
    expect(await readIssueQueue(t.db, other)).toMatchObject([{ calendarEventId: ended.id }]);
    const extended = await eventFor(first, { endsAt: tomorrow, keywords: ['추가 접수'] });
    await attachIssue(t.db, await article(title, 0), skipped, '추가 접수 안내');
    expect(await readIssueQueue(t.db, other)).toMatchObject([
      { reports: 2, calendarEventId: extended.id },
    ]);
    const late = await eventFor(first, { endsAt: tomorrow, title: '모집 마감', keywords: [] });
    await t.db
      .update(calendarEvents)
      .set({ cancelledAt: new Date() })
      .where(eq(calendarEvents.id, extended.id));
    expect(await readIssueQueue(t.db, other)).toMatchObject([{ calendarEventId: late.id }]);
  });

  it('gives an article grade 2 before the event starts, whoever published it', async () => {
    const ministry = await article('기관 일반 공지');
    const event = await eventFor(ministry);
    const wire = await article('정시 모집 앞두고 설명회');
    expect(wire.publishedAt.getTime()).toBeLessThan(event.startsAt.getTime());
    const id = await attachIssue(t.db, wire, skipped);
    expect(await readIssueQueue(t.db, id)).toMatchObject([
      { grade: 2, calendarEventId: event.id, eligible: true, urgent: true },
    ]);
    // A linked source publishes unrelated notices too.
    const other = await attachIssue(t.db, ministry, skipped);
    expect(await readIssueQueue(t.db, other)).toMatchObject([{ grade: 4, calendarEventId: null }]);
  });

  it('does not take a match by source alone for a match by text', async () => {
    const item = await article('기관 일반 공지');
    const event = await eventFor(item, { keywords: [] });
    const id = await attachIssue(t.db, item, skipped);
    expect(await t.db.select().from(issueEvidence)).toMatchObject([
      { calendarEventId: event.id, calendarMatchKey: null },
    ]);
    expect(await eligible(id)).toBe(true);
    const other = await article('다른 기관의 자료');
    await t.db
      .insert(calendarEventSources)
      .values({ eventId: event.id, sourceId: other.sourceId! });
    await t.db
      .delete(calendarEventSources)
      .where(eq(calendarEventSources.sourceId, item.sourceId!));
    expect(await eligible(id)).toBe(false);
  });

  it('matches publication time and a linked calendar keyword, then drops a cancelled event', async () => {
    const item = await article('대학교 발표 일정 변경', 90);
    const event = await eventFor(item);
    const id = await attachIssue(t.db, item, skipped, '정시 모집 계획');
    expect(await readIssueQueue(t.db, id)).toMatchObject([
      {
        grade: 2,
        calendarEventId: event.id,
        marketId: null,
        eligible: true,
        urgent: true,
      },
    ]);
    expect(await eligible(id)).toBe(true);
    await t.db
      .update(calendarEvents)
      .set({ cancelledAt: new Date() })
      .where(eq(calendarEvents.id, event.id));
    expect(await readIssueQueue(t.db, id)).toMatchObject([
      {
        grade: 4,
        calendarEventId: null,
        eligible: false,
        urgent: false,
      },
    ]);
    expect(await eligible(id)).toBe(false);
  });

  it('keeps a body-only match across cosmetic edits and rechecks changed terms against retained text', async () => {
    const item = await article('학생 선발 안내');
    const event = await eventFor(item);
    const edit = (fields: Partial<typeof calendarEvents.$inferInsert>) =>
      t.db.update(calendarEvents).set(fields).where(eq(calendarEvents.id, event.id));
    await edit({ keywords: ['정시 모집', '원서 접수'] });
    const id = await attachIssue(t.db, item, skipped, '정시 모집 계획을 공개했습니다.');
    const [evidence] = await t.db.select().from(issueEvidence);
    expect(evidence?.calendarMatchKey).toMatch(/^[a-f0-9]{64}$/);
    await edit({
      memo: '담당자 회의',
      title: '학사 일정 안내',
      updatedAt: new Date(event.updatedAt.getTime() + 60_000),
      keywords: ['원서 접수', '정시   모집'],
    });
    expect(await eligible(id)).toBe(true);

    // A changed expression cannot reuse the old body match, even at the same timestamp.
    await edit({ keywords: ['최종 합격자 발표'] });
    expect(await readIssueQueue(t.db, id)).toMatchObject([
      { calendarEventId: null, grade: 4, eligible: false, urgent: false },
    ]);
    expect(await eligible(id)).toBe(false);
    await edit({ keywords: ['학생 선발'] });
    expect(await eligible(id)).toBe(true);
  });

  it.each(['category', 'source', 'window'] as const)(
    'drops the calendar priority after an incompatible %s edit',
    async (field) => {
      const { id: categoryId } = await createCategory(t.db);
      const item = await article('정시 모집 요강 안내', 1, { sourceCategoryId: categoryId });
      const event = await eventFor(item, {
        categoryId,
        // A linked source is enough only without keywords.
        ...(field === 'source' && { keywords: [] }),
      });
      const id = await attachIssue(t.db, item, skipped);
      expect(await eligible(id)).toBe(true);
      const row = eq(calendarEvents.id, event.id);
      if (field === 'category') {
        const next = await createCategory(t.db);
        await t.db.update(calendarEvents).set({ categoryId: next.id }).where(row);
      } else if (field === 'source') {
        const other = await article('다른 기관의 자료');
        await t.db
          .insert(calendarEventSources)
          .values({ eventId: event.id, sourceId: other.sourceId! });
        expect(await readIssueQueue(t.db, id)).toMatchObject([{ grade: 2, reports: 1 }]);
        await t.db
          .delete(calendarEventSources)
          .where(eq(calendarEventSources.sourceId, item.sourceId!));
      } else {
        await t.db
          .update(calendarEvents)
          .set({ respondFrom: minutesLater(1) })
          .where(row);
      }
      expect(await readIssueQueue(t.db, id)).toMatchObject([
        { calendarEventId: null, grade: 4, eligible: false, urgent: false },
      ]);
      expect(await eligible(id)).toBe(false);
    },
  );

  it.each(['open', 'paused'] as const)(
    'prioritizes an existing %s market until its deadline, even before its close job runs',
    async (status) => {
      const item = await article('중앙은행 기준금리 결정 발표');
      const now = Date.now();
      const market = await createMarket(t.db, {
        status,
        title: item.title,
        openAt: new Date(now - 3_600_000),
        scheduledOpenAt: new Date(now - 3_600_000),
        closeAt: new Date(now + 3_600_000),
      });
      const id = await attachIssue(t.db, item, skipped);
      expect(await t.db.select().from(issueQuestionCandidates)).toMatchObject([
        { issueId: id, marketId: market.id, basis: 'title' },
      ]);
      expect(await readIssueQueue(t.db, id)).toMatchObject([
        {
          grade: 1,
          marketId: market.id,
          eligible: true,
          urgent: true,
          stageReview: { sameQuestionMarketIds: [market.id] },
        },
      ]);
      expect(await eligible(id)).toBe(true);
      await updateMarketRules(t.db, market.id, { closeAt: new Date(now - 60_000) });
      expect(await readIssueQueue(t.db, id)).toMatchObject([
        {
          grade: 4,
          marketId: null,
          eligible: false,
          urgent: false,
          stageReview: { sameQuestionMarketIds: [] },
        },
      ]);
      // The supporting row is historical, the list of blockers is live.
      expect(await t.db.select().from(issueQuestionCandidates)).toMatchObject([
        { issueId: id, marketId: market.id, basis: 'title' },
      ]);
      expect(await eligible(id)).toBe(false);
      const other = await article('신규 버스 정류장 설치 안내');
      const second = await attachIssue(t.db, other, { ...skipped, marketId: market.id });
      expect(await readIssueQueue(t.db, second)).toMatchObject([{ marketId: null, grade: 4 }]);
    },
  );

  it('orders grades first, then grade 4 report count, collection time and stable issue id', async () => {
    const top = await article('신약 심사 결과', 1);
    const market = await createMarket(t.db);
    const grade1 = await attachIssue(t.db, top, { ...skipped, marketId: market.id });
    const scheduled = await article('정시 모집 변경', 2);
    await eventFor(scheduled);
    const grade2 = await attachIssue(t.db, scheduled, skipped);
    const grade3 = await attachIssue(t.db, await article('인천공항 터미널 확장', 3), skipped);
    await attachIssue(t.db, await article('인천공항 터미널 확장', 4), skipped);
    const repeated = await article('신규 택지 공급', 5);
    const popular = await attachIssue(t.db, repeated, skipped);
    await attachIssue(
      t.db,
      await article('토지 매각 공고', 6, { fingerprint: repeated.fingerprint }),
      skipped,
    );
    const older = await attachIssue(t.db, await article('상수도 점검', 7), skipped);
    const tied = [
      await attachIssue(t.db, await article('폭염 주의보', 8), skipped),
      await attachIssue(t.db, await article('고속도로 통제', 8), skipped),
    ].sort();
    const queue = await readIssueQueue(t.db);
    expect(queue.map((issue) => issue.grade)).toEqual([1, 2, 3, 4, 4, 4, 4]);
    expect(queue.map((issue) => issue.id)).toEqual([
      grade1,
      grade2,
      grade3,
      popular,
      ...tied,
      older,
    ]);
  });
});
