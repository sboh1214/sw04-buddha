import { type APIResponse, type Page } from '@playwright/test';
import { type AdminAllowedSource, type AdminInterestKeyword } from '@buddha/shared';
import { copy } from '../src/copy';
import { adminAccount, expect, expectNoSideScroll, freshTag, signIn, test } from './helpers';

/**
 * 허용 출처와 관심 키워드 (#434, ADR-0233; N07 §1·§9, M15-Q3·D36), at both widths. From the menu's
 * 주제·시리즈: the seed's suggested list is on 출처 turned off, marked 제안, with its expected update
 * interval (AC3, AC4), and its 켜기 asks for the owner's confirmation (M15-Q3); an admin adds a
 * source of this run's — a malformed domain is the form's to refuse, a second one of the host with
 * no address the API's — which starts on with no address (수집 주소 없음), writes its address and a
 * new interval in 고치기 (수집 대상), adds a second source on the same host with an address of its
 * own (ADR-0233 I-4; the same address again is refused), turns the first off at once and on again
 * through the confirmation; each step is recorded (AC1, read back through the API's list: the last
 * change's admin). Rows are found by id, read from the API's list. On 관심 키워드 the admin adds a
 * keyword under a category — read cold, its picker and its line show that category —, is refused
 * the same text in another case, moves it to no category and turns it off (AC2: 꺼짐).
 *
 * Both viewports run on one database, so every source and keyword here carries a fresh tag and
 * nothing of the seed's is changed: the suggested rows are only read.
 */

async function dataOf<T>(response: APIResponse): Promise<T> {
  const body = await response.text();
  expect(response.ok(), `${response.url()} -> ${String(response.status())} ${body}`).toBe(true);
  return (JSON.parse(body) as { data: T }).data;
}

/** Lets the toasts go before the next press (categories.spec.ts's `letToastsGo`). */
async function letToastsGo(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await expect(page.locator('[data-scope="toast"][data-part="root"]')).toHaveCount(0);
}

