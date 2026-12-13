// The seed's display list step (ADR-0210, ADR-0211; drafts since ADR-0227), apart from the CLI
// entry seed.ts, which runs at import: its main block calls it after `seedMarkets`, and the tests
// call it on the test database.
import { eq, inArray } from 'drizzle-orm';
import type { Db } from './client.js';
import type { MarketRowWrite } from './market-stats.js';
import { marketCreationTimestamp } from './role-boundary.js';
import { SEED_DISPLAY_MARKETS, seedDisplayInsertable } from './seed-display-markets.js';
import { type SeedMarket, seedScheduledOpenAt } from './seed-markets.js';
import { SEED_DRAFT_PAYLOAD } from './seed-scheduled.js';
import {
  type Tx,
  assertSeedMarketLiteral,
  dbNow,
  insertSeedSources,
  insertSeedTags,
  lockSeed,
  seedMarketCategoryIds,
  seedRuleColumns,
  seedTimeColumns,
} from './seed-writes.js';
import { marketEvents, markets, profiles } from './schema/index.js';

/** Refuses a run whose actor lost the admin role since `seedAdmins` (as `seedMarkets` does). */
async function assertSeedAdmin(tx: Tx, adminId: string): Promise<void> {
  const [creator] = await tx
    .select({ role: profiles.role })
    .from(profiles)
    .where(eq(profiles.userId, adminId));
  if (creator?.role !== 'admin') {
    throw new Error('[db:seed] market creator no longer holds the admin role');
  }
}

/** What one `seedDisplayMarkets` run did with its list, as its summary line counts it. */
export interface SeedDisplayCounts {
  inserted: number;
  /** The slug exists: left exactly as it is, whatever happened to it (insert-only). */
  existed: number;
  /** Its close is not more than SEED_DISPLAY_MIN_LEAD_MS after the run's clock. */
  closeSoon: number;
  /** Its category is not in the tree as a top-level one with no sub-category (ADR-0231). */
  noCategory: number;
  /**
   * Not inserted because the database holds markets past the seed's drafts
   * (`seedMarketsInsertable`, ADR-0227): a deploy's seed adds no market to a database in use.
   */
  inUse: number;
}

/** Options of a `seedDisplayMarkets` run. */
export interface SeedDisplayOptions {
  /**
   * Whether a missing slug may be inserted (`seedMarketsInsertable`, read once by the caller before
   * the market steps, ADR-0227). Default true: a test's own list on its own database.
   */
  insert?: boolean;
}

/**
 * Inserts the seed's display list (ADR-0210, the markets of ADR-0211) as drafts (ADR-0227; M15-D15
 * '시드의 미검수 공개 없앰'): each `list` entry whose slug is new, whose close is more than a day after
 * the run's database clock (`seedDisplayInsertable`) and whose category is in the tree as a
 * top-level one with no sub-category (`seedMarketCategoryIds`, ADR-0231) is inserted in one
 * transaction under the seed lock, exactly as `seedMarkets` (seed.ts) inserts a SEED_MARKETS
 * draft: the market row with its rule items and times — the scheduled open the run's clock floored
 * to the minute (`seedScheduledOpenAt`), `legacy_open_items` true (M15-D40) and no 담당 관리자 — its
 * sources, its tags and one `created` event (actor the seed admin, from none to `draft`, payload
 * SEED_DRAFT_PAYLOAD) that its `status_event_id` names. A draft is public to nobody: no member
 * list, no detail, no bot. It opens only once an admin approves it — one at a time, or with the
 * bulk tool (ADR-0213, widened to the seed's drafts by ADR-0227). No approval request, admin
 * record, job, publish or notice is written.
 *
 * Insert-only: one read of the slugs up front, so a re-run inserts nothing and costs that one
 * query; a market whose slug exists — whatever happened to it — is never touched, and the slug is
 * read again under the lock. Nothing at all is inserted unless `options.insert` (default true): the
 * CLI passes false for a database that holds markets past the seed's drafts (ADR-0227). Unlike
 * SEED_MARKETS (A-M3-31) a close within a day is skipped: no admin could approve it in time (the
 * bulk tool wants two days, ADR-0213 I-2). A category not in the tree so is skipped too, as
 * `seedMarkets` skips one. One summary line, no line per market (the deploy's seed output
 * goes through SSM, which caps a stream at 24,000 characters).
 */
