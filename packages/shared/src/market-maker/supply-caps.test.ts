import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ORDER_QTY_MAX } from '../constants.js';
import { CONTRACT_TERMS } from '../contract.js';
import { type LadderSettings, type QuoteLevel, quoteLadder } from './ladder.js';
import { planMarketMakerQuotes } from './m15-rules.js';
import {
  type BotBook,
  type BotOrder,
  type PlanBotOrder,
  type PlannedQuotes,
  type QuoteDirection,
  type RiskLimits,
  orderPnlDelta,
  planBotQuotes,
  reconcileBotQuotes,
  reservedPnl,
  resultPnl,
  worstLoss,
} from './risk.js';
import {
  type SupplyCaps,
  cappedLadderSettings,
  classifySupplyUnit,
  planCappedBotQuotes,
  sideSupply,
  supplyCapsOf,
} from './supply-caps.js';

// #411 (ADR-0235): the risk-increasing/-decreasing classification (M15-D19) and the caps.
const T = CONTRACT_TERMS;
const RUNS = { numRuns: 300 };
const CAPS: SupplyCaps = { increaseQty: 20, decreaseQty: 100 };
const SETTINGS: LadderSettings = { b: 20, safetyTicks: 0, levels: 5, quantity: 20 };
const LIMITS: RiskLimits = {
  maxLoss: 1_000_000n,
  reduceAtBp: 7_000,
  haltAtBp: 9_000,
  reduceRatioBp: 5_000,
};
const SIDES: readonly QuoteDirection[] = ['yesBids', 'noBids'];

/** A book holding `yes` YES and `no` NO bought at 50 each, with plenty of Coin left. */
const holding = (yes: number, no: number, coin = 10_000_000n): BotBook => ({
  coin,
  yesQty: yes,
  noQty: no,
  invested: coin + BigInt(50 * (yes + no)),
  recovered: 0n,
});
const order = (
  outcome: 'YES' | 'NO',
  side: 'buy' | 'sell',
  priceCoin: number,
  qty: number,
): BotOrder => ({ outcome, side, priceCoin, qty });
const pend = (orders: readonly BotOrder[]): PlanBotOrder[] =>
  orders.map((o) => ({ ...o, cancelPending: true }));
const total = (levels: readonly QuoteLevel[]) => levels.reduce((s, l) => s + l.qty, 0);
const asOrders = (plan: Pick<PlannedQuotes, 'yesBids' | 'noBids'>): BotOrder[] => [
  ...plan.yesBids.map((l) => order('YES', 'buy', l.priceCoin, l.qty)),
  ...plan.noBids.map((l) => order('NO', 'buy', l.priceCoin, l.qty)),
];
const plan = (
  book: BotBook,
  live: readonly PlanBotOrder[] = [],
  over: {
    caps?: SupplyCaps;
    limits?: Partial<RiskLimits>;
    settings?: Partial<LadderSettings>;
  } = {},
) => {
  const settings = { ...SETTINGS, ...over.settings };
  const caps = over.caps ?? CAPS;
  const ladder = quoteLadder(book.noQty - book.yesQty, cappedLadderSettings(settings, caps), T);
  const limits = { ...LIMITS, ...over.limits };
  return planCappedBotQuotes(ladder, book, live, settings.quantity, caps, limits, T);
};

