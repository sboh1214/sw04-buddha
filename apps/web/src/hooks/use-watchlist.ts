'use client';

import {
  type InfiniteData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryKey,
  type QueryState,
} from '@tanstack/react-query';
import { useMemo, useSyncExternalStore } from 'react';
import {
  type Me,
  type PriceAlertRule,
  type UpdatePriceAlertBody,
  type UpdateWatchBody,
  type WatchState,
  type WatchlistItem,
  api,
  isForAnotherAccount,
  unwrap,
} from '@/lib/api';
import type { CardWatch } from '@/lib/card-watch';
import {
  WATCHLIST_KEY,
  WATCHLIST_PAGES_KEY,
  type WatchlistFilters,
  cardWatchKey,
  watchStateKey,
  watchlistPagesKey,
} from '@/lib/market-keys';
import { restartQueries } from '@/lib/query-client';
import { useSession } from '@/lib/use-session';
import { beginWatchPress, finishWatchPress, watchPressesOnTheWire } from '@/lib/watch-presses';
import { ME_QUERY_KEY } from './use-me';

/**
 * 관심 시장 (#89, ADR-0064): MY's list, the home's 관심 시장 view (#63, ADR-0065) and the detail's
 * button. All are private — the root is in `PRIVATE_QUERY_ROOTS`, so none is ever dehydrated into
 * a page — and all wait for the session like `useOrderHistory` (use-my-history.ts): the routes
 * need the cookie, and a signed-out request would take a 401 the retry rule refuses to retry. The
 * button's state waits for the account the screen shows, which keys it (`watchStateKey`, ADR-0091).
 *
 * The query and mutation options are exported apart from the hooks so they can be tested under
 * the node runner (use-watchlist.test.ts), as use-phone-verification.ts does.
 */

/** Just enough of better-auth's session to say whether anybody is signed in (use-my-history.ts). */
type SessionLike = { user: unknown } | null;

/**
 * One page of `GET /me/watchlist`: the home grid's page shape (`MarketPage` — every row a
 * `MarketSummary` with the watch's 가격 변동 알림 switch, `priceAlert`), and the rule in force the
 * page's meta carries (#146, ADR-0183; 146-9 — null until both release settings are '승인됨').
 * Every page carries the same rule; MY reads the first's.
 */
export interface WatchlistPage {
  items: WatchlistItem[];
  nextCursor: string | null;
  priceAlertRule: PriceAlertRule | null;
}

/**
 * `GET /me/watchlist` in the order the filters name (newest watch first when they name none, as
 * MY's do), one page per 더 보기 press — the `orderHistoryQueryOptions` idiom. The
 * pages are `MarketSummary` rows in the home grid's page shape, so the realtime provider writes a
 * `market:tick` or a `market:status` into them as it does into `['markets', …]`, and the list's
 * `structuralSharing` (query-client.ts) keeps a late refetch from rolling a card back. The
 * provider's joins spread the rows and pages they rewrite, so a row's `priceAlert` and a page's
 * `priceAlertRule` (#146) ride through them. A filter left undefined is omitted rather than sent
 * empty: the API's query schema refuses a blank one.
 */
export function watchlistInfiniteQueryOptions(
  filters: WatchlistFilters = {},
  session?: SessionLike,
) {
  return {
    queryKey: watchlistPagesKey(filters),
    queryFn: async ({
      pageParam,
      signal,
    }: {
      pageParam: string | undefined;
      signal: AbortSignal;
    }): Promise<WatchlistPage> => {
      const { data, meta } = unwrap(
        await api.GET('/api/v1/me/watchlist', {
          signal,
          params: {
            query: {
              ...(filters.status === undefined ? {} : { status: filters.status }),
              ...(filters.category === undefined ? {} : { category: filters.category }),
              ...(filters.sort === undefined ? {} : { sort: filters.sort }),
              ...(pageParam === undefined ? {} : { cursor: pageParam }),
            },
          },
        }),
      );
      return { items: data, nextCursor: meta.nextCursor, priceAlertRule: meta.priceAlertRule };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: WatchlistPage) => last.nextCursor ?? undefined,
    enabled: session != null,
  };
}

