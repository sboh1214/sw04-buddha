import { CONTRACT_TERMS } from '../contract.js';
import {
  matchLine,
  matchOrderWithBotRisk,
  type BotMatchRiskPolicy,
  type BookOrder,
  type MatchLineEntry,
  type OrderOwner,
} from '../matching.js';
import type { OrderSide, Outcome } from '../enums.js';
import {
  planIntakeMatch,
  type IntakeMatchPlan,
  type IntakeMatchPreparation,
  type OrderTerms,
} from '../orders.js';
import { protectionAllowance } from './protection.js';
import {
  assertBotBook,
  assertLossLimits,
  checkBotOrder,
  maxBotFillQtyFromReservedPnl,
  orderPnlDelta,
  quoteDirectionOf,
  RESULT_SCENARIOS,
  resultPnl,
  type BotBook,
  type BotOrder,
  type BotOrderCheck,
  type ByResult,
  type LiveBotOrder,
  type LossLimits,
  type QuoteDirection,
} from './risk.js';
import type { SupplyCaps } from './supply-caps.js';
import { trialFilledQty, trialOrderQty, type TrialOrders } from './trial.js';
import { assertWhole } from './validate.js';

/** A single market's snapshot; no stage settings or lifecycle configuration are needed. */
export interface BotMatchSnapshot {
  readonly book: BotBook;
  readonly limits: LossLimits;
  /** All locked bot remainders, including quotes already excluded from matching (#424). */
  readonly liveOrders?: readonly LiveBotOrder[];
  readonly supplyCaps: SupplyCaps;
  /** #417. A protected market restricts fills to decreasing supply. */
  readonly decreaseOnly?: boolean;
  /** #420. Approval quantity less increasing fills, before live reservations. */
  readonly trialRemainingQty?: number;
}

/** Internal only: cancel this remainder after its optional fill, in matcher encounter order. */
export interface BotRiskCancellation {
  readonly orderId: string;
  readonly ownerId: string;
  readonly qty: number;
}

export type RiskIntakeMatchPlan =
  | {
      kind: 'planned';
      plan: IntakeMatchPlan;
      botCancellations: readonly BotRiskCancellation[];
      projectedBook: BotBook;
    }
  /** The bot only posts quotes: one that would match at once writes nothing. */
  | { kind: 'bot_post_only_rejected' }
  | ({ kind: 'bot_risk_rejected'; reason: 'loss_limit' } & IntakeMatchPreparation)
  | ({
      kind: 'bot_asset_rejected';
      reason: 'insufficient_coin' | 'insufficient_contracts';
    } & IntakeMatchPreparation);

class BotAdmissionRefusal extends Error {
  readonly reason: Exclude<BotOrderCheck, 'ok'>;
  constructor(reason: Exclude<BotOrderCheck, 'ok'>) {
    super(reason);
    this.reason = reason;
  }
}

const asBotOrder = (order: BookOrder): BotOrder => ({
  outcome: order.outcome,
  side: order.side,
  priceCoin: order.priceCoin,
  qty: order.remainingQty,
});

const adverse = (order: BotOrder): ByResult<bigint> => {
  const delta = orderPnlDelta(order, CONTRACT_TERMS);
  return {
    YES: delta.YES < 0n ? delta.YES : 0n,
    NO: delta.NO < 0n ? delta.NO : 0n,
    VOID: delta.VOID < 0n ? delta.VOID : 0n,
  };
};

/** An independent projection. Reservation sums keep resting-order caps linear in book size. */
class BotProjection implements BotMatchRiskPolicy {
  book: BotBook;
  readonly cancellations: BotRiskCancellation[] = [];
  readonly orders = new Map<string, BotOrder>();
  private readonly reserved = { YES: 0n, NO: 0n, VOID: 0n };
  private readonly protection?: { direction: QuoteDirection | null; room: bigint };
  private readonly trial?: { orders: TrialOrders; remaining: bigint };
  private readonly snapshot: BotMatchSnapshot;

