import { randomUUID } from 'node:crypto';
import { OPEN_RECHECK_VERSION } from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { allocateMarketMakerInitial } from './market-maker-allocation.js';
import { recallMarketMakerFunds } from './market-maker-recall.js';
import { findLedgerAccount, lockLedgerAccounts } from './ledger.js';
import { insertRuleVersion } from './market-rules-content.js';
import { settleMarketPositions } from './market-settlement.js';
import { transitionMarket } from './market-transitions.js';
import { mintTreasury } from './treasury.js';
import {
  readMarketMakerRuntime,
  recordMarketMakerOpenAttempt,
  readMarketMakerOpenAttempt,
  requestMarketMakerRefresh,
  recordMarketMakerRun,
} from './market-maker-runtime.js';
import {
  balances,
  ledgerAccounts,
  ledgerEntries,
  marketEvents,
  marketMakerAllocations,
  marketMakerRuntime,
  marketMakerRuns,
  markets,
  positions,
  profiles,
} from './schema/index.js';
import {
  createApprovalRequest,
  createMarket,
  createMarketPause,
  createMarketMakerAccount,
  createScheduledMarket,
  createUser,
  moveMarketToConfirmed,
  setReleaseSetting,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { ledgerSupply, mintTestPairs } from './test/ledger.js';
import { decideMarketMakerSettings } from './test/market-maker.js';
import { closeTestMarket, passMarketClose } from './test/orders.js';
import { clockTimestamp } from './tx-helpers.js';
import { waitForLockWaiter } from './test/wait.js';

describe.skipIf(!hasTestDb())('initial market maker allocation and runtime (#129)', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
    const { user } = await createUser(t.db, { role: 'admin' });
    await decideMarketMakerSettings(t.db, user.id);
  });

  async function treasury(amountCoin = 10_000n) {
    const adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    const approved = await createApprovalRequest(t.db, {
      kind: 'treasury_issue',
      targetType: 'treasury',
      targetId: 'treasury',
      requestedBy: adminId,
      payload: { amountCoin: String(amountCoin) },
      decision: { status: 'approved', by: adminId },
    });
    return t.db.transaction((tx) =>
      mintTreasury(tx, { approvalId: approved.id, requestId: randomUUID() }),
    );
  }
  async function prepared(amount = 10_000n) {
    const owner = await createMarketMakerAccount(t.db);
    const scheduled = await createScheduledMarket(t.db);
    await treasury(amount);
    return { ...scheduled, owner };
  }
  // Exercise the primitive without the open re-check or worker scheduling. The production opening
  // path performs these same transitions; omitting any one must fail at COMMIT.
  async function allocateAndOpen(marketId: string) {
    return t.db.transaction(async (tx) => {
      const result = await allocateMarketMakerInitial(tx, { marketId, liquidityVersion: 1 });
      if (result.outcome !== 'allocated') return result;
      const [market] = await tx.select().from(markets).where(eq(markets.id, marketId));
      const at = result.at;
      await transitionMarket(tx, {
        marketId,
        from: 'scheduled',
        to: 'open',
        type: 'opened',
        actorId: null,
        payload: {
          openAt: at.toISOString(),
          closeAt: market!.closeAt.toISOString(),
          source: 'job',
        },
        at,
        set: { openAt: at, ruleVersion: 1, openedLiquidityVersion: 1 },
      });
      await insertRuleVersion(tx, {
        marketId,
        version: 1,
        createdAt: at,
        createdBy: null,
        supplement: null,
      });
      return result;
    });
  }

  it('allocates exactly A once with the approved version, OPEN and no initial pairs', async () => {
    const { market, request } = await prepared();
    const before = await ledgerSupply(t.db);
    const result = await allocateAndOpen(market.id);
    expect(result.outcome).toBe('allocated');
    if (result.outcome !== 'allocated') throw new Error('expected allocation');
    expect(result.allocation).toMatchObject({
      marketId: market.id,
      amountCoin: 10_000n,
      liquidityVersion: 1,
      approvalId: request.id,
      approvedEventId: market.statusEventId,
    });
    expect(await ledgerSupply(t.db)).toEqual(before);
    expect(await t.db.select().from(positions)).toEqual([]);
    const funds = await findLedgerAccount(t.db, {
      kind: 'market_maker_funds',
      marketId: market.id,
    });
    expect(
      (await t.db.select().from(balances).where(eq(balances.accountId, funds!.id)))[0],
    ).toMatchObject({ availableCoin: 10_000n, lockedCoin: 0n, ledgerCoin: 10_000n });
    expect(await readMarketMakerRuntime(t.db, market.id)).toMatchObject({
      desiredEnabled: true,
      generation: 1n,
      completedGeneration: 0n,
      state: 'waiting',
      lastConfigVersion: 1,
      createdAt: result.at,
      updatedAt: result.at,
      lastAttemptAt: null,
    });
    expect(await allocateAndOpen(market.id)).toEqual({ ...result, outcome: 'duplicate' });
    expect(await t.db.select().from(marketMakerAllocations)).toHaveLength(1);
    expect(await t.db.select().from(ledgerEntries)).toHaveLength(2);
  });

  it('does not invalidate the historical approved review when its admins later lose roles', async () => {
    const { market, request } = await prepared();
    await t.db
      .update(profiles)
      .set({ role: 'user' })
      .where(eq(profiles.userId, request.requestedBy));
    await t.db
      .update(profiles)
      .set({ role: 'user' })
      .where(eq(profiles.userId, request.decidedBy!));
    expect((await allocateAndOpen(market.id)).outcome).toBe('allocated');
  });

  it('funds a market one admin created, edited, submitted and approved alone (ADR-0219)', async () => {
    // The market review is one admin's: the app check and the INSERT trigger
    // take an approval decided by its own requester.
    await createMarketMakerAccount(t.db);
    const admin = (await createUser(t.db, { role: 'admin' })).user.id;
    const { market, request } = await createScheduledMarket(t.db, {
      createdBy: admin,
      editedBy: [admin],
      submittedBy: admin,
      approvedBy: admin,
    });
    expect(request).toMatchObject({ requestedBy: admin, decidedBy: admin, status: 'approved' });
    await treasury();
    const result = await allocateAndOpen(market.id);
    expect(result).toMatchObject({ outcome: 'allocated', allocation: { approvalId: request.id } });
    expect((await t.db.select().from(markets).where(eq(markets.id, market.id)))[0]?.status).toBe(
      'open',
    );
  });

  it('allocates nothing to a 개장 예정 market whose status event is no approval', async () => {
    const { market } = await prepared();
    const before = await ledgerSupply(t.db);
    const [event] = await t.db
      .insert(marketEvents)
      .values({
        marketId: market.id,
        type: 'submitted',
        fromStatus: 'draft',
        toStatus: 'review',
        payload: {},
      })
      .returning({ id: marketEvents.id });
    for (const statusEventId of [event!.id, null]) {
      await t.db.update(markets).set({ statusEventId }).where(eq(markets.id, market.id));
      expect(await allocateAndOpen(market.id)).toMatchObject({
        outcome: 'unavailable',
        reason: 'approval_missing',
      });
    }
    expect(await t.db.select().from(marketMakerAllocations)).toEqual([]);
    expect(
      await findLedgerAccount(t.db, { kind: 'market_maker_funds', marketId: market.id }),
    ).toBeNull();
    expect(await ledgerSupply(t.db)).toEqual(before);
  });

  it('insufficient treasury leaves accounts, money, allocation and runtime untouched', async () => {
    const { market } = await prepared(9_999n);
    const entries = await t.db.select().from(ledgerEntries);
    const money = await t.db.select().from(balances);
    expect(await allocateAndOpen(market.id)).toEqual({
      outcome: 'unavailable',
      reason: 'treasury_insufficient',
      requiredCoin: 10_000n,
      availableCoin: 9_999n,
    });
    expect(
      await findLedgerAccount(t.db, { kind: 'market_maker_funds', marketId: market.id }),
    ).toBeNull();
    expect(await t.db.select().from(ledgerEntries)).toEqual(entries);
    expect(await t.db.select().from(balances)).toEqual(money);
    expect(await readMarketMakerRuntime(t.db, market.id)).toBeNull();
    await treasury(1n);
    expect((await allocateAndOpen(market.id)).outcome).toBe('allocated');
  });

  it('serializes two markets competing for one budget without negative treasury or empty loser funds', async () => {
    const { market: first } = await prepared();
    const { market: second } = await createScheduledMarket(t.db);
    const results = await Promise.all([allocateAndOpen(first.id), allocateAndOpen(second.id)]);
    expect(results.map((result) => result.outcome).sort()).toEqual(['allocated', 'unavailable']);
    const loser = results[0].outcome === 'unavailable' ? first : second;
    expect(results.find((result) => result.outcome === 'unavailable')).toMatchObject({
      reason: 'treasury_insufficient',
      availableCoin: 0n,
    });
    expect(
      await findLedgerAccount(t.db, { kind: 'market_maker_funds', marketId: loser.id }),
    ).toBeNull();
    expect(await t.db.select().from(marketMakerAllocations)).toHaveLength(1);
    expect(await t.db.select().from(marketMakerRuntime)).toHaveLength(1);
    expect(await ledgerSupply(t.db)).toEqual({
      mintedCoin: 10_000n,
      burnedCoin: 0n,
      heldCoin: 10_000n,
      carriedCoin: 10_000n,
    });
  });

  describe('global funding limits (#413)', () => {
    const count = 'market_maker.max_funded_markets';
    const amount = 'market_maker.max_allocated_coin';
    const limit = (
      adminId: string,
      key: typeof count | typeof amount,
      value: number | null,
      status: 'proposal' | 'test' | 'approved' = 'test',
    ) =>
      setReleaseSetting(t.db, {
        adminId,
        key,
        value,
        status: value === null ? 'undecided' : status,
      });

    async function state() {
      return {
        accounts: await t.db.select().from(ledgerAccounts).orderBy(ledgerAccounts.id),
        balances: await t.db.select().from(balances).orderBy(balances.accountId),
        entries: await t.db.select().from(ledgerEntries).orderBy(ledgerEntries.id),
        allocations: await t.db
          .select()
          .from(marketMakerAllocations)
          .orderBy(marketMakerAllocations.marketId),
        runtime: await t.db.select().from(marketMakerRuntime).orderBy(marketMakerRuntime.marketId),
        markets: await t.db.select().from(markets).orderBy(markets.id),
      };
    }

    async function blocked(
      marketId: string,
      reason: 'market_count_limit' | 'allocation_limit' | 'risk_settings_missing',
    ) {
      const before = await state();
      expect(await allocateAndOpen(marketId)).toMatchObject({ outcome: 'unavailable', reason });
      expect(await state()).toEqual(before);
    }

    it('applies each limit independently, checks count first and leaves duplicates replayable', async () => {
      const { market: first, request } = await prepared(30_000n);
      const { market: second } = await createScheduledMarket(t.db);
      const { market: third } = await createScheduledMarket(t.db);
      const admin = request.requestedBy;
      const original = await allocateAndOpen(first.id);
      expect(original.outcome).toBe('allocated');
      await limit(admin, count, 1, 'proposal');
      await limit(admin, amount, 19_999);
      await blocked(second.id, 'market_count_limit');
      const before = await state();
      expect(await allocateAndOpen(first.id)).toEqual({ ...original, outcome: 'duplicate' });
      expect(await state()).toEqual(before);

      await limit(admin, count, 2, 'approved');
      await blocked(second.id, 'allocation_limit');
      await limit(admin, amount, 20_000, 'approved');
      expect((await allocateAndOpen(second.id)).outcome).toBe('allocated');
      await limit(admin, amount, 120_000);
      await blocked(third.id, 'market_count_limit');
      await limit(admin, count, 3);
      expect((await allocateAndOpen(third.id)).outcome).toBe('allocated');
    });

    it('funds nothing while either limit is undecided', async () => {
      const { market, request } = await prepared();
      for (const [key, value] of [
        [count, 1],
        [amount, 10_000],
      ] as const) {
        await limit(request.requestedBy, key, null);
        await blocked(market.id, 'risk_settings_missing');
        await limit(request.requestedBy, key, value, 'proposal');
      }
      expect((await allocateAndOpen(market.id)).outcome).toBe('allocated');
    });

    it('counts a paused and then cancelled market until the completed recall frees both limits', async () => {
      const { market, request } = await prepared(20_000n);
      const { market: next } = await createScheduledMarket(t.db);
      await limit(request.requestedBy, count, 1);
      await limit(request.requestedBy, amount, 10_000, 'proposal');
      expect((await allocateAndOpen(market.id)).outcome).toBe('allocated');
      await createMarketPause(t.db, { marketId: market.id });
      await blocked(next.id, 'market_count_limit');
      await passMarketClose(t.db, market.id);
      await closeTestMarket(t.db, market.id);
      await blocked(next.id, 'market_count_limit');
      await limit(request.requestedBy, count, 3);
      await blocked(next.id, 'allocation_limit');
      await limit(request.requestedBy, count, 1);
      expect(
        await t.db.transaction((tx) => recallMarketMakerFunds(tx, { marketId: market.id })),
      ).toMatchObject({
        outcome: 'recalled',
        recall: { terminalStatus: 'cancelled', amountCoin: 10_000n },
      });
      expect((await allocateAndOpen(next.id)).outcome).toBe('allocated');
    });

    it('counts the original capital of a settled market even at zero balance, until its zero recall', async () => {
      const { market, owner, request } = await prepared(20_000n);
      const { market: next } = await createScheduledMarket(t.db);
      expect((await allocateAndOpen(market.id)).outcome).toBe('allocated');
      const person = (await createUser(t.db, { balanceCoin: 10_000n })).user.id;
      await mintTestPairs(t.db, {
        marketId: market.id,
        yesHolderId: owner,
        noHolderId: person,
        qty: 200,
        yesPriceCoin: 50,
      });
      // Complete the real payout and retire the losing bot position.
      await moveMarketToConfirmed(t.db, market.id, { result: 'NO' });
      await t.db.transaction(async (tx) => {
        await settleMarketPositions(tx, market.id);
        const at = await clockTimestamp(tx);
        await transitionMarket(tx, {
          marketId: market.id,
          from: 'settling',
          to: 'settled',
          type: 'finalized',
          actorId: null,
          at,
          set: { settledAt: at },
        });
      });
      await limit(request.requestedBy, amount, 19_999);
      await blocked(next.id, 'allocation_limit');
      await limit(request.requestedBy, count, 1);
      await blocked(next.id, 'market_count_limit');
      expect(
        await t.db.transaction((tx) => recallMarketMakerFunds(tx, { marketId: market.id })),
      ).toMatchObject({
        outcome: 'recalled',
        recall: { terminalStatus: 'settled', amountCoin: 0n, ledgerEntryId: null },
      });
      expect((await allocateAndOpen(next.id)).outcome).toBe('allocated');
    });

    it('honours a limit decision committed while funding waits for the treasury', async () => {
      const { market, request } = await prepared(20_000n);
      let pending!: ReturnType<typeof allocateAndOpen>;
      await t.db.transaction(async (tx) => {
        await lockLedgerAccounts(tx, [{ kind: 'treasury' }]);
        pending = allocateAndOpen(market.id);
        await waitForLockWaiter(t.db.$client, 'opening waits for treasury before reading limits');
        await limit(request.requestedBy, amount, 9_999, 'approved');
      });
      expect(await pending).toMatchObject({ outcome: 'unavailable', reason: 'allocation_limit' });
      expect(await t.db.select().from(marketMakerAllocations)).toEqual([]);
      expect(await readMarketMakerRuntime(t.db, market.id)).toBeNull();
    });

    it.each([
      [count, 1, 'market_count_limit'],
      [amount, 19_999, 'allocation_limit'],
    ] as const)(
      'serializes different markets competing for %s with ample treasury',
      async (key, value, reason) => {
        const { market: first, request } = await prepared(30_000n);
        const { market: second } = await createScheduledMarket(t.db);
        await limit(request.requestedBy, key, value);
        // Force both transactions to reach the contended lock before either can allocate.
        let contenders!: Promise<Awaited<ReturnType<typeof allocateAndOpen>>[]>;
        await t.db.transaction(async (tx) => {
          await lockLedgerAccounts(tx, [{ kind: 'treasury' }]);
          contenders = Promise.all([allocateAndOpen(first.id), allocateAndOpen(second.id)]);
          await waitForLockWaiter(t.db.$client, 'both openings reach their locks', 2);
        });
        const results = await contenders;
        expect(results.map((result) => result.outcome).sort()).toEqual([
          'allocated',
          'unavailable',
        ]);
        const loser = results[0]!.outcome === 'unavailable' ? first : second;
        expect(results.find((result) => result.outcome === 'unavailable')).toMatchObject({
          reason,
        });
        expect(
          await findLedgerAccount(t.db, { kind: 'market_maker_funds', marketId: loser.id }),
        ).toBeNull();
        expect(await readMarketMakerRuntime(t.db, loser.id)).toBeNull();
        expect(await t.db.select().from(marketMakerAllocations)).toHaveLength(1);
        expect(await t.db.select().from(ledgerEntries)).toHaveLength(2);
      },
    );
  });

  it('absent treasury and wrong configuration never create empty system accounts', async () => {
    await createMarketMakerAccount(t.db);
    const { market } = await createScheduledMarket(t.db);
    expect(await allocateAndOpen(market.id)).toMatchObject({ reason: 'treasury_missing' });
    expect(await findLedgerAccount(t.db, { kind: 'treasury' })).toBeNull();
    expect(
      await t.db.transaction((tx) =>
        allocateMarketMakerInitial(tx, { marketId: market.id, liquidityVersion: 2 }),
      ),
    ).toMatchObject({ reason: 'approval_missing' });
    expect(
      await findLedgerAccount(t.db, { kind: 'market_maker_funds', marketId: market.id }),
    ).toBeNull();
  });

  it('rolls back funding if the required opening is missing at commit', async () => {
    const { market } = await prepared();
    const before = await ledgerSupply(t.db);
    await expect(
      t.db.transaction((tx) =>
        allocateMarketMakerInitial(tx, { marketId: market.id, liquidityVersion: 1 }),
      ),
    ).rejects.toThrow();
    expect(await ledgerSupply(t.db)).toEqual(before);
    expect(await t.db.select().from(marketMakerAllocations)).toEqual([]);
    expect(await readMarketMakerRuntime(t.db, market.id)).toBeNull();
    expect(
      await findLedgerAccount(t.db, { kind: 'market_maker_funds', marketId: market.id }),
    ).toBeNull();
  });

  it('rechecks the close clock after waiting for the treasury lock', async () => {
    const { market } = await prepared();
    const closing = new Date(Date.now() + 500);
    await t.db.update(markets).set({ closeAt: closing }).where(eq(markets.id, market.id));
    let release!: () => void;
    let locked!: () => void;
    const acquired = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const unblock = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holder = t.db.transaction(async (tx) => {
      await lockLedgerAccounts(tx, [{ kind: 'treasury' }]);
      locked();
      await unblock;
    });
    await acquired;
    const pending = allocateAndOpen(market.id);
    try {
      await waitForLockWaiter(t.db.$client, 'allocation waits on the treasury balance');
      // The DB owns the clock; this wait only crosses the fixture's close boundary.
      await t.db.execute(
        sql`SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM ${closing}::timestamptz-clock_timestamp()))+0.05)`,
      );
    } finally {
      release();
    }
    await holder;
    expect(await pending).toMatchObject({ outcome: 'unavailable', reason: 'close_passed' });
    expect(await t.db.select().from(marketMakerAllocations)).toEqual([]);
    expect(
      await findLedgerAccount(t.db, { kind: 'market_maker_funds', marketId: market.id }),
    ).toBeNull();
  });

  it('rechecks the 사건 기한 after waiting for the treasury lock (#406, ADR-0228)', async () => {
    const { market } = await prepared();
    const deadline = new Date(Date.now() + 500);
    await t.db.update(markets).set({ eventDeadline: deadline }).where(eq(markets.id, market.id));
    let release!: () => void;
    let locked!: () => void;
    const acquired = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const unblock = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holder = t.db.transaction(async (tx) => {
      await lockLedgerAccounts(tx, [{ kind: 'treasury' }]);
      locked();
      await unblock;
    });
    await acquired;
    const pending = allocateAndOpen(market.id);
    try {
      await waitForLockWaiter(t.db.$client, 'allocation waits on the treasury balance');
      // The DB owns the clock; this wait only crosses the fixture's 사건 기한, the close ahead.
      await t.db.execute(
        sql`SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM ${deadline}::timestamptz-clock_timestamp()))+0.05)`,
      );
    } finally {
      release();
    }
    await holder;
    expect(await pending).toMatchObject({ outcome: 'unavailable', reason: 'known_result_by_date' });
    expect(await t.db.select().from(marketMakerAllocations)).toEqual([]);
    const [row] = await t.db.select().from(markets).where(eq(markets.id, market.id));
    expect(row!.status).toBe('scheduled');
  });

  it('only ready completes its captured generation, retaining newer work and stale failure evidence', async () => {
    const { market } = await prepared();
    await allocateAndOpen(market.id);
    const second = await t.db.transaction((tx) => requestMarketMakerRefresh(tx, market.id));
    expect(second!.generation).toBe(2n);
    const run = (generation: bigint, outcome: 'ready' | 'waiting' | 'error') =>
      t.db.transaction(async (tx) =>
        recordMarketMakerRun(tx, {
          marketId: market.id,
          generation,
          outcome,
          startedAt: await clockTimestamp(tx),
          configVersion: 1,
          ...(outcome === 'error' ? { error: 'execution failure', reason: 'runtime_error' } : {}),
        }),
      );
    expect((await run(1n, 'waiting'))!.runtime.completedGeneration).toBe(0n);
    expect((await run(1n, 'error'))!.runtime).toMatchObject({
      desiredEnabled: true,
      completedGeneration: 0n,
      generation: 2n,
      consecutiveFailures: 1,
      state: 'error',
      lastError: 'execution failure',
    });
    expect((await run(1n, 'ready'))!.runtime).toMatchObject({
      generation: 2n,
      completedGeneration: 1n,
      consecutiveFailures: 0,
      lastError: null,
    });
    const successful = (await run(2n, 'ready'))!.runtime;
    expect(await run(1n, 'error')).toMatchObject({ stale: true, runtime: successful });
    expect(await t.db.select().from(marketMakerRuns)).toHaveLength(5);
    expect(await ledgerSupply(t.db)).toEqual({
      mintedCoin: 10_000n,
      burnedCoin: 0n,
      heldCoin: 10_000n,
      carriedCoin: 10_000n,
    });
    await expect(t.db.update(marketMakerRuntime).set({ desiredEnabled: false })).rejects.toThrow();
    await expect(t.db.delete(marketMakerRuns)).rejects.toThrow();
  });

  it('records an opening wait without creating a runtime', async () => {
    const { id: marketId } = await createMarket(t.db);
    const wait = await t.db.transaction((tx) =>
      recordMarketMakerOpenAttempt(tx, {
        marketId,
        reason: 'risk_settings_missing',
        holdReasons: ['risk_settings_missing'],
        recheckVersion: OPEN_RECHECK_VERSION,
        requiredCoin: null,
        availableCoin: null,
        liquidityVersion: null,
      }),
    );
    expect(await readMarketMakerOpenAttempt(t.db, marketId)).toEqual(wait);
    expect(await t.db.transaction((tx) => requestMarketMakerRefresh(tx, marketId))).toBeNull();
    expect(await readMarketMakerRuntime(t.db, marketId)).toBeNull();
    expect(await t.db.select().from(ledgerEntries)).toEqual([]);
  });
});
