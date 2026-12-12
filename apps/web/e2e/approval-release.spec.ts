import type { APIRequestContext, Page, Request } from '@playwright/test';
import { copy } from '../src/copy';
import { formatKst } from '../src/lib/datetime';
import type { AdminMarket } from '../src/lib/api';
import {
  REVIEW_CHECKLIST,
  TEST_MARKET_LIQUIDITY,
  accountIdOf,
  adminAccount,
  approveAsReviewer,
  createDraftMarket,
  dataOf,
  expect,
  kstLocalOf,
  meOf,
  sendBackToDraft,
  signIn,
  submitForReview,
  test,
  workerProbeDisabled,
} from './helpers';

/**
 * 승인 해제와 공개 방식 (#404, ADR-0226; M15-D10, M15-D11), the issue's four acceptance criteria at
 * 375px and 1280px:
 * 1. an approved (개장 예정) market whose YES 조건 is edited goes back to 검수 중, the 검수 기록
 *    naming the 승인 해제 with the new version, the released one and the item changed;
 * 2. a change of its 봇 설정·배정 예산 releases the approval alike;
 * 3. its 예정 개장 시각 changed with a reason keeps the approval (and the 담당 관리자, by the API);
 * 4. a draft with no 예정 개장 시각, approved 즉시, opens at the worker's next open — and one
 *    approved 예약 opens at the chosen time.
 * Each market is the spec's own; a run that fails halfway sends it back to a draft.
 */

const MINUTE_MS = 60 * 1_000;
const HOUR_MS = 60 * MINUTE_MS;

/** How long an open the worker carries out may take: its job at once, the minute scan behind. */
const OPEN_WAIT_MS = 90_000;

/** The ISO instant of the whole minute `ms` falls in: what a `datetime-local` input holds. */
function minuteIso(ms: number): string {
  return new Date(Math.floor(ms / MINUTE_MS) * MINUTE_MS).toISOString();
}

/** The admin market as `context` reads it. */
async function adminMarketOf(context: APIRequestContext, id: string): Promise<AdminMarket> {
  return dataOf<AdminMarket>(await context.get(`/api/v1/admin/markets/${id}`));
}

/** The `POST /admin/markets/:id/<write>` this page sends next. */
function nextWrite(page: Page, id: string, write: string): Promise<Request> {
  return page.waitForRequest(
    (request) =>
      request.method() === 'POST' &&
      new URL(request.url()).pathname === `/api/v1/admin/markets/${id}/${write}`,
  );
}

/** The 검수 기록's entries, newest first, by type. */
function logTypes(page: Page): Promise<(string | null)[]> {
  return page
    .getByTestId('market-review-log')
    .locator('[data-type]')
    .evaluateAll((entries) => entries.map((entry) => entry.getAttribute('data-type')));
}

/** A market made by `admin`, its scheduled open an hour ahead, approved by the other admin. */
async function approvedMarket(admin: APIRequestContext) {
  const market = await createDraftMarket(admin, {
    times: { scheduledOpenAt: minuteIso(Date.now() + HOUR_MS) },
  });
  await submitForReview(admin, market.id);
  const approved = await approveAsReviewer(admin, market.id);
  expect(approved.status).toBe('scheduled');
  return { market, approved };
}

/** Checks every item of the approval dialog on screen and types its reason. */
async function fillApproval(page: Page, reason: string) {
  const dialog = page.getByTestId('market-review-approve-dialog');
  for (const item of REVIEW_CHECKLIST) {
    await dialog.getByTestId(`market-review-check-${item}`).click();
  }
  await dialog.getByTestId('market-review-approve-reason').fill(reason);
  return dialog;
}

