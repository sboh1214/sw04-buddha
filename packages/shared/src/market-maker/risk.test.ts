import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ORDER_QTY_MAX } from '../constants.js';
import { OUTCOMES, ORDER_SIDES } from '../enums.js';
import {
  type BotBook,
  type BotOrder,
  type ByResult,
  type LiveBotOrder,
  type LossLimits,
  RESULT_SCENARIOS,
  type RiskLimits,
  assertBotBook,
  assertLossLimits,
  assertRiskLimits,
  botRisk,
  checkBotOrder,
  maxBotFillQtyFromReservedPnl,
  orderPnlDelta,
  reconcileBotQuotes,
  reservedPnl,
  resultPnl,
  riskStage,
  worstLoss,
} from './risk.js';
import { CONTRACT_TERMS, type ContractTerms } from '../contract.js';

const RUNS = { numRuns: 400 };
const T = CONTRACT_TERMS;
const LIMITS: RiskLimits = {
  maxLoss: 1_000n,
  reduceAtBp: 7_000,
  haltAtBp: 9_000,
  reduceRatioBp: 5_000,
};

const book = (over: Partial<BotBook> = {}): BotBook => ({
  coin: 10_000n,
  yesQty: 0,
  noQty: 0,
  invested: 10_000n,
  recovered: 0n,
  ...over,
});
const buy = (outcome: 'YES' | 'NO', priceCoin: number, qty: number): BotOrder => ({
  outcome,
  side: 'buy',
  priceCoin,
  qty,
});

const bookArb: fc.Arbitrary<BotBook> = fc.record({
  coin: fc.bigInt({ min: 0n, max: 200_000n }),
  yesQty: fc.integer({ min: 0, max: 1_500 }),
  noQty: fc.integer({ min: 0, max: 1_500 }),
  invested: fc.bigInt({ min: 0n, max: 200_000n }),
  recovered: fc.bigInt({ min: 0n, max: 20_000n }),
});
const orderArb: fc.Arbitrary<BotOrder> = fc.record({
  outcome: fc.constantFrom(...OUTCOMES),
  side: fc.constantFrom(...ORDER_SIDES),
  priceCoin: fc.integer({ min: 1, max: 99 }),
  qty: fc.integer({ min: 1, max: 40 }),
});
const buyArb: fc.Arbitrary<BotOrder> = orderArb.map((o) => ({ ...o, side: 'buy' as const }));
const limitsArb: fc.Arbitrary<RiskLimits> = fc
  .record({
    maxLoss: fc.bigInt({ min: 1n, max: 50_000n }),
    a: fc.integer({ min: 0, max: 10_000 }),
    b: fc.integer({ min: 0, max: 10_000 }),
    reduceRatioBp: fc.integer({ min: 0, max: 5_000 }),
  })
  .map(({ maxLoss, a, b, reduceRatioBp }) => ({
    maxLoss,
    reduceAtBp: Math.min(a, b),
    haltAtBp: Math.max(a, b),
    reduceRatioBp,
  }));
/**
 * Terms on which every order of `orderArb` (prices 1–99) is valid: payout 100 or 200, tick 1,
 * any VOID split. The payouts per result are what a wrong mapping would get wrong.
 */
const termsArb: fc.Arbitrary<ContractTerms> = fc
  .record({
    payout: fc.constantFrom(100, 200),
    voidYes: fc.double({ min: 0, max: 1, noNaN: true }),
  })
  .map(({ payout, voidYes }) => {
    const voidPayoutYesCoin = Math.round(voidYes * payout);
    return {
      payoutCoin: payout,
      tickCoin: 1,
      priceMinCoin: 1,
      priceMaxCoin: payout - 1,
      voidPayoutYesCoin,
      voidPayoutNoCoin: payout - voidPayoutYesCoin,
    };
  });
