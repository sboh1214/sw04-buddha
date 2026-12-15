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
  // Settlement retains the pre-settlement pair equations and their signed deltas.
  // The SQL details still identify which diagnostics an old audit could observe.
  if (
    (code === 'pair_supply' && detail === 'settlement:supply') ||
    (code === 'pair_ledger' && detail === 'settlement:principal') ||
    (code === 'pair_collateral' && detail === 'settlement:remaining')
  )
    detail = '';
  return createHash('sha256')
    .update(JSON.stringify([code, detail, delta]))
    .digest('hex');
}
export function watchSignature(f: ReconciliationFinding) {
  return assetKey(f.code, f.detail ?? '', makerWatchDelta(f));
}

// Only the numeric pair checks from maker_watch_settlement use this
// namespace. A text holder ID can itself be "settlement".
export function isSettlementWatchFinding(f: ReconciliationFinding) {
  return (
    (f.code === 'pair_supply' || f.code === 'pair_ledger' || f.code === 'pair_collateral') &&
    f.detail?.startsWith('settlement:') === true
  );
}

// Pre-0124 checkMarketSettlementBooks checked all holdings before
// validating any settlement record or the aggregate equations. Earlier
// or unknown failures are inconclusive about a restored holding.
function checkedHoldingQuantities(marketId: string, message: string) {
  const prefix = `Market ${marketId} settlement: `;
  if (!message.startsWith(prefix)) return false;
  const reason = message.slice(prefix.length);
  return (
    reason === 'settlement record has no retired position' ||
    reason === 'settlement record does not match its position or judgement' ||
    reason === 'zero payout has a ledger entry' ||
    reason === 'payout ledger does not match its settlement record' ||
    reason === 'payout ledger has no settlement record' ||
    reason === 'contract supply does not match pair collateral' ||
    reason === 'payout claims do not exhaust pair collateral' ||
    reason === 'collateral balance is missing' ||
    /^collateral does not match the remaining [0-9]+ Coin payout$/.test(reason) ||
    reason === 'collateral ledger does not match the remaining payout'
  );
}

/** Old results can prove a repair even when some other check still
 * failed. A generic settlement or recall diagnostic alone cannot tell
 * whether its numeric discrepancy changed. Preserve it until cleared. */
function oldSignatures(marketId: string, findings: ReconciliationFinding[], status: string | null) {
  const signatures = new Set<string>();
  for (const f of findings) {
    if (f.code === 'settlement_books') {
      signatures.add('settlement');
      if (!checkedHoldingQuantities(marketId, f.actual)) signatures.add('unchecked_retirement');
    } else if (f.code === 'market_maker_recall') {
      if (f.actual === 'completed recall has remaining or inconsistent funds')
        signatures.add('recall');
    } else {
      // Outside settlement, the old audit only counted permanent records.
      // It could not check restored holdings whose settled flag was lost.
      if (f.code === 'unexpected_settlement_records') signatures.add('unchecked_retirement');
      // A legacy settlement audit ignored nonzero retired quantities in its
      // supply check. It cannot prove a repair while those quantities remain.
      if (
        (status === 'settling' || status === 'settled') &&
        f.code === 'retired_position' &&
        f.actual !== '0'
      )
        signatures.add('retired');
      signatures.add(watchSignature(f));
    }
  }
  return signatures;
}

type LegacyAudit = {
  findings: ReconciliationFinding[];
  status: string | null;
  yesQty: string | null;
  noQty: string | null;
};

// All positions, including retired rows, contributed to these totals.
// Quantities are nonnegative: a lower total rules out this exact holding
// even when an old finding named the holder without specifying the side.
function excludesRetiredQuantity(row: LegacyAudit, f: ReconciliationFinding) {
  if (f.code !== 'retired_position') return false;
  const total = f.detail?.endsWith(':YES')
    ? row.yesQty
    : f.detail?.endsWith(':NO')
      ? row.noQty
      : null;
  return (
    total !== null &&
    /^\d+$/.test(total) &&
    /^\d+$/.test(f.actual) &&
    BigInt(total) < BigInt(f.actual)
  );
}

function retainedByOldAudit(
  signatures: ReadonlySet<string>,
  f: ReconciliationFinding,
  key: string,
) {
  if (signatures.has(key)) return true;
  // Earlier workers did not inspect individual payouts before SETTLING.
  // An immutable payout cannot become unmatched again after a permanent
  // binding. Its presence today proves the gap was never repaired.
  if (isSettlementWatchFinding(f)) {
    if (f.detail?.startsWith('settlement:payout:')) return true;
    if (
      signatures.has('retired') &&
      (f.detail === 'settlement:supply' ||
        f.detail === 'settlement:principal' ||
        f.detail === 'settlement:remaining')
    )
      return true;
    return signatures.has('settlement');
  }
  if (f.code === 'market_maker_recall') return signatures.has('recall');
  // A pre-0124 worker identified the holder only. Accept that evidence solely
  // for continuity through a rollback. New identities always include outcome.
  if (f.code === 'retired_position' && f.detail) {
    const holder = f.detail.replace(/:(YES|NO)$/, '');
    return signatures.has(assetKey(f.code, holder, makerWatchDelta(f)));
  }
  return false;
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
    const { rows } = await reader.execute<LegacyAudit>(sql`
      SELECT DISTINCT findings, facts->>'status' AS status,
        facts->>'yesQty' AS "yesQty", facts->>'noQty' AS "noQty"
      FROM reconciliation_results
      WHERE target_key='market:'||${marketId}::text AND id>${boundary}::bigint`);
    // Scope the exception for inconclusive rollback evidence to the
    // holder and outcome of a permanent claim.
    const recorded = new Set<string>();
    if (rows.length && assets.some((f) => f.code === 'retired_position')) {
      const records = await reader.execute<{ detail: string }>(sql`
        SELECT user_id||':'||outcome::text AS detail FROM position_settlements
        WHERE market_id=${marketId}`);
      for (const record of records.rows) recorded.add(record.detail);
    }
    for (const row of rows) {
      const retained = oldSignatures(marketId, row.findings, row.status);
      for (const asset of assets) {
        const key = watchSignature(asset);
        if (!excludesRetiredQuantity(row, asset)) {
          if (
            asset.code === 'retired_position' &&
            retained.has('unchecked_retirement') &&
            recorded.has(asset.detail ?? '')
          )
            continue;
          if (retainedByOldAudit(retained, asset, key)) continue;
        }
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
