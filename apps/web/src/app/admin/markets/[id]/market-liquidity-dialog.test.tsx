import { ChakraProvider } from '@chakra-ui/react';
import { MARKET_LIQUIDITY_DEFAULT_SETTINGS, type LiquidityPreset } from '@buddha/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import * as presets from '@/hooks/use-liquidity-presets';
import { liquidityPresetsKey } from '@/hooks/use-liquidity-presets';
import { ApiError, type ReleaseSetting } from '@/lib/api';
import { getQueryClient } from '@/lib/query-client';
import { byTestId } from '@/test/render';
import { system } from '@/theme/system';
import { LiquidityDialog, liquidityDefaultsKey } from './market-liquidity-panel';
import type * as ReviewDialogs from './market-review-dialogs';

// Portal transport alone is replaced: use the actual queries, form initialization and guards.
vi.mock('./market-review-dialogs', async (importOriginal) => ({
  ...(await importOriginal<typeof ReviewDialogs>()),
  ReviewDialogShell: (props: ComponentProps<typeof ReviewDialogs.ReviewDialogShell>) => (
    <section data-testid={props.testId}>
      <span data-testid="description">{props.body}</span>
      <span data-testid="refusal">{props.refusal}</span>
      {props.children}
      <button data-testid="confirm" disabled={props.confirmDisabled}>
        {props.confirmLabel}
      </button>
    </section>
  ),
}));
const empty = {
  id: 'market-a',
  status: 'draft' as const,
  liquidity: { current: null, openedVersion: null, history: [] },
};
const saved = {
  marketId: empty.id,
  version: 1,
  budgetCoin: '700',
  maxLossCoin: '100',
  b: 1e-100,
  levels: 2,
  quantity: 1,
  safetyTicks: 0,
  m15Rules: false,
  supplyCaps: null,
  trialCap: null,
  reason: '등록',
  createdAt: '2026-11-11T00:00:00.000Z',
  createdBy: { id: 'admin-a', nickname: '운영자' },
};
const standard: LiquidityPreset = {
  id: 'standard',
  version: 4,
  name: '표준',
  standard: true,
  archived: false,
  createdAt: null,
  createdBy: null,
  reason: '출시 설정 표준값',
  settings: {
    budgetCoin: '12345',
    maxLossCoin: null,
    b: null,
    quantity: null,
    levels: null,
    safetyTicks: null,
    supplyCaps: null,
    trialCap: null,
  },
};
const defaults: ReleaseSetting[] = Object.values(MARKET_LIQUIDITY_DEFAULT_SETTINGS).map(
  (definition) => ({
    key: definition.key,
    label: definition.label,
    unit: definition.unit,
    description: definition.description,
    valueSchema: {},
    status: definition === MARKET_LIQUIDITY_DEFAULT_SETTINGS.budgetCoin ? 'test' : 'undecided',
    value: definition === MARKET_LIQUIDITY_DEFAULT_SETTINGS.budgetCoin ? '12345' : null,
    updatedAt: null,
    updatedBy: null,
    approval: definition.approval,
    pendingRequest: null,
  }),
);
const draw = (
  client: QueryClient,
  market: ComponentProps<typeof LiquidityDialog>['market'] = empty,
) =>
  renderToStaticMarkup(
    <ChakraProvider value={system}>
      <QueryClientProvider client={client}>
        <LiquidityDialog market={market} onClose={() => {}} />
      </QueryClientProvider>
    </ChakraProvider>,
  );
