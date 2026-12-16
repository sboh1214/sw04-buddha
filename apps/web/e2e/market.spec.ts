import { type Locator, type Page } from '@playwright/test';
import type { Fill, Market } from '@buddha/shared';
import { copy } from '../src/copy';
import { formatKst } from '../src/lib/datetime';
import { expectNoExcludedText } from './acceptance';
import { selectDetailTab } from './detail-tabs';
import {
  accountIdOf,
  adminAccount,
  approveSupplementAsReviewer,
  closeMarket,
  createMarketNews,
  createOpenMarket,
  dataOf,
  detailCopyTestId,
  expectNoSideScroll,
  expect,
  expectYellowWarning,
  freshEmail,
  helperTraders,
  leaveNoSupplement,
  placeOrder,
  REALTIME_BUDGET_MS,
  requestSupplement,
  signIn,
  signUp,
  subscribed,
  test,
} from './helpers';

/**
 * 시장 상세 (PLAN 13 M4): AC 1 실시간, AC 2 SSR 첫 페인트, AC 5 375px 레이아웃, plus the
 * accessibility readings AC 6 can actually be held to in a browser (the Lighthouse number
 * itself is a manual run recorded in ADR-0032).
 *
 * The order panel (#66, ADR-0140) is order-panel.spec.ts's; here it is only where it stands: an
 * open market here has no fill, so its price reads 체결 없음, its chart is empty (N02 §5) and its
 * order area holds the panel — the desktop column, and below md the sheet its YES 매수 · NO 매수
 * bar opens, each button with its contract's best ask or 호가 없음 (ADR-0135 D2), a visitor's
 * sheet too, which asks for a sign-in at 주문 확인 (ADR-0135 D3). A market `closeMarket` closes
 * has the helper members' one pair, traded just before the close so it stays CLOSED (#20); its
 * detail draws that one fill as a dot and a dotted hold to the end of trading, opening on 전체,
 * with no 24시간 badge (#64, ADR-0139). What a live fill moves — the live price, the chart's line
 * and its keyboard readout, and the line in the cookie-less first response — is the '실제 체결' test
 * below (#189, ADR-0178), two real fills at different prices; the priced header alone
 * (YES with its 24시간 badge, the NO complement, '시장가격 · 최근 체결 <시각>') is drawn here from
 * the API's answer with a price put in.
 *
 * The frame itself (#122): N02 §4's order at each width, the two columns from md up, the mobile
 * 호가·거래 내역 switch, the 매수 bar on the tab bar and its sheet, the 준비 중 slots (내 거래, 내
 * 대기 주문), which of them only a signed-in reader gets and the one sign-in prompt a visitor gets
 * instead — '시장 상세 · 375px', '시장 상세 · 1280px' and '시장 상세 · 상태와 로그인' below. The 호가창
 * (#122, ADR-0138) is the public book: YES over NO below lg and side by side at 1280, '호가 없음' on
 * every side of a market nobody quotes, and a closed market's 마감 line; its rows and their moves
 * are orders.spec.ts's '공개 호가와 견적 (#179)'.
 *
 * Every test creates its own market through the admin API, so nothing here depends on which
 * markets `pnpm db:seed` wrote or on what today's date does to their close times (A-M3-31).
 */

/**
 * The window property a reload would wipe. AC 1 says "리프레시 없이", and the only way to
 * assert that is to prove the document the assertion ran against is the one that was there
 * before the change.
 */
const NO_RELOAD_MARKER = 'buddhaE2eNoReload';

async function markDocument(page: Page): Promise<void> {
  await page.evaluate((key) => {
    (window as unknown as Record<string, boolean>)[key] = true;
  }, NO_RELOAD_MARKER);
}

function documentSurvived(page: Page): Promise<boolean> {
  return page.evaluate(
    (key) => (window as unknown as Record<string, boolean | undefined>)[key] === true,
    NO_RELOAD_MARKER,
  );
}

/**
 * The element's box in viewport coordinates, or a failure that names which element had none.
 *
 * `getBoundingClientRect()` in the page rather than `locator.boundingBox()`: under the
 * mobile-375 project (`isMobile: true`) the CDP box-model read answers null for a
 * `position: fixed` element every few runs, while the DOM rect is stable and correct. The rect
 * is also the more honest reading of what this test asserts, which is where the element sits on
 * the first screen.
 */
