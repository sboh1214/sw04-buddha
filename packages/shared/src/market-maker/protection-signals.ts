import type { OrderSide, Outcome } from '../enums.js';
import { quoteDirectionOf } from './risk.js';
import { assertWhole } from './validate.js';

/** #419. Sum unique fills in (at − window, at] with exactly one bot, grouped
 * by the member's incoming order. The bot's own orders only ever rest (Post-only). */
export type MakerFlowGroup = {
  readonly outcome: Outcome;
  readonly side: OrderSide;
  readonly qty: bigint;
};

/** N07 §6.2. The maker's effective YES bids are positive, NO bids negative. */
export function makerFlowTotals(groups: readonly MakerFlowGroup[]) {
  let total = 0n;
  let net = 0n;
  for (const group of groups) {
    if (group.qty < 0n) throw new RangeError('fill quantity cannot be negative');
    // Both a transfer and a pair mint move the resting participant in the
    // opposite effective direction from the incoming participant.
    net += quoteDirectionOf(group) === 'yesBids' ? -group.qty : group.qty;
    total += group.qty;
  }
  return { total, net, magnitude: net < 0n ? -net : net };
}

/** |net| ÷ total in basis points, rounded down. Zero without fills. */
export function makerFlowBiasBp(totals: { total: bigint; magnitude: bigint }): number {
  return totals.total === 0n ? 0 : Number((totals.magnitude * 10_000n) / totals.total);
}

/** Compare |net| / total in basis points without rounding. */
export function hasMakerFlowBias(
  groups: readonly MakerFlowGroup[],
  minQty: number,
  biasBp: number,
): boolean {
  assertWhole('minQty', minQty, 1);
  assertWhole('biasBp', biasBp, 1);
  if (biasBp > 10_000) throw new RangeError('biasBp must be at most 10000');
  const { total, magnitude } = makerFlowTotals(groups);
  return total >= BigInt(minQty) && magnitude * 10_000n >= total * BigInt(biasBp);
}

/** #419, M15-D23. The same enabled policy must cover both holdings readings.
 * A tick passes the same loss twice. Only a crossing starts the clock.
 * Check the preceding interval before a fill can clear its start time. */
export function observeMakerLoss(input: {
  priorSince: Date | null;
  before: bigint;
  after: bigint;
  threshold: bigint;
  holdSeconds: number;
  at: Date;
}): { since: Date | null; triggered: boolean } {
  const { priorSince, before, after, threshold, holdSeconds, at } = input;
  assertWhole('holdSeconds', holdSeconds, 1);
  if (threshold <= 0n) throw new RangeError('threshold must be positive');
  if (before < 0n || after < 0n) throw new RangeError('holdings loss cannot be negative');
  if (!Number.isFinite(at.getTime()) || (priorSince && !Number.isFinite(priorSince.getTime()))) {
    throw new RangeError('invalid observation time');
  }
  const triggered =
    before >= threshold &&
    priorSince !== null &&
    BigInt(at.getTime()) - BigInt(priorSince.getTime()) >= BigInt(holdSeconds) * 1_000n;
  const since = after < threshold ? null : before < threshold ? at : priorSince;
  return { since, triggered };
}
