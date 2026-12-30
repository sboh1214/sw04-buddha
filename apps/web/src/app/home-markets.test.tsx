import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { type HomeMarkets, type MarketSummary } from '@/lib/api';
import { arrangeHomeMarkets } from '@/lib/home-sections';
import {
  DEFAULT_MARKET_FILTERS,
  homeMarketsKey,
  marketsKey,
  scheduledMarketsKey,
  type MarketFilters,
} from '@/lib/market-keys';
import { type MarketPages } from '@/lib/market-live';
import { homeMarketPages } from '@/lib/market-ssr';
import { byTagName, byTestId, renderWithQueries } from '@/test/render';
import { HomeMarketSections } from './home-markets';

const now = Date.parse('2026-12-15T00:00:00Z');
const at = (ms: number) => new Date(now + ms).toISOString();
const day = 86_400_000;
const row = (key: number, patch: Partial<MarketSummary> = {}): MarketSummary => ({
  id: `3f2504e0-4f89-11d3-9a0c-0305e82c330${key}`,
  slug: `question-${key}`,
  title: `질문 ${key}`,
  category: { slug: 'economy', nameKo: '경제' },
  representativeTheme: null,
  series: null,
  imageUrl: null,
  status: 'open',
  judgementDelayed: false,
  disputeUnderReview: false,
  lastPrice: null,
  lastFillAt: null,
  volumeCoin: '0',
  tradeCount: 0,
  traderCount: 0,
  statsRevision: '0',
  closeAt: at(day),
  openAt: at(-day),
  scheduledOpenAt: '2026-10-01T00:00:00.000Z',
  resolvedResult: null,
  judgementVersion: null,
  disputeDeadline: null,
  disputeOpen: false,
  statusEventId: '1',
  createdAt: at(-day),
  ...patch,
});

const lead = row(1, { operatorRecommendation: { slot: 1, expiresAt: at(1000) } });
const closing = row(2);
const ordinary = row(3, { closeAt: at(2 * day) });
const settled = row(4, { status: 'settled', resolvedResult: 'YES', closeAt: at(-1000) });
const scheduled = row(5, { status: 'scheduled', openAt: null });
const sections = { featured: [lead], closing: [closing], settled: [settled] };
const pages = (items: MarketSummary[], nextCursor: string | null = null): MarketPages => ({
  pages: [{ items, nextCursor }],
  pageParams: [undefined],
});
const draw = (
  main: MarketPages,
  extra?: HomeMarkets,
  future?: MarketPages,
  filters: MarketFilters = DEFAULT_MARKET_FILTERS,
) =>
  renderWithQueries(
    <HomeMarketSections filters={filters} now={now} sectionsNow={now} scheduledNow={now} />,
    [
      [marketsKey(filters), main],
      [homeMarketsKey(filters), extra && homeMarketPages(extra)],
      [scheduledMarketsKey({}), future],
    ],
    (client) => {
      for (const query of client.getQueryCache().getAll()) query.setState({ dataUpdatedAt: now });
    },
  );

const headings = (html: string, tag = 'h2') => byTagName(html, tag).map((heading) => heading.text);

