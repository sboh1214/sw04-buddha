import { MutationObserver, onlineManager, QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { adminMarketMakerKey } from './use-admin-market-maker';
import { ADMIN_RELEASE_SETTINGS_KEY } from './use-admin-release-settings';
import { CONTROL_KEY, MakerControlOffline } from './use-market-maker-controls';
import { makerMetricsKey, makerMetricsListKey, makerOverviewKey } from './use-market-maker-metrics';
import { ME_QUERY_KEY } from './use-me';
import { resumeAllOptions, stopAllOptions } from './use-stop-all-market-makers';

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
  it('persists an emergency refusal even after the observer unmounts (#429)', async () => {
    const { client, done, sessionChanged, mismatch } = setup();
    const denied = vi.fn();
    const error = new ApiError(403, { code: 'FORBIDDEN', message: 'revoked' });
    const post = vi.spyOn(api, 'POST').mockRejectedValue(error);
    const observer = new MutationObserver(
      client,
      stopAllOptions(client, done, sessionChanged, mismatch, denied),
    );
    try {
      const unmount = observer.subscribe(() => undefined);
      const attempt = observer.mutate(body);
      unmount();
      await expect(attempt).rejects.toBe(error);
      expect(denied).toHaveBeenCalledOnce();
    } finally {
      post.mockRestore();
      client.clear();
    }
  });
  it.each(['initially offline', 'offline event'])(
    'drops confirmations while %s and sends only a new confirmation after reconnect',
    async (mode) => {
      const { client, options, done, mismatch } = setup();
      const post = vi.spyOn(api, 'POST').mockRejectedValue(new Error('response lost'));
      const connected = onlineManager.isOnline();
      const observer = new MutationObserver(client, options);
      const invalidate = vi.spyOn(client, 'invalidateQueries');
      try {
        client.mount();
        if (mode === 'offline event') onlineManager.setOnline(false);
        else vi.stubGlobal('navigator', { onLine: false });
        await expect(observer.mutate(body)).rejects.toBeInstanceOf(MakerControlOffline);
        expect(observer.getCurrentResult().isPaused).toBe(false);
        vi.unstubAllGlobals();
        onlineManager.setOnline(true);
        await client.resumePausedMutations();
        expect(post).not.toHaveBeenCalled();
        expect(invalidate).not.toHaveBeenCalled();
        expect(done).not.toHaveBeenCalled();
        expect(mismatch).not.toHaveBeenCalled();
        const confirmed = { ...body, reason: '다시 확인' };
        await expect(observer.mutate(confirmed)).rejects.toThrow('response lost');
        expect(post).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/market-makers/stop-all', {
          body: confirmed,
        });
      } finally {
        client.unmount();
        client.clear();
        vi.unstubAllGlobals();
        onlineManager.setOnline(connected);
        post.mockRestore();
      }
    },
  );
  it.each([
    new TypeError('response lost'),
    new ApiError(504, undefined),
    new ApiError(500, { code: 'INTERNAL', message: 'Unknown result' }),
  ])('invalidates possibly stale operator reads without a receipt after %s', async (error) => {
    const { client, done, options, sessionChanged, mismatch } = setup();
    try {
      sessionChanged.mockReturnValue(false);
      const stale = [
        [...ADMIN_RELEASE_SETTINGS_KEY, 'list'],
        [...ADMIN_RELEASE_SETTINGS_KEY, 'changes'],
        adminMarketMakerKey('one'),
        [...CONTROL_KEY, 'admin-a', 'one', 'history'],
        makerMetricsListKey('admin-a'),
        makerMetricsKey('admin-a', 'one'),
        makerOverviewKey('admin-a'),
      ];
      const untouched = [
        makerOverviewKey('admin-b'),
        [...CONTROL_KEY, 'admin-b', 'one', 'history'],
      ];
      for (const key of [...stale, ...untouched]) client.setQueryData(key, 1);
      await options.onError(error, body);
      for (const key of stale) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
      for (const key of untouched) expect(client.getQueryState(key)?.isInvalidated).toBe(false);
      expect(done).not.toHaveBeenCalled();
      expect(mismatch).not.toHaveBeenCalled();
    } finally {
      client.clear();
    }
  });
  it('does not refresh another operator when a response is lost during a session change', async () => {
    const { client, options, done, sessionChanged } = setup();
    try {
      sessionChanged.mockReturnValue(false);
      const invalidate = vi.spyOn(client, 'invalidateQueries');
      const refreshing = options.onError(new TypeError('response lost'), body);
      client.setQueryData(ME_QUERY_KEY, { id: 'admin-b' });
      await refreshing;
      expect(invalidate).not.toHaveBeenCalled();
      expect(done).not.toHaveBeenCalled();
    } finally {
      client.clear();
    }
  });
  it('discards a pre-stop settings read that returns after a lost response', async () => {
    const { client, options, done, sessionChanged } = setup();
    try {
      sessionChanged.mockReturnValue(false);
      const key = [...ADMIN_RELEASE_SETTINGS_KEY, 'list'];
      client.setQueryData(key, 'previous value');
      let finish!: (value: string) => void;
      const delayed = new Promise<string>((resolve) => {
        finish = resolve;
      });
      const old = client.fetchQuery({ queryKey: key, queryFn: () => delayed });
      await options.onError(new TypeError('response lost'), body);
      finish('stale value');
      await expect(old).resolves.toBe('previous value');
      expect(client.getQueryData(key)).toBe('previous value');
      expect(client.getQueryState(key)?.isInvalidated).toBe(true);
      expect(done).not.toHaveBeenCalled();
    } finally {
      client.clear();
    }
  });
  it('refreshes settings, maker and control reads for this operator and keeps the server counts', async () => {
    const { client, done, options } = setup();
    try {
      expect(options.retry).toBe(false);
      const changed = [
        [...ADMIN_RELEASE_SETTINGS_KEY, 'list'],
        [...ADMIN_RELEASE_SETTINGS_KEY, 'changes'],
        adminMarketMakerKey('one'),
        adminMarketMakerKey('two'),
        [...CONTROL_KEY, 'admin-a', 'one', 'history'],
        makerOverviewKey('admin-a'),
        makerMetricsKey('admin-a', 'one'),
        makerMetricsListKey('admin-a'),
      ];
      const held = [makerOverviewKey('admin-b'), [...CONTROL_KEY, 'admin-b', 'one', 'history']];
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
      await options.onError(new Error('late'), body);
      expect(done).not.toHaveBeenCalled();
      expect(invalidate).not.toHaveBeenCalled();
      expect(sessionChanged).not.toHaveBeenCalled();
      expect(mismatch).not.toHaveBeenCalled();
    } finally {
      client.clear();
    }
  });
  it('drops only the current account mismatch and does not treat errors as a completed stop', async () => {
    const { client, done, sessionChanged, mismatch, options } = setup();
    try {
      sessionChanged.mockReturnValueOnce(false);
      const invalidate = vi.spyOn(client, 'invalidateQueries');
      await options.onError(new ApiError(403, { code: 'FORBIDDEN', message: 'No role' }), body);
      expect(mismatch).not.toHaveBeenCalled();
      await options.onError(new Error('account changed'), body);
      expect(mismatch).toHaveBeenCalledOnce();
      expect(done).not.toHaveBeenCalled();
      expect(invalidate).not.toHaveBeenCalled();
    } finally {
      client.clear();
    }
  });
});

