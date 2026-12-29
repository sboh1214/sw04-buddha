import { randomUUID } from 'node:crypto';
import {
  clockTimestamp,
  ensureAutomationAccount,
  readIssueQueue,
  schema,
  URGENT_ISSUE_WINDOW_MS,
} from '@buddha/db';
import {
  connectTestDb,
  createCategory,
  createUser,
  hasTestDb,
  setReleaseSetting,
  waitForLockWaiter,
  type TestDb,
} from '@buddha/db/test';
import { CLAUDE_DAILY_DRAFT_LIMIT, CLAUDE_GENERATION_SETTINGS as keys } from '@buddha/shared';
import { CollectionError, fetchPublicDocument } from '@buddha/shared/public-http';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as generation from '../jobs/claude-generation.js';
import { rssOf } from '../test/rss.js';
import { collectSource, FEED_ARTICLES_MAX } from './collect.js';
import { runScheduledCollection } from './scheduled.js';
import * as triage from './triage.js';
import { collectUrgentIssue } from './urgent-collect.js';
import { runUrgentIssue } from './urgent.js';

vi.mock(import('@buddha/shared/public-http'), async (original) => ({
  ...(await original()),
  fetchKeyedDocument: vi.fn(),
  fetchPublicDocument: vi.fn(),
  assertPublicAddress: vi.fn(),
}));

const plain = vi.mocked(fetchPublicDocument);
const publishedAt = '2026-12-15T02:00:00Z';
const at = (time: string) => Date.parse(`2026-12-16T${time}+09:00`);
const url = 'https://outside.co.kr/article';
function page(address: string) {
  return {
    url: address,
    redirectedFrom: [],
    contentType: 'text/html',
    text: `<title>공개 소식</title>
      <meta property="article:published_time" content="${publishedAt}"><article>외부 기사 본문</article>`,
  };
}
function feed(address: string, count = 1, includeOther = true) {
  const origin = new URL(address).origin;
  const publisher = new URL(address).hostname.split('.')[0]!;
  const entries = Array.from({ length: count }, (_, i) => ({
    url: origin + '/release/' + String(i),
    title: '반도체 기술 발표 예고 ' + String(i),
    body: publisher + ' public report ' + String(i) + ' details'.repeat(22) + ' HBM technology',
    publishedAt,
  }));
  if (includeOther)
    entries.push({
      url: origin + '/other',
      title: '다른 소식',
      body: '관련 없는 다른 내용',
      publishedAt,
    });
  return {
    url: address,
    redirectedFrom: [],
    ...rssOf(entries),
  };
}

/** A feed whose /release/0 is older than all the articles one response may add. */
function longFeed(address: string) {
  const long = feed(address, FEED_ARTICLES_MAX + 20);
  let entry = 0;
  const text = long.text.replaceAll(publishedAt, (time) =>
    entry++ ? '2026-12-15T03:00:00Z' : time,
  );
  return { ...long, text };
}

