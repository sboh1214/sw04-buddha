/**
 * One admin runs the whole service. On a database with a single admin account, every action an
 * admin approves is taken to its end through the admin routes, by that account alone: it asks, it
 * decides, and nothing waits for anyone else. A route that starts to ask for another admin fails
 * here. The worker's own steps (the open, the confirmation, the payout) and the members' trades
 * are written by the test helpers. Skips when TEST_* are unset.
 */
import { schema, settleMarketPositions } from '@buddha/db';
import {
  completeOnboarding,
  createCategory,
  createMarketMakerAccount,
  createSeedDraftMarket,
  createStartGrant,
  mintTestPairs,
  resolveMarketNow,
  testBudgetIncrease,
  withLedgerGuardsOff,
} from '@buddha/db/test';
import {
  MARKET_MAKER_HALT_AT_BP_SETTING,
  MARKET_REVIEW_CHECKLIST,
  ORDER_ACCEPTING_SETTING,
  RELEASE_SETTINGS,
  SIGNUP_ALLOWLIST_CLEAR_CONFIRMATION,
  awaitsLaunchValue,
  floorToMinute,
  type AdminClassifiableFill,
  type AdminMarket,
  type AdminModerationAction,
  type AdminTheme,
  type MarketStatus,
  type ReconciliationCorrectionDetail,
  type ReconciliationHoldDetail,
  type ReconciliationRun,
  type ReleaseSetting,
  type SeedOpeningApproveAnswer,
  type SeedOpeningPrepareAnswer,
  type SignupAllowlist,
} from '@buddha/shared';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AdminGuard } from '../auth/admin.guard.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { datedArticle } from '../test/evidence.js';
import { reviewedOpen } from '../test/review-open.js';
import { hasTestInfra } from '../test/setup-env.js';
import { openAsWorker } from '../test/worker-open.js';

const ORIGIN = 'http://localhost:3000';
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const REASON = '혼자 운영하는 관리자의 결정';
const LINK = 'https://www.bok.or.kr/portal/main/main.do';
const LIQUIDITY = {
  budgetCoin: '10000',
  maxLossCoin: '5000',
  b: 100,
  quantity: 10,
  safetyTicks: 1,
};

/** An ISO instant, `ms` from now. */
const ahead = (ms: number) => new Date(Date.now() + ms).toISOString();

