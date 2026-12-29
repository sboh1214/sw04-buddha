import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { byTagName, renderWithQueries } from '@/test/render';
import AdminAccountsPage from './admins/page';
import AdminAlertsPage from './alerts/page';
import AdminAuditFailuresPage from './audit-failures/page';
import AdminCategoriesPage from './categories/page';
import AdminChargePackagesPage from './charge-packages/page';
import AdminCouponsPage from './coupons/page';
import AdminDesignPage from './design/page';
import AdminDisputesPage from './disputes/page';
import FillClassificationsPage from './fill-classifications/page';
import AdminInterestKeywordsPage from './interest-keywords/page';
import AdminMarketMakersPage from './market-makers/page';
import AdminMarketReviewsPage from './markets/reviews/page';
import AdminMarketsPage from './markets/page';
import AdminSeedOpeningPage from './markets/seed-opening/page';
import AdminLinkFlagsPage from './moderation/link-flags/page';
import AdminModerationActionsPage from './moderation/actions/page';
import AdminNoticesPage from './notices/page';
import AdminObservationMetricsPage from './observation-metrics/page';
import AdminOperationsPage from './operations/page';
import AdminPaymentsPage from './payments/page';
import AdminProposalsPage from './proposals/page';
import AdminRegrantsPage from './regrants/page';
import AdminReportsPage from './reports/page';
import AdminRetentionPage from './retention/page';
import AdminReleaseSettingsPage from './settings/page';
import AdminSignupAllowlistPage from './signup-allowlist/page';
import AdminSmsPage from './sms/page';
import AdminSourcesPage from './sources/page';
import AdminThemesPage from './themes/page';
import TradingAnomaliesPage from './trading-anomalies/page';
import AdminTreasuryPage from './treasury/page';
import AdminUsersPage from './users/page';

vi.mock('next/navigation', () => ({ usePathname: () => '/admin', useRouter: () => ({}) }));
vi.mock('@/lib/use-session', () => ({
  useSession: () => ({
    data: { user: { id: 'admin-a' } },
    isPending: false,
    refetch: vi.fn(),
  }),
}));

/**
 * A screen's name, before any of its data is read: one h3 under the layout's 관리자, never the same
 * level again for a part of it. 이슈 검토, 운영 캘린더, 시리즈 and 베타 운영 지표 are not here: they
 * name themselves once their data is in.
 */
const noParams = { searchParams: Promise.resolve({}) };
const SCREENS: readonly (readonly [string, () => ReactNode | Promise<ReactNode>])[] = [
  [copy.adminAccounts, () => <AdminAccountsPage />],
  [copy.adminAlerts, () => AdminAlertsPage(noParams)],
  [copy.adminAuditFailures, () => <AdminAuditFailuresPage />],
  [copy.adminCategories, () => <AdminCategoriesPage />],
  [copy.adminPackages, () => <AdminChargePackagesPage />],
  [copy.adminCoupons, () => <AdminCouponsPage />],
  [copy.adminDesign, () => <AdminDesignPage />],
  [copy.adminDisputes, () => AdminDisputesPage(noParams)],
  [copy.classificationsTitle, () => <FillClassificationsPage />],
  [copy.adminNavKeywords, () => <AdminInterestKeywordsPage />],
  [copy.adminMarketMakers, () => <AdminMarketMakersPage />],
  [copy.adminNavReview, () => <AdminMarketReviewsPage />],
  [copy.adminMarkets, () => AdminMarketsPage(noParams)],
  [copy.adminSeedOpening, () => AdminSeedOpeningPage(noParams)],
  [copy.adminLinkFlags, () => <AdminLinkFlagsPage />],
  [copy.adminModerationActions, () => <AdminModerationActionsPage />],
  [copy.adminNotices, () => <AdminNoticesPage />],
  [copy.adminObservationMetrics, () => <AdminObservationMetricsPage />],
  [copy.adminOperations, () => AdminOperationsPage(noParams)],
  [copy.adminPayments, () => <AdminPaymentsPage />],
  [copy.adminProposals, () => <AdminProposalsPage />],
  [copy.adminRegrants, () => <AdminRegrantsPage />],
  [copy.adminReportQueue, () => AdminReportsPage(noParams)],
  [copy.adminRetention, () => <AdminRetentionPage />],
  [copy.adminReleaseSettings, () => <AdminReleaseSettingsPage />],
  [copy.adminSignupAllowlist, () => <AdminSignupAllowlistPage />],
  [copy.adminSms, () => <AdminSmsPage />],
  [copy.adminNavSources, () => <AdminSourcesPage />],
  [copy.adminThemes, () => <AdminThemesPage />],
  [copy.adminTradingAnomalies, () => <TradingAnomaliesPage />],
  [copy.adminTreasury, () => <AdminTreasuryPage />],
  [copy.adminUsers, () => <AdminUsersPage />],
];

describe('admin screen titles', () => {
  it.each(SCREENS)('%s names itself with exactly one title', async (title, draw) => {
    const html = renderWithQueries(await draw(), [
      [['me'], { id: 'admin-a', profile: { role: 'admin' } }],
    ]);
    expect(byTagName(html, 'h3').map((heading) => heading.text)).toEqual([title]);
    // The layout's 관리자 is the only h2.
    expect(byTagName(html, 'h2')).toEqual([]);
  });
});
