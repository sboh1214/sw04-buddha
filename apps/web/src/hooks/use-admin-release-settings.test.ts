import { MARKET_MAKER_TIMING_SETTINGS } from '@buddha/shared';
import {
  MutationObserver,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import {
  ADMIN_RELEASE_SETTINGS_KEY,
  releaseSettingChangeOptions,
  useApplyLaunchValues,
  useChangeReleaseSetting,
} from './use-admin-release-settings';
import { MakerControlOffline } from './use-market-maker-controls';

const refetchSession = vi.hoisted(() => vi.fn());
vi.mock('@/lib/use-session', () => ({ useSession: () => ({ refetch: refetchSession }) }));

describe('timing confirmations (#426)', () => {
  it.each(MARKET_MAKER_TIMING_SETTINGS.map(({ key }) => key))(
    'does not replay an offline change of %s when connectivity returns',
    async (key) => {
      const client = new QueryClient();
      const patch = vi.spyOn(api, 'PATCH').mockRejectedValue(new Error('lost response'));
      const current = onlineManager.isOnline();
      const change = new MutationObserver(client, releaseSettingChangeOptions(key));
      const body = {
        expectedAccountId: 'admin',
        reason: '주문 취소 확인',
        expectedRevision: '2026-12-16T01:02:03.456Z',
        status: 'undecided' as const,
      };
      try {
        client.mount();
        for (const mode of ['initially offline', 'offline event']) {
          if (mode === 'initially offline') vi.stubGlobal('navigator', { onLine: false });
          else onlineManager.setOnline(false);
          await expect(change.mutate({ key, body })).rejects.toBeInstanceOf(MakerControlOffline);
          expect(change.getCurrentResult().isPaused).toBe(false);
          vi.unstubAllGlobals();
          onlineManager.setOnline(true);
          await client.resumePausedMutations();
          expect(patch).not.toHaveBeenCalled();
        }
        await expect(change.mutate({ key, body })).rejects.toThrow('lost response');
        expect(patch).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/release-settings/{key}', {
          params: { path: { key } },
          body,
        });
      } finally {
        client.unmount();
        client.clear();
        vi.unstubAllGlobals();
        onlineManager.setOnline(current);
        patch.mockRestore();
      }
    },
  );

  it('keeps unrelated settings on their existing mutation policy', () => {
    expect(releaseSettingChangeOptions('order.accepting')).toMatchObject({
      networkMode: 'always',
      retry: false,
    });
    expect(releaseSettingChangeOptions('grant.start_coin')).not.toHaveProperty('networkMode');
  });

  it('requires immediate confirmation when a caller does not pin the key', () => {
    expect(releaseSettingChangeOptions()).toMatchObject({ networkMode: 'always', retry: false });
  });
});

describe('how a write of the settings ends', () => {
  const base = { expectedAccountId: 'admin', reason: '개장 준비' };
  const writes = {
    'one item': (client: QueryClient) => {
      const send = drawn(client, () => useChangeReleaseSetting('order.accepting')).mutateAsync;
      const body = { ...base, expectedUpdatedAt: null, status: 'undecided' as const };
      return send({ key: 'order.accepting', body });
    },
    'the launch values': (client: QueryClient) =>
      drawn(client, useApplyLaunchValues).mutateAsync({
        ...base,
        settings: [{ key: 'grant.start_coin', expectedUpdatedAt: null }],
      }),
  };
  /** The mutation a screen's first paint holds. */
  function drawn<T>(client: QueryClient, use: () => T): T {
    let held: T | undefined;
    const Screen = () => {
      held = use();
      return null;
    };
    renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Screen)));
    return held!;
  }
  const answer = (status: number, code: string, details?: unknown) => () =>
    Promise.resolve({
      response: new Response(null, { status }),
      error: { error: { code, message: '', details } },
    } as never);
  const lost = () => Promise.reject(new TypeError('fetch failed'));
  const mismatch = [{ path: ['expectedAccountId'], message: 'mismatch' }];

  it.each(
    Object.entries(writes).flatMap(([name, write]) => [
      { name, write, end: 'a lost answer', reply: lost, reads: true },
      { name, write, end: 'a 500', reply: answer(500, 'INTERNAL'), reads: true },
      {
        name,
        write,
        end: 'a stale refusal',
        reply: answer(409, 'RELEASE_SETTING_NOT_ALLOWED'),
        reads: true,
      },
      {
        name,
        write,
        end: 'another account',
        reply: answer(403, 'FORBIDDEN', mismatch),
        reads: false,
      },
      { name, write, end: 'an offline refusal', reply: null, reads: false },
    ]),
  )('after $end of $name reads the settings again: $reads', async ({ write, reply, reads }) => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const send = vi.fn(reply ?? lost);
    const patch = vi.spyOn(api, 'PATCH').mockImplementation(send);
    const post = vi.spyOn(api, 'POST').mockImplementation(send);
    if (reply === null) vi.stubGlobal('navigator', { onLine: false });
    try {
      await expect(write(client)).rejects.toThrow();
      expect(send).toHaveBeenCalledTimes(reply === null ? 0 : 1);
      expect(invalidate.mock.calls).toEqual(
        reads ? [[{ queryKey: ADMIN_RELEASE_SETTINGS_KEY }]] : [],
      );
    } finally {
      vi.unstubAllGlobals();
      patch.mockRestore();
      post.mockRestore();
      client.clear();
    }
  });

  it('does not hold the lost answer back until the reads end', async () => {
    const client = new QueryClient();
    vi.spyOn(client, 'invalidateQueries').mockReturnValue(new Promise(() => undefined));
    const post = vi.spyOn(api, 'POST').mockImplementation(lost);
    try {
      await expect(writes['the launch values'](client)).rejects.toThrow('fetch failed');
    } finally {
      post.mockRestore();
      client.clear();
    }
  });
});
