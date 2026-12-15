'use client';

import { type AdminDisputeListStatus } from '@buddha/shared';
import {
  type QueryClient,
  hashKey,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  type AdminDisputeQueueItem,
  type AdminMarket,
  type AdminJudgementCompensationRecipient,
  type AdminMarketJudgementIncidentQueueItem,
  type AdminMarketJudgementQueueItem,
  type AdminMarketCancelItem,
  type AdminMarketNewsItem,
  type AdminMarketPauseDecisionItem,
  type AdminMarketReviewItem,
  type AdminMarketSupplementItem,
  type AdminRelatedMarket,
  type Fill,
  type MarketSummary,
  api,
  unwrap,
} from '@/lib/api';
import { type MarketFormField, adminMarketPollInterval, marketIdParam } from '@/lib/market-admin';
import {
  ADMIN_MARKET_KEY,
  CATEGORIES_QUERY_KEY,
  MARKET_FILLS_KEY,
  MARKET_RELATED_KEY,
  marketFillsKey,
} from '@/lib/market-keys';
import { marketNewsKey } from '@/lib/market-news';
import { readOnFirstMount } from '@/lib/market-depth-live';
import { refreshHomeMarkets } from '@/lib/home-markets';
import { relatedSearchQuery } from '@/lib/related-markets';
import {
  HOME_THEMES_KEY,
  THEME_DETAIL_KEY,
  THEME_MARKETS_KEY,
  THEME_RESULTS_KEY,
} from '@/lib/themes';
import { ADMIN_FEATURED_THEMES_KEY, ADMIN_THEME_MARKETS_KEY } from './use-admin-themes';
import { ADMIN_RECONCILIATION_KEY } from './use-reconciliation';
import { adminMarketMakerKey } from './use-admin-market-maker';
import { ADMIN_MARKET_WORK_KEY } from './use-admin-market-work';
import { ADMIN_OPERATIONS_KEY } from './use-admin-operations';
import { treasuryBalanceKey } from './use-treasury';

/**
 * Query keys the admin market screens share (PLAN 11.5 rules, admin-prefixed like
 * `['admin', 'coupons']`). The list key is a prefix: `['admin', 'markets', status]` per
 * filter, so one invalidation of `ADMIN_MARKETS_KEY` refreshes every filtered page.
 */
export const ADMIN_MARKETS_KEY = ['admin', 'markets'] as const;
export { ADMIN_MARKET_KEY };

export const adminMarketKey = (id: string) => [...ADMIN_MARKET_KEY, id] as const;

/**
 * 검수 대기 (#78, ADR-0099): `GET /admin/market-reviews`, the markets in review with their pending
 * requests, under the private `['admin']` root. A root segment of its own rather than under the
 * list's prefix, whose third element is a status filter: every admin write to a market asks it
 * again (`invalidateMarket`) — a submission adds a row, an approval, a 반려 and a 되돌리기 take one.
 */
export const ADMIN_MARKET_REVIEWS_KEY = ['admin', 'market-reviews'] as const;

/**
 * 규칙 보충 대기 (#80, ADR-0101): `GET /admin/market-supplements`, the supplement requests waiting
 * for another admin, under the private `['admin']` root and a segment of its own, as the review
 * queue's: every admin write to a market asks it again (`invalidateMarket`) — a request adds a row,
 * an approval, a 반려 and a 철회 take one.
 */
export const ADMIN_MARKET_SUPPLEMENTS_KEY = ['admin', 'market-supplements'] as const;

/**
 * 일시 중단 결정 대기 (#114, ADR-0102): `GET /admin/market-pause-decisions`, the next-path requests
 * of paused markets waiting for another admin, under the private `['admin']` root and a segment of
 * its own, as the other queues: every admin write to a market asks it again (`invalidateMarket`) —
 * a request adds a row, an approval, a 반려 and a 철회 take one, and a pause or an edit changes what
 * a row shows of its market.
 */
export const ADMIN_MARKET_PAUSE_DECISIONS_KEY = ['admin', 'market-pause-decisions'] as const;

/**
 * 시장 취소 대기 (#20, ADR-0117): `GET /admin/market-cancel-requests`, the cancel requests of
 * SCHEDULED markets waiting for another admin, under the private `['admin']` root and a segment of
 * its own, as the other queues: every admin write to a market asks it again (`invalidateMarket`) —
 * a request adds a row, an approval, a 반려 and a 철회 take one, and an edit or an open changes what a
 * row shows of its market.
 */
