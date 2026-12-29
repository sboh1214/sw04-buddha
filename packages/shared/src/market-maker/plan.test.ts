import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CONTRACT_TERMS } from '../contract.js';
import type { LadderSettings, QuoteLevel } from './ladder.js';
import { planMarketMakerQuotes, type MarketMakerPlanInput } from './plan.js';
import {
  orderPnlDelta,
  reconcileBotQuotes,
  reservedPnl,
  resultPnl,
  worstLoss,
  type BotBook,
  type LiveBotOrder,
  type PlannedQuotes,
  type RiskLimits,
} from './risk.js';
import type { SupplyCaps } from './supply-caps.js';

/*
 * The bot's whole order plan pinned as text: for a book and its live orders, the ladder, the plan
 * the stage, caps and L trim it to, the loss that plan would reserve, and the orders to cancel and
 * place. Regenerate an entry only when a rule changes its result.
 */
type CoinText<T> = { [K in keyof T]: T[K] extends bigint ? string : T[K] };
type Limits = CoinText<RiskLimits>;
interface Golden {
  terms: typeof CONTRACT_TERMS;
  settings: LadderSettings;
  limits: Limits;
  supplyCaps: SupplyCaps;
  entries: {
    name: string;
    /** The file's limits when absent. */
    input: { book: CoinText<BotBook>; liveOrders: LiveBotOrder[]; limits?: Limits };
    output: {
      plannedWorstLoss: string;
      ladder: { yesBids: string; noBids: string };
      plan: Pick<PlannedQuotes, 'stage' | 'overLimit' | 'first'> & {
        yesBids: string;
        noBids: string;
      };
      changes: { cancel: string; place: string };
    };
  }[];
}
const golden = JSON.parse(
  readFileSync(new URL('./plan.golden.json', import.meta.url), 'utf8'),
) as Golden;

const text = (levels: readonly QuoteLevel[]) =>
  levels.map((level) => `${level.priceCoin}×${level.qty}`).join(' ');

function run({ input }: Golden['entries'][number]) {
  const limits = input.limits ?? golden.limits;
  const book = {
    ...input.book,
    coin: BigInt(input.book.coin),
    invested: BigInt(input.book.invested),
    recovered: BigInt(input.book.recovered),
  };
  const result = planMarketMakerQuotes({
    settings: golden.settings,
    book,
    liveOrders: input.liveOrders,
    limits: { ...limits, maxLoss: BigInt(limits.maxLoss) },
    terms: CONTRACT_TERMS,
    supplyCaps: golden.supplyCaps,
  });
  return { book, ...result, changes: reconcileBotQuotes(result.plan, input.liveOrders) };
}

describe('the bot order plan', () => {
  it('is pinned with the contract terms the market maker uses', () => {
    expect(golden.terms).toEqual(CONTRACT_TERMS);
    expect(golden.entries).toHaveLength(36);
  });

  it.each(golden.entries)('$name', (entry) => {
    const { ladder, plan, plannedWorstLoss, changes } = run(entry);
    expect({
      plannedWorstLoss: String(plannedWorstLoss),
      ladder: { yesBids: text(ladder.yesBids), noBids: text(ladder.noBids) },
      plan: {
        stage: plan.stage,
        overLimit: plan.overLimit,
        first: plan.first,
        yesBids: text(plan.yesBids),
        noBids: text(plan.noBids),
      },
      changes: {
        cancel: changes.cancel.map((order) => `${order.id}×${order.qty}`).join(' '),
        place: changes.place
          .map((order) => `${order.outcome} ${order.side} ${order.priceCoin}×${order.qty}`)
          .join(', '),
      },
    }).toEqual(entry.output);
  });

  it('reserves at normal exactly the loss that chose the stage', () => {
    const normal = golden.entries.map((entry) => ({ entry, ...run(entry) }));
    const checked = normal.filter(({ plan }) => plan.stage === 'normal');
    expect(checked.length).toBeGreaterThan(0);
    for (const { entry, book, plan, plannedWorstLoss } of checked) {
      const pending = entry.input.liveOrders.filter((order) => order.cancelPending);
      const target = reconcileBotQuotes(plan, []).place;
      expect(
        worstLoss(reservedPnl(book, [...pending, ...target], CONTRACT_TERMS)),
        entry.name,
      ).toBe(plannedWorstLoss);
    }
  });
});

