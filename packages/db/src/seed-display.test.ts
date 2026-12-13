import { and, asc, count, eq } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { openScheduledMarket } from './market-open.js';
import { transitionMarket } from './market-transitions.js';
import {
  adminActions,
  approvalRequests,
  marketEvents,
  marketLiquidityVersions,
  marketMakerOpenAttempts,
  marketRuleVersions,
  marketSources,
  marketTags,
  markets,
  notifications,
  profiles,
  tags,
} from './schema/index.js';
import { seedDisplayMarkets } from './seed-display.js';
import { SEED_DISPLAY_MIN_LEAD_MS } from './seed-display-markets.js';
import { SEED_MARKETS, type SeedMarket, seedScheduledOpenAt } from './seed-markets.js';
import {
  SEED_DRAFT_PAYLOAD,
  isSeedDraftEvent,
  isSeedDraftMarket,
  isSeedScheduledMarket,
  seedDraftContentEditedSql,
  seedDraftEventSql,
  seedDraftOpenMovedSql,
} from './seed-scheduled.js';
import { seedMarketsInsertable } from './seed-writes.js';
import {
  createAdminDraftMarket,
  createMarket,
  createCategory,
  createSeedDraftMarket,
  createSeedScheduledMarket,
  createUser,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { clockTimestamp, lockMarket } from './tx-helpers.js';

/**
 * The seed's display list step (ADR-0210, ADR-0211; drafts since ADR-0227) in process, against the
 * test database, on a synthetic list of a few markets — seed.test.ts runs the CLI with the shipped
 * SEED_DISPLAY_MARKETS: the insert (`seedDisplayMarkets`) — a seed draft, what the row and its
 * record are, the skips, the re-run that touches nothing, the database in use it inserts nothing
 * into — that such a draft opens nowhere, and the gate the CLI reads before the market steps
 * (`seedMarketsInsertable`): which databases get the seed's markets and which none.
 */

const DAY_MS = 24 * 60 * 60 * 1_000;

/** `seed` with the slug `slug` and every instant moved by one offset so its close is `closeAt`. */
function shifted(seed: SeedMarket, slug: string, closeAt: Date): SeedMarket {
  const delta = closeAt.getTime() - Date.parse(seed.closeAt);
  const move = (instant: string) => new Date(Date.parse(instant) + delta).toISOString();
  return {
    ...seed,
    slug,
    closeAt: move(seed.closeAt),
    eventDeadline: move(seed.eventDeadline),
    scheduledAnnouncementAt:
      seed.scheduledAnnouncementAt === null ? null : move(seed.scheduledAnnouncementAt),
    scheduledJudgementAt: move(seed.scheduledJudgementAt),
  };
}

/** Two SEED_MARKETS entries of different categories, one with 대체 출처, one with none. */
const WITH_FALLBACK = SEED_MARKETS.find((seed) => seed.fallbackSources.length > 0)!;
const WITHOUT_FALLBACK = SEED_MARKETS.find(
  (seed) => seed.fallbackSources.length === 0 && seed.category !== WITH_FALLBACK.category,
)!;
/**
 * A third category, which `beforeEach` makes with a sub-category under it: an entry filed under
 * it is skipped, as one under a category not in the tree at all is (`seedMarketCategoryIds`,
 * ADR-0231).
 */
const MISSING_LEAF = SEED_MARKETS.find(
  (seed) => seed.category !== WITH_FALLBACK.category && seed.category !== WITHOUT_FALLBACK.category,
)!;

const summary = (
  inserted: number,
  existed: number,
  closeSoon: number,
  noCategory: number,
  inUse = 0,
) =>
  `[db:seed] display markets (ADR-0227, drafts): ${String(inserted)} inserted, ${String(existed)} already existed, ${String(closeSoon)} skipped (close within a day), ${String(noCategory)} skipped (category not in the tree), ${String(inUse)} not inserted (the database holds markets past the seed's drafts)`;

describe.skipIf(!hasTestDb())('the seed list as drafts (ADR-0227, docker test profile)', () => {
  let t: TestDb;
  let adminId: string;
  let lines: string[];
  /** The category of each test entry by slug — top-level, none under it — made by `beforeEach`. */
  let leaves: Map<string, number>;

  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
    adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    leaves = new Map();
    for (const slug of new Set([WITH_FALLBACK.category, WITHOUT_FALLBACK.category])) {
      leaves.set(slug, (await createCategory(t.db, { slug })).id);
    }
    // The orphan's category is there, but with a sub-category: no market of the seed goes on it.
    const taken = await createCategory(t.db, { slug: MISSING_LEAF.category });
    await createCategory(t.db, { parentId: taken.id });
    lines = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const now = () => clockTimestamp(t.db);
  const marketRow = async (id: string) =>
    (await t.db.select().from(markets).where(eq(markets.id, id)))[0]!;
  const bySlug = async (slug: string) =>
    (await t.db.select().from(markets).where(eq(markets.slug, slug)))[0];
  const eventsOf = (id: string) =>
    t.db.select().from(marketEvents).where(eq(marketEvents.marketId, id)).orderBy(marketEvents.id);
  const rows = async (table: PgTable) => (await t.db.select({ n: count() }).from(table))[0]!.n;
  /** What a run could write beside the markets, their events, sources and tags. */
  const sideRecords = async () => ({
    approvals: await rows(approvalRequests),
    adminActions: await rows(adminActions),
    ruleVersions: await rows(marketRuleVersions),
    liquidityVersions: await rows(marketLiquidityVersions),
    notifications: await rows(notifications),
    openAttempts: await rows(marketMakerOpenAttempts),
  });
  const NO_SIDE_RECORDS = {
    approvals: 0,
    adminActions: 0,
    ruleVersions: 0,
    liquidityVersions: 0,
    notifications: 0,
    openAttempts: 0,
  };
  /** The test list: two to insert, one closing within a day, one whose category has a child. */
  async function list() {
    const clock = await now();
    return {
      a: shifted(WITH_FALLBACK, 'display-test-a', new Date(clock.getTime() + 30 * DAY_MS)),
      b: shifted(WITHOUT_FALLBACK, 'display-test-b', new Date(clock.getTime() + 60 * DAY_MS)),
      soon: shifted(
        WITH_FALLBACK,
        'display-test-soon',
        new Date(clock.getTime() + SEED_DISPLAY_MIN_LEAD_MS - 60_000),
      ),
      orphan: shifted(MISSING_LEAF, 'display-test-orphan', new Date(clock.getTime() + 30 * DAY_MS)),
    };
  }

  /** The `market_update` record an admin PATCH of `id` leaves, `before` and `after` as given. */
  async function recordUpdate(
    id: string,
    before: Record<string, unknown>,
    after: Record<string, unknown>,
  ) {
    await t.db.insert(adminActions).values({
      adminId,
      type: 'market_update',
      targetType: 'market',
      targetId: id,
      payload: { before, after },
    });
  }

  describe('the display insert', () => {
    it('inserts each new entry as a seed draft, public to nobody, with no review or liquidity', async () => {
      const { a, b, soon, orphan } = await list();

      const before = await now();
      const counts = await seedDisplayMarkets(t.db, adminId, [a, soon, b, orphan]);
      const after = await now();

      expect(counts).toEqual({ inserted: 2, existed: 0, closeSoon: 1, noCategory: 1, inUse: 0 });
      expect(lines).toEqual([summary(2, 0, 1, 1)]);
      expect(await bySlug(soon.slug)).toBeUndefined();
      expect(await bySlug(orphan.slug)).toBeUndefined();
      for (const seed of [a, b]) {
        const row = (await bySlug(seed.slug))!;
        expect(row).toMatchObject({
          title: seed.title,
          description: seed.description,
          yesCondition: seed.yesCondition,
          noCondition: seed.noCondition,
          eventDeadline: new Date(seed.eventDeadline),
          fallbackCondition: seed.fallbackCondition,
          longDelayDays: seed.longDelayDays,
          delayHandling: seed.delayHandling,
          categoryId: leaves.get(seed.category),
          status: 'draft',
          openAt: null,
          closeAt: new Date(seed.closeAt),
          scheduledAnnouncementAt:
            seed.scheduledAnnouncementAt === null ? null : new Date(seed.scheduledAnnouncementAt),
          scheduledJudgementAt: new Date(seed.scheduledJudgementAt),
          judgementTimeZone: seed.judgementTimeZone,
          currentLiquidityVersion: null,
          openedLiquidityVersion: null,
          ruleVersion: null,
          priceProtectionTicks: null,
          leadCloseGapMinutes: null,
          lastPrice: null,
          volumeCoin: 0n,
          tradeCount: 0,
          createdBy: adminId,
          // The seed's content, its first 내용 버전 (#399), under the seed's exemption (M15-D40),
          // and no 담당 관리자 (#401): its approval names the approving admin.
          contentVersion: 1,
          legacyOpenItems: true,
          assignedAdminId: null,
        });
        // The scheduled open as `seedMarkets` writes a draft's: the run's clock, to the minute.
        const opens = [before, after].map((clock) =>
          seedScheduledOpenAt(new Date(seed.closeAt), clock).getTime(),
        );
        expect(row.scheduledOpenAt!.getTime()).toBeGreaterThanOrEqual(opens[0]!);
        expect(row.scheduledOpenAt!.getTime()).toBeLessThanOrEqual(opens[1]!);
        expect(row.updatedAt).toEqual(row.createdAt);
        const events = await eventsOf(row.id);
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
          id: row.statusEventId,
          type: 'created',
          actorId: adminId,
          fromStatus: null,
          toStatus: 'draft',
          payload: { ...SEED_DRAFT_PAYLOAD },
          createdAt: row.createdAt,
        });
        expect(await isSeedDraftMarket(t.db, row)).toBe(true);
        expect(await isSeedScheduledMarket(t.db, row)).toBe(false);
        const sources = await t.db
          .select({
            priority: marketSources.priority,
            name: marketSources.name,
            url: marketSources.url,
          })
          .from(marketSources)
          .where(eq(marketSources.marketId, row.id))
          .orderBy(asc(marketSources.priority));
        expect(sources).toEqual(
          [seed.primarySource, ...seed.fallbackSources].map((source, priority) => ({
            priority,
            name: source.name,
            url: source.url,
          })),
        );
        const linked = await t.db
          .select({ name: tags.name })
          .from(marketTags)
          .innerJoin(tags, eq(tags.id, marketTags.tagId))
          .where(eq(marketTags.marketId, row.id))
          .orderBy(asc(marketTags.position));
        expect(linked.map((tag) => tag.name)).toEqual([...seed.tags]);
      }
      expect(await sideRecords()).toEqual(NO_SIDE_RECORDS);
      // Nothing of the run is in a status a member sees (N07 §1, M15-D15).
      expect(
        (await t.db.select({ status: markets.status }).from(markets)).map((r) => r.status),
      ).toEqual(['draft', 'draft']);
    });

    it('touches nothing on a re-run, nor a market under one of its slugs made otherwise', async () => {
      const { a, b } = await list();
      // An admin's own market already under b's slug: counted as existing and left as it is.
      const taken = await createMarket(t.db, { createdBy: adminId, slug: b.slug, status: 'draft' });
      await seedDisplayMarkets(t.db, adminId, [a, b]);
      expect(lines).toEqual([summary(1, 1, 0, 0)]);
      const inserted = (await bySlug(a.slug))!;
      const before = {
        markets: await t.db.select().from(markets).orderBy(markets.id),
        events: await t.db.select().from(marketEvents).orderBy(marketEvents.id),
        sources: await rows(marketSources),
        tags: await rows(marketTags),
      };

      expect(await seedDisplayMarkets(t.db, adminId, [a, b])).toEqual({
        inserted: 0,
        existed: 2,
        closeSoon: 0,
        noCategory: 0,
        inUse: 0,
      });

      expect(lines.at(-1)).toBe(summary(0, 2, 0, 0));
      expect({
        markets: await t.db.select().from(markets).orderBy(markets.id),
        events: await t.db.select().from(marketEvents).orderBy(marketEvents.id),
        sources: await rows(marketSources),
        tags: await rows(marketTags),
      }).toEqual(before);
      expect((await marketRow(taken.id)).status).toBe('draft');
      expect((await marketRow(inserted.id)).status).toBe('draft');
    });

    it('inserts nothing into a database in use, every missing entry counted once (ADR-0227)', async () => {
      const { a, b, soon, orphan } = await list();
      await seedDisplayMarkets(t.db, adminId, [a]);
      const before = {
        markets: await t.db.select().from(markets).orderBy(markets.id),
        events: await rows(marketEvents),
        sources: await rows(marketSources),
        tags: await rows(marketTags),
      };

      expect(
        await seedDisplayMarkets(t.db, adminId, [a, b, soon, orphan], { insert: false }),
      ).toEqual({ inserted: 0, existed: 1, closeSoon: 0, noCategory: 0, inUse: 3 });

      expect(lines.at(-1)).toBe(summary(0, 1, 0, 0, 3));
      expect({
        markets: await t.db.select().from(markets).orderBy(markets.id),
        events: await rows(marketEvents),
        sources: await rows(marketSources),
        tags: await rows(marketTags),
      }).toEqual(before);
      expect(await sideRecords()).toEqual(NO_SIDE_RECORDS);
    });

    it('writes one summary line for an empty list, and nothing else', async () => {
      expect(await seedDisplayMarkets(t.db, adminId, [])).toEqual({
        inserted: 0,
        existed: 0,
        closeSoon: 0,
        noCategory: 0,
        inUse: 0,
      });
      expect(lines).toEqual([summary(0, 0, 0, 0)]);
      expect(await rows(markets)).toBe(0);
    });

    it('judges the day by the database clock, not the runner’s (ADR-0027)', async () => {
      const clock = await now();
      const edge = shifted(
        WITH_FALLBACK,
        'display-test-edge',
        new Date(clock.getTime() + DAY_MS + 60_000),
      );
      const soon = shifted(
        WITH_FALLBACK,
        'display-test-soon',
        new Date(clock.getTime() + DAY_MS - 60_000),
      );
      vi.useFakeTimers({ toFake: ['Date'] });
      // The runner two days ahead: a close a day and a minute after the database clock goes in.
      vi.setSystemTime(clock.getTime() + 2 * DAY_MS);
      expect(await seedDisplayMarkets(t.db, adminId, [edge])).toMatchObject({ inserted: 1 });
      // Its scheduled open is the database clock's minute, not the runner's.
      const row = (await bySlug(edge.slug))!;
      expect(row.scheduledOpenAt!.getTime()).toBeLessThanOrEqual((await now()).getTime());
      // The runner two days behind: a close a minute short of a day after it stays out.
      vi.setSystemTime(clock.getTime() - 2 * DAY_MS);
      expect(await seedDisplayMarkets(t.db, adminId, [soon])).toMatchObject({
        inserted: 0,
        closeSoon: 1,
      });
    });

    it('refuses a literal it must not write before writing any entry', async () => {
      const { a, b } = await list();
      await expect(
        seedDisplayMarkets(t.db, adminId, [a, { ...b, closeAt: 'not a date' }]),
      ).rejects.toThrow(`[db:seed] market ${b.slug}: closeAt "not a date" is not a date`);
      await expect(
        seedDisplayMarkets(t.db, adminId, [a, { ...b, tags: [' 공백 ', '태그'] }]),
      ).rejects.toThrow(/tags .* are not valid/);
      expect(await rows(markets)).toBe(0);
    });

    it('refuses a run whose admin lost the role', async () => {
      const { a } = await list();
      await t.asOwner(`UPDATE profiles SET role = 'user' WHERE user_id = $1`, [adminId]);
      await expect(seedDisplayMarkets(t.db, adminId, [a])).rejects.toThrow(
        '[db:seed] market creator no longer holds the admin role',
      );
      expect(await rows(markets)).toBe(0);
      expect(
        (await t.db.select().from(profiles).where(eq(profiles.userId, adminId)))[0]!.role,
      ).toBe('user');
    });
  });

  describe('what keeps an inserted draft from members and the bot', () => {
    it('is never opened at its scheduled open, nor moved past the review by any event', async () => {
      const { a } = await list();
      await seedDisplayMarkets(t.db, adminId, [a]);
      const row = (await bySlug(a.slug))!;
      // The open takes SCHEDULED alone: a draft is not one, whatever its scheduled open.
      const result = await t.db.transaction(async (tx) =>
        openScheduledMarket(tx, {
          market: row,
          now: await clockTimestamp(tx),
          actorId: null,
          source: 'job',
        }),
      );
      expect(result).toMatchObject({ opened: false });
      // ADR-0210's promotion edge is gone (ADR-0227): even its own event is refused.
      await expect(
        t.db.transaction(async (tx) => {
          await lockMarket(tx, row.id);
          return transitionMarket(tx, {
            marketId: row.id,
            from: 'draft',
            to: 'scheduled',
            type: 'seed_scheduled',
            actorId: adminId,
            at: await clockTimestamp(tx),
          });
        }),
      ).rejects.toThrow('Market cannot go from draft to scheduled');
      expect(await sideRecords()).toEqual(NO_SIDE_RECORDS);
      expect(await marketRow(row.id)).toMatchObject({ status: 'draft', openAt: null });
      expect(await eventsOf(row.id)).toHaveLength(1);
    });
  });

  describe('a seed draft told apart (isSeedDraftEvent, isSeedDraftMarket, ADR-0227)', () => {
    it('is the seed’s created into a draft alone: never the admin create’s, whose body has no source', async () => {
      const fields = { type: 'created', fromStatus: null, toStatus: 'draft' as const };
      expect(isSeedDraftEvent({ ...fields, payload: { ...SEED_DRAFT_PAYLOAD } })).toBe(true);
      for (const payload of [
        { title: '운영자 시장', slug: 'admin-made' },
        { source: 'SEED' },
        { source: 'job' },
        null,
      ]) {
        expect(isSeedDraftEvent({ ...fields, payload }), JSON.stringify(payload)).toBe(false);
      }
      expect(
        isSeedDraftEvent({ ...fields, toStatus: 'scheduled', payload: { ...SEED_DRAFT_PAYLOAD } }),
      ).toBe(false);

      const seed = await createSeedDraftMarket(t.db, { createdBy: adminId });
      const own = await createAdminDraftMarket(t.db, { createdBy: adminId });
      expect(await isSeedDraftMarket(t.db, seed)).toBe(true);
      expect(await isSeedDraftMarket(t.db, own)).toBe(false);
      // The SQL form over the status event selects the same market.
      const found = await t.db
        .select({ id: markets.id })
        .from(markets)
        .innerJoin(
          marketEvents,
          and(eq(marketEvents.id, markets.statusEventId), eq(marketEvents.marketId, markets.id)),
        )
        .where(seedDraftEventSql(marketEvents));
      expect(found.map((row) => row.id)).toEqual([seed.id]);
    });

    it('is no longer the tool’s once an admin moved its scheduled open, though its 내용 버전 is 1', async () => {
      const moved = await createSeedDraftMarket(t.db, { createdBy: adminId });
      const filed = await createSeedDraftMarket(t.db, { createdBy: adminId });
      const at = moved.scheduledOpenAt!.toISOString();
      const later = new Date(moved.scheduledOpenAt!.getTime() + DAY_MS).toISOString();
      // A PATCH of the scheduled open (no 내용 버전 item, ADR-0220) and one of the category alone.
      await recordUpdate(moved.id, { scheduledOpenAt: at }, { scheduledOpenAt: later });
      await recordUpdate(
        filed.id,
        { scheduledOpenAt: at, categoryId: 1 },
        { scheduledOpenAt: at, categoryId: 2 },
      );
      expect(await isSeedDraftMarket(t.db, await marketRow(moved.id))).toBe(false);
      expect(await isSeedDraftMarket(t.db, await marketRow(filed.id))).toBe(true);
      // The SQL form, in a WHERE as the bulk tool's list reads it.
      const openMoved = async (id: string) =>
        (
          await t.db
            .select({ id: markets.id })
            .from(markets)
            .where(and(eq(markets.id, id), seedDraftOpenMovedSql(markets.id)))
        ).length === 1;
      expect(await openMoved(moved.id)).toBe(true);
      expect(await openMoved(filed.id)).toBe(false);
    });

    it('is no longer the tool’s once an edit before 내용 버전 changed its content or liquidity, though its version is 1 (migration 0089)', async () => {
      // A database upgraded across 0089: an edit before it moved no version (ADR-0220).
      const titled = await createSeedDraftMarket(t.db, { createdBy: adminId });
      const ruled = await createSeedDraftMarket(t.db, { createdBy: adminId });
      const funded = await createSeedDraftMarket(t.db, { createdBy: adminId });
      const tagged = await createSeedDraftMarket(t.db, { createdBy: adminId });
      await recordUpdate(
        titled.id,
        { title: '시드 제목', slug: 'a' },
        { title: '고친 제목', slug: 'a' },
      );
      await recordUpdate(
        ruled.id,
        { closeAt: '2027-01-01T00:00:00.000Z', primarySource: { name: '갑', url: 'https://a.kr' } },
        { closeAt: '2027-01-01T00:00:00.000Z', primarySource: { name: '을', url: 'https://a.kr' } },
      );
      // The tags, the slug and the 담당 관리자 are no version item; a liquidity record, as the
      // API writes one, has no `before` or `after`.
      await recordUpdate(
        tagged.id,
        { title: '시드 제목', tags: ['가'], slug: 'b', assignedAdminId: null },
        { title: '시드 제목', tags: ['가', '나'], slug: 'c', assignedAdminId: adminId },
      );
      await t.db.insert(adminActions).values({
        adminId,
        type: 'market_update',
        targetType: 'market',
        targetId: tagged.id,
        payload: { liquidity: { beforeVersion: null, afterVersion: 1 } },
      });
      // The history and its pointer commit together (migration 0067's deferred check).
      const at = await now();
      await t.db.transaction(async (tx) => {
        await tx.insert(marketLiquidityVersions).values({
          marketId: funded.id,
          version: 1,
          budgetCoin: 10_000n,
          maxLossCoin: 5_000n,
          b: 100,
          levels: 3,
          quantity: 10,
          safetyTicks: 1,
          reason: '내용 버전 전의 유동성 설정',
          createdBy: adminId,
          createdAt: at,
        });
        await tx
          .update(markets)
          .set({ currentLiquidityVersion: 1 })
          .where(eq(markets.id, funded.id));
      });
      const drafts = await Promise.all(
        [titled, ruled, funded, tagged].map((market) => marketRow(market.id)),
      );
      expect(drafts.map((row) => row.contentVersion)).toEqual([1, 1, 1, 1]);
      expect(await Promise.all(drafts.map((row) => isSeedDraftMarket(t.db, row)))).toEqual([
        false,
        false,
        false,
        true,
      ]);
      // The SQL form, in a WHERE as the bulk tool's list reads it.
      const edited = await t.db
        .select({ id: markets.id })
        .from(markets)
        .where(seedDraftContentEditedSql(markets.id));
      expect(edited.map((row) => row.id).sort()).toEqual([titled.id, ruled.id].sort());
    });
  });

  describe('the gate of the market steps (seedMarketsInsertable, ADR-0227)', () => {
    it('opens for an empty database and one holding the seed’s own drafts alone', async () => {
      expect(await seedMarketsInsertable(t.db)).toBe(true);
      const { a } = await list();
      await seedDisplayMarkets(t.db, adminId, [a]);
      await createSeedDraftMarket(t.db, { createdBy: adminId });
      // A seed draft an admin edited is still a draft nobody sees.
      const edited = await createSeedDraftMarket(t.db, { createdBy: adminId });
      await t.db.update(markets).set({ contentVersion: 2 }).where(eq(markets.id, edited.id));
      expect(await isSeedDraftMarket(t.db, await marketRow(edited.id))).toBe(false);
      expect(await seedMarketsInsertable(t.db)).toBe(true);
    });

    it('shuts for any market past the seed’s drafts: the deployed site’s, an admin’s, a reviewed one', async () => {
      const cases: (() => Promise<unknown>)[] = [
        // An admin's own draft, with no status event (`createMarket`) and as the admin create
        // writes it: a `created` to a draft like the seed's, its payload the body (no `source`).
        () => createMarket(t.db, { createdBy: adminId, status: 'draft' }),
        () => createAdminDraftMarket(t.db, { createdBy: adminId }),
        // A seed 개장 예정 market of a seed before ADR-0227, either shape.
        () => createSeedScheduledMarket(t.db, { createdBy: adminId }),
        () => createSeedScheduledMarket(t.db, { createdBy: adminId, shape: 'promoted' }),
        // Opened, as ADR-0214 opened the deployed site's 547 (no status event in the factory).
        () => createMarket(t.db, { createdBy: adminId, status: 'open' }),
        // A seed draft submitted for review since: its status event is no longer the seed's.
        async () => {
          const draft = await createSeedDraftMarket(t.db, { createdBy: adminId });
          await t.db.transaction(async (tx) => {
            await lockMarket(tx, draft.id);
            await transitionMarket(tx, {
              marketId: draft.id,
              from: 'draft',
              to: 'review',
              type: 'submitted',
              actorId: adminId,
              at: await clockTimestamp(tx),
            });
          });
        },
      ];
      for (const [index, make] of cases.entries()) {
        await t.reset();
        adminId = (await createUser(t.db, { role: 'admin' })).user.id;
        await createSeedDraftMarket(t.db, { createdBy: adminId });
        expect(await seedMarketsInsertable(t.db), `case ${String(index)}`).toBe(true);
        await make();
        expect(await seedMarketsInsertable(t.db), `case ${String(index)}`).toBe(false);
      }
    });
  });
});
