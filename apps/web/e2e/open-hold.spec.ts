import type { APIRequestContext, Browser, Page, Route } from '@playwright/test';
import {
  OPEN_RECHECK_VERSION,
  type AdminMarket,
  type Market,
  type ReleaseSetting,
} from '@buddha/shared';
import { copy } from '../src/copy';
import { test as roleTest } from './admin-role-fixture';
import {
  TEST_MARKET_LIQUIDITY,
  accountIdOf,
  adminAccount,
  approveAsReviewer,
  createDraftMarket,
  dataOf,
  expect,
  freshEmail,
  freshTag,
  marketCategoryOf,
  meOf,
  minuteIsoOf,
  sendBackToDraft,
  signIn,
  signUp,
  submitForReview,
  test,
  workerProbeDisabled,
} from './helpers';
import { openHoldFixture } from './open-hold-fixture';

/**
 * 공개 직전 재확인과 공개 보류 (#406, ADR-0228; N07 §4.4, M15-D9·D12), at 375px and 1280px:
 * 1. a market the treasury cannot fund (AC 2) is approved and stays 개장 예정, the admin detail,
 *    the 질문 검토 화면 and the list saying '공개 보류: 담보·예산 부족' while a member sees 개장
 *    예정; a '결과 선공개 의심' hold set and released on screen does not open it — the open checks it
 *    again at once and holds it for the shortfall, which no reason releases;
 * 2. a '결과 선공개 의심' hold set on the 질문 검토 화면 while the market is in review holds it at its
 *    approval ('공개 보류: 결과 선공개 의심'); released on screen, the worker opens it — a ready
 *    market opens as before (AC 5);
 * 3. a 승인 버전 불일치 (AC 1) and no liquidity setting (AC 3) show '공개 보류: …' on the admin list
 *    and detail while a member sees 개장 예정, and a '결과 선공개 의심' hold before the open shows
 *    the list's badge alone;
 * 4. a market approved before #399 — its approval naming no 승인 버전 — opens at its time, the
 *    worker's, with no 공개 보류 meanwhile (AC 5);
 * 5. a 담당 관리자 who lost the admin role is a '공개 준비 경고' on the detail and the list (AC 4),
 *    the temporary admin granted and revoked under the admin-role lock (admin-role-fixture.ts).
 * The markets of 3 and 4 no screen makes come from the 공개 보류 fixture (open-hold-fixture.ts):
 * the 내용 버전 moved past the approval's, which only the owner's guard-off write makes, and the
 * approvals from before #72 and #399.
 * Each market is the spec's own; a run that fails halfway sends it back to a draft.
 */

const ADMINS = '/api/v1/admin/admins';

/** How long an open the worker carries out may take: its job at once, the minute scan behind. */
const OPEN_WAIT_MS = 90_000;

/** A bot budget no test treasury holds: the open's funding check holds the market (M15-D9). */
const UNFUNDABLE_BUDGET = '1000000000000000';

async function adminMarketOf(context: APIRequestContext, id: string): Promise<AdminMarket> {
  return dataOf<AdminMarket>(await context.get(`/api/v1/admin/markets/${id}`));
}

/**
 * What a signed-out visitor sees: the search card's 개장 예정 badge, and the public API's market
 * with nothing of the 공개 보류.
 */
async function expectVisitorSeesScheduled(browser: Browser, market: { id: string; tag: string }) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const shown = await dataOf<Market>(await page.request.get(`/api/v1/markets/${market.id}`));
    expect(shown.status).toBe('scheduled');
    expect(Object.keys(shown)).not.toContain('openReadiness');
    await page.goto(`/search?q=${market.tag}`);
    const card = page.getByTestId(`market-card-${market.id}`);
    await expect(card.getByText(copy.marketStatusScheduled, { exact: true })).toBeVisible();
    await expect(page.getByText(copy.adminOpenHoldPrefix)).toHaveCount(0);
  } finally {
    await context.close();
  }
}

/** Lets the page's toasts go before the next press: on a phone they cover the panel's buttons. */
async function letToastsGo(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await expect(page.locator('[data-scope="toast"][data-part="root"]')).toHaveCount(0, {
    timeout: 15_000,
  });
}

