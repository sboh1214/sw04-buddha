import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  lockMarket,
  readLiveBook,
  readMarketMakerRiskSnapshot,
  requestMarketMakerRefresh,
  schema,
} from '@buddha/db';
import {
  connectTestDb,
  createOpenedMarket,
  createUser,
  hasTestDb,
  openOrderIntake,
  passMarketClose,
  placeTestOrder,
  setReleaseSetting,
  type TestDb,
} from '@buddha/db/test';
import {
  botRisk,
  CONTRACT_TERMS,
  sideSupply,
  type Outcome,
  type ReleaseSettingStatus,
} from '@buddha/shared';
import { eq } from 'drizzle-orm';
import { pino } from 'pino';
import { z } from 'zod';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnqueueMarketMaker } from '../market-maker-jobs.js';
import type { Publish } from '../realtime.js';
import { refreshMarketMaker } from './market-maker.js';

/*
 * #410 (ADR-0232): the same-behaviour test through the operating service. A market configured as
 * production's demo markets are (ADR-0214): C5's liquidity version (#71 inputs.json, ADR-0171),
 * the risk stages at C5's 70%·90%·50% as test values, 가격 보호 폭 5 ticks, order intake open.
 * Members trade against the bot through the real intake and the bot refreshes through the worker's
 * job (`refreshMarketMaker`); every step records what the cycle did and the bot's whole live book.
 * The trace must equal the golden one this file recorded at base 22897a08, before #410
 * (`market-maker-same-behaviour.golden.json`, never re-recorded) — the order plan of the code
 * before the M15 rules — for each of the VARIANTS: a market without the 'M15 운영 규칙' 표시 with
 * every M15 key 미정 (production before the reset, ADR-0215 I-13 1); one with the 표시 while every
 * M15 key is 미정 (M15-D6: a 미정 key keeps today's behaviour); and one without the 표시 while the
 * M15 keys have values (a per-market or per-quote rule applies only to a marked market, ADR-0215
 * 결정 7 '적용 범위').
 *
 * How a later PR extends it: one that registers a per-market or per-quote market maker or realtime
 * key (#411 on) adds the key, a representative value and the status at which its rule takes
 * effect to M15_KEY_VALUES, so the third variant sets it in the state where the rule would apply
 * to a marked market — a key that applies only once 승인됨 (the three bot-order time keys,
 * ADR-0215 결정 7 and I-6) is set 승인됨, else 'unmarked equals the golden' would not test the
 * 표시's gate — and keeps all three equal to the golden; its rule's own behaviour on a marked
 * market with the key set is tested beside them. A global limit (#413–#415) applies to every bot
 * allocation, marked or not (ADR-0215 I-13 4). The limits below admit this single C5
 * allocation. They must leave its subsequent quotes unchanged.
 */

/**
 * M15 keys the third variant sets, each with a representative value and
 * the status at which its rule takes effect (승인됨 unless the rule applies at any status). Each PR
 * that registers one adds it here.
 */
type KeyValue = {
  key: string;
  value: unknown;
  status?: Exclude<ReleaseSettingStatus, 'undecided'>;
};
const SUPPLY_CAP_VALUES: readonly Required<KeyValue>[] = [
  // #411 (ADR-0235): the supply caps' standard values, N07 §5.3's 20 and 100. A marked version
  // records them at any status but 미정, so the weakest one is set.
  { key: 'market_maker.default_supply_increase_cap', value: 20, status: 'test' },
  { key: 'market_maker.default_supply_decrease_cap', value: 100, status: 'test' },
];
const BOT_TTL = { key: 'realtime.bot_order_ttl_seconds', value: 10, status: 'approved' } as const;
const PLANNED_RISK = { key: 'market_maker.use_planned_risk', value: true, status: 'test' } as const;
const M15_KEY_VALUES: readonly KeyValue[] = [
  ...SUPPLY_CAP_VALUES,
  { key: 'market_maker.default_trial_cap', value: 5, status: 'test' },
  PLANNED_RISK,
  // #413: either marker pays from the same budget. This trace funds exactly one market.
  { key: 'market_maker.max_funded_markets', value: 1, status: 'test' },
  { key: 'market_maker.max_allocated_coin', value: 120_000, status: 'test' },
  // #414: even 1 Coin must leave these unmarked quotes unchanged.
  { key: 'market_maker.max_reserved_loss_coin', value: 1, status: 'test' },
  // #415: the first allocation starts with no loss. Even crossing 1 Coin
  // after opening cannot change an unmarked market's subsequent quotes.
  { key: 'market_maker.loss_budget_coin', value: 1, status: 'test' },
  // #419: even the first directional fill must not protect an unmarked market.
  { key: 'market_maker.protection_window_seconds', value: 60, status: 'test' },
  { key: 'market_maker.protection_min_qty', value: 1, status: 'test' },
  { key: 'market_maker.protection_bias_bp', value: 1, status: 'test' },
  { key: 'market_maker.protection_loss_coin', value: 1, status: 'test' },
  { key: 'market_maker.protection_hold_seconds', value: 1, status: 'test' },
  { key: 'market_maker.trial_window_seconds', value: 60, status: 'test' },
  { key: 'market_maker.trial_min_qty', value: 10, status: 'test' },
  { key: 'market_maker.trial_bias_bp', value: 4_000, status: 'test' },
  // #424 (ADR-0215 I-6): an unmarked market ignores even an approved order lifetime.
  BOT_TTL,
  { key: 'realtime.bot_order_renew_seconds', value: 5, status: 'approved' },
  { key: 'realtime.recalc_batch_ms', value: 250, status: 'approved' },
];

