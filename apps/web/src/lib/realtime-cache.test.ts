import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  TICKS_MAX_POINTS,
  type MarketBookEvent,
  type MarketTickEvent,
  type MarketTradeEvent,
  type UserBalanceEvent,
  type UserPositionEvent,
} from '@buddha/shared';
import { InfiniteQueryObserver, QueryObserver, hydrate } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { createAccountHandshake } from '@/components/realtime/account-handshake';
import { ME_QUERY_KEY, storeBalanceEvent } from '@/hooks/use-me';
import { positionsKey } from '@/hooks/use-portfolio';
import { balanceHistoryRound } from '@/hooks/use-wallet';
import { MEMBER_CORRECTIONS_KEY } from '@/hooks/use-reconciliation-corrections';
import { memberCorrection } from '@/test/reconciliation-corrections';
import { positionFixture } from '@/test/positions';
import { SRC } from '@/test/screen-text';
import {
  api,
  type Market,
  type MarketSummary,
  type Me,
  type Position,
  type PriceSeries,
} from './api';
import {
  DEFAULT_MARKET_FILTERS,
  MARKETS_KEY,
  WATCHLIST_PAGES_KEY,
  watchlistPagesKey,
  watchStateKey,
  POSITIONS_KEY,
  dehydratePublic,
  holdingMarketsKey,
  marketKey,
  marketsKey,
  ticksKey,
} from './market-keys';
import { DEFAULT_TICK_RANGE, appendTickToSeries, applyLiveFill, isClosedWindow } from './ticks';
import {
  type MarketPages,
  applyBalanceEvent,
  applyPositionEvent,
  applyTick,
  applyToPages,
  BalanceOrder,
  holdingChunksToRead,
  positionReopensMarket,
  sameChunk,
} from './market-live';
import { MY_MARKET_DISPUTE_KEY, myMarketDisputeKey } from './disputes';
import { chartLayout } from './chart';
import { cardLabels } from './market-card';
import { applyCardBookSnapshot, cardBookRecovery, noteCardRoomGap } from './market-depth-live';
import { getQueryClient, restartQueries } from './query-client';

/** The account a positions list is keyed by (#67, ADR-0142). */
const TEST_ACCOUNT = 'a1e1c0de-0000-4000-8000-000000000001';

/**
 * The reducers of market-live.ts driven through a real QueryClient, because the contracts that
 * matter are the client's: an updater that answers `undefined` must not write, and the
 * `structuralSharing` defaults registered in query-client.ts must survive every path a value
 * can enter the cache by. Nothing here renders — TanStack Query itself runs fine under node.
 *
 * `getQueryClient()` answers a FRESH client on every call here (`isServer` is true with no
 * `window`), which is exactly what a per-test client needs and, more to the point, means these
 * tests exercise the defaults the app actually ships rather than a copy of them.
 */

const ID = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
const OTHER_ID = '9c858901-8a57-4791-81fe-4c455b099bc9';
const THIRD_ID = 'b7c9a1d2-6f34-4e58-9b0a-2d1e5f8c7a46';

const summary: MarketSummary = {
  representativeTheme: null,
  series: null,
  id: ID,
  slug: 'rate-cut-2026',
  title: '기준금리 인하?',
  category: { slug: 'economy', nameKo: '경제' },
  imageUrl: null,
  status: 'open',
  judgementDelayed: false,
  disputeUnderReview: false,
  lastPrice: 50,
  lastFillAt: '2026-09-07T00:00:00.000Z',
  volumeCoin: '120000',
  tradeCount: 10,
  traderCount: 4,
  statsRevision: '10',
  closeAt: '2026-10-01T00:00:00.000Z',
  openAt: '2026-09-01T00:00:00.000Z',
  scheduledOpenAt: '2026-09-01T00:00:00.000Z',
  resolvedResult: null,
  judgementVersion: null,
  disputeDeadline: null,
  disputeOpen: false,
  // The `opened` event: the key `joinMarket` orders the status group by (M5).
  statusEventId: '2',
  createdAt: '2026-08-30T00:00:00.000Z',
};

const snapshot: Market = {
  ...summary,
  lastPrice24hAgo: null,
  description: '배경',
  backgroundLinks: [],
  yesExplanation: '',
  noExplanation: '',
  judgementAsOf: '',
  disputeWindowMinutes: null,
  yesCondition: '한국은행 발표 기준.',
  noCondition: '',
  eventDeadline: '2026-11-30T00:00:00.000Z',
  primarySource: null,
  fallbackSources: [],
  fallbackCondition: '',
  longDelayDays: 14,
  delayHandling: '',
  scheduledOpenAt: '2026-10-01T00:00:00.000Z',
  scheduledAnnouncementAt: null,
  scheduledJudgementAt: '2026-12-01T00:00:00.000Z',
  judgementTimeZone: 'Asia/Seoul',
  resolvedAt: null,
  settledAt: null,
  tags: [],
  ruleVersion: 1,
  judgingRecord: {
    versions: [],
    pauses: [],
    delays: [],
    disputes: { total: 0, byVersion: [], decisions: [] },
    cancellation: null,
    payoutDelayed: false,
    correction: null,
  },
  ruleVersions: [],
  // No 판정 지연 기록 (#142): not reading 판정 지연.
  judgementDelay: null,
};

const card: MarketSummary = { ...summary };
const otherCard: MarketSummary = { ...card, id: OTHER_ID, slug: 'other' };

const tick = (patch: Partial<MarketTickEvent> = {}): MarketTickEvent => ({
  type: 'market:tick',
  marketId: ID,
  lastPrice: 63,
  volumeCoin: '130000',
  tradeCount: 11,
  traderCount: 5,
  statsRevision: String(patch.tradeCount ?? 11),
  fillId: String(patch.tradeCount ?? 11),
  quantity: 5,
  ts: '2026-09-07T00:00:00.000Z',
  ...patch,
});

function trade(fillId: string, price: number, qty: number): MarketTradeEvent {
  return {
    type: 'market:trade',
    marketId: ID,
    fillId,
    ts: tick().ts,
    outcome: 'NO',
    qty,
    yesPriceCoin: price,
    priceCoin: 100 - price,
    amountCoin: String(qty * (100 - price)),
  };
}

const balance: UserBalanceEvent = {
  type: 'user:balance',
  availableCoin: '80000',
  lockedCoin: '1200',
  ledgerEntryId: '9',
  ts: '2026-09-07T00:00:00.000Z',
};

const me: Me = {
  id: 'user-1',
  email: 'a@example.com',
  emailVerified: true,
  profile: {
    publicId: 'k7m2p9qx4z',
    nickname: '테스터',
    role: 'user',
    createdAt: '2026-08-01T00:00:00.000Z',
    timeZone: null,
    nicknameChangeAvailableAt: null,
    interestCategoryIds: [],
    bio: null,
    imageUrl: null,
  },
  balance: { availableCoin: '100000', lockedCoin: '0' },
  linkedAccounts: [],
  verification: null,
  startGrant: null,
  firstOrderPlaced: false,
  onboarding: {
    consent: false,
    verification: false,
    nickname: false,
    completed: false,
    interests: false,
    nextStep: 'consent',
    consents: [],
  },
};

/** The series as the server answered it a moment BEFORE the trade the tick announces. */
const seriesBeforeTrade: PriceSeries = {
  resolution: '1m',
  bucketSeconds: 3600,
  from: '2026-09-06T00:00:00.000Z',
  to: '2026-09-06T23:00:00.000Z',
  truncated: false,
  // The same counter the market snapshot carries, so the `tick()` above (11) supersedes it —
  // the ordering `appendTickToSeries` and `joinSeries` both read.
  tradeCount: 10,
  // Read where its window ends: open, so live points join it (`isClosedWindow`).
  asOf: '2026-09-06T23:00:00.000Z',
  points: [{ ts: '2026-09-06T23:00:00.000Z', pYesBp: 5000, fillId: '10', quantity: 2 }],
};

/** The row as a snapshot taken before the trade carries it. */
const beforeTrade: Position = positionFixture({
  marketId: ID,
  marketSlug: summary.slug,
  marketTitle: summary.title,
  marketLastPrice: 50,
  qty: 10,
  version: 3,
  updatedAt: '2026-09-06T00:00:00.000Z',
});

/** The `user:position` that carries the trade the snapshot above is missing. */
const traded: UserPositionEvent = {
  type: 'user:position',
  marketId: ID,
  outcome: 'YES',
  qty: 14,
  costBasisCoin: '7000',
  realizedPnlCoin: '0',
  settled: false,
  version: 4,
  ts: '2026-09-07T00:00:00.000Z',
};

/** The infinite-list shape: the last page ends the list, and the first page has no cursor. */
const pagesOf = (...pages: MarketSummary[][]): MarketPages => ({
  pages: pages.map((items, index) => ({
    items,
    nextCursor: index === pages.length - 1 ? null : `cursor-${String(index)}`,
  })),
  pageParams: [undefined, ...pages.slice(1).map((_page, index) => `cursor-${String(index)}`)],
});

