import { describe, expect, it } from 'vitest';
import { adminAccountActorSchema } from './admin-accounts.js';
import { ADMIN_ACTION_TYPES } from './enums.js';
import { findExcludedIdentifier, findExcludedText } from './guards/excluded.js';
import { findPrivateField } from './guards/private-data.js';
import { PUBLIC_MARKET_STATUSES, marketSummarySchema } from './market.js';
import {
  THEME_DATE_MAX,
  THEME_DATE_MIN,
  THEME_DATE_OUT_OF_RANGE,
  THEME_INTRO_MAX,
  THEME_LIST_STATUS_ORDER,
  THEME_NAME_MAX,
  THEME_NOTICE_BODY_MAX,
  THEME_NOTICE_TITLE_MAX,
  THEME_REFUSALS,
  THEME_RESULT_STATUSES,
  THEME_STATUSES,
  FEATURED_THEMES_MAX,
  adminFeaturedThemeSchema,
  adminThemeMarketSchema,
  createThemeBodySchema,
  createThemeNoticeBodySchema,
  koreanDateAt,
  linkThemeMarketBodySchema,
  themeListQuerySchema,
  themeNoticeSchema,
  themeResultSchema,
  themeSchema,
  themeSlugSchema,
  themeStatusAt,
  themeSummarySchema,
  featuredThemeShown,
  representativeThemeId,
  updateFeaturedThemesBodySchema,
  updateThemeBodySchema,
  updateThemeNoticeBodySchema,
} from './themes.js';

const ID = 'a1b2c3d4-0000-4000-8000-000000000001';

/** A period as the admin enters it (owner decision 2026-10-19): two Korean dates, both in it. */
const PERIOD = { startDate: '2026-10-20', endDate: '2026-11-03' };
/** The admin on screen, which every admin write on a theme names (ADR-0092). */
const account = { expectedAccountId: 'admin-1' } as const;

describe('koreanDateAt', () => {
  it('is the date in Korea: the UTC date until 15:00 UTC, the next one from then', () => {
    expect(koreanDateAt(Date.parse('2026-10-19T14:59:59.999Z'))).toBe('2026-10-19');
    expect(koreanDateAt(Date.parse('2026-10-19T15:00:00.000Z'))).toBe('2026-10-20');
    expect(koreanDateAt(new Date('2026-12-31T15:00:00.000Z'))).toBe('2027-01-01');
  });
});

describe('themeStatusAt (#81 진행 기간, owner decision 2026-10-19)', () => {
  it('is 예정 before the start date, 진행 중 through the end date, 종료 from the day after', () => {
    const at = (iso: string) => themeStatusAt(PERIOD, Date.parse(iso));
    expect(at('2026-10-19T23:59:59.999+09:00')).toBe('upcoming');
    expect(at('2026-10-20T00:00:00.000+09:00')).toBe('ongoing');
    expect(at('2026-11-03T23:59:59.999+09:00')).toBe('ongoing');
    expect(at('2026-11-04T00:00:00.000+09:00')).toBe('ended');
    expect(at('2027-01-01T00:00:00.000Z')).toBe('ended');
  });

  it('turns at the Korean midnight, which is 15:00 UTC the day before', () => {
    expect(themeStatusAt(PERIOD, new Date('2026-10-19T14:59:59.999Z'))).toBe('upcoming');
    expect(themeStatusAt(PERIOD, new Date('2026-10-19T15:00:00.000Z'))).toBe('ongoing');
    expect(themeStatusAt(PERIOD, new Date('2026-11-03T14:59:59.999Z'))).toBe('ongoing');
    expect(themeStatusAt(PERIOD, new Date('2026-11-03T15:00:00.000Z'))).toBe('ended');
  });

  it('has a one-day theme on for that Korean day only', () => {
    const oneDay = { startDate: '2026-10-20', endDate: '2026-10-20' };
    expect(themeStatusAt(oneDay, Date.parse('2026-10-19T23:59:59.999+09:00'))).toBe('upcoming');
    expect(themeStatusAt(oneDay, Date.parse('2026-10-20T12:00:00+09:00'))).toBe('ongoing');
    expect(themeStatusAt(oneDay, Date.parse('2026-10-21T00:00:00+09:00'))).toBe('ended');
  });

  it('has the three statuses in the order a period passes them, and the list another order', () => {
    expect(THEME_STATUSES).toEqual(['upcoming', 'ongoing', 'ended']);
    expect(THEME_LIST_STATUS_ORDER).toEqual(['ongoing', 'upcoming', 'ended']);
  });
});

