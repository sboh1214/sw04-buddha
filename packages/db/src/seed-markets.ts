import {
  type AnyCategorySlug,
  DEFAULT_JUDGEMENT_TIME_ZONE,
  type MarketSource,
  floorToMinute,
} from '@buddha/shared';

/**
 * The seed's market copy, apart from seed.ts so a unit test can read it without running the
 * CLI (seed-markets.test.ts).
 */
export interface SeedMarket {
  /** Almost always a leaf: a card's header names it, and the parent lists it too. */
  category: AnyCategorySlug;
  slug: string;
  /**
   * 질문: a comparison word it has is one of its YES condition's — '넘을까?' and '이상일까?' differ
   * (N07 §4.1; the 자동 검증's `titleComparison`, ADR-0224).
   */
  title: string;
  /**
   * The rule items (#23, ADR-0097; RULE_ITEMS of @buddha/shared, in its order), each written the
   * way the admin entry would store it (trimmed, within its limits) and together passing the
   * open-items check: a reviewer checks them and approves the draft (N03 §2; #78, ADR-0099).
   * 배경: two to four sentences on what the question is about (N07 §4.1 '확인된 사실 위주
   * 2~4문장'; `backgroundSentences`), from facts in the market's own items (ADR-0227 decision 7).
   */
  description: string;
  /** YES 조건: the YES criterion and its boundary. */
  yesCondition: string;
  /** NO 조건: the NO side, and what not happening by the event deadline means. */
  noCondition: string;
  /**
   * 사건 기한 (#172 item 8) as an ISO-8601 instant (UTC; the KST wall-clock time is in the entry's
   * comment): the deadline the rule names, or the end of the period it measures.
   */
  eventDeadline: string;
  /** 1차 출처: one official source, a name and an https address. */
  primarySource: MarketSource;
  /** 대체 출처 in priority order, only where the rule names one; none reads '없음'. */
  fallbackSources: readonly MarketSource[];
  /** 전환 조건: when the judgement moves to a 대체 출처; blank while there is none. */
  fallbackCondition: string;
  /** 장기 지연 기한 in days after the scheduled judgement: 14, or 30 for a source that is slow. */
  longDelayDays: number;
  /**
   * 취소·연기·자료 미발표 처리 (ADR-0221): waiting for a late source with SEED_RULE_NO_DELAY_NO,
   * what happens at the long-delay deadline, the VOID switch criteria, and what the event or its
   * source being cancelled, postponed or never publishing means (N03 §4; M15-D13, the 자동 검증's
   * `exceptionCases`; each by the rules the market already follows, ADR-0227 decision 7 and I-11).
   * VOID's payout is not here: one rule for every market (#173 item 9).
   */
  delayHandling: string;
  /**
   * 태그 (#17, ADR-0093 decision 2 #172 item 2): MARKET_TAGS_MIN..MARKET_TAGS_MAX names in the
   * order the detail shows them, each already as `normalizeTagName` leaves it (what is written
   * here is the spelling stored when the seed makes the tag), no two the same tag. Shared across
   * markets where the subject is ('서울', '기상청', '통계청'): one tag, every market of it.
   */
  tags: readonly string[];
  /**
   * `close_at` as an ISO-8601 instant (UTC; the KST wall-clock time is in the entry's comment).
   * Absolute, never relative to the seed time: each rule names an absolute cutoff, and trading
   * has to stop before the outcome is public (the slug is the idempotency key, so only the
   * first seed counts).
   */
  closeAt: string;
  /**
   * 발표 예정 시각 (#22, ADR-0098; ADR-0093 decision 2 #172 item 13) as an ISO-8601 instant (UTC;
   * the KST wall-clock time and the publisher's calendar it is taken from are in the entry's
   * comment), or null for '없음': the source has no scheduled release — checked with the
   * publisher, never assumed. A release dated without an hour is 00:00 KST of that date, the day's
   * earliest instant, so the 선행 마감 check (`market.lead_close_gap`) errs on the safe side. The
   * close leads each one by at least the 60 minutes the design proposes for the gap.
   */
  scheduledAnnouncementAt: string | null;
  /**
   * 예정 판정 시각 (#22) as an ISO-8601 instant, by one rule of the seed's (ADR-0098 구현의 선택):
   * 10:00 KST on the first weekday that is not a Korean public holiday after the later of 사건
   * 기한 and the announcement; a weekday more where the publisher states no hour for a dated
   * release or for the data; and for a source with no calendar whose data has appeared later than
   * that plus `longDelayDays`, after its latest observed first appearance, so an ordinary
   * publication does not reach the long delay. So it is at or after the close and 사건 기한 (#172
   * item 12, owner answer 2026-10-31 A1), and the long delay counts from it (#172 item 10).
   */
  scheduledJudgementAt: string;
  /** 판정 기준 시간대 (#172 item 11): DEFAULT_JUDGEMENT_TIME_ZONE for every one, Korean events. */
  judgementTimeZone: string;
}

/** One minute in milliseconds. */
const MINUTE_MS = 60_000;

/**
 * A seed market's 예정 개장 시각 (#22, ADR-0098): the one seed time relative to the run, so not a
 * `SeedMarket` literal. `now` — the run's database clock (`seedMarkets` in seed.ts, ADR-0027) —
 * floored to the minute: a scheduled open already passed, so the approval opens the draft at once
 * (ADR-0093 decision 2 #172 item 6: past at the approval, it opens at once — #21, ADR-0100). For a
 * stale seed whose close is not after that minute, the minute before the close instead, so it
 * stays before the close (`markets_open_before_close_check`): such a draft cannot open anyway —
 * its close has passed, so it cannot be submitted for review, and the seed's staleness report
 * says so. The close stays absolute (Q-M3-4).
 */
export function seedScheduledOpenAt(closeAt: Date, now: Date): Date {
  return new Date(
    Math.min(floorToMinute(now.getTime()), floorToMinute(closeAt.getTime()) - MINUTE_MS),
  );
}

/**
 * The clause every seed market's 취소·연기·자료 미발표 처리 carries: a source that publishes late keeps
 * the market waiting for its judgement, and lateness alone never makes it NO (N03 §4). A NO for an
 * event that did not happen by its deadline is a different thing and stays (N03 §2): the NO
 * condition says it against the 사건 기한 (#172 item 8).
 */
export const SEED_RULE_NO_DELAY_NO = '늦어진 것만으로 NO로 판정하지 않습니다.';

/**
 * 14 markets, 2-3 per top-level category (PLAN 13 M3's 12, plus 주택 and 일자리 with the second
 * level), each with every rule item (#23, ADR-0097): the YES criterion and its boundary, the NO
 * side against the event deadline, one official source (and a fallback only where the rule names
 * one), the long-delay deadline and what a delay, a VOID and a cancelled event mean — and its
 * times (#22, ADR-0098): the publisher's scheduled release or '없음', the scheduled judgement and
 * the judgement zone. The seed inserts them as drafts for a reviewer to check and approve (N03
 * §2, #125; #78). The slug is the idempotency key of the seed: a market whose slug exists is left
 * exactly as it is, copy and tags included — an admin may have edited it, and the seed never
 * overwrites (Q-M3: copy refresh cadence) — except for the items it never had (`seedMarkets` in
 * seed.ts: tags, #17; the rule items, #23; the times, #22).
 *
 * Seven of them have passed their close as of 2026-12-04 (bok, cpi, the November apartment
 * price, unemployment, first snow, October rain, November cold; Q-M3-4): their times are still the
 * true schedule of the event they ask about.
 *
 * Then 41 Korean markets on events still open on 2026-12-04 (ADR-0209), for the deployed site
 * to have real markets to open: economy, 정치, 스포츠, entertainment, tech, weather and culture,
 * each event, name, figure and schedule checked against its publisher on that day, closing from
 * 2026-12-15 to 2027-03-31. They follow the same rules as the 14 — drafts, every rule item and
 * time, no liquidity setting — and an operator still checks and approves each before it opens.
 */
