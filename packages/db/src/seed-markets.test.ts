import {
  CATEGORY_SLUGS,
  DEFAULT_JUDGEMENT_TIME_ZONE,
  type ExcludedTextHit,
  LEAD_CLOSE_GAP_UNDECIDED,
  MARKET_SLUG_PATTERN,
  MARKET_TAGS_MAX,
  MARKET_TAGS_MIN,
  createMarketBodySchema,
  findExcludedText,
  marketTagsSchema,
  minuteOf,
  missingOpenItems,
  tagKey,
  timeRuleViolations,
} from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import {
  SEED_MARKETS,
  SEED_RULE_NO_DELAY_NO,
  type SeedMarket,
  seedScheduledOpenAt,
} from './seed-markets.js';

/**
 * The phrasings the seed rules used before #125 to turn a late or missing publication into a
 * NO — "…까지 (공식) 발표가 없으면 '아니오'", "결과가 발표되지 않으면", "그마저 없으면 '아니오'",
 * "자료가 공개되지 않으면 '아니오'". N03 §4 forbids that; a NO for an event that did not happen
 * by its deadline (N03 §2) is phrased around the event and stays. The label is NO since #14, and
 * the old '아니오' is matched too.
 */
const PUBLICATION_MISSING_NO = [
  /(발표|공표|공개|고시)[가이]? 없으면[^.]*(NO|'아니오')/,
  /(발표|공표|공개|고시)되지 않으면[^.]*(NO|'아니오')/,
  /그마저 없으면/,
];

/**
 * A VOID market's contracts are paid by the one 50/50 rule (#173 item 9), never handed back as a
 * refund of what they cost (N03 §6, #23's last AC).
 */
const REFUND_WORDING = /환불|원금|돌려(드리|받|줍)/;

/**
 * The seed's text a market's screen shows: the card and the detail with its 배경 and rule items
 * (#23, ADR-0097), each source by its name and its address. Its tags are on the detail too
 * (#17), checked one by one below.
 */
const SCREEN_FIELDS = [
  'title',
  'description',
  'yesCondition',
  'noCondition',
  'primarySource',
  'fallbackSources',
  'fallbackCondition',
  'delayHandling',
] as const;
type ScreenField = (typeof SCREEN_FIELDS)[number];
/** The fields that are one text: the sources are a name and an address each. */
type TextField = Exclude<ScreenField, 'primarySource' | 'fallbackSources'>;

type ScreenCopy = Pick<SeedMarket, 'slug' | ScreenField>;

/** What a field shows: its text, or each of its sources' name and address. */
function screenTexts(market: ScreenCopy, field: ScreenField): string[] {
  if (field === 'primarySource') return [market.primarySource.name, market.primarySource.url];
  if (field === 'fallbackSources') {
    return market.fallbackSources.flatMap((source) => [source.name, source.url]);
  }
  return [market[field]];
}

/** Every text a market's screen shows, with the field it is in. */
function allScreenTexts(market: ScreenCopy): { field: ScreenField; text: string }[] {
  return SCREEN_FIELDS.flatMap((field) =>
    screenTexts(market, field).map((text) => ({ field, text })),
  );
}

