// The seed's 개장 예정 steps (ADR-0210), apart from the CLI entry seed.ts, which runs at import:
// its main block calls them after `seedMarkets`, and the tests call them on the test database.
import { and, asc, count, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Db } from './client.js';
import type { MarketRowWrite } from './market-stats.js';
import { transitionMarket } from './market-transitions.js';
import { marketCreationTimestamp } from './role-boundary.js';
import { SEED_DISPLAY_MARKETS, seedDisplayInsertable } from './seed-display-markets.js';
import { SEED_MARKETS, type SeedMarket } from './seed-markets.js';
import { SEED_SCHEDULED_PAYLOAD } from './seed-scheduled.js';
import {
  type Tx,
  assertSeedMarketLiteral,
  dbNow,
  insertSeedSources,
  insertSeedTags,
  lockSeed,
  seedLeafCategoryIds,
  seedRuleColumns,
  seedTimeColumns,
} from './seed-writes.js';
import { lockMarket } from './tx-helpers.js';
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
  /** Its leaf is not in the operators' tree. */
  noCategory: number;
}

/**
 * Inserts the seed's 개장 예정 markets (ADR-0210; the owner's "Seed them already approved",
 * 2026-12-05): each `list` entry whose slug is new, whose close is more than a day after the run's
 * database clock (`seedDisplayInsertable`) and whose leaf is in the tree goes straight into
 * SCHEDULED — public from the commit, no admin click — in one transaction under the seed lock: the
 * market row with its rule items and times, its sources, its tags and one `created` event (actor
 * the seed admin, from none to `scheduled`, payload SEED_SCHEDULED_PAYLOAD) that its
 * `status_event_id` names, as `seedMarkets` writes a draft. The row has no scheduled open, no
 * liquidity version (the INSERT trigger of migration 0073 refuses one anyway), no rule version, no
 * 가격 보호 폭 and no lead-close gap; no approval request, admin record, job, publish or notice is
 * written. So it cannot open as seeded: a liquidity version needs a draft, and a null scheduled
 * open never comes (`openScheduledMarket`). The worker takes it down to a draft at its close
 * (`withdrawSeedScheduledMarket`).
 *
 * Insert-only: one read of the slugs up front, so a re-run inserts nothing and costs that one
 * query; a market whose slug exists — withdrawn, sent back, cancelled or approved again since — is
 * never touched, and the slug is read again under the lock. Unlike SEED_MARKETS (A-M3-31) a close
 * within a day is skipped: the worker would take it down almost at once. A leaf the operators kept
 * out of the tree is skipped too, as `seedMarkets` skips one. One summary line, no line per market
 * (the deploy's seed output goes through SSM, which caps a stream at 24,000 characters).
 */
export async function seedDisplayMarkets(
  db: Db,
  adminId: string,
  list: readonly SeedMarket[] = SEED_DISPLAY_MARKETS,
): Promise<SeedDisplayCounts> {
  for (const seed of list) assertSeedMarketLiteral(seed);
  const counts: SeedDisplayCounts = { inserted: 0, existed: 0, closeSoon: 0, noCategory: 0 };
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
  if (missing.length > 0) {
    const categoryIds = await seedLeafCategoryIds(db);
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
      const times: MarketRowWrite = seedTimeColumns(seed, null);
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
        // version, the 가격 보호 폭 and the lead-close gap are column defaults: NULL or 0.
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
            status: 'scheduled',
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
            toStatus: 'scheduled',
            payload: { ...SEED_SCHEDULED_PAYLOAD },
            createdAt,
          })
          .returning({ id: marketEvents.id });
        if (!created) throw new Error(`[db:seed] market ${seed.slug}: event returned no row`);
        // The status key every transition writes (M5): this event put the row in `scheduled`, and
        // it is what tells the market as the seed's (`isSeedScheduledEvent`).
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
    `[db:seed] display markets (ADR-0210, 개장 예정): ${String(counts.inserted)} inserted, ${String(
      counts.existed,
    )} already existed, ${String(counts.closeSoon)} skipped (close within a day), ${String(
      counts.noCategory,
    )} skipped (category not in the tree)`,
  );
  return counts;
}

/** What one `promoteSeedDrafts` run did, as its summary line counts it. */
export interface SeedPromotionCounts {
  promoted: number;
  /**
   * The seed's markets present but not promoted by this run: touched, closing within a day, or no
   * draft — one an earlier run promoted included, so a later deploy's line reads 0 and all of them.
   */
  left: number;
}

/** The status event of a seed draft, as the promotion reads it. */
const statusEvent = alias(marketEvents, 'status_event');

/**
 * A seed draft no one has touched (ADR-0210), over `markets` joined to its status event as
 * `status_event`: still a draft; its status event the seed's own insert — `created`, from none to
 * `draft`, payload `source` 'seed' (the admin create's payload is its body, which has no `source`)
 * — and the market no other `market_events` row at all (no edit of its rules, submission, 반려 or
 * 되돌리기); no `approval_requests` row about it; no `admin_actions` row naming it, as its target or
 * anywhere in its payload (an edit, a liquidity setting, a link, news); and no liquidity version
 * or 가격 보호 폭. The category is not asked: the public list shows a market whatever its
 * category's state, and so does this.
 */
