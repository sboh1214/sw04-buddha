import type { APIResponse, Page, Response } from '@playwright/test';
import {
  marketBookEventSchema,
  type AdminMarketMaker,
  type MarketMakerControlWrite,
  type OrderBook,
  type ReleaseSetting,
} from '@buddha/shared';
import { copy } from '../src/copy';
import {
  test,
  expect,
  accountIdOf,
  adminAccount,
  createDraftMarket,
  documentSurvived,
  markDocument,
  openThroughReview,
  pauseMarket,
  signIn,
  TEST_MARKET_LIQUIDITY,
} from './helpers';
async function data<T>(response: APIResponse | Response): Promise<T> {
  expect(response.ok(), new URL(response.url()).pathname).toBe(true);
  return ((await response.json()) as { data: T }).data;
}
function postResponse(page: Page, path: string) {
  return page.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === path,
  );
}
async function clearToasts(page: Page) {
  await page.mouse.move(0, 0);
  await expect(page.locator('[data-scope="toast"][data-part="root"]')).toHaveCount(0);
}

type Depth = 'quoted' | 'empty';

// Only the bot trades on this fixture. YES is the default contract on both widths.
async function expectDepth(visitor: Page, expected: Depth) {
  for (const side of ['asks', 'bids']) {
    const id = `market-order-book-yes-${side}`;
    const levels = visitor.locator(`[data-testid^="${id}-level-"]`);
    const empty = visitor.getByTestId(`${id}-empty`);
    if (expected === 'quoted') {
      await expect(levels.first()).toBeVisible();
      await expect(empty).toHaveCount(0);
    } else {
      await expect(empty).toBeVisible();
      await expect(levels).toHaveCount(0);
    }
  }
}

/** Require the actual room subscription before stop. The gateway has no subscribe
 * ack, so require both transitions on that socket as well as on the same page. */
async function watchBotBook(visitor: Page, market: { id: string; slug: string }) {
  const subscription = visitor
    .waitForEvent('websocket', (socket) => socket.url().includes('EIO='))
    .then(async (socket) => {
      await socket.waitForEvent(
        'framesent',
        ({ payload }) =>
          String(payload).startsWith('42/ws,["subscribe",') && String(payload).includes(market.id),
      );
      return socket;
    });
  const [socket] = await Promise.all([subscription, visitor.goto(`/markets/${market.slug}`)]);
  await expectDepth(visitor, 'quoted');
  await markDocument(visitor);

  // Count only this visitor's GETs after initial load. Independent API polls
  // below verify the worker committed each change and never feed this page.
  let reads = 0;
  visitor.on('request', (request) => {
    if (
      request.method() === 'GET' &&
      new URL(request.url()).pathname === `/api/v1/markets/${market.id}/book`
    )
      reads++;
  });
  let depth: Depth | undefined;
  socket.on('framereceived', ({ payload }) => {
    const frame = String(payload);
    if (!frame.startsWith('42/ws,["market:book",')) return;
    const [, event] = JSON.parse(frame.slice('42/ws,'.length)) as [string, unknown];
    const parsed = marketBookEventSchema.safeParse(event);
    if (!parsed.success || parsed.data.marketId !== market.id) return;
    const yes = parsed.data.snapshot?.contracts.find((c) => c.outcome === 'YES');
    if (yes?.asks.length && yes.bids.length) depth = 'quoted';
    else if (yes && !yes.asks.length && !yes.bids.length) depth = 'empty';
  });
  return async (expected: Depth) => {
    await expect.poll(() => depth).toBe(expected);
    await expectDepth(visitor, expected);
    expect(await documentSurvived(visitor)).toBe(true);
    expect(reads).toBe(0);
  };
}

