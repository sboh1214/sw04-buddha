import { MARKET_STATUSES, canTransitionMarket } from '@buddha/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MarketTransitionError, transitionMarket } from './market-transitions.js';
import { marketEvents, markets } from './schema/index.js';
import { createMarket, createUser } from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';

describe.skipIf(!hasTestDb())('transitionMarket (#174, docker test profile)', () => {
  let t: TestDb;

  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
  });

  const eventsOf = (marketId: string) =>
    t.db.select().from(marketEvents).where(eq(marketEvents.marketId, marketId));

  it('writes who, when, from and to, and keys the market on that event', async () => {
    // The judgement's publication (#152) as the shape of an admin's transition with columns set
    // beside the status; `approveMarketJudgement` (market-judgement.test.ts) is the real one.
    const { user: admin } = await createUser(t.db, { role: 'admin' });
    const market = await createMarket(t.db, { status: 'closed' });
    const at = new Date('2026-11-02T03:04:05.678Z');
    const disputeDeadline = new Date(at.getTime() + 24 * 60 * 60 * 1000);
    const eventId = await t.db.transaction((tx) =>
      transitionMarket(tx, {
        marketId: market.id,
        from: 'closed',
        to: 'provisional',
        type: 'provisional',
        actorId: admin.id,
        payload: { version: 1, result: 'YES' },
        at,
        set: { resolvedResult: 'YES', judgementVersion: 1, disputeDeadline },
      }),
    );
    expect(await eventsOf(market.id)).toEqual([
      expect.objectContaining({
        id: eventId,
        type: 'provisional',
        actorId: admin.id,
        fromStatus: 'closed',
        toStatus: 'provisional',
        payload: { version: 1, result: 'YES' },
        createdAt: at,
      }),
    ]);
    const [row] = await t.db.select().from(markets).where(eq(markets.id, market.id));
    expect(row).toMatchObject({
      status: 'provisional',
      statusEventId: eventId,
      updatedAt: at,
      resolvedResult: 'YES',
      judgementVersion: 1,
      disputeDeadline,
      resolvedAt: null,
    });
  });

  it('refuses the interim closed → resolved edge since #152 (ADR-0103)', async () => {
    // ADR-0046's immediate judgement by one admin is gone: a CLOSED market goes PROVISIONAL first,
    // and only the worker confirms it at its dispute deadline.
    expect(canTransitionMarket('closed', 'resolved')).toBe(false);
    const { user: admin } = await createUser(t.db, { role: 'admin' });
    const market = await createMarket(t.db, { status: 'closed' });
    await expect(
      t.db.transaction((tx) =>
        transitionMarket(tx, {
          marketId: market.id,
          from: 'closed',
          to: 'resolved',
          type: 'resolved',
          actorId: admin.id,
          payload: { result: 'YES' },
          at: new Date(),
          set: { resolvedResult: 'YES', resolvedAt: new Date() },
        }),
      ),
    ).rejects.toThrow(new MarketTransitionError('closed', 'resolved'));
    expect(await eventsOf(market.id)).toEqual([]);
    const [row] = await t.db.select().from(markets).where(eq(markets.id, market.id));
    expect(row).toMatchObject({ status: 'closed', resolvedResult: null, resolvedAt: null });
  });

  it('records the worker as a null actor', async () => {
    const market = await createMarket(t.db, { status: 'resolved', resolvedResult: 'NO' });
    await t.db.transaction((tx) =>
      transitionMarket(tx, {
        marketId: market.id,
        from: 'resolved',
        to: 'settling',
        type: 'settling',
        actorId: null,
        at: new Date(),
      }),
    );
    expect(await eventsOf(market.id)).toEqual([
      expect.objectContaining({ actorId: null, fromStatus: 'resolved', toStatus: 'settling' }),
    ]);
  });

  it('refuses every pair the lifecycle does not allow, writing nothing', async () => {
    const refused = MARKET_STATUSES.flatMap((from) =>
      MARKET_STATUSES.filter((to) => !canTransitionMarket(from, to)).map((to) => [from, to]),
    );
    expect(refused.length).toBeGreaterThan(0);
    for (const [from, to] of refused) {
      const market = await createMarket(t.db, { status: from! });
      await expect(
        t.db.transaction((tx) =>
          transitionMarket(tx, {
            marketId: market.id,
            from: from!,
            to: to!,
            type: 'closed',
            actorId: null,
            at: new Date(),
          }),
        ),
      ).rejects.toBeInstanceOf(MarketTransitionError);
      expect(await eventsOf(market.id)).toEqual([]);
      const [row] = await t.db.select().from(markets).where(eq(markets.id, market.id));
      expect(row!.status).toBe(from);
    }
  });

  it('takes draft → scheduled under the seed event alone (ADR-0210)', async () => {
    // The lifecycle allows the edge for the seed's promotion; any other event (an API action that
    // lost its own status check, say) is refused before anything is written.
    expect(canTransitionMarket('draft', 'scheduled')).toBe(true);
    const { user: admin } = await createUser(t.db, { role: 'admin' });
    for (const type of ['approved', 'submitted', 'created'] as const) {
      const market = await createMarket(t.db, { status: 'draft' });
      await expect(
        t.db.transaction((tx) =>
          transitionMarket(tx, {
            marketId: market.id,
            from: 'draft',
            to: 'scheduled',
            type,
            actorId: admin.id,
            at: new Date(),
          }),
        ),
      ).rejects.toThrow(new MarketTransitionError('draft', 'scheduled'));
      expect(await eventsOf(market.id)).toEqual([]);
      const [row] = await t.db.select().from(markets).where(eq(markets.id, market.id));
      expect(row!.status).toBe('draft');
    }
    const market = await createMarket(t.db, { status: 'draft' });
    await t.db.transaction((tx) =>
      transitionMarket(tx, {
        marketId: market.id,
        from: 'draft',
        to: 'scheduled',
        type: 'seed_scheduled',
        actorId: admin.id,
        payload: { source: 'seed', decision: 'ADR-0210' },
        at: new Date(),
        set: { scheduledOpenAt: null, leadCloseGapMinutes: null },
      }),
    );
    const [row] = await t.db.select().from(markets).where(eq(markets.id, market.id));
    expect(row!.status).toBe('scheduled');
  });

  it('takes scheduled → review under the release event alone, and that event nowhere else (#404)', async () => {
    // ADR-0226: an edit released an approval. Any other event on the edge, or the release event on
    // another edge, is refused before anything is written.
    expect(canTransitionMarket('scheduled', 'review')).toBe(true);
    const { user: admin } = await createUser(t.db, { role: 'admin' });
    const refused = [
      ['scheduled', 'review', 'reverted'],
      ['scheduled', 'review', 'approved'],
      ['scheduled', 'draft', 'approval_released'],
      ['review', 'draft', 'approval_released'],
    ] as const;
    for (const [from, to, type] of refused) {
      const market = await createMarket(t.db, { status: from });
      await expect(
        t.db.transaction((tx) =>
          transitionMarket(tx, {
            marketId: market.id,
            from,
            to,
            type,
            actorId: admin.id,
            at: new Date(),
          }),
        ),
      ).rejects.toThrow(new MarketTransitionError(from, to));
      expect(await eventsOf(market.id)).toEqual([]);
      const [row] = await t.db.select().from(markets).where(eq(markets.id, market.id));
      expect(row!.status).toBe(from);
    }
    const market = await createMarket(t.db, { status: 'scheduled' });
    await t.db.transaction((tx) =>
      transitionMarket(tx, {
        marketId: market.id,
        from: 'scheduled',
        to: 'review',
        type: 'approval_released',
        actorId: admin.id,
        at: new Date(),
      }),
    );
    const [row] = await t.db.select().from(markets).where(eq(markets.id, market.id));
    expect(row!.status).toBe('review');
  });

  it('fails loudly, and rolls the event back, when the row is no longer in `from`', async () => {
    const market = await createMarket(t.db, { status: 'closed' });
    await expect(
      t.db.transaction((tx) =>
        transitionMarket(tx, {
          marketId: market.id,
          from: 'open',
          to: 'closed',
          type: 'closed',
          actorId: null,
          at: new Date(),
        }),
      ),
    ).rejects.toThrow(/no longer open/);
    expect(await eventsOf(market.id)).toEqual([]);
  });
});
