import { randomUUID } from 'node:crypto';
import { lockMarket, requestSemanticReview, schema } from '@buddha/db';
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
import { CLAUDE_GENERATION_SETTINGS as keys, type ClaudeGenerationJobData } from '@buddha/shared';
import { MemoryObjectStorage } from '@buddha/storage';
import { Queue, QueueEvents } from 'bullmq';
import { eq, sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { pino } from 'pino';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as provider from './claude-provider.js';
import {
  claudeCostUsdE7,
  claudePeriods,
  runArticleClassification,
  runClaudeGeneration,
  type ClassificationInput,
} from './claude-generation.js';
import { createProcessor } from './index.js';
import { createWorker, enqueueClaudeGeneration } from '../queues.js';

const haiku = 'claude-haiku-5-5';
const opus = 'claude-opus-5-5';
const job = (
  kind: ClaudeGenerationJobData['kind'] = 'classification',
): ClaudeGenerationJobData => ({ runId: randomUUID(), kind, trigger: 'scheduled' });
const fake = { fake: true };
const manualValidation = (runId: string): ClaudeGenerationJobData => ({
  runId,
  kind: 'validation',
  trigger: 'manual',
});
const semanticResponse = (warnings: string[]) =>
  Response.json({
    type: 'message',
    role: 'assistant',
    model: opus,
    stop_reason: 'end_turn',
    usage: { input_tokens: 200, output_tokens: 20 },
    content: [{ type: 'text', text: JSON.stringify({ warnings }) }],
  });
const article: ClassificationInput = {
  title: '공개 일정',
  url: 'https://example.org/article',
  body: '공개 발표 일정을 다음 달로 조정했습니다.',
  publishedAt: '2026-12-14T03:00:00.000Z',
  collectedAt: '2026-12-14T03:15:00.000Z',
  source: '공식 기관',
  candidates: [{ id: randomUUID(), title: '같은 일정' }],
  markets: [{ id: randomUUID(), title: '발표가 연기될까?' }],
};

it('prices both sides of a long Haiku call at its own tier and keeps one input token exact', () => {
  expect(claudeCostUsdE7(haiku, 1, 0)).toBe(1n);
  expect(claudeCostUsdE7(haiku, 100_000, 2)).toBe(100_010n);
  expect(claudeCostUsdE7(haiku, 100_001, 2)).toBe(500_055n);
  expect(claudeCostUsdE7(opus, 100_001, 2)).toBe(4_000_440n);
});

it('resets each cap at KST midnight, including leap day and the year boundary', () => {
  expect(claudePeriods(new Date('2028-02-28T15:00:00Z'))).toMatchObject({
    day: '2028-02-29',
    month: '2028-02',
    endMonth: new Date('2028-02-29T15:00:00Z'),
  });
  const december = claudePeriods(new Date('2026-12-31T14:59:59.999Z'));
  const january = claudePeriods(new Date('2026-12-31T15:00:00Z'));
  expect(january.day).toBe('2027-01-01');
  expect(december.endDay).toEqual(january.startDay);
  expect(december.endMonth).toEqual(january.startMonth);
});

describe.skipIf(!hasTestDb())('Claude run admission, audit and spend (#432)', () => {
  let t: TestDb;
  let adminId: string;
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
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const set = (
    key: string,
    value: number | string | boolean,
    status: 'approved' | 'test' = 'approved',
  ) => setReleaseSetting(t.db, { adminId, key, value, status });
  async function configure(daily = 10, monthly = 100) {
    await set(keys.enabled.key, true);
    await set(keys.model.key, haiku);
    await set(keys.dailyUsd.key, daily);
    await set(keys.monthlyUsd.key, monthly);
  }
  const eligible = () =>
    createCategory(t.db, {
      slug: 'science',
      autoGenerationAllowed: true,
      scopeDescription: 'Not in outbound fields',
    });
  const run = async (id: string) =>
    (await t.db.select().from(schema.claudeRuns).where(eq(schema.claudeRuns.id, id)))[0]!;
  const alerts = () => t.db.select().from(schema.adminAlerts);
  async function vetted() {
    const category = await createCategory(t.db, { autoGenerationAllowed: false });
    const market = await createMarket(t.db, {
      status: 'draft',
      categoryId: category.id,
      createdBy: adminId,
      title: '올해 새 노선이 개통될까?',
      yesCondition: '기한까지 첫 여객 열차가 운행하면 YES.',
      noCondition: '기한까지 운행하지 않으면 NO.',
      description: 'Background excluded.',
    });
    const review = await t.db.transaction((tx) =>
      requestSemanticReview(tx, adminId, market.id, market.contentVersion, null),
    );
    if (!review) throw new Error('Test market was not vetted');
    return { market, input: manualValidation(review.runId) };
  }
  async function approveSource() {
    const feedUrl = 'https://example.org/' + randomUUID();
    const [source] = await t.db
      .insert(schema.allowedSources)
      .values({
        domain: 'example.org',
        feedUrl,
        enabled: true,
        kind: 'official',
        name: article.source,
        method: 'api',
        expectedIntervalMinutes: 60,
        updatedAt: new Date(),
      })
      .returning();
    const [approval] = await t.db
      .insert(schema.sourceArticleApprovals)
      .values({
        sourceId: source!.id,
        feedUrl,
        sourceUpdatedAt: source!.updatedAt,
        approvedBy: adminId,
        reason: '공개 일정 전용',
      })
      .returning();
    return approval!;
  }

  it('records a disabled run for missing credentials or an undecided or unapproved control without a call', async () => {
    const call = vi.spyOn(provider, 'callClaude');
    await eligible();
    await set(keys.enabled.key, true);
    await set(keys.model.key, haiku);
    await set(keys.monthlyUsd.key, 10);
    expect((await runClaudeGeneration(t.db, job(), fake)).status).toBe('disabled');
    await set(keys.dailyUsd.key, 2, 'test');
    expect((await runClaudeGeneration(t.db, job(), fake)).status).toBe('disabled');
    await set(keys.dailyUsd.key, 2);
    const input = job();
    expect((await runClaudeGeneration(t.db, input, { fake: false, apiKey: '  ' })).status).toBe(
      'disabled',
    );
    expect(await run(input.runId)).toMatchObject({
      status: 'disabled',
      reservedUsdE7: 0n,
      costUsdE7: 0n,
      model: haiku,
    });
    await set(keys.enabled.key, false);
    expect((await runClaudeGeneration(t.db, job(), fake)).status).toBe('disabled');
    expect(call).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends only allowed public category IDs and slugs, then stores a typed result and one receipt', async () => {
    const call = vi.spyOn(provider, 'callClaude');
    await configure();
    await createCategory(t.db, { slug: 'hidden', autoGenerationAllowed: false });
    expect((await runClaudeGeneration(t.db, job(), fake)).status).toBe('no_categories');
    const category = await eligible();
    const input = job();
    const result = await runClaudeGeneration(t.db, input, fake);
    expect(result).toEqual({ runId: input.runId, status: 'succeeded' });
    expect(await runClaudeGeneration(t.db, input, fake)).toEqual(result);
    expect(call).toHaveBeenCalledTimes(1);
    expect(call.mock.calls[0]![0]).toStrictEqual({
      kind: 'classification',
      model: haiku,
      categories: [{ id: category.id, slug: 'science' }],
    });
    expect(await run(input.runId)).toMatchObject({
      trigger: 'scheduled',
      kind: 'classification',
      model: haiku,
      promptVersion: provider.CLAUDE_PROMPT_VERSION,
      fake: true,
      status: 'succeeded',
      inputTokens: 200,
      outputTokens: 20,
      costUsdE7: 300n,
      result: { categoryIds: [category.id] },
    });
    expect(fetch).not.toHaveBeenCalled();
    await expect(
      t.db
        .update(schema.claudeRuns)
        .set({ costUsdE7: 0n })
        .where(eq(schema.claudeRuns.id, input.runId)),
    ).rejects.toThrow();
    await expect(t.db.delete(schema.claudeRuns)).rejects.toThrow();
  });

  it('returns article matches once and retains the validated IDs for recovery', async () => {
    await configure();
    const category = await eligible();
    const ids = [(await approveSource()).id, (await approveSource()).id];
    const runId = randomUUID();
    const classification = {
      categoryIds: [category.id],
      issueId: article.candidates[0]!.id,
      marketId: article.markets[0]!.id,
      sameQuestionMarketId: article.markets[0]!.id,
      stage: 'considering',
      resultKnown: false,
    };
    vi.mocked(fetch).mockResolvedValueOnce(
      Response.json({
        type: 'message',
        role: 'assistant',
        model: haiku,
        stop_reason: 'end_turn',
        usage: { input_tokens: 200, output_tokens: 20 },
        content: [{ type: 'text', text: JSON.stringify(classification) }],
      }),
    );
    const options = { fake: false, apiKey: 'test-only' };
    const input = structuredClone(article);
    const pending = runArticleClassification(t.db, runId, options, input, ids);
    input.body = 'later replacement';
    input.candidates[0]!.id = randomUUID();
    input.markets[0]!.title = 'later replacement';
    expect(await pending).toEqual({
      runId,
      status: 'succeeded',
      classification,
    });
    const message = vi.mocked(fetch).mock.calls[0]![1]?.body;
    expect(message).toContain(article.body);
    expect(message).not.toContain('later replacement');
    for (const id of ids) expect(message).not.toContain(id);
    const receipt = await run(runId);
    expect(receipt).toMatchObject({
      kind: 'classification',
      trigger: 'scheduled',
      promptVersion: 'article-v2',
      articleApprovalId: ids[0],
      matchedIssueId: classification.issueId,
      matchedMarketId: classification.marketId,
      sameQuestionMarketId: classification.sameQuestionMarketId,
      articleStage: 'considering',
      articleResultKnown: false,
      model: haiku,
      reservedUsdE7: 5_025_600n,
      costUsdE7: 300n,
    });
    expect(receipt.result).toStrictEqual({ categoryIds: [category.id] });
    expect(await runArticleClassification(t.db, runId, options, article, ids)).toEqual({
      runId,
      status: 'succeeded',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('skips an absent body without cost and applies the existing cap before classification', async () => {
    await configure(0.5);
    await eligible();
    const { id } = await approveSource();
    const ids = [id, id];
    const empty = randomUUID();
    const blocked = randomUUID();
    expect(
      await runArticleClassification(t.db, empty, fake, { ...article, body: '' }, ids),
    ).toEqual({
      runId: empty,
      status: 'invalid_input',
    });
    expect(await runArticleClassification(t.db, blocked, fake, article, ids)).toEqual({
      runId: blocked,
      status: 'budget_blocked',
    });
    for (const id of [empty, blocked]) {
      expect(await run(id)).toMatchObject({
        kind: 'classification',
        promptVersion: 'article-v2',
        result: null,
        reservedUsdE7: 0n,
        costUsdE7: 0n,
      });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('requires current approval IDs for the article and every candidate before spending', async () => {
    await configure();
    await eligible();
    const { id } = await approveSource();
    const options = { fake: false, apiKey: 'test-only' };
    for (const ids of [
      [],
      [id],
      [id, id, id],
      ['invalid', id],
      [randomUUID(), id],
      [id, randomUUID()],
    ]) {
      const runId = randomUUID();
      expect(await runArticleClassification(t.db, runId, options, article, ids)).toEqual({
        runId,
        status: 'invalid_input',
      });
      expect(await run(runId)).toMatchObject({
        promptVersion: 'article-v2',
        costUsdE7: 0n,
        reservedUsdE7: 0n,
        result: null,
      });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['budget', 'approval'] as const)(
    'defers without a receipt when the slot closes while waiting on the %s lock',
    async (lock) => {
      await configure();
      await eligible();
      const grant = await approveSource();
      const ids = [grant.id, grant.id];
      const runId = randomUUID();
      let active = true;
      let pending!: ReturnType<typeof runArticleClassification>;
      await t.db.transaction(async (tx) => {
        if (lock === 'budget') {
          await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('buddha:claude-spend'), 0)`);
        } else {
          await tx
            .select({ id: schema.allowedSources.id })
            .from(schema.allowedSources)
            .where(eq(schema.allowedSources.id, grant.sourceId))
            .for('update');
        }
        pending = runArticleClassification(
          t.db,
          runId,
          { fake: false, apiKey: 'test-only' },
          article,
          ids,
          () => active,
        );
        await waitForLockWaiter(t.db.$client, 'article waits for ' + lock);
        active = false;
      });
      expect(await pending).toStrictEqual({ runId, status: 'deferred' });
      expect(await run(runId)).toBeUndefined();
      expect(fetch).not.toHaveBeenCalled();
      active = true;
      expect(
        await runArticleClassification(t.db, runId, fake, article, ids, () => active),
      ).toMatchObject({ runId, status: 'succeeded' });
    },
  );

  it('checks for shutdown again before reserving an already prepared article', async () => {
    await configure();
    await eligible();
    const { id } = await approveSource();
    const runId = randomUUID();
    const prepare = provider.prepareArticleClassification;
    const drain = new AbortController();
    vi.spyOn(provider, 'prepareArticleClassification').mockImplementationOnce((...args) => {
      const prepared = prepare(...args);
      drain.abort();
      return prepared;
    });
    const result = await runArticleClassification(
      t.db,
      runId,
      { fake: false, apiKey: 'test-only' },
      article,
      [id, id],
      () => !drain.signal.aborted,
    );
    expect(result).toStrictEqual({ runId, status: 'deferred' });
    expect(await run(runId)).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rechecks the original candidate approval after a revocation during the budget wait', async () => {
    await configure();
    await eligible();
    const primary = await approveSource();
    const candidate = await approveSource();
    const ids = [primary.id, candidate.id];
    const runId = randomUUID();
    let pending!: ReturnType<typeof runArticleClassification>;
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('buddha:claude-spend'), 0)`);
      pending = runArticleClassification(
        t.db,
        runId,
        { fake: false, apiKey: 'test-only' },
        article,
        ids,
      );
      ids[1] = primary.id;
      await waitForLockWaiter(t.db.$client, 'article classification waits on the budget');
      await tx
        .update(schema.allowedSources)
        .set({ enabled: false })
        .where(eq(schema.allowedSources.id, candidate.sourceId));
    });
    expect(await pending).toEqual({ runId, status: 'invalid_input' });
    expect(await run(runId)).toMatchObject({ reservedUsdE7: 0n, costUsdE7: 0n, result: null });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('cannot opt a category run into the article contract through extra job properties', async () => {
    await configure();
    await eligible();
    const classify = vi.spyOn(provider, 'prepareArticleClassification');
    const { id } = await approveSource();
    const input = { ...job(), article, approvalIds: [id, id], promptVersion: 'article-v2' };
    expect(await runClaudeGeneration(t.db, input, fake)).toEqual({
      runId: input.runId,
      status: 'succeeded',
    });
    expect((await run(input.runId)).promptVersion).toBe('category-v1');
    expect(classify).not.toHaveBeenCalled();
  });

  it('dispatches manual validation only for an explicitly vetted version and never reads category input', async () => {
    await configure();
    const { market, input } = await vetted();
    const options = { fake: false, apiKey: 'test-only' };
    const warnings = ['claudeTitleMismatch', 'claudeResultKnown'];
    vi.mocked(fetch).mockResolvedValueOnce(semanticResponse(warnings));
    const jobWithExtras = { ...input, title: 'injected', article, categories: [{ id: 1 }] };
    const result = { runId: input.runId, status: 'succeeded' };
    expect(await runClaudeGeneration(t.db, jobWithExtras, options)).toStrictEqual(result);
    expect(await runClaudeGeneration(t.db, input, options)).toStrictEqual(result);
    expect(fetch).toHaveBeenCalledOnce();
    const sent = vi.mocked(fetch).mock.calls[0]![1]?.body;
    expect(sent).toContain(market.title);
    for (const field of [
      market.id,
      adminId,
      input.runId,
      'injected',
      'Background excluded',
      article.url,
    ]) {
      expect(sent).not.toContain(field);
    }
    const row = await run(input.runId);
    expect(row).toMatchObject({
      status: 'succeeded',
      promptVersion: 'semantic-v1',
      kind: 'validation',
      trigger: 'manual',
      model: opus,
      costUsdE7: 12_000n,
      reservedUsdE7: 40_204_800n,
      semanticWarnings: warnings,
      result: { categoryIds: [] },
      articleApprovalId: null,
      matchedIssueId: null,
      matchedMarketId: null,
    });
    expect(Object.values(row)).not.toContain(market.title);
  });

  it('does not reserve for a missing authorization or an edit during the spend-lock wait', async () => {
    await configure();
    await eligible(); // Category fallback could otherwise call the provider.
    const { market, input } = await vetted();
    const options = { fake: false, apiKey: 'test-only' };
    const unvetted = manualValidation(randomUUID());
    expect(await runClaudeGeneration(t.db, unvetted, options)).toEqual({
      runId: unvetted.runId,
      status: 'invalid_input',
    });
    let pending!: ReturnType<typeof runClaudeGeneration>;
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('buddha:claude-spend'), 0)`);
      pending = runClaudeGeneration(t.db, input, options);
      await waitForLockWaiter(t.db.$client, 'manual validation waits on the budget');
      await tx
        .update(schema.markets)
        .set({ contentVersion: market.contentVersion + 1, title: '다른 질문' })
        .where(eq(schema.markets.id, market.id));
    });
    expect(await pending).toEqual({ runId: input.runId, status: 'invalid_input' });
    for (const { runId } of [input, unvetted]) {
      expect(await run(runId)).toMatchObject({
        promptVersion: 'semantic-v1',
        reservedUsdE7: 0n,
        costUsdE7: 0n,
        result: null,
        semanticWarnings: null,
      });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('records one regular refusal without exposing the response or recharging a replay', async () => {
    await configure();
    await eligible();
    const input = job();
    const options = { fake: false, apiKey: 'test-only' };
    vi.mocked(fetch).mockResolvedValueOnce(
      Response.json({
        type: 'message',
        role: 'assistant',
        model: haiku,
        stop_reason: 'refusal',
        usage: { input_tokens: 200, output_tokens: 10 },
        content: [{ type: 'text', text: 'unapproved explanation' }],
      }),
    );
    for (let i = 0; i < 2; i++) {
      expect(await runClaudeGeneration(t.db, input, options)).toEqual({
        runId: input.runId,
        status: 'invalid_response',
      });
    }
    expect(fetch).toHaveBeenCalledOnce();
    expect(await run(input.runId)).toMatchObject({
      status: 'invalid_response',
      costUsdE7: 250n,
      result: null,
    });
    const rows = await alerts();
    expect(rows).toMatchObject([
      {
        type: 'generation_refused',
        eventKey: 'claude:' + input.runId,
        urgency: 'regular',
      },
    ]);
    expect(rows[0]!.params).toStrictEqual({
      kind: 'classification',
      urgent: false,
      reason: 'refusal',
    });
    expect(await t.db.select().from(schema.adminAlertDeliveries)).toMatchObject([
      { alertId: rows[0]!.id, recipientId: adminId, channel: 'email', status: 'pending' },
    ]);
  });

  it('keeps known charges if alert delivery insertion fails and logs no private error', async () => {
    await configure();
    await eligible();
    const input = job();
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.mocked(fetch).mockImplementationOnce(() => {
      const transaction = t.db.transaction.bind(t.db);
      vi.spyOn(t.db, 'transaction').mockImplementationOnce((work) =>
        transaction((tx) => {
          const nested = tx.transaction.bind(tx);
          vi.spyOn(tx, 'transaction').mockImplementationOnce((write) =>
            nested(async (savepoint) => {
              await write(savepoint);
              throw new Error('sensitive database message');
            }),
          );
          return work(tx);
        }),
      );
      return Promise.resolve(
        Response.json({
          type: 'message',
          role: 'assistant',
          model: haiku,
          stop_reason: 'max_tokens',
          usage: { input_tokens: 200, output_tokens: 10 },
          content: [],
        }),
      );
    });
    expect(await runClaudeGeneration(t.db, input, { fake: false, apiKey: 'test-only' })).toEqual({
      runId: input.runId,
      status: 'invalid_response',
    });
    expect(await run(input.runId)).toMatchObject({
      status: 'invalid_response',
      costUsdE7: 250n,
      result: null,
    });
    expect(warning.mock.calls).toEqual([['Generation alert could not be recorded']]);
    expect(await alerts()).toEqual([]);
    expect(await t.db.select().from(schema.adminAlertDeliveries)).toEqual([]);
  });

  it('settles under the market lock and charges malformed semantic output without storing it', async () => {
    await configure();
    const { market, input } = await vetted();
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    vi.mocked(fetch).mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      return semanticResponse(['claudeTitleMismatch', 'unapproved text']);
    });
    const pending = runClaudeGeneration(t.db, input, { fake: false, apiKey: 'test-only' });
    await Promise.race([started.promise, pending]);
    await t.db.transaction(async (tx) => {
      await lockMarket(tx, market.id);
      release.resolve();
      await waitForLockWaiter(t.db.$client, 'semantic settlement waits on market approval');
      expect(await run(input.runId)).toMatchObject({ status: 'running', semanticWarnings: null });
    });
    expect(await pending).toEqual({ runId: input.runId, status: 'invalid_response' });
    expect(await run(input.runId)).toMatchObject({
      status: 'invalid_response',
      costUsdE7: 12_000n,
      semanticWarnings: null,
      result: null,
    });
    const rows = await alerts();
    expect(rows).toMatchObject([
      {
        type: 'generation_failed',
        eventKey: 'claude:' + input.runId,
        urgency: 'regular',
      },
    ]);
    expect(rows[0]!.params).toStrictEqual({
      kind: 'validation',
      urgent: false,
      reason: 'invalid_response',
    });
  });

  it.each(['disabled', 'budget_blocked'] as const)(
    'honours %s for vetted versions',
    async (status) => {
      await configure(4);
      const { input } = await vetted();
      const options =
        status === 'disabled' ? { fake: false } : { fake: false, apiKey: 'test-only' };
      expect(await runClaudeGeneration(t.db, input, options)).toEqual({
        runId: input.runId,
        status,
      });
      expect(await run(input.runId)).toMatchObject({
        status,
        promptVersion: 'semantic-v1',
        reservedUsdE7: 0n,
        costUsdE7: 0n,
        semanticWarnings: null,
        result: null,
      });
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it('refuses a queued draft with no approved in-memory observation before spending', async () => {
    await configure();
    await eligible();
    const call = vi.spyOn(provider, 'callClaude');
    const input = job('draft');
    expect((await runClaudeGeneration(t.db, input, fake)).status).toBe('invalid_input');
    expect(await run(input.runId)).toMatchObject({ reservedUsdE7: 0n, costUsdE7: 0n });
    expect(call).not.toHaveBeenCalled();
  });

  it.each(['validation'] as const)(
    'always uses Opus for %s and charges malformed answers without storing them',
    async (kind) => {
      await configure();
      await eligible();
      vi.spyOn(provider, 'callClaude').mockResolvedValue({
        status: 'invalid_response',
        inputTokens: 200,
        outputTokens: 20,
      });
      const input = job(kind);
      expect((await runClaudeGeneration(t.db, input, fake)).status).toBe('invalid_response');
      expect(await run(input.runId)).toMatchObject({
        model: opus,
        costUsdE7: 12_000n,
        result: null,
      });
    },
  );

  it.each([
    [0.5, 10, 'daily'],
    [10, 0.5, 'monthly'],
  ] as const)(
    'refuses a call exceeding %s per day or %s per month and deduplicates the %s alert',
    async (daily, monthly, period) => {
      await configure(daily, monthly);
      await eligible();
      const call = vi.spyOn(provider, 'callClaude');
      for (let i = 0; i < 2; i++) {
        expect(
          (await runClaudeGeneration(t.db, job(), { fake: false, apiKey: 'test-only' })).status,
        ).toBe('budget_blocked');
      }
      expect(call).not.toHaveBeenCalled();
      expect(await alerts()).toMatchObject([
        { type: 'claude_budget_limit', params: { period, reason: 'insufficient_headroom' } },
      ]);
      expect(await t.db.select().from(schema.adminAlertDeliveries)).toMatchObject([
        { recipientId: adminId, status: 'pending' },
      ]);
    },
  );

  it.skipIf(!process.env.TEST_REDIS_URL)(
    'delivers a fake run on the generation queue and leaves no response in Redis',
    async () => {
      await configure();
      await eligible();
      const input = job();
      const connection = new Redis(process.env.TEST_REDIS_URL!, { maxRetriesPerRequest: null });
      const prefix = 'test-claude-' + randomUUID();
      const queue = new Queue<ClaudeGenerationJobData>('generation', { connection, prefix });
      const events = new QueueEvents('generation', { connection, prefix });
      const processor = createProcessor({
        db: t.db,
        auditDb: t.db,
        generation: fake,
        logger: pino({ level: 'silent' }),
        storage: new MemoryObjectStorage(),
        publish: async () => {},
        enqueueMarketMaker: async () => {},
        enqueueMarketMakerRecall: async () => {},
        enqueueFinalize: async () => {},
      });
      const worker = createWorker('generation', processor, connection, { prefix });
      let running: Promise<void> | undefined;
      try {
        await Promise.all([events.waitUntilReady(), worker.waitUntilReady()]);
        await enqueueClaudeGeneration(queue, input);
        const queued = await queue.getJob('claude.generate.' + input.runId);
        expect(queued?.data).toEqual(input);
        expect(worker.isRunning()).toBe(false);
        expect(await queued!.getState()).toBe('waiting');
        running = worker.run();
        expect(await queued!.waitUntilFinished(events, 5000)).toEqual({
          runId: input.runId,
          status: 'succeeded',
        });
        expect(await run(input.runId)).toMatchObject({ fake: true, costUsdE7: 300n });
        const { input: semantic } = await vetted();
        await enqueueClaudeGeneration(queue, semantic);
        const review = await queue.getJob('claude.generate.' + semantic.runId);
        expect(review?.data).toStrictEqual(semantic);
        expect(await review!.waitUntilFinished(events, 5000)).toStrictEqual({
          runId: semantic.runId,
          status: 'succeeded',
        });
        expect(await run(semantic.runId)).toMatchObject({
          fake: true,
          promptVersion: 'semantic-v1',
          semanticWarnings: [],
          result: { categoryIds: [] },
          model: opus,
          costUsdE7: 12_000n,
        });
        expect(fetch).not.toHaveBeenCalled();
      } finally {
        await worker.close();
        await running;
        await events.close();
        await queue.obliterate({ force: true });
        await queue.close();
        await connection.quit();
      }
    },
  );

  it('alerts immediately when confirmed usage reaches both limits and refuses the next call', async () => {
    await configure(0.51, 0.51);
    await eligible();
    // 0.00744 already spent leaves exactly 0.50256 for the next reservation.
    const now = new Date();
    await t.db.insert(schema.claudeRuns).values({
      id: randomUUID(),
      kind: 'classification',
      trigger: 'manual',
      model: haiku,
      promptVersion: provider.CLAUDE_PROMPT_VERSION,
      fake: true,
      status: 'invalid_response',
      reservedUsdE7: 5_025_600n,
      costUsdE7: 74_400n,
      inputTokens: 74_400,
      outputTokens: 0,
      startedAt: now,
      finishedAt: now,
    });
    const call = vi.spyOn(provider, 'callClaude').mockResolvedValue({
      status: 'invalid_response',
      inputTokens: 1_000_000,
      outputTokens: 1024,
    });
    expect((await runClaudeGeneration(t.db, job(), fake)).status).toBe('invalid_response');
    const rows = await alerts();
    expect(rows.map((row) => row.params.period).sort()).toEqual(['daily', 'monthly']);
    expect(rows.every((row) => row.params.reason === 'reached')).toBe(true);
    expect((await runClaudeGeneration(t.db, job(), fake)).status).toBe('budget_blocked');
    expect(call).toHaveBeenCalledTimes(1);
    expect(await alerts()).toHaveLength(2);
  });

  it('uses the current limit when settling across an increase and a second reservation', async () => {
    await configure(0.51, 100);
    await eligible();
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<provider.ClaudeReply>();
    const call = vi
      .spyOn(provider, 'callClaude')
      .mockImplementationOnce(() => {
        started.resolve();
        return pending.promise;
      })
      .mockResolvedValue({ status: 'provider_error' });
    const work = runClaudeGeneration(t.db, job(), fake);
    await started.promise;
    try {
      await set(keys.dailyUsd.key, 10);
      expect((await runClaudeGeneration(t.db, job('validation'), fake)).status).toBe(
        'provider_error',
      );
    } finally {
      pending.resolve({ status: 'invalid_response', inputTokens: 100, outputTokens: 10 });
    }
    expect((await work).status).toBe('invalid_response');
    expect(await alerts()).toHaveLength(0);
    await set(keys.dailyUsd.key, 4);
    expect((await runClaudeGeneration(t.db, job(), fake)).status).toBe('budget_blocked');
    expect(await alerts()).toMatchObject([
      { params: { period: 'daily', limitUsd: 4, reason: 'reached' } },
    ]);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('counts a concurrent reservation, suppresses duplicate deliveries and keeps unknown usage charged', async () => {
    await configure(0.51, 10);
    await eligible();
    const first = job();
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<provider.ClaudeReply>();
    const call = vi.spyOn(provider, 'callClaude').mockImplementation(() => {
      started.resolve();
      return pending.promise;
    });
    const work = runClaudeGeneration(t.db, first, fake);
    await started.promise;
    try {
      expect((await run(first.runId)).status).toBe('running');
      expect((await runClaudeGeneration(t.db, first, fake)).status).toBe('running');
      expect((await runClaudeGeneration(t.db, job(), fake)).status).toBe('budget_blocked');
    } finally {
      pending.resolve({ status: 'provider_error' });
    }
    expect((await work).status).toBe('provider_error');
    expect(await run(first.runId)).toMatchObject({ costUsdE7: null, reservedUsdE7: 5_025_600n });
    expect((await runClaudeGeneration(t.db, job(), fake)).status).toBe('budget_blocked');
    expect(call).toHaveBeenCalledTimes(1);
    expect(await alerts()).toHaveLength(1);
    expect(await t.db.select().from(schema.adminAlertDeliveries)).toHaveLength(0);
  });
});
