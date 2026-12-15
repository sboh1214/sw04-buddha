import { type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { copy } from '../src/copy';
import {
  E2E_PASSWORD,
  closeMarket,
  createOpenMarket,
  createScheduledMarket,
  dataOf,
  E2E_TREE,
  e2eTreePosition,
  expect,
  freshEmail,
  freshTag,
  logOut,
  marketCategoryOf,
  sendBackToDraft,
  signUp,
  test,
  watchThroughApi,
} from './helpers';

/**
 * 탐색 홈 (#63, ADR-0065; owner decisions in ADR-0061 decision 1, items 9–13, and decision 3, the
 * #63 row, and ADR-0065's of 2026-10-16): one list of open markets with no status control, sorted
 * 추천 · 거래량 순 · 신규 · 마감 임박 (추천 first; #132, ADR-0131 restores volume), with a 관심 시장
 * toggle over the category. Signed out, the toggle is there and picking it goes to the login page
 * and back to the home with it on; signed
 * in, it lists the member's watched open markets only — of the category too, when one is picked,
 * in the sidebar or in the header, which keeps the view on — starting on 최근 관심 등록 순, the
 * last of its five orders. Turning it off is the public list on 추천. The watchlist is the
 * member's alone, so the server's HTML of that view carries none of it, and its header is the
 * same for every visitor. Below the public list and outside it, the category's 개장 예정 markets
 * have a section of their own on 마감 임박 (ADR-0210, owner answer D-1 of 2026-12-05), on every
 * category view and never in the 관심 시장 view; with none it is not drawn at all
 * (app/scheduled-market-list.test.tsx).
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

/** The `data-testid`s of the 개장 예정 section's cards, in their order on screen. */
function scheduledCardIds(page: Page): Promise<(string | null)[]> {
  return page
    .getByTestId('scheduled-market-list')
    .getByRole('article')
    .evaluateAll((cards) => cards.map((card) => card.getAttribute('data-testid')));
}

/**
 * The 개장 예정 section's cards are the API's first page of the same query, in its order
 * (`GET /markets?status=scheduled&sort=closing`, the category's; ADR-0210). Checked against the
 * data, not an assumed first place: what closes before a market there depends on the database — one
 * seeded before ADR-0227 (whose seed made 개장 예정 markets of its own) may still have seed 개장
 * 예정 markets closing within hours; one seeded since has seed drafts only, which it never lists.
 */
async function expectScheduledOrder(
  page: Page,
  request: APIRequestContext,
  category: string,
): Promise<void> {
  const expected = (
    await dataOf<{ id: string }[]>(
      await request.get(`/api/v1/markets?status=scheduled&sort=closing&category=${category}`),
    )
  ).map((market) => `market-card-${market.id}`);
  await expect.poll(() => scheduledCardIds(page)).toEqual(expected);
}

/** The path of the markets list the section reads, one page at a time. */
const SCHEDULED_LIST_PATH = '/api/v1/markets';

/**
 * Whether a 개장 예정 market is on the first page of its category's section — the page the server
 * renders — reading the API's pages (`GET /markets?status=scheduled&sort=closing`) until it turns
 * up. A database seeded before ADR-0227 may hold more than a page of the seed's 개장 예정 markets
 * that close before it (ADR-0211's list closes many at 2026-12-31 23:59:59 KST); since ADR-0227 the
 * seed inserts drafts only.
 */
async function onFirstScheduledPage(
  request: APIRequestContext,
  category: string,
  marketId: string,
): Promise<boolean> {
  let cursor: string | null = null;
  for (let read = 0; read < 50; read += 1) {
    const after = cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`;
    const response = await request.get(
      `${SCHEDULED_LIST_PATH}?status=scheduled&sort=closing&category=${category}${after}`,
    );
    const body = await response.text();
    expect(response.ok(), `${response.url()} -> ${String(response.status())} ${body}`).toBe(true);
    const page = JSON.parse(body) as {
      data: { id: string }[];
      meta: { nextCursor: string | null };
    };
    if (page.data.some((market) => market.id === marketId)) return read === 0;
    cursor = page.meta.nextCursor;
    if (cursor === null) break;
  }
  throw new Error(`${marketId} is not among ${category}'s 개장 예정 markets`);
}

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
  test('정렬은 추천·거래량 순·신규·마감 임박이고 처음은 추천이며, 상태 선택은 없다', async ({
    page,
  }) => {
    await page.goto('/');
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
    const first = await createOpenMarket(admin, { topLevelCategory: 2 });
    const elsewhere = await createOpenMarket(admin, { topLevelCategory: 1 });
    const unwatched = await createOpenMarket(admin, { topLevelCategory: 2 });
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

    // Off again: the public list of the category, on 추천 although the view was on 신규 (owner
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

  test('공개 목록 아래 그 밖의 개장 예정 칸이 카테고리와 그 세부 카테고리의 개장 예정 시장을 마감 임박 순으로 보이고, 다른 카테고리와 관심 시장 보기에는 없다', async ({
    page,
    admin,
    request,
  }) => {
    // Under the sub-category of the run's own tree (E2E_TREE — the seed's five have none since
    // ADR-0231, and the deployed site files every market under one until its reset), where no
    // other spec makes a 개장 예정 market and the seed files none: closing in three hours, it is
    // first there. The order is still checked against the API (`expectScheduledOrder`, the first
    // page) before 더 보기 brings the card (`showScheduledCard`), as for a category a database
    // seeded before ADR-0227 and kept between runs fills with the seed's 개장 예정 markets
    // (ADR-0210, ADR-0211), and the server's HTML has the card only when the API's first page
    // does. Sent back to a draft at the end, so it never opens there.
    const tree = await e2eTreePosition(admin);
    const market = await createScheduledMarket(admin, { topLevelCategory: tree });
    const { leaf } = await marketCategoryOf(admin, tree);
    expect([market.categorySlug, leaf.slug]).toEqual([E2E_TREE.top.slug, E2E_TREE.sub.slug]);
    const elsewhere = (await marketCategoryOf(admin, 1)).top;
    expect(elsewhere.slug).not.toBe(market.categorySlug);
    const list = page.getByTestId('market-list');
    const section = page.getByTestId('scheduled-market-list');
    const card = section.getByTestId(`market-card-${market.id}`);
    try {
      // The top-level category, every sub-category under it; then the one it is filed under.
      for (const category of [market.categorySlug, leaf.slug]) {
        const onFirstPage = await onFirstScheduledPage(request, category, market.id);
        await page.goto(`/?category=${category}`);
        await sessionKnown(page, false);
        await expect(section.getByRole('heading', { level: 2 })).toHaveText(
          copy.homeScheduledTitle,
        );
        await expectScheduledOrder(page, request, category);
        await showScheduledCard(page, card);
        await expect(card.getByText(copy.marketStatusScheduled, { exact: true })).toBeVisible();
        // Outside the public list, which holds open markets alone (its cards counted as before),
        // and below it.
        await expect(list).toBeVisible();
        await expect(list.getByTestId(`market-card-${market.id}`)).toHaveCount(0);
        await expectBelow(page, 'market-list', 'scheduled-market-list');
        // The server read it with the public list: the HTML has the section, and the card when it
        // is on the first page.
        const html = await (await request.get(`/?category=${category}`)).text();
        expect(html).toContain('data-testid="scheduled-market-list"');
        if (onFirstPage) expect(html).toContain(`market-card-${market.id}`);
      }

      // The public list's order is not the section's: on 신규 it is still there, on 마감 임박.
      await page.goto(`/?category=${market.categorySlug}&sort=newest`);
      await sessionKnown(page, false);
      await expectScheduledOrder(page, request, market.categorySlug);
      await showScheduledCard(page, card);

      // Another category's view does not list it.
      await page.goto(`/?category=${elsewhere.slug}`);
      await expect(list).toBeVisible();
      await expect(page.getByTestId(`market-card-${market.id}`)).toHaveCount(0);

      // 전체 has the section too. (Whether this market is on its first page depends on what the
      // specs running beside this one have scheduled in the meantime, so only the section.)
      await page.goto('/');
      await expect(section.getByRole('heading', { level: 2 })).toHaveText(copy.homeScheduledTitle);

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
