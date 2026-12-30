import { describe, expect, it } from 'vitest';
import type { BookOrder, OrderOwner } from '../matching.js';
import type { OrderTerms } from '../orders.js';
import {
  executableRiskLine,
  planRiskIntakeMatch,
  type BotMatchSnapshot,
  type RiskIntakeMatchPlan,
} from './risk-matching.js';
import type { LiveBotOrder } from './risk.js';
import { trialFilledQty, trialLiveQty } from './trial.js';

const bot = { id: 'bot', human: false };
const human = { id: 'human', human: true };
const trial: BotMatchSnapshot = {
  book: { coin: 10_000n, invested: 10_000n, recovered: 0n, yesQty: 2, noQty: 0 },
  limits: { maxLoss: 5_000n },
  supplyCaps: { increaseQty: 20, decreaseQty: 100 },
  trialRemainingQty: 5,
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
const live = (row: BookOrder): LiveBotOrder => ({
  id: row.id,
  outcome: row.outcome,
  side: row.side,
  qty: row.remainingQty,
  priceCoin: row.priceCoin,
});
const run = (
  book: readonly BookOrder[],
  state: BotMatchSnapshot,
  terms: Partial<OrderTerms> = {},
  owner: OrderOwner | null = human,
) => planRiskIntakeMatch(book, { ...buy, ...terms }, 20, owner, state);
function planned(result: RiskIntakeMatchPlan) {
  if (result.kind !== 'planned') throw new Error('Expected executable plan');
  return result;
}
const quote = { timeInForce: 'gtc', limitPriceCoin: 50 } as const;
const refused = { kind: 'bot_risk_rejected', reason: 'loss_limit' };

describe('trial match and depth (#420)', () => {
  it('counts both sides, clips the unsafe remainder and agrees with preview and depth', () => {
    const orders = [bid(1, 6), bid(2, 2, 55)];
    const hidden = { ...live(bid(3, 2)), outcome: 'YES' as const };
    const state = {
      ...trial,
      trialRemainingQty: 4,
      liveOrders: [...orders.map(live), hidden],
    };
    // Two YES are still locked beyond expiry. Of four available NO fills,
    // two reduce through neutral and two use the rest of the allowance.
    const expected = [
      ['1', 2],
      ['2', 2],
    ];
    const depth = executableRiskLine(orders, 'YES', 'buy', state);
    expect(depth.map(({ order }) => [order.id, order.remainingQty])).toEqual(expected);
    for (const owner of [human, null]) {
      const actual = planned(run(orders, state, {}, owner));
      expect(actual.plan.result.fills.map((f) => [f.restingOrderId, f.qty])).toEqual(expected);
      expect(actual.botCancellations).toEqual([{ orderId: '1', ownerId: bot.id, qty: 4 }]);
      expect(actual.plan.referencePriceCoin).toBe(40);
      expect(actual.projectedBook.noQty).toBe(4);
    }
    // Expiry releases the lock only when the expired order leaves the raw book.
    const released = planned(run(orders, { ...trial, trialRemainingQty: 4 }));
    expect(released.plan.result.filledQty).toBe(6);
    expect(released.botCancellations[0]).toMatchObject({ orderId: '1', qty: 2 });
  });

  it('retains a safe partial remainder and its filled allocation across a later order', () => {
    const first = planned(run([bid(1, 7)], trial, { qty: 5 }));
    expect(first.plan.result.filledQty).toBe(5);
    expect(first.botCancellations).toEqual([]);
    const remaining = 5 - Number(trialFilledQty(5n, -2, 3));
    const next = { ...trial, book: first.projectedBook, trialRemainingQty: remaining };
    const rest = bid(1, 2);
    expect(trialLiveQty(next.book, [live(rest)])).toBe(2);
    expect(run([rest], next, { ...quote, outcome: 'NO', qty: 1 }, bot)).toMatchObject(refused);
    expect(run([], next, { ...quote, outcome: 'NO', qty: 2 }, bot).kind).toBe('planned');
    expect(run([], next, { ...quote, outcome: 'NO', qty: 3 }, bot)).toMatchObject(refused);
  });

  it('checks a new quote in full, with all earlier risk-increasing reservations', () => {
    const state = {
      ...trial,
      liveOrders: [{ ...live(bid(1, 3)), outcome: 'YES' as const, cancelPending: true }],
    };
    const terms = { ...quote, outcome: 'NO' } as const;
    const result = planned(run([], state, { ...terms, qty: 4 }, bot));
    expect(result.plan.result).toMatchObject({ filledQty: 0, remainingQty: 4, remainder: 'rest' });
    expect(run([], state, { ...terms, qty: 5 }, bot)).toMatchObject(refused);
  });

  it('continues only decreasing trades after exhaustion, with a stricter protection rule taking priority', () => {
    const state = { ...trial, trialRemainingQty: 0 };
    expect(run([], state, { ...quote, qty: 1 }, bot)).toMatchObject(refused);
    expect(run([], state, { ...quote, outcome: 'NO', qty: 3 }, bot)).toMatchObject(refused);
    expect(run([], state, { ...quote, side: 'sell', qty: 2 }, bot).kind).toBe('planned');
    const mixed = { ...bid(2, 1, 50), side: 'sell' as const, outcome: 'YES' as const };
    const result = planned(run([bid(1, 2), mixed], state));
    expect(result.plan.result.filledQty).toBe(2);
    expect(result.botCancellations).toEqual([{ orderId: '1', ownerId: bot.id, qty: 1 }]);
    const protectedBook = {
      ...trial,
      decreaseOnly: true,
      supplyCaps: { increaseQty: 20, decreaseQty: 1 },
    };
    expect(planned(run([bid(1, 5)], protectedBook)).plan.result.filledQty).toBe(1);
    expect(() => run([], { ...trial, trialRemainingQty: -1 })).toThrow(RangeError);
  });
});
