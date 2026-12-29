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
    const decision = { used: big, cap: null, status: 'undecided', complete: true };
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
      limits: {
        fundedMarkets: decision,
        allocatedCoin: { ...decision, status: 'test', cap: '120000' },
        reservedLossCoin: { ...decision, complete: false },
        lossBudgetCoin: {
          ...decision,
          realizedCoin: big,
          reservedCoin: '0',
          stopped: true,
          stoppedBudgetCoin: '30000',
        },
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
    const { lossBudgetCoin } = adminMarketMakerMetricsOverviewSchema.shape.limits.shape;
    for (const patch of [
      { used: 10 },
      { cap: '0' },
      { cap: '01' },
      { complete: undefined },
      { stopped: null },
      { stoppedBudgetCoin: 30000 },
      { realizedCoin: '-1' },
    ]) {
      expect(lossBudgetCoin.safeParse({ ...data.limits.lossBudgetCoin, ...patch }).success).toBe(
        false,
      );
    }
    const orders = adminMarketMakerMetricsListItemSchema.shape.botOrders;
    expect(orders.parse({ count: '1', remainingQty: big })).toEqual({
      count: '1',
      remainingQty: big,
    });
    for (const value of [-1, 0, '01', '0.5', null]) {
      expect(orders.safeParse({ count: value, remainingQty: '1' }).success).toBe(false);
      expect(orders.safeParse({ count: '1', remainingQty: value }).success).toBe(false);
    }
  });
  it('carries the planned loss, the curve position and the pair collateral on both risk surfaces', () => {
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
      qDiff: '-3',
      referencePriceCoin: 50.37,
      pairCollateralCoin: '9007199254740993',
      capital: { investedCoin: '1000', recoveredCoin: '0' },
      maxLossCoin: '10000000000000000',
      worstLossCoin: '0',
      reservedWorstLossCoin: '0',
      plannedWorstLossCoin: '9007199254740993',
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
      const undecided = {
        ...risk,
        stage: null,
        stageStatus: 'undecided',
        plannedWorstLossCoin: null,
      };
      expect(schema.parse(undecided)).toEqual(undecided);
      for (const patch of [
        { plannedWorstLossCoin: 0 },
        { plannedWorstLossCoin: '-1' },
        { plannedWorstLossCoin: undefined },
        { qDiff: '-0' },
        { referencePriceCoin: 101 },
        { pairCollateralCoin: '-1' },
      ])
        expect(schema.safeParse({ ...risk, ...patch }).success).toBe(false);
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
