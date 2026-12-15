import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { CONTRACT_TERMS } from '../contract.js';
import type { Outcome, OrderSide } from '../enums.js';
import { type LadderSettings, type QuoteLevel } from './ladder.js';
import { planMarketMakerQuotes } from './m15-rules.js';
import {
  reconcileBotQuotes,
  type BotBook,
  type BotQuoteChanges,
  type PlannedQuotes,
  type RiskLimits,
} from './risk.js';
import type { SupplyCaps } from './supply-caps.js';

/** The N07 §5.3 caps (M15-Q9) the two 공급 상한 표준값 keys would carry. */
const SUPPLY_CAPS: SupplyCaps = { increaseQty: 20, decreaseQty: 100 };

/*
 * #410 (ADR-0232): the same-behaviour test of the order plan itself. Each golden entry is a bot's
 * state in a C5 market as production's demo markets run (ADR-0214: C5's liquidity version, risk
 * stages 70%·90%·50%) — its holdings and live orders — and the plan the code before #410 made of
 * it: the ladder (`quoteLadder`), the plan the risk trims it to (`planBotQuotes`) and the orders
 * to cancel and place (`reconcileBotQuotes`). The entries were computed at base 22897a08 with
 * those three functions (`same-behaviour.golden.json`, `capturedAt`) and are never re-recorded.
 *
 * The plan now comes from `planMarketMakerQuotes`, the seam the M15 rules branch in, and must equal
 * the golden one for a market without the 'M15 운영 규칙' 표시 and for one with it while every M15
 * key is 미정 (M15-D6, ADR-0215 결정 7). A PR that adds an M15 rule to the plan (#411 on) gives
 * the seam its key's reading and keeps both cases here — with its key 미정 on a marked market,
 * and with a value on an unmarked one — and tests the rule's own plans beside them. A new state
 * is added to the golden from the plan of an unmarked market with every M15 key 미정, which this
 * test holds to the code before #410.
 *
 * #411 (ADR-0235) gives the seam the supply caps a marked version carries (`supplyCaps`, from the
 * two 공급 상한 표준값 keys): 미정 on a marked market is `null`, and an unmarked market never
 * gets them, so its plan is today's whatever the caps would be. Its own plans are tested in
 * `supply-caps.test.ts`. For #412 the same 36 inputs with caps have a second set of outputs,
 * captured with planMarketMakerQuotes and reconcileBotQuotes at 9004d9703 before the rewrite.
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

const capped = JSON.parse(
  readFileSync(new URL('./same-behaviour.capped.golden.json', import.meta.url), 'utf8'),
) as { capturedAt: string; supplyCaps: SupplyCaps; outputs: Record<string, GoldenOutput> };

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
    expect(capped.supplyCaps).toEqual(SUPPLY_CAPS);
    expect(golden.settings).toEqual({ b: 100, levels: 5, quantity: 20, safetyTicks: 1 });
    expect(golden.entries.length).toBeGreaterThanOrEqual(36);
  });

  const CASES = [
    { name: '표시 없음', m15Rules: false, supplyCaps: null },
    { name: 'M15 표시 · 공급 상한 미정', m15Rules: true, supplyCaps: null },
    { name: '표시 없음 · 공급 상한 값 있음', m15Rules: false, supplyCaps: SUPPLY_CAPS },
  ] as const;

  const inputFor = (entry: GoldenEntry, m15Rules: boolean, supplyCaps: SupplyCaps | null) => ({
    settings: golden.settings,
    book: bookOf(entry.input.book),
    liveOrders: entry.input.liveOrders,
    limits: limitsOf(entry.input.limits ?? golden.limits),
    terms: CONTRACT_TERMS,
    m15Rules,
    supplyCaps,
  });
  const planOf = (entry: GoldenEntry, m15Rules: boolean, supplyCaps: SupplyCaps | null) => {
    const input = inputFor(entry, m15Rules, supplyCaps);
    const { ladder, plan } = planMarketMakerQuotes(input);
    return outputOf(ladder, plan, reconcileBotQuotes(plan, input.liveOrders));
  };

  it.each(
    golden.entries.flatMap((entry) =>
      CASES.map(
        ({ name, m15Rules, supplyCaps }) =>
          [entry.name, name, entry, m15Rules, supplyCaps] as const,
      ),
    ),
  )('%s — %s', (_, __, entry, m15Rules, supplyCaps) => {
    expect(planOf(entry, m15Rules, supplyCaps)).toEqual(entry.output);
    // The stage basis alone cannot opt an uncapped or unmarked market into #412.
    const input = inputFor(entry, m15Rules, supplyCaps);
    const original = planMarketMakerQuotes(input);
    expect(original).not.toHaveProperty('plannedWorstLoss');
    expect(planMarketMakerQuotes({ ...input, usePlannedRisk: true })).toStrictEqual(original);
    // Protection cannot opt an unmarked market in (#417).
    expect(planMarketMakerQuotes({ ...input, decreaseOnly: !m15Rules })).toStrictEqual(original);
    // A trial allowance cannot affect an unmarked market (#420).
    if (!m15Rules)
      expect(planMarketMakerQuotes({ ...input, trialRemainingQty: 5 })).toStrictEqual(original);
  });

  it.each(golden.entries)('keeps the #411 plan with planned risk off (#412) — $name', (entry) => {
    const input = inputFor(entry, true, SUPPLY_CAPS);
    for (const request of [input, { ...input, usePlannedRisk: false, decreaseOnly: false }]) {
      const result = planMarketMakerQuotes(request);
      expect(result).not.toHaveProperty('plannedWorstLoss');
      const { ladder, plan } = result;
      expect(outputOf(ladder, plan, reconcileBotQuotes(plan, input.liveOrders))).toStrictEqual(
        capped.outputs[entry.name],
      );
    }
  });

  it('plans differently on a marked market with the supply caps (#411)', () => {
    const differ = golden.entries.filter(
      (entry) => !isDeepStrictEqual(planOf(entry, true, SUPPLY_CAPS), entry.output),
    );
    expect(differ.length).toBeGreaterThan(0);
  });
});