/**
 * MY's 관심 시장 list (`{}`) and the home's 관심 시장 view (`watchlistViewFilters`, lib/home-view.ts:
 * open markets, a category, the order picked) — one hook, so a change to its options reaches both
 * screens. `isPending` covers the session lookup too, as `useOrderHistory` does; the home's view
 * waits on it (`WatchlistViewList`, app/market-list.tsx).
 */
export function useWatchlist(filters: WatchlistFilters = {}) {
  const { data: session, isPending: sessionPending } = useSession();
  const query = useInfiniteQuery(watchlistInfiniteQueryOptions(filters, session));
  return {
    ...query,
    isPending: sessionPending || (session != null && query.isPending),
    isLoggedIn: session != null,
  };
}

/**
 * `GET /me/watchlist/:marketId`: whether the caller watches this market, its 가격 변동 알림 and the
 * rule in force (#146) — kept under the account the screen shows (`accountId`, the `Me` it was
 * drawn from: `watchStateKey`), and read only once that account is known, so never for a visitor.
 * The detail's 관심 등록 button and its 가격 변동 알림 switch read the one entry: no second request.
 */
export function watchStateQueryOptions(marketId: string, accountId: string | undefined) {
  const id = marketId.toLowerCase();
  return {
    queryKey: watchStateKey(id, accountId),
    queryFn: async (): Promise<WatchState> =>
      unwrap(
        await api.GET('/api/v1/me/watchlist/{marketId}', { params: { path: { marketId: id } } }),
      ).data,
    enabled: accountId !== undefined,
  };
}

/** What a press sends: the market, the state to set, and the account the screen shows. */
export interface WatchVariables extends UpdateWatchBody {
  marketId: string;
}

/**
 * The watch presses' mutation key: the detail's 가격 변동 알림 switch waits while one of its market
 * is on the wire (`useWatchPressPending`) — a switch press racing a watch could reach the server
 * first and be refused as not watched.
 */
export const WATCH_MUTATION_KEY = [...WATCHLIST_KEY, 'watch'] as const;

async function putWatch({ marketId, ...body }: WatchVariables): Promise<WatchState> {
  return unwrap(
    await api.PUT('/api/v1/me/watchlist/{marketId}', {
      params: { path: { marketId: marketId.toLowerCase() } },
      body,
    }),
  ).data;
}

/**
 * What `onMutate` hands to the rollback: the state entry as it was before the press
 * (`getQueryState`), `undefined` when there was none.
 */
interface WatchSnapshot {
  entry: QueryState<WatchState> | undefined;
  card: CardWatch | undefined;
}

/**
 * Puts a state entry that held no state back to what its reads had answered before the press
 * (its first read failed): no data, that read's error and its answer counts. Not
 * `resetQueries`: a reset zeroes the counts, so the button — whose placeholder is for before the
 * first answer (`watchButtonView`) — would swap the toggle a keyboard user just pressed for the
 * placeholder and drop the focus. The fetch fields are left alone: a read started meanwhile owns
 * them. With no entry before the press there is nothing to put back, and the optimistic one goes.
 */
function restoreRead(
  queryClient: QueryClient,
  key: QueryKey,
  entry: QueryState<WatchState> | undefined,
) {
  if (entry === undefined) {
    queryClient.removeQueries({ queryKey: key, exact: true });
    return;
  }
  const { data, dataUpdatedAt, dataUpdateCount, error, errorUpdatedAt, errorUpdateCount, status } =
    entry;
  queryClient.getQueryCache().find<WatchState>({ queryKey: key, exact: true })?.setState({
    data,
    dataUpdatedAt,
    dataUpdateCount,
    error,
    errorUpdatedAt,
    errorUpdateCount,
    status,
  });
}

function withoutWatch(held: InfiniteData<WatchlistPage>, id: string) {
  let changed = false;
  const pages = held.pages.map((page) => {
    if (!page.items.some((row) => row.id === id)) return page;
    changed = true;
    return { ...page, items: page.items.filter((row) => row.id !== id) };
  });
  return changed ? { ...held, pages } : held;
}

