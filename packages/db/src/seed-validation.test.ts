import {
  type MarketValidationCheck,
  type MarketValidationCheckCode,
  failedChecks,
  seedOpeningCloseLeadOk,
  validateMarket,
} from '@buddha/shared';
import { publicUrl } from '@buddha/shared/public-http';
import { describe, expect, it } from 'vitest';
import { SEED_DISPLAY_MARKETS } from './seed-display-markets.js';
import { SEED_MARKETS, type SeedMarket, seedScheduledOpenAt } from './seed-markets.js';

/**
 * The seed's markets held to the 자동 검증 (`validateMarket`, ADR-0224): no warning and no error, so
 * the seed opening's bulk approval — which takes no 경고 무시 사유 (ADR-0224 I-7) — can open every
 * seed draft a new database or a reset gets (#405 인수 조건 2, M15-D15). The owner's answer to I-7
 * (2026-12-12 '시드 문안 고치기') keeps the bulk approval as it is and has the seed texts written so
 * (ADR-0227 결정 7): the 예외 칸 names 취소·연기·자료 미발표 (M15-D13), the 배경 has 2~4 sentences and
 * the title's comparison word is the YES condition's (N07 §4.1).
 */

/**
 * Clocks a seed may run at (seed-markets.test.ts): before every close, on 2026-10-31 mid-minute,
 * and after every close.
 */
const RUN_CLOCKS = [
  new Date('2026-09-01T00:00:00.000Z'),
  new Date('2026-10-31T13:00:30.500Z'),
  new Date('2027-07-01T00:00:00.000Z'),
];

/** The proposed 선행 마감 gap (ADR-0093 result 3: 1시간), in minutes. */
const PROPOSED_GAP_MINUTES = 60;

/**
 * A seed market as the bulk tool validates it (`seedOpeningOpenItemsInput` in the API) once the
 * seed inserted it at `now` and the bulk prepare gave it its liquidity (ADR-0213, widened to the
 * seed's drafts by ADR-0227): the scheduled open the seed wrote (`seedScheduledOpenAt`), the open
 * items without the added ones (M15-D40), its leaf and tags, the proposed gap, the test value of
 * the 가격 보호 폭 (#119), a liquidity version and no 담당 관리자 (#401: the approval names the
 * approver).
 */
function approvalInputOf(market: SeedMarket, now: Date) {
  return {
    ...market,
    backgroundLinks: [],
    yesExplanation: '',
    noExplanation: '',
    judgementAsOf: '',
    fallbackSources: [...market.fallbackSources],
    scheduledOpenAt: seedScheduledOpenAt(new Date(market.closeAt), now).toISOString(),
    seedDraftExempt: true,
    categorySelectable: true,
    tagCount: market.tags.length,
    leadCloseGapMinutes: PROPOSED_GAP_MINUTES,
    priceProtectionTicks: 5,
    liquidityVersion: 1,
    assignedAdminId: null,
  };
}

/** Each failed check of `severity` as `<slug> <check>: <details>`, over `list` at `now`. */
function findings(
  list: readonly SeedMarket[],
  now: Date,
  severity: MarketValidationCheck['severity'],
): string[] {
  return list.flatMap((market) =>
    failedChecks(validateMarket(approvalInputOf(market, now), now.getTime()), severity).map(
      ({ check, details }) => `${market.slug} ${check}: ${details.join(', ')}`,
    ),
  );
}

/** The checks that failed for `market` at the first run clock, warnings and errors. */
function failedCodes(market: SeedMarket): MarketValidationCheckCode[] {
  const now = RUN_CLOCKS[0]!;
  return validateMarket(approvalInputOf(market, now), now.getTime())
    .filter((check) => !check.passed)
    .map((check) => check.check);
}

const LISTS = [
  ['SEED_MARKETS', SEED_MARKETS],
  ['SEED_DISPLAY_MARKETS', SEED_DISPLAY_MARKETS],
] as const;

/**
 * N07 §4.1 '데이터 미발표와 조건 미충족을 구분한다' (ADR-0227 I-11): in a market asking whether
 * something happens by its deadline (its NO condition '… 않으면 NO' or '… 못하면 NO'), a sentence
 * of the 예외 칸 that starts from the event itself not being there and ends in 무효 — no such
 * event is what the NO condition calls NO. Three shapes the reviews found: its report,
 * announcement or notice not posted ('… 소식이 게시되지 않아'), none made ('지정 발표가 없으면'),
 * and its outcome not posted ('… 대표가 게시되지 않아') — a noun posted that is no data, record or
 * list (DATA_NOUNS: '결과가', '현황이', '목록이' … stay 자료 미발표). Each as `<slug>: <sentence>`.
 * A check of the wording (ADR-0227 I-11), not of the meaning: the 자동 검증 does not read it.
 * '… 없으면 NO' is left out: it is a result's NO condition too ('명단에 없으면 NO'), whose results
 * not posted are 자료 미발표.
 */
