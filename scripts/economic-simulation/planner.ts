import {
  DIRECTION_OUTCOME,
  addResultPnl,
  adverseResultPnl,
  botRisk,
  orderPnlDelta,
  pendingCancelPath,
  quoteLadder,
  reservedPnl,
  riskStage,
  withinLossLimit,
  worstLoss,
  type BotBook,
  type ContractTerms,
  type LadderSettings,
  type PlanBotOrder,
  type PlannedQuotes,
  type QuoteDirection,
  type QuoteLadder,
  type QuoteLevel,
  type RiskLimits,
} from '../../packages/shared/dist/index.js';

/*
 * The quote plan the #71 candidates were compared with: each side posts at most `levels` prices
 * and 기본 물량 contracts, and the stage follows the loss on holdings. The service plans with
 * `planMarketMakerQuotes`, so nothing outside these harnesses uses this file.
 */

/** The ladder for `d`, cut to the candidate's 호가 단계. */
export function levelLadder(
  d: number,
  settings: LadderSettings & { readonly levels: number },
  terms: ContractTerms,
): QuoteLadder {
  const { yesBids, noBids } = quoteLadder(d, settings, terms);
  return { yesBids: yesBids.slice(0, settings.levels), noBids: noBids.slice(0, settings.levels) };
}

const quoteUnits = (levels: readonly QuoteLevel[]): number[] =>
  levels.flatMap((level) => Array.from({ length: level.qty }, () => level.priceCoin));

function quoteLevelsOf(prices: readonly number[]): QuoteLevel[] {
  const levels: { priceCoin: number; qty: number }[] = [];
  for (const priceCoin of prices) {
    const last = levels.at(-1);
    if (last?.priceCoin === priceCoin) last.qty += 1;
    else levels.push({ priceCoin, qty: 1 });
  }
  return levels;
}

/**
 * Trims a quote ladder (#127) to what the bot may post (#128). `liveOrders` are all the bot's live
 * orders in this market; those whose cancel is pending stay live and the others are what the plan
 * replaces. Each direction is walked along the path its contracts would fill in, best price first:
 *
 * - Pending cancels stay live (결정 1의 7). They take their place on the path by price (ahead of
 *   a new contract at the same price, being older), count toward 기본 물량 — so the direction
 *   posts that many fewer — and their Coin and reserved loss are spent.
 * - A new contract is priced at the curve position it would actually fill at: the n-th contract
 *   on the path, pending ones included, takes the ladder's n-th price. So pending cancels ahead
 *   of it push it down the curve and the bot never bids above the curve for its new orders.
 * - A contract raises the risk when filling it after everything ahead on the path would raise
 *   the worst loss on holdings (결정 1의 10). At `reduce` the path holds at most
 *   기본 물량 × ratio such contracts, pending ones counted: those ahead of a new contract by what
 *   they do, those behind it as raising. At `halt`, or while some result's reserved loss — with
 *   every live order — is past L (결정 2), no new one. Contracts that lower the risk stay
 *   (결정 1의 11).
 * - Every new contract is reserved; one that would take a result's reserved loss past L — or
 *   further past a lowered L — is not posted (결정 1의 10, 결정 2).
 * - The Coin goes first to the direction whose best contract lowers the worst loss (or raises it
 *   least; YES on a tie), best price first, so the far levels go first (결정 1의 6).
 *
 * A direction ends at the first new contract it may not post. `reconcileBotQuotes` sets the live
 * orders not pending a cancel against the plan; the ones it cancels stay live until the cancel
 * completes, and each order the bot places still passes `checkBotOrder` against everything live
 * at that moment.
 */
export function planBotQuotes(
  ladder: QuoteLadder,
  book: BotBook,
  liveOrders: readonly PlanBotOrder[],
  quantity: number,
  limits: RiskLimits,
  terms: ContractTerms,
): PlannedQuotes {
  const pendingCancelOrders = liveOrders.filter((o) => o.cancelPending === true);
  const risk = botRisk(book, pendingCancelOrders, limits, terms);
  const stage = riskStage(risk.worstLoss, limits);
  // 결정 2: the reserved loss is the book's, with every live order (결정 1의 9).
  const overLimit = worstLoss(reservedPnl(book, liveOrders, terms)) > limits.maxLoss;
  // 결정 1의 11: 기본 물량 × the ratio at `reduce`, none at `halt`; 결정 2: none past L.
  const raiseBudget = overLimit
    ? 0
    : {
        normal: quantity,
        reduce: Math.floor((quantity * limits.reduceRatioBp) / 10_000),
        halt: 0,
      }[stage];
  let reserved = risk.reservedPnl;
  let freeCoin =
    book.coin -
    pendingCancelOrders
      .filter((o) => o.side === 'buy')
      .reduce((sum, o) => sum + BigInt(o.priceCoin) * BigInt(o.qty), 0n);

  const unitDelta = (direction: QuoteDirection, priceCoin: number) =>
    orderPnlDelta({ outcome: DIRECTION_OUTCOME[direction], side: 'buy', priceCoin, qty: 1 }, terms);
  /** How much the first contract of a direction moves the worst loss on holdings. */
  const firstRise = (direction: QuoteDirection): bigint => {
    const first = ladder[direction][0];
    if (first === undefined) return 0n;
    return (
      worstLoss(addResultPnl(risk.pnl, unitDelta(direction, first.priceCoin))) - risk.worstLoss
    );
  };
  const order: QuoteDirection[] =
    firstRise('noBids') < firstRise('yesBids') ? ['noBids', 'yesBids'] : ['yesBids', 'noBids'];

  const planned: Record<QuoteDirection, number[]> = { yesBids: [], noBids: [] };
  for (const direction of order) {
    const curve = quoteUnits(ladder[direction]);
    const waiting = pendingCancelPath(direction, pendingCancelOrders, terms);
    let pnl = risk.pnl;
    let raised = 0;
    let next = 0; // the next pending contract on the path
    for (let position = 0; ; position++) {
      const priceCoin = curve[position];
      const ahead = waiting[next];
      if (ahead !== undefined && (priceCoin === undefined || ahead.bidCoin >= priceCoin)) {
        const after = addResultPnl(pnl, ahead.delta);
        if (worstLoss(after) > worstLoss(pnl)) raised += 1;
        pnl = after;
        next += 1;
        continue;
      }
      // Every pending contract counts toward 기본 물량, wherever it stands on the path.
      if (priceCoin === undefined || planned[direction].length + waiting.length >= quantity) break;
      const delta = unitDelta(direction, priceCoin);
      const after = addResultPnl(pnl, delta);
      const raises = worstLoss(after) > worstLoss(pnl);
      // The pending contracts still behind may raise the risk when they fill: count them so.
      if (raises && raised + (waiting.length - next) >= raiseBudget) break;
      if (!withinLossLimit(reserved, delta, limits.maxLoss)) break;
      if (BigInt(priceCoin) > freeCoin) break;
      planned[direction].push(priceCoin);
      if (raises) raised += 1;
      pnl = after;
      reserved = addResultPnl(reserved, adverseResultPnl(delta));
      freeCoin -= BigInt(priceCoin);
    }
  }
  return {
    stage,
    overLimit,
    first: order[0]!,
    yesBids: quoteLevelsOf(planned.yesBids),
    noBids: quoteLevelsOf(planned.noBids),
  };
}
