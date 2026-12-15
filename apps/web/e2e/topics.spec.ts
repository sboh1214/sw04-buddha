import { type APIRequestContext, type APIResponse, type Page } from '@playwright/test';
import { copy } from '../src/copy';
import {
  accountIdOf,
  adminAccount,
  createOpenMarket,
  expect,
  freshTag,
  meOf,
  signIn,
  test,
} from './helpers';

/**
 * 주제 (#409, ADR-0230; owner decision M15-D3): the 테마 screens widened, under their old addresses.
 * An admin opens 주제 from the menu and makes 'AI' with no period — a start alone is refused on the
 * form, asking for the end — and its detail says 기간 없음; in public it is 진행 중 with no period
 * line, at its slug (AC1). A market in that theme and a dated
 * one shows 주제 2개에 들어 있음 with no representative; 이 주제를 대표로 sets this theme, and both
 * themes' rows then name it with the admin and the time it was set (AC2 — the record itself, with
 * the theme before and after, is the API's integration tests'). On the list, 추천에 넣기 puts each
 * theme last in the recommended order and 위로 moves one up; the public read
 * (`GET /featured-themes`) answers our two in that order, and after 추천에서 빼기 without the one
 * taken out (AC3). The visitor sees the same order on the home page (#445).
 *
 * The recommended order is one for the whole service, and the e2e database is shared by both
 * viewports' runs: the checks read our two themes out of the order and leave whatever else is in
 * it, and the end takes ours out again and unpublishes both (a theme is never deleted).
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** The Korean date `days` from today, `YYYY-MM-DD`: what the admin's date inputs take. */
function koreanDate(days: number): string {
  return new Date(Date.now() + KST_OFFSET_MS + days * DAY_MS).toISOString().slice(0, 10);
}

/** `{ data }` out of the success envelope, with the body in the message on a failure. */
async function dataOf<T>(response: APIResponse): Promise<T> {
  const body = await response.text();
  if (!response.ok()) {
    throw new Error(`${response.url()} -> ${String(response.status())} ${body}`);
  }
  return (JSON.parse(body) as { data: T }).data;
}

/**
 * Lets the admin page's toasts go before its next press (themes.spec.ts's, for the same reason).
 */
async function letToastsGo(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await expect(page.locator('[data-scope="toast"][data-part="root"]')).toHaveCount(0);
}

/** The ids of the public recommended order (`GET /featured-themes`) among `ours`, in its order. */
async function featuredAmong(request: APIRequestContext, ours: string[]): Promise<string[]> {
  const rows = await dataOf<{ id: string }[]>(await request.get('/api/v1/featured-themes'));
  return rows.map((row) => row.id).filter((id) => ours.includes(id));
}

/** Takes `ours` out of the recommended order, as one write of the rest (the cleanup's). */
async function unfeature(admin: APIRequestContext, ours: string[]): Promise<void> {
  const order = await dataOf<{ id: string }[]>(await admin.get('/api/v1/admin/themes/featured'));
  const ids = order.map((row) => row.id);
  if (!ids.some((id) => ours.includes(id))) return;
  await dataOf(
    await admin.put('/api/v1/admin/themes/featured', {
      data: {
        themeIds: ids.filter((id) => !ours.includes(id)),
        expectedThemeIds: ids,
        expectedAccountId: await accountIdOf(admin),
      },
    }),
  );
}

