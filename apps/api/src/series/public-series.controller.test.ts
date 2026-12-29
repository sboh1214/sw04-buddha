import { schema } from '@buddha/db';
import {
  completeOnboarding,
  createCategory,
  createMarket,
  createTheme,
  createThemeMarket,
} from '@buddha/db/test';
import type {
  MarketStatus,
  MarketSuggestions,
  MarketSummary,
  SeriesState,
  Theme,
  ThemeSummary,
} from '@buddha/shared';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AdminGuard } from '../auth/admin.guard.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { hasTestInfra } from '../test/setup-env.js';

const { themes, themeMarkets, series, seriesOccurrences } = schema;

describe.skipIf(!hasTestInfra)('series on public markets and themes (#447)', () => {
  let t: TestApp;
  let admin: TestUser;
  let categoryId: number;
  let theme: typeof themes.$inferSelect;
  let sourceId: number;
  let event: typeof schema.calendarEvents.$inferSelect;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
    admin = await signUpTestUser(t);
    await t.db
      .update(schema.profiles)
      .set({ role: 'admin' })
      .where(eq(schema.profiles.userId, admin.id));
    await t.app.get(AdminGuard).invalidate(admin.id);
    await completeOnboarding(t.db, { userId: admin.id });
    categoryId = (await createCategory(t.db)).id;
    theme = await createTheme(t.db, { createdBy: admin.id, publishedAt: new Date() });
    const [source] = await t.db
      .insert(schema.allowedSources)
      .values({
        name: '통계청',
        domain: 'example.org',
        kind: 'official',
        expectedIntervalMinutes: 60,
        categoryId,
      })
      .returning();
    sourceId = source!.id;
    event = await t.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(schema.calendarEvents)
        .values({
          title: '통계 발표',
          categoryId,
          respondFrom: new Date('2030-06-16T00:00:00Z'),
          startsAt: new Date('2030-06-30T00:00:00Z'),
          endsAt: new Date('2030-07-01T00:00:00Z'),
          updatedBy: admin.id,
        })
        .returning();
      await tx.insert(schema.calendarEventAdmins).values({ eventId: row!.id, adminId: admin.id });
      return row!;
    });
  });

  async function market(status: MarketStatus = 'open') {
    const row = await createMarket(t.db, { createdBy: admin.id, categoryId, status });
    await createThemeMarket(t.db, { themeId: theme.id, marketId: row.id, createdBy: admin.id });
    return row.id;
  }

  async function template(name: string, state: SeriesState, marketIds: (string | null)[]) {
    const [row] = await t.db
      .insert(series)
      .values({
        name,
        state,
        categoryId,
        themeId: theme.id,
        sourceId,
        createdBy: admin.id,
        updatedBy: admin.id,
      })
      .returning();
    const seriesId = row!.id;
    await t.db.insert(schema.seriesRuleVersions).values({
      seriesId,
      version: 1,
      createdBy: admin.id,
      rule: {
        title: '{start} 이후 지수가 상승할까?',
        description: '{start} 이후 처음 발표되는 지수를 다룹니다.',
        backgroundLinks: ['https://example.org/news'],
        yesExplanation: '지수가 오릅니다.',
        noExplanation: '지수가 그대로이거나 내립니다.',
        yesCondition: '이전 발표보다 높으면 YES',
        noCondition: '같거나 낮으면 NO',
        primarySource: { name: '통계청', url: 'https://example.org/indicator' },
        fallbackSources: [],
        fallbackCondition: '',
        judgementAsOf: '발표 자료에 적힌 시각을 기준으로 합니다.',
        longDelayDays: 14,
        delayHandling: '발표가 미뤄지면 무효입니다.',
        tags: ['지수'],
      },
    });
    await t.db.insert(seriesOccurrences).values(
      marketIds.map((marketId, index) => ({
        seriesId,
        marketId,
        ruleVersion: 1,
        createdBy: admin.id,
        calendarEventId: event.id,
        calendarUpdatedAt: event.updatedAt,
        targetStart: `2030-06-${String(index + 1).padStart(2, '0')}`,
        targetEnd: `2030-06-${String(index + 1).padStart(2, '0')}`,
        scheduledOpenAt: new Date('2030-05-01T00:00:00Z'),
        closeAt: new Date('2030-05-31T00:00:00Z'),
        eventDeadline: new Date('2030-06-29T00:00:00Z'),
        scheduledJudgementAt: new Date('2030-07-01T00:00:00Z'),
      })),
    );
    return { id: seriesId, name };
  }

  const get = (path: string, preview = false) =>
    t.app.inject({
      method: 'GET',
      url: '/api/v1' + path,
      headers: preview ? { cookie: admin.cookie } : {},
    });

  async function data<T>(path: string, preview = false): Promise<T> {
    const response = await get(path, preview);
    expect(response.statusCode, response.body).toBe(200);
    return response.json<{ data: T }>().data;
  }

  it('returns only the public series link, independently of another representative theme', async () => {
    const id = await market();
    const other = await createTheme(t.db, { createdBy: admin.id, publishedAt: new Date() });
    await createThemeMarket(t.db, {
      themeId: other.id,
      marketId: id,
      createdBy: admin.id,
      representativeBy: admin.id,
    });
    const active = await template('월간 지수', 'active', [id]);
    const ref = { ...active, themeSlug: theme.slug };
    const [card] = await data<MarketSummary[]>('/markets?ids=' + id);
    const detail = await data<MarketSummary>('/markets/' + id);
    const preview = await data<MarketSummary>('/admin/markets/' + id, true);
    for (const row of [card!, detail, preview]) {
      expect(row.series).toEqual(ref);
      expect(row.representativeTheme).toEqual({ id: other.id, name: other.name, slug: other.slug });
    }
    const secondary = await data<Theme>('/themes/' + other.slug);
    expect(secondary.series).toEqual([]);
    expect(secondary.publicMarketCount).toBe(1);
    expect((await data<MarketSummary[]>(`/themes/${other.id}/markets`))[0]?.series).toEqual(ref);
    const list = await data<ThemeSummary[]>('/themes');
    for (const row of list) expect(row).not.toHaveProperty('series');
    // The representative still determines which peers are suggested. Each peer keeps
    // its own public series destination, even when that series belongs to another theme.
    const peer = await createMarket(t.db, { createdBy: admin.id, categoryId });
    await createThemeMarket(t.db, { themeId: other.id, marketId: peer.id, createdBy: admin.id });
    const suggested = await data<MarketSuggestions>(`/markets/${peer.id}/suggestions`);
    expect(suggested.items).toMatchObject([{ id, series: ref }]);
  });

  it('counts only public linked occurrences and orders series by name and id, keeping paused and ended history', async () => {
    const open = await market();
    const scheduled = await market('scheduled');
    const draft = await market('draft');
    const review = await market('review');
    const historical = await template('B', 'ended', [open, scheduled, draft, review, null]);
    const paused = await template('A', 'paused', [await market('cancelled')]);
    const active = await template('A', 'active', [await market()]);
    const privateOnly = await template('비공개 회차', 'active', [await market('draft'), null]);
    const premature = await market();
    await template('비공개 양식', 'draft', [premature]);
    const result = await data<Theme>('/themes/' + theme.id);
    expect(result.publicMarketCount).toBe(5);
    expect(result.series).toEqual([
      ...[paused, active]
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .map((s) => ({ ...s, publicMarketCount: 1 })),
      { ...historical, publicMarketCount: 2 },
    ]);
    expect(JSON.stringify(result)).not.toContain(privateOnly.id);
    const cards = await data<MarketSummary[]>(`/themes/${theme.id}/markets`);
    expect(cards).toHaveLength(5);
    expect(cards.find((card) => card.id === scheduled)?.series).toEqual({
      ...historical,
      themeSlug: theme.slug,
    });
    expect(cards.find((card) => card.id === premature)?.series).toBeNull();
    expect(cards.some((card) => card.series?.id === paused.id)).toBe(true);
    const previews = await data<MarketSummary[]>('/admin/markets', true);
    for (const id of [draft, review]) {
      expect((await get('/markets/' + id)).statusCode).toBe(404);
      expect(previews.find((row) => row.id === id)?.series).toBeNull();
      expect((await data<MarketSummary>('/admin/markets/' + id, true)).series).toBeNull();
    }
  });

  it('hides the series after unpublishing its theme or unlinking the market, even with another public membership', async () => {
    const id = await market();
    const active = await template('월간 지수', 'active', [id]);
    const other = await createTheme(t.db, { createdBy: admin.id, publishedAt: new Date() });
    await createThemeMarket(t.db, { themeId: other.id, marketId: id, createdBy: admin.id });
    await t.db.update(themes).set({ publishedAt: null }).where(eq(themes.id, theme.id));
    expect((await get('/themes/' + theme.slug)).statusCode).toBe(404);
    const hidden = await data<MarketSummary>('/markets/' + id);
    expect(hidden.series).toBeNull();
    expect(JSON.stringify(hidden)).not.toContain(active.id);
    expect((await data<MarketSummary[]>('/markets?ids=' + id))[0]?.series).toBeNull();
    await t.db.update(themes).set({ publishedAt: new Date() }).where(eq(themes.id, theme.id));
    expect((await data<MarketSummary>('/markets/' + id)).series?.id).toBe(active.id);
    await t.db
      .delete(themeMarkets)
      .where(and(eq(themeMarkets.themeId, theme.id), eq(themeMarkets.marketId, id)));
    const unlinked = await data<MarketSummary>('/markets/' + id);
    expect(unlinked.series).toBeNull();
    expect(unlinked.representativeTheme?.id).toBe(other.id);
    expect((await data<Theme>('/themes/' + theme.slug)).series).toEqual([]);
  });
});
