import { copy } from '../src/copy';
import { ADMIN_NAV } from '../src/lib/admin-nav';
import { adminAccount, expect, signIn, test } from './helpers';

/**
 * 관리자 메뉴 (#395, ADR-0216, M15-D32): N07 §9's five areas in its order, 기타 관리 below them,
 * and every admin address opening as it did
 * before the regrouping. What goes in which area is lib/admin-nav.test.ts's; this sees it drawn,
 * at both widths, and the addresses served.
 */

const MENU_LINKS = ADMIN_NAV.flatMap((area) => area.items);

/**
 * Admin screens the menu does not list that open with no record behind them: the one reached
 * from 시장, the 신고·조치 area's own row (ADR-0083 7-12), 공지 쓰기, and paid Coin's three — off
 * the menu while sales are closed, open by address (ADR-0049). The screens of one record (a
 * market, a notice, a post…) are their own specs'.
 */
const OFF_MENU = [
  '/admin/markets/seed-opening',
  '/admin/moderation/actions',
  '/admin/moderation/link-flags',
  '/admin/notices/new',
  '/admin/charge-packages',
  '/admin/coupons',
  '/admin/payments',
];

test.describe('관리자 메뉴 (#395)', () => {
  test('다섯 영역이 기획안 차례로 보이고 그 아래 기타 관리, 주제·시리즈에서 시리즈 관리 화면으로 연결된다', async ({
    page,
    admin,
  }) => {
    // The fixture verifies the seed admin's phone, so the onboarding gate lets it through.
    void admin;
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto('/admin/markets');
    const nav = page.getByRole('navigation', { name: copy.adminNav, exact: true });
    await expect(nav).toHaveAttribute('data-testid', 'admin-nav');

    // The five, then 기타 관리 — each a group named by its label, with its screens in order.
    const groups = nav.getByRole('group');
    await expect(groups).toHaveCount(ADMIN_NAV.length);
    expect(ADMIN_NAV.map((area) => area.label)).toEqual([
      copy.adminNavTopics,
      copy.adminNavReview,
      copy.adminNavMarkets,
      copy.adminNavBots,
      copy.adminNavJudgement,
      copy.adminNavOther,
    ]);
    for (const [index, area] of ADMIN_NAV.entries()) {
      const group = groups.nth(index);
      await expect(group).toHaveAccessibleName(area.label);
      const links = area.items;
      await expect(group.getByRole('link')).toHaveText(links.map((link) => link.label));
      for (const link of links) {
        await expect(group.getByRole('link', { name: link.label, exact: true })).toHaveAttribute(
          'href',
          link.href,
        );
      }
    }

    // 기타 관리 sits under the five.
    const judgement = await groups.nth(ADMIN_NAV.length - 2).boundingBox();
    const other = await groups.nth(ADMIN_NAV.length - 1).boundingBox();
    expect(other!.y).toBeGreaterThanOrEqual(judgement!.y + judgement!.height);

    const topics = nav.getByRole('group', { name: copy.adminNavTopics, exact: true });
    await expect(
      topics.getByRole('link', { name: copy.adminNavSeries, exact: true }),
    ).toHaveAttribute('href', '/admin/series');
    await expect(
      topics.getByRole('link', { name: copy.adminNavSchedules, exact: true }),
    ).toHaveAttribute('href', '/admin/calendar');
    await expect(
      topics.getByRole('link', { name: copy.adminNavKeywords, exact: true }),
    ).toHaveAttribute('href', '/admin/interest-keywords');
    await expect(
      topics.getByRole('link', { name: copy.adminNavSources, exact: true }),
    ).toHaveAttribute('href', '/admin/sources');

    // The menu fits the width: rows wrap, nothing scrolls sideways.
    const viewport = page.viewportSize()!;
    const box = await nav.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
    expect(await nav.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  });

  test('메뉴의 링크가 그 화면을 열고, 기존 관리자 주소가 모두 그대로 열린다', async ({
    page,
    admin,
  }) => {
    void admin;
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto('/admin/markets');
    const nav = page.getByTestId('admin-nav');

    // Each link of the menu, clicked: its screen, the menu still above it with that link alone
    // marked, and the screen's one title.
    for (const link of MENU_LINKS) {
      await nav.getByRole('link', { name: link.label, exact: true }).click();
      await expect(page, link.href).toHaveURL(link.href);
      await expect(nav).toBeVisible();
      await expect(nav.locator('[aria-current="page"]')).toHaveText([link.label]);
      await expect(page.getByRole('heading', { level: 3 }), link.href).toHaveCount(1);
    }

    // Every address, loaded afresh: the menu's and the ones it does not list, as they were.
    for (const address of [...MENU_LINKS.map((link) => link.href as string), ...OFF_MENU]) {
      const response = await page.goto(address);
      expect(response?.status(), address).toBe(200);
      await expect(page, address).toHaveURL(address);
      await expect(page.getByTestId('admin-nav'), address).toBeVisible();
    }
  });
});