function unannouncedVoid(list: readonly SeedMarket[]): string[] {
  const byDeadline = /(않(았)?으면|못하면) NO/;
  const unannounced = [
    /(보도|발표|소식|공지|공고|고시)[^.]*게시되지 않(아|았)/,
    /(보도|발표|소식|공지|공고|고시)(가|이)? 없(으면|어)/,
  ];
  const DATA_NOUNS = /(결과|현황|목록|공시|내역|정보|국적|자료|기록|명단|집계|통계)$/;
  const outcomeUnposted = (sentence: string) =>
    [...sentence.matchAll(/([가-힣]+)(?:이|가) 게시되지 않/g)].some(
      ([, noun]) => !DATA_NOUNS.test(noun!),
    );
  return list.flatMap((market) =>
    byDeadline.test(market.noCondition)
      ? market.delayHandling
          .split(/(?<=다\.)\s/)
          .filter(
            (sentence) =>
              sentence.includes('무효') &&
              (unannounced.some((pattern) => pattern.test(sentence)) || outcomeUnposted(sentence)),
          )
          .map((sentence) => `${market.slug}: ${sentence}`)
      : [],
  );
}

/**
 * The by-deadline markets (NO '… 않으면 NO' or '… 못하면 NO') whose 예외 칸 has a postponement past
 * the deadline settle NO ('… 않은 것으로 봅니다', '판정 기준은 같') and a sentence that does not
 * speak of the 장기 지연 기한 settle the event's own premise cancelled — the 대회, 사업 or 계획
 * itself (취소, 폐지, 중단 …) — as 무효 (ADR-0227 I-11). 결과 5 asks the owner whether that stays
 * VOID or is NO, as the NO condition reads: the answer is applied to every slug this lists. A
 * check of the wording, not of the meaning; results' markets (postponed or cancelled: both VOID)
 * and data whose publication is cancelled (자료 미발표, a 장기 지연 기한 sentence) are left out.
 */
function cancelledVoidPostponedNo(list: readonly SeedMarket[]): string[] {
  const byDeadline = /(않(았)?으면|못하면) NO/;
  const postponedNo = /(않은 것으로 봅니다|판정 기준은 같)/;
  const cancelled = /(취소|폐지|중단|무산|철회|출전하지 않게|컨소시엄이 바뀌)/;
  return list
    .filter(
      (market) =>
        byDeadline.test(market.noCondition) &&
        postponedNo.test(market.delayHandling) &&
        market.delayHandling
          .split(/(?<=다\.)\s/)
          .some(
            (sentence) =>
              sentence.includes('무효') &&
              !sentence.includes('장기 지연 기한') &&
              cancelled.test(sentence),
          ),
    )
    .map((market) => market.slug);
}

