import { randomUUID } from 'node:crypto';
import {
  MARKET_MAKER_CONTROL_KIND,
  MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING,
  MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS as settings,
  MARKET_MAKER_PROTECTION_SETTINGS as signal,
} from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyMarketMakerControl,
  prepareMarketMakerControlRequest,
} from './market-maker-control.js';
import { readMarketMakerMetrics } from './market-maker-metrics.js';
import * as signals from './market-maker-protection-signals.js';
import { checkMarketMakerProtection } from './market-maker-protection-signals.js';
import { enterMarketMakerProtection } from './market-maker-protection.js';
import { readMarketMakerRiskSnapshot } from './market-maker-risk.js';
import { readMarketMakerRuntime } from './market-maker-runtime.js';
import { approveMarketMakerTrial, expandMarketMakerTrial } from './market-maker-trial.js';
import { placeOrder } from './orders.js';
import {
  adminActions,
  approvalRequests,
  fills,
  marketMakerControls,
  marketMakerLossWindows as lossWindows,
  marketMakerProtectionEvents as events,
  marketMakerRuntime as runtime,
  marketMakerTrialObservations as windows,
  orders,
} from './schema/index.js';
import {
  createApprovalRequest,
  createOpenedMarket,
  createUser,
  setReleaseSetting,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import {
  checkOrderInvariants,
  createFillRecord,
  createOrder,
  openOrderIntake,
  passMarketClose,
  placeTestOrder,
} from './test/orders.js';
import { waitForLockWaiter } from './test/wait.js';
import { clockTimestamp, lockAdminRoles, lockMarket } from './tx-helpers.js';

const limits = { windowSeconds: 60, minQty: 2, biasBp: 0 };
type Tx = Parameters<Parameters<TestDb['db']['transaction']>[0]>[0];
const checkViolation = { cause: { code: '23514' } };
const reason = '시험 공급 관측 기준과 체결 내역 확인';

describe.skipIf(!hasTestDb())('trial observation and expansion integrity (#421)', () => {
  let t: TestDb;
  let marketId: string;
  let trialId: bigint;
  let adminId: string;
  let member: string;
  let bot: string;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  const current = async () => (await readMarketMakerRuntime(t.db, marketId))!;
  const observation = async () =>
    (await t.db.select().from(windows).where(eq(windows.trialId, trialId)))[0]!;
  const actions = () =>
    t.db.select().from(adminActions).where(eq(adminActions.type, 'market_maker_trial_expand'));
  const decision = async () => ({
    marketId,
    adminId,
    reason,
    baseVersion: 1,
    baseControlGeneration: String((await current()).controlGeneration),
  });
  const expand = (body: Awaited<ReturnType<typeof decision>>) =>
    t.db.transaction((tx) => expandMarketMakerTrial(tx, body));
  const protect = async () => {
    const { controlGeneration } = await current();
    expect(
      await t.db.transaction((tx) =>
        enterMarketMakerProtection(tx, {
          marketId,
          liquidityVersion: 1,
          controlGeneration,
          reason: 'directional_flow',
        }),
      ),
    ).toMatchObject({ outcome: 'entered' });
  };
  const set = (key: string, value: number) =>
    setReleaseSetting(t.db, { adminId, key, value, status: 'test' });
  beforeEach(async () => {
    await t.reset();
    adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    member = (await createUser(t.db, { balanceCoin: 10_000n })).user.id;
    await openOrderIntake(t.db, { adminId });
    await set(MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING.key, 5);
    for (const field of ['minQty', 'windowSeconds', 'biasBp'] as const)
      await set(settings[field].key, limits[field]);
    marketId = (await createOpenedMarket(t.db, { m15Rules: true })).market.id;
    const risk = await readMarketMakerRiskSnapshot(t.db, marketId);
    if (risk.kind !== 'ready') throw new Error(risk.reason);
    bot = risk.ownerId;
    await protect();
    const before = await decision();
    const incidentKey = (await t.db.transaction((tx) => readMarketMakerMetrics(tx, marketId)))
      ?.operation?.incidentKey;
    if (!incidentKey) throw new Error('expected a trial incident');
    await t.db.transaction((tx) => approveMarketMakerTrial(tx, { ...before, incidentKey }));
    trialId = (await t.db.select().from(events).where(eq(events.state, 'trial')))[0]!.id;
  });
  async function fill(outcome: 'YES' | 'NO') {
    const bid = { marketId, qty: 1, limitPriceCoin: 50 };
    expect(await placeTestOrder(t.db, { ...bid, outcome, ownerId: bot })).toMatchObject({
      order: { status: 'open' },
    });
    expect(
      await placeTestOrder(t.db, {
        ...bid,
        outcome: outcome === 'YES' ? 'NO' : 'YES',
        ownerId: member,
      }),
    ).toMatchObject({ fills: [{ qty: 1 }] });
  }
  async function pass() {
    await fill('YES');
    await fill('NO');
    const row = await observation();
    expect(row.passedAt).toBeInstanceOf(Date);
    expect(row).toMatchObject({
      totalQty: 2n,
      netQty: 0n,
      expansionActionId: null,
    });
    return row;
  }

  // Several complete intakes can share a transaction (the maker cycle).
  async function fillIn(tx: Tx, outcome: 'YES' | 'NO') {
    const bid = {
      marketId,
      qty: 1,
      limitPriceCoin: 50,
      timeInForce: 'gtc' as const,
      side: 'buy' as const,
      budgetCoin: null,
    };
    expect(
      await placeOrder(tx, { ...bid, requestId: randomUUID(), outcome, ownerId: bot }),
    ).toMatchObject({ order: { status: 'open' } });
    expect(
      await placeOrder(tx, {
        ...bid,
        requestId: randomUUID(),
        outcome: outcome === 'YES' ? 'NO' : 'YES',
        ownerId: member,
      }),
    ).toMatchObject({ fills: [{ qty: 1 }] });
  }

  // Use the application role for all three writes. Force the deferred
  // runtime check before rolling back even a mistakenly accepted attempt.
  const simulated = new Error('expansion accepted');
  function directExpansion(
    patch: {
      adminId?: string;
      actionId?: string;
      type?: string;
      targetId?: string;
      payload?: Record<string, unknown>;
      at?: Date;
      writePass?: boolean;
      omitRuntime?: boolean;
      clearTimer?: boolean;
      clearBefore?: boolean;
      skipGeneration?: boolean;
      skipControl?: boolean;
    } = {},
  ) {
    return t.db.transaction(async (tx) => {
      const r = (await readMarketMakerRuntime(tx, marketId))!;
      const [action] = patch.actionId
        ? [{ id: patch.actionId, createdAt: patch.at! }]
        : await tx
            .insert(adminActions)
            .values({
              adminId: patch.adminId ?? adminId,
              type: patch.type ?? 'market_maker_trial_expand',
              targetType: 'market',
              targetId: patch.targetId ?? marketId,
              ...(patch.at ? { createdAt: patch.at } : {}),
              payload: {
                trialId: String(trialId),
                baseVersion: 1,
                baseControlGeneration: String(r.controlGeneration),
                reason,
                ...patch.payload,
              },
            })
            .returning({ id: adminActions.id, createdAt: adminActions.createdAt });
      const { id: actionId, createdAt: at } = action!;
      if (patch.clearBefore) await tx.delete(lossWindows).where(eq(lossWindows.marketId, marketId));
      const generation = r.generation + (patch.skipGeneration ? 0n : 1n);
      const controlGeneration = r.controlGeneration + (patch.skipControl ? 0n : 1n);
      await tx
        .update(windows)
        .set({
          expansionActionId: actionId,
          expansionGeneration: generation,
          expansionControlGeneration: controlGeneration,
          ...(patch.writePass ? { passedAt: at, totalQty: 4n, netQty: 0n } : {}),
        })
        .where(eq(windows.trialId, trialId));
      if (patch.clearTimer) await tx.delete(lossWindows).where(eq(lossWindows.marketId, marketId));
      if (!patch.omitRuntime) {
        await tx
          .update(runtime)
          .set({ generation, controlGeneration, state: 'waiting', reason: null, updatedAt: at })
          .where(eq(runtime.marketId, marketId));
      }
      await tx.execute(sql`SET CONSTRAINTS ALL IMMEDIATE`);
      throw simulated;
    });
  }

  it('does not mistake a resting maker order updated by a partial fill for the first eligible intake', async () => {
    await setReleaseSetting(t.db, {
      adminId,
      key: settings.minQty.key,
      status: 'undecided',
      value: null,
    });
    const quote = await placeTestOrder(t.db, {
      marketId,
      ownerId: bot,
      qty: 2,
      limitPriceCoin: 50,
    });
    if (quote.kind !== 'placed') throw new Error(quote.kind);
    const old = quote.order;
    expect(old).toMatchObject({ status: 'open', trialInsertTxid: null });
    await set(settings.minQty.key, limits.minQty);
    await expect(
      t.db.transaction(async (tx) => {
        const intake = await placeOrder(tx, {
          marketId,
          ownerId: member,
          requestId: randomUUID(),
          outcome: 'NO',
          side: 'buy',
          timeInForce: 'gtc',
          limitPriceCoin: 50,
          qty: 1,
          budgetCoin: null,
        });
        expect(intake).toMatchObject({
          kind: 'placed',
          fills: [{ qty: 1, restingOrderId: old.id }],
        });
        await tx.insert(windows).values({
          trialId,
          firstOrderId: old.id,
          startedAt: old.createdAt,
          deadline: new Date(old.createdAt.getTime() + 60_000),
          ...limits,
          totalQty: 1n,
          netQty: 1n,
        });
      }),
    ).rejects.toMatchObject({
      cause: {
        code: '23514',
        message: 'trial requires a fresh maker order and decided observation criteria',
      },
    });
    await expect(
      t.db.execute(
        sql`UPDATE orders SET status='partially_filled', filled_qty=1, filled_amount_coin=50,
          trial_insert_txid=pg_current_xact_id()::text WHERE id=${old.id}`,
      ),
    ).rejects.toMatchObject({
      cause: { code: '23514', message: 'trial insertion evidence is immutable' },
    });
    expect(await observation()).toBeUndefined();
    const next = await placeTestOrder(t.db, { marketId, ownerId: bot, qty: 1, limitPriceCoin: 48 });
    if (next.kind !== 'placed') throw new Error(next.kind);
    expect(next.order.trialInsertTxid).toMatch(/^\d+$/);
    expect(await observation()).toMatchObject({ firstOrderId: next.order.id, totalQty: 0n });
  });

  async function directQuote(tx: Tx, at: Date) {
    const [order] = await tx
      .insert(orders)
      .values({
        marketId,
        userId: bot,
        outcome: 'YES',
        side: 'buy',
        timeInForce: 'gtc',
        qty: 1,
        limitPrice: 40,
        protectedLimitPrice: 40,
        status: 'open',
        idempotencyKey: randomUUID(),
        createdAt: at,
        updatedAt: at,
      })
      .returning();
    return order!;
  }
  async function directObservation(
    tx: Tx,
    first: typeof orders.$inferSelect,
    windowSeconds = limits.windowSeconds,
  ) {
    await tx.insert(windows).values({
      trialId,
      firstOrderId: first.id,
      startedAt: first.createdAt,
      deadline: new Date(first.createdAt.getTime() + windowSeconds * 1000),
      ...limits,
      windowSeconds,
      totalQty: 0n,
      netQty: 0n,
    });
  }
  it.each(['backdated', 'future'])(
    'refuses a %s start even when the first order and observation agree',
    async (when) => {
      const previous = await clockTimestamp(t.db);
      await t.db.execute(
        sql`SELECT pg_sleep_until(${new Date(previous.getTime() + 2).toISOString()}::timestamptz)`,
      );
      await expect(
        t.db.transaction(async (tx) => {
          const at =
            when === 'backdated'
              ? previous
              : new Date((await clockTimestamp(tx)).getTime() + 60_000);
          await directObservation(tx, await directQuote(tx, at));
        }),
      ).rejects.toMatchObject({
        cause: { code: '23514', message: 'invalid first trial quote timestamp' },
      });
      expect(await observation()).toBeUndefined();
    },
  );

  it('locks every criterion at the first direct quote until its observation commits', async () => {
    const { pending } = await t.db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ ms: string }>(
        sql`SELECT floor(extract(epoch FROM transaction_timestamp())*1000)::text AS ms`,
      );
      const first = await directQuote(tx, new Date(Number(rows[0]!.ms)));
      for (const { key } of Object.values(settings)) {
        const result = await t.db.execute(
          sql`SELECT pg_try_advisory_xact_lock(hashtext(${'release_setting:' + key}::text)) AS free`,
        );
        expect(result.rows[0]).toEqual({ free: false });
      }
      // This direct row writer omits the advisory key, so the row lock
      // itself must also survive from order INSERT to observation INSERT.
      const pending = set(settings.windowSeconds.key, 120);
      await waitForLockWaiter(t.db.$client, 'observation criteria pinned by the first quote');
      await directObservation(tx, first);
      return { pending };
    });
    await pending;
    expect(await observation()).toMatchObject(limits);
  });

  it('rejects a replacement criterion written by the quoting transaction itself', async () => {
    await expect(
      t.db.transaction(async (tx) => {
        const first = await directQuote(tx, await clockTimestamp(tx));
        await setReleaseSetting(tx as unknown as TestDb['db'], {
          adminId,
          key: settings.windowSeconds.key,
          status: 'test',
          value: 120,
        });
        await directObservation(tx, first, 120);
      }),
    ).rejects.toMatchObject({
      cause: {
        code: '23514',
        message: 'trial requires a fresh maker order and decided observation criteria',
      },
    });
    expect(await observation()).toBeUndefined();
  });

  it('rejects skipping an earlier eligible intake even when both orders share the insertion transaction', async () => {
    await expect(
      t.db.transaction(async (tx) => {
        const first = await directQuote(tx, await clockTimestamp(tx));
        const second = await directQuote(tx, await clockTimestamp(tx));
        expect(first.arrivalSeq).toBeLessThan(second.arrivalSeq);
        await directObservation(tx, second);
        await tx.execute(sql`SET CONSTRAINTS ALL IMMEDIATE`);
        throw simulated;
      }),
    ).rejects.toMatchObject({
      cause: {
        code: '23514',
        message: 'first eligible maker order requires its own trial observation',
      },
    });
    expect(await observation()).toBeUndefined();
  });

  it('rejects a fresh human order as the first trial quote', async () => {
    await expect(
      t.db.transaction(async (tx) => {
        const bid = await placeOrder(tx, {
          marketId,
          ownerId: member,
          requestId: randomUUID(),
          outcome: 'YES',
          side: 'buy',
          timeInForce: 'gtc',
          limitPriceCoin: 50,
          qty: 1,
          budgetCoin: null,
        });
        if (bid.kind !== 'placed' || bid.order.status !== 'open')
          throw new Error('expected a resting member bid');
        await tx.insert(windows).values({
          trialId,
          firstOrderId: bid.order.id,
          startedAt: bid.order.createdAt,
          deadline: new Date(bid.order.createdAt.getTime() + 60_000),
          ...limits,
          totalQty: 0n,
          netQty: 0n,
        });
      }),
    ).rejects.toMatchObject(checkViolation);
    expect(await observation()).toBeUndefined();
  });

  it('freezes the first order, time and criteria and refuses invented fills or a combined pass and expansion', async () => {
    await fill('YES');
    const row = await observation();
    expect(row).toMatchObject({ ...limits, totalQty: 1n, netQty: 1n, passedAt: null });
    const alter = (values: Partial<typeof windows.$inferInsert>) =>
      t.db.update(windows).set(values).where(eq(windows.trialId, trialId));
    for (const values of [
      { firstOrderId: randomUUID() },
      { observedThroughFillId: null },
      { windowSeconds: 61, deadline: new Date(row.deadline.getTime() + 1000) },
      { minQty: 1 },
      { biasBp: 10000 },
      { totalQty: 0n, netQty: 0n },
      { netQty: -1n },
      { totalQty: 2n, netQty: 0n, passedAt: row.startedAt },
    ])
      await expect(alter(values)).rejects.toMatchObject(checkViolation);
    await expect(t.db.delete(windows).where(eq(windows.trialId, trialId))).rejects.toMatchObject({
      cause: { code: '42501' },
    });
    await expect(expand(await decision())).rejects.toMatchObject({ code: 'state' });
    await expect(directExpansion()).rejects.toMatchObject(checkViolation);
    await expect(directExpansion({ writePass: true })).rejects.toMatchObject(checkViolation);
    expect(await observation()).toEqual(row);
    expect(await actions()).toEqual([]);
  });

  it.each(['direct', 'released savepoint'])(
    'requires the pass to commit before expansion in a later statement (%s)',
    async (path) => {
      await fill('YES');
      const body = await decision();
      const before = await observation();
      const initial = await current();
      await expect(
        t.db.transaction(async (tx) => {
          if (path === 'direct') await fillIn(tx, 'NO');
          else await tx.transaction((sp) => fillIn(sp, 'NO'));
          const [passed] = await tx.select().from(windows).where(eq(windows.trialId, trialId));
          expect(passed!.passedAt).toBeInstanceOf(Date);
          await expandMarketMakerTrial(tx, body);
        }),
      ).rejects.toMatchObject({
        cause: { code: '23514', message: 'expansion requires an observed pass and fresh approval' },
      });
      expect(await actions()).toEqual([]);
      expect(await observation()).toEqual(before);
      expect(await current()).toEqual(initial);
      expect(await checkOrderInvariants(t.db)).toEqual([]);
    },
  );

  it.each(['incoming', 'resting'])(
    'refuses an omitted in-window %s maker fill at commit and allows a subsequent legitimate pass',
    async (role) => {
      await fill('YES');
      const before = await observation();
      await expect(
        t.db.transaction(async (tx) => {
          await createFillRecord(tx as unknown as TestDb['db'], {
            marketId,
            incomingOwnerId: role === 'incoming' ? bot : member,
            restingOwnerId: role === 'incoming' ? member : bot,
            outcome: role === 'incoming' ? 'NO' : 'YES',
          });
          await tx.execute(sql`SET CONSTRAINTS ALL IMMEDIATE`);
        }),
      ).rejects.toMatchObject({
        cause: { code: '23514', message: 'trial fill requires an updated observation' },
      });
      expect(await observation()).toEqual(before);
      await fill('NO');
      expect((await observation()).passedAt).toBeInstanceOf(Date);
      expect(await checkOrderInvariants(t.db)).toEqual([]);
    },
  );

  it('catches an omitted trailing fill despite an earlier observation write in the transaction', async () => {
    await fill('YES');
    const before = await observation();
    await expect(
      t.db.transaction(async (tx) => {
        await fillIn(tx, 'YES');
        await createFillRecord(tx as unknown as TestDb['db'], {
          marketId,
          incomingOwnerId: member,
          restingOwnerId: bot,
          outcome: 'YES',
          qty: 2,
        });
        await tx.execute(sql`SET CONSTRAINTS ALL IMMEDIATE`);
      }),
    ).rejects.toMatchObject({
      cause: { code: '23514', message: 'trial fill requires an updated observation' },
    });
    expect(await observation()).toEqual(before);
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  });

  // A direct writer controls both the order of its INSERTs and the numeric
  // fill ids. Give one incoming YES order two separate bot NO matches.
  async function splitIntake(tx: Tx) {
    const db = tx as unknown as TestDb['db'];
    const no = { marketId, userId: bot, outcome: 'NO' as const };
    const resting = [await createOrder(db, no), await createOrder(db, no)];
    const incoming = await createOrder(db, {
      marketId,
      userId: member,
      qty: 2,
      filledQty: 2,
      status: 'filled',
    });
    return resting.map(({ id }): typeof fills.$inferInsert => ({
      marketId,
      kind: 'pair_mint',
      outcome: 'YES',
      side: 'buy',
      qty: 1,
      priceCoin: 50,
      yesPriceCoin: 50,
      amountCoin: 50n,
      incomingOwnerId: member,
      restingOwnerId: bot,
      incomingAccountType: 'member',
      restingAccountType: 'market_maker',
      incomingOrderId: incoming.id,
      restingOrderId: id,
      createdAt: incoming.createdAt,
    }));
  }

  it('cannot pass on the first match of an intake and omit its unbalancing remainder', async () => {
    await fill('YES');
    const before = await observation();
    await expect(
      t.db.transaction(async (tx) => {
        const [first, second] = await splitIntake(tx);
        await tx.insert(fills).values(first!);
        const [pass] = await tx
          .update(windows)
          .set({
            totalQty: 2n,
            netQty: 0n,
            passedAt: first!.createdAt,
          })
          .where(eq(windows.trialId, trialId))
          .returning();
        expect(pass?.passedAt).toBeInstanceOf(Date);
        await tx.insert(fills).values(second!);
        await tx.execute(sql`SET CONSTRAINTS ALL IMMEDIATE`);
        throw simulated;
      }),
    ).rejects.toMatchObject({ cause: { code: '23514', message: 'trial intake already observed' } });
    expect(await observation()).toEqual(before);
  });

  it('covers a full multi-match intake with one exact observation and a guarded cursor', async () => {
    await fill('YES');
    await expect(
      t.db.transaction(async (tx) => {
        const batch = await splitIntake(tx);
        const made = await tx.insert(fills).values(batch).returning();
        const [recorded] = await tx
          .update(windows)
          .set({
            totalQty: 3n,
            netQty: -1n,
          })
          .where(eq(windows.trialId, trialId))
          .returning();
        expect(recorded?.observedThroughFillId).toBe(BigInt(made[1]!.id));
        await tx.execute(sql`SET CONSTRAINTS ALL IMMEDIATE`);
        throw simulated;
      }),
    ).rejects.toBe(simulated);
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  });

  it('rejects a maker fill beyond the issued sequence without blocking the next intake', async () => {
    await fill('YES');
    const before = await observation();
    await expect(
      t.db.transaction(async (tx) => {
        const [first] = await splitIntake(tx);
        await tx.insert(fills).values({ ...first!, id: Number.MAX_SAFE_INTEGER });
        throw simulated;
      }),
    ).rejects.toMatchObject({
      cause: { code: '23514', message: 'maker fill must use an issued sequence value' },
    });
    expect(await observation()).toEqual(before);
    await fill('NO');
    expect((await observation()).totalQty).toBe(2n);
  });

  it('rejects an arrival sequence override ahead of future orders', async () => {
    await expect(
      t.db.execute(sql`INSERT INTO orders
        (market_id, user_id, outcome, side, time_in_force, qty, limit_price, protected_limit_price,
          status, idempotency_key, arrival_seq)
        OVERRIDING SYSTEM VALUE VALUES
        (${marketId}, ${bot}, 'YES', 'buy', 'gtc', 1, 40, 40, 'open', ${randomUUID()}, 9223372036854775807)`),
    ).rejects.toMatchObject({
      cause: { code: '23514', message: 'order arrival must use an issued sequence value' },
    });
    await fill('YES');
    expect((await observation()).totalQty).toBe(1n);
  });

  it('rejects an unused maker fill id behind the observation cursor after an unchanged rewrite', async () => {
    const gap = await t.db.execute<{ id: number }>(
      sql`SELECT nextval(pg_get_serial_sequence('fills','id'))::int id`,
    );
    const id = gap.rows[0]!.id;
    await fill('YES');
    const before = await observation();
    expect(before.observedThroughFillId).toBeGreaterThan(BigInt(id));
    await expect(
      t.db.transaction(async (tx) => {
        await tx.update(windows).set({ totalQty: 1n }).where(eq(windows.trialId, trialId));
        const [first] = await splitIntake(tx);
        await tx.insert(fills).values({ ...first!, id });
        await tx.execute(sql`SET CONSTRAINTS ALL IMMEDIATE`);
        throw simulated;
      }),
    ).rejects.toMatchObject({
      cause: { code: '23514', message: 'trial maker fill ids must increase' },
    });
    expect(await observation()).toEqual(before);
  });

  it.each(['before', 'after'])(
    'rejects a fill timestamp %s the window for an in-window intake',
    async (when) => {
      await fill('YES');
      const before = await observation();
      await expect(
        t.db.transaction(async (tx) => {
          const [first] = await splitIntake(tx);
          const createdAt =
            when === 'before' ? new Date(before.startedAt.getTime() - 1) : before.deadline;
          await tx.insert(fills).values({ ...first!, createdAt });
          await tx.execute(sql`SET CONSTRAINTS ALL IMMEDIATE`);
          throw simulated;
        }),
      ).rejects.toMatchObject({
        cause: { code: '23514', message: 'trial fill must use the incoming order timestamp' },
      });
      expect(await observation()).toEqual(before);
    },
  );

  it('accepts two subsequent partial matches of the same resting first quote', async () => {
    const bid = { marketId, limitPriceCoin: 50 };
    const quote = await placeTestOrder(t.db, { ...bid, ownerId: bot, outcome: 'YES', qty: 2 });
    if (quote.kind !== 'placed') throw new Error('missing quote');
    for (const qty of [1n, 2n]) {
      const match = await placeTestOrder(t.db, { ...bid, ownerId: member, outcome: 'NO', qty: 1 });
      expect(match).toMatchObject({ fills: [{ restingOrderId: quote.order.id, qty: 1 }] });
      expect(await observation()).toMatchObject({ totalQty: qty, netQty: qty, passedAt: null });
    }
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  });

  it('keeps the pass frozen through later buys in the same transaction and after expansion', async () => {
    await fill('YES');
    await t.db.transaction(async (tx) => {
      await fillIn(tx, 'NO');
      await fillIn(tx, 'YES');
    });
    const passed = await observation();
    expect(passed).toMatchObject({ totalQty: 2n, netQty: 0n });
    expect(passed.passedAt).toBeInstanceOf(Date);
    await fill('NO');
    expect(await observation()).toEqual(passed);
    await expand(await decision());
    const expanded = await observation();
    expect(expanded.expansionActionId).not.toBeNull();
    await fill('YES');
    expect(await observation()).toEqual(expanded);
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  });

  it('includes the signal-triggering buy but excludes subsequent protective fills', async () => {
    await fill('YES');
    await set(signal.windowSeconds.key, 60);
    await set(signal.minQty.key, 2);
    await set(signal.biasBp.key, 10_000);
    await t.db.transaction(async (tx) => {
      await fillIn(tx, 'YES');
      await fillIn(tx, 'NO');
    });
    expect(await observation()).toMatchObject({ totalQty: 2n, netQty: 2n, passedAt: null });
    expect(
      await t.db.select().from(events).where(eq(events.reason, 'directional_flow')),
    ).toHaveLength(2);
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  });

  it('requires a fresh matching admin decision and both runtime generations in the same transaction', async () => {
    const row = await pass();
    const before = await current();
    // The unchanged control shows the writes reach the final deferred check.
    await expect(directExpansion()).rejects.toBe(simulated);
    for (const patch of [
      { adminId: member },
      { type: 'market_maker_trial_approve' },
      { targetId: randomUUID() },
      { payload: { trialId: String(trialId + 1n) } },
      { payload: { baseControlGeneration: '1' } },
      { payload: { baseVersion: 2 } },
      { payload: { reason: '  ' } },
      { payload: { reason: 500 } },
      { payload: { reason: 'x'.repeat(501) } },
      { writePass: true },
      { skipGeneration: true },
      { skipControl: true },
    ])
      await expect(directExpansion(patch)).rejects.toMatchObject(checkViolation);
    await expect(directExpansion({ omitRuntime: true })).rejects.toMatchObject({
      cause: { code: '23514', message: 'trial expansion must advance runtime' },
    });
    await expect(
      t.db
        .update(runtime)
        .set({
          generation: before.generation + 1n,
          controlGeneration: before.controlGeneration + 1n,
          state: 'waiting',
          reason: null,
          updatedAt: await clockTimestamp(t.db),
        })
        .where(eq(runtime.marketId, marketId)),
    ).rejects.toMatchObject(checkViolation);
    expect(await current()).toEqual(before);
    expect(await actions()).toEqual([]);
    expect(await observation()).toEqual(row);

    // Even the correct actor and evidence cannot authorize a later transaction.
    const [old] = await t.db
      .insert(adminActions)
      .values({
        adminId,
        type: 'market_maker_trial_expand',
        targetType: 'market',
        targetId: marketId,
        payload: {
          trialId: String(trialId),
          baseVersion: 1,
          baseControlGeneration: String(before.controlGeneration),
          reason,
        },
      })
      .returning();
    await expect(directExpansion({ actionId: old!.id, at: old!.createdAt })).rejects.toMatchObject(
      checkViolation,
    );
    expect(await observation()).toEqual(row);
  });

  it('requires a nonblank reason and a decision time between the pass and the database clock', async () => {
    const row = await pass();
    for (const patch of [
      { payload: { reason: '\t\n' } },
      { at: new Date(row.passedAt!.getTime() - 1) },
      { at: new Date((await clockTimestamp(t.db)).getTime() + 60_000) },
    ])
      await expect
        .soft(directExpansion(patch), JSON.stringify(patch))
        .rejects.toMatchObject(checkViolation);
    expect(await actions()).toEqual([]);
    expect(await observation()).toEqual(row);
  });

  it('cannot apply a previously passed observation once a newer protection episode exists', async () => {
    const row = await pass();
    const body = await decision();
    await protect();
    await expect(expand(body)).rejects.toMatchObject({ code: 'state' });
    await expect(directExpansion()).rejects.toMatchObject(checkViolation);
    expect(await observation()).toEqual(row);
    expect(await actions()).toEqual([]);
  });

  async function crossLoss() {
    await pass();
    await set(signal.lossCoin.key, 50);
    await set(signal.holdSeconds.key, 60);
    await fill('YES');
    expect(await t.db.select().from(lossWindows)).toHaveLength(1);
  }

  it('uses the signal timestamp as the expansion instant, and rearms loss only after a fresh crossing', async () => {
    await crossLoss();
    const body = await decision();
    const before = await readMarketMakerRiskSnapshot(t.db, marketId);
    if (before.kind !== 'ready') throw new Error(before.reason);
    const evaluate = signals.trialExpansionSignal;
    const check = vi
      .spyOn(signals, 'trialExpansionSignal')
      .mockImplementationOnce(async (tx, id, book, at) => {
        // Mature one millisecond after the database's decision, but before
        // either signal check runs. Neither may substitute a later clock.
        await tx.update(lossWindows).set({ aboveSince: new Date(at.getTime() - 59_999) });
        await tx.execute(
          sql`SELECT pg_sleep_until(${new Date(at.getTime() + 1).toISOString()}::timestamptz)`,
        );
        return evaluate(tx, id, book, at);
      });
    try {
      const { performedAt } = await expand(body);
      expect(check).toHaveBeenCalledTimes(1);
      expect(check.mock.calls[0]![3]).toEqual(performedAt);
      expect(await actions()).toMatchObject([{ createdAt: performedAt }]);
      expect((await current()).updatedAt).toEqual(performedAt);
    } finally {
      check.mockRestore();
    }
    expect(await t.db.select().from(lossWindows)).toEqual([]);
    expect(await checkMarketMakerProtection(t.db, marketId)).toBeNull();
    expect(await readMarketMakerRiskSnapshot(t.db, marketId)).toMatchObject({
      kind: 'ready',
      book: before.book,
    });
    await fill('NO');
    expect(await t.db.select().from(lossWindows)).toEqual([]);
    await fill('YES');
    expect(await t.db.select().from(lossWindows)).toHaveLength(1);
  });

  it('cannot expand at the exact loss deadline or consume the pending signal', async () => {
    await crossLoss();
    const body = await decision();
    const at = await clockTimestamp(t.db);
    await t.db.update(lossWindows).set({ aboveSince: new Date(at.getTime() - 60_000) });
    const risk = await readMarketMakerRiskSnapshot(t.db, marketId);
    if (risk.kind !== 'ready') throw new Error(risk.reason);
    expect(
      await t.db.transaction((tx) => signals.trialExpansionSignal(tx, marketId, risk.book, at)),
    ).toBe(true);
    await expect(expand(body)).rejects.toMatchObject({ code: 'state' });
    expect(await actions()).toEqual([]);
    expect(await checkMarketMakerProtection(t.db, marketId)).not.toBeNull();
  });

  it('refuses direct expansion at the rolling flow threshold even before a protection tick', async () => {
    await pass();
    await fill('YES');
    await fill('YES');
    await set(signal.windowSeconds.key, 60);
    await set(signal.minQty.key, 4);
    await set(signal.biasBp.key, 5001);
    await expect(directExpansion()).rejects.toBe(simulated);
    await set(signal.biasBp.key, 5000);
    await expect(directExpansion()).rejects.toMatchObject(checkViolation);
    expect(await actions()).toEqual([]);
    expect(await checkMarketMakerProtection(t.db, marketId)).not.toBeNull();
  });

  it('checks a matured loss window before direct expansion clears it and ignores a superseded policy', async () => {
    await crossLoss();
    const at = await clockTimestamp(t.db);
    await t.db.update(lossWindows).set({ aboveSince: new Date(at.getTime() - 60_000) });
    await expect(directExpansion({ clearTimer: true })).rejects.toMatchObject(checkViolation);
    await expect(directExpansion({ clearBefore: true })).rejects.toMatchObject({
      cause: { code: '23514', message: 'loss timer must survive until the expansion decision' },
    });
    await expect(t.db.update(lossWindows).set({ aboveSince: at })).rejects.toMatchObject(
      checkViolation,
    );
    expect(await t.db.select().from(lossWindows)).toHaveLength(1);
    await set(signal.holdSeconds.key, 30);
    await expect(directExpansion({ clearTimer: true })).rejects.toBe(simulated);
  });

  it('rejects an expansion timestamp before this transaction even if it follows the last fill and predates maturity', async () => {
    await crossLoss();
    const at = await clockTimestamp(t.db);
    await t.db.update(lossWindows).set({ aboveSince: new Date(at.getTime() - 59_999) });
    await t.db.execute(
      sql`SELECT pg_sleep_until(${new Date(at.getTime() + 2).toISOString()}::timestamptz)`,
    );
    await expect(directExpansion({ at, clearTimer: true })).rejects.toMatchObject(checkViolation);
    expect(await actions()).toEqual([]);
    expect(await t.db.select().from(lossWindows)).toHaveLength(1);
  });

  it.each(['market', 'protection key', 'protection row'])(
    'stamps the expansion after waiting for the %s lock across loss maturity',
    async (lock) => {
      await crossLoss();
      const before = await current();
      const row = await observation();
      await t.asOwner('BEGIN');
      let pending!: Promise<unknown>;
      try {
        if (lock === 'market')
          await t.asOwner('SELECT pg_advisory_xact_lock(hashtext($1::text))', [marketId]);
        else if (lock === 'protection key')
          await t.asOwner('SELECT pg_advisory_xact_lock(hashtext($1::text))', [
            `release_setting:${signal.holdSeconds.key}`,
          ]);
        else
          await t.asOwner('SELECT key FROM release_settings WHERE key=$1 FOR UPDATE', [
            signal.holdSeconds.key,
          ]);
        // Let the app role use admin_actions.created_at's default now().
        pending = directExpansion({ clearTimer: true }).catch((error: unknown) => error);
        await waitForLockWaiter(t.db.$client, `expansion waiting for the ${lock}`);
        // Move the deadline to just after the observed wait started and
        // release the lock only once the database clock passes it.
        await t.db
          .update(lossWindows)
          .set({ aboveSince: sql`clock_timestamp()-interval '59.990 seconds'` });
        await t.db.execute(
          sql`SELECT pg_sleep_until(${lossWindows.aboveSince}+interval '60 seconds') FROM ${lossWindows}`,
        );
      } finally {
        await t.asOwner('ROLLBACK');
      }
      expect(await pending).toMatchObject({
        cause: { code: '23514', message: 'expansion requires an observed pass and fresh approval' },
      });
      expect(await actions()).toEqual([]);
      expect(await current()).toEqual(before);
      expect(await observation()).toEqual(row);
      expect(await t.db.select().from(lossWindows)).toHaveLength(1);
      expect(await checkMarketMakerProtection(t.db, marketId)).not.toBeNull();
    },
  );

  it('keeps the ordinary below-threshold reset available after a pass', async () => {
    await crossLoss();
    await fill('NO');
    expect(await t.db.select().from(lossWindows)).toEqual([]);
    await expect(directExpansion()).rejects.toBe(simulated);
  });

  it('waits for a first policy decision before evaluating the rolling flow', async () => {
    await pass();
    await fill('YES');
    await set(signal.windowSeconds.key, 60);
    await set(signal.minQty.key, 3);
    const body = await decision();
    await t.asOwner('BEGIN');
    let pending!: Promise<unknown>;
    try {
      // Same lock as a first write in ReleaseSettingsService. The fixture
      // inserts its row independently while expansion waits for the key.
      await t.asOwner('SELECT pg_advisory_xact_lock(hashtext($1::text))', [
        `release_setting:${signal.biasBp.key}`,
      ]);
      pending = expand(body).catch((error: unknown) => error);
      await waitForLockWaiter(t.db.$client, 'first protection bias decision');
      await set(signal.biasBp.key, 3000);
    } finally {
      await t.asOwner('ROLLBACK');
    }
    expect(await pending).toMatchObject({ code: 'state' });
    expect(await actions()).toEqual([]);
    expect(await checkMarketMakerProtection(t.db, marketId)).not.toBeNull();
  });

  it('maps a late close during the observation update and rolls back the audit', async () => {
    const row = await pass();
    const before = await current();
    const body = await decision();
    const closeAt = new Date((await clockTimestamp(t.db)).getTime() + 1800);
    await passMarketClose(t.db, marketId, closeAt);
    await t.asOwner('BEGIN');
    let pending!: Promise<unknown>;
    try {
      await t.asOwner('LOCK TABLE market_maker_trial_observations IN SHARE MODE');
      pending = expand(body).catch((error: unknown) => error);
      await waitForLockWaiter(t.db.$client, 'expansion update after audit');
      await t.db.execute(sql`SELECT pg_sleep_until(${closeAt.toISOString()}::timestamptz)`);
    } finally {
      await t.asOwner('ROLLBACK');
    }
    expect(await pending).toMatchObject({ code: 'close_passed' });
    expect(await current()).toEqual(before);
    expect(await actions()).toEqual([]);
    expect(await observation()).toEqual(row);
  });

  it('expands once, rejects stale two-admin controls and leaves the observation and decision immutable', async () => {
    const row = await pass();
    const body = await decision();
    const before = await current();
    const reviewer = (await createUser(t.db, { role: 'admin' })).user.id;
    const payload = await t.db.transaction((tx) =>
      prepareMarketMakerControlRequest(tx, marketId, adminId, {
        expectedAccountId: adminId,
        baseVersion: body.baseVersion,
        baseControlGeneration: body.baseControlGeneration,
        change: { action: 'stop' },
        reason,
      }),
    );
    const pending = await createApprovalRequest(t.db, {
      kind: MARKET_MAKER_CONTROL_KIND,
      targetType: 'market',
      targetId: marketId,
      requestedBy: adminId,
      reason,
      payload,
    });
    await expect(expand({ ...body, adminId: member })).rejects.toMatchObject({ code: 'approval' });
    await expect(expand({ ...body, reason: ' \t ' })).rejects.toMatchObject({ code: 'approval' });
    const result = await Promise.allSettled([expand(body), expand(body)]);
    expect(result.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(result.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { code: 'stale' },
    });
    const [action] = await actions();
    const expanded = await observation();
    expect(expanded).toEqual({
      ...row,
      expansionActionId: action!.id,
      expansionGeneration: before.generation + 1n,
      expansionControlGeneration: before.controlGeneration + 1n,
    });
    expect(await current()).toMatchObject({
      desiredEnabled: true,
      state: 'waiting',
      generation: expanded.expansionGeneration,
      controlGeneration: expanded.expansionControlGeneration,
      updatedAt: action!.createdAt,
    });
    await expect(
      t.db.transaction(async (tx) => {
        await lockMarket(tx, marketId);
        await lockAdminRoles(tx, 'shared');
        await tx
          .update(approvalRequests)
          .set({
            status: 'approved',
            decidedBy: reviewer,
            decisionReason: '별도 검토',
            decidedAt: await clockTimestamp(tx),
          })
          .where(eq(approvalRequests.id, pending.id));
        return applyMarketMakerControl(tx, { approvalId: pending.id });
      }),
    ).rejects.toMatchObject({ code: 'stale' });
    expect(
      await t.db.select().from(approvalRequests).where(eq(approvalRequests.id, pending.id)),
    ).toEqual([pending]);
    expect(await t.db.select().from(marketMakerControls)).toEqual([]);
    await expect(expand(await decision())).rejects.toMatchObject({ code: 'state' });
    await expect(directExpansion()).rejects.toMatchObject(checkViolation);
    await expect(
      t.db
        .update(windows)
        .set({
          expansionActionId: null,
          expansionGeneration: null,
          expansionControlGeneration: null,
        })
        .where(eq(windows.trialId, trialId)),
    ).rejects.toMatchObject(checkViolation);
    expect(await observation()).toEqual(expanded);
    expect(await actions()).toEqual([action]);
    expect(await checkOrderInvariants(t.db)).toEqual([]);
  });
});