describe('HomeMarketSections (#456)', () => {
  it('draws one card per market across live sections and cursor pages, preserving each order', () => {
    const html = draw(
      {
        pages: [
          { items: [closing, ordinary], nextCursor: 'next' },
          { items: [ordinary, lead], nextCursor: null },
        ],
        pageParams: [undefined, 'next'],
      },
      { ...sections, closing: [lead, closing] },
      pages([{ ...lead, status: 'scheduled' }, ordinary, scheduled, scheduled]),
    );
    expect(headings(html)).toEqual([
      copy.homeFeaturedTitle,
      copy.homeTradableTitle,
      copy.homeClosingTitle,
      copy.homeSettledTitle,
      copy.homeScheduledTitle,
    ]);
    expect(headings(html, 'h3')).toEqual([
      lead.title,
      ordinary.title,
      closing.title,
      settled.title,
      scheduled.title,
    ]);
    expect(byTestId(html, 'home-featured')?.text).toContain(copy.homeFeaturedHint);
    for (const [name, market] of [
      ['home-featured', lead],
      ['home-tradable', ordinary],
      ['home-closing', closing],
      ['home-settled', settled],
    ] as const) {
      expect(byTestId(html, name)?.attributes['aria-labelledby']).toBe(`${name}-title`);
      expect(byTestId(html, name)?.text).toContain(market.title);
    }
  });
  it('omits empty sections and leaves the ordinary list usable with no section response or a combined answer', () => {
    for (const extra of [undefined, { featured: [], closing: [], settled: [] }]) {
      const html = draw(pages([ordinary, lead, closing]), extra);
      expect(headings(html)).toEqual([copy.homeTradableTitle]);
      expect(headings(html, 'h3')).toEqual([ordinary.title, lead.title, closing.title]);
    }
    const empty = draw(pages([]), { featured: [], closing: [], settled: [] });
    expect(headings(empty)).toEqual([]);
    expect(byTestId(empty, 'markets-empty')).toBeDefined();
  });
  it('keeps the next cursor reachable when no ordinary or scheduled cards remain on this page', () => {
    const html = draw(pages([lead, closing], 'next'), sections, pages([lead], 'future'));
    for (const id of ['markets-more', 'scheduled-markets-more'])
      expect(byTestId(html, id)?.text).toBe(copy.loadMore);
    for (const id of ['markets-empty', 'markets-grid', 'home-tradable', 'scheduled-market-list'])
      expect(byTestId(html, id)).toBeUndefined();
    expect(byTestId(draw(pages([lead, closing]), sections), 'markets-empty')).toBeUndefined();
  });
  it('does not add lead slots or scheduled markets to a category', () => {
    const html = draw(pages([ordinary, closing]), sections, pages([scheduled]), {
      category: 'economy',
      sort: 'newest',
    });
    expect(headings(html)).toEqual([
      copy.homeTradableTitle,
      copy.homeClosingTitle,
      copy.homeSettledTitle,
    ]);
    expect(headings(html, 'h3')).toEqual([ordinary.title, closing.title, settled.title]);
  });
  it('draws only the private list placeholder on the watchlist even on a warm cache', () => {
    const html = renderWithQueries(
      <HomeMarketSections filters={{ watchlist: true, sort: 'watched' }} />,
      [
        [marketsKey(DEFAULT_MARKET_FILTERS), pages([ordinary])],
        [homeMarketsKey(DEFAULT_MARKET_FILTERS), homeMarketPages(sections)],
        [scheduledMarketsKey({}), pages([scheduled])],
      ],
    );
    expect(byTestId(html, 'markets-skeleton')).toBeDefined();
    expect(byTagName(html, 'section')).toHaveLength(0);
    expect(headings(html, 'h3')).toEqual([]);
  });
  it('applies the newest status across reads before picking a section, ignoring closing and settled rows that moved', () => {
    const html = draw(
      pages([
        { ...lead, status: 'paused', statusEventId: '2' },
        { ...closing, status: 'closed', statusEventId: '2' },
        row(6, { closeAt: at(0) }),
        ordinary,
      ]),
      { ...sections, settled: [ordinary] },
    );
    expect(headings(html, 'h3')).toEqual([ordinary.title]);
    expect(headings(html)).toEqual([copy.homeTradableTitle]);
  });
  it('keeps slot membership while taking quotes from the later trade or read', () => {
    const old = { ...lead, bestAsks: { yes: 41, no: 60 } };
    const filled = { ...lead, tradeCount: 1, bestAsks: { yes: null, no: 60 } };
    const fresh = { ...sections, featured: [filled] };
    const stale = { ...sections, featured: [old] };
    for (const gridReadLater of [true, false]) {
      expect(arrangeHomeMarkets([filled], stale, undefined, now, gridReadLater).featured).toEqual([
        filled,
      ]);
      expect(arrangeHomeMarkets([old], fresh, undefined, now, gridReadLater).featured).toEqual([
        filled,
      ]);
    }
    const cancelled = { ...old, bestAsks: undefined };
    expect(arrangeHomeMarkets([cancelled], stale, undefined, now, true).featured).toEqual([
      cancelled,
    ]);
    expect(arrangeHomeMarkets([cancelled], stale, undefined, now, false).featured).toEqual([old]);
  });

  it('returns an expired lead to the ordinary list and drops it at close without a socket event', () => {
    const read = (offset: number) =>
      arrangeHomeMarkets([lead, ordinary], sections, undefined, now + offset);
    expect(read(999).nextChange).toBe(now + 1000);
    expect(read(1000).featured).toEqual([]);
    expect(read(1000).tradable).toEqual([lead, ordinary]);
    expect(read(1000).nextChange).toBe(now + day);
    expect(read(day).closing).toEqual([]);
    expect(read(day).tradable).toEqual([ordinary]);
    expect(read(day * 2).nextChange).toBeUndefined();
  });
  it('rechecks a newly polled closing row at its exact 24-hour boundary', () => {
    const fresh = row(6, { closeAt: at(day + 250) });
    const read = (offset: number) =>
      arrangeHomeMarkets(
        [fresh],
        { featured: [], closing: [fresh], settled: [] },
        undefined,
        now + offset,
      );
    expect(read(0).nextChange).toBe(now + 250);
    expect(read(0).tradable).toEqual([fresh]);
    expect(read(250).closing).toEqual([fresh]);
    expect(read(250).tradable).toEqual([]);
  });
});
