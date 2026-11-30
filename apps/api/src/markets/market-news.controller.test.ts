/**
 * 관련 소식 (#82, ADR-0184; owner answers 82-1…82-10, #82 comment '오너 답 1') against the docker
 * `test` profile: one admin adds, edits and deletes a market's news items
 * (`/admin/markets/:id/news`), and the detail lists them in public (`GET /markets/:id/news`).
 * Pinned:
 * - the public list: every public status, cancelled and VOID-result markets included (82-7
 *   '표시는 늘 한다'), NOT_FOUND for a draft, an in-review or an unknown market, 400 for a malformed
 *   id; newest publish time first, ties by the later entry (82-4); exactly id, title, source name,
 *   source URL and publish time (82-5) — no operator, entry or edit time (ADR-0184 결정 7, I-2);
 * - the writes: by one admin in a scheduled, open or paused market before its close (82-7), each
 *   with exactly one `admin_actions` row at the row's instant — the actor and the time, no reason
 *   or approval (82-6) — an edit recording its changed fields only and an edit that changes
 *   nothing recording nothing, a delete keeping the deleted values; the market from the path alone
 *   (82-3); the answer the admin's list with who added each item (nickname null for a closed
 *   account);
 * - 82-10: a title with a D21/D22 word is refused naming `title` 'excluded word'; the genre name,
 *   spaced or not, passes, and the source name is not scanned; a title past the wire bound is that
 *   one issue, never scanned (ADR-0184 I-26);
 * - the refusal order end to end (ADR-0184 결정 4): the body, the expected account, the market, its
 *   status, its close by the database clock (an open market past `close_at` the worker has not
 *   closed yet too), the item, the publish time — a publish time equal to the clock accepted;
 * - nothing of the market moves: its row, events, fills, ticks, judgements, notifications (82-4,
 *   82-9);
 * - an add queued behind a close on the market lock is refused; a delete and an edit queued on
 *   one item end as one delete and a NOT_FOUND, with no orphan record;
 * - admins only, the admin on screen (ADR-0092).
 * Statically (AC 6, ADR-0184 I-20, the market_visits precedent): the routes #82 adds and their
 * guards, the table named by its packages/db module, its schema and the test factory alone (no
 * drizzle relation); packages/db's news functions imported by the news service alone, from the
 * package or within it, and packages/db's news module reached by its index alone; and
 * `MarketNewsService` named by the service, its two controllers and the module alone.
 * Skips the integration half when TEST_* are unset.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { lockMarket, schema, type Db } from '@buddha/db';
import {
  closeAccount,
  completeOnboarding,
  createCategory,
  createMarket,
  createMarketNews,
  createUser,
} from '@buddha/db/test';
import {
  MARKET_NEWS_EDITABLE_STATUSES,
  MARKET_STATUSES,
  type AdminMarketNewsItem,
  type MarketNewsItem,
  type MarketStatus,
} from '@buddha/shared';
import { and, asc, count, eq, inArray, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminGuard } from '../auth/admin.guard.js';
import { SessionGuard } from '../auth/session.guard.js';
import { OnboardedGuard } from '../onboarding/onboarded.guard.js';
import { OWNER_ROUTES, PUBLIC_ROUTES } from '../surface/registry.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { SRC } from '../test/program.js';
import { discoverRoutes, guardsOf } from '../test/routes.js';
import { hasTestInfra } from '../test/setup-env.js';
import { waitForLockWaiter } from '../test/wait.js';

const ORIGIN = 'http://localhost:3000';
const jsonHeaders = { origin: ORIGIN, 'content-type': 'application/json' };
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** A well-formed id that names no market and no item. */
const NO_ID = '3d9a1c7e-5b2f-4e8a-9c0d-1e2f3a4b5c6d';

/** The repository root: every app's and package's sources are below it. */
const ROOT = path.resolve(SRC, '../../..');

/** Every non-test source file of every app and package (`apps/*\/src`, `packages/*\/src`). */
function sourceFiles(): string[] {
  const skip = new Set(['node_modules', 'dist', '.next', '.turbo', 'coverage', 'generated']);
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      if (skip.has(entry.name)) return [];
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return walk(full);
      return /\.(ts|tsx|mts|js|mjs)$/.test(entry.name) && !/\.(test|spec)\.tsx?$/.test(entry.name)
        ? [full]
        : [];
    });
  return ['apps', 'packages'].flatMap((top) =>
    readdirSync(path.join(ROOT, top), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(ROOT, top, entry.name, 'src'))
      .filter((dir) => existsSync(dir))
      .flatMap((dir) => walk(dir)),
  );
}
const relative = (file: string) => path.relative(ROOT, file).split(path.sep).join('/');