async function boxOf(page: Page, testId: string) {
  const box = await page.evaluate((id) => {
    const el = document.querySelector(`[data-testid="${id}"]`);
    if (el === null) return null;
    const rect = el.getBoundingClientRect();
    return rect.width === 0 && rect.height === 0
      ? null
      : { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  }, testId);
  if (box === null) throw new Error(`${testId} has no bounding box`);
  return box;
}

/** A box inside a card that is in normal flow (not `position: fixed`, unlike `boxOf`'s). */
async function boxIn(scope: Locator, testId: string) {
  const box = await scope.getByTestId(testId).boundingBox();
  if (box === null) throw new Error(`${testId} has no bounding box`);
  return box;
}

test.describe('시장 상세', () => {
  test('AC 2: 첫 응답 HTML에 질문·가격·규칙이 들어 있다 @ac189-10 @ac189-12', async ({
    admin,
    request,
  }) => {
    const background = `배경 문단 ${String(Date.now())}`;
    const market = await createOpenMarket(admin, { description: background });

    /*
     * The RESPONSE body, not `page.content()`: the second is the DOM after hydration, which is
     * exactly the thing this criterion exists to rule out ("view-source 확인"). The `request`
     * fixture carries no session cookie either, so this is also the anonymous visitor's HTML —
     * `api.server.ts` forwards no cookie and `dehydratePublic` drops every private root, so a
     * signed-in one is byte-identical.
     */
    const response = await request.get(`/markets/${market.slug}`);
    expect(response.status()).toBe(200);
    const html = await response.text();

    // 질문 — a client component now (`LiveQuestionHeading`, so an admin's title edit reaches
    // the heading the way it already reaches the chart label), which is why this assertion
    // is the guard and not a formality: it renders inside the page's HydrationBoundary and
    // falls back to the row the server fetched (`?? fallback`). Move it above the boundary
    // and the seed is not there yet — measured, that also strips 시장가격 and the chart out of
    // this same HTML. Delete the fallback and this line goes red.
    expect(html).toContain(market.title);
    expect(html).toContain('data-testid="market-detail-question"');

    // 가격 — hydrated from the seeded `['market', id]` entry, so it reaches the HTML too. With no
    // fill it is 체결 없음 (N02 §5), and no opening setting may stand in for it: the 50 Coin a
    // direct-AMM market used to open at must not be anywhere on the page (#125).
    expect(html).toContain(copy.noFills);
    expect(html).not.toContain(`${copy.yes} 50 Coin`);
    // …and 체결 없음 is the header's one reading: no NO complement beside it, since there is no
    // fill to take 100 − YES of (ADR-0061 decision 1, item 2; #122).
    expect(html).not.toContain('data-testid="market-probability-no"');

    // rules — never collapsed, and never behind a cache BRANCH (PLAN 11.1's Kalshi
    // principle). `LiveRulesSection` is a client component now, which is fine: it renders
    // inside the page's HydrationBoundary and falls back to the row the server fetched
    // (`?? fallback`), so this holds whether or not the seeded query is readable. Delete
    // that fallback and this assertion goes red, which is why it is not optional polish.
    // The heading as an element: '규칙' alone is a word other text on the page could carry. The
    // snippet is the YES 조건 (#23 AC 2); every other row is market-rules.spec.ts's.
    expect(html).toMatch(new RegExp(`<h2[^>]*>${copy.rulesSectionTitle}</h2>`));
    expect(html).toContain(market.yesCondition);
    expect(html.match(/data-testid="market-core-rules"/g)).toHaveLength(1);
    expect(html).toContain('data-testid="market-summary-close-viewer-zone"');
    expect(html).toContain('data-testid="market-summary-judgement-viewer-zone"');
    expect(html).toContain(copy.marketJudgementAt);
    expect(html).toContain(formatKst(market.closeAt));
    expect(html).toContain(formatKst(market.times.scheduledJudgementAt!));
    expect(html).toContain(copy.marketPayoutCriteria);
    expect(html).toContain('100 Coin');
    expect(html).toContain('50 Coin');
    expect(html).toContain(market.ruleItems.yesExplanation);
    expect(html).toContain(market.ruleItems.noExplanation);

    /*
     * The chart is in the first paint, and with no fill it is the 체결 없음 state rather than a
     * line: opening writes no price tick (N02 §5). The SVG-geometry check that pinned the
     * zero-dependency decision (ADR-0032) needs a fill to draw: the '실제 체결' test below reads the
     * line's `d="M…"` in the first response of a market with two (#189).
     */
    expect(html).toContain('data-testid="probability-chart"');
    expect(html).toContain('data-testid="probability-chart-empty"');
    // The one line under the chart, on every public status and in the first paint (ADR-0135
    // 결정 1의 3, ADR-0139).
    expect(html).toContain(copy.marketPriceNotice);

    // 주문 영역 of an open market: the order panel's place (#66, ADR-0140), a Skeleton in the
    // server's HTML — the panel is drawn once the page knows its width and its reader — and
    // nothing of the old direct-AMM trade panel.
    expect(html).toContain('data-testid="order-area"');
    expect(html).toContain('data-testid="order-panel-pending"');
    expect(html).not.toContain('data-testid="order-panel"');
    expect(html).not.toContain('data-testid="order-area-notice"');
    expect(html).not.toContain('data-testid="trade-');

    /*
     * The frame (#122). 배경 is the server's too, as plain text under its heading. The mobile
     * 매수 bar is in the HTML of an open market with its two entry points and no price on either;
     * its sheet is not (it mounts on a press). The public judging record (#24) is there,
     * like 배경 and 규칙, once for each width's place, since the two widths draw them in different
     * places and each reads its own copy where it is drawn (ADR-0067); CSS shows one. So is 토론's
     * frame, public too and no longer one of them (#47, ADR-0075) — its heading, 글쓰기 and its
     * loading state, for its posts, its count and its empty notice are read in the browser only
     * (owner decision 2026-10-20 1; discussion.spec.ts reads them). The personal
     * areas — 내 포지션, 내 거래, 내 대기 주문 — never are, for nobody, and neither is the one
     * sign-in prompt a signed-out visitor gets in their place (owner decision 2026-10-17): the
     * admin context's HTML below carries a session cookie and must hold no more than the
     * anonymous one, and the anonymous one no more than the admin's (ADR-0061 decision 1, item 18).
     */
    expect(html).toMatch(new RegExp(`<h2[^>]*>${copy.marketBackground}</h2>`));
    expect(html).toContain(background);
    // The bar and the sheet as elements: the toast group's CSS names both test ids in a selector
    // (components/ui/toaster.tsx), so the bare strings are in the HTML whether they are drawn or not.
    expect(html).toMatch(/<[a-z]+ [^<>]*data-testid="order-entry-bar"/);
    expect(html).toMatch(/data-testid="order-entry-yes"[^>]*>YES 매수</);
    expect(html).toMatch(/data-testid="order-entry-no"[^>]*>NO 매수</);
    expect(html).not.toMatch(/<[a-z]+ [^<>]*data-testid="order-sheet/);
    // Related news keeps its empty notice. An empty suggestions section is absent (#445).
    for (const slot of ['market-order-book', 'market-discussion', 'market-news']) {
      expect(html, slot).toContain(`data-testid="${slot}"`);
    }
    expect(html).toContain(copy.marketNewsNotice);
    expect(html).toContain(copy.marketNewsEmpty);
    expect(html).toContain('data-testid="market-discussion-loading"');
    expect(html).not.toContain(copy.marketDiscussionEmpty);
    expect(html).not.toContain('data-testid="market-discussion-count"');
    expect(html).not.toContain('data-testid="market-discussion-coming-soon"');
    expect(html).not.toContain('data-testid="market-related"');
    expect(html).not.toContain(copy.marketRelatedEmpty);
    for (const section of ['market-background', 'market-rules', 'market-judging-record']) {
      expect(html.split(`data-testid="${section}"`), section).toHaveLength(2);
    }
    expect(html).toContain('data-testid="market-judging-record-principle"');
    expect(html).toContain('data-testid="market-judging-record-empty"');
    expect(html).toContain(copy.judgingPrinciple);
    expect(html).toContain(copy.judgingNoVersion);
    const memberHtml = await (await admin.get(`/markets/${market.slug}`)).text();
    for (const page of [html, memberHtml]) {
      expect(page).not.toContain('data-testid="market-my-position"');
      expect(page).not.toContain('data-testid="market-my-trades"');
      expect(page).not.toContain('data-testid="market-my-open-orders"');
      expect(page).not.toContain('data-testid="market-personal-signed-out');
      expect(page).not.toContain(copy.marketPersonalSignedOut);
      // The order panel (#66, ADR-0140): nothing of the reader's — 매도 가능액, the 잔액 부족 line, a
      // restored input, a request kept — nor the panel itself, which waits for the session.
      for (const testId of [
        'order-panel',
        'order-holdings',
        'order-sellable',
        'order-shortfall',
        'order-restored',
        'order-unsent',
        'order-account-blocked',
      ]) {
        expect(page, testId).not.toContain(`data-testid="${testId}"`);
      }
    }
    // A holding's sell entry (#67, ADR-0142): `?order=sell&contract=yes` is read by the panel on
    // the client only — the server's HTML, a visitor's or a member's, is the one without it: no
    // panel, no 매도 가능, no open sheet, no 내 포지션, and the order area byte for byte the same.
    // As elements: the toast group's CSS names `order-entry-bar` and `order-sheet` in a selector
    // (components/ui/toaster.tsx), so their bare strings are in the HTML's styles anyway.
    const elementAt = (page: string, testId: string) =>
      page.search(new RegExp(`<[a-z]+ [^<>]*data-testid="${testId}"`));
    const orderArea = (page: string) => {
      const start = elementAt(page, 'order-area');
      const end = elementAt(page, 'order-entry-bar');
      // Both drawn, in this order: a missing one would slice to the end of the document.
      expect(start).toBeGreaterThanOrEqual(0);
      expect(end).toBeGreaterThan(start);
      return page.slice(start, end);
    };
    const intent = `/markets/${market.slug}?order=sell&contract=yes`;
    for (const [plain, withIntent] of [
      [html, await (await request.get(intent)).text()],
      [memberHtml, await (await admin.get(intent)).text()],
    ] as const) {
      for (const testId of [
        'order-panel',
        'order-holdings',
        'order-sellable',
        'order-sheet',
        'market-my-position',
        'position-sell',
      ]) {
        expect(elementAt(withIntent, testId), testId).toBe(-1);
      }
      expect(orderArea(withIntent)).not.toBe('');
      expect(orderArea(withIntent)).toBe(orderArea(plain));
    }
  });

  test('공유 창이 없으면 공개 시장 주소만 복사한다', async ({ admin, page }) => {
    const market = await createOpenMarket(admin);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'share', { value: undefined });
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: (url: string) => {
            document.documentElement.dataset.copied = url;
            return Promise.resolve();
          },
        },
      });
    });
    const path = `/markets/${market.slug}`;
    await page.goto(path + '?from=watchlist#personal');
    await expect(page.getByTestId('watch-button')).toBeVisible();
    await page.getByRole('button', { name: copy.marketShare, exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute(
      'data-copied',
      new URL(path, page.url()).href,
    );
  });

  test('AC 1: 관리자의 마감이 B의 상세와 홈 카드, C의 검색 결과 카드를 1초 안에, 리프레시 없이 갱신한다', async ({
    browser,
    admin,
  }) => {
    // The change used to be A's buy; with no way to trade (#125) it is the admins' 마감 — a pause
    // and another admin's approved 조기 마감 since #114 (helpers.ts `closeMarket`) — which
    // reaches the readers through the same rooms as `market:status`. In a category no other spec
    // opens markets in (helpers.ts `topLevelCategory`), so B finds it on the home's 신규.
    const market = await createOpenMarket(admin, { topLevelCategory: 3 });

    // B reads while signed in as another account (the seed admin — a second mailbox round trip
    // would buy nothing here); C reads with no cookie at all.
    const readerContext = await browser.newContext();
    const anonymousContext = await browser.newContext();
    try {
      const detailB = await readerContext.newPage();
      await signIn(detailB, adminAccount.email, adminAccount.password);
      // Armed BEFORE the navigation: the socket opens during the load, and a spec that changes
      // the market before the room is joined would be measuring the connect gap, not the gateway.
      const detailBJoined = subscribed(detailB, market.id);
      await detailB.goto(`/markets/${market.slug}`);
      await detailBJoined;

      // B reads the HOME: its list is the server's prefetch, dehydrated and hydrated under the
      // home's key, and that entry has to take the socket's writes. The market was opened last in
      // its category, so the home's 신규 of that category has it on the first page whatever else
      // the database holds (`/?q=<tag>` until the home stopped reading `q`, ADR-0066). C reads
      // the search screen, whose first page is the server's read too, hydrated under the search's
      // own key (owner decision 2026-10-16, ADR-0066): `/search?q=<tag>` holds exactly this card.
      const listB = await readerContext.newPage();
      const listBJoined = subscribed(listB, market.id);
      await listB.goto(`/?category=${market.categorySlug}&sort=newest`);
      await listBJoined;

      const listC = await anonymousContext.newPage();
      const listCJoined = subscribed(listC, market.id);
      await listC.goto(`/search?q=${market.tag}`);
      await listCJoined;

      const statusB = detailB.getByTestId('market-status-badge');
      const cardB = listB.getByTestId(`market-card-${market.id}`);
      const cardC = listC.getByTestId(`market-card-${market.id}`);
      await expect(statusB).toHaveText(copy.marketStatusOpen);
      // Open, so the order area is there with the order panel (#66) — the desktop column and,
      // below md, the 매수 bar (each in the DOM at both widths, drawn at one).
      await expect(detailB.getByTestId('order-area')).toHaveCount(1);
      await expect(detailB.getByTestId('order-entry-bar')).toHaveCount(1);
      // An open card names no status — its countdown is its state — and has no fill to price:
      // its YES and NO rows stay, '—' in each pill, with 체결 없음 beside them (ADR-0048).
      await expect(cardB.getByTestId('market-card-no-fills')).toHaveText(copy.noFills);
      await expect(cardB.getByTestId('market-card-probability')).toHaveText('—');
      await expect(cardB.getByTestId('market-card-probability-no')).toHaveText('—');
      await expect(cardB.getByRole('progressbar')).toHaveCount(0);
      // Laid out as the rows of a priced card: one pill per row on one right edge, and 체결 없음
      // to the left of them rather than pushing a pill onto a row of its own.
      const [yesPill, noPill, noFills] = await Promise.all([
        boxIn(cardB, 'market-card-probability'),
        boxIn(cardB, 'market-card-probability-no'),
        boxIn(cardB, 'market-card-no-fills'),
      ]);
      expect(noPill.y).toBeGreaterThanOrEqual(yesPill.y + yesPill.height);
      expect(noPill.x).toBeCloseTo(yesPill.x, 0);
      expect(noFills.x + noFills.width).toBeLessThanOrEqual(yesPill.x);
      await expect(cardB).not.toContainText(copy.marketStatusClosed);
      await expect(cardC).not.toContainText(copy.marketStatusClosed);

      const balanceB = detailB.getByTestId('balance-chip');
      await expect(balanceB).toBeVisible();
      const beforeBalanceB = (await balanceB.textContent()) ?? '';
      for (const reader of [detailB, listB, listC]) {
        await markDocument(reader);
      }

      await closeMarket(admin, market.id);

      // --- the criterion. The three readers were sent one `market:status` at the same instant,
      // so the budget is spent by the first assertion and the others are already satisfied. (The
      // pause before it sent 거래 일시 중단 first; the approval's `closed` is the newer and wins.)
      await expect(statusB).toHaveText(copy.marketStatusClosed, { timeout: REALTIME_BUDGET_MS });
      // The public home now contains only tradable markets (#456).
      await expect(cardB).toHaveCount(0, { timeout: REALTIME_BUDGET_MS });
      await expect(cardC).toContainText(copy.marketStatusClosed, { timeout: REALTIME_BUDGET_MS });

      // A market that is not open has no order area at all: the status notice says what it is.
      // The 매수 bar leaves with the column (#122, ADR-0048).
      await expect(detailB.getByTestId('market-status-notice')).toContainText(
        copy.marketClosedNotice,
      );
      await expect(detailB.getByTestId('order-area')).toHaveCount(0);
      await expect(detailB.getByTestId('order-entry-bar')).toHaveCount(0);

      for (const reader of [detailB, listB, listC]) {
        expect(await documentSurvived(reader), reader.url()).toBe(true);
      }

      // Nothing personal crosses a room: B still shows B's own balance, and C — which never
      // sent a cookie — is offered 로그인 rather than a balance at all.
      await expect(balanceB).toHaveText(beforeBalanceB);
      await expect(listC.getByTestId('balance-chip')).toHaveCount(0);
      await expect(listC.getByRole('link', { name: copy.login })).toBeVisible();
    } finally {
      await anonymousContext.close();
      await readerContext.close();
    }
  });

  test('상세 머리의 가격: 체결이 없으면 체결 없음 한 번이고 NO 보완값은 없다', async ({
    admin,
    page,
  }) => {
    const market = await createOpenMarket(admin);
    await page.goto(`/markets/${market.slug}`);
    await expect(page.getByTestId('watch-button')).toBeVisible();

    // The header says 체결 없음 once and names it — no 'NO —' row like the card's, no NO reading
    // at all (#122): the NO complement is 100 − YES of a fill there is not, and with no price
    // there is no time and no badge (#64, ADR-0139). Once a fill exists the reading appears
    // beside YES (the next test).
    const reading = page.getByTestId('market-probability');
    await expect(reading).toHaveText(`${copy.noFills}${copy.marketPriceName}`);
    await expect(reading.getByTestId('market-probability-value')).toHaveText(copy.noFills);
    await expect(reading.getByTestId('market-detail-price-meta')).toHaveText(copy.marketPriceName);
    await expect(page.getByTestId('market-detail-last-fill')).toHaveCount(0);
    await expect(page.getByTestId('market-probability-delta')).toHaveCount(0);
    await expect(page.getByTestId('market-probability-no')).toHaveCount(0);
    await expect(reading).not.toContainText(`${copy.no} `);
    await expect(page.getByTestId('market-explanation-no')).toContainText(
      market.ruleItems.noExplanation!,
    );
  });

  test('상세 머리의 가격: 체결이 있으면 YES 옆에 24시간 배지, 아래 줄에 NO 보완값이 누를 수 없는 글자로, 그 아래에 시장가격과 최근 체결 시각이 있고, 배지는 사라지지 않는다', async ({
    admin,
    page,
  }) => {
    /*
     * Real fills exist since the order intake (orders.spec.ts makes them for #121's figures), but
     * this test is about the header's layout, so the reading is pinned rather than traded: the
     * browser's own reads of this market's row are answered with the API's real answer and a
     * price put in — 63 Coin after two trades, 43 Coin 24 hours before (the badge's baseline, ADR-0135
     * 결정 1의 5). The server's HTML stays the real, unpriced one. The price arrives the way an
     * admin's edit reaches an open detail: the edit — a tag added, which an open market takes
     * directly (#80: its rule version items change by a supplement alone) — publishes
     * `market:status`, and the reader refetches the row (realtime-provider.tsx), which this route
     * answers. `joinMarket` takes it, since two trades supersede none.
     */
    const market = await createOpenMarket(admin);
    const rowPath = `/api/v1/markets/${market.id}`;
    const lastFillAt = new Date(Date.now() - 60_000).toISOString();
    await page.route(
      (url) => url.pathname === rowPath,
      async (route) => {
        const response = await route.fetch();
        const body = (await response.json()) as { data: object };
        await route.fulfill({
          response,
          json: {
            ...body,
            // The pair the server keeps (#121, ADR-0116): a price comes with its fill's time.
            data: {
              ...body.data,
              lastPrice: 63,
              lastFillAt,
              lastPrice24hAgo: 43,
              tradeCount: 2,
            },
          },
        });
      },
    );
    const joined = subscribed(page, market.id);
    await page.goto(`/markets/${market.slug}`);
    await joined;
    await expect(page.getByTestId('watch-button')).toBeVisible();
    const edited = await admin.patch(`/api/v1/admin/markets/${market.id}`, {
      data: {
        tags: [...market.tags, `${market.tag}p`],
        expectedAccountId: await accountIdOf(admin),
      },
    });
    expect(edited.ok(), await edited.text()).toBe(true);

    const reading = page.getByTestId('market-probability');
    const yes = reading.getByTestId('market-probability-value');
    const badge = reading.getByTestId('market-probability-delta');
    const no = reading.getByTestId('market-probability-no');
    const meta = reading.getByTestId('market-detail-price-meta');
    // YES and its display complement together (ADR-0061 decision 1, item 2). The rolling figure's
    // digit stacks are `aria-hidden`; its words are the visually hidden label beside them.
    await expect(yes.getByText(`${copy.yes} 63 Coin`, { exact: true })).toHaveCount(1);
    await expect(no).toHaveText(`${copy.no} 37 Coin`);
    // '24시간 ▲+20 Coin' (63 − 43): the period, then the arrow on the number; its name for a screen
    // reader is 시장가격 변화.
    await expect(badge).toBeVisible();
    await expect(badge).toContainText(`${copy.marketDelta24h} ▲+20 Coin`);
    await expect(badge).toContainText(copy.probabilityChange);
    // The third line: what the figure is and when it was set, in Korean time as this browser's
    // is, on one line with no 판정 기준 시간대 under it (owner answer 64-Q1).
    await expect(meta).toHaveText(
      `${copy.marketPriceName} · ${copy.marketLastFillAt} ${formatKst(lastFillAt)}`,
    );

    // The badge is YES's move, so it stands right after the YES figure on the YES line, and NO has
    // the line under it (owner decision 2026-10-17, 'NO를 아래 줄로'): a badge after 'NO 37 Coin' reads
    // as NO's own move, which went the other way. The name and time come last.
    const order = await reading.evaluate((root) =>
      Array.from(
        root.querySelectorAll(
          '[data-testid^="market-probability-"], [data-testid^="market-detail-"]',
        ),
      ).map((element) => element.getAttribute('data-testid')),
    );
    expect(order).toEqual([
      'market-probability-value',
      'market-probability-delta',
      'market-probability-no',
      'market-detail-price-meta',
      'market-detail-last-fill',
    ]);
    const [readingBox, yesBox, badgeBox, noBox, metaBox] = await Promise.all([
      boxOf(page, 'market-probability'),
      boxOf(page, 'market-probability-value'),
      boxOf(page, 'market-probability-delta'),
      boxOf(page, 'market-probability-no'),
      boxOf(page, 'market-detail-price-meta'),
    ]);
    // Line 1: the badge after the figure, level with it.
    expect(badgeBox.x).toBeGreaterThanOrEqual(yesBox.x + yesBox.width);
    expect(badgeBox.y).toBeLessThan(yesBox.y + yesBox.height);
    expect(badgeBox.y + badgeBox.height).toBeGreaterThan(yesBox.y);
    // Line 2: NO under both, from the reading's left edge — not after the badge.
    expect(noBox.y).toBeGreaterThanOrEqual(
      Math.max(yesBox.y + yesBox.height, badgeBox.y + badgeBox.height),
    );
    expect(Math.abs(noBox.x - readingBox.x)).toBeLessThanOrEqual(1);
    // Line 3: under NO, from the same edge, and inside the reading's box at this width.
    expect(metaBox.y).toBeGreaterThanOrEqual(noBox.y + noBox.height);
    expect(Math.abs(metaBox.x - readingBox.x)).toBeLessThanOrEqual(1);
    expect(metaBox.x + metaBox.width).toBeLessThanOrEqual(readingBox.x + readingBox.width + 0.5);
    // …and on one line here (Korean time, at either width), with its middle dot drawn: in the
    // room the name keeps, inside the line's box, ending where the time begins (owner answer
    // 64-Q2, ADR-0140 결정 2-27). Where the time starts a line of its own the dot is left of the
    // line's box, which clips it — a zone tail at 375, not this browser's zone.
    const fillBox = await boxOf(page, 'market-detail-last-fill');
    const dotBox = await meta.getByTestId('market-detail-last-fill').evaluate((fill) => {
      const dot = fill.previousElementSibling;
      if (dot === null) return null;
      const rect = dot.getBoundingClientRect();
      return { text: dot.textContent, x: rect.x, width: rect.width };
    });
    if (dotBox === null) throw new Error('the last fill has no separator before it');
    expect(dotBox.text).toBe(' · ');
    expect(dotBox.width).toBeGreaterThan(0);
    expect(dotBox.x).toBeGreaterThan(metaBox.x);
    expect(Math.abs(dotBox.x + dotBox.width - fillBox.x)).toBeLessThanOrEqual(0.5);
    expect(fillBox.x).toBeGreaterThan(metaBox.x);
    expect(metaBox.height).toBeLessThan(2 * fillBox.height);

    // A reading, not a price to press (ADR-0061 decision 1, item 2; the card's look, ADR-0062):
    // no button or link by that name, and plain text — no outline, ring, fill or pointer.
    await expect(page.getByRole('button', { name: /NO 37/ })).toHaveCount(0);
    await expect(page.getByRole('link', { name: /NO 37/ })).toHaveCount(0);
    const look = await no.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        tag: element.tagName,
        role: element.getAttribute('role'),
        border: [
          style.borderTopWidth,
          style.borderRightWidth,
          style.borderBottomWidth,
          style.borderLeftWidth,
        ],
        shadow: style.boxShadow,
        background: style.backgroundColor,
        cursor: style.cursor,
      };
    });
    expect(look).toEqual({
      tag: 'SPAN',
      role: null,
      border: ['0px', '0px', '0px', '0px'],
      shadow: 'none',
      background: 'rgba(0, 0, 0, 0)',
      cursor: 'auto',
    });

    // Past the five seconds PLAN 11.4's badge lived, it is still there and NO has not moved: the
    // 24-hour move stays while the row says so (ADR-0139).
    await page.waitForTimeout(5_500);
    await expect(badge).toBeVisible();
    await expect(no).toHaveText(`${copy.no} 37 Coin`);
    const noAfter = await boxOf(page, 'market-probability-no');
    expect(Math.abs(noAfter.x - noBox.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(noAfter.y - noBox.y)).toBeLessThanOrEqual(0.5);
  });

  test('배경은 쓴 줄을 지키는 글자이고(마크다운·HTML 없음), 열린 동안 다른 관리자가 승인한 보충의 배경을 리프레시 없이 따른다', async ({
    admin,
    page,
  }) => {
    // Two lines, and markup that a markdown or HTML renderer would turn into elements.
    const description = '첫 줄\n둘째 줄 **굵게** <b>x</b>';
    const market = await createOpenMarket(admin, { description });
    const joined = subscribed(page, market.id);
    await page.goto(`/markets/${market.slug}`);
    await joined;
    await expect(page.getByTestId('watch-button')).toBeVisible();

    // `innerText` is the text as drawn: a `pre-wrap` block keeps the line break where it was
    // written, an ordinary one folds it into a space. The markup stays characters. Read off the
    // copy this width draws (ADR-0067).
    const id = detailCopyTestId(page, 'market-background');
    const section = page.getByTestId(id);
    const text = section.getByTestId(`${id}-text`);
    const drawn = () => text.evaluate((element) => (element as HTMLElement).innerText);
    expect(await drawn()).toBe(description);
    await expect(section.locator('b, strong, em')).toHaveCount(0);

    // While the market is open its 배경 changes by a supplement another admin approves (#80,
    // ADR-0101), and the section follows the live row: the approval's `market:status` refetches
    // it (realtime-provider.tsx), with no reload. Asked for, nothing changes yet.
    await markDocument(page);
    const rewritten = '고친 배경\n새 둘째 줄';
    try {
      await requestSupplement(admin, market.id, { description: rewritten });
      expect(await drawn()).toBe(description);
      expect((await approveSupplementAsReviewer(admin, market.id)).description).toBe(rewritten);
    } finally {
      await leaveNoSupplement(admin, market.id);
    }
    await expect.poll(drawn).toBe(rewritten);
    expect(await documentSurvived(page)).toBe(true);
  });

  test('차트: 기간 라디오 · 체결 없음', async ({ admin, page }) => {
    const market = await createOpenMarket(admin);
    await page.goto(`/markets/${market.slug}`);

    const chart = page.getByTestId('probability-chart');
    // 1시간 / 1일 / 1주 / 전체 as real radios inside a named group; an open market
    // opens on 1일 (ADR-0135 C1·C4).
    const ranges = page.getByTestId('chart-range').getByRole('radio');
    await expect(ranges).toHaveCount(4);
    await expect(ranges.nth(1)).toBeChecked();
    await expect(ranges.first()).toHaveAccessibleName('1시간');
    await ranges.first().focus();
    await page.keyboard.press('Space');
    await expect(ranges.first()).toBeChecked();
    // Fills only (N02 §5): a market nobody has traded draws no line, not a flat one at the
    // opening setting — no line, no dot, no dotted hold. The named line and its keyboard readout
    // need a fill (#189).
    await expect(chart.getByTestId('probability-chart-empty')).toHaveText(copy.noFills);
    await expect(chart.getByTestId('probability-chart-line')).toHaveCount(0);
    await expect(chart.getByTestId('probability-chart-dot')).toHaveCount(0);
    await expect(chart.getByTestId('probability-chart-dotted')).toHaveCount(0);
    await expect(page.getByTestId('chart-readout')).toHaveText('');
    // The notice under the chart holds with no fill too (ADR-0135 결정 1의 3).
    await expect(page.getByTestId('market-price-notice')).toHaveText(copy.marketPriceNotice);
  });
});

