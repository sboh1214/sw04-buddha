import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { adminMarketMakerKey } from './use-admin-market-maker';
import { ADMIN_RELEASE_SETTINGS_KEY } from './use-admin-release-settings';
import { controlDetailKey } from './use-market-maker-controls';
import { makerMetricsKey, makerMetricsListKey, makerOverviewKey } from './use-market-maker-metrics';
import { ME_QUERY_KEY } from './use-me';
import { stopAllOptions } from './use-stop-all-market-makers';

const body = { expectedAccountId: 'admin-a', reason: '점검' };
const result = { stoppedMarkets: 1, cancelledOrders: 12, heldMarkets: 2 };
function setup() {
  const client = new QueryClient();
  client.setQueryData(ME_QUERY_KEY, { id: 'admin-a' });
  const done = vi.fn(),
    sessionChanged = vi.fn(() => true),
    mismatch = vi.fn();
  const options = stopAllOptions(client, done, sessionChanged, mismatch);
  return { client, done, sessionChanged, mismatch, options };
}
describe('global market maker stop (#422)', () => {
  it('refreshes settings, maker and control reads for this operator and keeps the server counts', async () => {
    const { client, done, options } = setup();
    try {
      expect(options.retry).toBe(false);
      const changed = [
        [...ADMIN_RELEASE_SETTINGS_KEY, 'list'],
        [...ADMIN_RELEASE_SETTINGS_KEY, 'changes'],
        adminMarketMakerKey('one'),
        adminMarketMakerKey('two'),
        controlDetailKey('admin-a', 'one', 'request'),
        makerOverviewKey('admin-a'),
        makerMetricsKey('admin-a', 'one'),
        makerMetricsListKey('admin-a'),
      ];
      const held = [makerOverviewKey('admin-b'), controlDetailKey('admin-b', 'one', 'request')];
      for (const key of [...changed, ...held]) client.setQueryData(key, 1);
      await options.onSuccess(result, body);
      expect(done).toHaveBeenCalledExactlyOnceWith(result);
      for (const key of changed) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
      for (const key of held) expect(client.getQueryState(key)?.isInvalidated).toBe(false);
    } finally {
      client.clear();
    }
  });
  it('does not close a new operator dialog or show prior counts on a delayed completion', async () => {
    const { client, done, sessionChanged, mismatch, options } = setup();
    try {
      const invalidate = vi.spyOn(client, 'invalidateQueries');
      const completing = options.onSuccess(result, body);
      client.setQueryData(ME_QUERY_KEY, { id: 'admin-b' });
      await completing;
      await options.onSuccess(result, body);
      options.onError(new Error('late'), body);
      expect(done).not.toHaveBeenCalled();
      expect(invalidate).not.toHaveBeenCalled();
      expect(sessionChanged).not.toHaveBeenCalled();
      expect(mismatch).not.toHaveBeenCalled();
    } finally {
      client.clear();
    }
  });
  it('drops only the current account mismatch and does not treat errors as a completed stop', () => {
    const { client, done, sessionChanged, mismatch, options } = setup();
    try {
      sessionChanged.mockReturnValueOnce(false);
      options.onError(new Error('busy'), body);
      expect(mismatch).not.toHaveBeenCalled();
      options.onError(new Error('account changed'), body);
      expect(mismatch).toHaveBeenCalledOnce();
      expect(done).not.toHaveBeenCalled();
    } finally {
      client.clear();
    }
  });
});
