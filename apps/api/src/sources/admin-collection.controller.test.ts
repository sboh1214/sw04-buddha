/**
 * 허용 출처와 관심 키워드 (#434, ADR-0233; N07 §1·§9, M15-Q3·D36) for admins against the docker
 * `test` profile: `/admin/sources` and `/admin/interest-keywords` — add, edit, turn off and on
 * again, never delete. The issue's four acceptance checks: every add and every turn-off leaves a
 * record (the admin, the time, the values before and after; AC1); a turned-off source or keyword
 * leaves the collection lists `readCollectionSources` / `readCollectionKeywords` answer (AC2); the
 * suggested list is in turned off (AC3, the seed's — seed-sources.test.ts — read here as the
 * screen reads it); every source carries its expected update interval (AC4). One admin and no
 * reason (ADR-0229 I-2); a write that changes nothing records nothing.
 * Skips when TEST_* are unset.
 */
import { readCollectionKeywords, readCollectionSources, schema } from '@buddha/db';
import { completeOnboarding, createCategory } from '@buddha/db/test';
import {
  ALLOWED_SOURCE_REFUSALS,
  FEED_URL_CREDENTIAL_REFUSAL,
  type AdminAllowedSource,
  type AdminInterestKeyword,
} from '@buddha/shared';
import { asc, eq, like, or } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AdminGuard } from '../auth/admin.guard.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { hasTestInfra } from '../test/setup-env.js';

const ORIGIN = 'http://localhost:3000';

type ErrorBody = {
  error: { code: string; details?: { path: (string | number)[]; message: string }[] };
};

