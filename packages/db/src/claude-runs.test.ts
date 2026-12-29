import { randomUUID } from 'node:crypto';
import { CLAUDE_FAILURES } from '@buddha/shared';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { claudeRuns, collectedItems } from './schema/index.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';

describe.skipIf(!hasTestDb())('what a Claude run may cost (#432)', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  let itemId: string;
  beforeEach(async () => {
    await t.reset();
    itemId = await article();
  });

  async function article() {
    const url = `https://news.example/${randomUUID()}`;
    const [item] = await t.db
      .insert(collectedItems)
      .values({
        sourceKind: 'admin',
        sourceName: '관리자 입력',
        title: '발표',
        excerpt: '요약',
        url,
        canonicalUrl: url,
        fingerprint: 'a'.repeat(64),
        titleFingerprint: 'b'.repeat(64),
        publishedAt: new Date(),
      })
      .returning({ id: collectedItems.id });
    return item!.id;
  }

  type Run = typeof claudeRuns.$inferInsert;
  const insert = (change: Partial<Run> & Pick<Run, 'status'>) => {
    const now = new Date();
    const metered = change.status === 'invalid_response';
    return t.db.insert(claudeRuns).values({
      id: randomUUID(),
      kind: 'classification',
      itemId,
      trigger: 'scheduled',
      model: 'claude-haiku-5-5',
      promptVersion: 'article-v2',
      fake: false,
      reservedUsdE7: 1_000n,
      inputTokens: metered ? 10 : null,
      outputTokens: metered ? 4 : null,
      failure: change.status === 'provider_error' ? 'server' : null,
      startedAt: now,
      finishedAt: change.status === 'running' ? null : now,
      ...change,
    });
  };
  const refused = { cause: { code: '23514', constraint: 'claude_runs_state_check' } };

  it('keeps the reservation of a failed call beside an unknown cost or none at all', async () => {
    await insert({ status: 'provider_error', costUsdE7: null });
    await insert({ status: 'provider_error', costUsdE7: 0n });
    for (const costUsdE7 of [1n, 1_000n]) {
      await expect(insert({ status: 'provider_error', costUsdE7 })).rejects.toMatchObject(refused);
    }
    await expect(
      insert({ status: 'provider_error', costUsdE7: 0n, reservedUsdE7: 0n }),
    ).rejects.toMatchObject(refused);
  });

  it('knows no cost while a call runs, and never more than its reservation after it', async () => {
    await insert({ status: 'running' });
    await expect(insert({ status: 'running', costUsdE7: 0n })).rejects.toMatchObject(refused);
    await insert({ status: 'invalid_response', costUsdE7: 1_000n });
    for (const costUsdE7 of [null, 1_001n]) {
      await expect(insert({ status: 'invalid_response', costUsdE7 })).rejects.toMatchObject(
        refused,
      );
    }
  });

  it('names the article of a classification only, and one running call for each', async () => {
    const item = { cause: { code: '23514', constraint: 'claude_runs_item_check' } };
    await expect(insert({ status: 'running', itemId: null })).rejects.toMatchObject(item);
    const draft = { status: 'running', kind: 'draft', model: 'claude-opus-5-5' } as const;
    await expect(insert(draft)).rejects.toMatchObject(item);
    await insert({ ...draft, itemId: null });
    await insert({ status: 'provider_error' });
    await insert({ status: 'running' });
    await expect(insert({ status: 'running' })).rejects.toMatchObject({
      cause: { code: '23505', constraint: 'claude_runs_item_running_idx' },
    });
    await insert({ status: 'running', itemId: await article() });
  });

  it('keeps why a call failed, and only for a failed call', async () => {
    const wrong = { cause: { code: '23514', constraint: 'claude_runs_failure_check' } };
    await expect(insert({ status: 'provider_error', failure: null })).rejects.toMatchObject(wrong);
    await expect(
      insert({ status: 'invalid_response', costUsdE7: 1n, failure: 'server' }),
    ).rejects.toMatchObject(wrong);
    for (const failure of CLAUDE_FAILURES) await insert({ status: 'provider_error', failure });
  });

  it('finds the latest draft, refused or not, without reading any other run', async () => {
    const refused = { status: 'budget_blocked', reservedUsdE7: 0n, costUsdE7: 0n } as const;
    for (let i = 0; i < 20; i++) await insert(refused);
    await insert({ ...refused, kind: 'draft', itemId: null, model: 'claude-opus-5-5' });
    await t.asOwner('ANALYZE claude_runs');
    // As the worker asks before it records a refused draft, under the spend lock. A table this
    // small would be scanned whole, or read through a bitmap and sorted, so the planner is told
    // not to.
    const { rows } = await t.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      await tx.execute(sql`SET LOCAL enable_bitmapscan = off`);
      const query = tx
        .select({ runId: claudeRuns.id, status: claudeRuns.status })
        .from(claudeRuns)
        .where(
          and(
            eq(claudeRuns.fake, false),
            eq(claudeRuns.kind, 'draft'),
            gte(claudeRuns.startedAt, new Date(Date.now() - 86_400_000)),
          ),
        )
        .orderBy(desc(claudeRuns.startedAt), desc(claudeRuns.id))
        .limit(1);
      return tx.execute<{ 'QUERY PLAN': string }>(sql`EXPLAIN ${query.getSQL()}`);
    });
    const plan = rows.map((row) => row['QUERY PLAN']).join('\n');
    expect(plan).toMatch(/Index Scan Backward using claude_runs_draft_idx/);
    expect(plan).not.toMatch(/Sort|Filter/);
  });
});