/** Sets or releases the '결과 선공개 의심' hold through its dialog on the screen in front. */
async function holdThroughDialog(page: Page, write: 'set' | 'release', reason: string) {
  const testId = `market-known-result-hold-${write}`;
  await page.getByTestId(testId).click();
  const dialog = page.getByTestId(`${testId}-dialog`);
  const confirm = dialog.getByTestId(`${testId}-dialog-confirm`);
  await expect(confirm).toBeDisabled();
  await dialog.getByTestId(`${testId}-reason`).fill(reason);
  await confirm.click();
  await expect(
    page.getByText(
      write === 'set' ? copy.adminKnownResultHoldSetDone : copy.adminKnownResultHoldReleased,
    ),
  ).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await letToastsGo(page);
}

test.describe('공개 보류 (#406)', () => {
  test('금고가 댈 수 없는 시장은 승인 뒤 개장 예정으로 남아 관리자 상세·질문 검토 화면·목록에 공개 보류: 담보·예산 부족이 보이고 회원에게는 개장 예정이며, 결과 선공개 의심 보류를 걸고 풀어도 열리지 않는다 @acM15-4', async ({
    admin,
    browser,
    page,
  }) => {
    test.skip(workerProbeDisabled(), 'WORKER_HEALTH_PORT=0: no worker probe to wait on');
    const market = await createDraftMarket(admin, {
      liquidity: { ...TEST_MARKET_LIQUIDITY, budgetCoin: UNFUNDABLE_BUDGET },
    });
    try {
      // Its scheduled open has passed: the approval asks the open at once, which holds it.
      await submitForReview(admin, market.id);
      const approved = await approveAsReviewer(admin, market.id);
      expect(approved.status).toBe('scheduled');
      expect(approved.openReadiness.hold).toMatchObject({
        reasons: ['treasury_insufficient'],
        recheckVersion: OPEN_RECHECK_VERSION,
        requiredCoin: UNFUNDABLE_BUDGET,
      });
      expect(approved.openReadiness.hold?.checkedAt).not.toBeNull();
      const heldText = `${copy.adminOpenHoldPrefix} ${copy.openHoldTreasuryInsufficient}`;

      await signIn(page, adminAccount.email, adminAccount.password);
      // --- the admin detail.
      await page.goto(`/admin/markets/${market.id}`);
      await expect(page.getByTestId('market-detail-status')).toHaveText(copy.marketStatusScheduled);
      await expect(page.getByTestId('market-open-hold-text')).toHaveText(heldText);
      await expect(page.getByTestId('market-open-hold-rows')).toContainText(
        `${copy.adminOpenHoldRecheckVersionName}${String(OPEN_RECHECK_VERSION)}`,
      );
      await expect(page.getByTestId('market-open-hold')).toContainText(copy.adminOpenHoldNote);
      await expect(page.getByTestId('market-review-scheduled')).toHaveCount(0);

      // --- the list, its 개장 예정 filter.
      await page.goto('/admin/markets');
      await page.getByTestId('market-status-filter').selectOption('scheduled');
      await expect(page.getByTestId(`admin-market-open-hold-${market.id}`)).toHaveText(heldText);
      await page.getByTestId('admin-openings-search').fill(market.tag);
      const opening = page.getByTestId(`admin-opening-${market.id}`);
      for (const filter of ['held', 'budget']) {
        await page.getByTestId('admin-openings-filter').selectOption(filter);
        await expect(opening.getByTestId('admin-opening-hold')).toContainText(heldText);
        await expect(opening.getByTestId('admin-opening-budget')).toContainText(
          copy.openHoldTreasuryInsufficient,
        );
      }
      await expect(opening.getByRole('link')).toHaveAttribute(
        'href',
        `/admin/markets/${market.id}`,
      );
      expect(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth + 1)).toBe(
        true,
      );

      await expectVisitorSeesScheduled(browser, market);

      // --- the 질문 검토 화면: a hold set and released releases that hold alone.
      await page.goto(`/admin/markets/reviews/${market.id}`);
      await expect(page.getByTestId('market-open-hold-text')).toHaveText(heldText);
      await holdThroughDialog(page, 'set', `발표가 났다는 제보를 확인합니다 ${market.tag}`);
      await expect(page.getByTestId('market-known-result-hold')).toContainText(
        `발표가 났다는 제보를 확인합니다 ${market.tag}`,
      );
      await expect(page.getByTestId('market-known-result-hold-set')).toHaveCount(0);
      const releasedAt = Date.now();
      await holdThroughDialog(page, 'release', `제보가 사실이 아님을 확인했습니다 ${market.tag}`);
      await expect(page.getByTestId('market-known-result-hold')).toHaveCount(0);

      // The release asks the open again at once: held again, for the shortfall alone.
      await expect
        .poll(
          async () => {
            const { status, openReadiness } = await adminMarketOf(admin, market.id);
            const checkedAt = Date.parse(openReadiness.hold?.checkedAt ?? '');
            return checkedAt >= releasedAt - 5_000 ? [status, openReadiness.hold?.reasons] : null;
          },
          { timeout: OPEN_WAIT_MS },
        )
        .toEqual(['scheduled', ['treasury_insufficient']]);
      await page.reload();
      await expect(page.getByTestId('market-review-screen-status')).toHaveText(
        copy.marketStatusScheduled,
      );
      await expect(page.getByTestId('market-open-hold-text')).toHaveText(heldText);
      // No release offered for it: the hold's button is the one there is.
      await expect(page.getByTestId('market-known-result-hold-release')).toHaveCount(0);
      const log = page.getByTestId('market-review-log').locator('[data-type]');
      await expect(log.first()).toHaveAttribute('data-type', 'known_result_hold_released');
      await expect(log.nth(1)).toHaveAttribute('data-type', 'known_result_hold_set');
    } finally {
      await sendBackToDraft(admin, market.id);
    }
  });

  test('검수 중에 결과 선공개 의심 보류를 걸면 승인해도 공개 보류: 결과 선공개 의심으로 남고, 화면에서 보류를 풀면 워커가 연다', async ({
    admin,
    browser,
    page,
  }) => {
    test.skip(workerProbeDisabled(), 'WORKER_HEALTH_PORT=0: no worker probe to wait on');
    const market = await createDraftMarket(admin);
    try {
      await submitForReview(admin, market.id);
      await signIn(page, adminAccount.email, adminAccount.password);
      await page.goto(`/admin/markets/reviews/${market.id}`);
      const screenStatus = page.getByTestId('market-review-screen-status');
      await expect(screenStatus).toHaveText(copy.marketStatusReview);
      await holdThroughDialog(page, 'set', `발표 일정이 앞당겨졌다는 기사 ${market.tag}`);

      // Its scheduled open has passed: approved, the open holds it for the hold.
      const approved = await approveAsReviewer(admin, market.id);
      expect(approved.status).toBe('scheduled');
      expect(approved.openReadiness.hold?.reasons).toEqual(['known_result_hold']);
      await page.reload();
      await expect(screenStatus).toHaveText(copy.marketStatusScheduled);
      await expect(page.getByTestId('market-open-hold-text')).toHaveText(
        `${copy.adminOpenHoldPrefix} ${copy.openHoldKnownResultHold}`,
      );
      await expect(page.getByTestId('market-known-result-hold')).toContainText(
        copy.adminKnownResultHoldActive,
      );
      await expectVisitorSeesScheduled(browser, market);

      await holdThroughDialog(page, 'release', `기사를 확인했고 발표 전입니다 ${market.tag}`);
      await expect(screenStatus).toHaveText(copy.marketStatusOpen, { timeout: OPEN_WAIT_MS });
      const opened = await adminMarketOf(admin, market.id);
      expect(opened.events.find((event) => event.type === 'opened')).toMatchObject({
        actorId: null,
        payload: { source: 'job' },
      });
      expect(opened.openReadiness).toEqual({ hold: null, knownResultHold: null, warnings: [] });
    } finally {
      await sendBackToDraft(admin, market.id);
    }
  });
});