describe('classifySupplyUnit and sideSupply (M15-D19)', () => {
  // The two ways onto each side, from short, flat and long YES, resting or pending a cancel.
  const WAYS: Record<QuoteDirection, readonly BotOrder[]> = {
    yesBids: [order('YES', 'buy', 40, 1), order('NO', 'sell', 60, 1)],
    noBids: [order('NO', 'buy', 40, 1), order('YES', 'sell', 60, 1)],
  };
  const BOOKS = [
    ['held NO > YES (d > 0)', holding(0, 30)],
    ['neutral (d = 0)', holding(10, 10)],
    ['held YES > NO (d < 0)', holding(30, 0)],
  ] as const;
  const cases = SIDES.flatMap((side) =>
    WAYS[side].flatMap((way) =>
      BOOKS.flatMap(([name, book]) =>
        [false, true].map((pending) => [side, way, name, book, pending] as const),
      ),
    ),
  );

  it.each(cases)('%s: %o from %s (pending %s)', (side, way, _name, book, pending) => {
    const d = book.noQty - book.yesQty;
    const towardNeutral = side === 'yesBids' ? d > 0 : d < 0;
    const live = pending ? pend([way]) : [way];
    const supply = sideSupply(book, live, T);
    expect(supply[side]).toEqual(
      towardNeutral ? { decreasing: 1, increasing: 0 } : { decreasing: 0, increasing: 1 },
    );
    const other = side === 'yesBids' ? 'noBids' : 'yesBids';
    expect(supply[other]).toEqual({ decreasing: 0, increasing: 0 });
    // The classifier agrees, from the holdings' PnL and d.
    expect(classifySupplyUnit({ pnl: resultPnl(book, T), d }, side, orderPnlDelta(way, T))).toBe(
      towardNeutral ? 'decreasing' : 'increasing',
    );
  });

  it('needs both conditions: an imbalance-reducing contract that raises the worst loss is increasing', () => {
    // Not reachable from a real book under valid terms (each such contract lowers the worst
    // loss), so the classifier is checked on a position of its own.
    const pnl = { YES: -10n, NO: 0n, VOID: 0n };
    const delta = { YES: -1n, NO: 5n, VOID: 0n };
    expect(classifySupplyUnit({ pnl, d: 3 }, 'yesBids', delta)).toBe('increasing');
    expect(classifySupplyUnit({ pnl, d: 3 }, 'yesBids', { ...delta, YES: 0n })).toBe('decreasing');
    // Lowering the worst loss is not enough on its own either.
    expect(classifySupplyUnit({ pnl, d: -3 }, 'yesBids', { YES: 5n, NO: 0n, VOID: 0n })).toBe(
      'increasing',
    );
  });

  it('sums a side over every price and order, stopping the decreasing ones at neutral', () => {
    const book = holding(25, 0); // d = −25: NO bids and YES sells reduce it
    const orders = [
      order('NO', 'buy', 30, 10),
      order('YES', 'sell', 75, 8), // stands at a NO bid of 25
      order('NO', 'buy', 20, 12),
      order('YES', 'buy', 40, 4),
    ];
    expect(sideSupply(book, orders, T)).toEqual({
      noBids: { decreasing: 25, increasing: 5 },
      yesBids: { decreasing: 0, increasing: 4 },
    });
  });

  it('counts at most |d| decreasing contracts, on the side toward neutral only', () => {
    const orderArb = fc.record({
      outcome: fc.constantFrom('YES' as const, 'NO' as const),
      side: fc.constantFrom('buy' as const, 'sell' as const),
      priceCoin: fc.integer({ min: T.priceMinCoin, max: T.priceMaxCoin }),
      qty: fc.integer({ min: 1, max: 40 }),
    });
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 200 }),
        fc.integer({ min: 0, max: 200 }),
        fc.array(orderArb, { maxLength: 6 }),
        (yes, no, orders) => {
          const book = holding(yes, no);
          const d = no - yes;
          const supply = sideSupply(book, orders, T);
          expect(supply.yesBids.decreasing).toBe(
            d > 0 ? Math.min(d, supply.yesBids.decreasing + supply.yesBids.increasing) : 0,
          );
          expect(supply.noBids.decreasing).toBe(
            d < 0 ? Math.min(-d, supply.noBids.decreasing + supply.noBids.increasing) : 0,
          );
        },
      ),
      RUNS,
    );
  });
});

