import type { APIRequestContext, APIResponse } from '@playwright/test';
import type {
  AdminMarketMaker,
  AdminMarketMakerMetrics,
  AdminMarketMakerMetricsListItem,
  Market,
  MarketMakerControlWrite,
  OrderBook,
  PriceSeries,
} from '@buddha/shared';
import { copy } from '../src/copy';
import {
  TEST_MARKET_LIQUIDITY,
  accountIdOf,
  adminAccount,
  createDraftMarket,
  documentSurvived,
  expect,
  markDocument,
  openThroughReview,
  setMarketLiquidity,
  signIn,
  subscribed,
  test,
} from './helpers';

async function dataOf<T>(response: APIResponse): Promise<T> {
  expect(response.ok(), `Expected successful ${new URL(response.url()).pathname}`).toBe(true);
  return ((await response.json()) as { data: T }).data;
}

test('관리자 실행 관측은 미배정과 실제 개장을 구분하고 공개 API·SSR에는 나오지 않는다 @market-maker-quotes', async ({
  page,
  admin,
  request,
}) => {
  const market = await createDraftMarket(admin, { liquidity: false });
  const path = `/api/v1/admin/markets/${market.id}/market-maker`;
  const before = await dataOf<AdminMarketMaker>(await admin.get(path));
  expect(before.runtime).toBeNull();
  expect(before.controlWindowOpen).toBe(false);
  expect(before.lastOpenAttempt).toBeNull();
  expect(before.readiness.blockers).toEqual(
    expect.arrayContaining(['liquidity_missing', 'not_allocated']),
  );
  await signIn(page, adminAccount.email, adminAccount.password);
  await page.goto(`/admin/markets/${market.id}`);
  const panel = page.getByTestId('market-maker-panel');
  await expect(panel).toContainText(copy.marketMakerNoRuntime);
  await expect(panel).toContainText(copy.marketMakerNotAllocated);
  await expect(panel.getByRole('button')).toHaveCount(1);

  const privateReason = `운영설정비공개근거${market.tag}`;
  await setMarketLiquidity(admin, market.id, TEST_MARKET_LIQUIDITY, privateReason);
  await openThroughReview(admin, market.id);
  await expect
    .poll(
      async () =>
        (await dataOf<AdminMarketMaker>(await admin.get(path))).runtime?.lastSuccessAt ?? null,
      { timeout: 60_000 },
    )
    .not.toBeNull();
  const opened = await dataOf<AdminMarketMaker>(await admin.get(path));
  expect(opened.runtime).not.toBeNull();
  expect(opened.controlWindowOpen).toBe(true);
  expect(opened).not.toHaveProperty('operation');
  expect(opened.openedVersion).toBe(opened.config?.version);
  expect(opened.lastOpenAttempt?.succeededAt ?? null).not.toBeNull();
  expect(opened.readiness.blockers).not.toContain('not_allocated');
  // No person has submitted an order here. The public, anonymous book must expose actual
  // two-sided aggregated liquidity, while posting alone produces no fills or displayed price.
  await expect
    .poll(async () => {
      const book = await dataOf<OrderBook>(await request.get(`/api/v1/markets/${market.id}/book`));
      return (
        book.contracts.length === 2 &&
        book.contracts.every((contract) => contract.bids.length > 0 && contract.asks.length > 0)
      );
    })
    .toBe(true);
  await page.reload();
  await expect(panel.getByTestId('market-maker-last-open')).toContainText(
    copy.marketMakerOpenSucceeded,
  );
  await expect(panel).toContainText(copy.marketMakerLastSuccess);

  const match = (url: URL) => url.pathname === path;
  await page.route(match, (route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'INTERNAL', message: 'unavailable' } }),
    }),
  );
  await panel.getByRole('button', { name: copy.retry, exact: true }).click();
  await expect(panel).toContainText(copy.adminMarketRefreshFailed);
  await expect(panel.getByTestId('market-maker-last-open')).toContainText(
    copy.marketMakerOpenSucceeded,
  );
  await page.unroute(match);

  expect((await request.get(path)).status()).toBe(401);
  const publicMarket = await dataOf<Market>(await request.get(`/api/v1/markets/${market.id}`));
  expect(publicMarket).toMatchObject({ tradeCount: 0, volumeCoin: '0', lastPrice: null });
  for (const key of [
    'config',
    'controlWindowOpen',
    'liquidity',
    'runtime',
    'stageSettings',
    'readiness',
    'lastOpenAttempt',
  ])
    expect(publicMarket).not.toHaveProperty(key);
  expect(JSON.stringify(publicMarket)).not.toContain(privateReason);
  const html = await (await request.get(`/markets/${market.slug}`)).text();
  expect(html).not.toContain(privateReason);
  expect(html).not.toContain('controlWindowOpen');
  expect(html).not.toContain('market-maker-panel');
});

