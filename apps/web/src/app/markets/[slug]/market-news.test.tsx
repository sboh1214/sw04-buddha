import { readFileSync } from 'node:fs';
import { findExcludedText } from '@buddha/shared';
import type { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { type MarketNewsItem } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { marketNewsKey } from '@/lib/market-news';
import { byTagName, byTestId, renderWithQueries, testIdsStartingWith } from '@/test/render';
import { MarketNews } from './market-news';

/**
 * 관련 소식 (#82, ADR-0184; owner answers 82-4, 82-5, 82-8) as the detail draws it: the card and its
 * `h2`, 82-8's line verbatim in every state of the list, the rows in the API's order — each its
 * title (the original's link, in a new tab, with the rule source's look and `nofollow`), source
 * name and publish time — and nothing else: no operator, entry time, price or YES/NO. The server's
 * first paint, as the page seeds it (`prefetchMarketNews`); e2e market-news.spec.ts drives it.
 */

const MARKET_ID = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';

const item = (n: number, fields: Partial<MarketNewsItem> = {}): MarketNewsItem => ({
  id: `a1b2c3d4-0000-4000-8000-00000000000${String(n)}`,
  title: `가상 경제신문의 소식 ${String(n)}`,
  sourceName: '예시 통신',
  sourceUrl: `https://example.com/news/${String(n)}`,
  publishedAt: `2026-11-2${String(n)}T03:00:00.000Z`,
  ...fields,
});

/** The section as the server seeded it, with `rows` (or nothing: pending), `prepare` over it. */
const drawn = (rows?: MarketNewsItem[], prepare?: (queryClient: QueryClient) => void) =>
  renderWithQueries(
    <MarketNews marketId={MARKET_ID} />,
    rows === undefined ? [] : [[marketNewsKey(MARKET_ID), rows]],
    prepare,
  );

/** A first read that failed, nothing held (no retry on mount, so it stays failed). */
const failedFirstRead = (queryClient: QueryClient) => {
  const queryKey = marketNewsKey(MARKET_ID);
  queryClient.setQueryDefaults(queryKey, { retryOnMount: false });
  queryClient
    .getQueryCache()
    .build(queryClient, { queryKey })
    .setState({ status: 'error', error: new Error('503'), fetchStatus: 'idle' });
};

/** A read again that failed over the rows held. */
const failedRefresh = (queryClient: QueryClient) => {
  queryClient
    .getQueryCache()
    .find({ queryKey: marketNewsKey(MARKET_ID), exact: true })
    ?.setState({ status: 'error', error: new Error('503') });
};

describe('MarketNews (#82, ADR-0184)', () => {
  it('is a card titled 관련 소식 (h2), with 82-8’s line under the heading in every state', () => {
    const states = {
      pending: drawn(),
      failed: drawn(undefined, failedFirstRead),
      empty: drawn([]),
      rows: drawn([item(1)]),
      stale: drawn([item(1)], failedRefresh),
    };
    for (const [state, html] of Object.entries(states)) {
      expect(byTestId(html, 'market-news'), state).toBeDefined();
      expect(
        byTagName(html, 'h2').map((heading) => heading.text),
        state,
      ).toEqual([copy.marketNewsHeading]);
      expect(byTestId(html, 'market-news-notice')?.text, state).toBe(copy.marketNewsNotice);
    }
    // The ladder's own rung in each.
    expect(byTestId(states.pending, 'market-news-loading')).toBeDefined();
    expect(byTestId(states.failed, 'market-news-failed')?.text).toContain(copy.errUnknown);
    expect(byTestId(states.failed, 'market-news-failed')?.text).toContain(copy.retry);
    expect(byTestId(states.empty, 'market-news-empty')?.text).toBe(copy.marketNewsEmpty);
    expect(byTestId(states.rows, 'market-news-list')).toBeDefined();
    expect(byTestId(states.rows, 'market-news-stale')).toBeUndefined();
    // A refresh that failed keeps the rows under its notice, with 다시 시도.
    expect(byTestId(states.stale, 'market-news-stale')?.text).toContain(copy.marketRefreshFailed);
    expect(byTestId(states.stale, `market-news-item-${item(1).id}`)).toBeDefined();
    expect(byTestId(states.stale, 'market-news-empty')).toBeUndefined();
  });

  it('is 82-8’s example sentence word for word', () => {
    expect(copy.marketNewsNotice).toBe(
      '소식은 참고용이며, 시장가격의 움직임이나 결과의 원인을 뜻하지 않습니다. 판정은 규칙의 출처로 합니다.',
    );
  });

  it('lists the rows in the API’s order, never sorting them again', () => {
    // Out of publish-time order on purpose: the API's order is the order on screen.
    const rows = [item(2), item(3), item(1)];
    const html = drawn(rows);
    expect(
      testIdsStartingWith(html, 'market-news-item-').filter((id) => !id.endsWith('-viewer-zone')),
    ).toEqual(rows.map((row) => `market-news-item-${row.id}`));
    expect(byTagName(html, 'li')).toHaveLength(3);
    expect(byTagName(html, 'ul')).toHaveLength(1);
  });

  it('links the title to the original in a new tab, the rule source’s look and rel with nofollow', () => {
    const row = item(1);
    const html = drawn([row]);
    const title = byTestId(html, `market-news-title-${row.id}`);
    expect(title?.text).toBe(row.title);
    expect(title?.attributes.href).toBe(row.sourceUrl);
    expect(title?.attributes.target).toBe('_blank');
    expect(title?.attributes.rel).toBe('noopener noreferrer nofollow');
    // An <a>, underlined in the brand colour (RuleSourceLink's props): Chakra's plain variant is
    // gray and underlines on hover only.
    expect(html).toMatch(new RegExp(`<a [^>]*data-testid="market-news-title-${row.id}"[^>]*>`));
    const source = readFileSync(new URL('./market-news.tsx', import.meta.url), 'utf8');
    for (const prop of [
      'target="_blank"',
      'rel="noopener noreferrer nofollow"',
      'colorPalette="brand"',
      'color="colorPalette.fg"',
      'textDecoration="underline"',
    ]) {
      expect(source, prop).toContain(prop);
    }
  });

  it('draws an address that is not http(s) as the title alone, with no link', () => {
    const row = item(1, { sourceUrl: 'javascript:alert(1)' });
    const html = drawn([row]);
    const title = byTestId(html, `market-news-title-${row.id}`);
    expect(title?.text).toBe(row.title);
    expect(title?.attributes.href).toBeUndefined();
    expect(html).not.toContain('javascript:');
    expect(byTagName(html, 'a')).toEqual([]);
  });

  it('says the source name and the publish time, in KST in the server’s render (ADR-0063)', () => {
    const row = item(1);
    const html = drawn([row]);
    expect(byTestId(html, `market-news-source-${row.id}`)?.text).toBe(row.sourceName);
    expect(byTestId(html, `market-news-time-${row.id}-viewer-zone`)?.text).toBe(
      formatKst(row.publishedAt),
    );
    // No judgement-zone line: that is the rules' alone.
    expect(html).not.toContain('-judgement-zone');
  });

  it('draws only the title, the source name and the time: no operator, entry time, price or YES/NO', () => {
    const row = item(1);
    const html = drawn([row]);
    const text = byTestId(html, `market-news-item-${row.id}`)?.text ?? '';
    expect(text).toBe(`${row.title}${row.sourceName} · ${formatKst(row.publishedAt)}`);
    for (const word of ['%', 'Coin', 'YES', 'NO', copy.postAuthorFormer, '등록', '고침']) {
      expect(text, word).not.toContain(word);
    }
    // The section's own words hold no D21/D22 word and no probability or scoring word.
    const words = byTestId(html, 'market-news')?.text ?? '';
    expect(
      findExcludedText(words, {
        features: ['gambling', 'prediction-word', 'probability-input', 'scoring'],
      }),
    ).toEqual([]);
  });
});
