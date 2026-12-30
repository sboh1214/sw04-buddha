import { describe, expect, it } from 'vitest';
import { type OpenItemsInput } from './market-open-items.js';
import { SEMANTIC_WARNINGS, semanticFindings } from './semantic-review.js';
import {
  MARKET_VALIDATION_CHECKS,
  MARKET_VALIDATION_ERROR_CHECKS,
  MARKET_VALIDATION_OCCASIONS,
  MARKET_VALIDATION_WARNING_CHECKS,
  comparisonsIn,
  failedChecks,
  knownResultDates,
  marketValidationRunSchema,
  missingExceptionCases,
  sentenceCount,
  validateMarket,
  validationResult,
  validationSeverity,
} from './market-validation.js';

/** A draft with every item in place, which passes every check at NOW. */
const ready: OpenItemsInput = {
  title: '연말 코스피 종가가 3000 이상일까?',
  description: '코스피는 11월 들어 2900선에서 움직였다. 연말 종가가 3000 이상인지 묻는다.',
  backgroundLinks: ['https://data.krx.co.kr/kospi'],
  yesExplanation: '연말 코스피가 3000 이상으로 끝난다.',
  noExplanation: '연말 코스피가 3000 아래로 끝난다.',
  yesCondition: '12월 30일 종가가 3000 이상이면 YES.',
  noCondition: '사건 기한까지 3000 이상으로 마감하지 않으면 NO.',
  eventDeadline: '2026-12-30T06:30:00.000Z',
  primarySource: { name: '한국거래소', url: 'https://data.krx.co.kr' },
  fallbackSources: [],
  fallbackCondition: '',
  judgementAsOf: '한국거래소 정보데이터시스템의 12월 30일 종가 게시 시점 기준.',
  longDelayDays: 14,
  delayHandling:
    '거래일이 취소되거나 연기되면 다음 거래일 종가로 본다. 장기 지연 기한까지 종가가 발표되지 않으면 무효로 판정한다.',
  scheduledOpenAt: '2026-11-01T00:00:00.000Z',
  scheduledAnnouncementAt: null,
  scheduledJudgementAt: '2026-12-31T01:00:00.000Z',
  judgementTimeZone: 'Asia/Seoul',
  closeAt: '2026-12-29T14:59:59.000Z',
  categorySelectable: true,
  tagCount: 1,
  leadCloseGapMinutes: 60,
  priceProtectionTicks: 5,
  liquidityVersion: 1,
  assignedAdminId: 'admin-1',
  seedDraftExempt: false,
};
const NOW = Date.parse('2026-11-10T00:00:00.000Z');
const ARTICLE = 'https://news.example.org/economy/1';

/** The failing checks of `input` at `now`, each with its details. */
const failed = (input: OpenItemsInput, now = NOW) =>
  Object.fromEntries(
    validateMarket(input, now)
      .filter((check) => !check.passed)
      .map((check) => [check.check, check.details]),
  );

