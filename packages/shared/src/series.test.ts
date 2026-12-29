import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import { INT4_MAX, MARKET_TEXT_MAX, MARKET_TITLE_MAX } from './constants.js';
import { MARKET_STATUSES } from './enums.js';
import { missingOpenItems } from './market-open-items.js';
import { createMarketBodySchema } from './market.js';
import {
  type AddSeriesOccurrenceBody,
  type SeriesRule,
  addSeriesOccurrenceBodySchema,
  changeSeriesStateBodySchema,
  createSeriesBodySchema,
  createSeriesDraftBodySchema,
  renderSeriesDraft,
  reviewSeriesChangeBodySchema,
  seriesDetailSchema,
  seriesListSchema,
  seriesRuleSchema,
  seriesStateSchema,
  updateSeriesRuleBodySchema,
} from './series.js';

const id = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const expected = { expectedAccountId: 'admin', expectedRevision: 1 };
const rule: SeriesRule = {
  title: '  {start}~{end} 물가가 오를까?  ',
  yesCondition: '{start}부터 {end}까지의 발표에서 {end} 기준 상승률 > 0%',
  noCondition: '  {end} 기준 상승률이 0% 이하  ',
  description: '{start}부터 {end}까지의 물가를 묻는다. 통계청이 다음 달에 발표한다.',
  backgroundLinks: [' https://stats.example/guide '],
  yesExplanation: '{end} 물가가 전달보다 올랐다.',
  noExplanation: '{end} 물가가 전달과 같거나 내렸다.',
  primarySource: { name: '  통계청 ', url: ' https://stats.example/report ' },
  fallbackSources: [{ name: ' 한국은행 ', url: ' https://bank.example/report ' }],
  fallbackCondition: '통계청이 {end} 물가를 발표하지 않으면 한국은행 자료를 따른다.',
  judgementAsOf: '{end} 기준 첫 발표',
  longDelayDays: 14,
  delayHandling: '취소되거나 연기되면 기다린다. {end} 자료가 끝내 발표되지 않으면 무효로 본다.',
  tags: ['소비자   물가', 'CPI'],
};
const fields = { name: '월간 물가', categoryId: 2, themeId: id, sourceId: 8 };
const occurrence: AddSeriesOccurrenceBody = {
  ...expected,
  calendarEventId: id,
  expectedCalendarUpdatedAt: '2028-01-20T00:00:00.000Z',
  targetStart: '2028-02-01',
  targetEnd: '2028-02-29',
  scheduledOpenAt: '2028-01-31T15:00:00.000Z',
  closeAt: '2028-02-29T14:00:00.000Z',
  eventDeadline: '2028-02-29T14:59:59.999Z',
  scheduledAnnouncementAt: '2028-03-01T01:00:00.000Z',
  scheduledJudgementAt: '2028-03-01T02:00:00.000Z',
};