export const ADMIN_MARKET_CANCEL_REQUESTS_KEY = ['admin', 'market-cancel-requests'] as const;

/**
 * 판정 승인 대기 (#152, ADR-0103): `GET /admin/market-judgements`, the judgement registrations
 * waiting for another admin, under the private `['admin']` root and a segment of its own, as the
 * other queues: every admin write to a market asks it again (`invalidateMarket`) — a registration
 * adds a row, an approval, a 반려 and a 철회 take one, and a write changes what a row shows of its
 * market.
 */
export const ADMIN_MARKET_JUDGEMENTS_KEY = ['admin', 'market-judgements'] as const;

/**
 * 판정 오류 사건 검토 대기 (#144, ADR-0165): `GET /admin/market-judgement-incidents`, the incident
 * registrations waiting for another admin's 오류 확인 or 기각, under the private `['admin']` root
 * and a segment of its own, as the other queues: every admin write to a market asks it again
 * (`invalidateMarket`) — a registration adds a row, a decision or a 철회 takes one, and a status move
 * (지급 완료 lets a 오류 확인 through, 144-13) changes what a row shows.
 */
export const ADMIN_MARKET_JUDGEMENT_INCIDENTS_KEY = [
  'admin',
  'market-judgement-incidents',
] as const;

/**
 * 판정 오류 보상's 대상 계정 (#144 part 2, ADR-0166): `GET /admin/markets/:id/judgement-compensations/
 * recipients`, one market's listed accounts with their amounts and states, under the private
 * `['admin']` root and a segment of its own — not under `adminMarketKey(id)`, whose entry is the
 * `AdminMarket` `applyMarket` seeds — keyed by the market: every admin write to a market asks it
 * again (`invalidateMarket`) — a request freezes a list, an approval turns it into the payout's
 * records, and a 대사 정정 elsewhere can turn a 원장 확인 필요 account payable.
 */
export const ADMIN_JUDGEMENT_COMPENSATION_RECIPIENTS_KEY = [
  'admin',
  'judgement-compensation-recipients',
] as const;
export const adminJudgementCompensationRecipientsKey = (id: string) =>
  [...ADMIN_JUDGEMENT_COMPENSATION_RECIPIENTS_KEY, id] as const;

/**
 * 이의 접수 (#175, ADR-0104): `GET /admin/market-disputes?status=`, the members' 판정 이의 in two
 * halves — 검토 대기 (`pending`) and 처리됨 (`decided`) — under the private `['admin']` root and a
 * segment of its own, each half under it so one invalidation refreshes both: every admin write to a
 * market asks them again (`invalidateMarket`) — a 기각 or a 수용 moves a row from one half to the
 * other, and a write changes what a row shows of its market.
 */
export const ADMIN_MARKET_DISPUTES_KEY = ['admin', 'market-disputes'] as const;
export const adminMarketDisputesKey = (status: AdminDisputeListStatus) =>
  [...ADMIN_MARKET_DISPUTES_KEY, status] as const;

/**
 * 관련 시장 (#65, ADR-0068) on the admin detail: one market's links, every status, under the
 * private `['admin']` root (never SSR'd). Its own root segment rather than under
 * `adminMarketKey(id)`, so `applyMarket`'s seed of the detail never lands on the links, and a
 * write to a market leaves that market's own list alone: no row of it is that market. Every OTHER
 * market's list is asked again by the write (`invalidateMarket`), since each row badges the market
 * at its other end with its status and title — the one written may be among them.
 */
export const ADMIN_RELATED_MARKETS_KEY = ['admin', 'related-markets'] as const;
export const adminRelatedMarketsKey = (id: string) =>
  [...ADMIN_RELATED_MARKETS_KEY, id.toLowerCase()] as const;

/**
 * 관련 소식 (#82, ADR-0184) on the admin detail: one market's items with who added each and when,
 * under the private `['admin']` root (never SSR'd) and a segment of its own, so `applyMarket`'s
 * seed of the detail never lands on it. The public list is `marketNewsKey` (lib/market-news.ts).
 */
export const ADMIN_MARKET_NEWS_KEY = ['admin', 'market-news'] as const;
export const adminMarketNewsKey = (id: string) =>
  [...ADMIN_MARKET_NEWS_KEY, id.toLowerCase()] as const;

