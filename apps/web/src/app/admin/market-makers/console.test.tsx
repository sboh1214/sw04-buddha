import { RELEASE_SETTING_STATUS_LABELS } from '@buddha/shared';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, it, expect, vi } from 'vitest';
import { copy } from '@/copy';
import {
  adminMakerOptions,
  consoleAccessKey,
  consoleMakerKey,
  denyConsoleAccess,
  restoreConsoleAccess,
} from '@/hooks/use-admin-market-maker';
import * as operators from '@/hooks/use-operator';
import { makerMetricsListKey, makerOverviewKey } from '@/hooks/use-market-maker-metrics';
import {
  type AdminMarketMaker,
  type AdminMarketMakerMetricsListItem as Row,
  api,
  ApiError,
} from '@/lib/api';
import { idleOperation, marketMaker } from '@/test/market-maker';
import { makerMetricsRow, makerOverview } from '@/test/market-maker-metrics';
import { byTestId, renderWithQueries } from '@/test/render';
import { AdminMarketMakersScreen, MakerMetricsRow } from './admin-market-makers';
import { MakerLimits, ReservedLossMeter } from './console-metrics';
import {
  consoleActions,
  consoleDetailState,
  consoleDialogState,
  consoleRetry,
  consoleSnapshot,
} from './console-actions';

if (makerMetricsRow.risk.kind !== 'ready') throw new Error('Expected ready risk');
const risk = { ...makerMetricsRow.risk, stage: 'normal' as const, stageStatus: 'ready' as const };
const protectedBot: Row['operation'] = {
  ...idleOperation,
  state: 'protected',
  trialRequired: true,
  incidentKey: 'a'.repeat(64),
};
const row: Row = {
  ...makerMetricsRow,
  status: 'open',
  configVersion: 1,
  risk,
  operation: protectedBot,
  operationControlGeneration: '1',
  runtime: { controlGeneration: '1', state: 'ready', desiredEnabled: true, reason: null },
};
const maker: AdminMarketMaker = { ...marketMaker, operation: protectedBot };
const stopped: Row = {
  ...row,
  operation: { ...idleOperation, state: 'manual_stop' },
  runtime: {
    controlGeneration: '1',
    desiredEnabled: false,
    state: 'stopped',
    reason: 'operator_stopped',
  },
};
const operator = 'admin';
const seed = (rows: Row[]) =>
  [
    [['me'], { id: operator, profile: { role: 'admin' } }],
    [makerOverviewKey(operator), makerOverview],
    [
      makerMetricsListKey(operator),
      { pages: [{ items: rows, nextCursor: 'more' }], pageParams: [undefined] },
    ],
  ] as const;

