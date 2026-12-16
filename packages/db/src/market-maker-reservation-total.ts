import { CONTRACT_TERMS, reservedPnl, resultPnl, worstLoss, type BookOrder } from '@buddha/shared';
import { and, eq, isNotNull, isNull, ne, not, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { isHumanAccountSql, marketMakerAccountId } from './account-types.js';
import type { Db } from './client.js';
import { makerCapitalWhere, marketMakerAssetsOf } from './market-maker-risk.js';
import {
  balances,
  ledgerAccounts,
  ledgerEntries,
  marketMakerRecalls,
  marketMakerReservations,
  markets,
  marketSettlementSteps,
  positions,
} from './schema/index.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type LossTotal = { realized: bigint; reserved: bigint };
type Replacement = { marketId: string; before: bigint };
type Scope =
  | { kind: 'reservations'; excludeMarketId?: string; ownerId: string | null }
  | { kind: 'budget'; replacing: Replacement | undefined };

/**
 * #414. The caller holds the local market and global growth locks. Use a
 * separate READ COMMITTED statement to see the preceding holder's commit.
 * Never lock another market. Missing cache rows (including legacy markets)
 * are valued from the same snapshot, independent of configuration or status.
 * An inconsistent book has no safe valuation, so it blocks growth.
 */
export async function otherReservedLoss(
  tx: Tx,
  marketId: string,
  ownerId: string,
): Promise<bigint | null> {
  const total = await readLosses(tx, { kind: 'reservations', excludeMarketId: marketId, ownerId });
  return total.complete ? total.reserved : null;
}

/** #428. The dashboard has no local replacement to exclude. Use the same
 * unrecalled accounts and cache fallback as quote admission (#414). */
export async function marketMakerReservationAssessment(tx: Tx) {
  return readLosses(tx, { kind: 'reservations', ownerId: await marketMakerAccountId(tx) });
}

/**
 * #415. Under the same growth lock, include every funded market, even after
 * recall. A cycle projecting its own new reservation replaces just that row.
 * Read both sides of the settlement boundary in ONE statement so a concurrent
 * payout cannot move a market between two snapshots, skipping or counting it twice.
 */
export async function marketMakerLossTotal(
  tx: Tx,
  excludeMarketId?: string,
): Promise<LossTotal | null> {
  const { complete, ...total } = await marketMakerLossAssessment(
    tx,
    excludeMarketId === undefined ? undefined : { marketId: excludeMarketId, before: 0n },
  );
  return complete ? total : null;
}

// A broken market must not conceal a breach already established by the
// others. Partial amounts are lower bounds, never permission to add risk.
export function marketMakerLossAssessment(tx: Tx, replacing?: Replacement) {
  return readLosses(tx, { kind: 'budget', replacing });
}

// The reservation cache omits the held-only amount. During the minute
// audit, reconstruct both totals together even on a cache hit. Never
// publish a partial sum as an observed peak.
export async function observedMakerLosses(tx: Tx) {
  const ownerId = await marketMakerAccountId(tx);
  // readLosses starts at the funds accounts. Check the other direction
  // against the same repeatable-read snapshot, using the maker's live-order
  // and position indexes, so missing accounts cannot erase exposure.
  if (ownerId !== null) {
    const orphan = await tx.execute(sql`
      SELECT 1 FROM (
        SELECT market_id FROM public.orders WHERE user_id = ${ownerId}
          AND status IN ('open', 'partially_filled')
        UNION ALL
        SELECT market_id FROM public.positions WHERE user_id = ${ownerId}
          AND (NOT settled OR locked_qty <> 0)
      ) exposure
      WHERE NOT EXISTS (
        SELECT 1 FROM public.ledger_accounts f WHERE f.kind = 'market_maker_funds'
          AND f.market_id = exposure.market_id AND f.owner_id = ${ownerId}
      ) LIMIT 1
    `);
    if (orphan.rows.length) return null;
  }
  const sample = { held: 0n };
  const result = await readLosses(tx, { kind: 'reservations', ownerId }, sample);
  return result.complete ? { held: sample.held, reserved: result.reserved } : null;
}

async function readLosses(tx: Tx, scope: Scope, sample?: { held: bigint }) {
  const funds = alias(ledgerAccounts, 'other_funds');
  const cached = marketMakerReservations;
  // A closed market still carries risk until the Coin step commits. #414
  // keeps its previous reservation-only treatment through terminal recall.
  const realized =
    scope.kind === 'budget'
      ? sql<boolean>`(${markets.status} IN ('settled', 'cancelled') OR
        (${markets.status} = 'settling' AND ${marketSettlementSteps.status} IS NOT DISTINCT FROM 'done'))`
      : sql<boolean>`false`;
  const missing = isNull(cached.marketId);
  const recalled = isNotNull(marketMakerRecalls.marketId);
  const replacing = scope.kind === 'budget' ? scope.replacing : undefined;
  // The caller already valued this book under its market lock. Keep the
  // funds row in the assessment to verify that valuation against the ledger.
  const needsCapital = and(missing, replacing && ne(funds.marketId, replacing.marketId))!;
  const needsBook = and(needsCapital, not(realized))!;
  // Limit each lookup to the owner's unique position key, and only for an
  // uncached live book. Do not join the historical positions into this scan.
  const holding = (outcome: 'YES' | 'NO') =>
    tx
      .select({
        outcome: positions.outcome,
        settled: positions.settled,
        qty: positions.qty,
        lockedQty: positions.lockedQty,
      })
      .from(positions)
      .where(
        and(
          needsBook,
          eq(positions.marketId, funds.marketId),
          eq(positions.userId, funds.ownerId),
          eq(positions.outcome, outcome),
        ),
      )
      .limit(1);
  const yes = holding('YES').as('other_yes');
  const no = holding('NO').as('other_no');
  const capital = makerCapitalWhere(
    tx,
    sql`${needsCapital} AND ${ledgerEntries.marketId} = ${funds.marketId}`,
  ).as('other_capital');

  // At most one row per market. The partial live-order index includes timed
  // orders until their locks are released. Keep balances and lifetime sums
  // out of JSON so numeric(38) and bigint retain their exact decimal values.
  const rows = await tx
    .select({
      marketId: funds.marketId,
      funds: { id: funds.id, ownerId: funds.ownerId },
      cached: cached.reservedWorstLossCoin,
      balance: {
        availableCoin: balances.availableCoin,
        lockedCoin: balances.lockedCoin,
        ledgerCoin: balances.ledgerCoin,
      },
      yes: { outcome: yes.outcome, settled: yes.settled, qty: yes.qty, lockedQty: yes.lockedQty },
      no: { outcome: no.outcome, settled: no.settled, qty: no.qty, lockedQty: no.lockedQty },
      invested: capital.invested,
      recovered: capital.recovered,
      // #415 and #466. Matching mutable columns alone cannot prove the
      // balance behind a budget decision or a permanent daily observation.
      // Subtract non-negative amounts to avoid overflow on a damaged book.
      invalidBalance:
        scope.kind === 'budget' || sample !== undefined
          ? sql<boolean>`(${balances.accountId} IS NULL
            OR ${balances.availableCoin} <> ${balances.ledgerCoin} - ${balances.lockedCoin}
            OR ${balances.ledgerCoin} <> public.ledger_account_last_after(${funds.id}))`
          : sql<boolean>`false`,
      // 0070 checks the complete settlement and zero remaining funds at both
      // recall insertion and COMMIT. Recheck the immutable receipt's identity
      // and current balances. Walk all claims only while awaiting recall.
      // CASE keeps that work out of the history path even if SQL reorders OR.
      invalidSettlement: sql<boolean>`CASE WHEN ${realized} THEN (
          ${balances.lockedCoin} <> 0
          OR (${markets.status} = 'cancelled') <> (${markets.resolvedResult} IS NULL)
          OR EXISTS (SELECT 1 FROM orders o WHERE o.market_id=${funds.marketId}
            AND o.status IN ('open','partially_filled'))
          OR EXISTS (SELECT 1 FROM ledger_accounts a LEFT JOIN balances b ON b.account_id=a.id
            WHERE a.market_id=${funds.marketId} AND a.kind='market_collateral'
            AND (b.account_id IS NULL OR b.locked_coin<>0 OR b.available_coin<>0 OR b.ledger_coin<>0
              OR public.ledger_account_last_after(a.id) IS DISTINCT FROM 0::bigint))
          OR CASE WHEN ${recalled} THEN (
            ${balances.ledgerCoin} <> 0 OR ${marketMakerRecalls.fundsAccountId} IS DISTINCT FROM ${funds.id}
            OR ${marketMakerRecalls.terminalStatus} IS DISTINCT FROM ${markets.status}::text
            OR ${marketMakerRecalls.statusEventId} IS DISTINCT FROM ${markets.statusEventId}
            OR ${marketMakerRecalls.judgementVersion} IS DISTINCT FROM ${markets.judgementVersion}
          ) ELSE (
            public.reconciliation_correction_obligation(${funds.marketId}) IS DISTINCT FROM 0::bigint
            OR EXISTS (SELECT 1 FROM positions p WHERE p.market_id=${funds.marketId}
              AND (p.qty <> 0 OR p.locked_qty <> 0 OR p.cost_basis_coin <> 0
                OR (${markets.status} <> 'cancelled' AND NOT p.settled)))
          ) END
        ) ELSE ${recalled} END`,
      // Capital includes corrections (0068 partial index). Use the ledger
      // amount verified above, including sales to zero holdings and VOID.
      realizedLoss: sql<string | null>`CASE WHEN ${realized} THEN greatest(0::numeric,
        coalesce(${capital.invested}::numeric, 0) - coalesce(${capital.recovered}::numeric, 0)
        - ${balances.ledgerCoin})::text END`,
      orders: sql<BookOrder[] | null>`CASE WHEN ${needsBook} THEN (
        SELECT json_agg(json_build_object(
          'id', o.id, 'owner', json_build_object('id', o.user_id, 'human', ${isHumanAccountSql(sql`o.user_id`)}),
          'outcome', o.outcome, 'side', o.side, 'priceCoin', o.protected_limit_price,
          'remainingQty', o.qty - o.filled_qty, 'arrival', o.arrival_seq
        ))
        FROM orders o
        WHERE o.market_id = ${funds.marketId} AND o.user_id = ${funds.ownerId}
          AND o.status IN ('open', 'partially_filled')
      ) END`,
    })
    .from(funds)
    .leftJoin(marketMakerRecalls, eq(marketMakerRecalls.marketId, funds.marketId))
    .leftJoin(markets, eq(markets.id, funds.marketId))
    .leftJoin(
      marketSettlementSteps,
      and(eq(marketSettlementSteps.marketId, markets.id), eq(marketSettlementSteps.step, 'coin')),
    )
    .leftJoin(cached, sample ? sql`false` : and(not(realized), eq(cached.marketId, funds.marketId)))
    .leftJoin(
      balances,
      and(scope.kind === 'reservations' ? missing : undefined, eq(balances.accountId, funds.id)),
    )
    .leftJoinLateral(yes, sql`true`)
    .leftJoinLateral(no, sql`true`)
    .leftJoinLateral(capital, sql`true`)
    .where(
      and(
        eq(funds.kind, 'market_maker_funds'),
        scope.kind === 'reservations' && scope.excludeMarketId !== undefined
          ? ne(funds.marketId, scope.excludeMarketId)
          : undefined,
        scope.kind === 'reservations' ? isNull(marketMakerRecalls.marketId) : undefined,
      ),
    );

  const total = { realized: 0n, reserved: 0n, complete: true };
  let replacementChecked = replacing === undefined;
  for (const row of rows) {
    const ownerId = row.funds.ownerId;
    if (
      row.marketId === null ||
      ownerId === null ||
      row.invalidBalance ||
      row.invalidSettlement ||
      (scope.kind === 'reservations' && scope.ownerId !== ownerId)
    ) {
      total.complete = false;
      continue;
    }
    if (replacing && row.marketId === replacing.marketId) {
      total.reserved += replacing.before;
      replacementChecked = true;
      continue;
    }
    if (row.realizedLoss !== null) {
      total.realized += BigInt(row.realizedLoss);
      continue;
    }
    if (row.cached !== null) {
      total.reserved += row.cached;
      continue;
    }
    const assets = await marketMakerAssetsOf({
      marketId: row.marketId,
      ownerId,
      funds: row.funds,
      book: row.orders ?? [],
      holdings: () => [row.yes, row.no].filter((holding) => holding !== null),
      balance: () => row.balance ?? undefined,
    });
    if (assets.kind !== 'ready') {
      total.complete = false;
      continue;
    }
    const book = assets.book({ invested: row.invested ?? '0', recovered: row.recovered ?? '0' });
    if (sample) sample.held += worstLoss(resultPnl(book, CONTRACT_TERMS));
    total.reserved += worstLoss(reservedPnl(book, assets.liveOrders, CONTRACT_TERMS));
  }
  if (!replacementChecked) total.complete = false;
  return total;
}
