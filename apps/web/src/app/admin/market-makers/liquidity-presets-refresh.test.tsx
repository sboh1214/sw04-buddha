import type { LiquidityPreset } from '@buddha/shared';
import { useState, type ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { liquidityPresetsKey } from '@/hooks/use-liquidity-presets';
import type * as Operators from '@/hooks/use-operator';
import { ApiError } from '@/lib/api';
import { byTestId, renderWithQueries } from '@/test/render';
import type * as ReviewDialogs from '../markets/[id]/market-review-dialogs';
import { LiquidityPresets } from './liquidity-presets';

const base: LiquidityPreset = {
  id: '54880cb2-c026-4ddc-824f-e6e9f995e5a6',
  version: 2,
  name: '지역 시장',
  standard: false,
  archived: false,
  reason: '기존 비공개 근거',
  createdBy: 'alice',
  createdAt: '2026-12-01T10:00:00.000Z',
  settings: {
    budgetCoin: '12345',
    maxLossCoin: '5000',
    quantity: 10,
    safetyTicks: 1,
    b: 100,
    supplyCaps: { increaseQty: 20, decreaseQty: 100 },
    trialCap: 3,
  },
};
const key = liquidityPresetsKey('alice');
const drop = vi.fn();
// Start with the revision editor already open. Render the real list query,
// editor and refusal guards, replacing only the initial pick and portal.
vi.mock('@/hooks/use-operator', async (importOriginal) => {
  const original = await importOriginal<typeof Operators>();
  return {
    ...original,
    useHeldForOperator: () => {
      const [request, hold] = original.useHeldForOperator<{
        action: 'revise';
        base: LiquidityPreset;
      }>();
      const [opened, setOpened] = useState(false);
      if (!opened) {
        setOpened(true);
        hold({ action: 'revise', base });
      }
      return [
        request,
        () => {
          drop();
          hold(null);
        },
      ];
    },
  };
});
vi.mock('../markets/[id]/market-review-dialogs', async (importOriginal) => ({
  ...(await importOriginal<typeof ReviewDialogs>()),
  ReviewDialogShell: ({
    children,
    confirmDisabled,
    refusal,
  }: ComponentProps<typeof ReviewDialogs.ReviewDialogShell>) => (
    <section data-testid="editor">
      {children}
      <button data-testid="confirm" disabled={confirmDisabled} />
      <span data-testid="warning">{refusal}</span>
    </section>
  ),
}));

function draw(error: Error | null, source: 'list' | 'account' | 'role' = 'list') {
  drop.mockClear();
  return renderWithQueries(
    <LiquidityPresets />,
    [
      [['me'], { id: 'alice', profile: { role: source === 'role' ? 'user' : 'admin' } }],
      [key, [{ ...base, id: 'standard', standard: true, name: '표준' }, base]],
    ],
    (client) => {
      if (!error) return;
      client
        .getQueryCache()
        .find({ queryKey: source === 'account' ? ['me'] : key, exact: true })!
        .setState({ status: 'error', error, fetchStatus: 'idle' });
    },
  );
}

describe('open preset revision on a list refresh error', () => {
  it('retains the editor and provides a retry inside the dialog, with saving disabled', () => {
    const html = draw(new ApiError(503, { code: 'INTERNAL', message: 'busy' }));
    expect(byTestId(html, 'market-liquidity-input-budgetCoin')?.attributes.value).toBe('12345');
    expect(byTestId(html, 'liquidity-preset-reason')).toBeDefined();
    expect(byTestId(html, 'confirm')?.attributes).toHaveProperty('disabled');
    expect(byTestId(html, 'warning')?.text).toBe(copy.liquidityPresetFailed);
    expect(byTestId(html, 'liquidity-preset-dialog-retry')?.text).toBe(copy.retry);
    expect(drop).not.toHaveBeenCalled();
  });
  it('drops the mounted editor and cached list on a same-account role revocation', () => {
    const html = draw(null, 'role');
    expect(html).toContain(copy.adminOnly);
    expect(byTestId(html, 'editor')).toBeUndefined();
    expect(html).not.toContain(base.reason);
    expect(drop).toHaveBeenCalledOnce();
  });
  it('gates successful preset data on access to the account itself', () => {
    const html = draw(
      new ApiError(401, { code: 'UNAUTHENTICATED', message: 'expired' }),
      'account',
    );
    expect(html).not.toContain(base.reason);
    expect(byTestId(html, 'editor')).toBeUndefined();
    expect(drop).toHaveBeenCalledOnce();
  });
  it.each([401, 403])('drops the request and all private values on HTTP %s', (status) => {
    const html = draw(
      new ApiError(status, {
        code: status === 401 ? 'UNAUTHENTICATED' : 'FORBIDDEN',
        message: 'refused',
      }),
    );
    expect(byTestId(html, 'editor')).toBeUndefined();
    expect(html).not.toContain(base.reason);
    expect(drop).toHaveBeenCalledOnce();
  });
});
