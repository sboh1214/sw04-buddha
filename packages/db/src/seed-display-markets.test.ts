import { isDeepStrictEqual } from 'node:util';
import {
  CATEGORY_SLUGS,
  DEFAULT_JUDGEMENT_TIME_ZONE,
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
  SEED_DISPLAY_MARKETS,
  SEED_DISPLAY_MIN_LEAD_MS,
  SEED_DISPLAY_VISIBLE_UNTIL,
  seedDisplayInsertable,
} from './seed-display-markets.js';
import { SEED_MARKETS, SEED_RULE_NO_DELAY_NO, type SeedMarket } from './seed-markets.js';

/**
 * The seed's 개장 예정 list (ADR-0210, the markets of ADR-0211) held to SEED_MARKETS' copy rules
 * (seed-markets.test.ts): each check is a function over a list, run on SEED_DISPLAY_MARKETS and on a
 * sample made from a SEED_MARKETS entry, so a check that never finds anything is caught here too.
 * The count per leaf is the owner's (more than 10 in each of the 30 sub-categories, still public on
 * 2026-12-31); the times are checked by rule, not pinned by hand (owner point, ADR-0210).
 */

/** No list entry closes before 2026-12-20 00:00 KST (owner answer 2026-12-05, ADR-0210). */
const EARLIEST_CLOSE = '2026-12-19T15:00:00Z';

/** The proposed 선행 마감 gap (ADR-0093 result 3: 1시간), in minutes. */
const PROPOSED_GAP_MINUTES = 60;

/** Korea's offset, +09:00 all year (no daylight saving). */
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** As seed-markets.test.ts: a late or missing publication turned into a NO (N03 §4). */
const PUBLICATION_MISSING_NO = [
  /(발표|공표|공개|고시)[가이]? 없으면[^.]*(NO|'아니오')/,
  /(발표|공표|공개|고시)되지 않으면[^.]*(NO|'아니오')/,
  /그마저 없으면/,
];

/** As seed-markets.test.ts: a VOID market is paid by the 50/50 rule, never refunded (N03 §6). */
const REFUND_WORDING = /환불|원금|돌려(드리|받|줍)/;

/** Every text a market's screen shows, with the field it is in (seed-markets.test.ts). */
function screenTexts(market: SeedMarket): { field: string; text: string }[] {
  return [
    { field: 'title', text: market.title },
    { field: 'description', text: market.description },
    { field: 'yesCondition', text: market.yesCondition },
    { field: 'noCondition', text: market.noCondition },
    ...[market.primarySource, ...market.fallbackSources].flatMap((source) => [
      { field: 'source', text: source.name },
      { field: 'source', text: source.url },
    ]),
    { field: 'fallbackCondition', text: market.fallbackCondition },
    { field: 'delayHandling', text: market.delayHandling },
  ];
}

/** A display market as the open-items check reads it once seeded: no scheduled open, no setting. */
function openItemsOf(market: SeedMarket, leadCloseGapMinutes: number | null) {
  return {
    ...market,
    fallbackSources: [...market.fallbackSources],
    scheduledOpenAt: null,
    // Seed data: the open items as they stood before #400 (M15-D40), as the seed writes it.
    legacyOpenItems: true,
    categorySelectable: true,
    tagCount: market.tags.length,
    leadCloseGapMinutes,
    priceProtectionTicks: 5,
    liquidityVersion: null,
    // Seed data names no 담당 관리자 (#401): its approval names the approving admin (M15-D40).
    assignedAdminId: null,
  };
}

/** The seed's five categories (ADR-0231): every entry is filed under one, none a sub-category. */
const FIVE = new Set<string>(CATEGORY_SLUGS);

/** Whether `url` is an https address. */
function isHttps(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}
const SEED_SLUGS = new Set(SEED_MARKETS.map((market) => market.slug));
/** Each tag key's spelling in SEED_MARKETS: a tag the display list shares must be spelled so. */
const SEED_SPELLINGS = new Map(SEED_MARKETS.flatMap((m) => m.tags.map((t) => [tagKey(t), t])));

