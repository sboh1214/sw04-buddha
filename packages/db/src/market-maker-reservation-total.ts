import { CONTRACT_TERMS, reservedPnl, worstLoss, type BookOrder } from '@buddha/shared';
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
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
  positions,
} from './schema/index.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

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
  const funds = alias(ledgerAccounts, 'other_funds');
  const cached = marketMakerReservations;
  const missing = isNull(cached.marketId);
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
      orders: sql<BookOrder[] | null>`CASE WHEN ${missing} THEN (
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
    .leftJoin(cached, eq(cached.marketId, funds.marketId))
    .leftJoin(balances, and(missing, eq(balances.accountId, funds.id)))
    .leftJoin(
      yes,
      and(
        missing,
        eq(yes.marketId, funds.marketId),
        eq(yes.userId, ownerId),
        eq(yes.outcome, 'YES'),
      ),
    )
    .leftJoin(
      no,
      and(missing, eq(no.marketId, funds.marketId), eq(no.userId, ownerId), eq(no.outcome, 'NO')),
    )
    .leftJoinLateral(capital, sql`true`)
    .where(
      and(
        eq(funds.kind, 'market_maker_funds'),
        ne(funds.marketId, marketId),
        isNull(marketMakerRecalls.marketId),
      ),
    );

  let total = 0n;
  for (const row of rows) {
    if (row.marketId === null || row.funds.ownerId !== ownerId) return null;
    if (row.cached !== null) {
      total += row.cached;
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
    if (assets.kind !== 'ready') return null;
    const book = assets.book({ invested: row.invested ?? '0', recovered: row.recovered ?? '0' });
    total += worstLoss(reservedPnl(book, assets.liveOrders, CONTRACT_TERMS));
  }
  return total;
}
