import { createHash, randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureAutomationAccount } from './account-types.js';
import { attachIssue as attach, existingIssue } from './issue-intake.js';
import { issueEligibleForDraft, lockIssue, readIssueQueue } from './issue-queue.js';
import { issueBlocksOpening, reviewGeneratedQuestion } from './issue-review.js';
import { matchingQuestions, recordIssueStage, rememberMatchingQuestions } from './issue-stages.js';
import {
  allowedSources,
  calendarEventAdmins,
  calendarEventSources,
  calendarEvents,
  claudeRuns,
  collectedItems,
  collectionObservations,
  collectionRuns,
  issueEvidence,
  issueGroups,
  issuePromotions,
  issueQuestionCandidates,
  issueStageDecisions,
  markets,
  sourceArticleApprovals,
  urgentIssueRequests,
  urgentIssueResults,
} from './schema/index.js';
import { createCategory, createMarket, createUser } from './test/factories.js';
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
    fields: Partial<Pick<Item, 'fingerprint' | 'publishedAt' | 'wire'>> = {},
  ) {
    const domain = randomUUID() + '.example';
    const [source] = await t.db
      .insert(allowedSources)
      .values({
        domain,
        name: domain,
        kind: 'official',
        method: 'rss',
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
    options: { categoryId?: number; startsAt?: Date; keywords?: string[] } = {},
  ) {
    const { user } = await createUser(t.db, { role: 'admin' });
    const categoryId = options.categoryId ?? (await createCategory(t.db)).id;
    return t.db.transaction(async (tx) => {
      const [event] = await tx
        .insert(calendarEvents)
        .values({
          title: '입시 공지',
          keywords: options.keywords ?? ['정시 모집'],
          categoryId,
          startsAt: options.startsAt ?? published,
          endsAt: minutesLater(60),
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

  it('recovers article-v1 matches but requires an explicit stage review for the current reports', async () => {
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
      kind: 'classification',
      promptVersion: 'article-v1',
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

  it.each(['closed', 'expired', 'private', 'grouped'] as const)(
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
      if (kind === 'private')
        await t.asOwner("UPDATE markets SET visibility = 'group' WHERE id = $1", [market.id]);
      if (kind === 'grouped')
        await t.asOwner('UPDATE markets SET group_id = $1 WHERE id = $2', [
          randomUUID(),
          market.id,
        ]);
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
    expect(await t.db.transaction((tx) => matchingQuestions(tx, item))).toEqual([
      { id: same.id, title: same.title },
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
        await t.db.transaction((tx) => matchingQuestions(tx, { ...question, yesCondition })),
      ).toEqual([]);
    }
    const same = await createMarket(t.db, {
      eventDeadline,
      title: '교육부의 수능 일정에 변동이 있을까?',
      yesCondition: '공식 발표된 수능 일자가 변경되면 YES.',
    });
    expect(
      await t.db.transaction((tx) =>
        matchingQuestions(tx, { ...question, yesCondition: same.yesCondition }),
      ),
    ).toEqual([{ id: same.id, title: same.title }]);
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
    expect(
      await t.db.transaction((tx) =>
        matchingQuestions(tx, {
          title: '한국은행이 금리를 3% 이상으로 정할까?',
          yesCondition,
          eventDeadline,
        }),
      ),
    ).toEqual([{ id: paraphrase.id, title: paraphrase.title }]);
    expect(await t.db.select().from(issueQuestionCandidates)).toMatchObject([
      { issueId, marketId: same.id, basis: 'condition' },
    ]);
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
      const item = await article('원문 보존 기간 만료');
      const category = await createCategory(t.db);
      const metered = status === 'invalid_response';
      const reserved = metered || status === 'running' || status === 'provider_error';
      await t.db.insert(claudeRuns).values({
        id: item.id,
        kind: 'classification',
        promptVersion: 'article-v1',
        trigger: 'scheduled',
        model: 'claude-haiku-5-5',
        fake: true,
        status,
        reservedUsdE7: reserved ? 1000n : 0n,
        costUsdE7: metered ? 300n : reserved ? null : 0n,
        inputTokens: metered ? 10 : null,
        outputTokens: metered ? 4 : null,
        startedAt: sql`statement_timestamp() - interval '4 minutes'`,
        finishedAt: status === 'running' ? null : sql`statement_timestamp() - interval '3 minutes'`,
      });
      const id = await attachIssue(t.db, item, {
        classification: 'skipped_no_body',
        categoryId: category.id,
      });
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
      kind: 'classification',
      promptVersion: 'article-v1',
      trigger: 'scheduled',
      model: 'claude-haiku-5-5',
      fake: true,
      status: 'provider_error',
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
    expect(await issueEligibleForDraft(t.db, id)).toBe(false);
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
    expect(await issueEligibleForDraft(t.db, id)).toBe(false);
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
    expect(await issueEligibleForDraft(t.db, id)).toBe(true);
    expect(await issueEligibleForDraft(t.db, randomUUID())).toBe(false);
  });

  it('automatically admits a second independent report and keeps the first title', async () => {
    const lead = await article('교육부 대학 입시 일정 발표');
    const id = await attachIssue(t.db, lead, skipped);
    expect(await issueEligibleForDraft(t.db, id)).toBe(false);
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
    expect(await issueEligibleForDraft(t.db, id)).toBe(true);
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
    expect(await issueEligibleForDraft(t.db, id)).toBe(false);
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
      const item = await article('학생 선발 요강');
      const original = await eventFor(item);
      const categoryId = original.categoryId;
      // Same terms and category as the first event, but absent from the stored text.
      await eventFor(item, { categoryId, startsAt: minutesLater(-1) });
      const other = await eventFor(item, {
        categoryId,
        startsAt: minutesLater(-2),
        keywords: [action === 'cancel' ? '학생 선발' : '짧은 요약'],
      });
      const id = await attachIssue(
        t.db,
        item,
        { ...skipped, categoryId },
        '짧은 요약 이후의 정시 모집',
      );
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
      expect(await issueEligibleForDraft(t.db, id)).toBe(true);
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

  it('matches publication time and a linked calendar keyword, then drops a cancelled event', async () => {
    const item = await article('대학교 발표 일정 변경', 90);
    const event = await eventFor(item);
    const id = await attachIssue(
      t.db,
      item,
      { ...skipped, categoryId: event.categoryId },
      '정시 모집 계획',
    );
    expect(await readIssueQueue(t.db, id)).toMatchObject([
      {
        grade: 2,
        calendarEventId: event.id,
        marketId: null,
        eligible: true,
        urgent: true,
      },
    ]);
    expect(await issueEligibleForDraft(t.db, id)).toBe(true);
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
    expect(await issueEligibleForDraft(t.db, id)).toBe(false);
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
    expect(await issueEligibleForDraft(t.db, id)).toBe(true);

    // A changed expression cannot reuse the old body match, even at the same timestamp.
    await edit({ keywords: ['최종 합격자 발표'] });
    expect(await readIssueQueue(t.db, id)).toMatchObject([
      { calendarEventId: null, grade: 4, eligible: false, urgent: false },
    ]);
    expect(await issueEligibleForDraft(t.db, id)).toBe(false);
    await edit({ keywords: ['학생 선발'] });
    expect(await issueEligibleForDraft(t.db, id)).toBe(true);
  });

  it.each(['category', 'source', 'window'] as const)(
    'drops the calendar priority after an incompatible %s edit even when the headline still matches',
    async (field) => {
      const item = await article('정시 모집 요강 안내');
      const event = await eventFor(item);
      const id = await attachIssue(t.db, item, { ...skipped, categoryId: event.categoryId });
      expect(await issueEligibleForDraft(t.db, id)).toBe(true);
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
          .set({ startsAt: minutesLater(1) })
          .where(row);
      }
      expect(await readIssueQueue(t.db, id)).toMatchObject([
        { calendarEventId: null, grade: 4, eligible: false, urgent: false },
      ]);
      expect(await issueEligibleForDraft(t.db, id)).toBe(false);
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
      expect(await issueEligibleForDraft(t.db, id)).toBe(true);
      await t.db
        .update(markets)
        .set({ closeAt: new Date(now - 60_000) })
        .where(eq(markets.id, market.id));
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
      expect(await issueEligibleForDraft(t.db, id)).toBe(false);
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
