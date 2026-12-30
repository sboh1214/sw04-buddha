import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { CONTRACT_TERMS } from '../contract.js';
import type { BookOrder, OrderOwner } from '../matching.js';
import { planIntakeMatch, type OrderTerms } from '../orders.js';
import { maxBotFillQtyFromReservedPnl, reservedPnl, type BotBook, type BotOrder } from './risk.js';
import { planRiskIntakeMatch, type RiskIntakeMatchPlan } from './risk-matching.js';

const HUMAN: OrderOwner = { id: 'human', human: true };
const OTHER: OrderOwner = { id: 'other', human: true };
const BOT: OrderOwner = { id: 'bot', human: false };
const HOLDINGS: BotBook = { coin: 1000n, invested: 1000n, recovered: 0n, yesQty: 0, noQty: 0 };
const CAPS = { increaseQty: 20, decreaseQty: 100 };
const TERMS: OrderTerms = {
  outcome: 'YES',
  side: 'buy',
  timeInForce: 'ioc',
  limitPriceCoin: 99,
  qty: 20,
  budgetCoin: null,
};
const bid = (id: string, priceCoin = 50, qty = 10, arrival = 1): BookOrder => ({
  id,
  owner: BOT,
  outcome: 'NO',
  side: 'buy',
  priceCoin,
  remainingQty: qty,
  arrival,
});
const ask = (id: string, priceCoin = 60, qty = 10, arrival = 3): BookOrder => ({
  id,
  owner: OTHER,
  outcome: 'YES',
  side: 'sell',
  priceCoin,
  remainingQty: qty,
  arrival,
});
const orderOf = (order: BookOrder): BotOrder => ({
  outcome: order.outcome,
  side: order.side,
  priceCoin: order.priceCoin,
  qty: order.remainingQty,
});
const run = (
  book: readonly BookOrder[],
  terms: Partial<OrderTerms> = {},
  holdings = HOLDINGS,
  maxLoss = 100n,
  owner: OrderOwner | null = HUMAN,
) =>
  planRiskIntakeMatch(book, { ...TERMS, ...terms }, 20, owner, {
    book: holdings,
    limits: { maxLoss },
    supplyCaps: CAPS,
  });
const planned = (result: RiskIntakeMatchPlan) => {
  expect(result.kind).toBe('planned');
  if (result.kind !== 'planned') throw new Error('Expected executable plan');
  return result;
};