describe('seed bulk preparation (#437, ADR-0242)', () => {
  const markets = [...SEED_MARKETS, ...SEED_DISPLAY_MARKETS];

  it('keeps the 48 revised closes exactly at the event deadline without a release time', () => {
    // Pin the instant independently of both fields. Minute-only validation would also accept
    // an earlier close, or an accidental change of the observation period alongside it.
    const revised = {
      '2026-11-19T14:59:59Z': ['seoul-first-snow-before-nov-20-2026'],
      '2026-12-31T14:59:59Z': [
        'sk-hynix-q4-operating-margin-83pct-2026',
        'housing-permits-2026-350k',
        'housing-starts-2026-290k',
        'seoul-apartment-sales-december-2026-4000',
        'unsold-homes-december-2026-68k',
        'fx-authority-net-buy-q4-2026',
        'bok-mortgage-rate-december-2026-5pct',
        'import-prices-december-at-least-5pct-2026',
        'ppi-december-at-least-5-5pct-2026',
        'ksd-shareholders-above-15-5m-2026',
        'hybe-revenue-doubles-2026',
        'ifpi-global-artist-chart-bts-no1-2026',
        'japan-gold-disc-41-best-asian-artist-bts-2027',
        'jyp-operating-profit-up-2026',
        'sm-entertainment-revenue-up-5pct-2026',
        'yg-operating-margin-10pct-2026',
        'kakaogames-q4-operating-profit-2026',
        'krafton-revenue-up-40pct-2026',
        'ncsoft-q4-revenue-qoq-up-15pct-2026',
        'pearl-abyss-q4-revenue-above-q3-2026',
        'shift-up-q4-revenue-yoy-up-2026',
        'internet-survey-2026-genai-experience-55pct',
        'internet-survey-2026-genai-paid-10pct',
        'lg-electronics-q4-margin-1pct-2026',
        'samsung-dx-q4-operating-loss-2-trillion-2026',
        'lguplus-annual-operating-profit-1-1t-2026',
        'skt-annual-operating-profit-1-82t-2026',
        'msit-3g-handset-lines-below-210k-dec-2026',
        'msit-5g-handset-lines-40-2m-dec-2026',
        'household-ict-spending-q4-up-6pct-2026',
        'samsung-q4-prelim-margin-58pct-2026',
        'bok-dram-export-price-december-up-2026',
        'trendforce-sk-hynix-dram-share-q4-30pct-2026',
        'mods-semiconductor-production-december-up-2026',
      ],
      '2027-01-31T14:59:59Z': [
        'post-completion-unsold-january-2027-28k',
        'bok-savings-deposit-rate-january-2027-3-8',
        'bok-variable-over-fixed-mortgage-january-2027',
        'export-prices-january-at-least-25pct-2027',
      ],
      '2027-02-28T14:59:59Z': [
        'bok-credit-loan-rate-february-2027-6-6',
        'savings-bank-deposit-rate-february-2027-4-1',
      ],
      '2027-03-31T14:59:59Z': [
        'bok-jeonse-loan-rate-march-2027-5pct',
        'bok-loan-deposit-spread-march-2027-below-1pp',
        'msit-mvno-handset-lines-10-6m-mar-2027',
        'samsung-q1-prelim-margin-60pct-2027',
        'bok-flash-export-price-contract-march-above-december-2027',
        'sk-hynix-q1-operating-margin-84pct-2027',
      ],
      '2027-04-30T14:59:59Z': ['bok-sme-loan-rate-april-2027-5pct'],
    };
    expect(new Set(Object.values(revised).flat()).size).toBe(48);
    const bySlug = new Map(markets.map((market) => [market.slug, market]));
    for (const [closeAt, slugs] of Object.entries(revised)) {
      for (const slug of slugs) {
        expect(bySlug.get(slug), slug).toMatchObject({
          closeAt,
          eventDeadline: closeAt,
          scheduledAnnouncementAt: null,
        });
      }
    }
  });

  it('leaves all 484 markets enough time for bulk opening at the first run clock', () => {
    expect(markets).toHaveLength(484);
    const now = RUN_CLOCKS[0]!;
    for (const { closeAt, slug } of markets) {
      const close = new Date(closeAt);
      expect(seedOpeningCloseLeadOk(close, now, seedScheduledOpenAt(close, now)), slug).toBe(true);
    }
  });

  it('accepts every primary and fallback URL under the offline probe policy', () => {
    // publicUrl only checks the address. Reachability is determined at each live write.
    for (const { primarySource, fallbackSources, slug } of markets) {
      for (const { url } of [primarySource, ...fallbackSources]) {
        expect(publicUrl(url).hostname, slug).not.toMatch(/\.invalid$/);
      }
    }
  });
});

