import { schema } from '@buddha/db';
import {
  connectTestDb,
  createCategory,
  createUser,
  hasTestDb,
  setReleaseSetting,
  type TestDb,
} from '@buddha/db/test';
import { CLAUDE_GENERATION_SETTINGS as keys } from '@buddha/shared';
import {
  CollectionError,
  fetchKeyedDocument,
  fetchPublicDocument,
} from '@buddha/shared/public-http';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { collectionKeyReader } from './credentials.js';
import { runScheduledCollection } from './scheduled.js';
import * as triage from './triage.js';

vi.mock(import('@buddha/shared/public-http'), async (original) => ({
  ...(await original()),
  fetchKeyedDocument: vi.fn(),
  fetchPublicDocument: vi.fn(),
  assertPublicAddress: vi.fn(),
}));

const { allowedSources, adminAlerts, collectedItems, collectionRuns, interestKeywords } = schema;
const feed = 'https://body.go.kr/feed';
const keyed = feed + '?serviceKey={key}';
const domain = 'body.go.kr';
const key = 'test-only-12345';
const binding = { sourceId: 7, feedUrl: keyed, key };
const source = { id: 7, feedUrl: keyed };
const encode = (input: unknown) => Buffer.from(JSON.stringify(input)).toString('base64');
const at = (time: string) => new Date(`2026-12-16T${time}+09:00`);
const plain = vi.mocked(fetchPublicDocument);
const secret = vi.mocked(fetchKeyedDocument);
const response = (url: string, title = '공식 발표') => ({
  url,
  redirectedFrom: [],
  contentType: 'application/json',
  text: JSON.stringify({
    items: [
      {
        url: 'https://body.go.kr/release',
        title,
        body: 'This is the new HBM   report, a public release.',
        publishedAt: '2026-12-15T02:00:00Z',
      },
    ],
  }),
});
const batch = (url: string, count: number) => ({
  ...response(url),
  text: JSON.stringify({
    items: Array.from({ length: count }, (_, i) => ({
      url: url + '/article/' + String(i),
      title: '공식 발표 ' + String(i),
      body: 'HBM public release for ' + url + ' item ' + String(i),
      publishedAt: '2026-12-15T02:00:00Z',
    })),
  }),
});
const options = { fake: false, apiKey: 'test-only' };
const classified = () =>
  Response.json({
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-5-5',
    stop_reason: 'end_turn',
    usage: { input_tokens: 210, output_tokens: 40 },
    content: [
      { type: 'text', text: JSON.stringify({ categoryIds: [], issueId: null, marketId: null }) },
    ],
  });

describe('key bindings (#438)', () => {
  it('requires an exact source and address, including path, subdomain and query', () => {
    const get = collectionKeyReader(encode([binding]));
    expect(get(source)).toBe(key);
    expect(get({ ...source, id: 8 })).toBeUndefined();
    for (const feedUrl of [
      keyed + '&other=1',
      keyed.replace('feed', 'file'),
      keyed.replace('body', 'other.body'),
    ]) {
      expect(get({ ...source, feedUrl })).toBeUndefined();
    }
  });

  it('fails closed on bad encoding, invalid entries and conflicting IDs', () => {
    for (const input of [
      '',
      '%%',
      encode({}),
      encode([binding, binding]),
      encode([{ ...binding, key: ' ' }]),
      encode([binding]) + '?',
    ]) {
      expect(collectionKeyReader(input)(source)).toBeUndefined();
    }
  });
});

