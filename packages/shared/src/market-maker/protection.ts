import { assertBotBook, type BotBook, type QuoteDirection } from './risk.js';
import { assertSupplyCaps, decreasingDirection, type SupplyCaps } from './supply-caps.js';

export interface ProtectionAllowance {
  readonly direction: QuoteDirection | null;
  readonly qty: number;
}

/**
 * #417. Total decreasing supply allowed across all prices and orders, sells
 * included at their effective bid. Consume it once, including pending cancels.
 *
 * This is the bulk form of #411's classifySupplyUnit on a real book. Until
 * neutral, the better result starts at least one payout ahead. A valid bid
 * costs less than that and improves the worse result. VOID is a weighted
 * average of the two. Thus no prefix through |d| can increase worst loss.
 * At neutral every direction is increasing, even on a profitable book.
 */
export function protectionAllowance(book: BotBook, caps: SupplyCaps | null): ProtectionAllowance {
  assertBotBook(book);
  if (caps) assertSupplyCaps(caps);
  const d = book.noQty - book.yesQty;
  const qty = Math.abs(d);
  return { direction: decreasingDirection(d), qty: caps ? Math.min(qty, caps.decreaseQty) : qty };
}
