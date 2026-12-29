import { describe, expect, it } from 'vitest';
import {
  type IssueArticle,
  independentSources,
  issueGrade,
  matchesCalendar,
  relatedHeadlines,
  wireOrigin,
} from './issue-matching.js';

it.each([
  ['소비자물가 전년 대비 2%↑', '소비자물가 전년 대비 2%↓'],
  ['소비자물가 상승률 .5%', '소비자물가 상승률 5%'],
  ['소비자물가 상승률 -.5%', '소비자물가 상승률 +.5%'],
  ['GDP 전년 대비 ▲3%', 'GDP 전년 대비 ▼3%'],
])('distinguishes direction and scale in %s and %s', (first, second) => {
  expect(relatedHeadlines(first, second)).toBe(false);
});

function article(id: number, fields: Partial<IssueArticle> = {}): IssueArticle {
  const url = 'https://agency' + id + '.example/news/' + id;
  return {
    sourceKind: 'official',
    sourceName: '기관 ' + id,
    sourceId: id,
    title: '교육부 대입 시험 일정 발표',
    url,
    canonicalUrl: url,
    fingerprint: 'fingerprint-' + id,
    excerpt: '운영 계획을 발표했습니다.',
    publishedAt: new Date('2026-11-19T00:00:00Z'),
    ...fields,
  };
}

function evidence(id: number, fields: Partial<IssueArticle> = {}, wire: string | null = null) {
  return { ...article(id, fields), wire };
}

describe('explicit wire attribution', () => {
  it.each([
    ['(서울=연합뉴스) 김기자 기자 = 시험 일정', 'yonhap'],
    ['[연합뉴스] 교육부 발표', 'yonhap'],
    ['연합뉴스: 시험 발표', 'yonhap'],
    ['Seoul, Nov 19 (Yonhap) -- National test', 'yonhap'],
    ['시험 일정 (출처: 연합뉴스)', 'yonhap'],
    ['서울에 도착했습니다. 원문=로이터통신', 'reuters'],
    ['SEOUL (AP) — A statement', 'ap'],
    ['By Jane Smith, The Associated Press', 'ap'],
    ['By Reuters', 'reuters'],
    ['ⓒ연합뉴스 무단 전재 금지', 'yonhap'],
    ['자료입니다. 출처: 로이터 통신', 'reuters'],
    ['The Associated Press — News', 'ap'],
    ['연합뉴스 홍길동 기자 = 관련 자료', 'yonhap'],
    ['[속보] [연합뉴스] 관련 자료', 'yonhap'],
    ['Sources announced it. Credit: AFP', 'afp'],
    ['자료입니다. © 2026 NEWSIS', 'newsis'],
  ])('recognizes %s', (excerpt, origin) => {
    expect(wireOrigin(article(1, { excerpt }))).toBe(origin);
  });

  it('recognizes publisher names and hosts, plus credits beyond the stored excerpt', () => {
    expect(wireOrigin(article(1, { sourceKind: 'wire', sourceName: 'Yonhap News Agency' }))).toBe(
      'yonhap',
    );
    expect(wireOrigin(article(1, { sourceKind: 'wire', sourceName: '다른 통신사' }))).toBe(
      '다른통신사',
    );
    expect(wireOrigin(article(1, { url: 'https://en.yna.co.kr/1' }))).toBe('yonhap');
    expect(wireOrigin(article(1, { title: '[연합뉴스] 교육부 발표' }))).toBe('yonhap');
    expect(wireOrigin(article(1), '본문 '.repeat(300) + 'Source: Reuters')).toBe('reuters');
  });

  it.each([
    '연합뉴스에 따르면 오늘 오후에 공개된다.',
    '연합뉴스 기자들이 읽은 보도자료',
    '발표에는 연합뉴스, 로이터통신도 참석했다.',
    '[사진=연합뉴스] 발표 장면',
    'Reuters reported the figures yesterday.',
    'The AP poll showed a change.',
    'A poll by Reuters showed a change.',
    '출처: 연합뉴스TV',
  ])('ignores mentions and photo credits in %s', (text) => {
    expect(
      wireOrigin(article(1, { title: text, excerpt: text, url: 'https://notyna.co.kr/1' })),
    ).toBeNull();
  });
});

