import {
  BOT_ORDER_RENEW_SECONDS_SETTING as cadence,
  BOT_ORDER_TTL_SECONDS_SETTING as ttl,
  MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING,
  MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS as observation,
  MARKET_MAKER_HALT_AT_BP_SETTING,
  MARKET_MAKER_PROTECTION_SETTINGS as flow,
  ORDER_ACCEPTING_SETTING,
} from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { marketMakerAccountId } from './account-types.js';
import { runMarketMakerCycle } from './market-maker-cycle.js';
import { enterMarketMakerProtection } from './market-maker-protection.js';
import { marketMakerRenewalCandidates, renewMarketMakerOrders } from './market-maker-renewal.js';
import {
  readMarketMakerRuntime,
  recordMarketMakerRun,
  requestMarketMakerRefresh,
} from './market-maker-runtime.js';
import { approveMarketMakerTrial } from './market-maker-trial.js';
import { expireBotOrders } from './order-cancel.js';
import {
  balances,
  fills,
  ledgerEntries,
  marketMakerLossWindows as lossWindows,
  marketMakerRuns,
  marketMakerRuntime,
  marketMakerSupplyIntervals,
  marketMakerSupplyStates,
  orders,
} from './schema/index.js';
import {
  createMarketPause,
  createOpenedMarket,
  createUser,
  setReleaseSetting,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import {
  cancelTestOrder,
  checkOrderInvariants,
  openOrderIntake,
  passMarketClose,
  placeTestOrder,
  tradeOnce,
  type PlaceTestOrderInput,
} from './test/orders.js';
import { waitForLockWaiter } from './test/wait.js';
import { clockTimestamp } from './tx-helpers.js';

const liquiditySettings = {
  budgetCoin: 10_000n,
  maxLossCoin: 5_000n,
  b: 100_000,
  levels: 3,
  quantity: 10,
  safetyTicks: 1,
};

describe.skipIf(!hasTestDb())('in-place maker renewal (#425)', () => {
  let t: TestDb;
  let adminId: string;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
    adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    await openOrderIntake(t.db, { adminId });
    await setting(ttl, 10);
    await setting(cadence, 1);
  });

  function setting(
    { key }: { key: string },
    value: boolean | number | null,
    status: 'approved' | 'test' | 'proposal' = 'approved',
  ) {
    return setReleaseSetting(t.db, {
      adminId,
      key,
      value,
      status: value === null ? 'undecided' : status,
    });
  }
  const open = async (m15Rules = true) =>
    (await createOpenedMarket(t.db, { m15Rules, liquiditySettings, priceProtectionTicks: 5 }))
      .market.id;
  const run = (marketId: string) => t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId }));
  const renew = (id: string) => renewMarketMakerOrders(t.db, id);
  const candidates = (ids: string[], now: Date) => marketMakerRenewalCandidates(t.db, ids, now);
  const rows = (marketId: string) =>
    t.db.select().from(orders).where(eq(orders.marketId, marketId)).orderBy(orders.arrivalSeq);
  const row = async (id: string) => (await t.db.select().from(orders).where(eq(orders.id, id)))[0]!;
  const waitUntil = (at: number) =>
    t.db.execute(sql`SELECT pg_sleep_until(${new Date(at).toISOString()}::timestamptz)`);
  const ordinaryFacts = () =>
    Promise.all([
      t.db.select().from(marketMakerRuntime),
      t.db.select().from(marketMakerRuns).orderBy(marketMakerRuns.id),
      t.db.select().from(marketMakerSupplyStates),
      t.db.select().from(marketMakerSupplyIntervals).orderBy(marketMakerSupplyIntervals.id),
      t.db.select().from(ledgerEntries).orderBy(ledgerEntries.id),
      t.db.select().from(balances).orderBy(balances.userId),
      t.db.select().from(fills),
    ]);
  async function placed(input: PlaceTestOrderInput) {
    const result = await placeTestOrder(t.db, input);
    if (result.kind !== 'placed') throw new Error(result.kind);
    return result.order;
  }
  const member = async () => (await createUser(t.db, { balanceCoin: 1_000n })).user.id;
  async function record(marketId: string, outcome: 'ready' | 'error') {
    const current = (await readMarketMakerRuntime(t.db, marketId))!;
    await t.db.transaction((tx) =>
      recordMarketMakerRun(tx, {
        marketId,
        generation: current.generation,
        controlGeneration: current.controlGeneration,
        startedAt: current.createdAt,
        outcome,
        ...(outcome === 'error' ? { error: 'failed' } : {}),
      }),
    );
  }

  it('includes the five-second boundary and serializes duplicate workers without another run, ledger or supply change', async () => {
    await setting(cadence, 5);
    const id = await open();
    await run(id);
    const before = await rows(id);
    expect(before).toHaveLength(2);
    const first = Math.min(...before.map((o) => o.createdAt.getTime()));
    const last = Math.max(...before.map((o) => o.createdAt.getTime()));
    expect(await candidates([id], new Date(first + 4999))).toEqual([]);
    expect(await candidates([id, id], new Date(first + 5000))).toEqual([id]);
    expect(await candidates([id], new Date(last + 10_000))).toEqual([]);
    expect(await renew(id)).toBe(0);
    await setting(cadence, 1);
    const facts = await ordinaryFacts();
    await waitUntil(last + 1000);
    expect((await Promise.all([renew(id), renew(id)])).sort()).toEqual([0, 2]);
    const after = await rows(id);
    const at = after[0]!.renewedAt!;
    expect(at.getTime()).toBeGreaterThanOrEqual(last + 1000);
    expect(after).toEqual(
      before.map((o) => ({ ...o, renewedAt: at, expiresAt: new Date(at.getTime() + 10_000) })),
    );
    expect(await candidates([id], new Date(at.getTime() + 999))).toEqual([]);
    expect(await candidates([id], new Date(at.getTime() + 1000))).toEqual([id]);
    await waitUntil(at.getTime() + 1000);
    expect(await renew(id)).toBe(2);
    expect(await ordinaryFacts()).toEqual(facts);
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  });

  async function runningLossTimer() {
    const marketId = await open();
    await setting(flow.lossCoin, 50);
    await setting(flow.holdSeconds, 60);
    const bot = await placed({
      marketId,
      ownerId: (await marketMakerAccountId(t.db))!,
      outcome: 'NO',
      qty: 2,
      limitPriceCoin: 50,
    });
    await placed({
      marketId,
      ownerId: await member(),
      outcome: 'YES',
      qty: 1,
      timeInForce: 'ioc',
      limitPriceCoin: 99,
    });
    await record(marketId, 'ready');
    const before = await row(bot.id);
    expect(before.status).toBe('partially_filled');
    expect(await t.db.select().from(lossWindows)).toHaveLength(1);
    await waitUntil(bot.createdAt.getTime() + 1000);
    return { bot, before };
  }

  it('includes loss maturity during signal aggregation in the final deadline check', async () => {
    const { bot, before } = await runningLossTimer();
    await t.asOwner('BEGIN');
    try {
      // Move a live timer across maturity after the real check samples
      // its timestamp. Restore the validator and all writes on rollback.
      await t.asOwner(
        'ALTER FUNCTION market_maker_trial_signal_pending(uuid,timestamptz,boolean) RENAME TO test_signal',
      );
      await t.asOwner(`CREATE FUNCTION market_maker_trial_signal_pending(uuid,timestamptz,boolean DEFAULT false) RETURNS boolean
        LANGUAGE plpgsql AS $$
        DECLARE pending boolean;
        BEGIN
          pending:=test_signal($1,$2,$3);
          IF NOT $3 AND NOT pending THEN
            UPDATE market_maker_loss_windows SET above_since=clock_timestamp()-interval '59.99 seconds'
              WHERE market_id=$1;
            PERFORM pg_sleep(0.02);
          END IF;
          RETURN pending;
        END $$`);
      await t.asOwner(
        `UPDATE orders SET renewed_at=created_at+interval '1 second',
        expires_at=expires_at+interval '1 second' WHERE id=$1`,
        [bot.id],
      );
      await expect(
        t.asOwner('SET CONSTRAINTS orders_confirm_renewal IMMEDIATE'),
      ).rejects.toMatchObject({ constraint: 'orders_renewal_elapsed' });
    } finally {
      await t.asOwner('ROLLBACK');
    }
    expect(await row(bot.id)).toEqual(before);
  });

  it('keeps the first market’s loss deadline while checking a second market at commit', async () => {
    const otherId = await open();
    await run(otherId);
    const other = (await rows(otherId))[0]!;
    const { bot, before } = await runningLossTimer();
    await t.asOwner('BEGIN');
    try {
      // Give A a live timer. The second market's signal check must see
      // that deadline, even though B has no loss window of its own.
      await t.asOwner(
        'ALTER FUNCTION market_maker_trial_signal_pending(uuid,timestamptz,boolean) RENAME TO test_signal',
      );
      await t.asOwner(`CREATE FUNCTION market_maker_trial_signal_pending(uuid,timestamptz,boolean DEFAULT false) RETURNS boolean
        LANGUAGE plpgsql AS $$
        BEGIN
          IF NOT $3 THEN
            IF EXISTS(SELECT 1 FROM market_maker_loss_windows WHERE market_id=$1) THEN
              UPDATE market_maker_loss_windows SET above_since=clock_timestamp()-interval '59.750 seconds'
                WHERE market_id=$1;
            ELSE
              PERFORM pg_sleep_until(above_since+interval '60 seconds') FROM market_maker_loss_windows;
            END IF;
          END IF;
          RETURN test_signal($1,$2,$3);
        END $$`);
      for (const order of [bot, other]) {
        await t.asOwner(
          `UPDATE orders SET renewed_at=created_at+interval '1 second',
          expires_at=expires_at+interval '1 second' WHERE id=$1`,
          [order.id],
        );
      }
      // Keep the wrapper transaction-local even if the regression returns.
      await t.asOwner(
        'CREATE TEMP TABLE rollback_guard (id int PRIMARY KEY, ref int REFERENCES rollback_guard DEFERRABLE INITIALLY DEFERRED)',
      );
      await t.asOwner('INSERT INTO rollback_guard VALUES (1,2)');
      await expect(t.asOwner('COMMIT')).rejects.toMatchObject({
        constraint: 'orders_renewal_elapsed',
      });
    } finally {
      await t.asOwner('ROLLBACK');
    }
    expect(await row(bot.id)).toEqual(before);
    expect(await row(other.id)).toEqual(other);
  });

  it('refuses an extension as opposing fills leave the flow window during validation', async () => {
    const marketId = await open();
    const ownerId = (await marketMakerAccountId(t.db))!;
    const human = (await createUser(t.db, { balanceCoin: 10_000n })).user.id;
    await tradeOnce(t.db, marketId, { yesOwner: human, noOwner: ownerId, qty: 4 });
    // Stagger the fills. At first, (30-4)/34 < 80%. Once the four
    // contracts leave, the remaining 30 contracts all lean one way.
    await t.db.execute(sql`SELECT pg_sleep(0.25)`);
    await tradeOnce(t.db, marketId, { yesOwner: ownerId, noOwner: human, qty: 30 });
    const bot = await placed({ marketId, ownerId, outcome: 'NO', qty: 1, limitPriceCoin: 30 });
    await record(marketId, 'ready');
    await setting(flow.windowSeconds, 3);
    await setting(flow.minQty, 30);
    await setting(flow.biasBp, 8000);
    await waitUntil(bot.createdAt.getTime() + 1000);
    await t.asOwner('BEGIN');
    try {
      await t.asOwner(
        'ALTER FUNCTION market_maker_trial_signal_pending(uuid,timestamptz,boolean) RENAME TO test_signal',
      );
      await t.asOwner(`CREATE FUNCTION market_maker_trial_signal_pending(uuid,timestamptz,boolean DEFAULT false) RETURNS boolean
        LANGUAGE plpgsql AS $$
        DECLARE pending boolean;
        BEGIN
          pending:=test_signal($1,$2,$3);
          IF NOT $3 AND NOT pending THEN
            PERFORM pg_sleep_until(min(created_at)+interval '3 seconds') FROM fills WHERE market_id=$1;
          END IF;
          RETURN pending;
        END $$`);
      await t.asOwner(
        `UPDATE orders SET renewed_at=created_at+interval '1 second',
        expires_at=expires_at+interval '1 second' WHERE id=$1`,
        [bot.id],
      );
      await expect(
        t.asOwner('SET CONSTRAINTS orders_confirm_renewal IMMEDIATE'),
      ).rejects.toMatchObject({ constraint: 'orders_renewal_elapsed' });
    } finally {
      await t.asOwner('ROLLBACK');
    }
    expect(await row(bot.id)).toEqual(bot);
  });

  it('rejects a direct renewal if a loss timer matures while waiting for the policy lock', async () => {
    const { bot, before } = await runningLossTimer();
    await t.asOwner('BEGIN');
    let pending!: Promise<unknown>;
    try {
      await t.asOwner('SELECT pg_advisory_xact_lock(hashtext($1::text))', [
        `release_setting:${flow.holdSeconds.key}`,
      ]);
      pending = t.db
        .transaction(async (tx) => {
          await tx.execute(sql`UPDATE orders SET
          renewed_at=created_at+interval '1 second',expires_at=expires_at+interval '1 second'
          WHERE id=${bot.id}`);
        })
        .catch((error: unknown) => error);
      await waitForLockWaiter(t.db.$client, 'renewal waiting for the protection lock');
      await t.db
        .update(lossWindows)
        .set({ aboveSince: sql`clock_timestamp()-interval '59.980 seconds'` });
      await t.db.execute(
        sql`SELECT pg_sleep_until(${lossWindows.aboveSince}+interval '60 seconds') FROM ${lossWindows}`,
      );
    } finally {
      await t.asOwner('ROLLBACK');
    }
    expect(await pending).toMatchObject({ cause: { constraint: 'orders_renewal_signal_pending' } });
    expect(await row(bot.id)).toEqual(before);
  });

  it('retains FIFO after a partial fill and skips a pending protection signal before the next tick', async () => {
    const marketId = await open();
    const bid = {
      marketId,
      outcome: 'NO',
      side: 'buy',
      limitPriceCoin: 50,
      qty: 2,
      timeInForce: 'gtc',
    } as const;
    const bot = await placed({ ...bid, ownerId: (await marketMakerAccountId(t.db))! });
    const other = await placed({ ...bid, ownerId: await member() });
    const take = {
      marketId,
      ownerId: await member(),
      outcome: 'YES',
      side: 'buy',
      limitPriceCoin: 99,
      qty: 1,
      timeInForce: 'ioc',
    } as const;
    await placed(take);
    const partial = await row(bot.id);
    expect(partial).toMatchObject({ status: 'partially_filled', filledQty: 1 });
    await record(marketId, 'ready');
    await setting(flow.windowSeconds, 60);
    await setting(flow.minQty, 1);
    await setting(flow.biasBp, 8000);
    await waitUntil(bot.createdAt.getTime() + 1000);
    expect(await renew(marketId)).toBe(0);
    // A direct writer cannot skip the final protection check.
    await expect(
      t.db.execute(sql`UPDATE orders
        SET renewed_at=created_at+interval '1 second',expires_at=expires_at+interval '1 second'
        WHERE id=${bot.id}`),
    ).rejects.toMatchObject({ cause: { constraint: 'orders_renewal_signal_pending' } });
    expect(await row(bot.id)).toEqual(partial);
    await setting(flow.minQty, null);
    expect(await renew(marketId)).toBe(1);
    const next = await row(bot.id);
    expect(next.renewedAt).not.toBeNull();
    expect(next).toEqual({
      ...partial,
      renewedAt: next.renewedAt,
      expiresAt: new Date(next.renewedAt!.getTime() + 10_000),
    });
    await placed(take);
    expect(await row(bot.id)).toMatchObject({ status: 'filled', filledQty: 2 });
    expect(await row(other.id)).toEqual(other);
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  });

  it('requires approved compatible timing, leaves pre-activation and unmarked orders alone and respects global stops', async () => {
    const legacy = await open(false);
    await run(legacy);
    await setting(ttl, null);
    const untimed = await open();
    await run(untimed);
    await setting(ttl, 10);
    const id = await open();
    await run(id);
    const initial = await rows(id);
    const at = new Date(Math.max(...initial.map((o) => o.createdAt.getTime())) + 1000);
    await waitUntil(at.getTime());
    expect(await candidates([legacy, id, untimed], at)).toEqual([id]);
    for (const old of [legacy, untimed]) expect(await renew(old)).toBe(0);
    for (const [key, value] of [
      [cadence, 1],
      [ttl, 10],
    ] as const) {
      for (const status of ['proposal', 'test', 'undecided'] as const) {
        if (status === 'undecided') await setting(key, null);
        else await setting(key, value, status);
        expect(await candidates([id], at)).toEqual([]);
        expect(await renew(id)).toBe(0);
      }
      await setting(key, value);
    }
    await setting(cadence, 10);
    expect(await renew(id)).toBe(0);
    await setting(cadence, 1);
    await setting(ttl, 30);
    expect(await renew(id)).toBe(0);
    await setting(ttl, 10);
    await setting(ORDER_ACCEPTING_SETTING, false);
    expect(await renew(id)).toBe(0);
    await setting(ORDER_ACCEPTING_SETTING, true);
    await setting(MARKET_MAKER_HALT_AT_BP_SETTING, null);
    expect(await renew(id)).toBe(0);
    expect(await rows(id)).toEqual(initial);
  });

  it('does not renew stale, dirty, failed, held or closed markets', async () => {
    const id = await open();
    const paused = await open();
    const closed = await open();
    for (const market of [id, paused, closed]) await run(market);
    await createMarketPause(t.db, { marketId: paused, reason: 'ledger_failure', by: adminId });
    await passMarketClose(t.db, closed);
    const initial = await rows(id);
    await waitUntil(Math.max(...(await rows(closed)).map((o) => o.createdAt.getTime())) + 1000);
    const now = await clockTimestamp(t.db);
    expect(await candidates([id, paused, closed], now)).toEqual([id]);
    for (const other of [paused, closed]) expect(await renew(other)).toBe(0);
    await t.db
      .update(marketMakerRuntime)
      .set({ normalDueAt: now })
      .where(eq(marketMakerRuntime.marketId, id));
    expect(await renew(id)).toBe(0);
    await t.db.transaction((tx) => requestMarketMakerRefresh(tx, id));
    expect(await renew(id)).toBe(0);
    await record(id, 'error');
    expect(await renew(id)).toBe(0);
    expect(await rows(id)).toEqual(initial);
  });

  it('skips a locked row and leaves elapsed quotes for the ordinary expiry pass', async () => {
    await setting(ttl, 2);
    const id = await open();
    await run(id);
    const before = await rows(id);
    const end = Math.max(...before.map((o) => o.expiresAt!.getTime()));
    await t.db.transaction(async (tx) => {
      await tx.select().from(orders).where(eq(orders.marketId, id)).for('update');
      expect(await renew(id)).toBe(0);
      await tx.execute(sql`SELECT pg_sleep_until(${new Date(end).toISOString()}::timestamptz)`);
    });
    expect(await renew(id)).toBe(0);
    expect(await rows(id)).toEqual(before);
    expect(await expireBotOrders(t.db, id)).not.toBeNull();
    expect(await expireBotOrders(t.db, id)).toBeNull();
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  });

  it('rejects forged deadlines, mixed updates and an extension committing at or after the old deadline', async () => {
    await setting(ttl, 3);
    const id = await open();
    await run(id);
    const before = (await rows(id))[0]!;
    const anchor = new Date(before.createdAt.getTime() + 1000);
    const extension = sql`renewed_at=${anchor.toISOString()}::timestamptz,expires_at=${anchor.toISOString()}::timestamptz+interval '3 seconds'`;
    const blocked = { cause: { constraint: 'orders_check_expiry' } };
    await expect(
      t.db.execute(
        sql`UPDATE orders SET expires_at=expires_at+interval '1 second' WHERE id=${before.id}`,
      ),
    ).rejects.toMatchObject(blocked);
    await waitUntil(anchor.getTime());
    await expect(
      t.db.execute(
        sql`UPDATE orders SET ${extension},updated_at=clock_timestamp() WHERE id=${before.id}`,
      ),
    ).rejects.toMatchObject(blocked);
    await expect(
      t.db.transaction(async (tx) => {
        await tx.execute(sql`UPDATE orders SET ${extension} WHERE id=${before.id}`);
        await tx.execute(
          sql`SELECT pg_sleep_until(${before.expiresAt!.toISOString()}::timestamptz)`,
        );
      }),
    ).rejects.toMatchObject({ cause: { constraint: 'orders_renewal_elapsed' } });
    expect(await row(before.id)).toEqual(before);
  });

  it('validates the whole market once and refuses to drain the final callback early', async () => {
    const id = await open();
    await run(id);
    const before = await rows(id);
    expect(before).toHaveLength(2);
    await waitUntil(before[1]!.createdAt.getTime() + 1000);
    // A temporary sequence keeps its count across rollback to a savepoint.
    // The wrapper, sequence and quotes all disappear in the outer rollback.
    await t.asOwner('BEGIN');
    try {
      await t.asOwner('CREATE TEMP SEQUENCE validator_calls');
      await t.asOwner(
        'ALTER FUNCTION market_maker_control_assets_valid(uuid) RENAME TO test_assets_valid',
      );
      await t.asOwner(`CREATE FUNCTION market_maker_control_assets_valid(uuid) RETURNS boolean
        LANGUAGE plpgsql AS $$
        BEGIN
          PERFORM nextval('pg_temp.validator_calls');
          RETURN test_assets_valid($1);
        END $$`);
      await t.asOwner('SAVEPOINT before_quotes');
      await t.asOwner(
        `UPDATE orders SET
        renewed_at=created_at+interval '1 second',
        expires_at=expires_at+interval '1 second' WHERE market_id=$1`,
        [id],
      );
      expect(
        (
          await t.asOwner('SELECT pending FROM market_maker_renewal_checks WHERE market_id=$1', [
            id,
          ])
        ).rows,
      ).toEqual([{ pending: 2 }]);
      await expect(
        t.asOwner('SET CONSTRAINTS orders_confirm_renewal IMMEDIATE'),
      ).rejects.toMatchObject({ constraint: 'orders_renewal_commit' });
      await t.asOwner('ROLLBACK TO before_quotes');
      expect(
        (await t.asOwner('SELECT last_value::integer AS n, is_called FROM pg_temp.validator_calls'))
          .rows,
      ).toEqual([{ n: 1, is_called: true }]);
    } finally {
      await t.asOwner('ROLLBACK');
    }
    expect(await rows(id)).toEqual(before);
  });

  it('rejects an early flush even if no further quote is ever renewed', async () => {
    const id = await open();
    await run(id);
    const before = await rows(id);
    await waitUntil(before[0]!.createdAt.getTime() + 1000);
    const extend = sql`UPDATE orders SET renewed_at=created_at+interval '1 second',
      expires_at=expires_at+interval '1 second' WHERE id=${before[0]!.id}`;
    const refusal = { cause: { constraint: 'orders_renewal_commit' } };
    await expect(
      t.db.transaction(async (tx) => {
        await tx.execute(extend);
        await tx.execute(sql`SET CONSTRAINTS orders_confirm_renewal IMMEDIATE`);
      }),
    ).rejects.toMatchObject(refusal);
    await expect(
      t.db.transaction(async (tx) => {
        await tx.execute(sql`SET CONSTRAINTS ALL IMMEDIATE`);
        await tx.execute(extend);
      }),
    ).rejects.toMatchObject(refusal);
    await expect(t.db.execute(extend)).rejects.toMatchObject(refusal);
    expect(await rows(id)).toEqual(before);
  });

  it('rejects a same-transaction asset mutation at commit', async () => {
    const id = await open();
    await run(id);
    const before = await rows(id);
    const extend = (orderId: string) => sql`UPDATE orders
      SET renewed_at=created_at+interval '1 second',expires_at=expires_at+interval '1 second'
      WHERE id=${orderId}`;
    await expect(
      t.db.execute(sql`UPDATE market_maker_renewal_checks SET pending=100`),
    ).rejects.toMatchObject({ cause: { code: '42501' } });
    await waitUntil(before[1]!.createdAt.getTime() + 1000);
    await expect(
      t.db.transaction(async (tx) => {
        await tx.execute(extend(before[0]!.id));
        await tx.execute(extend(before[1]!.id));
        await tx.execute(sql`UPDATE balances SET available_coin=available_coin+1,locked_coin=locked_coin-1
        WHERE account_id=(SELECT id FROM ledger_accounts
          WHERE market_id=${id} AND kind='market_maker_funds')`);
      }),
    ).rejects.toMatchObject({ cause: { constraint: 'orders_confirm_renewal' } });
    expect(await rows(id)).toEqual(before);
  });

  it('rolls back the batch if a later check runs past the first quote’s old deadline', async () => {
    await setting(ttl, 5);
    const id = await open();
    await run(id);
    const initial = await rows(id);
    expect(initial).toHaveLength(2);
    const early = initial[0]!;
    const late = initial[1]!;
    // Stagger the deadlines with a real, earlier renewal of the second quote.
    await waitUntil(late.createdAt.getTime() + 2000);
    await t.db.transaction((tx) =>
      tx.execute(sql`UPDATE orders SET renewed_at=created_at+interval '2 seconds',
      expires_at=expires_at+interval '2 seconds' WHERE id=${late.id}`),
    );
    const before = await rows(id);
    const firstDeadline = early.expiresAt!;
    const laterDeadline = before[1]!.expiresAt!;
    expect(laterDeadline.getTime() - firstDeadline.getTime()).toBeGreaterThanOrEqual(2000);
    await waitUntil(late.createdAt.getTime() + 3000);
    const extend = (orderId: string) => sql`UPDATE orders
      SET renewed_at=coalesce(renewed_at,created_at)+interval '1 second',
          expires_at=expires_at+interval '1 second'
      WHERE id=${orderId}`;
    await expect(
      t.db.transaction(async (tx) => {
        await tx.execute(extend(early.id));
        // This was previously a session variable that a direct writer could overwrite.
        await tx.execute(sql`SELECT set_config('buddha.renewal_deadline_ms','9999999999999',true)`);
        await tx.execute(extend(late.id));
        await tx.execute(sql`SELECT pg_sleep_until(${firstDeadline.toISOString()}::timestamptz)`);
        expect((await clockTimestamp(tx)).getTime()).toBeLessThan(laterDeadline.getTime());
      }),
    ).rejects.toMatchObject({ cause: { constraint: 'orders_renewal_elapsed' } });
    expect(await rows(id)).toEqual(before);
  });

  async function approvedTrial(observe: boolean) {
    await setting(MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING, 5);
    await setting(observation.windowSeconds, 3);
    if (observe) await setting(observation.minQty, 1);
    await setting(observation.biasBp, 4000);
    const marketId = await open();
    const runtime = (await readMarketMakerRuntime(t.db, marketId))!;
    await t.db.transaction((tx) =>
      enterMarketMakerProtection(tx, {
        marketId,
        controlGeneration: runtime.controlGeneration,
        liquidityVersion: runtime.lastConfigVersion,
        reason: 'directional_flow',
      }),
    );
    const [incident] = await t.db
      .select({ key: sql<string>`public.market_maker_trial_incident(${marketId}::uuid)` })
      .from(marketMakerRuntime);
    await t.db.transaction((tx) =>
      approveMarketMakerTrial(tx, {
        marketId,
        adminId,
        baseVersion: runtime.lastConfigVersion,
        baseControlGeneration: String(runtime.controlGeneration),
        incidentKey: incident!.key,
        reason: '보호 상태와 재고 확인 후 시험 공급 승인',
      }),
    );
    await run(marketId);
    const initial = await rows(marketId);
    expect(initial.length).toBeGreaterThan(0);
    const start = Math.max(...initial.map((o) => o.createdAt.getTime()));
    await waitUntil(start + 1000);
    return { marketId, start, initial };
  }
  it('does not renew old trial orders when newly configured criteria require a first quote', async () => {
    const { marketId, initial } = await approvedTrial(false);
    await setting(observation.minQty, 1);
    expect(await renew(marketId)).toBe(0);

    await expect(
      t.db.transaction((tx) =>
        tx.execute(sql`UPDATE orders
        SET renewed_at=created_at+interval '1 second',expires_at=expires_at+interval '1 second'
        WHERE market_id=${marketId}`),
      ),
    ).rejects.toMatchObject({ cause: { constraint: 'orders_renewal_unobserved' } });
    expect(await rows(marketId)).toEqual(initial);
  });

  it('renews only observed arrivals when a replacement starts the trial window', async () => {
    const { marketId, initial } = await approvedTrial(false);
    expect(initial).toHaveLength(2);
    const [old, replaced] = [initial[0]!, initial[1]!];
    await setting(observation.minQty, 1);
    const ownerId = old.userId;
    await cancelTestOrder(t.db, { ownerId, orderId: replaced.id });
    const observed = await placed({
      marketId,
      ownerId,
      outcome: replaced.outcome,
      qty: replaced.qty!,
      limitPriceCoin: replaced.limitPrice,
    });
    await waitUntil(observed.createdAt.getTime() + 1000);
    // A direct writer cannot mix an older arrival into a fresh batch.
    await expect(
      t.db.transaction(async (tx) => {
        for (const order of [old, observed]) {
          await tx.execute(sql`UPDATE orders
          SET renewed_at=created_at+interval '1 second',expires_at=expires_at+interval '1 second'
          WHERE id=${order.id}`);
        }
      }),
    ).rejects.toMatchObject({ cause: { constraint: 'orders_renewal_unobserved' } });
    expect(await renew(marketId)).toBe(1);
    expect(await row(old.id)).toEqual(old);
    expect((await row(observed.id)).renewedAt).not.toBeNull();
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  });
  it('extends an approved active trial only before the fixed observation deadline', async () => {
    const { marketId, initial, start } = await approvedTrial(true);
    expect(await renew(marketId)).toBe(initial.length);
    await waitUntil(start + 3000);
    expect(await renew(marketId)).toBe(0);
  });
});