describe('the routes #82 adds (static)', () => {
  it('are the public list and the admin’s list, add, edit and delete, with their guards', () => {
    const added = discoverRoutes().filter((route) => /\/news(\/|$)/.test(route.path));
    expect(added.map((route) => route.key).sort()).toEqual(
      [
        'DELETE /admin/markets/:id/news/:newsId',
        'GET /admin/markets/:id/news',
        'GET /markets/:id/news',
        'PATCH /admin/markets/:id/news/:newsId',
        'POST /admin/markets/:id/news',
      ].sort(),
    );
    for (const route of added) {
      if (route.key === 'GET /markets/:id/news') {
        // Public (ADR-0061 decision 1, item 18): no guard at all, registered with its reason.
        expect(guardsOf(route)).toEqual([]);
        expect(PUBLIC_ROUTES[route.key]?.reason).toContain('#82');
        expect(PUBLIC_ROUTES[route.key]?.showsPerson).toBeUndefined();
      } else {
        expect(guardsOf(route), route.key).toEqual([SessionGuard, AdminGuard, OnboardedGuard]);
        expect(PUBLIC_ROUTES[route.key]).toBeUndefined();
      }
      expect(OWNER_ROUTES[route.key]).toBeUndefined();
    }
  });

  it('lets only packages/db’s news module, the schema and the test factory name the table (AC 6, no relations)', () => {
    // The drizzle identifier, and the SQL table name where a statement names a table. The API's
    // service and the public controller hold `news`, never the table's name (ADR-0184 I-20).
    const identifier = /\bmarketNews\b/;
    const table = /\b(FROM|JOIN|INTO|UPDATE|TABLE)\s+"?market_news\b/i;
    const allowed = [
      'packages/db/src/market-news.ts',
      'packages/db/src/schema/index.ts',
      'packages/db/src/schema/market-news.ts',
      'packages/db/src/test/factories.ts',
    ];
    const naming = sourceFiles()
      .filter((file) => {
        const text = readFileSync(file, 'utf8');
        return identifier.test(text) || table.test(text);
      })
      .map(relative)
      .sort();
    expect(naming.filter((file) => !allowed.includes(file))).toEqual([]);
    // Not vacuous: the definition and the one reader and writer are found.
    for (const file of [
      'packages/db/src/schema/market-news.ts',
      'packages/db/src/market-news.ts',
    ]) {
      expect(naming).toContain(file);
    }
    // No drizzle relation makes an item reachable from a market (`with: { news }`).
    expect(naming).not.toContain('packages/db/src/schema/relations.ts');
    expect(
      readFileSync(path.join(ROOT, 'packages/db/src/schema/relations.ts'), 'utf8'),
    ).not.toMatch(/marketNews|market_news|market-news/);
  });

  it('leaves packages/db’s news reads and writes to the news service alone', () => {
    // Imports from the package, or inside packages/db from its own module (`./` or `../`), as
    // market-visits.controller.test.ts does: an order, settlement, judgement or pause module of
    // packages/db importing `readMarketNews` names no table, so the table scan above would miss it.
    // A web helper of the same name imports from elsewhere.
    const importsNews =
      /import\s*(type\s*)?\{[^}]*\b(readMarketNews|readAdminMarketNews|addMarketNews|editMarketNews|deleteMarketNews)\b[^}]*\}\s*from\s*'(@buddha\/db|\.\.?\/market-news\.js)'/;
    const importers = sourceFiles()
      .filter((file) => importsNews.test(readFileSync(file, 'utf8')))
      .map(relative)
      .sort();
    expect(importers).toEqual(['apps/api/src/markets/market-news.service.ts']);
  });

  it('lets packages/db reach its news module through its index alone', () => {
    // Every relative specifier of packages/db's non-test sources, resolved against the file's own
    // directory: a namespace import (`import * as news from './market-news.js'`) or a re-export
    // would pass the named-import scan above. The schema's `schema/market-news.ts` is another file.
    const DB_SRC = path.join(ROOT, 'packages/db/src');
    const NEWS = path.join(DB_SRC, 'market-news.ts');
    const specifier = /(?:\bfrom\s*|\bimport\s*\(?\s*)'(\.{1,2}\/[^']+)'/g;
    const reaching = sourceFiles()
      .filter((file) => file.startsWith(`${DB_SRC}${path.sep}`))
      .filter((file) =>
        [...readFileSync(file, 'utf8').matchAll(specifier)].some(
          (m) => path.resolve(path.dirname(file), m[1]!).replace(/\.js$/, '.ts') === NEWS,
        ),
      )
      .map(relative);
    expect(reaching).toEqual(['packages/db/src/index.ts']);
  });

  it('lets only the news service, its two controllers and the module name `MarketNewsService`', () => {
    // MarketsModule also provides the pause, judgement, cancel and judgement delay, incident and
    // compensation services; one of them injecting this service as `news` (the field name I-20
    // asks for, so the identifier scan stays clean) and calling `this.news.listPublic` would read
    // the items without naming the table or a db function.
    const naming = sourceFiles()
      .filter((file) => /\bMarketNewsService\b/.test(readFileSync(file, 'utf8')))
      .map(relative)
      .sort();
    expect(naming).toEqual([
      'apps/api/src/markets/admin-market-news.controller.ts',
      'apps/api/src/markets/market-news.service.ts',
      'apps/api/src/markets/markets.controller.ts',
      'apps/api/src/markets/markets.module.ts',
    ]);
  });
});

type Res = { statusCode: number; body: string; json: <U>() => U };
type ErrorBody = {
  error: {
    code: string;
    message: string;
    details?: { path: (string | number)[]; message: string }[];
  };
};
type Market = Awaited<ReturnType<typeof createMarket>>;
type MarketInput = NonNullable<Parameters<typeof createMarket>[1]>;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Fields = { title: string; sourceName: string; sourceUrl: string; publishedAt: string };

const NEWS_TYPES = ['market_news_create', 'market_news_update', 'market_news_delete'] as const;

/** A whole minute `ago` milliseconds before now, as the admin screen sends a time. */
const minuteBefore = (ago: number) =>
  new Date(Math.floor((Date.now() - ago) / MINUTE_MS) * MINUTE_MS).toISOString();

/** Four fields an operator would enter: a neutral headline of a fictitious outlet. */
const fieldsOf = (over: Partial<Fields> = {}): Fields => ({
  title: '한국은행 기준금리 동결 발표',
  sourceName: '예시 통신',
  sourceUrl: 'https://example.com/news/1',
  publishedAt: minuteBefore(HOUR_MS),
  ...over,
});

