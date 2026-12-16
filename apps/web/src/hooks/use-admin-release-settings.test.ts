import { MARKET_MAKER_TIMING_SETTINGS } from '@buddha/shared';
import { MutationObserver, onlineManager, QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import {
  releaseSettingChangeOptions,
  releaseSettingDecisionOptions,
} from './use-admin-release-settings';
import { MakerControlOffline } from './use-market-maker-controls';

describe('timing confirmations (#426)', () => {
  it.each(MARKET_MAKER_TIMING_SETTINGS.map(({ key }) => key))(
    'does not replay an offline withdrawal or approval for %s when connectivity returns',
    async (key) => {
      const client = new QueryClient();
      const patch = vi.spyOn(api, 'PATCH').mockRejectedValue(new Error('lost response'));
      const post = vi.spyOn(api, 'POST').mockRejectedValue(new Error('lost response'));
      const current = onlineManager.isOnline();
      const change = new MutationObserver(client, releaseSettingChangeOptions(key));
      const decide = new MutationObserver(client, releaseSettingDecisionOptions(key));
      const confirmation = { expectedAccountId: 'admin', reason: '주문 취소 확인' };
      const withdraw = {
        ...confirmation,
        expectedUpdatedAt: '2026-12-16T01:02:03.456Z',
        status: 'undecided' as const,
      };
      const approve = { ...confirmation, requestId: 'request', decision: 'approve' as const };
      try {
        client.mount();
        for (const mode of ['initially offline', 'offline event']) {
          if (mode === 'initially offline') vi.stubGlobal('navigator', { onLine: false });
          else onlineManager.setOnline(false);
          await expect(change.mutate({ key, body: withdraw })).rejects.toBeInstanceOf(
            MakerControlOffline,
          );
          await expect(decide.mutate(approve)).rejects.toBeInstanceOf(MakerControlOffline);
          expect(change.getCurrentResult().isPaused).toBe(false);
          expect(decide.getCurrentResult().isPaused).toBe(false);
          vi.unstubAllGlobals();
          onlineManager.setOnline(true);
          await client.resumePausedMutations();
          expect(patch).not.toHaveBeenCalled();
          expect(post).not.toHaveBeenCalled();
        }
        await expect(change.mutate({ key, body: withdraw })).rejects.toThrow('lost response');
        await expect(decide.mutate(approve)).rejects.toThrow('lost response');
        expect(patch).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/release-settings/{key}', {
          params: { path: { key } },
          body: withdraw,
        });
        expect(post).toHaveBeenCalledExactlyOnceWith(
          '/api/v1/admin/release-settings/change-requests/{requestId}/approve',
          { params: { path: { requestId: approve.requestId } }, body: confirmation },
        );
      } finally {
        client.unmount();
        client.clear();
        vi.unstubAllGlobals();
        onlineManager.setOnline(current);
        patch.mockRestore();
        post.mockRestore();
      }
    },
  );

  it('keeps unrelated settings on their existing mutation policy', () => {
    expect(releaseSettingChangeOptions('order.accepting')).toMatchObject({
      networkMode: 'always',
      retry: false,
    });
    expect(releaseSettingChangeOptions('grant.start_coin')).not.toHaveProperty('networkMode');
    expect(releaseSettingDecisionOptions('grant.start_coin')).not.toHaveProperty('networkMode');
  });

  it('requires immediate confirmation when a caller does not pin the key', () => {
    expect(releaseSettingChangeOptions()).toMatchObject({ networkMode: 'always', retry: false });
    expect(releaseSettingDecisionOptions()).toMatchObject({ networkMode: 'always', retry: false });
  });
});