describe('series rules and occurrence drafts (#446)', () => {
  it('renders literal KST dates in every text slot, normalising only as the market form does', () => {
    const rendered = renderSeriesDraft(rule, fields.categoryId, occurrence);
    expect(rendered).toEqual({
      categoryId: fields.categoryId,
      title: '2028-02-01~2028-02-29 물가가 오를까?',
      yesCondition: '2028-02-01부터 2028-02-29까지의 발표에서 2028-02-29 기준 상승률 > 0%',
      noCondition: '2028-02-29 기준 상승률이 0% 이하',
      description: '2028-02-01부터 2028-02-29까지의 물가를 묻는다. 통계청이 다음 달에 발표한다.',
      backgroundLinks: ['https://stats.example/guide'],
      yesExplanation: '2028-02-29 물가가 전달보다 올랐다.',
      noExplanation: '2028-02-29 물가가 전달과 같거나 내렸다.',
      primarySource: { name: '통계청', url: 'https://stats.example/report' },
      fallbackSources: [{ name: '한국은행', url: 'https://bank.example/report' }],
      fallbackCondition: '통계청이 2028-02-29 물가를 발표하지 않으면 한국은행 자료를 따른다.',
      judgementAsOf: '2028-02-29 기준 첫 발표',
      longDelayDays: 14,
      delayHandling:
        '취소되거나 연기되면 기다린다. 2028-02-29 자료가 끝내 발표되지 않으면 무효로 본다.',
      tags: ['소비자 물가', 'CPI'],
      scheduledOpenAt: occurrence.scheduledOpenAt,
      closeAt: occurrence.closeAt,
      eventDeadline: occurrence.eventDeadline,
      scheduledAnnouncementAt: occurrence.scheduledAnnouncementAt,
      scheduledJudgementAt: occurrence.scheduledJudgementAt,
      judgementTimeZone: 'Asia/Seoul',
    });
    const create = { ...rendered, expectedAccountId: expected.expectedAccountId };
    expect(createMarketBodySchema.parse(create)).toEqual(create);
    expect(rule.title).toContain('{start}');
    expect(() => renderSeriesDraft(rule, INT4_MAX + 1, occurrence)).toThrow(z.ZodError);
  });

  it('gives a draft that lacks only what an admin decides per market (GEN-5)', () => {
    const rendered = renderSeriesDraft(rule, fields.categoryId, occurrence);
    const missing = missingOpenItems({
      ...rendered,
      seedDraftExempt: false,
      liquidityVersion: null,
      assignedAdminId: null,
      categorySelectable: true,
      tagCount: rendered.tags.length,
      leadCloseGapMinutes: 60,
      priceProtectionTicks: 5,
    });
    expect(missing).toEqual(['liquidity', 'assignedAdmin']);
  });

  it('requires a date in the title and accepts a single-day period with no announcement', () => {
    const day = { ...occurrence, targetStart: occurrence.targetEnd, scheduledAnnouncementAt: null };
    expect(addSeriesOccurrenceBodySchema.parse(day)).toEqual(day);
    expect(
      addSeriesOccurrenceBodySchema.safeParse({ ...day, expectedCalendarUpdatedAt: undefined })
        .success,
    ).toBe(false);
    for (const key of ['{start}', '{end}']) {
      expect(renderSeriesDraft({ ...rule, title: key }, 1, day)).toMatchObject({
        title: day.targetEnd,
        scheduledAnnouncementAt: null,
      });
    }
  });

  it('rejects malformed tokens and unsafe or incomplete fields when saving and rendering', () => {
    for (const patch of [
      { title: '물가가 오를까?' },
      { title: '{start} {year}' },
      { title: '{{end}}' },
      { title: '{end}\n물가' },
      { yesCondition: '{start' },
      { noCondition: '오르면 }' },
      { yesCondition: ' ' },
      { yesCondition: '본문\0' },
      { noCondition: '\ud800' },
      { noCondition: '<script>1</script>' },
      { tags: ['cpi', ' CPI '] },
      { tags: [] },
      ...[
        'description',
        'yesExplanation',
        'noExplanation',
        'judgementAsOf',
        'delayHandling',
      ].flatMap((item) => [{ [item]: ' ' }, { [item]: undefined }, { [item]: '{year}' }]),
      { backgroundLinks: [] },
      { backgroundLinks: ['https://stats.example/{start}'] },
      { backgroundLinks: ['https://stats.example/?api_key=secret'] },
      { longDelayDays: null },
      { longDelayDays: 0 },
      // The switch condition stands exactly while there is a source to switch to.
      { fallbackCondition: '' },
      { fallbackSources: [] },
      { fallbackSources: [{ name: '한국은행', url: '' }] },
      { fallbackSources: Array(4).fill({ name: '한국은행', url: 'https://bank.example' }) },
      { primarySource: { ...rule.primarySource, name: ' ' } },
      { primarySource: { ...rule.primarySource, name: '기관 {end}' } },
      ...[
        '',
        'javascript:alert(1)',
        'https://user:secret@stats.example',
        'https://stats.example/{start}',
        'https://stats.example/%7Bkey%7D',
        'https://stats.example/?api_key=secret',
        'https://stats.example/;jsessionid=secret',
      ].map((url) => ({ primarySource: { ...rule.primarySource, url } })),
    ]) {
      const invalid = { ...rule, ...patch } as SeriesRule;
      expect(seriesRuleSchema.safeParse(invalid).success).toBe(false);
      expect(() => renderSeriesDraft(invalid, 1, occurrence)).toThrow(z.ZodError);
    }
  });

  it('checks expanded lengths before a rule can be saved for future periods', () => {
    const limit = {
      ...rule,
      title: '가'.repeat(MARKET_TITLE_MAX - 10) + '{end}',
      yesCondition: '{start}'.repeat(MARKET_TEXT_MAX / 10),
    };
    expect(renderSeriesDraft(limit, 1, occurrence).title).toHaveLength(MARKET_TITLE_MAX);
    for (const patch of [
      { title: limit.title + '나' },
      { yesCondition: limit.yesCondition + '나' },
    ]) {
      expect(seriesRuleSchema.safeParse({ ...limit, ...patch }).success).toBe(false);
      expect(() => renderSeriesDraft({ ...limit, ...patch }, 1, occurrence)).toThrow(z.ZodError);
    }
  });

  it('rejects impossible KST dates and disordered or unrepresentable UTC instants', () => {
    for (const patch of [
      { targetStart: '1999-12-31' },
      { targetEnd: '2101-01-01' },
      { targetEnd: '2028-02-30' },
      { targetEnd: '2028-01-31' },
      { scheduledOpenAt: '2028-02-01T00:00:00+09:00' },
      { scheduledOpenAt: '2028-01-31T15:00:00.1234Z' },
      { closeAt: '2028-01-31T15:00:59Z' },
      { scheduledJudgementAt: '2028-02-29T14:59:59.998Z' },
      { scheduledJudgementAt: '2028-02-29T13:59:59.999Z' },
      { eventDeadline: occurrence.scheduledOpenAt },
      { scheduledAnnouncementAt: '2028-02-29T13:59:59Z' },
      { closeAt: '2028-03-01T01:00:00.001Z' },
    ]) {
      const invalid = { ...occurrence, ...patch };
      expect(addSeriesOccurrenceBodySchema.safeParse(invalid).success).toBe(false);
      expect(() => renderSeriesDraft(rule, 1, invalid)).toThrow(z.ZodError);
    }
  });
});

