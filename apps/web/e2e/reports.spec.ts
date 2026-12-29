import {
  NO_EMAIL_DOMAIN,
  appealWindowEndOf,
  type AdminUserModeration,
  type Me,
  type MyModerationAction,
} from '@buddha/shared';
import { type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { copy } from '../src/copy';
import { fillBusinessInfo } from '../src/legal/business-info';
import { expectNoExcludedText } from './acceptance';
import { deadlineOnCard, expectDeadlineLine } from './appeal';
import {
  E2E_PASSWORD,
  adminAccount,
  createOpenMarket,
  expect,
  freshEmail,
  freshTag,
  meOf,
  nextMeRead,
  otherAdminAccount,
  signIn,
  signUp,
  swapCookieUnderScreen,
  switchAccountUnderScreen,
  switchMeBeforeSession,
  test,
} from './helpers';
import { expectDetailTab, selectDetailTab } from './detail-tabs';

/**
 * 신고와 운영 처리 (#50, ADR-0081; owner decisions in ADR-0069 decision 2 #45-10…#45-15, decision 3
 * #37-10, decision 4 #50 rows, decision 7), walked on the screens with three browsers — the author,
 * a reporter and an operator:
 *
 * - a member reports a 근거 글 and a 댓글 from the post page, one reason each ('기타' needs a
 *   description), told in the dialog that a wrong forecast is not a reason; nothing is hidden by it;
 *   the same post again is refused while the first report waits; the author is offered no 신고 on
 *   their own; a visitor's press goes to the login page;
 * - the reporter reads both as 접수 on 조치·신고 내역, reached from MY 설정 — with how to appeal once
 *   above the actions received, there while that list is read, when it could not be read and when
 *   it holds nothing (#186, owner decision 2026-10-22 답 4), and nothing under it while the account
 *   has a real email; on a Kakao or Naver placeholder address (`GET /me` swapped in the browser),
 *   that an appeal needs an email registered in MY 설정 first — beside an empty list, while the
 *   list is read and when it could not be — its link to the 계정 card there (owner decision
 *   2026-10-22 (2차) 3);
 * - the operator finds the post in the queue, hides it with a reason and an explanation, and
 *   dismisses the comment's report with a reason of their own, the comment reached from the post's
 *   page;
 * - the author sees the placeholder, '숨김' with the reason and the way to 조치·신고 내역 on MY 내 글
 *   (#186 답 9), and there the action with its reason and its '이의 기한' 14 days on — the guidance
 *   once above the list, nothing more of the appeal on the card (답 1·4) — and, its browser's clock
 *   at the last instant of the minute that deadline shows, still '이의 기한', then as that minute
 *   ends '이의 기한이 지났습니다.' with the same deadline (답 2, owner decision 2026-10-23 답 5);
 *   never who reported nor who acted; the reporter sees 조치함 and 기각;
 * - a profile reported, its 소개 emptied by the operator from the member's page (kept for operators,
 *   not restored by a cancellation), and an operator's own post offering only its hiding and the
 *   dismissal of its reports — its report read without the reporter and the description, and the
 *   hiding another operator gives it read without who gave it (owner decision 2026-10-21);
 * - 신고 on the cards of the community list, of a market detail's 토론 (#47's cards, at the restack)
 *   and of a profile's 글·댓글 tabs, named by its item, which reports without opening the post and
 *   sits outside the card's link, none on one's own (the list, the 토론 and both tabs) and a
 *   visitor's press back to the list or the detail; the operator's '운영' links on the post,
 *   its comment and the profile, shown to no one else; a warning given from the profile's link
 *   shows its banner on the member's MY summary — not the write page — until it is cancelled
 *   (owner decisions 2026-10-21), the owner's sentence and the link alone, nothing of the appeal
 *   (#186 답 3), its card giving its deadline;
 * - the report dialog names the post or comment it reports on one line — from the post page, a
 *   comment, a 대댓글 whose first line is cut with '…', and the cards (owner decision 2026-10-22 답 4);
 *   the reported operator still reads the count of reporters (답 1);
 * - a nickname reset: the member reads on 조치·신고 내역 that the former nickname cannot be used for
 *   30 days and is refused it, as another member is (the approved refusal), and picks another; the
 *   cancellation's dialog says the hold becomes the member's, the line goes, and the member — whose
 *   pick started a new 30-day interval — takes that nickname back at once while any other waits
 *   the interval and the other member is still refused it (owner decisions 2026-10-22 답 2·3,
 *   (2차) 1); a reset cancelled 30 days on says its hold has ended ((2차) 3);
 * - the profile's report dialog names the member by their current nickname ((2차) 4);
 * - an operator hides a post while its author edits it (owner decision 2026-10-25 «숨김에도 글자를
 *   남김», ADR-0081 7-29): the refused save — or a focus — keeps the title and the body read-only
 *   under the refusal's sentence, leaving asks, and 닫기 is the hidden post's refusal a reload
 *   draws (at once for a form holding nothing); a hiding cancelled while the form is held keeps it
 *   until 닫기, and then the form is the post's afresh; wherever the screen says the hiding's
 *   refusal — in the form's place, atop a held form, under the form for a save whose read after
 *   it failed — the way to 조치·신고 내역 is under it, nothing of the appeal, and it leads there
 *   (owner decision 2026-10-25 «링크를 둠», #186); the post page draws the hidden post's
 *   placeholder at once and holds a typed 댓글 with why, no 404 waiting;
 * - a tab whose account switched to another admin while it showed a member's page takes no
 *   action for either: a warning names the operator the page was drawn for and is refused, said
 *   in a toast that outlasts the page drawn again for the other admin; and a warning being written
 *   when `['me']` turned to the other admin before the session did is dropped (ADR-0091).
 *
 * Every report a test files is processed before it ends, so a persistent database's queue does not
 * grow run after run; the queue is walked page by page all the same (`showInQueue`). A check that
 * something is absent is made once what decides it has been read: GET /me for 신고, the member's
 * actions and restriction for the banners (`gotoWithBannersRead`).
 *
 * The rules' every branch (the daily limit, the same person by number, the onboarding, the
 * concurrency, the audit rows) is the API's tests' (reports.controller.test.ts,
 * moderation.controller.test.ts); deleting a really hidden item from MY is authored.spec.ts's.
 */

/** Records every moderation action the page sends (`POST /admin/moderation/…`): its path and body. */
function moderationWrites(page: Page): { path: string; body: unknown }[] {
  const writes: { path: string; body: unknown }[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && path.startsWith('/api/v1/admin/moderation/')) {
      writes.push({ path, body: request.postDataJSON() });
    }
  });
  return writes;
}

/** Every action on record for `userId`, as an operator reads the member's page. */
async function actionsOn(admin: APIRequestContext, userId: string): Promise<unknown[]> {
  const res = await admin.get(`/api/v1/admin/moderation/users/${userId}`);
  expect(res.status(), await res.text()).toBe(200);
  return ((await res.json()) as { data: AdminUserModeration }).data.actions;
}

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

/** A 댓글 — or a 대댓글 under `parentId` — straight at the API with the context's cookie. */
async function commentThroughApi(
  context: APIRequestContext,
  postId: string,
  body: string,
  parentId: string | null = null,
): Promise<string> {
  const me = await meOf(context);
  const res = await context.post(`/api/v1/posts/${postId}/comments`, {
    data: { parentId, body, expectedAccountId: me.id },
  });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { data: { id: string } }).data.id;
}

/**
 * Waits until the post editor is made: TipTap's `create` run (`isInitialized`, on the editor
 * ProseMirror's element carries — `editor`). The form takes what "changed" is measured from as the
 * editor's view is made, before it is on the page (`onMount`, ADR-0073 9-54 — found as this step
 * failed now and then: taken on `create`, a `setTimeout(0)` later, under the page's installed clock
 * it came after the text showed and a quick click and type, the body typed went into the baseline,
 * and the form said it held nothing of the writer's). A step whose only change is the body still
 * types once this is so, as #46's own does (posts.spec.ts `editorReady`): not on how soon the
 * editor shows its text.
 */
async function editorReady(editor: Locator): Promise<void> {
  await expect
    .poll(() =>
      editor.evaluate(
        (element) =>
          (element as HTMLElement & { editor?: { isInitialized?: boolean } }).editor
            ?.isInitialized === true,
      ),
    )
    .toBe(true);
}

/**
 * The queue's entry, shown: the pending half lists the target waiting longest first, and an
 * earlier run's reports — or another test's, filed at the same time — may wait before it, so 더 보기
 * until it is there. The entry and 더 보기 are on screen together whenever a page after this one
 * exists (`.first()` of the two), and each 더 보기 is waited out — its page read and drawn — before
 * the entry is looked for again.
 */
async function showInQueue(page: Page, entry: Locator): Promise<void> {
  const more = page.getByTestId('admin-reports-more');
  for (let pages = 0; pages < 50; pages += 1) {
    await expect(more.or(entry).first()).toBeVisible();
    if (await entry.isVisible()) return;
    const next = page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        new URL(response.url()).pathname === '/api/v1/admin/reports',
    );
    await more.click();
    await next;
    await expect(page.locator('[data-testid="admin-reports-more"][data-loading]')).toHaveCount(0);
  }
  await expect(entry).toBeVisible();
}

/**
 * What each page's banners are drawn from, each read in the browser once the session is known: the
 * MY summary's warning banner from the first page of the member's actions (`GET
 * /me/moderation/actions`), and the sanction banner — on the MY summary and the write page — from
 * the member's writing restriction (`GET /me/moderation/restriction`, #185, ADR-0082).
 */
const BANNER_READS = {
  mySummary: ['/api/v1/me/moderation/actions', '/api/v1/me/moderation/restriction'],
  writePage: ['/api/v1/me/moderation/restriction'],
} as const;

/**
 * Opens `path` and waits until every read its banners are drawn from (`BANNER_READS`) has answered
 * and been drawn: a banner draws nothing while its read is on its way, so a check that one is
 * absent proves nothing before it. The page before is left for a blank one first: it may be making
 * the same read still, and that answer is not the new page's. Two frames after the answers: React
 * Query hands them over and React draws them.
 */
