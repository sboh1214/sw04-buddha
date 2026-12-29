import { MarketRankingCursors } from '../markets/market-ranking-cursor.js';
import { Inject, Injectable } from '@nestjs/common';
import { readPriceAlertRule, readWatchSwitch, schema, setPriceAlert, type Db } from '@buddha/db';
import {
  decodeKeyset,
  encodeKeyset,
  type PriceAlertNotAllowedDetails,
  type PriceAlertRule,
  type ReleaseSettingsRegistry,
  type WatchState,
  type WatchStates,
  type WatchlistItem,
  type WatchlistQuery,
} from '@buddha/shared';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { AppError } from '../common/errors/app-error.js';
import { closedAccountRefusal } from '../common/errors/closed-account.js';
import { keysetPredicate } from '../common/keyset.js';
import { DB } from '../infra/db/db.provider.js';
import {
  NO_ORDER_FIELDS,
  marketOrder,
  type MarketOrder,
  type MarketOrderRow,
} from '../markets/market-order.js';
import {
  inCategory,
  isPublicMarket,
  marketWithCategory,
  toMarketSummary,
  withCardAsks,
} from '../markets/market.service.js';
import { RELEASE_SETTINGS_REGISTRY } from '../release-settings/release-settings.registry.js';
import { type Page } from '../wallet/wallet.service.js';

/** A watchlist row: the market and its order fields, and when the caller watched it. */
type WatchRow = MarketOrderRow & { watchedAt: Date };

/** A page of `GET /me/watchlist`: the rows, the cursor and the rule in force (#146, its meta). */
export interface WatchlistPage extends Page<WatchlistItem> {
  priceAlertRule: PriceAlertRule | null;
}

/** The 409 of turning a market's 가격 변동 알림 on (#146, ADR-0183): nothing written. */
export function priceAlertNotAllowed(details: PriceAlertNotAllowedDetails): AppError {
  const messages = {
    not_watched: 'The market is not on the watchlist',
    market_ended: 'The market has reached its close',
  } as const satisfies Record<PriceAlertNotAllowedDetails['reason'], string>;
  return new AppError('PRICE_ALERT_NOT_ALLOWED', { message: messages[details.reason], details });
}

/**
 * 최근 관심 등록 순: `(watched_at DESC, market_id DESC)`, which only a watchlist has, in the shape
 * of the market orders so one query serves all four. Reads nothing beside the row.
 */
function watchedOrder(cursor: string | undefined): MarketOrder<WatchRow> {
  const { marketWatches } = schema;
  const keyset = decodeKeyset(cursor, 'uuid');
  return {
    lateral: undefined,
    fields: NO_ORDER_FIELDS,
    after: keyset
      ? keysetPredicate(marketWatches.watchedAt, marketWatches.marketId, keyset, 'uuid')
      : undefined,
    orderBy: [desc(marketWatches.watchedAt), desc(marketWatches.marketId)],
    cursorOf: (row) => encodeKeyset({ createdAt: row.watchedAt, id: row.market.id }),
  };
}

/**
 * 관심 시장 (#89, ADR-0064): the caller's watches. Every read and write is the session account's
 * own — no method takes another account, and nothing here counts a market's watchers (#37).
 *
 * The current state is `market_watches` and its history `market_watch_events` (#95). A watch or
 * an unwatch that changes the state writes exactly one event in the same transaction, at the same
 * `now()`; one that changes nothing (a repeated watch, an unwatch of nothing) writes none. Two
 * requests racing for one (account, market) are ordered by the primary key: the second insert
 * waits for the first and then conflicts, the second delete waits and then finds nothing, so the
 * history never records a change the state did not make.
 *
 * A market no public route serves — an unknown id, or a DRAFT or REVIEW one — is NOT_FOUND on both
 * routes that name one market (the state read and the write), as on the public detail; every
 * public status is watchable, SCHEDULED, PAUSED and CANCELLED included (ADR-0093 decision 3).
 * A market can go back to DRAFT (SCHEDULED → DRAFT, #78's 되돌리기), so the list filters by the public
 * statuses too (`isPublicMarket`): the watch stays, off the list until the market is public again.
 *
 * 가격 변동 알림 (#146, ADR-0183; 146-2·146-8·146-12): each watch carries its switch
 * (`market_watches.price_alert`, off on every new watch), answered with the watch — every
 * `WatchState` and every list row — together with the rule in force (`priceAlertRule`: both
 * release settings '승인됨', 146-4, else null — the web's '준비 중' line, 146-16). The rule is read
 * once per request through @buddha/db's `readPriceAlertRule` with the injected registry, the
 * reading the producer applies inside `placeOrder`, so the rule shown is the rule applied. The
 * switch is written by `setPriceAlert` alone (@buddha/db price-alert-switch.ts): no event, no
 * history, no market lock (ADR-0183 I-18).
 */