describe('자동 검증 checks (#402, ADR-0224, M15-D9)', () => {
  it('lists the errors, then the warnings, each with its fixed severity', () => {
    expect(MARKET_VALIDATION_ERROR_CHECKS).toEqual([
      'requiredItems',
      'timeOrder',
      'leadClose',
      'sourceUrl',
      'knownResultByDate',
    ]);
    expect(MARKET_VALIDATION_WARNING_CHECKS).toEqual([
      'titleComparison',
      'exceptionCases',
      'backgroundSentences',
      'sourceIsEvidence',
      'sourceUnreachable',
      'evidenceTimeMissing',
      'similarMarkets',
      'scheduleConflict',
      ...SEMANTIC_WARNINGS,
    ]);
    expect(MARKET_VALIDATION_CHECKS).toEqual([
      ...MARKET_VALIDATION_ERROR_CHECKS,
      ...MARKET_VALIDATION_WARNING_CHECKS,
    ]);
    for (const check of MARKET_VALIDATION_ERROR_CHECKS) {
      expect(validationSeverity(check)).toBe('error');
    }
    for (const check of MARKET_VALIDATION_WARNING_CHECKS) {
      expect(validationSeverity(check)).toBe('warning');
    }
  });

  it('passes a draft with every item, in order, and runs every check', () => {
    const checks = validateMarket(ready, NOW);
    expect(checks.map((check) => check.check)).toEqual(
      MARKET_VALIDATION_CHECKS.slice(0, -SEMANTIC_WARNINGS.length),
    );
    expect(checks.every((check) => check.passed && check.details.length === 0)).toBe(true);
    expect(validationResult(checks)).toBe('passed');
    expect(
      marketValidationRunSchema.parse({
        version: 1,
        ranAt: new Date(NOW).toISOString(),
        result: 'passed',
        checks,
      }).checks,
    ).toEqual(checks);
  });

  it('only a reviewed version adds semantic findings, with the exact run to acknowledge', () => {
    const runId = '64e10e11-2bda-41c5-bc61-480d298a0ccd';
    const warnings = [...SEMANTIC_WARNINGS];
    for (const status of ['pending', 'unavailable'] as const) {
      expect(semanticFindings({ runId, status, warnings })).toEqual({});
    }
    const extra = semanticFindings({ runId, status: 'reviewed', warnings });
    const earlier = 'ba9a673b-a7c5-4751-9eb8-43a7f23a0233';
    expect(
      semanticFindings({
        runId,
        status: 'reviewed',
        warnings,
        origins: [{ check: 'claudeResultKnown', runId: earlier }],
      }),
    ).toEqual({
      ...extra,
      claudeResultKnown: [earlier],
    });
    const checks = validateMarket(ready, NOW, extra);
    expect(failedChecks(checks, 'warning')).toEqual(
      warnings.map((check) => ({
        check,
        passed: false,
        severity: 'warning',
        details: [runId],
      })),
    );
    expect(validationResult(checks)).toBe('warnings');
  });

  it('names the missing required items, as the open-items check, but the time relations', () => {
    expect(failed({ ...ready, title: ' ', delayHandling: '', tagCount: 0 })).toEqual({
      requiredItems: ['title', 'delayHandling', 'tags'],
    });
    // M15-D40: a seed draft is asked none of the three items it is exempt from.
    const without = { ...ready, yesExplanation: '', judgementAsOf: '', assignedAdminId: null };
    expect(failed(without)).toEqual({
      requiredItems: ['yesExplanation', 'judgementAsOf', 'assignedAdmin'],
    });
    expect(failed({ ...without, seedDraftExempt: true })).toEqual({});
  });

  it('refuses a close after the scheduled judgement as a time-order error (AC 1)', () => {
    const late = { ...ready, closeAt: '2026-12-31T02:00:00.000Z' };
    expect(failed(late)).toEqual({
      timeOrder: ['closeByJudgement'],
      scheduleConflict: ['closeAfterDeadline'],
    });
    expect(validationResult(validateMarket(late, NOW))).toBe('errors');
    // An event deadline after the close is no error (owner answer A1, ADR-0098).
    expect(failed({ ...ready, eventDeadline: '2026-12-30T23:00:00.000Z' })).toEqual({});
  });

  it('refuses a close inside the lead gap, and an undecided gap, as lead-close errors', () => {
    const announced = { ...ready, scheduledAnnouncementAt: '2026-12-29T15:30:00.000Z' };
    expect(failed(announced)).toEqual({ leadClose: ['leadClose'] });
    expect(failed({ ...announced, leadCloseGapMinutes: 30 })).toEqual({});
    expect(failed({ ...announced, leadCloseGapMinutes: null })).toEqual({
      leadClose: ['gap undecided'],
    });
  });

  it('refuses a source without an address (판정 출처 URL 누락)', () => {
    expect(failed({ ...ready, primarySource: { name: '한국거래소', url: ' ' } })).toEqual({
      requiredItems: ['primarySource'],
      sourceUrl: ['primarySource'],
    });
    expect(failed({ ...ready, primarySource: null })).toMatchObject({
      sourceUrl: ['primarySource'],
    });
    expect(
      failed({
        ...ready,
        fallbackSources: [{ name: '한국은행', url: '' }],
        fallbackCondition: '거래소가 발표하지 않으면 한국은행 자료로 본다.',
      }),
    ).toEqual({ requiredItems: ['fallbackSources'], sourceUrl: ['fallbackSources'] });
  });

  it('refuses a result the dates show known: the deadline or announcement passed (AC 4)', () => {
    // The announcement passed (its close before it, by the gap): whatever reason is given, an
    // error (no override). The approval refuses a close passed on its own (`closeAt`).
    const announced = {
      ...ready,
      closeAt: '2026-11-09T22:00:00.000Z',
      scheduledAnnouncementAt: '2026-11-09T23:59:00.000Z',
    };
    expect(failed(announced)).toEqual({ knownResultByDate: ['scheduledAnnouncementAt'] });
    expect(failed(announced, Date.parse('2026-11-09T23:58:59.999Z'))).toEqual({});
    // At the instant itself it has passed.
    expect(failed(ready, Date.parse(ready.eventDeadline ?? ''))).toMatchObject({
      knownResultByDate: ['eventDeadline'],
    });
    expect(failed(ready, Date.parse('2027-01-02T00:00:00.000Z'))).toMatchObject({
      knownResultByDate: ['eventDeadline'],
    });
    expect(validationResult(validateMarket(announced, NOW))).toBe('errors');
  });

  it('refuses a date that comes at or before the scheduled open, though not yet passed', () => {
    // Approved before its 사건 기한 but opening after it: the open would hold it as
    // `known_result_by_date` (#406, ADR-0228), so it is an error at the check, the earlier gate.
    // The late close without an announcement is a separate warning even when the open is valid.
    const early = { ...ready, eventDeadline: '2026-11-20T00:00:30.000Z' };
    expect(failed({ ...early, scheduledOpenAt: '2026-11-25T00:00:00.000Z' })).toEqual({
      knownResultByDate: ['eventDeadline'],
      scheduleConflict: ['closeAfterDeadline'],
    });
    // The same minute as the open counts (minutes, as every order between market times).
    expect(failed({ ...early, scheduledOpenAt: '2026-11-20T00:00:00.000Z' })).toEqual({
      knownResultByDate: ['eventDeadline'],
      scheduleConflict: ['closeAfterDeadline'],
    });
    const warning = { scheduleConflict: ['closeAfterDeadline'] };
    expect(failed({ ...early, scheduledOpenAt: '2026-11-19T23:59:00.000Z' })).toEqual(warning);
    // An open already passed opens at once: the check's instant is the later one.
    expect(failed(early)).toEqual(warning);
    // An announcement at or before the open breaks the time order first, and is named here too.
    expect(
      knownResultDates(
        {
          eventDeadline: null,
          scheduledAnnouncementAt: '2026-12-01T00:00:00.000Z',
          scheduledOpenAt: '2026-12-01T00:00:00.000Z',
        },
        NOW,
      ),
    ).toEqual(['scheduledAnnouncementAt']);
    // No open: the check's instant alone; no dates: none.
    expect(knownResultDates({ ...ready, scheduledOpenAt: null }, NOW)).toEqual([]);
    expect(
      knownResultDates(
        { eventDeadline: null, scheduledAnnouncementAt: null, scheduledOpenAt: null },
        NOW,
      ),
    ).toEqual([]);
  });

  it("warns when the title's comparison word is not the YES condition's (AC 2)", () => {
    const over = { ...ready, title: '연말 코스피 종가가 3000을 넘을까?' };
    expect(failed(over)).toEqual({
      titleComparison: ['title:over', 'yesCondition:atLeast'],
    });
    expect(validationResult(validateMarket(over, NOW))).toBe('warnings');
    // The same kind passes: 넘다 and 초과 are both 'over'.
    expect(failed({ ...over, yesCondition: '12월 30일 종가가 3000을 초과하면 YES.' })).toEqual({});
    // A title or a condition with no comparison word is nothing to compare.
    expect(failed({ ...ready, title: '연말 코스피 3000?' })).toEqual({});
    expect(failed({ ...over, yesCondition: '12월 30일 종가가 3000에 닿으면 YES.' })).toEqual({});
  });

  it('warns when the 예외 칸 misses cancellation, postponement or no data (AC 3, M15-D13)', () => {
    const noPostpone = {
      ...ready,
      delayHandling: '경기가 취소되면 무효다. 결과가 발표되지 않으면 무효로 판정한다.',
    };
    expect(failed(noPostpone)).toEqual({ exceptionCases: ['postpone'] });
    expect(failed({ ...ready, delayHandling: '장기 지연 기한을 넘기면 무효다.' })).toEqual({
      exceptionCases: ['cancel', 'postpone', 'unpublished'],
    });
    // A blank 예외 칸 is a missing required item, named once there.
    expect(failed({ ...ready, delayHandling: ' ' })).toEqual({
      requiredItems: ['delayHandling'],
    });
  });

  it('warns on a 배경 outside 2~4 sentences; a blank one is a missing item', () => {
    expect(failed({ ...ready, description: '연말 코스피를 묻는다.' })).toEqual({
      backgroundSentences: ['1'],
    });
    expect(failed({ ...ready, description: '하나. 둘. 셋. 넷. 다섯.' })).toEqual({
      backgroundSentences: ['5'],
    });
    expect(failed({ ...ready, description: '하나. 둘. 셋. 넷.' })).toEqual({});
    expect(failed({ ...ready, description: '' })).toEqual({ requiredItems: ['description'] });
  });

  it('warns when the judgement would read an article the background rests on', () => {
    const evidence = { ...ready, backgroundLinks: ['https://www.example.org/', ARTICLE] };
    for (const url of [ARTICLE, `${ARTICLE}/`, ARTICLE.replace('news.', 'NEWS.') + '#top']) {
      const read = { ...evidence, primarySource: { name: '통신사', url } };
      expect(failed(read), url).toEqual({ sourceIsEvidence: ['primarySource'] });
      expect(validationResult(validateMarket(read, NOW))).toBe('warnings');
    }
    // The body's own page beside the article is what the question should read.
    expect(failed(evidence)).toEqual({});
    expect(
      failed({ ...evidence, primarySource: { name: '통신사', url: `${ARTICLE}?page=2` } }),
    ).toEqual({});
    // Without an address the missing source is named once, as an error.
    expect(Object.keys(failed({ ...evidence, primarySource: null }))).toEqual([
      'requiredItems',
      'sourceUrl',
    ]);
  });

  it('adds server findings as warnings in check order and snapshots their details (#437)', () => {
    const extra = {
      similarMarkets: ['c7d05ffe-68d8-407a-a70a-09501cec3056'],
      evidenceTimeMissing: ['0', '2'],
      sourceUnreachable: ['primarySource', 'fallbackSources.0'],
    } as const;
    const checks = validateMarket(ready, NOW, extra);
    expect(validationResult(checks)).toBe('warnings');
    expect(failedChecks(checks, 'error')).toEqual([]);
    const warnings = failedChecks(checks, 'warning');
    expect(warnings.map(({ check, details }) => [check, details])).toEqual([
      ['sourceUnreachable', extra.sourceUnreachable],
      ['evidenceTimeMissing', extra.evidenceTimeMissing],
      ['similarMarkets', extra.similarMarkets],
    ]);
    expect(warnings[0]?.details).not.toBe(extra.sourceUnreachable);
    const partial = validateMarket({ ...ready, seedDraftExempt: true }, NOW, {
      evidenceTimeMissing: ['0'],
      similarMarkets: [],
    });
    expect(failedChecks(partial, 'warning').map(({ check }) => check)).toEqual([
      'evidenceTimeMissing',
    ]);
    expect(validationResult(validateMarket({ ...ready, primarySource: null }, NOW, extra))).toBe(
      'errors',
    );
  });

  it('warns for a later close only with no announcement and a known deadline (#437)', () => {
    const later = { ...ready, eventDeadline: '2026-12-29T14:58:59.999Z' };
    expect(failed(later)).toEqual({ scheduleConflict: ['closeAfterDeadline'] });
    expect(validationResult(validateMarket(later, NOW))).toBe('warnings');
    expect(failed({ ...later, scheduledAnnouncementAt: '2026-12-29T15:59:00Z' })).toEqual({});
    expect(failed({ ...later, eventDeadline: '2026-12-29T14:59:00Z' })).toEqual({});
    expect(failed({ ...later, eventDeadline: null })).toEqual({ requiredItems: ['eventDeadline'] });
  });

  it('warns when the judgement minute precedes the announcement minute (#437)', () => {
    const before = { ...ready, scheduledAnnouncementAt: '2026-12-31T01:01:00Z' };
    expect(failed(before)).toEqual({ scheduleConflict: ['judgementBeforeAnnouncement'] });
    expect(validationResult(validateMarket(before, NOW))).toBe('warnings');
    expect(failed({ ...before, scheduledAnnouncementAt: '2026-12-31T01:00:59.999Z' })).toEqual({});
    expect(failed({ ...before, scheduledJudgementAt: null })).toEqual({
      requiredItems: ['scheduledJudgementAt'],
    });
  });

  it('reads the result: errors over warnings over passed', () => {
    const both = { ...ready, title: '코스피가 3000을 넘을까?', scheduledAnnouncementAt: null };
    const checks = validateMarket({ ...both, eventDeadline: '2026-11-01T00:00:00.000Z' }, NOW);
    expect(validationResult(checks)).toBe('errors');
    expect(failedChecks(checks, 'error').map((check) => check.check)).toEqual([
      'knownResultByDate',
    ]);
    expect(failedChecks(checks, 'warning').map((check) => check.check)).toEqual([
      'titleComparison',
      'scheduleConflict',
    ]);
  });
});

