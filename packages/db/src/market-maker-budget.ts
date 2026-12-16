import {
  MARKET_MAKER_LOSS_BUDGET_COIN_SETTING as loss,
  MARKET_MAKER_MAX_ALLOCATED_COIN_SETTING as amount,
  MARKET_MAKER_MAX_FUNDED_MARKETS_SETTING as count,
  RELEASE_SETTINGS,
  type AdminMarketOpeningBudget,
  type ReleaseSettingReading,
  type ReleaseSettingsRegistry,
} from '@buddha/shared';
import { sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { readLossBudgetFundingHold } from './market-maker-loss-budget.js';
import { getReleaseSettings } from './release-settings.js';
import { readAdminTreasurySnapshot } from './treasury-snapshot.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type BudgetHold = 'market_count_limit' | 'allocation_limit';

/**
 * #413. Caller already holds the treasury balance lock until commit. All
 * allocations, increases and terminal recalls take it. This separate READ
 * COMMITTED statement sees the preceding holder's commit without locking
 * any other market. A duplicate is answered before reaching this check.
 *
 * An increase needs additional Coin but never a second market slot. Count
 * the approved A transferred, including legacy transfers, not a balance
 * that moves on every fill. Only a completed recall (even zero) frees it.
 */
export async function checkMarketMakerBudget(
  tx: Tx,
  kind: 'initial' | 'increase',
  additionalCoin: bigint,
  registry: ReleaseSettingsRegistry = RELEASE_SETTINGS,
): Promise<BudgetHold | null> {
  const limits = (kind === 'initial' ? [amount, count] : [amount]).filter((setting) =>
    registry.has(setting.key),
  );
  // Same keys and order as ReleaseSettingsService.lockAndRead. Also protect
  // a first decision, for which there is no release_settings row to lock.
  for (const { key } of limits) {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock_shared(hashtext(${`release_setting:${key}`}::text))`,
    );
  }
  const settings = await getReleaseSettings(tx, registry, limits);
  const check = await allocationCheck(tx, settings);
  return check(additionalCoin);
}

/** Both admission and the admin snapshot use the same limits and allocation history. */
async function allocationCheck(
  tx: Tx,
  settings: readonly ReleaseSettingReading<number>[],
): Promise<(additionalCoin: bigint) => BudgetHold | null> {
  const maxMarkets = settings.find((setting) => setting.key === count.key)?.value;
  const maxCoin = settings.find((setting) => setting.key === amount.key)?.value;
  if (maxMarkets == null && maxCoin == null) return () => null;

  const total = await readMarketMakerFunding(tx);
  if (maxMarkets != null && BigInt(total.funded) >= BigInt(maxMarkets))
    return () => 'market_count_limit';
  const room = maxCoin == null ? null : BigInt(maxCoin) - BigInt(total.allocated);
  return (additionalCoin) => (room !== null && additionalCoin > room ? 'allocation_limit' : null);
}

/**
 * #429. In the caller's read-only repeatable-read transaction, read each funding
 * input once. The returned function is independent of the transaction and of the
 * order of the scheduled markets. Only the actual open may reserve or transfer A.
 */
export async function readMarketOpeningBudget(
  tx: Tx,
  registry: ReleaseSettingsRegistry = RELEASE_SETTINGS,
): Promise<(requiredCoin: bigint | null) => AdminMarketOpeningBudget> {
  const treasury = await readAdminTreasurySnapshot(tx);
  const availableCoin = treasury.status === 'ready' ? treasury.availableCoin : null;
  const settings = await getReleaseSettings(
    tx,
    registry,
    [amount, count, loss].filter(({ key }) => registry.has(key)),
  );
  const check = await allocationCheck(tx, settings);
  const cap = settings.find(({ key }) => key === loss.key)?.value;
  const lossHold = cap == null ? null : await readLossBudgetFundingHold(tx, BigInt(cap));
  function reason(required: bigint | null): AdminMarketOpeningBudget['reason'] {
    if (required === null) return 'liquidity_missing';
    if (treasury.status === 'uninitialized') return 'treasury_missing';
    if (availableCoin === null) return 'treasury_inconsistent';
    return (
      lossHold ??
      check(required) ??
      (BigInt(availableCoin) < required ? 'treasury_insufficient' : null)
    );
  }
  return (required) => ({
    requiredCoin: required?.toString() ?? null,
    availableCoin,
    reason: reason(required),
  });
}

/** Approved capital still occupying a slot, shared by admission and the private overview. */
export async function readMarketMakerFunding(tx: Tx) {
  const { rows } = await tx.execute<{ funded: string; allocated: string }>(sql`
    SELECT count(DISTINCT e.market_id)::text AS funded,
           coalesce(sum(e.amount_coin), 0)::text AS allocated
    FROM ledger_entries e
    JOIN ledger_accounts t ON t.id = e.from_account_id AND t.kind = 'treasury'
    JOIN ledger_accounts f ON f.id = e.to_account_id AND f.kind = 'market_maker_funds'
                           AND f.market_id = e.market_id
    WHERE e.type = 'BOT_ALLOCATION'
      AND NOT EXISTS (SELECT 1 FROM market_maker_recalls r WHERE r.market_id = e.market_id)
  `);
  return rows[0]!;
}