@Injectable()
export class WatchlistService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly rankingCursors: MarketRankingCursors,
    @Inject(RELEASE_SETTINGS_REGISTRY) private readonly registry: ReleaseSettingsRegistry,
  ) {}

  /**
   * The caller's watched markets in the order asked for (ADR-0061 decision 3; ADR-0065):
   * `watched` (최근 관심 등록 순, the default — MY's order and the home view's first), keyset-
   * paginated over `(watched_at DESC, market_id DESC)` with the `<millis>_<uuid>` cursor every list
   * uses, or one of the public orders, from the same `marketOrder` as `GET /markets` so a watched
   * market sits where it sits on the home. Items are the `GET /markets` row, so the same card draws
   * them; an ended market stays with its status until the member unwatches it. The status filter
   * goes to `marketOrder` too: without one status (MY lists every status) 마감 임박 puts the
   * markets not closed yet first and the ended ones after them, most recently closed first, as the
   * search does (ADR-0066, owner decision 2026-10-16; #174). A cursor that does not decode for the
   * order serves the first page.
   *
   * Each row carries its watch's 가격 변동 알림 switch, and every page the rule in force (#146,
   * 146-12: MY turns the switch on and off under each card) — one statement more, the rule's.
   */
  async list(userId: string, query: WatchlistQuery): Promise<WatchlistPage> {
    const { markets, categories, marketWatches } = schema;
    const order: MarketOrder<WatchRow> =
      query.sort === 'watched'
        ? watchedOrder(query.cursor)
        : marketOrder(this.db, query.sort, query.cursor, query.status, this.rankingCursors.codec);
    let select = this.db
      .select({
        ...marketWithCategory,
        watchedAt: marketWatches.watchedAt,
        priceAlert: marketWatches.priceAlert,
        order: order.fields,
      })
      .from(marketWatches)
      .innerJoin(markets, eq(markets.id, marketWatches.marketId))
      .innerJoin(categories, eq(categories.id, markets.categoryId))
      .$dynamic();
    if (order.lateral) select = select.crossJoinLateral(order.lateral);
    const rows = await select
      .where(
        and(
          eq(marketWatches.userId, userId),
          isPublicMarket(),
          query.status ? eq(markets.status, query.status) : undefined,
          query.category ? inCategory(this.db, query.category) : undefined,
          order.after,
        ),
      )
      .orderBy(...order.orderBy)
      .limit(query.limit + 1);

    const hasMore = rows.length > query.limit;
    const kept = hasMore ? rows.slice(0, query.limit) : rows;
    const last = kept.at(-1);
    return {
      items: await withCardAsks(
        this.db,
        kept.map((row) => ({
          ...toMarketSummary(row.market, row.category),
          priceAlert: row.priceAlert,
        })),
      ),
      nextCursor: hasMore && last ? order.cursorOf(last) : null,
      priceAlertRule: await readPriceAlertRule(this.db, this.registry),
    };
  }

  /**
   * Card stars (#454). Filter by visibility and the session's account in one statement.
   * A formerly public market can still have a watch. Neither that row nor a private
   * market without a watch can be distinguished from an unknown ID.
   */
  async states(userId: string, ids: readonly string[]): Promise<WatchStates> {
    const { markets, marketWatches } = schema;
    const wanted = [...new Set(ids)];
    const rows = await this.db
      .select({ marketId: markets.id, watch: marketWatches.marketId })
      .from(markets)
      .leftJoin(
        marketWatches,
        and(eq(marketWatches.marketId, markets.id), eq(marketWatches.userId, userId)),
      )
      .where(and(inArray(markets.id, wanted), isPublicMarket()));
    const states = new Map(rows.map((row) => [row.marketId, row.watch !== null]));
    return {
      items: wanted.flatMap((marketId) => {
        const watched = states.get(marketId);
        return watched === undefined ? [] : [{ marketId, watched }];
      }),
    };
  }

  /**
   * Whether the caller watches one public market, the watch's 가격 변동 알림 switch and the rule in
   * force: one read of the market and the caller's row (`readWatchSwitch`), then the rule's.
   */
  async state(userId: string, marketId: string): Promise<WatchState> {
    const watch = await readWatchSwitch(this.db, userId, marketId);
    if (watch === null) throw marketNotFound();
    return { ...watch, priceAlertRule: await readPriceAlertRule(this.db, this.registry) };
  }

  /**
   * Sets the caller's watch of one public market and answers the state it is in now. Idempotent
   * both ways; only a change writes its event (`watch` or `unwatch`). Nothing else is touched:
   * no order, position, balance or market statistic (#89 AC). A watch of an account closed since
   * the request passed SessionGuard is refused by the database (`refuse_closed_account_rows`, #140)
   * and answered as the session that ended (`closedAccountRefusal`).
   *
   * The answer carries the watch's 가격 변동 알림 switch as it stands after the write (#146): off for
   * a new watch (the column's default, 146-2) and after an unwatch (the row is gone), and as stored
   * for a repeated watch, which keeps a switch that was on — read in the same transaction.
   */
  async set(userId: string, marketId: string, watched: boolean): Promise<WatchState> {
    const { markets, marketWatches, marketWatchEvents } = schema;
    const write = this.db.transaction(async (tx): Promise<WatchState> => {
      const [market] = await tx
        .select({ id: markets.id })
        .from(markets)
        .where(and(eq(markets.id, marketId), isPublicMarket()))
        .limit(1);
      if (!market) throw marketNotFound();

      const ownRow = and(eq(marketWatches.userId, userId), eq(marketWatches.marketId, marketId));
      const changed = watched
        ? await tx
            .insert(marketWatches)
            .values({ userId, marketId })
            .onConflictDoNothing()
            .returning({ priceAlert: marketWatches.priceAlert })
        : await tx
            .delete(marketWatches)
            .where(ownRow)
            .returning({ priceAlert: marketWatches.priceAlert });
      if (changed.length > 0) {
        await tx
          .insert(marketWatchEvents)
          .values({ userId, marketId, action: watched ? 'watch' : 'unwatch' });
      }
      // A repeated watch inserted nothing: its row's switch as stored. None back means an unwatch
      // committed in between, answered off (the switch went with the row).
      const kept =
        watched && changed.length === 0
          ? await tx
              .select({ priceAlert: marketWatches.priceAlert })
              .from(marketWatches)
              .where(ownRow)
              .limit(1)
          : changed;
      return {
        watched,
        priceAlert: watched ? (kept[0]?.priceAlert ?? false) : false,
        priceAlertRule: await readPriceAlertRule(tx, this.registry),
      };
    });
    return write.catch((error: unknown) => {
      throw closedAccountRefusal(error) ?? error;
    });
  }

  /**
   * 가격 변동 알림 (#146, ADR-0183; 146-2·146-8·146-12): turns the caller's switch of one watched
   * market on or off and answers the state it is in now, in one transaction (@buddha/db
   * `setPriceAlert`: the market where public, with the caller's row and the DB clock in one read,
   * then one UPDATE of `price_alert`). NOT_FOUND for a market no public route serves; turning ON
   * a market not watched or past its close — a status from 거래 마감 on, or an OPEN or PAUSED one
   * past its `close_at` before the worker's transition (ADR-0183 I-12) — is PRICE_ALERT_NOT_ALLOWED
   * with the reason, nothing written. Turning off is never refused (not watched: the off state,
   * nothing written). Turning on while the rule is not in force is accepted and stored: the switch
   * stays inert until both settings are '승인됨' (ADR-0183 I-11). Idempotent both ways; no event,
   * no history, no market lock.
   */
  async setPriceAlert(userId: string, marketId: string, enabled: boolean): Promise<WatchState> {
    return this.db.transaction(async (tx): Promise<WatchState> => {
      const result = await setPriceAlert(tx, { userId, marketId, enabled });
      switch (result.kind) {
        case 'not_found':
          throw marketNotFound();
        case 'refused':
          throw priceAlertNotAllowed({ reason: result.reason });
        case 'set':
          return {
            watched: result.watched,
            priceAlert: result.priceAlert,
            priceAlertRule: await readPriceAlertRule(tx, this.registry),
          };
      }
    });
  }
}

function marketNotFound(): AppError {
  return new AppError('NOT_FOUND', { message: 'Market not found' });
}
