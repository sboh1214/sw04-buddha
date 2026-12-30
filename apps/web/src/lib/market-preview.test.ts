import { describe, expect, it } from 'vitest';
import {
  type Category,
  type CreateMarketFields,
  type MarketCardRow,
  type MarketSummary,
} from './api';
import { toPreviewMarket, toPreviewRules, toReviewPreviewMarket } from './market-preview';

const categories: Category[] = [
  { id: 1, slug: 'weather', nameKo: '날씨', sortOrder: 1, parentId: null },
];

const body: CreateMarketFields = {
  title: '첫눈이 올까?',
  description: null,
  yesCondition: '기상청이 서울의 첫눈을 발표하면 YES',
  imageUrl: null,
  categoryId: 1,
  closeAt: '2026-12-01T00:00:00.000Z',
};

/** An OPEN market that has traded. */
const traded: MarketSummary = {
  representativeTheme: null,
  series: null,
  id: '3f2504e0-4f89-11d3-9a0c-0305e82c3301',
  slug: 'first-snow',
  title: '첫눈이 올까?',
  category: { slug: 'weather', nameKo: '날씨' },
  imageUrl: null,
  status: 'open',
  judgementDelayed: false,
  disputeUnderReview: false,
  lastPrice: 70,
  lastFillAt: '2026-09-07T00:00:00.000Z',
  volumeCoin: '1250000',
  tradeCount: 42,
  traderCount: 11,
  statsRevision: '42',
  closeAt: '2026-12-01T00:00:00.000Z',
  openAt: '2026-09-01T00:00:00.000Z',
  scheduledOpenAt: '2026-09-01T00:00:00.000Z',
  createdAt: '2026-08-31T00:00:00.000Z',
  resolvedResult: null,
  judgementVersion: null,
  disputeDeadline: null,
  disputeOpen: false,
  statusEventId: '42',
};

