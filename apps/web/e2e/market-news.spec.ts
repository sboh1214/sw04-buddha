import type { APIRequestContext, APIResponse, Browser, Locator, Page } from '@playwright/test';
import type { AdminMarketNewsItem } from '@buddha/shared';
import { copy } from '../src/copy';
import { formatKst } from '../src/lib/datetime';
import { expectNoExcludedText } from './acceptance';
import {
  accountIdOf,
  adminAccount,
  closeMarket,
  createDraftMarket,
  createMarketNews,
  createOpenMarket,
  createScheduledMarket,
  dataOf,
  expect,
  freshTag,
  kstLocalOf,
  meOf,
  minuteIsoOf,
  pauseMarket,
  signIn,
  test,
} from './helpers';

/**
 * 관련 소식 (#82, ADR-0184; owner answers 82-1…82-10, #82 comment '오너 답 1'): an admin enters news
 * items by hand on the admin market detail (82-2), one market each (82-3) — a title, a source name,
 * a source address and a publish time (82-5) — and the market's detail lists them newest publish
 * time first under one fixed line (82-4, 82-8), to visitors too, in the server's HTML. One admin
 * adds, edits and deletes, actor and time only (82-6), while the market is 개장 예정, 거래 중 or
 * 거래 일시 중단 and before its close; after it the items are shown only (82-7). A title holding a
 * D21 or D22 word is refused (82-10). No notification (82-9) and nothing on the chart (82-4) — the
 * API's tests pin those (market-news.controller.test.ts). Fixtures are neutral (ADR-0184 I-24):
 * outlets that do not exist, `https://example.com/…` addresses, titles with no probability-input
 * or scoring word, since the screen acceptance reads the rendered list.
 */

const MINUTE_MS = 60 * 1_000;
const HOUR_MS = 60 * MINUTE_MS;

/** A zone other than Seoul, where both projects run (playwright.config.ts). */
const NEW_YORK_ZONE = 'America/New_York';

/** `formatInTimeZone`'s style with no marker: what Seoul, and every admin screen, reads. */
const DATE_TIME = '\\d{4}\\. \\d{1,2}\\. \\d{1,2}\\. (오전|오후) \\d{1,2}:\\d{2}';

/** The same in New York, its offset after it: EDT or EST, whichever the run's day is in. */
const NEW_YORK = new RegExp(`^${DATE_TIME} \\((GMT-4|GMT-5)\\)$`);

/** The four fields an item is entered with. */
interface NewsFields {
  title: string;
  sourceName: string;
  sourceUrl: string;
  publishedAt: string;
}

/** A neutral item of `tag`, published `ago` ms before now on the minute. */
function newsOf(tag: string, n: number, ago: number): NewsFields {
  return {
    title: `가상 경제신문 소식 ${String(n)} ${tag}`,
    sourceName: n % 2 === 0 ? '가상 경제신문' : '예시 통신',
    sourceUrl: `https://example.com/e2e-news/${tag}/${String(n)}`,
    publishedAt: minuteIsoOf(Date.now() - ago),
  };
}

/** The admin's list of a market's news (`GET /admin/markets/:id/news`), newest publish first. */
async function adminListOf(admin: APIRequestContext, marketId: string) {
  return dataOf<AdminMarketNewsItem[]>(await admin.get(`/api/v1/admin/markets/${marketId}/news`));
}

/** The id of the item titled `title` in `items`. */
function idOf(items: readonly AdminMarketNewsItem[], title: string): string {
  const item = items.find((row) => row.title === title);
  if (item === undefined) throw new Error(`no news item titled ${title}`);
  return item.id;
}

/** A refusal's `details`, once its status and code are the ones expected. */
async function refusalOf(response: APIResponse, status: number, code: string): Promise<unknown> {
  const body = await response.text();
  expect(response.status(), body).toBe(status);
  const { error } = JSON.parse(body) as { error: { code: string; details: unknown } };
  expect(error.code).toBe(code);
  return error.details;
}