  constructor(book: readonly BookOrder[], snapshot: BotMatchSnapshot) {
    assertBotBook(snapshot.book);
    assertLossLimits(snapshot.limits);
    this.snapshot = snapshot;
    this.book = { ...snapshot.book };
    if (snapshot.decreaseOnly) {
      const { direction, qty } = protectionAllowance(this.book, snapshot.supplyCaps);
      this.protection = { direction, room: BigInt(qty) };
    } else if (snapshot.trialRemainingQty !== undefined) {
      assertWhole('trialRemainingQty', snapshot.trialRemainingQty, 0);
      this.trial = {
        orders: { yesBids: 0n, noBids: 0n },
        remaining: BigInt(snapshot.trialRemainingQty),
      };
    }
    for (const order of book) {
      if (order.owner.human) continue;
      if (this.orders.has(order.id)) throw new RangeError('Duplicate bot order id');
      const botOrder = asBotOrder(order);
      this.orders.set(order.id, botOrder);
      this.addReservation(botOrder, 1n);
    }
    // A deadline removes the price immediately. Until the expiry transaction returns the
    // lock, the missing order still consumes Coin, contracts and the reserved-loss allowance.
    for (const order of snapshot.liveOrders ?? []) {
      if (this.orders.has(order.id)) continue;
      this.orders.set(order.id, order);
      this.addReservation(order, 1n);
    }
  }

  private addReservation(order: BotOrder, sign: bigint): void {
    const amount = adverse(order);
    for (const result of RESULT_SCENARIOS) this.reserved[result] += sign * amount[result];
    if (this.protection?.direction === quoteDirectionOf(order)) {
      this.protection.room -= sign * BigInt(order.qty);
    }
    if (this.trial) this.trial.orders[quoteDirectionOf(order)] += sign * BigInt(order.qty);
  }

  // Through neutral every valid price on this direction improves the worst holdings
  // result (#411, VOID included). Count each live remainder once, even if it is behind
  // us in price/time priority. Only the resting order being evaluated can use its share.
  private protectedQty(order: BotOrder, resting: boolean): number {
    if (this.trial)
      return trialOrderQty(this.book, this.trial.orders, this.trial.remaining, order, resting);
    if (!this.protection) return order.qty;
    if (this.protection.direction !== quoteDirectionOf(order)) return 0;
    const qty = BigInt(order.qty);
    const room = this.protection.room + (resting ? qty : 0n);
    return room <= 0n ? 0 : room >= qty ? order.qty : Number(room);
  }

  private requireOrder(id: string): BotOrder {
    const order = this.orders.get(id);
    if (!order) throw new RangeError('Bot order is no longer live in this projection');
    return order;
  }

  maxRestingQty(order: BookOrder): number {
    const current = this.requireOrder(order.id);
    const pnl = resultPnl(this.book, CONTRACT_TERMS);
    const own = adverse(current);
    const base = {
      YES: pnl.YES + this.reserved.YES - own.YES,
      NO: pnl.NO + this.reserved.NO - own.NO,
      VOID: pnl.VOID + this.reserved.VOID - own.VOID,
    };
    return maxBotFillQtyFromReservedPnl(
      base,
      current,
      this.protectedQty(current, true),
      this.snapshot.limits,
      CONTRACT_TERMS,
    );
  }

  check(order: BotOrder): void {
    const result = checkBotOrder(
      this.book,
      [...this.orders.values()],
      order,
      this.snapshot.limits,
      CONTRACT_TERMS,
    );
    if (result !== 'ok') throw new BotAdmissionRefusal(result);
    if (this.protectedQty(order, false) < order.qty) throw new BotAdmissionRefusal('loss_limit');
  }

  private apply(order: BotOrder): void {
    // A cancellation returns room. A fill spends it for this walk, including successive
    // budget fills, so the same decrease allowance cannot be used again at another price.
    if (this.protection) this.protection.room -= BigInt(order.qty);
    const direction = order.side === 'buy' ? 1 : -1;
    const before = this.book;
    this.book = {
      ...this.book,
      coin: this.book.coin - BigInt(direction) * BigInt(order.priceCoin) * BigInt(order.qty),
      yesQty: this.book.yesQty + (order.outcome === 'YES' ? direction * order.qty : 0),
      noQty: this.book.noQty + (order.outcome === 'NO' ? direction * order.qty : 0),
    };
    assertBotBook(this.book);
    if (this.trial) {
      this.trial.remaining -= trialFilledQty(
        BigInt(order.qty),
        before.noQty - before.yesQty,
        this.book.noQty - this.book.yesQty,
      );
    }
  }

  onFill: BotMatchRiskPolicy['onFill'] = (_incoming, resting, fill) => {
    if (resting.owner.human) return;
    const current = this.requireOrder(resting.id);
    this.addReservation(current, -1n);
    this.apply({ ...current, priceCoin: fill.restingPriceCoin, qty: fill.qty });
    const remaining = current.qty - fill.qty;
    if (remaining === 0) this.orders.delete(resting.id);
    else {
      const next = { ...current, qty: remaining };
      this.orders.set(resting.id, next);
      this.addReservation(next, 1n);
    }
  };