describe('toPreviewMarket', () => {
  it('preserves public series in edit and review previews only when present (#447)', () => {
    const series = { id: traded.id, name: '평년 기온', themeSlug: 'weather' };
    expect(toPreviewMarket(body, categories, { ...traded, series }).series).toEqual(series);
    expect(toReviewPreviewMarket({ ...traded, series }).series).toEqual(series);
    expect(toPreviewMarket(body, categories).series).toBeNull();
  });

  it('keeps a public theme on edits and starts a new market without one (#445)', () => {
    const representativeTheme = { id: traded.id, slug: 'weather', name: '날씨' };
    expect(
      toPreviewMarket(body, categories, { ...traded, representativeTheme }).representativeTheme,
    ).toEqual(representativeTheme);
    expect(toPreviewMarket(body, categories).representativeTheme).toBeNull();
  });

  it('previews an already-traded market at the price it TRADES at', () => {
    // This same component draws 시장 만들기 and the detail screen's 수정 card, and its
    // placeholders were written for the first: on a traded market they would preview 체결 없음
    // and '참여자 0' beside a public card showing 70% and its 11 participants.
    const preview = toPreviewMarket(body, categories, traded);
    expect(preview.lastPrice).toBe(70);
    expect(preview.volumeCoin).toBe('1250000');
    expect(preview.tradeCount).toBe(42);
    expect(preview.traderCount).toBe(11);
    expect(preview.openAt).toBe('2026-09-01T00:00:00.000Z');
  });

  it('still shows the EDITED fields over that history', () => {
    // The history is the market's; everything the form can express is the form's, or the preview
    // would stop tracking what is being typed — which is the whole point of it.
    const preview = toPreviewMarket({ ...body, title: '눈이 올까?' }, categories, traded);
    expect(preview.title).toBe('눈이 올까?');
    expect(preview.lastPrice).toBe(70);
  });

  it('keeps the placeholders for a DRAFT, which has no history to show', () => {
    // A draft has never traded and never reaches a visitor's grid, so every placeholder is true
    // for it: no fill yet, so no price — the card reads 체결 없음 (N02 §5).
    const preview = toPreviewMarket(body, categories, { ...traded, status: 'draft' });
    expect(preview.lastPrice).toBeNull();
    expect(preview.tradeCount).toBe(0);
    // The card's footer then reads '참여자 0' — a 0 is shown, not hidden (ADR-0061, ADR-0062).
    expect(preview.traderCount).toBe(0);
    expect(preview.volumeCoin).toBe('0');
    expect(preview.openAt).toBeNull();
  });

  it('keeps them for a market in review too: like a draft, no visitor sees it (#174)', () => {
    // Its 검수 중 badge must not reach a card meant as the one visitors see.
    const preview = toPreviewMarket(body, categories, {
      ...traded,
      status: 'review',
      openAt: null,
    });
    expect(preview.status).toBe('open');
    expect(preview.lastPrice).toBeNull();
    expect(preview.traderCount).toBe(0);
  });

  it('previews a scheduled market as visitors see it: its 개장 예정 badge, no fill yet', () => {
    const scheduled = {
      ...traded,
      status: 'scheduled' as const,
      lastPrice: null,
      traderCount: 0,
      openAt: null,
    };
    const preview = toPreviewMarket(body, categories, scheduled);
    expect(preview.status).toBe('scheduled');
    expect(preview.lastPrice).toBeNull();
    expect(preview.traderCount).toBe(0);
  });

  it("carries the form's scheduled open, which the card draws while 개장 예정 (#61)", () => {
    // The form's value, as the rules preview takes it — not the base's, which an edit may move.
    const opens = '2026-11-20T00:00:00.000Z';
    const scheduled = { ...traded, status: 'scheduled' as const, lastPrice: null, openAt: null };
    expect(
      toPreviewMarket({ ...body, scheduledOpenAt: opens }, categories, scheduled).scheduledOpenAt,
    ).toBe(opens);
    expect(toPreviewMarket({ ...body, scheduledOpenAt: opens }, categories).scheduledOpenAt).toBe(
      opens,
    );
    // Not typed yet: none, never the base's or a made-up one.
    expect(toPreviewMarket(body, categories, scheduled).scheduledOpenAt).toBeNull();
  });

  it('takes the history of every public market, a paused or cancelled one included', () => {
    for (const status of ['paused', 'closed', 'provisional', 'settling', 'cancelled'] as const) {
      const preview = toPreviewMarket(body, categories, { ...traded, status });
      expect(preview.status, status).toBe(status);
      expect(preview.lastPrice, status).toBe(70);
    }
  });

  it('previews a closed market whose judgement is late as visitors see it: 판정 지연 (#22)', () => {
    // The flag is the API's, read on its clock (`judgementDelayed`); the card draws the label.
    const late = { ...traded, status: 'closed' as const, judgementDelayed: true };
    expect(toPreviewMarket(body, categories, late).judgementDelayed).toBe(true);
    expect(toPreviewMarket(body, categories, traded).judgementDelayed).toBe(false);
    // A draft, and 시장 만들기, are never late: no visitor sees them, and they have not closed.
    expect(toPreviewMarket(body, categories, { ...late, status: 'draft' }).judgementDelayed).toBe(
      false,
    );
    expect(toPreviewMarket(body, categories).judgementDelayed).toBe(false);
  });

  it('previews a provisional market a 판정 이의 holds as visitors see it: 이의 검토 중 (#175)', () => {
    const held = {
      ...traded,
      status: 'provisional' as const,
      resolvedResult: 'NO' as const,
      judgementVersion: 1,
      disputeDeadline: '2026-12-01T00:00:00.000Z',
      disputeOpen: true,
      disputeUnderReview: true,
    };
    expect(toPreviewMarket(body, categories, held)).toMatchObject({
      disputeUnderReview: true,
      judgementVersion: 1,
      disputeDeadline: held.disputeDeadline,
      disputeOpen: true,
    });
    // A draft, and 시장 만들기, have no judgement and take no dispute.
    expect(toPreviewMarket(body, categories, { ...held, status: 'draft' })).toMatchObject({
      disputeUnderReview: false,
      judgementVersion: null,
      disputeDeadline: null,
      disputeOpen: false,
    });
  });

  it('carries no status ordering key, even over a base that has one', () => {
    // `statusEventId` orders `market:status` events for a live subscriber (A-M3-19); the preview
    // card subscribes to nothing, so the key is dropped rather than copied from the base.
    expect(toPreviewMarket(body, categories, traded).statusEventId).toBeNull();
    expect(toPreviewMarket(body, categories).statusEventId).toBeNull();
  });

  it('keeps them on 시장 만들기, where there is no market at all', () => {
    const preview = toPreviewMarket(body, categories);
    // No initial probability exists to show as a price (#125): the card reads 체결 없음.
    expect(preview.lastPrice).toBeNull();
    expect(preview.status).toBe('open');
    expect(preview.tradeCount).toBe(0);
  });

  it('takes a settled market’s own result rather than inventing an open one', () => {
    // The status placeholder answers 'open' because that is what a draft becomes. A market that
    // has already resolved is not open, and the card renders its badge from this field.
    const preview = toPreviewMarket(body, categories, {
      ...traded,
      status: 'settled',
      resolvedResult: 'YES',
    });
    expect(preview.status).toBe('settled');
    expect(preview.resolvedResult).toBe('YES');
  });
});

