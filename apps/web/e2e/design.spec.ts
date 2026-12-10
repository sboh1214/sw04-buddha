import type { Page } from '@playwright/test';
import { copy } from '../src/copy';
import { DESIGN_PREVIEW_KEY } from '../src/lib/design-preview';
import { adminAccount, expect, freshEmail, signIn, signUp, test } from './helpers';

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

test.describe('디자인 층 (#396)', () => {
  test('방문자와 회원은 클린을 보고, 회원이 저장소에 적은 미리보기는 그려지지 않는다', async ({
    page,
  }) => {
    const html = page.locator('html');
    await page.goto('/');
    await expect(html).not.toHaveAttribute('data-design');
    expect(await pageBackground(page)).toBe(PAGE.cleanLight);
    // A white header over the grey page (`--head`), and the mockup's font with the bundled
    // Pretendard before its own name (verify-runtime.mjs checks the glyphs come from it).
    expect(await headerBackground(page)).toBe('rgb(255, 255, 255)');
    expect(await bodyFont(page)).toMatch(
      /^-apple-system, "Apple SD Gothic Neo", "Pretendard Variable"/,
    );

    await signUp(page, freshEmail());
    await page.evaluate((key) => sessionStorage.setItem(key, 'dolmaeng'), DESIGN_PREVIEW_KEY);
    await page.reload();
    await expect(myLink(page)).toBeVisible();
    await expect(page.getByTestId('design-preview-mark')).toHaveCount(0);
    await expect(html).not.toHaveAttribute('data-design');
    expect(await pageBackground(page)).toBe(PAGE.cleanLight);
  });

  test('관리자만 이 탭에서 후보 디자인을 미리 보고, 라이트·다크는 MY의 스위치로 따로 바뀐다', async ({
    page,
    admin,
  }) => {
    // The fixture verifies the seed admin's phone, so the onboarding gate lets it through.
    void admin;
    const html = page.locator('html');
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto('/admin/design');
    await expect(page.getByRole('heading', { name: copy.adminDesign })).toBeVisible();
    await expect(page.getByTestId('design-option-clean')).toHaveAttribute('data-state', 'checked');
    await expect(html).not.toHaveAttribute('data-design');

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

    // 기존 디자인 is the look before #396: its dark page and Pretendard first.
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
  });
});