export async function seedDisplayMarkets(
  db: Db,
  adminId: string,
  list: readonly SeedMarket[] = SEED_DISPLAY_MARKETS,
  options: SeedDisplayOptions = {},
): Promise<SeedDisplayCounts> {
  for (const seed of list) assertSeedMarketLiteral(seed);
  const counts: SeedDisplayCounts = {
    inserted: 0,
    existed: 0,
    closeSoon: 0,
    noCategory: 0,
    inUse: 0,
  };
  const slugs = list.map((seed) => seed.slug);
  const existing = new Set(
    slugs.length === 0
      ? []
      : (
          await db.select({ slug: markets.slug }).from(markets).where(inArray(markets.slug, slugs))
        ).map((row) => row.slug),
  );
  const missing = list.filter((seed) => !existing.has(seed.slug));
  counts.existed = list.length - missing.length;
  if (missing.length > 0 && options.insert === false) {
    counts.inUse = missing.length;
  } else if (missing.length > 0) {
    const categoryIds = await seedMarketCategoryIds(db);
    // One read of the database clock for the whole run (ADR-0027), as `seedMarkets` reads it.
    const now = await dbNow(db);
    for (const seed of missing) {
      const closeAt = new Date(seed.closeAt);
      if (!seedDisplayInsertable(closeAt, now)) {
        counts.closeSoon++;
        continue;
      }
      const categoryId = categoryIds.get(seed.category);
      if (categoryId === undefined) {
        counts.noCategory++;
        continue;
      }
      // Typed, not only its helper: the stats-writer guard pins `...times` by its text (#121).
      const times: MarketRowWrite = seedTimeColumns(seed, seedScheduledOpenAt(closeAt, now));
      const inserted = await db.transaction(async (tx) => {
        await lockSeed(tx);
        const [taken] = await tx
          .select({ id: markets.id })
          .from(markets)
          .where(eq(markets.slug, seed.slug));
        if (taken) return false;
        const createdAt = await marketCreationTimestamp(tx);
        await assertSeedAdmin(tx, adminId);
        // `last_price` (NULL: no fill yet), the statistics, the liquidity versions, the rule
        // version, the 가격 보호 폭, the lead-close gap and the 내용 버전 (1) are column defaults.
        const [market] = await tx
          .insert(markets)
          .values({
            slug: seed.slug,
            title: seed.title,
            description: seed.description,
            ...seedRuleColumns(seed),
            // Seed data: the open items as they stood before #400 (M15-D40, ADR-0221).
            legacyOpenItems: true,
            categoryId,
            status: 'draft',
            openAt: null,
            closeAt,
            ...times,
            createdBy: adminId,
            createdAt,
            updatedAt: createdAt,
          })
          .returning({ id: markets.id });
        if (!market) throw new Error(`[db:seed] market ${seed.slug}: insert returned no row`);
        await insertSeedSources(tx, market.id, seed);
        await insertSeedTags(tx, market.id, seed.tags);
        const [created] = await tx
          .insert(marketEvents)
          .values({
            marketId: market.id,
            type: 'created',
            actorId: adminId,
            toStatus: 'draft',
            payload: { ...SEED_DRAFT_PAYLOAD },
            createdAt,
          })
          .returning({ id: marketEvents.id });
        if (!created) throw new Error(`[db:seed] market ${seed.slug}: event returned no row`);
        // The status key every transition writes (M5): this event put the row in `draft`, and it
        // is what tells the market as the seed's draft (`isSeedDraftEvent`).
        await tx
          .update(markets)
          .set({ statusEventId: created.id, updatedAt: createdAt })
          .where(eq(markets.id, market.id));
        return true;
      });
      if (inserted) counts.inserted++;
      else counts.existed++;
    }
  }
  console.log(
    `[db:seed] display markets (ADR-0227, drafts): ${String(counts.inserted)} inserted, ${String(
      counts.existed,
    )} already existed, ${String(counts.closeSoon)} skipped (close within a day), ${String(
      counts.noCategory,
    )} skipped (category not in the tree), ${String(
      counts.inUse,
    )} not inserted (the database holds markets past the seed's drafts)`,
  );
  return counts;
}
