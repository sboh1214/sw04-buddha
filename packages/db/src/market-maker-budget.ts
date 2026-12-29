import {
  MARKET_MAKER_LOSS_BUDGET_COIN_SETTING as loss,
  MARKET_MAKER_MAX_ALLOCATED_COIN_SETTING as amount,
  MARKET_MAKER_MAX_FUNDED_MARKETS_SETTING as count,
  RELEASE_SETTINGS,
  type AdminMarketOpeningBudget,
  type ReleaseSettingsRegistry,
} from '@buddha/shared';
import { sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { readLossBudgetFundingHold } from './market-maker-loss-budget.js';
import { getReleaseSettings, lockReleaseSettings } from './release-settings.js';
import { readAdminTreasurySnapshot } from './treasury-snapshot.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type BudgetHold = 'market_count_limit' | 'allocation_limit' | 'risk_settings_missing';

/**
 * #413. Caller already holds the treasury balance lock until commit. All
 * allocations, increases and terminal recalls take it. This separate READ
 * COMMITTED statement sees the preceding holder's commit without locking
 * any other market. A duplicate is answered before reaching this check.
 *
 * An increase needs additional Coin but never a second market slot. Count
 * the approved A transferred, not a balance that moves on every fill. Only
 * a completed recall (even zero) frees it.
 */
export async function checkMarketMakerBudget(
  tx: Tx,
  kind: 'initial' | 'increase',
  additionalCoin: bigint,
  registry: ReleaseSettingsRegistry = RELEASE_SETTINGS,
): Promise<BudgetHold | null> {
  await lockReleaseSettings(tx, [amount.key, count.key], 'read');
  const [maxCoin, maxMarkets] = await getReleaseSettings(tx, registry, [amount, count]);
  if (maxCoin.value === null || maxMarkets.value === null) return 'risk_settings_missing';
  const check = allocationCheck(await readMarketMakerFunding(tx), {
    coin: maxCoin.value,
    markets: kind === 'initial' ? maxMarkets.value : null,
  });
  return check(additionalCoin);
}

/** Both admission and the admin snapshot use the same limits and allocation history. */
function allocationCheck(
  total: { funded: string; allocated: string },
  max: { coin: number | null; markets: number | null },
) {
  const full = max.markets !== null && BigInt(total.funded) >= BigInt(max.markets);
  const room = max.coin === null ? null : BigInt(max.coin) - BigInt(total.allocated);
  return (additionalCoin: bigint) => {
    if (full) return 'market_count_limit' as const;
    return room !== null && additionalCoin > room ? ('allocation_limit' as const) : null;
  };
}

/**
 * #429. In the caller's read-only repeatable-read transaction, read each funding
 * input once. The returned function is independent of the transaction and of the
 * order of the scheduled markets. Only the actual open may reserve or transfer A.
 * An undecided limit is no budget reason: the screen names the missing settings.
 */
export async function readMarketOpeningBudget(
  tx: Tx,
  registry: ReleaseSettingsRegistry = RELEASE_SETTINGS,
): Promise<(requiredCoin: bigint) => AdminMarketOpeningBudget> {
  const treasury = await readAdminTreasurySnapshot(tx);
  const availableCoin = treasury.status === 'ready' ? treasury.availableCoin : null;
  const [maxCoin, maxMarkets, cap] = await getReleaseSettings(tx, registry, [amount, count, loss]);
  const check = allocationCheck(await readMarketMakerFunding(tx), {
    coin: maxCoin.value,
    markets: maxMarkets.value,
  });
  const lossHold =
    cap.value === null ? null : await readLossBudgetFundingHold(tx, BigInt(cap.value));
  function reason(required: bigint): AdminMarketOpeningBudget['reason'] {
    if (treasury.status === 'uninitialized') return 'treasury_missing';
    if (availableCoin === null) return 'treasury_inconsistent';
    return (
      lossHold ??
      check(required) ??
      (BigInt(availableCoin) < required ? 'treasury_insufficient' : null)
    );
  }
  return (required) => ({
    requiredCoin: required.toString(),
    availableCoin,
    reason: reason(required),
  });
}

/** Approved capital still occupying a slot, shared by admission and the private overview. */
export async function readMarketMakerFunding(tx: Tx) {
  const { rows } = await tx.execute<{ funded: string; allocated: string }>(
    sql`SELECT funded::text, allocated::text FROM market_maker_funding()`,
  );
  return rows[0]!;
}
