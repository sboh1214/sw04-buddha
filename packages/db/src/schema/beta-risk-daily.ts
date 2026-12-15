import { sql } from 'drizzle-orm';
import { check, date, integer, numeric, pgTable } from 'drizzle-orm/pg-core';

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
