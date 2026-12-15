import {
  runsM15Rules,
  supplyCapsOf,
  trialFilledQty,
  type BotBook,
  type SupplyCapColumns,
} from '@buddha/shared';
import { sql, type SQLWrapper } from 'drizzle-orm';
import { isMarketMakerTypeSql } from './account-types.js';
import { fills } from './schema/index.js';

/** Only the latest immutable approval can spend capacity. The stored fill
 * cursor is a market-local cut under lockMarket, not a timestamp or the id
 * of a person's order. The public card batch reads these same facts. */
export type TrialPolicyRow = {
  required: boolean;
  start: number | null;
  total: string | null;
  deadline: number | null;
};
function trialPolicySql(mid: SQLWrapper) {
  return sql<TrialPolicyRow>`jsonb_build_object(
    'required', public.market_maker_trial_incident(${mid}) IS NOT NULL,
    'start', t.trial_start_imbalance,
    'deadline', CASE WHEN o.passed_at IS NULL THEN extract(epoch from o.deadline)*1000 END,
    'total', CASE WHEN t.state='trial' AND o.expansion_action_id IS NULL THEN (SELECT coalesce(sum(${fills.qty}),0)::text FROM ${fills}
      WHERE ${fills.marketId}=${mid} AND ${fills.id}>t.trial_after_fill_id
        AND (${isMarketMakerTypeSql(fills.incomingAccountType)} OR ${isMarketMakerTypeSql(fills.restingAccountType)}))
      END)`;
}

export function currentTrialPolicySql(mid: SQLWrapper) {
  return sql<TrialPolicyRow>`(SELECT ${trialPolicySql(mid)}
    FROM (VALUES(1)) AS anchor(n)
    LEFT JOIN LATERAL (SELECT id,state, trial_start_imbalance, trial_after_fill_id
      FROM market_maker_protection_events WHERE market_id=${mid} ORDER BY id DESC LIMIT 1) t ON true
    LEFT JOIN market_maker_trial_observations o ON o.trial_id=t.id)`;
}

export function trialConstraints(
  row: SupplyCapColumns & { m15Rules: boolean; trialCap: number | null },
  policy: TrialPolicyRow | null | undefined,
) {
  if (!runsM15Rules(row) || !policy) return {};
  // A new incident restricts new orders. It does not erase the trial history
  // needed to detect inventory drift before approving another trial.
  const protection = policy.required ? { decreaseOnly: true, supplyCaps: supplyCapsOf(row) } : {};
  if (policy.total === null || policy.start === null || row.trialCap === null) return protection;
  return {
    ...protection,
    trial: {
      total: BigInt(policy.total),
      start: policy.start,
      limit: row.trialCap,
      deadline: policy.deadline,
    },
    supplyCaps: supplyCapsOf(row),
  };
}
export type TrialFacts = { total: bigint; start: number; limit: number; deadline: number | null };
/** Zero is a valid exhausted trial. Null means the fill history cannot
 * explain this inventory or exceeds the quantity approved for this trial. */
export function trialRoom(book: BotBook, trial: TrialFacts): number | null {
  let used: bigint;
  try {
    used = trialFilledQty(trial.total, trial.start, book.noQty - book.yesQty);
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
  const left = BigInt(trial.limit) - used;
  return left < 0n ? null : Number(left);
}