test.describe('주제', () => {
  test('관리자가 기간 없는 주제를 만들고, 두 주제에 든 시장의 대표 주제와 추천 주제 순서를 정하면 화면과 공개 API가 그대로 따른다', async ({
    admin,
    browser,
    page,
    request,
  }) => {
    const group = freshTag();
    const market = await createOpenMarket(admin, { group });
    const adminId = await accountIdOf(admin);
    const { nickname } = (await meOf(admin)).profile;
    const slug = `e2e-topic-ai-${group}`;
    const name = `E2E AI ${group}`;
    const ours: string[] = [];

    const adminContext = await browser.newContext();
    try {
      const adminPage = await adminContext.newPage();
      await signIn(adminPage, adminAccount.email, adminAccount.password);

      // --- 주제, from the menu, at its old address: 주제 만들기 with no period.
      await adminPage.goto('/admin/markets');
      await adminPage
        .getByTestId('admin-nav')
        .getByRole('link', { name: copy.adminThemes, exact: true })
        .click();
      await expect(adminPage).toHaveURL(/\/admin\/themes$/);
      await expect(adminPage.getByTestId('admin-featured-themes')).toContainText(
        copy.adminThemeFeatured,
      );
      await adminPage.getByTestId('theme-slug').fill(slug);
      await adminPage.getByTestId('theme-name-input').fill(name);
      await adminPage.getByTestId('theme-intro-input').fill(`기간 없는 주제 ${group}`);
      await expect(adminPage.getByTestId('theme-period-hint')).toHaveText(
        copy.adminThemePeriodHint,
      );
      // A start half typed gives the empty value an empty input gives: refused from the input's
      // own state, not read as no period (ADR-0230 decision 7); nothing is made. One digit in the
      // first part, whichever part the browser puts first, leaves the other parts blank.
      const startDate = adminPage.getByTestId('theme-start-date');
      await startDate.focus();
      await adminPage.keyboard.type('1');
      expect(await startDate.inputValue()).toBe('');
      expect(await startDate.evaluate((input: HTMLInputElement) => input.validity.badInput)).toBe(
        true,
      );
      await adminPage.getByTestId('theme-create').click();
      await expect(adminPage.getByText(copy.errThemeDateIncomplete)).toBeVisible();
      await expect(adminPage).toHaveURL(/\/admin\/themes$/);
      // A start alone asks for the end (both dates or neither, ADR-0230 I-2); nothing is made.
      await startDate.fill(koreanDate(0));
      await adminPage.getByTestId('theme-create').click();
      await expect(adminPage.getByText(copy.errThemeEndDateRequired)).toBeVisible();
      await expect(adminPage.getByText(copy.errThemeDateIncomplete)).toHaveCount(0);
      await expect(adminPage).toHaveURL(/\/admin\/themes$/);
      await adminPage.getByTestId('theme-start-date').fill('');
      await adminPage.getByTestId('theme-create').click();
      await expect(adminPage.getByText(copy.adminThemeCreated)).toBeVisible();
      await expect(adminPage).toHaveURL(/\/admin\/themes\/[0-9a-f-]{36}$/);
      const aiId = adminPage.url().split('/').at(-1) ?? '';
      ours.push(aiId);
      await expect(adminPage.getByTestId('admin-theme-name')).toHaveText(name);
      await expect(adminPage.getByText(copy.adminThemePeriodNone, { exact: true })).toBeVisible();
      await expect(adminPage.getByText(copy.themeStatusOngoing, { exact: true })).toBeVisible();

      // --- a dated theme beside it (straight at the API), the market in both, both published.
      const dated = await dataOf<{ id: string }>(
        await admin.post('/api/v1/admin/themes', {
          data: {
            slug: `e2e-topic-dated-${group}`,
            name: `E2E 날짜 주제 ${group}`,
            intro: `기간 있는 주제 ${group}`,
            startDate: koreanDate(-1),
            endDate: koreanDate(300),
            expectedAccountId: adminId,
          },
        }),
      );
      ours.push(dated.id);
      for (const id of [aiId, dated.id]) {
        await dataOf(
          await admin.post(`/api/v1/admin/themes/${id}/markets`, {
            data: { marketId: market.id, expectedAccountId: adminId },
          }),
        );
        await dataOf(
          await admin.post(`/api/v1/admin/themes/${id}/publish`, {
            data: { expectedAccountId: adminId },
          }),
        );
      }

      // --- in public: 진행 중, the period line left out, the theme at its slug (AC1).
      const shown = await dataOf<{ startDate: string | null; status: string }>(
        await request.get(`/api/v1/themes/${slug}`),
      );
      expect(shown).toMatchObject({ startDate: null, endDate: null, status: 'ongoing' });
      await page.goto(`/themes/${slug}`);
      await expect(page.getByTestId('theme-name')).toHaveText(name);
      await expect(page.getByTestId('theme-status')).toHaveText(copy.themeStatusOngoing);
      await expect(page.getByTestId('theme-period')).toHaveCount(0);
      await expect(page.getByTestId('theme-market-count')).toHaveText('관련 시장 1개');
      await expect(page.getByTestId('theme-independent-markets')).toHaveText(
        copy.themeIndependentMarkets,
      );

      // --- 대표 주제: the market is in two themes, none set; this theme is set (AC2).
      await adminPage.reload();
      const row = adminPage.getByTestId(`admin-theme-market-${market.id}`);
      await expect(row.getByTestId(`admin-theme-market-theme-count-${market.id}`)).toHaveText(
        `${copy.adminThemeMarketThemeCountPrefix} 2${copy.adminThemeMarketThemeCountSuffix}`,
      );
      const line = row.getByTestId(`admin-theme-market-representative-${market.id}`);
      await expect(line).toHaveText(copy.adminThemeMarketRepresentativeNone);
      await letToastsGo(adminPage);
      await row.getByTestId(`admin-theme-market-represent-${market.id}`).click();
      await expect(adminPage.getByText(copy.adminThemeMarketRepresentativeDone)).toBeVisible();
      await expect(
        row.getByTestId(`admin-theme-market-representative-this-${market.id}`),
      ).toHaveText(copy.adminThemeMarketRepresentativeThis);
      await expect(line).toContainText(`${copy.adminThemeMarketRepresentative}: ${name}`);
      await expect(line).toContainText(nickname);
      await expect(row.getByTestId(`admin-theme-market-represent-${market.id}`)).toHaveCount(0);
      const rows = await dataOf<
        { id: string; representative: { themeId: string; setBy: { id: string } } | null }[]
      >(await admin.get(`/api/v1/admin/themes/${dated.id}/markets`));
      expect(rows.find((one) => one.id === market.id)?.representative).toMatchObject({
        themeId: aiId,
        setBy: { id: adminId },
      });
      // The other theme's row names it too, and offers to move it there.
      await adminPage.goto(`/admin/themes/${dated.id}`);
      const otherRow = adminPage.getByTestId(`admin-theme-market-${market.id}`);
      await expect(
        otherRow.getByTestId(`admin-theme-market-representative-${market.id}`),
      ).toContainText(`${copy.adminThemeMarketRepresentative}: ${name}`);
      await expect(otherRow.getByTestId(`admin-theme-market-represent-${market.id}`)).toBeVisible();

      // --- 추천 주제 순서: the dated theme in, then AI, then AI one place up (AC3).
      await adminPage.goto('/admin/themes');
      const card = adminPage.getByTestId('admin-featured-themes');
      await expect(card).toContainText(copy.adminThemeFeaturedHint);
      for (const id of [dated.id, aiId]) {
        await letToastsGo(adminPage);
        await adminPage.getByTestId(`admin-theme-feature-${id}`).click();
        await expect(card.getByTestId(`admin-featured-theme-${id}`)).toBeVisible();
        await expect(card.getByTestId(`admin-featured-theme-visibility-${id}`)).toHaveText(
          copy.adminThemeFeaturedShown,
        );
        await expect(adminPage.getByTestId(`admin-theme-feature-${id}`)).toHaveCount(0);
        await expect(adminPage.getByTestId(`admin-theme-featured-${id}`)).toBeVisible();
      }
      expect(await featuredAmong(request, ours)).toEqual([dated.id, aiId]);
      await letToastsGo(adminPage);
      await card.getByTestId(`admin-featured-theme-up-${aiId}`).click();
      await expect(adminPage.getByText(copy.adminThemeFeaturedSaved).first()).toBeVisible();
      // The card's rows in their order, ours among whatever else is in it.
      const order = async () =>
        (
          await card
            .getByTestId(/^admin-featured-theme-[0-9a-f-]{36}$/)
            .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-testid') ?? ''))
        )
          .map((testId) => testId.slice('admin-featured-theme-'.length))
          .filter((id) => ours.includes(id));
      await expect.poll(order).toEqual([aiId, dated.id]);
      expect(await featuredAmong(request, ours)).toEqual([aiId, dated.id]);

      // The home shows both chips in this order even though /themes puts the undated one last.
      const homeHtml = await (await request.get('/')).text();
      const chipId = (id: string) => `home-theme-chip-${id}`;
      const aiChipAt = homeHtml.indexOf(`data-testid="${chipId(aiId)}"`);
      expect(aiChipAt).toBeGreaterThan(-1);
      expect(homeHtml.indexOf(`data-testid="${chipId(dated.id)}"`)).toBeGreaterThan(aiChipAt);
      await page.goto('/');
      const home = page.getByTestId('home-themes');
      await expect(home.getByRole('heading', { level: 2 })).toHaveText(copy.homeThemesFeatured);
      const chip = home.getByTestId(chipId(aiId));
      await expect(chip).toHaveText(name);
      await expect(chip).toHaveAttribute('href', `/themes/${slug}`);
      await chip.click();
      await expect(page).toHaveURL(new RegExp(`/themes/${slug}$`));
      await expect(page.getByTestId('theme-name')).toHaveText(name);

      // --- 추천에서 빼기: the public read leaves it out.
      await letToastsGo(adminPage);
      await card.getByTestId(`admin-featured-theme-remove-${aiId}`).click();
      await expect(card.getByTestId(`admin-featured-theme-${aiId}`)).toHaveCount(0);
      expect(await featuredAmong(request, ours)).toEqual([dated.id]);
      await page.goto('/');
      await expect(home.getByTestId(chipId(dated.id))).toBeVisible();
      await expect(chip).toHaveCount(0);
      await expect(adminPage.getByTestId(`admin-theme-feature-${aiId}`)).toBeVisible();
    } finally {
      await adminContext.close();
      await unfeature(admin, ours);
      for (const id of ours) {
        await admin.post(`/api/v1/admin/themes/${id}/unpublish`, {
          data: { expectedAccountId: adminId },
        });
      }
    }
  });
});