/** Every result either ends within L or does not get worse (결정 1의 10, 결정 2). */
function expectWithinOrNoWorse(
  after: ByResult<bigint>,
  before: ByResult<bigint>,
  maxLoss: bigint,
): void {
  for (const result of RESULT_SCENARIOS) {
    expect(after[result] >= -maxLoss || after[result] >= before[result], result).toBe(true);
  }
}

describe('result PnL and worst loss (N01 §7)', () => {
  it('starts at zero on every result with the whole allocation in Coin', () => {
    expect(resultPnl(book(), T)).toEqual({ YES: 0n, NO: 0n, VOID: 0n });
    expect(worstLoss(resultPnl(book(), T))).toBe(0n);
  });

  it('counts Coin, contracts at their payout and the vault, never collateral twice', () => {
    // Bought 10 YES at 40: YES pays 1,000, VOID 500.
    const held = book({ coin: 9_600n, yesQty: 10 });
    expect(resultPnl(held, T)).toEqual({ YES: 600n, NO: -400n, VOID: 100n });
    expect(worstLoss(resultPnl(held, T))).toBe(400n);
    // Burning a pair changes no result: 1 YES + 1 NO ↔ 100 Coin.
    const paired = book({ coin: 9_500n, yesQty: 3, noQty: 3, recovered: 0n });
    const burned = book({ coin: 9_800n, yesQty: 0, noQty: 0 });
    expect(resultPnl(paired, T)).toEqual(resultPnl(burned, T));
    // Coin already returned to the vault counts (순손익 = 회수액 + 회수한 자금 − 투입).
    expect(resultPnl(book({ coin: 0n, recovered: 10_000n }), T)).toEqual({
      YES: 0n,
      NO: 0n,
      VOID: 0n,
    });
  });

  it('pays each result by its own payout, VOID included (N03 §6, #173)', () => {
    const voidSplit: ContractTerms = { ...T, voidPayoutYesCoin: 30, voidPayoutNoCoin: 70 };
    // 10 YES pay 300 on VOID: 9,600 + 300 − 10,000.
    expect(resultPnl(book({ coin: 9_600n, yesQty: 10 }), voidSplit)).toEqual({
      YES: 600n,
      NO: -400n,
      VOID: -100n,
    });
    fc.assert(
      fc.property(bookArb, termsArb, (s, terms) => {
        const base = s.coin + s.recovered - s.invested;
        const yes = BigInt(s.yesQty);
        const no = BigInt(s.noQty);
        expect(resultPnl(s, terms)).toEqual({
          YES: base + yes * BigInt(terms.payoutCoin),
          NO: base + no * BigInt(terms.payoutCoin),
          VOID: base + yes * BigInt(terms.voidPayoutYesCoin) + no * BigInt(terms.voidPayoutNoCoin),
        });
      }),
      RUNS,
    );
  });

  it('moves each result by the order at its own price', () => {
    expect(orderPnlDelta(buy('YES', 40, 2), T)).toEqual({ YES: 120n, NO: -80n, VOID: 20n });
    expect(orderPnlDelta(buy('NO', 70, 1), T)).toEqual({ YES: -70n, NO: 30n, VOID: -20n });
    expect(orderPnlDelta({ outcome: 'YES', side: 'sell', priceCoin: 60, qty: 1 }, T)).toEqual({
      YES: -40n,
      NO: 60n,
      VOID: 10n,
    });
  });
});

