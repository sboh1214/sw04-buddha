import { describe, expect, it } from 'vitest';
import { CONTRACT_TERMS } from '../contract.js';
import type { BookOrder, OrderOwner } from '../matching.js';
import type { OrderTerms } from '../orders.js';
import { resultPnl, worstLoss, type LiveBotOrder } from './risk.js';
import {
  executableRiskLine,
  planRiskIntakeMatch,
  type BotMatchSnapshot,
  type RiskIntakeMatchPlan,
} from './risk-matching.js';

const bot = { id: 'bot', human: false };
const human = { id: 'human', human: true };
const other = { id: 'other', human: true };
const snapshot: BotMatchSnapshot = {
  book: { coin: 1000n, invested: 1300n, recovered: 0n, yesQty: 6, noQty: 1 },
  limits: { maxLoss: 1000n },
  decreaseOnly: true,
};
const buy: OrderTerms = {
  outcome: 'YES',
  side: 'buy',
  timeInForce: 'ioc',
  limitPriceCoin: 99,
  qty: 20,
  budgetCoin: null,
};
const bid = (arrival: number, qty: number, priceCoin = 60): BookOrder => ({
  id: String(arrival),
  owner: bot,
  outcome: 'NO',
  side: 'buy',
  arrival,
  priceCoin,
  remainingQty: qty,
});
const ask = (arrival: number, qty: number, priceCoin = 50): BookOrder => ({
  ...bid(arrival, qty, priceCoin),
  side: 'sell',
  outcome: 'YES',
});
const live = (order: BookOrder): LiveBotOrder => ({
  id: order.id,
  outcome: order.outcome,
  side: order.side,
  qty: order.remainingQty,
  priceCoin: order.priceCoin,
});
const run = (
  book: readonly BookOrder[],
  state = snapshot,
  terms: Partial<OrderTerms> = {},
  owner: OrderOwner | null = human,
) => planRiskIntakeMatch(book, { ...buy, ...terms }, 20, owner, state);
const planned = (result: RiskIntakeMatchPlan) => {
  expect(result.kind).toBe('planned');
  if (result.kind !== 'planned') throw new Error('Expected executable plan');
  return result;
};

describe('protected resting supply (#417)', () => {
  it('agrees on public depth, anonymous preview and execution through neutral, counting locked remainders once', () => {
    const book = [bid(1, 4), ask(2, 2), { ...ask(3, 3, 55), owner: other }];
    const state = {
      ...snapshot,
      liveOrders: [live(book[0]!), live(book[1]!), { ...live(bid(4, 1)), cancelPending: true }],
    };
    // Five toward neutral, minus two reserved by the sell and one pending cancellation.
    const expected = [
      ['1', 40, 2],
      ['2', 50, 2],
      ['3', 55, 3],
    ];
    const depth = executableRiskLine(book, 'YES', 'buy', state);
    expect(depth.map(({ order, priceCoin }) => [order.id, priceCoin, order.remainingQty])).toEqual(
      expected,
    );
    const actual = planned(run(book, state));
    expect(planned(run(book, state, {}, null))).toEqual({
      ...actual,
      plan: { ...actual.plan, incoming: { ...actual.plan.incoming, owner: null } },
    });
    expect(actual.plan.referencePriceCoin).toBe(40);
    expect(actual.plan.result.fills.map((f) => [f.restingOrderId, f.priceCoin, f.qty])).toEqual(
      expected,
    );
    expect(actual.botCancellations).toEqual([{ orderId: '1', ownerId: bot.id, qty: 2 }]);
    expect(actual.projectedBook).toEqual({ ...snapshot.book, coin: 980n, yesQty: 4, noQty: 3 });
    expect(worstLoss(resultPnl(actual.projectedBook, CONTRACT_TERMS))).toBeLessThan(
      worstLoss(resultPnl(snapshot.book, CONTRACT_TERMS)),
    );
  });

  it('releases a blocked quote, then applies a single decrease cap to the entire walk', () => {
    const book = [bid(1, 2), bid(2, 3, 55), ask(3, 2)];
    const state = { ...snapshot, supplyCaps: { increaseQty: 20, decreaseQty: 3 } };
    const actual = planned(run(book, state));
    expect(actual.plan.referencePriceCoin).toBe(45);
    expect(actual.plan.result.fills.map((f) => [f.restingOrderId, f.qty])).toEqual([
      ['2', 1],
      ['3', 2],
    ]);
    expect(actual.botCancellations.map((c) => [c.orderId, c.qty])).toEqual([
      ['1', 2],
      ['2', 2],
    ]);
    expect(executableRiskLine(book, 'YES', 'buy', state).map((e) => e.order.remainingQty)).toEqual([
      1, 2,
    ]);
    // A reference probe cannot release the actual reservations beyond the user's limit.
    expect(planned(run(book, state, { limitPriceCoin: 39 })).botCancellations).toEqual([]);
  });

  it('cancels only an unsafe bot remainder on a partial take, including a sell outside the sell line', () => {
    const state = { ...snapshot, liveOrders: [live(ask(2, 2))] };
    const sell = { outcome: 'NO', side: 'sell', limitPriceCoin: 1, qty: 1 } as const;
    const excess = planned(run([bid(1, 4)], state, sell));
    expect(excess.plan.result.filledQty).toBe(1);
    expect(excess.botCancellations).toEqual([{ orderId: '1', ownerId: bot.id, qty: 3 }]);
    const safe = planned(run([bid(1, 3)], state, sell));
    expect(safe.plan.result.fills[0]?.restingRemainingQty).toBe(2);
    expect(safe.botCancellations).toEqual([]);
  });

  it.each([1, 3])(
    'blocks nondecreasing quotes with %i YES in a profitable book, preserving human liquidity',
    (yesQty) => {
      const state = { ...snapshot, book: { ...snapshot.book, invested: 1n, yesQty, noQty: 3 } };
      const book = [bid(1, 1), { ...ask(2, 3, 75), owner: other }];
      expect(executableRiskLine(book, 'YES', 'buy', state).map((e) => e.order.id)).toEqual(['2']);
      const actual = planned(run(book, state));
      expect(actual.plan.referencePriceCoin).toBe(75);
      expect(actual.plan.result.filledQty).toBe(3);
      expect(actual.botCancellations).toEqual([{ orderId: '1', ownerId: bot.id, qty: 1 }]);
      expect(actual.projectedBook).toEqual(state.book);
      expect(
        planned(
          run(book, {
            ...state,
            decreaseOnly: false,
            supplyCaps: { increaseQty: 1, decreaseQty: 1 },
          }),
        ).plan.referencePriceCoin,
      ).toBe(40);
    },
  );

  it('keeps the independent per-result limit even when the worst holdings loss would improve', () => {
    const state = { ...snapshot, limits: { maxLoss: 1n } };
    // YES PnL could absorb three bids at 99, but VOID starts at 50 and loses 49 per bid.
    const actual = planned(run([bid(1, 5, 99)], state));
    expect(actual.plan.result.filledQty).toBe(1);
    expect(actual.botCancellations[0]?.qty).toBe(4);
  });
});