async function openMarkedMarket(admin: APIRequestContext) {
  const market = await createDraftMarket(admin, { liquidity: false });
  const path = `/api/v1/admin/markets/${market.id}`;
  const root = `${path}/market-maker`;
  const expectedAccountId = await accountIdOf(admin);
  await dataOf(
    await admin.post(`${path}/liquidity-settings`, {
      data: {
        settings: TEST_MARKET_LIQUIDITY,
        m15Rules: true,
        baseVersion: null,
        expectedAccountId,
        reason: 'M15 운영 규칙이 적용된 시장의 봇 상태 확인',
      },
    }),
  );
  await openThroughReview(admin, market.id);
  const opened = await dataOf<AdminMarketMaker>(await admin.get(root));
  expect(opened.controlWindowOpen).toBe(true);
  return { market, root, expectedAccountId, opened };
}

test('체결 없이 봇 호가만 사라졌다 돌아와도 차트·거래량·참여자 수가 그대로다 @market-maker-quotes @acM15-10', async ({
  page,
  admin,
  request,
}, testInfo) => {
  expect(testInfo.config.metadata.marketMakerProfile).toBe('quotes');
  const { market, root, expectedAccountId, opened } = await openMarkedMarket(admin);
  const path = `/api/v1/markets/${market.id}`;
  const change = async (action: 'stop' | 'resume', current: AdminMarketMaker) => {
    const result = await dataOf<MarketMakerControlWrite>(
      await admin.post(`${root}/switch`, {
        data: {
          expectedAccountId,
          baseVersion: current.config!.version,
          baseControlGeneration: current.runtime!.controlGeneration,
          change: { action },
          reason: '체결이 없는 시장에서 호가 변동과 체결 기록을 구분합니다.',
        },
      }),
    );
    expect(result.marketMaker.runtime?.desiredEnabled).toBe(action === 'resume');
  };

  // First prove the real two-sided supply changed. Check both the REST
  // history and the same subscribed visitor, so neither can mask the other.
  const check = async (quoted: boolean) => {
    await expect
      .poll(
        async () => {
          const book = await dataOf<OrderBook>(await request.get(`${path}/book`));
          return (
            book.marketRejectReason === null &&
            book.contracts.length === 2 &&
            book.contracts.every(({ bids, asks }) =>
              quoted ? bids.length > 0 && asks.length > 0 : bids.length === 0 && asks.length === 0,
            )
          );
        },
        { timeout: 60_000 },
      )
      .toBe(true);
    for (const side of ['asks', 'bids']) {
      const id = `market-order-book-yes-${side}`;
      const levels = page.locator(`[data-testid^="${id}-level-"]`);
      if (quoted) await expect(levels.first()).toBeVisible();
      else {
        await expect(page.getByTestId(`${id}-empty`)).toBeVisible();
        await expect(levels).toHaveCount(0);
      }
    }
    expect(await documentSurvived(page)).toBe(true);
    await expect(page.getByTestId('market-status-badge')).toHaveText(copy.marketStatusOpen);
    await expect(page.getByTestId('probability-chart-empty')).toHaveText(copy.noFills);
    await expect(page.getByTestId('probability-chart-svg')).toHaveCount(0);
    await expect(page.getByTestId('market-probability-value')).toHaveText(copy.noFills);
    await expect(page.getByTestId('market-detail-volume')).toHaveText(
      `${copy.marketVolume} 0 Coin`,
    );
    await expect(page.getByTestId('market-detail-traders')).toHaveText(`${copy.marketTraders} 0`);
    expect(await dataOf<Market>(await request.get(path))).toMatchObject({
      status: 'open',
      tradeCount: 0,
      volumeCoin: '0',
      traderCount: 0,
      lastPrice: null,
      lastFillAt: null,
    });
    expect(await dataOf(await request.get(`${path}/fills`))).toEqual([]);
    expect(
      await dataOf<PriceSeries>(await request.get(`${path}/ticks?resolution=raw`)),
    ).toMatchObject({
      tradeCount: 0,
      points: [],
    });
  };

  const joined = subscribed(page, market.id);
  await page.goto(`/markets/${market.slug}`);
  await joined;
  await markDocument(page);
  await check(true);
  try {
    await change('stop', opened);
    await check(false);
  } finally {
    const current = await dataOf<AdminMarketMaker>(await admin.get(root));
    if (current.operation?.state === 'manual_stop') await change('resume', current);
  }
  await check(true);
});

