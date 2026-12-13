// The writes the seed's market steps share: the CLI's own `seedMarkets` (seed.ts) and the display
// list's drafts (seed-display.ts, ADR-0227), and the gate both read (`seedMarketsInsertable`).
// Apart from seed.ts because that file is the CLI entry and runs at import, so a test could not
// import the steps that use these.
import { MARKET_TAGS_MIN, marketTagsSchema, tagKey } from '@buddha/shared';
import { and, eq, inArray, isNull, notExists, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Db } from './client.js';
import type { MarketRowWrite } from './market-stats.js';
import type { SeedMarket } from './seed-markets.js';
import { seedDraftEventSql } from './seed-scheduled.js';
import { clockTimestamp } from './tx-helpers.js';
import {
  categories,
  marketEvents,
  marketSources,
  marketTags,
  markets,
  tags,
} from './schema/index.js';

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Serialises the steps that check before they insert. `charge_packages` has no natural key, so
 * two seeds racing on an empty table would both pass the existence check and both insert — a
 * doubled catalogue — and two admin inserts would end in a unique violation instead of a
 * no-op. Transaction-scoped: released at commit, or on any error, whichever comes first.
 */
const SEED_LOCK_KEY = 'buddha:seed';
export async function lockSeed(tx: Pick<Db, 'execute'>): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${SEED_LOCK_KEY}))`);
}

/**
 * The database clock (ADR-0027; `clockTimestamp` in tx-helpers.ts, which the API and the worker
 * share since M5): what the staleness report compares close times against. The seed runner and
 * Postgres are two machines — a Windows host and a Docker VM, most obviously — and every market
 * instant the seed leaves behind comes from the database (column defaults), so the report must
 * judge them on the same clock.
 */
export async function dbNow(tx: Pick<Db, 'execute'>): Promise<Date> {
  try {
    return await clockTimestamp(tx);
  } catch (error) {
    throw new Error('[db:seed] clock_timestamp() returned no value', { cause: error });
  }
}

/**
 * Whether the seed may insert its markets into this database (ADR-0227; M15-Q6 '재초기화 뒤부터'):
 * every market in it, if any, is one of the seed's own drafts — a DRAFT whose status event is the
 * seed's insert (`seedDraftEventSql`). So a fresh database and one a reset emptied (RESET.md) get
 * the seed's markets, and a seed that stopped half way finishes on its next run; a database that
 * holds any other market — a market submitted, approved, opened or closed, an admin's own draft, or
 * a market a seed before ADR-0227 made 개장 예정 (the deployed site's 547, ADR-0214) — gets no new
 * seed market from a deploy's seed, whatever slug it lacks. Read once by the CLI before the market
 * steps; a market with no status event (one made before M5) counts as past the seed's drafts.
 */
export async function seedMarketsInsertable(db: Pick<Db, 'select'>): Promise<boolean> {
  const [inUse] = await db
    .select({ id: markets.id })
    .from(markets)
    .leftJoin(
      marketEvents,
      and(eq(marketEvents.id, markets.statusEventId), eq(marketEvents.marketId, markets.id)),
    )
    .where(sql`(${and(eq(markets.status, 'draft'), seedDraftEventSql(marketEvents))}) IS NOT TRUE`)
    .limit(1);
  return inUse === undefined;
}

/**
 * Where a seed market is filed, by slug (ADR-0231): a top-level category with no sub-category
 * under it, hidden or not — the shape of every category of the seed's tree (SEED_CATEGORIES). The
 * seed inserts its markets into a database whose markets are its own drafts alone
 * (`seedMarketsInsertable`), which is a fresh or reset one whose tree the seed made, or one whose
 * seed stopped half way. A slug that names any other row — a top-level category with
 * sub-categories (the deployed site's legacy tree has 경제·문화·테크·정치 so, M15-Q6), or a
 * sub-category an operator gave the slug — is not here, and the market is skipped and reported
 * (`no-category`): a seed market never sits on a category that takes no new market (#17), nor on
 * an operator's leaf it was not written for.
 */
export async function seedMarketCategoryIds(db: Pick<Db, 'select'>): Promise<Map<string, number>> {
  const children = alias(categories, 'children');
  const rows = await db
    .select({ id: categories.id, slug: categories.slug })
    .from(categories)
    .where(
      and(
        isNull(categories.parentId),
        notExists(
          db.select({ id: children.id }).from(children).where(eq(children.parentId, categories.id)),
        ),
      ),
    );
  return new Map(rows.map((row) => [row.slug, row.id]));
}

/**
 * Refuses a seed market literal the seed must not write, before anything of it is: an instant
 * that is not a date, or tags the API would not take as written — the literal is the spelling a
 * tag the seed makes is stored with (#17), so it must be normalised already.
 */
export function assertSeedMarketLiteral(seed: SeedMarket): void {
  const instants = {
    closeAt: seed.closeAt,
    eventDeadline: seed.eventDeadline,
    scheduledAnnouncementAt: seed.scheduledAnnouncementAt,
    scheduledJudgementAt: seed.scheduledJudgementAt,
  };
  for (const [field, value] of Object.entries(instants)) {
    if (value !== null && Number.isNaN(Date.parse(value))) {
      throw new Error(`[db:seed] market ${seed.slug}: ${field} "${value}" is not a date`);
    }
  }
  const parsedTags = marketTagsSchema.safeParse(seed.tags);
  if (
    !parsedTags.success ||
    parsedTags.data.length < MARKET_TAGS_MIN ||
    parsedTags.data.some((name, index) => name !== seed.tags[index])
  ) {
    throw new Error(
      `[db:seed] market ${seed.slug}: tags ${JSON.stringify(seed.tags)} are not valid`,
    );
  }
}

/**
 * A seed market's tags, the way the admin create path writes them (`linkTags`, #17): each name a
 * tag already has (the same `name_key`, case ignored) links that tag, keeping the spelling it was
 * first made with; any other becomes a new tag — `ON CONFLICT (name_key) DO NOTHING`, then the
 * ids read back by key, so a tag another writer made meanwhile is linked rather than refused. The
 * new tags are inserted in key order, as the API inserts them, so a seed and an admin making the
 * same new tags at once wait on each other's index entries in one order and never in a cycle (a
 * deadlock would fail the deploy's seed or the admin's write). `position` is the order given,
 * 1..n. The market has no `market_tags` rows when this runs. Tags are never updated or deleted
 * (migration 0049).
 */
export async function insertSeedTags(
  tx: Tx,
  marketId: string,
  names: readonly string[],
): Promise<void> {
  const keys = names.map(tagKey);
  const inKeyOrder = names
    .map((name, index) => ({ name, key: keys[index]! }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  await tx
    .insert(tags)
    .values(inKeyOrder.map(({ name }) => ({ name })))
    .onConflictDoNothing({ target: tags.nameKey });
  const rows = await tx
    .select({ id: tags.id, nameKey: tags.nameKey })
    .from(tags)
    .where(inArray(tags.nameKey, keys));
  const ids = new Map(rows.map((row) => [row.nameKey, row.id]));
  await tx.insert(marketTags).values(
    keys.map((key, index) => {
      const tagId = ids.get(key);
      if (tagId === undefined) throw new Error(`[db:seed] tag "${key}": upsert left no row`);
      return { marketId, tagId, position: index + 1 };
    }),
  );
}

/**
 * A seed market's rule items (#23) as `markets` columns; its sources are `market_sources` rows
 * (`insertSeedSources`). 배경 is `description`, written apart: the fill in `seedMarkets` keeps one
 * a market already has.
 */
export function seedRuleColumns(seed: SeedMarket) {
  return {
    yesCondition: seed.yesCondition,
    noCondition: seed.noCondition,
    eventDeadline: new Date(seed.eventDeadline),
    fallbackCondition: seed.fallbackCondition,
    longDelayDays: seed.longDelayDays,
    delayHandling: seed.delayHandling,
  } satisfies MarketRowWrite;
}

/**
 * A seed market's sources, the way the admin create path writes them (#23): priority 0 the 1차
 * 출처, 1..n the 대체 출처 in the order given. The market has no `market_sources` row when this
 * runs.
 */
export async function insertSeedSources(tx: Tx, marketId: string, seed: SeedMarket): Promise<void> {
  await tx.insert(marketSources).values(
    [seed.primarySource, ...seed.fallbackSources].map((source, priority) => ({
      marketId,
      priority,
      name: source.name,
      url: source.url,
    })),
  );
}

/**
 * A seed market's times (#22, ADR-0098) as `markets` columns, beside its absolute `close_at`: the
 * scheduled open — the one both draft inserts compute for this run (`seedScheduledOpenAt`) — the
 * announcement ('없음' is null), the scheduled judgement and the judgement zone.
 */
export function seedTimeColumns(seed: SeedMarket, scheduledOpenAt: Date) {
  return {
    scheduledOpenAt,
    scheduledAnnouncementAt:
      seed.scheduledAnnouncementAt === null ? null : new Date(seed.scheduledAnnouncementAt),
    scheduledJudgementAt: new Date(seed.scheduledJudgementAt),
    judgementTimeZone: seed.judgementTimeZone,
  } satisfies MarketRowWrite;
}
