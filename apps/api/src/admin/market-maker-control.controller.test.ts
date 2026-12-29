import {
  MarketMakerControlError,
  marketMakerAccountId,
  schema,
  runMarketMakerCycle,
  recordMarketMakerRun,
  requestMarketMakerRefresh,
} from '@buddha/db';
import {
  completeOnboarding,
  createOpenedMarket,
  createMarketPause,
  createUser,
  createWatch,
  fundTestTreasury,
  ledgerSupply,
  openOrderIntake,
  placeTestOrder,
  resumeMarket,
  setReleaseSetting,
  testBudgetIncrease,
} from '@buddha/db/test';
import {
  adminMarketMakerSchema,
  MARKET_MAKER_OPERATION_KIND,
  MARKET_MAKER_REQUIRED_SETTINGS,
  marketMakerControlWriteSchema,
} from '@buddha/shared';
import { eq, ne, sql } from 'drizzle-orm';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import { AdminGuard } from '../auth/admin.guard.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { hasTestInfra } from '../test/setup-env.js';
import { waitForLockWaiter } from '../test/wait.js';
import { ReleaseSettingsService } from '../release-settings/release-settings.service.js';
import { MarketJobs } from '../jobs/market-jobs.service.js';
import { MarketPublisher } from '../realtime/market-publisher.js';
import { AdminMarketMakerService } from './market-maker.service.js';
import { MarketMakerControlService } from './market-maker-control.service.js';

