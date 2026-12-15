import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { type MarketSummary } from '@/lib/api';
import { type HomeFilters, scheduledMarketsKey } from '@/lib/market-keys';
import { type MarketPages } from '@/lib/market-live';
import { byTagName, byTestId, renderWithQueries, testIdsStartingWith } from '@/test/render';
import { ScheduledMarketList } from './scheduled-market-list';

const FIRST = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
const SECOND = '9c858901-8a57-4791-81fe-4c455b099bc9';

/** A seed's 개장 예정 market (ADR-0210): no open, no scheduled open, no fill. */
const scheduled = (id: string, title: string): MarketSummary => ({
  representativeTheme: null,
  series: null,
  id,
  slug: `scheduled-${id.slice(0, 8)}`,
  title,
  category: { slug: 'economy', nameKo: '경제' },
  imageUrl: null,
  status: 'scheduled',
  judgementDelayed: false,
  disputeUnderReview: false,
  lastPrice: null,
  lastFillAt: null,
  volumeCoin: '0',
  tradeCount: 0,
  traderCount: 0,
  statsRevision: '0',
  closeAt: '2027-01-15T00:00:00.000Z',
  openAt: null,
  scheduledOpenAt: null,
  resolvedResult: null,
  judgementVersion: null,
  disputeDeadline: null,
  disputeOpen: false,
  statusEventId: '1',
  createdAt: '2026-12-06T00:00:00.000Z',
});

const pagesOf = (items: MarketSummary[], nextCursor: string | null = null): MarketPages => ({
  pages: [{ items, nextCursor }],
  pageParams: [undefined],
});

/** The section as the home's first paint draws it for `filters`, its first page as seeded. */
const draw = (filters: HomeFilters, seed?: { category?: string; pages: MarketPages }) =>
  renderWithQueries(
    <ScheduledMarketList filters={filters} />,
    seed === undefined
      ? []
      : [
          [
            scheduledMarketsKey(seed.category === undefined ? {} : { category: seed.category }),
            seed.pages,
          ],
        ],
  );

/**
 * The home's 개장 예정 section as drawn (ADR-0210, owner answer D-1 of 2026-12-05): below the open
 * grid and outside it, on every category view of the public list and never in the 관심 시장 view,
 * by 마감 임박, with 더 보기 — and nothing at all while it holds no card. What it asks for and under
 * which key is market-keys.test.ts's and use-markets.test.ts's; the e2e (home.spec.ts) finds a
 * market it scheduled in it.
 */
describe('ScheduledMarketList', () => {
  it('draws its heading and its cards, h3 under its h2, on 전체', () => {
    const html = draw(
      { sort: 'recommended' },
      { pages: pagesOf([scheduled(FIRST, '첫 시장'), scheduled(SECOND, '둘째 시장')]) },
    );
    const section = byTestId(html, 'scheduled-market-list');
    expect(section).toBeDefined();
    expect(byTagName(html, 'section')).toHaveLength(1);
    expect(byTagName(html, 'h2').map((heading) => heading.text)).toEqual([copy.homeScheduledTitle]);
    expect(byTagName(html, 'h3').map((heading) => heading.text)).toEqual(['첫 시장', '둘째 시장']);
    expect(section?.text).toContain(copy.homeScheduledHint);
    // In the order the API answered (마감 임박), each the open grid's card.
    expect(
      testIdsStartingWith(html, 'market-card-').filter((id) => /-[0-9a-f-]{36}$/.test(id)),
    ).toEqual([`market-card-${FIRST}`, `market-card-${SECOND}`]);
    expect(byTestId(html, `market-card-${FIRST}`)?.text).toContain(copy.marketStatusScheduled);
    // A seed market has no scheduled open: the card says none.
    expect(byTestId(html, 'market-card-opens-at')).toBeUndefined();
  });

  it('keeps the open grid’s test ids to the open grid: its own rungs carry their own', () => {
    const html = draw(
      { sort: 'closing', category: 'economy' },
      { category: 'economy', pages: pagesOf([scheduled(FIRST, '첫 시장')], 'cursor-0') },
    );
    expect(byTestId(html, 'scheduled-markets-grid')).toBeDefined();
    // A cursor: 더 보기 is offered, under the section's own id.
    expect(byTestId(html, 'scheduled-markets-more')?.text).toBe(copy.loadMore);
    for (const id of ['market-list', 'markets-grid', 'markets-more', 'markets-empty']) {
      expect(byTestId(html, id), id).toBeUndefined();
    }
  });

  it('reads the category of the view, a leaf or a top-level slug, and never its order', () => {
    const seed = { category: 'housing', pages: pagesOf([scheduled(FIRST, '첫 시장')]) };
    for (const sort of ['recommended', 'volume', 'newest', 'closing'] as const) {
      expect(
        byTestId(draw({ sort, category: 'housing' }, seed), `market-card-${FIRST}`),
        sort,
      ).toBeDefined();
    }
    // Another category's entry is not this view's.
    expect(draw({ sort: 'recommended', category: 'economy' }, seed)).toBe('');
  });

  it('draws nothing while it holds no card: none scheduled, or its read still out', () => {
    expect(draw({ sort: 'recommended' }, { pages: pagesOf([]) })).toBe('');
    // No seed: the server's read failed, and the browser's has not answered.
    expect(draw({ sort: 'recommended' })).toBe('');
  });

  it('draws nothing in the 관심 시장 view, whatever is scheduled', () => {
    const pages = pagesOf([scheduled(FIRST, '첫 시장')]);
    expect(draw({ watchlist: true, sort: 'watched' }, { pages })).toBe('');
    expect(
      draw(
        { watchlist: true, sort: 'closing', category: 'economy' },
        { category: 'economy', pages },
      ),
    ).toBe('');
  });
});