describe('toReviewPreviewMarket (#403, ADR-0225)', () => {
  it('draws a draft or a market in review as the card it is being made into', () => {
    for (const status of ['draft', 'review'] as const) {
      const stored: MarketCardRow = { ...traded, status, scheduledOpenAt: null };
      const card = toReviewPreviewMarket(stored);
      // The row as stored: its id, slug, title, category, image and times.
      expect(card.id, status).toBe(traded.id);
      expect(card.slug, status).toBe(traded.slug);
      expect(card.title, status).toBe(traded.title);
      expect(card.category, status).toEqual(traded.category);
      expect(card.closeAt, status).toBe(traded.closeAt);
      // The history of a market never public: 체결 없음, '참여자 0', never 초안 or 검수 중.
      expect(card.status, status).toBe('open');
      expect(card.lastPrice, status).toBeNull();
      expect(card.traderCount, status).toBe(0);
      expect(card.openAt, status).toBeNull();
      // The preview subscribes to nothing.
      expect(card.statusEventId, status).toBeNull();
    }
  });

  it('draws a public market as visitors see it now', () => {
    const scheduled: MarketSummary = {
      ...traded,
      status: 'scheduled',
      lastPrice: null,
      lastFillAt: null,
      traderCount: 0,
    };
    const card = toReviewPreviewMarket(scheduled);
    expect(card.status).toBe('scheduled');
    expect(card.scheduledOpenAt).toBe(traded.scheduledOpenAt);
    expect(toReviewPreviewMarket(traded)).toEqual({ ...traded, statusEventId: null });
  });
});

describe('toPreviewRules', () => {
  it('hands the rules area every rule item the body holds but 배경, and the times (#23, #22)', () => {
    const full: CreateMarketFields = {
      ...body,
      scheduledOpenAt: '2026-11-01T00:00:00.000Z',
      scheduledAnnouncementAt: null,
      scheduledJudgementAt: '2026-12-01T01:00:00.000Z',
      judgementTimeZone: 'Asia/Seoul',
      description: '배경은 따로 그린다',
      noCondition: '사건 기한까지 발표가 없으면 NO',
      eventDeadline: '2026-11-30T14:59:00.000Z',
      primarySource: { name: '기상청', url: 'https://www.weather.go.kr' },
      fallbackSources: [{ name: '연합뉴스', url: 'htt' }],
      fallbackCondition: '1차 출처에 없으면',
      judgementAsOf: '기상청 발표 시점 기준',
      longDelayDays: 14,
      delayHandling: '무효로 판정한다.',
      // Not the rules area's (ADR-0221): the preview leaves them out.
      yesExplanation: '첫눈이 온다',
      noExplanation: '첫눈이 오지 않는다',
    };
    expect(toPreviewRules(full)).toEqual({
      disputeWindowMinutes: null,
      yesCondition: '기상청이 서울의 첫눈을 발표하면 YES',
      noCondition: '사건 기한까지 발표가 없으면 NO',
      eventDeadline: '2026-11-30T14:59:00.000Z',
      primarySource: { name: '기상청', url: 'https://www.weather.go.kr' },
      // A half-typed address goes as typed: the area links only an http(s) one (`sourceView`).
      fallbackSources: [{ name: '연합뉴스', url: 'htt' }],
      fallbackCondition: '1차 출처에 없으면',
      judgementAsOf: '기상청 발표 시점 기준',
      longDelayDays: 14,
      delayHandling: '무효로 판정한다.',
      scheduledOpenAt: '2026-11-01T00:00:00.000Z',
      closeAt: '2026-12-01T00:00:00.000Z',
      // 없음: an event with no scheduled release (#172 item 13).
      scheduledAnnouncementAt: null,
      scheduledJudgementAt: '2026-12-01T01:00:00.000Z',
      judgementTimeZone: 'Asia/Seoul',
      // 시장 만들기: a draft, which draws the 예정 개장 시각 row.
      status: 'draft',
    });
    expect(toPreviewRules(full)).not.toHaveProperty('description');
    expect(toPreviewRules(full)).not.toHaveProperty('yesExplanation');
  });

  it("carries the edited market's status, which says whether the 예정 개장 시각 row is drawn", () => {
    expect(toPreviewRules(body, 'open').status).toBe('open');
    expect(toPreviewRules(body, 'scheduled').status).toBe('scheduled');
  });

  it('draws an item the body leaves out as not filled in: blank, null, no fallback', () => {
    expect(toPreviewRules({ ...body, yesCondition: undefined })).toEqual({
      disputeWindowMinutes: null,
      yesCondition: '',
      noCondition: '',
      eventDeadline: null,
      primarySource: null,
      fallbackSources: [],
      fallbackCondition: '',
      judgementAsOf: '',
      longDelayDays: null,
      delayHandling: '',
      scheduledOpenAt: null,
      closeAt: body.closeAt,
      scheduledAnnouncementAt: null,
      scheduledJudgementAt: null,
      judgementTimeZone: null,
      status: 'draft',
    });
  });
});
