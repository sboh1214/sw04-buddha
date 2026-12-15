import { MutationObserver, onlineManager, QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { toaster } from '@/components/ui/toaster';
import {
  CONTROL_KEY,
  controlDetailKey,
  MakerControlOffline,
} from '@/hooks/use-market-maker-controls';
import { adminMarketKey } from '@/hooks/use-admin-markets';
import { adminMarketMakerKey, consoleAccessKey } from '@/hooks/use-admin-market-maker';
import {
  makerMetricsKey,
  makerMetricsListKey,
  makerOverviewKey,
} from '@/hooks/use-market-maker-metrics';
import {
  ApiError,
  isForAnotherAccount,
  type AdminMarketMaker,
  type MarketMakerControlWrite,
} from '@/lib/api';
import { copy } from '@/copy';
import { marketMaker } from '@/test/market-maker';
import { makerControlApproved, makerControlRequest } from '@/test/market-maker-control';
import { controlWriteOptions } from './market-maker-controls';

vi.mock('@/components/ui/toaster', () => ({ toaster: { create: vi.fn() } }));
const failures = [
  [
    'account mismatch',
    () =>
      new ApiError(403, {
        code: 'FORBIDDEN',
        message: 'Different account',
        details: [{ path: ['expectedAccountId'], message: 'Different account' }],
      }),
  ],
  ['forbidden', () => new ApiError(403, { code: 'FORBIDDEN', message: 'No role' })],
  [
    'unauthenticated',
    () => new ApiError(401, { code: 'UNAUTHENTICATED', message: 'Session ended' }),
  ],
  ['network', () => new Error('Offline')],
] as const;
const fresh: MarketMakerControlWrite = {
  marketMaker,
  request: makerControlRequest,
};
const balanceKey = adminMarketMakerKey(marketMaker.marketId);
const requestKey = controlDetailKey('admin-a', marketMaker.marketId, makerControlRequest.id);

function setup(
  action?: 'stop' | 'resume' | 'settings' | 'trial' | 'expand',
  onDenied?: () => void,
) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const by = 'admin-a';
  client.setQueryData(['me'], { id: by });
  let done!: (value: MarketMakerControlWrite) => void, fail!: (error: unknown) => void;
  const send = vi.fn(
    (_by: string) =>
      new Promise<MarketMakerControlWrite>((resolve, reject) => {
        done = resolve;
        fail = reject;
      }),
  );
  let dialog: { operator: string; reason: string } | null = {
    operator: by,
    reason: 'Original draft',
  };
  const close = vi.fn(() => {
    dialog = null;
  });
  const sessionChanged = vi.fn(isForAnotherAccount),
    setRefusal = vi.fn();
  const cancel = vi.spyOn(client, 'cancelQueries'),
    invalidate = vi.spyOn(client, 'invalidateQueries');
  vi.mocked(toaster.create).mockClear();
  const observer = new MutationObserver(
    client,
    controlWriteOptions(
      client,
      send,
      close,
      sessionChanged,
      setRefusal,
      action ? marketMaker.marketId : undefined,
      action,
      onDenied,
    ),
  );
  const switchTo = (operator: string | undefined) => {
    if (operator) client.setQueryData(['me'], { id: operator });
    else client.removeQueries({ queryKey: ['me'], exact: true });
    dialog = operator ? { operator, reason: '새 계정에서 작성 중인 사유' } : null;
    client.setQueryData(balanceKey, marketMaker);
  };
  return {
    client,
    by,
    send,
    close,
    sessionChanged,
    setRefusal,
    cancel,
    invalidate,
    observer,
    start: async () => {
      // Do not await settlement while arranging the delayed response.
      const settled = observer.mutate(by).then(
        () => undefined,
        (error: unknown) => error,
      );
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(send.mock.calls[0]?.[0]).toBe(by);
      setRefusal.mockClear();
      return { settled };
    },
    switchTo,
    dialog: () => dialog,
    done: (value = fresh) => done(value),
    fail: (error: unknown) => fail(error),
  };
}

