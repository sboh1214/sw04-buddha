import { type APIRequestContext, type Page } from '@playwright/test';
import { copy } from '../src/copy';
import {
  accountIdOf,
  adminAccount,
  closeMarket,
  createDraftMarket,
  createOpenMarket,
  documentSurvived,
  expect,
  freshTag,
  judgeMarket,
  markDocument,
  resolveWaitMs,
  signIn,
  skipUnlessResolvable,
  subscribed,
  test,
} from './helpers';

/**
 * 주제 (#81, ADR-0088; owner decisions in ADR-0069 decision 4, the #81 rows, and of 2026-10-19,
 * two rounds): an admin makes a theme at an address of their choosing — a date outside 2000 to
 * 2100 is refused on the form — puts a draft in it, which does not make it publishable, then two
 * open markets — a theme is published only with a market in it that is not a draft — writes a
 * notice and publishes it; a signed-out visitor then finds it on the list page (`/themes`)
 * and on the detail of a market in it, the link saying the theme's
 * status — each in the server's HTML too — and opens its page at the slug, 시장 탐색 lit: the
 * period in Korean dates and its status, the introduction and the notice with their addresses
 * linked, and the two open markets as the home's cards (the draft has none). One market is judged
 * while the visitor is on the page: its card says 잠정 결과 without a reload, and the results list
 * still leaves it out — it lists confirmed results alone (ADR-0093 decision 3, the #174 row). The
 * address cannot change after the publish, and an unsaved one typed before it is dropped. The admin
 * renames the theme, edits the notice (수정됨), hides it and shows it again, and takes the judged
 * market out; the page follows each. Unpublishing takes the theme off every one of those places,
 * and its page is a 404. A market whose 잠정 결과 the worker confirms at its dispute deadline (#152,
 * ADR-0103) appears in the results without a reload, YES and a link to the market — a test of its
 * own, which waits the dispute window out.
 *
 * The admin's theme list keeps its rows when a 더 보기 fails and says so above the button (owner
 * decision 2026-10-20 7, ADR-0075 5-14 — as every 더 보기 list), its pages shaped here.
 *
 * The status boundaries, the list's order and the cancelled and 무효 markets are the API's
 * integration tests' (themes.controller.test.ts): no spec here sets up a cancelled market
 * (cancel.spec.ts and pause.spec.ts drive the paths to CANCELLED, #20), a confirmed 무효 stays
 * 지급 중 until #126 pays it (ADR-0103) — on an e2e database kept between runs,
 * so no spec confirms one — and the order is checked against themes of chosen dates where no other
 * spec's themes share the list, which the e2e database — shared by every spec and kept between
 * runs — cannot promise.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** A server error as the API's envelope says it (discussion.spec.ts's): the client retries it twice. */
const SERVER_ERROR = {
  status: 500,
  contentType: 'application/json',
  body: JSON.stringify({ error: { code: 'INTERNAL', message: 'Internal error' } }),
};

