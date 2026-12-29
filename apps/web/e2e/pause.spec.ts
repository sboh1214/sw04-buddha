import type { APIRequestContext, APIResponse, Locator, Page, Request } from '@playwright/test';
import type { AdminMarket, Market } from '@buddha/shared';
import { copy } from '../src/copy';
import { formatKst } from '../src/lib/datetime';
import { expectNoExcludedText } from './acceptance';
import {
  accountIdOf,
  adminAccount,
  createOpenMarket,
  documentSurvived,
  expect,
  freshEmail,
  freshTag,
  helperTraders,
  kstLocalOf,
  leaveNoSupplement,
  markDocument,
  meOf,
  NO_FILL_CANCEL_REASON,
  pauseMarket,
  placeOrder,
  requestSupplement,
  sendPause,
  sendPauseDecision,
  sendSupplementDecision,
  signIn,
  signUp,
  subscribed,
  test,
  tradeOnce,
  workerProbeDisabled,
} from './helpers';

/**
 * 거래 일시 중단·재개·조기 마감 (#114, ADR-0102; ADR-0093 decision 1 #173 items 1–4·13, decision 2 #172 items
 * 14·15, decision 3 '#114 조기 결과의 공개 시각', the owner's answers Q1·Q2 of 2026-11-02): an admin pauses
 * an OPEN market on its admin detail, alone and at once, with one of three reasons and a note — for
 * an early result also when the result was published, typed in KST — and a visitor's open detail
 * reads 거래 일시 중단 without a reload. What comes next is one admin's too, at once and with a reason:
 * 재개 (back to 거래 중) or 조기 마감 (to 거래 마감, never reopened). A 실질 기준 변경 pause ends with its review
 * result: 판정 불가 leaves 조기 마감 alone, its VOID being the judgement's after the close (#152,
 * judgement.spec.ts — the market is judged 무효 alone). An early result's pause leaves 조기 마감 alone
 * too, as every market's rules say (M15-D13; the owner's answer of 2026-12-12 '코드에서 막기', ADR-0223).
 * A decision names the pause it was made on, and one naming a pause since resumed is refused
 * (`stale`). The close still comes on schedule while PAUSED: the worker closes the market and ends
 * its pause as 예정 마감, and nothing decides it after that. An early close of a market with no fill of
 * a person's account ends it 취소 instead — the result type empty, no judgement (#20, ADR-0117): the
 * tests that close one trade a pair between the helper's members first (helpers.ts `tradeOnce`),
 * and one shows the cancel. A market is never closed early without its pause. A paused market's
 * category and tags are edited as an open one's, its rule version items by a supplement alone. A
 * supplement rejected as 의미 변경 leaves the market open, and the admin detail offers the pause it
 * calls for, filled in.
 *
 * One admin (`admin`) makes, pauses and decides everything here; the other (`otherAdmin`) sends a
 * decision only to be refused for coming second. The test that waits for the worker's close skips
 * when its probe is off (`WORKER_HEALTH_PORT=0`), as scheduled-open.spec.ts's does.
 *
 * Every refusal's details and order, the records (the `market_pauses` rows, the `paused`,
 * `resumed` and `closed` events, the admin actions), the database's guard of a pause, the close
 * job an early close cancels, two writes at once and the public answers' private fields are the
 * API's, the database's and the worker's integration tests (admin-market-pauses.controller.test.ts,
 * private-data.test.ts, packages/db market-pause.test.ts and schema.test.ts, worker
 * market-close.test.ts); the panel, its dialogs and what a refusal says are unit-tested
 * (market-pause-panel.test.tsx, lib/market-pause.test.ts).
 */

const MINUTE_MS = 60 * 1_000;

/**
 * How far ahead the market the worker closes has its close: room for its making and opening, its
 * pause and the page's first load to land before it, on a slow box too (the admin signs in before
 * it is set).
 */
const CLOSE_IN_MS = 70_000;

/**
 * How long that test waits for the close: the close, and then a whole minute more for the
 * per-minute scan should the delayed job be lost.
 */
const CLOSE_WAIT_MS = 150_000;

/**
 * How long the admin detail left open may take to show the close once the API answers `closed`:
 * one 5 s re-read past the close (`tradingMarketPollDelay`), with room for the read itself.
 */
const ADMIN_POLL_WAIT_MS = 15_000;

/** The ISO instant of the whole minute `ms` falls in: what a `datetime-local` input holds. */
function minuteIso(ms: number): string {
  return new Date(Math.floor(ms / MINUTE_MS) * MINUTE_MS).toISOString();
}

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
 * The id of the pause lasting on a market — what its admin detail's dialog names
 * (`pauseId`). Throws when none lasts.
 */
function lastingPauseOf(market: AdminMarket): string {
  const pause = market.pause.history.find((entry) => entry.endedAt === null);
  if (pause === undefined) throw new Error(`no pause lasts on market ${market.id}`);
  return pause.id;
}

/**
 * Lets the page's toasts go before the next press (themes.spec.ts's `letToastsGo`): a toast pauses
 * while the pointer rests on the stack, and on a phone the stack covers the panel's buttons.
 */
async function letToastsGo(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await expect(page.locator('[data-scope="toast"][data-part="root"]')).toHaveCount(0);
}

/** The `POST /admin/markets/:id<suffix>` this page sends next: `/pause`, `/pause-decisions`. */
function nextWrite(page: Page, marketId: string, suffix: string): Promise<Request> {
  return page.waitForRequest(
    (request) =>
      request.method() === 'POST' &&
      new URL(request.url()).pathname === `/api/v1/admin/markets/${marketId}${suffix}`,
  );
}

/** Skips the test before it makes a market when the config has no worker probe to wait on. */
function skipWithoutWorkerProbe(): void {
  test.skip(
    workerProbeDisabled(),
    'WORKER_HEALTH_PORT=0: no worker probe; the suite cannot wait for a worker',
  );
}

