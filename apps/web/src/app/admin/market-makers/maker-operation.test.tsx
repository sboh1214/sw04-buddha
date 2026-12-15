import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { adminMarketMakerKey } from '@/hooks/use-admin-market-maker';
import { makerMetricsKey } from '@/hooks/use-market-maker-metrics';
import type { AdminMarketMaker } from '@/lib/api';
import { marketMaker } from '@/test/market-maker';
import { makerMetrics, makerMetricsRow } from '@/test/market-maker-metrics';
import { byTestId, renderWithQueries } from '@/test/render';
import { screenSources, SRC } from '@/test/screen-text';
import { MarketMakerFacts, MarketMakerPanel } from '../markets/[id]/market-maker-panel';
import { MarketMakerMetricsFacts } from '../markets/[id]/market-maker-metrics-panel';
import { MakerMetricsRow } from './admin-market-makers';

type Operation = NonNullable<AdminMarketMaker['operation']>;
const ready = { ...marketMaker.runtime!, state: 'ready' as const };
const maker = {
  ...marketMaker,
  runtime: ready,
  config: { ...marketMaker.config!, m15Rules: true },
};
const retry = { state: 'fault', fault: 'retry_exhausted', trialRequired: true } as const;

describe('admin-only bot operation (#418)', () => {
  it.each([
    ['protected', '보호', true],
    ['trial', '시험 공급', false],
    ['manual_stop', '수동 중지', false],
    ['fault', '장애', true],
    ['ended', '종료', false],
  ] as const)('shows %s consistently on all three admin reads', (state, label, trialRequired) => {
    const operation: Operation = {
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
    ['assets', copy.marketMakerFaultAssets],
    ['ledger_failure', copy.marketMakerFaultLedger],
    ['ledger_hold', copy.marketMakerLedgerHold],
    ['execution_failed', copy.marketMakerFaultExecution],
  ] as const)(
    'uses the server reason for %s without inferring trial status from a failure',
    (fault, label) => {
      const operation: Operation = {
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

  it.each([false, true])(
    'keeps past success separate from current blockers and trialRequired=%s',
    (trialRequired) => {
      const operation: Operation = { state: null, fault: null, trialRequired };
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

  it('retains ordinary waits and legacy runtime labels', () => {
    const operation = { state: null, trialRequired: false, fault: null };
    const waiting = renderWithQueries(
      <MakerMetricsRow data={{ ...makerMetricsRow, runtime: marketMaker.runtime, operation }} />,
    );
    expect(byTestId(waiting, 'market-maker-run')?.text).toBe(copy.marketMakerWaiting);
    expect(byTestId(waiting, 'market-maker-state')).toBeUndefined();
    const legacy = renderWithQueries(
      <MarketMakerFacts data={{ ...marketMaker, runtime: ready }} />,
    );
    expect(byTestId(legacy, 'market-maker-state')?.text).toBe(copy.marketMakerReady);
    expect(byTestId(legacy, 'market-maker-operation')).toBeUndefined();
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

  it('does not let a failed execution refresh conceal a new fault in metrics', () => {
    const key = adminMarketMakerKey(maker.marketId);
    const html = renderWithQueries(
      <MarketMakerPanel marketId={maker.marketId} />,
      [
        [['me'], { id: 'admin-a' }],
        [makerMetricsKey('admin-a', maker.marketId), { ...makerMetrics, operation: retry }],
        [key, { ...maker, operation: { state: 'protected', fault: null, trialRequired: true } }],
      ],
      (client) =>
        client
          .getQueryCache()
          .find({ queryKey: key })!
          .setState({ status: 'error', error: new Error('503') }),
    );
    expect(html).toContain(copy.adminMarketRefreshFailed);
    expect(byTestId(html, 'market-maker-state')?.text).toBe(copy.marketMakerFault);
    expect(html.match(/data-testid="market-maker-state"/g)).toHaveLength(1);
  });

  it('keeps operation fields, components and labels away from member screens', () => {
    const admin = path.join(SRC, 'app', 'admin') + path.sep;
    const references =
      /\b(?:MakerOperation|AdminMarketMakerOperation|trialRequired|marketMaker(?:Operation|Trial\w*|Protected|ManualStop|Fault\w*|Ended))\b|시험 공급 필요/;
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
