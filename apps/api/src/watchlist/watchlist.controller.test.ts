/**
 * 관심 시장 (#89, ADR-0064) against the docker `test` profile: `GET /me/watchlist`, `GET` and
 * `PUT /me/watchlist/:marketId`. What the owner decided (ADR-0061 decision 3) is what is pinned:
 * every public status may be watched and stays listed until unwatched, newest watch first, no
 * cap, the session only (no onboarding check), each change kept as an event and a no-op kept as
 * none, and nobody else's watchlist reachable. And each watch's 가격 변동 알림 (#146, ADR-0183;
 * 146-2·146-4·146-8·146-12·146-16): `PUT /me/watchlist/:marketId/price-alert`, the switch on every
 * answer about a watch, and the rule in force only while both release settings are '승인됨'.
 * Skips when TEST_* are unset.
 */
import { clockTimestamp, schema } from '@buddha/db';
import {
  createCategory,
  createFill,
  createMarket,
  createUser,
  createWatch,
  passMarketClose,
  setReleaseSetting,
} from '@buddha/db/test';
import {
  MARKET_IDS_MAX,
  MARKET_SORTS,
  PRICE_ALERT_MARKET_STATUSES,
  PRICE_ALERT_SETTINGS,
  PUBLIC_MARKET_STATUSES,
  WATCHLIST_SORTS,
  errorEnvelopeSchema,
  watchStateSchema,
  watchStatesSchema,
  watchlistItemSchema,
  watchlistPageMetaSchema,
  type MarketStatus,
  type PriceAlertRule,
  type ReleaseSettingStatus,
  type ValidationIssue,
  type WatchState,
  type WatchlistItem,
} from '@buddha/shared';
import { randomUUID } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { hasTestInfra } from '../test/setup-env.js';
import { WatchlistService } from './watchlist.service.js';

/** setup-env.ts fixes WEB_ORIGIN to this. */
const TRUSTED_ORIGIN = 'http://localhost:3000';

type ListPage = {
  data: WatchlistItem[];
  meta: { nextCursor: string | null; priceAlertRule: PriceAlertRule | null };
};

/** A WatchState with the switch off and no rule in force unless said (#146). */
const stateWith = (
  watched: boolean,
  priceAlert = false,
  priceAlertRule: PriceAlertRule | null = null,
): WatchState => ({ watched, priceAlert, priceAlertRule });

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