test('봇 정지·재개는 관리자 한 명이 사유를 적고 즉시 실행하며 503 뒤에도 완료가 유지된다 @market-maker-quotes', async ({
  page,
  admin,
  request,
  browser,
  baseURL,
}) => {
  const market = await createDraftMarket(admin);
  await openThroughReview(admin, market.id);
  const root = `/api/v1/admin/markets/${market.id}/market-maker`;
  const first = await accountIdOf(admin);
  await expect
    .poll(
      async () =>
        (await data<AdminMarketMaker>(await admin.get(root))).runtime?.lastSuccessAt ?? null,
      { timeout: 60_000 },
    )
    .not.toBeNull();
  await signIn(page, adminAccount.email, adminAccount.password);
  await page.goto(`/admin/markets/${market.id}`);
  const privateReason = `PRIVATE_CONTROL_${market.tag}`;
  const dialog = page.getByTestId('maker-control-dialog');
  const confirm = dialog.getByTestId('maker-control-dialog-confirm');
  const reason = dialog.getByTestId('maker-control-reason');
  const visitorContext = await browser.newContext({
    baseURL,
    viewport: page.viewportSize() ?? undefined,
  });
  try {
    const visitor = await visitorContext.newPage();
    const expectBotUpdate = await watchBotBook(visitor, market);
    await page.getByTestId('maker-control-open-stop').click();
    await expect(dialog).toContainText(copy.makerSwitchImmediate);
    await expect(confirm).toHaveText(copy.makerControlsStop);
    await expect(confirm).toBeDisabled();
    await reason.fill('   ');
    await expect(confirm).toBeDisabled();
    await reason.fill(`  ${privateReason}  `);
    const block = (url: URL) => url.pathname.startsWith(root);
    let switched = false;
    await page.route(block, (route) => {
      const req = route.request();
      if (req.method() === 'POST' && new URL(req.url()).pathname === `${root}/switch`)
        switched = true;
      return switched && req.method() === 'GET'
        ? route.fulfill({
            status: 503,
            json: { error: { code: 'INTERNAL', message: 'unavailable' } },
          })
        : route.continue();
    });
    const stop = postResponse(page, `${root}/switch`);
    await confirm.click();
    const response = await stop;
    expect(response.request().postDataJSON()).toEqual({
      expectedAccountId: first,
      baseVersion: 1,
      baseControlGeneration: '1',
      change: { action: 'stop' },
      reason: privateReason,
    });
    const saved = await data<MarketMakerControlWrite>(response);
    expect(saved.execution).toMatchObject({
      marketId: market.id,
      action: 'stop',
      beforeDesiredEnabled: true,
      afterDesiredEnabled: false,
    });
    expect(saved.marketMaker.runtime).toMatchObject({
      desiredEnabled: false,
      controlGeneration: '2',
    });
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId('maker-controls')).toContainText(copy.makerControlsReadFailed);
    await expect(page.getByTestId('market-maker-panel')).toContainText(copy.marketMakerDisabled);
    await page.unroute(block);
    await expect
      .poll(async () => {
        const book = await data<OrderBook>(await request.get(`/api/v1/markets/${market.id}/book`));
        return book.contracts.every((c) => c.bids.length === 0 && c.asks.length === 0);
      })
      .toBe(true);
    // Empty quotes still leave trading open (#122, ADR-0138).
    await expectBotUpdate('empty');
    await expect(visitor.getByTestId('market-status-badge')).toHaveText(copy.marketStatusOpen);
    const book = visitor.getByTestId('market-order-book');
    await expect(book.getByRole('heading', { level: 3 })).toHaveText([copy.yes]);
    await expect(book.getByTestId('market-order-book-no')).toHaveCount(0);
    await expect(book.getByTestId('market-order-book-reason')).toHaveCount(0);
    const narrow = (page.viewportSize()?.width ?? 0) < 768;
    await expect(visitor.getByTestId(narrow ? 'order-entry-bar' : 'order-area')).toBeVisible();
    await page.reload();
    await clearToasts(page);
    await page.getByTestId('maker-control-open-resume').click();
    await expect(confirm).toHaveText(copy.makerControlsResume);
    await expect(confirm).toBeDisabled();
    await reason.fill('재개 조건 확인');
    const resumed = postResponse(page, `${root}/switch`);
    await confirm.click();
    const restart = await resumed;
    expect(restart.request().postDataJSON()).toEqual({
      expectedAccountId: first,
      baseVersion: 1,
      baseControlGeneration: '2',
      change: { action: 'resume' },
      reason: '재개 조건 확인',
    });
    const resume = await data<MarketMakerControlWrite>(restart);
    expect(resume.execution).toMatchObject({
      marketId: market.id,
      action: 'resume',
      beforeDesiredEnabled: false,
      afterDesiredEnabled: true,
    });
    expect(resume.marketMaker.runtime).toMatchObject({
      desiredEnabled: true,
      controlGeneration: '3',
    });
    await expect(dialog).toHaveCount(0);
    await expect
      .poll(
        async () => {
          const book = await data<OrderBook>(
            await request.get(`/api/v1/markets/${market.id}/book`),
          );
          return book.contracts.every((c) => c.bids.length > 0 && c.asks.length > 0);
        },
        { timeout: 60_000 },
      )
      .toBe(true);
    await expectBotUpdate('quoted');
    const pub = await request.get(`/api/v1/markets/${market.id}`);
    const html = await (await request.get(`/markets/${market.slug}`)).text();
    for (const value of [
      privateReason,
      saved.execution.approvalId,
      resume.execution.approvalId,
      'controlGeneration',
    ]) {
      expect(await pub.text()).not.toContain(value);
      expect(html).not.toContain(value);
    }
  } finally {
    await visitorContext.close();
  }
});

