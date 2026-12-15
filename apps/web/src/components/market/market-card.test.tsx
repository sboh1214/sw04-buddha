import { ChakraProvider } from '@chakra-ui/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TimeZoneScope } from '@/components/time-zone/time-zone-provider';
import { copy } from '@/copy';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import { type Category, type MarketSummary } from '@/lib/api';
import { formatKst, formatRemaining } from '@/lib/datetime';
import { CATEGORIES_QUERY_KEY, cardWatchKey } from '@/lib/market-keys';
import { byId, byTagName, byTestId, renderWithQueries } from '@/test/render';
import { system } from '@/theme/system';
import { MarketCard, MarketCardView } from './market-card';
import { CountdownBadge } from './countdown-badge';

const CLOSED: MarketSummary = {
  id: '3f2504e0-4f89-11d3-9a0c-0305e82c3301',
  slug: 'rate-cut-2026',
  title: '기준금리 인하?',
  category: { slug: 'economy', nameKo: '경제' },
  representativeTheme: null,
  series: null,
  imageUrl: null,
  status: 'closed',
  judgementDelayed: false,
  disputeUnderReview: false,
  lastPrice: 63,
  lastFillAt: '2026-09-07T00:00:00.000Z',
  volumeCoin: '130000',
  tradeCount: 11,
  traderCount: 5,
  statsRevision: '11',
  closeAt: '2026-10-01T00:00:00.000Z',
  openAt: '2026-09-01T00:00:00.000Z',
  scheduledOpenAt: '2026-08-31T00:00:00.000Z',
  resolvedResult: null,
  judgementVersion: null,
  disputeDeadline: null,
  disputeOpen: false,
  statusEventId: '3',
  createdAt: '2026-08-30T00:00:00.000Z',
};

const draw = (market: MarketSummary) =>
  renderWithQueries(<MarketCard market={market} data-testid="card" />);

describe('MarketCardView (#468)', () => {
  it('renders fixed asks and a countdown without queries, account, clock or links', () => {
    const html = renderToStaticMarkup(
      <ChakraProvider value={system}>
        <MarketCardView
          market={{ ...CLOSED, status: 'open', bestAsks: { yes: 61, no: null } }}
          iconSlug="economy"
          clock={Date.parse(CLOSED.openAt!)}
          formatDateTime={formatKst}
          countdown="남은 시간 1일"
          showQuotes
        />
      </ChakraProvider>,
    );
    expect(html).toContain('남은 시간 1일');
    expect(html).toContain('YES 매수 61 Coin');
    expect(html).toContain('NO 호가 없음');
    for (const tag of ['a', 'button', 'input']) expect(byTagName(html, tag)).toHaveLength(0);
  });
});

describe('MarketCard watch privacy (#454)', () => {
  it('keeps the first paint identical even with private state, with no star in admin previews', () => {
    const html = renderWithQueries(<MarketCard market={CLOSED} data-testid="card" />, [
      [ME_QUERY_KEY, { id: 'private-account' }],
      [cardWatchKey(CLOSED.id, 'private-account'), { watched: true }],
    ]);
    expect(html).toBe(draw(CLOSED));
    expect(byTestId(html, 'market-card-watch-pending')).toBeDefined();
    expect(html).not.toContain('private-account');
    expect(html).not.toContain('aria-pressed');
    expect(renderWithQueries(<MarketCard market={CLOSED} interactive={false} />)).not.toContain(
      'market-card-watch',
    );
  });
});

