import { randomUUID } from 'node:crypto';
import {
  MARKET_MAKER_PROTECTION_SETTINGS as signal,
  MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS as observation,
} from '@buddha/shared';
import { desc, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readMarketMakerConfig } from './market-liquidity.js';
import { readMarketMakerMetrics } from './market-maker-metrics.js';
import { readMarketMakerRiskSnapshot } from './market-maker-risk.js';
import { approveMarketMakerTrial, expandMarketMakerTrial } from './market-maker-trial.js';
import {
  marketMakerTrialCandidates,
  checkMarketMakerTrial,
  pinTrialCriteria,
} from './market-maker-trial-observation.js';
import { readPublicBookSnapshot } from './order-book.js';
import { readPublicBestAsks } from './public-best-asks.js';
import { placeOrder } from './orders.js';
import {
  marketMakerLossWindows as lossWindows,
  marketMakerProtectionEvents as events,
  marketMakerTrialObservations as windows,
} from './schema/index.js';
import {
  createMarketPause,
  createOpenedMarket,
  createUser,
  resumeMarket,
  setReleaseSetting,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import {
  applyTestControl,
  enterTestProtection,
  type TestControlChange,
} from './test/market-maker.js';
import { checkOrderInvariants, openOrderIntake, placeTestOrder, tradeOnce } from './test/orders.js';
import { waitForLockWaiter } from './test/wait.js';
import { clockTimestamp, lockMarket } from './tx-helpers.js';

describe.skipIf(!hasTestDb())(
  'trial observation starts when the first quote is posted (#421)',
  () => {
    let t: TestDb;
    let adminId: string, member: string, marketId: string, bot: string;
    beforeAll(async () => {
      t = await connectTestDb();
    });
    afterAll(async () => {
      await t?.close();
    });
    const set = (key: string, value: number | null) =>
      setReleaseSetting(t.db, {
        adminId,
        key,
        value,
        status: value === null ? 'undecided' : 'test',
      });
    const metrics = () =>
      t.db.transaction((tx) => readMarketMakerMetrics(tx, marketId), {
        isolationLevel: 'repeatable read',
        accessMode: 'read only',
      });
    const trial = async () => (await metrics())?.operation.trial;
    const trade = (outcome: 'YES' | 'NO', qty: number) =>
      tradeOnce(t.db, marketId, {
        yesOwner: outcome === 'YES' ? bot : member,
        noOwner: outcome === 'NO' ? bot : member,
        qty,
      });
    const expand = () =>
      t.db.transaction((tx) =>
        expandMarketMakerTrial(tx, {
          marketId,
          adminId,
          baseVersion: 1,
          baseControlGeneration: '2',
          reason: '체결 수량과 양쪽 균형 확인',
        }),
      );
    beforeEach(async () => {
      await t.reset();
      adminId = (await createUser(t.db, { role: 'admin' })).user.id;
      member = (await createUser(t.db, { balanceCoin: 100000n })).user.id;
      await openOrderIntake(t.db, { adminId });
      await set(observation.windowSeconds.key, 60);
      await set(observation.minQty.key, 10);
      await set(observation.biasBp.key, 4000);
      marketId = (await createOpenedMarket(t.db)).market.id;
      const risk = await readMarketMakerRiskSnapshot(t.db, marketId);
      if (risk.kind !== 'ready') throw new Error(risk.reason);
      bot = risk.ownerId;
    });
    async function approve() {
      await enterTestProtection(t.db, marketId);
      const incidentKey = (await metrics())!.operation.incidentKey!;
      await t.db.transaction((tx) =>
        approveMarketMakerTrial(tx, {
          marketId,
          adminId,
          baseVersion: 1,
          baseControlGeneration: '1',
          incidentKey,
          reason: '확인 완료',
        }),
      );
    }
    const quote = () =>
      placeTestOrder(t.db, { marketId, ownerId: bot, qty: 2, limitPriceCoin: 40 });
    it('counts risk-reducing fills, freezes the first quote criteria, and passes at exactly 7:3 without expanding', async () => {
      await trade('NO', 7);
      await approve();
      expect((await trial())?.observation).toMatchObject({
        status: 'waiting',
        startedAt: null,
        deadline: null,
        totalQty: '0',
      });
      const yes = await trade('YES', 7);
      expect((await trial())?.observation).toMatchObject({
        status: 'observing',
        startedAt: yes.yes.createdAt.toISOString(),
        netQty: '7',
        totalQty: '7',
      });
      await set(observation.minQty.key, 1);
      await set(observation.biasBp.key, 0);
      await set(observation.windowSeconds.key, 1);
      await trade('NO', 2);
      await expect(expand()).rejects.toMatchObject({ code: 'state' });
      await trade('NO', 1);
      const passed = await trial();
      expect(passed).toMatchObject({
        filledQty: 3,
        remainingQty: 2,
        observation: {
          status: 'passed',
          totalQty: '10',
          netQty: '4',
          minQty: 10,
          biasBp: 4000,
          windowSeconds: 60,
        },
      });
      await trade('YES', 2);
      expect((await trial())?.observation).toEqual(passed!.observation);
      expect(
        await marketMakerTrialCandidates(
          t.db,
          [marketId],
          new Date(Date.parse(passed!.observation!.deadline!) + 1),
        ),
      ).toEqual([]);
      const risk = await readMarketMakerRiskSnapshot(t.db, marketId);
      expect(risk).toMatchObject({ kind: 'ready', trialRemainingQty: 2 });
      await expand();
      const after = await readMarketMakerRiskSnapshot(t.db, marketId);
      if (risk.kind !== 'ready' || after.kind !== 'ready')
        throw new Error('expected healthy ledgers');
      expect(after.book).toEqual(risk.book);
      expect(after.limits).toEqual(risk.limits);
      expect(after.trialRemainingQty).toBeUndefined();
      expect((await metrics())?.operation).toEqual({
        state: null,
        fault: null,
        trialRequired: false,
        trialCapLocked: false,
        incidentKey: null,
        protection: null,
        trial: null,
      });
      expect(await checkOrderInvariants(t.db)).toEqual([]);
    });
    it('lets a member fill a reducing quote after a recovered ledger failure, although the trial never quoted', async () => {
      await trade('NO', 7);
      await approve();
      await createMarketPause(t.db, { marketId, reason: 'ledger_failure' });
      await resumeMarket(t.db, marketId);
      expect((await metrics())?.operation).toMatchObject({ trialRequired: true });
      expect(await readMarketMakerRiskSnapshot(t.db, marketId)).toMatchObject({
        kind: 'ready',
        decreaseOnly: true,
      });

      const { fills } = await trade('YES', 2);

      expect(fills).toMatchObject([{ qty: 2 }]);
      expect(await t.db.select().from(windows)).toEqual([]);
      expect(await checkOrderInvariants(t.db)).toEqual([]);
    });
    it('does not start on approval, rejected orders or human fills, and uses a strict deadline even before a tick', async () => {
      await set(observation.windowSeconds.key, 2);
      await approve();
      expect((await placeTestOrder(t.db, { marketId, ownerId: bot, qty: 6 })).kind).toBe(
        'bot_risk_rejected',
      );
      await tradeOnce(t.db, marketId);
      expect((await trial())?.observation?.status).toBe('waiting');
      const res = await quote();
      if (res.kind !== 'placed') throw new Error('missing quote');
      const deadline = new Date(res.order.createdAt.getTime() + 2000);
      expect((await trial())?.observation).toMatchObject({
        startedAt: res.order.createdAt.toISOString(),
        deadline: deadline.toISOString(),
      });
      const early = new Date(deadline.getTime() - 1);
      expect(await marketMakerTrialCandidates(t.db, [marketId], early)).toEqual([]);
      expect(await marketMakerTrialCandidates(t.db, [marketId], deadline)).toEqual([marketId]);
      expect((await readPublicBookSnapshot(t.db, marketId, early)).book).toHaveLength(1);
      expect((await readPublicBookSnapshot(t.db, marketId, deadline)).book).toEqual([]);
      expect((await readPublicBestAsks(t.db, [marketId], early)).get(marketId)).toEqual({
        yes: null,
        no: 60,
      });
      expect((await readPublicBestAsks(t.db, [marketId], deadline)).get(marketId)).toEqual({
        yes: null,
        no: null,
      });
      const wait = deadline.getTime() - (await clockTimestamp(t.db)).getTime();
      if (wait >= 0) await new Promise((resolve) => setTimeout(resolve, wait + 10));
      expect((await trial())?.observation?.status).toBe('expired');
      const offset = await placeTestOrder(t.db, {
        marketId,
        ownerId: member,
        outcome: 'NO',
        timeInForce: 'ioc',
        limitPriceCoin: 60,
        qty: 2,
      });
      expect(offset).toMatchObject({
        kind: 'placed',
        fills: [],
        cancelledBotOrderIds: [res.order.id],
      });
      expect((await metrics())?.operation).toMatchObject({
        state: 'protected',
        trialRequired: true,
      });
      expect(await checkMarketMakerTrial(t.db, marketId)).toBeNull();
    });
    const control = (change: TestControlChange) =>
      applyTestControl(t.db, { marketId, adminId, change, reason: '시험 공급 중 운영 변경' });
    it('uses the active settings version even before a worker refreshes the runtime', async () => {
      await set(observation.windowSeconds.key, 1);
      await approve();
      const placed = await quote();
      if (placed.kind !== 'placed') throw new Error('missing quote');
      const { b, supplyIncreaseCap, supplyDecreaseCap, trialCap } = (await readMarketMakerConfig(
        t.db,
        marketId,
      ))!;
      await control({
        action: 'settings',
        settings: {
          b,
          maxLossCoin: '4000',
          quantity: 4,
          safetyTicks: 2,
          supplyIncreaseCap,
          supplyDecreaseCap,
          trialCap,
        },
      });
      const wait = placed.order.createdAt.getTime() + 1000 - (await clockTimestamp(t.db)).getTime();
      if (wait >= 0) await new Promise((resolve) => setTimeout(resolve, wait + 10));
      expect(await checkMarketMakerTrial(t.db, marketId)).not.toBeNull();
      expect((await metrics())?.operation?.state).toBe('protected');
    });
    it('leaves expired trials out of the tick while manually stopped', async () => {
      await approve();
      await quote();
      const due = new Date((await clockTimestamp(t.db)).getTime() + 61000);
      expect(await marketMakerTrialCandidates(t.db, [marketId], due)).toEqual([marketId]);
      await control({ action: 'stop' });
      expect(await marketMakerTrialCandidates(t.db, [marketId], due)).toEqual([]);
    });
    it('holds the first decision lock for every criterion through intake, even if undecided', async () => {
      await set(observation.biasBp.key, null);
      await t.db.transaction(async (tx) => {
        expect(await pinTrialCriteria(tx)).toBeNull();
        for (const { key } of Object.values(observation)) {
          const result = await t.db.execute(
            sql`SELECT pg_try_advisory_xact_lock(hashtext(${`release_setting:${key}`}::text)) AS free`,
          );
          expect(result.rows[0]).toEqual({ free: false });
        }
      });
    });
    it('does not lock observation settings for a passed but capped trial', async () => {
      await set(observation.minQty.key, 2);
      await approve();
      await trade('YES', 1);
      await trade('NO', 1);
      const frozen = (await trial())?.observation;
      expect(frozen?.status).toBe('passed');
      await t.db.transaction(async (tx) => {
        expect(
          await placeOrder(tx, {
            marketId,
            ownerId: bot,
            requestId: randomUUID(),
            outcome: 'YES',
            side: 'buy',
            timeInForce: 'gtc',
            limitPriceCoin: 40,
            qty: 2,
            budgetCoin: null,
          }),
        ).toMatchObject({ kind: 'placed', order: { status: 'open' } });
        for (const { key } of Object.values(observation)) {
          const result = await t.db.execute(
            sql`SELECT pg_try_advisory_xact_lock(hashtext(${`release_setting:${key}`}::text)) AS free`,
          );
          expect(result.rows[0]).toEqual({ free: true });
        }
      });
      expect((await trial())?.observation).toEqual(frozen);
      expect(await readMarketMakerRiskSnapshot(t.db, marketId)).toMatchObject({
        trialRemainingQty: 4,
        trialPassed: true,
      });
    });

    it.each([
      { when: 'already biased on entry', minimum: 2, bias: 10000 },
      { when: 'biased only after the reducing fill', minimum: 3, bias: 3000 },
    ])('prioritizes directional flow over expiry when $when', async ({ minimum, bias }) => {
      await trade('YES', 2);
      await set(observation.windowSeconds.key, 1);
      await approve();
      const bid = await placeTestOrder(t.db, {
        marketId,
        ownerId: bot,
        outcome: 'NO',
        limitPriceCoin: 40,
        qty: 1,
      });
      if (bid.kind !== 'placed') throw new Error('missing trial order');
      await set(signal.windowSeconds.key, 60);
      await set(signal.minQty.key, minimum);
      await set(signal.biasBp.key, bias);
      await t.db.execute(
        sql`SELECT pg_sleep_until(${new Date(bid.order.createdAt.getTime() + 1000).toISOString()}::timestamptz)`,
      );
      expect(
        await placeTestOrder(t.db, {
          marketId,
          ownerId: member,
          outcome: 'YES',
          qty: 1,
          limitPriceCoin: 60,
        }),
      ).toMatchObject({ kind: 'placed', fills: [{ qty: 1 }] });
      expect(await t.db.select().from(events).orderBy(desc(events.id)).limit(1)).toMatchObject([
        { state: 'protected', reason: 'directional_flow' },
      ]);
      expect(await t.db.select().from(windows)).toMatchObject([{ totalQty: 0n, passedAt: null }]);
      expect(await checkOrderInvariants(t.db)).toEqual([]);
    });

    it('rechecks directional flow on a timed-out trial even when the protection tick was skipped', async () => {
      await set(observation.windowSeconds.key, 1);
      await approve();
      await trade('YES', 2);
      await set(signal.windowSeconds.key, 60);
      await set(signal.minQty.key, 2);
      await set(signal.biasBp.key, 10_000);
      await t.db.execute(sql`SELECT pg_sleep_until(deadline) FROM market_maker_trial_observations`);
      expect(await checkMarketMakerTrial(t.db, marketId)).not.toBeNull();
      expect(await t.db.select().from(events).orderBy(desc(events.id)).limit(1)).toMatchObject([
        { state: 'protected', reason: 'directional_flow' },
      ]);
      expect(await checkMarketMakerTrial(t.db, marketId)).toBeNull();
    });

    it('gives a loss signal maturing behind the market lock priority over an expired trial', async () => {
      await set(observation.windowSeconds.key, 1);
      await approve();
      await set(signal.lossCoin.key, 25);
      await set(signal.holdSeconds.key, 60);
      await trade('YES', 5);
      // Both signals hold. Cumulative risk takes precedence over flow.
      await set(signal.windowSeconds.key, 60);
      await set(signal.minQty.key, 5);
      await set(signal.biasBp.key, 10_000);
      await t.db.execute(sql`SELECT pg_sleep_until(deadline) FROM market_maker_trial_observations`);
      expect(await t.db.select().from(lossWindows)).toHaveLength(1);
      expect(
        await marketMakerTrialCandidates(t.db, [marketId], await clockTimestamp(t.db)),
      ).toEqual([marketId]);
      const { pending } = await t.db.transaction(async (tx) => {
        await lockMarket(tx, marketId);
        const pending = checkMarketMakerTrial(t.db, marketId);
        await waitForLockWaiter(t.db.$client, 'trial tick waiting for the market');
        await tx
          .update(lossWindows)
          .set({ aboveSince: sql`clock_timestamp()-interval '59.990 seconds'` });
        await tx.execute(
          sql`SELECT pg_sleep_until(${lossWindows.aboveSince}+interval '60 seconds') FROM ${lossWindows}`,
        );
        return { pending };
      });
      expect(await pending).not.toBeNull();
      expect(await t.db.select().from(events).orderBy(desc(events.id)).limit(1)).toMatchObject([
        { state: 'protected', reason: 'cumulative_risk' },
      ]);
      expect(await t.db.select().from(lossWindows)).toEqual([]);
      expect(await checkOrderInvariants(t.db)).toEqual([]);
    });

    it('posts no trial quote while one criterion is undecided', async () => {
      await approve();
      await set(observation.biasBp.key, null);
      expect(await quote()).toEqual({ kind: 'bot_risk_rejected', reason: 'unavailable' });
      expect(await t.db.select().from(windows)).toEqual([]);
      await set(observation.biasBp.key, 4000);
      await trade('NO', 5);
      expect((await trial())?.observation).toMatchObject({
        status: 'observing',
        totalQty: '5',
        netQty: '-5',
      });
      await expect(expand()).rejects.toMatchObject({ code: 'state' });
    });
    it('returns a trial that ran out of supply and time to protection with what it saw', async () => {
      await set(observation.windowSeconds.key, 1);
      await set(observation.minQty.key, 11);
      await approve();
      await trade('YES', 5);
      await trade('NO', 5);
      expect(await trial()).toMatchObject({ filledQty: 5, remainingQty: 0 });
      await t.db.execute(sql`SELECT pg_sleep_until(deadline) FROM market_maker_trial_observations`);
      expect(await checkMarketMakerTrial(t.db, marketId)).not.toBeNull();
      expect((await metrics())?.operation).toMatchObject({
        state: 'protected',
        trialRequired: true,
        protection: {
          reason: 'trial_timeout',
          signal: {
            kind: 'trial',
            windowSeconds: 1,
            totalQty: '10',
            netQty: '0',
            biasBp: 0,
            minQty: 11,
            limitBp: 4000,
            capQty: 5,
          },
        },
      });
    });
    it('records the triggering fill before a new protection signal supersedes the trial', async () => {
      await approve();
      await set(signal.windowSeconds.key, 60);
      await set(signal.minQty.key, 3);
      await set(signal.biasBp.key, 8000);
      await trade('YES', 3);
      expect((await metrics())?.operation?.state).toBe('protected');
      expect(await t.db.select().from(windows)).toMatchObject([{ totalQty: 3n, netQty: 3n }]);
    });
    it('a fresh signal supersedes a prior pass without refreshing the cap', async () => {
      await approve();
      await set(observation.minQty.key, 2);
      await trade('YES', 1);
      await trade('NO', 1);
      expect((await trial())?.observation?.status).toBe('passed');
      await set(signal.windowSeconds.key, 60);
      await set(signal.minQty.key, 3);
      await set(signal.biasBp.key, 3000);
      await trade('YES', 1);
      expect((await metrics())?.operation).toMatchObject({
        state: 'protected',
        trialRequired: true,
      });
      await expect(expand()).rejects.toMatchObject({ code: 'state' });
    });
  },
);
