import type { ContractTerms } from '../contract.js';
import type { LadderSettings, QuoteLadder } from './ladder.js';
import {
  DIRECTION_OUTCOME,
  addResultPnl,
  adverseResultPnl,
  assertBotBook,
  assertRiskLimits,
  orderPnlDelta,
  pendingCancelPath,
  quoteLevelsOf,
  quoteUnits,
  reconcileBotQuotes,
  reservedPnl,
  resultPnl,
  riskStage,
  withinLossLimit,
  worstLoss,
  type BotBook,
  type BotOrder,
  type BotRisk,
  type ByResult,
  type PlanBotOrder,
  type PlannedQuotes,
  type QuoteDirection,
  type RiskLimits,
  type RiskStage,
} from './risk.js';
import { assertContractTerms } from './terms.js';
import { assertWhole } from './validate.js';

/**
 * 위험 증가·감소 분류와 방향별 공급 상한 (#411, ADR-0235; M15-D19, N07 §5.3 and its change list
 * "위험 감소 주문: 재고 불균형 감소와 최악 손실 비증가 조건을 함께 적용").
 *
 * - A side is one of the two directions of supply (`QuoteDirection`): the YES side `yesBids` —
 *   buying YES or selling NO, d = held NO − held YES goes down by one a contract — and the NO side
 *   `noBids` — buying NO or selling YES, d goes up by one (N07 §6.2 "YES 매도·NO 매수를 같은 실효
 *   방향으로").
 * - A contract on a side is risk-decreasing only when filling it both brings the imbalance |d|
 *   down — d is on the other side of neutral, so it never passes it — and does not raise the worst
 *   loss on holdings (`worstLoss` of `resultPnl`, ADR-0058 결정 1의 8). Every other contract is
 *   risk-increasing, one that raises no worst loss included (all results in profit, say).
 * - A side's supply is summed over every price and every order on it, pending cancels included
 *   (M15-D19), walked in the order it would fill: the best bid first (a sell stands at P − price),
 *   the earlier order first on a tie, each contract judged after those ahead of it filled.
 *
 * The caps live on the market's immutable liquidity version (M15-D20, migration 0099) and apply
 * only to a market with the 'M15 운영 규칙' 표시 whose version has both (`planMarketMakerQuotes`).
 */

/** What one contract of supply does to the bot's risk. */
export type SupplyRisk = 'decreasing' | 'increasing';

/**
 * The supply caps of a liquidity version (`market_liquidity_versions.supply_*_cap`): both or
 * none.
 */
export interface SupplyCaps {
  /** 위험 증가 공급 상한: risk-increasing contracts per side, never above the 기본 물량 (I-4 4). */
  readonly increaseQty: number;
  /** 위험 감소 공급 상한: risk-decreasing contracts per side, which end at neutral anyway. */
  readonly decreaseQty: number;
}

/** RangeError unless both caps are whole numbers of at least one contract. */
export function assertSupplyCaps(caps: SupplyCaps): void {
  assertWhole('increaseQty', caps.increaseQty, 1);
  assertWhole('decreaseQty', caps.decreaseQty, 1);
}

/** How one contract on a side moves d = held NO − held YES. */
export const SIDE_D_STEP: Readonly<Record<QuoteDirection, -1 | 1>> = { yesBids: -1, noBids: 1 };

/** The bot's position a contract is judged from: PnL on each result and d. */
export interface SupplyPosition {
  readonly pnl: ByResult<bigint>;
  /** Held NO − held YES (ADR-0058 결정 1의 7). */
  readonly d: number;
}

/**
 * One contract on `side` whose fill moves the PnL by `delta` (`orderPnlDelta` of one contract),
 * from `position`: decreasing when it lowers |d| and raises no worst loss, else increasing.
 */
export function classifySupplyUnit(
  position: SupplyPosition,
  side: QuoteDirection,
  delta: ByResult<bigint>,
): SupplyRisk {
  const towardNeutral = SIDE_D_STEP[side] < 0 ? position.d > 0 : position.d < 0;
  if (!towardNeutral) return 'increasing';
  return worstLoss(addResultPnl(position.pnl, delta)) > worstLoss(position.pnl)
    ? 'increasing'
    : 'decreasing';
}

