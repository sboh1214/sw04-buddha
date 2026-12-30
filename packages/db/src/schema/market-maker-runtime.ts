import { MAX_COIN_AMOUNT } from '@buddha/shared';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { approvalRequests } from './approval-requests.js';
import { user } from './auth.js';
import { timestampTz } from './columns.js';
import { ledgerEntries } from './ledger.js';
import { marketLiquidityVersions } from './market-liquidity-versions.js';
import { marketEvents } from './market-events.js';
import { markets } from './markets.js';

/**
 * One treasury mint: its approval, its ledger entry and the admin who issued it. `request_id` is
 * the request's `Idempotency-Key`, UNIQUE per admin: a re-sent request reads its issuance back.
 */
export const treasuryIssuances = pgTable(
  'treasury_issuances',
  {
    approvalId: uuid()
      .primaryKey()
      .references(() => approvalRequests.id, { onDelete: 'restrict' }),
    ledgerEntryId: bigint({ mode: 'number' })
      .notNull()
      .references(() => ledgerEntries.id, { onDelete: 'restrict' }),
    amountCoin: bigint({ mode: 'bigint' }).notNull(),
    issuedBy: text()
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    requestId: text().notNull(),
    appliedTxid: text().notNull(),
    createdAt: timestampTz().notNull(),
  },
  (t) => [
    uniqueIndex('treasury_issuances_ledger_unique').on(t.ledgerEntryId),
    uniqueIndex('treasury_issuances_request_unique').on(t.issuedBy, t.requestId),
    index('treasury_issuances_created_idx').on(t.createdAt, t.approvalId),
    check(
      'treasury_issuances_amount_check',
      sql`${t.amountCoin} BETWEEN 1 AND ${sql.raw(String(MAX_COIN_AMOUNT))}`,
    ),
    /** The shape of an `Idempotency-Key` (@buddha/shared idempotencyKeySchema). */
    check('treasury_issuances_request_id_check', sql`${t.requestId} ~ '^[A-Za-z0-9_-]{8,128}$'`),
  ],
);

/** Initial allocation only. An increase has its own record, `market_maker_controls`. */
export const marketMakerAllocations = pgTable(
  'market_maker_allocations',
  {
    marketId: uuid()
      .primaryKey()
      .references(() => markets.id, { onDelete: 'restrict' }),
    approvalId: uuid()
      .notNull()
      .references(() => approvalRequests.id, { onDelete: 'restrict' }),
    approvedEventId: bigint({ mode: 'number' })
      .notNull()
      .references(() => marketEvents.id, { onDelete: 'restrict' }),
    liquidityVersion: integer().notNull(),
    amountCoin: bigint({ mode: 'bigint' }).notNull(),
    ledgerEntryId: bigint({ mode: 'number' })
      .notNull()
      .references(() => ledgerEntries.id, { onDelete: 'restrict' }),
    appliedTxid: text().notNull(),
    createdAt: timestampTz().notNull(),
  },
  (t) => [
    uniqueIndex('market_maker_allocations_approval_unique').on(t.approvalId),
    uniqueIndex('market_maker_allocations_ledger_unique').on(t.ledgerEntryId),
    foreignKey({
      columns: [t.marketId, t.liquidityVersion],
      foreignColumns: [marketLiquidityVersions.marketId, marketLiquidityVersions.version],
    }).onDelete('restrict'),
    check(
      'market_maker_allocations_amount_check',
      sql`${t.amountCoin} BETWEEN 1 AND ${sql.raw(String(MAX_COIN_AMOUNT))}`,
    ),
  ],
);

export type MarketMakerOperationalState = 'ready' | 'waiting' | 'stopped' | 'error';

/**
 * Last opening observation, separate from economic records and never an implicit allocation.
 * `reason` is the first reason a skip found (null for the success), `hold_reasons` every reason the
 * open's checks found (#406, ADR-0228) — the '공개 보류' reasons, `reason` first among them, empty for
 * the success — and `recheck_version` the version of those checks (OPEN_RECHECK_VERSION).
 */
export const marketMakerOpenAttempts = pgTable(
  'market_maker_open_attempts',
  {
    marketId: uuid()
      .primaryKey()
      .references(() => markets.id, { onDelete: 'restrict' }),
    lastAttemptAt: timestampTz().notNull(),
    reason: text(),
    requiredCoin: bigint({ mode: 'bigint' }),
    availableCoin: bigint({ mode: 'bigint' }),
    liquidityVersion: integer(),
    succeededAt: timestampTz(),
    holdReasons: text().array().notNull(),
    recheckVersion: integer().notNull(),
  },
  (t) => [
    check(
      'market_maker_open_attempts_coin_check',
      sql`(${t.requiredCoin} IS NULL OR ${t.requiredCoin} > 0) AND (${t.availableCoin} IS NULL OR ${t.availableCoin} >= 0)`,
    ),
  ],
);