/** What `list` breaks of the copy rules, one line per problem; empty when it keeps them all. */
function copyProblems(list: readonly SeedMarket[]): string[] {
  const problems: string[] = [];
  const fail = (slug: string, what: string) => problems.push(`${slug}: ${what}`);
  const slugs = list.map((market) => market.slug);
  for (const slug of slugs.filter((slug, index) => slugs.indexOf(slug) !== index)) {
    fail(slug, 'slug repeated');
  }
  const spellings = new Map(SEED_SPELLINGS);
  const entry = createMarketBodySchema.omit({ categoryId: true, expectedAccountId: true });
  for (const market of list) {
    const { slug } = market;
    if (!MARKET_SLUG_PATTERN.test(slug)) fail(slug, 'slug pattern');
    if (SEED_SLUGS.has(slug)) fail(slug, 'slug of a SEED_MARKETS entry');
    if (!FIVE.has(market.category))
      fail(slug, `category ${market.category} is not one of the five`);
    // 날씨 is a tag under 사회·교육 (M15-D1, ADR-0231): its markets, first of their tags, alone.
    if ((market.category === 'society') !== market.tags.includes('날씨')) {
      fail(slug, '날씨 tag and 사회·교육 apart');
    } else if (market.category === 'society' && market.tags[0] !== '날씨') {
      fail(slug, '날씨 not its first tag');
    }
    // 지연·취소·무효 처리 (#23, N03 §4·§6).
    if (!market.delayHandling.includes(SEED_RULE_NO_DELAY_NO)) fail(slug, 'no delay clause');
    if (!market.delayHandling.includes('무효(VOID)')) fail(slug, 'no VOID criteria');
    for (const { field, text } of screenTexts(market)) {
      if (PUBLICATION_MISSING_NO.some((pattern) => pattern.test(text))) {
        fail(slug, `${field} answers NO for a late source`);
      }
      if (REFUND_WORDING.test(text)) fail(slug, `${field} promises a refund`);
      // The excluded features (#113): no won amount is allowed here (seed-markets.test.ts lists
      // the one market whose subject is one).
      for (const hit of findExcludedText(text)) {
        fail(slug, `${field}: ${hit.feature} '${hit.match}'`);
      }
    }
    // The NO side against 사건 기한 (N03 §2, #172 item 8).
    if (!/NO(입니다|로 판정합니다)/.test(market.noCondition)) fail(slug, 'no NO side');
    if (!market.noCondition.includes('사건 기한')) fail(slug, 'NO side without 사건 기한');
    // The admin entry's own schema, as written (seed-markets.test.ts).
    const body = {
      slug,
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
      scheduledAnnouncementAt: market.scheduledAnnouncementAt,
      scheduledJudgementAt: market.scheduledJudgementAt,
      judgementTimeZone: market.judgementTimeZone,
    };
    const parsed = entry.safeParse(body);
    if (!parsed.success) fail(slug, `entry refuses it: ${parsed.error.message}`);
    else if (!isDeepStrictEqual(parsed.data, body)) fail(slug, 'not as stored');
    if ((market.fallbackCondition !== '') !== market.fallbackSources.length > 0) {
      fail(slug, 'switch condition without a fallback, or the reverse');
    }
    for (const source of [market.primarySource, ...market.fallbackSources]) {
      if (source.name.trim() === '') fail(slug, 'source without a name');
      if (!isHttps(source.url)) fail(slug, `source ${source.url} is not https`);
    }
    if (![14, 30].includes(market.longDelayDays)) fail(slug, 'long delay not 14 or 30 days');
    // Tags (#17): the API's names as written, spelled as every other seed market spells them.
    const tags = marketTagsSchema.safeParse(market.tags);
    if (
      !tags.success ||
      market.tags.length < MARKET_TAGS_MIN ||
      market.tags.length > MARKET_TAGS_MAX ||
      tags.data.some((name, index) => name !== market.tags[index])
    ) {
      fail(slug, 'tags the API would not take as written');
    }
    for (const name of market.tags) {
      for (const hit of findExcludedText(name)) fail(slug, `tag '${name}': ${hit.feature}`);
      const spelled = spellings.get(tagKey(name));
      if (spelled !== undefined && spelled !== name)
        fail(slug, `tag '${name}' spelled '${spelled}'`);
      spellings.set(tagKey(name), name);
    }
    // The times, by rule: close ≤ judgement, 사건 기한 ≤ judgement and the close at least the gap
    // before a release; the judgement 10:00 KST on a weekday after 사건 기한 and the release.
    const times = openItemsOf(market, PROPOSED_GAP_MINUTES);
    if (timeRuleViolations(times, PROPOSED_GAP_MINUTES).length > 0) {
      fail(slug, 'breaks a time rule at the proposed gap');
    }
    const judgement = Date.parse(market.scheduledJudgementAt);
    const kst = new Date(judgement + KST_OFFSET_MS);
    if (kst.getUTCHours() !== 10 || kst.getUTCMinutes() !== 0 || kst.getUTCSeconds() !== 0) {
      fail(slug, 'judgement not at 10:00 KST');
    }
    if (kst.getUTCDay() === 0 || kst.getUTCDay() === 6) fail(slug, 'judgement on a weekend');
    if (judgement <= Date.parse(market.eventDeadline)) fail(slug, 'judgement not after 사건 기한');
    if (
      market.scheduledAnnouncementAt !== null &&
      judgement <= Date.parse(market.scheduledAnnouncementAt)
    ) {
      fail(slug, 'judgement not after the release');
    }
    if (market.judgementTimeZone !== DEFAULT_JUDGEMENT_TIME_ZONE) fail(slug, 'judgement zone');
    if (Date.parse(market.closeAt) < Date.parse(EARLIEST_CLOSE)) {
      fail(slug, `closes before ${EARLIEST_CLOSE}`);
    }
    // Seeded with no scheduled open and no liquidity setting (ADR-0210): what keeps it from
    // opening. The open-items check finds the liquidity alone missing at the proposed gap — the
    // scheduled open is a draft's choice since #404 (ADR-0226; M15-D11), the approval's to pick.
    const missing = missingOpenItems(openItemsOf(market, PROPOSED_GAP_MINUTES));
    if (JSON.stringify(missing) !== JSON.stringify(['liquidity'])) {
      fail(slug, `open items missing: ${missing.join(', ')}`);
    }
  }
  return problems;
}

