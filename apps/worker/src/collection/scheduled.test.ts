import { randomUUID } from 'node:crypto';
import { ensureAutomationAccount, schema } from '@buddha/db';
import {
  connectTestDb,
  createCategory,
  createUser,
  hasTestDb,
  setReleaseSetting,
  waitForLockWaiter,
  type TestDb,
} from '@buddha/db/test';
import { CLAUDE_DAILY_DRAFT_LIMIT, CLAUDE_GENERATION_SETTINGS as keys } from '@buddha/shared';
import {
  CollectionError,
  fetchKeyedDocument,
  fetchPublicDocument,
} from '@buddha/shared/public-http';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as generation from '../jobs/claude-generation.js';
import { rssOf } from '../test/rss.js';
import { collectSource } from './collect.js';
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
  ...rssOf([
    {
      url: 'https://body.go.kr/release',
      title,
      body: 'This is the new HBM   report, a public release.',
      publishedAt: '2026-12-15T02:00:00Z',
    },
  ]),
});
const batch = (url: string, count: number, prefix = 'HBM public release for ' + url) => ({
  ...response(url),
  ...rssOf(
    Array.from({ length: count }, (_, i) => ({
      url: url + '/article/' + String(i),
      title: '공식 발표 ' + String(i),
      body: prefix + ' item ' + String(i),
      publishedAt: '2026-12-15T02:00:00Z',
    })),
  ),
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
      {
        type: 'text',
        text: JSON.stringify({
          categoryIds: [],
          issueId: null,
          marketId: null,
          stage: 'reported',
          resultKnown: false,
          sameQuestionMarketId: null,
        }),
      },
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
    await createCategory(t.db, { slug: 'science', nameKo: '과학', autoGenerationAllowed: true });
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
    return adminId;
  }

  // Populate already attached groups without invoking either model. The next
  // scheduled scans must observe the full articles again to attempt a draft.
  async function prepareDrafts(feedCount: number, singleIssue = false) {
    const adminId = await approvedFeeds(feedCount);
    await ensureAutomationAccount(t.db);
    await setReleaseSetting(t.db, {
      adminId,
      key: CLAUDE_DAILY_DRAFT_LIMIT.key,
      value: 10,
      status: 'approved',
    });
    for (const { sourceId } of await t.db.select().from(schema.sourceArticleApprovals))
      expect((await collectSource(t.db, sourceId)).status).toBe('succeeded');
    const items = await t.db.select().from(collectedItems);
    const leads = singleIssue ? items.slice(0, 1) : items;
    const groups = await t.db
      .insert(schema.issueGroups)
      .values(leads.map(({ id }) => ({ leadItemId: id })))
      .returning();
    const byLead = new Map(groups.map(({ leadItemId, id }) => [leadItemId, id]));
    await t.db.insert(schema.issueEvidence).values(
      items.map(({ id }) => ({
        itemId: id,
        issueId: singleIssue ? groups[0]!.id : byLead.get(id)!,
        classification: 'skipped_unapproved' as const,
      })),
    );
    await t.db.insert(schema.issueStageDecisions).values(
      groups.map(({ id }) => ({
        issueId: id,
        adminId,
        reason: 'Public report',
        stage: 'reported' as const,
        resultKnown: false,
        reports: singleIssue ? items.length : 1,
      })),
    );
    await t.db.insert(schema.issuePromotions).values(
      groups.map(({ id }) => ({
        issueId: id,
        adminId,
        reason: 'Verified public release',
      })),
    );
    return items;
  }

  function draftScan(time: string) {
    const slot = at(time);
    vi.spyOn(Date, 'now').mockReturnValue(slot.getTime());
    return runScheduledCollection(t.db, slot, undefined, { fake: true });
  }

  it('rotates the bounded draft window within stable feeds as well as between them', async () => {
    plain.mockImplementation((url) => Promise.resolve(batch(url, 100, 'Public release')));
    const items = await prepareDrafts(2);
    expect(items).toHaveLength(200);
    // Feeds that Claude may not read supply no draft, so they take no part of the window.
    for (let i = 0; i < 2; i++) await add({ feedUrl: feed + '/unapproved/' + String(i) });
    const attempt = vi
      .spyOn(generation, 'runIssueDraft')
      .mockImplementation((_db, runId) => Promise.resolve({ runId, status: 'deferred' as const }));
    await draftScan('12:00');
    expect(attempt).toHaveBeenCalledTimes(128);
    await draftScan('12:15');
    expect(attempt).toHaveBeenCalledTimes(256);
    const reached = new Set(attempt.mock.calls.map(([, , , input]) => input.itemId));
    expect(reached).toEqual(new Set(items.map(({ id }) => id)));
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['issue', 'scan'] as const)(
    'stops redundant observations on a %s refusal',
    async (scope) => {
      plain.mockImplementation((url) => Promise.resolve(batch(url, 6, 'Public release')));
      const items = await prepareDrafts(1, scope === 'issue');
      expect(items).toHaveLength(6);
      const attempt = vi
        .spyOn(generation, 'runIssueDraft')
        .mockImplementation((_db, runId) =>
          Promise.resolve({ runId, status: 'deferred' as const, scope }),
        );
      await draftScan('12:00');
      expect(attempt).toHaveBeenCalledTimes(1);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it('tries older observations after pre-dispatch rejection only, skipping oversized bodies', async () => {
    plain.mockImplementation((url) =>
      Promise.resolve({
        ...response(url),
        ...rssOf(
          [
            '공공기관 일정이 다음 달에 확정됩니다.',
            '문의 press@example.org',
            '자료 문의 (010) 1234-5678',
            'x'.repeat(65_536),
          ].map((body, i) => ({
            url: url + '/article/' + String(i),
            title: '공공기관 공식 발표',
            body,
            publishedAt: '2026-12-15T02:0' + String(i) + ':00Z',
          })),
        ),
      }),
    );
    const items = await prepareDrafts(1, true);
    const older = items.find((item) => item.url.endsWith('/0'))!;
    const contact = items.find((item) => item.url.endsWith('/1'))!;
    const newer = items.find((item) => item.url.endsWith('/2'))!;
    const attempt = vi
      .spyOn(generation, 'runIssueDraft')
      .mockImplementationOnce((_db, runId) =>
        Promise.resolve({
          runId,
          status: 'invalid_response' as const,
        }),
      )
      .mockImplementationOnce((_db, runId) =>
        Promise.resolve({ runId, status: 'invalid_input' as const }),
      );
    await draftScan('12:00');
    expect(attempt).toHaveBeenCalledTimes(1);
    await draftScan('12:15');
    expect(attempt.mock.calls.map(([, , , input]) => input.itemId)).toEqual([
      newer.id,
      newer.id,
      contact.id,
      older.id,
    ]);
    // The real preflight rejects the contact detail without claiming a run.
    expect(await t.db.select().from(schema.claudeRuns)).toMatchObject([
      { kind: 'draft', status: 'succeeded' },
    ]);
    expect(await t.db.select().from(schema.issueDraftRuns)).toMatchObject([
      { itemId: older.id, lifecycle: 'active' },
    ]);
    expect(fetch).not.toHaveBeenCalled();
  });

  // Newest first. Quotes take the most room in a request, so the longer article costs less.
  const articles = {
    quoted: ' "text"'.repeat(1_500),
    longer: ' text'.repeat(2_400),
    longest: ' text'.repeat(12_000),
    shortest: '',
  };
  it.each([
    [0.01, Object.keys(articles), ['longer', 'shortest']],
    // Nothing is left for a draft of any size.
    [0.45, ['quoted'], []],
  ] as const)('drafts what still fits once %s of 0.45 USD is spent', async (spent, tried, made) => {
    plain.mockImplementation((url) =>
      Promise.resolve({
        ...response(url),
        ...rssOf(
          Object.entries(articles).map(([name, text], i) => ({
            url: url + '/' + name,
            title: '공식 발표 ' + name,
            body: 'Public release ' + name + text,
            publishedAt: '2026-12-15T02:0' + String(9 - i) + ':00Z',
          })),
        ),
      }),
    );
    await prepareDrafts(1);
    // The queue takes the issue collected last first.
    await t.asOwner('UPDATE collected_items SET collected_at = published_at');
    const [approval] = await t.db.select().from(schema.sourceArticleApprovals);
    await setReleaseSetting(t.db, {
      adminId: approval!.approvedBy,
      key: keys.dailyUsd.key,
      value: 0.45,
      status: 'approved',
    });
    const cost = BigInt(spent * 10_000_000);
    const now = new Date();
    await t.db.insert(schema.claudeRuns).values({
      id: randomUUID(),
      kind: 'validation',
      trigger: 'manual',
      model: 'claude-opus-5-5',
      promptVersion: 'semantic-v1',
      fake: true,
      status: 'invalid_response',
      reservedUsdE7: cost,
      costUsdE7: cost,
      inputTokens: 1,
      outputTokens: 1,
      startedAt: now,
      finishedAt: now,
    });
    const attempt = vi.spyOn(generation, 'runIssueDraft');
    await draftScan('12:00');
    const items = await t.db.select().from(collectedItems);
    const names = new Map(items.map(({ id, url }) => [id, url.split('/').at(-1)]));
    expect(attempt.mock.calls.map(([, , , input]) => names.get(input.itemId))).toEqual(tried);
    const drafts = await t.db.select().from(schema.issueDraftRuns);
    expect(drafts.map(({ itemId }) => names.get(itemId)).sort()).toEqual(made);
    // Later scans try again with one more record at most, after those drafts, and no other alert.
    for (const time of ['12:15', '12:30', '12:45']) await draftScan(time);
    const held = eq(schema.claudeRuns.status, 'budget_blocked');
    expect(await t.db.select().from(schema.claudeRuns).where(held)).toHaveLength(1 + made.length);
    expect(await t.db.select().from(adminAlerts)).toMatchObject([
      { type: 'claude_budget_limit', params: { period: 'daily' } },
    ]);
  });

  it('drafts from the next approved observation after promotion, never from a stored excerpt', async () => {
    await approvedFeeds(1);
    const actor = await ensureAutomationAccount(t.db);
    const [approval] = await t.db.select().from(schema.sourceArticleApprovals);
    const options = { fake: true };
    const scan = (time: string) => {
      const slot = at(time);
      vi.spyOn(Date, 'now').mockReturnValue(slot.getTime());
      return runScheduledCollection(t.db, slot, undefined, options);
    };
    await scan('11:00');
    const [group] = await t.db.select().from(schema.issueGroups);
    const adminId = approval!.approvedBy;
    await t.db
      .insert(schema.issuePromotions)
      .values({ issueId: group!.id, adminId, reason: 'Verified public release' });
    // The launch limit would draft at once. An admin took it back to 미정.
    const key = CLAUDE_DAILY_DRAFT_LIMIT.key;
    await setReleaseSetting(t.db, { adminId, key, value: null, status: 'undecided' });
    await scan('11:15');
    expect(await t.db.select().from(schema.issueDraftRuns)).toEqual([]);
    await setReleaseSetting(t.db, {
      adminId,
      key: CLAUDE_DAILY_DRAFT_LIMIT.key,
      value: 10,
      status: 'approved',
    });
    plain.mockImplementationOnce((url) =>
      Promise.resolve({ ...response(url), redirectedFrom: [url + '/redirect'] }),
    );
    await scan('11:30');
    plain.mockImplementationOnce((url) => Promise.resolve(response(url, '바뀐 제목')));
    await scan('11:45');
    expect(await t.db.select().from(schema.issueDraftRuns)).toEqual([]);
    await scan('12:00');
    await scan('12:15');
    const drafts = await t.db.select().from(schema.issueDraftRuns);
    expect(drafts).toMatchObject([
      { issueId: group!.id, lifecycle: 'active', approvalId: approval!.id },
    ]);
    expect(await t.db.select().from(schema.markets)).toMatchObject([
      { id: drafts[0]!.marketId, createdBy: actor.id, status: 'draft' },
    ]);
    expect(fetch).not.toHaveBeenCalled();
  });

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

  describe('while Claude gives no answers', () => {
    const { claudeOutages, claudeRuns, issueEvidence } = schema;
    const scan = (time: string) => {
      const slot = at(time);
      vi.spyOn(Date, 'now').mockReturnValue(slot.getTime());
      return runScheduledCollection(t.db, slot, undefined, options);
    };
    const refuse = (status: number) =>
      vi
        .mocked(fetch)
        .mockReset()
        .mockImplementation(() =>
          Promise.resolve(Response.json({ type: 'error', error: {} }, { status })),
        );
    // The wait is counted on the database's clock, so move the outage instead.
    const passWait = () =>
      t.asOwner(`UPDATE claude_outages SET started_at = started_at - interval '5 hours',
        failed_at = failed_at - interval '5 hours', retry_at = retry_at - interval '5 hours'`);

    it('stops at a refused key, keeps 128 articles waiting and classifies them once it works', async () => {
      const adminId = await approvedFeeds(2);
      plain.mockImplementation((url) => Promise.resolve(batch(url, 64)));
      refuse(401);
      await scan('12:00');
      // At most one call for each of the two classifiers, under way before the first answer.
      const refused = vi.mocked(fetch).mock.calls.length;
      expect(refused).toBeLessThanOrEqual(2);
      expect(await t.db.select().from(collectedItems)).toHaveLength(128);
      expect(await t.db.select().from(issueEvidence)).toEqual([]);
      expect(await t.db.select().from(claudeRuns)).toMatchObject(
        Array(refused).fill({ status: 'provider_error', failure: 'auth', costUsdE7: 0n }),
      );
      const alerts = () => t.db.select().from(adminAlerts);
      expect(await alerts()).toMatchObject([
        { type: 'claude_unavailable', params: { cause: 'auth', fake: false } },
      ]);
      expect(await t.db.select().from(schema.adminAlertDeliveries)).toMatchObject([
        { recipientId: adminId, channel: 'email' },
      ]);

      await scan('12:15');
      expect(fetch).toHaveBeenCalledTimes(refused);

      // Still refused after the wait: one call tries for everybody, and the wait doubles.
      await passWait();
      await scan('12:30');
      expect(fetch).toHaveBeenCalledTimes(refused + 1);
      expect(await t.db.select().from(claudeOutages)).toMatchObject([
        { cause: 'auth', waitMinutes: 60, endedAt: null },
      ]);
      expect(await t.db.select().from(issueEvidence)).toEqual([]);

      await passWait();
      vi.mocked(fetch)
        .mockReset()
        .mockImplementation(() => Promise.resolve(classified()));
      await scan('12:45');
      const evidence = await t.db.select().from(issueEvidence);
      expect(evidence).toHaveLength(128);
      expect(evidence.every((row) => row.classification === 'classified')).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(128);
      expect(await t.db.select().from(claudeOutages)).toMatchObject([
        { endedAt: expect.any(Date) as Date },
      ]);
      expect(await alerts()).toHaveLength(1);
    });

    it('still groups what needs no call when an approved feed comes first', async () => {
      await approvedFeeds(1);
      plain.mockImplementation((url) => Promise.resolve(batch(url, 3)));
      refuse(401);
      await scan('12:00');
      expect(fetch).toHaveBeenCalledOnce();
      // The article of that call has waited for too long. The other two still need Claude.
      const [failed] = await t.db.select().from(claudeRuns);
      await t.asOwner(
        `UPDATE collected_items SET collected_at = collected_at - interval '73 hours' WHERE id = $1`,
        [failed!.itemId],
      );
      const local = await add({ feedUrl: feed + '/unapproved' });
      const classify = vi.spyOn(generation, 'runArticleClassification');
      plain.mockImplementation(async (url) => {
        if (url.endsWith('/unapproved')) {
          // Its articles arrive once the approved feed has met the outage.
          await vi.waitFor(() => expect(classify).toHaveBeenCalled());
          await classify.mock.results[0]!.value;
        }
        return batch(url, 3);
      });
      await scan('12:15');
      expect(fetch).toHaveBeenCalledOnce();
      const groups = await t.db
        .select({ sourceId: collectedItems.sourceId, classification: issueEvidence.classification })
        .from(issueEvidence)
        .innerJoin(collectedItems, eq(collectedItems.id, issueEvidence.itemId));
      expect(groups.filter(({ sourceId }) => sourceId === local)).toEqual(
        Array(3).fill({ sourceId: local, classification: 'skipped_unapproved' }),
      );
      expect(groups.filter(({ sourceId }) => sourceId !== local)).toMatchObject([
        { classification: 'failed' },
      ]);
    });

    it('leaves the call that tries again to the first article held back', async () => {
      await approvedFeeds(1);
      plain.mockImplementation((url) => Promise.resolve(batch(url, 1)));
      refuse(400);
      await scan('12:00');
      expect(fetch).toHaveBeenCalledOnce();
      plain.mockImplementation((url) => Promise.resolve(batch(url, 3)));
      const original = generation.runArticleClassification;
      const classify = vi.spyOn(generation, 'runArticleClassification');
      // The wait is over just after the first new article met the outage.
      classify.mockImplementationOnce(async (...args) => {
        const result = await original(...args);
        await passWait();
        return result;
      });
      await scan('12:15');
      expect(classify).toHaveBeenCalledTimes(3);
      expect(fetch).toHaveBeenCalledOnce();
      expect(await t.db.select().from(claudeOutages)).toMatchObject([
        { cause: 'request', waitMinutes: 30, endedAt: null },
      ]);

      const sent: string[] = [];
      vi.mocked(fetch).mockImplementation((_url, init) => {
        sent.push(/item (\d)/.exec(init!.body as string)![1]!);
        return Promise.resolve(classified());
      });
      await scan('12:30');
      // The refused article still goes last.
      expect(sent).toHaveLength(3);
      expect(sent.at(-1)).toBe('0');
      expect(await t.db.select().from(issueEvidence)).toHaveLength(3);
    });

    it('leaves that call to a waiting article rather than to a draft', async () => {
      plain.mockImplementation((url) => Promise.resolve(batch(url, 1, 'Public release')));
      await prepareDrafts(1);
      plain.mockImplementation((url) => Promise.resolve(batch(url, 2, 'Public release')));
      refuse(401);
      await scan('12:00');
      expect(fetch).toHaveBeenCalledOnce();
      const original = generation.runArticleClassification;
      vi.spyOn(generation, 'runArticleClassification').mockImplementationOnce(async (...args) => {
        const result = await original(...args);
        await passWait();
        return result;
      });
      const draft = vi.spyOn(generation, 'runIssueDraft');
      await scan('12:15');
      expect(draft).toHaveBeenCalledOnce();
      expect(fetch).toHaveBeenCalledOnce();
      await scan('12:30');
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(await t.db.select().from(claudeRuns)).toMatchObject([
        { kind: 'classification' },
        { kind: 'classification' },
      ]);
    });

    it('stops after three provider errors in a row', async () => {
      await approvedFeeds(1);
      plain.mockImplementation((url) => Promise.resolve(batch(url, 20)));
      refuse(503);
      await scan('12:00');
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(await t.db.select().from(adminAlerts)).toMatchObject([
        { type: 'claude_unavailable', params: { cause: 'server', fake: false } },
      ]);
      expect(await t.db.select().from(issueEvidence)).toEqual([]);
    });

    it('takes an article up again after a provider error, behind the others, and gives up after three', async () => {
      await approvedFeeds(1);
      const failing = 'item 1';
      const sent: string[] = [];
      vi.mocked(fetch)
        .mockReset()
        .mockImplementation((_url, init) => {
          const [, article] = /item (\d)/.exec(init!.body as string)!;
          sent.push(article!);
          return Promise.resolve(
            failing.endsWith(article!)
              ? Response.json({ type: 'error', error: {} }, { status: 500 })
              : classified(),
          );
        });
      for (const [index, time] of ['12:00', '12:15', '12:30', '12:45'].entries()) {
        plain.mockImplementation((url) => Promise.resolve(batch(url, index + 2)));
        await scan(time);
      }
      expect(sent.slice(2)).toEqual(['2', '1', '3', '1', '4']);
      const evidence = await t.db.select().from(issueEvidence);
      expect(evidence.map((row) => row.classification).sort()).toEqual([
        ...Array<string>(4).fill('classified'),
        'failed',
      ]);
      // Only the last failure is news: the others were tried again.
      expect(await t.db.select().from(adminAlerts)).toMatchObject([
        { type: 'generation_failed', params: { kind: 'classification', reason: 'provider_error' } },
      ]);
    });

    it('classifies on a later scan what the budget kept back', async () => {
      const adminId = await approvedFeeds(1);
      const budget = (value: number) =>
        setReleaseSetting(t.db, { adminId, key: keys.dailyUsd.key, value, status: 'approved' });
      await budget(0.01);
      // What is left of the day is less than one classification reserves.
      const now = new Date();
      await t.db.insert(claudeRuns).values({
        id: randomUUID(),
        kind: 'validation',
        trigger: 'manual',
        model: 'claude-opus-5-5',
        promptVersion: 'semantic-v1',
        fake: false,
        status: 'invalid_response',
        reservedUsdE7: 90_000n,
        costUsdE7: 90_000n,
        inputTokens: 1_000,
        outputTokens: 0,
        startedAt: now,
        finishedAt: now,
      });
      plain.mockImplementation((url) => Promise.resolve(batch(url, 3)));
      vi.mocked(fetch).mockImplementation(() => Promise.resolve(classified()));
      await scan('12:00');
      await scan('12:15');
      expect(fetch).not.toHaveBeenCalled();
      expect(await t.db.select().from(issueEvidence)).toEqual([]);
      // One receipt for each article, however often it was held back.
      const held = eq(claudeRuns.status, 'budget_blocked');
      expect(await t.db.select().from(claudeRuns).where(held)).toHaveLength(3);
      await budget(10);
      await scan('12:30');
      expect(fetch).toHaveBeenCalledTimes(3);
      const evidence = await t.db.select().from(issueEvidence);
      expect(evidence.map((row) => row.classification)).toEqual(Array(3).fill('classified'));
    });

    it('groups an article still in its feed after 72 hours without another call', async () => {
      await approvedFeeds(1);
      refuse(500);
      await scan('12:00');
      expect(fetch).toHaveBeenCalledOnce();
      expect(await t.db.select().from(issueEvidence)).toEqual([]);
      await t.asOwner(
        `UPDATE collected_items SET collected_at = collected_at - interval '73 hours'`,
      );
      await scan('12:15');
      expect(fetch).toHaveBeenCalledOnce();
      expect(await t.db.select().from(issueEvidence)).toMatchObject([{ classification: 'failed' }]);
    });
  });

  it.each([
    ['12:00', '12:10:59', true],
    ['12:00', '12:11:01', false],
    ['22:45', '22:55:59', true],
    ['22:45', '22:59:00', false],
    // The last scan of the day has one minute, too little for any draft.
    ['23:00', '23:00:01', false],
  ] as const)(
    'starts a draft of the %s scan at %s only if it ends before the next scan (%s)',
    async (time, now, starts) => {
      await prepareDrafts(1);
      const attempt = vi
        .spyOn(generation, 'runIssueDraft')
        .mockImplementation((_db, runId) =>
          Promise.resolve({ runId, status: 'succeeded' as const }),
        );
      vi.spyOn(Date, 'now').mockReturnValue(at(now).getTime());
      const result = await runScheduledCollection(t.db, at(time), undefined, { fake: true });
      expect(result).toMatchObject({ status: 'succeeded', succeeded: 1 });
      expect(attempt).toHaveBeenCalledTimes(starts ? 1 : 0);
    },
  );

  it('starts no further draft once the last one took the time of the next', async () => {
    plain.mockImplementation((url) => Promise.resolve(batch(url, 3, 'Public release')));
    await prepareDrafts(1);
    const attempt = vi.spyOn(generation, 'runIssueDraft').mockImplementation((_db, runId) => {
      vi.spyOn(Date, 'now').mockReturnValue(at('12:12').getTime());
      return Promise.resolve({ runId, status: 'succeeded' as const });
    });
    await draftScan('12:00');
    expect(attempt).toHaveBeenCalledOnce();
  });

  it('starts no draft that waited for a lock until its time was over', async () => {
    await prepareDrafts(1);
    const slot = at('12:00');
    vi.spyOn(Date, 'now').mockReturnValue(at('12:10:59').getTime());
    let scan!: ReturnType<typeof runScheduledCollection>;
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('buddha:claude-spend'), 0)`);
      scan = runScheduledCollection(t.db, slot, undefined, { fake: true });
      await waitForLockWaiter(t.db.$client, 'the draft waits for the spend lock');
      vi.spyOn(Date, 'now').mockReturnValue(at('12:11:01').getTime());
    });
    expect(await scan).toMatchObject({ status: 'succeeded' });
    expect(await t.db.select().from(schema.claudeRuns)).toEqual([]);
    expect(await t.db.select().from(schema.issueDraftRuns)).toEqual([]);
  });

  describe('overnight', () => {
    const { claudeRuns, issueDraftRuns, issueEvidence } = schema;
    async function addEvent(adminId: string, keywords: string[], onDuty: boolean) {
      const [category] = await t.db.select().from(schema.categories);
      const day = 86_400_000;
      const now = new Date().getTime();
      await t.db.transaction(async (tx) => {
        const [event] = await tx
          .insert(schema.calendarEvents)
          .values({
            title: '공식 행사',
            keywords,
            categoryId: category!.id,
            respondFrom: new Date('2026-12-14T00:00:00Z'),
            // An event whose response has ended has nobody on duty.
            startsAt: new Date(onDuty ? now + day : '2026-12-15T02:00:00Z'),
            endsAt: new Date(onDuty ? now + 2 * day : '2026-12-15T04:00:00Z'),
            updatedBy: adminId,
          })
          .returning();
        await tx.insert(schema.calendarEventAdmins).values({ eventId: event!.id, adminId });
      });
    }
    async function setUp(keywords: string[], onDuty: boolean) {
      const adminId = await approvedFeeds(2);
      await ensureAutomationAccount(t.db);
      // Collected at night like any official source, but not approved for Claude.
      await add({ feedUrl: feed + '/archive', nightCollection: true });
      await setReleaseSetting(t.db, {
        adminId,
        key: CLAUDE_DAILY_DRAFT_LIMIT.key,
        value: 10,
        status: 'approved',
      });
      await addEvent(adminId, keywords, onDuty);
      const other = {
        title: '다른 소식',
        body: 'Another public matter altogether.',
        publishedAt: '2026-12-15T02:00:00Z',
      };
      plain.mockImplementation((url) =>
        Promise.resolve({
          ...response(url),
          ...rssOf([
            {
              ...other,
              url: url + '/story',
              title: '공식 행사 준비',
              body: 'The HBM event is confirmed by publisher ' + url.split('/').at(-1)!,
            },
            { ...other, url: url + '/other' },
          ]),
        }),
      );
    }

    it('drafts for an event with an admin on duty and leaves the rest for the morning', async () => {
      await setUp(['HBM'], true);
      expect(await draftScan('02:00')).toMatchObject({ mode: 'archive', succeeded: 3 });
      const items = await t.db.select().from(collectedItems);
      const related = items.filter(({ url }) => /\/feed\/\d\/story$/.test(url)).map(({ id }) => id);
      expect(related).toHaveLength(2);
      const evidence = await t.db.select().from(issueEvidence);
      expect(evidence.map(({ itemId }) => itemId).sort()).toEqual([...related].sort());
      const drafts = await t.db.select().from(issueDraftRuns);
      expect(drafts).toMatchObject([{ lifecycle: 'active' }]);
      expect(await t.db.select().from(claudeRuns)).toHaveLength(3);

      await draftScan('08:00');
      expect(await t.db.select().from(issueEvidence)).toHaveLength(6);
      expect(await t.db.select().from(issueDraftRuns)).toHaveLength(1);
    });

    it('moves the draft window on from one hour to the next, and from night to night', async () => {
      plain.mockImplementation((url) => Promise.resolve(batch(url, 100, 'The HBM event')));
      const items = await prepareDrafts(2);
      const [approval] = await t.db.select().from(schema.sourceArticleApprovals);
      await addEvent(approval!.approvedBy, ['HBM'], true);
      for (let i = 0; i < 2; i++)
        await add({ feedUrl: feed + '/archive/' + String(i), nightCollection: true });
      const attempt = vi
        .spyOn(generation, 'runIssueDraft')
        .mockImplementation((_db, runId) =>
          Promise.resolve({ runId, status: 'deferred' as const }),
        );
      const tried = async (scan: Promise<unknown>) => {
        attempt.mockClear();
        await scan;
        return attempt.mock.calls.map(([, , , input]) => input.itemId);
      };
      const last = await tried(draftScan('07:00'));
      expect(last).toHaveLength(128);
      const first = await tried(draftScan('00:00'));
      const second = await tried(draftScan('01:00'));
      expect(new Set([...first, ...second])).toEqual(new Set(items.map(({ id }) => id)));
      const midnight = new Date(at('00:00').getTime() + 86_400_000);
      vi.spyOn(Date, 'now').mockReturnValue(midnight.getTime());
      const next = await tried(runScheduledCollection(t.db, midnight, undefined, { fake: true }));
      expect(new Set([...last, ...next])).toEqual(new Set(items.map(({ id }) => id)));
    });

    it.each([
      ['nothing about the event was published', ['다른 행사'], true],
      ['nobody is on duty any more', ['HBM'], false],
    ] as const)('calls Claude for nothing when %s', async (_name, keywords, onDuty) => {
      await setUp([...keywords], onDuty);
      const result = await draftScan('02:00');
      // Without duty only the sources marked for the night are read at all.
      expect(result).toMatchObject({ mode: 'archive', succeeded: onDuty ? 3 : 1 });
      expect(await t.db.select().from(claudeRuns)).toEqual([]);
      expect(await t.db.select().from(issueEvidence)).toEqual([]);
      expect(await t.db.select().from(issueDraftRuns)).toEqual([]);
    });

    it('drafts nothing if the admin leaves the event while the feeds are read', async () => {
      await setUp(['HBM'], true);
      const original = triage.triageItem;
      vi.spyOn(triage, 'triageItem').mockImplementation(async (...args) => {
        const id = await original(...args);
        await t.db.update(schema.calendarEvents).set({ cancelledAt: new Date() });
        return id;
      });
      await draftScan('02:00');
      expect(await t.db.select().from(issueEvidence)).toHaveLength(2);
      expect(await t.db.select().from(issueDraftRuns)).toEqual([]);
    });

    it.each(['ends', 'loses its admin'] as const)(
      'makes no further draft once the event %s during the first one',
      async (change) => {
        await setUp(['HBM'], true);
        plain.mockImplementation((url) =>
          Promise.resolve(batch(url, 2, 'The HBM event is public')),
        );
        const original = generation.runIssueDraft;
        const attempt = vi
          .spyOn(generation, 'runIssueDraft')
          .mockImplementation(async (...args) => {
            const result = await original(...args);
            const hoursAgo = (hours: number) => new Date(new Date().getTime() - hours * 3_600_000);
            if (change === 'ends')
              await t.db
                .update(schema.calendarEvents)
                .set({ startsAt: hoursAgo(2), endsAt: hoursAgo(1) });
            else await t.db.update(schema.profiles).set({ role: 'user' });
            return result;
          });
        await draftScan('02:00');
        const issues = await t.db.select().from(schema.issueGroups);
        expect(issues.length).toBeGreaterThan(1);
        expect(attempt).toHaveBeenCalled();
        expect(await t.db.select().from(issueDraftRuns)).toHaveLength(1);
      },
    );
  });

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
    await add({ feedUrl: feed + '/wire', kind: 'wire', nightCollection: true });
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