test.describe('허용 출처와 관심 키워드 (#434)', () => {
  test('관리자가 출처를 더하고 고치고 끄고 다시 켜면 기록이 남고, 제안 목록은 꺼진 채 간격과 함께 보인다', async ({
    admin,
    page,
  }) => {
    const tag = freshTag();
    // The scheduler may pick up an enabled fixture before the end of the test.
    const domain = `e2e-${tag}.invalid`;
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto('/admin/markets');
    await page
      .getByTestId('admin-nav')
      .getByRole('link', { name: copy.adminNavSources, exact: true })
      .click();
    await expect(page).toHaveURL(/\/admin\/sources$/);
    await expect(page.getByTestId('admin-sources-hint')).toContainText(copy.adminSourcesHint);

    /** The id of the first source of a host in the API's list, as the screen's rows name it. */
    const idOf = async (host: string, feedUrl?: string | null) => {
      const list = await dataOf<AdminAllowedSource[]>(await admin.get('/api/v1/admin/sources'));
      const row = list.find(
        (one) => one.domain === host && (feedUrl === undefined || one.feedUrl === feedUrl),
      );
      expect(row, `${host} ${String(feedUrl)}`).toBeDefined();
      return String(row!.id);
    };

    // --- The suggested list: 연합뉴스 off, 제안, every hour, read by day only (AC3, AC4).
    const yna = await idOf('yna.co.kr');
    const wire = page.getByTestId(`admin-source-${yna}`);
    await expect(wire).toHaveAttribute('data-domain', 'yna.co.kr');
    await expect(page.getByTestId(`admin-source-suggested-${yna}`)).toHaveText(
      copy.adminSourceSuggestedTag,
    );
    await expect(page.getByTestId(`admin-source-state-${yna}`)).toHaveText(
      copy.adminCollectionDisabled,
    );
    await expect(page.getByTestId(`admin-source-interval-${yna}`)).toHaveText(
      `${copy.adminSourceInterval}: 1시간마다 · ${copy.adminSourceNightOff}`,
    );
    await expect(wire).toContainText(copy.adminSourceSeeded);
    await expect(
      page.getByTestId(`admin-source-interval-${await idOf('bok.or.kr')}`),
    ).toContainText('3일마다');
    await expectNoSideScroll(page);
    // Its 켜기 asks for the owner's confirmation of the list and says it has no address; cancelled.
    await page.getByTestId(`admin-source-enable-${yna}`).click();
    const suggestedDialog = page.getByRole('alertdialog', { name: copy.adminSourceEnableTitle });
    await expect(suggestedDialog).toContainText(copy.adminSourceEnableSuggested);
    await expect(suggestedDialog).toContainText(copy.adminSourceEnableNoFeedUrl);
    await page.getByTestId('source-enable-dialog-cancel').click();
    await expect(suggestedDialog).toHaveCount(0);
    await expect(page.getByTestId(`admin-source-state-${yna}`)).toHaveText(
      copy.adminCollectionDisabled,
    );

    // --- 출처 추가: a domain that is no host is the form's to refuse; nothing is sent.
    await page.getByTestId('source-form-domain-new').fill('localhost');
    await page.getByTestId('source-form-name-new').fill(`E2E 출처 ${tag}`);
    await page.getByTestId('source-form-interval-new').fill('6');
    await page.getByTestId('source-form-interval-unit-new').selectOption('hours');
    await page.getByTestId('source-form-submit-new').click();
    await expect(page.getByTestId('source-form-form-new')).toContainText(copy.adminSourceErrDomain);
    // Pasted as an address: kept as its host, www. dropped. On, with no address yet.
    await page.getByTestId('source-form-domain-new').fill(`https://www.${domain}/news`);
    await page.getByTestId('source-form-submit-new').click();
    await expect(page.locator(`[data-domain="${domain}"]`)).toHaveCount(1);
    const first = await idOf(domain);
    const state = page.getByTestId(`admin-source-state-${first}`);
    await expect(state).toHaveText(copy.adminCollectionNoFeedUrl);
    await expect(page.getByTestId(`admin-source-run-${first}`)).toHaveText(
      `${copy.adminSourceLastRun}: ${copy.adminSourceNeverRead}`,
    );
    await expect(page.getByTestId(`admin-source-interval-${first}`)).toContainText('6시간마다');
    await expect(page.getByTestId('source-form-domain-new')).toHaveValue('');
    await letToastsGo(page);
    // The same host again with no address: the API's to refuse, on the field (I-4).
    await page.getByTestId('source-form-domain-new').fill(domain);
    await page.getByTestId('source-form-name-new').fill(`E2E 출처 ${tag} 둘`);
    await page.getByTestId('source-form-submit-new').click();
    await expect(page.getByTestId('source-form-form-new')).toContainText(
      copy.adminSourceErrDomainTaken,
    );

    // --- 고치기: its address and a daily interval — now 수집 대상.
    await page.getByTestId(`admin-source-edit-${first}`).click();
    await page.getByTestId(`source-form-feed-url-${first}`).fill(`https://${domain}/rss.xml`);
    await page.getByTestId(`source-form-interval-${first}`).fill('1');
    await page.getByTestId(`source-form-interval-unit-${first}`).selectOption('days');
    await page.getByTestId(`source-form-submit-${first}`).click();
    await expect(page.getByTestId(`source-form-form-${first}`)).toHaveCount(0);
    await expect(state).toHaveText(copy.adminCollectionCollected);
    await expect(page.getByTestId(`admin-source-interval-${first}`)).toContainText('1일마다');
    await letToastsGo(page);

    // --- A second source on the same host, with an address of its own (I-4): the form still
    // holds the domain and the name '둘'. The first one's address again is refused on its field.
    await page.getByTestId('source-form-feed-url-new').fill(`https://${domain}/rss.xml`);
    await page.getByTestId('source-form-submit-new').click();
    await expect(page.getByTestId('source-form-form-new')).toContainText(
      copy.adminSourceErrFeedUrlTaken,
    );
    await page.getByTestId('source-form-feed-url-new').fill(`https://api.${domain}/{key}/list`);
    await page.getByTestId('source-form-submit-new').click();
    await expect(page.locator(`[data-domain="${domain}"]`)).toHaveCount(2);
    const second = await idOf(domain, `https://api.${domain}/{key}/list`);
    await expect(page.getByTestId(`admin-source-state-${second}`)).toHaveText(
      copy.adminCollectionCollected,
    );
    await letToastsGo(page);

    // --- 끄기 at once; 켜기 through its confirmation.
    await page.getByTestId(`admin-source-disable-${first}`).click();
    await expect(state).toHaveText(copy.adminCollectionDisabled);
    await letToastsGo(page);
    await page.getByTestId(`admin-source-enable-${first}`).click();
    const dialog = page.getByRole('alertdialog', { name: copy.adminSourceEnableTitle });
    await expect(dialog).toContainText(copy.adminSourceEnableBody);
    // Not one of the suggested list: no word of checking it first.
    await expect(page.getByTestId('source-enable-suggested')).toHaveCount(0);
    await page.getByTestId('source-enable-dialog-confirm').click();
    await expect(state).toHaveText(copy.adminCollectionCollected);
    await expectNoSideScroll(page);

    // The list as the API answers it: the row as the screen showed it, the admin's last change.
    const rows = await dataOf<AdminAllowedSource[]>(await admin.get('/api/v1/admin/sources'));
    const mine = rows.find((row) => String(row.id) === first);
    expect(mine).toMatchObject({
      enabled: true,
      suggested: false,
      feedUrl: `https://${domain}/rss.xml`,
      expectedIntervalMinutes: 24 * 60,
      collection: 'collected',
    });
    expect(mine?.updatedBy).not.toBeNull();
    expect(rows.find((row) => row.domain === 'yna.co.kr')).toMatchObject({
      enabled: false,
      suggested: true,
      updatedBy: null,
    });
  });

  test('관리자가 관심 키워드를 카테고리와 함께 더하고, 카테고리를 바꾸고, 끈다', async ({
    admin,
    page,
  }) => {
    const tag = freshTag();
    const keyword = `E2E키워드${tag}`;
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto('/admin/markets');
    await page
      .getByTestId('admin-nav')
      .getByRole('link', { name: copy.adminNavKeywords, exact: true })
      .click();
    await expect(page).toHaveURL(/\/admin\/interest-keywords$/);
    await expect(page.getByTestId('admin-keywords-hint')).toHaveText(copy.adminKeywordsHint);

    // --- 키워드 추가 under 경제·기업 (the seed's, 자동 생성 허용 on): 수집 대상.
    await page.getByTestId('keyword-form-keyword').fill(keyword);
    await page.getByTestId('keyword-form-category').selectOption({ label: '경제·기업' });
    await page.getByTestId('keyword-form-submit').click();
    await expect(
      page.getByTestId('admin-keywords-list').getByText(keyword, { exact: true }),
    ).toBeVisible();
    const list = await dataOf<AdminInterestKeyword[]>(
      await admin.get('/api/v1/admin/interest-keywords'),
    );
    const made = list.find((row) => row.keyword === keyword);
    expect(made).toMatchObject({ enabled: true, category: { nameKo: '경제·기업' } });
    const id = String(made!.id);
    await expect(page.getByTestId(`admin-keyword-text-${id}`)).toHaveText(keyword);
    await expect(page.getByTestId(`admin-keyword-state-${id}`)).toHaveText(
      copy.adminCollectionCollected,
    );
    // Read cold (no category list held): the row's picker and its line show the category.
    await page.reload();
    await expect(page.getByTestId(`admin-keyword-category-${id}`)).toHaveValue(
      String(made!.category!.id),
    );
    await expect(page.getByTestId(`admin-keyword-category-name-${id}`)).toHaveText(
      `${copy.adminCollectionCategory}: 경제·기업`,
    );
    await expect(page.getByTestId(`admin-keyword-category-save-${id}`)).toBeDisabled();

    // The same text in another case: refused on the field.
    await page.getByTestId('keyword-form-keyword').fill(keyword.toLowerCase());
    await page.getByTestId('keyword-form-submit').click();
    await expect(page.getByTestId('keyword-form-form')).toContainText(copy.adminKeywordErrTaken);

    // --- No category, then 끄기: 꺼짐 (AC2).
    await page.getByTestId(`admin-keyword-category-${id}`).selectOption('');
    await page.getByTestId(`admin-keyword-category-save-${id}`).click();
    await expect(page.getByTestId(`admin-keyword-category-save-${id}`)).toBeDisabled();
    await letToastsGo(page);
    await page.getByTestId(`admin-keyword-disable-${id}`).click();
    await expect(page.getByTestId(`admin-keyword-state-${id}`)).toHaveText(
      copy.adminCollectionDisabled,
    );
    await expect(page.getByTestId(`admin-keyword-enable-${id}`)).toBeVisible();
    await expectNoSideScroll(page);
    expect(
      (
        await dataOf<AdminInterestKeyword[]>(await admin.get('/api/v1/admin/interest-keywords'))
      ).find((row) => row.id === made!.id),
    ).toMatchObject({ category: null, enabled: false, collection: 'disabled' });
  });
});
