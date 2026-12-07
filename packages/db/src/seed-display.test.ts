import { asc, count, eq, sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { openScheduledMarket } from './market-open.js';
import { setMarketLiquidity } from './market-liquidity.js';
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
import { promoteSeedDrafts, seedDisplayMarkets } from './seed-display.js';
import { SEED_DISPLAY_MIN_LEAD_MS } from './seed-display-markets.js';
import { SEED_MARKETS, type SeedMarket } from './seed-markets.js';
import {
  SEED_SCHEDULED_PAYLOAD,
  isSeedScheduledMarket,
  withdrawSeedScheduledMarket,
} from './seed-scheduled.js';
import {
  createApprovalRequest,
  createCategory,
  createMarket,
  createUser,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { passMarketClose } from './test/orders.js';
import { waitForLockWaiter } from './test/wait.js';
import { clockTimestamp } from './tx-helpers.js';

/**
 * The seed's 개장 예정 steps (ADR-0210) in process, against the test database, on a synthetic list
 * of a few markets — SEED_DISPLAY_MARKETS ships empty, and seed.test.ts runs the CLI with it: the
 * display insert (`seedDisplayMarkets`) — what the row and its record are, the skips, the re-run
 * that touches nothing — the database guards that keep such a row from opening, and the promotion
 * of untouched seed drafts (`promoteSeedDrafts`): which drafts it takes, which it leaves, and a
 * draft an admin edits while it waits.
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

/** Two SEED_MARKETS entries of different leaves, one with 대체 출처, one with none. */
const WITH_FALLBACK = SEED_MARKETS.find((seed) => seed.fallbackSources.length > 0)!;
const WITHOUT_FALLBACK = SEED_MARKETS.find(
  (seed) => seed.fallbackSources.length === 0 && seed.category !== WITH_FALLBACK.category,
)!;
/** A leaf slug no test below makes: an entry filed under it is skipped. */
const MISSING_LEAF = SEED_MARKETS.find(
  (seed) => seed.category !== WITH_FALLBACK.category && seed.category !== WITHOUT_FALLBACK.category,
)!;

const summary = (inserted: number, existed: number, closeSoon: number, noCategory: number) =>
  `[db:seed] display markets (ADR-0210, 개장 예정): ${String(inserted)} inserted, ${String(existed)} already existed, ${String(closeSoon)} skipped (close within a day), ${String(noCategory)} skipped (category not in the tree)`;
const promotionSummary = (promoted: number, left: number) =>
  `[db:seed] seed drafts shown as 개장 예정 (ADR-0210): ${String(promoted)} promoted, ${String(left)} not promoted (touched by an admin, close within a day, or not a draft)`;

/** The message of `error` and of every cause under it (a driver error wraps the server's). */
function messages(error: unknown): string {
  const out: string[] = [];
  for (let at: unknown = error; at instanceof Error; at = at.cause) out.push(at.message);
  return out.join(' / ');
}

describe.skipIf(!hasTestDb())('the seed 개장 예정 steps (ADR-0210, docker test profile)', () => {
  let t: TestDb;
  let adminId: string;
  let lines: string[];
  /** The leaf of each test entry by slug, made by `beforeEach`. */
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
      const parent = await createCategory(t.db);
      leaves.set(slug, (await createCategory(t.db, { slug, parentId: parent.id })).id);
    }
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
  /** The test list: two to insert, one closing within a day, one whose leaf is not in the tree. */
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

  describe('the display insert', () => {
    it('inserts each new entry SCHEDULED as the seed, with no review, liquidity or open', async () => {
      const { a, b, soon, orphan } = await list();

      const counts = await seedDisplayMarkets(t.db, adminId, [a, soon, b, orphan]);

      expect(counts).toEqual({ inserted: 2, existed: 0, closeSoon: 1, noCategory: 1 });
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
          status: 'scheduled',
          openAt: null,
          scheduledOpenAt: null,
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
        });
        expect(row.updatedAt).toEqual(row.createdAt);
        const events = await eventsOf(row.id);
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
          id: row.statusEventId,
          type: 'created',
          actorId: adminId,
          fromStatus: null,
          toStatus: 'scheduled',
          payload: { ...SEED_SCHEDULED_PAYLOAD },
          createdAt: row.createdAt,
        });
        expect(await isSeedScheduledMarket(t.db, row)).toBe(true);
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
    });

    it('touches nothing on a re-run, nor a market under one of its slugs made otherwise', async () => {
      const { a, b } = await list();
      // An admin's own market already under b's slug: counted as existing and left as it is.
      const taken = await createMarket(t.db, { createdBy: adminId, slug: b.slug, status: 'draft' });
      await seedDisplayMarkets(t.db, adminId, [a, b]);
      expect(lines).toEqual([summary(1, 1, 0, 0)]);
      // a, withdrawn at its close since, stays a draft.
      const inserted = (await bySlug(a.slug))!;
      await passMarketClose(t.db, inserted.id);
      await t.db.transaction((tx) => withdrawSeedScheduledMarket(tx, inserted.id));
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

    it('writes one summary line for an empty list, and nothing else', async () => {
      expect(await seedDisplayMarkets(t.db, adminId, [])).toEqual({
        inserted: 0,
        existed: 0,
        closeSoon: 0,
        noCategory: 0,
      });
      expect(lines).toEqual([summary(0, 0, 0, 0)]);
      expect(await rows(markets)).toBe(0);
      // And the shipped list, which is empty.
      await seedDisplayMarkets(t.db, adminId);
      expect(lines).toEqual([summary(0, 0, 0, 0), summary(0, 0, 0, 0)]);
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

  describe('the guards that keep an inserted row from opening', () => {
    async function inserted() {
      const { a } = await list();
      await seedDisplayMarkets(t.db, adminId, [a]);
      return (await bySlug(a.slug))!;
    }

    it('refuses a liquidity version on it, by the application and by the database', async () => {
      const row = await inserted();
      const settings = {
        budgetCoin: 10_000n,
        maxLossCoin: 5_000n,
        b: 100,
        levels: 3,
        quantity: 10,
        safetyTicks: 1,
      };
      await expect(
        t.db.transaction((tx) =>
          setMarketLiquidity(tx, {
            marketId: row.id,
            actorId: adminId,
            baseVersion: null,
            reason: '시험',
            settings,
          }),
        ),
      ).rejects.toMatchObject({ code: 'non_draft' });
      const direct = await t.db
        .insert(marketLiquidityVersions)
        .values({
          marketId: row.id,
          version: 1,
          budgetCoin: 10_000n,
          maxLossCoin: 5_000n,
          b: 100,
          levels: 3,
          quantity: 10,
          safetyTicks: 1,
          reason: '시험',
          createdBy: adminId,
          createdAt: new Date(),
        })
        .then(
          () => null,
          (error: unknown) => error,
        );
      expect(messages(direct)).toMatch('liquidity version requires the next draft version');
      expect(await rows(marketLiquidityVersions)).toBe(0);
    });

    it('refuses to make it OPEN without a liquidity version', async () => {
      const row = await inserted();
      const direct = await t.db
        .execute(
          sql`UPDATE markets SET status = 'open', open_at = clock_timestamp() WHERE id = ${row.id}`,
        )
        .then(
          () => null,
          (error: unknown) => error,
        );
      expect(messages(direct)).toMatch('scheduled open requires its current liquidity version');
      expect((await marketRow(row.id)).status).toBe('scheduled');
    });

    it('never opens it at a scheduled open, and records no open attempt', async () => {
      const row = await inserted();
      const result = await t.db.transaction(async (tx) =>
        openScheduledMarket(tx, {
          market: row,
          now: await clockTimestamp(tx),
          actorId: null,
          source: 'job',
        }),
      );
      expect(result).toEqual({ opened: false, reason: 'not_due' });
      expect(await sideRecords()).toEqual(NO_SIDE_RECORDS);
      expect((await marketRow(row.id)).status).toBe('scheduled');
    });
  });

  describe('the promotion of untouched seed drafts', () => {
    /** A draft as `seedMarkets` leaves it: its `created` event to a draft, payload `{source}`. */
    async function seedDraft(
      slug: string,
      closeAt: Date,
      payload: Record<string, unknown> = { source: 'seed' },
    ) {
      const row = await createMarket(t.db, {
        createdBy: adminId,
        categoryId: leaves.get(WITH_FALLBACK.category),
        slug,
        status: 'draft',
        closeAt,
        priceProtectionTicks: null,
        leadCloseGapMinutes: 30,
      });
      const [created] = await t.db
        .insert(marketEvents)
        .values({
          marketId: row.id,
          type: 'created',
          actorId: adminId,
          toStatus: 'draft',
          payload,
          createdAt: row.createdAt,
        })
        .returning({ id: marketEvents.id });
      await t.db.update(markets).set({ statusEventId: created!.id }).where(eq(markets.id, row.id));
      return marketRow(row.id);
    }
    const ahead = async (days: number) => new Date((await now()).getTime() + days * DAY_MS);
    const seedsOf = (...slugs: string[]) =>
      slugs.map((slug) => ({ ...WITH_FALLBACK, slug }) satisfies SeedMarket);

    it('promotes the untouched drafts and leaves every touched one, the stale ones and the rest', async () => {
      const untouched = await seedDraft('seed-untouched', await ahead(30));
      const second = await seedDraft('seed-untouched-2', await ahead(40));
      const edited = await seedDraft('seed-edited', await ahead(30));
      await t.db.insert(marketEvents).values({
        marketId: edited.id,
        type: 'rules_edited',
        actorId: adminId,
        payload: {},
      });
      const recorded = await seedDraft('seed-recorded', await ahead(30));
      await t.db.insert(adminActions).values({
        adminId,
        type: 'market_update',
        targetType: 'market',
        targetId: recorded.id,
        payload: { before: {}, after: {} },
      });
      const named = await seedDraft('seed-named', await ahead(30));
      // Named in a record's payload alone, as a theme's link names its market.
      await t.db.insert(adminActions).values({
        adminId,
        type: 'theme_market_link',
        targetType: 'theme',
        targetId: '1',
        payload: { themeId: 1, marketId: named.id },
      });
      const reviewed = await seedDraft('seed-reviewed', await ahead(30));
      await createApprovalRequest(t.db, {
        kind: 'market_review',
        targetType: 'market',
        targetId: reviewed.id,
        payload: { title: reviewed.title },
        requestedBy: adminId,
        reason: '검수 요청',
      });
      const configured = await seedDraft('seed-configured', await ahead(30));
      await t.db.transaction((tx) =>
        setMarketLiquidity(tx, {
          marketId: configured.id,
          actorId: adminId,
          baseVersion: null,
          reason: '시험',
          settings: {
            budgetCoin: 10_000n,
            maxLossCoin: 5_000n,
            b: 100,
            levels: 3,
            quantity: 10,
            safetyTicks: 1,
          },
        }),
      );
      const protectedDraft = await seedDraft('seed-protected', await ahead(30));
      await t.db
        .update(markets)
        .set({ priceProtectionTicks: 5 })
        .where(eq(markets.id, protectedDraft.id));
      const adminMade = await seedDraft('seed-admin-made', await ahead(30), {
        slug: 'seed-admin-made',
        title: '운영자 시장',
      });
      const stale = await seedDraft('seed-stale', await ahead(0.5));
      const open = await createMarket(t.db, {
        createdBy: adminId,
        slug: 'seed-open',
        status: 'open',
      });
      // Not in the seeds' list: never asked about.
      const other = await seedDraft('not-a-seed', await ahead(30));
      const seeds = seedsOf(
        'seed-untouched',
        'seed-untouched-2',
        'seed-edited',
        'seed-recorded',
        'seed-named',
        'seed-reviewed',
        'seed-configured',
        'seed-protected',
        'seed-admin-made',
        'seed-stale',
        'seed-open',
        'seed-absent',
      );
      const sideBefore = await sideRecords();

      expect(await promoteSeedDrafts(t.db, adminId, seeds)).toEqual({ promoted: 2, left: 9 });

      expect(lines).toEqual([promotionSummary(2, 9)]);
      for (const draft of [untouched, second]) {
        const row = await marketRow(draft.id);
        expect(row).toMatchObject({
          status: 'scheduled',
          scheduledOpenAt: null,
          leadCloseGapMinutes: null,
          openAt: null,
          currentLiquidityVersion: null,
          priceProtectionTicks: null,
          closeAt: draft.closeAt,
        });
        const events = await eventsOf(draft.id);
        expect(events.map((e) => [e.type, e.fromStatus, e.toStatus, e.actorId])).toEqual([
          ['created', null, 'draft', adminId],
          ['seed_scheduled', 'draft', 'scheduled', adminId],
        ]);
        expect(events[1]).toMatchObject({
          id: row.statusEventId,
          payload: { ...SEED_SCHEDULED_PAYLOAD },
        });
        expect(row.updatedAt).toEqual(events[1]!.createdAt);
        expect(await isSeedScheduledMarket(t.db, row)).toBe(true);
      }
      for (const kept of [
        edited,
        recorded,
        named,
        reviewed,
        configured,
        protectedDraft,
        adminMade,
        stale,
        other,
      ])
        expect((await marketRow(kept.id)).status).toBe('draft');
      expect((await marketRow(open.id)).status).toBe('open');
      // No admin record, approval, notice or version of its own.
      expect(await sideRecords()).toEqual(sideBefore);

      // A re-run promotes nothing and writes no event.
      const eventsBefore = await rows(marketEvents);
      expect(await promoteSeedDrafts(t.db, adminId, seeds)).toEqual({ promoted: 0, left: 11 });
      expect(lines.at(-1)).toBe(promotionSummary(0, 11));
      expect(await rows(marketEvents)).toBe(eventsBefore);
    });

    it('never promotes a draft again once it was sent back or withdrawn', async () => {
      const draft = await seedDraft('seed-again', await ahead(30));
      const seeds = seedsOf('seed-again');
      expect((await promoteSeedDrafts(t.db, adminId, seeds)).promoted).toBe(1);
      await t.db.transaction(async (tx) =>
        transitionMarket(tx, {
          marketId: draft.id,
          from: 'scheduled',
          to: 'draft',
          type: 'reverted',
          actorId: adminId,
          payload: { approvalId: null, reason: '규칙을 고친다' },
          at: await clockTimestamp(tx),
        }),
      );
      expect(await promoteSeedDrafts(t.db, adminId, seeds)).toEqual({ promoted: 0, left: 1 });
      expect((await marketRow(draft.id)).status).toBe('draft');
    });

    it('judges the day by the database clock, not the runner’s (ADR-0027)', async () => {
      const clock = await now();
      const edge = await seedDraft('seed-edge', new Date(clock.getTime() + DAY_MS + 60_000));
      const soon = await seedDraft('seed-soon', new Date(clock.getTime() + DAY_MS - 60_000));
      vi.useFakeTimers({ toFake: ['Date'] });
      // The runner two days ahead (both closes in its past) and then two days behind (both more
      // than a day in its future): the database clock alone promotes the one and leaves the other.
      vi.setSystemTime(clock.getTime() + 2 * DAY_MS);
      expect(await promoteSeedDrafts(t.db, adminId, seedsOf('seed-edge'))).toEqual({
        promoted: 1,
        left: 0,
      });
      vi.setSystemTime(clock.getTime() - 2 * DAY_MS);
      expect(await promoteSeedDrafts(t.db, adminId, seedsOf('seed-soon'))).toEqual({
        promoted: 0,
        left: 1,
      });
      expect((await marketRow(edge.id)).status).toBe('scheduled');
      expect((await marketRow(soon.id)).status).toBe('draft');
    });

    it('writes one summary line for an empty list', async () => {
      await seedDraft('seed-untouched', await ahead(30));
      expect(await promoteSeedDrafts(t.db, adminId, [])).toEqual({ promoted: 0, left: 0 });
      expect(lines).toEqual([promotionSummary(0, 0)]);
      expect((await t.db.select().from(markets))[0]!.status).toBe('draft');
    });

    it('leaves a draft an admin edits while it waits on the market lock', async () => {
      const draft = await seedDraft('seed-racing', await ahead(30));
      const holder = await t.db.$client.connect();
      try {
        await holder.query('BEGIN');
        await holder.query('SELECT pg_advisory_xact_lock(hashtext($1::uuid::text))', [draft.id]);
        const run = promoteSeedDrafts(t.db, adminId, seedsOf('seed-racing'));
        await waitForLockWaiter(holder, 'the promotion', 1);
        // The admin's edit commits while the promotion waits: its record names the market.
        await holder.query(
          `INSERT INTO admin_actions (admin_id, type, target_type, target_id, payload)
             VALUES ($1, 'market_update', 'market', $2, '{"before":{},"after":{}}')`,
          [adminId, draft.id],
        );
        await holder.query('COMMIT');
        expect(await run).toEqual({ promoted: 0, left: 1 });
      } finally {
        holder.release();
      }
      expect((await marketRow(draft.id)).status).toBe('draft');
      expect((await eventsOf(draft.id)).map((e) => e.type)).toEqual(['created']);
    });

    it('leaves a draft an admin PATCHes while it waits on the row lock alone', async () => {
      // The PATCH (`MarketAdminService.update`) takes the row FOR UPDATE and never the market
      // lock: the promotion's own FOR UPDATE is what makes it wait for that edit.
      const draft = await seedDraft('seed-patched', await ahead(30));
      const holder = await t.db.$client.connect();
      try {
        await holder.query('BEGIN');
        await holder.query('SELECT id FROM markets WHERE id = $1 FOR UPDATE', [draft.id]);
        const run = promoteSeedDrafts(t.db, adminId, seedsOf('seed-patched'));
        await waitForLockWaiter(holder, 'the promotion', 1);
        await holder.query(`UPDATE markets SET title = '고친 제목' WHERE id = $1`, [draft.id]);
        await holder.query(
          `INSERT INTO admin_actions (admin_id, type, target_type, target_id, payload)
             VALUES ($1, 'market_update', 'market', $2, '{"before":{},"after":{}}')`,
          [adminId, draft.id],
        );
        await holder.query('COMMIT');
        expect(await run).toEqual({ promoted: 0, left: 1 });
      } finally {
        holder.release();
      }
      expect(await marketRow(draft.id)).toMatchObject({ status: 'draft', title: '고친 제목' });
      expect((await eventsOf(draft.id)).map((e) => e.type)).toEqual(['created']);
    });

    it('lets the API create be told from the seed by its payload alone', async () => {
      // The admin create's `created` payload is its body plus the slug: never `source`.
      const viaApi = await seedDraft('seed-via-api', await ahead(30), { slug: 'seed-via-api' });
      expect(await promoteSeedDrafts(t.db, adminId, seedsOf('seed-via-api'))).toEqual({
        promoted: 0,
        left: 1,
      });
      expect((await marketRow(viaApi.id)).status).toBe('draft');
    });
  });
});
