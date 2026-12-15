import { randomUUID } from 'node:crypto';
import { lockAdminRoles, lockIssue, schema, type Db } from '@buddha/db';
import { completeOnboarding, createCategory } from '@buddha/db/test';
import {
  ISSUE_PAGE_SIZE,
  ISSUE_EVIDENCE_LIMIT,
  adminIssueQueueSchema,
  type FeedReview,
} from '@buddha/shared';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AdminGuard } from '../auth/admin.guard.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { hasTestInfra } from '../test/setup-env.js';
import { waitForLockWaiter } from '../test/wait.js';

const {
  profiles,
  adminActions,
  allowedSources: sources,
  sourceArticleApprovals: approvals,
  collectedItems,
  issueGroups,
  issueEvidence,
  issuePromotions,
} = schema;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
const path = '/api/v1/admin/issues';
const origin = 'http://localhost:3000';
const reason = '원문 이용 범위를 확인했습니다.';

describe.skipIf(!hasTestInfra)('admin issue triage and Claude feed permissions (#439)', () => {
  let t: TestApp;
  let actor: TestUser;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });
  async function grant(user: TestUser) {
    await t.db.update(profiles).set({ role: 'admin' }).where(eq(profiles.userId, user.id));
    await t.app.get(AdminGuard).invalidate(user.id);
  }
  beforeEach(async () => {
    await t.reset();
    actor = await signUpTestUser(t);
    await grant(actor);
    await completeOnboarding(t.db, { userId: actor.id });
  });

  function send(
    method: 'GET' | 'POST' | 'PUT',
    suffix = '',
    body?: object,
    user = actor,
    from = origin,
  ) {
    return t.app.inject({
      method,
      url: path + suffix,
      headers: { origin: from, cookie: user.cookie },
      ...(body ? { payload: { expectedAccountId: user.id, ...body } } : {}),
    });
  }
  async function list(offset?: number) {
    const res = await send('GET', offset === undefined ? '' : '?offset=' + String(offset));
    expect(res.statusCode, res.body).toBe(200);
    const data = res.json<{ data: unknown }>().data;
    const parsed = adminIssueQueueSchema.parse(data);
    expect(data).toEqual(parsed);
    return parsed;
  }
  function promote(id: string, expectedReports = 1) {
    return send('POST', '/' + id + '/promote', { expectedReports, reason: '  ' + reason + '  ' });
  }
  function decision(feed: FeedReview, approved: boolean) {
    return {
      expectedUpdatedAt: feed.updatedAt,
      expectedApprovalId: feed.approvalId,
      approved,
      vetted: approved,
      reason,
    };
  }
  function set(feed: FeedReview, approved: boolean) {
    return send('PUT', '/feeds/' + String(feed.id), decision(feed, approved));
  }
  function audit() {
    return t.db
      .select()
      .from(adminActions)
      .where(
        inArray(adminActions.type, [
          'issue_promote',
          'source_article_approve',
          'source_article_revoke',
        ]),
      );
  }

  async function source(
    domain = 'news.example',
    enabled = true,
    feedUrl = 'https://' + domain + '/rss',
  ) {
    const [row] = await t.db
      .insert(sources)
      .values({
        name: domain,
        kind: 'official',
        method: 'rss',
        domain,
        feedUrl,
        enabled,
        expectedIntervalMinutes: 60,
      })
      .returning();
    return {
      id: row!.id,
      name: domain,
      feedUrl,
      updatedAt: row!.updatedAt.toISOString(),
      approvalId: null,
    };
  }
  async function article(domain: string, hash: string) {
    const feed = await source(domain);
    const url = 'https://' + domain + '/article';
    const [item] = await t.db
      .insert(collectedItems)
      .values({
        sourceId: feed.id,
        sourceName: feed.name,
        sourceKind: 'official',
        title: '발표 일정 확정',
        excerpt: '검토 목록에 포함하지 않는 내용',
        publishedAt: new Date(),
        canonicalUrl: url,
        url,
        fingerprint: hash.repeat(64),
      })
      .returning();
    return item!;
  }
  async function issue() {
    const lead = await article('first.example', 'a');
    const [group] = await t.db.insert(issueGroups).values({ leadItemId: lead.id }).returning();
    await t.db
      .insert(issueEvidence)
      .values({ issueId: group!.id, itemId: lead.id, classification: 'skipped_unapproved' });
    return { id: group!.id, lead };
  }

  async function reports(count: number) {
    const feed = await source();
    const start = Date.parse('2026-11-19T00:00:00Z');
    const items = await t.db
      .insert(collectedItems)
      .values(
        Array.from({ length: count }, (_, i) => {
          const url = 'https://news.example/article/' + String(i);
          const time = new Date(start + i * 60_000);
          return {
            sourceId: feed.id,
            sourceName: feed.name,
            sourceKind: 'official' as const,
            title: '소식 ' + String(i),
            excerpt: '요약',
            url,
            canonicalUrl: url,
            fingerprint: i.toString(16).padStart(64, '0'),
            publishedAt: time,
            collectedAt: time,
          };
        }),
      )
      .returning();
    return items.sort((a, b) => a.collectedAt.getTime() - b.collectedAt.getTime());
  }

  // Commit the competing change only after the API has reached its lock.
  async function afterChange(
    change: (tx: Tx) => Promise<void>,
    request: () => ReturnType<typeof send>,
  ) {
    const observer = await t.db.$client.connect();
    let pending!: ReturnType<typeof send>;
    try {
      await t.db.transaction(async (tx) => {
        await change(tx);
        pending = request();
        await waitForLockWaiter(observer, 'admin issue write');
      });
      return await pending;
    } finally {
      observer.release();
    }
  }

  it('promotes one grade 4 issue once, preserving the evidence and recording only IDs and reason', async () => {
    const { id, lead } = await issue();
    expect((await list()).issues).toMatchObject([
      {
        id,
        grade: 4,
        eligible: false,
        promoted: false,
        independent: 1,
        reports: 1,
        evidence: [{ id: lead.id, url: lead.url, classification: 'skipped_unapproved' }],
      },
    ]);
    const writes = await Promise.all([promote(id), promote(id)]);
    expect(writes.map((res) => res.statusCode).sort()).toEqual([204, 409]);
    expect(writes.find((res) => res.statusCode === 204)!.body).toBe('');
    expect(writes.find((res) => res.statusCode === 409)!.json()).toMatchObject({
      error: { code: 'ISSUE_TRIAGE_CONFLICT' },
    });
    expect((await list()).issues).toMatchObject([{ id, promoted: true, eligible: true }]);
    expect(await t.db.select().from(issuePromotions)).toMatchObject([
      { issueId: id, adminId: actor.id, reason },
    ]);
    const records = await audit();
    expect(records).toMatchObject([
      { type: 'issue_promote', targetType: 'issue_group', targetId: id, adminId: actor.id },
    ]);
    expect(records[0]!.payload).toEqual({
      issueId: id,
      grade: 4,
      reports: 1,
      itemIds: [lead.id],
      reason,
    });
    expect(await t.db.select().from(schema.markets)).toEqual([]);
  });

  it('recomputes priority after waiting for the next independent report', async () => {
    const { id } = await issue();
    const second = await article('second.example', 'b');
    const response = await afterChange(
      async (tx) => {
        await lockIssue(tx, id);
        await tx
          .insert(issueEvidence)
          .values({ issueId: id, itemId: second.id, classification: 'skipped_unapproved' });
      },
      () => promote(id),
    );
    expect(response.statusCode).toBe(409);
    expect((await list()).issues).toMatchObject([
      { id, grade: 3, eligible: true, promoted: false },
    ]);
    expect((await promote(id, 2)).statusCode).toBe(409);
    expect(await audit()).toEqual([]);
    expect(await t.db.select().from(issuePromotions)).toEqual([]);
  });

  it('rejects a newly appended copy even when the issue is still grade 4', async () => {
    const { id } = await issue();
    const copy = await article('second.example', 'a');
    const suffix = '/' + id + '/promote';
    for (const expectedReports of [undefined, 0, -1, 1.5, '1']) {
      expect((await send('POST', suffix, { reason, expectedReports })).statusCode).toBe(400);
    }
    const response = await afterChange(
      async (tx) => {
        await lockIssue(tx, id);
        await tx.insert(issueEvidence).values({
          issueId: id,
          itemId: copy.id,
          classification: 'skipped_unapproved',
        });
      },
      () => promote(id),
    );
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: { code: 'ISSUE_TRIAGE_CONFLICT' } });
    expect(await audit()).toEqual([]);
    const reviewed = (await list()).issues[0]!;
    expect(reviewed).toMatchObject({ id, grade: 4, reports: 2, promoted: false });
    expect((await promote(id, reviewed.reports)).statusCode).toBe(204);
  });

  it('pages the latest issue groups and validates the offset', async () => {
    const items = await reports(ISSUE_PAGE_SIZE + 1);
    const groups = await t.db
      .insert(issueGroups)
      .values(items.map((item) => ({ leadItemId: item.id })))
      .returning();
    await t.db.insert(issueEvidence).values(
      groups.map((group) => ({
        issueId: group.id,
        itemId: group.leadItemId,
        classification: 'skipped_unapproved' as const,
      })),
    );
    const first = await list();
    expect(first.hasMore).toBe(true);
    expect(first.issues.map((issue) => issue.title)).toEqual(
      items
        .slice(1)
        .reverse()
        .map((item) => item.title),
    );
    expect(await list(0)).toEqual(first);
    expect(await list(ISSUE_PAGE_SIZE)).toMatchObject({
      hasMore: false,
      issues: [{ title: items[0]!.title }],
      feeds: first.feeds,
    });
    expect(await list(items.length)).toMatchObject({ hasMore: false, issues: [] });
    for (const invalid of ['-1', '1.5', 'abc', '2147483648']) {
      expect((await send('GET', '?offset=' + invalid)).statusCode).toBe(400);
    }
  });

  it('pins the total count while showing and auditing only recent evidence and the lead', async () => {
    const items = await reports(ISSUE_EVIDENCE_LIMIT + 2);
    const [group] = await t.db.insert(issueGroups).values({ leadItemId: items[0]!.id }).returning();
    const id = group!.id;
    await t.db.insert(issueEvidence).values(
      items.map((item) => ({
        issueId: id,
        itemId: item.id,
        classification: 'skipped_unapproved' as const,
      })),
    );
    const reviewed = (await list()).issues[0]!;
    const visible = [...items.slice(-ISSUE_EVIDENCE_LIMIT).reverse(), items[0]!].map(
      (item) => item.id,
    );
    expect(reviewed.evidence.map((item) => item.id)).toEqual(visible);
    expect(reviewed.reports).toBe(items.length);
    expect((await promote(id, visible.length)).statusCode).toBe(409);
    expect((await promote(id, reviewed.reports)).statusCode).toBe(204);
    expect((await audit())[0]!.payload).toMatchObject({ reports: items.length, itemIds: visible });
  });

  it('allows only the exact enabled HTTPS collection address and never accepts a caller-supplied replacement', async () => {
    const feed = await source();
    const rejected = [
      await source('off.example', false),
      await source('http.example', true, 'http://http.example/rss'),
      await source('other.example', true, 'https://different.example/rss'),
      await source('key.example', true, 'https://key.example/rss?token=placeholder'),
    ];
    expect((await list()).feeds).toEqual([feed]);
    for (const row of rejected) expect((await set(row, true)).statusCode).toBe(409);
    const url = '/feeds/' + String(feed.id);
    expect(
      (await send('PUT', url, { ...decision(feed, true), feedUrl: 'https://other.example/rss' }))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await send('PUT', url, {
          approved: true,
          vetted: true,
          expectedUpdatedAt: feed.updatedAt,
          reason,
        })
      ).statusCode,
    ).toBe(400);
    expect(await t.db.select().from(approvals)).toEqual([]);
    expect(await audit()).toEqual([]);
  });

  it('retains a dormant category approval for revocation without allowing another grant', async () => {
    const category = await createCategory(t.db, { autoGenerationAllowed: true });
    const feed = await source();
    await t.db.update(sources).set({ categoryId: category.id }).where(eq(sources.id, feed.id));
    const review = (await list()).feeds[0]!;
    expect((await set(review, true)).statusCode).toBe(204);
    const current = (await list()).feeds[0]!;
    expect(current.approvalId).toBeTruthy();
    await t.db
      .update(schema.categories)
      .set({ autoGenerationAllowed: false })
      .where(eq(schema.categories.id, category.id));
    expect((await list()).feeds).toEqual([current]);
    expect((await set(current, true)).statusCode).toBe(409);
    expect((await set(current, false)).statusCode).toBe(204);
    expect((await list()).feeds).toEqual([]);
    expect(await t.db.select().from(approvals)).toEqual([]);
    expect(await audit()).toHaveLength(2);
  });

  it('requires explicit privacy vetting to approve and a false acknowledgement to revoke', async () => {
    const feed = await source();
    const url = '/feeds/' + String(feed.id);
    for (const vetted of [undefined, false, 'true']) {
      const res = await send('PUT', url, { ...decision(feed, true), vetted });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({
        error: { code: 'VALIDATION_ERROR', details: [{ path: ['vetted'] }] },
      });
    }
    expect(await t.db.select().from(approvals)).toEqual([]);
    expect(await audit()).toEqual([]);
    expect((await send('PUT', url, { ...decision(feed, true), vetted: true })).statusCode).toBe(
      204,
    );
    const current = (await list()).feeds[0]!;
    for (const vetted of [undefined, true]) {
      expect((await send('PUT', url, { ...decision(current, false), vetted })).statusCode).toBe(
        400,
      );
    }
    expect((await list()).feeds).toEqual([current]);
    expect(
      (await send('PUT', url, { ...decision(current, false), vetted: false })).statusCode,
    ).toBe(204);
    expect((await list()).feeds).toMatchObject([{ id: feed.id, approvalId: null }]);
    expect(await audit()).toHaveLength(2);
  });

  it('serializes competing approvals and rejects a stale revocation after reapproval', async () => {
    const feed = await source();
    const results = await Promise.all([set(feed, true), set(feed, true)]);
    expect(results.map((res) => res.statusCode).sort()).toEqual([204, 409]);
    const current = (await list()).feeds[0]!;
    expect(current.approvalId).toBeTruthy();
    expect(await t.db.select().from(approvals)).toMatchObject([
      {
        id: current.approvalId,
        sourceId: feed.id,
        feedUrl: feed.feedUrl,
        approvedBy: actor.id,
        reason,
        sourceUpdatedAt: new Date(feed.updatedAt),
      },
    ]);
    expect((await set(current, true)).statusCode).toBe(204);
    expect((await set(current, false)).statusCode).toBe(204);
    const reloadedFeed = (await list()).feeds[0]!;
    expect(reloadedFeed).toEqual({ ...feed, updatedAt: reloadedFeed.updatedAt, approvalId: null });
    expect(Date.parse(reloadedFeed.updatedAt)).toBeGreaterThan(Date.parse(feed.updatedAt));
    const records = await audit();
    expect(records.map((record) => record.type).sort()).toEqual([
      'source_article_approve',
      'source_article_revoke',
    ]);
    for (const record of records) {
      expect(record).toMatchObject({
        targetType: 'allowed_source',
        targetId: String(feed.id),
        adminId: actor.id,
      });
      expect(record.payload).toEqual({
        sourceId: feed.id,
        approvalId: current.approvalId,
        sourceUpdatedAt: feed.updatedAt,
        vetted: record.type === 'source_article_approve',
        reason,
      });
    }
    expect((await set(feed, true)).statusCode).toBe(409);
    expect((await set(reloadedFeed, true)).statusCode).toBe(204);
    const next = (await list()).feeds[0]!;
    expect(next.approvalId).not.toBe(current.approvalId);
    expect((await set(current, false)).statusCode).toBe(409);
    expect((await list()).feeds).toEqual([next]);
    expect(await audit()).toHaveLength(3);
  });

  it('detects source edits under lock and revokes permission when a source is disabled', async () => {
    const feed = await source();
    const response = await afterChange(
      async (tx) => {
        await tx
          .update(sources)
          .set({
            feedUrl: feed.feedUrl + '/new',
            updatedAt: new Date(Date.parse(feed.updatedAt) + 1_000),
          })
          .where(eq(sources.id, feed.id));
      },
      () => set(feed, true),
    );
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: { code: 'ISSUE_TRIAGE_CONFLICT' } });
    expect(await audit()).toEqual([]);
    const edited = (await list()).feeds[0]!;
    expect((await set(edited, true)).statusCode).toBe(204);
    const approved = (await list()).feeds[0]!;
    await t.db.update(sources).set({ enabled: false }).where(eq(sources.id, feed.id));
    expect(await t.db.select().from(approvals)).toEqual([]);
    expect((await list()).feeds).toEqual([]);
    expect((await set(approved, false)).statusCode).toBe(409);
    await t.db.update(sources).set({ enabled: true }).where(eq(sources.id, feed.id));
    expect((await list()).feeds[0]!.approvalId).toBeNull();
    expect(await audit()).toHaveLength(1);
  });

  it('checks session, role, onboarding, origin and expected account for both decisions', async () => {
    const member = await signUpTestUser(t);
    const requests = [
      ['POST', '/' + randomUUID() + '/promote', { reason, expectedReports: 1 }],
      [
        'PUT',
        '/feeds/1',
        {
          reason,
          expectedUpdatedAt: new Date().toISOString(),
          expectedApprovalId: null,
          approved: true,
          vetted: true,
        },
      ],
    ] as const;
    expect((await t.app.inject({ method: 'GET', url: path })).statusCode).toBe(401);
    expect((await send('GET', '', undefined, member)).statusCode).toBe(403);
    for (const [method, url, body] of requests) {
      expect((await send(method, url, body, member)).statusCode).toBe(403);
      expect((await send(method, url, body, actor, 'https://foreign.example')).statusCode).toBe(
        403,
      );
      const wrong = await send(method, url, { ...body, expectedAccountId: member.id });
      expect(wrong.statusCode).toBe(403);
      expect(wrong.json()).toMatchObject({ error: { details: [{ path: ['expectedAccountId'] }] } });
      for (const invalid of [
        ' ',
        'a'.repeat(501),
        'https://news.example/rss',
        'person@example.org',
        'token=placeholder',
      ]) {
        expect((await send(method, url, { ...body, reason: invalid })).statusCode).toBe(400);
      }
      expect((await send(method, url, body)).statusCode).toBe(404);
    }
    await grant(member);
    for (const [method, url, body] of requests) {
      expect((await send(method, url, body, member)).statusCode).toBe(409);
    }
    expect(await audit()).toEqual([]);
  });

  it('rechecks a revoked actor after the role lock', async () => {
    const feed = await source();
    const response = await afterChange(
      async (tx) => {
        await lockAdminRoles(tx, 'exclusive');
        await tx.update(profiles).set({ role: 'user' }).where(eq(profiles.userId, actor.id));
      },
      () => set(feed, true),
    );
    expect(response.statusCode).toBe(403);
    expect(await t.db.select().from(approvals)).toEqual([]);
    expect(await audit()).toEqual([]);
  });
});