describe('THEME_RESULT_STATUSES (#81 결과 목록)', () => {
  it('is 결과 확정·지급 중·지급 완료: the result is confirmed, never only provisional (#174)', () => {
    expect(THEME_RESULT_STATUSES).toEqual(['resolved', 'settling', 'settled']);
    const shown: readonly string[] = THEME_RESULT_STATUSES;
    expect(PUBLIC_MARKET_STATUSES.filter((status) => !shown.includes(status))).toEqual([
      'scheduled',
      'open',
      'paused',
      'closed',
      'provisional',
      'cancelled',
    ]);
  });
});

describe('createThemeBodySchema', () => {
  const body = {
    slug: '2026-election',
    name: ' 노벨상 주간 ',
    intro: '\n수상자를 맞히는 시장 모음\n',
    ...PERIOD,
    ...account,
  };

  it('takes an address, a name, an introduction and a period, trimmed at the ends', () => {
    expect(createThemeBodySchema.parse(body)).toEqual({
      slug: '2026-election',
      name: '노벨상 주간',
      intro: '수상자를 맞히는 시장 모음',
      ...PERIOD,
      ...account,
    });
    // Line breaks inside the introduction are kept.
    expect(createThemeBodySchema.parse({ ...body, intro: '첫 줄\n둘째 줄' }).intro).toBe(
      '첫 줄\n둘째 줄',
    );
  });

  it('requires every field, none blank, within its length (owner decision 2026-10-19)', () => {
    for (const key of [
      'slug',
      'name',
      'intro',
      'startDate',
      'endDate',
      'expectedAccountId',
    ] as const) {
      const rest: Record<string, string> = { ...body };
      delete rest[key];
      expect(createThemeBodySchema.safeParse(rest).success, key).toBe(false);
    }
    expect(createThemeBodySchema.safeParse({ ...body, name: '   ' }).success).toBe(false);
    expect(createThemeBodySchema.safeParse({ ...body, intro: '' }).success).toBe(false);
    expect(
      createThemeBodySchema.safeParse({ ...body, name: '가'.repeat(THEME_NAME_MAX) }).success,
    ).toBe(true);
    expect(
      createThemeBodySchema.safeParse({ ...body, name: '가'.repeat(THEME_NAME_MAX + 1) }).success,
    ).toBe(false);
    expect(
      createThemeBodySchema.safeParse({ ...body, intro: '가'.repeat(THEME_INTRO_MAX + 1) }).success,
    ).toBe(false);
  });

  it('takes a one-day period and refuses one that ends before it starts, naming endDate', () => {
    expect(createThemeBodySchema.safeParse({ ...body, endDate: body.startDate }).success).toBe(
      true,
    );
    const result = createThemeBodySchema.safeParse({ ...body, endDate: '2026-10-19' });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([['endDate']]);
  });

  it('takes calendar dates only: no time, no impossible day', () => {
    for (const startDate of ['2026-10-20T00:00:00Z', '2026-02-30', '20261020', '2026-10-2']) {
      expect(createThemeBodySchema.safeParse({ ...body, startDate }).success, startDate).toBe(
        false,
      );
    }
  });

  it('takes the dates from 2000-01-01 to 2100-12-31 and refuses others naming the field (owner decision 2026-10-19, second round)', () => {
    expect([THEME_DATE_MIN, THEME_DATE_MAX]).toEqual(['2000-01-01', '2100-12-31']);
    for (const period of [
      { startDate: THEME_DATE_MIN, endDate: THEME_DATE_MIN },
      { startDate: THEME_DATE_MIN, endDate: THEME_DATE_MAX },
      { startDate: THEME_DATE_MAX, endDate: THEME_DATE_MAX },
    ]) {
      expect(createThemeBodySchema.safeParse({ ...body, ...period }).success).toBe(true);
    }
    for (const [field, date] of [
      ['startDate', '1999-12-31'],
      ['startDate', '0000-01-01'],
      ['endDate', '2101-01-01'],
      ['endDate', '9999-12-31'],
    ] as const) {
      const result = createThemeBodySchema.safeParse({ ...body, ...PERIOD, [field]: date });
      expect(
        result.error?.issues.map((issue) => [issue.path, issue.message]),
        `${field} ${date}`,
      ).toContainEqual([[field], THEME_DATE_OUT_OF_RANGE]);
    }
    expect(THEME_DATE_OUT_OF_RANGE).toBe('must be between 2000-01-01 and 2100-12-31');
    // A malformed date is one issue, not a second one about the range — whatever its year: a
    // string of the right shape but no such day is no date to check the range of, nor to put in
    // order against the end (`2101-13-01` sorts after `PERIOD.endDate`).
    for (const field of ['startDate', 'endDate'] as const) {
      for (const date of ['', '2026-02-30', '2026-1-1', '1999-02-30', '2101-13-01', '9999-99-99']) {
        for (const result of [
          createThemeBodySchema.safeParse({ ...body, [field]: date }),
          updateThemeBodySchema.safeParse({ ...PERIOD, [field]: date, ...account }),
          updateThemeBodySchema.safeParse({ [field]: date, ...account }),
        ]) {
          const issues = result.error?.issues.map((issue) => [issue.path, issue.message]);
          expect(issues, `${field} ${date}`).toHaveLength(1);
          expect(issues?.[0]?.[0], `${field} ${date}`).toEqual([field]);
          expect(issues?.[0]?.[1], `${field} ${date}`).not.toBe(THEME_DATE_OUT_OF_RANGE);
        }
      }
    }
    // An edit is held to the same range, each half alone too.
    for (const [field, date] of [
      ['startDate', '1999-12-31'],
      ['startDate', '0000-01-01'],
      ['endDate', '2101-01-01'],
      ['endDate', '9999-12-31'],
    ] as const) {
      expect(
        updateThemeBodySchema
          .safeParse({ [field]: date, ...account })
          .error?.issues.map((issue) => [issue.path, issue.message]),
        `${field} ${date}`,
      ).toEqual([[[field], THEME_DATE_OUT_OF_RANGE]]);
    }
    expect(updateThemeBodySchema.safeParse({ startDate: THEME_DATE_MIN, ...account }).success).toBe(
      true,
    );
    expect(updateThemeBodySchema.safeParse({ endDate: THEME_DATE_MAX, ...account }).success).toBe(
      true,
    );
  });
});

