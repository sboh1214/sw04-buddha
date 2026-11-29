import {
  type MarketStatus,
  PRICE_ALERT_MARKET_STATUSES,
  type PriceAlertRule,
  priceAlertNotAllowedDetailsSchema,
} from '@buddha/shared';
import { copy } from '@/copy';
import { type WatchState, isApiError, isForAnotherAccount } from './api';

/**
 * 관심 시장 (#89, ADR-0064): the decisions of the detail's watch button and of MY's list, kept out
 * of the components so the node test runner can reach them (the rule `use-admin-markets.ts`
 * states). The owner's part (ADR-0061 decision 3): the button is on the detail only, a signed-out
 * press goes to the login page and back to the same market with nothing registered (the visitor
 * presses again), and nobody but the member sees the state — so nothing of it is in the server's
 * HTML.
 */

/** What a press of the button does. */
export type WatchPress = 'login' | 'watch' | 'unwatch' | 'wait';

/** What the button draws: a placeholder of its size, or the toggle with its state and its press. */
export type WatchButtonView =
  | { kind: 'placeholder' }
  | { kind: 'hidden' }
  | { kind: 'toggle'; pressed: boolean; press: WatchPress };

export interface WatchButtonInput {
  /**
   * better-auth has not said who is signed in yet. Always true on the server and through
   * hydration (`useSession`), which is what keeps the detail's HTML the same for every visitor.
   */
  sessionPending: boolean;
  signedIn: boolean;
  /**
   * Signed in, and `GET /me` failed without ever answering: the account the screen shows — whose
   * state the toggle would draw, and whose a press would name — is unknown (ADR-0091).
   */
  profileFailed: boolean;
  /**
   * The caller's state (`GET /me/watchlist/:id`) as `useQuery` reports it, under the account the
   * screen shows (`watchStateKey`) — never read before `GET /me` answered. `isFetched`: a read
   * has answered — with the state or with a failure — since the entry was made; a session
   * change (SessionCacheGuard's `resetQueries`), or `['me']` turning to another account, makes a
   * new entry. `data` is `undefined` before the state is known and after its read failed.
   */
  state: { isFetched: boolean; data: WatchState | undefined };
  /** A press of this button is on the wire. */
  saving: boolean;
}

/**
 * The button's rung.
 *
 * - Until the session is known it is a placeholder: no state is drawn that the session could
 *   contradict, on the server or in the first client render.
 * - Signed out, it is the toggle, not pressed, and a press goes to the login page. Nothing is
 *   remembered for after the login (the owner: the visitor presses again).
 * - Signed in, the state is read for the account the screen shows (ADR-0091), so nothing is drawn
 *   while `GET /me` failed without answering — whose state it would be is unknown, the rule of a
 *   failed read below — and a placeholder while it is read.
 * - Signed in, a placeholder until the state's first read answers, then the toggle — and the
 *   toggle from then on: a later read is never a reason to take it away. TanStack puts an entry
 *   with no data back to `pending` whenever it is read again (a refocus, the read after a press),
 *   so `isPending` would swap the toggle for the placeholder while it holds the keyboard focus
 *   and drop the focus with it; `isFetched` stays true through those reads.
 * - A read that FAILED before any read succeeded leaves the state unknown, and the button is not
 *   drawn at all until a read succeeds (owner decision 2026-10-16, ADR-0064): a toggle drawn
 *   unpressed would tell a member who came to unwatch that the market is not watched. TanStack
 *   reads the entry again on a refocus or a reconnect, and the first answer brings the toggle.
 *   A refetch that fails AFTER a success keeps the data it had (TanStack keeps `data` on a
 *   failed refetch), so a toggle on screen is never taken away by a later failure.
 * - While a press is on the wire the toggle shows where it is going (the optimistic state) and a
 *   second press waits: two writes in flight could land in either order and leave the screen and
 *   the server disagreeing.
 */
export function watchButtonView(input: WatchButtonInput): WatchButtonView {
  if (input.sessionPending) return { kind: 'placeholder' };
  if (!input.signedIn) return { kind: 'toggle', pressed: false, press: 'login' };
  if (input.profileFailed) return { kind: 'hidden' };
  if (!input.state.isFetched) return { kind: 'placeholder' };
  if (input.state.data === undefined) return { kind: 'hidden' };
  const pressed = input.state.data.watched;
  if (input.saving) return { kind: 'toggle', pressed, press: 'wait' };
  return { kind: 'toggle', pressed, press: pressed ? 'unwatch' : 'watch' };
}

