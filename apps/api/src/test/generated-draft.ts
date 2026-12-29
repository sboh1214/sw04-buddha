import { ensureAutomationAccount, schema, type Db } from '@buddha/db';
import { createAdminDraftMarket, TEST_PRICE_PROTECTION_TICKS } from '@buddha/db/test';
import type { MarketValidationCheck } from '@buddha/shared';
import { createHash, randomUUID } from 'node:crypto';

/** A persisted worker result in 일반 대기함: one approved source, one promoted issue, no linked tags. */
export async function generatedDraftFixture(
  db: Db,
  adminId: string,
  categoryId: number,
  closeMs: number,
  enteredAt?: Date,
) {
  const { id: createdBy } = await ensureAutomationAccount(db);
  const feedUrl = 'https://news.example/feed';
  const [source] = await db
    .insert(schema.allowedSources)
    .values({
      name: '공식 자료실',
      domain: 'news.example',
      kind: 'official',
      enabled: true,
      feedUrl,
      expectedIntervalMinutes: 60,
    })
    .returning();
  const approvalId = randomUUID();
  await db.insert(schema.sourceArticleApprovals).values({
    id: approvalId,
    sourceId: source!.id,
    feedUrl,
    sourceUpdatedAt: source!.updatedAt,
    approvedBy: adminId,
    reason: '공개 문서 확인',
  });
  const url = 'https://news.example/story';
  const publishedAt = new Date('2026-09-01T00:00:00Z');
  const observedAt = new Date('2026-09-02T00:00:00Z');
  const itemId = randomUUID();
  await db.insert(schema.collectedItems).values({
    id: itemId,
    sourceId: source!.id,
    sourceName: source!.name,
    sourceKind: 'official',
    title: '자료 발표 일정',
    titleFingerprint: createHash('sha256').update('자료 발표 일정').digest('hex'),
    url,
    canonicalUrl: url,
    excerpt: '일정 확인',
    fingerprint: 'a'.repeat(64),
    publishedAt,
    collectedAt: new Date('2026-09-01T01:00:00Z'),
  });
  const issueId = randomUUID();
  await db.insert(schema.issueGroups).values({ id: issueId, leadItemId: itemId });
  await db
    .insert(schema.issueEvidence)
    .values({ issueId, itemId, classification: 'skipped_disabled' });
  await db.insert(schema.issueStageDecisions).values({
    issueId,
    adminId,
    reports: 1,
    stage: 'reported',
    resultKnown: false,
    reason: '확인된 보도',
  });
  await db.insert(schema.issuePromotions).values({ issueId, adminId, reason: '주요 발표 일정' });
  const runId = randomUUID();
  await db.insert(schema.claudeRuns).values({
    id: runId,
    kind: 'draft',
    trigger: 'scheduled',
    model: 'claude-opus-5-5',
    status: 'succeeded',
    promptVersion: 'draft-v3',
    fake: true,
    reservedUsdE7: 100n,
    costUsdE7: 10n,
    inputTokens: 1,
    outputTokens: 1,
    result: { categoryIds: [categoryId] },
    startedAt: observedAt,
    finishedAt: observedAt,
  });
  const market = await createAdminDraftMarket(db, {
    createdBy,
    categoryId,
    backgroundLinks: [url],
    tags: [],
    assignedAdminId: null,
    priceProtectionTicks: TEST_PRICE_PROTECTION_TICKS,
    closeAt: new Date(closeMs),
    scheduledOpenAt: new Date(closeMs - 2 * 86_400_000),
  });
  await db.insert(schema.tags).values({ name: '기존' });
  const pendingTags = ['기존', '제안'];
  const draftChecks: MarketValidationCheck[] = [
    {
      check: 'requiredItems',
      severity: 'error',
      passed: false,
      details: ['liquidity', 'assignedAdmin'],
    },
  ];
  await db.insert(schema.issueDraftRuns).values({
    issueId,
    itemId,
    approvalId,
    observedAt,
    runId,
    marketId: market.id,
    generatedAt: market.createdAt,
    lifecycle: 'active',
    pendingTags,
    themeSuggestion: '경제 지표',
    draftChecks,
  });
  await db
    .insert(schema.draftReviews)
    .values({ marketId: market.id, runId, enteredAt: enteredAt ?? market.createdAt });
  return {
    id: market.id,
    issueId,
    runId,
    pendingTags,
    draftChecks,
    evidence: [
      {
        id: itemId,
        title: '자료 발표 일정',
        url,
        sourceName: source!.name,
        publishedAt: publishedAt.toISOString(),
        collectedAt: observedAt.toISOString(),
      },
    ],
  };
}
