import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { marketMakerPeriodMetricsSchema } from '@buddha/shared';
import { marketMakerAccountId } from './account-types.js';
import { runMarketMakerCycle } from './market-maker-cycle.js';
import { readMarketMakerPeriodMetrics } from './market-maker-period-metrics.js';
import { requestMarketMakerRefresh } from './market-maker-runtime.js';
import { marketMakerSupplyIntervals, marketMakerSupplyStates, markets } from './schema/index.js';
import {
  closeMarketEarly,
  createMarket,
  createMarketPause,
  createOpenedMarket,
  createUser,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { enterTestProtection } from './test/market-maker.js';
import { openOrderIntake, placeTestOrder, type PlaceTestOrderInput } from './test/orders.js';
import { clockTimestamp } from './tx-helpers.js';

describe.skipIf(!hasTestDb())('opening-to-observation maker metrics (#182)', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
    await openOrderIntake(t.db, { adminId: (await createUser(t.db, { role: 'admin' })).user.id });
  });
  const read = (id: string) =>
    t.db.transaction(
      async (tx) => {
        const [market] = await tx.select().from(markets).where(eq(markets.id, id));
        const result = await readMarketMakerPeriodMetrics(tx, market!, await clockTimestamp(tx));
        expect(marketMakerPeriodMetricsSchema.parse(result)).toEqual(result);
        return result;
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  const opened = async () =>
    (
      await createOpenedMarket(t.db, {
        liquiditySettings: {
          budgetCoin: 10_000n,
          maxLossCoin: 5_000n,
          b: 100_000,
          quantity: 10,
          safetyTicks: 1,
        },
      })
    ).market;
  const cycle = (id: string) => t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId: id }));
  const human = async () => (await createUser(t.db, { balanceCoin: 10_000n })).user.id;

  it('keeps unopened periods unavailable and an empty opened denominator null', async () => {
    const draft = await createMarket(t.db, { status: 'draft' });
    expect(await read(draft.id)).toMatchObject({
      window: { from: null },
      activity: { coverage: 'unavailable', bot: null, humanIoc: null, humanUnfilled: null },
      supply: { coverage: 'unavailable', openMs: null, botGapMs: null, combinedGapMs: null },
    });
    const market = await opened();
    expect((await read(market.id)).activity).toEqual({
      basis: 'recorded_orders',
      coverage: 'complete',
      bot: { postedQty: '0', filledQty: '0', fillBp: null },
      humanIoc: { orders: '0', filledOrders: '0', fillBp: null },
      humanUnfilled: { assets: '0', noQuote: '0', priceLimit: '0', iocRemainder: '0' },
    });
  });

  it('counts actual resting bot quantity once, and budget remainder exhaustion as a full IOC', async () => {
    const market = await opened();
    await cycle(market.id);
    const ownerId = await human();
    const first = await placeTestOrder(t.db, {
      ownerId,
      marketId: market.id,
      outcome: 'YES',
      side: 'buy',
      timeInForce: 'ioc',
      limitPriceCoin: 99,
      qty: 4,
    });
    expect(first.kind === 'placed' && first.order.status).toBe('filled');
    const budget = await placeTestOrder(t.db, {
      ownerId,
      marketId: market.id,
      outcome: 'YES',
      side: 'buy',
      timeInForce: 'ioc',
      limitPriceCoin: 99,
      qty: null,
      budgetCoin: 53n,
    });
    expect(budget.kind === 'placed' && budget.order.status).toBe('filled');
    expect(budget.kind === 'placed' && budget.order.unspentCoin).toBe(1n);
    expect((await read(market.id)).activity).toEqual({
      basis: 'recorded_orders',
      coverage: 'complete',
      bot: { postedQty: '20', filledQty: '5', fillBp: '2500' },
      humanIoc: { orders: '2', filledOrders: '2', fillBp: '10000' },
      humanUnfilled: { assets: '0', noQuote: '0', priceLimit: '0', iocRemainder: '0' },
    });
  });

  it('leaves a refused bot order out of the posted quantity', async () => {
    const market = await opened();
    await cycle(market.id);
    const refused = await placeTestOrder(t.db, {
      ownerId: (await marketMakerAccountId(t.db))!,
      marketId: market.id,
      outcome: 'YES',
      side: 'sell',
      limitPriceCoin: 60,
      qty: 7,
    });
    expect(refused).toMatchObject({
      order: { status: 'rejected', rejectReason: 'insufficient_contracts' },
    });
    expect((await read(market.id)).activity).toMatchObject({
      bot: { postedQty: '20', filledQty: '0', fillBp: '0' },
      humanUnfilled: { assets: '0' },
    });
  });

  it('counts why member orders did not fill, never the bot or another market', async () => {
    const market = await opened();
    const other = await opened();
    const take = (ownerId: string, marketId: string, input: Partial<PlaceTestOrderInput>) =>
      placeTestOrder(t.db, {
        ownerId,
        marketId,
        outcome: 'YES',
        side: 'buy',
        timeInForce: 'ioc',
        limitPriceCoin: 99,
        qty: 1,
        ...input,
      });
    const rich = await human();
    await take(rich, market.id, {});
    await cycle(market.id);
    await take((await createUser(t.db, { balanceCoin: 10n })).user.id, market.id, {});
    await take(rich, market.id, { side: 'sell', limitPriceCoin: 1 });
    await take(rich, market.id, { limitPriceCoin: 2 });
    await take(rich, market.id, { qty: 40 });
    await take(rich, other.id, {});
    expect((await read(market.id)).activity.humanUnfilled).toEqual({
      assets: '2',
      noQuote: '1',
      priceLimit: '1',
      iocRemainder: '1',
    });
  });

  it('counts protection entries by reason, failed trials and alarms on normal flow', async () => {
    const market = await opened();
    expect((await read(market.id)).protection).toEqual({
      entries: { directional_flow: '0', cumulative_risk: '0', trial_timeout: '0' },
      trials: '0',
      failedTrials: '0',
      falseAlarms: '0',
    });
    await enterTestProtection(t.db, market.id, 'cumulative_risk');
    expect((await read(market.id)).protection.entries).toEqual({
      directional_flow: '0',
      cumulative_risk: '1',
      trial_timeout: '0',
    });
  });

  it('counts replacement orders as new posted quantity, without recounting existing orders on refresh', async () => {
    const market = await opened();
    await cycle(market.id);
    await placeTestOrder(t.db, {
      ownerId: await human(),
      marketId: market.id,
      outcome: 'YES',
      side: 'buy',
      timeInForce: 'ioc',
      limitPriceCoin: 99,
      qty: 10,
    });
    await t.db.transaction((tx) => requestMarketMakerRefresh(tx, market.id));
    await cycle(market.id);
    const after = await read(market.id);
    expect(after.activity.bot).toEqual({ postedQty: '40', filledQty: '10', fillBp: '2500' });
    await t.db.transaction((tx) => requestMarketMakerRefresh(tx, market.id));
    await cycle(market.id);
    expect((await read(market.id)).activity).toEqual(after.activity);
  });

  it('clips recorded open time at closeAt and excludes the unobserved start', async () => {
    const now = await clockTimestamp(t.db);
    const market = await createMarket(t.db, {
      openAt: new Date(now.getTime() - 60_000),
      closeAt: new Date(now.getTime() + 5_000),
    });
    const [state] = await t.db
      .select()
      .from(marketMakerSupplyStates)
      .where(eq(marketMakerSupplyStates.marketId, market.id));
    const result = await t.db.transaction(
      (tx) => readMarketMakerPeriodMetrics(tx, market, new Date(now.getTime() + 60_000)),
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    // The fixture opened the market a moment after it was first observed as a draft.
    const known = String(market.closeAt.getTime() - state!.startedAt.getTime());
    expect(result.window.to).toBe(market.closeAt.toISOString());
    expect(result.supply).toEqual({
      basis: 'posted_book',
      coverage: 'partial',
      observedFrom: state!.firstObservedAt.toISOString(),
      observedTo: market.closeAt.toISOString(),
      openMs: known,
      botGapMs: known,
      combinedGapMs: known,
    });
  });

  it('excludes paused time and preserves posted quantity and intervals after a real no-trade cancellation', async () => {
    const market = await opened();
    await cycle(market.id);
    const { market: paused } = await createMarketPause(t.db, { marketId: market.id });
    const before = await read(market.id);
    const later = new Date((await clockTimestamp(t.db)).getTime() + 60_000);
    const stillPaused = await t.db.transaction(
      (tx) => readMarketMakerPeriodMetrics(tx, paused, later),
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    expect(stillPaused.supply.openMs).toBe(before.supply.openMs);
    expect(stillPaused.supply.botGapMs).toBe(before.supply.botGapMs);
    const history = await t.db
      .select()
      .from(marketMakerSupplyIntervals)
      .where(eq(marketMakerSupplyIntervals.marketId, market.id));
    const { market: cancelled } = await closeMarketEarly(t.db, market.id, { humanFill: false });
    expect(cancelled.status).toBe('cancelled');
    const after = await read(market.id);
    expect(after.activity.bot).toEqual(before.activity.bot);
    expect(after.activity.bot?.postedQty).toBe('20');
    expect(after.supply.openMs).toBe(before.supply.openMs);
    expect(
      await t.db
        .select()
        .from(marketMakerSupplyIntervals)
        .where(eq(marketMakerSupplyIntervals.marketId, market.id)),
    ).toEqual(expect.arrayContaining(history));
  });
});
