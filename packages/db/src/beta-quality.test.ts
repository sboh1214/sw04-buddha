import { randomUUID } from 'node:crypto';
import {
  BOT_ORDER_RENEW_SECONDS_SETTING,
  BOT_ORDER_TTL_SECONDS_SETTING,
  CLAUDE_DAILY_DRAFT_LIMIT,
  CLAUDE_GENERATION_SETTINGS as generation,
  MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING,
  MARKET_MAKER_PROTECTION_SETTINGS as flow,
  MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS as observation,
} from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureAutomationAccount } from './account-types.js';
import { readBetaQuality } from './beta-quality.js';
import { runMarketMakerCycle } from './market-maker-cycle.js';
import { readMarketMakerMetrics } from './market-maker-metrics.js';
import { enterMarketMakerProtection } from './market-maker-protection.js';
import { renewMarketMakerOrders } from './market-maker-renewal.js';
import { readMarketMakerRuntime } from './market-maker-runtime.js';
import { approveMarketMakerTrial, expandMarketMakerTrial } from './market-maker-trial.js';
import {
  adminActions,
  allowedSources,
  claudeRuns,
  collectedItems,
  issueDraftMatchBlocks,
  issueDraftRuns,
  issueGroups,
  issueQuestionCandidates,
  marketEvents,
  orders,
  sourceArticleApprovals,
} from './schema/index.js';
import {
  createMarket,
  createMarketMakerAccount,
  createMarketPause,
  createOpenedMarket,
  resumeMarket,
  createUser,
  setReleaseSetting,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { createOrder, openOrderIntake, placeTestOrder } from './test/orders.js';

const midnight = Date.parse('2024-02-29T00:00:00+09:00');
const at = (offset: number) => new Date(midnight + offset);
const settings = [
  [generation.enabled, true],
  [generation.model, 'claude-haiku-5-5'],
  [generation.dailyUsd, 4],
  [generation.monthlyUsd, 20],
  [CLAUDE_DAILY_DRAFT_LIMIT, 10],
] as const;
const empty = {
  attempts: '0',
  succeeded: '0',
  duplicates: '0',
  editedDrafts: '0',
  edits: '0',
  changedItems: '0',
};

describe.skipIf(!hasTestDb())('beta quality (#467)', () => {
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
  });
  const read = (from = at(0), to = at(100)) =>
    t.db.transaction((tx) => readBetaQuality(tx, from, to), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
  const set = (
    { key }: { key: string },
    value: unknown,
    status: 'approved' | 'test' = 'approved',
  ) => setReleaseSetting(t.db, { adminId, key, status, value });
  async function enableDrafts() {
    for (const [definition, value] of settings) await set(definition, value);
  }

  // Only committed receipts and history, no generation jobs or network.
  async function receipts() {
    const { id: createdBy } = await ensureAutomationAccount(t.db);
    const feedUrl = 'https://news.example/feed';
    const [source] = await t.db
      .insert(allowedSources)
      .values({
        name: '발표처',
        domain: 'news.example',
        kind: 'official',
        method: 'rss',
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
      approvedBy: adminId,
      reason: '공개 자료 확인',
    });
    return async (
      offset: number,
      status: 'running' | 'succeeded' | 'invalid_response' | 'provider_error',
      fake = false,
      finishedOffset = offset,
    ) => {
      const itemId = randomUUID(),
        issueId = randomUUID(),
        runId = randomUUID();
      const url = 'https://news.example/' + itemId;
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
        publishedAt: at(offset - 10),
      });
      await t.db.insert(issueGroups).values({ id: issueId, leadItemId: itemId });
      const success = status === 'succeeded';
      const draft = success ? await createMarket(t.db, { createdBy, status: 'draft' }) : null;
      const billed = success || status === 'invalid_response';
      await t.db.insert(claudeRuns).values({
        id: runId,
        kind: 'draft',
        trigger: 'scheduled',
        model: 'claude-opus-5-5',
        promptVersion: 'draft-v1',
        fake,
        status,
        reservedUsdE7: 1n,
        ...(billed ? { costUsdE7: 1n, inputTokens: 1, outputTokens: 1 } : {}),
        ...(draft ? { result: { categoryIds: [draft.categoryId] } } : {}),
        startedAt: at(offset - 1),
        finishedAt: status === 'running' ? null : at(finishedOffset),
      });
      await t.db.insert(issueDraftRuns).values({
        runId,
        itemId,
        issueId,
        approvalId,
        observedAt: at(offset - 5),
        ...(draft
          ? {
              marketId: draft.id,
              generatedAt: at(offset),
              lifecycle: 'active' as const,
              draftChecks: [],
            }
          : {}),
      });
      return { runId, issueId, draft };
    };
  }

  const update = (marketId: string, offset: number, payload: Record<string, unknown>) =>
    t.db.insert(adminActions).values({
      adminId,
      type: 'market_update',
      targetType: 'market',
      targetId: marketId,
      createdAt: at(offset),
      payload,
    });

  it('hides historical generation when the switch or any prerequisite is unapproved', async () => {
    expect(await read()).toEqual({
      generation: null,
      timedQuotes: '0',
      expiredWithoutRenewal: '0',
      botQuotes: '0',
      protectionEntries: '0',
      trialApprovals: '0',
      expandedTrials: '0',
    });
    await enableDrafts();
    expect((await read()).generation).toEqual(empty);
    const receipt = await receipts();
    await receipt(0, 'succeeded');
    for (const [definition, value] of settings) {
      await set(definition, value, 'test');
      expect((await read()).generation).toBeNull();
      await set(definition, value);
    }
    expect((await read()).generation).toEqual({ ...empty, attempts: '1', succeeded: '1' });
    await set(generation.enabled, false);
    expect((await read()).generation).toBeNull();
  });

  it('counts completed attempts once, exact duplicate blocks and pre-approval content edits only', async () => {
    await enableDrafts();
    const receipt = await receipts();
    const { draft } = await receipt(0, 'succeeded');
    const { runId, issueId } = await receipt(5, 'invalid_response');
    for (let i = 0; i < 2; i++) {
      const { id: marketId } = await createMarket(t.db);
      await t.db.insert(issueQuestionCandidates).values({ issueId, marketId, basis: 'title' });
      await t.db.insert(issueDraftMatchBlocks).values({ runId, issueId, marketId });
    }
    await receipt(6, 'provider_error');
    await receipt(7, 'invalid_response');
    await receipt(8, 'succeeded', true);
    await receipt(9, 'running');
    await receipt(-1, 'succeeded');
    await receipt(100, 'succeeded');
    const { draft: second } = await receipt(99, 'succeeded');
    const edit = (marketId: string, offset: number, version: number, changedItems: string[]) =>
      update(marketId, offset, { newContentVersion: { version, changedItems } });
    await edit(draft!.id, 1, 2, ['title', 'yesCondition']);
    await edit(draft!.id, 2, 3, ['liquidity']);
    await edit(draft!.id, 3, 4, ['title']);
    await t.db.insert(marketEvents).values({
      marketId: draft!.id,
      actorId: adminId,
      type: 'approved',
      fromStatus: 'review',
      toStatus: 'scheduled',
      createdAt: at(3),
      payload: { version: 4 },
    });
    await edit(draft!.id, 3, 5, ['noCondition']);
    await edit(draft!.id, 4, 6, ['title']);
    await edit(second!.id, 100, 2, ['closeAt']);
    expect((await read()).generation).toEqual({
      attempts: '5',
      succeeded: '2',
      duplicates: '1',
      editedDrafts: '1',
      edits: '2',
      changedItems: '3',
    });
    expect((await read(at(0), at(3))).generation).toEqual({
      ...empty,
      attempts: '1',
      succeeded: '1',
      editedDrafts: '1',
      edits: '1',
      changedItems: '2',
    });
  });

  it('counts generated tags and category corrections once per field, including unversioned edits', async () => {
    await enableDrafts();
    const receipt = await receipts();
    const { draft: tags } = await receipt(0, 'succeeded');
    const { draft: category } = await receipt(1, 'succeeded');
    const { draft: mixed } = await receipt(2, 'succeeded');
    const { draft: fake } = await receipt(3, 'succeeded', true);

    const before = { status: 'review', contentVersion: 1, tags: ['과학', '기술'], categoryId: 1 };
    const reordered = { ...before, tags: ['기술', '과학'] };
    await update(tags!.id, 5, { before, after: reordered });
    await update(tags!.id, 6, { before: reordered, after: { ...reordered, tags: [] } });
    await update(category!.id, 7, { before, after: { ...before, categoryId: 2 } });
    await update(mixed!.id, 8, {
      before,
      after: { ...before, contentVersion: 2, categoryId: 2, tags: ['경제'] },
      newContentVersion: { version: 2, changedItems: ['title'] },
    });
    await update(mixed!.id, 9, { before, after: { ...before, assignedAdminId: adminId } });
    await update(fake!.id, 10, { before, after: reordered });

    // An unversioned edit can share the approval millisecond. Its snapshots
    // distinguish the still-pending review from a subsequent scheduled edit.
    await t.db.insert(marketEvents).values({
      marketId: category!.id,
      actorId: adminId,
      type: 'approved',
      fromStatus: 'review',
      toStatus: 'scheduled',
      createdAt: at(7),
      payload: { version: 1 },
    });
    const scheduled = { ...before, categoryId: 2, status: 'scheduled' };
    await update(category!.id, 7, { before: scheduled, after: { ...scheduled, categoryId: 3 } });
    await update(category!.id, 8, { before: scheduled, after: { ...scheduled, tags: ['기술'] } });
    expect((await read()).generation).toEqual({
      ...empty,
      attempts: '3',
      succeeded: '3',
      editedDrafts: '3',
      edits: '4',
      changedItems: '6',
    });
  });

  it('uses completion for attempts and generation for edits across KST midnight', async () => {
    await enableDrafts();
    const receipt = await receipts();
    const { draft } = await receipt(-1, 'succeeded', false, 0);
    await update(draft!.id, 1, { newContentVersion: { version: 2, changedItems: ['title'] } });
    expect((await read(at(-10), at(0))).generation).toEqual(empty);
    const completed = { ...empty, attempts: '1', succeeded: '1' };
    expect((await read()).generation).toEqual(completed);
    expect((await read(at(-10), at(100))).generation).toEqual({
      ...completed,
      editedDrafts: '1',
      edits: '1',
      changedItems: '1',
    });
  });

  async function timedQuoteFixture() {
    const { market } = await createOpenedMarket(t.db, { m15Rules: true });
    const marketId = market.id;
    const userId = await createMarketMakerAccount(t.db);
    const instant = (ms: number) => new Date(market.openAt!.getTime() + ms);
    const quote = async (deadline: number, end: number | null) => {
      const [row] = await t.db
        .insert(orders)
        .values({
          marketId,
          userId,
          outcome: 'YES',
          side: 'buy',
          qty: 1,
          status: 'open',
          limitPrice: 40,
          protectedLimitPrice: 40,
          timeInForce: 'gtc',
          idempotencyKey: randomUUID(),
          createdAt: instant(0),
          expiresAt: instant(deadline),
        })
        .returning();
      if (end !== null)
        await t.db
          .update(orders)
          .set({ status: 'expired', endedAt: instant(end) })
          .where(eq(orders.id, row!.id));
    };
    return { marketId, userId, instant, quote };
  }

  it('tracks posted maker quotes and deadlines, excluding early exits and close-only expiry', async () => {
    const { marketId, userId, instant, quote } = await timedQuoteFixture();
    await quote(1000, 1001);
    await quote(1200, null);
    await quote(5000, 3000);
    await t.db.insert(marketEvents).values({
      marketId,
      type: 'closed',
      fromStatus: 'open',
      toStatus: 'closed',
      createdAt: instant(3000),
    });
    const order = { marketId, userId, createdAt: instant(0) };
    await createOrder(t.db, { ...order, status: 'expired', endedAt: instant(3000) });
    await createOrder(t.db, { ...order, status: 'rejected' });
    await createOrder(t.db, { ...order, status: 'cancelled', cancelReason: 'self_trade' });
    await createOrder(t.db, { ...order, status: 'filled', filledQty: 1 });
    await createOrder(t.db, { marketId, createdAt: instant(0) });
    await createOrder(t.db, { ...order, createdAt: instant(3000) });
    expect(await read(instant(0), instant(1000))).toMatchObject({
      botQuotes: '4',
      timedQuotes: '3',
      expiredWithoutRenewal: '0',
    });
    expect(await read(instant(0), instant(1002))).toMatchObject({ expiredWithoutRenewal: '1' });
    expect(await read(instant(0), instant(6000))).toMatchObject({
      botQuotes: '4',
      timedQuotes: '3',
      expiredWithoutRenewal: '2',
    });
    expect(await read(instant(1), instant(6000))).toMatchObject({ botQuotes: '0' });
  });

  it('keeps held quotes in the denominator when a deadline passes during a ledger pause', async () => {
    const { marketId, instant, quote } = await timedQuoteFixture();
    const { pause } = await createMarketPause(t.db, { marketId, reason: 'ledger_failure' });
    const start = pause.pausedAt.getTime() - instant(0).getTime();
    await quote(start, null);
    await quote(start + 1, null);
    expect(await read(instant(0), instant(start + 2))).toMatchObject({
      botQuotes: '2',
      timedQuotes: '2',
      expiredWithoutRenewal: '0',
    });
  });

  it('excludes deadlines from the start of a past ledger pause up to but not including resume', async () => {
    const { marketId, instant, quote } = await timedQuoteFixture();
    const { pause } = await resumeMarket(t.db, marketId, { pause: { reason: 'ledger_failure' } });
    const start = pause.pausedAt.getTime() - instant(0).getTime();
    const end = pause.endedAt!.getTime() - instant(0).getTime();
    // Reconstruct quotes posted at open and released at the recovery instant.
    await quote(start, end);
    await quote(end - 1, end);
    await quote(end, end);
    expect(await read(instant(0), instant(end))).toMatchObject({ expiredWithoutRenewal: '0' });
    expect(await read(instant(0), instant(end + 1))).toMatchObject({
      botQuotes: '3',
      timedQuotes: '3',
      expiredWithoutRenewal: '1',
    });
  });

  it('only counts the timed remainder that rested before protection withdrew both orders', async () => {
    await openOrderIntake(t.db, { adminId });
    await set(BOT_ORDER_TTL_SECONDS_SETTING, 60);
    await set(flow.windowSeconds, 60, 'test');
    await set(flow.minQty, 3, 'test');
    await set(flow.biasBp, 8_000, 'test');
    const { market } = await createOpenedMarket(t.db, { m15Rules: true });
    const marketId = market.id;
    const maker = await createMarketMakerAccount(t.db);
    const member = (await createUser(t.db, { balanceCoin: 1_000n })).user.id;
    const take = async (qty: number, limitPriceCoin: number) => {
      await placeTestOrder(t.db, {
        marketId,
        ownerId: member,
        outcome: 'NO',
        limitPriceCoin: 100 - limitPriceCoin,
        qty,
      });
      const result = await placeTestOrder(t.db, {
        marketId,
        ownerId: maker,
        limitPriceCoin,
        qty: qty + 1,
      });
      if (result.kind !== 'placed') throw new Error(result.kind);
      expect(result.order.filledQty).toBe(qty);
      expect(result.order.expiresAt).toBeInstanceOf(Date);
      return result;
    };
    const old = await take(1, 40);
    expect(old.order.status).toBe('partially_filled');
    const incoming = await take(2, 50);
    expect([...incoming.cancelledBotOrderIds].sort()).toEqual(
      [old.order.id, incoming.order.id].sort(),
    );
    expect(await read(market.openAt!, market.closeAt)).toMatchObject({
      botQuotes: '1',
      timedQuotes: '1',
      expiredWithoutRenewal: '0',
      protectionEntries: '1',
    });
  });

  it('keeps a renewed quote in the original denominator without treating its eventual expiry as stale', async () => {
    await openOrderIntake(t.db, { adminId });
    await set(BOT_ORDER_TTL_SECONDS_SETTING, 10);
    await set(BOT_ORDER_RENEW_SECONDS_SETTING, 1);
    const { market } = await createOpenedMarket(t.db, {
      m15Rules: true,
      liquiditySettings: {
        budgetCoin: 10_000n,
        maxLossCoin: 5_000n,
        b: 100_000,
        levels: 3,
        quantity: 10,
        safetyTicks: 1,
      },
    });
    const marketId = market.id;
    await t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId }));
    await t.db.execute(sql`SELECT pg_sleep_until(max(created_at)+interval '1 second') FROM orders`);
    expect(await renewMarketMakerOrders(t.db, marketId)).toBe(2);
    expect(await read(market.openAt!, market.closeAt)).toMatchObject({
      botQuotes: '2',
      timedQuotes: '2',
      expiredWithoutRenewal: '0',
    });
  });

  it('attributes successful expansion only to its own approved trial within the reporting cutoff', async () => {
    await openOrderIntake(t.db, { adminId });
    await set(MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING, 5, 'test');
    await set(observation.windowSeconds, 60, 'test');
    await set(observation.minQty, 2, 'test');
    await set(observation.biasBp, 0, 'test');
    const { market } = await createOpenedMarket(t.db, { m15Rules: true });
    const marketId = market.id;
    const maker = await createMarketMakerAccount(t.db);
    const member = (await createUser(t.db, { balanceCoin: 10_000n })).user.id;
    const decision = async () => ({
      marketId,
      adminId,
      baseVersion: 1,
      baseControlGeneration: String(
        (await readMarketMakerRuntime(t.db, marketId))!.controlGeneration,
      ),
      reason: '관측 결과 확인',
    });
    const approve = async () => {
      const { baseControlGeneration } = await decision();
      await t.db.transaction((tx) =>
        enterMarketMakerProtection(tx, {
          marketId,
          liquidityVersion: 1,
          controlGeneration: BigInt(baseControlGeneration),
          reason: 'directional_flow',
        }),
      );
      const incidentKey = (await t.db.transaction((tx) => readMarketMakerMetrics(tx, marketId)))
        ?.operation?.incidentKey;
      if (!incidentKey) throw new Error('missing incident');
      const body = await decision();
      return t.db.transaction((tx) => approveMarketMakerTrial(tx, { ...body, incidentKey }));
    };
    const first = await approve();
    const totals = () => read(market.openAt!, market.closeAt);
    expect(await totals()).toMatchObject({
      protectionEntries: '1',
      trialApprovals: '1',
      expandedTrials: '0',
    });
    for (const outcome of ['YES', 'NO'] as const) {
      const bid = { marketId, limitPriceCoin: 50, qty: 1 };
      await placeTestOrder(t.db, { ...bid, ownerId: maker, outcome });
      await placeTestOrder(t.db, {
        ...bid,
        ownerId: member,
        outcome: outcome === 'YES' ? 'NO' : 'YES',
      });
    }
    expect(await totals()).toMatchObject({ botQuotes: '2', expandedTrials: '0' });
    const body = await decision();
    const expansion = await t.db.transaction((tx) => expandMarketMakerTrial(tx, body));
    expect(await read(first.performedAt, expansion.performedAt)).toMatchObject({
      trialApprovals: '1',
      expandedTrials: '0',
    });
    expect(await totals()).toMatchObject({ expandedTrials: '1' });
    const second = await approve();
    expect(await totals()).toMatchObject({
      protectionEntries: '2',
      trialApprovals: '2',
      expandedTrials: '1',
    });
    expect(await read(second.performedAt, market.closeAt)).toMatchObject({
      trialApprovals: '1',
      expandedTrials: '0',
    });
  });
});