describe('THEME_REFUSALS', () => {
  it('names markets when a publish has no public market: a draft does not count (owner decision 2026-10-19, second round)', () => {
    expect(THEME_REFUSALS.noPublicMarket).toEqual({
      field: 'markets',
      message: 'at least one public market (not a draft or under review) is required to publish',
    });
  });
});

describe('themeSlugSchema (owner decision 2026-10-19)', () => {
  it("is a market slug's alphabet: lower-case letters, digits, Korean syllables and -", () => {
    for (const slug of ['2026-election', '노벨상-주간', 'abc']) {
      expect(themeSlugSchema.safeParse(slug).success, slug).toBe(true);
    }
    for (const slug of ['ab', 'Election', 'a b', 'a_b', 'a'.repeat(81), ID]) {
      expect(themeSlugSchema.safeParse(slug).success, slug).toBe(false);
    }
  });
});

describe('updateThemeBodySchema', () => {
  it('takes any one field, and refuses an empty body', () => {
    expect(updateThemeBodySchema.parse({ name: '새 이름', ...account })).toEqual({
      name: '새 이름',
      ...account,
    });
    expect(updateThemeBodySchema.parse({ endDate: PERIOD.endDate, ...account })).toEqual({
      endDate: PERIOD.endDate,
      ...account,
    });
    expect(updateThemeBodySchema.parse({ slug: 'new-address', ...account })).toEqual({
      slug: 'new-address',
      ...account,
    });
    // The account is always there, so it is no field: a body of it alone is empty.
    const empty = updateThemeBodySchema.safeParse({ ...account });
    expect(empty.error?.issues.map((issue) => issue.message)).toEqual([
      'at least one field is required',
    ]);
  });

  it('requires the admin on screen (ADR-0092)', () => {
    expect(
      updateThemeBodySchema.safeParse({ name: '새 이름' }).error?.issues.map((issue) => issue.path),
    ).toEqual([['expectedAccountId']]);
  });

  it('checks the period when both halves come, naming endDate with the refusal the web reads', () => {
    const result = updateThemeBodySchema.safeParse({
      startDate: PERIOD.endDate,
      endDate: PERIOD.startDate,
      ...account,
    });
    expect(result.error?.issues.map((issue) => [issue.path, issue.message])).toEqual([
      [[THEME_REFUSALS.endBeforeStart.field], THEME_REFUSALS.endBeforeStart.message],
    ]);
  });
});

