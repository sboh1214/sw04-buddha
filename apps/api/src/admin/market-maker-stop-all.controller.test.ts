import {
  MarketMakerControlError,
  marketMakerAccountId,
  readMarketMakerRuntime,
  schema,
} from '@buddha/db';
import {
  completeOnboarding,
  createMarketPause,
  createOpenedMarket,
  createUser,
  decideMarketMakerSettings,
  openOrderIntake,
  placeTestOrder,
  setReleaseSetting,
  withLedgerGuardsOff,
} from '@buddha/db/test';
import {
  MARKET_MAKER_HALT_AT_BP_SETTING,
  MARKET_MAKER_REQUIRED_SETTINGS,
  awaitsLaunchValue,
  resumeAllMarketMakersResultSchema,
  stopAllMarketMakersResultSchema,
} from '@buddha/shared';
import { and, eq } from 'drizzle-orm';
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
import { MarketJobs } from '../jobs/market-jobs.service.js';
import { MarketPublisher } from '../realtime/market-publisher.js';
import { ReleaseSettingsService } from '../release-settings/release-settings.service.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { hasTestInfra } from '../test/setup-env.js';
import { MarketMakerStopAllService } from './market-maker-stop-all.service.js';

const origin = 'http://localhost:3000';
const url = '/api/v1/admin/market-makers/stop-all';
const resumeUrl = '/api/v1/admin/market-makers/resume-all';
const { key } = MARKET_MAKER_HALT_AT_BP_SETTING;
const reason = 'PRIVATE_BOT_STOP';