test('봇 운영 목록에서 합계·위험과 선택한 시장의 정지·재개를 확인한다 (#428) @market-maker-quotes', async ({
  page,
  admin,
}) => {
  const { market, root, expectedAccountId, opened } = await openMarkedMarket(admin);
  await signIn(page, adminAccount.email, adminAccount.password);
  const reads: string[] = [];
  page.on('request', (req) => {
    const path = new URL(req.url()).pathname;
    if (req.method() === 'GET' && path.endsWith('/market-maker')) reads.push(path);
  });
  await page.goto('/admin/market-makers');
  const limits = page.getByTestId('maker-console-limits');
  for (const key of ['fundedMarkets', 'allocatedCoin', 'reservedLossCoin', 'lossBudgetCoin']) {
    await expect(limits.getByTestId(`maker-limit-${key}`)).toBeVisible();
  }
  const row = page.getByTestId(`maker-metrics-market-${market.id}`);
  const meter = row.getByTestId('maker-console-meter');
  await expect(meter.getByRole('meter')).toBeVisible();
  for (const tick of ['70%', '90%']) await expect(meter).toContainText(tick);
  await expect(row.getByTestId('maker-console-orders')).toBeVisible();
  await expect(row.getByTestId('maker-console-inventory')).toBeVisible();
  expect(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth + 1)).toBe(true);
  expect(reads).toEqual([]);
  let generation = opened.runtime!.controlGeneration;
  for (const action of ['stop', 'resume']) {
    await row.getByTestId(`maker-console-${action}`).click();
    await expect(page.getByTestId('maker-console-target')).toContainText(market.title);
    const confirm = page.getByTestId('maker-control-request-dialog-confirm');
    await expect(confirm).toBeDisabled();
    const reason = `목록에서 선택한 봇의 상태 확인 ${action}`;
    await page.getByTestId('maker-control-reason').fill(reason);
    const write = page.waitForResponse(
      (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === `${root}/switch`,
    );
    await confirm.click();
    const response = await write;
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON()).toEqual({
      expectedAccountId,
      baseVersion: opened.config!.version,
      baseControlGeneration: generation,
      change: { action },
      reason,
    });
    generation = String(BigInt(generation) + 1n);
    await expect(page.getByTestId('maker-control-request-dialog')).toBeHidden();
    if (action === 'stop')
      await expect(row.getByTestId('market-maker-state')).toHaveText('수동 중지');
  }
  await expect(row.getByTestId('maker-console-stop')).toBeEnabled();
  expect(new Set(reads)).toEqual(new Set([root]));
  await expect(page).toHaveURL('/admin/market-makers');
});

