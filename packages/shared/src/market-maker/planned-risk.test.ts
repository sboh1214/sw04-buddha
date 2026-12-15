import { describe, expect, it } from 'vitest';
import { CONTRACT_TERMS as terms } from '../contract.js';
import { planMarketMakerQuotes, type MarketMakerPlanInput } from './m15-rules.js';
import {
  reconcileBotQuotes,
  reservedPnl,
  riskStage,
  worstLoss,
  type PlanBotOrder,
} from './risk.js';
import { projectMarketMakerStage, sideSupply } from './supply-caps.js';

// At d=0 the first twenty bids on both sides are 48 Coin each. For each
// settlement result at most one side loses, so the full reservation adds 960.
const settings = { b: 1_000, levels: 1, quantity: 20, safetyTicks: 1 };
const limits = { maxLoss: 10_000n, reduceAtBp: 7_000, haltAtBp: 9_000, reduceRatioBp: 5_000 };
const supplyCaps = { increaseQty: 20, decreaseQty: 100 };
const input = (heldLoss: bigint): MarketMakerPlanInput => ({
  settings,
  limits,
  supplyCaps,
  terms,
  m15Rules: true,
  usePlannedRisk: true,
  book: { coin: 40_000n - heldLoss, invested: 40_000n, recovered: 0n, yesQty: 0, noQty: 0 },
  liveOrders: [],
});