/** What a press asks for: the login page, or the state to send (`PUT /me/watchlist/:id`). */
export type WatchPressAction = { kind: 'login' } | { kind: 'put'; watched: boolean };

/**
 * What a press of the toggle does, from its `press`; `null` sends nothing. The component only
 * dispatches it, so the rule that a press while one is on the wire sends nothing is reachable
 * here: were `wait` read as "not `watch`", the second click of a double-click on 관심 등록 would
 * send an unwatch behind the watch.
 */
export function watchPressAction(press: WatchPress): WatchPressAction | null {
  switch (press) {
    case 'wait':
      return null;
    case 'login':
      return { kind: 'login' };
    case 'watch':
      return { kind: 'put', watched: true };
    case 'unwatch':
      return { kind: 'put', watched: false };
  }
}

/**
 * The toast of a press that failed. The optimistic state has been rolled back by then
 * (`updateWatchOptions`), so it says which change did not happen. A refusal as another account
 * (the cookie is somebody else's now, A-PG-24) says that instead, as the verification and the time
 * zone do; the hook has asked for the session again, and SessionCacheGuard puts the real account
 * on screen.
 */
export function watchFailureMessage(error: unknown, watched: boolean): string {
  if (isForAnotherAccount(error)) return copy.sessionChanged;
  return watched ? copy.watchAddFailed : copy.watchRemoveFailed;
}

/**
 * What MY's 관심 시장 body draws from the pages it has (`WatchlistBody`): every row of the tab with
 * its 더 보기 while there is a next page — no cap (ADR-0061 decision 3), so the button is the only
 * way to a member's later watches — or, for the `/my` preview (`limit`, MY_PREVIEW_ROWS), the
 * newest `limit` rows and no 더 보기: the preview's way to the rest is its 전체 보기 to the tab
 * (ADR-0054 decision 2), and the summary must not grow into the tab.
 */
export function watchlistRows<Row>(
  pages: readonly { items: readonly Row[] }[] | undefined,
  hasNextPage: boolean,
  limit: number | undefined,
): { rows: Row[]; more: boolean } {
  const rows = (pages ?? []).flatMap((page) => page.items).slice(0, limit);
  return { rows, more: limit === undefined && hasNextPage };
}

// ---- 가격 변동 알림 (#146, ADR-0183; 146-2·146-8·146-9·146-12·146-16) ----------------------------

/**
 * What a press of the 가격 변동 알림 switch does: turn it on, turn it off, or nothing while a write is
 * on the wire (`wait`, as the watch button's).
 */
export type PriceAlertPress = 'on' | 'off' | 'wait';

/**
 * What the switch's place draws (146-8, 146-16, ADR-0183 I-12):
 * - `hidden`: nothing — signed out, the account or its watch state not known, the market not
 *   watched, or past 146-8's 마감;
 * - `preparing`: '가격 변동 알림은 준비 중입니다.' in the switch's place — the two release settings
 *   are not both '승인됨' (no rule, 146-4), so no switch is offered (146-16);
 * - `switch`: the switch, `checked` as the watch's flag, with the rule in force under it (146-9).
 */
export type PriceAlertView =
  | { kind: 'hidden' }
  | { kind: 'preparing' }
  | { kind: 'switch'; checked: boolean; press: PriceAlertPress; rule: PriceAlertRule };

/** What the switch's place is drawn from: the detail's state, or MY's row and its page's rule. */
export interface PriceAlertViewInput {
  /** Anybody is signed in (better-auth). False while the session is pending, too. */
  signedIn: boolean;
  /** Signed in, and `GET /me` failed without ever answering (as `WatchButtonInput`'s). */
  profileFailed: boolean;
  /**
   * What is known of the watch: the detail's `WatchState` (`GET /me/watchlist/:id`, undefined
   * before its read answered and after a first read failed), or MY's row (`priceAlert`, watched by
   * being listed) with its page's rule.
   */
  watch: Pick<WatchState, 'watched' | 'priceAlert' | 'priceAlertRule'> | undefined;
  /** The market's status, the live row's. */
  status: MarketStatus;
  /** `close_at` has come by the screen's clock (`useInstantReached`) — 146-8's 마감 before the worker. */
  closeReached: boolean;
  /** A watch press or a switch press of this market is on the wire. */
  saving: boolean;
}

