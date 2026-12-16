import { MAX_COIN_AMOUNT, ORDER_QTY_MAX } from '@buddha/shared';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  doublePrecision,
  integer,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { user } from './auth.js';
import { timestampTz } from './columns.js';

/** Immutable revisions. An archive is a final revision, retaining every historical pin.
 * Only the built-in standard can have missing core terms or independent (L > A) defaults. */
export const liquidityPresetVersions = pgTable(
  'liquidity_preset_versions',
  {
    id: uuid().notNull(),
    version: integer().notNull(),
    name: text().notNull(),
    archived: boolean().notNull().default(false),
    budgetCoin: bigint({ mode: 'bigint' }),
    maxLossCoin: bigint({ mode: 'bigint' }),
    b: doublePrecision(),
    levels: bigint({ mode: 'number' }),
    quantity: integer(),
    safetyTicks: bigint({ mode: 'number' }),
    supplyIncreaseCap: integer(),
    supplyDecreaseCap: integer(),
    trialCap: integer(),
    reason: text().notNull(),
    createdBy: text().references(() => user.id, { onDelete: 'restrict' }),
    createdAt: timestampTz().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.version] }),
    uniqueIndex('liquidity_preset_name_unique')
      .on(sql`lower(${t.name})`)
      .where(sql`${t.version} = 1`),
    check('liquidity_preset_version_check', sql`${t.version} >= 1`),
    check(
      'liquidity_preset_name_check',
      sql`length(${t.name}) BETWEEN 1 AND 64 AND ${t.name} = btrim(${t.name}) AND ${t.name} !~ '[[:cntrl:]]'`,
    ),
    check('liquidity_preset_reason_check', sql`length(btrim(${t.reason})) BETWEEN 1 AND 500`),
    check(
      'liquidity_preset_coin_check',
      sql`${t.budgetCoin} BETWEEN 1 AND ${sql.raw(String(MAX_COIN_AMOUNT))} AND ${t.maxLossCoin} BETWEEN 1 AND ${sql.raw(String(MAX_COIN_AMOUNT))}`,
    ),
    check(
      'liquidity_preset_custom_check',
      sql`${t.createdBy} IS NULL OR (${t.budgetCoin} IS NOT NULL AND ${t.maxLossCoin} IS NOT NULL AND ${t.maxLossCoin} <= ${t.budgetCoin} AND ${t.b} IS NOT NULL AND ${t.levels} IS NOT NULL AND ${t.quantity} IS NOT NULL AND ${t.safetyTicks} IS NOT NULL)`,
    ),
    check(
      'liquidity_preset_b_check',
      sql`${t.b} > 0 AND ${t.b} < 'Infinity'::float8 AND 1.0 / ${t.b} < 'Infinity'::float8 AND 100.0 * ${t.b} < 'Infinity'::float8`,
    ),
    check(
      'liquidity_preset_ladder_check',
      sql`${t.levels} BETWEEN 1 AND 9007199254740991 AND ${t.quantity} BETWEEN 1 AND ${sql.raw(String(ORDER_QTY_MAX))} AND ${t.safetyTicks} BETWEEN 0 AND 9007199254740991`,
    ),
    check(
      'liquidity_preset_caps_check',
      sql`(${t.supplyIncreaseCap} IS NULL) = (${t.supplyDecreaseCap} IS NULL) AND ${t.supplyIncreaseCap} BETWEEN 1 AND ${sql.raw(String(ORDER_QTY_MAX))} AND ${t.supplyDecreaseCap} BETWEEN 1 AND ${sql.raw(String(ORDER_QTY_MAX))} AND ${t.trialCap} BETWEEN 1 AND ${sql.raw(String(ORDER_QTY_MAX))}`,
    ),
  ],
);
