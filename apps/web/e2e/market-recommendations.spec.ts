import type { AdminMarketRecommendations, FeaturedMarkets } from '@buddha/shared';
import { formatKst } from '../src/lib/datetime';
import {
  accountIdOf,
  adminAccount,
  createOpenMarket,
  dataOf,
  expect,
  expectNoSideScroll,
  minuteIsoOf,
  signIn,
  test,
} from './helpers';

const HOUR_MS = 3_600_000;

test('관리자 한 명이 운영 추천을 지정하고 해제하면 공개 카드의 신규·마감 임박 라벨은 그대로 남는다 (#455)', async ({
  admin,
  baseURL,
  browser,
  page,
  request,
}) => {
  const market = await createOpenMarket(admin, { closeAt: minuteIsoOf(Date.now() + 12 * HOUR_MS) });
  const path = '/api/v1/admin/market-recommendations';
  const updatePath = path + '/' + market.id;
  const read = async () =>
    dataOf<AdminMarketRecommendations>(await admin.get(path + '?marketId=' + market.id));
  const featured = async () => {
    const { items } = await dataOf<FeaturedMarkets>(await request.get('/api/v1/featured-markets'));
    const slots = items.map((row) => row.operatorRecommendation?.slot);
    expect(slots).toEqual([1, 2, 3].filter((slot) => slots.includes(slot)));
    return items.filter((row) => row.id === market.id);
  };

  await signIn(page, adminAccount.email, adminAccount.password);
  await page.goto('/admin/markets/' + market.id);
  const panel = page.getByTestId('admin-market-recommendation');
  await expect(panel).toBeVisible();
  const change = async (action: 'save' | 'remove') => {
    const answer = page.waitForResponse(
      (response) =>
        response.request().method() === 'PUT' && new URL(response.url()).pathname === updatePath,
    );
    await panel.getByTestId('operator-' + action).click();
    const response = await answer;
    expect(response.status(), await response.text()).toBe(200);
    return ((await response.json()) as { data: AdminMarketRecommendations }).data;
  };
  const select = panel.getByTestId('operator-slot');
  await expect(panel.getByTestId('operator-hours')).toHaveValue('24');
  await expect(select).toHaveValue('');
  const { slots } = await read();
  // Use at most one vacant slot. A seeded home can already be full, in
  // which case this market is recommended on the card alone.
  const slot = [1, 2, 3].find((n) => !slots.some((row) => row.slot === n)) ?? null;
  if (slot !== null) await select.selectOption(String(slot));
  const visitor = await browser.newContext({ baseURL, viewport: page.viewportSize() });
  try {
    const saved = await change('save');
    expect(saved.selected?.slot).toBe(slot);
    const active = saved.selected!;
    expect(Date.parse(active.expiresAt) - Date.parse(active.startsAt)).toBe(24 * HOUR_MS);
    await expect(panel.getByTestId('operator-current')).toContainText(formatKst(active.expiresAt));
    await expectNoSideScroll(page);
    expect((await featured()).map((row) => row.operatorRecommendation?.slot)).toEqual(
      slot === null ? [] : [slot],
    );

    const search = await visitor.newPage();
    await search.goto('/search?q=' + market.tag);
    const card = search.getByTestId('market-card-' + market.id);
    const label = (key: string) => card.getByTestId('market-card-label-' + key);
    await expect(label('recommendation')).toHaveText('운영 추천');
    await expect(label('new')).toHaveText('신규');
    await expect(label('closing')).toHaveText('마감 임박');
    await expectNoSideScroll(search);

    // Reload the management screen so release uses the persisted revision.
    await page.reload();
    await expect(panel.getByTestId('operator-current')).toContainText(formatKst(active.expiresAt));
    expect((await change('remove')).selected).toBeNull();
    await expect(panel.getByTestId('operator-current')).toHaveCount(0);
    expect(await featured()).toEqual([]);
    await search.reload();
    await expect(label('new')).toHaveText('신규');
    await expect(label('closing')).toHaveText('마감 임박');
    await expect(label('recommendation')).toHaveCount(0);
  } finally {
    await visitor.close();
    // Never leave the fixture occupying a home slot after a failed assertion.
    const { selected } = await read();
    if (selected)
      await dataOf(
        await admin.put(updatePath, {
          data: {
            expectedAccountId: await accountIdOf(admin),
            expectedPlacementId: selected.id,
            recommendation: null,
          },
        }),
      );
  }
});
