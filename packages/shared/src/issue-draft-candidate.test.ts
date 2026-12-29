import { describe, expect, it } from 'vitest';
import { FEED_URL_CREDENTIAL_PARAMS } from './allowed-sources.js';
import {
  INT4_MAX,
  MARKET_LONG_DELAY_DAYS_MAX,
  MARKET_TEXT_MAX,
  MARKET_TITLE_MAX,
} from './constants.js';
import {
  isSportsText,
  issueDraftCandidateSchema,
  issueDraftOutputSchema,
  normalizeIssueDraftText,
  type IssueDraftCandidate,
} from './issue-draft-candidate.js';
import { THEME_NAME_MAX } from './themes.js';

const draft: IssueDraftCandidate = {
  title: '2027년 3월 기준금리가 3.5% 이상일까?',
  description: '한국은행이 기준금리를 결정한다. 공식 발표를 기준으로 확인한다.',
  yesExplanation: '기준금리가 3.5% 이상이다.',
  noExplanation: '기준금리가 3.5% 미만이다.',
  yesCondition: '한국은행이 발표한 기준금리가 3.5% 이상이면 YES.',
  noCondition: '공식 발표 수치가 3.5% 미만이면 NO.',
  judgementAsOf: '3월 회의 직후 첫 발표를 따른다.',
  delayHandling: '취소되면 무효, 연기 또는 자료 미발표 시 기한까지 기다린다.',
  primarySourceId: 11,
  fallbackSourceIds: [12, 13],
  fallbackCondition: '1차 출처가 이틀 안에 결과를 발표하지 않으면 통계 발표를 따른다.',
  themeSuggestion: '기준금리',
  tags: ['한국은행', '기준금리'],
  categoryId: 2,
  closeAt: '2027-03-02T00:00:00.000Z',
  eventDeadline: '2027-03-02T02:00:00.000Z',
  scheduledAnnouncementAt: '2027-03-02T02:00:00.000Z',
  scheduledJudgementAt: '2027-03-02T04:00:00.000Z',
  longDelayDays: 7,
};
const valid = (patch: Record<string, unknown>) =>
  issueDraftCandidateSchema.safeParse({ ...draft, ...patch }).success;