describe('global market maker restart', () => {
  const restart = { ...body, expectedRevision: '2026-12-23T00:00:00.000Z/1' };
  const resumed = { haltAtBp: 9000, status: 'approved' as const, undecided: [] };

  it('sends the stop on screen once and keeps the server receipt', async () => {
    const { client, sessionChanged, mismatch } = setup();
    const done = vi.fn();
    const post = vi.spyOn(api, 'POST').mockResolvedValue({
      data: { data: resumed },
      response: new Response(),
    });
    const observer = new MutationObserver(
      client,
      resumeAllOptions(client, done, sessionChanged, mismatch),
    );
    try {
      await observer.mutate(restart);
      expect(post).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/market-makers/resume-all', {
        body: restart,
      });
      expect(done).toHaveBeenCalledExactlyOnceWith(resumed);
    } finally {
      post.mockRestore();
      client.clear();
    }
  });

  it('re-reads the settings when the server refuses the restart, with no receipt', async () => {
    const { client, sessionChanged, mismatch } = setup();
    const done = vi.fn();
    try {
      sessionChanged.mockReturnValue(false);
      const key = [...ADMIN_RELEASE_SETTINGS_KEY, 'list'];
      client.setQueryData(key, 1);
      const refused = new ApiError(409, {
        code: 'MARKET_MAKER_CONTROL_NOT_ALLOWED',
        message: 'refused',
        details: { reason: 'not_stopped' },
      });
      await resumeAllOptions(client, done, sessionChanged, mismatch).onError(refused, restart);
      expect(client.getQueryState(key)?.isInvalidated).toBe(true);
      expect(done).not.toHaveBeenCalled();
    } finally {
      client.clear();
    }
  });
});