/**
 * A SEED_MARKETS entry as a display market would be: a slug of its own. Its copy keeps every rule
 * (seed-markets.test.ts checks it), so `copyProblems` must find nothing in it.
 */
const SAMPLE: SeedMarket = {
  ...SEED_MARKETS.find((market) => market.slug === 'korea-winter-mean-temp-above-2c-2027')!,
  slug: 'display-sample-korea-winter-mean-temp-2027',
};

describe('seed 개장 예정 list copy (ADR-0210)', () => {
  it('keeps every copy rule of the seed markets', () => {
    expect(copyProblems(SEED_DISPLAY_MARKETS)).toEqual([]);
  });

  it('reads each rule: a sample keeps them all, and each break is found', () => {
    expect(Date.parse(SAMPLE.closeAt)).toBeGreaterThanOrEqual(Date.parse(EARLIEST_CLOSE));
    expect(copyProblems([SAMPLE])).toEqual([]);
    const broken = (patch: Partial<SeedMarket>) => copyProblems([{ ...SAMPLE, ...patch }]);
    expect(copyProblems([SAMPLE, SAMPLE])).toEqual([`${SAMPLE.slug}: slug repeated`]);
    expect(broken({ slug: SEED_MARKETS[0]!.slug })).toContain(
      `${SEED_MARKETS[0]!.slug}: slug of a SEED_MARKETS entry`,
    );
    expect(broken({ category: 'weather' as SeedMarket['category'] })).toContain(
      `${SAMPLE.slug}: category weather is not one of the five`,
    );
    // The sample is a 날씨 market under 사회·교육: elsewhere, or without the tag first, it breaks.
    expect(SAMPLE.category).toBe('society');
    expect(broken({ category: 'economy' })).toContain(
      `${SAMPLE.slug}: 날씨 tag and 사회·교육 apart`,
    );
    expect(broken({ tags: SAMPLE.tags.slice(1) })).toContain(
      `${SAMPLE.slug}: 날씨 tag and 사회·교육 apart`,
    );
    expect(broken({ tags: [...SAMPLE.tags.slice(1), '날씨'] })).toContain(
      `${SAMPLE.slug}: 날씨 not its first tag`,
    );
    expect(broken({ delayHandling: '무효(VOID)로 판정합니다.' })).toContain(
      `${SAMPLE.slug}: no delay clause`,
    );
    expect(broken({ description: '무효로 판정되면 원금을 돌려드립니다.' })).toContain(
      `${SAMPLE.slug}: description promises a refund`,
    );
    expect(broken({ title: '이번 겨울 평균기온 베팅' })).toEqual(
      expect.arrayContaining([expect.stringMatching(/title: gambling/)]),
    );
    expect(broken({ noCondition: '그렇지 않으면 NO입니다.' })).toContain(
      `${SAMPLE.slug}: NO side without 사건 기한`,
    );
    expect(broken({ tags: ['기상청 '] })).toContain(
      `${SAMPLE.slug}: tags the API would not take as written`,
    );
    expect(broken({ closeAt: '2026-12-19T14:59:59Z' })).toContain(
      `${SAMPLE.slug}: closes before ${EARLIEST_CLOSE}`,
    );
    expect(broken({ scheduledJudgementAt: '2027-03-06T01:00:00Z' })).toContain(
      `${SAMPLE.slug}: judgement on a weekend`,
    );
    expect(broken({ scheduledJudgementAt: SAMPLE.eventDeadline })).toEqual(
      expect.arrayContaining([`${SAMPLE.slug}: judgement not after 사건 기한`]),
    );
  });

  it("has 435 entries in the seed's five categories: ADR-0211's 499 less its 64 스포츠 ones (ADR-0231)", () => {
    const count = (category: string) =>
      SEED_DISPLAY_MARKETS.filter((market) => market.category === category).length;
    expect(Object.fromEntries(CATEGORY_SLUGS.map((slug) => [slug, count(slug)]))).toEqual({
      politics: 44,
      economy: 124,
      society: 56,
      tech: 83,
      culture: 128,
    });
    expect(SEED_DISPLAY_MARKETS).toHaveLength(435);
  });

  it('gives no display market a slug of SEED_MARKETS, nor one twice', () => {
    const slugs = SEED_DISPLAY_MARKETS.map((market) => market.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    expect(slugs.filter((slug) => SEED_SLUGS.has(slug))).toEqual([]);
  });

  it('closes every display market on or after 2026-12-20 00:00 KST', () => {
    for (const market of SEED_DISPLAY_MARKETS) {
      expect(minuteOf(market.closeAt), market.slug).toBeGreaterThanOrEqual(
        minuteOf(EARLIEST_CLOSE),
      );
    }
  });
});

describe('seed 개장 예정 timing (ADR-0210)', () => {
  it('keeps 11 per category visible until 2026-12-31 23:59:59 KST (owner answer 2026-12-05)', () => {
    expect(SEED_DISPLAY_VISIBLE_UNTIL).toBe('2026-12-31T14:59:59Z');
    expect(new Date(Date.parse(SEED_DISPLAY_VISIBLE_UNTIL) + KST_OFFSET_MS).toISOString()).toBe(
      '2026-12-31T23:59:59.000Z',
    );
    // The earliest close a list entry may have is before it, so it can be checked against both.
    expect(Date.parse(EARLIEST_CLOSE)).toBeLessThan(Date.parse(SEED_DISPLAY_VISIBLE_UNTIL));
    // A seed 개장 예정 market is public until its close (the worker then withdraws it): each of the
    // legacy tree's 30 sub-categories kept at least 11 that close at that instant or later
    // (ADR-0211) — one closing at 23:59:59 itself is public through the whole of 2026-12-31 — and
    // so does each of the five that took their markets over (ADR-0231).
    const visible = new Map<string, number>();
    for (const market of SEED_DISPLAY_MARKETS) {
      if (Date.parse(market.closeAt) >= Date.parse(SEED_DISPLAY_VISIBLE_UNTIL)) {
        visible.set(market.category, (visible.get(market.category) ?? 0) + 1);
      }
    }
    for (const category of CATEGORY_SLUGS) {
      expect(visible.get(category) ?? 0, category).toBeGreaterThanOrEqual(11);
    }
  });

  it('makes public only a market closing more than a day after the run', () => {
    expect(SEED_DISPLAY_MIN_LEAD_MS).toBe(24 * 60 * 60 * 1_000);
    const now = new Date('2026-12-06T03:00:00.000Z');
    const at = (ms: number) => new Date(now.getTime() + ms);
    // Exactly a day ahead is not more than a day: skipped (a draft stays a draft).
    expect(seedDisplayInsertable(at(SEED_DISPLAY_MIN_LEAD_MS), now)).toBe(false);
    expect(seedDisplayInsertable(at(SEED_DISPLAY_MIN_LEAD_MS + 1), now)).toBe(true);
    expect(seedDisplayInsertable(at(SEED_DISPLAY_MIN_LEAD_MS - 1), now)).toBe(false);
    // A close already past, or at the run's own instant.
    expect(seedDisplayInsertable(at(-1), now)).toBe(false);
    expect(seedDisplayInsertable(now, now)).toBe(false);
    // Far ahead: the owner's date seen from the first deploy.
    expect(seedDisplayInsertable(new Date(SEED_DISPLAY_VISIBLE_UNTIL), now)).toBe(true);
  });
});