/** A browser of the first seed admin, at the market's admin detail; the caller closes it. */
async function adminDetail(
  browser: Browser,
  marketId: string,
): Promise<{ page: Page; panel: Locator; close: () => Promise<void> }> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto(`/admin/markets/${marketId}`);
    const panel = page.getByTestId('admin-market-news');
    await expect(panel).toBeVisible();
    return { page, panel, close: () => context.close() };
  } catch (error) {
    await context.close();
    throw error;
  }
}

/** The panel's add form's field `part` (`title`, `source-name`, `source-url`, `published-at`…). */
const addField = (panel: Locator, part: string) =>
  panel.getByTestId(`admin-market-news-new-${part}`);

/** Types `fields` into the add form (the time as the KST minute) and presses 소식 넣기. */
async function addThroughPanel(panel: Locator, fields: NewsFields): Promise<void> {
  await expect(addField(panel, 'submit')).toBeEnabled();
  await addField(panel, 'title').fill(fields.title);
  await addField(panel, 'source-name').fill(fields.sourceName);
  await addField(panel, 'source-url').fill(fields.sourceUrl);
  await addField(panel, 'published-at').fill(kstLocalOf(fields.publishedAt));
  await addField(panel, 'submit').click();
  // Added: the row is listed and the form is empty again.
  await expect(panel.getByText(fields.title, { exact: true })).toBeVisible();
  await expect(addField(panel, 'title')).toHaveValue('');
}

/** The detail's titles in the order drawn. */
const titlesIn = (section: Locator) => section.locator('[data-testid^="market-news-title-"]');

