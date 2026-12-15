import type { Page } from '@playwright/test';
import { expect } from './helpers';

type DetailTab = 'rules' | 'payout' | 'timeline' | 'discussion';

export async function expectDetailTab(page: Page, tab: DetailTab): Promise<void> {
  await expect(page.getByTestId(`market-detail-tab-${tab}`)).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByTestId(`market-detail-panel-${tab}`)).toBeVisible();
}

/** The server renders every panel. Wait for fragment handling before the first click. */
export async function selectDetailTab(page: Page, tab: DetailTab): Promise<void> {
  await expect(page.getByTestId('market-detail-tabs')).toHaveAttribute('data-ready', 'true');
  await page.getByTestId(`market-detail-tab-${tab}`).click();
  await expectDetailTab(page, tab);
}
