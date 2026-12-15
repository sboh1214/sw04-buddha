import type { AdminMarketRecommendations } from '@buddha/shared';
import { type Locator, type Page } from '@playwright/test';
import { copy } from '../src/copy';
import {
  E2E_PASSWORD,
  accountIdOf,
  closeMarket,
  createOpenMarket,
  createScheduledMarket,
  dataOf,
  E2E_TREE,
  e2eTreePosition,
  expect,
  expectNoSideScroll,
  freshEmail,
  freshTag,
  logOut,
  marketCategoryOf,
  minuteIsoOf,
  sendBackToDraft,
  signUp,
  test,
  watchThroughApi,
} from './helpers';

/**
 * 탐색 홈 (#63, ADR-0065; owner decisions in ADR-0061 decision 1, items 9–13, and decision 3, the
 * #63 row, and ADR-0065's of 2026-10-16): one list of open markets with no status control, sorted
 * 24시간 거래량 · 거래량 순 · 신규 · 마감 임박 (24시간 거래량 first; #132, ADR-0131 restores volume), with a 관심 시장
 * toggle over the category. Signed out, the toggle is there and picking it goes to the login page
 * and back to the home with it on; signed
 * in, it lists the member's watched open markets only — of the category too, when one is picked,
 * in the sidebar or in the header, which keeps the view on — starting on 최근 관심 등록 순, the
 * last of its five orders. Turning it off is the public list on 24시간 거래량. The watchlist is the
 * member's alone, so the server's HTML of that view carries none of it, and its header is the
 * same for every visitor. On the unfiltered home, scheduled markets follow
 * the other public sections and share no cards with them (#456).
 */

const toggle = (page: Page) => page.getByTestId('market-watchlist-toggle');
const sortSelect = (page: Page) => page.getByTestId('market-sort');
const grid = (page: Page) => page.getByTestId('markets-grid');

/** The header's own HTML in a page's server render: everything from `<header` to `</header>`. */
function headerHtml(html: string): string {
  const header = /<header[\s\S]*?<\/header>/.exec(html)?.[0];
  expect(header, 'the server HTML has a header').toBeDefined();
  return header ?? '';
}

/** The vertical order of two elements: the second starts below the first ends. */
async function expectBelow(page: Page, upper: string, lower: string): Promise<void> {
  const [a, b] = await Promise.all([
    page.getByTestId(upper).boundingBox(),
    page.getByTestId(lower).boundingBox(),
  ]);
  if (a === null || b === null) throw new Error(`${upper} or ${lower} has no box`);
  expect(b.y).toBeGreaterThanOrEqual(a.y + a.height);
}

const SCHEDULED_LIST_PATH = '/api/v1/markets';

/**
 * Shows a card of the 개장 예정 section, pressing its 더 보기 until the card is there and waiting
 * for each page and for the button to settle (reconciliation.spec.ts' `showHold`). On a hydrated
 * page only (`sessionKnown`): the server renders the first page with its 더 보기, and a press before
 * hydration has no handler, so no page would come.
 */
async function showScheduledCard(page: Page, card: Locator): Promise<void> {
  const more = page.getByTestId('scheduled-markets-more');
  for (let count = 0; count < 50; count += 1) {
    await expect(more.or(card).first()).toBeVisible();
    if (await card.isVisible()) return;
    const loaded = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === 'GET' &&
        url.pathname === SCHEDULED_LIST_PATH &&
        url.searchParams.get('status') === 'scheduled'
      );
    });
    await more.click();
    await loaded;
    await expect(page.locator('[data-testid="scheduled-markets-more"][data-loading]')).toHaveCount(
      0,
    );
  }
  await expect(card).toBeVisible();
}

/** The `data-testid`s of the cards in the home grid, in their order on screen. */
function cardIds(page: Page): Promise<(string | null)[]> {
  return grid(page)
    .getByRole('article')
    .evaluateAll((cards) => cards.map((card) => card.getAttribute('data-testid')));
}

/**
 * Waits for the tab to have hydrated and the session to be known, which is when the toggle's press
 * knows where to go: the header shows the 로그인 pair or the 잔고 chip only from then on
 * (auth-buttons.tsx holds a skeleton through hydration).
 */
async function sessionKnown(page: Page, signedIn: boolean): Promise<void> {
  await expect(
    signedIn
      ? page.getByTestId('balance-chip')
      : page.locator('header').getByRole('link', { name: copy.login }),
  ).toBeVisible();
}

