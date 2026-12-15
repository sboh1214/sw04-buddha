import { desc, sql } from 'drizzle-orm';
import { index, jsonb, pgTable, text, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { user } from './auth.js';
import { createdAt } from './columns.js';

/**
 * Append-only admin audit log (PLAN 6.2, 12). buddha_app holds INSERT/SELECT only.
 * `type`: ADMIN_ACTION_TYPES in @buddha/shared. A refund's PAYMENT_CANCEL entry is keyed by the
 * refund's `id` (`ledgerKeys.paymentCancel`, #116).
 */
export const adminActions = pgTable(
  'admin_actions',
  {
    id: uuid().primaryKey().defaultRandom(),
    adminId: text()
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    type: varchar({ length: 40 }).notNull(),
    targetType: varchar({ length: 32 }),
    targetId: text(),
    payload: jsonb().$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [
    /**
     * One type's records, newest first, with the row-comparison cursor (`keysetPredicate`):
     * `GET /admin/release-settings/changes` (#170), and the release_settings constraint trigger
     * that looks up a change's row by type and instant (migration 0020).
     */
    index('admin_actions_type_created_at_id_idx').on(t.type, desc(t.createdAt), desc(t.id)),
    /**
     * `GET /admin/admins/changes` (#171): grants and revokes together, newest first, with the
     * row-comparison cursor. Two types in one order, which the index above cannot walk as one.
     */
    index('admin_actions_role_change_created_at_id_idx')
      .on(desc(t.createdAt), desc(t.id))
      .where(sql`${t.type} IN ('admin_grant', 'admin_revoke')`),
    index('admin_actions_revocation_target_idx')
      .on(t.targetId, desc(t.createdAt), desc(t.id))
      .where(sql`${t.type} = 'admin_revoke' AND ${t.targetType} = 'user'`),
    /**
     * One market's records, oldest first (#78, ADR-0099; migration 0052). Read by the review's
     * editors lookup — every admin with a `market_update` or `market_reschedule` record on the
     * market, at any time: a record shown with the review since ADR-0219 (they no longer keep
     * anyone from deciding it, as ADR-0093 decision 2 #172 item 5 did), and by the seed opening's
     * check for an admin's move of a seed draft's scheduled open (`seedDraftOpenMovedSql`,
     * ADR-0227). Once read by the seed opening's `no_approver` (ADR-0213) and the seed's check for
     * an admin edit of a seed draft (ADR-0210), neither of which is left since ADR-0227. The 검수
     * 기록 reads `market_events`, not these. `target_id` is text (the market's uuid as text), as
     * each target's is.
     */
    index('admin_actions_market_target_idx')
      .on(t.targetId, t.createdAt)
      .where(sql`${t.targetType} = 'market'`),
    // A release must cite the very change checked against OLD by 0020.
    uniqueIndex('admin_actions_loss_budget_change_idx')
      .on(t.createdAt)
      .where(
        sql`${t.type} = 'release_setting_change' AND ${t.targetType} = 'release_setting' AND ${t.targetId} = 'market_maker.loss_budget_coin'`,
      ),
    uniqueIndex('admin_actions_liquidity_preset_version_idx')
      .on(t.targetId, sql`(${t.payload}->>'version')`)
      .where(sql`${t.type} = 'liquidity_preset_change'`),
  ],
);
