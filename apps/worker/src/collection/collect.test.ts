import { createHash } from 'node:crypto';
import { schema } from '@buddha/db';
import { connectTestDb, hasTestDb, type TestDb } from '@buddha/db/test';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { collectEmergencyLink, collectSource, type UseEvidence } from './collect.js';
import {
  assertPublicAddress,
  CollectionError,
  fetchPublicDocument,
  publicUrl,
} from './transport.js';

// Run the actual parsers, normalisation, source selection and persistence without network I/O.
vi.mock(import('./transport.js'), async (importOriginal) => ({
  ...(await importOriginal()),
  fetchPublicDocument: vi.fn(),
  assertPublicAddress: vi.fn(),
}));

const { collectedItems, collectionRuns, allowedSources } = schema;
const domain = 'body.go.kr';
const feed = 'https://body.go.kr/feed';
const link = 'https://body.go.kr/release/1/?id=55&utm_source=main#copy';
const publishedAt = '2026-12-01T10:00:00+09:00';
const content = '기관의 공식 보도자료입니다. '.repeat(30) + '끝까지 저장하지 않습니다.';
const article = { title: '발표 내용', url: link, publishedAt, body: content };
const document = (items: unknown[] = [article]) => ({
  url: feed,
  contentType: 'application/json',
  text: JSON.stringify({ items }),
});
const fetch = vi.mocked(fetchPublicDocument);
const address = vi.mocked(assertPublicAddress);

