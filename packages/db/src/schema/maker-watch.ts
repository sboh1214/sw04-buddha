import { sql } from 'drizzle-orm';
import { bigint, check, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { markets } from './markets.js';

/** Sparse evidence that insert triggers record. The close tested is the one in
 * effect when the fill was executed; a later market deadline never reclassifies it. */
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

/** A position or sell-lock write advances this market's revision in the same
 * transaction. Only the trigger can change it. */
export const makerWatchPositionRevisions = pgTable('maker_watch_position_revisions', {
  marketId: uuid()
    .primaryKey()
    .references(() => markets.id, { onDelete: 'restrict' }),
  revision: bigint({ mode: 'bigint' }).notNull(),
});
