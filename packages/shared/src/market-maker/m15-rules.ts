import type { ContractTerms } from '../contract.js';
import { quoteLadder, type LadderSettings, type QuoteLadder } from './ladder.js';
import {
  planBotQuotes,
  type BotBook,
  type PlanBotOrder,
  type PlannedQuotes,
  type RiskLimits,
} from './risk.js';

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
}

export interface MarketMakerPlan {
  /** The ladder along the curve from the bot's d (`quoteLadder`). */
  readonly ladder: QuoteLadder;
  /** That ladder trimmed to the stage, L and the Coin (`planBotQuotes`). */
  readonly plan: PlannedQuotes;
}

/**
 * The bot's order plan of one cycle, the one place the market maker cycle (@buddha/db
 * `runMarketMakerCycle`) makes it: the ladder for d = held NO − held YES, trimmed by the risk.
 * No M15 rule is built yet (#410 adds the marker and this seam), so both markers plan as before.
 * An M15 rule that changes the plan (#411 on) branches here on `m15Rules` and reads its release
 * setting, and its 미정 keeps today's plan (M15-D6); the same-behaviour tests
 * (`same-behaviour.test.ts`, the worker's `market-maker-same-behaviour.test.ts`) hold a market
 * without the marker, and one with it while every M15 key is 미정, to the plan before #410.
 */
export function planMarketMakerQuotes(input: MarketMakerPlanInput): MarketMakerPlan {
  const { settings, book, liveOrders, limits, terms } = input;
  const ladder = quoteLadder(book.noQty - book.yesQty, settings, terms);
  return {
    ladder,
    plan: planBotQuotes(ladder, book, liveOrders, settings.quantity, limits, terms),
  };
}