async function intakeForPage(route: Route, accepting = true) {
  const response = await route.fetch();
  const body = (await response.json()) as { data: ReleaseSetting[] };
  body.data = body.data.map((s) =>
    s.key === 'order.accepting' ? { ...s, value: accepting, status: 'approved' } : s,
  );
  return route.fulfill({ response, json: body });
}

test('긴급 패널은 주문 접수와 모든 봇의 중단을 구분하며 확인 전에 쓰지 않는다 (#429)', async ({
  page,
}) => {
  await signIn(page, adminAccount.email, adminAccount.password);
  const writes: string[] = [];
  // The dialog sees an open, approved intake only in this browser. A request
  // accidentally submitted during the test cannot change shared settings.
  await page.route('**/api/v1/admin/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (!['GET', 'OPTIONS', 'HEAD'].includes(req.method())) {
      writes.push(path);
      return route.abort('blockedbyclient');
    }
    if (path !== '/api/v1/admin/release-settings') return route.continue();
    return intakeForPage(route);
  });
  await page.goto('/admin/markets');
  const panel = page.getByTestId('admin-market-emergency');
  await panel.getByTestId('admin-market-intake-close').click();
  const dialog = page.getByTestId('release-setting-dialog');
  await expect(dialog.getByTestId('admin-intake-target')).toBeVisible();
  await expect(dialog.getByTestId('release-setting-path')).toHaveAttribute(
    'data-path',
    'one_admin',
  );
  const submit = dialog.getByTestId('release-setting-submit');
  await submit.click();
  await expect(dialog.getByTestId('release-setting-reason')).toHaveAttribute(
    'aria-invalid',
    'true',
  );
  expect(writes).toEqual([]);
  await dialog.getByTestId('release-setting-reason').fill('접수 중단 절차 확인');
  await expect(submit).toBeEnabled();
  await dialog.getByTestId('release-setting-cancel').click();
  await expect(dialog).toBeHidden();
  await panel.getByTestId('maker-stop-all-open').click();
  const stop = page.getByTestId('maker-stop-all-dialog');
  await expect(stop).toContainText(copy.makerStopAllEffect);
  await expect(stop.getByTestId('maker-stop-all-dialog-confirm')).toBeDisabled();
  await stop.getByTestId('maker-stop-all-dialog-cancel').click();
  await expect(stop).toBeHidden();
  expect(writes).toEqual([]);
});

