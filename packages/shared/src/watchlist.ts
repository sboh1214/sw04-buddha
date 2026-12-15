import * as z from 'zod';
import { pageMetaSchema } from './api/envelope.js';
import { cursorQuerySchema } from './api/pagination.js';
import { uuidSchema } from './api/uuid.js';
import { expectedAccountQuerySchema } from './expected-account.js';
import {
  MARKET_IDS_MAX,
  MARKET_SORTS,
  marketIdsSchema,
  marketCategoryFilterSchema,
  marketSummarySchema,
  publicMarketStatusSchema,
} from './market.js';
import { priceAlertRuleSchema } from './price-alerts.js';

/**
 * 관심 시장 (#89, ADR-0064): the markets an account keeps an eye on, from the detail page's
 * button, gathered in MY. Owner decisions (ADR-0061 decision 3): every public status may be
 * watched, an ended market stays until the member removes it, the list is newest watch first
 * and draws market cards, there is no cap, and nobody but the member sees a watchlist or how
 * many watch a market (#37) — so no public shape here or anywhere carries one (the `watchlist`
 * item of PRIVATE_DATA). Watching never touches an order, a position or a price. Each watch
 * carries its 가격 변동 알림 switch (#146, ADR-0183; 146-2, 146-12 — price-alerts.ts), private like
 * the watch itself: nobody sees who turned a market's on, or how many did.
 */

/**
 * What a `market_watch_events` row records (#95): a watch began or ended. One row per actual
 * change of the current state, written in the same transaction; a repeated watch or an unwatch
 * of nothing writes none.
 */
export const WATCH_EVENT_ACTIONS = ['watch', 'unwatch'] as const;
export type WatchEventAction = (typeof WATCH_EVENT_ACTIONS)[number];

/**
 * The orders of `GET /me/watchlist` (ADR-0061 decision 3, the #63 row; ADR-0065): `watched`
 * (최근 관심 등록 순, newest watch first), which only a watchlist has, and the public list's three
 * (`MARKET_SORTS`), ordered by the same rules. `watched` is the default: MY lists by it alone, and
 * the home's 관심 시장 view starts on it.
 */
export const WATCHLIST_SORTS = ['watched', ...MARKET_SORTS] as const;
export type WatchlistSort = (typeof WATCHLIST_SORTS)[number];
export const watchlistSortSchema = z.enum(WATCHLIST_SORTS);
export const DEFAULT_WATCHLIST_SORT = 'watched' satisfies WatchlistSort;

/**
 * `GET /me/watchlist` (no `.meta`: query DTO, expanded per field like `marketListQuerySchema`).
 * The two filters are the ones the home's 관심 시장 view (#63) combines with: a public status
 * (the home asks for `open`), and a category slug resolved like `GET /markets` (a top-level slug
 * includes its sub-categories). Both omitted lists every watched market whatever its status,
 * ended ones included, as MY does.
 */
export const watchlistQuerySchema = cursorQuerySchema.extend({
  status: publicMarketStatusSchema.optional(),
  category: marketCategoryFilterSchema.optional(),
  sort: watchlistSortSchema.default(DEFAULT_WATCHLIST_SORT),
});
export type WatchlistQuery = z.infer<typeof watchlistQuerySchema>;

/**
 * GET /me/watchlist/states (#454). The same bounded, repeated ids as GET /markets.
 * Bind the private result to the account still on screen after a cookie switch.
 */
export const watchStatesQuerySchema = expectedAccountQuerySchema.extend({ ids: marketIdsSchema });
export type WatchStatesQuery = z.infer<typeof watchStatesQuerySchema>;

/** Card stars only. One entry per public market in request order. The full
 * watch and price-alert state stays on the existing single-market route. */
export const watchStatesSchema = z
  .object({
    items: z.array(z.object({ marketId: uuidSchema, watched: z.boolean() })).max(MARKET_IDS_MAX),
  })
  .meta({ id: 'WatchStates' });
export type WatchStates = z.infer<typeof watchStatesSchema>;

