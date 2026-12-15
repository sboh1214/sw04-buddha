import type { ContractTerms } from '../contract.js';
import {
  reconcileBotQuotes,
  reservedPnl,
  worstLoss,
  type BotBook,
  type PlannedQuotes,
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
