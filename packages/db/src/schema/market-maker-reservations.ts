import { sql } from 'drizzle-orm';
import { check, numeric, pgTable, uuid } from 'drizzle-orm/pg-core';
import { markets } from './markets.js';

/** #414. The last live reservation computed under the market lock. A missing
 * row requires reconstruction from the current funds, holdings and orders. */
export const marketMakerReservations = pgTable(
  'market_maker_reservations',
  {
    marketId: uuid()
      .primaryKey()
      .references(() => markets.id, { onDelete: 'restrict' }),
    reservedWorstLossCoin: numeric({ precision: 38, scale: 0, mode: 'bigint' }).notNull(),
  },
  (t) => [
    check(
      'market_maker_reservations_loss_check',
      sql`${t.reservedWorstLossCoin} >= 0 AND ${t.reservedWorstLossCoin} <> 'NaN'::numeric`,
    ),
  ],
);
