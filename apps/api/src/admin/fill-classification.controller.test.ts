import { schema } from '@buddha/db';
import {
  completeOnboarding,
  createMarket,
  createStartGrant,
  createWatch,
  openOrderIntake,
  placeTestOrder,
} from '@buddha/db/test';
import { adminClassifiableFillSchema, fillClassificationSchema } from '@buddha/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminGuard } from '../auth/admin.guard.js';
import { MarketPublisher } from '../realtime/market-publisher.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { hasTestInfra } from '../test/setup-env.js';
import { FillClassificationService } from './fill-classification.service.js';

const origin = 'http://localhost:3000';
const reason = 'CLASSIFICATION_PRIVATE_REASON_SENTINEL';
describe.skipIf(!hasTestInfra)('fill classification API (#132)', () => {
  let t: TestApp;
  let admin: TestUser, member: TestUser, other: TestUser;
  let market: typeof schema.markets.$inferSelect;
  let fillId: string;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    vi.restoreAllMocks();
    await t.reset();
    admin = await person(true);
    member = await person();
    other = await person();
    await createStartGrant(t.db, { userId: member.id, amountCoin: 10000n });
    await createStartGrant(t.db, { userId: other.id, amountCoin: 10000n });
    await openOrderIntake(t.db, { adminId: admin.id });
    market = await createMarket(t.db, { createdBy: admin.id });
    fillId = await pair();
  });
  async function person(isAdmin = false) {
    const who = await signUpTestUser(t);
    await completeOnboarding(t.db, { userId: who.id });
    if (isAdmin) {
      await t.db
        .update(schema.profiles)
        .set({ role: 'admin' })
        .where(eq(schema.profiles.userId, who.id));
      await t.app.get(AdminGuard).invalidate(who.id);
    }
    return who;
  }
  /** One fill of `qty` in `market`, worth 60 a contract to the volumes. */
  async function pair(qty = 1) {
    await placeTestOrder(t.db, {
      marketId: market.id,
      ownerId: other.id,
      outcome: 'NO',
      side: 'buy',
      limitPriceCoin: 40,
      qty,
      timeInForce: 'gtc',
    });
    const done = await placeTestOrder(t.db, {
      marketId: market.id,
      ownerId: member.id,
      outcome: 'YES',
      side: 'buy',
      limitPriceCoin: 60,
      qty,
      timeInForce: 'gtc',
    });
    if (done.kind !== 'placed' || done.fills.length !== 1) throw new Error('actual fill required');
    return String(done.fills[0]!.id);
  }
  const base = () => `/api/v1/admin/fills/${fillId}`;
  const get = (path = '', who: TestUser | undefined = admin) =>
    t.app.inject({
      method: 'GET',
      url: `${base()}${path}`,
      headers: who ? { cookie: who.cookie } : {},
    });
  const post = (body: Record<string, unknown> = {}, who = admin) =>
    t.app.inject({
      method: 'POST',
      url: `${base()}/classifications`,
      headers: { origin, cookie: who.cookie },
      payload: { expectedAccountId: who.id, reason, ...body },
    });
  const parse = (r: { json: <T>() => T }) =>
    adminClassifiableFillSchema.parse(r.json<{ data: unknown }>().data);
  async function classify(action: 'mark' | 'clear' = 'mark', who = admin) {
    const fill = parse(await get('', who));
    const response = await post({ action, baseRevision: fill.classificationRevision }, who);
    expect(response.statusCode, response.body).toBe(200);
    return parse(response);
  }
  const approvals = () =>
    t.db
      .select()
      .from(schema.approvalRequests)
      .where(eq(schema.approvalRequests.kind, 'fill_classification'));
  const audit = () =>
    t.db.select().from(schema.adminActions).where(eq(schema.adminActions.targetType, 'fill'));
  async function economics() {
    return {
      fills: await t.db.select().from(schema.fills).orderBy(schema.fills.id),
      orders: await t.db.select().from(schema.orders).orderBy(schema.orders.id),
      ledger: await t.db.select().from(schema.ledgerEntries).orderBy(schema.ledgerEntries.id),
      balances: await t.db.select().from(schema.balances).orderBy(schema.balances.accountId),
      positions: await t.db
        .select()
        .from(schema.positions)
        .orderBy(schema.positions.userId, schema.positions.marketId, schema.positions.outcome),
    };
  }
  async function row() {
    return (await t.db.select().from(schema.markets).where(eq(schema.markets.id, market.id)))[0]!;
  }

  it('marks a fill in one action, emits only generic statistics after COMMIT, and clears it as another immutable record', async () => {
    const before = await economics();
    const original = await row();
    const publish = vi
      .spyOn(t.app.get(MarketPublisher), 'publishMarket')
      .mockImplementation(async (id, event) => {
        expect(id).toBe(market.id);
        expect(event.type).toBe('market:stats');
        expect(await t.db.select().from(schema.fillClassifications)).toHaveLength(
          publish.mock.calls.length,
        );
        expect(event).not.toHaveProperty('reason');
        expect(event).not.toHaveProperty('classificationRevision');
      });
    const marked = await classify();
    expect(marked).toMatchObject({
      excluded: true,
      classificationRevision: '1',
      classification: { action: 'mark', performedBy: { id: admin.id }, reason },
    });
    expect(await approvals()).toEqual([
      expect.objectContaining({
        id: marked.classification!.approvalId,
        status: 'approved',
        requestedBy: admin.id,
        decidedBy: admin.id,
      }),
    ]);
    expect(await audit()).toEqual([
      expect.objectContaining({
        type: 'fill_classification',
        adminId: admin.id,
        targetId: fillId,
        payload: { approvalId: marked.classification!.approvalId, action: 'mark', reason },
      }),
    ]);
    expect(await row()).toMatchObject({
      traderCount: 0,
      tradeCount: original.tradeCount,
      volumeCoin: original.volumeCoin,
      lastPrice: original.lastPrice,
      lastFillAt: original.lastFillAt,
    });
    expect(await economics()).toEqual(before);
    expect(publish).toHaveBeenCalledTimes(1);
    const cleared = await classify('clear');
    expect(cleared).toMatchObject({ excluded: false, classificationRevision: '2' });
    expect((await row()).traderCount).toBe(2);
    expect(await economics()).toEqual(before);
    expect(publish).toHaveBeenCalledTimes(2);
    type HistoryPage = { data: unknown[]; meta: { nextCursor: string } };
    for (const read of [
      (query: string) => get(`/classifications?${query}`),
      (query: string) =>
        t.app.inject({
          method: 'GET',
          url: `/api/v1/admin/fill-classifications?${query}`,
          headers: { cookie: admin.cookie },
        }),
    ]) {
      const response = await read('limit=1');
      expect(response.statusCode, response.body).toBe(200);
      const first = response.json<HistoryPage>();
      expect(first.data.map((item) => fillClassificationSchema.parse(item))).toEqual([
        cleared.classification,
      ]);
      const last = await read(`limit=1&cursor=${encodeURIComponent(first.meta.nextCursor)}`);
      expect(last.json<HistoryPage>().data).toEqual([marked.classification]);
    }
  });
  it('lists only its own fill’s classifications, and every fill’s across markets', async () => {
    const first = await classify();
    const firstId = fillId;
    fillId = await pair();
    const second = await classify();
    const own = (await get('/classifications')).json<{ data: unknown[] }>().data;
    expect(own).toEqual([second.classification]);
    fillId = firstId;
    expect((await get('/classifications')).json<{ data: unknown[] }>().data).toEqual([
      first.classification,
    ]);
    const all = await t.app.inject({
      method: 'GET',
      url: '/api/v1/admin/fill-classifications',
      headers: { cookie: admin.cookie },
    });
    expect(all.json<{ data: unknown[] }>().data).toEqual([
      second.classification,
      first.classification,
    ]);
  });
  it('keeps identities, private evidence and classifications off every public market projection', async () => {
    const marked = await classify();
    for (const url of [
      `/api/v1/markets/${market.slug}`,
      '/api/v1/markets?sort=recommended',
      '/api/v1/markets?sort=volume',
      `/api/v1/markets/${market.id}/fills`,
      `/api/v1/markets/${market.id}/ticks`,
    ]) {
      const response = await t.app.inject({ method: 'GET', url });
      expect(response.statusCode, `${url}: ${response.body}`).toBe(200);
      for (const forbidden of [
        reason,
        admin.id,
        marked.classification!.approvalId,
        'classificationRevision',
        'classificationCutoff',
        'excluded',
        'fillClassifications',
      ])
        expect(response.body, `${url}: ${forbidden}`).not.toContain(forbidden);
    }
    const detail = await t.app.inject({ method: 'GET', url: `/api/v1/markets/${market.slug}` });
    expect(
      detail.json<{ data: { traderCount: number; tradeCount: number; volumeCoin: string } }>().data,
    ).toMatchObject({ traderCount: 0, tradeCount: 1, volumeCoin: '60' });
  });
  it('refuses an unknown field, another account’s screen, malformed paths and unknown fills before any write', async () => {
    const before = await economics();
    const body = { action: 'mark', baseRevision: '0' };
    expect((await post({ ...body, approvalId: 'x' })).statusCode).toBe(400);
    expect((await post({ ...body, reason: ' ' })).statusCode).toBe(400);
    expect((await post({ ...body, expectedAccountId: member.id })).statusCode).toBe(403);
    const at = (id: string) =>
      t.app.inject({
        method: 'GET',
        url: `/api/v1/admin/fills/${id}`,
        headers: { cookie: admin.cookie },
      });
    expect((await at('9007199254740992')).statusCode).toBe(400);
    expect((await at('9007199254740991')).statusCode).toBe(404);
    expect(await t.db.select().from(schema.fillClassifications)).toEqual([]);
    expect(await approvals()).toEqual([]);
    expect(await economics()).toEqual(before);
  });
  it('requires a current administrator even after the session guard cached admin status', async () => {
    const fill = parse(await get());
    await t.db
      .update(schema.profiles)
      .set({ role: 'user' })
      .where(eq(schema.profiles.userId, admin.id));
    const refused = await post({ action: 'mark', baseRevision: fill.classificationRevision });
    expect(refused.statusCode, refused.body).toBe(403);
    expect(await approvals()).toEqual([]);
    expect(await t.db.select().from(schema.fillClassifications)).toEqual([]);
  });
  it('rolls back approval, execution, stats and audit without an event when the response read fails', async () => {
    const before = await row();
    const economicsBefore = await economics();
    const publish = vi
      .spyOn(t.app.get(MarketPublisher), 'publishMarket')
      .mockResolvedValue(undefined);
    const service: FillClassificationService = t.app.get(FillClassificationService);
    vi.spyOn(
      service as unknown as { readFill: () => Promise<unknown> },
      'readFill',
    ).mockRejectedValueOnce(new Error('fixture projection failure'));
    expect((await post({ action: 'mark', baseRevision: '0' })).statusCode).toBe(500);
    expect(await row()).toEqual(before);
    expect(await economics()).toEqual(economicsBefore);
    expect(await t.db.select().from(schema.fillClassifications)).toEqual([]);
    expect(await approvals()).toEqual([]);
    expect(await audit()).toEqual([]);
    expect(publish).not.toHaveBeenCalled();
  });
  it('applies one of two sends of the same screen and refuses the other as stale', async () => {
    const body = { action: 'mark', baseRevision: '0' };
    const responses = await Promise.all([post(body), post(body)]);
    expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const refused = responses.find((r) => r.statusCode === 409)!;
    expect(refused.json()).toMatchObject({
      error: { code: 'FILL_CLASSIFICATION_NOT_ALLOWED', details: { reason: 'stale' } },
    });
    expect(await t.db.select().from(schema.fillClassifications)).toHaveLength(1);
    expect(await approvals()).toHaveLength(1);
    expect(await audit()).toHaveLength(1);
    const unchanged = await post({ action: 'mark', baseRevision: '1' });
    expect(unchanged.statusCode, unchanged.body).toBe(409);
    expect(unchanged.json()).toMatchObject({ error: { details: { reason: 'unchanged' } } });
  });
  it.each(['recommended', 'volume'])(
    'pins the internal exclusion prefix through public %s pagination without exposing it',
    async (sort) => {
      const firstMarket = market;
      market = await createMarket(t.db, { createdBy: admin.id });
      const otherMarket = market;
      const one = await pair(),
        two = await pair();
      const list = (cursor?: string) =>
        t.app.inject({
          method: 'GET',
          url: `/api/v1/markets?sort=${sort}&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        });
      const before = await list();
      expect(before.statusCode, before.body).toBe(200);
      const first = before.json<{ data: { id: string }[]; meta: { nextCursor: string } }>();
      expect(first.data[0]?.id).toBe(otherMarket.id);
      for (const target of [one, two]) {
        fillId = target;
        await classify();
      }
      const second = await list(first.meta.nextCursor);
      expect(second.statusCode, second.body).toBe(200);
      expect(second.json<{ data: { id: string }[] }>().data.map((r) => r.id)).toEqual([
        firstMarket.id,
      ]);
      expect((await list()).json<{ data: { id: string }[] }>().data[0]?.id).toBe(firstMarket.id);
      expect(Buffer.from(first.meta.nextCursor, 'base64url').toString()).not.toContain(
        otherMarket.id,
      );
      const malformed = await list(first.meta.nextCursor.slice(0, -4) + 'AAAA');
      expect(malformed.statusCode, malformed.body).toBe(200);
    },
  );
  it('ranks 거래량 순 and 추천 without one marked abnormal fill, on the home and the watchlist (#63)', async () => {
    // The lighter market: 60 + 60. The heavier one: 180 + 60, then 60 once its big fill is marked,
    // still above the idle market's 0 (excluding the whole market would tie it with idle, and the
    // later opening would put idle first).
    const lighter = market;
    await pair();
    market = await createMarket(t.db, { createdBy: admin.id });
    const heavier = market;
    const big = await pair(3);
    await pair();
    const idle = await createMarket(t.db, {
      createdBy: admin.id,
      openAt: new Date(heavier.openAt!.getTime() + 1),
    });
    for (const watched of [lighter, heavier, idle])
      await createWatch(t.db, { userId: member.id, marketId: watched.id });
    const urls = ['recommended', 'volume'].flatMap((sort) => [
      `/api/v1/markets?sort=${sort}`,
      `/api/v1/me/watchlist?sort=${sort}`,
    ]);
    const page = async (url: string) => {
      const response = await t.app.inject({
        method: 'GET',
        url,
        headers: { cookie: member.cookie },
      });
      expect(response.statusCode, `${url}: ${response.body}`).toBe(200);
      return response.json<{ data: { id: string }[]; meta: { nextCursor: string | null } }>();
    };
    const orders = async () => {
      const seen: { url: string; ids: string[] }[] = [];
      for (const url of urls) seen.push({ url, ids: (await page(url)).data.map((r) => r.id) });
      return seen;
    };
    expect(await orders()).toEqual(
      urls.map((url) => ({ url, ids: [heavier.id, lighter.id, idle.id] })),
    );
    const first = await page('/api/v1/markets?sort=volume&limit=1');
    expect(first.data.map((r) => r.id)).toEqual([heavier.id]);
    fillId = big;
    await classify();
    expect(await orders()).toEqual(
      urls.map((url) => ({ url, ids: [lighter.id, heavier.id, idle.id] })),
    );
    // A page read before the mark keeps its cutoff: heavier (240 then, 60 now) does not return.
    const cursor = encodeURIComponent(first.meta.nextCursor!);
    const rest = await page(`/api/v1/markets?sort=volume&limit=2&cursor=${cursor}`);
    expect(rest.data.map((r) => r.id)).toEqual([lighter.id, idle.id]);
  });
  it('allows only admins and requires onboarding for every read/write surface', async () => {
    for (const path of ['', '/classifications']) {
      expect((await t.app.inject({ method: 'GET', url: `${base()}${path}` })).statusCode).toBe(401);
      expect((await get(path, member)).statusCode).toBe(403);
    }
    expect((await post({ action: 'mark', baseRevision: '0' }, member)).statusCode).toBe(403);
    const fresh = await signUpTestUser(t);
    await t.db
      .update(schema.profiles)
      .set({ role: 'admin' })
      .where(eq(schema.profiles.userId, fresh.id));
    await t.app.get(AdminGuard).invalidate(fresh.id);
    const unonboarded = await get('', fresh);
    expect(unonboarded.statusCode).toBe(409);
    expect(unonboarded.json()).toMatchObject({ error: { code: 'ONBOARDING_REQUIRED' } });
    expect(
      (
        await t.app.inject({
          method: 'GET',
          url: '/api/v1/admin/fill-classifications',
          headers: { cookie: member.cookie },
        })
      ).statusCode,
    ).toBe(403);
  });
});