test('앞선 정지 응답이 늦어도 새 재개 사유를 유지하고 권한 거절 시에는 폐기한다 (#428) @market-maker-quotes', async ({
  page,
  admin,
}) => {
  const market = await createDraftMarket(admin);
  await openThroughReview(admin, market.id);
  const root = `/api/v1/admin/markets/${market.id}/market-maker`;
  const opened = await dataOf<AdminMarketMaker>(await admin.get(root));
  expect(opened.operation).toBeUndefined();
  expect(opened.controlWindowOpen).toBe(true);
  await signIn(page, adminAccount.email, adminAccount.password);
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let sent = false;
  await page.route(
    (url) => url.pathname === `${root}/switch`,
    async (route) => {
      if (sent)
        return route.fulfill({
          status: 403,
          json: { error: { code: 'FORBIDDEN', message: 'role revoked' } },
        });
      sent = true;
      const response = await route.fetch();
      await gate;
      return route.fulfill({ response });
    },
  );
  await page.goto('/admin/market-makers');
  const row = page.getByTestId(`maker-metrics-market-${market.id}`);
  const confirm = page.getByTestId('maker-control-request-dialog-confirm');
  const reason = page.getByTestId('maker-control-reason');
  const resume = row.getByTestId('maker-console-resume');
  try {
    await row.getByTestId('maker-console-stop').click();
    await reason.fill('목록이 먼저 정지를 확인합니다.');
    await confirm.click();
    // The regular console polls see the committed stop while the POST is held.
    await expect(resume).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('maker-console-check-cancel').click();
    await resume.click();
    const draft = '새 확인창에 입력한 사유입니다.';
    await reason.fill(draft);
    const refreshed = page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/v1/admin/market-makers/overview',
    );
    release();
    await refreshed;
    await expect(reason).toHaveValue(draft);
    await confirm.click();
    await expect(page.getByText(copy.adminOnly, { exact: true })).toBeVisible();
    await expect(reason).toHaveCount(0);
    // Next links remount the screen without replacing the browser cache.
    // A denied POST must outlive the dialog and its zero-lifetime detail.
    const nav = page.getByTestId('admin-nav');
    await nav.getByRole('link', { name: copy.adminMarkets, exact: true }).click();
    await expect(page).toHaveURL('/admin/markets');
    await nav.getByRole('link', { name: copy.adminMarketMakers, exact: true }).click();
    await expect(page).toHaveURL('/admin/market-makers');
    await expect(page.getByText(copy.adminOnly, { exact: true })).toBeVisible();
    await expect(row).toHaveCount(0);
    await expect(page.getByTestId('maker-console-limits')).toHaveCount(0);
    await page.getByRole('button', { name: copy.retry, exact: true }).click();
    await resume.click();
    await expect(reason).toHaveValue('');
    await expect(confirm).toBeDisabled();
    await page.getByTestId('maker-control-request-dialog-cancel').click();

    // The row still says OPEN at the instant a legacy bot's control
    // deadline passes. Only the private detail sees the new DB time.
    await page.route(
      (url) => url.pathname === root,
      async (route) => {
        const response = await route.fetch();
        const body = (await response.json()) as { data: AdminMarketMaker };
        body.data.controlWindowOpen = false;
        await route.fulfill({ response, json: body });
      },
    );
    await resume.click();
    await expect(page.getByTestId('maker-console-check')).toContainText(copy.makerSwitchChanged);
    await expect(page.getByTestId('maker-console-check-confirm')).toBeDisabled();
    await expect(reason).toHaveCount(0);
  } finally {
    release();
  }
});