describe('planCappedBotQuotes (M15-D19, ADR-0235)', () => {
  it('posts at most 20 risk-increasing contracts a side from neutral, with no 호가 단계 limit', () => {
    const book = holding(0, 0);
    const capped = plan(book);
    expect(total(capped.yesBids)).toBe(20);
    expect(total(capped.noBids)).toBe(20);
    expect(capped.yesBids.length).toBeGreaterThan(SETTINGS.levels);
    // Today's plan of the same version stops at five prices.
    const ladder = quoteLadder(0, SETTINGS, T);
    const today = planBotQuotes(ladder, book, [], SETTINGS.quantity, LIMITS, T);
    expect(today.yesBids).toHaveLength(SETTINGS.levels);
    expect(sideSupply(book, asOrders(capped), T)).toEqual({
      yesBids: { decreasing: 0, increasing: 20 },
      noBids: { decreasing: 0, increasing: 20 },
    });
  });

  it('posts risk-decreasing contracts up to 100 and no further', () => {
    const book = holding(150, 0); // d = −150
    const capped = plan(book);
    expect(sideSupply(book, asOrders(capped), T).noBids).toEqual({
      decreasing: 100,
      increasing: 0,
    });
    // At d = −150 and b = 20 the YES curve is below one tick: no YES bid at all.
    expect(capped.yesBids).toEqual([]);
  });

  it('ends the decreasing ones where YES and NO holdings are equal, then counts increasing', () => {
    const book = holding(30, 0); // d = −30
    const capped = plan(book);
    expect(sideSupply(book, asOrders(capped), T).noBids).toEqual({
      decreasing: 30,
      increasing: 20,
    });
    // Mirrored: held NO.
    const mirrored = holding(0, 30);
    expect(sideSupply(mirrored, asOrders(plan(mirrored)), T).yesBids).toEqual({
      decreasing: 30,
      increasing: 20,
    });
  });

  it.each(['YES', 'NO'] as const)(
    'keeps the opposite side capped after a partial %s fill',
    (outcome) => {
      const yes = outcome === 'YES';
      const book = { ...holding(yes ? 100 : 0, yes ? 0 : 100, 35_770n), invested: 40_000n };
      const result = plan(book, [], {
        settings: { b: 200, safetyTicks: 1 },
        limits: { maxLoss: 10_000n },
      });
      const bids = yes ? result.yesBids : result.noBids;
      expect(bids[0]!.qty).toBeGreaterThan(1);
      const after = {
        ...book,
        coin: book.coin - BigInt(bids[0]!.priceCoin),
        yesQty: yes ? 101 : 0,
        noQty: yes ? 0 : 101,
      };
      const opposite = yes ? 'noBids' : 'yesBids';
      const resting = asOrders(result).filter((o) => o.outcome !== outcome);
      expect(sideSupply(after, resting, T)[opposite]).toEqual({ decreasing: 100, increasing: 0 });
    },
  );

  it('counts pending cancels on either side when guarding against opposite fills', () => {
    const book = holding(100, 0);
    const settings = { b: 200, safetyTicks: 1 };
    // With one YES pending, the NO side must stop at 100 even if no new YES can be posted.
    const yes = pend([order('YES', 'buy', 36, 1)]);
    expect(total(plan(book, yes, { settings, caps: { ...CAPS, increaseQty: 1 } }).noBids)).toBe(
      100,
    );
    // 101 NO pending cannot be trimmed, so no new YES may turn the 101st into a decreasing one.
    const no = pend([order('NO', 'buy', 40, 101)]);
    expect(plan(book, no, { settings }).yesBids).toEqual([]);
    // There is room for every bid if even a full YES fill can only bring |d| to 100.
    expect(total(plan(holding(80, 0), [], { settings }).noBids)).toBe(100);
  });

  it('spends Coin released by shortening the first side on the other side', () => {
    const book = { ...holding(100, 0, 6_450n), invested: 10_680n };
    const result = plan(book, [], {
      settings: { b: 200, safetyTicks: 1 },
      limits: { maxLoss: 10_000n },
    });
    expect([total(result.noBids), total(result.yesBids)]).toEqual([100, 20]);
  });

  it('mirrors the shorter side for a decrease cap below the increase cap', () => {
    const options = {
      settings: { b: 200, safetyTicks: 1 },
      caps: { increaseQty: 20, decreaseQty: 10 },
    };
    const yes = plan(holding(1, 0), [], options);
    const no = plan(holding(0, 1), [], options);
    expect([total(yes.yesBids), total(yes.noBids)]).toEqual([20, 10]);
    expect(yes.yesBids).toEqual(no.noBids);
    expect(yes.noBids).toEqual(no.yesBids);
  });

  it('keeps the risk-increasing ones under the 기본 물량 when the cap is above it (I-4 4)', () => {
    const book = holding(0, 0);
    const capped = plan(book, [], { caps: { increaseQty: 50, decreaseQty: 100 } });
    expect(total(capped.yesBids)).toBe(SETTINGS.quantity);
    const small = plan(book, [], { caps: { increaseQty: 7, decreaseQty: 100 } });
    expect([total(small.yesBids), total(small.noBids)]).toEqual([7, 7]);
  });

  it('places a level past one order’s quantity as several orders, each within it', () => {
    // A flat curve puts every contract at one price: with 10 held NO, the YES side's one level
    // holds 10 decreasing and 1,000,000 increasing contracts — more than one order may.
    // Spend all Coin on that first side so no opposite fill can reclassify the 11th contract.
    const book = holding(0, 10, 49n * BigInt(ORDER_QTY_MAX + 10));
    const capped = plan(book, [], {
      caps: { increaseQty: ORDER_QTY_MAX, decreaseQty: 10 },
      limits: { maxLoss: 10n ** 12n },
      settings: { b: 1e20, quantity: ORDER_QTY_MAX },
    });
    expect(capped.yesBids).toHaveLength(1);
    expect(capped.yesBids[0]!.qty).toBe(ORDER_QTY_MAX + 10);
    const { cancel, place } = reconcileBotQuotes(capped, []);
    expect(cancel).toEqual([]);
    expect(place.every((o) => o.qty >= 1 && o.qty <= ORDER_QTY_MAX)).toBe(true);
    for (const [side, outcome] of [
      ['yesBids', 'YES'],
      ['noBids', 'NO'],
    ] as const) {
      for (const level of capped[side]) {
        const placed = place.filter(
          (o) => o.outcome === outcome && o.priceCoin === level.priceCoin,
        );
        expect(placed.reduce((n, o) => n + o.qty, 0)).toBe(level.qty);
      }
    }
  });

  it('counts pending cancels, ahead of the new contracts or behind them', () => {
    const book = holding(0, 0);
    const ladder = quoteLadder(0, cappedLadderSettings(SETTINGS, CAPS), T);
    const best = ladder.yesBids[0]!.priceCoin;
    const ahead = pend([order('YES', 'buy', best + 5, 15)]);
    const behind = pend([order('YES', 'buy', 1, 15)]);
    for (const live of [ahead, behind]) {
      const capped = plan(book, live);
      expect(total(capped.yesBids)).toBe(5);
      expect(sideSupply(book, [...live, ...asOrders(capped)], T).yesBids).toEqual({
        decreasing: 0,
        increasing: 20,
      });
    }
    // A YES sell pending its cancel is on the NO side.
    const sell = pend([order('YES', 'sell', 99, 12)]);
    expect(total(plan(book, sell).noBids)).toBe(8);
  });

  it('judges pending contracts behind a new one again: bringing d to neutral turns them increasing', () => {
    const book = holding(10, 0); // d = −10
    const behind = pend([order('NO', 'buy', 1, 25)]); // alone: 10 decreasing, 15 increasing
    expect(sideSupply(book, behind, T).noBids).toEqual({ decreasing: 10, increasing: 15 });
    const capped = plan(book, behind);
    expect(total(capped.noBids)).toBe(5);
    // Five new ones and five pending bring d to neutral; the other twenty pending are past it.
    expect(sideSupply(book, [...behind, ...asOrders(capped)], T).noBids).toEqual({
      decreasing: 10,
      increasing: 20,
    });
  });

  it('keeps only risk-decreasing contracts at halt and past L, and the ratio at reduce', () => {
    const book = holding(150, 0); // worst loss 7,500
    const halt = plan(book, [], { limits: { maxLoss: 8_000n } });
    expect(halt.stage).toBe('halt');
    expect(sideSupply(book, asOrders(halt), T)).toEqual({
      noBids: { decreasing: 100, increasing: 0 },
      yesBids: { decreasing: 0, increasing: 0 },
    });
    const reduce = plan(book, [], { limits: { maxLoss: 10_000n } });
    expect(reduce.stage).toBe('reduce');
    // min(20, 기본 물량 20) × 50% = 10 risk-increasing a side; the decreasing ones are not cut.
    const supply = sideSupply(book, asOrders(reduce), T);
    expect(supply.noBids.decreasing).toBe(100);
    expect(supply.yesBids.increasing).toBeLessThanOrEqual(10);
    // The ratio cuts the capped supply: an increase cap of 7 leaves 3 at reduce, not 7.
    const short = holding(20, 0); // worst loss 1,000 of 1,400: reduce, with room under L
    const smallCap = { caps: { increaseQty: 7, decreaseQty: 1 }, limits: { maxLoss: 1_400n } };
    const reduceSmall = plan(short, [], smallCap);
    expect(reduceSmall.stage).toBe('reduce');
    expect(sideSupply(short, asOrders(reduceSmall), T).yesBids.increasing).toBe(3);
    const wideCap = { ...smallCap, caps: { increaseQty: 20, decreaseQty: 1 } };
    expect(sideSupply(short, asOrders(plan(short, [], wideCap)), T).yesBids.increasing).toBe(10);
    // Past L with a resting order (결정 2): no risk-increasing contract.
    const resting = [order('YES', 'buy', 50, 10)];
    const over = plan(holding(0, 0), resting, { limits: { maxLoss: 100n } });
    expect(over.overLimit).toBe(true);
    expect([over.yesBids, over.noBids]).toEqual([[], []]);
    const overHeld = plan(holding(150, 0), resting, { limits: { maxLoss: 100n } });
    expect(sideSupply(holding(150, 0), asOrders(overHeld), T).yesBids.increasing).toBe(0);
    expect(total(overHeld.noBids)).toBeGreaterThan(0);
  });

  it('keeps every side it adds to within both caps, pending cancels included, and within L', () => {
    const pendingArb = fc.array(
      fc.record({
        outcome: fc.constantFrom('YES' as const, 'NO' as const),
        side: fc.constantFrom('buy' as const, 'sell' as const),
        priceCoin: fc.integer({ min: T.priceMinCoin, max: T.priceMaxCoin }),
        qty: fc.integer({ min: 1, max: 30 }),
      }),
      { maxLength: 4 },
    );
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 300 }),
        fc.integer({ min: 0, max: 300 }),
        fc.bigInt({ min: 0n, max: 20_000n }),
        fc.bigInt({ min: 1n, max: 30_000n }),
        fc.integer({ min: 1, max: 40 }),
        fc.integer({ min: 1, max: 60 }),
        fc.integer({ min: 1, max: 150 }),
        pendingArb,
        (yes, no, coin, maxLoss, quantity, increaseQty, decreaseQty, pendingOrders) => {
          const book = holding(yes, no, coin);
          const caps = { increaseQty, decreaseQty };
          const live = pend(pendingOrders);
          const limits = { ...LIMITS, maxLoss };
          const result = plan(book, live, { caps, limits, settings: { quantity } });
          const supply = sideSupply(book, [...live, ...asOrders(result)], T);
          // Even if the entire opposite side fills first, a plan may not create a new
          // decrease-cap breach. Pending cancels alone can already be over this limit.
          const waiting = sideSupply(book, live, T);
          const qty = (s: typeof supply, side: QuoteDirection) =>
            s[side].increasing + s[side].decreasing;
          for (const side of SIDES) {
            const opposite = side === 'yesBids' ? 'noBids' : 'yesBids';
            const d = side === 'yesBids' ? no - yes : yes - no;
            const worst = (s: typeof supply) =>
              Math.min(qty(s, side), Math.max(0, d + qty(s, opposite)));
            expect(worst(supply)).toBeLessThanOrEqual(Math.max(decreaseQty, worst(waiting)));
          }
          const normal = Math.min(increaseQty, quantity);
          const share = result.overLimit
            ? 0
            : { normal, reduce: Math.floor(normal / 2), halt: 0 }[result.stage];
          for (const side of SIDES) {
            if (result[side].length === 0) continue;
            expect(supply[side].increasing).toBeLessThanOrEqual(share);
            expect(supply[side].decreasing).toBeLessThanOrEqual(decreaseQty);
          }
          const before = worstLoss(reservedPnl(book, live, T));
          const after = worstLoss(reservedPnl(book, [...live, ...asOrders(result)], T));
          expect(after <= maxLoss || after <= before).toBe(true);
          const spent = asOrders(result).reduce((sum, o) => sum + BigInt(o.priceCoin * o.qty), 0n);
          expect(spent).toBeLessThanOrEqual(coin);
        },
      ),
      RUNS,
    );
  });
});