/**
 * The switch's rung (146-8, 146-12, 146-16; ADR-0183 I-12, I-14).
 *
 * - Nothing until it is known whose watch it is and that the market is watched: signed out, `GET
 *   /me` failed, the state not read yet or its read failed (the watch button's own rule — a switch
 *   drawn off would tell a member who turned it on that it is off), or not watched.
 * - Nothing past 146-8's 마감: a status not of PRICE_ALERT_MARKET_STATUSES (from 거래 마감 on), or
 *   an open or paused market whose `close_at` has come before the worker's transition — the order
 *   intake's own reading of 마감, which the API's refusal (`market_ended`) follows. The stored flag
 *   stays, unused.
 * - Before both release settings are '승인됨' (no rule): the '준비 중' line, never the switch
 *   (146-16) — the flag a member left on is kept and draws again once a rule is approved.
 * - Otherwise the switch, its flag as read, and a second press while a write is on the wire waits
 *   (`wait`): two writes could land in either order and leave the switch and the server
 *   disagreeing. A watch press waits it too — an unwatch in flight ends the switch.
 */
export function priceAlertView(input: PriceAlertViewInput): PriceAlertView {
  if (!input.signedIn || input.profileFailed) return { kind: 'hidden' };
  const watch = input.watch;
  if (watch === undefined || !watch.watched) return { kind: 'hidden' };
  const preClose = (PRICE_ALERT_MARKET_STATUSES as readonly MarketStatus[]).includes(input.status);
  if (!preClose || input.closeReached) return { kind: 'hidden' };
  if (watch.priceAlertRule === null) return { kind: 'preparing' };
  const checked = watch.priceAlert;
  return {
    kind: 'switch',
    checked,
    press: input.saving ? 'wait' : checked ? 'off' : 'on',
    rule: watch.priceAlertRule,
  };
}

/**
 * The state a press asks for (`PUT /me/watchlist/:id/price-alert`'s `enabled`), or `null` to send
 * nothing: a press while a write is on the wire (`wait`) — the switch is never `disabled`, which
 * would drop the keyboard focus it holds (ADR-0183 I-14), so the press is dropped instead.
 */
export function priceAlertPressAction(press: PriceAlertPress): { enabled: boolean } | null {
  switch (press) {
    case 'wait':
      return null;
    case 'on':
      return { enabled: true };
    case 'off':
      return { enabled: false };
  }
}

/**
 * `template` with each `{name}` of `values` put in, as written (a replacer function, so a market
 * title holding `$&` stays as it is). Here rather than trade-notifications' checked fill, which
 * would pull the order panel's modules into the watch button's (as notifications.ts says).
 */
function fill(template: string, values: Readonly<Record<string, string>>): string {
  return Object.entries(values).reduce(
    (text, [key, value]) => text.replaceAll(`{${key}}`, () => value),
    template,
  );
}

/** The rule line under the switch (146-9): the owner's sentence with the values in force. */
export function priceAlertRuleText(rule: PriceAlertRule): string {
  return fill(copy.priceAlertRule, {
    threshold: String(rule.thresholdPp),
    interval: String(rule.intervalHours),
  });
}

/**
 * The toast of a press that failed (ADR-0183 I-14 — a success has none: the switch is the answer).
 * In order: a refusal as another account says the session changed (the hook asked for it again,
 * as the watch button does); PRICE_ALERT_NOT_ALLOWED says why by its reason — the market is not
 * watched (an unwatch in another tab) or has reached its close; anything else, which change did
 * not happen.
 */
export function priceAlertFailureMessage(error: unknown, enabled: boolean): string {
  if (isForAnotherAccount(error)) return copy.sessionChanged;
  if (isApiError(error, 'PRICE_ALERT_NOT_ALLOWED')) {
    const details = priceAlertNotAllowedDetailsSchema.safeParse(error.details);
    if (details.success) {
      return details.data.reason === 'not_watched'
        ? copy.priceAlertNotWatched
        : copy.priceAlertMarketEnded;
    }
  }
  return enabled ? copy.priceAlertOnFailed : copy.priceAlertOffFailed;
}

/** MY's screen-reader name of a card's switch (I-17): '<시장> 가격 변동 알림'. */
export function priceAlertToggleLabelFor(marketTitle: string): string {
  return fill(copy.priceAlertToggleFor, { market: marketTitle });
}