describe.skipIf(!hasTestInfra)('one admin alone (integration)', () => {
  let t: TestApp;
  let admin: TestUser;
  let category: { id: number };

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t?.close(); // undefined when beforeAll timed out waiting for the file lock
  });
  beforeEach(async () => {
    await t.reset();
    admin = await signUpTestUser(t);
    await t.db
      .update(schema.profiles)
      .set({ role: 'admin' })
      .where(eq(schema.profiles.userId, admin.id));
    await completeOnboarding(t.db, { userId: admin.id });
    await t.app.get(AdminGuard).invalidate(admin.id);
    await createMarketMakerAccount(t.db);
    await datedArticle(t.db, LINK);
    category = await createCategory(t.db, { slug: 'economy', nameKo: '경제' });
  });
  afterEach(async () => {
    if (!t) return;
    // Nobody else could have decided, and nothing asked is left waiting.
    const admins = await t.db
      .select({ id: schema.profiles.userId })
      .from(schema.profiles)
      .where(eq(schema.profiles.role, 'admin'));
    expect(admins).toEqual([{ id: admin.id }]);
    for (const request of await t.db.select().from(schema.approvalRequests)) {
      expect(request).toMatchObject({
        status: 'approved',
        requestedBy: admin.id,
        decidedBy: admin.id,
      });
    }
  });

  type Method = 'GET' | 'POST' | 'PATCH' | 'PUT';
  /** The one admin's request, which must succeed: its answer's data. */
  async function send<T>(
    method: Method,
    path: string,
    payload: Record<string, unknown> = {},
    headers: Record<string, string> = {},
  ): Promise<T> {
    const res = await t.app.inject({
      method,
      url: `/api/v1/admin${path}`,
      headers: { origin: ORIGIN, cookie: admin.cookie, ...headers },
      ...(method === 'GET' ? {} : { payload: { expectedAccountId: admin.id, ...payload } }),
    });
    expect(res.statusCode, `${method} ${path} ${res.body}`).toBeLessThan(300);
    return res.json<{ data: T }>().data;
  }
  const get = <T>(path: string) => send<T>('GET', path);
  const post = <T>(path: string, payload?: Record<string, unknown>) =>
    send<T>('POST', path, payload);

  /** Every setting that waits for a decision at its launch value, then the order intake. */
  async function launch() {
    const items = await get<ReleaseSetting[]>('/release-settings');
    const after = await post<ReleaseSetting[]>('/release-settings/launch-values', {
      reason: REASON,
      settings: items
        .filter((item) => awaitsLaunchValue(item))
        .map(({ key, revision, launchValue }) => ({
          key,
          expectedRevision: revision,
          expectedValue: launchValue,
        })),
    });
    const intake = after.find((item) => item.key === ORDER_ACCEPTING_SETTING.key)!;
    await send('PATCH', `/release-settings/${intake.key}`, {
      status: 'approved',
      value: true,
      reason: REASON,
      expectedRevision: intake.revision,
    });
  }
  const issueTreasury = (amountCoin: string) =>
    send<{ treasury: { availableCoin: string } }>(
      'POST',
      '/treasury/issuances',
      { amountCoin, reason: REASON },
      { 'idempotency-key': randomUUID() },
    );

  const market = (id: string) => get<AdminMarket>(`/markets/${id}`);
  const expectStatus = async (id: string, status: MarketStatus) =>
    expect((await market(id)).status).toBe(status);

  /** A complete draft, its liquidity saved, submitted and approved: SCHEDULED. */
  async function scheduledMarket(): Promise<string> {
    const closeMs = floorToMinute(Date.now()) + 7 * DAY_MS;
    const at = (ms: number) => new Date(ms).toISOString();
    const { id } = await post<AdminMarket>('/markets', {
      title: '기준금리 3% 이하로 인하?',
      description:
        '한국은행 금융통화위원회는 해마다 여덟 번 기준금리를 정한다. 다음 결정은 사건 기한 전에 나온다.',
      backgroundLinks: [LINK],
      yesExplanation: '기준금리가 3% 이하로 내려간다.',
      noExplanation: '기준금리가 3%보다 높게 남는다.',
      yesCondition: '사건 기한까지 한국은행이 기준금리를 3% 이하로 내리면 YES.',
      noCondition: '사건 기한까지 3% 이하로 내리지 않으면 NO.',
      eventDeadline: at(closeMs + DAY_MS),
      primarySource: { name: '한국은행 보도자료', url: 'https://www.bok.or.kr' },
      judgementAsOf: '한국은행 보도자료 게시 시점 기준.',
      longDelayDays: 14,
      delayHandling: '사건이 취소되거나 연기되어 장기 지연 기한까지 발표가 없으면 무효로 판정한다.',
      categoryId: category.id,
      scheduledOpenAt: at(closeMs - 2 * DAY_MS),
      closeAt: at(closeMs),
      scheduledJudgementAt: at(closeMs + 2 * DAY_MS),
      judgementTimeZone: 'Asia/Seoul',
      tags: ['금리'],
      assignedAdminId: admin.id,
    });
    await post(`/markets/${id}/liquidity-settings`, {
      settings: LIQUIDITY,
      baseVersion: null,
      reason: REASON,
    });
    const submitted = await post<AdminMarket>(`/markets/${id}/submit`);
    expect(submitted.status).toBe('review');
    const approved = await post<AdminMarket>(`/markets/${id}/approve`, {
      requestId: submitted.review.pending!.requestId,
      version: submitted.review.contentVersion.version,
      checklist: [...MARKET_REVIEW_CHECKLIST],
      reason: REASON,
      ...reviewedOpen(null),
      expectedScheduledOpenAt: submitted.scheduledOpenAt,
    });
    expect(approved.status).toBe('scheduled');
    return id;
  }
  /** The launch, the treasury and an approved market, opened by the worker's job. */
  async function openMarket(): Promise<string> {
    await launch();
    await issueTreasury('1000000');
    const id = await scheduledMarket();
    await openAsWorker(t.db, id);
    await expectStatus(id, 'open');
    return id;
  }

  /** An onboarded member with Coin. */
  async function member(): Promise<TestUser> {
    const user = await signUpTestUser(t);
    await completeOnboarding(t.db, { userId: user.id });
    await createStartGrant(t.db, { userId: user.id, amountCoin: 10_000n });
    return user;
  }
  /** Two members trade two contracts of the market: a YES holder and a NO holder. */
  async function trade(marketId: string) {
    const yes = await member();
    const no = await member();
    const fillId = await mintTestPairs(t.db, {
      marketId,
      yesHolderId: yes.id,
      noHolderId: no.id,
      qty: 2,
    });
    return { yes, no, fillId };
  }

  const pause = async (id: string, payload: Record<string, unknown>) => {
    const paused = await post<AdminMarket>(`/markets/${id}/pause`, {
      note: '판정 기준을 확인하고 있습니다.',
      publicNoticeConfirmed: true,
      nextNoticeAt: ahead(HOUR_MS),
      ...payload,
    });
    expect(paused.status).toBe('paused');
    return paused.pause.history[0]!.id;
  };
  /** A traded market whose result came early: paused, then closed early. */
  async function closedMarket() {
    const id = await openMarket();
    const holders = await trade(id);
    const pauseId = await pause(id, {
      reason: 'early_result',
      resultPublishedAt: new Date().toISOString(),
    });
    const closed = await post<AdminMarket>(`/markets/${id}/pause-decisions`, {
      pauseId,
      path: 'early_close',
      reason: REASON,
    });
    expect(closed.status).toBe('closed');
    return { id, ...holders };
  }

  /** A judgement of the market registered, then approved. */
  async function judge(id: string, payload: Record<string, unknown>) {
    const registered = await post<AdminMarket>(`/markets/${id}/judgements`, {
      noConflictConfirmed: true,
      source: { priority: 0 },
      evidence: { links: [LINK], collectedAt: ahead(0) },
      description: '한국은행 보도자료로 확인했다.',
      ...payload,
    });
    const { requestId } = registered.judgement.pending!;
    return post<AdminMarket>(`/markets/${id}/judgements/${requestId}/approve`, {
      reason: REASON,
      eventDeadlineConfirmed: true,
      noConflictConfirmed: true,
    });
  }

  it('applies the launch values in one action, opens the order intake and issues treasury Coin', async () => {
    await launch();
    const items = await get<ReleaseSetting[]>('/release-settings');
    expect(items.filter((item) => item.status !== 'approved')).toEqual([]);
    expect(items).toHaveLength(RELEASE_SETTINGS.size);
    expect((await issueTreasury('1000')).treasury.availableCoin).toBe('1000');
  });

  it('adds numbers to the signup allowlist and clears it', async () => {
    const rows = () => t.db.select().from(schema.signupAllowlist);
    await post('/signup-allowlist', { phones: ['01012345678', '01087654321'], reason: REASON });
    expect(await rows()).toHaveLength(2);
    const { revision } = await get<SignupAllowlist>('/signup-allowlist');
    await post('/signup-allowlist/clear', {
      expectedRevision: revision,
      reason: REASON,
      confirmation: SIGNUP_ALLOWLIST_CLEAR_CONFIRMATION,
    });
    expect(await rows()).toEqual([]);
  });

  it('takes a draft through its review to an open market', async () => {
    const id = await openMarket();
    const { review } = await market(id);
    expect(review.log.map((entry) => [entry.type, entry.actor!.id])).toEqual([
      ['approved', admin.id],
      ['submitted', admin.id],
    ]);
  });

  it('cancels a scheduled market', async () => {
    await launch();
    await issueTreasury('1000000');
    const id = await scheduledMarket();
    const { statusEventId } = await market(id);
    await post(`/markets/${id}/cancel`, { statusEventId, reason: REASON });
    await expectStatus(id, 'cancelled');
  });

  it('stops, resumes and funds a bot, and stops and resumes every bot', async () => {
    const id = await openMarket();
    const operate = async (path: 'switch' | 'increase', change: Record<string, unknown>) => {
      const [bot] = await t.db
        .select({
          baseVersion: schema.markets.currentLiquidityVersion,
          generation: schema.marketMakerRuntime.controlGeneration,
        })
        .from(schema.markets)
        .innerJoin(
          schema.marketMakerRuntime,
          eq(schema.marketMakerRuntime.marketId, schema.markets.id),
        )
        .where(eq(schema.markets.id, id));
      return post<{ marketMaker: { config: { version: number; budgetCoin: string } } }>(
        `/markets/${id}/market-maker/${path}`,
        {
          baseVersion: bot!.baseVersion,
          baseControlGeneration: String(bot!.generation),
          reason: REASON,
          change,
        },
      );
    };
    await operate('switch', { action: 'stop' });
    await operate('switch', { action: 'resume' });
    const { marketMaker } = await operate('increase', testBudgetIncrease('1000'));
    expect(marketMaker.config).toMatchObject({ version: 2, budgetCoin: '11000' });

    await post('/market-makers/stop-all', { reason: REASON });
    const halt = async () =>
      (await get<ReleaseSetting[]>('/release-settings')).find(
        (item) => item.key === MARKET_MAKER_HALT_AT_BP_SETTING.key,
      )!;
    const stopped = await halt();
    expect(stopped.status).toBe('undecided');
    await post('/market-makers/resume-all', {
      reason: REASON,
      expectedRevision: stopped.revision,
    });
    expect((await halt()).status).toBe('approved');
  });

  it('requests and approves a rule supplement', async () => {
    const id = await openMarket();
    const { supplement } = await post<AdminMarket>(`/markets/${id}/supplements`, {
      baseVersion: 1,
      changes: { judgementAsOf: '한국은행 보도자료가 처음 게시된 시점 기준.' },
      reason: '기준 시점을 분명히 한다.',
      settlementImpact: '정산에 영향이 없다.',
    });
    const approved = await post<AdminMarket>(
      `/markets/${id}/supplements/${supplement.pending!.requestId}/approve`,
      { reason: REASON },
    );
    expect(approved.ruleVersion).toBe(2);
  });

  it('pauses a market and resumes it, then closes it early', async () => {
    const id = await openMarket();
    await trade(id);
    const first = await pause(id, { reason: 'basis_change' });
    await post(`/markets/${id}/pause-decisions`, {
      pauseId: first,
      path: 'resume',
      reviewResult: 'judgeable',
      reason: REASON,
    });
    await expectStatus(id, 'open');
    const second = await pause(id, { reason: 'basis_change' });
    await post(`/markets/${id}/pause-decisions`, {
      pauseId: second,
      path: 'early_close',
      reviewResult: 'not_judgeable',
      reason: REASON,
    });
    await expectStatus(id, 'closed');
  });

  it('judges a market, decides both kinds of dispute and corrects the judgement', async () => {
    const { id, yes, no } = await closedMarket();
    expect(await judge(id, { result: 'YES' })).toMatchObject({
      status: 'provisional',
      resolvedResult: 'YES',
    });
    for (const [who, decision] of [
      [yes, 'dismiss'],
      [no, 'accept'],
    ] as const) {
      const filed = await t.app.inject({
        method: 'POST',
        url: `/api/v1/markets/${id}/disputes`,
        headers: { origin: ORIGIN, cookie: who.cookie },
        payload: {
          expectedAccountId: who.id,
          judgementVersion: 1,
          links: [LINK],
          reason: '보도자료의 수치가 다릅니다.',
        },
      });
      expect(filed.statusCode, filed.body).toBeLessThan(300);
      const { disputes } = await market(id);
      const open = disputes.items.find((item) => item.status === 'pending')!;
      await post(`/markets/${id}/disputes/${open.id}/${decision}`, {
        reason: REASON,
        noConflictConfirmed: true,
      });
    }
    expect(
      await judge(id, {
        result: 'NO',
        correction: { baseVersion: 1, reason: '보도자료 정정 발표를 반영한다.' },
      }),
    ).toMatchObject({ status: 'provisional', resolvedResult: 'NO', judgementVersion: 2 });
  });

  it('confirms a judgement incident of a paid market and pays the compensation', async () => {
    const { id, no } = await closedMarket();
    await judge(id, { result: 'YES' });
    await resolveMarketNow(t.db, id);
    await t.db.update(schema.markets).set({ status: 'settling' }).where(eq(schema.markets.id, id));
    await t.db.transaction((tx) => settleMarketPositions(tx, id));
    await t.db
      .update(schema.markets)
      .set({ status: 'settled', settledAt: new Date() })
      .where(eq(schema.markets.id, id));

    const { judgementIncident } = await post<AdminMarket>(`/markets/${id}/judgement-incidents`, {
      noConflictConfirmed: true,
      correctedResult: 'NO',
      description: '정정 발표로 결과가 바뀌었다.',
      evidence: { links: [LINK], collectedAt: ahead(0) },
    });
    await post(
      `/markets/${id}/judgement-incidents/${judgementIncident.pending!.requestId}/confirm`,
      { reason: REASON, noConflictConfirmed: true },
    );
    const asked = await post<AdminMarket>(`/markets/${id}/judgement-compensations`, {
      reason: REASON,
      userReason: '판정 오류를 바로잡아 보상합니다.',
      noConflictConfirmed: true,
    });
    const { requestId } = asked.judgementIncident.compensation!.pending!;
    const paid = await post<AdminMarket>(
      `/markets/${id}/judgement-compensations/${requestId}/approve`,
      { reason: REASON, noConflictConfirmed: true },
    );
    expect(paid.judgementIncident.compensation).toMatchObject({ pending: null, paid: {} });
    // The NO holder’s two contracts, which the wrong YES left unpaid.
    const [balance] = await t.db
      .select({ ledgerCoin: schema.balances.ledgerCoin })
      .from(schema.balances)
      .where(eq(schema.balances.userId, no.id));
    expect(balance!.ledgerCoin).toBe(10_000n - 100n + 200n);
  });

  it('corrects a member’s balance and recovers the hold', async () => {
    const user = await member();
    await withLedgerGuardsOff((client) =>
      client.query('UPDATE balances SET available_coin = available_coin - 10 WHERE user_id = $1', [
        user.id,
      ]),
    );
    const run = await post<ReconciliationRun>('/reconciliation/run', {
      target: { scope: 'account', userId: user.id },
    });
    expect(run.result.passed).toBe(false);
    const results = `/reconciliation/results/${run.result.id}`;
    const { candidates } = await get<ReconciliationCorrectionDetail>(`${results}/corrections`);
    const { accountId, mode, amountCoin, snapshotKey } = candidates[0]!;
    const { requests } = await post<ReconciliationCorrectionDetail>(
      `${results}/correction-requests`,
      {
        accountId,
        mode,
        amountCoin,
        snapshotKey,
        reason: REASON,
        userReason: '잔액을 바로잡습니다.',
      },
    );
    await post(`${results}/correction-requests/${requests[0]!.id}/approve`, { reason: REASON });
    const recovered = await post<ReconciliationHoldDetail>(
      `/reconciliation/holds/${run.hold!.id}/recover`,
      { failureResultId: run.hold!.failureResultId, reason: REASON },
    );
    expect(recovered.latestResult).toMatchObject({ passed: true, source: 'recovery' });
    const [balance] = await t.db
      .select()
      .from(schema.balances)
      .where(eq(schema.balances.userId, user.id));
    expect(balance!.availableCoin).toBe(10_000n);
  });

  it('leaves a fill out of the statistics and puts it back', async () => {
    const { fillId } = await trade(await openMarket());
    for (const action of ['mark', 'clear'] as const) {
      const fill = await get<AdminClassifiableFill>(`/fills/${fillId}`);
      const written = await post<AdminClassifiableFill>(`/fills/${fillId}/classifications`, {
        action,
        baseRevision: fill.classificationRevision,
        reason: REASON,
      });
      expect(written.excluded).toBe(action === 'mark');
    }
  });

  it('restricts a member, then shortens, lifts and cancels a restriction', async () => {
    const user = await member();
    const restrict = async () =>
      (
        await send<AdminModerationAction>(
          'POST',
          `/moderation/users/${user.id}/account-restriction`,
          { reason: 'multi_account', note: '여러 계정으로 같은 시장을 거래함', days: 7 },
          { 'idempotency-key': randomUUID() },
        )
      ).id;
    const change = (id: string, kind: string, payload: Record<string, unknown> = {}) =>
      post<AdminModerationAction>(`/moderation/actions/${id}/${kind}`, {
        reason: REASON,
        ...payload,
      });
    const first = await restrict();
    await change(first, 'shorten', { endsAt: ahead(DAY_MS) });
    const lifted = await change(first, 'lift');
    expect(lifted.endChanges.map((entry) => entry.kind)).toEqual(['shorten', 'lift']);
    const cancelled = await change(await restrict(), 'cancel');
    expect(cancelled.cancelledBy).toMatchObject({ id: admin.id });
  });

  it('publishes a category, a theme with its notice and a service notice', async () => {
    const body = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '새벽에 점검합니다.' }] }],
    };
    await post('/categories', { slug: 'rates', nameKo: '금리', parentId: null });
    const theme = await post<AdminTheme>('/themes', {
      slug: 'base-rate',
      name: '기준금리',
      intro: '기준금리의 다음 결정을 모았습니다.',
    });
    const marketId = await openMarket();
    await post(`/themes/${theme.id}/markets`, { marketId });
    await post(`/themes/${theme.id}/publish`);
    await post(`/themes/${theme.id}/notices`, { title: '안내', body: '다음 결정을 추가했습니다.' });
    const { id: noticeId } = await post<{ id: string }>('/notices', { title: '점검 안내', body });
    await post(`/notices/${noticeId}/pin`);
    expect((await get<AdminTheme>(`/themes/${theme.id}`)).publishedAt).not.toBeNull();
  });

  it('prepares and approves the seed drafts in one batch', async () => {
    await launch();
    await issueTreasury('1000000');
    const drafts = [];
    for (let i = 0; i < 2; i += 1) {
      drafts.push(
        await createSeedDraftMarket(t.db, {
          createdBy: admin.id,
          categoryId: category.id,
          closeAt: new Date(floorToMinute(Date.now()) + 7 * DAY_MS),
          tags: ['시드'],
        }),
      );
    }
    const batchId = randomUUID();
    const { results } = await post<SeedOpeningPrepareAnswer>('/seed-opening/prepare', {
      batchId,
      marketIds: drafts.map((draft) => draft.id),
      scheduledOpenAt: new Date(floorToMinute(Date.now()) + HOUR_MS).toISOString(),
      settings: LIQUIDITY,
      reason: REASON,
    });
    expect(results.map((result) => result.outcome)).toEqual(['prepared', 'prepared']);
    const answer = await post<SeedOpeningApproveAnswer>(
      `/seed-opening/batches/${batchId}/approve`,
      {
        items: results.map(({ marketId, requestId }) => ({ marketId, requestId })),
        checklist: [...MARKET_REVIEW_CHECKLIST],
        reason: REASON,
      },
    );
    expect(answer.results.map((result) => result.outcome)).toEqual(['scheduled', 'scheduled']);
    for (const draft of drafts) await expectStatus(draft.id, 'scheduled');
  });
});