describe('protected bot admission (#417)', () => {
  const terms = { outcome: 'NO', timeInForce: 'gtc', limitPriceCoin: 50, qty: 3 } as const;
  const seller = { ...ask(1, 1, 40), outcome: 'NO' as const, owner: other };
  const rejection = { kind: 'bot_risk_rejected', reason: 'loss_limit' };

  it('reserves the entire incoming quantity including a GTC remainder and equivalent pending sells', () => {
    const state = { ...snapshot, liveOrders: [{ ...live(ask(3, 2)), cancelPending: true }] };
    const accepted = planned(run([seller], state, terms, bot));
    expect(accepted.plan.result).toMatchObject({
      filledQty: 1,
      remainingQty: 2,
      remainder: 'rest',
    });
    for (const timeInForce of ['gtc', 'ioc'] as const) {
      const refused = run([seller], state, { ...terms, timeInForce, qty: 4 }, bot);
      expect(refused).toMatchObject(rejection);
      expect(refused).not.toHaveProperty('plan');
    }
  });

  it('mirrors the allowance across outcomes and treats sales as the equivalent bid direction', () => {
    const state = { ...snapshot, book: { ...snapshot.book, yesQty: 2, noQty: 4 } };
    expect(run([], state, { ...terms, qty: 1 }, bot)).toMatchObject(rejection);
    expect(run([], state, { ...terms, side: 'sell', qty: 2 }, bot).kind).toBe('planned');
    expect(run([], state, { ...terms, side: 'sell', qty: 3 }, bot)).toMatchObject(rejection);
    expect(run([], state, { ...terms, outcome: 'YES', qty: 2 }, bot).kind).toBe('planned');
  });

  it('checks only actual IOC budget fills and atomically refuses an excess at a later price', () => {
    const state = {
      ...snapshot,
      supplyCaps: { increaseQty: 10, decreaseQty: 3 },
      liveOrders: [live(ask(3, 1))],
    };
    const budget = { outcome: 'NO', qty: null, budgetCoin: 200n } as const;
    const second = { ...seller, id: '2', arrival: 2, priceCoin: 45 };
    const fits = planned(run([seller, second], state, budget, bot));
    expect(fits.plan.result).toMatchObject({ filledQty: 2, amountCoin: 85n, unspentCoin: 115n });
    const excess = run([seller, { ...second, remainingQty: 2 }], state, budget, bot);
    expect(excess).toMatchObject(rejection);
    expect(excess).not.toHaveProperty('projectedBook');
    expect(excess).not.toHaveProperty('plan');
  });

  it('preserves asset refusals before the protection guard', () => {
    for (const order of [{ qty: 30 }, { qty: null, budgetCoin: 1001n }]) {
      const refusal = run([{ ...ask(1, 2), owner: other }], snapshot, order, bot);
      expect(refusal).toMatchObject({
        kind: 'bot_asset_rejected',
        reason: 'insufficient_coin',
        referencePriceCoin: 50,
        protectedLimitPriceCoin: 70,
      });
    }
    expect(run([], snapshot, { ...terms, side: 'sell', qty: 2 }, bot)).toMatchObject({
      kind: 'bot_asset_rejected',
      reason: 'insufficient_contracts',
    });
  });
});