describe('reservedPnl (결정 1의 9)', () => {
  it('lets each result take every resting order that loses on it', () => {
    const held = book({ coin: 9_600n, yesQty: 10 });
    const orders = [buy('NO', 45, 10), buy('YES', 35, 10)];
    // YES: 600 − 450 (the NO bids); NO: −400 − 350 (the YES bids); VOID: both gain.
    expect(reservedPnl(held, orders, T)).toEqual({ YES: 150n, NO: -750n, VOID: 100n });
  });

  it('is a floor no fill order or partial fill can go below, and the worst case reaches it', () => {
    fc.assert(
      fc.property(
        bookArb,
        fc.array(fc.tuple(orderArb, fc.double({ min: 0, max: 1, noNaN: true })), {
          maxLength: 8,
        }),
        termsArb,
        (state, picks, T) => {
          const orders = picks.map(([o]) => o);
          const floor = reservedPnl(state, orders, T);
          // Any partial fills (sells may exceed holdings here: PnL is linear either way).
          const filled = picks.reduce(
            (pnl, [o, share]) => {
              const qty = Math.floor(o.qty * share);
              const delta = orderPnlDelta({ ...o, qty: Math.max(qty, 1) }, T);
              return qty === 0
                ? pnl
                : { YES: pnl.YES + delta.YES, NO: pnl.NO + delta.NO, VOID: pnl.VOID + delta.VOID };
            },
            resultPnl(state, T),
          );
          for (const result of RESULT_SCENARIOS) {
            expect(filled[result] >= floor[result]).toBe(true);
            // Filling exactly the orders that lose on this result reaches the floor.
            const worst = orders.reduce((pnl, o) => {
              const d = orderPnlDelta(o, T)[result];
              return d < 0n ? pnl + d : pnl;
            }, resultPnl(state, T)[result]);
            expect(worst).toBe(floor[result]);
          }
        },
      ),
      RUNS,
    );
  });
});

describe('riskStage and botRisk (결정 1의 8·12)', () => {
  it('splits a loss at 70% and 90% of L', () => {
    expect(riskStage(0n, LIMITS)).toBe('normal');
    expect(riskStage(699n, LIMITS)).toBe('normal');
    expect(riskStage(700n, LIMITS)).toBe('reduce');
    expect(riskStage(899n, LIMITS)).toBe('reduce');
    expect(riskStage(900n, LIMITS)).toBe('halt');
    expect(riskStage(5_000n, LIMITS)).toBe('halt');
  });

  it('follows whatever thresholds the release settings give', () => {
    const other = { ...LIMITS, reduceAtBp: 5_000, haltAtBp: 6_000 };
    expect(riskStage(499n, other)).toBe('normal');
    expect(riskStage(500n, other)).toBe('reduce');
    expect(riskStage(600n, other)).toBe('halt');
    fc.assert(
      fc.property(fc.bigInt({ min: 0n, max: 100_000n }), limitsArb, (loss, l) => {
        const at = (bp: number) => loss * 10_000n >= BigInt(bp) * l.maxLoss;
        expect(riskStage(loss, l)).toBe(
          at(l.haltAtBp) ? 'halt' : at(l.reduceAtBp) ? 'reduce' : 'normal',
        );
      }),
      RUNS,
    );
  });

  it('reports holdings and reserved figures, and keeps orders out of the utilization', () => {
    const held = book({ coin: 9_600n, yesQty: 10 });
    const risk = botRisk(held, [buy('NO', 45, 10), buy('YES', 35, 10)], LIMITS, T);
    expect(risk).toEqual({
      pnl: { YES: 600n, NO: -400n, VOID: 100n },
      worstLoss: 400n,
      reservedPnl: { YES: 150n, NO: -750n, VOID: 100n },
      reservedWorstLoss: 750n,
      utilizationBp: 4_000n,
    });
    expect(botRisk(held, [], LIMITS, T).utilizationBp).toBe(risk.utilizationBp);
  });

  it('keeps reading above 100% once L was lowered', () => {
    const risk = botRisk(book({ coin: 9_000n, yesQty: 10 }), [], { ...LIMITS, maxLoss: 500n }, T);
    expect(risk.worstLoss).toBe(1_000n);
    expect(risk.utilizationBp).toBe(20_000n);
  });
});

