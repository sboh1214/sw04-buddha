import { ChakraProvider } from '@chakra-ui/react';
import { InfiniteQueryObserver, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { CONTROL_KEY, controlDetailKey } from '@/hooks/use-market-maker-controls';
import { adminMarketMakerKey } from '@/hooks/use-admin-market-maker';
import { makerMetricsKey } from '@/hooks/use-market-maker-metrics';
import { ApiError, type AdminMarket, type AdminMarketMaker } from '@/lib/api';
import { getQueryClient } from '@/lib/query-client';
import { marketMaker } from '@/test/market-maker';
import { makerMetrics } from '@/test/market-maker-metrics';
import { makerControlApproved, makerControlRequest } from '@/test/market-maker-control';
import { byTestId, renderWithQueries } from '@/test/render';
import { system } from '@/theme/system';
import {
  CurrentMakerOperation,
  type ObservedMakerOperation,
} from '../../market-makers/maker-operation';
import type * as Dialogs from './market-review-dialogs';
import { MarketMakerPanel } from './market-maker-panel';
import {
  ControlDecisionDialog,
  ControlRequestFacts,
  MarketMakerControlInbox,
  MarketMakerControlsPanel,
  RequestDialog,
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
function draw(
  client: QueryClient,
  action: 'approve' | 'reject' | 'retract' = 'approve',
  panel?: AdminMarketMaker['operation'],
) {
  return renderToStaticMarkup(
    <ChakraProvider value={system}>
      <QueryClientProvider client={client}>
        <CurrentMakerOperation.Provider value={panel}>
          <ControlDecisionDialog
            marketId={marketMaker.marketId}
            id={makerControlRequest.id}
            action={action}
            onClose={() => undefined}
          />
        </CurrentMakerOperation.Provider>
      </QueryClientProvider>
    </ChakraProvider>,
  );
}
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
        { ...stopped, stageSettings: { ...stopped.stageSettings, status: 'undecided' } },
        'open',
      ),
    ).toEqual(neither);
    for (const maker of [marketMaker, stopped]) {
      for (const operation of [
        { state: 'ended', fault: null, trialRequired: false },
        { state: null, fault: null, trialRequired: false, controlGeneration: '900' },
        { state: 'fault', fault: 'ledger_failure', trialRequired: true },
        { state: 'fault', fault: 'assets', trialRequired: true },
        { state: 'fault', fault: 'ledger_hold', trialRequired: true },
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
        <RequestDialog
          target={{ kind: 'request', action: 'settings', maker: base }}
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
  it('renders recorded settings without inferring new optional fields on legacy pending requests (#426)', () => {
    const facts = (
      request: typeof makerControlRequest,
      extra: {
        b?: number;
        supplyIncreaseCap?: number;
        supplyDecreaseCap?: number;
        trialCap?: number;
      },
    ) =>
      renderWithQueries(
        <ControlRequestFacts
          request={{
            ...request,
            payload: {
              ...request.payload,
              change: {
                action: 'settings',
                settings: { maxLossCoin: '450', levels: 3, quantity: 10, safetyTicks: 1, ...extra },
              },
            },
          }}
        />,
        [],
      );
    const pending = facts(makerControlRequest, {});
    expect(pending).toContain(copy.makerControlsPending);
    expect(pending).toContain('450');
    expect(pending).not.toContain(copy.makerSettingsIncreaseCap);
    expect(pending).not.toContain(copy.marketLiquidityTrialCap);
    const applied = facts(makerControlApproved, {
      supplyIncreaseCap: 36,
      supplyDecreaseCap: 21,
      trialCap: 8,
    });
    expect(applied).toContain(`${copy.makerSettingsIncreaseCap} 36`);
    expect(applied).toContain(`${copy.makerSettingsDecreaseCap} 21`);
    expect(applied).toContain(`${copy.marketLiquidityTrialCap} 8`);
    expect(facts(makerControlApproved, { b: 127 })).toContain(`${copy.makerControlsCurve} 127`);
  });
  describe('single-administrator trial (#420)', () => {
    const operation = {
      state: 'fault',
      fault: 'retry_exhausted',
      trialRequired: true,
      incidentKey: 'a'.repeat(64),
    } as const;
    const maker = {
      ...marketMaker,
      config: { ...marketMaker.config!, m15Rules: true, trialCap: 5 },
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
      const paused = { state: 'fault', fault: 'ledger_hold', trialRequired: true } as const;
      for (const stale of [
        controls(maker, paused),
        controls({ ...maker, operation: paused }),
        controls({ ...maker, config: { ...maker.config, trialCap: null } }),
        controls({ ...maker, stageSettings: { ...maker.stageSettings, status: 'undecided' } }),
        controls(maker, { ...operation, incidentKey: 'f'.repeat(64) }),
      ]) {
        expect(byTestId(stale, 'maker-trial-open')).toBeUndefined();
        expect(byTestId(stale, 'maker-control-open-resume')?.attributes).toHaveProperty('disabled');
      }
      const stopped = controls({
        ...maker,
        operation: { state: 'manual_stop', fault: null, trialRequired: false },
      });
      expect(
        byTestId(
          controls(maker, { state: 'manual_stop', fault: null, trialRequired: false }),
          'maker-control-open-resume',
        )?.attributes,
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
      const passed = { state: 'trial', fault: null, trialRequired: false, trial } as const;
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
        { ...passed, trial: { ...trial, observation: undefined } },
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
        { ...reviewed, config: { ...reviewed.config, m15Rules: false } },
        { ...reviewed, config: { ...reviewed.config, trialCap: null } },
        { ...reviewed, runtime: { ...reviewed.runtime, desiredEnabled: false } },
        { ...reviewed, readiness: { blockers: ['ledger_hold' as const] } },
        { ...reviewed, readiness: { blockers: ['market_not_open' as const] } },
        { ...reviewed, stageSettings: { ...reviewed.stageSettings, status: 'undecided' as const } },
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
      stageStatus: AdminMarketMaker['stageSettings']['status'] | 'unavailable',
      asOf: string,
      controlStatus: AdminMarketMaker['stageSettings']['status'] = 'ready',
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
                stageSettings: { ...maker.stageSettings, status: controlStatus },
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
      const client = new QueryClient();
      try {
        client.setQueryData(['me'], { id: 'admin-b' });
        const key = controlDetailKey('admin-b', maker.marketId, makerControlRequest.id);
        const request = {
          ...makerControlRequest,
          payload: { ...makerControlRequest.payload, change: { action: 'resume' } },
        };
        const manual = { state: 'manual_stop', fault: null, trialRequired: false } as const;
        client.setQueryData(key, { request, marketMaker: maker });
        expect(draw(client)).toContain(copy.makerControlsChanged);
        expect(draw(client, 'approve', manual)).toContain(copy.makerControlsChanged);
        client.setQueryData(key, {
          request,
          marketMaker: { ...maker, operation: manual },
        });
        expect(draw(client, 'approve', operation)).toContain(copy.makerControlsChanged);
        expect(draw(client, 'approve', manual)).not.toContain(copy.makerControlsChanged);
      } finally {
        client.clear();
      }
    });
  });
  it.each(['settings', 'increase'] as const)(
    'discloses cancellation and FIFO loss when requesting and approving %s',
    (action) => {
      const request = renderWithQueries(
        <RequestDialog
          target={{ kind: 'request', action, maker: marketMaker }}
          status="open"
          onClose={() => undefined}
        />,
        [
          [['me'], { id: 'admin-a' }],
          [adminMarketMakerKey(marketMaker.marketId), marketMaker],
        ],
      );
      const client = new QueryClient();
      try {
        client.setQueryData(['me'], { id: 'admin-b' });
        const change =
          action === 'settings'
            ? {
                action,
                settings: { maxLossCoin: '450', levels: 3, quantity: 10, safetyTicks: 1 },
              }
            : {
                action,
                additionalCoin: '100',
                demand: {
                  from: '2026-11-01T01:00:00.000Z',
                  to: '2026-11-02T01:00:00.000Z',
                  independentParticipants: '독립',
                  bidirectionalTrading: '양방향',
                  actualDemand: '수요',
                },
              };
        client.setQueryData(
          controlDetailKey('admin-b', marketMaker.marketId, makerControlRequest.id),
          {
            request: {
              ...makerControlRequest,
              payload: { ...makerControlRequest.payload, change },
            },
            marketMaker,
          },
        );
        for (const html of [request, draw(client)]) {
          expect(html).toContain('봇 미체결 주문을 모두 취소');
          expect(html).toContain('대기 순서를 잃고');
          expect(html).toContain('다시 게시할 때까지');
          expect(html).not.toContain(copy.makerControlsUnsupported);
        }
        expect(draw(client, 'reject')).not.toContain('대기 순서를 잃고');
      } finally {
        client.clear();
      }
    },
  );

  it('keeps pending extended settings readable for rejection or retraction only', () => {
    const request = {
      ...makerControlRequest,
      payload: {
        ...makerControlRequest.payload,
        change: {
          action: 'settings' as const,
          settings: { maxLossCoin: '500', levels: 3, quantity: 10, safetyTicks: 1, trialCap: 7 },
        },
      },
    };
    const page = { pages: [{ items: [request], nextCursor: null }], pageParams: [undefined] };
    for (const operator of ['admin-a', 'admin-b']) {
      const html = renderWithQueries(<MarketMakerControlInbox />, [
        [['me'], { id: operator }],
        [[...CONTROL_KEY, operator, undefined, 'list', false], page],
      ]);
      expect(html).toContain(copy.makerControlsUnsupported);
      expect(html).toContain(`${copy.marketLiquidityTrialCap} 7`);
      expect(html).not.toContain(copy.makerControlsApprove);
      expect(html).toContain(
        `>${operator === 'admin-a' ? copy.makerControlsRetract : copy.makerControlsReject}</button>`,
      );
    }
    const client = new QueryClient();
    try {
      client.setQueryData(['me'], { id: 'admin-b' });
      client.setQueryData(controlDetailKey('admin-b', marketMaker.marketId, request.id), {
        request,
        marketMaker,
      });
      const dialog = draw(client);
      expect(dialog).toContain(copy.makerControlsUnsupported);
      expect(byTestId(dialog, 'confirm')?.attributes).toHaveProperty('disabled');
      expect(dialog).not.toContain(copy.makerControlsEffectSettings);
    } finally {
      client.clear();
    }
  });
  it.each(['market', 'history', 'inbox'] as const)(
    'keeps the %s rows and a retryable notice at the failed next-page button',
    async (location) => {
      const client = getQueryClient();
      client.setDefaultOptions({
        // Render the already mounted list after its failed more, without starting a new mount refetch.
        queries: { retry: false, retryOnMount: false, refetchOnMount: false, staleTime: Infinity },
      });
      client.setQueryData(['me'], { id: 'admin-b' });
      client.setQueryData(adminMarketMakerKey(marketMaker.marketId), marketMaker);
      const key =
        location === 'history'
          ? [...CONTROL_KEY, 'admin-b', marketMaker.marketId, 'history']
          : [
              ...CONTROL_KEY,
              'admin-b',
              location === 'inbox' ? undefined : marketMaker.marketId,
              'list',
              false,
            ];
      const item = location === 'history' ? makerControlApproved.execution! : makerControlRequest;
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
              {location === 'inbox' ? (
                <MarketMakerControlInbox />
              ) : (
                <MarketMakerControlsPanel
                  market={{ id: marketMaker.marketId, status: 'open' } as AdminMarket}
                />
              )}
            </QueryClientProvider>
          </ChakraProvider>,
        ).replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, '');
      const notice = `maker-controls-${location === 'market' ? 'requests' : location}-more-failed`;
      try {
        await observer.fetchNextPage();
        expect(observer.getCurrentResult().isFetchNextPageError).toBe(true);
        let html = drawList();
        expect(html).toContain(location === 'history' ? '1 → 2' : makerControlRequest.reason);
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
        expect(html).toContain(location === 'history' ? '1 → 2' : makerControlRequest.reason);
      } finally {
        unsubscribe();
        client.clear();
      }
    },
  );
  it('keeps first503 retryable with disabled decisions and no false missing claim', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, retryOnMount: false } },
    });
    try {
      client.setQueryData(['me'], { id: 'admin-b' });
      await expect(
        client.fetchQuery({
          queryKey: controlDetailKey('admin-b', marketMaker.marketId, makerControlRequest.id),
          queryFn: () =>
            Promise.reject(new ApiError(503, { code: 'INTERNAL', message: 'unavailable' })),
        }),
      ).rejects.toBeDefined();
      const html = draw(client);
      expect(html).toContain(copy.makerControlsReadFailed);
      expect(html).toContain(copy.retry);
      expect(html).not.toContain(copy.makerControlsNotFound);
      expect(byTestId(html, 'confirm')?.attributes).toHaveProperty('disabled');
    } finally {
      client.clear();
    }
  });
  it('preserves fixed request facts on failed refresh and blocks approval', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, retryOnMount: false } },
    });
    try {
      client.setQueryData(['me'], { id: 'admin-b' });
      const key = controlDetailKey('admin-b', marketMaker.marketId, makerControlRequest.id);
      client.setQueryData(key, { request: makerControlRequest, marketMaker });
      await expect(
        client.fetchQuery({ queryKey: key, queryFn: () => Promise.reject(new Error('offline')) }),
      ).rejects.toThrow('offline');
      const html = draw(client);
      expect(html).toContain(makerControlRequest.reason);
      expect(html).toContain(copy.makerControlsReadFailed);
      expect(byTestId(html, 'confirm')?.attributes).toHaveProperty('disabled');
    } finally {
      client.clear();
    }
  });
  it('permits own retraction of stale requests while an approval remains disabled', () => {
    const client = new QueryClient();
    try {
      client.setQueryData(['me'], { id: 'admin-a' });
      client.setQueryData(
        controlDetailKey('admin-a', marketMaker.marketId, makerControlRequest.id),
        {
          request: makerControlRequest,
          marketMaker: {
            ...marketMaker,
            runtime: { ...marketMaker.runtime!, controlGeneration: '2' },
          },
        },
      );
      expect(byTestId(draw(client, 'retract'), 'confirm')?.attributes).not.toHaveProperty(
        'disabled',
      );
      expect(byTestId(draw(client, 'approve'), 'confirm')?.attributes).toHaveProperty('disabled');
    } finally {
      client.clear();
    }
  });
});