test('늦은 주문 접수 응답은 봇 중단 확인을 덮지 않고 담당자 목록의 권한 거절은 확인을 닫는다 (#429)', async ({
  page,
}) => {
  await signIn(page, adminAccount.email, adminAccount.password);
  const intake = Promise.withResolvers<void>();
  const admins = Promise.withResolvers<void>();
  const settings = '/api/v1/admin/release-settings';
  const writes: string[] = [];
  await page.route('**/api/v1/admin/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) {
      writes.push(path);
      return route.abort('blockedbyclient');
    }
    if (request.method() !== 'GET') return route.continue();
    if (path === ADMINS) {
      await admins.promise;
      return route.fulfill({
        status: 403,
        json: { error: { code: 'FORBIDDEN', message: 'denied' } },
      });
    }
    if (path !== settings) return route.continue();
    await intake.promise;
    return intakeForPage(route);
  });
  try {
    await page.goto('/admin/markets');
    await expect(page.getByTestId('admin-openings-count')).toBeVisible();
    const check = page.getByTestId('admin-market-intake-close');
    const started = page.waitForRequest((request) => new URL(request.url()).pathname === settings);
    await check.click();
    await started;
    await page.getByTestId('maker-stop-all-open').click();
    const reason = page.getByTestId('maker-stop-all-reason');
    await reason.fill('봇 중단 절차 확인');
    const answer = page.waitForResponse(
      (response) => new URL(response.url()).pathname === settings,
    );
    intake.resolve();
    expect((await answer).ok()).toBe(true);
    await expect(check).toBeEnabled();
    await expect(page.getByTestId('release-setting-dialog')).toHaveCount(0);
    await expect(reason).toHaveValue('봇 중단 절차 확인');
    await expect(page.getByTestId('maker-stop-all-dialog-confirm')).toBeEnabled();
  } finally {
    intake.resolve();
    admins.resolve();
  }
  await expect(page.getByText(copy.adminOnly)).toBeVisible();
  for (const id of [
    'maker-stop-all-dialog',
    'release-setting-dialog',
    'admin-market-emergency',
    'admin-market-openings',
    'market-status-filter',
  ])
    await expect(page.getByTestId(id)).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('접수가 닫혔다는 안내는 잠시만 표시하고 다음 확인에서 설정을 다시 읽는다 (#429)', async ({
  page,
}) => {
  await signIn(page, adminAccount.email, adminAccount.password);
  let reads = 0;
  await page.route('**/api/v1/admin/**', async (route) => {
    const req = route.request();
    if (!['GET', 'OPTIONS', 'HEAD'].includes(req.method())) return route.abort('blockedbyclient');
    if (req.method() !== 'GET' || new URL(req.url()).pathname !== '/api/v1/admin/release-settings')
      return route.continue();
    return intakeForPage(route, reads++ > 0);
  });
  await page.goto('/admin/markets');
  const check = page.getByTestId('admin-market-intake-close');
  const status = page.getByTestId('admin-intake-status');
  await check.click();
  await expect(status).toHaveText(copy.adminIntakeClosed);
  await expect(status).toHaveCount(0, { timeout: 10_000 });
  expect(reads).toBe(1);
  await check.click();
  await expect(page.getByTestId('release-setting-dialog')).toBeVisible();
  await page.getByTestId('release-setting-cancel').click();
  expect(reads).toBe(2);
});