describe('seed texts and the 자동 검증 (#405, ADR-0227 결정 7)', () => {
  it.each(LISTS)('%s warns of nothing at any run clock', (_name, list) => {
    expect(list.length).toBeGreaterThan(0);
    // Text and schedule checks run even on a stale draft.
    for (const now of RUN_CLOCKS) {
      expect(findings(list, now, 'warning'), now.toISOString()).toEqual([]);
    }
  });

  it.each(LISTS)('%s never reads an event left unannounced as VOID (I-11)', (_name, list) => {
    expect(unannouncedVoid(list)).toEqual([]);
  });

  it('pins the markets whose premise cancelled is VOID and postponement NO (I-11, 결과 5)', () => {
    // The owner's question in ADR-0227 결과 5 named eight: an answer changes them all, and a
    // market that joins or leaves the shape changes the question too. The seven the seed holds: it
    // has no 스포츠 market (M15-D1).
    expect(cancelledVoidPostponedNo(SEED_MARKETS)).toEqual([]);
    expect(cancelledVoidPostponedNo(SEED_DISPLAY_MARKETS)).toEqual([
      't1-lck-road-to-msi-qualify-2027',
      'vct-pacific-kickoff-two-korean-teams-masters-seoul-2027',
      'msit-vera-rubin-gpu-service-by-jun-2027',
      'national-ai-computing-center-early-service-by-jun-2027',
      'frontier-ai-kdb-program-executor-by-jun-2027',
      'global-ai-hub-site-announced-by-apr-2027',
      'naver-cloud-security-ai-700b-by-jul-2027',
    ]);
  });

  it('catches an event left unannounced read as VOID, and not a result left unposted', () => {
    const base = SEED_MARKETS[0]!;
    const unannounced: SeedMarket = {
      ...base,
      noCondition: '사건 기한까지 공연이 한 회도 열리지 않았으면 NO입니다.',
      delayHandling:
        '1차 출처에 공연 소식이 게시되지 않아 확인할 수 없으면 대체 출처를 확인하며, 어디에서도 확인할 수 없으면 무효(VOID)로 판정합니다.',
    };
    // None made: '못하면 NO' asks the same of the deadline.
    const absent: SeedMarket = {
      ...base,
      noCondition: '한 곳이라도 사건 기한까지 지정되지 못하면 NO입니다.',
      delayHandling:
        '1차 출처에 지정 발표가 없으면 대체 출처를 순서대로 확인하며, 장기 지연 기한이 지나도 1차 출처와 대체 출처를 확인할 수 없으면 무효(VOID)로 판정합니다.',
    };
    // The outcome itself not posted.
    const outcome: SeedMarket = {
      ...base,
      noCondition: '사건 기한까지 T1의 출전이 확정되지 않으면 NO로 판정합니다.',
      delayHandling:
        '장기 지연 기한이 지나도 어디에도 LCK 대표가 게시되지 않아 확인할 수 없으면 무효(VOID)로 판정합니다.',
    };
    // A result the deadline brings (its NO condition names no event left undone): its own
    // results not posted is 자료 미발표, VOID.
    const result: SeedMarket = {
      ...base,
      noCondition: '발표된 수상작에 이 작품이 없으면 NO입니다.',
      delayHandling:
        '어디에도 수상작 발표가 게시되지 않아 확인할 수 없으면 무효(VOID)로 판정합니다.',
    };
    // A by-deadline market's data, records or lists not posted: 자료 미발표, VOID.
    const data: SeedMarket = {
      ...base,
      noCondition: '사건 기한까지 상장되지 않으면 NO로 판정합니다.',
      delayHandling:
        '장기 지연 기한이 지나도 신규상장기업 현황이 게시되지 않는 등의 이유로 확인할 수 없거나, 1차 출처와 대체 출처가 열리지 않거나 게시물 목록이 공개되지 않아 사건 기한까지의 상장 여부를 확인할 수 없으면 무효(VOID)로 판정합니다.',
    };
    expect(unannouncedVoid([unannounced, absent, outcome, result, data])).toEqual([
      `${base.slug}: ${unannounced.delayHandling}`,
      `${base.slug}: ${absent.delayHandling}`,
      `${base.slug}: ${outcome.delayHandling}`,
    ]);
  });

  it.each(LISTS)('%s errs in nothing before its closes', (_name, list) => {
    // A run after a close leaves a draft whose 사건 기한 has passed (`knownResultByDate`): no
    // approval can open it, its text aside (A-M3-31). Before every close, nothing else fails.
    expect(findings(list, RUN_CLOCKS[0]!, 'error')).toEqual([]);
  });

  it('catches a seed text that breaks all three text checks', () => {
    // The check above finds what it looks for: the three warnings on a sample made from a seed.
    const sample: SeedMarket = {
      ...SEED_MARKETS[0]!,
      title: '기준금리가 3%를 넘을까?',
      yesCondition: '기준금리가 3% 이상이면 YES로 판정합니다.',
      delayHandling: '발표가 늦어지면 기다려 판정하며, 늦어진 것만으로 NO로 판정하지 않습니다.',
      description: '하나. 둘. 셋. 넷. 다섯.',
    };
    expect(failedCodes(SEED_MARKETS[0]!)).toEqual([]);
    expect(failedCodes(sample)).toEqual([
      'titleComparison',
      'exceptionCases',
      'backgroundSentences',
    ]);
    expect(findings([sample], RUN_CLOCKS[0]!, 'warning')).toEqual([
      `${sample.slug} titleComparison: title:over, yesCondition:atLeast`,
      `${sample.slug} exceptionCases: cancel, postpone, unpublished`,
      `${sample.slug} backgroundSentences: 5`,
    ]);
  });
});
