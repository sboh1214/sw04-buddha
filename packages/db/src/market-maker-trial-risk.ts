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

/** #426. A later incident hides active-trial metrics but does not retire
 * the approved cap. Only expansion of the latest trial releases it. A
 * trial without its first observation is also locked. */
export function trialCapLockedSql(marketId: string) {
  return sql<boolean>`coalesce((
    SELECT o.expansion_action_id IS NULL FROM market_maker_protection_events e
    LEFT JOIN market_maker_trial_observations o ON o.trial_id=e.id
    WHERE e.market_id=${marketId}::uuid AND e.state='trial'
    ORDER BY e.id DESC LIMIT 1
  ),false)`;
}

/** Only the latest immutable approval can spend capacity. The stored fill
 * cursor is a market-local cut under lockMarket, not a timestamp or the id
 * of a person's order. The public card batch reads these same facts. */
export type TrialPolicyRow = {
  required: boolean;
  passed: boolean;
  start: number | null;
  deadline: number | null;
  history: { total: string; net: string } | null;
};

export function currentTrialPolicySql(mid: SQLWrapper) {
  // As in #419, the incoming YES buy or NO sell adds one YES per
  // contract. The resting participant moves in the opposite direction.
  const incoming = isMarketMakerTypeSql(fills.incomingAccountType);
  const yes = sql`((${fills.outcome}='YES')=(${fills.side}='buy'))=(${incoming})`;
  return sql<TrialPolicyRow>`(SELECT jsonb_build_object(
    'required', public.market_maker_trial_incident(${mid}) IS NOT NULL,
    'start', t.trial_start_imbalance,
    'passed', o.passed_at IS NOT NULL,
    'deadline', CASE WHEN o.passed_at IS NULL THEN extract(epoch from o.deadline)*1000 END,
    'history', CASE WHEN o.expansion_action_id IS NULL AND t.trial_after_fill_id IS NOT NULL THEN (
      SELECT jsonb_build_object('total',coalesce(sum(${fills.qty}),0)::text,
        'net',coalesce(sum(CASE WHEN ${yes} THEN ${fills.qty} ELSE -${fills.qty} END),0)::text)
      FROM ${fills} WHERE ${fills.marketId}=${mid} AND ${fills.id}>t.trial_after_fill_id
        AND (${incoming} OR ${isMarketMakerTypeSql(fills.restingAccountType)}))
      END)
    FROM (VALUES(1)) AS anchor(n)
    LEFT JOIN LATERAL (SELECT id, trial_start_imbalance, trial_after_fill_id
      FROM market_maker_protection_events WHERE market_id=${mid} AND state='trial'
      ORDER BY id DESC LIMIT 1) t ON true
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
  if (policy.history === null || policy.start === null || row.trialCap === null) return protection;
  return {
    ...protection,
    trial: {
      total: BigInt(policy.history.total),
      net: BigInt(policy.history.net),
      start: policy.start,
      limit: row.trialCap,
      deadline: policy.required ? null : policy.deadline,
      passed: policy.passed,
    },
    supplyCaps: supplyCapsOf(row),
  };
}
export type TrialFacts = {
  total: bigint;
  net: bigint;
  start: number;
  limit: number;
  deadline: number | null;
  passed: boolean;
};
/** Zero is a valid exhausted trial. Null means the fill history cannot
 * explain this inventory or exceeds the quantity approved for this trial. */
export function trialRoom(book: BotBook, trial: TrialFacts): number | null {
  let used: bigint;
  try {
    const current = book.noQty - book.yesQty;
    used = trialFilledQty(trial.total, trial.start, current);
    // Inventory is NO minus YES. Burning a pair leaves it unchanged.
    if (BigInt(trial.start) - trial.net !== BigInt(current)) return null;
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
  const left = BigInt(trial.limit) - used;
  return left < 0n ? null : Number(left);
}
