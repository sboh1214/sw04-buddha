import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  collectionStateOf,
  readCollectionKeywords,
  readCollectionSources,
} from './collection-targets.js';
import { allowedSources, categories, interestKeywords } from './schema/index.js';
import { createCategory } from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';

/**
 * 수집 대상 (#434 AC2, ADR-0233 I-7·I-8·I-16): what the collector (#438) and the classifier (#441)
 * read — the sources and keywords turned on, sources within M15-Q3 (an official body, or the one
 * wire service by RSS) with an address the API would store (on the host, no credential), with no
 * category or one the generator may use (readAutoGenerationCategories: 자동 생성 허용 on,
 * pickable, not sports), in the order they were added. A turned-off one is left out, and so is a
 * press outlet, a wire service read by API, a source whose address was written around the API and
 * one whose category the generator skips.
 */
describe('collectionStateOf (#434, ADR-0233 I-15·I-16)', () => {
  const usable = new Map([[7, { id: 7, slug: 'economy', nameKo: '경제·기업' }]]);
  const on = {
    enabled: true,
    categoryId: 7,
    feedUrl: 'https://korea.kr/rss',
    domain: 'korea.kr',
    kind: 'official',
    method: 'rss',
  };

  it('says the first thing to fix: off, outside M15-Q3, the address, then the category', () => {
    expect(collectionStateOf(on, usable)).toBe('collected');
    expect(collectionStateOf({ ...on, enabled: false, kind: 'press' }, usable)).toBe('disabled');
    expect(collectionStateOf({ ...on, kind: 'press', feedUrl: null }, usable)).toBe('outside_q3');
    expect(collectionStateOf({ ...on, kind: 'wire', method: 'api' }, usable)).toBe('outside_q3');
    expect(collectionStateOf({ ...on, kind: 'wire' }, usable)).toBe('collected');
    expect(collectionStateOf({ ...on, method: 'api' }, usable)).toBe('collected');
    expect(collectionStateOf({ ...on, feedUrl: null, categoryId: 8 }, usable)).toBe('no_feed_url');
    // An address the API would not store, whatever wrote it (I-8): off the host, with a key.
    for (const feedUrl of [
      'https://other.example/rss',
      'https://korea.kr/rss?serviceKey=abc',
      'https://user:pass@korea.kr/rss',
      'https://korea.kr/rss ',
    ]) {
      expect(collectionStateOf({ ...on, feedUrl, categoryId: 8 }, usable), feedUrl).toBe(
        'bad_feed_url',
      );
    }
    expect(collectionStateOf({ ...on, feedUrl: 'https://news.korea.kr/rss' }, usable)).toBe(
      'collected',
    );
    expect(collectionStateOf({ ...on, domain: undefined }, usable)).toBe('bad_feed_url');
    expect(collectionStateOf({ ...on, categoryId: 8 }, usable)).toBe('category_unused');
    expect(collectionStateOf({ ...on, categoryId: null }, usable)).toBe('collected');
    // A keyword has no kind, method or address.
    expect(collectionStateOf({ enabled: true, categoryId: 7 }, usable)).toBe('collected');
    expect(collectionStateOf({ enabled: true, categoryId: 8 }, usable)).toBe('category_unused');
  });
});