/**
 * The 관련 시장 picker's search: `GET /admin/markets?q=`, under the admin list's prefix so an admin
 * write that invalidates the lists (`invalidateMarket`) refreshes the statuses it shows too. An
 * object as the third element, never a status string, so no status filter's entry is it.
 */
export const adminRelatedSearchKey = (q: string) =>
  [...ADMIN_MARKETS_KEY, { relatedSearch: q }] as const;

/**
 * The two keys the admin screens share with the public market screens now live in the
 * directive-free `lib/market-keys.ts`, because a server component may not import them from
 * here: every export of a `'use client'` module is a client reference, which throws when it
 * is called during the server render. Re-exported so no admin import site had to move.
 */
export { CATEGORIES_QUERY_KEY, MARKET_FILLS_KEY, marketFillsKey };

/**
 * Active categories in display order (`GET /categories`, public). Declared in `./use-categories`
 * since the market card reads it too (#61), and re-exported so no admin import site moved.
 */
export { useCategories } from './use-categories';

/**
 * One market with its trade stats, exposure and event log (`GET /admin/markets/:id`), keyed
 * on the CANONICAL id rather than the route segment as typed.
 *
 * A uuid is accepted in either case and the API answers with the row's own lower-case id, so
 * a screen keyed on an upper-case URL would hold a row whose `market.id` names a different
 * key — and every child that writes through `market.id` (a transition, a save) would then
 * seed and invalidate a key nothing on that screen reads (A-M3-29). Exported apart from the
 * hook because the decision is what matters and a component cannot be executed in this
 * app's test runner.
 *
 * No request goes out for a segment that cannot name a market: the API would answer 400,
 * which reads as "try again" for what is a wrong address.
 */
export function adminMarketQueryOptions(routeId: string) {
  const id = marketIdParam(routeId);
  return {
    queryKey: adminMarketKey(id ?? ''),
    queryFn: async (): Promise<AdminMarket> =>
      unwrap(await api.GET('/api/v1/admin/markets/{id}', { params: { path: { id: id ?? '' } } }))
        .data,
    enabled: id !== undefined,
  };
}

/**
 * The admin detail, re-read every few seconds while the market is `resolved` or `settling` so the
 * 정산 단계 panel and the 정산 대기 badge follow the worker (`settlementPollInterval`, ADR-0046),
 * while it is 개장 예정 at its scheduled open, every few seconds after it until the worker opens it,
 * and at its close (`scheduledMarketPollDelay`, #21, ADR-0100), while it is OPEN or PAUSED at its
 * close and every few seconds after it until the worker closes it (`tradingMarketPollDelay`, #114,
 * ADR-0102: a next-path request then turns moot), and while it is 잠정 결과 at its dispute deadline
 * and every few seconds after it until the worker confirms it (`provisionalMarketPollDelay`, #152,
 * ADR-0103) — no longer once a 판정 이의 holds it past the deadline (#175, ADR-0104) or a 판정 정정
 * waits for its approval (#176, ADR-0105): nothing confirms it then. The last 기각's answer, or a
 * correction's 반려 or 철회 that leaves nothing holding it, starts the poll again — all in
 * `adminMarketPollInterval`.
 */
export function useAdminMarket(routeId: string) {
  return useQuery({
    ...adminMarketQueryOptions(routeId),
    refetchInterval: (query) => adminMarketPollInterval(query.state),
  });
}

/**
 * The same market read for the header of its 작업 이력 (#145, ADR-0164): the title and the status,
 * under the detail's key, but never re-read by a timer — the detail's poll while the payout runs
 * (`adminMarketPollInterval`) is that screen's alone, and the history asks nothing every few
 * seconds (ADR-0138; the budget is use-admin-market-work.test.ts').
 */
export function adminMarketHeaderQueryOptions(routeId: string) {
  return { ...adminMarketQueryOptions(routeId), refetchInterval: false as const };
}

export function useAdminMarketHeader(routeId: string) {
  return useQuery(adminMarketHeaderQueryOptions(routeId));
}

/** One market's links (`GET /admin/markets/:id/related`): any status, the latest link first. */
export function useAdminRelatedMarkets(id: string) {
  return useQuery({
    queryKey: adminRelatedMarketsKey(id),
    queryFn: async (): Promise<AdminRelatedMarket[]> =>
      unwrap(await api.GET('/api/v1/admin/markets/{id}/related', { params: { path: { id } } }))
        .data,
  });
}

