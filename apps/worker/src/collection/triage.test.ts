import { randomUUID } from 'node:crypto';
import { lockArticleApprovals, readIssueQueue, schema } from '@buddha/db';
import {
  connectTestDb,
  createCategory,
  createUser,
  hasTestDb,
  setReleaseSetting,
  waitForLockWaiter,
  type TestDb,
} from '@buddha/db/test';
import { CLAUDE_GENERATION_SETTINGS as keys } from '@buddha/shared';
import { fetchPublicDocument } from '@buddha/shared/public-http';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { rssOf } from '../test/rss.js';
import { runScheduledCollection } from './scheduled.js';

vi.mock(import('@buddha/shared/public-http'), async (original) => ({
  ...(await original()),
  fetchPublicDocument: vi.fn(),
  assertPublicAddress: vi.fn(),
}));

const { allowedSources, sourceArticleApprovals, issueEvidence, collectedItems, claudeRuns } =
  schema;
const feedUrl = 'https://agency.go.kr/releases';
const article = {
  url: 'https://agency.go.kr/one',
  title: 'Public launch schedule',
  body: 'The launch has moved to a later date. Additional public details are pending.',
  publishedAt: '2026-12-15T02:00:00Z',
};
const page = (item = article, redirectedFrom: string[] = []) => ({
  url: feedUrl,
  redirectedFrom,
  ...rssOf([item]),
});
const options = { fake: false, apiKey: 'test-only' };
const read = vi.mocked(fetchPublicDocument);

