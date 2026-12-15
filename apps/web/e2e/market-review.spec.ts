import type { APIRequestContext, APIResponse, Locator, Page, Request } from '@playwright/test';
import {
  type AdminMarket,
  type AdminMarketReviewItem,
  MARKET_VALIDATION_CHECKS,
  SEMANTIC_WARNINGS,
  SEMANTIC_REVIEW_PENDING,
  WARNING_REASON_REQUIRED,
  type Market,
  type MarketReviewEventType,
  type MarketReviewRecordedChecklistItem,
} from '@buddha/shared';
import { copy } from '../src/copy';
import { formatKst } from '../src/lib/datetime';
import {
  accountIdOf,
  adminAccount,
  createDraftMarket,
  expect,
  kstLocalOf,
  meOf,
  REVIEW_CHECKLIST,
  secondAdminAccount,
  signIn,
  subscribed,
  test,
  type TestMarket,
} from './helpers';

/**
 * 개설 검수 (#78, ADR-0099; ADR-0093 decision 2 #172 items 4·6, decision 3 '#78 수정 기록의 사유'
 * and '#21 앞당긴 개장'): a complete draft is 검수 제출 on its admin detail, which locks its content
 * (검수 중 — the form and the API refuse an edit); the 검수 대기 list, first in the admin menu's 질문
 * 검토 (#395, ADR-0216), holds it until an admin decides on its 질문 검토 화면 (#403, ADR-0225: the
 * 검수 칸 moved there from the detail, which links to it; the 사용자 노출 미리보기 on the left, the
 * 자동 검증, 운영 설정 and 승인 칸 on the right, one below the other at 375). Any one admin decides it
 * (ADR-0219, N07 §4.3 '관리자 3인 중 1인 승인') — its creator, any admin who edited its content and its
 * submitter too, whom the panel lists as a record (만든·수정한·제출한 관리자) with 승인·반려 on: one admin may
 * make, submit and approve a market alone. An admin approves with every checklist item confirmed
 * and a reason (개장 예정, public), or rejects with a reason from the list and a 설명 the creator reads
 * in the 검수 기록 (초안). Any admin, the creator too, sends a market in review or 개장 예정 back to a
 * draft with a reason (되돌리기) — from 개장 예정 it leaves the public screens: a visitor's open
 * detail says so, its address is a 404. 개장 예정's one change is its scheduled open, with a reason
 * and no new review, still before the close.
 * A draft the open-items check finds incomplete cannot be submitted. 검수 제출 is the one way out of
 * a draft: there is no 열기 beside it since #21 (ADR-0100).
 *
 * Admin 1 (`admin`) makes every market here; admin 2 (`secondAdmin`) decides most of them, and
 * admin 1 decides its own in the one-admin test. The markets are opened publicly by their ASCII
 * slugs (helpers.ts `createDraftMarket`), and a market that reaches 개장 예정 here has its scheduled
 * open an hour ahead, so it stays 개장 예정 while a test looks: the worker opens it only at that
 * time, and an approval past it opens it at once (#21, scheduled-open.spec.ts). Nothing here
 * writes a release setting (docs/SETTINGS.md): no market has an announcement time, so the lead
 * close never depends on one.
 *
 * Every refusal's details, the records (market events, admin actions, approval requests), the lock
 * order and an approval racing a 되돌리기 are the API's integration tests
 * (admin-markets-review.controller.test.ts); the panel per status and viewer, the dialogs' gating,
 * the screen's columns and what a refusal says are unit-tested (market-review-panel.test.tsx,
 * market-review-screen.test.tsx, lib/market-review.test.ts).
 * The 검수 대기 list is oldest first, so a database every earlier run has added to may hold a
 * spec's market past its first page: the list is paged through until it shows (`showInQueue`).
 */

const MINUTE_MS = 60 * 1_000;
const HOUR_MS = 60 * MINUTE_MS;

/**
 * The 내용 버전 of a draft helpers.ts `createDraftMarket` made (#399, ADR-0220): 1 at its creation
 * and 2 with its liquidity version, both admin 1's.
 */
const DRAFT_VERSION = 2;

/** A market's 질문 검토 화면 (#403, ADR-0225): its 검수 칸 and 검수 기록. */
function reviewScreen(id: string): string {
  return `/admin/markets/reviews/${id}`;
}

/** A 내용 버전's name as the screen says it ('v3', lib/market-review.ts `contentVersionName`). */
function versionName(version: number): string {
  return `${copy.contentVersionName}${String(version)}`;
}

/**
 * The 검수 기록's row of an approval's 공개 방식 (#404, M15-D11): 예약 at `at` — the dialog opens on
 * the market's own scheduled open while it is ahead.
 */
function scheduledOpenRow(at: string): string {
  return `${copy.reviewLogOpenTiming} ${copy.adminMarketReviewOpenScheduled} · ${formatKst(at)}`;
}

/** The 검수 기록's rows of a submission's 내용 버전 (#399). */
function submittedVersionRow(version: number): string {
  return `${copy.reviewLogSubmittedVersion} ${versionName(version)}`;
}

/**
 * The 검수 기록's rows of an approval's 내용 버전 (#399): the version, its author (the creator, by
 * nickname), what changed since the last approval (or version 1) and who changed it — `editors`
 * by nickname, the first first.
 */
function approvedVersionRows(
  version: number,
  author: string,
  changed: string[],
  editors: string[],
): string[] {
  return [
    `${copy.reviewLogApprovedVersion} ${versionName(version)}`,
    `${copy.reviewLogAuthor} ${author}`,
    `${copy.reviewLogChangedItems} ${changed.join(' · ')}`,
    `${copy.reviewLogEditors} ${editors.join(' · ')}`,
  ];
}

/**
 * The checklist's items (#172 item 4) as the approval dialog names them, and the eight a 반려 lists
 * and a record before #402 holds (MARKET_REVIEW_RECORDED_CHECKLIST, in its order); the record's
 * type makes it whole. The approval's order is helpers.ts's `REVIEW_CHECKLIST`.
 */
const CHECK_LABEL: Readonly<Record<MarketReviewRecordedChecklistItem, string>> = {
  knownResult: copy.reviewCheckKnownResult,
  ambiguity: copy.reviewCheckAmbiguity,
  duplicate: copy.reviewCheckDuplicate,
  requiredItems: copy.reviewCheckRequiredItems,
  timeOrder: copy.reviewCheckTimeOrder,
  leadClose: copy.reviewCheckLeadClose,
  independence: copy.reviewCheckIndependence,
  liquidity: copy.reviewCheckLiquidity,
};
/** The 반려 사유 list's items but 기타, in their order (#172 item 4; #402 keeps the eight). */
const REJECT_ITEMS = Object.keys(CHECK_LABEL) as MarketReviewRecordedChecklistItem[];

/** The ISO instant of the whole minute `ms` falls in: what a `datetime-local` input holds. */
function minuteIso(ms: number): string {
  return new Date(Math.floor(ms / MINUTE_MS) * MINUTE_MS).toISOString();
}

