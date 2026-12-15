import { sql } from 'drizzle-orm';
import { bigint, check, index, integer, pgTable, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { adminActions } from './admin-actions.js';
import { timestampTz } from './columns.js';
import { marketMakerProtectionEvents } from './market-maker-protection-events.js';
import { orders } from './orders.js';

/** #421. One frozen window per trial, with one optional pass and one admin decision. */
export const marketMakerTrialObservations = pgTable(
  'market_maker_trial_observations',
  {
    trialId: bigint({ mode: 'bigint' })
      .primaryKey()
      .references(() => marketMakerProtectionEvents.id, { onDelete: 'restrict' }),
    firstOrderId: uuid()
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    startedAt: timestampTz().notNull(),
    deadline: timestampTz().notNull(),
    windowSeconds: integer().notNull(),
    minQty: integer().notNull(),
    biasBp: integer().notNull(),
    passedAt: timestampTz(),
    totalQty: bigint({ mode: 'bigint' }).notNull(),
    netQty: bigint({ mode: 'bigint' }).notNull(),
    /** Derived by the exact observation aggregate. Null until its first maker fill. */
    observedThroughFillId: bigint({ mode: 'bigint' }),
    expansionActionId: uuid().references(() => adminActions.id, { onDelete: 'restrict' }),
    expansionGeneration: bigint({ mode: 'bigint' }),
    expansionControlGeneration: bigint({ mode: 'bigint' }),
  },
  (t) => [
    index('market_maker_trial_deadline_idx')
      .on(t.deadline)
      .where(sql`${t.passedAt} IS NULL`),
    uniqueIndex('market_maker_trial_expansion_idx').on(t.expansionActionId),
    check(
      'market_maker_trial_window_check',
      sql`${t.windowSeconds}>0 AND ${t.minQty}>0 AND ${t.biasBp} BETWEEN 0 AND 10000
    AND ${t.deadline}=${t.startedAt} + ${t.windowSeconds} * interval '1 second'
    AND ${t.totalQty}>=abs(${t.netQty}) AND (${t.totalQty}-${t.netQty})%2=0
    AND (${t.passedAt} IS NULL OR (${t.passedAt} >= ${t.startedAt} AND ${t.passedAt}<${t.deadline}
      AND ${t.totalQty}>=${t.minQty} AND abs(${t.netQty})::numeric*10000<=${t.totalQty}::numeric*${t.biasBp}))
    AND ((${t.expansionActionId} IS NULL AND ${t.expansionGeneration} IS NULL AND ${t.expansionControlGeneration} IS NULL)
      OR (${t.expansionActionId} IS NOT NULL AND ${t.passedAt} IS NOT NULL AND ${t.expansionGeneration} IS NOT NULL AND ${t.expansionControlGeneration} IS NOT NULL))`,
    ),
  ],
);