describe('issue draft response contract (#441)', () => {
  it('requires all fields in both schemas, including the nullable ones', () => {
    expect(issueDraftCandidateSchema.parse(draft)).toStrictEqual(draft);
    expect(valid({ themeSuggestion: null, scheduledAnnouncementAt: null })).toBe(true);
    // No offered body publishes the result. The open-items check names the missing source.
    expect(valid({ primarySourceId: null, fallbackSourceIds: [], fallbackCondition: null })).toBe(
      true,
    );
    expect(issueDraftOutputSchema.type).toBe('object');
    expect(issueDraftOutputSchema.additionalProperties).toBe(false);
    expect(issueDraftOutputSchema.required.toSorted()).toEqual(Object.keys(draft).sort());
    for (const [key, value] of Object.entries(draft)) {
      const nullable = [
        'themeSuggestion',
        'scheduledAnnouncementAt',
        'primarySourceId',
        'fallbackCondition',
      ].includes(key);
      const typeOf = (item: unknown) => ({
        type: typeof item === 'number' ? 'integer' : 'string',
      });
      const expected = nullable
        ? { anyOf: [typeOf(value), { type: 'null' }] }
        : Array.isArray(value)
          ? { type: 'array', items: typeOf(value[0]) }
          : typeOf(value);
      expect(issueDraftOutputSchema.properties).toHaveProperty(key, expected);
      expect(valid({ [key]: undefined })).toBe(false);
      expect(valid({ [key]: null })).toBe(nullable);
    }
  });

  it('takes a judgement source by its id only, never as an address', () => {
    for (const patch of [
      { primarySourceId: 'https://news.example.org/1' },
      { primarySourceId: 0 },
      { primarySourceId: 1.5 },
      { primarySourceId: INT4_MAX + 1 },
      { fallbackSourceIds: [12, 13, 14] },
      { fallbackSourceIds: ['12'] },
      { primarySource: { name: '통신사', url: 'https://news.example.org/1' } },
    ]) {
      expect(valid(patch), JSON.stringify(patch)).toBe(false);
    }
  });

  it('rejects extra controls, metadata, links and server-derived fields', () => {
    for (const key of [
      'status',
      'createdBy',
      'adminId',
      'approved',
      'marketId',
      'primarySource',
      'backgroundLinks',
      'themeId',
      'scheduledOpenAt',
      'judgementTimeZone',
      'evidence',
    ]) {
      expect(valid({ [key]: true })).toBe(false);
    }
  });

  it('normalizes tag names and enforces a nonempty unique set of at most five', () => {
    const tags = [' 한국은행 ', ' AI  반도체 ', 'GDP', '기준금리', 'S&P500'];
    expect(issueDraftCandidateSchema.parse({ ...draft, tags }).tags).toEqual([
      '한국은행',
      'AI 반도체',
      'GDP',
      '기준금리',
      'S&P500',
    ]);
    for (const invalid of [
      [],
      [...tags, 'KOSPI'],
      ['#AI'],
      ['AI', ' ai '],
      ['금리 발표', '금리  발표'],
      ['한국은행', '한국은행'.normalize('NFD')],
      ['a'.repeat(21)],
      [null],
      [4],
    ]) {
      expect(valid({ tags: invalid })).toBe(false);
    }
  });

  it('bounds identifiers, durations and every plain-text field', () => {
    expect(valid({ categoryId: INT4_MAX, longDelayDays: MARKET_LONG_DELAY_DAYS_MAX })).toBe(true);
    for (const bad of [0, -1, 1.5, '1', INT4_MAX + 1])
      expect(valid({ categoryId: bad })).toBe(false);
    for (const bad of [0, -1, 2.5, '1', MARKET_LONG_DELAY_DAYS_MAX + 1]) {
      expect(valid({ longDelayDays: bad })).toBe(false);
    }
    for (const key of [
      'title',
      'description',
      'yesExplanation',
      'noExplanation',
      'yesCondition',
      'noCondition',
      'judgementAsOf',
      'delayHandling',
      'themeSuggestion',
    ]) {
      const max =
        key === 'title'
          ? MARKET_TITLE_MAX
          : key === 'themeSuggestion'
            ? THEME_NAME_MAX
            : MARKET_TEXT_MAX;
      expect(valid({ [key]: '가'.repeat(max) })).toBe(true);
      for (const bad of [
        '가'.repeat(max + 1),
        '   ',
        '자료\0',
        '\ud800',
        '프로야구',
        'link.example.org',
      ]) {
        expect(valid({ [key]: bad })).toBe(false);
      }
    }
    expect(valid({ themeSuggestion: '주제\n설명' })).toBe(false);
    expect(valid({ title: '질문\n설명' })).toBe(false);
  });

  it('checks UTC storage bounds and compares the same whole minutes as market writes', () => {
    for (const key of [
      'closeAt',
      'eventDeadline',
      'scheduledAnnouncementAt',
      'scheduledJudgementAt',
    ]) {
      for (const bad of [
        '0099-12-31T23:59:00Z',
        '2027-02-30T01:00:00Z',
        '2027-03-02',
        '2027-03-02T02:00:00+09:00',
      ]) {
        expect(valid({ [key]: bad })).toBe(false);
      }
    }
    expect(valid({ closeAt: '2027-03-02T02:01:00Z' })).toBe(false);
    expect(valid({ scheduledJudgementAt: '2027-03-02T01:59:00Z' })).toBe(false);
    expect(valid({ scheduledAnnouncementAt: null, closeAt: '2027-03-02T04:01:00Z' })).toBe(false);
    expect(
      valid({ closeAt: '2027-03-02T02:00:59Z', scheduledJudgementAt: '2027-03-02T02:00:00Z' }),
    ).toBe(true);
  });

  it.each([
    '미국 달러 환율이 종가 기준으로 1,400원 이상일까?',
    '영업이익이 연간 누적으로 12,345,678달러를 넘을까?',
    '코스피가 종가로 3,000.50 이상일까?',
    '최종 지수는 발표 수치 기준으로 100 미만이면 NO.',
    '마감가 기준으로 1200 원 이상이면 YES.',
    '기준금리가 종가 기준으로 3.5% 이상일까?',
    '최종 수치가 전년 대비 기준으로 10%를 넘을까?',
    '코스피가 종가로 3000을 넘을까?',
    '코스피가 종가로 3000을 밑돌까?',
    '코스피가 종가로 3000을 웃돌까?',
    '한국은행 공시 기준금리 3.5% 이상일까?',
    '한국은행 공시 기준금리 3 이상일까?',
    '환율이 종가로 1400원 이상일까?',
    '발표 지수가 마감가 기준으로 100이상이면 YES.',
  ])('distinguishes Korean numerical thresholds from road addresses (%s)', (title) => {
    expect(valid({ title, yesCondition: title })).toBe(true);
  });

  it.each([
    '기사 https://example.org/path',
    'www.example.org',
    '//example.org/path',
    'https%253A%252F%252Fexample.org',
    'ｈｔｔｐｓ：／／example.org',
    '127.0.0.1:8080',
    '[::1]',
    'javascript:alert(1)',
    '<a href="/another">참고</a>',
    '[자료](/another)',
    '{"password":"example"}',
    'apiKey=abc',
    'to%EF%BB%BFken=example',
    'to%25EF%25BB%25BFken=example',
    'N%EF%BB%BFBA',
    'Bearer test',
    '개인 name@example.org',
    'name%40example.org',
    '(010) 1234-5678',
    '＋８２（０）１０ １２３４ ５６７８',
    '서울시 중구 세종대로 110',
    '행사 장소는 서울시 중구 세종대로 110.',
    '서울시 강남구 테헤란로 123에서 열린다.',
    '강남구 테헤란로 123은 행사장이다.',
    '서울시 중구 세종대로 110으로 이동한다.',
    '주소는 세종대로 110입니다.',
    '세종대로 110: 행사장',
    '주소는 세종대로 110。',
    '행사는 서울시 강남구 테헤란로 123-4에서 열립니다.',
    encodeURIComponent('행사장은 서울시 강남구 테헤란로 123이다.'),
    '주소는 서울시 중구 세종대로 110, 4층',
    '경기도 성남시 분당구 판교역로 166',
    '서울시 강남구 테헤란로 123,101호',
    '서울시 강남구 테헤란로 123,102동 304호',
    '역삼로7길 12-3번지',
    '서울시 중구 세종대로%20110',
    '서울 강남구 역삼동 123-4',
    '서울 강남구 역삼동 123-4에 있다.',
    '주소는 서울 강남구 역삼동 123-4.',
  ])('rejects pasted links, private details and credentials (%s)', (description) => {
    expect(valid({ description })).toBe(false);
  });

  it.each([...FEED_URL_CREDENTIAL_PARAMS, 'OC', 'appId', 'app-id', 'auth_token', 'sitePassw0rd'])(
    'rejects the feed credential %s in plain text and encoded JSON',
    (key) => {
      expect(valid({ description: key + '=example' })).toBe(false);
      const json = JSON.stringify({ [key]: 'example' });
      expect(valid({ yesCondition: encodeURIComponent(encodeURIComponent(json)) })).toBe(false);
    },
  );

  it('inspects each output field and keeps unrelated parameters', () => {
    expect(valid({ title: '서비스 ‘ＯＣ’＝example' })).toBe(false);
    expect(valid({ themeSuggestion: 'app%49d%3Dexample' })).toBe(false);
    expect(valid({ tags: ['service=example'] })).toBe(false);
    expect(valid({ description: 'keyword=금리, page=1, type=공고' })).toBe(true);
  });

  it('shares bounded decoding with the provider without rewriting the stored text', () => {
    const body = '“반기 \u200b수치”는 ３.５％다.';
    const encoded = encodeURIComponent(encodeURIComponent(encodeURIComponent(body)));
    expect(normalizeIssueDraftText(encoded)).toBe('반기 수치는 3.5%다.');
    expect(normalizeIssueDraftText('app%22%49d%3Dexample')).toBe('appId=example');
    expect(issueDraftCandidateSchema.parse({ ...draft, description: encoded }).description).toBe(
      encoded,
    );
    for (const bad of [encodeURIComponent(encoded), '%ff', '%00', '\ud800']) {
      expect(normalizeIssueDraftText(bad)).toBeNull();
      expect(valid({ description: bad })).toBe(false);
    }
  });

  it('checks normalized tag text for links and sports, too', () => {
    expect(valid({ tags: ['테크', 'example.org'] })).toBe(false);
    expect(valid({ tags: ['KBO'] })).toBe(false);
  });
});