test('보호 중인 시장에서 시험을 승인하고 통과한 뒤 확대한다 (#428) @market-maker-quotes', async ({
  page,
  admin,
}) => {
  const { market, root, expectedAccountId, opened } = await openMarkedMarket(admin);
  const { config, runtime } = opened;
  if (!config || !runtime) throw new Error('Expected an allocated M15 market');
  const incidentKey = 'd'.repeat(64);
  const now = Date.now();
  const maker: AdminMarketMaker = {
    ...opened,
    config: { ...config, trialCap: 5 },
    runtime: { ...runtime },
    operation: { state: 'protected', fault: null, trialRequired: true, incidentKey },
    operationAsOf: new Date(now).toISOString(),
  };
  const posts: unknown[] = [];
  await signIn(page, adminAccount.email, adminAccount.password);
  // Only simulate the protected incident and its successful observation on this page.
  await page.route(
    (url) => url.pathname === '/api/v1/admin/market-makers',
    async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { data: AdminMarketMakerMetricsListItem[] };
      const item = body.data.find((r) => r.marketId === market.id)!;
      expect(item.controlWindowOpen).toBe(true);
      item.operation = maker.operation;
      item.operationControlGeneration = maker.runtime!.controlGeneration;
      item.runtime!.controlGeneration = maker.runtime!.controlGeneration;
      item.asOf = maker.operationAsOf!;
      await route.fulfill({ response, json: body });
    },
  );
  await page.route(
    (url) => url.pathname === root,
    (route) => route.fulfill({ json: { data: maker } }),
  );
  for (const action of ['trial', 'trial/expand']) {
    await page.route(
      (url) => url.pathname === `${root}/${action}`,
      (route) => {
        posts.push(route.request().postDataJSON());
        maker.runtime!.controlGeneration = String(BigInt(maker.runtime!.controlGeneration) + 1n);
        maker.operationAsOf = new Date(now + posts.length).toISOString();
        maker.operation =
          action === 'trial'
            ? {
                state: 'trial',
                fault: null,
                trialRequired: false,
                trial: {
                  limitQty: 5,
                  filledQty: 5,
                  liveQty: 0,
                  remainingQty: 0,
                  observation: {
                    status: 'passed',
                    startedAt: new Date(now).toISOString(),
                    deadline: new Date(now + 60_000).toISOString(),
                    minQty: 10,
                    biasBp: 4000,
                    totalQty: '10',
                    netQty: '0',
                    windowSeconds: 60,
                  },
                },
              }
            : { state: null, fault: null, trialRequired: false };
        return route.fulfill({ json: { data: maker } });
      },
    );
  }
  await page.goto('/admin/market-makers');
  const row = page.getByTestId(`maker-metrics-market-${market.id}`);
  for (const action of ['trial', 'expand']) {
    const id = action === 'trial' ? 'maker-trial' : 'maker-trial-expand';
    await row.getByTestId(`maker-console-${action}`).click();
    await expect(page.getByTestId('maker-console-target')).toContainText(market.title);
    const confirm = page.getByTestId(`${id}-dialog-confirm`);
    await expect(confirm).toBeDisabled();
    await page.getByTestId(`${id}-reason`).fill(`선택한 시장의 시험 확인 ${action}`);
    await confirm.click();
    await expect(page.getByTestId(`${id}-dialog`)).toBeHidden();
  }
  const base = { expectedAccountId, baseVersion: config.version };
  expect(posts).toEqual([
    {
      ...base,
      baseControlGeneration: runtime.controlGeneration,
      incidentKey,
      reason: '선택한 시장의 시험 확인 trial',
    },
    {
      ...base,
      baseControlGeneration: String(BigInt(runtime.controlGeneration) + 1n),
      reason: '선택한 시장의 시험 확인 expand',
    },
  ]);
  await expect(row.getByTestId('maker-console-expand')).toHaveCount(0);
});

