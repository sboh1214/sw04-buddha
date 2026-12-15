import { createHash } from 'node:crypto';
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

type WatchState = Partial<MakerWatch> & { assets?: string[]; baseline?: string[] };

/** A rolled-back worker can append a result without a watch. Skip it
 * instead of treating previously handled events as new on redeployment. */
export async function readPriorMakerWatch(reader: Reader, marketId: string) {
  const { rows } = await reader.execute<{ watch: WatchState }>(sql`
    SELECT facts->'watch' AS watch FROM reconciliation_results
    WHERE target_key='market:'||${marketId}::text AND facts ? 'watch'
    ORDER BY id DESC LIMIT 1`);
  return rows[0]?.watch;
}

function assetKey(code: string, detail: string, delta: string) {
  return createHash('sha256')
    .update(JSON.stringify([code, detail, delta]))
    .digest('hex');
}
export function watchSignature(f: ReconciliationFinding) {
  return assetKey(f.code, f.detail ?? '', makerWatchDelta(f));
}

/** Store only uninterrupted legacy discrepancies in each new result.
 * A repair removes its signature. The next audit never scans the history
 * of a long-lived hold, and a partial repair is not a new incident. */
export async function watchAssets(
  reader: Reader,
  marketId: string,
  findings: readonly ReconciliationFinding[],
  prior?: WatchState,
) {
  const assets = findings.filter(
    (f) => f.code !== 'settlement_books' && f.code !== 'market_maker_recall',
  );
  const baseline = new Set(prior?.baseline);
  if (assets.length && !prior) {
    const { rows } = await reader.execute<{ code: string; detail: string; delta: string }>(sql`
      SELECT code,detail,delta FROM maker_watch_baseline WHERE market_id=${marketId}`);
    for (const b of rows) baseline.add(assetKey(b.code, b.detail, b.delta));
  }
  const remaining = new Set<string>();
  const active = assets.filter((f) => {
    const key = watchSignature(f);
    if (!baseline.has(key)) return true;
    remaining.add(key);
    return false;
  });
  return { active, baseline: [...remaining].sort() };
}
