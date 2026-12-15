import {
  MARKET_VALIDATION_OCCASIONS,
  MARKET_VALIDATION_RESULTS,
  type MarketValidationCheck,
} from '@buddha/shared';
import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, text, uuid, varchar } from 'drizzle-orm/pg-core';
import { user } from './auth.js';
import { createdAt } from './columns.js';
import { markets } from './markets.js';

/** A fixed list as the SQL list a CHECK holds a column to. */
const sqlList = (values: readonly string[]) =>
  sql.raw(values.map((value) => `'${value}'`).join(', '));

/**
 * 자동 검증 기록 (#402, ADR-0224; M15-D9): one row per validation run stored of a market's 내용 버전 —
 * at each draft write that makes a new version (`occasion` 'draft': the creation's version 1, an
 * edit of a content item, a liquidity version — #402 '초안 버전마다'), at its submission
 * ('submission', the version submitted) and at its approval ('approval', the version approved: the
 * run the approval made and went through with). Each holds
 * every check of the run with its severity, whether it passed and what it named (`checks`,
 * @buddha/shared `MarketValidationCheck[]`, MARKET_VALIDATION_CHECKS order) and the result.
 *
 * - A record, never a gate: the approval runs the checks again on the version it approves and
 *   refuses an error whatever is stored here (ADR-0224). The admin detail shows the run of the
 *   current version at its read (`AdminMarket.review.validation`); a read stores none.
 * - `warning_reason`: the approving admin's 경고 무시 사유 (M15-D9 '경고(사유를 남기면 진행)') — set
 *   exactly on an approval run with warnings (the CHECK); an approval run never has an error,
 *   since an approval with one is refused and stores nothing.
 * - `ran_by`: the admin who wrote the draft version, submitted or approved; `ran_at`: the write's
 *   instant (the database clock of its transaction — the creation's, the edit's, the liquidity
 *   version's, the `submitted` or the `approved` event's), the instant the checks ran at.
 *
 * Append-only (migration 0092 takes UPDATE and DELETE from buddha_app): a run is a fact of the
 * review, as its market event. Both FKs are RESTRICT like every other reference to a market or an
 * admin (markets and accounts are never deleted). Written by MarketAdminService's draft writes,
 * submission and approval in their own transactions; nothing of the order, tick, judgement or
 * settlement paths reads it.
 */
export const marketValidationRuns = pgTable(
  'market_validation_runs',
  {
    id: uuid().primaryKey().defaultRandom(),
    marketId: uuid()
      .notNull()
      .references(() => markets.id, { onDelete: 'restrict' }),
    /** The 내용 버전 the run checked (`markets.content_version` at the write, ADR-0220). */
    contentVersion: integer().notNull(),
    /** MARKET_VALIDATION_OCCASIONS. */
    occasion: varchar({ length: 20 }).notNull(),
    /** MARKET_VALIDATION_RESULTS. */
    result: varchar({ length: 20 }).notNull(),
    checks: jsonb().$type<MarketValidationCheck[]>().notNull(),
    warningReason: text(),
    resultUnconfirmedReason: text(),
    ranBy: text()
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    ranAt: createdAt(),
  },
  (t) => [
    /** A market's runs by version, the newest last. */
    index('market_validation_runs_market_id_idx').on(t.marketId, t.contentVersion, t.ranAt),
    check('market_validation_runs_content_version_check', sql`${t.contentVersion} >= 1`),
    check(
      'market_validation_runs_result_unconfirmed_check',
      sql`(${t.resultUnconfirmedReason} IS NOT NULL) = (${t.occasion} = 'approval' AND ${t.checks} @> '[{"check":"claudeResultKnown","passed":false}]'::jsonb)
        AND (${t.resultUnconfirmedReason} IS NULL OR btrim(${t.resultUnconfirmedReason}) <> '')`,
    ),
    check(
      'market_validation_runs_occasion_check',
      sql`${t.occasion} IN (${sqlList(MARKET_VALIDATION_OCCASIONS)})`,
    ),
    check(
      'market_validation_runs_result_check',
      sql`${t.result} IN (${sqlList(MARKET_VALIDATION_RESULTS)})`,
    ),
    check('market_validation_runs_checks_check', sql`jsonb_typeof(${t.checks}) = 'array'`),
    /** An approval went through: it had no error. */
    check(
      'market_validation_runs_approval_result_check',
      sql`${t.occasion} <> 'approval' OR ${t.result} <> 'errors'`,
    ),
    /** The 경고 무시 사유: on an approval with warnings, and only there, never blank. */
    check(
      'market_validation_runs_warning_reason_check',
      sql`(${t.warningReason} IS NOT NULL) = (${t.occasion} = 'approval' AND ${t.result} = 'warnings') AND (${t.warningReason} IS NULL OR btrim(${t.warningReason}) <> '')`,
    ),
  ],
);