/** One side's supply, in contracts. */
export interface SideSupply {
  readonly decreasing: number;
  readonly increasing: number;
}

/**
 * Each side's supply of `orders` — the bot's resting orders, those whose cancel is pending and
 * any it plans, in time priority — from what the bot holds now (`book`). Each side's contracts
 * are walked in fill order (best bid first, input order on a tie) from the book's PnL and d,
 * each judged by `classifySupplyUnit` after the ones ahead of it on its side filled. The two
 * sides are walked apart: what the other side fills is the reservation's business (ADR-0060).
 */
export function sideSupply(
  book: BotBook,
  orders: readonly BotOrder[],
  terms: ContractTerms,
): Readonly<Record<QuoteDirection, SideSupply>> {
  assertBotBook(book);
  assertContractTerms(terms);
  const walk = (side: QuoteDirection): SideSupply => {
    const counts = { decreasing: 0, increasing: 0 };
    let position: SupplyPosition = { pnl: resultPnl(book, terms), d: book.noQty - book.yesQty };
    // The fill path of any orders, pending or not: best bid first, input order on a tie.
    for (const unit of pendingCancelPath(side, orders, terms)) {
      counts[classifySupplyUnit(position, side, unit.delta)] += 1;
      position = { pnl: addResultPnl(position.pnl, unit.delta), d: position.d + SIDE_D_STEP[side] };
    }
    return counts;
  };
  return { yesBids: walk('yesBids'), noBids: walk('noBids') };
}

/**
 * The ladder settings of a capped version (M15-D19): no 호가 단계 limit, and room for every
 * contract the caps may let a side post — the decrease cap toward neutral and the increase cap
 * (at most the 기본 물량, I-4 4) past it. The version's own `levels` is not read.
 */
export function cappedLadderSettings(settings: LadderSettings, caps: SupplyCaps): LadderSettings {
  assertSupplyCaps(caps);
  return {
    ...settings,
    levels: Number.MAX_SAFE_INTEGER,
    quantity: caps.decreaseQty + Math.min(caps.increaseQty, settings.quantity),
  };
}

/**
 * `planBotQuotes` for a market whose liquidity version carries the supply caps (#411): the same
 * walk along each side's fill path — pending cancels on it by price, each new contract priced at
 * its curve position, the reservation within L, the Coin to the side whose first contract lowers
 * the worst loss — with the caps in place of the 기본 물량 bound:
 *
 * - Each contract (pending ones included) is classified by `classifySupplyUnit` after everything
 *   ahead of it filled. A side holds at most the stage's share of risk-increasing contracts —
 *   min(증가 상한, 기본 물량) at `normal`, that times the ratio at `reduce` (20 → 10 at C5),
 *   none at `halt` or past L (ADR-0058 결정 1의 11, 결정 2) — and at most 감소 상한 risk-decreasing
 *   ones, which end at neutral by their definition.
 * - A new contract is posted only when, with it, the whole side stays within both: the pending
 *   contracts behind it are judged again from where it leaves the bot, since one that brings d to
 *   neutral turns those behind it risk-increasing. So whenever a side gets a new contract, its
 *   supply as `sideSupply` counts it — pending cancels included — is within the caps.
 * - The ladder comes without a 호가 단계 limit (`cappedLadderSettings`).
 *
 * A side ends at the first new contract it may not post.
 *
 * #412 (M15-D24): when enabled, stage once from the normal plan with all other bounds in
 * force. Only pending cancels survive alongside that target. Other resting orders are
 * replaced by the target, including quantities retained at their current price.
 */