test('주문 접수 설정이 바뀌면 이전 긴급 닫기 확인과 사유를 버린다 (#429)', async ({ page }) => {
  await signIn(page, adminAccount.email, adminAccount.password);
  const expectedAccountId = await accountIdOf(page.request);
  const revision = '2026-12-16T01:02:03.456Z';
  const writes: unknown[] = [];
  let reads = 0;
  // Only this page sees the reviewed value. No write reaches shared settings.
  await page.route('**/api/v1/admin/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'PATCH' && path === '/api/v1/admin/release-settings/order.accepting') {
      writes.push(request.postDataJSON());
      return route.fulfill({
        status: 409,
        json: {
          error: {
            code: 'RELEASE_SETTING_NOT_ALLOWED',
            message: 'changed',
            details: { reason: 'stale' },
          },
        },
      });
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method()))
      return route.abort('blockedbyclient');
    if (path !== '/api/v1/admin/release-settings' || request.method() !== 'GET')
      return route.continue();
    const response = await route.fetch();
    const body = (await response.json()) as { data: ReleaseSetting[] };
    const updatedAt = reads++ === 0 ? revision : '2026-12-16T01:02:03.457Z';
    body.data = body.data.map((item) =>
      item.key === 'order.accepting'
        ? { ...item, value: true, status: 'approved', updatedAt }
        : item,
    );
    return route.fulfill({ response, json: body });
  });
  await page.goto('/admin/markets');
  const check = page.getByTestId('admin-market-intake-close');
  const dialog = page.getByTestId('release-setting-dialog');
  const reason = dialog.getByTestId('release-setting-reason');
  await check.click();
  await reason.fill('접수 중단 절차 확인');
  await dialog.getByTestId('release-setting-submit').click();
  await expect(page.getByText(copy.errReleaseSettingEditStale)).toBeVisible();
  await expect(dialog).toBeHidden();
  expect(writes).toEqual([
    {
      expectedAccountId,
      expectedUpdatedAt: revision,
      status: 'test',
      value: false,
      reason: '접수 중단 절차 확인',
    },
  ]);
  await check.click();
  await expect(reason).toHaveValue('');
  expect(reads).toBeGreaterThanOrEqual(2);
  await dialog.getByTestId('release-setting-cancel').click();
  expect(writes).toHaveLength(1);
});

