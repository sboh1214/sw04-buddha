import { MARKET_MAKER_HALT_AT_BP_SETTING } from '@buddha/shared';
import { ChakraProvider } from '@chakra-ui/react';
import { InfiniteQueryObserver, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { CONTROL_KEY } from '@/hooks/use-market-maker-controls';
import { adminMarketMakerKey } from '@/hooks/use-admin-market-maker';
import { makerMetricsKey } from '@/hooks/use-market-maker-metrics';
import type { AdminMarket, AdminMarketMaker } from '@/lib/api';
import { getQueryClient } from '@/lib/query-client';
import { idleOperation, marketMaker } from '@/test/market-maker';
import { makerMetrics } from '@/test/market-maker-metrics';
import { makerExecution } from '@/test/market-maker-control';
import { byId, byTestId, renderWithQueries } from '@/test/render';
import { system } from '@/theme/system';
import {
  CurrentMakerOperation,
  type ObservedMakerOperation,
} from '../../market-makers/maker-operation';
import type * as Dialogs from './market-review-dialogs';
import { MarketMakerPanel } from './market-maker-panel';
import {
  ControlDialog,
  MarketMakerControlsPanel,
  expansionBaseChanged,
  trialApprovalSnapshot,
  trialBaseChanged,
} from './market-maker-controls';
vi.mock('./market-review-dialogs', async (importOriginal) => {
  const original = await importOriginal<typeof Dialogs>();
  return {
    ...original,
    ReviewDialogShell: (props: ComponentProps<typeof Dialogs.ReviewDialogShell>) => (
      <section>
        <p>{props.body}</p>
        {props.children}
        {props.refusal && <p>{props.refusal}</p>}
        <button data-testid="confirm" disabled={props.confirmDisabled}>
          {props.confirmLabel}
        </button>
      </section>
    ),
  };
});
describe('control dialog read and stale boundaries', () => {
  it('only allows immediate switches in an eligible market and direction (#422)', () => {
    const switches = (
      data: AdminMarketMaker,
      status: AdminMarket['status'],
      operator = true,
      observed?: ObservedMakerOperation,
    ) => {
      const html = renderWithQueries(
        <CurrentMakerOperation.Provider value={observed}>
          <MarketMakerControlsPanel market={{ id: marketMaker.marketId, status } as AdminMarket} />
        </CurrentMakerOperation.Provider>,
        [
          [['me'], operator ? { id: 'admin-b' } : null],
          [adminMarketMakerKey(marketMaker.marketId), data],
        ],
      );
      const enabled = (action: 'stop' | 'resume') =>
        !Object.hasOwn(byTestId(html, `maker-control-open-${action}`)!.attributes, 'disabled');
      return { stop: enabled('stop'), resume: enabled('resume') };
    };
    const stopped = { ...marketMaker, runtime: { ...marketMaker.runtime!, desiredEnabled: false } };
    const neither = { stop: false, resume: false };
    expect(switches(marketMaker, 'open')).toEqual({ stop: true, resume: false });
    expect(switches(marketMaker, 'paused')).toEqual({ stop: true, resume: false });
    expect(switches(stopped, 'open')).toEqual({ stop: false, resume: true });
    expect(switches(stopped, 'paused')).toEqual(neither);
    expect(switches({ ...stopped, readiness: { blockers: ['market_not_open'] } }, 'open')).toEqual(
      neither,
    );
    expect(
      switches({ ...marketMaker, readiness: { blockers: ['market_not_open'] } }, 'paused'),
    ).toEqual({ stop: true, resume: false });
    expect(
      switches(
        {
          ...stopped,
          settings: { status: 'undecided', keys: ['realtime.bot_order_ttl_seconds'] },
        },
        'open',
      ),
    ).toEqual(neither);
    for (const maker of [marketMaker, stopped]) {
      for (const operation of [
        { ...idleOperation, state: 'ended' },
        { ...idleOperation, controlGeneration: '900' },
        { ...idleOperation, state: 'fault', fault: 'ledger_failure', trialRequired: true },
        { ...idleOperation, state: 'fault', fault: 'assets', trialRequired: true },
        { ...idleOperation, state: 'fault', fault: 'ledger_hold', trialRequired: true },
      ] as const) {
        expect(switches(maker, 'open', true, operation)).toEqual(neither);
        if (operation.fault === 'assets')
          expect(switches({ ...maker, operation }, 'open')).toEqual(neither);
      }
      expect(switches(maker, 'open', false)).toEqual(neither);
      expect(switches(maker, 'closed')).toEqual(neither);
      expect(switches({ ...maker, readiness: { blockers: ['ledger_hold'] } }, 'open')).toEqual(
        neither,
      );
    }
  });
  it('permits settings on paused markets, separates funding and links to global settings (#426)', () => {
    const panel = (status: AdminMarket['status'], data = marketMaker, operator = true) => {
      const html = renderWithQueries(
        <MarketMakerControlsPanel market={{ id: marketMaker.marketId, status } as AdminMarket} />,
        [
          [['me'], operator ? { id: 'admin-b' } : null],
          [adminMarketMakerKey(marketMaker.marketId), data],
        ],
      );
      expect(html).toContain('href="/admin/settings"');
      const enabled = (action: 'settings' | 'increase') =>
        !Object.hasOwn(byTestId(html, `maker-control-open-${action}`)!.attributes, 'disabled');
      return { settings: enabled('settings'), increase: enabled('increase') };
    };
    expect(panel('open')).toEqual({ settings: true, increase: true });
    expect(panel('paused')).toEqual({ settings: true, increase: false });
    const neither = { settings: false, increase: false };
    expect(panel('closed')).toEqual(neither);
    expect(panel('open', marketMaker, false)).toEqual(neither);
    expect(panel('paused', { ...marketMaker, readiness: { blockers: ['ledger_hold'] } })).toEqual(
      neither,
    );
  });
  it('offers no increase while a needed setting is undecided or wrong, and names it', () => {
    const panel = (
      settings: AdminMarketMaker['settings'],
      status: AdminMarket['status'] = 'open',
      data: Partial<AdminMarketMaker> = {},
    ) => {
      const html = renderWithQueries(
        <MarketMakerControlsPanel market={{ id: marketMaker.marketId, status } as AdminMarket} />,
        [
          [['me'], { id: 'admin-b' }],
          [adminMarketMakerKey(marketMaker.marketId), { ...marketMaker, ...data, settings }],
        ],
      );
      const button = (action: 'settings' | 'increase') =>
        byTestId(html, `maker-control-open-${action}`)!.attributes;
      return {
        settings: !Object.hasOwn(button('settings'), 'disabled'),
        increase: !Object.hasOwn(button('increase'), 'disabled'),
        reason: byId(html, button('increase')['aria-describedby'] ?? '')?.text,
      };
    };
    const { key: halt, label } = MARKET_MAKER_HALT_AT_BP_SETTING;
    const reason = `${copy.makerControlsSettingsMissing} (${label})`;
    for (const status of ['undecided', 'invalid'] as const)
      expect(panel({ status, keys: [halt] })).toEqual({ settings: true, increase: false, reason });
    expect(panel({ status: 'ready', keys: [] })).toEqual({ settings: true, increase: true });
    // Nothing the settings could change: the market itself allows no increase.
    const undecided = { status: 'undecided', keys: [halt] } as const;
    expect(panel({ ...undecided, keys: [halt] }, 'paused')).toEqual({
      settings: true,
      increase: false,
    });
    expect(panel({ ...undecided, keys: [halt] }, 'open', { controlWindowOpen: false })).toEqual({
      settings: false,
      increase: false,
    });
  });
  it('shows the exact pinned settings version and generation even if a new read advances either (#426)', () => {
    const base: AdminMarketMaker = {
      ...marketMaker,
      config: { ...marketMaker.config!, version: 7 },
      runtime: { ...marketMaker.runtime!, controlGeneration: '9007199254740993' },
    };
    for (const current of [
      base,
      { ...base, config: { ...base.config!, version: 8 } },
      { ...base, runtime: { ...base.runtime!, controlGeneration: '9007199254740994' } },
    ]) {
      const html = renderWithQueries(
        <ControlDialog
          target={{ kind: 'control', action: 'settings', maker: base }}
          status="open"
          onClose={() => undefined}
        />,
        [
          [['me'], { id: 'admin-b' }],
          [adminMarketMakerKey(base.marketId), current],
        ],
      );
      expect(byTestId(html, 'maker-settings-base')?.text).toBe(
        '설정 버전: 7 · 운영 세대: 9007199254740993',
      );
      expect(html.includes(copy.makerSwitchChanged)).toBe(current !== base);
    }
  });
  describe('single-administrator trial (#420)', () => {
    const operation = {
      ...idleOperation,
      state: 'fault',
      fault: 'retry_exhausted',
      trialRequired: true,
      incidentKey: 'a'.repeat(64),
    } as const;
    const maker = {
      ...marketMaker,
      config: marketMaker.config!,
      runtime: { ...marketMaker.runtime!, desiredEnabled: false },
      operation,
    };
    const controls = (data: AdminMarketMaker, latest?: ObservedMakerOperation) =>
      renderWithQueries(
        <CurrentMakerOperation.Provider value={latest}>
          <MarketMakerControlsPanel
            market={{ id: maker.marketId, status: 'open' } as AdminMarket}
          />
        </CurrentMakerOperation.Provider>,
        [
          [['me'], { id: 'admin-b' }],
          [adminMarketMakerKey(maker.marketId), data],
        ],
      );
    it('only offers a server-eligible trial and blocks ordinary resume while recovery is required', () => {
      const html = controls(maker);
      expect(byTestId(html, 'maker-trial-open')?.text).toBe(copy.makerTrialApprove);
      expect(byTestId(html, 'maker-control-open-resume')?.attributes).toHaveProperty('disabled');
      expect(html).not.toContain(operation.incidentKey);
      const paused = {
        ...idleOperation,
        state: 'fault',
        fault: 'ledger_hold',
        trialRequired: true,
      } as const;
      const manual = { ...idleOperation, state: 'manual_stop' } as const;
      for (const stale of [
        controls(maker, paused),
        controls({ ...maker, operation: paused }),
        controls({
          ...maker,
          settings: { status: 'undecided', keys: ['market_maker.halt_at_bp'] },
        }),
        controls(maker, { ...operation, incidentKey: 'f'.repeat(64) }),
      ]) {
        expect(byTestId(stale, 'maker-trial-open')).toBeUndefined();
        expect(byTestId(stale, 'maker-control-open-resume')?.attributes).toHaveProperty('disabled');
      }
      const stopped = controls({ ...maker, operation: manual });
      expect(
        byTestId(controls(maker, manual), 'maker-control-open-resume')?.attributes,
      ).toHaveProperty('disabled');
      expect(byTestId(stopped, 'maker-trial-open')).toBeUndefined();
      expect(byTestId(stopped, 'maker-control-open-resume')?.attributes).not.toHaveProperty(
        'disabled',
      );
    });
    it('offers expansion only for a current pass and freezes the reviewed policy and trial (#421)', () => {
      const observation = {
        status: 'passed',
        startedAt: '2026-12-14T01:00:00.000Z',
        deadline: '2026-12-14T01:01:00.000Z',
        totalQty: '10',
        netQty: '0',
        minQty: 10,
        biasBp: 0,
        windowSeconds: 60,
      } as const;
      const trial = { limitQty: 5, filledQty: 5, liveQty: 0, remainingQty: 0, observation };
      const passed = { ...idleOperation, state: 'trial', trial } as const;
      const reviewed = {
        ...maker,
        runtime: { ...maker.runtime, desiredEnabled: true },
        operation: passed,
      };
      const open = 'maker-trial-expand-open';
      expect(byTestId(controls(reviewed), open)?.text).toBe(copy.makerTrialExpand);
      expect(
        byTestId(controls(reviewed, { ...passed, controlGeneration: '2' }), open),
      ).toBeUndefined();
      expect(expansionBaseChanged(reviewed, reviewed)).toBe(false);
      expect(
        expansionBaseChanged(reviewed, {
          ...reviewed,
          operation: {
            ...passed,
            trial: { ...trial, observation: { ...observation, totalQty: '11', netQty: '1' } },
          },
        }),
      ).toBe(false);
      for (const stale of [
        { ...passed, trial: { ...trial, observation: null } },
        { ...passed, trial: { ...trial, observation: { ...observation, status: 'waiting' } } },
        { ...passed, trial: { ...trial, observation: { ...observation, status: 'observing' } } },
        { ...passed, trial: { ...trial, observation: { ...observation, status: 'expired' } } },
        { ...passed, state: 'manual_stop' },
        operation,
      ] as const) {
        expect(byTestId(controls(reviewed, stale), open)).toBeUndefined();
        expect(byTestId(controls({ ...reviewed, operation: stale }, passed), open)).toBeUndefined();
        expect(expansionBaseChanged(reviewed, { ...reviewed, operation: stale })).toBe(true);
      }
      for (const data of [
        { ...reviewed, runtime: { ...reviewed.runtime, desiredEnabled: false } },
        { ...reviewed, readiness: { blockers: ['ledger_hold' as const] } },
        { ...reviewed, readiness: { blockers: ['market_not_open' as const] } },
        { ...reviewed, settings: { status: 'undecided' as const, keys: [] } },
      ])
        expect(byTestId(controls(data), open)).toBeUndefined();
      for (const changed of [
        undefined,
        { ...reviewed, marketId: 'other' },
        { ...reviewed, config: { ...reviewed.config, version: 2 } },
        { ...reviewed, config: { ...reviewed.config, trialCap: 6 } },
        { ...reviewed, runtime: { ...reviewed.runtime, controlGeneration: '2' } },
        {
          ...reviewed,
          operation: {
            ...passed,
            trial: { ...trial, observation: { ...observation, minQty: 12 } },
          },
        },
      ])
        expect(expansionBaseChanged(reviewed, changed)).toBe(true);
    });
    it('trusts recovered maker eligibility over a cached pause but never over a newer pause or an active hold', () => {
      const at = (seconds: number) => new Date(1000 * seconds).toISOString();
      const paused = { id: maker.marketId, status: 'paused', updatedAt: at(10) } as AdminMarket;
      const recovered = {
        ...maker,
        operationAsOf: at(11),
        runtime: { ...maker.runtime, desiredEnabled: true },
        operation: { ...operation, state: null, fault: null },
      };
      const approve = (data: AdminMarketMaker) =>
        byTestId(
          renderWithQueries(<MarketMakerControlsPanel market={paused} />, [
            [['me'], { id: 'admin-b' }],
            [adminMarketMakerKey(maker.marketId), data],
          ]),
          'maker-trial-open',
        );
      expect(approve(recovered)?.text).toBe(copy.makerTrialApprove);
      expect(approve({ ...recovered, operationAsOf: at(9) })).toBeUndefined();
      expect(approve({ ...recovered, operationAsOf: at(10) })).toBeUndefined();
      for (const blocker of ['market_not_open', 'ledger_hold'] as const) {
        const unavailable = { ...recovered, readiness: { blockers: [blocker] } };
        expect(approve(unavailable)).toBeUndefined();
        expect(byTestId(controls(unavailable), 'maker-trial-open')).toBeUndefined();
      }
      // Exhausting retries disables ordinary quoting. The trial is how the maker recovers.
      expect(
        byTestId(controls({ ...maker, readiness: { blockers: ['disabled'] } }), 'maker-trial-open')
          ?.text,
      ).toBe(copy.makerTrialApprove);
    });
    const market = { id: maker.marketId, status: 'open' } as AdminMarket;
    const trialButton = (
      controlGeneration: string,
      stageStatus: AdminMarketMaker['settings']['status'] | 'unavailable',
      asOf: string,
      controlStatus: AdminMarketMaker['settings']['status'] = 'ready',
    ) =>
      byTestId(
        renderWithQueries(
          <MarketMakerPanel marketId={maker.marketId}>
            <MarketMakerControlsPanel market={market} />
          </MarketMakerPanel>,
          [
            [['me'], { id: 'admin-b' }],
            [
              adminMarketMakerKey(maker.marketId),
              {
                ...maker,
                runtime: { ...maker.runtime, controlGeneration },
                settings: { status: controlStatus, keys: [] },
                operationAsOf: '2026-12-10T00:00:02.000Z',
              },
            ],
            [
              makerMetricsKey('admin-b', maker.marketId),
              {
                ...makerMetrics,
                status: 'open',
                operation,
                operationControlGeneration: '2',
                asOf,
                risk:
                  stageStatus === 'unavailable'
                    ? { kind: 'unavailable', reason: 'no_config' }
                    : { ...makerMetrics.risk, stageStatus },
              },
            ],
          ],
        ),
        'maker-trial-open',
      );
    const earlier = '2026-12-10T00:00:01.000Z';
    const later = '2026-12-10T00:00:03.000Z';
    it('withdraws the dialog snapshot when metrics see the same incident in a later control generation', () => {
      expect(trialButton('1', 'ready', earlier)).toBeUndefined();
      expect(trialButton('2', 'ready', earlier)?.text).toBe(copy.makerTrialApprove);
      const current = trialApprovalSnapshot(market, maker, {
        ...operation,
        controlGeneration: '2',
      });
      expect(trialBaseChanged(maker, current)).toBe(true);
    });
    it('requires both equally dated stage observations to permit approval', () => {
      const same = '2026-12-10T00:00:02.000Z';
      expect(trialButton('2', 'invalid', same)).toBeUndefined();
      expect(trialButton('2', 'ready', same, 'invalid')).toBeUndefined();
      expect(trialButton('2', 'ready', same)?.text).toBe(copy.makerTrialApprove);
    });
    it('uses the newest risk stage for a trial even if the incident and generation stay unchanged', () => {
      for (const status of ['undecided', 'invalid', 'unavailable'] as const) {
        expect(trialButton('2', status, later)).toBeUndefined();
        expect(trialButton('2', status, earlier)?.text).toBe(copy.makerTrialApprove);
      }
      expect(trialButton('2', 'ready', later)?.text).toBe(copy.makerTrialApprove);
      const current = trialApprovalSnapshot(market, maker, {
        ...operation,
        controlGeneration: maker.runtime.controlGeneration,
        stageReady: false,
      });
      expect(trialBaseChanged(maker, current)).toBe(true);
    });
    it('pins the reviewed incident even without a new control generation', () => {
      expect(trialBaseChanged(maker, maker)).toBe(false);
      for (const changed of [
        undefined,
        { ...maker, marketId: 'other' },
        { ...maker, operation: { ...operation, incidentKey: 'b'.repeat(64) } },
        { ...maker, config: { ...maker.config, version: 2 } },
        { ...maker, config: { ...maker.config, trialCap: 6 } },
        { ...maker, runtime: { ...maker.runtime, controlGeneration: '2' } },
      ])
        expect(trialBaseChanged(maker, changed)).toBe(true);
    });
    it('blocks ordinary resume if either the panel or the fresh dialog requires a trial', () => {
      const manual = { ...idleOperation, state: 'manual_stop' } as const;
      const stopped = { ...maker, operation: manual };
      const draw = (current: AdminMarketMaker, panel?: ObservedMakerOperation) =>
        renderWithQueries(
          <CurrentMakerOperation.Provider value={panel}>
            <ControlDialog
              target={{ kind: 'control', action: 'resume', maker: stopped }}
              status="open"
              onClose={() => undefined}
            />
          </CurrentMakerOperation.Provider>,
          [
            [['me'], { id: 'admin-b' }],
            [adminMarketMakerKey(maker.marketId), current],
          ],
        );
      expect(draw(maker)).toContain(copy.makerSwitchChanged);
      expect(draw(maker, manual)).toContain(copy.makerSwitchChanged);
      expect(draw(stopped, operation)).toContain(copy.makerSwitchChanged);
      expect(draw(stopped, manual)).not.toContain(copy.makerSwitchChanged);
    });
  });
  it.each(['settings', 'increase'] as const)(
    'discloses cancellation and FIFO loss, and applies %s at once',
    (action) => {
      const html = renderWithQueries(
        <ControlDialog
          target={{ kind: 'control', action, maker: marketMaker }}
          status="open"
          onClose={() => undefined}
        />,
        [
          [['me'], { id: 'admin-a' }],
          [adminMarketMakerKey(marketMaker.marketId), marketMaker],
        ],
      );
      expect(html).toContain('봇 미체결 주문을 모두 취소');
      expect(html).toContain('대기 순서를 잃고');
      expect(html).toContain('다시 게시할 때까지');
      expect(html).toContain(copy.makerSwitchImmediate);
      expect(byTestId(html, 'confirm')?.text).toBe(
        action === 'settings' ? copy.makerSettingsApply : copy.makerControlsIncrease,
      );
      expect(byTestId(html, 'confirm')?.attributes).toHaveProperty('disabled');
    },
  );
  it('closes the increase on a market paused, held, past its close or short of a setting since it was opened', () => {
    const draw = (current: AdminMarketMaker, status: AdminMarket['status'] = 'open') =>
      renderWithQueries(
        <ControlDialog
          target={{ kind: 'control', action: 'increase', maker: marketMaker }}
          status={status}
          onClose={() => undefined}
        />,
        [
          [['me'], { id: 'admin-a' }],
          [adminMarketMakerKey(marketMaker.marketId), current],
        ],
      );
    expect(draw(marketMaker)).not.toContain(copy.makerSwitchChanged);
    for (const html of [
      draw(marketMaker, 'paused'),
      draw({ ...marketMaker, controlWindowOpen: false }),
      draw({
        ...marketMaker,
        settings: { status: 'undecided', keys: [MARKET_MAKER_HALT_AT_BP_SETTING.key] },
      }),
      draw({ ...marketMaker, readiness: { blockers: ['ledger_hold'] } }),
      draw({ ...marketMaker, runtime: { ...marketMaker.runtime!, controlGeneration: '2' } }),
    ])
      expect(html).toContain(copy.makerSwitchChanged);
  });

  it('keeps the history rows and a retryable notice at the failed next-page button', async () => {
    const client = getQueryClient();
    client.setDefaultOptions({
      // Render the already mounted list after its failed more, without starting a new mount refetch.
      queries: { retry: false, retryOnMount: false, refetchOnMount: false, staleTime: Infinity },
    });
    client.setQueryData(['me'], { id: 'admin-b' });
    client.setQueryData(adminMarketMakerKey(marketMaker.marketId), marketMaker);
    const key = [...CONTROL_KEY, 'admin-b', marketMaker.marketId, 'history'];
    const item = makerExecution;
    const page = { items: [item], nextCursor: 'next' as string | null };
    let fails = true;
    const observer = new InfiniteQueryObserver(client, {
      queryKey: key,
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam }) =>
        pageParam && fails
          ? Promise.reject(new Error('next page 503'))
          : Promise.resolve(pageParam ? { items: [], nextCursor: null } : page),
      getNextPageParam: (last) => last.nextCursor ?? undefined,
      initialData: { pages: [page], pageParams: [undefined] },
    });
    const unsubscribe = observer.subscribe(() => undefined);
    const drawList = () =>
      renderToStaticMarkup(
        <ChakraProvider value={system}>
          <QueryClientProvider client={client}>
            <MarketMakerControlsPanel
              market={{ id: marketMaker.marketId, status: 'open' } as AdminMarket}
            />
          </QueryClientProvider>
        </ChakraProvider>,
      ).replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, '');
    const notice = 'maker-controls-history-more-failed';
    try {
      await observer.fetchNextPage();
      expect(observer.getCurrentResult().isFetchNextPageError).toBe(true);
      let html = drawList();
      expect(html).toContain('1 → 2');
      expect(byTestId(html, notice)?.text).toBe(copy.makerControlsReadFailed);
      expect(byTestId(html, notice)?.attributes.role).toBe('alert');
      expect(html.split(copy.makerControlsReadFailed)).toHaveLength(2);
      // A committed response updating a cached row must not hide the failed-more notice.
      client.setQueryData(key, { pages: [page], pageParams: [undefined] });
      expect(byTestId(drawList(), notice)?.text).toBe(copy.makerControlsReadFailed);
      fails = false;
      await observer.fetchNextPage();
      html = drawList();
      expect(byTestId(html, notice)).toBeUndefined();
      expect(html).toContain('1 → 2');
    } finally {
      unsubscribe();
      client.clear();
    }
  });
  it('keeps the form of a failed refresh but takes no confirmation', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, retryOnMount: false } },
    });
    try {
      client.setQueryData(['me'], { id: 'admin-b' });
      const key = adminMarketMakerKey(marketMaker.marketId);
      client.setQueryData(key, marketMaker);
      await expect(
        client.fetchQuery({ queryKey: key, queryFn: () => Promise.reject(new Error('offline')) }),
      ).rejects.toThrow('offline');
      const html = renderToStaticMarkup(
        <ChakraProvider value={system}>
          <QueryClientProvider client={client}>
            <ControlDialog
              target={{ kind: 'control', action: 'increase', maker: marketMaker }}
              status="open"
              onClose={() => undefined}
            />
          </QueryClientProvider>
        </ChakraProvider>,
      );
      expect(html).toContain(copy.makerControlsReadFailed);
      expect(html).toContain(copy.retry);
      expect(byTestId(html, 'maker-control-additionalCoin')).toBeDefined();
      expect(byTestId(html, 'confirm')?.attributes).toHaveProperty('disabled');
    } finally {
      client.clear();
    }
  });
});
