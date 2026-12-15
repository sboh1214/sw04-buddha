import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureAutomationAccount } from './account-types.js';
import {
  adminActions,
  claudeRuns,
  markets,
  marketSemanticReviews,
  marketValidationRuns,
  profiles,
} from './schema/index.js';
import {
  loadSemanticInput,
  readSemanticReviews,
  requestSemanticReview,
} from './semantic-review.js';
import { createMarket, createMarketInReview, createUser } from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';

describe.skipIf(!hasTestDb())('version-specific semantic review (#440)', () => {
  let t: TestDb;
  let adminId: string;
  type Row = typeof markets.$inferSelect;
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
  const draft = () =>
    createMarket(t.db, { status: 'draft', createdBy: adminId, description: 'private background' });
  const request = (market: Row, id: string | null = null, actor = adminId) =>
    t.db.transaction((tx) =>
      requestSemanticReview(tx, actor, market.id, market.contentVersion, id),
    );
  const load = (runId: string) => t.db.transaction((tx) => loadSemanticInput(tx, runId));
  const review = async (row: Row) => (await readSemanticReviews(t.db, [row])).get(row.id);

  it('requires a current admin, a complete saved version and the exact pending request', async () => {
    const member = (await createUser(t.db)).user.id;
    const row = await draft();
    expect(await request(row, null, member)).toBeNull();
    expect(await request({ ...row, contentVersion: row.contentVersion + 1 })).toBeNull();
    expect(await request(row, randomUUID())).toBeNull();
    const blank = await createMarket(t.db, {
      createdBy: adminId,
      status: 'draft',
      yesCondition: '  ',
    });
    expect(await request(blank)).toBeNull();
    const { market, request: pending } = await createMarketInReview(t.db, { createdBy: adminId });
    expect(await request(market)).toBeNull();
    expect(await request(market, randomUUID())).toBeNull();
    const granted = await request(market, pending.id);
    expect(granted?.requeued).toBe(false);
    expect(await load(granted!.runId)).toEqual({
      title: market.title,
      yesCondition: market.yesCondition,
      noCondition: market.noCondition,
      eventDeadline: market.eventDeadline?.toISOString() ?? null,
      closeAt: market.closeAt.toISOString(),
      scheduledAnnouncementAt: market.scheduledAnnouncementAt?.toISOString() ?? null,
      scheduledJudgementAt: market.scheduledJudgementAt?.toISOString() ?? null,
      judgementTimeZone: market.judgementTimeZone,
    });
    expect(await review(row)).toBeUndefined();
  });

  it('serializes concurrent requests and never reveals a revised draft under an older authorization', async () => {
    const row = await draft();
    const grants = await Promise.all([request(row), request(row)]);
    const runId = grants[0]!.runId;
    expect(grants[1]!.runId).toBe(runId);
    expect(grants.filter((entry) => entry?.requeued)).toHaveLength(1);
    expect(await review(row)).toEqual({
      runId,
      status: 'pending',
      requeueable: true,
      warnings: [],
    });
    const [now] = await t.db
      .update(markets)
      .set({ contentVersion: row.contentVersion + 1, title: 'changed' })
      .where(eq(markets.id, row.id))
      .returning();
    expect(await load(runId)).toBeNull();
    expect(await review(now!)).toBeUndefined();
    expect((await request(now!))!.runId).not.toBe(runId);
  });

  it('refuses a superseded approval or a change of actor role before admission', async () => {
    const row = await draft();
    const first = await request(row);
    const another = (await createUser(t.db, { role: 'admin' })).user.id;
    const second = await request(row, null, another);
    expect(second?.runId).not.toBe(first!.runId);
    expect(await load(first!.runId)).toBeNull();
    expect(await load(second!.runId)).toMatchObject({ title: row.title });
    await t.db.update(profiles).set({ role: 'user' }).where(eq(profiles.userId, another));
    expect(await load(second!.runId)).toBeNull();
    await t.db.insert(adminActions).values({
      adminId,
      type: 'admin_revoke',
      targetType: 'user',
      targetId: another,
      payload: { reason: 'revoked' },
      createdAt: sql`clock_timestamp()`,
    });
    await t.db.update(profiles).set({ role: 'admin' }).where(eq(profiles.userId, another));
    expect(await review(row)).toMatchObject({ status: 'unavailable' });
    expect(await load(second!.runId)).toBeNull();
  });

  it('requires a fresh manual request for an expired job and protects the authorization from changes', async () => {
    const row = await draft();
    const fields = {
      marketId: row.id,
      contentVersion: row.contentVersion,
      requestedAt: sql`statement_timestamp() - interval '16 minutes'`,
    };
    const automation = await ensureAutomationAccount(t.db);
    await expect(
      t.db.insert(marketSemanticReviews).values({ ...fields, requestedBy: automation.id }),
    ).rejects.toMatchObject({ cause: { code: '23514' } });
    const [old] = await t.db
      .insert(marketSemanticReviews)
      .values({ ...fields, requestedBy: adminId })
      .returning();
    expect(await load(old!.runId)).toBeNull();
    expect(await review(row)).toMatchObject({ status: 'unavailable' });
    expect((await request(row))!.runId).not.toBe(old!.runId);
    await expect(t.db.delete(marketSemanticReviews)).rejects.toMatchObject({
      cause: { code: '42501' },
    });
    await expect(
      t.db.update(marketSemanticReviews).set({ requestedBy: adminId }),
    ).rejects.toMatchObject({ cause: { code: '42501' } });
  });

  it('counts running time from admission and preserves a warning across late replies', async () => {
    const row = await draft();
    const fields = {
      marketId: row.id,
      contentVersion: row.contentVersion,
      requestedBy: adminId,
    };
    const [first] = await t.db
      .insert(marketSemanticReviews)
      .values({ ...fields, requestedAt: sql`statement_timestamp() - interval '16 minutes'` })
      .returning();
    const base = {
      kind: 'validation',
      trigger: 'manual',
      model: 'claude-opus-5-5',
      promptVersion: 'semantic-v1',
      fake: true,
      startedAt: new Date(),
      reservedUsdE7: 200n,
    } as const;
    await t.db.insert(claudeRuns).values({ ...base, id: first!.runId, status: 'running' });
    expect(await review(row)).toMatchObject({ status: 'pending' });
    expect(await request(row)).toBeNull();
    const response = {
      status: 'succeeded' as const,
      inputTokens: 2,
      outputTokens: 1,
      costUsdE7: 100n,
      finishedAt: new Date(),
      result: { categoryIds: [] },
    };
    // Simulate a second receipt already in flight after a long outage.
    const [second] = await t.db.insert(marketSemanticReviews).values(fields).returning();
    await t.db.insert(claudeRuns).values({ ...base, id: second!.runId, status: 'running' });
    await t.db
      .update(claudeRuns)
      .set({ ...response, semanticWarnings: ['claudeResultKnown'] })
      .where(eq(claudeRuns.id, first!.runId));
    const waiting = await review(row);
    expect(waiting).toMatchObject({ runId: second!.runId, status: 'pending' });
    expect(waiting?.requeueable).toBeUndefined();
    await t.db
      .update(claudeRuns)
      .set({ ...response, semanticWarnings: [] })
      .where(eq(claudeRuns.id, second!.runId));
    expect(await review(row)).toMatchObject({
      status: 'reviewed',
      warnings: ['claudeResultKnown'],
      origins: [{ check: 'claudeResultKnown', runId: first!.runId }],
    });
  });

  it('allows a new review after disabled, never repeats a successful version or suppresses its warning', async () => {
    const row = await draft();
    const first = await request(row);
    const base = {
      kind: 'validation',
      trigger: 'manual',
      promptVersion: 'semantic-v1',
      fake: true,
      startedAt: new Date(),
      finishedAt: new Date(),
    } as const;
    await t.db
      .insert(claudeRuns)
      .values({ ...base, id: first!.runId, status: 'disabled', costUsdE7: 0n, reservedUsdE7: 0n });
    expect(await review(row)).toMatchObject({ status: 'unavailable' });
    const second = await request(row);
    expect(second!.runId).not.toBe(first!.runId);
    const paid = {
      ...base,
      id: second!.runId,
      status: 'succeeded',
      model: 'claude-opus-5-5',
      costUsdE7: 100n,
      reservedUsdE7: 200n,
      inputTokens: 2,
      outputTokens: 1,
    } as const;
    await expect(
      t.db.insert(claudeRuns).values({ ...paid, result: { categoryIds: [] } }),
    ).rejects.toMatchObject({ cause: { code: '23514' } });
    await t.db
      .insert(claudeRuns)
      .values({ ...paid, semanticWarnings: ['claudeResultKnown'], result: { categoryIds: [] } });
    expect(await request(row)).toBeNull();
    expect(await review(row)).toEqual({
      runId: second!.runId,
      status: 'reviewed',
      warnings: ['claudeResultKnown'],
    });
    expect(await review({ ...row, contentVersion: row.contentVersion + 1 })).toBeUndefined();
    const run = {
      marketId: row.id,
      contentVersion: row.contentVersion,
      occasion: 'approval',
      result: 'warnings',
      warningReason: 'other reason',
      ranBy: adminId,
      checks: [
        {
          check: 'claudeResultKnown' as const,
          passed: false,
          severity: 'warning' as const,
          details: [second!.runId],
        },
      ],
    };
    await expect(t.db.insert(marketValidationRuns).values(run)).rejects.toMatchObject({
      cause: { code: '23514' },
    });
    await t.db
      .insert(marketValidationRuns)
      .values({ ...run, resultUnconfirmedReason: 'The agency has not published a result.' });
  });
});
