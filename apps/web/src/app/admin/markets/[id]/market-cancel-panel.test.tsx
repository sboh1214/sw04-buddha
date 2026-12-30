import { beforeEach, describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { type AdminMarket, type MarketRuleContent } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { byTestId, renderWithQueries } from '@/test/render';
import { CancelPanelBody, MarketCancelPanel } from './market-cancel-panel';

/** What the panel holds open: the first paint of a test has no press. */
const held = vi.hoisted(() => ({ action: null as 'cancel' | null }));
vi.mock('@/hooks/use-operator', async (actual) => ({
  ...(await actual<object>()),
  useHeldForOperator: () => [held.action, () => {}],
}));
vi.mock('./market-cancel-dialog', () => ({
  CancelMarketDialog: ({ market }: { market: AdminMarket }) => (
    <div data-testid="market-cancel-dialog">{market.status}</div>
  ),
}));

const ADMIN = 'admin';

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

/** A SCHEDULED market. */
const scheduled: AdminMarket = {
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
    contentVersion: { version: 1, changedItems: [], by: null, at: '2026-10-01T00:00:00.000Z' },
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

/** The same market cancelled, by whichever path. */
const cancelled: AdminMarket = {
  ...scheduled,
  status: 'cancelled',
  judgingRecord: {
    ...scheduled.judgingRecord,
    cancellation: {
      reason: '출처가 사라져 판정할 수 없습니다.',
      cancelledAt: '2026-11-05T04:00:00.000Z',
    },
  },
};

const draw = (market: AdminMarket, operatorId: string | undefined) =>
  renderWithQueries(<CancelPanelBody market={market} operatorId={operatorId} onOpen={() => {}} />);

const isOff = (html: string, testId: string) => {
  const element = byTestId(html, testId);
  expect(element, testId).toBeDefined();
  return Object.hasOwn(element?.attributes ?? {}, 'disabled');
};

/**
 * 시장 취소 as drawn (#20, ADR-0117; ADR-0107 결정 5 '#20 운영자의 취소 경로'). What a refusal says is
 * lib/market-cancel.ts' (market-cancel.test.ts), which the API refuses again; the e2e
 * (cancel.spec.ts) drives the dialog.
 */
describe('CancelPanelBody', () => {
  it('offers 시장 취소 on a scheduled market, once the admin is known', () => {
    const html = draw(scheduled, ADMIN);
    expect(byTestId(html, 'market-cancel')?.attributes['data-status']).toBe('scheduled');
    expect(byTestId(html, 'market-cancel')?.text).toContain(copy.adminMarketCancelIntro);
    expect(byTestId(html, 'market-cancel-start')?.text).toBe(copy.adminMarketCancel);
    expect(isOff(html, 'market-cancel-start')).toBe(false);
    expect(isOff(draw(scheduled, undefined), 'market-cancel-start')).toBe(true);
    expect(byTestId(html, 'market-cancel-record')).toBeUndefined();
  });

  it('shows a cancelled market’s reason and instant, with no button', () => {
    const html = draw(cancelled, ADMIN);
    expect(byTestId(html, 'market-cancel-record-reason')?.text).toBe(
      '출처가 사라져 판정할 수 없습니다.',
    );
    expect(byTestId(html, 'market-cancel-record-at')?.text).toBe(
      formatKst('2026-11-05T04:00:00.000Z'),
    );
    expect(byTestId(html, 'market-cancel-start')).toBeUndefined();
    expect(byTestId(html, 'market-cancel')?.text).not.toContain(copy.adminMarketCancelIntro);
    // Focus comes back to the heading once the button went with the cancel (WCAG 2.4.3).
    expect(byTestId(html, 'market-cancel-title')?.attributes.tabindex).toBe('-1');
  });
});

describe('MarketCancelPanel', () => {
  beforeEach(() => {
    held.action = null;
  });

  it('draws nothing on a market that is neither scheduled nor cancelled', () => {
    for (const status of ['draft', 'review', 'open', 'paused', 'closed'] as const) {
      expect(
        renderWithQueries(<MarketCancelPanel market={{ ...scheduled, status }} />),
        status,
      ).toBe('');
    }
    expect(
      byTestId(renderWithQueries(<MarketCancelPanel market={cancelled} />), 'market-cancel-record'),
    ).toBeDefined();
  });

  // The dialog itself says the market is not SCHEDULED any more, or why the server refused.
  it('keeps the dialog open when the market leaves SCHEDULED under it', () => {
    held.action = 'cancel';
    for (const status of ['scheduled', 'open', 'draft'] as const) {
      const html = renderWithQueries(<MarketCancelPanel market={{ ...scheduled, status }} />);
      expect(byTestId(html, 'market-cancel-dialog')?.text, status).toBe(status);
      expect(byTestId(html, 'market-cancel') !== undefined, status).toBe(status === 'scheduled');
    }
  });
});