describe('checkBotOrder (N01 §7: 새 주문의 자산·한도 검사)', () => {
  const held = book({ coin: 9_600n, yesQty: 10 }); // worst NO −400

  it('accepts what fits and names what does not', () => {
    expect(checkBotOrder(held, [], buy('YES', 30, 10), LIMITS, T)).toBe('ok');
    // NO −400 − 30·21 = −1,030 < −1,000.
    expect(checkBotOrder(held, [], buy('YES', 30, 21), LIMITS, T)).toBe('loss_limit');
    // The resting bid's reservation counts: −400 − 300 − 30·11.
    expect(checkBotOrder(held, [buy('YES', 30, 10)], buy('YES', 30, 11), LIMITS, T)).toBe(
      'loss_limit',
    );
    // Coin locked in live orders is not free: 9,600 − 9,500 < 30·5.
    expect(checkBotOrder(held, [buy('NO', 95, 100)], buy('YES', 30, 5), LIMITS, T)).toBe(
      'insufficient_coin',
    );
    const sellYes = { outcome: 'YES', side: 'sell', priceCoin: 60, qty: 6 } as const;
    expect(checkBotOrder(held, [{ ...sellYes, qty: 5 }], sellYes, LIMITS, T)).toBe(
      'insufficient_contracts',
    );
    expect(checkBotOrder(held, [], { ...sellYes, outcome: 'NO' }, LIMITS, T)).toBe(
      'insufficient_contracts',
    );
  });

  it('lets a bot already past a lowered L reduce, never add (결정 2)', () => {
    const lowered = { ...LIMITS, maxLoss: 300n }; // NO is at −400
    // Buying NO gains on NO; on YES it ends at 600 − 50·5 = 350, within L.
    expect(checkBotOrder(held, [], buy('NO', 50, 5), lowered, T)).toBe('ok');
    // One NO bid leaves NO at −400 (still past L): it does not lower NO, but does not add to it.
    expect(checkBotOrder(held, [], buy('NO', 50, 1), lowered, T)).toBe('ok');
    expect(checkBotOrder(held, [], buy('YES', 1, 1), lowered, T)).toBe('loss_limit');
  });

  it('accepts every order the assets cover that keeps each result within L or no worse', () => {
    fc.assert(
      fc.property(
        bookArb,
        fc.array(buyArb, { maxLength: 6 }),
        buyArb,
        limitsArb,
        termsArb,
        (s, live, o, l, T) => {
          const locked = live.reduce((sum, x) => sum + BigInt(x.priceCoin * x.qty), 0n);
          fc.pre(BigInt(o.priceCoin * o.qty) <= s.coin - locked);
          const before = reservedPnl(s, live, T);
          const delta = orderPnlDelta(o, T);
          const fits = RESULT_SCENARIOS.every(
            (r) => delta[r] >= 0n || before[r] + delta[r] >= -l.maxLoss,
          );
          expect(checkBotOrder(s, live, o, l, T)).toBe(fits ? 'ok' : 'loss_limit');
        },
      ),
      RUNS,
    );
  });

  it('never lets reserved losses end past L or grow past it', () => {
    fc.assert(
      fc.property(
        bookArb,
        fc.array(buyArb, { maxLength: 6 }),
        orderArb,
        limitsArb,
        termsArb,
        (s, live, o, l, T) => {
          if (checkBotOrder(s, live, o, l, T) !== 'ok') return;
          expectWithinOrNoWorse(
            reservedPnl(s, [...live, o], T),
            reservedPnl(s, live, T),
            l.maxLoss,
          );
        },
      ),
      RUNS,
    );
  });
});

/** The fill bound with the bot's other live orders reserved. */
const maxBotFillQty = (
  s: BotBook,
  others: readonly BotOrder[],
  order: BotOrder,
  qty: number,
  limits: { maxLoss: bigint },
  terms: ContractTerms,
) => maxBotFillQtyFromReservedPnl(reservedPnl(s, others, terms), order, qty, limits, terms);

