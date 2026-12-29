import type { ContractTerms } from '../contract.js';
import { quoteLadder, type LadderSettings, type QuoteLadder } from './ladder.js';
import { protectionAllowance } from './protection.js';
import type { BotBook, PlanBotOrder, PlannedQuotes, RiskLimits } from './risk.js';
import { cappedLadderSettings, planCappedBotQuotes, type SupplyCaps } from './supply-caps.js';
import { trialPlanLimits } from './trial.js';

/** One cycle's inputs to the bot's order plan (`planMarketMakerQuotes`). */
export interface MarketMakerPlanInput {
  /** The liquidity version's b, 안전 간격 and 기본 물량. */
  readonly settings: LadderSettings;
  readonly book: BotBook;
  readonly liveOrders: readonly PlanBotOrder[];
  /** The version's L and the three risk stages (ADR-0124 결정 4). */
  readonly limits: RiskLimits;
  readonly terms: ContractTerms;
  /** The version's supply caps (`supplyCapsOf`). */
  readonly supplyCaps: SupplyCaps;
  /** #414. The global allowance, covering holdings and pending cancels. Applied only to
   * final placement, never to stage calculation. */
  readonly maxReservedLossCoin?: bigint;
  /** #417. A market in protection posts only decreasing orders. */
  readonly decreaseOnly?: boolean;
  /** #420. Approval quantity less increasing fills, before live reservations. */
  readonly trialRemainingQty?: number;
}

export interface MarketMakerPlan {
  /** The ladder along the curve from the bot's d (`quoteLadder`). */
  readonly ladder: QuoteLadder;
  /** That ladder trimmed to the stage, the caps, L and the Coin (`planCappedBotQuotes`). */
  readonly plan: PlannedQuotes;
  /** The unreduced plan's reservation, which determined the stage. */
  readonly plannedWorstLoss: bigint;
}

/**
 * The bot's order plan of one cycle, the one place the market maker cycle (@buddha/db
 * `runMarketMakerCycle`) makes it: the ladder for d = held NO − held YES, trimmed by the supply
 * caps and the risk (`planCappedBotQuotes`). Protection takes priority over a trial's allowance.
 */
export function planMarketMakerQuotes(input: MarketMakerPlanInput): MarketMakerPlan {
  const { settings, book, liveOrders, limits, terms, supplyCaps } = input;
  const protection = input.decreaseOnly ? protectionAllowance(book, supplyCaps) : undefined;
  const trial =
    !protection && input.trialRemainingQty !== undefined
      ? trialPlanLimits(book, liveOrders, input.trialRemainingQty, terms)
      : undefined;
  const ladder = quoteLadder(
    book.noQty - book.yesQty,
    cappedLadderSettings(settings, supplyCaps),
    terms,
  );
  const { plannedWorstLoss, ...plan } = planCappedBotQuotes(
    ladder,
    book,
    liveOrders,
    settings.quantity,
    supplyCaps,
    limits,
    terms,
    input.maxReservedLossCoin,
    protection,
    trial,
  );
  return { ladder, plan, plannedWorstLoss };
}
