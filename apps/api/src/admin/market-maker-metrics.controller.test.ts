import {
  findLedgerAccount,
  recordMarketMakerRun,
  requestMarketMakerRefresh,
  runMarketMakerCycle,
  schema,
} from '@buddha/db';
import {
  closeTestMarket,
  completeOnboarding,
  createMarket,
  createMarketPause,
  createOpenedMarket,
  createScheduledMarket,
  createUser,
  damageActualCoinForTest,
  enterTestProtection,
  mintTestPairs,
  openOrderIntake,
  passMarketClose,
  placeTestOrder,
  setReleaseSetting,
  tradeOnce,
  testProtectionSignal,
  withLedgerGuardsOff,
} from '@buddha/db/test';
import {
  adminMarketMakerMetricsListItemSchema,
  adminMarketMakerMetricsOverviewSchema,
  adminMarketMakerMetricsSchema,
  adminMarketMakerSchema,
  orderBookSchema,
  type AdminMarketMakerOperation,
} from '@buddha/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AdminGuard } from '../auth/admin.guard.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { hasTestInfra } from '../test/setup-env.js';

const base = '/api/v1/admin/market-makers';
const detailPath = (id: string) => `/api/v1/admin/markets/${id}/market-maker/metrics`;

describe.skipIf(!hasTestInfra)('private current MM metrics (integration)', () => {
  let t: TestApp;
  let admin: TestUser;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t?.close();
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
  });
  const get = (url: string) =>
    t.app.inject({ method: 'GET', url, headers: { cookie: admin.cookie } });
  async function facts() {
    return {
      accounts: await t.db.select().from(schema.ledgerAccounts),
      ledger: await t.db.select().from(schema.ledgerEntries),
      allocations: await t.db.select().from(schema.marketMakerAllocations),
      runtime: await t.db.select().from(schema.marketMakerRuntime),
      protection: await t.db.select().from(schema.marketMakerProtectionEvents),
      settings: await t.db.select().from(schema.releaseSettings),
      holds: await t.db.select().from(schema.reconciliationHolds),
      results: await t.db.select().from(schema.reconciliationResults),
      audit: await t.db.select().from(schema.adminActions),
      supplyStates: await t.db
        .select()
        .from(schema.marketMakerSupplyStates)
        .orderBy(schema.marketMakerSupplyStates.marketId),
      supplyIntervals: await t.db
        .select()
        .from(schema.marketMakerSupplyIntervals)
        .orderBy(schema.marketMakerSupplyIntervals.id),
    };
  }

  /** What the admin surfaces answer; only `expected` differs from a bot in no special state. */
  async function expectOperation(marketId: string, expected: Partial<AdminMarketMakerOperation>) {
    const operation = {
      state: null,
      fault: null,
      trialRequired: false,
      trialCapLocked: false,
      // Nothing to approve while the market is held or paused or its assets do not add up.
      incidentKey:
        expected.trialRequired &&
        !['assets', 'ledger_failure', 'ledger_hold'].includes(expected.fault ?? '')
          ? (expect.stringMatching(/^[0-9a-f]{64}$/) as unknown)
          : null,
      protection: null,
      trial: null,
      ...expected,
    };
    const before = await facts();
    const control = await get(`/api/v1/admin/markets/${marketId}/market-maker`);
    const metrics = await get(detailPath(marketId));
    const page = await get(base);
    for (const response of [control, metrics, page])
      expect(response.statusCode, response.body).toBe(200);
    const item = page
      .json<{ data: { marketId: string }[] }>()
      .data.find((row) => row.marketId === marketId);
    expect(item).toBeDefined();
    const snapshot = adminMarketMakerSchema.parse(control.json<{ data: unknown }>().data);
    expect(adminMarketMakerMetricsListItemSchema.parse(item).runtime?.controlGeneration).toBe(
      snapshot.runtime?.controlGeneration,
    );
    for (const row of [
      snapshot,
      adminMarketMakerMetricsSchema.parse(metrics.json<{ data: unknown }>().data),
      adminMarketMakerMetricsListItemSchema.parse(item),
    ]) {
      expect(row.marketId).toBe(marketId);
      expect(row.operation).toEqual(operation);
    }
    expect(await facts()).toEqual(before);
  }

  async function expectPublicOnly(marketId: string) {
    const book = `/api/v1/markets/${marketId}/book`;
    for (const url of [`/api/v1/markets/${marketId}`, `/api/v1/markets?ids=${marketId}`, book]) {
      const response = await t.app.inject({ method: 'GET', url });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.body).toContain(marketId);
      expect(response.body).not.toMatch(
        /"(operation|operationAsOf|operationControlGeneration|controlGeneration|controlWindowOpen|trialRequired|incidentKey|trial|trialCap|fault|protected|protection|signal|manual_stop|retry_exhausted|directional_flow|decreaseOnly|makerStrategy|makerLiquidityVersion|makerGeneration|bestQuotes|stageLimits)"|PRIVATE_RUN_ERROR/,
      );
      if (url === book) {
        // #461: constrained supply is still a trading market. Only public
        // aggregate depth may inform the guidance, even on an empty book.
        const data = response.json<{ data: unknown }>().data;
        expect(data).toEqual(orderBookSchema.parse(data));
        expect(data).toMatchObject({ marketId, marketRejectReason: null });
      }
    }
  }

  it.each(['open', 'paused'] as const)(
    'ends both control windows at close while the market still reads %s',
    async (status) => {
      const { market } = await createOpenedMarket(t.db);
      const { id } = market;
      if (status === 'paused') await createMarketPause(t.db, { marketId: id, by: admin.id });
      const check = async (controlWindowOpen: boolean) => {
        const page = await get(base);
        const detail = await get(`/api/v1/admin/markets/${id}/market-maker`);
        const row = adminMarketMakerMetricsListItemSchema.parse(
          page.json<{ data: unknown[] }>().data[0],
        );
        const maker = adminMarketMakerSchema.parse(detail.json<{ data: unknown }>().data);
        expect(row).toMatchObject({ marketId: id, status, controlWindowOpen });
        expect(maker).toMatchObject({ marketId: id, controlWindowOpen });
        expect(row.operation).toEqual(maker.operation);
      };
      await check(true);
      await passMarketClose(t.db, id);
      await check(false);
    },
  );

  it('reads no special state for a market whose bot has not started yet (#418)', async () => {
    const { market } = await createScheduledMarket(t.db);
    const maker = await get(`/api/v1/admin/markets/${market.id}/market-maker`);
    const metrics = await get(detailPath(market.id));
    for (const response of [maker, metrics]) {
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json<{ data: unknown }>().data).toMatchObject({
        operation: { state: null, fault: null, trialRequired: false, trial: null },
      });
    }
    expect(
      adminMarketMakerMetricsSchema.parse(metrics.json<{ data: unknown }>().data),
    ).toMatchObject({ operationControlGeneration: null });
  });

  it('distinguishes a transient error from exhausted retries without exposing either to the public (#418)', async () => {
    const {
      market: { id: marketId },
    } = await createOpenedMarket(t.db);
    await expectOperation(marketId, {});
    for (const retryExhausted of [false, true]) {
      await t.db.transaction(async (tx) => {
        const pending = (await requestMarketMakerRefresh(tx, marketId))!;
        await recordMarketMakerRun(tx, {
          marketId,
          generation: pending.generation,
          controlGeneration: pending.controlGeneration,
          startedAt: pending.updatedAt,
          outcome: 'error',
          error: 'PRIVATE_RUN_ERROR',
          retryExhausted,
        });
      });
      await expectOperation(marketId, {
        state: 'fault',
        fault: retryExhausted ? 'retry_exhausted' : 'execution_failed',
        trialRequired: retryExhausted,
      });
      await expectPublicOnly(marketId);
    }
  });

  it('reports a protected bot while the public market stays open, then ends at closure (#418)', async () => {
    const {
      market: { id: marketId },
    } = await createOpenedMarket(t.db);
    const entry = await enterTestProtection(t.db, marketId);
    if (entry.outcome !== 'entered') throw new Error(entry.outcome);
    await expectOperation(marketId, {
      state: 'protected',
      trialRequired: true,
      // The values that caused it, against the limits in force then.
      protection: {
        reason: 'directional_flow',
        enteredAt: entry.enteredAt.toISOString(),
        signal: testProtectionSignal(),
      },
    });
    await expectPublicOnly(marketId);
    await passMarketClose(t.db, marketId);
    await closeTestMarket(t.db, marketId);
    await expectOperation(marketId, { state: 'ended' });
  });

  it('distinguishes a ledger failure pause from a reconciliation hold (#418)', async () => {
    const paused = await createOpenedMarket(t.db);
    await createMarketPause(t.db, {
      marketId: paused.market.id,
      by: admin.id,
      reason: 'ledger_failure',
    });
    await expectOperation(paused.market.id, {
      state: 'fault',
      fault: 'ledger_failure',
      trialRequired: true,
    });
    const {
      market: { id: marketId },
    } = await createOpenedMarket(t.db);
    const target = {
      scope: 'market',
      marketId,
      targetKey: `market:${marketId}`,
      userId: null,
    } as const;
    const at = new Date();
    const [failure] = await t.db
      .insert(schema.reconciliationResults)
      .values({
        ...target,
        accountId: null,
        source: 'manual',
        actorId: null,
        passed: false,
        checkedAt: at,
        ledgerCursor: 0,
        findings: [{ code: 'account_balance', expected: '1', actual: '0' }],
        facts: {},
      })
      .returning();
    await t.db.insert(schema.reconciliationHolds).values({
      ...target,
      failureResultId: failure!.id,
      startedAt: at,
    });
    await expectOperation(marketId, { state: 'fault', fault: 'ledger_hold', trialRequired: true });
  });

  it('reads an unprepared market and empty overview without allocating, repairing or defaulting N', async () => {
    const market = await createMarket(t.db);
    const before = await facts();
    const response = await get(detailPath(market.id));
    expect(response.statusCode, response.body).toBe(200);
    const detail = adminMarketMakerMetricsSchema.parse(response.json<{ data: unknown }>().data);
    expect(detail.risk.kind).toBe('unavailable');
    expect(detail.concentration.setting).toMatchObject({ status: 'undecided', value: null });
    expect(detail.concentration.YES.holders).toBeNull();
    expect(detail.concentration.YES.topShareBp).toBeNull();
    const list = await get(base);
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json<{ data: unknown[] }>().data).toEqual([]);
    const overviewResponse = await get(`${base}/overview`);
    expect(overviewResponse.statusCode, overviewResponse.body).toBe(200);
    const overview = adminMarketMakerMetricsOverviewSchema.parse(
      overviewResponse.json<{ data: unknown }>().data,
    );
    expect(overview).toMatchObject({
      marketCount: '0',
      readyCount: '0',
      complete: true,
      treasury: { status: 'uninitialized' },
    });
    for (const limit of Object.values(overview.limits)) {
      expect(limit).toMatchObject({ used: '0', cap: null, status: 'undecided', complete: true });
    }
    expect(await facts()).toEqual(before);
  });

  it('pages funded markets without duplicates while the overview covers every funded market', async () => {
    const first = await createOpenedMarket(t.db);
    const second = await createOpenedMarket(t.db);
    await createMarket(t.db); // an unallocated draft does not enlarge funded totals
    const before = await facts();
    const response = await get(`${base}?limit=1`);
    expect(response.statusCode, response.body).toBe(200);
    const page = response.json<{ data: unknown[]; meta: { nextCursor: string | null } }>();
    const item = adminMarketMakerMetricsListItemSchema.parse(page.data[0]);
    expect(page.data).toHaveLength(1);
    expect(page.meta.nextCursor).not.toBeNull();
    const nextResponse = await get(
      `${base}?limit=1&cursor=${encodeURIComponent(page.meta.nextCursor!)}`,
    );
    expect(nextResponse.statusCode, nextResponse.body).toBe(200);
    const next = nextResponse.json<{ data: unknown[]; meta: { nextCursor: string | null } }>();
    expect(next.data).toHaveLength(1);
    const nextItem = adminMarketMakerMetricsListItemSchema.parse(next.data[0]);
    for (const row of [item, nextItem]) {
      expect(row.botOrders).toEqual({ count: '0', remainingQty: '0' });
    }
    expect([item.marketId, nextItem.marketId].sort()).toEqual(
      [first.market.id, second.market.id].sort(),
    );
    expect(next.meta.nextCursor).toBeNull();
    const overviewResponse = await get(`${base}/overview`);
    const overview = adminMarketMakerMetricsOverviewSchema.parse(
      overviewResponse.json<{ data: unknown }>().data,
    );
    expect(overview).toMatchObject({
      marketCount: '2',
      readyCount: '2',
      limits: {
        fundedMarkets: { used: '2', complete: true },
        reservedLossCoin: { used: '0', complete: true },
        lossBudgetCoin: { realizedCoin: '0', reservedCoin: '0', stopped: false },
      },
      complete: true,
      missing: [],
    });
    expect(await facts()).toEqual(before);
  });

  it('keeps the projected stage in read-only admin detail and list responses (#412)', async () => {
    const { market } = await createOpenedMarket(t.db, {
      liquiditySettings: {
        budgetCoin: 10_000n,
        maxLossCoin: 1_200n,
        b: 100_000,
        quantity: 20,
        safetyTicks: 1,
      },
    });
    const before = await facts();
    const detail = await get(detailPath(market.id));
    const list = await get(base);
    expect(detail.statusCode, detail.body).toBe(200);
    expect(list.statusCode, list.body).toBe(200);
    const risk = adminMarketMakerMetricsSchema.parse(detail.json<{ data: unknown }>().data).risk;
    expect(risk).toMatchObject({
      stage: 'reduce',
      plannedWorstLossCoin: '960',
      worstLossCoin: '0',
      reservedWorstLossCoin: '0',
      utilizationBp: '0',
    });
    expect(
      adminMarketMakerMetricsListItemSchema.parse(list.json<{ data: unknown[] }>().data[0]).risk,
    ).toEqual(risk);
    expect(await facts()).toEqual(before);
    for (const url of [`/api/v1/markets/${market.id}`, `/api/v1/markets?ids=${market.id}`]) {
      const response = await t.app.inject({ method: 'GET', url });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.body).toContain(market.id);
      expect(response.body).not.toContain('plannedWorstLossCoin');
    }
  });

  it('returns only current nicknames and admin account identifiers for configured human concentration', async () => {
    const { market } = await createOpenedMarket(t.db);
    const a = (await createUser(t.db, { balanceCoin: 1_000n })).user;
    const b = (await createUser(t.db, { balanceCoin: 1_000n })).user;
    const c = (await createUser(t.db, { balanceCoin: 1_000n })).user;
    await mintTestPairs(t.db, {
      marketId: market.id,
      yesHolderId: a.id,
      noHolderId: c.id,
      qty: 3,
      yesPriceCoin: 50,
    });
    await mintTestPairs(t.db, {
      marketId: market.id,
      yesHolderId: b.id,
      noHolderId: c.id,
      qty: 1,
      yesPriceCoin: 50,
    });
    await setReleaseSetting(t.db, {
      adminId: admin.id,
      key: 'market_maker.concentration_top_n',
      value: 1,
      status: 'test',
    });
    const response = await get(detailPath(market.id));
    expect(response.statusCode, response.body).toBe(200);
    const detail = adminMarketMakerMetricsSchema.parse(response.json<{ data: unknown }>().data);
    expect(detail.concentration.YES).toMatchObject({
      totalQty: '4',
      topQty: '3',
      topShareBp: '7500',
      holders: [{ userId: a.id, qty: '3', shareBp: '7500' }],
    });
    expect(Object.keys(detail.concentration.YES.holders![0]!).sort()).toEqual([
      'nickname',
      'qty',
      'shareBp',
      'userId',
    ]);
    for (const person of [a, b, c]) expect(response.body).not.toContain(person.email);
    const publicResponse = await t.app.inject({
      method: 'GET',
      url: `/api/v1/markets/${market.id}`,
    });
    expect(publicResponse.statusCode, publicResponse.body).toBe(200);
    for (const key of ['concentration', 'risk', 'capital', 'investedCoin', 'reservedWorstLossCoin'])
      expect(publicResponse.json<{ data: Record<string, unknown> }>().data).not.toHaveProperty(key);
  });

  it('reports a damaged market as incomplete without writing an audit or hiding it as zero risk', async () => {
    const { market } = await createOpenedMarket(t.db);
    const funds = await findLedgerAccount(t.db, {
      kind: 'market_maker_funds',
      marketId: market.id,
    });
    await damageActualCoinForTest(funds!.id, 1n);
    await expectOperation(market.id, { state: 'fault', fault: 'assets', trialRequired: true });
    const before = await facts();
    const response = await get(detailPath(market.id));
    expect(response.statusCode, response.body).toBe(200);
    const detail = adminMarketMakerMetricsSchema.parse(response.json<{ data: unknown }>().data);
    expect(detail.risk).toEqual({ kind: 'inconsistent', reason: 'coin_gap' });
    const overviewResponse = await get(`${base}/overview`);
    const overview = adminMarketMakerMetricsOverviewSchema.parse(
      overviewResponse.json<{ data: unknown }>().data,
    );
    expect(overview.complete).toBe(false);
    expect(overview.limits.reservedLossCoin.complete).toBe(false);
    expect(overview.missing).toEqual([
      expect.objectContaining({ marketId: market.id, kind: 'inconsistent' }),
    ]);
    expect(await facts()).toEqual(before);
  });

  it.each(['asset_validation', 'coin_gap'] as const)(
    'keeps %s consistent across detail, list and excluded totals (#418)',
    async (reason) => {
      await openOrderIntake(t.db, { adminId: admin.id });
      const { market } = await createOpenedMarket(t.db);
      const marketId = market.id;
      const { yes } = await tradeOnce(t.db, marketId);
      if (reason === 'asset_validation') {
        await t.db
          .update(schema.positions)
          .set({ lockedQty: 1 })
          .where(eq(schema.positions.userId, yes.userId));
      } else {
        const account = await findLedgerAccount(t.db, { kind: 'market_maker_funds', marketId });
        await withLedgerGuardsOff((client) =>
          client.query(
            'UPDATE balances SET available_coin=available_coin+1,ledger_coin=ledger_coin+1 WHERE account_id=$1',
            [account!.id],
          ),
        );
        await passMarketClose(t.db, marketId);
        expect(await closeTestMarket(t.db, marketId)).toMatchObject({
          closed: true,
          status: 'closed',
        });
      }
      const before = await facts();
      const detail = await get(detailPath(marketId));
      const list = await get(base);
      const overview = await get(`${base}/overview`);
      for (const response of [detail, list, overview])
        expect(response.statusCode, response.body).toBe(200);
      const risk = { kind: 'inconsistent', reason };
      const data = adminMarketMakerMetricsSchema.parse(detail.json<{ data: unknown }>().data);
      expect(data.operation.state).toBe(reason === 'coin_gap' ? 'ended' : 'fault');
      expect(data.risk).toEqual(risk);
      expect(
        adminMarketMakerMetricsListItemSchema.parse(list.json<{ data: unknown[] }>().data[0]).risk,
      ).toEqual(risk);
      expect(
        adminMarketMakerMetricsOverviewSchema.parse(overview.json<{ data: unknown }>().data),
      ).toMatchObject({
        complete: false,
        readyCount: '0',
        totals: { fundsCoin: '0', investedCoin: '0' },
        missing: [{ marketId, ...risk }],
      });
      expect(await facts()).toEqual(before);
    },
  );

  it('returns cumulative posted facts only to admins and leaves the supply history unchanged on GET', async () => {
    await openOrderIntake(t.db, { adminId: admin.id });
    const { market } = await createOpenedMarket(t.db, {
      liquiditySettings: {
        budgetCoin: 10_000n,
        maxLossCoin: 5_000n,
        b: 100_000,
        quantity: 10,
        safetyTicks: 1,
      },
    });
    await t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId: market.id }));
    const person = (await createUser(t.db, { balanceCoin: 1_000n })).user;
    await placeTestOrder(t.db, {
      ownerId: person.id,
      marketId: market.id,
      outcome: 'YES',
      side: 'buy',
      timeInForce: 'ioc',
      limitPriceCoin: 99,
      qty: 4,
    });
    const before = await facts();
    const response = await get(detailPath(market.id));
    expect(response.statusCode, response.body).toBe(200);
    const detail = adminMarketMakerMetricsSchema.parse(response.json<{ data: unknown }>().data);
    expect(detail.period.activity).toEqual({
      basis: 'recorded_orders',
      coverage: 'complete',
      bot: { postedQty: '20', filledQty: '4', fillBp: '2000' },
      humanIoc: { orders: '1', filledOrders: '1', fillBp: '10000' },
      humanUnfilled: { assets: '0', noQuote: '0', priceLimit: '0', iocRemainder: '0' },
    });
    expect(detail.period.supply.coverage).toBe('complete');
    expect(detail.period.supply.openMs).not.toBeNull();
    expect(await facts()).toEqual(before);
    for (const hidden of [person.id, person.email, 'lastObservedTxid', 'supplyIntervals'])
      expect(response.body).not.toContain(hidden);
    const publicResponse = await t.app.inject({
      method: 'GET',
      url: `/api/v1/markets/${market.id}`,
    });
    expect(publicResponse.statusCode).toBe(200);
    const publicData = publicResponse.json<{ data: Record<string, unknown> }>().data;
    for (const key of [
      'period',
      'activity',
      'supply',
      'postedQty',
      'fillBp',
      'botGapMs',
      'combinedGapMs',
    ])
      expect(publicData).not.toHaveProperty(key);
  });

  it('guards all three routes before reading private state and validates ids and page size', async () => {
    const market = await createMarket(t.db);
    const member = await signUpTestUser(t);
    for (const url of [base, `${base}/overview`, detailPath(market.id)]) {
      expect((await t.app.inject({ method: 'GET', url })).statusCode).toBe(401);
      expect(
        (await t.app.inject({ method: 'GET', url, headers: { cookie: member.cookie } })).statusCode,
      ).toBe(403);
    }
    expect((await get(`${base}?limit=0`)).statusCode).toBe(400);
    expect((await get(detailPath('not-a-uuid'))).statusCode).toBe(400);
    expect((await get(detailPath('00000000-0000-4000-8000-000000000000'))).statusCode).toBe(404);
  });
});