for (const action of ['전체 봇 중단', '주문 접수 중단']) {
  test(`공개 일정 재조회에서 권한이 거절되면 열어 둔 ${action} 확인을 버린다 (#429)`, async ({
    page,
  }) => {
    await signIn(page, adminAccount.email, adminAccount.password);
    const path = '/api/v1/admin/market-openings';
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let refuse = false;
    const writes: string[] = [];
    await page.route('**/api/v1/admin/**', async (route) => {
      const request = route.request();
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) {
        writes.push(new URL(request.url()).pathname);
        return route.abort('blockedbyclient');
      }
      const pathname = new URL(request.url()).pathname;
      if (pathname === '/api/v1/admin/release-settings' && request.method() === 'GET')
        return intakeForPage(route);
      if (!refuse || pathname !== path || request.method() !== 'GET') return route.continue();
      await held;
      return route.fulfill({
        status: 403,
        json: { error: { code: 'FORBIDDEN', message: 'denied' } },
      });
    });
    await page.goto('/admin/markets');
    await expect(page.getByTestId('admin-openings-count')).toBeVisible();
    refuse = true;
    try {
      const started = page.waitForRequest((request) => new URL(request.url()).pathname === path);
      await page.getByTestId('admin-openings-refresh').click();
      await started;
      if (action === '전체 봇 중단') {
        await page.getByTestId('maker-stop-all-open').click();
        await page.getByTestId('maker-stop-all-reason').fill('권한 재확인');
        await expect(page.getByTestId('maker-stop-all-dialog-confirm')).toBeEnabled();
      } else {
        await page.getByTestId('admin-market-intake-close').click();
        await page.getByTestId('release-setting-reason').fill('권한 재확인');
        await expect(page.getByTestId('release-setting-submit')).toBeEnabled();
      }
    } finally {
      release();
    }
    await expect(page.getByText(copy.adminOnly)).toBeVisible();
    await expect(page.getByTestId('maker-stop-all-dialog')).toHaveCount(0);
    await expect(page.getByTestId('release-setting-dialog')).toHaveCount(0);
    await expect(page.getByTestId('admin-market-emergency')).toHaveCount(0);
    await expect(page.getByTestId('admin-market-openings')).toHaveCount(0);
    expect(writes).toEqual([]);
  });
}

