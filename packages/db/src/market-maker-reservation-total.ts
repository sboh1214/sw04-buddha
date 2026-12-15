import { CONTRACT_TERMS, reservedPnl, worstLoss, type BookOrder } from '@buddha/shared';
import { and, eq, isNull, ne, not, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { isHumanAccountSql } from './account-types.js';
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
type Scope =
  | { kind: 'reservations'; excludeMarketId: string; ownerId: string }
  | { kind: 'budget'; excludeMarketId: string | undefined };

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
  const { complete, ...total } = await marketMakerLossAssessment(tx, excludeMarketId);
  return complete ? total : null;
}

// A broken market must not conceal a breach already established by the
// others. Partial amounts are lower bounds, never permission to add risk.
export function marketMakerLossAssessment(tx: Tx, excludeMarketId?: string) {
  return readLosses(tx, { kind: 'budget', excludeMarketId });
}

async function readLosses(tx: Tx, scope: Scope) {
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
  const needsBook = and(missing, not(realized))!;
  const yes = alias(positions, 'other_yes');
  const no = alias(positions, 'other_no');
  const capital = makerCapitalWhere(
    tx,
    sql`${missing} AND ${ledgerEntries.marketId} = ${funds.marketId}`,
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
      // Immutable ledger, including sales down to zero holdings and VOID.
      // A recall decreases the last Coin by exactly the increase in recovered.
      // Never infer a payout from the step marker alone. The common
      // reconciliation check validates principal, claims and ledger payouts;
      // even losing positions must have been retired, with all locks gone.
      invalidSettlement: sql<boolean>`CASE WHEN ${realized} THEN (
          public.reconciliation_correction_obligation(${funds.marketId}) IS DISTINCT FROM 0::bigint
          OR (${markets.status} = 'cancelled' AND ${markets.resolvedResult} IS NOT NULL)
          OR EXISTS (SELECT 1 FROM positions p WHERE p.market_id=${funds.marketId}
            AND (p.qty <> 0 OR p.locked_qty <> 0 OR p.cost_basis_coin <> 0
              OR (${markets.status} <> 'cancelled' AND NOT p.settled)))
          OR EXISTS (SELECT 1 FROM orders o WHERE o.market_id=${funds.marketId}
            AND o.status IN ('open','partially_filled'))
          OR EXISTS (SELECT 1 FROM ledger_accounts a LEFT JOIN balances b ON b.account_id=a.id
            WHERE a.market_id=${funds.marketId} AND a.kind IN ('market_collateral','market_maker_funds')
            AND (b.account_id IS NULL OR b.locked_coin<>0
              OR (a.kind='market_collateral' AND (b.available_coin<>0 OR b.ledger_coin<>0))))
        ) ELSE false END`,
      realizedLoss: sql<string | null>`CASE WHEN ${realized} THEN greatest(0::numeric,
        coalesce(${capital.invested}::numeric, 0) - coalesce(${capital.recovered}::numeric, 0)
        - public.ledger_account_last_after(${funds.id}))::text END`,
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
    .leftJoin(cached, and(not(realized), eq(cached.marketId, funds.marketId)))
    .leftJoin(balances, and(needsBook, eq(balances.accountId, funds.id)))
    .leftJoin(
      yes,
      and(
        needsBook,
        eq(yes.marketId, funds.marketId),
        eq(yes.userId, funds.ownerId),
        eq(yes.outcome, 'YES'),
      ),
    )
    .leftJoin(
      no,
      and(
        needsBook,
        eq(no.marketId, funds.marketId),
        eq(no.userId, funds.ownerId),
        eq(no.outcome, 'NO'),
      ),
    )
    .leftJoinLateral(capital, sql`true`)
    .where(
      and(
        eq(funds.kind, 'market_maker_funds'),
        scope.excludeMarketId === undefined ? undefined : ne(funds.marketId, scope.excludeMarketId),
        scope.kind === 'reservations' ? isNull(marketMakerRecalls.marketId) : undefined,
      ),
    );

  const total = { realized: 0n, reserved: 0n, complete: true };
  for (const row of rows) {
    const ownerId = row.funds.ownerId;
    if (
      row.marketId === null ||
      ownerId === null ||
      row.invalidSettlement ||
      (scope.kind === 'reservations' && scope.ownerId !== ownerId)
    ) {
      total.complete = false;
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
    total.reserved += worstLoss(reservedPnl(book, assets.liveOrders, CONTRACT_TERMS));
  }
  return total;
}
