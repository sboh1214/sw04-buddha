import {
  ALLOWED_SOURCE_DOMAIN_MAX,
  ALLOWED_SOURCE_FEED_URL_MAX,
  ALLOWED_SOURCE_NAME_MAX,
  INTEREST_KEYWORD_MAX,
  SOURCE_INTERVAL_MAX_MINUTES,
  SOURCE_INTERVAL_MIN_MINUTES,
} from '@buddha/shared';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  integer,
  pgTable,
  serial,
  text,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/pg-core';
import { user } from './auth.js';
import { categories } from './categories.js';
import { createdAt, timestampTz } from './columns.js';

/**
 * 허용 출처 (#434, ADR-0233; N07 §1, M15-Q3, M15-D36): the closed list of sources the collector
 * may read — one row per address it reads (`feed_url`, unique; none until an admin writes it) on
 * a host (`domain`, as @buddha/shared `normalizeSourceDomain` leaves it) with its kind (공식
 * 기관·언론·통신사), how it is read (RSS or API), the category its items belong to (or none),
 * whether it is read at night (M15-D7), how often it is expected to publish (M15-D36, minutes) and
 * whether it is on. A host holds several rows — an API gateway serving several bodies, a site with
 * several feeds — and at most one with no address (`allowed_sources_domain_no_feed_key`, I-4).
 *
 * - The admins write it on `/admin/sources` (apps/api sources), one admin, no reason, each write
 *   with an `allowed_source_*` row of `admin_actions` in the same transaction; `updated_by` and
 *   `updated_at` are the last such write's (the database clock). The seed puts the suggested list
 *   in, `suggested` and turned off, into a table no admin has written (seed-sources.ts), with no
 *   admin record and `updated_by` null.
 * - Never deleted (turned off instead), so buddha_app has no DELETE on it (migration 0098), and
 *   the domain never changes after the insert: buddha_app updates the columns an edit or a switch
 *   writes and no other (`domain`, `suggested`, `created_at` and the id stay as inserted).
 * - M15-Q3 '통신사 1곳' (ADR-0233 I-16): at most one wire source — one feed — is on at a time
 *   (`allowed_sources_one_wire_on`); the API answers a second as VALIDATION_ERROR naming `kind`.
 * - The collector (#438) and the classifier (#441) read it through `readCollectionSources`
 *   (collection-targets.ts): enabled, within M15-Q3, with an address the API would store (on the
 *   host, no credential — checked again on every read, whatever wrote the row), and with no
 *   category or one the generator may use. Nothing reads it yet, and nothing here fetches
 *   `feed_url`.
 */
export const allowedSources = pgTable(
  'allowed_sources',
  {
    id: serial().primaryKey(),
    /** The body's name, '한국은행' (ALLOWED_SOURCE_NAME_MAX). */
    name: varchar({ length: ALLOWED_SOURCE_NAME_MAX }).notNull(),
    /** ALLOWED_SOURCE_KINDS: official, press or wire. */
    kind: varchar({ length: 16 }).notNull(),
    /** The host, lower-case, `www.` dropped; fixed once inserted. */
    domain: varchar({ length: ALLOWED_SOURCE_DOMAIN_MAX }).notNull(),
    /** ALLOWED_SOURCE_METHODS: rss or api. */
    method: varchar({ length: 8 }).notNull(),
    /**
     * The feed's or the API's address, http or https as entered (the key's place written `{key}`),
     * one source each; null for none yet.
     */
    feedUrl: varchar({ length: ALLOWED_SOURCE_FEED_URL_MAX }),
    /** The category its items belong to, or null for none (a source of every category). */
    categoryId: integer().references(() => categories.id, { onDelete: 'restrict' }),
    nightCollection: boolean().notNull().default(false),
    expectedIntervalMinutes: integer().notNull(),
    /** Off by default: the seed's rows stay off, and the API turns an admin's new one on. */
    enabled: boolean().notNull().default(false),
    /** One of the seed's suggested list (M15-Q3). */
    suggested: boolean().notNull().default(false),
    createdAt: createdAt(),
    /** The admin of the last write; null for a row the seed put in that no admin changed. */
    updatedBy: text().references(() => user.id, { onDelete: 'restrict' }),
    updatedAt: timestampTz().defaultNow().notNull(),
  },
  (t) => [
    // One source per address, and per host one with no address yet (ADR-0233 I-4).
    uniqueIndex('allowed_sources_feed_url_key').on(t.feedUrl),
    uniqueIndex('allowed_sources_domain_no_feed_key')
      .on(t.domain)
      .where(sql`${t.feedUrl} IS NULL`),
    // M15-Q3 '통신사 1곳': one wire source on at a time (ADR-0233 I-16).
    uniqueIndex('allowed_sources_one_wire_on')
      .on(t.kind)
      .where(sql`${t.kind} = 'wire' AND ${t.enabled}`),
    check('allowed_sources_kind_check', sql`${t.kind} IN ('official', 'press', 'wire')`),
    check('allowed_sources_method_check', sql`${t.method} IN ('rss', 'api')`),
    check('allowed_sources_name_check', sql`btrim(${t.name}) <> ''`),
    // SOURCE_DOMAIN_PATTERN of @buddha/shared, in Postgres' regular expressions.
    check(
      'allowed_sources_domain_check',
      sql`${t.domain} ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+([a-z]{2,63}|xn--[a-z0-9-]{1,59})$' AND left(${t.domain}, 4) <> 'www.'`,
    ),
    check('allowed_sources_feed_url_check', sql`${t.feedUrl} ~* '^https?://'`),
    check(
      'allowed_sources_interval_check',
      sql`${t.expectedIntervalMinutes} BETWEEN ${sql.raw(String(SOURCE_INTERVAL_MIN_MINUTES))} AND ${sql.raw(String(SOURCE_INTERVAL_MAX_MINUTES))}`,
    ),
  ],
);

/**
 * 관심 키워드 (#434, ADR-0233; N07 §9 주제·시리즈): the words the collector looks for, each with the
 * category it belongs to (or none) and whether it is on. One per text, case ignored (the unique
 * index on `lower(keyword)`); the text never changes after the insert — a wrong one is turned off.
 * Written, recorded and read like `allowed_sources` (`interest_keyword_*` records,
 * `readCollectionKeywords`), never deleted (no DELETE for buddha_app) and its text never rewritten
 * (buddha_app updates its category, switch and last change only). The seed puts none in.
 */
export const interestKeywords = pgTable(
  'interest_keywords',
  {
    id: serial().primaryKey(),
    /** NFC, trimmed, inner whitespace one space (INTEREST_KEYWORD_MAX). */
    keyword: varchar({ length: INTEREST_KEYWORD_MAX }).notNull(),
    categoryId: integer().references(() => categories.id, { onDelete: 'restrict' }),
    enabled: boolean().notNull().default(false),
    createdAt: createdAt(),
    updatedBy: text().references(() => user.id, { onDelete: 'restrict' }),
    updatedAt: timestampTz().defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('interest_keywords_keyword_key').on(sql`lower(${t.keyword})`),
    check('interest_keywords_keyword_check', sql`btrim(${t.keyword}) <> ''`),
  ],
);
