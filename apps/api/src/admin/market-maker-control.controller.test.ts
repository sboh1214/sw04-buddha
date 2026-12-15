import {
  MarketMakerControlError,
  marketMakerAccountId,
  schema,
  runMarketMakerCycle,
  recordMarketMakerRun,
  requestMarketMakerRefresh,
  sqlStateOf,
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
  setSupplyCapStandards,
  withLedgerGuardsOff,
} from '@buddha/db/test';
import {
  adminMarketMakerSchema,
  MARKET_MAKER_OPERATION_KIND,
  MARKET_MAKER_STAGE_SETTINGS,
  MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS,
  marketMakerControlWriteSchema,
  type MarketMakerControlChange,
} from '@buddha/shared';
import { eq, inArray, ne } from 'drizzle-orm';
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
  levels: 3,
  quantity: 10,
  safetyTicks: 1,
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
  const path = (suffix = '') =>
    `/api/v1/admin/markets/${marketId}/market-maker/control-requests${suffix}`;
  const post = (suffix: string, who = asker, body: Record<string, unknown> = {}) =>
    t.app.inject({
      method: 'POST',
      url: path(suffix),
      headers: { origin, cookie: who.cookie },
      payload: { expectedAccountId: who.id, ...body },
    });
  const get = (suffix = '', who = asker) =>
    t.app.inject({ method: 'GET', url: path(suffix), headers: { cookie: who.cookie } });
  const data = (response: { json: <T>() => T }) =>
    marketMakerControlWriteSchema.parse(response.json<{ data: unknown }>().data);
  async function request(change: MarketMakerControlChange = { action: 'stop' }) {
    const [market] = await t.db
      .select()
      .from(schema.markets)
      .where(eq(schema.markets.id, marketId));
    const [runtime] = await t.db
      .select()
      .from(schema.marketMakerRuntime)
      .where(eq(schema.marketMakerRuntime.marketId, marketId));
    const response = await post('', asker, {
      reason: 'PRIVATE_CONTROL_REQUEST',
      baseVersion: market!.currentLiquidityVersion,
      baseControlGeneration: runtime!.controlGeneration.toString(),
      change,
    });
    expect(response.statusCode, response.body).toBe(200);
    return data(response);
  }
  const approve = (id: string, who = decider) =>
    post(`/${id}/approve`, who, { reason: 'PRIVATE_CONTROL_DECISION' });
  const increase: MarketMakerControlChange = {
    action: 'increase',
    additionalCoin: '1000',
    demand: {
      from: '2020-01-01T00:00:00.000Z',
      to: '2020-01-02T00:00:00.000Z',
      independentParticipants: 'PRIVATE_INDEPENDENT',
      bidirectionalTrading: 'PRIVATE_BIDIRECTIONAL',
      actualDemand: 'PRIVATE_DEMAND',
    },
  };

  const switchUrl = () => `/api/v1/admin/markets/${marketId}/market-maker/switch`;
  const switchMaker = (body: Record<string, unknown>, who = asker) =>
    t.app.inject({
      method: 'POST',
      url: switchUrl(),
      headers: { origin, cookie: who.cookie },
      payload: { expectedAccountId: who.id, ...body },
    });
  const switches = () =>
    t.db
      .select()
      .from(schema.approvalRequests)
      .where(eq(schema.approvalRequests.kind, MARKET_MAKER_OPERATION_KIND))
      .orderBy(schema.approvalRequests.requestedAt);
  describe('single-group version changes (#426)', () => {
    const volume = { maxLossCoin: '5000', levels: 3, quantity: 10, safetyTicks: 1 };
    const submit = (patch: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
      t.app.inject({
        method: 'POST',
        url: `/api/v1/admin/markets/${marketId}/market-maker/settings`,
        headers: { origin, cookie: asker.cookie },
        payload: {
          expectedAccountId: asker.id,
          reason: '  PRIVATE_VERSION  ',
          baseVersion: 1,
          baseControlGeneration: '1',
          change: { action: 'settings', settings: { ...volume, ...patch } },
          ...extra,
        },
      });
    it('commits a new size with one actual admin, then publishes and queues exactly once', async () => {
      marketId = (await createOpenedMarket(t.db, { m15Rules: true, liquiditySettings: settings }))
        .market.id;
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
      expect(written.request).toMatchObject({
        requestedBy: { id: asker.id },
        decidedBy: { id: asker.id },
        reason: 'PRIVATE_VERSION',
        payload: { change: { action: 'settings', settings: patch } },
        execution: {
          action: 'settings',
          beforeVersion: 1,
          afterVersion: 2,
          afterControlGeneration: '2',
        },
      });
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
        { supplyIncreaseCap: 2 },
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
        .where(
          inArray(schema.adminActions.type, [
            'market_maker_control_request',
            'market_maker_control_approve',
          ]),
        )
        .orderBy(schema.adminActions.createdAt);
    const orders = () =>
      t.db
        .select()
        .from(schema.orders)
        .where(eq(schema.orders.marketId, marketId))
        .orderBy(schema.orders.id);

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
          error: { code: 'MARKET_MAKER_CONTROL_NOT_ALLOWED', details: { reason: 'settings' } },
        });
      } finally {
        inspector.release();
      }
      expect(await switches()).toHaveLength(1);
      expect(await audits()).toHaveLength(2);
      expect(await t.db.select().from(schema.marketMakerControls)).toMatchObject([
        { action: 'stop' },
      ]);
      expect(refreshSpy).not.toHaveBeenCalled();
      expect(bookSpy).not.toHaveBeenCalled();
    });

    it('holds each stage row through the final response read when resume wins', async () => {
      const stopped = await switchMaker(stop);
      expect(stopped.statusCode, stopped.body).toBe(200);
      const service = t.app.get(AdminMarketMakerService);
      const read = service.readIn.bind(service);
      const snapshot = vi.spyOn(service, 'readIn').mockImplementationOnce(async (...args) => {
        const value = await read(...args);
        for (const { key } of MARKET_MAKER_STAGE_SETTINGS) {
          await expect(
            t.db
              .select({ key: schema.releaseSettings.key })
              .from(schema.releaseSettings)
              .where(eq(schema.releaseSettings.key, key))
              .for('update', { noWait: true }),
          ).rejects.toSatisfy((error: unknown) => sqlStateOf(error) === '55P03');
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
      marketId = (await createOpenedMarket(t.db, { m15Rules: true, liquiditySettings: settings }))
        .market.id;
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
        expect(await audits()).toHaveLength(book.mock.calls.length * 2);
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
      const id = stopped.request.id;
      expect(stopped.request).toMatchObject({
        status: 'approved',
        requestedBy: { id: asker.id },
        decidedBy: { id: asker.id },
        reason: 'PRIVATE_SWITCH',
        decisionReason: 'PRIVATE_SWITCH',
        execution: {
          approvalId: id,
          action: 'stop',
          beforeControlGeneration: '1',
          afterControlGeneration: '2',
        },
      });
      expect(stopped.marketMaker.operation).toEqual({
        state: 'manual_stop',
        trialRequired: false,
        fault: null,
      });
      expect(stopped.marketMaker.runtime).toMatchObject({
        desiredEnabled: false,
        controlGeneration: '2',
      });
      expect(await switches()).toMatchObject([
        { id, requestedBy: asker.id, decidedBy: asker.id, status: 'approved' },
      ]);
      expect(await audits()).toMatchObject(
        ['market_maker_control_request', 'market_maker_control_approve'].map((type) => ({
          type,
          adminId: asker.id,
          targetType: 'market',
          targetId: marketId,
          payload: { approvalId: id, action: 'stop', reason: 'PRIVATE_SWITCH' },
        })),
      );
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
      expect(resumed.request.execution).toMatchObject({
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

    it('includes immediate controls in private history and keeps independent requests separate', async () => {
      const pending = (await request()).request;
      const result = await switchMaker(stop);
      expect(result.statusCode, result.body).toBe(200);
      const { request: executed } = data(result);
      expect(data(await get(`/${executed.id}`)).request).toEqual(executed);
      expect((await get()).json<{ data: unknown[] }>().data).toEqual([pending]);
      const read = (url: string) =>
        t.app.inject({ method: 'GET', url, headers: { cookie: decider.cookie } });
      for (const url of [
        path('?status=all'),
        '/api/v1/admin/market-maker/control-requests?status=all',
      ]) {
        expect((await read(url)).json<{ data: unknown[] }>().data).toEqual([executed, pending]);
      }
      expect(
        (await read(`/api/v1/admin/markets/${marketId}/market-maker/control-history`)).json<{
          data: unknown[];
        }>().data,
      ).toEqual([executed.execution]);
      expect((await approve(executed.id)).statusCode).toBe(404);
      const stale = await approve(pending.id);
      expect(stale.statusCode).toBe(409);
      expect(stale.json()).toMatchObject({ error: { details: { reason: 'stale' } } });
      expect(data(await get(`/${pending.id}`)).request).toEqual(pending);
      const pub = await t.app.inject({ method: 'GET', url: `/api/v1/markets/${marketId}` });
      expect(pub.statusCode).toBe(200);
      for (const item of ['PRIVATE_SWITCH', executed.id, MARKET_MAKER_OPERATION_KIND])
        expect(pub.body).not.toContain(item);
    });

    it('checks account, role, reason and versions and cannot approve settings or funding', async () => {
      const member = await signUpTestUser(t);
      expect(
        (
          await t.app.inject({
            method: 'POST',
            url: switchUrl(),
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
            settings: { maxLossCoin: '4500', levels: 3, quantity: 5, safetyTicks: 1 },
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
      expect(await t.db.select().from(schema.marketMakerControls)).toEqual([]);
      expect(refreshSpy).not.toHaveBeenCalled();
      expect(bookSpy).not.toHaveBeenCalled();
    });

    it('rolls back the request, both audit records, execution and bot cancellations if the final read fails', async () => {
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
      expect(await t.db.select().from(schema.marketMakerControls)).toEqual([]);
      expect(await orders()).toEqual(before);
      expect(refreshSpy).not.toHaveBeenCalled();
      expect(bookSpy).not.toHaveBeenCalled();
    });
  });

  describe('single-admin trial supply (#420)', () => {
    const url = () => `/api/v1/admin/markets/${marketId}/market-maker`;
    const trial = (body: Record<string, unknown>, who = asker) =>
      t.app.inject({
        method: 'POST',
        url: `${url()}/trial`,
        headers: { origin, cookie: who.cookie },
        payload: { expectedAccountId: who.id, ...body },
      });
    const expand = (body: Record<string, unknown>, who = asker) =>
      t.app.inject({
        method: 'POST',
        url: `${url()}/trial/expand`,
        headers: { origin, cookie: who.cookie },
        payload: { expectedAccountId: who.id, ...body },
      });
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
      await setSupplyCapStandards(t.db, { adminId: asker.id, increase: 20, decrease: 100 });
      await setReleaseSetting(t.db, {
        adminId: asker.id,
        key: 'market_maker.default_trial_cap',
        value: 5,
        status: 'test',
      });
      marketId = (await createOpenedMarket(t.db, { m15Rules: true, liquiditySettings: settings }))
        .market.id;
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
      expect(maker.operation?.trialRequired).toBe(true);
      expect(maker.operation?.incidentKey).toMatch(/^[0-9a-f]{64}$/);
      return {
        baseVersion: maker.config!.version,
        baseControlGeneration: maker.runtime!.controlGeneration,
        incidentKey: maker.operation!.incidentKey!,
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
        state: 'trial',
        trialCapLocked: true,
        trialRequired: false,
        fault: null,
        trial: { limitQty: 5, filledQty: 0, liveQty: 0, remainingQty: 5 },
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
      type Row = { marketId: string; operation?: unknown };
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
          /"(operation|trialRequired|incidentKey|trial|trialCap|trialCapLocked)"|PRIVATE_TRIAL_APPROVAL/,
        );
      }
    });

    it('requires an explicit operator after a pass and rechecks the pinned trial before lifting its cap (#421)', async () => {
      const limits = { windowSeconds: 60, minQty: 2, biasBp: 0 };
      for (const field of ['windowSeconds', 'minQty', 'biasBp'] as const) {
        await setReleaseSetting(t.db, {
          adminId: asker.id,
          status: 'test',
          key: MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS[field].key,
          value: limits[field],
        });
      }
      const approved = await trial(await trialRequest());
      expect(approved.statusCode, approved.body).toBe(200);
      const maker = adminMarketMakerSchema.parse(approved.json<{ data: unknown }>().data);
      expect(maker.operation?.trial?.observation).toEqual({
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
      expect((await readMaker()).operation?.trial?.observation).toEqual({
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
        type Row = { marketId: string; operation?: unknown };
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
      expect(expanded.operation).toEqual({ state: null, trialRequired: false, fault: null });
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

  it('shows a manual stop without requiring trial supply on all marked admin views (#418)', async () => {
    const legacyId = marketId;
    marketId = (await createOpenedMarket(t.db, { m15Rules: true, liquiditySettings: settings }))
      .market.id;
    const stopped = await approve((await request()).request.id);
    expect(stopped.statusCode, stopped.body).toBe(200);
    const manual = { state: 'manual_stop', trialRequired: false, fault: null };
    expect(data(stopped).marketMaker.operation).toEqual(manual);
    expect(data(stopped).marketMaker.operationAsOf).toEqual(expect.any(String));
    const read = async (url: string) => {
      const response = await t.app.inject({
        method: 'GET',
        url,
        headers: { cookie: asker.cookie },
      });
      expect(response.statusCode, response.body).toBe(200);
      return response;
    };
    const url = `/api/v1/admin/markets/${marketId}/market-maker`;
    for (const route of [url, `${url}/metrics`]) {
      expect((await read(route)).json<{ data: { operation: unknown } }>().data.operation).toEqual(
        manual,
      );
    }
    const rows = (await read('/api/v1/admin/market-makers')).json<{
      data: { marketId: string; operation?: unknown }[];
    }>().data;
    expect(rows.find((row) => row.marketId === marketId)?.operation).toEqual(manual);
    const legacy = rows.find((row) => row.marketId === legacyId);
    expect(legacy).toBeDefined();
    expect(legacy).not.toHaveProperty('operation');
    const resumed = await approve((await request({ action: 'resume' })).request.id);
    expect(resumed.statusCode, resumed.body).toBe(200);
    expect(data(resumed).marketMaker.operation).toEqual({
      state: null,
      trialRequired: false,
      fault: null,
    });
  });

  it('fixes inputs, applies once after independent approval and publishes only committed book changes', async () => {
    await t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId }));
    const before = await ledgerSupply(t.db);
    const r = await request();
    expect(r.request.payload).toMatchObject({
      baseVersion: 1,
      baseControlGeneration: '1',
      beforeDesiredEnabled: true,
      demandSnapshot: null,
    });
    const book = bookSpy;
    book.mockImplementation(async () => {
      expect(await t.db.select().from(schema.marketMakerControls)).toHaveLength(
        book.mock.calls.length,
      );
    });
    const response = await approve(r.request.id);
    expect(response.statusCode, response.body).toBe(200);
    const saved = data(response);
    expect(saved.request).toMatchObject({
      status: 'approved',
      execution: { action: 'stop', beforeControlGeneration: '1', afterControlGeneration: '2' },
    });
    expect(saved.marketMaker.runtime).toMatchObject({
      desiredEnabled: false,
      controlGeneration: '2',
    });
    expect(book).toHaveBeenCalledTimes(1);
    expect(refreshSpy).not.toHaveBeenCalled();
    expect(await ledgerSupply(t.db)).toEqual(before);
    expect((await approve(r.request.id)).statusCode).toBe(409);
    expect(book).toHaveBeenCalledTimes(1);
    const resume = await request({ action: 'resume' });
    const resumed = await approve(resume.request.id);
    expect(resumed.statusCode, resumed.body).toBe(200);
    expect(refreshSpy).toHaveBeenCalledTimes(1);
    expect(book).toHaveBeenCalledTimes(2);
    expect(data(resumed).marketMaker.runtime?.state).toBe('waiting');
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
    const r = await request();
    const response = await approve(r.request.id);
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
  it('keeps request reads, global lists and actual execution history private and keyset paginated', async () => {
    const a = await request();
    const b = await request();
    const first = await get('?status=all&limit=1');
    expect(first.statusCode).toBe(200);
    const p = first.json<{ data: { id: string }[]; meta: { nextCursor: string } }>();
    expect(p.data.map((r) => r.id)).toEqual([b.request.id]);
    const second = await get(`?status=all&limit=1&cursor=${encodeURIComponent(p.meta.nextCursor)}`);
    expect(second.json<{ data: { id: string }[] }>().data.map((r) => r.id)).toEqual([a.request.id]);
    expect(
      (
        await t.app.inject({
          method: 'GET',
          url: '/api/v1/admin/market-maker/control-requests?status=all',
          headers: { cookie: asker.cookie },
        })
      ).json<{ data: unknown[] }>().data,
    ).toHaveLength(2);
    await approve(a.request.id);
    const history = await t.app.inject({
      method: 'GET',
      url: `/api/v1/admin/markets/${marketId}/market-maker/control-history`,
      headers: { cookie: asker.cookie },
    });
    expect(history.statusCode).toBe(200);
    expect(
      history.json<{ data: { approvalId: string }[] }>().data.map((r) => r.approvalId),
    ).toEqual([a.request.id]);
    const pub = await t.app.inject({ method: 'GET', url: `/api/v1/markets/${marketId}` });
    expect(pub.statusCode).toBe(200);
    for (const value of [
      'PRIVATE_CONTROL_REQUEST',
      'PRIVATE_CONTROL_DECISION',
      a.request.id,
      'controlGeneration',
      'beforeConfig',
      'demandSnapshot',
    ])
      expect(pub.body).not.toContain(value);
  });
  it('requires admin onboarding and an explicitly matching account on every write', async () => {
    expect((await t.app.inject({ method: 'GET', url: path() })).statusCode).toBe(401);
    const member = await signUpTestUser(t);
    expect((await get('', member)).statusCode).toBe(403);
    const incomplete = await signUpTestUser(t);
    await t.db
      .update(schema.profiles)
      .set({ role: 'admin' })
      .where(eq(schema.profiles.userId, incomplete.id));
    await t.app.get(AdminGuard).invalidate(incomplete.id);
    expect((await get('', incomplete)).statusCode).toBe(409);
    const r = await request();
    for (const action of ['approve', 'reject', 'retract']) {
      const response = await post(`/${r.request.id}/${action}`, decider, {
        expectedAccountId: asker.id,
        reason: 'different account',
      });
      expect(response.statusCode).toBe(403);
    }
    expect(await t.db.select().from(schema.marketMakerControls)).toEqual([]);
  });
  it('rejects self approval/rejection and another admin retraction, permitting own cleanup', async () => {
    const r = await request();
    expect((await approve(r.request.id, asker)).statusCode).toBe(409);
    expect((await post(`/${r.request.id}/reject`, asker, { reason: 'self' })).statusCode).toBe(409);
    expect((await post(`/${r.request.id}/retract`, decider)).statusCode).toBe(409);
    const ended = await post(`/${r.request.id}/retract`);
    expect(ended.statusCode, ended.body).toBe(200);
    expect(data(ended).request.status).toBe('retracted');
  });
  it('preserves treasury-insufficient requests pending then transfers the fixed delta after real issuance', async () => {
    const r = await request(increase);
    const before = await ledgerSupply(t.db);
    const fail = await approve(r.request.id);
    expect(fail.statusCode, fail.body).toBe(409);
    expect(fail.json()).toMatchObject({
      error: {
        code: 'MARKET_MAKER_CONTROL_NOT_ALLOWED',
        details: { reason: 'insufficient_treasury' },
      },
    });
    expect(data(await get(`/${r.request.id}`)).request.status).toBe('pending');
    expect(await ledgerSupply(t.db)).toEqual(before);
    expect(refreshSpy).not.toHaveBeenCalled();
    await fundTestTreasury(t.db, 1000n);
    const supply = await ledgerSupply(t.db);
    const success = await approve(r.request.id);
    expect(success.statusCode, success.body).toBe(200);
    expect(data(success).request.execution).toMatchObject({
      additionalCoin: '1000',
      afterVersion: 2,
    });
    expect(await ledgerSupply(t.db)).toEqual(supply);
  });
  it('does not stale a request on ordinary worker generations but does on another control', async () => {
    const a = await request();
    const b = await request();
    await t.db.transaction((tx) => requestMarketMakerRefresh(tx, marketId));
    expect((await approve(a.request.id)).statusCode).toBe(200);
    const stale = await approve(b.request.id);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: { details: { reason: 'stale' } } });
    const rejected = await post(`/${b.request.id}/reject`, decider, { reason: 'stale cleanup' });
    expect(rejected.statusCode, rejected.body).toBe(200);
    expect(data(rejected).request.status).toBe('rejected');
  });
  it('rejects revoked requester approval while a different current admin can reject', async () => {
    const r = await request();
    await t.db
      .update(schema.profiles)
      .set({ role: 'user' })
      .where(eq(schema.profiles.userId, asker.id));
    const response = await approve(r.request.id);
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: { details: { reason: 'requester' } } });
    expect(
      (await post(`/${r.request.id}/reject`, decider, { reason: 'requester unavailable' }))
        .statusCode,
    ).toBe(200);
  });
  it('cleans up on a broken allocated balance with no asset checks or economic events', async () => {
    const a = await request();
    const b = await request();
    const [funds] = await t.db
      .select()
      .from(schema.ledgerAccounts)
      .where(eq(schema.ledgerAccounts.marketId, marketId));
    await withLedgerGuardsOff(async (client) => {
      await client.query('DELETE FROM balances WHERE account_id=$1', [funds!.id]);
    });
    const before = await t.db.select().from(schema.ledgerEntries);
    expect((await get(`/${a.request.id}`)).statusCode).toBe(200);
    const reject = await post(`/${a.request.id}/reject`, decider, {
      reason: 'broken asset cleanup',
    });
    expect(reject.statusCode, reject.body).toBe(200);
    const retract = await post(`/${b.request.id}/retract`);
    expect(retract.statusCode, retract.body).toBe(200);
    expect(await t.db.select().from(schema.ledgerEntries)).toEqual(before);
    expect(await t.db.select().from(schema.marketMakerControls)).toEqual([]);
    expect(bookSpy).not.toHaveBeenCalled();
    expect(refreshSpy).not.toHaveBeenCalled();
  });
  it('refuses a now-held market atomically without changing pending requests, orders or capital', async () => {
    await t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId }));
    const r = await request();
    await createMarketPause(t.db, { marketId, by: asker.id, reason: 'ledger_failure' });
    const before = await t.db.select().from(schema.balances);
    const response = await approve(r.request.id);
    expect(response.statusCode).toBe(409);
    expect(await t.db.select().from(schema.balances)).toEqual(before);
    expect(await t.db.select().from(schema.marketMakerControls)).toEqual([]);
    expect(bookSpy).not.toHaveBeenCalled();
  });
  it('rejects malformed/extra inputs and invalid cross-field settings without creating a request', async () => {
    for (const change of [
      {
        action: 'settings',
        settings: { maxLossCoin: '10001', levels: 1, quantity: 1, safetyTicks: 0 },
      },
      {
        action: 'increase',
        additionalCoin: '0',
        demand: increase.action === 'increase' ? increase.demand : {},
      },
      { action: 'stop', desiredEnabled: false },
    ]) {
      const response = await post('', asker, {
        reason: 'invalid',
        baseVersion: 1,
        baseControlGeneration: '1',
        change,
      });
      expect([400, 409]).toContain(response.statusCode);
    }
    expect(
      await t.db
        .select()
        .from(schema.approvalRequests)
        .where(eq(schema.approvalRequests.kind, 'market_maker_control')),
    ).toEqual([]);
  });
  it('rolls approval and execution back if a later audit write fails and emits no event', async () => {
    const r = await request();
    const publisher = bookSpy;
    // A later mandatory audit failure aborts the whole approval transaction.
    const service = t.app.get(
      (await import('./market-maker-control.service.js')).MarketMakerControlService,
    );
    const spy = vi
      .spyOn(service as unknown as { audit: () => Promise<void> }, 'audit')
      .mockRejectedValue(new Error('audit unavailable'));
    const before = await ledgerSupply(t.db);
    const failed = await approve(r.request.id);
    expect(failed.statusCode).toBe(500);
    spy.mockRestore();
    expect(data(await get(`/${r.request.id}`)).request.status).toBe('pending');
    expect(await ledgerSupply(t.db)).toEqual(before);
    expect(await t.db.select().from(schema.marketMakerControls)).toEqual([]);
    expect(publisher).not.toHaveBeenCalled();
    expect(refreshSpy).not.toHaveBeenCalled();
  });
});
