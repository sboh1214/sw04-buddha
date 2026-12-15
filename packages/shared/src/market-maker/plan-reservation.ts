import type { ContractTerms } from '../contract.js';
import type { QuoteLevel } from './ladder.js';
import {
  DIRECTION_OUTCOME,
  RESULT_SCENARIOS,
  addResultPnl,
  adverseResultPnl,
  orderPnlDelta,
  reconcileBotQuotes,
  reservedPnl,
  resultPnl,
  worstLoss,
  type BotBook,
  type PlannedQuotes,
  type QuoteDirection,
} from './risk.js';

/**
 * #414. The complete target after the cycle's atomic cancellations, including
 * every quote retained at its price once. No pending cancel outside this plan.
 */
export function marketMakerPlanReservation(
  plan: PlannedQuotes,
  book: BotBook,
  terms: ContractTerms,
): bigint {
  return worstLoss(reservedPnl(book, reconcileBotQuotes(plan, []).place, terms));
}

/**
 * Limit the same target to this market's share of the global reservation.
 * The allowance may be zero, but must cover the holdings already in the book.
 * Preserve the #412 stage and the best-price prefix of each side. Shortening
 * either side can only lower #411's worst decreasing count after opposite fills,
 * min(own size, max(0, imbalance toward neutral + opposite size)).
 */
export function trimMarketMakerReservation(
  plan: PlannedQuotes,
  book: BotBook,
  maxReservedLoss: bigint,
  terms: ContractTerms,
): PlannedQuotes {
  let reserved = resultPnl(book, terms);
  if (typeof maxReservedLoss !== 'bigint' || maxReservedLoss < worstLoss(reserved)) {
    throw new RangeError('maxReservedLoss must cover the loss on holdings');
  }

  const take = (direction: QuoteDirection): QuoteLevel[] => {
    const kept: QuoteLevel[] = [];
    for (const level of plan[direction]) {
      const order = { ...level, outcome: DIRECTION_OUTCOME[direction], side: 'buy' as const };
      const delta = adverseResultPnl(orderPnlDelta(order, terms));
      let qty = level.qty;
      for (const result of RESULT_SCENARIOS) {
        const room = reserved[result] + maxReservedLoss;
        const loss = -delta[result];
        // At a fixed price, adverse loss is linear in quantity. Divide only
        // where the full level does not fit, rounding down to whole contracts.
        if (loss > room) qty = Math.min(qty, Number((room * BigInt(level.qty)) / loss));
      }
      if (qty === 0) break;
      if (qty < level.qty) {
        kept.push({ priceCoin: level.priceCoin, qty });
        reserved = addResultPnl(
          reserved,
          adverseResultPnl(orderPnlDelta({ ...order, qty }, terms)),
        );
        break;
      }
      kept.push(level);
      reserved = addResultPnl(reserved, delta);
    }
    return kept;
  };

  // An exhausted result on one side can still leave the other side room.
  const first = take(plan.first);
  return plan.first === 'yesBids'
    ? { ...plan, yesBids: first, noBids: take('noBids') }
    : { ...plan, noBids: first, yesBids: take('yesBids') };
}
