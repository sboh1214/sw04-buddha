import {
  ALLOWED_SOURCE_KINDS,
  SOURCE_INTERVAL_MAX_MINUTES,
  SOURCE_INTERVAL_MIN_MINUTES,
  normalizeSourceDomain,
} from '@buddha/shared';
import { asc } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readCollectionSources } from './collection-targets.js';
import { adminActions, allowedSources, categories } from './schema/index.js';
import { SEED_CATEGORIES } from './seed-categories.js';
import { SEED_DISPLAY_MARKETS } from './seed-display-markets.js';
import { SEED_MARKETS } from './seed-markets.js';
import { SUGGESTED_SOURCES, seedSuggestedSources } from './seed-sources.js';
import { createCategory, createUser } from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';

/**
 * 제안 출처 목록 (#434 AC3, ADR-0233 decision 4; M15-Q3 '공식 기관+통신사 1곳 … 시드 시장이 인용한 약
 * 40개 도메인'): the list is derived from the seed markets' 1차·대체 출처 — every host three or more
 * cite is on it or below with why not — and goes in turned off.
 */

const MARKETS = [...SEED_MARKETS, ...SEED_DISPLAY_MARKETS];
const hostOf = (url: string) => new URL(url).hostname.replace(/^www\./, '');

/** How many seed markets cite each host as a 1차 or 대체 출처, and under which categories. */
const CITED = new Map<string, Map<string, number>>();
for (const market of MARKETS) {
  const hosts = new Set(
    [market.primarySource, ...market.fallbackSources].map((source) => hostOf(source.url)),
  );
  for (const host of hosts) {
    const byCategory = CITED.get(host) ?? new Map<string, number>();
    byCategory.set(market.category, (byCategory.get(market.category) ?? 0) + 1);
    CITED.set(host, byCategory);
  }
}
const citations = (host: string) =>
  [...(CITED.get(host)?.values() ?? [])].reduce((sum, count) => sum + count, 0);

/**
 * Hosts three or more seed markets cite that are no Korean official body's (M15-Q3 names official
 * bodies and one wire service): companies, foreign bodies, associations, charts and press. The one
 * wire service, 연합뉴스, is on the list.
 */
const NOT_OFFICIAL: Readonly<Record<string, string>> = {
  'nielsenkorea.co.kr': 'a ratings company',
  'news.samsung.com': 'a company newsroom',
  'samsung.com': 'a company',
  'news.skhynix.co.kr': 'a company newsroom',
  'news.sktelecom.com': 'a company newsroom',
  'news.lguplus.com': 'a company newsroom',
  'company.webzen.com': 'a company',
  'netflix.com': 'a company',
  'kofiabond.or.kr': 'an association (금융투자협회), no government body',
  'kpa21.or.kr': 'an association (대한출판문화협회)',
  'circlechart.kr': 'a music chart run by an association',
  'goldendisc.co.kr': 'an awards site of a newspaper',
  'store.kyobobook.co.kr': 'a bookshop',
  'enews.imbc.com': 'a broadcaster’s press releases',
  'isplus.com': 'a newspaper',
  'billboard.com': 'a foreign magazine',
  'playbill.com': 'a foreign magazine',
  'publishersweekly.com': 'a foreign magazine',
  'oscars.org': 'a foreign academy',
  'press.oscars.org': 'a foreign academy',
  'grammy.com': 'a foreign academy',
  'criticschoice.com': 'a foreign association',
  'broadwayleague.com': 'a foreign association',
};

