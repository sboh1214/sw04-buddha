import { desc, sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  check,
  index,
  pgTable,
  primaryKey,
  text,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { user } from './auth.js';
import { createdAt, timestampTz } from './columns.js';
import { markets } from './markets.js';

/**
 * 관심 시장 (#89, ADR-0064): the markets an account watches NOW, one row per (account, market).
 * A watch inserts the row and an unwatch deletes it, each together with its `market_watch_events`
 * row in one transaction (WatchlistService); a repeated watch or an unwatch of nothing changes
 * neither table. Private to the account (#37): no public route reads either table, and nothing
 * counts a market's watchers in public (PRIVATE_DATA `watchlist`).
 *
 * The account FK is CASCADE like `profiles` and `phone_verifications`: a watch is a preference of
 * the account and nothing references it. The market FK is RESTRICT like every other reference to
 * a market (markets are never deleted). Only a public market can be watched; one that goes back to
 * DRAFT from SCHEDULED (#78's 되돌리기) keeps its rows, its switches included.
 *
 * buddha_app keeps SELECT, INSERT and DELETE, and UPDATE of `price_alert` only (migration 0085, as
 * 0079 did for the inbox's `categories_off`): no app write moves a watch's account, market or
 * `watched_at`. The switch's UPDATE changes no key column, so its foreign keys take no lock on the
 * market row (an insert's takes it FOR KEY SHARE) and it never waits on an event holding the market
 * FOR UPDATE; the readers under the market lock (#54's `marketAudience`, #146's
 * `priceAlertAudience`) take no row lock, so nothing waits on it either (ADR-0183 I-18).
 */
export const marketWatches = pgTable(
  'market_watches',
  {
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    marketId: uuid()
      .notNull()
      .references(() => markets.id, { onDelete: 'restrict' }),
    /**
     * When this watch began: the database clock of the watching transaction, the same `now()`
     * its event row carries. A watch ended and begun again is a new row with a new instant, so
     * MY's 최근 등록 순 (ADR-0061 decision 3) puts it first again.
     */
    watchedAt: timestampTz().defaultNow().notNull(),
    /**
     * 가격 변동 알림 (#146, ADR-0183; 146-2·146-8·146-12): this watched market's switch, off on every
     * new watch. A watch is a row: an unwatch deletes it, a re-watch inserts a new one (off again),
     * and the account closure deletes every one. Kept but unused once the market has reached its
     * close (146-8: hidden). Written only by `setPriceAlert` (@buddha/db price-alert-switch.ts —
     * buddha_app may UPDATE this column only, migration 0085); read without a lock by the producer
     * under the market lock (price-notifications.ts `priceAlertAudience`).
     */
    priceAlert: boolean().notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.marketId] }),
    /**
     * `GET /me/watchlist`: one account's watches, newest first, with the row-comparison cursor
     * (`keysetPredicate` over `(watched_at, market_id)`, common/keyset.ts).
     */
    index('market_watches_user_id_watched_at_market_id_idx').on(
      t.userId,
      desc(t.watchedAt),
      desc(t.marketId),
    ),
    /** Who watches a market now: the alerts of #54 read it by market (the PK leads by account). */
    index('market_watches_market_id_idx').on(t.marketId),
    /** #146: who turned a market's price alert on, read by market under its lock (index-only). */
    index('market_watches_price_alert_market_id_user_id_idx')
      .on(t.marketId, t.userId)
      .where(sql`${t.priceAlert}`),
  ],
);

/**
 * The history behind `market_watches` (#95: the owner keeps 등록·해제 as events; the list shows
 * only current watches). Append-only like `ledger_entries` and `payment_events`: buddha_app holds
 * INSERT/SELECT only (migration 0023). `action`: WATCH_EVENT_ACTIONS in @buddha/shared, held to
 * that list by a CHECK as well, since a row written wrong could never be corrected.
 *
 * Both FKs are RESTRICT like every append-only record's (`ledger_entries`, `admin_actions`,
 * `payment_events`): a row is never removed, so neither its account nor its market can be. No
 * account can be deleted today (better-auth's `deleteUser` is off, and the ledger already stops
 * it); whatever brings deletion decides what this history becomes.
 *
 * `id` is drawn when the event is inserted, not when it commits. It is in commit order only
 * within one (account, market) pair, whose writes the `market_watches` primary key queues one
 * behind the other. Nothing orders two accounts' writes on one market, or one account's on two
 * markets: event 10 can commit after event 11, and a reader between the two sees 11 without 10.
 * So a reader that pages by market or by account must not take the last `id` it saw as a
 * high-water mark (`id > lastSeen`) — it would skip 10 for good — unless the writes take a lock
 * that orders them first, as the ledger does with the balance row.
 *
 * 관심 등록 후 재방문 (#151, ADR-0170; owner answer 151-1) starts from a pair's first `watch`
 * ever — its lowest `id`, which is commit order within the pair — and never reads `unwatch`
 * (151-1 "그 사이에 해제해도 센다"). Its reader takes every `watch` row in one sequential pass (the
 * first watch is chosen before any week range), not through the two indexes below, and shows
 * service-wide weekly counts only: no screen lists an account's watches or a market's (ADR-0064
 * 결과 3).
 */
export const marketWatchEvents = pgTable(
  'market_watch_events',
  {
    id: bigserial({ mode: 'number' }).primaryKey(),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    marketId: uuid()
      .notNull()
      .references(() => markets.id, { onDelete: 'restrict' }),
    action: varchar({ length: 16 }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    check('market_watch_events_action_check', sql`${t.action} IN ('watch', 'unwatch')`),
    /** One market's watch history in `id` order (not commit order, above): #151 reads by market. */
    index('market_watch_events_market_id_id_idx').on(t.marketId, t.id),
    /** One account's history in `id` order (#151's 관심 등록 후 재방문 starts from a watch). */
    index('market_watch_events_user_id_id_idx').on(t.userId, t.id),
  ],
);