describe('notice bodies', () => {
  it('take a title and a plain-text body, both required to create, either to edit', () => {
    expect(
      createThemeNoticeBodySchema.parse({ title: ' 안내 ', body: '내용\n둘째 줄 ', ...account }),
    ).toEqual({ title: '안내', body: '내용\n둘째 줄', ...account });
    expect(createThemeNoticeBodySchema.safeParse({ title: '안내', ...account }).success).toBe(
      false,
    );
    expect(
      createThemeNoticeBodySchema.safeParse({ title: ' ', body: '내용', ...account }).success,
    ).toBe(false);
    expect(
      createThemeNoticeBodySchema.safeParse({
        title: '가'.repeat(THEME_NOTICE_TITLE_MAX + 1),
        body: '내용',
        ...account,
      }).success,
    ).toBe(false);
    expect(
      createThemeNoticeBodySchema.safeParse({
        title: '안내',
        body: '가'.repeat(THEME_NOTICE_BODY_MAX + 1),
        ...account,
      }).success,
    ).toBe(false);
    expect(updateThemeNoticeBodySchema.parse({ body: '고친 내용', ...account })).toEqual({
      body: '고친 내용',
      ...account,
    });
    expect(updateThemeNoticeBodySchema.safeParse({ ...account }).success).toBe(false);
  });

  it('name the admin on screen (ADR-0092)', () => {
    expect(createThemeNoticeBodySchema.safeParse({ title: '안내', body: '내용' }).success).toBe(
      false,
    );
    expect(updateThemeNoticeBodySchema.safeParse({ body: '고친 내용' }).success).toBe(false);
  });
});

describe('the other request shapes', () => {
  it('lists every status or one, a page at a time', () => {
    expect(themeListQuerySchema.parse({})).toEqual({ limit: 20 });
    expect(themeListQuerySchema.parse({ status: 'ongoing', limit: '5' })).toEqual({
      status: 'ongoing',
      limit: 5,
    });
    expect(themeListQuerySchema.safeParse({ status: 'open' }).success).toBe(false);
  });

  it('links one market by id, lower-cased on the way in', () => {
    expect(linkThemeMarketBodySchema.parse({ marketId: ID.toUpperCase(), ...account })).toEqual({
      marketId: ID,
      ...account,
    });
    expect(linkThemeMarketBodySchema.safeParse({ marketId: 'x', ...account }).success).toBe(false);
    expect(linkThemeMarketBodySchema.safeParse({ marketId: ID }).success).toBe(false);
  });
});

