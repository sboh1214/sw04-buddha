import { sql } from 'drizzle-orm';
import { bigint, check, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { markets } from './markets.js';

/** #423. Sparse evidence from post-deployment inserts only. The close tested
 * is the one in effect when the fill was executed. Never reclassify history
 * using a later market deadline or a backdated deployment timestamp. */
export const makerWatchEvidence = pgTable(
  'maker_watch_evidence',
  {
    marketId: uuid()
      .notNull()
      .references(() => markets.id, { onDelete: 'restrict' }),
    kind: text().$type<'postCloseFill' | 'duplicatePayout' | 'duplicateStrategy'>().notNull(),
    recordId: bigint({ mode: 'bigint' }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.marketId, t.kind, t.recordId] }),
    check(
      'maker_watch_evidence_kind',
      sql`${t.kind} IN ('postCloseFill','duplicatePayout','duplicateStrategy')`,
    ),
  ],
);

/** The exact variances already present at upgrade, per account, outcome
 * or market. No market-wide exemption and no new baseline on a reset. */
export const makerWatchBaseline = pgTable(
  'maker_watch_baseline',
  {
    marketId: uuid()
      .notNull()
      .references(() => markets.id, { onDelete: 'restrict' }),
    code: text().notNull(),
    detail: text().notNull(),
    delta: text().notNull(),
    lastResultId: bigint({ mode: 'bigint' }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.marketId, t.code, t.detail] })],
);

/** A post-deployment position or sell-lock write advances this market's
 * revision in the same transaction. Only the trigger can change it. */
export const makerWatchPositionRevisions = pgTable('maker_watch_position_revisions', {
  marketId: uuid()
    .primaryKey()
    .references(() => markets.id, { onDelete: 'restrict' }),
  revision: bigint({ mode: 'bigint' }).notNull(),
});