describe('series admin contract (#446)', () => {
  const activate = {
    ...expected,
    action: 'activate',
    repeatable: true,
    sourceConfirmed: true,
    scheduleConfirmed: true,
  };
  const review = { ...expected, action: 'apply', expectedContentVersion: 3, reason: '대조 완료' };

  it('binds writes to the operator and revisions, preventing status or market injection', () => {
    const create = { ...fields, expectedAccountId: 'admin', rule };
    expect(createSeriesBodySchema.parse({ ...create, themeId: id.toUpperCase() }).themeId).toBe(id);
    for (const patch of [
      { expectedAccountId: '' },
      { categoryId: 0 },
      { sourceId: INT4_MAX + 1 },
      { name: '\0' },
      { state: 'active' },
      { rule: { ...rule, marketId: id } },
    ])
      expect(createSeriesBodySchema.safeParse({ ...create, ...patch }).success).toBe(false);

    for (const [schema, body] of [
      [addSeriesOccurrenceBodySchema, occurrence],
      [changeSeriesStateBodySchema, activate],
      [updateSeriesRuleBodySchema, { ...expected, rule }],
      [createSeriesDraftBodySchema, expected],
      [reviewSeriesChangeBodySchema, review],
    ] as const) {
      expect(schema.safeParse(body).success).toBe(true);
      for (const invalid of [
        { expectedAccountId: '' },
        { expectedRevision: undefined },
        { expectedRevision: 0 },
        { expectedRevision: INT4_MAX + 1 },
        { marketId: id },
      ])
        expect(schema.safeParse({ ...body, ...invalid }).success).toBe(false);
    }
  });

  it('requires all three confirmations on activation, including resume', () => {
    expect(seriesStateSchema.options).toEqual(['draft', 'active', 'paused', 'ended']);
    for (const key of ['repeatable', 'sourceConfirmed', 'scheduleConfirmed']) {
      for (const value of [false, 'true', undefined]) {
        expect(changeSeriesStateBodySchema.safeParse({ ...activate, [key]: value }).success).toBe(
          false,
        );
      }
    }
    for (const action of ['pause', 'end']) {
      expect(changeSeriesStateBodySchema.safeParse({ ...expected, action }).success).toBe(true);
      expect(changeSeriesStateBodySchema.safeParse({ ...activate, action }).success).toBe(false);
    }
  });

  it('requires a reason and the reviewed content version for each choice', () => {
    for (const action of ['apply', 'reject']) {
      const body = { ...review, action };
      expect(reviewSeriesChangeBodySchema.parse(body)).toEqual(body);
      for (const invalid of [
        { reason: '  ' },
        { reason: 'x\0' },
        { expectedContentVersion: 0 },
        { expectedContentVersion: undefined },
      ])
        expect(reviewSeriesChangeBodySchema.safeParse({ ...body, ...invalid }).success).toBe(false);
    }
  });

  it('returns the versioned rule and occurrence status without operator fields', () => {
    const at = occurrence.scheduledOpenAt;
    const series = {
      ...fields,
      state: 'active',
      revision: 5,
      ruleVersion: 2,
      id,
      createdAt: at,
      updatedAt: at,
    };
    expect(seriesListSchema.parse({ series: [{ ...series, createdBy: 'admin' }] })).toEqual({
      series: [series],
    });
    for (const marketStatus of [...MARKET_STATUSES, null]) {
      const row = {
        ...occurrence,
        id,
        seriesId: id,
        ruleVersion: 1,
        calendarUpdatedAt: at,
        calendarChange: null,
        draftFailure: marketStatus ? null : 'close_passed',
        draftFailedAt: marketStatus ? null : at,
        autoCreated: false,
        marketId: marketStatus ? id : null,
        marketStatus,
        pendingContentVersion: null,
        pendingRuleVersion: null,
        createdAt: at,
        updatedAt: at,
      };
      const result = seriesDetailSchema.parse({
        series,
        versions: [{ version: 1, rule, createdAt: at }],
        occurrences: [row],
      });
      expect(result.occurrences[0]?.marketStatus).toBe(marketStatus);
      expect(result.occurrences[0]).not.toHaveProperty('expectedAccountId');
    }
  });
});