/**
 * One market's 관련 소식 for the admin (`GET /admin/markets/:id/news`): any status, newest publish
 * time first (the public order), each with who added it and when and its last edit.
 */
export function useAdminMarketNews(id: string) {
  return useQuery({
    queryKey: adminMarketNewsKey(id),
    queryFn: async (): Promise<AdminMarketNewsItem[]> =>
      unwrap(await api.GET('/api/v1/admin/markets/{id}/news', { params: { path: { id } } })).data,
  });
}

/**
 * After a news write (#82, ADR-0184): the list the write answered goes on screen now — a refetch
 * that fails cannot leave the old list under a toast that says otherwise — then the market's
 * public list, which no socket event moves (82-9), and every market's 작업 이력 (#145, ADR-0164:
 * the write is an entry there) are marked. Only mounted observers ask again (PLAN 11.5). Seed and
 * invalidations stay in one synchronous block, as in `applyMarket`.
 */
export function applyMarketNews(
  queryClient: QueryClient,
  id: string,
  fresh: AdminMarketNewsItem[],
) {
  queryClient.setQueryData(adminMarketNewsKey(id), fresh);
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: marketNewsKey(id) }),
    queryClient.invalidateQueries({ queryKey: ADMIN_MARKET_WORK_KEY }),
  ]);
}

/**
 * The picker's results for a term (`GET /admin/markets?q=`, every status, newest first), 20 per
 * page with 더 보기 like the admin list. Nothing is asked until there is a term.
 *
 * No `keepPreviousData`: a newly submitted term is a new search, pending until its own answer, as
 * the public search's is (ADR-0066). Held as a placeholder, the last term's pages stood under the
 * new term as ready rows while a slow request ran, each with a live 연결 — a press linked a market
 * the submitted search had not found (Codex review on #214). What the results area shows of the
 * query is `relatedSearchSection`'s (lib/related-markets.ts).
 */
export function adminRelatedSearchQueryOptions(q: string | undefined) {
  return {
    queryKey: adminRelatedSearchKey(q ?? ''),
    queryFn: async ({
      pageParam,
    }: {
      pageParam: string | undefined;
    }): Promise<{ items: MarketSummary[]; nextCursor: string | null }> => {
      const { data, meta } = unwrap(
        await api.GET('/api/v1/admin/markets', {
          params: { query: relatedSearchQuery(q ?? '', pageParam) },
        }),
      );
      return { items: data, nextCursor: meta.nextCursor };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: { nextCursor: string | null }) => last.nextCursor ?? undefined,
    enabled: q !== undefined,
  };
}

export function useAdminRelatedSearch(q: string | undefined) {
  return useInfiniteQuery(adminRelatedSearchQueryOptions(q));
}

/** One page of the 검수 대기 queue. */
export interface AdminMarketReviewPage {
  items: AdminMarketReviewItem[];
  nextCursor: string | null;
}

/**
 * The 검수 대기 queue (#78): the oldest submission first, 20 per page with 더 보기 (the API's default
 * page) — the cursor paging of the other admin lists. No filter, so nothing to keep while another
 * loads.
 */
export function adminMarketReviewsQueryOptions() {
  return {
    queryKey: ADMIN_MARKET_REVIEWS_KEY,
    queryFn: async ({
      pageParam,
    }: {
      pageParam: string | undefined;
    }): Promise<AdminMarketReviewPage> => {
      const { data, meta } = unwrap(
        await api.GET('/api/v1/admin/market-reviews', {
          params: { query: pageParam === undefined ? {} : { cursor: pageParam } },
        }),
      );
      return { items: data, nextCursor: meta.nextCursor };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: AdminMarketReviewPage) => last.nextCursor ?? undefined,
  };
}

export function useAdminMarketReviews() {
  return useInfiniteQuery(adminMarketReviewsQueryOptions());
}

/** One page of the 규칙 보충 대기 queue. */
export interface AdminMarketSupplementPage {
  items: AdminMarketSupplementItem[];
  nextCursor: string | null;
}

/**
 * The 규칙 보충 대기 queue (#80): the oldest request first, 20 per page with 더 보기 (the API's
 * default page), as the 검수 대기 queue pages. No filter.
 */
