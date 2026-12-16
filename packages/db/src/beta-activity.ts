import { sql } from 'drizzle-orm';
import { isHumanAccountTypeSql } from './account-types.js';
import { postedMakerQuote } from './beta-quotes.js';
import type { Db } from './client.js';
import { user } from './schema/index.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
// #423 has the active signatures and the evidence of intervening repairs
// under the audit lock. Use only those new categories, never all unresolved
// findings in an alerting result. Duplicate payout can share a result with
// another settlement error. Count the inspection just once in each category.
async function mismatches(tx: Tx, from: Date, to: Date) {
  const {
    rows: [counts],
  } = await tx.execute<{
    assetMismatches: string;
    collateralMismatches: string;
    settlementMismatches: string;
  }>(sql`
    SELECT count(*) FILTER (WHERE a.id IS NOT NULL AND r.facts->'newMismatchCategories' @> '["asset"]'::jsonb)::text AS "assetMismatches",
      count(*) FILTER (WHERE a.id IS NOT NULL AND r.facts->'newMismatchCategories' @> '["collateral"]'::jsonb)::text AS "collateralMismatches",
      count(*) FILTER (WHERE p.id IS NOT NULL OR (a.id IS NOT NULL AND r.facts->'newMismatchCategories' @> '["settlement"]'::jsonb))::text AS "settlementMismatches"
    FROM reconciliation_results r
    LEFT JOIN admin_alerts a ON a.type='reconciliation_watch'
      AND a.event_key=r.target_key||':audit:'||r.id||':asset_mismatch'
    LEFT JOIN admin_alerts p ON p.type='reconciliation_watch'
      AND p.event_key=r.target_key||':audit:'||r.id||':duplicate_payout'
    WHERE r.scope='market' AND r.checked_at>=${from} AND r.checked_at<${to}
      AND (a.id IS NOT NULL OR p.id IS NOT NULL)
  `);
  if (!counts) throw new Error('Missing mismatch counts');
  return counts;
}

/** The caller supplies [from, to) in a read-only repeatable-read snapshot,
 * with the KST period already clipped to its database clock. */
export async function readBetaActivity(tx: Tx, from: Date, to: Date) {
  const {
    rows: [activity],
  } = await tx.execute<{
    botPostedQty: string;
    botFilledQty: string;
    memberSellQty: string;
    memberSoldQty: string;
    openMs: string;
    twoSidedMs: string;
    botTwoSidedMs: string;
    approvalCount: string;
    approvalMs: string;
  }>(sql`
    WITH windows AS (
      SELECT m.id, greatest(m.open_at,${from}) AS starts,
        least(m.close_at,${to},(
          SELECT min(e.created_at) FROM market_events e WHERE e.market_id=m.id
            AND e.type IN ('closed','cancelled') AND e.created_at>=m.open_at
        )) AS ends
      FROM markets m WHERE m.open_at<${to} AND m.close_at>${from}
    ), cohort AS (
      SELECT o.id,o.qty,w.ends,o.created_at,${isHumanAccountTypeSql(user.accountType)} AS human
      FROM windows w JOIN orders o ON o.market_id=w.id
      JOIN ${user} ON ${user.id}=o.user_id
      WHERE o.created_at>=w.starts AND o.created_at<w.ends AND (
        (${postedMakerQuote})
        OR (${isHumanAccountTypeSql(user.accountType)} AND o.side='sell'
          AND (o.status<>'rejected' OR o.reject_reason IN ('no_quote','price_limit')))
      )
    ), fills_by_order AS (
      SELECT human,qty,
        coalesce((SELECT sum(f.qty) FROM fills f WHERE f.incoming_order_id=c.id
          AND f.created_at>=c.created_at AND f.created_at<c.ends),0) AS incoming,
        coalesce((SELECT sum(f.qty) FROM fills f WHERE f.resting_order_id=c.id
          AND f.created_at>=c.created_at AND f.created_at<c.ends),0) AS resting
      FROM cohort c
    ), activity AS (
      SELECT coalesce(sum(qty-incoming) FILTER(WHERE NOT human),0)::text AS "botPostedQty",
        coalesce(sum(resting) FILTER(WHERE NOT human),0)::text AS "botFilledQty",
        coalesce(sum(qty) FILTER(WHERE human),0)::text AS "memberSellQty",
        coalesce(sum(incoming+resting) FILTER(WHERE human),0)::text AS "memberSoldQty"
      FROM fills_by_order
    ), periods AS (
      SELECT market_id,started_at,ended_at,close_at,bot_yes_buy,bot_no_buy,yes_ask,no_ask
        FROM market_maker_supply_intervals
        WHERE is_open AND started_at<${to} AND ended_at>${from}
      UNION ALL
      SELECT market_id,started_at,${to}::timestamptz,close_at,bot_yes_buy,bot_no_buy,yes_ask,no_ask
        FROM market_maker_supply_states WHERE is_open AND started_at<${to}
    ), durations AS (
      SELECT greatest(0,extract(epoch FROM
        (least(p.ended_at,p.close_at,w.ends)-greatest(p.started_at,w.starts)))*1000)::bigint AS ms,
        p.bot_yes_buy AND p.bot_no_buy AS bot,p.yes_ask AND p.no_ask AS combined
      FROM periods p JOIN windows w ON w.id=p.market_id
    ), supply AS (
      SELECT coalesce(sum(ms),0)::text AS "openMs",
        coalesce(sum(ms) FILTER(WHERE combined),0)::text AS "twoSidedMs",
        coalesce(sum(ms) FILTER(WHERE bot),0)::text AS "botTwoSidedMs"
      FROM durations
    ), approvals AS (
      SELECT count(*)::text AS "approvalCount",
        coalesce(sum(greatest(0,extract(epoch FROM (decided_at-requested_at))*1000)::bigint),0)::text AS "approvalMs"
      FROM approval_requests WHERE kind='market_review' AND target_type='market' AND status='approved'
        AND decided_at>=${from} AND decided_at<${to}
    )
    SELECT * FROM activity CROSS JOIN supply CROSS JOIN approvals
  `);
  if (!activity) throw new Error('Missing beta activity aggregate');
  return { ...activity, ...(await mismatches(tx, from, to)) };
}