describe('sequential bot risk intake', () => {
  it('reserves elapsed but still locked orders without making them executable (#424)', () => {
    const resting = bid('resting', 50, 1);
    const elapsed = bid('elapsed', 50, 2);
    const snapshot = {
      book: HOLDINGS,
      limits: { maxLoss: 100n },
      supplyCaps: CAPS,
      liveOrders: [elapsed, resting].map((o) => ({ id: o.id, ...orderOf(o) })),
    };
    const result = planned(planRiskIntakeMatch([resting], TERMS, 20, HUMAN, snapshot));
    expect(result.plan.result.fills).toEqual([]);
    expect(result.botCancellations.map((o) => o.orderId)).toEqual(['resting']);
    const incoming = {
      ...TERMS,
      outcome: 'NO',
      qty: 1,
      limitPriceCoin: 50,
      timeInForce: 'gtc',
    } as const;
    expect(planRiskIntakeMatch([], incoming, 20, BOT, snapshot)).toMatchObject({
      kind: 'bot_risk_rejected',
      reason: 'loss_limit',
    });
  });

  it('keeps projected assets and all retained reservations consistent across arbitrary walks', () => {
    const entry = fc.record({
      owner: fc.constantFrom(BOT, OTHER),
      outcome: fc.constantFrom('YES' as const, 'NO' as const),
      side: fc.constantFrom('buy' as const, 'sell' as const),
      priceCoin: fc.integer({ min: 1, max: 99 }),
      remainingQty: fc.integer({ min: 1, max: 20 }),
    });
    fc.assert(
      fc.property(
        fc.array(entry, { maxLength: 12 }),
        fc.constantFrom('YES' as const, 'NO' as const),
        fc.constantFrom('buy' as const, 'sell' as const),
        fc.integer({ min: 1, max: 99 }),
        fc.integer({ min: 1, max: 100 }),
        fc.bigInt({ min: 1n, max: 3000n }),
        fc.bigInt({ min: 198000n, max: 202000n }),
        (rows, outcome, side, limitPriceCoin, qty, maxLoss, invested) => {
          const book = rows.map((row, arrival) => ({ ...row, id: String(arrival), arrival }));
          const holdings = { ...HOLDINGS, coin: 100000n, yesQty: 1000, noQty: 1000, invested };
          const before = structuredClone({ book, holdings });
          const result = planned(
            run(book, { outcome, side, limitPriceCoin, qty }, holdings, maxLoss),
          );
          const projected = { ...holdings };
          const remaining = new Map(
            book.filter((order) => !order.owner.human).map((order) => [order.id, orderOf(order)]),
          );
          const initialPnl = reservedPnl(holdings, [...remaining.values()], CONTRACT_TERMS);
          for (const fill of result.plan.result.fills) {
            const original = remaining.get(fill.restingOrderId);
            if (!original) continue;
            const delta = original.side === 'buy' ? fill.qty : -fill.qty;
            projected.coin -= BigInt(original.priceCoin) * BigInt(delta);
            if (original.outcome === 'YES') projected.yesQty += delta;
            else projected.noQty += delta;
            if (original.qty === fill.qty) remaining.delete(fill.restingOrderId);
            else remaining.set(fill.restingOrderId, { ...original, qty: original.qty - fill.qty });
          }
          for (const cancellation of result.botCancellations) {
            expect(remaining.get(cancellation.orderId)?.qty).toBe(cancellation.qty);
            remaining.delete(cancellation.orderId);
          }
          expect(result.projectedBook).toEqual(projected);
          expect({ book, holdings }).toEqual(before);
          const finalPnl = reservedPnl(projected, [...remaining.values()], CONTRACT_TERMS);
          for (const scenario of ['YES', 'NO', 'VOID'] as const) {
            const floor = initialPnl[scenario] < -maxLoss ? initialPnl[scenario] : -maxLoss;
            expect(finalPnl[scenario]).toBeGreaterThanOrEqual(floor);
          }
        },
      ),
      { numRuns: 400 },
    );
  });

  it('preserves ordinary results and call shapes when no bot risk policy is supplied', () => {
    expect(planIntakeMatch.length).toBe(4);
    const book = [ask('a')];
    const result = planned(run(book));
    expect(result.plan).toEqual(planIntakeMatch(book, TERMS, 20, HUMAN));
    expect(result.botCancellations).toEqual([]);
    expect(result.projectedBook).toEqual(HOLDINGS);
  });

  it('releases a zero-risk quote before evaluating the next quote, on separate reference/actual clones', () => {
    const first = bid('first', 50);
    const second = bid('second', 40, 10, 2);
    for (const [current, other] of [
      [first, second],
      [second, first],
    ] as const) {
      expect(
        maxBotFillQtyFromReservedPnl(
          reservedPnl(HOLDINGS, [orderOf(other)], CONTRACT_TERMS),
          orderOf(current),
          10,
          { maxLoss: 100n },
          CONTRACT_TERMS,
        ),
      ).toBe(0);
    }
    const result = planned(run([first, second]));
    expect(result.plan.referencePriceCoin).toBe(60);
    expect(result.plan.result.fills).toMatchObject([
      {
        restingOrderId: 'second',
        qty: 2,
        priceCoin: 60,
        restingPriceCoin: 40,
        restingRemainingQty: 8,
      },
    ]);
    expect(result.botCancellations).toEqual([
      { orderId: 'first', ownerId: 'bot', qty: 10 },
      { orderId: 'second', ownerId: 'bot', qty: 8 },
    ]);
    // The bot paid NO's price, not the converted YES price; collateral is not counted twice.
    expect(result.projectedBook).toEqual({ ...HOLDINGS, coin: 920n, noQty: 2 });
  });

  it.each([
    [40, [], 0],
    [50, [{ orderId: 'first', ownerId: 'bot', qty: 10 }], 0],
    [
      60,
      [
        { orderId: 'first', ownerId: 'bot', qty: 10 },
        { orderId: 'second', ownerId: 'bot', qty: 8 },
      ],
      2,
    ],
  ] as const)(
    'only cancels encountered quotes at actual limit %i',
    (limitPriceCoin, cancels, qty) => {
      const result = planned(run([bid('first'), bid('second', 40, 10, 2)], { limitPriceCoin }));
      expect(result.plan.referencePriceCoin).toBe(60);
      expect(result.plan.protectedLimitPriceCoin).toBe(limitPriceCoin);
      expect(result.botCancellations).toEqual(cancels);
      expect(result.plan.result.filledQty).toBe(qty);
    },
  );

  it('cancels the unsafe full remainder even when the incoming quantity is below its safe cap', () => {
    const result = planned(run([bid('b', 40)], { qty: 1 }));
    expect(result.plan.result.fills[0]).toMatchObject({ qty: 1, restingRemainingQty: 9 });
    expect(result.botCancellations).toEqual([{ orderId: 'b', ownerId: 'bot', qty: 9 }]);
    expect(result.projectedBook).toEqual({ ...HOLDINGS, coin: 960n, noQty: 1 });
  });

  it('keeps a safe partial remainder and never mutates the source holdings or book', () => {
    const book = [bid('b', 40, 2)];
    const before = structuredClone({ book, holdings: HOLDINGS });
    const result = planned(run(book, { qty: 1 }));
    expect(result.botCancellations).toEqual([]);
    expect(result.plan.result.fills[0]?.restingRemainingQty).toBe(1);
    expect({ book, holdings: HOLDINGS }).toEqual(before);
  });

  it('continues to later human quotes after capped bot fills', () => {
    const result = planned(run([bid('b', 50), ask('a', 60)], { qty: 5 }));
    expect(result.plan.result.fills.map((fill) => [fill.restingOrderId, fill.qty])).toEqual([
      ['b', 2],
      ['a', 3],
    ]);
    expect(result.plan.result.amountCoin).toBe(280n);
    expect(result.botCancellations).toEqual([{ orderId: 'b', ownerId: 'bot', qty: 8 }]);
    expect(result.projectedBook).toEqual({ ...HOLDINGS, coin: 900n, noQty: 2 });
  });

  it('uses the updated holdings after each fill for later risk caps', () => {
    const book = [bid('a', 50, 1), bid('b', 40, 10, 2)];
    const result = planned(run(book));
    // First is zero because second reserves too much; removing it allows exactly two of b.
    expect(result.botCancellations.map((c) => [c.orderId, c.qty])).toEqual([
      ['a', 1],
      ['b', 8],
    ]);
    const remaining: BotOrder[] = [];
    const pnl = reservedPnl(result.projectedBook, remaining, CONTRACT_TERMS);
    expect(Object.values(pnl).every((value) => value >= -100n)).toBe(true);
  });

  it('honors budget affordability before zero-risk cancellation', () => {
    const result = planned(run([bid('a'), bid('b', 40, 10, 2)], { qty: null, budgetCoin: 49n }));
    expect(result.plan.result.stop).toBe('budget_spent');
    expect(result.botCancellations).toEqual([]);
  });

  it('caps a budget buyer and proceeds within the original budget', () => {
    const result = planned(run([bid('b'), ask('a', 60)], { qty: null, budgetCoin: 225n }));
    expect(result.plan.result).toMatchObject({
      filledQty: 4,
      amountCoin: 220n,
      unspentCoin: 5n,
      stop: 'budget_spent',
    });
    expect(result.botCancellations).toEqual([{ orderId: 'b', ownerId: 'bot', qty: 8 }]);
  });

  it('uses the original sell leg for bot trades', () => {
    const botAsk = { ...ask('b', 60, 10), owner: BOT };
    const holdings = { ...HOLDINGS, yesQty: 10, invested: 1500n };
    const result = planned(run([botAsk], { qty: 1 }, holdings, 1000n));
    expect(result.projectedBook).toEqual({ ...holdings, coin: 1060n, yesQty: 9 });
    expect(result.botCancellations).toEqual([]);
  });

  it('preserves arrival order at equal prices and does not count human fills as bot assets', () => {
    const result = planned(run([bid('b', 40, 2, 2), ask('a', 60, 1, 1)], { qty: 2 }));
    expect(result.plan.result.fills.map((fill) => fill.restingOrderId)).toEqual(['a', 'b']);
    expect(result.projectedBook).toEqual({ ...HOLDINGS, coin: 960n, noQty: 1 });
  });

  it('allows ownerless projections without exposing another matching algorithm', () => {
    const result = planned(run([bid('b')], { qty: 1 }, HOLDINGS, 100n, null));
    expect(result.plan.result.filledQty).toBe(1);
    expect(result.botCancellations[0]?.qty).toBe(9);
  });
});

