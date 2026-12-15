import { describe, expect, it } from 'vitest';
import {
  adminMarketMakerMetricsListItemSchema,
  adminMarketMakerMetricsOverviewSchema,
  adminMarketMakerMetricsSchema,
  listMarketMakerMetricsQuerySchema,
} from './admin-market-maker-metrics.js';
import {
  MARKET_MAKER_CONCENTRATION_TOP_N_SETTING,
  RELEASE_SETTINGS,
  readReleaseSetting,
} from './release-settings.js';

describe('current market maker metric contracts', () => {
  it('keeps N initially undecided and accepts positive safe integers without a launch cap', () => {
    expect(
      readReleaseSetting(RELEASE_SETTINGS, MARKET_MAKER_CONCENTRATION_TOP_N_SETTING, undefined),
    ).toEqual({ key: 'market_maker.concentration_top_n', status: 'undecided', value: null });
    for (const n of [1, 5, 101, Number.MAX_SAFE_INTEGER])
      expect(MARKET_MAKER_CONCENTRATION_TOP_N_SETTING.schema.safeParse(n).success).toBe(true);
    for (const n of [0, -1, 1.5, '5', Number.MAX_SAFE_INTEGER + 1, null])
      expect(MARKET_MAKER_CONCENTRATION_TOP_N_SETTING.schema.safeParse(n).success).toBe(false);
  });
  it('carries exact aggregate amounts and counts beyond Number.MAX_SAFE_INTEGER', () => {
    const big = '90071992547409930000';
    const data = {
      asOf: '2026-11-10T00:00:00.000Z',
      scope: 'funded_markets',
      marketCount: big,
      readyCount: big,
      complete: true,
      treasury: {
        accountId: null,
        status: 'uninitialized',
        availableCoin: null,
        lockedCoin: null,
        ledgerCoin: null,
        issuedCoin: '0',
      },
      totals: {
        worstLossCoin: big,
        reservedWorstLossCoin: big,
        maxLossCoin: big,
        investedCoin: big,
        recoveredCoin: big,
        fundsCoin: big,
      },
      missing: [],
    };
    expect(adminMarketMakerMetricsOverviewSchema.parse(data)).toEqual(data);
    expect(
      adminMarketMakerMetricsOverviewSchema.safeParse({ ...data, marketCount: 42 }).success,
    ).toBe(false);
    expect(
      adminMarketMakerMetricsOverviewSchema.safeParse({ ...data, marketCount: '-1' }).success,
    ).toBe(false);
  });
  it('keeps a projected stage additive and exact on both risk surfaces (#412)', () => {
    const risk = {
      kind: 'ready',
      assets: {
        coin: '1000',
        availableCoin: '1000',
        lockedCoin: '0',
        yesQty: '0',
        noQty: '0',
        yesLockedQty: '0',
        noLockedQty: '0',
      },
      capital: { investedCoin: '1000', recoveredCoin: '0' },
      maxLossCoin: '10000000000000000',
      worstLossCoin: '0',
      reservedWorstLossCoin: '0',
      utilizationBp: '0',
      stage: 'normal',
      stageStatus: 'ready',
      pnl: {
        kind: 'scenarios',
        holdings: { YES: '0', NO: '0', VOID: '0' },
        reserved: { YES: '0', NO: '0', VOID: '0' },
        provisionalResult: null,
      },
    };
    for (const schema of [
      adminMarketMakerMetricsSchema.shape.risk,
      adminMarketMakerMetricsListItemSchema.shape.risk,
    ]) {
      expect(schema.parse(risk)).toEqual(risk);
      const plan = { ...risk, stage: 'halt', plannedWorstLossCoin: '9007199254740993' };
      expect(schema.parse(plan)).toEqual(plan);
      for (const plannedWorstLossCoin of [0, '-1', '0.1', null]) {
        expect(schema.safeParse({ ...risk, plannedWorstLossCoin }).success).toBe(false);
      }
    }
  });
  it('uses the existing bounded page convention without a metric time window', () => {
    expect(listMarketMakerMetricsQuerySchema.parse({})).toEqual({ limit: 20 });
    expect(listMarketMakerMetricsQuerySchema.parse({ limit: '100', cursor: 'next' })).toEqual({
      limit: 100,
      cursor: 'next',
    });
    expect(listMarketMakerMetricsQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
  });
});
