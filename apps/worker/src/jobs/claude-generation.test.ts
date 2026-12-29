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
import {
  CLAUDE_GENERATION_SETTINGS as keys,
  JOB_NAMES,
  type ClaudeGenerationJobData,
} from '@buddha/shared';
import { MemoryObjectStorage } from '@buddha/storage';
import { Queue, QueueEvents } from 'bullmq';
import { eq, sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { pino } from 'pino';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as provider from './claude-provider.js';
import {
  classificationFitsShare,
  claudeCostUsdE7,
  claudePeriods,
  runArticleClassification,
  runClaudeGeneration,
  type ClassificationInput,
} from './claude-generation.js';
import { createProcessor } from './index.js';
import { createWorker } from '../queues.js';

const haiku = 'claude-haiku-5-5';
const opus = 'claude-opus-5-5';
const fake = { fake: true };
const live = { fake: false, apiKey: 'test-only' };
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

it('keeps Opus for classification up to exactly 60% of a daily cap', () => {
  const cap = 50_000_000n;
  expect(classificationFitsShare(0n, 30_000_000n, cap)).toBe(true);
  expect(classificationFitsShare(29_000_000n, 1_000_000n, cap)).toBe(true);
  expect(classificationFitsShare(29_000_000n, 1_000_001n, cap)).toBe(false);
  expect(classificationFitsShare(30_000_001n, 0n, cap)).toBe(false);
  // The smallest cap an admin can enter, 0.01 USD, has no rounding either.
  expect(classificationFitsShare(59_999n, 1n, 100_000n)).toBe(true);
  expect(classificationFitsShare(59_999n, 2n, 100_000n)).toBe(false);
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
  const runsAbout = (itemId: string) =>
    t.db.select().from(schema.claudeRuns).where(eq(schema.claudeRuns.itemId, itemId));
  /** The stored observation a run points at. Its text never reaches a call. */
  async function collected() {
    const id = randomUUID();
    const url = 'https://example.org/' + id;
    await t.db.insert(schema.collectedItems).values({
      id,
      sourceKind: 'admin',
      sourceName: '관리자 입력',
      url,
      canonicalUrl: url,
      title: 'Not in outbound fields',
      titleFingerprint: 'a'.repeat(64),
      excerpt: '',
      fingerprint: 'b'.repeat(64),
      publishedAt: new Date(article.publishedAt),
    });
    return id;
  }
  const alerts = () => t.db.select().from(schema.adminAlerts);
  const budgetAlerts = async () =>
    (await alerts()).filter((row) => row.type === 'claude_budget_limit');
  const answer = (data: unknown, change: object = {}) =>
    Response.json({
      type: 'message',
      role: 'assistant',
      model: haiku,
      stop_reason: 'end_turn',
      usage: { input_tokens: 200, output_tokens: 20 },
      content: [{ type: 'text', text: JSON.stringify(data) }],
      ...change,
    });
  /** An approved article, as the collector classifies it, and the most one call can cost. */
  async function sorter() {
    const { id: categoryId, slug } = await eligible();
    const { id } = await approveSource();
    const worst = (model: provider.ClaudeModel = haiku) => {
      const categories = [{ id: categoryId, slug }];
      const request = provider.prepareArticleClassification({ model, categories }, article)!;
      return claudeCostUsdE7(model, request.maxInputTokens, request.maxOutputTokens);
    };
    return {
      categoryId,
      reserved: { [haiku]: worst(haiku), [opus]: worst(opus) },
      classify: async (options: Parameters<typeof runArticleClassification>[2], itemId?: string) =>
        runArticleClassification(t.db, itemId ?? (await collected()), options, article, [id, id]),
    };
  }
  /** Replaces the dispatch alone. The request, its bound and the reservation stay real. */
  function stubSend(send: (request: provider.PreparedRequest) => Promise<provider.ClaudeReply>) {
    const prepare = provider.prepareArticleClassification;
    const call = vi.fn(send);
    vi.spyOn(provider, 'prepareArticleClassification').mockImplementation((...args) => {
      const request = prepare(...args);
      return request && { ...request, send: () => call(request) };
    });
    return call;
  }
  /** A settled run of today that cost `cost`. */
  async function spent(cost: bigint, change: Partial<typeof schema.claudeRuns.$inferInsert> = {}) {
    const now = new Date();
    const { kind = 'classification' } = change;
    await t.db.insert(schema.claudeRuns).values({
      id: randomUUID(),
      kind,
      itemId: kind === 'classification' ? await collected() : null,
      trigger: 'scheduled',
      model: haiku,
      promptVersion: provider.ARTICLE_PROMPT_VERSION,
      fake: false,
      status: 'invalid_response',
      reservedUsdE7: cost,
      costUsdE7: cost,
      inputTokens: 1,
      outputTokens: 0,
      startedAt: now,
      finishedAt: now,
      ...change,
    });
  }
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

  it('runs on the launch values with nothing stored, and stops for a stored 미정', async () => {
    const { classify, reserved } = await sorter();
    const { runId, status } = await classify(fake);
    expect(status).toBe('succeeded');
    expect(await run(runId)).toMatchObject({ model: opus, reservedUsdE7: reserved[opus] });
    // Without a key and without fake answers the same values send nothing.
    expect((await classify({ fake: false })).status).toBe('disabled');
    for (const { key } of [keys.enabled, keys.model, keys.dailyUsd, keys.monthlyUsd]) {
      await setReleaseSetting(t.db, { adminId, key, status: 'undecided', value: null });
      expect((await classify(live)).status, key).toBe('disabled');
      await set(key, { [keys.enabled.key]: true, [keys.model.key]: haiku }[key] ?? 10);
    }
    expect((await classify(fake)).status).toBe('succeeded');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('records a disabled run for missing credentials or an unapproved control without a call', async () => {
    const { classify } = await sorter();
    await configure();
    await set(keys.dailyUsd.key, 2, 'test');
    expect((await classify(live)).status).toBe('disabled');
    await set(keys.dailyUsd.key, 2);
    const { runId, status } = await classify({ fake: false, apiKey: '  ' });
    expect(status).toBe('disabled');
    expect(await run(runId)).toMatchObject({
      status: 'disabled',
      reservedUsdE7: 0n,
      costUsdE7: 0n,
      model: haiku,
    });
    await set(keys.enabled.key, false);
    expect((await classify(live)).status).toBe('disabled');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends only allowed public category IDs and slugs, then stores a typed result and one receipt', async () => {
    const prepare = vi.spyOn(provider, 'prepareArticleClassification');
    await configure();
    await createCategory(t.db, { slug: 'hidden', autoGenerationAllowed: false });
    const { id } = await approveSource();
    const none = await runArticleClassification(t.db, await collected(), fake, article, [id, id]);
    expect(none.status).toBe('no_categories');
    expect(prepare).not.toHaveBeenCalled();
    const { categoryId, classify, reserved } = await sorter();
    prepare.mockClear();
    const itemId = await collected();
    const result = await classify(fake, itemId);
    const { runId } = result;
    expect(result).toMatchObject({ status: 'succeeded', classification: { issueId: null } });
    expect(await classify(fake, itemId)).toEqual({ runId, status: 'succeeded' });
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(prepare.mock.calls[0]![0]).toStrictEqual({
      model: haiku,
      categories: [{ id: categoryId, slug: 'science' }],
    });
    expect(await run(runId)).toMatchObject({
      trigger: 'scheduled',
      kind: 'classification',
      itemId,
      model: haiku,
      promptVersion: provider.ARTICLE_PROMPT_VERSION,
      fake: true,
      status: 'succeeded',
      inputTokens: 200,
      outputTokens: 20,
      reservedUsdE7: reserved[haiku],
      costUsdE7: 300n,
      result: { categoryIds: [categoryId] },
    });
    expect(fetch).not.toHaveBeenCalled();
    await expect(
      t.db.update(schema.claudeRuns).set({ costUsdE7: 0n }).where(eq(schema.claudeRuns.id, runId)),
    ).rejects.toThrow();
    await expect(t.db.delete(schema.claudeRuns)).rejects.toThrow();
  });

  it('returns article matches once and retains the validated IDs for recovery', async () => {
    await configure();
    const category = await eligible();
    const ids = [(await approveSource()).id, (await approveSource()).id];
    const itemId = await collected();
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
    const options = live;
    const input = structuredClone(article);
    const pending = runArticleClassification(t.db, itemId, options, input, ids);
    input.body = 'later replacement';
    input.candidates[0]!.id = randomUUID();
    input.markets[0]!.title = 'later replacement';
    const { runId, ...reply } = await pending;
    expect(reply).toEqual({ status: 'succeeded', classification });
    const message = vi.mocked(fetch).mock.calls[0]![1]?.body;
    expect(message).toContain(article.body);
    expect(message).not.toContain('later replacement');
    for (const id of ids) expect(message).not.toContain(id);
    const receipt = await run(runId);
    const inputBound = Buffer.byteLength(message as string) + 8_192;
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
      reservedUsdE7: claudeCostUsdE7(haiku, inputBound, 2_048),
      costUsdE7: 300n,
    });
    expect(receipt.result).toStrictEqual({ categoryIds: [category.id] });
    expect(await runArticleClassification(t.db, itemId, options, article, ids)).toEqual({
      runId,
      status: 'succeeded',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('skips an absent body without cost and applies the existing cap before classification', async () => {
    await configure(0.01);
    await spent(99_999n, { fake: true });
    await eligible();
    const { id } = await approveSource();
    const ids = [id, id];
    for (const [body, status] of [
      ['', 'invalid_input'],
      [article.body, 'budget_blocked'],
    ] as const) {
      const input = { ...article, body };
      const result = await runArticleClassification(t.db, await collected(), fake, input, ids);
      expect(result).toEqual({ runId: result.runId, status });
      expect(await run(result.runId)).toMatchObject({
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
    const options = live;
    for (const ids of [
      [],
      [id],
      [id, id, id],
      ['invalid', id],
      [randomUUID(), id],
      [id, randomUUID()],
    ]) {
      const result = await runArticleClassification(t.db, await collected(), options, article, ids);
      expect(result).toEqual({ runId: result.runId, status: 'invalid_input' });
      expect(await run(result.runId)).toMatchObject({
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
      const itemId = await collected();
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
          itemId,
          { fake: false, apiKey: 'test-only' },
          article,
          ids,
          () => active,
        );
        await waitForLockWaiter(t.db.$client, 'article waits for ' + lock);
        active = false;
      });
      expect((await pending).status).toBe('deferred');
      expect(await runsAbout(itemId)).toEqual([]);
      expect(fetch).not.toHaveBeenCalled();
      active = true;
      const next = await runArticleClassification(t.db, itemId, fake, article, ids, () => active);
      expect(next.status).toBe('succeeded');
    },
  );

  it('checks for shutdown again before reserving an already prepared article', async () => {
    await configure();
    await eligible();
    const { id } = await approveSource();
    const itemId = await collected();
    const prepare = provider.prepareArticleClassification;
    const drain = new AbortController();
    vi.spyOn(provider, 'prepareArticleClassification').mockImplementationOnce((...args) => {
      const prepared = prepare(...args);
      drain.abort();
      return prepared;
    });
    const result = await runArticleClassification(
      t.db,
      itemId,
      { fake: false, apiKey: 'test-only' },
      article,
      [id, id],
      () => !drain.signal.aborted,
    );
    expect(result).toStrictEqual({ runId: result.runId, status: 'deferred' });
    expect(await runsAbout(itemId)).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rechecks the original candidate approval after a revocation during the budget wait', async () => {
    await configure();
    await eligible();
    const primary = await approveSource();
    const candidate = await approveSource();
    const ids = [primary.id, candidate.id];
    const itemId = await collected();
    let pending!: ReturnType<typeof runArticleClassification>;
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('buddha:claude-spend'), 0)`);
      pending = runArticleClassification(
        t.db,
        itemId,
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
    expect((await pending).status).toBe('invalid_input');
    expect(await runsAbout(itemId)).toMatchObject([
      { status: 'invalid_input', reservedUsdE7: 0n, costUsdE7: 0n, result: null },
    ]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('never spends on a review nobody asked for, whatever its job carries', async () => {
    await configure();
    const { id } = await approveSource();
    await eligible();
    const runId = randomUUID();
    const task = { article, approvalIds: [id, id], promptVersion: 'article-v2' };
    const input = { runId, kind: 'validation', trigger: 'scheduled', ...task } as const;
    const result = { runId, status: 'invalid_input' };
    expect(await runClaudeGeneration(t.db, input, live)).toEqual(result);
    expect(await run(runId)).toMatchObject({
      promptVersion: 'semantic-v1',
      reservedUsdE7: 0n,
      costUsdE7: 0n,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('dispatches manual validation only for an explicitly vetted version and never reads category input', async () => {
    await configure();
    const { market, input } = await vetted();
    const options = live;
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
      reservedUsdE7: claudeCostUsdE7(opus, Buffer.byteLength(sent as string) + 8_192, 4_096),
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
    const options = live;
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

  it.each([
    ['refusal', 'generation_refused'],
    ['max_tokens', 'generation_failed'],
  ] as const)(
    'records one regular %s without exposing the response or recharging a replay',
    async (reason, type) => {
      await configure();
      const { classify } = await sorter();
      const itemId = await collected();
      vi.mocked(fetch).mockResolvedValueOnce(
        answer('unapproved explanation', {
          stop_reason: reason,
          usage: { input_tokens: 200, output_tokens: 10 },
        }),
      );
      const { runId } = await classify(live, itemId);
      // Another answer to the same article would not be better, so it is not asked for again.
      expect(await classify(live, itemId)).toEqual({ runId, status: 'invalid_response' });
      expect(fetch).toHaveBeenCalledOnce();
      expect(await run(runId)).toMatchObject({
        status: 'invalid_response',
        costUsdE7: 250n,
        result: null,
      });
      const rows = await alerts();
      expect(rows).toMatchObject([
        {
          type,
          eventKey: 'claude:' + runId,
          urgency: 'regular',
        },
      ]);
      expect(rows[0]!.params).toStrictEqual({
        kind: 'classification',
        urgent: false,
        reason,
      });
      expect(await t.db.select().from(schema.adminAlertDeliveries)).toMatchObject([
        { alertId: rows[0]!.id, recipientId: adminId, channel: 'email', status: 'pending' },
      ]);
    },
  );

  it('keeps known charges if alert delivery insertion fails and logs no private error', async () => {
    await configure();
    const { classify } = await sorter();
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
        answer(null, { content: [], usage: { input_tokens: 200, output_tokens: 10 } }),
      );
    });
    const { runId } = await classify(live);
    expect(await run(runId)).toMatchObject({
      status: 'invalid_response',
      costUsdE7: 250n,
      result: null,
    });
    expect(warning.mock.calls).toEqual([['Generation alert could not be recorded']]);
    expect(await alerts()).toEqual([]);
    expect(await t.db.select().from(schema.adminAlertDeliveries)).toEqual([]);
  });

  it('keeps a paid result and its cost when the alert of a used-up cap fails, and alerts with the next call', async () => {
    await configure(0.01, 0.01);
    const { classify, reserved } = await sorter();
    await spent(100_000n - reserved[haiku], { fake: true });
    stubSend(({ maxInputTokens, maxOutputTokens }) =>
      Promise.resolve({
        status: 'invalid_response',
        inputTokens: maxInputTokens,
        outputTokens: maxOutputTokens,
      }),
    );
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await t.asOwner('ALTER TABLE admin_alerts ADD CONSTRAINT test_no_alert CHECK (false)');
    try {
      const { runId } = await classify(fake);
      expect(await run(runId)).toMatchObject({
        status: 'invalid_response',
        costUsdE7: reserved[haiku],
      });
      expect(warning.mock.calls).toEqual([['Claude budget alert could not be recorded']]);
    } finally {
      await t.asOwner('ALTER TABLE admin_alerts DROP CONSTRAINT test_no_alert');
    }
    expect(await alerts()).toEqual([]);
    expect((await classify(fake)).status).toBe('budget_blocked');
    expect((await alerts()).map((row) => row.params.period).sort()).toEqual(['daily', 'monthly']);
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
      await configure(0.01);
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

  it.each([
    [0.01, 10, 'daily'],
    [10, 0.01, 'monthly'],
  ] as const)(
    'refuses a call exceeding %s per day or %s per month and deduplicates the %s alert',
    async (daily, monthly, period) => {
      await configure(daily, monthly);
      const { classify, reserved } = await sorter();
      await spent(100_000n - reserved[haiku] + 1n);
      for (let i = 0; i < 2; i++) expect((await classify(live)).status).toBe('budget_blocked');
      expect(fetch).not.toHaveBeenCalled();
      expect(await alerts()).toMatchObject([
        { type: 'claude_budget_limit', params: { period, reason: 'insufficient_headroom' } },
      ]);
      expect(await t.db.select().from(schema.adminAlertDeliveries)).toMatchObject([
        { recipientId: adminId, status: 'pending' },
      ]);
    },
  );

  it('fits several calls of every kind in a day at the launch values', async () => {
    const { reserved } = await sorter();
    const categories = [{ id: 1, slug: 'science' }];
    const body = '문'.repeat(20_000);
    const at = article.publishedAt;
    const requests = [
      provider.prepareArticleClassification({ model: opus, categories }, { ...article, body })!,
      provider.prepareIssueDraft(
        {
          categories,
          sources: [{ id: 1, name: article.source, domain: 'example.org' }],
          leadCloseMinutes: 60,
        },
        { ...article, body },
      )!,
      provider.prepareSemanticValidation({
        title: article.title,
        yesCondition: body,
        noCondition: article.body,
        closeAt: at,
        eventDeadline: at,
        scheduledAnnouncementAt: at,
        scheduledJudgementAt: at,
        judgementTimeZone: 'Asia/Seoul',
      })!,
      provider.prepareWeeklyPlan({
        categories,
        themes: [body],
        events: [{ title: article.title, startsAt: at, endsAt: at }],
        firstDate: '2026-12-14',
        through: '2026-12-31',
      })!,
    ];
    for (const { maxInputTokens, maxOutputTokens } of requests) {
      expect(maxInputTokens).toBeGreaterThan(60_000);
      const worst = claudeCostUsdE7(opus, maxInputTokens, maxOutputTokens);
      // Even a nearly full 64 KiB request leaves most of the 5 USD to others while it runs.
      expect(worst).toBeLessThan(6_500_000n);
    }
    expect(reserved[opus]).toBeLessThan(1_000_000n);
  });

  it.each([
    [429, 'rate_limited'],
    [500, 'server'],
    [529, 'server'],
  ] as const)(
    'charges nothing for an API answer of HTTP %s, and lets the article be tried again',
    async (status, failure) => {
      await configure(0.01);
      const { classify, reserved } = await sorter();
      // Room for one reservation, so the second call shows that the first was given back.
      await spent(100_000n - reserved[haiku]);
      const itemId = await collected();
      vi.mocked(fetch).mockResolvedValueOnce(new Response('private', { status }));
      const first = await classify(live, itemId);
      expect(first.status).toBe('provider_error');
      expect(await run(first.runId)).toMatchObject({
        status: 'provider_error',
        failure,
        reservedUsdE7: reserved[haiku],
        costUsdE7: 0n,
        inputTokens: null,
        outputTokens: null,
      });
      // It is tried again without anybody's help, so nobody is told.
      expect(await alerts()).toEqual([]);
      vi.mocked(fetch).mockResolvedValueOnce(answer(null, {}));
      const second = await classify(live, itemId);
      expect(second.status).toBe('invalid_response');
      expect(second.runId).not.toBe(first.runId);
      expect(await classify(live, itemId)).toEqual(second);
      expect(fetch).toHaveBeenCalledTimes(2);
    },
  );

  it('stops scheduled calls after a refused key until the review an admin asks for gets through', async () => {
    await configure();
    const { classify } = await sorter();
    const itemId = await collected();
    vi.mocked(fetch).mockResolvedValueOnce(new Response('private', { status: 401 }));
    expect((await classify(live, itemId)).status).toBe('provider_error');
    const outage = [{ type: 'claude_unavailable', params: { cause: 'auth', fake: false } }];
    expect(await alerts()).toMatchObject(outage);
    for (const next of [itemId, await collected()])
      expect(await classify(live, next)).toMatchObject({ status: 'deferred', scope: 'scan' });
    expect(fetch).toHaveBeenCalledOnce();
    // The simulated calls of a test server have nothing to do with it.
    expect((await classify(fake)).status).toBe('succeeded');

    const { input } = await vetted();
    vi.mocked(fetch).mockResolvedValueOnce(semanticResponse([]));
    expect((await runClaudeGeneration(t.db, input, live)).status).toBe('succeeded');
    vi.mocked(fetch).mockResolvedValueOnce(answer(null, {}));
    expect((await classify(live, itemId)).status).toBe('invalid_response');
    expect((await alerts()).filter(({ type }) => type === 'claude_unavailable')).toHaveLength(1);
  });

  it('keeps the reservation of a call the shutdown aborted, and starts none after it', async () => {
    await configure(0.01);
    const { classify, reserved } = await sorter();
    await spent(100_000n - reserved[haiku]);
    const stop = new AbortController();
    const options = { ...live, signal: stop.signal };
    vi.mocked(fetch).mockImplementation(
      (_url, init) =>
        new Promise((_, reject) => {
          init!.signal!.addEventListener('abort', () => {
            reject(init!.signal!.reason as Error);
          });
        }),
    );
    const itemId = await collected();
    const pending = classify(options, itemId);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    stop.abort();
    const { runId, status } = await pending;
    expect(status).toBe('provider_error');
    expect(await run(runId)).toMatchObject({
      status: 'provider_error',
      failure: 'stopped',
      reservedUsdE7: reserved[haiku],
      costUsdE7: null,
    });
    await expect(classify(options, itemId)).rejects.toThrow('generation_stopping');
    expect(await runsAbout(itemId)).toHaveLength(1);
    // The day keeps the possible charge.
    expect((await classify(live)).status).toBe('budget_blocked');
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('classifies on Haiku once Opus would pass 60% of the day, and leaves the rest to others', async () => {
    await configure(5);
    await set(keys.model.key, opus);
    const { classify, reserved } = await sorter();
    stubSend(() =>
      Promise.resolve({ status: 'provider_error', failure: 'stopped', unbilled: true }),
    );
    const share = 30_000_000n;
    // Other kinds, simulated runs and earlier days do not use up the share.
    await spent(19_000_000n, { kind: 'draft', model: opus });
    await spent(29_999_999n, { fake: true });
    await spent(share, { startedAt: new Date(claudePeriods(new Date()).startDay.getTime() - 1) });
    // A settled cost and an unknown one, which counts as its reservation.
    await spent(20_000_000n, { model: opus });
    await spent(10_000_000n - reserved[opus], {
      model: opus,
      status: 'provider_error',
      failure: 'network',
      costUsdE7: null,
      inputTokens: null,
      outputTokens: null,
    });
    const last = await classify(live);
    expect(await run(last.runId)).toMatchObject({ model: opus, reservedUsdE7: reserved[opus] });
    await spent(1n, { model: opus });
    const next = await classify(live);
    expect(await run(next.runId)).toMatchObject({
      status: 'provider_error',
      model: haiku,
      reservedUsdE7: reserved[haiku],
    });
    expect(await budgetAlerts()).toEqual([]);
  });

  it.each([
    [1, 100, 'daily'],
    [100, 1, 'monthly'],
  ] as const)(
    'classifies on Haiku when %s USD a day and %s a month no longer hold an Opus call',
    async (daily, monthly, period) => {
      await configure(daily, monthly);
      await set(keys.model.key, opus);
      const { classify, reserved } = await sorter();
      // Drafts used most of the cap, so the share kept for classification is not the reason.
      await spent(10_000_000n - reserved[opus], { kind: 'draft', model: opus });
      const last = await classify(fake);
      expect(await run(last.runId)).toMatchObject({ model: opus, status: 'succeeded' });
      await spent(1n, { kind: 'draft', model: opus });
      vi.mocked(fetch).mockResolvedValueOnce(answer(null, {}));
      const next = await classify(live);
      expect(await run(next.runId)).toMatchObject({ model: haiku, status: 'invalid_response' });
      expect(await budgetAlerts()).toEqual([]);

      await spent(reserved[opus] - reserved[haiku], { kind: 'draft', model: opus });
      const blocked = await classify(live);
      expect(await run(blocked.runId)).toMatchObject({ model: haiku, status: 'budget_blocked' });
      expect(await budgetAlerts()).toMatchObject([
        { params: { period, reason: 'insufficient_headroom' } },
      ]);
      expect(fetch).toHaveBeenCalledOnce();
    },
  );

  it.skipIf(!process.env.TEST_REDIS_URL)(
    'delivers a fake run on the generation queue and leaves no response in Redis',
    async () => {
      await configure();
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
        const { input: semantic } = await vetted();
        const review = await queue.add(JOB_NAMES.claudeGenerate, semantic);
        running = worker.run();
        expect(await review.waitUntilFinished(events, 5000)).toStrictEqual({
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
    await configure(0.01, 0.01);
    const { classify, reserved } = await sorter();
    // Leaves exactly one reservation, which the call then uses up.
    await spent(100_000n - reserved[haiku], { fake: true });
    const call = stubSend(({ maxInputTokens, maxOutputTokens }) =>
      Promise.resolve({
        status: 'invalid_response',
        inputTokens: maxInputTokens,
        outputTokens: maxOutputTokens,
      }),
    );
    expect((await classify(fake)).status).toBe('invalid_response');
    const rows = await alerts();
    expect(rows.map((row) => row.params.period).sort()).toEqual(['daily', 'monthly']);
    expect(rows.every((row) => row.params.reason === 'reached')).toBe(true);
    expect((await classify(fake)).status).toBe('budget_blocked');
    expect(call).toHaveBeenCalledTimes(1);
    expect(await alerts()).toHaveLength(2);
  });

  it('uses the current limit when settling across an increase and a second reservation', async () => {
    await configure(0.01, 100);
    const { classify } = await sorter();
    const { input } = await vetted();
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<provider.ClaudeReply>();
    const call = stubSend(() => {
      started.resolve();
      return pending.promise;
    });
    const work = classify(live);
    await started.promise;
    try {
      await set(keys.dailyUsd.key, 10);
      // Its connection breaks, so its whole reservation stays charged.
      expect((await runClaudeGeneration(t.db, input, live)).status).toBe('provider_error');
    } finally {
      pending.resolve({ status: 'invalid_response', inputTokens: 100, outputTokens: 10 });
    }
    expect((await work).status).toBe('invalid_response');
    expect(await budgetAlerts()).toHaveLength(0);
    await set(keys.dailyUsd.key, 0.01);
    expect((await classify(live)).status).toBe('budget_blocked');
    expect(await budgetAlerts()).toMatchObject([
      { params: { period: 'daily', limitUsd: 0.01, reason: 'reached' } },
    ]);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('counts a concurrent reservation, suppresses duplicate deliveries and keeps unknown usage charged', async () => {
    await configure(0.01, 10);
    const { classify, reserved } = await sorter();
    await spent(100_000n - reserved[haiku], { fake: true });
    const itemId = await collected();
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<provider.ClaudeReply>();
    const call = stubSend(() => {
      started.resolve();
      return pending.promise;
    });
    const work = classify(fake, itemId);
    await started.promise;
    try {
      expect(await runsAbout(itemId)).toMatchObject([{ status: 'running' }]);
      expect((await classify(fake, itemId)).status).toBe('running');
      expect((await classify(fake)).status).toBe('budget_blocked');
    } finally {
      pending.resolve({ status: 'provider_error', failure: 'network' });
    }
    const { runId, status } = await work;
    expect(status).toBe('provider_error');
    expect(await run(runId)).toMatchObject({ costUsdE7: null, reservedUsdE7: reserved[haiku] });
    expect((await classify(fake)).status).toBe('budget_blocked');
    expect(call).toHaveBeenCalledTimes(1);
    expect(await alerts()).toHaveLength(1);
    expect(await t.db.select().from(schema.adminAlertDeliveries)).toHaveLength(0);
  });
});