/**
 * Fence pre-write reads even on inactive lists. Cancel an ordinary refresh
 * before invalidating it, retaining live data: cancel's default rollback
 * predates direct socket setState patches. A 더 보기 instead owns a requested
 * page. Keep that read and remove a confirmed unwatch again from the old
 * pages it carries forward. Never resume work on a replaced account or query.
 */
async function holdWatchlistPages(client: QueryClient, variables: WatchVariables, remove: boolean) {
  const owner = () => client.getQueryData<Me>(ME_QUERY_KEY)?.id;
  if (owner() === undefined) {
    await client.invalidateQueries({ queryKey: WATCHLIST_PAGES_KEY, refetchType: 'none' });
    return;
  }
  const cache = client.getQueryCache();
  const id = variables.marketId.toLowerCase();
  await Promise.all(
    cache.findAll({ queryKey: WATCHLIST_PAGES_KEY }).map(async (query) => {
      while (owner() === variables.expectedAccountId && cache.get(query.queryHash) === query) {
        const { fetchStatus, fetchMeta } = query.state;
        const held = query.state.data as InfiniteData<WatchlistPage> | undefined;
        const more = fetchStatus !== 'idle' && fetchMeta?.fetchMore ? query.promise : undefined;
        if (fetchStatus !== 'idle' && !more) void query.cancel({ revert: true });
        const data = remove && held ? withoutWatch(held, id) : held;
        if (data !== query.state.data) query.setState({ data });
        query.invalidate();
        if (!more) return;
        await more.catch(() => undefined);
      }
    }),
  );
}

/**
 * `PUT /me/watchlist/:marketId` as mutation options, optimistic:
 *
 * - `onMutate` cancels a state read in flight (it may have left before this write and would land
 *   after it with the old state), keeps what the cache held, and writes the state being asked for,
 *   so the button moves on the press.
 * - success writes the server's answer; failure puts back what was held — or, when nothing was
 *   held (the press came after a failed read), the failed read itself (`restoreRead`), so the
 *   entry is not left showing a write that did not happen and the toggle keeps its focus while
 *   the state is read again. A refusal as another account also asks for the session again
 *   (`onSessionChanged`), as the verification and time-zone writes do.
 * - unless the account changed, the list and this market's state are invalidated: the list's membership changed
 *   (it is usually not mounted here, so that only marks it stale for MY), and the state is read
 *   again so the screen ends on the server's word, whatever the answer was.
 *
 * Every write is into the state of the account the press was sent for — the `expectedAccountId`
 * the server compared with the cookie, and the account of the entry the toggle drew
 * (`watchStateKey`): a press whose answer lands after the tab switched accounts writes nothing
 * into the state another account's screen draws. A mismatch leaves unscoped reads to
 * SessionCacheGuard after it has switched accounts.
 */
