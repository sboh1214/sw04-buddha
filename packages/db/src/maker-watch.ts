import type { ReconciliationFinding } from '@buddha/shared';
import { sql, type SQL } from 'drizzle-orm';
import type { Db } from './client.js';

type Reader = Pick<Db, 'execute'>;
type MakerWatch = {
  postCloseFill: string | null;
  duplicateStrategy: string | null;
  duplicatePayout: string | null;
};

/** An immutable event is new once, regardless of the ledger cursor. The
 * count covers out-of-order ids, including an old sequence reservation.
 * The overlap marker is the first order's arrival sequence. A transient
 * second strategy can disappear before the next audit and still be found. */
function watchSql(marketId: SQL) {
  return sql`SELECT
    max(marker) FILTER (WHERE kind='postCloseFill') AS "postCloseFill",
    max(marker) FILTER (WHERE kind='duplicateStrategy') AS "duplicateStrategy",
    max(marker) FILTER (WHERE kind='duplicatePayout') AS "duplicatePayout"
    FROM (
      SELECT e.kind, max(e.record_id)::text||':'||count(*) AS marker
      FROM maker_watch_evidence e WHERE e.market_id=${marketId} GROUP BY e.kind
    ) observed`;
}

export async function readMakerWatch(
  reader: Reader,
  marketId: string,
  _at: Date,
): Promise<MakerWatch> {
  const { rows } = await reader.execute<MakerWatch>(watchSql(sql`${marketId}::uuid`));
  return rows[0]!;
}

/** Events remain visible after recovery. Only a new edge changes the
 * cursor, including recurrence of the same strategies between scans. */
export function makerWatchDueSql(marketId: SQL, facts: SQL = sql`NULL::jsonb`): SQL<boolean> {
  return sql<boolean>`EXISTS (SELECT 1 FROM (${watchSql(marketId)}) w
    WHERE w."postCloseFill" IS DISTINCT FROM ${facts}->'watch'->>'postCloseFill'
      OR w."duplicateStrategy" IS DISTINCT FROM ${facts}->'watch'->>'duplicateStrategy'
      OR w."duplicatePayout" IS DISTINCT FROM ${facts}->'watch'->>'duplicatePayout')`;
}

/** Preserve sign and full Coin precision when a balanced transfer moves
 * both totals. Non-numeric checks compare a fixed predicate to actual. */
export function makerWatchDelta({ expected, actual }: ReconciliationFinding): string {
  return /^-?\d+$/.test(expected) && /^-?\d+$/.test(actual)
    ? String(BigInt(actual) - BigInt(expected))
    : actual;
}

/** #423 only. A pre-upgrade discrepancy is suppressed only while that exact
 * item and signed delta have persisted. Once a later audit observed a repair
 * or change, a recurrence is new. The existing ledger hold logic is separate.
 * Settlement and recall diagnostics are free-form messages, not asset deltas. */
export async function filterMakerWatchFindings(
  reader: Reader,
  marketId: string,
  findings: readonly ReconciliationFinding[],
): Promise<ReconciliationFinding[]> {
  const assets = findings.filter(
    (f) => f.code !== 'settlement_books' && f.code !== 'market_maker_recall',
  );
  if (!assets.length) return [];
  const { rows } = await reader.execute<{ code: string; detail: string; delta: string }>(sql`
    SELECT b.code,b.detail,b.delta FROM maker_watch_baseline b
    WHERE b.market_id=${marketId} AND NOT EXISTS (
      SELECT 1 FROM reconciliation_results r
      WHERE r.target_key='market:'||b.market_id::text AND r.id>b.last_result_id
        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r.findings) f
          WHERE f->>'code'=b.code AND coalesce(f->>'detail','')=b.detail
            AND b.delta=CASE WHEN f->>'expected' ~ '^-?[0-9]+$' AND f->>'actual' ~ '^-?[0-9]+$'
              THEN ((f->>'actual')::numeric-(f->>'expected')::numeric)::text ELSE f->>'actual' END)
    )`);
  return assets.filter(
    (f) =>
      !rows.some(
        (b) => b.code === f.code && b.detail === (f.detail ?? '') && b.delta === makerWatchDelta(f),
      ),
  );
}