describe('independent reporting and priority (ADR-0215 D8, D38)', () => {
  it('does not turn one official source into grade 3', () => {
    expect(independentSources([])).toBe(0);
    expect(issueGrade(false, false, 0)).toBe(4);
    expect(issueGrade(false, false, independentSources([evidence(1)]))).toBe(4);
    expect(issueGrade(false, false, independentSources([evidence(1), evidence(2)]))).toBe(3);
    expect(issueGrade(false, true, 0)).toBe(2);
    expect(issueGrade(false, true, 4)).toBe(2);
    expect(issueGrade(true, true, 0)).toBe(1);
    expect(issueGrade(true, false, 3)).toBe(1);
  });

  it('joins transitive duplicates even when the bridging rows come last', () => {
    const rows = [
      evidence(1),
      evidence(2, { canonicalUrl: article(1).canonicalUrl + '?utm_source=wire#copy' }),
      evidence(3, { fingerprint: article(2).fingerprint }),
      evidence(4, { sourceId: 3 }),
      evidence(5, { sourceName: '기 관 4' }, '연합뉴스'),
      evidence(6, { excerpt: '(부산=연합뉴스) 후속 보도' }),
      evidence(7, { url: 'https://www.agency6.example/other' }),
    ];
    for (let end = 1; end <= rows.length; end++) {
      expect(independentSources(rows.slice(0, end))).toBe(1);
    }
    expect(independentSources([rows[6]!, rows[2]!, ...rows, evidence(8)])).toBe(2);
    expect(independentSources(rows.reverse())).toBe(1);
  });

  it('counts all manual reports once and a credited wire with its own dispatch', () => {
    const manual = { sourceId: null, sourceKind: 'admin' as const, sourceName: '관리자 입력' };
    const rows = [
      evidence(1, manual),
      evidence(2, manual),
      evidence(3, manual, 'yonhap'),
      evidence(4, { sourceName: '연합뉴스', sourceKind: 'wire' }),
    ];
    expect(independentSources(rows)).toBe(2);
    expect(independentSources([...rows, evidence(5)])).toBe(3);
  });

  it('keeps the Bank of Korea and ECOS below the independent reporting threshold', () => {
    const reports = [
      evidence(1, { sourceName: '한국은행', url: 'https://www.bok.or.kr/press' }),
      evidence(2, {
        sourceName: '한국은행 경제통계시스템(ECOS)',
        url: 'https://ecos.bok.or.kr/data',
      }),
      evidence(3, { sourceName: '통계 API', url: 'https://api.ecos.bok.or.kr/latest' }),
    ];
    expect(independentSources(reports)).toBe(1);
    expect(issueGrade(false, false, independentSources(reports))).toBe(4);
    expect(independentSources([...reports, evidence(4, { url: 'https://fss.or.kr/news' })])).toBe(
      2,
    );
  });

  it.each([
    ['kind.krx.co.kr', 'index.krx.co.kr'],
    ['record.assembly.go.kr', 'likms.assembly.go.kr'],
    ['stat.molit.go.kr', 'molit.go.kr'],
    ['laborstat.moel.go.kr', 'moel.go.kr'],
    ['fta.motir.go.kr', 'motir.go.kr'],
    ['data.kma.go.kr', 'weather.go.kr'],
    ['kopis.or.kr', 'gokams.or.kr'],
    ['kma.go.kr', 'apis.data.go.kr/1360000/VilageFcstInfoService_2.0'],
    ['airkorea.or.kr', 'apis.data.go.kr/B552584/ArpltnInforInqireSvc'],
  ])('counts %s and %s as one publisher even with different source names', (first, second) => {
    expect(
      independentSources([
        evidence(1, { url: 'https://' + first + '/1' }),
        evidence(2, { url: 'https://' + second + '/2' }),
      ]),
    ).toBe(1);
  });

  it('does not join different institutions on a shared suffix or a similar spelling', () => {
    const hosts = [
      'kma.go.kr',
      'notkma.go.kr',
      'stat.molit.go.kr',
      'fta.motir.go.kr',
      'kma.go.kr.example',
    ];
    expect(
      independentSources(hosts.map((host, i) => evidence(i, { url: 'https://' + host }))),
    ).toBe(hosts.length);
  });

  it('distinguishes gateway agencies by code, never just by endpoint or query', () => {
    const endpoint = (path: string) => ({ url: 'https://apis.data.go.kr/' + path });
    expect(
      independentSources([
        evidence(1, endpoint('1000001/items')),
        evidence(2, endpoint('1000001/other?q=1')),
        evidence(3, endpoint('1000002/items')),
        evidence(4, endpoint('B552584/items')),
        evidence(5, endpoint('b552584/other')),
        evidence(6, endpoint('A552584')),
      ]),
    ).toBe(4);
    expect(
      independentSources([
        evidence(1, endpoint('items/1?code=B552584')),
        evidence(2, endpoint('other/2')),
        evidence(3, endpoint('B552584extra/1')),
        evidence(4, endpoint('B55258/2')),
        evidence(5, endpoint('version/1360000')),
      ]),
    ).toBe(1);
  });
});