/**
 * 실제 체결이 움직이는 상세 (#189 기준 7, ADR-0178; ADR-0048 결정 8, ADR-0067·ADR-0139가 #189로 넘긴
 * 것): the helper's two members trade twice on an open market a visitor has open, each a pair mint
 * (a resting NO bid and an immediate YES buy meeting it), at YES 60 and then YES 45. The line of
 * the 1일 chart connects both real fills even when they share a bucket (#451).
 */
test.describe('시장 상세 · 실제 체결', () => {
  test('거래 중 시장의 두 체결은 리프레시 없이 시장가격과 차트의 선을 바꾸고 키보드로 그 값을 읽으며, 쿠키 없는 첫 응답 HTML에도 그 선이 있다 @ac189-7 @ac189-11', async ({
    admin,
    page,
    request,
  }) => {
    const market = await createOpenMarket(admin);
    const [maker, taker] = await helperTraders(admin);
    const tradeAt = async (noBid: number): Promise<Market> => {
      const resting = await placeOrder(maker, market.id, crypto.randomUUID(), {
        outcome: 'NO',
        side: 'buy',
        timeInForce: 'gtc',
        limitPriceCoin: noBid,
        qty: 1,
      });
      expect(resting.order.status).toBe('open');
      const taken = await placeOrder(taker, market.id, crypto.randomUUID(), {
        outcome: 'YES',
        side: 'buy',
        timeInForce: 'ioc',
        limitPriceCoin: 99,
        qty: 1,
      });
      expect(taken.order.status).toBe('filled');
      return dataOf<Market>(await request.get(`/api/v1/markets/${market.id}`));
    };

    // --- the visitor, in the market's room before the first fill: 체결 없음, an empty chart.
    const joined = subscribed(page, market.id);
    await page.goto(`/markets/${market.slug}`);
    await joined;
    await markDocument(page);
    const price = page.getByTestId('market-probability-value');
    const chart = page.getByTestId('probability-chart');
    const svg = chart.getByTestId('probability-chart-svg');
    const readout = chart.getByTestId('chart-readout');
    // The plot's focusable box — the plot's parent — takes the arrow keys that move the readout
    // (ADR-0139).
    const plot = chart.getByTestId('probability-chart-plot').locator('..');
    await expect(chart.getByTestId('probability-chart-empty')).toHaveText(copy.noFills);

    // --- the first fill: the price and the chart's first point, with no reload. Its dot, and no
    // dotted hold yet: the live tick ends the open window at the fill itself (`chartLayout` reads
    // no clock), so the hold is drawn by the server's layout below, which ends at its own now.
    const first = await tradeAt(40);
    expect(first.lastPrice).toBe(60);
    await expect(price.getByText(`${copy.yes} 60 Coin`, { exact: true })).toHaveCount(1);
    await expect(chart.getByTestId('probability-chart-empty')).toHaveCount(0);
    await expect(chart.getByTestId('probability-chart-dot')).toHaveCount(1);
    await expect(svg).toHaveAttribute(
      'aria-label',
      new RegExp(`${copy.chartSummaryCurrent} 60 Coin$`),
    );
    // The keyboard's reading of it, announced (`aria-live` only for the keys).
    await plot.focus();
    await page.keyboard.press('End');
    await expect(readout).toHaveText(/수량 1계약 · 60 Coin$/);
    await expect(readout).toHaveAttribute('aria-live', 'polite');
    const ticks = chart.getByTestId('probability-chart-axis-label');
    await expect(ticks.first()).toBeVisible();
    for (const tick of await ticks.all()) {
      await expect(tick).toHaveText(/^\d+ Coin$/);
    }
    for (const label of [readout, ...(await ticks.all())]) {
      expect(
        await label.evaluate((node) => {
          const box = node.getBoundingClientRect();
          return (
            box.left >= 0 &&
            box.right <= document.documentElement.clientWidth + 0.5 &&
            node.scrollWidth <= node.clientWidth + 1
          );
        }),
      ).toBe(true);
    }

    // A second trade immediately changes the chart, including within one bucket.
    const second = await tradeAt(55);
    expect(second.lastPrice).toBe(45);
    await expect(price.getByText(`${copy.yes} 45 Coin`, { exact: true })).toHaveCount(1);
    const line = chart.getByTestId('probability-chart-line');
    await expect(line).toHaveCount(1);
    // A step from 60 down to 45: a move, then a vertical to the new level.
    await expect(line).toHaveAttribute('d', /^M[\d.]+,[\d.]+ H[\d.]+ V[\d.]+/);
    await expect(chart.getByTestId('probability-chart-dot')).toHaveCount(1);
    await expect(svg).toHaveAttribute(
      'aria-label',
      new RegExp(`${copy.chartSummaryCurrent} 45 Coin$`),
    );
    await plot.focus();
    await page.keyboard.press('Home');
    await expect(readout).toHaveText(/수량 1계약 · 60 Coin$/);
    await page.keyboard.press('End');
    await expect(readout).toHaveText(/수량 1계약 · 45 Coin$/);
    const sides = page.getByTestId('chart-side').getByRole('radio');
    await expect(sides.first()).toBeChecked();
    await sides.first().focus();
    await page.keyboard.press('ArrowRight');
    await expect(sides.nth(1)).toBeChecked();
    await expect(page.getByTestId('chart-no-complement')).toContainText('100 − YES');
    await plot.focus();
    await page.keyboard.press('End');
    await expect(readout).toHaveText(/수량 1계약 · 55 Coin$/);
    // A live point ends at its fill. The new window ends at the later DB read,
    // so only that trailing span should be shaded.
    const hour = chart.getByTestId('chart-range').getByRole('radio', { name: '1시간' });
    await hour.focus();
    await page.keyboard.press('Space');
    await expect(hour).toBeChecked();
    await expect(chart.getByTestId('probability-chart-shade')).toHaveCount(1);
    await expect(chart.getByTestId('chart-no-hold-label')).toContainText('이후 체결 없음');
    await expect(price.getByText(`${copy.yes} 45 Coin`, { exact: true })).toHaveCount(1);
    expect(await documentSurvived(page)).toBe(true);
    await expectNoExcludedText(page);

    // --- the first response with no cookie (ADR-0048 결정 8, the SVG geometry of ADR-0032): the
    // line's path is in the HTML, before any script ran — and the dotted hold from the last fill
    // to the window's end, the server's now.
    const html = await (await request.get(`/markets/${market.slug}`)).text();
    expect(html).toMatch(
      /<path d="M[\d.]+,[\d.]+ H[^"]*"[^>]*data-testid="probability-chart-line"/,
    );
    expect(html).toContain('data-testid="probability-chart-dotted"');
  });
});

