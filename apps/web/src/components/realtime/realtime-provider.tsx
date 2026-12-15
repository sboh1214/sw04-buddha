'use client';

import {
  REALTIME_EXCEPTION_EVENT,
  REALTIME_NAMESPACE,
  REALTIME_SUBSCRIBE_MAX,
  RESYNC_EVENT,
  type RealtimeEventType,
  type SubscribeBody,
  errorEnvelopeSchema,
  marketBookEventSchema,
  marketStatusEventSchema,
  marketTickEventSchema,
  marketTradeEventSchema,
  userBalanceEventSchema,
  userNotificationEventSchema,
  userPositionEventSchema,
} from '@buddha/shared';
import { type QueryKey, useQueryClient } from '@tanstack/react-query';
import {
  type ReactNode,
  type RefObject,
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { type Socket, io } from 'socket.io-client';
import { type SessionIdentity } from '@/components/auth/session-cache-guard';
import { refreshMyMarketDisputeOnStatus } from '@/hooks/use-disputes';
import { ME_QUERY_KEY, storeBalanceEvent } from '@/hooks/use-me';
import { BALANCE_HISTORY_KEYS, balanceHistoryRound } from '@/hooks/use-wallet';
import { listStatusOf } from '@/hooks/use-portfolio';
import { type Market, type Position } from '@/lib/api';
import { useSession } from '@/lib/use-session';
import {
  MARKETS_KEY,
  MARKET_BOOK_KEY,
  MARKET_FILLS_KEY,
  MARKET_KEY,
  ORDERS_KEY,
  POSITIONS_KEY,
  SELLABLE_KEY,
  SETTLEMENTS_KEY,
  TICKS_KEY,
  WATCHLIST_PAGES_KEY,
  marketBookKey,
  marketFillsKey,
  marketKey,
  marketSellableKey,
  sellableKey,
} from '@/lib/market-keys';
import {
  BALANCE_HISTORY_INVALIDATE_MS,
  BalanceOrder,
  MarketWindow,
  OWN_ORDERS_INVALIDATE_MS,
  ORDER_HISTORY_INVALIDATE_MS,
  type MarketPages,
  RoundWindow,
  SellableRotation,
  Throttle,
  TrailingGate,
  applyPositionEvent,
  applyStatus,
  applyTick,
  applyToPages,
  bookRestartsOwnOrders,
  bookRestartsSellable,
  afterHoldingFirstRead,
  chunkIds,
  forgetHoldingReads,
  holdingChunksToRead,
  holdingMarketsFirstReads,
  ownHistoryQuery,
  ownOrdersRefreshKeys,
  ownOrdersStatusKeys,
  ownSettlementKeys,
  positionReopensMarket,
  positionRestartsOrder,
  sameChunk,
  tickRestartsMarket,
  walletMissesMarket,
  wroteASettlement,
  wroteAnOrder,
} from '@/lib/market-live';
import {
  NOTIFICATIONS_KEY,
  NOTIFICATION_REFRESH_MS,
  notificationListKey,
  notificationUnreadKey,
} from '@/lib/notifications';
import { restartQueries, setResnapshotOwed } from '@/lib/query-client';
import { handleMarketStats } from '@/lib/market-stats-event';
import {
  HOME_THEMES_KEY,
  THEME_DETAIL_KEY,
  refreshThemeCountsOnStatus,
  refreshThemeResultsOnStatus,
} from '@/lib/themes';
import { refreshRelatedMarketsOnStatus } from '@/lib/related-markets';
import { applyLiveFill } from '@/lib/ticks';

/**
 * The tab's ONE Socket.IO connection (PLAN 8, 11.5): the room registry every screen drives
 * through `useMarketSocket`, and every cache write a realtime event causes.
 *
 * One socket for the whole tab rather than one per screen, because the `market:*` handlers are
 * pure cache writes keyed by `event.marketId` — registering them once is correct wherever the
 * market happens to be on screen — while `user:balance` and `user:position` have to be live on
 * every page, since the balance chip lives in Nav.
 *
 * Every write goes through the reducers in lib/market-live.ts and lib/ticks.ts, which the REST
 * answers are joined through as well (query-client.ts): one ordering rule for both deliveries,
 * so whichever arrives second is a no-op instead of a rollback. Nothing here restates a reducer.
 *
 * `market:tick` and `market:trade` come from the order intake after the COMMIT of an intake that
 * filled (#121, ADR-0116), beside its `user:` events (ADR-0112) and `market:book` (#179,
 * ADR-0114): one `market:trade` per fill (the public 최근 체결 row, anonymous) and one
 * `market:tick` with the market's figures after the intake (`ts` = the last fill's time).
 *
 * `market:book` (#179, ADR-0114) is a signal with no state: the public book changed, so its
 * `['market-book', id]` is asked again (`refreshBook`) — the detail's 호가창 reads that key (#122,
 * ADR-0138), and where no 호가창 is mounted the entry only goes stale (`refetchType: 'active'`),
 * so there it costs nothing. The close sends one after `market:status` when it expired the
 * market's remaining orders (#120, ADR-0115); nothing comes at `close_at` itself, so the open
 * 호가창 reads its book once more a second past it on a timer of its own (`bookRereadAt`,
 * order-book.tsx), not from here.
 *
 * `user:notification` (#53, ADR-0157, owner answer 53-1) is the other signal with no state: the
 * member's inbox changed — a notification made or merged, one or all read in another tab — so the
 * unread count beside MY and the inbox, where it is on screen, are read again
 * (`refreshNotifications`), through one window per connection (owner answer 53-9: 30 s). Nothing
 * polls them, and no toast is shown.
 */

/**
 * The API origin, mirroring api.server.ts and session.server.ts — with the difference that
 * this one is read in the BROWSER: next.config.ts rewrites `/api/:path*` only, and a rewrite
 * does not proxy a WebSocket upgrade, so the socket dials the API directly (ADR-0009 →
 * ADR-0017). `withCredentials` then carries the SameSite=Lax session cookie, which needs web
 * and API to stay same-site (localhost:3000 / localhost:4000; never 127.0.0.1 for the web
 * host, ADR-0015).
 *
 * Same-site is necessary and NOT sufficient once the two are different HOSTS. The login cookie
 * is minted through the web host — the Next rewrite proxies `/api/auth/*` server-side — and a
 * cookie with no `Domain` goes back only to the host that set it, so on an `app.`/`api.` split
 * this handshake would be anonymous however same-site it is: no `user:<id>` room, and the
 * balance chip and 내 포지션 silently stop moving. `AUTH_COOKIE_DOMAIN` on the API is what
 * gives the two hosts one cookie (ADR-0017 추기); locally the two ports are one host and it
 * stays unset.
 */
const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000').replace(/\/$/, '');

/** At most one fills refetch per market per second — a busy market publishes a fill per trade. */
const FILLS_INVALIDATE_MS = 1_000;

/**
 * At most one book refetch per market every 3 s, leading and trailing like the fills: every
 * order that rests, fills or is cancelled publishes `market:book` (the close's expiry one per
 * market), and a bot market (#129) moves its book many times a second. 3 s, not the fills' 1 s
 * (#122, ADR-0138): measured with a book moving every second and a trade every 10 s, one tab
 * read `/book` 51 and `/fills` 6 times a minute at 1 s — over the 50 a minute ADR-0138 allows a
 * tab under the address bucket's 100 (rate-limit.ts), which a second tab or a shared address
 * would pass and which counts the order POSTs too.
 */
const BOOK_INVALIDATE_MS = 3_000;

/**
 * One market's 매도 가능액 read again every 6 s for `market:book` (#67, ADR-0142,
 * `SellableRotation`): 10 a minute at most whatever the number of held markets, and only for a
 * holding with unlocked contracts there (`bookRestartsSellable`). Paused while the tab is hidden.
 * The count a tab spends is measured before the PR (ADR-0142 결과 3).
 */
const SELLABLE_ROTATION_MS = 6_000;

/**
 * At most one first-fetch restart per market per second (`tickRestartsMarket`).
 *
 * LEADING EDGE ONLY, unlike `refreshFills` below — do NOT copy its trailing timer in here. A
 * refused window loses nothing on this path: the request this declines to restart is still
 * running, and the moment any answer lands the row exists and every later tick is a free cache
 * write. Fills needs the trailing edge because `['market-fills', id]` has no other writer for
 * somebody else's trade, so a dropped invalidation there leaves 체결 내역 a row short.
 */
const MARKET_RESTART_MS = 1_000;

/**
 * How long a settling `user:position` waits for the rest of its payout before the account's
 * 정산 기록 are read again (`TrailingGate`, #34, ADR-0145 결정 3-10). The worker sends a payout's
 * events together after one commit, so they land within a few ms; 50 ms takes them all and is
 * well under what a screen can show.
 */
const SETTLEMENT_RESTART_MS = 50;

/** The public caches a reconnect re-reads; any of them may have moved during the gap. */
const SNAPSHOT_KEYS = [
  MARKET_KEY,
  MARKETS_KEY,
  THEME_DETAIL_KEY,
  HOME_THEMES_KEY,
  TICKS_KEY,
  MARKET_FILLS_KEY,
  MARKET_BOOK_KEY,
] as const;
/**
 * The same for a signed-in tab. Never SSR'd, so they exist only once the client has fetched.
 *
 * `['ledger']` is here for the reason `['orders']` is: a resnapshot runs BECAUSE events were
 * missed, and a missed `user:balance` is a ledger row nothing else in this tab writes. It earned
 * the place by becoming event-driven below; before that it would have been a refetch with no
 * event behind it. `['payments']` came with it, on the same event (`BALANCE_HISTORY_KEYS`).
 */
const PRIVATE_SNAPSHOT_KEYS = [
  ME_QUERY_KEY,
  POSITIONS_KEY,
  ORDERS_KEY,
  ...BALANCE_HISTORY_KEYS,
  // MY's 관심 시장 cards (#89): the home grid's `['markets']` above, for the cards of one account.
  WATCHLIST_PAGES_KEY,
  // The order panel's 매도 가능액 (#66, ADR-0140): a missed `user:position` is a holding it lacks.
  SELLABLE_KEY,
  // 정산 기록 (#124, ADR-0143): a missed settling `user:position` is a record the list lacks.
  SETTLEMENTS_KEY,
  // 알림함 (#53, ADR-0157): a missed `user:notification` is a count and a list nothing else reads
  // again — the count's `staleTime` is infinite (53-1 '폴링 없음').
  NOTIFICATIONS_KEY,
] as const;

/**
 * Every cache of card pages a market event writes into: the home grid's lists — and the search
 * screen's results and a detail's 관련 시장, which sit under the same root (`['markets', 'search',
 * …]`, #15, ADR-0066; `['markets', 'related', id]`, #65, ADR-0068) — and MY's 관심 시장 (#89,
 * ADR-0064). All hold `MarketSummary` rows in the same page shape, so one reducer serves them, and
 * a market on several is moved on all of them by one event.
 */
const CARD_PAGES_KEYS = [MARKETS_KEY, WATCHLIST_PAGES_KEY] as const;

/** What a screen may ask of the tab's socket. */
export interface Realtime {
  join(marketIds: readonly string[]): void;
  leave(marketIds: readonly string[]): void;
}

/**
 * The context carries the REF, not the value inside it.
 *
 * `useRef` answers the same object on every render, so the context value never changes
 * identity while `.current` still tracks the live registry. That matters twice: a consumer's
 * join/leave effect does not re-run (and so does not churn the refcounts) when the socket is
 * rebuilt for a new session, and nothing has to read `.current` during render — the house rule
 * use-wallet.ts states, and what `react-hooks/refs` enforces.
 */
export type RealtimeHandle = RefObject<Realtime>;

const RealtimeContext = createContext<RealtimeHandle | null>(null);

/** The tab's realtime handle, or null when rendered outside the provider. */
export function useRealtime(): RealtimeHandle | null {
  return useContext(RealtimeContext);
}

/**
 * `market:<id>` rooms with a refcount, plus whichever socket currently carries them.
 *
 * Refcounted because the list and the detail overlap: the home grid holds a card for the
 * market the detail also shows, and whichever unmounts first must not unsubscribe the other.
 * The registry OUTLIVES the socket — a sign-in forces a new handshake, and the screens that
 * stayed mounted keep the rooms they asked for — which is why the rooms live here rather than
 * inside the effect that opens the connection.
 */
class RoomRegistry implements Realtime {
  private readonly rooms = new Map<string, number>();
  private socket: Socket | null = null;

  attach(socket: Socket): void {
    this.socket = socket;
  }

  /** Guarded by identity so a late cleanup cannot detach the socket that replaced it. */
  detach(socket: Socket): void {
    if (this.socket === socket) this.socket = null;
  }

  /**
   * Re-send every held room. Rooms are per socket id, so a reconnect makes a new one and the
   * earlier joins are gone with it — the browser mirror of the gateway's own re-subscribe duty
   * (Q-M3-7).
   */
  resubscribe(): void {
    this.emit('subscribe', [...this.rooms.keys()]);
  }

  join(marketIds: readonly string[]): void {
    const fresh: string[] = [];
    for (const marketId of marketIds) {
      const held = (this.rooms.get(marketId) ?? 0) + 1;
      this.rooms.set(marketId, held);
      if (held === 1) fresh.push(marketId);
    }
    this.emit('subscribe', fresh);
  }

  leave(marketIds: readonly string[]): void {
    const gone: string[] = [];
    for (const marketId of marketIds) {
      const held = this.rooms.get(marketId);
      // Nothing held: a `leave` without a matching `join` must neither push the count below
      // zero nor tell the gateway to drop a room this tab never joined.
      if (held === undefined) continue;
      if (held > 1) {
        this.rooms.set(marketId, held - 1);
        continue;
      }
      this.rooms.delete(marketId);
      gone.push(marketId);
    }
    this.emit('unsubscribe', gone);
  }

  /**
   * Only while connected. socket.io buffers a packet emitted on a disconnected socket and
   * replays it on the next connect, which is exactly what `resubscribe()` already does from
   * the room map — the buffered copy would be a redundant second subscribe, and a buffered
   * `unsubscribe` would arrive AFTER that re-subscribe and undo it. There is no ack to wait
   * for (MERGE-NOTES R8): the gateway answers only when it refuses, on `exception`.
   *
   * Chunked at `REALTIME_SUBSCRIBE_MAX`, because the two caps differ on purpose: one MESSAGE
   * may name 100 markets while one SOCKET may hold 200 rooms, and `subscribeBodySchema`
   * refuses an over-long message whole — the gateway joins no room at all, not even the first
   * hundred. Sending a single frame therefore did not merely lose the tail: the home grid
   * crossing 100 rooms (five 더 보기) or a portfolio with 101 positions dropped ALL of its
   * realtime, `resubscribe()` re-sent the same doomed frame on every reconnect, and a
   * refused `unsubscribe` left the socket holding rooms this registry had already released.
   */
  private emit(event: 'subscribe' | 'unsubscribe', marketIds: string[]): void {
    if (marketIds.length === 0) return;
    const socket = this.socket;
    if (socket === null || !socket.connected) return;
    for (const slice of chunkIds(marketIds, REALTIME_SUBSCRIBE_MAX)) {
      const body: SubscribeBody = { marketIds: slice };
      socket.emit(event, body);
    }
  }
}

export function RealtimeProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const { data: session, isPending } = useSession();
  // SessionCacheGuard's definition of "whose cache is this", reused deliberately: undefined
  // while better-auth is still asking, null for signed out, the user id otherwise.
  const answered: SessionIdentity | undefined = isPending ? undefined : (session?.user.id ?? null);
  /**
   * The last identity better-auth actually ANSWERED, held across its refetches.
   *
   * `isPending` is not a sign-out and must not cost a handshake. better-auth recomputes it as
   * `data === null` on every session refetch (client/session-atom.mjs), which is ALWAYS true
   * for a signed-out visitor, and it refetches on focus, on `visibilitychange`, on regaining
   * connectivity and on any other tab's broadcast. Keying the socket effect on the raw value
   * therefore tore the connection down and rebuilt it every time an anonymous visitor came
   * back to the tab, leaving it in no room at all for the length of a `GET /get-session` —
   * and every event published in that window reached nobody. Only a real change of ACCOUNT
   * needs a new socket, because the gateway reads the cookie once, at the handshake.
   *
   * Adjusted during render rather than in an effect (React's "adjust state when props
   * change"): the extra render is discarded before the children are touched, and the socket
   * does not have to wait a commit for an identity that is already known.
   */
  const [identity, setIdentity] = useState<SessionIdentity | undefined>(undefined);
  if (answered !== undefined && answered !== identity) setIdentity(answered);
  // Built during render because a descendant's join effect runs BEFORE this component's effect
  // (effects fire child-first), so the registry has to exist by then. Never read here.
  const registry = useRef<RoomRegistry>(new RoomRegistry());
  /**
   * Whether this TAB has ever been connected — deliberately not "this socket", which is what a
   * `let` inside the effect measured. A socket is rebuilt whenever the account changes, and
   * the events published while the old one was gone are gone with it, so the rebuilt socket's
   * FIRST connect is still the tab's second and must re-snapshot. A ref, not state: nothing
   * renders from it.
   */
  const bootstrapped = useRef(false);

  useEffect(() => {
    // Never open an anonymous handshake first: the gateway reads the cookie ONCE, at the
    // handshake, so a socket opened before better-auth answered would never join `user:<id>`
    // and the balance chip would stay silent for the life of that connection. For the same
    // reason `identity` is a dependency — a sign-in or a sign-out must produce a NEW socket.
    if (identity === undefined) return;
    const rooms = registry.current;
    // What a resnapshot re-reads for this socket's account — one list for `resnapshot()` and for
    // the debt below (#67, ADR-0142 결정 2-21), so the two can never name different keys.
    const snapshotKeys =
      identity === null ? SNAPSHOT_KEYS : [...SNAPSHOT_KEYS, ...PRIVATE_SNAPSHOT_KEYS];
    // A socket rebuilt for another account: its first connect resnapshots (the tab's is not its
    // first), so `online` leaves those keys to it until then (`setResnapshotOwed`).
    if (bootstrapped.current) setResnapshotOwed(queryClient, snapshotKeys);
    const socket = io(`${API_URL}${REALTIME_NAMESPACE}`, {
      withCredentials: true,
      // websocket first, polling only as the fallback: the upgrade dance costs a round trip
      // this app never needs, while polling still works behind a proxy that refuses upgrades.
      transports: ['websocket', 'polling'],
      // Without this the fallback above is dead code: engine.io-client only walks the
      // `transports` list inside `if (this.opts.tryAllTransports && ...)` (socket.js
      // `_onError`), and the option defaults to false — "the client will not test the other
      // transports and will abort the connection". A refused upgrade would then fail, the
      // Manager would reconnect with a fresh engine that starts at transports[0] again, and
      // the client the server keeps polling enabled for would never reach it.
      tryAllTransports: true,
    });
    rooms.attach(socket);

    // Both are per connection: the events they order belong to the socket that delivered them,
    // so a rebuilt socket starts from nothing seen and nothing spent.
    const balanceOrder = new BalanceOrder();
    const fills = new Throttle(FILLS_INVALIDATE_MS);
    // Per connection like the two above: a rebuilt socket starts with nothing spent, because the
    // window bounds requests made ON BEHALF of this connection's events.
    const marketRestart = new Throttle(MARKET_RESTART_MS);
    /**
     * The fills throttle's trailing-edge timers, one per market, cancelled with the socket.
     * The value is the canceller rather than the handle so nothing here has to name the type
     * of a timer: `lib.dom` and `@types/node` are both in scope and disagree about it.
     */
    const fillsPending = new Map<string, () => void>();
    // The book's pair of the two above (`refreshBook`), per connection for the same reasons.
    const book = new Throttle(BOOK_INVALIDATE_MS);
    const bookPending = new Map<string, () => void>();
    // The account's live orders on `market:book` (`refreshOwnOrders`): one window for every market,
    // keeping each market signalled inside it for the next round.
    const ownOrders = new MarketWindow(OWN_ORDERS_INVALIDATE_MS);
    let ownOrdersPending: (() => void) | null = null;
    // The account's balance histories on `user:balance` (`refreshBalanceHistory`): one window for
    // the account, its one trailing timer, and the head reads' signal, aborted with the socket.
    const balanceHistory = new RoundWindow(BALANCE_HISTORY_INVALIDATE_MS);
    let balanceHistoryPending: (() => void) | null = null;
    const balanceHistoryReads = new AbortController();
    /** Cancels the trailing balance-history round armed, if any, and tells the window so. */
    const cancelBalanceHistory = () => {
      balanceHistoryPending?.();
      balanceHistoryPending = null;
      balanceHistory.disarm();
    };
    // The account's 거래·정산 이력 on its fills' `user:position` (`refreshOrderHistory`, #301): the
    // same one window and one trailing timer, per connection.
    const orderHistory = new RoundWindow(ORDER_HISTORY_INVALIDATE_MS);
    let orderHistoryPending: (() => void) | null = null;
    /** Cancels the trailing order-history round armed, if any, and tells the window so. */
    const cancelOrderHistory = () => {
      orderHistoryPending?.();
      orderHistoryPending = null;
      orderHistory.disarm();
    };
    // The account's unread count and inbox on `user:notification` (`refreshNotifications`, #53):
    // one window for the account and its one trailing timer, per connection like the two above.
    const notifications = new RoundWindow(NOTIFICATION_REFRESH_MS);
    let notificationsPending: (() => void) | null = null;
    /** Cancels the trailing notification round armed, if any, and tells the window so. */
    const cancelNotifications = () => {
      notificationsPending?.();
      notificationsPending = null;
      notifications.disarm();
    };
    // The account's 매도 가능액 on `market:book` (`refreshSellable`): one market per gap, per
    // connection like the windows above.
    const sellableRotation = new SellableRotation(SELLABLE_ROTATION_MS);
    let sellablePending: (() => void) | null = null;
    // The account's 정산 기록 on a settling `user:position`: one restart per payout, per
    // connection like the windows above (`TrailingGate`, #34, ADR-0145 결정 3-10).
    const settlementRestart = new TrailingGate(SETTLEMENT_RESTART_MS);
    const themeRefresh = new TrailingGate(MARKET_RESTART_MS);
    const suggestionRefresh = new TrailingGate(MARKET_RESTART_MS);

    /**
     * PLAN 8's "클라이언트 재연결 시 스냅샷 재요청", once per gap rather than once per event.
     * `refetchType: 'active'` so only mounted observers refetch and the rest merely go stale
     * ("refetch 남발 금지"); safe against an event landing mid-refetch, because the
     * `structuralSharing` join registered in query-client.ts keeps every market write monotone.
     *
     * EVERY key restarts rather than merely invalidating, and on this path the reason is not
     * the usual one. A bare invalidation is swallowed whole by a query still on its FIRST fetch
     * — query-core hands back the request already running — and here that request is precisely
     * the one that must not be accepted: a resnapshot runs BECAUSE events were missed, so an
     * answer that left before the gap is the stale thing it exists to replace. Waiting on it
     * ends the recovery having recovered nothing, and the caller cannot tell, because the
     * `success` dispatch clears `isInvalidated` on the way past.
     *
     * It was briefly a special case for `['market-fills']` alone, on the grounds that the other
     * keys are seeded or have a second writer. That was the wrong reading twice over: every
     * private key first-fetches on an ORDINARY page load (they are never dehydrated), and the
     * argument was about how likely the loss is rather than whether the recovery is honest.
     * The special case bought nothing either — `cancelFirstFetch` cancels only a query with NO
     * data, so on a seeded or already-answered key `restartQueries` IS the plain invalidation.
     */
    const resnapshot = () => {
      // The balance watermark is NOT reset here, and that is the fix rather than an omission.
      // `ledger_entries.id` is a bigserial drawn while the account's balance row is held
      // FOR UPDATE (wallet.service.ts and the admin and settle paths), so for one
      // account it is commit order — a property of the ACCOUNT, not of the socket that happened
      // to deliver it. Clearing it on every reconnect and every `realtime:resync` threw away a
      // bound that was still true and re-opened the one window `BalanceOrder` cannot order: its
      // FIRST event, which `supersedes(x, null)` takes whatever it says. That window is now once
      // per tab per identity (the effect builds a fresh `BalanceOrder` when `identity` changes)
      // instead of once per connection — which was exactly the route Q-M4-7 names, and the one a
      // Redis blip opens. An event whose id is not past the watermark committed before a balance
      // this tab has already applied, so refusing it can lose nothing.
      // MY's holdings chunks (#300, ADR-0147) are read again with `MARKETS_KEY`; one off screen
      // is only marked stale, and a neighbour's next tick would clear that mark — so every
      // chunk's read time is forgotten too and its next observer reads it (`holdingReads`).
      forgetHoldingReads();
      for (const queryKey of snapshotKeys) {
        void restartQueries(queryClient, queryKey);
      }
      // The balance histories were just read whole (`BALANCE_HISTORY_KEYS`): no round is owed.
      cancelBalanceHistory();
      // So were 거래·정산 이력's lists (`ORDERS_KEY`).
      cancelOrderHistory();
      // And the unread count and the inbox (`NOTIFICATIONS_KEY`).
      cancelNotifications();
      // Every 매도 가능액 was just read again (`SELLABLE_KEY`): nothing waits in the window.
      sellableRotation.clear();
    };

    /**
     * One fills refetch per market per window, LEADING and trailing.
     *
     * The trailing edge is not an optimisation: `['market-fills', id]` has no other writer —
     * `useMarketFills` carries no `refetchInterval` — so a refused invalidation that is simply
     * dropped leaves the 체결 내역 list one row short until an unrelated trigger happens by.
     * A refusal therefore schedules itself for the rest of the window and every event inside
     * it coalesces into that one late refetch; re-entering rather than invalidating from the
     * timer keeps a single statement of when a refetch is allowed.
     *
     * `restartQueries` and not a bare invalidation, for the same reason the position and the
     * balance handlers cancel first. The fills list is never seeded (`seedMarketDetail` carries
     * the market and the ticks, not this), so its FIRST fetch is the ordinary path on every
     * visit to a market — and a trade landing in that window is exactly what this handler is
     * for. A bare invalidation there subscribes to the request already running, which left
     * before the fill; and because `take` SUCCEEDED, the trailing edge that rescues a refused
     * window is never armed either, so that event buys nothing at all.
     *
     * Self-healing, not permanent: once the first answer has landed the query holds data, so
     * the NEXT trade in this market refetches normally (that is the `cancelRefetch` gate) and
     * the missing row appears. Which is the whole shape of it — the busy markets where the race
     * is likely repair themselves within a second, and it is the quiet market, where one trade
     * an hour arrives just as somebody opens the page, that shows 체결 없음 under a probability
     * that plainly just moved.
     */
    const refreshFills = (marketId: string) => {
      const now = Date.now();
      if (fills.take(marketId, now)) {
        void restartQueries(queryClient, marketFillsKey(marketId));
        return;
      }
      if (fillsPending.has(marketId)) return;
      const timer = setTimeout(
        () => {
          fillsPending.delete(marketId);
          refreshFills(marketId);
        },
        fills.retryDelay(marketId, now),
      );
      fillsPending.set(marketId, () => {
        clearTimeout(timer);
      });
    };

    /**
     * One book refetch per market per window, leading and trailing — `refreshFills`' shape, for
     * its reasons: `['market-book', id]` has no other writer (the signal carries no level), so a
     * refused restart that is dropped leaves the 호가 behind until an unrelated trigger, and
     * `restartQueries` because a first fetch in flight left before the change. Kept apart from
     * `refreshFills` rather than folded into one helper: two short copies read plainer than a
     * shared one parameterised over its key, throttle and timers.
     */
    const refreshBook = (marketId: string) => {
      const now = Date.now();
      if (book.take(marketId, now)) {
        void restartQueries(queryClient, marketBookKey(marketId));
        return;
      }
      if (bookPending.has(marketId)) return;
      const timer = setTimeout(
        () => {
          bookPending.delete(marketId);
          refreshBook(marketId);
        },
        book.retryDelay(marketId, now),
      );
      bookPending.set(marketId, () => {
        clearTimeout(timer);
      });
    };

    /**
     * One key of the account's orders read again for `market:book`. `cancelRefetch: false`: a
     * 더 보기 on its way is not cut short. But a read on its way then takes the invalidation in
     * (TanStack returns its promise, no second request): it left before the change, lands without
     * it and clears the mark. So when such a read was on its way, once more after it lands.
     */
    const invalidateOwn = (queryKey: QueryKey) => {
      const behind = queryClient.isFetching({ queryKey }) > 0;
      const read = queryClient.invalidateQueries({ queryKey }, { cancelRefetch: false });
      if (!behind) return;
      void read.then(() => queryClient.invalidateQueries({ queryKey }, { cancelRefetch: false }));
    };

    /**
     * The account's live orders and its live orders' details read again (#123, ADR-0141 결정 10):
     * the live lists, and the detail of each live order on every market signalled since the last
     * round, and its ended-order lists (#124), where the order that left the live list now is
     * (`ownOrdersRefreshKeys`). Leading and trailing like `refreshBook`, one window for every
     * market (`ownOrders`, a `MarketWindow`): MY lists many markets, and a bot market signals many
     * times a second. A market refused inside the window is kept for the trailing round, which
     * offers nothing of its own. Through `invalidateOwn`, so a read already on its way does not
     * swallow the signal.
     */
    const refreshOwnOrders = (marketId?: string) => {
      const now = Date.now();
      const round = ownOrders.offer(marketId, now);
      if ('markets' in round) {
        for (const key of ownOrdersRefreshKeys(queryClient, round.markets, identity ?? undefined)) {
          invalidateOwn(key);
        }
        return;
      }
      if (ownOrdersPending !== null) return;
      const timer = setTimeout(() => {
        ownOrdersPending = null;
        refreshOwnOrders();
      }, round.wait);
      ownOrdersPending = () => {
        clearTimeout(timer);
      };
    };

    /**
     * The account's balance histories read again for `user:balance` (#69, ADR-0144 결정 6): one
     * round per window for the account, leading and trailing — `refreshBook`'s shape, for its
     * reason: 이용 내역 has no other writer for a payout, a grant or a correction, so a refused
     * round that is dropped would leave the list a row short. The round is `balanceHistoryRound`
     * (use-wallet.ts): a head read of each ledger entry on screen, and the correction history and
     * 결제 내역 restarted. A lone event is read at once (the leading edge); events while fills
     * keep arriving are read together at most a window later. The window's steps are
     * `RoundWindow`'s (market-live.ts), which the budget tests drive; this only does them.
     */
    const refreshBalanceHistory = (fired = false) => {
      const now = Date.now();
      const step = fired ? balanceHistory.fired(now) : balanceHistory.offer(now);
      if (step === null) return;
      if (step === 'run') {
        balanceHistoryRound(queryClient, balanceHistoryReads.signal);
        return;
      }
      const timer = setTimeout(() => {
        balanceHistoryPending = null;
        refreshBalanceHistory(true);
      }, step.wait);
      balanceHistoryPending = () => {
        clearTimeout(timer);
      };
    };

    /**
     * The account's 거래·정산 이력 read again for its fills (#301, ADR-0148): one round per window
     * for the account, leading and trailing — `refreshBalanceHistory`'s shape, for its reason: a
     * fill is the one writer of a new fill row and of an order it ended, and no event builds
     * either, so a refused round that is dropped would leave a list a row short. A round restarts
     * every filter's entry of the account's two lists, once each (`ownHistoryQuery`): one on screen
     * reads its loaded pages once, one off screen is marked stale. A lone fill is read at once;
     * fills that keep arriving are read together at most a window later — 'pages × 7' a minute at
     * most, where every fill used to read them all.
     */
    const refreshOrderHistory = (fired = false) => {
      const now = Date.now();
      const step = fired ? orderHistory.fired(now) : orderHistory.offer(now);
      if (step === null) return;
      if (step === 'run') {
        void restartQueries(queryClient, ORDERS_KEY, ownHistoryQuery(identity ?? undefined));
        return;
      }
      const timer = setTimeout(() => {
        orderHistoryPending = null;
        refreshOrderHistory(true);
      }, step.wait);
      orderHistoryPending = () => {
        clearTimeout(timer);
      };
    };

    /**
     * The account's unread count and inbox read again for `user:notification` (#53, ADR-0157,
     * owner answers 53-1 and 53-9): one round per window for the account, leading and trailing —
     * `refreshOrderHistory`'s shape, for its reason: the signal is the one writer of a new or
     * merged notification on screen (it carries no state), so a refused round that is dropped
     * would leave the count behind until a reconnect. A round restarts the account's count and its
     * list: on screen each reads once — the count on every page, beside MY; the list's loaded
     * pages on MY › 알림 and the summary — and off screen each is only marked stale. A lone signal
     * is read at once; signals that keep coming — a resting order's fills, since #134 (ADR-0158) —
     * are read together at most a window later: 3 rounds a minute, which the wallet's budget counts
     * (use-wallet-budget.test.ts).
     */
    const refreshNotifications = (fired = false) => {
      const now = Date.now();
      const step = fired ? notifications.fired(now) : notifications.offer(now);
      if (step === null) return;
      if (step === 'run') {
        void restartQueries(queryClient, notificationUnreadKey(identity ?? undefined));
        void restartQueries(queryClient, notificationListKey(identity ?? undefined));
        return;
      }
      const timer = setTimeout(() => {
        notificationsPending = null;
        refreshNotifications(true);
      }, step.wait);
      notificationsPending = () => {
        clearTimeout(timer);
      };
    };

    /**
     * The account's 매도 가능액 read again for `market:book` (#67, ADR-0142): the markets signalled
     * wait in `sellableRotation` and one is read every `SELLABLE_ROTATION_MS`, the longest waiting
     * first, skipping one read since by another path (its entry answered after the signal, and no
     * read was in flight at the signal — `SellableRotation.mark`). Paused while the tab is hidden:
     * the line keeps its order, and the tab shown again goes on from the oldest at the same gap — a
     * focus refetch past `staleTime` reads some of them first, and those are skipped.
     */
    const refreshSellable = () => {
      if (sellablePending !== null) return;
      if (document.visibilityState === 'hidden') return;
      const account = identity ?? undefined;
      const round = sellableRotation.next(Date.now(), (marketId, markedAt) => {
        const state = queryClient.getQueryState(sellableKey(marketId, account));
        return state !== undefined && state.dataUpdatedAt > markedAt;
      });
      if (round === null) return;
      const wait = 'wait' in round ? round.wait : SELLABLE_ROTATION_MS;
      if ('marketId' in round) void restartQueries(queryClient, marketSellableKey(round.marketId));
      if ('marketId' in round && sellableRotation.size === 0) return;
      const timer = setTimeout(() => {
        sellablePending = null;
        refreshSellable();
      }, wait);
      sellablePending = () => {
        clearTimeout(timer);
      };
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refreshSellable();
    };
    document.addEventListener('visibilitychange', onVisibility);

    socket.on('connect', () => {
      rooms.resubscribe();
      if (bootstrapped.current) resnapshot();
      // The keys were just re-read: `online` reads them again from here on (ADR-0142 결정 2-21).
      // After `resnapshot()`, never before it: an `online` landing in between would read twice.
      setResnapshotOwed(queryClient, null);
      // The tab's FIRST connect must not invalidate. Every connect after it re-snapshots,
      // whether this socket reconnected or a new one replaced it — the ADR's "두 번째
      // connect부터" is per tab (ADR-0031).
      //
      // What the SSR payload is, stated accurately: a PRE-SUBSCRIBE snapshot. The server read
      // the market before this tab held any room, so a trade committing between that read and
      // the join above reaches no socket of this tab — a window the whole client bootstrap wide
      // (stream, hydrate, the session round trip this effect waits on, the handshake), not the
      // one event-loop tick the protocol's own comment used to claim was all of it.
      //
      // Accepted, not overlooked. `market:tick` and `market:status` carry ABSOLUTE values, so
      // the market's next event repairs the reading in full at zero request cost, and the
      // residue is a market that trades once inside the gap and then goes quiet. Re-snapshotting
      // here instead costs a request per mounted observer on EVERY page load by every visitor —
      // measured at three on a signed-out detail screen — which is the request `dehydrate()`
      // exists to remove. Closing it honestly would mean the gateway replying to a `subscribe`
      // with the rooms' current state, which is an ack (A-M4-8) and a read on the anonymous
      // path (A-M4-3): two recorded refusals, not a client-side refetch.
      bootstrapped.current = true;
    });

    /**
     * A connected socket dropped and will reconnect (#67, ADR-0142 결정 2-21): its `connect`
     * resnapshots, so from here until then the browser's `online` leaves the snapshot keys to it
     * instead of reading each of them once more first (`setResnapshotOwed`). Only while
     * `socket.active`: a socket the SERVER disconnected is destroyed before this event and never
     * reconnects, so nothing would pay the debt and `online` keeps its read. Not on the teardown's
     * own `disconnect()`, which runs after `removeAllListeners()`.
     */
    socket.on('disconnect', () => {
      if (bootstrapped.current && socket.active) setResnapshotOwed(queryClient, snapshotKeys);
    });

    // The gateway lost its Redis subscription and re-armed it, so whatever was published in
    // the gap is gone — the rooms survived, only the events did not. Same recovery as a
    // reconnect, and unconditional: the gateway never sends this for its first arm.
    socket.on(RESYNC_EVENT, resnapshot);

    // A refused `subscribe`/`unsubscribe` arrives here and nowhere else, so swallowing it
    // would leave the screen quietly un-live with nothing to explain it. Now that `emit`
    // chunks at the per-message cap, the refusal left is the per-SOCKET room cap
    // (REALTIME_ROOMS_MAX): the gateway joins ids until it is reached and refuses the rest,
    // and the envelope names no ids, so there is nothing to drop from the registry.
    //
    // WHICH rooms are dropped is deterministic; whether a reload recovers them depends on the
    // SCREEN, and this comment has stated both halves wrongly before. `useMarketSocket` joins
    // `[...new Set(ids)].sort()` and the gateway consumes that order, so the rooms it keeps are
    // the lexicographically first uuids and the dead cards are scattered through the grid rather
    // than being its tail. On the home grid a reload IS the recovery: `page.tsx` prefetches ONE
    // page and this app persists no query cache, so a reloaded tab is back to
    // PAGE_LIMIT_DEFAULT 20 rows, all live, and it takes ten presses of 더 보기 to pass 200
    // again. In MY it is not: `GET /me/positions` is uncursored by design, so every load
    // selects the same first 200 markets and the same holdings stay dark.
    //
    // Two "fixes" are refused here on purpose. Capping the registry client-side buys ZERO live
    // rooms — the gateway joins ids until the cap wherever the boundary falls, so the same 200
    // live and the same rows die — while deleting the only signal that a screen is over the cap,
    // which is this warning. And 더 보기 is not bounded at `REALTIME_ROOMS_MAX`: that mirrors a
    // limit only the server holds, does nothing for MY's holdings, and hides rows — which A-M3-31
    // already refused for a market whose close time has passed. A stale card is a smaller lie
    // than a market that is not on the page at all.
    socket.on(REALTIME_EXCEPTION_EVENT, (raw: unknown) => {
      const parsed = errorEnvelopeSchema.safeParse(raw);
      const detail = parsed.success
        ? `${parsed.data.error.code}: ${parsed.data.error.message}`
        : 'unparseable error envelope';
      console.warn(`realtime: the gateway refused a message (${detail})`);
    });

    /**
     * Per-type schemas rather than the `realtimeEventSchema` union: narrower, cheaper, and the
     * `satisfies Record<RealtimeEventType, …>` below turns a new event type into a compile
     * error here instead of an event nobody listens for.
     *
     * Every updater answers `undefined` when nothing moved and `setQueryData` returns early on
     * that, so a late or duplicate event costs no cache write, leaves `dataUpdatedAt` where it
     * was and restarts no `staleTime`.
     */
    const handlers = {
      'market:stats': (raw: unknown) => handleMarketStats(queryClient, marketRestart, raw),
      'market:tick': (raw: unknown) => {
        const parsed = marketTickEventSchema.safeParse(raw);
        if (!parsed.success) return;
        const event = parsed.data;
        /**
         * The one event this app answers by ASKING, and every reason it is allowed to is stated
         * on `tickRestartsMarket` (market-live.ts) rather than here — a gate written inside an
         * effect body is a gate the node runner cannot reach, and its test can only paraphrase it.
         * What is local to this handler is the wiring: the query's state is read BEFORE the write
         * (`setQueryData` cannot create an entry when the updater answers `undefined`, so before
         * and after are the same reading, and before is the clearer one), and the throttle is the
         * socket's, so a rebuilt connection starts with nothing spent.
         *
         * `restartQueries`, not a bare invalidation, for the reason `refreshFills` gives above: a
         * query that has answered nothing hands back the request already running, which is
         * precisely the pre-trade one. Self-limiting — once the restarted answer lands the row
         * exists and every later tick is a free cache write.
         */
        const row = queryClient
          .getQueryCache()
          .find<Market>({ queryKey: marketKey(event.marketId), exact: true });
        queryClient.setQueryData<Market>(marketKey(event.marketId), (held) =>
          applyTick(held, event),
        );
        if (tickRestartsMarket(row?.state, marketRestart, event.marketId, Date.now())) {
          void restartQueries(queryClient, marketKey(event.marketId));
        }
        // Every filtered list at once: the same market sits in as many cache entries as the
        // tab has visited filters, and `applyToPages` answers undefined for the ones that do
        // not hold it, so those cost nothing.
        //
        // It writes a card's NUMBERS and never its RANK, and that is a decision rather than an
        // oversight. `sort=recommended` is keyset-paginated on `(24-hour volume DESC, open time
        // DESC, id DESC)` over the window its first page was read at (market-order.ts, ADR-0065;
        // the volume order before it was the same on `volume_coin`), so the order belongs to the
        // fetch that produced the page — the
        // same rule `joinMarketPages` states from the other side ("the page SHAPE comes from
        // `incoming`"), and the same rule list MEMBERSHIP already follows: a market that closes
        // stays in a `status=open` list until the next answer says otherwise. Re-sorting here
        // could only sort the pages this tab happens to hold, which is neither the server's
        // order nor a correct global one; invalidating instead was measured at one request per
        // cached page per tick — six for a reader who pressed 더 보기 five times — and it does
        // not even converge, because each invalidation cancels the chain the last one started.
        // The order is restored by the next ordinary fetch: a filter change, a reconnect's
        // `resnapshot`, or a mount past `staleTime`.
        for (const queryKey of CARD_PAGES_KEYS) {
          queryClient.setQueriesData<MarketPages>({ queryKey }, (held) =>
            applyToPages(held, (row) => applyTick(row, event)),
          );
        }
        // MY's holdings chunks are card pages too (#300, ADR-0147), so the loop above moved
        // them — except a chunk whose first read is still on the wire: the race above. Not a
        // restart (a chunk takes up to 50 markets' ticks; cancelling its read each window could
        // keep a slow one from answering): one more read after it lands, once per first read.
        for (const query of holdingMarketsFirstReads(queryClient, event.marketId)) {
          afterHoldingFirstRead(query, () => {
            void restartQueries(queryClient, query.queryKey, sameChunk(query));
          });
        }
        // And every range of this market's series, so the open chart's right edge moves
        // without a refetch (PLAN 11.5: an event must not become a request).
        applyLiveFill(queryClient, event);
      },

      'market:status': (raw: unknown) => {
        const parsed = marketStatusEventSchema.safeParse(raw);
        if (!parsed.success) return;
        const event = parsed.data;
        queryClient.setQueryData<Market>(marketKey(event.marketId), (held) =>
          applyStatus(held, event),
        );
        for (const queryKey of CARD_PAGES_KEYS) {
          queryClient.setQueriesData<MarketPages>({ queryKey }, (held) =>
            applyToPages(held, (row) => applyStatus(row, event)),
          );
        }
        // The reducer above has already moved the badge and the notice — unless the status is one
        // no member sees (a scheduled market sent back to a draft, #78), which it leaves alone and
        // the refetch below answers with NOT_FOUND; this fills in what the event does not carry.
        // `create` publishes nothing, and an EDIT to an open market (its category, tags or image),
        // the APPROVAL of a supplement (#80, ADR-0101: a new rule version — the title, the
        // rules, the close) and a 판정 지연 기록 (#142, ADR-0106: its reason and next review time)
        // publish this event with the status unchanged for exactly this refetch — no event
        // carries `closeAt`, `title`, a rule item (#23), the version history or a delay record,
        // and `applyStatus` drops a repeat on its key, so the restart below is the whole delivery
        // of an admin edit, a supplement or a delay record (A-M4-36).
        //
        // It is a SANCTIONED refetch, and this file has kept a count of those twice now and been
        // wrong twice — "the second and last" became three, and three became six. So here is the
        // RULE instead, which does not go stale: a refetch is allowed only where the cache cannot
        // end up right without one, and it falls into exactly two kinds.
        //
        //  - the event cannot BUILD the row it is about: this one (a transition carries no
        //    price) and its theme results line below, `market:trade` → `refreshFills`,
        //    `user:position` → `['orders']`, `user:balance` → `['me']` while the account's start
        //    Coin waits (#70).
        //  - the cache could not TAKE the event, so the answer already on the wire is the stale
        //    one: this one again on an unseeded key (below), `market:tick` → `['market', id]`
        //    while its first answer is in flight, `user:position` → `['positions']` for a list
        //    that holds no such row, `user:balance` → `['me']` for a tab holding no `Me`.
        //
        // A refetch for anything a reducer can write belongs to neither kind, and is the 남발
        // PLAN 11.5 refuses.
        //
        // `restartQueries`, not the bare invalidation this used to be — the fourth time that
        // distinction has bitten, and the worst of them. `applyStatus` writes NOTHING into a
        // cache with no row, and a bare invalidation on a query that has answered nothing hands
        // back the request already running: the one that read the market BEFORE the transition.
        // MY's `['market', id]` entries were unseeded (`useQueries`, #67; MY's rows are the
        // holdings chunks since #300, restarted beside this one and unseeded too), so that
        // pre-close snapshot landed as fresh and the row went on saying `open`. What that costs on
        // screen is the MISSING 마감 badge, not a wrong one: `OpenPositionRow` draws a status badge
        // only when `marketStatus !== 'open'`, so the holding is listed with no sign that the
        // market can no longer be traded. No figure is wrong — a close writes no price tick and no
        // arithmetic here reads the status — which is why this is P3 and not higher.
        //
        // Unlike a dropped tick, NOTHING repairs it: a close publishes no `user:position`, so the
        // positions row cannot correct it, the closed market publishes no further tick, and the
        // success dispatch cleared the invalidation flag and restamped `dataUpdatedAt`, so the
        // row sits inside `staleTime` with nothing scheduled. Only a focus, a reconnect or a
        // remount does. The reachable transitions are those of a market that has traded and has
        // not reached the other position list — open → closed, open ↔ paused, and on to resolved
        // and settling (#174): scheduled → open cannot be held (no position exists before the
        // open, #21) and a terminal status (settled, cancelled) arrives per holder as
        // `user:position`, which `liveMarketStatus` refuses as terminal anyway. Measured: bare
        // invalidation → one fetch and the row stays `open`; restarted → two and it reads
        // `closed`.
        //
        // No gate and no throttle here, unlike the tick handler. This refetch is sanctioned on
        // EVERY status event whatever the cache holds, so `restartQueries` only adds the cancel
        // — and on a seeded or already-answered key it IS the plain invalidation (query-client.ts
        // cancels only a query with no data). Measured: 0 → 0 on a key nothing holds, 5 → 5 over
        // a load and four events on an answered one, 0 → 1 in the broken state, which is the
        // correction itself. It adds no new refetch site; it upgrades one that was already here.
        //
        // The ticks line is SYMMETRY, not a second fix: no transition writes a price tick
        // (`market-admin.service.ts`; only a fill does, N02 §5). What a close changes is the
        // window — the answer read after it ends at the end of trading, `asOf > to` (ADR-0139) —
        // and `joinSeries` takes such a closed answer whole, so no held live edge outlasts it.
        // `restartQueries` is still the right call there because it matches by PREFIX, which is
        // what these entries need: they are `['ticks', id, range]`, one per range this tab opened.
        void restartQueries(queryClient, marketKey(event.marketId));
        // MY's holdings chunks that hold it (#300, ADR-0147): `applyStatus` above moved their
        // status but put '판정 지연'·'이의 검토 중' back to false, and a same-key repeat (an edit, a
        // delay record, a dispute's decision) not at all — the read, as for `['market', id]`.
        for (const query of holdingChunksToRead(queryClient, event.marketId)) {
          void restartQueries(queryClient, query.queryKey, sameChunk(query));
        }
        void restartQueries(queryClient, [...TICKS_KEY, event.marketId]);
        // The first kind again: a transition empties a book (a non-OPEN market shows no 호가,
        // #179, ADR-0114) or fills it back, and a `market:status` is published without a
        // `market:book` when no order was cancelled — so a status also means "read the book".
        refreshBook(event.marketId);
        // The first kind of the RULE again: a theme page's results list (#81, ADR-0088) cannot
        // build the row of a market whose result has just been confirmed — the event carries no
        // title, slug or decided time — while its card beside it already says so. Restarted only
        // for 결과 확정·지급 중·지급 완료 (`THEME_RESULT_STATUSES`), and only a list on screen asks
        // again (`refetchType` 'active'), so it costs a request where a theme page is open and
        // nowhere else.
        void refreshThemeResultsOnStatus(queryClient, event.status);
        refreshThemeCountsOnStatus(queryClient, event.status, themeRefresh);
        // Suggestions rank open markets first and omit cancelled or void results.
        // A status change can bring a different card into the first three (#445).
        suggestionRefresh.arm(() => {
          void refreshRelatedMarketsOnStatus(queryClient);
        });
        // The first kind once more: the member's own 판정 이의 on this market (#175, ADR-0104) — a
        // 기각 or 수용 republishes this event unchanged, and no event carries the decision or its
        // reason. Only an open submission screen asks again (`refreshMyMarketDisputeOnStatus`).
        void refreshMyMarketDisputeOnStatus(queryClient, event.marketId);
        // The first kind once more (#123, ADR-0141 결정 10): a pause, a close or a recovery can end
        // or hold the account's live orders there — 만료 at the close, 일시 중단 and 복구 대기 — and no
        // `user:` event says so for a buy. Only where the tab holds such an order, or where a first
        // read of the account's orders is still on its way (it left before this status, so it
        // would land as fresh): `ownOrdersStatusKeys` — with a held order, the ended-order lists
        // too (#124, ADR-0143 결정 9): the order this status ends is a row there now.
        for (const key of ownOrdersStatusKeys(queryClient, event.marketId, identity ?? undefined)) {
          void restartQueries(queryClient, key);
        }
        // The first kind once more (#67, ADR-0142): a pause, a close or a recovery ends or holds
        // resting sells there, and none of them publishes a `user:` event — so the 매도 잠금 and
        // the 매도 가능 of that market are read again, and it leaves the book window. A status is
        // rare, so the request it adds is too. (An account restriction's or an admin grant's bulk
        // cancel publishes `market:book` alone: the book window below takes those.)
        sellableRotation.drop(event.marketId);
        void restartQueries(queryClient, marketSellableKey(event.marketId));
      },

      'market:trade': (raw: unknown) => {
        const parsed = marketTradeEventSchema.safeParse(raw);
        if (!parsed.success) return;
        // The tick names only the final fill. Earlier fills can set the
        // bucket's high or low, including at the exact same millisecond.
        applyLiveFill(queryClient, parsed.data);
        // Invalidate, never prepend a row: the event carries the public row since #121 (ADR-0116),
        // but `['market-fills', id]` is SHARED with the admin detail, and merging the row would
        // need its own ordering and the trim to twenty. #122 kept the re-read (ADR-0138).
        refreshFills(parsed.data.marketId);
      },

      'market:book': (raw: unknown) => {
        const parsed = marketBookEventSchema.safeParse(raw);
        if (!parsed.success) return;
        // The first kind of the RULE: the signal carries no level, so the book is asked again.
        // No ordering key is needed — the newest read wins (`restartQueries`).
        refreshBook(parsed.data.marketId);
        // And the account's live orders there, where no screen reads that book (#123, ADR-0141):
        // a cancel by an account restriction, the admin role or another tab publishes this alone.
        // The detail reads the book, and its budget (ADR-0138) leaves nothing for this.
        if (bookRestartsOwnOrders(queryClient, parsed.data.marketId, identity ?? undefined)) {
          refreshOwnOrders(parsed.data.marketId);
        }
        // And the account's 매도 가능액 there (#67, ADR-0142), through the window: a bid that came or
        // went prices an immediate sell differently, and a restriction's or an admin grant's bulk
        // cancel unlocks resting sells with this signal alone (`bookRestartsSellable` counts a
        // holding all in resting sells too). Never `['market', id]` or `['positions']` — a book
        // change is no fill, so 최근 체결가 and 참고 평가 stay where they are (N02 §5). A read in
        // flight now answers with the book before this change, so its answer cannot clear the mark.
        if (bookRestartsSellable(queryClient, parsed.data.marketId, identity ?? undefined)) {
          const key = sellableKey(parsed.data.marketId, identity ?? undefined);
          const inFlight = queryClient.getQueryState(key)?.fetchStatus === 'fetching';
          sellableRotation.mark(parsed.data.marketId, Date.now(), inFlight);
          refreshSellable();
        }
      },

      'user:balance': (raw: unknown) => {
        // Defence in depth for the window between a sign-out and the rebuilt handshake: the
        // gateway joins `user:<id>` from the handshake session, so this can never be another
        // account's event — only this account's, after the screen stopped being theirs.
        if (identity === null) return;
        const parsed = userBalanceEventSchema.safeParse(raw);
        if (!parsed.success || !balanceOrder.accept(parsed.data)) return;
        // 원장 is the other half of this event, and it was the one balance writer that moved the
        // chip and left the history behind: `useCharge` and `useRedeemCoupon` both refresh
        // `['me']` and `['ledger']` together ("the nav chip and the ledger must never disagree",
        // use-wallet.ts). A tab parked on /my/wallet showed the post-payout balance above a
        // newest row still asserting the pre-payout 잔고 후, with 정산 지급 absent —
        // self-contradicting rather than merely behind, which is what makes it worth a request.
        //
        // Both kinds of the RULE above, and the first one literally: the event carries the ID of
        // the row it cannot draw (a `LedgerEntry` is kind, amount, 잔고 후, memo and instant; a
        // `UserBalanceEvent` is two figures, that id and a `ts`), and a /my/wallet on its first
        // fetch could not take it either. Not 남발: the accept gate is `ledger_entries.id`, the
        // account's own commit order, so a late or duplicate delivery spends nothing. A #93
        // actual-balance restoration reserves an id from the same sequence for its permanent
        // correction record, without creating a synthetic ledger entry.
        //
        // Through a window (`refreshBalanceHistory`, #69, ADR-0144 결정 6), never once per event:
        // a fill sends one of these, and a member filled every few seconds spent every loaded
        // ledger page, the corrections and more on each — 78 a minute measured on /my/wallet. A
        // round reads each ledger entry's first page only and merges it by id
        // (`balanceHistoryRound`, use-wallet.ts); an entry still on its FIRST fetch is restarted,
        // because `['ledger']` is never seeded nor SSR'd and a bare invalidation would hand back
        // the request that left before the payout committed. A late answer cannot drop a merged
        // row (`keepNewerHead`, query-client.ts). The card does not wait: the figure is written
        // below at once.
        //
        // 결제 내역 sits beside 원장 on /my/wallet (while paid Coin is on sale, ADR-0049) and
        // contradicts it the same way when left behind: an admin refund claws the Coin back (a
        // 결제 취소(환불) row) while the payment still says 완료. The event names no payment, so
        // the round restarts the list — it costs a request only where 결제 내역 is on screen. Only
        // as far as the Coin goes: a refund's claw-back is the one step that moves a balance, so
        // the list lands on 환불 처리 중, and its finish (환불 완료) publishes nothing; the list's
        // own bounded poll while a row is still moving (`paymentsPoll`, use-wallet.ts) carries
        // that row the rest of the way. The separately listed correction history follows this
        // same accepted event, including restoration without a ledger row and replenishment with
        // no actual balance increase.
        refreshBalanceHistory();
        // The balance chip and the 잔고 요약: the figure at once, and `GET /me` asked again where
        // the event cannot say the rest (a first load it interrupted, a start Coin that waits).
        storeBalanceEvent(queryClient, parsed.data);
      },

      'user:position': (raw: unknown) => {
        if (identity === null) return;
        const parsed = userPositionEventSchema.safeParse(raw);
        if (!parsed.success) return;
        const event = parsed.data;
        // Every cached variant of the list — `['positions', status, accountId]` hangs off this
        // root — and a refetch of each one that cannot take the event: the event carries no
        // marketSlug, marketTitle or marketLastPrice, so a row the cache does not hold cannot
        // be built and has to be asked for instead. Walked rather than written through
        // `setQueriesData` because the reducer answers a KIND, not a value, and reading that
        // decision out of an updater would hide a side effect inside a pure cache write.
        //
        // Only this account's entries (`positionsKey`'s last part, #67, ADR-0142) — as #123's
        // `ownOrdersRefreshKeys` reads its own: an entry another account's `Me` keyed is never
        // patched or read again with this socket's event.
        const refetchKeys: (readonly unknown[])[] = [];
        let reopensMarket = false;
        for (const query of queryClient.getQueryCache().findAll({ queryKey: POSITIONS_KEY })) {
          if (query.queryKey[2] !== identity) continue;
          const held = queryClient.getQueryData<Position[]>(query.queryKey);
          // Read off the list as it stood BEFORE the patch below: 0 → 1 or more is the change.
          if (positionReopensMarket(held, event)) reopensMarket = true;
          // WHICH list this is, read off the key `positionsKey` built (`['positions', status, …]`).
          // Without it the reducer cannot tell an absence that is a GAP from one that is the
          // list's own definition, and every ordinary trade restarted both lists — see
          // `applyPositionEvent`. An unsuffixed root answers `undefined` and keeps the old path.
          const patch = applyPositionEvent(held, event, listStatusOf(query.queryKey));
          if (patch.kind === 'refetch') refetchKeys.push(query.queryKey);
          if (patch.kind === 'replace') {
            queryClient.setQueryData<Position[]>(query.queryKey, patch.positions);
          }
        }
        // The first kind of the RULE above (#67, ADR-0142 결정 2-2): the event carries no price.
        // MY left this market's room when the holding was sold out, so the buy back's
        // `market:tick` went by, and a holdings chunk that held it before (#300, ADR-0147: MY's
        // rows are `holdingMarketsKey` entries now) may still be inside `staleTime` — the chunk
        // `useHoldings` observes again would take it as fresh and value the holding at the price
        // from before its own fill. Marked stale here, that mount reads it once. Only the chunks
        // that name this market: the one on screen, which no longer does, is left alone. Once
        // per sold-out market bought back (`positionReopensMarket`), never for a market already
        // held at 1 or more.
        if (reopensMarket) {
          for (const query of holdingChunksToRead(queryClient, event.marketId)) {
            void restartQueries(queryClient, query.queryKey, sameChunk(query));
          }
        }
        // The order lists have no reducer and no event of their own (#123's 대기 주문, 주문 상세 and
        // their fills, 내 거래 too, all under `['orders']`): an `Order` carries its id, status,
        // filledQty, filledAmountCoin and the market's slug and title, none of which any
        // `user:` event does, so a row cannot be built and has to be asked for — the same answer
        // `market:trade` gives 체결 내역. Without it MY moved its balance and its holding
        // on this event and left the order list a row short until a focus or a reconnect.
        //
        // A SETTLING event is excluded because a settlement writes no order row at all, so the request could only answer what the list already holds. `refetchType`
        // stays at its default `'active'`, so every tab not showing 주문 이력 pays nothing and
        // is merely marked stale.
        // All but the wallet's live orders on screen (`positionRestartsOrder`, #69, ADR-0144 결정
        // 2-11): the wallet reads them for the lock alone, which this fill's `user:balance` already
        // carries (an entry off screen is only marked stale). Unless the wallet does not hold this
        // market (a buy another tab placed, heard of first by this fill): then one read, through
        // the book round's window, so it joins that room.
        if (wroteAnOrder(event)) {
          void restartQueries(queryClient, ORDERS_KEY, positionRestartsOrder);
          if (walletMissesMarket(queryClient, event.marketId, identity)) {
            refreshOwnOrders(event.marketId);
          }
          // 거래·정산 이력 on screen, left out above: through its window (#301, ADR-0148).
          refreshOrderHistory();
        }
        // 정산 기록 (#124, ADR-0143): the other half — a settlement wrote this holding's record, which
        // the event cannot build (no result, payout or times). Only this account's lists
        // (`ownSettlementKeys`), and only one on screen asks. Once per payout, not per holding
        // (`settlementRestart`, #34): the keys are read when the gate fires, so a list mounted
        // in between (the detail's, turned on by the payout's `market:status`) is included.
        if (wroteASettlement(event)) {
          settlementRestart.arm(() => {
            for (const key of ownSettlementKeys(queryClient, identity ?? undefined)) {
              void restartQueries(queryClient, key);
            }
          });
        }
        // The order panel's 매도 가능액 on that market (#66, ADR-0140): the holding moved, and so
        // may the part its resting sells lock. Only a mounted panel's query is asked again.
        // Read again here, so it leaves the book window (#67).
        sellableRotation.drop(event.marketId);
        void restartQueries(queryClient, marketSellableKey(event.marketId));
        // `restartQueries`, not a bare invalidation: a list that has answered nothing yet
        // would otherwise subscribe to the request it already has instead of issuing one,
        // and that request left before the trade this event announces — 보유 없음 on a
        // market the account just bought into. Lists that DO hold rows are refetched exactly
        // as before.
        for (const queryKey of refetchKeys) void restartQueries(queryClient, queryKey);
      },

      'user:notification': (raw: unknown) => {
        // As `user:balance`: the room is the handshake account's, so this is never another
        // account's event — only this account's, after the screen stopped being theirs.
        if (identity === null) return;
        if (!userNotificationEventSchema.safeParse(raw).success) return;
        // A signal with no state (#53, ADR-0157): the inbox changed, so the count beside MY and the
        // list where it is on screen are read again — through the window, never once per event.
        refreshNotifications();
      },
    } satisfies Record<RealtimeEventType, (raw: unknown) => void>;

    for (const [event, handler] of Object.entries(handlers)) socket.on(event, handler);

    return () => {
      rooms.detach(socket);
      socket.removeAllListeners();
      socket.disconnect();
      // No socket of this effect will resnapshot now; a rebuilt one sets its own debt.
      setResnapshotOwed(queryClient, null);
      // A trailing fills refetch belongs to the socket that earned it: firing it after the
      // teardown would invalidate on behalf of a connection this tab no longer has.
      for (const cancel of fillsPending.values()) cancel();
      fillsPending.clear();
      for (const cancel of bookPending.values()) cancel();
      bookPending.clear();
      ownOrdersPending?.();
      ownOrdersPending = null;
      ownOrders.clear();
      cancelBalanceHistory();
      balanceHistoryReads.abort();
      cancelOrderHistory();
      cancelNotifications();
      sellablePending?.();
      sellablePending = null;
      sellableRotation.clear();
      settlementRestart.cancel();
      themeRefresh.cancel();
      suggestionRefresh.cancel();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [identity, queryClient]);

  return <RealtimeContext value={registry}>{children}</RealtimeContext>;
}