describe('calendar evidence', () => {
  const event = {
    categoryId: 5,
    respondFrom: new Date('2026-11-19T00:00:00Z'),
    endsAt: new Date('2026-11-20T00:00:00Z'),
    cancelledAt: null,
    keywords: ['수능', '대입 시험'],
    sourceIds: [1, 2],
    title: '교육부 대입 시험',
  };

  it('uses publication from the response start until the end, cancellation and the category', () => {
    expect(matchesCalendar(article(1), 5, event)).toBe(true);
    expect(matchesCalendar(article(1), null, event)).toBe(true);
    expect(matchesCalendar(article(1), 3, event)).toBe(false);
    expect(matchesCalendar(article(1), 5, { ...event, cancelledAt: event.endsAt })).toBe(false);
    for (const publishedAt of [new Date(+event.respondFrom - 1), event.endsAt, new Date(NaN)]) {
      expect(matchesCalendar(article(1, { publishedAt }), 5, event)).toBe(false);
    }
  });

  it('takes any one keyword in the title or full body from any publisher', () => {
    const other = article(1, { title: '별도 발표' });
    expect(matchesCalendar(other, 5, event, '관계 부처의 수능 일정')).toBe(true);
    expect(matchesCalendar(article(3), 5, event)).toBe(true);
    expect(matchesCalendar(article(1, { sourceId: null }), 5, event)).toBe(true);
    // An unrelated notice of a linked source does not count while there are keywords.
    expect(matchesCalendar(other, 5, event)).toBe(false);
    expect(
      matchesCalendar(
        other,
        5,
        { ...event, sourceIds: [], keywords: ['hbM  공급'] },
        'ＨＢＭ\n공급',
      ),
    ).toBe(true);
  });

  it('takes the title or a linked source of an event without keywords', () => {
    const bare = { ...event, keywords: [] };
    const other = article(1, { title: '별도 발표' });
    expect(matchesCalendar(other, 5, bare)).toBe(true);
    expect(matchesCalendar({ ...other, sourceId: 3 }, 5, bare)).toBe(false);
    expect(matchesCalendar({ ...other, sourceId: null }, 5, bare)).toBe(false);
    expect(matchesCalendar(article(3), null, bare)).toBe(true);
    expect(matchesCalendar(article(3), null, { ...bare, title: '기준금리' })).toBe(false);
    expect(matchesCalendar(article(3), null, { ...bare, title: '  ' })).toBe(false);
  });
});

describe('local headline matching', () => {
  it.each([
    ['[속보] 교육부, 수능 연기 검토', '교육부 수능 연기 검토(종합2보)'],
    ['한국은행이 기준금리를 동결', '한국은행 기준금리 동결'],
    ['한국은행 기준금리 동결', '한국은행 기준금리 동결…배경 설명'],
    ['수출액 １,５００억원 달성', '수출액 1500억 원 달성'],
  ])('recognizes a conservative follow-up to %s', (a, b) => {
    expect(relatedHeadlines(a, b)).toBe(true);
    expect(relatedHeadlines(b, a)).toBe(true);
  });

  it.each([
    ['교육부, 수능 연기 검토', '교육부, 수능 연기 철회'],
    ['서울시 하반기 공무원 신규 채용 계획 발표', '부산시 하반기 공무원 신규 채용 계획 발표'],
    ['교육부 2026년 고교 지원 계획 발표', '교육부 2027년 고교 지원 계획 발표'],
    ['기준금리 2.5% 동결', '기준금리 25% 동결'],
    ['수출 증감률 +2% 발표', '수출 증감률 -2% 발표'],
    ['수능 시험 일정 발표', '수능 시험 일정 발표 2차'],
    ['[서울] 공공임대 입주자 모집', '[부산] 공공임대 입주자 모집'],
    ['정부 발표', '정부 발표 정책 설명회'],
    ['[속보]', '...'],
  ])('keeps distinct subjects, values or claims separate for %s', (a, b) => {
    expect(relatedHeadlines(a, b)).toBe(false);
    expect(relatedHeadlines(b, a)).toBe(false);
  });
});
