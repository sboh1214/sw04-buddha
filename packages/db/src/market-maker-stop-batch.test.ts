import {
  BOT_ORDER_TTL_SECONDS_SETTING,
  MARKET_MAKER_HALT_AT_BP_SETTING,
  type Outcome,
} from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { marketMakerAccountId } from './account-types.js';
import { stopAllMarketMakerOrders } from './market-maker-control.js';
import * as schema from './schema/index.js';
import { positionOf } from './test/contracts.js';
import {
  createMarketPause,
  createOpenedMarket,
  createUser,
  setReleaseSetting,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { ledgerAccountBalance } from './test/ledger.js';
import {
  checkOrderInvariants,
  openOrderIntake,
  placeTestOrder,
  tradeOnce,
  type PlaceTestOrderInput,
} from './test/orders.js';

const halt = MARKET_MAKER_HALT_AT_BP_SETTING.key;
const {
  orders,
  marketMakerRuntime,
  ledgerEntries,
  balances,
  positions,
  adminActions,
  releaseSettings,
} = schema;

describe.skipIf(!hasTestDb())('global maker cancellation batch (#422)', () => {
  let t: TestDb;
  let adminId: string;
  let member: string;
  let ownerId: string;
  let first: string;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  const open = async (m15Rules = true) =>
    (await createOpenedMarket(t.db, { m15Rules, priceProtectionTicks: 5 })).market.id;
  beforeEach(async () => {
    await t.reset();
    adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    member = (await createUser(t.db, { balanceCoin: 10_000n })).user.id;
    await openOrderIntake(t.db, { adminId });
    first = await open();
    ownerId = (await marketMakerAccountId(t.db))!;
  });
  const stop = (db = t.db) =>
    db.transaction((tx) =>
      stopAllMarketMakerOrders(tx, adminId, '미체결 호가 정리', () =>
        setReleaseSetting(tx as unknown as TestDb['db'], {
          adminId,
          key: halt,
          status: 'undecided',
          value: null,
        }),
      ),
    );
  const funds = (marketId: string) =>
    ledgerAccountBalance(t.db, { kind: 'market_maker_funds', marketId });
  const book = () => t.db.select().from(orders).orderBy(orders.arrivalSeq);
  const runtimes = () =>
    t.db.select().from(marketMakerRuntime).orderBy(marketMakerRuntime.marketId);
  const entries = () => t.db.select().from(ledgerEntries).orderBy(ledgerEntries.id);
  async function placed(input: PlaceTestOrderInput) {
    const result = await placeTestOrder(t.db, input);
    if (result.kind !== 'placed') throw new Error(result.kind);
    return result.order;
  }

  // Two live orders per lock, one partially filled on each side. The
  // member also leaves a resting bid in the same market.
  async function mixed(marketId: string, outcome: Outcome) {
    const other = outcome === 'YES' ? 'NO' : 'YES';
    await tradeOnce(t.db, marketId, {
      qty: 9,
      yesOwner: outcome === 'YES' ? ownerId : member,
      noOwner: outcome === 'NO' ? ownerId : member,
    });
    const target = { marketId, ownerId, outcome };
    await placed({ ...target, side: 'sell', limitPriceCoin: 70, qty: 3 });
    await placed({ ...target, side: 'sell', limitPriceCoin: 80, qty: 4 });
    await placed({ ...target, limitPriceCoin: 20, qty: 3 });
    await placed({ ...target, outcome: other, limitPriceCoin: 10, qty: 2 });
    await placed({ ...target, ownerId: member, limitPriceCoin: 70, qty: 1 });
    await placed({ ...target, ownerId: member, outcome: other, limitPriceCoin: 80, qty: 1 });
    await placed({ ...target, ownerId: member, limitPriceCoin: 1, qty: 2 });
    const position = (await positionOf(t.db, ownerId, marketId, outcome))!;
    expect(position).toMatchObject({ qty: 9, lockedQty: 6 });
    expect(await funds(marketId)).toMatchObject({ lockedCoin: 60n });
    return position;
  }

  it('releases each remaining lock once, expires elapsed quotes and leaves held markets and member orders intact', async () => {
    const second = await open(false);
    const held = await open();
    const yes = await mixed(first, 'YES');
    const no = await mixed(second, 'NO');
    const untouched = await mixed(held, 'YES');
    await createMarketPause(t.db, { marketId: held, reason: 'ledger_failure', by: adminId });
    const ttl = (value: number) =>
      setReleaseSetting(t.db, {
        adminId,
        key: BOT_ORDER_TTL_SECONDS_SETTING.key,
        value,
        status: 'approved',
      });
    await ttl(1);
    const due = await placed({ marketId: first, ownerId, limitPriceCoin: 14, qty: 2 });
    await ttl(120);
    const live = await placed({ marketId: first, ownerId, limitPriceCoin: 15, qty: 2 });
    expect(live.expiresAt).toBeInstanceOf(Date);
    const before = await book();
    const history = await entries();
    const runtime = await runtimes();
    const firstFunds = (await funds(first))!;
    const secondFunds = (await funds(second))!;
    const heldFunds = await funds(held);
    expect(firstFunds.lockedCoin).toBe(118n);
    expect(await checkOrderInvariants(t.db)).toEqual([]);
    await t.db.execute(sql`SELECT pg_sleep_until(${due.expiresAt!.toISOString()}::timestamptz)`);

    const result = await stop();
    expect(result).toMatchObject({ stoppedMarkets: 2, cancelledOrders: 10, heldMarkets: 1 });
    expect(result.changedMarketIds.sort()).toEqual([first, second].sort());
    expect(result.refreshes).toHaveLength(2);
    const now = result.performedAt;
    expect(now.getTime()).toBeGreaterThanOrEqual(due.expiresAt!.getTime());
    expect(now.getTime()).toBeLessThan(live.expiresAt!.getTime());
    expect(await book()).toEqual(
      before.map((o) => {
        if (
          o.userId !== ownerId ||
          o.marketId === held ||
          (o.status !== 'open' && o.status !== 'partially_filled')
        )
          return o;
        return {
          ...o,
          endedAt: now,
          updatedAt: now,
          ...(o.id === due.id
            ? { status: 'expired', cancelReason: null }
            : { status: 'cancelled', cancelReason: 'by_owner' }),
        };
      }),
    );
    for (const [marketId, prior] of [
      [first, firstFunds],
      [second, secondFunds],
    ] as const) {
      expect(await funds(marketId)).toMatchObject({
        availableCoin: prior.ledgerCoin,
        lockedCoin: 0n,
        ledgerCoin: prior.ledgerCoin,
      });
      const generation = runtime.find((r) => r.marketId === marketId)!.generation + 1n;
      expect(result.refreshes).toContainEqual({ marketId, generation });
    }
    for (const prior of [yes, no]) {
      const after = (await positionOf(t.db, ownerId, prior.marketId, prior.outcome))!;
      expect(after).toEqual({ ...prior, lockedQty: 0, version: prior.version + 1, updatedAt: now });
    }
    expect(await funds(held)).toEqual(heldFunds);
    expect(await positionOf(t.db, ownerId, held, 'YES')).toEqual(untouched);
    expect((await runtimes()).find((r) => r.marketId === held)).toEqual(
      runtime.find((r) => r.marketId === held),
    );
    expect(await entries()).toEqual(history);
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  });

  it.each(['coin', 'contracts'])(
    'rolls back every market, the setting and the audit for a short %s lock',
    async (kind) => {
      await mixed(first, 'YES');
      const second = await open();
      await placed({ marketId: second, ownerId, limitPriceCoin: 30, qty: 2 });
      // Simulate damaged aggregate locks even though each individual
      // order would fit. Keep the balance total and position size intact.
      if (kind === 'coin')
        await t.asOwner(
          'UPDATE balances SET locked_coin=locked_coin-1,available_coin=available_coin+1 WHERE account_id=$1',
          [(await funds(first))!.accountId],
        );
      else
        await t.asOwner(
          "UPDATE positions SET locked_qty=locked_qty-1 WHERE market_id=$1 AND user_id=$2 AND outcome='YES'",
          [first, ownerId],
        );
      expect(await checkOrderInvariants(t.db)).not.toEqual([]);
      const snapshot = () =>
        Promise.all([
          book(),
          runtimes(),
          entries(),
          t.db.select().from(balances).orderBy(balances.accountId),
          t.db
            .select()
            .from(positions)
            .orderBy(positions.marketId, positions.userId, positions.outcome),
          t.db.select().from(releaseSettings).where(eq(releaseSettings.key, halt)),
          t.db.select().from(adminActions).orderBy(adminActions.id),
        ]);
      const before = await snapshot();
      await expect(stop()).rejects.toMatchObject({
        code: 'refused',
        name: kind === 'coin' ? 'LedgerEntryError' : 'ContractError',
      });
      expect(await snapshot()).toEqual(before);
    },
  );

  it('uses the same number of SQL statements for one bid and twelve bids across three markets', async () => {
    // Count round trips through the same application pool, including
    // BEGIN, COMMIT, the setting callback and the administrative audit.
    const measure = async () => {
      let count = 0;
      const db = drizzle({
        client: t.db.$client,
        schema,
        casing: 'snake_case',
        logger: {
          logQuery() {
            count++;
          },
        },
      });
      const result = await stop(db);
      return { count, result };
    };
    await placed({ marketId: first, ownerId, limitPriceCoin: 20, qty: 1 });
    const one = await measure();
    expect(one.result.cancelledOrders).toBe(1);
    expect(one.count).toBeGreaterThan(0);
    await setReleaseSetting(t.db, { adminId, key: halt, value: 9000, status: 'test' });
    for (const marketId of [first, await open(), await open(false)]) {
      for (const price of [10, 20, 30, 40])
        await placed({ marketId, ownerId, limitPriceCoin: price, qty: 1 });
    }
    const many = await measure();
    expect(many.result).toMatchObject({ stoppedMarkets: 3, cancelledOrders: 12, heldMarkets: 0 });
    expect(many.count).toBe(one.count);
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  });
});