test('M15 봇의 수동 중지와 장애, 시험 공급 필요 여부는 관리자만 확인한다 (#418) @market-maker-quotes', async ({
  page,
  admin,
  request,
}) => {
  const { market, root, expectedAccountId, opened } = await openMarkedMarket(admin);
  expect(opened.operation).toEqual({ state: null, trialRequired: false, fault: null });
  const approved = await dataOf<MarketMakerControlWrite>(
    await admin.post(`${root}/switch`, {
      data: {
        expectedAccountId,
        baseVersion: opened.config!.version,
        baseControlGeneration: opened.runtime!.controlGeneration,
        change: { action: 'stop' },
        reason: '관리자가 요청한 수동 중지',
      },
    }),
  );
  expect(approved.marketMaker.operation).toEqual({
    state: 'manual_stop',
    trialRequired: false,
    fault: null,
  });

  await signIn(page, adminAccount.email, adminAccount.password);
  await page.goto('/admin/market-makers');
  const row = page.getByTestId(`maker-metrics-market-${market.id}`);
  await expect(row.getByTestId('market-maker-state')).toHaveText('수동 중지');
  await expect(row.getByTestId('market-maker-trial-required')).toHaveCount(0);
  await row.getByRole('link', { name: market.title, exact: true }).click();
  await expect(page.getByTestId('market-maker-current-metrics')).toBeVisible();
  const execution = page.getByTestId('market-maker-panel');
  await expect(execution.getByTestId('market-maker-state')).toHaveText('수동 중지');
  await expect(page.getByTestId('market-maker-state')).toHaveCount(1);
  await expect(page.getByTestId('market-maker-trial-required')).toHaveCount(0);
  await expect(execution).not.toContainText(copy.marketMakerReady);

  // Exercise the metrics fallback with a browser-only retry-exhaustion fixture.
  // Do not disrupt the shared worker or change the actual manual stop.
  await page.route(
    (url) => url.pathname === root,
    (route) =>
      route.fulfill({ status: 503, json: { error: { code: 'INTERNAL', message: 'unavailable' } } }),
  );
  await page.route(
    (url) => url.pathname === `${root}/metrics`,
    async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { data: AdminMarketMakerMetrics };
      body.data.operation = { state: 'fault', fault: 'retry_exhausted', trialRequired: true };
      await route.fulfill({ response, json: body });
    },
  );
  await page.reload();
  const metrics = page.getByTestId('market-maker-current-metrics');
  await expect(metrics.getByTestId('market-maker-state')).toHaveText('장애');
  await expect(metrics.getByTestId('market-maker-trial-required')).toHaveText('시험 공급 필요');
  await expect(metrics.getByTestId('market-maker-fault')).toHaveText(copy.marketMakerFaultRetry);
  await expect(page.getByTestId('market-maker-state')).toHaveCount(1);

  const publicMarket = await dataOf<Market>(await request.get(`/api/v1/markets/${market.id}`));
  expect(publicMarket).not.toHaveProperty('operation');
  const html = await request.get(`/markets/${market.slug}`);
  expect(html.ok()).toBe(true);
  expect(await html.text()).not.toMatch(/market-maker-operation|manual_stop|trialRequired/);
});