test.describe('거래 일시 중단', () => {
  test('관리자 한 명이 화면에서 조기 결과를 사유로 공개 시각과 함께 거래를 일시 중단하면 방문자의 상세가 리프레시 없이 거래 일시 중단이 되고, 대기 주문이 있던 회원에게는 주문 영역이 없고 새 주문은 일시 중단으로 거절되며, 조기 결과로 멈춘 시장은 재개를 고를 수 없어 같은 관리자가 조기 마감하면 방문자의 상세가 리프레시 없이 거래 마감이 된다 @ac189-6 @ac189-11', async ({
    admin,
    otherAdmin,
    browser,
    page,
    request,
  }) => {
    const operator = await meOf(admin);
    const operatorName = operator.profile.nickname;
    const market = await createOpenMarket(admin);
    // One pair traded by the helper's members before the member's order rests (nothing of theirs
    // is left to meet it): the early close ends the market 거래 마감, not 취소 (#20).
    await tradeOnce(admin, market.id);
    const note = `발표 기관이 거래 마감 전에 결과를 공개했습니다 ${market.tag}`;
    // Published five minutes ago, to the minute: what the KST `datetime-local` holds.
    const publishedAt = minuteIso(Date.now() - 5 * MINUTE_MS);
    const decisionReason = `공개된 결과를 확인했고 규칙대로 조기 마감합니다 ${market.tag}`;

    // --- the visitor, signed out, in the market's room first: 거래 중.
    const joined = subscribed(page, market.id);
    await page.goto(`/markets/${market.slug}`);
    await joined;
    const badge = page.getByTestId('market-status-badge');
    await expect(badge).toHaveText(copy.marketStatusOpen);
    await markDocument(page);

    const adminContext = await browser.newContext();
    const memberContext = await browser.newContext();
    try {
      // --- #189 기준 6 (조기 결과): a member with an order resting on the market before the pause.
      const memberPage = await memberContext.newPage();
      await signUp(memberPage, freshEmail());
      const resting = await placeOrder(memberPage.request, market.id, crypto.randomUUID(), {
        outcome: 'YES',
        side: 'buy',
        timeInForce: 'gtc',
        limitPriceCoin: 30,
        qty: 1,
      });
      expect(resting.order.status).toBe('open');

      // --- the admin's detail: the 거래 일시 중단 panel of an open market, no pause yet, and no 마감
      // of its own (#114: an early end is a pause and its 조기 마감).
      const adminPage = await adminContext.newPage();
      await signIn(adminPage, adminAccount.email, adminAccount.password);
      await adminPage.goto(`/admin/markets/${market.id}`);
      // The members' page of the market it works on is one link away.
      await expect(adminPage.getByTestId('market-detail-view-public')).toHaveAttribute(
        'href',
        `/markets/${market.slug}`,
      );
      const panel = adminPage.getByTestId('market-pause');
      await expect(panel).toHaveAttribute('data-status', 'open');
      await expect(adminPage.getByTestId('market-pause-history-empty')).toHaveText(
        copy.adminMarketPauseHistoryEmpty,
      );
      await expect(adminPage.getByTestId('market-close')).toHaveCount(0);

      // --- 거래 일시 중단: the three reasons, each with its line (실질 기준 변경's names a schedule
      // moved earlier, Q2); the confirm waits for a reason and a note, and an early result asks
      // for its publication instant too.
      await letToastsGo(adminPage);
      await adminPage.getByTestId('market-pause-start').click();
      const dialog = adminPage.getByTestId('market-pause-dialog');
      const confirm = dialog.getByTestId('market-pause-dialog-confirm');
      await expect(dialog).toContainText(copy.adminMarketPauseBody);
      for (const [reason, label] of [
        ['early_result', copy.pauseReasonEarlyResult],
        ['ledger_failure', copy.pauseReasonLedgerFailure],
        ['basis_change', copy.pauseReasonBasisChange],
      ] as const) {
        await expect(dialog.getByTestId(`market-pause-reason-${reason}`)).toContainText(label);
      }
      await expect(dialog.getByTestId('market-pause-reason-basis_change')).toContainText(
        copy.pauseReasonBasisChangeHint,
      );
      await expect(dialog.getByTestId('market-pause-published-at')).toHaveCount(0);
      await expect(confirm).toBeDisabled();
      await dialog.getByTestId('market-pause-reason-early_result').click();
      await expect(dialog.getByTestId('market-pause-reason-early_result')).toHaveAttribute(
        'data-state',
        'checked',
      );
      await dialog.getByTestId('market-pause-note').fill(note);
      const published = dialog.getByTestId('market-pause-published-at');
      await expect(published).toBeVisible();
      await expect(confirm).toBeDisabled();
      // An instant after now is said under the field at once, and nothing can be sent.
      await published.fill(kstLocalOf(new Date(Date.now() + 60 * MINUTE_MS).toISOString()));
      await expect(dialog.getByTestId('market-pause-published-at-error')).toHaveText(
        copy.errMarketPausePublishedAtAfter,
      );
      await expect(confirm).toBeDisabled();
      await published.fill(kstLocalOf(publishedAt));
      await expect(dialog.getByTestId('market-pause-published-at-error')).toHaveCount(0);
      const publicNote = dialog.getByTestId('market-pause-public-note-confirmed');
      await expect(publicNote).toHaveAttribute('data-state', 'unchecked');
      await expect(publicNote).toContainText(copy.adminMarketPausePublicNoteConfirm);
      await expect(confirm).toBeDisabled();
      await publicNote.click();
      await expect(confirm).toBeDisabled();
      const nextNoticeAt = minuteIso(Date.now() + 60 * MINUTE_MS);
      await dialog.getByTestId('market-pause-next-notice-at').fill(kstLocalOf(nextNoticeAt));
      await expect(confirm).toBeEnabled();
      await publicNote.click();
      await expect(confirm).toBeDisabled();
      await publicNote.click();
      const paused = nextWrite(adminPage, market.id, '/pause');
      await confirm.click();
      // Sent in UTC (ADR-0093 decision 3), naming the admin on screen.
      expect((await paused).postDataJSON()).toEqual({
        reason: 'early_result',
        note,
        resultPublishedAt: publishedAt,
        publicNoticeConfirmed: true,
        nextNoticeAt,
        expectedAccountId: operator.id,
      });
      await expect(adminPage.getByText(copy.adminMarketPaused)).toBeVisible();
      await expect(dialog).toHaveCount(0);

      // --- paused at once: the current pause — its reason, note, admin and publication instant —
      // and 재개·조기 마감 where 거래 일시 중단 was.
      await expect(panel).toHaveAttribute('data-status', 'paused');
      await expect(adminPage.getByTestId('market-detail-status')).toHaveText(
        copy.marketStatusPaused,
      );
      await expect(adminPage.getByTestId('market-pause-start')).toHaveCount(0);
      await expect(adminPage.getByTestId('market-pause-current-reason')).toHaveText(
        copy.pauseReasonEarlyResult,
      );
      await expect(adminPage.getByTestId('market-pause-current-note')).toHaveText(note);
      await expect(adminPage.getByTestId('market-pause-current-by')).toHaveText(operatorName);
      await expect(adminPage.getByTestId('market-pause-current-published-at')).toHaveText(
        formatKst(publishedAt),
      );
      await expect(adminPage.getByTestId('market-pause-history-0')).toHaveAttribute(
        'data-end',
        'ongoing',
      );
      await expect(adminPage.getByTestId('market-pause-history-0-end')).toHaveText(
        copy.pauseOngoing,
      );
      // The 이벤트 로그's 일시 중단: the reason and the publication instant, the admin's.
      const atPause = await adminMarketOf(admin, market.id);
      const pauseId = lastingPauseOf(atPause);
      const pausedEvent = atPause.events[0];
      expect(pausedEvent).toMatchObject({
        type: 'paused',
        actorId: operator.id,
        fromStatus: 'open',
        toStatus: 'paused',
        payload: { reason: 'early_result', resultPublishedAt: publishedAt },
      });
      const pausedRow = adminPage.getByTestId(`market-event-${String(pausedEvent?.id)}`);
      await expect(pausedRow).toContainText(copy.eventPaused);
      await expect(pausedRow).toContainText(
        `${copy.adminMarketPauseReason} ${copy.pauseReasonEarlyResult}`,
      );
      await expect(pausedRow).toContainText(
        `${copy.adminMarketPauseResultPublishedAt} ${formatKst(publishedAt)}`,
      );

      // --- the visitor's detail, never reloaded: 거래 일시 중단, its notice, and no order area.
      await expect(badge).toHaveText(copy.marketStatusPaused);
      await expect(page.getByTestId('market-status-notice')).toContainText(copy.marketPausedNotice);
      await expect(page.getByTestId('order-area')).toHaveCount(0);
      // …and the 호가창 says why in one line, the book read again on `market:status` (#122,
      // ADR-0138): 일시 중단, a whole market's pause — not a quiet bot's empty sides.
      await expect(page.getByTestId('market-order-book-reason')).toHaveText(
        copy.marketBookReasonPaused,
      );
      await expect(page.getByTestId('market-order-book-yes')).toHaveCount(0);
      expect(await documentSurvived(page)).toBe(true);
      // #24 (ADR-0121 decision 1) publishes the pause's note and result-publication instant
      // through its allowlisted history, without the administrator-only pause or identity.
      const publicPaused = await publicMarketOf(request, market.id);
      expect(publicPaused.status).toBe('paused');
      expect(Object.keys(publicPaused)).not.toContain('pause');
      expect(publicPaused.judgingRecord.pauses).toMatchObject([
        {
          reason: 'early_result',
          note,
          resultPublishedAt: publishedAt,
          reviewResult: null,
          endKind: null,
          endedAt: null,
        },
      ]);
      const publicBody = await (await request.get(`/api/v1/markets/${market.id}`)).text();
      for (const shown of [note, publishedAt]) expect(publicBody).toContain(shown);
      expect(publicBody).not.toContain(operator.id);
      const initial = publicPaused.judgingRecord.pauses[0]!.notices[0]!;
      expect(initial).toEqual({
        revision: 1,
        note,
        confirmedAt: atPause.pause.history[0]!.pausedAt,
        nextNoticeAt,
      });
      await expect(page.getByTestId('market-detail-pause-reason')).toContainText(note);
      await expect(page.getByTestId('market-detail-pause-next-viewer-zone')).toHaveText(
        formatKst(nextNoticeAt),
      );
      // A single admin updates this episode. An already open visitor sees
      // the new confirmation; the first announcement remains in the record.
      await adminPage.getByTestId('market-pause-notice-open').click();
      const updateDialog = adminPage.getByTestId('market-pause-notice-dialog');
      const updateNote = `발표 기관의 설명을 추가로 확인하고 있습니다 ${market.tag}`;
      const nextAt = minuteIso(Date.now() + 90 * MINUTE_MS);
      await updateDialog.getByTestId('market-pause-note').fill(updateNote);
      await updateDialog.getByTestId('market-pause-next-notice-at').fill(kstLocalOf(nextAt));
      await updateDialog.getByTestId('market-pause-public-note-confirmed').click();
      const updateWrite = nextWrite(adminPage, market.id, '/pause-notices');
      await updateDialog.getByTestId('market-pause-notice-dialog-confirm').click();
      expect((await updateWrite).postDataJSON()).toEqual({
        pauseId,
        expectedRevision: 1,
        note: updateNote,
        publicNoticeConfirmed: true,
        nextNoticeAt: nextAt,
        expectedAccountId: operator.id,
      });
      await expect(adminPage.getByTestId('market-pause-notice-note')).toHaveText(updateNote);
      await expect(page.getByTestId('market-detail-pause-reason')).toContainText(updateNote);
      const updated = (await publicMarketOf(request, market.id)).judgingRecord.pauses[0]!.notices;
      expect(updated).toEqual([
        { revision: 2, note: updateNote, nextNoticeAt: nextAt, confirmedAt: expect.any(String) },
        initial,
      ]);
      expect(Date.parse(updated[0]!.confirmedAt)).toBeGreaterThan(Date.parse(initial.confirmedAt));
      await expect(page.getByTestId('market-detail-pause-confirmed-at-viewer-zone')).toHaveText(
        formatKst(updated[0]!.confirmedAt),
      );
      await expect(page.getByTestId('market-detail-pause-next-viewer-zone')).toHaveText(
        formatKst(nextAt),
      );
      expect(await documentSurvived(page)).toBe(true);
      await letToastsGo(adminPage);

      // --- #189 기준 6 (조기 결과, N03 §9 '시장 전체 거래 중단이 보이고 주문이 막힌다'): the member
      // sees the pause with no order area — no column, no 매수 bar — and the order that rested
      // ended with it as 일시 중단 (orders.spec.ts's 주문 취소); a new order is refused as 일시 중단.
      await memberPage.goto(`/markets/${market.slug}`);
      await expect(memberPage.getByTestId('market-status-badge')).toHaveText(
        copy.marketStatusPaused,
      );
      await expect(memberPage.getByTestId('market-status-notice')).toContainText(
        copy.marketPausedNotice,
      );
      await expect(memberPage.getByTestId('order-area')).toHaveCount(0);
      await expect(memberPage.getByTestId('order-entry-bar')).toHaveCount(0);
      await expect(memberPage.getByTestId('market-order-book-reason')).toHaveText(
        copy.marketBookReasonPaused,
      );
      await expectNoExcludedText(memberPage);
      await memberPage.goto(`/my/orders/${resting.order.id}`);
      await expect(memberPage.getByTestId('order-detail-status')).toHaveText(
        copy.orderStatusCancelled,
      );
      await expect(memberPage.getByTestId('order-detail-reason')).toHaveText(
        copy.orderCancelNamePaused,
      );
      const refused = await placeOrder(memberPage.request, market.id, crypto.randomUUID(), {
        outcome: 'YES',
        side: 'buy',
        timeInForce: 'gtc',
        limitPriceCoin: 30,
        qty: 1,
      });
      expect(refused.order).toMatchObject({ status: 'rejected', rejectReason: 'paused' });

      // --- 재개·조기 마감: an early result's pause closes early alone — every market's rules say so
      // (M15-D13; the owner's answer of 2026-12-12 '코드에서 막기', ADR-0223). A 재개 sent all the
      // same is refused, and the market stays paused.
      expect(
        await refusalOf(
          await sendPauseDecision(admin, market.id, 'resume'),
          400,
          'VALIDATION_ERROR',
        ),
      ).toEqual([{ path: ['path'], message: 'early close only' }]);
      expect((await adminMarketOf(admin, market.id)).status).toBe('paused');
      // A paused market is not paused again.
      expect(
        await refusalOf(
          await sendPause(admin, market.id, 'ledger_failure'),
          400,
          'VALIDATION_ERROR',
        ),
      ).toEqual([{ path: ['status'], message: 'not open' }]);
      // The dialog names the pause's reason, asks no review result, and has 재개 off from the
      // start with the one sentence why; 조기 마감 is the path left, and the confirm names it.
      await letToastsGo(adminPage);
      await adminPage.getByTestId('market-pause-decide').click();
      const decideDialog = adminPage.getByTestId('market-pause-decide-dialog');
      const decideConfirm = decideDialog.getByTestId('market-pause-decide-dialog-confirm');
      await expect(decideDialog).toContainText(copy.adminMarketPauseDecideBody);
      await expect(decideDialog.getByTestId('market-pause-decide-pause-reason')).toHaveText(
        `${copy.adminMarketPauseReason} ${copy.pauseReasonEarlyResult}`,
      );
      await expect(decideDialog.getByTestId('market-pause-decide-review-judgeable')).toHaveCount(0);
      const resume = decideDialog.getByTestId('market-pause-decide-path-resume');
      await expect(resume).toHaveAttribute('data-disabled');
      await expect(resume).toHaveAttribute('data-state', 'unchecked');
      const earlyCloseOnly = decideDialog.getByTestId('market-pause-decide-early-close-only');
      await expect(earlyCloseOnly).toHaveText(copy.pauseEarlyResultEarlyCloseOnly);
      await expect(earlyCloseOnly).toHaveAttribute('data-reason', 'early_result');
      await expect(decideConfirm).toHaveText(copy.adminMarketPauseDecide);
      await expect(decideConfirm).toBeDisabled();
      await decideDialog.getByTestId('market-pause-decide-path-early_close').click();
      await expect(decideConfirm).toHaveText(copy.pausePathEarlyClose);
      await expect(decideConfirm).toBeDisabled();
      await decideDialog.getByTestId('market-pause-decide-reason').fill(decisionReason);
      await expect(decideConfirm).toBeEnabled();
      const decided = nextWrite(adminPage, market.id, '/pause-decisions');
      await decideConfirm.click();
      // Naming the pause the dialog opened on (ADR-0102 9-2).
      expect((await decided).postDataJSON()).toEqual({
        pauseId,
        path: 'early_close',
        reviewResult: null,
        reason: decisionReason,
        expectedAccountId: operator.id,
      });

      // --- the market closes at once — it traded, so 거래 마감 and not 취소 (#20) — and the pause
      // ends as 조기 마감.
      await expect(adminPage.getByText(copy.adminMarketPauseEarlyClosed)).toBeVisible();
      await expect(decideDialog).toHaveCount(0);
      await expect(adminPage.getByTestId('market-detail-status')).toHaveText(
        copy.marketStatusClosed,
      );
      await expect(panel).toHaveAttribute('data-status', 'closed');
      await expect(adminPage.getByTestId('market-pause-current')).toHaveCount(0);
      await expect(adminPage.getByTestId('market-pause-decide')).toHaveCount(0);
      await expect(adminPage.getByTestId('market-pause-start')).toHaveCount(0);
      // The 일시 중단 기록: the pause ended as 조기 마감, who paused it, who ended it and why.
      await expect(adminPage.getByTestId('market-pause-history-0')).toHaveAttribute(
        'data-end',
        'early_closed',
      );
      await expect(adminPage.getByTestId('market-pause-history-0-end')).toHaveText(
        copy.pauseEndEarlyClosed,
      );
      const rows = adminPage.getByTestId('market-pause-history-0-rows');
      await expect(rows).toContainText(`${copy.adminMarketPausedBy} ${operatorName}`);
      await expect(rows).toContainText(`${copy.pauseLogEndedBy} ${operatorName}`);
      await expect(rows).toContainText(`${copy.pauseLogEndReason} ${decisionReason}`);
      // The other admin's decision of the same pause comes second: refused, nothing changed.
      expect(
        await refusalOf(
          await sendPauseDecision(otherAdmin, market.id, 'early_close', { pauseId }),
          400,
          'VALIDATION_ERROR',
        ),
      ).toEqual([{ path: ['status'], message: 'not paused' }]);
    } finally {
      await adminContext.close();
      await memberContext.close();
    }

    // --- the visitor's detail, never reloaded: 거래 마감 and its notice, and the 호가창's 마감 line
    // (#122, ADR-0138).
    await expect(badge).toHaveText(copy.marketStatusClosed);
    await expect(page.getByTestId('market-status-notice')).toContainText(copy.marketClosedNotice);
    await expect(page.getByTestId('market-order-book-reason')).toHaveText(
      copy.marketBookReasonClosed,
    );
    expect(await documentSurvived(page)).toBe(true);

    // --- the records: `closed` after `paused`, both the admin's and naming the pause; the pause
    // ended as 조기 마감 with no review result (an early result takes none); the close the
    // scheduled one still — the actual instant is the event's `closedAt`.
    const closed = await adminMarketOf(admin, market.id);
    const [pause] = closed.pause.history;
    if (pause === undefined) throw new Error('no pause recorded');
    expect(closed.status).toBe('closed');
    expect(Date.parse(closed.closeAt)).toBe(Date.parse(market.closeAt));
    expect(closed.events.slice(0, 2)).toMatchObject([
      {
        type: 'closed',
        actorId: operator.id,
        fromStatus: 'paused',
        toStatus: 'closed',
        payload: { source: 'early_close', pauseId: pause.id, reviewResult: null },
      },
      { type: 'paused', actorId: operator.id, payload: { pauseId: pause.id } },
    ]);
    expect(pause).toMatchObject({
      reason: 'early_result',
      note,
      resultPublishedAt: publishedAt,
      pausedBy: { id: operator.id },
      reviewResult: null,
      endKind: 'early_closed',
      endedBy: { id: operator.id },
      endReason: decisionReason,
    });
    await expect(page.getByTestId('market-summary-close')).toContainText(copy.judgingEarlyClosedAt);
    await expect(page.getByTestId('market-summary-close')).toContainText(formatKst(pause.endedAt!));
    await expect(page.getByTestId('market-core-rules-close')).toContainText(
      formatKst(market.closeAt),
    );
    // The public history survives the close, but the decision's reason and the administrator
    // remain private in both the API and server HTML.
    const publicClosed = await publicMarketOf(request, market.id);
    expect(publicClosed.judgingRecord.pauses).toEqual([
      {
        reason: 'early_result',
        note,
        resultPublishedAt: publishedAt,
        pausedAt: pause.pausedAt,
        notices: pause.notices,
        reviewResult: null,
        endKind: 'early_closed',
        endedAt: pause.endedAt,
      },
    ]);
    const publicBody = JSON.stringify(publicClosed);
    const html = await (await request.get(`/markets/${market.slug}`)).text();
    for (const shown of [note, publishedAt]) {
      expect(publicBody).toContain(shown);
      expect(html).toContain(shown);
    }
    for (const hidden of [operator.id, pause.id, decisionReason]) {
      expect(publicBody).not.toContain(hidden);
      expect(html).not.toContain(hidden);
    }
  });

  test('담보·원장 장애로 멈춘 시장은 관리자가 화면에서 재개하면 방문자의 상세가 리프레시 없이 다시 거래 중이 되고, 두 번째 일시 중단은 실질 기준 변경이고 검토 결과가 판정 불가면 재개를 고를 수 없어 조기 마감만 하며, 방문자의 상세가 리프레시 없이 마감되고 거래 마감 시각은 예정된 그대로다', async ({
    admin,
    browser,
    page,
    request,
  }) => {
    const operator = await meOf(admin);
    const market = await createOpenMarket(admin);
    // One pair traded by the helper's members: an early close with no fill of a person's account
    // cancels the market instead (#20, the next test).
    await tradeOnce(admin, market.id);
    const note = `사건의 판정 기준이 실질적으로 바뀌었습니다 ${market.tag}`;
    const earlyCloseReason = `바뀐 기준으로는 기존 규칙으로 판정할 수 없습니다 ${market.tag}`;
    const resumeReason = `원장 복구를 확인했고 거래를 이어 가도 됩니다 ${market.tag}`;

    // --- the visitor, signed out, in the market's room first: 거래 중.
    const joined = subscribed(page, market.id);
    await page.goto(`/markets/${market.slug}`);
    await joined;
    const badge = page.getByTestId('market-status-badge');
    await expect(badge).toHaveText(copy.marketStatusOpen);
    await markDocument(page);

    const adminContext = await browser.newContext();
    try {
      // --- a first pause, for 담보·원장 장애, resumed: a market pauses again after a resume, and
      // this reason's 재개 is as it was (ADR-0223 leaves it alone). Its reason takes no review
      // result, which the API refuses. The visitor's detail turns 거래 일시 중단 on its own.
      const firstPauseId = lastingPauseOf(await pauseMarket(admin, market.id, 'ledger_failure'));
      await expect(badge).toHaveText(copy.marketStatusPaused);
      await expect(page.getByTestId('market-order-book-reason')).toHaveText(
        copy.marketBookReasonPaused,
      );
      expect(
        await refusalOf(
          await sendPauseDecision(admin, market.id, 'resume', { reviewResult: 'judgeable' }),
          400,
          'VALIDATION_ERROR',
        ),
      ).toEqual([{ path: ['reviewResult'], message: 'only for basis_change' }]);

      // --- 재개 on the detail, with a reason: the dialog asks no review result and says what the
      // path does, and the market trades again at once — the pause ends as 재개.
      const adminPage = await adminContext.newPage();
      await signIn(adminPage, adminAccount.email, adminAccount.password);
      await adminPage.goto(`/admin/markets/${market.id}`);
      await letToastsGo(adminPage);
      await adminPage.getByTestId('market-pause-decide').click();
      const resumeDialog = adminPage.getByTestId('market-pause-decide-dialog');
      const resumeConfirm = resumeDialog.getByTestId('market-pause-decide-dialog-confirm');
      await expect(resumeDialog.getByTestId('market-pause-decide-review-judgeable')).toHaveCount(0);
      await expect(resumeDialog.getByTestId('market-pause-decide-early-close-only')).toHaveCount(0);
      const resumePath = resumeDialog.getByTestId('market-pause-decide-path-resume');
      await expect(resumePath).toContainText(copy.pausePathResumeHint);
      await resumePath.click();
      await expect(resumeConfirm).toHaveText(copy.pausePathResume);
      await expect(resumeConfirm).toBeDisabled();
      await resumeDialog.getByTestId('market-pause-decide-reason').fill(resumeReason);
      await expect(resumeConfirm).toBeEnabled();
      const resumed = nextWrite(adminPage, market.id, '/pause-decisions');
      await resumeConfirm.click();
      expect((await resumed).postDataJSON()).toEqual({
        pauseId: firstPauseId,
        path: 'resume',
        reviewResult: null,
        reason: resumeReason,
        expectedAccountId: operator.id,
      });
      await expect(adminPage.getByText(copy.adminMarketPauseResumed)).toBeVisible();
      await expect(resumeDialog).toHaveCount(0);
      await expect(adminPage.getByTestId('market-pause')).toHaveAttribute('data-status', 'open');
      await expect(adminPage.getByTestId('market-pause-current')).toHaveCount(0);
      await expect(adminPage.getByTestId('market-pause-start')).toBeEnabled();
      await expect(adminPage.getByTestId('market-pause-history-0')).toHaveAttribute(
        'data-end',
        'resumed',
      );
      await expect(adminPage.getByTestId('market-pause-history-0-end')).toHaveText(
        copy.pauseEndResumed,
      );
      // The record: `resumed` by the admin, naming the pause, with no review result (this reason
      // takes none).
      expect((await adminMarketOf(admin, market.id)).events[0]).toMatchObject({
        type: 'resumed',
        actorId: operator.id,
        fromStatus: 'paused',
        toStatus: 'open',
        payload: { pauseId: firstPauseId, reviewResult: null },
      });

      // --- the visitor's detail, never reloaded: 거래 중 again, with no notice — and the 호가창's
      // contracts back in place of its reason line (#122, ADR-0138).
      await expect(badge).toHaveText(copy.marketStatusOpen);
      await expect(page.getByTestId('market-status-notice')).toHaveCount(0);
      await expect(page.getByTestId('market-order-book-reason')).toHaveCount(0);
      await expect(page.getByTestId('market-order-book-yes')).toHaveCount(1);
      expect(await documentSurvived(page)).toBe(true);

      // --- the admin pauses it again, for 실질 기준 변경: no publication instant is asked.
      await letToastsGo(adminPage);
      await adminPage.getByTestId('market-pause-start').click();
      const dialog = adminPage.getByTestId('market-pause-dialog');
      await dialog.getByTestId('market-pause-reason-basis_change').click();
      await expect(dialog.getByTestId('market-pause-published-at')).toHaveCount(0);
      await dialog.getByTestId('market-pause-note').fill(note);
      const nextNoticeAt = minuteIso(Date.now() + 60 * MINUTE_MS);
      await dialog.getByTestId('market-pause-next-notice-at').fill(kstLocalOf(nextNoticeAt));
      await dialog.getByTestId('market-pause-public-note-confirmed').click();
      const paused = nextWrite(adminPage, market.id, '/pause');
      await dialog.getByTestId('market-pause-dialog-confirm').click();
      expect((await paused).postDataJSON()).toEqual({
        reason: 'basis_change',
        note,
        resultPublishedAt: null,
        publicNoticeConfirmed: true,
        nextNoticeAt,
        expectedAccountId: operator.id,
      });
      await expect(adminPage.getByText(copy.adminMarketPaused)).toBeVisible();
      await expect(adminPage.getByTestId('market-pause')).toHaveAttribute('data-status', 'paused');
      // The newest pause first: this one lasting, the first ended as 재개.
      await expect(adminPage.getByTestId('market-pause-history-0')).toHaveAttribute(
        'data-end',
        'ongoing',
      );
      await expect(adminPage.getByTestId('market-pause-history-1')).toHaveAttribute(
        'data-end',
        'resumed',
      );
      await expect(badge).toHaveText(copy.marketStatusPaused);
      const pauseId = lastingPauseOf(await adminMarketOf(admin, market.id));
      expect(pauseId).not.toBe(firstPauseId);

      // A decision naming the first pause, ended by its 재개, decides nothing of this one — not
      // even a path this pause's reason allows: refused before the reason's rules are looked at
      // (ADR-0102 9-2), and the market stays paused.
      expect(
        await refusalOf(
          await sendPauseDecision(admin, market.id, 'early_close', {
            pauseId: firstPauseId,
            reviewResult: 'not_judgeable',
          }),
          400,
          'VALIDATION_ERROR',
        ),
      ).toEqual([{ path: ['pause'], message: 'stale' }]);
      expect((await adminMarketOf(admin, market.id)).status).toBe('paused');

      // A 실질 기준 변경 pause ends with its review result, and 판정 불가 takes no
      // 재개 (#173 item 4: no reopening on rules that cannot judge the market).
      expect(
        await refusalOf(
          await sendPauseDecision(admin, market.id, 'resume'),
          400,
          'VALIDATION_ERROR',
        ),
      ).toEqual([{ path: ['reviewResult'], message: 'required' }]);
      expect(
        await refusalOf(
          await sendPauseDecision(admin, market.id, 'resume', {
            reviewResult: 'not_judgeable',
          }),
          400,
          'VALIDATION_ERROR',
        ),
      ).toEqual([{ path: ['path'], message: 'early close only' }]);

      // --- the dialog: the review result first; 판정 가능 leaves the choice (Q1), and 판정 불가 drops
      // a 재개 picked before it, turns 재개 off and says why. 조기 마감's own line says the market
      // closes at once and is never reopened.
      await letToastsGo(adminPage);
      await adminPage.getByTestId('market-pause-decide').click();
      const decideDialog = adminPage.getByTestId('market-pause-decide-dialog');
      const decideConfirm = decideDialog.getByTestId('market-pause-decide-dialog-confirm');
      const resume = decideDialog.getByTestId('market-pause-decide-path-resume');
      const earlyClose = decideDialog.getByTestId('market-pause-decide-path-early_close');
      await expect(decideDialog.getByTestId('market-pause-decide-pause-reason')).toHaveText(
        `${copy.adminMarketPauseReason} ${copy.pauseReasonBasisChange}`,
      );
      await decideDialog.getByTestId('market-pause-decide-review-judgeable').click();
      await resume.click();
      await decideDialog.getByTestId('market-pause-decide-reason').fill(earlyCloseReason);
      await expect(decideConfirm).toBeEnabled();
      await decideDialog.getByTestId('market-pause-decide-review-not_judgeable').click();
      await expect(resume).toHaveAttribute('data-disabled');
      await expect(resume).toHaveAttribute('data-state', 'unchecked');
      await expect(decideDialog.getByTestId('market-pause-decide-early-close-only')).toHaveText(
        copy.pauseReviewNotJudgeableHint,
      );
      await expect(decideConfirm).toBeDisabled();
      await expect(earlyClose).toContainText(copy.pausePathEarlyCloseHint);
      await earlyClose.click();
      await expect(decideConfirm).toBeEnabled();
      const decided = nextWrite(adminPage, market.id, '/pause-decisions');
      await decideConfirm.click();
      expect((await decided).postDataJSON()).toEqual({
        pauseId,
        path: 'early_close',
        reviewResult: 'not_judgeable',
        reason: earlyCloseReason,
        expectedAccountId: operator.id,
      });
      await expect(adminPage.getByText(copy.adminMarketPauseEarlyClosed)).toBeVisible();
      await expect(adminPage.getByTestId('market-detail-status')).toHaveText(
        copy.marketStatusClosed,
      );
      // The table keeps the scheduled close and gives the real one beside it.
      const endedAt = (await adminMarketOf(admin, market.id)).pause.history[0]?.endedAt ?? '';
      await expect(adminPage.getByTestId('market-detail-early-closed-at')).toContainText(
        formatKst(endedAt),
      );
      await expect(adminPage.getByTestId('market-pause')).toHaveAttribute('data-status', 'closed');
      await expect(adminPage.getByTestId('market-pause-history-0')).toHaveAttribute(
        'data-end',
        'early_closed',
      );
      await expect(adminPage.getByTestId('market-pause-history-0-end')).toHaveText(
        copy.pauseEndEarlyClosed,
      );
      await expect(adminPage.getByTestId('market-pause-history-0-rows')).toContainText(
        `${copy.pauseLogReviewResult} ${copy.pauseReviewNotJudgeable}`,
      );
      await expect(adminPage.getByTestId('market-pause-history-1')).toHaveAttribute(
        'data-end',
        'resumed',
      );
      await expect(adminPage.getByTestId('market-pause-decide')).toHaveCount(0);
      await expect(adminPage.getByTestId('market-pause-start')).toHaveCount(0);

      // The 이벤트 로그 names the close 조기 마감, with its review result.
      const closedEvent = (await adminMarketOf(admin, market.id)).events[0];
      const closedRow = adminPage.getByTestId(`market-event-${String(closedEvent?.id)}`);
      await expect(closedRow).toContainText(copy.eventEarlyClosed);
      await expect(closedRow).toContainText(
        `${copy.pauseLogReviewResult} ${copy.pauseReviewNotJudgeable}`,
      );
    } finally {
      await adminContext.close();
    }

    // --- the visitor's detail, never reloaded: 거래 마감 and its notice, and the 호가창's 마감 line
    // (#122, ADR-0138).
    await expect(badge).toHaveText(copy.marketStatusClosed);
    await expect(page.getByTestId('market-status-notice')).toContainText(copy.marketClosedNotice);
    await expect(page.getByTestId('market-order-book-reason')).toHaveText(
      copy.marketBookReasonClosed,
    );
    expect(await documentSurvived(page)).toBe(true);

    // --- the records: `closed` by the admin from PAUSED, an early close naming the pause and the
    // review result; the close the scheduled one still — the
    // actual instant is the event's `closedAt` (#80's rule version keeps `close_at`).
    const closed = await adminMarketOf(admin, market.id);
    const [pause, earlier] = closed.pause.history;
    if (pause === undefined || earlier === undefined) throw new Error('two pauses expected');
    expect(closed.status).toBe('closed');
    expect(Date.parse(closed.closeAt)).toBe(Date.parse(market.closeAt));
    expect(closed.events[0]).toMatchObject({
      type: 'closed',
      actorId: operator.id,
      fromStatus: 'paused',
      toStatus: 'closed',
      payload: {
        source: 'early_close',
        pauseId: pause.id,
        reviewResult: 'not_judgeable',
      },
    });
    expect(pause).toMatchObject({
      reason: 'basis_change',
      note,
      resultPublishedAt: null,
      reviewResult: 'not_judgeable',
      endKind: 'early_closed',
      endedBy: { id: operator.id },
    });
    expect(earlier).toMatchObject({ reason: 'ledger_failure', endKind: 'resumed' });
    expect(Date.parse((await publicMarketOf(request, market.id)).closeAt)).toBe(
      Date.parse(market.closeAt),
    );
    // Never reopened, never paused again.
    expect(
      await refusalOf(
        await sendPauseDecision(admin, market.id, 'resume', { reviewResult: 'judgeable' }),
        400,
        'VALIDATION_ERROR',
      ),
    ).toEqual([{ path: ['status'], message: 'not paused' }]);
    expect(
      await refusalOf(await sendPause(admin, market.id, 'basis_change'), 400, 'VALIDATION_ERROR'),
    ).toEqual([{ path: ['status'], message: 'not open' }]);
  });

  test('사용자가 낀 체결이 한 건도 없는 시장의 조기 마감은 마감 대신 취소가 되고, 방문자의 상세가 리프레시 없이 취소가 되며, 이벤트 로그는 취소와 그 사유다', async ({
    admin,
    browser,
    page,
    request,
  }) => {
    // #20 (ADR-0117; ADR-0107 결정 4 '#120·#20'): nobody traded, so the early close ends
    // the market CANCELLED — the result type empty, no judgement — with the system sentence.
    const operator = await meOf(admin);
    const market = await createOpenMarket(admin);
    await pauseMarket(admin, market.id, 'basis_change');

    const joined = subscribed(page, market.id);
    await page.goto(`/markets/${market.slug}`);
    await joined;
    const badge = page.getByTestId('market-status-badge');
    await expect(badge).toHaveText(copy.marketStatusPaused);
    await markDocument(page);

    const adminContext = await browser.newContext();
    try {
      const adminPage = await adminContext.newPage();
      await signIn(adminPage, adminAccount.email, adminAccount.password);
      await adminPage.goto(`/admin/markets/${market.id}`);
      await letToastsGo(adminPage);
      await adminPage.getByTestId('market-pause-decide').click();
      const dialog = adminPage.getByTestId('market-pause-decide-dialog');
      await dialog.getByTestId('market-pause-decide-review-judgeable').click();
      // The path's line says a market nobody traded is cancelled rather than closed.
      const earlyClose = dialog.getByTestId('market-pause-decide-path-early_close');
      await expect(earlyClose).toContainText(copy.pausePathEarlyCloseHint);
      await earlyClose.click();
      await dialog
        .getByTestId('market-pause-decide-reason')
        .fill(`체결 없는 시장을 조기 마감합니다 ${market.tag}`);
      const decided = nextWrite(adminPage, market.id, '/pause-decisions');
      await dialog.getByTestId('market-pause-decide-dialog-confirm').click();
      await decided;
      await expect(adminPage.getByText(copy.adminMarketPauseEarlyCancelled)).toBeVisible();
      await expect(adminPage.getByTestId('market-detail-status')).toHaveText(
        copy.marketStatusCancelled,
      );
      // The pause ended as an early close all the same (the end kind says how the pause ended).
      await expect(adminPage.getByTestId('market-pause-history-0')).toHaveAttribute(
        'data-end',
        'early_closed',
      );
      // The 이벤트 로그: 취소, by the early close, with the system sentence.
      const cancelledEvent = (await adminMarketOf(admin, market.id)).events[0];
      const cancelledRow = adminPage.getByTestId(`market-event-${String(cancelledEvent?.id)}`);
      await expect(cancelledRow).toContainText(copy.eventCancelled);
      await expect(cancelledRow).toContainText(
        `${copy.eventCancelSource} ${copy.eventCancelSourceEarlyClose}`,
      );
      await expect(cancelledRow).toContainText(NO_FILL_CANCEL_REASON);
    } finally {
      await adminContext.close();
    }

    // --- the visitor's detail, never reloaded: 취소 and its notice. The 호가창 says 마감 — a
    // cancelled market's reason in the book is 마감 (ADR-0135 decision 4), the badge says 취소
    // (#122, ADR-0138).
    await expect(badge).toHaveText(copy.marketStatusCancelled);
    await expect(page.getByTestId('market-status-notice')).toContainText(
      copy.marketCancelledNotice,
    );
    await expect(page.getByTestId('market-order-book-reason')).toHaveText(
      copy.marketBookReasonClosed,
    );
    expect(await documentSurvived(page)).toBe(true);

    // --- the records: `cancelled` from PAUSED by the admin, the result type empty; never reopened.
    const cancelled = await adminMarketOf(admin, market.id);
    await expect(page.getByTestId('market-summary-close')).toContainText(copy.judgingEarlyClosedAt);
    await expect(page.getByTestId('market-summary-close')).toContainText(
      formatKst(cancelled.pause.history[0]!.endedAt!),
    );
    await expect(page.getByTestId('market-summary-judgement')).toHaveCount(0);
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.resolvedResult).toBeNull();
    expect(cancelled.events[0]).toMatchObject({
      type: 'cancelled',
      actorId: operator.id,
      fromStatus: 'paused',
      toStatus: 'cancelled',
      payload: { source: 'early_close', reason: NO_FILL_CANCEL_REASON },
    });
    expect(cancelled.pause.history[0]?.endKind).toBe('early_closed');
    const shown = await publicMarketOf(request, market.id);
    expect(shown.status).toBe('cancelled');
    expect(shown.resolvedResult).toBeNull();
    expect(
      await refusalOf(await sendPause(admin, market.id, 'basis_change'), 400, 'VALIDATION_ERROR'),
    ).toEqual([{ path: ['status'], message: 'not open' }]);
  });

  test('거래 일시 중단 중인 시장도 카테고리·태그는 기록과 함께 바로 고치고 규칙 항목은 보충으로만 바뀐다', async ({
    admin,
    browser,
  }) => {
    const operator = await meOf(admin);
    const market = await createOpenMarket(admin);
    const added = freshTag();
    await pauseMarket(admin, market.id, 'ledger_failure');

    const adminContext = await browser.newContext();
    try {
      // --- the edit card of a paused market: the version items are the supplement's, the
      // category, tags and image the card's — saved after a confirmation in its own words.
      const adminPage = await adminContext.newPage();
      await signIn(adminPage, adminAccount.email, adminAccount.password);
      await adminPage.goto(`/admin/markets/${market.id}`);
      await expect(adminPage.getByTestId('market-detail-status')).toHaveText(
        copy.marketStatusPaused,
      );
      await expect(adminPage.getByTestId('market-edit-supplement-only')).toHaveText(
        copy.adminMarketEditSupplementOnly,
      );
      await expect(adminPage.getByTestId('market-edit-locked')).toHaveCount(0);
      const box = adminPage.getByTestId('market-tags-input');
      await box.fill(added);
      await box.press('Enter');
      await expect(adminPage.getByTestId('market-tags-list').locator('li')).toHaveText([
        market.tag,
        added,
      ]);
      await letToastsGo(adminPage);
      await adminPage.getByTestId('market-save').click();
      // The open market's edit confirmation is a ConfirmDialog: `role="alertdialog"`.
      const confirmDialog = adminPage.getByRole('alertdialog');
      await expect(confirmDialog).toContainText(copy.adminMarketEditPausedTitle);
      await expect(confirmDialog).toContainText(copy.adminMarketEditPausedBody);
      const saved = adminPage.waitForRequest(
        (sent) =>
          sent.method() === 'PATCH' &&
          new URL(sent.url()).pathname === `/api/v1/admin/markets/${market.id}`,
      );
      await adminPage.getByTestId('market-edit-confirm').click();
      expect((await saved).postDataJSON()).toEqual({
        tags: [market.tag, added],
        expectedAccountId: operator.id,
      });
      await expect(adminPage.getByText(copy.adminMarketSaved)).toBeVisible();
      await expect(adminPage.getByTestId('market-detail-tags')).toHaveText(
        `${market.tag}, ${added}`,
      );
      // Still paused; a version item is refused as on an open market — a supplement's.
      const edited = await adminMarketOf(admin, market.id);
      expect(edited).toMatchObject({ status: 'paused', tags: [market.tag, added] });
      expect(
        await refusalOf(
          await admin.patch(`/api/v1/admin/markets/${market.id}`, {
            data: {
              title: `${market.title} (고친 제목)`,
              expectedAccountId: await accountIdOf(admin),
            },
          }),
          400,
          'VALIDATION_ERROR',
        ),
      ).toEqual([{ path: ['title'], message: 'supplement only while open' }]);
    } finally {
      await adminContext.close();
    }
  });

  test('거래 중인 시장은 일시 중단을 거치지 않고는 조기 마감할 수 없고 그대로 거래 중이다', async ({
    admin,
  }) => {
    const market = await createOpenMarket(admin);
    const before = await adminMarketOf(admin, market.id);
    expect(
      await refusalOf(
        await sendPauseDecision(admin, market.id, 'early_close', { reviewResult: 'judgeable' }),
        400,
        'VALIDATION_ERROR',
      ),
    ).toEqual([{ path: ['status'], message: 'not paused' }]);
    const after = await adminMarketOf(admin, market.id);
    expect(after.status).toBe('open');
    expect(after.events.map((event) => event.type)).toEqual(
      before.events.map((event) => event.type),
    );
  });

  test('보충을 의미 변경으로 반려한 거래 중인 시장은 일시 중단 칸이 실질 기준 변경과 반려 설명을 채운 일시 중단을 권하고, 누르면 그대로 일시 중단된다', async ({
    admin,
    browser,
  }) => {
    const operator = await meOf(admin);
    const market = await createOpenMarket(admin);
    const reworded = `사건 기한까지 확인 코드가 두 번 발표되면 YES입니다. 확인 코드 ${market.tag}.`;
    const rejection = `두 번 발표를 요구하면 질문의 뜻이 바뀝니다 ${market.tag}`;

    const adminContext = await browser.newContext();
    try {
      // --- a supplement of a YES 조건 that changes what YES means, rejected as 의미 변경. The 반려 does
      // not pause the market (ADR-0101): it stays open.
      const asked = await requestSupplement(admin, market.id, { yesCondition: reworded });
      const supplementId = asked.supplement.pending?.requestId ?? '';
      const rejected = await dataOf<AdminMarket>(
        await sendSupplementDecision(admin, market.id, supplementId, 'reject', {
          rejectReason: 'meaning_change',
          reason: rejection,
        }),
      );
      expect(rejected.status).toBe('open');

      // --- the detail offers the pause in place of the plain button (#172 item 15).
      const adminPage = await adminContext.newPage();
      await signIn(adminPage, adminAccount.email, adminAccount.password);
      await adminPage.goto(`/admin/markets/${market.id}`);
      const offer = adminPage.getByTestId('market-pause-offer');
      await expect(offer).toContainText(copy.adminMarketPauseOffer);
      await expect(adminPage.getByTestId('market-pause-start')).toHaveCount(0);

      // --- pressed, the pause dialog opens as 실질 기준 변경 with the 반려's 설명 as its note, and
      // requires the operator to confirm that the prefilled explanation may be public.
      await letToastsGo(adminPage);
      await adminPage.getByTestId('market-pause-offer-pause').click();
      const dialog = adminPage.getByTestId('market-pause-dialog');
      await expect(dialog.getByTestId('market-pause-reason-basis_change')).toHaveAttribute(
        'data-state',
        'checked',
      );
      await expect(dialog.getByTestId('market-pause-note')).toHaveValue(rejection);
      const confirm = dialog.getByTestId('market-pause-dialog-confirm');
      await expect(confirm).toBeDisabled();
      await expect(dialog.getByTestId('market-pause-public-note-confirmed')).toHaveAttribute(
        'data-state',
        'unchecked',
      );
      const nextNoticeAt = minuteIso(Date.now() + 60 * MINUTE_MS);
      await dialog.getByTestId('market-pause-next-notice-at').fill(kstLocalOf(nextNoticeAt));
      await dialog.getByTestId('market-pause-public-note-confirmed').click();
      await expect(confirm).toBeEnabled();
      const paused = nextWrite(adminPage, market.id, '/pause');
      await confirm.click();
      expect((await paused).postDataJSON()).toEqual({
        reason: 'basis_change',
        note: rejection,
        resultPublishedAt: null,
        publicNoticeConfirmed: true,
        nextNoticeAt,
        expectedAccountId: operator.id,
      });
      await expect(adminPage.getByText(copy.adminMarketPaused)).toBeVisible();
      await expect(adminPage.getByTestId('market-pause')).toHaveAttribute('data-status', 'paused');
      await expect(offer).toHaveCount(0);
      await expect(adminPage.getByTestId('market-pause-current-reason')).toHaveText(
        copy.pauseReasonBasisChange,
      );
      await expect(adminPage.getByTestId('market-pause-current-note')).toHaveText(rejection);
      // The rules stay as they were: still v1, the YES 조건 as it was.
      expect(await adminMarketOf(admin, market.id)).toMatchObject({
        status: 'paused',
        ruleVersion: 1,
        yesCondition: market.yesCondition,
      });
    } finally {
      await leaveNoSupplement(admin, market.id);
      await adminContext.close();
    }
  });

  test('거래 일시 중단 중에도 거래 마감 시각은 예정대로 와서 워커가 마감하고 일시 중단 기록은 예정 마감이며, 그 뒤에는 재개도 조기 마감도 할 수 없다', async ({
    admin,
    browser,
  }) => {
    skipWithoutWorkerProbe();
    test.slow(); // the close is more than a real minute away
    // The admin signs in before the clock starts: CLOSE_IN_MS budgets the market's making, its
    // pause and the page's first load, not a sign-in as well.
    const adminContext = await browser.newContext();
    try {
      const adminPage = await adminContext.newPage();
      await signIn(adminPage, adminAccount.email, adminAccount.password);
      // The helper's members too (their sign-up, once per worker): the market trades one pair
      // before its pause, so the worker's close is 거래 마감 — with no fill it would be 취소 (#20).
      await helperTraders(admin);
      const closeAt = new Date(Date.now() + CLOSE_IN_MS).toISOString();
      const market = await createOpenMarket(admin, { closeAt });
      await tradeOnce(admin, market.id);
      const pauseId = lastingPauseOf(await pauseMarket(admin, market.id, 'basis_change'));

      // --- the detail before the close: 재개·조기 마감 may be decided.
      await adminPage.goto(`/admin/markets/${market.id}`);
      const panel = adminPage.getByTestId('market-pause');
      await expect(panel).toHaveAttribute('data-status', 'paused');
      await expect(adminPage.getByTestId('market-pause-decide')).toBeEnabled();
      await markDocument(adminPage);

      // --- nobody presses anything: at its close the worker closes the paused market — the
      // delayed job the approval registered at the open, or the per-minute scan behind it.
      await expect
        .poll(async () => (await adminMarketOf(admin, market.id)).status, {
          timeout: CLOSE_WAIT_MS,
          intervals: [2_000],
        })
        .toBe('closed');
      const closed = await adminMarketOf(admin, market.id);
      // The worker's: no actor, from PAUSED, its source the job; the pause ended 예정 마감 with
      // nobody ending it, no reason and no review result.
      expect(closed.events[0]).toMatchObject({
        type: 'closed',
        actorId: null,
        fromStatus: 'paused',
        toStatus: 'closed',
        payload: { source: 'job' },
      });
      expect(closed.pause.history[0]).toMatchObject({
        endKind: 'closed_at_close',
        endedBy: null,
        endReason: null,
        reviewResult: null,
      });
      expect(Date.parse(closed.pause.history[0]?.endedAt ?? '')).toBeGreaterThanOrEqual(
        Date.parse(closeAt),
      );
      // A 재개 of the pause that ended so is refused by the status.
      expect(
        await refusalOf(
          await sendPauseDecision(admin, market.id, 'resume', {
            pauseId,
            reviewResult: 'judgeable',
          }),
          400,
          'VALIDATION_ERROR',
        ),
      ).toEqual([{ path: ['status'], message: 'not paused' }]);

      // --- the detail, left open, read it again by itself (it re-reads a market OPEN or PAUSED
      // from its close until it is neither, `tradingMarketPollDelay`): 거래 마감, the pause 예정
      // 마감, and nothing left to decide.
      await expect(panel).toHaveAttribute('data-status', 'closed', {
        timeout: ADMIN_POLL_WAIT_MS,
      });
      expect(await documentSurvived(adminPage)).toBe(true);
      await expect(adminPage.getByTestId('market-pause-history-0')).toHaveAttribute(
        'data-end',
        'closed_at_close',
      );
      await expect(adminPage.getByTestId('market-pause-history-0-end')).toHaveText(
        copy.pauseEndClosedAtClose,
      );
      await expect(adminPage.getByTestId('market-pause-current')).toHaveCount(0);
      await expect(adminPage.getByTestId('market-pause-decide')).toHaveCount(0);
    } finally {
      await adminContext.close();
    }
  });
});

