import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CONTRACT_TERMS } from '../contract.js';
import type { Outcome, OrderSide } from '../enums.js';
import { quoteLadder, type LadderSettings, type QuoteLevel } from './ladder.js';
import {
  planBotQuotes,
  reconcileBotQuotes,
  type BotBook,
  type BotQuoteChanges,
  type LiveBotOrder,
  type PlannedQuotes,
  type RiskLimits,
} from './risk.js';

/*
 * #410 (ADR-0232): the same-behaviour test of the order plan itself. Each golden entry is a bot's
 * state in a C5 market as production's demo markets run (ADR-0214: C5's liquidity version, risk
 * stages 70%·90%·50%) — its holdings and live orders — and the plan the code before #410 made of
 * it: the ladder (`quoteLadder`), the plan the risk trims it to (`planBotQuotes`) and the orders
 * to cancel and place (`reconcileBotQuotes`). The entries were computed at base 22897a08 with
 * those three functions (`same-behaviour.golden.json`, `capturedAt`); the expectations are never
 * re-recorded.
 */

interface GoldenOutput {
  ladder: { yesBids: string; noBids: string };
  plan: Pick<PlannedQuotes, 'stage' | 'overLimit' | 'first'> & {
    yesBids: string;
    noBids: string;
  };
  changes: { cancel: string; place: string };
}
type CoinText<T> = { [K in keyof T]: T[K] extends bigint ? string : T[K] };
interface GoldenEntry {
  name: string;
  input: {
    book: CoinText<BotBook>;
    liveOrders: {
      id: string;
      outcome: Outcome;
      side: OrderSide;
      priceCoin: number;
      qty: number;
      cancelPending?: boolean;
    }[];
    /** C5's limits when absent. */
    limits?: CoinText<RiskLimits>;
  };
  output: GoldenOutput;
}
interface Golden {
  capturedAt: string;
  terms: typeof CONTRACT_TERMS;
  settings: LadderSettings;
  limits: CoinText<RiskLimits>;
  entries: GoldenEntry[];
}

const golden = JSON.parse(
  readFileSync(new URL('./same-behaviour.golden.json', import.meta.url), 'utf8'),
) as Golden;

const limitsOf = (limits: CoinText<RiskLimits>): RiskLimits => ({
  ...limits,
  maxLoss: BigInt(limits.maxLoss),
});
const bookOf = (book: CoinText<BotBook>): BotBook => ({
  ...book,
  coin: BigInt(book.coin),
  invested: BigInt(book.invested),
  recovered: BigInt(book.recovered),
});
const levelsText = (levels: readonly QuoteLevel[]) =>
  levels.map((level) => `${level.priceCoin}×${level.qty}`).join(' ');

/** The golden's words for a plan: prices×quantities, best first, as the fixture writes them. */
function outputOf(
  ladder: { yesBids: readonly QuoteLevel[]; noBids: readonly QuoteLevel[] },
  plan: PlannedQuotes,
  changes: BotQuoteChanges,
): GoldenOutput {
  return {
    ladder: { yesBids: levelsText(ladder.yesBids), noBids: levelsText(ladder.noBids) },
    plan: {
      stage: plan.stage,
      overLimit: plan.overLimit,
      first: plan.first,
      yesBids: levelsText(plan.yesBids),
      noBids: levelsText(plan.noBids),
    },
    changes: {
      cancel: changes.cancel.map((order) => `${order.id}×${order.qty}`).join(' '),
      place: changes.place
        .map((order) => `${order.outcome} ${order.side} ${order.priceCoin}×${order.qty}`)
        .join(', '),
    },
  };
}

describe('the bot order plan equals the pre-#410 plan (ADR-0232)', () => {
  it('was captured with the contract terms and C5 the market maker uses', () => {
    expect(golden.terms).toEqual(CONTRACT_TERMS);
    expect(golden.settings).toEqual({ b: 100, levels: 5, quantity: 20, safetyTicks: 1 });
    expect(golden.entries.length).toBeGreaterThanOrEqual(36);
  });

  it.each(golden.entries.map((entry) => [entry.name, entry] as const))('%s', (_, entry) => {
    const book = bookOf(entry.input.book);
    const liveOrders: LiveBotOrder[] = entry.input.liveOrders;
    const limits = limitsOf(entry.input.limits ?? golden.limits);
    const ladder = quoteLadder(book.noQty - book.yesQty, golden.settings, CONTRACT_TERMS);
    const plan = planBotQuotes(
      ladder,
      book,
      liveOrders,
      golden.settings.quantity,
      limits,
      CONTRACT_TERMS,
    );
    expect(outputOf(ladder, plan, reconcileBotQuotes(plan, liveOrders))).toEqual(entry.output);
  });
});
