import type { APIRequestContext, APIResponse, Locator, Page, Route } from '@playwright/test';
import { type Me, NOTICE_PIN_LIMIT } from '@buddha/shared';
import { copy } from '../src/copy';
import {
  accountIdOf,
  adminAccount,
  expect,
  freshEmail,
  freshTag,
  meOf,
  signIn,
  signUp,
  test,
} from './helpers';

/**
 * 운영 공지 (#138, ADR-0077; owner decisions in ADR-0069 decision 2 #45-8 and decision 4 #138): an
 * admin writes a notice on the admin screen with the posts' editor (a required title, formatting,
 * a link and an image), pins it, and every visitor sees it in the fixed area above the community
 * list — '공지', its title, '운영팀', never the operator — and opens its page, read-only. An edit
 * shows '수정됨'. At most NOTICE_PIN_LIMIT are pinned: the next pin is refused and nothing is
 * unpinned to make room; an unpinned notice leaves the area, stays on the admin screen and is
 * pinned again. A member reaches neither the screen nor its API.
 *
 * The owner's answers of 2026-10-21: only a pinned notice is public — never pinned or unpinned, its
 * page and its images answer like a missing one's, and pinned again they come back; the admin's
 * notice screen shows the operation records (who, when, what) and the earlier versions, each
 * readable whole; a save opened before another save is refused — whoever saved first, in one
 * neutral sentence, '그사이 공지가 고쳐졌습니다. 최신 내용을 불러와 주세요.' (the second answers) —
 * what was typed kept, the latest version a press away; and leaving the write or edit form with
 * something typed asks first, as a post's does — a refused save still has something to lose — while
 * a saved form asks nothing, and a link's leave keeps nothing in the tab. The onboarding gate, which
 * moves an admin as it moves anyone, takes a notice's form away without asking and keeps what was
 * typed in this tab, as a post's draft: the screen opened again after the step takes it back, says
 * so, and offers to discard it, asked first (오너 결정 2026-10-21 (3차), ADR-0077 decision 8-20) — an
 * edit's draft is saved against the version it was typed on, so a save made meanwhile still
 * refuses it. The edit form locked while 최신 내용 불러오기 reads still takes an image landing
 * meanwhile and sends the file after it: only a form held read-only stops them (ADR-0073 9-53),
 * and a notice's form never is.
 *
 * The pinned set is the service's, one for every spec: both projects share one database, and the
 * limit and the area's order are about every notice pinned there. So the pinning runs once, in the
 * desktop project, in order — the area is opened at 375px in a context of its own — and it starts
 * by unpinning whatever an earlier run left pinned. The audit rows, the history and the race are
 * the API's tests (notices.controller.test.ts); this walks the screens.
 */

const NOTICES = '/api/v1/admin/notices';

/** A 1×1 PNG, as posts.spec.ts uploads. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

/** `{ data }` out of the success envelope, with the body in the message on a failure. */
async function dataOf<T>(response: APIResponse): Promise<T> {
  const body = await response.text();
  if (!response.ok()) {
    throw new Error(`${response.url()} -> ${String(response.status())} ${body}`);
  }
  return (JSON.parse(body) as { data: T }).data;
}

async function expectError(response: APIResponse, status: number, code: string): Promise<void> {
  expect(response.status(), response.url()).toBe(status);
  expect(((await response.json()) as { error: { code: string } }).error.code).toBe(code);
}

/** A server error as the API's envelope says it (discussion.spec.ts's): the client retries it. */
const SERVER_ERROR = {
  status: 500,
  contentType: 'application/json',
  body: JSON.stringify({ error: { code: 'INTERNAL', message: 'Internal error' } }),
};

/** A write refused as the server refuses an account with a step left (posts.spec.ts's). */
const ONBOARDING_REFUSAL = {
  status: 409,
  json: {
    error: {
      code: 'ONBOARDING_REQUIRED',
      message: 'The onboarding is not done',
      details: { steps: ['consent'] },
    },
  },
};

/**
 * `GET /me` in this page answering as the server would after a revision of the terms that changed
 * members' rights — the consent step is the account's next — while `on` (posts.spec.ts's
 * `asReconsent`). Agreeing on that step turns it off, and is answered in the browser with the
 * account's own `GET /me` — what the server answers an agreement with (`recordMyConsents`), which
 * now says nothing is left: nothing is sent, so the seed admins' consents and their rate limit (5 a
 * minute per account, ADR-0072) are untouched, though both projects agree several times with one
 * account. No spec can bring about a re-consent for real: the consent versions are the build's.
 */
async function asReconsent(page: Page): Promise<{ on: boolean }> {
  const state = { on: false };
  await page.route('**/api/v1/me', async (route) => {
    if (route.request().method() !== 'GET' || !state.on) return route.fallback();
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const body = (await response.json()) as { data: Me };
    const { onboarding } = body.data;
    body.data.onboarding = {
      ...onboarding,
      consent: false,
      completed: false,
      nextStep: 'consent',
      consents: onboarding.consents.map((answer) =>
        answer.item === 'terms' ? { ...answer, version: 'draft-1999-01-01' } : answer,
      ),
    };
    await route.fulfill({ response, json: body });
  });
  await page.route('**/api/v1/me/consents', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    state.on = false;
    await route.fulfill({ response: await page.request.get('/api/v1/me') });
  });
  return state;
}

/** The consent step of a re-consent, agreed on screen (posts.spec.ts's): 전체 동의, then 계속하기. */
async function agreeAgain(page: Page): Promise<void> {
  await expect(page.getByTestId('onboarding-return-reason')).toHaveText(
    copy.onboardingReconsentReason,
  );
  await page.getByTestId('consent-all').click();
  await page.getByTestId('consent-submit').click();
}

/** The storage keys of the drafts kept in this tab (lib/post-drafts.ts's sessionStorage). */
function draftsInTab(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Object.keys(sessionStorage).filter((key) => key.startsWith('buddha.postDraft:')),
  );
}

/** The draft kept in this tab under `key`, as lib/post-drafts.ts stores it, or null. */
async function keptDraft(
  page: Page,
  key: string,
): Promise<{ title: string; opened?: string | null } | null> {
  const raw = await page.evaluate((storageKey) => sessionStorage.getItem(storageKey), key);
  return raw === null ? null : (JSON.parse(raw) as { title: string; opened?: string | null });
}

/** The browser's reads of the fixed area (`GET /notices`), and no other notice read. */
const isPinnedRead = (url: URL) => url.pathname === '/api/v1/notices';

/** Every pinned notice unpinned through the admin API: the area starts empty, whatever ran before. */
async function unpinAll(admin: APIRequestContext): Promise<void> {
  const pinned = await dataOf<{ id: string }[]>(await admin.get(`${NOTICES}?state=pinned`));
  for (const { id } of pinned)
    await dataOf(
      await admin.post(`${NOTICES}/${id}/unpin`, {
        data: { expectedAccountId: await accountIdOf(admin) },
      }),
    );
}

/** A notice straight at the admin API, unpinned, for a step whose subject is not its writing. */
async function noticeThroughApi(admin: APIRequestContext, title: string): Promise<string> {
  const res = await admin.post(NOTICES, {
    data: {
      expectedAccountId: await accountIdOf(admin),
      title,
      body: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: `${title} 본문` }] }],
      },
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { data: { id: string } }).data.id;
}

/** A notice with one image, straight at the admin API, unpinned: its id and the image's. */
async function noticeWithImageThroughApi(
  admin: APIRequestContext,
  title: string,
): Promise<{ id: string; mediaId: string }> {
  const { id: accountId } = await meOf(admin);
  // As the notice editor uploads it: a notice's image (owner decision 2026-10-23 answer 13, #185).
  const uploaded = await admin.post(
    `/api/v1/media/images?expectedAccountId=${accountId}&purpose=notice`,
    {
      data: PNG,
      headers: { 'content-type': 'image/png' },
    },
  );
  const mediaId = (await dataOf<{ id: string }>(uploaded)).id;
  const res = await admin.post(NOTICES, {
    data: {
      expectedAccountId: await accountIdOf(admin),
      title,
      body: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: `${title} 본문` }] },
          { type: 'image', attrs: { mediaId } },
        ],
      },
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  return { id: ((await res.json()) as { data: { id: string } }).data.id, mediaId };
}

/** Whether an `<img>` has loaded its bytes. */
const loaded = (image: Locator) =>
  image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0);