describe.skipIf(!hasTestDb())('evidence collection (#436, ADR-0238)', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
    fetch.mockReset().mockResolvedValue(document());
    address.mockReset().mockResolvedValue(undefined);
  });

  async function source(values: Partial<typeof allowedSources.$inferInsert> = {}) {
    const [entry] = await t.db
      .insert(allowedSources)
      .values({
        name: '기관',
        method: 'api',
        kind: 'official',
        expectedIntervalMinutes: 60,
        enabled: true,
        domain,
        feedUrl: feed,
        ...values,
      })
      .returning();
    return entry!.id;
  }

  it('retains provenance and only a short excerpt, exposing a body solely in memory', async () => {
    const sourceId = await source();
    const use = vi.fn<UseEvidence>().mockResolvedValue(undefined);
    const result = await collectSource(t.db, sourceId, use);
    expect(result.status).toBe('succeeded');
    expect(fetch).toHaveBeenCalledExactlyOnceWith(feed, domain);
    expect(address).toHaveBeenCalledTimes(1);
    const rows = await t.db.select().from(collectedItems);
    expect(rows[0]?.collectedAt).toBeInstanceOf(Date);
    expect(rows).toEqual([
      {
        id: result.itemIds[0],
        sourceId,
        sourceName: '기관',
        sourceKind: 'official',
        title: article.title,
        url: 'https://body.go.kr/release/1/?id=55',
        canonicalUrl: 'https://body.go.kr/release/1?id=55',
        excerpt: content.slice(0, 160),
        fingerprint: createHash('sha256').update(content).digest('hex'),
        publishedAt: new Date('2026-12-01T01:00:00Z'),
        collectedAt: rows[0]!.collectedAt,
      },
    ]);
    expect(use).toHaveBeenCalledExactlyOnceWith(rows[0], content);
    const runs = await t.db.select().from(collectionRuns);
    expect(runs).toMatchObject([{ origin: 'source', sourceId, itemCount: 1, failure: null }]);
    expect(JSON.stringify([result, rows, runs])).not.toContain('끝까지 저장하지 않습니다');
    await expect(t.db.delete(collectedItems)).rejects.toThrow();
    await expect(t.db.update(collectedItems).set({ title: '바뀐 제목' })).rejects.toThrow();
    await expect(t.db.delete(collectionRuns)).rejects.toThrow();
    await expect(t.db.update(collectionRuns).set({ itemCount: 0 })).rejects.toThrow();
  });

  it('deduplicates trackers in one response and concurrent fetches without replacing first evidence', async () => {
    const id = await source();
    const other = { ...article, url: '/release/1?id=55&utm_medium=second' };
    fetch.mockResolvedValue(document([article, other, { ...other, url: '/release/1?id=56' }]));
    const result = await Promise.all([collectSource(t.db, id), collectSource(t.db, id)]);
    expect(result.map((r) => r.status)).toEqual(['succeeded', 'succeeded']);
    expect(new Set(result[0].itemIds)).toEqual(new Set(result[1].itemIds));
    const original = await t.db.select().from(collectedItems);
    expect(original).toHaveLength(2);
    expect(original[0]!.fingerprint).toBe(original[1]!.fingerprint);
    const use = vi.fn<UseEvidence>();
    fetch.mockResolvedValue(document([{ ...article, body: '정정한 다른 기사 내용' }]));
    const again = await collectSource(t.db, id, use);
    expect(again.itemIds).toHaveLength(1);
    expect(result[0].itemIds).toContain(again.itemIds[0]);
    expect(use).not.toHaveBeenCalled();
    expect(await t.db.select().from(collectedItems)).toEqual(original);
  });

  it('collects an out-of-list emergency article through the same transport as one 관리자 입력', async () => {
    const url = 'https://outside.co.kr/article';
    fetch.mockResolvedValue({
      url,
      contentType: 'text/html',
      text: `<title>속보</title>
      <meta property="article:published_time" content="${publishedAt}"><article>짧은 본문</article>`,
    });
    const a = await collectEmergencyLink(t.db, url);
    const b = await collectEmergencyLink(t.db, url);
    expect(fetch).toHaveBeenCalledWith(url);
    expect(a.itemIds).toEqual(b.itemIds);
    expect(await t.db.select().from(collectedItems)).toMatchObject([
      {
        sourceKind: 'admin',
        sourceName: '관리자 입력',
        sourceId: null,
        title: '속보',
        url,
        excerpt: '짧은',
      },
    ]);
    expect(await t.db.select().from(collectionRuns)).toMatchObject([
      { origin: 'admin', itemCount: 1 },
      { origin: 'admin', itemCount: 1 },
    ]);
  });

  it('leaves the network idle for disabled, excluded, unregistered and key-dependent sources', async () => {
    for (const values of [
      { enabled: false, suggested: true },
      { kind: 'press' },
      { kind: 'wire' },
      { feedUrl: null },
    ]) {
      const id = await source({ feedUrl: feed + '?case=' + (values.kind ?? 'off'), ...values });
      expect((await collectSource(t.db, id)).status).toBe('disabled');
    }
    expect((await collectSource(t.db, 99999)).status).toBe('disabled');
    const key = await source({ feedUrl: feed + '?serviceKey={key}' });
    expect(await collectSource(t.db, key)).toMatchObject({
      status: 'disabled',
      failure: 'missing_key',
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(await t.db.select().from(collectedItems)).toEqual([]);
  });

  it.each([true, false])(
    'keeps both origins for one URL, emergency first = %s',
    async (adminFirst) => {
      const id = await source();
      const use = vi.fn<UseEvidence>().mockResolvedValue(undefined);
      fetch.mockImplementation((url) =>
        Promise.resolve(
          url === feed
            ? document()
            : {
                url: link,
                contentType: 'text/html',
                text: `<title>발표 내용</title>
      <meta property="article:published_time" content="${publishedAt}"><article>${content}</article>`,
              },
        ),
      );
      const emergency = () => collectEmergencyLink(t.db, link, use);
      const official = () => collectSource(t.db, id, use);
      const first = await (adminFirst ? emergency() : official());
      const second = await (adminFirst ? official() : emergency());
      expect(first.itemIds).toHaveLength(1);
      expect(second.itemIds).toEqual(first.itemIds);
      expect(await t.db.select().from(collectedItems)).toHaveLength(1);
      const items = use.mock.calls.map(([item]) => item);
      expect(items[adminFirst ? 0 : 1]).toMatchObject({
        sourceId: null,
        sourceKind: 'admin',
        sourceName: '관리자 입력',
      });
      expect(items[adminFirst ? 1 : 0]).toMatchObject({
        sourceId: id,
        sourceKind: 'official',
        sourceName: '기관',
      });
      const observations = schema.collectionObservations;
      const rows = await t.db
        .select({ itemId: observations.itemId, origin: collectionRuns.origin })
        .from(observations)
        .innerJoin(collectionRuns, eq(observations.runId, collectionRuns.id))
        .orderBy(collectionRuns.origin);
      expect(rows).toEqual([
        { itemId: first.itemIds[0], origin: 'admin' },
        { itemId: first.itemIds[0], origin: 'source' },
      ]);
      await expect(t.db.delete(observations)).rejects.toThrow();
      await expect(
        t.db.update(observations).set({ fingerprint: 'a'.repeat(64) }),
      ).rejects.toThrow();
    },
  );

  it('records a rollback without SQL values and keeps consumer errors out of collection logs', async () => {
    const id = await source();
    const transaction = vi.spyOn(t.db, 'transaction').mockRejectedValueOnce(new Error(content));
    try {
      const result = await collectSource(t.db, id);
      expect(result).toMatchObject({ status: 'failed', failure: 'persistence_error', itemIds: [] });
    } finally {
      transaction.mockRestore();
    }
    const fn = () => collectSource(t.db, id, (_item, body) => Promise.reject(new Error(body)));
    await expect(fn()).rejects.toThrow(/^evidence_consumer_failed$/);
    const runs = await t.db.select().from(collectionRuns);
    expect(runs.map((r) => r.status).sort()).toEqual(['failed', 'succeeded']);
    expect(JSON.stringify(runs)).not.toContain(content);
    expect(await t.db.select().from(collectedItems)).toHaveLength(1);
  });

  it('drops a response if an admin switched off the source during the read', async () => {
    const id = await source();
    fetch.mockImplementationOnce(async () => {
      await t.db.update(allowedSources).set({ enabled: false }).where(eq(allowedSources.id, id));
      return document();
    });
    expect((await collectSource(t.db, id)).status).toBe('disabled');
    expect(await t.db.select().from(collectedItems)).toEqual([]);
  });

  it('does not retain a bad input, failure text or partial batch when a link is unsafe', async () => {
    const id = await source();
    const use = vi.fn<UseEvidence>();
    for (const url of [
      'http://127.0.0.1/',
      'https://outside.co.kr/x',
      feed + '?key=private-value',
    ]) {
      fetch.mockResolvedValueOnce(document([article, { ...article, url }]));
      expect(await collectSource(t.db, id, use)).toMatchObject({
        status: 'failed',
        failure: 'unsafe_url',
      });
    }
    address.mockRejectedValueOnce(new CollectionError('unsafe_url'));
    expect((await collectSource(t.db, id)).failure).toBe('unsafe_url');
    fetch.mockResolvedValueOnce(document([{ ...article, publishedAt: '' }]));
    expect((await collectSource(t.db, id)).failure).toBe('invalid_content');
    fetch.mockImplementationOnce((url) => {
      publicUrl(url);
      return Promise.resolve(document());
    });
    expect((await collectEmergencyLink(t.db, 'http://localhost/private-value')).failure).toBe(
      'unsafe_url',
    );
    fetch.mockRejectedValueOnce(new Error('private-value'));
    expect((await collectSource(t.db, id)).status).toBe('failed');
    expect(use).not.toHaveBeenCalled();
    expect(await t.db.select().from(collectedItems)).toEqual([]);
    const runs = await t.db.select().from(collectionRuns);
    expect(runs).toHaveLength(7);
    expect(JSON.stringify(runs)).not.toContain('private-value');
  });
});