describe('bot console (#428)', () => {
  it('separates current usage from history, showing undecided, incomplete and persistent stop independently', () => {
    const limits = makerOverview.limits;
    const html = renderWithQueries(
      <MakerLimits
        limits={{
          ...limits,
          allocatedCoin: {
            ...limits.allocatedCoin,
            cap: '9007199254740992',
            used: '9007199254740993',
          },
          lossBudgetCoin: { ...limits.lossBudgetCoin, stopped: true, stoppedBudgetCoin: '1500' },
        }}
      />,
    );
    const read = (key: string) => byTestId(html, `maker-limit-${key}`)!.text;
    expect(read('fundedMarkets')).toContain('1 / 3');
    expect(read('fundedMarkets')).toContain(RELEASE_SETTING_STATUS_LABELS.approved);
    expect(read('allocatedCoin')).toContain(
      '9,007,199,254,740,993 Coin / 9,007,199,254,740,992 Coin',
    );
    expect(read('allocatedCoin')).toContain(copy.makerConsoleLimitReached);
    expect(read('allocatedCoin')).toContain(RELEASE_SETTING_STATUS_LABELS.proposal);
    expect(read('reservedLossCoin')).toContain(RELEASE_SETTING_STATUS_LABELS.undecided);
    expect(read('reservedLossCoin')).toContain('≥ 200 Coin / —');
    expect(read('reservedLossCoin')).toContain(copy.makerConsoleLimitPartial);
    expect(read('reservedLossCoin')).not.toContain(copy.makerConsoleLimitReached);
    expect(read('lossBudgetCoin')).toContain('300 Coin / 3,000 Coin');
    expect(read('lossBudgetCoin')).toContain('실현 손실 100 Coin');
    expect(read('lossBudgetCoin')).toContain('예약 위험 200 Coin');
    expect(read('loss-stop')).toContain('1,500 Coin');
    expect(read('loss-stop')).toContain(copy.makerConsoleLossStopped);
    const off = renderWithQueries(
      <MakerLimits
        limits={{
          ...limits,
          lossBudgetCoin: {
            ...limits.lossBudgetCoin,
            stopped: true,
            stoppedBudgetCoin: '1500',
            cap: null,
            status: 'undecided',
          },
        }}
      />,
    );
    expect(byTestId(off, 'maker-limit-loss-stop')?.text).toContain(copy.makerConsoleLossInactive);
    expect(off).not.toContain(copy.makerConsoleLossStopped);
  });

  it('calculates reserved risk from exact wire amounts, independent of holdings and current stage', () => {
    const html = renderWithQueries(
      <MakerMetricsRow
        data={{
          ...row,
          risk: {
            ...risk,
            maxLossCoin: '100000000000000000',
            reservedWorstLossCoin: '89999999999999999',
          },
        }}
      />,
    );
    expect(byTestId(html, 'maker-console-reserved-percent')?.text).toBe('89.99%');
    expect(byTestId(html, 'maker-console-meter')?.text).toContain('70.00%90.00%');
    expect(byTestId(html, 'maker-metrics-risk')?.text).toContain('20.00%');
    expect(byTestId(html, 'maker-metrics-risk')?.text).toContain(copy.makerMetricsNormal);
    const over = renderWithQueries(
      <ReservedLossMeter
        risk={{ ...risk, reservedWorstLossCoin: '600' }}
        limits={row.stageLimits}
      />,
    );
    expect(over).toContain('role="meter"');
    expect(over).toContain('aria-valuenow="100"');
    expect(over).toContain('aria-valuetext="120.00%"');
    expect(
      renderWithQueries(
        <ReservedLossMeter risk={{ ...risk, maxLossCoin: '0' }} limits={row.stageLimits} />,
      ),
    ).toEqual('');
  });

  it('marks the ratios in force and none while they are undecided', () => {
    const custom = renderWithQueries(
      <ReservedLossMeter risk={risk} limits={{ reduceAtBp: 6500, haltAtBp: 10000 }} />,
    );
    expect(byTestId(custom, 'maker-console-meter')?.text).toContain('65.00%100.00%');
    expect(custom).toContain(copy.makerConsoleMeterHint);
    const undecided = renderWithQueries(<ReservedLossMeter risk={risk} limits={null} />);
    expect(byTestId(undecided, 'maker-console-mark')).toBeUndefined();
    expect(undecided).toContain(copy.makerConsoleMeterUndecided);
    expect(undecided).not.toContain(copy.makerConsoleMeterHint);
  });

  it('uses server counts, inventory, cash and order locks without a full detail read', () => {
    const html = renderWithQueries(<AdminMarketMakersScreen />, seed([row]));
    const assets = byTestId(html, 'maker-console-inventory')?.text;
    expect(assets).toContain('YES 보유 수량 4');
    expect(assets).toContain('NO 잠긴 수량 0');
    expect(assets).toContain('가용 Coin 700 Coin');
    expect(assets).toContain('잠긴 Coin 200 Coin');
    expect(byTestId(html, 'maker-console-orders')?.text).toContain('3건 · 잔량 23계약');
    expect(html).toContain(copy.loadMore);
    expect(byTestId(html, 'maker-console-target')).toBeUndefined();
    expect(html).not.toContain(protectedBot.incidentKey);
    const inconsistent = renderWithQueries(
      <MakerMetricsRow data={{ ...row, risk: { kind: 'inconsistent', reason: 'coin_gap' } }} />,
    );
    expect(byTestId(inconsistent, 'maker-console-inventory')).toBeUndefined();
    expect(byTestId(inconsistent, 'maker-console-meter')).toBeUndefined();
    expect(inconsistent).toContain(copy.makerMetricsCoinGap);
  });

  it('offers approved paths only and keeps each operator’s detail read separate', () => {
    const marked = renderWithQueries(<AdminMarketMakersScreen />, seed([row]));
    expect(byTestId(marked, 'maker-console-trial')?.text).toBe(copy.makerTrialApprove);
    expect(byTestId(marked, 'maker-console-trial')?.attributes).not.toHaveProperty('disabled');
    expect(byTestId(marked, 'maker-console-stop')?.text).toBe(copy.makerControlsStop);
    expect(byTestId(marked, 'maker-console-resume')).toBeUndefined();
    const manual = renderWithQueries(<AdminMarketMakersScreen />, seed([stopped]));
    expect(byTestId(manual, 'maker-console-resume')?.text).toBe(copy.makerControlsResume);
    expect(byTestId(manual, 'maker-console-trial')).toBeUndefined();
    expect(
      consoleActions({ ...stopped, operation: { ...protectedBot, state: 'manual_stop' } }),
    ).toEqual([{ action: 'trial', eligible: true }]);
    expect(consoleActions({ ...row, status: 'closed' })).toEqual([]);
    expect(
      consoleActions({
        ...row,
        operation: { ...protectedBot, fault: 'ledger_hold', state: 'fault' },
      }).every((o) => !o.eligible),
    ).toBe(true);
    expect(consoleMakerKey(row.marketId, 'alice')).not.toEqual(
      consoleMakerKey(row.marketId, 'bob'),
    );
  });

  it('lets operators retry a failed next page and act on already loaded rows', () => {
    const html = renderWithQueries(<AdminMarketMakersScreen />, seed([row]), (client) => {
      // Observe the failure at rest, before the next background read starts.
      client.setQueryDefaults(makerMetricsListKey(operator), { refetchOnMount: false });
      client
        .getQueryCache()
        .find({ queryKey: makerMetricsListKey(operator) })!
        .setState({
          status: 'error',
          error: new Error('pagination'),
          fetchMeta: { fetchMore: { direction: 'forward' } },
        });
    });
    expect(byTestId(html, 'maker-metrics-more-failed')).toBeDefined();
    expect(byTestId(html, 'maker-metrics-more')?.attributes).not.toHaveProperty('disabled');
    expect(byTestId(html, 'maker-console-trial')?.attributes).not.toHaveProperty('disabled');
    expect(byTestId(html, 'maker-console-stop')?.attributes).not.toHaveProperty('disabled');
    expect(html).not.toContain(copy.adminMarketRefreshFailed);
  });

  it.each([false, true])(
    'blocks a retrying list refresh unless it is pagination (%s)',
    (append) => {
      const html = renderWithQueries(<AdminMarketMakersScreen />, seed([row]), (client) => {
        const queryKey = makerMetricsListKey(operator);
        client.setQueryDefaults(queryKey, { refetchOnMount: false });
        client
          .getQueryCache()
          .find({ queryKey })!
          .setState({
            status: 'success',
            fetchStatus: 'fetching',
            fetchFailureCount: 1,
            fetchFailureReason: new ApiError(503, undefined),
            fetchMeta: append ? { fetchMore: { direction: 'forward' } } : null,
          });
      });
      expect(html.includes(copy.adminMarketRefreshFailed)).toBe(!append);
      expect(byTestId(html, 'maker-metrics-refresh')?.attributes).toHaveProperty('disabled');
      expect(Object.hasOwn(byTestId(html, 'maker-console-stop')!.attributes, 'disabled')).toBe(
        !append,
      );
    },
  );

  it('never replaces an automatic list retry from an otherwise idle detail dialog', async () => {
    const client = new QueryClient();
    const queryKey = makerMetricsListKey(operator);
    const next = Promise.withResolvers<Row[]>();
    const read = vi
      .fn<() => Promise<Row[]>>()
      .mockRejectedValueOnce(new ApiError(503, undefined))
      .mockReturnValueOnce(next.promise);
    client.setQueryData(queryKey, [row]);
    const observer = new QueryObserver(client, {
      queryKey,
      queryFn: read,
      retry: 1,
      retryDelay: 0,
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    const detail = { fetchStatus: 'idle' as const, refetch: vi.fn(() => Promise.resolve(maker)) };
    try {
      const initial = consoleRetry(observer.getCurrentResult(), detail);
      const pending = observer.refetch();
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
      const blocked = consoleRetry(observer.getCurrentResult(), detail);
      expect(blocked.busy).toBe(true);
      blocked.retry();
      expect(detail.refetch).not.toHaveBeenCalled();
      // Even an already-dispatched click must join the pending read.
      initial.retry();
      expect(read).toHaveBeenCalledTimes(2);
      expect(observer.getCurrentResult().failureCount).toBe(1);
      next.resolve([row]);
      const success = await pending;
      expect(success.failureCount).toBe(0);
      expect(consoleRetry(success, detail).busy).toBe(false);
    } finally {
      unsubscribe();
      client.clear();
    }
  });

  it('blocks confirmation while a detail refresh retries over a good response', async () => {
    const client = new QueryClient();
    const retry = Promise.withResolvers<AdminMarketMaker>();
    const read = vi
      .fn<() => Promise<AdminMarketMaker>>()
      .mockResolvedValueOnce(maker)
      .mockRejectedValueOnce(new ApiError(503, undefined))
      .mockReturnValueOnce(retry.promise);
    const observer = new QueryObserver(client, {
      queryKey: consoleMakerKey(row.marketId, operator),
      queryFn: read,
      retry: 1,
      retryDelay: 0,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
      const polling = observer.refetch();
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3));
      const held = observer.getCurrentResult();
      expect(held.isError).toBe(false);
      expect(held.isFetchedAfterMount).toBe(true);
      expect(consoleDetailState(held)).toEqual({ ready: false, failed: true });
      retry.resolve(maker);
      expect(consoleDetailState(await polling)).toEqual({ ready: true, failed: false });
    } finally {
      unsubscribe();
      client.clear();
    }
  });

  it('persists a refused detail after eviction and does not clear a later denial on an old retry', async () => {
    const client = new QueryClient();
    const key = consoleAccessKey(operator);
    const denied = new ApiError(403, { code: 'FORBIDDEN', message: 'Revoked' });
    const get = vi.spyOn(api, 'GET').mockRejectedValueOnce(denied);
    try {
      await expect(client.fetchQuery(adminMakerOptions(row.marketId, operator))).rejects.toBe(
        denied,
      );
      client.removeQueries({ queryKey: consoleMakerKey(row.marketId, operator) });
      const first = client.getQueryData<{ denied: boolean; revision: number }>(key);
      expect(first).toMatchObject({ denied: true });
      const remount = renderWithQueries(<AdminMarketMakersScreen />, [
        ...seed([row]),
        [key, first],
      ]);
      expect(remount).toContain(copy.adminOnly);
      expect(remount).not.toContain(row.title);
      expect(byTestId(remount, 'maker-console-limits')).toBeUndefined();
      expect(client.getQueryData(consoleAccessKey('bob'))).toBeUndefined();
      denyConsoleAccess(client, operator);
      expect(restoreConsoleAccess(client, operator, first)).toBe(false);
      const next = client.getQueryData<NonNullable<typeof first>>(key);
      expect(next).toMatchObject({ denied: true });
      expect(restoreConsoleAccess(client, operator, next)).toBe(true);
      expect(client.getQueryData(key)).toMatchObject({ denied: false });
    } finally {
      get.mockRestore();
      client.clear();
    }
  });

  it('withdraws controls on a failed refresh and hides both cached reads after access denial', () => {
    const draw = (error: Error) =>
      renderWithQueries(<AdminMarketMakersScreen />, seed([row]), (client) => {
        client.setQueryDefaults(makerMetricsListKey(operator), { refetchOnMount: false });
        client
          .getQueryCache()
          .find({ queryKey: makerMetricsListKey(operator) })
          ?.setState({ status: 'error', error });
      });
    const retryable = draw(new Error('unavailable'));
    expect(retryable).toContain(copy.adminMarketRefreshFailed);
    expect(byTestId(retryable, 'maker-console-trial')?.attributes).toHaveProperty('disabled');
    // A successful page append could mask a failed refresh without ever
    // re-reading the held rows. Require a successful refresh first.
    expect(byTestId(retryable, 'maker-metrics-more')?.attributes).toHaveProperty('disabled');
    expect(byTestId(retryable, 'maker-metrics-refresh')?.attributes).not.toHaveProperty('disabled');
    const refused = draw(new ApiError(403, { code: 'FORBIDDEN', message: 'No access' }));
    expect(refused).toContain(copy.adminOnly);
    expect(refused).not.toContain(row.title);
    expect(byTestId(refused, 'maker-console-limits')).toBeUndefined();
    expect(byTestId(refused, 'maker-console-trial')).toBeUndefined();
  });

  it.each([
    new ApiError(403, { code: 'FORBIDDEN', message: 'Role revoked' }),
    new ApiError(401, { code: 'UNAUTHENTICATED', message: 'Session ended' }),
  ])(
    'discards the selected target on a refused detail read, even with a healthy list and overview',
    (error) => {
      const hold = vi.fn();
      const selected = vi
        .spyOn(operators, 'useHeldForOperator')
        .mockReturnValueOnce([{ row, action: 'trial' }, hold]);
      const key = consoleMakerKey(row.marketId, operator);
      try {
        const html = renderWithQueries(
          <AdminMarketMakersScreen />,
          [...seed([row]), [key, maker]],
          (client) => {
            client.getQueryCache().find({ queryKey: key })!.setState({ status: 'error', error });
          },
        );
        expect(hold).toHaveBeenCalledWith('denied');
        expect(html).toContain(copy.adminOnly);
        expect(html).not.toContain(row.title);
        expect(html).not.toContain(maker.config!.reason);
        expect(byTestId(html, 'maker-console-target')).toBeUndefined();
        expect(byTestId(html, 'maker-console-limits')).toBeUndefined();
        // A good cached read alone must not undo the refusal or restore a dialog.
        selected.mockReturnValueOnce(['denied', hold]);
        const retry = renderWithQueries(<AdminMarketMakersScreen />, [
          ...seed([row]),
          [key, maker],
        ]);
        expect(retry).toContain(copy.adminOnly);
        expect(retry).not.toContain(row.title);
      } finally {
        selected.mockRestore();
      }
    },
  );

  it('withdraws private readings as soon as this operator loses the admin role', () => {
    const html = renderWithQueries(<AdminMarketMakersScreen />, [
      ...seed([row]),
      [['me'], { id: operator, profile: { role: 'user' } }],
    ]);
    expect(html).toContain(copy.adminOnly);
    expect(html).not.toContain(row.title);
    expect(byTestId(html, 'maker-stop-all-open')).toBeUndefined();
  });

  it('requires the detail operation and incident to match even when a stop keeps the same generation', () => {
    const selected = { row, action: 'stop' as const };
    expect(consoleSnapshot(selected, row, maker)).toEqual(maker);
    const ordinary = { ...row, operation: idleOperation };
    expect(consoleSnapshot({ row: ordinary, action: 'stop' }, ordinary, maker)).toBeUndefined();
    for (const operation of [
      { ...protectedBot, incidentKey: 'd'.repeat(64) },
      { ...protectedBot, state: 'fault' as const },
    ]) {
      expect(consoleSnapshot(selected, row, { ...maker, operation })).toBeUndefined();
      expect(consoleSnapshot(selected, { ...row, operation }, maker)).toBeUndefined();
    }
    const idle: AdminMarketMaker = { ...maker, operation: idleOperation };
    expect(consoleSnapshot({ row: ordinary, action: 'stop' }, ordinary, idle)).toBe(idle);
  });

  it('discards matching pre-commit detail and list responses after an acknowledged control change', () => {
    const target = { row, action: 'trial' as const };
    expect(consoleDialogState(target, row, maker, maker, '1')).toEqual({
      snapshot: maker,
      base: maker,
    });
    for (const ack of ['2', '9007199254740994']) {
      expect(consoleDialogState(target, row, maker, maker, ack)).toEqual({
        snapshot: undefined,
        base: undefined,
      });
      expect(consoleDialogState(target, undefined, undefined, maker, ack).base).toBeUndefined();
    }
  });

  it('pins the control generation even after a stop/resume restores the same state', () => {
    const target = { row, action: 'stop' as const };
    const later = { ...maker, runtime: { ...maker.runtime!, controlGeneration: '3' } };
    expect(consoleSnapshot(target, row, maker)).toBe(maker);
    expect(consoleSnapshot(target, row, later)).toBeUndefined();
    expect(consoleSnapshot(target, { ...row, runtime: later.runtime }, maker)).toBeUndefined();
    expect(
      consoleSnapshot(target, { ...row, operationControlGeneration: null }, maker),
    ).toBeUndefined();
  });
  it('accepts stopping a paused bot only when both market readings still indicate paused', () => {
    const paused = { ...row, status: 'paused' as const };
    const blocked: AdminMarketMaker = { ...maker, readiness: { blockers: ['market_not_open'] } };
    expect(consoleSnapshot({ row, action: 'stop' }, row, blocked)).toBeUndefined();
    expect(consoleSnapshot({ row: paused, action: 'stop' }, paused, maker)).toBeUndefined();
    expect(consoleSnapshot({ row: paused, action: 'stop' }, paused, blocked)).toBe(blocked);
  });
  it.each(['open', 'paused'] as const)(
    'does not control a bot of a %s market past its deadline',
    (status) => {
      const current = { ...row, status };
      const detail: AdminMarketMaker =
        status === 'paused' ? { ...maker, readiness: { blockers: ['market_not_open'] } } : maker;
      const target = { row: current, action: 'stop' as const };
      expect(consoleSnapshot(target, current, detail)).toBe(detail);
      const expired = { ...current, controlWindowOpen: false };
      expect(consoleActions(expired)).toEqual([]);
      expect(consoleActions({ ...expired, runtime: stopped.runtime })).toEqual([]);
      expect(consoleSnapshot(target, expired, detail)).toBeUndefined();
      expect(
        consoleSnapshot(target, current, { ...detail, controlWindowOpen: false }),
      ).toBeUndefined();
    },
  );

  it.each(['trial', 'stop'] as const)(
    'drops the %s reason on a changed reading even if the other query failed',
    (action) => {
      const target = { row, action };
      const fault = { ...protectedBot, state: 'fault' as const, fault: 'assets' as const };
      const initial = consoleDialogState(target, row, maker, undefined);
      expect(initial).toEqual({ base: maker, snapshot: maker });
      const blocked = { base: maker, snapshot: undefined };
      expect(consoleDialogState(target, undefined, maker, initial.base)).toEqual(blocked);
      expect(consoleDialogState(target, row, undefined, initial.base)).toEqual(blocked);
      expect(consoleDialogState(target, undefined, undefined, initial.base)).toEqual(blocked);
      const discarded = { base: undefined, snapshot: undefined };
      expect(
        consoleDialogState(target, { ...row, operation: fault }, undefined, initial.base),
      ).toEqual(discarded);
      expect(
        consoleDialogState(target, undefined, { ...maker, operation: fault }, initial.base),
      ).toEqual(discarded);
      expect(consoleDialogState(target, null, maker, initial.base)).toEqual(discarded);
      expect(
        consoleDialogState(
          target,
          undefined,
          { ...maker, readiness: { blockers: ['market_not_open'] } },
          initial.base,
        ),
      ).toEqual(discarded);
      expect(consoleDialogState(target, row, undefined, discarded.base)).toEqual(discarded);
    },
  );

  it('requires healthy assets for stop, but does not require stage settings to stop', () => {
    const assets = {
      ...row,
      operation: {
        ...idleOperation,
        state: 'fault' as const,
        trialRequired: true,
        fault: 'assets' as const,
      },
    };
    const inconsistent = { ...row, risk: { kind: 'inconsistent' as const, reason: 'coin_gap' } };
    for (const item of [assets, inconsistent]) {
      expect(consoleActions(item)).toContainEqual({ action: 'stop', eligible: false });
      const html = renderWithQueries(<AdminMarketMakersScreen />, seed([item]));
      expect(byTestId(html, 'maker-console-stop')?.attributes).toHaveProperty('disabled');
      expect(
        consoleSnapshot({ row: item, action: 'stop' }, item, {
          ...maker,
          operation: item.operation,
        }),
      ).toBeUndefined();
    }
    const off = { ...row, risk: { ...risk, stageStatus: 'undecided' as const } };
    expect(consoleActions(off)).toContainEqual({ action: 'stop', eligible: true });
    expect(
      consoleSnapshot({ row: off, action: 'stop' }, off, {
        ...maker,
        settings: { status: 'undecided', keys: ['market_maker.halt_at_bp'] },
      }),
    ).toBeDefined();
  });

  it('requires matching list, detail, policy and incident before approval and respects terminal states', () => {
    const target = { row, action: 'trial' as const };
    expect(consoleSnapshot(target, row, maker)).toBeDefined();
    expect(consoleSnapshot(target, row, undefined)).toBeUndefined();
    expect(consoleSnapshot(target, undefined, maker)).toBeUndefined();
    expect(consoleSnapshot(target, { ...row, status: 'paused' }, maker)).toBeUndefined();
    expect(
      consoleSnapshot(target, { ...row, operationControlGeneration: '2' }, maker),
    ).toBeUndefined();
    expect(
      consoleSnapshot(target, { ...row, risk: { ...risk, stageStatus: 'undecided' } }, maker),
    ).toBeUndefined();
    expect(
      consoleSnapshot(target, row, {
        ...maker,
        settings: { status: 'undecided', keys: ['market_maker.halt_at_bp'] },
      }),
    ).toBeUndefined();
    expect(
      consoleSnapshot(target, row, {
        ...maker,
        operation: { ...protectedBot, incidentKey: 'b'.repeat(64) },
      }),
    ).toBeUndefined();
    expect(
      consoleSnapshot(target, row, { ...maker, config: { ...maker.config!, version: 2 } }),
    ).toBeUndefined();
    const resume = { row: stopped, action: 'resume' as const };
    const manual = {
      ...maker,
      operation: stopped.operation,
      runtime: { ...maker.runtime!, desiredEnabled: false },
    };
    expect(consoleSnapshot(resume, stopped, manual)).toBeDefined();
    expect(
      consoleSnapshot(resume, stopped, { ...manual, operation: protectedBot }),
    ).toBeUndefined();
    expect(
      consoleSnapshot(resume, stopped, { ...manual, readiness: { blockers: ['ledger_hold'] } }),
    ).toBeUndefined();
  });

  it('allows expansion only on confirmed passes of the same policy', () => {
    const observation = {
      status: 'passed' as const,
      startedAt: '2026-10-01T00:00:00Z',
      deadline: '2026-10-01T00:01:00Z',
      totalQty: '10',
      netQty: '2',
      minQty: 10,
      biasBp: 4000,
      windowSeconds: 60,
    };
    const trial = { limitQty: 5, filledQty: 1, liveQty: 2, remainingQty: 2, observation };
    const active = {
      ...row,
      operation: { ...idleOperation, state: 'trial' as const, trial },
    };
    const target = { row: active, action: 'expand' as const };
    const detail = { ...maker, operation: active.operation };
    expect(consoleSnapshot(target, active, detail)).toBeDefined();
    expect(consoleActions(active)).toContainEqual({ action: 'expand', eligible: true });
    for (const policy of [
      { ...observation, status: 'expired' as const },
      { ...observation, minQty: 11 },
    ]) {
      const changed = { ...active.operation, trial: { ...trial, observation: policy } };
      expect(consoleSnapshot(target, active, { ...detail, operation: changed })).toBeUndefined();
      expect(consoleSnapshot(target, { ...active, operation: changed }, detail)).toBeUndefined();
    }
  });
});
