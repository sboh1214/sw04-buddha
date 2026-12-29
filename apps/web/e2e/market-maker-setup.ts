import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { APIRequestContext, APIResponse } from '@playwright/test';
import type { AdminTreasury, ReleaseSetting, TreasuryIssueWrite } from '@buddha/shared';
import { accountIdOf, changeReleaseSettingAs } from './helpers';
import { correctionFixtureUrls } from './reconciliation-correction-worker.mjs';

export type MarketMakerE2eProfile = 'regression' | 'quotes' | 'treasury' | 'restart';

const stages = (reduceAt: number, haltAt: number, ratio: number) => ({
  'market_maker.reduce_at_bp': reduceAt,
  'market_maker.halt_at_bp': haltAt,
  'market_maker.reduce_ratio_bp': ratio,
});

const timing = (ttlSeconds: number, renewSeconds: number) => ({
  // The renewal first: it must stay below the deadline.
  'realtime.bot_order_renew_seconds': renewSeconds,
  'realtime.bot_order_ttl_seconds': ttlSeconds,
});

/** The other settings a market needs to open: limits, and signals that no scenario reaches. */
const COMMON = {
  'realtime.recalc_batch_ms': 250,
  'market_maker.default_supply_increase_cap': 20,
  'market_maker.default_supply_decrease_cap': 100,
  'market_maker.default_trial_cap': 5,
  'market_maker.max_funded_markets': 3,
  'market_maker.max_allocated_coin': 120_000,
  'market_maker.max_reserved_loss_coin': 30_000,
  'market_maker.loss_budget_coin': 100_000_000,
  'market_maker.protection_window_seconds': 60,
  'market_maker.protection_min_qty': 1_000_000,
  'market_maker.protection_bias_bp': 10_000,
  'market_maker.protection_loss_coin': 1_000_000_000,
  'market_maker.protection_hold_seconds': 86_400,
  'market_maker.trial_window_seconds': 60,
  'market_maker.trial_min_qty': 10,
  'market_maker.trial_bias_bp': 4_000,
};

/** Test fixtures only: none of these values is an approved launch setting. */
export const MARKET_MAKER_TEST_SETTINGS: Readonly<
  Record<MarketMakerE2eProfile, Readonly<Record<string, number>>>
> = {
  regression: { ...stages(0, 0, 0), ...timing(3_600, 1_800), ...COMMON },
  quotes: { ...stages(7_000, 9_000, 5_000), ...timing(3_600, 1_800), ...COMMON },
  treasury: { ...stages(0, 0, 0), ...timing(3_600, 1_800), ...COMMON },
  // The quotes must expire while the scenario waits.
  restart: { ...stages(7_000, 9_000, 5_000), ...timing(12, 11), ...COMMON },
};

/** 10,000 allocations of TEST_MARKET_LIQUIDITY's A; never a production default. */
const TEST_TREASURY_COIN = 100_000_000n;

export function marketMakerE2eProfile(value: unknown): MarketMakerE2eProfile {
  if (value === undefined) return 'regression';
  if (value === 'regression' || value === 'quotes' || value === 'treasury' || value === 'restart')
    return value;
  throw new Error('Unknown market-maker E2E profile');
}

async function dataOf<T>(response: APIResponse): Promise<T> {
  if (!response.ok())
    throw new Error(
      `Market-maker E2E setup failed at ${new URL(response.url()).pathname} (${String(response.status())})`,
    );
  return ((await response.json()) as { data: T }).data;
}

/**
 * A suite keeps far more markets open at once than the service's limit of three, so its own
 * database counts none of them. A child process does it: the database graph stays out of
 * Playwright's module cache.
 */
async function liftFundingLimit(): Promise<void> {
  try {
    await promisify(execFile)(
      process.execPath,
      [require.resolve('./market-maker-funding.mjs'), 'market-maker-funding'],
      { timeout: 15_000 },
    );
  } catch {
    // The child's message can name the environment, so none of it is repeated.
    throw new Error('Market-maker E2E setup needs a migrated, isolated test database');
  }
}

/**
 * A fresh, owned test stack is configured before scenarios create markets. A halt threshold of zero keeps
 * the general regression suite's initially flat makers from adding risk-raising orders. It does
 * not disable the worker, bypass allocation or change production defaults. Actual quoting runs
 * on a separate stack with the quotes profile, or the restart profile's short deadline; the
 * insufficient-treasury profile starts unfunded.
 */
export async function prepareMarketMakerTestProfile(
  admin: APIRequestContext,
  profile: MarketMakerE2eProfile,
): Promise<void> {
  // Reuse the native fixture's pure URL validation, before any new test setup writes. All
  // settings, requests and approvals use the real admin API.
  correctionFixtureUrls();
  await liftFundingLimit();
  const [adminId, readings] = await Promise.all([
    accountIdOf(admin),
    dataOf<ReleaseSetting[]>(await admin.get('/api/v1/admin/release-settings')),
  ]);
  const settings = Object.entries(MARKET_MAKER_TEST_SETTINGS[profile]).map(([key, value]) => {
    const current = readings.find((entry) => entry.key === key);
    if (!current) throw new Error(`Missing market-maker release setting: ${key}`);
    // Validate every existing value before changing any setting. Never silently replace another
    // profile or an operator's value; run each profile on its own fresh DB/Redis pair.
    if (current.status !== 'undecided' && current.value !== value)
      throw new Error(`Market-maker E2E profile ${profile} conflicts with ${key}`);
    return { key, value, current };
  });
  for (const { key, value, current } of settings) {
    if (current.status !== 'undecided') continue;
    await changeReleaseSettingAs(admin, key, {
      status: 'test',
      value,
      reason: `e2e: ${profile} 전용 시험 DB의 봇 설정 시험값 (운영 기본값 아님)`,
    });
  }
  if (profile === 'treasury') return;

  const treasury = await dataOf<AdminTreasury>(await admin.get('/api/v1/admin/treasury'));
  if (treasury.status === 'inconsistent')
    throw new Error('Treasury test setup refuses an inconsistent treasury');
  if (treasury.status === 'ready' && treasury.availableCoin === null)
    throw new Error('Treasury test setup received no available balance');
  const available = treasury.status === 'uninitialized' ? 0n : BigInt(treasury.availableCoin!);
  if (available >= TEST_TREASURY_COIN) return;
  const amountCoin = String(TEST_TREASURY_COIN - available);
  const issued = await dataOf<TreasuryIssueWrite>(
    await admin.post('/api/v1/admin/treasury/issuances', {
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      data: {
        amountCoin,
        reason: 'e2e: 시험 시장의 실제 초기 배정을 위한 시험 금고 재원 (운영 기본값 아님)',
        expectedAccountId: adminId,
      },
    }),
  );
  if (
    issued.issuance.amountCoin !== amountCoin ||
    issued.treasury.status !== 'ready' ||
    issued.treasury.availableCoin === null ||
    BigInt(issued.treasury.availableCoin) < TEST_TREASURY_COIN
  )
    throw new Error('Treasury test setup did not complete the fixed issuance');
}
