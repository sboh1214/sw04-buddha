import { randomUUID } from 'node:crypto';
import { lockAdminRoles, lockMarket, schema, type Db } from '@buddha/db';
import {
  completeOnboarding,
  createAdminDraftMarket,
  createCategory,
  createUser,
} from '@buddha/db/test';
import { DRAFT_REVIEW_PAGE_SIZE, draftReviewSchema, draftReviewsSchema } from '@buddha/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AdminGuard } from '../auth/admin.guard.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { generatedDraftFixture } from '../test/generated-draft.js';
import { hasTestInfra } from '../test/setup-env.js';
import { waitForLockWaiter } from '../test/wait.js';

const { adminActions, draftReviews, issueDraftRuns, markets, profiles } = schema;
const path = '/api/v1/admin/draft-reviews';
const origin = 'http://localhost:3000';
const start = { action: 'start', expectedRevision: 0 };
const reason = '교대 근무에 따라 담당자를 바꿉니다.';
const enteredAt = new Date('2026-09-01T07:00:00+09:00');
const urgentAt = new Date('2026-09-01T22:55:00+09:00');
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

describe.skipIf(!hasTestInfra)('draft review queues and non-exclusive assignment (#444)', () => {
  let t: TestApp;
  let actor: TestUser;
  let runId: string;
  let marketId: string;
  let issueId: string;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });

  async function admin() {
    const user = await signUpTestUser(t);
    await t.db.update(profiles).set({ role: 'admin' }).where(eq(profiles.userId, user.id));
    await t.app.get(AdminGuard).invalidate(user.id);
    await completeOnboarding(t.db, { userId: user.id });
    return user;
  }

  beforeEach(async () => {
    await t.reset();
    actor = await admin();
    const category = await createCategory(t.db);
    const fixture = await generatedDraftFixture(
      t.db,
      actor.id,
      category.id,
      Date.now() + 7 * 86_400_000,
      enteredAt,
    );
    runId = fixture.runId;
    marketId = fixture.id;
    issueId = fixture.issueId;
    await t.db.update(draftReviews).set({ urgentAt, nextAlertAt: urgentAt });
  });

  function send(suffix: string, body?: object, user = actor) {
    return t.app.inject({
      method: body ? 'PUT' : 'GET',
      url: path + suffix,
      headers: { origin, cookie: user.cookie },
      ...(body ? { payload: { expectedAccountId: user.id, ...body } } : {}),
    });
  }
  const change = (body: object, user = actor) => send('/' + marketId, body, user);
  const audit = () =>
    t.db.select().from(adminActions).where(eq(adminActions.type, 'draft_reviewer_change'));
  const market = () => t.db.select().from(markets).where(eq(markets.id, marketId));
  const marker = async () =>
    (await t.db.select().from(draftReviews).where(eq(draftReviews.marketId, marketId)))[0]!;
  async function detail(body?: object, user = actor) {
    const response = await send('/' + marketId, body, user);
    expect(response.statusCode, response.body).toBe(200);
    const data = response.json<{ data: unknown }>().data;
    const parsed = draftReviewSchema.parse(data);
    expect(data).toStrictEqual(parsed);
    return parsed;
  }
  async function list(queue: 'general' | 'urgent', offset = 0) {
    const response = await send('?queue=' + queue + '&offset=' + String(offset));
    expect(response.statusCode, response.body).toBe(200);
    const data = response.json<{ data: unknown }>().data;
    const parsed = draftReviewsSchema.parse(data);
    expect(data).toStrictEqual(parsed);
    return parsed;
  }

  it('shows a checked draft with missing settings; the KST target crosses the night and reading never claims it', async () => {
    const before = await marker();
    const expected = {
      marketId,
      origin: { kind: 'issue', id: issueId, title: '자료 발표 일정' },
      status: 'draft',
      urgent: true,
      revision: 0,
      reviewer: null,
      enteredAt: urgentAt.toISOString(),
      startedAt: null,
      targetAt: '2026-09-01T23:10:00.000Z',
      overdue: true,
    };
    expect(await list('urgent')).toMatchObject({ reviews: [expected], hasMore: false });
    expect(await list('general')).toEqual({ reviews: [], hasMore: false });
    expect(await list('urgent', 1)).toEqual({ reviews: [], hasMore: false });
    expect(await detail()).toMatchObject(expected);
    expect(await marker()).toEqual(before);
    expect(await audit()).toEqual([]);
  });

  it('orders separate queues by entry and breaks pagination ties by market id', async () => {
    const [sourceMarket] = await market();
    const [run] = await t.db.select().from(schema.claudeRuns);
    const [draft] = await t.db.select().from(issueDraftRuns);
    const [article] = await t.db.select().from(schema.collectedItems);
    // Two items share each entry time, including the page boundary. Insert
    // the newest first to make a missing sort visible.
    const others: { marketId: string; enteredAt: Date }[] = [];
    const drafts = Array.from({ length: DRAFT_REVIEW_PAGE_SIZE + 2 }, (_, i) => ({
      runId: randomUUID(),
      issueId: randomUUID(),
      itemId: randomUUID(),
      enteredAt: new Date(enteredAt.getTime() - Math.floor(i / 2) * 60_000),
    }));
    for (const item of drafts) {
      const url = 'https://news.example/' + item.itemId;
      const next = await createAdminDraftMarket(t.db, {
        createdBy: sourceMarket!.createdBy,
        categoryId: sourceMarket!.categoryId,
        tags: [],
        assignedAdminId: null,
      });
      await t.db
        .insert(schema.collectedItems)
        .values({ ...article!, id: item.itemId, url, canonicalUrl: url });
      await t.db.insert(schema.issueGroups).values({ id: item.issueId, leadItemId: item.itemId });
      await t.db.insert(schema.claudeRuns).values({ ...run!, id: item.runId });
      await t.db.insert(issueDraftRuns).values({
        ...draft!,
        runId: item.runId,
        itemId: item.itemId,
        issueId: item.issueId,
        marketId: next.id,
      });
      const entry = { marketId: next.id, enteredAt: item.enteredAt };
      await t.db.insert(draftReviews).values({ ...entry, runId: item.runId });
      others.push(entry);
    }
    // The most recent general arrival is first among the urgent reviews.
    const promoted = others.shift()!;
    await t.db
      .update(draftReviews)
      .set({ urgentAt: new Date(urgentAt.getTime() - 1_000) })
      .where(eq(draftReviews.marketId, promoted.marketId));
    expect((await list('urgent')).reviews.map((r) => r.marketId)).toEqual([
      promoted.marketId,
      marketId,
    ]);
    const first = await list('general');
    const last = await list('general', DRAFT_REVIEW_PAGE_SIZE);
    expect(first.reviews).toHaveLength(DRAFT_REVIEW_PAGE_SIZE);
    expect(first.hasMore).toBe(true);
    expect(last.hasMore).toBe(false);
    expect(new Set(first.reviews.map((r) => r.asOf)).size).toBe(1);
    const expected = others.sort(
      (a, b) =>
        a.enteredAt.getTime() - b.enteredAt.getTime() || a.marketId.localeCompare(b.marketId),
    );
    expect([...first.reviews, ...last.reviews]).toMatchObject(
      expected.map((item) => ({
        marketId: item.marketId,
        urgent: false,
        enteredAt: item.enteredAt.toISOString(),
        targetAt: null,
        overdue: false,
      })),
    );
  });

  it('keeps an on-time first start after another admin releases and starts again', async () => {
    const startedAt = new Date(urgentAt.getTime() + 60_000);
    await t.db
      .update(draftReviews)
      .set({ reviewerId: actor.id, startedAt, revision: 1, nextAlertAt: null });
    const other = await admin();
    const released = await detail({ action: 'release', expectedRevision: 1, reason }, other);
    expect(released).toMatchObject({
      reviewer: null,
      startedAt: startedAt.toISOString(),
      overdue: false,
      revision: 2,
    });
    expect(await detail({ ...start, expectedRevision: 2 }, other)).toMatchObject({
      reviewer: { id: other.id, isAdmin: true },
      startedAt: startedAt.toISOString(),
      overdue: false,
      revision: 3,
    });
    expect((await marker()).nextAlertAt).toBeNull();
  });

  it('serializes competing first starts and audits only the winner without touching the market', async () => {
    const other = await admin();
    const before = await market();
    const responses = await Promise.all([change(start), change(start, other)]);
    expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const winner = responses[0].statusCode === 200 ? actor : other;
    const review = await detail();
    expect(review).toMatchObject({
      reviewer: { id: winner.id, isAdmin: true },
      revision: 1,
      overdue: true,
    });
    expect(review.startedAt).not.toBeNull();
    expect((await marker()).nextAlertAt).toBeNull();
    expect((await change({ ...start, expectedRevision: 1 })).statusCode).toBe(409);
    expect(await audit()).toMatchObject([
      {
        adminId: winner.id,
        targetType: 'market',
        targetId: marketId,
        payload: {
          before: null,
          after: winner.id,
          action: 'start',
          reason: null,
          revision: 1,
        },
      },
    ]);
    expect(await market()).toEqual(before);
  });

  it('requires a reason, a current assignment and a different active admin for transfer', async () => {
    const other = await admin();
    const member = (await createUser(t.db)).user;
    const transfer = { action: 'transfer', reason, reviewerId: other.id, expectedRevision: 1 };
    expect((await change({ ...transfer, expectedRevision: 0 })).statusCode).toBe(409);
    expect((await change({ action: 'release', reason, expectedRevision: 0 })).statusCode).toBe(409);
    const first = await detail(start);
    for (const reviewerId of [member.id, actor.id, randomUUID()]) {
      expect((await change({ ...transfer, reviewerId })).statusCode).toBe(409);
    }
    const moved = await detail(transfer, other);
    expect(moved).toMatchObject({
      startedAt: first.startedAt,
      reviewer: { id: other.id, isAdmin: true },
      revision: 2,
    });
    expect((await change({ action: 'release', reason, expectedRevision: 1 })).statusCode).toBe(409);
    await t.db.update(profiles).set({ role: 'user' }).where(eq(profiles.userId, other.id));
    expect(await detail()).toMatchObject({ reviewer: { id: other.id, isAdmin: false } });
    const released = await detail({ action: 'release', reason, expectedRevision: 2 });
    expect(released).toMatchObject({ reviewer: null, startedAt: first.startedAt, revision: 3 });
    const changes = await audit();
    expect(changes).toHaveLength(3);
    expect(changes.find((row) => row.payload?.['revision'] === 2)?.payload).toEqual({
      action: 'transfer',
      before: actor.id,
      after: other.id,
      revision: 2,
      reason,
    });
    expect(changes.find((row) => row.payload?.['revision'] === 3)?.payload).toEqual({
      action: 'release',
      before: other.id,
      after: null,
      revision: 3,
      reason,
    });
  });

  it('guards reads and writes and refuses malformed or cross-account changes', async () => {
    const member = await signUpTestUser(t);
    expect((await t.app.inject({ method: 'GET', url: path + '?queue=general' })).statusCode).toBe(
      401,
    );
    for (const suffix of ['?queue=urgent', '/' + marketId]) {
      expect((await send(suffix, undefined, member)).statusCode).toBe(403);
    }
    expect((await change(start, member)).statusCode).toBe(403);
    expect((await change({ ...start, expectedAccountId: member.id })).statusCode).toBe(403);
    for (const suffix of ['', '?queue=all', '?queue=urgent&offset=-1', '/invalid']) {
      expect((await send(suffix)).statusCode).toBe(400);
    }
    for (const body of [
      { action: 'start' },
      { ...start, reviewerId: actor.id },
      { ...start, expectedRevision: -1 },
      { action: 'release', reason: ' ', expectedRevision: 0 },
      { action: 'transfer', reason, expectedRevision: 0 },
      { action: 'release', reason: reason + '\u0000', expectedRevision: 0 },
      { action: 'transfer', reason, reviewerId: actor.id + '\u0000', expectedRevision: 0 },
    ]) {
      expect((await change(body)).statusCode).toBe(400);
    }
    expect((await send('/' + randomUUID())).statusCode).toBe(404);
    expect((await send('/' + randomUUID(), start)).statusCode).toBe(404);
    expect(await audit()).toEqual([]);
  });

  async function waitForChange(update: (tx: Tx) => Promise<void>) {
    const observer = await t.db.$client.connect();
    let pending!: ReturnType<typeof change>;
    try {
      await t.db.transaction(async (tx) => {
        await update(tx);
        pending = change(start);
        await waitForLockWaiter(observer, 'draft reviewer lock');
      });
      return await pending;
    } finally {
      observer.release();
    }
  }

  it('rechecks the admin role under its lock', async () => {
    const res = await waitForChange(async (tx) => {
      await lockAdminRoles(tx, 'exclusive');
      await tx.update(profiles).set({ role: 'user' }).where(eq(profiles.userId, actor.id));
    });
    expect(res.statusCode).toBe(403);
    expect(await audit()).toEqual([]);
  });

  it('rechecks queue membership after a competing discard and rolls back the claim', async () => {
    const before = await marker();
    const res = await waitForChange(async (tx) => {
      await lockMarket(tx, marketId);
      await tx
        .update(issueDraftRuns)
        .set({ lifecycle: 'discarded' })
        .where(eq(issueDraftRuns.runId, runId));
    });
    expect(res.statusCode).toBe(409);
    expect((await send('/' + marketId)).statusCode).toBe(404);
    expect(await list('urgent')).toEqual({ reviews: [], hasMore: false });
    expect(await marker()).toEqual(before);
    expect(await audit()).toEqual([]);
  });
});
