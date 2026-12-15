import { describe, expect, it } from 'vitest';
import { CONTRACT_TERMS as terms } from '../contract.js';
import { planMarketMakerQuotes, type MarketMakerPlanInput } from './m15-rules.js';
import { marketMakerPlanReservation } from './plan-reservation.js';
import { reconcileBotQuotes, reservedPnl, worstLoss, type BotBook } from './risk.js';
import { planCappedBotQuotes, sideSupply } from './supply-caps.js';

const opening: BotBook = { coin: 960n, invested: 960n, recovered: 0n, yesQty: 0, noQty: 0 };
const bid = (priceCoin: number, qty: number) => ({ priceCoin, qty });
const caps = { increaseQty: 20, decreaseQty: 100 };
const limits = { maxLoss: 960n, reduceAtBp: 7000, haltAtBp: 9000, reduceRatioBp: 5000 };
const input: MarketMakerPlanInput = {
  book: opening,
  settings: { b: 1000, levels: 5, quantity: 20, safetyTicks: 1 },
  limits,
  terms,
  liveOrders: [],
  m15Rules: true,
  supplyCaps: caps,
};

describe('the market share of the global reservation (#414)', () => {
  it.each([
    { supplyCaps: caps, usePlannedRisk: false, maxLoss: 960n },
    { supplyCaps: null, usePlannedRisk: false, maxLoss: 960n },
    { supplyCaps: caps, usePlannedRisk: true, maxLoss: 10_000n },
  ])(
    'reallocates Coin to the second side with $supplyCaps and planned risk $usePlannedRisk',
    ({ supplyCaps, usePlannedRisk, maxLoss }) => {
      const request = { ...input, supplyCaps, usePlannedRisk, limits: { ...limits, maxLoss } };
      const local = planMarketMakerQuotes(request);
      expect(local.plan.yesBids).toEqual([bid(48, 20)]);
      expect(local.plan.noBids).toEqual([]);
      expect(marketMakerPlanReservation(local.plan, opening, terms)).toBe(960n);
      expect(planMarketMakerQuotes({ ...request, maxReservedLossCoin: 960n })).toStrictEqual(local);

      const target = planMarketMakerQuotes({ ...request, maxReservedLossCoin: 480n });
      expect(target).toStrictEqual({
        ...local,
        plan: { ...local.plan, yesBids: [bid(48, 10)], noBids: [bid(48, 10)] },
      });
      expect(marketMakerPlanReservation(target.plan, opening, terms)).toBe(480n);
      const liveOrders = reconcileBotQuotes(target.plan, []).place;
      expect(
        planMarketMakerQuotes({ ...request, liveOrders, maxReservedLossCoin: 480n }),
      ).toStrictEqual(target);
    },
  );

  it.each([
    [1_200n, 'reduce', 5],
    [960n, 'halt', 0],
  ] as const)('keeps the local %s loss limit for staging (#412)', (maxLoss, stage, qty) => {
    const target = planMarketMakerQuotes({
      ...input,
      usePlannedRisk: true,
      limits: { ...limits, maxLoss },
      maxReservedLossCoin: 240n,
    });
    expect(target.plannedWorstLoss).toBe(960n);
    const levels = qty ? [bid(48, qty)] : [];
    expect(target.plan).toStrictEqual({
      stage,
      first: 'yesBids',
      overLimit: false,
      yesBids: levels,
      noBids: levels,
    });
  });

  it('does not expand local L or limit an unmarked market', () => {
    const request = { ...input, limits: { ...limits, maxLoss: 240n } };
    const local = planMarketMakerQuotes(request);
    expect(marketMakerPlanReservation(local.plan, opening, terms)).toBe(240n);
    expect(planMarketMakerQuotes({ ...request, maxReservedLossCoin: 960n })).toStrictEqual(local);
    const unmarked = { ...input, m15Rules: false };
    expect(planMarketMakerQuotes({ ...unmarked, maxReservedLossCoin: 0n })).toStrictEqual(
      planMarketMakerQuotes(unmarked),
    );
  });

  it('reserves pending cancellations once, including their Coin and curve positions', () => {
    const pending = {
      outcome: 'YES',
      side: 'buy',
      priceCoin: 48,
      qty: 5,
      cancelPending: true,
    } as const;
    const request = { ...input, liveOrders: [pending] };
    const { plan } = planMarketMakerQuotes({ ...request, maxReservedLossCoin: 480n });
    expect(plan.yesBids).toEqual([bid(48, 5)]);
    expect(plan.noBids).toEqual([bid(48, 10)]);
    expect(
      worstLoss(reservedPnl(opening, [pending, ...reconcileBotQuotes(plan, []).place], terms)),
    ).toBe(480n);
    expect(() => planMarketMakerQuotes({ ...request, maxReservedLossCoin: 239n })).toThrow(
      RangeError,
    );
  });

  it('stops at the first level that does not fit and never skips to a cheaper bid', () => {
    const ladder = {
      yesBids: [bid(55, 2), bid(50, 4), bid(20, 2)],
      noBids: [bid(35, 5), bid(10, 4)],
    };
    const target = (max: bigint) =>
      planCappedBotQuotes(ladder, opening, [], 20, caps, limits, terms, false, max);
    expect(marketMakerPlanReservation(target(350n), opening, terms)).toBe(350n);
    const partial = target(210n);
    expect(partial.yesBids).toEqual([bid(55, 2), bid(50, 2)]);
    expect(partial.noBids).toEqual([bid(35, 5), bid(10, 3)]);
    expect(marketMakerPlanReservation(partial, opening, terms)).toBe(210n);
    expect(target(109n).yesBids).toEqual([bid(55, 1)]);
  });

  it.each([caps, null])('allows zero loss and counts recovered Coin with %s', (supplyCaps) => {
    const request = { ...input, supplyCaps, maxReservedLossCoin: 0n };
    expect(planMarketMakerQuotes(request).plan).toMatchObject({ yesBids: [], noBids: [] });
    const book = { ...opening, recovered: 96n };
    const { plan } = planMarketMakerQuotes({ ...request, book });
    expect(plan.yesBids).toEqual([bid(48, 2)]);
    expect(plan.noBids).toEqual([bid(48, 2)]);
    expect(marketMakerPlanReservation(plan, book, terms)).toBe(0n);
  });

  it('retains the bids to neutral at the holdings floor, including asymmetric VOID', () => {
    const split = { ...terms, voidPayoutYesCoin: 25, voidPayoutNoCoin: 75 };
    const book = { ...opening, noQty: 3, coin: 760n };
    const ladder = { yesBids: [bid(80, 6)], noBids: [bid(19, 3)] };
    const target = planCappedBotQuotes(ladder, book, [], 20, caps, limits, split, false, 200n);
    expect(target).toMatchObject({ yesBids: [bid(80, 3)], noBids: [] });
    // Initial PnL (-200, 100, 25). Three YES bids lose 240 on NO and 165 on VOID.
    expect(reservedPnl(book, reconcileBotQuotes(target, []).place, split)).toEqual({
      YES: -200n,
      NO: -140n,
      VOID: -140n,
    });
    expect(marketMakerPlanReservation(target, book, split)).toBe(200n);
    expect(() => planMarketMakerQuotes({ ...input, book, maxReservedLossCoin: 199n })).toThrow(
      RangeError,
    );
  });

  it('keeps a full decrease cap even if the opposite bid fills before refresh (#411)', () => {
    const book = { ...opening, coin: 35_770n, invested: 40_000n, yesQty: 100 };
    const request = {
      ...input,
      book,
      usePlannedRisk: true,
      settings: { ...input.settings, b: 200 },
      limits: { ...limits, maxLoss: 10_000n },
    };
    const { plan: proposed } = planMarketMakerQuotes(request);
    const price = proposed.yesBids[0]!.priceCoin;
    const limit = 4_230n + BigInt(price);
    const { plan: target } = planMarketMakerQuotes({ ...request, maxReservedLossCoin: limit });
    expect(target.yesBids).toEqual([bid(price, 1)]);
    expect(target.noBids).toEqual(proposed.noBids);
    expect(marketMakerPlanReservation(target, book, terms)).toBe(limit);
    const after = { ...book, yesQty: 101, coin: book.coin - BigInt(price) };
    const resting = reconcileBotQuotes(target, []).place.filter((o) => o.outcome === 'NO');
    expect(sideSupply(after, resting, terms).noBids).toEqual({ decreasing: 100, increasing: 0 });
  });

  it('keeps large levels together even when placement splits them into orders', () => {
    const ladder = { yesBids: [bid(48, 2_000_000)], noBids: [] };
    const book = { ...opening, coin: 100_000_000n, invested: 100_000_000n };
    const largeCaps = { increaseQty: 2_000_000, decreaseQty: 100 };
    const target = planCappedBotQuotes(
      ladder,
      book,
      [],
      2_000_000,
      largeCaps,
      { ...limits, maxLoss: 100_000_000n },
      terms,
      false,
      72_000_047n,
    );
    expect(target.yesBids).toEqual([bid(48, 1_500_000)]);
    expect(marketMakerPlanReservation(target, book, terms)).toBe(72_000_000n);
  });
});