export function adminMarketSupplementsQueryOptions() {
  return {
    queryKey: ADMIN_MARKET_SUPPLEMENTS_KEY,
    queryFn: async ({
      pageParam,
    }: {
      pageParam: string | undefined;
    }): Promise<AdminMarketSupplementPage> => {
      const { data, meta } = unwrap(
        await api.GET('/api/v1/admin/market-supplements', {
          params: { query: pageParam === undefined ? {} : { cursor: pageParam } },
        }),
      );
      return { items: data, nextCursor: meta.nextCursor };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: AdminMarketSupplementPage) => last.nextCursor ?? undefined,
  };
}

export function useAdminMarketSupplements() {
  return useInfiniteQuery(adminMarketSupplementsQueryOptions());
}

/** One page of the 일시 중단 결정 대기 queue. */
export interface AdminMarketPauseDecisionPage {
  items: AdminMarketPauseDecisionItem[];
  nextCursor: string | null;
}

/**
 * The 일시 중단 결정 대기 queue (#114): the oldest request first, 20 per page with 더 보기 (the API's
 * default page), as the other queues page. No filter.
 */
export function adminMarketPauseDecisionsQueryOptions() {
  return {
    queryKey: ADMIN_MARKET_PAUSE_DECISIONS_KEY,
    queryFn: async ({
      pageParam,
    }: {
      pageParam: string | undefined;
    }): Promise<AdminMarketPauseDecisionPage> => {
      const { data, meta } = unwrap(
        await api.GET('/api/v1/admin/market-pause-decisions', {
          params: { query: pageParam === undefined ? {} : { cursor: pageParam } },
        }),
      );
      return { items: data, nextCursor: meta.nextCursor };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: AdminMarketPauseDecisionPage) => last.nextCursor ?? undefined,
  };
}

export function useAdminMarketPauseDecisions() {
  return useInfiniteQuery(adminMarketPauseDecisionsQueryOptions());
}

/** One page of the 시장 취소 대기 queue. */
export interface AdminMarketCancelRequestPage {
  items: AdminMarketCancelItem[];
  nextCursor: string | null;
}

/**
 * The 시장 취소 대기 queue (#20): the oldest request first, 20 per page with 더 보기 (the API's
 * default page), as the other queues page. No filter.
 */
export function adminMarketCancelRequestsQueryOptions() {
  return {
    queryKey: ADMIN_MARKET_CANCEL_REQUESTS_KEY,
    queryFn: async ({
      pageParam,
    }: {
      pageParam: string | undefined;
    }): Promise<AdminMarketCancelRequestPage> => {
      const { data, meta } = unwrap(
        await api.GET('/api/v1/admin/market-cancel-requests', {
          params: { query: pageParam === undefined ? {} : { cursor: pageParam } },
        }),
      );
      return { items: data, nextCursor: meta.nextCursor };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: AdminMarketCancelRequestPage) => last.nextCursor ?? undefined,
  };
}

export function useAdminMarketCancelRequests() {
  return useInfiniteQuery(adminMarketCancelRequestsQueryOptions());
}

/** One page of the 판정 승인 대기 queue. */
export interface AdminMarketJudgementPage {
  items: AdminMarketJudgementQueueItem[];
  nextCursor: string | null;
}

/**
 * The 판정 승인 대기 queue (#152): the oldest registration first, 20 per page with 더 보기 (the API's
 * default page), as the other queues page. No filter.
 */
export function adminMarketJudgementsQueryOptions() {
  return {
    queryKey: ADMIN_MARKET_JUDGEMENTS_KEY,
    queryFn: async ({
      pageParam,
    }: {
      pageParam: string | undefined;
    }): Promise<AdminMarketJudgementPage> => {
      const { data, meta } = unwrap(
        await api.GET('/api/v1/admin/market-judgements', {
          params: { query: pageParam === undefined ? {} : { cursor: pageParam } },
        }),
      );
      return { items: data, nextCursor: meta.nextCursor };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: AdminMarketJudgementPage) => last.nextCursor ?? undefined,
  };
}

export function useAdminMarketJudgements() {
  return useInfiniteQuery(adminMarketJudgementsQueryOptions());
}

/** One page of the 판정 오류 사건 검토 대기 queue. */
export interface AdminMarketJudgementIncidentPage {
  items: AdminMarketJudgementIncidentQueueItem[];
  nextCursor: string | null;
}