describe('sports aliases and generated subjects (#441)', () => {
  it.each([
    'sports',
    'pro-sports-news',
    'WorldSports',
    'eSports',
    'sport',
    'international-football',
    'K-리그',
    'K League 1',
    '프로 야구',
    '한화 이글스의 다음 경기',
    'LG트윈스',
    '두산베어스',
    '손흥민이 다음 경기에 출전할까?',
    '한국 대표팀 결승 진출',
    '잉글랜드 프리미어 리그',
    'MLB',
    'nba-playoffs',
    'ＫＢＯ',
    '스\u200b포츠',
    '스 포 츠',
    '토트넘 홋스퍼',
    'FC 서울',
    'Hanwha Eagles',
    'Liverpool FC',
    'PSG',
    '수영에서 금메달을 딸까?',
    'FIFA 월드컵',
    'LA 다저스',
    'KIA 타이거즈',
    '아시안 게임',
    '한국시리즈',
  ])('identifies %s', (text) => {
    expect(isSportsText(text)).toBe(true);
    expect(valid({ title: text })).toBe(false);
  });

  it.each([
    '경기도 경제 경기 전망',
    '경기 부양책 발표',
    '경기',
    '영화감독의 신작 개봉',
    '드라마 시즌 2 공개',
    '한화에어로스페이스와 LG전자 실적',
    '기아 EV3 출시',
    '수영구청의 공고',
    '문화체육관광부',
    'AI 데이터 수출',
    'financial-reports',
    'transportation',
    'sportswear',
    'economic-outlook',
    '서울 올림픽공원에서 콘서트 개최',
    '게임 업계 실적',
    '이용자 참여 유도 방안',
  ])('allows unrelated public subjects (%s)', (title) => {
    expect(isSportsText(title)).toBe(false);
    expect(valid({ title })).toBe(true);
  });
});
