import { MAX_COIN_AMOUNT, ORDER_QTY_MAX } from '@buddha/shared';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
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

/** Immutable versions. After opening, only an approved control advances the current pointer. */
export const marketLiquidityVersions = pgTable(
  'market_liquidity_versions',
  {
    marketId: uuid()
      .notNull()
      .references(() => markets.id, { onDelete: 'restrict' }),
    version: integer().notNull(),
    /** #427. Absent on legacy versions and their live control descendants. */
    presetId: uuid(),
    presetVersion: integer(),
    budgetCoin: bigint({ mode: 'bigint' }).notNull(),
    maxLossCoin: bigint({ mode: 'bigint' }).notNull(),
    b: doublePrecision().notNull(),
    levels: bigint({ mode: 'number' }).notNull(),
    quantity: integer().notNull(),
    safetyTicks: bigint({ mode: 'number' }).notNull(),
    /**
     * 'M15 운영 규칙' 표시 (#410, ADR-0232): the market runs the per-market and per-quote market
     * maker and realtime rules of M15 (N07 — `runsM15Rules` of @buddha/shared asks). An admin
     * chooses it with a new version on a draft or in review. Every subsequent control keeps the
     * current marker, including settings changes during a trading pause (#426). False on
     * every version before 0097 — production's 547 demo markets' among them (M15-Q6) — with no
     * backfill.
     */
    m15Rules: boolean().notNull().default(false),
    /**
     * 공급 상한 (#411, ADR-0235; M15-D19·D20): risk-increasing and risk-decreasing contracts per
     * side (`planCappedBotQuotes` of @buddha/shared), both or neither, only on a marked version.
     * `setMarketLiquidity` copies both caps from the selected preset (#427) as
     * they stand when an admin saves a marked version, and none while either is 미정 (M15-D6).
     * After opening, only an explicit settings approval can replace the pair (#426, 0123).
     * No backfill for versions before 0099.
     */
    supplyIncreaseCap: integer(),
    supplyDecreaseCap: integer(),
    /** #420. One trial approval's total increasing supply, independent of the
     * two directional caps. Null on legacy versions. An active trial keeps its approved limit. */
    trialCap: integer(),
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
    check(
      'market_liquidity_versions_preset_check',
      sql`(${t.presetId} IS NULL) = (${t.presetVersion} IS NULL)`,
    ),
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
      sql`${t.levels} BETWEEN 1 AND 9007199254740991 AND ${t.quantity} BETWEEN 1 AND ${sql.raw(String(ORDER_QTY_MAX))} AND ${t.safetyTicks} BETWEEN 0 AND 9007199254740991`,
    ),
    check(
      'market_liquidity_versions_supply_caps_check',
      sql`(${t.supplyIncreaseCap} IS NULL AND ${t.supplyDecreaseCap} IS NULL) OR (${t.m15Rules} AND ${t.supplyIncreaseCap} IS NOT NULL AND ${t.supplyDecreaseCap} IS NOT NULL AND ${t.supplyIncreaseCap} BETWEEN 1 AND ${sql.raw(String(ORDER_QTY_MAX))} AND ${t.supplyDecreaseCap} BETWEEN 1 AND ${sql.raw(String(ORDER_QTY_MAX))})`,
    ),
    check(
      'market_liquidity_versions_trial_cap_check',
      sql`${t.trialCap} IS NULL OR (${t.m15Rules} AND ${t.trialCap} BETWEEN 1 AND ${sql.raw(String(ORDER_QTY_MAX))})`,
    ),
    check(
      'market_liquidity_versions_reason_check',
      sql`length(btrim(${t.reason})) BETWEEN 1 AND 500`,
    ),
  ],
);
