import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  integer,
  numeric,
  pgTable,
  primaryKey,
  uuid,
} from 'drizzle-orm/pg-core';
import { markets } from './markets.js';

// #466. One row per Seoul calendar day, not a log of individual observations.
export const betaRiskDaily = pgTable(
  'beta_risk_daily',
  {
    day: date().primaryKey(),
    observations: integer().notNull(),
    missed: integer().notNull(),
    maxHeldLossCoin: numeric({ precision: 38, scale: 0, mode: 'bigint' }),
    maxReservedLossCoin: numeric({ precision: 38, scale: 0, mode: 'bigint' }),
  },
  (t) => [
    check(
      'beta_risk_daily_samples_check',
      sql`${t.observations} >= 0 AND ${t.missed} >= 0 AND
      (${t.observations} > 0 OR ${t.missed} > 0)`,
    ),
    check(
      'beta_risk_daily_peaks_check',
      sql`
      (${t.observations} = 0 AND ${t.maxHeldLossCoin} IS NULL AND ${t.maxReservedLossCoin} IS NULL)
      OR (${t.observations} > 0 AND ${t.maxHeldLossCoin} IS NOT NULL AND ${t.maxReservedLossCoin} IS NOT NULL
        AND ${t.maxHeldLossCoin} >= 0 AND ${t.maxReservedLossCoin} >= ${t.maxHeldLossCoin}
        AND ${t.maxReservedLossCoin} <> 'NaN'::numeric)`,
    ),
  ],
);

/** The same scan per market with a live bot book: a loss that grew without reaching the
 * cumulative-risk limit stays visible although no protection started. */
export const betaRiskMarketDaily = pgTable(
  'beta_risk_market_daily',
  {
    day: date().notNull(),
    marketId: uuid()
      .notNull()
      .references(() => markets.id, { onDelete: 'restrict' }),
    firstHeldLossCoin: numeric({ precision: 38, scale: 0, mode: 'bigint' }).notNull(),
    maxHeldLossCoin: numeric({ precision: 38, scale: 0, mode: 'bigint' }).notNull(),
    /** Whether any observation of the day was at or above the limit in force then. */
    limitReached: boolean().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.day, t.marketId] }),
    check(
      'beta_risk_market_daily_loss_check',
      sql`${t.firstHeldLossCoin} >= 0 AND ${t.maxHeldLossCoin} >= ${t.firstHeldLossCoin}
        AND ${t.maxHeldLossCoin} <> 'NaN'::numeric`,
    ),
  ],
);
