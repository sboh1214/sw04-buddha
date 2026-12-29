import { COLLECTION_FAILURES, COLLECTION_RUN_STATUSES } from '@buddha/shared';
import { desc, sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { allowedSources } from './allowed-sources.js';
import { createdAt, timestampTz } from './columns.js';

// #436, ADR-0238. Neither the response nor a failure's URL or error text is a log field.
export const collectionRuns = pgTable(
  'collection_runs',
  {
    id: uuid().primaryKey().defaultRandom(),
    origin: varchar({ length: 12, enum: ['source', 'admin'] }).notNull(),
    sourceId: integer().references(() => allowedSources.id, { onDelete: 'restrict' }),
    status: varchar({ length: 12, enum: COLLECTION_RUN_STATUSES }).notNull(),
    failure: varchar({ length: 24, enum: COLLECTION_FAILURES }),
    // Distinct valid addresses in this response, including previously collected items.
    itemCount: integer().notNull(),
    // Entries of the feed that could not be used. Those beyond the newest it may send are not counted.
    skippedCount: integer().notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    index('collection_runs_source_idx').on(t.sourceId, desc(t.createdAt), desc(t.id)),
    check(
      'collection_runs_origin_check',
      sql`(${t.origin} = 'admin' AND ${t.sourceId} IS NULL)
    OR (${t.origin} = 'source' AND (${t.sourceId} IS NOT NULL OR ${t.status} = 'disabled'))`,
    ),
    check(
      'collection_runs_status_check',
      sql`${t.status} IN ('succeeded','failed','disabled')
    AND CASE ${t.status}
      WHEN 'failed' THEN ${t.failure} IS NOT NULL AND ${t.failure} <> 'missing_key'
      WHEN 'disabled' THEN ${t.failure} IS NULL OR ${t.failure} = 'missing_key'
      ELSE ${t.failure} IS NULL END
    AND (${t.failure} IS NULL OR ${t.failure} IN (${sql.raw(COLLECTION_FAILURES.map((v) => `'${v}'`).join(', '))}))
    AND ${t.itemCount} >= 0 AND ${t.skippedCount} >= 0
    AND (${t.status} = 'succeeded' OR (${t.itemCount} = 0 AND ${t.skippedCount} = 0))`,
    ),
  ],
);

/** First observation of one normalised URL. No body column or unstructured JSON (M15-Q4). */
export const collectedItems = pgTable(
  'collected_items',
  {
    id: uuid().primaryKey().defaultRandom(),
    sourceId: integer().references(() => allowedSources.id, { onDelete: 'restrict' }),
    sourceKind: varchar({ length: 12, enum: ['official', 'wire', 'admin'] }).notNull(),
    sourceName: varchar({ length: 60 }).notNull(),
    url: varchar({ length: 2048 }).notNull(),
    canonicalUrl: varchar({ length: 2048 }).notNull(),
    title: varchar({ length: 300 }).notNull(),
    titleFingerprint: varchar({ length: 64 }).notNull(),
    sourceCategoryId: integer(),
    excerpt: varchar({ length: 160 }).notNull(),
    fingerprint: varchar({ length: 64 }).notNull(),
    // A credit after the excerpt still identifies a reprint the next morning.
    wire: text(),
    publishedAt: timestampTz().notNull(),
    collectedAt: timestampTz().notNull().defaultNow(),
  },
  (t) => [
    unique('collected_items_canonical_url_key').on(t.canonicalUrl),
    index('collected_items_source_idx').on(t.sourceId, desc(t.collectedAt)),
    index('collected_items_fingerprint_idx').on(t.fingerprint),
    index('collected_items_published_idx').on(t.publishedAt),
    check(
      'collected_items_source_check',
      sql`(${t.sourceKind} = 'admin' AND ${t.sourceId} IS NULL AND ${t.sourceName} = '관리자 입력')
    OR (${t.sourceKind} IN ('official','wire') AND ${t.sourceId} IS NOT NULL AND length(${t.sourceName}) > 0)`,
    ),
    check(
      'collected_items_evidence_check',
      sql`${t.fingerprint} ~ '^[0-9a-f]{64}$' AND ${t.titleFingerprint} ~ '^[0-9a-f]{64}$'
    AND length(${t.title}) > 0
    AND ${t.url} ~ '^https?://' AND ${t.canonicalUrl} ~ '^https?://' AND octet_length(${t.canonicalUrl}) <= 2048`,
    ),
  ],
);

/** Each observation keeps its own origin through the run, even if another source first
 * supplied the same URL. A new fingerprint does not replace the first observation. */
export const collectionObservations = pgTable(
  'collection_observations',
  {
    runId: uuid()
      .notNull()
      .references(() => collectionRuns.id, { onDelete: 'restrict' }),
    itemId: uuid()
      .notNull()
      .references(() => collectedItems.id, { onDelete: 'restrict' }),
    fingerprint: varchar({ length: 64 }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.itemId] }),
    index('collection_observations_item_idx').on(t.itemId),
    check('collection_observations_hash_check', sql`${t.fingerprint} ~ '^[0-9a-f]{64}$'`),
  ],
);