/**
 * The 판정 오류 사건 검토 대기 queue (#144): the oldest registration first, 20 per page with 더 보기
 * (the API's default page), as the other queues page. No filter, no polling (ADR-0138).
 */
export function adminMarketJudgementIncidentsQueryOptions() {
  return {
    queryKey: ADMIN_MARKET_JUDGEMENT_INCIDENTS_KEY,
    queryFn: async ({
      pageParam,
    }: {
      pageParam: string | undefined;
    }): Promise<AdminMarketJudgementIncidentPage> => {
      const { data, meta } = unwrap(
        await api.GET('/api/v1/admin/market-judgement-incidents', {
          params: { query: pageParam === undefined ? {} : { cursor: pageParam } },
        }),
      );
      return { items: data, nextCursor: meta.nextCursor };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: AdminMarketJudgementIncidentPage) => last.nextCursor ?? undefined,
  };
}

export function useAdminMarketJudgementIncidents() {
  return useInfiniteQuery(adminMarketJudgementIncidentsQueryOptions());
}

/** One page of a market's 판정 오류 보상 대상 계정. */
export interface AdminJudgementCompensationRecipientPage {
  items: AdminJudgementCompensationRecipient[];
  nextCursor: string | null;
}

/**
 * A market's 판정 오류 보상 대상 계정 (#144, ADR-0166; 144-16 "관리자 화면에 어느 계정인지 보인다"):
 * in account order, 20 per page with 더 보기 (the API's default page). No polling (ADR-0138).
 */
export function adminJudgementCompensationRecipientsQueryOptions(id: string) {
  return {
    queryKey: adminJudgementCompensationRecipientsKey(id),
    queryFn: async ({
      pageParam,
    }: {
      pageParam: string | undefined;
    }): Promise<AdminJudgementCompensationRecipientPage> => {
      const { data, meta } = unwrap(
        await api.GET('/api/v1/admin/markets/{id}/judgement-compensations/recipients', {
          params: {
            path: { id },
            query: pageParam === undefined ? {} : { cursor: pageParam },
          },
        }),
      );
      return { items: data, nextCursor: meta.nextCursor };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: AdminJudgementCompensationRecipientPage) =>
      last.nextCursor ?? undefined,
  };
}

/** The list, mounted only while the panel shows it (대상 계정 보기 pressed). */
export function useAdminJudgementCompensationRecipients(id: string) {
  return useInfiniteQuery(adminJudgementCompensationRecipientsQueryOptions(id));
}

/** One page of an 이의 접수 half. */
export interface AdminMarketDisputePage {
  items: AdminDisputeQueueItem[];
  nextCursor: string | null;
}

/**
 * One half of 이의 접수 (#175): `pending` the oldest submission first, `decided` the latest decision
 * or 철회 first, 20 per page with 더 보기 (the API's default page) — the cursor paging of the other
 * queues, per half.
 */
export function adminMarketDisputesQueryOptions(status: AdminDisputeListStatus) {
  return {
    queryKey: adminMarketDisputesKey(status),
    queryFn: async ({
      pageParam,
    }: {
      pageParam: string | undefined;
    }): Promise<AdminMarketDisputePage> => {
      const { data, meta } = unwrap(
        await api.GET('/api/v1/admin/market-disputes', {
          params: {
            query: pageParam === undefined ? { status } : { status, cursor: pageParam },
          },
        }),
      );
      return { items: data, nextCursor: meta.nextCursor };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: AdminMarketDisputePage) => last.nextCursor ?? undefined,
  };
}

export function useAdminMarketDisputes(status: AdminDisputeListStatus) {
  return useInfiniteQuery(adminMarketDisputesQueryOptions(status));
}

/**
 * After a link or an unlink: the answer is the market's links as the write committed them, so it
 * goes on screen now — a refetch that fails cannot leave the old list under a toast that says
 * otherwise — then the other market's admin list and every public 관련 시장 list held in this tab
 * (both details change, ADR-0061 decision 1, item 19) are asked again. Not 남발: only mounted
 * observers refetch (PLAN 11.5). Seed and invalidations stay in one synchronous block, as in
 * `applyMarket`.
 */
export function applyRelatedMarkets(
  queryClient: QueryClient,
  id: string,
  otherId: string,
  fresh: AdminRelatedMarket[],
) {
  queryClient.setQueryData(adminRelatedMarketsKey(id), fresh);
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: adminRelatedMarketsKey(id) }),
    queryClient.invalidateQueries({ queryKey: adminRelatedMarketsKey(otherId) }),
    queryClient.invalidateQueries({ queryKey: MARKET_RELATED_KEY }),
  ]);
}

