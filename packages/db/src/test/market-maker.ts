/** Bot test helpers: the release settings the bot needs, an admin's controls and protection. */
import {
  MARKET_MAKER_OPERATION_KIND,
  MARKET_MAKER_REQUIRED_SETTINGS,
  type MarketMakerControlPayload,
  type MarketMakerProtectionReason,
  type MarketMakerProtectionSignal,
  type MarketMakerSettingName,
} from '@buddha/shared';
import { inArray } from 'drizzle-orm';
import type { Db } from '../client.js';
import { readMarketMakerConfig } from '../market-liquidity.js';
import {
  applyMarketMakerControl,
  prepareMarketMakerControlRequest,
} from '../market-maker-control.js';
import { enterMarketMakerProtection } from '../market-maker-protection.js';
import { readMarketMakerRuntime } from '../market-maker-runtime.js';
import { adminActions, releaseSettings } from '../schema/index.js';
import { clockTimestamp } from '../tx-helpers.js';
import { createApprovalRequest, setReleaseSetting } from './factories.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const INT4_MAX = 2_147_483_647;

/**
 * Test values of every setting the bot needs (`MARKET_MAKER_REQUIRED_SETTINGS`): the plan's stages
 * and trial, the widest limits, quotes that outlive a test and a protection nothing reaches. A test
 * of one of those sets its own.
 */
export const TEST_MARKET_MAKER_SETTINGS: Readonly<Record<MarketMakerSettingName, number>> = {
  reduceAtBp: 7_000,
  haltAtBp: 9_000,
  reduceRatioBp: 5_000,
  ttlSeconds: 86_400,
  renewSeconds: 43_200,
  recalcBatchMs: 1,
  maxFundedMarkets: 3,
  maxAllocatedCoin: 120_000,
  maxReservedLossCoin: 30_000,
  lossBudgetCoin: Number.MAX_SAFE_INTEGER,
  protectionWindowSeconds: 60,
  protectionMinQty: INT4_MAX,
  protectionBiasBp: 10_000,
  protectionLossCoin: Number.MAX_SAFE_INTEGER,
  protectionHoldSeconds: INT4_MAX,
  trialWindowSeconds: 60,
  trialMinQty: 10,
  trialBiasBp: 4_000,
};

/**
 * Gives every setting the bot needs a 시험값, in one transaction with its records. A key that has a
 * row, an undecided one too, keeps it: `values` names what a test wants instead of the defaults.
 */
export async function decideMarketMakerSettings(
  db: Db,
  adminId: string,
  values: Partial<Record<MarketMakerSettingName, number>> = {},
): Promise<void> {
  const wanted = Object.entries({ ...TEST_MARKET_MAKER_SETTINGS, ...values }).map(
    ([name, value]) => ({
      key: MARKET_MAKER_REQUIRED_SETTINGS[name as MarketMakerSettingName].key,
      value,
    }),
  );
  await db.transaction(async (tx) => {
    const kept = await tx
      .select({ key: releaseSettings.key })
      .from(releaseSettings)
      .where(
        inArray(
          releaseSettings.key,
          wanted.map(({ key }) => key),
        ),
      );
    const missing = wanted.filter(({ key }) => !kept.some((row) => row.key === key));
    if (missing.length === 0) return;
    const at = await clockTimestamp(tx);
    await tx.insert(adminActions).values(
      missing.map(({ key, value }) => ({
        adminId,
        type: 'release_setting_change' as const,
        targetType: 'release_setting',
        targetId: key,
        payload: {
          key,
          before: { status: 'undecided', value: null },
          after: { status: 'test', value },
          reason: '시험',
        },
        createdAt: at,
      })),
    );
    await tx.insert(releaseSettings).values(
      missing.map(({ key, value }) => ({
        key,
        value,
        status: 'test' as const,
        updatedAt: at,
        updatedBy: adminId,
      })),
    );
  });
}

/** The deadline of new bot quotes and the age of their renewal, which must stay below it. */
export async function setBotQuoteTiming(
  db: Db,
  adminId: string,
  ttlSeconds: number,
  renewSeconds = Math.floor(ttlSeconds / 2),
) {
  for (const [name, value] of [
    ['ttlSeconds', ttlSeconds],
    ['renewSeconds', renewSeconds],
  ] as const) {
    const { key } = MARKET_MAKER_REQUIRED_SETTINGS[name];
    await setReleaseSetting(db, { adminId, key, value, status: 'test' });
  }
}

/**
 * Runs `work`, which locks the market and then the release setting `key`, against a writer that
 * takes the two the other way round. `work` waits first, so Postgres ends its transaction for the
 * deadlock; the writer commits, and what `work` answers comes from another try. The writer watches
 * for that wait in the server, and closes the circle halfway to the deadlock check of `work` (a
 * second after its wait began): that check then finds the circle, well before the writer's own.
 */
