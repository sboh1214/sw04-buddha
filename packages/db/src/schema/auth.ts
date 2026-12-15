/**
 * better-auth 1.7.26 tables (PLAN 6.1). Generated with
 *   pnpm --filter @buddha/db run db:auth-schema
 * (the `auth` CLI, config in packages/db/better-auth.config.ts) and adjusted by hand:
 * every `timestamp()` got `{ withTimezone: true, mode: 'date', precision: 3 }` (repo
 * convention, matching schema/columns.ts — a JS Date holds no more than milliseconds) and the
 * `relations()` block the CLI appends was removed: every relation on these tables lives once
 * in relations.ts (drizzle merges duplicate `relations(user, ...)` calls at runtime but not
 * in the query types), and `account` got a unique (provider_id, account_id), the key better-auth
 * looks an account up by (ADR-0094). Column names are explicit snake_case, so drizzle's `casing`
 * setting does not affect them. better-auth reads/writes these tables through its Drizzle adapter;
 * application code never writes them (PLAN 6.1) except the seed, test factories, an admin revoke,
 * which deletes the account's `session` rows to sign it out everywhere (#171), an account closure,
 * which deletes them too (#140), and the worker's `retention.purge`, which deletes the sessions
 * whose period has passed since their expiry (#339, ADR-0181).
 * `user.account_type` and its partial unique indexes are ours too (#115, #433), and so is
 * `session_expires_at_idx` (#339, ADR-0181: the purge's batches): add them back after a
 * regenerate.
 * Re-run the generator only on a better-auth upgrade and diff against this file.
 */
import { sql } from 'drizzle-orm';
import { boolean, index, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { accountTypeEnum } from './enums.js';

const timestamptz = (name: string) =>
  timestamp(name, { withTimezone: true, mode: 'date', precision: 3 });

export const user = pgTable(
  'user',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    email: text('email').notNull().unique(),
    emailVerified: boolean('email_verified').default(false).notNull(),
    image: text('image'),
    createdAt: timestamptz('created_at').defaultNow().notNull(),
    updatedAt: timestamptz('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
    /**
     * The account's type (#115, ADR-0107 결정 4): '일반 사용자' for every sign-up and every account
     * made before migration 0059 — the database default, so better-auth never writes it and no
     * client input can (it is no `additionalFields` entry) — or '운영 마켓메이커' for the one
     * account `ensureMarketMakerAccount` makes, or the dedicated automatic draft author
     * (`ensureAutomationAccount`, #433). Fixed at creation: a trigger
     * refuses any change, whoever writes (migration 0059). Read through the one rule
     * (`isHumanAccountTypeSql`, `is_human_account`), never compared.
     */
    accountType: accountTypeEnum('account_type').default('member').notNull(),
  },
  (table) => [
    // One 운영 마켓메이커 account (ADR-0107 결정 2 #73 11항): a second is refused, so the seed's
    // `ON CONFLICT DO NOTHING` makes it once however many seeds race.
    uniqueIndex('user_market_maker_uidx')
      .on(table.accountType)
      .where(sql`${table.accountType} = 'market_maker'`),
    // The new enum label cannot appear as an enum literal in the transaction adding it.
    uniqueIndex('user_automation_uidx')
      .on(table.accountType)
      .where(sql`${table.accountType} NOT IN ('member', 'market_maker')`),
  ],
);

export const session = pgTable(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: timestamptz('expires_at').notNull(),
    token: text('token').notNull().unique(),
    createdAt: timestamptz('created_at').defaultNow().notNull(),
    // No DB default (CLI output): better-auth always sets it; raw inserts must too.
    updatedAt: timestamptz('updated_at')
      .$onUpdate(() => new Date())
      .notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (table) => [
    index('session_userId_idx').on(table.userId),
    // Ours (#339, ADR-0181): the retention purge selects expired sessions by their expiry.
    index('session_expires_at_idx').on(table.expiresAt),
  ],
);

export const account = pgTable(
  'account',
  {
    id: text('id').primaryKey(),
    /** Provider-side subject; equals user.id for credential accounts. */
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamptz('access_token_expires_at'),
    refreshTokenExpiresAt: timestamptz('refresh_token_expires_at'),
    scope: text('scope'),
    /** scrypt hash "<salt hex>:<key hex>" (better-auth/crypto hashPassword); NULL for OAuth. */
    password: text('password'),
    createdAt: timestamptz('created_at').defaultNow().notNull(),
    updatedAt: timestamptz('updated_at')
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    uniqueIndex('account_providerId_accountId_uidx').on(table.providerId, table.accountId),
    index('account_userId_idx').on(table.userId),
  ],
);

export const verification = pgTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    createdAt: timestamptz('created_at').defaultNow().notNull(),
    updatedAt: timestamptz('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index('verification_identifier_idx').on(table.identifier)],
);