describe.skipIf(!hasTestDb())('scheduled evidence collection (#438)', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network disabled')));
    vi.stubEnv('COLLECTION_KEYS_BASE64', '');
    plain.mockReset().mockImplementation((url) => Promise.resolve(response(url)));
    secret.mockReset().mockImplementation((url) => Promise.resolve(response(url)));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  async function add(values: Partial<typeof allowedSources.$inferInsert> = {}) {
    const [entry] = await t.db
      .insert(allowedSources)
      .values({
        domain,
        feedUrl: feed,
        enabled: true,
        kind: 'official',
        name: '기관',
        method: 'api',
        expectedIntervalMinutes: 60,
        ...values,
      })
      .returning();
    return entry!.id;
  }

  function run(time: string, now = time) {
    vi.spyOn(Date, 'now').mockReturnValue(at(now).getTime());
    return runScheduledCollection(t.db, at(time));
  }

  async function approvedFeeds(count: number) {
    const adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    await createCategory(t.db, { slug: 'science', autoGenerationAllowed: true });
    const set = (key: string, value: string | number | boolean) =>
      setReleaseSetting(t.db, { adminId, key, value, status: 'approved' });
    await set(keys.enabled.key, true);
    await set(keys.model.key, 'claude-haiku-5-5');
    await set(keys.dailyUsd.key, 10);
    await set(keys.monthlyUsd.key, 100);
    for (let i = 0; i < count; i++) {
      const feedUrl = feed + '/' + String(i);
      const updatedAt = new Date();
      const sourceId = await add({ feedUrl, updatedAt });
      await t.db.insert(schema.sourceArticleApprovals).values({
        sourceId,
        feedUrl,
        sourceUpdatedAt: updatedAt,
        approvedBy: adminId,
        reason: 'Public releases only',
      });
    }
  }

  it('continues fetching later feeds with both classifier workers held and drains before returning', async () => {
    await approvedFeeds(6);
    await t.db.insert(interestKeywords).values({ enabled: true, keyword: 'HBM' });
    const slot = at('12:00');
    vi.spyOn(Date, 'now').mockReturnValue(slot.getTime());
    const release = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    let active = 0;
    let peak = 0;
    let fetched = 0;
    function check() {
      if (fetched === 6 && active === 2) started.resolve();
    }
    plain.mockImplementation((url) => {
      fetched++;
      check();
      return Promise.resolve(batch(url, 2));
    });
    vi.mocked(fetch).mockImplementation(async () => {
      active++;
      peak = Math.max(peak, active);
      check();
      await release.promise;
      active--;
      return classified();
    });
    const scan = runScheduledCollection(t.db, slot, undefined, options);
    const timeout = setTimeout(() => started.resolve(), 5000);
    await started.promise;
    clearTimeout(timeout);
    const held = { fetched, active };
    release.resolve();
    expect(await scan).toMatchObject({ succeeded: 6, matchedItems: 12 });
    expect(held).toEqual({ fetched: 6, active: 2 });
    expect(peak).toBe(2);
    expect(active).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(12);
    expect(await t.db.select().from(schema.issueEvidence)).toHaveLength(12);
  });

  it('shares a bounded backlog across feeds and skips attached articles before the next handoff', async () => {
    for (let i = 0; i < 8; i++) await add({ feedUrl: feed + '/' + String(i) });
    const release = Promise.withResolvers<void>();
    const feeds = new Set<string>();
    const firstRound = new Set<number>();
    let fetched = 0;
    // The second wave of four fetches starts only after all four initial
    // responses have handed their batches to the pool. Keep it full until then.
    plain.mockImplementation(async (url) => {
      if (++fetched <= 4) feeds.add(url);
      else {
        if (fetched === 8) release.resolve();
        await release.promise;
      }
      return batch(url, feeds.has(url) ? 34 : 0);
    });
    const original = triage.triageItem;
    const calls = vi.spyOn(triage, 'triageItem').mockImplementation(async (db, id, input) => {
      if (calls.mock.calls.length <= 4) firstRound.add(input!.source.id);
      await release.promise;
      return original(db, id, input);
    });
    const now = vi.spyOn(Date, 'now');
    const initial = new Date('2090-01-02T08:00:00+09:00');
    now.mockReturnValue(initial.getTime());
    const timeout = setTimeout(() => release.resolve(), 5000);
    try {
      await runScheduledCollection(t.db, initial);
    } finally {
      clearTimeout(timeout);
      release.resolve();
    }
    expect(firstRound.size).toBe(4);
    // Two workers plus 128 waiting. The six deferred bodies must not be
    // consumed as missing even when their database time predates this slot.
    expect(calls).toHaveBeenCalledTimes(130);
    expect(await t.db.select().from(schema.issueEvidence)).toHaveLength(130);
    const later = new Date(initial.getTime() + 15 * 60_000);
    now.mockReturnValue(later.getTime());
    await runScheduledCollection(t.db, later);
    expect(calls).toHaveBeenCalledTimes(136);
    const evidence = await t.db.select().from(schema.issueEvidence);
    expect(evidence).toHaveLength(136);
    expect(evidence.every((row) => row.classification === 'skipped_unapproved')).toBe(true);
  });

  it.each(['drain', 'slot'])(
    'stops queued classifications at %s and retries with fresh bodies',
    async (stop) => {
      await approvedFeeds(1);
      const drain = new AbortController();
      const slot = at('12:00');
      const now = vi.spyOn(Date, 'now').mockReturnValue(slot.getTime());
      plain.mockImplementation((url) => Promise.resolve(batch(url, 4)));
      vi.mocked(fetch)
        .mockImplementationOnce(() => {
          if (stop === 'drain') drain.abort();
          else now.mockReturnValue(at('12:15').getTime());
          return Promise.resolve(classified());
        })
        .mockImplementation(() => Promise.resolve(classified()));
      await runScheduledCollection(t.db, slot, drain.signal, options);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(await t.db.select().from(schema.issueEvidence)).toMatchObject([
        { classification: 'classified' },
      ]);
      now.mockReturnValue(at('12:15').getTime());
      await runScheduledCollection(t.db, at('12:15'), undefined, options);
      expect(fetch).toHaveBeenCalledTimes(4);
      const evidence = await t.db.select().from(schema.issueEvidence);
      expect(evidence).toHaveLength(4);
      expect(evidence.every((row) => row.classification === 'classified')).toBe(true);
    },
  );

  it('records all 61 general scans, including 23:00 but never 23:15, even with no feeds', async () => {
    await add({ enabled: false });
    for (let i = 0; i <= 60; i++) {
      const slot = new Date(at('08:00').getTime() + i * 900_000);
      vi.spyOn(Date, 'now').mockReturnValue(slot.getTime() + 400);
      expect(await runScheduledCollection(t.db, slot)).toMatchObject({
        mode: 'general',
        status: 'disabled',
      });
    }
    expect(await run('23:15')).toMatchObject({ status: 'stale' });
    expect(await run('07:45')).toMatchObject({ status: 'stale' });
    expect(await run('22:45', '23:00')).toMatchObject({ status: 'stale' });
    expect(await run('23:00', '23:01')).toMatchObject({ status: 'stale' });
    expect(await run('07:00', '08:00')).toMatchObject({ status: 'stale', mode: 'archive' });
    const rows = await t.db.select().from(collectionRuns);
    expect(rows).toHaveLength(61);
    for (const row of rows)
      expect(row).toMatchObject({
        origin: 'source',
        sourceId: null,
        status: 'disabled',
        itemCount: 0,
      });
    expect(plain).not.toHaveBeenCalled();
  });

  it('archives only opted-in official items overnight and never delivers an alert', async () => {
    const id = await add({ nightCollection: true });
    await add({ feedUrl: feed + '/day' });
    await add({ feedUrl: feed + '/wire', kind: 'wire', method: 'rss', nightCollection: true });
    await t.db.insert(interestKeywords).values({ enabled: true, keyword: 'HBM' });
    for (const time of ['00:00', '07:00']) {
      expect(await run(time)).toMatchObject({
        mode: 'archive',
        succeeded: 1,
        disabled: 0,
        matchedItems: 0,
      });
    }
    expect(plain).toHaveBeenCalledTimes(2);
    expect(await t.db.select().from(collectionRuns)).toMatchObject([
      { sourceId: id },
      { sourceId: id },
    ]);
    expect(await t.db.select().from(collectedItems)).toHaveLength(1);
    expect(await t.db.select().from(adminAlerts)).toEqual([]);
  });

  it('finishes the in-flight requests and stops claiming sources on shutdown', async () => {
    const drain = new AbortController();
    for (let n = 0; n < 7; n++) await add({ feedUrl: feed + '/' + String(n) });
    const slot = at('12:00');
    vi.spyOn(Date, 'now').mockReturnValue(slot.getTime());
    plain.mockImplementation((url) => {
      drain.abort();
      return Promise.resolve(response(url));
    });
    expect(await runScheduledCollection(t.db, slot, drain.signal)).toMatchObject({
      status: 'incomplete',
      succeeded: 4,
    });
    expect(plain).toHaveBeenCalledTimes(4);
  });

  it('rechecks the night flag and the current clock after HTTP', async () => {
    const id = await add({ nightCollection: true });
    plain.mockImplementationOnce(async (url) => {
      await t.db
        .update(allowedSources)
        .set({ nightCollection: false })
        .where(eq(allowedSources.id, id));
      return response(url);
    });
    expect(await run('02:00')).toMatchObject({ mode: 'archive', disabled: 1 });
    plain.mockImplementationOnce((url) => {
      vi.spyOn(Date, 'now').mockReturnValue(at('23:01').getTime());
      return Promise.resolve(response(url));
    });
    expect(await run('23:00')).toMatchObject({ disabled: 1 });
    expect(await t.db.select().from(collectedItems)).toEqual([]);
  });

  it('keeps successful evidence and records a failed feed and a missing key independently', async () => {
    const ok = await add();
    const bad = await add({ feedUrl: feed + '/bad' });
    const off = await add({ feedUrl: keyed });
    plain.mockImplementation((url) => {
      if (url.endsWith('/bad')) return Promise.reject(new CollectionError('timeout'));
      return Promise.resolve(response(url));
    });
    expect(await run('08:00', '08:01')).toMatchObject({
      succeeded: 1,
      disabled: 1,
      failed: 1,
      matchedItems: 0,
    });
    expect(secret).not.toHaveBeenCalled();
    expect(await t.db.select().from(collectionRuns).orderBy(collectionRuns.sourceId)).toMatchObject(
      [
        { sourceId: ok, status: 'succeeded', itemCount: 1 },
        { sourceId: bad, status: 'failed', failure: 'timeout' },
        { sourceId: off, status: 'disabled', failure: 'missing_key' },
      ],
    );
  });

  it('counts a shared item once even when a match is beyond the stored title', async () => {
    await add();
    await add({ feedUrl: feed + '/second' });
    await t.db.insert(interestKeywords).values({ enabled: true, keyword: '추가 공시' });
    const retained = '가'.repeat(300);
    plain.mockImplementation((url) => Promise.resolve(response(url, retained + ' 추가 공시')));
    expect(await run('11:30')).toMatchObject({ succeeded: 2, matchedItems: 1 });
    expect(await t.db.select().from(collectedItems)).toMatchObject([{ title: retained }]);
    expect(await t.db.select().from(schema.collectionObservations)).toHaveLength(2);
  });

  it('does not join words across the title and body', async () => {
    await add();
    await t.db.insert(interestKeywords).values({ enabled: true, keyword: '발표 this' });
    expect(await run('10:15')).toMatchObject({ succeeded: 1, matchedItems: 0 });
  });

  it('compares active keywords against the full response within the applicable category', async () => {
    const category = await createCategory(t.db, { autoGenerationAllowed: true });
    const other = await createCategory(t.db, { autoGenerationAllowed: true });
    await add({ categoryId: category.id });
    await t.db.insert(interestKeywords).values([
      { enabled: false, keyword: 'HBM' },
      { enabled: true, keyword: 'report', categoryId: other.id },
    ]);
    expect(await run('10:30')).toMatchObject({ succeeded: 1, matchedItems: 0 });
    await t.db
      .insert(interestKeywords)
      .values({ enabled: true, keyword: 'hbm report', categoryId: category.id });
    expect(await run('10:45')).toMatchObject({ succeeded: 1, matchedItems: 1 });
    expect(await t.db.select().from(collectedItems)).toHaveLength(1);
  });

  it('binds keys at request time only and refuses decoded response echoes', async () => {
    const id = await add({ feedUrl: keyed });
    expect(await run('08:30')).toMatchObject({ status: 'disabled', disabled: 1 });
    vi.stubEnv('COLLECTION_KEYS_BASE64', encode([{ ...binding, sourceId: id }]));
    secret.mockResolvedValueOnce(response(keyed, key));
    expect(await run('08:45')).toMatchObject({ failed: 1 });
    secret.mockResolvedValueOnce(response(keyed, key.replace('-', '%252d')));
    expect(await run('09:00')).toMatchObject({ failed: 1 });
    const result = await run('23:00', '23:00:03');
    expect(result).toMatchObject({ status: 'succeeded', succeeded: 1 });
    expect(secret).toHaveBeenCalledWith(keyed, domain, key);
    expect(plain).not.toHaveBeenCalled();
    const rows = await t.db.select().from(collectedItems);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify([rows, result, await t.db.select().from(collectionRuns)])).not.toContain(
      key,
    );
  });
});