// A real incident would require changing the shared trial standard and inducing a worker fault.
// Only this authenticated page sees those two private reads and the trial response. The market,
// sign-in, controls page and anonymous API/SSR below use the regular quotes fixture.
test('장애가 바뀌면 시험 공급을 다시 승인하고 사용량은 관리자만 확인한다 (#420) @market-maker-quotes', async ({
  page,
  admin,
  request,
}) => {
  const { market, root, expectedAccountId, opened } = await openMarkedMarket(admin);
  const metrics = await dataOf<AdminMarketMakerMetrics>(await admin.get(`${root}/metrics`));
  const { config, runtime } = opened;
  if (!config || !runtime) throw new Error('Expected an allocated M15 market');
  const first = 'a'.repeat(64);
  const next = 'b'.repeat(64);
  const time = Date.now();
  const posts: unknown[] = [];
  const maker: AdminMarketMaker = {
    ...opened,
    config: { ...config, trialCap: 5 },
    runtime: { ...runtime, desiredEnabled: false, state: 'stopped', reason: 'retry_exhausted' },
    operationAsOf: new Date(time).toISOString(),
    operation: {
      state: 'fault',
      fault: 'retry_exhausted',
      trialRequired: true,
      incidentKey: first,
    },
  };
  await signIn(page, adminAccount.email, adminAccount.password);
  await page.route(
    (url) => url.pathname === root,
    (route) => route.fulfill({ json: { data: maker } }),
  );
  await page.route(
    (url) => url.pathname === `${root}/metrics`,
    (route) =>
      route.fulfill({
        json: { data: { ...metrics, asOf: maker.operationAsOf, operation: maker.operation } },
      }),
  );
  await page.route(
    (url) => url.pathname === `${root}/trial`,
    (route) => {
      expect(route.request().method()).toBe('POST');
      posts.push(route.request().postDataJSON());
      maker.operationAsOf = new Date(time + posts.length).toISOString();
      if (posts.length === 1) {
        // A newer incident, with the same control generation, supersedes the open dialog.
        maker.operation = {
          state: 'fault',
          fault: 'retry_exhausted',
          trialRequired: true,
          incidentKey: next,
        };
        return route.fulfill({
          status: 409,
          json: {
            error: {
              code: 'MARKET_MAKER_CONTROL_NOT_ALLOWED',
              message: 'stale',
              details: { reason: 'stale' },
            },
          },
        });
      }
      maker.runtime = {
        ...runtime,
        desiredEnabled: true,
        controlGeneration: String(BigInt(runtime.controlGeneration) + 1n),
        generation: String(BigInt(runtime.generation) + 1n),
        state: 'waiting',
        reason: null,
      };
      maker.operation = {
        state: 'trial',
        fault: null,
        trialRequired: false,
        trial: { limitQty: 5, filledQty: 0, liveQty: 0, remainingQty: 5 },
      };
      const committed = structuredClone(maker);
      // The next read after approval sees three fills, with the last two contracts still live.
      maker.operationAsOf = new Date(time + 3).toISOString();
      maker.operation.trial = { limitQty: 5, filledQty: 3, liveQty: 2, remainingQty: 0 };
      return route.fulfill({ json: { data: committed } });
    },
  );

  await page.goto(`/admin/markets/${market.id}`);
  await expect(page.getByTestId('market-maker-trial-required')).toHaveText(
    copy.marketMakerTrialRequired,
  );
  await expect(page.getByTestId('maker-control-open-resume')).toBeDisabled();
  const open = page.getByTestId('maker-trial-open');
  const dialog = page.getByTestId('maker-trial-dialog');
  const reason = dialog.getByTestId('maker-trial-reason');
  const confirm = dialog.getByTestId('maker-trial-dialog-confirm');
  const approval = {
    expectedAccountId,
    baseVersion: config.version,
    baseControlGeneration: runtime.controlGeneration,
  };
  const privateReason = `PRIVATE_TRIAL_${market.tag}`;
  await open.click();
  await expect(dialog).toContainText(copy.makerTrialEffect);
  await expect(dialog).toContainText(`${copy.makerTrialLimit} 5${copy.unitContracts}`);
  await reason.fill('   ');
  await expect(confirm).toBeDisabled();
  await reason.fill('장애 원인 확인');
  await confirm.click();
  await expect(dialog.getByTestId('maker-trial-dialog-refusal')).toHaveText(copy.makerTrialChanged);
  await expect(reason).toBeDisabled();
  await expect(confirm).toBeDisabled();
  expect(posts).toEqual([{ ...approval, incidentKey: first, reason: '장애 원인 확인' }]);
  await dialog.getByTestId('maker-trial-dialog-cancel').click();
  await expect(dialog).toBeHidden();
  await open.click();
  await expect(reason).toHaveValue('');
  await reason.fill(privateReason);
  await confirm.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('market-maker-state')).toHaveText(copy.marketMakerTrial);
  await expect(page.getByTestId('market-maker-trial-required')).toHaveCount(0);
  await expect(open).toHaveCount(0);
  expect(posts).toHaveLength(2);
  expect(posts[1]).toEqual({ ...approval, incidentKey: next, reason: privateReason });
  const usage = page.getByTestId('market-maker-trial-usage');
  for (const [label, qty] of [
    [copy.makerTrialLimit, 5],
    [copy.makerTrialFilled, 3],
    [copy.makerTrialLive, 2],
    [copy.makerTrialRemaining, 0],
  ] as const)
    await expect(usage).toContainText(`${label} ${qty}${copy.unitContracts}`);

  expect((await request.get(root)).status()).toBe(401);
  for (const url of [
    `/api/v1/markets/${market.id}`,
    `/api/v1/markets/${market.id}/book`,
    `/markets/${market.slug}`,
  ]) {
    const response = await request.get(url);
    expect(response.ok(), url).toBe(true);
    const text = await response.text();
    expect(text).not.toMatch(
      /market-maker-trial|maker-trial-open|trialCap|trialRequired|incidentKey/,
    );
    for (const secret of [first, next, privateReason]) expect(text).not.toContain(secret);
  }
});