/**
 * The card's contents (#61, ADR-0062): what ADR-0061 put on it and what it took off. Runs in both
 * projects, so the footer line is measured at 375px and at 1280px.
 */
test.describe('시장 카드', () => {
  test('YES·NO 두 줄과 참여자 0, 배수·거래량·추이 선은 없다', async ({ admin, page }) => {
    const market = await createOpenMarket(admin);
    // `/search?q=<tag>` holds exactly this market's card (`/?q=` until ADR-0066).
    await page.goto(`/search?q=${market.tag}`);
    const card = page.getByTestId(`market-card-${market.id}`);

    // No fill yet: both rows stay with '—' in each pill and 체결 없음 once (ADR-0048).
    await expect(card.getByTestId('market-card-probability')).toHaveText('—');
    await expect(card.getByTestId('market-card-probability-no')).toHaveText('—');
    await expect(card.getByTestId('market-card-no-fills')).toHaveText(copy.noFills);
    // No fill, so no '최근 체결 <시각>' either: its slot stays empty (#61, ADR-0135 결과 4).
    await expect(card.getByTestId('market-card-last-fill')).toHaveCount(0);

    // The participant count, and a 0 is written as 0 rather than hidden (ADR-0061 decision 1,
    // item 4), in the detail header's spelling.
    const traders = card.getByTestId('market-card-traders');
    await expect(traders).toHaveText(`${copy.marketTraders} 0`);

    // What the card no longer draws: no 거래량 and no price trend line (ADR-0061 decision 1,
    // item 4) — both were on every card, priced or not, so these two fail on the old one.
    // The payout multiple ('1.59x', O-21) is checked here too, but that line proves little: a
    // card with no fill never showed one (ADR-0048) and this market has none. The card that has
    // traded is checked in orders.spec.ts '시장 통계 (#121)' (#61), and the source scan in
    // lib/market-card.test.ts pins the removal for every card.
    await expect(card).not.toContainText(/\d\.\d{2}x/);
    await expect(card).not.toContainText(copy.marketVolume);
    await expect(card.getByTestId('market-card-volume')).toHaveCount(0);
    await expect(card.getByTestId('market-card-sparkline')).toHaveCount(0);

    // The footer is one line under the two rows and inside the tile, and the page does not
    // scroll sideways at either width.
    const [cardBox, noPill, footer] = await Promise.all([
      card.boundingBox(),
      boxIn(card, 'market-card-probability-no'),
      boxIn(card, 'market-card-traders'),
    ]);
    if (cardBox === null) throw new Error('the card has no bounding box');
    expect(footer.y).toBeGreaterThanOrEqual(noPill.y + noPill.height);
    expect(footer.x).toBeGreaterThanOrEqual(cardBox.x);
    expect(footer.x + footer.width).toBeLessThanOrEqual(cardBox.x + cardBox.width);
    expect(footer.y + footer.height).toBeLessThanOrEqual(cardBox.y + cardBox.height);
    // One line: two glyph runs share a line when their vertical extents overlap (coin.spec.ts).
    const lines = await traders.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const found: { top: number; bottom: number }[] = [];
      for (const rect of Array.from(range.getClientRects())) {
        if (rect.width === 0 || rect.height === 0) continue;
        const line = found.find((l) => rect.top < l.bottom && rect.bottom > l.top);
        if (line === undefined) found.push({ top: rect.top, bottom: rect.bottom });
      }
      return found.length;
    });
    expect(lines).toBe(1);
    const width = await page.evaluate(() => ({
      client: document.documentElement.clientWidth,
      scroll: document.documentElement.scrollWidth,
    }));
    expect(width.scroll).toBeLessThanOrEqual(width.client);
  });
});