const origin = 'http://localhost:3000';
const settings = {
  budgetCoin: 10_000n,
  maxLossCoin: 5000n,
  b: 100000,
  quantity: 10,
  safetyTicks: 1,
};
/** The operation of a bot in no special state. */
const quiet = {
  state: null,
  fault: null,
  trialRequired: false,
  trialCapLocked: false,
  incidentKey: null,
  protection: null,
  trial: null,
};
describe.skipIf(!hasTestInfra)('market maker controls (integration)', () => {
  let t: TestApp;
  let asker: TestUser;
  let decider: TestUser;
  let marketId: string;
  let bookSpy: MockInstance<MarketPublisher['publishBook']>;
  let refreshSpy: MockInstance<MarketJobs['refreshMarketMaker']>;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    vi.restoreAllMocks();
    await t.reset();
    asker = await admin();
    decider = await admin();
    await openOrderIntake(t.db, { adminId: asker.id });
    marketId = (await createOpenedMarket(t.db, { liquiditySettings: settings })).market.id;
    refreshSpy = vi.spyOn(t.app.get(MarketJobs), 'refreshMarketMaker').mockResolvedValue();
    bookSpy = vi.spyOn(t.app.get(MarketPublisher), 'publishBook').mockResolvedValue();
  });
  async function admin() {
    const who = await signUpTestUser(t);
    await t.db
      .update(schema.profiles)
      .set({ role: 'admin' })
      .where(eq(schema.profiles.userId, who.id));
    await completeOnboarding(t.db, { userId: who.id });
    await t.app.get(AdminGuard).invalidate(who.id);
    return who;
  }
  const url = (suffix = '') => `/api/v1/admin/markets/${marketId}/market-maker${suffix}`;
  const post = (suffix: string, who: TestUser, body: Record<string, unknown>) =>
    t.app.inject({
      method: 'POST',
      url: url(suffix),
      headers: { origin, cookie: who.cookie },
      payload: { expectedAccountId: who.id, ...body },
    });
  const read = (path: string, who?: TestUser) =>
    t.app.inject({ method: 'GET', url: path, headers: who ? { cookie: who.cookie } : {} });
  const data = (response: { json: <T>() => T }) =>
    marketMakerControlWriteSchema.parse(response.json<{ data: unknown }>().data);
  const switchMaker = (body: Record<string, unknown>, who = asker) => post('/switch', who, body);
  const demand = {
    ...testBudgetIncrease().demand,
    independentParticipants: 'PRIVATE_INDEPENDENT',
    bidirectionalTrading: 'PRIVATE_BIDIRECTIONAL',
    actualDemand: 'PRIVATE_DEMAND',
  };
  const increase = { action: 'increase', additionalCoin: '1000', demand };
  const increaseMaker = (body: Record<string, unknown> = {}, who = asker) =>
    post('/increase', who, {
      reason: '  PRIVATE_INCREASE  ',
      baseVersion: 1,
      baseControlGeneration: '1',
      change: increase,
      ...body,
    });
  const stop = {
    reason: '  PRIVATE_SWITCH  ',
    baseVersion: 1,
    baseControlGeneration: '1',
    change: { action: 'stop' },
  };
  const audits = () =>
    t.db
      .select()
      .from(schema.adminActions)
      .where(eq(schema.adminActions.type, 'market_maker_control'))
      .orderBy(schema.adminActions.createdAt);
  const controls = () => t.db.select().from(schema.marketMakerControls);
  const orders = () =>
    t.db
      .select()
      .from(schema.orders)
      .where(eq(schema.orders.marketId, marketId))
      .orderBy(schema.orders.id);
  const switches = () =>
    t.db
      .select()
      .from(schema.approvalRequests)
      .where(eq(schema.approvalRequests.kind, MARKET_MAKER_OPERATION_KIND))
      .orderBy(schema.approvalRequests.requestedAt);
  describe('single-group version changes (#426)', () => {
    const volume = { maxLossCoin: '5000', quantity: 10, safetyTicks: 1 };
    const caps = { supplyIncreaseCap: 20, supplyDecreaseCap: 100, trialCap: 5 };
    const submit = (patch: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
      post('/settings', asker, {
        reason: '  PRIVATE_VERSION  ',
        baseVersion: 1,
        baseControlGeneration: '1',
        change: { action: 'settings', settings: { b: settings.b, ...volume, ...caps, ...patch } },
        ...extra,
      });
    it('commits a new size with one actual admin, then publishes and queues exactly once', async () => {
      await t.db
        .update(schema.profiles)
        .set({ role: 'user' })
        .where(ne(schema.profiles.userId, asker.id));
      await t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId }));
      bookSpy.mockImplementation(async () => {
        expect(await switches()).toMatchObject([{ status: 'approved' }]);
      });
      const patch = { quantity: 6, supplyIncreaseCap: 8, supplyDecreaseCap: 9, trialCap: 3 };
      const res = await submit(patch);
      expect(res.statusCode, res.body).toBe(200);
      const written = data(res);
      expect(written.execution).toMatchObject({
        action: 'settings',
        beforeVersion: 1,
        afterVersion: 2,
        afterControlGeneration: '2',
      });
      expect(await switches()).toMatchObject([
        {
          id: written.execution.approvalId,
          requestedBy: asker.id,
          decidedBy: asker.id,
          requestReason: 'PRIVATE_VERSION',
          payload: { change: { action: 'settings', settings: patch } },
        },
      ]);
      expect(written.marketMaker.config).toMatchObject({
        version: 2,
        b: settings.b,
        quantity: 6,
        supplyCaps: { increaseQty: 8, decreaseQty: 9 },
        trialCap: 3,
        reason: 'PRIVATE_VERSION',
      });
      expect((await submit(patch)).statusCode).toBe(409);
      expect(bookSpy).toHaveBeenCalledTimes(1);
      expect(refreshSpy).toHaveBeenCalledExactlyOnceWith(
        marketId,
        BigInt(written.marketMaker.runtime!.generation),
      );
    });
    it('rejects mixed groups, new funding, missing reasons and an open-market curve change before approval', async () => {
      for (const patch of [
        { haltAtBp: 4000 },
        { budgetCoin: '12000' },
        { openingPrice: 50 },
        { supplyIncreaseCap: undefined },
      ])
        expect((await submit({ quantity: 7, ...patch })).statusCode).toBe(400);
      expect((await submit({ quantity: 2 }, { reason: ' ' })).statusCode).toBe(400);
      expect((await submit({}, { change: increase })).statusCode).toBe(400);
      for (const [patch, reason] of [
        [{ b: 50, quantity: 9 }, 'mixed_settings'],
        [{ b: 50 }, 'pause_required'],
        [{}, 'unchanged'],
      ] as const) {
        const res = await submit(patch);
        expect(res.statusCode, res.body).toBe(409);
        expect(res.json()).toMatchObject({ error: { details: { reason } } });
      }
      expect(await switches()).toEqual([]);
      expect(refreshSpy).not.toHaveBeenCalled();
      expect(bookSpy).not.toHaveBeenCalled();
    });
    it('changes b on the paused market without resuming trades or changing the opening terms', async () => {
      await createMarketPause(t.db, { marketId, by: asker.id });
      const res = await submit({ b: 200 });
      expect(res.statusCode, res.body).toBe(200);
      expect(data(res).marketMaker.config).toMatchObject({ ...volume, version: 2, b: 200 });
      const [after] = await t.db
        .select()
        .from(schema.markets)
        .where(eq(schema.markets.id, marketId));
      expect(after).toMatchObject({
        status: 'paused',
        currentLiquidityVersion: 2,
        openedLiquidityVersion: 1,
      });
    });
  });
  describe('immediate market maker switch (#422)', () => {
    it('waits for a concurrent global halt on an empty book and refuses resume without a partial approval', async () => {
      const stopped = await switchMaker(stop);
      expect(stopped.statusCode, stopped.body).toBe(200);
      expect(await orders()).toEqual([]);
      const inspector = await t.db.$client.connect();
      try {
        // With no quotes this market has no lock in the global cancellation pass.
        const { pending } = await t.db.transaction(async (tx) => {
          await t.app
            .get(ReleaseSettingsService)
            .stopMarketMakerSupply(tx, decider.id, 'GLOBAL_HALT');
          const pending = switchMaker({
            ...stop,
            baseControlGeneration: '2',
            change: { action: 'resume' },
          }).then((result) => result);
          await waitForLockWaiter(inspector, 'resume behind the global halt setting');
          return { pending };
        });
        const result = await pending;
        expect(result.statusCode, result.body).toBe(409);
        expect(result.json()).toMatchObject({
          error: {
            code: 'MARKET_MAKER_CONTROL_NOT_ALLOWED',
            details: { reason: 'settings', keys: [MARKET_MAKER_REQUIRED_SETTINGS.haltAtBp.key] },
          },
        });
      } finally {
        inspector.release();
      }
      expect(await switches()).toHaveLength(1);
      expect(await audits()).toHaveLength(1);
      expect(await controls()).toMatchObject([{ action: 'stop' }]);
      expect(refreshSpy).not.toHaveBeenCalled();
      expect(bookSpy).not.toHaveBeenCalled();
    });

    it('holds every bot setting through the final response read when resume wins', async () => {
      const stopped = await switchMaker(stop);
      expect(stopped.statusCode, stopped.body).toBe(200);
      const service = t.app.get(AdminMarketMakerService);
      const read = service.readIn.bind(service);
      const snapshot = vi.spyOn(service, 'readIn').mockImplementationOnce(async (...args) => {
        const value = await read(...args);
        for (const { key } of Object.values(MARKET_MAKER_REQUIRED_SETTINGS)) {
          const { rows } = await t.db.execute<{ free: boolean }>(
            sql`SELECT pg_try_advisory_xact_lock(hashtext(${`release_setting:${key}`})) AS free`,
          );
          expect(rows, key).toEqual([{ free: false }]);
        }
        return value;
      });
      const result = await switchMaker({
        ...stop,
        baseControlGeneration: '2',
        change: { action: 'resume' },
      });
      expect(result.statusCode, result.body).toBe(200);
      expect(snapshot).toHaveBeenCalledOnce();
    });

    it('lets the only admin stop and resume once, retaining human orders and publishing only committed changes', async () => {
      await t.db
        .update(schema.profiles)
        .set({ role: 'user' })
        .where(ne(schema.profiles.userId, asker.id));
      expect(
        await t.db
          .select({ id: schema.profiles.userId })
          .from(schema.profiles)
          .where(eq(schema.profiles.role, 'admin')),
      ).toEqual([{ id: asker.id }]);
      await t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId }));
      const ownerId = (await createUser(t.db, { balanceCoin: 1000n })).user.id;
      await placeTestOrder(t.db, { marketId, ownerId, limitPriceCoin: 1 });
      const held = (await orders()).filter((row) => row.userId === ownerId);
      expect(held).toMatchObject([{ endedAt: null }]);
      const before = await ledgerSupply(t.db);
      const book = bookSpy;
      book.mockImplementation(async () => {
        expect(await switches()).toHaveLength(book.mock.calls.length);
        expect(await audits()).toHaveLength(book.mock.calls.length);
      });
      const attempts = await Promise.all([switchMaker(stop), switchMaker(stop)]);
      expect(
        attempts.map((r) => r.statusCode).sort(),
        attempts.map((r) => r.body).join(' '),
      ).toEqual([200, 409]);
      expect(attempts.find((r) => r.statusCode === 409)!.json()).toMatchObject({
        error: { details: { reason: 'stale' } },
      });
      const stopped = data(attempts.find((r) => r.statusCode === 200)!);
      const id = stopped.execution.approvalId;
      expect(stopped.execution).toMatchObject({
        action: 'stop',
        beforeControlGeneration: '1',
        afterControlGeneration: '2',
      });
      expect(stopped.marketMaker.operation).toEqual({ ...quiet, state: 'manual_stop' });
      expect(stopped.marketMaker.runtime).toMatchObject({
        desiredEnabled: false,
        controlGeneration: '2',
      });
      expect(await switches()).toMatchObject([
        {
          id,
          requestedBy: asker.id,
          decidedBy: asker.id,
          status: 'approved',
          requestReason: 'PRIVATE_SWITCH',
          decisionReason: 'PRIVATE_SWITCH',
        },
      ]);
      expect(await audits()).toMatchObject([
        {
          adminId: asker.id,
          targetType: 'market',
          targetId: marketId,
          payload: { approvalId: id, action: 'stop', reason: 'PRIVATE_SWITCH' },
        },
      ]);
      const after = await orders();
      expect(after.filter((row) => row.userId === ownerId)).toEqual(held);
      const bot = after.filter((row) => row.userId !== ownerId);
      expect(bot.length).toBeGreaterThan(0);
      expect(bot.every((row) => row.status === 'cancelled')).toBe(true);
      expect(book).toHaveBeenCalledTimes(1);
      expect(refreshSpy).not.toHaveBeenCalled();

      const resume = await switchMaker({
        ...stop,
        baseControlGeneration: '2',
        change: { action: 'resume' },
      });
      expect(resume.statusCode, resume.body).toBe(200);
      const resumed = data(resume);
      expect(resumed.execution).toMatchObject({
        action: 'resume',
        afterControlGeneration: '3',
      });
      expect(resumed.marketMaker.runtime).toMatchObject({
        desiredEnabled: true,
        controlGeneration: '3',
        state: 'waiting',
      });
      expect(refreshSpy).toHaveBeenCalledExactlyOnceWith(
        marketId,
        BigInt(resumed.marketMaker.runtime!.generation),
      );
      expect(book).toHaveBeenCalledTimes(2);
      expect(await ledgerSupply(t.db)).toEqual(before);
    });

    it('keeps the executed controls in a private history, newest first and in pages', async () => {
      const stopped = data(await switchMaker(stop)).execution;
      const resumed = data(
        await switchMaker({ ...stop, baseControlGeneration: '2', change: { action: 'resume' } }),
      ).execution;
      type Page = { data: unknown[]; meta: { nextCursor: string | null } };
      const page = async (query = '') => {
        const response = await read(url(`/control-history${query}`), decider);
        expect(response.statusCode, response.body).toBe(200);
        return response.json<Page>();
      };
      expect((await page()).data).toEqual([resumed, stopped]);
      const first = await page('?limit=1');
      expect(first.data).toEqual([resumed]);
      const second = await page(`?limit=1&cursor=${encodeURIComponent(first.meta.nextCursor!)}`);
      expect(second.data).toEqual([stopped]);
      expect(second.meta.nextCursor).toBeNull();
      expect((await read(url('/control-history'))).statusCode).toBe(401);
      expect((await read(url('/control-history'), await signUpTestUser(t))).statusCode).toBe(403);
      const pub = await read(`/api/v1/markets/${marketId}`);
      expect(pub.statusCode).toBe(200);
      for (const item of ['PRIVATE_SWITCH', stopped.approvalId, MARKET_MAKER_OPERATION_KIND])
        expect(pub.body).not.toContain(item);
    });

    it('checks account, role, reason and versions and cannot approve settings or funding', async () => {
      const member = await signUpTestUser(t);
      expect(
        (
          await t.app.inject({
            method: 'POST',
            url: url('/switch'),
            headers: { origin },
            payload: stop,
          })
        ).statusCode,
      ).toBe(401);
      expect((await switchMaker(stop, member)).statusCode).toBe(403);
      expect((await switchMaker({ ...stop, expectedAccountId: decider.id })).statusCode).toBe(403);
      for (const patch of [
        { expectedAccountId: undefined },
        { reason: '  ' },
        { baseVersion: undefined },
        { baseControlGeneration: undefined },
        { change: increase },
        {
          change: {
            action: 'settings',
            settings: { maxLossCoin: '4500', quantity: 5, safetyTicks: 1 },
          },
        },
        { change: { action: 'stop', additionalCoin: '1234' } },
        { change: { action: 'trial' } },
      ]) {
        const result = await switchMaker({ ...stop, ...patch });
        expect(result.statusCode, result.body).toBe(400);
      }
      for (const patch of [
        { baseVersion: 2 },
        { baseControlGeneration: '2' },
        { change: { action: 'resume' } },
      ]) {
        const result = await switchMaker({ ...stop, ...patch });
        expect(result.statusCode, result.body).toBe(409);
      }
      expect(await switches()).toEqual([]);
      expect(await audits()).toEqual([]);
      expect(await controls()).toEqual([]);
      expect(refreshSpy).not.toHaveBeenCalled();
      expect(bookSpy).not.toHaveBeenCalled();
    });

    it('rolls back the request, its audit record, the execution and the cancellations if the final read fails', async () => {
      await t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId }));
      const before = await orders();
      expect(before.length).toBeGreaterThan(0);
      vi.spyOn(t.app.get(AdminMarketMakerService), 'readIn').mockRejectedValueOnce(
        new MarketMakerControlError('state'),
      );
      const result = await switchMaker(stop);
      expect(result.statusCode, result.body).toBe(409);
      expect(await switches()).toEqual([]);
      expect(await audits()).toEqual([]);
      expect(await controls()).toEqual([]);
      expect(await orders()).toEqual(before);
      expect(refreshSpy).not.toHaveBeenCalled();
      expect(bookSpy).not.toHaveBeenCalled();
    });
  });

  describe('single-admin trial supply (#420)', () => {
    const trial = (body: Record<string, unknown>, who = asker) => post('/trial', who, body);
    const expand = (body: Record<string, unknown>, who = asker) => post('/trial/expand', who, body);
    const expansions = () =>
      t.db
        .select()
        .from(schema.adminActions)
        .where(eq(schema.adminActions.type, 'market_maker_trial_expand'));
    const readMaker = async () => {
      const response = await t.app.inject({
        method: 'GET',
        url: url(),
        headers: { cookie: asker.cookie },
      });
      expect(response.statusCode, response.body).toBe(200);
      return adminMarketMakerSchema.parse(response.json<{ data: unknown }>().data);
    };
    const actions = () =>
      t.db
        .select()
        .from(schema.adminActions)
        .where(eq(schema.adminActions.type, 'market_maker_trial_approve'));
    const trialRequest = async (retryStop = false) => {
      if (retryStop) {
        await t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId }));
        await t.db.transaction(async (tx) => {
          const pending = (await requestMarketMakerRefresh(tx, marketId))!;
          await recordMarketMakerRun(tx, {
            marketId,
            generation: pending.generation,
            controlGeneration: pending.controlGeneration,
            startedAt: pending.updatedAt,
            outcome: 'error',
            error: 'PRIVATE_RETRY_STOP',
            retryExhausted: true,
          });
        });
      } else {
        await createMarketPause(t.db, { marketId, reason: 'ledger_failure' });
        await resumeMarket(t.db, marketId);
      }
      const maker = await readMaker();
      expect(maker.operation.trialRequired).toBe(true);
      expect(maker.operation.incidentKey).toMatch(/^[0-9a-f]{64}$/);
      return {
        baseVersion: maker.config!.version,
        baseControlGeneration: maker.runtime!.controlGeneration,
        incidentKey: maker.operation.incidentKey!,
        reason: '  PRIVATE_TRIAL_APPROVAL  ',
      };
    };

    it('blocks immediate resume when a trial must be approved first (#422)', async () => {
      const { baseVersion, baseControlGeneration, reason } = await trialRequest(true);
      const before = await readMaker();
      const result = await switchMaker({
        baseVersion,
        baseControlGeneration,
        reason,
        change: { action: 'resume' },
      });
      expect(result.statusCode, result.body).toBe(409);
      expect(result.json()).toMatchObject({
        error: { code: 'MARKET_MAKER_CONTROL_NOT_ALLOWED', details: { reason: 'state' } },
      });
      expect((await readMaker()).runtime).toEqual(before.runtime);
      expect(await switches()).toEqual([]);
      expect(refreshSpy).not.toHaveBeenCalled();
      expect(bookSpy).not.toHaveBeenCalled();
    });

    it('commits once, records the approving operator and refreshes only after commit', async () => {
      const body = await trialRequest();
      const before = await ledgerSupply(t.db);
      const requests = () =>
        t.db.select().from(schema.approvalRequests).orderBy(schema.approvalRequests.id);
      const beforeRequests = await requests();
      refreshSpy.mockImplementation(async () => {
        expect(await actions()).toHaveLength(1);
      });
      const responses = await Promise.all([trial(body), trial(body)]);
      expect(
        responses.map((r) => r.statusCode).sort(),
        responses.map((r) => r.body).join(' '),
      ).toEqual([200, 409]);
      const maker = adminMarketMakerSchema.parse(
        responses.find((r) => r.statusCode === 200)!.json<{ data: unknown }>().data,
      );
      expect(maker.operation).toEqual({
        ...quiet,
        state: 'trial',
        trialCapLocked: true,
        trial: {
          limitQty: 5,
          filledQty: 0,
          liveQty: 0,
          remainingQty: 5,
          observation: {
            status: 'waiting',
            startedAt: null,
            deadline: null,
            totalQty: '0',
            netQty: '0',
            minQty: 10,
            biasBp: 4_000,
            windowSeconds: 60,
          },
        },
      });
      expect(await actions()).toMatchObject([
        {
          adminId: asker.id,
          targetType: 'market',
          targetId: marketId,
          payload: { reason: 'PRIVATE_TRIAL_APPROVAL' },
        },
      ]);
      expect(await requests()).toEqual(beforeRequests);
      expect(await ledgerSupply(t.db)).toEqual(before);
      expect(refreshSpy).toHaveBeenCalledTimes(1);
      expect(refreshSpy).toHaveBeenCalledWith(marketId, BigInt(maker.runtime!.generation));
      expect(bookSpy).not.toHaveBeenCalled();
      type Row = { marketId: string; operation: unknown };
      for (const endpoint of [url(), `${url()}/metrics`, '/api/v1/admin/market-makers']) {
        const read = await t.app.inject({
          method: 'GET',
          url: endpoint,
          headers: { cookie: asker.cookie },
        });
        expect(read.statusCode, read.body).toBe(200);
        const result = read.json<{ data: Row | Row[] }>().data;
        const row = Array.isArray(result)
          ? result.find((item) => item.marketId === marketId)
          : result;
        expect(row?.operation).toEqual(maker.operation);
      }
      for (const endpoint of [`/api/v1/markets/${marketId}`, `/api/v1/markets?ids=${marketId}`]) {
        const read = await t.app.inject({ method: 'GET', url: endpoint });
        expect(read.statusCode, read.body).toBe(200);
        expect(read.body).toContain(marketId);
        expect(read.body).not.toContain(body.incidentKey);
        expect(read.body).not.toMatch(
          /"(operation|trialRequired|incidentKey|trial|trialCap|trialCapLocked|protection)"|PRIVATE_TRIAL_APPROVAL/,
        );
      }
    });

    it('requires an explicit operator after a pass and rechecks the pinned trial before lifting its cap (#421)', async () => {
      const limits = { windowSeconds: 60, minQty: 2, biasBp: 0 };
      for (const [name, value] of [
        ['trialWindowSeconds', limits.windowSeconds],
        ['trialMinQty', limits.minQty],
        ['trialBiasBp', limits.biasBp],
      ] as const) {
        const { key } = MARKET_MAKER_REQUIRED_SETTINGS[name];
        await setReleaseSetting(t.db, { adminId: asker.id, status: 'test', key, value });
      }
      const approved = await trial(await trialRequest());
      expect(approved.statusCode, approved.body).toBe(200);
      const maker = adminMarketMakerSchema.parse(approved.json<{ data: unknown }>().data);
      expect(maker.operation.trial?.observation).toEqual({
        ...limits,
        status: 'waiting',
        startedAt: null,
        deadline: null,
        totalQty: '0',
        netQty: '0',
      });
      const body = {
        baseVersion: maker.config!.version,
        baseControlGeneration: maker.runtime!.controlGeneration,
        reason: '  PRIVATE_TRIAL_EXPANSION  ',
      };
      refreshSpy.mockClear();
      bookSpy.mockClear();
      expect((await expand(body)).statusCode).toBe(409);
      const bot = (await marketMakerAccountId(t.db))!;
      const ownerId = (await createUser(t.db, { balanceCoin: 1000n })).user.id;
      const fill = async (outcome: 'YES' | 'NO') => {
        const bid = { marketId, qty: 1, limitPriceCoin: 50 };
        const posted = await placeTestOrder(t.db, { ...bid, ownerId: bot, outcome });
        if (posted.kind !== 'placed' || posted.order.status !== 'open')
          throw new Error('expected one resting trial order');
        const result = await placeTestOrder(t.db, {
          ...bid,
          ownerId,
          outcome: outcome === 'YES' ? 'NO' : 'YES',
        });
        expect(result).toMatchObject({ kind: 'placed', fills: [{ qty: 1 }] });
        return posted.order.createdAt;
      };
      const started = await fill('NO');
      const window = {
        ...limits,
        startedAt: started.toISOString(),
        deadline: new Date(started.getTime() + limits.windowSeconds * 1000).toISOString(),
      };
      expect((await readMaker()).operation.trial?.observation).toEqual({
        ...window,
        status: 'observing',
        totalQty: '1',
        netQty: '-1',
      });
      expect((await expand(body)).statusCode).toBe(409);
      await fill('YES');
      const passed = await readMaker();
      expect(passed.operation).toMatchObject({
        state: 'trial',
        trial: {
          limitQty: 5,
          filledQty: 1,
          remainingQty: 4,
          observation: { ...window, status: 'passed', totalQty: '2', netQty: '0' },
        },
      });
      expect(passed.runtime?.controlGeneration).toBe(body.baseControlGeneration);
      for (const endpoint of [`${url()}/metrics`, '/api/v1/admin/market-makers']) {
        const read = await t.app.inject({
          method: 'GET',
          url: endpoint,
          headers: { cookie: asker.cookie },
        });
        expect(read.statusCode, read.body).toBe(200);
        type Row = { marketId: string; operation: unknown };
        const rows = read.json<{ data: Row | Row[] }>().data;
        const row = Array.isArray(rows) ? rows.find((item) => item.marketId === marketId) : rows;
        expect(row?.operation).toEqual(passed.operation);
      }
      const publicMarket = await t.app.inject({
        method: 'GET',
        url: `/api/v1/markets/${marketId}`,
      });
      expect(publicMarket.statusCode, publicMarket.body).toBe(200);
      expect(publicMarket.body).not.toMatch(/"(observation|trial|netQty|biasBp)"|PRIVATE_TRIAL/);
      const member = await signUpTestUser(t);
      expect((await expand(body, member)).statusCode).toBe(403);
      expect((await expand({ ...body, expectedAccountId: decider.id })).statusCode).toBe(403);
      for (const patch of [{ reason: ' ' }, { status: 'passed' }, { limitQty: 100 }])
        expect((await expand({ ...body, ...patch })).statusCode).toBe(400);
      for (const patch of [
        { baseControlGeneration: String(BigInt(body.baseControlGeneration) + 1n) },
        { baseVersion: body.baseVersion + 1 },
      ])
        expect((await expand({ ...body, ...patch })).statusCode).toBe(409);
      vi.spyOn(t.app.get(AdminMarketMakerService), 'readIn').mockRejectedValueOnce(
        new MarketMakerControlError('state'),
      );
      expect((await expand(body)).statusCode).toBe(409);
      expect(await expansions()).toEqual([]);
      expect((await readMaker()).operation).toEqual(passed.operation);
      expect(refreshSpy).not.toHaveBeenCalled();
      expect(bookSpy).not.toHaveBeenCalled();
      const before = await ledgerSupply(t.db);
      refreshSpy.mockImplementation(async () => {
        expect(await expansions()).toHaveLength(1);
      });
      const responses = await Promise.all([expand(body), expand(body)]);
      expect(
        responses.map((r) => r.statusCode).sort(),
        responses.map((r) => r.body).join(' '),
      ).toEqual([200, 409]);
      const expanded = adminMarketMakerSchema.parse(
        responses.find((r) => r.statusCode === 200)!.json<{ data: unknown }>().data,
      );
      expect(expanded.operation).toEqual(quiet);
      expect(BigInt(expanded.runtime!.controlGeneration)).toBe(
        BigInt(body.baseControlGeneration) + 1n,
      );
      expect(await expansions()).toMatchObject([
        {
          adminId: asker.id,
          targetType: 'market',
          targetId: marketId,
          payload: { reason: 'PRIVATE_TRIAL_EXPANSION' },
        },
      ]);
      expect(await ledgerSupply(t.db)).toEqual(before);
      expect(refreshSpy).toHaveBeenCalledExactlyOnceWith(
        marketId,
        BigInt(expanded.runtime!.generation),
      );
      expect(bookSpy).not.toHaveBeenCalled();
    });

    it('publishes a changed book after clearing retry-stop remainders and committing the trial', async () => {
      const body = await trialRequest(true);
      const orders = () =>
        t.db.select().from(schema.orders).where(eq(schema.orders.marketId, marketId));
      expect((await orders()).some((order) => order.status === 'open')).toBe(true);
      // A failed response snapshot is still inside the transaction.
      vi.spyOn(t.app.get(AdminMarketMakerService), 'readIn').mockRejectedValueOnce(
        new MarketMakerControlError('state'),
      );
      const rejected = await trial(body);
      expect(rejected.statusCode, rejected.body).toBe(409);
      expect(await actions()).toEqual([]);
      expect((await orders()).some((order) => order.status === 'open')).toBe(true);
      expect(bookSpy).not.toHaveBeenCalled();
      expect(refreshSpy).not.toHaveBeenCalled();
      bookSpy.mockImplementation(async () => {
        expect(await actions()).toHaveLength(1);
        expect((await orders()).every((order) => order.status === 'cancelled')).toBe(true);
      });
      const response = await trial(body);
      expect(response.statusCode, response.body).toBe(200);
      expect(bookSpy).toHaveBeenCalledExactlyOnceWith([marketId], (await actions())[0]!.createdAt);
      expect(refreshSpy).toHaveBeenCalledTimes(1);
    });

    it('returns forbidden if trial approval loses the admin role after the HTTP guard', async () => {
      const body = await trialRequest();
      const service = t.app.get(MarketMakerControlService);
      const original = service.trial.bind(service);
      vi.spyOn(service, 'trial').mockImplementationOnce(async (...args) => {
        await t.db
          .update(schema.profiles)
          .set({ role: 'user' })
          .where(eq(schema.profiles.userId, asker.id));
        return original(...args);
      });
      const response = await trial(body);
      expect(response.statusCode, response.body).toBe(403);
      expect(response.json()).toMatchObject({ error: { code: 'FORBIDDEN' } });
      expect(await actions()).toEqual([]);
      expect(refreshSpy).not.toHaveBeenCalled();
      expect(bookSpy).not.toHaveBeenCalled();
    });

    it('refuses stale incidents, overrides, malformed bodies and changed operators without effects', async () => {
      const body = await trialRequest();
      const member = await signUpTestUser(t);
      expect((await trial(body, member)).statusCode).toBe(403);
      expect((await trial({ ...body, expectedAccountId: decider.id })).statusCode).toBe(403);
      for (const patch of [{ reason: '  ' }, { incidentKey: 'bad' }, { limitQty: 10 }]) {
        expect((await trial({ ...body, ...patch })).statusCode).toBe(400);
      }
      for (const patch of [
        { incidentKey: '0'.repeat(64) },
        { baseControlGeneration: String(BigInt(body.baseControlGeneration) + 1n) },
        { baseVersion: body.baseVersion + 1 },
      ]) {
        const res = await trial({ ...body, ...patch });
        expect(res.statusCode, res.body).toBe(409);
        expect(res.json()).toMatchObject({ error: { code: 'MARKET_MAKER_CONTROL_NOT_ALLOWED' } });
      }
      expect(await actions()).toEqual([]);
      expect(refreshSpy).not.toHaveBeenCalled();
      expect(bookSpy).not.toHaveBeenCalled();
    });
  });

  describe('budget increase by one admin (#130)', () => {
    const treasury = async () => {
      const [row] = await t.db
        .select({ available: schema.balances.availableCoin })
        .from(schema.balances)
        .innerJoin(schema.ledgerAccounts, eq(schema.ledgerAccounts.id, schema.balances.accountId))
        .where(eq(schema.ledgerAccounts.kind, 'treasury'));
      return row?.available ?? 0n;
    };
    const allocations = () =>
      t.db
        .select()
        .from(schema.ledgerEntries)
        .where(eq(schema.ledgerEntries.type, 'BOT_ALLOCATION'))
        .orderBy(schema.ledgerEntries.id);
    const untouched = async (before: { supply: unknown; allocations: number; orders: unknown }) => {
      expect(await ledgerSupply(t.db)).toEqual(before.supply);
      expect(await allocations()).toHaveLength(before.allocations);
      expect(await orders()).toEqual(before.orders);
      expect(await switches()).toEqual([]);
      expect(await audits()).toEqual([]);
      expect(await controls()).toEqual([]);
      expect(refreshSpy).not.toHaveBeenCalled();
      expect(bookSpy).not.toHaveBeenCalled();
    };
    const state = async () => ({
      supply: await ledgerSupply(t.db),
      allocations: (await allocations()).length,
      orders: await orders(),
    });

    it('moves the Coin once with its evidence, even when the only admin confirms twice', async () => {
      await t.db
        .update(schema.profiles)
        .set({ role: 'user' })
        .where(ne(schema.profiles.userId, asker.id));
      await fundTestTreasury(t.db, 2_000n);
      await t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId }));
      const [supply, available, initial] = [
        await ledgerSupply(t.db),
        await treasury(),
        await allocations(),
      ];
      const attempts = await Promise.all([increaseMaker(), increaseMaker()]);
      expect(
        attempts.map((r) => r.statusCode).sort(),
        attempts.map((r) => r.body).join(' '),
      ).toEqual([200, 409]);
      expect(attempts.find((r) => r.statusCode === 409)!.json()).toMatchObject({
        error: { code: 'MARKET_MAKER_CONTROL_NOT_ALLOWED', details: { reason: 'stale' } },
      });
      // A browser that never got the answer sends the same body again.
      expect((await increaseMaker()).json()).toMatchObject({
        error: { details: { reason: 'stale' } },
      });
      const { execution, marketMaker } = data(attempts.find((r) => r.statusCode === 200)!);
      const added = (await allocations()).slice(initial.length);
      expect(added).toMatchObject([
        { amountCoin: 1_000n, refType: 'approval_request', refId: execution.approvalId },
      ]);
      expect(execution).toMatchObject({
        action: 'increase',
        additionalCoin: '1000',
        ledgerEntryId: String(added[0]!.id),
        beforeVersion: 1,
        afterVersion: 2,
        afterControlGeneration: '2',
        beforeDesiredEnabled: true,
        afterDesiredEnabled: true,
      });
      expect(marketMaker.config).toMatchObject({
        version: 2,
        budgetCoin: '11000',
        maxLossCoin: '5000',
      });
      expect(await treasury()).toBe(available - 1_000n);
      expect(await ledgerSupply(t.db)).toEqual(supply);
      expect(await switches()).toMatchObject([
        {
          id: execution.approvalId,
          requestedBy: asker.id,
          decidedBy: asker.id,
          status: 'approved',
          requestReason: 'PRIVATE_INCREASE',
          payload: { change: increase, demandSnapshot: { fillCount: '0' } },
        },
      ]);
      expect(await audits()).toMatchObject([
        {
          adminId: asker.id,
          targetId: marketId,
          payload: {
            approvalId: execution.approvalId,
            action: 'increase',
            reason: 'PRIVATE_INCREASE',
          },
        },
      ]);
      // The old version's quotes went with it, and the new one's refresh was asked for once.
      expect((await orders()).every((row) => row.status === 'cancelled')).toBe(true);
      expect(bookSpy).toHaveBeenCalledTimes(1);
      expect(refreshSpy).toHaveBeenCalledExactlyOnceWith(
        marketId,
        BigInt(marketMaker.runtime!.generation),
      );
      const pub = await read(`/api/v1/markets/${marketId}`);
      expect(pub.statusCode).toBe(200);
      expect(pub.body).not.toMatch(/PRIVATE_|demandSnapshot|controlGeneration/);
    });

    it('is refused without treasury Coin, a decided setting or a finished evidence period, writing nothing', async () => {
      await t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId }));
      const before = await state();
      const refused = async (body: Record<string, unknown>, details: Record<string, unknown>) => {
        const response = await increaseMaker(body);
        expect(response.statusCode, response.body).toBe(409);
        expect(response.json<{ error: { details: unknown } }>().error.details).toEqual(details);
      };
      await refused({}, { reason: 'insufficient_treasury' });
      const later = new Date(Date.now() + 86_400_000).toISOString();
      await refused(
        { change: { ...increase, demand: { ...demand, to: later } } },
        { reason: 'invalid' },
      );
      await untouched(before);
      const { key } = MARKET_MAKER_REQUIRED_SETTINGS.trialMinQty;
      await setReleaseSetting(t.db, { adminId: asker.id, key, value: null, status: 'undecided' });
      await refused({}, { reason: 'settings', keys: [key] });
      await untouched(before);
    });

    it('rolls the transfer back when a later write fails, and answers a held market plainly', async () => {
      await fundTestTreasury(t.db, 1_000n);
      await t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId }));
      const before = await state();
      vi.spyOn(t.app.get(AdminMarketMakerService), 'readIn').mockRejectedValueOnce(
        new Error('response read failed'),
      );
      expect((await increaseMaker()).statusCode).toBe(500);
      await untouched(before);
      await createMarketPause(t.db, { marketId, by: asker.id, reason: 'ledger_failure' });
      const held = await state();
      const response = await increaseMaker();
      expect(response.statusCode, response.body).toBe(409);
      await untouched(held);
    });

    it('checks the account, the role, onboarding and every part of the body', async () => {
      await fundTestTreasury(t.db, 1_000n);
      const before = await state();
      const anonymous = await t.app.inject({
        method: 'POST',
        url: url('/increase'),
        headers: { origin },
        payload: {},
      });
      expect(anonymous.statusCode).toBe(401);
      expect((await increaseMaker({}, await signUpTestUser(t))).statusCode).toBe(403);
      expect((await increaseMaker({ expectedAccountId: decider.id })).statusCode).toBe(403);
      const incomplete = await signUpTestUser(t);
      await t.db
        .update(schema.profiles)
        .set({ role: 'admin' })
        .where(eq(schema.profiles.userId, incomplete.id));
      await t.app.get(AdminGuard).invalidate(incomplete.id);
      const unfinished = await increaseMaker({}, incomplete);
      expect(unfinished.json()).toMatchObject({ error: { code: 'ONBOARDING_REQUIRED' } });
      for (const patch of [
        { expectedAccountId: undefined },
        { reason: ' ' },
        { baseVersion: undefined },
        { change: { action: 'stop' } },
        { change: { ...increase, additionalCoin: '0' } },
        { change: { ...increase, maxLossCoin: '6000' } },
        { change: { ...increase, demand: { ...demand, actualDemand: ' ' } } },
        { change: { ...increase, demand: { ...demand, to: demand.from } } },
      ]) {
        const response = await increaseMaker(patch);
        expect(response.statusCode, response.body).toBe(400);
      }
      await untouched(before);
    });
  });

  it('shows a manual stop without requiring trial supply on every admin view (#418)', async () => {
    const stopped = data(await switchMaker(stop)).marketMaker;
    const manual = { ...quiet, state: 'manual_stop' };
    expect(stopped.operation).toEqual(manual);
    for (const route of [url(), url('/metrics')]) {
      const response = await read(route, asker);
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json<{ data: { operation: unknown } }>().data.operation).toEqual(manual);
    }
    const list = await read('/api/v1/admin/market-makers', asker);
    expect(list.json<{ data: unknown[] }>().data).toMatchObject([{ marketId, operation: manual }]);
    const resumed = await switchMaker({
      ...stop,
      baseControlGeneration: '2',
      change: { action: 'resume' },
    });
    expect(data(resumed).marketMaker.operation).toEqual(quiet);
  });
  it('tells nobody of the bot-only stop: no market event, no notice, no user:notification, the market still OPEN (#54 AC 3; N01 §8)', async () => {
    await t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId }));
    // A member who holds through a fill against the bot's quote, and a watcher.
    const holder = (await createUser(t.db, { balanceCoin: 1_000n })).user.id;
    const filled = await placeTestOrder(t.db, {
      marketId,
      ownerId: holder,
      timeInForce: 'ioc',
      limitPriceCoin: 99,
      qty: 1,
    });
    expect(filled).toMatchObject({ kind: 'placed', order: { status: 'filled' } });
    const watcher = (await createUser(t.db)).user.id;
    await createWatch(t.db, { userId: watcher, marketId });
    const [position] = await t.db
      .select()
      .from(schema.positions)
      .where(eq(schema.positions.userId, holder));
    expect(position!.qty).toBeGreaterThan(0);
    const events = await t.db
      .select()
      .from(schema.marketEvents)
      .where(eq(schema.marketEvents.marketId, marketId));
    const signals = vi.spyOn(t.app.get(MarketPublisher), 'publishUser');
    const response = await switchMaker(stop);
    expect(response.statusCode, response.body).toBe(200);
    expect(data(response).marketMaker.runtime).toMatchObject({ desiredEnabled: false });
    const [market] = await t.db
      .select()
      .from(schema.markets)
      .where(eq(schema.markets.id, marketId));
    expect(market!.status).toBe('open');
    expect(
      await t.db
        .select()
        .from(schema.marketEvents)
        .where(eq(schema.marketEvents.marketId, marketId)),
    ).toEqual(events);
    expect(await t.db.select().from(schema.notifications)).toEqual([]);
    expect(signals.mock.calls.filter(([, event]) => event.type === 'user:notification')).toEqual(
      [],
    );
  });
  it('does not stale a control on ordinary worker generations but does on another control', async () => {
    await t.db.transaction((tx) => requestMarketMakerRefresh(tx, marketId));
    expect((await switchMaker(stop)).statusCode).toBe(200);
    const stale = await switchMaker(stop);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: { details: { reason: 'stale' } } });
  });
  it('refuses a held market without changing orders or capital', async () => {
    await t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId }));
    await createMarketPause(t.db, { marketId, by: asker.id, reason: 'ledger_failure' });
    const before = await t.db.select().from(schema.balances);
    const response = await switchMaker(stop);
    expect(response.statusCode, response.body).toBe(409);
    expect(await t.db.select().from(schema.balances)).toEqual(before);
    expect(await controls()).toEqual([]);
    expect(bookSpy).not.toHaveBeenCalled();
  });
});