function clientFor(operator = 'admin-a') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryOnMount: false } },
  });
  client.setQueryData(['me'], { id: operator, profile: { role: 'admin' } });
  client.setQueryData(liquidityPresetsKey(operator), [standard]);
  return client;
}
describe('first liquidity form suggestions', () => {
  it('copies a valid explicit test suggestion, identifies its status and leaves undecided fields blank', () => {
    const client = clientFor();
    try {
      client.setQueryData(liquidityDefaultsKey('admin-a'), defaults);
      const html = draw(client);
      expect(byTestId(html, 'market-liquidity-input-budgetCoin')?.attributes.value).toBe('12345');
      expect(byTestId(html, 'market-liquidity-input-maxLossCoin')?.attributes.value).toBe('');
      expect(byTestId(html, 'market-liquidity-default-budgetCoin')?.text).toContain('시험값');
      expect(html).toContain(copy.marketLiquidityDefaultsHint);
      expect(byTestId(html, 'confirm')?.attributes).toHaveProperty('disabled');
    } finally {
      client.clear();
    }
  });
  it('waits for the selected revision and never fills a withdrawn value from an older approved response', () => {
    const client = clientFor();
    try {
      client.setQueryData(
        liquidityDefaultsKey('admin-a'),
        defaults.map((row) => ({ ...row, status: 'approved', value: row.value ?? 3 })),
      );
      const key = liquidityPresetsKey('admin-a');
      client.removeQueries({ queryKey: key });
      const waiting = draw(client);
      expect(byTestId(waiting, 'market-liquidity-input-budgetCoin')?.attributes.value).toBe('');
      expect(byTestId(waiting, 'market-liquidity-input-budgetCoin')?.attributes).toHaveProperty(
        'disabled',
      );
      client.setQueryData(key, [
        {
          ...standard,
          version: 5,
          settings: { ...standard.settings, budgetCoin: null, levels: 3, quantity: 4 },
        },
      ]);
      const html = draw(client);
      expect(byTestId(html, 'market-liquidity-input-budgetCoin')?.attributes.value).toBe('');
      expect(byTestId(html, 'market-liquidity-default-budgetCoin')).toBeUndefined();
      expect(byTestId(html, 'market-liquidity-input-quantity')?.attributes.value).toBe('4');
      expect(byTestId(html, 'market-liquidity-default-quantity')).toBeUndefined();
      expect(byTestId(html, 'market-liquidity-default-levels')).toBeDefined();
    } finally {
      client.clear();
    }
  });
  it('prefers existing market settings and never requires defaults for editing a version', () => {
    const client = clientFor();
    try {
      client.setQueryData(liquidityDefaultsKey('admin-a'), defaults);
      const html = draw(client, {
        ...empty,
        liquidity: { current: saved, openedVersion: null, history: [saved] },
      });
      expect(byTestId(html, 'market-liquidity-input-budgetCoin')?.attributes.value).toBe('700');
      expect(byTestId(html, 'market-liquidity-input-b')?.attributes.value).toBe('1e-100');
      expect(byTestId(html, 'market-liquidity-defaults')).toBeUndefined();
    } finally {
      client.clear();
    }
  });
  it("starts the 'M15 운영 규칙' 표시 unchecked for a first version and as the current one's after (#410)", () => {
    const client = clientFor();
    try {
      client.setQueryData(liquidityDefaultsKey('admin-a'), defaults);
      const first = byTestId(draw(client), 'market-liquidity-m15-rules');
      expect(first?.attributes['data-state']).toBe('unchecked');
      expect(first?.text).toContain(copy.marketLiquidityM15RulesChoice);
      for (const m15Rules of [false, true]) {
        const current = {
          marketId: empty.id,
          version: 1,
          budgetCoin: '700',
          maxLossCoin: '100',
          b: 100,
          levels: 2,
          quantity: 1,
          safetyTicks: 0,
          m15Rules,
          supplyCaps: null,
          trialCap: null,
          reason: '등록',
          createdAt: '2026-11-11T00:00:00.000Z',
          createdBy: { id: 'admin-a', nickname: '운영자' },
        };
        const html = draw(client, {
          ...empty,
          liquidity: { current, openedVersion: null, history: [current] },
        });
        expect(byTestId(html, 'market-liquidity-m15-rules')?.attributes['data-state']).toBe(
          m15Rules ? 'checked' : 'unchecked',
        );
        expect(html).toContain(copy.marketLiquidityM15RulesHint);
        expect(byTestId(html, 'market-liquidity-trial-cap-hint')?.text).toBe(
          m15Rules ? copy.marketLiquidityTrialCapHint : undefined,
        );
      }
    } finally {
      client.clear();
    }
  });
  it('drops the editor on a same-account demotion even when the preset read succeeded', () => {
    const client = clientFor();
    try {
      client.setQueryData(liquidityDefaultsKey('admin-a'), defaults);
      expect(byTestId(draw(client), 'market-liquidity-preset-refresh')?.text).toBe(
        copy.liquidityPresetRefresh,
      );
      client.setQueryData(['me'], { id: 'admin-a', profile: { role: 'user' } });
      const html = draw(client);
      expect(byTestId(html, 'market-liquidity-preset')).toBeUndefined();
      expect(byTestId(html, 'market-liquidity-input-budgetCoin')).toBeUndefined();
    } finally {
      client.clear();
    }
  });
  it('drops the editor when a refetch revokes access for the current account', () => {
    const client = clientFor();
    try {
      client
        .getQueryCache()
        .find({ queryKey: liquidityPresetsKey('admin-a'), exact: true })
        ?.setState({
          status: 'error',
          error: new ApiError(403, { code: 'FORBIDDEN', message: 'no longer an admin' }),
        });
      const html = draw(client);
      expect(byTestId(html, 'market-liquidity-preset')).toBeUndefined();
      expect(byTestId(html, 'market-liquidity-input-budgetCoin')).toBeUndefined();
    } finally {
      client.clear();
    }
  });

  it('cannot release an approval made while a denied preset read is retried', () => {
    const client = clientFor();
    let status: 'review' | 'scheduled' = 'review';
    const useSelection = presets.usePresetSelection;
    // Force the access gate and retry in consecutive renders of the same dialog.
    // The editor first mounts after approval, still on the original liquidity version.
    const retry = vi
      .spyOn(presets, 'usePresetSelection')
      .mockImplementation(function useRetry(pin) {
        const selection = useSelection(pin);
        const [denied, setDenied] = useState(true);
        if (denied) {
          status = 'scheduled';
          setDenied(false);
        }
        return { ...selection, denied };
      });
    try {
      const html = draw(client, {
        id: empty.id,
        get status() {
          return status;
        },
        liquidity: { current: saved, openedVersion: null, history: [saved] },
      });
      expect(byTestId(html, 'market-liquidity-dialog')).toBeDefined();
      expect(byTestId(html, 'refusal')?.text).toBe(copy.marketLiquidityStale);
      expect(byTestId(html, 'description')?.text).not.toContain(copy.marketLiquidityScheduledNote);
      expect(byTestId(html, 'market-liquidity-input-budgetCoin')?.attributes).toHaveProperty(
        'disabled',
      );
      expect(byTestId(html, 'confirm')?.attributes).toHaveProperty('disabled');
    } finally {
      retry.mockRestore();
      client.clear();
    }
  });

  it.each([401, 403])(
    'offers a non-sensitive retry after %i and reopens only on a fresh preset response',
    async (status) => {
      const client = getQueryClient();
      const key = liquidityPresetsKey('admin-a');
      const forbidden = new ApiError(status, {
        code: status === 401 ? 'UNAUTHENTICATED' : 'FORBIDDEN',
        message: 'denied',
      });
      const refused = (error: Error) =>
        client.fetchQuery({
          queryKey: key,
          queryFn: () => Promise.reject(error),
          retry: false,
          staleTime: 0,
        });
      try {
        client.setQueryData(['me'], { id: 'admin-a', profile: { role: 'admin' } });
        client.setQueryData(liquidityDefaultsKey('admin-a'), defaults);
        client.setQueryData(key, [{ ...standard, name: '비공개 설정' }]);
        for (const error of [forbidden, new Error('offline')]) {
          await expect(refused(error)).rejects.toBe(error);
          const retry = draw(client);
          expect(byTestId(retry, 'market-liquidity-access')).toBeDefined();
          expect(byTestId(retry, 'confirm')?.text).toBe(copy.retry);
          expect(byTestId(retry, 'market-liquidity-dialog')).toBeUndefined();
          expect(byTestId(retry, 'market-liquidity-preset')).toBeUndefined();
          expect(byTestId(retry, 'market-liquidity-reason')).toBeUndefined();
          expect(retry).not.toContain('비공개 설정');
        }
        await client.fetchQuery({
          queryKey: key,
          staleTime: 0,
          queryFn: () =>
            Promise.resolve([
              { ...standard, settings: { ...standard.settings, budgetCoin: '76543' } },
            ]),
        });
        const restored = draw(client);
        expect(byTestId(restored, 'market-liquidity-access')).toBeUndefined();
        expect(byTestId(restored, 'market-liquidity-input-budgetCoin')?.attributes.value).toBe(
          '76543',
        );
      } finally {
        client.clear();
      }
    },
  );

  it('does not copy another operator’s query and offers direct input while a read is pending', () => {
    const client = clientFor('admin-b');
    try {
      client.setQueryData(liquidityDefaultsKey('admin-a'), defaults);
      const html = draw(client);
      expect(byTestId(html, 'market-liquidity-input-budgetCoin')?.attributes.value).toBe('');
      expect(html).toContain(copy.marketLiquidityDefaultsLoading);
      expect(html).toContain(copy.marketLiquidityDefaultsManual);
      expect(byTestId(html, 'confirm')?.attributes).toHaveProperty('disabled');
    } finally {
      client.clear();
    }
  });
  it('reports initial GET503 as unavailable, with retry and manual entry instead of pretending every default is undecided', async () => {
    const client = clientFor();
    try {
      const error = new ApiError(503, { code: 'INTERNAL', message: 'unavailable' });
      await expect(
        client.fetchQuery({
          queryKey: liquidityDefaultsKey('admin-a'),
          queryFn: () => Promise.reject(error),
        }),
      ).rejects.toBe(error);
      const html = draw(client);
      expect(html).toContain(copy.marketLiquidityDefaultsFailed);
      expect(byTestId(html, 'market-liquidity-defaults-retry')?.text).toBe(copy.retry);
      expect(html).toContain(copy.marketLiquidityDefaultsManual);
      expect(byTestId(html, 'market-liquidity-defaults')).toBeUndefined();
      expect(byTestId(html, 'confirm')?.attributes).toHaveProperty('disabled');
    } finally {
      client.clear();
    }
  });
});
