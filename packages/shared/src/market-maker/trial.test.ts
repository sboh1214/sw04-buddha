import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { CONTRACT_TERMS as terms } from '../contract.js';
import { planMarketMakerQuotes, type MarketMakerPlanInput } from './m15-rules.js';
import { makerFlowTotals, type MakerFlowGroup } from './protection-signals.js';
import { reconcileBotQuotes, type BotBook, type BotOrder, type PlanBotOrder } from './risk.js';
import { sideSupply } from './supply-caps.js';
import { trialFilledQty, trialLiveQty, trialObservationPasses } from './trial.js';

describe('trial observation (#421)', () => {
  const pair = (incoming: bigint, resting: bigint): MakerFlowGroup[] => [
    { outcome: 'YES', side: 'buy', makerIncoming: true, qty: incoming },
    { outcome: 'YES', side: 'buy', makerIncoming: false, qty: resting },
  ];
  it.each([
    [0n, 0n, false],
    [4n, 5n, false],
    [5n, 5n, true],
    [7n, 3n, true],
    [3n, 7n, true],
    [8n, 3n, false],
    [3n, 8n, false],
  ] as const)(
    'requires 10 contracts and allows 40%% bias inclusive for %s vs %s',
    (y, n, expected) => {
      expect(makerFlowTotals(pair(y, n))).toEqual({
        total: y + n,
        net: y - n,
        magnitude: y > n ? y - n : n - y,
      });
      expect(trialObservationPasses(pair(y, n), 10, 4_000)).toBe(expected);
    },
  );

  it('includes converted sell directions and allows a zero bias ceiling only on exact balance', () => {
    const groups: MakerFlowGroup[] = [
      ...pair(4n, 2n),
      { outcome: 'YES', side: 'sell', makerIncoming: true, qty: 3n },
      { outcome: 'NO', side: 'sell', makerIncoming: true, qty: 1n },
    ];
    expect(trialObservationPasses(groups, 10, 0)).toBe(true);
    expect(trialObservationPasses([...groups, ...pair(0n, 1n)], 10, 0)).toBe(false);
    expect(trialObservationPasses(pair(0n, 10n), 10, 10_000)).toBe(true);
  });

  it('detects one contract over the threshold even above the safe integer range', () => {
    const u = 1n << 60n;
    expect(trialObservationPasses(pair(7n * u, 3n * u), 10, 4_000)).toBe(true);
    expect(trialObservationPasses(pair(7n * u + 1n, 3n * u), 10, 4_000)).toBe(false);
  });

  it('rejects invalid observation settings and negative quantities', () => {
    for (const min of [0, 1.5, Number.MAX_SAFE_INTEGER + 1])
      expect(() => trialObservationPasses([], min, 0)).toThrow(RangeError);
    for (const bias of [-1, 0.5, 10_001])
      expect(() => trialObservationPasses([], 10, bias)).toThrow(RangeError);
    expect(() => trialObservationPasses(pair(20n, -1n), 10, 4_000)).toThrow(RangeError);
  });
});

const book = (d: number): BotBook => ({
  yesQty: Math.max(0, -d),
  noQty: Math.max(0, d),
  coin: 40_000n,
  invested: 40_000n,
  recovered: 0n,
});
const bid = (qty: number): BotOrder => ({ outcome: 'YES', side: 'buy', priceCoin: 48, qty });
const caps = { increaseQty: 20, decreaseQty: 100 };
const input = (d: number): MarketMakerPlanInput => ({
  book: book(d),
  terms,
  settings: { b: 1_000, levels: 5, quantity: 20, safetyTicks: 1 },
  limits: { maxLoss: 10_000n, reduceAtBp: 7_000, haltAtBp: 9_000, reduceRatioBp: 5_000 },
  m15Rules: true,
  supplyCaps: caps,
  trialRemainingQty: 5,
  liveOrders: [],
});
const target = (request: MarketMakerPlanInput) =>
  reconcileBotQuotes(planMarketMakerQuotes(request).plan, []).place;

describe('quantity used by one trial approval (#420)', () => {
  it('charges only the increasing part of a fill crossing neutral and never nets away past fills', () => {
    expect(trialFilledQty(0n, 3, 3)).toBe(0n);
    expect(trialFilledQty(5n, -2, 3)).toBe(3n);
    expect(trialFilledQty(8n, -2, 0)).toBe(3n);
    expect(trialFilledQty(12n, -2, -4)).toBe(7n);
    expect(trialFilledQty(18_014_398_509_481_986n, 0, 0)).toBe(9_007_199_254_740_993n);
  });

  it('rejects impossible signed displacement, parity, unsafe or fractional quantities', () => {
    for (const [qty, start, end] of [
      [-1n, 0, 0],
      [3n, -2, 2],
      [2n, 1, 0],
      [1n, 0.5, 1.5],
      [0n, 0, Number.MAX_SAFE_INTEGER + 1],
    ] as const)
      expect(() => trialFilledQty(qty, start, end)).toThrow(RangeError);
    expect(() => trialLiveQty(book(0), [bid(-1)])).toThrow(RangeError);
    expect(() => trialLiveQty(book(0), [bid(Number.MAX_SAFE_INTEGER), bid(1)])).toThrow(RangeError);
    expect(() => target({ ...input(0), trialRemainingQty: -1 })).toThrow(RangeError);
  });

  it('agrees with counting a sequence of individual contracts, including reversals', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -10, max: 10 }),
        fc.array(fc.integer({ min: -10, max: 10 })),
        (start, fills) => {
          let d = start;
          let total = 0n;
          let increasing = 0n;
          for (const qty of fills) {
            for (let i = 0; i < Math.abs(qty); i++) {
              const next = d + Math.sign(qty);
              if (Math.abs(next) > Math.abs(d)) increasing++;
              total++;
              d = next;
            }
          }
          expect(trialFilledQty(total, start, d)).toBe(increasing);
        },
      ),
    );
  });

  it('combines equivalent buys and sells across every price in a single live reservation', () => {
    const orders: BotOrder[] = [
      bid(2),
      { ...bid(3), side: 'sell', outcome: 'NO', priceCoin: 60 },
      { ...bid(2), side: 'sell' },
      { ...bid(1), outcome: 'NO' },
    ];
    const holdings = { ...book(0), yesQty: 2, noQty: 5 };
    // Five effective YES bids (three reduce), three increasing NO bids.
    expect(trialLiveQty(holdings, orders)).toBe(5);
  });
});