describe('incoming bot admission', () => {
  const GTC = { timeInForce: 'gtc', limitPriceCoin: 50, qty: 2 } as const;
  const POST_ONLY = { kind: 'bot_post_only_rejected' };
  const place = (
    book: readonly BookOrder[],
    terms: Partial<OrderTerms> = {},
    holdings = HOLDINGS,
    maxLoss = 1000n,
  ) => run(book, { ...GTC, ...terms }, holdings, maxLoss, BOT);

  it('refuses a quote that would match a sale of the same outcome at once', () => {
    expect(place([ask('a', 50, 1)])).toEqual(POST_ONLY);
    expect(place([ask('a', 49, 1)])).toEqual(POST_ONLY);
    // The quote is not cut to a safe price either: one tick above the bid it rests in full.
    expect(planned(place([ask('a', 51, 1)])).plan).toMatchObject({
      protectedLimitPriceCoin: 50,
      result: { filledQty: 0, remainingQty: 2, remainder: 'rest' },
    });
  });

  it('refuses a quote that would match a bid of the opposite outcome at once', () => {
    // A person bids 60 for NO: a YES bid of 40 or more makes a pair with it.
    const person = { ...bid('p', 60, 1), owner: OTHER };
    expect(place([person], { limitPriceCoin: 40 })).toEqual(POST_ONLY);
    expect(place([person], { limitPriceCoin: 41 })).toEqual(POST_ONLY);
    expect(planned(place([person], { limitPriceCoin: 39 })).plan.result).toMatchObject({
      filledQty: 0,
      remainder: 'rest',
    });
    // The mirror: a NO bid against a person's YES bid.
    const yes = { ...person, outcome: 'YES' as const, priceCoin: 60 };
    expect(place([yes], { outcome: 'NO', limitPriceCoin: 40 })).toEqual(POST_ONLY);
    expect(place([yes], { outcome: 'NO', limitPriceCoin: 39 }).kind).toBe('planned');
  });

  it('refuses a sale below a resting bid and never matches its own quotes either', () => {
    const buyer = { ...ask('p', 45, 1), side: 'buy' as const };
    const holdings = { ...HOLDINGS, yesQty: 2, invested: 1100n };
    const sale = { side: 'sell', limitPriceCoin: 45 } as const;
    expect(place([buyer], sale, holdings)).toEqual(POST_ONLY);
    expect(place([buyer], { ...sale, limitPriceCoin: 46 }, holdings).kind).toBe('planned');
    expect(place([bid('own', 50, 1)])).toEqual(POST_ONLY);
  });

  it('does not widen the check to people: their order still matches the same book', () => {
    const result = planned(run([ask('a', 50, 1)], GTC));
    expect(result.plan.result).toMatchObject({ filledQty: 1, remainingQty: 1, remainder: 'rest' });
  });

  it('checks the book before the assets and the loss limit', () => {
    const poor = { ...HOLDINGS, coin: 1n, invested: 1n };
    expect(place([ask('a', 50, 1)], {}, poor, 1n)).toEqual(POST_ONLY);
  });

  it('reserves the whole quote with the live bot orders', () => {
    expect(place([], { qty: 2 }, HOLDINGS, 100n).kind).toBe('planned');
    const old = { ...bid('old', 40, 1), outcome: 'YES' as const };
    const result = place([old], { qty: 2 }, HOLDINGS, 100n);
    expect(result).toMatchObject({ kind: 'bot_risk_rejected', reason: 'loss_limit' });
    expect(result).not.toHaveProperty('plan');
    expect(result).not.toHaveProperty('botCancellations');
  });

  it('returns asset refusals with the price they were checked at', () => {
    expect(place([], {}, { ...HOLDINGS, coin: 99n, invested: 99n })).toMatchObject({
      kind: 'bot_asset_rejected',
      reason: 'insufficient_coin',
      protectedLimitPriceCoin: 50,
    });
    expect(place([], { side: 'sell', qty: 1 })).toMatchObject({
      kind: 'bot_asset_rejected',
      reason: 'insufficient_contracts',
    });
  });

  it.each([{ timeInForce: 'ioc' }, { timeInForce: 'ioc', qty: null, budgetCoin: 99n }] as const)(
    'accepts no taking order of a bot: %o',
    (terms) => {
      expect(() => place([], terms)).toThrow(RangeError);
    },
  );

  it('does not hide malformed snapshot errors as risk refusals', () => {
    expect(() => run([], {}, { ...HOLDINGS, coin: -1n })).toThrow(RangeError);
    expect(() => run([], {}, HOLDINGS, 0n)).toThrow(RangeError);
  });
});