export function updateWatchOptions(
  queryClient: QueryClient,
  onSessionChanged: () => void,
  put: (variables: WatchVariables) => Promise<WatchState> = putWatch,
) {
  const keyOf = ({ marketId, expectedAccountId }: WatchVariables) =>
    watchStateKey(marketId, expectedAccountId);
  const cardKey = ({ marketId, expectedAccountId }: WatchVariables) =>
    cardWatchKey(marketId, expectedAccountId);
  // The detail and every list share the write. Never copy a partial card read
  // into the detail or touch another account's stars.
  const setStar = (variables: WatchVariables, data: CardWatch) =>
    queryClient.setQueriesData<CardWatch>({ queryKey: cardKey(variables), exact: true }, data);
  const settle = async (variables: WatchVariables, remove: boolean) => {
    const owner = queryClient.getQueryData<Me>(ME_QUERY_KEY)?.id;
    if (owner !== undefined && owner !== variables.expectedAccountId) return;
    await Promise.all([
      holdWatchlistPages(queryClient, variables, remove),
      queryClient.invalidateQueries({ queryKey: keyOf(variables), exact: true }),
    ]);
  };
  return {
    mutationKey: WATCH_MUTATION_KEY,
    mutationFn: put,
    onMutate: async (variables: WatchVariables): Promise<WatchSnapshot> => {
      beginWatchPress(queryClient, variables);
      const key = keyOf(variables);
      const star = cardKey(variables);
      await Promise.all([
        queryClient.cancelQueries({ queryKey: key, exact: true }),
        queryClient.cancelQueries({ queryKey: star, exact: true }),
      ]);
      const entry = queryClient.getQueryState<WatchState>(key);
      const card = queryClient.getQueryData<CardWatch>(star);
      if (card) setStar(variables, { watched: variables.watched });
      queryClient.setQueryData<WatchState>(
        key,
        optimisticWatchState(entry?.data, variables.watched),
      );
      return { entry, card };
    },
    onSuccess: async (state: WatchState, variables: WatchVariables) => {
      // A newly mounted list may have started a batch during the write. Only
      // cancel this market; the rest of that batch must still reach its cards.
      await queryClient.cancelQueries({ queryKey: cardKey(variables), exact: true });
      setStar(variables, { watched: state.watched });
      queryClient.setQueryData<WatchState>(keyOf(variables), state);
      await settle(variables, !state.watched);
    },
    onError: async (
      error: Error,
      variables: WatchVariables,
      snapshot: WatchSnapshot | undefined,
    ) => {
      // No snapshot: `onMutate` did not finish, so no optimistic state was written.
      if (snapshot !== undefined) {
        if (snapshot.card) setStar(variables, snapshot.card);
        const previous = snapshot.entry?.data;
        if (previous === undefined) {
          restoreRead(queryClient, keyOf(variables), snapshot.entry);
        } else {
          queryClient.setQueryData<WatchState>(keyOf(variables), previous);
        }
      }
      if (isForAnotherAccount(error)) {
        onSessionChanged();
        return;
      }
      await Promise.all([
        settle(variables, false),
        restartQueries(queryClient, cardKey(variables)),
      ]);
    },
    onSettled: async (
      _state: WatchState | undefined,
      error: Error | null,
      variables: WatchVariables,
    ) => {
      const owner = queryClient.getQueryData<Me>(ME_QUERY_KEY)?.id;
      const current = owner === variables.expectedAccountId && !isForAnotherAccount(error);
      if (finishWatchPress(queryClient, variables) && current) {
        await queryClient.invalidateQueries(
          { queryKey: WATCHLIST_PAGES_KEY },
          { cancelRefetch: false },
        );
      }
    },
  };
}

/**
 * The state a watch press draws before its answer (#146, ADR-0183): the watch asked for; the
 * 가격 변동 알림 switch kept only by a repeated watch — the server keeps the row, and its flag, on a
 * watch of a watched market — and off on a new watch (146-2: a new row starts off) or an unwatch
 * (the row is gone); and the rule as last read, which a watch does not change.
 */
export function optimisticWatchState(
  previous: WatchState | undefined,
  watched: boolean,
): WatchState {
  return {
    watched,
    priceAlert: watched && previous?.watched === true ? previous.priceAlert : false,
    priceAlertRule: previous?.priceAlertRule ?? null,
  };
}

/**
 * The detail's button: the state of one market for the account the screen shows (`accountId`, the
 * `Me` it was drawn from — which a press sends as `expectedAccountId`), and its toggle. Never the
 * session's account: in the render between the session naming another account and
 * SessionCacheGuard's reset the session already says B while the toggle still shows A's state, and
 * a press naming B would set B's watch to the opposite of A's (ADR-0091). So it offers no account
 * of its own; the state waits for that account to be known, and `sessionPending` and `signedIn`
 * only say whether anybody is signed in (`watchButtonView`).
 */
export function useWatch(marketId: string, accountId: string | undefined) {
  const queryClient = useQueryClient();
  const { data: session, isPending: sessionPending, refetch: refetchSession } = useSession();
  const state = useQuery(watchStateQueryOptions(marketId, accountId));
  const toggle = useMutation(updateWatchOptions(queryClient, () => void refetchSession()));
  return { state, toggle, sessionPending, signedIn: session != null };
}

// ---- 가격 변동 알림 (#146, ADR-0183; 146-2·146-8·146-12) -------------------------------------------

/** What a press of the 가격 변동 알림 switch sends: the market, the switch, the account on screen. */
export interface PriceAlertVariables extends UpdatePriceAlertBody {
  marketId: string;
}