/**
 * The dialogs at a phone's width (PLAN 13 M4 AC 5's 375px, pinned here so both projects measure
 * them): the pause dialog with an early result's publication instant, and the 재개·조기 마감 dialog of a
 * 실질 기준 변경 pause with its review result and 판정 불가's note, stay inside the screen.
 */
test.describe('거래 일시 중단 · 375px', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  /** Whether `dialog` stays inside the screen's width and scrolls nothing sideways itself. */
  async function expectInsideWidth(page: Page, dialog: Locator): Promise<void> {
    const width = await page.evaluate(() => document.documentElement.clientWidth);
    const box = await dialog.boundingBox();
    if (box === null) throw new Error('the dialog has no bounding box');
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    const overflow = await dialog.evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  }

  test('375px에서 일시 중단 창과 재개·조기 마감 창은 가로로 넘치지 않는다', async ({
    admin,
    page,
  }) => {
    const market = await createOpenMarket(admin);
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto(`/admin/markets/${market.id}`);
    await letToastsGo(page);
    await page.getByTestId('market-pause-start').click();
    const dialog = page.getByTestId('market-pause-dialog');
    await dialog.getByTestId('market-pause-reason-early_result').click();
    await expect(dialog.getByTestId('market-pause-published-at')).toBeVisible();
    await expectInsideWidth(page, dialog);

    // Paused for 실질 기준 변경, then the dialog that ends it with 판정 불가 picked.
    await dialog.getByTestId('market-pause-reason-basis_change').click();
    await dialog.getByTestId('market-pause-note').fill(`좁은 화면의 일시 중단 ${market.tag}`);
    const nextNoticeAt = minuteIso(Date.now() + 60 * MINUTE_MS);
    await dialog.getByTestId('market-pause-next-notice-at').fill(kstLocalOf(nextNoticeAt));
    await dialog.getByTestId('market-pause-public-note-confirmed').click();
    await dialog.getByTestId('market-pause-dialog-confirm').click();
    await expect(page.getByTestId('market-pause')).toHaveAttribute('data-status', 'paused');
    await letToastsGo(page);
    await page.getByTestId('market-pause-decide').click();
    const decideDialog = page.getByTestId('market-pause-decide-dialog');
    await decideDialog.getByTestId('market-pause-decide-review-not_judgeable').click();
    await expect(decideDialog.getByTestId('market-pause-decide-early-close-only')).toBeVisible();
    await expectInsideWidth(page, decideDialog);
    await decideDialog.getByTestId('market-pause-decide-dialog-cancel').click();
    await expect(decideDialog).toHaveCount(0);
  });
});
