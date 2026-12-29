import { MARKET_STATUSES, isPublicMarketStatus } from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { adminMarketKey } from '@/hooks/use-admin-markets';
import { type AdminMarket, type MarketRuleContent } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { CATEGORIES_QUERY_KEY } from '@/lib/market-keys';
import { byTestId, renderWithQueries, testIdsStartingWith } from '@/test/render';
import { AdminMarketDetail } from './admin-market-detail';

const V1: MarketRuleContent = {
  title: '첫눈이 올까?',
  description: '배경',
  backgroundLinks: [],
  yesExplanation: '',
  noExplanation: '',
  judgementAsOf: '',
  yesCondition: '관측되면 YES',
  noCondition: '아니면 NO',
  eventDeadline: '2026-11-29T14:59:00.000Z',
  primarySource: { name: '기상청', url: 'https://www.weather.go.kr' },
  fallbackSources: [],
  fallbackCondition: '',
  longDelayDays: 14,
  delayHandling: '무효',
  scheduledOpenAt: '2026-11-01T00:00:00.000Z',
  closeAt: '2026-11-29T15:00:00.000Z',
  scheduledAnnouncementAt: null,
  scheduledJudgementAt: '2026-12-01T01:00:00.000Z',
  judgementTimeZone: 'Asia/Seoul',
};

/** A market on its admin detail. */
const market: AdminMarket = {
  disputeWindowMinutes: null,
  representativeTheme: null,
  series: null,
  id: '3f2504e0-4f89-11d3-9a0c-0305e82c3301',
  slug: 'first-snow',
  ...V1,
  category: { slug: 'weather', nameKo: '날씨' },
  imageUrl: null,
  status: 'scheduled',
  judgementDelayed: false,
  disputeUnderReview: false,
  lastPrice: null,
  lastFillAt: null,
  lastPrice24hAgo: null,
  volumeCoin: '0',
  tradeCount: 0,
  traderCount: 0,
  statsRevision: '0',
  openAt: null,
  resolvedResult: null,
  resolvedAt: null,
  settledAt: null,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  createdBy: 'creator',
  openInterest: { yes: 0, no: 0 },
  settlementSteps: [],
  statusEventId: '1',
  events: [],
  tags: ['날씨'],
  missingOpenItems: [],
  leadCloseGapMinutes: 60,
  priceProtectionTicks: 5,
  liquidity: { current: null, openedVersion: null, history: [] },
  assignedAdmin: null,
  openReadiness: { hold: null, knownResultHold: null, warnings: [] },
  review: {
    pending: null,
    contentVersion: {
      version: 1,
      changedItems: [],
      by: { id: 'creator', nickname: '만든이' },
      at: '2026-10-01T00:00:00.000Z',
    },
    createdBy: { id: 'creator', nickname: '만든이' },
    editors: [],
    sameCondition: [],
    log: [],
    validation: null,
  },
  ruleVersion: 1,
  judgingRecord: {
    versions: [],
    pauses: [],
    delays: [],
    disputes: { total: 0, byVersion: [], decisions: [] },
    cancellation: null,
    payoutDelayed: false,
    correction: null,
  },
  ruleVersions: [],
  supplement: { pending: null, log: [] },
  pause: { history: [] },
  // Not judged (#152): no judgement, none waiting, the dispute window decided.
  judgementVersion: null,
  disputeDeadline: null,
  disputeOpen: false,
  disputes: { holding: 0, items: [] },
  judgementDelay: null,
  judgementDelays: [],
  judgement: { current: null, history: [], pending: null, log: [], disputeWindowUndecided: false },
  judgementIncident: {
    registrable: false,
    confirmable: false,
    pending: null,
    confirmed: null,
    log: [],
    compensation: null,
  },
};

const draw = (status: AdminMarket['status'], over: Partial<AdminMarket> = {}) =>
  renderWithQueries(<AdminMarketDetail id={market.id} />, [
    [adminMarketKey(market.id), { ...market, status, ...over }],
    [CATEGORIES_QUERY_KEY, []],
  ]);

/** The head of the admin detail: the way from an operator's work to the market members see. */
describe('the admin detail’s head', () => {
  it('leads to the public page in every status members may see, and in no other', () => {
    for (const status of MARKET_STATUSES) {
      const link = byTestId(draw(status), 'market-detail-view-public');
      if (!isPublicMarketStatus(status)) {
        expect(link, status).toBeUndefined();
        continue;
      }
      expect(link?.text, status).toBe(copy.adminMarketViewPublic);
      expect(link?.attributes.href, status).toBe(`/markets/${market.slug}`);
    }
  });
});

