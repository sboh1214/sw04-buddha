import { MAX_COIN_AMOUNT, ORDER_QTY_MAX } from '@buddha/shared';
import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  doublePrecision,
  foreignKey,
  integer,
  pgTable,
  primaryKey,
  text,
  uuid,
} from 'drizzle-orm/pg-core';
import { user } from './auth.js';
import { timestampTz } from './columns.js';
import { liquidityPresetVersions } from './liquidity-presets.js';
import { markets } from './markets.js';

/** Immutable versions. After opening, only a control advances the current pointer. */
export const marketLiquidityVersions = pgTable(
  'market_liquidity_versions',
  {
    marketId: uuid()
      .notNull()
      .references(() => markets.id, { onDelete: 'restrict' }),
    version: integer().notNull(),
    /** #427. The preset revision these values were chosen from. A control's version keeps it. */
    presetId: uuid().notNull(),
    presetVersion: integer().notNull(),
    budgetCoin: bigint({ mode: 'bigint' }).notNull(),
    maxLossCoin: bigint({ mode: 'bigint' }).notNull(),
    b: doublePrecision().notNull(),
    quantity: integer().notNull(),
    safetyTicks: bigint({ mode: 'number' }).notNull(),
    /**
     * 공급 상한 (#411, ADR-0235; M15-D19·D20): risk-increasing and risk-decreasing contracts per
     * side (`planCappedBotQuotes` of @buddha/shared). `setMarketLiquidity` copies both caps from
     * the selected preset (#427) and refuses a preset that lacks one. After opening, only an
     * explicit settings control can replace the pair (#426).
     */
    supplyIncreaseCap: integer().notNull(),
    supplyDecreaseCap: integer().notNull(),
    /** #420. One trial approval's total increasing supply, independent of the
     * two directional caps. An active trial keeps its approved limit. */
    trialCap: integer().notNull(),
    reason: text().notNull(),
    createdBy: text()
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    createdAt: timestampTz().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.marketId, t.version] }),
    foreignKey({
      columns: [t.presetId, t.presetVersion],
      foreignColumns: [liquidityPresetVersions.id, liquidityPresetVersions.version],
      name: 'market_liquidity_versions_preset_fk',
    }).onDelete('restrict'),
    check('market_liquidity_versions_version_check', sql`${t.version} >= 1`),
    check(
      'market_liquidity_versions_coin_check',
      sql`${t.budgetCoin} BETWEEN 1 AND ${sql.raw(String(MAX_COIN_AMOUNT))} AND ${t.maxLossCoin} BETWEEN 1 AND ${t.budgetCoin}`,
    ),
    check(
      'market_liquidity_versions_b_check',
      sql`${t.b} > 0 AND ${t.b} < 'Infinity'::float8 AND 1.0 / ${t.b} < 'Infinity'::float8 AND 100.0 * ${t.b} < 'Infinity'::float8`,
    ),
    check(
      'market_liquidity_versions_ladder_check',
      sql`${t.quantity} BETWEEN 1 AND ${sql.raw(String(ORDER_QTY_MAX))} AND ${t.safetyTicks} BETWEEN 0 AND 9007199254740991`,
    ),
    check(
      'market_liquidity_versions_supply_caps_check',
      sql`${t.supplyIncreaseCap} BETWEEN 1 AND ${sql.raw(String(ORDER_QTY_MAX))} AND ${t.supplyDecreaseCap} BETWEEN 1 AND ${sql.raw(String(ORDER_QTY_MAX))}`,
    ),
    check(
      'market_liquidity_versions_trial_cap_check',
      sql`${t.trialCap} BETWEEN 1 AND ${sql.raw(String(ORDER_QTY_MAX))}`,
    ),
    check(
      'market_liquidity_versions_reason_check',
      sql`length(btrim(${t.reason})) BETWEEN 1 AND 500`,
    ),
  ],
);
