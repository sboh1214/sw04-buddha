import { randomUUID } from 'node:crypto';
import { lockMarket, schema } from '@buddha/db';
import {
  completeOnboarding,
  createMarket,
  createMarketPause,
  createOpenedMarket,
  passMarketClose,
  resumeMarket,
} from '@buddha/db/test';
import {
  adminMarketRecommendationsSchema,
  type AdminMarketRecommendations,
  type UpdateMarketRecommendationBody,
} from '@buddha/shared';
import { asc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AdminGuard } from '../auth/admin.guard.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { hasTestInfra } from '../test/setup-env.js';
import { waitForLockWaiter } from '../test/wait.js';
import { MarketRecommendationsService } from './market-recommendations.service.js';

const BASE = '/api/v1/admin/market-recommendations';
const { adminActions, marketRecommendations, profiles } = schema;

describe.skipIf(!hasTestInfra)('admin market recommendations (#455)', () => {
  let t: TestApp;
  let admin: TestUser;
  const operator = async () => {
    const account = await signUpTestUser(t);
    await t.db.update(profiles).set({ role: 'admin' }).where(eq(profiles.userId, account.id));
    await t.app.get(AdminGuard).invalidate(account.id);
    await completeOnboarding(t.db, { userId: account.id });
    return account;
  };
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
    admin = await operator();
  });

  const market = (input: Parameters<typeof createMarket>[1] = {}) =>
    createMarket(t.db, { createdBy: admin.id, ...input });
  const get = (marketId: string) =>
    t.app.inject({
      method: 'GET',
      url: BASE + '?marketId=' + marketId,
      headers: { cookie: admin.cookie },
    });
  const put = (
    marketId: string,
    recommendation: UpdateMarketRecommendationBody['recommendation'],
    expectedPlacementId: string | null = null,
    who = admin,
    expectedAccountId = who.id,
  ) =>
    t.app.inject({
      method: 'PUT',
      url: BASE + '/' + marketId,
      headers: {
        origin: 'http://localhost:3000',
        cookie: who.cookie,
        'content-type': 'application/json',
      },
      payload: { expectedAccountId, expectedPlacementId, recommendation },
    });
  function state(res: {
    statusCode: number;
    body: string;
    json: () => unknown;
  }): Omit<AdminMarketRecommendations, 'asOf'> {
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as { data: unknown };
    const data = adminMarketRecommendationsSchema.parse(body.data);
    expect(body).toEqual({ data });
    const { asOf, ...result } = data;
    if (result.selected) {
      expect(Date.parse(result.selected.startsAt)).toBeLessThanOrEqual(Date.parse(asOf));
      expect(Date.parse(asOf)).toBeLessThan(Date.parse(result.selected.expiresAt));
    }
    return result;
  }
  const audit = () =>
    t.db
      .select()
      .from(adminActions)
      .where(eq(adminActions.type, 'market_recommendation_change'))
      .orderBy(asc(adminActions.createdAt), asc(adminActions.id));

  it('assigns a card recommendation, renews into a slot and clears with an audit trail', async () => {
    const { id, title } = await market();
    const empty = { marketId: id, selected: null, slots: [] };
    expect(state(await get(id))).toEqual(empty);
    const first = state(await put(id, { slot: null }));
    const current = first.selected!;
    expect(first.slots).toEqual([]);
    expect(current.slot).toBeNull();
    expect(Date.parse(current.expiresAt) - Date.parse(current.startsAt)).toBe(24 * 3_600_000);

    const moved = state(await put(id, { slot: 2, durationHours: 72 }, current.id));
    const next = moved.selected!;
    expect(next.id).not.toBe(current.id);
    expect(next.slot).toBe(2);
    expect(Date.parse(next.expiresAt) - Date.parse(next.startsAt)).toBe(72 * 3_600_000);
    expect(moved.slots).toEqual([{ marketId: id, slot: 2, title, expiresAt: next.expiresAt }]);
    expect(state(await get(id))).toEqual(moved);
    expect(state(await put(id, null, next.id))).toEqual(empty);
    expect(state(await put(id, null))).toEqual(empty);
    const changes = await audit();
    expect(changes.map((r) => r.payload)).toEqual([
      { previous: null, next: current },
      { previous: current, next: next },
      { previous: next, next: null },
    ]);
    for (const row of changes)
      expect(row).toMatchObject({ adminId: admin.id, targetType: 'market', targetId: id });
    expect(changes[0]!.createdAt.toISOString()).toBe(current.startsAt);
    expect(await t.db.select().from(marketRecommendations)).toEqual([]);
  });

  it('rejects a fourth slot, an occupied one and a stale replacement without displacing anybody', async () => {
    const a = await market();
    const b = await market();
    const c = await market();
    const d = await market();
    const current = state(await put(a.id, { slot: 3 })).selected!;
    state(await put(b.id, { slot: 1 }));
    state(await put(c.id, { slot: 2 }));
    expect((await put(d.id, { slot: 4 })).statusCode).toBe(400);
    const conflict = await put(a.id, { slot: 1 }, current.id);
    expect(conflict.statusCode).toBe(400);
    expect(conflict.json()).toMatchObject({
      error: {
        code: 'VALIDATION_ERROR',
        details: [{ path: ['recommendation', 'slot'], message: 'occupied' }],
      },
    });
    expect((await put(d.id, { slot: 2 })).statusCode).toBe(400);
    expect((await put(b.id, { slot: null })).statusCode).toBe(400);
    expect(state(await get(a.id)).selected).toEqual(current);
    expect(state(await get(d.id)).slots.map((s) => s.marketId)).toEqual([b.id, c.id, a.id]);
    expect(await audit()).toHaveLength(3);
    expect(state(await put(d.id, { slot: null })).selected?.slot).toBeNull();
  });

  it('serializes competing slot claims and rejects a stale edit or release of a newer assignment', async () => {
    const other = await operator();
    const a = await market();
    const b = await market();
    const results = await Promise.all([
      put(a.id, { slot: 1 }),
      put(b.id, { slot: 1 }, null, other),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 400]);
    const winner = state(results.find((r) => r.statusCode === 200)!);
    expect(winner.slots.map((s) => s.marketId)).toEqual([winner.marketId]);
    const expected = winner.selected!.id;
    const edits = await Promise.all([
      put(winner.marketId, { slot: 2 }, expected),
      put(winner.marketId, { slot: 3 }, expected, other),
    ]);
    expect(edits.map((r) => r.statusCode).sort()).toEqual([200, 400]);
    const changed = state(edits.find((r) => r.statusCode === 200)!);
    const stale = await put(winner.marketId, null, expected);
    expect(stale.statusCode).toBe(400);
    expect(stale.json()).toMatchObject({
      error: { details: [{ path: ['expectedPlacementId'], message: 'stale' }] },
    });
    expect(state(await get(winner.marketId))).toEqual(changed);
    expect(await audit()).toHaveLength(2);
  });

  it('reads the clock, assignment and slot in one statement during a renewal', async () => {
    const { id } = await market();
    const previous = state(await put(id, { slot: 2 }));
    const statements: string[] = [];
    const recording = drizzle({
      client: t.db.$client,
      schema,
      casing: 'snake_case',
      logger: { logQuery: (text) => statements.push(text) },
    });
    const reader = new MarketRecommendationsService(recording);
    const [renewal, snapshot] = await Promise.all([
      put(id, { slot: 2, durationHours: 48 }, previous.selected!.id),
      reader.get(id),
    ]);
    const renewed = state(renewal);
    // Either version may be visible. There is never a vacant slot between versions.
    const { asOf, ...view } = snapshot;
    expect([previous, renewed]).toContainEqual(view);
    expect(Date.parse(asOf)).toBeGreaterThanOrEqual(Date.parse(view.selected!.startsAt));
    expect(Date.parse(asOf)).toBeLessThan(Date.parse(view.selected!.expiresAt));
    expect(statements).toEqual([expect.stringContaining('statement_timestamp()')]);
    expect(state(await get(id))).toEqual(renewed);
  });

  it('waits for the physical slot holder’s pending close extension before reclaiming', async () => {
    const holder = await market();
    const claimant = await market();
    const original = state(await put(holder.id, { slot: 1 }));
    // Reproduce the point where the old deadline has passed but a supplement
    // extending it is still uncommitted. The status revision does not change.
    await passMarketClose(t.db, holder.id);
    const { claim } = await t.db.transaction(async (tx) => {
      await lockMarket(tx, holder.id);
      await tx.execute(sql`SELECT set_config('buddha.rule_supplement', ${holder.id}, true)`);
      await tx
        .update(schema.markets)
        .set({ closeAt: holder.closeAt })
        .where(eq(schema.markets.id, holder.id));
      const claim = put(claimant.id, { slot: 1 });
      await waitForLockWaiter(t.db.$client, 'the claim waits for the slot holder’s supplement');
      return { claim };
    });
    const conflict = await claim;
    expect(conflict.statusCode).toBe(400);
    expect(conflict.json()).toMatchObject({
      error: { details: [{ path: ['recommendation', 'slot'], message: 'occupied' }] },
    });
    expect(state(await get(holder.id))).toEqual(original);
    expect(state(await get(claimant.id)).selected).toBeNull();
    expect(await audit()).toHaveLength(1);
  });

  it('treats expiry as final and reclaims a stale slot without a worker', async () => {
    const { id } = await market();
    const next = await market();
    const assigned = state(await put(id, { slot: 1, durationHours: 1 })).selected!;
    expect(Date.parse(assigned.expiresAt) - Date.parse(assigned.startsAt)).toBe(3_600_000);
    await t.db
      .update(marketRecommendations)
      .set({
        startsAt: sql`${marketRecommendations.startsAt} - interval '2 hours'`,
        expiresAt: sql`${marketRecommendations.expiresAt} - interval '2 hours'`,
      })
      .where(eq(marketRecommendations.marketId, id));
    expect(state(await get(id))).toEqual({ marketId: id, selected: null, slots: [] });
    expect((await put(id, { slot: 1 }, assigned.id)).statusCode).toBe(400);
    expect(state(await put(next.id, { slot: 1 })).slots).toMatchObject([
      { marketId: next.id, slot: 1 },
    ]);
    expect(await audit()).toHaveLength(2);
  });

  it('ends on pause and never revives when the same market resumes', async () => {
    const {
      market: { id },
    } = await createOpenedMarket(t.db);
    const active = state(await put(id, { slot: 3 }));
    await createMarketPause(t.db, { marketId: id });
    expect(state(await get(id))).toEqual({ marketId: id, selected: null, slots: [] });
    await resumeMarket(t.db, id);
    expect(state(await get(id))).toEqual({ marketId: id, selected: null, slots: [] });
    expect((await put(id, null, active.selected!.id)).statusCode).toBe(400);
    expect(state(await put((await market()).id, { slot: 3 })).slots).toHaveLength(1);
    expect(state(await put(id, { slot: null })).selected?.id).not.toBe(active.selected!.id);
  });

  it('uses the database close even before the worker runs', async () => {
    const { id } = await market();
    state(await put(id, { slot: 2 }));
    await passMarketClose(t.db, id);
    expect(state(await get(id))).toEqual({ marketId: id, selected: null, slots: [] });
    expect((await put(id, { slot: 2 })).statusCode).toBe(400);
    expect(state(await put((await market()).id, { slot: 2 })).slots).toHaveLength(1);
  });

  it('refuses unknown, malformed or non-trading markets and a switched account', async () => {
    const unknown = randomUUID();
    expect((await get(unknown)).statusCode).toBe(404);
    expect((await put(unknown, { slot: 1 })).statusCode).toBe(404);
    expect((await get('bad')).statusCode).toBe(400);
    expect((await put('bad', { slot: 1 })).statusCode).toBe(400);
    for (const status of ['draft', 'scheduled', 'paused', 'closed'] as const) {
      const { id } = await market({ status });
      const refusal = await put(id, { slot: null });
      expect(refusal.statusCode).toBe(400);
      expect(refusal.json()).toMatchObject({ error: { details: [{ path: ['marketId'] }] } });
    }
    const { id } = await market();
    for (const durationHours of [0, 73, 1.1])
      expect((await put(id, { slot: 1, durationHours })).statusCode).toBe(400);
    const mismatch = await put(id, { slot: 1 }, null, admin, 'other');
    expect(mismatch.statusCode).toBe(403);
    expect(mismatch.json()).toMatchObject({
      error: { details: [{ path: ['expectedAccountId'] }] },
    });
    expect(await t.db.select().from(marketRecommendations)).toEqual([]);
    expect(await audit()).toEqual([]);
  });
});
