import type { Page } from '@playwright/test';
import { copy } from '../src/copy';
import { DESIGN_PREVIEW_KEY } from '../src/lib/design-preview';
import {
  adminAccount,
  expect,
  freshEmail,
  logOut,
  meOf,
  otherAdminAccount,
  signIn,
  signUp,
  test,
} from './helpers';

/**
 * 디자인 층 (#396, ADR-0217; M15-Q10, M15-D35): every member and visitor gets the clean design —
 * nothing on the root says otherwise — and only an admin, in one tab, previews another from
 * /admin/design, under either mode of MY's light/dark switch. The colours themselves are
 * theme/designs.test.ts's; this sees the attribute and the page they paint in a browser.
 */

/** The page's ground (`bg`, which Chakra paints on `html`) as the browser computes it. */
const pageBackground = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);

/** The header's ground (`surface.header`). */
const headerBackground = (page: Page) =>
  page
    .locator('header')
    .first()
    .evaluate((node) => getComputedStyle(node).backgroundColor);

const bodyFont = (page: Page) => page.evaluate(() => getComputedStyle(document.body).fontFamily);

/**
 * The head of clean's font stack as Chromium computes it. On a Mac it writes `BlinkMacSystemFont`
 * as the system font's `"system-ui"`; anywhere else it keeps a name it does not know, so the
 * bundled Pretendard is the first font it can draw (ADR-0217 I-7).
 */
const CLEAN_FONT_HEAD = [
  '-apple-system',
  process.platform === 'darwin' ? '"system-ui"' : 'BlinkMacSystemFont',
  '"Apple SD Gothic Neo"',
  '"Pretendard Variable"',
].join(', ');

/** `bg` of each design and mode (theme/designs.ts), as `getComputedStyle` writes it. */
const PAGE = {
  cleanLight: 'rgb(244, 246, 248)',
  cleanDark: 'rgb(15, 18, 22)',
  dolmaengLight: 'rgb(255, 248, 236)',
  dolmaengDark: 'rgb(22, 18, 13)',
  currentDark: 'rgb(10, 12, 15)',
};

/** The signed-in MY link this width shows: drawn once the client knows the session. */
const myLink = (page: Page) =>
  page.getByTestId(/^(nav-primary|bottom-tab)-my$/).filter({ visible: true });

/**
 * Waits for the tab to have read the profile (`GET /me`), which is what the preview's admin gate
 * waits for: the header's chip shows the account's balance only from then on, so an assertion
 * that nothing is drawn after it is not one made before the gate could decide.
 */
async function profileRead(page: Page): Promise<void> {
  const chip = page.getByTestId('balance-chip');
  await expect(chip).toBeVisible();
  await expect(chip).not.toContainText(copy.loading);
}

/** What /admin/design keeps for `design` picked by the account `account`. */
const pickFor = (design: string, account: string) => JSON.stringify({ design, account });

/** This tab's kept preview, as written. */
const keptPreview = (page: Page) =>
  page.evaluate((key) => sessionStorage.getItem(key), DESIGN_PREVIEW_KEY);