async function gotoWithBannersRead(
  page: Page,
  path: string,
  reads: readonly string[],
): Promise<void> {
  await page.goto('about:blank');
  const answers = Promise.all(
    reads.map((pathname) =>
      page.waitForResponse(
        (response) =>
          response.request().method() === 'GET' && new URL(response.url()).pathname === pathname,
      ),
    ),
  );
  await page.goto(path);
  for (const response of await answers) {
    expect(response.status(), await response.text()).toBe(200);
  }
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

/**
 * How to appeal (#186, ADR-0084), once on 조치·신고 내역 and above the actions received (owner
 * decision 2026-10-22 답 4): the whole guidance as the member must read it — the customer centre's
 * email filled in from the business info, whatever it holds (미정 until the owner supplies it),
 * which action from the sign-up email (답 6), once per action within the window, the action
 * standing while it is reviewed, the answer by email. Matched whole, so a screen that drew the
 * copy's raw '{{email}}' fails here. And at the top (답 4 '맨 위에 한 번'): in the section, before
 * whatever the list shows — its cards (`my-actions-list`, `my-action-…`), or while it is read, when
 * it could not be, when it holds nothing (`my-actions-list-pending`, `-error`, `-empty`) — and
 * nothing of the list before it. Polled, as the pending skeleton turns into another state.
 */
async function expectAppealGuidance(page: Page): Promise<void> {
  const guidance = page.getByTestId('my-moderation-appeal');
  await expect(guidance).toHaveCount(1);
  await expect(guidance).toHaveText(fillBusinessInfo(copy.appealGuidance));
  await expect(guidance).not.toContainText('{{');
  const section = page.getByTestId('my-moderation-actions');
  await expect(section.getByTestId('my-moderation-appeal')).toHaveCount(1);
  await expect
    .poll(() =>
      section.evaluate((element) => {
        const appeal = element.querySelector('[data-testid="my-moderation-appeal"]');
        const list = [...element.querySelectorAll('[data-testid^="my-action"]')];
        return (
          appeal !== null &&
          list.length > 0 &&
          list.every(
            (item) =>
              (appeal.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
          )
        );
      }),
    )
    .toBe(true);
}

/**
 * Opens `path` and waits until `GET /me` has answered and been drawn: the line under the appeal
 * guidance is drawn from its email and draws nothing while it is read, so a check that it is absent
 * proves nothing before it. With `placeholder`, the answer's email is swapped in the browser for a
 * Kakao placeholder address (`…@noemail.buddha.local`), unverified as such an account's is — no e2e
 * signs in with Kakao or Naver, whose keys it has not — the rest of the answer the server's, and
 * every later read the same until `unroute`. Returns the predicate to unroute with.
 */
async function gotoWithMeRead(
  page: Page,
  path: string,
  placeholder: boolean,
): Promise<(url: URL) => boolean> {
  const isMeRead = (url: URL) => url.pathname === '/api/v1/me';
  if (placeholder) {
    const email = `kakao_${freshTag()}@${NO_EMAIL_DOMAIN}`;
    await page.route(isMeRead, async (route) => {
      if (route.request().method() !== 'GET') {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      const body = (await response.json()) as { data: Me };
      await route.fulfill({
        response,
        json: {
          ...body,
          data: { ...body.data, email, emailVerified: false },
        },
      });
    });
  }
  const read = page.waitForResponse(
    (response) => response.request().method() === 'GET' && isMeRead(new URL(response.url())),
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
  return isMeRead;
}

/**
 * For an account on a Kakao or Naver placeholder address alone (owner decision 2026-10-22 (2차) 3):
 * under the appeal guidance, the owner's sentence and a link of its own to MY 설정 — after the
 * guidance and before whatever the list of actions shows, as `expectAppealGuidance` orders them.
 */
async function expectAppealEmailRequired(page: Page): Promise<void> {
  const line = page.getByTestId('my-moderation-appeal-email');
  await expect(line).toHaveCount(1);
  await expect(line.getByText(copy.appealEmailRequired, { exact: true })).toBeVisible();
  const link = line.getByTestId('my-moderation-appeal-email-settings');
  await expect(link).toHaveText(copy.appealEmailRequiredOpen);
  await expect(link).toHaveAttribute('href', '/my/settings');
  await expect
    .poll(() =>
      page.getByTestId('my-moderation-actions').evaluate((element) => {
        const following = (from: Element, to: Element) =>
          (from.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
        const appeal = element.querySelector('[data-testid="my-moderation-appeal"]');
        const email = element.querySelector('[data-testid="my-moderation-appeal-email"]');
        const list = [...element.querySelectorAll('[data-testid^="my-action"]')];
        return (
          appeal !== null &&
          email !== null &&
          following(appeal, email) &&
          list.length > 0 &&
          list.every((item) => following(email, item))
        );
      }),
    )
    .toBe(true);
}

/**
 * Holds `page`'s reads of the actions received on 조치·신고 내역 — the list shows its pending
 * skeleton — until `release`, then answers them with a server error (each retry too: every 5xx is
 * retried twice), so the list shows '다시 시도'. `unroute` with `isActionsRead`.
 */
async function holdActionsThenFail(
  page: Page,
): Promise<{ release: () => void; isActionsRead: (url: URL) => boolean }> {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const isActionsRead = (url: URL) => url.pathname === '/api/v1/me/moderation/actions';
  await page.route(isActionsRead, async (route) => {
    await held;
    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'INTERNAL', message: 'Internal error' } }),
    });
  });
  return { release, isActionsRead };
}

/** The areas' links a reader at this width has: the tab bar below md, header row 1 from md up. */
function shownNav(page: Page): Locator {
  const width = page.viewportSize()?.width ?? 0;
  return width < 768
    ? page.getByTestId('bottom-tabs')
    : page.getByRole('navigation', { name: copy.navPrimary });
}

/**
 * The edit screen's refusal for a hidden post where `where` says it — in the form's place, atop a
 * held form, or under the form — and under it the way to 조치·신고 내역, the link a restriction's
 * refusal has (오너 결정 2026-10-25 «링크를 둠», #186, ADR-0084): nothing of the appeal.
 */
async function expectHiddenRefusal(where: Locator): Promise<void> {
  await expect(where).toHaveText(`${copy.errPostNotEditable}${copy.myModerationOpen}`);
  const link = where.getByTestId('post-edit-hidden-moderation');
  await expect(link).toHaveAttribute('href', '/my/moderation');
  await expect(link).toHaveText(copy.myModerationOpen);
  await expect(where).not.toContainText('이의');
}

/** A nickname nobody has: a prefix and the run's random tail, within the 20 characters. */
function freshNickname(prefix: string): string {
  return `${prefix}${freshTag().slice(-10)}`.slice(0, 20);
}

/**
 * The open report dialog names `item` on one line under its title (owner decision 2026-10-22 답 4)
 * — the line is the dialog's name after the title — and a line wider than the dialog is cut with
 * an ellipsis rather than wrapped.
 */
async function expectReportItem(page: Page, title: string, item: string): Promise<void> {
  const line = page.getByTestId('report-dialog').getByTestId('report-dialog-item');
  await expect(line).toHaveText(item);
  await expect(page.getByRole('dialog')).toHaveAccessibleName(`${title} ${item}`);
  expect(
    await line.evaluate((element) => {
      const style = getComputedStyle(element);
      return [style.whiteSpace, style.textOverflow, style.overflow];
    }),
  ).toEqual(['nowrap', 'ellipsis', 'hidden']);
}

/** Sends the open report dialog and waits for its answer, returning the report's id. */
async function sendReport(page: Page, path: string): Promise<string> {
  const answer = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && new URL(response.url()).pathname === path,
  );
  await page.getByTestId('report-submit').click();
  const response = await answer;
  expect(response.status(), await response.text()).toBe(201);
  await expect(page.getByText(copy.reportSubmitted)).toBeVisible();
  await expect(page.getByTestId('report-dialog')).toHaveCount(0);
  return ((await response.json()) as { data: { id: string } }).data.id;
}

