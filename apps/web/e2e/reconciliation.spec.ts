import { randomUUID } from 'node:crypto';
import type { APIRequestContext, APIResponse, Locator, Page, Response } from '@playwright/test';
import type { AdminMarket, ReconciliationHoldDetail, ReconciliationRun } from '@buddha/shared';
import { copy } from '../src/copy';
import {
  adminAccount,
  createOpenMarket,
  expect,
  meOf,
  pauseMarket,
  signIn,
  test,
  workerProbeDisabled,
} from './helpers';

/**
 * #93 through real admin sessions and the worker. No owner SQL or fabricated mismatch is needed:
 * a manual ledger_failure pause closes without fills as CANCELLED, retaining its recovery hold.
 * A clean audit is evidence only; an administrator must recover the hold with a reason. No order is
 * necessary for the hold, and no correction or Coin movement is part of these tests.
 */
const ROOT = '/api/v1/admin/reconciliation';
const CLOSE_WAIT_MS = 150_000;
const minuteIso = (ms: number) => new Date(Math.floor(ms / 60_000) * 60_000).toISOString();

async function dataOf<T>(response: APIResponse | Response): Promise<T> {
  const body = await response.text();
  expect(response.ok(), `${response.url()} -> ${String(response.status())} ${body}`).toBe(true);
  return (JSON.parse(body) as { data: T }).data;
}

function nextWrite(page: Page, path: string): Promise<Response> {
  return page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === `${ROOT}${path}`,
  );
}

async function letToastsGo(page: Page) {
  await page.mouse.move(0, 0);
  await expect(page.locator('[data-scope="toast"][data-part="root"]')).toHaveCount(0);
}

async function showHold(page: Page, holdId: string): Promise<Locator> {
  const row = page.getByTestId(`reconciliation-hold-${holdId}`);
  const more = page.getByTestId('reconciliation-holds-more');
  for (let count = 0; count < 50; count += 1) {
    await expect(more.or(row).first()).toBeVisible();
    if (await row.isVisible()) return row;
    const loaded = page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        new URL(response.url()).pathname === `${ROOT}/holds`,
    );
    await more.click();
    await loaded;
    await expect(
      page.locator('[data-testid="reconciliation-holds-more"][data-loading]'),
    ).toHaveCount(0);
  }
  await expect(row).toBeVisible();
  return row;
}

async function runMarketOnScreen(
  page: Page,
  marketId: string,
  operatorId: string,
): Promise<ReconciliationRun> {
  await letToastsGo(page);
  await page.getByTestId('reconciliation-run').click();
  const dialog = page.getByTestId('reconciliation-run-dialog');
  await dialog.getByTestId('reconciliation-run-kind').selectOption('market');
  await dialog.getByTestId('reconciliation-run-id').fill(marketId);
  const sent = nextWrite(page, '/run');
  await dialog.getByTestId('reconciliation-run-dialog-confirm').click();
  const response = await sent;
  expect(response.request().postDataJSON()).toEqual({
    expectedAccountId: operatorId,
    target: { scope: 'market', marketId },
  });
  const result = await dataOf<ReconciliationRun>(response);
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId(`reconciliation-result-${result.result.id}`).first()).toContainText(
    copy.reconciliationPassed,
  );
  return result;
}

async function recoverOnScreen(
  page: Page,
  hold: NonNullable<ReconciliationRun['hold']>,
  operatorId: string,
  reason: string,
) {
  const row = await showHold(page, hold.id);
  await letToastsGo(page);
  await row.getByTestId(`reconciliation-recover-${hold.id}`).click();
  const dialog = page.getByTestId('reconciliation-recover-dialog');
  const confirm = dialog.getByTestId('reconciliation-recover-dialog-confirm');
  await expect(confirm).toBeDisabled();
  await dialog.getByTestId('reconciliation-reason').fill(reason);
  const sent = nextWrite(page, `/holds/${hold.id}/recover`);
  await confirm.click();
  const response = await sent;
  const body = response.request().postDataJSON() as Record<string, unknown>;
  expect(body).toEqual({
    expectedAccountId: operatorId,
    failureResultId: hold.failureResultId,
    reason,
  });
  const fresh = await dataOf<ReconciliationHoldDetail>(response);
  await expect(dialog).toHaveCount(0);
  return { fresh, body };
}

async function marketOf(admin: APIRequestContext, marketId: string): Promise<AdminMarket> {
  return dataOf<AdminMarket>(await admin.get(`/api/v1/admin/markets/${marketId}`));
}

