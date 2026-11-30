import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type AdminMarketNewsItem, api } from '@/lib/api';
import { isPrivateQueryKey } from '@/lib/market-keys';
import { marketNewsKey } from '@/lib/market-news';
import { adminMarketKey, adminMarketNewsKey, applyMarketNews } from './use-admin-markets';
import { ADMIN_MARKET_WORK_KEY } from './use-admin-market-work';
import { marketNewsQueryOptions } from './use-market-news';

/**
 * 관련 소식 (#82, ADR-0184): the public read's key and route, the admin list's private key, and what
 * an admin's news write puts on screen and marks — through a real QueryClient; nothing renders.
 */

const ID = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
const OTHER_ID = '9c858901-8a57-4791-81fe-4c455b099bc9';

const ok = (data: unknown) => ({
  data: { data },
  response: new Response(null, { status: 200 }),
});

afterEach(() => {
  vi.restoreAllMocks();
});

const added: AdminMarketNewsItem = {
  id: 'a1b2c3d4-0000-4000-8000-000000000001',
  title: '가상 경제신문의 소식',
  sourceName: '예시 통신',
  sourceUrl: 'https://example.com/news/1',
  publishedAt: '2026-11-21T03:00:00.000Z',
  createdBy: { id: 'admin-1', nickname: '운영자' },
  createdAt: '2026-11-21T04:00:00.000Z',
  editedAt: null,
};

describe('the public 관련 소식 read', () => {
  it('keys the list on the lower-cased id and asks `GET /markets/:id/news`', async () => {
    const options = marketNewsQueryOptions(ID.toUpperCase());
    expect(options.queryKey).toEqual(marketNewsKey(ID));
    const spy = vi.spyOn(api, 'GET').mockResolvedValue(ok([]) as never);
    await expect(options.queryFn()).resolves.toEqual([]);
    expect(spy.mock.calls).toEqual([
      ['/api/v1/markets/{id}/news', { params: { path: { id: ID } } }],
    ]);
  });

  it('keeps the admin’s list, with who added each item, under the private root', () => {
    expect(adminMarketNewsKey(ID.toUpperCase())).toEqual(['admin', 'market-news', ID]);
    expect(isPrivateQueryKey(adminMarketNewsKey(ID))).toBe(true);
    expect(isPrivateQueryKey(marketNewsKey(ID))).toBe(false);
  });
});

describe('applyMarketNews', () => {
  it('puts the list the write answered on screen and marks the public list and the work history', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    for (const key of [
      adminMarketNewsKey(ID),
      marketNewsKey(ID),
      marketNewsKey(OTHER_ID),
      [...ADMIN_MARKET_WORK_KEY, ID],
      adminMarketKey(ID),
    ]) {
      queryClient.setQueryData(key, { held: true });
    }
    const invalidated = (key: readonly unknown[]) =>
      queryClient.getQueryState(key)?.isInvalidated === true;

    await applyMarketNews(queryClient, ID, [added]);
    expect(queryClient.getQueryData(adminMarketNewsKey(ID))).toEqual([added]);
    expect(invalidated(adminMarketNewsKey(ID))).toBe(false);
    expect(invalidated(marketNewsKey(ID))).toBe(true);
    expect(invalidated([...ADMIN_MARKET_WORK_KEY, ID])).toBe(true);
    // Another market's list and the market itself: a news item changes neither (AC 5).
    expect(invalidated(marketNewsKey(OTHER_ID))).toBe(false);
    expect(invalidated(adminMarketKey(ID))).toBe(false);
    // Marked, never written: the public entry keeps what it held until it asks again.
    expect(queryClient.getQueryData(marketNewsKey(ID))).toEqual({ held: true });
  });
});
