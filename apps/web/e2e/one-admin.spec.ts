import type { AdminMarket, AdminTreasury, MyRestriction, TreasuryIssueWrite } from '@buddha/shared';
import type { Page } from '@playwright/test';
import { copy } from '../src/copy';
import {
  accountIdOf,
  adminAccount,
  changeReleaseSettingAs,
  dataOf,
  expect,
  fillRuleItemInputs,
  fillTimeInputs,
  freshEmail,
  freshTag,
  judgementEvidenceLink,
  kstLocalOf,
  leaveNoJudgement,
  leaveNoSupplement,
  marketCategoryOf,
  meOf,
  pickAssignedAdmin,
  releaseSettingItem,
  REVIEW_CHECKLIST,
  ruleItemsFor,
  sendBackToDraft,
  signIn,
  signUp,
  TEST_MARKET_LIQUIDITY,
  timesFor,
  tradeOnce,
  waitForOpen,
  workerProbeDisabled,
} from './helpers';
import { test } from './treasury-fixture';

/**
 * 관리자 한 명 (ADR-0219): one admin account runs the service from the screens, start to end, and no
 * step waits for another admin — a release setting, a treasury issuance, a market from its draft
 * through 검수, 일시 중단·재개, 규칙 보충 and 조기 마감 to its 잠정 결과, and a member's restriction and
 * release. Each screen's rules are its own spec's; this one shows that the whole way is one admin's.
 *
 * The setting it changes, Claude's daily cap, is read by nothing while generation is off
 * (global-setup.ts) and is put back. The market is left 잠정 결과: the worker confirms and settles it.
 */

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const SETTING = 'claude.daily_usd';
const TREASURY = '/api/v1/admin/treasury';

/**
 * Lets the page's toasts go before the next press: a toast pauses while the pointer rests on the
 * stack, and on a phone the stack covers the panel's buttons.
 */
async function letToastsGo(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await expect(page.locator('[data-scope="toast"][data-part="root"]')).toHaveCount(0);
}

/** 거래 일시 중단 on the market's detail, with its public note and the next notice an hour on. */
async function pauseOnScreen(page: Page, reason: 'ledger_failure' | 'basis_change', note: string) {
  await letToastsGo(page);
  await page.getByTestId('market-pause-start').click();
  const dialog = page.getByTestId('market-pause-dialog');
  await dialog.getByTestId(`market-pause-reason-${reason}`).click();
  await dialog.getByTestId('market-pause-note').fill(note);
  await dialog
    .getByTestId('market-pause-next-notice-at')
    .fill(kstLocalOf(new Date(Date.now() + 60 * MINUTE_MS).toISOString()));
  await dialog.getByTestId('market-pause-public-note-confirmed').click();
  await dialog.getByTestId('market-pause-dialog-confirm').click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('market-detail-status')).toHaveText(copy.marketStatusPaused);
}