test('설정과 증액은 관리자 한 명이 바로 적용하고 낡은 화면의 증액은 다시 이체하지 않는다 (#426) @market-maker-quotes', async ({
  page,
  admin,
  // Another admin sends the same increase from a screen read before it.
  otherAdmin,
}) => {
  const market = await createDraftMarket(admin);
  await openThroughReview(admin, market.id);
  const root = `/api/v1/admin/markets/${market.id}/market-maker`;
  const first = await accountIdOf(admin);
  await signIn(page, adminAccount.email, adminAccount.password);
  await page.goto(`/admin/markets/${market.id}`);
  await page.getByTestId('maker-control-open-settings').click();
  const dialog = page.getByTestId('maker-control-dialog');
  const confirm = dialog.getByTestId('maker-control-dialog-confirm');
  await expect(dialog.getByTestId('maker-control-b')).toBeDisabled();
  await expect(dialog.getByTestId('maker-control-trialCap')).toHaveValue('5');
  await dialog.getByTestId('maker-control-reason').fill('기존 곡선 보존 설정');
  await expect(confirm).toBeDisabled();
  await dialog.getByTestId('maker-control-maxLossCoin').fill('4000');
  let next = postResponse(page, `${root}/settings`);
  await confirm.click();
  const setting = await data<MarketMakerControlWrite>(await next);
  expect(setting.execution).toMatchObject({
    action: 'settings',
    beforeVersion: 1,
    afterVersion: 2,
  });
  expect(setting.marketMaker.config).toMatchObject({
    version: 2,
    b: 100,
    maxLossCoin: '4000',
    budgetCoin: '10000',
  });
  await expect(dialog).toHaveCount(0);
  await clearToasts(page);

  // The evidence, the reason and the confirmation are one admin's; the Coin moves with them.
  await page.getByTestId('maker-control-open-increase').click();
  await expect(dialog).toContainText(copy.makerSwitchImmediate);
  await dialog.getByTestId('maker-control-additionalCoin').fill('100');
  await dialog.getByTestId('maker-control-from').fill('2020-01-01T00:00');
  await dialog.getByTestId('maker-control-to').fill('2020-01-02T00:00');
  await dialog.getByTestId('maker-control-independentParticipants').fill('독립 참여');
  await dialog.getByTestId('maker-control-bidirectionalTrading').fill('양방향 확인');
  await dialog.getByTestId('maker-control-actualDemand').fill('실제 수요');
  await expect(confirm).toBeDisabled();
  await dialog.getByTestId('maker-control-reason').fill('고정 추가 예산');
  next = postResponse(page, `${root}/increase`);
  await confirm.click();
  const response = await next;
  const increase = await data<MarketMakerControlWrite>(response);
  expect(increase.execution).toMatchObject({
    action: 'increase',
    beforeVersion: 2,
    afterVersion: 3,
    additionalCoin: '100',
  });
  expect(increase.execution.ledgerEntryId).not.toBeNull();
  expect(increase.marketMaker.config).toMatchObject({
    budgetCoin: '10100',
    maxLossCoin: '4000',
    version: 3,
    b: 100,
  });
  expect(increase.marketMaker.openedVersion).toBe(1);
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('maker-controls')).toContainText('+100 Coin');

  // The same request again, and another admin's from a screen read before it: neither pays twice.
  const sent = response.request().postDataJSON() as Record<string, unknown>;
  for (const [context, expectedAccountId] of [
    [admin, first],
    [otherAdmin, await accountIdOf(otherAdmin)],
  ] as const) {
    const repeated = await context.post(`${root}/increase`, {
      data: { ...sent, expectedAccountId },
    });
    expect(repeated.status()).toBe(409);
    expect(await repeated.json()).toMatchObject({
      error: { code: 'MARKET_MAKER_CONTROL_NOT_ALLOWED', details: { reason: 'stale' } },
    });
  }
  expect((await data<AdminMarketMaker>(await admin.get(root))).config).toMatchObject({
    version: 3,
    budgetCoin: '10100',
  });
});

