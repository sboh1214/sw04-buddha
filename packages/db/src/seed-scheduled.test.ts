import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { count, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { allocateMarketMakerInitial } from './market-maker-allocation.js';
import { setMarketLiquidity } from './market-liquidity.js';
import { transitionMarket } from './market-transitions.js';
import {
  adminActions,
  approvalRequests,
  marketEvents,
  markets,
  notifications,
} from './schema/index.js';
import {
  SEED_SCHEDULED_PAYLOAD,
  SEED_WITHDRAWN_PAYLOAD,
  isSeedDraftEvent,
  isSeedScheduledEvent,
  isSeedScheduledMarket,
  seedScheduledEventSql,
  withdrawSeedScheduledMarket,
  type SeedScheduledEventFields,
} from './seed-scheduled.js';
import {
  createMarket,
  createScheduledMarket,
  createSeedScheduledMarket,
  createUser,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { passMarketClose } from './test/orders.js';
import { waitForLockWaiter } from './test/wait.js';
import { clockTimestamp, lockMarket } from './tx-helpers.js';

/**
 * 시드 개장 예정 시장 (ADR-0210): how one is told — its status event the seed's own, in either of
 * its two shapes — and the worker's withdraw at its close (`withdrawSeedScheduledMarket`), against
 * the test database: the seed row alone, only once its close has come, the one transition of two
 * racing runs, the record it leaves, and the allocation backstop that keeps a seed status event
 * from ever opening a market.
 */

const event = (fields: Partial<SeedScheduledEventFields>): SeedScheduledEventFields => ({
  type: 'created',
  fromStatus: null,
  toStatus: 'scheduled',
  payload: { ...SEED_SCHEDULED_PAYLOAD },
  ...fields,
});

describe('the seed status event (ADR-0210)', () => {
  it('is the seed created into SCHEDULED or its seed_scheduled from a draft', () => {
    expect(isSeedScheduledEvent(event({}))).toBe(true);
    expect(isSeedScheduledEvent(event({ type: 'seed_scheduled', fromStatus: 'draft' }))).toBe(true);
    // `source` alone is what tells it: the decision is only a reference.
    expect(isSeedScheduledEvent(event({ payload: { source: 'seed' } }))).toBe(true);
  });

  it('is no other event: the drafts, the API create, the review and the later moves', () => {
    const others: SeedScheduledEventFields[] = [
      // The seed's own drafts (seedMarkets) and the admin create: `created` to a draft.
      event({ toStatus: 'draft', payload: { source: 'seed' } }),
      event({ toStatus: 'draft', payload: { slug: 'admin-made', title: '운영자 시장' } }),
      // Into SCHEDULED by anything but the seed.
      event({ payload: null }),
      event({ payload: { source: 'job' } }),
      event({ payload: { source: 'SEED' } }),
      event({
        type: 'approved',
        fromStatus: 'review',
        payload: { approvalId: 'a', source: 'seed' },
      }),
      event({ type: 'seed_scheduled', fromStatus: 'review' }),
      event({ type: 'seed_scheduled', fromStatus: null }),
      event({ type: 'created', fromStatus: 'draft' }),
      // The moves that end it.
      event({
        type: 'seed_withdrawn',
        fromStatus: 'scheduled',
        toStatus: 'draft',
        payload: { ...SEED_WITHDRAWN_PAYLOAD },
      }),
      event({
        type: 'reverted',
        fromStatus: 'scheduled',
        toStatus: 'draft',
        payload: { approvalId: null, reason: '규칙을 고친다', source: 'seed' },
      }),
      event({ type: 'cancelled', fromStatus: 'scheduled', toStatus: 'cancelled' }),
    ];
    for (const other of others)
      expect(isSeedScheduledEvent(other), JSON.stringify(other)).toBe(false);
  });

  it('has payloads that name the decision, the withdraw as the job', () => {
    expect(SEED_SCHEDULED_PAYLOAD).toEqual({ source: 'seed', decision: 'ADR-0210' });
    expect(SEED_WITHDRAWN_PAYLOAD).toEqual({
      source: 'job',
      reason: 'close_passed',
      decision: 'ADR-0210',
    });
  });

  it('keeps a generated draft out of both seed paths (ADR-0246)', () => {
    const generated = event({
      toStatus: 'draft',
      payload: { runId: 'run', issueId: 'issue', primarySource: { name: 'seed' } },
    });
    expect(isSeedDraftEvent(generated)).toBe(false);
    expect(isSeedScheduledEvent(generated)).toBe(false);
  });
});

/**
 * The writers of the events that tell a seed 개장 예정 market (ADR-0210): `created` into anything
 * but a draft, and `seed_scheduled`, came from a seed before ADR-0227 alone and come from no writer
 * since (M15-D15: the seed inserts drafts), and `seed_withdrawn` from the withdraw alone — so
 * `isSeedScheduledEvent` cannot match a row another writer left, nor a new one.
 */
describe('the writers of the seed events (ADR-0210, ADR-0227)', () => {
  const root = fileURLToPath(new URL('../../..', import.meta.url));
  function sources(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', 'dist', '.next', '.turbo', 'coverage'].includes(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) out.push(...sources(path));
      else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(path);
    }
    return out;
  }
  const files = ['apps/api/src', 'apps/worker/src', 'packages/db/src']
    .flatMap((dir) => sources(join(root, dir)))
    .filter((path) => !path.includes(`${join('packages', 'db', 'src', 'test')}${sep}`));
  const writing = (pattern: RegExp) =>
    files
      .filter((path) => pattern.test(readFileSync(path, 'utf8')))
      .map((path) => relative(root, path).split('\\').join('/'))
      .sort();

  const generation = 'packages/db/src/draft-settlement.ts';
  const seriesDraft = 'packages/db/src/series-draft.ts';
  const draftWriters = [
    'apps/api/src/markets/market-admin.service.ts',
    generation,
    'packages/db/src/seed-display.ts',
    'packages/db/src/seed.ts',
    seriesDraft,
  ];

  it('writes created in admin create, generation and seed, seed_scheduled nowhere', () => {
    expect(writing(/type: 'created'/)).toEqual(draftWriters);
    expect(writing(/type: 'seed_scheduled'/)).toEqual([]);
    expect(writing(/type: 'seed_withdrawn'/)).toEqual(['packages/db/src/seed-scheduled.ts']);
  });

  it('inserts no market SCHEDULED (ADR-0227, ADR-0246)', () => {
    expect(writing(/toStatus: 'scheduled'/)).toEqual([]);
    expect(writing(/toStatus: 'draft'/)).toEqual(draftWriters);
  });

  it.each([generation, seriesDraft])(
    'links one generated draft to its own non-seed event in %s',
    (file) => {
      const source = readFileSync(join(root, file), 'utf8');
      const writes = source.match(/\.(?:insert|update|delete)\((?:markets|marketEvents)\)[^;]*;/g);
      expect(writes).toHaveLength(3);
      const [draft, created, link] = writes!;
      expect(draft).toContain('.insert(markets)');
      expect(draft).toContain("status: 'draft'");
      expect(draft).toContain('openAt: null');
      expect(draft).toContain('createdBy: actor');
      expect(created).toContain('.insert(marketEvents)');
      expect(created).toContain("type: 'created'");
      expect(created).toContain("toStatus: 'draft'");
      expect(created).toContain('actorId: actor');
      if (file === generation) {
        expect(created).toContain('issueId: attempt.issueId');
        expect(created).toContain('runId,');
      } else {
        expect(created).toContain('seriesId: row.id');
        expect(created).toContain('occurrenceId: period.id');
        expect(created).toContain('ruleVersion: period.ruleVersion');
      }
      expect(created).not.toMatch(/\bsource\b|SEED_DRAFT_PAYLOAD/);
      expect(link).toContain('.update(markets)');
      expect(link).toContain('statusEventId: event!.id');
      expect(link).toContain('.where(eq(markets.id, marketId))');
      expect(link).not.toMatch(/\bstatus\s*:/);
    },
  );
});

describe.skipIf(!hasTestDb())('the seed 개장 예정 market (ADR-0210, docker test profile)', () => {
  let t: TestDb;
  let adminId: string;

  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
    adminId = (await createUser(t.db, { role: 'admin' })).user.id;
  });

  const marketRow = async (id: string) =>
    (await t.db.select().from(markets).where(eq(markets.id, id)))[0]!;
  const eventsOf = (id: string) =>
    t.db.select().from(marketEvents).where(eq(marketEvents.marketId, id)).orderBy(marketEvents.id);
  const withdraw = (id: string) => t.db.transaction((tx) => withdrawSeedScheduledMarket(tx, id));
  /** A seed 개장 예정 market whose close has passed: what the worker's scan takes. */
  async function lapsed(shape: 'created' | 'promoted' = 'created') {
    const row = await createSeedScheduledMarket(t.db, { createdBy: adminId, shape });
    await passMarketClose(t.db, row.id);
    return marketRow(row.id);
  }
  /** Every table a withdraw could write besides the market's own rows. */
  const others = async () => ({
    notifications: (await t.db.select({ n: count() }).from(notifications))[0]!.n,
    adminActions: (await t.db.select({ n: count() }).from(adminActions))[0]!.n,
    approvals: (await t.db.select({ n: count() }).from(approvalRequests))[0]!.n,
  });

  describe('told by its status event', () => {
    it('is the seed row of either shape, and no approved, draft or withdrawn market', async () => {
      const inserted = await createSeedScheduledMarket(t.db, { createdBy: adminId });
      const promoted = await createSeedScheduledMarket(t.db, {
        createdBy: adminId,
        shape: 'promoted',
      });
      const { market: approved } = await createScheduledMarket(t.db, {
        createdBy: adminId,
        scheduledOpenAt: new Date(Date.now() + 60 * 60 * 1_000),
      });
      const draft = await createMarket(t.db, { createdBy: adminId, status: 'draft' });
      // A row SCHEDULED with no status event at all (createMarket's): never a seed one.
      const bare = await createMarket(t.db, { createdBy: adminId, status: 'scheduled' });

      expect(inserted.status).toBe('scheduled');
      expect(inserted.scheduledOpenAt).toBeNull();
      expect(promoted.status).toBe('scheduled');
      expect(promoted.scheduledOpenAt).toBeNull();
      expect((await eventsOf(promoted.id)).map((e) => [e.type, e.fromStatus, e.toStatus])).toEqual([
        ['created', null, 'draft'],
        ['seed_scheduled', 'draft', 'scheduled'],
      ]);
      for (const row of [inserted, promoted])
        expect(await isSeedScheduledMarket(t.db, row)).toBe(true);
      for (const row of [approved, draft, bare])
        expect(await isSeedScheduledMarket(t.db, row)).toBe(false);

      // The SQL form selects the same markets.
      const found = await t.db
        .select({ id: markets.id })
        .from(markets)
        .innerJoin(marketEvents, eq(marketEvents.id, markets.statusEventId))
        .where(seedScheduledEventSql());
      expect(found.map((row) => row.id).sort()).toEqual([inserted.id, promoted.id].sort());

      // Withdrawn, it is a draft like any other.
      await passMarketClose(t.db, inserted.id);
      expect((await withdraw(inserted.id)).withdrawn).toBe(true);
      expect(await isSeedScheduledMarket(t.db, await marketRow(inserted.id))).toBe(false);
    });

    it('reads the status event of the market it is asked about alone', async () => {
      const seed = await createSeedScheduledMarket(t.db, { createdBy: adminId });
      const { market: approved } = await createScheduledMarket(t.db, {
        createdBy: adminId,
        scheduledOpenAt: new Date(Date.now() + 60 * 60 * 1_000),
      });
      // Another market's seed event named as the status event: not this market's.
      expect(
        await isSeedScheduledMarket(t.db, { ...approved, statusEventId: seed.statusEventId }),
      ).toBe(false);
    });
  });

  describe('the withdraw at the close', () => {
    for (const shape of ['created', 'promoted'] as const) {
      it(`takes a ${shape} seed market whose close has passed back to a draft, by no one`, async () => {
        const row = await lapsed(shape);
        const before = await others();
        const eventsBefore = await eventsOf(row.id);

        const result = await withdraw(row.id);

        if (!result.withdrawn) throw new Error(`expected a withdraw, got ${result.reason}`);
        const after = await marketRow(row.id);
        expect(after.status).toBe('draft');
        expect(after.statusEventId).toBe(result.statusEventId);
        expect(after.updatedAt).toEqual(result.at);
        expect(after.scheduledOpenAt).toBeNull();
        expect(after.leadCloseGapMinutes).toBeNull();
        expect(after.openAt).toBeNull();
        expect(after.currentLiquidityVersion).toBeNull();
        expect(after.openedLiquidityVersion).toBeNull();
        expect(after.closeAt).toEqual(row.closeAt);
        const events = await eventsOf(row.id);
        expect(events).toHaveLength(eventsBefore.length + 1);
        expect(events.at(-1)).toMatchObject({
          id: result.statusEventId,
          type: 'seed_withdrawn',
          actorId: null,
          fromStatus: 'scheduled',
          toStatus: 'draft',
          payload: { ...SEED_WITHDRAWN_PAYLOAD },
          createdAt: result.at,
        });
        expect(result.at.getTime()).toBeGreaterThanOrEqual(row.closeAt.getTime());
        // No notice, no admin record, no review request.
        expect(await others()).toEqual(before);
      });
    }

    it('leaves a seed market whose close is still ahead, by the database clock', async () => {
      const row = await createSeedScheduledMarket(t.db, { createdBy: adminId });
      await passMarketClose(t.db, row.id, new Date((await clockTimestamp(t.db)).getTime() + 5_000));
      const before = await eventsOf(row.id);
      expect(await withdraw(row.id)).toEqual({ withdrawn: false, reason: 'not_due' });
      expect(await eventsOf(row.id)).toEqual(before);
      expect((await marketRow(row.id)).status).toBe('scheduled');
    });

    it('leaves an approved market past its close, and any market not SCHEDULED', async () => {
      const { market: approved } = await createScheduledMarket(t.db, {
        createdBy: adminId,
        scheduledOpenAt: new Date(Date.now() + 60 * 60 * 1_000),
      });
      await passMarketClose(t.db, approved.id);
      const draft = await createMarket(t.db, { createdBy: adminId, status: 'draft' });
      await passMarketClose(t.db, draft.id);
      const open = await createMarket(t.db, { createdBy: adminId, status: 'open' });
      await passMarketClose(t.db, open.id);
      const before = await t.db.select().from(markets).orderBy(markets.id);
      const eventsBefore = (await t.db.select({ n: count() }).from(marketEvents))[0]!.n;

      expect(await withdraw(approved.id)).toEqual({ withdrawn: false, reason: 'not_seed' });
      expect(await withdraw(draft.id)).toEqual({ withdrawn: false, reason: 'not_scheduled' });
      expect(await withdraw(open.id)).toEqual({ withdrawn: false, reason: 'not_scheduled' });

      expect(await t.db.select().from(markets).orderBy(markets.id)).toEqual(before);
      expect((await t.db.select({ n: count() }).from(marketEvents))[0]!.n).toBe(eventsBefore);
    });

    it('withdraws once: a second run finds a draft', async () => {
      const row = await lapsed();
      expect((await withdraw(row.id)).withdrawn).toBe(true);
      expect(await withdraw(row.id)).toEqual({ withdrawn: false, reason: 'not_scheduled' });
      expect(
        (await eventsOf(row.id)).filter((e) => e.type === 'seed_withdrawn').map((e) => e.toStatus),
      ).toEqual(['draft']);
    });

    it('throws for a market that does not exist', async () => {
      await expect(withdraw('00000000-0000-4000-8000-000000000000')).rejects.toThrow(/not found/);
    });

    it('serialises two runs at once on the market lock: one withdraws, the other finds a draft', async () => {
      const row = await lapsed();
      const holder = await t.db.$client.connect();
      try {
        await holder.query('BEGIN');
        await holder.query('SELECT pg_advisory_xact_lock(hashtext($1::uuid::text))', [row.id]);
        const runs = [withdraw(row.id), withdraw(row.id)];
        await waitForLockWaiter(holder, 'two withdraws', 2);
        await holder.query('ROLLBACK');
        const results = await Promise.all(runs);
        expect(results.filter((r) => r.withdrawn)).toHaveLength(1);
        expect(results.filter((r) => !r.withdrawn)).toEqual([
          { withdrawn: false, reason: 'not_scheduled' },
        ]);
      } finally {
        holder.release();
      }
      expect(
        (await eventsOf(row.id)).filter((e) => e.type === 'seed_withdrawn').map((e) => e.actorId),
      ).toEqual([null]);
    });

    it('waits for a 되돌리기 holding the lock and then finds a draft', async () => {
      const row = await lapsed();
      const reverted = t.db.transaction(async (tx) => {
        await lockMarket(tx, row.id);
        const run = withdraw(row.id);
        // The withdraw queues behind this transaction's market lock.
        const watcher = await t.db.$client.connect();
        try {
          await waitForLockWaiter(watcher, 'the withdraw', 1);
        } finally {
          watcher.release();
        }
        await transitionMarket(tx, {
          marketId: row.id,
          from: 'scheduled',
          to: 'draft',
          type: 'reverted',
          actorId: adminId,
          payload: { approvalId: null, reason: '규칙을 고친다' },
          at: await clockTimestamp(tx),
        });
        // Wrapped: a promise returned bare would be awaited before this transaction commits,
        // and the withdraw waits for that commit.
        return { run };
      });
      expect(await (await reverted).run).toEqual({ withdrawn: false, reason: 'not_scheduled' });
      expect((await eventsOf(row.id)).map((e) => e.type)).toEqual(['created', 'reverted']);
    });
  });

  describe('the allocation backstop', () => {
    it('allocates nothing to a market whose status event is the seed one, liquidity or not', async () => {
      // A draft with a liquidity version, moved into SCHEDULED by a seed-shaped event: what the
      // promotion of a seed before ADR-0227 never did (it took untouched drafts alone), written
      // here by hand (the lifecycle has no draft → scheduled edge since ADR-0227) to show that even
      // then the initial allocation, and so the open, refuses it.
      const draft = await createMarket(t.db, {
        createdBy: adminId,
        status: 'draft',
        scheduledOpenAt: null,
      });
      await t.db.transaction(async (tx) => {
        await tx
          .insert(marketEvents)
          .values({
            marketId: draft.id,
            type: 'created',
            actorId: adminId,
            toStatus: 'draft',
            payload: { source: 'seed' },
          })
          .returning({ id: marketEvents.id })
          .then(([created]) =>
            tx.update(markets).set({ statusEventId: created!.id }).where(eq(markets.id, draft.id)),
          );
        await setMarketLiquidity(tx, {
          marketId: draft.id,
          actorId: adminId,
          baseVersion: null,
          reason: '시험용 유동성 설정',
          settings: {
            budgetCoin: 10_000n,
            maxLossCoin: 5_000n,
            b: 100,
            levels: 3,
            quantity: 10,
            safetyTicks: 1,
          },
        });
        const at = await clockTimestamp(tx);
        const [promoted] = await tx
          .insert(marketEvents)
          .values({
            marketId: draft.id,
            type: 'seed_scheduled',
            actorId: adminId,
            fromStatus: 'draft',
            toStatus: 'scheduled',
            payload: { ...SEED_SCHEDULED_PAYLOAD },
            createdAt: at,
          })
          .returning({ id: marketEvents.id });
        await tx
          .update(markets)
          .set({ status: 'scheduled', statusEventId: promoted!.id, updatedAt: at })
          .where(eq(markets.id, draft.id));
      });
      const result = await t.db.transaction((tx) =>
        allocateMarketMakerInitial(tx, { marketId: draft.id, liquidityVersion: 1 }),
      );
      expect(result).toMatchObject({ outcome: 'unavailable', reason: 'approval_missing' });

      // The display insert's shape has no liquidity at all.
      const inserted = await createSeedScheduledMarket(t.db, { createdBy: adminId });
      const none = await t.db.transaction((tx) =>
        allocateMarketMakerInitial(tx, { marketId: inserted.id, liquidityVersion: 1 }),
      );
      expect(none).toMatchObject({ outcome: 'unavailable', reason: 'liquidity_missing' });
    });
  });
});
