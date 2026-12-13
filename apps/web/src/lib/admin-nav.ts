import { PAID_COIN_SALES_ENABLED } from '@buddha/shared';
import type { Route } from 'next';
import { copy } from '@/copy';

/**
 * 관리자 메뉴 (#395, ADR-0216, M15-D32): N07 §9's five areas in its order — 주제·시리즈, 질문 검토,
 * 공개·시장 운영, 봇 운영, 판정·정산 — and below them the secondary group 기타 관리, which holds the
 * screens none of the five names (사용자, 신고·조치, 공지, 운영자 계정, 가입 허용 목록, 출시 설정,
 * 보존기간 처리, SMS 발송, 재지급 기록, 관측 지표, and paid Coin's three while they are listed).
 * Every screen the menu lists sits in one area; a screen it does not list is reached from one it
 * does (admin-nav.test.ts holds both). Inside an area the screens keep the order the flat menu
 * gave them, so 가입 허용 목록 stays right after 운영자 계정 (ADR-0174) and 관측 지표 last (ADR-0169,
 * 96-7). The regrouping moves no address and no permission: the layout's gate and the API's
 * AdminGuard are as they were. Kept out of `app/admin/layout.tsx` to be tested without a DOM.
 */

/** The areas, in the order the menu draws them. */
export const ADMIN_NAV_AREA_KEYS = [
  'topics',
  'review',
  'markets',
  'bots',
  'judgement',
  'other',
] as const;
export type AdminNavAreaKey = (typeof ADMIN_NAV_AREA_KEYS)[number];

/**
 * The new features 주제·시리즈 holds a place for until their screens land (N07 §9's words). 관심
 * 키워드 and 출처 became links with #434 (ADR-0233).
 */
export type AdminNavPendingKey = 'schedules' | 'series';

/** A screen's link, or a place for a screen not built yet: its name and '준비 중', no link. */
export type AdminNavItem =
  | { kind: 'link'; href: Route; label: string }
  | { kind: 'pending'; key: AdminNavPendingKey; label: string };

export interface AdminNavArea {
  key: AdminNavAreaKey;
  label: string;
  /** 기타 관리 (M15-D32): drawn below the five and lighter than them. */
  secondary: boolean;
  items: readonly AdminNavItem[];
}

const link = (href: Route, label: string): AdminNavItem => ({ kind: 'link', href, label });
const pending = (key: AdminNavPendingKey, label: string): AdminNavItem => ({
  kind: 'pending',
  key,
  label,
});

/**
 * Next 16 types `href`, so the entries are routes rather than plain strings. Where a screen goes
 * when N07 §9's table does not name it is ADR-0216's reading (I-1): 시장 제안 is the members'
 * question candidates, so 질문 검토; 금고 is where an opening's budget comes from (예산 준비), and
 * 거래 패턴 검토 and 체결 분류 watch the markets' trading, so 공개·시장 운영; 운영 대기열 is where
 * 정산 다시 시도 runs and 감사 is the ledger's 대사 and its 지급 보류, so 판정·정산. 충전 상품, 쿠폰 and
 * 결제 are listed only while paid Coin is on sale (PAID_COIN_SALES_ENABLED, ADR-0049): hidden
 * from the menu, their pages still open by address.
 */
export const ADMIN_NAV: readonly AdminNavArea[] = [
  {
    key: 'topics',
    label: copy.adminNavTopics,
    secondary: false,
    items: [
      // 주제: the 테마 screen M15-D3 widened (#409, ADR-0230); its address stays /admin/themes.
      link('/admin/themes', copy.adminThemes),
      link('/admin/categories', copy.adminCategories),
      // 관심 키워드 and 허용 출처 (#434, ADR-0233), where their places were.
      link('/admin/interest-keywords', copy.adminNavKeywords),
      link('/admin/sources', copy.adminNavSources),
      pending('schedules', copy.adminNavSchedules),
      pending('series', copy.adminNavSeries),
    ],
  },
  {
    key: 'review',
    label: copy.adminNavReview,
    secondary: false,
    items: [
      link('/admin/markets/reviews', copy.adminMarketReviews),
      link('/admin/proposals', copy.adminProposals),
    ],
  },
  {
    key: 'markets',
    label: copy.adminNavMarkets,
    secondary: false,
    items: [
      link('/admin/markets', copy.adminMarkets),
      link('/admin/treasury', copy.adminTreasury),
      link('/admin/trading-anomalies', copy.adminTradingAnomalies),
      link('/admin/fill-classifications', copy.classificationsTitle),
    ],
  },
  {
    key: 'bots',
    label: copy.adminNavBots,
    secondary: false,
    items: [link('/admin/market-makers', copy.adminMarketMakers)],
  },
  {
    key: 'judgement',
    label: copy.adminNavJudgement,
    secondary: false,
    items: [
      link('/admin/disputes', copy.adminDisputes),
      link('/admin/operations', copy.adminOperations),
      link('/admin/audit-failures', copy.adminAuditFailures),
    ],
  },
  {
    key: 'other',
    label: copy.adminNavOther,
    secondary: true,
    items: [
      link('/admin/notices', copy.adminNotices),
      link('/admin/users', copy.adminUsers),
      link('/admin/reports', copy.adminModeration),
      link('/admin/admins', copy.adminAccounts),
      link('/admin/signup-allowlist', copy.adminSignupAllowlist),
      ...(PAID_COIN_SALES_ENABLED
        ? [
            link('/admin/charge-packages', copy.adminPackages),
            link('/admin/coupons', copy.adminCoupons),
            link('/admin/payments', copy.adminPayments),
          ]
        : []),
      link('/admin/settings', copy.adminReleaseSettings),
      link('/admin/retention', copy.adminRetention),
      link('/admin/sms', copy.adminSms),
      // #397 (ADR-0218): the admin alerts and their delivery records, beside the SMS send status.
      link('/admin/alerts', copy.adminAlerts),
      link('/admin/regrants', copy.adminRegrants),
      // #396 (ADR-0217): the design preview, after D32's screens but before 관측 지표, which
      // ADR-0169 (96-7) keeps at the end of the menu.
      link('/admin/design', copy.adminDesign),
      link('/admin/observation-metrics', copy.adminObservationMetrics),
    ],
  },
];