function expectNoForeignEffects(
  h: ReturnType<typeof setup>,
  expectedDialog: ReturnType<ReturnType<typeof setup>['dialog']>,
) {
  expect(h.dialog()).toEqual(expectedDialog);
  expect(h.close).not.toHaveBeenCalled();
  expect(h.sessionChanged).not.toHaveBeenCalled();
  expect(h.setRefusal).not.toHaveBeenCalled();
  expect(h.invalidate).not.toHaveBeenCalled();
  expect(toaster.create).not.toHaveBeenCalled();
  expect(h.client.getQueryData(balanceKey)).toEqual(marketMaker);
  expect(h.client.getQueryData(requestKey)).toBeUndefined();
}

describe('market-maker control mutation completion belongs to its submitting operator', () => {
  it.each([
    ['stop', 403],
    ['resume', 401],
    ['trial', 403],
    ['expand', 401],
  ] as const)(
    'immediately discards a console %s on a refused write even before any GET',
    async (action, status) => {
      const deny = vi.fn();
      const h = setup(action, deny);
      try {
        const { settled } = await h.start();
        const refusal = new ApiError(status, {
          code: status === 403 ? 'FORBIDDEN' : 'UNAUTHENTICATED',
          message: 'access denied',
        });
        h.fail(refusal);
        expect(await settled).toBe(refusal);
        expect(deny).toHaveBeenCalledOnce();
        expect(h.client.getQueryData(consoleAccessKey(h.by))).toMatchObject({ denied: true });
        expect(h.setRefusal).not.toHaveBeenCalled();
        expect(h.invalidate).not.toHaveBeenCalled();
      } finally {
        h.client.clear();
      }
    },
  );
  it('never denies a different console operator on a late forbidden action', async () => {
    const deny = vi.fn();
    const h = setup('stop', deny);
    try {
      const { settled } = await h.start();
      h.switchTo('admin-b');
      h.fail(new ApiError(403, { code: 'FORBIDDEN', message: 'access denied' }));
      await settled;
      expect(deny).not.toHaveBeenCalled();
      expect(h.client.getQueryData(consoleAccessKey('admin-b'))).toBeUndefined();
    } finally {
      h.client.clear();
    }
  });
  it.each(['stop', 'resume', 'settings'] as const)(
    'does not queue an offline %s for reconnect (#422, #426)',
    async (action) => {
      const h = setup(action);
      const connected = onlineManager.isOnline();
      try {
        h.client.mount();
        onlineManager.setOnline(false);
        await expect(h.observer.mutate(h.by)).rejects.toBeInstanceOf(MakerControlOffline);
        expect(h.observer.getCurrentResult().isPaused).toBe(false);
        expect(h.setRefusal).toHaveBeenLastCalledWith(copy.makerControlOffline);
        expect(h.close).not.toHaveBeenCalled();
        onlineManager.setOnline(true);
        await h.client.resumePausedMutations();
        expect(h.send).not.toHaveBeenCalled();
        expect(h.invalidate).not.toHaveBeenCalled();
      } finally {
        h.client.unmount();
        h.client.clear();
        onlineManager.setOnline(connected);
      }
    },
  );
  it.each(['stop', 'resume'] as const)(
    'applies an executed %s immediately, with no pending request (#422)',
    async (action) => {
      const h = setup(action);
      const pending = [...CONTROL_KEY, h.by, marketMaker.marketId, 'list', false];
      const all = [...CONTROL_KEY, h.by, marketMaker.marketId, 'list', true];
      try {
        for (const key of [pending, all])
          h.client.setQueryData(key, {
            pages: [{ items: [], nextCursor: null }],
            pageParams: [undefined],
          });
        const { settled } = await h.start();
        const enabled = action === 'resume';
        const snapshot = {
          ...marketMaker,
          runtime: { ...marketMaker.runtime!, controlGeneration: '2', desiredEnabled: enabled },
        };
        const request = {
          ...makerControlApproved,
          decidedBy: makerControlApproved.requestedBy,
          payload: { ...makerControlApproved.payload, change: { action } },
          execution: {
            ...makerControlApproved.execution!,
            action,
            beforeDesiredEnabled: !enabled,
            afterDesiredEnabled: enabled,
          },
        };
        h.done({ marketMaker: snapshot, request });
        await settled;
        expect(h.client.getQueryData(balanceKey)).toEqual(snapshot);
        expect(h.client.getQueryData(pending)).toMatchObject({ pages: [{ items: [] }] });
        expect(h.client.getQueryData(all)).toMatchObject({ pages: [{ items: [request] }] });
        expect(h.close).toHaveBeenCalledOnce();
        expect(toaster.create).toHaveBeenCalledWith({
          type: 'success',
          title: enabled ? copy.makerResumed : copy.makerStopped,
        });
      } finally {
        h.client.clear();
      }
    },
  );
  it.each(['stop', 'resume', 'settings'] as const)(
    'withdraws old detail and aggregate reads on a lost %s response',
    async (action) => {
      const h = setup(action);
      try {
        const { settled } = await h.start();
        h.fail(new Error('lost response'));
        await settled;
        for (const queryKey of [
          balanceKey,
          adminMarketKey(marketMaker.marketId),
          makerMetricsKey('admin-a', marketMaker.marketId),
          makerOverviewKey('admin-a'),
          makerMetricsListKey('admin-a'),
        ]) {
          expect(h.cancel).toHaveBeenCalledWith({ queryKey });
          expect(h.invalidate).toHaveBeenCalledWith({ queryKey });
        }
      } finally {
        h.client.clear();
      }
    },
  );
  it('updates the approved settings snapshot and refreshes configuration and risk views (#426)', async () => {
    const h = setup('settings');
    try {
      const { settled } = await h.start();
      const snapshot = {
        ...marketMaker,
        config: { ...marketMaker.config!, version: 2, quantity: 15 },
        runtime: { ...marketMaker.runtime!, controlGeneration: '2' },
      };
      h.done({
        marketMaker: snapshot,
        request: {
          ...makerControlApproved,
          decidedBy: makerControlApproved.requestedBy,
          payload: {
            ...makerControlApproved.payload,
            change: {
              action: 'settings',
              settings: { quantity: 15, maxLossCoin: '500', levels: 3, safetyTicks: 1 },
            },
          },
          execution: {
            ...makerControlApproved.execution!,
            action: 'settings',
            afterVersion: 2,
            afterDesiredEnabled: true,
          },
        },
      });
      await settled;
      expect(h.client.getQueryData(balanceKey)).toEqual(snapshot);
      for (const queryKey of [
        adminMarketKey(marketMaker.marketId),
        makerMetricsKey(h.by, marketMaker.marketId),
      ])
        expect(h.invalidate).toHaveBeenCalledWith({ queryKey, exact: true });
      expect(h.close).toHaveBeenCalledOnce();
      expect(toaster.create).toHaveBeenCalledWith({
        type: 'success',
        title: copy.makerSettingsSaved,
      });
    } finally {
      h.client.clear();
    }
  });
  it.each(['stop', 'settings'] as const)(
    'refreshes a stale %s without suggesting a new approval request (#422, #426)',
    async (action) => {
      const h = setup(action);
      try {
        const { settled } = await h.start();
        h.fail(
          new ApiError(409, {
            code: 'MARKET_MAKER_CONTROL_NOT_ALLOWED',
            message: 'Changed',
            details: { reason: 'stale' },
          }),
        );
        await settled;
        expect(h.setRefusal).toHaveBeenCalledWith(copy.makerSwitchChanged);
        expect(h.invalidate).toHaveBeenCalledWith({ queryKey: balanceKey });
        expect(h.close).not.toHaveBeenCalled();
      } finally {
        h.client.clear();
      }
    },
  );
  it.each(['trial', 'expand'] as const)(
    'refreshes a refused %s and ignores the prior operator’s late approval (#420, #421)',
    async (action) => {
      const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
      const close = vi.fn();
      const refusal = vi.fn();
      const snapshot: AdminMarketMaker = {
        ...marketMaker,
        operation:
          action === 'expand'
            ? { state: null, fault: null, trialRequired: false }
            : {
                state: 'trial',
                trialRequired: false,
                fault: null,
                trial: { limitQty: 5, filledQty: 0, liveQty: 0, remainingQty: 5 },
              },
      };
      const error = new ApiError(409, {
        code: 'MARKET_MAKER_CONTROL_NOT_ALLOWED',
        message: 'Changed',
        details: { reason: 'stale' },
      });
      const send = vi
        .fn<() => Promise<AdminMarketMaker>>()
        .mockRejectedValueOnce(error)
        .mockImplementationOnce(() => {
          client.setQueryData(['me'], { id: 'admin-b' });
          return Promise.resolve(snapshot);
        })
        .mockResolvedValue(snapshot);
      const observer = new MutationObserver(
        client,
        controlWriteOptions(
          client,
          send,
          close,
          isForAnotherAccount,
          refusal,
          marketMaker.marketId,
          action,
        ),
      );
      try {
        vi.mocked(toaster.create).mockClear();
        client.setQueryData(['me'], { id: 'admin-a' });
        client.setQueryData(balanceKey, marketMaker);
        const metricsKey = makerMetricsKey('admin-a', marketMaker.marketId);
        client.setQueryData(metricsKey, {});
        await expect(observer.mutate('admin-a')).rejects.toBe(error);
        expect(client.getQueryState(balanceKey)?.isInvalidated).toBe(true);
        expect(client.getQueryState(metricsKey)?.isInvalidated).toBe(true);
        expect(refusal).toHaveBeenLastCalledWith(
          action === 'expand' ? copy.makerTrialExpandChanged : copy.makerTrialChanged,
        );
        await observer.mutate('admin-a');
        expect(client.getQueryData(balanceKey)).toEqual(marketMaker);
        expect(close).not.toHaveBeenCalled();
        expect(toaster.create).not.toHaveBeenCalled();
        await observer.mutate('admin-b');
        expect(client.getQueryData(balanceKey)).toEqual(snapshot);
        expect(close).toHaveBeenCalledTimes(1);
        expect(toaster.create).toHaveBeenCalledWith({
          type: 'success',
          title: action === 'expand' ? copy.makerTrialExpandSaved : copy.makerTrialSaved,
        });
      } finally {
        client.clear();
      }
    },
  );
  it.each(['admin-b', undefined])(
    'ignores a late success after operator becomes %s',
    async (operator) => {
      const h = setup();
      try {
        const { settled } = await h.start();
        h.switchTo(operator);
        const dialog = h.dialog();
        h.done();
        await settled;
        expectNoForeignEffects(h, dialog);
        expect(h.cancel).not.toHaveBeenCalled();
      } finally {
        h.client.clear();
      }
    },
  );
  it.each(failures)(
    'ignores late %s after another administrator opens a new draft',
    async (_name, error) => {
      const h = setup();
      try {
        const { settled } = await h.start();
        h.switchTo('admin-b');
        const dialog = h.dialog();
        const e = error();
        h.fail(e);
        expect(await settled).toBe(e);
        expectNoForeignEffects(h, dialog);
        expect(h.cancel).not.toHaveBeenCalled();
      } finally {
        h.client.clear();
      }
    },
  );
  it.each(failures)(
    'ignores late %s after the operator is no longer known',
    async (_name, error) => {
      const h = setup();
      try {
        const { settled } = await h.start();
        h.switchTo(undefined);
        const e = error();
        h.fail(e);
        expect(await settled).toBe(e);
        expectNoForeignEffects(h, null);
        expect(h.cancel).not.toHaveBeenCalled();
      } finally {
        h.client.clear();
      }
    },
  );
  it.each(['admin-b', undefined])(
    'rechecks operator after awaiting cache cancellation (%s)',
    async (operator) => {
      const h = setup();
      const releases: Array<() => void> = [];
      h.cancel.mockImplementation(
        () =>
          new Promise<void>((done) => {
            releases.push(done);
          }),
      );
      try {
        const { settled } = await h.start();
        h.done();
        await vi.waitFor(() => expect(h.cancel).toHaveBeenCalledTimes(2));
        h.switchTo(operator);
        const dialog = h.dialog();
        for (const release of releases) release();
        await settled;
        expectNoForeignEffects(h, dialog);
      } finally {
        h.client.clear();
      }
    },
  );
  it('does not close a new operator draft between helper completion and callback resumption', async () => {
    const h = setup();
    let changed = false;
    const unsubscribe = h.client.getQueryCache().subscribe((event) => {
      if (
        event.type !== 'updated' ||
        event.action.type !== 'success' ||
        JSON.stringify(event.query.queryKey) !== JSON.stringify(requestKey)
      )
        return;
      // A session completion already queued after this synchronous cache update runs
      // before the awaiting mutation callback resumes.
      queueMicrotask(() => {
        changed = true;
        h.switchTo('admin-b');
      });
    });
    try {
      const { settled } = await h.start();
      h.done();
      await settled;
      expect(changed).toBe(true);
      expect(h.client.getQueryData(requestKey)).toEqual(fresh);
      expect(h.client.getQueryData(balanceKey)).toEqual(marketMaker);
      expect(h.dialog()).toEqual({ operator: 'admin-b', reason: '새 계정에서 작성 중인 사유' });
      expect(h.close).not.toHaveBeenCalled();
      expect(toaster.create).not.toHaveBeenCalled();
      expect(h.invalidate).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
      h.client.clear();
    }
  });
  it('keeps the saved control request and closes the current operator draft even if the follow-up GET fails', async () => {
    const h = setup();
    try {
      const { settled } = await h.start();
      h.client.setQueryData(balanceKey, marketMaker);
      h.done();
      await settled;
      expect(h.client.getQueryData(balanceKey)).toEqual(fresh.marketMaker);
      expect(h.client.getQueryData(requestKey)).toEqual(fresh);
      expect(h.close).toHaveBeenCalledTimes(1);
      expect(toaster.create).toHaveBeenCalledTimes(1);
      expect(h.invalidate).toHaveBeenCalledWith({ queryKey: CONTROL_KEY });
      await expect(
        h.client.fetchQuery({
          queryKey: balanceKey,
          retry: false,
          queryFn: () => Promise.reject(new Error('503')),
        }),
      ).rejects.toThrow('503');
      expect(h.client.getQueryData(balanceKey)).toEqual(fresh.marketMaker);
    } finally {
      h.client.clear();
    }
  });
  it.each(failures)('continues to handle %s for the current operator', async (_name, error) => {
    const h = setup();
    try {
      const { settled } = await h.start();
      const e = error();
      h.fail(e);
      expect(await settled).toBe(e);
      expect(h.sessionChanged).toHaveBeenCalledExactlyOnceWith(e);
      expect(h.invalidate).toHaveBeenCalledWith({ queryKey: CONTROL_KEY });
      if (isForAnotherAccount(e)) {
        expect(h.close).toHaveBeenCalledTimes(1);
        expect(toaster.create).toHaveBeenCalledTimes(1);
      } else {
        expect(h.close).not.toHaveBeenCalled();
        expect(h.setRefusal).toHaveBeenCalledTimes(1);
        expect(toaster.create).not.toHaveBeenCalled();
      }
    } finally {
      h.client.clear();
    }
  });
});
