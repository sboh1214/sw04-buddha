import type { APIResponse, Page, Response } from '@playwright/test';
import {
  formatCoin,
  type AdminTreasury,
  type TreasuryIssuance,
  type TreasuryIssueWrite,
} from '@buddha/shared';
import { accountIdOf, adminAccount, expect, signIn, switchMeThenSessionTo } from './helpers';
import { test } from './treasury-fixture';

const ROOT = '/api/v1/admin/treasury';
async function dataOf<T>(response: APIResponse | Response): Promise<T> {
  expect(response.ok(), `Expected success at ${new URL(response.url()).pathname}`).toBe(true);
  return ((await response.json()) as { data: T }).data;
}
const isIssue = (method: string, url: string) =>
  method === 'POST' && new URL(url).pathname === `${ROOT}/issuances`;
/** Fills the first step, whose button only ever opens the confirm step. */
async function fillIssue(page: Page, amountCoin: string, reason: string) {
  await page.getByTestId('treasury-issue-open').click();
  const dialog = page.getByTestId('treasury-issue-dialog');
  const confirm = dialog.getByTestId('treasury-issue-dialog-confirm');
  await expect(dialog).toBeVisible();
  await expect(confirm).toBeDisabled();
  await expect(dialog.getByTestId('treasury-issue-amount')).toBeFocused();
  await dialog.getByTestId('treasury-issue-amount').fill('1.5');
  await dialog.getByTestId('treasury-issue-reason').fill(reason);
  await expect(confirm).toBeDisabled();
  await dialog.getByTestId('treasury-issue-amount').fill(amountCoin);
  await confirm.click();
  await expect(dialog.getByTestId('treasury-issue-amount-fact')).toContainText(
    formatCoin(BigInt(amountCoin)),
  );
  await expect(dialog.getByTestId('treasury-issue-reason-fact')).toContainText(reason);
  await expect(confirm).toBeDisabled();
  return { dialog, confirm };
}

test.describe('금고 발행 (#129)', () => {
  test('관리자 한 명이 금액과 사유를 다시 확인하면 두 번 눌러도 한 번만 발행되고, 조회가 실패해도 완료를 보존한다', async ({
    page,
    admin,
    request,
  }) => {
    const operatorId = await accountIdOf(admin);
    const before = await dataOf<AdminTreasury>(await admin.get(ROOT));
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto('/admin/treasury');
    const reason = `비공개 금고 발행 근거 ${test.info().testId}`;
    const { dialog, confirm } = await fillIssue(page, '1234', reason);

    // Going back keeps what was typed, and the confirm step must be ticked again.
    await dialog.getByTestId('treasury-issue-edit').click();
    await expect(dialog.getByTestId('treasury-issue-amount')).toHaveValue('1234');
    await expect(dialog.getByTestId('treasury-issue-reason')).toHaveValue(reason);
    await confirm.click();
    await expect(confirm).toBeDisabled();
    await dialog.getByTestId('treasury-issue-check').click();
    await expect(confirm).toBeEnabled();

    let failedReads = 0;
    const isTreasury = (url: URL) => url.pathname === ROOT || url.pathname.startsWith(`${ROOT}/`);
    await page.route(isTreasury, (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      failedReads += 1;
      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'INTERNAL', message: 'unavailable' } }),
      });
    });
    const answered = page.waitForResponse((r) => isIssue(r.request().method(), r.url()));
    await confirm.dblclick();
    const result = await answered;
    const body = result.request().postDataJSON() as Record<string, unknown>;
    expect(body).toEqual({ expectedAccountId: operatorId, amountCoin: '1234', reason });
    const write = await dataOf<TreasuryIssueWrite>(result);
    expect(write.issuance).toMatchObject({
      amountCoin: '1234',
      reason,
      issuedBy: { id: operatorId },
    });
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId('treasury-issuedCoin')).toContainText(
      formatCoin(BigInt(write.treasury.issuedCoin)),
    );
    await expect(page.getByTestId(`treasury-issuance-${write.issuance.id}`)).toContainText(reason);
    await expect.poll(() => failedReads).toBeGreaterThan(0);

    // The same key answers the first issuance; another amount under it is refused.
    const key = result.request().headers()['idempotency-key']!;
    const again = (data: Record<string, unknown>) =>
      admin.post(`${ROOT}/issuances`, { headers: { 'Idempotency-Key': key }, data });
    expect((await dataOf<TreasuryIssueWrite>(await again(body))).issuance).toEqual(write.issuance);
    expect((await again({ ...body, amountCoin: '1235' })).status()).toBe(409);

    await page.unroute(isTreasury);
    await page.reload();
    await expect(page.getByTestId(`treasury-issuance-${write.issuance.id}`)).toContainText(reason);
    const issued = await dataOf<TreasuryIssuance[]>(await admin.get(`${ROOT}/history`));
    expect(issued.filter((row) => row.reason === reason)).toHaveLength(1);
    expect(
      BigInt((await dataOf<AdminTreasury>(await admin.get(ROOT))).issuedCoin) -
        BigInt(before.issuedCoin),
    ).toBe(1234n);
    expect((await request.get(ROOT)).status()).toBe(401);
    const anonymousPage = await request.get('/admin/treasury');
    expect(await anonymousPage.text()).not.toContain(reason);
  });

  test('확인 단계에서 화면 계정이 바뀌면 이전 관리자의 작성 내용을 발행 없이 폐기한다', async ({
    page,
    admin,
    // The tab's session turns to another admin while the dialog is open.
    otherAdmin,
  }) => {
    const otherId = await accountIdOf(otherAdmin);
    const reason = `계정 전환 때 폐기할 사유 ${test.info().testId}`;
    const issues: string[] = [];
    page.on('request', (sent) => {
      if (isIssue(sent.method(), sent.url())) issues.push(sent.url());
    });
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.clock.install();
    await page.goto('/admin/treasury');
    const { dialog } = await fillIssue(page, '31', reason);
    await dialog.getByTestId('treasury-issue-check').click();
    await switchMeThenSessionTo(
      page,
      { id: otherId, cookies: (await otherAdmin.storageState()).cookies },
      async () => {
        await expect(dialog).toHaveCount(0);
      },
    );
    await page.getByTestId('treasury-issue-open').click();
    await expect(page.getByTestId('treasury-issue-amount')).toHaveValue('');
    await expect(page.getByTestId('treasury-issue-reason')).toHaveValue('');
    await page.getByTestId('treasury-issue-dialog-cancel').click();
    expect(issues).toEqual([]);
    const issued = await dataOf<TreasuryIssuance[]>(await admin.get(`${ROOT}/history`));
    expect(issued.filter((row) => row.reason === reason)).toEqual([]);
  });
});
