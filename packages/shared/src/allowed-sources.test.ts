import { describe, expect, it } from 'vitest';
import {
  ALLOWED_SOURCE_KINDS,
  ALLOWED_SOURCE_METHODS,
  SOURCE_DOMAIN_PATTERN,
  SOURCE_INTERVAL_MAX_MINUTES,
  SOURCE_INTERVAL_MIN_MINUTES,
  createAllowedSourceBodySchema,
  createInterestKeywordBodySchema,
  normalizeSourceDomain,
  setCollectionEnabledBodySchema,
  sourceFeedUrlSchema,
  updateAllowedSourceBodySchema,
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
      // Not a host name: blank, spaces, one label, an address, a path only, a user part.
      ['', undefined],
      ['korea .kr', undefined],
      ['localhost', undefined],
      ['127.0.0.1', undefined],
      ['[::1]', undefined],
      ['/briefing', undefined],
      ['-korea.kr', undefined],
      ['korea.k', undefined],
    ];
    for (const [text, domain] of cases) {
      expect(normalizeSourceDomain(text), text).toBe(domain);
      if (domain !== undefined) expect(SOURCE_DOMAIN_PATTERN.test(domain), domain).toBe(true);
    }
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