test.describe('신고와 운영 처리', () => {
  test('회원이 글과 댓글을 신고하면 접수로 보이고, 운영자가 글을 숨기면 작성자는 숨김과 사유·조치·신고 내역 링크를, 내역에서 이의 안내와 이의 기한(지나면 지났다는 줄)을, 신고자는 조치함을 보며, 댓글의 신고를 기각하면 신고자는 기각을 본다 @ac189-8 @ac189-11', async ({
    admin,
    page,
    browser,
  }) => {
    const tag = freshTag();
    const market = await createOpenMarket(admin);
    const operator = await meOf(admin);
    await signUp(page, freshEmail());
    const postTitle = `신고될 글 ${tag}`;
    const postId = await postThroughApi(page.request, market.id, postTitle, `본문 ${tag}`);
    const commentId = await commentThroughApi(page.request, postId, `신고될 댓글 ${tag}`);

    const reporterContext = await browser.newContext();
    const visitorContext = await browser.newContext();
    const adminContext = await browser.newContext();
    try {
      // The author is offered no 신고 on their own post or comment (#45-10).
      await page.goto(`/community/posts/${postId}`);
      await expect(page.getByTestId('post-edit')).toBeVisible();
      await expect(
        page.getByTestId(`comment-${commentId}`).getByTestId('comment-edit'),
      ).toBeVisible();
      await expect(page.getByTestId('report-open')).toHaveCount(0);

      // A visitor's 신고 goes to the login page, back to the post.
      const visitor = await visitorContext.newPage();
      await visitor.goto(`/community/posts/${postId}`);
      await visitor.getByTestId('post-reactions').getByTestId('report-open').click();
      await expect(visitor).toHaveURL(
        `/login?next=${encodeURIComponent(`/community/posts/${postId}`)}`,
      );

      // The reporter reports the post: one reason, '기타' needs a description, the note that a
      // wrong forecast is not a reason is the dialog's description.
      const reporter = await reporterContext.newPage();
      await signUp(reporter, freshEmail());
      const reporterMe = await meOf(reporter.request);
      await reporter.goto(`/community/posts/${postId}`);
      const postReport = reporter.getByTestId('post-reactions').getByTestId('report-open');
      await postReport.click();
      const dialog = reporter.getByTestId('report-dialog');
      await expect(dialog).toContainText(copy.reportPostTitle);
      // Which post: its title, on one line under the dialog's title (owner decision 2026-10-22).
      await expectReportItem(reporter, copy.reportPostTitle, postTitle);
      await expect(reporter.getByRole('dialog')).toHaveAccessibleDescription(copy.reportNotAReason);
      await expect(dialog.getByRole('radio')).toHaveCount(8);
      await expect(
        dialog.locator('[data-testid^="report-reason-"] [data-part="item-text"]'),
      ).toHaveText([
        copy.reportReasonSpam,
        copy.reportReasonHarassment,
        copy.reportReasonPersonalInfo,
        copy.reportReasonImpersonation,
        copy.reportReasonCollusionManipulation,
        copy.reportReasonOffTopic,
        copy.reportReasonRightsInfringement,
        copy.reportReasonOther,
      ]);
      await reporter.getByTestId('report-submit').click();
      await expect(reporter.getByTestId('report-reason-error')).toHaveText(
        copy.errReportReasonRequired,
      );
      await reporter.getByTestId('report-reason-other').click();
      await reporter.getByTestId('report-submit').click();
      await expect(reporter.getByTestId('report-description-error')).toHaveText(
        copy.errReportDescriptionRequired,
      );
      await reporter.getByTestId('report-reason-spam').click();
      const description = `같은 광고 링크 ${tag}`;
      await reporter.getByTestId('report-description').fill(description);
      const postReportId = await sendReport(reporter, `/api/v1/posts/${postId}/reports`);

      // Nothing is hidden by a report (#45-10): the post reads as before.
      await reporter.reload();
      await expect(reporter.getByTestId('post-title')).toHaveText(postTitle);

      // The same post again while that report waits: refused (decision 7), the dialog keeps it.
      await postReport.click();
      await reporter.getByTestId('report-reason-harassment').click();
      await reporter.getByTestId('report-submit').click();
      await expect(reporter.getByTestId('report-error')).toHaveText(copy.errReportDuplicate);
      await reporter.getByTestId('report-cancel').click();
      await expect(dialog).toHaveCount(0);

      // A 대댓글 whose first line is longer than the cap: named by its first 300 characters and
      // '…' — the dialog's line cut by its width besides — and left unreported.
      const longLine = `긴 답글 ${tag} ${'가나다라마바사'.repeat(60)}`;
      const replyId = await commentThroughApi(
        page.request,
        postId,
        `${longLine}\n둘째 줄`,
        commentId,
      );
      await reporter.reload();
      await reporter.getByTestId(`comment-${replyId}`).getByTestId('report-open').click();
      await expect(dialog).toContainText(copy.reportCommentTitle);
      await expectReportItem(
        reporter,
        copy.reportCommentTitle,
        `${[...longLine].slice(0, 300).join('').trimEnd()}…`,
      );
      const item = dialog.getByTestId('report-dialog-item');
      expect(await item.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(
        true,
      );
      await reporter.getByTestId('report-cancel').click();
      await expect(dialog).toHaveCount(0);

      // The comment, 괴롭힘, from its own 신고: named by its first line.
      await reporter.getByTestId(`comment-${commentId}`).getByTestId('report-open').click();
      await expect(dialog).toContainText(copy.reportCommentTitle);
      await expectReportItem(reporter, copy.reportCommentTitle, `신고될 댓글 ${tag}`);
      await reporter.getByTestId('report-reason-harassment').click();
      const commentReportId = await sendReport(reporter, `/api/v1/comments/${commentId}/reports`);

      // 조치·신고 내역, from MY 설정: both 접수, the newest first.
      await reporter.goto('/my/settings');
      await reporter.getByTestId('settings-moderation-open').click();
      await expect(reporter).toHaveURL('/my/moderation');
      // Not a tab: the page names itself.
      await expect(
        reporter.getByRole('heading', { level: 3, name: copy.myModeration }),
      ).toBeVisible();
      const reports = reporter.getByTestId('my-reports-list');
      await expect(reports.locator('article')).toHaveCount(2);
      const postItem = reporter.getByTestId(`my-report-${postReportId}`);
      const commentItem = reporter.getByTestId(`my-report-${commentReportId}`);
      await expect(reports.locator('article').first()).toHaveAttribute(
        'data-testid',
        `my-report-${commentReportId}`,
      );
      await expect(postItem.getByTestId('my-report-status')).toHaveText(copy.reportStatusPending);
      await expect(postItem.getByTestId('my-report-target')).toHaveText(postTitle);
      await expect(postItem.getByTestId('my-report-reason')).toContainText(copy.reportReasonSpam);
      await expect(postItem).toContainText(description);
      await expect(commentItem.getByTestId('my-report-status')).toHaveText(
        copy.reportStatusPending,
      );
      await expect(commentItem.getByTestId('my-report-target')).toHaveText(`신고될 댓글 ${tag}`);
      await expect(reporter.getByTestId('my-actions-list-empty')).toHaveText(
        copy.myModerationActionsEmpty,
      );
      // How to appeal is above the actions received even with none (#186, owner decision
      // 2026-10-22 답 4) — and while they are read, and when they could not be: the read held,
      // then answered with a server error (retried twice, as every 5xx is), the guidance stays.
      await expectAppealGuidance(reporter);
      const failingActions = await holdActionsThenFail(reporter);
      await reporter.reload();
      await expect(reporter.getByTestId('my-actions-list-pending')).toBeVisible();
      await expectAppealGuidance(reporter);
      failingActions.release();
      await expect(reporter.getByTestId('my-actions-list-error')).toBeVisible();
      await expect(reporter.getByTestId('my-actions-list')).toHaveCount(0);
      await expectAppealGuidance(reporter);
      expect(
        await reporter.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      await reporter.unroute(failingActions.isActionsRead);
      // The appeal comes from the account's current email alone (owner decision 2026-10-22 답 5):
      // an account with a real one reads nothing more under the guidance, once `GET /me` has said
      // so; one on a Kakao or Naver placeholder address reads that an appeal needs an email
      // registered in MY 설정 first, and its link leads there — to the 계정 card that shows the
      // address missing ((2차) 3).
      await gotoWithMeRead(reporter, '/my/moderation', false);
      await expectAppealGuidance(reporter);
      await expect(reporter.getByTestId('my-moderation-appeal-email')).toHaveCount(0);
      const isMeRead = await gotoWithMeRead(reporter, '/my/moderation', true);
      await expectAppealGuidance(reporter);
      await expectAppealEmailRequired(reporter);
      expect(
        await reporter.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      // The line sits with the guidance, outside the list's states (ADR-0084 decision 2, 6-13): it
      // is there while the actions received are read and once they could not be, not only beside
      // an empty list — `GET /me` still swapped, the actions read held, then answered with a 500.
      const failingAgain = await holdActionsThenFail(reporter);
      await reporter.reload();
      await expect(reporter.getByTestId('my-actions-list-pending')).toBeVisible();
      await expectAppealEmailRequired(reporter);
      failingAgain.release();
      await expect(reporter.getByTestId('my-actions-list-error')).toBeVisible();
      await expectAppealEmailRequired(reporter);
      await reporter.unroute(failingAgain.isActionsRead);
      await reporter.getByTestId('my-moderation-appeal-email-settings').click();
      await expect(reporter).toHaveURL('/my/settings');
      await expect(reporter.getByTestId('account-email')).toHaveText(copy.noEmail);
      await expect(reporter.getByText(copy.noEmailNotice)).toBeVisible();
      await reporter.unroute(isMeRead);

      // The operator: the post's entry in the queue, its page, 숨기기 with a reason.
      const adminPage = await adminContext.newPage();
      await signIn(adminPage, adminAccount.email, adminAccount.password);
      await adminPage.goto('/admin/markets');
      await adminPage
        .getByTestId('admin-nav')
        .getByRole('link', { name: copy.adminModeration, exact: true })
        .click();
      await expect(adminPage).toHaveURL('/admin/reports');
      const entry = adminPage.getByTestId(`admin-report-group-post-${postId}`);
      await showInQueue(adminPage, entry);
      await expect(entry).toContainText(postTitle);
      await expect(entry.getByTestId('admin-report-group-reasons')).toHaveText(
        `${copy.reportReasonSpam} 1`,
      );
      await entry.getByTestId('admin-report-group-open').click();
      await expect(adminPage).toHaveURL(`/admin/moderation/posts/${postId}`);
      const reportsBlock = adminPage.getByTestId('moderation-reports-block');
      await expect(reportsBlock).toContainText(reporterMe.profile.nickname);
      await expect(reportsBlock).toContainText(description);
      await expect(adminPage.getByTestId('moderation-reporter-count')).toHaveText(
        `${copy.adminReporterCount} 1${copy.adminCountUnitPeople}`,
      );
      await adminPage.getByTestId('moderation-hide').click();
      const hideDialog = adminPage.getByTestId('moderation-hide-dialog');
      await adminPage.getByTestId('moderation-submit').click();
      await expect(hideDialog).toContainText(copy.errModerationReasonRequired);
      await adminPage.getByTestId('moderation-reason').selectOption('spam');
      const note = `같은 광고를 되풀이했습니다 ${tag}`;
      await adminPage.getByTestId('moderation-note').fill(note);
      await adminPage.getByTestId('moderation-submit').click();
      await expect(adminPage.getByText(copy.adminModerationHidden)).toBeVisible();
      await expect(hideDialog).toHaveCount(0);
      await expect(adminPage.getByTestId('moderation-item-state')).toHaveText(
        copy.adminModerationStateHidden,
      );
      await expect(reportsBlock.getByTestId('moderation-report-status')).toHaveText(
        copy.reportStatusActioned,
      );
      await expect(adminPage.getByTestId('moderation-item-actions')).toContainText(
        copy.moderationActionHide,
      );
      await expect(adminPage.getByTestId('moderation-hide')).toHaveCount(0);

      // The comment's report dismissed (기각), with the operators' own reason — its page reached
      // from the post's list of comments (a comment has no public address of its own).
      await adminPage
        .getByTestId(`moderation-comment-${commentId}`)
        .getByTestId('moderation-comment-open')
        .click();
      await expect(adminPage).toHaveURL(`/admin/moderation/comments/${commentId}`);
      await adminPage.getByTestId('moderation-dismiss').click();
      const dismissDialog = adminPage.getByTestId('moderation-dismiss-dialog');
      await adminPage.getByTestId('moderation-submit').click();
      await expect(dismissDialog.getByTestId('moderation-text-error')).toHaveText(
        copy.errModerationRecordRequired,
      );
      await adminPage.getByTestId('moderation-record').fill(`의견 차이일 뿐입니다 ${tag}`);
      await adminPage.getByTestId('moderation-submit').click();
      await expect(adminPage.getByText(copy.adminModerationDismissed)).toBeVisible();
      await expect(adminPage.getByTestId('moderation-report-status')).toHaveText(
        copy.reportStatusDismissed,
      );
      await expect(adminPage.getByTestId('moderation-dismiss')).toHaveCount(0);
      await expect(adminPage.getByTestId('moderation-item-state')).toHaveText(
        copy.adminModerationStatePublished,
      );

      // The author: the placeholder, '숨김' with the reason on MY 내 글 and the way from there to
      // 조치·신고 내역 (#186 답 9), and the action there with its reason and its appeal deadline —
      // nothing of who reported or who acted.
      await page.goto(`/community/posts/${postId}`);
      await expect(page.getByTestId('post-hidden')).toContainText(copy.postHiddenPlaceholder);
      await page.goto('/my/posts');
      const hiddenLine = page
        .getByTestId('my-posts-list')
        .getByRole('listitem')
        .filter({ has: page.getByTestId(`post-card-${postId}`) });
      await expect(hiddenLine.getByTestId('authored-hidden-reason')).toHaveText(
        `${copy.authoredHiddenReason}: ${copy.reportReasonSpam}`,
      );
      await expect(hiddenLine.getByTestId('authored-hidden-note')).toHaveText(
        `${copy.authoredHiddenNote}: ${note}`,
      );
      // A link, and no deadline of its own: that is the action's card's.
      const toModeration = hiddenLine.getByTestId('authored-hidden-moderation');
      await expect(toModeration).toHaveText(copy.myModerationOpen);
      await expect(hiddenLine).not.toContainText(copy.moderationAppealDeadline);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      // #189 기준 11: MY 내 글 with its hidden-post notice names no probability input, score or rank.
      await expectNoExcludedText(page);
      // The action as the page reads it, for the exact instant its card's minute ends.
      const actionsRead = page.waitForResponse(
        (response) =>
          response.request().method() === 'GET' &&
          new URL(response.url()).pathname === '/api/v1/me/moderation/actions',
      );
      await toModeration.click();
      await expect(page).toHaveURL('/my/moderation');
      const { data: received } = (await (await actionsRead).json()) as {
        data: MyModerationAction[];
      };
      expect(received).toHaveLength(1);
      const hidingWindowEnd = appealWindowEndOf(received[0]!.createdAt).getTime();
      const actions = page.getByTestId('my-actions-list');
      await expect(actions.locator('article')).toHaveCount(1);
      await expect(actions.getByTestId('my-action-type')).toHaveText(copy.moderationActionHide);
      await expect(actions.getByTestId('my-action-subject')).toHaveText(postTitle);
      await expect(actions.getByTestId('my-action-reason')).toContainText(copy.reportReasonSpam);
      await expect(actions.getByTestId('my-action-note')).toContainText(note);
      // How to appeal it (#186, ADR-0084): once above the list, and on the card its '이의 기한' alone
      // — 14 days after it, the exact time in the member's zone (owner decision 2026-10-22 답 1·4).
      await expectAppealGuidance(page);
      const hidingDeadline = await deadlineOnCard(actions);
      await expectDeadlineLine(actions, hidingDeadline, false);
      await expect(actions.getByTestId('my-action-cancelled')).toHaveCount(0);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      await expect(page.getByTestId('my-reports-list-empty')).toHaveText(
        copy.myModerationReportsEmpty,
      );
      // #189 기준 11: 조치·신고 내역 names no probability input, score or rank.
      await expectNoExcludedText(page);
      const authorView = (await page.getByTestId('my-moderation').textContent()) ?? '';
      expect(authorView).not.toContain(reporterMe.profile.nickname);
      expect(authorView).not.toContain(operator.profile.nickname);
      expect(authorView).not.toContain(description);
      // A hiding is no sanction (#45-12): no banner on MY or the write page, once the reads they
      // are drawn from have answered.
      await gotoWithBannersRead(page, '/my', BANNER_READS.mySummary);
      await expect(page.getByTestId('my-preview-wallet')).toBeVisible();
      await expect(page.getByTestId('my-sanction-banner')).toHaveCount(0);
      await gotoWithBannersRead(
        page,
        `/community/write?market=${market.id}`,
        BANNER_READS.writePage,
      );
      await expect(page.getByTestId('post-write-market')).toBeVisible();
      await expect(page.getByTestId('post-write-sanction-banner')).toHaveCount(0);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      // The author's browser at the last instant of the minute the deadline shows, 14 days on
      // (APPEAL_WINDOW_DAYS) — past the exact deadline inside that minute: still in time (owner
      // decision 2026-10-23 답 5). As that minute ends, the card says the deadline has passed, with
      // that same deadline and nothing else (답 2); the guidance stays.
      await page.clock.setFixedTime(hidingWindowEnd - 1);
      await page.goto('/my/moderation');
      await expectDeadlineLine(actions, hidingDeadline, false);
      await page.clock.setFixedTime(hidingWindowEnd);
      await page.goto('/my/moderation');
      await expectDeadlineLine(actions, hidingDeadline, true);
      await expectAppealGuidance(page);

      // The reporter: 조치함 for the post — now its placeholder — and 기각 for the comment.
      await reporter.goto('/my/moderation');
      await expect(postItem.getByTestId('my-report-status')).toHaveText(copy.reportStatusActioned);
      await expect(postItem.getByTestId('my-report-target')).toHaveText(copy.postHiddenPlaceholder);
      await expect(postItem.getByTestId('my-report-resolved')).toBeVisible();
      await expect(commentItem.getByTestId('my-report-status')).toHaveText(
        copy.reportStatusDismissed,
      );
      await expectNoExcludedText(reporter);
      const reporterView = (await reporter.getByTestId('my-moderation').textContent()) ?? '';
      expect(reporterView).not.toContain(operator.profile.nickname);
      expect(reporterView).not.toContain(note);

      // Processed, the post's entry is in the queue's other half.
      await adminPage.goto('/admin/reports?status=resolved');
      await expect(adminPage.getByTestId(`admin-report-group-post-${postId}`)).toBeVisible();
      await adminPage.goto('/admin/moderation/actions');
      await expect(adminPage.getByTestId('admin-moderation-actions')).toContainText(note);
    } finally {
      await reporterContext.close();
      await visitorContext.close();
      await adminContext.close();
    }
  });

  test('회원의 프로필을 신고하면 운영자가 회원 화면에서 소개를 비우고 그 소개는 운영자만 보며, 조치를 취소해도 되살리지 않고, 운영자 자신의 글에서는 신고 기각과 숨기기만 할 수 있고 경고·제한 단추가 없으며, 다른 운영자가 처리하면 그 조치를 누가 했는지 없이 본다', async ({
    admin,
    // Hides the first operator's own post, which its author reads without who did it.
    otherAdmin,
    page,
    browser,
  }) => {
    const tag = freshTag();
    const memberEmail = freshEmail();
    await signUp(page, memberEmail);
    const member = await meOf(page.request);
    const bio = `연락처 010-0000-0000 ${tag}`;
    const saved = await page.request.put('/api/v1/me/bio', {
      data: { bio, expectedAccountId: member.id },
    });
    expect(saved.status(), await saved.text()).toBe(200);
    const profileUrl = `/u/${member.profile.publicId}`;

    const reporterContext = await browser.newContext();
    const adminContext = await browser.newContext();
    try {
      // The member's own profile offers MY 설정, never 신고.
      await page.goto(profileUrl);
      await expect(page.getByTestId('profile-edit')).toBeVisible();
      await expect(page.getByTestId('report-open')).toHaveCount(0);

      // Another member reports the profile (#37-10).
      const reporter = await reporterContext.newPage();
      await signUp(reporter, freshEmail());
      await reporter.goto(profileUrl);
      await reporter.getByTestId('profile-actions').getByTestId('report-open').click();
      await expect(reporter.getByTestId('report-dialog')).toContainText(copy.reportProfileTitle);
      // The dialog names the member by the nickname the profile shows, on one line (owner
      // decision 2026-10-22 (2차) 4).
      await expect(reporter.getByTestId('profile-nickname')).toHaveText(member.profile.nickname);
      await expectReportItem(reporter, copy.reportProfileTitle, member.profile.nickname);
      await reporter.getByTestId('report-reason-personal_info').click();
      const reportId = await sendReport(
        reporter,
        `/api/v1/profiles/${member.profile.publicId}/reports`,
      );

      // The operator finds the member on 사용자 and opens their page.
      const adminPage = await adminContext.newPage();
      await signIn(adminPage, adminAccount.email, adminAccount.password);
      await adminPage.goto('/admin/users');
      await adminPage.getByTestId('admin-user-search').fill(memberEmail);
      await adminPage.getByTestId('admin-user-search').press('Enter');
      await adminPage
        .getByTestId(`admin-user-${member.id}`)
        .getByTestId('admin-user-moderation')
        .click();
      await expect(adminPage).toHaveURL(`/admin/moderation/users/${member.id}`);
      await expect(adminPage.getByTestId('moderation-profile-bio')).toContainText(bio);
      await expect(adminPage.getByTestId(`moderation-report-${reportId}`)).toContainText(
        copy.reportReasonPersonalInfo,
      );

      // 소개 비우기, with a reason the member reads.
      await adminPage.getByTestId('moderation-bio-clear').click();
      await adminPage.getByTestId('moderation-reason').selectOption('personal_info');
      await adminPage.getByTestId('moderation-submit').click();
      await expect(adminPage.getByText(copy.adminModerationBioCleared)).toBeVisible();
      await expect(adminPage.getByTestId('moderation-profile-bio')).toContainText(
        copy.adminModerationNone,
      );
      await expect(adminPage.getByTestId('moderation-bio-clear')).toHaveCount(0);
      await expect(
        adminPage
          .getByTestId(`moderation-report-${reportId}`)
          .getByTestId('moderation-report-status'),
      ).toHaveText(copy.reportStatusActioned);
      const memberActions = adminPage.getByTestId('moderation-author-actions');
      // What it took away stays for operators.
      await expect(memberActions.getByTestId('moderation-action-removed')).toContainText(bio);

      // The public profile no longer shows it.
      await page.goto(profileUrl);
      await expect(page.getByTestId('profile-nickname')).toBeVisible();
      await expect(page.getByTestId('profile-bio')).toHaveCount(0);

      // Cancelled with the operators' reason: recorded, and the 소개 is not restored (#37-10).
      await memberActions.getByTestId('moderation-action-cancel').click();
      await adminPage.getByTestId('moderation-record').fill(`이의를 받아들임 ${tag}`);
      await adminPage.getByTestId('moderation-submit').click();
      await expect(adminPage.getByText(copy.adminModerationCancelDone)).toBeVisible();
      await expect(memberActions.getByTestId('moderation-action-cancelled')).toHaveText(
        copy.moderationCancelled,
      );
      await expect(memberActions.getByTestId('moderation-action-cancel')).toHaveCount(0);
      await expect(adminPage.getByTestId('moderation-profile-bio')).toContainText(
        copy.adminModerationNone,
      );

      // The member reads the action as cancelled, with no appeal left to make.
      await page.goto('/my/moderation');
      const action = page.getByTestId('my-actions-list').locator('article');
      await expect(action).toHaveCount(1);
      await expect(action.getByTestId('my-action-type')).toHaveText(copy.moderationActionBioClear);
      await expect(action.getByTestId('my-action-subject')).toHaveText(
        copy.moderationSubjectProfile,
      );
      await expect(action.getByTestId('my-action-cancelled')).toHaveText(copy.moderationCancelled);
      await expect(action.getByTestId('my-action-appeal')).toHaveCount(0);

      // An operator's own post: its page offers its hiding and the dismissal of its reports, and
      // no warning or restriction — nobody acts on themselves.
      const operatorMarket = await createOpenMarket(admin);
      const ownPost = await postThroughApi(
        admin,
        operatorMarket.id,
        `운영자의 글 ${tag}`,
        `운영자 본문 ${tag}`,
      );
      // A member reports it: the operator reads that report without who sent it, nor what they
      // wrote (owner decision 2026-10-21) — the reason and the time stay.
      const reporterMe = await meOf(reporter.request);
      const onOwn = await reporter.request.post(`/api/v1/posts/${ownPost}/reports`, {
        data: {
          reason: 'other',
          description: `운영자 글 신고 ${tag}`,
          expectedAccountId: reporterMe.id,
        },
      });
      expect(onOwn.status(), await onOwn.text()).toBe(201);
      await adminPage.goto(`/admin/moderation/posts/${ownPost}`);
      await expect(adminPage.getByTestId('moderation-own')).toHaveText(
        copy.adminModerationOwnNotice,
      );
      const ownBar = adminPage.getByTestId('moderation-action-bar');
      await expect(ownBar.getByTestId('moderation-hide')).toBeVisible();
      await expect(ownBar.getByTestId('moderation-dismiss')).toBeVisible();
      for (const button of [
        'moderation-warn',
        'moderation-restrict',
        'moderation-account-restrict',
      ]) {
        await expect(ownBar.getByTestId(button)).toHaveCount(0);
      }
      const ownReports = adminPage.getByTestId('moderation-reports-block');
      await expect(ownReports.getByTestId('moderation-report-withheld')).toHaveText(
        copy.adminModerationWithheldReport,
      );
      await expect(ownReports).toContainText(copy.reportReasonOther);
      await expect(ownReports).not.toContainText(reporterMe.profile.nickname);
      await expect(ownReports).not.toContainText(`운영자 글 신고 ${tag}`);
      // The count of reporters stays (owner decision 2026-10-22 답 1).
      await expect(adminPage.getByTestId('moderation-reporter-count')).toHaveText(
        `${copy.adminReporterCount} 1${copy.adminCountUnitPeople}`,
      );

      // The operator dismisses the report themselves.
      await adminPage.getByTestId('moderation-dismiss').click();
      await adminPage.getByTestId('moderation-record').fill(`내 글의 신고 기각 ${tag}`);
      await adminPage.getByTestId('moderation-submit').click();
      await expect(ownReports.getByTestId('moderation-report-status')).toHaveText(
        copy.reportStatusDismissed,
      );

      // Another operator hides the post all the same. The operator reads the action on their own
      // post with its reason and time and without who took it (owner decision 2026-10-21): the line
      // that says so, and no operator's name — not even '삭제된 계정'.
      const other = await meOf(otherAdmin);
      const otherNote = `다른 운영자의 숨김 ${tag}`;
      const hidden = await otherAdmin.post(`/api/v1/admin/moderation/posts/${ownPost}/hide`, {
        data: { reason: 'other', note: otherNote, expectedAccountId: other.id },
      });
      expect(hidden.status(), await hidden.text()).toBe(200);
      await adminPage.reload();
      const ownActions = adminPage.getByTestId('moderation-item-actions');
      await expect(ownActions.getByTestId('moderation-action-type')).toHaveText(
        copy.moderationActionHide,
      );
      await expect(ownActions.getByTestId('moderation-action-withheld')).toHaveText(
        copy.adminModerationWithheldAction,
      );
      await expect(ownActions).toContainText(otherNote);
      await expect(ownActions).toContainText(copy.moderationTakenAt);
      await expect(ownActions).not.toContainText(copy.adminModerationCreatedBy);
      await expect(ownActions).not.toContainText(copy.adminAccountsTargetGone);
      await expect(adminPage.getByTestId('admin-post-moderation')).not.toContainText(
        other.profile.nickname,
      );
    } finally {
      await reporterContext.close();
      await adminContext.close();
    }
  });

  test('카드의 신고는 글을 열지 않고 신고하며, 운영자에게만 공개 화면의 운영 링크가 보이고, 그 링크로 준 경고는 취소될 때까지 MY 요약에 이의 안내 없는 안내 띠로 보이고 그 기한은 조치·신고 내역의 카드에 있다 @ac189-8 @ac189-11', async ({
    admin,
    page,
    browser,
  }) => {
    const tag = freshTag();
    const market = await createOpenMarket(admin);
    // The author, with a post and a comment under it.
    const authorEmail = freshEmail();
    await signUp(page, authorEmail);
    const author = await meOf(page.request);
    const postTitle = `카드에서 신고될 글 ${tag}`;
    const postId = await postThroughApi(page.request, market.id, postTitle, `본문 ${tag}`);
    const commentId = await commentThroughApi(page.request, postId, `카드에서 신고될 댓글 ${tag}`);
    const listPath = `/community?market=${market.id}`;
    const profileUrl = `/u/${author.profile.publicId}`;
    // The market detail's 토론 (#47) draws the community list's cards, 신고 and all (ADR-0081 결과 5).
    const detailPath = `/markets/${market.slug}#discussion`;
    const discussionCard = (on: Page) =>
      on.getByTestId('market-discussion-list').getByTestId(`post-card-${postId}`);

    const reporterContext = await browser.newContext();
    const visitorContext = await browser.newContext();
    const adminContext = await browser.newContext();
    try {
      // The author's own card offers no 신고, on the list and on their profile — checked once
      // GET /me has answered: the button waits for it, and the card is in the server's HTML before
      // (the 잔고 chip leaves its skeleton in the same draw).
      await page.goto(listPath);
      const ownCard = page.getByTestId(`post-card-${postId}`);
      await expect(page.getByTestId('balance-chip')).toBeVisible();
      await expect(ownCard.getByTestId('post-card-likes')).toBeVisible();
      await expect(ownCard.getByTestId('report-open')).toHaveCount(0);
      await page.goto(profileUrl);
      await expect(page.getByTestId('profile-edit')).toBeVisible();
      const ownPostCard = page.getByTestId('profile-posts-list').getByTestId(`post-card-${postId}`);
      await expect(ownPostCard).toBeVisible();
      await expect(ownPostCard.getByTestId('report-open')).toHaveCount(0);
      await page.getByTestId('profile-authored-tab-comments').click();
      const ownCommentCard = page.getByTestId(`authored-comment-${commentId}`);
      await expect(ownCommentCard).toBeVisible();
      await expect(ownCommentCard.getByTestId('report-open')).toHaveCount(0);
      await page.goto(detailPath);
      await expect(discussionCard(page).getByTestId('post-card-likes')).toBeVisible();
      await expect(discussionCard(page).getByTestId('report-open')).toHaveCount(0);
      // Nor 운영 for a member, anywhere.
      await page.goto(`/community/posts/${postId}`);
      await expect(page.getByTestId('post-edit')).toBeVisible();
      await expect(page.getByTestId('post-operator-link')).toHaveCount(0);
      await expect(page.getByTestId('comment-operator-link')).toHaveCount(0);

      // A visitor's press on a card goes to the login page, back to the list as it was filtered.
      const visitor = await visitorContext.newPage();
      await visitor.goto(listPath);
      await visitor.getByTestId(`post-card-${postId}`).getByTestId('report-open').click();
      await expect(visitor).toHaveURL(`/login?next=${encodeURIComponent(listPath)}`);
      // Sign-in returns to the discussion tab that opened the report.
      await visitor.goto(`/markets/${market.slug}`);
      await selectDetailTab(visitor, 'discussion');
      await discussionCard(visitor).getByTestId('report-open').click();
      await expect(visitor).toHaveURL(`/login?next=${encodeURIComponent(detailPath)}`);
      await visitor.getByLabel(copy.email).fill(authorEmail);
      await visitor.getByLabel(copy.password, { exact: true }).fill(E2E_PASSWORD);
      await visitor.getByRole('button', { name: copy.loginWithEmail }).click();
      await expect(visitor).toHaveURL(detailPath);
      await expectDetailTab(visitor, 'discussion');
      await expect(discussionCard(visitor)).toBeVisible();

      // Another member reports the post from its card: the dialog opens over the list — the
      // press opens no post — and the button is no part of the card's link.
      const reporter = await reporterContext.newPage();
      await signUp(reporter, freshEmail());
      // The 토론's card first: the same 신고, named by its post, whose dialog opens over the
      // detail and is closed unsent here.
      await reporter.goto(detailPath);
      const detailReport = discussionCard(reporter).getByTestId('report-open');
      await expect(detailReport).toHaveAccessibleName(`${postTitle} ${copy.reportAction}`);
      await expect(
        discussionCard(reporter).getByTestId('post-card-link').getByTestId('report-open'),
      ).toHaveCount(0);
      await detailReport.click();
      await expectReportItem(reporter, copy.reportPostTitle, postTitle);
      await expect(reporter).toHaveURL(detailPath);
      await reporter.getByTestId('report-cancel').click();
      await expect(reporter.getByTestId('report-dialog')).toHaveCount(0);
      await reporter.goto(listPath);
      const card = reporter.getByTestId(`post-card-${postId}`);
      const cardReport = card.getByTestId('report-open');
      await expect(cardReport).toBeVisible();
      await expect(card.getByTestId('post-card-link').getByTestId('report-open')).toHaveCount(0);
      // Named by its post, as every repeated per-item button (ADR-0080 7-19); the words stay 신고.
      await expect(cardReport).toHaveText(copy.reportAction);
      await expect(cardReport).toHaveAccessibleName(`${postTitle} ${copy.reportAction}`);
      await cardReport.click();
      await expect(reporter.getByTestId('report-dialog')).toContainText(copy.reportPostTitle);
      await expectReportItem(reporter, copy.reportPostTitle, postTitle);
      await expect(reporter).toHaveURL(listPath);
      await reporter.getByTestId('report-reason-spam').click();
      const postReportId = await sendReport(reporter, `/api/v1/posts/${postId}/reports`);
      await expect(reporter).toHaveURL(listPath);

      // And the comment from the 댓글 tab of the author's profile; the 글 tab's card has it too.
      await reporter.goto(profileUrl);
      await expect(
        reporter
          .getByTestId('profile-posts-list')
          .getByTestId(`post-card-${postId}`)
          .getByTestId('report-open'),
      ).toBeVisible();
      await reporter.getByTestId('profile-authored-tab-comments').click();
      const commentCard = reporter.getByTestId(`authored-comment-${commentId}`);
      const commentReport = commentCard.getByTestId('report-open');
      await expect(commentReport).toBeVisible();
      await expect(
        commentCard.getByTestId('authored-comment-link').getByTestId('report-open'),
      ).toHaveCount(0);
      await expect(commentReport).toHaveAccessibleName(
        `카드에서 신고될 댓글 ${tag} ${copy.reportAction}`,
      );
      await commentReport.click();
      await expect(reporter.getByTestId('report-dialog')).toContainText(copy.reportCommentTitle);
      await expectReportItem(reporter, copy.reportCommentTitle, `카드에서 신고될 댓글 ${tag}`);
      await reporter.getByTestId('report-reason-off_topic').click();
      const commentReportId = await sendReport(reporter, `/api/v1/comments/${commentId}/reports`);
      await expect(reporter).toHaveURL(new RegExp(`/u/${author.profile.publicId}\\?tab=comments$`));
      await expect(reporter.getByTestId('profile-operator-link')).toHaveCount(0);

      // The operator: '운영' on the post, on its comment and on the profile, each to its page.
      const adminPage = await adminContext.newPage();
      await signIn(adminPage, adminAccount.email, adminAccount.password);
      await adminPage.goto(`/community/posts/${postId}`);
      const postLink = adminPage.getByTestId('post-operator-link');
      await expect(postLink).toHaveText(copy.operatorModerationLink);
      await expect(postLink).toHaveAccessibleName(copy.operatorModerationPostLabel);
      await expect(postLink).toHaveAttribute('href', `/admin/moderation/posts/${postId}`);
      const commentLink = adminPage
        .getByTestId(`comment-${commentId}`)
        .getByTestId('comment-operator-link');
      await expect(commentLink).toHaveAttribute('href', `/admin/moderation/comments/${commentId}`);
      await commentLink.click();
      await expect(adminPage).toHaveURL(`/admin/moderation/comments/${commentId}`);
      await expect(adminPage.getByTestId('moderation-reports-block')).toContainText(
        copy.reportReasonOffTopic,
      );
      await adminPage.goto(profileUrl);
      await adminPage.getByTestId('profile-operator-link').click();
      await expect(adminPage).toHaveURL(`/admin/moderation/profiles/${author.profile.publicId}`);
      await expect(adminPage.getByTestId('moderation-user-nickname')).toContainText(
        author.profile.nickname,
      );
      // The two reports dismissed, so none is left waiting in a persistent database's queue.
      const operator = await meOf(admin);
      const dismissed = await admin.post('/api/v1/admin/reports/dismiss', {
        data: {
          reportIds: [postReportId, commentReportId],
          reason: `카드 신고 시험의 정리 ${tag}`,
          expectedAccountId: operator.id,
        },
      });
      expect(dismissed.status(), await dismissed.text()).toBe(200);

      // A warning from there, about nothing in particular.
      await adminPage.getByTestId('moderation-warn').click();
      await adminPage.getByTestId('moderation-reason').selectOption('harassment');
      await adminPage.getByTestId('moderation-submit').click();
      await expect(adminPage.getByText(copy.adminModerationWarned)).toBeVisible();
      const warning = adminPage
        .getByTestId('moderation-author-actions')
        .getByTestId('moderation-action-type')
        .filter({ hasText: copy.moderationActionWarning });
      await expect(warning).toHaveCount(1);

      // The member: its banner on the MY summary, leading to 조치·신고 내역 — not on the write page,
      // which keeps its banner for restrictions: once its restriction is read there, nothing on it
      // says a warning was received.
      await gotoWithBannersRead(page, '/my', BANNER_READS.mySummary);
      const banner = page.getByTestId('my-warning-banner');
      await expect(banner).toContainText(copy.moderationWarningReceived);
      // The owner's sentence and the link alone — nothing of the appeal, which is 조치·신고 내역's
      // (#186, owner decision 2026-10-22 답 3).
      await expect(banner.getByRole('link')).toHaveText(copy.myModerationOpen);
      await expect(banner).toHaveText(`${copy.moderationWarningReceived}${copy.myModerationOpen}`);
      await expect(banner).not.toContainText(copy.moderationAppealDeadline);
      await expect(banner).not.toContainText('고객센터 이메일');
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      // #189 기준 11: the MY summary with its banner names no probability input, score or rank.
      await expectNoExcludedText(page);
      await expect(page.getByTestId('my-sanction-banner')).toHaveCount(0);
      await gotoWithBannersRead(
        page,
        `/community/write?market=${market.id}`,
        BANNER_READS.writePage,
      );
      await expect(page.getByTestId('post-write-market')).toBeVisible();
      await expect(page.getByText(copy.moderationWarningReceived)).toHaveCount(0);
      await expect(page.getByTestId('post-write-sanction-banner')).toHaveCount(0);
      await page.goto('/my');
      await page.getByTestId('my-warning-banner').getByRole('link').click();
      await expect(page).toHaveURL('/my/moderation');
      const warningCard = page.getByTestId('my-actions-list');
      await expect(warningCard.getByTestId('my-action-type')).toHaveText(
        copy.moderationActionWarning,
      );
      // There: how to appeal once above the list, and the warning's own deadline on its card.
      await expectAppealGuidance(page);
      await expectDeadlineLine(warningCard, await deadlineOnCard(warningCard), false);
      await expectNoExcludedText(page);

      // Cancelled, the banner is gone.
      await adminPage
        .getByTestId('moderation-author-actions')
        .getByTestId('moderation-action-cancel')
        .click();
      await adminPage.getByTestId('moderation-record').fill(`이의를 받아들임 ${tag}`);
      await adminPage.getByTestId('moderation-submit').click();
      await expect(adminPage.getByText(copy.adminModerationCancelDone)).toBeVisible();
      // 조치·신고 내역 reads the warning as cancelled; the summary, reached from there by the MY
      // link, draws from those very actions at once — so its banner would be there with the page.
      await page.goto('/my/moderation');
      await expect(
        page.getByTestId('my-actions-list').getByTestId('my-action-cancelled'),
      ).toHaveText(copy.moderationCancelled);
      await shownNav(page).getByRole('link', { name: copy.navMy, exact: true }).click();
      await expect(page).toHaveURL('/my');
      await expect(page.getByTestId('my-preview-wallet')).toBeVisible();
      await expect(page.getByTestId('my-warning-banner')).toHaveCount(0);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
    } finally {
      await reporterContext.close();
      await visitorContext.close();
      await adminContext.close();
    }
  });

  test('닉네임 강제 변경을 받은 회원은 조치·신고 내역에서 이전 닉네임을 30일 동안 다시 쓸 수 없다는 줄을 보고 다른 회원처럼 그 닉네임을 거절당하며, 운영자가 취소하면 취소 창이 그 보류를 말하고, 그 사이 다른 닉네임으로 바꾼 회원도 그 닉네임만은 곧바로 다시 고른다', async ({
    page,
    browser,
  }) => {
    const nickname = freshNickname('Ns');
    await signUp(page, freshEmail(), undefined, { nickname });
    const member = await meOf(page.request);
    expect(member.profile.nickname).toBe(nickname);

    const otherContext = await browser.newContext();
    const adminContext = await browser.newContext();
    /** Tries `wanted` on MY 설정's nickname form of `who`. */
    const pick = async (who: Page, wanted: string) => {
      await who.goto('/my/settings');
      const input = who.getByTestId('nickname-input');
      await expect(input).toBeEditable();
      await input.fill(wanted);
      await who.getByTestId('settings-profile').getByRole('button', { name: copy.save }).click();
    };
    try {
      // The operator gives the nickname back to an auto nickname from the member's page.
      const adminPage = await adminContext.newPage();
      await signIn(adminPage, adminAccount.email, adminAccount.password);
      await adminPage.goto(`/admin/moderation/users/${member.id}`);
      await adminPage.getByTestId('moderation-nickname-reset').click();
      await adminPage.getByTestId('moderation-reason').selectOption('impersonation');
      await adminPage.getByTestId('moderation-submit').click();
      await expect(adminPage.getByText(copy.adminModerationNicknameResetDone)).toBeVisible();
      const memberActions = adminPage.getByTestId('moderation-author-actions');
      await expect(memberActions.getByTestId('moderation-action-removed')).toContainText(nickname);

      // The member: the reset on 조치·신고 내역 with the line about the former nickname — never
      // the nickname itself (#37-3).
      await page.goto('/my/moderation');
      const action = page.getByTestId('my-actions-list').locator('article');
      await expect(action).toHaveCount(1);
      await expect(action.getByTestId('my-action-type')).toHaveText(
        copy.moderationActionNicknameReset,
      );
      await expect(action.getByTestId('my-action-nickname-held')).toHaveText(
        copy.moderationNicknameHeld,
      );
      await expect(page.getByTestId('my-moderation')).not.toContainText(nickname);
      // Held from the member too, with the approved words — and from another member.
      await pick(page, nickname);
      await expect(page.getByTestId('nickname-error')).toHaveText(copy.errNicknameTaken);
      const other = await otherContext.newPage();
      await signUp(other, freshEmail());
      await pick(other, nickname.toUpperCase());
      await expect(other.getByTestId('nickname-error')).toHaveText(copy.errNicknameTaken);
      // The member picks another at once (the interval waived), which starts a new 30 days.
      const meanwhile = freshNickname('Nm');
      await pick(page, meanwhile);
      await expect(page.getByText(copy.nicknameSaved)).toBeVisible();
      expect((await meOf(page.request)).profile.nickname).toBe(meanwhile);

      // Cancelled: the dialog says the former nickname is the member's alone to pick again.
      await adminPage.reload();
      await memberActions.getByTestId('moderation-action-cancel').click();
      const cancelDialog = adminPage.getByTestId('moderation-cancel-dialog');
      await expect(cancelDialog).toContainText(copy.adminModerationCancelNicknameResetBody);
      await expect(cancelDialog).not.toContainText(copy.adminModerationCancelBody);
      await adminPage.getByTestId('moderation-record').fill('이의를 받아들임');
      await adminPage.getByTestId('moderation-submit').click();
      await expect(adminPage.getByText(copy.adminModerationCancelDone)).toBeVisible();
      await expect(memberActions.getByTestId('moderation-action-cancelled')).toHaveText(
        copy.moderationCancelled,
      );

      // The member: cancelled, without the line; the nickname is not restored, theirs to pick.
      await page.goto('/my/moderation');
      await expect(action.getByTestId('my-action-cancelled')).toHaveText(copy.moderationCancelled);
      await expect(action.getByTestId('my-action-nickname-held')).toHaveCount(0);
      expect((await meOf(page.request)).profile.nickname).not.toBe(nickname);
      // The other member is still refused it, in any case.
      for (const wanted of [nickname, nickname.toUpperCase()]) {
        await pick(other, wanted);
        await expect(other.getByTestId('nickname-error')).toHaveText(copy.errNicknameTaken);
      }
      // The member's pick since the reset started an interval: any other nickname waits it…
      await pick(page, freshNickname('Nx'));
      await expect(page.getByTestId('nickname-error')).toContainText(
        copy.errNicknameChangeInterval,
      );
      expect((await meOf(page.request)).profile.nickname).toBe(meanwhile);
      // …and the one handed back is taken at once while its hold stands (owner decision
      // 2026-10-22 (2차) 1).
      await pick(page, nickname);
      await expect(page.getByText(copy.nicknameSaved)).toBeVisible();
      await expect(page.getByTestId('nickname-input')).toHaveValue(nickname);
      expect((await meOf(page.request)).profile.nickname).toBe(nickname);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
    } finally {
      await otherContext.close();
      await adminContext.close();
    }
  });

  test('강제 변경한 때부터 30일이 지나 닉네임 강제 변경을 취소하면 취소 창은 이전 닉네임의 보류가 끝났다고 말한다', async ({
    page,
    browser,
  }) => {
    const nickname = freshNickname('Ne');
    await signUp(page, freshEmail(), undefined, { nickname });
    const member = await meOf(page.request);

    const adminContext = await browser.newContext();
    try {
      const adminPage = await adminContext.newPage();
      await signIn(adminPage, adminAccount.email, adminAccount.password);
      await adminPage.goto(`/admin/moderation/users/${member.id}`);
      await adminPage.getByTestId('moderation-nickname-reset').click();
      await adminPage.getByTestId('moderation-reason').selectOption('impersonation');
      await adminPage.getByTestId('moderation-submit').click();
      await expect(adminPage.getByText(copy.adminModerationNicknameResetDone)).toBeVisible();

      // The operator's browser 31 days on: past the 30-day hold (NICKNAME_HOLD_DAYS) the dialog
      // decides from when it opens (owner decision 2026-10-22 (2차) 3).
      await adminPage.clock.setFixedTime(Date.now() + 31 * 24 * 60 * 60 * 1_000);
      await adminPage.reload();
      const memberActions = adminPage.getByTestId('moderation-author-actions');
      await memberActions.getByTestId('moderation-action-cancel').click();
      const cancelDialog = adminPage.getByTestId('moderation-cancel-dialog');
      await expect(cancelDialog).toContainText(copy.adminModerationCancelNicknameResetEndedBody);
      await expect(cancelDialog).not.toContainText(copy.adminModerationCancelNicknameResetBody);
      await expect(cancelDialog).not.toContainText(copy.adminModerationCancelBody);
      await adminPage.getByTestId('moderation-record').fill('이의를 받아들임');
      await adminPage.getByTestId('moderation-submit').click();
      await expect(adminPage.getByText(copy.adminModerationCancelDone)).toBeVisible();
      await expect(memberActions.getByTestId('moderation-action-cancelled')).toHaveText(
        copy.moderationCancelled,
      );
    } finally {
      await adminContext.close();
    }
  });

  test('작성자가 글을 고치는 사이 운영자가 그 글을 숨기면 수정 화면은 쓰던 제목·본문을 숨김의 문장과 함께 고칠 수 없게 남겨 떠날 때 묻고, 닫기 뒤에는 새로 고침과 같은 숨긴 글의 화면이며, 고친 것이 없는 화면은 곧바로 그 화면이고, 그 문장 아래에는 어디서나 조치·신고 내역 링크가 있으며, 글 화면은 숨긴 글의 자리표시를 곧바로 그리며 쓰던 댓글을 까닭과 남긴다', async ({
    admin,
    page,
    browser,
  }) => {
    // 오너 결정 2026-10-25 «숨김에도 글자를 남김» (ADR-0081 7-29): the rule of a post deleted under
    // its edit screen (ADR-0073 9-52, ADR-0074 7-35) for a post an operator hides there. The save
    // is refused (POST_NOT_EDITABLE) and the read after it — or a focus — answers the hidden post's
    // placeholder: the form keeps what was written, read-only, under '운영 정책에 따라 숨긴 글은 고칠
    // 수 없습니다.', with 닫기; closed — at once for a form holding nothing of the writer's — the
    // screen is that sentence in the form's place, as a reload draws it. Wherever the screen says
    // that sentence — in the form's place, atop the held form, under the form for a refused save
    // whose read after it failed — the way to 조치·신고 내역 is under it (오너 결정 2026-10-25
    // «링크를 둠», #186, ADR-0084), where the hiding is listed. The post page reads the
    // same post the same way: its placeholder at once, a new 댓글's text held with why, no 404.
    // The page's clock makes a read older than `staleTime` (30 s) without waiting (posts.spec.ts).
    const market = await createOpenMarket(admin);
    const tag = freshTag();
    await signUp(page, freshEmail());
    const adminMe = await meOf(admin);
    const asked: string[] = [];
    const answers: boolean[] = [];
    page.on('dialog', (dialog) => {
      asked.push(`${dialog.type()}: ${dialog.message()}`);
      void (answers.shift() === true ? dialog.accept() : dialog.dismiss());
    });
    await page.clock.install();
    const refocus = async () => {
      await page.clock.fastForward('00:31');
      await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    };
    const settle = () => new Promise((resolve) => setTimeout(resolve, 1_000));
    /** The operator hides the post straight at the API; the action's id, for its cancellation. */
    const hide = async (postId: string): Promise<string> => {
      const res = await admin.post(`/api/v1/admin/moderation/posts/${postId}/hide`, {
        data: { reason: 'spam', note: `고치는 사이 숨김 ${tag}`, expectedAccountId: adminMe.id },
      });
      expect(res.status(), await res.text()).toBe(200);
      return ((await res.json()) as { data: { id: string } }).data.id;
    };
    const cancelHiding = async (actionId: string) => {
      const res = await admin.post(`/api/v1/admin/moderation/actions/${actionId}/cancel`, {
        data: { reason: `숨김 취소 ${tag}`, expectedAccountId: adminMe.id },
      });
      expect(res.status(), await res.text()).toBe(200);
    };
    let saves = 0;
    await page.route(/\/api\/v1\/posts\/[^/]+$/, (route) => {
      if (route.request().method() === 'PUT') saves += 1;
      return route.continue();
    });
    const title = page.getByTestId('post-title-input');
    const editor = page.getByTestId('post-editor-content');
    const unavailable = page.getByTestId('post-edit-unavailable');
    const heldForm = page.getByTestId('post-form-gone');
    const home = page.getByRole('heading', { level: 1, name: copy.appName }).getByRole('link');

    // --- the title and the body changed, the post hidden, 저장: refused, and the read again
    // answers the hidden post — the form stays with what was written, read-only, under the
    // refusal's sentence, 닫기 in place of 저장.
    const saved = await postThroughApi(page.request, market.id, `고칠 글 ${tag}`, '고칠 근거');
    const savedEdit = `/community/posts/${saved}/edit`;
    await page.goto(savedEdit);
    await expect(editor).toContainText('고칠 근거');
    await title.fill(`고친 제목 ${tag}`);
    await editor.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' 덧붙인 근거');
    await expect(editor).toContainText('덧붙인 근거');
    await hide(saved);
    await page.getByTestId('post-submit').click();
    await expectHiddenRefusal(heldForm);
    expect(saves).toBe(1);
    await expect(title).toHaveValue(`고친 제목 ${tag}`);
    await expect(title).not.toBeEditable();
    await expect(editor).toContainText('고칠 근거');
    await expect(editor).toContainText('덧붙인 근거');
    await expect(editor).toHaveAttribute('contenteditable', 'false');
    await expect(editor).toHaveAttribute('aria-readonly', 'true');
    await expect(page.getByTestId('post-submit')).toHaveCount(0);
    await expect(page.getByTestId('post-form-close')).toBeVisible();
    await expect(page.getByTestId('post-edit-market')).toHaveText(market.title);
    // The sentence once: the refusal's own line under the form is not drawn as well.
    await expect(page.getByTestId('post-form-error')).toHaveCount(0);
    await expect(page.getByText(copy.errPostNotEditable)).toHaveCount(1);
    // Selectable — and so copyable.
    await title.selectText();
    expect(
      await title.evaluate((input: HTMLInputElement) =>
        input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0),
      ),
    ).toBe(`고친 제목 ${tag}`);
    await page.keyboard.type('더');
    await expect(title).toHaveValue(`고친 제목 ${tag}`);
    await settle();
    await expect(unavailable).toHaveCount(0);
    // Leaving asks, and staying keeps it all.
    answers.push(false);
    await home.click();
    await expect.poll(() => asked).toEqual([`confirm: ${copy.postLeaveConfirm}`]);
    await expect(page).toHaveURL(savedEdit);
    await expect(title).toHaveValue(`고친 제목 ${tag}`);
    await expect(editor).toContainText('덧붙인 근거');
    // 닫기: asking nothing, the hidden post's refusal a reload draws — not the 404.
    await page.getByTestId('post-form-close').click();
    await expectHiddenRefusal(unavailable);
    await expect(heldForm).toHaveCount(0);
    await expect(title).toHaveCount(0);
    await expect(page.getByTestId('post-edit-gone')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: '404' })).toHaveCount(0);
    await expect(page).toHaveURL(savedEdit);
    expect(asked).toHaveLength(1);
    expect((await page.reload())?.status()).toBe(200);
    await expectHiddenRefusal(unavailable);
    // The link: 조치·신고 내역, where the hiding is listed with how to appeal it.
    await unavailable.getByTestId('post-edit-hidden-moderation').click();
    await expect(page).toHaveURL('/my/moderation');
    await expectAppealGuidance(page);
    const savedHiding = page
      .getByTestId('my-actions-list')
      .locator('article')
      .filter({ hasText: `고칠 글 ${tag}` });
    await expect(savedHiding.getByTestId('my-action-type')).toHaveText(copy.moderationActionHide);
    await expect(savedHiding.getByTestId('my-action-subject')).toHaveText(`고칠 글 ${tag}`);

    // --- a line added to the body, the post hidden, and a focus reads it again: kept the same way —
    // nothing was sent. The hiding cancelled meanwhile, the form stays as it is until it is closed;
    // closed, it is the post's form afresh, as a reload draws it.
    const focused = await postThroughApi(
      page.request,
      market.id,
      `포커스로 읽을 글 ${tag}`,
      '포커스의 근거',
    );
    const focusedEdit = `/community/posts/${focused}/edit`;
    await page.goto(focusedEdit);
    await expect(editor).toContainText('포커스의 근거');
    // Only the body changes here: typed once the editor is made (`editorReady`).
    await editorReady(editor);
    await editor.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' 쓰던 근거');
    await expect(editor).toContainText('쓰던 근거');
    const focusedHiding = await hide(focused);
    await refocus();
    await expectHiddenRefusal(heldForm);
    await expect(title).toHaveValue(`포커스로 읽을 글 ${tag}`);
    await expect(title).not.toBeEditable();
    await expect(editor).toContainText('쓰던 근거');
    await expect(editor).toHaveAttribute('contenteditable', 'false');
    await settle();
    await expect(unavailable).toHaveCount(0);
    expect(saves).toBe(1);
    await cancelHiding(focusedHiding);
    await refocus();
    await settle();
    await expectHiddenRefusal(heldForm);
    await expect(editor).toContainText('쓰던 근거');
    await page.getByTestId('post-form-close').click();
    await expect(heldForm).toHaveCount(0);
    await expect(title).toHaveValue(`포커스로 읽을 글 ${tag}`);
    await expect(title).toBeEditable();
    await expect(editor).toHaveAttribute('contenteditable', 'true');
    await expect(editor).toContainText('포커스의 근거');
    await expect(editor).not.toContainText('쓰던 근거');
    await expect(page.getByTestId('post-submit')).toBeVisible();
    expect(asked).toHaveLength(1);

    // --- the same post hidden again under a changed title, and the read after the refused save
    // failing: the form stays as it was, the refusal's own line under it — the same sentence, the
    // same link under it. A focus that reads the hidden post then holds the form as above.
    // (The same post: a fourth of the member's own within ten minutes is WRITE_LIMITED, #187.)
    await title.fill(`읽지 못한 제목 ${tag}`);
    await hide(focused);
    let failReads = true;
    await page.route(new RegExp(`/api/v1/posts/${focused}$`, 'i'), (route) =>
      failReads && route.request().method() === 'GET' ? route.abort() : route.fallback(),
    );
    await page.getByTestId('post-submit').click();
    const refused = page.getByTestId('post-form-error');
    await expectHiddenRefusal(refused);
    expect(saves).toBe(2);
    await expect(heldForm).toHaveCount(0);
    await expect(unavailable).toHaveCount(0);
    await expect(title).toHaveValue(`읽지 못한 제목 ${tag}`);
    await expect(title).toBeEditable();
    failReads = false;
    await refocus();
    await expectHiddenRefusal(heldForm);
    await expect(refused).toHaveCount(0);
    await expect(title).toHaveValue(`읽지 못한 제목 ${tag}`);
    await expect(title).not.toBeEditable();
    await page.getByTestId('post-form-close').click();
    await expectHiddenRefusal(unavailable);
    expect(asked).toHaveLength(1);

    // --- nothing changed: nothing of the writer's to keep, the refusal at once.
    const plain = await postThroughApi(page.request, market.id, `그냥 둔 글 ${tag}`, '그냥 근거');
    const plainEdit = `/community/posts/${plain}/edit`;
    await page.goto(plainEdit);
    await expect(title).toHaveValue(`그냥 둔 글 ${tag}`);
    await hide(plain);
    await refocus();
    await expectHiddenRefusal(unavailable);
    await expect(title).toHaveCount(0);
    await expect(heldForm).toHaveCount(0);
    await expect(page).toHaveURL(plainEdit);

    // --- the post page: a new 댓글 typed under the post, the post hidden, a focus — the hidden
    // post's placeholder at once in the post's place, its comment under it, and the typed text held
    // with why until it is closed; no 404 waits for it. The hiding cancelled, the post is back.
    // Another member's post: a fourth of the member's own within ten minutes would be refused
    // (WRITE_LIMITED, #187 — 3 posts in 10 minutes), and the post page reads a post the same for
    // everyone.
    const authorContext = await browser.newContext();
    const author = await authorContext.newPage();
    await signUp(author, freshEmail());
    const onPage = await postThroughApi(
      author.request,
      market.id,
      `글 화면의 글 ${tag}`,
      '글 근거',
    );
    await authorContext.close();
    const comment = await commentThroughApi(page.request, onPage, `달려 있던 댓글 ${tag}`);
    await page.goto(`/community/posts/${onPage}`);
    await expect(page.getByTestId('post-title')).toHaveText(`글 화면의 글 ${tag}`);
    await expect(page.getByTestId(`comment-${comment}`)).toBeVisible();
    await page
      .getByTestId('comment-composer')
      .getByTestId('comment-input')
      .fill(`쓰던 댓글 ${tag}`);
    const pageHiding = await hide(onPage);
    await refocus();
    await expect(page.getByTestId('post-hidden')).toContainText(copy.postHiddenPlaceholder);
    await expect(page.getByTestId('post-title')).toHaveCount(0);
    await expect(page.getByTestId('post-gone')).toHaveCount(0);
    await expect(page.getByTestId(`comment-${comment}`)).toBeVisible();
    await expect(page.getByTestId('comments-closed')).toHaveText(copy.commentClosedPostHidden);
    const held = page.getByTestId('comment-held');
    await expect(held).toHaveCount(1);
    await expect(held.getByTestId('comment-held-reason')).toHaveText(copy.commentClosedPostHidden);
    await expect(held.getByTestId('comment-held-text')).toHaveValue(`쓰던 댓글 ${tag}`);
    await held.getByTestId('comment-held-close').click();
    await expect(held).toHaveCount(0);
    await settle();
    await expect(page.getByRole('heading', { name: '404' })).toHaveCount(0);
    await expect(page.getByTestId('post-hidden')).toContainText(copy.postHiddenPlaceholder);
    expect((await page.reload())?.status()).toBe(200);
    await expect(page.getByTestId('post-hidden')).toContainText(copy.postHiddenPlaceholder);
    await cancelHiding(pageHiding);
    await refocus();
    await expect(page.getByTestId('post-title')).toHaveText(`글 화면의 글 ${tag}`);
    await expect(page.getByTestId('comment-composer')).toBeVisible();
    expect(asked).toHaveLength(1);
    expect(saves).toBe(2);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test('탭의 계정이 다른 운영자로 바뀐 뒤 앞 운영자의 회원 운영 화면이 남아 있으면 경고는 그 화면의 운영자를 대어 거절되고, 회원은 아무 조치도 받지 않는다', async ({
    browser,
    page,
    admin,
    // The admin the tab's account turns to.
    otherAdmin,
  }) => {
    // ADR-0091 (ADR-0090 결과 5's remaining writes): in the render between the session naming B
    // and SessionCacheGuard's reset the member's page is still A's while the session already says
    // B, and an action naming the session's account would be taken with B's cookie — the warning
    // A was giving, given by B. The dialog names the operator of the `Me` the page was drawn from,
    // so the server refuses it as another account's. That render is held here: B's cookie in this
    // tab and the session read again, while `GET /me` still answers as A
    // (`switchAccountUnderScreen`); B, an operator too, reads the page as it is.
    const memberContext = await browser.newContext();
    const otherContext = await browser.newContext();
    const shownContext = await browser.newContext();
    try {
      const memberPage = await memberContext.newPage();
      await signUp(memberPage, freshEmail());
      const member = await meOf(memberPage.request);
      // B, signed in in another browser.
      const b = await meOf(otherAdmin);
      const other = await otherContext.newPage();
      await signIn(other, otherAdminAccount.email, otherAdminAccount.password);
      await signIn(page, adminAccount.email, adminAccount.password);
      const a = await meOf(page.request);
      await page.goto(`/admin/moderation/users/${member.id}`);
      await expect(page.getByTestId('moderation-warn')).toBeVisible();
      await shownContext.addCookies(await page.context().cookies());
      await switchAccountUnderScreen(page, shownContext.request, {
        id: b.id,
        cookies: await otherContext.cookies(),
      });

      const writes = moderationWrites(page);
      // A's page, drawn again after the guard's reset.
      await page.getByTestId('moderation-warn').click();
      const dialog = page.getByTestId('moderation-warn-dialog');
      await dialog.getByTestId('moderation-reason').selectOption('harassment');
      const path = `/api/v1/admin/moderation/users/${member.id}/warn`;
      const answered = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' && new URL(response.url()).pathname === path,
      );
      await dialog.getByTestId('moderation-submit').click();
      expect((await answered).status()).toBe(403);
      // Said in a toast, the dialog closed: the page drops it once the session names the operator
      // really signed in, and an alert in it would go with it (the test below).
      await expect(
        page.locator('[data-scope="toast"]').getByText(copy.sessionChanged),
      ).toBeVisible();
      await expect(dialog).toBeHidden();

      expect(writes).toEqual([
        {
          path,
          body: expect.objectContaining({
            reason: 'harassment',
            expectedAccountId: a.id,
          }) as unknown,
        },
      ]);
      // No action on the member, B's or A's.
      expect(await actionsOn(admin, member.id)).toEqual([]);
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await memberContext.close();
      await otherContext.close();
      await shownContext.close();
    }
  });

  test('탭의 세션이 아직 앞 운영자를 말하는데 `GET /me`가 다른 운영자로 답하면 앞 운영자가 열어 둔 경고는 닫혀, 그 화면에서 고르고 적은 것으로 아무 조치도 보내지 않는다', async ({
    browser,
    page,
    admin,
    // The admin the tab's account turns to.
    otherAdmin,
  }) => {
    // ADR-0091 (ADR-0090 결정 4-2's order): `['me']` turns from A to B in place, before the
    // session does, so SessionCacheGuard resets nothing — a window-focus refetch of `GET /me`
    // answered with B's cookie while better-auth's session still says A. The warning opened on
    // A's page, its reason picked and its explanation typed, would then name B — the operator now
    // drawn — with B's cookie. The page holds it for the operator who opened it, so it is gone
    // once B is drawn.
    const memberContext = await browser.newContext();
    const otherContext = await browser.newContext();
    const shownContext = await browser.newContext();
    try {
      const memberPage = await memberContext.newPage();
      await signUp(memberPage, freshEmail());
      const member = await meOf(memberPage.request);
      const b = await meOf(otherAdmin);
      const other = await otherContext.newPage();
      await signIn(other, otherAdminAccount.email, otherAdminAccount.password);
      await signIn(page, adminAccount.email, adminAccount.password);
      await page.clock.install();
      const writes = moderationWrites(page);
      await page.goto(`/admin/moderation/users/${member.id}`);
      await page.getByTestId('moderation-warn').click();
      const dialog = page.getByTestId('moderation-warn-dialog');
      await dialog.getByTestId('moderation-reason').selectOption('harassment');
      await dialog.getByTestId('moderation-note').fill('앞 운영자가 적던 설명');

      await switchMeBeforeSession(page, shownContext, {
        id: b.id,
        cookies: await otherContext.cookies(),
      });
      // B's page: the warning opened on A's is gone with what was picked and typed in it.
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId('moderation-warn')).toBeVisible();

      expect(writes).toEqual([]);
      expect(await actionsOn(admin, member.id)).toEqual([]);
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await memberContext.close();
      await otherContext.close();
      await shownContext.close();
    }
  });
  test('탭의 세션이 아직 앞 운영자를 말하는 채 경고가 다른 운영자의 쿠키로 가면 거절되고, 화면이 그 운영자의 것으로 다시 그려진 뒤에도 거절의 까닭이 남는다', async ({
    browser,
    page,
    admin,
    // The admin the tab's account turns to.
    otherAdmin,
  }) => {
    // ADR-0091, the order two windows side by side take (SessionCacheGuard's header: no
    // `visibilitychange`, so nothing in this tab reads the session again): B's cookie is in the tab
    // while its session and `['me']` still say A. The warning names A and is refused as another
    // account's, and the refusal's own session read is the first to say B — the guard's reset then
    // leaves the page with no operator known, and it drops the dialog A opened. Said inside the
    // dialog, the refusal went with it; it is a toast that outlasts it.
    const memberContext = await browser.newContext();
    const otherContext = await browser.newContext();
    try {
      const memberPage = await memberContext.newPage();
      await signUp(memberPage, freshEmail());
      const member = await meOf(memberPage.request);
      const b = await meOf(otherAdmin);
      const other = await otherContext.newPage();
      await signIn(other, otherAdminAccount.email, otherAdminAccount.password);
      await signIn(page, adminAccount.email, adminAccount.password);
      const a = await meOf(page.request);
      await page.goto(`/admin/moderation/users/${member.id}`);
      await page.getByTestId('moderation-warn').click();
      const dialog = page.getByTestId('moderation-warn-dialog');
      await dialog.getByTestId('moderation-reason').selectOption('harassment');

      const writes = moderationWrites(page);
      await swapCookieUnderScreen(page, await otherContext.cookies());
      const path = `/api/v1/admin/moderation/users/${member.id}/warn`;
      const answered = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' && new URL(response.url()).pathname === path,
      );
      const meRead = nextMeRead(page);
      await dialog.getByTestId('moderation-submit').click();
      expect((await answered).status()).toBe(403);
      // The guard's reset, and `GET /me` read again: B's page, the dialog gone, the toast still up.
      const drawn = (await (await meRead).json()) as { data: Me };
      expect(drawn.data.id).toBe(b.id);
      await expect(page.getByTestId('moderation-warn')).toBeVisible();
      await expect(dialog).toHaveCount(0);
      await expect(
        page.locator('[data-scope="toast"]').getByText(copy.sessionChanged),
      ).toBeVisible();

      expect(writes).toEqual([
        {
          path,
          body: expect.objectContaining({
            reason: 'harassment',
            expectedAccountId: a.id,
          }) as unknown,
        },
      ]);
      expect(await actionsOn(admin, member.id)).toEqual([]);
    } finally {
      await memberContext.close();
      await otherContext.close();
    }
  });
  test('탭의 계정이 다른 운영자로 바뀐 뒤 앞 운영자의 글 운영 화면이 남아 있으면 숨기기는 그 화면의 운영자를 대어 거절되고, 글은 공개 그대로다', async ({
    browser,
    page,
    admin,
    // The admin the tab's account turns to.
    otherAdmin,
  }) => {
    // ADR-0091: the member's page's render above, on a post's page — the 숨기기 A picked, its
    // reason, would be done as B with B's cookie if it named the session's account. It names the
    // operator of the `Me` the page was drawn from, so the server refuses it as another account's.
    const memberContext = await browser.newContext();
    const otherContext = await browser.newContext();
    const shownContext = await browser.newContext();
    try {
      const memberPage = await memberContext.newPage();
      await signUp(memberPage, freshEmail());
      const market = await createOpenMarket(admin);
      const tag = freshTag();
      const postId = await postThroughApi(
        memberPage.request,
        market.id,
        `탭이 바뀌는 운영의 글 ${tag}`,
        `본문 ${tag}`,
      );
      const b = await meOf(otherAdmin);
      const other = await otherContext.newPage();
      await signIn(other, otherAdminAccount.email, otherAdminAccount.password);
      await signIn(page, adminAccount.email, adminAccount.password);
      const a = await meOf(page.request);
      await page.goto(`/admin/moderation/posts/${postId}`);
      await expect(page.getByTestId('moderation-hide')).toBeVisible();
      await shownContext.addCookies(await page.context().cookies());
      await switchAccountUnderScreen(page, shownContext.request, {
        id: b.id,
        cookies: await otherContext.cookies(),
      });

      const writes = moderationWrites(page);
      // A's page, drawn again after the guard's reset.
      await page.getByTestId('moderation-hide').click();
      const dialog = page.getByTestId('moderation-hide-dialog');
      await dialog.getByTestId('moderation-reason').selectOption('spam');
      const path = `/api/v1/admin/moderation/posts/${postId}/hide`;
      const answered = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' && new URL(response.url()).pathname === path,
      );
      await dialog.getByTestId('moderation-submit').click();
      expect((await answered).status()).toBe(403);
      await expect(
        page.locator('[data-scope="toast"]').getByText(copy.sessionChanged),
      ).toBeVisible();
      await expect(dialog).toBeHidden();

      expect(writes).toEqual([
        {
          path,
          body: expect.objectContaining({ reason: 'spam', expectedAccountId: a.id }) as unknown,
        },
      ]);
      // Still public: hidden by neither.
      await expect(page.getByTestId('moderation-item-state')).toHaveText(
        copy.adminModerationStatePublished,
      );
      const res = await admin.get(`/api/v1/admin/moderation/posts/${postId}`);
      expect(res.status(), await res.text()).toBe(200);
      expect(((await res.json()) as { data: { actions: unknown[] } }).data.actions).toEqual([]);
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await memberContext.close();
      await otherContext.close();
      await shownContext.close();
    }
  });
});
