/**
 * #430, ADR-0215 Q9. Focused service scenarios, independent of the historical
 * economic model and its frozen receipts. Only the isolated test DB gets values.
 * #472 uses the same real intake, worker and reconciliation paths for acceptance.
 */
import { randomUUID } from 'node:crypto';
import {
  allocateMarketMakerInitial,
  applyMarketMakerControl,
  approveMarketMakerTrial,
  clockTimestamp,
  enterMarketMakerProtection,
  expandMarketMakerTrial,
  lockMarket,
  marketMakerProtectionCandidates,
  marketMakerTrialCandidates,
  prepareMarketMakerControlRequest,
  readAdminTreasurySnapshot,
  readMarketMakerMetrics,
  readMarketMakerMetricsOverview,
  readMarketMakerRiskSnapshot,
  readMarketMakerRuntime,
  requestMarketMakerRefresh,
  runAccountReconciliation,
  runMarketReconciliation,
  runSupplyReconciliation,
  schema,
} from '@buddha/db';
import {
  cancelTestOrder,
  checkMarketStats,
  checkOrderInvariants,
  closeMarketEarly,
  connectTestDb,
  createApprovalRequest,
  createOpenedMarket,
  createProvisionalMarket,
  createScheduledMarket,
  createUser,
  fundTestTreasury,
  hasTestDb,
  ledgerSupply,
  openOrderIntake,
  placeTestOrder,
  resolveMarketNow,
  setReleaseSetting,
  tradeOnce,
  waitForLockWaiter,
  type TestDb,
} from '@buddha/db/test';
import {
  botRisk,
  CONTRACT_TERMS,
  MARKET_MAKER_OPERATION_KIND,
  sideSupply,
  type Outcome,
} from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { EnqueueMarketMaker } from '../market-maker-jobs.js';
import type { Publish } from '../realtime.js';
import { createCheckTick } from '../tick/check-tick.js';
import { createCheckTickChecks } from '../tick/checks.js';
import { finalizeMarket } from './market-finalize.js';
import { recallMarketMaker } from './market-maker-recall.js';
import { refreshMarketMaker } from './market-maker.js';

const settings = {
  budgetCoin: 40_000n,
  maxLossCoin: 10_000n,
  b: 200,
  quantity: 20,
  levels: 5,
  safetyTicks: 1,
};
const limits = {
  maxLoss: settings.maxLossCoin,
  reduceAtBp: 7000,
  haltAtBp: 9000,
  reduceRatioBp: 5000,
};
const logger = pino({ level: 'silent' });

