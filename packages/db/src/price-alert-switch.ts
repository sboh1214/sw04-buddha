import { canEnablePriceAlert, type PriceAlertRefusal } from '@buddha/shared';
import { and, eq, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { isPublicMarketStatusSql } from './public-market.js';
import { marketWatches, markets } from './schema/index.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Anything that reads: a transaction handle or the pooled `Db`. */
type Reader = Db | Tx;

/*
 * 가격 변동 알림 스위치 (#146, ADR-0183; 146-2·146-8·146-12): a watched market's switch,
 * `market_watches.price_alert`, as the member's own routes read and write it (the API's
 * WatchlistService adds the rule in force, `readPriceAlertRule`). One switch per watch row: off on
 * every new watch (the column's default), gone with an unwatch or the account closure (the row is
 * deleted), off again on a re-watch (a new row) — so neither needs code here. No history is kept
 * (`market_watch_events` records watch and unwatch only), no event and no market lock: the write
 * is one UPDATE of this column, the only one buddha_app may make on a watch (migration 0085), which
 * changes no key column and so never waits on the market row an event holds, nor makes the
 * price-alert reader under the market lock wait (it takes no row lock, ADR-0183 I-18).
 */

/** A watch's state without the rule: whether the account watches, and the watch's switch. */
export interface WatchSwitch {
  readonly watched: boolean;
  /** False whenever `watched` is false. */
  readonly priceAlert: boolean;
}

/**
 * The caller's watch of one public market and its switch, or null when no public market has the
 * id (unknown, DRAFT or REVIEW — the routes' NOT_FOUND). One read, no lock. A switch left on after
 * the market's close reads as stored (146-8: the place is hidden and nothing is told — the
 * producer never runs past the close, as no fill is made from `close_at` on).
 */
export async function readWatchSwitch(
  executor: Reader,
  userId: string,
  marketId: string,
): Promise<WatchSwitch | null> {
  const [row] = await executor
    .select({ watcher: marketWatches.userId, priceAlert: marketWatches.priceAlert })
    .from(markets)
    .leftJoin(
      marketWatches,
      and(eq(marketWatches.marketId, markets.id), eq(marketWatches.userId, userId)),
    )
    .where(and(eq(markets.id, marketId), isPublicMarketStatusSql(markets.status)))
    .limit(1);
  if (row === undefined) return null;
  return row.watcher === null
    ? { watched: false, priceAlert: false }
    : { watched: true, priceAlert: row.priceAlert ?? false };
}

/** What `setPriceAlert` did. */
export type SetPriceAlertResult =
  /** No public market has the id (unknown, DRAFT or REVIEW): nothing written (NOT_FOUND). */
  | { readonly kind: 'not_found' }
  /** Turning ON refused (PRICE_ALERT_NOT_ALLOWED, `details.reason`): nothing written. */
  | { readonly kind: 'refused'; readonly reason: PriceAlertRefusal }
  /** The switch as it stands now (turning off a market not watched writes nothing). */
  | ({ readonly kind: 'set' } & WatchSwitch);

/**
 * Turns the caller's switch of one watched market on or off (146-2, 146-8, 146-12), in the
 * caller's transaction, and answers the state it is in now:
 *
 * 1. the market, where public, with the caller's watch row and the DB clock in one read: none →
 *    `not_found`;
 * 2. no watch row: turning on is `refused` (`not_watched` — the switch is the watch's); turning off
 *    answers `{ watched: false, priceAlert: false }` and writes nothing (never refused);
 * 3. turning on a market past 146-8's 마감 — a status from 거래 마감 on, or an OPEN or PAUSED one
 *    whose `close_at` has come by the DB clock before the worker's transition — is `refused`
 *    (`market_ended`, `canEnablePriceAlert`, ADR-0183 I-12); turning off is allowed in every status;
 * 4. one UPDATE of the row's `price_alert`, RETURNING it; no row back (an unwatch committed in
 *    between) is answered as step 2.
 *
 * Turning on while the rule is not in force (a setting not '승인됨') is accepted and stored; the
 * switch stays inert until both are approved (ADR-0183 I-11). Idempotent both ways. No history, no
 * event, no market lock.
 */
export async function setPriceAlert(
  tx: Tx,
  input: { readonly userId: string; readonly marketId: string; readonly enabled: boolean },
): Promise<SetPriceAlertResult> {
  const { userId, marketId, enabled } = input;
  const [row] = await tx
    .select({
      status: markets.status,
      closeAt: markets.closeAt,
      watcher: marketWatches.userId,
      now: sql<Date>`date_trunc('milliseconds', clock_timestamp())`.mapWith(markets.closeAt),
    })
    .from(markets)
    .leftJoin(
      marketWatches,
      and(eq(marketWatches.marketId, markets.id), eq(marketWatches.userId, userId)),
    )
    .where(and(eq(markets.id, marketId), isPublicMarketStatusSql(markets.status)))
    .limit(1);
  if (row === undefined) return { kind: 'not_found' };
  const notWatched = (): SetPriceAlertResult =>
    enabled
      ? { kind: 'refused', reason: 'not_watched' }
      : { kind: 'set', watched: false, priceAlert: false };
  if (row.watcher === null) return notWatched();
  if (enabled && !canEnablePriceAlert({ status: row.status, closeAt: row.closeAt }, row.now)) {
    return { kind: 'refused', reason: 'market_ended' };
  }
  const [written] = await tx
    .update(marketWatches)
    .set({ priceAlert: enabled })
    .where(and(eq(marketWatches.userId, userId), eq(marketWatches.marketId, marketId)))
    .returning({ priceAlert: marketWatches.priceAlert });
  if (written === undefined) return notWatched();
  return { kind: 'set', watched: true, priceAlert: written.priceAlert };
}
