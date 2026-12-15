import { sql } from 'drizzle-orm';
import { bigserial, boolean, check, numeric, pgTable, uuid } from 'drizzle-orm/pg-core';
import { adminActions } from './admin-actions.js';
import { adminAlerts } from './admin-alerts.js';
import { createdAt } from './columns.js';

/** #415. An immutable record of stops and manual releases, never a balance.
 * Read the largest id under the global reservation lock. A clock adjustment
 * or two transitions in one millisecond must never reopen a stopped budget. */
export const marketMakerLossBudgetEvents = pgTable(
  'market_maker_loss_budget_events',
  {
    id: bigserial({ mode: 'bigint' }).primaryKey(),
    stopped: boolean().notNull(),
    budgetCoin: numeric({ precision: 38, scale: 0, mode: 'bigint' }).notNull(),
    realizedCoin: numeric({ precision: 38, scale: 0, mode: 'bigint' }).notNull(),
    reservedCoin: numeric({ precision: 38, scale: 0, mode: 'bigint' }).notNull(),
    alertId: uuid().references(() => adminAlerts.id, { onDelete: 'restrict' }),
    changeId: uuid().references(() => adminActions.id, { onDelete: 'restrict' }),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      'market_maker_loss_budget_events_amounts_check',
      sql`${t.budgetCoin} BETWEEN 1 AND 9007199254740991 AND
          ${t.realizedCoin} >= 0 AND ${t.realizedCoin} <> 'NaN'::numeric AND
          ${t.reservedCoin} >= 0 AND ${t.reservedCoin} <> 'NaN'::numeric`,
    ),
    check(
      'market_maker_loss_budget_events_stop_check',
      sql`${t.stopped} = (${t.realizedCoin} + ${t.reservedCoin} >= ${t.budgetCoin}) AND
          ${t.stopped} = (${t.alertId} IS NOT NULL) AND
          ${t.stopped} = (${t.changeId} IS NULL)`,
    ),
  ],
);