test.describe('장부 대사와 복구 (#93)', () => {
  test('관리자가 화면에서 정상 시장을 대사하고 대상이 없는 요청은 고쳐 다시 실행한다', async ({
    admin,
    page,
  }) => {
    const market = await createOpenMarket(admin);
    const operatorId = (await meOf(admin)).id;
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto('/admin/audit-failures');
    await expect(page.getByTestId('admin-reconciliation')).toBeVisible();
    await page.getByTestId('reconciliation-run').click();
    const dialog = page.getByTestId('reconciliation-run-dialog');
    await expect(dialog.getByTestId('reconciliation-run-dialog-confirm')).toBeDisabled();
    await dialog.getByTestId('reconciliation-run-id').fill(randomUUID());
    const refused = nextWrite(page, '/run');
    await dialog.getByTestId('reconciliation-run-dialog-confirm').click();
    expect((await refused).status()).toBe(404);
    await expect(dialog.getByTestId('reconciliation-run-dialog-refusal')).toContainText(
      copy.reconciliationNotFound,
    );
    await dialog.getByTestId('reconciliation-run-dialog-cancel').click();
    const result = await runMarketOnScreen(page, market.id, operatorId);
    expect(result).toMatchObject({
      result: { scope: 'market', marketId: market.id, source: 'manual', passed: true },
      hold: null,
    });
    expect((await marketOf(admin, market.id)).status).toBe('open');

    // '불일치만 보기' asks for the mismatches alone, so the passed result leaves the list.
    await letToastsGo(page);
    const listed = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === `${ROOT}/results` && url.searchParams.get('passed') === 'false';
    });
    await page.getByTestId('reconciliation-results-failed-only').click();
    const failures = await dataOf<ReconciliationRun['result'][]>(await listed);
    expect(failures.filter((failure) => failure.passed)).toEqual([]);
    await expect(page.getByTestId(`reconciliation-result-${result.result.id}`)).toHaveCount(0);
    if (failures.length === 0)
      await expect(page.getByTestId('reconciliation-results-empty')).toHaveText(
        copy.reconciliationNoFailures,
      );
  });

  test('주문 없는 원장 보류 시장도 워커 취소 뒤 대사만으로는 풀리지 않고, 관리자 한 명이 사유를 적어 복구한다', async ({
    admin,
    page,
  }) => {
    test.skip(workerProbeDisabled(), 'The worker must close the paused market on schedule');
    test.slow();
    const operatorId = (await meOf(admin)).id;
    // Warm the page before setting the near close, so a cold build does not eat that window.
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto('/admin/audit-failures');
    const market = await createOpenMarket(admin, { closeAt: minuteIso(Date.now() + 90_000) });
    await pauseMarket(admin, market.id, 'ledger_failure', {
      note: `주문 없는 시장의 원장 복구 절차 확인 ${market.tag}`,
    });
    await expect
      .poll(async () => (await marketOf(admin, market.id)).status, {
        timeout: CLOSE_WAIT_MS,
        intervals: [1_000, 2_000],
      })
      .toBe('cancelled');
    const cancelled = await marketOf(admin, market.id);
    expect(cancelled).toMatchObject({ status: 'cancelled', tradeCount: 0, resolvedResult: null });
    expect(cancelled.pause.history[0]).toMatchObject({
      reason: 'ledger_failure',
      endKind: 'closed_at_close',
    });

    const checked = await runMarketOnScreen(page, market.id, operatorId);
    expect(checked.result.passed).toBe(true);
    expect(checked.hold).toMatchObject({
      marketId: market.id,
      recoveredAt: null,
      pauseId: cancelled.pause.history[0]!.id,
    });
    if (!checked.hold) throw new Error('Clean audit must retain the ledger recovery hold');
    const holdId = checked.hold.id;
    await expect(await showHold(page, holdId)).toContainText(copy.reconciliationHeld);

    const reason = `최신 대사가 통과했고 보류 해제가 맞습니다. ${market.tag}`;
    const { fresh, body } = await recoverOnScreen(page, checked.hold, operatorId, reason);
    expect(fresh.hold.recoveredAt).not.toBeNull();
    expect(fresh.latestResult).toMatchObject({ source: 'recovery', passed: true });
    expect(fresh.recovery).toMatchObject({ reason, recoveredBy: { id: operatorId } });
    await expect(page.getByTestId(`reconciliation-hold-${holdId}`)).toHaveCount(0);
    await page.getByTestId('reconciliation-hold-filter').selectOption('all');
    const row = await showHold(page, holdId);
    await expect(row).toContainText(copy.reconciliationRecovered);
    await expect(row.getByTestId(`reconciliation-recovery-${holdId}`)).toContainText(reason);

    // The same screen sent twice finds the hold already recovered.
    const again = await admin.post(`${ROOT}/holds/${holdId}/recover`, { data: body });
    expect(again.status()).toBe(400);
    expect(await again.json()).toMatchObject({
      error: { code: 'VALIDATION_ERROR', details: [{ message: 'stale' }] },
    });
    expect((await marketOf(admin, market.id)).status).toBe('cancelled');
  });
});