test('일시 중단한 시장의 민감도와 공급 상한을 따로 적용해도 거래가 재개되지 않는다 (#426) @market-maker-quotes', async ({
  page,
  admin,
}) => {
  const market = await createDraftMarket(admin);
  const path = `/api/v1/admin/markets/${market.id}`;
  await openThroughReview(admin, market.id);
  await pauseMarket(admin, market.id);
  await signIn(page, adminAccount.email, adminAccount.password);
  await page.goto(`/admin/markets/${market.id}`);
  const open = page.getByTestId('maker-control-open-settings');
  const dialog = page.getByTestId('maker-control-dialog');
  const confirm = dialog.getByTestId('maker-control-dialog-confirm');
  const apply = async () => {
    const next = postResponse(page, `${path}/market-maker/settings`);
    await confirm.click();
    const result = await data<MarketMakerControlWrite>(await next);
    await expect(dialog).toHaveCount(0);
    expect(await data(await admin.get(path))).toMatchObject({ status: 'paused' });
    return result.marketMaker;
  };
  await open.click();
  await dialog.getByTestId('maker-control-reason').fill('일시 중단 중 가격 민감도 조정');
  await dialog.getByTestId('maker-control-b').fill('120');
  const quantity = dialog.getByTestId('maker-control-quantity');
  await quantity.fill('11');
  await expect(dialog.getByTestId('maker-settings-validation')).toHaveText(copy.makerSettingsMixed);
  await expect(confirm).toBeDisabled();
  await quantity.fill(String(TEST_MARKET_LIQUIDITY.quantity));
  expect((await apply()).config).toMatchObject({ version: 2, b: 120, quantity: 10 });

  await clearToasts(page);
  await open.click();
  await expect(dialog.getByTestId('maker-control-b')).toHaveValue('120');
  await dialog.getByTestId('maker-control-supplyIncreaseCap').fill('21');
  await dialog.getByTestId('maker-control-supplyDecreaseCap').fill('13');
  await dialog.getByTestId('maker-control-trialCap').fill('4');
  await dialog.getByTestId('maker-control-reason').fill('방향별 공급 상한과 시험 공급 상한 조정');
  expect((await apply()).config).toMatchObject({
    version: 3,
    b: 120,
    supplyCaps: { increaseQty: 21, decreaseQty: 13 },
    trialCap: 4,
  });
});

