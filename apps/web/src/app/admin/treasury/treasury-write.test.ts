import { MutationObserver, QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';
import { ADMIN_TREASURY_KEY, treasuryBalanceKey, treasuryHistoryKey } from '@/hooks/use-treasury';
import { ApiError, isForAnotherAccount, type TreasuryIssueWrite } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { treasury, treasuryIssued as fresh } from '@/test/treasury';
import { treasuryWriteOptions } from './treasury-dialogs';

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
/** The history as the screen loaded it before the issuance. */
const history = { pages: [{ items: [], nextCursor: null }], pageParams: [undefined] };

function setup() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const by = 'admin-a';
  client.setQueryData(['me'], { id: by });
  let done!: (value: TreasuryIssueWrite) => void, fail!: (error: unknown) => void;
  const send = vi.fn(
    (_by: string) =>
      new Promise<TreasuryIssueWrite>((resolve, reject) => {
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
    setRefusal = vi.fn(),
    onUnknown = vi.fn();
  const cancel = vi.spyOn(client, 'cancelQueries'),
    invalidate = vi.spyOn(client, 'invalidateQueries');
  vi.mocked(toaster.create).mockClear();
  const observer = new MutationObserver(
    client,
    treasuryWriteOptions(client, send, close, sessionChanged, setRefusal, onUnknown),
  );
  const switchTo = (operator: string | undefined) => {
    if (operator) client.setQueryData(['me'], { id: operator });
    else client.removeQueries({ queryKey: ['me'], exact: true });
    dialog = operator ? { operator, reason: '새 계정에서 작성 중인 사유' } : null;
    client.setQueryData(treasuryBalanceKey, treasury);
    client.setQueryData(treasuryHistoryKey, history);
  };
  return {
    client,
    by,
    send,
    close,
    sessionChanged,
    setRefusal,
    onUnknown,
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
  expect(h.client.getQueryData(treasuryBalanceKey)).toEqual(treasury);
  expect(h.client.getQueryData(treasuryHistoryKey)).toEqual(history);
}

describe('treasury mutation completion belongs to its submitting operator', () => {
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
      let release!: () => void;
      h.cancel.mockImplementation(
        () =>
          new Promise<void>((done) => {
            release = done;
          }),
      );
      try {
        const { settled } = await h.start();
        h.done();
        await vi.waitFor(() => expect(h.cancel).toHaveBeenCalledTimes(1));
        h.switchTo(operator);
        const dialog = h.dialog();
        release();
        await settled;
        expectNoForeignEffects(h, dialog);
      } finally {
        h.client.clear();
      }
    },
  );
  it('does not close a replacement draft after committing the old operator response but before resuming its callback', async () => {
    const h = setup();
    let changed = false;
    const key = treasuryHistoryKey;
    h.client.setQueryData(key, history);
    const unsubscribe = h.client.getQueryCache().subscribe((event) => {
      if (
        event.type !== 'updated' ||
        event.action.type !== 'success' ||
        JSON.stringify(event.query.queryKey) !== JSON.stringify(key)
      )
        return;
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
      expect(h.client.getQueryData(treasuryBalanceKey)).toEqual(treasury);
      expect(h.dialog()).toEqual({ operator: 'admin-b', reason: '새 계정에서 작성 중인 사유' });
      expect(h.close).not.toHaveBeenCalled();
      expect(toaster.create).not.toHaveBeenCalled();
      expect(h.invalidate).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
      h.client.clear();
    }
  });
  it('keeps a committed issuance and closes the current operator draft even if the follow-up GET fails', async () => {
    const h = setup();
    try {
      const { settled } = await h.start();
      h.client.setQueryData(treasuryBalanceKey, treasury);
      h.client.setQueryData(treasuryHistoryKey, history);
      h.done();
      await settled;
      expect(h.client.getQueryData(treasuryBalanceKey)).toEqual(fresh.treasury);
      expect(h.client.getQueryData(treasuryHistoryKey)).toMatchObject({
        pages: [{ items: [fresh.issuance] }],
      });
      expect(h.close).toHaveBeenCalledTimes(1);
      expect(toaster.create).toHaveBeenCalledExactlyOnceWith({
        type: 'success',
        title: copy.treasuryIssueSaved,
        description: `1,000 Coin · ${formatKst(fresh.issuance.issuedAt)}`,
      });
      expect(h.invalidate).toHaveBeenCalledWith({ queryKey: ADMIN_TREASURY_KEY });
      await expect(
        h.client.fetchQuery({
          queryKey: treasuryBalanceKey,
          retry: false,
          queryFn: () => Promise.reject(new Error('503')),
        }),
      ).rejects.toThrow('503');
      expect(h.client.getQueryData(treasuryBalanceKey)).toEqual(fresh.treasury);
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
      expect(h.invalidate).toHaveBeenCalledWith({ queryKey: ADMIN_TREASURY_KEY });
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
  it.each([
    ['a lost answer', () => new TypeError('fetch failed'), true],
    ['a gateway 502', () => new ApiError(502, undefined), true],
    ['a 5xx', () => new ApiError(500, { code: 'INTERNAL', message: 'failed' }), true],
    ['a refusal', () => new ApiError(429, { code: 'RATE_LIMITED', message: 'later' }), false],
  ] as const)('says the outcome is unknown after %s alone', async (_name, error, unknown) => {
    const h = setup();
    try {
      const { settled } = await h.start();
      h.fail(error());
      await settled;
      expect(h.onUnknown).toHaveBeenCalledTimes(unknown ? 1 : 0);
      expect(h.setRefusal).toHaveBeenCalledExactlyOnceWith(
        unknown ? copy.treasuryIssueUnknown : copy.errUnknown,
      );
      expect(h.close).not.toHaveBeenCalled();
    } finally {
      h.client.clear();
    }
  });
  it('closes the ticked draft when its id already made another issuance, and reads the history again', async () => {
    const h = setup();
    try {
      const { settled } = await h.start();
      h.fail(new ApiError(409, { code: 'DUPLICATE_REQUEST', message: 'used' }));
      await settled;
      expect(h.close).toHaveBeenCalledTimes(1);
      expect(toaster.create).toHaveBeenCalledExactlyOnceWith({
        type: 'error',
        title: copy.treasuryIssueDuplicate,
      });
      expect(h.setRefusal).not.toHaveBeenCalled();
      expect(h.invalidate).toHaveBeenCalledWith({ queryKey: ADMIN_TREASURY_KEY });
    } finally {
      h.client.clear();
    }
  });
});
