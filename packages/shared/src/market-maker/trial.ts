import { CONTRACT_TERMS, type ContractTerms } from '../contract.js';
import { makerFlowTotals, type MakerFlowGroup } from './protection-signals.js';
import {
  assertBotBook,
  assertBotOrder,
  quoteDirectionOf,
  type BotBook,
  type BotOrder,
  type PlanBotOrder,
  type QuoteDirection,
} from './risk.js';
import { assertWhole } from './validate.js';

/** #421. The observation passes at the minimum volume and at or below
 * the maximum directional bias. A zero ceiling requires exactly even flow. */
export function trialObservationPasses(
  groups: readonly MakerFlowGroup[],
  minQty: number,
  biasBp: number,
): boolean {
  assertWhole('minQty', minQty, 1);
  assertWhole('biasBp', biasBp, 0);
  if (biasBp > 10_000) throw new RangeError('biasBp must be at most 10000');
  const { total, magnitude } = makerFlowTotals(groups);
  return total >= BigInt(minQty) && magnitude * 10_000n <= total * BigInt(biasBp);
}

/**
 * #420. In a fill, each unit either raises |NO − YES| by one or lowers
 * it by one (#411, including sells and crossing neutral). Pair burns leave
 * the difference unchanged. Thus increases + decreases = total filled
 * and increases − decreases = change in |NO − YES| over this approval.
 */
export function trialFilledQty(
  totalQty: bigint,
  startImbalance: number,
  currentImbalance: number,
): bigint {
  assertWhole('startImbalance', startImbalance, Number.MIN_SAFE_INTEGER);
  assertWhole('currentImbalance', currentImbalance, Number.MIN_SAFE_INTEGER);
  const move = BigInt(currentImbalance) - BigInt(startImbalance);
  if (
    typeof totalQty !== 'bigint' ||
    totalQty < (move < 0n ? -move : move) ||
    (totalQty - move) % 2n !== 0n
  ) {
    throw new RangeError('Trial fills and inventory change are inconsistent');
  }
  return (totalQty + BigInt(Math.abs(currentImbalance)) - BigInt(Math.abs(startImbalance))) / 2n;
}

export type TrialOrders = Record<QuoteDirection, bigint>;
export type TrialLimits = Readonly<Record<QuoteDirection, number>>;

function quantities(orders: readonly BotOrder[], terms: ContractTerms): TrialOrders {
  const totals = { yesBids: 0n, noBids: 0n };
  for (const order of orders) {
    assertBotOrder(order, terms);
    totals[quoteDirectionOf(order)] += BigInt(order.qty);
  }
  return totals;
}

const positive = (qty: bigint) => (qty > 0n ? qty : 0n);

/** The first |d| contracts in the direction toward neutral reduce risk.
 * All contracts beyond neutral and on the opposite side use trial capacity. */
function exposure(book: BotBook, orders: TrialOrders) {
  const d = BigInt(book.noQty - book.yesQty);
  const yes = orders.yesBids - positive(d);
  const no = orders.noBids - positive(-d);
  return { yes, no, used: positive(yes) + positive(no) };
}

/** Includes all locked remainders, even a pending cancel or expired quote. */
export function trialLiveQty(book: BotBook, orders: readonly BotOrder[]): number {
  assertBotBook(book);
  const qty = Number(exposure(book, quantities(orders, CONTRACT_TERMS)).used);
  assertWhole('trialLiveQty', qty, 0);
  return qty;
}

/** How much of this order can fit, counting every other reservation first.
 * A resting order may use its own reservation, but never another order's. */
export function trialOrderQty(
  book: BotBook,
  orders: TrialOrders,
  remaining: bigint,
  order: BotOrder,
  resting: boolean,
): number {
  const side = quoteDirectionOf(order);
  const qty = BigInt(order.qty);
  const others = resting ? { ...orders, [side]: orders[side] - qty } : orders;
  const { yes, no, used } = exposure(book, others);
  const toward = positive(side === 'yesBids' ? -yes : -no);
  const room = toward + positive(remaining - used);
  return room >= qty ? order.qty : Number(room);
}

/**
 * A plan replaces ordinary orders. Pending cancels survive it and get
 * priority. Split the available increasing supply between the two sides,
 * balancing the total quotes including the path back to neutral. At neutral
 * an odd contract goes to YES, consistent with the ordinary ladder tie.
 */
export function trialPlanLimits(
  book: BotBook,
  liveOrders: readonly PlanBotOrder[],
  remaining: number,
  terms: ContractTerms,
): TrialLimits {
  assertWhole('trialRemainingQty', remaining, 0);
  const pending = quantities(
    liveOrders.filter((order) => order.cancelPending),
    terms,
  );
  const { yes, no, used } = exposure(book, pending);
  const free = positive(BigInt(remaining) - used);
  const d = BigInt(book.noQty - book.yesQty);
  const desired = positive((BigInt(remaining) - d + 1n) / 2n - positive(yes));
  const addYes = desired < free ? desired : free;
  return {
    yesBids: Number(pending.yesBids + positive(-yes) + addYes),
    noBids: Number(pending.noBids + positive(-no) + free - addYes),
  };
}
