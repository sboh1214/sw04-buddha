import {
  MARKET_PRICE_MOVED_NOTIFICATION,
  PRICE_ALERT_SETTINGS,
  priceAlertRule,
  type MarketPriceMovedParams,
  type PriceAlertRule,
  type ReleaseSettingsRegistry,
} from '@buddha/shared';
import { sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { dayBefore, marketPriceAt } from './market-stats.js';
import type { NotificationInput } from './notifications.js';
import { fillEventKey } from './order-notifications.js';
import { getReleaseSettings } from './release-settings.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Anything that reads: a transaction handle or the pooled `Db`. */
type Reader = Db | Tx;

/*
 * 관심 시장 가격 변동 알림 (#146, ADR-0183; N05 §4 가격 변동, owner answers 146-1…146-16): who is
 * told that a watched market's 시장가격 moved, and the inputs that tell them. Built inside
 * `placeOrder` (orders.ts, step 10) for both fill paths — F1 a member's intake (the API's
 * `OrderService.place`) and F2 the bot's cycle (`runMarketMakerCycle`) — and appended to the
 * intake's `notifications`, which each passes unfiltered to its ONE `createNotifications` call
 * (ADR-0157 결정 4): neither caller changes. Reads take no lock and the builders are pure, as
 * market-notifications.ts' (ADR-0157 결정 1의 2: never a profile, an inbox or a watch locked under
 * the market lock).
 *
 * Per intake whose fills changed the price (146-6: one fill is enough), the gates in order, each
 * later read made only once the earlier gates passed (`priceAlertInputs`):
 * 0. the price changed: the last fill's YES value differs from `markets.last_price` before the
 *    intake (ADR-0183 I-8 — a fill at the unchanged price tells nobody, so the requester left out
 *    of a price-changing intake is not told of that move at the next no-change fill);
 * 1. both release settings '승인됨' (146-4, `readPriceAlertRule`, one statement);
 * 2. the price 24 hours before the fill instant exists (146-3, `marketPriceAt(dayBefore(at))` —
 *    the badge's baseline at that instant, the opening 50% never a price);
 * 3. the change reaches the threshold either way (146-11, `priceMoveOf`);
 * 4. the audience (`priceAlertAudience`): the market's watchers with its switch on now, but the
 *    requester of THIS intake (146-7, 146-15 — the bot excludes nobody) and whoever was told of
 *    this market within the re-alert interval (146-10, counted from their own alert rows).
 * The write path's gate then skips the 운영 마켓메이커, a closed account and a closure in flight
 * (`no_inbox`) and a member with 가격 변동 off (`category_off`, 52-22: no row, no key, no interval
 * started), and a reprocessed fill is `duplicate` (one key per member and fill).
 *
 * Race-free because every writer of `market_price_moved` for a market holds its `lockMarket`
 * (only `placeOrder` builds them, price-notifications.test.ts pins it) and both fill paths run in
 * READ COMMITTED (pinned too): the previous intake's committed alerts and `last_price` are seen by
 * the statements taken after the lock, so two qualifying intakes at once tell each member once.
 */

/**
 * The rule in force (146-4, 146-9): both price-alert settings read in ONE statement (their
 * coupled reading, docs/SETTINGS.md '값 읽기'), then `priceAlertRule` — non-null only while both are
 * '승인됨'. The producer reads it inside each price-changing intake, and the member's answers
 * (`WatchState.priceAlertRule`, the watchlist meta) through the same helper, so the rule shown is
 * the rule applied. Throws when a stored value no longer fits its schema (the intake fails).
 * `registry` must hold both keys (the API passes its injected one, the worker RELEASE_SETTINGS).
 */
export async function readPriceAlertRule(
  executor: Reader,
  registry: ReleaseSettingsRegistry,
): Promise<PriceAlertRule | null> {
  const [threshold, interval] = await getReleaseSettings(executor, registry, [
    PRICE_ALERT_SETTINGS.thresholdPp,
    PRICE_ALERT_SETTINGS.intervalHours,
  ]);
  return priceAlertRule(threshold!, interval!);
}

/**
 * The change an intake tells (146-3, 146-11): `lastPrice − baseline`, a non-zero integer in
 * −98..98, when the baseline exists and the change is at least `thresholdPp` either way; null when
 * there was no fill 24 hours before (146-3 '24시간 전까지 체결이 없으면 알림도 없다') or the change
 * is below the threshold. A change of 0 is never told (the threshold is 1 or more), as the badge
 * hides 0. Pure.
 */
export function priceMoveOf(input: {
  readonly lastPrice: number;
  readonly baseline: number | null;
  readonly thresholdPp: number;
}): number | null {
  if (input.baseline === null) return null;
  const change = input.lastPrice - input.baseline;
  return change !== 0 && Math.abs(change) >= input.thresholdPp ? change : null;
}

export interface PriceAlertAudienceInput {
  readonly marketId: string;
  /** The market's slug: an alert's target, by which the member's earlier alerts are found. */
  readonly slug: string;
  /** The intake's fill instant: the interval is `(at − intervalHours, at]`. */
  readonly at: Date;
  readonly intervalHours: number;
  /** The person whose order request made the fills (146-7, 146-15); null for the bot (F2). */
  readonly requesterId: string | null;
}

/**
 * Who is told of this intake's move (146-2, 146-7, 146-10, 146-15): the market's watchers whose
 * switch is on NOW, but the requester of this intake, and but a member with a `market_price_moved`
 * of this market whose 발생 시각 is within the interval before `at` (an alert exactly
 * `intervalHours` old no longer counts) — the interval is per member and market (146-10), read
 * from the member's own rows, so a member cannot shorten it (no route deletes a notification) and
 * an unwatch, a re-watch or the switch turned off and on does not reset it. Sorted by byte order.
 * A holder who does not watch is not in it (N05 §4: 관심 시장에 대해); the 운영 마켓메이커 and a
 * closed account have no watch, and the write path's gate would skip them anyway. An admin and a
 * restricted member are in it like anyone (53-5, 53-6).
 *
 * ONE statement and NO row lock, reading neither profiles nor inboxes: the outer read takes the
 * partial index `market_watches_price_alert_market_id_user_id_idx`, the NOT EXISTS the inbox index
 * `notifications_user_id_occurred_at_id_idx` over at most 24 hours of one member's rows. A switch
 * write or an unwatch in flight neither waits on it nor makes it wait (a plain read; ADR-0183
 * I-18), so the set is the switches committed when it runs (statement-level, READ COMMITTED).
 */
export async function priceAlertAudience(
  tx: Tx,
  input: PriceAlertAudienceInput,
): Promise<string[]> {
  const { rows } = await tx.execute<{ user_id: string }>(sql`
    SELECT w.user_id
    FROM market_watches w
    WHERE w.market_id = ${input.marketId}
      AND w.price_alert
      AND (${input.requesterId}::text IS NULL OR w.user_id <> ${input.requesterId})
      AND NOT EXISTS (
        SELECT 1 FROM notifications n
        WHERE n.user_id = w.user_id
          AND n.occurred_at > ${input.at.toISOString()}::timestamptz
            - make_interval(hours => ${input.intervalHours})
          AND n.type = ${MARKET_PRICE_MOVED_NOTIFICATION.type}
          AND n.target ->> 'slug' = ${input.slug})
    ORDER BY w.user_id COLLATE "C"`);
  return rows.map((row) => row.user_id);
}

/** The market an alert names and leads to: its slug (the target) and its title at the intake. */
export interface PriceAlertMarket {
  readonly slug: string;
  readonly title: string;
}

/** The move an alert tells: the price after the intake, its 24-hour change and the fill's. */
export interface PriceAlertMove {
  /** The last fill's YES value (`markets.last_price` after the intake). */
  readonly lastPrice: number;
  /** `lastPrice` less the price 24 hours before `at` (`priceMoveOf`). */
  readonly change: number;
  /** The intake's fill instant: every fill's, and the alert's 발생 시각. */
  readonly at: Date;
  /** The last fill's id: the event key (`fill:<id>`), one alert per member and fill (53-4). */
  readonly lastFillId: number | string;
}

/**
 * `market_price_moved` (146-5): one input per member of `audience`, keyed by the intake's last fill
 * (`fill:<id>` — the same key as #134's `order_filled` of that fill, another type, so both are
 * delivered, 53-4), at the fill instant, leading to the market's detail (`market` target by its
 * slug) and naming the title as the intake read it. No merge: each alert is its own row, which the
 * interval is counted from. Pure: no SQL. An empty audience gives no input.
 */
export function priceMovedNotificationInputs(
  audience: readonly string[],
  market: PriceAlertMarket,
  move: PriceAlertMove,
): NotificationInput[] {
  const params: MarketPriceMovedParams = {
    marketTitle: market.title,
    lastPrice: move.lastPrice,
    change: move.change,
    lastFillAt: move.at.toISOString(),
  };
  return audience.map((userId) => ({
    userId,
    type: MARKET_PRICE_MOVED_NOTIFICATION.type,
    eventKey: fillEventKey(move.lastFillId),
    occurredAt: move.at,
    target: { kind: 'market', slug: market.slug },
    params,
  }));
}

/** What `placeOrder` knows of an intake that filled, under its locks. */
export interface PriceAlertIntake {
  readonly marketId: string;
  readonly slug: string;
  readonly title: string;
  /** `markets.last_price` read after `lockMarket`, before this intake's fills; null before any. */
  readonly priceBefore: number | null;
  /** The intake's last fill by (`created_at`, `id`) (`lastFillOf`): its id and instant. */
  readonly lastFill: { readonly id: number; readonly idText?: string; readonly createdAt: Date };
  /** The last fill's YES value: the price after the intake (`recordFillStats`' `lastPrice`). */
  readonly lastPrice: number;
  /** The incoming order's owner when a person (146-7); null for the bot, which excludes nobody. */
  readonly requesterId: string | null;
  /** The registry the settings are read through (`placeOrder`'s `options.registry`). */
  readonly registry: ReleaseSettingsRegistry;
}

/**
 * The price alerts of one intake that filled (146-2…146-12, 146-15): the gates of this module's
 * comment in order, returning `[]` at the first that fails, each later read made only once the
 * earlier gates passed — so an intake that left the price as it was reads nothing new, and while
 * the settings are not both '승인됨' no baseline or audience is read. Called by `placeOrder` alone
 * (price-notifications.test.ts pins it), under the market lock, after `recordFillStats`.
 */
export async function priceAlertInputs(
  tx: Tx,
  intake: PriceAlertIntake,
): Promise<NotificationInput[]> {
  // (0) ADR-0183 I-8: this intake left the price as it was — no move to tell (146-6, 146-7).
  if (intake.lastPrice === intake.priceBefore) return [];
  // (1) 146-4: both settings '승인됨', read once in one statement.
  const rule = await readPriceAlertRule(tx, intake.registry);
  if (rule === null) return [];
  // (2) 146-3: the badge's baseline at the fill instant — none means no alert (the market's first
  // 24 hours, or no fill until then; `priceBefore` null is stopped here too).
  const at = intake.lastFill.createdAt;
  const baseline = await marketPriceAt(tx, intake.marketId, dayBefore(at));
  // (3) 146-11: the same threshold up and down.
  const change = priceMoveOf({
    lastPrice: intake.lastPrice,
    baseline,
    thresholdPp: rule.thresholdPp,
  });
  if (change === null) return [];
  // (4) 146-7, 146-10, 146-15: the opted-in watchers now, but this intake's requester and those
  // told of this market within the interval.
  const audience = await priceAlertAudience(tx, {
    marketId: intake.marketId,
    slug: intake.slug,
    at,
    intervalHours: rule.intervalHours,
    requesterId: intake.requesterId,
  });
  return priceMovedNotificationInputs(
    audience,
    { slug: intake.slug, title: intake.title },
    {
      lastPrice: intake.lastPrice,
      change,
      at,
      lastFillId: intake.lastFill.idText ?? intake.lastFill.id,
    },
  );
}