describe.skipIf(!hasTestInfra)('global market maker stop and restart (#422)', () => {
  let t: TestApp;
  let admin: TestUser;
  let book: MockInstance<MarketPublisher['publishBook']>;
  let refresh: MockInstance<MarketJobs['refreshMarketMaker']>;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });
  async function makeAdmin(complete = true) {
    const who = await signUpTestUser(t);
    await t.db
      .update(schema.profiles)
      .set({ role: 'admin' })
      .where(eq(schema.profiles.userId, who.id));
    if (complete) await completeOnboarding(t.db, { userId: who.id });
    await t.app.get(AdminGuard).invalidate(who.id);
    return who;
  }
  beforeEach(async () => {
    vi.restoreAllMocks();
    await t.reset();
    admin = await makeAdmin();
    book = vi.spyOn(t.app.get(MarketPublisher), 'publishBook').mockResolvedValue();
    refresh = vi.spyOn(t.app.get(MarketJobs), 'refreshMarketMaker').mockResolvedValue();
  });

  const stop = (overrides: Record<string, unknown> = {}, who = admin) =>
    t.app.inject({
      method: 'POST',
      url,
      headers: { origin, cookie: who.cookie },
      payload: { expectedAccountId: who.id, reason: `  ${reason}  `, ...overrides },
    });
  async function stopped() {
    const response = await stop();
    expect(response.statusCode, response.body).toBe(200);
    return stopAllMarketMakersResultSchema.parse(response.json<{ data: unknown }>().data);
  }
  const actions = (
    type: 'market_maker_stop_all' | 'market_maker_resume_all' = 'market_maker_stop_all',
  ) => t.db.select().from(schema.adminActions).where(eq(schema.adminActions.type, type));
  const changes = () =>
    t.db
      .select()
      .from(schema.adminActions)
      .where(
        and(
          eq(schema.adminActions.type, 'release_setting_change'),
          eq(schema.adminActions.targetId, key),
        ),
      )
      .orderBy(schema.adminActions.createdAt);
  const halt = async () =>
    (
      await t.db.select().from(schema.releaseSettings).where(eq(schema.releaseSettings.key, key))
    )[0];
  /** The halt ratio's revision, as the screen reads it. */
  const revision = async () =>
    (await t.app.get(ReleaseSettingsService).list()).find((item) => item.key === key)!.revision;
  const order = async (id: string) =>
    (await t.db.select().from(schema.orders).where(eq(schema.orders.id, id)))[0];
  async function postOrder(marketId: string, ownerId: string) {
    const posted = await placeTestOrder(t.db, { marketId, ownerId });
    if (posted.kind !== 'placed' || posted.order.status !== 'open')
      throw new Error('expected an open order');
    return posted.order.id;
  }

  /** `전체 봇 다시 켜기` from the revision on screen, unless named. */
  const resume = async (overrides: Record<string, unknown> = {}, who = admin) =>
    t.app.inject({
      method: 'POST',
      url: resumeUrl,
      headers: { origin, cookie: who.cookie },
      payload: {
        expectedAccountId: who.id,
        reason: '  원인 해결  ',
        expectedRevision: await revision(),
        ...overrides,
      },
    });
  async function resumed() {
    const response = await resume();
    expect(response.statusCode, response.body).toBe(200);
    return resumeAllMarketMakersResultSchema.parse(response.json<{ data: unknown }>().data);
  }
  const others = Object.values(MARKET_MAKER_REQUIRED_SETTINGS)
    .map((setting) => setting.key)
    .filter((other) => other !== key);

  it('requires the signed-in, onboarded administrator, account match and only a storable reason', async () => {
    const payload = { expectedAccountId: admin.id, reason };
    expect(
      (await t.app.inject({ method: 'POST', url, headers: { origin }, payload })).statusCode,
    ).toBe(401);
    expect(
      (
        await t.app.inject({
          method: 'POST',
          url,
          headers: { origin: 'https://other.example', cookie: admin.cookie },
          payload,
        })
      ).statusCode,
    ).toBe(403);
    const member = await signUpTestUser(t);
    expect((await stop({}, member)).statusCode).toBe(403);
    expect((await stop({}, await makeAdmin(false))).json()).toMatchObject({
      error: { code: 'ONBOARDING_REQUIRED' },
    });
    const mismatch = await stop({ expectedAccountId: member.id });
    expect(mismatch.statusCode).toBe(403);
    expect(mismatch.json()).toMatchObject({
      error: { details: [{ path: ['expectedAccountId'] }] },
    });
    for (const overrides of [
      { expectedAccountId: undefined },
      { reason: undefined },
      { reason: '  ' },
      { reason: 'x'.repeat(501) },
      { reason: 'x\0' },
      { status: 'test' },
      { value: 9000 },
    ])
      expect((await stop(overrides)).statusCode).toBe(400);
    expect(await halt()).toBeUndefined();
    expect(await actions()).toEqual([]);
    expect(book).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('returns forbidden if the administrator loses the role after the HTTP guard', async () => {
    await setReleaseSetting(t.db, { key, status: 'approved', value: 9000, adminId: admin.id });
    const service = t.app.get(MarketMakerStopAllService);
    const original = service.stopAll.bind(service);
    vi.spyOn(service, 'stopAll').mockImplementationOnce(async (...args) => {
      await t.db
        .update(schema.profiles)
        .set({ role: 'user' })
        .where(eq(schema.profiles.userId, admin.id));
      return original(...args);
    });
    const response = await stop();
    expect(response.statusCode, response.body).toBe(403);
    expect(response.json()).toMatchObject({ error: { code: 'FORBIDDEN' } });
    expect(await halt()).toMatchObject({ status: 'approved', value: 9000 });
    expect(await actions()).toEqual([]);
    expect(book).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('stops with one admin, and audits once per setting change', async () => {
    await setReleaseSetting(t.db, { key, status: 'approved', value: 9000, adminId: admin.id });
    expect(await stopped()).toEqual({ stoppedMarkets: 0, cancelledOrders: 0, heldMarkets: 0 });
    expect(await halt()).toMatchObject({ status: 'undecided', value: null, updatedBy: admin.id });
    expect(await stopped()).toEqual({ stoppedMarkets: 0, cancelledOrders: 0, heldMarkets: 0 });
    const history = await changes();
    expect(history).toHaveLength(2);
    expect(history[1]).toMatchObject({
      adminId: admin.id,
      payload: {
        key,
        reason,
        before: { status: 'approved', value: 9000 },
        after: { status: 'undecided', value: null },
      },
    });
    expect(await actions()).toMatchObject([
      { adminId: admin.id, payload: { reason } },
      { adminId: admin.id, payload: { reason } },
    ]);
    expect(book).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('reports an asset refusal and rolls back the setting when aggregate bid locks disagree', async () => {
    await openOrderIntake(t.db, { adminId: admin.id });
    const { market } = await createOpenedMarket(t.db);
    const id = await postOrder(market.id, (await marketMakerAccountId(t.db))!);
    await withLedgerGuardsOff(async (client) => {
      await client.query(
        "UPDATE balances SET locked_coin=locked_coin-1,available_coin=available_coin+1 WHERE account_id=(SELECT id FROM ledger_accounts WHERE market_id=$1 AND kind='market_maker_funds')",
        [market.id],
      );
    });
    const before = await halt();
    const res = await stop();
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toMatchObject({
      error: { code: 'MARKET_MAKER_CONTROL_NOT_ALLOWED', details: { reason: 'assets' } },
    });
    expect(await halt()).toEqual(before);
    expect(await order(id)).toMatchObject({ status: 'open' });
    expect(await actions()).toEqual([]);
    expect(refresh).not.toHaveBeenCalled();
    expect(book).not.toHaveBeenCalled();
  });

  it('commits cancellation before publishing, retaining member and held orders', async () => {
    await openOrderIntake(t.db, { adminId: admin.id });
    const marketId = (await createOpenedMarket(t.db)).market.id;
    const held = (await createOpenedMarket(t.db)).market.id;
    const bot = (await marketMakerAccountId(t.db))!;
    const member = (await createUser(t.db, { balanceCoin: 1000n })).user.id;
    const first = await postOrder(marketId, bot);
    const second = await postOrder(marketId, bot);
    const personal = await postOrder(marketId, member);
    const locked = await postOrder(held, bot);
    await createMarketPause(t.db, { marketId: held, by: admin.id, reason: 'ledger_failure' });
    book.mockImplementation(async () => {
      expect(await halt()).toMatchObject({ status: 'undecided' });
      expect(await actions()).toHaveLength(1);
      expect(await order(first)).toMatchObject({ status: 'cancelled' });
    });
    expect(await stopped()).toEqual({ stoppedMarkets: 1, cancelledOrders: 2, heldMarkets: 1 });
    expect(await order(second)).toMatchObject({ status: 'cancelled' });
    expect(await order(personal)).toMatchObject({ status: 'open' });
    expect(await order(locked)).toMatchObject({ status: 'open' });
    expect(book).toHaveBeenCalledExactlyOnceWith([marketId], (await actions())[0]!.createdAt);
    const runtime = await readMarketMakerRuntime(t.db, marketId);
    expect(refresh).toHaveBeenCalledExactlyOnceWith(marketId, runtime!.generation);
  });

  it('cancels the quotes left even if the halt ratio was already undecided', async () => {
    await openOrderIntake(t.db, { adminId: admin.id });
    const marketId = (await createOpenedMarket(t.db)).market.id;
    const id = await postOrder(marketId, (await marketMakerAccountId(t.db))!);
    await setReleaseSetting(t.db, { key, status: 'undecided', value: null, adminId: admin.id });
    const before = await changes();
    expect(await stopped()).toMatchObject({ cancelledOrders: 1, heldMarkets: 0 });
    expect(await changes()).toEqual(before);
    expect(await actions()).toHaveLength(1);
    expect(await order(id)).toMatchObject({ status: 'cancelled' });
  });

  it('rolls back the stage and audit without dispatching when the transaction fails', async () => {
    await setReleaseSetting(t.db, { key, status: 'test', value: 9000, adminId: admin.id });
    const service = t.app.get(ReleaseSettingsService);
    const original = service.stopMarketMakerSupply.bind(service);
    vi.spyOn(service, 'stopMarketMakerSupply').mockImplementationOnce(async (...args) => {
      await original(...args);
      throw new MarketMakerControlError('state');
    });
    const response = await stop();
    expect(response.statusCode, response.body).toBe(409);
    expect(await halt()).toMatchObject({ status: 'test', value: 9000 });
    expect(await changes()).toHaveLength(1);
    expect(await actions()).toEqual([]);
    expect(book).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it.each([
    { status: 'approved', value: 9_700 },
    { status: 'test', value: 8_000 },
  ] as const)('puts back the $status ratio the stop replaced', async ({ status, value }) => {
    await decideMarketMakerSettings(t.db, admin.id);
    await setReleaseSetting(t.db, { key, status: 'approved', value: 9_000, adminId: admin.id });
    await setReleaseSetting(t.db, { key, status, value, adminId: admin.id });
    await stopped();
    expect(await resumed()).toEqual({
      haltAtBp: value,
      status,
      settings: { status: 'ready', keys: [] },
    });
    expect(await halt()).toMatchObject({ status, value, updatedBy: admin.id });
    expect((await changes()).at(-1)).toMatchObject({
      adminId: admin.id,
      payload: {
        key,
        reason: '원인 해결',
        before: { status: 'undecided', value: null },
        after: { status, value },
      },
    });
    expect(await actions('market_maker_resume_all')).toMatchObject([
      {
        adminId: admin.id,
        targetType: 'release_setting',
        targetId: key,
        payload: { reason: '원인 해결', haltAtBp: value, status },
      },
    ]);
  });

  it('starts from the launch ratio when none was decided, naming the settings that still stop every bot', async () => {
    const launch = MARKET_MAKER_HALT_AT_BP_SETTING.launch;
    expect(await stopped()).toMatchObject({ stoppedMarkets: 0 });
    expect(await resumed()).toEqual({
      haltAtBp: launch,
      status: 'approved',
      settings: { status: 'undecided', keys: others },
    });
    expect(await halt()).toMatchObject({ status: 'approved', value: launch });
  });

  it('refuses a restart with nothing stopped, and one of a stop the screen has not shown', async () => {
    await setReleaseSetting(t.db, { key, status: 'approved', value: 9_000, adminId: admin.id });
    const refusedWith = (response: Awaited<ReturnType<typeof resume>>, why: string) => {
      expect(response.statusCode, response.body).toBe(409);
      expect(response.json()).toMatchObject({
        error: { code: 'MARKET_MAKER_CONTROL_NOT_ALLOWED', details: { reason: why } },
      });
    };
    refusedWith(await resume(), 'not_stopped');
    await stopped();
    const seen = await revision();
    expect((await resume()).statusCode).toBe(200);
    // The second click finds the bots on.
    refusedWith(await resume({ expectedRevision: seen }), 'not_stopped');
    // Another stop since: an old screen does not undo it.
    await stopped();
    const before = { halt: await halt(), changes: await changes() };
    refusedWith(await resume({ expectedRevision: seen }), 'stale');
    refusedWith(await resume({ expectedRevision: 'unset' }), 'stale');
    expect({ halt: await halt(), changes: await changes() }).toEqual(before);
    expect(await actions('market_maker_resume_all')).toHaveLength(1);
  });

  it('ends no stop of bots already stopped that the screen has not shown', async () => {
    const second = await makeAdmin();
    const settings = t.app.get(ReleaseSettingsService);
    const launch = MARKET_MAKER_HALT_AT_BP_SETTING.launch;
    // With no ratio ever decided, then with one: the second stop changes no setting either way.
    for (const decided of [false, true]) {
      if (decided)
        await setReleaseSetting(t.db, { key, status: 'approved', value: 9_000, adminId: admin.id });
      await stopped();
      const seen = await revision();
      const again = await stop({ reason: '다른 원인' }, second);
      expect(again.statusCode, again.body).toBe(200);
      const before = { halt: await halt(), changes: await changes() };
      const refused = await resume({ expectedRevision: seen });
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json()).toMatchObject({ error: { details: { reason: 'stale' } } });
      // The other ways to a ratio in force: the item's own change, and the launch values.
      const stale = { code: 'RELEASE_SETTING_NOT_ALLOWED', details: { reason: 'stale' } };
      const reason = '이전 화면';
      await expect(
        settings.change(admin.id, key, {
          status: 'approved',
          value: 9_000,
          reason,
          expectedRevision: seen,
        }),
      ).rejects.toMatchObject(stale);
      const waiting = (await settings.list())
        .filter((item) => awaitsLaunchValue(item))
        .map((item) => ({
          key: item.key,
          expectedRevision: item.revision,
          expectedValue: item.launchValue,
        }));
      expect(waiting.map((item) => item.key)).toContain(key);
      await expect(
        settings.applyLaunchValues(admin.id, {
          reason,
          settings: waiting.map((item) =>
            item.key === key ? { ...item, expectedRevision: seen } : item,
          ),
        }),
      ).rejects.toMatchObject(stale);
      expect({ halt: await halt(), changes: await changes() }).toEqual(before);
      // Once the screen shows the last stop, it ends.
      expect(await resumed()).toMatchObject({ haltAtBp: decided ? 9_000 : launch });
    }
  });

  it('tells the screens which item holds the stop, with a ratio decided before or none', async () => {
    const holding = async () =>
      (await t.app.get(ReleaseSettingsService).list())
        .filter((item) => item.holdsMakerStop)
        .map((item) => item.key);
    // Never stopped: 미정 alone is no stop.
    expect(await holding()).toEqual([]);
    for (let round = 0; round < 2; round += 1) {
      await stopped();
      expect(await holding()).toEqual([key]);
      await resumed();
      expect(await holding()).toEqual([]);
    }
    // The item's own change back to 미정 stops every bot too.
    await setReleaseSetting(t.db, { key, status: 'undecided', value: null, adminId: admin.id });
    expect(await holding()).toEqual([key]);
  });

  it('restarts once when two admins do it together', async () => {
    const second = await makeAdmin();
    await setReleaseSetting(t.db, { key, status: 'approved', value: 9_000, adminId: admin.id });
    await stopped();
    const answers = await Promise.all([resume(), resume({}, second)]);
    expect(answers.map((response) => response.statusCode).sort()).toEqual([200, 409]);
    expect(await actions('market_maker_resume_all')).toHaveLength(1);
    expect(await halt()).toMatchObject({ status: 'approved', value: 9_000 });
  });

  it('takes a restart from an admin only, with a reason and a revision', async () => {
    await stopped();
    expect((await resume({}, await signUpTestUser(t))).statusCode).toBe(403);
    expect((await resume({ expectedAccountId: 'another' })).statusCode).toBe(403);
    for (const overrides of [
      { expectedAccountId: undefined },
      { reason: undefined },
      { reason: '  ' },
      { expectedRevision: undefined },
      { value: 9_000 },
    ])
      expect((await resume(overrides)).statusCode).toBe(400);
    expect(await halt()).toBeUndefined();
    expect(await actions('market_maker_resume_all')).toEqual([]);
  });
});
