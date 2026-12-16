import type { ContractTerms } from '../contract.js';
import { quoteLadder, type LadderSettings, type QuoteLadder } from './ladder.js';
import { protectionAllowance } from './protection.js';
import {
  planBotQuotes,
  type BotBook,
  type PlanBotOrder,
  type PlannedQuotes,
  type RiskLimits,
} from './risk.js';
import { cappedLadderSettings, planCappedBotQuotes, type SupplyCaps } from './supply-caps.js';
import { trialPlanLimits } from './trial.js';

/**
 * 'M15 운영 규칙' 표시 (#410, ADR-0232; ADR-0215 결정 7 '적용 범위', I-13): a marker on the market's
 * immutable liquidity version (`market_liquidity_versions.m15_rules`). An admin chooses it with a
 * new version of a draft or a market in review — the liquidity settings or the seed opening's
 * prepare — and an OPEN market's control version carries it unchanged (migration 0097), so a
 * market keeps the rules it opened with until it closes (M15-D20). Production's 547 demo markets
 * have none (M15-Q6).
 */
export interface M15RulesMarker {
  readonly m15Rules: boolean;
}

/**
 * Whether the market whose current liquidity version this is runs M15's per-market and per-quote
 * market maker and realtime rules (#411 on): each such rule applies only where this is true, and a
 * market with no version yet is false. The global limits (#413–#415) do not ask it: they hold for
 * every bot allocation, marked or not (ADR-0215 I-13 4).
 */
export function runsM15Rules(version: M15RulesMarker | null | undefined): boolean {
  return version?.m15Rules === true;
}

/** One cycle's inputs to the bot's order plan (`planMarketMakerQuotes`). */
export interface MarketMakerPlanInput {
  /** The liquidity version's ladder values: b, 안전 간격, 호가 단계 and 기본 물량. */
  readonly settings: LadderSettings;
  readonly book: BotBook;
  readonly liveOrders: readonly PlanBotOrder[];
  /** The version's L and the three risk stages (ADR-0124 결정 4). */
  readonly limits: RiskLimits;
  readonly terms: ContractTerms;
  /** `runsM15Rules` of the market's current liquidity version. */
  readonly m15Rules: boolean;
  /**
   * The version's supply caps (#411, ADR-0235; `supplyCapsOf`), or null for none — every version
   * before migration 0099, an unmarked one, and a marked one made while either cap's standard
   * value was 미정 (M15-D6). Read only with `m15Rules`.
   */
  readonly supplyCaps?: SupplyCaps | null;
  /** Stage from the full capped quote reservation (#412). Off unless explicitly selected. */
  readonly usePlannedRisk?: boolean;
  /** #414. A marked market's global allowance, covering holdings and pending
   * cancels. Applied only to final placement, never to stage calculation. */
  readonly maxReservedLossCoin?: bigint;
  /** #417. A marked market in protection posts only decreasing orders, caps or not. */
  readonly decreaseOnly?: boolean;
  /** #420. Approval quantity less increasing fills, before live reservations. */
  readonly trialRemainingQty?: number;
}

export interface MarketMakerPlan {
  /** The ladder along the curve from the bot's d (`quoteLadder`). */
  readonly ladder: QuoteLadder;
  /** That ladder trimmed to the stage, L and the Coin (`planBotQuotes`). */
  readonly plan: PlannedQuotes;
  /** Unreduced capped reservation (#412), present only when it determined the stage. */
  readonly plannedWorstLoss?: bigint;
}

/**
 * The bot's order plan of one cycle, the one place the market maker cycle (@buddha/db
 * `runMarketMakerCycle`) makes it: the ladder for d = held NO − held YES, trimmed by the risk.
 * An M15 rule that changes the plan (#411 on) branches here on `m15Rules` and reads its value,
 * and its 미정 keeps today's plan (M15-D6); the same-behaviour tests (`same-behaviour.test.ts`, the
 * worker's `market-maker-same-behaviour.test.ts`) hold a market without the marker, and one with
 * it while every M15 key is 미정, to the plan before #410.
 *
 * - The supply caps (#411, ADR-0235): a marked market whose version carries them plans with
 *   `planCappedBotQuotes` along a ladder without the 호가 단계 limit (M15-D19). The caps come from
 *   their standard values when the version was made, so a version made while either was 미정 has
 *   none and plans as today, as does every unmarked one whatever it holds.
 * - With those caps and the planned-risk setting (#412), the stage follows the loss reserved
 *   by the unreduced plan. Reduced resting quantities cannot change the next cycle's stage.
 */
export function planMarketMakerQuotes(input: MarketMakerPlanInput): MarketMakerPlan {
  const { settings, book, liveOrders, limits, terms, m15Rules, supplyCaps } = input;
  const d = book.noQty - book.yesQty;
  const allowance = m15Rules ? input.maxReservedLossCoin : undefined;
  const protection =
    m15Rules && input.decreaseOnly === true
      ? protectionAllowance(book, supplyCaps ?? null)
      : undefined;
  const trial =
    m15Rules && !protection && input.trialRemainingQty !== undefined
      ? trialPlanLimits(book, liveOrders, input.trialRemainingQty, terms)
      : undefined;
  if (m15Rules && supplyCaps) {
    const ladder = quoteLadder(d, cappedLadderSettings(settings, supplyCaps), terms);
    const { plannedWorstLoss, ...plan } = planCappedBotQuotes(
      ladder,
      book,
      liveOrders,
      settings.quantity,
      supplyCaps,
      limits,
      terms,
      input.usePlannedRisk === true,
      allowance,
      protection,
      trial,
    );
    return plannedWorstLoss === undefined ? { ladder, plan } : { ladder, plan, plannedWorstLoss };
  }
  const ladder = quoteLadder(d, settings, terms);
  return {
    ladder,
    plan: planBotQuotes(
      ladder,
      book,
      liveOrders,
      settings.quantity,
      limits,
      terms,
      allowance,
      protection,
      trial,
    ),
  };
}
