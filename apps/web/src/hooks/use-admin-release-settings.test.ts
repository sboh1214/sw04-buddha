import { MARKET_MAKER_TIMING_SETTINGS } from '@buddha/shared';
import { MutationObserver, onlineManager, QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { releaseSettingChangeOptions } from './use-admin-release-settings';
import { MakerControlOffline } from './use-market-maker-controls';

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
        expectedUpdatedAt: '2026-12-16T01:02:03.456Z',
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