test('관리자 한 명이 다른 관리자 없이 설정과 금고, 시장의 초안부터 잠정 결과까지, 회원의 제한과 해제를 모두 화면에서 처리한다', async ({
  admin,
  browser,
  page,
}) => {
  test.skip(workerProbeDisabled(), 'WORKER_HEALTH_PORT=0: no worker probe to wait on');
  test.slow(); // every step of a market, one after the other
  const operator = await meOf(admin);
  const tag = freshTag();
  const setting = await releaseSettingItem(admin, SETTING);
  let marketId: string | undefined;
  const read = async (id: string) =>
    dataOf<AdminMarket>(await admin.get(`/api/v1/admin/markets/${id}`));
  const memberContext = await browser.newContext();

  try {
    await signIn(page, adminAccount.email, adminAccount.password);

    await test.step('출시 설정 하나를 바꾼다', async () => {
      const cap = setting.value === 4.5 ? 4 : 4.5;
      await page.goto('/admin/settings');
      await page.getByTestId(`release-setting-edit-${SETTING}`).click();
      const dialog = page.getByTestId('release-setting-dialog');
      await dialog.getByTestId('release-setting-status-approved').click();
      await dialog.getByTestId('release-setting-value-input').fill(String(cap));
      await dialog.getByTestId('release-setting-reason').fill(`한 관리자의 하루 상한 ${tag}`);
      await dialog.getByTestId('release-setting-next').click();
      await dialog.getByTestId('release-setting-submit').click();
      await expect(dialog).toHaveCount(0);
      expect(await releaseSettingItem(admin, SETTING)).toMatchObject({
        status: 'approved',
        value: cap,
      });
    });

    await test.step('금고에 Coin을 발행한다', async () => {
      const before = await dataOf<AdminTreasury>(await admin.get(TREASURY));
      await page.goto('/admin/treasury');
      await page.getByTestId('treasury-issue-open').click();
      const dialog = page.getByTestId('treasury-issue-dialog');
      const confirm = dialog.getByTestId('treasury-issue-dialog-confirm');
      await dialog.getByTestId('treasury-issue-amount').fill('1000');
      await dialog.getByTestId('treasury-issue-reason').fill(`한 관리자의 발행 ${tag}`);
      await confirm.click();
      await dialog.getByTestId('treasury-issue-check').click();
      const answered = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname === `${TREASURY}/issuances`,
      );
      await confirm.click();
      const response = await answered;
      expect(response.status()).toBe(200);
      const { data } = (await response.json()) as { data: TreasuryIssueWrite };
      expect(data.issuance).toMatchObject({ amountCoin: '1000', issuedBy: { id: operator.id } });
      await expect(dialog).toHaveCount(0);
      expect(BigInt(data.treasury.issuedCoin) - BigInt(before.issuedCoin)).toBe(1000n);
    });

    const items = ruleItemsFor(tag);
    const id = await test.step('초안을 쓰고 유동성을 정한다', async () => {
      const closeAt = new Date(Date.now() + DAY_MS).toISOString();
      await page.goto('/admin/markets');
      await page.getByTestId('market-title').fill(`E2E 시장 ${tag}`);
      await page.getByTestId('market-slug').fill(`e2e-${tag}`);
      const { leaf } = await marketCategoryOf(admin, 0);
      await page.getByTestId('market-category').selectOption(String(leaf.id));
      await page.getByTestId('market-tags-input').fill(tag);
      await page.getByTestId('market-tags-input').press('Enter');
      await fillRuleItemInputs(page, items);
      await fillTimeInputs(page, { ...timesFor(closeAt, items.eventDeadline), closeAt });
      await pickAssignedAdmin(page, admin);
      await page.getByTestId('market-create').click();
      await expect(page).toHaveURL(/\/admin\/markets\/[0-9a-f-]{36}$/);
      marketId = page.url().split('/').at(-1)!;

      await letToastsGo(page);
      await page.getByTestId('market-liquidity-edit').click();
      for (const [field, value] of Object.entries(TEST_MARKET_LIQUIDITY)) {
        await page.getByTestId(`market-liquidity-input-${field}`).fill(String(value));
      }
      await page.getByTestId('market-liquidity-reason').fill(`한 관리자의 유동성 ${tag}`);
      await page.getByTestId('market-liquidity-dialog-confirm').click();
      await expect(page.getByTestId('market-liquidity-current-version')).toContainText('1');
      return marketId;
    });

    await test.step('검수에 제출하고 직접 승인하면 시장이 열린다', async () => {
      await letToastsGo(page);
      await page.getByTestId('market-review-submit').click();
      await expect(page.getByTestId('market-detail-status')).toHaveText(copy.marketStatusReview);
      await page.getByTestId('market-review-screen-link').click();
      await expect(page).toHaveURL(`/admin/markets/reviews/${id}`);
      await letToastsGo(page);
      await page.getByTestId('market-review-approve').click();
      const dialog = page.getByTestId('market-review-approve-dialog');
      for (const item of REVIEW_CHECKLIST) {
        await dialog.getByTestId(`market-review-check-${item}`).click();
      }
      await dialog.getByTestId('market-review-approve-reason').fill(`규칙을 확인했습니다 ${tag}`);
      // Its scheduled open has passed, so the 공개 방식 is 즉시: the worker opens it.
      await dialog.getByTestId('market-review-approve-dialog-confirm').click();
      await expect(dialog).toHaveCount(0);
      await waitForOpen(admin, id);
      await page.goto(`/admin/markets/${id}`);
      await expect(page.getByTestId('market-detail-status')).toHaveText(copy.marketStatusOpen);
    });

    // A market with no fill of a member is cancelled at its early close, not judged (#20).
    await tradeOnce(admin, id);

    await test.step('일시 중단하고 재개한다', async () => {
      await pauseOnScreen(page, 'ledger_failure', `원장을 확인하고 있습니다 ${tag}`);
      await letToastsGo(page);
      await page.getByTestId('market-pause-decide').click();
      const dialog = page.getByTestId('market-pause-decide-dialog');
      await dialog.getByTestId('market-pause-decide-path-resume').click();
      await dialog.getByTestId('market-pause-decide-reason').fill(`원장을 확인했습니다 ${tag}`);
      await dialog.getByTestId('market-pause-decide-dialog-confirm').click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId('market-detail-status')).toHaveText(copy.marketStatusOpen);
    });

    await test.step('규칙 보충을 요청하고 직접 승인한다', async () => {
      const description = `${items.description ?? ''} 배경을 보충했습니다.`;
      await letToastsGo(page);
      await page.getByTestId('market-supplement-request').click();
      const form = page.getByTestId('market-supplement-form');
      await form.getByTestId('market-description').fill(description);
      await form.getByTestId('market-supplement-reason').fill(`배경을 보충합니다 ${tag}`);
      await form.getByTestId('market-supplement-impact').fill(`정산에 영향이 없습니다 ${tag}`);
      await form.getByTestId('market-supplement-submit').click();
      await expect(form).toHaveCount(0);
      await expect(page.getByTestId('market-supplement-pending')).toBeVisible();
      expect((await read(id)).ruleVersion).toBe(1);

      await letToastsGo(page);
      await page.getByTestId('market-supplement-approve').click();
      const dialog = page.getByTestId('market-supplement-approve-dialog');
      await dialog.getByTestId('market-supplement-approve-reason').fill(`보충을 확인 ${tag}`);
      await dialog.getByTestId('market-supplement-approve-dialog-confirm').click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId('market-supplement-pending')).toHaveCount(0);
      expect(await read(id)).toMatchObject({ ruleVersion: 2, description });
    });

    await test.step('다시 일시 중단해 조기 마감한다', async () => {
      await pauseOnScreen(page, 'basis_change', `일정이 앞당겨졌습니다 ${tag}`);
      await letToastsGo(page);
      await page.getByTestId('market-pause-decide').click();
      const dialog = page.getByTestId('market-pause-decide-dialog');
      await dialog.getByTestId('market-pause-decide-review-judgeable').click();
      await dialog.getByTestId('market-pause-decide-path-early_close').click();
      await dialog.getByTestId('market-pause-decide-reason').fill(`판정할 수 있습니다 ${tag}`);
      await dialog.getByTestId('market-pause-decide-dialog-confirm').click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId('market-detail-status')).toHaveText(copy.marketStatusClosed);
    });

    await test.step('판정을 등록하고 직접 승인하면 잠정 결과가 공개된다', async () => {
      await letToastsGo(page);
      await page.getByTestId('market-judgement-register').click();
      const form = page.getByTestId('market-judgement-form');
      await form.getByTestId('market-judgement-result-yes').click();
      await form.getByTestId('market-judgement-source-0').click();
      await form.getByTestId('market-judgement-link-0').fill(judgementEvidenceLink(id));
      await form
        .getByTestId('market-judgement-collected-at')
        .fill(kstLocalOf(new Date(Date.now() - 5 * MINUTE_MS).toISOString()));
      await form.getByTestId('market-judgement-description').fill(`발표를 확인했습니다 ${tag}`);
      await form.getByTestId('market-judgement-confirm-conflict').click();
      await form.getByTestId('market-judgement-submit').click();
      await expect(form).toHaveCount(0);
      await expect(page.getByTestId('market-judgement-pending-result')).toHaveText(copy.yes);

      await letToastsGo(page);
      await page.getByTestId('market-judgement-approve').click();
      const dialog = page.getByTestId('market-judgement-approve-dialog');
      await dialog.getByTestId('market-judgement-approve-reason').fill(`증거를 확인 ${tag}`);
      // Before the scheduled judgement: the event deadline is confirmed too.
      await dialog.getByTestId('market-judgement-approve-confirm-deadline').click();
      await dialog.getByTestId('market-judgement-approve-confirm-conflict').click();
      await dialog.getByTestId('market-judgement-approve-dialog-confirm').click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId('market-detail-status')).toHaveText(
        copy.marketStatusProvisional,
      );
    });

    // The market's record names this admin alone; the open is the worker's, with no actor.
    const judged = await read(id);
    expect(judged.judgement.current).toMatchObject({
      result: 'YES',
      registeredBy: { id: operator.id },
      approvedBy: { id: operator.id },
    });
    const byAdmin = judged.events.filter(({ actorId }) => actorId !== null);
    expect(new Set(byAdmin.map(({ actorId }) => actorId))).toEqual(new Set([operator.id]));
    expect(byAdmin.map(({ type }) => type)).toEqual(
      expect.arrayContaining([
        'created',
        'submitted',
        'approved',
        'paused',
        'resumed',
        'rules_supplemented',
        'closed',
        'provisional',
      ]),
    );

    await test.step('회원의 계정을 제한하고 해제한다', async () => {
      const memberPage = await memberContext.newPage();
      await signUp(memberPage, freshEmail());
      const memberId = await accountIdOf(memberPage.request);
      const restrictionOf = async () =>
        (
          await dataOf<MyRestriction>(
            await memberPage.request.get('/api/v1/me/moderation/restriction'),
          )
        ).accountRestriction;
      await page.goto(`/admin/moderation/users/${memberId}`);
      await page.getByTestId('moderation-account-restrict').click();
      await page.getByTestId('moderation-term-7').click();
      await page.getByTestId('moderation-reason').selectOption('multi_account');
      await page.getByTestId('moderation-note').fill(`여러 계정으로 거래했습니다 ${tag}`);
      await page.getByTestId('moderation-submit').click();
      await page.getByTestId('moderation-account-restrict-dialog-last-confirm').click();
      await expect(page.getByTestId('moderation-account-restrict-dialog')).toHaveCount(0);
      const standing = page
        .getByTestId('moderation-author-actions')
        .getByTestId('moderation-action-standing');
      await expect(standing).toHaveText(copy.restrictionStanding);
      expect(await restrictionOf()).toMatchObject({ kind: 'account' });

      await letToastsGo(page);
      await page.getByTestId('moderation-action-lift').click();
      await page.getByTestId('moderation-record').fill(`소명을 받아들였습니다 ${tag}`);
      await page.getByTestId('moderation-submit').click();
      await page.getByTestId('moderation-lift-dialog-last-confirm').click();
      await expect(page.getByTestId('moderation-lift-dialog')).toHaveCount(0);
      await expect(standing).toHaveCount(0);
      expect(await restrictionOf()).toBeNull();
    });
  } finally {
    await changeReleaseSettingAs(admin, SETTING, {
      status: setting.status,
      value: setting.value,
      reason: 'e2e: 하루 상한 되돌리기',
    });
    if (marketId !== undefined) {
      await sendBackToDraft(admin, marketId);
      await leaveNoSupplement(admin, marketId);
      await leaveNoJudgement(admin, marketId);
    }
    await memberContext.close();
  }
});