describe.skipIf(!hasTestInfra)(
  'allowed sources and interest keywords for admins (integration)',
  () => {
    let t: TestApp;
    let admin: TestUser;
    let member: TestUser;

    beforeAll(async () => {
      t = await createTestApp();
    });
    afterAll(async () => {
      await t?.close(); // undefined when beforeAll timed out waiting for the file lock
    });
    beforeEach(async () => {
      await t.reset();
      admin = await signUpTestUser(t);
      member = await signUpTestUser(t);
      await t.db
        .update(schema.profiles)
        .set({ role: 'admin' })
        .where(eq(schema.profiles.userId, admin.id));
      await t.app.get(AdminGuard).invalidate(admin.id);
      await completeOnboarding(t.db, { userId: admin.id });
    });

    /** A request as the screen sends it: a write names the admin on screen (ADR-0092). */
    const send = (
      method: 'GET' | 'POST' | 'PUT',
      url: string,
      payload?: object,
      as: TestUser = admin,
      shown: string = as.id,
    ) =>
      t.app.inject({
        method,
        url: `/api/v1${url}`,
        headers: {
          origin: ORIGIN,
          cookie: as.cookie,
          ...(payload ? { 'content-type': 'application/json' } : {}),
        },
        ...(payload ? { payload: { ...payload, expectedAccountId: shown } } : {}),
      });
    const data = <T>(res: { json: <U>() => U }) => res.json<{ data: T }>().data;
    const errorOf = (res: { json: <U>() => U }) => res.json<ErrorBody>().error;
    /** A refusal of ALLOWED_SOURCE_REFUSALS as the error's details carry it. */
    const refused = ({ field, message }: { field: string; message: string }) => ({
      path: [field],
      message,
    });

    const SOURCE = {
      name: '한국은행',
      kind: 'official',
      domain: 'https://www.BOK.or.kr/portal/main.do',
      feedUrl: 'https://www.bok.or.kr/portal/bbs/rss.do',
      categoryId: null,
      nightCollection: true,
      expectedIntervalMinutes: 3 * 24 * 60,
    };

    async function records() {
      return t.db
        .select()
        .from(schema.adminActions)
        .where(
          or(
            like(schema.adminActions.type, 'allowed_source_%'),
            like(schema.adminActions.type, 'interest_keyword_%'),
          ),
        )
        .orderBy(asc(schema.adminActions.createdAt));
    }

    it('shows how the last reading of each source went', async () => {
      const read = data<AdminAllowedSource>(await send('POST', '/admin/sources', SOURCE));
      const other = data<AdminAllowedSource>(
        await send('POST', '/admin/sources', { ...SOURCE, domain: 'korea.kr', feedUrl: null }),
      );
      const run = { origin: 'source', sourceId: read.id, itemCount: 0 } as const;
      const [earlier, later] = [new Date(Date.now() - 60_000), new Date()];
      await t.db.insert(schema.collectionRuns).values([
        { ...run, status: 'succeeded', itemCount: 12, skippedCount: 3, createdAt: later },
        { ...run, status: 'failed', failure: 'timeout', createdAt: earlier },
      ]);
      const shown = data<AdminAllowedSource[]>(await send('GET', '/admin/sources'));
      expect(shown.map(({ id, lastRun }) => ({ id, lastRun }))).toEqual([
        {
          id: read.id,
          lastRun: {
            at: later.toISOString(),
            status: 'succeeded',
            failure: null,
            itemCount: 12,
            skippedCount: 3,
          },
        },
        { id: other.id, lastRun: null },
      ]);
    });

    it('adds a source turned on, as its host, with its interval, and records it (AC1, AC4)', async () => {
      const res = await send('POST', '/admin/sources', SOURCE);
      expect(res.statusCode, res.body).toBe(201);
      const source = data<AdminAllowedSource>(res);
      expect(source).toMatchObject({
        name: '한국은행',
        kind: 'official',
        domain: 'bok.or.kr',
        feedUrl: SOURCE.feedUrl,
        category: null,
        nightCollection: true,
        expectedIntervalMinutes: 4320,
        enabled: true,
        suggested: false,
        lastRun: null,
        collection: 'collected',
        updatedBy: { id: admin.id },
      });
      const [record] = await records();
      expect(record).toMatchObject({
        adminId: admin.id,
        type: 'allowed_source_create',
        targetType: 'allowed_source',
        targetId: String(source.id),
        payload: {
          after: {
            name: '한국은행',
            kind: 'official',
            domain: 'bok.or.kr',
            feedUrl: SOURCE.feedUrl,
            categoryId: null,
            nightCollection: true,
            expectedIntervalMinutes: 4320,
            enabled: true,
          },
        },
      });
      expect(record!.createdAt.toISOString()).toBe(source.updatedAt);
      expect(data<AdminAllowedSource[]>(await send('GET', '/admin/sources'))).toEqual([source]);
      expect((await readCollectionSources(t.db)).map((row) => row.domain)).toEqual(['bok.or.kr']);

      // One source per address: the same one again is refused naming feedUrl.
      const again = await send('POST', '/admin/sources', { ...SOURCE, domain: 'bok.or.kr' });
      expect(again.statusCode).toBe(400);
      expect(errorOf(again)).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: [refused(ALLOWED_SOURCE_REFUSALS.feedUrlTaken)],
      });
      expect(await records()).toHaveLength(1);
    });

    it('holds several sources on one host, one per address and one with none (I-4)', async () => {
      // 기상청 and 에어코리아 both read through the data.go.kr gateway, each with its own interval.
      const gateway = {
        ...SOURCE,
        kind: 'official',
        domain: 'apis.data.go.kr',
      };
      const weather = await send('POST', '/admin/sources', {
        ...gateway,
        name: '기상청 단기예보',
        feedUrl:
          'https://apis.data.go.kr/1360000/VilageFcstInfoService_2.0/getVilageFcst?serviceKey={key}&dataType=JSON',
        expectedIntervalMinutes: 3 * 60,
      });
      expect(weather.statusCode, weather.body).toBe(201);
      const air = await send('POST', '/admin/sources', {
        ...gateway,
        name: '에어코리아 대기오염정보',
        domain: 'https://apis.data.go.kr/B552584',
        feedUrl:
          'https://apis.data.go.kr/B552584/ArpltnInforInqireSvc/getCtprvnRltmMesureDnsty?serviceKey={key}',
        expectedIntervalMinutes: 60,
      });
      expect(air.statusCode, air.body).toBe(201);
      expect(
        (await readCollectionSources(t.db)).map((row) => [
          row.name,
          row.domain,
          row.expectedIntervalMinutes,
        ]),
      ).toEqual([
        ['기상청 단기예보', 'apis.data.go.kr', 180],
        ['에어코리아 대기오염정보', 'apis.data.go.kr', 60],
      ]);

      // One with no address yet; a second with none is refused naming the domain.
      const bare = await send('POST', '/admin/sources', {
        ...gateway,
        name: '공공데이터포털',
        feedUrl: null,
      });
      expect(bare.statusCode).toBe(201);
      const bareAgain = await send('POST', '/admin/sources', {
        ...gateway,
        name: '공공데이터포털 둘',
        domain: 'www.apis.data.go.kr',
        feedUrl: '  ',
      });
      expect(bareAgain.statusCode).toBe(400);
      expect(errorOf(bareAgain)).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: [refused(ALLOWED_SOURCE_REFUSALS.domainTaken)],
      });

      // An edit to another source's address, or to none while 공공데이터포털 has none: naming
      // feedUrl, and nothing recorded.
      const { domain: _domain, ...fields } = gateway;
      const airId = data<AdminAllowedSource>(air).id;
      const taken = await send('PUT', `/admin/sources/${String(airId)}`, {
        ...fields,
        name: '에어코리아 대기오염정보',
        feedUrl: data<AdminAllowedSource>(weather).feedUrl,
        expectedIntervalMinutes: 60,
      });
      expect(taken.statusCode).toBe(400);
      expect(errorOf(taken)).toMatchObject({
        details: [refused(ALLOWED_SOURCE_REFUSALS.feedUrlTaken)],
      });
      const emptied = await send('PUT', `/admin/sources/${String(airId)}`, {
        ...fields,
        name: '에어코리아 대기오염정보',
        feedUrl: null,
        expectedIntervalMinutes: 60,
      });
      expect(emptied.statusCode).toBe(400);
      expect(errorOf(emptied)).toMatchObject({
        details: [refused(ALLOWED_SOURCE_REFUSALS.feedUrlNeeded)],
      });
      expect((await records()).map((row) => row.type)).toEqual([
        'allowed_source_create',
        'allowed_source_create',
        'allowed_source_create',
      ]);
    });

    it('lists an address written around the API as one it does not read (I-8)', async () => {
      // As an operator's SQL could: off its host, and carrying a key.
      await t.db.insert(schema.allowedSources).values([
        {
          name: '정책브리핑',
          kind: 'official',
          domain: 'korea.kr',
          feedUrl: 'https://other.example/rss',
          expectedIntervalMinutes: 60,
          enabled: true,
        },
        {
          name: '국가통계포털',
          kind: 'official',
          domain: 'kosis.kr',
          feedUrl: 'https://kosis.kr/openapi/list.do?apiKey=abc',
          expectedIntervalMinutes: 60,
          enabled: true,
        },
      ]);
      expect(
        data<AdminAllowedSource[]>(await send('GET', '/admin/sources')).map((row) => [
          row.domain,
          row.collection,
        ]),
      ).toEqual([
        ['korea.kr', 'bad_feed_url'],
        ['kosis.kr', 'bad_feed_url'],
      ]);
      expect(await readCollectionSources(t.db)).toEqual([]);
    });

    it('records an edit with the fields it changed, and nothing for the same values', async () => {
      const economy = await createCategory(t.db, { nameKo: '경제', autoGenerationAllowed: true });
      const source = data<AdminAllowedSource>(await send('POST', '/admin/sources', SOURCE));
      const { domain: _domain, ...fields } = SOURCE;
      const res = await send('PUT', `/admin/sources/${String(source.id)}`, {
        ...fields,
        categoryId: economy.id,
        expectedIntervalMinutes: 24 * 60,
        feedUrl: '  ',
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(data<AdminAllowedSource>(res)).toMatchObject({
        domain: 'bok.or.kr',
        category: { id: economy.id, nameKo: '경제' },
        expectedIntervalMinutes: 1440,
        feedUrl: null,
        // On, but with no address there is nothing to read (ADR-0233 I-8).
        collection: 'no_feed_url',
      });
      expect((await records()).at(-1)).toMatchObject({
        type: 'allowed_source_update',
        payload: {
          before: { feedUrl: SOURCE.feedUrl, categoryId: null, expectedIntervalMinutes: 4320 },
          after: { feedUrl: null, categoryId: economy.id, expectedIntervalMinutes: 1440 },
        },
      });
      expect(await readCollectionSources(t.db)).toEqual([]);

      // The same values again: no record. An unknown category: NOT_FOUND naming it.
      const same = await send('PUT', `/admin/sources/${String(source.id)}`, {
        ...fields,
        categoryId: economy.id,
        expectedIntervalMinutes: 24 * 60,
        feedUrl: null,
      });
      expect(same.statusCode).toBe(200);
      const unknown = await send('PUT', `/admin/sources/${String(source.id)}`, {
        ...fields,
        categoryId: 2_000_000_000,
      });
      expect(unknown.statusCode).toBe(404);
      expect(errorOf(unknown).details).toEqual([{ path: ['categoryId'], message: 'not found' }]);
      expect((await send('PUT', '/admin/sources/2000000000', fields)).statusCode).toBe(404);
      expect(await records()).toHaveLength(2);
    });

    it('turns a source off and on again, each recorded, the collection list following (AC1, AC2)', async () => {
      const source = data<AdminAllowedSource>(await send('POST', '/admin/sources', SOURCE));
      const url = `/admin/sources/${String(source.id)}/enabled`;
      const off = await send('PUT', url, { enabled: false });
      expect(data<AdminAllowedSource>(off)).toMatchObject({
        enabled: false,
        collection: 'disabled',
      });
      expect(await readCollectionSources(t.db)).toEqual([]);
      // Off again: nothing recorded.
      expect((await send('PUT', url, { enabled: false })).statusCode).toBe(200);
      const on = await send('PUT', url, { enabled: true });
      expect(data<AdminAllowedSource>(on)).toMatchObject({
        enabled: true,
        collection: 'collected',
      });
      expect((await readCollectionSources(t.db)).map((row) => row.id)).toEqual([source.id]);
      expect((await records()).map((row) => [row.type, row.payload])).toEqual([
        ['allowed_source_create', expect.anything()],
        ['allowed_source_disable', { before: { enabled: true }, after: { enabled: false } }],
        ['allowed_source_enable', { before: { enabled: false }, after: { enabled: true } }],
      ]);
    });

    it("refuses an address off the source's host or carrying a key, and records nothing (I-8)", async () => {
      const refusedOn = (res: { statusCode: number; json: <U>() => U }, message: string) => {
        expect(res.statusCode).toBe(400);
        expect(errorOf(res)).toMatchObject({
          code: 'VALIDATION_ERROR',
          details: [{ path: ['feedUrl'], message }],
        });
      };
      const offDomain = ALLOWED_SOURCE_REFUSALS.feedUrlOffDomain.message;
      refusedOn(
        await send('POST', '/admin/sources', { ...SOURCE, feedUrl: 'https://other.example/rss' }),
        offDomain,
      );
      refusedOn(
        await send('POST', '/admin/sources', {
          ...SOURCE,
          feedUrl: 'https://www.bok.or.kr/api?serviceKey=secret',
        }),
        FEED_URL_CREDENTIAL_REFUSAL,
      );
      const source = data<AdminAllowedSource>(await send('POST', '/admin/sources', SOURCE));
      const { domain: _domain, ...fields } = SOURCE;
      refusedOn(
        await send('PUT', `/admin/sources/${String(source.id)}`, {
          ...fields,
          feedUrl: 'https://notbok.or.kr/rss',
        }),
        offDomain,
      );
      refusedOn(
        await send('PUT', `/admin/sources/${String(source.id)}`, {
          ...fields,
          feedUrl: 'https://user:pass@www.bok.or.kr/rss',
        }),
        FEED_URL_CREDENTIAL_REFUSAL,
      );
      // A host under the domain is the source's own.
      const sub = await send('PUT', `/admin/sources/${String(source.id)}`, {
        ...fields,
        feedUrl: 'https://news.bok.or.kr/rss',
      });
      expect(data<AdminAllowedSource>(sub)).toMatchObject({
        feedUrl: 'https://news.bok.or.kr/rss',
      });
      expect((await records()).map((row) => row.type)).toEqual([
        'allowed_source_create',
        'allowed_source_update',
      ]);
    });

    it('lists a press outlet as outside M15-Q3, and keeps one wire service on (I-16)', async () => {
      const press = data<AdminAllowedSource>(
        await send('POST', '/admin/sources', {
          ...SOURCE,
          name: '어느 일간지',
          kind: 'press',
          domain: 'daily.co.kr',
          feedUrl: 'https://daily.co.kr/rss',
        }),
      );
      expect(press).toMatchObject({ enabled: true, collection: 'outside_q3' });
      const wire = {
        ...SOURCE,
        name: '연합뉴스',
        kind: 'wire',
        domain: 'yna.co.kr',
        feedUrl: 'https://www.yna.co.kr/rss/news.xml',
        nightCollection: false,
        expectedIntervalMinutes: 60,
      };
      const yna = data<AdminAllowedSource>(await send('POST', '/admin/sources', wire));
      expect(yna).toMatchObject({ enabled: true, collection: 'collected' });
      expect((await readCollectionSources(t.db)).map((row) => row.domain)).toEqual(['yna.co.kr']);

      // A second wire service while 연합뉴스 is on: refused, naming the kind — added, made one by
      // an edit, or turned on.
      const wireTaken = [ALLOWED_SOURCE_REFUSALS.wireTaken].map(({ field, message }) => ({
        path: [field],
        message,
      }));
      const second = await send('POST', '/admin/sources', {
        ...wire,
        name: '뉴시스',
        domain: 'newsis.com',
        feedUrl: null,
      });
      expect(second.statusCode).toBe(400);
      expect(errorOf(second)).toMatchObject({ code: 'VALIDATION_ERROR', details: wireTaken });
      const { domain: _domain, ...pressFields } = { ...SOURCE, name: '어느 일간지' };
      const made = await send('PUT', `/admin/sources/${String(press.id)}`, {
        ...pressFields,
        kind: 'wire',
        feedUrl: 'https://daily.co.kr/rss',
      });
      expect(made.statusCode).toBe(400);
      expect(errorOf(made)).toMatchObject({ details: wireTaken });
      await send('PUT', `/admin/sources/${String(yna.id)}/enabled`, { enabled: false });
      const asWire = await send('PUT', `/admin/sources/${String(press.id)}`, {
        ...pressFields,
        kind: 'wire',
        feedUrl: 'https://daily.co.kr/rss',
      });
      expect(data<AdminAllowedSource>(asWire)).toMatchObject({
        kind: 'wire',
        collection: 'collected',
      });
      const on = await send('PUT', `/admin/sources/${String(yna.id)}/enabled`, { enabled: true });
      expect(on.statusCode).toBe(400);
      expect(errorOf(on)).toMatchObject({ details: wireTaken });
      expect((await readCollectionSources(t.db)).map((row) => row.domain)).toEqual(['daily.co.kr']);
      expect((await records()).map((row) => row.type)).toEqual([
        'allowed_source_create',
        'allowed_source_create',
        'allowed_source_disable',
        'allowed_source_update',
      ]);
    });

    it('lists the suggested sources turned off with no admin, until one is turned on (AC3)', async () => {
      await t.db.insert(schema.allowedSources).values({
        name: '연합뉴스',
        kind: 'wire',
        domain: 'yna.co.kr',
        expectedIntervalMinutes: 60,
        suggested: true,
      });
      const [row] = data<AdminAllowedSource[]>(await send('GET', '/admin/sources'));
      expect(row).toMatchObject({
        enabled: false,
        suggested: true,
        feedUrl: null,
        expectedIntervalMinutes: 60,
        collection: 'disabled',
        updatedBy: null,
      });
    });

    it('adds keywords, one per text case ignored, and records their category and switch', async () => {
      const politics = await createCategory(t.db, { nameKo: '정치' });
      const res = await send('POST', '/admin/interest-keywords', {
        keyword: ' 국정  감사 ',
        categoryId: politics.id,
      });
      expect(res.statusCode, res.body).toBe(201);
      const keyword = data<AdminInterestKeyword>(res);
      // Filed under a category the generator skips (자동 생성 허용 off): not collected (I-7).
      expect(keyword).toMatchObject({
        keyword: '국정 감사',
        category: { id: politics.id, nameKo: '정치' },
        enabled: true,
        collection: 'category_unused',
        updatedBy: { id: admin.id },
      });
      expect(await readCollectionKeywords(t.db)).toEqual([]);

      const dup = await send('POST', '/admin/interest-keywords', {
        keyword: '국정 감사',
        categoryId: null,
      });
      expect(errorOf(dup)).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: [{ path: ['keyword'], message: ALLOWED_SOURCE_REFUSALS.keywordTaken.message }],
      });
      const ai = data<AdminInterestKeyword>(
        await send('POST', '/admin/interest-keywords', { keyword: 'AI', categoryId: null }),
      );
      expect(
        (await send('POST', '/admin/interest-keywords', { keyword: 'ai', categoryId: null }))
          .statusCode,
      ).toBe(400);

      const id = String(keyword.id);
      const moved = await send('PUT', `/admin/interest-keywords/${id}/category`, {
        categoryId: null,
      });
      expect(data<AdminInterestKeyword>(moved)).toMatchObject({
        category: null,
        collection: 'collected',
      });
      await send('PUT', `/admin/interest-keywords/${id}/category`, { categoryId: null });
      await send('PUT', `/admin/interest-keywords/${String(ai.id)}/enabled`, { enabled: false });
      expect((await readCollectionKeywords(t.db)).map((row) => row.keyword)).toEqual(['국정 감사']);

      expect((await records()).map((row) => [row.type, row.targetId, row.payload])).toEqual([
        [
          'interest_keyword_create',
          id,
          { after: { keyword: '국정 감사', categoryId: politics.id, enabled: true } },
        ],
        [
          'interest_keyword_create',
          String(ai.id),
          { after: { keyword: 'AI', categoryId: null, enabled: true } },
        ],
        [
          'interest_keyword_update',
          id,
          { before: { categoryId: politics.id }, after: { categoryId: null } },
        ],
        [
          'interest_keyword_disable',
          String(ai.id),
          { before: { enabled: true }, after: { enabled: false } },
        ],
      ]);
      expect(
        data<AdminInterestKeyword[]>(await send('GET', '/admin/interest-keywords')).map(
          (row) => row.id,
        ),
      ).toEqual([keyword.id, ai.id]);
    });

    it('keeps members out and refuses a write for another account than the one on screen', async () => {
      expect((await send('GET', '/admin/sources', undefined, member)).statusCode).toBe(403);
      expect((await send('GET', '/admin/interest-keywords', undefined, member)).statusCode).toBe(
        403,
      );
      const foreign = await send('POST', '/admin/sources', SOURCE, admin, member.id);
      expect(foreign.statusCode).toBe(403);
      expect(errorOf(foreign).details?.map((detail) => detail.path)).toEqual([
        ['expectedAccountId'],
      ]);
      expect((await send('PUT', '/admin/sources/x/enabled', { enabled: true })).statusCode).toBe(
        400,
      );
      expect(await records()).toEqual([]);
    });
  },
);
