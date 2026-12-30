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

/** What the market's latest audit observed. An edge is new only against it. */
export async function readPriorMakerWatch(
  reader: Reader,
  marketId: string,
): Promise<(Partial<MakerWatch> & { assets?: string[] }) | null> {
  const { rows } = await reader.execute<{
    watch: (Partial<MakerWatch> & { assets?: string[] }) | null;
  }>(sql`
    SELECT facts->'watch' AS watch FROM reconciliation_results
    WHERE target_key='market:'||${marketId}::text ORDER BY id DESC LIMIT 1`);
  return rows[0]?.watch ?? null;
}

/** One discrepancy's identity: what is wrong, where, and by how much. */
export function watchSignature(f: ReconciliationFinding) {
  // The settlement repeats the pair equations under its own details. A gap that was there before
  // the settlement keeps its identity as long as its signed difference is the same.
  const detail =
    (f.code === 'pair_supply' && f.detail === 'settlement:supply') ||
    (f.code === 'pair_ledger' && f.detail === 'settlement:principal') ||
    (f.code === 'pair_collateral' && f.detail === 'settlement:remaining')
      ? ''
      : (f.detail ?? '');
  return createHash('sha256')
    .update(JSON.stringify([f.code, detail, makerWatchDelta(f)]))
    .digest('hex');
}

// Only the numeric pair checks from maker_watch_settlement use this
// namespace. A text holder ID can itself be "settlement".
export function isSettlementWatchFinding(f: ReconciliationFinding) {
  return (
    (f.code === 'pair_supply' || f.code === 'pair_ledger' || f.code === 'pair_collateral') &&
    f.detail?.startsWith('settlement:') === true
  );
}

/**
 * The discrepancies that can be a new incident. The settlement's and the recall's summary findings
 * name no amount, so the settlement's own findings (the caller passes them) and the recall's
 * remaining balance stand in for them.
 */
export async function watchAssets(
  reader: Reader,
  marketId: string,
  findings: readonly ReconciliationFinding[],
): Promise<ReconciliationFinding[]> {
  const assets = findings.filter(
    (f) => f.code !== 'settlement_books' && f.code !== 'market_maker_recall',
  );
  if (findings.some((f) => f.code === 'market_maker_recall')) {
    // Same required-zero balance and signed variance as `maker_watch_settlement`.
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
  return assets;
}
