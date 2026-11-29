import { randomUUID } from 'node:crypto';
import {
  MARKET_NEWS_EDITABLE_STATUSES,
  MARKET_STATUSES,
  type MarketNewsInput,
  type MarketStatus,
} from '@buddha/shared';
import { and, count, eq, sql, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import type { Db } from './client.js';
import {
  addMarketNews,
  deleteMarketNews,
  editMarketNews,
  MarketNewsError,
  readAdminMarketNews,
  readMarketNews,
  type MarketNewsErrorCode,
} from './market-news.js';
import {
  adminActions,
  marketEvents,
  marketNews,
  markets,
  notifications,
  priceTicks,
} from './schema/index.js';
import { closeAccount, createMarket, createMarketNews, createUser } from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { waitForLockWaiter } from './test/wait.js';
import { lockMarket } from './tx-helpers.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** A whole minute `ago` milliseconds before now, as the admin screen sends a time. */
const minuteBefore = (ago: number) =>
  new Date(Math.floor((Date.now() - ago) / MINUTE_MS) * MINUTE_MS).toISOString();

/** The statuses 82-7 refuses: every one but scheduled, open and paused. */
const REFUSED_STATUSES = MARKET_STATUSES.filter(
  (status) => !(MARKET_NEWS_EDITABLE_STATUSES as readonly MarketStatus[]).includes(status),
);

/** What a statement renders to, to find the clock read among a writer's statements. */
const dialect = new PgDialect();

/**
 * The caller's transaction with the database clock pinned at `at`: `clockTimestamp` reads it, and
 * every other statement runs on the transaction as is. Lets a test stand exactly on a boundary
 * (`close_at`, a publish time equal to the clock) that the moving clock never lands on.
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

describe.skipIf(!hasTestDb())('관련 소식 reads and writes (#82, ADR-0184; integration)', () => {
  let t: TestDb;

  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close(); // undefined when beforeAll timed out waiting for the file lock
  });
  beforeEach(async () => {
    await t.reset();
  });

  const fieldsOf = (overrides: Partial<MarketNewsInput> = {}): MarketNewsInput => ({
    title: '한국은행 기준금리 동결',
    sourceName: '예시 통신',
    sourceUrl: 'https://example.com/news/1',
    publishedAt: minuteBefore(HOUR_MS),
    ...overrides,
  });
  const newAdmin = async () => {
    const { user, profile } = await createUser(t.db, { role: 'admin' });
    return { id: user.id, nickname: profile.nickname };
  };
  const marketIn = async (status: MarketStatus, closeAt?: Date) =>
    (
      await createMarket(t.db, {
        status,
        ...(closeAt === undefined ? {} : { closeAt }),
        ...(['resolved', 'settling', 'settled'].includes(status)
          ? { resolvedResult: 'YES' as const, resolvedAt: new Date() }
          : {}),
        ...(status === 'settled' ? { settledAt: new Date() } : {}),
      })
    ).id;

  const add = (marketId: string, adminId: string, fields = fieldsOf()) =>
    t.db.transaction((tx) => addMarketNews(tx, { marketId, adminId, fields }));
  const edit = (
    marketId: string,
    newsId: string,
    adminId: string,
    fields: Partial<MarketNewsInput>,
  ) => t.db.transaction((tx) => editMarketNews(tx, { marketId, newsId, adminId, fields }));
  const remove = (marketId: string, newsId: string, adminId: string) =>
    t.db.transaction((tx) => deleteMarketNews(tx, { marketId, newsId, adminId }));

  /** The refusal a write ends in, or null when it went through. */
  async function refusalOf(write: Promise<unknown>): Promise<MarketNewsErrorCode | null> {
    try {
      await write;
      return null;
    } catch (error) {
      if (error instanceof MarketNewsError) return error.code;
      throw error;
    }
  }

  /** The market's admin action records, oldest first. */
  const recordsOf = (marketId: string) =>
    t.db
      .select()
      .from(adminActions)
      .where(and(eq(adminActions.targetType, 'market'), eq(adminActions.targetId, marketId)))
      .orderBy(adminActions.createdAt, adminActions.id);
  const rowsOf = (marketId: string) =>
    t.db.select().from(marketNews).where(eq(marketNews.marketId, marketId));
  const counts = async () => ({
    news: (await t.db.select({ n: count() }).from(marketNews))[0]!.n,
    actions: (await t.db.select({ n: count() }).from(adminActions))[0]!.n,
  });

  it('adds, edits and deletes in scheduled, open and paused, one record each at the row’s instant (82-6, 82-7)', async () => {
    const admin = await newAdmin();
    for (const status of MARKET_NEWS_EDITABLE_STATUSES) {
      const marketId = await marketIn(status);
      const fields = fieldsOf();

      const added = await add(marketId, admin.id, fields);
      expect(added.changed, status).toBe(true);
      const [row] = await rowsOf(marketId);
      expect(row).toMatchObject({
        id: added.newsId,
        marketId,
        title: fields.title,
        sourceName: fields.sourceName,
        sourceUrl: fields.sourceUrl,
        createdBy: admin.id,
        editedAt: null,
      });
      expect(row!.publishedAt.toISOString()).toBe(fields.publishedAt);
      expect(row!.createdAt.getTime()).toBe(added.at.getTime());
      expect(added.items).toEqual([
        {
          id: added.newsId,
          ...fields,
          createdBy: { id: admin.id, nickname: admin.nickname },
          createdAt: added.at.toISOString(),
          editedAt: null,
        },
      ]);

      const edited = await edit(marketId, added.newsId, admin.id, {
        title: '기준금리 0.25%p 인하',
      });
      expect(edited.changed).toBe(true);
      expect(edited.items[0]).toMatchObject({
        title: '기준금리 0.25%p 인하',
        createdAt: added.at.toISOString(),
        editedAt: edited.at.toISOString(),
      });

      const deleted = await remove(marketId, added.newsId, admin.id);
      expect(deleted.items).toEqual([]);
      expect(await rowsOf(marketId)).toEqual([]);

      const records = await recordsOf(marketId);
      expect(
        records.map(({ adminId, type, targetType, targetId, payload, createdAt }) => ({
          adminId,
          type,
          targetType,
          targetId,
          payload,
          at: createdAt.getTime(),
        })),
        status,
      ).toEqual([
        {
          adminId: admin.id,
          type: 'market_news_create',
          targetType: 'market',
          targetId: marketId,
          payload: { newsId: added.newsId, item: fields },
          at: added.at.getTime(),
        },
        {
          adminId: admin.id,
          type: 'market_news_update',
          targetType: 'market',
          targetId: marketId,
          payload: {
            newsId: added.newsId,
            previous: { title: fields.title },
            next: { title: '기준금리 0.25%p 인하' },
          },
          at: edited.at.getTime(),
        },
        {
          adminId: admin.id,
          type: 'market_news_delete',
          targetType: 'market',
          targetId: marketId,
          // The deleted values, kept by the record alone (82-6).
          payload: { newsId: added.newsId, item: { ...fields, title: '기준금리 0.25%p 인하' } },
          at: deleted.at.getTime(),
        },
      ]);
    }
  });

  it('records only the changed fields of an edit, and writes nothing for an edit that changes nothing', async () => {
    const admin = await newAdmin();
    const marketId = await marketIn('open');
    const fields = fieldsOf();
    const { newsId } = await add(marketId, admin.id, fields);
    // The same values, the time in another spelling of the same instant and the text padded.
    const same = await edit(marketId, newsId, admin.id, {
      title: `  ${fields.title} `,
      sourceUrl: fields.sourceUrl,
      publishedAt: fields.publishedAt.replace('.000Z', 'Z'),
    });
    expect(same.changed).toBe(false);
    expect(same.items[0]!.editedAt).toBeNull();
    expect((await recordsOf(marketId)).map((record) => record.type)).toEqual([
      'market_news_create',
    ]);

    const earlier = minuteBefore(2 * HOUR_MS);
    const moved = await edit(marketId, newsId, admin.id, {
      title: fields.title,
      sourceName: '가상 경제신문',
      publishedAt: earlier,
    });
    expect(moved.changed).toBe(true);
    const records = await recordsOf(marketId);
    expect(records.at(-1)?.payload).toEqual({
      newsId,
      previous: { sourceName: fields.sourceName, publishedAt: fields.publishedAt },
      next: { sourceName: '가상 경제신문', publishedAt: earlier },
    });
    const [row] = await rowsOf(marketId);
    expect(row!.publishedAt.toISOString()).toBe(earlier);
    expect(row!.editedAt?.getTime()).toBe(moved.at.getTime());
  });

  it('refuses in order — market, status, close, item, publish time — and writes nothing', async () => {
    const admin = await newAdmin();
    const future = new Date(Date.now() + DAY_MS).toISOString();
    const unknownItem = randomUUID();

    // 1. No such market.
    const nowhere = randomUUID();
    expect(await refusalOf(add(nowhere, admin.id))).toBe('market');
    expect(await refusalOf(edit(nowhere, unknownItem, admin.id, { title: '새 제목' }))).toBe(
      'market',
    );
    expect(await refusalOf(remove(nowhere, unknownItem, admin.id))).toBe('market');
    await expect(readAdminMarketNews(t.db, nowhere)).rejects.toMatchObject({ code: 'market' });

    // 2. Every status but scheduled, open and paused — before an unknown item and a future time.
    for (const status of REFUSED_STATUSES) {
      const closeAt = ['draft', 'review'].includes(status)
        ? undefined
        : new Date(Date.now() - HOUR_MS);
      const marketId = await marketIn(status, closeAt);
      const news = await createMarketNews(t.db, { marketId, createdBy: admin.id });
      const refused = await add(marketId, admin.id, fieldsOf({ publishedAt: future })).catch(
        (error: unknown) => error,
      );
      expect(refused, status).toBeInstanceOf(MarketNewsError);
      expect(refused, status).toMatchObject({ code: 'status', status });
      expect(
        await refusalOf(edit(marketId, news.id, admin.id, { publishedAt: future })),
        status,
      ).toBe('status');
      expect(await refusalOf(edit(marketId, unknownItem, admin.id, { title: '새 제목' }))).toBe(
        'status',
      );
      expect(await refusalOf(remove(marketId, news.id, admin.id)), status).toBe('status');
    }

    // 3. Open or paused past its close, before the worker closes it.
    for (const status of ['open', 'paused', 'scheduled'] as const) {
      const marketId = await marketIn(status, new Date(Date.now() - MINUTE_MS));
      const news = await createMarketNews(t.db, { marketId, createdBy: admin.id });
      expect(await refusalOf(add(marketId, admin.id)), status).toBe('closeAt');
      expect(await refusalOf(edit(marketId, unknownItem, admin.id, { publishedAt: future }))).toBe(
        'closeAt',
      );
      expect(await refusalOf(remove(marketId, news.id, admin.id)), status).toBe('closeAt');
    }

    // 4. No such item on this market: unknown, another market's, or already deleted.
    const marketId = await marketIn('open');
    const other = await marketIn('open');
    const elsewhere = await createMarketNews(t.db, { marketId: other, createdBy: admin.id });
    const { newsId } = await add(marketId, admin.id);
    for (const id of [unknownItem, elsewhere.id]) {
      expect(await refusalOf(edit(marketId, id, admin.id, { publishedAt: future }))).toBe('newsId');
      expect(await refusalOf(remove(marketId, id, admin.id))).toBe('newsId');
    }
    await remove(marketId, newsId, admin.id);
    expect(await refusalOf(edit(marketId, newsId, admin.id, { title: '새 제목' }))).toBe('newsId');
    expect(await refusalOf(remove(marketId, newsId, admin.id))).toBe('newsId');

    // 5. A publish time later than the clock: the add, and an edit that moves it there.
    const before = await counts();
    expect(await refusalOf(add(marketId, admin.id, fieldsOf({ publishedAt: future })))).toBe(
      'publishedAt',
    );
    const { newsId: kept } = await add(marketId, admin.id);
    const afterAdd = await counts();
    expect(
      await refusalOf(edit(marketId, kept, admin.id, { title: '새 제목', publishedAt: future })),
    ).toBe('publishedAt');
    // Nothing of the refused edit was written: the title stays, no record.
    expect((await rowsOf(marketId))[0]!.title).toBe(fieldsOf().title);
    expect(await counts()).toEqual(afterAdd);
    expect(afterAdd).toEqual({ news: before.news + 1, actions: before.actions + 1 });
  });

  it('accepts a publish time equal to the clock, and refuses at the close itself', async () => {
    const admin = await newAdmin();
    const closeAt = new Date(Math.floor((Date.now() + DAY_MS) / MINUTE_MS) * MINUTE_MS);
    const marketId = await marketIn('open', closeAt);
    const at = (ms: number) => new Date(closeAt.getTime() - ms);
    const pinnedAdd = (clock: Date, publishedAt: Date) =>
      t.db.transaction((tx) =>
        addMarketNews(withClockAt(tx, clock), {
          marketId,
          adminId: admin.id,
          fields: fieldsOf({ publishedAt: publishedAt.toISOString() }),
        }),
      );
    // A millisecond before the close, a publish time equal to that clock: written at that clock.
    const equal = await pinnedAdd(at(1), at(1));
    expect(equal.at.getTime()).toBe(at(1).getTime());
    const [row] = await rowsOf(marketId);
    expect(row!.publishedAt.getTime()).toBe(row!.createdAt.getTime());
    // A millisecond later than the clock is refused.
    expect(await refusalOf(pinnedAdd(at(2), at(1)))).toBe('publishedAt');
    // At the close (`close_at <= now`) the window has shut, whatever the status says.
    expect(await refusalOf(pinnedAdd(closeAt, at(HOUR_MS)))).toBe('closeAt');
    // An edit at the clock: `edited_at` is that clock, the publish time may equal it.
    const edited = await t.db.transaction((tx) =>
      editMarketNews(withClockAt(tx, at(1)), {
        marketId,
        newsId: equal.newsId,
        adminId: admin.id,
        fields: { publishedAt: at(1).toISOString(), title: '새 제목' },
      }),
    );
    expect(edited.items[0]).toMatchObject({ title: '새 제목', editedAt: at(1).toISOString() });
  });

  it('re-checks the fields with the body’s rules before locking anything (82-5, 82-10)', async () => {
    const admin = await newAdmin();
    const marketId = await marketIn('open');
    const before = await counts();
    for (const fields of [
      fieldsOf({ title: '고배당 종목 발표' }),
      fieldsOf({ title: '기상 예측 발표' }),
      fieldsOf({ sourceUrl: 'ftp://example.com/x' }),
      fieldsOf({ sourceName: `예시\n통신` }),
      fieldsOf({ title: '​' }),
    ]) {
      await expect(add(marketId, admin.id, fields), fields.title).rejects.toBeInstanceOf(ZodError);
    }
    const { newsId } = await add(marketId, admin.id, fieldsOf({ title: '예측 시장 첫 개장' }));
    await expect(edit(marketId, newsId, admin.id, { title: '배당 확대' })).rejects.toBeInstanceOf(
      ZodError,
    );
    // The source name is not scanned (82-10 names the title only).
    await edit(marketId, newsId, admin.id, { sourceName: '예측 연구소' });
    expect((await counts()).actions).toBe(before.actions + 2);
  });

  it('lists newest publish time first, then the latest entry, then the id — the public item has five keys', async () => {
    const admin = await newAdmin();
    const marketId = await marketIn('open');
    const other = await marketIn('open');
    const base = Date.now() - DAY_MS;
    const at = (minutes: number) =>
      new Date(Math.floor(base / MINUTE_MS) * MINUTE_MS + minutes * MINUTE_MS);
    // An admin since revoked: `profiles_closed_check` closes a member's account only.
    const former = (await createUser(t.db)).user.id;
    const older = await createMarketNews(t.db, {
      marketId,
      createdBy: former,
      title: '먼저 난 소식',
      publishedAt: at(0),
      createdAt: at(30),
    });
    const tieEarly = await createMarketNews(t.db, {
      marketId,
      createdBy: admin.id,
      title: '같은 시각 먼저 넣은 소식',
      publishedAt: at(10),
      createdAt: at(20),
    });
    const tieLate = await createMarketNews(t.db, {
      marketId,
      createdBy: admin.id,
      title: '같은 시각 나중에 넣은 소식',
      publishedAt: at(10),
      createdAt: at(40),
    });
    const newest = await createMarketNews(t.db, {
      marketId,
      createdBy: admin.id,
      title: '가장 최근 소식',
      publishedAt: at(15),
      createdAt: at(16),
      editedAt: at(50),
    });
    await createMarketNews(t.db, { marketId: other, createdBy: admin.id, title: '다른 시장 소식' });

    const listed = await readMarketNews(t.db, marketId);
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
      sourceName: '예시 통신',
      sourceUrl: 'https://example.com/news/1',
      publishedAt: at(15).toISOString(),
    });
    expect(await readMarketNews(t.db, randomUUID())).toEqual([]);

    const forAdmin = await readAdminMarketNews(t.db, marketId);
    expect(forAdmin.map((item) => item.id)).toEqual(listed.map((item) => item.id));
    expect(forAdmin[0]).toMatchObject({
      createdBy: { id: admin.id, nickname: admin.nickname },
      createdAt: at(16).toISOString(),
      editedAt: at(50).toISOString(),
    });
    // A closed account's items stay, its nickname gone (as the other admin lists).
    await closeAccount(t.db, former);
    expect((await readAdminMarketNews(t.db, marketId)).at(-1)).toMatchObject({
      id: older.id,
      createdBy: { id: former, nickname: null },
    });
  });

  it('changes nothing of the market: its row, events, ticks and notifications (82-4, 82-9)', async () => {
    const admin = await newAdmin();
    const marketId = await marketIn('open');
    const snapshot = async () => ({
      market: (await t.db.select().from(markets).where(eq(markets.id, marketId)))[0],
      events: (
        await t.db
          .select({ n: count() })
          .from(marketEvents)
          .where(eq(marketEvents.marketId, marketId))
      )[0]!.n,
      ticks: (
        await t.db.select({ n: count() }).from(priceTicks).where(eq(priceTicks.marketId, marketId))
      )[0]!.n,
      notifications: (await t.db.select({ n: count() }).from(notifications))[0]!.n,
    });
    const before = await snapshot();
    const { newsId } = await add(marketId, admin.id);
    await edit(marketId, newsId, admin.id, { title: '새 제목' });
    await remove(marketId, newsId, admin.id);
    expect(await snapshot()).toEqual(before);
  });

  it('refuses an add that waited on the market lock behind a close (82-7 under lockMarket)', async () => {
    const admin = await newAdmin();
    const marketId = await marketIn('open');
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const inside = new Promise<void>((resolve) => (locked = resolve));
    // The worker's close, as every writer of the status: the market lock first.
    const closing = t.db.transaction(async (tx) => {
      await lockMarket(tx, marketId);
      await tx.update(markets).set({ status: 'closed' }).where(eq(markets.id, marketId));
      locked();
      await held;
    });
    await inside;
    const adding = add(marketId, admin.id).catch((error: unknown) => error);
    await waitForLockWaiter(t.db.$client, 'the add waits on the close');
    release();
    await closing;
    expect(await adding).toMatchObject({ code: 'status', status: 'closed' });
    expect(await rowsOf(marketId)).toEqual([]);
    expect(await recordsOf(marketId)).toEqual([]);
  });

  it('ends a concurrent delete and edit of one item as one delete and a refusal, no orphan record', async () => {
    const admin = await newAdmin();
    const marketId = await marketIn('open');
    const { newsId } = await add(marketId, admin.id);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let deleted!: () => void;
    const inside = new Promise<void>((resolve) => (deleted = resolve));
    const deleting = t.db.transaction(async (tx) => {
      const result = await deleteMarketNews(tx, { marketId, newsId, adminId: admin.id });
      deleted();
      await held;
      return result;
    });
    await inside;
    const editing = refusalOf(edit(marketId, newsId, admin.id, { title: '새 제목' }));
    await waitForLockWaiter(t.db.$client, 'the edit waits on the delete');
    release();
    expect((await deleting).items).toEqual([]);
    expect(await editing).toBe('newsId');
    expect((await recordsOf(marketId)).map((record) => record.type)).toEqual([
      'market_news_create',
      'market_news_delete',
    ]);
  });

  it('keeps buddha_app’s four privileges on the table: a delete removes the row (82-6)', async () => {
    const { rows } = await t.db.execute<{ privilege: string }>(sql`
      SELECT privilege_type AS privilege FROM information_schema.role_table_grants
      WHERE grantee = 'buddha_app' AND table_schema = 'public' AND table_name = 'market_news'
      ORDER BY 1`);
    expect(rows.map((row) => row.privilege)).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
  });
});
