import {
  type InfiniteData,
  InfiniteQueryObserver,
  QueryClient,
  QueryObserver,
  partialMatchKey,
} from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import {
  type AdminMarket,
  type AdminRelatedMarket,
  type Category,
  type MarketSummary,
  api,
} from '@/lib/api';
import {
  CATEGORIES_QUERY_KEY,
  DEFAULT_MARKET_FILTERS,
  homeMarketsKey,
  marketsKey,
  relatedMarketsKey,
} from '@/lib/market-keys';
import { type MarketPage, type MarketPages } from '@/lib/market-live';
import { getQueryClient } from '@/lib/query-client';
import { relatedSearchSection } from '@/lib/related-markets';
import { relatedMarketsInfiniteQueryOptions } from './use-markets';
import { ADMIN_RECONCILIATION_KEY } from './use-reconciliation';
import { adminMarketMakerKey } from './use-admin-market-maker';
import { treasuryBalanceKey } from './use-treasury';
import {
  ADMIN_JUDGEMENT_COMPENSATION_RECIPIENTS_KEY,
  ADMIN_MARKETS_KEY,
  ADMIN_MARKET_DISPUTES_KEY,
  ADMIN_MARKET_JUDGEMENTS_KEY,
  ADMIN_MARKET_JUDGEMENT_INCIDENTS_KEY,
  ADMIN_MARKET_CANCEL_REQUESTS_KEY,
  ADMIN_MARKET_PAUSE_DECISIONS_KEY,
  ADMIN_MARKET_REVIEWS_KEY,
  ADMIN_MARKET_SUPPLEMENTS_KEY,
  ADMIN_RELATED_MARKETS_KEY,
  adminJudgementCompensationRecipientsKey,
  adminJudgementCompensationRecipientsQueryOptions,
  adminMarketDisputesKey,
  adminMarketCancelRequestsQueryOptions,
  adminMarketDisputesQueryOptions,
  adminMarketJudgementIncidentsQueryOptions,
  adminMarketJudgementsQueryOptions,
  adminMarketKey,
  adminMarketPauseDecisionsQueryOptions,
  adminMarketReviewsQueryOptions,
  adminMarketSupplementsQueryOptions,
  adminMarketQueryOptions,
  adminRelatedMarketsKey,
  adminRelatedSearchKey,
  adminRelatedSearchQueryOptions,
  applyMarket,
  applyRelatedMarkets,
  marketFillsKey,
  refreshAfterMarketFormRefusal,
} from './use-admin-markets';

const ID = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';

const draft: AdminMarket = {
  representativeTheme: null,
  series: null,
  id: ID,
  slug: 'rate-cut-2026',
  title: '기준금리 인하?',
  description: null,
  yesCondition: '한국은행이 기준금리를 내리면 YES.',
  noCondition: '',
  eventDeadline: null,
  primarySource: null,
  fallbackSources: [],
  fallbackCondition: '',
  longDelayDays: null,
  delayHandling: '',
  category: { slug: 'economy', nameKo: '경제' },
  imageUrl: null,
  status: 'draft',
  judgementDelayed: false,
  disputeUnderReview: false,
  lastPrice: null,
  lastFillAt: null,
  lastPrice24hAgo: null,
  volumeCoin: '0',
  tradeCount: 0,
  traderCount: 0,
  statsRevision: '0',
  scheduledOpenAt: null,
  closeAt: '2026-10-01T00:00:00.000Z',
  scheduledAnnouncementAt: null,
  scheduledJudgementAt: null,
  judgementTimeZone: null,
  openAt: null,
  resolvedResult: null,
  resolvedAt: null,
  settledAt: null,
  createdAt: '2026-09-01T00:00:00.000Z',
  updatedAt: '2026-09-01T00:00:00.000Z',
  createdBy: 'admin',
  openInterest: { yes: 0, no: 0 },
  settlementSteps: [],
  statusEventId: '1',
  events: [],
  tags: [],
  // No rule version (#80): not opened yet, or opened before #80 (D4).
  ruleVersion: null,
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
  supplement: { pending: null, log: [] },
  pause: { history: [], pending: null, log: [] },
  cancel: { pending: null, log: [] },
  // Not judged (#152): no judgement, none waiting, the dispute window decided.
  judgementVersion: null,
  disputeDeadline: null,
  disputeOpen: false,
  disputes: { holding: 0, items: [] },
  judgementDelay: null,
  judgementDelays: [],
  judgement: { current: null, history: [], pending: null, log: [], disputeWindowUndecided: false },
  judgementIncident: {
    registrable: false,
    confirmable: false,
    pending: null,
    confirmed: null,
    log: [],
    compensation: null,
  },
  missingOpenItems: [],
  leadCloseGapMinutes: null,
  priceProtectionTicks: null,
  // Never submitted (#78): no request, no editor, no record.
  liquidity: { current: null, openedVersion: null, history: [] },
  assignedAdmin: null,
  openReadiness: { hold: null, knownResultHold: null, warnings: [] },
  review: {
    pending: null,
    contentVersion: { version: 1, changedItems: [], by: null, at: null },
    createdBy: { id: 'admin', nickname: '운영자' },
    editors: [],
    sameCondition: [],
    log: [],
    validation: null,
  },
};

const inReview: AdminMarket = { ...draft, status: 'review' };
const opened: AdminMarket = { ...draft, status: 'open', openAt: '2026-09-07T00:00:00.000Z' };

/**
 * The detail screen as it stands after one good load with the API gone: an observer is
 * mounted (so an invalidation actually refetches — with none, `refetchType: 'active'` matches
 * nothing and any assertion here would pass against the unfixed code too), the first fetch
 * answers `first` (the draft unless given), every later one fails.
 */
async function loadedDetail(
  id = ID,
  queryKey: readonly unknown[] = adminMarketKey(id),
  first: AdminMarket = draft,
) {
  let fetches = 0;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const observer = new QueryObserver<AdminMarket>(queryClient, {
    queryKey,
    queryFn: () => {
      fetches += 1;
      return fetches === 1 ? Promise.resolve(first) : Promise.reject(new Error('API is down'));
    },
    retry: false,
  });
  const unsubscribe = observer.subscribe(() => undefined);
  await observer.refetch();
  return { queryClient, observer, unsubscribe, fetches: () => fetches };
}