  onCancel(order: BookOrder, qty: number): void {
    const current = this.requireOrder(order.id);
    if (current.qty !== qty) throw new RangeError('Cancel must remove the entire bot remainder');
    this.addReservation(current, -1n);
    this.orders.delete(order.id);
    this.cancellations.push({ orderId: order.id, ownerId: order.owner.id, qty });
  }
}

/**
 * One public depth direction: consume its entire price/time line using the actual intake's
 * risk policy. A zero allowance virtually releases that reservation before later orders, and
 * fills update holdings at the resting leg's real price. No cancellation is persisted. Each
 * invocation starts fresh: the four book directions are alternative walks, not four concurrent
 * promises of the same funds. No personal assets, price protection or self-trade apply to depth.
 */
export function executableRiskLine(
  book: readonly BookOrder[],
  outcome: Outcome,
  side: OrderSide,
  snapshot: BotMatchSnapshot,
): MatchLineEntry[] {
  const line = matchLine(book, outcome, side);
  if (line.length === 0) return [];
  const quantity = line.reduce((sum, entry) => sum + BigInt(entry.order.remainingQty), 0n);
  if (quantity > BigInt(Number.MAX_SAFE_INTEGER))
    throw new RangeError('The book direction quantity passes the safe-integer range');
  const result = matchOrderWithBotRisk(
    book,
    {
      owner: null,
      outcome,
      side,
      timeInForce: 'ioc',
      limitPriceCoin: side === 'buy' ? CONTRACT_TERMS.priceMaxCoin : CONTRACT_TERMS.priceMinCoin,
      qty: Number(quantity),
      budgetCoin: null,
    },
    new BotProjection(book, snapshot),
  );
  const entries = new Map(line.map((entry) => [entry.order.id, entry]));
  return result.fills.map((fill) => {
    const entry = entries.get(fill.restingOrderId)!;
    return { ...entry, order: { ...entry.order, remainingQty: fill.qty } };
  });
}

/**
 * Whether an order would match at once: the best opposite supply, converted opposite-outcome bids
 * included, stands within its limit. Any owner's order counts.
 */
export function crossesBook(
  book: readonly BookOrder[],
  { outcome, side, limitPriceCoin }: OrderTerms,
): boolean {
  const best = matchLine(book, outcome, side)[0]?.priceCoin;
  if (best === undefined || limitPriceCoin === null) return false;
  return side === 'buy' ? best <= limitPriceCoin : best >= limitPriceCoin;
}

/**
 * #128's internal intake plan, using the existing matcher. The reference probe owns a clone;
 * only the actual raw-line walk at the final limit produces cancellations. No input is mutated.
 * A bot's own order is a Post-only limit GTC: it never takes supply already on the book, and its
 * whole quantity passes checkBotOrder. Refusals carry no executable plan. DB callers keep
 * asset-rejected rows, but a Post-only or loss-limit refusal writes no order or assets.
 */
export function planRiskIntakeMatch(
  book: readonly BookOrder[],
  terms: OrderTerms,
  widthTicks: number,
  owner: OrderOwner | null,
  snapshot: BotMatchSnapshot,
): RiskIntakeMatchPlan {
  const bot = owner !== null && !owner.human;
  if (bot) {
    if (terms.timeInForce !== 'gtc' || terms.qty === null)
      throw new RangeError('The bot posts limit GTC orders only');
    if (crossesBook(book, terms)) return { kind: 'bot_post_only_rejected' };
  }
  const reference = new BotProjection(book, snapshot);
  const actual = new BotProjection(book, snapshot);
  let prepared: IntakeMatchPreparation | undefined;
  try {
    const plan = planIntakeMatch(book, terms, widthTicks, owner, {
      reference,
      actual,
      beforeMatch(value) {
        prepared = value;
        const { outcome, side, qty } = value.incoming;
        if (bot && qty !== null)
          actual.check({ outcome, side, priceCoin: value.protectedLimitPriceCoin, qty });
      },
    });
    return {
      kind: 'planned',
      plan,
      botCancellations: actual.cancellations,
      projectedBook: actual.book,
    };
  } catch (error) {
    if (!(error instanceof BotAdmissionRefusal) || prepared === undefined) throw error;
    return error.reason === 'loss_limit'
      ? { kind: 'bot_risk_rejected', reason: error.reason, ...prepared }
      : { kind: 'bot_asset_rejected', reason: error.reason, ...prepared };
  }
}