async function putPriceAlert({ marketId, ...body }: PriceAlertVariables): Promise<WatchState> {
  return unwrap(
    await api.PUT('/api/v1/me/watchlist/{marketId}/price-alert', {
      params: { path: { marketId: marketId.toLowerCase() } },
      body,
    }),
  ).data;
}

/**
 * The watchlist pages with the row of `marketId` holding `priceAlert`: the pages as they were (the
 * same object) when no row has that id or it says so already, so a write that changed nothing
 * costs no render.
 */
export function withRowPriceAlert(
  held: InfiniteData<WatchlistPage> | undefined,
  marketId: string,
  priceAlert: boolean,
): InfiniteData<WatchlistPage> | undefined {
  if (held === undefined) return held;
  const id = marketId.toLowerCase();
  let changed = false;
  const pages = held.pages.map((page) => {
    if (!page.items.some((item) => item.id === id && item.priceAlert !== priceAlert)) return page;
    changed = true;
    return {
      ...page,
      items: page.items.map((item) => (item.id === id ? { ...item, priceAlert } : item)),
    };
  });
  return changed ? { ...held, pages } : held;
}

/**
 * `PUT /me/watchlist/:marketId/price-alert` as mutation options — not optimistic in the cache: the
 * switch keeps the state asked for itself until the answer lands (price-alert-switch.tsx), so no
 * other screen draws a write that may not happen.
 *
 * - success writes the server's answer into the state of the account the press named
 *   (`watchStateKey(marketId, expectedAccountId)` — the detail's switch) and the row's `priceAlert`
 *   into every watchlist page (MY's tab and preview), then reads both again so every screen ends on
 *   the server's word;
 * - a refusal as another account asks for the session again (`onSessionChanged`) and writes and
 *   reads nothing: that account's state is not the cookie's, and SessionCacheGuard redraws the
 *   screen (ADR-0091);
 * - any other failure — the market unwatched in another tab, its close come — writes nothing and
 *   reads both again, so the switch's place follows the server (hidden when it is no longer
 *   watched or past its close).
 */
export function updatePriceAlertOptions(
  queryClient: QueryClient,
  onSessionChanged: () => void,
  put: (variables: PriceAlertVariables) => Promise<WatchState> = putPriceAlert,
) {
  const keyOf = ({ marketId, expectedAccountId }: PriceAlertVariables) =>
    watchStateKey(marketId, expectedAccountId);
  const settle = async (variables: PriceAlertVariables) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: WATCHLIST_PAGES_KEY }),
      queryClient.invalidateQueries({ queryKey: keyOf(variables), exact: true }),
    ]);
  };
  return {
    mutationFn: put,
    onSuccess: async (state: WatchState, variables: PriceAlertVariables) => {
      queryClient.setQueryData<WatchState>(keyOf(variables), state);
      queryClient.setQueriesData<InfiniteData<WatchlistPage>>(
        { queryKey: WATCHLIST_PAGES_KEY },
        (held) => withRowPriceAlert(held, variables.marketId, state.priceAlert),
      );
      await settle(variables);
    },
    onError: async (error: Error, variables: PriceAlertVariables) => {
      if (isForAnotherAccount(error)) {
        onSessionChanged();
        return;
      }
      await settle(variables);
    },
  };
}

/**
 * One market's 가격 변동 알림 switch, on the detail or on a MY card: its write, naming the account
 * the screen shows (`accountId` — the press sends it as `expectedAccountId`, never the session's,
 * ADR-0091). The state it draws is the detail's `useWatch` read or MY's row, so this reads nothing.
 */
export function usePriceAlert() {
  const queryClient = useQueryClient();
  const { refetch: refetchSession } = useSession();
  return useMutation(updatePriceAlertOptions(queryClient, () => void refetchSession()));
}

/**
 * Whether a watch press of `marketId` is on the wire in this tab — the detail's 관심 등록 button's,
 * a component apart from the switch — so the switch waits for it (`priceAlertView`'s `saving`).
 */
export function useWatchPressPending(marketId: string, accountId?: string): boolean {
  const client = useQueryClient();
  const presses = useMemo(
    () => watchPressesOnTheWire(client, marketId, accountId),
    [client, marketId, accountId],
  );
  return useSyncExternalStore(presses.subscribe, presses.pending, () => false);
}