test.describe('관련 소식', () => {
  test('관리자가 넣은 소식은 상세의 관련 소식에 게시 시각 최신순으로 보이고, 고치면 그 차례를 따르고, 삭제하면 상세와 관리자 칸에서 없어진다', async ({
    admin,
    browser,
    page,
    request,
  }) => {
    const market = await createOpenMarket(admin);
    const tag = freshTag();
    // Entered oldest first; the detail lists them newest first.
    const fields = [
      newsOf(tag, 1, 3 * HOUR_MS),
      newsOf(tag, 2, 2 * HOUR_MS),
      newsOf(tag, 3, HOUR_MS),
    ];
    const [oldest, middle, newest] = fields as [NewsFields, NewsFields, NewsFields];
    const nickname = (await meOf(admin)).profile.nickname;

    const shown = await adminDetail(browser, market.id);
    try {
      const { page: adminPage, panel } = shown;
      await expect(panel.getByTestId('admin-market-news-empty')).toHaveText(
        copy.adminMarketNewsEmpty,
      );
      for (const item of fields) await addThroughPanel(panel, item);
      const items = await adminListOf(admin, market.id);
      expect(items.map((item) => item.title)).toEqual([newest.title, middle.title, oldest.title]);
      const oldestId = idOf(items, oldest.title);
      const middleId = idOf(items, middle.title);
      const newestId = idOf(items, newest.title);
      // Who added it and when, by nickname (I-13), and the publish time, in KST.
      await expect(panel.getByTestId(`admin-market-news-created-by-${newestId}`)).toHaveText(
        nickname,
      );
      await expect(panel.getByTestId(`admin-market-news-published-${newestId}`)).toHaveText(
        `${copy.adminMarketNewsPublishedLabel} ${formatKst(newest.publishedAt)}`,
      );

      // --- the server's HTML, every visitor's: the heading, 82-8's line, the items newest first.
      const html = await (await request.get(`/markets/${market.slug}`)).text();
      expect(html).toMatch(new RegExp(`<h2[^>]*>${copy.marketNewsHeading}</h2>`));
      expect(html).toContain(copy.marketNewsNotice);
      expect(html).not.toContain(copy.marketNewsEmpty);
      const at = [newest, middle, oldest].map((item) => html.indexOf(item.title));
      expect(at.every((index) => index > 0)).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
      // The public answer: the id and the four fields (82-5), nothing of the admin (ADR-0184
      // 결정 7, I-2).
      const answered = await dataOf<Record<string, unknown>[]>(
        await request.get(`/api/v1/markets/${market.id}/news`),
      );
      expect(answered.map((row) => row.id)).toEqual([newestId, middleId, oldestId]);
      for (const row of answered) {
        expect(Object.keys(row).sort()).toEqual([
          'id',
          'publishedAt',
          'sourceName',
          'sourceUrl',
          'title',
        ]);
      }

      // --- the signed-out detail.
      await page.goto(`/markets/${market.slug}`);
      const section = page.getByTestId('market-news');
      await expect(section.getByRole('heading', { level: 2 })).toHaveText(copy.marketNewsHeading);
      await expect(section.getByTestId('market-news-notice')).toHaveText(copy.marketNewsNotice);
      await expect(titlesIn(section)).toHaveText([newest.title, middle.title, oldest.title]);
      const link = section.getByTestId(`market-news-title-${newestId}`);
      await expect(link).toHaveAttribute('href', newest.sourceUrl);
      await expect(link).toHaveAttribute('target', '_blank');
      await expect(link).toHaveAttribute('rel', 'noopener noreferrer nofollow');
      await expect(section.getByTestId(`market-news-source-${newestId}`)).toHaveText(
        newest.sourceName,
      );
      await expect(section).not.toContainText(nickname);
      await expectNoExcludedText(page, section);

      // --- an edit of the oldest's time to the newest: the detail's order follows.
      await panel.getByTestId(`admin-market-news-edit-${oldestId}`).click();
      const form = panel.getByTestId(`admin-market-news-edit-form-${oldestId}`);
      const time = form.getByTestId(`admin-market-news-edit-form-${oldestId}-published-at`);
      await expect(time).toHaveValue(kstLocalOf(oldest.publishedAt));
      const moved = minuteIsoOf(Date.now() - 30 * MINUTE_MS);
      await time.fill(kstLocalOf(moved));
      await form.getByTestId(`admin-market-news-edit-form-${oldestId}-submit`).click();
      await expect(form).toHaveCount(0);
      await expect(panel.getByTestId(`admin-market-news-published-${oldestId}`)).toHaveText(
        `${copy.adminMarketNewsPublishedLabel} ${formatKst(moved)}`,
      );
      await expect(panel.getByTestId(`admin-market-news-edited-${oldestId}`)).toContainText(
        copy.adminMarketNewsEditedAt,
      );
      await page.reload();
      await expect(titlesIn(section)).toHaveText([oldest.title, newest.title, middle.title]);
      // No 수정됨 on the detail (I-2).
      await expect(section).not.toContainText(copy.adminMarketNewsEditedAt);

      // --- a delete, behind its confirmation: gone from the panel and from the detail.
      await panel.getByTestId(`admin-market-news-delete-${middleId}`).click();
      await expect(adminPage.getByText(copy.adminMarketNewsDeleteBody)).toBeVisible();
      await adminPage.getByTestId('admin-market-news-delete-confirm').click();
      await expect(panel.getByTestId(`admin-market-news-${middleId}`)).toHaveCount(0);
      await page.reload();
      await expect(titlesIn(section)).toHaveText([oldest.title, newest.title]);
      expect((await adminListOf(admin, market.id)).map((item) => item.id)).toEqual([
        oldestId,
        newestId,
      ]);
    } finally {
      await shown.close();
    }
  });

  test('제목의 D21·D22 낱말, 지금보다 늦은 게시 시각, http·https가 아닌 주소는 거절되어 그 까닭이 보이고 아무것도 저장되지 않으며, 장르 이름과 출처 이름의 낱말은 받는다', async ({
    admin,
    browser,
  }) => {
    const market = await createOpenMarket(admin);
    const tag = freshTag();
    const path = `/api/v1/admin/markets/${market.id}/news`;
    const good = newsOf(tag, 1, HOUR_MS);
    const shown = await adminDetail(browser, market.id);
    try {
      const { page: adminPage, panel } = shown;
      const sent: string[] = [];
      adminPage.on('request', (request) => {
        if (request.method() === 'POST' && new URL(request.url()).pathname === path) {
          sent.push(request.postData() ?? '');
        }
      });
      await expect(addField(panel, 'submit')).toBeEnabled();
      await addField(panel, 'source-name').fill(good.sourceName);
      await addField(panel, 'source-url').fill(good.sourceUrl);
      await addField(panel, 'published-at').fill(kstLocalOf(good.publishedAt));

      // A D21 word: named back, and nothing is sent (82-10, I-25).
      await addField(panel, 'title').fill(`고배당 소식 ${tag}`);
      await expect(addField(panel, 'title-error')).toHaveText(
        copy.errMarketNewsTitleExcluded.replace('{words}', '배당'),
      );
      await addField(panel, 'submit').click();
      await expect(addField(panel, 'title-error')).toBeVisible();
      // '예측' outside the genre name: named, with the sentence that the genre name may stay.
      await addField(panel, 'title').fill(`내일 날씨 예측 ${tag}`);
      await expect(addField(panel, 'title-error')).toHaveText(
        copy.errMarketNewsTitleExcluded.replace('{words}', '예측') +
          copy.errMarketNewsTitleGenreTail,
      );
      await addField(panel, 'submit').click();

      // A publish time not yet come (82-5): said under the field, nothing sent.
      await addField(panel, 'title').fill(good.title);
      await addField(panel, 'published-at').fill(kstLocalOf(minuteIsoOf(Date.now() + 2 * HOUR_MS)));
      await expect(addField(panel, 'published-at-error')).toHaveText(
        copy.errMarketNewsPublishedAtAfter,
      );
      await addField(panel, 'submit').click();

      // An address that is not http or https (82-5: the rule source's rule).
      await addField(panel, 'published-at').fill(kstLocalOf(good.publishedAt));
      await addField(panel, 'source-url').fill('ftp://example.com/e2e-news');
      await expect(addField(panel, 'source-url-error')).toHaveText(copy.errMarketNewsSourceUrl);
      await addField(panel, 'submit').click();
      await expect(addField(panel, 'source-url-error')).toBeVisible();
      expect(sent).toEqual([]);

      // The server refuses each itself, whatever the screen sends (82-10, 82-5).
      const expectedAccountId = await accountIdOf(admin);
      const post = (fields: Partial<NewsFields>) =>
        admin.post(path, { data: { ...good, ...fields, expectedAccountId } });
      for (const title of [`배당 소식 ${tag}`, `내일 날씨 예측 ${tag}`, `배\u200b당 소식 ${tag}`]) {
        expect(await refusalOf(await post({ title }), 400, 'VALIDATION_ERROR'), title).toEqual([
          { path: ['title'], message: 'excluded word' },
        ]);
      }
      const url = (await refusalOf(
        await post({ sourceUrl: 'javascript:alert(1)' }),
        400,
        'VALIDATION_ERROR',
      )) as { path: unknown[] }[];
      expect(url.map((issue) => issue.path)).toEqual([['sourceUrl']]);
      expect(
        await refusalOf(
          await post({ publishedAt: minuteIsoOf(Date.now() + 2 * HOUR_MS) }),
          400,
          'VALIDATION_ERROR',
        ),
      ).toEqual([{ path: ['publishedAt'], message: 'after now' }]);
      expect(await adminListOf(admin, market.id)).toEqual([]);

      // The genre name passes spaced or not, and a source name is not scanned (I-9).
      await addField(panel, 'source-url').fill(good.sourceUrl);
      const genre = { ...good, title: `예측시장 소식 ${tag}` };
      const spaced = {
        ...good,
        title: `예측 시장 소식 ${tag}`,
        sourceName: '가상 예측 연구소',
        sourceUrl: `${good.sourceUrl}/2`,
      };
      await addThroughPanel(panel, genre);
      await addThroughPanel(panel, spaced);
      expect(
        (await adminListOf(admin, market.id)).map((item) => [item.title, item.sourceName]).sort(),
      ).toEqual(
        [
          [genre.title, genre.sourceName],
          [spaced.title, spaced.sourceName],
        ].sort(),
      );
    } finally {
      await shown.close();
    }
  });

  test('넣고 고치고 삭제하는 것은 개장 예정·거래 중·거래 일시 중단이고 거래 마감 전에만이고, 마감 뒤에는 관리자 칸이 읽기만 되고 상세에는 그대로 보인다 (82-7)', async ({
    admin,
    browser,
    request,
  }) => {
    test.slow(); // four markets, one of them closed through a trade, a pause and an approval
    const draft = await createDraftMarket(admin);
    const scheduled = await createScheduledMarket(admin);
    const paused = await createOpenMarket(admin);
    const closing = await createOpenMarket(admin);
    const expectedAccountId = await accountIdOf(admin);
    const tag = freshTag();

    // A draft is not public: refused on the status (82-7), nothing written.
    expect(
      await refusalOf(
        await admin.post(`/api/v1/admin/markets/${draft.id}/news`, {
          data: { ...newsOf(tag, 1, HOUR_MS), expectedAccountId },
        }),
        400,
        'VALIDATION_ERROR',
      ),
    ).toEqual([{ path: ['status'], message: 'not editable' }]);
    expect(await adminListOf(admin, draft.id)).toEqual([]);
    // 개장 예정 takes one; so does 거래 중, which then pauses and closes.
    const onScheduled = await createMarketNews(admin, scheduled.id);
    const onPaused = await createMarketNews(admin, paused.id);
    await pauseMarket(admin, paused.id);
    const onClosed = await createMarketNews(admin, closing.id);
    expect((await closeMarket(admin, closing.id)).status).toBe('closed');

    const shown = await adminDetail(browser, draft.id);
    try {
      const { page: adminPage } = shown;
      const panel = adminPage.getByTestId('admin-market-news');
      // The draft: the line in the form's place.
      await expect(panel.getByTestId('admin-market-news-unavailable')).toHaveText(
        copy.adminMarketNewsNotPublic,
      );
      await expect(addField(panel, 'title')).toHaveCount(0);

      // 개장 예정: the form, and the item.
      await adminPage.goto(`/admin/markets/${scheduled.id}`);
      await expect(addField(panel, 'submit')).toBeEnabled();
      await expect(panel.getByTestId(`admin-market-news-${onScheduled.id}`)).toBeVisible();

      // 거래 일시 중단: an edit goes through.
      await adminPage.goto(`/admin/markets/${paused.id}`);
      await panel.getByTestId(`admin-market-news-edit-${onPaused.id}`).click();
      const form = panel.getByTestId(`admin-market-news-edit-form-${onPaused.id}`);
      const edited = `중단 중에 고친 소식 ${tag}`;
      await form.getByTestId(`admin-market-news-edit-form-${onPaused.id}-title`).fill(edited);
      await form.getByTestId(`admin-market-news-edit-form-${onPaused.id}-submit`).click();
      await expect(panel.getByTestId(`admin-market-news-title-${onPaused.id}`)).toHaveText(edited);

      // 거래 마감: read only — the line, 고치기 and 삭제 off.
      await adminPage.goto(`/admin/markets/${closing.id}`);
      await expect(panel.getByTestId('admin-market-news-unavailable')).toHaveText(
        copy.adminMarketNewsEnded,
      );
      await expect(panel.getByTestId(`admin-market-news-edit-${onClosed.id}`)).toBeDisabled();
      await expect(panel.getByTestId(`admin-market-news-delete-${onClosed.id}`)).toBeDisabled();
    } finally {
      await shown.close();
    }

    // The server refuses an edit and a delete after the close, and the item stays.
    const notEditable = [{ path: ['status'], message: 'not editable' }];
    expect(
      await refusalOf(
        await admin.patch(`/api/v1/admin/markets/${closing.id}/news/${onClosed.id}`, {
          data: { title: `마감 뒤에 고친 소식 ${tag}`, expectedAccountId },
        }),
        400,
        'VALIDATION_ERROR',
      ),
    ).toEqual(notEditable);
    expect(
      await refusalOf(
        await admin.delete(
          `/api/v1/admin/markets/${closing.id}/news/${onClosed.id}?expectedAccountId=${expectedAccountId}`,
        ),
        400,
        'VALIDATION_ERROR',
      ),
    ).toEqual(notEditable);
    // Shown on the closed market's detail, as entered (82-7 '표시는 늘 한다').
    const html = await (await request.get(`/markets/${closing.slug}`)).text();
    expect(html).toContain(onClosed.title);
    expect(
      (
        await dataOf<{ id: string; title: string }[]>(
          await request.get(`/api/v1/markets/${closing.id}/news`),
        )
      ).map((row) => [row.id, row.title]),
    ).toEqual([[onClosed.id, onClosed.title]]);
  });

  test('상세의 게시 시각은 보는 사람의 시간대로, 관리자 칸의 게시 시각은 한국 시간으로 보인다 (#60)', async ({
    admin,
    browser,
  }) => {
    const market = await createOpenMarket(admin);
    const news = await createMarketNews(admin, market.id);
    const context = await browser.newContext({ timezoneId: NEW_YORK_ZONE });
    try {
      const nyPage = await context.newPage();
      // Signed out in New York: the item's time in New York, marked, with no second line.
      await nyPage.goto(`/markets/${market.slug}`);
      await expect(nyPage.getByTestId(`market-news-time-${news.id}-viewer-zone`)).toHaveText(
        NEW_YORK,
      );
      await expect(
        nyPage.getByTestId('market-news').locator('[data-testid$="-judgement-zone"]'),
      ).toHaveCount(0);
      // The admin in the same zone reads KST on the admin detail (ADR-0061 #60-8).
      await signIn(nyPage, adminAccount.email, adminAccount.password);
      await nyPage.goto(`/admin/markets/${market.id}`);
      await expect(nyPage.getByTestId(`admin-market-news-published-${news.id}`)).toHaveText(
        `${copy.adminMarketNewsPublishedLabel} ${formatKst(news.publishedAt)}`,
      );
    } finally {
      await context.close();
    }
  });
});

