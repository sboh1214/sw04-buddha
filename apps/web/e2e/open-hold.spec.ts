import type { APIRequestContext, Browser, Page } from '@playwright/test';
import type { AdminMarket, Market } from '@buddha/shared';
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
  meOf,
  sendBackToDraft,
  signIn,
  signUp,
  submitForReview,
  test,
  workerProbeDisabled,
} from './helpers';

/**
 * 공개 직전 재확인과 공개 보류 (#406, ADR-0228; N07 §4.4, M15-D9·D12), at 375px and 1280px:
 * 1. a market the treasury cannot fund (AC 2) is approved and stays 개장 예정, the admin detail,
 *    the 질문 검토 화면 and the list saying '공개 보류: 담보·예산 부족' while a member sees 개장
 *    예정; a '결과 선공개 의심' hold set and released on screen does not open it — the open checks it
 *    again at once and holds it for the shortfall, which no reason releases;
 * 2. a '결과 선공개 의심' hold set on the 질문 검토 화면 while the market is in review holds it at its
 *    approval ('공개 보류: 결과 선공개 의심'); released on screen, the worker opens it — a ready
 *    market opens as before (AC 5);
 * 3. a 담당 관리자 who lost the admin role is a '공개 준비 경고' on the detail and the list (AC 4),
 *    the temporary admin granted and revoked under the admin-role lock (admin-role-fixture.ts).
 * A 승인 버전 불일치 (AC 1), no liquidity setting (AC 3) and an approval from before #399 (AC 5)
 * cannot be made through the screens: the API's integration tests have them
 * (admin-markets-open-hold.controller.test.ts).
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
  test('금고가 댈 수 없는 시장은 승인 뒤 개장 예정으로 남아 관리자 상세·질문 검토 화면·목록에 공개 보류: 담보·예산 부족이 보이고 회원에게는 개장 예정이며, 결과 선공개 의심 보류를 걸고 풀어도 열리지 않는다', async ({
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
        requiredCoin: UNFUNDABLE_BUDGET,
      });
      expect(approved.openReadiness.hold?.checkedAt).not.toBeNull();
      const heldText = `${copy.adminOpenHoldPrefix} ${copy.openHoldTreasuryInsufficient}`;

      await signIn(page, adminAccount.email, adminAccount.password);
      // --- the admin detail.
      await page.goto(`/admin/markets/${market.id}`);
      await expect(page.getByTestId('market-detail-status')).toHaveText(copy.marketStatusScheduled);
      await expect(page.getByTestId('market-open-hold-text')).toHaveText(heldText);
      await expect(page.getByTestId('market-open-hold')).toContainText(copy.adminOpenHoldNote);
      await expect(page.getByTestId('market-review-scheduled')).toHaveCount(0);

      // --- the list, its 개장 예정 filter.
      await page.goto('/admin/markets');
      await page.getByTestId('market-status-filter').selectOption('scheduled');
      await expect(page.getByTestId(`admin-market-open-hold-${market.id}`)).toHaveText(heldText);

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
