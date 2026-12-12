import {
  type MarketValidationCheck,
  type MarketValidationCheckCode,
  failedChecks,
  validateMarket,
} from '@buddha/shared';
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
 * items as before #400 (M15-D40), its leaf and tags, the proposed gap, the test value of the 가격
 * 보호 폭 (#119), a liquidity version and no 담당 관리자 (#401: the approval names the approver).
 */
function approvalInputOf(market: SeedMarket, now: Date) {
  return {
    ...market,
    fallbackSources: [...market.fallbackSources],
    scheduledOpenAt: seedScheduledOpenAt(new Date(market.closeAt), now).toISOString(),
    legacyOpenItems: true,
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

describe('seed texts and the 자동 검증 (#405, ADR-0227 결정 7)', () => {
  it.each(LISTS)('%s warns of nothing at any run clock', (_name, list) => {
    expect(list.length).toBeGreaterThan(0);
    // The three warnings read the texts only: the same at every clock.
    for (const now of RUN_CLOCKS) {
      expect(findings(list, now, 'warning'), now.toISOString()).toEqual([]);
    }
  });

  it.each(LISTS)('%s errs in nothing before its closes', (_name, list) => {
    // A run after a close leaves a draft whose 사건 기한 has passed (`knownResultByDate`): no
    // approval can open it, its text aside (A-M3-31). Before every close, nothing else fails.
    expect(findings(list, RUN_CLOCKS[0]!, 'error')).toEqual([]);
  });

  it('catches a seed text that breaks each warning', () => {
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
