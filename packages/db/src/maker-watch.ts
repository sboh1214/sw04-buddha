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
type PriorWatch = WatchState & { resultId: string };

/** Keep immutable event cursors across a rollback. The result id bounds
 * the intervening old-worker audits that can establish an asset repair. */
export async function readPriorMakerWatch(reader: Reader, marketId: string) {
  const { rows } = await reader.execute<{ watch: WatchState; result_id: string }>(sql`
    SELECT id::text AS result_id, facts->'watch' AS watch FROM reconciliation_results
    WHERE target_key='market:'||${marketId}::text AND facts ? 'watch'
    ORDER BY id DESC LIMIT 1`);
  const row = rows[0];
  return row ? { ...row.watch, resultId: row.result_id } : undefined;
}

function assetKey(code: string, detail: string, delta: string) {
  return createHash('sha256')
    .update(JSON.stringify([code, detail, delta]))
    .digest('hex');
}
export function watchSignature(f: ReconciliationFinding) {
  return assetKey(f.code, f.detail ?? '', makerWatchDelta(f));
}

/** Old results can prove a repair even when some other check still
 * failed. A generic settlement or recall diagnostic alone cannot tell
 * whether its numeric discrepancy changed. Preserve it until cleared. */
function oldSignatures(findings: ReconciliationFinding[]) {
  const signatures = new Set<string>();
  for (const f of findings) {
    if (f.code === 'settlement_books') signatures.add('settlement');
    else if (f.code === 'market_maker_recall') {
      if (f.actual === 'completed recall has remaining or inconsistent funds')
        signatures.add('recall');
    } else signatures.add(watchSignature(f));
  }
  return signatures;
}
function oldKey(f: ReconciliationFinding) {
  if (f.detail?.startsWith('settlement:')) return 'settlement';
  if (f.code === 'market_maker_recall') return 'recall';
  return watchSignature(f);
}

/** Store only uninterrupted legacy discrepancies in each new result.
 * A repair removes its signature. The next audit never scans the history
 * of a long-lived hold, and a partial repair is not a new incident. */
export async function watchAssets(
  reader: Reader,
  marketId: string,
  findings: readonly ReconciliationFinding[],
  prior?: PriorWatch,
) {
  const assets = findings.filter(
    (f) => f.code !== 'settlement_books' && f.code !== 'market_maker_recall',
  );
  if (findings.some((f) => f.code === 'market_maker_recall')) {
    // Same required-zero balance and signed variance as migration 0124.
    // The administrative findings stay unchanged in the reconciliation.
    const { rows } = await reader.execute<{ amount: string }>(sql`
      SELECT (b.available_coin::numeric+b.locked_coin)::text AS amount
      FROM market_maker_recalls r JOIN ledger_accounts a ON a.market_id=r.market_id
      JOIN balances b ON b.account_id=a.id
      WHERE r.market_id=${marketId} AND a.kind='market_maker_funds'
        AND b.available_coin::numeric+b.locked_coin<>0`);
    if (rows[0])
      assets.push({
        code: 'market_maker_recall',
        detail: 'recall:remaining',
        expected: '0',
        actual: rows[0].amount,
      });
  }
  const known = new Set(prior?.assets);
  const baseline = new Set(prior?.baseline);
  let boundary = prior?.resultId;
  if (assets.length && !prior) {
    const { rows } = await reader.execute<{
      code: string;
      detail: string;
      delta: string;
      cursor: string;
    }>(sql`
      SELECT code,detail,delta,last_result_id::text AS cursor FROM maker_watch_baseline WHERE market_id=${marketId}`);
    for (const b of rows) baseline.add(assetKey(b.code, b.detail, b.delta));
    boundary = rows[0]?.cursor;
  }
  if (assets.length && boundary && (known.size || baseline.size)) {
    // Only the gap since the latest watch (or deployment), empty in the
    // normal case. Keep a signature only while every old audit carries it.
    const { rows } = await reader.execute<{ findings: ReconciliationFinding[] }>(sql`
      SELECT DISTINCT findings FROM reconciliation_results
      WHERE target_key='market:'||${marketId}::text AND id>${boundary}::bigint`);
    for (const row of rows) {
      const retained = oldSignatures(row.findings);
      for (const asset of assets) {
        if (retained.has(oldKey(asset))) continue;
        const key = watchSignature(asset);
        baseline.delete(key);
        known.delete(key);
      }
    }
  }
  const remaining = new Set<string>();
  const active = assets.filter((f) => {
    const key = watchSignature(f);
    if (!baseline.has(key)) return true;
    remaining.add(key);
    return false;
  });
  return { active, baseline: [...remaining].sort(), known };
}