describe('planMarketMakerQuotes with supply caps (#411)', () => {
  const input = (book: BotBook) => ({
    settings: SETTINGS,
    book,
    liveOrders: [],
    limits: LIMITS,
    terms: T,
  });
  const today = (book: BotBook) => {
    const ladder = quoteLadder(book.noQty - book.yesQty, SETTINGS, T);
    return { ladder, plan: planBotQuotes(ladder, book, [], SETTINGS.quantity, LIMITS, T) };
  };

  it('plans as today without the marker or without caps, and capped with both', () => {
    for (const book of [holding(0, 0), holding(40, 0), holding(0, 130)]) {
      expect(planMarketMakerQuotes({ ...input(book), m15Rules: false, supplyCaps: CAPS })).toEqual(
        today(book),
      );
      expect(planMarketMakerQuotes({ ...input(book), m15Rules: true, supplyCaps: null })).toEqual(
        today(book),
      );
      expect(planMarketMakerQuotes({ ...input(book), m15Rules: true })).toEqual(today(book));
      const capped = planMarketMakerQuotes({ ...input(book), m15Rules: true, supplyCaps: CAPS });
      expect(capped.ladder).toEqual(
        quoteLadder(book.noQty - book.yesQty, cappedLadderSettings(SETTINGS, CAPS), T),
      );
      expect(capped.plan).toEqual(plan(book));
    }
  });

  it('reads a version row’s pair of caps', () => {
    expect(supplyCapsOf({ supplyIncreaseCap: null, supplyDecreaseCap: null })).toBeNull();
    expect(supplyCapsOf({ supplyIncreaseCap: 20, supplyDecreaseCap: 100 })).toEqual(CAPS);
    expect(() => supplyCapsOf({ supplyIncreaseCap: 20, supplyDecreaseCap: null })).toThrow();
    expect(() => cappedLadderSettings(SETTINGS, { increaseQty: 0, decreaseQty: 1 })).toThrow(
      RangeError,
    );
  });
});