describe('trial quote plan (#420)', () => {
  it.each([caps, null])(
    'shares one approval across both sides at neutral, caps %j',
    (supplyCaps) => {
      const request = { ...input(0), supplyCaps };
      expect(target(request)).toEqual([bid(3), { ...bid(2), outcome: 'NO' }]);
      expect(target({ ...request, trialRemainingQty: 0 })).toEqual([]);
      const legacy = { ...request, m15Rules: false, trialRemainingQty: 0 };
      expect(target(legacy)).toEqual(target({ ...legacy, trialRemainingQty: 5 }));
      expect(trialLiveQty(legacy.book, target(legacy))).toBeGreaterThan(5);
    },
  );

  it('reserves every pending cancel, releases a confirmed cancellation and never restores filled capacity', () => {
    const pending = { ...bid(4), cancelPending: true };
    const original = input(0);
    const waiting = { ...original, liveOrders: [pending, { ...bid(5), outcome: 'NO' as const }] };
    expect(target(waiting)).toEqual([{ ...bid(1), outcome: 'NO' }]);
    expect(trialLiveQty(original.book, target(original))).toBe(5);
    // Three of the four YES bids filled, one was cancelled. Subsequent
    // reducing fills cannot free the three charged against the approval.
    const remaining = 5 - Number(trialFilledQty(6n, 0, 0));
    expect(target({ ...original, trialRemainingQty: remaining })).toEqual([
      bid(1),
      { ...bid(1), outcome: 'NO' },
    ]);
  });

  it('retains decreasing quotes through neutral, with protection taking precedence', () => {
    const request = input(-7);
    const exhausted = { ...request, trialRemainingQty: 0 };
    expect(sideSupply(request.book, target(request), terms)).toEqual({
      yesBids: { decreasing: 0, increasing: 5 },
      noBids: { decreasing: 7, increasing: 0 },
    });
    expect(target(exhausted)).toEqual([{ ...bid(7), outcome: 'NO', priceCoin: 49 }]);
    expect(target({ ...request, decreaseOnly: true })).toEqual(target(exhausted));
  });

  it('validates pending prices on the planner’s contract grid', () => {
    const request = {
      ...input(0),
      terms: { ...terms, payoutCoin: 200, priceMaxCoin: 199, voidPayoutYesCoin: 150 },
      liveOrders: [{ ...bid(4), priceCoin: 110, cancelPending: true }],
    };
    expect(target(request)).toMatchObject([{ outcome: 'NO', qty: 1 }]);
  });

  it('preserves the full stage projection, local limits and the global allowance', () => {
    const base = input(0);
    const request = {
      ...base,
      book: { ...base.book, coin: 31_800n },
      usePlannedRisk: true,
    };
    const result = planMarketMakerQuotes(request);
    expect(result.plannedWorstLoss).toBe(9_160n);
    expect(result.plan.stage).toBe('halt');
    expect(target(request)).toEqual([]);
    expect(target({ ...base, maxReservedLossCoin: 0n })).toEqual([]);
    expect(target({ ...base, limits: { ...base.limits, maxLoss: 40n } })).toEqual([]);
  });

  it('agrees with #411 for either inventory sign and counts pending reservations once', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -15, max: 15 }),
        fc.integer({ min: 0, max: 10 }),
        fc.integer({ min: 1, max: 5 }),
        fc.boolean(),
        (d, remaining, qty, capped) => {
          const liveOrders: PlanBotOrder[] = [{ ...bid(qty), cancelPending: true }];
          const request = {
            ...input(d),
            liveOrders,
            supplyCaps: capped ? caps : null,
            trialRemainingQty: remaining,
          };
          const all = [...liveOrders, ...target(request)];
          const exposure = trialLiveQty(request.book, all);
          const { yesBids, noBids } = sideSupply(request.book, all, terms);
          expect(exposure).toBe(yesBids.increasing + noBids.increasing);
          expect(exposure).toBeLessThanOrEqual(
            Math.max(remaining, trialLiveQty(request.book, liveOrders)),
          );
        },
      ),
    );
  });
});