describe('representative theme (#445)', () => {
  const theme = { id: '8a2017ab-1106-44a4-ac8e-69bd0183f251', slug: 'rates', name: '금리' };
  const market = { ...CLOSED, representativeTheme: theme };

  it('keeps the category, theme and question as three independent links in reading order', () => {
    const html = draw(market);
    const links = byTagName(html, 'a');
    expect(links.map(({ attributes }) => attributes.href)).toEqual([
      '/?category=economy',
      '/themes/rates',
      '/markets/rate-cut-2026',
    ]);
    expect(links.map(({ text }) => text)).toEqual([
      market.category.nameKo,
      theme.name,
      market.title,
    ]);
    expect(links[1]?.attributes['aria-label']).toBe(
      `${copy.marketRepresentativeTheme} ${theme.name}`,
    );
    expect(byTestId(draw(CLOSED), 'market-card-representative-theme')).toBeUndefined();
  });

  it('keeps the preview free of links, including its theme', () => {
    const html = renderWithQueries(<MarketCard market={market} interactive={false} />);
    expect(html).toContain(theme.name);
    expect(byTagName(html, 'a')).toEqual([]);
  });

  it('keeps the full series name and links only to its theme anchor, with or without a representative (#447)', () => {
    const series = {
      id: 'a499670e-bf8e-49e2-864f-e79bcc5885b6',
      name: '월간경제지표'.repeat(16),
      themeSlug: 'monthly-economy',
    };
    for (const base of [market, CLOSED]) {
      const html = draw({ ...base, series });
      expect(byTagName(html, 'a').map(({ attributes }) => attributes.href)).toEqual([
        '/?category=economy',
        `/themes/monthly-economy#series-${series.id}`,
        '/markets/rate-cut-2026',
      ]);
      expect(byTestId(html, 'market-card-series')).toMatchObject({
        text: series.name,
        attributes: { title: series.name, 'aria-label': `시리즈 ${series.name}` },
      });
      expect(byTestId(html, 'market-card-representative-theme')).toBeUndefined();
    }
    const preview = renderWithQueries(
      <MarketCard market={{ ...market, series }} interactive={false} />,
    );
    expect(preview).toContain(series.name);
    expect(byTagName(preview, 'a')).toEqual([]);
  });
});

/**
 * The card's status badge (ADR-0093 decision 1 #173 item 11; #22, ADR-0098): every list draws a
 * market through this card — home, search, related markets, a theme, 관심 — so a closed market past
 * its scheduled judgement reads '판정 지연' in all of them, from the flag the API computed.
 */
describe('MarketCard status badge', () => {
  it("reads '판정 지연' for a closed market past its scheduled judgement, '거래 마감' before it", () => {
    const delayed = draw({ ...CLOSED, judgementDelayed: true });
    expect(delayed).toContain(copy.marketStatusJudgementDelayed);
    expect(delayed).not.toContain(copy.marketStatusClosed);
    const closed = draw(CLOSED);
    expect(closed).toContain(copy.marketStatusClosed);
    expect(closed).not.toContain(copy.marketStatusJudgementDelayed);
  });
});