test.describe('공개 보류 — 화면으로 만들 수 없는 시장 (#406)', () => {
  test('승인 버전이 바뀐 시장과 유동성 설정이 없는 시장은 관리자 목록·상세에 공개 보류와 사유가 보이고 회원에게는 개장 예정이며, 기한 전의 결과 선공개 의심 보류는 목록에 배지로만 보인다 @acM15-4', async ({
    admin,
    browser,
    page,
  }) => {
    const adminId = await accountIdOf(admin);
    // AC 1: approved an hour ahead of its open — 개장 예정, not due.
    const market = await createDraftMarket(admin, {
      times: { scheduledOpenAt: minuteIsoOf(Date.now() + 60 * 60_000) },
    });
    let noLiquidity: { id: string; tag: string } | undefined;
    const fixture = await openHoldFixture();
    try {
      await submitForReview(admin, market.id);
      expect((await approveAsReviewer(admin, market.id)).openReadiness.hold).toBeNull();

      // A '결과 선공개 의심' hold before the open: the list's badge, and no 공개 보류 yet.
      const held = await dataOf<AdminMarket>(
        await admin.post(`/api/v1/admin/markets/${market.id}/known-result-hold`, {
          data: { reason: `제보를 확인합니다 ${market.tag}`, expectedAccountId: adminId },
        }),
      );
      expect(held.openReadiness.hold).toBeNull();
      await signIn(page, adminAccount.email, adminAccount.password);
      await page.goto('/admin/markets');
      await page.getByTestId('market-status-filter').selectOption('scheduled');
      await expect(page.getByTestId(`admin-market-known-result-hold-${market.id}`)).toHaveText(
        copy.adminKnownResultHoldActive,
      );
      await expect(page.getByTestId(`admin-market-open-hold-${market.id}`)).toHaveCount(0);
      await dataOf(
        await admin.post(`/api/v1/admin/markets/${market.id}/known-result-hold/release`, {
          data: {
            holdId: held.openReadiness.knownResultHold?.id,
            reason: `제보가 사실이 아님을 확인했습니다 ${market.tag}`,
            expectedAccountId: adminId,
          },
        }),
      );

      // Its 내용 버전 moved past its 승인 버전, then its open moved to the minute already come:
      // the reschedule asks the open at once, which holds it.
      await fixture.forceVersion(market.id);
      const moved = await dataOf<AdminMarket>(
        await admin.post(`/api/v1/admin/markets/${market.id}/reschedule`, {
          data: {
            scheduledOpenAt: minuteIsoOf(Date.now()),
            reason: `공개 보류 확인 ${market.tag}`,
            expectedAccountId: adminId,
          },
        }),
      );
      expect(moved.status).toBe('scheduled');
      expect(moved.openReadiness.hold).toMatchObject({
        reasons: ['approved_version_mismatch'],
        recheckVersion: OPEN_RECHECK_VERSION,
      });

      // AC 3: approved before #72 with no liquidity setting, due a minute ago.
      const tag = freshTag();
      const made = await fixture.noLiquidity({
        createdBy: adminId,
        categoryId: (await marketCategoryOf(admin)).leaf.id,
        slug: `e2e-${tag}`,
        title: `E2E 시장 ${tag}`,
        tag,
      });
      noLiquidity = { id: made.id, tag };

      const versionText = `${copy.adminOpenHoldPrefix} ${copy.openHoldApprovedVersionMismatch}`;
      const liquidityText = `${copy.adminOpenHoldPrefix} ${copy.openHoldLiquidityMissing}`;
      await page.goto('/admin/markets');
      await page.getByTestId('market-status-filter').selectOption('scheduled');
      await expect(page.getByTestId(`admin-market-open-hold-${market.id}`)).toHaveText(versionText);
      await expect(page.getByTestId(`admin-market-open-hold-${made.id}`)).toHaveText(liquidityText);
      for (const [id, text] of [
        [market.id, versionText],
        [made.id, liquidityText],
      ] as const) {
        await page.goto(`/admin/markets/${id}`);
        await expect(page.getByTestId('market-detail-status')).toHaveText(
          copy.marketStatusScheduled,
        );
        await expect(page.getByTestId('market-open-hold-text')).toHaveText(text);
        // Neither passes while the market stays 개장 예정: back to a draft (#406 review).
        await expect(page.getByTestId('market-open-hold-note')).toHaveText(
          copy.adminOpenHoldRevertNote,
        );
        await expect(page.getByTestId('market-review-scheduled')).toHaveCount(0);
      }
      await expectVisitorSeesScheduled(browser, market);
      await expectVisitorSeesScheduled(browser, noLiquidity);
    } finally {
      await fixture.close();
      await sendBackToDraft(admin, market.id);
      if (noLiquidity !== undefined) await sendBackToDraft(admin, noLiquidity.id);
    }
  });

  test('#399 전의 승인(승인 버전 없음)으로 개장 예정인 시장은 공개 보류 없이 예정 개장 시각에 워커가 연다', async ({
    admin,
    page,
  }) => {
    test.skip(workerProbeDisabled(), 'WORKER_HEALTH_PORT=0: no worker probe to wait on');
    const adminId = await accountIdOf(admin);
    const fixture = await openHoldFixture();
    let marketId: string | undefined;
    try {
      const tag = freshTag();
      const made = await fixture.versionlessApproval({
        createdBy: adminId,
        categoryId: (await marketCategoryOf(admin)).leaf.id,
        slug: `e2e-${tag}`,
        title: `E2E 시장 ${tag}`,
        tag,
      });
      marketId = made.id;
      // Due a minute ago, nothing holds it: it waits for the worker, no 공개 보류 meanwhile.
      const before = await adminMarketOf(admin, made.id);
      expect(before.openReadiness.hold).toBeNull();
      await signIn(page, adminAccount.email, adminAccount.password);
      await page.goto(`/admin/markets/${made.id}`);
      // Scheduled or, should the worker be quicker, open: either way no 공개 보류 notice.
      await expect(page.getByTestId('market-detail-status')).toBeVisible();
      await expect(page.getByTestId('market-open-hold')).toHaveCount(0);

      await expect
        .poll(async () => (await adminMarketOf(admin, made.id)).status, { timeout: OPEN_WAIT_MS })
        .toBe('open');
      await page.reload();
      await expect(page.getByTestId('market-detail-status')).toHaveText(copy.marketStatusOpen);
      const opened = await adminMarketOf(admin, made.id);
      expect(opened.events.find((event) => event.type === 'opened')).toMatchObject({
        actorId: null,
        payload: { source: 'job' },
      });
      expect(opened.openReadiness).toEqual({ hold: null, knownResultHold: null, warnings: [] });
    } finally {
      await fixture.close();
      if (marketId !== undefined) await sendBackToDraft(admin, marketId);
    }
  });
});