describe('seed market copy (#125)', () => {
  it("has 49 markets with unique, valid slugs, each filed under one of the seed's five categories (ADR-0231)", () => {
    expect(SEED_MARKETS).toHaveLength(49);
    const slugs = SEED_MARKETS.map((market) => market.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    const five = new Set<string>(CATEGORY_SLUGS);
    for (const market of SEED_MARKETS) {
      expect(market.slug).toMatch(MARKET_SLUG_PATTERN);
      expect(five.has(market.category), market.slug).toBe(true);
      expect(Number.isNaN(Date.parse(market.closeAt)), market.slug).toBe(false);
      expect(Number.isNaN(Date.parse(market.eventDeadline)), market.slug).toBe(false);
    }
  });

  it('never answers NO only because the source published late (N03 §4)', () => {
    for (const market of SEED_MARKETS) {
      // The delay clause lives in 지연·취소·무효 처리 (#23), and no field says the opposite.
      expect(market.delayHandling, market.slug).toContain(SEED_RULE_NO_DELAY_NO);
      for (const { field, text } of allScreenTexts(market)) {
        for (const pattern of PUBLICATION_MISSING_NO) {
          expect(text, `${market.slug} ${field}`).not.toMatch(pattern);
        }
      }
    }
  });

  it('states the NO side of every market, against its event deadline (N03 §2, #172 item 8)', () => {
    for (const { slug, noCondition } of SEED_MARKETS) {
      expect(noCondition, slug).toMatch(/NO(입니다|로 판정합니다)/);
      expect(noCondition, slug).toContain('사건 기한');
    }
  });

  it('gives every market its VOID criteria and promises no refund (N03 §4·§6, #23)', () => {
    for (const market of SEED_MARKETS) {
      expect(market.delayHandling, market.slug).toContain('무효(VOID)');
      for (const { field, text } of allScreenTexts(market)) {
        expect(text, `${market.slug} ${field}`).not.toMatch(REFUND_WORDING);
      }
    }
    // The check reads the wording: a refund promise fails.
    expect('무효로 판정되면 원금을 돌려드립니다.').toMatch(REFUND_WORDING);
  });
});

/**
 * Clocks a seed may run at: before every close, on 2026-10-31 (the day #22 was written, mid-minute
 * and between stale closes), and after every close.
 */
const RUN_CLOCKS = [
  new Date('2026-09-01T00:00:00.000Z'),
  new Date('2026-10-31T13:00:30.500Z'),
  new Date('2027-07-01T00:00:00.000Z'),
];

/** The proposed 선행 마감 gap (ADR-0093 result 3: 1시간), in minutes. */
const PROPOSED_GAP_MINUTES = 60;

/** A seed market as the open-items check reads it once seeded at `now` (`seedMarkets`). */
function openItemsOf(market: SeedMarket, now: Date, leadCloseGapMinutes: number | null) {
  return {
    ...market,
    fallbackSources: [...market.fallbackSources],
    scheduledOpenAt: seedScheduledOpenAt(new Date(market.closeAt), now).toISOString(),
    // Seed data: the open items as they stood before #400 (M15-D40), as the seed writes it.
    legacyOpenItems: true,
    // The seed files it under one of its five, which have no sub-category (ADR-0231), and gives
    // it its tags (`seedMarkets`).
    categorySelectable: true,
    tagCount: market.tags.length,
    leadCloseGapMinutes,
    // The seed writes no width; the submission fills the default (#119), its test value here.
    priceProtectionTicks: 5,
    liquidityVersion: null, // Seed examples never infer an operator budget or loss limit.
    // Nor a 담당 관리자 (#401): its approval names the approving admin (M15-D40).
    assignedAdminId: null,
  };
}

describe('seed market rule items (#23, ADR-0097)', () => {
  it('gives seed examples content without inventing liquidity settings', () => {
    // The times too (#22): with the scheduled open a run writes, whenever it runs, and the gap
    // the design proposes.
    for (const now of RUN_CLOCKS) {
      for (const market of SEED_MARKETS) {
        expect(
          missingOpenItems(openItemsOf(market, now, PROPOSED_GAP_MINUTES)),
          `${market.slug} at ${now.toISOString()}`,
        ).toEqual(['liquidity']);
      }
    }
  });

  it('writes each item as the admin entry would take and store it', () => {
    // The create body's own schema, the category and the account aside: the limits, the source
    // rules and the event deadline's form. Its output is the literal itself — already trimmed.
    const entry = createMarketBodySchema.omit({ categoryId: true, expectedAccountId: true });
    for (const market of SEED_MARKETS) {
      const body = {
        slug: market.slug,
        title: market.title,
        description: market.description,
        yesCondition: market.yesCondition,
        noCondition: market.noCondition,
        eventDeadline: market.eventDeadline,
        primarySource: market.primarySource,
        fallbackSources: [...market.fallbackSources],
        fallbackCondition: market.fallbackCondition,
        longDelayDays: market.longDelayDays,
        delayHandling: market.delayHandling,
        tags: [...market.tags],
        closeAt: market.closeAt,
        // The times (#22) but the scheduled open, which the seed takes from its run's clock.
        scheduledAnnouncementAt: market.scheduledAnnouncementAt,
        scheduledJudgementAt: market.scheduledJudgementAt,
        judgementTimeZone: market.judgementTimeZone,
      };
      const parsed = entry.safeParse(body);
      expect(parsed.error?.issues, market.slug).toBeUndefined();
      expect(parsed.data, market.slug).toEqual(body);
      // The service's own refusal ('no fallback source'): a switch condition needs a fallback.
      expect(market.fallbackCondition !== '', market.slug).toBe(market.fallbackSources.length > 0);
    }
  });

  it('cites every source by a name and an https address', () => {
    for (const market of SEED_MARKETS) {
      for (const source of [market.primarySource, ...market.fallbackSources]) {
        expect(source.name.trim(), market.slug).not.toBe('');
        expect(new URL(source.url).protocol, `${market.slug} ${source.url}`).toBe('https:');
      }
    }
  });

  it('gives a fallback only where the rule names one, in priority order (#172 item 9)', () => {
    const fallbacks = Object.fromEntries(
      SEED_MARKETS.filter((market) => market.fallbackSources.length > 0).map((market) => [
        market.slug,
        market.fallbackSources.map((source) => source.name),
      ]),
    );
    expect(fallbacks).toEqual({
      // The close when the market's own does not show it.
      'krw-usd-yearend-2026-above-1400': ['서울외국환중개 환율 고시'],
      // The daily totals when the monthly data is not out by 11월 15일.
      'seoul-october-2026-rain-above-50mm': ['기상자료개방포털 일자료'],
      // Three newsrooms that count alike: one primary, the other two after it in order.
      'korea-telco-6g-trial-2026': ['KT 보도자료', 'LG유플러스 뉴스룸'],
      // ADR-0209: each where its 1차 출처 can miss the deciding figure or page.
      'bok-january-rate-hike-2027': [
        '한국은행 기준금리 추이',
        '한국은행 경제통계시스템(ECOS) 한국은행 기준금리',
      ],
      'cpi-december-above-2-7pct-2026': [
        '국가데이터처 소비자물가지수 누리집',
        '국가통계포털(KOSIS)',
      ],
      'kospi-yearend-above-5500-2026': ['한국은행 경제통계시스템(ECOS) 주식시장(일)'],
      'exports-january-above-120b-usd-2027': [
        '대한민국 정책브리핑 보도자료',
        '관세청 수출입무역통계',
      ],
      'jobs-january-gain-150k-2027': ['국가통계포털(KOSIS)'],
      'molit-weekly-apartment-stats-change-2027': [
        '국토교통부 참고·설명자료',
        '대한민국 정책브리핑 보도자료',
      ],
      'dosi-jeongbi-act-plenary-2026': ['국회 의안정보시스템 본회의 처리의안'],
      'retirement-age-65-bill-plenary-feb-2027': ['국회 의안정보시스템 본회의 처리의안'],
      'public-institution-relocation-plan-2026': [
        '국토교통부 참고·설명자료',
        '대한민국 정책브리핑 보도자료',
        '지방시대위원회 보도자료',
      ],
      'korea-china-fta-services-initialing-mar-2027': ['대한민국 정책브리핑 보도자료'],
      'rok-us-scm-held-by-jan-2027': [
        '대한민국 정책브리핑 보도자료',
        '국방부 공동성명 게시판(한미안보협의회의 공동성명 전문)',
      ],
      'oscar-99-jeon-doyeon-actress-nomination-2027': [
        '아카데미(AMPAS) 보도자료실(Academy Press Office)',
        '연합뉴스 연예 기사 목록',
      ],
      'korea-box-office-admissions-120m-2026': [
        '영화진흥위원회 통합전산망(KOBIS) 월별 총 관객수 및 매출액',
      ],
      'mbc-drama-awards-daesang-iu-2026': ['MBC 뉴스 홈페이지', '연합뉴스 연예 기사 목록'],
      'kbs-drama-awards-daesang-namgoong-min-2026': [
        '연합뉴스 연예 기사 목록',
        'iMBC 연예(MBC 자회사 iMBC의 연예 뉴스)',
      ],
      'golden-disc-41-digital-daesang-ive-2027': ['일간스포츠 홈페이지', '연합뉴스 연예 기사 목록'],
      'ncsoft-astraea-oratio-korea-launch-2027': ['엔씨(NC) 뉴스룸 보도자료'],
      'semiconductor-exports-december-720-2026': ['대한민국 정책브리핑 보도자료 게시판'],
      'sk-hynix-q4-operating-margin-83pct-2026': [
        'SK하이닉스 영문 뉴스룸 IR 게시판(Earnings Release)',
      ],
      'msit-5g-average-download-1000mbps-2026': ['대한민국 정책브리핑 보도자료 게시판'],
      'galaxy-s27-unpacked-by-january-2027': ['삼성전자 글로벌 뉴스룸'],
      'sovereign-ai-upstage-final-two-2027': ['대한민국 정책브리핑 보도자료 게시판'],
      'ai-basic-act-grace-period-extension-2027': ['대한민국 정책브리핑 보도자료 게시판'],
      'seoul-white-christmas-2026': ['기상청 기상자료개방포털 종관기상관측(ASOS) 일자료'],
      'typhoon-33-by-end-of-2026': ['기상청 날씨누리 태풍 발생 통계'],
      'seoul-december-below-minus-10-2026': ['기상청 기상자료개방포털 종관기상관측(ASOS) 일자료'],
      'han-river-freeze-by-jan-20-2027': ['기상청 지방청 보도자료(수도권기상청)'],
      'seoul-fine-dust-emergency-by-jan-2027': ['기후에너지환경부 보도자료'],
      'korea-winter-mean-temp-above-2c-2027': ['기상청 기상자료개방포털 기온분석(전국, 계절)'],
      'booker-intl-korean-longlist-2027': [
        'Publishers Weekly 시상 소식(Awards & Prizes) 페이지',
        'Kirkus Reviews 뉴스(News & Features) 페이지',
      ],
      'kopis-ticket-bookings-up-2026': [
        '예술경영지원센터 동향/분석자료 게시판',
        '공연예술통합전산망(KOPIS) 발간자료 게시판',
      ],
      'rice-per-capita-below-53kg-2026': ['국가통계포털(KOSIS) 1인당 연간 양곡소비량 통계표'],
    });
    const telco = SEED_MARKETS.find((market) => market.slug === 'korea-telco-6g-trial-2026')!;
    expect(telco.primarySource.name).toBe('SK텔레콤 뉴스룸');
  });

  it('sets the long-delay deadline by how the source publishes: 14 or 30 days', () => {
    for (const { slug, longDelayDays } of SEED_MARKETS) {
      expect([14, 30], slug).toContain(longDelayDays);
    }
  });
});

/**
 * Each seed market's 발표 예정 and 예정 판정 (UTC; KST in seed-markets.ts), as verified with each
 * publisher on 2026-10-31 (ADR-0098). Null is '없음': the source has no scheduled release. Kept in
 * step with the copy by hand, as EXPECTED_CLOSE_AT is (seed.test.ts): a change is a copy change
 * for the owner to review (Q-M3-4), never a guess.
 */
const EXPECTED_TIMES: Record<string, { announcement: string | null; judgement: string }> = {
  'bok-october-rate-cut-2026': {
    announcement: '2026-10-22T01:30:00Z',
    judgement: '2026-11-02T01:00:00Z',
  },
  'cpi-september-2026-above-2pct': {
    announcement: '2026-10-01T23:00:00Z',
    judgement: '2026-10-02T01:00:00Z',
  },
  'krw-usd-yearend-2026-above-1400': {
    announcement: '2026-12-30T06:30:00Z',
    judgement: '2026-12-31T01:00:00Z',
  },
  'seoul-apartment-price-november-2026-up': {
    announcement: '2026-12-14T15:00:00Z',
    judgement: '2026-12-16T01:00:00Z',
  },
  'unemployment-october-2026-below-3pct': {
    announcement: '2026-11-10T23:00:00Z',
    judgement: '2026-11-11T01:00:00Z',
  },
  'seoul-first-snow-before-nov-20-2026': { announcement: null, judgement: '2026-11-20T01:00:00Z' },
  'seoul-october-2026-rain-above-50mm': { announcement: null, judgement: '2026-11-02T01:00:00Z' },
  'seoul-november-2026-below-minus-5': { announcement: null, judgement: '2026-12-01T01:00:00Z' },
  'korea-telco-6g-trial-2026': { announcement: null, judgement: '2027-01-04T01:00:00Z' },
  'samsung-trifold-korea-launch-2026': { announcement: null, judgement: '2027-01-04T01:00:00Z' },
  'november-2026-korean-film-3m-in-2-weeks': {
    announcement: null,
    judgement: '2026-12-14T01:00:00Z',
  },
  'melon-last-week-2026-domestic-no1': { announcement: null, judgement: '2026-12-29T01:00:00Z' },
  'national-museum-2026-visitors-above-4m': {
    announcement: null,
    judgement: '2027-01-04T01:00:00Z',
  },
  'korea-new-books-2026-more-than-2025': {
    announcement: null,
    judgement: '2027-06-01T01:00:00Z',
  },
  // ADR-0209, verified with each publisher on 2026-12-04.
  'bok-january-rate-hike-2027': {
    announcement: '2027-01-13T15:00:00Z',
    judgement: '2027-01-18T01:00:00Z',
  },
  'cpi-december-above-2-7pct-2026': {
    announcement: '2026-12-30T23:00:00Z',
    judgement: '2027-01-04T01:00:00Z',
  },
  'kospi-yearend-above-5500-2026': {
    announcement: '2026-12-30T06:30:00Z',
    judgement: '2026-12-31T01:00:00Z',
  },
  'exports-january-above-120b-usd-2027': {
    announcement: null,
    judgement: '2027-02-02T01:00:00Z',
  },
  'jobs-january-gain-150k-2027': {
    announcement: null,
    judgement: '2027-02-15T01:00:00Z',
  },
  'molit-weekly-apartment-stats-change-2027': {
    announcement: null,
    judgement: '2027-03-02T01:00:00Z',
  },
  'dosi-jeongbi-act-plenary-2026': {
    announcement: null,
    judgement: '2027-01-04T01:00:00Z',
  },
  'retirement-age-65-bill-plenary-feb-2027': {
    announcement: null,
    judgement: '2027-03-02T01:00:00Z',
  },
  'gallup-president-approval-40pct-jan-2027': {
    announcement: null,
    judgement: '2027-01-18T01:00:00Z',
  },
  'public-institution-relocation-plan-2026': {
    announcement: null,
    judgement: '2027-01-04T01:00:00Z',
  },
  'korea-china-fta-services-initialing-mar-2027': {
    announcement: null,
    judgement: '2027-04-01T01:00:00Z',
  },
  'rok-us-scm-held-by-jan-2027': {
    announcement: null,
    judgement: '2027-02-01T01:00:00Z',
  },
  'oscar-99-jeon-doyeon-actress-nomination-2027': {
    announcement: '2027-01-20T15:00:00Z',
    judgement: '2027-01-26T01:00:00Z',
  },
  'korea-box-office-admissions-120m-2026': {
    announcement: null,
    judgement: '2027-01-04T01:00:00Z',
  },
  'mbc-drama-awards-daesang-iu-2026': {
    announcement: '2026-12-29T15:00:00Z',
    judgement: '2027-01-05T01:00:00Z',
  },
  'kbs-drama-awards-daesang-namgoong-min-2026': {
    announcement: '2026-12-30T15:00:00Z',
    judgement: '2027-01-05T01:00:00Z',
  },
  'golden-disc-41-digital-daesang-ive-2027': {
    announcement: '2027-01-09T11:00:00Z',
    judgement: '2027-01-11T01:00:00Z',
  },
  'ncsoft-astraea-oratio-korea-launch-2027': {
    announcement: null,
    judgement: '2027-04-01T01:00:00Z',
  },
  'semiconductor-exports-december-720-2026': {
    announcement: '2026-12-31T15:00:00Z',
    judgement: '2027-01-05T01:00:00Z',
  },
  'sk-hynix-q4-operating-margin-83pct-2026': {
    announcement: null,
    judgement: '2027-01-29T01:00:00Z',
  },
  'msit-5g-average-download-1000mbps-2026': {
    announcement: null,
    judgement: '2027-01-04T01:00:00Z',
  },
  'galaxy-s27-unpacked-by-january-2027': {
    announcement: null,
    judgement: '2027-02-01T01:00:00Z',
  },
  'sovereign-ai-upstage-final-two-2027': {
    announcement: null,
    judgement: '2027-04-01T01:00:00Z',
  },
  'ai-basic-act-grace-period-extension-2027': {
    announcement: null,
    judgement: '2027-01-25T01:00:00Z',
  },
  'seoul-white-christmas-2026': {
    announcement: null,
    judgement: '2026-12-28T01:00:00Z',
  },
  'typhoon-33-by-end-of-2026': {
    announcement: null,
    judgement: '2027-01-04T01:00:00Z',
  },
  'seoul-december-below-minus-10-2026': {
    announcement: null,
    judgement: '2027-01-04T01:00:00Z',
  },
  'han-river-freeze-by-jan-20-2027': {
    announcement: null,
    judgement: '2027-01-21T01:00:00Z',
  },
  'seoul-fine-dust-emergency-by-jan-2027': {
    announcement: null,
    judgement: '2027-02-01T01:00:00Z',
  },
  'korea-winter-mean-temp-above-2c-2027': {
    announcement: null,
    judgement: '2027-03-08T01:00:00Z',
  },
  'k-food-exports-11bn-usd-2026': {
    announcement: null,
    judgement: '2027-01-04T01:00:00Z',
  },
  'booker-intl-korean-longlist-2027': {
    announcement: '2027-03-15T15:00:00Z',
    judgement: '2027-03-18T01:00:00Z',
  },
  'kopis-ticket-bookings-up-2026': {
    announcement: null,
    judgement: '2027-03-12T01:00:00Z',
  },
  'rice-per-capita-below-53kg-2026': {
    announcement: null,
    judgement: '2027-02-01T01:00:00Z',
  },
  'michelin-seoul-busan-50-stars-2027': {
    announcement: null,
    judgement: '2027-04-01T01:00:00Z',
  },
};

/** Korea's offset, +09:00 all year (no daylight saving). */
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

describe('seed market times (#22, ADR-0098)', () => {
  it("gives each market its publisher's scheduled release or '없음', and its judgement", () => {
    expect(
      Object.fromEntries(
        SEED_MARKETS.map((market) => [
          market.slug,
          { announcement: market.scheduledAnnouncementAt, judgement: market.scheduledJudgementAt },
        ]),
      ),
    ).toEqual(EXPECTED_TIMES);
    // '없음' where the publisher has no calendar: observations, ad-hoc announcements, data with no
    // stated time (#172 item 13). 36 before ADR-0231 left out the six 스포츠 markets, one of them
    // without a release (KBO's FA signings).
    expect(SEED_MARKETS.filter((market) => market.scheduledAnnouncementAt === null)).toHaveLength(
      35,
    );
  });

  it('breaks no time rule at the proposed gap, whenever the seed runs (#172 items 12-13, A1)', () => {
    // Scheduled open < close <= scheduled judgement, 사건 기한 <= scheduled judgement, and the close
    // at least 60 minutes before a release: what the database CHECKs (all but the lead) and the
    // open-items check hold the seed to.
    for (const now of RUN_CLOCKS) {
      for (const market of SEED_MARKETS) {
        expect(
          timeRuleViolations(openItemsOf(market, now, PROPOSED_GAP_MINUTES), PROPOSED_GAP_MINUTES),
          `${market.slug} at ${now.toISOString()}`,
        ).toEqual([]);
      }
    }
  });

  it('holds back only the markets with a release while the gap is undecided', () => {
    // Until the owner enters `market.lead_close_gap`, a market with a scheduled release cannot
    // open (its 선행 마감 cannot be judged); a '없음' market is not held (ADR-0098).
    const now = RUN_CLOCKS[1]!;
    for (const market of SEED_MARKETS) {
      const held = market.scheduledAnnouncementAt !== null;
      expect(timeRuleViolations(openItemsOf(market, now, null), null), market.slug).toEqual(
        held
          ? [
              {
                rule: 'leadClose',
                fields: ['closeAt', 'scheduledAnnouncementAt'],
                reason: LEAD_CLOSE_GAP_UNDECIDED,
              },
            ]
          : [],
      );
      expect(missingOpenItems(openItemsOf(market, now, null)), market.slug).toEqual(
        held ? ['leadClose', 'liquidity'] : ['liquidity'],
      );
    }
  });

  it("judges at 10:00 KST on a weekday after 사건 기한 and the release, in the seed's zone", () => {
    // The seed's rule (ADR-0098 구현의 선택); the public holidays it skips are in each comment.
    for (const market of SEED_MARKETS) {
      const judgement = Date.parse(market.scheduledJudgementAt);
      const kst = new Date(judgement + KST_OFFSET_MS);
      expect(
        [kst.getUTCHours(), kst.getUTCMinutes(), kst.getUTCSeconds(), kst.getUTCMilliseconds()],
        market.slug,
      ).toEqual([10, 0, 0, 0]);
      expect([1, 2, 3, 4, 5], market.slug).toContain(kst.getUTCDay());
      expect(judgement, market.slug).toBeGreaterThan(Date.parse(market.eventDeadline));
      if (market.scheduledAnnouncementAt !== null) {
        expect(judgement, market.slug).toBeGreaterThan(Date.parse(market.scheduledAnnouncementAt));
      }
      expect(market.judgementTimeZone, market.slug).toBe(DEFAULT_JUDGEMENT_TIME_ZONE);
    }
  });

  it("opens at the run's clock floored to the minute, or the minute before a close it reached", () => {
    const open = (closeAt: string, now: string) =>
      seedScheduledOpenAt(new Date(closeAt), new Date(now)).toISOString();
    // Passed already, so it opens as soon as it is approved (ADR-0093 decision 2 #172 item 6; #21).
    expect(open('2026-12-31T14:59:59Z', '2026-10-31T13:00:30.500Z')).toBe(
      '2026-10-31T13:00:00.000Z',
    );
    // A run two minutes before the close's own minute still gets its clock…
    expect(open('2026-10-31T14:59:59Z', '2026-10-31T14:57:59.999Z')).toBe(
      '2026-10-31T14:57:00.000Z',
    );
    // …and a run in that minute, or past the close (a stale seed), the minute before the close.
    expect(open('2026-10-31T14:59:59Z', '2026-10-31T14:59:00.000Z')).toBe(
      '2026-10-31T14:58:00.000Z',
    );
    expect(open('2026-09-30T14:59:59Z', '2026-10-31T13:00:30.500Z')).toBe(
      '2026-09-30T14:58:00.000Z',
    );
    const firstSnow = SEED_MARKETS.find(
      (seed) => seed.slug === 'seoul-first-snow-before-nov-20-2026',
    )!;
    expect(open(firstSnow.closeAt, '2026-12-01T00:00:00Z')).toBe('2026-11-19T14:58:00.000Z');
    // Whenever the seed runs, each one is a whole minute, has passed, and is before the close.
    for (const now of RUN_CLOCKS) {
      for (const market of SEED_MARKETS) {
        const opens = seedScheduledOpenAt(new Date(market.closeAt), now);
        const label = `${market.slug} at ${now.toISOString()}`;
        expect(opens.getTime() % 60_000, label).toBe(0);
        expect(opens.getTime(), label).toBeLessThanOrEqual(now.getTime());
        expect(minuteOf(opens.toISOString()), label).toBeLessThan(minuteOf(market.closeAt));
      }
    }
  });
});

describe("seed markets in N07 §2.1's five categories (#408, ADR-0231)", () => {
  /** ADR-0209's six 스포츠 markets, left out since M15-D1. */
  const SPORTS = [
    'korea-men-basketball-world-cup-qualify-2027',
    'kbl-seoul-samsung-sole-first-jan-31-2027',
    'vleague-women-gs-caltex-first-after-round-3-2027',
    'acl-elite-jeonbuk-round-of-16-2027',
    'acl-two-fc-seoul-quarter-final-2027',
    'kbo-2027-fa-all-22-signed-by-jan-31-2027',
  ];

  it('files each under one of the five, by the legacy sub-category it was written under', () => {
    const count = (category: string) =>
      SEED_MARKETS.filter((market) => market.category === category).length;
    expect(Object.fromEntries(CATEGORY_SLUGS.map((slug) => [slug, count(slug)]))).toEqual({
      politics: 6,
      economy: 11,
      society: 9,
      tech: 9,
      culture: 14,
    });
  });

  it('tags every 사회·교육 market 날씨, first, and no other one: the weather markets (인수 조건 2)', () => {
    for (const market of SEED_MARKETS) {
      expect(market.tags.includes('날씨'), market.slug).toBe(market.category === 'society');
      if (market.category === 'society') expect(market.tags[0], market.slug).toBe('날씨');
    }
  });

  it('lists no sports market (M15-D1)', () => {
    const slugs = new Set(SEED_MARKETS.map((market) => market.slug));
    for (const slug of SPORTS) expect(slugs.has(slug), slug).toBe(false);
  });
});

describe('seed market tags (#17, ADR-0093 decision 2 #172 item 2)', () => {
  it('gives every market 1..5 tags the API would take, none twice', () => {
    for (const { slug, tags } of SEED_MARKETS) {
      expect(tags.length, slug).toBeGreaterThanOrEqual(MARKET_TAGS_MIN);
      expect(tags.length, slug).toBeLessThanOrEqual(MARKET_TAGS_MAX);
      // The admin entry's own schema: the length, the charset and no two the same tag, case
      // ignored. Its output is the literal itself — already normalised, so the spelling written
      // here is the one stored when the seed makes the tag (seed.ts refuses anything else).
      const parsed = marketTagsSchema.safeParse(tags);
      expect(parsed.error?.issues, slug).toBeUndefined();
      expect(parsed.data, slug).toEqual(tags);
      expect(new Set(tags.map(tagKey)).size, slug).toBe(tags.length);
    }
  });

  it('spells a tag the same in every market it is on, and shares the common ones', () => {
    // One tag per key, shown with the spelling it was first made with: a second spelling in a
    // later market would never be seen, so the copy here must not disagree with itself.
    const spellings = new Map<string, Set<string>>();
    for (const { tags } of SEED_MARKETS) {
      for (const name of tags) {
        spellings.set(tagKey(name), (spellings.get(tagKey(name)) ?? new Set()).add(name));
      }
    }
    for (const [key, names] of spellings) expect([...names], key).toHaveLength(1);
    // Shared across markets where the subject is: one tag, each of its markets.
    const marketsOf = (name: string) =>
      SEED_MARKETS.filter((market) => market.tags.includes(name)).length;
    expect(marketsOf('서울')).toBeGreaterThanOrEqual(2);
    expect(marketsOf('기상청')).toBeGreaterThanOrEqual(2);
    expect(marketsOf('통계청')).toBeGreaterThanOrEqual(2);
    // And the most a market takes, so the seed exercises the CHECK's upper end.
    expect(SEED_MARKETS.some((market) => market.tags.length === MARKET_TAGS_MAX)).toBe(true);
  });
});

const KRW_USD = 'krw-usd-yearend-2026-above-1400';

/**
 * The won amounts a question is about, each for the one market and field that states it: the
 * KRW/USD close is that market's subject, not a price for Coin, which is what paid purchase's
 * won-price word looks for (N06: no price table). A won amount anywhere else fails — in a source
 * too, which lists none.
 */
const WON_AMOUNTS: readonly { slug: string; field: TextField; amount: string }[] = [
  { slug: KRW_USD, field: 'title', amount: '1,400원' },
  { slug: KRW_USD, field: 'yesCondition', amount: '1,400.0원' },
  { slug: KRW_USD, field: 'noCondition', amount: '1,399.9원' },
];

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Where a market's field states one of its listed won amounts, as [start, end). */
function wonAmountSpans(market: ScreenCopy, field: TextField): [number, number][] {
  return WON_AMOUNTS.filter((entry) => entry.slug === market.slug && entry.field === field).flatMap(
    ({ amount }) =>
      [
        ...market[field].matchAll(
          // The whole amount: not the tail of '11,400원'.
          new RegExp(`(?<![\\d.,])${escapeRegExp(amount)}`, 'g'),
        ),
      ].map((m): [number, number] => [m.index, m.index + m[0].length]),
  );
}

/** What a market's field names of the excluded features, past its listed won amounts. */
function excludedIn(market: ScreenCopy, field: ScreenField): ExcludedTextHit[] {
  if (field === 'primarySource' || field === 'fallbackSources') {
    // Each name and address alone, as the detail shows them; no amount is listed for one.
    return screenTexts(market, field).flatMap((text) => findExcludedText(text));
  }
  const spans = wonAmountSpans(market, field);
  return findExcludedText(market[field]).filter(
    (hit) =>
      !(
        hit.feature === 'paid-purchase' &&
        spans.some(([start, end]) => start <= hit.index && hit.index + hit.match.length <= end)
      ),
  );
}

describe('seed market copy and the excluded features (#113)', () => {
  // ADR-0052 left this check to #113: the seed's text is screen text once a market opens.
  it('names nothing the plan leaves out', () => {
    const hits = SEED_MARKETS.flatMap((market) =>
      SCREEN_FIELDS.flatMap((field) =>
        excludedIn(market, field).map(
          (hit) => `${market.slug} ${field}: ${hit.feature} '${hit.match}'`,
        ),
      ),
    );
    expect(hits).toEqual([]);
  });

  it('names nothing the plan leaves out in a tag either (#17)', () => {
    // The detail shows each tag as a link of its own, so each is checked alone; no won amount
    // is listed for a tag.
    const hits = SEED_MARKETS.flatMap((market) =>
      market.tags.flatMap((name) =>
        findExcludedText(name).map(
          (hit) => `${market.slug} tag '${name}': ${hit.feature} '${hit.match}'`,
        ),
      ),
    );
    expect(hits).toEqual([]);
    // The check reads a tag: a paid-purchase word as a tag fails.
    expect(findExcludedText('충전').map((hit) => hit.feature)).toContain('paid-purchase');
  });

  it('needs every listed won amount: each still clears a hit where it is listed', () => {
    for (const entry of WON_AMOUNTS) {
      const market = SEED_MARKETS.find((m) => m.slug === entry.slug);
      expect(market, entry.slug).toBeDefined();
      const spans = wonAmountSpans(market!, entry.field).filter(
        ([start, end]) => market![entry.field].slice(start, end) === entry.amount,
      );
      expect(spans.length, `${entry.slug} ${entry.field} ${entry.amount}`).toBeGreaterThan(0);
      const cleared = findExcludedText(market![entry.field]).filter((hit) =>
        spans.some(([start, end]) => start <= hit.index && hit.index + hit.match.length <= end),
      );
      expect(cleared.map((hit) => hit.feature)).toContain('paid-purchase');
    }
  });

  it('lets the listed won amounts through, and no other won amount or paid-purchase word', () => {
    const krwUsd = SEED_MARKETS.find((market) => market.slug === KRW_USD)!;
    const other = SEED_MARKETS.find((market) => market.slug !== KRW_USD)!;
    const matches = (market: ScreenCopy, field: ScreenField) =>
      excludedIn(market, field).map((hit) => hit.match);
    // A Coin price, in another market or in the KRW/USD market's other fields.
    expect(matches({ ...other, description: 'Coin 가격은 1,000원입니다.' }, 'description')).toEqual(
      ['0원'],
    );
    expect(
      matches({ ...krwUsd, description: 'Coin 가격은 1,000원입니다.' }, 'description'),
    ).toEqual(['0원']);
    // The listed amount does not travel to another market or field, a source included.
    expect(matches({ ...other, title: krwUsd.title }, 'title')).toEqual(['0원']);
    expect(matches({ ...krwUsd, delayHandling: krwUsd.title }, 'delayHandling')).toEqual(['0원']);
    expect(matches({ ...krwUsd, noCondition: krwUsd.yesCondition }, 'noCondition')).toEqual([
      '0원',
    ]);
    expect(
      matches({ ...krwUsd, primarySource: { name: krwUsd.title, url: '' } }, 'primarySource'),
    ).toEqual(['0원']);
    expect(
      matches(
        { ...krwUsd, fallbackSources: [{ name: '환율 고시', url: 'https://example.com/충전' }] },
        'fallbackSources',
      ),
    ).toEqual(['충전']);
    // In its own field, only the listed amount: a second amount there fails, and so do the
    // paid-purchase words and the won sign.
    expect(
      matches(
        { ...krwUsd, title: `${krwUsd.title} Coin은 1,000원에 충전합니다. ₩100 할인` },
        'title',
      ),
    ).toEqual(['충전', '할인', '0원', '₩']);
    expect(matches({ ...krwUsd, title: '환율 종가가 11,400원 이상일까?' }, 'title')).toEqual([
      '0원',
    ]);
  });
});