/**
 * Whether the caller watches one market, and its 가격 변동 알림 (#146, ADR-0183): the answer of
 * `GET` and `PUT /me/watchlist/:marketId` and of `PUT /me/watchlist/:marketId/price-alert`. The
 * caller's own state only; there is no count of anybody's.
 * - `priceAlert`: the watch's switch (`market_watches.price_alert`, 146-2 — off on every new watch),
 *   false whenever `watched` is false;
 * - `priceAlertRule`: the rule in force (146-9 — threshold and interval, both '승인됨', 146-4), null
 *   otherwise; never a 설계 제안 or 시험값 value. Null is the '준비 중' line (146-16).
 */
export const watchStateSchema = z
  .object({
    watched: z.boolean(),
    priceAlert: z.boolean(),
    priceAlertRule: priceAlertRuleSchema.nullable(),
  })
  .meta({ id: 'WatchState' });
export type WatchState = z.infer<typeof watchStateSchema>;

/**
 * `PUT /me/watchlist/:marketId`: the state to set — `true` watches, `false` unwatches — and the
 * account the screen shows (`expectedAccountId`, as on the verification and time-zone bodies,
 * A-PG-24). The cookie decides whose watchlist is written, and a window still showing account A
 * after another one signed in as B would otherwise put the market on B's list while A's button
 * said it was A's. The server refuses the mismatch (403 FORBIDDEN naming the field) before it
 * writes. Both keys are required: a body that forgot `watched` is a 400, never a guess.
 */
export const updateWatchBodySchema = z
  .object({
    watched: z.boolean(),
    /** The signed-in user id the screen is showing (better-auth `user.id`, text). */
    expectedAccountId: z.string().min(1).max(255),
  })
  .meta({ id: 'UpdateWatchBody' });
export type UpdateWatchBody = z.infer<typeof updateWatchBodySchema>;

/**
 * `PUT /me/watchlist/:marketId/price-alert` (#146, ADR-0183; 146-2, 146-8, 146-12): turn one
 * watched market's 가격 변동 알림 on (`enabled` true) or off, and the account the screen shows (as
 * `UpdateWatchBody`). Both keys are required.
 */
export const updatePriceAlertBodySchema = z
  .object({
    enabled: z.boolean(),
    /** The signed-in user id the screen is showing (better-auth `user.id`, text). */
    expectedAccountId: z.string().min(1).max(255),
  })
  .meta({ id: 'UpdatePriceAlertBody' });
export type UpdatePriceAlertBody = z.infer<typeof updatePriceAlertBodySchema>;

/**
 * Why turning a market's 가격 변동 알림 ON is refused (PRICE_ALERT_NOT_ALLOWED, 409,
 * `details.reason`); turning it off never is:
 * - `not_watched`: the caller does not watch the market (the switch is the watch's, 146-2);
 * - `market_ended`: the market is past 146-8's 마감 — a status from 거래 마감 on, or an OPEN or
 *   PAUSED market whose `close_at` has passed before the worker's transition (ADR-0183 I-12,
 *   `canEnablePriceAlert`).
 */
export const PRICE_ALERT_REFUSALS = ['not_watched', 'market_ended'] as const;
export type PriceAlertRefusal = (typeof PRICE_ALERT_REFUSALS)[number];
export const priceAlertNotAllowedDetailsSchema = z.object({
  reason: z.enum(PRICE_ALERT_REFUSALS),
});
export type PriceAlertNotAllowedDetails = z.infer<typeof priceAlertNotAllowedDetailsSchema>;

/**
 * One row of `GET /me/watchlist` (#146): the `GET /markets` row the card draws, and the watch's
 * 가격 변동 알림 switch (146-12: MY 관심 시장 turns it on and off too).
 */
export const watchlistItemSchema = marketSummarySchema
  .extend({ priceAlert: z.boolean() })
  .meta({ id: 'WatchlistItem' });
export type WatchlistItem = z.infer<typeof watchlistItemSchema>;

/**
 * The meta of a `GET /me/watchlist` page (#146): the cursor, and the rule in force as
 * `WatchState.priceAlertRule` says it (146-9 — every page carries it, so MY reads it from its
 * first page).
 */
export const watchlistPageMetaSchema = pageMetaSchema
  .extend({ priceAlertRule: priceAlertRuleSchema.nullable() })
  .meta({ id: 'WatchlistPageMeta' });
export type WatchlistPageMeta = z.infer<typeof watchlistPageMetaSchema>;