/**
 * AC 5 is a statement about a 375px viewport, not about a project: pinning the size here runs
 * the measurement in both projects and keeps it true even if the project list changes.
 */
test.describe('시장 상세 · 375px', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test('AC 5: 스크롤 없이 가격과 하단 탭, 그 위의 YES·NO 매수 바가 보인다', async ({
    admin,
    page,
  }) => {
    // Deliberately changed by #122 (ADR-0067). AC 5 is PLAN 13 M4's "모바일 뷰포트(375px)에서 상세
    // 화면 스크롤 없이" the price and the YES/NO buttons are seen. #125 took the trade panel and its
    // fixed YES/NO bar away, so this test narrowed to the price and the bottom tabs and asserted
    // there was NO bar (`trade-bar`), the order area being an ordinary block further down saying
    // 거래 준비 중. The owner's #122 row (ADR-0061 decision 3) brings a bar back on an open market —
    // YES 매수 · NO 매수 (with their prices since #66), opening the order sheet — so the criterion
    // as PLAN wrote it holds again: the price and the two buttons are on the first screen. The bar
    // stands ON the tab bar instead of taking its place, so the tabs #125 added to this test are
    // still there too.
    const market = await createOpenMarket(admin);
    await page.goto(`/markets/${market.slug}`);

    await expect(page.getByTestId('market-probability')).toBeVisible();
    await expect(page.getByTestId('bottom-tabs')).toBeVisible();
    await expect(page.getByTestId('order-entry-bar')).toBeVisible();
    // The desktop's order column is not drawn here: the sheet is this width's order panel.
    await expect(page.getByTestId('order-area')).toBeHidden();

    const viewport = page.viewportSize();
    if (viewport === null) throw new Error('no viewport size');
    // Nothing was scrolled to get here, so a bounding box IS the position on the first screen.
    expect(await page.evaluate(() => window.scrollY)).toBe(0);

    for (const testId of ['market-probability', 'bottom-tabs', 'order-entry-bar']) {
      const box = await boxOf(page, testId);
      expect(box.y, testId).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height, testId).toBeLessThanOrEqual(viewport.height);
    }
    // The bar ends where the tabs begin (lib/nav.ts BOTTOM_TABS_HEIGHT_PX): neither covers the
    // other, and no strip of page shows between them.
    const [bar, tabs, price] = await Promise.all([
      boxOf(page, 'order-entry-bar'),
      boxOf(page, 'bottom-tabs'),
      boxOf(page, 'market-probability'),
    ]);
    expect(Math.abs(bar.y + bar.height - tabs.y)).toBeLessThanOrEqual(1);
    expect(price.y + price.height).toBeLessThanOrEqual(bar.y);
    for (const field of ['market-summary-close', 'market-summary-judgement']) {
      const time = await boxOf(page, field);
      expect(time.y + time.height, field).toBeLessThanOrEqual(bar.y);
    }
    // Edge to edge, as the tabs under it are: the bar reaches out over the page container's 24px
    // padding (`mx="-6"` against page.tsx's `px="6"`), and no further.
    const clientWidth = await page.evaluate(() => document.documentElement.clientWidth);
    expect(Math.abs(bar.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(bar.width - clientWidth)).toBeLessThanOrEqual(1);
  });

  test('매수 바는 끝까지 내려도 마지막 섹션을 가리지 않고, 상세의 끝에서 상세와 함께 올라가 푸터를 가리지 않는다', async ({
    admin,
    page,
  }) => {
    const market = await createOpenMarket(admin);
    // 관련 소식 (#82) with a long title of no space, which has to wrap anywhere rather than push
    // the page sideways (checked at the end).
    const news = await createMarketNews(admin, market.id, {
      title: '관련소식의아주긴제목'.repeat(10),
    });
    await page.goto(`/markets/${market.slug}`);
    await expect(page.getByTestId(`market-news-title-${news.id}`)).toHaveText(news.title);
    // Hydrated (the toggle has left its placeholder), so no late height change moves the end.
    await expect(page.getByTestId('watch-button')).toBeVisible();
    await expect(page.getByTestId('order-entry-bar')).toBeVisible();

    // With no suggestions the news section is last. Its bottom must clear the
    // sticky bar as the detail leaves the screen, above the footer (ADR-0067).
    await expect(page.getByTestId('market-related')).toHaveCount(0);
    await page.evaluate(() => {
      window.scrollTo(0, document.documentElement.scrollHeight);
    });
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    const [last, bar, detail, footer, tabs] = await Promise.all([
      boxOf(page, 'market-news'),
      boxOf(page, 'order-entry-bar'),
      boxOf(page, 'market-detail'),
      boxOf(page, 'site-footer'),
      boxOf(page, 'bottom-tabs'),
    ]);
    expect(last.y + last.height).toBeLessThanOrEqual(bar.y);
    // Back in its place in the flow: the bottom of the detail, so above the footer…
    expect(Math.abs(bar.y + bar.height - (detail.y + detail.height))).toBeLessThanOrEqual(1);
    expect(bar.y + bar.height).toBeLessThanOrEqual(footer.y);
    // …and so off the tab bar, with page between them (a fixed bar would end exactly on it).
    expect(bar.y + bar.height).toBeLessThan(tabs.y - 1);
    // And it never pushes the page sideways.
    const width = await page.evaluate(() => ({
      client: document.documentElement.clientWidth,
      scroll: document.documentElement.scrollWidth,
    }));
    expect(width.scroll).toBeLessThanOrEqual(width.client);
  });

  test('키보드 초점은 매수 바와 하단 탭 밑에 숨지 않는다: 그 띠에 있던 컨트롤은 초점을 받으며 바 위로 올라온다', async ({
    admin,
    page,
  }) => {
    const market = await createOpenMarket(admin);
    await page.goto(`/markets/${market.slug}`);
    await expect(page.getByTestId('watch-button')).toBeVisible();
    await expect(page.getByTestId('order-entry-bar')).toBeVisible();

    /*
     * WCAG 2.2 SC 2.4.11 (Focus Not Obscured): the page's own sticky and fixed boxes must not hide
     * the control that has the focus. A browser scrolls a newly focused control into view only
     * when it is outside the scrollport, and an overlay does not make it so — so below md a
     * control resting in the band the 매수 bar and the tab bar cover took the focus with no scroll
     * and its ring was drawn under the bar, unless the page reserves that band for focus
     * scrolling (`scroll-padding-bottom`, order-entry-bar.tsx).
     *
     * Adjusting the viewport height puts the YES order book selector, a focus stop,
     * wholly inside that band on the first screen. The height that does it is measured rather
     * than fixed, so the test holds however the question wraps.
     */
    const viewport = page.viewportSize();
    if (viewport === null) throw new Error('no viewport size');
    await expect(page.getByTestId('market-order-book-select-yes')).toBeVisible();
    const [tabs, switcher] = await Promise.all([
      boxOf(page, 'bottom-tabs'),
      boxOf(page, 'market-order-book-select-yes'),
    ]);
    const height = Math.round(switcher.y + switcher.height + tabs.height + 8);
    await page.setViewportSize({ width: viewport.width, height });
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    const covering = await boxOf(page, 'order-entry-bar');
    expect(switcher.y, 'the switch starts under the bar').toBeGreaterThanOrEqual(covering.y);
    expect(switcher.y + switcher.height, 'and ends above the bottom').toBeLessThanOrEqual(height);

    // Every focus stop of the sections, from the first one (the category trail) to the bar's own
    // YES 매수: each ends above the bar — with the 4px of its focus ring — once it has the focus.
    await page.getByTestId('market-detail-category').focus();
    const stops: string[] = [];
    for (let press = 0; press < 50; press += 1) {
      const focused = await page.evaluate(() => {
        const active = document.activeElement;
        if (!(active instanceof HTMLElement)) return null;
        // A radio's input is visually hidden; the ring is drawn on the item it sits in.
        const drawn = active.closest('label') ?? active;
        const rect = drawn.getBoundingClientRect();
        return {
          name: `${active.tagName} ${drawn.textContent ?? ''}`.trim(),
          testId: active.dataset.testid,
          inSections: active.closest('[data-testid="market-detail-sections"]') !== null,
          inBar: active.closest('[data-testid="order-entry-bar"]') !== null,
          top: rect.top,
          bottom: rect.bottom,
        };
      });
      if (focused === null || focused.inBar) break;
      if (focused.inSections) {
        stops.push(focused.testId ?? focused.name);
        const bar = await boxOf(page, 'order-entry-bar');
        expect(focused.bottom + 4, `${focused.name} clears the bar`).toBeLessThanOrEqual(bar.y);
        expect(focused.top, `${focused.name} is on screen`).toBeGreaterThanOrEqual(0);
      }
      await page.keyboard.press('Tab');
    }
    // The walk reached the contract selector that started under the bar.
    expect(stops).toContain('market-order-book-select-yes');
  });

  test('YES 매수·NO 매수는 최우선 매도호가를 붙여 같은 시트를 열고, 시트는 누른 계약을 제목에 두고 비로그인도 주문 패널을 쓰며 주문 확인에서 로그인 안내를 보인다 @ac189-4', async ({
    admin,
    page,
  }) => {
    const market = await createOpenMarket(admin);
    await page.goto(`/markets/${market.slug}`);
    // The toggle leaves its placeholder only after hydration: from here a press reaches React.
    await expect(page.getByTestId('watch-button')).toBeVisible();

    const yes = page.getByTestId('order-entry-yes');
    const no = page.getByTestId('order-entry-no');
    // Two entry points, each with its contract's best ask (ADR-0135 D2, #66): this market's book
    // is empty, so '호가 없음' — never a probability, never 100 − a bid.
    await expect(yes).toHaveText(/^YES 매수\s*(\d+\.\d{2} Coin|호가 없음)$/);
    await expect(no).toHaveText(/^NO 매수\s*(\d+\.\d{2} Coin|호가 없음)$/);
    await expect(page.getByTestId('order-entry-yes-price')).toHaveText(copy.marketBookEmpty);
    await expect(page.getByTestId('order-entry-no-price')).toHaveText(copy.marketBookEmpty);
    await expect(page.getByTestId('order-entry-bar')).not.toContainText('%');
    // Each says it opens a dialog, and that the dialog is closed.
    for (const entry of [yes, no]) {
      await expect(entry).toHaveAttribute('aria-haspopup', 'dialog');
      await expect(entry).toHaveAttribute('aria-expanded', 'false');
    }

    const sheet = page.getByRole('dialog');
    await yes.click();
    await expect(sheet).toBeVisible();
    // A dialog named after the contract pressed. This reader is signed out: the sheet still holds
    // the order panel — typing and the quote need no sign-in — and 주문 확인 asks them to sign in,
    // coming back to this market (ADR-0135 D3; order-panel.spec.ts follows the rest).
    await expect(sheet).toHaveAccessibleName('YES 매수');
    await expect(page.getByTestId('order-sheet-title')).toHaveText('YES 매수');
    await expect(sheet.getByTestId('order-panel')).toBeVisible();
    await sheet.getByTestId('order-kind-gtc').click();
    await sheet.getByTestId('order-qty').fill('1');
    await sheet.getByTestId('order-limit').fill('40');
    await expect(sheet.getByTestId('order-quote')).toBeVisible();
    await sheet.getByTestId('order-confirm-open').click();
    await expect(sheet.getByTestId('order-sign-in')).toContainText(copy.orderSignIn);
    await expect(sheet.getByTestId('order-sign-in-login')).toHaveAttribute(
      'href',
      `/login?next=${encodeURIComponent(`/markets/${market.slug}`)}`,
    );
    // A bottom sheet (N02 §4 '별도 시트'; `placement="bottom"`): once it has slid in it rests on
    // the bottom edge across the whole width, and its top is well below the top of the screen —
    // not a side drawer (the full height, part of the width) nor a top one.
    const viewport = page.viewportSize();
    if (viewport === null) throw new Error('no viewport size');
    await expect
      .poll(async () => {
        const box = await boxOf(page, 'order-sheet');
        return Math.abs(box.y + box.height - viewport.height);
      })
      .toBeLessThanOrEqual(1);
    const sheetBox = await boxOf(page, 'order-sheet');
    const clientWidth = await page.evaluate(() => document.documentElement.clientWidth);
    expect(Math.abs(sheetBox.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(sheetBox.width - clientWidth)).toBeLessThanOrEqual(1);
    expect(sheetBox.y).toBeGreaterThanOrEqual(viewport.height * 0.15);
    // The pressed entry point is the expanded one, and it names the dialog it controls.
    await expect(yes).toHaveAttribute('aria-expanded', 'true');
    await expect(no).toHaveAttribute('aria-expanded', 'false');
    const sheetId = await sheet.getAttribute('id');
    expect(sheetId).not.toBeNull();
    await expect(yes).toHaveAttribute('aria-controls', sheetId ?? '');
    // The focus moved into the sheet and stays in it: Tab and Shift+Tab never reach the bar or the
    // tabs behind the backdrop.
    const focusInSheet = () =>
      sheet.evaluate((element) => element.contains(document.activeElement));
    await expect.poll(focusInSheet).toBe(true);
    for (const key of ['Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
      await page.keyboard.press(key);
      expect(await focusInSheet(), key).toBe(true);
    }
    // Escape closes it, giving the focus back to the button.
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expect(yes).toBeFocused();
    await expect(yes).toHaveAttribute('aria-expanded', 'false');

    // The other entry point opens the same sheet on its own contract, and the Korean close button
    // closes it.
    await no.click();
    await expect(sheet).toBeVisible();
    await expect(sheet).toHaveAccessibleName('NO 매수');
    await expect(sheet.getByTestId('order-panel')).toBeVisible();
    await sheet.getByRole('button', { name: copy.close }).click();
    await expect(sheet).toBeHidden();
    await expect(page.getByTestId('order-sheet')).toHaveCount(0);
    await expect(no).toBeFocused();

    // A press that does not focus the button — Safari and iOS never focus one on a click or a
    // tap; a dispatched click is the same in Chromium — still gets the focus back to the button
    // that was pressed, not to <body> where it was.
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur();
    });
    await yes.dispatchEvent('click');
    await expect(sheet).toHaveAccessibleName('YES 매수');
    await expect.poll(focusInSheet).toBe(true);
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expect(yes).toBeFocused();
  });

  test('열린 시트는 폭이 md에 닿으면 닫히고, 다시 좁아져도 닫힌 채다', async ({ admin, page }) => {
    const market = await createOpenMarket(admin);
    await page.goto(`/markets/${market.slug}`);
    await expect(page.getByTestId('watch-button')).toBeVisible();

    const sheet = page.getByRole('dialog');
    await page.getByTestId('order-entry-no').click();
    await expect(sheet).toBeVisible();

    // A tablet turned to landscape: from md the order panel is the column beside the sections and
    // the bar is gone, so the sheet does not stay over them (ADR-0067).
    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(page.getByTestId('order-sheet')).toHaveCount(0);
    // The column draws the same panel, on the contract the sheet was opened on (one state).
    const column = page.getByTestId('order-area');
    await expect(column.getByTestId('order-panel')).toBeVisible();
    await expect(column.getByTestId('order-contract-no')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('order-entry-bar')).toBeHidden();

    // Turned back, nothing reopens it: the bar is there and the sheet waits for a press.
    await page.setViewportSize({ width: 375, height: 812 });
    await expect(page.getByTestId('order-entry-bar')).toBeVisible();
    await expect(page.getByTestId('order-sheet')).toHaveCount(0);
  });

  test('요약과 차트 아래에 호가와 거래 내역을 함께 표시하고 상세 정보는 그 아래에 둔다 (#458)', async ({
    admin,
    page,
  }) => {
    const market = await createOpenMarket(admin, { description: '배경 문단' });
    await page.goto(`/markets/${market.slug}`);
    await expect(page.getByTestId('watch-button')).toBeVisible();

    await expectVisitorLayout(page, market.title);
    const book = page.getByTestId('market-order-book');
    const fills = page.getByTestId('market-fills');
    // Exact: Playwright matches a name as a substring, and '호가창' would pass for '호가'.
    await expect(book).toBeVisible();
    await expect(book.getByRole('heading', { level: 2 })).toHaveText(copy.marketOrderBook);
    // Only the selected contract contributes levels. On mobile toggling
    // contracts inside the book does not open the order-entry sheet.
    for (const side of ['yes', 'no'] as const) {
      const select = book.getByTestId('market-order-book-select-' + side);
      if (side === 'no') await select.click();
      await expect(select).toHaveAttribute('aria-pressed', 'true');
      await expect(book.getByRole('heading', { level: 3 })).toHaveText([
        side === 'yes' ? copy.yes : copy.no,
      ]);
      await expect(
        book.getByTestId('market-order-book-' + (side === 'yes' ? 'no' : 'yes')),
      ).toHaveCount(0);
      for (const levels of ['asks', 'bids']) {
        await expect(book.getByTestId(`market-order-book-${side}-${levels}-empty`)).toHaveText(
          copy.marketBookEmpty,
        );
      }
    }
    await expect(page.getByTestId('order-sheet')).toBeHidden();
    await expect(book.getByTestId('market-order-book-reason')).toHaveCount(0);
    await expect(fills).toBeVisible();
    await expect(book).toBeVisible();
    // A visitor's 거래 내역 is 최근 체결 alone: no 내 거래, and no second sign-in prompt in its place.
    const history = page.getByTestId('market-activity-history');
    await expect(history.getByTestId('market-my-trades')).toHaveCount(0);
    await expect(history.getByRole('link', { name: copy.login })).toHaveCount(0);
  });
});