describe('the suggested list (#434, M15-Q3)', () => {
  it('is forty official bodies and one wire service, 연합뉴스, every host as normalized', () => {
    expect(SUGGESTED_SOURCES).toHaveLength(41);
    const official = SUGGESTED_SOURCES.filter((source) => source.kind === 'official');
    expect(official).toHaveLength(40);
    expect(SUGGESTED_SOURCES.filter((source) => source.kind === 'wire')).toEqual([
      expect.objectContaining({ name: '연합뉴스', domain: 'yna.co.kr', category: null }),
    ]);
    expect(SUGGESTED_SOURCES.at(-1)?.domain).toBe('yna.co.kr');
    const domains = SUGGESTED_SOURCES.map((source) => source.domain);
    expect(new Set(domains).size).toBe(domains.length);
    for (const source of SUGGESTED_SOURCES) {
      expect(normalizeSourceDomain(source.domain), source.domain).toBe(source.domain);
      expect(ALLOWED_SOURCE_KINDS).toContain(source.kind);
      expect(source.expectedIntervalMinutes).toBeGreaterThanOrEqual(SOURCE_INTERVAL_MIN_MINUTES);
      expect(source.expectedIntervalMinutes).toBeLessThanOrEqual(SOURCE_INTERVAL_MAX_MINUTES);
      // M15-D7: official items are kept at night; the wire is read in the day only.
      expect(source.nightCollection, source.domain).toBe(source.kind === 'official');
      expect(source.name.length, source.domain).toBeLessThanOrEqual(60);
    }
  });

  it('holds every official host three or more seed markets cite, most cited first', () => {
    const listed = new Set<string>(SUGGESTED_SOURCES.map((source) => source.domain));
    const cited = [...CITED.keys()].filter((host) => citations(host) >= 3);
    // Every such host is on the list or said not to be an official body's — and only those.
    expect(cited.filter((host) => !listed.has(host)).sort()).toEqual(
      Object.keys(NOT_OFFICIAL).sort(),
    );
    const official = SUGGESTED_SOURCES.filter((source) => source.kind === 'official');
    for (const source of official) {
      expect(citations(source.domain), source.domain).toBeGreaterThanOrEqual(3);
    }
    const counts = official.map((source) => citations(source.domain));
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
    // The wire service is the most cited host that is no official body's.
    const others = [...CITED.keys()].filter(
      (host) => !official.some((source) => source.domain === host),
    );
    expect(others.sort((a, b) => citations(b) - citations(a))[0]).toBe('yna.co.kr');
  });

  it('files an official host under the category of two thirds or more of the markets citing it', () => {
    for (const source of SUGGESTED_SOURCES.filter((row) => row.kind === 'official')) {
      const byCategory = [...CITED.get(source.domain)!].sort((a, b) => b[1] - a[1]);
      const [top, count] = byCategory[0]!;
      const expected = count * 3 >= citations(source.domain) * 2 ? top : null;
      expect(source.category, source.domain).toBe(expected);
    }
  });
});

describe.skipIf(!hasTestDb())('seedSuggestedSources (#434 AC3; integration)', () => {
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

  const rows = () => t.db.select().from(allowedSources).orderBy(asc(allowedSources.id));

  it('puts the list in turned off, filed under the seed tree, with no admin record', async () => {
    await t.db
      .insert(categories)
      .values(SEED_CATEGORIES.map((category) => ({ ...category, parentId: null })));
    const tree = new Map(
      (await t.db.select().from(categories)).map((row) => [row.slug, row.id] as const),
    );

    expect(await seedSuggestedSources(t.db)).toEqual({ kind: 'inserted', count: 41 });
    const inserted = await rows();
    expect(inserted).toEqual(
      SUGGESTED_SOURCES.map((source): unknown =>
        expect.objectContaining({
          name: source.name,
          kind: source.kind,
          domain: source.domain,
          method: source.method,
          feedUrl: null,
          categoryId: source.category === null ? null : tree.get(source.category),
          nightCollection: source.nightCollection,
          expectedIntervalMinutes: source.expectedIntervalMinutes,
          enabled: false,
          suggested: true,
          updatedBy: null,
        }),
      ),
    );
    expect(await t.db.select().from(adminActions)).toEqual([]);
    // Turned off: nothing is collected, though the seed's five may be generated under (AC2).
    expect(await readCollectionSources(t.db)).toEqual([]);

    // Once listed, the list is the admins': a second seed changes nothing.
    expect(await seedSuggestedSources(t.db)).toEqual({ kind: 'listed' });
    expect(await rows()).toEqual(inserted);
  });

  it('files none under a legacy tree, whose top-level categories have sub-categories', async () => {
    // The deployed site's tree until its reset (M15-Q6): 경제 with its sub-categories, no 사회·교육.
    const economy = await createCategory(t.db, { slug: 'economy', nameKo: '경제' });
    await createCategory(t.db, { slug: 'stocks', nameKo: '주식', parentId: economy.id });
    expect(await seedSuggestedSources(t.db)).toMatchObject({ kind: 'inserted' });
    expect((await rows()).every((row) => row.categoryId === null && !row.enabled)).toBe(true);
  });

  it('puts nothing in once an admin wrote a source, even if none is listed', async () => {
    const admin = (await createUser(t.db, { role: 'admin' })).user.id;
    await t.db.insert(adminActions).values({
      adminId: admin,
      type: 'allowed_source_create',
      targetType: 'allowed_source',
      targetId: '1',
      payload: {},
    });
    expect(await seedSuggestedSources(t.db)).toEqual({ kind: 'managed' });
    expect(await rows()).toEqual([]);
  });
});
