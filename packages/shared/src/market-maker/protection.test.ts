import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { CONTRACT_TERMS as terms } from '../contract.js';
import { planMarketMakerQuotes, type MarketMakerPlanInput } from './m15-rules.js';
import { protectionAllowance } from './protection.js';
import {
  reconcileBotQuotes,
  reservedPnl,
  resultPnl,
  worstLoss,
  type PlanBotOrder,
} from './risk.js';
import { sideSupply, type SupplyCaps } from './supply-caps.js';

const caps = { increaseQty: 20, decreaseQty: 12 };
const input = (d: number, supplyCaps: SupplyCaps | null, loss = 1_000n): MarketMakerPlanInput => ({
  m15Rules: true,
  decreaseOnly: true,
  settings: { b: 1_000, levels: 5, quantity: 20, safetyTicks: 1 },
  limits: { maxLoss: 10_000n, reduceAtBp: 7_000, haltAtBp: 9_000, reduceRatioBp: 5_000 },
  book: {
    yesQty: Math.max(0, -d),
    noQty: Math.max(0, d),
    coin: 40_000n - loss,
    invested: 40_000n,
    recovered: 0n,
  },
  supplyCaps,
  terms,
  liveOrders: [],
});
const target = (request: MarketMakerPlanInput) =>
  reconcileBotQuotes(planMarketMakerQuotes(request).plan, []).place;

describe('decreasing supply in protection (#417)', () => {
  it.each([
    [0, null, null, 0],
    [0, caps, null, 0],
    [7, null, 'yesBids', 7],
    [-7, caps, 'noBids', 7],
    [30, caps, 'yesBids', 12],
    [-30, null, 'noBids', 30],
  ] as const)(
    'applies the neutral and version bounds from d=%i, caps=%j',
    (d, supplyCaps, direction, qty) => {
      // Every outcome is in profit. Non-increasing worst loss alone would allow both sides.
      const request = input(d, supplyCaps, -5_000n);
      expect(protectionAllowance(request.book, supplyCaps)).toStrictEqual({ direction, qty });
      const orders = target(request);
      const supply = sideSupply(request.book, orders, terms);
      const planned = supplyCaps ? qty : Math.min(qty, request.settings.quantity);
      expect(supply).toEqual({
        yesBids: { decreasing: d > 0 ? planned : 0, increasing: 0 },
        noBids: { decreasing: d < 0 ? planned : 0, increasing: 0 },
      });
    },
  );

  it('keeps the level limit only on uncapped versions and the full decrease cap otherwise', () => {
    const base = input(30, null);
    const request = { ...base, settings: { ...base.settings, b: 100, levels: 1 } };
    const { ladder, plan } = planMarketMakerQuotes(request);
    expect(plan.yesBids).toHaveLength(1);
    expect(plan.yesBids).toStrictEqual(ladder.yesBids);
    const orders = target({ ...request, supplyCaps: { ...caps, decreaseQty: 25 } });
    expect(sideSupply(request.book, orders, terms).yesBids).toEqual({
      decreasing: 25,
      increasing: 0,
    });
  });

  it.each([null, caps])(
    'counts pending sells and buys even behind new quotes, caps=%j',
    (supplyCaps) => {
      const request = input(7, supplyCaps);
      const pending: PlanBotOrder[] = [
        { outcome: 'NO', side: 'sell', priceCoin: 1, qty: 2, cancelPending: true },
        { outcome: 'YES', side: 'buy', priceCoin: 1, qty: 2, cancelPending: true },
      ];
      const replaced: PlanBotOrder = { outcome: 'YES', side: 'buy', priceCoin: 80, qty: 10 };
      const orders = target({ ...request, liveOrders: [...pending, replaced] });
      expect(sideSupply(request.book, [...pending, ...orders], terms)).toEqual({
        yesBids: { decreasing: 7, increasing: 0 },
        noBids: { decreasing: 0, increasing: 0 },
      });
    },
  );

  it.each([
    [1_000n, 'normal'],
    [6_200n, 'reduce'],
    [8_200n, 'halt'],
  ] as const)(
    'leaves the full #412 projection at %s Coin (%s) and protects only placement',
    (loss, stage) => {
      const request = { ...input(4, { ...caps, decreaseQty: 100 }, loss), usePlannedRisk: true };
      const full = planMarketMakerQuotes({ ...request, decreaseOnly: false });
      const result = planMarketMakerQuotes(request);
      expect(result.plannedWorstLoss).toBe(full.plannedWorstLoss);
      expect(result.plannedWorstLoss).toBeGreaterThan(loss);
      expect(result.plan.stage).toBe(stage);
      const orders = reconcileBotQuotes(result.plan, []).place;
      expect(sideSupply(request.book, orders, terms)).toEqual({
        yesBids: { decreasing: 4, increasing: 0 },
        noBids: { decreasing: 0, increasing: 0 },
      });
      expect(target({ ...request, maxReservedLossCoin: loss })).toEqual(orders);
    },
  );

  it('agrees with the #411 fill path and never grows reserved loss, including asymmetric VOID', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -40, max: 40 }),
        fc.integer({ min: 0, max: 100 }),
        fc.integer({ min: 0, max: 11_000 }),
        fc.boolean(),
        (d, voidPayoutYesCoin, loss, capped) => {
          const custom = { ...terms, voidPayoutYesCoin, voidPayoutNoCoin: 100 - voidPayoutYesCoin };
          const request = { ...input(d, capped ? caps : null, BigInt(loss)), terms: custom };
          const orders = target(request);
          const supply = sideSupply(request.book, orders, custom);
          expect(supply.yesBids.increasing + supply.noBids.increasing).toBe(0);
          expect(worstLoss(reservedPnl(request.book, orders, custom))).toBeLessThanOrEqual(
            worstLoss(resultPnl(request.book, custom)),
          );
        },
      ),
    );
  });
});