describe('applyMarket', () => {
  it('invalidates the private worker observations after a market transition without putting them in public cache', async () => {
    const queryClient = new QueryClient();
    try {
      const key = adminMarketMakerKey(ID);
      queryClient.setQueryData(key, { observed: 'before transition' });
      queryClient.setQueryData(treasuryBalanceKey, { observed: 'before allocation' });
      await applyMarket(queryClient, ID, opened);
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(treasuryBalanceKey)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryData(key)).toEqual({ observed: 'before transition' });
    } finally {
      queryClient.clear();
    }
  });
  it.each(['holds', 'results', 'hold'])(
    'refreshes cached reconciliation %s on returning after a pause recovery inside staleTime',
    async (part) => {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: 30_000 } },
      });
      const queryKey = [...ADMIN_RECONCILIATION_KEY, part];
      await queryClient.fetchQuery({ queryKey, queryFn: () => Promise.resolve('before recovery') });
      await applyMarket(queryClient, ID, opened);
      const fetch = vi.fn(() => Promise.resolve('after recovery'));
      const observer = new QueryObserver(queryClient, { queryKey, queryFn: fetch });
      const unsubscribe = observer.subscribe(() => undefined);
      try {
        await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe('after recovery'));
        expect(fetch).toHaveBeenCalledTimes(1);
      } finally {
        unsubscribe();
        queryClient.clear();
      }
    },
  );
  it('keeps the transitioned row on screen when the invalidation refetch fails', async () => {
    // The bug this pins: the approval succeeded and opened the market at once (#21, ADR-0100),
    // so the admin was told it opened. With the response discarded and the refetch failing,
    // react-query keeps the row it had — `review`, with a live 승인, under a success toast.
    const { queryClient, observer, unsubscribe, fetches } = await loadedDetail(
      ID,
      adminMarketKey(ID),
      inReview,
    );
    try {
      expect(observer.getCurrentResult().data?.status).toBe('review');

      await applyMarket(queryClient, ID, opened);

      const result = observer.getCurrentResult();
      expect(result.data?.status).toBe('open');
      expect(result.data?.openAt).toBe(opened.openAt);
      // The screen's own policy is untouched: the cached row stays and the notice still says
      // the latest could not be loaded (it is not a first-load failure that empties the page).
      expect(result.isRefetchError).toBe(true);
      expect(result.isLoadingError).toBe(false);
      // The seed costs no request, and the invalidation asks exactly once.
      expect(fetches()).toBe(2);
      // Still invalidated, so the next window focus tries again.
      expect(queryClient.getQueryState(adminMarketKey(ID))?.isInvalidated).toBe(true);
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  it('seeds the detail only, and invalidates the fills and every filtered list page', async () => {
    // A transition answers with the market, not with its fills or with any list page: those
    // are invalidated so they reload, never written from this response.
    const { queryClient, unsubscribe } = await loadedDetail();
    try {
      queryClient.setQueryData(marketFillsKey(ID), []);
      queryClient.setQueryData(homeMarketsKey(DEFAULT_MARKET_FILTERS), {
        pages: [],
        pageParams: [],
      });
      queryClient.setQueryData([...ADMIN_MARKETS_KEY, 'draft'], []);

      await applyMarket(queryClient, ID, opened);

      expect(queryClient.getQueryData(marketFillsKey(ID))).toEqual([]);
      expect(queryClient.getQueryState(marketFillsKey(ID))?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(homeMarketsKey(DEFAULT_MARKET_FILTERS))?.isInvalidated).toBe(
        true,
      );
      expect(queryClient.getQueryState([...ADMIN_MARKETS_KEY, 'draft'])?.isInvalidated).toBe(true);
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  it('puts an approved judgement on screen — 잠정 결과 with its deadline — whatever the refetch does', async () => {
    // The approval answers the market as its transaction committed it (#152, ADR-0103):
    // PROVISIONAL, the result, the version and the dispute deadline fixed then — and no settlement
    // step, which the worker's confirmation at the deadline writes. The 판정 panel and the
    // deadline's re-read (`provisionalMarketPollDelay`) read that row even when the refetch after
    // it fails.
    const { queryClient, observer, unsubscribe } = await loadedDetail();
    const deadline = '2026-10-02T00:05:00.000Z';
    const judged: AdminMarket = {
      ...opened,
      status: 'provisional',
      resolvedResult: 'YES',
      judgementVersion: 1,
      disputeDeadline: deadline,
      statusEventId: '4',
    };
    try {
      await applyMarket(queryClient, ID, judged);

      const result = observer.getCurrentResult();
      expect(result.data?.status).toBe('provisional');
      expect(result.data?.disputeDeadline).toBe(deadline);
      expect(result.data?.settlementSteps).toEqual([]);
      expect(result.isRefetchError).toBe(true);
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  it('lands a transition opened from an upper-case URL on the key that screen reads', async () => {
    // The two decisions the detail screen is made of, composed the way it composes them: the
    // query is keyed by `adminMarketQueryOptions(routeId)` and every child writes through
    // `market.id`. A uuid is accepted in either case and answered in lower, so keying on the
    // segment as typed left the write on a key the screen never read — the status badge and
    // the transition buttons kept the old row while the toast said otherwise.
    const routeId = ID.toUpperCase();
    const key = adminMarketQueryOptions(routeId).queryKey;
    expect(key).toEqual(adminMarketKey(ID));
    const { queryClient, observer, unsubscribe } = await loadedDetail(routeId, key);
    try {
      // What RecentFills reads, keyed on the same `market.id` its sibling writes through.
      queryClient.setQueryData(marketFillsKey(opened.id), []);

      await applyMarket(queryClient, opened.id, opened);

      expect(observer.getCurrentResult().data?.status).toBe('open');
      // And the fills of that market are asked for again — the half fix (route id for the
      // detail, response id for the fills) breaks exactly this.
      expect(queryClient.getQueryState(marketFillsKey(opened.id))?.isInvalidated).toBe(true);
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  it('sends no request for a segment that cannot name a market', () => {
    expect(adminMarketQueryOptions('abc').enabled).toBe(false);
    expect(adminMarketQueryOptions(ID).enabled).toBe(true);
    expect(adminMarketQueryOptions(ID).queryKey).toEqual(adminMarketKey(ID));
  });
});

const OTHER_ID = '9c858901-8a57-4791-81fe-4c455b099bc9';

/** B as A's admin list holds it once linked: the list row plus who linked it and when. */
const linkedOther: AdminRelatedMarket = {
  representativeTheme: null,
  series: null,
  id: OTHER_ID,
  slug: 'other',
  title: '다른 시장',
  category: { slug: 'economy', nameKo: '경제' },
  imageUrl: null,
  status: 'open',
  judgementDelayed: false,
  disputeUnderReview: false,
  lastPrice: null,
  lastFillAt: null,
  volumeCoin: '0',
  tradeCount: 0,
  traderCount: 0,
  statsRevision: '0',
  closeAt: '2026-10-01T00:00:00.000Z',
  openAt: '2026-09-07T00:00:00.000Z',
  scheduledOpenAt: null,
  resolvedResult: null,
  judgementVersion: null,
  disputeDeadline: null,
  disputeOpen: false,
  statusEventId: '2',
  createdAt: '2026-09-01T00:00:00.000Z',
  linkedBy: { id: 'admin', nickname: '관리자' },
  linkedAt: '2026-09-08T00:00:00.000Z',
};

/** A public 관련 시장 list as the detail holds it: one page, no cursor. */
const relatedPages = (): MarketPages => ({
  pages: [{ items: [], nextCursor: null }],
  pageParams: [undefined],
});

/**
 * A's 관련 시장 panel after one good load with the API gone: mounted, so the invalidation really
 * refetches (see `loadedDetail`); the first fetch answers no links, every later one fails.
 */
async function loadedLinks() {
  let fetches = 0;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const observer = new QueryObserver<AdminRelatedMarket[]>(queryClient, {
    queryKey: adminRelatedMarketsKey(ID),
    queryFn: () => {
      fetches += 1;
      return fetches === 1 ? Promise.resolve([]) : Promise.reject(new Error('API is down'));
    },
    retry: false,
  });
  const unsubscribe = observer.subscribe(() => undefined);
  await observer.refetch();
  return { queryClient, observer, unsubscribe, fetches: () => fetches };
}

/**
 * One market's 관련 시장 list mounted on `queryClient` (so an invalidation really refetches, see
 * `loadedDetail`), answering `rows` every time and counting its requests.
 */
function mountedLinks(queryClient: QueryClient, id: string, rows: AdminRelatedMarket[]) {
  let fetches = 0;
  const observer = new QueryObserver<AdminRelatedMarket[]>(queryClient, {
    queryKey: adminRelatedMarketsKey(id),
    queryFn: () => {
      fetches += 1;
      return Promise.resolve(rows);
    },
    retry: false,
  });
  const unsubscribe = observer.subscribe(() => undefined);
  return { loaded: observer.refetch(), unsubscribe, fetches: () => fetches };
}

describe('refreshAfterMarketFormRefusal (#17)', () => {
  it("reads the form's category list again after a refusal naming the category, and only then", async () => {
    // The tree moved under the form: the category picked was hidden, or got its first
    // sub-category, in another tab. The select must drop it, or offer the sub-categories the
    // field's message points at, without waiting for the list to go stale.
    const economy: Category = {
      id: 1,
      slug: 'economy',
      nameKo: '경제',
      sortOrder: 10,
      parentId: null,
    };
    const rates: Category = { id: 2, slug: 'rates', nameKo: '금리', sortOrder: 10, parentId: 1 };
    let answer = [economy];
    let fetches = 0;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const observer = new QueryObserver<Category[]>(queryClient, {
      queryKey: CATEGORIES_QUERY_KEY,
      queryFn: () => {
        fetches += 1;
        return Promise.resolve(answer);
      },
    });
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      await vi.waitFor(() => expect(observer.getCurrentResult().data).toEqual([economy]));
      queryClient.setQueryData(adminMarketKey(ID), draft);
      answer = [economy, rates];

      // A rule item's input, a fallback source's (#23) included, is no category either.
      for (const field of [
        'slug',
        'tags',
        'closeAt',
        'yesCondition',
        'fallbackSources.1.url',
      ] as const) {
        await refreshAfterMarketFormRefusal(queryClient, field);
      }
      expect(fetches).toBe(1);
      expect(queryClient.getQueryState(CATEGORIES_QUERY_KEY)?.isInvalidated).toBe(false);

      await refreshAfterMarketFormRefusal(queryClient, 'categoryId');
      expect(fetches).toBe(2);
      expect(observer.getCurrentResult().data).toEqual([economy, rates]);
      // Nothing else: the market itself did not change.
      expect(queryClient.getQueryState(adminMarketKey(ID))?.isInvalidated).toBe(false);
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });
});

describe('applyRelatedMarkets (#65, ADR-0068)', () => {
  it('keeps the links the write answered on screen when the refetch after it fails', async () => {
    // The same hazard `applyMarket` pins: the POST linked B, the toast says so, and a refetch
    // that fails would otherwise leave '연결된 관련 시장이 없습니다.' under it.
    const { queryClient, observer, unsubscribe, fetches } = await loadedLinks();
    try {
      expect(observer.getCurrentResult().data).toEqual([]);

      await applyRelatedMarkets(queryClient, ID, OTHER_ID, [linkedOther]);

      const result = observer.getCurrentResult();
      expect(result.data).toEqual([linkedOther]);
      expect(result.isRefetchError).toBe(true);
      // The seed costs no request, and the invalidation asks exactly once.
      expect(fetches()).toBe(2);
      expect(queryClient.getQueryState(adminRelatedMarketsKey(ID))?.isInvalidated).toBe(true);
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  it("asks again for the other market's links and every public 관련 시장 list, and nothing else", async () => {
    // Both details change (two-way, ADR-0061 decision 1, item 19): B's admin panel, cached empty
    // a moment ago and still inside `staleTime`, must not mount on that list; nor may A's or B's
    // public section this tab holds. The answer is A's links, so B's are never written from it.
    const { queryClient, unsubscribe } = await loadedLinks();
    try {
      queryClient.setQueryData(adminRelatedMarketsKey(OTHER_ID), []);
      queryClient.setQueryData(relatedMarketsKey(ID), relatedPages());
      queryClient.setQueryData(relatedMarketsKey(OTHER_ID), relatedPages());
      queryClient.setQueryData(marketsKey(DEFAULT_MARKET_FILTERS), relatedPages());
      queryClient.setQueryData(adminMarketKey(ID), draft);

      await applyRelatedMarkets(queryClient, ID, OTHER_ID, [linkedOther]);

      const state = (key: readonly unknown[]) => queryClient.getQueryState(key);
      expect(queryClient.getQueryData(adminRelatedMarketsKey(OTHER_ID))).toEqual([]);
      expect(state(adminRelatedMarketsKey(OTHER_ID))?.isInvalidated).toBe(true);
      expect(state(relatedMarketsKey(ID))?.isInvalidated).toBe(true);
      expect(state(relatedMarketsKey(OTHER_ID))?.isInvalidated).toBe(true);
      // A link moves no market (#65's AC): the detail and the home's lists are left alone.
      expect(state(adminMarketKey(ID))?.isInvalidated).toBe(false);
      expect(queryClient.getQueryData(adminMarketKey(ID))).toBe(draft);
      expect(state(marketsKey(DEFAULT_MARKET_FILTERS))?.isInvalidated).toBe(false);
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  it("keeps the links out of the detail's seed, and the picker's search inside the lists'", () => {
    // The links sit under their own root, not under `adminMarketKey(id)`: a transition's seed of
    // the detail never lands on them. The picker's search sits under the admin list's prefix, so
    // a transition re-reads the statuses it shows — as an object element, so no status filter's
    // entry is it.
    expect(partialMatchKey(adminRelatedMarketsKey(ID), adminMarketKey(ID))).toBe(false);
    expect(partialMatchKey(adminRelatedMarketsKey(ID), ADMIN_RELATED_MARKETS_KEY)).toBe(true);
    expect(adminRelatedMarketsKey(ID.toUpperCase())).toEqual(adminRelatedMarketsKey(ID));
    expect(partialMatchKey(adminRelatedSearchKey('첫눈'), ADMIN_MARKETS_KEY)).toBe(true);
    for (const status of ['all', 'draft', 'open']) {
      expect(partialMatchKey(adminRelatedSearchKey('첫눈'), [...ADMIN_MARKETS_KEY, status])).toBe(
        false,
      );
    }
  });

  it("re-reads every other market's links on a transition, never seeds them, and leaves its own", async () => {
    // Review on #65: each row of a 관련 시장 list badges the market at its other end. B's list
    // holds A, so A's transition must reach it — or B's panel, mounted again inside `staleTime`,
    // goes on calling A '초안' under a hint that says a draft is not shown. A's own list holds only
    // other markets, which A's transition does not move, and it is mounted on A's screen: asking
    // it again would be one request per write for nothing. (This test pinned the opposite for
    // every list before: no transition asked any of them.)
    const { queryClient, unsubscribe } = await loadedDetail();
    const THIRD_ID = 'c3d4e5f6-0000-4000-8000-000000000003';
    const linkedSelf: AdminRelatedMarket = {
      ...linkedOther,
      id: ID,
      slug: draft.slug,
      title: draft.title,
      status: 'draft',
      openAt: null,
    };
    const own = mountedLinks(queryClient, ID, [linkedOther]);
    const other = mountedLinks(queryClient, OTHER_ID, [linkedSelf]);
    try {
      await Promise.all([own.loaded, other.loaded]);
      // A third market's list, cached but not on screen: marked, and its next mount asks.
      queryClient.setQueryData(adminRelatedMarketsKey(THIRD_ID), [linkedSelf]);
      queryClient.setQueryData(adminRelatedSearchKey('첫눈'), relatedPages());

      await applyMarket(queryClient, ID, opened);

      const state = (key: readonly unknown[]) => queryClient.getQueryState(key);
      expect(own.fetches()).toBe(1);
      expect(state(adminRelatedMarketsKey(ID))?.isInvalidated).toBe(false);
      expect(queryClient.getQueryData(adminRelatedMarketsKey(ID))).toEqual([linkedOther]);
      expect(other.fetches()).toBe(2);
      expect(state(adminRelatedMarketsKey(THIRD_ID))?.isInvalidated).toBe(true);
      // Nothing is written into a list: the seed is the detail's alone.
      expect(queryClient.getQueryData(adminRelatedMarketsKey(THIRD_ID))).toEqual([linkedSelf]);
      expect(state(adminRelatedSearchKey('첫눈'))?.isInvalidated).toBe(true);
    } finally {
      own.unsubscribe();
      other.unsubscribe();
      unsubscribe();
      queryClient.clear();
    }
  });

  it('asks again for every public 관련 시장 list on a transition or an edit, and writes none', async () => {
    // Codex review on #214: which markets a public 관련 시장 list shows is decided by their
    // statuses, and each card carries the title. B's public list was read while A was a draft,
    // so it held no A; the admin approves A and it opens (every transition and the edit come
    // here, through `applyMarket`) and goes back to B's detail inside `staleTime` — the cached
    // page would come back with A still missing. Those lists are not on screen during the admin
    // write and no socket room repairs them, so the whole family is marked: A's own and B's, not
    // mounted, are asked on their next mount; one that is mounted asks now. Nothing is written
    // into them.
    const { queryClient, unsubscribe } = await loadedDetail();
    const THIRD_ID = 'c3d4e5f6-0000-4000-8000-000000000003';
    let fetches = 0;
    const mounted = new InfiniteQueryObserver<
      MarketPage,
      Error,
      MarketPages,
      readonly unknown[],
      string | undefined
    >(queryClient, {
      ...relatedMarketsInfiniteQueryOptions(THIRD_ID),
      queryFn: () => {
        fetches += 1;
        return Promise.resolve({ items: [], nextCursor: null });
      },
      retry: false,
    });
    const unsubscribeMounted = mounted.subscribe(() => undefined);
    try {
      await mounted.refetch();
      const held = relatedPages();
      queryClient.setQueryData(relatedMarketsKey(ID), held);
      queryClient.setQueryData(relatedMarketsKey(OTHER_ID), held);
      const before = fetches;

      await applyMarket(queryClient, ID, opened);

      const state = (key: readonly unknown[]) => queryClient.getQueryState(key);
      expect(state(relatedMarketsKey(OTHER_ID))?.isInvalidated).toBe(true);
      expect(state(relatedMarketsKey(ID))?.isInvalidated).toBe(true);
      expect(fetches).toBe(before + 1);
      expect(queryClient.getQueryData(relatedMarketsKey(OTHER_ID))).toBe(held);
    } finally {
      unsubscribeMounted();
      unsubscribe();
      queryClient.clear();
    }
  });
});

/** One page of the picker's search, as the API answers it. */
type SearchPage = { items: MarketSummary[]; nextCursor: string | null };

const found = (id: string, title: string): MarketSummary => ({
  representativeTheme: null,
  series: null,
  id,
  slug: id,
  title,
  category: { slug: 'economy', nameKo: '경제' },
  imageUrl: null,
  status: 'open',
  judgementDelayed: false,
  disputeUnderReview: false,
  lastPrice: null,
  lastFillAt: null,
  volumeCoin: '0',
  tradeCount: 0,
  traderCount: 0,
  statsRevision: '0',
  closeAt: '2026-10-01T00:00:00.000Z',
  openAt: '2026-09-07T00:00:00.000Z',
  scheduledOpenAt: null,
  resolvedResult: null,
  judgementVersion: null,
  disputeDeadline: null,
  disputeOpen: false,
  statusEventId: '2',
  createdAt: '2026-09-01T00:00:00.000Z',
});

describe('the 관련 시장 picker’s search (#65, ADR-0068)', () => {
  it('shows no row of the last term, and no 더 보기, while a newly submitted term loads', async () => {
    // Codex review on #214: with the last term's pages held as a placeholder, the panel drew
    // them as ready rows under the new term while a slow request ran, each with a live 연결, so a
    // press linked a market the submitted search had not found. An observer over the hook's own
    // options (so whatever placeholder they hold is held here too), read through the panel's own
    // reading of it (`relatedSearchSection`).
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const snow = found(OTHER_ID, '첫눈이 11월에 올까?');
    const rain = found('c3d4e5f6-0000-4000-8000-000000000003', '비가 올까?');
    let answerRain: (page: SearchPage) => void = () => undefined;
    const asked: string[] = [];
    const options = (q: string) => ({
      ...adminRelatedSearchQueryOptions(q),
      queryFn: () => {
        asked.push(q);
        return q === '첫눈'
          ? Promise.resolve<SearchPage>({ items: [snow], nextCursor: 'cursor-0' })
          : new Promise<SearchPage>((resolve) => {
              answerRain = resolve;
            });
      },
      retry: false,
    });
    const observer = new InfiniteQueryObserver<
      SearchPage,
      Error,
      InfiniteData<SearchPage, string | undefined>,
      readonly unknown[],
      string | undefined
    >(queryClient, options('첫눈'));
    const unsubscribe = observer.subscribe(() => undefined);
    const shown = () => {
      const result = observer.getCurrentResult();
      const rows = result.data?.pages.flatMap((page) => page.items) ?? [];
      return { result, rows, section: relatedSearchSection(result, rows.length) };
    };
    try {
      await vi.waitFor(() => expect(shown().result.isSuccess).toBe(true));
      expect(shown().section).toEqual({ stale: false, body: 'rows', more: true });

      observer.setOptions(options('비'));

      // The new term is asked, and until it answers the area is a skeleton: nothing to link.
      expect(asked).toContain('비');
      const loading = shown();
      expect(loading.section).toEqual({ stale: false, body: 'pending', more: false });
      // No placeholder at all: the last term's pages are not held under the new key.
      expect(loading.result.isPlaceholderData).toBe(false);
      expect(loading.result.data).toBeUndefined();

      answerRain({ items: [rain], nextCursor: null });
      await vi.waitFor(() => expect(shown().result.isSuccess).toBe(true));
      expect(shown().rows).toEqual([rain]);
      expect(shown().section).toEqual({ stale: false, body: 'rows', more: false });
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  it('keys each term on its own entry and asks nothing without one', () => {
    expect(adminRelatedSearchQueryOptions('첫눈').queryKey).toEqual(adminRelatedSearchKey('첫눈'));
    expect(adminRelatedSearchQueryOptions('첫눈').enabled).toBe(true);
    expect(adminRelatedSearchQueryOptions(undefined).enabled).toBe(false);
    // A new term is a new search with its own loading state, as the public search's is.
    expect(adminRelatedSearchQueryOptions('첫눈')).not.toHaveProperty('placeholderData');
  });
});

describe('the 검수 대기 queue (#78, ADR-0099)', () => {
  it('asks `GET /admin/market-reviews` a page per cursor, under the private admin root', async () => {
    const get = vi.spyOn(api, 'GET').mockResolvedValue({
      data: { data: [], meta: { nextCursor: 'c2' } },
      response: new Response(null, { status: 200 }),
    } as never);
    try {
      const options = adminMarketReviewsQueryOptions();
      expect(options.queryKey).toEqual(['admin', 'market-reviews']);
      expect(await options.queryFn({ pageParam: undefined })).toEqual({
        items: [],
        nextCursor: 'c2',
      });
      expect(get).toHaveBeenLastCalledWith('/api/v1/admin/market-reviews', {
        params: { query: {} },
      });
      await options.queryFn({ pageParam: 'c2' });
      expect(get).toHaveBeenLastCalledWith('/api/v1/admin/market-reviews', {
        params: { query: { cursor: 'c2' } },
      });
      expect(options.getNextPageParam({ items: [], nextCursor: null })).toBeUndefined();
      // Its own root segment: no status filter of the admin list is it.
      expect(partialMatchKey(ADMIN_MARKET_REVIEWS_KEY, ADMIN_MARKETS_KEY)).toBe(false);
    } finally {
      get.mockRestore();
    }
  });

  it('is asked again by every admin write to a market: a submission adds a row, a decision takes one', async () => {
    const { queryClient, unsubscribe } = await loadedDetail();
    try {
      queryClient.setQueryData(ADMIN_MARKET_REVIEWS_KEY, { pages: [], pageParams: [] });
      await applyMarket(queryClient, ID, { ...draft, status: 'review' });
      expect(queryClient.getQueryState(ADMIN_MARKET_REVIEWS_KEY)?.isInvalidated).toBe(true);
      // Nothing is written into it: the seed is the detail's alone.
      expect(queryClient.getQueryData(ADMIN_MARKET_REVIEWS_KEY)).toEqual({
        pages: [],
        pageParams: [],
      });
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });
});

describe('the 규칙 보충 대기 queue (#80, ADR-0101)', () => {
  it('asks `GET /admin/market-supplements` a page per cursor, under the private admin root', async () => {
    const get = vi.spyOn(api, 'GET').mockResolvedValue({
      data: { data: [], meta: { nextCursor: 'c2' } },
      response: new Response(null, { status: 200 }),
    } as never);
    try {
      const options = adminMarketSupplementsQueryOptions();
      expect(options.queryKey).toEqual(['admin', 'market-supplements']);
      expect(await options.queryFn({ pageParam: undefined })).toEqual({
        items: [],
        nextCursor: 'c2',
      });
      expect(get).toHaveBeenLastCalledWith('/api/v1/admin/market-supplements', {
        params: { query: {} },
      });
      await options.queryFn({ pageParam: 'c2' });
      expect(get).toHaveBeenLastCalledWith('/api/v1/admin/market-supplements', {
        params: { query: { cursor: 'c2' } },
      });
      expect(options.getNextPageParam({ items: [], nextCursor: null })).toBeUndefined();
      // Its own root segment: neither a status filter of the admin list nor the review queue.
      expect(partialMatchKey(ADMIN_MARKET_SUPPLEMENTS_KEY, ADMIN_MARKETS_KEY)).toBe(false);
      expect(partialMatchKey(ADMIN_MARKET_SUPPLEMENTS_KEY, ADMIN_MARKET_REVIEWS_KEY)).toBe(false);
    } finally {
      get.mockRestore();
    }
  });

  it('is asked again by every admin write to a market: a request adds a row, a decision takes one', async () => {
    const { queryClient, unsubscribe } = await loadedDetail();
    try {
      queryClient.setQueryData(ADMIN_MARKET_SUPPLEMENTS_KEY, { pages: [], pageParams: [] });
      await applyMarket(queryClient, ID, { ...draft, status: 'open' });
      expect(queryClient.getQueryState(ADMIN_MARKET_SUPPLEMENTS_KEY)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryData(ADMIN_MARKET_SUPPLEMENTS_KEY)).toEqual({
        pages: [],
        pageParams: [],
      });
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });
});

describe('the 일시 중단 결정 대기 queue (#114, ADR-0102)', () => {
  it('asks `GET /admin/market-pause-decisions` a page per cursor, under the private admin root', async () => {
    const get = vi.spyOn(api, 'GET').mockResolvedValue({
      data: { data: [], meta: { nextCursor: 'c2' } },
      response: new Response(null, { status: 200 }),
    } as never);
    try {
      const options = adminMarketPauseDecisionsQueryOptions();
      expect(options.queryKey).toEqual(['admin', 'market-pause-decisions']);
      expect(await options.queryFn({ pageParam: undefined })).toEqual({
        items: [],
        nextCursor: 'c2',
      });
      expect(get).toHaveBeenLastCalledWith('/api/v1/admin/market-pause-decisions', {
        params: { query: {} },
      });
      await options.queryFn({ pageParam: 'c2' });
      expect(get).toHaveBeenLastCalledWith('/api/v1/admin/market-pause-decisions', {
        params: { query: { cursor: 'c2' } },
      });
      expect(options.getNextPageParam({ items: [], nextCursor: null })).toBeUndefined();
      // Its own root segment: neither a status filter of the admin list nor another queue.
      for (const other of [
        ADMIN_MARKETS_KEY,
        ADMIN_MARKET_REVIEWS_KEY,
        ADMIN_MARKET_SUPPLEMENTS_KEY,
      ]) {
        expect(partialMatchKey(ADMIN_MARKET_PAUSE_DECISIONS_KEY, other)).toBe(false);
      }
    } finally {
      get.mockRestore();
    }
  });

  it('is asked again by every admin write to a market: a request adds a row, a decision takes one', async () => {
    const { queryClient, unsubscribe } = await loadedDetail();
    try {
      queryClient.setQueryData(ADMIN_MARKET_PAUSE_DECISIONS_KEY, { pages: [], pageParams: [] });
      await applyMarket(queryClient, ID, { ...draft, status: 'paused' });
      expect(queryClient.getQueryState(ADMIN_MARKET_PAUSE_DECISIONS_KEY)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryData(ADMIN_MARKET_PAUSE_DECISIONS_KEY)).toEqual({
        pages: [],
        pageParams: [],
      });
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });
});

describe('the 시장 취소 대기 queue (#20, ADR-0117)', () => {
  it('asks `GET /admin/market-cancel-requests` a page per cursor, under the private admin root', async () => {
    const get = vi.spyOn(api, 'GET').mockResolvedValue({
      data: { data: [], meta: { nextCursor: 'c2' } },
      response: new Response(null, { status: 200 }),
    } as never);
    try {
      const options = adminMarketCancelRequestsQueryOptions();
      expect(options.queryKey).toEqual(['admin', 'market-cancel-requests']);
      expect(await options.queryFn({ pageParam: undefined })).toEqual({
        items: [],
        nextCursor: 'c2',
      });
      expect(get).toHaveBeenLastCalledWith('/api/v1/admin/market-cancel-requests', {
        params: { query: {} },
      });
      await options.queryFn({ pageParam: 'c2' });
      expect(get).toHaveBeenLastCalledWith('/api/v1/admin/market-cancel-requests', {
        params: { query: { cursor: 'c2' } },
      });
      expect(options.getNextPageParam({ items: [], nextCursor: null })).toBeUndefined();
      // Its own root segment: neither a status filter of the admin list nor another queue.
      for (const other of [
        ADMIN_MARKETS_KEY,
        ADMIN_MARKET_REVIEWS_KEY,
        ADMIN_MARKET_SUPPLEMENTS_KEY,
        ADMIN_MARKET_PAUSE_DECISIONS_KEY,
        ADMIN_MARKET_JUDGEMENTS_KEY,
      ]) {
        expect(partialMatchKey(ADMIN_MARKET_CANCEL_REQUESTS_KEY, other)).toBe(false);
      }
    } finally {
      get.mockRestore();
    }
  });

  it('is asked again by every admin write to a market: a request adds a row, a decision takes one', async () => {
    const { queryClient, unsubscribe } = await loadedDetail();
    try {
      queryClient.setQueryData(ADMIN_MARKET_CANCEL_REQUESTS_KEY, { pages: [], pageParams: [] });
      await applyMarket(queryClient, ID, { ...draft, status: 'cancelled' });
      expect(queryClient.getQueryState(ADMIN_MARKET_CANCEL_REQUESTS_KEY)?.isInvalidated).toBe(true);
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });
});

describe('the 판정 승인 대기 queue (#152, ADR-0103)', () => {
  it('asks `GET /admin/market-judgements` a page per cursor, under the private admin root', async () => {
    const get = vi.spyOn(api, 'GET').mockResolvedValue({
      data: { data: [], meta: { nextCursor: 'c2' } },
      response: new Response(null, { status: 200 }),
    } as never);
    try {
      const options = adminMarketJudgementsQueryOptions();
      expect(options.queryKey).toEqual(['admin', 'market-judgements']);
      expect(await options.queryFn({ pageParam: undefined })).toEqual({
        items: [],
        nextCursor: 'c2',
      });
      expect(get).toHaveBeenLastCalledWith('/api/v1/admin/market-judgements', {
        params: { query: {} },
      });
      await options.queryFn({ pageParam: 'c2' });
      expect(get).toHaveBeenLastCalledWith('/api/v1/admin/market-judgements', {
        params: { query: { cursor: 'c2' } },
      });
      expect(options.getNextPageParam({ items: [], nextCursor: null })).toBeUndefined();
      // Its own root segment: neither a status filter of the admin list nor another queue.
      for (const other of [
        ADMIN_MARKETS_KEY,
        ADMIN_MARKET_REVIEWS_KEY,
        ADMIN_MARKET_SUPPLEMENTS_KEY,
        ADMIN_MARKET_PAUSE_DECISIONS_KEY,
      ]) {
        expect(partialMatchKey(ADMIN_MARKET_JUDGEMENTS_KEY, other)).toBe(false);
      }
    } finally {
      get.mockRestore();
    }
  });

  it('is asked again by every admin write to a market: a registration adds a row, a decision takes one', async () => {
    const { queryClient, unsubscribe } = await loadedDetail();
    try {
      queryClient.setQueryData(ADMIN_MARKET_JUDGEMENTS_KEY, { pages: [], pageParams: [] });
      await applyMarket(queryClient, ID, { ...draft, status: 'closed' });
      expect(queryClient.getQueryState(ADMIN_MARKET_JUDGEMENTS_KEY)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryData(ADMIN_MARKET_JUDGEMENTS_KEY)).toEqual({
        pages: [],
        pageParams: [],
      });
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });
});

describe('the 판정 오류 보상’s 대상 계정 (#144 part 2, ADR-0166)', () => {
  it('asks `GET …/judgement-compensations/recipients` a page per cursor, under its own admin root', async () => {
    const get = vi.spyOn(api, 'GET').mockResolvedValue({
      data: { data: [], meta: { nextCursor: 'c2' } },
      response: new Response(null, { status: 200 }),
    } as never);
    try {
      const options = adminJudgementCompensationRecipientsQueryOptions(ID);
      expect(options.queryKey).toEqual(['admin', 'judgement-compensation-recipients', ID]);
      expect(options.queryKey).toEqual(adminJudgementCompensationRecipientsKey(ID));
      expect(await options.queryFn({ pageParam: undefined })).toEqual({
        items: [],
        nextCursor: 'c2',
      });
      expect(get).toHaveBeenLastCalledWith(
        '/api/v1/admin/markets/{id}/judgement-compensations/recipients',
        { params: { path: { id: ID }, query: {} } },
      );
      await options.queryFn({ pageParam: 'c2' });
      expect(get).toHaveBeenLastCalledWith(
        '/api/v1/admin/markets/{id}/judgement-compensations/recipients',
        { params: { path: { id: ID }, query: { cursor: 'c2' } } },
      );
      expect(options.getNextPageParam({ items: [], nextCursor: null })).toBeUndefined();
      // Never under the detail's key, which `applyMarket` seeds with an AdminMarket.
      expect(partialMatchKey(options.queryKey, adminMarketKey(ID))).toBe(false);
    } finally {
      get.mockRestore();
    }
  });

  it('is asked again by every admin write to a market: a request freezes it, an approval pays it', async () => {
    const { queryClient, unsubscribe } = await loadedDetail();
    try {
      const key = adminJudgementCompensationRecipientsKey(ID);
      queryClient.setQueryData(key, { pages: [], pageParams: [] });
      await applyMarket(queryClient, ID, { ...draft, status: 'settled' });
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
      expect(partialMatchKey(key, ADMIN_JUDGEMENT_COMPENSATION_RECIPIENTS_KEY)).toBe(true);
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });
});

describe('the 판정 오류 사건 검토 대기 queue (#144, ADR-0165)', () => {
  it('asks `GET /admin/market-judgement-incidents` a page per cursor, under the private admin root', async () => {
    const get = vi.spyOn(api, 'GET').mockResolvedValue({
      data: { data: [], meta: { nextCursor: 'c2' } },
      response: new Response(null, { status: 200 }),
    } as never);
    try {
      const options = adminMarketJudgementIncidentsQueryOptions();
      expect(options.queryKey).toEqual(['admin', 'market-judgement-incidents']);
      expect(await options.queryFn({ pageParam: undefined })).toEqual({
        items: [],
        nextCursor: 'c2',
      });
      expect(get).toHaveBeenLastCalledWith('/api/v1/admin/market-judgement-incidents', {
        params: { query: {} },
      });
      await options.queryFn({ pageParam: 'c2' });
      expect(get).toHaveBeenLastCalledWith('/api/v1/admin/market-judgement-incidents', {
        params: { query: { cursor: 'c2' } },
      });
      expect(options.getNextPageParam({ items: [], nextCursor: null })).toBeUndefined();
      // Its own root segment: neither a status filter of the admin list nor another queue.
      for (const other of [
        ADMIN_MARKETS_KEY,
        ADMIN_MARKET_REVIEWS_KEY,
        ADMIN_MARKET_SUPPLEMENTS_KEY,
        ADMIN_MARKET_PAUSE_DECISIONS_KEY,
        ADMIN_MARKET_JUDGEMENTS_KEY,
      ]) {
        expect(partialMatchKey(ADMIN_MARKET_JUDGEMENT_INCIDENTS_KEY, other)).toBe(false);
        expect(partialMatchKey(other, ADMIN_MARKET_JUDGEMENT_INCIDENTS_KEY)).toBe(false);
      }
    } finally {
      get.mockRestore();
    }
  });

  it('is asked again by every admin write to a market: a registration adds a row, a decision takes one', async () => {
    const { queryClient, unsubscribe } = await loadedDetail();
    try {
      queryClient.setQueryData(ADMIN_MARKET_JUDGEMENT_INCIDENTS_KEY, { pages: [], pageParams: [] });
      await applyMarket(queryClient, ID, { ...draft, status: 'settled' });
      expect(queryClient.getQueryState(ADMIN_MARKET_JUDGEMENT_INCIDENTS_KEY)?.isInvalidated).toBe(
        true,
      );
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  it('reads once on entry and once per 더 보기, never by a timer (ADR-0138)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] });
    const get = vi.spyOn(api, 'GET').mockResolvedValue({
      data: { data: [], meta: { nextCursor: 'c2' } },
      response: new Response(null, { status: 200 }),
    } as never);
    const queryClient = getQueryClient();
    const observer = new InfiniteQueryObserver(
      queryClient,
      adminMarketJudgementIncidentsQueryOptions() as never,
    );
    const off = observer.subscribe(() => undefined);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(get).toHaveBeenCalledTimes(1);
      await observer.fetchNextPage();
      expect(get).toHaveBeenCalledTimes(2);
      // Ten minutes on screen: no poll.
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(get).toHaveBeenCalledTimes(2);
    } finally {
      off();
      queryClient.clear();
      get.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe('이의 접수 (#175, ADR-0104)', () => {
  it('asks `GET /admin/market-disputes` per half, a page per cursor, under the private admin root', async () => {
    const get = vi.spyOn(api, 'GET').mockResolvedValue({
      data: { data: [], meta: { nextCursor: 'c2' } },
      response: new Response(null, { status: 200 }),
    } as never);
    try {
      for (const status of ['pending', 'decided'] as const) {
        const options = adminMarketDisputesQueryOptions(status);
        expect(options.queryKey).toEqual(['admin', 'market-disputes', status]);
        expect(await options.queryFn({ pageParam: undefined })).toEqual({
          items: [],
          nextCursor: 'c2',
        });
        expect(get).toHaveBeenLastCalledWith('/api/v1/admin/market-disputes', {
          params: { query: { status } },
        });
        await options.queryFn({ pageParam: 'c2' });
        expect(get).toHaveBeenLastCalledWith('/api/v1/admin/market-disputes', {
          params: { query: { status, cursor: 'c2' } },
        });
        expect(options.getNextPageParam({ items: [], nextCursor: null })).toBeUndefined();
        // Under one prefix, so one invalidation asks both halves again.
        expect(partialMatchKey(adminMarketDisputesKey(status), ADMIN_MARKET_DISPUTES_KEY)).toBe(
          true,
        );
      }
      // Its own root segment: neither a status filter of the admin list nor another queue.
      for (const other of [
        ADMIN_MARKETS_KEY,
        ADMIN_MARKET_REVIEWS_KEY,
        ADMIN_MARKET_SUPPLEMENTS_KEY,
        ADMIN_MARKET_PAUSE_DECISIONS_KEY,
        ADMIN_MARKET_JUDGEMENTS_KEY,
      ]) {
        expect(partialMatchKey(ADMIN_MARKET_DISPUTES_KEY, other)).toBe(false);
      }
    } finally {
      get.mockRestore();
    }
  });

  it('is asked again by every admin write to a market: a 기각 or a 수용 moves a row between halves', async () => {
    const { queryClient, unsubscribe } = await loadedDetail();
    try {
      for (const status of ['pending', 'decided'] as const) {
        queryClient.setQueryData(adminMarketDisputesKey(status), { pages: [], pageParams: [] });
      }
      await applyMarket(queryClient, ID, { ...draft, status: 'provisional' });
      for (const status of ['pending', 'decided'] as const) {
        expect(queryClient.getQueryState(adminMarketDisputesKey(status))?.isInvalidated).toBe(true);
      }
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });
});