/** The cards in the order an admin meets them: what cannot wait first, the bot's figures last. */
describe('the admin detail’s cards', () => {
  const CARDS = [
    'market-pause',
    'market-operations',
    'market-conflicts',
    'market-judgement',
    'market-review-screen-card',
    'market-supplement',
    'market-liquidity',
    'market-maker-panel',
    'maker-controls',
    'market-maker-metrics-panel',
    'market-detail-tags',
  ];
  const drawn = (html: string) =>
    testIdsStartingWith(html, 'ma').filter((testId) => CARDS.includes(testId));

  it('puts the pause first and the liquidity and the bot below the market’s own work', () => {
    expect(drawn(draw('open', { openAt: V1.scheduledOpenAt }))).toEqual(
      CARDS.filter((card) => card !== 'market-judgement'),
    );
    // A closed market waits for its judgement, above the review and the bot too.
    expect(drawn(draw('closed', { openAt: V1.scheduledOpenAt })).slice(0, 3)).toEqual([
      'market-operations',
      'market-conflicts',
      'market-judgement',
    ]);
  });

  it('draws no bot card before 개장 예정, where the 유동성 설정 card stays', () => {
    for (const status of MARKET_STATUSES) {
      const html = draw(status);
      const early = status === 'draft' || status === 'review';
      expect(byTestId(html, 'market-liquidity'), status).toBeDefined();
      for (const card of ['market-maker-panel', 'maker-controls', 'market-maker-metrics-panel']) {
        expect(byTestId(html, card) !== undefined, `${status} ${card}`).toBe(!early);
      }
    }
  });
});

describe('the admin detail’s event log', () => {
  it('names who acted by nickname, never by account id', () => {
    const event = (
      id: string,
      actorId: string | null,
      actorNickname: string | null,
    ): AdminMarket['events'][number] => ({
      id,
      type: 'created',
      actorId,
      actorNickname,
      fromStatus: null,
      toStatus: 'draft',
      payload: null,
      createdAt: V1.closeAt,
    });
    const html = draw('draft', {
      events: [
        event('1', 'admin-id', '관리자'),
        event('2', 'automation-id', '자동 생성'),
        event('3', 'closed-id', null),
        event('4', null, null),
      ],
    });
    const shown = (id: string) => byTestId(html, `market-event-${id}`)?.text;
    const at = formatKst(V1.closeAt);
    expect(shown('1')).toBe(`${copy.eventCreated}관리자${at}`);
    expect(shown('2')).toBe(`${copy.eventCreated}자동 생성${at}`);
    expect(shown('3')).toBe(`${copy.eventCreated}${copy.postAuthorFormer}${at}`);
    expect(shown('4')).toBe(`${copy.eventCreated}${copy.eventSystem}${at}`);
    expect(html).not.toContain('admin-id');
  });
});

describe('the admin detail’s table and edit form past the open', () => {
  const openAt = V1.scheduledOpenAt;
  const pause: AdminMarket['pause']['history'][number] = {
    id: '3f2504e0-4f89-11d3-9a0c-0305e82c3302',
    reason: 'early_result',
    note: '결과가 먼저 보도되었습니다.',
    resultPublishedAt: '2026-11-05T02:40:00.000Z',
    pausedAt: '2026-11-05T03:00:00.000Z',
    pausedBy: { id: 'admin', nickname: '관리자' },
    notices: [],
    reviewResult: null,
    endKind: 'early_closed',
    endedAt: '2026-11-05T04:00:00.000Z',
    endedBy: { id: 'admin', nickname: '관리자' },
    endReason: '지금 규칙으로 판정할 수 있습니다.',
  };

  it('gives the real close of a market closed early beside its scheduled one', () => {
    const html = draw('closed', { openAt, pause: { history: [pause] } });
    expect(byTestId(html, 'market-detail-close-at')?.text).toContain(formatKst(V1.closeAt));
    expect(byTestId(html, 'market-detail-early-closed-at')?.text).toBe(
      `${copy.judgingEarlyClosedAt}${formatKst(pause.endedAt!)}`,
    );
    const resumed = { ...pause, endKind: 'resumed' as const };
    expect(
      byTestId(
        draw('closed', { openAt, pause: { history: [resumed] } }),
        'market-detail-early-closed-at',
      ),
    ).toBeUndefined();
  });

  it('gives no draft instruction in the form of a market that can no longer be edited', () => {
    const html = draw('closed', { openAt });
    expect(byTestId(html, 'market-edit-locked')?.text).toBe(copy.adminMarketEditLocked);
    expect(byTestId(html, 'market-rule-items-hint')).toBeUndefined();
    expect(html).not.toContain(copy.adminMarketScheduledOpenAtHint);
    expect(html).toContain(copy.adminMarketTimeFixedHint);
    expect(byTestId(draw('draft'), 'market-rule-items-hint')?.text).toBe(
      copy.adminMarketRuleItemsHint,
    );
  });
});
