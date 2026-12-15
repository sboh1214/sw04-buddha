import { describe, expect, it } from 'vitest';
import { CONTRACT_TERMS as terms } from '../contract.js';
import { planMarketMakerQuotes } from './m15-rules.js';
import { marketMakerPlanReservation, trimMarketMakerReservation } from './plan-reservation.js';
import { reconcileBotQuotes, reservedPnl, type BotBook, type PlannedQuotes } from './risk.js';
import { sideSupply } from './supply-caps.js';

const opening: BotBook = { coin: 40_000n, invested: 40_000n, recovered: 0n, yesQty: 0, noQty: 0 };
const bid = (priceCoin: number, qty: number) => ({ priceCoin, qty });
const plan: PlannedQuotes = {
  stage: 'reduce',
  first: 'noBids',
  overLimit: false,
  yesBids: [bid(55, 2), bid(50, 4), bid(20, 2)],
  noBids: [bid(35, 5), bid(10, 4)],
};

describe('the market share of the global reservation (#414)', () => {
  it('reserves the worst result of the full target and accepts exact equality', () => {
    // YES bids lose 350 on NO. NO bids lose 215 on YES. Only the 55 bids lose on VOID.
    expect(marketMakerPlanReservation(plan, opening, terms)).toBe(350n);
    expect(trimMarketMakerReservation(plan, opening, 350n, terms)).toStrictEqual(plan);
  });

  it('trims each side independently at the first level that does not fit', () => {
    const target = trimMarketMakerReservation(plan, opening, 210n, terms);
    expect(target).toStrictEqual({
      ...plan,
      yesBids: [bid(55, 2), bid(50, 2)],
      noBids: [bid(35, 5), bid(10, 3)],
    });
    expect(marketMakerPlanReservation(target, opening, terms)).toBe(210n);
    expect(trimMarketMakerReservation(target, opening, 210n, terms)).toStrictEqual(target);
    // The spare 54 on NO would fit a 50 bid but may not skip the second 55.
    expect(trimMarketMakerReservation(plan, opening, 109n, terms).yesBids).toEqual([bid(55, 1)]);
    expect(marketMakerPlanReservation(plan, opening, terms)).toBe(350n);
  });

  it('allows zero loss and counts recovered Coin in the holdings', () => {
    expect(trimMarketMakerReservation(plan, opening, 0n, terms)).toStrictEqual({
      ...plan,
      yesBids: [],
      noBids: [],
    });
    const book = { ...opening, recovered: 80n };
    const target = trimMarketMakerReservation(plan, book, 0n, terms);
    expect(target).toStrictEqual({ ...plan, yesBids: [bid(55, 1)], noBids: [bid(35, 2)] });
    expect(marketMakerPlanReservation(target, book, terms)).toBe(0n);
  });

  it('retains the bids to neutral at the holdings floor, including asymmetric VOID', () => {
    const split = { ...terms, voidPayoutYesCoin: 25, voidPayoutNoCoin: 75 };
    const book = { ...opening, noQty: 3, coin: 39_800n };
    const proposed: PlannedQuotes = {
      ...plan,
      first: 'yesBids',
      yesBids: [bid(80, 6)],
      noBids: [bid(19, 3)],
    };
    const target = trimMarketMakerReservation(proposed, book, 200n, split);
    expect(target).toStrictEqual({ ...proposed, yesBids: [bid(80, 3)], noBids: [] });
    // Initial PnL (-200, 100, 25). Three YES bids lose 240 on NO and 165 on VOID.
    expect(reservedPnl(book, reconcileBotQuotes(target, []).place, split)).toEqual({
      YES: -200n,
      NO: -140n,
      VOID: -140n,
    });
    expect(marketMakerPlanReservation(target, book, split)).toBe(200n);
    expect(() => trimMarketMakerReservation(proposed, book, 199n, split)).toThrow(RangeError);
  });

  it('keeps a full decrease cap even if the opposite bid fills before refresh (#411)', () => {
    const book = { ...opening, coin: 35_770n, yesQty: 100 };
    const { plan: proposed } = planMarketMakerQuotes({
      book,
      liveOrders: [],
      terms,
      m15Rules: true,
      usePlannedRisk: true,
      settings: { b: 200, levels: 5, quantity: 20, safetyTicks: 1 },
      supplyCaps: { increaseQty: 20, decreaseQty: 100 },
      limits: { maxLoss: 10_000n, reduceAtBp: 7_000, haltAtBp: 9_000, reduceRatioBp: 5_000 },
    });
    const price = proposed.yesBids[0]!.priceCoin;
    const limit = 4_230n + BigInt(price);
    const target = trimMarketMakerReservation(proposed, book, limit, terms);
    expect(target.yesBids).toEqual([bid(price, 1)]);
    expect(target.noBids).toEqual(proposed.noBids);
    expect(marketMakerPlanReservation(target, book, terms)).toBe(limit);
    const after = { ...book, yesQty: 101, coin: book.coin - BigInt(price) };
    const resting = reconcileBotQuotes(target, []).place.filter((o) => o.outcome === 'NO');
    expect(sideSupply(after, resting, terms).noBids).toEqual({ decreasing: 100, increasing: 0 });
  });

  it('keeps large levels together even when placement splits them into orders', () => {
    const large = { ...plan, yesBids: [bid(48, 2_000_000)], noBids: [] };
    const book = { ...opening, coin: 100_000_000n, invested: 100_000_000n };
    const target = trimMarketMakerReservation(large, book, 72_000_047n, terms);
    expect(target.yesBids).toEqual([bid(48, 1_500_000)]);
    expect(marketMakerPlanReservation(target, book, terms)).toBe(72_000_000n);
  });
});
