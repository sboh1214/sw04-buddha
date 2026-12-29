import { type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { copy } from '../src/copy';
import { fillBusinessInfo } from '../src/legal/business-info';
import { expectNoExcludedText, openPanel } from './acceptance';
import { deadlineOnCard, expectDeadlineLine } from './appeal';
import {
  adminAccount,
  createOpenMarket,
  expect,
  freshEmail,
  freshTag,
  meOf,
  placeOrder,
  sendOrder,
  signIn,
  signUp,
  test,
  switchNotificationCategoryOnScreen,
} from './helpers';

/**
 * 계정 제한 (#139, ADR-0085; owner decisions in ADR-0069 decision 1 #57-12…#57-15, decision 3 #37-8
 * and #37-9, decision 4 #139 and #140 rows), walked on the screens with two browsers — the member
 * and one operator, who does each step alone: the form, the last look, applied at once:
 *
 * - the operator restricts the member for 7 days from the member's page — one of the owner's eight
 *   reasons and a required explanation, a term picked (none by default), and the operators' memo
 *   (optional, owner decision 2026-10-23); the last look reads it back, and going back from it
 *   changes nothing; confirmed, the member's page lists it '진행 중' with the memo; the member sees
 *   the banner on MY 요약 and MY 설정 (the end and the way to 조치·신고 내역, no reason, no operator,
 *   no memo), a new 소개 is refused with the account restriction's sentence, the end and that way,
 *   clearing it stays open, a post goes up under no banner (an account restriction blocks no
 *   writing, #57-12, and its banner is MY 요약's and MY 설정's only — owner decision 2026-10-23), and
 *   조치·신고 내역 lists it with its reason, explanation, end and appeal deadline and no operator or
 *   memo; the operator's 조기 해제 then ends it, the banner goes and 조치·신고 내역 says '조기 해제됨'
 *   and the end it was given;
 * - from a reported post's page the operator restricts its author about that post: the pending
 *   report is resolved with it;
 * - with two account restrictions standing (무기한 and 7일), the operator brings the 무기한 one's end
 *   forward (감경) and then cancels it, each applied at once and shown in the member's 조치·신고 내역;
 * - an operator whose screen is behind — the restriction was cancelled by the other operator —
 *   is told so in the form, and nothing changes;
 * - with a writing restriction (#185) and an account restriction standing together, MY 요약 and
 *   MY 설정 show one banner with both titles and ends and one link, and the write page the writing
 *   restriction's alone — the one SanctionBanner keeping both owners' rules (ADR-0085 결과 5).
 *
 * On 조치·신고 내역 the guidance is the page's, once above the list, and an account restriction's
 * card gives its '이의 기한' from when it was given — unmoved by a 감경 or an early lift, gone once it
 * is cancelled (#186, ADR-0084 결과 5); no banner or refusal says anything of the appeal.
 *
 * Every rule's branch (the refusals, the triggers, the trading check, the privacy guard) is the
 * API's test (account-restrictions.controller.test.ts); the wording's is the web's unit tests
 * (lib/restriction.test.ts, lib/moderation.test.ts). Every restriction a test gives ends before it
 * does, and every report it files is processed.
 */

/** A post straight at the API with the context's cookie. */
async function postThroughApi(
  context: APIRequestContext,
  marketId: string,
  title: string,
  text: string,
): Promise<string> {
  const me = await meOf(context);
  const res = await context.post('/api/v1/posts', {
    data: {
      marketId,
      title,
      body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] },
      expectedAccountId: me.id,
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { data: { id: string } }).data.id;
}

/**
 * Opens `path` and waits until the member's own restrictions (`GET /me/moderation/restriction`,
 * read in the browser once the session is known) have answered and been drawn: the banner draws
 * nothing while they are read, so a check that it is absent proves nothing before it. The page
 * before is left for a blank one first, as restrictions.spec.ts does.
 */
async function gotoWithRestrictionRead(page: Page, path: string): Promise<void> {
  await page.goto('about:blank');
  const read = page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' &&
      new URL(response.url()).pathname === '/api/v1/me/moderation/restriction',
  );
  await page.goto(path);
  const response = await read;
  expect(response.status(), await response.text()).toBe(200);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

/** An instant as the screens write it in Korean time (`formatKst`'s rule, restrictions.spec.ts). */
function kst(iso: string): string {
  return new Intl.DateTimeFormat('ko-KR', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Seoul',
  })
    .formatToParts(new Date(iso))
    .map((part) =>
      part.type === 'dayPeriod'
        ? ({ AM: '오전', PM: '오후' }[part.value] ?? part.value)
        : part.value,
    )
    .join('');
}

