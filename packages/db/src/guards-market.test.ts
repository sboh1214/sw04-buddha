/**
 * Guards of a market's own rows that no feature test reaches, written past the library: the 내용
 * 버전, the version items after the open, 배경 링크, the 담당 관리자, 자동 검증 기록 and 주제
 * (drizzle/0003_market_guards.sql and the schema's CHECKs).
 */
import {
  isBackgroundLink,
  MARKET_VALIDATION_CHECKS,
  RULE_VERSION_ITEMS,
  validationSeverity,
} from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { allowRuleSupplement } from './market-rules-content.js';
import {
  marketRuleVersions,
  markets,
  marketValidationRuns,
  profiles,
  themeMarkets,
  themes,
} from './schema/index.js';
import {
  createMarket,
  createMarketInReview,
  createOpenedMarket,
  createScheduledMarket,
  createTheme,
  createThemeMarket,
  createUser,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';

/** What a trigger of these guards raises, by its message. */
const integrity = (message: RegExp) => ({
  cause: { code: '23000', message: expect.stringMatching(message) as unknown },
});
const CHECK_VIOLATION = { cause: { code: '23514' } };
const DENIED = { cause: { code: '42501' } };

/** A run's checks: every check of the list, `failing` failed. */
const checksOf = (failing: readonly string[] = []) =>
  MARKET_VALIDATION_CHECKS.map((check) => ({
    check,
    severity: validationSeverity(check),
    passed: !failing.includes(check),
    details: failing.includes(check) ? ['x'] : [],
  }));

describe.skipIf(!hasTestDb())('market guards (integration)', () => {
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

  describe('the 내용 버전 (markets_keep_content_version, ADR-0226)', () => {
    const MESSAGE = /the version goes one up, on a draft or in review only/;
    const set = (id: string, contentVersion: number) =>
      t.db.update(markets).set({ contentVersion }).where(eq(markets.id, id));
    const refused = (id: string, version: number) =>
      expect(set(id, version), String(version)).rejects.toMatchObject(integrity(MESSAGE));
    const asOwner = (id: string, version: number) =>
      t.asOwner('UPDATE markets SET content_version = $2 WHERE id = $1', [id, version]);

    it('goes one up on a draft or in REVIEW, never back nor by two, whoever writes', async () => {
      const draft = await createMarket(t.db, { status: 'draft' });
      const { market: review } = await createMarketInReview(t.db);
      for (const market of [draft, review]) {
        const version = market.contentVersion;
        await refused(market.id, version + 2);
        await refused(market.id, version - 1);
        await set(market.id, version + 1);
        // The same value is no change; back to an older one is.
        await set(market.id, version + 1);
        await refused(market.id, version);
        await expect(asOwner(market.id, version + 3)).rejects.toThrow(MESSAGE);
        await expect(asOwner(market.id, version + 2)).resolves.toMatchObject({ rowCount: 1 });
      }
    });

    it('never changes once SCHEDULED or OPEN, whoever writes', async () => {
      const { market: scheduled } = await createScheduledMarket(t.db);
      const { market: opened } = await createOpenedMarket(t.db);
      for (const { id, contentVersion } of [scheduled, opened]) {
        await refused(id, contentVersion + 1);
        await expect(asOwner(id, contentVersion + 1)).rejects.toThrow(MESSAGE);
      }
    });
  });

  describe('the version items after the open (markets_keep_rule_version, ADR-0221, ADR-0222)', () => {
    it('change under a supplement’s setting only', async () => {
      const { market } = await createOpenedMarket(t.db);
      const [v1] = await t.db
        .select()
        .from(marketRuleVersions)
        .where(eq(marketRuleVersions.marketId, market.id));
      expect(Object.keys(v1!.content).sort()).toEqual([...RULE_VERSION_ITEMS].sort());
      const other = {
        yesExplanation: '바뀐 설명',
        noExplanation: '바뀐 설명',
        judgementAsOf: '다른 시점',
        backgroundLinks: ['https://example.com/other'],
      };
      const write = (set: Partial<typeof other>) =>
        t.db.update(markets).set(set).where(eq(markets.id, market.id));
      for (const [item, value] of Object.entries(other)) {
        await expect(write({ [item]: value }), item).rejects.toMatchObject(
          integrity(/its rules change by an approved supplement only/),
        );
      }
      // The same value is no change.
      await write({
        judgementAsOf: market.judgementAsOf,
        backgroundLinks: market.backgroundLinks,
      });
      await t.db.transaction(async (tx) => {
        await allowRuleSupplement(tx, market.id);
        await tx.update(markets).set(other).where(eq(markets.id, market.id));
      });
      const [row] = await t.db.select().from(markets).where(eq(markets.id, market.id));
      expect(row).toMatchObject(other);
    });

    it('are all in a version’s content: one without an item is refused', async () => {
      const { market } = await createOpenedMarket(t.db);
      const [v1] = await t.db
        .select()
        .from(marketRuleVersions)
        .where(eq(marketRuleVersions.marketId, market.id));
      const { delayHandling: _delay, ...missing } = v1!.content;
      const other = await createMarket(t.db, { status: 'draft', categoryId: market.categoryId });
      const insert = (content: object) =>
        t.asOwner(
          `INSERT INTO market_rule_versions (market_id, version, content, created_at)
           VALUES ($1, 1, $2::jsonb, now())`,
          [other.id, JSON.stringify(content)],
        );
      await expect(insert(missing)).rejects.toThrow(/market_rule_versions_content_check/);
      await expect(insert(v1!.content)).resolves.toMatchObject({ rowCount: 1 });
    });
  });

  describe('배경 링크 (markets_background_links_check)', () => {
    it('stores only up to five http(s) addresses without credentials', async () => {
      const market = await createMarket(t.db, { status: 'draft' });
      const write = (value: unknown) =>
        t.asOwner('UPDATE markets SET background_links = $2::jsonb WHERE id = $1', [
          market.id,
          JSON.stringify(value),
        ]);
      for (const value of [
        [],
        ['https://example.com/a', 'HTTP://EXAMPLE.COM'],
        ['https://example.com/a?b=c@d#e'],
        Array.from({ length: 5 }, (_, i) => `https://example.com/${i}`),
      ]) {
        await expect(write(value), JSON.stringify(value)).resolves.toMatchObject({ rowCount: 1 });
      }
      for (const value of [
        ['javascript:alert(1)'],
        ['data:text/html,x'],
        ['//example.com/a'],
        ['https://user:pass@example.com/'],
        ['https://user@example.com/'],
        ['https://exa mple.com/'],
        ['https://example.com/a\nb'],
        [1],
        [null],
        { url: 'https://example.com' },
        'https://example.com',
        Array.from({ length: 6 }, (_, i) => `https://example.com/${i}`),
      ]) {
        await expect(write(value), JSON.stringify(value)).rejects.toMatchObject({ code: '23514' });
      }
    });

    it('refuses no link the API takes: the API refuses every character the CHECK does', async () => {
      // The CHECK's [:space:] and [:cntrl:] follow the database's locale: under en_US.utf8, as here
      // and in production, C1, U+2000–U+200A, U+2028/2029, U+205F and U+3000 too. A link the API
      // took with one of them inside would fail the write with 23514, a 500 (ADR-0222 decision 3).
      // Every code point, in the path and in the host, read through the CHECK's own expression.
      const {
        rows: [constraint],
      } = await t.asOwner<{ expr: string }>(
        `SELECT pg_get_expr(conbin, conrelid) AS expr FROM pg_constraint
         WHERE conname = 'markets_background_links_check'`,
      );
      for (const [before, after] of [
        ['https://example.com/a', 'b'],
        ['https://exa', 'mple.com/'],
      ] as const) {
        const { rows } = await t.asOwner<{ cp: number }>(
          `SELECT cp FROM generate_series(1, 1114111) AS cp
           CROSS JOIN LATERAL (
             SELECT jsonb_build_array($1::text || chr(cp) || $2::text) AS background_links
           ) AS probe
           WHERE cp NOT BETWEEN 55296 AND 57343 AND NOT (${constraint!.expr})
           ORDER BY cp`,
          [before, after],
        );
        const refused = rows.map((row) => row.cp);
        expect(refused).toEqual(expect.arrayContaining([0x09, 0x0a, 0x20, 0x7f]));
        const taken = refused.filter((cp) =>
          isBackgroundLink(`${before}${String.fromCodePoint(cp)}${after}`),
        );
        expect(taken.map((cp) => `U+${cp.toString(16).padStart(4, '0')}`)).toEqual([]);
      }
    });
  });

  describe('the 담당 관리자 (markets_assigned_admin_is_admin, ADR-0222)', () => {
    const NOT_ADMIN = integrity(/not an admin account/);

    it('is only an account that holds the admin role as it is named', async () => {
      const admin = (await createUser(t.db, { role: 'admin' })).user.id;
      const member = (await createUser(t.db)).user.id;
      // An INSERT naming a member, or no account at all, is refused; naming none is not.
      await expect(
        createMarket(t.db, { createdBy: admin, assignedAdminId: member }),
      ).rejects.toThrow();
      await expect(
        createMarket(t.db, { createdBy: admin, assignedAdminId: 'no-such-account' }),
      ).rejects.toThrow();
      const market = await createMarket(t.db, {
        createdBy: admin,
        status: 'draft',
        assignedAdminId: null,
      });
      expect(market.assignedAdminId).toBeNull();
      const set = (assignedAdminId: string | null) =>
        t.db.update(markets).set({ assignedAdminId }).where(eq(markets.id, market.id));
      await expect(set(member)).rejects.toMatchObject(NOT_ADMIN);
      await set(admin);
      // The role lost afterwards leaves the market as it is: another write passes, and so does the
      // same value again; a new naming of that account does not.
      await t.db.update(profiles).set({ role: 'user' }).where(eq(profiles.userId, admin));
      await t.db.update(markets).set({ title: '다른 제목' }).where(eq(markets.id, market.id));
      await set(admin);
      await set(null);
      await expect(set(admin)).rejects.toMatchObject(NOT_ADMIN);
    });

    it('is read from the real profiles, not from a session’s temporary table of that name', async () => {
      const admin = (await createUser(t.db, { role: 'admin' })).user.id;
      const member = (await createUser(t.db)).user.id;
      const market = await createMarket(t.db, {
        createdBy: admin,
        status: 'draft',
        assignedAdminId: null,
      });
      // buddha_app may create temporary tables, and pg_temp comes first on a session's own
      // search_path, so a guard that left it unpinned would read this table.
      await expect(
        t.db.transaction(async (tx) => {
          await tx.execute(
            sql`CREATE TEMP TABLE profiles (user_id text, role text, closed_at timestamptz)
                ON COMMIT DROP`,
          );
          await tx.execute(sql`INSERT INTO pg_temp.profiles VALUES (${member}, 'admin', NULL)`);
          await tx
            .update(markets)
            .set({ assignedAdminId: member })
            .where(eq(markets.id, market.id));
        }),
      ).rejects.toMatchObject(NOT_ADMIN);
      const [row] = await t.db.select().from(markets).where(eq(markets.id, market.id));
      expect(row?.assignedAdminId).toBeNull();
    });
  });

  describe('자동 검증 기록 (market_validation_runs, ADR-0224)', () => {
    async function fixture() {
      const admin = (await createUser(t.db, { role: 'admin' })).user.id;
      const market = await createMarket(t.db, { status: 'draft', createdBy: admin });
      return (values: Partial<typeof marketValidationRuns.$inferInsert> = {}) =>
        t.db.insert(marketValidationRuns).values({
          marketId: market.id,
          contentVersion: 1,
          occasion: 'submission',
          result: 'passed',
          checks: checksOf(),
          ranBy: admin,
          ...values,
        });
    }

    it('holds a run to its occasion: an approval with no error, its 경고 무시 사유 exactly', async () => {
      const run = await fixture();
      // A draft version and a submission are stored whatever they found; an approval passed or
      // with its reason.
      await run({ occasion: 'draft', result: 'errors', checks: checksOf(['requiredItems']) });
      await run();
      await run({ result: 'errors', checks: checksOf(['knownResultByDate']) });
      await run({ result: 'warnings', checks: checksOf(['exceptionCases']) });
      await run({ occasion: 'approval' });
      await run({
        occasion: 'approval',
        result: 'warnings',
        checks: checksOf(['titleComparison']),
        warningReason: '제목은 운영 관행대로 둔다',
      });
      for (const values of [
        { contentVersion: 0 },
        { occasion: 'opening' },
        { result: 'failed' },
        { checks: { requiredItems: [] } as never },
        // An approval with an error went through: never.
        { occasion: 'approval', result: 'errors' },
        // The reason: on an approval with warnings, and only there, never blank.
        { occasion: 'approval', result: 'warnings' },
        { occasion: 'approval', result: 'warnings', warningReason: '  ' },
        { occasion: 'approval', warningReason: '경고 없음' },
        { result: 'warnings', warningReason: '제출에는 사유가 없다' },
        { occasion: 'draft', result: 'warnings', warningReason: '초안에는 사유가 없다' },
      ]) {
        await expect(run(values), JSON.stringify(values)).rejects.toMatchObject(CHECK_VIOLATION);
      }
      await expect(run({ ranBy: 'no-such-account' })).rejects.toMatchObject({
        cause: { code: '23503' },
      });
    });

    it('is append-only for the app: a run is never changed or removed', async () => {
      const run = await fixture();
      await run();
      await expect(
        t.db.execute(sql`UPDATE market_validation_runs SET result = 'errors'`),
      ).rejects.toMatchObject(DENIED);
      await expect(t.db.execute(sql`DELETE FROM market_validation_runs`)).rejects.toMatchObject(
        DENIED,
      );
    });
  });

  it('holds a 주제 to both dates or neither, one representative per market and one per place', async () => {
    const admin = (await createUser(t.db, { role: 'admin' })).user.id;
    const theme = (values: Omit<Parameters<typeof createTheme>[1], 'createdBy'>) =>
      createTheme(t.db, { createdBy: admin, ...values });
    const refused = (constraint: string) => ({ cause: { constraint } });
    const dateless = await theme({ startDate: null, endDate: null });
    expect(dateless).toMatchObject({ startDate: null, endDate: null, featuredPosition: null });
    for (const half of [{ endDate: null }, { startDate: null }]) {
      await expect(theme(half)).rejects.toMatchObject(refused('themes_period_halves_check'));
    }
    const other = await theme({ featuredPosition: 1 });
    await expect(theme({ featuredPosition: 1 })).rejects.toMatchObject(
      refused('themes_featured_position_unique'),
    );
    await expect(theme({ featuredPosition: 0 })).rejects.toMatchObject(
      refused('themes_featured_position_check'),
    );
    await t.db.update(themes).set({ featuredPosition: 2 }).where(eq(themes.id, dateless.id));

    const { market } = await createOpenedMarket(t.db);
    const link = (themeId: string, representativeBy?: string) =>
      createThemeMarket(t.db, { themeId, marketId: market.id, createdBy: admin, representativeBy });
    await link(dateless.id, admin);
    await expect(link(other.id, admin)).rejects.toMatchObject(
      refused('theme_markets_representative_unique'),
    );
    // Not set, beside the set one: as many as the market's themes.
    await link(other.id);
    // Who and when together.
    await expect(
      t.db
        .update(themeMarkets)
        .set({ representativeBy: null })
        .where(eq(themeMarkets.themeId, dateless.id)),
    ).rejects.toMatchObject(refused('theme_markets_representative_check'));
  });

  it('keeps the column order of the indexes a list reads in, newest first', async () => {
    const { rows } = await t.db.execute<{ name: string; def: string }>(sql`
      SELECT indexname AS name, indexdef AS def FROM pg_indexes
      WHERE indexname IN ('position_settlements_user_id_settled_at_idx',
                          'market_news_market_id_published_at_idx')
      ORDER BY indexname`);
    expect(rows.map((row) => row.def.replace(/^.* USING /, ''))).toEqual([
      'btree (market_id, published_at DESC, created_at DESC, id DESC)',
      'btree (user_id, settled_at DESC, market_id DESC)',
    ]);
  });

  it('never deletes a validation run, a source or a keyword with the row it names', async () => {
    const { rows } = await t.db.execute<{ name: string; rule: string }>(sql`
      SELECT conname AS name, confdeltype::text AS rule FROM pg_constraint
      WHERE contype = 'f' AND conrelid::regclass::text IN
        ('market_validation_runs', 'allowed_sources', 'interest_keywords')`);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row, row.name).toMatchObject({ rule: 'r' });
  });
});
