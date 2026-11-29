import { type APIRequestContext, type APIResponse, type Page } from '@playwright/test';
import type { WatchState } from '@buddha/shared';
import { copy } from '../src/copy';
import {
  type ReleaseSettingAdmins,
  changeReleaseSettingAs,
  createOpenMarket,
  createScheduledMarket,
  documentSurvived,
  expect,
  expectNoSideScroll,
  freshEmail,
  markDocument,
  meOf,
  notificationRow,
  pauseMarket,
  seedAdminContexts,
  signUp,
  test,
  toastsOf,
  watchThroughApi,
} from './helpers';
import { notificationFixture } from './notification-fixture';

/**
 * 관심 시장 가격 변동 알림 (#146, ADR-0183; owner answers 146-2, 146-5, 146-8, 146-9, 146-12,
 * 146-16) on the screens: the switch under 관심 등록 on the market detail and under each MY 관심 시장
 * card (the tab and the /my preview), off on every new watch, drawn only for a watcher of a market
 * before its close, with the rule line in force under it — or '준비 중' in its place while the two
 * release settings are not both '승인됨' — and the alert's row in MY › 알림.
 *
 * The spec owns the two settings for its own run (ADR-0183 I-20): `beforeAll` has the two seed
 * admins put both to '승인됨' with the spec's values (1%p, 1시간 — the smallest each takes, never a
 * launch value: 146-13 leaves those to a later ADR), and `afterAll` has one admin step each down to
 * 시험값 with the same value (one admin, `status_only`), so no '승인됨' outlives the run in an e2e
 * or development database (docs/SETTINGS.md '상태'). Every expected rule line is built from these
 * constants. The global setup enters neither.
 *
 * The producer chain (a fill changing the price → an alert) is not driven here: it needs a fill 24
 * hours older than one the run makes, and a back-dated fill would leave the shared database's
 * market with a price, chart and statistics that disagree with its fills. The db, api and worker
 * integration tests prove it; the alert's row here comes from the notification fixture's
 * `priceAlert` (`createTestPriceAlert`, the product's definition through the real write path).
 */

const THRESHOLD_KEY = 'price_alert.threshold_pp';
const INTERVAL_KEY = 'price_alert.interval_hours';
const PRICE_ALERT_KEYS = [THRESHOLD_KEY, INTERVAL_KEY] as const;

/** The spec's values: 1%p and 1시간, the bottom of each setting's range — synthetic, not a launch value. */
const E2E_VALUES: Readonly<Record<(typeof PRICE_ALERT_KEYS)[number], number>> = {
  [THRESHOLD_KEY]: 1,
  [INTERVAL_KEY]: 1,
};

/** The rule those values make, as the member's answers carry it (`WatchState.priceAlertRule`). */
const E2E_RULE = {
  thresholdPp: E2E_VALUES[THRESHOLD_KEY],
  intervalHours: E2E_VALUES[INTERVAL_KEY],
};

/** The rule line those values make (146-9), filled as the switch fills it. */
const RULE_LINE = copy.priceAlertRule
  .replace('{threshold}', String(E2E_VALUES[THRESHOLD_KEY]))
  .replace('{interval}', String(E2E_VALUES[INTERVAL_KEY]));

/** The change record's reasons (1..500 characters). */
const REQUEST_REASON = 'e2e: price-alerts.spec의 가격 변동 알림 값';
const APPROVAL_REASON =
  'e2e: price-alerts.spec가 제 시험 동안 넣는 가격 변동 알림 값(끝에서 시험값으로 내린다)';
const STEP_DOWN_REASON = 'e2e: price-alerts.spec가 끝나며 시험값으로 내린다';

/** How far ahead of its making the close-time test's market closes: room to open it and look. */
const CLOSE_IN_MS = 40_000;