describe.skipIf(!hasTestDb())('collection targets (#434; integration)', () => {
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

  let hosts = 0;
  const source = (values: Partial<typeof allowedSources.$inferInsert> = {}) => {
    hosts += 1;
    const domain = values.domain ?? `source-${String(hosts)}.go.kr`;
    return t.db
      .insert(allowedSources)
      .values({
        name: `출처 ${String(hosts)}`,
        kind: 'official',
        domain,
        method: 'rss',
        feedUrl: `https://${domain}/rss`,
        expectedIntervalMinutes: 60,
        enabled: true,
        ...values,
      })
      .returning()
      .then((rows) => rows[0]!);
  };
  const keyword = (values: Partial<typeof interestKeywords.$inferInsert> & { keyword: string }) =>
    t.db
      .insert(interestKeywords)
      .values({ enabled: true, ...values })
      .returning()
      .then((rows) => rows[0]!);

  it('reads nothing while nothing is turned on, as the seed leaves its suggested list', async () => {
    await source({ enabled: false, suggested: true, feedUrl: null });
    await keyword({ keyword: '수능', enabled: false });
    expect(await readCollectionSources(t.db)).toEqual([]);
    expect(await readCollectionKeywords(t.db)).toEqual([]);
  });

  it('reads the ones turned on with an address, with their category, and drops one off (AC2)', async () => {
    const economy = await createCategory(t.db, {
      nameKo: '경제·기업',
      autoGenerationAllowed: true,
    });
    const wire = await source({
      name: '연합뉴스',
      kind: 'wire',
      domain: 'yna.co.kr',
      feedUrl: 'https://www.yna.co.kr/rss/news.xml',
    });
    const bank = await source({
      name: '한국은행',
      domain: 'bok.or.kr',
      method: 'api',
      feedUrl: 'https://ecos.bok.or.kr/api/',
      categoryId: economy.id,
      nightCollection: true,
      expectedIntervalMinutes: 3 * 24 * 60,
    });
    await source({ domain: 'off.go.kr', enabled: false });
    // On, but with no address yet: nothing to read (ADR-0233 I-8).
    await source({ domain: 'no-address.go.kr', feedUrl: null });
    const rate = await keyword({ keyword: '기준금리', categoryId: economy.id });
    await keyword({ keyword: '환율', enabled: false });

    const category = { id: economy.id, slug: economy.slug, nameKo: '경제·기업' };
    expect(await readCollectionSources(t.db)).toEqual([
      {
        id: wire.id,
        name: '연합뉴스',
        kind: 'wire',
        domain: 'yna.co.kr',
        method: 'rss',
        feedUrl: 'https://www.yna.co.kr/rss/news.xml',
        category: null,
        nightCollection: false,
        expectedIntervalMinutes: 60,
      },
      {
        id: bank.id,
        name: '한국은행',
        kind: 'official',
        domain: 'bok.or.kr',
        method: 'api',
        feedUrl: 'https://ecos.bok.or.kr/api/',
        category,
        nightCollection: true,
        expectedIntervalMinutes: 4320,
      },
    ]);
    expect(await readCollectionKeywords(t.db)).toEqual([
      { id: rate.id, keyword: '기준금리', category },
    ]);

    // Turned off: out of the list; turned on again: back.
    await t.db.update(allowedSources).set({ enabled: false }).where(eq(allowedSources.id, wire.id));
    await t.db
      .update(interestKeywords)
      .set({ enabled: false })
      .where(eq(interestKeywords.id, rate.id));
    expect((await readCollectionSources(t.db)).map((row) => row.domain)).toEqual(['bok.or.kr']);
    expect(await readCollectionKeywords(t.db)).toEqual([]);
    await t.db.update(allowedSources).set({ enabled: true }).where(eq(allowedSources.id, wire.id));
    expect((await readCollectionSources(t.db)).map((row) => row.domain)).toEqual([
      'yna.co.kr',
      'bok.or.kr',
    ]);
  });

  it('leaves out a press outlet and a wire service read by API, and keeps one wire service on (M15-Q3)', async () => {
    await source({ name: '어느 일간지', kind: 'press', domain: 'daily.co.kr' });
    await source({ name: '통신사 API', kind: 'wire', method: 'api', domain: 'wire-api.co.kr' });
    const official = await source({ domain: 'korea.kr' });
    expect((await readCollectionSources(t.db)).map((row) => row.id)).toEqual([official.id]);

    // The wire service by API is the one on; a second wire service may be listed but not on.
    await source({ name: '연합뉴스', kind: 'wire', domain: 'yna.co.kr', enabled: false });
    await expect(
      source({ name: '뉴시스', kind: 'wire', domain: 'newsis.com', enabled: true }),
    ).rejects.toMatchObject({
      cause: { code: '23505', constraint: 'allowed_sources_one_wire_on' },
    });
    await t.db
      .update(allowedSources)
      .set({ enabled: false })
      .where(eq(allowedSources.domain, 'wire-api.co.kr'));
    await t.db
      .update(allowedSources)
      .set({ enabled: true })
      .where(eq(allowedSources.domain, 'yna.co.kr'));
    expect((await readCollectionSources(t.db)).map((row) => row.domain)).toEqual([
      'korea.kr',
      'yna.co.kr',
    ]);
  });

  it('reads several sources of one host, each its own, and never an address written around the API (I-4, I-8)', async () => {
    const gateway = 'https://apis.data.go.kr';
    const weather = await source({
      name: '기상청 단기예보',
      domain: 'apis.data.go.kr',
      method: 'api',
      feedUrl: `${gateway}/1360000/VilageFcstInfoService_2.0/getVilageFcst?serviceKey={key}`,
      expectedIntervalMinutes: 3 * 60,
    });
    const air = await source({
      name: '에어코리아 대기오염정보',
      domain: 'apis.data.go.kr',
      method: 'api',
      feedUrl: `${gateway}/B552584/ArpltnInforInqireSvc/getCtprvnRltmMesureDnsty?serviceKey={key}`,
      expectedIntervalMinutes: 60,
    });
    // Written around the API, as an operator's SQL could: off its host, or carrying a key.
    await source({ domain: 'korea.kr', feedUrl: 'https://other.example/rss' });
    await source({ domain: 'kosis.kr', feedUrl: 'https://kosis.kr/openapi/list.do?apiKey=abc' });
    await source({ domain: 'law.go.kr', feedUrl: 'https://law.go.kr/DRF/a.do?OC=abc' });
    const read = await readCollectionSources(t.db);
    expect(read.map((row) => [row.id, row.domain, row.expectedIntervalMinutes])).toEqual([
      [weather.id, 'apis.data.go.kr', 180],
      [air.id, 'apis.data.go.kr', 60],
    ]);
    expect(read[0]!.feedUrl).toContain('serviceKey={key}');
  });

  it('leaves out one turned on whose category the generator skips, until it may again', async () => {
    const off = await createCategory(t.db, { nameKo: '사회·교육' });
    const hidden = await createCategory(t.db, {
      nameKo: '정치·정책',
      autoGenerationAllowed: true,
      isActive: false,
    });
    const sports = await createCategory(t.db, {
      slug: 'sports',
      nameKo: '스포츠',
      autoGenerationAllowed: true,
    });
    await source({ domain: 'weather.go.kr', categoryId: off.id });
    await source({ domain: 'assembly.go.kr', categoryId: hidden.id });
    await source({ domain: 'kbo.or.kr', categoryId: sports.id });
    await keyword({ keyword: '수능', categoryId: off.id });
    await keyword({ keyword: '야구', categoryId: sports.id });
    const all = await source({ domain: 'korea.kr' });
    const anywhere = await keyword({ keyword: '선거' });

    expect((await readCollectionSources(t.db)).map((row) => row.id)).toEqual([all.id]);
    expect((await readCollectionKeywords(t.db)).map((row) => row.id)).toEqual([anywhere.id]);

    // The category turned on, or shown again: its sources and keywords are read.
    await t.db
      .update(categories)
      .set({ autoGenerationAllowed: true })
      .where(eq(categories.id, off.id));
    await t.db.update(categories).set({ isActive: true }).where(eq(categories.id, hidden.id));
    expect((await readCollectionSources(t.db)).map((row) => row.domain)).toEqual([
      'weather.go.kr',
      'assembly.go.kr',
      'korea.kr',
    ]);
    expect((await readCollectionKeywords(t.db)).map((row) => row.keyword)).toEqual([
      '수능',
      '선거',
    ]);
  });
});
