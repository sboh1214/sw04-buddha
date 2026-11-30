'use client';

import { useQuery } from '@tanstack/react-query';
import { type MarketNewsItem, api, unwrap } from '@/lib/api';
import { marketNewsKey } from '@/lib/market-news';

/**
 * 관련 소식 (#82, ADR-0184) in public: one market's list (`GET /markets/:id/news`), every item,
 * newest publish time first. The detail's server render has read it (`prefetchMarketNews`), so a
 * mount reads nothing while that read is fresh (the app's `staleTime`, ADR-0138); a failed server
 * read is this query's first fetch.
 */
export function marketNewsQueryOptions(marketId: string) {
  const id = marketId.toLowerCase();
  return {
    queryKey: marketNewsKey(id),
    queryFn: async (): Promise<MarketNewsItem[]> =>
      unwrap(await api.GET('/api/v1/markets/{id}/news', { params: { path: { id } } })).data,
  };
}

export function useMarketNews(marketId: string) {
  return useQuery(marketNewsQueryOptions(marketId));
}