/**
 * WCAG 2.2 SC 2.4.11 (Focus Not Obscured) at 375px, both projects (as market.spec.ts' walk): the
 * 매수 bar and the tab bar cover the page's bottom band, and a focused title link resting there is
 * brought above them by the page's scroll padding — its ring included (the link's 4px scroll
 * margin, as the chart's guide link has).
 */
test.describe('관련 소식 · 375px', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test('매수 바가 보이는 거래 중 시장에서 소식의 제목 링크는 키보드 초점을 받으면 바 위에 온전히 보인다', async ({
    admin,
    page,
  }) => {
    const market = await createOpenMarket(admin);
    const items = [
      await createMarketNews(admin, market.id, {
        publishedAt: minuteIsoOf(Date.now() - 2 * HOUR_MS),
      }),
      await createMarketNews(admin, market.id),
    ];
    await page.goto(`/markets/${market.slug}`);
    await expect(page.getByTestId('watch-button')).toBeVisible();
    await expect(page.getByTestId('order-entry-bar')).toBeVisible();
    for (const item of items) {
      await expect(page.getByTestId(`market-news-title-${item.id}`)).toHaveText(item.title);
    }

    // Every focus stop of the sections, from the first one to the bar's own: each news title,
    // once it has the focus, ends 4px (its ring) above the bar and starts on screen.
    await page.getByTestId('market-detail-category').focus();
    const reached: string[] = [];
    for (let press = 0; press < 150; press += 1) {
      const focused = await page.evaluate(() => {
        const active = document.activeElement;
        if (!(active instanceof HTMLElement)) return null;
        const rect = active.getBoundingClientRect();
        return {
          testId: active.getAttribute('data-testid') ?? '',
          inBar: active.closest('[data-testid="order-entry-bar"]') !== null,
          top: rect.top,
          bottom: rect.bottom,
        };
      });
      if (focused === null || focused.inBar) break;
      if (focused.testId.startsWith('market-news-title-')) {
        reached.push(focused.testId);
        const bar = await page.getByTestId('order-entry-bar').boundingBox();
        if (bar === null) throw new Error('the 매수 bar has no box');
        expect(focused.bottom + 4, `${focused.testId} clears the bar`).toBeLessThanOrEqual(bar.y);
        expect(focused.top, `${focused.testId} is on screen`).toBeGreaterThanOrEqual(0);
      }
      await page.keyboard.press('Tab');
    }
    expect([...reached].sort()).toEqual(items.map((item) => `market-news-title-${item.id}`).sort());
  });
});