/**
 * The order of elements on the page, as drawn and as read: each one is drawn (it has a box — the
 * copy of a section that this width hides has none, so it cannot stand in for the drawn one),
 * starts below the one before it, and comes after it in the document, which is the order a screen
 * reader reads and the keyboard walks (WCAG 1.3.2). A CSS `order` that lifts a section on screen
 * only passes the first two and fails the third: that is what the detail had below md before
 * ADR-0067 drew each width's 배경, 규칙 and 공개 판정 기록 from a copy of its own.
 */
async function expectInOrder(page: Page, testIds: readonly string[]): Promise<void> {
  const found = await page.evaluate(
    (ids) => {
      const elements = ids.map((id) => document.querySelector(`[data-testid="${id}"]`));
      return elements.map((element, index) => {
        if (element === null) return null;
        const rect = element.getBoundingClientRect();
        const previous = index === 0 ? null : elements[index - 1];
        return {
          top: rect.top + window.scrollY,
          drawn: rect.width > 0 || rect.height > 0,
          // FOLLOWING: after the one before it in tree order.
          read:
            previous == null ||
            (previous.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
        };
      });
    },
    [...testIds],
  );
  found.forEach((item, index) => {
    const id = testIds[index] ?? '';
    expect(item, `${id} is on the page`).not.toBeNull();
    expect(item?.drawn, `${id} is drawn`).toBe(true);
  });
  for (let i = 1; i < testIds.length; i += 1) {
    const label = `${testIds[i] ?? ''} after ${testIds[i - 1] ?? ''}`;
    expect(found[i]!.top, `${label}: below it`).toBeGreaterThan(found[i - 1]!.top);
    expect(found[i]!.read, `${label}: in the document`).toBe(true);
  }
}

// Only headings from the selected panel enter the accessibility tree.
async function expectReadingOrder(page: Page, headings: readonly string[]): Promise<void> {
  await expect(
    page.getByTestId('market-detail-sections').getByRole('heading', { level: 2 }),
  ).toHaveText([...headings]);
}

/**
 * Inside 요약, at either width (ADR-0067 decision 2, owner decision 2026-10-17 from the screenshots):
 * the first row — the category trail first, 관심 등록 at its end — then the question under it, then
 * the price with its '시장가격' line (#64, ADR-0139), then 거래량. Before #122 the question was above
 * the first row.
 */
async function expectSummaryOrder(page: Page): Promise<void> {
  await expectInOrder(page, [
    'market-detail-category',
    'market-detail-question',
    'market-probability',
    'market-detail-price-meta',
    'market-detail-volume',
  ]);
  await expectInOrder(page, ['watch-button', 'market-detail-question']);
  await expectInOrder(page, ['market-share', 'market-detail-question']);
  await expect(page.getByTestId('market-summary-close')).toContainText(copy.marketTradingClose);
  await expect(page.getByTestId('market-summary-judgement')).toContainText(copy.marketJudgementAt);
  const payout = page.getByTestId('market-core-rules-payout');
  await expect(payout).toBeVisible();
  await expect(payout).toContainText(copy.marketPayoutCriteria);
  for (const [outcome, label, amount] of [
    ['correct', copy.marketCorrectContract, '100 Coin'],
    ['incorrect', copy.marketIncorrectContract, '0 Coin'],
    ['void', copy.marketVoidContract, '50 Coin'],
  ] as const) {
    await expect(page.getByTestId(`market-core-rules-payout-${outcome}`)).toHaveText(
      label + amount,
    );
  }
}

async function expectVisitorLayout(page: Page, title: string) {
  await expectInOrder(page, [
    'market-summary',
    'market-core-rules',
    'probability-chart',
    'market-order-book',
    'market-fills',
    'market-personal-signed-out',
    'market-detail-tabs',
    'market-background',
    'market-rules',
    'market-rule-versions',
    'market-news',
  ]);
  await expectSummaryOrder(page);
  await expectReadingOrder(page, [
    title,
    copy.marketCoreRules,
    copy.marketOrderBook,
    copy.marketRecentFills,
    copy.marketBackground,
    copy.rulesSectionTitle,
    copy.ruleVersionsTitle,
    copy.marketNewsHeading,
  ]);
  await expect(
    page.getByTestId('market-detail-panel-rules').getByTestId('market-news'),
  ).toBeVisible();
  await expect(page.getByTestId('market-judging-record')).toBeHidden();
  await expect(page.getByTestId('market-discussion')).toBeHidden();
}

test('지급·정산은 방문자에게 한 계약 기준을, 보유자에게 매도 대기분을 포함한 총액을 보여 준다 (#459)', async ({
  admin,
  page,
}) => {
  const market = await createOpenMarket(admin);
  const path = `/markets/${market.slug}#payout`;
  await page.goto(path);
  const tab = page.getByTestId('market-payout');
  const field = (name: string) => tab.getByTestId(`market-payout-${name}`);
  await expect(tab).toBeVisible();
  await expect(tab.getByRole('heading', { name: copy.marketPayoutCriteria })).toBeVisible();
  for (const row of ['yes', 'no', 'void']) await expect(field(row)).toBeVisible();
  await expect(field('void-note')).toContainText('환불');
  await expect(field('void-example')).toBeVisible();
  await expect(field('guidance')).toContainText('로그인');
  await expect(field('examples')).toHaveCount(0);
  await expectNoSideScroll(page);

  await signUp(page, freshEmail());
  await page.goto(path);
  await expect(field('guidance')).toBeVisible();
  await expect(field('examples')).toHaveCount(0);
  const [maker] = await helperTraders(admin);
  const trade = async (
    context: typeof maker,
    side: 'buy' | 'sell',
    outcome: 'YES' | 'NO',
    qty: number,
    limitPriceCoin: number,
    timeInForce: 'gtc' | 'ioc',
  ) =>
    (
      await placeOrder(context, market.id, crypto.randomUUID(), {
        side,
        outcome,
        qty,
        limitPriceCoin,
        timeInForce,
      })
    ).order.status;
  expect(await trade(maker, 'buy', 'NO', 10, 40, 'gtc')).toBe('open');
  expect(await trade(page.request, 'buy', 'YES', 10, 60, 'ioc')).toBe('filled');
  expect(await trade(page.request, 'sell', 'YES', 6, 70, 'gtc')).toBe('open');
  await page.reload();
  await selectDetailTab(page, 'payout');
  await expect(field('example-yes')).toContainText('YES면 1,000 Coin');
  await expect(field('example-no')).toContainText('0 Coin');
  await expect(field('example-void')).toContainText('500 Coin');
  await expect(field('examples')).not.toContainText('손익');
  await expectNoSideScroll(page);
});

for (const readElsewhere of [false, true]) {
  test(`체결 목록이 늦게 도착해도 ${readElsewhere ? '독자가 옮긴 위치를 유지한다' : '판정 기록의 위치를 유지한다'} (#458)`, async ({
    admin,
    page,
  }) => {
    const market = await createOpenMarket(admin);
    const release = Promise.withResolvers<void>();
    // Only this browser sees the delayed public fills. Turn off native
    // scroll anchoring so the page must account for the change in height.
    const data: Fill[] = Array.from({ length: 20 }, (_, i) => ({
      id: String(20 - i),
      outcome: 'YES',
      qty: 1,
      priceCoin: 50,
      yesPriceCoin: 50,
      amountCoin: '50',
      createdAt: '2026-09-07T00:00:00.000Z',
    }));
    await page.route(`**/api/v1/markets/${market.id}/fills`, async (route) => {
      await release.promise;
      return route.fulfill({ json: { data } });
    });
    const anchor = readElsewhere ? 'discussion' : 'judging-record';
    const target = page.getByTestId(
      readElsewhere ? 'market-detail-tab-discussion' : 'market-judging-record',
    );
    try {
      await page.goto(`/markets/${market.slug}#${anchor}`);
      await page.addStyleTag({ content: '* { overflow-anchor: none !important; }' });
      await expect(target).toBeFocused();
      await expect(target).toBeInViewport();
      if (readElsewhere) {
        // One PageUp can leave part of the tab in view. Move to a known
        // position without changing the selected tab (as Home would).
        expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
        await expect
          .poll(
            async () => {
              await page.keyboard.press('PageUp');
              return page.evaluate(() => window.scrollY);
            },
            { intervals: [250, 350] },
          )
          .toBe(0);
        await expect(target).toBeFocused();
        await expect(target).toHaveAttribute('aria-selected', 'true');
        await expect(target).not.toBeInViewport();
      }
    } finally {
      release.resolve();
    }
    await expect(page.getByTestId('market-fill-1')).toBeVisible();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    if (readElsewhere) {
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      await expect(target).not.toBeInViewport();
    } else await expect(target.getByRole('heading', { level: 2 })).toBeInViewport();
  });
}

test('상세 탭을 키보드로 이동해도 차트와 호가를 유지한다 (#458)', async ({ admin, page }) => {
  const market = await createOpenMarket(admin, { description: '근거를 확인합니다.' });
  await page.goto(`/markets/${market.slug}`);
  const tabs = page.getByRole('tablist', { name: copy.marketDetailTabs });
  const names = ['rules', 'payout', 'timeline', 'discussion'];
  const trigger = (name: string) => tabs.getByTestId('market-detail-tab-' + name);
  const select = async (name: string) => {
    await expect(trigger(name)).toHaveAttribute('aria-selected', 'true');
    await expect(trigger(name)).toBeFocused();
    for (const item of names)
      await expect(page.getByTestId('market-detail-panel-' + item)).toBeVisible({
        visible: item === name,
      });
    await expect(page.getByTestId('market-order-book')).toBeVisible();
    await expect(page.getByTestId('probability-chart')).toBeVisible();
    await expectNoSideScroll(page);
  };
  await expect(tabs.getByRole('tab')).toHaveCount(4);
  await expect(page.getByTestId('watch-button')).toBeVisible();
  await trigger('rules').focus();
  await select('rules');
  await page.keyboard.press('ArrowRight');
  await select('payout');
  await page.keyboard.press('ArrowRight');
  await select('timeline');
  await expect(
    page.getByTestId('market-judging-record').getByRole('heading', { level: 2 }),
  ).toHaveText(copy.marketJudgingRecord);
  await page.keyboard.press('End');
  await select('discussion');
  await expect(page.getByTestId('market-discussion')).toBeVisible();
  await page.keyboard.press('Home');
  await select('rules');
  await expect(page.getByTestId('market-news')).toBeVisible();
});

test.describe('시장 상세 · 1280px', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('데스크톱 차트·호가 옆에 주문 패널이 있고 상세 정보가 그 아래에 있다 (#458)', async ({
    admin,
    page,
  }) => {
    const market = await createOpenMarket(admin, { description: '배경 문단' });
    await page.goto(`/markets/${market.slug}`);
    await expect(page.getByTestId('watch-button')).toBeVisible();

    await expectVisitorLayout(page, market.title);
    await expect(
      page.getByTestId('market-order-book').getByRole('heading', { level: 2 }),
    ).toHaveText(copy.marketOrderBook);
    await expect(page.getByTestId('order-entry-bar')).toBeHidden();
    await expect(page.getByTestId('market-order-book')).toBeVisible();
    await expect(page.getByTestId('market-fills')).toBeVisible();
    await expect(page.getByTestId('order-area').getByTestId('order-panel')).toBeVisible();
    const [sections, summary, panel] = await Promise.all([
      boxOf(page, 'market-detail-sections'),
      boxOf(page, 'market-summary'),
      boxOf(page, 'order-area'),
    ]);
    // Side by side: the panel starts right of the sections and level with their top.
    expect(panel.x).toBeGreaterThanOrEqual(sections.x + sections.width);
    expect(panel.y).toBeLessThan(summary.y + summary.height);
    // In the home's and the header's container (1320px wide, 24px padding — page.tsx), so at this
    // width the two columns run from the header's left content edge to its right one rather than
    // sitting in a narrower centred box.
    const clientWidth = await page.evaluate(() => document.documentElement.clientWidth);
    expect(Math.abs(sections.x - 24)).toBeLessThanOrEqual(1);
    expect(Math.abs(panel.x + panel.width - (clientWidth - 24))).toBeLessThanOrEqual(1);

    // Scrolled down to the chart and the 호가, the panel is still beside them (sticky).
    await page.getByTestId('market-order-book').scrollIntoViewIfNeeded();
    const [book, panelThen] = await Promise.all([
      boxOf(page, 'market-order-book'),
      boxOf(page, 'order-area'),
    ]);
    const viewport = page.viewportSize();
    if (viewport === null) throw new Error('no viewport size');
    expect(panelThen.y).toBeGreaterThanOrEqual(0);
    expect(panelThen.y + panelThen.height).toBeLessThanOrEqual(viewport.height);
    expect(panelThen.x).toBeGreaterThanOrEqual(book.x + book.width);

    // The desktop panel and order book share a single selection (#452).
    const bookCard = page.getByTestId('market-order-book');
    await expect(bookCard.getByRole('heading', { level: 3 })).toHaveText([copy.yes]);
    await expect(bookCard.getByTestId('market-order-book-no')).toHaveCount(0);
    await page.getByTestId('order-area').getByTestId('order-contract-no').click();
    await expect(bookCard.getByRole('heading', { level: 3 })).toHaveText([copy.no]);
    await expect(bookCard.getByTestId('market-order-book-yes')).toHaveCount(0);
    await bookCard.getByTestId('market-order-book-select-yes').click();
    await expect(page.getByTestId('order-area').getByTestId('order-contract-yes')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });
});

/**
 * Who sees what (#122): the order area only on an open market (ADR-0048), and the personal areas —
 * 내 포지션, 내 거래, 내 대기 주문 — only for a signed-in reader (ADR-0061 decision 1, item 18), with
 * one sign-in prompt in their place for a signed-out visitor (owner decision 2026-10-17). Both
 * projects.
 */
test.describe('시장 상세 · 상태와 로그인', () => {
  test('열린 시장이 아니면 매수 진입점도 시트도 주문 영역도 없고, 상태 안내가 설명한다 @ac189-7', async ({
    admin,
    page,
  }) => {
    const market = await createOpenMarket(admin);
    await closeMarket(admin, market.id);
    await page.goto(`/markets/${market.slug}`);
    await expect(page.getByTestId('watch-button')).toBeVisible();

    await expect(page.getByTestId('market-status-notice')).toContainText(copy.marketClosedNotice);
    // A warning, drawn yellow as every 주의 안내 is (owner decision 2026-10-18, third round).
    await expectYellowWarning(page.getByTestId('market-status-notice'));
    await expect(page.getByTestId('order-entry-bar')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'YES 매수' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'NO 매수' })).toHaveCount(0);
    await expect(page.getByTestId('order-area')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // 호가창 (#122, ADR-0138): the book's reason, 마감, in one line in place of the contracts — the
    // reject reason's name, not the badge's label (ADR-0135 B3).
    const book = page.getByTestId('market-order-book');
    await expect(book.getByTestId('market-order-book-reason')).toHaveText(
      copy.marketBookReasonClosed,
    );
    await expect(book.getByRole('heading', { level: 3 })).toHaveCount(0);
    await expect(book.getByRole('heading', { level: 2 })).toHaveText(copy.marketOrderBook);
    // The rest of the frame is the same for every public status (공개 판정 기록: this width's copy).
    for (const slot of [
      'market-order-book',
      detailCopyTestId(page, 'market-judging-record'),
      'market-discussion',
      'market-news',
    ]) {
      await expect(page.getByTestId(slot), slot).toHaveCount(1);
    }
    await expect(page.getByTestId('market-related')).toHaveCount(0);
    // The price place after the close (#64, ADR-0135 C5·C4): the last price and its fill's time
    // stay, with no 24시간 badge; the chart opens on 전체 and ends at the end of trading — the
    // helper's one fill a dot and a dotted hold, no solid line — and the notice is under it.
    await expect(page.getByTestId('market-probability-value')).not.toHaveText(copy.noFills);
    await expect(page.getByTestId('market-detail-last-fill')).toContainText(copy.marketLastFillAt);
    await expect(page.getByTestId('market-probability-delta')).toHaveCount(0);
    await expect(
      page.getByTestId('chart-range').getByRole('radio', { name: copy.chartRangeAll }),
    ).toBeChecked();
    const chart = page.getByTestId('probability-chart');
    await expect(chart.getByTestId('probability-chart-line')).toHaveCount(0);
    await expect(chart.getByTestId('probability-chart-dot')).toHaveCount(1);
    await expect(chart.getByTestId('probability-chart-dotted')).toHaveCount(1);
    // The summary ends on '마지막' once trading has ended (ADR-0139); the value is not asserted.
    await expect(chart.getByTestId('probability-chart-svg')).toHaveAttribute(
      'aria-label',
      new RegExp(`${copy.chartSummaryLast} \\d+ Coin$`),
    );
    // The dot and the hold clear of the y-axis values (ADR-0139): the one fill sits at the
    // window's right edge, at the level of the middle value — the price itself — so a value drawn
    // over the plot would cover both. The plot ends before every value starts, and the dot's
    // centre is on the plot.
    const plot = await boxIn(chart, 'probability-chart-svg');
    const dot = await boxIn(chart, 'probability-chart-dot');
    const values = chart.getByTestId('probability-chart-axis-label');
    expect(await values.count()).toBeGreaterThan(0);
    for (const value of await values.all()) {
      const box = await value.boundingBox();
      if (box === null) throw new Error('an axis value has no bounding box');
      expect(plot.x + plot.width).toBeLessThanOrEqual(box.x + 0.5);
      expect(dot.x + dot.width).toBeLessThanOrEqual(box.x + 0.5);
    }
    expect(dot.x + dot.width / 2).toBeGreaterThanOrEqual(plot.x - 0.5);
    expect(dot.x + dot.width / 2).toBeLessThanOrEqual(plot.x + plot.width + 0.5);
    expect(dot.y + dot.height / 2).toBeGreaterThanOrEqual(plot.y - 0.5);
    expect(dot.y + dot.height / 2).toBeLessThanOrEqual(plot.y + plot.height + 0.5);
    await expect(page.getByTestId('market-price-notice')).toHaveText(copy.marketPriceNotice);
  });

  test('로그인하지 않으면 개인 영역 대신 그 자리에 로그인 안내 하나가 있고, 로그인하면 내 포지션과 준비 중인 두 자리가 보인다', async ({
    admin,
    page,
  }) => {
    const market = await createOpenMarket(admin);

    await page.goto(`/markets/${market.slug}`);
    await expect(page.getByTestId('watch-button')).toBeVisible();
    // The session is known (the toggle is drawn), and it is nobody's: no personal area at all
    // (ADR-0061 decision 1, item 18; #122's '내 포지션·대기 주문 영역은 로그인한 본인에게만')…
    await expect(page.getByTestId('market-my-position')).toHaveCount(0);
    await expect(page.getByTestId('market-my-trades')).toHaveCount(0);
    await expect(page.getByTestId('market-my-open-orders')).toHaveCount(0);
    await expect(page.getByText(copy.marketMyPosition, { exact: true })).toHaveCount(0);
    // …and ONE sign-in prompt where 내 포지션 · 내 대기 주문 would stand, which says what signing in
    // shows and comes back to this market (owner decision 2026-10-17, '로그인 안내 하나').
    const prompt = page.getByTestId('market-personal-signed-out');
    await expect(prompt).toBeVisible();
    await expect(prompt).toContainText(copy.marketPersonalSignedOut);
    await expect(prompt.getByRole('link', { name: copy.login })).toHaveAttribute(
      'href',
      `/login?next=${encodeURIComponent(`/markets/${market.slug}`)}`,
    );
    await expectInOrder(page, ['market-fills', 'market-personal-signed-out', 'market-detail-tabs']);
    // The only 로그인 in the detail, 거래 내역 included: 내 거래 gets no prompt of its own.
    const detail = page.getByTestId('market-detail');
    await expect(page.getByTestId('market-fills')).toBeVisible();
    await expect(detail.getByRole('link', { name: copy.login })).toHaveCount(1);
    await expect(page.getByText(copy.marketPersonalSignedOut)).toHaveCount(1);
    // No market opens without a 배경 since #23 (an open item), so a detail with no 배경 section —
    // a market opened before #23 — is no longer one a spec can make: `backgroundText`'s null
    // (lib/market-detail.test.ts) is what keeps that section out.

    // The seed admin, whose phone the `admin` fixture verified (helpers.ts).
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto(`/markets/${market.slug}`);
    await expect(page.getByTestId('watch-button')).toBeVisible();
    const position = page.getByTestId('market-my-position');
    await expect(position).toBeVisible();
    await expect(position).toContainText(copy.marketMyPosition);
    // A member's detail has the areas and not the prompt.
    await expect(page.getByTestId('market-personal-signed-out')).toHaveCount(0);
    // 내 포지션 keeps its place after 판정 기록 at both widths (ADR-0067 decision 2).
    await expectInOrder(page, ['market-fills', 'market-my-position']);
    const openOrders = page.getByTestId('market-my-open-orders');
    await expect(openOrders).toBeVisible();
    await expect(openOrders).toContainText(copy.marketMyOpenOrders);
    // No longer 준비 중 (#123, ADR-0141): this account's live orders here — none.
    await expect(openOrders.getByTestId('market-my-open-orders-empty')).toHaveText(
      copy.marketMyOpenOrdersEmpty,
    );
    await expect(openOrders).not.toContainText(copy.comingSoon);
    // 내 대기 주문 is under 내 포지션 (N02 §4 '내 포지션·대기 주문') and before 토론, at both widths.
    await expectInOrder(page, [
      'market-my-position',
      'market-my-open-orders',
      'market-detail-tabs',
    ]);
    // 내 거래 is in 거래 내역: beside 최근 체결 from md up, behind the switch below md.
    const myTrades = page.getByTestId('market-activity-history').getByTestId('market-my-trades');
    await expect(myTrades).toBeVisible();
    await expect(myTrades).toContainText(copy.marketMyTrades);
    await expect(myTrades.getByTestId('market-my-trades-empty')).toHaveText(
      copy.marketMyTradesEmpty,
    );
    await expect(myTrades).not.toContainText(copy.comingSoon);
    // …after 최근 체결 in it, and the two personal slots in the order the owner approved (ADR-0067).
    await expectInOrder(page, [
      'market-fills',
      'market-my-trades',
      'market-my-position',
      'market-my-open-orders',
      'market-detail-tabs',
    ]);
  });
});