/**
 * Newest fills, anonymous (`GET /markets/:id/fills`). A draft or a market in review is invisible
 * on the public routes (404, design 3.2, ADR-0093 decision 1, item 12), so the caller enables the
 * query once the market is public (`isPublicMarketStatus`).
 */
export function useMarketFills(id: string, enabled: boolean) {
  return useQuery({
    queryKey: marketFillsKey(id),
    refetchOnMount: readOnFirstMount,
    queryFn: async ({ signal }): Promise<Fill[]> =>
      unwrap(await api.GET('/api/v1/markets/{id}/fills', { params: { path: { id } }, signal }))
        .data,
    enabled,
  });
}

/**
 * After any admin write: the detail, the fills, every filtered list page, the 검수 대기 queue (#78:
 * a submission, an approval, a 반려 and a 되돌리기 each change it), the 규칙 보충 대기 queue (#80: a
 * request, an approval, a 반려 and a 철회 each change it, and a market's title or status shows in
 * its rows), the 일시 중단 결정 대기 queue (#114, alike), the 판정 승인 대기 queue (#152: a
 * registration, an approval, a 반려 and a 철회 each change it), both halves of 이의 접수 (#175: a 기각
 * and a 수용 move a dispute from one to the other), 운영 대기열's three lists (#145: a pause, a
 * close, a judgement or a payout moves a market into, along or out of them), every market's 작업 이력
 * (#145, ADR-0164: a write adds an entry to this one's, and a link's to its other end's), every
 * other market's 관련 시장 list, and every public 관련 시장 list. Each row of an admin list badges the
 * market at its other end with its status and title, so a market linked to this one would otherwise
 * go on showing it as it was — a market just approved still '검수 중' under the hint that says one in
 * review is not shown, for as long as `staleTime` keeps that list fresh (review on #65). Which
 * lists hold this market is the server's to say, so every one but this market's own is asked; its
 * own holds only other markets, and on this market's screen it is mounted, so including it would
 * be one request per write for nothing.
 *
 * The public lists (`['markets', 'related', id]`) are the same hazard on the reader's side: which
 * markets a detail shows is decided by their statuses, and each card carries the title. A detail
 * read while a linked market was a draft held an empty page, and coming back to it from the admin
 * screen that opened the draft reused that page inside `staleTime`; a card kept a title an edit had
 * changed. Those lists are not mounted during the admin write and no socket room repairs them, so
 * the whole family is marked, as `applyRelatedMarkets` does for a link (Codex review on #214).
 *
 * 주제 (#81, ADR-0088) holds markets the same way: a theme's cards (`['markets', 'theme', id]`)
 * and its results (`['themes', 'results', id]`) show a market's title and status — which decide
 * whether it is a result at all — and the admin's theme market lists badge each market's status.
 * Which themes hold this market is the server's to say, so every one of those lists is marked.
 * So is the admin's 추천 주제 순서 (#409, ADR-0230): each theme in it says whether the public read
 * shows it, which needs a public market — a draft approved, or reverted to one, moves that count.
 *
 * Not 남발 (PLAN 11.5): `refetchType` stays at its default `'active'`, so a list page that is
 * not mounted is only marked, and its next mount is the request.
 */