export function planCappedBotQuotes(
  ladder: QuoteLadder,
  book: BotBook,
  liveOrders: readonly PlanBotOrder[],
  quantity: number,
  caps: SupplyCaps,
  limits: RiskLimits,
  terms: ContractTerms,
  usePlannedRisk = false,
): PlannedQuotes & { readonly plannedWorstLoss?: bigint } {
  assertWhole('quantity', quantity, 1);
  assertSupplyCaps(caps);
  assertRiskLimits(limits);
  const pending = liveOrders.filter((o) => o.cancelPending === true);
  const pnl = resultPnl(book, terms);
  const risk = {
    pnl,
    worstLoss: worstLoss(pnl),
    reservedPnl: reservedPnl(book, pending, terms),
    overLimit: worstLoss(reservedPnl(book, liveOrders, terms)) > limits.maxLoss,
  };
  const planAt = (stage: RiskStage) =>
    walkCappedLadder(ladder, book, pending, quantity, caps, limits, terms, { ...risk, stage });
  if (!usePlannedRisk) return planAt(riskStage(risk.worstLoss, limits));

  const full = planAt('normal');
  // Reconcile against an empty book to get every price and quantity after both sides'
  // trims. The last running reservation of a walk may still include a trimmed tail.
  const target = reconcileBotQuotes(full, []).place;
  const plannedWorstLoss = worstLoss(reservedPnl(book, [...pending, ...target], terms));
  const stage = riskStage(plannedWorstLoss, limits);
  const plan = stage === 'normal' ? full : planAt(stage);
  return { ...plan, plannedWorstLoss };
}