function untouchedSeedDraft(): SQL {
  const marketId = sql`${markets.id}::text`;
  return and(
    eq(markets.status, 'draft'),
    isNull(markets.currentLiquidityVersion),
    isNull(markets.openedLiquidityVersion),
    isNull(markets.priceProtectionTicks),
    eq(statusEvent.marketId, markets.id),
    eq(statusEvent.type, 'created'),
    isNull(statusEvent.fromStatus),
    eq(statusEvent.toStatus, 'draft'),
    sql`${statusEvent.payload} ->> 'source' = 'seed'`,
    sql`NOT EXISTS (SELECT 1 FROM market_events other
                     WHERE other.market_id = ${markets.id} AND other.id <> ${statusEvent.id})`,
    sql`NOT EXISTS (SELECT 1 FROM approval_requests request
                     WHERE request.target_type = 'market' AND request.target_id = ${marketId})`,
    sql`NOT EXISTS (SELECT 1 FROM admin_actions action
                     WHERE (action.target_type = 'market' AND action.target_id = ${marketId})
                        OR jsonb_path_exists(action.payload, '$.** ? (@ == $id)',
                                             jsonb_build_object('id', ${marketId})))`,
  )!;
}

/**
 * Makes the seed's own untouched drafts public as 개장 예정 (ADR-0210; the owner's "Upload all",
 * 2026-12-06, read as every market the project has prepared): each `seeds` market that is an
 * untouched seed draft (`untouchedSeedDraft`) and closes more than a day after the database clock
 * (`seedDisplayInsertable`, the display insert's rule) moves draft → scheduled by
 * `transitionMarket` — type `seed_scheduled`, actor the seed admin as on its `created`, payload
 * SEED_SCHEDULED_PAYLOAD — with its scheduled open and lead-close gap cleared. It then has what a
 * display market has: no liquidity version, no scheduled open, no review record, so it cannot open
 * as seeded, and the worker takes it down at its close. The edge is the seed's alone
 * (MARKET_LIFECYCLE_TRANSITIONS).
 *
 * One plain read finds the candidates; each is checked again in its own transaction under the seed
 * lock, then the market lock (which the submission, the liquidity setting and the review take
 * first) and its row FOR UPDATE (which every admin write of a market takes — the PATCH takes only
 * this one), so an edit, a submission or a liquidity setting that committed meanwhile is seen and
 * the draft stays — with the clock read after them. The row lock is what holds against the PATCH:
 * drop it and an edited draft could be promoted. Never touched again once it is not an untouched
 * draft: a market withdrawn, sent back or edited has another status event or other events, and a
 * promoted one is no draft (`seedMarkets` leaves it alone, its scheduled open never refilled). No
 * admin record, notice, job or publish. One summary line.
 */
export async function promoteSeedDrafts(
  db: Db,
  adminId: string,
  seeds: readonly SeedMarket[] = SEED_MARKETS,
): Promise<SeedPromotionCounts> {
  const slugs = seeds.map((seed) => seed.slug);
  const counts: SeedPromotionCounts = { promoted: 0, left: 0 };
  if (slugs.length > 0) {
    const now = await dbNow(db);
    const [present] = await db
      .select({ n: count() })
      .from(markets)
      .where(inArray(markets.slug, slugs));
    const candidates = await db
      .select({ id: markets.id, closeAt: markets.closeAt })
      .from(markets)
      .innerJoin(statusEvent, eq(statusEvent.id, markets.statusEventId))
      .where(and(inArray(markets.slug, slugs), untouchedSeedDraft()))
      .orderBy(asc(markets.closeAt), asc(markets.id));
    for (const candidate of candidates) {
      if (!seedDisplayInsertable(candidate.closeAt, now)) continue;
      const promoted = await db.transaction(async (tx) => {
        await lockSeed(tx);
        await lockMarket(tx, candidate.id);
        const [row] = await tx
          .select({ id: markets.id })
          .from(markets)
          .where(eq(markets.id, candidate.id))
          .for('update');
        if (!row) return false;
        // A statement after the locks: every admin write of the market that committed while this
        // waited on either of them (the PATCH holds the row alone) is in its snapshot.
        const [untouched] = await tx
          .select({ closeAt: markets.closeAt })
          .from(markets)
          .innerJoin(statusEvent, eq(statusEvent.id, markets.statusEventId))
          .where(and(eq(markets.id, candidate.id), untouchedSeedDraft()));
        if (!untouched) return false;
        // After the role lock, as a creation's instant: sorts after the seed admin's grant.
        const at = await marketCreationTimestamp(tx);
        await assertSeedAdmin(tx, adminId);
        if (!seedDisplayInsertable(untouched.closeAt, at)) return false;
        await transitionMarket(tx, {
          marketId: candidate.id,
          from: 'draft',
          to: 'scheduled',
          type: 'seed_scheduled',
          actorId: adminId,
          payload: { ...SEED_SCHEDULED_PAYLOAD },
          at,
          set: { scheduledOpenAt: null, leadCloseGapMinutes: null },
        });
        return true;
      });
      if (promoted) counts.promoted++;
    }
    counts.left = (present?.n ?? 0) - counts.promoted;
  }
  console.log(
    `[db:seed] seed drafts shown as 개장 예정 (ADR-0210): ${String(counts.promoted)} promoted, ${String(
      counts.left,
    )} not promoted (touched by an admin, close within a day, or not a draft)`,
  );
  return counts;
}