describe('a run', () => {
  it('is stored at a draft version, the submission and the approval', () => {
    expect(MARKET_VALIDATION_OCCASIONS).toEqual(['draft', 'submission', 'approval']);
  });
});

describe('the warnings’ readings', () => {
  it('names the comparison kinds a text holds', () => {
    expect(comparisonsIn('3000을 넘을까?')).toEqual(['over']);
    expect(comparisonsIn('3%를 초과하면')).toEqual(['over']);
    expect(comparisonsIn('95점 이상이면')).toEqual(['atLeast']);
    expect(comparisonsIn('2% 미만이거나 1% 이하면')).toEqual(['under', 'atMost']);
    expect(comparisonsIn('물가를 밑돌까?')).toEqual(['under']);
    expect(comparisonsIn('비가 올까?')).toEqual([]);
  });

  it('names the exception cases a text misses', () => {
    expect(missingExceptionCases('취소·연기·자료 미발표 시 모두 무효')).toEqual([]);
    expect(missingExceptionCases('경기가 순연되면 다음 경기로 본다. 취소되면 무효.')).toEqual([
      'unpublished',
    ]);
    expect(missingExceptionCases('통계청이 공표하지 않으면 무효')).toEqual(['cancel', 'postpone']);
    expect(missingExceptionCases('늦게 나오면 무효')).toEqual([
      'cancel',
      'postpone',
      'unpublished',
    ]);
  });

  it('counts sentences by their ends, not a decimal point or an address', () => {
    expect(sentenceCount('하나. 둘! 셋? 넷')).toBe(4);
    expect(sentenceCount('금리가 3.5%를 넘는다. https://www.bok.or.kr 참고.')).toBe(2);
    expect(sentenceCount('  ')).toBe(0);
    expect(sentenceCount('끝.\n다음 줄.')).toBe(2);
  });
});
