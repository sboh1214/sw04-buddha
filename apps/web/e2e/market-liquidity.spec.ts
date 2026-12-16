import type { APIRequestContext, APIResponse, Page } from '@playwright/test';
import {
  type AdminMarket,
  type LiquidityPreset,
  liquidityPresetSchema,
  type Market,
  type MarketLiquiditySettings,
  type ReleaseSetting,
  formatCoin,
} from '@buddha/shared';
import { copy } from '../src/copy';
import {
  REVIEW_CHECKLIST,
  TEST_MARKET_LIQUIDITY,
  accountIdOf,
  adminAccount,
  createDraftMarket,
  expect,
  secondAdminAccount,
  setMarketLiquidity,
  signIn,
  submitRefusedItems,
  test,
  workerProbeDisabled,
} from './helpers';

async function dataOf<T>(response: APIResponse): Promise<T> {
  const body = await response.text();
  expect(response.ok(), `${response.url()} -> ${response.status()} ${body}`).toBe(true);
  return (JSON.parse(body) as { data: T }).data;
}
const presetsPath = '/api/v1/admin/liquidity-presets';
const pathOf = (id: string) => `/api/v1/admin/markets/${id}`;
const read = (admin: APIRequestContext, id: string) =>
  admin.get(pathOf(id)).then(dataOf<AdminMarket>);

async function fillSettings(page: Page, settings: MarketLiquiditySettings, reason: string) {
  for (const [field, value] of Object.entries(settings)) {
    await page.getByTestId(`market-liquidity-input-${field}`).fill(String(value));
  }
  await page.getByTestId('market-liquidity-reason').fill(reason);
}
function saveResponse(page: Page, id: string) {
  return page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === `${pathOf(id)}/liquidity-settings`,
  );
}

