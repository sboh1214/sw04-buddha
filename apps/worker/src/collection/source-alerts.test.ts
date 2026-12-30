import { clockTimestamp, schema } from '@buddha/db';
import { connectTestDb, createUser, hasTestDb, type TestDb } from '@buddha/db/test';
import { eq } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { scanSourceAlerts } from './source-alerts.js';

const {
  allowedSources,
  collectionRuns,
  collectedItems,
  collectionObservations,
  adminAlerts,
  adminAlertDeliveries,
} = schema;

describe.skipIf(!hasTestDb())('source incident scan (#450)', () => {
  let t: TestDb;
  let now: Date;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
    now = await clockTimestamp(t.db);
  });
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
  const scan = () => scanSourceAlerts(t.db);
  const alerts = () => t.db.select().from(adminAlerts);
  async function source(path: string, overrides: Partial<typeof allowedSources.$inferInsert> = {}) {
    const [row] = await t.db
      .insert(allowedSources)
      .values({
        kind: 'official',
        domain: 'example.go.kr',
        name: 'private source name',
        feedUrl: 'https://example.go.kr/' + path,
        expectedIntervalMinutes: 60,
        enabled: true,
        createdAt: ago(300),
        updatedAt: ago(180),
        ...overrides,
      })
      .returning();
    return row!.id;
  }

  async function item(sourceId: number, path: string) {
    const url = 'https://example.go.kr/items/' + path;
    const [row] = await t.db
      .insert(collectedItems)
      .values({
        sourceKind: 'official',
        sourceName: 'private source name',
        sourceId,
        title: 'sensitive',
        titleFingerprint: 'b'.repeat(64),
        excerpt: 'private text',
        url,
        canonicalUrl: url,
        publishedAt: ago(600),
        collectedAt: ago(150),
        fingerprint: 'a'.repeat(64),
      })
      .returning();
    return row!.id;
  }
  async function run(
    sourceId: number,
    minutes: number,
    status: typeof collectionRuns.$inferSelect.status,
    itemId?: string,
    hash = 'a',
  ) {
    const [row] = await t.db
      .insert(collectionRuns)
      .values({
        sourceId,
        origin: 'source',
        status,
        createdAt: ago(minutes),
        itemCount: itemId ? 1 : 0,
        failure: status === 'failed' ? 'timeout' : null,
      })
      .returning();
    if (itemId)
      await t.db.insert(collectionObservations).values({
        runId: row!.id,
        itemId,
        fingerprint: hash.repeat(64),
      });
  }
  async function failures(sourceId: number, ...minutes: number[]) {
    for (const n of minutes) await run(sourceId, n, 'failed');
  }

  it('uses only current eligible feeds and the configured interval even without any attempts', async () => {
    await source('off', { enabled: false });
    await source('excluded', { kind: 'press' });
    await source('missing', { feedUrl: null });
    await source('long', { expectedIntervalMinutes: 181 });
    await source('new', { updatedAt: ago(59) });
    expect(await scan()).toBe(0);
    const sourceId = await source('private');
    const { user } = await createUser(t.db, { role: 'admin' });
    const counts = await Promise.all([scan(), scan(), scan()]);
    expect(counts.sort()).toEqual([0, 0, 1]);
    const entries = await alerts();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ type: 'collection_stale', urgency: 'regular' });
    expect(entries[0]!.params).toEqual({ sourceId, reason: 'stale' });
    expect(entries[0]!.eventKey).toMatch(/^source:\d+:\d+:initial$/);
    await createUser(t.db, { role: 'admin' });
    expect(await scan()).toBe(0);
    expect(await t.db.select().from(adminAlertDeliveries)).toMatchObject([
      { alertId: entries[0]!.id, recipientId: user.id, channel: 'email', status: 'pending' },
    ]);
  });

  it('tracks a canonical item separately per feed and only counts real fingerprint changes', async () => {
    const first = await source('first');
    const second = await source('second');
    const third = await source('third');
    const id = await item(first, 'shared');
    await run(first, 150, 'succeeded', id);
    await run(first, 40, 'succeeded', id);
    await run(first, 15, 'succeeded');
    await run(first, 5, 'succeeded', id);
    await run(second, 10, 'succeeded', id);
    await run(third, 100, 'succeeded', id);
    await run(third, 20, 'succeeded', id, 'b');
    await run(third, 10, 'succeeded', id, 'b');
    expect(await scan()).toBe(1);
    expect((await alerts())[0]!.params).toEqual({ sourceId: first, reason: 'stale' });
    await failures(first, 4, 3, 2);
    expect(await scan()).toBe(0);
    await run(first, 1, 'succeeded', id);
    expect(await scan()).toBe(0);
  });

  it('requires three consecutive failures in this revision, then rearms on a new observed item', async () => {
    const sourceId = await source('fail', { updatedAt: ago(50) });
    await failures(sourceId, 70, 65, 61);
    await failures(sourceId, 46, 44);
    expect(await scan()).toBe(0);
    await run(sourceId, 40, 'disabled');
    await failures(sourceId, 38, 36);
    expect(await scan()).toBe(0);
    await run(sourceId, 34, 'succeeded');
    await failures(sourceId, 32, 30);
    expect(await scan()).toBe(0);
    await failures(sourceId, 28);
    expect(await scan()).toBe(1);
    await failures(sourceId, 26);
    expect(await scan()).toBe(0);
    // A skipped request or missing key cannot prove that a failing feed recovered.
    await run(sourceId, 25, 'disabled');
    await failures(sourceId, 24, 23, 22);
    expect(await scan()).toBe(0);
    await run(sourceId, 20, 'succeeded', await item(sourceId, 'new'));
    expect(await scan()).toBe(0);
    await failures(sourceId, 15, 10, 5);
    expect(await scan()).toBe(1);
    const entries = await alerts();
    expect(entries.map((a) => a.params)).toEqual(Array(2).fill({ sourceId, reason: 'failures' }));
    expect(new Set(entries.map((a) => a.eventKey)).size).toBe(2);
  });

  it('never rearms the same three failures when a preceding success commits late', async () => {
    const sourceId = await source('late-before-failures', { updatedAt: ago(55) });
    await createUser(t.db, { role: 'admin' });
    await t.db.transaction(async (tx) => {
      await tx.insert(collectionRuns).values({
        sourceId,
        origin: 'source',
        status: 'succeeded',
        itemCount: 0,
        createdAt: ago(45),
      });
      await failures(sourceId, 42, 39, 36);
      expect(await scan()).toBe(1);
    });
    const [first] = await alerts();
    expect(first?.params).toEqual({ sourceId, reason: 'failures' });
    expect(await scan()).toBe(0);
    await failures(sourceId, 33, 30, 27);
    expect(await scan()).toBe(0);
    expect(await alerts()).toEqual([first]);
    expect(await t.db.select().from(adminAlertDeliveries)).toHaveLength(1);

    // Only a break after the reported failures starts another incident.
    await run(sourceId, 24, 'succeeded');
    await failures(sourceId, 21, 18, 15);
    expect((await Promise.all([scan(), scan()])).sort()).toEqual([0, 1]);
    expect(await alerts()).toHaveLength(2);
    expect(await t.db.select().from(adminAlertDeliveries)).toHaveLength(2);
  });

  it('keeps a failure incident open across the stale deadline and unchanged successful replays', async () => {
    const sourceId = await source('overlap');
    const id = await item(sourceId, 'overlap');
    await run(sourceId, 15, 'succeeded', id);
    await failures(sourceId, 12, 10, 8);
    expect(await scan()).toBe(1);
    // Move this isolated fixture back one hour, keeping run IDs and the
    // source configuration fixed. The deadline passes during the outage.
    await t.asOwner("UPDATE collection_runs SET created_at=created_at-interval '1 hour'");
    await t.asOwner("UPDATE admin_alerts SET created_at=created_at-interval '1 hour'");
    expect(await scan()).toBe(0);
    await run(sourceId, 10, 'succeeded', id);
    expect(await scan()).toBe(0);
    await run(sourceId, 8, 'succeeded', id, 'b');
    expect(await scan()).toBe(0);
    await failures(sourceId, 6, 4, 2);
    expect(await scan()).toBe(1);
    expect(await alerts()).toHaveLength(2);
  });

  it('detects a later stale incident even if recovery happened entirely between scans', async () => {
    const sourceId = await source('missed');
    const id = await item(sourceId, 'history');
    await run(sourceId, 150, 'succeeded', id);
    expect(await scan()).toBe(1);
    await t.asOwner("UPDATE admin_alerts SET created_at=created_at-interval '80 minutes'");
    await run(sourceId, 75, 'succeeded', id, 'b');
    await run(sourceId, 65, 'succeeded', id, 'a');
    await run(sourceId, 20, 'succeeded', id, 'a');
    expect(await scan()).toBe(1);
    expect(await scan()).toBe(0);
    expect((await alerts()).map((a) => a.params)).toEqual(
      Array(2).fill({ sourceId, reason: 'stale' }),
    );
  });

  it('checks a year-long interval in pages and never sorts unchanged history again', async () => {
    const sourceId = await source('yearly', {
      expectedIntervalMinutes: 366 * 24 * 60,
      createdAt: ago(610000),
      updatedAt: ago(600000),
    });
    const id = await item(sourceId, 'annual');
    await run(sourceId, 580000, 'succeeded', id);
    // All 300 responses inside the interval repeat the unchanged item.
    await t.asOwner(
      `WITH responses AS (
        INSERT INTO collection_runs (source_id, origin, status, item_count, created_at)
        SELECT $1, 'source', 'succeeded', 1, $2::timestamptz - n * interval '15 minutes'
        FROM generate_series(1,300) n RETURNING id
      ) INSERT INTO collection_observations(run_id,item_id,fingerprint)
        SELECT id, $3, repeat('a',64) FROM responses`,
      [sourceId, now, id],
    );

    const queries = vi.spyOn(PgDialect.prototype, 'sqlToQuery');
    const observationReads = () =>
      queries.mock.results.filter(
        (result) =>
          result.type === 'return' && result.value.sql.includes('collection_observations'),
      );
    try {
      expect(await scan()).toBe(1);
      expect(observationReads()).toHaveLength(3);
      queries.mockClear();
      expect(await scan()).toBe(0);
      expect(observationReads()).toHaveLength(0);
      await run(sourceId, 12, 'succeeded', id);
      queries.mockClear();
      expect(await scan()).toBe(0);
      expect(observationReads()).toHaveLength(1);
    } finally {
      queries.mockRestore();
    }
  });

  it('rechecks a suffix when an older transaction commits behind a cached successful replay', async () => {
    const sourceId = await source('late');
    const itemId = await item(sourceId, 'late');
    await run(sourceId, 150, 'succeeded', itemId);
    await t.db.transaction(async (tx) => {
      const [late] = await tx
        .insert(collectionRuns)
        .values({
          sourceId,
          origin: 'source',
          status: 'succeeded',
          itemCount: 1,
          createdAt: ago(75),
        })
        .returning();
      await tx.insert(collectionObservations).values({
        runId: late!.id,
        itemId,
        fingerprint: 'b'.repeat(64),
      });
      await run(sourceId, 20, 'succeeded', itemId);
      expect(await scan()).toBe(1);
    });
    // The 20-minute-old observation is now a real change from b back to a.
    expect(await scan()).toBe(0);
    await failures(sourceId, 10, 8, 6);
    expect(await scan()).toBe(1);
    expect((await alerts()).map((a) => a.params)).toEqual(
      expect.arrayContaining([
        { sourceId, reason: 'stale' },
        { sourceId, reason: 'failures' },
      ]),
    );
  });

  it('resets both causes when a disabled source is enabled again', async () => {
    const sourceId = await source('revised');
    await failures(sourceId, 40, 30, 20);
    expect(await scan()).toBe(1);
    await t.db
      .update(allowedSources)
      .set({ enabled: false, updatedAt: ago(15) })
      .where(eq(allowedSources.id, sourceId));
    expect(await scan()).toBe(0);
    await t.db
      .update(allowedSources)
      .set({ enabled: true, updatedAt: ago(10) })
      .where(eq(allowedSources.id, sourceId));
    expect(await scan()).toBe(0);
    await failures(sourceId, 8, 6, 4);
    expect(await scan()).toBe(1);
    expect(await alerts()).toHaveLength(2);
  });
});