describe.skipIf(!hasTestDb())('M15 protection and funding boundaries (#430)', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });

  async function scenario(
    count: 1 | 3,
    {
      reservation = 30_000,
      budget = 30_000,
      b = settings.b,
      quantity = settings.quantity,
      maxLossCoin = settings.maxLossCoin,
    } = {},
  ) {
    await t.reset();
    const { db } = t;
    const adminId = (await createUser(db, { role: 'admin' })).user.id;
    const member = (await createUser(db, { balanceCoin: 100_000n })).user.id;
    const peer = (await createUser(db, { balanceCoin: 100_000n })).user.id;
    await openOrderIntake(db, { adminId });
    for (const [name, value] of Object.entries({
      reduce_at_bp: limits.reduceAtBp,
      halt_at_bp: limits.haltAtBp,
      reduce_ratio_bp: limits.reduceRatioBp,
      default_supply_increase_cap: 20,
      default_supply_decrease_cap: 100,
      default_trial_cap: 5,
      use_planned_risk: true,
      max_funded_markets: count,
      max_allocated_coin: 120_000,
      max_reserved_loss_coin: reservation,
      loss_budget_coin: budget,
      protection_window_seconds: 60,
      protection_min_qty: 30,
      protection_bias_bp: 8000,
      protection_loss_coin: 3500,
      protection_hold_seconds: 3,
      trial_window_seconds: 60,
      trial_min_qty: 10,
      trial_bias_bp: 4000,
    }))
      await setReleaseSetting(db, { adminId, key: 'market_maker.' + name, value, status: 'test' });
    const issued = BigInt(count) * settings.budgetCoin + 10_000n;
    await fundTestTreasury(db, issued);
    const input = {
      m15Rules: true,
      liquiditySettings: { ...settings, b, quantity, maxLossCoin },
      priceProtectionTicks: 5,
    };
    const ids: string[] = [];
    for (let i = 0; i < count; i++) ids.push((await createOpenedMarket(db, input)).market.id);
    const extra = await createScheduledMarket(db, input);
    await expect(
      db.transaction((tx) =>
        allocateMarketMakerInitial(tx, { marketId: extra.market.id, liquidityVersion: 1 }),
      ),
    ).resolves.toMatchObject({ outcome: 'unavailable', reason: 'market_count_limit' });
    const supply = await ledgerSupply(db);
    const publish = vi.fn<Publish>().mockResolvedValue(undefined);
    const enqueue = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
    const observed = {
      maxReserved: 0n,
      maxHeld: 0n,
      maxMarketReserved: 0n,
      maxMarketHeld: 0n,
      requested: 0,
      filled: 0,
    };
    const snapshot = async (id: string) => {
      const state = await readMarketMakerRiskSnapshot(db, id);
      if (state.kind !== 'ready') throw new Error(state.reason);
      return state;
    };
    const bot = (await snapshot(ids[0]!)).ownerId;
    // A settled and recalled market no longer occupies an allocation or a
    // reservation. Its realized loss still counts against the cumulative budget.
    const recalled = new Set<string>();
    let realized = 0n;
    async function settleYesLoss(marketId: string, loss: bigint) {
      await closeMarketEarly(db, marketId, { humanFill: false, pause: { reason: 'early_result' } });
      await createProvisionalMarket(db, { marketId, result: 'NO', disputeWindowMinutes: 1 });
      await resolveMarketNow(db, marketId);
      expect(await finalizeMarket(db, marketId, publish, logger)).toMatchObject({
        outcome: 'settled',
      });
      expect(await recallMarketMaker(db, marketId, logger)).toMatchObject({
        outcome: 'recalled',
        amountCoin: String(settings.budgetCoin - loss),
      });
      recalled.add(marketId);
      realized += loss;
      await checkpoint();
    }

    // Sample at committed order/worker boundaries. Held loss is the worst
    // outcome of current inventory, reserved loss additionally covers live
    // orders. Sum across markets before taking the peak, never sum the peaks.
    async function checkpoint() {
      let reserved = 0n,
        held = 0n;
      for (const id of ids) {
        if (recalled.has(id)) continue;
        const { book, liveOrders } = await snapshot(id);
        const risk = botRisk(book, liveOrders, { ...limits, maxLoss: maxLossCoin }, CONTRACT_TERMS);
        expect(risk.reservedWorstLoss).toBeLessThanOrEqual(maxLossCoin);
        expect(risk.worstLoss).toBeLessThanOrEqual(risk.reservedWorstLoss);
        if (risk.worstLoss > observed.maxMarketHeld) observed.maxMarketHeld = risk.worstLoss;
        if (risk.reservedWorstLoss > observed.maxMarketReserved)
          observed.maxMarketReserved = risk.reservedWorstLoss;
        reserved += risk.reservedWorstLoss;
        held += risk.worstLoss;
        for (const side of Object.values(sideSupply(book, liveOrders, CONTRACT_TERMS))) {
          expect(side.increasing).toBeLessThanOrEqual(20);
          expect(side.decreasing).toBeLessThanOrEqual(100);
        }
      }
      const active = ids.length - recalled.size;
      const spent = reserved + realized;
      expect(reserved).toBeLessThanOrEqual(BigInt(reservation));
      expect(spent).toBeLessThanOrEqual(BigInt(budget));
      const overview = await db.transaction((tx) => readMarketMakerMetricsOverview(tx), {
        isolationLevel: 'repeatable read',
        accessMode: 'read only',
      });
      // The overview's historic subtotal retains the recalled market. The
      // four admission counters are distinct and use different scopes.
      expect(overview).toMatchObject({
        complete: true,
        totals: { worstLossCoin: String(held + realized), reservedWorstLossCoin: String(spent) },
        limits: {
          fundedMarkets: { used: String(active), cap: String(count), complete: true },
          allocatedCoin: {
            used: String(BigInt(active) * settings.budgetCoin),
            cap: '120000',
            complete: true,
          },
          reservedLossCoin: { used: String(reserved), cap: String(reservation), complete: true },
          lossBudgetCoin: {
            used: String(spent),
            cap: String(budget),
            complete: true,
            realizedCoin: String(realized),
            reservedCoin: String(reserved),
            stopped: spent === BigInt(budget),
          },
        },
      });
      if (reserved > observed.maxReserved) observed.maxReserved = reserved;
      if (held > observed.maxHeld) observed.maxHeld = held;
      expect(await checkOrderInvariants(db)).toEqual([]);
      expect(await ledgerSupply(db)).toEqual(supply);
      return { reserved, realized };
    }
    async function refresh(id: string) {
      await db.transaction((tx) => requestMarketMakerRefresh(tx, id));
      expect(await refreshMarketMaker(db, id, publish, enqueue, logger)).toMatchObject({
        outcome: 'ready',
      });
      await checkpoint();
    }
    // Hold the contested lock until every worker is actually waiting. Releasing
    // the gate lets PostgreSQL choose the winner without a timing assumption.
    async function compete(markets: string[], gate: 'market' | 'reservation') {
      const run = (id: string) => refreshMarketMaker(db, id, publish, enqueue, logger);
      type Attempt = Awaited<ReturnType<typeof run>>;
      let attempts = Promise.resolve<PromiseSettledResult<Attempt>[]>([]);
      const gateFailure = await db
        .transaction(async (tx) => {
          if (gate === 'market') await lockMarket(tx, markets[0]!);
          else
            await tx.execute(
              sql`SELECT pg_advisory_xact_lock(hashtext('buddha:market-maker-reservations'))`,
            );
          attempts = Promise.allSettled(markets.map(run));
          await waitForLockWaiter(
            db.$client,
            'concurrent maker workers at the ' + gate + ' lock',
            markets.length,
          );
        })
        .catch((error: unknown) => ({ error }));
      // Drain only after commit or rollback released the gate. If a worker
      // failed before taking its lock, surface that error over the poll timeout.
      const results = (await attempts).map((attempt) => {
        if (attempt.status === 'rejected') throw attempt.reason;
        return attempt.value;
      });
      if (gateFailure) throw gateFailure.error;
      return results;
    }
    // Only submitted member IOC demand against the maker enters the ratio. The
    // replay, human-only control and maker's resting inventory are not demand.
    async function take(id: string, outcome: Outcome, qty: number, expected = qty) {
      const terms = {
        marketId: id,
        ownerId: member,
        outcome,
        qty,
        limitPriceCoin: 99,
        timeInForce: 'ioc' as const,
        requestId: randomUUID(),
      };
      const result = await placeTestOrder(db, terms);
      if (result.kind !== 'placed') throw new Error(result.kind);
      expect(result.order.filledQty).toBe(expected);
      expect(await placeTestOrder(db, terms)).toEqual({ kind: 'replayed', order: result.order });
      observed.requested += qty;
      observed.filled += result.order.filledQty;
      await checkpoint();
      return result.fills[0]!.createdAt;
    }
    async function bid(id: string, outcome: Outcome, qty: number, price: number) {
      const quote = await placeTestOrder(db, {
        marketId: id,
        ownerId: bot,
        outcome,
        qty,
        limitPriceCoin: price,
      });
      if (quote.kind !== 'placed') throw new Error(quote.kind);
      expect(quote.order).toMatchObject({ status: 'open', qty, filledQty: 0 });
      await checkpoint();
      return quote.order.id;
    }
    const protections = () =>
      db
        .select()
        .from(schema.marketMakerProtectionEvents)
        .where(eq(schema.marketMakerProtectionEvents.state, 'protected'))
        .orderBy(schema.marketMakerProtectionEvents.id);
    async function finish() {
      await checkpoint();
      expect(await checkMarketStats(db)).toEqual([]);
      expect(await readAdminTreasurySnapshot(db)).toMatchObject({
        status: 'ready',
        issuedCoin: String(issued),
        availableCoin: String(10_000n + BigInt(recalled.size) * settings.budgetCoin - realized),
      });
      for (const id of ids) {
        const audit = await db.transaction((tx) =>
          runMarketReconciliation(tx, id, { source: 'manual' }),
        );
        expect(audit.result.passed).toBe(true);
        expect(audit.hold).toBeNull();
      }
      for (const userId of [member, peer])
        expect(
          (
            await db.transaction((tx) =>
              runAccountReconciliation(tx, { userId }, { source: 'manual' }),
            )
          ).result.passed,
        ).toBe(true);
      expect(
        (await db.transaction((tx) => runSupplyReconciliation(tx, { source: 'manual' }))).result
          .passed,
      ).toBe(true);
      return { ...observed, protections: (await protections()).length };
    }
    return {
      db,
      adminId,
      member,
      peer,
      bot,
      ids,
      refresh,
      compete,
      settleYesLoss,
      take,
      bid,
      checkpoint,
      snapshot,
      finish,
      protections,
      publish,
      enqueue,
    };
  }

  it('only one strategy can post when two workers compete for one market @acM15-5', async () => {
    const s = await scenario(1);
    const id = s.ids[0]!;
    // Allocation registers the pool on the market. A second registration
    // must return that same allocation without resetting the pending worker.
    const registration = async () => ({
      allocations: await s.db.select().from(schema.marketMakerAllocations),
      runtime: await readMarketMakerRuntime(s.db, id),
    });
    const initial = await registration();
    expect(initial).toMatchObject({
      allocations: [{ marketId: id, amountCoin: settings.budgetCoin, liquidityVersion: 1 }],
      runtime: { marketId: id, generation: 1n, completedGeneration: 0n, desiredEnabled: true },
    });
    await expect(
      s.db.transaction((tx) =>
        allocateMarketMakerInitial(tx, { marketId: id, liquidityVersion: 1 }),
      ),
    ).resolves.toMatchObject({ outcome: 'duplicate', allocation: initial.allocations[0] });
    expect(await registration()).toEqual(initial);
    expect((await s.snapshot(id)).liveOrders).toEqual([]);

    // The single owner constraint and delivery deduplication protect
    // different boundaries from registration.
    await expect(
      s.db.insert(schema.user).values({
        id: randomUUID(),
        email: 'other-maker@test.local',
        name: '',
        accountType: 'market_maker',
      }),
    ).rejects.toMatchObject({ cause: { code: '23505', constraint: 'user_market_maker_uidx' } });
    const attempts = await s.compete([id, id], 'market');
    expect(attempts.map((r) => r.outcome).sort()).toEqual(['ready', 'skipped']);
    expect(attempts).toContainEqual(expect.objectContaining({ reason: 'already_completed' }));
    const orders = await s.db.select().from(schema.orders).where(eq(schema.orders.marketId, id));
    expect(orders.length).toBeGreaterThan(0);
    expect(attempts).toContainEqual(
      expect.objectContaining({ outcome: 'ready', placedOrders: orders.length }),
    );
    for (const order of orders)
      expect(order).toMatchObject({ userId: s.bot, makerStrategy: 'pool', status: 'open' });
    expect(s.publish.mock.calls.map(([, event]) => event.type)).toEqual(['market:book']);
    await s.finish();
  }, 30_000);

  it('aggregates two prices per direction against one 20-contract cap and reserves both levels @acM15-7', async () => {
    // The uncapped curve asks for 40. With b=250 the first ten contracts
    // cost 48 each and the next ten 47, symmetrically from neutral inventory.
    const s = await scenario(1, { b: 250, quantity: 40 });
    const id = s.ids[0]!;
    await s.refresh(id);
    const { book, liveOrders } = await s.snapshot(id);
    for (const outcome of ['YES', 'NO'] as const) {
      const levels = liveOrders
        .filter((o) => o.outcome === outcome)
        .sort((a, b) => b.priceCoin - a.priceCoin);
      expect(levels).toMatchObject([
        { side: 'buy', priceCoin: 48, qty: 10 },
        { side: 'buy', priceCoin: 47, qty: 10 },
      ]);
    }
    expect(sideSupply(book, liveOrders, CONTRACT_TERMS)).toEqual({
      yesBids: { increasing: 20, decreasing: 0 },
      noBids: { increasing: 20, decreasing: 0 },
    });
    // One adverse outcome can consume the entire YES or NO side. The
    // reservation includes both prices and survives a fill of the best price.
    expect(await s.checkpoint()).toEqual({ reserved: 950n, realized: 0n });
    await s.take(id, 'NO', 10);
    expect(await s.checkpoint()).toEqual({ reserved: 950n, realized: 0n });
    expect(await s.finish()).toMatchObject({ maxReserved: 950n, maxHeld: 480n });
  }, 30_000);

  it.each(['market loss', 'budget'] as const)(
    'replaying approval and stopping/resuming cannot reset the five trial contracts or evade the %s cap @acM15-8',
    async (ceiling) => {
      const s = await scenario(
        1,
        ceiling === 'market loss' ? { maxLossCoin: 250n } : { budget: 250 },
      );
      const { db, adminId } = s;
      const marketId = s.ids[0]!;
      const current = async () => (await readMarketMakerRuntime(db, marketId))!;
      const usage = async () =>
        (await db.transaction((tx) => readMarketMakerMetrics(tx, marketId), {
          isolationLevel: 'repeatable read',
          accessMode: 'read only',
        }))!.operation!;
      const reason = '시험 공급 누적 수량과 손실 한도 확인';
      const runtime = await current();
      expect(
        await db.transaction((tx) =>
          enterMarketMakerProtection(tx, {
            marketId,
            liquidityVersion: runtime.lastConfigVersion,
            controlGeneration: runtime.controlGeneration,
            reason: 'directional_flow',
          }),
        ),
      ).toMatchObject({ outcome: 'entered' });
      const trial = {
        marketId,
        adminId,
        reason,
        baseVersion: 1,
        baseControlGeneration: String((await current()).controlGeneration),
        incidentKey: (await usage()).incidentKey!,
      };
      const approve = (baseControlGeneration = trial.baseControlGeneration) =>
        db.transaction((tx) => approveMarketMakerTrial(tx, { ...trial, baseControlGeneration }));
      await approve();
      await s.bid(marketId, 'YES', 5, 45);
      await s.take(marketId, 'NO', 2);
      expect((await usage()).trial).toMatchObject({ filledQty: 2, liveQty: 3, remainingQty: 0 });
      await expect(approve()).rejects.toMatchObject({ code: 'stale' });
      for (const action of ['stop', 'resume'] as const) {
        await db.transaction(async (tx) => {
          const r = (await readMarketMakerRuntime(tx, marketId))!;
          const payload = await prepareMarketMakerControlRequest(tx, marketId, adminId, {
            expectedAccountId: adminId,
            baseVersion: r.lastConfigVersion,
            baseControlGeneration: String(r.controlGeneration),
            reason,
            change: { action },
          });
          const at = await clockTimestamp(tx);
          const request = await createApprovalRequest(tx as unknown as TestDb['db'], {
            kind: MARKET_MAKER_OPERATION_KIND,
            requestedBy: adminId,
            reason,
            requestedAt: new Date(at.getTime() - 1),
            targetType: 'market',
            targetId: marketId,
            payload,
            decision: { status: 'approved', by: adminId, reason, at },
          });
          await applyMarketMakerControl(tx, { approvalId: request.id });
        });
        expect((await current()).desiredEnabled).toBe(action === 'resume');
        expect((await s.snapshot(marketId)).liveOrders).toEqual([]);
        await s.checkpoint();
      }
      // Even with fresh control versions the old incident may not be reused.
      await expect(approve(String((await current()).controlGeneration))).rejects.toMatchObject({
        code: 'stale',
      });
      expect((await usage()).trial).toMatchObject({ filledQty: 2, liveQty: 0, remainingQty: 3 });
      const rejectBid = async (qty: number, limitPriceCoin: number) => {
        expect(
          await placeTestOrder(db, {
            marketId,
            ownerId: s.bot,
            outcome: 'YES',
            qty,
            limitPriceCoin,
          }),
        ).toEqual({
          kind: 'bot_risk_rejected',
          reason: 'loss_limit',
        });
      };
      await rejectBid(4, 20); // 170 Coin fits, six increasing contracts do not.
      await rejectBid(3, 54); // Five fit, 90 + 162 exceeds the binding 250 Coin ceiling.
      expect(await s.checkpoint()).toEqual({ reserved: 90n, realized: 0n });
      await s.bid(marketId, 'YES', 3, 53);
      await s.take(marketId, 'NO', 3);
      await rejectBid(1, 1);
      await expect(approve()).rejects.toMatchObject({ code: 'stale' });
      expect((await usage()).trial).toMatchObject({ filledQty: 5, liveQty: 0, remainingQty: 0 });
      await s.refresh(marketId);
      const { book, liveOrders } = await s.snapshot(marketId);
      for (const side of Object.values(sideSupply(book, liveOrders, CONTRACT_TERMS)))
        expect(side.increasing).toBe(0);
      expect(await s.finish()).toMatchObject({
        maxReserved: 249n,
        maxHeld: 249n,
        filled: 5,
        protections: 1,
      });
    },
    30_000,
  );

  it.each(['reservation', 'budget'] as const)(
    'three simultaneous market refreshes respect total allocations and the binding %s @acM15-12',
    async (limit) => {
      // Each unconstrained side would reserve 944 Coin. Leave only five
      // contracts at 48 plus one Coin after the first two full quote sets.
      const s = await scenario(3, { [limit]: 2129 });
      const results = await s.compete(s.ids, 'reservation');
      expect(results.map((r) => r.outcome).sort()).toEqual(['ready', 'ready', 'waiting']);
      const quantities = [];
      for (const id of s.ids) {
        const { book, liveOrders } = await s.snapshot(id);
        const sides = sideSupply(book, liveOrders, CONTRACT_TERMS);
        expect(sides.yesBids).toEqual(sides.noBids);
        quantities.push(sides.yesBids.increasing);
      }
      expect(quantities.sort((a, b) => a - b)).toEqual([5, 20, 20]);
      expect(await s.checkpoint()).toEqual({ reserved: 2128n, realized: 0n });
      // Convert part of every reservation to held risk at the best price.
      for (const id of s.ids) await s.take(id, 'NO', 5);
      expect(await s.finish()).toMatchObject({ maxReserved: 2128n, maxHeld: 720n, filled: 15 });
    },
    30_000,
  );

  // Lower each ceiling in isolation so 11 contracts are locally safe, but
  // would put the three markets 50 Coin over that one global limit.
  it.each(['reservation', 'budget'] as const)(
    'rejects a third quote over a binding %s ceiling and accepts the exact remainder',
    async (ceiling) => {
      const s = await scenario(3, { [ceiling]: 2500 });
      const [first, second, third] = s.ids as [string, string, string];
      await s.bid(first, 'YES', 20, 50);
      await s.bid(second, 'YES', 20, 50);
      if (ceiling === 'budget') {
        await s.take(first, 'NO', 20);
        await s.settleYesLoss(first, 1000n);
      }
      expect(
        await placeTestOrder(s.db, {
          marketId: third,
          ownerId: s.bot,
          outcome: 'YES',
          qty: 11,
          limitPriceCoin: 50,
        }),
      ).toEqual({ kind: 'bot_risk_rejected', reason: 'loss_limit' });
      expect((await s.snapshot(third)).liveOrders).toEqual([]);
      await s.checkpoint();
      await s.bid(third, 'YES', 10, 50);
      expect(await s.checkpoint()).toEqual(
        ceiling === 'budget'
          ? { reserved: 1500n, realized: 1000n }
          : { reserved: 2500n, realized: 0n },
      );
      await s.finish();
    },
    30_000,
  );

  it('one funded market enters protection at exactly 30 maker contracts and 80% bias', async () => {
    const s = await scenario(1);
    const id = s.ids[0]!;
    await tradeOnce(s.db, id, { yesOwner: s.member, noOwner: s.peer, qty: 30 });
    expect(await s.protections()).toEqual([]);
    await s.checkpoint();
    await s.refresh(id);
    await s.take(id, 'YES', 3);
    await s.take(id, 'NO', 15);
    await s.refresh(id);
    await s.take(id, 'NO', 11);
    expect(await s.protections()).toEqual([]);
    await s.take(id, 'NO', 1);
    expect(await s.protections()).toMatchObject([{ marketId: id, reason: 'directional_flow' }]);
    expect(await s.finish()).toEqual({
      maxReserved: 1473n,
      maxHeld: 1113n,
      maxMarketReserved: 1473n,
      maxMarketHeld: 1113n,
      requested: 30,
      filled: 30,
      protections: 1,
    });
  }, 30000);

  it('three markets isolate a sustained loss, a cumulative trial and a rolling flow signal', async () => {
    const s = await scenario(3);
    const { db, adminId } = s;
    const [id, flow, quiet] = s.ids as [string, string, string];
    await s.refresh(flow);
    await s.refresh(quiet);
    const unaffected = (await s.snapshot(quiet)).liveOrders;
    expect(unaffected.length).toBeGreaterThan(0);
    // Deliberately adverse test quotes through real order intake: two paid
    // sides lose 1,600 and another 20 YES at 95 puts holdings at 3,500.
    for (const [outcome, price] of [
      ['YES', 90],
      ['NO', 90],
      ['YES', 95],
    ] as const) {
      await s.bid(id, outcome, 20, price);
      await s.take(id, outcome === 'YES' ? 'NO' : 'YES', 20);
    }
    const [window] = await db.select().from(schema.marketMakerLossWindows);
    const deadline = window!.aboveSince.getTime() + 3000;
    expect(await marketMakerProtectionCandidates(db, s.ids, new Date(deadline - 1))).toEqual([]);
    expect(await marketMakerProtectionCandidates(db, s.ids, new Date(deadline))).toEqual([id]);
    const wait = deadline - (await clockTimestamp(db)).getTime();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait + 10));
    const tick = createCheckTick({
      db,
      logger,
      checks: createCheckTickChecks({ publish: s.publish, enqueueMarketMaker: s.enqueue }),
      lease: { acquire: () => Promise.resolve(true), release: () => Promise.resolve() },
    });
    expect((await tick.runOnce()).checks.every((check) => check.outcome === 'ok')).toBe(true);
    expect(await s.protections()).toMatchObject([{ marketId: id, reason: 'cumulative_risk' }]);
    await s.bid(id, 'NO', 20, 50);
    await s.take(id, 'YES', 20);
    const operation = async () =>
      (await db.transaction((tx) => readMarketMakerMetrics(tx, id), {
        isolationLevel: 'repeatable read',
        accessMode: 'read only',
      }))!.operation!;
    const approval = async () => ({
      marketId: id,
      adminId,
      baseVersion: 1,
      baseControlGeneration: String((await readMarketMakerRuntime(db, id))!.controlGeneration),
      reason: '자산·신호와 체결 내역 검토',
    });
    const trial = { ...(await approval()), incidentKey: (await operation()).incidentKey! };
    await db.transaction((tx) => approveMarketMakerTrial(tx, trial));
    const quote = await s.bid(id, 'YES', 5, 45);
    await s.take(id, 'NO', 2);
    expect((await operation()).trial).toMatchObject({ filledQty: 2, liveQty: 3, remainingQty: 0 });
    await cancelTestOrder(db, { ownerId: s.bot, orderId: quote });
    await s.checkpoint();
    expect((await operation()).trial).toMatchObject({ filledQty: 2, liveQty: 0, remainingQty: 3 });
    expect(
      await placeTestOrder(db, {
        marketId: id,
        ownerId: s.bot,
        outcome: 'NO',
        qty: 6,
        limitPriceCoin: 44,
      }),
    ).toEqual({ kind: 'bot_risk_rejected', reason: 'loss_limit' });
    await s.bid(id, 'NO', 5, 44);
    const current = await s.snapshot(id);
    expect(sideSupply(current.book, current.liveOrders, CONTRACT_TERMS).noBids).toEqual({
      decreasing: 2,
      increasing: 3,
    });
    await s.take(id, 'YES', 10, 5);
    expect((await operation()).trial).toMatchObject({ filledQty: 5, liveQty: 0, remainingQty: 0 });
    await s.refresh(id);
    await s.take(id, 'NO', 3);
    const passed = await operation();
    expect(passed).toMatchObject({
      state: 'trial',
      trial: {
        filledQty: 5,
        remainingQty: 0,
        observation: { status: 'passed', totalQty: '10', netQty: '0', windowSeconds: 60 },
      },
    });
    const observation = passed.trial!.observation!;
    const end = Date.parse(observation.deadline!);
    expect(end - Date.parse(observation.startedAt!)).toBe(60_000);
    expect(await marketMakerTrialCandidates(db, [id], new Date(end))).toEqual([]);
    await s.refresh(id);
    expect((await s.snapshot(id)).liveOrders).toEqual([]);
    const expand = await approval();
    await db.transaction((tx) => expandMarketMakerTrial(tx, expand));
    await s.refresh(id);
    // At 4:30 the bias is below 80%. Drop the contrary fills exactly
    // at the rolling window boundary, then cross 80% in actual time.
    const first = await s.take(flow, 'YES', 4);
    await s.take(flow, 'NO', 15);
    await s.refresh(flow);
    await s.take(flow, 'NO', 15);
    expect(
      await marketMakerProtectionCandidates(db, [flow], new Date(first.getTime() + 59_999)),
    ).toEqual([]);
    expect(
      await marketMakerProtectionCandidates(db, [flow], new Date(first.getTime() + 60_000)),
    ).toEqual([flow]);
    await s.refresh(flow);
    await s.take(flow, 'NO', 6);
    expect(await s.protections()).toMatchObject([
      { marketId: id, reason: 'cumulative_risk' },
      { marketId: flow, reason: 'directional_flow' },
    ]);
    expect((await s.snapshot(quiet)).liveOrders).toEqual(unaffected);
    expect(await s.finish()).toEqual({
      maxReserved: 6423n,
      maxHeld: 3925n,
      maxMarketReserved: 3500n,
      maxMarketHeld: 3500n,
      requested: 135,
      filled: 130,
      protections: 2,
    });
  }, 30000);
});