// Pin the server snapshots on this administrator's page so neither observation
// settings nor bot exposure are changed for the rest of the test environment.
test('시험 공급 관측을 통과해도 사유를 적고 승인해야 정상 확대한다 (#421) @market-maker-quotes', async ({
  page,
  admin,
}) => {
  const { market, root, expectedAccountId, opened } = await openMarkedMarket(admin);
  const metrics = await dataOf<AdminMarketMakerMetrics>(await admin.get(`${root}/metrics`));
  const { config, runtime } = opened;
  if (!config || !runtime) throw new Error('Expected a marked runtime');
  const posts: unknown[] = [];
  const now = Date.now();
  const observation = {
    status: 'observing' as const,
    startedAt: new Date(now).toISOString(),
    deadline: new Date(now + 60_000).toISOString(),
    totalQty: '7',
    netQty: '-1',
    minQty: 10,
    biasBp: 4000,
    windowSeconds: 60,
  };
  const trial = { limitQty: 5, filledQty: 4, liveQty: 0, remainingQty: 1, observation };
  const maker: AdminMarketMaker = {
    ...opened,
    config: { ...config, trialCap: 5 },
    operation: { state: 'trial', fault: null, trialRequired: false, trial },
    operationAsOf: new Date(now).toISOString(),
  };
  await signIn(page, adminAccount.email, adminAccount.password);
  await page.route(
    (url) => url.pathname === root,
    (route) => route.fulfill({ json: { data: maker } }),
  );
  await page.route(
    (url) => url.pathname === `${root}/metrics`,
    (route) =>
      route.fulfill({
        json: {
          data: {
            ...metrics,
            asOf: maker.operationAsOf,
            operation: maker.operation,
            operationControlGeneration: maker.runtime?.controlGeneration,
          },
        },
      }),
  );
  await page.route(
    (url) => url.pathname === `${root}/trial/expand`,
    (route) => {
      expect(route.request().method()).toBe('POST');
      posts.push(route.request().postDataJSON());
      maker.operationAsOf = new Date(now + 2).toISOString();
      maker.operation = { state: null, trialRequired: false, fault: null };
      maker.runtime = {
        ...runtime,
        controlGeneration: String(BigInt(runtime.controlGeneration) + 1n),
        generation: String(BigInt(runtime.generation) + 1n),
      };
      return route.fulfill({ json: { data: maker } });
    },
  );
  await page.goto(`/admin/markets/${market.id}`);
  const status = page.getByTestId('market-maker-trial-observation');
  const open = page.getByTestId('maker-trial-expand-open');
  await expect(status).toContainText(copy.makerTrialObserving);
  await expect(status).toContainText(`${copy.makerTrialNet} -1${copy.unitContracts}`);
  await expect(open).toHaveCount(0);
  maker.operationAsOf = new Date(now + 1).toISOString();
  maker.operation!.trial = {
    ...trial,
    filledQty: 5,
    remainingQty: 0,
    observation: { ...observation, status: 'passed', totalQty: '10', netQty: '0' },
  };
  await page
    .getByTestId('market-maker-panel')
    .getByRole('button', { name: copy.retry, exact: true })
    .click();
  await expect(status).toContainText(copy.makerTrialPassedHint);
  await expect(page.getByTestId('market-maker-trial-usage')).toContainText(
    `${copy.makerTrialRemaining} 0${copy.unitContracts}`,
  );
  await open.click();
  const dialog = page.getByTestId('maker-trial-expand-dialog');
  await expect(dialog).toContainText(copy.makerTrialExpandEffect);
  const reason = dialog.getByTestId('maker-trial-expand-reason');
  const confirm = dialog.getByTestId('maker-trial-expand-dialog-confirm');
  await reason.fill('   ');
  await expect(confirm).toBeDisabled();
  expect(posts).toEqual([]);
  await reason.fill('  체결 수량과 편향 기준 충족  ');
  await confirm.click();
  await expect(dialog).toBeHidden();
  await expect(open).toHaveCount(0);
  await expect(page.getByTestId('market-maker-trial-usage')).toHaveCount(0);
  expect(posts).toEqual([
    {
      expectedAccountId,
      baseVersion: config.version,
      baseControlGeneration: runtime.controlGeneration,
      reason: '체결 수량과 편향 기준 충족',
    },
  ]);
});
