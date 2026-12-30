import type { APIResponse } from '@playwright/test';
import type { AdminClassifiableFill, Fill, Market } from '@buddha/shared';
import { copy } from '../src/copy';
import {
  adminAccount,
  createOpenMarket,
  expect,
  helperTraders,
  meOf,
  signIn,
  subscribed,
  test,
  tradeOnce,
} from './helpers';
const dataOf = async <T>(response: APIResponse): Promise<T> => {
  expect(response.ok(), `${response.url()}: ${response.status()} ${await response.text()}`).toBe(
    true,
  );
  return ((await response.json()) as { data: T }).data;
};

test('고정 체결 분류는 관리자 한 명의 확인으로 바로 참가자만 갱신하고 늦은 조회 실패에도 완료 사실과 공개 경계를 보존한다', async ({
  admin,
  page,
  browser,
  baseURL,
  request,
}) => {
  test.slow();
  await helperTraders(admin);
  const market = await createOpenMarket(admin);
  await tradeOnce(admin, market.id);
  const fills = await dataOf<Fill[]>(await request.get(`/api/v1/markets/${market.id}/fills`));
  expect(fills).toHaveLength(1);
  const fill = fills[0]!;
  const path = `/api/v1/admin/fills/${fill.id}`;
  const before = await dataOf<Market>(await request.get(`/api/v1/markets/${market.id}`));
  expect(before.traderCount).toBe(2);
  const viewerContext = await browser.newContext({
    baseURL,
    viewport: page.viewportSize() ?? undefined,
  });
  try {
    const viewer = await viewerContext.newPage();
    const ready = subscribed(viewer, market.id);
    await viewer.goto(`/markets/${market.slug}`);
    await ready;
    await expect(viewer.getByTestId('market-detail-traders')).toHaveText(`${copy.marketTraders} 2`);
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto(`/admin/fills/${fill.id}`);
    await page.getByRole('button', { name: copy.classificationsMark, exact: true }).click();
    const dialog = page.getByTestId('classification-dialog');
    const confirm = dialog.getByTestId('classification-dialog-confirm');
    await expect(confirm).toBeDisabled();
    const privateReason = `분류비공개근거${market.tag}`;
    await dialog.getByTestId('classification-reason').fill(privateReason);
    await expect(confirm).toBeEnabled();
    const failedRead = (url: URL) => url.pathname.startsWith(path);
    await page.route(failedRead, (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({ error: { code: 'INTERNAL', message: 'unavailable' } }),
          })
        : route.continue(),
    );
    const committed = page.waitForResponse(
      (r) =>
        r.request().method() === 'POST' && new URL(r.url()).pathname === `${path}/classifications`,
    );
    await confirm.click();
    const response = await committed;
    expect(response.ok()).toBe(true);
    const operatorId = (await meOf(admin)).id;
    const sent = {
      expectedAccountId: operatorId,
      action: 'mark',
      baseRevision: '0',
      reason: privateReason,
    };
    expect(response.request().postDataJSON()).toEqual(sent);
    const marked = ((await response.json()) as { data: AdminClassifiableFill }).data;
    expect(marked).toMatchObject({
      excluded: true,
      classification: { action: 'mark', reason: privateReason, performedBy: { id: operatorId } },
    });
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId('classification-fill-facts')).toContainText(
      copy.classificationsExcluded,
    );
    await expect(page.getByText(copy.classificationsReadFailed).first()).toBeVisible();
    await expect(viewer.getByTestId('market-detail-traders')).toHaveText(`${copy.marketTraders} 0`);
    await page.unroute(failedRead);
    const after = await dataOf<Market>(await request.get(`/api/v1/markets/${market.id}`));
    expect(after).toMatchObject({
      tradeCount: before.tradeCount,
      volumeCoin: before.volumeCoin,
      lastPrice: before.lastPrice,
      lastFillAt: before.lastFillAt,
      traderCount: 0,
    });
    expect(await dataOf<Fill[]>(await request.get(`/api/v1/markets/${market.id}/fills`))).toEqual(
      fills,
    );
    expect((await request.get(path)).status()).toBe(401);
    const [member] = await helperTraders(admin);
    expect((await member.get(path)).status()).toBe(403);
    for (const response of [
      await request.get(`/api/v1/markets/${market.id}`),
      await request.get(`/markets/${market.slug}`),
    ]) {
      const text = await response.text();
      for (const hidden of [
        privateReason,
        marked.classification!.approvalId,
        'classificationRevision',
        'classificationCutoff',
        'fillClassifications',
      ])
        expect(text).not.toContain(hidden);
    }
    // The same screen sent twice finds the mark already made.
    expect((await admin.post(`${path}/classifications`, { data: sent })).status()).toBe(409);
    // A new normal fill restores both participants without undoing the original mark.
    await tradeOnce(admin, market.id);
    await expect(viewer.getByTestId('market-detail-traders')).toHaveText(`${copy.marketTraders} 2`);
    const cleared = await dataOf<AdminClassifiableFill>(
      await admin.post(`${path}/classifications`, {
        data: {
          expectedAccountId: operatorId,
          action: 'clear',
          baseRevision: marked.classificationRevision,
          reason: '분류를 해제할 새 운영 근거',
        },
      }),
    );
    expect(cleared.excluded).toBe(false);
    expect(
      (await dataOf<Market>(await request.get(`/api/v1/markets/${market.id}`))).traderCount,
    ).toBe(2);
  } finally {
    await viewerContext.close();
  }
});