test.describe('디자인 층 (#396)', () => {
  test('방문자와 회원은 클린을 보고, 회원이 저장소에 적은 미리보기는 그려지지 않는다', async ({
    page,
  }) => {
    const html = page.locator('html');
    await page.goto('/');
    await expect(html).not.toHaveAttribute('data-design');
    expect(await pageBackground(page)).toBe(PAGE.cleanLight);
    // A white header over the grey page (`--head`), and the mockup's font with Chromium's name for
    // the Mac system font after `-apple-system` and the bundled Pretendard before the mockup's own
    // name (verify-runtime.mjs checks the glyphs come from it).
    expect(await headerBackground(page)).toBe('rgb(255, 255, 255)');
    expect((await bodyFont(page)).slice(0, CLEAN_FONT_HEAD.length)).toBe(CLEAN_FONT_HEAD);

    // A member who writes a pick into the storage by hand, kept under their own account as the
    // admin screen keeps one: the gate draws nothing once it has the member's profile.
    await signUp(page, freshEmail());
    const member = await meOf(page.request);
    await page.evaluate(([key, value]) => sessionStorage.setItem(key, value), [
      DESIGN_PREVIEW_KEY,
      pickFor('dolmaeng', member.id),
    ] as const);
    await page.reload();
    await expect(myLink(page)).toBeVisible();
    await profileRead(page);
    expect(await keptPreview(page)).toBe(pickFor('dolmaeng', member.id));
    await expect(page.getByTestId('design-preview-mark')).toHaveCount(0);
    await expect(html).not.toHaveAttribute('data-design');
    expect(await pageBackground(page)).toBe(PAGE.cleanLight);
  });

  test('관리자만 이 탭에서 후보 디자인을 미리 보고, 라이트·다크는 MY의 스위치로 따로 바뀐다', async ({
    page,
    admin,
    // One admin's pick is not drawn for another who signs in on the same tab.
    otherAdmin,
  }) => {
    // The fixtures onboard both admins, so the onboarding gate lets them through.
    void admin;
    void otherAdmin;
    const html = page.locator('html');
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto('/admin/design');
    await expect(page.getByRole('heading', { name: copy.adminDesign })).toBeVisible();
    await expect(page.getByTestId('design-option-clean')).toHaveAttribute('data-state', 'checked');
    await expect(html).not.toHaveAttribute('data-design');
    // The pick is kept under the account, so the choice opens once the profile is read.
    await profileRead(page);
    await expect(page.getByTestId('design-option-dolmaeng')).not.toHaveAttribute('data-disabled');

    await page.getByTestId('design-option-dolmaeng').click();
    await expect(html).toHaveAttribute('data-design', 'dolmaeng');
    await expect.poll(() => pageBackground(page)).toBe(PAGE.dolmaengLight);
    // The screen the preview is picked on carries no mark of it.
    await expect(page.getByTestId('design-preview-mark')).toHaveCount(0);

    // Every screen of this tab, the members' too, with a mark that leads back.
    await page.goto('/');
    await expect(html).toHaveAttribute('data-design', 'dolmaeng');
    const mark = page.getByTestId('design-preview-mark');
    await expect(mark).toContainText(
      copy.designPreviewing.replace('{design}', copy.designDolmaeng),
    );
    await expect(mark.getByRole('link', { name: copy.designPreviewChange })).toHaveAttribute(
      'href',
      '/admin/design',
    );

    // Another tab of the same browser has no preview: the pick is this tab's.
    const other = await page.context().newPage();
    await other.goto('/');
    await expect(myLink(other)).toBeVisible();
    await expect(other.locator('html')).not.toHaveAttribute('data-design');
    expect(await pageBackground(other)).toBe(PAGE.cleanLight);
    await other.close();

    // Light and dark stay MY's switch, under any design.
    await page.goto('/my/settings');
    // The switch's own label, drawn once the page has mounted (the hint above also says 다크 모드).
    await page.getByTestId('settings-theme').getByText(copy.darkMode, { exact: true }).click();
    await expect(html).toHaveClass(/\bdark\b/);
    await expect(html).toHaveAttribute('data-design', 'dolmaeng');
    await expect.poll(() => pageBackground(page)).toBe(PAGE.dolmaengDark);

    // 기존 디자인 (#396): its dark page and Pretendard first.
    await page.goto('/admin/design');
    await page.getByTestId('design-option-current').click();
    await expect(html).toHaveAttribute('data-design', 'current');
    await expect.poll(() => pageBackground(page)).toBe(PAGE.currentDark);
    expect(await bodyFont(page)).toMatch(/^"Pretendard Variable", Pretendard,/);

    // 기본 디자인으로 ends the preview: the members' clean, still dark.
    await page.getByTestId('design-preview-off').click();
    await expect(html).not.toHaveAttribute('data-design');
    await expect.poll(() => pageBackground(page)).toBe(PAGE.cleanDark);
    await expect(page.getByTestId('design-option-clean')).toHaveAttribute('data-state', 'checked');
    await expect(page.getByTestId('design-preview-off')).toHaveCount(0);

    // The pick is this admin's: 로그아웃 takes it from the root and from the tab, with the rest
    // the account left here (`forgetAccountInTab`).
    const first = await meOf(page.request);
    await page.getByTestId('design-option-dolmaeng').click();
    await expect(html).toHaveAttribute('data-design', 'dolmaeng');
    expect(await keptPreview(page)).toBe(pickFor('dolmaeng', first.id));
    await logOut(page);
    await expect(html).not.toHaveAttribute('data-design');
    expect(await keptPreview(page)).toBeNull();

    // And a pick the tab still holds for it — as one that heard of a sign-out only from
    // SessionCacheGuard would — is not drawn for another admin who signs in on the same tab.
    await page.evaluate(([key, value]) => sessionStorage.setItem(key, value), [
      DESIGN_PREVIEW_KEY,
      pickFor('dolmaeng', first.id),
    ] as const);
    await signIn(page, otherAdminAccount.email, otherAdminAccount.password);
    await profileRead(page);
    expect(await keptPreview(page)).toBe(pickFor('dolmaeng', first.id));
    await expect(page.getByTestId('design-preview-mark')).toHaveCount(0);
    await expect(html).not.toHaveAttribute('data-design');
  });
});