/** An open market that has traded: its last fill a NO at 37, so the price reads YES 63 (#121). */
const TRADED: MarketSummary = {
  ...CLOSED,
  status: 'open',
  closeAt: '2026-12-01T00:00:00.000Z',
  statusEventId: '2',
};
/** The instant a server render measures the countdown against. */
const NOW = Date.parse('2026-11-16T00:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();

const text = (html: string, testId: string) => byTestId(html, testId)?.text;

describe('MarketCard labels (#455)', () => {
  const closeAt = new Date(NOW + 24 * 60 * 60 * 1000).toISOString();
  const market = {
    ...TRADED,
    openAt: NOW_ISO,
    closeAt,
    operatorRecommendation: { expiresAt: closeAt, slot: 2 },
  };

  it('writes the three labels once in order, keeping the countdown and card metadata', () => {
    const html = renderWithQueries(<MarketCard market={market} now={NOW} />);
    const row = text(html, 'market-card-labels');
    expect(row).toBe('운영 추천신규마감 임박');
    expect(text(html, 'market-card-label-recommendation')).toBe('운영 추천');
    expect(text(html, 'market-card-label-new')).toBe('신규');
    expect(text(html, 'market-card-label-closing')).toBe('마감 임박');
    expect(html.match(/마감 임박/g)).toHaveLength(1);
    expect(text(html, 'market-countdown')).toBe(
      `${copy.marketCloseAt} ${formatRemaining(closeAt, NOW)}`,
    );
    expect(text(html, 'market-card-traders')).toBe(`${copy.marketTraders} 5`);
    expect(text(html, 'market-card-last-fill')).toContain(formatKst(market.lastFillAt!));
    expect(html).toContain(market.category.nameKo);
    expect(html).not.toContain('인기');
    // The detail keeps its own closing-soon badge.
    expect(renderWithQueries(<CountdownBadge market={market} now={NOW} />)).toContain(
      copy.marketClosingSoon,
    );
  });

  it('has no relative labels before the first clock, on pause, or at close', () => {
    const paused = renderWithQueries(
      <MarketCard market={{ ...market, status: 'paused' }} now={NOW} />,
    );
    const closed = renderWithQueries(<MarketCard market={market} now={Date.parse(closeAt)} />);
    for (const html of [draw(market), paused, closed]) {
      expect(byTestId(html, 'market-card-labels')).toBeUndefined();
      expect(html).not.toContain(copy.marketClosingSoon);
    }
    expect(paused).toContain(copy.marketStatusPaused);
    expect(closed).toContain(copy.marketClosed);
  });
});

describe('MarketCard buy links (#453)', () => {
  const market = { ...TRADED, bestAsks: { yes: 65, no: 39 } };

  it('keeps the last fill and time separate from both actual buy prices', () => {
    const html = draw(market);
    expect(text(html, 'market-card-probability')).toBe('63 Coin');
    expect(text(html, 'market-card-probability-no')).toBe('37 Coin');
    expect(text(html, 'market-card-last-fill')).toBe(
      `${copy.marketLastFillAt} ${formatKst(market.lastFillAt!)}`,
    );
    expect(byTagName(html, 'a').map((a) => a.attributes.href)).toEqual([
      '/?category=economy',
      '/markets/rate-cut-2026',
      '/markets/rate-cut-2026?contract=YES&side=buy&kind=gtc&price=65',
      '/markets/rate-cut-2026?contract=NO&side=buy&kind=gtc&price=39',
    ]);
    expect(text(html, 'market-card-buy-yes')).toBe('YES 매수 65 Coin');
    expect(text(html, 'market-card-buy-no')).toBe('NO 매수 39 Coin');
    expect(html).not.toContain('구매');
    expect(byTagName(html, 'button')).toEqual([]);
    expect(byTagName(html, 'form')).toEqual([]);
    for (const key of ['yes', 'no']) {
      const refs = byTestId(html, `market-card-buy-${key}`)?.attributes['aria-describedby']?.split(
        ' ',
      );
      expect(refs?.map((id) => byId(html, id)?.text)).toEqual([
        market.title,
        copy.marketCardBuyHint,
      ]);
    }
  });

  it('leaves an empty side unpriced before the first fill and after an ask disappears', () => {
    const html = draw({
      ...market,
      lastPrice: null,
      lastFillAt: null,
      bestAsks: { yes: null, no: 41 },
    });
    expect(text(html, 'market-card-no-fills')).toBe(copy.noFills);
    expect(text(html, 'market-card-last-fill')).toBeUndefined();
    expect(byTestId(html, 'market-card-buy-yes')).toMatchObject({
      text: 'YES 호가 없음',
      attributes: { href: '/markets/rate-cut-2026?contract=YES&side=buy&kind=gtc' },
    });
    expect(text(html, 'market-card-buy-no')).toBe('NO 매수 41 Coin');
    const empty = draw({ ...market, bestAsks: { yes: null, no: null } });
    expect(text(empty, 'market-card-buy-yes')).toBe('YES 호가 없음');
    expect(text(empty, 'market-card-buy-no')).toBe('NO 호가 없음');
    expect(empty).not.toContain('price=');
  });

  it('never links to orders in previews, omitted books, inactive markets or past the close', () => {
    for (const html of [
      draw(TRADED),
      draw({ ...market, status: 'paused' }),
      draw({ ...market, status: 'closed' }),
      draw({ ...market, status: 'scheduled' }),
      renderWithQueries(<MarketCard market={market} now={Date.parse(market.closeAt)} />),
      renderWithQueries(<MarketCard market={market} interactive={false} />),
    ]) {
      expect(html).not.toContain('market-card-buy-');
      expect(html).not.toContain('side=buy');
    }
    expect(
      byTagName(renderWithQueries(<MarketCard market={market} interactive={false} />), 'a'),
    ).toEqual([]);
  });
});

/**
 * The card's items (#61, ADR-0136; ADR-0135 decision 1 items 1·2·4·5·20, decision 2 A1–A3, 결과
 * 4). A static render is the first paint: the countdown reads the `now` given, and every absolute
 * time is KST, unmarked, until the viewer's zone has settled (ADR-0063).
 */
describe('MarketCard items (#61)', () => {
  it('shows the readings but no order links when the server omits bestAsks', () => {
    const html = draw(TRADED);
    // The question, its category, and the close line (items 1·2·5).
    expect(html).toContain(TRADED.title);
    expect(html).toContain(TRADED.category.nameKo);
    expect(text(html, 'market-countdown')?.startsWith(copy.marketCloseAt)).toBe(true);
    expect(byTestId(html, 'market-card-probability')?.text).toBe('63 Coin');
    expect(byTestId(html, 'market-card-probability-no')?.text).toBe('37 Coin');
    expect(html).toContain(`aria-label="${copy.yes} 63 Coin"`);
    expect(html).toContain(`aria-label="${copy.no} 37 Coin"`);
    expect(text(html, 'market-card-last-fill')).toBe(
      `${copy.marketLastFillAt} ${formatKst(TRADED.lastFillAt ?? '')}`,
    );
    expect(text(html, 'market-card-traders')).toBe(`${copy.marketTraders} 5`);
    expect(html).not.toContain(copy.noFills);
    // A traded card still draws no payout multiple and no 거래량 (ADR-0061 decision 1, item 4).
    expect(html).not.toMatch(/\d\.\d{2}x/);
    expect(html).not.toContain(copy.marketVolume);
    // A missing book is distinct from one with no quotes.
    expect(byTagName(html, 'button')).toHaveLength(0);
    expect(byTagName(html, 'a')).toHaveLength(2);
  });

  it("reads 체결 없음 before the first fill, never 50 Coin, and leaves the time's slot empty", () => {
    const html = draw({ ...TRADED, lastPrice: null, lastFillAt: null, traderCount: 0 });
    expect(text(html, 'market-card-no-fills')).toBe(copy.noFills);
    expect(html).not.toContain('50 Coin');
    expect(byTestId(html, 'market-card-last-fill')).toBeUndefined();
    expect(text(html, 'market-card-traders')).toBe(`${copy.marketTraders} 0`);
  });

  it('keeps an ended card as it was, with no result on it (ADR-0135 A2)', () => {
    for (const resolvedResult of ['YES', 'VOID'] as const) {
      const html = draw({ ...CLOSED, status: 'settled', resolvedResult, statusEventId: '9' });
      expect(byTestId(html, 'market-card-probability')?.text, resolvedResult).toBe('63 Coin');
      expect(text(html, 'market-card-last-fill'), resolvedResult).toBe(
        `${copy.marketLastFillAt} ${formatKst(CLOSED.lastFillAt ?? '')}`,
      );
      expect(html, resolvedResult).toContain(copy.marketStatusSettled);
      expect(text(html, 'market-countdown'), resolvedResult).toBe(copy.marketClosed);
      // '무효' is a result label (ADR-0095 decision 7), and no result line is drawn either.
      expect(html, resolvedResult).not.toContain(copy.marketResultVoid);
      expect(html, resolvedResult).not.toContain(copy.marketResolvedResult);
    }
  });

  it('puts the scheduled open before the countdown on a 개장 예정 card (A3)', () => {
    const scheduled: MarketSummary = {
      ...TRADED,
      status: 'scheduled',
      openAt: null,
      scheduledOpenAt: '2026-11-20T00:00:00.000Z',
      closeAt: '2026-12-01T00:00:00.000Z',
      lastPrice: null,
      lastFillAt: null,
      traderCount: 0,
    };
    const html = renderWithQueries(<MarketCard market={scheduled} now={NOW} />);
    expect(html).toContain(copy.marketStatusScheduled);
    expect(text(html, 'market-card-opens-at')).toBe(
      `${copy.marketScheduledOpenAt} ${formatKst('2026-11-20T00:00:00.000Z')}`,
    );
    expect(text(html, 'market-countdown')).toBe(
      `${copy.marketCloseAt} ${formatRemaining(scheduled.closeAt, NOW)}`,
    );
    // One line: the time first, then the countdown.
    expect(html.indexOf('market-card-opens-at')).toBeLessThan(html.indexOf('market-countdown'));
    // Each piece leads with its own hidden '·' (the one starting a line is clipped, so a folded
    // line never starts or ends on a dot), and no reader hears one.
    expect(html.match(/aria-hidden="true"[^>]*>·</g)).toHaveLength(2);
    expect(html.match(/>·</g)).toHaveLength(2);

    // Past its scheduled time and its close, not opened (a close passed): the status decides.
    const late = renderWithQueries(
      <MarketCard
        market={{
          ...scheduled,
          scheduledOpenAt: '2026-11-01T00:00:00.000Z',
          closeAt: '2026-11-10T00:00:00.000Z',
        }}
        now={NOW}
      />,
    );
    expect(text(late, 'market-card-opens-at')).toBe(
      `${copy.marketScheduledOpenAt} ${formatKst('2026-11-01T00:00:00.000Z')}`,
    );
    expect(text(late, 'market-countdown')).toBe(copy.marketClosed);

    // A market made before #22 has no scheduled open: the countdown alone, nothing made up.
    const undated = renderWithQueries(
      <MarketCard market={{ ...scheduled, scheduledOpenAt: null }} now={NOW} />,
    );
    expect(byTestId(undated, 'market-card-opens-at')).toBeUndefined();
    // The countdown's own '·' alone, hidden and clipped as the line's first piece.
    expect(undated.match(/>·</g)).toHaveLength(1);
    expect(undated.match(/aria-hidden="true"[^>]*>·</g)).toHaveLength(1);
    expect(text(undated, 'market-countdown')).toBe(
      `${copy.marketCloseAt} ${formatRemaining(scheduled.closeAt, NOW)}`,
    );
    // Not in any other status, though the summary carries it in every one.
    const trading = draw({ ...TRADED, scheduledOpenAt: '2026-09-01T00:00:00.000Z' });
    expect(byTestId(trading, 'market-card-opens-at')).toBeUndefined();

    // The countdown sits in the same place whether the 예정 개장 piece is there or not — the
    // same wrapper and separator just before it — so a 개장 예정 card that opens under the
    // visitor keeps its CountdownBadge (and its server-clock anchor) instead of mounting anew.
    const lead = (html: string) => {
      const at = html.indexOf('data-testid="market-countdown"');
      // The countdown's '·', the separator span holding it, and the piece's span around both.
      const separator = html.lastIndexOf('<span', html.lastIndexOf('>·<', at));
      return html.slice(html.lastIndexOf('<span', separator - 1), at);
    };
    const opened = renderWithQueries(
      <MarketCard market={{ ...scheduled, status: 'open', openAt: NOW_ISO }} now={NOW} />,
    );
    expect(byTestId(html, 'market-card-close-line')).toBeDefined();
    expect(byTestId(opened, 'market-card-close-line')).toBeDefined();
    expect(lead(opened)).toBe(lead(html));
  });

  it('leaves the close line empty for a market cancelled before it opened (결과 4)', () => {
    const before = draw({ ...TRADED, status: 'cancelled', openAt: null, statusEventId: '9' });
    expect(before).toContain(copy.marketStatusCancelled);
    expect(before).not.toContain(copy.marketClosed);
    expect(byTestId(before, 'market-countdown')).toBeUndefined();
    // Cancelled after its open (#20): 마감됨 under the badge, as ever.
    const after = draw({ ...TRADED, status: 'cancelled', statusEventId: '9' });
    expect(text(after, 'market-countdown')).toBe(copy.marketClosed);
  });

  it('shows a paused card its badge and the time left', () => {
    const html = renderWithQueries(
      <MarketCard market={{ ...TRADED, status: 'paused', statusEventId: '3' }} now={NOW} />,
    );
    expect(html).toContain(copy.marketStatusPaused);
    expect(text(html, 'market-countdown')).toBe(
      `${copy.marketCloseAt} ${formatRemaining(TRADED.closeAt, NOW)}`,
    );
  });

  it("writes the times in the viewer's zone once settled, marked, on one line (ADR-0063)", () => {
    const html = renderWithQueries(
      <TimeZoneScope zone="America/New_York" settled>
        <MarketCard market={TRADED} now={NOW} />
      </TimeZoneScope>,
    );
    const line = text(html, 'market-card-last-fill') ?? '';
    expect(line.startsWith(`${copy.marketLastFillAt} `)).toBe(true);
    expect(line).toContain(' (GMT-');
    // No 판정 기준 시간대 line on a card (owner answer 2026-11-16, ADR-0136).
    expect(html).not.toContain(copy.rulesJudgementZoneLine);
  });
});

/**
 * The glyph (#61, ADR-0136; ADR-0135 결과 4): a leaf an admin added under a seeded parent draws
 * the parent's once the public category list is held. Drawn without links (`interactive={false}`)
 * so the category's slug reaches the HTML through the glyph alone.
 */
describe('MarketCard glyph (#61)', () => {
  const categories: Category[] = [
    { id: 1, slug: 'economy', nameKo: '경제', sortOrder: 10, parentId: null },
    { id: 13, slug: 'bonds', nameKo: '채권', sortOrder: 30, parentId: 1 },
  ];
  const cardIn = (slug: string, held?: Category[]) =>
    renderWithQueries(
      <MarketCard
        market={{ ...TRADED, category: { slug, nameKo: '채권' } }}
        interactive={false}
        data-testid="card"
      />,
      held === undefined ? [] : [[CATEGORIES_QUERY_KEY, held]],
    );

  it("draws an admin's leaf under a seeded parent with the parent's glyph", () => {
    const seeded = cardIn('economy');
    const neutral = cardIn('no-such-category');
    expect(seeded).not.toBe(neutral);
    expect(cardIn('bonds', categories)).toBe(seeded);
    // Before the list has come, the neutral glyph.
    expect(cardIn('bonds')).toBe(neutral);
  });
});