test.describe('시장별 운영 유동성 설정 (#72)', () => {
  test('최초 표준값은 상태를 함께 제안하고 늦은 조회가 직접 입력이나 저장값을 덮지 않는다', async ({
    page,
    admin,
  }) => {
    const market = await createDraftMarket(admin, { liquidity: false });
    await signIn(page, adminAccount.email, adminAccount.password);
    const settingsPath = '/api/v1/admin/release-settings';
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reads = 0;
    const writes: string[] = [];
    // The selected standard owns the initial values. The delayed release
    // response supplies their labels only when the values still agree.
    await page.route(
      (url) => url.pathname === presetsPath,
      async (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        const response = await route.fetch();
        const body = (await response.json()) as { data: { items: LiquidityPreset[] } };
        const standard = body.data.items.find((item) => item.standard)!;
        standard.settings = { ...standard.settings, budgetCoin: '12000', b: 1e-100 };
        await route.fulfill({ response, json: body });
      },
    );
    page.on('request', (request) => {
      if (
        request.method() !== 'GET' &&
        new URL(request.url()).pathname === `${pathOf(market.id)}/liquidity-settings`
      )
        writes.push(request.method());
    });
    await page.route(
      (url) => url.pathname === settingsPath,
      async (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        reads += 1;
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const body = (await response.json()) as { data: ReleaseSetting[] };
        // A response fixture only: no global setting changes or economic defaults in the DB.
        body.data = body.data.map((row) =>
          row.key === 'market_maker.default_budget_coin'
            ? { ...row, status: 'test', value: '12000' }
            : row.key === 'market_maker.default_b'
              ? { ...row, status: 'proposal', value: 1e-100 }
              : row,
        );
        await gate;
        await route.fulfill({ response, json: body });
      },
    );
    try {
      await page.goto(`/admin/markets/${market.id}`);
      await page.getByTestId('market-liquidity-edit').click();
      await expect(page.getByTestId('market-liquidity-defaults-loading')).toBeVisible();
      await page
        .getByRole('button', { name: copy.marketLiquidityDefaultsManual, exact: true })
        .click();
      await fillSettings(page, TEST_MARKET_LIQUIDITY, '직접 입력한 시험 설정');
      const response = page.waitForResponse((r) => new URL(r.url()).pathname === settingsPath);
      release();
      await response;
      await expect(page.getByTestId('market-liquidity-input-budgetCoin')).toHaveValue(
        TEST_MARKET_LIQUIDITY.budgetCoin,
      );
      await expect(page.getByTestId('market-liquidity-input-b')).toHaveValue(
        String(TEST_MARKET_LIQUIDITY.b),
      );
      await page.getByTestId('market-liquidity-dialog-cancel').click();
      expect(writes).toEqual([]);
      expect((await read(admin, market.id)).liquidity.current).toBeNull();
      await page.getByTestId('market-liquidity-edit').click();
      await expect(page.getByTestId('market-liquidity-input-budgetCoin')).toHaveValue('12000');
      await expect(page.getByTestId('market-liquidity-input-b')).toHaveValue('1e-100');
      await expect(page.getByTestId('market-liquidity-default-budgetCoin')).toContainText('시험값');
      await expect(page.getByTestId('market-liquidity-default-b')).toContainText('설계 제안');
      await expect(page.getByTestId('market-liquidity-input-maxLossCoin')).toHaveValue('');
      await expect(page.getByTestId('market-liquidity-dialog-confirm')).toBeDisabled();
      await fillSettings(page, TEST_MARKET_LIQUIDITY, '표준값과 구분해 저장하는 시험 설정');
      const saved = saveResponse(page, market.id);
      await page.getByTestId('market-liquidity-dialog-confirm').click();
      expect((await saved).status()).toBe(200);
      await expect(page.getByTestId('market-liquidity-dialog')).toHaveCount(0);
      const readCount = reads;
      await page.getByTestId('market-liquidity-edit').click();
      await expect(page.getByTestId('market-liquidity-input-budgetCoin')).toHaveValue(
        TEST_MARKET_LIQUIDITY.budgetCoin,
      );
      await expect(page.getByTestId('market-liquidity-defaults')).toHaveCount(0);
      expect(reads).toBe(readCount);
      expect(writes).toEqual(['POST']);
    } finally {
      release();
    }
  });

  test('명시적 두 버전과 검수 잠금, 승인 뒤 개장 버전을 보존하고 공개 API·SSR에는 싣지 않는다', async ({
    page,
    admin,
    browser,
    baseURL,
    request,
  }) => {
    // #404 (M15-D11): the approval below opens on 즉시, which the worker's open job carries out —
    // not the approval's own write — so the suite waits on a worker.
    test.skip(workerProbeDisabled(), 'WORKER_HEALTH_PORT=0: no worker probe to wait on');
    const market = await createDraftMarket(admin, { liquidity: false });
    expect(await submitRefusedItems(admin, market.id)).toEqual(['liquidity']);
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto(`/admin/markets/${market.id}`);
    await expect(page.getByTestId('market-review-submit')).toBeDisabled();
    await expect(page.getByTestId('market-open-items')).toContainText(copy.openItemLiquidity);
    await page.getByTestId('market-liquidity-edit').click();
    await expect(page.getByTestId('market-liquidity-dialog')).toBeVisible();
    const reason1 = `비공개유동성첫근거${market.tag}`;
    await fillSettings(page, { ...TEST_MARKET_LIQUIDITY, maxLossCoin: '10001' }, reason1);
    await expect(page.getByTestId('market-liquidity-dialog-confirm')).toBeDisabled();
    await expect(page.getByTestId('market-liquidity-error-maxLossCoin')).toHaveText(
      copy.errMarketLiquidityMaxLoss,
    );
    await page
      .getByTestId('market-liquidity-input-maxLossCoin')
      .fill(TEST_MARKET_LIQUIDITY.maxLossCoin);
    const { items } = await dataOf<{ items: LiquidityPreset[] }>(await admin.get(presetsPath));
    const standard = items.find((row) => row.standard);
    if (!standard) throw new Error('Missing standard liquidity preset');
    const firstSave = saveResponse(page, market.id);
    await page.getByTestId('market-liquidity-dialog-confirm').click();
    const first = await firstSave;
    expect(first.status()).toBe(200);
    expect(first.request().postDataJSON()).toEqual({
      settings: TEST_MARKET_LIQUIDITY,
      preset: { id: standard.id, version: standard.version },
      // Unchecked unless the admin checks it (#410, ADR-0232).
      m15Rules: false,
      baseVersion: null,
      reason: reason1,
      expectedAccountId: await accountIdOf(admin),
    });
    await expect(page.getByTestId('market-liquidity-current-version')).toContainText('1');
    await expect(page.getByTestId('market-review-submit')).toBeEnabled();

    await page.getByTestId('market-liquidity-edit').click();
    const secondSettings = { ...TEST_MARKET_LIQUIDITY, maxLossCoin: '4000' };
    const reason2 = `비공개유동성다음근거${market.tag}`;
    await fillSettings(page, secondSettings, reason2);
    const isDetail = (url: URL) => url.pathname === pathOf(market.id);
    let failedReads = 0;
    await page.route(isDetail, (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      failedReads += 1;
      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'INTERNAL', message: 'Internal error' } }),
      });
    });
    const secondSave = saveResponse(page, market.id);
    await page.getByTestId('market-liquidity-dialog-confirm').click();
    expect((await secondSave).status()).toBe(200);
    await expect(page.getByTestId('market-liquidity-current-version')).toContainText('2');
    await expect(page.getByTestId('market-liquidity-version-1')).toContainText(reason1);
    await expect(page.getByTestId('market-liquidity-version-2')).toContainText(reason2);
    await expect.poll(() => failedReads).toBeGreaterThan(0);
    await expect(page.getByTestId('liquidity-current-maxLossCoin')).toContainText('4,000');
    await page.unroute(isDetail);
    await page.reload();
    await page.getByTestId('market-review-submit').click();
    await expect(page.getByTestId('market-detail-status')).toHaveText(copy.marketStatusReview);
    // #404 (M15-D10): in review the settings stay editable, each save a new version.
    await expect(page.getByTestId('market-liquidity-edit')).toBeEnabled();
    await expect(page.getByTestId('market-liquidity-locked')).toHaveCount(0);
    // The review is one admin's (ADR-0219, superseding ADR-0122 decision 3): the admin who saved
    // the settings and submitted may approve too, on the 질문 검토 화면 (#403, ADR-0225), whose
    // 운영 설정 says the version and budget A saved. Another admin approves below all the same.
    await page.getByTestId('market-review-screen-link').click();
    await expect(page).toHaveURL(`/admin/markets/reviews/${market.id}`);
    await expect(page.getByTestId('market-operations-bot-version')).toContainText('v2');
    await expect(page.getByTestId('market-operations-budget')).toContainText(
      formatCoin(BigInt(secondSettings.budgetCoin)),
    );
    await expect(page.getByTestId('market-review-approve')).toBeEnabled();

    const reviewer = await browser.newContext({ baseURL, viewport: page.viewportSize() });
    try {
      const reviewPage = await reviewer.newPage();
      await signIn(reviewPage, secondAdminAccount.email, secondAdminAccount.password);
      await reviewPage.goto(`/admin/markets/reviews/${market.id}`);
      await reviewPage.getByTestId('market-review-approve').click();
      const approval = reviewPage.getByTestId('market-review-approve-dialog');
      for (const item of REVIEW_CHECKLIST)
        await approval.getByTestId(`market-review-check-${item}`).click();
      await approval
        .getByTestId('market-review-approve-reason')
        .fill(`유동성과 규칙을 확인했습니다 ${market.tag}`);
      // Its scheduled open has passed: the 공개 방식 opens on 즉시 (#404, M15-D11), which the
      // worker's open job carries out at once — no longer the approval's own write.
      await expect(approval.getByTestId('market-review-open-immediate')).toHaveAttribute(
        'data-state',
        'checked',
      );
      await approval.getByTestId('market-review-approve-dialog-confirm').click();
      await expect(reviewPage.getByTestId('market-review-screen-status')).toHaveText(
        copy.marketStatusOpen,
        { timeout: 30_000 },
      );
      expect(
        await reviewPage.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      ).toBe(true);
      await reviewPage.getByTestId('market-review-screen-detail-link').click();
      await expect(reviewPage.getByTestId('market-detail-status')).toHaveText(
        copy.marketStatusOpen,
      );
      await expect(reviewPage.getByTestId('market-liquidity-edit')).toHaveCount(0);
      await expect(reviewPage.getByTestId('market-liquidity-opened-version')).toContainText('2');
      expect(
        await reviewPage.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      ).toBe(true);
    } finally {
      await reviewer.close();
    }

    const current = await read(admin, market.id);
    expect(current.liquidity.openedVersion).toBe(2);
    expect(current.liquidity.history.map((row) => row.version).sort()).toEqual([1, 2]);
    const refused = await admin.post(`${pathOf(market.id)}/liquidity-settings`, {
      data: {
        settings: TEST_MARKET_LIQUIDITY,
        baseVersion: 2,
        reason: '열린 시장 수정 거절',
        expectedAccountId: await accountIdOf(admin),
      },
    });
    expect(refused.status()).toBe(400);
    expect((await read(admin, market.id)).liquidity).toEqual(current.liquidity);
    const publicMarket = await dataOf<Market>(await request.get(`/api/v1/markets/${market.id}`));
    const html = await (await request.get(`/markets/${market.slug}`)).text();
    for (const secret of [
      'liquidity',
      'budgetCoin',
      'maxLossCoin',
      'safetyTicks',
      'm15Rules',
      'supplyCaps',
      'trialCap',
      reason1,
      reason2,
    ]) {
      expect(JSON.stringify(publicMarket)).not.toContain(secret);
      expect(html).not.toContain(secret);
    }
  });

  test("새 설정 버전에서 'M15 운영 규칙'을 고르면 그 버전에 기록되고 상세·검수 화면에서 읽기로만 보인다 (#410)", async ({
    page,
    admin,
  }) => {
    const market = await createDraftMarket(admin, { liquidity: false });
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto(`/admin/markets/${market.id}`);
    // No version yet: the card says so rather than guess the 표시.
    await expect(page.getByTestId('market-operations-m15-rules')).toContainText(
      copy.adminMarketOperationsNone,
    );
    await page.getByTestId('market-liquidity-edit').click();
    const dialog = page.getByTestId('market-liquidity-dialog');
    await expect(dialog).toBeVisible();
    const box = dialog.getByTestId('market-liquidity-m15-rules');
    await expect(box).toHaveAttribute('data-state', 'unchecked');
    await expect(dialog).toContainText(copy.marketLiquidityM15RulesHint);
    const reason1 = `M15운영규칙을고릅니다${market.tag}`;
    await fillSettings(page, TEST_MARKET_LIQUIDITY, reason1);
    await expect(dialog.getByTestId('market-liquidity-supply-caps-hint')).toHaveCount(0);
    await box.click();
    await expect(box).toHaveAttribute('data-state', 'checked');
    // #411 (ADR-0235): a marked version records the supply caps' standard values when saved.
    await expect(dialog.getByTestId('market-liquidity-supply-caps-hint')).toHaveText(
      copy.marketLiquiditySupplyCapsHint,
    );
    await expect(dialog.getByTestId('market-liquidity-trial-cap-hint')).toHaveText(
      copy.marketLiquidityTrialCapHint,
    );
    const firstSave = saveResponse(page, market.id);
    await page.getByTestId('market-liquidity-dialog-confirm').click();
    const first = await firstSave;
    expect(first.status()).toBe(200);
    expect(first.request().postDataJSON()).toMatchObject({ m15Rules: true, baseVersion: null });
    await expect(page.getByTestId('market-liquidity-current-version')).toContainText('1');
    await expect(page.getByTestId('liquidity-current-m15Rules')).toContainText(
      copy.marketLiquidityM15RulesOn,
    );
    // The suite leaves both standard values 미정 (release-settings.spec.ts): no caps, today's plan.
    await expect(page.getByTestId('liquidity-current-trialCap')).toContainText(
      copy.marketLiquidityTrialCapNone,
    );
    await expect(page.getByTestId('liquidity-current-supplyCaps')).toContainText(
      copy.marketLiquiditySupplyCapsNone,
    );
    await expect(page.getByTestId('market-operations-m15-rules')).toContainText(
      copy.marketLiquidityM15RulesOn,
    );

    // The 표시 alone is a new version: the dialog starts from the current one's, and the same
    // settings with it unchanged are refused before anything is sent.
    await page.getByTestId('market-liquidity-edit').click();
    await expect(box).toHaveAttribute('data-state', 'checked');
    const reason2 = `M15운영규칙을뺍니다${market.tag}`;
    await page.getByTestId('market-liquidity-reason').fill(reason2);
    await expect(dialog).toContainText(copy.marketLiquidityUnchanged);
    await expect(page.getByTestId('market-liquidity-dialog-confirm')).toBeDisabled();
    await box.click();
    await expect(box).toHaveAttribute('data-state', 'unchecked');
    const secondSave = saveResponse(page, market.id);
    await page.getByTestId('market-liquidity-dialog-confirm').click();
    const second = await secondSave;
    expect(second.status()).toBe(200);
    expect(second.request().postDataJSON()).toMatchObject({
      settings: TEST_MARKET_LIQUIDITY,
      m15Rules: false,
      baseVersion: 1,
    });
    await expect(page.getByTestId('market-liquidity-current-version')).toContainText('2');
    await expect(page.getByTestId('liquidity-history-2-m15Rules')).toContainText(
      copy.marketLiquidityM15RulesOff,
    );
    await expect(page.getByTestId('liquidity-history-1-m15Rules')).toContainText(
      copy.marketLiquidityM15RulesOn,
    );
    // An unmarked version has no 공급 상한 row; the marked one keeps its own.
    await expect(page.getByTestId('liquidity-history-2-supplyCaps')).toHaveCount(0);
    await expect(page.getByTestId('liquidity-history-2-trialCap')).toHaveCount(0);
    await expect(page.getByTestId('liquidity-history-1-trialCap')).toContainText(
      copy.marketLiquidityTrialCapNone,
    );
    await expect(page.getByTestId('liquidity-history-1-supplyCaps')).toContainText(
      copy.marketLiquiditySupplyCapsNone,
    );
    // The 표시 is chosen in the dialog only: nowhere else on the page.
    await expect(page.getByTestId('market-liquidity-m15-rules')).toHaveCount(0);

    // Chosen again, then submitted: the 질문 검토 화면's 운영 설정 reads it.
    await page.getByTestId('market-liquidity-edit').click();
    await box.click();
    await page.getByTestId('market-liquidity-reason').fill(`다시고릅니다${market.tag}`);
    const thirdSave = saveResponse(page, market.id);
    await page.getByTestId('market-liquidity-dialog-confirm').click();
    expect((await thirdSave).status()).toBe(200);
    await expect(page.getByTestId('market-liquidity-current-version')).toContainText('3');
    await page.getByTestId('market-review-submit').click();
    await expect(page.getByTestId('market-detail-status')).toHaveText(copy.marketStatusReview);
    await page.getByTestId('market-review-screen-link').click();
    await expect(page).toHaveURL(`/admin/markets/reviews/${market.id}`);
    await expect(page.getByTestId('market-operations-bot-version')).toContainText('v3');
    await expect(page.getByTestId('market-operations-trial-cap')).toContainText(
      copy.marketLiquidityTrialCapNone,
    );
    await expect(page.getByTestId('market-operations-m15-rules')).toContainText(
      copy.marketLiquidityM15RulesOn,
    );
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
    const stored = await read(admin, market.id);
    expect(stored.liquidity.history.map((row) => [row.version, row.m15Rules])).toEqual([
      [3, true],
      [2, false],
      [1, true],
    ]);
  });

  test('표준값 조회 실패 중에 프리셋 목록을 다시 읽어도 입력값과 직접 선택을 유지한다 (#427)', async ({
    page,
    admin,
  }) => {
    const market = await createDraftMarket(admin, { liquidity: false });
    const { items } = await dataOf<{ items: LiquidityPreset[] }>(await admin.get(presetsPath));
    const standard = items.find((row) => row.standard)!;
    const custom: LiquidityPreset = {
      ...standard,
      id: market.id,
      name: '별도 기준',
      standard: false,
      version: 1,
      createdBy: await accountIdOf(admin),
      createdAt: '2026-12-01T00:00:00.000Z',
      settings: { ...TEST_MARKET_LIQUIDITY, supplyCaps: null, trialCap: null },
    };
    await signIn(page, adminAccount.email, adminAccount.password);
    // Simulate an edit from a different tab without writing global presets.
    let version = 1;
    await page.route(
      (url) => url.pathname === presetsPath,
      (route) =>
        route.fulfill({
          json: { data: { items: [standard, { ...custom, version }] } },
        }),
    );
    await page.goto(`/admin/markets/${market.id}`);
    await page.route(
      (url) => url.pathname === '/api/v1/admin/release-settings',
      (route) =>
        route.fulfill({
          status: 429,
          json: { error: { code: 'RATE_LIMITED', message: 'busy' } },
        }),
      { times: 1 },
    );
    await page.getByTestId('market-liquidity-edit').click();
    const picker = page.getByTestId('market-liquidity-preset');
    const retry = page.getByTestId('market-liquidity-defaults-retry');
    const manual = page.getByTestId('market-liquidity-defaults-manual');
    const quantity = page.getByTestId('market-liquidity-input-quantity');
    await picker.selectOption(custom.id);
    await quantity.fill('17');
    await expect(retry).toBeEnabled();
    await expect(manual).toHaveText(copy.liquidityPresetKeepValues);
    version = 2;
    await page.getByTestId('market-liquidity-preset-refresh').click();
    await expect(picker).toHaveValue('');
    await expect(quantity).toHaveValue('17');
    await manual.click();
    await expect(picker).toHaveValue(standard.id);
    await retry.click();
    await expect(retry).toHaveCount(0);
    await expect(quantity).toHaveValue('17');
    await page.getByTestId('market-liquidity-dialog-cancel').click();
    expect((await read(admin, market.id)).liquidity.current).toBeNull();
  });

  test('프리셋으로 저장한 설정은 새 버전과 보관 뒤에도 변경 사유와 검수 경고를 유지한다 (#427)', async ({
    page,
    admin,
  }) => {
    const market = await createDraftMarket(admin, { liquidity: false });
    const operator = await accountIdOf(admin);
    const name = `지역 행사 ${market.tag}`;
    const settings = {
      ...TEST_MARKET_LIQUIDITY,
      supplyCaps: { increaseQty: 20, decreaseQty: 100 },
      trialCap: 5,
    };
    const dialog = page.getByTestId('liquidity-preset-dialog');
    const confirm = dialog.getByTestId('liquidity-preset-dialog-confirm');
    async function commit(reason: string) {
      await expect(confirm).toBeDisabled();
      await dialog.getByTestId('liquidity-preset-reason').fill(reason);
      const response = page.waitForResponse(
        (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === presetsPath,
      );
      await confirm.click();
      const saved = await response;
      expect(saved.status()).toBe(200);
      expect(saved.request().postDataJSON()).toMatchObject({ reason, expectedAccountId: operator });
      const { data } = (await saved.json()) as { data: unknown };
      await expect(dialog).toHaveCount(0);
      return liquidityPresetSchema.parse(data);
    }

    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto('/admin/market-makers#liquidity-presets');
    await page.getByTestId('liquidity-preset-create').click();
    await dialog.getByTestId('liquidity-preset-name').fill(name);
    for (const [field, value] of Object.entries(TEST_MARKET_LIQUIDITY)) {
      await dialog.getByTestId(`market-liquidity-input-${field}`).fill(String(value));
    }
    await dialog.getByTestId('liquidity-preset-increaseQty').fill('20');
    await dialog.getByTestId('liquidity-preset-decreaseQty').fill('100');
    await dialog.getByTestId('liquidity-preset-trialCap').fill('5');
    const first = await commit('지역 행사 시장의 첫 기준을 정합니다.');
    expect(first).toMatchObject({ version: 1, name, standard: false, archived: false, settings });
    const { id } = first;
    const row = page.getByTestId(`liquidity-preset-${id}`);
    await expect(row).toContainText(name);

    await page.goto(`/admin/markets/${market.id}`);
    await page.getByTestId('market-liquidity-edit').click();
    const picker = page.getByTestId('market-liquidity-preset');
    await picker.selectOption(id);
    const rules = page.getByTestId('market-liquidity-m15-rules');
    await expect(rules).toHaveAttribute('data-state', 'unchecked');
    for (const [field, value] of Object.entries(TEST_MARKET_LIQUIDITY)) {
      await expect(page.getByTestId(`market-liquidity-input-${field}`)).toHaveValue(String(value));
    }
    await expect(page.getByTestId('market-liquidity-preset-warning')).toHaveCount(0);
    await rules.click();
    await expect(page.getByTestId('market-liquidity-preset-caps')).toContainText('5계약');
    await page.getByTestId('market-liquidity-input-maxLossCoin').fill('4000');
    await expect(page.getByTestId('market-liquidity-preset-warning')).toContainText(
      copy.marketLiquidityMaxLoss,
    );
    const save = page.getByTestId('market-liquidity-dialog-confirm');
    await expect(save).toBeDisabled();
    const reason = `검토 후 이 시장만 최대 손실을 낮춥니다. ${market.tag}`;
    await page.getByTestId('market-liquidity-reason').fill(reason);
    const saving = saveResponse(page, market.id);
    await save.click();
    const saved = await saving;
    expect(saved.status()).toBe(200);
    expect(saved.request().postDataJSON()).toEqual({
      settings: { ...TEST_MARKET_LIQUIDITY, maxLossCoin: '4000' },
      preset: { id, version: 1 },
      m15Rules: true,
      reason,
      baseVersion: null,
      expectedAccountId: operator,
    });
    await expect(page.getByTestId('liquidity-current-preset-warning')).toBeVisible();
    await page.getByTestId('market-review-submit').click();
    await expect(page.getByTestId('market-detail-status')).toHaveText(copy.marketStatusReview);
    await page.getByTestId('market-review-screen-link').click();
    await expect(page.getByTestId('market-operations-preset-warning')).toHaveText(
      copy.liquidityPresetWarning,
    );
    await expect(page.getByTestId('market-operations-preset')).toContainText(reason);
    const pinned = (await read(admin, market.id)).liquidity;
    expect(pinned.current).toMatchObject({
      preset: { id, version: 1, name, deviated: true },
      reason,
      version: 1,
      maxLossCoin: '4000',
      supplyCaps: settings.supplyCaps,
      trialCap: 5,
    });

    await page.goto('/admin/market-makers#liquidity-presets');
    await row.getByTestId(`liquidity-preset-revise-${id}`).click();
    await dialog.getByTestId('market-liquidity-input-b').fill('120');
    const draftReason = '새로 읽기가 실패해도 이 근거를 보존합니다.';
    const draft = dialog.getByTestId('liquidity-preset-reason');
    await draft.fill(draftReason);
    await expect(confirm).toBeEnabled();
    // Refocus once the list is stale. The selected revision and unsaved input
    // must survive the temporary read failure, with submission disabled.
    const presets = (url: URL) => url.pathname === presetsPath;
    await page.route(presets, (route) =>
      route.fulfill({ status: 503, json: { error: { code: 'INTERNAL', message: 'unavailable' } } }),
    );
    await page.clock.setFixedTime(new Date(Date.now() + 35_000));
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    const retry = dialog.getByTestId('liquidity-preset-dialog-retry');
    await expect(retry).toBeVisible({ timeout: 15_000 });
    await expect(confirm).toBeDisabled();
    await expect(draft).toHaveValue(draftReason);
    await page.unroute(presets);
    await retry.click();
    await expect(confirm).toBeEnabled();
    await expect(draft).toHaveValue(draftReason);
    await expect(dialog.getByTestId('market-liquidity-input-b')).toHaveValue('120');
    await dialog.getByTestId('market-liquidity-input-quantity').fill('11');
    await dialog.getByTestId('liquidity-preset-reason').fill('두 묶음은 함께 변경할 수 없습니다.');
    await expect(dialog.getByTestId('liquidity-preset-dialog-refusal')).toHaveText(
      copy.liquidityPresetMixed,
    );
    await expect(confirm).toBeDisabled();
    await dialog.getByTestId('liquidity-preset-reason').clear();
    await dialog
      .getByTestId('market-liquidity-input-quantity')
      .fill(String(TEST_MARKET_LIQUIDITY.quantity));
    const second = await commit('가격 민감도만 변경합니다.');
    expect(second).toMatchObject({ id, version: 2, name, settings: { ...settings, b: 120 } });
    await expect(row).toContainText(`${copy.marketLiquidityVersion} 2`);
    await row.locator('summary').click();
    await expect(row.getByTestId(`liquidity-preset-${id}-v1`)).toContainText(first.reason);
    await expect(row.getByTestId(`liquidity-preset-${id}-v2`)).toContainText(second.reason);
    await expect(row.getByTestId(`liquidity-preset-${id}-v2`)).toContainText(operator);
    expect((await read(admin, market.id)).liquidity).toEqual(pinned);

    await row.getByTestId(`liquidity-preset-archive-${id}`).click();
    const archived = await commit('행사 종료 후 새 시장에서 제외합니다.');
    expect(archived).toMatchObject({ id, name, archived: true, settings: second.settings });
    await expect(row).toContainText(copy.liquidityPresetArchived);
    await expect(row.getByTestId(`liquidity-preset-revise-${id}`)).toHaveCount(0);
    expect((await read(admin, market.id)).liquidity).toEqual(pinned);
    await page.goto(`/admin/markets/${market.id}`);
    await expect(page.getByTestId('liquidity-history-1-preset')).toContainText(name);
    await expect(page.getByTestId('liquidity-history-1-preset-warning')).toBeVisible();
    await page.getByTestId('market-liquidity-edit').click();
    await expect(page.getByTestId('market-liquidity-dialog')).toContainText(
      copy.liquidityPresetStale,
    );
    await expect(picker.locator(`option[value="${id}"]`)).toHaveCount(0);
    await expect(page.getByTestId('market-liquidity-input-maxLossCoin')).toHaveValue('4000');
    await expect(save).toBeDisabled();
  });

  test('다른 관리자의 최신 버전을 덮지 않고 계정이 바뀐 탭의 저장을 거절한다', async ({
    page,
    admin,
    secondAdmin,
  }) => {
    const market = await createDraftMarket(admin);
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto(`/admin/markets/${market.id}`);
    await page.getByTestId('market-liquidity-edit').click();
    const settings = { ...TEST_MARKET_LIQUIDITY, maxLossCoin: '3000' };
    await fillSettings(page, settings, `먼저 열어 둔 창 ${market.tag}`);
    const changed = await setMarketLiquidity(secondAdmin, market.id, {
      ...TEST_MARKET_LIQUIDITY,
      quantity: 12,
    });
    expect(changed.liquidity.current?.version).toBe(2);
    const stale = saveResponse(page, market.id);
    await page.getByTestId('market-liquidity-dialog-confirm').click();
    expect((await stale).status()).toBe(400);
    await expect(page.getByTestId('market-liquidity-dialog-refusal')).toHaveText(
      copy.marketLiquidityStale,
    );
    await expect(page.getByTestId('market-liquidity-input-maxLossCoin')).toHaveValue('3000');
    expect((await read(admin, market.id)).liquidity).toEqual(changed.liquidity);
    await page.getByTestId('market-liquidity-dialog-cancel').click();
    await page.reload();
    await page.getByTestId('market-liquidity-edit').click();
    await fillSettings(page, settings, `다른 계정에 넘기지 않을 사유 ${market.tag}`);
    // Change only the cookie: the still-visible form belongs to the first admin.
    await page.context().addCookies((await secondAdmin.storageState()).cookies);
    const mismatched = saveResponse(page, market.id);
    await page.getByTestId('market-liquidity-dialog-confirm').click();
    const answer = await mismatched;
    expect(answer.status()).toBe(403);
    const sent = answer.request().postDataJSON() as { expectedAccountId: string };
    expect(sent.expectedAccountId).toBe(await accountIdOf(admin));
    await expect(page.getByText(copy.sessionChanged).first()).toBeVisible();
    expect((await read(admin, market.id)).liquidity).toEqual(changed.liquidity);
  });
});
