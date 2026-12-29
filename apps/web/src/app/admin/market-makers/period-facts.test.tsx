import type { MarketMakerPeriodMetrics } from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { metricsSeconds } from '@/lib/market-maker-metrics';
import { renderWithQueries, byTestId } from '@/test/render';
import { MakerPeriodFacts } from './period-facts';

const period: MarketMakerPeriodMetrics = {
  window: { from: '2026-11-10T00:00:00.000Z', to: '2026-11-11T00:00:00.000Z' },
  activity: {
    basis: 'recorded_orders',
    coverage: 'complete',
    bot: { postedQty: '100', filledQty: '25', fillBp: '2500' },
    humanIoc: { orders: '10', filledOrders: '8', fillBp: '8000' },
    humanUnfilled: { assets: '1', noQuote: '2', priceLimit: '3', iocRemainder: '4' },
  },
  protection: {
    entries: { directional_flow: '5', cumulative_risk: '6', trial_timeout: '7' },
    trials: '8',
    failedTrials: '9',
    falseAlarms: '11',
  },
  supply: {
    basis: 'posted_book',
    coverage: 'partial',
    observedFrom: '2026-11-10T12:00:00.000Z',
    observedTo: '2026-11-11T00:00:00.000Z',
    openMs: '3600000',
    botGapMs: '1250',
    combinedGapMs: '0',
  },
};
describe('cumulative posted-book metrics', () => {
  it('names the actual posted cohort, human IOC counts and partial observed window separately', () => {
    const text = byTestId(
      renderWithQueries(<MakerPeriodFacts period={period} />),
      'maker-period-metrics',
    )!.text;
    for (const label of [
      copy.makerPeriodFillRate,
      copy.makerPeriodIocRate,
      copy.makerPeriodPartialSupply,
      copy.makerPeriodSupplyLimits,
    ])
      expect(text).toContain(label);
    expect(text).toContain('25.00%');
    expect(text).toContain('80.00%');
    expect(text).toContain('3,600.000');
    expect(text).toContain('1.250');
    expect(text).toContain('0.000');
  });
  it('counts why member orders went unfilled, and each protection reason and trial result', () => {
    const text = byTestId(
      renderWithQueries(<MakerPeriodFacts period={period} />),
      'maker-period-metrics',
    )!.text;
    for (const [label, count] of [
      [copy.makerPeriodUnfilledAssets, 1],
      [copy.makerPeriodUnfilledNoQuote, 2],
      [copy.makerPeriodUnfilledPriceLimit, 3],
      [copy.makerPeriodUnfilledRemainder, 4],
      [`${copy.makerPeriodProtectionEntries} · ${copy.marketMakerDirectionalFlow}`, 5],
      [`${copy.makerPeriodProtectionEntries} · ${copy.marketMakerCumulativeRisk}`, 6],
      [`${copy.makerPeriodProtectionEntries} · ${copy.marketMakerTrialTimeout}`, 7],
      [copy.makerPeriodTrials, 8],
      [copy.makerPeriodFailedTrials, 9],
      [copy.makerPeriodFalseAlarms, 11],
    ] as const)
      expect(text).toContain(`${label}${count}`);
  });
  it('does not substitute zero seconds or a zero rate for unobserved history', () => {
    const missing: MarketMakerPeriodMetrics = {
      ...period,
      window: { ...period.window, from: null },
      activity: {
        basis: 'recorded_orders',
        coverage: 'unavailable',
        bot: null,
        humanIoc: null,
        humanUnfilled: null,
      },
      supply: {
        basis: 'posted_book',
        coverage: 'unavailable',
        observedFrom: null,
        observedTo: null,
        openMs: null,
        botGapMs: null,
        combinedGapMs: null,
      },
    };
    const text = byTestId(
      renderWithQueries(<MakerPeriodFacts period={missing} />),
      'maker-period-metrics',
    )!.text;
    expect(text).toContain(copy.makerPeriodNotOpened);
    expect(text).toContain(copy.makerPeriodUnobserved);
    expect(text).toContain(`${copy.makerPeriodUnfilledNoQuote}—`);
    expect(text).not.toContain('0.000');
    expect(text).not.toContain('0.00%');
    expect(text).not.toContain(copy.makerPeriodObserved);
  });
  it('shows an actual empty denominator as a count of zero and an inapplicable rate', () => {
    const text = byTestId(
      renderWithQueries(
        <MakerPeriodFacts
          period={{
            ...period,
            activity: {
              ...period.activity,
              bot: { postedQty: '0', filledQty: '0', fillBp: null },
              humanIoc: { orders: '0', filledOrders: '0', fillBp: null },
            },
          }}
        />,
      ),
      'maker-period-metrics',
    )!.text;
    expect(text).toContain(copy.makerPeriodPosted + '0');
    expect(text).toContain(copy.makerPeriodFillRate + '—');
    expect(text).not.toContain('0.00%');
  });
  it('formats a duration beyond Number.MAX_SAFE_INTEGER without losing its milliseconds', () => {
    expect(metricsSeconds('9007199254740993')).toBe('9,007,199,254,740.993');
    expect(metricsSeconds(null)).toBe('—');
  });
});
