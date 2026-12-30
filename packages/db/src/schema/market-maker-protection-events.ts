import type { MarketMakerProtectionSignal } from '@buddha/shared';
import { desc, sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { adminActions } from './admin-actions.js';
import { createdAt } from './columns.js';
import { marketLiquidityVersions } from './market-liquidity-versions.js';
import { marketMakerRuntime } from './market-maker-runtime.js';

/** #417, #420. A trial supersedes only the approved protection/fault
 * episode. Its immutable fill cursor survives every subsequent refresh. */
export const marketMakerProtectionEvents = pgTable(
  'market_maker_protection_events',
  {
    id: bigserial({ mode: 'bigint' }).primaryKey(),
    marketId: uuid().notNull(),
    state: varchar({ length: 24 }).$type<'protected' | 'trial'>().notNull(),
    reason: varchar({ length: 24 })
      .$type<'directional_flow' | 'cumulative_risk' | 'trial_timeout' | 'trial_approved'>()
      .notNull(),
    /** What a protection entry saw, over which window and against which settings (08 R07).
     * `market_maker_protection_events_guard` matches its kind to `reason`. */
    signal: jsonb().$type<MarketMakerProtectionSignal>(),
    liquidityVersion: integer().notNull(),
    controlGeneration: bigint({ mode: 'bigint' }).notNull(),
    trialActionId: uuid().references(() => adminActions.id, { onDelete: 'restrict' }),
    trialAfterFillId: bigint({ mode: 'bigint' }),
    trialStartImbalance: integer(),
    trialFaultCount: bigint({ mode: 'bigint' }),
    trialGeneration: bigint({ mode: 'bigint' }),
    createdAt: createdAt(),
  },
  (t) => [
    index('market_maker_protection_market_idx').on(t.marketId, desc(t.id)),
    uniqueIndex('market_maker_protection_trial_action_unique').on(t.trialActionId),
    foreignKey({
      name: 'market_maker_protection_events_runtime_fk',
      columns: [t.marketId],
      foreignColumns: [marketMakerRuntime.marketId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'market_maker_protection_events_version_fk',
      columns: [t.marketId, t.liquidityVersion],
      foreignColumns: [marketLiquidityVersions.marketId, marketLiquidityVersions.version],
    }).onDelete('restrict'),
    check(
      'market_maker_protection_transition_check',
      sql`(
        ${t.state}='protected' AND ${t.reason} IN ('directional_flow','cumulative_risk','trial_timeout')
        AND ${t.trialActionId} IS NULL AND ${t.trialAfterFillId} IS NULL
        AND ${t.trialStartImbalance} IS NULL AND ${t.trialFaultCount} IS NULL
        AND ${t.trialGeneration} IS NULL AND ${t.signal} IS NOT NULL
      ) OR (
        ${t.state}='trial' AND ${t.reason}='trial_approved' AND ${t.trialActionId} IS NOT NULL
        AND ${t.trialAfterFillId} IS NOT NULL AND ${t.trialAfterFillId}>=0
        AND ${t.trialStartImbalance} IS NOT NULL
        AND ${t.trialFaultCount} IS NOT NULL AND ${t.trialFaultCount}>=0
        AND ${t.trialGeneration} IS NOT NULL AND ${t.trialGeneration}>=2 AND ${t.signal} IS NULL
      )`,
    ),
    check('market_maker_protection_events_generation_check', sql`${t.controlGeneration} >= 1`),
  ],
);