// The profile shares risk settings with other tests. Only this page sees the emergency stop.
test('전체 봇 끄기는 사유와 확인이 필요하며 원장 보류로 남은 주문을 알린다 (#422) @market-maker-quotes', async ({
  page,
  admin,
}) => {
  const expectedAccountId = await accountIdOf(admin);
  await signIn(page, adminAccount.email, adminAccount.password);
  const path = '/api/v1/admin/market-makers/stop-all';
  const calls: unknown[] = [];
  await page.route(
    (url) => url.pathname === path,
    (route) => {
      expect(route.request().method()).toBe('POST');
      calls.push(route.request().postDataJSON());
      return route.fulfill({
        json: {
          data: {
            stoppedMarkets: 3,
            cancelledOrders: 24,
            heldMarkets: 1,
          },
        },
      });
    },
  );
  await page.goto('/admin/market-makers');
  const open = page.getByTestId('maker-stop-all-open');
  const dialog = page.getByTestId('maker-stop-all-dialog');
  const reason = dialog.getByTestId('maker-stop-all-reason');
  const confirm = dialog.getByTestId('maker-stop-all-dialog-confirm');
  await open.click();
  await expect(dialog).toContainText(copy.makerStopAllEffect);
  await expect(dialog).toContainText(copy.makerStopAllPolicy);
  await expect(dialog).toContainText('이미 개장한 시장의 거래와 회원 주문은 그대로 유지됩니다');
  await expect(dialog).toContainText(copy.makerResumeAll);
  await expect(confirm).toBeDisabled();
  await reason.fill('임시 사유');
  await dialog.getByTestId('maker-stop-all-dialog-cancel').click();
  await expect(dialog).toHaveCount(0);
  await open.click();
  await expect(reason).toHaveValue('');
  await reason.fill('   ');
  await expect(confirm).toBeDisabled();
  await reason.fill('  전체 봇 점검  ');
  expect(calls).toEqual([]);
  await confirm.click();
  const receipt = page.getByTestId('maker-stop-all-result');
  await expect(receipt).toContainText(copy.makerStopAllHeld);
  await expect(receipt).toContainText(
    '주문을 정리한 시장 3개 · 취소·만료된 봇 주문 24건 · 원장 보류로 주문이 남은 시장 1개',
  );
  await expect(receipt.getByRole('link', { name: copy.adminAuditFailures })).toHaveAttribute(
    'href',
    '/admin/audit-failures',
  );
  await expect(dialog).toHaveCount(0);
  expect(calls).toEqual([{ expectedAccountId, reason: '전체 봇 점검' }]);
});

// Only this page sees every bot stopped, and only it is answered: the profile's risk stages stand.
test('전체 봇이 꺼져 있으면 그 옆에서 관리자 한 명이 사유를 적어 다시 켜고 되돌린 비율과 남은 미정 항목을 본다 @market-maker-quotes', async ({
  page,
  admin,
}) => {
  const expectedAccountId = await accountIdOf(admin);
  await signIn(page, adminAccount.email, adminAccount.password);
  const stoppedAt = '2026-12-16T01:02:03.456Z';
  const revision = `${stoppedAt}/2`;
  await page.route(
    (url) => url.pathname === '/api/v1/admin/release-settings',
    async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { data: ReleaseSetting[] };
      body.data = body.data.map((item) =>
        item.key === 'market_maker.halt_at_bp'
          ? { ...item, status: 'undecided', value: null, updatedAt: stoppedAt, revision }
          : item,
      );
      return route.fulfill({ response, json: body });
    },
  );
  const calls: unknown[] = [];
  await page.route(
    (url) => url.pathname === '/api/v1/admin/market-makers/resume-all',
    (route) => {
      calls.push(route.request().postDataJSON());
      return route.fulfill({
        json: {
          data: {
            haltAtBp: 9000,
            status: 'approved',
            settings: { status: 'undecided', keys: ['market_maker.reduce_at_bp'] },
          },
        },
      });
    },
  );
  await page.goto('/admin/market-makers');
  await expect(page.getByTestId('maker-all-stopped')).toHaveText(copy.makerAllStopped);
  await page.getByTestId('maker-resume-all-open').click();
  const dialog = page.getByTestId('maker-resume-all-dialog');
  await expect(dialog).toContainText(copy.makerResumeAllEffect);
  await expect(dialog).toContainText(copy.makerResumeAllPolicy);
  const confirm = dialog.getByTestId('maker-resume-all-dialog-confirm');
  await expect(confirm).toBeDisabled();
  await dialog.getByTestId('maker-resume-all-reason').fill('  점검 완료  ');
  expect(calls).toEqual([]);
  await confirm.click();
  const receipt = page.getByTestId('maker-resume-all-result');
  await expect(receipt).toContainText('9,000bp');
  await expect(receipt).toContainText('마켓메이커 축소 시작 비율');
  await expect(dialog).toHaveCount(0);
  expect(calls).toEqual([{ expectedAccountId, reason: '점검 완료', expectedRevision: revision }]);
});
