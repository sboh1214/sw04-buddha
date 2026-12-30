import { randomUUID } from 'node:crypto';
import {
  OPEN_CHECK_GRACE_MS,
  OPEN_RECHECK_VERSION,
  OPERATIONS_STUCK_AFTER_MINUTES,
} from '@buddha/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureAutomationAccount } from './account-types.js';
import { readDailyOperationsCounts } from './daily-operations.js';
import { recordMarketMakerOpenAttempt } from './market-maker-runtime.js';
import { readOperationsFailures } from './operations-queues.js';
import {
  adminAlertDeliveries,
  adminAlerts,
  allowedSources,
  claudeRuns,
  collectedItems,
  draftReviews,
  issueDraftRuns,
  issueGroups,
  marketEvents,
  reconciliationHolds,
  reconciliationResults,
  sourceArticleApprovals,
} from './schema/index.js';
import {
  createMarket,
  createMarketInReview,
  createScheduledMarket,
  createSettlementStep,
  createUser,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';

const midnight = Date.parse('2027-01-01T00:00:00+09:00');
const at = (ms: number) => new Date(midnight + ms);
const empty = {
  reconciliationHolds: 0,
  reconciliationFailures: 0,
  settlementRetries: 0,
  generationFailures: 0,
  unreviewedDrafts: 0,
  pendingReviews: 0,
  openingHolds: 0,
  makerProtections: 0,
  makerFaults: 0,
  urgentStops: 0,
};

describe.skipIf(!hasTestDb())('daily operations (#465)', () => {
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

  const counts = (ms = 0) =>
    t.db.transaction((tx) => readDailyOperationsCounts(tx, at(ms)), {
      accessMode: 'read only',
      isolationLevel: 'repeatable read',
    });

  it('counts events from midnight KST through the snapshot, including unsent watches, once each', async () => {
    expect(await counts()).toEqual(empty);
    const alert = (type: string, ms: number) => ({
      type,
      eventKey: randomUUID(),
      urgency: type === 'generation_failed' ? 'regular' : 'urgent',
      createdAt: at(ms),
    });
    const [sent] = await t.db
      .insert(adminAlerts)
      .values([
        alert('reconciliation_watch', 0),
        alert('reconciliation_watch', 1),
        alert('reconciliation_watch', -1),
        alert('generation_failed', -1),
        alert('generation_failed', 0),
        alert('generation_refused', 1),
        alert('market_maker_protection', 1),
        alert('market_maker_fault', 2),
        alert('market_maker_fault', 3),
        alert('collection_stale', 0),
      ])
      .returning();
    for (let i = 0; i < 2; i++) {
      const { user } = await createUser(t.db, { role: 'admin' });
      await t.db.insert(adminAlertDeliveries).values({
        alertId: sent!.id,
        recipientId: user.id,
        channel: 'sms',
      });
    }
    expect(await counts()).toEqual({ ...empty, urgentStops: 1, generationFailures: 1 });
    expect(await counts(2)).toEqual({
      ...empty,
      urgentStops: 2,
      generationFailures: 2,
      makerProtections: 1,
      makerFaults: 1,
    });
    expect(await counts(86_400_000)).toEqual(empty);
  });

  it('keeps ongoing holds and the retryable failure queue across midnight, but resets failed checks', async () => {
    const stuck = OPERATIONS_STUCK_AFTER_MINUTES * 60_000;
    const settling = (ms: number) =>
      createMarket(t.db, {
        status: 'settling',
        resolvedAt: at(ms),
        resolvedResult: 'YES',
        settlementSteps: false,
      });
    const held = await settling(-100);
    const failed = await settling(-200);
    await createSettlementStep(t.db, { marketId: failed.id, status: 'failed', attempts: 1 });
    await settling(-stuck);
    await settling(-stuck + 1);
    await createMarket(t.db, { status: 'resolved', resolvedAt: at(-stuck), resolvedResult: 'YES' });
    const past = await createMarket(t.db, {
      status: 'settled',
      resolvedResult: 'YES',
      settlementSteps: false,
    });
    await createSettlementStep(t.db, {
      marketId: past.id,
      status: 'done',
      completedAt: at(-100),
      attempts: 2,
      lastError: 'old',
    });
    const target = {
      scope: 'market' as const,
      targetKey: 'market:' + held.id,
      marketId: held.id,
    };
    const [first] = await t.db
      .insert(reconciliationResults)
      .values(
        [-1, 0, 100, 101].map<typeof reconciliationResults.$inferInsert>((ms) => ({
          ...target,
          source: 'scheduled',
          passed: ms === 100,
          checkedAt: at(ms),
          ledgerCursor: 0,
          findings: ms === 100 ? [] : [{ code: 'account_balance', expected: '1', actual: '0' }],
          facts: {},
        })),
      )
      .returning();
    await t.db.insert(reconciliationHolds).values({
      ...target,
      failureResultId: first!.id,
      startedAt: at(-1),
    });

    for (const ms of [0, 1]) {
      const page = await readOperationsFailures(t.db, {}, { asOf: at(ms) });
      const retryable = page.data.filter((row) => row.retryable);
      expect(retryable).toHaveLength(3 + ms);
      expect(await counts(ms)).toEqual({
        ...empty,
        reconciliationHolds: 1,
        reconciliationFailures: 1,
        settlementRetries: retryable.length,
      });
    }
    expect((await counts(100)).reconciliationFailures).toBe(1);
    expect((await counts(101)).reconciliationFailures).toBe(2);
    expect(await counts(86_400_000)).toEqual({
      ...empty,
      reconciliationHolds: 1,
      settlementRetries: 4,
    });
  });

  it('counts an active known-result hold before the opening time', async () => {
    const upcoming = await createMarket(t.db, {
      status: 'scheduled',
      scheduledOpenAt: at(600_000),
      closeAt: at(3_600_000),
    });
    const event = { marketId: upcoming.id, actorId: upcoming.createdBy };
    await t.db
      .insert(marketEvents)
      .values({ ...event, type: 'known_result_hold_set', createdAt: at(-1) });
    expect((await counts(0)).openingHolds).toBe(1);
    await t.db
      .insert(marketEvents)
      .values({ ...event, type: 'known_result_hold_released', createdAt: at(1) });
    expect((await counts(2)).openingHolds).toBe(0);
  });

  it('uses the current approval and latest attempt for the five minute grace, and checks live holds', async () => {
    const schedule = {
      scheduledOpenAt: at(-60_000),
      submittedAt: at(-2),
      approvedAt: at(0),
      closeAt: at(3_600_000),
    };
    const { market } = await createScheduledMarket(t.db, schedule);
    await createMarket(t.db, {
      status: 'scheduled',
      scheduledOpenAt: at(600_000),
      closeAt: at(3_600_000),
    });
    expect(await counts(OPEN_CHECK_GRACE_MS - 1)).toEqual(empty);
    expect((await counts(OPEN_CHECK_GRACE_MS)).openingHolds).toBe(1);
    await t.db.transaction((tx) =>
      recordMarketMakerOpenAttempt(tx, {
        marketId: market.id,
        at: at(30_000),
        reason: 'known_result_hold',
        holdReasons: ['known_result_hold'],
        recheckVersion: OPEN_RECHECK_VERSION,
        liquidityVersion: market.currentLiquidityVersion,
        availableCoin: null,
        requiredCoin: null,
      }),
    );
    const event = { marketId: market.id, actorId: market.createdBy };
    await t.db.insert(marketEvents).values({
      ...event,
      type: 'known_result_hold_set',
      createdAt: at(10_000),
    });
    expect((await counts(30_000)).openingHolds).toBe(1);
    await t.db.insert(marketEvents).values({
      ...event,
      type: 'known_result_hold_released',
      createdAt: at(31_000),
    });
    expect((await counts(OPEN_CHECK_GRACE_MS)).openingHolds).toBe(0);
    expect((await counts(OPEN_CHECK_GRACE_MS + 30_000)).openingHolds).toBe(1);
  });

  it('counts a generated draft before first review separately from a pending approval', async () => {
    const { market } = await createMarketInReview(t.db);
    const { id: createdBy } = await ensureAutomationAccount(t.db);
    const draft = await createMarket(t.db, { status: 'draft', createdBy });
    expect(await counts()).toEqual({ ...empty, pendingReviews: 1 });
    const itemId = randomUUID();
    const issueId = randomUUID();
    const runId = randomUUID();
    const url = 'https://news.example/item';
    const feedUrl = 'https://news.example/feed';
    const [source] = await t.db
      .insert(allowedSources)
      .values({
        name: '발표처',
        domain: 'news.example',
        kind: 'official',
        enabled: true,
        feedUrl,
        expectedIntervalMinutes: 60,
      })
      .returning();
    const approvalId = randomUUID();
    await t.db.insert(sourceArticleApprovals).values({
      id: approvalId,
      sourceId: source!.id,
      feedUrl,
      sourceUpdatedAt: source!.updatedAt,
      approvedBy: market.createdBy,
      reason: '공개 자료 확인',
    });
    await t.db.insert(collectedItems).values({
      id: itemId,
      sourceId: source!.id,
      sourceName: source!.name,
      sourceKind: 'official',
      title: '발표',
      excerpt: '요약',
      url,
      canonicalUrl: url,
      fingerprint: 'a'.repeat(64),
      titleFingerprint: 'b'.repeat(64),
      publishedAt: at(-1),
    });
    await t.db.insert(issueGroups).values({ id: issueId, leadItemId: itemId });
    await t.db.insert(claudeRuns).values({
      id: runId,
      kind: 'draft',
      trigger: 'scheduled',
      model: 'claude-opus-5-5',
      promptVersion: 'draft-v2',
      fake: true,
      status: 'succeeded',
      reservedUsdE7: 1n,
      costUsdE7: 1n,
      inputTokens: 1,
      outputTokens: 1,
      result: { categoryIds: [draft.categoryId] },
      startedAt: at(-1),
      finishedAt: at(-1),
    });
    await t.db.insert(issueDraftRuns).values({
      issueId,
      itemId,
      approvalId,
      runId,
      marketId: draft.id,
      observedAt: at(-1),
      generatedAt: at(-1),
      lifecycle: 'active',
      draftChecks: [],
    });
    await t.db.insert(draftReviews).values({ marketId: draft.id, runId, enteredAt: at(-1) });
    expect(await counts()).toEqual({ ...empty, unreviewedDrafts: 1, pendingReviews: 1 });
    await t.db.update(draftReviews).set({ startedAt: at(0) });
    expect(await counts()).toEqual({ ...empty, pendingReviews: 1 });
  });
});
