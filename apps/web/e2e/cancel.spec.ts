import type { APIRequestContext, APIResponse, Page, Request } from '@playwright/test';
import type { AdminMarket, Market, Order, PlaceOrderResult } from '@buddha/shared';
import { copy } from '../src/copy';
import { formatKst } from '../src/lib/datetime';
import { expectNoExcludedText } from './acceptance';
import {
  NO_FILL_CANCEL_REASON,
  adminAccount,
  createOpenMarket,
  createScheduledMarket,
  expect,
  freshEmail,
  helperTraders,
  meOf,
  sendJudgementRegistration,
  sendMarketCancel,
  showActivity,
  signIn,
  signUp,
  test,
  tradeOnce,
  workerProbeDisabled,
} from './helpers';

/**
 * 거래 없는 시장의 취소 (#20, ADR-0117; ADR-0107 결정 5 '#20·#120 거래가 전혀 없던과 자동 CANCELLED',
 * '#20 운영자의 취소 경로', '#20 CANCELLED 시장의 결과 유형', '#20 CANCELLED의 라벨·공개·필터',
 * '#20·#120·#177 7항'). Two paths, end to end:
 *
 * - the worker's close at `close_at`: a market where a member's 지정가 order rests and nothing
 *   fills reaches its close as 취소 — the result type empty, the member's order 만료 with its lock
 *   back, the system sentence its reason, the public detail '취소' with its notice, and no judgement
 *   to register — while its twin, where the helper's two members traded one pair, closes as 거래
 *   마감 (the judgement is the fills', not the orders'). A worker to wait on, as pause.spec.ts's
 *   close: skipped when its probe is off;
 * - the operator's: an admin cancels a 개장 예정 market on its admin detail, alone and at once,
 *   with a reason (the public one): the market is 취소, never opened, and the panel shows the reason
 *   and when. A cancel that comes second is refused.
 *
 * The early close that finds no fill is pause.spec.ts's. Every refusal's details and order, the
 * records, the races with the intake and the open, the held markets of a ledger failure and the
 * production effect (the intake closed, every closing market cancelled) are the database's, the
 * API's and the worker's integration tests (packages/db market-cancel.test.ts,
 * market-close.test.ts, market-pause.test.ts, orders.test.ts,
 * admin-market-cancels.controller.test.ts, admin-market-pauses.controller.test.ts, worker
 * market-close.test.ts, market-cancelled.test.ts); the panel, its dialog and what a refusal says
 * are unit-tested too (market-cancel-panel.test.tsx, lib/market-cancel.test.ts). Every market is
 * created per run, and every browser context a test opens is closed in its `finally`.
 */

/**
 * How far ahead the markets the worker closes have their close: room for their making and opening,
 * the member's order and the helper's trade, on a slow box too (the accounts sign up before it is
 * set).
 */
const CLOSE_IN_MS = 70_000;

/**
 * How long the test waits for the close: the close, and then a whole minute more for the
 * per-minute scan should the delayed job be lost.
 */
const CLOSE_WAIT_MS = 150_000;

/** `{ data }` out of the success envelope, with the body in the message on a failure. */
async function dataOf<T>(response: APIResponse): Promise<T> {
  const body = await response.text();
  expect(response.ok(), `${response.url()} -> ${String(response.status())} ${body}`).toBe(true);
  return (JSON.parse(body) as { data: T }).data;
}

/** A refusal's `details`, once its status and code are the ones expected. */
async function refusalOf(response: APIResponse, status: number, code: string): Promise<unknown> {
  const body = await response.text();
  expect(response.status(), body).toBe(status);
  const { error } = JSON.parse(body) as { error: { code: string; details: unknown } };
  expect(error.code).toBe(code);
  return error.details;
}

/** The admin market as `context` reads it. */
async function adminMarketOf(context: APIRequestContext, id: string): Promise<AdminMarket> {
  return dataOf<AdminMarket>(await context.get(`/api/v1/admin/markets/${id}`));
}

