import { MARKET_IDS_MAX } from '@buddha/shared';
import { MutationObserver, QueryObserver, isCancelledError } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { updateWatchOptions } from '@/hooks/use-watchlist';
import { ApiError, api, type WatchState } from './api';
import { cardWatchQueryOptions } from './card-watch';
import { cardWatchKey, dehydratePublic, watchStateKey, watchlistPagesKey } from './market-keys';
import { getQueryClient, readRefusal } from './query-client';

const id = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
const other = '3f2504e0-4f89-11d3-9a0c-0305e82c3302';
const key = cardWatchKey(id, 'a');
const detail = watchStateKey(id, 'a');
const press = { marketId: id, watched: true, expectedAccountId: 'a' };
const watched = { watched: true, priceAlert: false, priceAlertRule: null };
const answer = (...items: { marketId: string; watched: boolean }[]) =>
  ({ data: { data: { items } }, response: new Response() }) as never;
const options = (market: string, account = 'a') => cardWatchQueryOptions(market, account, vi.fn());

afterEach(() => {
  vi.restoreAllMocks();
});

describe('card watch batches (#454)', () => {
  it('shares each id across lists, isolates accounts and hides omitted markets', async () => {
    const client = getQueryClient();
    const read = vi
      .spyOn(api, 'GET')
      .mockResolvedValueOnce(answer({ marketId: id, watched: true }))
      .mockResolvedValueOnce(answer({ marketId: id, watched: false }));
    const states = await Promise.all([
      client.fetchQuery(options(id)),
      client.fetchQuery(options(id.toUpperCase())),
      client.fetchQuery(options(other)),
      client.fetchQuery(options(id, 'b')),
    ]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledWith('/api/v1/me/watchlist/states', {
      params: { query: { ids: [id, other], expectedAccountId: 'a' } },
    });
    expect(read).toHaveBeenCalledWith('/api/v1/me/watchlist/states', {
      params: { query: { ids: [id], expectedAccountId: 'b' } },
    });
    expect(states).toEqual([{ watched: true }, { watched: true }, null, { watched: false }]);
    expect(client.getQueryState(detail)).toBeUndefined();
    expect(dehydratePublic(client).queries).toEqual([]);
    client.clear();
  });

  it('splits a long page at the shared request limit and drops cancelled reads', async () => {
    const client = getQueryClient();
    const read = vi.spyOn(api, 'GET').mockResolvedValue(answer());
    const ids = Array.from(
      { length: MARKET_IDS_MAX + 1 },
      (_, i) => `3f2504e0-4f89-11d3-9a0c-${String(i).padStart(12, '0')}`,
    );
    const gone = client.fetchQuery(options(id)).catch(isCancelledError);
    const rest = ids.map((market) => client.fetchQuery(options(market)));
    await client.cancelQueries({ queryKey: key });
    expect(await gone).toBe(true);
    await Promise.all(rest);
    expect(read).toHaveBeenCalledTimes(2);
    for (const chunk of [ids.slice(0, MARKET_IDS_MAX), ids.slice(MARKET_IDS_MAX)]) {
      expect(read).toHaveBeenCalledWith('/api/v1/me/watchlist/states', {
        params: { query: { ids: chunk, expectedAccountId: 'a' } },
      });
    }
    client.clear();
  });

  it('does not send a private request without a known account, even on manual refetch', async () => {
    const client = getQueryClient();
    const read = vi.spyOn(api, 'GET');
    const observer = new QueryObserver(client, cardWatchQueryOptions(id, undefined, vi.fn()));
    const stop = observer.subscribe(() => undefined);
    expect(observer.getCurrentResult().fetchStatus).toBe('idle');
    await observer.refetch();
    expect(read).not.toHaveBeenCalled();
    stop();
    client.clear();
  });

  it('rechecks a changed session once per denied batch and keeps the refusal across outages', async () => {
    const client = getQueryClient();
    client.setQueryData(key, { watched: true });
    const changed = vi.fn();
    const denied = new ApiError(403, {
      code: 'FORBIDDEN',
      message: 'x',
      details: [{ path: ['expectedAccountId'], message: 'x' }],
    });
    vi.spyOn(api, 'GET')
      .mockRejectedValueOnce(denied)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(answer({ marketId: id, watched: true }));
    const current = { ...cardWatchQueryOptions(id, 'a', changed), staleTime: 0, retry: false };
    const results = await Promise.allSettled([
      client.fetchQuery(current),
      client.fetchQuery(cardWatchQueryOptions(other, 'a', changed)),
    ]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(readRefusal(client, key)).toBe(denied);
    await expect(client.fetchQuery(current)).rejects.toThrow('offline');
    expect(readRefusal(client, key)).toBe(denied);
    await client.fetchQuery(current);
    expect(readRefusal(client, key)).toBeUndefined();
    client.clear();
  });
});

describe('the shared detail and card write (#454)', () => {
  it('cancels only the changed id within a delayed batch and keeps the server answer', async () => {
    const client = getQueryClient();
    const prior = Promise.withResolvers<never>();
    const read = vi.spyOn(api, 'GET').mockReturnValue(prior.promise);
    const stale = client.fetchQuery(options(id)).catch(isCancelledError);
    const unaffected = client.fetchQuery(options(other));
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
    const toggle = new MutationObserver(
      client,
      updateWatchOptions(client, vi.fn(), () => Promise.resolve(watched)),
    );
    await toggle.mutate(press);
    prior.resolve(answer({ marketId: id, watched: false }, { marketId: other, watched: false }));
    expect(await stale).toBe(true);
    expect(await unaffected).toEqual({ watched: false });
    expect(client.getQueryData(key)).toEqual({ watched: true });
    expect(client.getQueryData(detail)).toEqual(watched);
    expect(read).toHaveBeenCalledOnce();
    client.clear();
  });

  it('moves both controls immediately and rolls both back only for the account that pressed', async () => {
    const client = getQueryClient();
    const otherAccount = cardWatchKey(id, 'b');
    const pages = watchlistPagesKey({});
    client.setQueryData(pages, { pages: [], pageParams: [] });
    client.setQueryData(key, { watched: false });
    client.setQueryData(otherAccount, { watched: false });
    client.setQueryData(detail, { ...watched, watched: false });
    const write = Promise.withResolvers<WatchState>();
    const toggle = new MutationObserver(
      client,
      updateWatchOptions(client, vi.fn(), () => write.promise),
    );
    const done = toggle.mutate(press);
    await vi.waitFor(() => expect(client.getQueryData(key)).toEqual({ watched: true }));
    expect(client.getQueryData(detail)).toEqual(watched);
    expect(client.getQueryData(otherAccount)).toEqual({ watched: false });
    client.setQueryData(otherAccount, { watched: true });
    write.reject(new Error('offline'));
    await expect(done).rejects.toThrow('offline');
    expect(client.getQueryData(key)).toEqual({ watched: false });
    expect(client.getQueryData(detail)).toEqual({ ...watched, watched: false });
    expect(client.getQueryData(otherAccount)).toEqual({ watched: true });
    expect(client.getQueryState(pages)?.isInvalidated).toBe(true);
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    expect(client.getQueryState(otherAccount)?.isInvalidated).toBe(false);
    client.clear();
  });
});