describe('maxBotFillQtyFromReservedPnl (결정 1의 13)', () => {
  const held = book({ coin: 9_600n, yesQty: 10 }); // NO −400
  const bid = buy('YES', 30, 20);

  it('fills a properly reserved order in full', () => {
    // Registered when the reservation was −400 − 600 = −1,000.
    expect(maxBotFillQty(held, [], bid, 20, LIMITS, T)).toBe(20);
    expect(maxBotFillQty(held, [], bid, 7, LIMITS, T)).toBe(7);
    expect(maxBotFillQty(held, [], bid, 99, LIMITS, T)).toBe(20);
  });

  it('cuts the fill at L after L was lowered, and to nothing once past it', () => {
    expect(maxBotFillQty(held, [], bid, 20, { ...LIMITS, maxLoss: 700n }, T)).toBe(10);
    expect(maxBotFillQty(held, [], bid, 20, { ...LIMITS, maxLoss: 400n }, T)).toBe(0);
    expect(maxBotFillQty(held, [], bid, 20, { ...LIMITS, maxLoss: 300n }, T)).toBe(0);
    // A NO bid gains on NO, the result past L, so it still fills.
    expect(maxBotFillQty(held, [], buy('NO', 50, 5), 5, { ...LIMITS, maxLoss: 300n }, T)).toBe(5);
  });

  it('cuts fills that start near the limit exactly where a result would pass it', () => {
    fc.assert(
      fc.property(
        bookArb,
        fc.array(buyArb, { maxLength: 4 }),
        buyArb,
        fc.integer({ min: 0, max: 300 }),
        termsArb,
        (s, others, o, extra, T) => {
          const base = reservedPnl(s, others, T);
          // L just above the worst reserved loss without the order: the order rarely fits whole.
          const l = { ...LIMITS, maxLoss: worstLoss(base) + BigInt(extra) + 1n };
          const step = orderPnlDelta({ ...o, qty: 1 }, T);
          const expected = RESULT_SCENARIOS.reduce((n, r) => {
            if (step[r] >= 0n) return n;
            const room = base[r] + l.maxLoss;
            return Math.min(n, room <= 0n ? 0 : Number(room / -step[r]));
          }, o.qty);
          expect(maxBotFillQty(s, others, o, o.qty, l, T)).toBe(expected);
        },
      ),
      RUNS,
    );
  });

  it('is the largest fill that, with the remainder cancelled, keeps every result in bounds', () => {
    fc.assert(
      fc.property(
        bookArb,
        fc.array(buyArb, { maxLength: 6 }),
        orderArb,
        fc.integer({ min: 0, max: 60 }),
        limitsArb,
        termsArb,
        (s, others, o, requested, l, T) => {
          const n = maxBotFillQty(s, others, o, requested, l, T);
          expect(n).toBeGreaterThanOrEqual(0);
          expect(n).toBeLessThanOrEqual(Math.min(requested, o.qty));
          const base = reservedPnl(s, others, T);
          const at = (k: number) => {
            const d = orderPnlDelta({ ...o, qty: 1 }, T);
            const kk = BigInt(k);
            return {
              YES: base.YES + kk * d.YES,
              NO: base.NO + kk * d.NO,
              VOID: base.VOID + kk * d.VOID,
            };
          };
          expectWithinOrNoWorse(at(n), base, l.maxLoss);
          if (n < Math.min(requested, o.qty)) {
            const over = at(n + 1);
            expect(RESULT_SCENARIOS.some((r) => over[r] < -l.maxLoss && over[r] < base[r])).toBe(
              true,
            );
          }
        },
      ),
      RUNS,
    );
  });
});