/** Both keys '승인됨' with the spec's values: two admins each (ADR-0175 rule 2). */
async function approveRule(admins: ReleaseSettingAdmins): Promise<void> {
  for (const key of PRICE_ALERT_KEYS) {
    await changeReleaseSettingAs(
      admins,
      key,
      { status: 'approved', value: E2E_VALUES[key], reason: REQUEST_REASON },
      APPROVAL_REASON,
    );
  }
}

/** `key` stepped down from '승인됨' to 시험값 with the same value: one admin, at once (331-5). */
async function stepDown(
  admins: ReleaseSettingAdmins,
  key: (typeof PRICE_ALERT_KEYS)[number],
): Promise<void> {
  await changeReleaseSettingAs(admins, key, {
    status: 'test',
    value: E2E_VALUES[key],
    reason: STEP_DOWN_REASON,
  });
}

const priceAlertPath = (marketId: string) => `/api/v1/me/watchlist/${marketId}/price-alert`;

/** `PUT /me/watchlist/:id/price-alert` as `context`'s member, naming its own account. */
async function sendPriceAlert(
  context: APIRequestContext,
  marketId: string,
  enabled: boolean,
): Promise<APIResponse> {
  const me = await meOf(context);
  return context.put(priceAlertPath(marketId), { data: { enabled, expectedAccountId: me.id } });
}

/** The member's watch state of one market (`GET /me/watchlist/:id`). */
async function watchStateOf(context: APIRequestContext, marketId: string): Promise<WatchState> {
  const response = await context.get(`/api/v1/me/watchlist/${marketId}`);
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { data: WatchState }).data;
}

/** The detail's switch (its root, which a press clicks) and its checkbox. */
const detailSwitch = (page: Page) => page.getByTestId('price-alert-switch');
const detailBox = (page: Page) => detailSwitch(page).getByRole('checkbox');

/** MY's switch of one market and its checkbox, named by the market (I-17). */
const cardSwitch = (page: Page, marketId: string) =>
  page.getByTestId(`price-alert-switch-${marketId}`);
const cardBox = (page: Page, marketId: string) => cardSwitch(page, marketId).getByRole('checkbox');

/** Whether `response` is the switch's write. */
const isSwitchWrite = (response: { request(): { method(): string }; url(): string }) =>
  response.request().method() === 'PUT' &&
  new URL(response.url()).pathname.endsWith('/price-alert');

async function openDetail(page: Page, slug: string): Promise<void> {
  await page.goto(`/markets/${slug}`);
  await expect(page.getByTestId('market-detail')).toBeVisible();
}

/** Presses the root (its label) and waits for the write's answer. */
async function pressAndWait(page: Page, root: ReturnType<typeof detailSwitch>): Promise<number> {
  const answered = page.waitForResponse(isSwitchWrite);
  await root.click();
  return (await answered).status();
}

