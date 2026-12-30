import { createHash } from 'node:crypto';
import { schema } from '@buddha/db';
import { connectTestDb, createCategory, hasTestDb, type TestDb } from '@buddha/db/test';
import {
  assertPublicAddress,
  CollectionError,
  fetchPublicDocument,
  publicUrl,
} from '@buddha/shared/public-http';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { rssOf } from '../test/rss.js';
import {
  collectEmergencyLink,
  collectSource,
  FEED_ARTICLES_MAX,
  type UseEvidence,
} from './collect.js';
import { scanSourceAlerts } from './source-alerts.js';

// Run the actual parsers, normalisation, source selection and persistence without network I/O.
vi.mock(import('@buddha/shared/public-http'), async (importOriginal) => ({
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
const document = (items: (typeof article)[] = [article]) => ({
  url: feed,
  redirectedFrom: [],
  ...rssOf(items),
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
        titleFingerprint: createHash('sha256').update(article.title).digest('hex'),
        sourceCategoryId: null,
        url: 'https://body.go.kr/release/1/?id=55',
        canonicalUrl: 'https://body.go.kr/release/1?id=55',
        excerpt: content.slice(0, 160),
        fingerprint: createHash('sha256').update(content).digest('hex'),
        wire: null,
        publishedAt: new Date('2026-12-01T01:00:00Z'),
        collectedAt: rows[0]!.collectedAt,
      },
    ]);
    expect(use).toHaveBeenCalledExactlyOnceWith(rows[0], content, false);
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
      redirectedFrom: [],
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
                url: 'https://body.go.kr/release/1?id=55',
                redirectedFrom: [],
                contentType: 'text/html',
                text: `<title>긴급 보도</title>
      <meta property="article:published_time" content="2026-12-02T02:00:00Z"><article>${content}</article>`,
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
      expect(items.map((item) => item.collectedAt)).toEqual([first.createdAt, second.createdAt]);
      expect(items[adminFirst ? 0 : 1]).toMatchObject({
        title: '긴급 보도',
        url: 'https://body.go.kr/release/1?id=55',
        publishedAt: new Date('2026-12-02T02:00:00Z'),
        sourceId: null,
        sourceKind: 'admin',
        sourceName: '관리자 입력',
      });
      expect(items[adminFirst ? 1 : 0]).toMatchObject({
        title: article.title,
        url: 'https://body.go.kr/release/1/?id=55',
        publishedAt: new Date(publishedAt),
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
    const transaction = vi.spyOn(t.db, 'transaction');
    fetch.mockImplementationOnce(() => {
      transaction.mockRejectedValueOnce(new Error(content));
      return Promise.resolve(document());
    });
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

  it.each(['category', 'parent'])(
    'waits for a concurrent %s change before saving',
    async (which) => {
      const parent = await createCategory(t.db);
      const child = await createCategory(t.db, {
        parentId: parent.id,
        autoGenerationAllowed: true,
      });
      const id = await source({ categoryId: child.id });
      let pending!: ReturnType<typeof collectSource>;
      await t.db.transaction(async (tx) => {
        await tx
          .update(schema.categories)
          .set(which === 'parent' ? { isActive: false } : { autoGenerationAllowed: false })
          .where(eq(schema.categories.id, which === 'parent' ? parent.id : child.id));
        pending = collectSource(t.db, id);
        await vi.waitFor(
          async () => {
            // pg_stat_activity may cache a snapshot from before the collector connected.
            const result = await tx.execute(sql`select 1 from pg_locks
              where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))`);
            expect(result.rows.length).toBeGreaterThan(0);
          },
          { timeout: 3000 },
        );
      });
      expect((await pending).status).toBe('disabled');
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(await t.db.select().from(collectedItems)).toEqual([]);
    },
  );

  it('finishes one consistent read before contacting a source', async () => {
    const id = await source();
    const transaction = vi.spyOn(t.db, 'transaction');
    try {
      const result = await collectSource(t.db, id);
      expect(result.status).toBe('succeeded');
      expect(transaction).toHaveBeenNthCalledWith(1, expect.any(Function), {
        isolationLevel: 'repeatable read',
        accessMode: 'read only',
      });
      expect(transaction).toHaveBeenCalledBefore(fetch);
    } finally {
      transaction.mockRestore();
    }
  });

  it('rejects canonical article links to any earlier address of the feed', async () => {
    const id = await source();
    const chain = [feed, feed + '/middle'];
    for (const hop of chain) {
      fetch.mockResolvedValueOnce({
        ...document([{ ...article, url: hop + '/?utm_source=app#story' }]),
        redirectedFrom: chain,
        url: feed + '/latest',
      });
      expect((await collectSource(t.db, id)).failure).toBe('invalid_content');
    }
    expect(await t.db.select().from(collectedItems)).toEqual([]);
  });

  it.each(['transaction', 'select'] as const)(
    'sanitizes a database failure during lookup %s',
    async (method) => {
      const spy = vi.spyOn(t.db, method).mockImplementationOnce(() => {
        throw new Error(content);
      });
      try {
        await expect(collectSource(t.db, 99999)).rejects.toThrow(/^collection_lookup_failed$/);
        expect(fetch).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    },
  );

  it.each(['old URL failure', 'late timeout', 'late success'] as const)(
    'isolates the new feed revision’s three failures from a superseded request (%s)',
    async (mode) => {
      const id = await source({ updatedAt: new Date(Date.now() - 60_000) });
      const fail = async () => {
        expect((await collectSource(t.db, id)).failure).toBe('timeout');
      };
      fetch.mockRejectedValue(new CollectionError('timeout'));
      fetch.mockImplementationOnce(async () => {
        // Same address after an edit also starts a new monitoring period.
        await t.db
          .update(allowedSources)
          .set({
            updatedAt: sql`clock_timestamp()`,
            feedUrl: mode === 'old URL failure' ? feed + '-next' : feed,
          })
          .where(eq(allowedSources.id, id));
        if (mode !== 'old URL failure') {
          await fail();
          await fail();
        }
        if (mode === 'late success') return document();
        throw new CollectionError('timeout');
      });
      const old = await collectSource(t.db, id);
      expect(old).toMatchObject({
        status: 'disabled',
        failure: null,
        itemIds: [],
        superseded: true,
      });
      expect(
        await t.db.select().from(collectionRuns).where(eq(collectionRuns.id, old.id)),
      ).toMatchObject([{ sourceId: null }]);
      expect(await t.db.select().from(collectedItems)).toEqual([]);
      if (mode === 'old URL failure') {
        await fail();
        await fail();
      }
      expect(await scanSourceAlerts(t.db)).toBe(0);
      await fail();
      expect(await scanSourceAlerts(t.db)).toBe(1);
      expect(await t.db.select().from(schema.adminAlerts)).toMatchObject([
        { type: 'collection_stale', params: { sourceId: id, reason: 'failures' } },
      ]);
    },
  );

  it('drops a response if an admin switched off the source during the read', async () => {
    const id = await source();
    fetch.mockImplementationOnce(async () => {
      await t.db.update(allowedSources).set({ enabled: false }).where(eq(allowedSources.id, id));
      return document();
    });
    expect((await collectSource(t.db, id)).status).toBe('disabled');
    expect(await t.db.select().from(collectedItems)).toEqual([]);
  });

  const unsafe = [
    'http://127.0.0.1/',
    'https://outside.co.kr/x',
    feed + '?key=private-value',
    link.replace('/release/', '/release;jsessionid=private-value/'),
    feed + '?session_id=private-value',
  ];

  it('keeps the usable entries of a feed and records how many it left out', async () => {
    const id = await source();
    const use = vi.fn<UseEvidence>().mockResolvedValue(undefined);
    fetch.mockResolvedValueOnce(
      document([
        ...unsafe.map((url) => ({ ...article, url })),
        article,
        { ...article, url: '/release/2', publishedAt: '' },
        { ...article, url: '/release/3', body: article.title },
      ]),
    );
    const result = await collectSource(t.db, id, use);
    expect(result).toMatchObject({ status: 'succeeded', failure: null });
    expect(result.unread?.slice().sort()).toEqual(
      [...unsafe, 'https://body.go.kr/release/2', 'https://body.go.kr/release/3'].sort(),
    );
    expect(use).toHaveBeenCalledOnce();
    expect(await t.db.select().from(collectedItems)).toMatchObject([
      { id: result.itemIds[0], canonicalUrl: 'https://body.go.kr/release/1?id=55' },
    ]);
    const runs = await t.db.select().from(collectionRuns);
    expect(runs).toMatchObject([{ status: 'succeeded', itemCount: 1, skippedCount: 7 }]);
    expect(JSON.stringify(runs)).not.toContain('private-value');
    // Some feeds are empty at times. That is no failure either.
    fetch.mockResolvedValueOnce(document([]));
    expect(await collectSource(t.db, id)).toMatchObject({ status: 'succeeded', itemIds: [] });
  });

  it('leaves out only the entries on a host with a private address', async () => {
    const id = await source();
    address.mockImplementation((url) =>
      url.hostname === domain
        ? Promise.resolve()
        : Promise.reject(new CollectionError('unsafe_url')),
    );
    const inside = { ...article, url: 'https://intranet.body.go.kr/release/9' };
    fetch.mockResolvedValue(document([inside, article]));
    const result = await collectSource(t.db, id);
    expect(result.itemIds).toHaveLength(1);
    expect(result.unread).toEqual([inside.url]);
    fetch.mockResolvedValue(document([inside]));
    expect(await collectSource(t.db, id)).toMatchObject({ failure: 'unsafe_url', itemIds: [] });
    const runs = await t.db.select().from(collectionRuns).orderBy(collectionRuns.createdAt);
    expect(runs.map(({ status, skippedCount }) => [status, skippedCount])).toEqual([
      ['succeeded', 1],
      ['failed', 0],
    ]);
  });

  it('takes the newest articles of a feed that lists more than one run may add', async () => {
    const id = await source();
    const start = Date.parse(publishedAt);
    const items = Array.from({ length: 150 }, (_, index) => ({
      ...article,
      url: `/release/${index}`,
      publishedAt: new Date(start + index * 60_000).toISOString(),
    }));
    fetch.mockResolvedValue(document(items));
    expect((await collectSource(t.db, id)).itemIds).toHaveLength(FEED_ARTICLES_MAX);
    const rows = await t.db
      .select({ publishedAt: collectedItems.publishedAt })
      .from(collectedItems)
      .orderBy(collectedItems.publishedAt);
    expect(rows[0]?.publishedAt).toEqual(new Date(start + 50 * 60_000));
    // Those left for another run are not entries that could not be read.
    const run = { status: 'succeeded', itemCount: 100, skippedCount: 0 };
    expect(await t.db.select().from(collectionRuns)).toMatchObject([run]);

    // The oldest one is taken too when it is the article an admin asked for.
    const wanted = 'https://body.go.kr/release/0';
    const scan = { allowed: () => true, keyFor: () => undefined, wanted };
    expect((await collectSource(t.db, id, undefined, scan)).itemIds).toHaveLength(100);
    expect(
      await t.db.select().from(collectedItems).where(eq(collectedItems.canonicalUrl, wanted)),
    ).toMatchObject([{ sourceId: id, publishedAt: new Date(start) }]);
    expect(await t.db.select().from(collectionRuns)).toMatchObject([run, run]);
  });

  it('does not retain a bad input or failure text when no entry of a feed is usable', async () => {
    const id = await source();
    const use = vi.fn<UseEvidence>();
    for (const url of unsafe) {
      fetch.mockResolvedValueOnce(document([{ ...article, url }]));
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
    expect(runs).toHaveLength(9);
    expect(JSON.stringify(runs)).not.toContain('private-value');
  });
});