function walkCappedLadder(
  ladder: QuoteLadder,
  book: BotBook,
  pendingCancelOrders: readonly BotOrder[],
  quantity: number,
  caps: SupplyCaps,
  limits: RiskLimits,
  terms: ContractTerms,
  risk: Pick<BotRisk, 'pnl' | 'worstLoss' | 'reservedPnl' | 'stage'> & { overLimit: boolean },
): PlannedQuotes {
  const { overLimit } = risk;
  const normal = Math.min(caps.increaseQty, quantity);
  const budget: Record<'decreasing' | 'increasing', number> = {
    increasing: overLimit
      ? 0
      : {
          normal,
          reduce: Math.floor((normal * limits.reduceRatioBp) / 10_000),
          halt: 0,
        }[risk.stage],
    decreasing: caps.decreaseQty,
  };
  const available =
    book.coin -
    pendingCancelOrders
      .filter((o) => o.side === 'buy')
      .reduce((sum, o) => sum + BigInt(o.priceCoin) * BigInt(o.qty), 0n);

  const unitDelta = (side: QuoteDirection, priceCoin: number) =>
    orderPnlDelta({ outcome: DIRECTION_OUTCOME[side], side: 'buy', priceCoin, qty: 1 }, terms);
  const firstRise = (side: QuoteDirection): bigint => {
    const first = ladder[side][0];
    if (first === undefined) return 0n;
    return worstLoss(addResultPnl(risk.pnl, unitDelta(side, first.priceCoin))) - risk.worstLoss;
  };
  const [first, second]: [QuoteDirection, QuoteDirection] =
    firstRise('noBids') < firstRise('yesBids') ? ['noBids', 'yesBids'] : ['yesBids', 'noBids'];

  const planned: Record<QuoteDirection, number[]> = { yesBids: [], noBids: [] };
  const pending = { yesBids: 0, noBids: 0 };
  let reserved = risk.reservedPnl;
  let freeCoin = available;
  const walk = (side: QuoteDirection, maxNew = Infinity) => {
    planned[side] = [];
    const curve = quoteUnits(ladder[side]);
    const waiting = pendingCancelPath(side, pendingCancelOrders, terms);
    pending[side] = waiting.length;
    const step = (from: SupplyPosition, delta: ByResult<bigint>): SupplyPosition => ({
      pnl: addResultPnl(from.pnl, delta),
      d: from.d + SIDE_D_STEP[side],
    });
    const counts = { decreasing: 0, increasing: 0 };
    let position: SupplyPosition = { pnl: risk.pnl, d: book.noQty - book.yesQty };
    let next = 0; // the next pending contract on the path
    /** Whether the side stays within both caps with a new contract of `delta` next. */
    const fits = (delta: ByResult<bigint>): boolean => {
      const after = { ...counts };
      let at = position;
      for (const unit of [delta, ...waiting.slice(next).map((pending) => pending.delta)]) {
        after[classifySupplyUnit(at, side, unit)] += 1;
        at = step(at, unit);
      }
      return after.increasing <= budget.increasing && after.decreasing <= budget.decreasing;
    };
    for (let at = 0; planned[side].length < maxNew; at++) {
      const priceCoin = curve[at];
      const ahead = waiting[next];
      if (ahead !== undefined && (priceCoin === undefined || ahead.bidCoin >= priceCoin)) {
        counts[classifySupplyUnit(position, side, ahead.delta)] += 1;
        position = step(position, ahead.delta);
        next += 1;
        continue;
      }
      if (priceCoin === undefined) break;
      const delta = unitDelta(side, priceCoin);
      if (!fits(delta)) break;
      if (!withinLossLimit(reserved, delta, limits.maxLoss)) break;
      if (BigInt(priceCoin) > freeCoin) break;
      planned[side].push(priceCoin);
      counts[classifySupplyUnit(position, side, delta)] += 1;
      position = step(position, delta);
      reserved = addResultPnl(reserved, adverseResultPnl(delta));
      freeCoin -= BigInt(priceCoin);
    }
  };

  // A fill on the opposite side can turn increasing contracts into decreasing ones before the
  // next refresh. With Y YES bids and N NO bids (pending cancels included), at most
  // min(Y, max(0, d + N)) YES bids can then be decreasing: all N fill first, no YES fills yet.
  // Mirror for NO. Trim only the far end, so the remaining bids keep their curve positions.
  // When pending bids alone exceed the cap we cannot trim them. Limit opposite fills instead.
  const guard = (side: QuoteDirection, opposite: QuoteDirection, towardNeutral: number) => {
    const cap = caps.decreaseQty;
    const room = cap - towardNeutral - pending[opposite];
    if (pending[side] > cap) {
      planned[opposite].length = Math.max(0, Math.min(planned[opposite].length, room));
      // Neither pending side can be shortened. Do not add to a pre-existing breach.
      if (room < 0) planned[side].length = 0;
    } else if (planned[opposite].length > room) {
      planned[side].length = Math.min(planned[side].length, cap - pending[side]);
    }
  };
  const trim = () => {
    const d = book.noQty - book.yesQty;
    if (d < 0) {
      guard('noBids', 'yesBids', -d);
      guard('yesBids', 'noBids', d);
    } else {
      guard('yesBids', 'noBids', d);
      guard('noBids', 'yesBids', -d);
    }
  };
  walk(first);
  walk(second);
  const before = planned[first].length;
  trim();
  if (planned[first].length < before) {
    // Re-spend the released Coin and loss allowance on the second side. The first is now
    // bounded either by the decrease cap itself or by untrimmable opposite pending orders.
    reserved = risk.reservedPnl;
    freeCoin = available;
    walk(first, planned[first].length);
    walk(second);
    trim();
  }
  return {
    stage: risk.stage,
    overLimit,
    first,
    yesBids: quoteLevelsOf(planned.yesBids),
    noBids: quoteLevelsOf(planned.noBids),
  };
}

/** A liquidity version's two cap columns (`market_liquidity_versions`, migration 0099). */
export interface SupplyCapColumns {
  readonly supplyIncreaseCap: number | null;
  readonly supplyDecreaseCap: number | null;
}

/** The caps a version's row carries: both, or null. The database keeps them a pair. */
export function supplyCapsOf(row: SupplyCapColumns): SupplyCaps | null {
  if (row.supplyIncreaseCap === null && row.supplyDecreaseCap === null) return null;
  if (row.supplyIncreaseCap === null || row.supplyDecreaseCap === null) {
    throw new Error('a liquidity version carries both supply caps or neither');
  }
  return { increaseQty: row.supplyIncreaseCap, decreaseQty: row.supplyDecreaseCap };
}