export const SEED_MARKETS: readonly SeedMarket[] = [
  {
    category: 'rates',
    slug: 'bok-october-rate-cut-2026',
    title: '10월 한국은행 금융통화위원회에서 기준금리가 인하될까?',
    description:
      '한국은행 금융통화위원회는 한 해에 여덟 번 통화정책방향 결정회의를 열어 기준금리를 정합니다. 2026년 10월 회의는 10월 22일로 잡혀 있습니다. 이 시장은 그 회의에서 기준금리가 내려갈지를 묻습니다.',
    yesCondition:
      '2026년 10월 정례 통화정책방향 결정회의에서 한국은행 기준금리가 직전 결정 대비 인하되면 YES로 판정합니다.',
    noCondition:
      '동결이나 인상은 NO입니다. 사건 기한(2026년 10월 31일, KST)까지 10월 결정회의가 열리지 않으면 NO로 판정합니다.',
    // 2026-10-31 23:59:59 KST: the rule's own deadline.
    eventDeadline: '2026-10-31T14:59:59Z',
    primarySource: { name: '한국은행 보도자료(통화정책방향)', url: 'https://www.bok.or.kr' },
    fallbackSources: [],
    fallbackCondition: '',
    longDelayDays: 14,
    delayHandling:
      '결정 결과의 발표가 늦어지면 발표를 기다려 판정하며, 발표가 늦어진 것만으로 NO로 판정하지 않습니다. 예정 판정 시각부터 장기 지연 기한이 지나도 10월 결정회의의 결과가 발표되지 않아 확인할 수 없으면 무효(VOID)로 판정합니다. 결정회의가 연기되어도 사건 기한 안에 열리면 그 회의의 결정으로 판정하고, 회의가 취소되거나 사건 기한 뒤로 연기되어 기한 안에 열리지 않으면 NO로 판정합니다.',
    tags: ['기준금리', '한국은행', '금통위'],
    // 2026-10-21 23:59:59 KST: the October MPC meeting is on 2026-10-22 (BOK 2026 schedule).
    closeAt: '2026-10-21T14:59:59Z',
    // 2026-10-22 10:30 KST: the 통화정책방향 release, "10.22(목) 10:30경" in BOK's 주간 보도계획
    // (잠정) for 2026.10.19~10.26, BOK's own approximate time:
    // https://www.bok.or.kr/portal/bbs/P0001726/view.do?nttId=11065650&menuNo=200039
    scheduledAnnouncementAt: '2026-10-22T01:30:00Z',
    // 2026-11-02 10:00 KST (Mon): the first weekday 10:00 after the 10-31 deadline. Stale — the
    // close passed before #22 (Q-M3-4) — but still the event's true schedule.
    scheduledJudgementAt: '2026-11-02T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'prices',
    slug: 'cpi-september-2026-above-2pct',
    title: '9월 소비자물가 상승률(전년 동월 대비)이 2.0% 이상으로 발표될까?',
    description:
      '통계청은 매달 초 전달의 소비자물가동향을 발표합니다. 소비자물가지수의 전년동월비 상승률은 물가가 1년 전 같은 달보다 얼마나 올랐는지를 보여 줍니다. 이 시장은 2026년 9월의 상승률이 2.0% 이상인지를 묻습니다.',
    yesCondition:
      "통계청 '2026년 9월 소비자물가동향'의 소비자물가지수 전년동월비 상승률이 2.0% 이상이면 YES로 판정합니다. 처음 공표된 값으로 판정하며 이후 정정치는 반영하지 않습니다.",
    noCondition: '사건 기한(2026년 9월 30일, KST)까지인 9월의 상승률이 1.9% 이하이면 NO입니다.',
    // 2026-09-30 23:59:59 KST: end of the month being measured.
    eventDeadline: '2026-09-30T14:59:59Z',
    primarySource: { name: '통계청 소비자물가동향 보도자료', url: 'https://kostat.go.kr' },
    fallbackSources: [],
    fallbackCondition: '',
    longDelayDays: 14,
    delayHandling:
      '공표가 늦어지면 공표를 기다려 판정하며, 공표가 늦어진 것만으로 NO로 판정하지 않습니다. 9월 물가는 그달의 조사로 정해지며 공표는 사건 기한 뒤에 나옵니다. 공표일이 연기되어도 같은 자료를 기다려 판정합니다. 예정 판정 시각부터 장기 지연 기한이 지나도 9월 소비자물가동향이 공표되지 않거나, 통계 작성이 취소되거나 지수 개편 등으로 전년동월비 상승률이 나오지 않으면 무효(VOID)로 판정합니다.',
    tags: ['물가', 'CPI', '통계청'],
    // 2026-09-30 23:59:59 KST: the September CPI release lands in the first days of October.
    closeAt: '2026-09-30T14:59:59Z',
    // 2026-10-02 08:00 KST: "10.02.(금) 08:00 2026년 9월 소비자물가동향" in 국가데이터처 (formerly
    // 통계청; kostat.go.kr now redirects to mods.go.kr) 2026년 10월 보도계획:
    // https://www.mods.go.kr/newsPln.es?mid=a10305000000&bid=&oa_mm=10&act=list
    scheduledAnnouncementAt: '2026-10-01T23:00:00Z',
    // 2026-10-02 10:00 KST (Fri): the first weekday 10:00 after the release. Stale (Q-M3-4), but
    // still the event's true schedule.
    scheduledJudgementAt: '2026-10-02T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'fx',
    slug: 'krw-usd-yearend-2026-above-1400',
    title: '올해 마지막 거래일 원/달러 환율 종가가 1,400원 이상일까?',
    description:
      '원/달러 환율 종가는 서울외환시장의 주간 거래가 끝나는 15:30의 환율입니다. 2026년 서울외환시장의 마지막 거래일은 12월 30일입니다(12월 31일은 연말 휴장). 이 시장은 한 해를 마치는 그날의 종가를 묻습니다.',
    yesCondition:
      '2026년 서울외환시장 마지막 거래일의 원/달러 환율 종가(15:30 기준 종가, 매매기준율 아님)가 1,400.0원 이상이면 YES로 판정합니다.',
    noCondition:
      '사건 기한(2026년 12월 30일 15:30, KST)인 마지막 거래일의 종가가 1,399.9원 이하이면 NO입니다.',
    // 2026-12-30 15:30 KST: the last trading day's close.
    eventDeadline: '2026-12-30T06:30:00Z',
    primarySource: {
      name: '한국은행 경제통계시스템(ECOS) 원/달러 환율 종가',
      url: 'https://ecos.bok.or.kr',
    },
    fallbackSources: [{ name: '서울외국환중개 환율 고시', url: 'https://www.smbs.biz' }],
    fallbackCondition:
      '1차 출처에서 마지막 거래일의 15:30 종가를 확인할 수 없으면 서울외국환중개가 고시한 그날 종가로 판정합니다.',
    longDelayDays: 14,
    delayHandling:
      '종가 게시가 늦어지면 게시를 기다려 판정하며, 게시가 늦어진 것만으로 NO로 판정하지 않습니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에도 그날 종가가 게시되지 않아 확인할 수 없으면 무효(VOID)로 판정합니다. 휴장일이 바뀌거나 예정된 거래일의 개장이 취소되어 마지막 거래일이 앞당겨지면 그날의 종가로 판정하고, 사건 기한 뒤로 미뤄지면 무효(VOID)로 판정합니다.',
    tags: ['환율', '원·달러', '외환시장'],
    // 2026-12-29 23:59:59 KST: 2026-12-31 is the year-end market holiday, so the last trading
    // day is 2026-12-30 and trading here stops before it opens.
    closeAt: '2026-12-29T14:59:59Z',
    // 2026-12-30 15:30 KST: the 서울외환시장 close the rule names is the result itself.
    scheduledAnnouncementAt: '2026-12-30T06:30:00Z',
    // 2026-12-31 10:00 KST (Thu): the first weekday 10:00 after the close it judges; the year-end
    // market holiday is not a public holiday.
    scheduledJudgementAt: '2026-12-31T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'housing',
    slug: 'seoul-apartment-price-november-2026-up',
    title: '11월 서울 아파트 매매가격지수가 전월 대비 상승할까?',
    description:
      '한국부동산원은 매달 전국주택가격동향조사를 발표하며, 지역별 아파트 매매가격지수의 전월 대비 변동률을 싣습니다. 2026년 11월 조사 결과는 12월 중순에 나올 예정입니다. 이 시장은 11월 서울 아파트 매매가격지수가 10월보다 올랐는지를 묻습니다.',
    yesCondition:
      "한국부동산원 '2026년 11월 전국주택가격동향조사'에서 서울 아파트 매매가격지수의 전월 대비 변동률이 0.00%를 초과하면 YES로 판정합니다. 처음 공표된 값으로 판정하며 이후 정정치는 반영하지 않습니다.",
    noCondition:
      '사건 기한(2026년 11월 30일, KST)까지인 11월의 변동률이 0.00% 이하(보합·하락)이면 NO입니다.',
    // 2026-11-30 23:59:59 KST: end of the month being measured.
    eventDeadline: '2026-11-30T14:59:59Z',
    primarySource: { name: '한국부동산원 전국주택가격동향조사', url: 'https://www.reb.or.kr' },
    fallbackSources: [],
    fallbackCondition: '',
    longDelayDays: 14,
    delayHandling:
      '공표가 늦어지거나 공표일이 연기되면 공표를 기다려 판정하며, 공표가 늦어진 것만으로 NO로 판정하지 않습니다. 11월 변동률은 그달의 조사로 정해지며 공표는 사건 기한 뒤에 나옵니다. 예정 판정 시각부터 장기 지연 기한이 지나도 11월 조사 결과가 공표되지 않아 확인할 수 없거나, 조사가 취소되거나 방식이 바뀌어 서울 아파트 매매가격지수의 전월 대비 변동률이 나오지 않으면 무효(VOID)로 판정합니다.',
    tags: ['아파트', '부동산', '서울', '한국부동산원'],
    // 2026-11-30 23:59:59 KST: the November survey is published in mid-December.
    closeAt: '2026-11-30T14:59:59Z',
    // 2026-12-15 00:00 KST, a date with no hour: 한국부동산원's 통계공표일정 lists "2026년 11월
    // 전국주택가격동향조사(월간)" on 2026-12-15 (공표시기 익월 15일, 휴일이면 그 다음날) and states no
    // time, so the day's earliest instant:
    // https://www.reb.or.kr/r-one/portal/compose/scheduleStatsPage.do
    scheduledAnnouncementAt: '2026-12-14T15:00:00Z',
    // 2026-12-16 10:00 KST (Wed): a weekday after the release date, which states no hour.
    scheduledJudgementAt: '2026-12-16T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'jobs',
    slug: 'unemployment-october-2026-below-3pct',
    title: '10월 실업률(계절조정)이 3.0% 미만으로 발표될까?',
    description:
      '통계청은 매달 전달의 고용동향을 발표하며, 10월 고용동향은 11월 둘째 주쯤 나옵니다. 계절조정 실업률은 계절마다 되풀이되는 변동을 덜어 낸 실업률이라 달마다 견주기 좋습니다. 이 시장은 2026년 10월의 계절조정 실업률이 3.0% 미만인지를 묻습니다.',
    yesCondition:
      "통계청 '2026년 10월 고용동향'의 계절조정 실업률이 3.0% 미만이면 YES로 판정합니다. 처음 공표된 값으로 판정하며 이후 정정치는 반영하지 않습니다.",
    noCondition:
      '사건 기한(2026년 10월 31일, KST)까지인 10월의 계절조정 실업률이 3.0% 이상이면 NO입니다.',
    // 2026-10-31 23:59:59 KST: end of the month being measured.
    eventDeadline: '2026-10-31T14:59:59Z',
    primarySource: { name: '통계청 고용동향 보도자료', url: 'https://kostat.go.kr' },
    fallbackSources: [],
    fallbackCondition: '',
    longDelayDays: 14,
    delayHandling:
      '공표가 늦어지거나 공표일이 연기되면 공표를 기다려 판정하며, 공표가 늦어진 것만으로 NO로 판정하지 않습니다. 10월 실업률은 그달의 조사로 정해지며 공표는 사건 기한 뒤에 나옵니다. 예정 판정 시각부터 장기 지연 기한이 지나도 10월 고용동향이 공표되지 않아 확인할 수 없거나, 조사가 취소되거나 계절조정 실업률이 나오지 않으면 무효(VOID)로 판정합니다.',
    tags: ['실업률', '고용', '통계청'],
    // 2026-10-31 23:59:59 KST: the October release lands in the second week of November.
    closeAt: '2026-10-31T14:59:59Z',
    // 2026-11-11 08:00 KST: "11.11.(수) 08:00 2026년 10월 고용동향" in 국가데이터처 2026년 11월
    // 보도계획: https://www.mods.go.kr/newsPln.es?mid=a10305000000&bid=&oa_mm=11&act=list
    scheduledAnnouncementAt: '2026-11-10T23:00:00Z',
    // 2026-11-11 10:00 KST (Wed): the first weekday 10:00 after the release. Stale from its
    // 10-31 close (Q-M3-4), but still the event's true schedule.
    scheduledJudgementAt: '2026-11-11T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'rain',
    slug: 'seoul-first-snow-before-nov-20-2026',
    title: '서울의 올해 첫눈이 11월 20일 이전에 관측될까?',
    description:
      '서울의 첫눈은 겨울을 앞두고 기상청 서울 관측소(종로구 송월동)에서 처음 관측된 눈입니다. 쌓이지 않고 녹아도 관측되면 첫눈으로 기록됩니다. 이 시장은 2026년 서울의 첫눈이 11월 20일 전에 관측될지를 묻습니다.',
    yesCondition:
      '기상청이 발표하는 2026년 서울(종로구 송월동 관측소) 첫눈 관측일이 11월 19일 이전(19일 포함)이면 YES로 판정합니다. 진눈깨비도 기상청이 첫눈으로 발표하면 인정하며, 판정은 관측일 기준입니다.',
    noCondition:
      '사건 기한(2026년 11월 19일, KST)까지 서울에서 첫눈이 관측되지 않으면 NO로 판정합니다.',
    // 2026-11-19 23:59:59 KST: the rule's own deadline, the 19th included.
    eventDeadline: '2026-11-19T14:59:59Z',
    primarySource: { name: '기상청 기상자료개방포털', url: 'https://data.kma.go.kr' },
    fallbackSources: [],
    fallbackCondition: '',
    longDelayDays: 14,
    delayHandling:
      '관측 발표가 늦어지거나 미뤄지면 발표를 기다려 판정하며, 관측 발표가 늦어진 것만으로 NO로 판정하지 않습니다. 사건 기한 안에 관측된 첫눈은 발표가 기한 뒤에 나와도 인정합니다. 예정 판정 시각부터 장기 지연 기한이 지나도 기상청의 관측 자료가 공개되지 않아 첫눈 관측 기록을 확인할 수 없거나, 관측이 중단되거나 자료 공개가 취소되어 사건 기한까지의 첫눈 여부를 정할 수 없으면 무효(VOID)로 판정합니다.',
    tags: ['첫눈', '서울', '기상청'],
    // 2026-11-20 00:00 KST: the rule's own cutoff.
    closeAt: '2026-11-19T15:00:00Z',
    // 없음: a first snow is an observation KMA reports when it happens, on no calendar.
    scheduledAnnouncementAt: null,
    // 2026-11-20 10:00 KST (Fri): the first weekday 10:00 after the 11-19 deadline.
    scheduledJudgementAt: '2026-11-20T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'rain',
    slug: 'seoul-october-2026-rain-above-50mm',
    title: '10월 서울 월 강수량이 50mm를 넘을까?',
    description:
      '기상청은 서울 관측소(지점 번호 108)의 강수량을 기상자료개방포털에 날마다, 달마다 공개합니다. 10월의 월합계 강수량은 그달 1일부터 31일까지 내린 비와 눈의 합계입니다. 이 시장은 2026년 10월 서울의 월합계 강수량이 50mm를 넘을지를 묻습니다.',
    yesCondition:
      '기상자료개방포털의 서울(108) 관측소 2026년 10월 월합계 강수량이 50.0mm를 초과하면 YES로 판정합니다.',
    noCondition:
      '사건 기한(2026년 10월 31일, KST)까지인 10월의 월합계 강수량이 50.0mm 이하이면 NO입니다.',
    // 2026-10-31 23:59:59 KST: end of the month being measured.
    eventDeadline: '2026-10-31T14:59:59Z',
    primarySource: { name: '기상자료개방포털 월자료', url: 'https://data.kma.go.kr' },
    fallbackSources: [{ name: '기상자료개방포털 일자료', url: 'https://data.kma.go.kr' }],
    fallbackCondition:
      '2026년 11월 15일(KST)이 지나도 1차 출처에서 10월 월자료를 확인할 수 없으면 대체 출처의 10월 1일~31일 일강수량 합계로 판정합니다.',
    longDelayDays: 30,
    delayHandling:
      '자료 공개가 늦어지거나 연기되면 공개를 기다려 판정하며, 공개가 늦어진 것만으로 NO로 판정하지 않습니다. 예정 판정 시각부터 장기 지연 기한이 지나도 월자료와 일자료 어느 쪽에도 10월 강수량이 공개되지 않아 확인할 수 없거나, 자료 공개가 취소되거나 관측이 빠진 날 때문에 50.0mm 초과 여부를 정할 수 없으면 무효(VOID)로 판정합니다.',
    tags: ['강수량', '서울', '기상청'],
    // 2026-10-31 23:59:59 KST: end of the month being measured.
    closeAt: '2026-10-31T14:59:59Z',
    // 없음: KMA's portal publishes the data on no calendar; its ASOS page states only "전일 자료는
    // 당일 10시 이후 확인 가능": https://data.kma.go.kr/data/grnd/selectAsosRltmList.do?pgmNo=36
    scheduledAnnouncementAt: null,
    // 2026-11-02 10:00 KST (Mon): the first weekday 10:00 after the 10-31 deadline. Stale from its
    // 10-31 close (Q-M3-4), but still the event's true schedule.
    scheduledJudgementAt: '2026-11-02T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'temperature',
    slug: 'seoul-november-2026-below-minus-5',
    title: '11월 중 서울 일 최저기온이 영하 5도 이하로 내려가는 날이 있을까?',
    description:
      '기상청은 서울 관측소(지점 번호 108)의 일 최저기온을 기상자료개방포털에 날마다 공개합니다. 11월은 가을에서 겨울로 넘어가는 달이라 첫 추위가 오기도 합니다. 이 시장은 2026년 11월 중 서울 일 최저기온이 영하 5도 이하로 내려가는 날이 있을지를 묻습니다.',
    yesCondition:
      '기상자료개방포털의 서울(108) 관측소 2026년 11월 1일~30일 일 최저기온 중 영하 5.0℃ 이하인 날이 하루라도 있으면 YES로 판정합니다.',
    noCondition:
      '사건 기한(2026년 11월 30일, KST)까지 일 최저기온이 모두 영하 4.9℃ 이상이어서 영하 5.0℃ 이하인 날이 하루도 없으면 NO입니다.',
    // 2026-11-30 23:59:59 KST: end of the month being measured.
    eventDeadline: '2026-11-30T14:59:59Z',
    primarySource: { name: '기상자료개방포털 일자료', url: 'https://data.kma.go.kr' },
    fallbackSources: [],
    fallbackCondition: '',
    longDelayDays: 14,
    delayHandling:
      '자료 공개가 늦어지거나 연기되면 공개를 기다려 판정하며, 공개가 늦어진 것만으로 NO로 판정하지 않습니다. 예정 판정 시각부터 장기 지연 기한이 지나도 11월 일자료가 공개되지 않아 확인할 수 없거나, 자료 공개가 취소되거나 관측이 빠진 날 때문에 영하 5.0℃ 이하인 날이 있었는지를 정할 수 없으면 무효(VOID)로 판정합니다.',
    tags: ['한파', '기온', '서울', '기상청'],
    // 2026-11-30 23:59:59 KST: end of the month being measured.
    closeAt: '2026-11-30T14:59:59Z',
    // 없음: daily observations on KMA's portal, on no calendar (its ASOS page, as above).
    scheduledAnnouncementAt: null,
    // 2026-12-01 10:00 KST (Tue): the first weekday 10:00 after the 11-30 deadline.
    scheduledJudgementAt: '2026-12-01T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'devices',
    slug: 'korea-telco-6g-trial-2026',
    title: '연내 국내 통신 3사 중 한 곳이라도 6G 시범 서비스 개시를 공식 발표할까?',
    description:
      '6G는 5G 다음 세대의 이동통신으로, 2030년 무렵의 상용화를 목표로 국제 표준이 만들어지고 있습니다. 국내 통신 3사는 그동안 6G 기술 시연과 연구 성과를 발표해 왔습니다. 이 시장은 2026년 안에 세 회사 중 한 곳이라도 일반 이용자 대상 6G 시범 서비스의 개시를 공식 발표할지를 묻습니다.',
    yesCondition:
      "2026년 12월 31일(KST)까지 SK텔레콤·KT·LG유플러스 중 한 곳이라도 자사 공식 뉴스룸 또는 보도자료로 일반 이용자 대상 '6G 시범 서비스' 개시를 발표하면 YES로 판정합니다. 기술 시연, 연구 성과 발표, 표준화 참여 발표는 제외합니다.",
    noCondition:
      '사건 기한(2026년 12월 31일, KST)까지 그런 발표가 나오지 않으면 NO로 판정합니다. 기술 시연, 연구 성과, 표준화 참여의 발표만 있었다면 NO입니다.',
    // 2026-12-31 23:59:59 KST: the rule's own deadline.
    eventDeadline: '2026-12-31T14:59:59Z',
    // Three newsrooms count alike; one is the primary and the other two its fallbacks in a fixed
    // order (#172 item 9), so the judgement names the one it used (#152).
    primarySource: { name: 'SK텔레콤 뉴스룸', url: 'https://news.sktelecom.com' },
    fallbackSources: [
      { name: 'KT 보도자료', url: 'https://corp.kt.com' },
      { name: 'LG유플러스 뉴스룸', url: 'https://news.lguplus.com' },
    ],
    fallbackCondition: '1차 출처에 해당 발표가 없으면 대체 출처를 순서대로 확인합니다.',
    longDelayDays: 14,
    delayHandling:
      '사건 기한 안에 게시된 발표는 확인이 늦어져도 인정하며, 확인이 늦어진 것만으로 NO로 판정하지 않습니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처가 열리지 않거나 게시물 목록이 공개되지 않아 사건 기한까지의 발표 여부를 확인할 수 없으면 무효(VOID)로 판정합니다. 개시 예정일만 밝힌 발표는 개시 발표가 아니며, 개시를 발표한 서비스가 그 뒤 중단되어도 판정은 바뀌지 않습니다. 개시를 발표하기 전에 시범 서비스가 취소되거나 사건 기한 뒤로 연기된 회사는 기한 안에 개시를 발표하지 않은 것으로 봅니다.',
    tags: ['6G', '통신사', 'SK텔레콤', 'KT', 'LG유플러스'],
    // 2026-12-31 23:59:59 KST: the rule's own cutoff.
    closeAt: '2026-12-31T14:59:59Z',
    // 없음: the companies announce when they announce, on no calendar.
    scheduledAnnouncementAt: null,
    // 2027-01-04 10:00 KST (Mon): the first weekday 10:00 after the 12-31 deadline that is not a
    // holiday (01-01 is one, then a weekend).
    scheduledJudgementAt: '2027-01-04T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'devices',
    slug: 'samsung-trifold-korea-launch-2026',
    title: '삼성전자가 연내 국내에 3단 접이식(트라이폴드) 스마트폰을 정식 출시할까?',
    description:
      '3단 접이식(트라이폴드) 스마트폰은 화면을 두 번 접었다 펼쳐 태블릿만 한 화면으로 쓰는 제품입니다. 정식 판매는 국내 매장과 온라인에서 판매가 시작되는 것으로, 사전 예약·해외 출시·콘셉트 공개와 다릅니다. 이 시장은 삼성전자가 2026년 안에 그런 제품의 국내 정식 판매 개시를 발표할지를 묻습니다.',
    yesCondition:
      '2026년 12월 31일(KST)까지 삼성전자 뉴스룸이 3단 접이식(트라이폴드) 스마트폰의 국내 정식 판매 개시를 발표하면 YES로 판정합니다.',
    noCondition:
      '사전 예약 개시, 해외 출시, 콘셉트 공개만으로는 NO입니다. 사건 기한(2026년 12월 31일, KST)까지 그런 발표가 나오지 않으면 NO로 판정합니다.',
    // 2026-12-31 23:59:59 KST: the rule's own deadline.
    eventDeadline: '2026-12-31T14:59:59Z',
    primarySource: { name: '삼성전자 뉴스룸', url: 'https://news.samsung.com/kr' },
    fallbackSources: [],
    fallbackCondition: '',
    longDelayDays: 14,
    delayHandling:
      '사건 기한 안에 게시된 발표는 확인이 늦어져도 인정하며, 확인이 늦어진 것만으로 NO로 판정하지 않습니다. 예정 판정 시각부터 장기 지연 기한이 지나도 삼성전자 뉴스룸이 열리지 않거나 게시물 목록이 공개되지 않아 사건 기한까지의 발표 여부를 확인할 수 없으면 무효(VOID)로 판정합니다. 판매 개시 예정일만 밝힌 발표는 판매 개시 발표가 아니며, 출시가 취소되거나 사건 기한 뒤로 연기된 것은 사건이 기한 안에 일어나지 않은 것으로 봅니다.',
    tags: ['삼성전자', '스마트폰', '폴더블'],
    // 2026-12-31 23:59:59 KST: the rule's own cutoff.
    closeAt: '2026-12-31T14:59:59Z',
    // 없음: a launch is announced when it is, on no calendar.
    scheduledAnnouncementAt: null,
    // 2027-01-04 10:00 KST (Mon): the first weekday 10:00 after the 12-31 deadline that is not a
    // holiday (01-01 is one, then a weekend).
    scheduledJudgementAt: '2027-01-04T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'movies',
    slug: 'november-2026-korean-film-3m-in-2-weeks',
    title: '11월 개봉 한국 영화 중 개봉 2주 안에 누적 관객 300만 명 이상인 작품이 나올까?',
    description:
      '영화진흥위원회 통합전산망(KOBIS)은 전국 영화관의 관객 수를 날마다 집계해 공개합니다. 개봉 2주 안에 누적 관객 300만 명을 넘으면 초반 흥행이 매우 빠른 편입니다. 이 시장은 2026년 11월에 개봉하는 한국 영화 가운데 그런 작품이 나올지를 묻습니다.',
    yesCondition:
      '영화진흥위원회 통합전산망(KOBIS) 기준으로 2026년 11월 1일~30일에 국내 개봉한 한국 영화 중 개봉일을 포함한 14일 안에 누적 관객 300만 명 이상을 기록한 작품이 하나라도 있으면 YES로 판정합니다. 재개봉작은 제외합니다.',
    noCondition:
      '사건 기한(2026년 12월 13일, KST)까지 그런 작품이 없으면 NO입니다. 사건 기한은 11월 30일에 개봉한 작품의 14일째입니다.',
    // 2026-12-13 23:59:59 KST: day 14 of a film released on 2026-11-30.
    eventDeadline: '2026-12-13T14:59:59Z',
    primarySource: { name: '영화진흥위원회 통합전산망(KOBIS)', url: 'https://www.kobis.or.kr' },
    fallbackSources: [],
    fallbackCondition: '',
    longDelayDays: 14,
    delayHandling:
      '집계 공개가 늦어지면 공개를 기다려 판정하며, 공개가 늦어진 것만으로 NO로 판정하지 않습니다. 예정 판정 시각부터 장기 지연 기한이 지나도 통합전산망의 집계가 공개되지 않아 확인할 수 없으면 무효(VOID)로 판정합니다. 개봉이 12월 이후로 연기되거나 취소된 작품은 11월 개봉작이 아니며, 11월에 개봉한 뒤 상영이 중단된 작품은 개봉일을 포함한 14일 안의 누적 관객으로 판정합니다.',
    tags: ['한국 영화', '박스오피스', 'KOBIS'],
    // 2026-12-13 23:59:59 KST: day 14 of a film released on 2026-11-30, the last window.
    closeAt: '2026-12-13T14:59:59Z',
    // 없음: KOBIS publishes its counts every day, with no scheduled release.
    scheduledAnnouncementAt: null,
    // 2026-12-14 10:00 KST (Mon): the first weekday 10:00 after the 12-13 deadline.
    scheduledJudgementAt: '2026-12-14T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'music',
    slug: 'melon-last-week-2026-domestic-no1',
    title: '12월 마지막 주 멜론 주간 차트 1위가 국내 아티스트의 곡일까?',
    description:
      '멜론 주간 차트는 월요일부터 일요일까지 한 주 동안의 이용량을 모아 매주 공개됩니다. 2026년 12월에 시작해 12월 안에 끝나는 마지막 차트 주간은 12월 21일부터 27일까지입니다. 이 시장은 그 주 1위 곡이 국내 아티스트의 곡일지를 묻습니다.',
    yesCondition:
      '2026년 12월에 시작해 12월 안에 끝나는 마지막 멜론 주간 차트(월요일~일요일)에서 1위 곡의 아티스트가 국내 소속사 아티스트이면 YES로 판정합니다. 국내외 아티스트 합작곡은 대표 아티스트 기준으로 판정합니다.',
    noCondition:
      '사건 기한(2026년 12월 27일, KST)에 끝나는 그 주 차트의 1위 곡 아티스트가 국내 소속사 아티스트가 아니면 NO입니다.',
    // 2026-12-27 23:59:59 KST: the end of that chart week.
    eventDeadline: '2026-12-27T14:59:59Z',
    primarySource: { name: '멜론 주간 차트', url: 'https://www.melon.com/chart/week/index.htm' },
    fallbackSources: [],
    fallbackCondition: '',
    longDelayDays: 14,
    delayHandling:
      '차트 발표가 늦어지거나 발표일이 연기되면 발표를 기다려 판정하며, 발표가 늦어진 것만으로 NO로 판정하지 않습니다. 예정 판정 시각부터 장기 지연 기한이 지나도 그 주 주간 차트가 발표되지 않아 확인할 수 없거나, 멜론이 그 주 차트 집계를 취소하거나 차트를 내지 않으면 무효(VOID)로 판정합니다. 집계 방식이 바뀌어도 멜론이 그 주의 주간 차트로 공개한 1위 곡으로 판정합니다.',
    tags: ['멜론', '음원 차트', 'K-팝'],
    // 2026-12-27 23:59:59 KST: the last Mon-Sun chart week inside December is 12-21..12-27.
    closeAt: '2026-12-27T14:59:59Z',
    // 없음: Melon states no publication day or time for the weekly chart, on its chart pages or
    // in its FAQ: https://www.melon.com/chart/week/index.htm
    scheduledAnnouncementAt: null,
    // 2026-12-29 10:00 KST (Tue): a weekday after the first weekday 10:00 past the 12-27
    // deadline, as the chart's time is not stated.
    scheduledJudgementAt: '2026-12-29T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'exhibitions',
    slug: 'national-museum-2026-visitors-above-4m',
    title: '국립중앙박물관의 2026년 연간 관람객이 400만 명을 넘을까?',
    description:
      '국립중앙박물관은 해마다 그해의 관람객 수를 발표합니다. 이 시장의 관람객 수는 본관 기준이며 특별전 관람객도 셉니다. 이 시장은 2026년 한 해의 관람객이 400만 명을 넘을지를 묻습니다.',
    yesCondition:
      '국립중앙박물관이 공식 발표하는 2026년 연간 관람객 수(본관 기준, 특별전 포함)가 400만 명을 초과하면 YES로 판정합니다.',
    noCondition:
      '사건 기한(2026년 12월 31일, KST)까지인 2026년 한 해의 관람객 수가 400만 명 이하이면 NO입니다.',
    // 2026-12-31 23:59:59 KST: end of the year being counted.
    eventDeadline: '2026-12-31T14:59:59Z',
    primarySource: { name: '국립중앙박물관 보도자료', url: 'https://www.museum.go.kr' },
    fallbackSources: [],
    fallbackCondition: '',
    longDelayDays: 30,
    delayHandling:
      '발표가 늦어지거나 발표일이 연기되면 발표를 기다려 판정하며, 발표가 늦어진 것만으로 NO로 판정하지 않습니다. 2026년 관람객 수는 사건 기한에 정해지며 발표는 그 뒤에 나올 수 있습니다. 예정 판정 시각부터 장기 지연 기한이 지나도 연간 관람객 수가 발표되지 않아 확인할 수 없거나, 관람객 집계가 취소되거나 본관 기준의 수를 밝히지 않아 기준과 견줄 수 없으면 무효(VOID)로 판정합니다. 휴관한 기간이 있어도 그해의 관람객 수로 판정합니다.',
    tags: ['국립중앙박물관', '박물관', '관람객'],
    // 2026-12-31 23:59:59 KST: end of the year being counted; the announcement comes later.
    closeAt: '2026-12-31T14:59:59Z',
    // 없음: the museum announces a year's count in an ad-hoc press release, on no calendar —
    // 2026-01-02 for 2025, 2024-01-04 for 2023 (its press board, https://www.museum.go.kr).
    scheduledAnnouncementAt: null,
    // 2027-01-04 10:00 KST (Mon): the first weekday 10:00 after the 12-31 deadline that is not a
    // holiday; the 30-day long delay covers an early-January release.
    scheduledJudgementAt: '2027-01-04T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'books',
    slug: 'korea-new-books-2026-more-than-2025',
    title: '2026년 국내 신간 발행 종수가 2025년보다 많을까?',
    description:
      '대한출판문화협회는 해마다 납본된 책을 바탕으로 한 해의 신간 발행 종수를 집계해 발표합니다. 발행 종수는 그해에 새로 나온 책의 가짓수입니다. 이 시장은 2026년의 신간 발행 종수가 2025년보다 많을지를 묻습니다.',
    yesCondition:
      '대한출판문화협회가 발표하는 2026년 신간 발행 종수(납본 기준)가 같은 기준의 2025년 종수보다 많으면 YES로 판정합니다.',
    noCondition:
      '사건 기한(2026년 12월 31일, KST)까지인 2026년 한 해의 신간 발행 종수가 2025년과 같거나 적으면 NO입니다.',
    // 2026-12-31 23:59:59 KST: end of the year being counted.
    eventDeadline: '2026-12-31T14:59:59Z',
    primarySource: { name: '대한출판문화협회 출판통계', url: 'https://www.kpa21.or.kr' },
    fallbackSources: [],
    fallbackCondition: '',
    longDelayDays: 30,
    delayHandling:
      '발표가 늦어지거나 발표일이 연기되면 발표를 기다려 판정하며, 발표가 늦어진 것만으로 NO로 판정하지 않습니다. 2026년 발행 종수는 사건 기한에 정해지며 발표는 그 뒤에 나옵니다. 예정 판정 시각부터 장기 지연 기한이 지나도 2026년 신간 발행 종수가 발표되지 않아 확인할 수 없거나, 통계 작성이 취소되거나 집계 기준이 바뀌어 2025년과 같은 기준으로 견줄 수 없으면 무효(VOID)로 판정합니다.',
    tags: ['출판', '신간', '대한출판문화협회'],
    // 2026-12-31 23:59:59 KST: end of the year being counted; the announcement comes later.
    closeAt: '2026-12-31T14:59:59Z',
    // 없음: 대한출판문화협회 has no release calendar. The 2025 count first appeared on 2026-05-29
    // (its press release); earlier years' counts first appeared in its data files between 02-14
    // and 04-07, their press releases following as late as 07-25 (https://www.kpa21.or.kr).
    scheduledAnnouncementAt: null,
    // 2027-06-01 10:00 KST (Tue): after the latest recent first appearance (05-29), so the 30-day
    // long delay does not void an ordinary publication.
    scheduledJudgementAt: '2027-06-01T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'rates',
    slug: 'bok-january-rate-hike-2027',
    title: '2027년 1월 한국은행 금융통화위원회에서 기준금리가 인상될까?',
    description:
      '한국은행 금융통화위원회는 2026년 11월 26일 기준금리를 연 3.00%에서 3.25%로 올렸습니다. 7월·8월에 이은 올해 세 번째 인상이며, 위원 7명 가운데 2명은 3.00% 유지 의견을 냈습니다. 통화정책방향 결정문은 앞으로 추가 인상의 시기 등을 결정해 나가겠다고 밝혔고, 2027년 첫 통화정책방향 결정회의는 1월 14일(목)로 잡혀 있습니다. 이 시장은 그 회의에서 기준금리가 오를지를 묻습니다.',
    yesCondition:
      '한국은행이 2027년 1월 14일(목) 통화정책방향 결정회의에서 정해 발표한 기준금리가 회의 직전의 기준금리(2026년 12월 4일 현재 연 3.25%)보다 높으면(인상) YES로 판정합니다. 그 전에 임시 회의에서 기준금리가 바뀌었으면 바뀐 기준금리를 회의 직전의 기준금리로 봅니다.',
    noCondition:
      '1월 14일 결정 뒤 기준금리가 회의 직전의 기준금리와 같거나 낮으면(동결·인하) NO입니다. 사건 기한(2027년 1월 14일, KST)까지 1월 결정회의가 열리지 않으면 NO로 판정합니다.',
    // 2027-01-14 23:59:59 KST (Thu): the end of the day of the January 2027 통화정책방향 결정회의 (BOK 2027
    // schedule).
    eventDeadline: '2027-01-14T14:59:59Z',
    primarySource: {
      name: '한국은행 통화정책방향 결정회의 일정 및 자료(2027년)',
      url: 'https://www.bok.or.kr/portal/singl/crncyPolicyDrcMtg/listYear.do?mtgSe=A&menuNo=200755&pYear=2027',
    },
    fallbackSources: [
      {
        name: '한국은행 기준금리 추이',
        url: 'https://www.bok.or.kr/portal/singl/baseRate/list.do?dataSeCd=01&menuNo=200643',
      },
      { name: '한국은행 경제통계시스템(ECOS) 한국은행 기준금리', url: 'https://ecos.bok.or.kr' },
    ],
    fallbackCondition:
      '1차 출처에서 1월 14일 결정 결과를 확인할 수 없으면 대체 출처를 순서대로 확인합니다.',
    longDelayDays: 14,
    delayHandling:
      '결정 결과의 발표가 늦어지면 발표를 기다려 판정하며, 발표가 늦어진 것만으로 NO로 판정하지 않습니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1월 결정회의의 결과가 발표되지 않아 확인할 수 없으면 무효(VOID)로 판정합니다. 결정회의가 취소되거나 사건 기한 뒤로 연기되면 그 회의는 기한 안에 열리지 않은 것으로 보며, 그 회의의 결정은 반영하지 않습니다.',
    tags: ['기준금리', '한국은행', '금통위'],
    // 2027-01-13 22:59:59 KST (Wed): 60 minutes before the announcement instant, 00:00 KST of the
    // meeting day, as the schedule gives no hour. BOK usually posts the decision on the meeting
    // morning.
    closeAt: '2027-01-13T13:59:59Z',
    // 2027-01-14 00:00 KST, a date with no hour: BOK 공보 2026-10-25호 「2027년 금융통화위원회 정기회의 개최 및 의사록 공개
    // 예정일정」 lists the January 결정회의 on 1.14(목) and gives dates only; the weekly 보도계획 that gives the
    // hour is not out yet. So the day's earliest instant:
    // https://www.bok.or.kr/portal/bbs/B0000502/view.do?nttId=11066075&menuNo=201265
    scheduledAnnouncementAt: '2027-01-13T15:00:00Z',
    // 2027-01-18 10:00 KST (Mon): the first weekday 10:00 after the 01-14 deadline is Fri 01-15,
    // plus one weekday because the schedule states no hour. No public holiday in between.
    scheduledJudgementAt: '2027-01-18T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'prices',
    slug: 'cpi-december-above-2-7pct-2026',
    title: '2026년 12월 소비자물가 상승률(전년 동월 대비)이 2.7% 이상으로 발표될까?',
    description:
      '국가데이터처에 따르면 2026년 11월 소비자물가 상승률(전년 동월 대비)은 2.7%로, 8월 3.1%, 9월 2.9%, 10월 2.8%에 이어 석 달 연속 낮아졌습니다. 식료품 및 에너지 제외 지수의 상승률은 2.9%로 10월보다 0.1%p 높아졌습니다. 「2026년 12월 및 연간 소비자물가동향」은 12월 31일(목) 08:00에 공표될 예정이며, 국가데이터처는 12월 18일(금) 2025년 기준 지수 개편 결과를 발표하고 12월 31일 공표부터 2025년 기준 지수를 쓸 계획입니다. 이 시장은 2026년 12월의 상승률이 2.7% 이상인지를 묻습니다.',
    yesCondition:
      '국가데이터처 「2026년 12월 및 연간 소비자물가동향」의 2026년 12월 소비자물가지수 전년동월비 상승률이 2.7% 이상이면 YES로 판정합니다. 처음 공표된 값으로 판정하며 이후 정정치는 반영하지 않습니다. 기준연도 개편으로 지난 달들의 수치가 다시 계산되어도 이 보도자료에 실린 12월 상승률로 판정합니다.',
    noCondition: '사건 기한(2026년 12월 31일, KST)까지인 12월의 상승률이 2.6% 이하이면 NO입니다.',
    // 2026-12-31 23:59:59 KST (Thu): end of the month being measured.
    eventDeadline: '2026-12-31T14:59:59Z',
    primarySource: {
      name: '국가데이터처 보도자료(소비자물가동향)',
      url: 'https://mods.go.kr/board.es?mid=a10301040100&bid=213',
    },
    fallbackSources: [
      { name: '국가데이터처 소비자물가지수 누리집', url: 'https://www.mods.go.kr/cpi/' },
      { name: '국가통계포털(KOSIS)', url: 'https://kosis.kr' },
    ],
    fallbackCondition:
      '1차 출처에서 12월 소비자물가동향 보도자료를 확인할 수 없으면 대체 출처를 순서대로 확인해, 국가데이터처가 처음 공표한 12월 상승률로 판정합니다.',
    longDelayDays: 14,
    delayHandling:
      '공표가 늦어지면 공표를 기다려 판정하며, 공표가 늦어진 것만으로 NO로 판정하지 않습니다. 12월 물가는 그달의 조사로 정해지며, 공표가 사건 기한 뒤로 미뤄져도 같은 기준으로 판정합니다. 예정 판정 시각부터 장기 지연 기한이 지나도 12월 소비자물가동향이 공표되지 않아 확인할 수 없거나, 통계 작성이 취소되거나 지수 개편 등으로 12월의 전년동월비 상승률이 나오지 않으면 무효(VOID)로 판정합니다.',
    tags: ['물가', 'CPI', '통계청'],
    // 2026-12-30 23:59:59 KST (Wed): the day before the 08:00 release, 8 hours ahead of it.
    closeAt: '2026-12-30T14:59:59Z',
    // 2026-12-31 08:00 KST: "12.31.(목) 08:00 2026년 12월 및 연간 소비자물가동향" in 국가데이터처 2026년 12월 보도계획:
    // https://www.mods.go.kr/newsPln.es?mid=a10305000000&bid=&oa_mm=12&act=list
    scheduledAnnouncementAt: '2026-12-30T23:00:00Z',
    // 2027-01-04 10:00 KST (Mon): the first weekday 10:00 after the 12-31 deadline that is not a
    // holiday (01-01 is 신정, then a weekend).
    scheduledJudgementAt: '2027-01-04T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'stocks',
    slug: 'kospi-yearend-above-5500-2026',
    title: '2026년 마지막 거래일 코스피 종가가 5,500 이상일까?',
    description:
      '코스피 종가는 2026년 6월 22일 9,114.55로 올해 가장 높았고, 이후 내림세를 보이며 11월 25일 4,697.51까지 내렸습니다. 12월 3일 5,518.27까지 올랐다가 12월 4일에는 5.01% 내린 5,241.55로 마감했습니다. 한국거래소 휴장일 안내에 따르면 12월 31일(목)은 연말 휴장일이라 12월 30일(수)이 올해 마지막 거래일입니다. 이 시장은 그날의 코스피 종가가 5,500 이상일지를 묻습니다.',
    yesCondition:
      '한국거래소가 발표한 2026년 마지막 거래일(12월 30일)의 코스피 종가(15:30 정규시장 마감 기준)가 5,500.00 이상이면 YES로 판정합니다. 시간외 거래나 대체거래소의 가격은 반영하지 않습니다.',
    noCondition:
      '사건 기한(2026년 12월 30일 15:30, KST)인 마지막 거래일의 코스피 종가가 5,500.00 미만이면 NO입니다.',
    // 2026-12-30 15:30 KST (Wed): the regular-session close on the last 2026 trading day; KRX's
    // 2026 휴장일 list has 12-31, and trading hours are 09:00-15:30.
    eventDeadline: '2026-12-30T06:30:00Z',
    primarySource: {
      name: '한국거래소 KRX 지수 코스피 데이터',
      url: 'https://index.krx.co.kr/contents/MKD/03/0304/03040101/MKD03040101T2.jsp?upmidCd=0102&idxCd=1001&idxId=KGG01P',
    },
    fallbackSources: [
      { name: '한국은행 경제통계시스템(ECOS) 주식시장(일)', url: 'https://ecos.bok.or.kr' },
    ],
    fallbackCondition:
      '1차 출처에서 마지막 거래일의 코스피 종가를 확인할 수 없으면 한국은행 경제통계시스템(ECOS) 주식시장(일) 통계에 게시된 그날 KOSPI지수로 판정합니다.',
    longDelayDays: 14,
    delayHandling:
      '종가 게시가 늦어지면 게시를 기다려 판정하며, 게시가 늦어진 것만으로 NO로 판정하지 않습니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에도 그날 종가가 게시되지 않아 확인할 수 없으면 무효(VOID)로 판정합니다. 휴장일이 바뀌거나 예정된 거래일의 개장이 취소되어 마지막 거래일이 앞당겨지면 그날의 종가로 판정하고, 사건 기한 뒤로 미뤄지면 무효(VOID)로 판정합니다.',
    tags: ['코스피', '증시', '한국거래소'],
    // 2026-12-29 23:59:59 KST (Tue): before the last session opens on 12-30 (and before Nextrade
    // pre-market), as in the USD/KRW year-end market.
    closeAt: '2026-12-29T14:59:59Z',
    // 2026-12-30 15:30 KST: the regular-session close the rule names is the result itself; the 코스피
    // data tab of KRX 지수 (index.krx.co.kr) shows it publicly.
    scheduledAnnouncementAt: '2026-12-30T06:30:00Z',
    // 2026-12-31 10:00 KST (Thu): the first weekday 10:00 after the close it judges; the year-end
    // market holiday is not a public holiday.
    scheduledJudgementAt: '2026-12-31T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'exports',
    slug: 'exports-january-above-120b-usd-2027',
    title: '2027년 1월 수출액이 1,200억 달러 이상으로 발표될까?',
    description:
      '산업통상부에 따르면 2026년 11월 수출은 1,216억 4천만 달러로 1년 전보다 100.2% 늘어 월간 최대를 기록했고, 9월에 이어 다시 1,200억 달러를 넘었습니다. 반도체 수출은 629억 8천만 달러였고, 조업일수를 고려한 일평균 수출은 52억 9천만 달러였습니다. 산업통상부는 관세청 통관 자료를 바탕으로 전달의 수출입 동향을 보통 매달 1일에 발표합니다. 이 시장은 2027년 1월 수출액이 1,200억 달러 이상일지를 묻습니다.',
    yesCondition:
      '산업통상부가 발표하는 「2027년 1월 수출입 동향」의 1월 수출액(통관 기준 잠정치)이 1,200억 달러 이상이면 YES로 판정합니다. 처음 공표된 값으로 판정하며 이후 관세청 확정치 등 정정치는 반영하지 않습니다. 관세청의 1월 1~10일·1~20일 수출 잠정치는 판정에 쓰지 않습니다.',
    noCondition:
      '사건 기한(2027년 1월 31일, KST)까지인 1월의 수출액이 1,200억 달러 미만이면 NO입니다.',
    // 2027-01-31 23:59:59 KST (Sun): end of the month being measured.
    eventDeadline: '2027-01-31T14:59:59Z',
    primarySource: {
      name: '산업통상부 보도·참고자료',
      url: 'https://www.motir.go.kr/kor/article/ATCL3f49a5a8c',
    },
    fallbackSources: [
      {
        name: '대한민국 정책브리핑 보도자료',
        url: 'https://www.korea.kr/briefing/pressReleaseList.do',
      },
      { name: '관세청 수출입무역통계', url: 'https://tradedata.go.kr' },
    ],
    fallbackCondition:
      '1차 출처에서 「2027년 1월 수출입 동향」을 확인할 수 없으면 대한민국 정책브리핑에 실린 같은 보도자료로 판정하고, 거기서도 확인할 수 없으면 관세청 수출입무역통계에 처음 게시된 1월 수출액으로 판정합니다.',
    longDelayDays: 14,
    delayHandling:
      '발표가 늦어지거나 발표일이 연기되면 발표를 기다려 판정하며, 발표가 늦어진 것만으로 NO로 판정하지 않습니다. 1월 수출액은 그달의 통관 실적으로 정해지며 발표는 사건 기한 뒤에 나옵니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1월 수출액이 발표되지 않아 확인할 수 없거나, 통계 작성이 취소되거나 집계 방식이 바뀌어 달러 기준 1월 수출액이 나오지 않으면 무효(VOID)로 판정합니다.',
    tags: ['수출', '무역', '반도체', '산업통상부'],
    // 2027-01-31 23:59:59 KST (Sun): end of the month being measured; the release comes on 02-01 or
    // later (November data came on 12-01 at 11:00).
    closeAt: '2027-01-31T14:59:59Z',
    // 없음: 산업통상부 publishes no calendar for 수출입 동향. October data appeared on 2026-11-01, November
    // data on 2026-12-01 (11:00) and January 2026 data on 2026-02-02.
    scheduledAnnouncementAt: null,
    // 2027-02-02 10:00 KST (Tue): the first weekday 10:00 after the 01-31 deadline is Mon 02-01,
    // the expected release day, plus one weekday because no hour is published. The 설날 holidays
    // (02-06~02-09) come later.
    scheduledJudgementAt: '2027-02-02T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'jobs',
    slug: 'jobs-january-gain-150k-2027',
    title: '2027년 1월 취업자 수가 1년 전보다 15만 명 이상 늘었다고 발표될까?',
    description:
      '국가데이터처 고용동향에 따르면 취업자 수는 1년 전보다 2026년 8월 18만 4천 명, 9월 11만 3천 명, 10월 13만 9천 명 늘었습니다. 2026년 1월의 증가 폭은 10만 8천 명으로 13개월 만에 가장 작았으며, 국가데이터처는 한파로 고령층의 활동이 줄어든 점을 이유로 들었습니다. 1월 고용동향은 2025년에는 2월 14일, 2026년에는 2월 11일에 공표되었습니다. 이 시장은 2027년 1월 취업자 수가 1년 전보다 15만 명 이상 늘었는지를 묻습니다.',
    yesCondition:
      '국가데이터처 「2027년 1월 고용동향」의 취업자 수가 전년 동월 대비 15만 명 이상 늘었으면(보도자료의 천 명 단위 수치 기준) YES로 판정합니다. 처음 공표된 값으로 판정하며 이후 정정치는 반영하지 않습니다.',
    noCondition:
      '사건 기한(2027년 1월 31일, KST)까지인 1월의 취업자 증가 폭이 15만 명 미만이거나 취업자가 줄었으면 NO입니다.',
    // 2027-01-31 23:59:59 KST (Sun): end of the month being measured.
    eventDeadline: '2027-01-31T14:59:59Z',
    primarySource: {
      name: '국가데이터처 보도자료(고용동향)',
      url: 'https://mods.go.kr/board.es?mid=a10301030100&bid=210',
    },
    fallbackSources: [{ name: '국가통계포털(KOSIS)', url: 'https://kosis.kr' }],
    fallbackCondition:
      '1차 출처에서 1월 고용동향 보도자료를 확인할 수 없으면 국가통계포털(KOSIS)에 처음 게시된 1월 취업자 수의 전년 동월 대비 증감으로 판정합니다.',
    longDelayDays: 14,
    delayHandling:
      '공표가 늦어지거나 공표일이 연기되면 공표를 기다려 판정하며, 공표가 늦어진 것만으로 NO로 판정하지 않습니다. 1월 취업자 수는 그달의 조사로 정해지며 공표는 사건 기한 뒤에 나옵니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1월 고용동향이 공표되지 않아 확인할 수 없거나, 조사가 취소되거나 취업자 수의 전년 동월 대비 증감이 나오지 않으면 무효(VOID)로 판정합니다.',
    tags: ['고용', '취업자', '통계청'],
    // 2027-01-31 23:59:59 KST (Sun): end of the month being measured, as in the unemployment
    // market; the 2027 release plan is not out, so no later release date can be relied on.
    closeAt: '2027-01-31T14:59:59Z',
    // 없음: 국가데이터처's 2027 release schedule was not out as of 2026-12-04
    // (https://mods.go.kr/ansk/file/schedule_2027.pdf did not exist). January employment came out
    // on 2.14.(금) in 2025 and 2.11.(수) in 2026.
    scheduledAnnouncementAt: null,
    // 2027-02-15 10:00 KST (Mon): after the latest recent release day (02-14 in 2025), the first
    // weekday 10:00 after 2027-02-14 (Sun). The 설날 holidays (02-06~02-09) come before it, and a
    // release as late as 03-01 still falls within the 14-day long delay.
    scheduledJudgementAt: '2027-02-15T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'housing',
    slug: 'molit-weekly-apartment-stats-change-2027',
    title:
      '국토교통부가 2027년 2월 말까지 주간 아파트 가격동향의 공표 중단이나 주기 변경을 발표할까?',
    description:
      '한국부동산원은 전국주택가격동향조사(주간)로 매주 목요일 아파트 가격동향을 공표합니다. 이재명 대통령은 2026년 11월 29일 청와대 출입기자단과 만난 자리에서 주 단위 통계를 월간으로 바꾸고 거래 가격을 기준으로 삼는 방안을 언급했습니다. 국토교통부는 2023년 12월 국토연구원에 맡긴 연구용역이 2025년 6월 끝난 뒤에도 개편 방향과 일정을 정하지 않았으며, 조사는 유지하되 공표를 멈추거나 조사 주기를 격주로 바꾸는 방안 등을 검토하겠다고 밝힌 바 있습니다. 이 시장은 2027년 2월 말까지 국토교통부가 매주 공표를 멈추거나 공표 주기를 늘리기로 발표할지를 묻습니다.',
    yesCondition:
      '2027년 2월 28일(KST)까지 국토교통부가 단독으로 또는 관계부처 합동으로 낸 보도자료 등 공식 발표에서, 한국부동산원 주간 아파트 가격동향의 정기 공표를 멈추거나 공표 주기를 주 1회보다 길게(격주·월간 등) 바꾸기로 했다고 밝히면 YES로 판정합니다. 시행일이 2027년 3월 이후여도 바꾸기로 정한 발표이면 YES이며, 발표 시점은 보도자료에 적힌 보도 시점(KST)으로 봅니다.',
    noCondition:
      '검토 중이라는 언급, 개편 방안을 마련하겠다는 계획, 연구 결과 공개, 매주 공표를 유지한 채 조사·산정 방식만 바꾸는 개편은 NO입니다. 사건 기한(2027년 2월 28일, KST)까지 그런 발표가 나오지 않으면 NO로 판정합니다.',
    // 2027-02-28 23:59:59 KST (Sun): the deadline the rule names.
    eventDeadline: '2027-02-28T14:59:59Z',
    primarySource: {
      name: '국토교통부 보도자료',
      url: 'https://www.molit.go.kr/USR/NEWS/m_71/lst.jsp',
    },
    fallbackSources: [
      {
        name: '국토교통부 참고·설명자료',
        url: 'https://www.molit.go.kr/USR/NEWS/m_72/lst.jsp?cate=2',
      },
      {
        name: '대한민국 정책브리핑 보도자료',
        url: 'https://www.korea.kr/briefing/pressReleaseList.do',
      },
    ],
    fallbackCondition:
      '1차 출처에 해당 발표가 없으면 대체 출처를 순서대로 확인합니다. 관계부처 합동 발표는 대한민국 정책브리핑에 실린 보도자료로도 인정합니다.',
    longDelayDays: 14,
    delayHandling:
      '사건 기한 안에 나온 발표는 확인이 늦어져도 인정하며, 확인이 늦어진 것만으로 NO로 판정하지 않습니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처가 열리지 않거나 게시물 목록이 공개되지 않아 사건 기한까지의 발표 여부를 확인할 수 없으면 무효(VOID)로 판정합니다. 공표 주기를 바꾸기로 한 발표 뒤 그 결정이 철회·취소되거나 시행이 미뤄져도 판정은 바뀌지 않으며, 발표가 사건 기한 뒤로 미뤄진 것은 사건이 기한 안에 일어나지 않은 것으로 봅니다.',
    tags: ['아파트', '부동산', '국토교통부', '한국부동산원'],
    // 2027-02-26 23:59:59 KST (Fri): the last weekday before the deadline. A release dated over the
    // weekend still counts for YES because the deadline is 02-28.
    closeAt: '2027-02-26T14:59:59Z',
    // 없음: an unscheduled policy decision with no calendar; MOLIT's 보도자료 and 참고·설명자료 lists had
    // nothing on the weekly statistics as of 2026-12-04.
    scheduledAnnouncementAt: null,
    // 2027-03-02 10:00 KST (Tue): the first weekday 10:00 after the 02-28 deadline that is not a
    // holiday; 03-01 (Mon) is 3·1절.
    scheduledJudgementAt: '2027-03-02T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'assembly',
    slug: 'dosi-jeongbi-act-plenary-2026',
    title: '주택공급 3법 중 도시정비법 개정안이 12월 31일까지 국회 본회의를 통과할까?',
    description:
      '국회 국토교통위원회는 2026년 2월 10일 정비계획 입안 동의를 조합설립 동의로 보고 공사비 분쟁을 줄이는 장치를 두는 등 정비사업을 통한 주택공급을 늘리려는 「도시 및 주거환경정비법」 개정 대안(의안번호 2216781)을 의결했습니다. 이 안은 2월 11일 법제사법위원회 체계·자구 심사를 거쳤지만 12월 4일 현재까지 본회의에서 처리되지 않았습니다. 더불어민주당은 12월 9일 정기국회가 끝나면 곧바로 임시국회를 열어 주택공급 3법(도시정비법·도시재정비촉진법·용산공원 조성 특별법)을 처리하겠다는 계획이고, 국민의힘은 합의 없는 쟁점 법안 상정에 필리버스터로 맞서겠다는 입장입니다. 이 시장은 이 도시정비법 개정안이 2026년 안에 본회의를 통과할지를 묻습니다.',
    yesCondition:
      '2026년 12월 31일(KST)까지 국회 본회의가 「도시 및 주거환경정비법 일부개정법률안(대안)(국토교통위원장)」(의안번호 2216781)을 가결하면 YES로 판정합니다. 수정안으로 가결된 경우도 포함하며, 국회 의안정보시스템의 그 의안 상세에 표시된 본회의 의결일자와 의결결과(원안가결 또는 수정가결)로 확인합니다.',
    noCondition:
      '사건 기한(2026년 12월 31일, KST)까지 이 안이 본회의에서 가결되지 않으면 NO입니다. 미상정, 계류, 부결, 철회는 모두 NO이며, 함께 묶인 도시재정비촉진법이나 용산공원 조성 특별법 개정안만 가결된 경우도 NO로 판정합니다.',
    // 2026-12-31 23:59:59 KST (Thu): the rule's own deadline.
    eventDeadline: '2026-12-31T14:59:59Z',
    primarySource: {
      name: '국회 의안정보시스템 의안 상세(의안번호 2216781)',
      url: 'https://likms.assembly.go.kr/bill/bi/billDetailPage.do?billId=PRC_L2B6M0X2C0P6F1S6V3H8Y2K1V6Z3Y0',
    },
    fallbackSources: [
      {
        name: '국회 의안정보시스템 본회의 처리의안',
        url: 'https://likms.assembly.go.kr/bill/bi/bill/state/finishBillPage.do?mainProcYn=Y',
      },
    ],
    fallbackCondition:
      '1차 출처의 의안 상세에서 본회의 의결일자와 의결결과를 확인할 수 없으면 대체 출처의 본회의 처리의안 목록에서 이 안의 처리 결과를 확인합니다.',
    longDelayDays: 14,
    delayHandling:
      '의결 결과의 게시가 늦어지면 게시를 기다려 판정하며, 게시가 늦어진 것만으로 NO로 판정하지 않습니다. 사건 기한 안에 열린 본회의에서 가결된 것은 의안정보시스템 반영이 기한 뒤에 이루어져도 인정합니다. 1차 출처의 의안 상세에 의결 결과가 게시되지 않았으면 대체 출처의 본회의 처리의안 목록으로 확인하며, 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에서도 기한 안의 본회의 처리 결과를 확인할 수 없으면 무효(VOID)로 판정합니다. 본회의가 취소되거나 이 안의 상정이 사건 기한 뒤로 미뤄진 것은 사건이 기한 안에 일어나지 않은 것으로 봅니다.',
    tags: ['국회', '도시정비법', '주택공급', '재건축'],
    // 2026-12-31 23:59:59 KST (Thu): the rule's own cutoff, as in the 6G and tri-fold markets,
    // since plenary agendas are set case by case and no date is fixed for this bill. A vote before
    // then settles it while trading is open, the known limit of a deadline market.
    closeAt: '2026-12-31T14:59:59Z',
    // 없음: 국회 본회의 dates and agendas are set case by case by 여야 협의 and the 국회의장, and no date for this
    // bill has been published.
    scheduledAnnouncementAt: null,
    // 2027-01-04 10:00 KST (Mon): the first weekday 10:00 after the 12-31 deadline that is not a
    // holiday (01-01 is one, then a weekend).
    scheduledJudgementAt: '2027-01-04T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'assembly',
    slug: 'retirement-age-65-bill-plenary-feb-2027',
    title: '법정 정년을 65세로 올리는 법안이 2027년 2월 말까지 국회 본회의를 통과할까?',
    description:
      '더불어민주당 정년연장특별위원회는 2026년 12월 2일 2028년부터 정년퇴직자 가운데 재고용을 희망하는 사람을 원칙적으로 재고용하고 2029년부터 법정 정년을 2년마다 한 살씩 올려 2037년 65세에 이르게 하는 안을 확정했고, 특위 위원장인 소병훈 의원 등 62명이 12월 3일 이를 담은 고령자고용법 개정안(의안번호 2223544)을 발의했습니다. 특위는 노사 합의에 이르지 못한 채 활동을 마쳤고, 이 안은 기후에너지환경노동위원회에 계류된 정년연장 관련 법안 16건과 함께 심사될 전망이며, 국민의힘도 별도 안을 준비하고 있습니다. 이 시장은 법정 정년을 65세로 올리는 개정안이 2027년 2월 말까지 본회의를 통과할지를 묻습니다.',
    yesCondition:
      '2027년 2월 28일(KST)까지 국회 본회의가 「고용상 연령차별금지 및 고령자고용촉진에 관한 법률」을 고쳐 모든 근로자에게 똑같이 적용되는 법정 정년 하한(현행 60세)을 만 65세 이상으로 올리는(단계적 상향 포함) 개정안을 가결하면 YES로 판정합니다. 소병훈 의원안(2223544)뿐 아니라 다른 의원안, 수정안, 위원회 대안이 가결된 경우도 포함하며, 시행 시기와 단계 일정은 따지지 않습니다. 국회 의안정보시스템의 본회의 의결일자·의결결과와 가결된 안의 내용으로 확인합니다.',
    noCondition:
      '사건 기한(2027년 2월 28일, KST)까지 그런 개정안이 본회의에서 가결되지 않으면 NO입니다. 재고용 의무만 담고 법정 정년을 올리지 않는 개정안, 정년 상향 목표가 65세에 못 미치는 개정안(가령 63세), 자녀 수 등에 따라 일부 근로자에게만 정년을 달리 정하는 개정안이 가결된 경우도 NO로 판정합니다.',
    // 2027-02-28 23:59:59 KST (Sun): the rule's own deadline, the end of February.
    eventDeadline: '2027-02-28T14:59:59Z',
    primarySource: {
      name: '국회 의안정보시스템 의안 상세(의안번호 2223544)',
      url: 'https://likms.assembly.go.kr/bill/bi/billDetailPage.do?billId=PRC_D7C39F002EEC4E48BFFF35C3ADF761',
    },
    fallbackSources: [
      {
        name: '국회 의안정보시스템 본회의 처리의안',
        url: 'https://likms.assembly.go.kr/bill/bi/bill/state/finishBillPage.do?mainProcYn=Y',
      },
    ],
    fallbackCondition:
      '1차 출처의 안이 위원회 대안에 반영되어 직접 가결되지 않았거나 1차 출처에서 처리 결과를 확인할 수 없으면, 대체 출처의 본회의 처리의안 목록에서 기한 안에 가결된 고령자고용법 개정안(대안 포함)과 그 내용을 확인합니다.',
    longDelayDays: 14,
    delayHandling:
      '의결 결과의 게시가 늦어지면 게시를 기다려 판정하며, 게시가 늦어진 것만으로 NO로 판정하지 않습니다. 사건 기한 안에 본회의에서 가결된 것은 의안정보시스템 반영이 기한 뒤에 이루어져도 인정하며, 여러 안이 위원회 대안으로 합쳐지면 가결된 대안의 정년 규정으로 판정합니다. 1차 출처의 의안 상세에 처리 결과가 게시되지 않았으면 대체 출처의 본회의 처리의안 목록으로 확인하며, 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에서도 기한 안의 본회의 처리 결과나 가결된 안의 정년 규정을 확인할 수 없으면 무효(VOID)로 판정합니다. 본회의가 취소되거나 처리가 사건 기한 뒤로 미뤄진 것은 사건이 기한 안에 일어나지 않은 것으로 봅니다.',
    tags: ['국회', '정년연장', '고령자고용법', '노동'],
    // 2027-02-28 23:59:59 KST (Sun): the rule's own cutoff; the bill was referred to 기후에너지환경노동위원회
    // on 2026-12-04, but no 상임위 상정, 법사위 or plenary date is published, so trading stops at the
    // deadline.
    closeAt: '2027-02-28T14:59:59Z',
    // 없음: 상임위·법사위·본회의 schedules are set by 여야 협의, and none has been published for this bill.
    scheduledAnnouncementAt: null,
    // 2027-03-02 10:00 KST (Tue): 02-28 is a Sunday and 03-01 (Mon) is 3·1절, so the first eligible
    // weekday is 03-02. 설날 (02-06~02-09) falls before the deadline.
    scheduledJudgementAt: '2027-03-02T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'government',
    slug: 'gallup-president-approval-40pct-jan-2027',
    title: '1월 첫 한국갤럽 주간 보고서에서 이재명 대통령 직무 긍정률이 40% 이상일까?',
    description:
      "한국갤럽은 매주 전국 만 18세 이상 1,000명 안팎에게 전화조사원 인터뷰로 대통령 직무 수행 평가를 묻고, 그 결과를 '데일리 오피니언' 주간 보고서로 공개합니다. 2026년 12월 1~3일 조사(제685호)에서 이재명 대통령 직무 긍정률은 40%, 부정률은 50%였고, 10월 셋째 주 조사(제678호)부터 8주 동안 긍정률이 39~41% 사이에 머물렀습니다. 이 시장은 2027년 1월에 처음 나오는 주간 보고서의 긍정률이 40% 이상일지를 묻습니다.",
    yesCondition:
      "한국갤럽이 2027년 1월 4일(월) 00:00부터 1월 15일(금) 23:59:59(KST)까지 갤럽리포트에 공개하는 데일리 오피니언 정례 주간 보고서(제N호) 가운데 가장 먼저 공개된 보고서에서, 그 주 조사의 대통령 직무 수행 평가 '잘하고 있다' 응답(긍정률)이 40% 이상이면 YES로 판정합니다. 보고서에 정수로 적힌 값으로 판정하며, 월간·연간 통합 집계나 주제별 특별 보고서의 값은 쓰지 않습니다. 처음 공개된 값으로 판정하고 이후 정정치는 반영하지 않습니다.",
    noCondition:
      '사건 기한(2027년 1월 15일, KST)까지 공개된 그 보고서의 긍정률이 39% 이하이면 NO입니다.',
    // 2027-01-15 23:59:59 KST (Fri): the end of the window (01-04~01-15) in which the first weekly
    // report is taken.
    eventDeadline: '2027-01-15T14:59:59Z',
    primarySource: {
      name: '한국갤럽 갤럽리포트(데일리 오피니언)',
      url: 'https://www.gallup.co.kr/gallupdb/report.asp',
    },
    fallbackSources: [],
    fallbackCondition: '',
    longDelayDays: 14,
    delayHandling:
      '보고서 공개가 늦어지거나 공개일이 연기되면 1월 15일까지 공개를 기다리며, 공개가 늦어진 것만으로 NO로 판정하지 않습니다. 한국갤럽은 연말연시에 주간 보고서를 쉬기도 하므로(2025년 12월 19일 보고서 다음 정례 보고서는 2026년 1월 9일에 나왔습니다) 그 사이의 공백은 지연으로 보지 않습니다. 어느 주의 조사가 취소되어도 1월 4일부터 1월 15일까지 가장 먼저 공개된 정례 주간 보고서로 판정합니다. 조사가 취소되거나 공개가 연기되는 등의 이유로 2027년 1월 4일부터 1월 15일(KST)까지 정례 주간 보고서가 하나도 공개되지 않거나, 예정 판정 시각부터 장기 지연 기한이 지나도 그 보고서의 긍정률을 확인할 수 없으면 무효(VOID)로 판정합니다. 조사 방식이 바뀌어도 한국갤럽이 정례 주간 보고서로 공개한 대통령 직무 긍정률로 판정합니다.',
    tags: ['한국갤럽', '직무평가', '이재명', '대통령'],
    // 2027-01-03 23:59:59 KST (Sun): the night before the 01-04~01-15 window opens, so no in-window
    // report can be public while trading is open. Gallup has posted weekly reports on Fridays, so
    // the first 2027 report is most likely Fri 01-08, but no published calendar rules out an
    // earlier weekday.
    closeAt: '2027-01-03T14:59:59Z',
    // 없음: Gallup's report list has no release calendar and its year-end break varies, so the Friday
    // habit is not a published schedule: https://www.gallup.co.kr/gallupdb/report.asp
    scheduledAnnouncementAt: null,
    // 2027-01-18 10:00 KST (Mon): the first weekday 10:00 after the 01-15 deadline; no public
    // holiday in between.
    scheduledJudgementAt: '2027-01-18T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'government',
    slug: 'public-institution-relocation-plan-2026',
    title: "정부가 12월 31일까지 '2차 공공기관 지방이전 계획'을 발표할까?",
    description:
      '국토교통부는 2026년 9월 3일 「2차 공공기관 지방이전」 추진 방향을 내놓으면서 수도권 잔류 최소화 등 5대 원칙을 제시하고, 의견 수렴을 거쳐 4분기 중 이전 계획을 확정·발표하며 2027년부터 선도 이전에 착수하겠다고 밝혔습니다. 이전 대상 기관은 지방시대위원회 심의·의결을 거쳐 확정할 계획입니다. 당초 11월 중 발표가 추진됐지만 기관별 협의 등으로 늦어졌고, 박정현 지방시대위원장은 11월 17일 발굴된 이전 대상 기관이 353개 정도이며 늦어도 올해 안에 발표할 것이라고 말했습니다. 이 시장은 정부가 2026년 안에 이전 대상 기관과 이전 지역을 담은 계획을 발표할지를 묻습니다.',
    yesCondition:
      "2026년 12월 31일(KST)까지 정부(국토교통부, 지방시대위원회 또는 관계부처 합동)가 이전 대상 공공기관의 기관명과 기관별 이전 지역(시·도 또는 혁신도시)을 담은 '2차 공공기관 지방이전 계획'을 보도자료나 공식 브리핑으로 발표하면 YES로 판정합니다. 선도 이전 기관 등 일부 기관만 담겼더라도 정부가 그 문서를 2차 공공기관 지방이전 계획으로 확정해 발표하면 YES입니다.",
    noCondition:
      '사건 기한(2026년 12월 31일, KST)까지 그런 발표가 나오지 않으면 NO로 판정합니다. 원칙·일정·지원책만 밝히고 기관명과 이전 지역을 담지 않은 발표, 언론 보도나 비공식 유출은 YES 근거가 되지 않습니다.',
    // 2026-12-31 23:59:59 KST (Thu): the rule's own deadline, the government's stated '연내' target.
    eventDeadline: '2026-12-31T14:59:59Z',
    primarySource: {
      name: '국토교통부 보도자료',
      url: 'https://www.molit.go.kr/USR/NEWS/m_71/lst.jsp',
    },
    fallbackSources: [
      { name: '국토교통부 참고·설명자료', url: 'https://www.molit.go.kr/USR/NEWS/m_72/lst.jsp' },
      {
        name: '대한민국 정책브리핑 보도자료',
        url: 'https://www.korea.kr/briefing/pressReleaseList.do',
      },
      {
        name: '지방시대위원회 보도자료',
        url: 'https://www.balance.go.kr/base/board/list?boardManagementNo=11&menuLevel=2&menuNo=41',
      },
    ],
    fallbackCondition:
      '1차 출처에 해당 발표가 없거나 1차 출처를 확인할 수 없으면 대체 출처를 순서대로 확인합니다.',
    longDelayDays: 14,
    delayHandling:
      '사건 기한 안에 나온 발표는 확인이 늦어져도 인정하며, 확인이 늦어진 것만으로 NO로 판정하지 않습니다. 1차 출처에 발표가 게시되지 않았으면 대체 출처를 순서대로 확인하며, 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처를 확인할 수 없으면 무효(VOID)로 판정합니다. 발표 예정일만 밝힌 발표는 계획 발표가 아니며, 발표가 사건 기한 뒤로 미뤄지거나 계획 수립이 취소되거나 중단된 것은 사건이 기한 안에 일어나지 않은 것으로 봅니다.',
    tags: ['공공기관 이전', '국토교통부', '지방시대위원회', '균형발전'],
    // 2026-12-31 23:59:59 KST (Thu): the rule's own cutoff; no date for the announcement has been
    // given (MOLIT's 2026-12-04 설명자료 on the 2차 이전 names none), so trading stops at the deadline.
    closeAt: '2026-12-31T14:59:59Z',
    // 없음: the government has said only '4분기 중' and then '연내'; neither the 발표 date nor the 지방시대위원회
    // 심의 date is published.
    scheduledAnnouncementAt: null,
    // 2027-01-04 10:00 KST (Mon): the first weekday 10:00 after the 12-31 deadline that is not a
    // holiday (01-01 is one, then a weekend).
    scheduledJudgementAt: '2027-01-04T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'diplomacy',
    slug: 'korea-china-fta-services-initialing-mar-2027',
    title: '한중 FTA 서비스·투자 후속협상 협정문이 2027년 3월 말까지 가서명 또는 서명될까?',
    description:
      '한국과 중국은 2026년 11월 18일 중국 선전에서 열린 APEC 정상회의 계기 정상회담에서, 2018년 3월 시작한 한중 FTA 서비스·투자 후속협상의 실질 타결을 선언했습니다. 산업통상부는 일부 기술적 문안은 실무 협의로 마무리하고 협정문 문안 확정을 위한 법률 검토를 거쳐 정식 서명과 발효 절차를 속도감 있게 추진하겠다고 밝혔고, 청와대 고위관계자는 서명까지 몇 개월 더 걸릴 수 있지만 최대한 앞당기겠다고 말했습니다. 이 시장은 2027년 3월 말까지 이 협정문의 가서명이나 정식 서명이 발표될지를 묻습니다.',
    yesCondition:
      '2027년 3월 31일(KST)까지 산업통상부(또는 정부)가 보도자료나 공식 브리핑으로 한중 양국이 한중 FTA 서비스·투자 후속협상 협정문에 가서명하거나 정식 서명했다고 발표하면 YES로 판정합니다. 가서명 없이 바로 정식 서명해도 YES입니다.',
    noCondition:
      '사건 기한(2027년 3월 31일, KST)까지 그런 발표가 나오지 않으면 NO로 판정합니다. 문안 협의 진행, 실무 협의 개최, 서명 일정 예고만 발표된 경우도 NO입니다.',
    // 2027-03-31 23:59:59 KST (Wed): the rule's own deadline, the end of March; the event is the
    // government's official announcement of an initialing or signing by then.
    eventDeadline: '2027-03-31T14:59:59Z',
    primarySource: {
      name: '산업통상부 보도·참고자료',
      url: 'https://www.motir.go.kr/kor/article/ATCL3f49a5a8c',
    },
    fallbackSources: [
      {
        name: '대한민국 정책브리핑 보도자료',
        url: 'https://www.korea.kr/briefing/pressReleaseList.do',
      },
    ],
    fallbackCondition:
      '1차 출처에 해당 발표가 없거나 1차 출처를 확인할 수 없으면 대체 출처를 확인합니다.',
    longDelayDays: 14,
    delayHandling:
      '사건 기한 안에 나온 발표는 확인이 늦어져도 인정하며, 확인이 늦어진 것만으로 NO로 판정하지 않습니다. 1차 출처에 발표가 게시되지 않았으면 대체 출처를 확인하며, 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처를 확인할 수 없으면 무효(VOID)로 판정합니다. 서명 예정일만 밝힌 발표는 서명 발표가 아니며, 서명이 취소되거나 사건 기한 뒤로 미뤄지거나 협상이 중단된 것은 사건이 기한 안에 일어나지 않은 것으로 봅니다. 서명한 협정이 그 뒤 발효되지 않아도 판정은 바뀌지 않습니다.',
    tags: ['한중 FTA', '산업통상부', '중국', '통상'],
    // 2027-03-31 23:59:59 KST (Wed): the rule's own cutoff; no initialing or signing date is
    // published, so trading stops at the deadline.
    closeAt: '2027-03-31T14:59:59Z',
    // 없음: 산업통상부 has published no signing schedule, only '속도감 있게 추진', and the 청와대 briefing said
    // several more months.
    scheduledAnnouncementAt: null,
    // 2027-04-01 10:00 KST (Thu): the first weekday 10:00 after the 03-31 deadline; no holiday in
    // between.
    scheduledJudgementAt: '2027-04-01T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'diplomacy',
    slug: 'rok-us-scm-held-by-jan-2027',
    title: '2027년 초로 미뤄진 한미안보협의회의(SCM)가 1월 31일까지 열릴까?',
    description:
      '한미안보협의회의(SCM)는 양국 국방장관이 동맹 현안을 논의하는 연례 회의로, 1968년 시작돼 보통 10~11월에 열려 왔습니다. 강신철 국방부 장관과 피트 헤그세스 미국 전쟁부(국방부) 장관은 2026년 10월 28일 필리핀 세부 회담에서 올해 열 예정이던 SCM을 내년 초로 미루고 12월 워싱턴에서 국방장관회담을 열기로 합의했으며, 정부는 차기 SCM에서 미래연합사 완전운용능력(FOC) 검증을 마치고 전시작전통제권 전환 목표 연도를 정하는 방안을 추진하고 있습니다. 이 시장은 미뤄진 SCM이 2027년 1월 31일까지 열릴지를 묻습니다.',
    yesCondition:
      '2026년 10월 28일 한미 국방장관 합의로 2027년 초로 미뤄진 한미안보협의회의(SCM)가 2027년 1월 31일(KST)까지 열리면 YES로 판정합니다. 2026년 12월 중에 SCM으로 열려도 YES이며, 회의 시작 시각을 한국 시각으로 바꿔 판단하고 개최 여부와 날짜는 국방부 보도자료나 SCM 공동성명으로 확인합니다.',
    noCondition:
      '사건 기한(2027년 1월 31일, KST)까지 SCM이 열리지 않으면 NO입니다. 12월 워싱턴 한미 국방장관회담, 핵협의그룹(NCG), 군사위원회회의(MCM) 등 국방부가 SCM으로 발표하지 않은 회의는 SCM 개최로 보지 않습니다.',
    // 2027-01-31 23:59:59 KST (Sun): the rule's own deadline, the end of January. A meeting in
    // Washington counts by its start time converted to KST.
    eventDeadline: '2027-01-31T14:59:59Z',
    primarySource: { name: '국방부 보도자료', url: 'https://www.mnd.go.kr/mnd/167/subview.do' },
    fallbackSources: [
      {
        name: '대한민국 정책브리핑 보도자료',
        url: 'https://www.korea.kr/briefing/pressReleaseList.do',
      },
      {
        name: '국방부 공동성명 게시판(한미안보협의회의 공동성명 전문)',
        url: 'https://www.mnd.go.kr/mnd/237/subview.do',
      },
    ],
    fallbackCondition:
      '1차 출처에서 SCM 개최 여부와 날짜를 확인할 수 없으면 대체 출처를 순서대로 확인합니다.',
    longDelayDays: 14,
    delayHandling:
      '개최 결과의 발표가 늦어지면 발표를 기다려 판정하며, 발표가 늦어진 것만으로 NO로 판정하지 않습니다. 사건 기한 안에 열린 SCM은 국방부 발표가 기한 뒤에 나와도 인정합니다. 1차 출처에 SCM 개최 발표가 게시되지 않았으면 대체 출처를 순서대로 확인하며, 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에서도 SCM의 개최 여부와 날짜를 확인할 수 없으면 무효(VOID)로 판정합니다. 개최 예정일만 밝힌 발표는 개최가 아니며, SCM이 취소되거나 사건 기한 뒤로 다시 미뤄진 것은 사건이 기한 안에 일어나지 않은 것으로 봅니다.',
    tags: ['SCM', '국방부', '한미동맹', '전작권'],
    // 2027-01-31 23:59:59 KST (Sun): the rule's own cutoff; 국방부 has given no date beyond '내년 초', so
    // trading stops at the deadline.
    closeAt: '2027-01-31T14:59:59Z',
    // 없음: 국방부 has said only that the SCM will be held '내년 초', and no date appears in its press
    // releases.
    scheduledAnnouncementAt: null,
    // 2027-02-01 10:00 KST (Mon): the first weekday 10:00 after the 01-31 deadline; 설날
    // (02-06~02-09) comes later.
    scheduledJudgementAt: '2027-02-01T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'basketball',
    slug: 'korea-men-basketball-world-cup-qualify-2027',
    title: '한국 남자농구, 2027 FIBA 농구 월드컵 본선 진출권을 따낼까?',
    description:
      '2027 FIBA 농구 월드컵 아시아 예선 2라운드 F조에서 한국 남자농구 대표팀은 12월 4일 기준 1라운드 성적을 합쳐 5승 5패로 사우디아라비아·중국과 승패가 같지만 세 팀 간 상대 전적에서 앞서 3위이며, 2027년 2월 26일 레바논, 3월 1일 카타르와 홈에서 마지막 두 경기를 치릅니다. FIBA 공식 집계표 안내에 따르면 개최국 카타르는 자동으로 본선에 나가며, 카타르와 치른 경기 결과는 각 팀 성적에 그대로 반영되지만 카타르 자신은 최종 집계에서 빠지고, 각 조 1~3위와 두 조 4위 가운데 성적이 더 나은 한 팀이 본선에 오릅니다(F조에서는 일본·레바논이 이미 본선 진출을 확정). 이 시장은 한국이 이 예선에서 본선 진출을 확정할지를 묻습니다.',
    yesCondition:
      'FIBA 공식 대회 페이지의 조별 집계표(Standings)나 FIBA 공식 발표에서 대한민국이 2027 FIBA 농구 월드컵 본선 진출 팀(Qualified)으로 표시되면 YES로 판정합니다. 2027년 3월 2일(KST)까지 치른 아시아 예선 경기 결과로 확정된 진출만 인정합니다.',
    noCondition:
      '사건 기한(2027년 3월 2일, KST)까지 아시아 예선 경기가 모두 끝나 대한민국이 본선 진출 팀에 들지 못한 것으로 정해지면 NO입니다.',
    // 2027-03-02 23:59:59 KST (Tue): the event's last day as FIBA dates it (24 Nov 2025 - 2 Mar
    // 2027), the day after the last Asian Qualifiers game date (03-01). The extra day is a buffer,
    // not a time-zone need.
    eventDeadline: '2027-03-02T14:59:59Z',
    primarySource: {
      name: 'FIBA 공식 홈페이지 2027 농구 월드컵 아시아 예선 집계표(Standings)',
      url: 'https://www.fiba.basketball/en/events/fiba-basketball-world-cup-2027-asian-qualifiers/standings',
    },
    fallbackSources: [
      {
        name: 'FIBA 공식 홈페이지 2027 농구 월드컵 아시아 예선 본선 진출 팀 안내(Qualified Teams)',
        url: 'https://www.fiba.basketball/en/events/fiba-basketball-world-cup-2027-asian-qualifiers/news/tracker-who-qualified-for-the-world-cup-2027',
      },
    ],
    fallbackCondition:
      '1차 출처에서 대한민국의 본선 진출 여부를 확인할 수 없으면 FIBA 공식 홈페이지의 본선 진출 팀 안내(Qualified Teams)로 판정합니다.',
    longDelayDays: 14,
    delayHandling:
      '집계표 게시가 늦어지면 게시를 기다려 판정하며, 게시가 늦어진 것만으로 NO로 판정하지 않습니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에도 대한민국의 본선 진출 여부가 게시되지 않아 확인할 수 없으면 무효(VOID)로 판정합니다. 남은 경기가 취소되거나 사건 기한 뒤로 연기되어 그때까지 진출 여부가 정해지지 않으면 무효(VOID)로 판정하며, 몰수 경기나 FIBA의 징계 결정은 FIBA가 공식 반영한 결과대로 판정합니다.',
    tags: ['FIBA', '남자농구 대표팀', '농구 월드컵'],
    // 2027-02-25 23:59:59 KST (Thu): the day before the first remaining games of either group
    // (02-26), none with a published tip-off hour, so nothing can be decided while trading is open.
    closeAt: '2027-02-25T14:59:59Z',
    // 2027-03-01 00:00 KST (Mon), a date with no hour. The 02-26 results may already settle it,
    // after trading has closed. FIBA's games page dates the last games of both groups (incl.
    // KOR-QAT) 2027-03-01 with no tip-off time, so the day's earliest instant:
    // https://www.fiba.basketball/en/events/fiba-basketball-world-cup-2027-asian-qualifiers/games
    scheduledAnnouncementAt: '2027-02-28T15:00:00Z',
    // 2027-03-04 10:00 KST (Thu): the first weekday after the 03-02 deadline is Wed 03-03, plus one
    // weekday because FIBA publishes no tip-off hour. 3·1절 (Mon 03-01) is the only public holiday
    // that week; the seed checker's holiday list also holds 03-03.
    scheduledJudgementAt: '2027-03-04T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'basketball',
    slug: 'kbl-seoul-samsung-sole-first-jan-31-2027',
    title: '서울 삼성, 2027년 1월 31일 기준 KBL 정규리그 단독 1위일까?',
    description:
      '2026-2027 KBL 정규리그에서 서울 삼성 썬더스는 12월 3일까지 치른 경기 기준 12승 3패로 1위이고, 안양 정관장 레드부스터스가 12승 5패로 1경기 뒤진 2위, 공동 3위 원주 DB·서울 SK는 선두와 4.5경기 차입니다. 삼성과 정관장은 12월 31일과 2027년 1월 26일 안양에서 맞붙으며, KBL 공식 일정상 1월 28일 경기 뒤로는 2월 2일까지 정규리그 경기가 없습니다. 이 시장은 2027년 1월 31일까지 치른 경기 결과로 서울 삼성이 단독 1위에 있을지를 묻습니다.',
    yesCondition:
      'KBL 공식 홈페이지 팀 기록에서 2027년 1월 31일(KST)까지 치러진 2026-2027 정규리그 경기 결과를 기준으로 서울 삼성 썬더스가 다른 팀과 같은 자리 없이 단독 1위로 표시되면 YES로 판정합니다.',
    noCondition:
      '사건 기한(2027년 1월 31일, KST)까지 치러진 정규리그 경기 결과를 기준으로 다른 팀이 1위이거나, 서울 삼성이 다른 팀과 같은 성적으로 공동 1위로 표시되면 NO입니다.',
    // 2027-01-31 23:59:59 KST (Sun): the snapshot the rule names; no regular-season game is played
    // from 01-29 to 02-02.
    eventDeadline: '2027-01-31T14:59:59Z',
    primarySource: { name: 'KBL 공식 홈페이지 팀 기록', url: 'https://www.kbl.or.kr/record/team' },
    fallbackSources: [
      { name: '다음스포츠(Daum) KBL 기록', url: 'https://sports.daum.net/record/kbl' },
    ],
    fallbackCondition:
      '1차 출처에서 사건 기한까지의 경기 결과 기준 팀 기록을 확인할 수 없으면 대체 출처의 같은 기준 기록으로 판정합니다.',
    longDelayDays: 14,
    delayHandling:
      '기록 게시가 늦어지면 게시를 기다려 판정하며, 게시가 늦어진 것만으로 NO로 판정하지 않습니다. 2월 3일 정규리그가 다시 시작해 표가 바뀌면 사건 기한까지의 KBL 공식 경기 결과로 다시 따져 판정합니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에도 사건 기한까지의 경기 결과가 게시되지 않아 확인할 수 없으면 무효(VOID)로 판정합니다. 연기되거나 취소된 경기는 사건 기한까지 치러진 것만 세며, 몰수 경기는 KBL이 공식 기록에 반영한 결과대로 셉니다.',
    tags: ['KBL', '서울 삼성', '안양 정관장', '프로농구'],
    // 2026-12-30 23:59:59 KST (Wed): before the 12-31 22:00 head-to-head at Anyang (안양 정관장 아레나).
    // Samsung and 정관장 then still have 9 games each to the snapshot, both head-to-heads included, so
    // the answer cannot be settled while trading is open.
    closeAt: '2026-12-30T14:59:59Z',
    // 2027-01-28 19:00 KST (Thu): on the KBL schedule the last regular-season games before the
    // snapshot (수원 KT v 서울 삼성, 원주 DB v 대구 한국가스공사) start then; play resumes on 02-03:
    // https://www.kbl.or.kr/match/schedule
    scheduledAnnouncementAt: '2027-01-28T10:00:00Z',
    // 2027-02-01 10:00 KST (Mon): the first weekday 10:00 after the 01-31 deadline, with no extra
    // day as the hour is published, and before play resumes on 02-03. No holiday in between.
    scheduledJudgementAt: '2027-02-01T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'volleyball',
    slug: 'vleague-women-gs-caltex-first-after-round-3-2027',
    title: 'GS칼텍스, V-리그 여자부 3라운드를 마친 시점에 1위일까?',
    description:
      'HK흥국금융 2026~2027 V-리그 여자부에서 12월 3일 기준 한국도로공사가 7승 2패(승점 21)로 1위, 한 경기를 덜 치른 GS칼텍스가 7승 1패(승점 20)로 2위, IBK기업은행이 5승 4패(승점 16)로 3위입니다. 두 선두 팀은 12월 6일과 12월 22일 맞붙으며, KOVO 공식 일정상 3라운드는 2027년 1월 12일 끝나고 4라운드는 1월 20일 시작합니다. 이 시장은 3라운드가 끝난 시점에 GS칼텍스가 여자부 1위에 있을지를 묻습니다.',
    yesCondition:
      '한국배구연맹(KOVO) 공식 홈페이지의 V-리그 여자부 팀 성적(승점·승패로 매긴 정규리그 표이며 공격 성공률 같은 부문 기록이 아님)에서 2026-2027 V-리그 여자부 3라운드가 끝난 시점, 곧 2027년 1월 12일(KST)까지 치러진 정규리그 경기 결과를 기준으로 GS칼텍스 서울Kixx가 1위이면 YES로 판정합니다. 3라운드 경기가 연기되어도 그날까지 치러진 경기만 셉니다.',
    noCondition:
      '사건 기한(2027년 1월 12일, KST)까지 치러진 정규리그 경기 결과를 기준으로 다른 팀이 1위이면 NO입니다.',
    // 2027-01-12 23:59:59 KST (Tue): the day of the last round-3 women's game (흥국생명 v 정관장, 19:00);
    // round 4 starts 01-20.
    eventDeadline: '2027-01-12T14:59:59Z',
    primarySource: {
      name: '한국배구연맹(KOVO) 공식 홈페이지 V-리그 여자부 팀 성적',
      url: 'https://kovo.co.kr/games/v-leagues/team-ranks?season=023&gender=2&league=201&round=all',
    },
    fallbackSources: [
      { name: '다음스포츠(Daum) V-리그 여자부 기록', url: 'https://sports.daum.net/record/wvl' },
    ],
    fallbackCondition:
      '1차 출처에서 사건 기한까지의 경기 결과 기준 팀 성적을 확인할 수 없으면 대체 출처의 같은 기준 성적으로 판정합니다.',
    longDelayDays: 14,
    delayHandling:
      '기록 게시가 늦어지면 게시를 기다려 판정하며, 게시가 늦어진 것만으로 NO로 판정하지 않습니다. 1월 20일 4라운드가 시작해 표가 바뀌면 사건 기한까지의 KOVO 공식 경기 결과로 KOVO 규정의 승점·승수 등 기준에 따라 다시 따져 판정합니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에도 사건 기한까지의 경기 결과가 게시되지 않아 확인할 수 없으면 무효(VOID)로 판정합니다. 연기되거나 취소된 경기는 사건 기한까지 치러진 것만 세며, 몰수 경기는 KOVO가 공식 기록에 반영한 결과대로 셉니다.',
    tags: ['V리그', 'GS칼텍스', '한국도로공사', '여자배구'],
    // 2026-12-21 23:59:59 KST (Mon): before the 12-22 19:00 round-3 head-to-head (GS칼텍스 v 한국도로공사).
    // GS then still has 6 round-3 games and 도로공사 5, so the order at the end of round 3 cannot be
    // settled while trading is open.
    closeAt: '2026-12-21T14:59:59Z',
    // 2027-01-12 19:00 KST (Tue): the start of the final round-3 women's game (흥국생명 v 정관장) on
    // KOVO's schedule: https://kovo.co.kr/games/v-leagues/schedules
    scheduledAnnouncementAt: '2027-01-12T10:00:00Z',
    // 2027-01-13 10:00 KST (Wed): the first weekday 10:00 after the deadline, in the break before
    // round 4, with no extra day as the hour is published. No holiday in between.
    scheduledJudgementAt: '2027-01-13T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'football',
    slug: 'acl-elite-jeonbuk-round-of-16-2027',
    title: '전북 현대, AFC 챔피언스리그 엘리트 2026-27 16강에 오를까?',
    description:
      'AFC 챔피언스리그 엘리트 2026-27 리그 스테이지 동부 권역(16팀)에서는 상위 8팀이 16강에 오르며, 전북 현대는 12월 2일 전주에서 감바 오사카를 1-0으로 꺾고 승점 10(3승 1무 2패)으로 8위에 있습니다. 6~8위 상하이 포트·교토 상가·전북이 모두 승점 10이고, 9~11위 세 팀은 승점 7입니다. 전북은 2027년 2월 9일 교토 상가 원정 경기와 2월 16일 상하이 포트와의 홈경기를 남겼습니다. 이 시장은 전북이 리그 스테이지를 동부 권역 8위 안에서 마쳐 16강에 오를지를 묻습니다.',
    yesCondition:
      'AFC 공식 홈페이지의 AFC 챔피언스리그 엘리트 2026/27 리그 스테이지 동부 권역 최종 결과에서 전북 현대 모터스가 8위 안에 들어 16강 진출 팀으로 확정되면 YES로 판정합니다.',
    noCondition:
      '사건 기한(2027년 2월 17일, KST)까지 리그 스테이지가 끝나 전북 현대 모터스가 동부 권역 9위 이하로 정해지면 NO입니다.',
    // 2027-02-17 23:59:59 KST (Wed): the day after East MD8 (02-16), a one-day buffer for a
    // postponed game.
    eventDeadline: '2027-02-17T14:59:59Z',
    primarySource: {
      name: 'AFC 공식 홈페이지 AFC 챔피언스리그 엘리트 Fixtures & Standings',
      url: 'https://www.the-afc.com/en/club/afc_champions_league_elite/fixtures__standings.html',
    },
    fallbackSources: [
      { name: '전북 현대 모터스 공식 홈페이지', url: 'https://hyundai-motorsfc.com/' },
    ],
    fallbackCondition:
      '1차 출처에서 동부 권역 최종 결과를 확인할 수 없으면 전북 현대 모터스 공식 홈페이지의 발표로 판정합니다.',
    longDelayDays: 14,
    delayHandling:
      '최종 결과 게시가 늦어지면 게시를 기다려 판정하며, 게시가 늦어진 것만으로 NO로 판정하지 않습니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에도 전북의 리그 스테이지 최종 결과가 게시되지 않아 확인할 수 없으면 무효(VOID)로 판정합니다. 남은 경기가 취소되거나 사건 기한 뒤로 연기되어 그때까지 전북의 16강 진출 여부가 정해지지 않으면 무효(VOID)로 판정하며, 몰수 경기나 AFC의 징계 결정은 AFC가 공식 반영한 결과대로 판정합니다.',
    tags: ['전북 현대', 'ACLE', 'AFC', 'K리그'],
    // 2027-02-08 23:59:59 KST (Mon): before any remaining East game; the first East MD7 game is at
    // 16:45 KST on 02-09, and Kyoto Sanga v Jeonbuk (Kyoto Stadium) at 19:00 KST that day.
    closeAt: '2027-02-08T14:59:59Z',
    // 2027-02-16 19:00 KST (Tue): all eight East MD8 games, including Jeonbuk v Shanghai Port in
    // Jeonju, kick off together at 10:00 UTC in the fixtures data behind AFC's Fixtures & Standings
    // page. The AFC Competitions Calendar marks ACL Elite MD8-E on 16-17 Feb:
    // https://assets.the-afc.com/downloads/calendars/AFC-Competitions-Calendar-(Jul-2026-Jun-2027)-upd-29Jul.pdf
    scheduledAnnouncementAt: '2027-02-16T10:00:00Z',
    // 2027-02-18 10:00 KST (Thu): the first non-holiday weekday 10:00 after the 02-17 deadline,
    // with no extra day as the hour is published. The 설날 holidays (02-06~02-09) are earlier.
    scheduledJudgementAt: '2027-02-18T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'football',
    slug: 'acl-two-fc-seoul-quarter-final-2027',
    title: 'FC서울, AFC 챔피언스리그2 2026-27 8강에 오를까?',
    description:
      'FC서울은 AFC 챔피언스리그2 2026-27 조별리그 E조를 2승 1무 3패(승점 7)로 페르시브 반둥에 이어 2위로 마쳐 16강에 올랐으며, 16강 상대는 아직 정해지지 않았습니다. 16강은 홈 앤드 어웨이 두 경기로 치르며, AFC 대회 일정상 동부 권역 16강 1차전은 2027년 2월 10~11일, 2차전은 2월 17~18일에 열립니다. 이 시장은 FC서울이 16강을 통과해 8강에 오를지를 묻습니다.',
    yesCondition:
      'AFC 공식 홈페이지 기준으로 FC서울이 AFC 챔피언스리그2 2026/27 16강(1·2차전 합계, 연장전·승부차기 포함)을 통과해 8강 진출 팀으로 확정되면 YES로 판정합니다.',
    noCondition:
      '사건 기한(2027년 3월 2일, KST)까지 16강 경기가 끝나 FC서울이 탈락한 것으로 정해지면 NO입니다.',
    // 2027-03-02 23:59:59 KST (Tue): about 12 days after the last East R16 second-leg date (17-18
    // Feb on the AFC Competitions Calendar), as slack for a rescheduled leg; the East
    // quarter-finals start 10-11 Mar. A 02-28 deadline would put the judgement on 03-03, which the
    // seed checker's holiday list rejects.
    eventDeadline: '2027-03-02T14:59:59Z',
    primarySource: {
      name: 'AFC 공식 홈페이지 AFC 챔피언스리그2 Fixtures & Standings',
      url: 'https://www.the-afc.com/en/club/afc_champions_league_two/fixtures__standings.html',
    },
    fallbackSources: [
      {
        name: 'FC서울 공식 홈페이지 경기 일정/결과',
        url: 'https://www.fcseoul.com/matches/schresultList',
      },
    ],
    fallbackCondition:
      '1차 출처에서 FC서울의 16강 결과를 확인할 수 없으면 FC서울 공식 홈페이지 경기 일정/결과의 16강 1·2차전 결과로 판정합니다.',
    longDelayDays: 14,
    delayHandling:
      '결과 게시가 늦어지면 게시를 기다려 판정하며, 게시가 늦어진 것만으로 NO로 판정하지 않습니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에도 FC서울의 16강 결과가 게시되지 않아 확인할 수 없으면 무효(VOID)로 판정합니다. 16강 경기가 취소되거나 사건 기한 뒤로 연기되어 그때까지 8강 진출 여부가 정해지지 않으면 무효(VOID)로 판정하며, 몰수 경기나 상대 팀의 기권, AFC의 징계 결정은 AFC가 공식 반영한 결과대로 판정합니다.',
    tags: ['FC서울', 'ACL2', 'AFC', 'K리그'],
    // 2027-02-08 23:59:59 KST (Mon): before the earliest ACL Two R16 first-leg dates (West 9-10
    // Feb, East 10-11 Feb on the AFC Competitions Calendar). The knockout draw happens while
    // trading is open, which is intended.
    closeAt: '2027-02-08T14:59:59Z',
    // 2027-02-17 00:00 KST (Wed), a date with no hour: the AFC Competitions Calendar marks ACL Two
    // R16-2(E) on 17-18 Feb 2027, and Seoul's exact date and hour follow the draw, so the earliest
    // instant:
    // https://assets.the-afc.com/downloads/calendars/AFC-Competitions-Calendar-(Jul-2026-Jun-2027)-upd-29Jul.pdf
    scheduledAnnouncementAt: '2027-02-16T15:00:00Z',
    // 2027-03-04 10:00 KST (Thu): the first non-holiday weekday after the 03-02 deadline is Wed
    // 03-03, plus one weekday because Seoul's R16 hours are not published. 3·1절 (Mon 03-01) is the
    // only public holiday that week.
    scheduledJudgementAt: '2027-03-04T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'baseball',
    slug: 'kbo-2027-fa-all-22-signed-by-jan-31-2027',
    title: 'KBO 2027년 FA 승인 선수 22명, 2027년 1월 31일까지 모두 계약이 공시될까?',
    description:
      "KBO는 2026년 11월 16일 2027년 FA 승인 선수 22명을 공시했고, 12월 3일 오후 기준으로 양의지·최지훈·오태곤·문승원(원소속 구단 잔류)과 구자욱(SSG 이적) 5명이 계약했으며 원태인·홍창기·박동원 등 17명은 아직 계약하지 않았습니다. KBO 선수 이동 현황의 날짜는 구단의 계약 발표일과 다를 수 있으며, 11월 17일 계약이 발표된 양의지·오태곤은 11월 30일 날짜로 올라 있습니다. 최근 네 차례 FA 시장의 마지막 'FA 계약' 공시일은 2023년 3월 30일, 2024년 1월 31일, 2025년 2월 5일, 2026년 2월 9일이었습니다. 이 시장은 이번 FA 승인 선수 22명 전원의 계약이 2027년 1월 31일까지 공시될지를 묻습니다.",
    yesCondition:
      "KBO 공식 홈페이지 선수 이동 현황에 2027년 FA 승인 선수 22명 전원의 'FA 계약'이 목록의 날짜 2027년 1월 31일 이하로 올라 있으면 YES로 판정합니다. 원소속 구단과 계약한 뒤 트레이드되는 경우(사인 앤드 트레이드)도 'FA 계약'으로 올라 있으면 계약으로 봅니다.",
    noCondition:
      "사건 기한(2027년 1월 31일, KST)까지의 날짜로 'FA 계약'이 올라 있는 승인 선수가 22명에 못 미치면 NO입니다. 해외 구단 입단이나 은퇴처럼 KBO 구단과 계약하지 않은 선수가 한 명이라도 있어도 NO입니다.",
    // 2027-01-31 23:59:59 KST (Sun): the rule's own deadline, checked against the date column of 선수
    // 이동 현황 (항목 'FA 계약').
    eventDeadline: '2027-01-31T14:59:59Z',
    primarySource: {
      name: 'KBO 공식 홈페이지 선수 이동 현황',
      url: 'https://www.koreabaseball.com/Player/Trade.aspx',
    },
    fallbackSources: [],
    fallbackCondition: '',
    longDelayDays: 14,
    delayHandling:
      "선수 이동 현황 게시가 늦어지면 게시를 기다려 판정하며, 게시가 늦어진 것만으로 NO로 판정하지 않습니다. 목록의 날짜가 2027년 1월 31일 이하인 'FA 계약'은 그 뒤에 게시되어도 인정하며, 구단이 1월 31일까지 계약을 발표했는데 목록에 아직 게시되지 않았으면 게시를 기다려 목록의 날짜로 판정합니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처에서 22명의 'FA 계약' 날짜를 확인할 수 없으면 무효(VOID)로 판정합니다. 구단이 발표한 계약이 취소되어 목록에 'FA 계약'으로 올라가지 않은 선수나, 계약이 미뤄져 목록의 날짜가 2027년 1월 31일보다 늦은 선수는 기한 안에 계약하지 않은 것으로 셉니다. 계약이 올라간 뒤 해지되어도 판정은 바뀌지 않습니다.",
    tags: ['KBO', 'FA', '스토브리그', '프로야구'],
    // 2027-01-10 23:59:59 KST (Sun): three weeks before the deadline; YES could be public before
    // then only if every remaining FA were posted, which happened by 01-10 in no recent cycle. NO
    // can become public at any time if an approved player signs abroad or retires, which points to
    // no particular close.
    closeAt: '2027-01-10T14:59:59Z',
    // 없음: KBO has no release calendar; it posts each FA contract on 선수 이동 현황 with its own date,
    // which can trail the club's announcement by about two weeks:
    // https://www.koreabaseball.com/Player/Trade.aspx
    scheduledAnnouncementAt: null,
    // 2027-02-02 10:00 KST (Tue): 01-31 is a Sunday, so the first weekday is Mon 02-01, plus one
    // weekday because the list states no time. No holiday in between; 설날 starts 02-06.
    scheduledJudgementAt: '2027-02-02T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'movies',
    slug: 'oscar-99-jeon-doyeon-actress-nomination-2027',
    title: '전도연이 제99회 아카데미 여우주연상 후보에 오를까?',
    description:
      "이창동 감독의 영화 '가능한 사랑'은 영화진흥위원회가 고른 제99회 아카데미 국제장편영화상 부문 한국 출품작입니다. 주연 전도연은 12월 1일(현지 시간) 발표된 뉴욕영화비평가협회(NYFCC) 여우주연상 수상자로 선정되었으며, 이 상을 받은 아시아 배우는 전도연이 처음입니다. 미국 영화예술과학아카데미(AMPAS)는 2027년 1월 21일(미국 시간) 제99회 아카데미 시상식의 부문별 후보를 발표할 예정입니다. 이 시장은 전도연이 여우주연상 후보 다섯 자리 가운데 하나에 들지를 묻습니다.",
    yesCondition:
      "미국 영화예술과학아카데미(AMPAS)가 발표하는 제99회 아카데미 여우주연상(Actress in a Leading Role) 후보 명단에 전도연(Jeon Do-yeon, '가능한 사랑')이 들어 있으면 YES로 판정합니다. 처음 발표된 후보 명단으로 판정하며 이후 후보 자격의 변경은 반영하지 않습니다.",
    noCondition:
      '사건 기한(2027년 1월 22일 16:59:59, KST)까지 발표된 여우주연상 후보 명단에 전도연이 없으면 NO입니다. 사건 기한은 후보 발표 예정일인 미국 태평양 시간 1월 21일이 끝나는 시각입니다.',
    // 2027-01-22 16:59:59 KST (Fri), i.e. 2027-01-21 23:59:59 PST: the end of the US date the
    // Academy names for the nominations announcement.
    eventDeadline: '2027-01-22T07:59:59Z',
    primarySource: {
      name: '아카데미(AMPAS) 공식 사이트 2027 Academy Awards 후보·수상 페이지',
      url: 'https://www.oscars.org/oscars/ceremonies/2027',
    },
    fallbackSources: [
      {
        name: '아카데미(AMPAS) 보도자료실(Academy Press Office)',
        url: 'https://press.oscars.org/',
      },
      { name: '연합뉴스 연예 기사 목록', url: 'https://www.yna.co.kr/entertainment/all' },
    ],
    fallbackCondition:
      '1차 출처가 열리지 않거나 아직 제99회 후보 명단을 싣지 않았으면 대체 출처인 아카데미 보도자료실의 후보 발표 자료로 판정하고, 그것도 확인할 수 없으면 연합뉴스의 후보 발표 보도로 판정합니다.',
    longDelayDays: 14,
    delayHandling:
      '후보 명단의 게시가 늦어지면 게시를 기다려 판정하며, 게시가 늦어진 것만으로 NO로 판정하지 않습니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에도 제99회 여우주연상 후보 명단이 게시되지 않아 확인할 수 없으면 무효(VOID)로 판정합니다. 후보 발표일이 바뀌어도 사건 기한 안에 발표되면 그 명단으로 판정하고, 후보 발표가 사건 기한 뒤로 연기되거나 취소되면 무효(VOID)로 판정합니다.',
    tags: ['아카데미', '시상식', '전도연', '가능한 사랑', '한국 영화'],
    // 2027-01-20 22:59:59 KST (Wed): 60 minutes and 1 second before the 00:00 KST stand-in for the
    // 01-21 announcement, which has no published hour (it usually comes in the US morning, late
    // evening KST on 01-21). The 12-15 shortlists do not cover acting categories, so nothing
    // earlier settles the question.
    closeAt: '2027-01-20T13:59:59Z',
    // 2027-01-21 00:00 KST (Thu), a date with no hour: the Academy's key-dates page lists 'Oscars
    // Nominations Announcement: Thursday, January 21, 2027' with no time and says 'All dates are
    // subject to change': https://www.oscars.org/99th-oscars-and-academy-key-dates
    scheduledAnnouncementAt: '2027-01-20T15:00:00Z',
    // 2027-01-26 10:00 KST (Tue): the deadline (Fri 01-22 16:59:59 KST) is later than the
    // announcement; the first weekday 10:00 after it is Mon 01-25, plus one weekday because the
    // release has no hour. No Korean public holiday in January 2027 after 01-01.
    scheduledJudgementAt: '2027-01-26T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'movies',
    slug: 'korea-box-office-admissions-120m-2026',
    title: '2026년 국내 극장 관객 수가 1억 2천만 명 이상일까?',
    description:
      "영화진흥위원회 통합전산망(KOBIS)에 따르면 2026년 극장 관객 수는 12월 3일까지 1억 973만 4,143명으로 2025년 한 해(1억 608만 8,598명)보다 많지만, 11월 한 달 관객은 465만 4,184명으로 1년 전(738만 2,983명)보다 약 37% 줄었습니다. 12월 16일에는 '어벤져스: 둠스데이'와 '듄: 파트 3'이 개봉할 예정입니다. 이 시장은 2026년 한 해의 전체 극장 관객 수가 1억 2,000만 명 이상일지를 묻습니다.",
    yesCondition:
      "영화진흥위원회 통합전산망(KOBIS) 테마통계 '연도별 총 관객수 및 매출액' 표의 2026년 전체 관객수가 120,000,000명 이상이면 YES로 판정합니다. 예정 판정 시각(2027년 1월 4일 10:00, KST)에 이 표에 나온 값으로 판정하며 이후 정정치는 반영하지 않습니다.",
    noCondition:
      '사건 기한(2026년 12월 31일, KST)까지인 2026년 한 해의 전체 관객수가 120,000,000명 미만이면 NO입니다.',
    // 2026-12-31 23:59:59 KST (Thu): end of the year being counted.
    eventDeadline: '2026-12-31T14:59:59Z',
    primarySource: {
      name: '영화진흥위원회 통합전산망(KOBIS) 연도별 총 관객수 및 매출액',
      url: 'https://www.kobis.or.kr/kobis/business/stat/them/findYearlyTotalList.do',
    },
    fallbackSources: [
      {
        name: '영화진흥위원회 통합전산망(KOBIS) 월별 총 관객수 및 매출액',
        url: 'https://www.kobis.or.kr/kobis/business/stat/them/findMonthlyTotalList.do',
      },
    ],
    fallbackCondition:
      '1차 출처의 연도별 표에서 2026년 전체 관객수를 확인할 수 없으면 대체 출처의 2026년 1월~12월 관객수 합계로 판정합니다.',
    longDelayDays: 14,
    delayHandling:
      '집계 공개가 늦어지면 공개를 기다려 판정하며, 공개가 늦어진 것만으로 NO로 판정하지 않습니다. 2026년 관객 수는 사건 기한에 정해지며, 통합전산망은 전날 집계를 다음 날 오전까지 보정합니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에도 2026년 전체 관객수가 공개되지 않아 확인할 수 없으면 무효(VOID)로 판정합니다. 개봉 예정작의 개봉일이 바뀌거나 개봉이 연기·취소되어도 그해의 전체 관객수로 판정합니다.',
    tags: ['KOBIS', '박스오피스', '극장 관객', '영화진흥위원회'],
    // 2026-12-21 23:59:59 KST (Mon): the 2026 total cannot reach 120M by then, even with the 12-16
    // openings, and the 12-21 count is posted only the next morning.
    closeAt: '2026-12-21T14:59:59Z',
    // 없음: KOBIS updates daily with no release calendar, and a day's figures keep being updated
    // until the next morning ('익일 오전까지 계속 업데이트'):
    // https://www.kobis.or.kr/kobis/business/stat/them/findYearlyTotalList.do
    scheduledAnnouncementAt: null,
    // 2027-01-04 10:00 KST (Mon): the first weekday 10:00 after the 12-31 deadline that is not a
    // holiday (01-01 is one, then a weekend). The 12-31 count settles by the morning of 01-01, so
    // no extra weekday, as in the existing KOBIS market.
    scheduledJudgementAt: '2027-01-04T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'tv',
    slug: 'mbc-drama-awards-daesang-iu-2026',
    title: '2026 MBC 연기대상 대상, 아이유가 받을까?',
    description:
      "MBC는 '2026 MBC 연기대상'을 12월 30일 방송한다고 12월 2일 밝혔습니다. 언론은 '21세기 대군부인'의 아이유, '판사 이한영'의 지성, '유부녀 킬러'의 공효진을 올해 대상 후보로 거론합니다. '21세기 대군부인'의 최고 시청률 13.8%는 올해 MBC 금토드라마 가운데 가장 높고, '판사 이한영'은 13회에서 전국 시청률 13.6%(닐슨코리아)를 기록했습니다. 이 시장은 이 시상식의 대상을 아이유가 받을지를 묻습니다.",
    yesCondition:
      '2026 MBC 연기대상 시상식에서 아이유(이지은)가 대상 수상자로 발표되면 YES로 판정합니다. 공동 수상도 YES입니다.',
    noCondition:
      '사건 기한(2026년 12월 31일, KST)까지 열린 2026 MBC 연기대상의 대상 수상자에 아이유가 없거나 대상 시상이 없으면 NO입니다.',
    // 2026-12-31 23:59:59 KST (Thu): one day of slack after the 12-30 broadcast, so an overrun past
    // midnight is covered.
    eventDeadline: '2026-12-31T14:59:59Z',
    primarySource: {
      name: 'iMBC 연예(MBC 자회사 iMBC의 연예 뉴스)',
      url: 'https://enews.imbc.com/',
    },
    fallbackSources: [
      { name: 'MBC 뉴스 홈페이지', url: 'https://imnews.imbc.com/' },
      { name: '연합뉴스 연예 기사 목록', url: 'https://www.yna.co.kr/entertainment/all' },
    ],
    fallbackCondition:
      '1차 출처에서 대상 수상자를 확인할 수 없으면 대체 출처를 순서대로 확인합니다.',
    longDelayDays: 14,
    delayHandling:
      '수상 결과의 게시가 늦어지면 게시를 기다려 판정하며, 게시가 늦어진 것만으로 NO로 판정하지 않습니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에도 수상 결과가 게시되지 않아 대상 수상자를 확인할 수 없으면 무효(VOID)로 판정합니다. 방송일이 바뀌어도 사건 기한 안에 시상식이 열리면 그 결과로 판정하며, 사건 기한 안에 녹화한 시상식이 기한 뒤에 방송되면 방송으로 공개된 결과로 판정합니다. 시상식이 취소되거나 사건 기한 뒤로 연기되면 무효(VOID)로 판정합니다.',
    tags: ['연기대상', '시상식', 'MBC', '아이유', '21세기 대군부인'],
    // 2026-12-22 23:59:59 KST (Tue): a week before the show. MBC does not announce 대상 nominees
    // early (in 2024 the lineup came on 12-27 for a 12-30 show), so this stops trading before a
    // nominee list or attendance reports in the final days.
    closeAt: '2026-12-22T14:59:59Z',
    // 2026-12-30 00:00 KST (Wed), a date with no hour: MBC said on 2026-12-02 that the show airs on
    // the 30th and gave no start time, so the day's earliest instant. In 2024 the show was recorded
    // on 12-30 and aired on 01-05 after the 12-29 air disaster, hence the recorded-show clause.
    // Source (Tenasia [공식]): https://www.tenasia.co.kr/article/2026120237044
    scheduledAnnouncementAt: '2026-12-29T15:00:00Z',
    // 2027-01-05 10:00 KST (Tue): after the 12-31 deadline, 01-01 is a holiday and 01-02~03 a
    // weekend, so Mon 01-04 is the first weekday, plus one weekday because no hour is stated.
    scheduledJudgementAt: '2027-01-05T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'tv',
    slug: 'kbs-drama-awards-daesang-namgoong-min-2026',
    title: '2026 KBS 연기대상 대상, 남궁민이 받을까?',
    description:
      "KBS는 '2026 KBS 연기대상'을 12월 31일 생중계하며 장성규·최수영·문상민이 진행한다고 11월 17일 밝혔습니다. 올해 KBS 2TV 드라마 '결혼의 완성'에서 주연을 맡은 남궁민은 SBS(2020년)와 MBC(2021·2023년) 연기대상에서 대상을 받았지만 KBS에서는 아직 받은 적이 없습니다. 이 시장은 이 시상식의 대상을 남궁민이 받을지를 묻습니다.",
    yesCondition:
      '2026 KBS 연기대상 시상식에서 남궁민이 대상 수상자로 발표되면 YES로 판정합니다. 공동 수상도 YES입니다.',
    noCondition:
      '사건 기한(2027년 1월 1일 02:00, KST)까지 열린 2026 KBS 연기대상의 대상 수상자에 남궁민이 없거나 대상 시상이 없으면 NO입니다. 사건 기한은 12월 31일 생중계가 자정을 넘길 때를 감안한 시각입니다.',
    // 2027-01-01 02:00 KST (Fri): the 12-31 live show plus room for an overrun past midnight.
    eventDeadline: '2026-12-31T17:00:00Z',
    primarySource: {
      name: 'KBS 뉴스 홈페이지',
      url: 'https://news.kbs.co.kr/news/pc/main/main.html',
    },
    fallbackSources: [
      { name: '연합뉴스 연예 기사 목록', url: 'https://www.yna.co.kr/entertainment/all' },
      { name: 'iMBC 연예(MBC 자회사 iMBC의 연예 뉴스)', url: 'https://enews.imbc.com/' },
    ],
    fallbackCondition:
      '1차 출처에서 대상 수상자를 확인할 수 없으면 대체 출처를 순서대로 확인합니다.',
    longDelayDays: 14,
    delayHandling:
      '수상 결과의 게시가 늦어지면 게시를 기다려 판정하며, 게시가 늦어진 것만으로 NO로 판정하지 않습니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에도 수상 결과가 게시되지 않아 대상 수상자를 확인할 수 없으면 무효(VOID)로 판정합니다. 생중계 시각이 바뀌어도 사건 기한 안에 대상이 발표되면 그 결과로 판정하며, 사건 기한 안에 녹화한 시상식이 기한 뒤에 방송되면 방송으로 공개된 결과로 판정합니다. 시상식이 취소되거나 사건 기한 뒤로 연기되면 무효(VOID)로 판정합니다.',
    tags: ['연기대상', '시상식', 'KBS', '남궁민', '결혼의 완성'],
    // 2026-12-22 23:59:59 KST (Tue): a few days before KBS's 대상 nominee list, which came on 12-26
    // in both 2024 and 2025; a list without him would settle NO.
    closeAt: '2026-12-22T14:59:59Z',
    // 2026-12-31 00:00 KST (Thu), a date with no hour: KBS confirmed on 2026-11-17 that the show
    // airs live on Thu 12-31 and gave no start time, so the day's earliest instant. Source (iMBC):
    // https://enews.imbc.com/News/RetrieveNewsInfo/525115
    scheduledAnnouncementAt: '2026-12-30T15:00:00Z',
    // 2027-01-05 10:00 KST (Tue): after the 01-01 02:00 deadline, 01-01 is a holiday and 01-02~03 a
    // weekend, so Mon 01-04 is the first weekday, plus one weekday because no hour is stated.
    scheduledJudgementAt: '2027-01-05T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'music',
    slug: 'golden-disc-41-digital-daesang-ive-2027',
    title: '제41회 골든디스크어워즈 디지털 음원 대상, 아이브가 받을까?',
    description:
      "제41회 골든디스크어워즈는 2027년 1월 9~10일 베트남 하노이 VEC에서 열리며, 디지털 음원 부문 수상자는 2025년 11월 초부터 2026년 10월 말까지 발매된 곡의 음원 이용량(60%)과 전문가 심사(40%)로 정합니다. 11월 25일 발표된 디지털 음원 본상 후보 20팀에는 아이브와 방탄소년단, 코르티스, 악뮤 등이 올랐습니다. 아이브의 'BANG BANG'은 MMA 2026 올해의 베스트송을, 코르티스의 'REDRED'는 2026 MAMA AWARDS 올해의 노래를 받았습니다. 이 시장은 디지털 음원 대상을 아이브가 받을지를 묻습니다.",
    yesCondition:
      '제41회 골든디스크어워즈 시상식에서 아이브(IVE)가 디지털 음원 부문 대상 수상자로 발표되면 YES로 판정합니다. 공동 수상도 YES이며, 음반 대상과 아티스트 대상은 이 시장과 관계없습니다.',
    noCondition:
      '사건 기한(2027년 1월 11일 02:00, KST)까지 열린 시상식의 디지털 음원 대상 수상자에 아이브가 없거나 이 부문 대상 시상이 없으면 NO입니다.',
    // 2027-01-11 02:00 KST (Mon): the end of the second ceremony night (01-10, from 20:00 KST) plus
    // an overrun; the organisers have not said which night the digital 대상 is given.
    eventDeadline: '2027-01-10T17:00:00Z',
    primarySource: {
      name: '골든디스크어워즈 공식 홈페이지',
      url: 'https://www.goldendisc.co.kr/ko',
    },
    fallbackSources: [
      { name: '일간스포츠 홈페이지', url: 'https://isplus.com/' },
      { name: '연합뉴스 연예 기사 목록', url: 'https://www.yna.co.kr/entertainment/all' },
    ],
    fallbackCondition:
      '1차 출처에서 디지털 음원 대상 수상자를 확인할 수 없으면 대체 출처를 순서대로 확인합니다.',
    longDelayDays: 14,
    delayHandling:
      '수상 결과의 게시가 늦어지면 게시를 기다려 판정하며, 게시가 늦어진 것만으로 NO로 판정하지 않습니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에도 수상 결과가 게시되지 않아 디지털 음원 대상 수상자를 확인할 수 없으면 무효(VOID)로 판정합니다. 시상식 날짜나 장소가 바뀌어도 사건 기한 안에 디지털 음원 대상이 발표되면 그 결과로 판정하고, 시상식이 취소되거나 사건 기한 뒤로 연기되면 무효(VOID)로 판정합니다.',
    tags: ['골든디스크', '시상식', '아이브', 'BANG BANG', 'K-팝'],
    // 2027-01-08 23:59:59 KST (Fri): the day before Day 1, more than 60 minutes before its 20:00
    // KST start.
    closeAt: '2027-01-08T14:59:59Z',
    // 2027-01-09 20:00 KST (Sat): the Day-1 start, the earliest possible reveal. The official About
    // page gives '2027년 1월 9일(토)~1월 10일(일) 저녁 8시 (KST 8:00 PM)' in Hanoi:
    // https://www.goldendisc.co.kr/ko/about
    scheduledAnnouncementAt: '2027-01-09T11:00:00Z',
    // 2027-01-11 10:00 KST (Mon): the first weekday 10:00 after the 01-11 02:00 deadline, with no
    // extra weekday as the publisher states an hour. 01-11 is not a holiday.
    scheduledJudgementAt: '2027-01-11T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'games',
    slug: 'ncsoft-astraea-oratio-korea-launch-2027',
    title: "엔씨 '아스트라에 오라티오', 2027년 3월까지 국내 정식 출시될까?",
    description:
      "'아스트라에 오라티오'는 디나미스 원이 개발하고 엔씨가 서비스하는 신전기 마법 RPG입니다. 박병무 엔씨 공동대표는 11월 11일 3분기 실적 발표 컨퍼런스콜에서 2027년 신작 가운데 이 게임이 1분기에 가장 먼저 출시될 것으로 기대한다고 말했고, 디나미스 원의 임종규 게임 디렉터는 12월 4일 AGF 2026 미디어 간담회에서 2027년 1분기 출시를 목표로 막바지 작업을 하고 있다고 밝혔습니다. 이 시장은 이 게임이 2027년 3월 31일까지 국내에 정식 출시될지를 묻습니다.",
    yesCondition:
      "2027년 3월 31일(KST)까지 '아스트라에 오라티오'의 국내 정식 서비스가 시작되어 일반 이용자가 모바일이나 PC로 내려받아 플레이할 수 있으면 YES로 판정합니다. 공식 사이트의 정식 서비스 시작 공지나 엔씨 뉴스룸의 정식 출시 보도자료로 확인합니다.",
    noCondition:
      '사전 예약, 사전 다운로드, 비공개·공개 테스트, 한국을 뺀 지역의 출시만으로는 NO입니다. 사건 기한(2027년 3월 31일, KST)까지 국내 정식 서비스가 시작되지 않으면 NO로 판정합니다.',
    // 2027-03-31 23:59:59 KST (Wed): the end of the Q1 2027 target window.
    eventDeadline: '2027-03-31T14:59:59Z',
    primarySource: {
      name: "엔씨 '아스트라에 오라티오' 공식 사이트",
      url: 'https://astraeoratio.plaync.com/ko-kr',
    },
    fallbackSources: [
      { name: '엔씨(NC) 뉴스룸 보도자료', url: 'https://www.nc.com/newsroom/news/' },
    ],
    fallbackCondition:
      '1차 출처에서 국내 정식 서비스 시작을 확인할 수 없으면 대체 출처인 엔씨 뉴스룸의 보도자료로 판정합니다.',
    longDelayDays: 14,
    delayHandling:
      '사건 기한 안에 시작된 정식 서비스는 확인이 늦어져도 인정하며, 확인이 늦어진 것만으로 NO로 판정하지 않습니다. 1차 출처에 정식 서비스 시작 공지가 게시되지 않았으면 대체 출처인 엔씨 뉴스룸의 보도자료로 확인하며, 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에서도 국내 정식 서비스 시작 여부를 확인할 수 없으면 무효(VOID)로 판정합니다. 출시 예정일만 밝힌 공지는 출시가 아니며, 출시가 취소되거나 사건 기한 뒤로 연기된 것은 사건이 기한 안에 일어나지 않은 것으로 봅니다. 정식 서비스를 시작한 뒤 점검이나 중단이 있어도 판정은 바뀌지 않습니다.',
    tags: ['엔씨', '아스트라에 오라티오', '디나미스 원', '게임 출시'],
    // 2026-12-22 23:59:59 KST (Tue): no launch can come before then, as no launch date or
    // pre-registration had been announced by 2026-12-04 and an NC launch follows a pre-registration
    // period. Closing before year-end stops trading before a pre-registration or launch-date
    // notice, which would make YES much likelier.
    closeAt: '2026-12-22T14:59:59Z',
    // 없음: there is no release calendar; the only guidance is 'Q1 2027', from NC's Q3 earnings call
    // (2026-11-11) and the AGF 2026 media briefing (2026-12-04).
    scheduledAnnouncementAt: null,
    // 2027-04-01 10:00 KST (Thu): the first weekday 10:00 after the 03-31 deadline; a launch is
    // public as soon as it happens, as in the tri-fold and 6G markets. 04-01 is not a holiday.
    scheduledJudgementAt: '2027-04-01T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'semiconductors',
    slug: 'semiconductor-exports-december-720-2026',
    title: '2026년 12월 반도체 수출액이 720억 달러 이상일까?',
    description:
      '산업통상부는 매달 1일 전달의 수출입 동향을 발표합니다. 2026년 11월 반도체 수출액은 629.8억 달러로 월 기준 역대 최대였고, 9월(603억 달러)과 10월(564억 달러)에 이어 3개월 연속 500억 달러를 넘었습니다. 12월 실적은 예년처럼 2027년 1월 1일 연간 수출입 동향과 함께 나올 것으로 보입니다. 이 시장은 2026년 12월 반도체 수출액이 720억 달러 이상일지를 묻습니다.',
    yesCondition:
      '산업통상부가 발표하는 2026년 12월 수출입 동향 보도자료(연간 수출입 동향과 함께 나오는 경우 포함)에 적힌 2026년 12월 반도체 수출액이 720.0억 달러 이상이면 YES로 판정합니다. 본문에 소수점 첫째 자리까지 적힌 금액이 있으면 그 금액으로, 없으면 품목별 수출 표의 금액으로 판정합니다. 처음 공표된 값으로 판정하며 이후 정정치는 반영하지 않습니다.',
    noCondition:
      '사건 기한(2026년 12월 31일, KST)까지인 12월의 반도체 수출액이 720.0억 달러 미만이면 NO입니다.',
    // 2026-12-31 23:59:59 KST (Thu): end of the month being measured.
    eventDeadline: '2026-12-31T14:59:59Z',
    primarySource: {
      name: '산업통상부 보도·참고자료 게시판(수출입 동향)',
      url: 'https://www.motir.go.kr/kor/article/ATCL3f49a5a8c',
    },
    fallbackSources: [
      {
        name: '대한민국 정책브리핑 보도자료 게시판',
        url: 'https://www.korea.kr/briefing/pressReleaseList.do',
      },
    ],
    fallbackCondition:
      '1차 출처에서 해당 보도자료를 확인할 수 없으면 대한민국 정책브리핑에 게시된 같은 보도자료로 판정합니다.',
    longDelayDays: 14,
    delayHandling:
      '공표가 늦어지거나 공표일이 연기되면 공표를 기다려 판정하며, 공표가 늦어진 것만으로 NO로 판정하지 않습니다. 12월 수출액은 그달의 실적으로 정해지며 공표는 사건 기한 뒤에 나옵니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에도 12월 반도체 수출액이 공표되지 않아 확인할 수 없거나, 수출입 동향 공표가 취소되거나 품목 분류가 바뀌어 반도체 수출액이 따로 나오지 않으면 무효(VOID)로 판정합니다.',
    tags: ['반도체', '수출', '산업통상부'],
    // 2026-12-31 22:59:59 KST (Thu): 60 minutes before the 2027-01-01 00:00 KST release instant
    // (the release date has no hour). Customs partial data for 12-01~10 and 12-01~20 moves views
    // but does not decide the outcome.
    closeAt: '2026-12-31T13:59:59Z',
    // 2027-01-01 00:00 KST (Fri), a date with no hour: 지표누리 says the ministry publishes the
    // previous month's trade data on the 1st of every month, and '2025년 연간 및 12월 수출입 동향' was
    // registered on 2026-01-01, a holiday: https://www.index.go.kr/unify/idx-info.do?idxCd=1066
    scheduledAnnouncementAt: '2026-12-31T15:00:00Z',
    // 2027-01-05 10:00 KST (Tue): 01-01 (Fri) is a public holiday, then a weekend, so the first
    // weekday 10:00 after the release is Mon 01-04, plus one weekday because the publisher states
    // no hour.
    scheduledJudgementAt: '2027-01-05T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'semiconductors',
    slug: 'sk-hynix-q4-operating-margin-83pct-2026',
    title: 'SK하이닉스의 2026년 4분기 영업이익률이 83% 이상일까?',
    description:
      'SK하이닉스는 분기가 끝나고 한 달 안팎이 지나 뉴스룸에 경영실적을 발표합니다. 2026년 영업이익률(K-IFRS 기준)은 1분기 72%, 2분기 76%, 3분기 80%로 높아졌고, 최근 두 해의 4분기 실적은 2025년 1월 23일과 2026년 1월 28일에 나왔습니다. 이 시장은 2026년 4분기 영업이익률이 83% 이상일지를 묻습니다.',
    yesCondition:
      'SK하이닉스가 뉴스룸에 발표하는 2026년 4분기 경영실적(연간 실적과 함께 발표되는 경우 포함)에서 K-IFRS 기준 4분기 영업이익률이 83% 이상이면 YES로 판정합니다. 발표문에 적힌 4분기 영업이익률(적혀 있지 않으면 4분기 영업이익을 매출액으로 나눈 백분율)을 소수점 첫째 자리에서 반올림한 값으로 판정합니다. 처음 발표된 값으로 판정하며 이후 정정치는 반영하지 않습니다.',
    noCondition:
      '사건 기한(2026년 12월 31일, KST)까지인 4분기의 영업이익률이 같은 방식으로 82% 이하이면 NO입니다.',
    // 2026-12-31 23:59:59 KST (Thu): end of the quarter being measured.
    eventDeadline: '2026-12-31T14:59:59Z',
    primarySource: {
      name: 'SK하이닉스 뉴스룸 IR 게시판(경영실적 발표)',
      url: 'https://news.skhynix.co.kr/category/ir/',
    },
    fallbackSources: [
      {
        name: 'SK하이닉스 영문 뉴스룸 IR 게시판(Earnings Release)',
        url: 'https://news.skhynix.com/en/category/ir/',
      },
    ],
    fallbackCondition:
      '1차 출처에서 4분기 실적을 확인할 수 없으면 SK하이닉스 영문 뉴스룸 IR 게시판에 실린 같은 실적 발표로 판정합니다.',
    longDelayDays: 14,
    delayHandling:
      '실적 발표가 늦어지거나 발표일이 연기되면 발표를 기다려 판정하며, 발표가 늦어진 것만으로 NO로 판정하지 않습니다. 4분기 실적은 그 분기의 영업으로 정해지며 발표는 사건 기한 뒤에 나옵니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에도 4분기 실적이 발표되지 않아 확인할 수 없거나, 실적 발표가 취소되거나 K-IFRS 기준 4분기 매출액과 영업이익이 나오지 않으면 무효(VOID)로 판정합니다.',
    tags: ['SK하이닉스', '반도체', '실적', 'HBM'],
    // 2027-01-19 23:59:59 KST (Tue): ahead of the earliest recent Q4 release (2025-01-23). SK hynix
    // posts a conference-call notice about a week ahead, which does not reveal the result.
    closeAt: '2027-01-19T14:59:59Z',
    // 없음: SK hynix has no published results calendar. Q4 results came with the full year on
    // 2025-01-23 (Q4 2024) and 2026-01-28 (Q4 2025).
    scheduledAnnouncementAt: null,
    // 2027-01-29 10:00 KST (Fri): a judgement right after the deadline plus the 14-day long delay
    // would end 01-18, before the usual release, so judgement is placed after the latest recent
    // first appearance (01-28, in 2026). The long delay then runs to 02-12.
    scheduledJudgementAt: '2027-01-29T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'devices',
    slug: 'msit-5g-average-download-1000mbps-2026',
    title: '2026년 통신서비스 품질평가의 5G 평균 다운로드 속도가 1,000Mbps 이상일까?',
    description:
      '과기정통부는 해마다 연말에 통신서비스 품질평가 결과를 발표하며, 2025년 평가(2025년 12월 30일 발표)에서 5G·LTE 동시측정 방식으로 잰 통신 3사 평균 5G 다운로드 속도는 973.55Mbps였습니다(측정 방식이 달랐던 2024년 평가는 1,025.52Mbps). 2026년 평가는 동시측정 방식을 유지하면서 취약 가능성이 큰 실내 시설의 평가 비중을 높이고 공동망 평가 물량을 60곳에서 102곳으로 늘렸으며, 결과는 12월에 발표할 예정입니다. 이 시장은 2026년 평가의 5G 평균 다운로드 속도가 1,000Mbps 이상일지를 묻습니다.',
    yesCondition:
      '과기정통부가 발표하는 2026년 통신서비스 품질평가 결과 보도자료의 통신 3사 평균 5G 다운로드 전송속도(5G·LTE 동시측정 기준 전국 평균)가 1,000.00Mbps 이상이면 YES로 판정합니다. 측정 방식별 수치가 여럿 실리면 5G·LTE 동시측정 기준의 전국 3사 평균으로 판정합니다. 처음 공표된 값으로 판정하며 이후 정정치는 반영하지 않습니다.',
    noCondition:
      '사건 기한(2026년 12월 31일, KST)까지인 2026년 평가의 해당 수치가 1,000.00Mbps 미만이면 NO입니다.',
    // 2026-12-31 23:59:59 KST (Thu): end of the 2026 evaluation year whose result the market asks
    // about.
    eventDeadline: '2026-12-31T14:59:59Z',
    primarySource: {
      name: '과학기술정보통신부 보도자료 게시판',
      url: 'https://www.msit.go.kr/bbs/list.do?sCode=user&mPid=208&mId=307',
    },
    fallbackSources: [
      {
        name: '대한민국 정책브리핑 보도자료 게시판',
        url: 'https://www.korea.kr/briefing/pressReleaseList.do',
      },
    ],
    fallbackCondition:
      '1차 출처에서 결과 보도자료를 확인할 수 없으면 대한민국 정책브리핑에 게시된 같은 보도자료로 판정합니다.',
    longDelayDays: 30,
    delayHandling:
      '결과 발표가 늦어지거나 발표일이 연기되면 발표를 기다려 판정하며, 발표가 늦어진 것만으로 NO로 판정하지 않습니다. 발표가 2027년으로 넘어가도 2026년 평가의 결과로 판정합니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에도 2026년 평가 결과가 발표되지 않아 확인할 수 없거나, 2026년 평가가 취소되거나 평가 방식이 바뀌어 5G·LTE 동시측정 기준의 3사 평균 5G 다운로드 속도가 나오지 않으면 무효(VOID)로 판정합니다.',
    tags: ['5G', '통신품질평가', '과기정통부', '통신사'],
    // 2026-12-20 23:59:59 KST (Sun), before 12-21 on purpose: MSIT gives only 'December' for the
    // release, so it could come any day after, and the 2024 and 2025 results came out on 12-30 at
    // 12:00. Trading stops before that window opens.
    closeAt: '2026-12-20T14:59:59Z',
    // 없음: MSIT's 2026 evaluation plan (보도 2026-05-07 12:00) says results come in December with no
    // day:
    // https://www.msit.go.kr/bbs/view.do?sCode=user&mId=307&mPid=208&bbsSeqNo=94&nttSeqNo=3187284
    scheduledAnnouncementAt: null,
    // 2027-01-04 10:00 KST (Mon): the first weekday 10:00 after the 12-31 deadline that is not a
    // holiday (01-01 is one, then a weekend). The 30-day long delay covers a release that slips
    // into January.
    scheduledJudgementAt: '2027-01-04T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'devices',
    slug: 'galaxy-s27-unpacked-by-january-2027',
    title: '삼성전자가 2027년 1월 안에 갤럭시 S27 언팩을 열까?',
    description:
      '삼성전자는 갤럭시 언팩 행사에서 새 갤럭시 S 시리즈를 공개해 왔으며, 갤럭시 S25는 2025년 1월 22일 미국 새너제이에서, 갤럭시 S26은 2026년 2월 25일 미국 샌프란시스코에서(모두 현지 시간) 공개했습니다. 차기 갤럭시 S27 시리즈를 두고 해외 인증이 전작보다 한 달쯤 이르다며 1월 공개 가능성을 전하는 보도와 2월 공개를 전하는 보도가 엇갈리고, 삼성전자는 아직 일정을 밝히지 않았습니다. 이 시장은 그 시리즈를 공개하는 언팩이 2027년 1월 안에 열릴지를 묻습니다.',
    yesCondition:
      '갤럭시 S27 시리즈(이름이 달라도 갤럭시 S26 시리즈를 잇는 차기 갤럭시 S 플래그십 시리즈)를 공개하는 삼성전자의 갤럭시 언팩 행사가 2027년 1월 31일 23:59:59(KST)까지 시작되면 YES로 판정합니다. 행사 시작 시각은 삼성전자 뉴스룸의 행사 공지에 적힌 시각을 한국 시간으로 바꿔 판정하며, 온라인으로만 열린 언팩도 인정합니다.',
    noCondition:
      '언팩 행사 없이 보도자료로만 공개한 것은 YES가 아닙니다. 사건 기한(2027년 1월 31일, KST)까지 그런 언팩이 시작되지 않으면 NO로 판정합니다.',
    // 2027-01-31 23:59:59 KST (Sun): the rule's own deadline. An event held on 01-31 US time starts
    // on 02-01 KST and does not count.
    eventDeadline: '2027-01-31T14:59:59Z',
    primarySource: { name: '삼성전자 뉴스룸(한국)', url: 'https://news.samsung.com/kr/' },
    fallbackSources: [{ name: '삼성전자 글로벌 뉴스룸', url: 'https://news.samsung.com/global/' }],
    fallbackCondition:
      '1차 출처에서 행사 공지나 발표를 확인할 수 없으면 삼성전자 글로벌 뉴스룸의 공지와 발표로 판정합니다.',
    longDelayDays: 14,
    delayHandling:
      '사건 기한 안에 열린 행사는 확인이 늦어져도 인정하며, 확인이 늦어진 것만으로 NO로 판정하지 않습니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처가 열리지 않거나 게시물 목록이 공개되지 않는 등의 이유로 어디에서도 행사 여부를 확인할 수 없으면 무효(VOID)로 판정합니다. 1월로 잡힌 언팩이 사건 기한 뒤로 연기되거나 취소되면 사건이 기한 안에 일어나지 않은 것으로 봅니다.',
    tags: ['삼성전자', '스마트폰', '갤럭시', '언팩'],
    // 2026-12-15 23:59:59 KST (Tue), before 12-21 on purpose: Samsung posts the official invitation
    // about two weeks ahead, so an Unpacked in the first half of January would be announced in
    // mid-to-late December; trading stops before that.
    closeAt: '2026-12-15T14:59:59Z',
    // 없음: Samsung announces each Unpacked by invitation, on no calendar.
    scheduledAnnouncementAt: null,
    // 2027-02-01 10:00 KST (Mon): the first weekday 10:00 after the 01-31 (Sun) deadline; 설날
    // (02-06~02-09) comes later.
    scheduledJudgementAt: '2027-02-01T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'ai',
    slug: 'sovereign-ai-upstage-final-two-2027',
    title: '독자 AI 파운데이션 모델 3차 평가에서 업스테이지 정예팀이 최종 2개 팀에 들까?',
    description:
      '과기정통부의 독자 AI 파운데이션 모델(독파모) 프로젝트는 2026년 8월 18일 2차 단계평가 결과를 발표하며 업스테이지·SK텔레콤·LG AI연구원 정예팀을 3차 단계에 올렸습니다. 과기정통부는 3차 평가로 세 팀 가운데 최종 2개 팀을 고르겠다고 밝혔고, 보도에 따르면 세 팀은 2027년 1월 말까지 모델을 고도화하며 평가는 2월 중순께 마무리될 예정입니다. 이 시장은 업스테이지 정예팀이 3차 평가를 거쳐 최종 2개 팀에 들지를 묻습니다.',
    yesCondition:
      '과기정통부가 2027년 3월 31일(KST)까지 보도자료나 공식 브리핑으로 발표하는 독파모 3차 단계평가 결과에서 업스테이지 정예팀이 선정(통과) 팀에 들면 YES로 판정합니다. 선정 팀의 수나 부르는 이름이 계획과 달라도 선정된 팀 목록에 들면 YES입니다.',
    noCondition:
      '사건 기한(2027년 3월 31일, KST)까지 공식 발표된 3차 단계평가 결과에서 업스테이지 정예팀이 선정 팀에 들지 않으면 NO입니다.',
    // 2027-03-31 23:59:59 KST (Wed): about six weeks after the planned mid-February end of the
    // evaluation, so an ordinary announcement falls inside it.
    eventDeadline: '2027-03-31T14:59:59Z',
    primarySource: {
      name: '과학기술정보통신부 보도자료 게시판',
      url: 'https://www.msit.go.kr/bbs/list.do?sCode=user&mPid=208&mId=307',
    },
    fallbackSources: [
      {
        name: '대한민국 정책브리핑 보도자료 게시판',
        url: 'https://www.korea.kr/briefing/pressReleaseList.do',
      },
    ],
    fallbackCondition:
      '1차 출처에서 결과 발표를 확인할 수 없으면 대한민국 정책브리핑에 게시된 같은 보도자료나 브리핑으로 판정합니다.',
    longDelayDays: 14,
    delayHandling:
      '사건 기한 안에 나온 결과 발표는 확인이 늦어져도 인정하며, 확인이 늦어진 것만으로 NO로 판정하지 않습니다. 3차 단계평가 결과 발표가 사건 기한 뒤로 미뤄지거나, 사업 개편으로 3차 단계평가가 취소되어 선정 팀이 정해지지 않으면 무효(VOID)로 판정합니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에도 결과가 게시되지 않아 확인할 수 없으면 무효(VOID)로 판정합니다.',
    tags: ['독파모', '업스테이지', '과기정통부', 'AI'],
    // 2027-01-31 23:59:59 KST (Sun): teams improve their models until the end of January and the
    // evaluation ends around mid-February, so no result can be public before close.
    closeAt: '2027-01-31T14:59:59Z',
    // 없음: there is no fixed date. Vice-minister 류제명 has said the 3rd-stage evaluation in February
    // 2027 picks the final two and should finish around mid-February.
    scheduledAnnouncementAt: null,
    // 2027-04-01 10:00 KST (Thu): the first weekday 10:00 after the 03-31 deadline; not a holiday.
    scheduledJudgementAt: '2027-04-01T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'ai',
    slug: 'ai-basic-act-grace-period-extension-2027',
    title: '과기정통부가 2027년 1월 22일까지 AI 기본법 계도기간 연장을 발표할까?',
    description:
      'AI 기본법(인공지능기본법)은 2026년 1월 22일 시행됐고, 과기정통부는 기업의 준비 기간을 위해 시행 뒤 최소 1년 이상 사실조사·과태료 계도기간을 운영하기로 했습니다. 보도에 따르면 과기정통부는 11월 25일 계도기간 연장 등을 논의하는 비공개 회의를 열었고 12월 중하순 제도개선 공청회를 준비하고 있으며, 연장 여부와 기간은 아직 정하지 않았습니다. 이 시장은 과기정통부가 2027년 1월 22일까지 계도기간을 그 뒤에도 이어 가기로 했다고 발표할지를 묻습니다.',
    yesCondition:
      "과기정통부(관계부처 합동 포함)가 2027년 1월 22일(KST)까지 보도자료나 공식 브리핑으로 AI 기본법의 사실조사·과태료 계도기간을 2027년 1월 22일 뒤에도 운영하기로 했다고 밝히면 YES로 판정합니다. '연장' 대신 '계속 운영' 같은 표현이어도, 일부 의무에만 적용해도 YES입니다.",
    noCondition:
      '공청회나 회의에서 연장안을 검토하거나 제시한 것, 추진 계획만 밝힌 것은 YES가 아닙니다. 사건 기한(2027년 1월 22일, KST)까지 그런 결정이 나오지 않거나 계도기간을 끝낸다고 밝히면 NO로 판정합니다.',
    // 2027-01-22 23:59:59 KST (Fri): one year after the Act took effect on 2026-01-22, the earliest
    // end of the 'at least one year' grace period.
    eventDeadline: '2027-01-22T14:59:59Z',
    primarySource: {
      name: '과학기술정보통신부 보도자료 게시판',
      url: 'https://www.msit.go.kr/bbs/list.do?sCode=user&mPid=208&mId=307',
    },
    fallbackSources: [
      {
        name: '대한민국 정책브리핑 보도자료 게시판',
        url: 'https://www.korea.kr/briefing/pressReleaseList.do',
      },
    ],
    fallbackCondition:
      '1차 출처에서 발표를 확인할 수 없으면 대한민국 정책브리핑에 게시된 같은 보도자료로 판정합니다.',
    longDelayDays: 14,
    delayHandling:
      '사건 기한 안에 나온 발표는 확인이 늦어져도 인정하며, 확인이 늦어진 것만으로 NO로 판정하지 않습니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처가 열리지 않거나 게시물 목록이 공개되지 않는 등의 이유로 어디에서도 사건 기한까지의 발표 여부를 확인할 수 없으면 무효(VOID)로 판정합니다. 예정된 공청회가 미뤄지거나 취소되어도 판정 기준은 같으며, 법 개정으로 계도기간을 늘리는 경우에도 과기정통부가 사건 기한 안에 계도기간을 이어 가기로 했다고 밝혀야 YES입니다.',
    tags: ['AI 기본법', '과기정통부', 'AI', '계도기간'],
    // 2026-12-15 23:59:59 KST (Tue), before 12-21 on purpose: MSIT is preparing a public hearing
    // for mid-to-late December and could announce a decision by press release on any day around it.
    closeAt: '2026-12-15T14:59:59Z',
    // 없음: there is no scheduled decision date; MSIT announces policy by ad-hoc press release.
    scheduledAnnouncementAt: null,
    // 2027-01-25 10:00 KST (Mon): the first weekday 10:00 after the 01-22 (Fri) deadline; not a
    // holiday.
    scheduledJudgementAt: '2027-01-25T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'rain',
    slug: 'seoul-white-christmas-2026',
    title: '올해 성탄절(12월 25일) 서울에 눈이 관측될까?',
    description:
      '기상청은 서울 관측소(종로구 송월동, 지점 108)에서 관측한 눈·비 같은 날씨 현상을 날씨누리 과거관측 일별자료에 날짜별로 공개합니다. 기상청이 1991~2024년 성탄절 자료를 분석한 결과 서울에서 눈이 관측된 해는 34년 중 11년이었고, 지난해(2025년) 성탄절에는 박무만 관측됐습니다. 기상청은 올해 12월 기온이 평년보다 높을 것으로 전망했습니다. 이 시장은 2026년 12월 25일 서울 관측소에 눈이 기록될지를 묻습니다.',
    yesCondition:
      "기상청 날씨누리 과거관측 일별자료(서울, 지점 108, 요소 '날씨')에서 2026년 12월 25일의 날씨 현상에 기상청이 눈일수를 셀 때 쓰는 일곱 가지 현상(눈, 소낙눈, 가루눈, 눈보라, 소낙성진눈깨비, 진눈깨비, 싸락눈) 가운데 하나라도 기록되면 YES로 판정합니다. 쌓이지 않고 녹은 눈도 인정하며, 우박·싸락우박·얼음싸라기처럼 이 일곱 가지가 아닌 현상만 기록된 경우는 인정하지 않습니다.",
    noCondition:
      '사건 기한(2026년 12월 25일, KST)까지 그날 서울의 날씨 현상에 이 일곱 가지 현상이 하나도 기록되지 않으면 NO입니다.',
    // 2026-12-25 23:59:59 KST (Fri): the end of Christmas Day, the only day measured.
    eventDeadline: '2026-12-25T14:59:59Z',
    primarySource: {
      name: '기상청 날씨누리 과거관측 일별자료(서울 날씨)',
      url: 'https://www.weather.go.kr/w/weather/land/past-obs/obs-by-day.do?stn=108&yy=2026&mm=12&obs=9',
    },
    fallbackSources: [
      {
        name: '기상청 기상자료개방포털 종관기상관측(ASOS) 일자료',
        url: 'https://data.kma.go.kr/data/grnd/selectAsosRltmList.do?pgmNo=36',
      },
    ],
    fallbackCondition:
      '1차 출처에서 서울(108)의 2026년 12월 25일 날씨 현상을 확인할 수 없으면 대체 출처에 실린 서울(108) 관측소의 그날 일기현상으로 판정합니다.',
    longDelayDays: 14,
    delayHandling:
      '자료 공개가 늦어지거나 연기되면 공개를 기다려 판정하며, 공개가 늦어진 것만으로 NO로 판정하지 않습니다. 당일 자료는 다음 날 고쳐질 수 있으므로 예정 판정 시각에 게시된 자료로 판정합니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에도 12월 25일 서울의 관측 자료가 공개되지 않아 그날의 날씨 현상을 확인할 수 없거나, 관측이 중단되거나 자료 공개가 취소되어 눈 기록 여부를 정할 수 없으면 무효(VOID)로 판정합니다.',
    tags: ['성탄절', '눈', '서울', '기상청'],
    // 2026-12-24 23:59:59 KST (Thu): before Christmas Day starts, so before any snow on the day can
    // be seen.
    closeAt: '2026-12-24T14:59:59Z',
    // 없음: KMA has no release calendar for daily phenomena. The data portal's ASOS page says '전일 자료는
    // 당일 10시 이후 확인 가능', and 날씨누리 notes that a day's data may be revised the next day:
    // https://www.weather.go.kr/w/weather/land/past-obs/obs-by-day.do?stn=108&yy=2026&mm=12&obs=9
    scheduledAnnouncementAt: null,
    // 2026-12-28 10:00 KST (Mon): the first weekday 10:00 after the 12-25 deadline that is not a
    // holiday; 12-25 (Fri) is 기독탄신일 and 12-26~27 a weekend. The 12-25 data are up from 12-26 10:00.
    scheduledJudgementAt: '2026-12-28T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'typhoons',
    slug: 'typhoon-33-by-end-of-2026',
    title: '올해 33번째 태풍이 12월 31일까지 발생할까?',
    description:
      '기상청 기상자료개방포털의 태풍발생표에 따르면 2026년에는 11월까지 북서태평양에서 태풍 32개가 발생했고, 12월 4일 현재 12월 발생 수는 0개입니다. 12월 태풍 발생 수의 평년값(1991~2020년)은 1.0개이고, 1991~2025년 35년 가운데 12월에 태풍이 1개 이상 발생한 해는 24년이었습니다. 이 시장은 2026년이 끝나기 전에 올해 33번째 태풍이 발생할지를 묻습니다.',
    yesCondition:
      '기상청 기상자료개방포털 태풍발생표(2026년 조회)에서 2026년 12월의 태풍 발생 수가 1개 이상이면 YES로 판정합니다. 태풍을 어느 해, 어느 달에 집계할지는 기상청 집계를 따릅니다.',
    noCondition:
      '사건 기한(2026년 12월 31일, KST)까지 기상청이 2026년 12월에 발생한 것으로 집계한 태풍이 없으면 NO입니다.',
    // 2026-12-31 23:59:59 KST (Thu): the end of December 2026, the month measured.
    eventDeadline: '2026-12-31T14:59:59Z',
    primarySource: {
      name: '기상청 기상자료개방포털 태풍발생표(2026년)',
      url: 'https://data.kma.go.kr/data/typhoonData/typTable.do?startDt=2026&endDt=2026',
    },
    fallbackSources: [
      {
        name: '기상청 날씨누리 태풍 발생 통계',
        url: 'https://www.weather.go.kr/w/hazard/typhoon/stat.do',
      },
    ],
    fallbackCondition:
      "1차 출처에서 2026년 12월 태풍 발생 수를 확인할 수 없으면 대체 출처의 연도별 표에 실린 2026년 12월 발생 수로 판정합니다. 2027년이 되면 2027년으로 바뀌는 '금년' 줄은 쓰지 않습니다.",
    longDelayDays: 14,
    delayHandling:
      '자료 반영이 늦어지거나 연기되면 반영을 기다려 판정하며, 반영이 늦어진 것만으로 NO로 판정하지 않습니다. 사건 기한 안에 발생한 태풍은 표에 늦게 반영되어도 인정합니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에도 2026년 12월까지 반영된 자료가 공개되지 않아 그달 태풍 발생 수를 확인할 수 없거나, 기상청의 태풍 집계가 취소·중단되어 그 수를 정할 수 없으면 무효(VOID)로 판정합니다. 기상청이 판정 뒤에 집계를 고쳐도 판정은 바뀌지 않습니다.',
    tags: ['태풍', '북서태평양', '기상청'],
    // 2026-12-31 23:59:59 KST (Thu): the rule's own cutoff, as in the seed's other 'by date'
    // markets; a December typhoon before then becomes public while trading is open.
    closeAt: '2026-12-31T14:59:59Z',
    // 없음: typhoon formation is announced in real time, on no calendar. The data portal's table
    // pinned to 2026 keeps the 2026 row after 01-01, whereas 날씨누리's '금년' row rolls over:
    // https://data.kma.go.kr/data/typhoonData/typTable.do?startDt=2026&endDt=2026
    scheduledAnnouncementAt: null,
    // 2027-01-04 10:00 KST (Mon): the first weekday 10:00 after the 12-31 deadline that is not a
    // holiday (01-01 is one, then a weekend).
    scheduledJudgementAt: '2027-01-04T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'temperature',
    slug: 'seoul-december-below-minus-10-2026',
    title: '12월 중 서울 일 최저기온이 영하 10도 이하로 내려가는 날이 있을까?',
    description:
      '기상청은 서울 관측소(지점 108)의 일 최저기온을 날씨누리와 기상자료개방포털에 날마다 공개합니다. 2010~2025년의 12월 16번 가운데 12번은 서울 일 최저기온이 영하 10도 이하로 내려갔습니다. 기상청이 강한 엘니뇨가 발생했던 해로 든 1997년과 2015년의 12월에는 각각 영하 11.3도와 영하 9.5도까지 내려갔고, 기상청은 강한 엘니뇨가 이어지는 올해 12월 기온이 평년보다 높을 것으로 전망했습니다. 이 시장은 2026년 12월 중 서울 일 최저기온이 영하 10도 이하로 내려가는 날이 있을지를 묻습니다.',
    yesCondition:
      '기상청 날씨누리 과거관측 일별자료의 서울(108) 관측소 2026년 12월 1일~31일 일 최저기온 가운데 영하 10.0℃ 이하인 날이 하루라도 있으면 YES로 판정합니다.',
    noCondition:
      '사건 기한(2026년 12월 31일, KST)까지 일 최저기온이 모두 영하 9.9℃ 이상이어서 영하 10.0℃ 이하인 날이 하루도 없으면 NO입니다.',
    // 2026-12-31 23:59:59 KST (Thu): the end of December 2026, the month measured.
    eventDeadline: '2026-12-31T14:59:59Z',
    primarySource: {
      name: '기상청 날씨누리 과거관측 일별자료(서울 기온)',
      url: 'https://www.weather.go.kr/w/weather/land/past-obs/obs-by-day.do?stn=108&yy=2026&mm=12&obs=1',
    },
    fallbackSources: [
      {
        name: '기상청 기상자료개방포털 종관기상관측(ASOS) 일자료',
        url: 'https://data.kma.go.kr/data/grnd/selectAsosRltmList.do?pgmNo=36',
      },
    ],
    fallbackCondition:
      '1차 출처에서 12월 중 어느 날의 일 최저기온을 확인할 수 없으면 그날은 대체 출처에 실린 서울(108) 관측소의 일 최저기온으로 판정합니다.',
    longDelayDays: 14,
    delayHandling:
      '자료 공개가 늦어지거나 연기되면 공개를 기다려 판정하며, 공개가 늦어진 것만으로 NO로 판정하지 않습니다. 당일 자료는 다음 날 고쳐질 수 있으므로 예정 판정 시각에 게시된 자료로 판정합니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에도 12월 일 최저기온이 공개되지 않아 확인할 수 없거나, 관측이 빠진 날 때문에, 또는 관측이 중단되거나 자료 공개가 취소되어 영하 10.0℃ 이하인 날이 있었는지를 정할 수 없으면 무효(VOID)로 판정합니다.',
    tags: ['한파', '기온', '서울', '기상청'],
    // 2026-12-31 23:59:59 KST (Thu): the end of the month measured, as in the November ≤-5 °C
    // market.
    closeAt: '2026-12-31T14:59:59Z',
    // 없음: daily observations, on no calendar. 날씨누리 shows Seoul (108) daily minima per day, and the
    // data portal's ASOS page says '전일 자료는 당일 10시 이후 확인 가능':
    // https://www.weather.go.kr/w/weather/land/past-obs/obs-by-day.do?stn=108&yy=2026&mm=12&obs=1
    scheduledAnnouncementAt: null,
    // 2027-01-04 10:00 KST (Mon): the first weekday 10:00 after the 12-31 deadline that is not a
    // holiday (01-01 is one, then a weekend).
    scheduledJudgementAt: '2027-01-04T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'temperature',
    slug: 'han-river-freeze-by-jan-20-2027',
    title: '이번 겨울 한강 첫 결빙이 1월 20일까지 관측될까?',
    description:
      '기상청(수도권기상청)은 한강대교 두 번째와 네 번째 교각 상류 100m 부근의 띠 모양 구역이 얼음으로 완전히 덮여 강물이 보이지 않으면 한강이 결빙한 것으로 판단하며, 평년 결빙일은 1월 10일입니다. 2006~2025년 겨울 20번 가운데 1월 20일까지 첫 결빙이 관측된 겨울은 12번이었고, 결빙이 없었던 겨울도 3번(2006·2019·2021년, 연도는 그해 12월이 속한 해) 있었으며, 지난겨울에는 1월 3일에 처음 얼었습니다. 기상청이 강한 엘니뇨가 발생했던 해로 든 1997년과 2015년의 겨울에는 각각 1998년 1월 25일과 2016년 1월 21일에 처음 얼었습니다. 이 시장은 이번 겨울(2026년 12월~2027년 2월) 한강 첫 결빙이 2027년 1월 20일까지 관측될지를 묻습니다.',
    yesCondition:
      '기상청(수도권기상청 포함)이 보도자료로 발표한 이번 겨울(2026년 12월~2027년 2월) 한강 첫 결빙일이 2027년 1월 20일 이전(20일 포함)이면 YES로 판정합니다. 판정은 발표일이 아니라 기상청이 밝힌 결빙일 기준입니다.',
    noCondition: '사건 기한(2027년 1월 20일, KST)까지 한강 결빙이 관측되지 않으면 NO로 판정합니다.',
    // 2027-01-20 23:59:59 KST (Wed): the rule's own deadline, the 20th included.
    eventDeadline: '2027-01-20T14:59:59Z',
    primarySource: {
      name: '기상청 보도자료',
      url: 'https://www.kma.go.kr/kma/news/press.jsp?bid=press',
    },
    fallbackSources: [
      {
        name: '기상청 지방청 보도자료(수도권기상청)',
        url: 'https://www.kma.go.kr/kma/news/press2.jsp',
      },
    ],
    fallbackCondition:
      '1차 출처에서 이번 겨울 한강 결빙 발표를 찾을 수 없으면 대체 출처의 수도권기상청 발표로 판정합니다.',
    longDelayDays: 14,
    delayHandling:
      '결빙 발표가 늦어지거나 연기되면 발표를 기다려 판정하며, 발표가 늦어진 것만으로 NO로 판정하지 않습니다. 사건 기한 안에 관측된 결빙은 발표가 기한 뒤에 나와도 인정합니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처가 열리지 않거나 게시물 목록이 공개되지 않는 등의 이유로 사건 기한까지의 결빙 여부를 확인할 수 없거나, 결빙 관측이 취소되거나 중단되어 그 여부를 정할 수 없으면 무효(VOID)로 판정합니다. 기상청이 판정 뒤에 결빙일을 고쳐도 판정은 바뀌지 않습니다.',
    tags: ['한강', '결빙', '서울', '기상청'],
    // 2027-01-20 23:59:59 KST (Wed): the rule's own cutoff, as in the seed's 'by date' markets; a
    // freeze announced before then becomes public while trading is open.
    closeAt: '2027-01-20T14:59:59Z',
    // 없음: no calendar. KMA or 수도권기상청 issues a press release on the morning of the freeze day,
    // weekends included (2026-01-03 Sat 10:00, 2025-02-09 Sun 09:30).
    scheduledAnnouncementAt: null,
    // 2027-01-21 10:00 KST (Thu): the first weekday 10:00 after the 01-20 deadline, by which a
    // same-morning release is out. Neither 01-20 nor 01-21 is a holiday.
    scheduledJudgementAt: '2027-01-21T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'air-quality',
    slug: 'seoul-fine-dust-emergency-by-jan-2027',
    title: '올겨울 1월 말까지 서울에 미세먼지 비상저감조치가 발령될까?',
    description:
      '서울시는 초미세먼지(PM2.5) 고농도가 예상되는 등 발령 기준을 충족하면 고농도 미세먼지 비상저감조치를 발령하고, 그 내역을 서울특별시 대기환경정보에 공개합니다. 최근 일곱 겨울(2019년 12월~2026년 1월) 가운데 다섯 겨울은 12월~1월에 서울에서 비상저감조치가 발령됐고, 서울의 가장 최근 발령은 2026년 3월 16일이었습니다. 이 시장은 2026년 12월 1일부터 2027년 1월 31일까지 서울에 비상저감조치가 한 번이라도 발령될지를 묻습니다.',
    yesCondition:
      "서울특별시 대기환경정보 '비상저감조치 발령 내역'에 구분이 '비상저감조치'이고 발령일시가 2026년 12월 1일 00:00부터 2027년 1월 31일 23:59(KST)까지인 항목이 1건 이상 있으면 YES로 판정합니다. 예비저감조치는 포함하지 않으며, 판정은 시행일시가 아니라 발령일시 기준입니다.",
    noCondition:
      '사건 기한(2027년 1월 31일, KST)까지 그 기간에 서울에서 비상저감조치가 한 번도 발령되지 않으면 NO입니다.',
    // 2027-01-31 23:59:59 KST (Sun): the end of the 12-01~01-31 issuance window.
    eventDeadline: '2027-01-31T14:59:59Z',
    primarySource: {
      name: '서울특별시 대기환경정보 비상저감조치 발령 내역',
      url: 'https://cleanair.seoul.go.kr/statistics/emerList',
    },
    fallbackSources: [
      {
        name: '기후에너지환경부 보도자료',
        url: 'https://www.mcee.go.kr/home/web/index.do?menuId=10598',
      },
    ],
    fallbackCondition:
      '1차 출처를 확인할 수 없으면 대체 출처에서 서울이 포함된 비상저감조치 발령 발표로 판정합니다.',
    longDelayDays: 14,
    delayHandling:
      '발령 내역 게시가 늦어지면 게시를 기다려 판정하며, 게시가 늦어진 것만으로 NO로 판정하지 않습니다. 사건 기한 안에 발령된 조치는 게시가 기한 뒤에 나와도 인정합니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처가 열리지 않거나 발령 내역이 그 기간까지 공개되지 않고 대체 출처로도 그 기간의 발령 여부를 확인할 수 없으면 무효(VOID)로 판정합니다. 발령 기준이 바뀌어도 1차 출처에 비상저감조치로 실린 발령으로 판정하며, 발령된 조치의 시행이 연기되거나 조치가 시행 전에 해제·취소되어도 발령된 것으로 봅니다.',
    tags: ['미세먼지', '비상저감조치', '서울'],
    // 2027-01-31 23:59:59 KST (Sun): the rule's own cutoff, as in the seed's 'by date' markets; an
    // issuance before then becomes public while trading is open.
    closeAt: '2027-01-31T14:59:59Z',
    // 없음: no calendar. Measures are issued at 17:00 for the next day, and the official list records
    // each 발령일시 and 시행일시: https://cleanair.seoul.go.kr/statistics/emerList
    scheduledAnnouncementAt: null,
    // 2027-02-01 10:00 KST (Mon): the first weekday 10:00 after the 01-31 (Sun) deadline; 설날
    // (02-06~02-09) comes later.
    scheduledJudgementAt: '2027-02-01T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'temperature',
    slug: 'korea-winter-mean-temp-above-2c-2027',
    title: '이번 겨울(12~2월) 전국 평균기온이 2.0℃ 이상일까?',
    description:
      "기상청은 2026년 3월 4일 '2025년 겨울철 기후특성' 보도자료에서 전국 62개 지점의 지난겨울(2025년 12월~2026년 2월) 평균기온을 1.1℃로 발표했습니다. 겨울철 평년(1991~2020년) 평균기온은 0.5℃이고, 1973년 이후 2.0℃ 이상이었던 겨울은 2019년(2.8℃), 2023년(2.4℃), 2006년과 1978년(각 2.0℃) 겨울뿐입니다(연도는 그해 12월이 속한 해). 기상청은 강한 엘니뇨의 영향으로 올겨울 기온이 전반적으로 평년보다 높을 것으로 전망했습니다. 이 시장은 2026년 12월~2027년 2월의 전국 평균기온이 2.0℃ 이상일지를 묻습니다.",
    yesCondition:
      '기상청 겨울철 기후특성 보도자료(2026년 12월~2027년 2월 대상)에 실린 겨울철 전국 평균기온이 2.0℃ 이상이면 YES로 판정합니다. 처음 공표된 값으로 판정하며 이후 정정치는 반영하지 않습니다.',
    noCondition:
      '사건 기한(2027년 2월 28일, KST)까지인 이번 겨울의 전국 평균기온이 1.9℃ 이하이면 NO입니다.',
    // 2027-02-28 23:59:59 KST (Sun): the end of the winter (Dec–Feb) measured.
    eventDeadline: '2027-02-28T14:59:59Z',
    primarySource: {
      name: '기상청 보도자료(겨울철 기후특성)',
      url: 'https://www.kma.go.kr/kma/news/press.jsp?bid=press',
    },
    fallbackSources: [
      {
        name: '기상청 기상자료개방포털 기온분석(전국, 계절)',
        url: 'https://data.kma.go.kr/stcs/grnd/grndTaList.do?pgmNo=70',
      },
    ],
    fallbackCondition:
      "예정 판정 시각까지 1차 출처에 이번 겨울(2026년 12월~2027년 2월)의 겨울철 기후특성 보도자료가 없으면 대체 출처에서 지역 '전국', 자료구분 '계절', 계절 '겨울'로 조회한 2026년 12월~2027년 2월 평균기온으로 판정합니다.",
    longDelayDays: 14,
    delayHandling:
      '공표가 늦어지거나 공표일이 연기되면 공표를 기다려 판정하며, 공표가 늦어진 것만으로 NO로 판정하지 않습니다. 겨울철 평균기온은 사건 기한까지의 관측으로 정해지며 공표는 그 뒤에 나옵니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에도 이번 겨울의 전국 평균기온이 공표되지 않아 확인할 수 없거나, 통계 작성이 취소되어 그 값이 나오지 않거나, 그 값이 소수 첫째 자리까지 나오지 않아 2.0℃와 견줄 수 없으면 무효(VOID)로 판정합니다. 관측 지점 구성이 바뀌어도 판정에 쓴 출처의 전국 평균기온으로 판정합니다.',
    tags: ['겨울', '기온', '기상청'],
    // 2027-02-28 23:59:59 KST (Sun): the end of the period measured; the seasonal release comes
    // days later.
    closeAt: '2027-02-28T14:59:59Z',
    // 없음: KMA does not pre-announce this release. The winter 2025/26 release came on 2026-03-04
    // (Wed, 보도 14:00), four days after the season ended:
    // https://www.kma.go.kr/kma/news/press.jsp?bid=press
    scheduledAnnouncementAt: null,
    // 2027-03-08 10:00 KST (Mon): a release around 03-03 or 03-04 with an afternoon hour would
    // allow Fri 03-05; one more weekday is added for the no-calendar release, past the 3·1절 holiday
    // (Mon 03-01). A later release falls under the delay clause.
    scheduledJudgementAt: '2027-03-08T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'food',
    slug: 'k-food-exports-11bn-usd-2026',
    title: '2026년 농식품(K-푸드) 수출액이 110억 달러 이상일까?',
    description:
      '농림축산식품부에 따르면 2025년 농식품(K-푸드) 수출액은 104.1억 달러로 처음 100억 달러를 넘었고, 2026년 1~10월 누적(잠정치)은 90.7억 달러로 전년 같은 기간보다 5.4% 늘었습니다. 한 해 실적은 이듬해 1월 농림축산식품부 보도자료로 발표되며, 2025년 실적은 2026년 1월 12일에 나왔습니다. 이 시장은 2026년 연간 농식품(K-푸드) 수출액이 110억 달러 이상일지를 묻습니다.',
    yesCondition:
      '농림축산식품부가 발표하는 2026년 연간 K-푸드+ 수출 실적 보도자료에서 농식품(K-푸드) 수출액이 110.0억 달러(11,000백만 달러) 이상이면 YES로 판정합니다. 보도자료나 붙임에 백만 달러 단위 값이 있으면 그 값으로, 없으면 발표된 억 달러 단위 값으로 판정합니다. 처음 공표된 값으로 판정하며 이후 정정치는 반영하지 않습니다.',
    noCondition:
      '농산업 수출을 더한 K-푸드+ 전체 값은 판정에 쓰지 않으며, 사건 기한(2026년 12월 31일, KST)까지인 2026년 한 해의 농식품(K-푸드) 수출액이 110.0억 달러 미만이면 NO입니다.',
    // 2026-12-31 23:59:59 KST (Thu): end of the year being counted.
    eventDeadline: '2026-12-31T14:59:59Z',
    primarySource: {
      name: '농림축산식품부 보도자료 게시판',
      url: 'https://www.mafra.go.kr/bbs/home/792/artclList.do',
    },
    fallbackSources: [],
    fallbackCondition: '',
    longDelayDays: 30,
    delayHandling:
      '발표가 늦어지거나 발표일이 연기되면 발표를 기다려 판정하며, 발표가 늦어진 것만으로 NO로 판정하지 않습니다. 2026년 수출액은 사건 기한에 정해지며 발표는 그 뒤에 나옵니다. 연말 전에 나오는 누적 실적이나 전망치는 판정에 쓰지 않습니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처에 2026년 연간 농식품(K-푸드) 수출액이 발표되지 않아 확인할 수 없거나, 연간 실적 발표가 취소되거나 집계 범위가 바뀌어 같은 기준의 값이 나오지 않으면 무효(VOID)로 판정합니다.',
    tags: ['K-푸드', '농식품 수출', '농림축산식품부'],
    // 2026-12-23 23:59:59 KST (Wed): MAFRA publishes year-to-date figures during December, and an
    // early or mid-December Jan-Nov figure cannot decide the 110억 line. Only a last-week release,
    // as on 2023-12-27 ('12월 3주차(~12.23.)까지'), could show the total crossing it, so trading stops
    // before that week.
    closeAt: '2026-12-23T14:59:59Z',
    // 없음: MAFRA has no release calendar for the annual result; it came in one-off press releases on
    // 2024-01-17, 2025-01-07 and 2026-01-12, each with the 농식품 sub-figure:
    // https://www.mafra.go.kr/bbs/home/792/artclList.do
    scheduledAnnouncementAt: null,
    // 2027-01-04 10:00 KST (Mon): the first non-holiday weekday 10:00 after the 12-31 deadline
    // (01-01 is a holiday, then a weekend). The latest recent annual release (01-17) is well inside
    // the 30-day long delay.
    scheduledJudgementAt: '2027-01-04T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'books',
    slug: 'booker-intl-korean-longlist-2027',
    title: '2027 인터내셔널 부커상 롱리스트에 한국어 작품이 오를까?',
    description:
      "인터내셔널 부커상은 영어로 번역돼 영국·아일랜드에서 출간된 소설과 단편집에 주는 상으로, 2027년부터 'Bukhman International Booker Prize'로 이름을 바꾸며 2027년 롱리스트는 영국 날짜로 2027년 3월 16일에 발표될 예정입니다. 한국어 작품으로는 한강의 '채식주의자'가 이 상을 받았고 2024년에는 황석영의 '철도원 삼대'(Mater 2-10)가 쇼트리스트에 올랐지만, 2026년 롱리스트 13편에는 한국어 작품이 없었습니다. 이 시장은 2027년 롱리스트에 한국어 작품이 한 편 이상 오를지를 묻습니다.",
    yesCondition:
      'The Booker Prizes 공식 누리집이 발표하는 2027년 인터내셔널 부커상(Bukhman International Booker Prize) 롱리스트에 한국어에서 영어로 번역된 작품이 한 편 이상 들어 있으면 YES로 판정합니다. 원작 언어는 공식 발표에 적힌 원작 언어(Korean) 표기로 확인합니다.',
    noCondition:
      '쇼트리스트와 최종 수상작은 판정에 쓰지 않습니다. 사건 기한(2027년 3월 17일, KST)은 2027년 롱리스트가 발표될 것으로 보는 기한이며, 발표된 2027년 롱리스트에 한국어 원작 작품이 한 편도 없으면 NO입니다.',
    // 2027-03-17 23:59:59 KST (Wed): covers the whole UK release day, 16 March 2027, which ends at
    // 03-17 08:59:59 KST as the UK is on GMT then (British Summer Time starts 28 March 2027). A
    // later release waits under the long-delay rule and does not count as NO.
    eventDeadline: '2027-03-17T14:59:59Z',
    primarySource: {
      name: 'The Booker Prizes 공식 누리집 2027년 인터내셔널 부커상 페이지',
      url: 'https://thebookerprizes.com/the-booker-library/prize-years/international/2027',
    },
    fallbackSources: [
      {
        name: 'Publishers Weekly 시상 소식(Awards & Prizes) 페이지',
        url: 'https://www.publishersweekly.com/pw/by-topic/industry-news/awards-and-prizes/index.html',
      },
      {
        name: 'Kirkus Reviews 뉴스(News & Features) 페이지',
        url: 'https://www.kirkusreviews.com/news-and-features/',
      },
    ],
    fallbackCondition:
      '1차 출처에서 2027년 롱리스트를 확인할 수 없으면 대체 출처의 롱리스트 보도를 순서대로 확인하고, 보도에 적힌 원작 언어로 판정합니다.',
    longDelayDays: 14,
    delayHandling:
      '롱리스트 발표가 늦어지면 발표를 기다려 판정하며, 발표가 늦어진 것만으로 NO로 판정하지 않습니다. 발표일이 사건 기한 뒤로 연기되어도 장기 지연 기한 안에 발표되면 그 롱리스트로 판정합니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에도 2027년 롱리스트가 게시되지 않아 확인할 수 없거나, 2027년 시상이 취소되거나 롱리스트 없이 진행되면 무효(VOID)로 판정합니다.',
    tags: ['부커상', '한국문학', '번역문학'],
    // 2027-03-15 22:59:59 KST (Mon): 60 minutes and 1 second before the 00:00 KST placeholder for
    // the announcement; the UK date itself starts only at 09:00 KST on 03-16.
    closeAt: '2027-03-15T13:59:59Z',
    // 2027-03-16 00:00 KST (Tue), a date with no hour: the Booker Prize Foundation's 2026-07-02
    // press release (thebookerprizes.com) says the longlist will be announced on Tuesday, 16 March
    // 2027, with the shortlist on 15 April, and gives no hour, so the earliest instant of that KST
    // date. Kirkus reports the same dates:
    // https://www.kirkusreviews.com/news-and-features/articles/international-booker-prize-names-judges-for-2027/
    scheduledAnnouncementAt: '2027-03-15T15:00:00Z',
    // 2027-03-18 10:00 KST (Thu): the first weekday 10:00 after the 03-17 deadline, also one
    // weekday after the first weekday 10:00 following the 03-16 release date, which states no hour.
    // Not a holiday.
    scheduledJudgementAt: '2027-03-18T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'performances',
    slug: 'kopis-ticket-bookings-up-2026',
    title: '2026년 공연 티켓 예매 수가 2025년보다 늘어날까?',
    description:
      '문화체육관광부와 예술경영지원센터가 공연예술통합전산망(KOPIS) 예매 자료로 분석한 2025년 공연 티켓 예매 수는 약 2,478만 매로 전년보다 10.8% 늘었습니다. 2026년에는 상반기 예매 수가 약 1,141만 매로 전년 같은 기간보다 6.3% 늘었지만, 3분기(7~9월)는 약 625만 매로 4.6% 줄었습니다. 한 해 결과는 이듬해 2~3월쯤 연간 보고서로 나옵니다. 이 시장은 2026년 연간 공연 티켓 예매 수가 2025년보다 많을지를 묻습니다.',
    yesCondition:
      "문화체육관광부·예술경영지원센터가 발간하는 2026년 연간 '공연시장 티켓판매 현황 분석' 보고서나 그 보도자료에서 2026년 연간 티켓 예매 수가 같은 자료에 실린 2025년 예매 수보다 많으면 YES로 판정합니다. 같은 자료에 2025년 값이 없으면 2025년 보고서의 값(약 2,478만 매)과 견주고, 두 값이 같게 적혀 있으면 자료에 적힌 전년 대비 증감률이 0%보다 클 때 YES로 판정합니다. 처음 공표된 값으로 판정하며 이후 정정치는 반영하지 않습니다.",
    noCondition:
      '사건 기한(2026년 12월 31일, KST)까지인 2026년 한 해의 공연 티켓 예매 수가 YES 조건과 같은 방식으로 견준 2025년 예매 수보다 적으면 NO입니다. 두 값이 같게 적혀 있으면 자료에 적힌 전년 대비 증감률이 0% 이하이거나 증감률이 적혀 있지 않을 때 NO로 판정합니다.',
    // 2026-12-31 23:59:59 KST (Thu): end of the year being counted.
    eventDeadline: '2026-12-31T14:59:59Z',
    primarySource: {
      name: '문화체육관광부 보도자료 게시판',
      url: 'https://www.mcst.go.kr/site/s_notice/press/pressList.jsp',
    },
    fallbackSources: [
      {
        name: '예술경영지원센터 동향/분석자료 게시판',
        url: 'https://www.gokams.or.kr/05_know/trends_01.aspx',
      },
      {
        name: '공연예술통합전산망(KOPIS) 발간자료 게시판',
        url: 'https://www.kopis.or.kr/por/cs/notice/csReportList.do?menuId=MNU_000130',
      },
    ],
    fallbackCondition:
      '1차 출처에 2026년 연간 보고서의 보도자료가 없으면 대체 출처에 게시된 같은 보고서를 순서대로 확인합니다.',
    longDelayDays: 30,
    delayHandling:
      '보고서 발표가 늦어지거나 발표일이 연기되면 발표를 기다려 판정하며, 발표가 늦어진 것만으로 NO로 판정하지 않습니다. 2026년 예매 수는 사건 기한에 정해지며 보고서는 그 뒤에 나옵니다. 공연예술통합전산망의 실시간 통계나 분기 보고서의 값은 판정에 쓰지 않습니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에도 2026년 연간 보고서가 발표되지 않아 확인할 수 없거나, 연간 보고서 발간이 취소되거나 집계 기준이 바뀌어 2025년과 같은 기준으로 견줄 수 없으면 무효(VOID)로 판정합니다.',
    tags: ['공연', 'KOPIS', '티켓 예매', '뮤지컬', '연극'],
    // 2026-12-23 23:59:59 KST (Wed): KOPIS offers period statistics to the public, so in the year's
    // last week a running 2026 total could approach the 2025 figure (24.78M) and reveal the likely
    // outcome. On the current pace a running total at 12-23 is still below 24.78M unless the year
    // ends more than about 3% up.
    closeAt: '2026-12-23T14:59:59Z',
    // 없음: there is no release calendar; MCST announced the annual report in press releases on
    // 2025-02-18 (2024 report) and 2026-03-11 (2025 report). The 2025 report restated 2024 sales,
    // so the rule compares with the 2025 value printed in the 2026 report.
    scheduledAnnouncementAt: null,
    // 2027-03-12 10:00 KST (Fri): after the latest recent first appearance (03-11), since
    // 2027-01-04 plus the 30-day long delay would end on 02-03, before that; the long delay then
    // runs to about 04-11. 03-12 is not a holiday.
    scheduledJudgementAt: '2027-03-12T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'food',
    slug: 'rice-per-capita-below-53kg-2026',
    title: '2026년 1인당 쌀 소비량이 53.0kg 밑으로 내려갈까?',
    description:
      '국가데이터처(옛 통계청) 양곡소비량조사에서 가구부문 1인당 연간 쌀 소비량은 2023년 56.4kg, 2024년 55.8kg, 2025년 53.9kg으로 줄었고, 2025년 감소율(3.4%)은 2024년(1.1%)보다 컸습니다. 이 조사는 전년 11월 1일부터 그해 10월 31일까지를 집계하며, 최근 10년 동안 결과는 1월 22일~30일 사이에 공표됐습니다. 이 시장은 2026년 가구부문 1인당 연간 쌀 소비량이 53.0kg 미만으로 공표될지를 묻습니다.',
    yesCondition:
      "국가데이터처가 공표하는 '2026년 양곡소비량조사 결과'에서 2026년 가구부문 1인당 연간 쌀 소비량이 53.0kg 미만(52.9kg 이하)이면 YES로 판정합니다. 처음 공표된 값으로 판정하며 이후 정정치는 반영하지 않습니다.",
    noCondition:
      '사건 기한(2027년 1월 31일, KST)은 집계 기간(2025년 11월 1일~2026년 10월 31일)이 끝난 뒤 결과가 공표될 것으로 보는 기한입니다. 같은 자료에서 2026년 가구부문 1인당 연간 쌀 소비량이 53.0kg 이상이면 NO입니다.',
    // 2027-01-31 23:59:59 KST (Sun): the measured period (2025-11-01~2026-10-31) has already ended,
    // so the deadline is the end of the usual publication window; the last 10 releases (2017-2026)
    // all came between 01-22 and 01-30. The NO condition says so explicitly.
    eventDeadline: '2027-01-31T14:59:59Z',
    primarySource: {
      name: '국가데이터처 양곡소비량조사 보도자료 게시판',
      url: 'https://mods.go.kr/board.es?mid=a10301080900&bid=230',
    },
    fallbackSources: [
      {
        name: '국가통계포털(KOSIS) 1인당 연간 양곡소비량 통계표',
        url: 'https://kosis.kr/statHtml/statHtml.do?orgId=101&tblId=DT_1ED0001',
      },
    ],
    fallbackCondition:
      '1차 출처에서 2026년 결과를 확인할 수 없으면 대체 출처 통계표에 처음 실린 2026년 가구부문 1인당 쌀 소비량으로 판정합니다.',
    longDelayDays: 14,
    delayHandling:
      '공표가 늦어지거나 공표일이 연기되면 공표를 기다려 판정하며, 공표가 늦어진 것만으로 NO로 판정하지 않습니다. 공표가 사건 기한 뒤에 나와도 같은 기준으로 판정합니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처와 대체 출처 어디에도 2026년 결과가 공표되지 않아 확인할 수 없거나, 조사가 취소되거나 조사 방식이 바뀌어 가구부문 1인당 연간 쌀 소비량이 나오지 않으면 무효(VOID)로 판정합니다.',
    tags: ['쌀 소비량', '통계청', '양곡소비량조사'],
    // 2027-01-17 23:59:59 KST (Sun): before the earliest recent release (2026-01-22 12:00). If
    // 국가데이터처's January 2027 보도계획 names a date before 01-18, move the close to 23:59:59 KST the day
    // before.
    closeAt: '2027-01-17T14:59:59Z',
    // 없음: 국가데이터처's 보도계획 had no January 2027 plan as of 2026-12-04. Past results were posted between
    // 01-22 and 01-30, most recently 2026-01-22 at 12:00:
    // https://www.mods.go.kr/newsPln.es?mid=a10305000000
    scheduledAnnouncementAt: null,
    // 2027-02-01 10:00 KST (Mon): the first weekday 10:00 after the 01-31 (Sun) deadline; 설날
    // (02-06~02-09) comes later.
    scheduledJudgementAt: '2027-02-01T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
  {
    category: 'food',
    slug: 'michelin-seoul-busan-50-stars-2027',
    title: '미쉐린 가이드 서울 & 부산 2027의 스타 레스토랑이 50곳 이상일까?',
    description:
      '미쉐린 가이드 서울 & 부산의 스타 레스토랑(1~3스타)은 2025년판 40곳에서 2026년판 46곳(서울 42곳, 부산 4곳)으로 늘었고, 3스타는 두 해 모두 밍글스 한 곳이었습니다. 미쉐린 가이드는 2027년판 전체 셀렉션을 2027년 봄에 공개한다고 밝혔으며, 2025년판은 2025년 2월 27일, 2026년판은 2026년 3월 5일에 발표됐습니다. 이 시장은 2027년판의 스타 레스토랑이 50곳 이상일지를 묻습니다.',
    yesCondition:
      "미쉐린 가이드 공식 누리집에 공개되는 '미쉐린 가이드 서울 & 부산 2027' 셀렉션에서 1스타·2스타·3스타 레스토랑 수의 합(서울과 부산 합계)이 50곳 이상이면 YES로 판정합니다. 빕 구르망, 셀렉티드 레스토랑과 미쉐린 그린 스타만 받은 곳은 세지 않으며, 다른 도시가 더해져도 서울과 부산의 스타 레스토랑만 셉니다.",
    noCondition:
      '사건 기한(2027년 3월 31일, KST)은 2027년판 셀렉션이 공개될 것으로 보는 기한입니다. 공개된 2027년판의 스타 레스토랑(1~3스타)이 서울과 부산을 합쳐 49곳 이하이면 NO입니다.',
    // 2027-03-31 23:59:59 KST (Wed): the end of the expected reveal window; Michelin says spring
    // 2027, and past reveals were 2025-02-27 and 2026-03-05. A later reveal waits under the
    // long-delay rule and does not count as NO.
    eventDeadline: '2027-03-31T14:59:59Z',
    primarySource: {
      name: '미쉐린 가이드 공식 누리집 미쉐린 가이드 세리머니 기사 목록',
      url: 'https://guide.michelin.com/kr/ko/articles/michelin-guide-ceremony',
    },
    fallbackSources: [],
    fallbackCondition: '',
    longDelayDays: 30,
    delayHandling:
      '셀렉션 공개가 늦어지면 공개를 기다려 판정하며, 공개가 늦어진 것만으로 NO로 판정하지 않습니다. 공개가 사건 기한 뒤로 미뤄져도 장기 지연 기한 안에 공개되면 그 셀렉션으로 판정합니다. 전체 공개 전에 일부 레스토랑을 미리 알리는 발표는 판정에 쓰지 않습니다. 예정 판정 시각부터 장기 지연 기한이 지나도 1차 출처에 2027년판 셀렉션이 공개되지 않아 확인할 수 없거나, 서울 & 부산 2027년판이 취소되는 등 나오지 않기로 하면 무효(VOID)로 판정합니다.',
    tags: ['미쉐린 가이드', '파인다이닝', '서울', '부산'],
    // 2027-01-31 23:59:59 KST (Sun): before any plausible February reveal, as past save-the-date
    // articles came 4 to 5 weeks ahead; the Bib Gourmand list a week earlier gives no star counts.
    closeAt: '2027-01-31T14:59:59Z',
    // 없음: Michelin gives only '2027년 봄' for the full selection, with no date:
    // https://guide.michelin.com/kr/ko/article/dining-out/2027-pre-release-6-new-restaurants-join-michelin-guide-seoul-busan
    scheduledAnnouncementAt: null,
    // 2027-04-01 10:00 KST (Thu): the first weekday 10:00 after the 03-31 deadline; the 30-day long
    // delay covers a reveal in April.
    scheduledJudgementAt: '2027-04-01T01:00:00Z',
    judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  },
];