describe('planMarketMakerQuotes over a changing book', () => {
  const settings: LadderSettings = { b: 30, safetyTicks: 1, quantity: 10 };
  const limits: RiskLimits = {
    maxLoss: 1_000n,
    reduceAtBp: 7_000,
    haltAtBp: 9_000,
    reduceRatioBp: 5_000,
  };
  const supplyCaps = { increaseQty: 20, decreaseQty: 100 };
  const opening: BotBook = { coin: 5_000n, invested: 5_000n, recovered: 0n, yesQty: 0, noQty: 0 };
  const planned = (book: BotBook, over: Partial<MarketMakerPlanInput> = {}) =>
    planMarketMakerQuotes({
      settings,
      book,
      liveOrders: [],
      limits,
      terms: CONTRACT_TERMS,
      supplyCaps,
      ...over,
    }).plan;
  const spent = (levels: readonly QuoteLevel[]) =>
    levels.reduce((sum, level) => sum + level.priceCoin * level.qty, 0);
  const qty = (levels: readonly QuoteLevel[]) => levels.reduce((sum, level) => sum + level.qty, 0);
  /** The bot buys `level`, then burns the pairs it holds. */
  const bought = (book: BotBook, outcome: 'YES' | 'NO', level: QuoteLevel): BotBook => {
    const yes = book.yesQty + (outcome === 'YES' ? level.qty : 0);
    const no = book.noQty + (outcome === 'NO' ? level.qty : 0);
    const pairs = Math.min(yes, no);
    return {
      ...book,
      coin: book.coin - BigInt(level.priceCoin * level.qty) + BigInt(pairs * 100),
      yesQty: yes - pairs,
      noQty: no - pairs,
    };
  };

  it('spends short Coin on the risk-lowering direction first', () => {
    for (const [held, first, other] of [
      ['yesQty', 'noBids', 'yesBids'],
      ['noQty', 'yesBids', 'noBids'],
    ] as const) {
      const book = { ...opening, coin: 300n, invested: 1_800n, [held]: 30 };
      const plan = planned(book, { limits: { ...limits, maxLoss: 10_000n } });
      expect(plan.first).toBe(first);
      expect(qty(plan[first])).toBeGreaterThan(0);
      expect(spent(plan[first]) + spent(plan[other])).toBeLessThanOrEqual(300);
    }
  });

  it('adds nothing and cancels every live bid while a lowered L is passed', () => {
    const resting = reconcileBotQuotes(planned(opening), []).place;
    const live = resting.map((order, i): LiveBotOrder => ({ id: String(i), ...order }));
    const lowered = { limits: { ...limits, maxLoss: 100n } };
    const plan = planned(opening, { ...lowered, liveOrders: live });
    expect(plan).toMatchObject({ overLimit: true, yesBids: [], noBids: [] });
    expect(reconcileBotQuotes(plan, live)).toEqual({
      cancel: live.map(({ id, qty }) => ({ id, qty })),
      place: [],
    });
    const waiting = live.map((order) => ({ ...order, cancelPending: true }));
    expect(planned(opening, { ...lowered, liveOrders: waiting }).overLimit).toBe(true);
    expect(planned(opening, lowered).overLimit).toBe(false);
  });

  it('raises the YES price under one-way buying, stops at halt and never passes L', () => {
    let book = opening;
    const stages: string[] = [];
    let lastBestNoBid = Infinity;
    for (let round = 0; round < 60; round++) {
      const plan = planned(book);
      stages.push(plan.stage);
      expect(
        worstLoss(reservedPnl(book, reconcileBotQuotes(plan, []).place, CONTRACT_TERMS)),
      ).toBeLessThanOrEqual(limits.maxLoss);
      // A YES buyer takes the best NO bid (a pair): the bot buys NO, the YES price goes up.
      const best = plan.noBids[0];
      if (best === undefined) break;
      expect(best.priceCoin).toBeLessThanOrEqual(lastBestNoBid);
      lastBestNoBid = best.priceCoin;
      const loss = orderPnlDelta({ outcome: 'NO', side: 'buy', ...best }, CONTRACT_TERMS);
      expect(loss.YES).toBeLessThan(0n);
      book = bought(book, 'NO', best);
    }
    expect(stages[0]).toBe('normal');
    expect(stages).toContain('reduce');
    expect(stages.at(-1)).toBe('halt');
    expect(worstLoss(resultPnl(book, CONTRACT_TERMS))).toBeLessThan(limits.maxLoss);
    // At halt the bot still offers to buy YES back, never more NO.
    expect(planned(book).noBids).toEqual([]);
    expect(planned(book).yesBids.length).toBeGreaterThan(0);
  });
});
