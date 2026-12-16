import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  check,
  foreignKey,
  integer,
  pgTable,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { createdAt } from './columns.js';
import { marketLiquidityVersions } from './market-liquidity-versions.js';
import { marketMakerRuntime } from './market-maker-runtime.js';

/** #417. Protection survives a worker refresh and any subsequent control.
 * Only entry exists at this stage. Trial supply will extend the transition
 * rules and permit a later entry after a recorded exit. */
export const marketMakerProtectionEvents = pgTable(
  'market_maker_protection_events',
  {
    id: bigserial({ mode: 'bigint' }).primaryKey(),
    marketId: uuid().notNull(),
    state: varchar({ length: 24 }).$type<'protected'>().notNull(),
    reason: varchar({ length: 24 }).$type<'directional_flow' | 'cumulative_risk'>().notNull(),
    liquidityVersion: integer().notNull(),
    controlGeneration: bigint({ mode: 'bigint' }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('market_maker_protection_events_market_unique').on(t.marketId),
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
    check('market_maker_protection_events_state_check', sql`${t.state} = 'protected'`),
    check(
      'market_maker_protection_events_reason_check',
      sql`${t.reason} IN ('directional_flow', 'cumulative_risk')`,
    ),
    check('market_maker_protection_events_generation_check', sql`${t.controlGeneration} >= 1`),
  ],
);