describe('the answers', () => {
  it('give the admin a market row with who linked it and when, its theme count and representative, nothing more', () => {
    const extra = Object.keys(adminThemeMarketSchema.shape).filter(
      (key) => !(key in marketSummarySchema.shape),
    );
    expect(extra.sort()).toEqual(['linkedAt', 'linkedBy', 'representative', 'themeCount']);
    expect(adminThemeMarketSchema.shape.linkedBy).toBe(adminAccountActorSchema);
  });

  it('mark a result a 판정 정정 made, and require the mark (#144, 144-5, 144-19 (가))', () => {
    const row = {
      marketId: '0b6c1f5e-6e0c-4b8f-9a3d-2f1e4c5d6a7b',
      slug: 'market-a',
      title: '시장 A',
      status: 'settled',
      result: 'NO',
      corrected: true,
      decidedAt: '2026-11-23T03:00:00.000Z',
    };
    expect(themeResultSchema.parse(row)).toEqual(row);
    const { corrected: _corrected, ...withoutMark } = row;
    expect(themeResultSchema.safeParse(withoutMark).success).toBe(false);
  });

  it('lists only public series fields and requires a public occurrence (#447)', () => {
    const id = 'a1b2c3d4-0000-4000-8000-00000000000a';
    const item = { id, name: '주간 금리', publicMarketCount: 1 };
    const list = themeSchema.shape.series;
    expect(list.parse([{ ...item, revision: 2, rule: {}, createdBy: id }])).toEqual([item]);
    expect(list.safeParse([{ ...item, publicMarketCount: 0 }]).success).toBe(false);
    expect(list.parse([])).toEqual([]);
  });

  it('carry nothing private and name no excluded feature in public (#113)', () => {
    const publicKeys = [
      ...Object.keys(themeSummarySchema.shape),
      ...Object.keys(themeSchema.shape),
      ...Object.keys(themeNoticeSchema.shape),
      ...Object.keys(themeResultSchema.shape),
    ];
    for (const key of publicKeys) {
      expect(findPrivateField(key), key).toEqual([]);
      expect(findExcludedIdentifier(key, 'api'), key).toEqual([]);
    }
    // No author on a public notice, no one's results: the page speaks for the operators.
    expect(Object.keys(themeNoticeSchema.shape).sort()).toEqual([
      'body',
      'createdAt',
      'editedAt',
      'id',
      'title',
    ]);
  });

  it('record each theme write as its own admin action type, all of them clean names', () => {
    const types = ADMIN_ACTION_TYPES.filter((type) => type.startsWith('theme_'));
    expect(types).toEqual([
      'theme_create',
      'theme_update',
      'theme_publish',
      'theme_unpublish',
      'theme_market_link',
      'theme_market_unlink',
      'theme_notice_create',
      'theme_notice_update',
      'theme_notice_hide',
      'theme_notice_show',
      'theme_market_representative',
      'theme_featured_order',
    ]);
    for (const type of types) {
      expect(type.length).toBeLessThanOrEqual(40); // admin_actions.type is varchar(40)
      expect(findExcludedIdentifier(type, 'storage'), type).toEqual([]);
    }
  });

  it('use the screen name 테마, which no excluded word holds', () => {
    expect(findExcludedText('테마 · 예정 · 진행 중 · 종료 · 결과 목록 · 공지')).toEqual([]);
  });
});

describe('주제 with no period (#409, ADR-0230)', () => {
  const body = { slug: 'topic-ai', name: 'AI', intro: 'AI 질문 모음', ...account };

  it('is 진행 중 at any time: started, and never ending (I-1)', () => {
    const none = { startDate: null, endDate: null };
    for (const at of [
      '2000-01-01T00:00:00Z',
      '2026-12-13T12:00:00+09:00',
      '2100-12-31T23:59:59Z',
    ]) {
      expect(themeStatusAt(none, Date.parse(at)), at).toBe('ongoing');
    }
  });

  it('is created with both dates absent or null, never one alone, naming the missing one', () => {
    expect(createThemeBodySchema.parse(body)).toEqual(body);
    expect(createThemeBodySchema.parse({ ...body, startDate: null, endDate: null })).toEqual({
      ...body,
      startDate: null,
      endDate: null,
    });
    for (const [period, missing] of [
      [{ startDate: PERIOD.startDate }, THEME_REFUSALS.endDateWithStart],
      [{ endDate: PERIOD.endDate }, THEME_REFUSALS.startDateWithEnd],
      [{ startDate: PERIOD.startDate, endDate: null }, THEME_REFUSALS.endDateWithStart],
      [{ startDate: null, endDate: PERIOD.endDate }, THEME_REFUSALS.startDateWithEnd],
    ] as const) {
      const result = createThemeBodySchema.safeParse({ ...body, ...period });
      expect(result.error?.issues.map((issue) => [issue.path, issue.message])).toEqual([
        [[missing.field], missing.message],
      ]);
    }
  });

  it('is edited to none with both nulls; one half alone is the service’s to check against the stored one', () => {
    expect(updateThemeBodySchema.parse({ startDate: null, endDate: null, ...account })).toEqual({
      startDate: null,
      endDate: null,
      ...account,
    });
    expect(updateThemeBodySchema.parse({ endDate: null, ...account })).toEqual({
      endDate: null,
      ...account,
    });
    const lone = updateThemeBodySchema.safeParse({
      startDate: null,
      endDate: PERIOD.endDate,
      ...account,
    });
    expect(lone.error?.issues.map((issue) => issue.path)).toEqual([['startDate']]);
  });
});

