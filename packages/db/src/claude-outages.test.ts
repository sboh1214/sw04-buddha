import { randomUUID } from 'node:crypto';
import type { ClaudeFailure } from '@buddha/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { claimClaudeRetry, claudeCallsStopped, settleClaudeOutage } from './claude-outages.js';
import { recoverAbandonedRuns } from './draft-settlement.js';
import {
  adminAlerts,
  claudeOutages,
  claudeRuns,
  collectedItems,
  markets,
  marketValidationRuns,
} from './schema/index.js';
import { createUser } from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';

const start = Date.parse('2026-11-19T00:00:00.000Z');
const at = (minutes: number) => new Date(start + minutes * 60_000);

describe.skipIf(!hasTestDb())('Claude outages', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(() => t.reset());

  // One call of the weekly plan, which needs no article, issue or market of its own.
  async function settle(
    minute: number,
    failure: ClaudeFailure | null,
    options: { fake?: boolean; scheduled?: boolean; startedMinute?: number } = {},
  ) {
    const { fake = false, scheduled = true, startedMinute = minute - 1 } = options;
    const call = { fake, startedAt: at(startedMinute), finishedAt: at(minute), failure };
    return t.db.transaction(async (tx) => {
      await tx.insert(claudeRuns).values({
        id: randomUUID(),
        kind: 'weekly',
        trigger: 'scheduled',
        model: 'claude-opus-5-5',
        promptVersion: 'weekly-v1',
        reservedUsdE7: 1n,
        ...call,
        ...(failure
          ? { status: 'provider_error', costUsdE7: 0n }
          : { status: 'invalid_response', costUsdE7: 1n, inputTokens: 1, outputTokens: 1 }),
      });
      return settleClaudeOutage(tx, { ...call, scheduled });
    });
  }
  const stopped = (minute: number, fake = false, behind = false) =>
    t.db.transaction((tx) => claudeCallsStopped(tx, at(minute), fake, behind));
  const outages = () => t.db.select().from(claudeOutages).orderBy(claudeOutages.startedAt);

  it.each(['auth', 'billing', 'request'] as const)(
    'stops scheduled calls at once after %s, which another attempt cannot fix',
    async (cause) => {
      expect(await stopped(0)).toBe(false);
      expect(await settle(1, cause)).toBe(true);
      expect(await outages()).toMatchObject([
        { cause, fake: false, waitMinutes: 30, retryAt: at(31), endedAt: null },
      ]);
      expect(await stopped(2)).toBe(true);
      expect(await stopped(30.9)).toBe(true);
      expect(await stopped(31)).toBe(false);
      // Simulated calls have an outage of their own.
      expect(await stopped(2, true)).toBe(false);
      expect(await t.db.select().from(adminAlerts)).toMatchObject([
        { type: 'claude_unavailable', params: { cause, fake: false } },
      ]);
    },
  );

  it('stops after three failures in a row, not after three among answers', async () => {
    expect(await settle(1, 'server')).toBe(false);
    expect(await settle(2, 'timeout')).toBe(false);
    expect(await settle(3, null)).toBe(false);
    expect(await settle(4, 'network')).toBe(false);
    // A worker that was shut down says nothing about Claude.
    expect(await settle(5, 'stopped')).toBe(false);
    expect(await settle(6, 'rate_limited')).toBe(false);
    expect(await outages()).toEqual([]);
    expect(await settle(7, 'server')).toBe(true);
    expect(await outages()).toMatchObject([{ cause: 'server', startedAt: at(7) }]);
    expect(await t.db.select().from(adminAlerts)).toHaveLength(1);
  });

  it('waits twice as long after each failed try, up to four hours, with one alert', async () => {
    await settle(0, 'auth');
    let minute = 30;
    for (const wait of [60, 120, 240, 240]) {
      expect(await stopped(minute)).toBe(false);
      expect(await settle(minute + 1, 'auth')).toBe(true);
      const [open] = await outages();
      expect(open).toMatchObject({ waitMinutes: wait, retryAt: at(minute + 1 + wait) });
      minute += 1 + wait;
    }
    expect(await outages()).toHaveLength(1);
    expect(await t.db.select().from(adminAlerts)).toHaveLength(1);
    // The next outage has its own alert.
    expect(await settle(minute + 1, null)).toBe(false);
    expect(await outages()).toMatchObject([{ endedAt: at(minute + 1) }]);
    expect(await stopped(minute + 1)).toBe(false);
    expect(await settle(minute + 2, 'billing')).toBe(true);
    expect(await outages()).toMatchObject([{}, { cause: 'billing', waitMinutes: 30 }]);
    expect(await t.db.select().from(adminAlerts)).toHaveLength(2);
  });

  it('lets one call try while the others keep waiting', async () => {
    await settle(0, 'auth');
    const claim = (minute: number) =>
      t.db.transaction((tx) => claimClaudeRetry(tx, at(minute), false));
    await claim(10);
    expect(await outages()).toMatchObject([{ retryAt: at(30) }]);
    // Not one behind others that wait as well.
    expect(await stopped(30, false, true)).toBe(true);
    expect(await stopped(30)).toBe(false);
    await claim(30);
    expect(await stopped(31)).toBe(true);
    expect(await settle(32, null, { startedMinute: 30 })).toBe(false);
    expect(await stopped(33)).toBe(false);
    expect(await stopped(33, false, true)).toBe(false);
  });

  it('ignores calls that were already under way and keeps the wait of a manual failure', async () => {
    await settle(10, 'auth');
    // Started before the failure: neither its answer nor its failure says anything new.
    expect(await settle(11, null, { startedMinute: 9 })).toBe(true);
    expect(await settle(12, 'timeout', { startedMinute: 9 })).toBe(true);
    expect(await settle(14, 'auth', { scheduled: false })).toBe(true);
    expect(await outages()).toMatchObject([{ failedAt: at(10), waitMinutes: 30, endedAt: null }]);
    // An admin who fixed the key ends the outage with a check of any market.
    expect(await settle(16, null, { scheduled: false })).toBe(false);
    expect(await outages()).toMatchObject([{ endedAt: at(16) }]);
  });

  it('keeps the settled call and the outage when the alert fails, and tells with the next failure', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await t.asOwner('ALTER TABLE admin_alerts ADD CONSTRAINT test_no_alert CHECK (false)');
    try {
      expect(await settle(1, 'auth')).toBe(true);
      expect(warning.mock.calls).toEqual([['Claude outage alert could not be recorded']]);
    } finally {
      warning.mockRestore();
      await t.asOwner('ALTER TABLE admin_alerts DROP CONSTRAINT test_no_alert');
    }
    expect(await t.db.select().from(claudeRuns)).toMatchObject([
      { status: 'provider_error', failure: 'auth', costUsdE7: 0n },
    ]);
    expect(await stopped(2)).toBe(true);
    expect(await t.db.select().from(adminAlerts)).toEqual([]);
    // A call that was under way changes nothing about the outage, but this time the admins hear.
    const before = await outages();
    expect(await settle(2, 'timeout', { startedMinute: 0 })).toBe(true);
    expect(await outages()).toEqual(before);
    const told = [{ type: 'claude_unavailable', params: { cause: 'auth', fake: false } }];
    expect(await t.db.select().from(adminAlerts)).toMatchObject(told);
    expect(await settle(32, 'billing')).toBe(true);
    expect(await outages()).toMatchObject([{ cause: 'auth', waitMinutes: 60, endedAt: null }]);
    expect(await t.db.select().from(adminAlerts)).toMatchObject(told);
  });

  it('never emails about a simulated outage', async () => {
    await createUser(t.db, { role: 'admin' });
    await settle(1, 'auth', { fake: true });
    expect(await outages()).toMatchObject([{ fake: true }]);
    const { rows } = await t.db.$client.query(
      'SELECT count(*)::int AS n FROM admin_alert_deliveries',
    );
    expect(rows).toEqual([{ n: 0 }]);
  });

  it('settles every kind of run a killed worker left behind, and leaves recent ones', async () => {
    const url = 'https://news.example/' + randomUUID();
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
      .returning();
    const old = new Date(Date.now() - 16 * 60_000);
    const run = { trigger: 'scheduled', fake: false, status: 'running', startedAt: old } as const;
    const model = 'claude-opus-5-5';
    const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()] as const;
    await t.db.insert(claudeRuns).values([
      {
        ...run,
        id: ids[0],
        kind: 'classification',
        itemId: item!.id,
        promptVersion: 'article-v2',
        model,
        reservedUsdE7: 7n,
      },
      { ...run, id: ids[1], kind: 'weekly', promptVersion: 'weekly-v1', model, reservedUsdE7: 7n },
      {
        ...run,
        id: ids[2],
        kind: 'validation',
        trigger: 'manual',
        promptVersion: 'semantic-v1',
        model,
        reservedUsdE7: 7n,
      },
      {
        ...run,
        id: ids[3],
        kind: 'weekly',
        promptVersion: 'weekly-v1',
        model,
        reservedUsdE7: 7n,
        startedAt: new Date(Date.now() - 14 * 60_000),
      },
    ]);
    await Promise.all([recoverAbandonedRuns(t.db), recoverAbandonedRuns(t.db)]);
    const read = async (id: string) =>
      (await t.db.select().from(claudeRuns).where(eq(claudeRuns.id, id)))[0];
    for (const id of ids.slice(0, 3)) {
      // The reservation still counts: the call may have been billed.
      expect(await read(id)).toMatchObject({
        status: 'provider_error',
        failure: 'stopped',
        costUsdE7: null,
        reservedUsdE7: 7n,
      });
    }
    expect(await read(ids[3])).toMatchObject({ status: 'running' });
    expect(await outages()).toEqual([]);
    // The article is classified again by itself, so only the other two are worth an alert.
    expect(await t.db.select().from(adminAlerts)).toHaveLength(2);
    expect(await t.db.select().from(markets)).toEqual([]);
    expect(await t.db.select().from(marketValidationRuns)).toEqual([]);
  });
});