/** The market and settings of each variant; every one must replay the golden trace. */
const VARIANTS = [
  { name: '표시 없음 · M15 키 미정', m15Rules: false, settings: [] },
  { name: 'M15 표시 · M15 키 미정', m15Rules: true, settings: [] },
  { name: '표시 없음 · M15 키 값 있음', m15Rules: false, settings: M15_KEY_VALUES },
] as const;
type Variant = { readonly m15Rules: boolean; readonly settings: readonly KeyValue[] };

const GOLDEN_URL = new URL('./market-maker-same-behaviour.golden.json', import.meta.url);
/**
 * Set to a file path to record the traces there instead of comparing — never the golden file,
 * which this refuses. Turbo's strict env drops it, so record with vitest directly:
 * `MM_SAME_BEHAVIOUR_RECORD=/abs/out.json MM_SAME_BEHAVIOUR_BASE=<sha> pnpm --filter worker exec
 * vitest run src/jobs/market-maker-same-behaviour.test.ts` with the TEST_* variables set.
 */
const RECORD = process.env.MM_SAME_BEHAVIOUR_RECORD;
if (
  RECORD &&
  (resolve(RECORD) === fileURLToPath(GOLDEN_URL) ||
    (existsSync(RECORD) && realpathSync(RECORD) === realpathSync(GOLDEN_URL)))
)
  throw new Error('MM_SAME_BEHAVIOUR_RECORD never writes the golden file (ADR-0232 결정 7)');