export function invalidateMarket(queryClient: QueryClient, id: string) {
  const ownLinks = hashKey(adminRelatedMarketsKey(id));
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: adminMarketKey(id) }),
    queryClient.invalidateQueries({ queryKey: adminMarketMakerKey(id) }),
    queryClient.invalidateQueries({ queryKey: treasuryBalanceKey }),
    queryClient.invalidateQueries({ queryKey: marketFillsKey(id) }),
    queryClient.invalidateQueries({ queryKey: ADMIN_MARKETS_KEY }),
    queryClient.invalidateQueries({ queryKey: ADMIN_MARKET_REVIEWS_KEY }),
    queryClient.invalidateQueries({ queryKey: ADMIN_MARKET_SUPPLEMENTS_KEY }),
    queryClient.invalidateQueries({ queryKey: ADMIN_MARKET_PAUSE_DECISIONS_KEY }),
    // A pause decision can recover a ledger hold and append a fresh audit in the same commit.
    queryClient.invalidateQueries({ queryKey: ADMIN_RECONCILIATION_KEY }),
    queryClient.invalidateQueries({ queryKey: ADMIN_MARKET_CANCEL_REQUESTS_KEY }),
    queryClient.invalidateQueries({ queryKey: ADMIN_MARKET_JUDGEMENTS_KEY }),
    queryClient.invalidateQueries({ queryKey: ADMIN_MARKET_JUDGEMENT_INCIDENTS_KEY }),
    // 판정 오류 보상's 대상 계정 (#144, ADR-0166): every market's, keyed by the market.
    queryClient.invalidateQueries({ queryKey: ADMIN_JUDGEMENT_COMPENSATION_RECIPIENTS_KEY }),
    queryClient.invalidateQueries({ queryKey: ADMIN_MARKET_DISPUTES_KEY }),
    // 운영 대기열 (#145, ADR-0163): a write can add a row to a list, move it or take it away.
    queryClient.invalidateQueries({ queryKey: ADMIN_OPERATIONS_KEY }),
    // 작업 이력 (#145, ADR-0164): every market's, as a link's other end records the write too.
    queryClient.invalidateQueries({ queryKey: ADMIN_MARKET_WORK_KEY }),
    queryClient.invalidateQueries({
      queryKey: ADMIN_RELATED_MARKETS_KEY,
      predicate: (query) => query.queryHash !== ownLinks,
    }),
    queryClient.invalidateQueries({ queryKey: MARKET_RELATED_KEY }),
    refreshHomeMarkets(queryClient),
    // Public market counts determine the home recommendations and appear on each theme (#445).
    queryClient.invalidateQueries({ queryKey: HOME_THEMES_KEY }),
    queryClient.invalidateQueries({ queryKey: THEME_DETAIL_KEY }),
    queryClient.invalidateQueries({ queryKey: THEME_MARKETS_KEY }),
    queryClient.invalidateQueries({ queryKey: THEME_RESULTS_KEY }),
    queryClient.invalidateQueries({ queryKey: ADMIN_THEME_MARKETS_KEY }),
    queryClient.invalidateQueries({ queryKey: ADMIN_FEATURED_THEMES_KEY }),
  ]);
}

/**
 * After an admin write that answered with the row (every transition and the edit): show what
 * the server just committed, then confirm it against the server.
 *
 * The seed is what makes the detail screen honest when the refetch that follows fails. That
 * screen keeps rendering cached data on a refetch error and says so in a notice, so without
 * the seed a market just approved and opened (#21) stays `review` on screen — under a toast
 * saying it opened, with 승인 still live — until something refetches it. Invalidating still
 * happens: the response is the row as of its own transaction, and a refetch that lands after
 * it wins.
 *
 * `id` is the key the caller's own query uses — this function cannot know which string that
 * is. The detail screen keys on the canonical id (`adminMarketQueryOptions`), so there
 * `market.id` is that string by construction, not by a convention a call site must remember
 * (A-M3-29).
 *
 * The two statements stay in one synchronous block — an `await` between them would let a GET
 * that is already in flight (started before the write) land on top of the seed instead of
 * being cancelled by the invalidation.
 */
export function applyMarket(queryClient: QueryClient, id: string, fresh: AdminMarket) {
  queryClient.setQueryData(adminMarketKey(id), fresh);
  return invalidateMarket(queryClient, id);
}

export function useApplyMarket(id: string) {
  const queryClient = useQueryClient();
  return (fresh: AdminMarket) => applyMarket(queryClient, id, fresh);
}

/**
 * After a market create or edit refused on a field (`marketFormError`): a refusal naming the
 * category (#17, ADR-0093 decision 2 #172 item 1) says the tree moved under the form — the
 * category or its parent was hidden, or it got its first sub-category — so the public
 * `['categories']` the select reads (`useCategories`) is marked and, mounted, read again: the
 * select drops the hidden one, or offers the sub-categories the message tells the admin to pick.
 * Any other field leaves it alone. `refetchType` stays `'active'` (PLAN 11.5).
 */
export function refreshAfterMarketFormRefusal(
  queryClient: QueryClient,
  field: MarketFormField,
): Promise<void> {
  if (field !== 'categoryId') return Promise.resolve();
  return queryClient.invalidateQueries({ queryKey: CATEGORIES_QUERY_KEY });
}