describe('reconcileBotQuotes (#128 줄이거나 취소할 봇 대기 주문)', () => {
  const live = (id: string, o: BotOrder): LiveBotOrder => ({ id, ...o });

  it('keeps matching orders in time priority, trims the excess and places what is missing', () => {
    const plan = {
      first: 'yesBids' as const,
      yesBids: [
        { priceCoin: 48, qty: 3 },
        { priceCoin: 46, qty: 2 },
      ],
      noBids: [{ priceCoin: 50, qty: 4 }],
    };
    const orders = [
      live('a', buy('YES', 48, 2)),
      live('b', buy('YES', 48, 2)), // one too many at 48
      live('c', buy('YES', 40, 5)), // no longer in the plan
      live('d', buy('NO', 50, 1)),
      live('e', { outcome: 'NO', side: 'sell', priceCoin: 60, qty: 1 }), // the bot only bids
      // Already being cancelled: neither cancelled again nor kept toward the plan.
      { ...live('f', buy('YES', 46, 2)), cancelPending: true },
    ];
    expect(reconcileBotQuotes(plan, orders)).toEqual({
      cancel: [
        { id: 'b', qty: 1 },
        { id: 'c', qty: 5 },
        { id: 'e', qty: 1 },
      ],
      place: [buy('YES', 46, 2), buy('NO', 50, 3)],
    });
    // The direction that got the Coin first is placed first (결정 1의 6).
    expect(reconcileBotQuotes({ ...plan, first: 'noBids' }, orders).place).toEqual([
      buy('NO', 50, 3),
      buy('YES', 46, 2),
    ]);
  });

  it('leaves exactly the plan once applied', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.integer({ min: 1, max: 99 }), fc.integer({ min: 1, max: 5 })), {
          maxLength: 6,
        }),
        fc.array(orderArb, { maxLength: 10 }),
        (yesLevels, orders) => {
          const prices = [...new Set(yesLevels.map(([p]) => p))].sort((a, b) => b - a);
          const plan = {
            first: 'yesBids' as const,
            yesBids: prices.map((p) => ({
              priceCoin: p,
              qty: yesLevels.find(([q]) => q === p)![1],
            })),
            noBids: [],
          };
          const liveOrders = orders.map((o, i) => live(String(i), o));
          const { cancel, place } = reconcileBotQuotes(plan, liveOrders);
          const left = new Map(liveOrders.map((o) => [o.id, o.qty]));
          for (const c of cancel) {
            expect(c.qty).toBeGreaterThan(0);
            expect(c.qty).toBeLessThanOrEqual(left.get(c.id)!);
            left.set(c.id, left.get(c.id)! - c.qty);
          }
          const resting = [
            ...liveOrders.map((o) => ({ ...o, qty: left.get(o.id)! })),
            ...place,
          ].filter((o) => o.qty > 0);
          expect(resting.every((o) => o.side === 'buy' && o.outcome === 'YES')).toBe(true);
          for (const level of plan.yesBids) {
            expect(
              resting.filter((o) => o.priceCoin === level.priceCoin).reduce((n, o) => n + o.qty, 0),
            ).toBe(level.qty);
          }
          expect(resting.every((o) => prices.includes(o.priceCoin))).toBe(true);
        },
      ),
      RUNS,
    );
  });

  it('places what a price lacks beyond one order’s quantity as several orders (#411)', () => {
    // Only a capped plan's level can pass ORDER_QTY_MAX (ADR-0235); each placement stays within.
    const plan = {
      first: 'noBids' as const,
      yesBids: [{ priceCoin: 49, qty: 2 * ORDER_QTY_MAX + 1 }],
      noBids: [{ priceCoin: 50, qty: ORDER_QTY_MAX }],
    };
    expect(reconcileBotQuotes(plan, [live('a', buy('YES', 49, 5))])).toEqual({
      cancel: [],
      place: [
        buy('NO', 50, ORDER_QTY_MAX),
        buy('YES', 49, ORDER_QTY_MAX),
        buy('YES', 49, ORDER_QTY_MAX - 4),
      ],
    });
  });
});