test.describe('관심 시장 가격 변동 알림 (#146)', () => {
  // One group in one worker, in order: the spec's two settings are approved before its first test
  // and stepped down after its last (I-20), whatever `fullyParallel` does elsewhere.
  test.describe.configure({ mode: 'default' });

  test.beforeAll(async ({ playwright }, testInfo) => {
    const admins = await seedAdminContexts(playwright.request, testInfo.project.use.baseURL);
    try {
      await approveRule(admins);
    } finally {
      await admins.dispose();
    }
  });

  test.afterAll(async ({ playwright }, testInfo) => {
    const admins = await seedAdminContexts(playwright.request, testInfo.project.use.baseURL);
    try {
      for (const key of PRICE_ALERT_KEYS) await stepDown(admins, key);
    } finally {
      await admins.dispose();
    }
  });

  test('방문자와 관심 등록하지 않은 회원에게는 스위치가 없고, 관심 등록하면 관심 등록 아래에 꺼진 스위치와 승인된 값의 규칙 줄이 보이며, 켜면 토스트 없이 켜지고 새로 고쳐도 켜져 있다', async ({
    page,
    request,
    admin,
  }) => {
    const market = await createOpenMarket(admin);

    // --- The detail's HTML is the same for everybody: no switch, no 준비 중 line (146-8).
    const visitorHtml = await (await request.get(`/markets/${market.slug}`)).text();
    expect(visitorHtml).not.toContain('data-testid="price-alert-');

    // --- A visitor: the watch button's login press, no switch.
    await openDetail(page, market.slug);
    await expect(page.getByTestId('watch-button')).toHaveAttribute('aria-pressed', 'false');
    await expect(detailSwitch(page)).toHaveCount(0);
    await expect(page.getByTestId('price-alert-preparing')).toHaveCount(0);

    // --- A member who does not watch it: no switch either.
    await signUp(page, freshEmail());
    await openDetail(page, market.slug);
    await expect(page.getByTestId('watch-button')).toHaveAttribute('aria-pressed', 'false');
    await expect(detailSwitch(page)).toHaveCount(0);
    expect(await watchStateOf(page.request, market.id)).toEqual({
      watched: false,
      priceAlert: false,
      priceAlertRule: E2E_RULE,
    });

    // --- 관심 등록: the switch appears under it, off (146-2), named and described by the rule.
    await page.getByTestId('watch-button').click();
    await expect(page.getByTestId('watch-button')).toHaveAttribute('aria-pressed', 'true');
    await expect(detailSwitch(page)).toBeVisible();
    await expect(detailBox(page)).not.toBeChecked();
    await expect(detailSwitch(page)).toHaveText(copy.priceAlertToggle);
    await expect(page.getByTestId('price-alert-rule')).toHaveText(RULE_LINE);
    await expect(detailBox(page)).toHaveAccessibleName(copy.priceAlertToggle);
    await expect(detailBox(page)).toHaveAccessibleDescription(RULE_LINE);
    // Under 관심 등록 (146-12 '관심 버튼 가까이'), above the question.
    const watchBox = await page.getByTestId('watch-button').boundingBox();
    const switchBox = await detailSwitch(page).boundingBox();
    expect(switchBox?.y ?? 0).toBeGreaterThan(watchBox?.y ?? Infinity);

    // --- On: saved, no toast (I-14), and after a reload still on — the server's word.
    expect(await pressAndWait(page, detailSwitch(page))).toBe(200);
    await expect(detailBox(page)).toBeChecked();
    await expect(toastsOf(page)).toHaveCount(0);
    await page.reload();
    await expect(detailBox(page)).toBeChecked();
    expect(await watchStateOf(page.request, market.id)).toMatchObject({
      watched: true,
      priceAlert: true,
    });
    // Still nothing of it in the HTML, the member's included.
    expect(await (await page.request.get(`/markets/${market.slug}`)).text()).not.toContain(
      'data-testid="price-alert-',
    );
  });

  test('MY 관심 시장 탭과 /my 요약의 카드 아래에도 켜져 보이고, MY에서 끄면 상세에서도 꺼져 있으며, 관심 해제하면 사라지고 다시 등록하면 꺼진 채다', async ({
    page,
    admin,
  }) => {
    await signUp(page, freshEmail());
    const market = await createOpenMarket(admin);
    await watchThroughApi(page, market.id);
    expect((await sendPriceAlert(page.request, market.id, true)).status()).toBe(200);

    // --- The tab: under the card, outside its link, named by the market (I-17).
    await page.goto('/my/watchlist');
    const tab = page.getByTestId('my-watchlist');
    await expect(cardBox(page, market.id)).toBeChecked();
    await expect(tab.getByTestId('price-alert-rule')).toHaveText(RULE_LINE);
    await expect(
      tab.getByRole('checkbox', { name: `${market.title} ${copy.priceAlertToggle}` }),
    ).toBeChecked();
    await expect(
      page.getByTestId(`market-card-${market.id}`).getByTestId(`price-alert-switch-${market.id}`),
    ).toHaveCount(0);

    // --- The /my preview: the same body, the same switch.
    await page.goto('/my');
    const preview = page.getByTestId('my-preview-watchlist');
    await expect(preview.getByTestId(`price-alert-switch-${market.id}`)).toBeVisible();
    await expect(preview.getByRole('checkbox')).toBeChecked();

    // --- Off in MY, no toast; the detail reads it off.
    await page.goto('/my/watchlist');
    expect(await pressAndWait(page, cardSwitch(page, market.id))).toBe(200);
    await expect(cardBox(page, market.id)).not.toBeChecked();
    await expect(toastsOf(page)).toHaveCount(0);
    await openDetail(page, market.slug);
    await expect(detailBox(page)).not.toBeChecked();

    // --- On again on the detail, then 관심 해제: the switch goes; 관심 등록 again: off (146-2).
    expect(await pressAndWait(page, detailSwitch(page))).toBe(200);
    await expect(detailBox(page)).toBeChecked();
    await page.getByTestId('watch-button').click();
    await expect(page.getByTestId('watch-button')).toHaveAttribute('aria-pressed', 'false');
    await expect(detailSwitch(page)).toHaveCount(0);
    await page.getByTestId('watch-button').click();
    await expect(page.getByTestId('watch-button')).toHaveAttribute('aria-pressed', 'true');
    await expect(detailBox(page)).not.toBeChecked();
    expect(await watchStateOf(page.request, market.id)).toMatchObject({
      watched: true,
      priceAlert: false,
    });
  });

  test('한 관리자가 한 값을 승인됨에서 시험값으로 내리면 상세와 MY의 스위치 자리가 준비 중 줄이 되고, 켜 둔 값은 남아 다시 승인하면 켜진 스위치로 돌아온다', async ({
    page,
    admin,
    secondAdmin,
  }) => {
    const admins = { requester: admin, approver: secondAdmin };
    await signUp(page, freshEmail());
    const market = await createOpenMarket(admin);
    await watchThroughApi(page, market.id);
    expect((await sendPriceAlert(page.request, market.id, true)).status()).toBe(200);
    try {
      // --- One admin steps the threshold down at once: no rule, alerts stop (146-4, 146-16).
      await stepDown(admins, THRESHOLD_KEY);
      await openDetail(page, market.slug);
      await expect(page.getByTestId('watch-button')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('price-alert-preparing')).toHaveText(
        '가격 변동 알림은 준비 중입니다.',
      );
      await expect(detailSwitch(page)).toHaveCount(0);
      await expect(page.getByTestId('price-alert-rule')).toHaveCount(0);
      await page.goto('/my/watchlist');
      await expect(
        page.getByTestId('my-watchlist').getByTestId('price-alert-preparing'),
      ).toHaveText(copy.priceAlertPreparing);
      await expect(cardSwitch(page, market.id)).toHaveCount(0);
      // The member's switch is kept, unused (I-11).
      expect(await watchStateOf(page.request, market.id)).toEqual({
        watched: true,
        priceAlert: true,
        priceAlertRule: null,
      });
    } finally {
      await approveRule(admins);
    }

    // --- Approved again (two admins): the switch is back, still on, with the rule line.
    await openDetail(page, market.slug);
    await expect(detailBox(page)).toBeChecked();
    await expect(page.getByTestId('price-alert-rule')).toHaveText(RULE_LINE);
    await expect(page.getByTestId('price-alert-preparing')).toHaveCount(0);
  });

  test('개장 예정 시장과 일시 중단 시장에서도 스위치가 보이고 켤 수 있다', async ({
    page,
    admin,
  }) => {
    await signUp(page, freshEmail());
    const scheduled = await createScheduledMarket(admin);
    const paused = await createOpenMarket(admin);
    await pauseMarket(admin, paused.id);
    for (const market of [scheduled, paused]) {
      await watchThroughApi(page, market.id);
      await openDetail(page, market.slug);
      await expect(detailBox(page), market.slug).not.toBeChecked();
      expect(await pressAndWait(page, detailSwitch(page)), market.slug).toBe(200);
      await expect(detailBox(page), market.slug).toBeChecked();
    }
  });

  test('거래 마감 시각이 오면 새로 고치지 않아도 상세와 MY에서 스위치가 사라지고, 켜기는 거래가 끝난 시장으로 거절되며 끄기는 받는다', async ({
    page,
    admin,
  }) => {
    test.slow(); // the close is waited out
    await signUp(page, freshEmail());
    const closeAt = new Date(Date.now() + CLOSE_IN_MS).toISOString();
    const market = await createOpenMarket(admin, { closeAt });
    await watchThroughApi(page, market.id);
    expect((await sendPriceAlert(page.request, market.id, true)).status()).toBe(200);

    // --- Before the close: the detail and MY (another tab) draw it.
    const my = await page.context().newPage();
    try {
      await openDetail(page, market.slug);
      await expect(detailBox(page)).toBeChecked();
      await my.goto('/my/watchlist');
      await expect(cardBox(my, market.id)).toBeChecked();
      expect(Date.now()).toBeLessThan(Date.parse(closeAt));
      await markDocument(page);
      await markDocument(my);

      // --- The close comes: both lose it on screen (146-8, I-12), no reload.
      const wait = Date.parse(closeAt) - Date.now() + 15_000;
      await expect(detailSwitch(page)).toHaveCount(0, { timeout: wait });
      await expect(page.getByTestId('price-alert-preparing')).toHaveCount(0);
      await expect(cardSwitch(my, market.id)).toHaveCount(0, { timeout: wait });
      expect(await documentSurvived(page)).toBe(true);
      expect(await documentSurvived(my)).toBe(true);
    } finally {
      await my.close();
    }

    // --- The API: turning on is refused (409, market_ended); off is taken, and stored.
    const refused = await sendPriceAlert(page.request, market.id, true);
    expect(refused.status()).toBe(409);
    expect(
      ((await refused.json()) as { error: { code: string; details: unknown } }).error,
    ).toMatchObject({ code: 'PRICE_ALERT_NOT_ALLOWED', details: { reason: 'market_ended' } });
    const off = await sendPriceAlert(page.request, market.id, false);
    expect(off.status(), await off.text()).toBe(200);
    expect(((await off.json()) as { data: WatchState }).data).toMatchObject({
      watched: true,
      priceAlert: false,
    });
  });

  test('요청이 가는 동안 다시 눌러도 하나만 보내고 초점은 스위치에 남으며, 실패하면 되돌려 알리고 다음 누름은 저장된다', async ({
    page,
    admin,
  }) => {
    await signUp(page, freshEmail());
    const market = await createOpenMarket(admin);
    await watchThroughApi(page, market.id);
    const path = priceAlertPath(market.id);
    const sent: unknown[] = [];
    let release: (outcome: 'fail' | 'pass') => void = () => undefined;
    let held = new Promise<'fail' | 'pass'>((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) => url.pathname === path,
      async (route) => {
        sent.push(route.request().postDataJSON());
        const outcome = await held;
        if (outcome === 'fail') {
          await route
            .fulfill({
              status: 503,
              contentType: 'application/json',
              body: JSON.stringify({ error: { code: 'INTERNAL', message: 'unavailable' } }),
            })
            .catch(() => undefined);
        } else {
          await route.continue().catch(() => undefined);
        }
      },
    );
    try {
      await openDetail(page, market.slug);
      await expect(detailBox(page)).not.toBeChecked();

      // --- A press by key, then a key press and a click while it is out: one PUT, focus kept,
      // the input busy — never disabled (I-14).
      await detailBox(page).focus();
      await page.keyboard.press('Space');
      await expect(detailBox(page)).toBeChecked();
      await expect(detailBox(page)).toHaveAttribute('aria-busy', 'true');
      await expect(detailBox(page)).toBeEnabled();
      await expect.poll(() => sent.length).toBe(1);
      await page.keyboard.press('Space');
      await detailSwitch(page).click();
      await expect(detailBox(page)).toBeChecked();
      expect(sent).toHaveLength(1);

      // --- It fails: back to off, and the toast says which change did not happen.
      release('fail');
      await expect(detailBox(page)).not.toBeChecked();
      await expect(toastsOf(page).getByText(copy.priceAlertOnFailed)).toBeVisible();
      await expect(detailBox(page)).not.toHaveAttribute('aria-busy', 'true');
      await expect(detailBox(page)).toBeFocused();

      // --- The next press goes through: on, no toast of its own (I-14), still focused.
      held = Promise.resolve('pass');
      await page.keyboard.press('Space');
      await expect.poll(() => sent.length).toBe(2);
      await expect(detailBox(page)).toBeChecked();
      await expect(detailBox(page)).not.toHaveAttribute('aria-busy', 'true');
      await expect(toastsOf(page).filter({ hasNotText: copy.priceAlertOnFailed })).toHaveCount(0);
      await expect(detailBox(page)).toBeFocused();
      const me = await meOf(page.request);
      expect(sent).toEqual([
        { enabled: true, expectedAccountId: me.id },
        { enabled: true, expectedAccountId: me.id },
      ]);
      expect((await watchStateOf(page.request, market.id)).priceAlert).toBe(true);
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    }
  });

  test('375에서 관심 등록한 회원에게도 첫 화면에 시장가격과 주문 바가 있다', async ({
    page,
    admin,
  }) => {
    test.skip((page.viewportSize()?.width ?? 0) >= 768, 'the phone layout only (I-13)');
    await signUp(page, freshEmail());
    const market = await createOpenMarket(admin);
    await watchThroughApi(page, market.id);
    await openDetail(page, market.slug);
    // The switch has landed (the question moved down once, I-13) …
    await expect(detailSwitch(page)).toBeVisible();
    // … and the price and the order bar are still on the first screen, with no side scroll.
    await expect(page.getByTestId('market-probability')).toBeInViewport();
    await expect(page.getByTestId('order-entry-bar')).toBeInViewport();
    await expectNoSideScroll(page);
  });

  test('가격 변동 알림은 MY › 알림에 가격 변동 분류와 시장가격·24시간 변화·체결 시각의 문장으로 보이고, 누르면 그 시장 상세로 간다', async ({
    page,
    admin,
  }) => {
    await signUp(page, freshEmail());
    const me = await meOf(page.request);
    const market = await createOpenMarket(admin);
    const fixture = await notificationFixture();
    let up: string;
    let down: string;
    try {
      up = await fixture.priceAlert({
        userId: me.id,
        slug: market.slug,
        title: market.title,
        lastPrice: 62,
        change: 12,
      });
      down = await fixture.priceAlert({
        userId: me.id,
        slug: market.slug,
        title: market.title,
        lastPrice: 38,
        change: -12,
      });
    } finally {
      await fixture.close();
    }

    await page.goto('/my/notifications');
    // '<시장> 시장가격 62% — 24시간 전보다 +12%p · 체결 <Seoul time>' (146-5, I-15) — a % and a
    // %p, never a probability; the minus is U+2212, as the badge's.
    const time = String.raw`\d{4}\. \d{1,2}\. \d{1,2}\. (오전|오후) \d{1,2}:\d{2}`;
    const escaped = market.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const [id, words] of [
      [up, '62% — 24시간 전보다 \\+12%p'],
      [down, '38% — 24시간 전보다 −12%p'],
    ] as const) {
      const row = notificationRow(page, id);
      await expect(row.getByTestId('notification-row-category')).toHaveText(
        copy.notificationCategoryPrice,
      );
      await expect(row.getByTestId('notification-row-title')).toHaveText(
        new RegExp(`^${escaped} 시장가격 ${words} · 체결 ${time}$`),
      );
      await expect(row).not.toContainText('확률');
      await expect(row).toHaveAttribute('href', `/markets/${market.slug}`);
    }

    await notificationRow(page, up).click();
    await expect(page).toHaveURL(`/markets/${market.slug}`);
    await expect(page.getByTestId('market-detail')).toBeVisible();
  });
});