export async function deadlockWithSettingWriter<T>(
  db: Db,
  marketId: string,
  key: string,
  work: () => Promise<T>,
): Promise<T> {
  const writer = await db.$client.connect();
  let running: Promise<T> | undefined;
  try {
    await writer.query('BEGIN');
    await writer.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`release_setting:${key}`]);
    running = work();
    running.catch(() => undefined);
    await writer.query(`DO $$ BEGIN
      WHILE NOT EXISTS (SELECT 1 FROM pg_locks
          WHERE NOT granted AND pg_backend_pid() = ANY (pg_blocking_pids(pid))) LOOP
        PERFORM pg_sleep(0.01);
      END LOOP;
      PERFORM pg_sleep(0.5);
      PERFORM pg_advisory_xact_lock(hashtext('${marketId}'));
    END $$`);
    await writer.query('COMMIT');
    return await running;
  } finally {
    await writer.query('ROLLBACK').catch(() => undefined);
    writer.release();
    await running?.catch(() => undefined);
  }
}

export type TestControlChange = MarketMakerControlPayload['change'];
export interface TestControlInput {
  marketId: string;
  adminId: string;
  change: TestControlChange;
  reason?: string;
  /** What the admin's screen showed; the current state by default. */
  baseVersion?: number;
  baseControlGeneration?: string;
}

/** A budget increase with the evidence of a demand period that is over. */
export const testBudgetIncrease = (additionalCoin = '1000', to = '2020-01-02T00:00:00.000Z') =>
  ({
    action: 'increase',
    additionalCoin,
    demand: {
      from: '2020-01-01T00:00:00.000Z',
      to,
      independentParticipants: '독립 참여 근거',
      bidirectionalTrading: '양방향 거래 근거',
      actualDemand: '실제 수요 근거',
    },
  }) as const satisfies TestControlChange;

/** The payload an admin's action on a bot stores, read under the market lock. */
export async function prepareTestControl(tx: Tx, input: TestControlInput) {
  const { marketId, adminId, change, reason = '운영 상태 확인' } = input;
  const config = await readMarketMakerConfig(tx, marketId);
  const runtime = await readMarketMakerRuntime(tx, marketId);
  if (!config || !runtime) throw new Error('prepareTestControl: the market has no running bot');
  return prepareMarketMakerControlRequest(tx, marketId, adminId, {
    expectedAccountId: adminId,
    baseVersion: input.baseVersion ?? config.version,
    baseControlGeneration: input.baseControlGeneration ?? runtime.controlGeneration.toString(),
    reason,
    change,
  } as Parameters<typeof prepareMarketMakerControlRequest>[3]);
}

/** The request and the approval of one admin action. Apply it in the same transaction. */
export async function approveTestControl(
  tx: Tx,
  input: Pick<TestControlInput, 'marketId' | 'adminId' | 'reason'> & {
    payload: MarketMakerControlPayload;
  },
) {
  const { marketId, adminId, payload, reason = '운영 상태 확인' } = input;
  const at = await clockTimestamp(tx);
  return createApprovalRequest(tx as unknown as Db, {
    kind: MARKET_MAKER_OPERATION_KIND,
    targetType: 'market',
    targetId: marketId,
    requestedBy: adminId,
    requestedAt: at,
    reason,
    payload,
    decision: { status: 'approved', by: adminId, reason, at },
  });
}

/** One admin action on a bot, as the service runs it: asked, approved and applied at once. */
export async function applyTestControl(db: Db, input: TestControlInput) {
  return db.transaction(async (tx) => {
    const payload = await prepareTestControl(tx, input);
    const { id } = await approveTestControl(tx, { ...input, payload });
    return applyMarketMakerControl(tx, { approvalId: id });
  });
}

const at = '2026-01-01T00:00:00.000Z';
const flow = {
  from: at,
  to: at,
  windowSeconds: 60,
  totalQty: '34',
  netQty: '26',
  biasBp: 8_823,
  minQty: 30,
  limitBp: 8_000,
};
const SIGNALS: Record<MarketMakerProtectionReason, MarketMakerProtectionSignal> = {
  directional_flow: { kind: 'flow', ...flow, settings: {} },
  cumulative_risk: {
    kind: 'loss',
    since: at,
    to: at,
    holdSeconds: 3,
    lossCoin: '3600',
    limitCoin: '3500',
    settings: {},
  },
  trial_timeout: { kind: 'trial', ...flow, totalQty: '2', netQty: '2', minQty: 10, capQty: 5 },
};
/** A signal that causes protection for `reason`, with plausible values. */
export const testProtectionSignal = (
  reason: MarketMakerProtectionReason = 'directional_flow',
): MarketMakerProtectionSignal => SIGNALS[reason];

/** Puts a running bot into protection at its current version and control generation. */
export async function enterTestProtection(
  db: Db,
  marketId: string,
  reason?: MarketMakerProtectionReason,
) {
  return db.transaction(async (tx) => {
    const config = await readMarketMakerConfig(tx, marketId);
    const runtime = await readMarketMakerRuntime(tx, marketId);
    if (!config || !runtime) throw new Error('enterTestProtection: the market has no running bot');
    return enterMarketMakerProtection(tx, {
      marketId,
      liquidityVersion: config.version,
      controlGeneration: runtime.controlGeneration,
      signal: testProtectionSignal(reason),
    });
  });
}
