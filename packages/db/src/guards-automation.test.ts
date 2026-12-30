/**
 * Guards of the automation's inputs that no feature test reaches, written past the library: a
 * category's 자동 생성 fields, 허용 출처, 관심 키워드 and 일정 담당 (drizzle/0007_automation_guards.sql,
 * 0008_privileges.sql and the schema's CHECKs).
 */
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  allowedSources,
  calendarEventAdmins,
  calendarEvents,
  categories,
  interestKeywords,
  profiles,
} from './schema/index.js';
import { createCategory, createUser } from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';

describe.skipIf(!hasTestDb())('automation guards (integration)', () => {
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

  it('starts a category off with no 범위 설명, which holds 200 characters at most', async () => {
    const category = await createCategory(t.db);
    expect(category).toMatchObject({ autoGenerationAllowed: false, scopeDescription: null });
    const describeScope = (scopeDescription: string) =>
      t.db
        .update(categories)
        .set({ autoGenerationAllowed: true, scopeDescription })
        .where(eq(categories.id, category.id));
    await describeScope('가'.repeat(200));
    await expect(describeScope('가'.repeat(201))).rejects.toMatchObject({
      cause: { code: '22001' },
    });
  });

  describe('허용 출처 and 관심 키워드 (ADR-0233)', () => {
    it('holds a source to its lists and bounds, one per address, and a keyword one per text', async () => {
      const admin = (await createUser(t.db, { role: 'admin' })).user.id;
      const insert = (values: Partial<typeof allowedSources.$inferInsert>) =>
        t.db.insert(allowedSources).values({
          name: '한국은행',
          kind: 'official',
          domain: 'bok.or.kr',
          expectedIntervalMinutes: 60,
          updatedBy: admin,
          ...values,
        });
      await insert({});
      const [row] = await t.db.select().from(allowedSources);
      // Off and an admin's own unless said otherwise; no night collection.
      expect(row).toMatchObject({ enabled: false, suggested: false, nightCollection: false });
      // A host holds one source with no address (I-4) …
      await expect(insert({ name: '다른 이름' })).rejects.toMatchObject({
        cause: { code: '23505', constraint: 'allowed_sources_domain_no_feed_key' },
      });
      // … and any number with one each: a gateway serving several bodies' APIs.
      const gateway = 'https://apis.data.go.kr';
      await insert({
        name: '기상청 단기예보',
        domain: 'apis.data.go.kr',
        feedUrl: `${gateway}/1360000/VilageFcstInfoService_2.0/getVilageFcst?serviceKey={key}`,
      });
      await insert({
        name: '에어코리아 대기오염정보',
        domain: 'apis.data.go.kr',
        feedUrl: `${gateway}/B552584/ArpltnInforInqireSvc/getCtprvnRltmMesureDnsty?serviceKey={key}`,
      });
      await insert({ name: '공공데이터포털', domain: 'apis.data.go.kr' });
      // One source per address, whatever its host says.
      await expect(
        insert({
          name: '정책브리핑',
          domain: 'korea.kr',
          feedUrl: 'https://korea.kr/rss/a.xml',
        }).then(() =>
          insert({
            name: '정책 둘',
            domain: 'news.korea.kr',
            feedUrl: 'https://korea.kr/rss/a.xml',
          }),
        ),
      ).rejects.toMatchObject({
        cause: { code: '23505', constraint: 'allowed_sources_feed_url_key' },
      });
      const refused: Partial<typeof allowedSources.$inferInsert>[] = [
        { domain: 'www.korea.kr' },
        { domain: 'Korea.kr' },
        { domain: 'localhost' },
        { domain: '127.0.0.1' },
        { domain: 'korea.kr/briefing' },
        { domain: 'a.kr', kind: 'blog' },
        { domain: 'c.kr', name: '  ' },
        { domain: 'd.kr', feedUrl: 'ftp://d.kr/feed' },
        { domain: 'e.kr', expectedIntervalMinutes: 14 },
        { domain: 'f.kr', expectedIntervalMinutes: 527041 },
      ];
      for (const values of refused) {
        await expect(insert(values), JSON.stringify(values)).rejects.toMatchObject({
          cause: { code: '23514' },
        });
      }
      await insert({ domain: 'xn--3e0b707e.kr', expectedIntervalMinutes: 527040 });
      await insert({ domain: 'ecos.bok.or.kr', feedUrl: 'HTTPS://ecos.bok.or.kr/api' });
      // M15-Q3 '통신사 1곳': any number of wire services listed, one of them on.
      await insert({ domain: 'yna.co.kr', kind: 'wire', enabled: true });
      await insert({ domain: 'newsis.com', kind: 'wire' });
      await expect(
        insert({ domain: 'news1.kr', kind: 'wire', enabled: true }),
      ).rejects.toMatchObject({
        cause: { code: '23505', constraint: 'allowed_sources_one_wire_on' },
      });
      await insert({ domain: 'daily.co.kr', kind: 'press', enabled: true });

      await t.db.insert(interestKeywords).values({ keyword: 'AI' });
      await expect(t.db.insert(interestKeywords).values({ keyword: 'ai' })).rejects.toMatchObject({
        cause: { code: '23505', constraint: 'interest_keywords_keyword_key' },
      });
      await expect(t.db.insert(interestKeywords).values({ keyword: ' ' })).rejects.toMatchObject({
        cause: { code: '23514' },
      });
    });

    it('lets the app change what an edit or a switch writes, never a domain or a text, and never remove a row', async () => {
      await t.db.insert(allowedSources).values({
        name: '연합뉴스',
        kind: 'wire',
        domain: 'yna.co.kr',
        expectedIntervalMinutes: 60,
      });
      await t.db.insert(interestKeywords).values({ keyword: '수능' });
      await t.db.execute(sql`UPDATE allowed_sources SET enabled = true, name = '연합뉴스 전체',
        kind = 'wire', feed_url = 'https://www.yna.co.kr/rss/news.xml',
        category_id = NULL, night_collection = false, expected_interval_minutes = 30,
        updated_by = NULL, updated_at = now()`);
      await t.db.execute(sql`UPDATE interest_keywords SET enabled = true, category_id = NULL,
        updated_by = NULL, updated_at = now()`);
      // FOR NO KEY UPDATE, as the API locks a row before it writes it.
      await t.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT id FROM allowed_sources FOR NO KEY UPDATE`);
        await tx.execute(sql`SELECT id FROM interest_keywords FOR NO KEY UPDATE`);
      });
      for (const write of [
        `UPDATE allowed_sources SET domain = 'yonhapnews.co.kr'`,
        'UPDATE allowed_sources SET suggested = true',
        'UPDATE allowed_sources SET created_at = now()',
        'UPDATE allowed_sources SET id = id + 1',
        `UPDATE interest_keywords SET keyword = '수학능력시험'`,
        'UPDATE interest_keywords SET created_at = now()',
        'DELETE FROM allowed_sources',
        'DELETE FROM interest_keywords',
      ]) {
        await expect(t.db.execute(sql.raw(write)), write).rejects.toMatchObject({
          cause: { code: '42501' },
        });
      }
    });
  });

  describe('일정 담당 (calendar_check_assignment, calendar_require_assignee, ADR-0239)', () => {
    async function fixture() {
      const admin = (await createUser(t.db, { role: 'admin' })).user.id;
      const category = await createCategory(t.db);
      const values = {
        title: '수능',
        categoryId: category.id,
        updatedBy: admin,
        keywords: ['교육부'],
        respondFrom: new Date('2027-11-03T14:30:00Z'),
        startsAt: new Date('2027-11-17T14:30:00Z'),
        endsAt: new Date('2027-11-17T15:30:00Z'),
      };
      const create = (adminId: string) =>
        t.db.transaction(async (tx) => {
          const [event] = await tx.insert(calendarEvents).values(values).returning();
          await tx.insert(calendarEventAdmins).values({ eventId: event!.id, adminId });
          return event!.id;
        });
      return { values, admin, create };
    }

    it('requires an actual admin at write time and at least one link when the transaction commits', async () => {
      const { values, create } = await fixture();
      const member = (await createUser(t.db)).user.id;
      await expect(create(member)).rejects.toThrow();
      await expect(t.db.insert(calendarEvents).values(values)).rejects.toThrow();
      expect(await t.db.select().from(calendarEvents)).toEqual([]);
    });

    it('allows replacing duty in one transaction, rejects an empty assignment and preserves the event', async () => {
      const { values, admin, create } = await fixture();
      const id = await create(admin);
      const next = (await createUser(t.db, { role: 'admin' })).user.id;
      await t.db.transaction(async (tx) => {
        await tx.delete(calendarEventAdmins).where(eq(calendarEventAdmins.eventId, id));
        await tx.insert(calendarEventAdmins).values({ eventId: id, adminId: next });
      });
      await expect(t.db.delete(calendarEventAdmins)).rejects.toThrow();
      await expect(t.db.update(calendarEvents).set({ endsAt: values.startsAt })).rejects.toThrow();
      await expect(t.db.delete(calendarEvents)).rejects.toThrow();
      expect(await t.db.select().from(calendarEventAdmins)).toEqual([
        { eventId: id, adminId: next },
      ]);
      expect(await t.db.select().from(calendarEvents)).toMatchObject([{ ...values, id }]);
    });

    it('prevents two repeatable-read snapshots from removing the last two admins', async () => {
      const { admin, create } = await fixture();
      const eventId = await create(admin);
      const other = (await createUser(t.db, { role: 'admin' })).user.id;
      await t.db.insert(calendarEventAdmins).values({ eventId, adminId: other });
      const isolation = { isolationLevel: 'repeatable read' } as const;
      const staleRemoval = t.db.transaction(async (tx) => {
        expect(await tx.select().from(calendarEventAdmins)).toHaveLength(2);
        await t.db.transaction(async (concurrent) => {
          await concurrent
            .delete(calendarEventAdmins)
            .where(eq(calendarEventAdmins.adminId, other));
        }, isolation);
        await tx.delete(calendarEventAdmins).where(eq(calendarEventAdmins.adminId, admin));
      }, isolation);
      await expect(staleRemoval).rejects.toMatchObject({ cause: { code: '40001' } });
      expect(await t.db.select().from(calendarEventAdmins)).toEqual([{ eventId, adminId: admin }]);
    });

    it('rejects a repeatable-read assignment from a snapshot taken before a revocation', async () => {
      const { admin, create } = await fixture();
      const eventId = await create(admin);
      const other = (await createUser(t.db, { role: 'admin' })).user.id;
      const staleAssignment = t.db.transaction(
        async (tx) => {
          const [snapshot] = await tx.select().from(profiles).where(eq(profiles.userId, other));
          expect(snapshot?.role).toBe('admin');
          await t.db.update(profiles).set({ role: 'user' }).where(eq(profiles.userId, other));
          await tx.insert(calendarEventAdmins).values({ eventId, adminId: other });
        },
        { isolationLevel: 'repeatable read' },
      );
      await expect(staleAssignment).rejects.toMatchObject({ cause: { code: '40001' } });
      expect(await t.db.select().from(calendarEventAdmins)).toEqual([{ eventId, adminId: admin }]);
    });

    it('does not prevent a role revocation or grant an exemption on the next assignment', async () => {
      const { admin, create } = await fixture();
      await create(admin);
      await t.db.update(profiles).set({ role: 'user' }).where(eq(profiles.userId, admin));
      await expect(create(admin)).rejects.toThrow();
      expect(await t.db.select().from(calendarEvents)).toHaveLength(1);
    });
  });
});