describe('loss-only admission and fill limits (#128)', () => {
  it('enforces L without inventing utilization-stage settings', () => {
    const loss: LossLimits = { maxLoss: 100n };
    const held = book({ coin: 1_000n, invested: 1_000n });
    expect(() => assertLossLimits(loss)).not.toThrow();
    expect(checkBotOrder(held, [], buy('YES', 50, 2), loss, T)).toBe('ok');
    expect(checkBotOrder(held, [], buy('YES', 50, 3), loss, T)).toBe('loss_limit');
    expect(maxBotFillQty(held, [], buy('YES', 50, 10), 10, loss, T)).toBe(2);
  });

  it('keeps the full-policy callers equivalent for every book, order and valid policy', () => {
    fc.assert(
      fc.property(
        bookArb,
        fc.array(orderArb, { maxLength: 12 }),
        orderArb,
        limitsArb,
        (held, live, order, limits) => {
          const loss: LossLimits = { maxLoss: limits.maxLoss };
          expect(checkBotOrder(held, live, order, loss, T)).toBe(
            checkBotOrder(held, live, order, limits, T),
          );
          expect(maxBotFillQty(held, live, order, order.qty, loss, T)).toBe(
            maxBotFillQty(held, live, order, order.qty, limits, T),
          );
        },
      ),
      RUNS,
    );
  });

  it.each([0n, -1n, 100 as unknown as bigint, undefined as unknown as bigint])(
    'still refuses an invalid L: %s',
    (maxLoss) => {
      const loss: LossLimits = { maxLoss };
      expect(() => assertLossLimits(loss)).toThrow(RangeError);
      expect(() => checkBotOrder(book(), [], buy('YES', 50, 1), loss, T)).toThrow(RangeError);
      expect(() => maxBotFillQty(book(), [], buy('YES', 50, 1), 1, loss, T)).toThrow(RangeError);
    },
  );

  it('requires explicit stage settings to choose a stage', () => {
    // A runtime caller cannot turn absent stage settings into experimental defaults.
    const missingStages = { maxLoss: 100n } as RiskLimits;
    expect(() => assertRiskLimits(missingStages)).toThrow(RangeError);
    expect(() => riskStage(0n, missingStages)).toThrow(RangeError);
  });
});

describe('input validation', () => {
  it('keeps the aggregated fill bound identical to full reservation recomputation', () => {
    fc.assert(
      fc.property(
        bookArb,
        fc.array(orderArb, { maxLength: 12 }),
        orderArb,
        limitsArb,
        (held, live, order, limits) => {
          expect(
            maxBotFillQtyFromReservedPnl(reservedPnl(held, live, T), order, order.qty, limits, T),
          ).toBe(maxBotFillQty(held, live, order, order.qty, limits, T));
        },
      ),
      RUNS,
    );
  });

  it('rejects a bad book, limits or order', () => {
    for (const over of [
      { coin: -1n },
      { coin: 1 as unknown as bigint },
      { yesQty: -1 },
      { noQty: 0.5 },
      { invested: -1n },
      { recovered: -1n },
    ] as Partial<BotBook>[]) {
      expect(() => assertBotBook(book(over)), JSON.stringify(Object.keys(over))).toThrow(
        RangeError,
      );
    }
    for (const over of [
      { maxLoss: 0n },
      { reduceAtBp: -1 },
      { reduceAtBp: 9_500 },
      { haltAtBp: 10_001, reduceAtBp: 7_000 },
      { reduceRatioBp: 5_001 },
      { reduceRatioBp: 0.5 },
    ] as Partial<RiskLimits>[]) {
      expect(
        () => assertRiskLimits({ ...LIMITS, ...over }),
        JSON.stringify(over, (_: string, v: unknown) => (typeof v === 'bigint' ? String(v) : v)),
      ).toThrow(RangeError);
    }
    for (const order of [
      { ...buy('YES', 0, 1) },
      { ...buy('YES', 100, 1) },
      { ...buy('YES', 50, 0) },
      { ...buy('YES', 50.5, 1) },
      { ...buy('YES', 50, 1), outcome: 'MAYBE' as 'YES' },
      { ...buy('YES', 50, 1), side: 'hold' as 'buy' },
    ]) {
      expect(() => orderPnlDelta(order, T), JSON.stringify(order)).toThrow(RangeError);
    }
    expect(() =>
      orderPnlDelta(buy('YES', 3, 1), { ...T, tickCoin: 2, priceMinCoin: 2, priceMaxCoin: 98 }),
    ).toThrow(RangeError);
    expect(() => maxBotFillQty(book(), [], buy('YES', 50, 1), -1, LIMITS, T)).toThrow(RangeError);
  });
});
