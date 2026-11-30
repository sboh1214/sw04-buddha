import type { QueryClient } from '@tanstack/react-query';
import type { MarketNewsItem } from './api';

/**
 * 관련 소식 (#82, ADR-0184; owner answers 82-1…82-10): the public list a market's detail draws
 * under its fixed 82-8 line — every item an operator entered for the market, newest publish time
 * first, each its title, source name, source address and publish time only (`GET
 * /markets/:id/news`). Directive-free, so the server page can prefetch through it.
 *
 * The root is public: it is not in PRIVATE_QUERY_ROOTS (market-keys.ts), so the page's dehydrated
 * state carries it and every visitor's HTML holds the same list (ADR-0061 decision 1, item 18).
 * The admin's list, with who added each item and when, is under the private `['admin']` root
 * (hooks/use-admin-markets.ts `adminMarketNewsKey`). No socket event moves it (82-9): an admin
 * write marks this key in that admin's tab, and another reader sees the change on the next read.
 */
export const MARKET_NEWS_KEY = ['market-news'] as const;

/** One market's list, on the canonical lower-cased uuid like every market key. */
export const marketNewsKey = (marketId: string) =>
  [...MARKET_NEWS_KEY, marketId.toLowerCase()] as const;

/**
 * The detail's list, read by the server page beside the row (ADR-0184 I-17): a section beside
 * the page's own content, so one attempt on the server (`retry: false`, as the themes' links) and
 * the browser reads it when that failed — the section then shows its own failure.
 */
export function prefetchMarketNews(
  queryClient: QueryClient,
  marketId: string,
  read: (marketId: string) => Promise<MarketNewsItem[]>,
): Promise<void> {
  return queryClient.prefetchQuery({
    queryKey: marketNewsKey(marketId),
    queryFn: () => read(marketId),
    retry: false,
  });
}