describe('대표 주제 (#409, M15-D3)', () => {
  const A = 'a1b2c3d4-0000-4000-8000-00000000000a';
  const B = 'a1b2c3d4-0000-4000-8000-00000000000b';

  it('is the set theme, else the one theme of a market in one, else none (I-4)', () => {
    expect(representativeThemeId([])).toBeNull();
    expect(representativeThemeId([{ themeId: A, representative: false }])).toBe(A);
    expect(
      representativeThemeId([
        { themeId: A, representative: false },
        { themeId: B, representative: false },
      ]),
    ).toBeNull();
    expect(
      representativeThemeId([
        { themeId: A, representative: false },
        { themeId: B, representative: true },
      ]),
    ).toBe(B);
  });
});

describe('추천 주제 순서 (#409, M15-D3)', () => {
  const A = 'A1B2C3D4-0000-4000-8000-00000000000A';
  const B = 'a1b2c3d4-0000-4000-8000-00000000000b';

  it('takes the whole order and the one read, ids once each, lower-cased, empty clearing it', () => {
    expect(
      updateFeaturedThemesBodySchema.parse({ themeIds: [A, B], expectedThemeIds: [], ...account }),
    ).toEqual({ themeIds: [A.toLowerCase(), B], expectedThemeIds: [], ...account });
    expect(
      updateFeaturedThemesBodySchema.safeParse({ themeIds: [], expectedThemeIds: [B], ...account })
        .success,
    ).toBe(true);
    expect(
      updateFeaturedThemesBodySchema.safeParse({
        themeIds: [B, B],
        expectedThemeIds: [],
        ...account,
      }).success,
    ).toBe(false);
    expect(updateFeaturedThemesBodySchema.safeParse({ themeIds: [B], ...account }).success).toBe(
      false,
    );
    const many = Array.from(
      { length: FEATURED_THEMES_MAX + 1 },
      (_, index) => `a1b2c3d4-0000-4000-8000-${String(index).padStart(12, '0')}`,
    );
    expect(
      updateFeaturedThemesBodySchema.safeParse({ themeIds: many, expectedThemeIds: [], ...account })
        .success,
    ).toBe(false);
    expect(
      updateFeaturedThemesBodySchema.safeParse({
        themeIds: many.slice(1),
        expectedThemeIds: [],
        ...account,
      }).success,
    ).toBe(true);
  });

  it('shows a theme of the order in public when it is published with a public market (I-5)', () => {
    const now = '2026-12-13T00:00:00.000Z';
    expect(featuredThemeShown({ publishedAt: now, publicMarketCount: 1 })).toBe(true);
    expect(featuredThemeShown({ publishedAt: now, publicMarketCount: 0 })).toBe(false);
    expect(featuredThemeShown({ publishedAt: null, publicMarketCount: 3 })).toBe(false);
  });

  it('names its answers and requests with no excluded word', () => {
    for (const key of [
      ...Object.keys(adminFeaturedThemeSchema.shape),
      ...Object.keys(updateFeaturedThemesBodySchema.shape),
      ...Object.keys(adminThemeMarketSchema.shape),
    ]) {
      expect(findExcludedIdentifier(key, 'api'), key).toEqual([]);
    }
    expect(findExcludedText('주제 · 대표 주제 · 추천 주제 순서 · 기간 없음')).toEqual([]);
  });
});
