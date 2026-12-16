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
  openOrderIntake,
  placeTestOrder,
  setReleaseSetting,
  withLedgerGuardsOff,
} from '@buddha/db/test';
import {
  MARKET_MAKER_HALT_AT_BP_SETTING,
  stopAllMarketMakersResultSchema,
  type ReleaseSettingChangeResult,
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
const settings = '/api/v1/admin/release-settings';
const { key } = MARKET_MAKER_HALT_AT_BP_SETTING;
const reason = 'PRIVATE_BOT_STOP';

describe.skipIf(!hasTestInfra)('global market maker stop (#422)', () => {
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
  const actions = () =>
    t.db
      .select()
      .from(schema.adminActions)
      .where(eq(schema.adminActions.type, 'market_maker_stop_all'));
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
  const order = async (id: string) =>
    (await t.db.select().from(schema.orders).where(eq(schema.orders.id, id)))[0];
  async function postOrder(marketId: string, ownerId: string) {
    const posted = await placeTestOrder(t.db, { marketId, ownerId });
    if (posted.kind !== 'placed' || posted.order.status !== 'open')
      throw new Error('expected an open order');
    return posted.order.id;
  }

  async function requestHaltValue(value: number) {
    const response = await t.app.inject({
      method: 'PATCH',
      url: `${settings}/${key}`,
      headers: { origin, cookie: admin.cookie },
      payload: { expectedAccountId: admin.id, reason: '재검토', status: 'test', value },
    });
    expect(response.statusCode, response.body).toBe(200);
    const change = response.json<{ data: ReleaseSettingChangeResult }>().data;
    expect(change.outcome).toBe('requested');
    return (who: TestUser) =>
      t.app.inject({
        method: 'POST',
        url: `${settings}/change-requests/${change.request!.id}/approve`,
        headers: { origin, cookie: who.cookie },
        payload: { expectedAccountId: who.id, reason: '확인했습니다' },
      });
  }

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

  it('stops with one admin, audits once per setting change and keeps restoration under review', async () => {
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
        path: 'one_admin',
        basis: 'undecided_stop',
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
    const second = await makeAdmin();
    const approve = await requestHaltValue(9000);
    expect((await approve(admin)).statusCode).toBe(409);
    expect(await halt()).toMatchObject({ status: 'undecided', value: null });
    const approved = await approve(second);
    expect(approved.statusCode, approved.body).toBe(200);
    expect(await halt()).toMatchObject({ status: 'test', value: 9000, updatedBy: second.id });
  });

  it('invalidates an earlier request to loosen the halt stage', async () => {
    const second = await makeAdmin();
    await setReleaseSetting(t.db, { key, status: 'test', value: 9000, adminId: admin.id });
    const approve = await requestHaltValue(9500);
    await stopped();
    const stale = await approve(second);
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json()).toMatchObject({
      error: { code: 'RELEASE_SETTING_NOT_ALLOWED', details: { reason: 'stale' } },
    });
    expect(await halt()).toMatchObject({ status: 'undecided', value: null });
  });

  it('reports an asset refusal and rolls back the setting when aggregate bid locks disagree', async () => {
    await openOrderIntake(t.db, { adminId: admin.id });
    const { market } = await createOpenedMarket(t.db, { m15Rules: true });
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
    const marketId = (await createOpenedMarket(t.db, { m15Rules: true })).market.id;
    const held = (await createOpenedMarket(t.db, { m15Rules: false })).market.id;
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

  it('cleans up legacy quotes even if the halt stage was already withdrawn', async () => {
    await openOrderIntake(t.db, { adminId: admin.id });
    const marketId = (await createOpenedMarket(t.db, { m15Rules: false })).market.id;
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
});
