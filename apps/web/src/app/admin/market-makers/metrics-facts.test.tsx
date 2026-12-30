import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import type { AdminMarketMakerMetrics } from '@/lib/api';
import { makerMetrics, makerMetricsRow, makerOverview } from '@/test/market-maker-metrics';
import { byTagName, byTestId, renderWithQueries } from '@/test/render';
import { MakerMetricsRow, MakerOverview } from './admin-market-makers';
import { MarketMakerMetricsFacts } from '../markets/[id]/market-maker-metrics-panel';
import { MakerConcentration, MakerRiskFacts } from './metrics-facts';

describe('current private MM observations', () => {
  it('separates all result scenarios and reserved risk from an undecided stage', () => {
    const html = renderWithQueries(<MarketMakerMetricsFacts data={makerMetrics} />);
    const risk = byTestId(html, 'maker-metrics-risk')!.text;
    expect(risk).toContain(copy.marketMakerStageUndecided);
    expect(risk).not.toContain(copy.makerMetricsNormal);
    expect(risk).not.toContain(copy.makerMetricsPlannedLoss);
    expect(risk).toContain('20.00%');
    expect(risk).toContain('200 Coin');
    expect(byTestId(html, 'maker-metrics-scenario-pnl')?.text).toContain('−200 Coin');
    expect(byTestId(html, 'maker-metrics-scenario-pnl')?.text).toContain('−75 Coin');
    expect(byTestId(html, 'maker-metrics-scenario-pnl')?.text).toContain('VOID');
    expect(byTestId(html, 'maker-metrics-actual-pnl')).toBeUndefined();
  });
  it('labels the projected stage on both list and detail, keeping holdings and open-order loss separate', () => {
    if (makerMetrics.risk.kind !== 'ready') throw new Error('Expected ready fixture');
    const risk = {
      ...makerMetrics.risk,
      stage: 'reduce' as const,
      stageStatus: 'ready' as const,
      plannedWorstLossCoin: '350',
    };
    for (const panel of [
      <MakerMetricsRow key="list" data={{ ...makerMetricsRow, status: 'open', risk }} />,
      <MarketMakerMetricsFacts key="detail" data={{ ...makerMetrics, status: 'open', risk }} />,
    ]) {
      const html = renderWithQueries(panel);
      const text = byTestId(html, 'maker-metrics-risk')!.text;
      expect(text).toContain(`${copy.makerMetricsWorstLoss}100 Coin`);
      expect(text).toContain(`${copy.makerMetricsReservedLoss}200 Coin`);
      expect(text).toContain(`${copy.makerMetricsUtilization}20.00%`);
      expect(text).toContain(`${copy.makerMetricsPlannedLoss}350 Coin (70.00%)`);
      expect(text).toContain(`${copy.makerMetricsStage}${copy.makerMetricsReduce}`);
      expect(byTestId(html, 'maker-metrics-planned-hint')?.text).toBe(copy.makerMetricsPlannedHint);
    }
  });
  it('shows a planned loss of zero as zero, not as missing', () => {
    if (makerMetrics.risk.kind !== 'ready') throw new Error('Expected ready fixture');
    const html = renderWithQueries(
      <MakerRiskFacts
        risk={{
          ...makerMetrics.risk,
          stage: 'normal',
          stageStatus: 'ready',
          plannedWorstLossCoin: '0',
        }}
        compact
      />,
    );
    expect(byTestId(html, 'maker-metrics-risk')?.text).toContain(
      `${copy.makerMetricsPlannedLoss}0 Coin (0.00%)`,
    );
  });
  it('shows no stage outside trading, and why there is none while a setting is missing', () => {
    const { risk } = makerMetrics;
    if (risk.kind !== 'ready') throw new Error('Expected ready fixture');
    const text = (stageStatus: typeof risk.stageStatus) =>
      byTestId(
        renderWithQueries(
          <MakerRiskFacts
            risk={{ ...risk, stage: null, stageStatus, plannedWorstLossCoin: null }}
          />,
        ),
        'maker-metrics-risk',
      )!.text;
    expect(text('ready')).not.toContain(copy.makerMetricsStage);
    expect(text('undecided')).toContain(
      `${copy.makerMetricsStage}${copy.marketMakerStageUndecided}`,
    );
  });
  it('shows the curve, the best quotes and the last fill on both list and detail', () => {
    for (const [panel, fill] of [
      [<MakerMetricsRow key="list" data={makerMetricsRow} />, true],
      [<MarketMakerMetricsFacts key="detail" data={makerMetrics} />, true],
      [<MarketMakerMetricsFacts key="none" data={{ ...makerMetrics, lastFill: null }} />, false],
    ] as const) {
      const text = byTestId(renderWithQueries(panel), 'maker-metrics-curve')!.text;
      expect(text).toContain(`${copy.makerMetricsQDiff}-3`);
      expect(text).toContain(`${copy.makerMetricsReferencePrice}50.75 Coin`);
      expect(text).toContain(`${copy.makerMetricsPairCollateral}100 Coin`);
      expect(text).toContain('49 Coin × 12계약 / 99 Coin × 2계약');
      expect(text).toContain('— / 51 Coin × 3계약');
      expect(text.includes(copy.makerMetricsNoFill)).toBe(!fill);
      expect(text.includes('2026. 11. 11.')).toBe(fill);
    }
  });
  it('shows every bot/human level and exact large quantities without a fixed best-price truncation', () => {
    const html = renderWithQueries(<MarketMakerMetricsFacts data={makerMetrics} />);
    expect(byTestId(html, 'maker-depth-bot-YES')?.text).toContain('16');
    expect(byTestId(html, 'maker-depth-bot-YES')?.text).toContain('4912');
    expect(byTestId(html, 'maker-depth-bot-YES')?.text).toContain('992');
    expect(byTestId(html, 'maker-depth-human-YES')?.text).toContain('489,007,199,254,740,993');
    expect(byTestId(html, 'maker-depth-bot-NO')?.text).toContain(copy.makerMetricsNoOrders);
    expect(byTestId(html, 'maker-depth-human-NO')?.text).toContain('538');
  });
  it.each(['unavailable', 'inconsistent'] as const)(
    'keeps %s values absent and never renders an internal reason',
    (kind) => {
      const html = renderWithQueries(
        <MakerRiskFacts risk={{ kind, reason: 'SELECT txid funds_account_secret' }} />,
      );
      expect(html).toContain(
        kind === 'inconsistent' ? copy.makerMetricsInconsistent : copy.makerMetricsUnavailable,
      );
      expect(html).toContain(copy.makerMetricsUnknownReason);
      expect(html).not.toContain('0 Coin');
      expect(html).not.toContain('SELECT');
      expect(html).not.toContain('funds_account_secret');
      expect(byTestId(html, 'maker-metrics-risk')).toBeUndefined();
    },
  );
  it('shows an asset verification failure without attributing it to Coin in all three views', () => {
    const risk = { kind: 'inconsistent', reason: 'asset_validation' } as const;
    const missing = [{ marketId: makerMetrics.marketId, ...risk }];
    for (const view of [
      <MakerMetricsRow key="list" data={{ ...makerMetricsRow, risk }} />,
      <MarketMakerMetricsFacts key="detail" data={{ ...makerMetrics, risk }} />,
      <MakerOverview key="overview" data={{ ...makerOverview, missing }} />,
    ]) {
      const html = renderWithQueries(view);
      expect(html).toContain(copy.makerMetricsAssetValidation);
      expect(html).not.toContain(copy.makerMetricsCoinGap);
      expect(html).not.toContain('asset_validation');
    }
  });
  it('keeps unknown concentration N undecided even if an inconsistent cached DTO carries a list', () => {
    const html = renderWithQueries(
      <MakerConcentration
        concentration={{
          ...makerMetrics.concentration,
          YES: {
            totalQty: '100',
            topQty: '90',
            topShareBp: '9000',
            holders: [{ userId: 'private-user', nickname: '숨길명단', qty: '90', shareBp: '9000' }],
          },
        }}
      />,
    );
    expect(html).toContain(copy.makerMetricsTopNUndecided);
    expect(html).toContain(copy.makerMetricsTotalQty);
    expect(html).not.toContain('90.00%');
    expect(html).not.toContain('숨길명단');
    expect(html).not.toContain('private-user');
    expect(html).not.toContain('시험값 5');
  });
  it('shows configured concentration with nicknames and admin links only, separating YES/NO and empty holders', () => {
    const html = renderWithQueries(
      <MakerConcentration
        concentration={{
          setting: { ...makerMetrics.concentration.setting, status: 'test', value: 2 },
          YES: {
            totalQty: '100',
            topQty: '80',
            topShareBp: '8000',
            holders: [{ userId: 'member-a', nickname: '첫보유자', qty: '80', shareBp: '8000' }],
          },
          NO: { totalQty: '0', topQty: '0', topShareBp: null, holders: [] },
        }}
      />,
    );
    expect(html).toContain('시험값 2');
    expect(byTestId(html, 'maker-concentration-YES')?.text).toContain('첫보유자');
    expect(byTestId(html, 'maker-concentration-YES')?.text).toContain('80.00%');
    expect(html).toContain('href="/admin/moderation/users/member-a"');
    expect(byTestId(html, 'maker-concentration-YES')?.text).not.toContain('member-a');
    expect(byTestId(html, 'maker-concentration-NO')?.text).toContain(copy.makerMetricsNoHolders);
    expect(byTestId(html, 'maker-concentration-NO')?.text).toContain('—');
    expect(byTestId(html, 'maker-concentration-NO')?.text).not.toContain(
      copy.makerMetricsTopUnavailable,
    );
    expect(byTestId(html, 'maker-concentration-NO')?.text).not.toContain('0.00%');
  });
  it.each(['paid', 'cancelled'] as const)(
    'shows %s actual PnL instead of hypothetical outcomes',
    (reason) => {
      const risk = makerMetrics.risk as Extract<AdminMarketMakerMetrics['risk'], { kind: 'ready' }>;
      const html = renderWithQueries(
        <MakerRiskFacts
          risk={{
            ...risk,
            pnl: {
              kind: 'actual',
              amountCoin: '-100',
              reason,
              result: reason === 'paid' ? 'NO' : null,
            },
          }}
        />,
      );
      expect(byTestId(html, 'maker-metrics-actual-pnl')?.text).toContain('−100 Coin');
      expect(byTestId(html, 'maker-metrics-actual-pnl')?.text).toContain(
        reason === 'paid' ? copy.makerMetricsPaid : copy.makerMetricsCancelled,
      );
      expect(byTestId(html, 'maker-metrics-scenario-pnl')).toBeUndefined();
    },
  );
  it('labels server-wide partial totals and the same-snapshot treasury without claiming missing markets are zero', () => {
    const html = renderWithQueries(<MakerOverview data={makerOverview} />);
    expect(byTestId(html, 'maker-overview-completeness')?.text).toBe(copy.makerMetricsPartial);
    expect(html).toContain('1 / 2');
    expect(html).toContain(copy.makerMetricsCoinGap);
    expect(html).toContain('1,000 Coin');
    expect(byTestId(html, 'treasury-availableCoin')?.text).toContain('1,000 Coin');
    expect(html).not.toContain(copy.makerMetricsComplete);
    expect(byTagName(html, 'button')).toEqual([]);
  });
  it('preserves missing treasury readings and runtime failure independently from ready risk', () => {
    const overview = renderWithQueries(
      <MakerOverview
        data={{
          ...makerOverview,
          treasury: {
            accountId: null,
            status: 'uninitialized',
            availableCoin: null,
            lockedCoin: null,
            ledgerCoin: null,
            issuedCoin: '0',
          },
        }}
      />,
    );
    expect(byTestId(overview, 'treasury-availableCoin')?.text).toContain('—');
    const html = renderWithQueries(<MakerMetricsRow data={makerMetricsRow} />);
    expect(html).toContain(copy.marketMakerError);
    expect(html).toContain(copy.marketMakerUnknownReason);
    expect(html).not.toContain('private SQL trace');
    expect(byTestId(html, 'maker-metrics-risk')).toBeDefined();
    expect(html).not.toContain('<button');
  });
});
