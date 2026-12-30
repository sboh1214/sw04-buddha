import { CONTENT_VERSION_ITEMS } from '@buddha/shared';
import { sql } from 'drizzle-orm';
import { postedMakerQuote } from './beta-quotes.js';
import type { Db } from './client.js';
import { readProtectionCounts } from './market-maker-protection-counts.js';
import { user } from './schema/index.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

async function generation(tx: Tx, from: Date, to: Date) {
  // A completed draft attempt owns one receipt, however many markets it
  // matched. A subsequent rejection or replacement never erases a creation.
  // Completion dates the attempt. Generation dates the draft independently:
  // the two clock reads can straddle midnight. Category and ordered tags
  // are required draft fields, but correcting either creates no version.
  const items = CONTENT_VERSION_ITEMS.filter((item) => item !== 'liquidity');
  const {
    rows: [result],
  } = await tx.execute<{
    attempts: string;
    succeeded: string;
    duplicates: string;
    editedDrafts: string;
    edits: string;
    changedItems: string;
  }>(sql`
    WITH attempts AS (
      SELECT d.run_id,
        r.status='succeeded' AND d.market_id IS NOT NULL AS succeeded
      FROM issue_draft_runs d JOIN claude_runs r ON r.id=d.run_id
      WHERE r.kind='draft' AND NOT r.fake AND r.finished_at>=${from} AND r.finished_at<${to}
        AND r.status IN ('succeeded','provider_error','invalid_response')
    ), outcomes AS (
      SELECT count(*)::text AS attempts, count(*) FILTER(WHERE succeeded)::text AS succeeded,
        count(*) FILTER(WHERE EXISTS(SELECT 1 FROM issue_draft_match_blocks b
          WHERE b.run_id=d.run_id))::text AS duplicates
      FROM attempts d
    ), generated AS (
      SELECT d.market_id,d.generated_at
      FROM issue_draft_runs d JOIN claude_runs r ON r.id=d.run_id
      WHERE r.kind='draft' AND NOT r.fake AND r.status='succeeded'
        AND d.generated_at>=${from} AND d.generated_at<${to}
    ), changes AS (
      SELECT count(DISTINCT d.market_id)::text AS "editedDrafts", count(DISTINCT a.id)::text AS edits,
        count(*)::text AS "changedItems"
      FROM generated d JOIN admin_actions a ON a.target_type='market' AND a.target_id=d.market_id::text
        AND a.type='market_update' AND a.created_at>=d.generated_at AND a.created_at<${to}
      LEFT JOIN LATERAL (
        SELECT e.created_at,e.payload->'version' AS version FROM market_events e
        WHERE e.market_id=d.market_id AND e.type='approved' AND e.created_at<${to}
        ORDER BY e.created_at,e.id LIMIT 1
      ) approved ON true
      CROSS JOIN LATERAL (
        SELECT item FROM jsonb_array_elements_text(CASE
          WHEN jsonb_typeof(a.payload#>'{newContentVersion,changedItems}')='array'
          THEN a.payload#>'{newContentVersion,changedItems}' ELSE '[]'::jsonb END) changed(item)
        WHERE item=ANY(${sql.param(items)}::text[])
        UNION ALL SELECT 'tags' WHERE a.payload#>'{before,tags}'<>a.payload#>'{after,tags}'
        UNION ALL SELECT 'categoryId' WHERE a.payload#>'{before,categoryId}'<>a.payload#>'{after,categoryId}'
      ) corrections
      -- At the approval instant a version orders content changes. For an
      -- unversioned edit also require the market to have been pre-approval.
      WHERE approved.created_at IS NULL OR a.created_at<approved.created_at OR
        (a.created_at=approved.created_at AND coalesce(
          a.payload#>'{newContentVersion,version}',
          CASE WHEN a.payload#>>'{before,status}' IN ('draft','review')
            THEN a.payload#>'{after,contentVersion}' END
        )<=approved.version)
    )
    SELECT * FROM outcomes CROSS JOIN changes
  `);
  if (!result) throw new Error('Missing draft quality aggregate');
  return result;
}

/** #467. Share #466's read-only snapshot and caller-clipped [from, to).
 * Cohorts are posted orders, protection entries and approved trials. Outcomes after the
 * reporting cutoff cannot turn an earlier period into a success or expiry. */
export async function readBetaQuality(tx: Tx, from: Date, to: Date) {
  const {
    rows: [quality],
  } = await tx.execute<{
    timedQuotes: string;
    expiredWithoutRenewal: string;
    botQuotes: string;
  }>(sql`
    WITH windows AS (
      SELECT m.id,greatest(m.open_at,${from}) AS starts,least(m.close_at,${to},(
        SELECT min(e.created_at) FROM market_events e WHERE e.market_id=m.id
          AND e.type IN ('closed','cancelled') AND e.created_at>=m.open_at
      )) AS ends
      FROM markets m WHERE m.open_at<${to} AND m.close_at>${from}
    ), quotes AS (
      SELECT count(*)::text AS "botQuotes",
        count(o.expires_at)::text AS "timedQuotes",
        -- A TTL makes the remainder unavailable even before the cleanup
        -- worker releases locks. A market close alone is not a TTL expiry.
        count(*) FILTER(WHERE o.renewed_at IS NULL AND o.expires_at<w.ends
          AND (o.ended_at IS NULL OR o.ended_at>=o.expires_at)
          -- Ledger holds can leave a quote locked while trading is paused.
          -- Only the deadline is excluded, even after trading resumes.
          AND NOT EXISTS (
            SELECT 1 FROM market_pauses p
            WHERE p.market_id=o.market_id AND p.paused_at<=o.expires_at
              AND (p.ended_at IS NULL OR o.expires_at<p.ended_at)
          ))::text AS "expiredWithoutRenewal"
      FROM windows w JOIN orders o ON o.market_id=w.id
      JOIN ${user} ON ${user.id}=o.user_id
      WHERE o.created_at>=w.starts AND o.created_at<w.ends AND ${postedMakerQuote}
    )
    SELECT * FROM quotes
  `);
  if (!quality) throw new Error('Missing beta quality aggregate');
  const { entries, trials, ...protection } = await readProtectionCounts(tx, { from, to });
  return {
    generation: await generation(tx, from, to),
    ...quality,
    ...protection,
    protectionEntries: entries,
    trialApprovals: trials,
  };
}