/** The public market as a signed-out visitor reads it (`request` carries no cookie). */
async function publicMarketOf(request: APIRequestContext, id: string): Promise<Market> {
  return dataOf<Market>(await request.get(`/api/v1/markets/${id}`));
}

/**
 * Lets the page's toasts go before the next press (themes.spec.ts's `letToastsGo`): a toast pauses
 * while the pointer rests on the stack, and on a phone the stack covers the panel's buttons.
 */
async function letToastsGo(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await expect(page.locator('[data-scope="toast"][data-part="root"]')).toHaveCount(0);
}

/** The `POST /admin/markets/:id<suffix>` this page sends next. */
function nextWrite(page: Page, marketId: string, suffix: string): Promise<Request> {
  return page.waitForRequest(
    (request) =>
      request.method() === 'POST' &&
      new URL(request.url()).pathname === `/api/v1/admin/markets/${marketId}${suffix}`,
  );
}

test.describe('거래 없는 시장의 취소 (#20)', () => {
  test('사람이 낀 체결 없이 거래 마감 시각이 온 시장은 워커가 취소하고 남은 주문은 만료로 잠금을 돌려주며 결과는 비고, 한 쌍이 체결된 쌍둥이 시장은 거래 마감이다 @ac189-6 @ac189-11', async ({
    admin,
    page,
    request,
  }) => {
    test.skip(
      workerProbeDisabled(),
      'WORKER_HEALTH_PORT=0: no worker probe; the suite cannot wait for a worker',
    );
    test.slow(); // the close is more than a real minute away
    // The accounts first: CLOSE_IN_MS budgets the markets, the order and the trade, not sign-ups.
    await signUp(page, freshEmail());
    const member = page.request;
    await helperTraders(admin);
    const closeAt = new Date(Date.now() + CLOSE_IN_MS).toISOString();
    const [quiet, traded] = await Promise.all([
      createOpenMarket(admin, { closeAt }),
      createOpenMarket(admin, { closeAt }),
    ]);

    // --- the member's GTC NO buy of one at 40 rests on the quiet market: an order, no fill.
    const resting = (
      await dataOf<PlaceOrderResult>(
        await member.post(`/api/v1/markets/${quiet.id}/orders`, {
          headers: { 'Idempotency-Key': crypto.randomUUID() },
          data: {
            outcome: 'NO',
            side: 'buy',
            timeInForce: 'gtc',
            limitPriceCoin: 40,
            qty: 1,
            expectedAccountId: (await meOf(member)).id,
          },
        }),
      )
    ).order;
    expect(resting).toMatchObject({ status: 'open', filledQty: 0 });
    const lockedBefore = BigInt((await meOf(member)).balance.lockedCoin);
    expect(lockedBefore).toBeGreaterThanOrEqual(40n);
    // --- the twin: one pair between the helper's members.
    await tradeOnce(admin, traded.id);

    // --- nobody presses anything: at the close the worker closes both — the delayed job the
    // approval registered at the open, or the per-minute scan behind it.
    await expect
      .poll(
        async () =>
          Promise.all([
            adminMarketOf(admin, quiet.id).then((market) => market.status),
            adminMarketOf(admin, traded.id).then((market) => market.status),
          ]),
        { timeout: CLOSE_WAIT_MS, intervals: [2_000] },
      )
      .toEqual(['cancelled', 'closed']);

    // --- the quiet market: 취소 by the worker, the system sentence its reason, no result.
    const cancelled = await adminMarketOf(admin, quiet.id);
    expect(cancelled.resolvedResult).toBeNull();
    expect(cancelled.events[0]).toMatchObject({
      type: 'cancelled',
      actorId: null,
      fromStatus: 'open',
      toStatus: 'cancelled',
      payload: { source: 'job', reason: NO_FILL_CANCEL_REASON },
    });
    // The member's order ended 만료 in the same transaction, its whole lock back.
    const expired = await dataOf<Order>(await member.get(`/api/v1/me/orders/${resting.id}`));
    expect(expired).toMatchObject({ status: 'expired', filledQty: 0 });
    expect(expired.endedAt).not.toBeNull();
    expect(BigInt((await meOf(member)).balance.lockedCoin)).toBe(lockedBefore - 40n);
    // No judgement follows a cancelled market: its registration is refused by the status.
    expect(
      await refusalOf(await sendJudgementRegistration(admin, quiet.id), 400, 'VALIDATION_ERROR'),
    ).toEqual([{ path: ['status'], message: 'not closed' }]);
    // Public: 취소 with the result type empty, and the detail says so.
    const shown = await publicMarketOf(request, quiet.id);
    expect(shown.status).toBe('cancelled');
    expect(shown.resolvedResult).toBeNull();
    await page.goto(`/markets/${quiet.slug}`);
    await expect(page.getByTestId('market-status-badge')).toHaveText(copy.marketStatusCancelled);
    await expect(page.getByTestId('market-status-notice')).toContainText(
      copy.marketCancelledNotice,
    );
    // The member who only ordered (#34, ADR-0145; N02 §1, ADR-0135 I3): no position to recap — the
    // ended market's empty line, an empty 내 거래 with no way to fills — and the order that ended
    // is found through '이 시장 끝난 주문' on MY.
    const position = page.getByTestId('market-my-position');
    await expect(position.getByTestId('market-my-position-empty')).toHaveText(
      copy.marketMyPositionEmptyEnded,
    );
    await expect(page.locator('[data-testid^="market-settled-"]')).toHaveCount(0);
    await showActivity(page, 'history');
    const trades = page.getByTestId('market-my-trades');
    await expect(trades.getByTestId('market-my-trades-empty')).toHaveText(copy.marketMyTradesEmpty);
    await expect(page.getByTestId('market-history-fills')).toHaveCount(0);
    await page.getByTestId('market-my-open-orders').getByTestId('market-history-orders').click();
    const ended = page.getByTestId('my-order-history').getByTestId(`portfolio-order-${resting.id}`);
    await expect(ended.getByTestId('history-order-status')).toHaveText(copy.orderStatusExpired);
    await expectNoExcludedText(page);

    // --- the twin: one fill with a person on it, so 거래 마감, waiting for its judgement.
    const closed = await adminMarketOf(admin, traded.id);
    expect(closed.events[0]).toMatchObject({
      type: 'closed',
      actorId: null,
      toStatus: 'closed',
    });
    expect(closed.resolvedResult).toBeNull();
  });

  test('개장 예정 시장은 관리자 한 명이 사유와 함께 취소하면 열리지 않고 바로 취소되고, 뒤에 온 취소는 거절된다 @ac189-6', async ({
    admin,
    otherAdmin,
    browser,
    page,
    request,
  }) => {
    const operator = await meOf(admin);
    const market = await createScheduledMarket(admin);
    const reason = `판정 출처가 운영을 멈춰 열지 않고 끝냅니다 ${market.tag}`;

    // --- A visitor's card first (#61, ADR-0136; ADR-0135 A3), on the search screen holding
    // exactly it: the 개장 예정 badge, and '예정 개장 <절대 시각>' before the countdown.
    const { scheduledOpenAt } = await publicMarketOf(request, market.id);
    if (scheduledOpenAt === null) throw new Error('the scheduled market has no scheduled open');
    await page.goto(`/search?q=${market.tag}`);
    const card = page.getByTestId(`market-card-${market.id}`);
    await expect(card.getByText(copy.marketStatusScheduled, { exact: true })).toBeVisible();
    await expect(card.getByTestId('market-card-opens-at')).toHaveText(
      `${copy.marketScheduledOpenAt} ${formatKst(scheduledOpenAt)}`,
    );
    await expect(card.getByTestId('market-countdown')).toContainText(copy.marketCloseAt);
    await expect(card.getByTestId('market-countdown')).not.toHaveText(copy.marketClosed);

    const { statusEventId } = await adminMarketOf(admin, market.id);
    const adminContext = await browser.newContext();
    try {
      // --- 시장 취소 on the detail, with the reason the public record will carry.
      const adminPage = await adminContext.newPage();
      await signIn(adminPage, adminAccount.email, adminAccount.password);
      await adminPage.goto(`/admin/markets/${market.id}`);
      const panel = adminPage.getByTestId('market-cancel');
      await expect(panel).toHaveAttribute('data-status', 'scheduled');
      await letToastsGo(adminPage);
      await adminPage.getByTestId('market-cancel-start').click();
      const dialog = adminPage.getByTestId('market-cancel-dialog');
      await expect(dialog).toContainText(copy.adminMarketCancelBody);
      await expect(dialog).toContainText(copy.adminMarketCancelReasonHint);
      const confirm = dialog.getByTestId('market-cancel-dialog-confirm');
      await expect(confirm).toBeDisabled();
      await dialog.getByTestId('market-cancel-reason').fill(reason);
      const sent = nextWrite(adminPage, market.id, '/cancel');
      await confirm.click();
      // Naming the 개장 예정 state the dialog opened on.
      expect((await sent).postDataJSON()).toEqual({
        statusEventId,
        reason,
        expectedAccountId: operator.id,
      });

      // --- 취소 at once: the panel keeps the reason and when, and nothing is left to press.
      await expect(adminPage.getByText(copy.adminMarketCancelled)).toBeVisible();
      await expect(dialog).toHaveCount(0);
      await expect(adminPage.getByTestId('market-detail-status')).toHaveText(
        copy.marketStatusCancelled,
      );
      await expect(panel).toHaveAttribute('data-status', 'cancelled');
      await expect(adminPage.getByTestId('market-cancel-start')).toHaveCount(0);
      await expect(adminPage.getByTestId('market-cancel-record-reason')).toHaveText(reason);
      const { judgingRecord, events } = await adminMarketOf(admin, market.id);
      const cancelledAt = judgingRecord.cancellation?.cancelledAt;
      if (cancelledAt === undefined) throw new Error('no cancellation in the judging record');
      await expect(adminPage.getByTestId('market-cancel-record-at')).toHaveText(
        formatKst(cancelledAt),
      );
      // The 이벤트 로그: 취소 by the operator, with the reason.
      const cancelledRow = adminPage.getByTestId(`market-event-${String(events[0]?.id)}`);
      await expect(cancelledRow).toContainText(copy.eventCancelled);
      await expect(cancelledRow).toContainText(
        `${copy.eventCancelSource} ${copy.eventCancelSourceOperator}`,
      );
      await expect(cancelledRow).toContainText(reason);
      // The other admin's cancel, meant for the same 개장 예정 state, comes second: refused.
      expect(
        await refusalOf(
          await sendMarketCancel(otherAdmin, market.id, reason, statusEventId),
          400,
          'VALIDATION_ERROR',
        ),
      ).toEqual([{ path: ['status'], message: 'not scheduled' }]);
    } finally {
      await adminContext.close();
    }

    // --- the records: SCHEDULED → CANCELLED by the admin, never opened, the result type empty.
    const cancelled = await adminMarketOf(admin, market.id);
    expect(cancelled).toMatchObject({ status: 'cancelled', openAt: null, resolvedResult: null });
    expect(cancelled.events[0]).toMatchObject({
      type: 'cancelled',
      actorId: operator.id,
      fromStatus: 'scheduled',
      toStatus: 'cancelled',
      payload: { source: 'operator', reason },
    });
    // Its public detail stays (ADR-0107 결정 5 '#20 CANCELLED의 라벨·공개·필터').
    const shown = await publicMarketOf(request, market.id);
    expect(shown.status).toBe('cancelled');
    expect(shown.resolvedResult).toBeNull();
    // … and so does its card, 취소 with the close line left empty: it never opened, so there was
    // no trading to close (#61, ADR-0135 결과 4), and no scheduled open is drawn.
    await page.goto(`/search?q=${market.tag}`);
    await expect(card.getByText(copy.marketStatusCancelled, { exact: true })).toBeVisible();
    await expect(card).not.toContainText(copy.marketClosed);
    await expect(card.getByTestId('market-countdown')).toHaveCount(0);
    await expect(card.getByTestId('market-card-opens-at')).toHaveCount(0);
  });
});