describe.skipIf(!hasTestInfra)('/api/v1/me/watchlist (integration)', () => {
  let t: TestApp;
  let user: TestUser;
  let creatorId: string;
  let category: { id: number; slug: string };

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t?.close(); // undefined when beforeAll timed out waiting for the file lock
  });
  beforeEach(async () => {
    await t.reset();
    user = await signUpTestUser(t);
    creatorId = (await createUser(t.db, { role: 'admin' })).user.id;
    category = await createCategory(t.db, { slug: 'economy', nameKo: '경제' });
  });

  const market = (input: Parameters<typeof createMarket>[1] = {}) =>
    createMarket(t.db, { createdBy: creatorId, categoryId: category.id, ...input });

  const put = (
    marketId: string,
    payload: unknown,
    who: TestUser | null = user,
    headers: Record<string, string> = {},
  ) =>
    t.app.inject({
      method: 'PUT',
      url: `/api/v1/me/watchlist/${marketId}`,
      headers: {
        origin: TRUSTED_ORIGIN,
        'content-type': 'application/json',
        ...(who ? { cookie: who.cookie } : {}),
        ...headers,
      },
      payload: JSON.stringify(payload),
    });
  const watch = (marketId: string, who: TestUser = user) =>
    put(marketId, { watched: true, expectedAccountId: who.id }, who);
  const unwatch = (marketId: string, who: TestUser = user) =>
    put(marketId, { watched: false, expectedAccountId: who.id }, who);

  const stateOf = async (marketId: string, who: TestUser = user) => {
    const res = await t.app.inject({
      method: 'GET',
      url: `/api/v1/me/watchlist/${marketId}`,
      headers: { cookie: who.cookie },
    });
    expect(res.statusCode).toBe(200);
    return watchStateSchema.parse(res.json<{ data: unknown }>().data).watched;
  };

  const list = async (query = '', who: TestUser = user): Promise<ListPage> => {
    const res = await t.app.inject({
      method: 'GET',
      url: `/api/v1/me/watchlist${query === '' ? '' : `?${query}`}`,
      headers: { cookie: who.cookie },
    });
    expect(res.statusCode).toBe(200);
    return res.json<ListPage>();
  };
  const listedIds = async (query = '', who: TestUser = user) =>
    (await list(query, who)).data.map((row) => row.id);

  const watchRows = () =>
    t.db
      .select()
      .from(schema.marketWatches)
      .orderBy(asc(schema.marketWatches.userId), asc(schema.marketWatches.marketId));
  const events = () =>
    t.db
      .select({
        userId: schema.marketWatchEvents.userId,
        marketId: schema.marketWatchEvents.marketId,
        action: schema.marketWatchEvents.action,
      })
      .from(schema.marketWatchEvents)
      .orderBy(asc(schema.marketWatchEvents.id));

  /** `PUT /me/watchlist/:marketId/price-alert` (#146) with `payload`. */
  const putAlert = (
    marketId: string,
    payload: unknown,
    who: TestUser | null = user,
    headers: Record<string, string> = {},
  ) =>
    t.app.inject({
      method: 'PUT',
      url: `/api/v1/me/watchlist/${marketId}/price-alert`,
      headers: {
        origin: TRUSTED_ORIGIN,
        'content-type': 'application/json',
        ...(who ? { cookie: who.cookie } : {}),
        ...headers,
      },
      payload: JSON.stringify(payload),
    });
  const alertOn = (marketId: string, who: TestUser = user) =>
    putAlert(marketId, { enabled: true, expectedAccountId: who.id }, who);
  const alertOff = (marketId: string, who: TestUser = user) =>
    putAlert(marketId, { enabled: false, expectedAccountId: who.id }, who);
  /** A 200's WatchState. */
  const answered = (res: { statusCode: number; body: string; json: <T>() => T }) => {
    expect(res.statusCode, res.body).toBe(200);
    return watchStateSchema.parse(res.json<{ data: unknown }>().data);
  };
  /** The whole WatchState `GET /me/watchlist/:marketId` answers (#146). */
  const fullStateOf = async (marketId: string, who: TestUser = user) =>
    answered(
      await t.app.inject({
        method: 'GET',
        url: `/api/v1/me/watchlist/${marketId}`,
        headers: { cookie: who.cookie },
      }),
    );
  /** A refusal's error: its status, code and details. */
  const refusalOf = (res: { statusCode: number; json: () => unknown }) => {
    const { error } = errorEnvelopeSchema.parse(res.json());
    return { status: res.statusCode, code: error.code, details: error.details };
  };
  /** One price-alert setting (146-4) as an admin changes it. */
  const setting = (
    key: 'thresholdPp' | 'intervalHours',
    status: ReleaseSettingStatus,
    value: number | null,
  ) =>
    setReleaseSetting(t.db, {
      adminId: creatorId,
      key: PRICE_ALERT_SETTINGS[key].key,
      status,
      value: status === 'undecided' ? null : value,
    });

  describe('card stars (#454)', () => {
    const batch = (
      ids: readonly string[],
      who: TestUser | null = user,
      expected = who?.id ?? user.id,
    ) => {
      const query = new URLSearchParams();
      if (expected !== '') query.set('expectedAccountId', expected);
      for (const id of ids) query.append('ids', id);
      return t.app.inject({
        method: 'GET',
        url: `/api/v1/me/watchlist/states?${query.toString()}`,
        headers: who ? { cookie: who.cookie } : {},
      });
    };

    it('binds the batch to the session and returns only its stars in first-requested order', async () => {
      const other = await signUpTestUser(t);
      const a = await market();
      const b = await market({ status: 'closed' });
      await watch(a.id);
      await alertOn(a.id);
      await watch(b.id, other);
      const before = [await watchRows(), await events()];
      for (const who of [user, other]) {
        const res = await batch([b.id.toUpperCase(), a.id, b.id], who);
        expect(res.statusCode, res.body).toBe(200);
        expect(res.headers['cache-control']).toBe('private, no-store');
        const data = {
          items: [
            { marketId: b.id, watched: who === other },
            { marketId: a.id, watched: who === user },
          ],
        };
        expect(res.json()).toEqual({ data: watchStatesSchema.parse(data) });
      }
      expect([await watchRows(), await events()]).toEqual(before);
    });

    it('omits unknown, draft and review IDs alike even if an old watch remains', async () => {
      const hidden = [await market({ status: 'draft' }), await market({ status: 'review' })];
      for (const m of hidden) await createWatch(t.db, { userId: user.id, marketId: m.id });
      const ids = [...hidden.map((m) => m.id), randomUUID()];
      for (const id of ids) expect((await batch([id])).json()).toEqual({ data: { items: [] } });
      const shown = await market({ status: 'scheduled' });
      expect((await batch([...ids, shown.id])).json()).toEqual({
        data: { items: [{ marketId: shown.id, watched: false }] },
      });
    });

    it('refuses a missing session, a switched account and malformed or oversized batches', async () => {
      const { id } = await market();
      const max = Array.from({ length: MARKET_IDS_MAX }, () => id);
      expect((await batch(max)).statusCode).toBe(200);
      expect((await batch([id], null)).statusCode).toBe(401);
      expect(refusalOf(await batch([id], user, creatorId))).toMatchObject({
        status: 403,
        code: 'FORBIDDEN',
        details: [{ path: ['expectedAccountId'] }],
      });
      expect((await batch([id], user, '')).statusCode).toBe(400);
      for (const invalid of [[], [''], [id, 'bad'], [...max, id]]) {
        expect((await batch(invalid)).statusCode).toBe(400);
      }
    });

    it('uses one SELECT even at the batch limit', async () => {
      const ids = Array.from({ length: MARKET_IDS_MAX }, () => randomUUID());
      const service = t.app.get(WatchlistService);
      const query = vi.spyOn(t.db.$client, 'query');
      try {
        expect(await service.states(user.id, ids)).toEqual({ items: [] });
        expect(query).toHaveBeenCalledTimes(1);
      } finally {
        query.mockRestore();
      }
    });
  });

  // ---- watch and unwatch --------------------------------------------------------------

  it('watches: the row, one watch event at the same instant, the state and the list', async () => {
    const m = await market();
    expect(await stateOf(m.id)).toBe(false);

    const res = await watch(m.id);
    expect(res.statusCode).toBe(200);
    // A new watch starts with its 가격 변동 알림 off (146-2); no setting is approved here.
    expect(res.json<{ data: unknown }>().data).toEqual(stateWith(true));

    const [row] = await watchRows();
    expect(row).toMatchObject({ userId: user.id, marketId: m.id });
    expect(await events()).toEqual([{ userId: user.id, marketId: m.id, action: 'watch' }]);
    const [event] = await t.db.select().from(schema.marketWatchEvents);
    expect(event!.createdAt.getTime()).toBe(row!.watchedAt.getTime());
    expect(await stateOf(m.id)).toBe(true);

    const page = await list();
    expect(page.data.map((item) => item.id)).toEqual([m.id]);
    // The very row `GET /markets` answers, so the same card draws it, and the watch's switch
    // (#146: `WatchlistItem`); the meta the rule in force, none here.
    expect(Object.keys(page.data[0]!).sort()).toEqual(
      Object.keys(watchlistItemSchema.shape)
        .filter((key) => key !== 'operatorRecommendation')
        .sort(),
    );
    expect(watchlistItemSchema.parse(page.data[0])).toEqual(page.data[0]);
    expect(page.data[0]!.priceAlert).toBe(false);
    expect(page.meta).toEqual({ nextCursor: null, priceAlertRule: null });
  });

  it('a repeated watch changes nothing and records nothing', async () => {
    const m = await market();
    await watch(m.id);
    const [before] = await watchRows();

    const again = await watch(m.id);
    expect(again.statusCode).toBe(200);
    expect(again.json<{ data: unknown }>().data).toEqual(stateWith(true));
    expect(await watchRows()).toEqual([before]);
    expect(await events()).toEqual([{ userId: user.id, marketId: m.id, action: 'watch' }]);
  });

  it('unwatches: the row goes, one unwatch event, and a repeated unwatch records nothing (#95)', async () => {
    const m = await market();
    await watch(m.id);

    const res = await unwatch(m.id);
    expect(res.statusCode).toBe(200);
    expect(res.json<{ data: unknown }>().data).toEqual(stateWith(false));
    expect(await watchRows()).toEqual([]);
    expect(await stateOf(m.id)).toBe(false);
    expect(await listedIds()).toEqual([]);

    const again = await unwatch(m.id);
    expect(again.statusCode).toBe(200);
    expect(again.json<{ data: unknown }>().data).toEqual(stateWith(false));
    // An unwatch of a market never watched records nothing either.
    const other = await market();
    expect((await unwatch(other.id)).statusCode).toBe(200);
    expect(await events()).toEqual([
      { userId: user.id, marketId: m.id, action: 'watch' },
      { userId: user.id, marketId: m.id, action: 'unwatch' },
    ]);
  });

  it('a watch begun again is a new watch: a later instant, first in the list, its own event', async () => {
    const first = await market();
    const second = await market();
    await createWatch(t.db, {
      userId: user.id,
      marketId: first.id,
      watchedAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    await createWatch(t.db, {
      userId: user.id,
      marketId: second.id,
      watchedAt: new Date('2026-02-01T00:00:00.000Z'),
    });
    expect(await listedIds()).toEqual([second.id, first.id]);

    await unwatch(first.id);
    await watch(first.id);
    expect(await listedIds()).toEqual([first.id, second.id]);
    const [again] = (await watchRows()).filter((row) => row.marketId === first.id);
    expect(again!.watchedAt.getTime()).toBeGreaterThan(Date.parse('2026-02-01T00:00:00.000Z'));
    expect((await events()).filter((event) => event.marketId === first.id)).toEqual([
      { userId: user.id, marketId: first.id, action: 'watch' },
      { userId: user.id, marketId: first.id, action: 'unwatch' },
      { userId: user.id, marketId: first.id, action: 'watch' },
    ]);
  });

  it('two watches at once leave one row and one event', async () => {
    const m = await market();
    const answers = await Promise.all([watch(m.id), watch(m.id), watch(m.id)]);
    expect(answers.map((res) => res.statusCode)).toEqual([200, 200, 200]);
    expect(await watchRows()).toHaveLength(1);
    expect(await events()).toEqual([{ userId: user.id, marketId: m.id, action: 'watch' }]);
  });

  it('two unwatches at once leave no row and one unwatch event', async () => {
    // The second DELETE waits on the first's row lock and then finds nothing to delete, so it
    // records nothing: #151 counts one unwatch for one change, however many presses raced.
    const m = await market();
    await watch(m.id);
    const answers = await Promise.all([unwatch(m.id), unwatch(m.id), unwatch(m.id)]);
    expect(answers.map((res) => res.statusCode)).toEqual([200, 200, 200]);
    expect(await watchRows()).toEqual([]);
    expect(await events()).toEqual([
      { userId: user.id, marketId: m.id, action: 'watch' },
      { userId: user.id, marketId: m.id, action: 'unwatch' },
    ]);
  });

  it('watches every public status (ADR-0061 decision 3; ADR-0093 decision 3) and touches nothing but the watchlist', async () => {
    const before = {
      balances: await t.db.select().from(schema.balances),
      ledger: await t.db.select().from(schema.ledgerEntries),
    };
    // SCHEDULED, PAUSED and CANCELLED included; the judged ones with their result.
    const judged = new Set<string>(['provisional', 'resolved', 'settling', 'settled']);
    for (const status of PUBLIC_MARKET_STATUSES) {
      const m = await market({
        status,
        ...(judged.has(status) ? { resolvedResult: 'YES' } : {}),
      });
      const res = await watch(m.id);
      expect({ status, code: res.statusCode }).toEqual({ status, code: 200 });
      const [row] = await t.db.select().from(schema.markets).where(eq(schema.markets.id, m.id));
      // No statistic of the market moves: watching is not trading (#89 AC).
      expect(row).toEqual(m);
    }
    expect(await watchRows()).toHaveLength(PUBLIC_MARKET_STATUSES.length);
    expect(await t.db.select().from(schema.orders)).toEqual([]);
    expect(await t.db.select().from(schema.positions)).toEqual([]);
    expect(await t.db.select().from(schema.balances)).toEqual(before.balances);
    expect(await t.db.select().from(schema.ledgerEntries)).toEqual(before.ledger);
  });

  it('needs the session only: an account that has not verified its phone may watch (#57)', async () => {
    const rows = await t.db
      .select()
      .from(schema.phoneVerifications)
      .where(eq(schema.phoneVerifications.userId, user.id));
    expect(rows).toEqual([]);
    const m = await market();
    expect((await watch(m.id)).statusCode).toBe(200);
  });

  it('answers NOT_FOUND for a draft, a review and an unknown market on the state read, the watch and the unwatch, writing nothing', async () => {
    const draft = await market({ status: 'draft' });
    const review = await market({ status: 'review' });
    for (const id of [draft.id, review.id, randomUUID()]) {
      const read = await t.app.inject({
        method: 'GET',
        url: `/api/v1/me/watchlist/${id}`,
        headers: { cookie: user.cookie },
      });
      expect(read.statusCode).toBe(404);
      expect(errorEnvelopeSchema.parse(read.json()).error.code).toBe('NOT_FOUND');
      for (const res of [await watch(id), await unwatch(id)]) {
        expect(res.statusCode).toBe(404);
        expect(errorEnvelopeSchema.parse(res.json()).error.code).toBe('NOT_FOUND');
      }
    }
    expect(await watchRows()).toEqual([]);
    expect(await events()).toEqual([]);
  });

  // ---- the list -----------------------------------------------------------------------

  it('lists newest watch first across pages, ended markets kept with their status', async () => {
    const statuses: MarketStatus[] = ['scheduled', 'open', 'paused', 'closed', 'cancelled'];
    const ids: string[] = [];
    for (const [index, status] of statuses.entries()) {
      const m = await market({ status });
      ids.push(m.id);
      await createWatch(t.db, {
        userId: user.id,
        marketId: m.id,
        watchedAt: new Date(Date.UTC(2026, 0, 1 + index)),
      });
    }
    // Two watches in one millisecond: the market id breaks the tie, as the cursor does.
    const tiedAt = new Date(Date.UTC(2026, 0, 10));
    const tied = [await market(), await market()];
    for (const m of tied) {
      await createWatch(t.db, { userId: user.id, marketId: m.id, watchedAt: tiedAt });
    }
    const expected = [
      ...tied
        .map((m) => m.id)
        .sort()
        .reverse(),
      ...[...ids].reverse(),
    ];

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: ListPage = await list(`limit=3${cursor ? `&cursor=${cursor}` : ''}`);
      seen.push(...page.data.map((row) => row.id));
      cursor = page.meta.nextCursor;
      pages += 1;
    } while (cursor !== null && pages < 10);
    expect(seen).toEqual(expected);
    expect(pages).toBe(3);

    const all = (await list('limit=100')).data;
    expect(all.map((row) => row.status)).toEqual(['open', 'open', ...[...statuses].reverse()]);
    // A cursor that does not decode serves the first page, like every list — including one
    // whose id half is not a uuid (it must not reach `market_id` on a uuid column as a 22P02,
    // which the exception filter would answer with a 500) and one whose time half is past the
    // last valid Date.
    for (const malformed of ['not-a-cursor', '0_not-a-uuid', '8640000000000001_x']) {
      expect({
        malformed,
        ids: (await list(`cursor=${malformed}&limit=100`)).data.map((row) => row.id),
      }).toEqual({ malformed, ids: expected });
    }
  });

  it('has no cap (ADR-0061 decision 3): every watch is kept and listed', async () => {
    const markets = [];
    for (let index = 0; index < 105; index += 1) markets.push(await market());
    for (const m of markets) expect((await watch(m.id)).statusCode).toBe(200);
    const first = await list('limit=100');
    const second = await list(`limit=100&cursor=${first.meta.nextCursor!}`);
    expect(first.data.length + second.data.length).toBe(105);
    expect(second.meta.nextCursor).toBeNull();
  });

  it('filters by a public status and by a category, a top-level one taking its sub-categories', async () => {
    const weather = await createCategory(t.db, { slug: 'weather', nameKo: '날씨' });
    const rain = await createCategory(t.db, { slug: 'rain', nameKo: '비', parentId: weather.id });
    const inRain = await market({ categoryId: rain.id });
    const inWeather = await market({ categoryId: weather.id, status: 'closed' });
    const elsewhere = await market({ status: 'closed' });
    for (const m of [inRain, inWeather, elsewhere]) await watch(m.id);

    expect((await listedIds('category=weather')).sort()).toEqual([inRain.id, inWeather.id].sort());
    expect(await listedIds('category=rain')).toEqual([inRain.id]);
    expect(await listedIds('category=unknown')).toEqual([]);
    expect((await listedIds('status=closed')).sort()).toEqual([inWeather.id, elsewhere.id].sort());
    expect(await listedIds('status=closed&category=weather')).toEqual([inWeather.id]);
    expect(await listedIds('status=settled')).toEqual([]);

    for (const query of ['status=draft', 'category=', 'limit=0', 'limit=101']) {
      const res = await t.app.inject({
        method: 'GET',
        url: `/api/v1/me/watchlist?${query}`,
        headers: { cookie: user.cookie },
      });
      expect({ query, status: res.statusCode }).toEqual({ query, status: 400 });
    }
  });

  it('orders by 추천 · 신규 · 마감 임박 as GET /markets does, and by the newest watch by default (#63)', async () => {
    const now = (await clockTimestamp(t.db)).getTime();
    const weather = await createCategory(t.db, { slug: 'weather', nameKo: '날씨' });
    // Five watched markets whose three orders all differ, and the busiest market of all, which
    // nobody watches and so is on no page.
    const specs = [
      { volume: 300n, openedAgo: 5, closesIn: 2, watchedAgo: 4 },
      { volume: 0n, openedAgo: 1, closesIn: 5, watchedAgo: 3 },
      { volume: 900n, openedAgo: 4, closesIn: 1, watchedAgo: 5 },
      { volume: 300n, openedAgo: 2, closesIn: 4, watchedAgo: 1 },
      { volume: 0n, openedAgo: 3, closesIn: 3, watchedAgo: 2 },
    ];
    const watched: string[] = [];
    for (const [index, spec] of specs.entries()) {
      const m = await market({
        openAt: new Date(now - spec.openedAgo * HOUR_MS),
        closeAt: new Date(now + spec.closesIn * DAY_MS),
        ...(index === 3 ? { categoryId: weather.id } : {}),
      });
      if (spec.volume > 0n) {
        await createFill(t.db, {
          marketId: m.id,
          amountCoin: spec.volume,
          createdAt: new Date(now - HOUR_MS),
        });
      }
      await createWatch(t.db, {
        userId: user.id,
        marketId: m.id,
        watchedAt: new Date(now - spec.watchedAgo * HOUR_MS),
      });
      watched.push(m.id);
    }
    const busiest = await market({ openAt: new Date(now - HOUR_MS) });
    await createFill(t.db, { marketId: busiest.id, amountCoin: 99_000n, createdAt: new Date(now) });

    /** Every page of the caller's list in `query`, two at a time. */
    const walkList = async (query: string) => {
      const ids: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const page: ListPage = await list(
          `${query}&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        );
        ids.push(...page.data.map((row) => row.id));
        cursor = page.meta.nextCursor;
        pages += 1;
      } while (cursor !== null && pages < 10);
      return ids;
    };
    const publicOrder = async (sort: string) => {
      const res = await t.app.inject({ method: 'GET', url: `/api/v1/markets?sort=${sort}` });
      return res.json<ListPage>().data.map((row) => row.id);
    };

    // 최근 관심 등록 순, the default: MY's order (ADR-0061 decision 3).
    const byWatch = [watched[3], watched[4], watched[1], watched[0], watched[2]];
    expect(await walkList('status=open')).toEqual(byWatch);
    expect(await walkList('sort=watched')).toEqual(byWatch);
    // The public three, exactly as the home lists them, the unwatched market left out.
    for (const sort of MARKET_SORTS) {
      const expected = (await publicOrder(sort)).filter((id) => watched.includes(id));
      expect(expected).toHaveLength(5);
      expect({ sort, ids: await walkList(`sort=${sort}`) }).toEqual({ sort, ids: expected });
    }
    // 추천 by its rule: 900, then the two 300s by the latest opening, then the two 0s likewise.
    expect(await walkList('sort=recommended')).toEqual([
      watched[2],
      watched[3],
      watched[0],
      watched[1],
      watched[4],
    ]);
    // With the home's filters: open markets of one category, in the order picked.
    expect(await walkList(`status=open&category=weather&sort=newest`)).toEqual([watched[3]]);

    // A cursor of another shape than the order's serves its first page, as on every list — and so
    // does a time in year 10000 in any time part (`list` asserts the 200), whose ISO form Postgres
    // refuses as a timestamptz: the watched-at and close times, the open time, 추천's window end.
    const uuid = randomUUID();
    const malformedCursors = [
      'not-a-cursor',
      '0_not-a-uuid',
      `1_2_null_${uuid}x`,
      `253402300800000_${uuid}`,
      `253402300800000_0_null_${uuid}`,
      `1_0_253402300800000_${uuid}`,
    ];
    for (const sort of WATCHLIST_SORTS) {
      for (const malformed of malformedCursors) {
        const page = await list(`sort=${sort}&cursor=${encodeURIComponent(malformed)}&limit=100`);
        expect({ sort, malformed, rows: page.data.length }).toEqual({ sort, malformed, rows: 5 });
      }
    }
    for (const query of ['sort=price', 'sort=']) {
      const res = await t.app.inject({
        method: 'GET',
        url: `/api/v1/me/watchlist?${query}`,
        headers: { cookie: user.cookie },
      });
      expect({ query, status: res.statusCode }).toEqual({ query, status: 400 });
    }
  });

  it('leaves a watched market off the list while it is a draft or a review (#174)', async () => {
    // A watched market goes back to DRAFT by #78's 되돌리기 from SCHEDULED: the list filters by
    // the public statuses as the detail does, and the watch row stays for when the market is
    // public again.
    const shown = await market();
    const hidden = [await market({ status: 'draft' }), await market({ status: 'review' })];
    for (const m of [shown, ...hidden]) {
      await createWatch(t.db, { userId: user.id, marketId: m.id });
    }
    for (const query of ['', 'sort=closing', 'sort=newest', 'sort=recommended']) {
      expect({ query, ids: await listedIds(query) }).toEqual({ query, ids: [shown.id] });
    }
    expect(await watchRows()).toHaveLength(3);
  });

  it('orders MY’s 마감 임박 as the search does: not closed yet first, then ended by the latest close (ADR-0066)', async () => {
    // MY lists every status (no `status`), so ended markets are on it, and 마감 임박 there is the
    // search's 모든 상태 order (owner decision 2026-10-16): the markets not closed yet — SCHEDULED,
    // OPEN and PAUSED (#174) — soonest first, then the ended ones — ended by the status, an
    // early-closed market included — the latest close first. The home's view (`status=open`)
    // keeps the home's order.
    const now = Date.now();
    const rows = {
      openSoon: await market({ closeAt: new Date(now + DAY_MS) }),
      scheduled: await market({ status: 'scheduled', closeAt: new Date(now + 2 * DAY_MS) }),
      openLater: await market({ closeAt: new Date(now + 3 * DAY_MS) }),
      paused: await market({ status: 'paused', closeAt: new Date(now + 4 * DAY_MS) }),
      closedEarly: await market({ status: 'closed', closeAt: new Date(now + 2 * DAY_MS) }),
      settled: await market({
        status: 'settled',
        resolvedResult: 'NO',
        closeAt: new Date(now - 5 * DAY_MS),
      }),
      cancelled: await market({ status: 'cancelled', closeAt: new Date(now - DAY_MS) }),
    };
    for (const m of Object.values(rows)) await watch(m.id);
    const expected = [
      rows.openSoon.id,
      rows.scheduled.id,
      rows.openLater.id,
      rows.paused.id,
      rows.closedEarly.id,
      rows.cancelled.id,
      rows.settled.id,
    ];
    expect(await listedIds('sort=closing')).toEqual(expected);
    // Page by page, across the boundary between the two groups.
    const paged: string[] = [];
    let cursor: string | null = null;
    do {
      const page: ListPage = await list(
        `sort=closing&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      paged.push(...page.data.map((row) => row.id));
      cursor = page.meta.nextCursor;
    } while (cursor !== null && paged.length < 10);
    expect(paged).toEqual(expected);
    expect(await listedIds('status=open&sort=closing')).toEqual([
      rows.openSoon.id,
      rows.openLater.id,
    ]);
  });

  // ---- who may ------------------------------------------------------------------------

  it('answers 401 without a session and 403 for a foreign Origin, writing nothing', async () => {
    const m = await market();
    for (const url of ['/api/v1/me/watchlist', `/api/v1/me/watchlist/${m.id}`]) {
      const res = await t.app.inject({ method: 'GET', url });
      expect({ url, status: res.statusCode }).toEqual({ url, status: 401 });
    }
    const anonymous = await put(m.id, { watched: true, expectedAccountId: user.id }, null);
    expect(anonymous.statusCode).toBe(401);
    expect(errorEnvelopeSchema.parse(anonymous.json()).error.code).toBe('UNAUTHENTICATED');

    for (const origin of ['https://evil.example', 'null']) {
      const res = await put(m.id, { watched: true, expectedAccountId: user.id }, user, { origin });
      expect({ origin, status: res.statusCode }).toEqual({ origin, status: 403 });
      expect(errorEnvelopeSchema.parse(res.json()).error.code).toBe('FORBIDDEN');
    }
    expect(await watchRows()).toEqual([]);
    expect(await events()).toEqual([]);
  });

  it('refuses a malformed body or market id with 400 naming the field, writing nothing', async () => {
    const m = await market();
    const cases: [unknown, string][] = [
      [{ expectedAccountId: user.id }, 'watched'],
      [{ watched: 'true', expectedAccountId: user.id }, 'watched'],
      [{ watched: null, expectedAccountId: user.id }, 'watched'],
      [{ watched: true }, 'expectedAccountId'],
      [{ watched: true, expectedAccountId: '' }, 'expectedAccountId'],
    ];
    for (const [payload, field] of cases) {
      const res = await put(m.id, payload);
      expect({ payload, status: res.statusCode }).toEqual({ payload, status: 400 });
      const { error } = errorEnvelopeSchema.parse(res.json());
      expect(error.code).toBe('VALIDATION_ERROR');
      const paths = (error.details as ValidationIssue[]).map((issue) => issue.path);
      expect({ payload, paths: [...new Set(paths.flat())] }).toEqual({ payload, paths: [field] });
    }
    const badId = await put('not-a-uuid', { watched: true, expectedAccountId: user.id });
    expect(badId.statusCode).toBe(400);
    expect(errorEnvelopeSchema.parse(badId.json()).error.code).toBe('VALIDATION_ERROR');
    // The state read too: straight through, `markets.id = 'not-a-uuid'` would be a 500.
    const badRead = await t.app.inject({
      method: 'GET',
      url: '/api/v1/me/watchlist/not-a-uuid',
      headers: { cookie: user.cookie },
    });
    expect(badRead.statusCode).toBe(400);
    expect(errorEnvelopeSchema.parse(badRead.json()).error.code).toBe('VALIDATION_ERROR');
    expect(await watchRows()).toEqual([]);
  });

  it('refuses a body naming another account than the cookie (403 naming expectedAccountId)', async () => {
    // A window still showing `user` after another one signed in as `other`: the cookie is the
    // other's, the body names the account on screen. Neither account's watchlist may move.
    const other = await signUpTestUser(t);
    const m = await market();
    await watch(m.id, other);

    for (const watched of [true, false]) {
      const res = await put(m.id, { watched, expectedAccountId: user.id }, other);
      expect(res.statusCode).toBe(403);
      const { error } = errorEnvelopeSchema.parse(res.json());
      expect(error.code).toBe('FORBIDDEN');
      expect(error.details).toEqual([
        { path: ['expectedAccountId'], message: 'session belongs to another account' },
      ]);
    }
    expect((await watchRows()).map((row) => row.userId)).toEqual([other.id]);
    expect(await events()).toEqual([{ userId: other.id, marketId: m.id, action: 'watch' }]);
  });

  it('keeps each account to its own watchlist: lists, states and writes never cross (#37)', async () => {
    const other = await signUpTestUser(t);
    const mine = await market();
    const shared = await market();
    await watch(mine.id);
    await watch(shared.id);

    // The other account sees none of this account's watches, by list or by market.
    expect(await listedIds('', other)).toEqual([]);
    expect(await stateOf(mine.id, other)).toBe(false);
    expect(await stateOf(shared.id, other)).toBe(false);

    // Its own watch and unwatch of the same market touch its own row and history only.
    await watch(shared.id, other);
    expect(await listedIds('', other)).toEqual([shared.id]);
    await unwatch(shared.id, other);
    await unwatch(mine.id, other);
    expect(await listedIds('', other)).toEqual([]);
    // Sorted: two watches a request apart may share a millisecond, and the order is not the point.
    expect((await listedIds()).sort()).toEqual([shared.id, mine.id].sort());
    expect(await stateOf(shared.id)).toBe(true);
    expect(await stateOf(mine.id)).toBe(true);
    expect((await watchRows()).map((row) => `${row.userId} ${row.marketId}`).sort()).toEqual(
      [`${user.id} ${mine.id}`, `${user.id} ${shared.id}`].sort(),
    );
    expect((await events()).filter((event) => event.userId === other.id)).toEqual([
      { userId: other.id, marketId: shared.id, action: 'watch' },
      { userId: other.id, marketId: shared.id, action: 'unwatch' },
    ]);
    expect((await events()).filter((event) => event.userId === user.id)).toHaveLength(2);
  });

  // ---- 가격 변동 알림 (#146, ADR-0183) ----------------------------------------------------

  it('answers the rule in force only while both price-alert settings are 승인됨 (146-4, 146-9, 146-16)', async () => {
    const m = await market();
    await watch(m.id);
    const ruleOf = async () => (await fullStateOf(m.id)).priceAlertRule;
    // Both 미정, as the migrations and the seed leave them (146-13).
    expect(await ruleOf()).toBeNull();
    // A 설계 제안 or a 시험값 is never shown to a member, nor applied.
    for (const status of ['proposal', 'test'] as const) {
      await setting('thresholdPp', status, 5);
      await setting('intervalHours', status, 6);
      expect({ status, rule: await ruleOf() }).toEqual({ status, rule: null });
    }
    // One approved, the other a 시험값, then 미정: still none.
    await setting('thresholdPp', 'approved', 5);
    expect(await ruleOf()).toBeNull();
    await setting('intervalHours', 'undecided', null);
    expect(await ruleOf()).toBeNull();
    await setting('intervalHours', 'approved', 6);
    const rule = { thresholdPp: 5, intervalHours: 6 };
    expect(await ruleOf()).toEqual(rule);
    // Every answer about a watch carries it: the list's meta, the watch's, the switch's — and an
    // account that does not watch the market hears the same rule.
    expect((await list()).meta).toEqual({ nextCursor: null, priceAlertRule: rule });
    expect(answered(await watch(m.id))).toEqual(stateWith(true, false, rule));
    expect(answered(await alertOn(m.id))).toEqual(stateWith(true, true, rule));
    const other = await signUpTestUser(t);
    expect(await fullStateOf(m.id, other)).toEqual(stateWith(false, false, rule));
    expect(answered(await unwatch(m.id, other))).toEqual(stateWith(false, false, rule));
    // One admin steps the threshold down to a 시험값 (status_only, 331-5): '준비 중' again, the
    // member's switch kept as stored (ADR-0183 I-11).
    await setting('thresholdPp', 'test', 5);
    expect(await fullStateOf(m.id)).toEqual(stateWith(true, true));
    expect(watchlistPageMetaSchema.parse((await list()).meta)).toEqual({
      nextCursor: null,
      priceAlertRule: null,
    });
  });

  it('turns the switch on and off idempotently, before any approval too, writing nothing but the column (146-2, I-11)', async () => {
    const m = await market();
    await watch(m.id);
    const [before] = await watchRows();
    expect(before!.priceAlert).toBe(false);
    for (let press = 0; press < 2; press++) {
      // Accepted and stored while the rule is not in force: inert until both are approved.
      expect(answered(await alertOn(m.id))).toEqual(stateWith(true, true));
    }
    expect(await watchRows()).toEqual([{ ...before, priceAlert: true }]);
    expect(await fullStateOf(m.id)).toEqual(stateWith(true, true));
    expect((await list()).data.map((row) => [row.id, row.priceAlert])).toEqual([[m.id, true]]);
    for (let press = 0; press < 2; press++) {
      expect(answered(await alertOff(m.id))).toEqual(stateWith(true));
    }
    // No history of the switch: the watch's one event, the row as it was (watched_at kept).
    expect(await watchRows()).toEqual([before]);
    expect(await events()).toEqual([{ userId: user.id, marketId: m.id, action: 'watch' }]);
    // Session only, as the watch: this account never verified a phone (#57, ADR-0061 #89).
    const verified = await t.db
      .select()
      .from(schema.phoneVerifications)
      .where(eq(schema.phoneVerifications.userId, user.id));
    expect(verified).toEqual([]);
  });

  it('refuses turning on a market not watched (409 not_watched) and answers turning it off as not watched, writing nothing', async () => {
    const m = await market();
    expect(refusalOf(await alertOn(m.id))).toEqual({
      status: 409,
      code: 'PRICE_ALERT_NOT_ALLOWED',
      details: { reason: 'not_watched' },
    });
    expect(answered(await alertOff(m.id))).toEqual(stateWith(false));
    expect(await watchRows()).toEqual([]);
    expect(await events()).toEqual([]);
    // Nor once the watch is gone: the switch went with it.
    await watch(m.id);
    expect(answered(await alertOn(m.id))).toEqual(stateWith(true, true));
    await unwatch(m.id);
    expect(refusalOf(await alertOn(m.id))).toMatchObject({
      status: 409,
      details: { reason: 'not_watched' },
    });
    expect(await watchRows()).toEqual([]);
  });

  it('turns on only before the close (146-8): scheduled, open or paused before close_at, else market_ended — and off in every status', async () => {
    // Each public status, its row watched with the switch off: on is taken in the three before
    // the close and refused from 거래 마감 on, off is taken everywhere.
    const judged = new Set<string>(['provisional', 'resolved', 'settling', 'settled']);
    for (const status of PUBLIC_MARKET_STATUSES) {
      const m = await market({
        status,
        ...(judged.has(status) ? { resolvedResult: 'YES' } : {}),
      });
      await watch(m.id);
      const on = await alertOn(m.id);
      if ((PRICE_ALERT_MARKET_STATUSES as readonly MarketStatus[]).includes(status)) {
        expect({ status, state: answered(on) }).toEqual({ status, state: stateWith(true, true) });
      } else {
        expect({ status, refusal: refusalOf(on) }).toEqual({
          status,
          refusal: {
            status: 409,
            code: 'PRICE_ALERT_NOT_ALLOWED',
            details: { reason: 'market_ended' },
          },
        });
      }
      expect({ status, state: answered(await alertOff(m.id)) }).toEqual({
        status,
        state: stateWith(true),
      });
    }
    // An OPEN or a PAUSED market whose close_at has passed by the DB clock, before the worker's
    // transition: the intake's own reading of 마감 (ADR-0183 I-12). A switch turned on before it
    // stays as stored and is turned off.
    for (const status of ['open', 'paused'] as const) {
      const m = await market({ status });
      await watch(m.id);
      expect(answered(await alertOn(m.id))).toEqual(stateWith(true, true));
      await passMarketClose(t.db, m.id);
      expect({ status, refusal: refusalOf(await alertOn(m.id)) }).toEqual({
        status,
        refusal: {
          status: 409,
          code: 'PRICE_ALERT_NOT_ALLOWED',
          details: { reason: 'market_ended' },
        },
      });
      expect(await fullStateOf(m.id)).toEqual(stateWith(true, true));
      expect(answered(await alertOff(m.id))).toEqual(stateWith(true));
      expect(refusalOf(await alertOn(m.id))).toMatchObject({
        status: 409,
        details: { reason: 'market_ended' },
      });
      expect(await fullStateOf(m.id)).toEqual(stateWith(true));
    }
    expect(await events()).toHaveLength(PUBLIC_MARKET_STATUSES.length + 2);
  });

  it('answers NOT_FOUND for a draft, a review and an unknown market, leaving a kept switch as stored', async () => {
    // A watched market gone back to DRAFT keeps its row and its switch (ADR-0183): hidden, and
    // neither turned on nor off while it is not public.
    const draft = await market({ status: 'draft' });
    const review = await market({ status: 'review' });
    await createWatch(t.db, { userId: user.id, marketId: draft.id, priceAlert: true });
    await createWatch(t.db, { userId: user.id, marketId: review.id });
    const before = await watchRows();
    for (const id of [draft.id, review.id, randomUUID()]) {
      for (const res of [await alertOn(id), await alertOff(id)]) {
        expect({ id, refusal: refusalOf(res) }).toMatchObject({
          id,
          refusal: { status: 404, code: 'NOT_FOUND' },
        });
      }
    }
    expect(await watchRows()).toEqual(before);
  });

  it('answers 401 without a session, 403 for a foreign Origin or a body naming another account, and 400 for a malformed body or id, writing nothing', async () => {
    const m = await market();
    await watch(m.id);
    const anonymous = await putAlert(m.id, { enabled: true, expectedAccountId: user.id }, null);
    expect(refusalOf(anonymous)).toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });
    for (const origin of ['https://evil.example', 'null']) {
      const res = await putAlert(m.id, { enabled: true, expectedAccountId: user.id }, user, {
        origin,
      });
      expect({ origin, refusal: refusalOf(res) }).toMatchObject({
        origin,
        refusal: { status: 403, code: 'FORBIDDEN' },
      });
    }
    // A window still showing `user` after `other` signed in: the cookie is the other's, the body
    // names the account on screen. Neither account's switch moves, both ways.
    const other = await signUpTestUser(t);
    await watch(m.id, other);
    expect(answered(await alertOn(m.id, other))).toEqual(stateWith(true, true));
    for (const enabled of [true, false]) {
      const res = await putAlert(m.id, { enabled, expectedAccountId: user.id }, other);
      expect(refusalOf(res)).toEqual({
        status: 403,
        code: 'FORBIDDEN',
        details: [{ path: ['expectedAccountId'], message: 'session belongs to another account' }],
      });
    }
    expect(await fullStateOf(m.id)).toEqual(stateWith(true));
    expect(await fullStateOf(m.id, other)).toEqual(stateWith(true, true));

    const cases: [unknown, string][] = [
      [{ expectedAccountId: user.id }, 'enabled'],
      [{ enabled: 'true', expectedAccountId: user.id }, 'enabled'],
      [{ enabled: null, expectedAccountId: user.id }, 'enabled'],
      [{ enabled: true }, 'expectedAccountId'],
      [{ enabled: true, expectedAccountId: '' }, 'expectedAccountId'],
    ];
    for (const [payload, field] of cases) {
      const res = await putAlert(m.id, payload);
      const refusal = refusalOf(res);
      expect({ payload, status: refusal.status, code: refusal.code }).toEqual({
        payload,
        status: 400,
        code: 'VALIDATION_ERROR',
      });
      const paths = (refusal.details as ValidationIssue[]).map((issue) => issue.path);
      expect({ payload, paths: [...new Set(paths.flat())] }).toEqual({ payload, paths: [field] });
    }
    const badId = await putAlert('not-a-uuid', { enabled: true, expectedAccountId: user.id });
    expect(refusalOf(badId)).toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    expect(await fullStateOf(m.id)).toEqual(stateWith(true));
  });

  it('keeps the switch through a repeated watch, and an unwatch takes it: the next watch starts off (146-2)', async () => {
    const m = await market();
    await watch(m.id);
    expect(answered(await alertOn(m.id))).toEqual(stateWith(true, true));
    // A repeated watch inserts nothing and answers the row's switch as stored.
    expect(answered(await watch(m.id))).toEqual(stateWith(true, true));
    expect(await fullStateOf(m.id)).toEqual(stateWith(true, true));
    // An unwatch deletes the row and its switch; a watch again is a new row, off.
    expect(answered(await unwatch(m.id))).toEqual(stateWith(false));
    expect(answered(await watch(m.id))).toEqual(stateWith(true));
    expect((await watchRows()).map((row) => row.priceAlert)).toEqual([false]);
  });

  it('lists each row with its own switch and every page with the rule in force (146-9, 146-12)', async () => {
    const rows = [await market(), await market(), await market()];
    for (const [index, m] of rows.entries()) {
      await createWatch(t.db, {
        userId: user.id,
        marketId: m.id,
        watchedAt: new Date(Date.UTC(2026, 0, 1 + index)),
      });
    }
    expect(answered(await alertOn(rows[0]!.id))).toEqual(stateWith(true, true));
    expect(answered(await alertOn(rows[2]!.id))).toEqual(stateWith(true, true));
    // Another account watching the same market with its own switch off changes nothing here.
    const other = await signUpTestUser(t);
    await watch(rows[0]!.id, other);
    await setting('thresholdPp', 'approved', 3);
    await setting('intervalHours', 'approved', 24);
    const rule = { thresholdPp: 3, intervalHours: 24 };

    const first = await list('limit=2');
    expect(first.data.map((row) => [row.id, row.priceAlert])).toEqual([
      [rows[2]!.id, true],
      [rows[1]!.id, false],
    ]);
    expect(first.meta).toEqual({ nextCursor: expect.any(String) as unknown, priceAlertRule: rule });
    const second = await list(`limit=2&cursor=${first.meta.nextCursor!}`);
    expect(second.data.map((row) => [row.id, row.priceAlert])).toEqual([[rows[0]!.id, true]]);
    expect(second.meta).toEqual({ nextCursor: null, priceAlertRule: rule });
    // The public orders carry it too.
    for (const sort of MARKET_SORTS) {
      const page = await list(`sort=${sort}`);
      expect({ sort, on: page.data.filter((row) => row.priceAlert).length }).toEqual({
        sort,
        on: 2,
      });
      expect(page.meta.priceAlertRule).toEqual(rule);
    }
    expect((await list('', other)).data.map((row) => [row.id, row.priceAlert])).toEqual([
      [rows[0]!.id, false],
    ]);
  });
});