/**
 * The appeal's guidance as 조치·신고 내역 words it, once above the actions (`copy.appealGuidance`,
 * #186), up to its email: never on a banner or a refusal (ADR-0084 결과 5's #139 item).
 */
const APPEAL_START = copy.appealGuidance.slice(0, copy.appealGuidance.indexOf('{{'));

/** A refusal's way to 조치·신고 내역 (`RefusalText`): the link under the end, no appeal sentence. */
async function expectModerationLink(refusal: Locator): Promise<void> {
  await expect(refusal.getByTestId('restricted-moderation-link')).toHaveAttribute(
    'href',
    '/my/moderation',
  );
  await expect(refusal).not.toContainText(APPEAL_START);
  await expect(refusal).not.toContainText('이의');
}

/** The `datetime-local` value of an instant in Korean time, as the admin's input reads it. */
function kstLocal(ms: number): string {
  const shifted = new Date(ms + 9 * 60 * 60 * 1_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${String(shifted.getUTCFullYear())}-${pad(shifted.getUTCMonth() + 1)}-` +
    `${pad(shifted.getUTCDate())}T${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`
  );
}

/** A restriction as the API answers it. */
interface Restriction {
  id: string;
  createdAt: string;
  endsAt: string | null;
}

/**
 * Sends the open form through its last look (`<dialog>-last`) and waits for the POST to `path` to
 * answer 200 with `data`.
 */
async function confirmDialog<T>(page: Page, dialog: string, path: string): Promise<T> {
  await page.getByTestId('moderation-submit').click();
  const answer = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && new URL(response.url()).pathname === path,
  );
  await page.getByTestId(`${dialog}-last-confirm`).click();
  const response = await answer;
  expect(response.status(), await response.text()).toBe(200);
  return ((await response.json()) as { data: T }).data;
}

test.describe('계정 제한', () => {
  test('운영자가 회원 화면에서 7일 계정 제한을 확인하면 곧바로 적용되어 회원의 MY 요약·MY 설정에 끝나는 때와 조치·신고 내역 링크의 띠가 보이고 새 소개는 거절되며 글은 올라가고, 대기 주문은 계정 제한으로 취소되고 새 매수·매도는 거절되되 지갑·이력·판정 이의는 열리며, 조치·신고 내역에 사유·설명·끝나는 때·이의 기한이 운영자 없이 보이며, 조기 해제하면 곧바로 끝난다 @ac189-9 @ac189-11', async ({
    admin,
    page,
    browser,
  }) => {
    const tag = freshTag();
    const market = await createOpenMarket(admin);
    await signUp(page, freshEmail());
    const member = await meOf(page.request);
    const bio = await page.request.put('/api/v1/me/bio', {
      data: { bio: `제한 전 소개 ${tag}`, expectedAccountId: member.id },
    });
    expect(bio.status(), await bio.text()).toBe(200);
    // #189 기준 9: an order resting before the restriction — a 지정가 YES buy of one at 30.
    const resting = (
      await placeOrder(page.request, market.id, crypto.randomUUID(), {
        outcome: 'YES',
        side: 'buy',
        timeInForce: 'gtc',
        limitPriceCoin: 30,
        qty: 1,
      })
    ).order;
    expect(resting.status).toBe('open');

    const operatorContext = await browser.newContext();
    try {
      // --- the operator, from the member's page: a term, a reason and the explanation are all
      // needed (#57-12 «정한 목록에서 하나 … 와 필수 설명»).
      const operator = await operatorContext.newPage();
      await signIn(operator, adminAccount.email, adminAccount.password);
      const operatorMe = await meOf(operator.request);
      await operator.goto(`/admin/moderation/users/${member.id}`);
      await operator.getByTestId('moderation-account-restrict').click();
      const dialog = operator.getByTestId('moderation-account-restrict-dialog');
      await expect(dialog).toContainText(copy.adminModerationAccountRestrictBody);
      await expect(
        dialog.locator('[data-testid^="moderation-term-"] [data-part="item-text"]'),
      ).toHaveText(['1일', '3일', '7일', '30일', copy.restrictionIndefinite]);
      await expect(dialog.getByTestId('moderation-reason').locator('option')).toHaveText([
        copy.adminModerationReasonPlaceholder,
        copy.reportReasonSpam,
        copy.reportReasonHarassment,
        copy.reportReasonPersonalInfo,
        copy.reportReasonImpersonation,
        copy.reportReasonCollusionManipulation,
        copy.reportReasonAbnormalTrading,
        copy.reportReasonMultiAccount,
        copy.reportReasonOther,
      ]);
      await operator.getByTestId('moderation-submit').click();
      await expect(dialog.getByTestId('moderation-term-error')).toHaveText(
        copy.errModerationTermRequired,
      );
      await expect(dialog).toContainText(copy.errModerationReasonRequired);
      await expect(dialog.getByTestId('moderation-text-error')).toHaveText(
        copy.errModerationAccountNoteRequired,
      );
      await operator.getByTestId('moderation-term-7').click();
      await operator.getByTestId('moderation-reason').selectOption('multi_account');
      const note = `한 사람이 여러 계정으로 거래했습니다 ${tag}`;
      await operator.getByTestId('moderation-note').fill(note);
      // The operators' memo: optional, for the operators, never the member's.
      await expect(dialog).toContainText(copy.adminModerationAccountMemoHint);
      const memo = `같은 기기에서 다섯 계정 ${tag}`;
      await operator.getByTestId('moderation-memo').fill(memo);
      // The last look reads back what was picked; going back from it sends nothing and keeps it.
      await operator.getByTestId('moderation-submit').click();
      const last = operator.getByRole('alertdialog', {
        name: copy.adminModerationAccountRestrictConfirmTitle,
      });
      await expect(last).toContainText(copy.adminModerationAccountRestrictConfirmBody);
      await expect(last).toContainText('7일');
      await expect(last).toContainText(note);
      await operator.getByTestId('moderation-account-restrict-dialog-last-cancel').click();
      await expect(last).toHaveCount(0);
      await expect(operator.getByTestId('moderation-note')).toHaveValue(note);
      await gotoWithRestrictionRead(page, '/my');
      await expect(page.getByTestId('my-sanction-banner')).toHaveCount(0);

      // Confirmed: in force at once, seven days of 24 hours from the restriction's time.
      const restriction = await confirmDialog<Restriction>(
        operator,
        'moderation-account-restrict-dialog',
        `/api/v1/admin/moderation/users/${member.id}/account-restriction`,
      );
      expect(Date.parse(restriction.endsAt!) - Date.parse(restriction.createdAt)).toBe(
        7 * 24 * 60 * 60 * 1_000,
      );
      const endsAt = restriction.endsAt!;
      await expect(operator.getByText(copy.adminModerationAccountRestricted)).toBeVisible();
      await expect(dialog).toHaveCount(0);

      // The member's page: the restriction, 진행 중, who gave it, and the memo.
      const row = operator
        .getByTestId('moderation-author-actions')
        .getByTestId(`moderation-action-${restriction.id}`);
      await expect(row.getByTestId('moderation-action-type')).toHaveText(
        copy.moderationActionAccountRestriction,
      );
      await expect(row.getByTestId('moderation-action-standing')).toHaveText(
        copy.restrictionStanding,
      );
      await expect(row.getByTestId('moderation-action-ends')).toContainText(kst(endsAt));
      await expect(row).toContainText(note);
      await expect(row).toContainText(operatorMe.profile.nickname);
      await expect(row.getByTestId('moderation-action-memo')).toContainText(memo);

      // --- the member: the banner on MY 요약 — its title, the end and the way to 내역, nothing
      // more: no reason, no explanation, no operator (#139 «건 운영자는 보이지 않는다»).
      await gotoWithRestrictionRead(page, '/my');
      const banner = page.getByTestId('my-sanction-banner');
      await expect(banner).toContainText(copy.restrictionAccountTitle);
      await expect(banner).not.toContainText(copy.restrictionWritingTitle);
      await expect(page.getByTestId('my-sanction-banner-account-ends')).toHaveText(
        `${copy.moderationEndsAt} ${kst(endsAt)}`,
      );
      await expect(page.getByTestId('my-sanction-banner-link')).toHaveAttribute(
        'href',
        '/my/moderation',
      );
      for (const hidden of [
        note,
        memo,
        copy.reportReasonMultiAccount,
        operatorMe.profile.nickname,
        APPEAL_START,
      ]) {
        await expect(banner).not.toContainText(hidden);
      }
      await expect(banner).not.toContainText('이의');

      // MY 설정: the same banner above the public items — its title, end and the way to 내역, no
      // appeal words (ADR-0084 결과 5) — and a new 소개 is refused with the account restriction's
      // sentence, its end and the way to 내역 — clearing it stays open (#37-9, decision 7).
      await gotoWithRestrictionRead(page, '/my/settings');
      const settingsBanner = page.getByTestId('settings-sanction-banner');
      await expect(settingsBanner).toContainText(copy.restrictionAccountTitle);
      await expect(page.getByTestId('settings-sanction-banner-account-ends')).toHaveText(
        `${copy.moderationEndsAt} ${kst(endsAt)}`,
      );
      await expect(page.getByTestId('settings-sanction-banner-link')).toHaveAttribute(
        'href',
        '/my/moderation',
      );
      await expect(settingsBanner).not.toContainText(APPEAL_START);
      await expect(settingsBanner).not.toContainText('이의');
      const bioInput = page.getByTestId('bio-input');
      await bioInput.fill(`제한 중 소개 ${tag}`);
      await page.getByTestId('bio-save').click();
      const bioNotice = page.getByTestId('bio-notice');
      await expect(bioNotice).toContainText(
        `${copy.errRestrictedAccountProfile}(${kst(endsAt)}${copy.restrictionUntil}).`,
      );
      await expect(bioNotice).toContainText(copy.errRestrictedClearAllowed);
      await expectModerationLink(bioNotice);
      await bioInput.fill('');
      await page.getByTestId('bio-save').click();
      await expect(page.getByText(copy.bioCleared)).toBeVisible();

      // 알림 수신 (#56, ADR-0162): a private setting, so it changes under the restriction as at
      // any time (ADR-0157 결과 6, ADR-0069 #37-9) — off and on again, each saved at once.
      await switchNotificationCategoryOnScreen(page, 'community', false);
      await switchNotificationCategoryOnScreen(page, 'community', true);

      // An account restriction blocks no writing (#57-12): a post goes up, under no banner — the
      // account restriction's is MY 요약's and MY 설정's only (owner decision 2026-10-23).
      await gotoWithRestrictionRead(page, `/community/write?market=${market.id}`);
      await expect(page.getByTestId('post-write-sanction-banner')).toHaveCount(0);
      await page.getByTestId('post-title-input').fill(`계정 제한 중 글 ${tag}`);
      await page.getByTestId('post-editor-content').click();
      await page.keyboard.type(`계정 제한 중 본문 ${tag}`);
      await page.getByTestId('post-submit').click();
      await expect(page).toHaveURL(/\/community\/posts\/[0-9a-f-]{36}$/);
      await expect(page.getByTestId('post-title')).toHaveText(`계정 제한 중 글 ${tag}`);

      // #189 기준 9 (D7, #57-12·#57-13·#57-14, ADR-0107 #119): the order that rested ended with the
      // restriction as 취소 완료(계정 제한), its lock back; a new buy and a sell — a new order too — are
      // refused as RESTRICTED, and the panel offers neither, saying why; the wallet, the trade
      // history and MY 판정 이의 stay open.
      await page.goto(`/my/orders/${resting.id}`);
      await expect(page.getByTestId('order-detail-status')).toHaveText(copy.orderStatusCancelled);
      await expect(page.getByTestId('order-detail-reason')).toHaveText(
        copy.orderCancelNameRestricted,
      );
      expect((await meOf(page.request)).balance.lockedCoin).toBe('0');
      for (const side of ['buy', 'sell'] as const) {
        const refused = await sendOrder(page.request, market.id, crypto.randomUUID(), {
          outcome: 'YES',
          side,
          timeInForce: 'gtc',
          limitPriceCoin: 30,
          qty: 1,
        });
        expect(refused.status(), await refused.text()).toBe(403);
        expect(((await refused.json()) as { error: { code: string } }).error.code).toBe(
          'RESTRICTED',
        );
      }
      await page.goto(`/markets/${market.slug}`);
      const panel = await openPanel(page, 'YES');
      await expect(panel.getByTestId('order-account-blocked')).toContainText(copy.orderRestricted);
      await expect(panel.getByTestId('order-side-sell')).toBeDisabled();
      await panel.getByTestId('order-qty').fill('1');
      await expect(panel.getByTestId('order-confirm-open')).toBeDisabled();
      await page.goto('/my/wallet');
      await expect(page.getByTestId('wallet-available')).toBeVisible();
      await expect(page.getByTestId('ledger-list')).toBeVisible();
      await page.goto(`/my/history?market=${market.id}`);
      await expect(
        page
          .getByTestId('my-order-history')
          .getByTestId(`portfolio-order-${resting.id}`)
          .getByTestId('portfolio-order-reason'),
      ).toHaveText(copy.orderCancelNameRestricted);
      await page.goto('/my/disputes');
      await expect(page.getByTestId('my-disputes-empty')).toBeVisible();
      await expectNoExcludedText(page);

      // 조치·신고 내역: the fact, the reason and explanation, the end and the appeal's deadline —
      // never who gave it, nor the memo (#139). How to appeal it is the page's, once above the list
      // (#186), and its card's line is its deadline alone: 14 days from when it was taken.
      await page.goto('/my/moderation');
      await expect(page.getByTestId('my-moderation-appeal')).toHaveText(
        fillBusinessInfo(copy.appealGuidance),
      );
      const item = page.getByTestId(`my-action-${restriction.id}`);
      await expect(item.getByTestId('my-action-type')).toHaveText(
        copy.moderationActionAccountRestriction,
      );
      await expect(item.getByTestId('my-action-standing')).toHaveText(copy.restrictionStanding);
      await expect(item.getByTestId('my-action-ends')).toContainText(kst(endsAt));
      await expect(item.getByTestId('my-action-reason')).toContainText(
        copy.reportReasonMultiAccount,
      );
      await expect(item.getByTestId('my-action-note')).toContainText(note);
      await expect(item.getByTestId('my-action-taken-value')).toHaveText(
        kst(restriction.createdAt),
      );
      const deadline = await deadlineOnCard(item);
      await expectDeadlineLine(item, deadline, false);
      await expect(item.getByTestId('my-action-subject')).toHaveCount(0);
      for (const hidden of [memo, operatorMe.profile.nickname]) {
        await expect(page.getByTestId('my-moderation')).not.toContainText(hidden);
      }

      // --- 조기 해제, by one operator too: the reason, the last look, over at once.
      await row.getByTestId('moderation-action-lift').click();
      const lift = operator.getByTestId('moderation-lift-dialog');
      await expect(lift).toContainText(copy.adminModerationAccountLiftBody);
      const liftReason = `소명을 받아들였습니다 ${tag}`;
      await operator.getByTestId('moderation-record').fill(liftReason);
      const lifted = await confirmDialog<Restriction>(
        operator,
        'moderation-lift-dialog',
        `/api/v1/admin/moderation/actions/${restriction.id}/lift`,
      );
      const liftedEnd = lifted.endsAt!;
      await expect(operator.getByText(copy.adminModerationAccountLifted)).toBeVisible();
      await expect(row.getByTestId('moderation-action-standing')).toHaveCount(0);
      await expect(row.getByTestId('moderation-end-change')).toContainText(
        `${copy.adminModerationEndChangeLift} · ${kst(endsAt)} →`,
      );
      await expect(row.getByTestId('moderation-end-change')).toContainText(liftReason);

      // --- the member: no banner; 조기 해제됨, the changed end and the end it was given.
      await gotoWithRestrictionRead(page, '/my');
      await expect(page.getByTestId('my-sanction-banner')).toHaveCount(0);
      await page.goto('/my/moderation');
      await expect(item.getByTestId('my-action-standing')).toHaveCount(0);
      await expect(item.getByTestId('my-action-end-change')).toHaveText(copy.moderationEndLifted);
      await expect(item.getByTestId('my-action-ends')).toContainText(kst(liftedEnd));
      await expect(item.getByTestId('my-action-original-ends')).toContainText(kst(endsAt));
      await expect(page.getByTestId('my-moderation')).not.toContainText(liftReason);
      // Lifted early, it stands as an action: the same deadline line (ADR-0084 결과 5).
      await expectDeadlineLine(item, deadline, false);
    } finally {
      await operatorContext.close();
    }
  });

  test('신고된 글의 운영 화면에서 그 글에 대한 작성자의 계정 제한을 확인하면 곧바로 적용되고 그 글의 신고가 조치함이 된다', async ({
    admin,
    // The post's reporter: an admin reports as anyone does (#45-10).
    otherAdmin,
    page,
    browser,
  }) => {
    const tag = freshTag();
    const market = await createOpenMarket(admin);
    await signUp(page, freshEmail());
    const member = await meOf(page.request);
    const postId = await postThroughApi(page.request, market.id, `신고된 글 ${tag}`, tag);
    const reporter = await meOf(otherAdmin);
    const report = await otherAdmin.post(`/api/v1/posts/${postId}/reports`, {
      data: { reason: 'spam', description: null, expectedAccountId: reporter.id },
    });
    expect(report.status(), await report.text()).toBe(201);

    const operatorContext = await browser.newContext();
    try {
      const operator = await operatorContext.newPage();
      await signIn(operator, adminAccount.email, adminAccount.password);
      const operatorMe = await meOf(operator.request);
      await operator.goto(`/admin/moderation/posts/${postId}`);
      await operator.getByTestId('moderation-account-restrict').click();
      const dialog = operator.getByTestId('moderation-account-restrict-dialog');
      // About this post by default: its pending report is resolved with it.
      await expect(
        dialog.getByRole('radio', { name: copy.adminModerationWarnSubjectThis }),
      ).toBeChecked();
      await operator.getByTestId('moderation-term-none').click();
      await operator.getByTestId('moderation-reason').selectOption('spam');
      await operator.getByTestId('moderation-note').fill(`같은 광고를 되풀이했습니다 ${tag}`);
      const restriction = await confirmDialog<Restriction>(
        operator,
        'moderation-account-restrict-dialog',
        `/api/v1/admin/moderation/users/${member.id}/account-restriction`,
      );
      expect(restriction.endsAt).toBeNull();
      await expect(operator.getByText(copy.adminModerationAccountRestricted)).toBeVisible();
      await expect(
        operator.getByTestId('moderation-reports-block').getByTestId('moderation-report-status'),
      ).toHaveText(copy.reportStatusActioned);
      await gotoWithRestrictionRead(page, '/my');
      await expect(page.getByTestId('my-sanction-banner')).toContainText(
        copy.restrictionAccountTitle,
      );

      // It ends before the test does.
      const ended = await admin.post(`/api/v1/admin/moderation/actions/${restriction.id}/cancel`, {
        data: { reason: `시험 정리 ${tag}`, expectedAccountId: operatorMe.id },
      });
      expect(ended.status(), await ended.text()).toBe(200);
    } finally {
      await operatorContext.close();
    }
  });

  test('감경과 취소도 운영자 한 명이 확인하면 곧바로 적용되고, 화면이 늦은 운영자의 해제는 거절된다', async ({
    admin,
    // Cancels a restriction while this operator's screen still offers its 조기 해제.
    otherAdmin,
    page,
    browser,
  }) => {
    const tag = freshTag();
    await signUp(page, freshEmail());
    const member = await meOf(page.request);
    const adminMe = await meOf(admin);
    const otherMe = await meOf(otherAdmin);
    // Two account restrictions stand: 무기한 and 7일.
    const restrict = async (days: number | null): Promise<Restriction> => {
      const res = await admin.post(
        `/api/v1/admin/moderation/users/${member.id}/account-restriction`,
        {
          headers: { 'Idempotency-Key': crypto.randomUUID() },
          data: {
            reason: 'abnormal_trading',
            note: `이상 거래가 있었습니다 ${tag}`,
            days,
            subject: null,
            expectedAccountId: adminMe.id,
          },
        },
      );
      expect(res.status(), await res.text()).toBe(200);
      return ((await res.json()) as { data: Restriction }).data;
    };
    const indefinite = await restrict(null);
    const week = await restrict(7);

    const operatorContext = await browser.newContext();
    try {
      const operator = await operatorContext.newPage();
      await signIn(operator, adminAccount.email, adminAccount.password);
      await operator.goto(`/admin/moderation/users/${member.id}`);
      const rowOf = (action: Restriction) =>
        operator
          .getByTestId('moderation-author-actions')
          .getByTestId(`moderation-action-${action.id}`);
      const row = rowOf(indefinite);

      // --- 감경 of the 무기한 one: to two days on, with a reason; the last look names which.
      await row.getByTestId('moderation-action-shorten').click();
      const shorten = operator.getByTestId('moderation-shorten-dialog');
      await expect(shorten).toContainText(copy.adminModerationShortenBody);
      const local = kstLocal(Date.now() + 2 * 24 * 60 * 60 * 1_000);
      const newEnd = new Date(`${local}:00+09:00`).toISOString();
      await operator.getByTestId('moderation-end').fill(local);
      await operator.getByTestId('moderation-record').fill(`이의를 일부 받아들였습니다 ${tag}`);
      await confirmDialog<Restriction>(
        operator,
        'moderation-shorten-dialog',
        `/api/v1/admin/moderation/actions/${indefinite.id}/shorten`,
      );
      await expect(operator.getByText(copy.adminModerationShortened)).toBeVisible();
      await expect(row.getByTestId('moderation-action-ends')).toContainText(kst(newEnd));
      await expect(row.getByTestId('moderation-end-change')).toContainText(
        `${copy.adminModerationEndChangeShorten} · ${copy.restrictionIndefinite} → ${kst(newEnd)}`,
      );
      // The member reads 감경됨, and the '이의 기한' its card had: a 감경 brings the end forward,
      // not when it was taken (ADR-0084 결과 5).
      await page.goto('/my/moderation');
      const card = page.getByTestId(`my-action-${indefinite.id}`);
      await expect(card.getByTestId('my-action-end-change')).toHaveText(
        copy.moderationEndShortened,
      );
      await expect(card.getByTestId('my-action-taken-value')).toHaveText(kst(indefinite.createdAt));
      await expectDeadlineLine(card, await deadlineOnCard(card), false);

      // --- 조치 취소 of the same restriction: cancelled at once.
      await row.getByTestId('moderation-action-cancel').click();
      const cancel = operator.getByTestId('moderation-cancel-dialog');
      await expect(cancel).toContainText(copy.adminModerationAccountCancelBody);
      await operator.getByTestId('moderation-record').fill(`이의를 받아들였습니다 ${tag}`);
      await confirmDialog<Restriction>(
        operator,
        'moderation-cancel-dialog',
        `/api/v1/admin/moderation/actions/${indefinite.id}/cancel`,
      );
      await expect(row.getByTestId('moderation-action-cancelled')).toHaveText(
        copy.moderationCancelled,
      );

      // --- The other operator cancels the 7일 one while this screen still offers its 조기 해제: the
      // refusal is said in the form, and nothing changes.
      await rowOf(week).getByTestId('moderation-action-lift').click();
      await operator.getByTestId('moderation-record').fill(`늦은 해제 ${tag}`);
      const cancelled = await otherAdmin.post(
        `/api/v1/admin/moderation/actions/${week.id}/cancel`,
        { data: { reason: `시험 정리 ${tag}`, expectedAccountId: otherMe.id } },
      );
      expect(cancelled.status(), await cancelled.text()).toBe(200);
      await operator.getByTestId('moderation-submit').click();
      await operator.getByTestId('moderation-lift-dialog-last-confirm').click();
      await expect(operator.getByTestId('moderation-error')).toHaveText(
        copy.errModerationCancelled,
      );
      await expect(rowOf(week).getByTestId('moderation-action-cancelled')).toHaveText(
        copy.moderationCancelled,
      );

      // Cancelled: nothing left to appeal, no deadline line (ADR-0081 7-17), and no banner.
      await page.goto('/my/moderation');
      await expect(card.getByTestId('my-action-cancelled')).toBeVisible();
      await expect(card.getByTestId('my-action-appeal')).toHaveCount(0);
      await gotoWithRestrictionRead(page, '/my');
      await expect(page.getByTestId('my-sanction-banner')).toHaveCount(0);
    } finally {
      await operatorContext.close();
    }
  });

  test('작성 제한과 계정 제한이 함께 서 있으면 MY 요약·MY 설정의 한 띠에 둘의 제목과 끝나는 때가 보이고 조치·신고 내역 링크는 하나이며, 글쓰기 화면의 띠에는 작성 제한만 보인다', async ({
    admin,
    page,
  }) => {
    // The one SanctionBanner keeps both owners' rules (ADR-0085 결과 5): MY 요약 and MY 설정 speak of
    // every standing restriction — each its title and end, one link, no appeal words (#186 답 3) —
    // and the write page of the writing restriction alone (owner decision 2026-10-23 답 10: the
    // account restriction refuses no post, #57-12).
    const tag = freshTag();
    const market = await createOpenMarket(admin);
    await signUp(page, freshEmail());
    const member = await meOf(page.request);
    const operator = await meOf(admin);
    const given = await admin.post(
      `/api/v1/admin/moderation/users/${member.id}/writing-restriction`,
      { data: { reason: 'spam', note: null, days: 1, expectedAccountId: operator.id } },
    );
    expect(given.status(), await given.text()).toBe(200);
    const writing = ((await given.json()) as { data: Restriction }).data;
    const restricted = await admin.post(
      `/api/v1/admin/moderation/users/${member.id}/account-restriction`,
      {
        headers: { 'Idempotency-Key': crypto.randomUUID() },
        data: {
          reason: 'multi_account',
          note: `여러 계정 ${tag}`,
          days: 7,
          subject: null,
          expectedAccountId: operator.id,
        },
      },
    );
    expect(restricted.status(), await restricted.text()).toBe(200);
    const account = ((await restricted.json()) as { data: Restriction }).data;
    try {
      for (const [path, testId] of [
        ['/my', 'my-sanction-banner'],
        ['/my/settings', 'settings-sanction-banner'],
      ] as const) {
        await gotoWithRestrictionRead(page, path);
        const banner = page.getByTestId(testId);
        // The writing restriction first, then the account restriction (RESTRICTION_KINDS).
        const items = banner.locator('[data-testid$="-restriction"]');
        await expect(items).toHaveCount(2);
        await expect(items.nth(0)).toHaveAttribute('data-testid', `${testId}-restriction`);
        await expect(items.nth(0)).toContainText(copy.restrictionWritingTitle);
        await expect(items.nth(1)).toHaveAttribute('data-testid', `${testId}-account-restriction`);
        await expect(items.nth(1)).toContainText(copy.restrictionAccountTitle);
        await expect(page.getByTestId(`${testId}-ends`)).toHaveText(
          `${copy.moderationEndsAt} ${kst(writing.endsAt!)}`,
        );
        await expect(page.getByTestId(`${testId}-account-ends`)).toHaveText(
          `${copy.moderationEndsAt} ${kst(account.endsAt!)}`,
        );
        await expect(page.getByTestId(`${testId}-link`)).toHaveCount(1);
        await expect(banner.getByRole('link')).toHaveCount(1);
        await expect(banner).not.toContainText('이의');
      }
      // The write page: the writing restriction's title and end alone.
      await gotoWithRestrictionRead(page, `/community/write?market=${market.id}`);
      const writeBanner = page.getByTestId('post-write-sanction-banner');
      await expect(writeBanner).toContainText(copy.restrictionWritingTitle);
      await expect(page.getByTestId('post-write-sanction-banner-ends')).toHaveText(
        `${copy.moderationEndsAt} ${kst(writing.endsAt!)}`,
      );
      await expect(writeBanner).not.toContainText(copy.restrictionAccountTitle);
      await expect(page.getByTestId('post-write-sanction-banner-account-restriction')).toHaveCount(
        0,
      );
      await expect(writeBanner).not.toContainText(kst(account.endsAt!));
      await expect(writeBanner).not.toContainText('이의');
    } finally {
      // Both end before the test does.
      for (const { id } of [writing, account]) {
        const lifted = await admin.post(`/api/v1/admin/moderation/actions/${id}/lift`, {
          data: { reason: `시험 정리 ${tag}`, expectedAccountId: operator.id },
        });
        expect(lifted.status(), await lifted.text()).toBe(200);
      }
    }
  });
});
