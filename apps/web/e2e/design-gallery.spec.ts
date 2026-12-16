import { copy } from '../src/copy';
import { adminAccount, expect, freshEmail, signIn, signUp, test } from './helpers';

const path = '/admin/design/gallery';
const designs = ['current', 'clean', 'dolmaeng'] as const;
const samples = ['standard', 'long', 'empty', 'partial', 'late', 'keyboard'] as const;

test.describe('디자인 비교 갤러리 (#469)', () => {
  test.skip(({ isMobile }) => isMobile, 'Compare all fixed cases in a single desktop project.');

  test('비회원과 회원은 관리자 예시를 열 수 없다', async ({ page }) => {
    await page.goto(path);
    await expect(page).toHaveURL(
      (url) => url.pathname === '/login' && url.searchParams.get('next') === path,
    );
    await expect(page.getByTestId('design-gallery')).toHaveCount(0);
    await signUp(page, freshEmail());
    await page.goto(path);
    await expect(page).toHaveURL((url) => url.pathname === '/');
    await expect(page.getByTestId('design-gallery')).toHaveCount(0);
  });

  test('관리자는 고정된 여섯 경우를 세 디자인과 두 모드로 비교한다', async ({ page }) => {
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto('/admin/design');
    await page.getByTestId('design-gallery-link').click();
    const gallery = page.getByTestId('design-gallery');
    await expect(gallery).toBeVisible();
    await expect(gallery.locator('[data-design]')).toHaveCount(18);
    const toggle = page.getByTestId('design-gallery-mode');
    await expect(toggle).toHaveText(copy.darkMode);
    const first = page.getByTestId('design-gallery-standard');
    const colors = () =>
      first
        .locator('[data-design]')
        .evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).backgroundColor));
    const light = await colors();
    expect(new Set(light).size).toBe(3);
    for (const sample of samples) {
      const row = page.getByTestId(`design-gallery-${sample}`);
      const values: string[] = [];
      for (const design of designs) {
        const cell = row.getByTestId(`gallery-${sample}-${design}`);
        await expect(cell).toHaveAttribute('data-design', design);
        const example = cell.getByTestId(`design-example-${sample}`);
        await expect(example).toBeVisible();
        await expect(example.getByTestId('design-example-card')).toBeVisible();
        await expect(example.locator('form, a[href], input:not([readonly]):enabled')).toHaveCount(
          0,
        );
        // Moving between fixed fills never opens an order.
        await expect(example.locator('button:enabled')).toHaveText(
          sample === 'standard' ? [copy.chartPrevious, copy.chartNext] : [],
        );
        values.push(await example.innerText());
      }
      expect(new Set(values).size, sample).toBe(1);
      expect(values[0]).toContain(
        sample === 'long' ? copy.designSampleLongTitle : copy.designSampleTitle,
      );
    }
    await toggle.click();
    await expect(toggle).toHaveText(copy.lightMode);
    const dark = await colors();
    expect(new Set(dark).size).toBe(3);
    expect(dark.every((color, index) => color !== light[index])).toBe(true);
    await expect(page.locator('html')).not.toHaveAttribute('data-design');
    await expect(gallery.locator('[data-design]')).toHaveCount(18);
    await toggle.click();
    await expect.poll(colors).toEqual(light);
  });
});