describe.skipIf(!hasTestDb())('scheduled issue intake (#439)', () => {
  let t: TestDb;
  let adminId: string;
  let categoryId: number;
  let source: typeof allowedSources.$inferSelect;

  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network disabled')));
    read.mockReset().mockResolvedValue(page());
    await t.reset();
    adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    categoryId = (await createCategory(t.db, { slug: 'science', autoGenerationAllowed: true })).id;
    [source] = (await t.db
      .insert(allowedSources)
      .values({
        domain: 'agency.go.kr',
        feedUrl,
        kind: 'official',
        enabled: true,
        name: 'Public agency',
        nightCollection: true,
        expectedIntervalMinutes: 60,
      })
      .returning()) as [typeof source];
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function approve() {
    await t.db.insert(sourceArticleApprovals).values({
      sourceId: source.id,
      feedUrl,
      sourceUpdatedAt: source.updatedAt,
      approvedBy: adminId,
      reason: 'Public releases only',
    });
  }
  async function enable() {
    const set = (key: string, value: boolean | number | string) =>
      setReleaseSetting(t.db, { adminId, key, value, status: 'approved' });
    await set(keys.enabled.key, true);
    await set(keys.model.key, 'claude-haiku-5-5');
    await set(keys.dailyUsd.key, 10);
    await set(keys.monthlyUsd.key, 100);
  }
  const scan = (time = '08:00') => {
    const at = new Date(`2090-01-02T${time}+09:00`);
    vi.spyOn(Date, 'now').mockReturnValue(at.getTime());
    return runScheduledCollection(t.db, at, undefined, options);
  };
  const evidence = () => t.db.select().from(issueEvidence);
  const runs = () => t.db.select().from(claudeRuns);
  function response() {
    return Response.json({
      type: 'message',
      role: 'assistant',
      model: 'claude-haiku-5-5',
      stop_reason: 'end_turn',
      usage: { input_tokens: 210, output_tokens: 40 },
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            categoryIds: [categoryId],
            issueId: null,
            marketId: null,
            stage: 'reported',
            resultKnown: false,
            sameQuestionMarketId: null,
          }),
        },
      ],
    });
  }
  function reply() {
    vi.mocked(fetch).mockResolvedValueOnce(response());
  }

  it.each(['unchanged', 'revoked', 'changed'])(
    'lets the owner finish during a second scan (%s)',
    async (change) => {
      await approve();
      await enable();
      const duplicate = feedUrl + '/other';
      vi.mocked(fetch).mockImplementationOnce(async () => {
        await t.db.insert(allowedSources).values({
          domain: source.domain,
          feedUrl: duplicate,
          kind: 'official',
          enabled: true,
          name: 'Another agency',
          expectedIntervalMinutes: 60,
        });
        if (change === 'revoked') {
          await t.db
            .delete(sourceArticleApprovals)
            .where(eq(sourceArticleApprovals.sourceId, source.id));
        }
        const item = change === 'changed' ? { ...article, title: 'Another title' } : article;
        read.mockImplementation((url) => Promise.resolve({ ...page(item), url }));
        await scan();
        return response();
      });
      await scan();
      expect(read).toHaveBeenCalledTimes(3);
      expect(fetch).toHaveBeenCalledOnce();
      expect(await runs()).toMatchObject([{ status: 'succeeded' }]);
      expect(await evidence()).toMatchObject([{ classification: 'classified', categoryId }]);
    },
  );

  it('requires separate permission, blocks a lone report and never sends its title as a candidate', async () => {
    await enable();
    await scan();
    const [issue] = await readIssueQueue(t.db);
    expect(issue).toMatchObject({ grade: 4, eligible: false, reports: 1 });
    expect(await evidence()).toMatchObject([
      { classification: 'skipped_unapproved', approvalId: null },
    ]);
    expect(await runs()).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();

    await approve();
    read.mockResolvedValue(
      page({
        ...article,
        url: article.url + '/2',
        title: 'A different report',
        body: 'New observations are now available.',
      }),
    );
    reply();
    await scan('08:15');
    expect(fetch).toHaveBeenCalledOnce();
    expect(vi.mocked(fetch).mock.calls[0]![1]!.body).not.toContain(article.title);
  });

  it('sends all evidence fields once, keeps only the excerpt and a receipt, and excludes admin data', async () => {
    await approve();
    await enable();
    reply();
    const result = await scan();
    expect(result).toMatchObject({ succeeded: 1 });
    await scan('08:15');
    expect(fetch).toHaveBeenCalledOnce();
    const message = vi.mocked(fetch).mock.calls[0]![1]!.body;
    for (const field of [
      article.body,
      article.title,
      article.url,
      source.name,
      'collectedAt',
      new Date(article.publishedAt).toISOString(),
    ]) {
      expect(message).toContain(field);
    }
    expect(message).not.toContain(adminId);
    expect(message).not.toContain('Public releases only');
    const [item] = await t.db.select().from(collectedItems);
    expect(JSON.stringify([item, result, await readIssueQueue(t.db)])).not.toContain(article.body);
    const [run] = await runs();
    expect(run).toMatchObject({
      itemId: item!.id,
      status: 'succeeded',
      result: { categoryIds: [categoryId] },
    });
    expect(await evidence()).toMatchObject([
      { itemId: item!.id, classification: 'classified', runId: run!.id },
    ]);
  });

  it('does not classify or authorize a title from a different archived observation', async () => {
    [source] = (await t.db
      .update(allowedSources)
      .set({ categoryId })
      .where(eq(allowedSources.id, source.id))
      .returning()) as [typeof source];
    await scan('07:00');
    expect(await evidence()).toEqual([]);
    await approve();
    await enable();
    read.mockResolvedValue(page({ ...article, title: 'Revised title' }));
    await scan();
    expect(await evidence()).toMatchObject([
      { classification: 'skipped_incomplete', approvalId: null, categoryId },
    ]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps a wire credit after the excerpt but not the overnight body', async () => {
    const body = article.body.repeat(6) + ' 출처: 연합뉴스';
    read.mockResolvedValue(page({ ...article, body }));
    await scan('07:00');
    const [item] = await t.db.select().from(collectedItems);
    expect(item!.wire).toBe('yonhap');
    expect(item!.excerpt).not.toContain('연합뉴스');
    expect(JSON.stringify(item)).not.toContain(body);
    read.mockResolvedValue(page({ ...article, url: article.url + '/other' }));
    await scan();
    expect(await evidence()).toContainEqual(
      expect.objectContaining({
        itemId: item!.id,
        classification: 'skipped_no_body',
        wire: 'yonhap',
      }),
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('locks the source category until admission commits', async () => {
    [source] = (await t.db
      .update(allowedSources)
      .set({ categoryId })
      .where(eq(allowedSources.id, source.id))
      .returning()) as [typeof source];
    await approve();
    await scan('07:00');
    const [item] = await t.db.select().from(collectedItems);
    const [grant] = await t.db.select().from(sourceArticleApprovals);
    let edit!: Promise<unknown>;
    await t.db.transaction(async (tx) => {
      expect(await lockArticleApprovals(tx, [grant!.id], item!.id)).toBe(true);
      edit = t.db
        .update(schema.categories)
        .set({ autoGenerationAllowed: false })
        .where(eq(schema.categories.id, categoryId))
        .execute();
      await waitForLockWaiter(t.db.$client, 'category disabled during reservation');
    });
    await edit;
    expect(await t.db.transaction((tx) => lockArticleApprovals(tx, [grant!.id], item!.id))).toBe(
      false,
    );
  });

  it.each([true, false])(
    'compares the whole archived title beyond 300 characters before dispatch (changed %s)',
    async (changed) => {
      await approve();
      await enable();
      const title = '가'.repeat(300) + ' actual ending';
      read.mockResolvedValue(page({ ...article, title }));
      await scan('07:00');
      if (changed) read.mockResolvedValue(page({ ...article, title: title + ' revised' }));
      reply();
      await scan();
      expect(await evidence()).toMatchObject([
        { classification: changed ? 'skipped_incomplete' : 'classified' },
      ]);
      if (changed) expect(fetch).not.toHaveBeenCalled();
      else expect(vi.mocked(fetch).mock.calls[0]![1]!.body).toContain('actual ending');
    },
  );

  it.each(['current', 'disabled', 'changed'])(
    'recovers a paid decision without a second call (%s)',
    async (mode) => {
      const body = article.body.repeat(6) + ' festival';
      read.mockResolvedValue(page({ ...article, body }));
      await approve();
      await enable();
      await scan('07:00');
      const [item] = await t.db.select().from(collectedItems);
      const [approval] = await t.db.select().from(sourceArticleApprovals);
      expect(item!.excerpt).not.toContain('festival');
      await t.db.transaction(async (tx) => {
        const [event] = await tx
          .insert(schema.calendarEvents)
          .values({
            title: 'Public program',
            keywords: ['festival'],
            categoryId,
            startsAt: new Date(article.publishedAt),
            respondFrom: new Date(article.publishedAt),
            endsAt: new Date('2026-12-15T03:00:00Z'),
            updatedBy: adminId,
          })
          .returning();
        await tx.insert(schema.calendarEventAdmins).values({ eventId: event!.id, adminId });
      });
      const [run] = await t.db
        .insert(claudeRuns)
        .values({
          id: randomUUID(),
          itemId: item!.id,
          kind: 'classification',
          trigger: 'scheduled',
          promptVersion: 'article-v2',
          articleStage: 'unclear',
          articleResultKnown: false,
          model: 'claude-haiku-5-5',
          fake: false,
          status: 'succeeded',
          reservedUsdE7: 1000n,
          costUsdE7: 300n,
          inputTokens: 10,
          outputTokens: 4,
          articleApprovalId: approval!.id,
          result: { categoryIds: [categoryId] },
          startedAt: sql`statement_timestamp() - interval '4 minutes'`,
          finishedAt: sql`statement_timestamp() - interval '3 minutes'`,
        })
        .returning();
      if (mode === 'disabled') {
        await t.db
          .update(allowedSources)
          .set({ enabled: false })
          .where(eq(allowedSources.id, source.id));
      } else if (mode === 'changed') {
        const other = await createCategory(t.db, {
          slug: 'unrelated',
          autoGenerationAllowed: true,
        });
        await t.db
          .update(allowedSources)
          .set({ categoryId: other.id })
          .where(eq(allowedSources.id, source.id));
      }
      await scan();
      expect(await readIssueQueue(t.db)).toMatchObject([{ grade: mode === 'disabled' ? 4 : 2 }]);
      expect(await evidence()).toMatchObject([
        { runId: run!.id, classification: 'classified', categoryId },
      ]);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it.each(['still listed', 'dropped by the feed', 'feed switched off'])(
    'keeps an article waiting until recovery settles a call whose worker died (%s)',
    async (mode) => {
      await approve();
      await enable();
      await scan('07:00');
      const [item] = await t.db.select().from(collectedItems);
      const id = randomUUID();
      await t.db.insert(claudeRuns).values({
        id,
        itemId: item!.id,
        kind: 'classification',
        trigger: 'scheduled',
        promptVersion: 'article-v2',
        model: 'claude-haiku-5-5',
        fake: false,
        status: 'running',
        reservedUsdE7: 1000n,
        startedAt: sql`statement_timestamp() - interval '12 minutes'`,
      });
      const other = { ...article, url: article.url + '/2', title: 'Other', body: 'Another body.' };
      if (mode === 'dropped by the feed') {
        read.mockResolvedValue(page(other));
        reply();
      } else if (mode === 'feed switched off') {
        await t.db
          .update(allowedSources)
          .set({ enabled: false })
          .where(eq(allowedSources.id, source.id));
      }
      await scan('08:00');
      const attached = async () => (await evidence()).filter((row) => row.itemId === item!.id);
      expect(await attached()).toEqual([]);
      expect(await runs()).toContainEqual(expect.objectContaining({ id, status: 'running' }));

      if (mode !== 'still listed') return;
      // What recoverAbandonedRuns records once the call is 15 minutes old.
      await t.db
        .update(claudeRuns)
        .set({
          status: 'provider_error',
          failure: 'stopped',
          finishedAt: sql`statement_timestamp()`,
        })
        .where(eq(claudeRuns.id, id));
      reply();
      await scan('08:15');
      expect(fetch).toHaveBeenCalledOnce();
      expect(await attached()).toMatchObject([{ classification: 'classified' }]);
    },
  );

  it('marks an overnight item no longer in the feed as skipped instead of sending the excerpt', async () => {
    await approve();
    await enable();
    await scan('07:00');
    expect(await evidence()).toEqual([]);
    read.mockResolvedValue(
      page({ ...article, url: article.url + '/2', body: 'Another body, also published.' }),
    );
    reply();
    await scan();
    expect(await evidence()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ classification: 'skipped_no_body', runId: null }),
        expect.objectContaining({ classification: 'classified' }),
      ]),
    );
    expect(fetch).toHaveBeenCalledOnce();
    expect(vi.mocked(fetch).mock.calls[0]![1]!.body).not.toContain(article.body.slice(0, 12));
  });

  it('does not turn a failed morning refresh into a permanent bodyless classification', async () => {
    await approve();
    await enable();
    await scan('07:00');
    read.mockRejectedValueOnce(new Error('unavailable'));
    expect(await scan()).toMatchObject({ failed: 1 });
    expect(await evidence()).toEqual([]);
    reply();
    await scan('08:15');
    expect(await evidence()).toMatchObject([{ classification: 'classified' }]);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('excludes a now dormant category without blocking other approved articles', async () => {
    const dormant = await createCategory(t.db, { slug: 'dormant', autoGenerationAllowed: true });
    [source] = (await t.db
      .update(allowedSources)
      .set({ categoryId: dormant.id })
      .where(eq(allowedSources.id, source.id))
      .returning()) as [typeof source];
    await approve();
    await enable();
    reply();
    await scan();
    await t.db
      .update(schema.categories)
      .set({ autoGenerationAllowed: false })
      .where(eq(schema.categories.id, dormant.id));
    const [other] = await t.db
      .insert(allowedSources)
      .values({
        domain: source.domain,
        feedUrl: feedUrl + '/next',
        kind: 'official',
        enabled: true,
        name: 'Active feed',
        expectedIntervalMinutes: 60,
      })
      .returning();
    await t.db.insert(sourceArticleApprovals).values({
      sourceId: other!.id,
      feedUrl: other!.feedUrl!,
      approvedBy: adminId,
      sourceUpdatedAt: other!.updatedAt,
      reason: 'Vetted public bulletins',
    });
    read.mockResolvedValue({
      ...page({
        ...article,
        url: article.url + '/2',
        title: 'Annual exhibition',
        body: 'A new exhibition begins in May.',
      }),
      url: other!.feedUrl!,
    });
    reply();
    await scan('08:15');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(vi.mocked(fetch).mock.calls[1]![1]!.body).not.toContain(article.title);
    expect(await evidence()).toMatchObject([
      { classification: 'classified' },
      { classification: 'classified' },
    ]);
  });

  it('refuses a redirect even to another path on the same host', async () => {
    await approve();
    await enable();
    read.mockResolvedValue({ ...page(article, [feedUrl]), url: feedUrl + '/new' });
    await scan();
    expect(await evidence()).toMatchObject([
      { classification: 'skipped_unapproved', approvalId: null },
    ]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('never uses a replacement permission acquired while the feed was in flight', async () => {
    await approve();
    await enable();
    read.mockImplementationOnce(async () => {
      await t.db
        .delete(sourceArticleApprovals)
        .where(eq(sourceArticleApprovals.sourceId, source.id));
      await approve();
      return page();
    });
    await scan();
    expect(await evidence()).toMatchObject([{ classification: 'skipped_invalid' }]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('records a disabled run even for a separately approved feed', async () => {
    await approve();
    const { key } = keys.enabled;
    await setReleaseSetting(t.db, { adminId, key, value: false, status: 'approved' });
    await scan();
    expect(await evidence()).toMatchObject([{ classification: 'skipped_disabled' }]);
    expect(fetch).not.toHaveBeenCalled();
  });
});