/** Pastes `html` into the editor as a browser does from another page (posts.spec.ts's helper). */
async function pasteHtml(editor: Locator, html: string): Promise<void> {
  await editor.evaluate((element, pasted) => {
    const data = new DataTransfer();
    data.setData('text/html', pasted);
    data.setData('text/plain', pasted.replace(/<[^>]*>/g, ''));
    element.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    );
  }, html);
}

/** The notice id of the admin edit screen or the notice page the browser is on. */
function noticeIdOf(page: Page): string {
  const match = /\/notices\/([0-9a-f-]{36})$/.exec(new URL(page.url()).pathname);
  if (match?.[1] === undefined) throw new Error(`not a notice page: ${page.url()}`);
  return match[1];
}

const adminRow = (page: Page, id: string) => page.getByTestId(`admin-notice-${id}`);
const pinnedList = (page: Page) => page.getByTestId('admin-notices-pinned');
const unpinnedList = (page: Page) => page.getByTestId('admin-notices-unpinned');

test.describe('운영 공지 (#138)', () => {
  test.describe('고정과 해제', () => {
    test.describe.configure({ mode: 'serial' });
    test.skip(
      ({ isMobile }) => isMobile,
      'the pinned set is shared: pinning runs once, on desktop',
    );

    test('관리자가 공지를 쓰고 고정하면 커뮤니티 목록 위에 보이고, 고치면 수정됨이 붙고, 넷째 고정은 거절되며, 해제한 공지는 빠졌다가 다시 고정된다', async ({
      admin,
      page,
      browser,
      request,
    }) => {
      const tag = freshTag();
      const nickname = (await meOf(admin)).profile.nickname;
      await unpinAll(admin);
      const visitorContext = await browser.newContext();
      const phoneContext = await browser.newContext({
        viewport: { width: 375, height: 812 },
        isMobile: true,
      });
      // The server's HTML alone: what a visitor gets before (or without) any script.
      const noScriptContext = await browser.newContext({ javaScriptEnabled: false });
      try {
        const visitor = await visitorContext.newPage();

        // --- the admin edit screen at no notice: an unknown id, and a segment that is not a uuid.
        await signIn(page, adminAccount.email, adminAccount.password);
        for (const address of [
          '/admin/notices/00000000-0000-4000-8000-000000000000',
          '/admin/notices/not-a-uuid',
        ]) {
          await page.goto(address);
          await expect(page.getByTestId('admin-notice-not-found')).toHaveText(
            copy.adminNoticeNotFound,
          );
          await expect(page.getByTestId('admin-notice-edit')).toHaveCount(0);
        }

        // --- the admin screen, from the admin menu: nothing pinned yet.
        await page.goto('/admin/markets');
        await page
          .getByTestId('admin-nav')
          .getByRole('link', { name: copy.adminNotices, exact: true })
          .click();
        await expect(page).toHaveURL('/admin/notices');
        await expect(pinnedList(page).getByTestId('admin-notices-pinned-empty')).toHaveText(
          copy.adminNoticesPinnedEmpty,
        );
        await expect(page.getByTestId('admin-notices-pinned-count')).toHaveText(
          `0 / ${String(NOTICE_PIN_LIMIT)}`,
        );

        // --- 공지 쓰기: the posts' editor, with a required title (#138 «제목 필수»).
        await page.getByTestId('admin-notice-write').click();
        await expect(page).toHaveURL('/admin/notices/new');
        const editor = page.getByTestId('post-editor-content');
        await editor.click();
        await page.getByTestId('post-editor-bold').click();
        await page.keyboard.type('점검 시간');
        await page.getByTestId('post-editor-bold').click();
        await page.keyboard.type(` 안내 ${tag}`);
        await page.keyboard.press('Enter');
        await pasteHtml(editor, '<a href="https://example.com/notice">자세한 안내</a>');
        await expect(editor.locator('a')).toHaveAttribute('href', 'https://example.com/notice');
        await page
          .getByTestId('post-editor-file')
          .setInputFiles({ name: 'notice.png', mimeType: 'image/png', buffer: PNG });
        await expect(editor.locator('img[data-media-id]')).toHaveCount(1);
        const mediaId = (await editor.locator('img[data-media-id]').getAttribute('data-media-id'))!;
        const publicImage = `/api/v1/media/${mediaId}`;
        // The upload done (it holds the send too), only the missing title holds it now.
        await expect(page.getByTestId('post-editor-uploading')).toHaveCount(0);
        // No title, no send: the field is required, labelled as a notice's — exactly, not the
        // post's '제목 (선택)', whose text holds the notice's (and so does the editor's 제목 select).
        const titleInput = page.getByTestId('post-title-input');
        await expect(titleInput).toHaveJSProperty('required', true);
        const titleLabel = page.getByTestId('post-form').locator('label').first();
        await expect(titleLabel).toHaveText(copy.noticeWriteTitleLabel);
        expect(await titleLabel.getAttribute('for')).toBe(await titleInput.getAttribute('id'));
        await expect(page.getByTestId('post-form').getByText(copy.postWriteTitleLabel)).toHaveCount(
          0,
        );
        await expect(page.getByTestId('post-submit')).toBeDisabled();
        await titleInput.fill('   ');
        await expect(page.getByTestId('post-submit')).toBeDisabled(); // a blank title is none
        const title = `서버 점검 ${tag}`;
        await titleInput.fill(title);
        await expect(page.getByTestId('post-submit')).toBeEnabled();
        await titleInput.fill('');
        await expect(page.getByTestId('post-submit')).toBeDisabled();
        await titleInput.fill(title);
        await page.getByTestId('post-submit').click();
        await expect(page.getByText(copy.adminNoticeCreated)).toBeVisible();
        await expect(page).toHaveURL('/admin/notices');

        // Written unpinned: in the unpinned list, its title the way to its screen, with 고정.
        const titleLink = unpinnedList(page).getByRole('link', { name: title, exact: true });
        await expect(titleLink).toHaveAttribute('href', /^\/admin\/notices\/[0-9a-f-]{36}$/);
        const first = (await titleLink.getAttribute('href'))!.split('/').pop()!;
        await expect(adminRow(page, first).getByTestId('admin-notice-pin')).toBeVisible();
        await visitor.goto('/community');
        await expect(visitor.getByTestId('community-notices')).toHaveCount(0);
        // Not pinned, not public (owner decision 2026-10-21): its page and its image are missing,
        // and its row offers no public page.
        expect((await visitor.goto(`/community/notices/${first}`))?.status()).toBe(404);
        expect((await request.get(publicImage)).status()).toBe(404);
        await expect(adminRow(page, first).getByTestId('admin-notice-view')).toHaveCount(0);

        // --- 고정: it moves to the pinned list, and the fixed area shows it to everyone.
        await adminRow(page, first).getByTestId('admin-notice-pin').click();
        await expect(page.getByText(copy.adminNoticePinnedToast)).toBeVisible();
        await expect(pinnedList(page).getByTestId(`admin-notice-${first}`)).toBeVisible();
        await expect(unpinnedList(page).getByTestId(`admin-notice-${first}`)).toHaveCount(0);
        await expect(page.getByTestId('admin-notices-pinned-count')).toHaveText(
          `1 / ${String(NOTICE_PIN_LIMIT)}`,
        );

        // The community list's HTML holds the area itself, drawn by the server — not only the
        // notices in the page's data, which hold the title too: without a script, the row is there.
        const noScript = await noScriptContext.newPage();
        await noScript.goto('/community');
        await expect(
          noScript
            .getByTestId('community-notices')
            .getByTestId(`community-notice-${first}`)
            .getByTestId('community-notice-title'),
        ).toHaveText(title);
        await visitor.goto('/community');
        const area = visitor.getByTestId('community-notices');
        await expect(area).toHaveAttribute('aria-label', copy.noticesLabel);
        const row = area.getByTestId(`community-notice-${first}`);
        await expect(row.getByTestId('community-notice-title')).toHaveText(title);
        await expect(row).toContainText(copy.noticeBadge);
        await expect(row.getByTestId('notice-author')).toHaveText(copy.noticeAuthor);
        await expect(row.getByTestId('notice-edited')).toHaveCount(0);
        await expect(area).not.toContainText(nickname);
        await expect(area).not.toContainText(copy.postAuthorAdmin);
        // A notice takes no report (#45-8): its row has no 신고, which a visitor's post card has
        // (#50, ADR-0081).
        await expect(area.getByTestId('report-open')).toHaveCount(0);
        // Above the list and its controls, apart from the posts.
        await expect(visitor.getByTestId('community-posts').getByText(title)).toHaveCount(0);
        const areaBox = await area.boundingBox();
        const searchBox = await visitor.getByTestId('community-search-input').boundingBox();
        expect(areaBox!.y).toBeLessThan(searchBox!.y);
        // On a filtered list too: the area is fixed, never one of the results.
        await visitor.goto(`/community?q=${freshTag()}`);
        await expect(visitor.getByTestId('community-empty')).toBeVisible();
        await expect(visitor.getByTestId(`community-notice-${first}`)).toBeVisible();

        // A refresh that fails keeps the rows, with no failure over them (ADR-0077 decision 8-10).
        // The page's clock, so the seeded read can be made older than `staleTime` (30 s) without
        // waiting, and a refocus reads the area again (discussion.spec.ts's way).
        const watcher = await visitorContext.newPage();
        await watcher.clock.install();
        await watcher.goto('/community');
        const watched = watcher.getByTestId('community-notices');
        await expect(watched.getByTestId(`community-notice-${first}`)).toBeVisible();
        let refused = 0;
        await watcher.route(isPinnedRead, (route) => {
          refused += 1;
          return route.fulfill(SERVER_ERROR);
        });
        await watcher.clock.fastForward('00:31');
        await watcher.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
        // Marked once the refresh has failed through the client's retries: the rows stayed.
        await expect(watched).toHaveAttribute('data-refresh-failed', 'true');
        expect(refused).toBeGreaterThan(0);
        await expect(watched.getByTestId(`community-notice-${first}`)).toBeVisible();
        await expect(watcher.getByTestId('community-notices-error')).toHaveCount(0);
        await watcher.close();

        // At 375px the row fits the screen: one line of title, no sideways scroll.
        const phone = await phoneContext.newPage();
        await phone.goto('/community');
        await expect(phone.getByTestId(`community-notice-${first}`)).toBeVisible();
        expect(
          await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        ).toBe(true);

        // --- the notice page: read-only, '운영팀', the body as a post's.
        await visitor.goto('/community');
        await visitor.getByTestId(`community-notice-${first}`).getByRole('link').click();
        await expect(visitor).toHaveURL(`/community/notices/${first}`);
        await expect(visitor.getByTestId('notice-badge')).toHaveText(copy.noticeBadge);
        await expect(visitor.getByRole('heading', { level: 2, name: title })).toBeVisible();
        await expect(visitor.getByTestId('notice-author')).toHaveText(copy.noticeAuthor);
        await expect(visitor.getByTestId('notice-edited')).toHaveCount(0);
        const body = visitor.getByTestId('post-body');
        await expect(body.locator('strong')).toHaveText('점검 시간');
        await expect(body).toContainText(`안내 ${tag}`);
        const link = body.getByRole('link', { name: '자세한 안내' });
        await expect(link).toHaveAttribute('href', 'https://example.com/notice');
        await expect(link).toHaveAttribute('rel', /noopener/);
        const image = body.getByTestId('post-image');
        await expect(image).toHaveAttribute('src', publicImage);
        await expect.poll(() => loaded(image)).toBe(true);
        // No comment, like or report (#45-8), and no operator anywhere on it.
        await expect(visitor.getByTestId('comments-heading')).toHaveCount(0);
        await expect(visitor.getByTestId('post-author-actions')).toHaveCount(0);
        await expect(visitor.getByTestId('report-open')).toHaveCount(0);
        // Nor the operators' '운영' (#50): a notice is no post the moderation pages read.
        await page.goto(`/community/notices/${first}`);
        await expect(page.getByTestId('notice-screen')).toBeVisible();
        await expect(page.getByTestId('post-operator-link')).toHaveCount(0);
        await expect(page.getByTestId('report-open')).toHaveCount(0);
        await page.goto('/admin/notices');
        await expect(visitor.getByTestId('notice-screen')).not.toContainText(nickname);
        // Not indexed: a robots meta that says `noindex` and none that says otherwise — counted, as
        // posts.spec.ts does, since the move from the community list (itself `noindex`) can leave
        // that page's tag beside this one's — and the page's own tag in its server HTML.
        await expect(
          visitor.locator('meta[name="robots"][content*="noindex"]').first(),
        ).toBeAttached();
        await expect(visitor.locator('meta[name="robots"]:not([content*="noindex"])')).toHaveCount(
          0,
        );
        const noticeHtml = await (await request.get(`/community/notices/${first}`)).text();
        expect(noticeHtml).toMatch(/<meta name="robots" content="noindex"\s*\/?>/);
        expect(noticeHtml).not.toContain(nickname);
        await visitor.getByTestId('notice-back').click();
        await expect(visitor).toHaveURL('/community');

        // --- an edit, from the title on the admin screen: '수정됨' everywhere it is drawn.
        await adminRow(page, first).getByTestId('admin-notice-title').click();
        await expect(page).toHaveURL(`/admin/notices/${first}`);
        await expect(page.getByTestId('admin-notice-state')).toHaveText(
          copy.adminNoticeStatePinned,
        );
        await expect(titleInput).toHaveValue(title);
        // The editor draws the notice's image through the admin route (pinned or not, it is there).
        const editorImage = page.getByTestId('post-editor-content').locator('img[data-media-id]');
        await expect(editorImage).toHaveAttribute(
          'src',
          `/api/v1/admin/notices/${first}/images/${mediaId}`,
        );
        await expect.poll(() => loaded(editorImage)).toBe(true);
        // The same content changes nothing, and says so.
        await expect(page.getByTestId('post-editor-content')).toBeVisible();
        await page.getByTestId('post-submit').click();
        await expect(page.getByText(copy.adminNoticeUnchanged)).toBeVisible();
        const edited = `${title} (변경)`;
        await titleInput.fill(edited);
        await page.getByTestId('post-submit').click();
        await expect(page.getByText(copy.adminNoticeSaved)).toBeVisible();
        await visitor.goto(`/community/notices/${first}`);
        await expect(visitor.getByTestId('notice-title')).toHaveText(edited);
        await expect(visitor.getByTestId('notice-edited')).toHaveText(copy.postEdited);
        await expect(visitor.getByTestId('post-body').getByTestId('post-image')).toHaveCount(1);
        await visitor.goto('/community');
        await expect(
          visitor.getByTestId(`community-notice-${first}`).getByTestId('notice-edited'),
        ).toHaveText(copy.postEdited);

        // --- the limit: two more pinned fill the area; the fourth is refused, nothing unpinned.
        const second = await noticeThroughApi(admin, `둘째 공지 ${tag}`);
        const third = await noticeThroughApi(admin, `셋째 공지 ${tag}`);
        const fourth = await noticeThroughApi(admin, `넷째 공지 ${tag}`);
        await dataOf(
          await admin.post(`${NOTICES}/${second}/pin`, {
            data: { expectedAccountId: await accountIdOf(admin) },
          }),
        );
        await dataOf(
          await admin.post(`${NOTICES}/${third}/pin`, {
            data: { expectedAccountId: await accountIdOf(admin) },
          }),
        );
        await page.goto('/admin/notices');
        await expect(page.getByTestId('admin-notices-pinned-count')).toHaveText(
          `${String(NOTICE_PIN_LIMIT)} / ${String(NOTICE_PIN_LIMIT)}`,
        );
        await adminRow(page, fourth).getByTestId('admin-notice-pin').click();
        await expect(page.getByText(copy.errNoticePinLimit)).toBeVisible();
        await expect(unpinnedList(page).getByTestId(`admin-notice-${fourth}`)).toBeVisible();
        await expect(pinnedList(page).getByTestId('admin-notice-title')).toHaveCount(
          NOTICE_PIN_LIMIT,
        );
        await expect(pinnedList(page).getByTestId(`admin-notice-${first}`)).toBeVisible();
        await expectError(
          await admin.post(`${NOTICES}/${fourth}/pin`, {
            data: { expectedAccountId: await accountIdOf(admin) },
          }),
          409,
          'NOTICE_PIN_LIMIT_REACHED',
        );
        // The area: the latest pinned first, the first still there.
        await visitor.goto('/community');
        await expect(
          visitor.getByTestId('community-notices').getByTestId('community-notice-title'),
        ).toHaveText([`셋째 공지 ${tag}`, `둘째 공지 ${tag}`, edited]);

        // --- 고정 해제: out of the area and out of the public, kept on the admin screen.
        await pinnedList(page)
          .getByTestId(`admin-notice-${first}`)
          .getByTestId('admin-notice-unpin')
          .click();
        await expect(page.getByText(copy.adminNoticeUnpinnedToast)).toBeVisible();
        await expect(unpinnedList(page).getByTestId(`admin-notice-${first}`)).toBeVisible();
        await expect(page.getByTestId('admin-notices-pinned-count')).toHaveText(
          `2 / ${String(NOTICE_PIN_LIMIT)}`,
        );
        await visitor.goto('/community');
        await expect(
          visitor.getByTestId('community-notices').getByTestId('community-notice-title'),
        ).toHaveText([`셋째 공지 ${tag}`, `둘째 공지 ${tag}`]);
        // Its page and image are missing now (owner decision 2026-10-21); its row has no 공지 보기.
        expect((await visitor.goto(`/community/notices/${first}`))?.status()).toBe(404);
        expect((await request.get(publicImage)).status()).toBe(404);
        await expect(adminRow(page, first).getByTestId('admin-notice-view')).toHaveCount(0);

        // A slot is free: the fourth pins now, on top; the first is pinned again from its screen.
        await adminRow(page, fourth).getByTestId('admin-notice-pin').click();
        await expect(pinnedList(page).getByTestId(`admin-notice-${fourth}`)).toBeVisible();
        await page.goto(`/admin/notices/${first}`);
        await expect(page.getByTestId('admin-notice-state')).toHaveText(
          copy.adminNoticeStateUnpinned,
        );
        await page.getByTestId('admin-notice-pin').click();
        await expect(page.getByText(copy.errNoticePinLimit)).toBeVisible();
        await dataOf(
          await admin.post(`${NOTICES}/${second}/unpin`, {
            data: { expectedAccountId: await accountIdOf(admin) },
          }),
        );
        await page.getByTestId('admin-notice-pin').click();
        await expect(page.getByTestId('admin-notice-state')).toHaveText(
          copy.adminNoticeStatePinned,
        );
        expect(noticeIdOf(page)).toBe(first);
        await visitor.goto('/community');
        await expect(
          visitor.getByTestId('community-notices').getByTestId('community-notice-title'),
        ).toHaveText([edited, `넷째 공지 ${tag}`, `셋째 공지 ${tag}`]);
        // Pinned again, public again: its page and its image.
        expect((await visitor.goto(`/community/notices/${first}`))?.status()).toBe(200);
        await expect(visitor.getByTestId('notice-title')).toHaveText(edited);
        await expect.poll(() => loaded(visitor.getByTestId('post-image'))).toBe(true);

        // --- the operation records and the earlier version on its screen (2026-10-21): who did
        // what and when, newest first — the refused pin and the save of the same content left
        // none — and the version the edit replaced, readable whole.
        await page.reload();
        const records = page.getByTestId('admin-notice-actions');
        await expect(records.getByTestId('admin-notice-action-type')).toHaveText([
          copy.adminNoticeActionPin,
          copy.adminNoticeActionUnpin,
          copy.adminNoticeActionUpdate,
          copy.adminNoticeActionPin,
          copy.adminNoticeActionCreate,
        ]);
        await expect(records.getByTestId('admin-notice-action-actor')).toHaveText(
          Array.from({ length: 5 }, () => nickname),
        );
        const versions = page.getByTestId('admin-notice-revisions');
        await expect(versions.getByTestId('admin-notice-revision-title')).toHaveText([title]);
        await expect(versions.getByTestId('admin-notice-revision-written')).toContainText(nickname);
        await expect(versions.getByTestId('admin-notice-revision-replaced')).toContainText(
          nickname,
        );
        // The edit's record and the version both open the version it replaced, read-only.
        const fromRecord = await records
          .getByTestId('admin-notice-action-revision')
          .getAttribute('href');
        await versions.getByTestId('admin-notice-revision-title').click();
        await expect(page).toHaveURL(fromRecord!);
        await expect(page.getByTestId('admin-notice-revision-heading')).toHaveText(title);
        const old = page.getByTestId('admin-notice-revision').getByTestId('post-body');
        await expect(old).toContainText(`안내 ${tag}`);
        await expect(old.getByTestId('post-image')).toHaveAttribute(
          'src',
          `/api/v1/admin/notices/${first}/images/${mediaId}`,
        );
        await expect.poll(() => loaded(old.getByTestId('post-image'))).toBe(true);
        await expect(page.getByTestId('post-form')).toHaveCount(0);
        await page.getByTestId('admin-notice-revision-back').click();
        await expect(page).toHaveURL(`/admin/notices/${first}`);
      } finally {
        await visitorContext.close();
        await phoneContext.close();
        await noScriptContext.close();
        await unpinAll(admin);
      }
    });
  });

  test('관리자가 아닌 계정은 공지 화면과 API에 닿지 못하고, 고정하지 않은 공지는 주소로도 이미지로도 읽히지 않는다', async ({
    admin,
    page,
    request,
  }) => {
    const tag = freshTag();
    const { id, mediaId } = await noticeWithImageThroughApi(admin, `고정하지 않은 공지 ${tag}`);

    // Signed out: the admin gate sends the visitor to sign in, and the API asks for a session.
    await page.goto('/admin/notices');
    await page.waitForURL(/\/login\?/);
    expect(new URL(page.url()).searchParams.get('next')).toBe('/admin/notices');
    await expectError(await request.post(NOTICES, { data: {} }), 401, 'UNAUTHENTICATED');

    // A notice no one pinned is not public (owner decision 2026-10-21): its page, its API and its
    // image answer as an unknown notice's do. The admin screens still read it, image and all.
    expect((await page.goto(`/community/notices/${id}`))?.status()).toBe(404);
    await expectError(await request.get(`/api/v1/notices/${id}`), 404, 'NOT_FOUND');
    expect((await request.get(`/api/v1/media/${mediaId}`)).status()).toBe(404);
    expect((await admin.get(`${NOTICES}/${id}/images/${mediaId}`)).status()).toBe(200);
    const missing = await page.goto('/community/notices/00000000-0000-4000-8000-000000000000');
    expect(missing?.status()).toBe(404);
    expect((await page.goto('/community/notices/not-a-notice'))?.status()).toBe(404);

    // A member: the admin layout sends it home, and the API refuses every notice read and write.
    await signUp(page, freshEmail());
    await page.goto('/admin/notices');
    await expect(page).toHaveURL('/');
    await expect(page.getByTestId('admin-notices')).toHaveCount(0);
    await page.goto('/admin/notices/new');
    await expect(page).toHaveURL('/');
    await page.goto(`/admin/notices/${id}/revisions/1`);
    await expect(page).toHaveURL('/');
    await expectError(await page.request.get(`${NOTICES}?state=pinned`), 403, 'FORBIDDEN');
    for (const path of ['actions', 'revisions', 'revisions/1', `images/${mediaId}`]) {
      await expectError(await page.request.get(`${NOTICES}/${id}/${path}`), 403, 'FORBIDDEN');
    }
    await expectError(
      await page.request.post(NOTICES, {
        data: { title: '회원의 공지', body: { type: 'doc', content: [] } },
      }),
      403,
      'FORBIDDEN',
    );
    await expectError(
      await page.request.put(`${NOTICES}/${id}`, {
        data: {
          title: '회원이 고친 공지',
          body: { type: 'doc', content: [] },
          expectedEditedAt: null,
        },
      }),
      403,
      'FORBIDDEN',
    );
    await expectError(await page.request.post(`${NOTICES}/${id}/pin`), 403, 'FORBIDDEN');
    await expectError(await page.request.post(`${NOTICES}/${id}/unpin`), 403, 'FORBIDDEN');
    // Nothing changed: still unpinned and as written.
    const after = await dataOf<{ title: string; pinnedAt: string | null }>(
      await admin.get(`${NOTICES}/${id}`),
    );
    expect(after).toMatchObject({ title: `고정하지 않은 공지 ${tag}`, pinnedAt: null });
  });

  test('다른 운영자가 먼저 고친 공지의 저장은 막히고 쓰던 내용은 남으며, 최신 내용을 불러와 다시 저장한다', async ({
    admin,
    // Saves first, while this screen holds an older version.
    otherAdmin,
    page,
  }) => {
    // Owner decisions 2026-10-21: «동시 수정 → 연 뒤 다른 운영자가 고쳤으면 저장을 막고 … 쓰던 내용은
    // 화면에 남김», in a neutral sentence whoever saved first (the second answers). Never pinned: the
    // pinned set is not touched.
    const tag = freshTag();
    // One question, and one only: the header link pressed with the refusal on screen — a refused
    // save moves nothing, so what was typed is still to lose. 최신 내용 불러오기 opens the form again
    // in place and asks nothing (ADR-0077 decision 8-20). Every question is recorded, and
    // dismissed — the page stays.
    const asked: string[] = [];
    page.on('dialog', (dialog) => {
      asked.push(`${dialog.type()}: ${dialog.message()}`);
      void dialog.dismiss();
    });
    const id = await noticeThroughApi(admin, `동시 수정 공지 ${tag}`);
    const mine = (await meOf(admin)).profile.nickname;
    const theirs = (await meOf(otherAdmin)).profile.nickname;

    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto(`/admin/notices/${id}`);
    const titleInput = page.getByTestId('post-title-input');
    await expect(titleInput).toHaveValue(`동시 수정 공지 ${tag}`);
    await expect(page.getByTestId('admin-notice-revisions-empty')).toHaveText(
      copy.adminNoticeRevisionsEmpty,
    );
    // Not pinned: no public page to open from here.
    await expect(page.getByTestId('admin-notice-view')).toHaveCount(0);
    const typed = `내가 고친 제목 ${tag}`;
    await titleInput.fill(typed);

    // Meanwhile the other admin saves, from the version this screen opened — a body with a
    // heading, which its earlier version's screen draws under the version's title.
    const theirTitle = `다른 운영자가 고친 제목 ${tag}`;
    const theirHeading = `다른 운영자의 소제목 ${tag}`;
    await dataOf(
      await otherAdmin.put(`${NOTICES}/${id}`, {
        data: {
          expectedAccountId: await accountIdOf(otherAdmin),
          title: theirTitle,
          body: {
            type: 'doc',
            content: [
              {
                type: 'heading',
                attrs: { level: 1 },
                content: [{ type: 'text', text: theirHeading }],
              },
              { type: 'paragraph', content: [{ type: 'text', text: '다른 본문' }] },
            ],
          },
          expectedEditedAt: null,
        },
      }),
    );

    // This save is refused in the owner's neutral sentence, naming nobody; what was typed stays.
    await page.getByTestId('post-submit').click();
    const refusal = page.getByTestId('post-form-error');
    await expect(refusal).toContainText(copy.errNoticeEditConflict);
    await expect(refusal).toContainText(copy.adminNoticeEditConflictHint);
    await expect(refusal).not.toContainText(theirs);
    await expect(titleInput).toHaveValue(typed);
    // Left with the refusal on screen, the form asks first: the refused save did not make what was
    // typed the form's start. Dismissed, the screen, the title and the refusal all stay.
    const question = `confirm: ${copy.postLeaveConfirm}`;
    await page.getByRole('heading', { level: 1, name: copy.appName }).getByRole('link').click();
    await expect.poll(() => asked).toEqual([question]);
    await expect(page).toHaveURL(`/admin/notices/${id}`);
    await expect(titleInput).toHaveValue(typed);
    await expect(refusal).toContainText(copy.errNoticeEditConflict);
    // The screen read the notice again: the other admin's edit is in its records, and the state
    // card says '수정됨' — the screen's notice is the other admin's version now.
    const records = page.getByTestId('admin-notice-actions');
    await expect(records.getByTestId('admin-notice-action-type')).toHaveText([
      copy.adminNoticeActionUpdate,
      copy.adminNoticeActionCreate,
    ]);
    await expect(records.getByTestId('admin-notice-action-actor')).toHaveText([theirs, mine]);
    await expect(page.getByTestId('admin-notice-pin-card')).toContainText(copy.postEdited);
    // Saved again without 최신 내용 불러오기, it is refused again: the form still saves against the
    // version it opened, not the one the screen read since — or this would write over the other
    // admin's edit with a draft never made from it.
    await page.getByTestId('post-submit').click();
    await expect(refusal).toContainText(copy.errNoticeEditConflict);
    await expect(titleInput).toHaveValue(typed);
    expect((await dataOf<{ title: string }>(await admin.get(`${NOTICES}/${id}`))).title).toBe(
      theirTitle,
    );
    // The API refuses it the same way, with the version the notice is at now.
    await expectError(
      await admin.put(`${NOTICES}/${id}`, {
        data: {
          expectedAccountId: await accountIdOf(admin),
          title: typed,
          body: {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }],
          },
          expectedEditedAt: null,
        },
      }),
      409,
      'NOTICE_EDIT_CONFLICT',
    );

    // 최신 내용 불러오기 that cannot read the notice says so once, in a toast, and leaves the form
    // as it was — the draft and the refusal. The screen's own refresh warning is the other notice
    // on screen, and the toast does not repeat it.
    const noticeRead = (url: URL) => url.pathname === `/api/v1/admin/notices/${id}`;
    await page.route(noticeRead, (route) =>
      route.request().method() === 'GET' ? route.fulfill(SERVER_ERROR) : route.fallback(),
    );
    await page.getByTestId('admin-notice-reload').click();
    await expect(page.getByText(copy.errUnknown)).toHaveCount(1);
    await expect(page.getByText(copy.adminNoticeRefreshFailed)).toHaveCount(1);
    await expect(titleInput).toHaveValue(typed);
    await expect(refusal).toContainText(copy.errNoticeEditConflict);
    await page.unroute(noticeRead);

    // 최신 내용 불러오기: the form opens again on the other admin's version, the focus on its
    // title (the press's button went with the old form), and saves from it.
    await page.getByTestId('admin-notice-reload').click();
    await expect(titleInput).toHaveValue(theirTitle);
    await expect(titleInput).toBeFocused();
    await expect(page.getByTestId('post-form-error')).toHaveCount(0);
    // Dropping what was typed for the latest version asked nothing: the hint said so beforehand.
    expect(asked).toEqual([question]);
    await titleInput.fill(typed);
    await page.getByTestId('post-submit').click();
    await expect(page.getByText(copy.adminNoticeSaved)).toBeVisible();
    // Two earlier versions now, the newest first: the other admin's and the first.
    const versions = page.getByTestId('admin-notice-revisions');
    await expect(versions.getByTestId('admin-notice-revision-title')).toHaveText([
      theirTitle,
      `동시 수정 공지 ${tag}`,
    ]);
    expect((await dataOf<{ title: string }>(await admin.get(`${NOTICES}/${id}`))).title).toBe(
      typed,
    );

    // Saved again from the same form, it goes through: the form now holds the version its last
    // save made, not the one it opened on.
    const typedAgain = `${typed} 다시`;
    await titleInput.fill(typedAgain);
    await page.getByTestId('post-submit').click();
    await expect
      .poll(
        async () => (await dataOf<{ title: string }>(await admin.get(`${NOTICES}/${id}`))).title,
      )
      .toBe(typedAgain);
    await expect(page.getByTestId('post-form-error')).toHaveCount(0);
    await expect(versions.getByTestId('admin-notice-revision-title')).toHaveText([
      typed,
      theirTitle,
      `동시 수정 공지 ${tag}`,
    ]);
    // Each edit's record names its version by the record's time as well, for a list of links.
    const editRows = records
      .locator('[data-testid^="admin-notice-action-"]')
      .filter({ has: page.getByTestId('admin-notice-action-revision') });
    await expect(editRows).toHaveCount(3);
    for (const row of await editRows.all()) {
      const time = await row.getByTestId('admin-notice-action-time').textContent();
      await expect(row.getByTestId('admin-notice-action-revision')).toHaveAccessibleName(
        `${time ?? ''} ${copy.adminNoticeActionRevision}`,
      );
    }

    // The other admin's version, on its own screen: its heading sits under the version's title
    // (an h3 under the admin layout's h2), not beside it.
    await versions.getByTestId('admin-notice-revision-title').nth(1).click();
    const version = page.getByTestId('admin-notice-revision');
    await expect(page.getByTestId('admin-notice-revision-heading')).toHaveText(theirTitle);
    await expect(version.getByRole('heading', { level: 3 })).toHaveText([theirTitle]);
    await expect(version.getByRole('heading', { level: 4 })).toHaveText([theirHeading]);
    // Left after its last save, the form had nothing to lose: no question on the way.
    expect(asked).toEqual([question]);
  });

  test('다른 운영자가 저장한 뒤 다시 연 수정 화면은 그 판으로 열리고, 저장은 막히지 않는다', async ({
    admin,
    // Saves while this screen is closed.
    otherAdmin,
    page,
  }) => {
    // The owner's rule blocks a save made after the screen opened (2026-10-21 7, «연 뒤»). The
    // screen keeps the notice it read when it is left; opened again — through the list, in the
    // same browser, before that copy is 30 s old — it must not open the form on that copy, older
    // than the other admin's save, and then refuse the first save. Never pinned.
    const tag = freshTag();
    const first = `다시 연 공지 ${tag}`;
    const id = await noticeThroughApi(admin, first);

    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto(`/admin/notices/${id}`);
    const titleInput = page.getByTestId('post-title-input');
    await expect(titleInput).toHaveValue(first);
    await page.getByTestId('admin-notice-back').click();
    await expect(page).toHaveURL('/admin/notices');

    // The other admin saves while this screen is closed.
    const theirTitle = `다른 운영자가 고친 제목 ${tag}`;
    await dataOf(
      await otherAdmin.put(`${NOTICES}/${id}`, {
        data: {
          expectedAccountId: await accountIdOf(otherAdmin),
          title: theirTitle,
          body: {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: '다른 본문' }] }],
          },
          expectedEditedAt: null,
        },
      }),
    );

    // Opened again from the list (no page load): the form is the other admin's version.
    await adminRow(page, id).getByTestId('admin-notice-title').click();
    await expect(page).toHaveURL(`/admin/notices/${id}`);
    await expect(titleInput).toHaveValue(theirTitle);
    await expect(page.getByTestId('admin-notice-pin-card')).toContainText(copy.postEdited);
    // And saves from it, refused by no one.
    const mine = `다시 연 화면에서 고친 제목 ${tag}`;
    await titleInput.fill(mine);
    await page.getByTestId('post-submit').click();
    await expect(page.getByText(copy.adminNoticeSaved)).toBeVisible();
    await expect(page.getByTestId('post-form-error')).toHaveCount(0);
    expect((await dataOf<{ title: string }>(await admin.get(`${NOTICES}/${id}`))).title).toBe(mine);
  });

  test('쓰던 공지를 두고 머리의 링크로 떠나면 먼저 묻고, 탭에 남기지 않으며, 저장한 뒤에는 묻지 않는다', async ({
    admin,
    page,
  }) => {
    // Owner decision 2026-10-21 8: «공지 쓰기·수정 화면 → 떠날 때 묻기만» — the posts' question (#46,
    // '쓰던 내용이 사라집니다. 나갈까요?'); a link's leave keeps nothing in the tab, as a post's does
    // (only the onboarding gate's move keeps it — 2026-10-21 (3차), the next tests). Never pinned: the
    // pinned set is not touched.
    const tag = freshTag();
    // Every dialog is recorded and answered from `answers` — dismissed when none was expected, which
    // keeps the page where it is and fails the address the step expects.
    const asked: string[] = [];
    const answers: boolean[] = [];
    page.on('dialog', (dialog) => {
      asked.push(`${dialog.type()}: ${dialog.message()}`);
      void (answers.shift() === true ? dialog.accept() : dialog.dismiss());
    });
    const question = `confirm: ${copy.postLeaveConfirm}`;
    // The wordmark in the header, a Next.js link on every screen and both widths.
    const home = page.getByRole('heading', { level: 1, name: copy.appName }).getByRole('link');
    const titleInput = page.getByTestId('post-title-input');
    const editor = page.getByTestId('post-editor-content');
    await signIn(page, adminAccount.email, adminAccount.password);

    // --- 공지 쓰기 with a title typed: the header link asks; refused, the screen and title stay.
    await page.goto('/admin/notices/new');
    const leaving = `떠나기 전 공지 ${tag}`;
    await titleInput.fill(leaving);
    answers.push(false);
    await home.click();
    await expect.poll(() => asked).toEqual([question]);
    await expect(page).toHaveURL('/admin/notices/new');
    await expect(titleInput).toHaveValue(leaving);
    // Allowed, it leaves, and keeps nothing: the screen opens empty again, nothing taken back.
    answers.push(true);
    await home.click();
    await expect(page).toHaveURL('/');
    expect(await draftsInTab(page)).toEqual([]);
    await page.goto('/admin/notices/new');
    await expect(editor).toBeVisible();
    await expect(titleInput).toHaveValue('');
    await expect(page.getByTestId('post-draft-restored')).toHaveCount(0);
    // Sent, it moves to the list without asking: the form holds still from the send on.
    const written = `떠나기 시험 공지 ${tag}`;
    await titleInput.fill(written);
    await editor.click();
    await page.keyboard.type('쓴 본문');
    await page.getByTestId('post-submit').click();
    await expect(page).toHaveURL('/admin/notices');
    expect(asked).toEqual([question, question]);

    // --- its edit screen, untouched — into the body and out: nothing to lose, nothing asked.
    await unpinnedList(page).getByRole('link', { name: written, exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/notices\/[0-9a-f-]{36}$/);
    const id = noticeIdOf(page);
    const edit = `/admin/notices/${id}`;
    await expect(titleInput).toHaveValue(written);
    await editor.click();
    await home.click();
    await expect(page).toHaveURL('/');
    expect(asked).toHaveLength(2);

    // --- the title and the body changed: asks; refused, what was typed stays.
    await page.goto(edit);
    await expect(titleInput).toHaveValue(written);
    const edited = `고친 떠나기 시험 공지 ${tag}`;
    await titleInput.fill(edited);
    await editor.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' 더한 본문');
    answers.push(false);
    await home.click();
    await expect.poll(() => asked).toEqual([question, question, question]);
    await expect(page).toHaveURL(edit);
    await expect(titleInput).toHaveValue(edited);
    await expect(editor).toContainText('더한 본문');

    // --- saved: the screen stays on the form, and what it holds is the notice now — leaving asks
    // nothing until something changes again.
    await page.getByTestId('post-submit').click();
    await expect(page.getByText(copy.adminNoticeSaved)).toBeVisible();
    const saved = await dataOf<{ title: string; body: unknown; editedAt: string | null }>(
      await admin.get(`${NOTICES}/${id}`),
    );
    expect(saved.title).toBe(edited);
    expect(JSON.stringify(saved.body)).toContain('더한 본문');
    // Changed again after the save, it asks again; refused, the change stays.
    await titleInput.fill(`${edited} 또`);
    answers.push(false);
    await home.click();
    await expect.poll(() => asked).toHaveLength(4);
    await expect(page).toHaveURL(edit);
    await expect(titleInput).toHaveValue(`${edited} 또`);
    // The notice saved meanwhile from elsewhere — the same admin, as from another tab — this save
    // is refused, and a refusal after a save that landed moves nothing either: leaving still asks.
    await dataOf(
      await admin.put(`${NOTICES}/${id}`, {
        data: {
          expectedAccountId: await accountIdOf(admin),
          title: `${edited} 다른 탭`,
          body: {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: '다른 탭의 본문' }] }],
          },
          expectedEditedAt: saved.editedAt,
        },
      }),
    );
    await page.getByTestId('post-submit').click();
    await expect(page.getByTestId('post-form-error')).toContainText(copy.errNoticeEditConflict);
    answers.push(false);
    await home.click();
    await expect.poll(() => asked).toHaveLength(5);
    await expect(page).toHaveURL(edit);
    await expect(titleInput).toHaveValue(`${edited} 또`);
    // Back to what this form saved — the title, and the body its save took — there is nothing of
    // its own to lose.
    await titleInput.fill(edited);
    await home.click();
    await expect(page).toHaveURL('/');
    expect(asked).toEqual([question, question, question, question, question]);
  });

  test('쓰던 공지에서 온보딩 게이트가 남은 단계로 보내면 묻지 않고 이 탭에 두었다가, 단계를 마치고 돌아오면 되살리고, 되살린 내용 버리기는 먼저 묻는다', async ({
    page,
  }) => {
    // 오너 결정 2026-10-21 (3차) (ADR-0077 decision 8-20): /admin is gated like every screen
    // (lib/onboarding.ts), and the gate's move keeps a notice's draft in this tab for an hour, as a
    // post's (posts.spec.ts): the screen opened again after the step takes it back, says so, and
    // offers to discard it, asked first. A link's leave still only asks (the test before). Here
    // the re-consent turns up as a send refused with ONBOARDING_REQUIRED, which reads `['me']`
    // again; it is this browser's `GET /me` alone. Never pinned.
    const tag = freshTag();
    const asked: string[] = [];
    const answers: boolean[] = [];
    page.on('dialog', (dialog) => {
      asked.push(`${dialog.type()}: ${dialog.message()}`);
      void (answers.shift() === true ? dialog.accept() : dialog.dismiss());
    });
    const question = `confirm: ${copy.postLeaveConfirm}`;
    const home = page.getByRole('heading', { level: 1, name: copy.appName }).getByRole('link');
    const titleInput = page.getByTestId('post-title-input');
    const editor = page.getByTestId('post-editor-content');
    const restored = page.getByTestId('post-draft-restored');
    await signIn(page, adminAccount.email, adminAccount.password);
    // The draft is kept under the screen's item for the admin who typed it (ADR-0092 답 2).
    const kept = `buddha.postDraft:notice-new@${(await meOf(page.request)).id}`;
    const reconsent = await asReconsent(page);
    const write = '/admin/notices/new';
    const step = `/onboarding?next=${encodeURIComponent(write)}`;
    const isCreate = (url: URL) => url.pathname === NOTICES;
    const refuseCreate = async (route: Route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      reconsent.on = true;
      await route.fulfill(ONBOARDING_REFUSAL);
    };

    // --- 공지 쓰기, a title and a formatted body typed: the send is refused for the onboarding.
    await page.route(isCreate, refuseCreate);
    await page.goto(write);
    const title = `되살릴 공지 ${tag}`;
    await titleInput.fill(title);
    await editor.click();
    await page.getByTestId('post-editor-bold').click();
    await page.keyboard.type('굵은 안내');
    await page.getByTestId('post-editor-bold').click();
    await page.keyboard.type(' 이어 쓴 안내');
    await page.getByTestId('post-submit').click();
    // The gate takes the admin to the step and asks nothing: the draft is kept in this tab.
    await expect(page).toHaveURL(step);
    await expect(page.getByTestId('consent-step')).toBeVisible();
    expect(asked).toEqual([]);
    expect(await draftsInTab(page)).toEqual([kept]);

    // --- the step done: back on the write screen, the draft taken back and said so.
    await agreeAgain(page);
    await expect(page).toHaveURL(write);
    await expect(restored).toContainText(copy.postDraftRestored);
    await expect(restored).toBeFocused();
    await expect(titleInput).toHaveValue(title);
    await expect(editor.locator('strong')).toHaveText('굵은 안내');
    await expect(editor).toContainText('이어 쓴 안내');
    // Taken back, it is the form's again — gone from the storage, and guarded like any draft.
    await expect.poll(() => draftsInTab(page)).toEqual([]);
    answers.push(false);
    await home.click();
    await expect.poll(() => asked).toEqual([question]);
    await expect(page).toHaveURL(write);

    // --- sent: the notice holds it, and nothing is kept.
    await page.unroute(isCreate);
    await page.getByTestId('post-submit').click();
    await expect(page).toHaveURL('/admin/notices');
    await unpinnedList(page).getByRole('link', { name: title, exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/notices\/[0-9a-f-]{36}$/);
    await expect(editor.locator('strong')).toHaveText('굵은 안내');
    expect(await draftsInTab(page)).toEqual([]);
    expect(asked).toEqual([question]);

    // --- again, and the draft taken back discarded: the discard asks first, and dismissed keeps
    // it; discarded, the screen is empty again, said in a toast, the focus on the title — nothing
    // to lose, so leaving asks nothing.
    await page.route(isCreate, refuseCreate);
    await page.goto(write);
    const dropped = `버릴 공지 ${tag}`;
    await titleInput.fill(dropped);
    await editor.click();
    await page.keyboard.type('버릴 안내');
    await page.getByTestId('post-submit').click();
    await expect(page).toHaveURL(step);
    expect(await draftsInTab(page)).toEqual([kept]);
    // This time the step is done where it brings nobody back (the re-consent answered elsewhere),
    // and the write screen is loaded afresh in this tab: `GET /me` is not in the page, and the form
    // waits for it — made before it, it would skip the draft and leave it in the tab.
    reconsent.on = false;
    await page.goto(write);
    await expect(restored).toBeVisible();
    await expect(titleInput).toHaveValue(dropped);
    await expect.poll(() => draftsInTab(page)).toEqual([]);
    const discard = page.getByTestId('post-draft-discard');
    const dialog = page.getByTestId('post-draft-discard-dialog');
    await discard.click();
    await expect(dialog).toBeVisible();
    await expect(page.getByRole('alertdialog')).toHaveAccessibleDescription(
      copy.postDraftDiscardQuestion,
    );
    await page.getByTestId('post-draft-discard-cancel').click();
    await expect(dialog).toHaveCount(0);
    await expect(restored).toBeVisible();
    await expect(titleInput).toHaveValue(dropped);
    await discard.click();
    await page.getByTestId('post-draft-discard-confirm').click();
    await expect(page.getByText(copy.postDraftDiscarded)).toBeVisible();
    await expect(restored).toHaveCount(0);
    await expect(titleInput).toHaveValue('');
    await expect(titleInput).toBeFocused();
    await expect(editor).not.toContainText('버릴 안내');
    expect(await draftsInTab(page)).toEqual([]);
    await home.click();
    await expect(page).toHaveURL('/');
    expect(asked).toEqual([question]);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test('수정 화면의 쓰던 공지도 게이트를 지나 되살려 연 판으로 저장하고, 저장한 뒤 고친 것도 저장 없이 게이트가 옮길 때 다시 두며, 그사이 다른 운영자가 저장했으면 되살린 공지는 다시 둘 때도 그 판이고 그 저장은 막힌다', async ({
    admin,
    // Saves the notice while the draft waits behind the onboarding gate.
    otherAdmin,
    page,
  }) => {
    // 오너 결정 2026-10-21 (3차) (ADR-0077 decision 8-20) on the edit screen, which stays on the form after
    // a save: a draft taken back is the form's until a save of it lands — then the restore notice
    // goes and leaving asks nothing — and what is changed after a save is kept again, however the
    // gate moves (an upload refused here, no save). An edit's draft keeps the version it was typed
    // on — kept again before it is saved, too — and its save sends that version, not the one the
    // screen opened on after the step: a save made meanwhile — another admin's here — refuses it,
    // as owner decision 2026-10-21 7 refuses any save opened before another (decision 8-19). Never
    // pinned; the re-consent is this browser's `GET /me` alone. Nothing here asks.
    const tag = freshTag();
    const asked: string[] = [];
    page.on('dialog', (dialog) => {
      asked.push(`${dialog.type()}: ${dialog.message()}`);
      void dialog.dismiss();
    });
    const home = page.getByRole('heading', { level: 1, name: copy.appName }).getByRole('link');
    const titleInput = page.getByTestId('post-title-input');
    const editor = page.getByTestId('post-editor-content');
    const restored = page.getByTestId('post-draft-restored');
    await signIn(page, adminAccount.email, adminAccount.password);
    const reconsent = await asReconsent(page);
    const original = `게이트 앞의 공지 ${tag}`;
    const id = await noticeThroughApi(admin, original);
    const edit = `/admin/notices/${id}`;
    const step = `/onboarding?next=${encodeURIComponent(edit)}`;
    const key = `buddha.postDraft:notice-edit:${id}@${(await meOf(page.request)).id}`;
    const isUpdate = (url: URL) => url.pathname === `${NOTICES}/${id}`;
    const refuseUpdate = async (route: Route) => {
      if (route.request().method() !== 'PUT') return route.fallback();
      reconsent.on = true;
      await route.fulfill(ONBOARDING_REFUSAL);
    };

    // --- an edit under way, its save refused for the onboarding: kept with the version the screen
    // was opened from (the notice never edited — null).
    await page.route(isUpdate, refuseUpdate);
    await page.goto(edit);
    await expect(titleInput).toHaveValue(original);
    const typed = `되살릴 제목 ${tag}`;
    await titleInput.fill(typed);
    await editor.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' 되살릴 본문');
    await page.getByTestId('post-submit').click();
    await expect(page).toHaveURL(step);
    await expect(page.getByTestId('consent-step')).toBeVisible();
    expect(asked).toEqual([]);
    expect(await draftsInTab(page)).toEqual([key]);
    expect(await keptDraft(page, key)).toMatchObject({ title: typed, opened: null });

    // --- back once agreed: taken back and saved — the notice holds it, the restore notice goes, and
    // the screen, which stays on the form, has nothing of its own to lose.
    await page.unroute(isUpdate);
    await agreeAgain(page);
    await expect(page).toHaveURL(edit);
    await expect(restored).toBeVisible();
    await expect(titleInput).toHaveValue(typed);
    await expect(editor).toContainText('되살릴 본문');
    await expect.poll(() => draftsInTab(page)).toEqual([]);
    await page.getByTestId('post-submit').click();
    await expect(page.getByText(copy.adminNoticeSaved)).toBeVisible();
    await expect(restored).toHaveCount(0);
    const saved = await dataOf<{ title: string; body: unknown; editedAt: string | null }>(
      await admin.get(`${NOTICES}/${id}`),
    );
    expect(saved.title).toBe(typed);
    expect(JSON.stringify(saved.body)).toContain('되살릴 본문');
    expect(saved.editedAt).not.toBeNull();

    // --- changed after that save, on the same form, and taken to the step again with no save of
    // it — the form still shows the save landed: an image picked, its upload refused for the
    // onboarding (the editor reads `GET /me` again, and the gate follows). Kept again, with the
    // version the save moved the form to.
    const again = `다시 고친 제목 ${tag}`;
    await titleInput.fill(again);
    const isUpload = '**/api/v1/media/images**';
    await page.route(isUpload, async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      reconsent.on = true;
      await route.fulfill(ONBOARDING_REFUSAL);
    });
    await page
      .getByTestId('post-editor-file')
      .setInputFiles({ name: 'notice.png', mimeType: 'image/png', buffer: PNG });
    await expect(page).toHaveURL(step);
    expect(asked).toEqual([]);
    expect(await keptDraft(page, key)).toMatchObject({ title: again, opened: saved.editedAt });
    await page.unroute(isUpload);

    // --- meanwhile another admin saves the notice. Back once agreed, the screen opens on that
    // version but the draft taken back is still on its own: taken to the step again before it is
    // saved, it is kept with that version — not the other admin's — and saved against it once
    // back: refused, whoever saved first, and what was typed stays; 최신 내용 불러오기 opens the
    // other admin's version, and nothing taken back is left — in the form or the tab.
    const theirs = `다른 관리자의 제목 ${tag}`;
    const theirSave = await dataOf<{ notice: { editedAt: string | null } }>(
      await otherAdmin.put(`${NOTICES}/${id}`, {
        data: {
          expectedAccountId: await accountIdOf(otherAdmin),
          title: theirs,
          body: {
            type: 'doc',
            content: [
              { type: 'paragraph', content: [{ type: 'text', text: '다른 관리자의 본문' }] },
            ],
          },
          expectedEditedAt: saved.editedAt,
        },
      }),
    );
    expect(theirSave.notice.editedAt).not.toBe(saved.editedAt);
    await agreeAgain(page);
    await expect(page).toHaveURL(edit);
    await expect(restored).toBeVisible();
    await expect(titleInput).toHaveValue(again);
    await page.route(isUpdate, refuseUpdate);
    await page.getByTestId('post-submit').click();
    await expect(page).toHaveURL(step);
    expect(asked).toEqual([]);
    const keptAgain = await keptDraft(page, key);
    expect(keptAgain).toMatchObject({ title: again, opened: saved.editedAt });
    expect(keptAgain?.opened).not.toBe(theirSave.notice.editedAt);
    await page.unroute(isUpdate);
    // The step done where it brings nobody back this time, and the edit screen loaded afresh in
    // this tab, its `GET /me` answering only after the notice's read: the form waits for the
    // admin rather than being drawn without one — it would skip the draft — and takes it back.
    reconsent.on = false;
    const noticeRead = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `${NOTICES}/${id}` &&
        response.request().method() === 'GET',
    );
    const meAfterNotice = async (route: Route) => {
      if (route.request().method() === 'GET') await noticeRead;
      await route.fallback();
    };
    await page.route('**/api/v1/me', meAfterNotice);
    await page.goto(edit);
    await expect(restored).toBeVisible();
    await expect(titleInput).toHaveValue(again);
    await page.unroute('**/api/v1/me', meAfterNotice);
    await page.getByTestId('post-submit').click();
    await expect(page.getByTestId('post-form-error')).toContainText(copy.errNoticeEditConflict);
    await expect(titleInput).toHaveValue(again);
    await expect(restored).toBeVisible();
    expect((await dataOf<{ title: string }>(await admin.get(`${NOTICES}/${id}`))).title).toBe(
      theirs,
    );
    await page.getByTestId('admin-notice-reload').click();
    await expect(titleInput).toHaveValue(theirs);
    await expect(editor).toContainText('다른 관리자의 본문');
    await expect(restored).toHaveCount(0);
    await expect(page.getByTestId('post-form-error')).toHaveCount(0);
    expect(await draftsInTab(page)).toEqual([]);
    await home.click();
    await expect(page).toHaveURL('/');
    expect(asked).toEqual([]);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test('최신 내용을 불러오는 동안 잠긴 수정 양식에도 올라온 이미지는 들어가고 기다리던 파일도 올라가며, 불러오지 못하면 그 이미지와 함께 남는다', async ({
    admin,
    // Saves first, so that this save is refused.
    otherAdmin,
    page,
  }) => {
    // The edit form locks its editor while 최신 내용 불러오기 reads the notice (`reloading`, passed
    // as `pending`): a lock of the moment, not a form held read-only. The editor knows a held form
    // by the `readOnly` the form passes (ADR-0073 9-52·9-53), which a notice's form never does — a
    // notice is not deleted — so an upload landing during the read goes in as it would, and the
    // file waiting its turn is sent. The read is held
    // until both are in, then fails: the form stays, with them.
    const tag = freshTag();
    const id = await noticeThroughApi(admin, `불러오는 사이 올린 공지 ${tag}`);
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto(`/admin/notices/${id}`);
    const titleInput = page.getByTestId('post-title-input');
    const editor = page.getByTestId('post-editor-content');
    await expect(titleInput).toHaveValue(`불러오는 사이 올린 공지 ${tag}`);
    await expect(editor).toContainText(`불러오는 사이 올린 공지 ${tag} 본문`);
    // Another admin saves meanwhile: this save is refused, 최신 내용 불러오기 beside the refusal.
    await dataOf(
      await otherAdmin.put(`${NOTICES}/${id}`, {
        data: {
          expectedAccountId: await accountIdOf(otherAdmin),
          title: `다른 운영자가 고친 제목 ${tag}`,
          body: {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: '다른 본문' }] }],
          },
          expectedEditedAt: null,
        },
      }),
    );
    const typed = `내가 고친 제목 ${tag}`;
    await titleInput.fill(typed);
    await page.getByTestId('post-submit').click();
    await expect(page.getByTestId('post-form-error')).toContainText(copy.errNoticeEditConflict);
    // The screen's own read after the refusal is done (the state card says '수정됨').
    await expect(page.getByTestId('admin-notice-pin-card')).toContainText(copy.postEdited);

    // Two images picked at the end of the body: the first goes up and is held; the second waits.
    const held: Route[] = [];
    let uploads = 0;
    await page.route('**/api/v1/media/images**', (route) => {
      uploads += 1;
      held.push(route);
    });
    await editor.click();
    await page.keyboard.press('End');
    await page.getByTestId('post-editor-file').setInputFiles(
      [1, 2].map((n) => ({
        name: `notice-${String(n)}.png`,
        mimeType: 'image/png',
        buffer: PNG,
      })),
    );
    await expect.poll(() => held.length).toBe(1);
    await expect(page.getByTestId('post-editor-uploading')).toBeVisible();

    // 최신 내용 불러오기, its read held: the form is locked while it reads.
    const noticeRead = (url: URL) => url.pathname === `/api/v1/admin/notices/${id}`;
    const reads: Route[] = [];
    let failing = false;
    await page.route(noticeRead, (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      if (failing) return route.fulfill(SERVER_ERROR);
      reads.push(route);
    });
    await page.getByTestId('admin-notice-reload').click();
    await expect.poll(() => reads.length).toBe(1);
    await expect(editor).toHaveAttribute('contenteditable', 'false');

    // The upload lands during the lock: its image goes in, and the next file is sent and goes in.
    await held.shift()!.continue();
    await expect(editor.locator('img')).toHaveCount(1);
    await expect.poll(() => held.length).toBe(1);
    await held.shift()!.continue();
    await expect(editor.locator('img')).toHaveCount(2);
    await expect(page.getByTestId('post-editor-uploading')).toHaveCount(0);
    expect(uploads).toBe(2);
    await expect(editor).toHaveAttribute('contenteditable', 'false');

    // The read fails: said once, the form kept — the title typed, the refusal, both images — and
    // unlocked.
    failing = true;
    await reads.shift()!.fulfill(SERVER_ERROR);
    await expect(page.getByText(copy.errUnknown)).toHaveCount(1);
    await expect(editor).toHaveAttribute('contenteditable', 'true');
    await expect(titleInput).toHaveValue(typed);
    await expect(page.getByTestId('post-form-error')).toContainText(copy.errNoticeEditConflict);
    await expect(editor.locator('img')).toHaveCount(2);
    await expect(editor).toContainText(`불러오는 사이 올린 공지 ${tag} 본문`);
    await expect(page.getByTestId('post-body-images')).toContainText('2 / 10');
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
});
