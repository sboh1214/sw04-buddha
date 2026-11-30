import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { type MarketNewsItem } from './api';
import { dehydratePublic, isPrivateQueryKey } from './market-keys';
import { MARKET_NEWS_KEY, marketNewsKey, prefetchMarketNews } from './market-news';

/**
 * 관련 소식 (#82, ADR-0184 I-17): the public list's key and the server page's read of it. Public
 * (ADR-0061 decision 1, item 18), so it rides the dehydrated state into every visitor's HTML.
 */

const ID = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';

const row: MarketNewsItem = {
  id: 'a1b2c3d4-0000-4000-8000-000000000001',
  title: '가상 경제신문의 소식',
  sourceName: '예시 통신',
  sourceUrl: 'https://example.com/news/1',
  publishedAt: '2026-11-21T03:00:00.000Z',
};

describe('the 관련 소식 key', () => {
  it('is public and on the lower-cased id', () => {
    expect(marketNewsKey(ID.toUpperCase())).toEqual(['market-news', ID]);
    expect(marketNewsKey(ID).slice(0, MARKET_NEWS_KEY.length)).toEqual([...MARKET_NEWS_KEY]);
    expect(isPrivateQueryKey(marketNewsKey(ID))).toBe(false);
  });
});

describe('prefetchMarketNews', () => {
  it('seeds the list the server read, which the public dehydration carries', async () => {
    const queryClient = new QueryClient();
    await prefetchMarketNews(queryClient, ID.toUpperCase(), (id) => {
      expect(id).toBe(ID.toUpperCase());
      return Promise.resolve([row]);
    });
    expect(queryClient.getQueryData(marketNewsKey(ID))).toEqual([row]);
    const keys = dehydratePublic(queryClient).queries.map((query) => query.queryKey);
    expect(keys).toEqual([marketNewsKey(ID)]);
  });

  it('tries once and leaves a failure to the browser: nothing is dehydrated', async () => {
    const queryClient = new QueryClient();
    let reads = 0;
    await prefetchMarketNews(queryClient, ID, () => {
      reads += 1;
      return Promise.reject(new Error('503'));
    });
    expect(reads).toBe(1);
    expect(queryClient.getQueryData(marketNewsKey(ID))).toBeUndefined();
    expect(dehydratePublic(queryClient).queries).toEqual([]);
    expect(queryClient.getQueryState(marketNewsKey(ID))?.status).toBe('error');
  });
});
