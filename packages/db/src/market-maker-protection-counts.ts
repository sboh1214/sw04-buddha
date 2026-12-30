import type { MarketMakerProtectionCounts } from '@buddha/shared';
import { sql } from 'drizzle-orm';
import type { Db } from './client.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type ProtectionCounts = {
  entries: MarketMakerProtectionCounts;
  trials: string;
  /** Trials whose expansion was approved. */
  expandedTrials: string;
  /** Trials that ended back in protection before that. */
  failedTrials: string;
  /** `directional_flow` entries whose following trial passed. */
  falseAlarms: string;
};

/**
 * Entries into protection and trials of [from, to), of one market or of all. What follows an entry
 * or a trial counts only when it happened before `to`: an outcome after the period never changes
 * an earlier count.
 */
export async function readProtectionCounts(
  tx: Tx,
  { from, to, marketId }: { from: Date; to: Date; marketId?: string },
): Promise<ProtectionCounts> {
  const market = marketId === undefined ? sql`true` : sql`e.market_id=${marketId}::uuid`;
  const {
    rows: [row],
  } = await tx.execute<
    Omit<ProtectionCounts, 'entries'> & { flow: string; loss: string; timeout: string }
  >(sql`
    WITH history AS (
      SELECT e.state,e.reason,e.created_at,lead(e.state) OVER w AS next_state,
        lead(e.created_at) OVER w AS next_at,lead(o.passed_at) OVER w AS next_passed_at,
        o.passed_at,a.created_at AS expanded_at
      FROM market_maker_protection_events e
      LEFT JOIN market_maker_trial_observations o ON o.trial_id=e.id
      LEFT JOIN admin_actions a ON a.id=o.expansion_action_id AND a.type='market_maker_trial_expand'
      WHERE ${market} AND e.created_at<${to}
      WINDOW w AS (PARTITION BY e.market_id ORDER BY e.id)
    )
    SELECT count(*) FILTER(WHERE reason='directional_flow')::text AS flow,
      count(*) FILTER(WHERE reason='cumulative_risk')::text AS loss,
      count(*) FILTER(WHERE reason='trial_timeout')::text AS timeout,
      count(*) FILTER(WHERE state='trial')::text AS trials,
      count(*) FILTER(WHERE state='trial' AND passed_at<${to} AND expanded_at<${to})::text
        AS "expandedTrials",
      count(*) FILTER(WHERE state='trial' AND next_state='protected'
        AND (expanded_at IS NULL OR expanded_at>=next_at))::text AS "failedTrials",
      count(*) FILTER(WHERE reason='directional_flow' AND next_state='trial'
        AND next_passed_at<${to})::text AS "falseAlarms"
    FROM history WHERE created_at>=${from}
  `);
  if (!row) throw new Error('Missing protection counts');
  const { flow, loss, timeout, ...counts } = row;
  return {
    entries: { directional_flow: flow, cumulative_risk: loss, trial_timeout: timeout },
    ...counts,
  };
}