describe('the unreduced reservation determines the capped stage (#412, M15-D24)', () => {
  it.each([
    [6_900n, 'normal', 20],
    [6_999n, 'normal', 20],
    [7_000n, 'reduce', 10],
    [8_999n, 'reduce', 10],
    [9_000n, 'halt', 0],
  ] as const)('stages once at %s Coin, then stays stable across refreshes', (loss, stage, qty) => {
    const request = input(loss - 960n);
    const target = planMarketMakerQuotes(request);
    expect(target.plannedWorstLoss).toBe(loss);
    expect(target.plan.stage).toBe(stage);
    expect(projectMarketMakerStage(request)).toStrictEqual({ stage, plannedWorstLoss: loss });
    const levels = qty ? [{ priceCoin: 48, qty }] : [];
    expect(target.plan.yesBids).toEqual(levels);
    expect(target.plan.noBids).toEqual(levels);
    expect(target.plan).not.toHaveProperty('plannedWorstLoss');
    const liveOrders = reconcileBotQuotes(target.plan, []).place.map((order, i) => ({
      ...order,
      id: String(i),
    }));
    const actual = worstLoss(reservedPnl(request.book, liveOrders, terms));
    if (loss === 7_000n || loss === 9_000n) expect(riskStage(actual, limits)).not.toBe(stage);
    const refreshed = planMarketMakerQuotes({ ...request, liveOrders });
    expect(refreshed).toStrictEqual(target);
    expect(reconcileBotQuotes(refreshed.plan, liveOrders)).toEqual({ cancel: [], place: [] });
  });

  it.each([
    [12, 15, 12],
    [20, 9, 9],
  ])(
    'uses the version quantity %i and cap %i with custom thresholds and ratio',
    (quantity, increaseQty, normal) => {
      const result = planMarketMakerQuotes({
        ...input(5_000n - BigInt(normal * 48)),
        settings: { ...settings, quantity },
        supplyCaps: { ...supplyCaps, increaseQty },
        limits: { ...limits, reduceAtBp: 5_000, haltAtBp: 6_000, reduceRatioBp: 3_333 },
      });
      expect(result.plannedWorstLoss).toBe(5_000n);
      expect(result.plan.stage).toBe('reduce');
      expect(result.plan.yesBids).toEqual([
        { priceCoin: 48, qty: Math.floor((normal * 3333) / 10_000) },
      ]);
    },
  );

  it.each([
    { outcome: 'YES', side: 'buy', priceCoin: 80 },
    { outcome: 'NO', side: 'sell', priceCoin: 20 },
  ] as const)(
    'counts one pending $outcome $side exactly once and replaces ordinary orders',
    (order) => {
      // Neutral with a pair in hand to back the sell. Pending + 19 new YES bids:
      // 6,008 + 80 + 19 x 48 = 7,000. Without the pending cancel: 6,968.
      const base = input(6_008n);
      const book = { ...base.book, yesQty: 1, noQty: 1, coin: base.book.coin - 100n };
      const pending = { ...order, qty: 1, cancelPending: true };
      const replaced: PlanBotOrder = { outcome: 'YES', side: 'buy', priceCoin: 70, qty: 7 };
      const request = { ...base, book, liveOrders: [pending, replaced] };
      const result = planMarketMakerQuotes(request);
      expect(result.plannedWorstLoss).toBe(7_000n);
      expect(projectMarketMakerStage(request)).toStrictEqual({
        stage: 'reduce',
        plannedWorstLoss: 7_000n,
      });
      expect(result.plan.stage).toBe('reduce');
      expect(result.plan.yesBids).toEqual([{ priceCoin: 48, qty: 9 }]);
      expect(result.plan.noBids).toEqual([{ priceCoin: 48, qty: 10 }]);
      const orders = reconcileBotQuotes(result.plan, []).place;
      expect(planMarketMakerQuotes({ ...request, liveOrders: [pending, ...orders] })).toStrictEqual(
        result,
      );
      expect(planMarketMakerQuotes({ ...request, liveOrders: orders })).toMatchObject({
        plannedWorstLoss: 6_968n,
        plan: { stage: 'normal' },
      });
    },
  );

  it('counts every price in the full capped target after opposite-fill trims', () => {
    // The #411 opposite-fill guard trims one side to ten contracts.
    // Count prices beyond the first level even with levels=1.
    const base = input(6_600n);
    const book = { ...base.book, yesQty: 1 };
    const request = {
      ...base,
      book,
      settings: { ...settings, b: 20 },
      supplyCaps: { ...supplyCaps, decreaseQty: 10 },
    };
    const full = planMarketMakerQuotes({ ...request, usePlannedRisk: false }).plan;
    expect(full.stage).toBe('normal');
    expect(full.yesBids.length).toBeGreaterThan(1);
    const target = reconcileBotQuotes(full, []).place;
    const sides = sideSupply(book, target, terms);
    expect(sides.noBids).toEqual({ decreasing: 1, increasing: 9 });
    expect(sides.yesBids).toEqual({ decreasing: 0, increasing: 20 });
    const result = planMarketMakerQuotes(request);
    expect(result.plannedWorstLoss).toBe(worstLoss(reservedPnl(book, target, terms)));
    expect(result.plan.stage).toBe('reduce');
  });

  it('keeps the decreasing side to neutral at halt, within the decrease cap', () => {
    const base = input(8_040n);
    const book = { ...base.book, noQty: 7 };
    for (const decreaseQty of [4, 100]) {
      const result = planMarketMakerQuotes({
        ...base,
        book,
        supplyCaps: { ...supplyCaps, decreaseQty },
      });
      expect(result.plannedWorstLoss).toBe(9_000n);
      expect(result.plan.stage).toBe('halt');
      const target = reconcileBotQuotes(result.plan, []).place;
      expect(sideSupply(book, target, terms)).toEqual({
        yesBids: { decreasing: Math.min(decreaseQty, 7), increasing: 0 },
        noBids: { decreasing: 0, increasing: 0 },
      });
    }
  });

  it('skips projection without a marked capped version and an explicit switch', () => {
    const base = input(6_040n);
    for (const patch of [{ m15Rules: false }, { supplyCaps: null }, { usePlannedRisk: false }]) {
      expect(projectMarketMakerStage({ ...base, ...patch })).toBeUndefined();
    }
  });

  it('shares the exact full reservation for million-contract caps, including pending orders', () => {
    const base = input(0n);
    const large = {
      ...base,
      settings: { ...settings, b: 100_000_000, quantity: 1_000_000 },
      supplyCaps: { increaseQty: 1_000_000, decreaseQty: 1_000_000 },
    };
    // 208 units per side fit in 10,000 Coin at 48. No increase at halt.
    const first = planMarketMakerQuotes(large);
    expect(first.plan).toMatchObject({ stage: 'halt', yesBids: [], noBids: [] });
    expect(first.plannedWorstLoss).toBe(9_984n);
    expect(projectMarketMakerStage(large)).toStrictEqual({
      stage: 'halt',
      plannedWorstLoss: 9_984n,
    });
    // A large pending cancel takes positions on a single level. The Coin
    // and loss cap here leave room for every unit through the other side.
    const pending: PlanBotOrder = {
      outcome: 'YES',
      side: 'buy',
      priceCoin: 48,
      qty: 600_000,
      cancelPending: true,
    };
    const funded = {
      ...large,
      liveOrders: [pending],
      book: { ...base.book, coin: 100_000_000n, invested: 100_000_000n },
      limits: { ...limits, maxLoss: 80_000_000n },
    };
    const target = planMarketMakerQuotes(funded);
    expect(target.plan.yesBids).toEqual([{ priceCoin: 48, qty: 400_000 }]);
    expect(target.plan.noBids).toEqual([{ priceCoin: 48, qty: 1_000_000 }]);
    expect(target.plannedWorstLoss).toBe(48_000_000n);
    expect(projectMarketMakerStage(funded)).toStrictEqual({
      stage: 'normal',
      plannedWorstLoss: 48_000_000n,
    });
  });

  it('applies Coin, loss headroom and the existing over-limit guard even in the first walk', () => {
    const base = input(6_000n);
    // 96 available, only two bids fit on the first side.
    expect(
      planMarketMakerQuotes({ ...base, book: { ...base.book, coin: 96n, invested: 6096n } }),
    ).toMatchObject({
      plannedWorstLoss: 6_096n,
      plan: { stage: 'normal', yesBids: [{ priceCoin: 48, qty: 2 }], noBids: [] },
    });
    // 200 left per result, permitting four bids of 48 each before staging.
    expect(planMarketMakerQuotes(input(9_800n))).toMatchObject({
      plannedWorstLoss: 9_992n,
      plan: { stage: 'halt', overLimit: false },
    });
    const stale: PlanBotOrder = { outcome: 'YES', side: 'buy', priceCoin: 50, qty: 201 };
    expect(planMarketMakerQuotes({ ...input(0n), liveOrders: [stale] })).toMatchObject({
      plannedWorstLoss: 0n,
      plan: { stage: 'normal', overLimit: true, yesBids: [], noBids: [] },
    });
    expect(
      planMarketMakerQuotes({ ...input(0n), liveOrders: [{ ...stale, cancelPending: true }] }),
    ).toMatchObject({
      plannedWorstLoss: 10_050n,
      plan: { stage: 'halt', overLimit: true, yesBids: [], noBids: [] },
    });
  });
});
