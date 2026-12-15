import { sql } from 'drizzle-orm';
import { isHumanAccountTypeSql, isMarketMakerRow } from './account-types.js';
import type { Db } from './client.js';
import { watchSignature } from './maker-watch.js';
import { user, type reconciliationResults } from './schema/index.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Finding = (typeof reconciliationResults.$inferSelect)['findings'][number];
type Mismatch = 'asset' | 'collateral' | 'settlement';

function category(finding: Finding, collateralId: string | null): Mismatch {
  if (
    finding.detail?.startsWith('settlement:') ||
    [
      'settlement_books',
      'unexpected_settlement_records',
      'settled_live_orders',
      'duplicate_payout',
    ].includes(finding.code)
  )
    return 'settlement';
  if (
    finding.code.startsWith('pair_') ||
    (collateralId && finding.detail?.split(':')[0] === collateralId)
  )
    return 'collateral';
  return 'asset';
}

/** #423 writes at most one alert of each cause for a new incident, even
 * with automatic pause off. A later audit may carry the old findings as
 * well as a new one. Count each newly affected category once per result. */
async function mismatches(tx: Tx, from: Date, to: Date) {
  const { rows } = await tx.execute<{
    asset: boolean;
    payout: boolean;
    findings: Finding[];
    collateral: string | null;
    signatures: string[];
    settlement: Finding[] | null;
    previous: string[] | null;
  }>(sql`
    SELECT a.id IS NOT NULL AS asset, p.id IS NOT NULL AS payout, r.findings,
      (SELECT b->>'accountId' FROM jsonb_array_elements(r.facts->'accounts') b
        WHERE b->>'kind'='market_collateral' LIMIT 1) AS collateral,
      r.facts->'watch'->'assets' AS signatures,
      r.facts->'watch'->'settlement' AS settlement,
      (SELECT prev.facts->'watch'->'assets' FROM reconciliation_results prev
       WHERE prev.target_key=r.target_key AND prev.id<r.id AND prev.facts ? 'watch'
       ORDER BY prev.id DESC LIMIT 1) AS previous
    FROM reconciliation_results r
    LEFT JOIN admin_alerts a ON a.type='reconciliation_watch'
      AND a.event_key=r.target_key||':audit:'||r.id||':asset_mismatch'
    LEFT JOIN admin_alerts p ON p.type='reconciliation_watch'
      AND p.event_key=r.target_key||':audit:'||r.id||':duplicate_payout'
    WHERE r.scope='market' AND r.checked_at>=${from} AND r.checked_at<${to}
      AND (a.id IS NOT NULL OR p.id IS NOT NULL)
  `);
  const counts = { asset: 0n, collateral: 0n, settlement: 0n };
  for (const row of rows) {
    const changed = new Set<Mismatch>();
    if (row.payout) changed.add('settlement');
    if (row.asset) {
      const known = new Set(row.previous);
      const fresh = new Set(row.signatures.filter((s) => !known.has(s)));
      // A repair during an older worker's rollback can leave the same
      // signatures on either side. The new alert still proves a recurrence.
      if (!fresh.size) for (const signature of row.signatures) fresh.add(signature);
      for (const finding of row.settlement ?? []) {
        if (fresh.delete(watchSignature(finding))) changed.add('settlement');
      }
      for (const finding of row.findings) {
        if (fresh.delete(watchSignature(finding))) changed.add(category(finding, row.collateral));
      }
      // Early #423 results store settlement variances and remaining recall
      // balances as signatures only, with a general finding for each check.
      if (fresh.size) {
        if (row.findings.some((f) => f.code === 'settlement_books')) changed.add('settlement');
        if (row.findings.some((f) => f.code === 'market_maker_recall')) changed.add('asset');
      }
    }
    for (const kind of changed) counts[kind]++;
  }
  return {
    assetMismatches: String(counts.asset),
    collateralMismatches: String(counts.collateral),
    settlementMismatches: String(counts.settlement),
  };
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
        (${isMarketMakerRow(user)} AND o.time_in_force='gtc' AND o.status<>'rejected'
          AND o.cancel_reason IS DISTINCT FROM 'self_trade')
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
