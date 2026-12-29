import { copy } from '../src/copy';
import { E2E_CONSENT_VERSIONS } from './consent-versions';
import { expect, expectNoSideScroll, test } from './helpers';

/**
 * The three legal documents (ADR-0176): each opens from the footer with its 시행일 under the title,
 * and its version is a page of its own (`/terms/<시행일>`, owner answer 137-2c) — a date no version
 * has is not found. The terms and the privacy item are agreed to at the version their 시행일 names
 * (#57-5), so the consent step's versions are the dates these pages show. There is one version of
 * each until the first revision after the launch, so no list of versions.
 */

const DOCUMENTS = [
  { kind: 'terms', title: copy.legalTermsTitle },
  { kind: 'privacy', title: copy.legalPrivacyTitle },
  { kind: 'refund', title: copy.legalRefundTitle },
] as const;

/** The launch day, the 시행일 of every document's first version. */
const LAUNCH_DAY = E2E_CONSENT_VERSIONS.terms;

/** `2027-01-05` as the documents write it: `2027년 1월 5일`. */
function dateText(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  return `${String(year)}년 ${String(month)}월 ${String(day)}일`;
}

test.describe('약관·방침·환불정책 (#137)', () => {
  for (const { kind, title } of DOCUMENTS) {
    test(`${title}: 시행일과 그 판의 주소`, async ({ page }) => {
      await page.goto('/');
      await page.getByTestId('site-footer').getByTestId(`footer-link-${kind}`).click();
      await expect(page).toHaveURL(`/${kind}`);
      const document = page.getByTestId(`legal-${kind}`);
      await expect(document.getByRole('heading', { level: 2, name: title })).toBeVisible();

      // The 시행일 under the title, as the consent records name it, and no list of one version.
      const shown = copy.legalEffectiveDate.replace('{date}', dateText(LAUNCH_DAY));
      await expect(document.getByTestId(`legal-${kind}-effective-date`)).toHaveText(shown);
      await expect(document.getByTestId(`legal-${kind}-past-version`)).toHaveCount(0);
      await expect(document.getByTestId(`legal-${kind}-versions`)).toHaveCount(0);
      await expectNoSideScroll(page);
      // Nor inside a table: a long address breaks rather than cutting the lines beside it.
      const cut = await document
        .locator('table')
        .evaluateAll(
          (tables) =>
            tables.filter(({ parentElement: area }) => area && area.scrollWidth > area.clientWidth)
              .length,
        );
      expect(cut).toBe(0);

      // The same version at its own address, and none at another date.
      const response = await page.goto(`/${kind}/${LAUNCH_DAY}`);
      expect(response?.status()).toBe(200);
      await expect(page.getByTestId(`legal-${kind}-effective-date`)).toHaveText(shown);
      const none = await page.goto(`/${kind}/2000-01-01`);
      expect(none?.status()).toBe(404);
    });
  }
});