const inputCoin = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(BigInt);
const C5 = z
  .object({
    candidates: z.array(
      z
        .object({
          id: z.string(),
          budgetCoin: inputCoin,
          maxLossCoin: inputCoin,
          b: z.number().positive(),
          levels: z.number().int().positive(),
          quantity: z.number().int().positive(),
          safetyTicks: z.number().int().nonnegative(),
          protectionTicks: z.number().int().min(1).max(98),
          reduceAtBp: z.number().int().min(0).max(10000),
          haltAtBp: z.number().int().min(0).max(10000),
          reduceRatioBp: z.number().int().min(0).max(5000),
        })
        .passthrough(),
    ),
  })
  .parse(
    JSON.parse(
      readFileSync(
        new URL(
          '../../../../docs/research/71-economic-simulation/results/inputs.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as unknown,
  )
  .candidates.find((candidate) => candidate.id === 'C5');
if (!C5) throw new Error('#71 inputs.json has no candidate C5');

const SETTINGS = {
  budgetCoin: C5.budgetCoin,
  maxLossCoin: C5.maxLossCoin,
  b: C5.b,
  levels: C5.levels,
  quantity: C5.quantity,
  safetyTicks: C5.safetyTicks,
};
const LIMITS = {
  maxLoss: C5.maxLossCoin,
  reduceAtBp: C5.reduceAtBp,
  haltAtBp: C5.haltAtBp,
  reduceRatioBp: C5.reduceRatioBp,
};
const PROTECTION_TICKS = C5.protectionTicks;
const WALLET_COIN = 100_000n;
const logger = pino({ level: 'silent' });

/**
 * One step of a trace, in words a reviewer reads: what a member did, what the bot's cycle did, the
 * bot's risk stage and losses (`botRisk` at C5's L and stages), and its whole live book in time
 * priority ("YES buy 48×4" — outcome, side, price×open quantity).
 */
interface Step {
  step: string;
  member?: string;
  cycle: string;
  risk: string;
  book: string;
}
type Trace = Step[];
type Snapshot = Extract<Awaited<ReturnType<typeof readMarketMakerRiskSnapshot>>, { kind: 'ready' }>;

interface Run {
  /** A member buys `qty` of `outcome` IOC at 99 (가격 보호 caps it), then the bot refreshes. */
  buy: (outcome: Outcome, qty: number, step: string) => Promise<void>;
  /** The scan's refresh of an idle bot (a new generation), then its cycle. */
  refresh: (step: string) => Promise<void>;
  /** Moves the close (the fixture's `passMarketClose`), then a refresh. */
  closeAt: (at: Date, step: string) => Promise<void>;
}

/** The scenarios, each a fresh market. Steps only add; the golden names them. */
const SCENARIOS: Record<string, (run: Run) => Promise<void>> = {
  'opening, then an idle refresh': async (run) => {
    await run.refresh('idle refresh');
  },
  'members buy YES until the bot halts on that side, then NO back': async (run) => {
    for (let i = 1; i <= 24; i++) await run.buy('YES', 5, `YES ${i}`);
    for (let i = 1; i <= 10; i++) await run.buy('NO', 5, `NO back ${i}`);
  },
  'members buy NO until the bot halts on that side, then YES back': async (run) => {
    for (let i = 1; i <= 24; i++) await run.buy('NO', 5, `NO ${i}`);
    for (let i = 1; i <= 10; i++) await run.buy('YES', 5, `YES back ${i}`);
  },
  'small buys both ways return the bot to an even book': async (run) => {
    for (let i = 1; i <= 4; i++) {
      await run.buy('YES', 1, `YES ${i}`);
      await run.buy('NO', 1, `NO ${i}`);
    }
    await run.buy('YES', 3, 'YES 3 at an even book');
  },
  'near the close and past it': async (run) => {
    await run.buy('YES', 2, 'YES before the close');
    await run.closeAt(new Date(Date.now() + 120_000), 'close two minutes ahead');
    await run.buy('NO', 2, 'NO near the close');
    await run.closeAt(new Date(Date.now() - 60_000), 'close passed');
  },
};

describe.skipIf(!hasTestDb())('the bot order plan equals the pre-#410 plan (ADR-0232)', () => {
  let t: TestDb;
  let adminId: string;
  const publish = vi.fn<Publish>().mockResolvedValue(undefined);
  const enqueue = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
  const recorded: Record<string, Trace> = {};
  const golden = RECORD
    ? null
    : (JSON.parse(readFileSync(GOLDEN_URL, 'utf8')) as { scenarios: Record<string, Trace> });
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
    if (RECORD) {
      const capturedAt = process.env.MM_SAME_BEHAVIOUR_BASE ?? null;
      writeFileSync(RECORD, `${JSON.stringify({ capturedAt, scenarios: recorded }, null, 2)}\n`);
    }
  });
  beforeEach(async () => {
    await t.reset();
    publish.mockClear();
    enqueue.mockClear();
    adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    await openOrderIntake(t.db, { adminId });
    for (const [key, value] of [
      ['market_maker.reduce_at_bp', LIMITS.reduceAtBp],
      ['market_maker.halt_at_bp', LIMITS.haltAtBp],
      ['market_maker.reduce_ratio_bp', LIMITS.reduceRatioBp],
    ] as const)
      await setReleaseSetting(t.db, { adminId, key, value, status: 'test' });
  });

  async function trace(
    scenario: (run: Run) => Promise<void>,
    variant: Variant,
    onStep?: (snapshot: Snapshot) => void,
  ): Promise<Trace> {
    for (const { key, value, status = 'approved' } of variant.settings)
      await setReleaseSetting(t.db, { adminId, key, value, status });
    const members: string[] = [];
    for (let i = 0; i < 2; i++)
      members.push((await createUser(t.db, { balanceCoin: WALLET_COIN })).user.id);
    const { market } = await createOpenedMarket(t.db, {
      liquiditySettings: SETTINGS,
      priceProtectionTicks: PROTECTION_TICKS,
      m15Rules: variant.m15Rules,
    });
    const [version] = await t.db
      .select({
        m15Rules: schema.marketLiquidityVersions.m15Rules,
        trialCap: schema.marketLiquidityVersions.trialCap,
      })
      .from(schema.marketLiquidityVersions)
      .where(eq(schema.marketLiquidityVersions.marketId, market.id));
    expect(version).toEqual({ m15Rules: variant.m15Rules, trialCap: null });
    const steps: Trace = [];
    const record = async (step: string, cycle: string, member?: string) => {
      const snapshot = await readMarketMakerRiskSnapshot(t.db, market.id);
      if (snapshot.kind !== 'ready') throw new Error(`MM snapshot ${snapshot.kind}`);
      onStep?.(snapshot);
      const risk = botRisk(snapshot.book, snapshot.liveOrders, LIMITS, CONTRACT_TERMS);
      const book = (await readLiveBook(t.db, market.id))
        .filter((order) => order.owner.id === snapshot.ownerId)
        .map((o) => `${o.outcome} ${o.side} ${o.priceCoin}×${o.remainingQty}`)
        .join(', ');
      steps.push({
        step,
        ...(member === undefined ? {} : { member }),
        cycle,
        risk: `${risk.stage} · worst ${risk.worstLoss} · reserved ${risk.reservedWorstLoss}`,
        book,
      });
    };
    /** What the cycle did; its instants, generation and ids are not the plan. */
    const cycle = async () => {
      const result = (await refreshMarketMaker(t.db, market.id, publish, enqueue, logger)) as {
        outcome: string;
        reason: string | null;
        placedOrders?: number;
        cancelledOrders?: number;
        fills?: number;
        burnedQty?: number;
      };
      const head = `${result.outcome}${result.reason ? ` (${result.reason})` : ''}`;
      if (result.outcome === 'skipped') return head;
      const { placedOrders, cancelledOrders, fills, burnedQty } = result;
      return `${head} · placed ${placedOrders} · cancelled ${cancelledOrders} · fills ${fills} · burned ${burnedQty}`;
    };
    const refresh = async (step: string) => {
      await t.db.transaction(async (tx) => {
        await lockMarket(tx, market.id);
        await requestMarketMakerRefresh(tx, market.id);
      });
      await record(step, await cycle());
    };
    await record('opening', await cycle());
    await scenario({
      buy: async (outcome, qty, step) => {
        const placed = await placeTestOrder(t.db, {
          marketId: market.id,
          ownerId: members[outcome === 'YES' ? 0 : 1]!,
          requestId: randomUUID(),
          outcome,
          side: 'buy',
          timeInForce: 'ioc',
          limitPriceCoin: 99,
          qty,
        });
        if (placed.kind !== 'placed') throw new Error(`Unexpected intake ${placed.kind}`);
        await record(step, await cycle(), `${outcome} ${qty} → filled ${placed.order.filledQty}`);
      },
      refresh,
      closeAt: async (at, step) => {
        await passMarketClose(t.db, market.id, at);
        await refresh(step);
      },
    });
    return steps;
  }

  it('replays every scenario of the golden trace, captured before #410', () => {
    expect(Object.keys(golden?.scenarios ?? SCENARIOS)).toEqual(Object.keys(SCENARIOS));
  });

  it.each(
    Object.keys(SCENARIOS).flatMap((name) =>
      (RECORD ? VARIANTS.slice(0, 1) : VARIANTS).map(
        (variant) => [name, variant.name, variant] as const,
      ),
    ),
  )('%s — %s', async (name, _, variant) => {
    const steps = await trace(SCENARIOS[name]!, variant);
    if (RECORD) {
      recorded[name] = steps;
      return;
    }
    expect(steps).toEqual(golden!.scenarios[name]);
  });

  // With a neutral position the first 20 bids on each side cost 960 Coin.
  // Replanning from the reduced resting orders alone would alternate the
  // effective limit every cycle. The unchanged projection remains binding.
  it.each([
    { enabled: undefined, maxLossCoin: 1200n, quantity: 20 },
    { enabled: false, maxLossCoin: 1200n, quantity: 20 },
    { enabled: true, maxLossCoin: 1200n, quantity: 10 },
    { enabled: true, maxLossCoin: 1000n, quantity: 0 },
  ])(
    'holds the planned stage across idle cycles, switch $enabled and L $maxLossCoin (#412)',
    async ({ enabled, maxLossCoin, quantity }) => {
      for (const setting of SUPPLY_CAP_VALUES)
        await setReleaseSetting(t.db, { ...setting, adminId });
      if (enabled !== undefined)
        await setReleaseSetting(t.db, { ...PLANNED_RISK, value: enabled, adminId });
      const { market } = await createOpenedMarket(t.db, {
        liquiditySettings: { ...SETTINGS, b: 10_000, quantity: 20, safetyTicks: 1, maxLossCoin },
        priceProtectionTicks: PROTECTION_TICKS,
        m15Rules: true,
      });
      let ids: string[] | undefined;
      for (let n = 0; n < 4; n++) {
        if (n > 0)
          await t.db.transaction(async (tx) => {
            await lockMarket(tx, market.id);
            await requestMarketMakerRefresh(tx, market.id);
          });
        await refreshMarketMaker(t.db, market.id, publish, enqueue, logger);
        const orders = await readLiveBook(t.db, market.id);
        for (const outcome of ['YES', 'NO'] as const) {
          const side = orders.filter((o) => o.outcome === outcome);
          expect(side.reduce((total, o) => total + o.remainingQty, 0)).toBe(quantity);
        }
        const current = orders.map((o) => o.id).sort();
        expect(current).toEqual(ids ?? current);
        ids = current;
      }
    },
  );

  // A short golden trace alone cannot tell whether a resting quote has an expiry. Check the
  // stored times after the opening cycle, without sleeping or comparing clocks (#424).
  it.each([
    { m15Rules: false, status: 'approved', timed: false },
    { m15Rules: true, status: 'undecided', timed: false },
    { m15Rules: true, status: 'proposal', timed: false },
    { m15Rules: true, status: 'test', timed: false },
    { m15Rules: true, status: 'approved', timed: true },
  ] as const)(
    'times new bot orders only with both gates — M15 $m15Rules, $status',
    async ({ m15Rules, status, timed }) => {
      if (status !== 'undecided') await setReleaseSetting(t.db, { ...BOT_TTL, status, adminId });
      const { market } = await createOpenedMarket(t.db, {
        liquiditySettings: SETTINGS,
        priceProtectionTicks: PROTECTION_TICKS,
        m15Rules,
      });
      await refreshMarketMaker(t.db, market.id, publish, enqueue, logger);
      const quotes = await t.db
        .select()
        .from(schema.orders)
        .where(eq(schema.orders.marketId, market.id));
      expect(quotes.length).toBeGreaterThan(0);
      for (const order of quotes) {
        expect(order.status).toBe('open');
        expect(order.expiresAt).toEqual(
          timed ? new Date(order.createdAt.getTime() + 10_000) : null,
        );
      }
    },
  );

  /*
   * #411 (ADR-0235): the caps' own behaviour on a marked market whose version took the standard
   * values (SUPPLY_CAP_VALUES' 20 and 100), with no expiry clock. At every
   * step each side of the bot's live book holds at most 20 risk-increasing and 100 risk-decreasing
   * contracts (`sideSupply`; the cycle leaves no cancel pending), and the plan leaves the version's
   * 호가 단계 (5) and 기본 물량 (20) behind somewhere: a side past 20 contracts or 5 prices.
   */
  it.each([
    'members buy YES until the bot halts on that side, then NO back',
    'members buy NO until the bot halts on that side, then YES back',
  ])(
    'caps a marked market’s supply per side at 20 risk-increasing and 100 risk-decreasing — %s',
    async (name) => {
      let widest = { contracts: 0, prices: 0 };
      const steps = await trace(
        SCENARIOS[name]!,
        { m15Rules: true, settings: SUPPLY_CAP_VALUES },
        (snapshot) => {
          const supply = sideSupply(snapshot.book, snapshot.liveOrders, CONTRACT_TERMS);
          for (const side of ['yesBids', 'noBids'] as const) {
            expect(supply[side].increasing).toBeLessThanOrEqual(20);
            expect(supply[side].decreasing).toBeLessThanOrEqual(100);
          }
          for (const outcome of ['YES', 'NO'] as const) {
            const orders = snapshot.liveOrders.filter((order) => order.outcome === outcome);
            widest = {
              contracts: Math.max(
                widest.contracts,
                orders.reduce((sum, o) => sum + o.qty, 0),
              ),
              prices: Math.max(widest.prices, new Set(orders.map((o) => o.priceCoin)).size),
            };
          }
        },
      );
      expect(steps).not.toEqual(golden?.scenarios[name]);
      expect(widest.contracts > SETTINGS.quantity || widest.prices > SETTINGS.levels).toBe(true);
    },
  );
});