test.describe('탐색 홈', () => {
  test('정렬은 24시간 거래량·거래량 순·신규·마감 임박이고 처음은 24시간 거래량이며, 상태 선택은 없다', async ({
    page,
  }) => {
    await page.goto('/');
    expect(copy.sortRecommended).toBe('24시간 거래량');
    await expect(sortSelect(page).locator('option')).toHaveText([
      copy.sortRecommended,
      copy.sortVolume,
      copy.sortNewest,
      copy.sortClosing,
    ]);
    await expect(sortSelect(page)).toHaveValue('recommended');
    await expect(page.getByTestId('market-status-select')).toHaveCount(0);
    await expect(page.getByTestId('market-filters')).not.toContainText(copy.sortWatched);

    // The bookmarked status is still ignored, but #132 restores volume as a supported order.
    // Neither it nor an unknown order redirects the address the reader opened.
    await page.goto('/?status=closed&sort=volume');
    await expect(page).toHaveURL('/?status=closed&sort=volume');
    await expect(sortSelect(page)).toHaveValue('volume');
    await expect(sortSelect(page).locator('option')).toHaveCount(4);
    await page.goto('/?status=closed&sort=unknown');
    await expect(page).toHaveURL('/?status=closed&sort=unknown');
    await expect(sortSelect(page)).toHaveValue('recommended');
    await expect(sortSelect(page).locator('option')).toHaveCount(4);

    await page.goto('/');
    await sessionKnown(page, false);
    await sortSelect(page).selectOption('volume');
    await expect(page).toHaveURL('/?sort=volume');
    await expect(sortSelect(page)).toHaveValue('volume');
    await sortSelect(page).selectOption('newest');
    await expect(page).toHaveURL('/?sort=newest');
    await expect(sortSelect(page)).toHaveValue('newest');
    await sortSelect(page).selectOption('recommended');
    await expect(page).toHaveURL('/');

    // That the order picked reaches GET /markets is pinned on the search screen, whose results
    // a run can isolate by a term (search.spec.ts) and which takes the same orders (ADR-0061
    // decision 1, item 14): this test isolated two markets on the home with `/?q=<group>`, which
    // the home no longer reads (ADR-0066), so that half moved there. The home's own requests —
    // the server's prefetch and the browser's queryFn — are pinned per order by
    // lib/api.server.test.ts and hooks/use-markets.test.ts.
  });

  test('옛 /?q= 주소는 검색하지 않고 리디렉트 없이 홈을 보인다', async ({ page, admin }) => {
    // The search is a screen of its own (ADR-0061 decision 1, item 14; ADR-0066): the home no
    // longer reads `q`, and an old `/?q=` link opens the home itself (D23: no redirect). A term
    // no market holds would have emptied a home that searched; one open market at least is there,
    // so the list is not empty. This replaces the home's empty-search test: the home has no search
    // to come back empty any more (its 'no results' is the search screen's, search.spec.ts).
    await createOpenMarket(admin);
    const term = freshTag();
    await page.goto(`/?q=${term}`);
    await expect(page).toHaveURL(`/?q=${term}`);
    await expect(grid(page).getByRole('article').first()).toBeVisible();
    await expect(page.getByTestId('markets-empty')).toHaveCount(0);
    await expect(page.getByTestId('search-results')).toHaveCount(0);
    // The header's box describes no search off the search screen (md and up, where it is open).
    const box = page.getByTestId('nav-search');
    if (await box.isVisible()) await expect(box).toHaveValue('');
  });

  test('로그인하지 않은 방문자도 관심 시장을 보고, 고르면 로그인한 뒤 관심 시장을 켠 홈으로 돌아온다', async ({
    page,
    admin,
  }) => {
    const email = freshEmail();
    await signUp(page, email);
    await logOut(page);
    const market = await createOpenMarket(admin);

    await page.goto(`/?category=${market.categorySlug}`);
    await sessionKnown(page, false);
    await expect(toggle(page)).toBeVisible();
    await expect(toggle(page)).toHaveText(copy.homeWatchlistToggle);
    await expect(toggle(page)).toHaveAttribute('aria-pressed', 'false');
    await toggle(page).click();
    await page.waitForURL(/\/login\?/);
    const back = `/?category=${market.categorySlug}&watchlist=1`;
    expect(new URL(page.url()).searchParams.get('next')).toBe(back);

    await page.getByLabel(copy.email).fill(email);
    await page.getByLabel(copy.password, { exact: true }).fill(E2E_PASSWORD);
    await page.getByRole('button', { name: copy.loginWithEmail }).click();
    await expect(page).toHaveURL(back);
    await expect(toggle(page)).toHaveAttribute('aria-pressed', 'true');
    // A new member has watched nothing: the view's own empty state, not the public list's — and
    // MY's hint on how a market gets there (owner decision 2026-10-16).
    await expect(page.getByTestId('markets-empty')).toHaveText(copy.watchlistViewEmpty);
    await expect(page.getByTestId('markets-empty')).toContainText(
      '시장 카드의 별이나 시장 상세의 관심 등록을 누르면 여기에 모입니다.',
    );
    await expect(sortSelect(page)).toHaveValue('watched');

    // Opened signed out — a shared link — the view asks to sign in, and the way there comes back.
    await logOut(page);
    await page.goto('/?watchlist=1');
    const prompt = page.getByTestId('markets-signed-out');
    await expect(prompt).toContainText(copy.watchlistViewSignedOut);
    await expect(prompt.getByRole('link', { name: copy.login })).toHaveAttribute(
      'href',
      `/login?next=${encodeURIComponent('/?watchlist=1')}`,
    );
    // A header category keeps the view on for a visitor too, so the prompt stays — now for the
    // view of that category (owner decisions 2026-10-16).
    await page.getByTestId(`nav-category-${market.categorySlug}`).click();
    await expect(page).toHaveURL(back);
    await expect(prompt.getByRole('link', { name: copy.login })).toHaveAttribute(
      'href',
      `/login?next=${encodeURIComponent(back)}`,
    );
    // And turning it off needs no account.
    await toggle(page).click();
    await expect(page).toHaveURL(`/?category=${market.categorySlug}`);
    await expect(toggle(page)).toHaveAttribute('aria-pressed', 'false');
  });

  test('회원이 관심 시장을 켜면 관심 등록한 거래 중 시장만, 카테고리와 겹쳐 고르면 그 카테고리의 것만 보인다', async ({
    page,
    admin,
    request,
  }) => {
    await signUp(page, freshEmail());
    // `first` and `unwatched` in a category no other spec opens markets in (helpers.ts
    // `topLevelCategory`), so the public list of it on 신규 holds both on its first page.
    const later = new Date(
      Math.floor((Date.now() + 36 * 3_600_000) / 60_000) * 60_000,
    ).toISOString();
    const first = await createOpenMarket(admin, { topLevelCategory: 2, closeAt: later });
    const elsewhere = await createOpenMarket(admin, { topLevelCategory: 1 });
    const unwatched = await createOpenMarket(admin, { topLevelCategory: 2, closeAt: later });
    const ended = await createOpenMarket(admin);
    expect(elsewhere.categorySlug).not.toBe(first.categorySlug);
    // Watched the other way round from how they were opened (`first` opened before `elsewhere`),
    // so 최근 관심 등록 순 reads [first, elsewhere] and 신규 [elsewhere, first]: the switch below
    // can only pass if the order picked reaches GET /me/watchlist. The ended one is watched last
    // and then closed, and the home lists open markets only (MY keeps it).
    for (const market of [elsewhere, first, ended]) await watchThroughApi(page, market.id);
    await closeMarket(admin, ended.id);
    const byWatch = [`market-card-${first.id}`, `market-card-${elsewhere.id}`];
    const byOpening = [`market-card-${elsewhere.id}`, `market-card-${first.id}`];

    await page.goto('/');
    await sessionKnown(page, true);
    await toggle(page).click();
    await expect(page).toHaveURL('/?watchlist=1');
    await expect(toggle(page)).toHaveAttribute('aria-pressed', 'true');
    // The view's order starts on 최근 관심 등록 순, the one option only it has, listed last
    // (owner decision 2026-10-16).
    await expect(sortSelect(page).locator('option')).toHaveText([
      copy.sortRecommended,
      copy.sortVolume,
      copy.sortNewest,
      copy.sortClosing,
      copy.sortWatched,
    ]);
    await expect(sortSelect(page)).toHaveValue('watched');
    await expect.poll(() => cardIds(page)).toEqual(byWatch);
    await expect(page.getByTestId(`market-card-${unwatched.id}`)).toHaveCount(0);
    await expect(page.getByTestId(`market-card-${ended.id}`)).toHaveCount(0);

    // The view is the member's alone: its HTML, asked for with the member's own cookie, is the
    // placeholder grid every visitor gets, and none of the watched markets.
    const html = await (await page.request.get('/?watchlist=1')).text();
    expect(html).toContain('data-testid="markets-skeleton"');
    expect(html).not.toContain(first.id);
    expect(html).not.toContain(elsewhere.id);

    // Another order of the same view: the public 신규 over the watched markets. The view has no
    // SSR, so its read is the only way the order reaches the server — the grid must change to
    // that order from the watched one it showed, and the read must have asked for it.
    const listReads: { sort: string | null; status: string | null }[] = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (request.method() === 'GET' && url.pathname === '/api/v1/me/watchlist') {
        listReads.push({
          sort: url.searchParams.get('sort'),
          status: url.searchParams.get('status'),
        });
      }
    });
    await sortSelect(page).selectOption('newest');
    await expect(page).toHaveURL('/?sort=newest&watchlist=1');
    await expect.poll(() => cardIds(page)).toEqual(byOpening);
    expect(listReads).toContainEqual({ sort: 'newest', status: 'open' });

    // With a category from the header: in the view, row 2 moves the view to that category and
    // keeps it on, in the order picked (owner decision 2026-10-16) — only that category's
    // watched market, still on 신규.
    const inView = `/?category=${first.categorySlug}&sort=newest&watchlist=1`;
    await page.getByTestId(`nav-category-${first.categorySlug}`).click();
    await expect(page).toHaveURL(inView);
    await expect(toggle(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(sortSelect(page)).toHaveValue('newest');
    await expect(grid(page).getByRole('article')).toHaveCount(1);
    await expect(grid(page).getByTestId(`market-card-${first.id}`)).toBeVisible();
    // Every item of row 2 stays in the view: 전체 widens it back out, another category moves it.
    await expect(page.getByTestId('nav-category-all')).toHaveAttribute(
      'href',
      '/?sort=newest&watchlist=1',
    );
    await expect(page.getByTestId(`nav-category-${elsewhere.categorySlug}`)).toHaveAttribute(
      'href',
      `/?category=${elsewhere.categorySlug}&sort=newest&watchlist=1`,
    );
    // 375px: the controls wrap rather than push the page sideways.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);

    // The header reads the URL and never the session: the server renders the same header for
    // the member's cookie and for a visitor with none, and its 전체 already stays in the view.
    const memberHeader = headerHtml(await (await page.request.get(inView)).text());
    const visitorHeader = headerHtml(await (await request.get(inView)).text());
    expect(memberHeader).toContain('href="/?sort=newest&amp;watchlist=1"');
    expect(visitorHeader).toBe(memberHeader);

    // Off again: the public list of the category, on 24시간 거래량 although the view was on 신규 (owner
    // decision 2026-10-16) — and row 2 is back to its plain links. Then that public list on 신규:
    // the unwatched market is on it beside the watched one, so the member's home is the public
    // list again and not the view. Both were opened last in their category, so its first page of
    // 신규 holds them whatever earlier runs left (`/?category=…&q=<tag>` until the home stopped
    // reading `q`, ADR-0066).
    await toggle(page).click();
    await expect(page).toHaveURL(`/?category=${first.categorySlug}`);
    await expect(toggle(page)).toHaveAttribute('aria-pressed', 'false');
    await expect(sortSelect(page)).toHaveValue('recommended');
    await expect(grid(page)).toBeVisible();
    await expect(page.getByTestId('nav-category-all')).toHaveAttribute('href', '/');
    await expect(page.getByTestId(`nav-category-${elsewhere.categorySlug}`)).toHaveAttribute(
      'href',
      `/?category=${elsewhere.categorySlug}`,
    );
    await sortSelect(page).selectOption('newest');
    await expect(page).toHaveURL(`/?category=${first.categorySlug}&sort=newest`);
    await expect(toggle(page)).toHaveAttribute('aria-pressed', 'false');
    await expect(grid(page).getByTestId(`market-card-${unwatched.id}`)).toBeVisible();
    await expect(grid(page).getByTestId(`market-card-${first.id}`)).toBeVisible();
    await expect(grid(page).getByTestId(`market-card-${elsewhere.id}`)).toHaveCount(0);
    // The same list served cold, from the server's prefetch: the unwatched market is in its HTML.
    const publicHtml = await (
      await page.request.get(`/?category=${first.categorySlug}&sort=newest`)
    ).text();
    expect(publicHtml).toContain(`market-card-${unwatched.id}`);
  });

  test('일곱 개를 넘으면 운영자 편성과 마감 임박을 분리하고 어느 시장도 반복하지 않는다 (#456)', async ({
    page,
    admin,
  }) => {
    // Create enough liquidity-independent examples for this spec to run by itself.
    // Later deadlines leave at least one ordinary card even with three leads.
    for (let i = 0; i < 6; i++) {
      await createOpenMarket(admin, { closeAt: minuteIsoOf(Date.now() + 36 * 3_600_000) });
    }
    await createOpenMarket(admin, { closeAt: minuteIsoOf(Date.now() + 4 * 3_600_000) });
    const lead = await createOpenMarket(admin, {
      closeAt: minuteIsoOf(Date.now() + 3 * 3_600_000),
    });
    const path = '/api/v1/admin/market-recommendations';
    const { slots } = await dataOf<AdminMarketRecommendations>(
      await admin.get(path + '?marketId=' + lead.id),
    );
    const slot = [3, 2, 1].find((n) => !slots.some((entry) => entry.slot === n));
    const expectedAccountId = await accountIdOf(admin);
    const active =
      slot &&
      (
        await dataOf<AdminMarketRecommendations>(
          await admin.put(path + '/' + lead.id, {
            data: { expectedAccountId, expectedPlacementId: null, recommendation: { slot } },
          }),
        )
      ).selected;
    try {
      await page.goto('/?sort=newest');
      await sessionKnown(page, false);
      await expect(page.getByTestId('home-featured')).toContainText('운영자 편성');
      if (active)
        await expect(
          page.getByTestId('home-featured').getByTestId(`market-card-${lead.id}`),
        ).toBeVisible();
      await expectBelow(page, 'home-featured', 'home-tradable');
      await expectBelow(page, 'home-tradable', 'home-closing');
      if (await page.getByTestId('home-settled').isVisible()) {
        await expectBelow(page, 'home-closing', 'home-settled');
      }
      const ids = await page
        .getByRole('article')
        .evaluateAll((nodes) =>
          nodes
            .map((node) => node.dataset.testid)
            .filter((key) => key && /^market-card-[a-f0-9-]{36}$/.test(key)),
        );
      expect(ids.length).toBeGreaterThan(6);
      expect(new Set(ids).size).toBe(ids.length);
      await expectNoSideScroll(page);
      await page.goto('/?watchlist=1');
      await expect(page.getByTestId('markets-signed-out')).toBeVisible();
      for (const id of [
        'home-featured',
        'home-tradable',
        'home-closing',
        'home-settled',
        'scheduled-market-list',
      ]) {
        await expect(page.getByTestId(id)).toHaveCount(0);
      }
    } finally {
      if (active)
        await dataOf(
          await admin.put(path + '/' + lead.id, {
            data: { expectedAccountId, expectedPlacementId: active.id, recommendation: null },
          }),
        );
    }
  });

  test('개장 예정은 전체 홈에만 나오며 카테고리와 관심 목록에는 없다 (#456)', async ({
    page,
    admin,
    request,
  }) => {
    const tree = await e2eTreePosition(admin);
    const market = await createScheduledMarket(admin, { topLevelCategory: tree });
    const { leaf } = await marketCategoryOf(admin, tree);
    expect([market.categorySlug, leaf.slug]).toEqual([E2E_TREE.top.slug, E2E_TREE.sub.slug]);
    const section = page.getByTestId('scheduled-market-list');
    const card = section.getByTestId(`market-card-${market.id}`);
    try {
      for (const category of [market.categorySlug, leaf.slug]) {
        await page.goto(`/?category=${category}`);
        await sessionKnown(page, false);
        await expect(section).toHaveCount(0);
        await expect(page.getByTestId('home-featured')).toHaveCount(0);
        const html = await (await request.get(`/?category=${category}`)).text();
        expect(html).not.toContain('data-testid="scheduled-market-list"');
      }
      await page.goto('/?sort=newest');
      await sessionKnown(page, false);
      await expect(section.getByRole('heading', { level: 2 })).toHaveText(copy.homeScheduledTitle);
      await showScheduledCard(page, card);
      await expect(card.getByText(copy.marketStatusScheduled, { exact: true })).toBeVisible();
      await expect(page.getByTestId(`market-card-${market.id}`)).toHaveCount(1);
      for (const upper of ['home-tradable', 'home-closing', 'home-settled']) {
        if (await page.getByTestId(upper).isVisible())
          await expectBelow(page, upper, 'scheduled-market-list');
      }
      expect(await (await request.get('/')).text()).toContain(
        'data-testid="scheduled-market-list"',
      );

      // The 관심 시장 view has none (signed out here; signed in it reads the watchlist alone,
      // app/scheduled-market-list.test.tsx), and neither has its HTML.
      const watchlistView = `/?category=${market.categorySlug}&watchlist=1`;
      await page.goto(watchlistView);
      await expect(page.getByTestId('markets-signed-out')).toBeVisible();
      await expect(section).toHaveCount(0);
      expect(await (await request.get(watchlistView)).text()).not.toContain(
        'scheduled-market-list',
      );
    } finally {
      await sendBackToDraft(admin, market.id);
    }
  });
});