/** The admin's theme list (`GET /admin/themes`), and the cursor this spec puts after its first page. */
const ADMIN_THEMES = '/api/v1/admin/themes';
const NEXT_CURSOR = 'e2e-second-page';
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** The Korean date `days` from today, `YYYY-MM-DD`: what the admin's date inputs take. */
function koreanDate(days: number): string {
  return new Date(Date.now() + KST_OFFSET_MS + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The period as the owner asked it written, '10월 20일 ~ 11월 3일' (2026-10-19), with the year on
 * the start when a date is not this year's and on the end too when its year is another (the
 * second round) — the page's own rule (`formatThemePeriod`), restated as the reader sees it. This
 * spec's period is yesterday to today, so it carries years only around a Korean New Year.
 */
function writtenPeriod({ startDate, endDate }: { startDate: string; endDate: string }): string {
  const thisYear = Number(koreanDate(0).slice(0, 4));
  const parts = (date: string) => date.split('-').map(Number) as [number, number, number];
  const [startYear, startMonth, startDay] = parts(startDate);
  const [endYear, endMonth, endDay] = parts(endDate);
  const write = (year: number, month: number, day: number, withYear: boolean) =>
    `${withYear ? `${String(year)}년 ` : ''}${String(month)}월 ${String(day)}일`;
  return `${write(startYear, startMonth, startDay, startYear !== thisYear || endYear !== thisYear)} ~ ${write(endYear, endMonth, endDay, endYear !== startYear)}`;
}

/**
 * 시장 탐색 is the current area in the header's row 1 and in the tab bar — both in the DOM at every
 * width, one of them hidden — on the theme pages (owner decision 2026-10-19, second round), with
 * no category row (that is the home's and the market details', as on the search screen).
 */
async function expectExploreLit(page: Page): Promise<void> {
  for (const list of [
    page.locator(`header nav[aria-label="${copy.navPrimary}"] a`),
    page.locator('[data-testid="bottom-tabs"] a'),
  ]) {
    await expect(list.filter({ hasText: copy.navExplore })).toHaveAttribute('aria-current', 'page');
    await expect(list.and(page.locator('[aria-current="page"]'))).toHaveCount(1);
  }
  await expect(page.getByTestId('nav-categories')).toHaveCount(0);
}

/**
 * Lets the admin page's toasts go before its next press. A toast pauses while the pointer rests
 * on the stack, and the stack — two refused publishes, three markets put in, a notice and the
 * publish — grows over the button the next step presses (on a phone over most of the screen; how
 * far down that button sits depends on everything above it, the admin menu's rows among them), so
 * the pointer left on it by the last press would hold them there for good and the press would
 * wait on them. Every press that comes right after toasts goes through here.
 */
async function letToastsGo(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await expect(page.locator('[data-scope="toast"][data-part="root"]')).toHaveCount(0);
}

/** The public page's status code, as a signed-out visitor opens it. */
async function pageStatus(request: APIRequestContext, path: string): Promise<number> {
  return (await request.get(path)).status();
}

const themeCard = (page: Page, id: string) => page.getByTestId(`theme-card-${id}`);

test.describe('주제', () => {
  test('관리자가 시장 둘로 주제를 만들어 공개하면 목록·시장 상세에서 보이고, 비공개로 돌리면 사라진다', async ({
    admin,
    browser,
    page,
    request,
  }) => {
    // One group in both titles, so the admin's search finds the two of them and nothing else.
    const group = freshTag();
    const a = await createOpenMarket(admin, { group });
    const b = await createOpenMarket(admin, { group });
    // A draft: on no public page, and so no market a publish counts (owner decision 2026-10-19,
    // second round).
    const draft = await createDraftMarket(admin, { group });
    const slug = `e2e-theme-${group}`;
    const name = `E2E 주제 ${group}`;
    const renamed = `${name} 고침`;
    // On since yesterday and ending today (KST), both days in the period: 진행 중.
    const period = { startDate: koreanDate(-1), endDate: koreanDate(0) };
    const noticeUrl = `https://example.com/e2e/${group}`;
    const introUrl = `https://example.com/e2e/intro-${group}`;
    // The theme's id, read off its admin detail's address, for the checks after the admin leaves.
    let createdId: string | undefined;

    const adminContext = await browser.newContext();
    try {
      const adminPage = await adminContext.newPage();
      await signIn(adminPage, adminAccount.email, adminAccount.password);

      // --- 주제 만들기, from the menu: the address, the name, the introduction and the dates.
      await adminPage.goto('/admin/markets');
      await adminPage
        .getByTestId('admin-nav')
        .getByRole('link', { name: copy.adminThemes, exact: true })
        .click();
      await expect(adminPage).toHaveURL(/\/admin\/themes$/);
      await adminPage.getByTestId('theme-slug').fill(slug);
      await adminPage.getByTestId('theme-name-input').fill(name);
      await adminPage
        .getByTestId('theme-intro-input')
        .fill(`첫 줄 ${group}\n둘째 줄은 ${introUrl} 에 있습니다.`);
      // A date before 2000 is the form's to refuse, in the range's words (owner decision
      // 2026-10-19, second round); nothing is made.
      await adminPage.getByTestId('theme-start-date').fill('1999-12-31');
      await adminPage.getByTestId('theme-end-date').fill(period.endDate);
      await adminPage.getByTestId('theme-create').click();
      await expect(adminPage.getByText(copy.errThemeDateRange)).toBeVisible();
      await expect(adminPage).toHaveURL(/\/admin\/themes$/);
      await adminPage.getByTestId('theme-start-date').fill(period.startDate);
      // The Korean-date hint is read with both date fields, not only seen under them.
      const hintId = await adminPage.getByTestId('theme-period-hint').getAttribute('id');
      expect(hintId).toBeTruthy();
      for (const field of ['theme-start-date', 'theme-end-date']) {
        await expect(adminPage.getByTestId(field)).toHaveAttribute('aria-describedby', hintId!);
      }
      await adminPage.getByTestId('theme-create').click();
      await expect(adminPage.getByText(copy.adminThemeCreated)).toBeVisible();
      await expect(adminPage).toHaveURL(/\/admin\/themes\/[0-9a-f-]{36}$/);
      const themeId = adminPage.url().split('/').at(-1) ?? '';
      createdId = themeId;
      await expect(adminPage.getByTestId('admin-theme-name')).toHaveText(name);
      await expect(adminPage.getByTestId('admin-theme-published')).toHaveText(
        copy.adminThemeUnpublished,
      );
      // Not public before it is published.
      expect(await pageStatus(request, `/themes/${slug}`)).toBe(404);

      // --- an empty theme is not published (owner decision 2026-10-19), as 공개하기 says beside it.
      await expect(adminPage.getByTestId('theme-publish-hint')).toHaveText(
        copy.adminThemePublishHint,
      );
      // …and read with 공개하기 (its `aria-describedby`), not only seen beside it.
      await expect(adminPage.getByTestId('theme-publish')).toHaveAccessibleDescription(
        copy.adminThemePublishHint,
      );
      const publishOnce = async () => {
        await letToastsGo(adminPage);
        const answer = adminPage.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            response.url().endsWith(`/api/v1/admin/themes/${themeId}/publish`),
        );
        await adminPage.getByTestId('theme-publish').click();
        return (await answer).status();
      };
      expect(await publishOnce()).toBe(400);
      await expect(adminPage.getByText(copy.adminThemePublishNeedsMarket).first()).toBeVisible();
      await expect(adminPage.getByTestId('admin-theme-published')).toHaveText(
        copy.adminThemeUnpublished,
      );

      // --- the draft, found by title and put in: still not published — a draft does not count
      // (the second round).
      const markets = adminPage.getByTestId('admin-theme-markets');
      await expect(markets.getByTestId('admin-theme-markets-empty')).toHaveText(
        copy.adminThemeMarketsEmpty,
      );
      await letToastsGo(adminPage);
      await markets.getByTestId('admin-theme-market-search-input').fill(group);
      await markets.getByTestId('admin-theme-market-search-submit').click();
      await markets.getByTestId(`admin-theme-market-link-${draft.id}`).click();
      await expect(markets.getByTestId(`admin-theme-market-${draft.id}`)).toContainText(
        draft.title,
      );
      expect(await publishOnce()).toBe(400);
      await expect(adminPage.getByText(copy.adminThemePublishNeedsMarket).first()).toBeVisible();
      await expect(adminPage.getByTestId('admin-theme-published')).toHaveText(
        copy.adminThemeUnpublished,
      );

      // --- the two open markets, put in with a click each.
      for (const market of [a, b]) {
        await letToastsGo(adminPage);
        await markets.getByTestId(`admin-theme-market-link-${market.id}`).click();
        await expect(markets.getByTestId(`admin-theme-market-${market.id}`)).toContainText(
          market.title,
        );
        await expect(markets.getByTestId(`admin-theme-market-in-${market.id}`)).toHaveText(
          copy.adminThemeMarketAlreadyLinked,
        );
      }

      // --- a notice, plain text with an address in it.
      const notices = adminPage.getByTestId('admin-theme-notices');
      await letToastsGo(adminPage);
      await notices.getByTestId('theme-notice-new-title').fill(`일정 안내 ${group}`);
      await notices
        .getByTestId('theme-notice-new-body')
        .fill(`자세한 일정은 ${noticeUrl} 에서 봅니다.`);
      await notices.getByTestId('theme-notice-new-submit').click();
      await expect(adminPage.getByText(copy.adminThemeNoticeCreated)).toBeVisible();
      await expect(notices.getByText(`일정 안내 ${group}`)).toBeVisible();

      // --- publish: now it has markets. A new address typed and not saved is not the theme's.
      await letToastsGo(adminPage);
      await adminPage.getByTestId('theme-slug').fill(`${slug}-unsaved`);
      await expect(adminPage.getByTestId('theme-save')).toBeEnabled();
      expect(await publishOnce()).toBe(200);
      await expect(adminPage.getByText(copy.adminThemePublishDone)).toBeVisible();
      await expect(adminPage.getByTestId('theme-publish-hint')).toHaveCount(0);
      await expect(adminPage.getByTestId('admin-theme-published')).toHaveText(
        copy.adminThemePublished,
      );
      // The address is fixed from the first publish on (owner decision 2026-10-19), and the
      // field shows the real one: the unsaved edit is dropped, so nothing is left to save.
      await expect(adminPage.getByTestId('theme-slug')).toHaveAttribute('readonly', '');
      await expect(adminPage.getByTestId('theme-slug')).toHaveValue(slug);
      await expect(adminPage.getByTestId('theme-save')).toBeDisabled();
      await expect(adminPage.getByText(copy.adminThemeSlugFixed)).toBeVisible();

      // --- the list page, signed out, in the server's HTML too.
      const listHtml = await (await request.get('/themes')).text();
      expect(listHtml).toContain(name);
      await page.goto('/themes');
      await expectExploreLit(page);
      const card = themeCard(page, themeId);
      await expect(card).toContainText(name);
      await expect(card).toContainText(copy.themeStatusOngoing);
      await expect(page.getByTestId(`theme-card-period-${themeId}`)).toHaveText(
        writtenPeriod(period),
      );

      // --- the theme's page at its slug: period, status, introduction, notice, the two cards.
      await card.getByRole('link', { name }).click();
      await expect(page).toHaveURL(new RegExp(`/themes/${slug}$`));
      await expect(page.getByTestId('theme-name')).toHaveText(name);
      await expect(page.getByTestId('theme-status')).toHaveText(copy.themeStatusOngoing);
      await expect(page.getByTestId('theme-period')).toHaveText(writtenPeriod(period));
      // Only the two public markets count. The draft is also linked.
      await expect(page.getByTestId('theme-market-count')).toHaveText('관련 시장 2개');
      await expect(page.getByTestId('theme-independent-markets')).toHaveText(
        copy.themeIndependentMarkets,
      );
      await expectExploreLit(page);
      const intro = page.getByTestId('theme-intro');
      await expect(intro).toContainText(`첫 줄 ${group}`);
      // The introduction's address is a link out too (owner decision 2026-10-19, second round).
      const introLink = intro.getByRole('link', { name: introUrl });
      await expect(introLink).toHaveAttribute('href', introUrl);
      await expect(introLink).toHaveAttribute('target', '_blank');
      const notice = page.getByTestId('theme-notices').getByRole('article');
      await expect(notice).toHaveCount(1);
      await expect(notice.getByRole('heading', { level: 4 })).toHaveText(`일정 안내 ${group}`);
      // The address is a link out, opening apart from the page.
      const link = notice.getByRole('link', { name: noticeUrl });
      await expect(link).toHaveAttribute('href', noticeUrl);
      await expect(link).toHaveAttribute('target', '_blank');
      await expect(notice.getByText(copy.themeNoticeEdited)).toHaveCount(0);
      // The participation links are the markets' cards, each opening its market.
      const grid = page.getByTestId('theme-markets');
      for (const market of [a, b]) {
        await expect(
          grid.getByTestId(`market-card-${market.id}`).getByRole('link', { name: market.title }),
        ).toHaveAttribute('href', `/markets/${market.slug}`);
      }
      // The draft in it has no card: no public page shows a draft.
      await expect(grid.getByTestId(`market-card-${draft.id}`)).toHaveCount(0);
      // No market has a result yet.
      await expect(page.getByTestId('theme-results-empty')).toHaveText(copy.themeResultsEmpty);
      const pageHtml = await (await request.get(`/themes/${slug}`)).text();
      expect(pageHtml).toContain(name);
      expect(pageHtml).toContain(copy.themeIndependentMarkets);
      expect(pageHtml).toContain(`data-testid="market-card-${a.id}"`);

      // --- b is judged YES while the visitor is on the page — one admin registers the judgement
      // and another approves it (#152, helpers.ts `judgeMarket`): its card says 잠정 결과 without a
      // reload (the card's `market:status`, which restarts the results list too), and the results
      // list still leaves it out: a 잠정 결과 is no confirmed result (ADR-0093 decision 3, the #174
      // row). Its confirmation at the dispute deadline is the next test's.
      const live = subscribed(page, b.id);
      await page.goto(`/themes/${slug}`);
      await live;
      await closeMarket(admin, b.id);
      await judgeMarket(admin, b.id, 'YES');
      await expect(grid.getByTestId(`market-card-${b.id}`)).toContainText(
        copy.marketStatusProvisional,
      );
      const results = page.getByTestId('theme-results');
      await expect(results.getByTestId(`theme-result-${b.id}`)).toHaveCount(0);
      await expect(results.getByTestId('theme-results-empty')).toHaveText(copy.themeResultsEmpty);
      // …and the server's HTML has no row either.
      expect(await (await request.get(`/themes/${slug}`)).text()).not.toContain(
        `data-testid="theme-result-${b.id}"`,
      );

      // --- Publishing alone leaves this theme off the recommended row (#445). The all link
      // stays on 전체 even when no theme is featured. topics.spec.ts drives the featured order.
      await page.goto('/');
      const home = page.getByTestId('home-themes');
      await expect(home.getByTestId(`home-theme-chip-${themeId}`)).toHaveCount(0);
      const all = home.getByTestId('home-themes-all');
      await expect(all).toHaveText('모든 주제');
      await expect(all).toHaveAttribute('href', '/themes');
      await all.click();
      await expect(
        page.getByRole('heading', { name: '주제', level: 2, exact: true }),
      ).toBeVisible();
      await expect(themeCard(page, themeId)).toBeVisible();
      await page.goto(`/?category=${a.categorySlug}`);
      await expect(page.getByTestId('markets-grid')).toBeVisible();
      await expect(page.getByTestId('home-themes')).toHaveCount(0);

      // --- the detail of a market in it links back to the theme, saying its status (owner
      // decision 2026-10-19, second round). (An ended theme's link, '· 종료', is the render
      // test's, app/markets/[slug]/market-themes.test.tsx.)
      await page.goto(`/markets/${a.slug}`);
      const themeLink = page.getByTestId(`market-theme-${themeId}`);
      await expect(themeLink).toHaveAttribute('href', `/themes/${slug}`);
      await expect(themeLink).toHaveAccessibleName(`${name} · ${copy.themeStatusOngoing}`);
      await expect(themeLink).toContainText(name);
      await expect(themeLink).toContainText(copy.themeStatusOngoing);
      // One label: the status at the name's size and line height, not the page's 16px beside the
      // tag's 12px name.
      const textBox = (testId: string) =>
        page.getByTestId(testId).evaluate((element) => {
          const style = getComputedStyle(element);
          return { fontSize: style.fontSize, lineHeight: style.lineHeight };
        });
      expect(await textBox(`market-theme-status-${themeId}`)).toEqual(
        await textBox(`market-theme-name-${themeId}`),
      );
      // In the server's HTML too: the link, and its name with the status.
      const detailHtml = await (await request.get(`/markets/${a.slug}`)).text();
      expect(detailHtml).toContain(`data-testid="market-theme-${themeId}"`);
      expect(detailHtml).toContain(`aria-label="${name} · ${copy.themeStatusOngoing}"`);

      // --- renamed after publishing (editable at any time): the list says the new name.
      await letToastsGo(adminPage);
      await adminPage.getByTestId('theme-name-input').fill(renamed);
      await adminPage.getByTestId('theme-save').click();
      await expect(adminPage.getByText(copy.adminThemeSaved)).toBeVisible();
      await expect(adminPage.getByTestId('admin-theme-name')).toHaveText(renamed);
      await expect(adminPage.getByTestId('theme-save')).toBeDisabled();
      await page.goto('/themes');
      await expect(themeCard(page, themeId)).toContainText(renamed);

      // --- an edited notice says 수정됨 (owner decision 2026-10-19).
      await letToastsGo(adminPage);
      await notices.getByRole('button', { name: copy.adminThemeNoticeEdit }).click();
      const editForm = notices.locator('form[data-testid^="theme-notice-edit-form-"]');
      await editForm.locator('textarea').fill(`고친 일정은 ${noticeUrl} 에서 봅니다.`);
      await editForm.getByRole('button', { name: copy.save }).click();
      await expect(adminPage.getByText(copy.adminThemeNoticeSaved)).toBeVisible();
      await page.goto(`/themes/${slug}`);
      await expect(notice.getByText(copy.themeNoticeEdited)).toBeVisible();
      await expect(notice).toContainText('고친 일정은');

      // --- hidden behind its confirmation, off the page and kept for the admin; shown again.
      await letToastsGo(adminPage);
      await notices.getByRole('button', { name: copy.adminThemeNoticeHide }).click();
      await adminPage.getByTestId('admin-theme-notice-hide-confirm').click();
      await expect(adminPage.getByText(copy.adminThemeNoticeHidden)).toBeVisible();
      await expect(notices.getByText(copy.adminThemeNoticeHiddenTag)).toBeVisible();
      await page.goto(`/themes/${slug}`);
      await expect(notice).toHaveCount(0);
      await expect(page.getByTestId('theme-notices-empty')).toHaveText(copy.themeNoticesEmpty);
      await letToastsGo(adminPage);
      await notices.getByRole('button', { name: copy.adminThemeNoticeShow }).click();
      await expect(adminPage.getByText(copy.adminThemeNoticeShown)).toBeVisible();
      await expect(notices.getByText(copy.adminThemeNoticeHiddenTag)).toHaveCount(0);
      await page.goto(`/themes/${slug}`);
      await expect(notice).toHaveCount(1);
      await expect(notice).toContainText('고친 일정은');

      // --- b taken out behind its confirmation: its card leaves the page (and its result with
      // it, had the worker confirmed it meanwhile), a's card stays (and keeps the theme
      // publishable — it stays published either way).
      await letToastsGo(adminPage);
      await markets.getByTestId(`admin-theme-market-unlink-${b.id}`).click();
      await adminPage.getByTestId('admin-theme-market-unlink-confirm').click();
      await expect(adminPage.getByText(copy.adminThemeMarketUnlinked)).toBeVisible();
      await expect(markets.getByTestId(`admin-theme-market-${b.id}`)).toHaveCount(0);
      await page.goto(`/themes/${slug}`);
      await expect(grid.getByTestId(`market-card-${a.id}`)).toBeVisible();
      await expect(grid.getByTestId(`market-card-${b.id}`)).toHaveCount(0);
      await expect(page.getByTestId('theme-market-count')).toHaveText('관련 시장 1개');
      await expect(page.getByTestId(`theme-result-${b.id}`)).toHaveCount(0);
      await expect(page.getByTestId('theme-results-empty')).toHaveText(copy.themeResultsEmpty);

      // --- unpublish, behind its confirmation: off every public place, the page a 404.
      await letToastsGo(adminPage);
      await adminPage.getByTestId('theme-unpublish').click();
      await expect(adminPage.getByText(copy.adminThemeUnpublishBody)).toBeVisible();
      await adminPage.getByTestId('theme-unpublish-dialog-confirm').click();
      await expect(adminPage.getByText(copy.adminThemeUnpublishDone)).toBeVisible();
      await expect(adminPage.getByTestId('admin-theme-published')).toHaveText(
        copy.adminThemeUnpublished,
      );
    } finally {
      await adminContext.close();
    }

    expect(await pageStatus(request, `/themes/${slug}`)).toBe(404);
    await page.goto('/themes');
    await expect(page.getByTestId('theme-list')).toBeVisible();
    await expect(themeCard(page, createdId ?? '')).toHaveCount(0);
    // `name` is the start of `renamed`, so these say neither is there.
    expect(await (await request.get('/themes')).text()).not.toContain(name);
    expect(await (await request.get('/')).text()).not.toContain(name);
    expect(await (await request.get(`/markets/${a.slug}`)).text()).not.toContain(
      `data-testid="market-theme-${createdId ?? ''}"`,
    );
    await page.goto(`/markets/${a.slug}`);
    await expect(page.getByTestId('market-detail')).toBeVisible();
    await expect(page.getByTestId('market-themes')).toHaveCount(0);
  });

  test('잠정 결과인 시장은 주제의 결과 목록에 없다가, 이의 기한이 지나 워커가 결과를 확정하면 리프레시 없이 YES와 시장 링크로 나타난다', async ({
    admin,
    page,
    request,
  }) => {
    // The dispute window — the global setup's minute (global-setup.ts) — is waited out.
    test.slow();
    await skipUnlessResolvable(admin);
    const group = freshTag();
    const market = await createOpenMarket(admin, { group });
    const expectedAccountId = await accountIdOf(admin);
    const slug = `e2e-theme-result-${group}`;
    // On from today for a week: 진행 중, and never the ongoing theme that ends soonest, which the
    // test above puts on the home's few cards.
    const created = await admin.post(ADMIN_THEMES, {
      data: {
        slug,
        name: `E2E 주제 결과 ${group}`,
        intro: `결과 확정 ${group}`,
        startDate: koreanDate(0),
        endDate: koreanDate(7),
        expectedAccountId,
      },
    });
    expect(created.ok(), await created.text()).toBe(true);
    const theme = ((await created.json()) as { data: { id: string } }).data;
    try {
      const linked = await admin.post(`${ADMIN_THEMES}/${theme.id}/markets`, {
        data: { marketId: market.id, expectedAccountId },
      });
      expect(linked.ok(), await linked.text()).toBe(true);
      const published = await admin.post(`${ADMIN_THEMES}/${theme.id}/publish`, {
        data: { expectedAccountId },
      });
      expect(published.ok(), await published.text()).toBe(true);

      // --- the visitor, in the market's room before the page loads: no result yet.
      const live = subscribed(page, market.id);
      await page.goto(`/themes/${slug}`);
      await live;
      await markDocument(page);
      const results = page.getByTestId('theme-results');
      await expect(results.getByTestId('theme-results-empty')).toHaveText(copy.themeResultsEmpty);

      // --- 마감 and 판정 (#152): 잠정 결과 on the card, and still no result.
      await closeMarket(admin, market.id);
      const judged = await judgeMarket(admin, market.id, 'YES');
      const card = page.getByTestId('theme-markets').getByTestId(`market-card-${market.id}`);
      await expect(card).toContainText(copy.marketStatusProvisional);
      await expect(results.getByTestId(`theme-result-${market.id}`)).toHaveCount(0);

      // --- the worker confirms it at its dispute deadline (`market:status`, which restarts the
      // results list): YES and a link to the market, on the same document — and in the server's
      // HTML. The status after 결과 확정 (지급 중, 지급 완료) moves on meanwhile, so it is left
      // unasserted.
      await expect(results.getByTestId(`theme-result-outcome-${market.id}`)).toHaveText(copy.yes, {
        timeout: resolveWaitMs(judged),
      });
      await expect(
        results.getByTestId(`theme-result-${market.id}`).getByRole('link', { name: market.title }),
      ).toHaveAttribute('href', `/markets/${market.slug}`);
      await expect(results.getByTestId('theme-results-empty')).toHaveCount(0);
      expect(await documentSurvived(page)).toBe(true);
      expect(await (await request.get(`/themes/${slug}`)).text()).toContain(
        `data-testid="theme-result-${market.id}"`,
      );
    } finally {
      // Off every public place again, so the e2e database's home holds no theme of a past run.
      await admin.post(`${ADMIN_THEMES}/${theme.id}/unpublish`, { data: { expectedAccountId } });
    }
  });

  test('관리자 주제 목록의 더 보기가 실패하면 읽은 주제는 남고 그 버튼 위에 오류를 보인다', async ({
    admin,
    page,
  }) => {
    // A theme of this run's, so the first page has a row whatever else the shared database holds.
    const tag = freshTag();
    const created = await admin.post(ADMIN_THEMES, {
      data: {
        slug: `e2e-theme-more-${tag}`,
        name: `E2E 주제 더 보기 ${tag}`,
        intro: `더 보기 ${tag}`,
        startDate: koreanDate(1),
        endDate: koreanDate(2),
        expectedAccountId: await accountIdOf(admin),
      },
    });
    expect(created.ok()).toBe(true);
    const theme = ((await created.json()) as { data: { id: string } }).data;
    // The first page as the API answers it, with a cursor after it — one 더 보기 to press —, and
    // the page after it refused.
    const isList = (url: URL) => url.pathname === ADMIN_THEMES;
    const isNextPage = (url: URL) => isList(url) && url.searchParams.get('cursor') === NEXT_CURSOR;
    await page.route(isList, async (route) => {
      if (isNextPage(new URL(route.request().url()))) return route.fulfill(SERVER_ERROR);
      const response = await route.fetch();
      const body = (await response.json()) as { meta: Record<string, unknown> };
      return route.fulfill({
        response,
        json: { ...body, meta: { ...body.meta, nextCursor: NEXT_CURSOR } },
      });
    });
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto('/admin/themes');
    const row = page.getByTestId(`admin-theme-${theme.id}`);
    await expect(row).toBeVisible();
    const names = page.getByTestId('admin-themes-list').getByRole('link');
    const read = await names.count();

    // A 더 보기 that fails keeps the themes read so far and says so right above the button, in the
    // first read's words (owner decision 2026-10-20 7, ADR-0075 5-14 — as every 더 보기 list).
    await page.getByTestId('admin-themes-more').click();
    const moreFailed = page.getByTestId('admin-themes-more-failed');
    await expect(moreFailed).toHaveText(copy.errUnknown);
    await expect(moreFailed).toHaveAttribute('role', 'alert');
    await expect(
      page.locator('[data-testid="admin-themes-more-failed"] + [data-testid="admin-themes-more"]'),
    ).toHaveCount(1);
    await expect(names).toHaveCount(read);
    await expect(row).toBeVisible();
    await expect(page.getByTestId('admin-themes-more')).toBeEnabled();

    // 더 보기 again, answered with the last page: the notice goes, and the button with it.
    await page.unroute(isList);
    await page.route(isNextPage, (route) =>
      route.fulfill({ json: { data: [], meta: { nextCursor: null } } }),
    );
    await page.getByTestId('admin-themes-more').click();
    await expect(page.getByTestId('admin-themes-more')).toHaveCount(0);
    await expect(moreFailed).toHaveCount(0);
    await expect(names).toHaveCount(read);
  });
});