/** A time the spec set, which the type allows to be null. */
function present(iso: string | null): string {
  if (iso === null) throw new Error('the market has no such time');
  return iso;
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

/**
 * `POST /admin/markets/:id/<write>` as the admin `context` is signed in as (ADR-0092). A 승인 or
 * 반려 names the pending request it decides (`requestId`), and a 승인 the 내용 버전 it approves
 * (`version`, #399), both read here unless the body names them.
 */
async function reviewWrite(
  context: APIRequestContext,
  id: string,
  write: 'submit' | 'approve' | 'reject' | 'revert' | 'reschedule',
  body: Record<string, unknown> = {},
): Promise<APIResponse> {
  const decides = write === 'approve' || write === 'reject';
  const review = decides ? (await adminMarketOf(context, id)).review : undefined;
  const requestId = decides ? (review?.pending?.requestId ?? NO_REQUEST) : undefined;
  const version = write === 'approve' ? review?.contentVersion.version : undefined;
  return context.post(`/api/v1/admin/markets/${id}/${write}`, {
    data: { requestId, version, ...body, expectedAccountId: await accountIdOf(context) },
  });
}

/** A well-formed request id that names no request. */
const NO_REQUEST = '0b6f6a3e-2c1d-4c8e-9f0a-1b2c3d4e5f60';

/** An approval's body: every checklist item confirmed, and its reason. */
function approval(reason: string): Record<string, unknown> {
  return { checklist: REVIEW_CHECKLIST, reason };
}

/**
 * A complete draft of admin 1's whose scheduled open is an hour ahead (#21: the worker opens a 개장
 * 예정 market only at that time, so approved, it stays 개장 예정 here), submitted by admin 1.
 */
async function marketInReview(admin: APIRequestContext): Promise<TestMarket> {
  const market = await createDraftMarket(admin, {
    times: { scheduledOpenAt: minuteIso(Date.now() + HOUR_MS) },
  });
  expect((await dataOf<AdminMarket>(await reviewWrite(admin, market.id, 'submit'))).status).toBe(
    'review',
  );
  return market;
}

/** `marketInReview`, approved by admin 2 with every item and a reason: 개장 예정, public. */
async function scheduledMarket(
  admin: APIRequestContext,
  secondAdmin: APIRequestContext,
): Promise<TestMarket> {
  const market = await marketInReview(admin);
  const approved = await dataOf<AdminMarket>(
    await reviewWrite(secondAdmin, market.id, 'approve', approval('확인했습니다')),
  );
  expect(approved.status).toBe('scheduled');
  return market;
}

/**
 * Sends a market a test left in review back to a draft, so the 검수 대기 list of a persistent
 * database does not grow by the markets of failed runs: the submitter's own 되돌리기 retracts its
 * request. Best effort, for a `finally`.
 */
async function leaveNoReview(context: APIRequestContext, id: string): Promise<void> {
  const market = await adminMarketOf(context, id).catch(() => null);
  if (market?.status !== 'review') return;
  await reviewWrite(context, id, 'revert', { reason: '시험 정리' });
}

/** Every market id the 검수 대기 list holds, read through to its last page. */
async function pendingReviewIds(context: APIRequestContext): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | null = null;
  do {
    const after: string = cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`;
    const response = await context.get(`/api/v1/admin/market-reviews?limit=100${after}`);
    const body = await response.text();
    expect(response.ok(), body).toBe(true);
    const page = JSON.parse(body) as {
      data: AdminMarketReviewItem[];
      meta: { nextCursor: string | null };
    };
    ids.push(...page.data.map((item) => item.marketId));
    cursor = page.meta.nextCursor;
  } while (cursor !== null);
  return ids;
}

/**
 * Presses 더 보기 on the 검수 대기 list until `row` shows (account-restrictions.spec.ts's
 * `showInRequests`): the list is oldest first, and earlier runs may have left markets in review.
 */
async function showInQueue(page: Page, row: Locator): Promise<void> {
  const more = page.getByTestId('admin-market-reviews-more');
  for (let pages = 0; pages < 50; pages += 1) {
    await expect(more.or(row).first()).toBeVisible();
    if (await row.isVisible()) return;
    const next = page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        new URL(response.url()).pathname === '/api/v1/admin/market-reviews',
    );
    await more.click();
    await next;
    await expect(
      page.locator('[data-testid="admin-market-reviews-more"][data-loading]'),
    ).toHaveCount(0);
  }
  await expect(row).toBeVisible();
}

/** The `POST /admin/markets/:id/<write>` this page sends next. */
function nextWrite(page: Page, id: string, write: string): Promise<Request> {
  return page.waitForRequest(
    (request) =>
      request.method() === 'POST' &&
      new URL(request.url()).pathname === `/api/v1/admin/markets/${id}/${write}`,
  );
}

/** A row of the admin market detail (`market-detail-…`): its value. */
const detailRow = (page: Page, testId: string) => page.getByTestId(testId).locator('dd');

/** The 검수 기록's status row: '상태 초안 → 검수 중', as the badges name the statuses. */
function statusRow(from: string, to: string): string {
  return `${copy.reviewLogStatus} ${from} → ${to}`;
}

/**
 * The 검수 기록's entry `index` (0 the newest): its record's type, its name, who wrote it, and its
 * rows (`reviewLogRows`), each '<name> <value>'.
 */
async function expectLogEntry(
  page: Page,
  index: number,
  entry: { type: MarketReviewEventType; label: string; actor: string; rows: string[] },
): Promise<void> {
  const id = `market-review-log-${String(index)}`;
  await expect(page.getByTestId(id)).toHaveAttribute('data-type', entry.type);
  await expect(page.getByTestId(`${id}-type`)).toHaveText(entry.label);
  await expect(page.getByTestId(`${id}-actor`)).toHaveText(entry.actor);
  await expect(page.getByTestId(`${id}-rows`).locator(':scope > *')).toHaveText(entry.rows);
}

/** The 검수 기록's entries, newest first, by type. */
function logTypes(page: Page): Promise<(string | null)[]> {
  return page
    .getByTestId('market-review-log')
    .locator('[data-type]')
    .evaluateAll((entries) => entries.map((entry) => entry.getAttribute('data-type')));
}

test.describe('개설 검수', () => {
  test('검수 대기에서 연 질문 검토 화면은 넓은 화면에서 왼쪽에 회원용 미리보기, 오른쪽에 근거·자동 검증·운영 설정·승인 칸을 두고, 좁은 화면에서는 미리보기 다음에 그 칸들이 차례로 온다', async ({
    admin,
    page,
  }) => {
    // #403 (ADR-0225; N07 §9), AC 1: the member's card, 배경 and 규칙 of the stored row on the left,
    // the 자동 검증 of the version on the right. One column below `lg`, the preview first (I-2).
    const market = await marketInReview(admin);
    try {
      await signIn(page, adminAccount.email, adminAccount.password);
      await page.goto('/admin/markets/reviews');
      const row = page.getByTestId(`admin-market-review-${market.id}`);
      await showInQueue(page, row);
      await page.getByTestId(`admin-market-review-link-${market.id}`).click();
      await expect(page).toHaveURL(reviewScreen(market.id));
      await expect(page.getByTestId('market-review-screen-title')).toHaveText(market.title);
      await expect(page.getByTestId('market-review-screen-status')).toHaveText(
        copy.marketStatusReview,
      );

      // --- left: 사용자 노출 미리보기 — the version it shows, the card (no link: the market has no
      // page yet), 배경 with its 근거 링크 and 규칙.
      const preview = page.getByTestId('market-review-preview');
      await expect(preview.getByTestId('market-review-preview-version')).toHaveText(
        versionName(DRAFT_VERSION),
      );
      const card = preview.getByTestId('market-review-preview-card');
      await expect(card).toContainText(market.title);
      await expect(card.getByRole('link')).toHaveCount(0);
      await expect(card.getByTestId('market-card-no-fills')).toBeVisible();
      await expect(preview.getByTestId('market-review-preview-background-text')).toHaveText(
        present(market.ruleItems.description),
      );
      await expect(
        preview.getByTestId('market-review-preview-background-links').locator('li'),
      ).toHaveText(market.ruleItems.backgroundLinks ?? []);
      const rules = preview.getByTestId('market-review-preview-rules');
      await expect(preview.getByTestId('market-review-preview-core-yes')).toHaveText(
        market.yesCondition,
      );
      await expect(preview.getByTestId('market-review-preview-core-payout')).toContainText(
        copy.marketPayoutCriteria,
      );
      await expect(rules).toContainText(market.yesCondition);
      await expect(rules).toContainText(market.ruleItems.noCondition);

      // --- right: 근거 (nothing collected), the 자동 검증 of the version — every check passed —,
      // 운영 설정 with the scheduled open, and the 승인 칸 with 승인 on.
      const side = page.getByTestId('market-review-side');
      await expect(side.getByTestId('market-review-evidence-empty')).toHaveText(
        copy.adminMarketReviewEvidenceEmpty,
      );
      const line = side.getByTestId('market-review-validation');
      await expect(line).toHaveAttribute('data-result', 'passed');
      await expect(line).toHaveText(
        `${copy.adminMarketValidation}: ${copy.adminMarketValidationPassed}`,
      );
      await expect(
        side.getByTestId('market-review-validation-checks').getByRole('listitem'),
      ).toHaveCount(MARKET_VALIDATION_CHECKS.length - SEMANTIC_WARNINGS.length);
      await expect(
        side.getByTestId('market-operations-scheduled-open-at').locator('dd'),
      ).toHaveText(formatKst(present(market.times.scheduledOpenAt)));
      await expect(side.getByTestId('market-review')).toHaveAttribute('data-status', 'review');
      await expect(side.getByTestId('market-review-approve')).toBeEnabled();

      // --- the columns: side by side from `lg` (1280), one under the other at 375 — the preview
      // first — with nothing wider than the screen.
      const left = await preview.boundingBox();
      const right = await side.boundingBox();
      if (left === null || right === null) throw new Error('a column is not drawn');
      if ((page.viewportSize()?.width ?? 0) >= 1024) {
        expect(right.x).toBeGreaterThanOrEqual(left.x + left.width);
        expect(Math.abs(right.y - left.y)).toBeLessThan(2);
      } else {
        expect(right.y).toBeGreaterThanOrEqual(left.y + left.height);
        expect(Math.abs(right.x - left.x)).toBeLessThan(2);
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);

      // --- an address that names no market: 찾을 수 없습니다, and the way back to 검수 대기.
      await page.goto('/admin/markets/reviews/not-a-uuid');
      await expect(page.getByTestId('market-review-screen-not-found')).toHaveText(
        copy.adminMarketNotFound,
      );
      await page.getByTestId('market-review-screen-back').click();
      await expect(page).toHaveURL(/\/admin\/markets\/reviews$/);
    } finally {
      await leaveNoReview(admin, market.id);
    }
  });

  test('관리자가 완전한 초안을 상세에서 검수 제출하면 검수 중이 되어 내용이 잠기고 검수 기록에 남으며, 만든·제출한 관리자에게도 승인·반려가 켜져 있고, 다른 관리자가 검수 대기에서 찾아 체크리스트를 모두 확인하고 사유와 함께 승인하면 개장 예정이 되어 공개 상세에 보이고 검수 대기에서 빠진다', async ({
    admin,
    secondAdmin,
    browser,
    page,
    request,
  }) => {
    const [first, second] = await Promise.all([meOf(admin), meOf(secondAdmin)]);
    const firstName = first.profile.nickname;
    const secondName = second.profile.nickname;
    const market = await createDraftMarket(admin, {
      times: { scheduledOpenAt: minuteIso(Date.now() + HOUR_MS) },
    });
    const reason = `체크리스트를 모두 확인했습니다 ${market.tag}`;

    const firstContext = await browser.newContext();
    const secondContext = await browser.newContext();
    try {
      // --- admin 1, the creator: the draft's 검수 on its 질문 검토 화면, before anything is
      // submitted.
      const firstPage = await firstContext.newPage();
      await signIn(firstPage, adminAccount.email, adminAccount.password);
      await firstPage.goto(reviewScreen(market.id));
      const screenStatus = firstPage.getByTestId('market-review-screen-status');
      const panel = firstPage.getByTestId('market-review');
      await expect(screenStatus).toHaveText(copy.marketStatusDraft);
      await expect(panel).toHaveAttribute('data-status', 'draft');
      await expect(firstPage.getByTestId('market-review-log-empty')).toHaveText(
        copy.adminMarketReviewLogEmpty,
      );
      // The creator also wrote the draft's liquidity settings (#72): both roles, a record.
      const parties = firstPage.getByTestId('market-review-parties');
      await expect(parties.getByRole('listitem')).toHaveCount(1);
      await expect(parties).toContainText(copy.adminMarketReviewPartiesHint);
      const creatorRow = firstPage.getByTestId(`market-review-party-${first.id}`);
      await expect(creatorRow).toHaveAttribute('data-viewer', 'true');
      await expect(creatorRow).toHaveText(
        `${firstName} ${copy.adminMarketReviewViewer} · ${copy.adminMarketReviewRoleCreator} · ` +
          copy.adminMarketReviewRoleEditor,
      );
      await expect(firstPage.getByTestId('market-review-actions')).toHaveCount(0);
      // --- its admin detail, where the draft is edited and submitted: the 질문 검토 card in the
      // 검수 칸's old place (#403). Nothing is missing: 검수 제출 is on, the one way out of a
      // draft — no 열기 (#21).
      await firstPage.getByTestId('market-review-screen-detail-link').click();
      await expect(firstPage).toHaveURL(`/admin/markets/${market.id}`);
      const status = firstPage.getByTestId('market-detail-status');
      await expect(status).toHaveText(copy.marketStatusDraft);
      await expect(firstPage.getByTestId('market-review')).toHaveCount(0);
      await expect(firstPage.getByTestId('market-review-screen-link')).toHaveText(
        copy.adminMarketReviewScreenOpen,
      );
      await expect(firstPage.getByTestId('market-open-items')).toHaveCount(0);
      await expect(firstPage.getByTestId('market-review-submit')).toBeEnabled();
      await expect(firstPage.getByTestId('market-open')).toHaveCount(0);

      // --- 검수 제출: one press, naming the admin on screen (ADR-0092).
      const submitted = nextWrite(firstPage, market.id, 'submit');
      await firstPage.getByTestId('market-review-submit').click();
      expect((await submitted).postDataJSON()).toEqual({ expectedAccountId: first.id });
      await expect(firstPage.getByText(copy.adminMarketReviewSubmitted)).toBeVisible();
      await expect(status).toHaveText(copy.marketStatusReview);
      await expect(firstPage.getByTestId('market-review-submit')).toHaveCount(0);
      await expect(firstPage.getByTestId('market-open')).toHaveCount(0);

      // --- in review the content stays editable since #404 (M15-D10): each save a new 내용 버전,
      // which the approval names — the form says so (no edit here: the approval below names the
      // submitted version).
      await expect(firstPage.getByTestId('market-edit-locked')).toHaveCount(0);
      await expect(firstPage.getByTestId('market-edit-review-note')).toHaveText(
        copy.adminMarketEditReviewNote,
      );
      await expect(firstPage.getByTestId('market-title')).toBeEnabled();

      // --- back on the 질문 검토 화면 by the detail's card: the request, who and when.
      await firstPage.getByTestId('market-review-screen-link').click();
      await expect(firstPage).toHaveURL(reviewScreen(market.id));
      await expect(screenStatus).toHaveText(copy.marketStatusReview);
      await expect(panel).toHaveAttribute('data-status', 'review');
      await expect(firstPage.getByTestId('market-review-pending-by')).toHaveText(firstName);
      // And when (#78's acceptance criteria: the submitter and the time stay), as the API kept it.
      const pending = (await adminMarketOf(admin, market.id)).review.pending;
      expect(pending?.requestedBy.id).toBe(first.id);
      await expect(firstPage.getByTestId('market-review-pending-at')).toHaveText(
        formatKst(pending?.requestedAt ?? ''),
      );
      await expectLogEntry(firstPage, 0, {
        type: 'submitted',
        label: copy.eventSubmitted,
        actor: firstName,
        rows: [
          statusRow(copy.marketStatusDraft, copy.marketStatusReview),
          submittedVersionRow(DRAFT_VERSION),
        ],
      });
      // The creator and liquidity editor is the submitter too: all three roles in one row.
      await expect(creatorRow).toHaveText(
        `${firstName} ${copy.adminMarketReviewViewer} · ${copy.adminMarketReviewRoleCreator} · ` +
          `${copy.adminMarketReviewRoleEditor} · ${copy.adminMarketReviewRoleRequester}`,
      );

      // --- the creator, who submitted it too, may decide it (ADR-0219): 승인, 반려 and 되돌리기 are
      // on, with no note. Admin 2 decides it here; the one-admin test below has admin 1 approve.
      await expect(firstPage.getByTestId('market-review-exclusion')).toHaveCount(0);
      await expect(firstPage.getByTestId('market-review-approve')).toBeEnabled();
      await expect(firstPage.getByTestId('market-review-reject')).toBeEnabled();
      await expect(firstPage.getByTestId('market-review-revert')).toBeEnabled();

      // --- admin 2: 검수 대기, first in the menu's 질문 검토 (#395, ADR-0216), lists it with who
      // submitted it and who made it.
      const secondPage = await secondContext.newPage();
      await signIn(secondPage, secondAdminAccount.email, secondAdminAccount.password);
      await secondPage.goto('/admin/markets');
      const area = secondPage
        .getByTestId('admin-nav')
        .getByRole('group', { name: copy.adminNavReview, exact: true });
      const queueLink = area.getByRole('link', { name: copy.adminMarketReviews, exact: true });
      await expect(queueLink).toBeVisible();
      expect((await area.getByRole('link').allTextContents())[0]).toBe(copy.adminMarketReviews);
      await queueLink.click();
      await expect(secondPage).toHaveURL(/\/admin\/markets\/reviews$/);
      await expect(secondPage.getByTestId('admin-market-reviews')).toBeVisible();
      const row = secondPage.getByTestId(`admin-market-review-${market.id}`);
      await showInQueue(secondPage, row);
      await expect(row).toContainText(market.title);
      await expect(
        secondPage.getByTestId(`admin-market-review-requested-by-${market.id}`),
      ).toHaveText(firstName);
      await expect(
        secondPage.getByTestId(`admin-market-review-created-by-${market.id}`),
      ).toHaveText(firstName);
      await secondPage.getByTestId(`admin-market-review-link-${market.id}`).click();
      await expect(secondPage).toHaveURL(reviewScreen(market.id));

      // --- its 질문 검토 화면: the markets with the same YES condition and event deadline — none,
      // the condition holding the market's own tag — and admin 1 in the record, not the viewer.
      await expect(secondPage.getByTestId('market-review-screen-status')).toHaveText(
        copy.marketStatusReview,
      );
      await expect(secondPage.getByTestId('market-review-same-condition-empty')).toHaveText(
        copy.adminMarketReviewSameConditionEmpty,
      );
      await expect(
        secondPage.getByTestId('market-review-parties').getByRole('listitem'),
      ).toHaveCount(1);
      await expect(secondPage.getByTestId(`market-review-party-${first.id}`)).not.toHaveAttribute(
        'data-viewer',
      );

      // --- 승인: every item a checkbox with its name, in the checklist's order; the confirm waits
      // for all of them and a reason (#172 item 4). It names the submission it was opened on.
      const requested = await adminMarketOf(secondAdmin, market.id);
      await secondPage.getByTestId('market-review-approve').click();
      const dialog = secondPage.getByTestId('market-review-approve-dialog');
      await expect(dialog).toBeVisible();
      expect(
        await dialog
          .getByTestId('market-review-checklist')
          .locator('[data-testid^="market-review-check-"]')
          .evaluateAll((boxes) => boxes.map((box) => box.getAttribute('data-testid'))),
      ).toEqual(REVIEW_CHECKLIST.map((item) => `market-review-check-${item}`));
      const confirm = dialog.getByTestId('market-review-approve-dialog-confirm');
      await expect(confirm).toBeDisabled();
      for (const item of REVIEW_CHECKLIST.slice(0, -1)) {
        const box = dialog.getByTestId(`market-review-check-${item}`);
        await expect(box).toContainText(CHECK_LABEL[item]);
        await box.click();
        await expect(box).toHaveAttribute('data-state', 'checked');
      }
      await dialog.getByTestId('market-review-approve-reason').fill(reason);
      // One item short: still off.
      await expect(confirm).toBeDisabled();
      const last = dialog.getByTestId(`market-review-check-${REVIEW_CHECKLIST.at(-1) ?? ''}`);
      await last.click();
      await expect(last).toHaveAttribute('data-state', 'checked');
      await expect(confirm).toBeEnabled();
      // The 공개 방식 (#404, M15-D11) opens on 예약 at the market's own scheduled open, ahead.
      await expect(dialog.getByTestId('market-review-open-scheduled')).toHaveAttribute(
        'data-state',
        'checked',
      );
      const scheduledOpenAt = present(market.times.scheduledOpenAt);
      await expect(dialog.getByTestId('market-review-open-at')).toHaveValue(
        kstLocalOf(scheduledOpenAt),
      );
      const approved = nextWrite(secondPage, market.id, 'approve');
      await confirm.click();
      expect((await approved).postDataJSON()).toEqual({
        requestId: requested.review.pending?.requestId,
        version: requested.review.contentVersion.version,
        checklist: REVIEW_CHECKLIST,
        reason,
        openTiming: 'scheduled',
        scheduledOpenAt: new Date(scheduledOpenAt).toISOString(),
        // The stored scheduled open the dialog read, which the server compares (ADR-0226 I-6).
        expectedScheduledOpenAt: new Date(scheduledOpenAt).toISOString(),
        expectedAccountId: second.id,
      });
      await expect(secondPage.getByText(copy.adminMarketReviewApproved)).toBeVisible();
      await expect(dialog).toHaveCount(0);

      // --- 개장 예정: still locked, its one change and 되돌리기 offered; the 검수 기록 says who
      // approved it, the checklist and the reason.
      await expect(secondPage.getByTestId('market-review-screen-status')).toHaveText(
        copy.marketStatusScheduled,
      );
      await expect(secondPage.getByTestId('market-review-scheduled')).toHaveText(
        copy.adminMarketReviewScheduledNote,
      );
      await expect(secondPage.getByTestId('market-review-approve')).toHaveCount(0);
      await expect(secondPage.getByTestId('market-review-reschedule')).toBeEnabled();
      await expect(secondPage.getByTestId('market-review-revert')).toBeEnabled();
      await expect(secondPage.getByTestId('market-review-parties')).toHaveCount(0);
      await expectLogEntry(secondPage, 0, {
        type: 'approved',
        label: copy.eventApproved,
        actor: secondName,
        rows: [
          statusRow(copy.marketStatusReview, copy.marketStatusScheduled),
          // Its first approval: admin 1 wrote it, and what changed after version 1 — admin 1's
          // liquidity.
          ...approvedVersionRows(
            DRAFT_VERSION,
            firstName,
            [copy.contentVersionItemLiquidity],
            [firstName],
          ),
          `${copy.reviewLogChecklist} ${String(REVIEW_CHECKLIST.length)}${copy.reviewLogChecklistTail}`,
          scheduledOpenRow(present(market.times.scheduledOpenAt)),
          `${copy.reviewLogReason} ${reason}`,
        ],
      });
      expect(await logTypes(secondPage)).toEqual(['approved', 'submitted']);

      // --- the 검수 대기 list no longer holds it, on screen or on any page of the API's.
      await secondPage.goto('/admin/markets/reviews');
      await expect(
        secondPage
          .getByTestId('admin-market-reviews-list')
          .or(secondPage.getByTestId('admin-market-reviews-empty')),
      ).toBeVisible();
      await expect(row).toHaveCount(0);
      expect(await pendingReviewIds(secondAdmin)).not.toContain(market.id);
    } finally {
      await leaveNoReview(admin, market.id);
      await firstContext.close();
      await secondContext.close();
    }

    // --- a visitor: 개장 예정 is public (#173 item 12), by its address and in the API.
    expect((await dataOf<Market>(await request.get(`/api/v1/markets/${market.slug}`))).status).toBe(
      'scheduled',
    );
    await page.goto(`/markets/${market.slug}`);
    await expect(page.getByTestId('market-status-badge')).toHaveText(copy.marketStatusScheduled);
  });

  test('다른 관리자가 반려 사유를 고르고 설명을 적어 반려하면 초안으로 돌아가고, 만든 관리자는 검수 기록에서 그 사유와 설명을 읽고 다시 검수 제출할 수 있다', async ({
    admin,
    secondAdmin,
    browser,
    page,
  }) => {
    const [first, second] = await Promise.all([meOf(admin), meOf(secondAdmin)]);
    const firstName = first.profile.nickname;
    const secondName = second.profile.nickname;
    const market = await marketInReview(admin);
    const description = `YES 조건의 확인 코드가 무엇인지 출처마다 다르게 읽힙니다 ${market.tag}`;

    const secondContext = await browser.newContext();
    try {
      // --- admin 2: 반려 waits for a reason from the list and a 설명, and names the submission.
      const requested = await adminMarketOf(admin, market.id);
      const secondPage = await secondContext.newPage();
      await signIn(secondPage, secondAdminAccount.email, secondAdminAccount.password);
      await secondPage.goto(reviewScreen(market.id));
      await expect(secondPage.getByTestId('market-review-screen-status')).toHaveText(
        copy.marketStatusReview,
      );
      // Admin 1 created it, set its liquidity and submitted it: all three roles, not the viewer's.
      await expect(secondPage.getByTestId(`market-review-party-${first.id}`)).toHaveText(
        `${firstName} · ${copy.adminMarketReviewRoleCreator} · ` +
          `${copy.adminMarketReviewRoleEditor} · ${copy.adminMarketReviewRoleRequester}`,
      );
      await expect(secondPage.getByTestId('market-review-reject')).toBeEnabled();
      await secondPage.getByTestId('market-review-reject').click();
      const dialog = secondPage.getByTestId('market-review-reject-dialog');
      const select = dialog.getByTestId('market-review-reject-reason');
      const confirm = dialog.getByTestId('market-review-reject-dialog-confirm');
      await expect(select).toHaveValue('');
      // The list is the eight checklist names of before #402 and 기타 (#172 item 4).
      await expect(select.locator('option:not([value=""])')).toHaveText([
        ...REJECT_ITEMS.map((item) => CHECK_LABEL[item]),
        copy.reviewRejectOther,
      ]);
      await expect(confirm).toBeDisabled();
      await select.selectOption('ambiguity');
      await expect(confirm).toBeDisabled();
      await dialog.getByTestId('market-review-reject-description').fill(description);
      await expect(confirm).toBeEnabled();
      const rejected = nextWrite(secondPage, market.id, 'reject');
      await confirm.click();
      expect((await rejected).postDataJSON()).toEqual({
        requestId: requested.review.pending?.requestId,
        rejectReason: 'ambiguity',
        reason: description,
        expectedAccountId: second.id,
      });
      await expect(secondPage.getByText(copy.adminMarketReviewRejected)).toBeVisible();
      await expect(secondPage.getByTestId('market-review-screen-status')).toHaveText(
        copy.marketStatusDraft,
      );
    } finally {
      await leaveNoReview(admin, market.id);
      await secondContext.close();
    }

    // --- admin 1, the creator: the 검수 기록 says who rejected it, why and the 설명 — no
    // notification (#172 item 4) — and the draft can be fixed and submitted again.
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto(reviewScreen(market.id));
    await expect(page.getByTestId('market-review-screen-status')).toHaveText(
      copy.marketStatusDraft,
    );
    await expectLogEntry(page, 0, {
      type: 'rejected',
      label: copy.eventRejected,
      actor: secondName,
      rows: [
        statusRow(copy.marketStatusReview, copy.marketStatusDraft),
        `${copy.reviewLogRejectReason} ${copy.reviewCheckAmbiguity}`,
        `${copy.reviewLogDescription} ${description}`,
      ],
    });
    await expectLogEntry(page, 1, {
      type: 'submitted',
      label: copy.eventSubmitted,
      actor: firstName,
      rows: [
        statusRow(copy.marketStatusDraft, copy.marketStatusReview),
        submittedVersionRow(DRAFT_VERSION),
      ],
    });
    await page.getByTestId('market-review-screen-detail-link').click();
    await expect(page.getByTestId('market-detail-status')).toHaveText(copy.marketStatusDraft);
    await expect(page.getByTestId('market-edit-locked')).toHaveCount(0);
    await expect(page.getByTestId('market-title')).toBeEnabled();
    await expect(page.getByTestId('market-review-submit')).toBeEnabled();
  });

  test('승인 창을 연 뒤 시장이 초안으로 되돌려져 다시 제출되면 그 창의 승인은 거절되고, 창은 검수 제출이 바뀌었다고 말하며 확인이 꺼진다', async ({
    admin,
    secondAdmin,
    browser,
  }) => {
    // Codex review of #78: a confirmation given to one submission's content decides no other.
    const market = await marketInReview(admin);
    const secondContext = await browser.newContext();
    try {
      const secondPage = await secondContext.newPage();
      await signIn(secondPage, secondAdminAccount.email, secondAdminAccount.password);
      await secondPage.goto(reviewScreen(market.id));
      await secondPage.getByTestId('market-review-approve').click();
      const dialog = secondPage.getByTestId('market-review-approve-dialog');
      for (const item of REVIEW_CHECKLIST) {
        const box = dialog.getByTestId(`market-review-check-${item}`);
        await box.click();
        await expect(box).toHaveAttribute('data-state', 'checked');
      }
      await dialog.getByTestId('market-review-approve-reason').fill(`확인했습니다 ${market.tag}`);
      const confirm = dialog.getByTestId('market-review-approve-dialog-confirm');
      await expect(confirm).toBeEnabled();

      // --- meanwhile admin 1, its submitter, sends it back (retracting the request) and submits it
      // again: a new request on content admin 2 has not seen.
      const sentBack = await reviewWrite(admin, market.id, 'revert', { reason: '고칩니다' });
      expect(sentBack.status(), await sentBack.text()).toBe(200);
      const resubmitted = await reviewWrite(admin, market.id, 'submit');
      expect(resubmitted.status(), await resubmitted.text()).toBe(200);

      // --- admin 2's confirmation names the old request: refused, nothing decided.
      await confirm.click();
      await expect(dialog.getByTestId('market-review-approve-dialog-refusal')).toHaveText(
        copy.errApprovalRetracted,
      );
      await expect(confirm).toBeDisabled();
      const after = await adminMarketOf(secondAdmin, market.id);
      expect(after.status).toBe('review');
      expect(after.review.pending).not.toBeNull();
    } finally {
      await secondContext.close();
    }
  });

  test('승인 창을 연 뒤 다른 관리자가 내용을 고쳐 다시 제출하면 그 창의 승인은 최신 버전이 아니라고 거절되고, 다시 읽은 화면은 새 내용 버전과 바뀐 항목을 보이며, 그 버전을 승인하면 검수 기록에 승인 버전·바뀐 항목·고친 관리자가 남는다', async ({
    admin,
    secondAdmin,
    browser,
  }) => {
    // #399 (ADR-0220, M15-D10): an approval names the 내용 버전 its screen read.
    const [first, second] = await Promise.all([meOf(admin), meOf(secondAdmin)]);
    const market = await marketInReview(admin);
    const shown = (await adminMarketOf(secondAdmin, market.id)).review.contentVersion.version;
    const reason = `새 버전을 확인했습니다 ${market.tag}`;
    const secondContext = await browser.newContext();
    try {
      const secondPage = await secondContext.newPage();
      await signIn(secondPage, secondAdminAccount.email, secondAdminAccount.password);
      await secondPage.goto(reviewScreen(market.id));
      const versionLine = secondPage.getByTestId('market-review-content-version');
      await expect(versionLine).toContainText(
        `${copy.adminMarketReviewContentVersion} ${versionName(shown)}`,
      );
      await secondPage.getByTestId('market-review-approve').click();
      const dialog = secondPage.getByTestId('market-review-approve-dialog');
      for (const item of REVIEW_CHECKLIST) {
        const box = dialog.getByTestId(`market-review-check-${item}`);
        await box.click();
        await expect(box).toHaveAttribute('data-state', 'checked');
      }
      await dialog.getByTestId('market-review-approve-reason').fill(reason);
      const confirm = dialog.getByTestId('market-review-approve-dialog-confirm');
      await expect(confirm).toBeEnabled();

      // --- meanwhile admin 1 sends it back, changes its title and submits it again: version + 1.
      const sentBack = await reviewWrite(admin, market.id, 'revert', { reason: '제목을 고칩니다' });
      expect(sentBack.status(), await sentBack.text()).toBe(200);
      const edited = await dataOf<AdminMarket>(
        await admin.patch(`/api/v1/admin/markets/${market.id}`, {
          data: { title: `${market.title} 고침`, expectedAccountId: first.id },
        }),
      );
      expect(edited.review.contentVersion).toMatchObject({
        version: shown + 1,
        changedItems: ['title'],
        by: { id: first.id },
      });
      const resubmitted = await reviewWrite(admin, market.id, 'submit');
      expect(resubmitted.status(), await resubmitted.text()).toBe(200);

      // --- admin 2's confirmation names the old version: refused as not the latest, nothing
      // decided; the detail read again, the confirm stays off.
      const refused = nextWrite(secondPage, market.id, 'approve');
      await confirm.click();
      expect((await refused).postDataJSON()).toMatchObject({ version: shown });
      await expect(dialog.getByTestId('market-review-approve-dialog-refusal')).toHaveText(
        copy.errMarketReviewVersionNotLatest,
      );
      await expect(confirm).toBeDisabled();
      expect((await adminMarketOf(secondAdmin, market.id)).status).toBe('review');
      // The API says so too.
      expect(
        await refusalOf(
          await reviewWrite(secondAdmin, market.id, 'approve', {
            ...approval(reason),
            version: shown,
          }),
          400,
          'VALIDATION_ERROR',
        ),
      ).toEqual([{ path: ['version'], message: 'not the latest version' }]);

      // --- the screen read again: the new version and what made it; approved, the record says
      // which version, what changed since version 1 and who changed it.
      await dialog.getByTestId('market-review-approve-dialog-cancel').click();
      await expect(dialog).toHaveCount(0);
      await expect(versionLine).toHaveText(
        `${copy.adminMarketReviewContentVersion} ${versionName(shown + 1)} · ` +
          `${copy.adminMarketReviewContentVersionChanged} ${copy.openItemTitle}`,
      );
      await secondPage.getByTestId('market-review-approve').click();
      for (const item of REVIEW_CHECKLIST) {
        await dialog.getByTestId(`market-review-check-${item}`).click();
      }
      await dialog.getByTestId('market-review-approve-reason').fill(reason);
      const approved = nextWrite(secondPage, market.id, 'approve');
      await confirm.click();
      expect((await approved).postDataJSON()).toMatchObject({ version: shown + 1 });
      await expect(secondPage.getByText(copy.adminMarketReviewApproved)).toBeVisible();
      await expect(secondPage.getByTestId('market-review-screen-status')).toHaveText(
        copy.marketStatusScheduled,
      );
      const [entry] = (await adminMarketOf(secondAdmin, market.id)).review.log;
      expect(entry).toMatchObject({
        type: 'approved',
        actor: { id: second.id },
        version: shown + 1,
        author: { id: first.id },
        sinceVersion: null,
        editors: [{ id: first.id }],
      });
      expect(entry?.changedItems).toContain('title');
      const rows = secondPage.getByTestId('market-review-log-0-rows');
      await expect(rows).toContainText(
        `${copy.reviewLogApprovedVersion} ${versionName(shown + 1)}`,
      );
      // Its author is the market's creator, admin 1, though the scheduled market lists no parties.
      await expect(rows).toContainText(`${copy.reviewLogAuthor} ${first.profile.nickname}`);
      await expect(secondPage.getByTestId('market-review-parties')).toHaveCount(0);
      await expect(rows).toContainText(`${copy.reviewLogChangedItems} ${copy.openItemTitle}`);
      await expect(rows).toContainText(`${copy.reviewLogEditors} ${first.profile.nickname}`);
    } finally {
      await secondContext.close();
      await leaveNoReview(admin, market.id);
    }
  });

  test('개장 예정 시장을 만든 관리자가 사유와 함께 초안으로 되돌리면 공개에서 내려가, 열어 둔 방문자의 상세는 초안이라 부르지 않고 지금 공개되어 있지 않다고 말하며 그 주소는 404가 되고, 그 시장에 쓴 글은 남되 시장 칸은 공개되지 않은 시장이라고만 보인다', async ({
    admin,
    secondAdmin,
    browser,
    page,
    request,
  }) => {
    const first = await meOf(admin);
    const market = await scheduledMarket(admin, secondAdmin);
    const reason = `예정 판정 시각을 고쳐 다시 검수받습니다 ${market.tag}`;
    // A post on it while it is public (개장 예정 takes posts, ADR-0093 decision 3), by admin 2.
    const written = await secondAdmin.post('/api/v1/posts', {
      data: {
        marketId: market.id,
        title: `되돌릴 시장의 글 ${market.tag}`,
        body: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '개장 전에 쓴 글' }] }],
        },
        expectedAccountId: (await meOf(secondAdmin)).id,
      },
    });
    expect(written.status(), await written.text()).toBe(201);
    const postId = ((await written.json()) as { data: { id: string } }).data.id;

    // --- a visitor on the public detail, in the market's room before anything moves.
    const joined = subscribed(page, market.id);
    await page.goto(`/markets/${market.slug}`);
    await joined;
    const badge = page.getByTestId('market-status-badge');
    await expect(badge).toHaveText(copy.marketStatusScheduled);
    await expect(page.getByTestId('market-share')).toBeVisible();

    const firstContext = await browser.newContext();
    try {
      // --- admin 1, who made it: 되돌리기 is anyone's (#172 item 6), with a reason.
      const firstPage = await firstContext.newPage();
      await signIn(firstPage, adminAccount.email, adminAccount.password);
      await firstPage.goto(reviewScreen(market.id));
      const status = firstPage.getByTestId('market-review-screen-status');
      await expect(status).toHaveText(copy.marketStatusScheduled);
      await firstPage.getByTestId('market-review-revert').click();
      const dialog = firstPage.getByTestId('market-review-revert-dialog');
      await expect(dialog).toContainText(copy.adminMarketReviewRevertScheduledBody);
      const confirm = dialog.getByTestId('market-review-revert-dialog-confirm');
      await expect(confirm).toBeDisabled();
      await dialog.getByTestId('market-review-revert-reason').fill(reason);
      await expect(confirm).toBeEnabled();
      const reverted = nextWrite(firstPage, market.id, 'revert');
      await confirm.click();
      expect((await reverted).postDataJSON()).toEqual({ reason, expectedAccountId: first.id });
      await expect(firstPage.getByText(copy.adminMarketReviewReverted)).toBeVisible();
      await expect(status).toHaveText(copy.marketStatusDraft);
      await expectLogEntry(firstPage, 0, {
        type: 'reverted',
        label: copy.eventReverted,
        actor: first.profile.nickname,
        rows: [
          statusRow(copy.marketStatusScheduled, copy.marketStatusDraft),
          `${copy.reviewLogReason} ${reason}`,
        ],
      });
      expect(await logTypes(firstPage)).toEqual(['reverted', 'approved', 'submitted']);
      // A draft again: editable on its detail, and 검수 제출 is back.
      await firstPage.getByTestId('market-review-screen-detail-link').click();
      await expect(firstPage.getByTestId('market-detail-status')).toHaveText(
        copy.marketStatusDraft,
      );
      await expect(firstPage.getByTestId('market-title')).toBeEnabled();
      await expect(firstPage.getByTestId('market-review-submit')).toBeEnabled();
    } finally {
      await firstContext.close();
    }

    // --- the visitor: the `market:status` the 되돌리기 published is not drawn — 초안 is an admin's
    // word — and the refetch it set off finds the market gone, which the detail says.
    const withdrawn = page.getByTestId('market-detail-refresh-failed');
    await expect(withdrawn).toContainText(copy.marketNoLongerPublic);
    await expect(withdrawn.getByTestId('market-detail-refresh-retry')).toHaveText(copy.retry);
    await expect(page.getByTestId('market-share')).toHaveCount(0);
    await expect(badge).toHaveText(copy.marketStatusScheduled);
    // Its address is a 404 now, for the page and the API.
    expect((await request.get(`/api/v1/markets/${market.slug}`)).status()).toBe(404);
    expect((await page.reload())?.status()).toBe(404);

    // --- the post stays, its market named by nothing of the draft until it is public again
    // (ADR-0099, owner answer 2026-11-01): '공개되지 않은 시장', no title, badge or link.
    const post = (await (await request.get(`/api/v1/posts/${postId}`)).json()) as {
      data: { market: unknown };
    };
    expect(post.data.market).toBeNull();
    await page.goto(`/community?q=${market.tag}`);
    const card = page.getByTestId(`post-card-${postId}`);
    await expect(card.getByTestId('post-card-market-hidden')).toHaveText(copy.postMarketNotPublic);
    await expect(card.getByTestId('post-card-market')).toHaveCount(0);
    await page.goto(`/community/posts/${postId}`);
    await expect(page.getByTestId('post-market-hidden')).toHaveText(copy.postMarketNotPublic);
    await expect(page.getByTestId('post-market-link')).toHaveCount(0);
  });

  test('개장 예정 시장의 예정 개장 시각은 새 검수 없이 사유와 함께 바꾸고, 거래 마감 시각과 같거나 늦은 시각은 입력 아래에서 거절되며 API도 거절하고, 바꾼 이전·이후 시각과 사유가 검수 기록에 남는다', async ({
    admin,
    secondAdmin,
    page,
  }) => {
    const first = await meOf(admin);
    const market = await scheduledMarket(admin, secondAdmin);
    const before = present(market.times.scheduledOpenAt);
    const reason = `발표 일정이 당겨져 일찍 엽니다 ${market.tag}`;
    const path = `/api/v1/admin/markets/${market.id}`;
    // The 내용 버전 (#399, M15-D10): the scheduled open changes with a reason and keeps it.
    const { contentVersion } = (await adminMarketOf(admin, market.id)).review;

    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto(`/admin/markets/${market.id}`);
    const status = page.getByTestId('market-detail-status');
    await expect(status).toHaveText(copy.marketStatusScheduled);
    // Its content edits release the approval (#404, M15-D10), which the form says; its scheduled
    // open changes by this dialog alone, with a reason: the input is off, the API refuses an edit.
    await expect(page.getByTestId('market-edit-review-note')).toHaveText(
      copy.adminMarketEditScheduledNote,
    );
    await expect(page.getByTestId('market-scheduled-open-at')).toBeDisabled();
    expect(
      await refusalOf(
        await admin.patch(path, {
          data: { scheduledOpenAt: minuteIso(Date.now()), expectedAccountId: first.id },
        }),
        400,
        'VALIDATION_ERROR',
      ),
    ).toEqual([{ path: ['scheduledOpenAt'], message: 'change with a reason' }]);

    // --- the dialog opens on the stored time, beside the close; the confirm waits for a change.
    // It is the 질문 검토 화면's (#403), as the 검수 칸 is.
    await page.getByTestId('market-review-screen-link').click();
    await expect(page).toHaveURL(reviewScreen(market.id));
    const screenStatus = page.getByTestId('market-review-screen-status');
    await expect(screenStatus).toHaveText(copy.marketStatusScheduled);
    await page.getByTestId('market-review-reschedule').click();
    const dialog = page.getByTestId('market-review-reschedule-dialog');
    await expect(dialog.getByTestId('market-review-reschedule-current')).toHaveText(
      `${copy.adminMarketScheduledOpenAt} ${formatKst(before)} · ${copy.adminMarketCloseAt} ` +
        formatKst(market.closeAt),
    );
    const at = dialog.getByTestId('market-review-reschedule-at');
    const atError = dialog.getByTestId('market-review-reschedule-at-error');
    const confirm = dialog.getByTestId('market-review-reschedule-dialog-confirm');
    await expect(at).toHaveValue(kstLocalOf(before));
    await dialog.getByTestId('market-review-reschedule-reason').fill(reason);
    await expect(confirm).toBeDisabled();

    // --- at the close's minute, or after it: the order rule (#172 item 12, whole minutes) under
    // the field, and nothing to send.
    for (const refused of [
      market.closeAt,
      new Date(Date.parse(market.closeAt) + HOUR_MS).toISOString(),
    ]) {
      await at.fill(kstLocalOf(refused));
      await expect(at).toHaveAccessibleErrorMessage(copy.errMarketTimeOpenBeforeClose);
      await expect(atError).toHaveText(copy.errMarketTimeOpenBeforeClose);
      await expect(confirm).toBeDisabled();
    }
    // The API refuses it naming both ends, as the PATCH does; and the stored time again.
    expect(
      await refusalOf(
        await reviewWrite(admin, market.id, 'reschedule', {
          scheduledOpenAt: minuteIso(Date.parse(market.closeAt)),
          reason,
        }),
        400,
        'VALIDATION_ERROR',
      ),
    ).toEqual([
      { path: ['scheduledOpenAt'], message: 'must be before closeAt' },
      { path: ['closeAt'], message: 'must be after scheduledOpenAt' },
    ]);
    expect(
      await refusalOf(
        await reviewWrite(admin, market.id, 'reschedule', { scheduledOpenAt: before, reason }),
        400,
        'VALIDATION_ERROR',
      ),
    ).toEqual([{ path: ['scheduledOpenAt'], message: 'unchanged' }]);

    // --- an ordered time: sent with the reason, as the admin on screen, and the market stays
    // 개장 예정 with the new time.
    const after = minuteIso(Date.now() + 2 * HOUR_MS);
    await at.fill(kstLocalOf(after));
    await expect(at).not.toHaveAttribute('aria-invalid', 'true');
    await expect(atError).toHaveCount(0);
    await expect(confirm).toBeEnabled();
    const rescheduled = nextWrite(page, market.id, 'reschedule');
    await confirm.click();
    expect((await rescheduled).postDataJSON()).toEqual({
      scheduledOpenAt: after,
      reason,
      expectedAccountId: first.id,
    });
    await expect(page.getByText(copy.adminMarketReviewRescheduled)).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await expect(screenStatus).toHaveText(copy.marketStatusScheduled);
    // The screen's 운영 설정 row (#403) says the new time, as the detail's row does.
    await expect(detailRow(page, 'market-operations-scheduled-open-at')).toHaveText(
      formatKst(after),
    );
    // No status change: the entry's rows are the two times and the reason.
    await expectLogEntry(page, 0, {
      type: 'open_rescheduled',
      label: copy.eventOpenRescheduled,
      actor: first.profile.nickname,
      rows: [
        `${copy.reviewLogOpenBefore} ${formatKst(before)}`,
        `${copy.reviewLogOpenAfter} ${formatKst(after)}`,
        `${copy.reviewLogReason} ${reason}`,
      ],
    });
    const reread = await adminMarketOf(admin, market.id);
    expect(Date.parse(present(reread.scheduledOpenAt))).toBe(Date.parse(after));
    expect(reread.review.contentVersion).toEqual(contentVersion);
    await expect(page.getByTestId('market-review-content-version')).toContainText(
      `${copy.adminMarketReviewContentVersion} ${versionName(contentVersion.version)}`,
    );
    await page.getByTestId('market-review-screen-detail-link').click();
    await expect(status).toHaveText(copy.marketStatusScheduled);
    await expect(detailRow(page, 'market-detail-scheduled-open-at')).toHaveText(formatKst(after));
  });

  test('관리자 한 명이 만들고 수정하고 검수 제출한 시장을 스스로 체크리스트를 모두 확인하고 승인하면 개장 예정이 되고 검수 기록에 그 관리자의 제출과 승인이 남으며, 내용을 수정한 관리자와 제출한 관리자도 반려할 수 있다', async ({
    admin,
    secondAdmin,
    page,
  }) => {
    const [first, second] = await Promise.all([meOf(admin), meOf(secondAdmin)]);
    const firstName = first.profile.nickname;
    const market = await createDraftMarket(admin, {
      times: { scheduledOpenAt: minuteIso(Date.now() + HOUR_MS) },
    });
    const reason = `혼자 체크리스트를 모두 확인했습니다 ${market.tag}`;
    try {
      // --- admin 2 edits admin 1's draft (an editor from now on) and, once admin 1 submits it,
      // rejects it: the editor decides as any admin does (ADR-0219).
      const afterEdit = await dataOf<AdminMarket>(
        await secondAdmin.patch(`/api/v1/admin/markets/${market.id}`, {
          data: { title: `${market.title} 다듬음`, expectedAccountId: second.id },
        }),
      );
      // Admin 1 already set liquidity; admin 2's content edit adds a second editor.
      expect(afterEdit.review.editors.map((editor) => editor.id)).toEqual([first.id, second.id]);
      expect(
        (await dataOf<AdminMarket>(await reviewWrite(admin, market.id, 'submit'))).status,
      ).toBe('review');
      expect(
        (
          await dataOf<AdminMarket>(
            await reviewWrite(secondAdmin, market.id, 'reject', {
              rejectReason: 'other',
              reason: '제목을 다시 봅니다',
            }),
          )
        ).status,
      ).toBe('draft');
      // --- admin 2 submits it and rejects its own submission.
      expect(
        (await dataOf<AdminMarket>(await reviewWrite(secondAdmin, market.id, 'submit'))).review
          .pending?.requestedBy.id,
      ).toBe(second.id);
      expect(
        (
          await dataOf<AdminMarket>(
            await reviewWrite(secondAdmin, market.id, 'reject', {
              rejectReason: 'other',
              reason: '내가 낸 검수를 반려합니다',
            }),
          )
        ).status,
      ).toBe('draft');

      // --- admin 1 alone: makes its own edit, submits it on screen and approves it there.
      const ownEdit = await dataOf<AdminMarket>(
        await admin.patch(`/api/v1/admin/markets/${market.id}`, {
          data: { title: `${market.title} 혼자 고침`, expectedAccountId: first.id },
        }),
      );
      expect(ownEdit.status).toBe('draft');
      await signIn(page, adminAccount.email, adminAccount.password);
      await page.goto(`/admin/markets/${market.id}`);
      await page.getByTestId('market-review-submit').click();
      await expect(page.getByTestId('market-detail-status')).toHaveText(copy.marketStatusReview);
      await page.getByTestId('market-review-screen-link').click();
      await expect(page).toHaveURL(reviewScreen(market.id));
      await expect(page.getByTestId(`market-review-party-${first.id}`)).toHaveText(
        `${firstName} ${copy.adminMarketReviewViewer} · ${copy.adminMarketReviewRoleCreator} · ` +
          `${copy.adminMarketReviewRoleEditor} · ${copy.adminMarketReviewRoleRequester}`,
      );
      await expect(page.getByTestId('market-review-exclusion')).toHaveCount(0);
      const approve = page.getByTestId('market-review-approve');
      await expect(approve).toBeEnabled();
      const requested = await adminMarketOf(admin, market.id);
      await approve.click();
      const dialog = page.getByTestId('market-review-approve-dialog');
      for (const item of REVIEW_CHECKLIST) {
        const box = dialog.getByTestId(`market-review-check-${item}`);
        await box.click();
        await expect(box).toHaveAttribute('data-state', 'checked');
      }
      await dialog.getByTestId('market-review-approve-reason').fill(reason);
      const approved = nextWrite(page, market.id, 'approve');
      await dialog.getByTestId('market-review-approve-dialog-confirm').click();
      // The 공개 방식 (#404): 예약 at its own scheduled open, ahead.
      expect((await approved).postDataJSON()).toEqual({
        requestId: requested.review.pending?.requestId,
        version: requested.review.contentVersion.version,
        checklist: REVIEW_CHECKLIST,
        reason,
        openTiming: 'scheduled',
        scheduledOpenAt: new Date(present(requested.scheduledOpenAt)).toISOString(),
        expectedScheduledOpenAt: requested.scheduledOpenAt,
        expectedAccountId: first.id,
      });
      await expect(page.getByText(copy.adminMarketReviewApproved)).toBeVisible();
      await expect(page.getByTestId('market-review-screen-status')).toHaveText(
        copy.marketStatusScheduled,
      );
      await expectLogEntry(page, 0, {
        type: 'approved',
        label: copy.eventApproved,
        actor: firstName,
        rows: [
          statusRow(copy.marketStatusReview, copy.marketStatusScheduled),
          // Version 4: admin 1's liquidity (2), admin 2's title (3) and admin 1's own title (4).
          ...approvedVersionRows(
            DRAFT_VERSION + 2,
            firstName,
            [copy.openItemTitle, copy.contentVersionItemLiquidity],
            [firstName, second.profile.nickname],
          ),
          `${copy.reviewLogChecklist} ${String(REVIEW_CHECKLIST.length)}${copy.reviewLogChecklistTail}`,
          scheduledOpenRow(present(requested.scheduledOpenAt)),
          `${copy.reviewLogReason} ${reason}`,
        ],
      });
      expect((await logTypes(page)).slice(0, 2)).toEqual(['approved', 'submitted']);
      await expect(page.getByTestId('market-review-log-1-actor')).toHaveText(firstName);
      // The API keeps one admin as the submitter and the approver.
      const decided = await adminMarketOf(admin, market.id);
      expect(decided.status).toBe('scheduled');
      expect(decided.review.log[0]).toMatchObject({ type: 'approved', actor: { id: first.id } });
      expect(decided.review.log[1]).toMatchObject({ type: 'submitted', actor: { id: first.id } });
    } finally {
      await leaveNoReview(admin, market.id);
      await leaveNoReview(secondAdmin, market.id);
    }
  });

  test('개설 항목이 빠진 초안은 검수 제출이 꺼져 빠진 항목이 보이고 API도 OPEN_ITEMS_MISSING으로 거절하며, 채워 저장하면 켜진다', async ({
    admin,
    page,
  }) => {
    // A draft without tags (#17: 1..5 to open or submit), complete otherwise.
    const market = await createDraftMarket(admin, { tags: [] });
    expect(
      await refusalOf(await reviewWrite(admin, market.id, 'submit'), 422, 'OPEN_ITEMS_MISSING'),
    ).toEqual([{ path: ['tags'], message: 'required' }]);

    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto(`/admin/markets/${market.id}`);
    await expect(page.getByTestId('market-detail-status')).toHaveText(copy.marketStatusDraft);
    const notice = page.getByTestId('market-open-items');
    await expect(notice).toHaveText(`${copy.adminMarketOpenItems}: ${copy.openItemTags}`);
    const submit = page.getByTestId('market-review-submit');
    await expect(submit).toBeDisabled();
    // The 검수 칸 is the 질문 검토 화면's (#403): the detail links to it.
    await expect(page.getByTestId('market-review-screen-link')).toBeVisible();

    // --- a tag, saved: nothing missing, and 검수 제출 is on.
    await page.getByTestId('market-tags-input').fill(market.tag);
    await page.getByTestId('market-tags-input').press('Enter');
    await page.getByTestId('market-save').click();
    await expect(page.getByText(copy.adminMarketSaved)).toBeVisible();
    await expect(notice).toHaveCount(0);
    await expect(submit).toBeEnabled();
    expect((await adminMarketOf(admin, market.id)).missingOpenItems).toEqual([]);
  });

  test('저장된 항목을 확인해야 Claude 검토를 요청하고 결과 경고에는 별도의 확인과 근거가 필요하다', async ({
    admin,
    page,
  }) => {
    const { id } = await marketInReview(admin);
    try {
      const saved = await adminMarketOf(admin, id);
      const account = await accountIdOf(admin);
      const runId = 'a882ed21-2d09-46fd-b123-ec9bd87d94fd';
      const lateId = '171976c9-128b-4550-b247-6a0ec733ac49';
      let refused = false;
      const url = `**/api/v1/admin/markets/${id}`;
      const requests: unknown[] = [];
      let ready = false;
      // No provider job or real approval. Simulate a pending read, completion and a live refusal.
      await page.route(`${url}/semantic-review`, async (route) => {
        requests.push(route.request().postDataJSON());
        await route.fulfill({ status: 204 });
      });
      await page.route(url, async (route) => {
        const review = { ...saved.review };
        if (requests.length) {
          review.semanticReview = {
            status: ready ? 'reviewed' : 'pending',
            runId,
            warnings: ready ? [...SEMANTIC_WARNINGS] : [],
            ...(refused && { origins: [{ check: 'claudeResultKnown' as const, runId: lateId }] }),
          };
          if (ready && review.validation) {
            review.validation = {
              ...review.validation,
              result: 'warnings',
              checks: [
                ...review.validation.checks,
                ...SEMANTIC_WARNINGS.map((check) => ({
                  check,
                  severity: 'warning' as const,
                  passed: false,
                  details: [refused && check === 'claudeResultKnown' ? lateId : runId],
                })),
              ],
            };
          }
        }
        await route.fulfill({ json: { data: { ...saved, review } } });
      });
      await page.route(`${url}/approve`, async (route) => {
        refused = true;
        await route.fulfill({
          status: 400,
          json: {
            error: {
              code: 'VALIDATION_ERROR',
              message: 'warnings',
              details: [
                { path: ['warningReason'], message: WARNING_REASON_REQUIRED },
                { path: ['validation', 'sourceUnreachable'], message: 'primarySource' },
                ...SEMANTIC_WARNINGS.map((check) => ({
                  path: ['validation', check],
                  message: check === 'claudeResultKnown' ? lateId : runId,
                })),
              ],
            },
          },
        });
      });
      await signIn(page, adminAccount.email, adminAccount.password);
      await page.goto(reviewScreen(id));
      const status = page.getByTestId('market-semantic-status');
      await expect(status).toHaveText(copy.adminSemanticNone);
      const request = page.getByTestId('market-semantic-request');
      const send = page.getByTestId('market-semantic-dialog-confirm');
      const vetted = page.getByTestId('market-semantic-vetted');
      await request.click();
      await expect(send).toBeDisabled();
      const fields = page.getByTestId('market-semantic-fields');
      await expect(fields.locator('dd')).toHaveCount(8);
      for (const key of [
        'title',
        'yesCondition',
        'noCondition',
        'closeAt',
        'eventDeadline',
        'scheduledAnnouncementAt',
        'scheduledJudgementAt',
        'judgementTimeZone',
      ] as const) {
        await expect(fields.getByTestId(`market-semantic-field-${key}`)).toContainText(
          saved[key] ?? copy.adminSemanticMissing,
        );
      }
      await vetted.click();
      await page.getByTestId('market-semantic-dialog-cancel').click();
      await request.click();
      await expect(send).toBeDisabled();
      expect(requests).toHaveLength(0);
      await vetted.click();
      await send.click();
      await expect(status).toHaveText(copy.adminSemanticPending);
      await expect(request).toHaveCount(0);
      await expect(page.getByTestId('market-semantic-refresh')).toBeEnabled();
      await expect(page.getByTestId('market-review-approve')).toBeDisabled();
      await expect(page.getByTestId('market-review-wait-for-claude')).toHaveText(
        copy.adminSemanticWaitForApproval,
      );
      expect(requests).toEqual([
        {
          expectedAccountId: account,
          version: saved.review.contentVersion.version,
          requestId: saved.review.pending?.requestId,
          vetted: true,
        },
      ]);
      ready = true;
      await expect(status).toHaveText(copy.adminSemanticWarned, { timeout: 15000 });
      await expect(request).toHaveCount(0);
      await page.getByTestId('market-review-approve').click();
      const dialog = page.getByTestId('market-review-approve-dialog');
      const confirm = dialog.getByTestId('market-review-approve-dialog-confirm');
      for (const item of REVIEW_CHECKLIST)
        await dialog.getByTestId(`market-review-check-${item}`).click();
      for (const check of SEMANTIC_WARNINGS)
        await expect(dialog.getByTestId(`market-review-approve-check-${check}`)).toContainText(
          runId,
        );
      await dialog.getByTestId('market-review-approve-reason').fill('양쪽 조건을 확인했습니다.');
      const warning = dialog.getByTestId('market-review-warning-reason');
      const checkbox = dialog.getByTestId('market-review-result-unconfirmed');
      const reason = dialog.getByTestId('market-review-result-reason');
      await warning.fill('공개 자료와 대조했습니다.');
      await expect(confirm).toBeDisabled();
      await checkbox.click();
      await expect(confirm).toBeDisabled();
      await reason.fill('공식 발표 전입니다.');
      const approved = nextWrite(page, id, 'approve');
      await confirm.click();
      expect((await approved).postDataJSON()).toMatchObject({
        acknowledgedFindings: SEMANTIC_WARNINGS.map((check) => ({ check, details: [runId] })),
        warningReason: '공개 자료와 대조했습니다.',
        resultUnconfirmed: true,
        resultUnconfirmedReason: '공식 발표 전입니다.',
      });
      await expect(
        dialog.getByTestId('market-review-approve-check-sourceUnreachable'),
      ).toContainText(copy.openItemPrimarySource);
      await expect(
        dialog.getByTestId('market-review-approve-check-claudeResultKnown'),
      ).toContainText(lateId);
      await expect(warning).toHaveValue('');
      await expect(checkbox).toHaveAttribute('data-state', 'unchecked');
      await expect(reason).toHaveValue('');
      await expect(confirm).toBeDisabled();
      expect(requests).toHaveLength(1);
    } finally {
      await leaveNoReview(admin, id);
    }
  });

  test('승인 창을 연 뒤 다른 관리자가 Claude 검토를 시작하면 검토가 끝날 때까지 승인이 꺼진다', async ({
    admin,
    page,
  }) => {
    const { id } = await marketInReview(admin);
    try {
      const saved = await adminMarketOf(admin, id);
      const url = `**/api/v1/admin/markets/${id}`;
      let started = false;
      let finished = false;
      await page.route(url, async (route) => {
        const review = { ...saved.review };
        review.semanticReview = {
          status: started && !finished ? 'pending' : 'unavailable',
          runId: started
            ? '83a30e75-3064-47a4-afc7-9177bd1a4920'
            : '6ec31af2-61ba-4fda-9fd1-2e353082f267',
          warnings: [],
        };
        await route.fulfill({ json: { data: { ...saved, review } } });
      });
      await page.route(`${url}/approve`, async (route) => {
        started = true;
        await route.fulfill({
          status: 400,
          json: {
            error: {
              code: 'VALIDATION_ERROR',
              message: 'pending',
              details: [{ path: ['version'], message: SEMANTIC_REVIEW_PENDING }],
            },
          },
        });
      });
      await signIn(page, adminAccount.email, adminAccount.password);
      await page.goto(reviewScreen(id));
      await page.getByTestId('market-review-approve').click();
      const dialog = page.getByTestId('market-review-approve-dialog');
      const confirm = dialog.getByTestId('market-review-approve-dialog-confirm');
      for (const item of REVIEW_CHECKLIST)
        await dialog.getByTestId(`market-review-check-${item}`).click();
      await dialog.getByTestId('market-review-approve-reason').fill('조건을 확인했습니다.');
      await confirm.click();
      const refusal = dialog.getByTestId('market-review-approve-dialog-refusal');
      await expect(refusal).toHaveText(copy.adminSemanticWaitForApproval);
      await expect(page.getByTestId('market-semantic-status')).toHaveText(
        copy.adminSemanticPending,
      );
      await expect(confirm).toBeDisabled();
      finished = true;
      await expect(confirm).toBeEnabled({ timeout: 15000 });
      await expect(refusal).toHaveCount(0);
    } finally {
      await leaveNoReview(admin, id);
    }
  });

  test('검토 화면에 접근 실패와 자료 시각 누락, 같은 질문의 초안 링크가 보인다', async ({
    admin,
    page,
  }) => {
    const existing = await createDraftMarket(admin);
    const market = await createDraftMarket(admin, {
      ruleItems: {
        primarySource: { name: '기관 발표', url: 'https://unavailable.invalid/releases' },
        backgroundLinks: ['https://example.com/undated'],
      },
      times: { scheduledOpenAt: minuteIso(Date.now() + HOUR_MS) },
    });
    const edited = await admin.patch(`/api/v1/admin/markets/${market.id}`, {
      data: { title: existing.title, expectedAccountId: (await meOf(admin)).id },
    });
    expect(edited.status(), await edited.text()).toBe(200);
    try {
      const response = await reviewWrite(admin, market.id, 'submit');
      expect(response.status(), await response.text()).toBe(200);
      await signIn(page, adminAccount.email, adminAccount.password);
      await page.goto(reviewScreen(market.id));
      await expect(page.getByTestId('market-review-validation')).toHaveAttribute(
        'data-result',
        'warnings',
      );
      for (const code of ['sourceUnreachable', 'evidenceTimeMissing', 'similarMarkets']) {
        await expect(page.getByTestId(`market-review-validation-check-${code}`)).toHaveAttribute(
          'data-passed',
          'false',
        );
      }
      const link = page.getByTestId(`market-review-similar-${existing.id}`);
      await expect(link).toHaveAttribute('href', `/admin/markets/${existing.id}`);
      await page.getByTestId('market-review-approve').click();
      const dialog = page.getByTestId('market-review-approve-dialog');
      const warning = dialog.getByTestId('market-review-warning-reason');
      const confirm = dialog.getByTestId('market-review-approve-dialog-confirm');
      for (const item of REVIEW_CHECKLIST) {
        await dialog.getByTestId(`market-review-check-${item}`).click();
      }
      await dialog.getByTestId('market-review-approve-reason').fill('조건을 확인했습니다.');
      await warning.fill('직접 확인한 자료이며 후보와 관측 기간이 다릅니다.');
      await expect(confirm).toBeEnabled();

      // An extra candidate appeared after the dialog opened, without any content edit.
      const later = await createDraftMarket(admin);
      const changed = await admin.patch(`/api/v1/admin/markets/${later.id}`, {
        data: { title: existing.title, expectedAccountId: (await meOf(admin)).id },
      });
      expect(changed.status(), await changed.text()).toBe(200);
      await confirm.click();
      await expect(dialog.getByTestId(`market-review-approve-similar-${later.id}`)).toHaveAttribute(
        'href',
        `/admin/markets/${later.id}`,
      );
      await expect(warning).toHaveValue('');
      await expect(confirm).toBeDisabled();
      expect((await adminMarketOf(admin, market.id)).status).toBe('review');
      await warning.fill('원문과 두 후보의 관측 기간을 모두 확인했습니다.');
      await confirm.click();
      await expect(page.getByTestId('market-review-screen-status')).toHaveText(
        copy.marketStatusScheduled,
      );
    } finally {
      await leaveNoReview(admin, market.id);
    }
  });

  test('자동 검증이 경고를 찾은 버전은 경고 무시 사유를 적어야 승인되고 검수 기록에 넘긴 경고와 사유가 남으며, 날짜로 결과가 확인되는 오류가 있는 버전은 승인 버튼이 꺼지고 API도 사유가 있어도 거절한다', async ({
    admin,
    secondAdmin,
    browser,
  }) => {
    // #402 (ADR-0224; M15-D9, AC 2 and 4): the checks' details and every check are the API's
    // integration tests (admin-markets-validation.controller.test.ts) and lib/market-review's.
    const second = await meOf(secondAdmin);
    const ahead = { scheduledOpenAt: minuteIso(Date.now() + HOUR_MS) };
    // '넘을까' in the title, '이상' in the YES condition: a warning.
    const warned = await createDraftMarket(admin, {
      group: '3%를 넘을까',
      ruleItems: { yesCondition: '사건 기한까지 확인 코드의 값이 3% 이상이면 YES입니다.' },
      times: ahead,
    });
    // An event deadline already passed (no order holds it to the close, owner answer A1): an error.
    const known = await createDraftMarket(admin, {
      ruleItems: { eventDeadline: minuteIso(Date.now() - HOUR_MS) },
      times: ahead,
    });
    for (const market of [warned, known]) {
      const submitted = await reviewWrite(admin, market.id, 'submit');
      expect(submitted.status(), await submitted.text()).toBe(200);
    }
    const reason = `검수했습니다 ${warned.tag}`;
    const warningReason = `제목의 넘을까는 이상으로 읽습니다 ${warned.tag}`;
    const warningLine =
      `${copy.adminMarketValidation}: ${copy.adminMarketValidationWarnings} — ` +
      copy.validationCheckTitleComparison;
    const secondContext = await browser.newContext();
    try {
      const secondPage = await secondContext.newPage();
      await signIn(secondPage, secondAdminAccount.email, secondAdminAccount.password);

      // --- the error: the 자동 검증 card's line names it, its row marks it 오류 and says the date
      // (#403), and 승인 is off; the API refuses it with a reason.
      await secondPage.goto(reviewScreen(known.id));
      const line = secondPage.getByTestId('market-review-validation');
      await expect(line).toHaveAttribute('data-result', 'errors');
      await expect(line).toHaveText(
        `${copy.adminMarketValidation}: ${copy.adminMarketValidationErrors} — ` +
          copy.validationCheckKnownResultByDate +
          ` / ${copy.adminMarketValidationAlsoWarnings} — ${copy.validationCheckScheduleConflict}`,
      );
      const knownRow = secondPage.getByTestId('market-review-validation-check-knownResultByDate');
      await expect(knownRow).toHaveAttribute('data-passed', 'false');
      await expect(
        secondPage.getByTestId('market-review-validation-check-knownResultByDate-mark'),
      ).toHaveText(copy.validationSeverityError);
      await expect(
        secondPage.getByTestId('market-review-validation-check-knownResultByDate-details'),
      ).toHaveText(copy.openItemEventDeadline);
      await expect(secondPage.getByTestId('market-review-approve')).toBeDisabled();
      await expect(secondPage.getByTestId('market-review-reject')).toBeEnabled();
      expect(
        await refusalOf(
          await reviewWrite(secondAdmin, known.id, 'approve', {
            ...approval(reason),
            warningReason,
          }),
          422,
          'MARKET_VALIDATION_FAILED',
        ),
      ).toEqual([{ path: ['knownResultByDate'], message: 'eventDeadline' }]);
      expect((await adminMarketOf(secondAdmin, known.id)).status).toBe('review');

      // --- the warning: 승인 is on; its dialog names the warning and waits for a reason.
      await secondPage.goto(reviewScreen(warned.id));
      await expect(line).toHaveAttribute('data-result', 'warnings');
      await expect(line).toHaveText(warningLine);
      await expect(
        secondPage.getByTestId('market-review-validation-check-titleComparison-mark'),
      ).toHaveText(copy.validationSeverityWarning);
      await expect(
        secondPage.getByTestId('market-review-validation-check-titleComparison-details'),
      ).toHaveText(
        `${copy.openItemTitle}: ${copy.validationComparisonOver} / ` +
          `${copy.openItemYesCondition}: ${copy.validationComparisonAtLeast}`,
      );
      const requested = await adminMarketOf(secondAdmin, warned.id);
      await secondPage.getByTestId('market-review-approve').click();
      const dialog = secondPage.getByTestId('market-review-approve-dialog');
      await expect(dialog.getByTestId('market-review-approve-warnings')).toHaveText(warningLine);
      for (const item of REVIEW_CHECKLIST) {
        const box = dialog.getByTestId(`market-review-check-${item}`);
        await box.click();
        await expect(box).toHaveAttribute('data-state', 'checked');
      }
      await dialog.getByTestId('market-review-approve-reason').fill(reason);
      const confirm = dialog.getByTestId('market-review-approve-dialog-confirm');
      await expect(confirm).toBeDisabled();
      await dialog.getByTestId('market-review-warning-reason').fill(warningReason);
      await expect(confirm).toBeEnabled();
      const approved = nextWrite(secondPage, warned.id, 'approve');
      await confirm.click();
      expect((await approved).postDataJSON()).toEqual({
        requestId: requested.review.pending?.requestId,
        version: requested.review.contentVersion.version,
        checklist: REVIEW_CHECKLIST,
        reason,
        warningReason,
        // #404 (ADR-0226): the dialog opens on 예약 at the stored scheduled open, an hour ahead.
        openTiming: 'scheduled',
        scheduledOpenAt: requested.scheduledOpenAt,
        expectedScheduledOpenAt: requested.scheduledOpenAt,
        expectedAccountId: second.id,
      });
      await expect(secondPage.getByText(copy.adminMarketReviewApproved)).toBeVisible();
      await expect(secondPage.getByTestId('market-review-screen-status')).toHaveText(
        copy.marketStatusScheduled,
      );
      // Past REVIEW the card has no run: an approved version is not validated again.
      await expect(line).toHaveCount(0);
      await expect(secondPage.getByTestId('market-review-validation-none')).toHaveText(
        copy.adminMarketValidationNone,
      );
      const entry = secondPage.getByTestId('market-review-log-0');
      await expect(entry).toHaveAttribute('data-type', 'approved');
      await expect(entry).toContainText(
        `${copy.reviewLogWarnings} ${copy.validationCheckTitleComparison}`,
      );
      await expect(entry).toContainText(`${copy.reviewLogWarningReason} ${warningReason}`);
    } finally {
      await secondContext.close();
      await leaveNoReview(admin, known.id);
      await leaveNoReview(admin, warned.id);
    }
  });
});