/** Operational observations, never a second copy of Coin or contract holdings. */
export const marketMakerRuntime = pgTable(
  'market_maker_runtime',
  {
    marketId: uuid()
      .primaryKey()
      .references(() => marketMakerAllocations.marketId, { onDelete: 'restrict' }),
    desiredEnabled: boolean().notNull(),
    controlGeneration: bigint({ mode: 'bigint' })
      .notNull()
      .default(sql`1`),
    generation: bigint({ mode: 'bigint' }).notNull(),
    completedGeneration: bigint({ mode: 'bigint' }).notNull(),
    /** #425. The first ordinary change fixes the deadline. Urgent work has no delay. */
    normalDueAt: timestampTz(),
    state: varchar({ length: 16 }).$type<MarketMakerOperationalState>().notNull(),
    reason: text(),
    lastConfigVersion: integer().notNull(),
    lastAttemptAt: timestampTz(),
    lastSuccessAt: timestampTz(),
    lastFailureAt: timestampTz(),
    lastError: text(),
    consecutiveFailures: integer().notNull().default(0),
    createdAt: timestampTz().notNull(),
    updatedAt: timestampTz().notNull(),
  },
  (t) => [
    check(
      'market_maker_runtime_generation_check',
      sql`${t.controlGeneration} >= 1 AND ${t.generation} >= 1 AND ${t.completedGeneration} BETWEEN 0 AND ${t.generation}`,
    ),
    check(
      'market_maker_runtime_state_check',
      sql`${t.state} IN ('ready','waiting','stopped','error')`,
    ),
    check('market_maker_runtime_failures_check', sql`${t.consecutiveFailures} >= 0`),
    check(
      'market_maker_runtime_due_check',
      sql`${t.normalDueAt} IS NULL OR isfinite(${t.normalDueAt})`,
    ),
    foreignKey({
      columns: [t.marketId, t.lastConfigVersion],
      foreignColumns: [marketLiquidityVersions.marketId, marketLiquidityVersions.version],
    }).onDelete('restrict'),
    index('market_maker_runtime_due_idx').on(t.lastAttemptAt, t.marketId),
  ],
);

/** #425. Only the renewal triggers maintain this marker. The next transaction replaces it.
 * An explicit constraint flush drains pending work but keeps the earliest original deadline. */
export const marketMakerRenewalChecks = pgTable(
  'market_maker_renewal_checks',
  {
    marketId: uuid()
      .primaryKey()
      .references(() => markets.id, { onDelete: 'restrict' }),
    appliedTxid: text().notNull(),
    deadline: timestampTz().notNull(),
    pending: integer().notNull(),
  },
  (t) => [
    index('market_maker_renewal_checks_txid_idx').on(t.appliedTxid),
    check('market_maker_renewal_checks_pending_check', sql`${t.pending} >= 0`),
  ],
);

export const marketMakerRuns = pgTable(
  'market_maker_runs',
  {
    id: uuid().primaryKey().defaultRandom(),
    marketId: uuid()
      .notNull()
      .references(() => marketMakerRuntime.marketId, { onDelete: 'restrict' }),
    generation: bigint({ mode: 'bigint' }).notNull(),
    controlGeneration: bigint({ mode: 'bigint' })
      .notNull()
      .default(sql`1`),
    appliedTxid: text()
      .notNull()
      .default(sql`pg_current_xact_id()::text`),
    /** The liquidity version this run read. Null only when it ended before reading one. */
    liquidityVersion: integer(),
    outcome: varchar({ length: 16 }).$type<'ready' | 'waiting' | 'error'>().notNull(),
    reason: text(),
    error: text(),
    detail: jsonb().$type<Record<string, unknown>>().notNull(),
    startedAt: timestampTz().notNull(),
    finishedAt: timestampTz().notNull(),
  },
  (t) => [
    index('market_maker_runs_market_created_idx').on(t.marketId, t.finishedAt, t.id),
    check('market_maker_runs_generation_check', sql`${t.generation} >= 1`),
    check(
      'market_maker_runs_outcome_check',
      sql`${t.outcome} IN ('ready','waiting','error') AND (${t.outcome}='error')=(${t.error} IS NOT NULL)`,
    ),
    check(
      'market_maker_runs_version_check',
      sql`${t.outcome} <> 'ready' OR ${t.liquidityVersion} IS NOT NULL`,
    ),
    foreignKey({
      name: 'market_maker_runs_version_fk',
      columns: [t.marketId, t.liquidityVersion],
      foreignColumns: [marketLiquidityVersions.marketId, marketLiquidityVersions.version],
    }).onDelete('restrict'),
  ],
);