roleTest.describe('공개 준비 경고 (#406, M15-D14)', () => {
  roleTest(
    '담당 관리자가 관리자 권한을 잃으면 개장 전 시장의 상세와 목록에 공개 준비 경고가 보인다',
    async ({ admin, browser, baseURL, page }) => {
      const memberContext = await browser.newContext({ baseURL });
      let memberId: string | undefined;
      let marketId: string | undefined;
      try {
        const member = await memberContext.newPage();
        await signUp(member, freshEmail());
        memberId = (await meOf(member.request)).id;
        await dataOf(
          await admin.post(ADMINS, {
            data: {
              userId: memberId,
              expectedAccountId: await accountIdOf(admin),
              reason: '공개 준비 경고를 확인할 임시 관리자',
            },
          }),
        );
        // Approved an hour ahead of its open: 개장 예정, the temporary admin its 담당 관리자.
        const market = await createDraftMarket(admin, {
          assignedAdminId: memberId,
          times: {
            scheduledOpenAt: new Date(
              Math.floor((Date.now() + 60 * 60_000) / 60_000) * 60_000,
            ).toISOString(),
          },
        });
        marketId = market.id;
        await submitForReview(admin, market.id);
        expect((await approveAsReviewer(admin, market.id)).openReadiness.warnings).toEqual([]);

        await dataOf(
          await admin.post(`${ADMINS}/${memberId}/revoke`, {
            data: {
              expectedAccountId: await accountIdOf(admin),
              reason: '공개 준비 경고 확인을 위해 회수',
            },
          }),
        );
        const warned = await adminMarketOf(admin, market.id);
        expect(warned.assignedAdmin).toMatchObject({ id: memberId, isAdmin: false });
        expect(warned.openReadiness).toEqual({
          hold: null,
          knownResultHold: null,
          warnings: ['assigned_admin_not_admin'],
        });

        await signIn(page, adminAccount.email, adminAccount.password);
        await page.goto(`/admin/markets/${market.id}`);
        const warning = page.getByTestId('market-open-warning');
        await expect(warning).toContainText(copy.adminOpenWarning);
        await expect(warning).toContainText(copy.openWarningAssignedAdminNotAdmin);
        await expect(page.getByTestId('market-open-hold')).toHaveCount(0);
        await page.goto('/admin/markets');
        await page.getByTestId('market-status-filter').selectOption('scheduled');
        await expect(page.getByTestId(`admin-market-open-warning-${market.id}`)).toHaveText(
          copy.adminOpenWarning,
        );
      } finally {
        if (marketId !== undefined) await sendBackToDraft(admin, marketId);
        if (memberId !== undefined) {
          const list = await dataOf<{ id: string }[]>(await admin.get(ADMINS));
          if (list.some((row) => row.id === memberId)) {
            await admin.post(`${ADMINS}/${memberId}/revoke`, {
              data: { expectedAccountId: await accountIdOf(admin), reason: '임시 관리자 정리' },
            });
          }
        }
        await memberContext.close();
      }
    },
  );
});
