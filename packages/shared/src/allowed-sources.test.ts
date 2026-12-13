import { describe, expect, it } from 'vitest';
import {
  ALLOWED_SOURCE_KINDS,
  ALLOWED_SOURCE_METHODS,
  SOURCE_DOMAIN_PATTERN,
  SOURCE_INTERVAL_MAX_MINUTES,
  SOURCE_INTERVAL_MIN_MINUTES,
  createAllowedSourceBodySchema,
  createInterestKeywordBodySchema,
  feedUrlCarriesCredential,
  feedUrlOnDomain,
  normalizeSourceDomain,
  setCollectionEnabledBodySchema,
  sourceFeedUrlSchema,
  updateAllowedSourceBodySchema,
  withinQ3,
} from './allowed-sources.js';
import { ADMIN_ACTION_TYPES } from './enums.js';

const ACCOUNT = 'admin-1';

describe('허용 출처 (#434, ADR-0233)', () => {
  it('knows three kinds and two ways to read, never a crawl (I-3)', () => {
    expect(ALLOWED_SOURCE_KINDS).toEqual(['official', 'press', 'wire']);
    expect(ALLOWED_SOURCE_METHODS).toEqual(['rss', 'api']);
  });

  it('keeps a domain as its host, lower-case and without www. (I-4)', () => {
    const cases: [string, string | undefined][] = [
      ['korea.kr', 'korea.kr'],
      ['  Korea.KR ', 'korea.kr'],
      ['www.korea.kr', 'korea.kr'],
      ['https://www.korea.kr/briefing/pressReleaseList.do?x=1', 'korea.kr'],
      ['http://ecos.bok.or.kr:8080/api', 'ecos.bok.or.kr'],
      ['korea.kr.', 'korea.kr'],
      // A sub-domain is its own source; only a leading www. is dropped.
      ['www2.korea.kr', 'www2.korea.kr'],
      ['data.kma.go.kr', 'data.kma.go.kr'],
      // An IDN in its xn-- form, as URL gives it.
      ['한국.kr', 'xn--3e0b707e.kr'],
      // A user part is no part of the host.
      ['user@korea.kr', 'korea.kr'],
      // Not a host name: blank, spaces, one label, an address, a path only, a bad label.
      ['', undefined],
      ['korea .kr', undefined],
      ['localhost', undefined],
      ['127.0.0.1', undefined],
      ['[::1]', undefined],
      ['/briefing', undefined],
      ['-korea.kr', undefined],
      ['korea.k', undefined],
      // One www. is dropped; a host that still begins www. is refused, as the CHECK does.
      ['www.www.korea.kr', undefined],
      ['https://www.www.korea.kr/rss', undefined],
    ];
    for (const [text, domain] of cases) {
      expect(normalizeSourceDomain(text), text).toBe(domain);
      if (domain !== undefined) expect(SOURCE_DOMAIN_PATTERN.test(domain), domain).toBe(true);
    }
    expect(SOURCE_DOMAIN_PATTERN.test('www.korea.kr')).toBe(false);
    expect(SOURCE_DOMAIN_PATTERN.test('www2.korea.kr')).toBe(true);
  });

  it('takes a feed address as an http(s) URL, blank as none', () => {
    expect(sourceFeedUrlSchema.parse(null)).toBeNull();
    expect(sourceFeedUrlSchema.parse('   ')).toBeNull();
    expect(sourceFeedUrlSchema.parse(' https://www.yna.co.kr/rss/news.xml ')).toBe(
      'https://www.yna.co.kr/rss/news.xml',
    );
    expect(sourceFeedUrlSchema.parse('http://korea.kr/rss')).toBe('http://korea.kr/rss');
    for (const bad of ['ftp://korea.kr/feed', 'korea.kr/rss', 'https://', 'https://a b.kr']) {
      expect(sourceFeedUrlSchema.safeParse(bad).success, bad).toBe(false);
    }
    expect(sourceFeedUrlSchema.safeParse(`https://korea.kr/${'a'.repeat(490)}`).success).toBe(
      false,
    );
  });

  it('refuses a feed address that carries a key or a password (I-8)', () => {
    const carrying = [
      'https://user:pass@korea.kr/rss',
      'https://user@korea.kr/rss',
      'https://apis.data.go.kr/1360000/VilageFcstInfoService_2.0/getVilageFcst?serviceKey=abc',
      'https://kosis.kr/openapi/statisticsData.do?method=getList&apiKey=abc',
      'https://opendart.fss.or.kr/api/list.json?crtfc_key=abc',
      'https://kobis.or.kr/kobisopenapi/webservice/rest/boxoffice/searchDailyBoxOfficeList.json?key=abc',
      'http://kopis.or.kr/openApi/restful/pblprfr?service=abc',
      'https://law.go.kr/DRF/lawSearch.do?OC=abc&target=law',
      'https://example.go.kr/api?AUTH_KEY=abc',
      'https://example.go.kr/api?access-token=abc',
    ];
    for (const url of carrying) {
      expect(feedUrlCarriesCredential(url), url).toBe(true);
      expect(sourceFeedUrlSchema.safeParse(url).success, url).toBe(false);
    }
    for (const url of [
      'https://www.yna.co.kr/rss/news.xml',
      'https://korea.kr/rss/policy.xml?type=press&page=1',
      'https://ecos.bok.or.kr/api/StatisticSearch',
    ]) {
      expect(feedUrlCarriesCredential(url), url).toBe(false);
      expect(sourceFeedUrlSchema.safeParse(url).success, url).toBe(true);
    }
  });

  it("holds a feed address to the source's own host or one under it (I-8)", () => {
    expect(feedUrlOnDomain('https://korea.kr/rss', 'korea.kr')).toBe(true);
    expect(feedUrlOnDomain('https://www.korea.kr/rss', 'korea.kr')).toBe(true);
    expect(feedUrlOnDomain('https://news.korea.kr/rss', 'korea.kr')).toBe(true);
    expect(feedUrlOnDomain('HTTPS://ECOS.BOK.OR.KR:443/api', 'ecos.bok.or.kr')).toBe(true);
    for (const [url, domain] of [
      ['https://other.example/rss', 'korea.kr'],
      ['https://notkorea.kr/rss', 'korea.kr'],
      ['https://bok.or.kr/rss', 'ecos.bok.or.kr'],
      ['https://opendart.fss.or.kr/api/list.json', 'dart.fss.or.kr'],
      ['https://127.0.0.1/rss', 'korea.kr'],
    ] as const) {
      expect(feedUrlOnDomain(url, domain), `${url} ${domain}`).toBe(false);
    }
  });

  it('collects an official body and a wire service by RSS, never a press outlet (M15-Q3, I-16)', () => {
    expect(withinQ3('official', 'rss')).toBe(true);
    expect(withinQ3('official', 'api')).toBe(true);
    expect(withinQ3('wire', 'rss')).toBe(true);
    expect(withinQ3('wire', 'api')).toBe(false);
    expect(withinQ3('press', 'rss')).toBe(false);
    expect(withinQ3('press', 'api')).toBe(false);
  });

  it('reads a new source with its interval in minutes, 15 to 366 days', () => {
    const body = {
      name: '  한국은행  경제통계 ',
      kind: 'official',
      domain: 'https://www.ecos.bok.or.kr/',
      method: 'api',
      feedUrl: '',
      categoryId: null,
      nightCollection: true,
      expectedIntervalMinutes: 1440,
      expectedAccountId: ACCOUNT,
    };
    expect(createAllowedSourceBodySchema.parse(body)).toEqual({
      ...body,
      name: '한국은행 경제통계',
      domain: 'ecos.bok.or.kr',
      feedUrl: null,
    });
    for (const minutes of [SOURCE_INTERVAL_MIN_MINUTES, SOURCE_INTERVAL_MAX_MINUTES]) {
      expect(
        createAllowedSourceBodySchema.safeParse({ ...body, expectedIntervalMinutes: minutes })
          .success,
      ).toBe(true);
    }
    const refused = [
      { expectedIntervalMinutes: SOURCE_INTERVAL_MIN_MINUTES - 1 },
      { expectedIntervalMinutes: SOURCE_INTERVAL_MAX_MINUTES + 1 },
      { expectedIntervalMinutes: 60.5 },
      { kind: 'blog' },
      { method: 'crawl' },
      { name: '   ' },
      { name: '가'.repeat(61) },
      { domain: 'localhost' },
      { categoryId: 0 },
    ];
    for (const change of refused) {
      expect(
        createAllowedSourceBodySchema.safeParse({ ...body, ...change }).success,
        JSON.stringify(change),
      ).toBe(false);
    }
    // An edit never carries the domain: it is fixed once added.
    expect(updateAllowedSourceBodySchema.parse(body)).not.toHaveProperty('domain');
  });

  it('reads a keyword as one tidy text with its category or none', () => {
    expect(
      createInterestKeywordBodySchema.parse({
        keyword: ' 기준  금리 ',
        categoryId: 4,
        expectedAccountId: ACCOUNT,
      }),
    ).toEqual({ keyword: '기준 금리', categoryId: 4, expectedAccountId: ACCOUNT });
    for (const keyword of ['', '  ', '가'.repeat(41)]) {
      expect(
        createInterestKeywordBodySchema.safeParse({
          keyword,
          categoryId: null,
          expectedAccountId: ACCOUNT,
        }).success,
      ).toBe(false);
    }
    expect(
      setCollectionEnabledBodySchema.safeParse({ enabled: 'yes', expectedAccountId: ACCOUNT })
        .success,
    ).toBe(false);
  });

  it('records each write as an admin action of its own', () => {
    expect(ADMIN_ACTION_TYPES).toEqual(
      expect.arrayContaining([
        'allowed_source_create',
        'allowed_source_update',
        'allowed_source_enable',
        'allowed_source_disable',
        'interest_keyword_create',
        'interest_keyword_update',
        'interest_keyword_enable',
        'interest_keyword_disable',
      ]),
    );
  });
});