/** The markets 82-7 refuses, by status: every one but scheduled, open and paused. */
const REFUSED: Readonly<Record<string, MarketInput>> = {
  draft: { status: 'draft' },
  review: { status: 'review' },
  closed: { status: 'closed' },
  provisional: { status: 'provisional', resolvedResult: 'NO' },
  resolved: { status: 'resolved', resolvedResult: 'YES', resolvedAt: new Date() },
  settling: { status: 'settling', resolvedResult: 'NO', resolvedAt: new Date() },
  settled: {
    status: 'settled',
    resolvedResult: 'NO',
    resolvedAt: new Date(),
    settledAt: new Date(),
  },
  cancelled: { status: 'cancelled' },
};

/** What a statement renders to, to find the clock read among a writer's statements. */
const dialect = new PgDialect();

/**
 * The transaction with the database clock pinned at `at`: `clockTimestamp` reads it, every other
 * statement runs as is. Lets a request stand exactly on a boundary (a publish time equal to the
 * clock, `close_at`) that the moving clock never lands on.
 */
function withClockAt(tx: Tx, at: Date): Tx {
  return new Proxy(tx, {
    get(target, property) {
      if (property === 'execute') {
        return (query: SQL) =>
          dialect.sqlToQuery(query).sql.includes('clock_timestamp()')
            ? Promise.resolve({ rows: [{ ms: String(at.getTime()) }] })
            : target.execute(query);
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}

describe.skipIf(!hasTestInfra)('관련 소식 (integration)', () => {
  let t: TestApp;
  let admin: TestUser;
  let second: TestUser;
  let member: TestUser;
  let category: { id: number };

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t?.close(); // undefined when beforeAll timed out waiting for the file lock
  });

  /** An admin who finished the onboarding (ADR-0072), past the guard's role cache. */
  async function makeAdmin(): Promise<TestUser> {
    const user = await signUpTestUser(t);
    await t.db
      .update(schema.profiles)
      .set({ role: 'admin' })
      .where(eq(schema.profiles.userId, user.id));
    await completeOnboarding(t.db, { userId: user.id });
    await t.app.get(AdminGuard).invalidate(user.id);
    return user;
  }

  beforeEach(async () => {
    await t.reset();
    admin = await makeAdmin();
    second = await makeAdmin();
    member = await signUpTestUser(t);
    await completeOnboarding(t.db, { userId: member.id });
    category = await createCategory(t.db, { slug: 'economy', nameKo: '경제' });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const market = (input: MarketInput = {}) =>
    createMarket(t.db, { createdBy: admin.id, categoryId: category.id, ...input });

  const newsUrl = (marketId: string) => `/api/v1/admin/markets/${marketId}/news`;
  const get = (url: string, cookie?: string) =>
    t.app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });
  // Every write names the admin on screen (ADR-0092) — `who`'s own account unless `shown` says
  // another: the add and the edit in the body, the delete in its query (a DELETE has no body).
  const add = (marketId: string, payload: object = fieldsOf(), who = admin, shown = who.id) =>
    t.app.inject({
      method: 'POST',
      url: newsUrl(marketId),
      headers: { ...jsonHeaders, cookie: who.cookie },
      payload: { ...payload, expectedAccountId: shown },
    });
  const edit = (marketId: string, newsId: string, payload: object, who = admin, shown = who.id) =>
    t.app.inject({
      method: 'PATCH',
      url: `${newsUrl(marketId)}/${newsId}`,
      headers: { ...jsonHeaders, cookie: who.cookie },
      payload: { ...payload, expectedAccountId: shown },
    });
  const remove = (marketId: string, newsId: string, who = admin, shown = who.id) =>
    t.app.inject({
      method: 'DELETE',
      url: `${newsUrl(marketId)}/${newsId}?expectedAccountId=${encodeURIComponent(shown)}`,
      headers: { origin: ORIGIN, cookie: who.cookie },
    });

  const data = <T>(res: Res) => res.json<{ data: T }>().data;
  const errorOf = (res: Res) => res.json<ErrorBody>().error;

  /** The public list, anonymous, expected to answer. */
  async function shown(marketId: string): Promise<MarketNewsItem[]> {
    const res = await get(`/api/v1/markets/${marketId}/news`);
    expect(res.statusCode, res.body).toBe(200);
    return data<MarketNewsItem[]>(res);
  }
  /** The admin's list. */
  async function adminList(marketId: string, who = admin): Promise<AdminMarketNewsItem[]> {
    const res = await get(newsUrl(marketId), who.cookie);
    expect(res.statusCode, res.body).toBe(200);
    return data<AdminMarketNewsItem[]>(res);
  }
  /** A write that must answer 200: the admin's list. */
  async function ok(res: Res | Promise<Res>): Promise<AdminMarketNewsItem[]> {
    const done = await res;
    expect(done.statusCode, done.body).toBe(200);
    return data<AdminMarketNewsItem[]>(done);
  }
  /** A refusal: its status, code and, when given, its one detail. */
  async function refused(
    res: Res | Promise<Res>,
    status: number,
    code: string,
    detail?: { path: string; message: string },
  ) {
    const done = await res;
    expect({ status: done.statusCode, code: errorOf(done).code }, done.body).toEqual({
      status,
      code,
    });
    if (detail) {
      expect(errorOf(done).details).toEqual([{ path: [detail.path], message: detail.message }]);
    }
    return errorOf(done);
  }

  async function nicknameOf(userId: string) {
    const [row] = await t.db
      .select({ nickname: schema.profiles.nickname })
      .from(schema.profiles)
      .where(eq(schema.profiles.userId, userId));
    return row!.nickname;
  }
  const rowsOf = (marketId: string) =>
    t.db
      .select()
      .from(schema.marketNews)
      .where(eq(schema.marketNews.marketId, marketId))
      .orderBy(asc(schema.marketNews.createdAt));
  const recordsOf = (marketId?: string) =>
    t.db
      .select()
      .from(schema.adminActions)
      .where(
        and(
          inArray(schema.adminActions.type, [...NEWS_TYPES]),
          marketId === undefined ? undefined : eq(schema.adminActions.targetId, marketId),
        ),
      )
      .orderBy(asc(schema.adminActions.createdAt), asc(schema.adminActions.id));
  /** Every item and every news record: what a refusal must leave as it was. */
  const written = async () => ({
    items: (await t.db.select({ n: count() }).from(schema.marketNews))[0]!.n,
    records: (await recordsOf()).length,
  });

  /** Pins the database clock every news write reads (the service's transactions are `t.db`'s). */
  function pinClock(at: Date) {
    const real = t.db.transaction.bind(t.db);
    return vi
      .spyOn(t.db, 'transaction')
      .mockImplementation(
        (work: (tx: Tx) => Promise<unknown>, config?: Parameters<Db['transaction']>[1]) =>
          real((tx) => work(withClockAt(tx, at)), config),
      );
  }

  // --- the public list -----------------------------------------------------------------------

  it('lists in every public status — ended, cancelled and VOID-result markets too — and 404s a draft, a review or an unknown market (82-7)', async () => {
    const byStatus: Record<string, Market> = {
      scheduled: await market({ status: 'scheduled' }),
      open: await market(),
      paused: await market({ status: 'paused' }),
      closed: await market({ status: 'closed' }),
      provisional: await market({ status: 'provisional', resolvedResult: 'NO' }),
      resolved: await market({ status: 'resolved', resolvedResult: 'YES', resolvedAt: new Date() }),
      settling: await market({ status: 'settling', resolvedResult: 'NO', resolvedAt: new Date() }),
      settled: await market({
        status: 'settled',
        resolvedResult: 'NO',
        resolvedAt: new Date(),
        settledAt: new Date(),
      }),
      cancelled: await market({ status: 'cancelled' }),
      provisionalVoid: await market({ status: 'provisional', resolvedResult: 'VOID' }),
      settledVoid: await market({
        status: 'settled',
        resolvedResult: 'VOID',
        resolvedAt: new Date(),
        settledAt: new Date(),
      }),
      draft: await market({ status: 'draft' }),
      review: await market({ status: 'review' }),
    };
    const items = new Map<string, string>();
    for (const [name, row] of Object.entries(byStatus)) {
      const item = await createMarketNews(t.db, { marketId: row.id, createdBy: admin.id });
      items.set(name, item.id);
    }
    for (const [name, row] of Object.entries(byStatus)) {
      if (name === 'draft' || name === 'review') {
        await refused(get(`/api/v1/markets/${row.id}/news`), 404, 'NOT_FOUND');
        continue;
      }
      expect(
        (await shown(row.id)).map((item) => item.id),
        name,
      ).toEqual([items.get(name)]);
    }
    // The admin's list answers every status, a draft's included.
    expect((await adminList(byStatus.draft!.id)).map((item) => item.id)).toEqual([
      items.get('draft'),
    ]);
    await refused(get(`/api/v1/markets/${NO_ID}/news`), 404, 'NOT_FOUND');
    await refused(get(newsUrl(NO_ID), admin.cookie), 404, 'NOT_FOUND');
    await refused(get('/api/v1/markets/not-a-uuid/news'), 400, 'VALIDATION_ERROR');
  });

  it('orders newest publish time first, ties by the later entry, and holds exactly the four fields and the id (82-4, 82-5, ADR-0184 I-2)', async () => {
    const m = await market();
    const other = await market();
    const base = Math.floor((Date.now() - DAY_MS) / MINUTE_MS) * MINUTE_MS;
    const at = (minutes: number) => new Date(base + minutes * MINUTE_MS);
    // An item of an admin since gone: its account closed (closure needs the member role, so a
    // member account stands in for the revoked admin).
    const former = (await createUser(t.db)).user.id;
    const older = await createMarketNews(t.db, {
      marketId: m.id,
      createdBy: former,
      title: '먼저 난 소식',
      publishedAt: at(0),
      createdAt: at(30),
    });
    const tieEarly = await createMarketNews(t.db, {
      marketId: m.id,
      createdBy: admin.id,
      title: '같은 시각 먼저 넣은 소식',
      publishedAt: at(10),
      createdAt: at(20),
    });
    const tieLate = await createMarketNews(t.db, {
      marketId: m.id,
      createdBy: second.id,
      title: '같은 시각 나중에 넣은 소식',
      publishedAt: at(10),
      createdAt: at(40),
    });
    const newest = await createMarketNews(t.db, {
      marketId: m.id,
      createdBy: admin.id,
      title: '가장 최근 소식',
      sourceName: '가상 경제신문',
      sourceUrl: 'https://example.com/news/2',
      publishedAt: at(15),
      createdAt: at(16),
      editedAt: at(50),
    });
    await createMarketNews(t.db, { marketId: other.id, createdBy: admin.id, title: '다른 시장' });

    const res = await get(`/api/v1/markets/${m.id}/news`);
    expect(res.statusCode).toBe(200);
    const listed = data<MarketNewsItem[]>(res);
    expect(listed.map((item) => item.id)).toEqual([newest.id, tieLate.id, tieEarly.id, older.id]);
    for (const item of listed) {
      expect(Object.keys(item).sort()).toEqual([
        'id',
        'publishedAt',
        'sourceName',
        'sourceUrl',
        'title',
      ]);
    }
    expect(listed[0]).toEqual({
      id: newest.id,
      title: '가장 최근 소식',
      sourceName: '가상 경제신문',
      sourceUrl: 'https://example.com/news/2',
      publishedAt: at(15).toISOString(),
    });
    // No operator: neither account's id nor nickname; no entry or edit time.
    for (const value of [
      admin.id,
      second.id,
      former,
      String(await nicknameOf(admin.id)),
      at(16).toISOString(),
      at(50).toISOString(),
    ]) {
      expect(res.body).not.toContain(value);
    }
    // A member reads the same answer as a visitor.
    expect((await get(`/api/v1/markets/${m.id}/news`, member.cookie)).body).toBe(res.body);

    // The admin's list: the same order, who added each item and when, and its last edit; a
    // closed account's item stays, its nickname gone.
    await closeAccount(t.db, former);
    const forAdmin = await adminList(m.id);
    expect(forAdmin.map((item) => item.id)).toEqual(listed.map((item) => item.id));
    expect(forAdmin[0]).toEqual({
      ...listed[0],
      createdBy: { id: admin.id, nickname: await nicknameOf(admin.id) },
      createdAt: at(16).toISOString(),
      editedAt: at(50).toISOString(),
    });
    expect(forAdmin[1]).toMatchObject({
      createdBy: { id: second.id, nickname: await nicknameOf(second.id) },
      editedAt: null,
    });
    expect(forAdmin[3]).toMatchObject({ id: older.id, createdBy: { id: former, nickname: null } });
  });

  // --- the writes ----------------------------------------------------------------------------

  it('adds, edits and deletes in a scheduled, open and paused market, one record each at the row’s instant, actor and time only (82-6, 82-7)', async () => {
    for (const status of MARKET_NEWS_EDITABLE_STATUSES) {
      const m = await market({ status });
      const fields = fieldsOf({ title: `${status} 시장의 소식` });
      const [added] = await ok(add(m.id, fields));
      const [row] = await rowsOf(m.id);
      expect(added).toEqual({
        id: row!.id,
        ...fields,
        publishedAt: new Date(fields.publishedAt).toISOString(),
        createdBy: { id: admin.id, nickname: await nicknameOf(admin.id) },
        createdAt: row!.createdAt.toISOString(),
        editedAt: null,
      });
      expect(row!.createdBy).toBe(admin.id);
      const item = {
        title: fields.title,
        sourceName: fields.sourceName,
        sourceUrl: fields.sourceUrl,
        publishedAt: added!.publishedAt,
      };
      // On the detail at once, anonymously.
      expect(await shown(m.id)).toEqual([{ id: row!.id, ...item }]);
      const [created] = await recordsOf(m.id);
      expect(created).toMatchObject({
        adminId: admin.id,
        type: 'market_news_create',
        targetType: 'market',
        targetId: m.id,
        payload: { newsId: row!.id, item },
      });
      expect(created!.createdAt.getTime()).toBe(row!.createdAt.getTime());

      // Another admin edits the title: the item keeps who added it; the record names the editor
      // and the changed field alone, before and after.
      const [editedItem] = await ok(edit(m.id, row!.id, { title: '고친 제목' }, second));
      const [editedRow] = await rowsOf(m.id);
      expect(editedItem).toMatchObject({
        id: row!.id,
        title: '고친 제목',
        createdBy: { id: admin.id },
        editedAt: editedRow!.editedAt!.toISOString(),
      });
      expect(await shown(m.id)).toEqual([{ id: row!.id, ...item, title: '고친 제목' }]);
      const updated = (await recordsOf(m.id))[1]!;
      expect(updated).toMatchObject({
        adminId: second.id,
        type: 'market_news_update',
        targetType: 'market',
        targetId: m.id,
        payload: {
          newsId: row!.id,
          previous: { title: fields.title },
          next: { title: '고친 제목' },
        },
      });
      expect(updated.createdAt.getTime()).toBe(editedRow!.editedAt!.getTime());

      // The delete: gone from both lists at once; the record keeps what it was.
      expect(await ok(remove(m.id, row!.id))).toEqual([]);
      expect(await shown(m.id)).toEqual([]);
      expect(await rowsOf(m.id)).toEqual([]);
      const records = await recordsOf(m.id);
      expect(records.map((record) => record.type)).toEqual([...NEWS_TYPES]);
      expect(records[2]).toMatchObject({
        adminId: admin.id,
        targetType: 'market',
        targetId: m.id,
        payload: { newsId: row!.id, item: { ...item, title: '고친 제목' } },
      });
      // Actor and time: no reason, no approval request, in any record.
      for (const record of records) {
        expect(Object.keys(record.payload as object).sort(), record.type).toEqual(
          record.type === 'market_news_update'
            ? ['newsId', 'next', 'previous']
            : ['item', 'newsId'],
        );
      }
    }
    expect(await t.db.select().from(schema.approvalRequests)).toEqual([]);
  });

  it('records nothing for an edit that changes nothing, and only the changed fields of one that does', async () => {
    const m = await market();
    const fields = fieldsOf();
    const [item] = await ok(add(m.id, fields));
    // The same values — the title padded (trimmed to the same), the publish time spelled
    // without milliseconds — are no change: the list as it stands, no record, no edit time.
    const unchanged = await ok(
      edit(m.id, item!.id, {
        title: `  ${fields.title}  `,
        sourceName: fields.sourceName,
        publishedAt: fields.publishedAt.replace('.000Z', 'Z'),
      }),
    );
    expect(unchanged).toEqual([item]);
    expect((await recordsOf(m.id)).map((record) => record.type)).toEqual(['market_news_create']);
    expect((await rowsOf(m.id))[0]!.editedAt).toBeNull();

    // Two fields sent, one changed: the record holds that one.
    const moved = minuteBefore(2 * HOUR_MS);
    await ok(edit(m.id, item!.id, { sourceName: fields.sourceName, publishedAt: moved }));
    const [, update] = await recordsOf(m.id);
    expect(update!.payload).toEqual({
      newsId: item!.id,
      previous: { publishedAt: item!.publishedAt },
      next: { publishedAt: moved },
    });
  });

  it('takes the market from the path alone and stores what the body schema made of the fields (82-3, 82-5)', async () => {
    const m = await market();
    const other = await market();
    const [item] = await ok(
      add(m.id, {
        ...fieldsOf(),
        marketId: other.id,
        title: '  예측시장 거래 규정 개정 발표  ',
        sourceUrl: ' https://example.com/news/3 ',
      }),
    );
    expect(item).toMatchObject({
      title: '예측시장 거래 규정 개정 발표',
      sourceUrl: 'https://example.com/news/3',
    });
    expect(await rowsOf(other.id)).toEqual([]);
    expect((await rowsOf(m.id)).map((row) => row.id)).toEqual([item!.id]);
    expect((await recordsOf(other.id)).length).toBe(0);
  });

  it('refuses a title with a D21 or D22 word naming `title` — the genre name passes spaced or not, the source name is not scanned (82-10)', async () => {
    const m = await market();
    const before = await written();
    for (const title of [
      '고배당 종목 공시',
      '당첨 번호 발표',
      '기상 예측 발표',
      '배\u200b당 공시',
    ]) {
      await refused(add(m.id, fieldsOf({ title })), 400, 'VALIDATION_ERROR', {
        path: 'title',
        message: 'excluded word',
      });
    }
    expect(await written()).toEqual(before);

    for (const title of ['예측시장 거래 규정 발표', '예측 시장 거래 규정 발표']) {
      await ok(add(m.id, fieldsOf({ title })));
    }
    // The source name holds what it holds (82-10 names the title only).
    const [kept] = await ok(
      add(m.id, fieldsOf({ title: '공시 일정 발표', sourceName: '배당 예측 통신' })),
    );
    expect(kept).toMatchObject({ sourceName: '배당 예측 통신' });
    // An edit's title is held to the same rule; its source name is not scanned either.
    await refused(edit(m.id, kept!.id, { title: '배당 공시' }), 400, 'VALIDATION_ERROR', {
      path: 'title',
      message: 'excluded word',
    });
    expect((await rowsOf(m.id)).find((row) => row.id === kept!.id)!.title).toBe('공시 일정 발표');
  });

  it('stops a title past the wire bound at that one issue, before the word scan (ADR-0184 I-26)', async () => {
    const m = await market();
    const [item] = await ok(add(m.id));
    const before = await written();
    // 202 UTF-16 code units, every pair a D22 hit: the bound aborts, so the scan never reads it.
    const title = '예측'.repeat(101);
    for (const res of [add(m.id, fieldsOf({ title })), edit(m.id, item!.id, { title })]) {
      const error = await refused(res, 400, 'VALIDATION_ERROR');
      expect(error.details?.map((detail) => detail.path)).toEqual([['title']]);
      expect(error.details?.[0]?.message).toMatch(/<=200/);
    }
    expect(await written()).toEqual(before);
  });

  it('refuses a malformed body before anything else: shape, length, line, address, and a PATCH naming no field', async () => {
    const m = await market();
    const [item] = await ok(add(m.id));
    const before = await written();
    for (const [body, field] of [
      [fieldsOf({ title: '' }), 'title'],
      [fieldsOf({ title: '\u200b' }), 'title'],
      [fieldsOf({ title: '가'.repeat(101) }), 'title'],
      [fieldsOf({ title: '첫 줄\n둘째 줄' }), 'title'],
      [fieldsOf({ title: '\u202e제목' }), 'title'],
      [fieldsOf({ sourceName: ' ' }), 'sourceName'],
      [fieldsOf({ sourceUrl: 'javascript:alert(1)' }), 'sourceUrl'],
      [fieldsOf({ sourceUrl: 'ftp://example.com/news' }), 'sourceUrl'],
      [fieldsOf({ sourceUrl: `https://example.com/${'a'.repeat(500)}` }), 'sourceUrl'],
      [fieldsOf({ publishedAt: '2026-11-30 10:00' }), 'publishedAt'],
    ] as const) {
      const error = await refused(add(m.id, body), 400, 'VALIDATION_ERROR');
      expect(
        error.details?.map((detail) => detail.path),
        JSON.stringify(body),
      ).toEqual([[field]]);
    }
    const none = await refused(edit(m.id, item!.id, {}), 400, 'VALIDATION_ERROR');
    expect(none.details?.map((detail) => detail.message)).toEqual([
      'at least one field is required',
    ]);
    expect(await written()).toEqual(before);
  });

  it('refuses in order: body, account, market, status, close, item, publish time — each writing nothing (ADR-0184 결정 4)', async () => {
    const future = new Date(Date.now() + HOUR_MS).toISOString();
    const late = fieldsOf({ publishedAt: future });
    const open = await market();
    const [item] = await ok(add(open.id));
    const before = await written();

    // 1. The body's shape first — before the account, an unknown market and a future time.
    await refused(
      add(NO_ID, { ...late, title: '고배당 종목' }, admin, member.id),
      400,
      'VALIDATION_ERROR',
      { path: 'title', message: 'excluded word' },
    );
    // 2. The account on screen, before any read: an unknown market is not even looked up.
    const account = { path: 'expectedAccountId', message: 'session belongs to another account' };
    await refused(add(NO_ID, late, admin, second.id), 403, 'FORBIDDEN', account);
    await refused(edit(NO_ID, NO_ID, late, admin, second.id), 403, 'FORBIDDEN', account);
    await refused(remove(NO_ID, NO_ID, admin, second.id), 403, 'FORBIDDEN', account);
    // 3. The market: the plain NOT_FOUND of every admin market route.
    for (const res of [add(NO_ID, late), edit(NO_ID, NO_ID, late), remove(NO_ID, NO_ID)]) {
      expect((await refused(res, 404, 'NOT_FOUND')).details).toBeUndefined();
    }
    // 4. Its status: every status but scheduled, open and paused — before its close, the item
    // and the publish time.
    expect(Object.keys(REFUSED).sort()).toEqual(
      MARKET_STATUSES.filter(
        (status) => !(MARKET_NEWS_EDITABLE_STATUSES as readonly MarketStatus[]).includes(status),
      ).sort(),
    );
    for (const [status, input] of Object.entries(REFUSED)) {
      const m = await market({ ...input, closeAt: new Date(Date.now() - DAY_MS) });
      const notEditable = { path: 'status', message: 'not editable' };
      for (const res of [add(m.id, late), edit(m.id, NO_ID, late), remove(m.id, NO_ID)]) {
        const error = await refused(res, 400, 'VALIDATION_ERROR', notEditable);
        expect(error.message, status).toBe(`Market is ${status}`);
      }
    }
    // 5. Its close by the database clock: scheduled, open or paused past `close_at`, which the
    // worker has not closed yet — before the item and the publish time.
    for (const status of MARKET_NEWS_EDITABLE_STATUSES) {
      const m = await market({ status, closeAt: new Date(Date.now() - MINUTE_MS) });
      const closed = { path: 'closeAt', message: 'closed' };
      for (const res of [add(m.id, late), edit(m.id, NO_ID, late), remove(m.id, NO_ID)]) {
        await refused(res, 400, 'VALIDATION_ERROR', closed);
      }
    }
    // 6. The item: unknown, another market's, or deleted — before the publish time.
    const elsewhere = await market();
    const [foreign] = await ok(add(elsewhere.id));
    const gone = { path: 'newsId', message: 'not found' };
    for (const newsId of [NO_ID, foreign!.id]) {
      await refused(edit(open.id, newsId, late), 404, 'NOT_FOUND', gone);
      await refused(remove(open.id, newsId), 404, 'NOT_FOUND', gone);
    }
    // 7. The publish time later than the database clock (82-5).
    const after = { path: 'publishedAt', message: 'after now' };
    await refused(add(open.id, late), 400, 'VALIDATION_ERROR', after);
    await refused(edit(open.id, item!.id, { publishedAt: future }), 400, 'VALIDATION_ERROR', after);
    // Nothing of any refusal was written (the foreign market's item is this test's own add).
    expect(await written()).toEqual({ items: before.items + 1, records: before.records + 1 });
    expect((await rowsOf(open.id))[0]).toMatchObject({ editedAt: null });

    // A deleted item is NOT_FOUND to the next edit and delete.
    await ok(remove(open.id, item!.id));
    await refused(edit(open.id, item!.id, { title: '다시' }), 404, 'NOT_FOUND', gone);
    await refused(remove(open.id, item!.id), 404, 'NOT_FOUND', gone);
  });

  it('takes the publish time and the close to the database clock: equal accepted, a millisecond later refused, the window shut at `close_at`', async () => {
    const closeAt = new Date(Math.floor((Date.now() + DAY_MS) / MINUTE_MS) * MINUTE_MS);
    const m = await market({ closeAt });
    const before = (ms: number) => new Date(closeAt.getTime() - ms);

    // Two milliseconds before the close, a publish time equal to the clock: written at that clock.
    pinClock(before(2));
    const [item] = await ok(add(m.id, fieldsOf({ publishedAt: before(2).toISOString() })));
    expect(item).toMatchObject({
      publishedAt: before(2).toISOString(),
      createdAt: before(2).toISOString(),
    });
    vi.restoreAllMocks();
    // A millisecond later, an edit moves the publish time to its own clock: accepted too.
    pinClock(before(1));
    const [moved] = await ok(edit(m.id, item!.id, { publishedAt: before(1).toISOString() }));
    expect(moved).toMatchObject({
      publishedAt: before(1).toISOString(),
      editedAt: before(1).toISOString(),
    });
    vi.restoreAllMocks();

    // A millisecond later than the clock is refused.
    pinClock(before(2));
    await refused(
      add(m.id, fieldsOf({ publishedAt: before(1).toISOString() })),
      400,
      'VALIDATION_ERROR',
      { path: 'publishedAt', message: 'after now' },
    );
    vi.restoreAllMocks();

    // At the close itself the window has shut (`close_at <= now`), for a delete too.
    pinClock(closeAt);
    const closed = { path: 'closeAt', message: 'closed' };
    await refused(add(m.id, fieldsOf()), 400, 'VALIDATION_ERROR', closed);
    await refused(remove(m.id, item!.id), 400, 'VALIDATION_ERROR', closed);
    vi.restoreAllMocks();
    expect((await rowsOf(m.id)).map((row) => row.id)).toEqual([item!.id]);
  });

  it('changes nothing of the market: its row, events, fills, ticks, judgements and notifications (82-4, 82-9)', async () => {
    const m = await market({ lastPrice: 41, volumeCoin: 1_000n, tradeCount: 3, traderCount: 2 });
    const snapshot = async () => ({
      market: (await t.db.select().from(schema.markets).where(eq(schema.markets.id, m.id)))[0],
      events: (
        await t.db
          .select({ n: count() })
          .from(schema.marketEvents)
          .where(eq(schema.marketEvents.marketId, m.id))
      )[0]!.n,
      fills: (await t.db.select({ n: count() }).from(schema.fills))[0]!.n,
      ticks: (await t.db.select({ n: count() }).from(schema.priceTicks))[0]!.n,
      judgements: (await t.db.select({ n: count() }).from(schema.marketJudgements))[0]!.n,
      notifications: (await t.db.select({ n: count() }).from(schema.notifications))[0]!.n,
    });
    const before = await snapshot();
    const [item] = await ok(add(m.id));
    await ok(edit(m.id, item!.id, { title: '고친 제목' }));
    await ok(remove(m.id, item!.id));
    expect(await snapshot()).toEqual(before);
  });

  it('refuses an add queued on the market lock behind a close (82-7 under lockMarket)', async () => {
    const m = await market();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const inside = new Promise<void>((resolve) => (locked = resolve));
    // The worker's close, as every writer of the status: the market lock first.
    const closing = t.db.transaction(async (tx) => {
      await lockMarket(tx, m.id);
      await tx.update(schema.markets).set({ status: 'closed' }).where(eq(schema.markets.id, m.id));
      locked();
      await held;
    });
    let adding: Promise<Res> | undefined;
    try {
      await inside;
      adding = add(m.id);
      await waitForLockWaiter(t.db.$client, 'the add on the market lock');
    } finally {
      release();
      await closing;
    }
    const error = await refused(adding, 400, 'VALIDATION_ERROR', {
      path: 'status',
      message: 'not editable',
    });
    expect(error.message).toBe('Market is closed');
    expect(await rowsOf(m.id)).toEqual([]);
    expect(await recordsOf(m.id)).toEqual([]);
  });

  it('ends a delete and an edit queued on one item as one delete and a NOT_FOUND, with no orphan record', async () => {
    const m = await market();
    const [item] = await ok(add(m.id));
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const inside = new Promise<void>((resolve) => (locked = resolve));
    const holding = t.db.transaction(async (tx) => {
      await lockMarket(tx, m.id);
      locked();
      await held;
    });
    let deleting: Promise<Res> | undefined;
    let editing: Promise<Res> | undefined;
    try {
      await inside;
      // The delete queues first, then the edit behind it (the lock's queue is first come).
      deleting = remove(m.id, item!.id);
      await waitForLockWaiter(t.db.$client, 'the delete on the market lock');
      editing = edit(m.id, item!.id, { title: '고친 제목' }, second);
      await waitForLockWaiter(t.db.$client, 'the edit behind it', 2);
    } finally {
      release();
      await holding;
    }
    expect(await ok(deleting)).toEqual([]);
    await refused(editing, 404, 'NOT_FOUND', { path: 'newsId', message: 'not found' });
    expect((await recordsOf(m.id)).map((record) => record.type)).toEqual([
      'market_news_create',
      'market_news_delete',
    ]);
    expect(await rowsOf(m.id)).toEqual([]);
  });

  // --- who -----------------------------------------------------------------------------------

  it('is the admin’s alone: members and visitors are refused, and a foreign Origin too', async () => {
    const m = await market();
    const [item] = await ok(add(m.id));
    const before = await written();
    for (const [who, status, code] of [
      [member, 403, 'FORBIDDEN'],
      [null, 401, 'UNAUTHENTICATED'],
    ] as const) {
      const cookie = who ? { cookie: who.cookie } : {};
      const shownId = who?.id ?? admin.id;
      for (const res of [
        t.app.inject({ method: 'GET', url: newsUrl(m.id), headers: cookie }),
        t.app.inject({
          method: 'POST',
          url: newsUrl(m.id),
          headers: { ...jsonHeaders, ...cookie },
          payload: { ...fieldsOf(), expectedAccountId: shownId },
        }),
        t.app.inject({
          method: 'PATCH',
          url: `${newsUrl(m.id)}/${item!.id}`,
          headers: { ...jsonHeaders, ...cookie },
          payload: { title: '고친 제목', expectedAccountId: shownId },
        }),
        t.app.inject({
          method: 'DELETE',
          url: `${newsUrl(m.id)}/${item!.id}?expectedAccountId=${shownId}`,
          headers: { origin: ORIGIN, ...cookie },
        }),
      ]) {
        await refused(res, status, code);
      }
    }
    // A foreign Origin on a write (SessionGuard): 403 naming no field.
    const foreign = await t.app.inject({
      method: 'POST',
      url: newsUrl(m.id),
      headers: {
        origin: 'https://evil.example',
        'content-type': 'application/json',
        cookie: admin.cookie,
      },
      payload: { ...fieldsOf(), expectedAccountId: admin.id },
    });
    expect((await refused(foreign, 403, 'FORBIDDEN')).details).toBeUndefined();
    // Another admin than the cookie's, on each write: 403 naming the field (ADR-0092).
    const account = { path: 'expectedAccountId', message: 'session belongs to another account' };
    await refused(add(m.id, fieldsOf(), admin, second.id), 403, 'FORBIDDEN', account);
    await refused(
      edit(m.id, item!.id, { title: '고친 제목' }, admin, second.id),
      403,
      'FORBIDDEN',
      account,
    );
    await refused(remove(m.id, item!.id, admin, second.id), 403, 'FORBIDDEN', account);
    expect(await written()).toEqual(before);
  });
});