describe('the market detail cache', () => {
  it('does not let a refetch that started before a trade roll the probability back', async () => {
    // THE RACE, and it has nothing to do with sockets: refetchOnWindowFocus and
    // refetchOnReconnect are on, so a request that left before the trade committed lands after
    // the tick was applied and carries the older stats. The join is what makes it harmless.
    const queryClient = getQueryClient();
    let answer: Market = snapshot;
    let fetches = 0;
    const observer = new QueryObserver<Market>(queryClient, {
      queryKey: marketKey(ID),
      queryFn: () => {
        fetches += 1;
        return Promise.resolve(answer);
      },
      retry: false,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      await observer.refetch();
      queryClient.setQueryData<Market>(marketKey(ID), (held) => applyTick(held, tick()));
      // The in-flight answer: one trade behind on every stat, and news only about the title.
      answer = { ...snapshot, title: '10월 기준금리 인하?' };
      await observer.refetch();

      const data = observer.getCurrentResult().data;
      expect(data?.lastPrice).toBe(63);
      expect(data?.volumeCoin).toBe('130000');
      expect(data?.tradeCount).toBe(11);
      expect(data?.title).toBe('10월 기준금리 인하?');
      expect(fetches).toBe(2);
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  it('serves the hydrated snapshot and takes a tick without asking the API', () => {
    // What the detail page does on first paint: the server seeded the market, so the socket's
    // first event has to land on the hydrated entry rather than trigger a load (PLAN 11.5).
    const serverClient = getQueryClient();
    serverClient.setQueryData<Market>(marketKey(ID), snapshot);
    const queryClient = getQueryClient();
    hydrate(queryClient, dehydratePublic(serverClient));

    let fetches = 0;
    const observer = new QueryObserver<Market>(queryClient, {
      queryKey: marketKey(ID),
      queryFn: () => {
        fetches += 1;
        return Promise.resolve(snapshot);
      },
      retry: false,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      expect(observer.getCurrentResult().data?.lastPrice).toBe(snapshot.lastPrice);

      queryClient.setQueryData<Market>(marketKey(ID), (held) => applyTick(held, tick()));

      expect(observer.getCurrentResult().data?.lastPrice).toBe(63);
      expect(fetches).toBe(0);
    } finally {
      unsubscribe();
      queryClient.clear();
      serverClient.clear();
    }
  });

  it('leaves dataUpdatedAt alone when the tick is not newer than what is held', () => {
    // The undefined-updater contract: a duplicate delivery must not restart staleTime, or a
    // busy market would keep its entry permanently fresh and never reconcile with the API.
    const queryClient = getQueryClient();
    queryClient.setQueryData<Market>(marketKey(ID), snapshot);
    const before = queryClient.getQueryState(marketKey(ID))?.dataUpdatedAt;
    const held = queryClient.getQueryData<Market>(marketKey(ID));
    expect(before).toBeGreaterThan(0);

    queryClient.setQueryData<Market>(marketKey(ID), (row) =>
      applyTick(row, tick({ tradeCount: snapshot.tradeCount })),
    );

    expect(queryClient.getQueryState(marketKey(ID))?.dataUpdatedAt).toBe(before);
    expect(queryClient.getQueryData<Market>(marketKey(ID))).toBe(held);
    queryClient.clear();
  });
});

describe('the market list caches', () => {
  it('patches every filter holding the market and leaves the other pages untouched', () => {
    const queryClient = getQueryClient();
    const recommended = marketsKey(DEFAULT_MARKET_FILTERS);
    const byNewest = marketsKey({ ...DEFAULT_MARKET_FILTERS, sort: 'newest' });
    queryClient.setQueryData<MarketPages>(recommended, pagesOf([card], [otherCard]));
    queryClient.setQueryData<MarketPages>(byNewest, pagesOf([otherCard, card]));
    const untouched = queryClient.getQueryData<MarketPages>(recommended)?.pages[1];
    expect(untouched?.items[0]?.id).toBe(OTHER_ID);

    queryClient.setQueriesData<MarketPages>({ queryKey: MARKETS_KEY }, (held) =>
      applyToPages(held, (row) => applyTick(row, tick())),
    );

    const recommendedPages = queryClient.getQueryData<MarketPages>(recommended);
    const newestPages = queryClient.getQueryData<MarketPages>(byNewest);
    expect(recommendedPages?.pages[0]?.items[0]?.lastPrice).toBe(63);
    expect(newestPages?.pages[0]?.items[1]?.lastPrice).toBe(63);
    // Under 추천 it is still the first card, so only its own page was rebuilt.
    expect(recommendedPages?.pages[1]).toBe(untouched);
    queryClient.clear();
  });

  it('writes nothing at all for a market no cached page holds', () => {
    const queryClient = getQueryClient();
    const recommended = marketsKey(DEFAULT_MARKET_FILTERS);
    queryClient.setQueryData<MarketPages>(recommended, pagesOf([card], [otherCard]));
    const before = queryClient.getQueryState(recommended)?.dataUpdatedAt;
    const held = queryClient.getQueryData<MarketPages>(recommended);

    queryClient.setQueriesData<MarketPages>({ queryKey: MARKETS_KEY }, (pages) =>
      applyToPages(pages, (row) => applyTick(row, tick({ marketId: THIRD_ID }))),
    );

    expect(queryClient.getQueryState(recommended)?.dataUpdatedAt).toBe(before);
    expect(queryClient.getQueryData<MarketPages>(recommended)).toBe(held);
    queryClient.clear();
  });
});

describe('live card asks (#453)', () => {
  const roots = [MARKETS_KEY, WATCHLIST_PAGES_KEY] as const;
  const home = marketsKey(DEFAULT_MARKET_FILTERS);
  const watch = watchlistPagesKey({});
  const latest = { ...card, bestAsks: { yes: 61, no: 47 } };
  const quotes = (yes: number | null, no: number | null): MarketBookEvent => ({
    type: 'market:book',
    marketId: ID,
    ts: '2026-09-07T00:01:00.000Z',
    snapshot: {
      marketId: ID,
      readStartedAt: '2026-09-07T00:01:00.000Z',
      asOf: '2026-09-07T00:01:00.000Z',
      marketRejectReason: null,
      contracts: (['YES', 'NO'] as const).map((outcome) => {
        const price = outcome === 'YES' ? yes : no;
        return {
          outcome,
          asks: price === null ? [] : [{ priceCoin: price, qty: 2 }],
          bids: [],
          bestAskCoin: price,
          bestBidCoin: null,
        };
      }),
    },
  });

  it('patches both mounted and offscreen public and watchlist rows without requests or renewing list freshness', () => {
    const client = getQueryClient();
    const pages = pagesOf([latest], [otherCard]);
    const offscreen = marketsKey({ sort: 'newest' });
    const state = watchStateKey(ID, TEST_ACCOUNT);
    client.setQueryData(state, { watched: true });
    for (const key of [home, watch, offscreen]) client.setQueryData(key, pages);
    const fetch = vi.fn(() => Promise.resolve(pages));
    const observers = [home, watch].map(
      (queryKey) => new QueryObserver(client, { queryKey, queryFn: fetch }),
    );
    const unsub = observers.map((observer) => observer.subscribe(() => undefined));
    try {
      const updatedAt = client.getQueryState(home)?.dataUpdatedAt;
      const offscreenAt = client.getQueryState(offscreen)?.dataUpdatedAt;
      const send = (event: MarketBookEvent) => applyCardBookSnapshot(client, event, roots);
      send(quotes(66, null));
      for (const observer of observers) {
        const data = observer.getCurrentResult().data;
        expect(data?.pages[0]?.items[0]).toEqual({ ...latest, bestAsks: { yes: 66, no: null } });
        expect(data?.pages[1]).toBe(pages.pages[1]);
      }
      expect(client.getQueryState(home)?.dataUpdatedAt).toBe(updatedAt);
      expect(client.getQueryData(offscreen)).toEqual(client.getQueryData(home));
      expect(client.getQueryState(offscreen)?.dataUpdatedAt).toBe(offscreenAt);
      const held = client.getQueryData(home);
      send(quotes(66, null));
      send({ ...quotes(62, 39), snapshot: undefined });
      send({ ...quotes(60, 44), marketId: OTHER_ID });
      expect(client.getQueryData(home)).toBe(held);
      send(quotes(null, null));
      const first = () => client.getQueryData<MarketPages>(home)?.pages[0]?.items[0];
      expect(first()?.bestAsks).toEqual({ yes: null, no: null });
      const closed = quotes(null, null);
      closed.snapshot!.marketRejectReason = 'closed';
      send(closed);
      expect(first()?.bestAsks).toBeUndefined();
      expect(client.getQueryData(offscreen)).toEqual(client.getQueryData(home));
      expect(client.getQueryData(state)).toEqual({ watched: true });
      expect(client.getQueryCache().getAll()).toHaveLength(4);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      unsub.forEach((stop) => stop());
      client.clear();
    }
  });

  const cardAnswer = (...rows: MarketSummary[]) =>
    ({ data: { data: rows, meta: { nextCursor: null } }, response: new Response() }) as never;

  it('recovers the true opening time after a scheduled card opens even if the book arrives first (#455)', async () => {
    const client = getQueryClient();
    const refresh = cardBookRecovery(client, roots);
    const justOpened = { ...card, openAt: null, scheduledOpenAt: '2026-08-16T00:00:00Z' };
    const pages = pagesOf([justOpened, otherCard]);
    client.setQueryData(home, pages);
    const opened = { ...latest, operatorRecommendation: { slot: null, expiresAt: card.closeAt } };
    const get = vi.spyOn(api, 'GET').mockResolvedValue(cardAnswer(opened));
    const stop = new QueryObserver(client, {
      queryKey: home,
      queryFn: () => Promise.resolve(pages),
    }).subscribe(() => undefined);
    try {
      refresh.request(ID);
      refresh.opened(ID);
      refresh.opened(OTHER_ID); // a repeat can announce a deadline extension
      refresh.cancel(ID);
      applyCardBookSnapshot(client, quotes(70, null), roots);
      const current = () => client.getQueryData<MarketPages>(home)?.pages[0]?.items[0];
      await vi.waitFor(() => expect(current()?.openAt).toBe(opened.openAt));
      expect(current()?.operatorRecommendation).toEqual(opened.operatorRecommendation);
      expect(current()?.bestAsks).toEqual({ yes: 70, no: null });
      expect(get).toHaveBeenCalledExactlyOnceWith('/api/v1/markets', {
        params: { query: { ids: [ID, OTHER_ID] } },
      });
    } finally {
      get.mockRestore();
      stop();
      refresh.clear();
      client.clear();
    }
  });

  it('updates a known open deadline on a repeated revision, even after the complete book supersedes the ask read', async () => {
    const client = getQueryClient();
    const refresh = cardBookRecovery(client, roots);
    const selected = {
      ...latest,
      operatorRecommendation: { slot: 1, expiresAt: '2026-10-02T12:00:00.000Z' },
    };
    const extended = { ...selected, closeAt: '2026-10-02T12:00:00.000Z' };
    const resumed = { ...otherCard, statusEventId: '5' };
    const pages = pagesOf([selected, resumed]);
    const late = { ...otherCard, closeAt: extended.closeAt };
    client.setQueryData(home, pages);
    client.setQueryData(watch, pages);
    const get = vi.spyOn(api, 'GET').mockResolvedValue(cardAnswer(extended, late));
    const stop = new QueryObserver(client, {
      queryKey: home,
      queryFn: () => Promise.resolve(pages),
    }).subscribe(() => undefined);
    try {
      const before = Date.parse('2026-09-30T12:00:00Z');
      expect(cardLabels(selected, before)).toContain('closing');
      refresh.request(ID);
      refresh.opened(ID);
      refresh.opened(OTHER_ID);
      refresh.cancel(ID);
      applyCardBookSnapshot(client, quotes(70, null), roots);
      const expected = pagesOf([{ ...extended, bestAsks: { yes: 70, no: null } }, resumed]);
      await vi.waitFor(() => expect(client.getQueryData(home)).toEqual(expected));
      expect(client.getQueryData(watch)).toEqual(expected);
      expect(get).toHaveBeenCalledExactlyOnceWith('/api/v1/markets', {
        params: { query: { ids: [ID, OTHER_ID] } },
      });
      // A concurrent page snapshot taken before approval cannot wind the
      // deadline back or remove an active recommendation from the new row.
      client.setQueryData(watch, pagesOf([latest]));
      const current = client.getQueryData<MarketPages>(watch)?.pages[0]?.items[0];
      expect(current).toEqual(extended);
      expect(cardLabels(current!, before)).toEqual(['recommendation']);
      expect(cardLabels(current!, Date.parse(latest.closeAt))).toEqual(['recommendation']);
    } finally {
      get.mockRestore();
      stop();
      refresh.clear();
      client.clear();
    }
  });

  it('recovers cancelled and resumed market asks in one bounded public read across screens', async () => {
    const client = getQueryClient();
    const refresh = cardBookRecovery(client, roots);
    const changed = { ...latest, bestAsks: { yes: null, no: 43 } };
    const resumed = { ...otherCard, statusEventId: '4' };
    const empty = { ...resumed, bestAsks: { yes: null, no: null } };
    const skip = { ...latest, id: THIRD_ID };
    const holdings = holdingMarketsKey([THIRD_ID]);
    client.setQueryData(home, pagesOf([latest], [resumed]));
    client.setQueryData(watch, pagesOf([latest]));
    client.setQueryData(holdings, pagesOf([skip]));
    const get = vi.spyOn(api, 'GET').mockResolvedValue(cardAnswer(changed, empty));
    const read = vi.fn(() => Promise.resolve(pagesOf([])));
    const unsub = [home, watch, holdings].map((queryKey) =>
      new QueryObserver(client, { queryKey, queryFn: read }).subscribe(() => undefined),
    );
    try {
      for (const market of [ID, ID, OTHER_ID, THIRD_ID]) refresh.request(market);
      await vi.waitFor(() =>
        expect(client.getQueryData(home)).toEqual(pagesOf([changed], [empty])),
      );
      expect(client.getQueryData(watch)).toEqual(pagesOf([changed]));
      expect(client.getQueryData(holdings)).toEqual(pagesOf([skip]));
      expect(get).toHaveBeenCalledExactlyOnceWith('/api/v1/markets', {
        params: { query: { ids: [ID, OTHER_ID] } },
      });
      expect(read).not.toHaveBeenCalled();
    } finally {
      get.mockRestore();
      unsub.forEach((stop) => stop());
      refresh.clear();
      client.clear();
    }
  });

  it('reconciles missed signals on remount even after a tick renewed the inactive list', async () => {
    const client = getQueryClient();
    const refresh = cardBookRecovery(client, roots);
    const get = vi.spyOn(api, 'GET').mockResolvedValue(cardAnswer(latest));
    const changed = { ...latest, bestAsks: { yes: null, no: 41 } };
    client.setQueryData(watch, pagesOf([latest]));
    const read = vi.fn(() => Promise.resolve(pagesOf([changed])));
    const observer = new QueryObserver(client, { queryKey: watch, queryFn: read });
    try {
      refresh.request(ID);
      await vi.waitFor(() => expect(client.getQueryState(watch)?.isInvalidated).toBe(true));
      expect(get).not.toHaveBeenCalled();
      client.setQueryData<MarketPages>(watch, (held) =>
        applyToPages(held, (row) => applyTick(row, tick())),
      );
      expect(client.getQueryState(watch)?.isInvalidated).toBe(false);
      const stop = observer.subscribe(() => undefined);
      await vi.waitFor(() =>
        expect(observer.getCurrentResult().data?.pages[0]?.items[0]?.bestAsks).toEqual(
          changed.bestAsks,
        ),
      );
      stop();
      const stopAgain = observer.subscribe(() => undefined);
      expect(read).toHaveBeenCalledTimes(1);
      stopAgain();
    } finally {
      get.mockRestore();
      refresh.clear();
      client.clear();
    }
  });

  it('remembers the room that went quiet while a neighbour keeps a cached page fresh', async () => {
    const client = getQueryClient();
    const changed = { ...latest, bestAsks: { yes: null, no: null } };
    client.setQueryData(watch, pagesOf([latest, otherCard]));
    client.setQueryData(home, pagesOf([otherCard]));
    const holdings = holdingMarketsKey([ID]);
    client.setQueryData(holdings, pagesOf([latest]));
    const read = vi.fn(() => Promise.resolve(pagesOf([changed, otherCard])));
    const observer = new QueryObserver(client, { queryKey: watch, queryFn: read });
    const leave = observer.subscribe(() => undefined);
    expect(read).not.toHaveBeenCalled(); // first paint
    leave();
    noteCardRoomGap(client, roots, [ID]);
    expect(client.getQueryState(home)?.isInvalidated).toBe(false);
    expect(client.getQueryState(holdings)?.isInvalidated).toBe(false);
    client.setQueryData<MarketPages>(watch, (held) =>
      applyToPages(held, (row) => applyTick(row, tick({ marketId: OTHER_ID }))),
    );
    expect(client.getQueryState(watch)?.isInvalidated).toBe(false);
    const stop = observer.subscribe(() => undefined);
    try {
      await vi.waitFor(() =>
        expect(observer.getCurrentResult().data?.pages[0]?.items[0]).toEqual(changed),
      );
      expect(observer.getCurrentResult().data?.pages[0]?.items[1]?.tradeCount).toBe(11);
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      stop();
      client.clear();
    }
  });

  it.each([true, false])(
    'requires a full read started after the last missed signal (rejoin before old response=%s)',
    async (early) => {
      const client = getQueryClient();
      const refresh = cardBookRecovery(client, roots);
      const pages = pagesOf([latest]);
      const changed = { ...latest, bestAsks: { yes: null, no: 50 } };
      const old = Promise.withResolvers<MarketPages>();
      const read = vi
        .fn(() => Promise.resolve(pagesOf([changed])))
        .mockReturnValueOnce(old.promise);
      client.setQueryData(watch, pages);
      const observer = new QueryObserver(client, { queryKey: watch, queryFn: read });
      const leave = observer.subscribe(() => undefined);
      const pending = observer.refetch();
      leave();
      refresh.request(ID);
      await vi.waitFor(() => expect(client.getQueryState(watch)?.isInvalidated).toBe(true));
      let stop = early ? observer.subscribe(() => undefined) : undefined;
      try {
        old.resolve(pages);
        await pending;
        if (!stop) {
          expect(read).toHaveBeenCalledTimes(1);
          stop = observer.subscribe(() => undefined);
        }
        await vi.waitFor(() =>
          expect(observer.getCurrentResult().data?.pages[0]?.items[0]).toEqual(changed),
        );
        expect(read).toHaveBeenCalledTimes(2);
        stop();
        stop = observer.subscribe(() => undefined);
        expect(read).toHaveBeenCalledTimes(2);
      } finally {
        stop?.();
        refresh.clear();
        client.clear();
      }
    },
  );

  it.each([false, true])(
    'applies an extended close on the same open revision without changing unrelated prices (snapshot=%s)',
    async (delivered) => {
      const client = getQueryClient();
      const refresh = cardBookRecovery(client, roots);
      const extended = { ...latest, closeAt: '2026-10-03T00:00:00.000Z' };
      const stale = { ...otherCard, closeAt: extended.closeAt };
      const resumed = { ...otherCard, statusEventId: '5' };
      const pages = pagesOf([latest, resumed]);
      client.setQueryData(home, pages);
      const get = vi.spyOn(api, 'GET').mockResolvedValue(cardAnswer(extended, stale));
      const stop = new QueryObserver(client, {
        queryKey: home,
        queryFn: () => Promise.resolve(pages),
      }).subscribe(() => undefined);
      try {
        refresh.request(ID);
        refresh.opened(ID);
        refresh.opened(OTHER_ID);
        if (delivered) {
          refresh.cancel(ID);
          applyCardBookSnapshot(client, quotes(72, null), roots);
        }
        const next = delivered ? { ...extended, bestAsks: { yes: 72, no: null } } : extended;
        await vi.waitFor(() => expect(client.getQueryData(home)).toEqual(pagesOf([next, resumed])));
        expect(get).toHaveBeenCalledTimes(1);
        // Outstanding list snapshots must not undo a same-revision extension.
        client.setQueryData(home, pages);
        expect(client.getQueryData<MarketPages>(home)?.pages[0]?.items[0]?.closeAt).toBe(
          extended.closeAt,
        );
      } finally {
        get.mockRestore();
        stop();
        refresh.clear();
        client.clear();
      }
    },
  );

  it('takes a shorter actual deadline after a status-only promotion from scheduled', async () => {
    const client = getQueryClient();
    const refresh = cardBookRecovery(client, roots);
    const promoted = { ...latest, openAt: null, closeAt: '2026-10-03T00:00:00.000Z' };
    const pages = pagesOf([promoted]);
    client.setQueryData(home, pages);
    const get = vi.spyOn(api, 'GET').mockResolvedValue(cardAnswer(latest));
    const stop = new QueryObserver(client, {
      queryKey: home,
      queryFn: () => Promise.resolve(pages),
    }).subscribe(() => undefined);
    try {
      refresh.opened(ID);
      await vi.waitFor(() => expect(client.getQueryData(home)).toEqual(pagesOf([latest])));
      // A normal list refetch is authoritative too, even without a room.
      client.removeQueries({ queryKey: home });
      client.setQueryData(home, pages);
      client.setQueryData(home, pagesOf([latest]));
      expect(client.getQueryData(home)).toEqual(pagesOf([latest]));
    } finally {
      get.mockRestore();
      stop();
      refresh.clear();
      client.clear();
    }
  });

  it('keeps restored asks on carried pages while respecting an actual omission on the appended page', async () => {
    const client = getQueryClient();
    const initial = pagesOf([card]);
    initial.pages[0]!.nextCursor = 'cursor-0';
    client.setQueryData(home, initial);
    const more = Promise.withResolvers<MarketPages['pages'][number]>();
    const observer = new InfiniteQueryObserver(client, {
      queryKey: home,
      queryFn: () => more.promise,
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (last) => last.nextCursor ?? undefined,
    });
    const stop = observer.subscribe(() => undefined);
    try {
      const fetching = observer.fetchNextPage();
      applyCardBookSnapshot(client, quotes(65, 42), roots);
      applyCardBookSnapshot(
        client,
        {
          ...quotes(60, 44),
          marketId: OTHER_ID,
          snapshot: { ...quotes(60, 44).snapshot!, marketId: OTHER_ID },
        },
        roots,
      );
      more.resolve({ items: [otherCard], nextCursor: null });
      await fetching;
      expect(client.getQueryData(home)).toEqual(
        pagesOf([{ ...card, bestAsks: { yes: 65, no: 42 } }], [otherCard]),
      );
    } finally {
      stop();
      client.clear();
    }
  });

  it('lets a complete snapshot supersede a queued and an in-flight recovery', async () => {
    const client = getQueryClient();
    const refresh = cardBookRecovery(client, roots);
    const response = Promise.withResolvers<never>();
    const get = vi.spyOn(api, 'GET').mockReturnValue(response.promise);
    const pages = pagesOf([latest, otherCard]);
    client.setQueryData(home, pages);
    const stop = new QueryObserver(client, {
      queryKey: home,
      queryFn: () => Promise.resolve(pages),
    }).subscribe(() => undefined);
    try {
      refresh.request(ID);
      refresh.request(OTHER_ID);
      refresh.cancel(OTHER_ID);
      await vi.waitFor(() =>
        expect(get).toHaveBeenCalledExactlyOnceWith('/api/v1/markets', {
          params: { query: { ids: [ID] } },
        }),
      );
      refresh.cancel(ID);
      applyCardBookSnapshot(client, quotes(70, null), roots);
      response.resolve(cardAnswer(latest));
      await response.promise;
      expect(client.getQueryData<MarketPages>(home)?.pages[0]?.items[0]?.bestAsks).toEqual({
        yes: 70,
        no: null,
      });
    } finally {
      get.mockRestore();
      stop();
      refresh.clear();
      client.clear();
    }
  });

  it('retains watchlist asks when leaving the page automatically aborts a refresh', async () => {
    const client = getQueryClient();
    const pages = pagesOf([latest]);
    client.setQueryData(watch, pages);
    const pending = Promise.withResolvers<MarketPages>();
    const observer = new QueryObserver(client, {
      queryKey: watch,
      queryFn: ({ signal }) => {
        signal.addEventListener('abort', () => pending.reject(signal.reason));
        return pending.promise;
      },
    });
    const stop = observer.subscribe(() => undefined);
    const read = observer.refetch();
    applyCardBookSnapshot(client, quotes(null, 43), roots);
    stop();
    await read;
    expect(client.getQueryData(watch)).toEqual(
      pagesOf([{ ...latest, bestAsks: { yes: null, no: 43 } }]),
    );
    client.clear();
  });

  it.each([false, true])(
    'rechecks ambiguous asks after a delayed list without restoring an expired price (seeded=%s)',
    async (seeded) => {
      const client = getQueryClient();
      const refresh = cardBookRecovery(client, roots);
      const response = Promise.withResolvers<never>();
      const get = vi.spyOn(api, 'GET').mockReturnValue(response.promise);
      const request = Promise.withResolvers<MarketPages>();
      if (seeded) client.setQueryData(home, pagesOf([latest]));
      const read = vi.fn(() => request.promise);
      const observer = new QueryObserver(client, { queryKey: home, queryFn: read });
      const unsubscribe = observer.subscribe(() => undefined);
      try {
        const fetching = observer.refetch({ cancelRefetch: false });
        applyCardBookSnapshot(client, quotes(65, 42), roots, refresh.onOverlap());
        applyCardBookSnapshot(client, quotes(null, 43), roots, refresh.onOverlap());
        const newer = { ...latest, title: '금리가 내릴까?', bestAsks: { yes: null, no: null } };
        request.resolve(pagesOf([otherCard], [newer]));
        await fetching;
        expect(observer.getCurrentResult().data).toEqual(pagesOf([otherCard], [newer]));
        await vi.waitFor(() =>
          expect(get).toHaveBeenCalledExactlyOnceWith('/api/v1/markets', {
            params: { query: { ids: [ID] } },
          }),
        );
        const fresh = { ...newer, bestAsks: { yes: 60, no: null } };
        response.resolve(cardAnswer(fresh));
        await vi.waitFor(() =>
          expect(observer.getCurrentResult().data).toEqual(pagesOf([otherCard], [fresh])),
        );
        expect(read).toHaveBeenCalledTimes(1);
        // A later list read can quote new prices independently.
        await observer.refetch();
        expect(observer.getCurrentResult().data).toEqual(pagesOf([otherCard], [newer]));
      } finally {
        get.mockRestore();
        refresh.clear();
        unsubscribe();
        client.clear();
      }
    },
  );
  it.each([card, { ...latest, statusEventId: '4' }])(
    'does not replay asks over a withheld or newly reopened book (status=$statusEventId)',
    async (row) => {
      const client = getQueryClient();
      const request = Promise.withResolvers<MarketPages>();
      client.setQueryData(home, pagesOf([latest]));
      const observer = new QueryObserver(client, {
        queryKey: home,
        queryFn: () => request.promise,
      });
      const unsubscribe = observer.subscribe(() => undefined);
      try {
        const fetching = observer.refetch();
        applyCardBookSnapshot(client, quotes(65, 42), roots);
        request.resolve(pagesOf([row]));
        await fetching;
        expect(observer.getCurrentResult().data).toEqual(pagesOf([row]));
      } finally {
        unsubscribe();
        client.clear();
      }
    },
  );
});

describe('the me cache', () => {
  // Every case drives `storeBalanceEvent`, the write realtime-provider.tsx's `user:balance`
  // handler makes once an event passes its order gate — the provider's own steps, not a copy.

  it.each([true, false])(
    'keeps a restoration and its history when older REST completes (cached=%s)',
    async (seeded) => {
      const client = getQueryClient();
      const before: Me = { ...me, balance: { availableCoin: '90', lockedCoin: '0' } };
      const after: Me = { ...me, balance: { availableCoin: '100', lockedCoin: '0' } };
      const empty = {
        pages: [{ items: [] as (typeof memberCorrection)[], nextCursor: null }],
        pageParams: [undefined],
      };
      const completed = { ...empty, pages: [{ items: [memberCorrection], nextCursor: null }] };
      if (seeded) {
        client.setQueryData(ME_QUERY_KEY, before);
        client.setQueryData(MEMBER_CORRECTIONS_KEY, empty);
      }
      let oldMe!: (value: Me) => void;
      let oldHistory!: (value: typeof empty) => void;
      let meReads = 0;
      let historyReads = 0;
      const meObserver = new QueryObserver(client, {
        queryKey: ME_QUERY_KEY,
        retry: false,
        staleTime: 0,
        queryFn: () =>
          ++meReads === 1
            ? new Promise<Me>((resolve) => {
                oldMe = resolve;
              })
            : Promise.resolve(after),
      });
      const historyObserver = new QueryObserver(client, {
        queryKey: MEMBER_CORRECTIONS_KEY,
        retry: false,
        staleTime: 0,
        queryFn: () =>
          ++historyReads === 1
            ? new Promise<typeof empty>((resolve) => {
                oldHistory = resolve;
              })
            : Promise.resolve(completed),
      });
      const offMe = meObserver.subscribe(() => undefined);
      const offHistory = historyObserver.subscribe(() => undefined);
      try {
        const order = new BalanceOrder();
        const restoration: UserBalanceEvent = {
          ...balance,
          availableCoin: '100',
          lockedCoin: '0',
          ledgerEntryId: memberCorrection.eventId,
        };
        expect(order.accept(restoration)).toBe(true);
        // The event id is reserved from the ledger sequence without a synthetic ledger row.
        storeBalanceEvent(client, restoration);
        // The provider's round for that event (its window's leading edge): the correction read
        // already on its way left before the restoration, and is asked again.
        balanceHistoryRound(client);
        oldMe(before);
        oldHistory(empty);
        await vi.waitFor(() => {
          expect(meObserver.getCurrentResult().data?.balance).toEqual(after.balance);
          expect(historyObserver.getCurrentResult().data).toEqual(completed);
        });
        expect(order.accept({ ...restoration, availableCoin: '90', ledgerEntryId: '7' })).toBe(
          false,
        );
        expect(order.accept(restoration)).toBe(false);
        expect(historyReads).toBe(2);
        expect(meReads).toBe(seeded ? 1 : 2);
        // These account-specific facts are never part of a public SSR hydration payload.
        expect(dehydratePublic(client).queries).toHaveLength(0);
      } finally {
        offMe();
        offHistory();
        client.clear();
      }
    },
  );

  it('reads completed restoration facts in a fresh session without depending on the old socket cursor', async () => {
    const client = getQueryClient();
    try {
      await client.fetchQuery({
        queryKey: ME_QUERY_KEY,
        queryFn: () => ({ ...me, balance: { availableCoin: '100', lockedCoin: '0' } }),
      });
      await client.fetchQuery({
        queryKey: MEMBER_CORRECTIONS_KEY,
        queryFn: () => ({
          pages: [{ items: [memberCorrection], nextCursor: null }],
          pageParams: [undefined],
        }),
      });
      expect(client.getQueryData<Me>(ME_QUERY_KEY)?.balance.availableCoin).toBe('100');
      expect(client.getQueryData(MEMBER_CORRECTIONS_KEY)).toMatchObject({
        pages: [
          {
            items: [{ eventId: memberCorrection.eventId, userReason: memberCorrection.userReason }],
          },
        ],
      });
      expect(dehydratePublic(client).queries).toHaveLength(0);
    } finally {
      client.clear();
    }
  });

  it('is not created by a balance event for a visitor who is not signed in', () => {
    // `user:balance` is only delivered to a signed-in socket, but a sign-out that races the
    // last event must not leave a synthesised profile behind for the next screen to read.
    // `refetch` is the answer the reducer gives, and an invalidation of a key nothing has
    // asked for builds no entry — which is what makes that answer safe here.
    const queryClient = getQueryClient();

    expect(applyBalanceEvent(queryClient.getQueryData<Me>(ME_QUERY_KEY), balance).kind).toBe(
      'refetch',
    );
    storeBalanceEvent(queryClient, balance);

    expect(queryClient.getQueryData(ME_QUERY_KEY)).toBeUndefined();
    expect(queryClient.getQueryState(ME_QUERY_KEY)).toBeUndefined();
    queryClient.clear();
  });

  it('re-asks for a profile the event interrupted, instead of spinning for good', async () => {
    // THE HAZARD: a balance event lands while the FIRST `GET /me` is still in flight. The
    // handler cancels that request so a snapshot taken before the event cannot land on top of
    // it — and a cancel REVERTS the query to the state it had before it started, which for a
    // first load is `pending` with no data and no observer fetching. Writing nothing there
    // left the balance chip and 잔고 요약 on a skeleton until the next window focus; the
    // handler asks again instead.
    const queryClient = getQueryClient();
    let answer: Me = { ...me, balance: { availableCoin: '100000', lockedCoin: '0' } };
    let fetches = 0;
    const observer = new QueryObserver<Me>(queryClient, {
      queryKey: ME_QUERY_KEY,
      queryFn: () => {
        fetches += 1;
        return Promise.resolve(answer);
      },
      retry: false,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      // The first request is in flight and has answered nothing yet.
      const first = observer.refetch();
      expect(queryClient.getQueryData<Me>(ME_QUERY_KEY)).toBeUndefined();
      expect(applyBalanceEvent(undefined, balance).kind).toBe('refetch');
      // What the server answers now reflects the event the socket delivered.
      answer = {
        ...me,
        balance: { availableCoin: balance.availableCoin, lockedCoin: balance.lockedCoin },
      };
      storeBalanceEvent(queryClient, balance);
      await first;

      // A REAL second request rather than the cancelled one: without it nothing would fetch,
      // nothing would answer, and no observer would try again on its own.
      await vi.waitFor(() => expect(observer.getCurrentResult().isPending).toBe(false));
      expect(observer.getCurrentResult().data?.balance).toEqual({
        availableCoin: '80000',
        lockedCoin: '1200',
      });
      expect(fetches).toBe(2);
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  it('shows the paid balance at once and drops the waiting start grant on the answer (#70)', async () => {
    // The worker pays a grant that waited for its amount, and the tab learns of it only through
    // `user:balance`: the balance is written at once, then `GET /me` is asked again — the event
    // cannot say it was the grant, `GET /me` can.
    const queryClient = getQueryClient();
    const waiting: Me = {
      ...me,
      balance: { availableCoin: '0', lockedCoin: '0' },
      startGrant: { status: 'pending', amountCoin: null, grantedAt: null },
    };
    const paid: UserBalanceEvent = { ...balance, availableCoin: '10000', lockedCoin: '0' };
    let answer: Me = waiting;
    let fetches = 0;
    const observer = new QueryObserver<Me>(queryClient, {
      queryKey: ME_QUERY_KEY,
      queryFn: () => {
        fetches += 1;
        return Promise.resolve(answer);
      },
      retry: false,
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      await observer.refetch();
      expect(observer.getCurrentResult().data?.startGrant?.status).toBe('pending');

      // What the server answers once the payment committed, before the event was published.
      answer = {
        ...waiting,
        balance: { availableCoin: '10000', lockedCoin: '0' },
        startGrant: {
          status: 'granted',
          amountCoin: '10000',
          grantedAt: '2026-10-18T00:00:00.000Z',
        },
      };
      expect(applyBalanceEvent(queryClient.getQueryData<Me>(ME_QUERY_KEY), paid).kind).toBe(
        'replaceAndRefetch',
      );
      storeBalanceEvent(queryClient, paid);
      // The figure moves before any answer: the chip and the wallet do not wait for the request.
      expect(observer.getCurrentResult().data?.balance.availableCoin).toBe('10000');
      expect(observer.getCurrentResult().data?.startGrant?.status).toBe('pending');

      // Even with a staleTime that would keep any other answer, the handler asks again, and the
      // answer that says it is paid drops the notice.
      await vi.waitFor(() =>
        expect(observer.getCurrentResult().data?.startGrant).toEqual(answer.startGrant),
      );
      expect(fetches).toBe(2);
      expect(observer.getCurrentResult().data?.balance.availableCoin).toBe('10000');

      // Paid, a later balance event is a write alone: no third request.
      const later = { ...balance, availableCoin: '9000', ledgerEntryId: '10' };
      expect(applyBalanceEvent(queryClient.getQueryData<Me>(ME_QUERY_KEY), later).kind).toBe(
        'replace',
      );
      storeBalanceEvent(queryClient, later);
      expect(observer.getCurrentResult().data?.balance.availableCoin).toBe('9000');
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(fetches).toBe(2);
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });
});

describe('the tick series cache', () => {
  it('does not let a refetch that started before a trade pull the chart back', async () => {
    // The market detail's two readings of one trade: the header takes `joinMarket` and keeps
    // the new probability, while the chart draws this series. Without a join here a refetch
    // that left first — the invalidation a `market:status` fires, a resnapshot, a focus
    // refetch — landed after the socket had drawn the tick and reverted the right edge, so the
    // two disagreed on screen until the next tick or fetch.
    const queryClient = getQueryClient();
    const key = ticksKey(ID, DEFAULT_TICK_RANGE);
    let answer: PriceSeries = seriesBeforeTrade;
    const observer = new QueryObserver<PriceSeries>(queryClient, {
      queryKey: key,
      queryFn: () => Promise.resolve(answer),
      retry: false,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      await observer.refetch();
      queryClient.setQueryData<PriceSeries>(key, (held) => appendTickToSeries(held, tick()));
      expect(queryClient.getQueryData<PriceSeries>(key)?.points.at(-1)?.pYesBp).toBe(6300);

      // The in-flight answer: the same pre-trade window, with news only about the head.
      answer = { ...seriesBeforeTrade, truncated: true };
      await observer.refetch();

      const drawn = observer.getCurrentResult().data;
      expect(drawn?.points.at(-1)?.pYesBp).toBe(6300);
      // …while what the SERVER owns still comes from the answer.
      expect(drawn?.truncated).toBe(true);
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  it('keeps a trade the answer was served too early to contain', async () => {
    // THE CLAIM. A tick's `ts` is fixed inside the trade transaction, before its row commits,
    // so this answer closed its window 4ms AFTER that instant and still could not see the row.
    // Judged by `to` the live point looks already covered and is dropped; judged by the count
    // the answer attests to, it is exactly the trade the answer is missing.
    const queryClient = getQueryClient();
    const key = ticksKey(ID, DEFAULT_TICK_RANGE);
    const servedTooEarly: PriceSeries = {
      ...seriesBeforeTrade,
      to: '2026-09-06T23:00:00.004Z',
      asOf: '2026-09-06T23:00:00.004Z',
      // Its last actual execution shares the next trade's millisecond.
    };
    let answer: PriceSeries = seriesBeforeTrade;
    const observer = new QueryObserver<PriceSeries>(queryClient, {
      queryKey: key,
      queryFn: () => Promise.resolve(answer),
      retry: false,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      await observer.refetch();
      queryClient.setQueryData<PriceSeries>(key, (held) =>
        appendTickToSeries(held, tick({ ts: '2026-09-06T23:00:00.000Z' })),
      );
      expect(queryClient.getQueryData<PriceSeries>(key)?.points.at(-1)?.pYesBp).toBe(6300);

      answer = servedTooEarly;
      await observer.refetch();

      const drawn = observer.getCurrentResult().data;
      expect(drawn?.points.at(-1)?.pYesBp).toBe(6300);
      expect(drawn?.points.map((point) => point.fillId)).toEqual(['10', '11']);
      expect(drawn?.points.map((point) => point.quantity)).toEqual([2, 5]);
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  it('shows a leading market row without making a fill from the row alone', async () => {
    // Only 1D is seeded, so the first press of 1주 or 전체 mints a key the cache has never
    // held. A tick arriving then IS offered — `setQueriesData` matches on the key alone — and
    // is refused, because the event carries no window and cannot build a series. The pre-trade
    // answer then lands and the cache is legitimately a trade behind.
    const queryClient = getQueryClient();
    const key = ticksKey(ID, '1W');
    const observer = new QueryObserver<PriceSeries>(queryClient, {
      queryKey: key,
      queryFn: () => Promise.resolve(seriesBeforeTrade),
      retry: false,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      const first = observer.refetch();
      expect(queryClient.getQueryState(key)?.data).toBeUndefined();

      queryClient.setQueryData<PriceSeries>(key, (held) => appendTickToSeries(held, tick()));
      // Nothing was written: the discard is deliberate, not a lost write.
      expect(queryClient.getQueryData(key)).toBeUndefined();
      await first;

      const held = queryClient.getQueryData<PriceSeries>(key);
      // The row can be newer than a snapshot even without an event for the chart.
      expect(held?.tradeCount).toBe(10);
      expect(held?.points.at(-1)?.pYesBp).toBe(5000);

      // Only an actual fill with a quantity can become a chart point.
      const row = queryClient.getQueryData<Market>(marketKey(ID));
      const fillAt = '2026-09-07T00:00:00.000Z';
      const layout = chartLayout(
        held!,
        { bp: 6300, lastFillAt: fillAt, tradeCount: 11 },
        isClosedWindow(held!),
      );
      expect(layout.lastFill).toEqual({ t: Date.parse(fillAt), bp: 6300 });
      expect(layout.catchingUp).toBe(true);
      expect(layout.points).toEqual([
        { t: Date.parse(seriesBeforeTrade.to), bp: 5000, fillId: '10', quantity: 2 },
      ]);
      expect(layout.geometry.dot).toBeNull();
      expect(layout.geometry.dotted).toBe('');
      expect(row).toBeUndefined();

      // And the next event still appends normally, so the series heals on its own.
      queryClient.setQueryData<PriceSeries>(key, (h) =>
        appendTickToSeries(
          h,
          tick({ tradeCount: 12, lastPrice: 64, ts: '2026-09-07T00:00:00.000Z' }),
        ),
      );
      expect(queryClient.getQueryData<PriceSeries>(key)?.points.at(-1)).toMatchObject({
        fillId: '12',
        pYesBp: 6400,
        quantity: 5,
      });
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  it('replays one burst over the first snapshot without a second GET, a synthetic point or duplicates', async () => {
    const queryClient = getQueryClient();
    const key = ticksKey(ID, '1H');
    const queryFn = vi.fn(() => Promise.resolve(seriesBeforeTrade));
    const observer = new QueryObserver<PriceSeries>(queryClient, {
      queryKey: key,
      queryFn,
      retry: false,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      const first = observer.refetch();
      const event = tick({ tradeCount: 14, lastPrice: 60 });
      for (const fill of [
        event,
        trade('12', 85, 2),
        trade('11', 40, 1),
        trade('13', 25, 3),
        trade('14', 60, 5),
      ])
        applyLiveFill(queryClient, fill);
      expect(queryClient.getQueryData(key)).toBeUndefined();
      await first;
      const data = queryClient.getQueryData<PriceSeries>(key)!;
      expect(data.tradeCount).toBe(14);
      expect(data.points.map((p) => [p.fillId, p.quantity, p.pYesBp])).toEqual([
        ['10', 2, 5000],
        ['11', 1, 4000],
        ['12', 2, 8500],
        ['13', 3, 2500],
        ['14', 5, 6000],
      ]);
      expect(queryFn).toHaveBeenCalledTimes(1);
      const prior = queryClient.getQueryState(key)?.dataUpdateCount;
      applyLiveFill(queryClient, event);
      applyLiveFill(queryClient, trade('14', 60, 5));
      expect(queryClient.getQueryState(key)?.dataUpdateCount).toBe(prior);
      expect(queryClient.getQueryData(ticksKey(ID, '1W'))).toBeUndefined();
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  it('coalesces a first-read buffer overflow into one catch-up snapshot', async () => {
    const queryClient = getQueryClient();
    const key = ticksKey(ID, '1H');
    const count = 10 + TICKS_MAX_POINTS + 3;
    const after: PriceSeries = {
      ...seriesBeforeTrade,
      to: tick().ts,
      asOf: tick().ts,
      tradeCount: count,
      points: [
        ...seriesBeforeTrade.points,
        { fillId: String(count), ts: tick().ts, quantity: 5, pYesBp: 6300 },
      ],
    };
    const queryFn = vi.fn().mockResolvedValueOnce(seriesBeforeTrade).mockResolvedValue(after);
    const observer = new QueryObserver<PriceSeries>(queryClient, {
      queryKey: key,
      queryFn,
      retry: false,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      const first = observer.refetch();
      for (let n = 11; n <= count; n++) applyLiveFill(queryClient, tick({ tradeCount: n }));
      await first;
      await vi.waitFor(() =>
        expect(queryClient.getQueryData<PriceSeries>(key)?.tradeCount).toBe(count),
      );
      expect(queryFn).toHaveBeenCalledTimes(2);
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  it('keeps an inactive range stale after reconnect even when the next intake arrives', async () => {
    const queryClient = getQueryClient();
    const key = ticksKey(ID, '1W');
    try {
      queryClient.setQueryData(key, seriesBeforeTrade);
      await queryClient.invalidateQueries({ queryKey: key });
      applyLiveFill(queryClient, tick());
      applyLiveFill(queryClient, trade('11', 63, 5));
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryData(key)).toEqual(seriesBeforeTrade);
    } finally {
      queryClient.clear();
    }
  });

  it('does not mint data or bypass retry policy on a failed first read', async () => {
    const queryClient = getQueryClient();
    const key = ticksKey(ID, '1H');
    const queryFn = vi.fn(() => Promise.reject(new Error('temporarily unavailable')));
    const observer = new QueryObserver<PriceSeries>(queryClient, {
      queryKey: key,
      queryFn,
      retry: false,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      const first = observer.refetch();
      applyLiveFill(queryClient, tick());
      await first;
      expect(queryClient.getQueryData(key)).toBeUndefined();
      expect(queryFn).toHaveBeenCalledTimes(1);
      expect(queryClient.getQueryState(key)?.status).toBe('error');
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  it('takes that trade in the other arrival order too', () => {
    // A fetch can end after the fill's timestamp but before its transaction commits.
    const queryClient = getQueryClient();
    const key = ticksKey(ID, DEFAULT_TICK_RANGE);
    try {
      queryClient.setQueryData<PriceSeries>(key, {
        ...seriesBeforeTrade,
        to: '2026-09-06T23:00:00.004Z',
        asOf: '2026-09-06T23:00:00.004Z',
      });

      queryClient.setQueryData<PriceSeries>(key, (held) =>
        appendTickToSeries(held, tick({ ts: '2026-09-06T23:00:00.000Z' })),
      );

      expect(queryClient.getQueryData<PriceSeries>(key)?.points.at(-1)?.pYesBp).toBe(6300);
    } finally {
      queryClient.clear();
    }
  });
});

describe('the positions caches', () => {
  it('does not let a fetch that started before a trade roll the row back', async () => {
    // The same race the market detail closes above, on the list 내 포지션 and 평가손익 are
    // read from: a mount or a focus refetch left before another tab's trade, the
    // `user:position` event applied it, and then the older answer landed. Nothing refetches
    // again afterwards, so the rollback stood until the next unrelated trigger.
    const queryClient = getQueryClient();
    let answer: Position[] = [beforeTrade];
    const observer = new QueryObserver<Position[]>(queryClient, {
      queryKey: positionsKey('open', TEST_ACCOUNT),
      queryFn: () => Promise.resolve(answer),
      retry: false,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      await observer.refetch();
      const patch = applyPositionEvent(
        queryClient.getQueryData(positionsKey('open', TEST_ACCOUNT)),
        traded,
      );
      expect(patch.kind).toBe('replace');
      if (patch.kind === 'replace') {
        queryClient.setQueryData<Position[]>(positionsKey('open', TEST_ACCOUNT), patch.positions);
      }
      // The in-flight answer: one trade behind, and news only about the market it names.
      answer = [{ ...beforeTrade, marketTitle: '10월 기준금리 인하?', marketLastPrice: 63 }];
      await observer.refetch();

      const row = observer.getCurrentResult().data?.[0];
      expect(row?.qty).toBe(14);
      expect(row?.costBasisCoin).toBe('7000');
      expect(row?.version).toBe(4);
      // …while everything only a REST answer knows still comes from it.
      expect(row?.marketTitle).toBe('10월 기준금리 인하?');
      expect(row?.marketLastPrice).toBe(63);
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  it('re-asks when an event lands during the FIRST fetch', async () => {
    // THE HAZARD: the socket delivers the account's change while this tab's first
    // `GET /me/positions` is still in flight — a request that left before the trade. Dropping
    // the event left that pre-trade answer standing, so 보유 목록 said 보유 없음 about a market
    // the account had just bought into.
    //
    // An invalidation alone does not fix it either: query-core honours `cancelRefetch` only
    // where the query holds data, so it would have subscribed to the very request that is
    // wrong. This drives the provider's handler shape — reducer, then cancel, then invalidate.
    const queryClient = getQueryClient();
    let fetches = 0;
    const observer = new QueryObserver<Position[]>(queryClient, {
      queryKey: positionsKey('open', TEST_ACCOUNT),
      queryFn: () => {
        fetches += 1;
        // The first request knows nothing about the trade the event announces.
        return Promise.resolve(fetches === 1 ? [] : [{ ...beforeTrade, qty: 14, version: 4 }]);
      },
      retry: false,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      const first = observer.refetch();
      expect(
        queryClient.getQueryData<Position[]>(positionsKey('open', TEST_ACCOUNT)),
      ).toBeUndefined();

      const patch = applyPositionEvent(
        queryClient.getQueryData(positionsKey('open', TEST_ACCOUNT)),
        traded,
      );
      expect(patch.kind).toBe('refetch');
      await restartQueries(queryClient, POSITIONS_KEY);
      await first;

      expect(fetches).toBe(2);
      const rows = queryClient.getQueryData<Position[]>(positionsKey('open', TEST_ACCOUNT));
      expect(rows?.[0]?.qty).toBe(14);
      expect(rows?.[0]?.version).toBe(4);
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  it('reads the market again when a sold-out holding is bought back inside staleTime (#67, #300)', async () => {
    // THE HAZARD (ADR-0142 결정 2-2): MY joins and reads only the markets held at 1 or more, so
    // selling out leaves the market's room, and the holdings chunk that named it (#300, ADR-0147:
    // MY's rows are `holdingMarketsKey` entries) stays in the cache inside `staleTime`. A buy back
    // from another tab publishes its `market:tick` to a room this tab is not in, the
    // `user:position` carries no price, and the chunk MY observes again — the same held ids as
    // before the sale — took the entry as fresh: the holding, 미실현 손익 and the totals were
    // marked to the price from before the holding's own fill until some later tick.
    const queryClient = getQueryClient();
    const page = (...items: MarketSummary[]): MarketPages => ({
      pages: [{ items, nextCursor: null }],
      pageParams: [undefined],
    });
    const before: MarketSummary = { ...snapshot };
    const afterBuy: MarketSummary = { ...snapshot, lastPrice: 70, tradeCount: 11 };
    const other: MarketSummary = { ...snapshot, id: OTHER_ID };
    const reads = { both: 0, other: 0 };
    const both = {
      queryKey: holdingMarketsKey([ID, OTHER_ID].sort()),
      queryFn: () => {
        reads.both += 1;
        return Promise.resolve(page(afterBuy, other));
      },
      retry: false,
    };
    const onlyOther = {
      queryKey: holdingMarketsKey([OTHER_ID]),
      queryFn: () => {
        reads.other += 1;
        return Promise.resolve(page(other));
      },
      retry: false,
    };
    const open = positionsKey('open', TEST_ACCOUNT);
    // Sold out: the list keeps the row at 0; the chunk of both markets is the one MY's last read
    // left, and the chunk on screen now holds the other market alone.
    queryClient.setQueryData<Position[]>(open, [{ ...beforeTrade, qty: 0 }]);
    queryClient.setQueryData<MarketPages>(both.queryKey, page(before, other));
    queryClient.setQueryData<MarketPages>(onlyOther.queryKey, page(other));
    const onScreen = new QueryObserver<MarketPages>(queryClient, onlyOther);
    const leave = onScreen.subscribe(() => undefined);
    try {
      // Left alone, a mount inside `staleTime` asks nothing and keeps the old price.
      const stale = new QueryObserver<MarketPages>(queryClient, both);
      stale.subscribe(() => undefined)();
      expect(reads.both).toBe(0);
      expect(stale.getCurrentResult().data?.pages[0]?.items[0]?.lastPrice).toBe(50);

      // The provider's handler shape: the decision off the list as it stood, the patch, then
      // the restart of the chunks that name that market.
      const held = queryClient.getQueryData<Position[]>(open);
      const reopens = positionReopensMarket(held, traded);
      expect(reopens).toBe(true);
      const patch = applyPositionEvent(held, traded, 'open');
      if (patch.kind !== 'replace') throw new Error(`expected replace, got ${patch.kind}`);
      queryClient.setQueryData<Position[]>(open, patch.positions);
      for (const query of holdingChunksToRead(queryClient, ID)) {
        await restartQueries(queryClient, query.queryKey, sameChunk(query));
      }
      // Nothing observes that chunk yet, so nothing is asked: it is marked stale. The chunk on
      // screen does not name the market and is left alone.
      expect(reads).toEqual({ both: 0, other: 0 });

      // MY's row is back at 1 or more, so `useHoldings` observes the chunk of both again.
      const observer = new QueryObserver<MarketPages>(queryClient, both);
      const unsubscribe = observer.subscribe(() => undefined);
      try {
        await vi.waitFor(() =>
          expect(observer.getCurrentResult().data?.pages[0]?.items[0]?.lastPrice).toBe(70),
        );
        expect(reads).toEqual({ both: 1, other: 0 });
        // And once: the holding is positive now, so the next buy is a patch and no request.
        const again: UserPositionEvent = { ...traded, qty: 20, version: 5 };
        expect(positionReopensMarket(queryClient.getQueryData<Position[]>(open), again)).toBe(
          false,
        );
      } finally {
        unsubscribe();
      }
    } finally {
      leave();
      queryClient.clear();
    }
  });

  it('keeps the two lists apart, so one join cannot reach the other', () => {
    // `['positions']` covers both variants by prefix; a settled row at an older version must
    // not be merged into the open list's row of the same (market, outcome).
    const queryClient = getQueryClient();
    queryClient.setQueryData<Position[]>(positionsKey('open', TEST_ACCOUNT), [
      { ...beforeTrade, qty: 14, version: 4 },
    ]);
    queryClient.setQueryData<Position[]>(positionsKey('settled', TEST_ACCOUNT), [
      { ...beforeTrade, qty: 0, settled: true, version: 2 },
    ]);

    expect(queryClient.getQueryData<Position[]>(positionsKey('open', TEST_ACCOUNT))?.[0]?.qty).toBe(
      14,
    );
    expect(
      queryClient.getQueryData<Position[]>(positionsKey('settled', TEST_ACCOUNT))?.[0]?.qty,
    ).toBe(0);
    queryClient.clear();
  });
});

/**
 * What a reconnect and the two book signals ask again (realtime-provider.tsx), pinned in its
 * source: the provider is a component, which this runner cannot mount. The 호가창 (#122,
 * ADR-0138) adds no handler of its own — the book and the fills arrive by these paths — so a key
 * dropped from the resnapshot list, or a handler that stopped re-reading the book, would leave it
 * behind silently.
 */
describe('the realtime provider’s re-reads for the 호가창 (#122)', () => {
  const source = readFileSync(path.join(SRC, 'components/realtime/realtime-provider.tsx'), 'utf8');
  /** The body of one socket handler, from its key to the next one. */
  const handler = (name: string, next: string) =>
    source.slice(source.indexOf(`'${name}': (raw: unknown) => {`), source.indexOf(`'${next}': (`));

  it('re-reads the book and the fills on a reconnect', () => {
    const snapshot = source.slice(
      source.indexOf('const SNAPSHOT_KEYS = ['),
      source.indexOf('] as const;', source.indexOf('const SNAPSHOT_KEYS = [')),
    );
    expect(snapshot).toContain('MARKET_BOOK_KEY');
    expect(snapshot).toContain('MARKET_FILLS_KEY');
  });

  it('applies snapshots, keeps private effects and refetches on status or a signal without a snapshot', () => {
    const book = handler('market:book', 'user:balance');
    expect(book).toContain('applyBookSnapshot(queryClient, parsed.data);');
    expect(book).toMatch(
      /applyCardBookSnapshot\(\s*queryClient,\s*parsed.data,\s*CARD_PAGES_KEYS,\s*cardBooks.onOverlap\(\)/,
    );
    expect(book).toContain('cardBooks.cancel(parsed.data.marketId);');
    expect(book).not.toContain('bookPending.delete(');
    expect(book).toContain('refreshBook(parsed.data.marketId);');
    expect(book).toContain('bookRestartsOwnOrders(queryClient, parsed.data.marketId');
    expect(book).toContain('bookRestartsSellable(queryClient, parsed.data.marketId');
    expect(handler('market:status', 'market:trade')).toContain('refreshBook(event.marketId);');
    expect(handler('market:status', 'market:trade')).toContain('cardBooks.opened(event.marketId);');
    expect(source).toContain('noteCardRoomGap(queryClient, CARD_PAGES_KEYS, ids)');
    expect(source).toContain('gone.filter((id) => !this.rooms.has(id))');
    // …through `restartQueries` on the book's own key, which `useOrderBook` reads.
    expect(source).toContain('void restartQueries(queryClient, marketBookKey(marketId));');
    expect(source).toMatch(
      /if \(book\.take\(marketId, now\)\) \{[^}]+cardBooks\.request\(marketId\);/,
    );
  });

  it('delivers trades to both history and chart without a per-trade read', () => {
    const trade = handler('market:trade', 'market:book');
    expect(trade).toContain('applyRecentFill(queryClient, parsed.data);');
    expect(trade).toContain('applyLiveFill(queryClient, parsed.data);');
    expect(trade).not.toContain('restartQueries');
    expect(trade).not.toContain('refreshFills');
  });

  it("re-reads the order panel's 매도 가능액 on user:position and a signed-in reconnect (#66)", () => {
    // ADR-0140: the holding moved, and so may the part resting sells lock.
    expect(source.slice(source.indexOf("'user:position': (raw: unknown) => {"))).toContain(
      'void restartQueries(queryClient, marketSellableKey(event.marketId));',
    );
    const privateKeys = source.slice(
      source.indexOf('const PRIVATE_SNAPSHOT_KEYS = ['),
      source.indexOf('] as const;', source.indexOf('const PRIVATE_SNAPSHOT_KEYS = [')),
    );
    expect(privateKeys).toContain('SELLABLE_KEY');
  });
});

/**
 * The resnapshot debt (#67, ADR-0142 결정 2-21), pinned in the provider's source for the reason the
 * block above is: the provider cannot be mounted here. `lib/query-client.test.ts` drives what the
 * debt does to `online`; these pin when the provider sets and clears it.
 */
describe('the realtime provider’s resnapshot debt (ADR-0142 결정 2-21)', () => {
  const source = readFileSync(path.join(SRC, 'components/realtime/realtime-provider.tsx'), 'utf8');
  /** A socket handler's body, from its registration to the `});` that closes it. */
  const socketHandler = (event: string) => {
    const start = source.indexOf(`socket.on('${event}', () => {`);
    expect(start).toBeGreaterThan(-1);
    return source.slice(start, source.indexOf('\n    });', start));
  };
  const effect = source.slice(source.indexOf('  useEffect(() => {'));

  it('starts the first connection clock before waiting for the session and never restarts it', () => {
    const start = effect.indexOf('firstConnectStartedAt.current ??= performance.now();');
    expect(start).toBeGreaterThan(-1);
    expect(start).toBeLessThan(effect.indexOf('if (identity === undefined) return;'));
    expect(effect).toContain('const startedAt = firstConnectStartedAt.current;');
  });

  it('handles missed first attempts separately from a reconnect and before enabling guidance', () => {
    expect(socketHandler('connect_error')).toContain('missedFirstConnect.current = true');
    const connect = socketHandler('connect');
    expect(connect).toMatch(
      /missedFirstConnect.current \|\|\s*performance.now\(\) - startedAt >= BOOK_INVALIDATE_MS/,
    );
    const repair = connect.indexOf('recoverInitialBooks(queryClient, delayed,');
    expect(repair).toBeGreaterThan(connect.indexOf('if (bootstrapped.current) resnapshot();'));
    expect(connect.indexOf('setConnection(')).toBeGreaterThan(repair);
  });

  it('pays it only after the connect’s resnapshot', () => {
    const connect = socketHandler('connect');
    const resnapshot = connect.indexOf('if (bootstrapped.current) resnapshot();');
    const paid = connect.indexOf('setResnapshotOwed(queryClient, null);');
    expect(resnapshot).toBeGreaterThan(-1);
    expect(paid).toBeGreaterThan(resnapshot);
    // Keep private debt across an unverified connection. Public reads are paid already.
    expect(connect).toMatch(
      /if \(handshake && !handshake\.isVerified\(\)\)\s*setResnapshotOwed\(queryClient, PRIVATE_SNAPSHOT_KEYS\);\s*else setResnapshotOwed\(queryClient, null\);/,
    );
    expect(connect.indexOf('setResnapshotOwed(')).toBeGreaterThan(resnapshot);
  });

  it('sets it on a disconnect only for a bootstrapped socket that will reconnect', () => {
    expect(socketHandler('disconnect')).toContain(
      'if (bootstrapped.current && socket.active) setResnapshotOwed(queryClient, snapshotKeys);',
    );
  });

  it('owes the very keys resnapshot reads', () => {
    expect(effect).toContain(
      'const snapshotKeys =\n      identity === null ? SNAPSHOT_KEYS : [...SNAPSHOT_KEYS, ...PRIVATE_SNAPSHOT_KEYS];',
    );
    const resnapshot = effect.slice(effect.indexOf('const resnapshot = () => {'));
    const reads = resnapshot.slice(0, resnapshot.indexOf('\n    };'));
    expect(reads).toContain('for (const queryKey of SNAPSHOT_KEYS) {');
    expect(reads).toContain('handshake?.requestRecovery();');
    expect(reads).not.toContain('PRIVATE_SNAPSHOT_KEYS');
    expect(effect).toMatch(
      /recover\(\) \{\s*for \(const queryKey of PRIVATE_SNAPSHOT_KEYS\) \{\s*void restartQueries\(queryClient, queryKey\);/,
    );
    // The union remains owed until connect, only private reads until verification.
    const owed = [...effect.matchAll(/setResnapshotOwed\(queryClient, ([^)]+)\)/g)].map(
      (match) => match[1],
    );
    expect(new Set(owed)).toEqual(new Set(['snapshotKeys', 'PRIVATE_SNAPSHOT_KEYS', 'null']));
  });

  it('gates the private part of every signal independently of public recovery (#463)', () => {
    const guard = 'if (identity === null || !handshake?.acceptEvent()) return;';
    for (const kind of ['balance', 'position', 'notification']) {
      const start = effect.indexOf(`'user:${kind}': (raw: unknown) => {`);
      const user = effect.slice(start, effect.indexOf('\n      },', start));
      expect(start).toBeGreaterThan(0);
      expect(user.indexOf(guard)).toBeGreaterThan(0);
      expect(user.indexOf(guard)).toBeLessThan(user.indexOf('.safeParse(raw)'));
    }
    for (const [kind, check, firstPrivateCall] of [
      ['book', 'isVerified', 'bookRestartsOwnOrders('],
      ['status', 'acceptEvent', 'refreshMyMarketDisputeOnStatus('],
    ] as const) {
      const start = effect.indexOf(`'market:${kind}': (raw: unknown) => {`);
      const signal = effect.slice(start, effect.indexOf('\n      },', start));
      const gate = signal.indexOf(`if (!handshake?.${check}()) return;`);
      expect(start).toBeGreaterThan(0);
      expect(signal.indexOf('refreshBook(')).toBeGreaterThan(0);
      expect(gate).toBeGreaterThan(signal.indexOf('refreshBook('));
      expect(gate).toBeLessThan(signal.indexOf(firstPrivateCall));
    }
    expect(effect).toMatch(
      /mismatch\(retry\) \{[^}]*cancelPrivateRounds\(\);[^}]*refreshSession\(\);/,
    );
    expect(socketHandler('disconnect')).toContain('cancelPrivateRounds();');
  });

  it('recovers a missed dispute decision only on a verified account, even at the same judgement version', async () => {
    const roots = source.slice(source.indexOf('const PRIVATE_SNAPSHOT_KEYS = ['));
    expect(roots.slice(0, roots.indexOf('] as const;'))).toContain('MY_MARKET_DISPUTE_KEY,');
    const client = getQueryClient();
    const key = myMarketDisputeKey(ID, TEST_ACCOUNT);
    const pending = { judgementVersion: 1, dispute: { status: 'pending', retractable: true } };
    const dismissed = { judgementVersion: 1, dispute: { status: 'dismissed', retractable: false } };
    const read = vi.fn(() => Promise.resolve(dismissed));
    client.setQueryData(key, pending);
    const observer = new QueryObserver(client, {
      queryKey: key,
      staleTime: Infinity,
      queryFn: read,
    });
    const stop = observer.subscribe(() => undefined);
    const socket = { connected: true, id: 'one', disconnect: vi.fn(), connect: vi.fn() };
    const handshake = createAccountHandshake(socket, TEST_ACCOUNT, vi.fn(), {
      recover: () => void restartQueries(client, MY_MARKET_DISPUTE_KEY),
      mismatch: vi.fn(),
    });
    try {
      handshake.onReply({ socketId: 'one', matched: false });
      expect(handshake.acceptEvent()).toBe(false); // market:status while anonymous
      handshake.reset();
      socket.id = 'two';
      handshake.requestRecovery();
      handshake.onReply({ socketId: 'one', matched: true });
      expect(read).not.toHaveBeenCalled();
      expect(observer.getCurrentResult().data).toEqual(pending);
      handshake.onReply({ socketId: 'two', matched: true });
      await vi.waitFor(() => expect(observer.getCurrentResult().data).toEqual(dismissed));
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      handshake.reset();
      stop();
      client.clear();
    }
  });

  it('owes it at a rebuilt socket’s start only after the tab connected once, and clears it with the socket', () => {
    const start = effect.slice(0, effect.indexOf('const socket = io('));
    expect(start).toContain(
      'if (bootstrapped.current) setResnapshotOwed(queryClient, snapshotKeys);',
    );
    const cleanup = effect.slice(effect.lastIndexOf('    return () => {'));
    expect(cleanup).toContain('setResnapshotOwed(queryClient, null);');
    // After the listeners go, so the teardown's own `disconnect()` cannot set it again.
    expect(cleanup.indexOf('setResnapshotOwed(queryClient, null);')).toBeGreaterThan(
      cleanup.indexOf('socket.removeAllListeners();'),
    );
  });
});