describe.skipIf(!hasTestDb())('urgent evidence collection (#443)', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network disabled')));
    vi.stubEnv('COLLECTION_KEYS_BASE64', '');
    vi.spyOn(Date, 'now').mockReturnValue(at('12:00'));
    plain
      .mockReset()
      .mockImplementation((address) =>
        Promise.resolve(address.includes('feed') ? feed(address) : page(address)),
      );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const collect = (kind: 'keyword' | 'link', input: string, active = () => true) =>
    collectUrgentIssue(t.db, { kind, input }, active, { fake: true });

  async function enqueueLink(adminId: string, input: string, age = 0) {
    const createdAt = new Date((await clockTimestamp(t.db)).getTime() - age);
    const [request] = await t.db
      .insert(schema.urgentIssueRequests)
      .values({ adminId, kind: 'link', input, createdAt })
      .returning();
    // 02:00 KST before the database deadline. The simulated clock keeps
    // advancing for waitForLockWaiter; completion uses PostgreSQL's clock.
    const night = createdAt.setUTCHours(17, 0, 0, 0) - 86_400_000;
    const start = performance.now();
    vi.mocked(Date.now).mockImplementation(() => night + Math.floor(performance.now() - start));
    return request!.id;
  }

  const run = (id: string) => runUrgentIssue(t.db, id, undefined, { fake: true });

  async function add(domain: string, adminId?: string, path = 'feed', nightCollection = false) {
    const feedUrl = 'https://' + domain + '/' + path;
    const updatedAt = new Date();
    const [source] = await t.db
      .insert(schema.allowedSources)
      .values({
        domain,
        feedUrl,
        name: domain.split('.')[0]!,
        kind: 'official',
        enabled: true,
        nightCollection,
        expectedIntervalMinutes: 60,
        updatedAt,
      })
      .returning();
    if (adminId)
      await t.db.insert(schema.sourceArticleApprovals).values({
        approvedBy: adminId,
        sourceId: source!.id,
        sourceUpdatedAt: updatedAt,
        feedUrl,
        reason: 'Public releases only',
      });
    return source!;
  }

  async function enable(dailyUsd = 10) {
    const adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    await createCategory(t.db, { slug: 'science', nameKo: '과학', autoGenerationAllowed: true });
    await ensureAutomationAccount(t.db);
    const set = (key: string, value: string | number | boolean) =>
      setReleaseSetting(t.db, { adminId, key, value, status: 'approved' });
    await set(keys.enabled.key, true);
    await set(keys.model.key, 'claude-haiku-5-5');
    await set(keys.dailyUsd.key, dailyUsd);
    await set(keys.monthlyUsd.key, 100);
    await set(CLAUDE_DAILY_DRAFT_LIMIT.key, 10);
    return adminId;
  }

  it('folds full article text locally, groups two publishers and generates a single fake draft', async () => {
    const admin = await enable();
    await add('first.go.kr', admin);
    await add('second.go.kr', admin);
    const term = 'ｈＢＭ   Technology';
    const classify = vi.spyOn(generation, 'runArticleClassification');
    const draft = vi.spyOn(generation, 'runIssueDraft');
    // Keep the request inside its database expiry window even on a test
    // runner outside the operating hours. 03:00 UTC is noon in Seoul.
    vi.mocked(Date.now).mockReturnValue(new Date().setUTCHours(3, 0, 0, 0) - 86_400_000);
    const [request] = await t.db
      .insert(schema.urgentIssueRequests)
      .values({ adminId: admin, kind: 'keyword', input: term })
      .returning();
    await runUrgentIssue(t.db, request!.id, undefined, { fake: true });
    expect(classify).toHaveBeenCalledTimes(2);
    expect(draft).toHaveBeenCalledOnce();
    expect(plain.mock.calls.map(([address]) => address).sort()).toEqual([
      'https://first.go.kr/feed',
      'https://second.go.kr/feed',
    ]);
    expect(JSON.stringify(classify.mock.calls.map((call) => call[3]))).not.toContain(term);
    expect(JSON.stringify(draft.mock.calls[0]![3])).not.toContain(term);
    const [market] = await t.db.select().from(schema.markets);
    expect(market?.status).toBe('draft');
    const results = await t.db.select().from(schema.urgentIssueResults);
    expect(results).toMatchObject([
      { requestId: request!.id, generatedMarketId: market!.id, reason: null },
    ]);
    const issueId = results[0]!.issueId;
    const [review] = await t.db.select().from(schema.draftReviews);
    expect(review?.urgentAt).toBeInstanceOf(Date);
    expect(review?.reviewerId).toBeNull();
    expect(review?.nextAlertAt).toBeInstanceOf(Date);
    const alerts = await t.db
      .select()
      .from(schema.adminAlerts)
      .where(eq(schema.adminAlerts.type, 'draft_review_ready'));
    // PostgreSQL, not the simulated collection clock, decides whether
    // this is a daytime fanout or an overnight deferral.
    expect(alerts.map((row) => row.id)).toEqual(
      review?.initialAlertId ? [review.initialAlertId] : [],
    );
    expect(await readIssueQueue(t.db)).toMatchObject([
      {
        id: issueId,
        urgent: true,
        grade: 3,
        independent: 2,
        reports: 2,
        generatedMarketId: market!.id,
      },
    ]);
    expect(await collect('keyword', term)).toMatchObject({ issueIds: [issueId] });
    expect(await t.db.select().from(schema.issueDraftRuns)).toHaveLength(1);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['classification', 'draft'] as const)(
    'signals an urgent %s failure before the request can attach its issue',
    async (kind) => {
      const admin = await enable();
      await add('first.go.kr', admin);
      if (kind === 'draft') {
        await add('second.go.kr', admin);
        // Classify successfully, then fail the paid draft. No receipt
        // has yet promoted the two-source issue to the urgent queue.
        for (let i = 0; i < 2; i++) {
          vi.mocked(fetch).mockResolvedValueOnce(
            Response.json({
              type: 'message',
              role: 'assistant',
              model: 'claude-haiku-5-5',
              stop_reason: 'end_turn',
              usage: { input_tokens: 200, output_tokens: 40 },
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    categoryIds: [],
                    issueId: null,
                    marketId: null,
                    stage: 'reported',
                    resultKnown: false,
                    sameQuestionMarketId: null,
                  }),
                },
              ],
            }),
          );
        }
      }
      await collectUrgentIssue(t.db, { kind: 'keyword', input: 'HBM' }, () => true, {
        fake: false,
        apiKey: 'test-only',
      });
      const failures = await t.db
        .select()
        .from(schema.claudeRuns)
        .where(eq(schema.claudeRuns.status, 'provider_error'));
      expect(failures).toMatchObject([{ kind, fake: false }]);
      const alerts = await t.db.select().from(schema.adminAlerts);
      expect(alerts).toMatchObject([
        {
          eventKey: 'claude:' + failures[0]!.id,
          urgency: 'urgent',
          type: 'generation_failed',
        },
      ]);
      const [draft] = await t.db.select().from(schema.issueDraftRuns);
      expect(alerts[0]!.params).toStrictEqual({
        kind,
        reason: 'provider_error',
        urgent: true,
        ...(kind === 'draft' ? { issueId: draft!.issueId } : {}),
      });
      expect(await t.db.select().from(schema.adminAlertDeliveries)).toMatchObject([
        { recipientId: admin, channel: 'sms', status: 'pending', alertId: alerts[0]!.id },
      ]);
      expect(await t.db.select().from(schema.draftReviews)).toEqual([]);
    },
  );

  it('uses a verified matching feed before the admin copy, keeping the typed URL out of the model', async () => {
    const admin = await enable();
    await add('first.go.kr', undefined, 'feed2');
    const approved = await add('first.go.kr', admin);
    await add('other.go.kr', admin);
    const classify = vi.spyOn(generation, 'runArticleClassification');
    const link = 'https://first.go.kr/release/0/?utm_source=admin';
    const result = await collect('link', link);
    expect(result.issueIds).toHaveLength(1);
    expect(plain).toHaveBeenCalledExactlyOnceWith(approved.feedUrl, approved.domain);
    expect(classify).toHaveBeenCalledOnce();
    expect(classify.mock.calls[0]![3].url).toBe('https://first.go.kr/release/0');
    expect(await readIssueQueue(t.db)).toMatchObject([
      {
        grade: 4,
        evidence: [{ sourceName: approved.name, classification: 'classified' }],
      },
    ]);
    expect(await t.db.select().from(schema.issueDraftRuns)).toEqual([]);
  });

  it('waits for an in-flight scheduled classification and links the issue without a second dispatch', async () => {
    await add('first.go.kr', await enable());
    plain.mockImplementation((address) => Promise.resolve(feed(address, 1, false)));
    const intake = vi.spyOn(triage, 'triageItem');
    const release = Promise.withResolvers<Response>();
    vi.mocked(fetch).mockReturnValueOnce(release.promise);
    const scheduled = runScheduledCollection(t.db, new Date(at('12:00')), undefined, {
      fake: false,
      apiKey: 'test-only',
    });
    let urgent!: ReturnType<typeof collect>;
    try {
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce(), { timeout: 5_000 });
      urgent = collect('keyword', 'HBM');
      await vi.waitFor(() => expect(intake).toHaveBeenCalledTimes(2), { timeout: 5_000 });
      // The second consumer cannot take the article while the first owns
      // the receipt. Release the scheduled worker only after proving this race.
      await expect(intake.mock.results[1]!.value).resolves.toBeUndefined();
      expect(await t.db.select().from(schema.issueEvidence)).toEqual([]);
    } finally {
      release.resolve(
        Response.json({
          type: 'message',
          role: 'assistant',
          model: 'claude-haiku-5-5',
          stop_reason: 'end_turn',
          usage: { input_tokens: 200, output_tokens: 40 },
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                categoryIds: [],
                issueId: null,
                marketId: null,
                stage: 'reported',
                resultKnown: false,
                sameQuestionMarketId: null,
              }),
            },
          ],
        }),
      );
      await scheduled;
    }
    const [issue] = await readIssueQueue(t.db);
    expect(await urgent).toMatchObject({ issueIds: [issue!.id], reason: null });
    expect(fetch).toHaveBeenCalledOnce();
    expect(await t.db.select().from(schema.claudeRuns)).toMatchObject([
      { kind: 'classification', status: 'succeeded' },
    ]);
  });

  it.each(['got no answer', 'was abandoned'])(
    'defers a link while the scheduled classification of its article %s',
    async (mode) => {
      const admin = await enable();
      await add('first.go.kr', admin, 'feed', true);
      plain.mockImplementation((address) => Promise.resolve(feed(address, 1, false)));
      vi.mocked(Date.now).mockReturnValue(at('02:00'));
      await runScheduledCollection(t.db, new Date(at('02:00')));
      const [item] = await t.db.select().from(schema.collectedItems);
      vi.mocked(Date.now).mockReturnValue(at('12:00'));
      const intake = vi.spyOn(triage, 'triageItem');
      const release = Promise.withResolvers<Response>();
      let scheduled: Promise<unknown> | undefined;
      if (mode === 'got no answer') {
        vi.mocked(fetch).mockReturnValueOnce(release.promise);
        scheduled = runScheduledCollection(t.db, new Date(at('12:00')), undefined, {
          fake: false,
          apiKey: 'test-only',
        });
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce(), { timeout: 5_000 });
      } else {
        await t.db.insert(schema.claudeRuns).values({
          id: randomUUID(),
          itemId: item!.id,
          kind: 'classification',
          trigger: 'scheduled',
          promptVersion: 'article-v2',
          model: 'claude-haiku-5-5',
          fake: true,
          status: 'running',
          reservedUsdE7: 1000n,
          startedAt: sql`statement_timestamp() - interval '5 minutes'`,
        });
      }
      const urgent = collect('link', item!.url);
      try {
        const calls = scheduled ? 2 : 1;
        await vi.waitFor(() => expect(intake).toHaveBeenCalledTimes(calls), { timeout: 5_000 });
        await expect(intake.mock.results[calls - 1]!.value).resolves.toBeUndefined();
      } finally {
        release.resolve(Response.json({ type: 'error', error: {} }, { status: 503 }));
        await scheduled;
      }
      expect(await urgent).toEqual({
        issueIds: [],
        reason: 'archive_pending',
        deferredItemId: item!.id,
      });
      expect(await t.db.select().from(schema.issueEvidence)).toEqual([]);
      expect(await t.db.select().from(schema.claudeRuns)).toHaveLength(1);
    },
  );

  it('links an existing issue overnight when the HTML body differs from the stored feed excerpt', async () => {
    const admin = await enable();
    await add('first.go.kr', admin);
    const before = await collect('keyword', 'HBM');
    const [issue] = await readIssueQueue(t.db);
    const [report] = issue!.evidence;
    vi.mocked(Date.now).mockReturnValue(at('23:01'));
    const current = await collect('link', report!.url);
    expect(current).toEqual({ issueIds: before.issueIds, reason: 'not_approved' });
    expect(await readIssueQueue(t.db)).toMatchObject([{ urgent: false }]);
    const requestId = await enqueueLink(admin, report!.url);
    await run(requestId);
    expect(await t.db.select().from(schema.urgentIssueResults)).toMatchObject([
      { requestId, issueId: issue!.id, reason: 'not_approved' },
    ]);
    expect(plain).toHaveBeenLastCalledWith(report!.url);
    expect(await readIssueQueue(t.db)).toMatchObject([
      { reports: 1, urgent: true, evidence: [report] },
    ]);
    expect(await t.db.select().from(schema.claudeRuns)).toHaveLength(1);
  });

  it('uses a changed canonical feed observation without fetching the article or sending its new body', async () => {
    const source = await add('first.go.kr', await enable());
    const link = 'https://first.go.kr/release/0';
    const before = await collect('link', link);
    expect(before.issueIds).toHaveLength(1);
    const changed = feed(source.feedUrl!);
    changed.text = changed.text.replace('HBM technology', 'changed feed copy');
    plain.mockClear().mockResolvedValueOnce(changed).mockRejectedValue(new Error('no page'));
    const intake = vi.spyOn(triage, 'triageItem');
    const draft = vi.spyOn(generation, 'runIssueDraft');
    const current = await collect('link', link + '?utm_source=operator');
    expect(current.issueIds).toEqual(before.issueIds);
    expect(current.reasons?.get(before.issueIds[0]!) ?? current.reason).toBe('not_approved');
    expect(plain).toHaveBeenCalledExactlyOnceWith(source.feedUrl, source.domain);
    expect(intake).not.toHaveBeenCalled();
    expect(draft).not.toHaveBeenCalled();
    expect(await t.db.select().from(schema.claudeRuns)).toHaveLength(1);
  });

  it.each(['provider_error', 'refusal'] as const)(
    'keeps a deferred archive classification %s urgent on the next scheduled scan',
    async (reason) => {
      const admin = await enable();
      const source = await add('first.go.kr', admin, 'feed', true);
      plain.mockImplementation((address) =>
        Promise.resolve(address === source.feedUrl ? feed(address, 1, false) : page(address)),
      );
      vi.mocked(Date.now).mockReturnValue(at('02:00'));
      await runScheduledCollection(t.db, new Date(at('02:00')));
      const [item] = await t.db.select().from(schema.collectedItems);
      await run(await enqueueLink(admin, item!.canonicalUrl));
      const [deferred] = await t.db.select().from(schema.urgentIssueRequests);
      expect(deferred).toMatchObject({ reason: 'archive_pending', deferredItemId: item!.id });
      expect(deferred?.finishedAt).toBeInstanceOf(Date);
      expect(await t.db.select().from(schema.claudeRuns)).toEqual([]);
      if (reason === 'refusal') {
        vi.mocked(fetch).mockResolvedValueOnce(
          Response.json({
            type: 'message',
            role: 'assistant',
            model: 'claude-haiku-5-5',
            stop_reason: 'refusal',
            usage: { input_tokens: 200, output_tokens: 10 },
            content: [{ type: 'text', text: 'private provider message' }],
          }),
        );
      }
      vi.mocked(Date.now).mockReturnValue(at('12:00'));
      await runScheduledCollection(t.db, new Date(at('12:00')), undefined, {
        fake: false,
        apiKey: 'test-only',
      });
      expect(fetch).toHaveBeenCalledOnce();
      const alerts = await t.db.select().from(schema.adminAlerts);
      expect(alerts).toMatchObject([
        {
          eventKey: 'claude:' + (await t.db.select().from(schema.claudeRuns))[0]!.id,
          urgency: 'urgent',
          type: reason === 'refusal' ? 'generation_refused' : 'generation_failed',
        },
      ]);
      expect(alerts[0]!.params).toStrictEqual({ kind: 'classification', urgent: true, reason });
      expect(await t.db.select().from(schema.adminAlertDeliveries)).toMatchObject([
        { alertId: alerts[0]!.id, recipientId: admin, channel: 'sms', status: 'pending' },
      ]);
    },
  );

  it('defers a link to an overnight archive for classification from the next approved feed', async () => {
    const admin = await enable();
    const source = await add('first.go.kr', admin, 'feed', true);
    const classify = vi.spyOn(generation, 'runArticleClassification');
    plain.mockImplementation((address) =>
      Promise.resolve(address === source.feedUrl ? feed(address, 1, false) : page(address)),
    );
    vi.mocked(Date.now).mockReturnValue(at('02:00'));
    const tick = await runScheduledCollection(t.db, new Date(at('02:00')));
    expect(tick).toMatchObject({ mode: 'archive', succeeded: 1 });
    expect(await t.db.select().from(schema.issueEvidence)).toEqual([]);
    const link = 'https://first.go.kr/release/0';
    const [item] = await t.db.select().from(schema.collectedItems);
    expect(item).toMatchObject({ canonicalUrl: link, sourceId: source.id });
    vi.mocked(Date.now).mockReturnValue(at('12:00'));
    plain.mockRejectedValueOnce(new CollectionError('timeout'));
    expect(await collect('link', link)).toEqual({
      issueIds: [],
      reason: 'archive_pending',
      deferredItemId: item!.id,
    });
    vi.mocked(Date.now).mockReturnValue(at('02:00'));
    const result = await collect('link', link);
    expect(result).toEqual({ issueIds: [], reason: 'archive_pending', deferredItemId: item!.id });
    const requestId = await enqueueLink(admin, link);
    await run(requestId);
    expect(plain).toHaveBeenLastCalledWith(link);
    const receipts = await t.db.select().from(schema.urgentIssueRequests);
    expect(receipts).toMatchObject([
      {
        id: requestId,
        input: null,
        reason: 'archive_pending',
        deferredItemId: item!.id,
      },
    ]);
    expect(receipts[0]?.finishedAt).toBeInstanceOf(Date);
    expect(await t.db.select().from(schema.urgentIssueResults)).toEqual([]);
    expect(await t.db.select().from(schema.issueEvidence)).toEqual([]);
    expect(await t.db.select().from(schema.claudeRuns)).toEqual([]);
    expect(classify).not.toHaveBeenCalled();

    vi.mocked(Date.now).mockReturnValue(at('12:00'));
    const next = await runScheduledCollection(t.db, new Date(at('12:00')), undefined, {
      fake: true,
    });
    expect(next).toMatchObject({ mode: 'general', succeeded: 1 });
    expect(plain).toHaveBeenLastCalledWith(source.feedUrl, source.domain);
    expect(classify).toHaveBeenCalledOnce();
    const article = classify.mock.calls[0]![3];
    expect(article).toMatchObject({ url: link, title: item!.title });
    expect(article.body).toContain('HBM technology');
    expect(article.body).not.toContain('외부 기사 본문');
    expect(await readIssueQueue(t.db)).toMatchObject([
      {
        urgent: true,
        grade: 4,
        reports: 1,
        independent: 1,
        evidence: [{ sourceName: source.name, classification: 'classified' }],
      },
    ]);
    const [approval] = await t.db.select().from(schema.sourceArticleApprovals);
    const [receipt] = await t.db.select().from(schema.claudeRuns);
    expect(receipt!.itemId).toBe(item!.id);
    expect(await t.db.select().from(schema.issueEvidence)).toMatchObject([
      { itemId: item!.id, approvalId: approval!.id, runId: receipt!.id },
    ]);
    expect(await t.db.select().from(schema.urgentIssueResults)).toEqual([]);
  });

  it('does not mark an existing issue urgent if the manual fetch outlives the request', async () => {
    await add('first.go.kr', await enable());
    const link = 'https://first.go.kr/release/0';
    await collect('link', link);
    expect(await readIssueQueue(t.db)).toMatchObject([{ urgent: false }]);
    vi.mocked(Date.now).mockReturnValue(at('02:00'));
    let active = true;
    plain.mockImplementationOnce((address) => {
      active = false;
      return Promise.resolve(page(address));
    });
    const result = await collect('link', link, () => active);
    expect(result).toEqual({ issueIds: [], reason: 'expired' });
    expect(plain).toHaveBeenLastCalledWith(link);
    expect(await readIssueQueue(t.db)).toMatchObject([{ urgent: false }]);
    expect(await t.db.select().from(schema.collectionObservations)).toHaveLength(2);
  });

  it.each(['admin', 'official'] as const)(
    'keeps a successful manual observation of a %s item non-urgent if completion waits past expiry',
    async (owner) => {
      const { urgentIssueRequests: requests, collectionRuns, collectionObservations } = schema;
      const admin = await enable();
      const link = owner === 'admin' ? url : 'https://first.go.kr/release/0';
      if (owner === 'official') {
        await add('first.go.kr', admin);
        await collect('link', link);
      }
      const fetching = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      plain.mockClear().mockImplementationOnce(async (address) => {
        fetching.resolve();
        await release.promise;
        return page(address);
      });
      const id = await enqueueLink(admin, link, URGENT_ISSUE_WINDOW_MS - 2_000);
      const pending = run(id);
      try {
        await Promise.race([fetching.promise, pending]);
        expect(plain).toHaveBeenCalledExactlyOnceWith(link);
        await t.db.transaction(async (tx) => {
          await tx.select().from(requests).where(eq(requests.id, id)).for('update');
          release.resolve();
          await waitForLockWaiter(t.db.$client, 'manual collection waits for completion');
          // Actual collection and attachment have already committed. Hold
          // only the request row until the database's deadline passes.
          const observations = await tx
            .select({ status: collectionRuns.status, owner: schema.collectedItems.sourceKind })
            .from(collectionObservations)
            .innerJoin(collectionRuns, eq(collectionObservations.runId, collectionRuns.id))
            .innerJoin(
              schema.collectedItems,
              eq(collectionObservations.itemId, schema.collectedItems.id),
            )
            .where(eq(collectionRuns.origin, 'admin'));
          expect(observations).toEqual([{ status: 'succeeded', owner }]);
          await tx.execute(sql`select pg_sleep_until(
            ${requests.createdAt} + ${URGENT_ISSUE_WINDOW_MS + 1} * interval '1 millisecond'
          ) from ${requests} where ${requests.id} = ${id}`);
        });
      } finally {
        release.resolve();
        await pending;
      }
      expect(await t.db.select().from(requests)).toMatchObject([
        { id, reason: 'expired', input: null, deferredItemId: null },
      ]);
      expect(await t.db.select().from(schema.urgentIssueResults)).toEqual([]);
      expect(await readIssueQueue(t.db)).toMatchObject([{ grade: 4, reports: 1, urgent: false }]);
    },
  );

  it('retains the first issue and its reason if a later triage throws', async () => {
    await add('first.go.kr');
    plain.mockImplementation((address) => Promise.resolve(feed(address, 2)));
    const original = triage.triageItem;
    vi.spyOn(triage, 'triageItem')
      .mockImplementationOnce(original)
      .mockRejectedValueOnce(new Error('sensitive article'));
    const result = await collect('keyword', 'HBM');
    const [issue] = await readIssueQueue(t.db);
    expect(result).toEqual({
      issueIds: [issue!.id],
      reason: 'collection_failed',
      reasons: new Map([[issue!.id, 'not_approved']]),
    });
  });

  it('keeps all matched issues and the committed draft when settling the next draft throws', async () => {
    const admin = await enable();
    await add('first.go.kr', admin);
    await add('second.go.kr', admin);
    plain.mockImplementation((address) => Promise.resolve(feed(address, 2)));
    const original = generation.runIssueDraft;
    const drafts = vi
      .spyOn(generation, 'runIssueDraft')
      .mockImplementationOnce(original)
      .mockRejectedValueOnce(new Error('sensitive provider error'));
    const result = await collect('keyword', 'HBM');
    expect(drafts).toHaveBeenCalledTimes(2);
    const issues = await readIssueQueue(t.db);
    expect(issues).toHaveLength(2);
    expect(result.issueIds.sort()).toEqual(issues.map((issue) => issue.id).sort());
    expect(result.reason).toBe('collection_failed');
    expect(issues.filter(({ generatedMarketId }) => generatedMarketId)).toHaveLength(1);
  });

  it('resolves a keyword match from a second feed without using that feed’s grant for the original article', async () => {
    const adminId = await enable();
    const owner = await add('first.go.kr');
    const original = await collect('keyword', 'HBM');
    expect(original.issueIds).toHaveLength(1);
    await t.db
      .update(schema.allowedSources)
      .set({ enabled: false })
      .where(eq(schema.allowedSources.id, owner.id));
    await add('first.go.kr', adminId, 'second-feed');
    const intake = vi.spyOn(triage, 'triageItem');
    const result = await collect('keyword', 'HBM');
    expect(result.issueIds).toEqual(original.issueIds);
    expect(result.reasons?.get(original.issueIds[0]!)).toBe('not_approved');
    expect(intake).not.toHaveBeenCalled();
    expect(await t.db.select().from(schema.claudeRuns)).toEqual([]);
    expect(await t.db.select().from(schema.collectedItems)).toMatchObject([
      { sourceId: owner.id },
      { sourceId: owner.id },
    ]);
    expect(await readIssueQueue(t.db)).toMatchObject([
      { reports: 1, independent: 1, evidence: [{ classification: 'skipped_unapproved' }] },
    ]);
  });

  it('keeps an outside page local, counts it once, and cannot turn it into a model candidate', async () => {
    const admin = await enable();
    await add('first.go.kr', admin);
    const classify = vi.spyOn(generation, 'runArticleClassification');
    const result = await collect('link', url);
    expect(result.reason).toBe('not_approved');
    expect(plain).toHaveBeenCalledExactlyOnceWith(url);
    expect(await readIssueQueue(t.db)).toMatchObject([{ urgent: false }]);
    const requestId = await enqueueLink(admin, url);
    await run(requestId);
    expect(await t.db.select().from(schema.urgentIssueResults)).toMatchObject([
      { requestId, issueId: result.issueIds[0], reason: 'not_approved' },
    ]);
    expect(await readIssueQueue(t.db)).toMatchObject([
      {
        id: result.issueIds[0],
        reports: 1,
        independent: 1,
        urgent: true,
        evidence: [{ sourceName: '관리자 입력', classification: 'skipped_unapproved' }],
      },
    ]);
    expect(await t.db.select().from(schema.claudeRuns)).toEqual([]);
    vi.mocked(Date.now).mockReturnValue(at('12:00'));
    await collect('keyword', 'HBM');
    expect(classify).toHaveBeenCalledOnce();
    expect(classify.mock.calls[0]![3].candidates).toEqual([]);
  });

  it('never sends a redirected or unapproved feed to the provider', async () => {
    await add('first.go.kr', await enable());
    await add('second.go.kr');
    plain.mockImplementationOnce((address) =>
      Promise.resolve({ ...feed(address), redirectedFrom: [address] }),
    );
    const result = await collect('keyword', '반도체');
    expect(result.issueIds).toHaveLength(1);
    expect(result.reasons?.get(result.issueIds[0]!)).toBe('not_approved');
    expect(await readIssueQueue(t.db)).toMatchObject([{ independent: 2, reports: 2 }]);
    expect(await t.db.select().from(schema.claudeRuns)).toEqual([]);
  });

  it.each([
    [0.01, 'classification'],
    [0.1, 'draft'],
  ] as const)(
    'reports the USD cap at %s for what it kept from being made (%s)',
    async (dailyUsd, kind) => {
      const admin = await enable(dailyUsd);
      // 0.009 USD already spent leaves less than one classification of the smaller cap.
      const at = new Date();
      await t.db.insert(schema.claudeRuns).values({
        id: randomUUID(),
        kind: 'validation',
        trigger: 'manual',
        model: 'claude-opus-5-5',
        promptVersion: 'semantic-v1',
        fake: true,
        status: 'invalid_response',
        reservedUsdE7: 90_000n,
        costUsdE7: 90_000n,
        inputTokens: 90_000,
        outputTokens: 0,
        startedAt: at,
        finishedAt: at,
      });
      await add('first.go.kr', admin);
      await add('second.go.kr', admin);
      const result = await collect('keyword', 'HBM');
      if (kind === 'draft') {
        expect(result.issueIds).toHaveLength(1);
        expect(result.reasons?.get(result.issueIds[0]!)).toBe('budget_blocked');
      } else {
        // The articles wait for a day with money left, so there is no issue to name.
        expect(result).toEqual({ issueIds: [], reason: 'budget_blocked' });
        expect(await t.db.select().from(schema.issueEvidence)).toEqual([]);
      }
      expect(await t.db.select().from(schema.claudeRuns)).toContainEqual(
        expect.objectContaining({ kind, status: 'budget_blocked', fake: true }),
      );
      expect(await t.db.select().from(schema.markets)).toEqual([]);
    },
  );

  it('names the USD cap for each issue whose draft does not fit', async () => {
    // Enough to classify, but less than a draft of any size reserves.
    const admin = await enable(0.3);
    for (const domain of ['first.go.kr', 'second.go.kr']) await add(domain, admin);
    plain.mockImplementation((address) => Promise.resolve(feed(address, 2)));
    const result = await collect('keyword', 'HBM');
    expect(result.issueIds).toHaveLength(2);
    expect([...result.reasons!.values()]).toEqual(['budget_blocked', 'budget_blocked']);
    const drafts = eq(schema.claudeRuns.kind, 'draft');
    expect(await t.db.select().from(schema.claudeRuns).where(drafts)).toMatchObject([
      { status: 'budget_blocked' },
    ]);
  });

  it('asks for a stage review, not for money, where the stage is what holds the draft back', async () => {
    const adminId = await enable(0.3);
    for (const domain of ['first.go.kr', 'second.go.kr']) await add(domain, adminId);
    plain.mockImplementation((address) => Promise.resolve(feed(address, 2)));
    await collect('keyword', 'HBM');
    const [dear, unclear] = await readIssueQueue(t.db);
    // The last decision is older than the second report, so the stage is unclear again.
    await t.db.insert(schema.issueStageDecisions).values({
      issueId: unclear!.id,
      adminId,
      stage: 'reported',
      resultKnown: false,
      reason: '보도 확인',
      reports: 1,
    });
    const [request] = await t.db
      .insert(schema.urgentIssueRequests)
      .values({ adminId, kind: 'keyword', input: 'HBM' })
      .returning();
    await run(request!.id);
    const results = await t.db.select().from(schema.urgentIssueResults);
    expect(Object.fromEntries(results.map((row) => [row.issueId, row.reason]))).toEqual({
      [dear!.id]: 'budget_blocked',
      [unclear!.id]: 'review_required',
    });
    const drafts = eq(schema.claudeRuns.kind, 'draft');
    expect(await t.db.select().from(schema.claudeRuns).where(drafts)).toHaveLength(1);
    expect(await t.db.select().from(schema.adminAlerts)).toHaveLength(1);
  });

  it('does not claim a canonical link manually while the matching feed is down', async () => {
    const source = await add('first.go.kr', await enable());
    const link = 'https://first.go.kr/release/0';
    plain.mockRejectedValueOnce(new CollectionError('timeout'));
    expect(await collect('link', link)).toMatchObject({
      issueIds: [],
      reason: 'collection_failed',
    });
    expect(plain).toHaveBeenCalledTimes(1);
    expect(await readIssueQueue(t.db)).toEqual([]);
    const recovered = await collect('link', link);
    expect(recovered.issueIds).toHaveLength(1);
    expect(plain.mock.calls.map(([address]) => address)).toEqual([source.feedUrl, source.feedUrl]);
    expect(await t.db.select().from(schema.claudeRuns)).toHaveLength(1);
  });

  it.each(['its own entry', 'an entry without an address'])(
    'does not claim a canonical link manually while the feed cannot read %s',
    async (entry) => {
      const source = await add('first.go.kr', await enable());
      const link = 'https://first.go.kr/release/0';
      const broken = feed(source.feedUrl!);
      broken.text =
        entry === 'its own entry'
          ? broken.text.replace(publishedAt, 'soon')
          : broken.text.replace(`<link>${link}</link>`, '');
      plain.mockResolvedValueOnce(broken);
      expect(await collect('link', link)).toEqual({ issueIds: [], reason: 'collection_failed' });
      expect(plain).toHaveBeenCalledExactlyOnceWith(source.feedUrl, source.domain);
      expect(await t.db.select().from(schema.collectionRuns)).toMatchObject([
        { status: 'succeeded', itemCount: 1, skippedCount: 1 },
      ]);

      expect((await collect('link', link)).issueIds).toHaveLength(1);
      expect(
        await t.db
          .select()
          .from(schema.collectedItems)
          .where(eq(schema.collectedItems.canonicalUrl, link)),
      ).toMatchObject([{ sourceId: source.id }]);
      expect(await t.db.select().from(schema.claudeRuns)).toMatchObject([
        { kind: 'classification', status: 'succeeded' },
      ]);
    },
  );

  it.each([true, false])(
    'takes a link from the feed that lists it, however many newer ones there are (approved: %s)',
    async (approved) => {
      const adminId = await enable();
      const source = await add('first.go.kr', approved ? adminId : undefined);
      const link = 'https://first.go.kr/release/0';
      plain.mockResolvedValue(longFeed(source.feedUrl!));
      const result = await collect('link', link);
      expect(result.issueIds).toHaveLength(1);
      expect(result.reasons?.get(result.issueIds[0]!)).toBe(approved ? undefined : 'not_approved');
      expect(plain).toHaveBeenCalledExactlyOnceWith(source.feedUrl, source.domain);
      expect(
        await t.db
          .select()
          .from(schema.collectedItems)
          .where(eq(schema.collectedItems.canonicalUrl, link)),
      ).toMatchObject([{ sourceId: source.id, sourceKind: 'official' }]);
    },
  );

  it.each(['outage', 'provider error'])(
    'keeps taking a link from its feed until a scan after the %s has classified it',
    async (cause) => {
      const { claudeOutages, claudeRuns, collectedItems, issueEvidence } = schema;
      const admin = await enable();
      const source = await add('first.go.kr', admin);
      plain.mockResolvedValue(longFeed(source.feedUrl!));
      const noon = new Date().setUTCHours(3, 0, 0, 0) - 86_400_000;
      vi.mocked(Date.now).mockReturnValue(noon);
      const now = new Date();
      if (cause === 'outage')
        await t.db.insert(claudeOutages).values({
          fake: true,
          cause: 'auth',
          startedAt: now,
          failedAt: now,
          waitMinutes: 60,
          retryAt: new Date(now.getTime() + 3_600_000),
        });
      const [request] = await t.db
        .insert(schema.urgentIssueRequests)
        .values({ adminId: admin, kind: 'link', input: 'https://first.go.kr/release/0' })
        .returning();
      const options = cause === 'outage' ? { fake: true } : { fake: false, apiKey: 'test-only' };
      await runUrgentIssue(t.db, request!.id, undefined, options);
      const [deferred] = await t.db.select().from(schema.urgentIssueRequests);
      expect(deferred).toMatchObject({ reason: 'archive_pending' });
      const itemId = deferred!.deferredItemId!;

      await t.asOwner(`UPDATE collected_items SET collected_at = collected_at - interval '2 days'`);
      await t.db.update(claudeOutages).set({ endedAt: now });
      // The newer articles take too long to classify here, and are not what this is about.
      const original = triage.triageItem;
      vi.spyOn(triage, 'triageItem').mockImplementation((...args) =>
        args[1] === itemId ? original(...args) : Promise.resolve(undefined),
      );
      await runScheduledCollection(t.db, new Date(noon), undefined, { fake: true });
      expect(
        await t.db.select().from(issueEvidence).where(eq(issueEvidence.itemId, itemId)),
      ).toMatchObject([{ classification: 'classified' }]);
      expect(
        await t.db.select().from(claudeRuns).where(eq(claudeRuns.itemId, itemId)),
      ).toHaveLength(cause === 'outage' ? 1 : 2);

      // Its place in the feed goes back to a newer article.
      const { itemIds } = await collectSource(t.db, source.id);
      expect(itemIds).toHaveLength(FEED_ARTICLES_MAX);
      expect(itemIds).not.toContain(itemId);
      expect(await t.db.$count(collectedItems)).toBe(FEED_ARTICLES_MAX + 1);
    },
  );

  it('still fetches an absent link when the feed left out a different article', async () => {
    const source = await add('first.go.kr', await enable());
    const link = 'https://first.go.kr/local-report';
    const broken = feed(source.feedUrl!);
    broken.text = broken.text.replace(publishedAt, 'soon');
    plain.mockResolvedValueOnce(broken);
    expect((await collect('link', link)).reason).toBe('not_approved');
    expect(plain).toHaveBeenLastCalledWith(link);
  });

  it.each(['timeout', 'success'])(
    'does not claim a link when the feed interval changes before a late %s',
    async (outcome) => {
      const adminId = await enable();
      const source = await add('first.go.kr', adminId);
      const link = 'https://first.go.kr/release/0';
      plain.mockImplementationOnce(async (address) => {
        await t.db
          .update(schema.allowedSources)
          .set({ expectedIntervalMinutes: 120, updatedAt: sql`clock_timestamp()` })
          .where(eq(schema.allowedSources.id, source.id));
        if (outcome === 'timeout') throw new CollectionError('timeout');
        return feed(address);
      });
      expect(await collect('link', link)).toEqual({ issueIds: [], reason: 'collection_failed' });
      expect(plain).toHaveBeenCalledExactlyOnceWith(source.feedUrl, source.domain);
      expect(await t.db.select().from(schema.collectionRuns)).toMatchObject([
        { origin: 'source', status: 'disabled', sourceId: null, failure: null },
      ]);
      expect(await t.db.select().from(schema.collectedItems)).toEqual([]);
      expect(await t.db.select().from(schema.claudeRuns)).toEqual([]);

      // The edit revokes approval. A fresh review lets the feed own and classify this URL.
      const [current] = await t.db.select().from(schema.allowedSources);
      await t.db.insert(schema.sourceArticleApprovals).values({
        approvedBy: adminId,
        sourceId: source.id,
        sourceUpdatedAt: current!.updatedAt,
        feedUrl: source.feedUrl!,
        reason: 'Public releases only',
      });
      expect((await collect('link', link)).issueIds).toHaveLength(1);
      expect(
        await t.db
          .select()
          .from(schema.collectedItems)
          .where(eq(schema.collectedItems.canonicalUrl, link)),
      ).toMatchObject([{ sourceId: source.id, sourceKind: 'official' }]);
      expect(await t.db.select().from(schema.claudeRuns)).toMatchObject([
        { kind: 'classification', fake: true },
      ]);
    },
  );

  it('retains the matched issue and its reason when a different publisher times out', async () => {
    await add('first.go.kr');
    await add('second.go.kr');
    plain.mockImplementation((address) =>
      address.includes('second')
        ? Promise.reject(new CollectionError('timeout'))
        : Promise.resolve(feed(address)),
    );
    const result = await collect('keyword', 'HBM');
    const [issue] = await readIssueQueue(t.db);
    expect(result).toEqual({
      issueIds: [issue!.id],
      reasons: new Map([[issue!.id, 'not_approved']]),
      reason: 'collection_failed',
    });
  });

  it('completes a link search when another feed on the same host times out', async () => {
    await add('first.go.kr');
    await add('first.go.kr', undefined, 'second-feed');
    plain.mockImplementation((address) =>
      address.includes('second')
        ? Promise.reject(new CollectionError('timeout'))
        : Promise.resolve(feed(address)),
    );
    const result = await collect('link', 'https://first.go.kr/release/0');
    expect(result.issueIds).toHaveLength(1);
    expect(result.reason).toBeNull();
  });

  it('keeps an article on an approved domain local when it is absent from the approved feed', async () => {
    await add('first.go.kr', await enable());
    const link = 'https://first.go.kr/local-report';
    const result = await collect('link', link);
    expect(result.reason).toBe('not_approved');
    expect(plain.mock.calls.map(([address]) => address)).toEqual([
      'https://first.go.kr/feed',
      link,
    ]);
    expect(await readIssueQueue(t.db)).toMatchObject([
      {
        independent: 1,
        evidence: [{ sourceName: '관리자 입력', classification: 'skipped_unapproved' }],
      },
    ]);
    expect(await t.db.select().from(schema.claudeRuns)).toEqual([]);
  });

  it('keeps at most 20 articles and gives a second publisher a turn', async () => {
    await add('first.go.kr');
    await add('second.go.kr');
    plain.mockImplementation((address) =>
      Promise.resolve(feed(address, address.includes('first') ? 30 : 1)),
    );
    await collect('keyword', 'HBM');
    expect(await t.db.select().from(schema.issueEvidence)).toHaveLength(20);
    expect(await readIssueQueue(t.db)).toContainEqual(expect.objectContaining({ independent: 2 }));
  });

  it('performs only local title search overnight and still accepts explicit admin links', async () => {
    await add('first.go.kr', await enable());
    vi.mocked(Date.now).mockReturnValue(at('23:00:59'));
    const first = await collect('keyword', '반도체');
    expect(first.issueIds).toHaveLength(1);
    vi.mocked(Date.now).mockReturnValue(at('23:01'));
    expect(await collect('keyword', '반도체')).toEqual({
      issueIds: first.issueIds,
      reason: 'outside_hours',
    });
    expect(await collect('keyword', 'HBM')).toEqual({ issueIds: [], reason: 'outside_hours' });
    expect(plain).toHaveBeenCalledOnce();
    expect((await collect('link', url)).reason).toBe('not_approved');
    expect(await t.db.select().from(schema.claudeRuns)).toHaveLength(1);
  });

  describe('overnight with an admin on duty for an event', () => {
    async function setUp(keywords: string[]) {
      const adminId = await enable();
      await add('first.go.kr', adminId);
      await add('second.go.kr', adminId);
      // Not approved for Claude, so its articles wait for the morning like any other.
      await add('third.go.kr');
      const [category] = await t.db.select().from(schema.categories);
      const day = 86_400_000;
      await t.db.transaction(async (tx) => {
        const [event] = await tx
          .insert(schema.calendarEvents)
          .values({
            title: '반도체 기술 발표',
            keywords,
            categoryId: category!.id,
            respondFrom: new Date(Date.parse(publishedAt) - day),
            startsAt: new Date(at('12:00') + day),
            endsAt: new Date(new Date().getTime() + 30 * day),
            updatedBy: adminId,
          })
          .returning();
        await tx.insert(schema.calendarEventAdmins).values({ eventId: event!.id, adminId });
      });
      vi.mocked(Date.now).mockReturnValue(at('02:00'));
    }

    it('collects and drafts what an admin asked for when it is about that event', async () => {
      await setUp(['HBM']);
      const result = await collect('keyword', '반도체');
      const [draft] = await t.db.select().from(schema.issueDraftRuns);
      expect(result).toMatchObject({ issueIds: [draft!.issueId], reason: null });
      expect(await t.db.select().from(schema.markets)).toMatchObject([{ id: draft!.marketId }]);
      expect(plain.mock.calls.map(([address]) => address).sort()).toEqual([
        'https://first.go.kr/feed',
        'https://second.go.kr/feed',
      ]);
    });

    it('takes a link to an article about that event from its feed', async () => {
      await setUp(['HBM']);
      const link = 'https://first.go.kr/release/0';
      const result = await collect('link', link);
      expect(result.issueIds).toHaveLength(1);
      expect(plain).toHaveBeenCalledExactlyOnceWith('https://first.go.kr/feed', 'first.go.kr');
      expect(await t.db.select().from(schema.claudeRuns)).toContainEqual(
        expect.objectContaining({ kind: 'classification', status: 'succeeded' }),
      );
    });

    it('sends nothing about anything else', async () => {
      await setUp(['다른 행사']);
      expect(await collect('keyword', '반도체')).toEqual({ issueIds: [], reason: 'outside_hours' });
      expect(await collect('link', 'https://first.go.kr/release/0')).toMatchObject({
        issueIds: [],
        reason: 'archive_pending',
      });
      expect(await t.db.select().from(schema.claudeRuns)).toEqual([]);
      expect(await t.db.select().from(schema.issueEvidence)).toEqual([]);
    });

    it('leaves a link to its feed while that feed is down', async () => {
      await setUp(['HBM']);
      const link = 'https://first.go.kr/release/0';
      plain.mockRejectedValueOnce(new CollectionError('timeout'));
      expect(await collect('link', link)).toEqual({ issueIds: [], reason: 'collection_failed' });
      expect(plain).toHaveBeenCalledOnce();
      expect(await t.db.select().from(schema.collectedItems)).toEqual([]);
      expect((await collect('link', link)).issueIds).toHaveLength(1);
      expect(await t.db.select().from(schema.claudeRuns)).toContainEqual(
        expect.objectContaining({ kind: 'classification', status: 'succeeded' }),
      );
    });

    it('drafts nothing if the event is cancelled while its articles are classified', async () => {
      await setUp(['HBM']);
      const original = triage.triageItem;
      vi.spyOn(triage, 'triageItem').mockImplementation(async (...args) => {
        const id = await original(...args);
        await t.db.update(schema.calendarEvents).set({ cancelledAt: new Date() });
        return id;
      });
      expect((await collect('keyword', 'HBM')).issueIds).toHaveLength(1);
      expect(await t.db.select().from(schema.issueDraftRuns)).toEqual([]);
    });

    it('says why an article about that event got no draft, not that it is night', async () => {
      await setUp(['HBM']);
      const now = new Date();
      await t.db.insert(schema.claudeOutages).values({
        fake: true,
        cause: 'auth',
        startedAt: now,
        failedAt: now,
        waitMinutes: 60,
        retryAt: new Date(now.getTime() + 3_600_000),
      });
      expect(await collect('keyword', 'HBM')).toEqual({ issueIds: [], reason: 'unavailable' });
    });
  });

  it.each(['provider error', 'outage'])(
    'defers a link and names the cause for a keyword after a %s',
    async (cause) => {
      const admin = await enable();
      await add('first.go.kr', admin);
      plain.mockImplementation((address) => Promise.resolve(feed(address, 1, false)));
      if (cause === 'outage') {
        const now = new Date();
        const hour = 3_600_000;
        await t.db.insert(schema.claudeOutages).values({
          fake: false,
          cause: 'auth',
          startedAt: now,
          failedAt: now,
          waitMinutes: 30,
          retryAt: new Date(now.getTime() + hour),
        });
      }
      const request = (kind: 'keyword' | 'link', input: string) =>
        collectUrgentIssue(t.db, { kind, input }, () => true, { fake: false, apiKey: 'test-only' });
      expect(await request('keyword', 'HBM')).toEqual({
        issueIds: [],
        reason: cause === 'outage' ? 'unavailable' : 'draft_failed',
      });
      const [item] = await t.db.select().from(schema.collectedItems);
      expect(await request('link', item!.url)).toEqual({
        issueIds: [],
        reason: 'archive_pending',
        deferredItemId: item!.id,
      });
      expect(fetch).toHaveBeenCalledTimes(cause === 'outage' ? 0 : 2);
      expect(await t.db.select().from(schema.issueEvidence)).toEqual([]);
    },
  );

  it('stops new work when a claim expires or when a feed finishes after closing', async () => {
    await add('first.go.kr', await enable());
    expect((await collect('link', url, () => false)).reason).toBe('expired');
    expect(plain).not.toHaveBeenCalled();
    plain.mockImplementationOnce((address) => {
      vi.mocked(Date.now).mockReturnValue(at('23:01'));
      return Promise.resolve(feed(address));
    });
    expect((await collect('keyword', 'HBM')).reason).toBe('outside_hours');
    expect(await t.db.select().from(schema.collectedItems)).toEqual([]);
    expect(await t.db.select().from(schema.claudeRuns)).toEqual([]);
  });

  it('reports empty, failed and unmatched scans without echoing the input', async () => {
    expect(await collect('keyword', '검색어')).toEqual({ issueIds: [], reason: 'unavailable' });
    expect((await collect('link', 'http://127.0.0.1/path')).reason).toBe('collection_failed');
    expect(plain).not.toHaveBeenCalled();
    await add('first.go.kr');
    plain.mockRejectedValueOnce(new CollectionError('timeout'));
    expect((await collect('keyword', '검색어')).reason).toBe('collection_failed');
    expect(await collect('keyword', '검색어')).toEqual({ issueIds: [], reason: 'no_match' });
    expect(await t.db.select().from(schema.issueGroups)).toEqual([]);
  });
});
