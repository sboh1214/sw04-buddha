import { RELEASE_SETTING_STATUS_LABELS } from '@buddha/shared';
import { describe, it, expect } from 'vitest';
import { copy } from '@/copy';
import { consoleMakerKey } from '@/hooks/use-admin-market-maker';
import { makerMetricsListKey, makerOverviewKey } from '@/hooks/use-market-maker-metrics';
import {
  type AdminMarketMaker,
  type AdminMarketMakerMetricsListItem as Row,
  ApiError,
} from '@/lib/api';
import { marketMaker } from '@/test/market-maker';
import { makerMetricsRow, makerOverview } from '@/test/market-maker-metrics';
import { byTestId, renderWithQueries } from '@/test/render';
import { AdminMarketMakersScreen, MakerMetricsRow } from './admin-market-makers';
import { MakerLimits, ReservedLossMeter } from './console-metrics';
import { consoleActions, consoleSnapshot } from './console-actions';

if (makerMetricsRow.risk.kind !== 'ready') throw new Error('Expected ready risk');
const risk = { ...makerMetricsRow.risk, stage: 'normal' as const, stageStatus: 'ready' as const };
const protectedBot: NonNullable<Row['operation']> = {
  state: 'protected',
  trialRequired: true,
  fault: null,
  incidentKey: 'a'.repeat(64),
};
const row: Row = {
  ...makerMetricsRow,
  status: 'open',
  configVersion: 1,
  risk,
  operation: protectedBot,
  operationControlGeneration: '1',
  runtime: { state: 'ready', desiredEnabled: true, reason: null },
};
const maker: AdminMarketMaker = {
  ...marketMaker,
  operation: protectedBot,
  config: { ...marketMaker.config!, m15Rules: true, trialCap: 5 },
};
const stopped: Row = {
  ...row,
  operation: { state: 'manual_stop', trialRequired: false, fault: null },
  runtime: { desiredEnabled: false, state: 'stopped', reason: 'operator_stopped' },
};
const operator = 'admin';
const seed = (rows: Row[]) =>
  [
    [['me'], { id: operator }],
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
    expect(byTestId(html, 'maker-console-meter')?.text).toContain('70%90%');
    expect(byTestId(html, 'maker-metrics-risk')?.text).toContain('20.00%');
    expect(byTestId(html, 'maker-metrics-risk')?.text).toContain(copy.makerMetricsNormal);
    const over = renderWithQueries(
      <ReservedLossMeter risk={{ ...risk, reservedWorstLossCoin: '600' }} />,
    );
    expect(over).toContain('role="meter"');
    expect(over).toContain('aria-valuenow="100"');
    expect(over).toContain('aria-valuetext="120.00%"');
    expect(renderWithQueries(<ReservedLossMeter risk={{ ...risk, maxLossCoin: '0' }} />)).toEqual(
      '',
    );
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

  it('withdraws controls on a failed refresh and hides both cached reads after access denial', () => {
    const draw = (error: Error) =>
      renderWithQueries(<AdminMarketMakersScreen />, seed([row]), (client) => {
        client
          .getQueryCache()
          .find({ queryKey: makerMetricsListKey(operator) })
          ?.setState({ status: 'error', error });
      });
    const retryable = draw(new Error('unavailable'));
    expect(retryable).toContain(copy.adminMarketRefreshFailed);
    expect(byTestId(retryable, 'maker-console-trial')?.attributes).toHaveProperty('disabled');
    const refused = draw(new ApiError(403, { code: 'FORBIDDEN', message: 'No access' }));
    expect(refused).toContain(copy.adminOnly);
    expect(refused).not.toContain(row.title);
    expect(byTestId(refused, 'maker-console-limits')).toBeUndefined();
    expect(byTestId(refused, 'maker-console-trial')).toBeUndefined();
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
        stageSettings: { ...maker.stageSettings, status: 'undecided' },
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
      operation: stopped.operation!,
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
      operation: { state: 'trial' as const, fault: null, trialRequired: false, trial },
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