test.describe('승인 해제와 공개 방식 (#404)', () => {
  test('승인된 개장 예정 시장의 YES 조건을 고치면 경고 뒤 저장되어 검수 중으로 돌아가고, 검수 기록에 승인 해제와 새 버전·해제된 버전·바뀐 항목이 남는다', async ({
    admin,
    page,
  }) => {
    const { market, approved } = await approvedMarket(admin);
    try {
      await signIn(page, adminAccount.email, adminAccount.password);
      await page.goto(`/admin/markets/${market.id}`);
      const status = page.getByTestId('market-detail-status');
      await expect(status).toHaveText(copy.marketStatusScheduled);
      await expect(page.getByTestId('market-edit-review-note')).toHaveText(
        copy.adminMarketEditScheduledNote,
      );
      await expect(page.getByTestId('market-scheduled-open-at')).toBeDisabled();

      // --- the YES 조건, saved after the warning that it releases the approval.
      await page.getByTestId('market-yes-condition').fill(`${market.yesCondition} (고침)`);
      await page.getByTestId('market-save').click();
      const confirm = page.getByTestId('market-edit-confirm');
      await expect(page.getByText(copy.adminMarketEditScheduledBody)).toBeVisible();
      // Taking the 개장 예정 market off names why, as a 되돌리기 does (ADR-0226 I-10).
      await expect(confirm).toBeDisabled();
      const why = `YES 조건의 기준을 바로잡습니다 ${market.tag}`;
      await page.getByTestId('market-edit-reason').fill(why);
      await confirm.click();
      await expect(page.getByText(copy.adminMarketSavedReleased)).toBeVisible();
      await expect(status).toHaveText(copy.marketStatusReview);

      // --- the API: 검수 중, the release record and a new request on the new version.
      const released = await adminMarketOf(admin, market.id);
      const version = approved.review.contentVersion.version;
      expect(released.status).toBe('review');
      expect(released.review.contentVersion.version).toBe(version + 1);
      expect(released.review.pending).not.toBeNull();
      expect(released.review.log[0]).toMatchObject({
        type: 'approval_released',
        actor: { id: await accountIdOf(admin) },
        fromStatus: 'scheduled',
        toStatus: 'review',
        version: version + 1,
        sinceVersion: version,
        changedItems: ['yesCondition'],
        reason: why,
      });

      // --- the 질문 검토 화면's 검수 기록: 승인 해제 first, its rows in words.
      await page.goto(`/admin/markets/reviews/${market.id}`);
      const entry = page.getByTestId('market-review-log-0');
      await expect(entry).toHaveAttribute('data-type', 'approval_released');
      expect((await logTypes(page)).slice(0, 3)).toEqual([
        'approval_released',
        'approved',
        'submitted',
      ]);
      await expect(entry).toContainText(copy.eventApprovalReleased);
      await expect(entry).toContainText(`${copy.reviewLogReleasedVersion}`);
      await expect(entry).toContainText(copy.openItemYesCondition);
      await expect(entry).toContainText(why);
      // Public no more: a 검수 중 market is no public market.
      expect((await page.request.get(`/api/v1/markets/${market.slug}`)).status()).toBe(404);

      // --- in review again, an edit names why too (ADR-0226 I-10; ADR-0093 결정 3 #78): the next
      // version, the request as it is, no release.
      await page.goto(`/admin/markets/${market.id}`);
      await expect(status).toHaveText(copy.marketStatusReview);
      await expect(page.getByTestId('market-edit-review-note')).toHaveText(
        copy.adminMarketEditReviewNote,
      );
      await page.getByTestId('market-no-condition').fill(`${market.ruleItems.noCondition} (고침)`);
      await page.getByTestId('market-save').click();
      await expect(page.getByText(copy.adminMarketEditReviewBody)).toBeVisible();
      await expect(confirm).toBeDisabled();
      const reviewWhy = `NO 조건을 맞춥니다 ${market.tag}`;
      await page.getByTestId('market-edit-reason').fill(reviewWhy);
      const edit = page.waitForRequest(
        (request) =>
          request.method() === 'PATCH' &&
          new URL(request.url()).pathname === `/api/v1/admin/markets/${market.id}`,
      );
      await confirm.click();
      expect((await edit).postDataJSON()).toEqual({
        noCondition: `${market.ruleItems.noCondition} (고침)`,
        reason: reviewWhy,
        expectedAccountId: await accountIdOf(admin),
      });
      await expect(page.getByText(copy.adminMarketSaved, { exact: true })).toBeVisible();
      await expect(status).toHaveText(copy.marketStatusReview);
      const edited = await adminMarketOf(admin, market.id);
      expect(edited.review.contentVersion.version).toBe(version + 2);
      expect(edited.review.pending?.requestId).toBe(released.review.pending?.requestId);
      expect(edited.review.log[0]?.type).toBe('approval_released');
    } finally {
      await sendBackToDraft(admin, market.id);
    }
  });

  test('승인된 개장 예정 시장의 배정 예산을 바꾸면 승인이 해제되어 검수 중으로 돌아간다', async ({
    admin,
    page,
  }) => {
    const { market } = await approvedMarket(admin);
    try {
      await signIn(page, adminAccount.email, adminAccount.password);
      await page.goto(`/admin/markets/${market.id}`);
      await expect(page.getByTestId('market-liquidity-scheduled-note')).toHaveText(
        copy.marketLiquidityScheduledNote,
      );
      await page.getByTestId('market-liquidity-edit').click();
      await expect(page.getByTestId('market-liquidity-dialog')).toContainText(
        copy.marketLiquidityScheduledNote,
      );
      await page.getByTestId('market-liquidity-input-budgetCoin').fill('12000');
      await page.getByTestId('market-liquidity-reason').fill(`배정 예산을 늘립니다 ${market.tag}`);
      await page.getByTestId('market-liquidity-dialog-confirm').click();
      await expect(page.getByTestId('market-detail-status')).toHaveText(copy.marketStatusReview);

      const released = await adminMarketOf(admin, market.id);
      expect(released.status).toBe('review');
      expect(released.liquidity.current).toMatchObject({
        ...TEST_MARKET_LIQUIDITY,
        budgetCoin: '12000',
      });
      expect(released.review.log[0]).toMatchObject({
        type: 'approval_released',
        changedItems: ['liquidity'],
      });
    } finally {
      await sendBackToDraft(admin, market.id);
    }
  });

  test('승인된 개장 예정 시장의 예정 개장 시각을 사유와 함께 바꾸면 승인이 유지되고, 담당 관리자를 사유와 함께 바꿔도 그대로다', async ({
    admin,
    secondAdmin,
    page,
  }) => {
    const { market, approved } = await approvedMarket(admin);
    const later = minuteIso(Date.now() + 2 * HOUR_MS);
    const reason = `발표 일정이 미뤄졌습니다 ${market.tag}`;
    try {
      await signIn(page, adminAccount.email, adminAccount.password);
      await page.goto(`/admin/markets/reviews/${market.id}`);
      await page.getByTestId('market-review-reschedule').click();
      const dialog = page.getByTestId('market-review-reschedule-dialog');
      await dialog.getByTestId('market-review-reschedule-at').fill(kstLocalOf(later));
      await dialog.getByTestId('market-review-reschedule-reason').fill(reason);
      await dialog.getByTestId('market-review-reschedule-dialog-confirm').click();
      await expect(page.getByText(copy.adminMarketReviewRescheduled)).toBeVisible();
      await expect(page.getByTestId('market-review-screen-status')).toHaveText(
        copy.marketStatusScheduled,
      );

      // --- the 담당 관리자 with a reason, by its own route (#401): still approved.
      const changed = await admin.post(`/api/v1/admin/markets/${market.id}/assigned-admin`, {
        data: {
          assignedAdminId: (await meOf(secondAdmin)).id,
          reason: `담당 교대 ${market.tag}`,
          expectedAccountId: await accountIdOf(admin),
        },
      });
      expect(changed.status(), await changed.text()).toBe(200);

      const kept = await adminMarketOf(admin, market.id);
      expect(kept.status).toBe('scheduled');
      expect(kept.scheduledOpenAt).toBe(later);
      expect(kept.review.contentVersion.version).toBe(approved.review.contentVersion.version);
      expect(kept.review.log.map((entry) => entry.type).slice(0, 3)).toEqual([
        'open_rescheduled',
        'approved',
        'submitted',
      ]);
      await page.reload();
      await expect(page.getByTestId('market-review-screen-status')).toHaveText(
        copy.marketStatusScheduled,
      );
    } finally {
      await sendBackToDraft(admin, market.id);
    }
  });

  test('예정 개장 시각이 없는 초안을 즉시로 승인하면 다음 개장 확인에서 열리고, 예약으로 승인하면 지난 시각은 입력 아래에서 거절되고 고른 시각에 열린다', async ({
    admin,
    page,
  }) => {
    test.skip(workerProbeDisabled(), 'WORKER_HEALTH_PORT=0: no worker probe to wait on');
    test.slow(); // the 예약 market opens at the next whole minute or the one after
    const immediate = await createDraftMarket(admin, { times: { scheduledOpenAt: null } });
    const scheduled = await createDraftMarket(admin, { times: { scheduledOpenAt: null } });
    try {
      // A draft with no scheduled open is submitted: no missing item since #404 (M15-D11).
      await submitForReview(admin, immediate.id);
      await submitForReview(admin, scheduled.id);
      await signIn(page, adminAccount.email, adminAccount.password);

      // --- 즉시: the dialog opens on no choice; the confirm waits for one.
      await page.goto(`/admin/markets/reviews/${immediate.id}`);
      await page.getByTestId('market-review-approve').click();
      const dialog = await fillApproval(page, `즉시 엽니다 ${immediate.tag}`);
      const confirm = dialog.getByTestId('market-review-approve-dialog-confirm');
      await expect(confirm).toBeDisabled();
      await dialog.getByTestId('market-review-open-immediate').click();
      await expect(confirm).toBeEnabled();
      const sent = nextWrite(page, immediate.id, 'approve');
      await confirm.click();
      expect((await sent).postDataJSON()).toMatchObject({ openTiming: 'immediate' });
      expect((await sent).postDataJSON()).not.toHaveProperty('scheduledOpenAt');
      await expect(page.getByText(copy.adminMarketReviewApprovedImmediate)).toBeVisible();
      const screenStatus = page.getByTestId('market-review-screen-status');
      await expect(screenStatus).toHaveText(copy.marketStatusOpen, { timeout: OPEN_WAIT_MS });
      const opened = await adminMarketOf(admin, immediate.id);
      expect(opened.events.find((event) => event.type === 'opened')).toMatchObject({
        actorId: null,
        payload: { source: 'job' },
      });

      // --- 예약: a time already passed is refused under the field, before anything is sent.
      await page.goto(`/admin/markets/reviews/${scheduled.id}`);
      await page.getByTestId('market-review-approve').click();
      const second = await fillApproval(page, `예약해 엽니다 ${scheduled.tag}`);
      await second.getByTestId('market-review-open-scheduled').click();
      const at = second.getByTestId('market-review-open-at');
      await at.fill(kstLocalOf(minuteIso(Date.now() - MINUTE_MS)));
      await expect(second.getByTestId('market-review-open-at-error')).toHaveText(
        copy.errMarketReviewOpenNotAhead,
      );
      await expect(second.getByTestId('market-review-approve-dialog-confirm')).toBeDisabled();

      // --- the next whole minute but one: approved 예약, it waits 개장 예정 and opens then.
      const openAt = minuteIso(Date.now() + 2 * MINUTE_MS);
      await at.fill(kstLocalOf(openAt));
      const approvedWrite = nextWrite(page, scheduled.id, 'approve');
      await second.getByTestId('market-review-approve-dialog-confirm').click();
      expect((await approvedWrite).postDataJSON()).toMatchObject({
        openTiming: 'scheduled',
        scheduledOpenAt: openAt,
      });
      await expect(page.getByText(copy.adminMarketReviewApproved)).toBeVisible();
      await expect(screenStatus).toHaveText(copy.marketStatusScheduled);
      const waiting = await adminMarketOf(admin, scheduled.id);
      expect(waiting.scheduledOpenAt).toBe(openAt);
      expect(waiting.review.log[0]).toMatchObject({
        type: 'approved',
        openTiming: 'scheduled',
        scheduledOpenAfter: openAt,
      });
      await expect(
        page.getByTestId('market-review-log').locator('[data-type]').first(),
      ).toContainText(`${copy.adminMarketReviewOpenScheduled} · ${formatKst(openAt)}`);
      await expect(screenStatus).toHaveText(copy.marketStatusOpen, {
        timeout: Date.parse(openAt) - Date.now() + OPEN_WAIT_MS,
      });
      const at2 = await adminMarketOf(admin, scheduled.id);
      expect(Date.parse(at2.openAt ?? '')).toBeGreaterThanOrEqual(Date.parse(openAt));
    } finally {
      await sendBackToDraft(admin, immediate.id);
      await sendBackToDraft(admin, scheduled.id);
    }
  });
});
