import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { adminMarketMakerKey } from '@/hooks/use-admin-market-maker';
import { makerMetricsKey } from '@/hooks/use-market-maker-metrics';
import type { AdminMarketMaker } from '@/lib/api';
import { idleOperation, marketMaker } from '@/test/market-maker';
import { makerMetrics, makerMetricsRow } from '@/test/market-maker-metrics';
import { byTestId, renderWithQueries } from '@/test/render';
import { screenSources, SRC } from '@/test/screen-text';
import { MarketMakerFacts, MarketMakerPanel } from '../markets/[id]/market-maker-panel';
import { MarketMakerMetricsFacts } from '../markets/[id]/market-maker-metrics-panel';
import { MakerMetricsRow } from './admin-market-makers';

type Operation = AdminMarketMaker['operation'];
const ready = { ...marketMaker.runtime!, state: 'ready' as const };
const maker = { ...marketMaker, runtime: ready };
const retry = {
  ...idleOperation,
  state: 'fault',
  fault: 'retry_exhausted',
  trialRequired: true,
} as const;

const interval = { from: '2026-10-01T01:01:03.000Z', to: '2026-10-01T01:02:03.000Z' };

describe('admin-only bot operation (#418)', () => {
  it.each([
    ['waiting', copy.makerTrialWaiting],
    ['observing', copy.makerTrialObserving],
    ['expired', copy.makerTrialExpired],
    ['passed', copy.makerTrialPassed],
  ] as const)(
    'renders %s observations on all reads without lifting the trial cap (#421)',
    (status, label) => {
      const waiting = status === 'waiting';
      const operation: Operation = {
        ...idleOperation,
        state: 'trial',
        trial: {
          limitQty: 5,
          filledQty: waiting ? 0 : 3,
          liveQty: waiting ? 0 : 1,
          remainingQty: waiting ? 5 : 1,
          observation: {
            status,
            startedAt: waiting ? null : '2026-10-01T01:02:03.000Z',
            deadline: waiting ? null : '2026-10-01T01:03:03.000Z',
            totalQty: waiting ? '0' : '10',
            netQty: waiting ? '0' : '-4',
            minQty: 10,
            biasBp: 4000,
            windowSeconds: 60,
          },
        },
      };
      for (const panel of [
        <MarketMakerFacts key="execution" data={{ ...maker, operation }} />,
        <MarketMakerMetricsFacts key="metrics" data={{ ...makerMetrics, operation }} />,
        <MakerMetricsRow key="list" data={{ ...makerMetricsRow, runtime: ready, operation }} />,
      ]) {
        const html = renderWithQueries(panel);
        const text = byTestId(html, 'market-maker-trial-observation')!.text;
        expect(text).toContain(label);
        expect(text).toContain('60초');
        expect(text).toContain('10계약 이상');
        expect(text).toContain('40.00%');
        expect(text.includes(copy.makerTrialPassedHint)).toBe(status === 'passed');
        expect(text.includes(copy.makerTrialExpiredHint)).toBe(status === 'expired');
        expect(text.includes('10:02:03')).toBe(!waiting);
        expect(text.includes('10:03:03')).toBe(!waiting);
        expect(text).toContain(waiting ? '전체 체결 0계약' : 'YES 순매수 -4계약');
        const usage = byTestId(html, 'market-maker-trial-usage')!.text;
        if (status === 'expired') {
          expect(usage).not.toContain(copy.makerTrialRemaining);
          expect(usage).toContain('누적 체결 3계약');
          expect(usage).toContain('미체결 잔량 1계약');
        } else expect(usage).toContain(waiting ? '추가 가능 5계약' : '추가 가능 1계약');
        expect(html).not.toContain('<button');
      }
    },
  );
  it('shows the cumulative trial allowance and usage without resetting filled quantities (#420)', () => {
    const operation: Operation = {
      ...idleOperation,
      state: 'trial',
      trial: { limitQty: 5, filledQty: 2, liveQty: 1, remainingQty: 2, observation: null },
    };
    for (const panel of [
      <MarketMakerFacts key="execution" data={{ ...maker, operation }} />,
      <MarketMakerMetricsFacts key="metrics" data={{ ...makerMetrics, operation }} />,
      <MakerMetricsRow key="list" data={{ ...makerMetricsRow, runtime: ready, operation }} />,
    ]) {
      const html = renderWithQueries(panel);
      const usage = byTestId(html, 'market-maker-trial-usage')?.text;
      expect(byTestId(html, 'market-maker-trial-observation')?.text).toBe(copy.makerTrialDisabled);
      expect(usage).toContain('시험 공급 상한 5계약');
      expect(usage).toContain('누적 체결 2계약');
      expect(usage).toContain('미체결 잔량 1계약');
      expect(usage).toContain('추가 가능 2계약');
    }
  });
  it.each([
    ['protected', '보호', true],
    ['trial', '시험 공급', false],
    ['manual_stop', '수동 중지', false],
    ['fault', '장애', true],
    ['ended', '종료', false],
  ] as const)('shows %s consistently on all three admin reads', (state, label, trialRequired) => {
    const operation: Operation = {
      ...idleOperation,
      state,
      trialRequired,
      fault: state === 'fault' ? 'retry_exhausted' : null,
    };
    for (const panel of [
      <MarketMakerFacts key="execution" data={{ ...maker, operation }} />,
      <MarketMakerMetricsFacts key="metrics" data={{ ...makerMetrics, operation }} />,
      <MakerMetricsRow key="list" data={{ ...makerMetricsRow, runtime: ready, operation }} />,
    ]) {
      const html = renderWithQueries(panel);
      expect(byTestId(html, 'market-maker-state')?.text).toBe(label);
      expect(byTestId(html, 'market-maker-trial-required')?.text).toBe(
        trialRequired ? '시험 공급 필요' : undefined,
      );
      expect(byTestId(html, 'market-maker-fault')?.text).toBe(
        state === 'fault' ? copy.marketMakerFaultRetry : undefined,
      );
      expect(html).not.toContain(copy.marketMakerReady);
      expect(html).not.toContain(copy.marketMakerNoBlockers);
      expect(html).not.toContain('<button');
    }
  });

  it.each([
    [
      'directional_flow',
      {
        kind: 'flow',
        ...interval,
        totalQty: '42',
        netQty: '34',
        settings: {},
        biasBp: 9_048,
        windowSeconds: 60,
        minQty: 30,
        limitBp: 8_000,
      },
      copy.marketMakerDirectionalFlow,
      ['60초', '42계약', '90.48%', '30계약', '80.00%'],
    ],
    [
      'cumulative_risk',
      {
        kind: 'loss',
        since: interval.from,
        to: interval.to,
        lossCoin: '3612',
        limitCoin: '3500',
        holdSeconds: 3,
        settings: {},
      },
      copy.marketMakerCumulativeRisk,
      ['3,612 Coin', '3,500 Coin', '3초'],
    ],
    [
      'trial_timeout',
      {
        kind: 'trial',
        ...interval,
        totalQty: '7',
        netQty: '-5',
        biasBp: 7_143,
        windowSeconds: 60,
        minQty: 10,
        limitBp: 4_000,
        capQty: 5,
      },
      copy.marketMakerTrialTimeout,
      ['60초', '7계약', '71.43%', '10계약', '40.00%', '5계약'],
    ],
  ] as const)(
    'names the values and limits that caused a %s protection on all three admin reads',
    (reason, signal, label, facts) => {
      const operation: Operation = {
        ...idleOperation,
        state: 'protected',
        trialRequired: true,
        protection: { reason, enteredAt: '2026-10-01T01:02:03.000Z', signal },
      };
      for (const panel of [
        <MarketMakerFacts key="execution" data={{ ...maker, operation }} />,
        <MarketMakerMetricsFacts key="metrics" data={{ ...makerMetrics, operation }} />,
        <MakerMetricsRow key="list" data={{ ...makerMetricsRow, runtime: ready, operation }} />,
      ]) {
        const text = byTestId(renderWithQueries(panel), 'market-maker-protection')?.text;
        for (const part of [label, ...facts]) expect(text).toContain(part);
      }
    },
  );

  it.each([
    ['assets', copy.marketMakerFaultAssets],
    ['ledger_failure', copy.marketMakerFaultLedger],
    ['ledger_hold', copy.marketMakerLedgerHold],
    ['execution_failed', copy.marketMakerFaultExecution],
  ] as const)(
    'uses the server reason for %s without inferring trial status from a failure',
    (fault, label) => {
      const operation: Operation = {
        ...idleOperation,
        state: 'fault',
        fault,
        trialRequired: fault !== 'execution_failed',
      };
      const html = renderWithQueries(<MakerMetricsRow data={{ ...makerMetricsRow, operation }} />);
      expect(byTestId(html, 'market-maker-fault')?.text).toBe(label);
      expect(Boolean(byTestId(html, 'market-maker-trial-required'))).toBe(operation.trialRequired);
      expect(html).not.toContain(fault);
      expect(html).not.toContain('private SQL trace');
    },
  );

  it.each([
    ['ready', 'no_quotes', copy.marketMakerRecentSuccess, copy.marketMakerNoQuotes],
    [
      'waiting',
      'reservation_unavailable',
      copy.marketMakerWaiting,
      copy.marketMakerReservationUnavailable,
    ],
  ] as const)(
    'keeps the %s result and %s reason beside protection on list and detail',
    (state, reason, result, description) => {
      const operation = { ...idleOperation, state: 'protected', trialRequired: true } as const;
      const runtime = { ...ready, state, reason };
      for (const panel of [
        <MarketMakerFacts key="detail" data={{ ...maker, operation, runtime }} />,
        <MakerMetricsRow key="list" data={{ ...makerMetricsRow, operation, runtime }} />,
      ]) {
        const html = renderWithQueries(panel);
        expect(byTestId(html, 'market-maker-state')?.text).toBe(copy.marketMakerProtected);
        expect(byTestId(html, 'market-maker-run')?.text).toBe(result);
        expect(byTestId(html, 'market-maker-run-reason')?.text).toBe(description);
        expect(html).not.toContain(copy.marketMakerReady);
      }
    },
  );

  it('keeps a failed execution without repeating the same fault reason', () => {
    const runtime = { ...ready, state: 'stopped' as const, reason: 'retry_exhausted' };
    const html = renderWithQueries(
      <MarketMakerFacts data={{ ...maker, runtime, operation: retry }} />,
    );
    expect(byTestId(html, 'market-maker-run')?.text).toBe(copy.marketMakerStopped);
    expect(byTestId(html, 'market-maker-fault')?.text).toBe(copy.marketMakerFaultRetry);
    expect(byTestId(html, 'market-maker-run-reason')).toBeUndefined();
    expect(html).not.toContain(copy.marketMakerRetryExhausted);
  });

  it.each([false, true])(
    'keeps past success separate from current blockers and trialRequired=%s',
    (trialRequired) => {
      const operation: Operation = { ...idleOperation, trialRequired };
      const html = renderWithQueries(
        <MarketMakerFacts
          data={{ ...maker, operation, readiness: { blockers: ['intake_closed'] } }}
        />,
      );
      expect(byTestId(html, 'market-maker-state')).toBeUndefined();
      expect(byTestId(html, 'market-maker-run')?.text).toBe(copy.marketMakerRecentSuccess);
      expect(byTestId(html, 'market-maker-readiness')?.text).toContain(
        copy.marketMakerIntakeClosed,
      );
      expect(Boolean(byTestId(html, 'market-maker-trial-required'))).toBe(trialRequired);
      expect(html).not.toContain(copy.marketMakerReady);
      const metrics = renderWithQueries(
        <MarketMakerMetricsFacts data={{ ...makerMetrics, operation }} />,
      );
      expect(Boolean(byTestId(metrics, 'market-maker-operation'))).toBe(trialRequired);
    },
  );

  it('shows only the last run of a bot in ordinary operation', () => {
    const operation = idleOperation;
    const waiting = renderWithQueries(
      <MakerMetricsRow data={{ ...makerMetricsRow, runtime: marketMaker.runtime, operation }} />,
    );
    expect(byTestId(waiting, 'market-maker-run')?.text).toBe(copy.marketMakerWaiting);
    expect(byTestId(waiting, 'market-maker-state')).toBeUndefined();
    const succeeded = renderWithQueries(<MarketMakerFacts data={maker} />);
    expect(byTestId(succeeded, 'market-maker-state')).toBeUndefined();
    expect(byTestId(succeeded, 'market-maker-run')?.text).toBe(copy.marketMakerRecentSuccess);
    expect(succeeded).toContain(copy.marketMakerNoBlockers);
  });

  it.each([true, false])(
    'shows the operation once on detail, execution response present=%s',
    (hasExecution) => {
      const marketId = maker.marketId;
      const html = renderWithQueries(<MarketMakerPanel marketId={marketId} />, [
        [['me'], { id: 'admin-a' }],
        [makerMetricsKey('admin-a', marketId), { ...makerMetrics, operation: retry }],
        ...(hasExecution
          ? [[adminMarketMakerKey(marketId), { ...maker, operation: retry }] as const]
          : []),
      ]);
      expect(html.match(/data-testid="market-maker-state"/g)).toHaveLength(1);
      expect(html.match(/data-testid="market-maker-trial-required"/g)).toHaveLength(1);
      expect(
        byTestId(html, hasExecution ? 'market-maker-panel' : 'market-maker-metrics-panel')?.text,
      ).toContain(copy.marketMakerFaultRetry);
    },
  );

  it.each([
    [20, 10, false, false, copy.marketMakerManualStop],
    [10, 20, false, false, copy.marketMakerFault],
    [10, 20, true, false, copy.marketMakerFault],
    [20, 10, false, true, copy.marketMakerManualStop],
    [20, 10, true, true, copy.marketMakerManualStop],
    [10, 20, true, true, copy.marketMakerFault],
    [10, 10, true, false, copy.marketMakerFault],
    [10, 10, true, true, copy.marketMakerManualStop],
  ] as const)(
    'keeps the latest operation after control write at %i and metrics at %i (failed=%s/%s)',
    (writeAt, metricsAt, executionFailed, metricsFailed, label) => {
      const id = maker.marketId;
      const key = adminMarketMakerKey(id);
      const metrics = makerMetricsKey('admin-a', id);
      const stopped = {
        ...maker,
        operation: { ...idleOperation, state: 'manual_stop' },
        operationAsOf: makerMetrics.asOf,
        runtime: { ...ready, state: 'stopped', reason: 'operator_stopped', desiredEnabled: false },
      };
      const html = renderWithQueries(
        <MarketMakerPanel marketId={id} />,
        [[['me'], { id: 'admin-a' }]],
        (client) => {
          client.setQueryData(
            metrics,
            { ...makerMetrics, operation: retry },
            { updatedAt: metricsAt },
          );
          client.setQueryData(key, stopped, { updatedAt: writeAt });
          for (const [queryKey, failed] of [
            [key, executionFailed],
            [metrics, metricsFailed],
          ] as const) {
            if (failed)
              client
                .getQueryCache()
                .find({ queryKey })!
                .setState({ status: 'error', error: new Error('503') });
          }
        },
      );
      expect(html.match(/data-testid="market-maker-state"/g)).toHaveLength(1);
      expect(byTestId(html, 'market-maker-state')?.text).toBe(label);
      expect(byTestId(html, 'market-maker-run')?.text).toBe(copy.marketMakerStopped);
      expect(byTestId(html, 'market-maker-run-reason')?.text).toBe(
        copy.marketMakerExecutionStopped,
      );
      expect(Boolean(byTestId(html, 'market-maker-trial-required'))).toBe(
        label === copy.marketMakerFault,
      );
      expect(
        byTestId(html, 'market-maker-panel')?.text.includes(copy.adminMarketRefreshFailed),
      ).toBe(executionFailed);
      expect(
        byTestId(html, 'market-maker-metrics-panel')?.text.includes(copy.adminMarketRefreshFailed),
      ).toBe(metricsFailed);
    },
  );

  it.each([
    [10, 11, 2, 1, copy.marketMakerManualStop, '9007199254740992'],
    [11, 10, 1, 2, copy.marketMakerFault, '9007199254740994'],
    [10, 11, 2, 1, copy.marketMakerFault, '9007199254740993'],
    [10, 11, 2, 1, copy.marketMakerFault],
    [11, 10, 1, 2, copy.marketMakerManualStop],
    [10, 10, 1, 2, copy.marketMakerFault],
    [10, 10, 2, 1, copy.marketMakerManualStop],
  ] as const)(
    'compares execution and metrics server times (%i and %i) before delivery order (%i and %i)',
    (
      executionAt,
      metricsAt,
      executionReceived,
      metricsReceived,
      label,
      operationControlGeneration: string | null = null,
    ) => {
      const id = maker.marketId;
      const html = renderWithQueries(
        <MarketMakerPanel marketId={id} />,
        [[['me'], { id: 'admin-a' }]],
        (client) => {
          client.setQueryData(
            adminMarketMakerKey(id),
            {
              ...maker,
              operation: { ...idleOperation, state: 'manual_stop' },
              runtime: { ...ready, controlGeneration: '9007199254740993' },
              operationAsOf: new Date(executionAt).toISOString(),
            },
            { updatedAt: executionReceived },
          );
          client.setQueryData(
            makerMetricsKey('admin-a', id),
            {
              ...makerMetrics,
              operation: retry,
              operationControlGeneration,
              asOf: new Date(metricsAt).toISOString(),
            },
            { updatedAt: metricsReceived },
          );
        },
      );
      expect(byTestId(html, 'market-maker-state')?.text).toBe(label);
      expect(Boolean(byTestId(html, 'market-maker-trial-required'))).toBe(
        label === copy.marketMakerFault,
      );
    },
  );

  it('shows a newer ordinary observation in place of a past fault', () => {
    const id = maker.marketId;
    const observed = (updatedAt: number) =>
      renderWithQueries(
        <MarketMakerPanel marketId={id} />,
        [[['me'], { id: 'admin-a' }]],
        (client) => {
          client.setQueryData(
            adminMarketMakerKey(id),
            { ...maker, operation: retry, operationAsOf: makerMetrics.asOf },
            { updatedAt: 1 },
          );
          client.setQueryData(
            makerMetricsKey('admin-a', id),
            { ...makerMetrics, operation: { ...idleOperation, trialRequired: true } },
            { updatedAt },
          );
        },
      );
    expect(byTestId(observed(0), 'market-maker-state')?.text).toBe(copy.marketMakerFault);
    const recovered = observed(2);
    expect(byTestId(recovered, 'market-maker-state')).toBeUndefined();
    expect(byTestId(recovered, 'market-maker-trial-required')?.text).toBe(
      copy.marketMakerTrialRequired,
    );
  });

  it('keeps operation fields, components and labels away from member screens', () => {
    const admin = path.join(SRC, 'app', 'admin') + path.sep;
    const references =
      /\b(?:MakerOperation|TrialObservation|AdminMarketMakerOperation|trialRequired|makerTrialExpand\w*|marketMaker(?:Operation|Trial\w*|Protected|ManualStop|Fault\w*|Ended))\b|시험 공급 필요/;
    expect(
      screenSources().filter(
        (file) =>
          !file.startsWith(admin) &&
          file !== path.join(SRC, 'copy.ts') &&
          references.test(readFileSync(file, 'utf8')),
      ),
    ).toEqual([]);
  });
});
