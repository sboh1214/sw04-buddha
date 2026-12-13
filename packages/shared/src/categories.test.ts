import { describe, expect, it } from 'vitest';
import {
  CATEGORY_GROUP_MAX,
  CATEGORY_NAME_MAX,
  CATEGORY_SCOPE_DESCRIPTION_MAX,
  adminCategorySchema,
  categoryNameSchema,
  categoryScopeDescriptionSchema,
  SPORTS_CATEGORY_SLUG,
  createCategoryBodySchema,
  isSportsCategory,
  newCategorySlugSchema,
  reorderCategoriesBodySchema,
  setCategoryAutoGenerationBodySchema,
  setCategoryScopeDescriptionBodySchema,
} from './categories.js';
import { CATEGORY_SLUGS, LEGACY_CATEGORY_SLUGS, LEGACY_SUBCATEGORY_SLUGS } from './enums.js';

/** Every slug of the legacy tree (the deployed site's until its reset), on either level. */
const LEGACY_SLUGS: readonly string[] = [
  ...LEGACY_CATEGORY_SLUGS,
  ...Object.values(LEGACY_SUBCATEGORY_SLUGS).flat(),
];

describe('admin category bodies (#17)', () => {
  it('takes the seed’s slug shape, and an operator’s new slug too (D10)', () => {
    for (const slug of [
      ...CATEGORY_SLUGS,
      ...LEGACY_SLUGS,
      'elections',
      'esports',
      'k-league',
      'f1',
    ]) {
      expect(newCategorySlugSchema.safeParse(slug).success, slug).toBe(true);
    }
    for (const slug of ['a', 'Sports', 'k_league', '-x', 'x-', 'a--b', '스포츠', 'x'.repeat(33)]) {
      expect(newCategorySlugSchema.safeParse(slug).success, slug).toBe(false);
    }
  });

  it('normalises a name and bounds it', () => {
    expect(categoryNameSchema.parse('  국내   야구 ')).toBe('국내 야구');
    expect(categoryNameSchema.safeParse('   ').success).toBe(false);
    expect(categoryNameSchema.safeParse('가'.repeat(CATEGORY_NAME_MAX + 1)).success).toBe(false);
  });

  it('makes a top-level category with a null parent and names the admin on screen', () => {
    expect(
      createCategoryBodySchema.parse({
        slug: 'sports',
        nameKo: '스포츠',
        parentId: null,
        expectedAccountId: 'admin-1',
      }),
    ).toEqual({ slug: 'sports', nameKo: '스포츠', parentId: null, expectedAccountId: 'admin-1' });
    expect(
      createCategoryBodySchema.safeParse({
        slug: 'sports',
        nameKo: '스포츠',
        expectedAccountId: 'a',
      }).success,
    ).toBe(false);
  });

  it('lets a reorder name a full group and no more (CATEGORY_GROUP_MAX)', () => {
    const ids = Array.from({ length: CATEGORY_GROUP_MAX }, (_, i) => i + 1);
    const body = { parentId: null, expectedAccountId: 'admin-1' };
    expect(reorderCategoriesBodySchema.safeParse({ ...body, ids }).success).toBe(true);
    expect(
      reorderCategoriesBodySchema.safeParse({ ...body, ids: [...ids, CATEGORY_GROUP_MAX + 1] })
        .success,
    ).toBe(false);
  });

  it('refuses a reorder that repeats an id', () => {
    const body = { parentId: null, ids: [1, 2, 3], expectedAccountId: 'admin-1' };
    expect(reorderCategoriesBodySchema.safeParse(body).success).toBe(true);
    expect(reorderCategoriesBodySchema.safeParse({ ...body, ids: [1, 2, 1] }).success).toBe(false);
    expect(reorderCategoriesBodySchema.safeParse({ ...body, ids: [] }).success).toBe(false);
  });
});

describe('자동 생성 허용 and 범위 설명 (#407, ADR-0229)', () => {
  it('normalises a 범위 설명 to one line, bounds it, and reads a blank one as none', () => {
    expect(categoryScopeDescriptionSchema.parse('  선거,  정책 발표,\n법안 처리 ')).toBe(
      '선거, 정책 발표, 법안 처리',
    );
    expect(categoryScopeDescriptionSchema.parse('   ')).toBeNull();
    expect(categoryScopeDescriptionSchema.parse('')).toBeNull();
    expect(categoryScopeDescriptionSchema.parse(null)).toBeNull();
    // The bound is on the stored text: inner whitespace is folded before it is counted.
    const longest = '가'.repeat(CATEGORY_SCOPE_DESCRIPTION_MAX);
    expect(categoryScopeDescriptionSchema.parse(` ${longest} `)).toBe(longest);
    expect(categoryScopeDescriptionSchema.safeParse(`${longest}나`).success).toBe(false);
    expect(categoryScopeDescriptionSchema.safeParse(1).success).toBe(false);
  });

  it('takes the flag as a boolean and the 범위 설명 as text or null, naming the admin on screen', () => {
    expect(
      setCategoryAutoGenerationBodySchema.parse({ allowed: true, expectedAccountId: 'admin-1' }),
    ).toEqual({ allowed: true, expectedAccountId: 'admin-1' });
    for (const allowed of ['true', 1, null, undefined]) {
      expect(
        setCategoryAutoGenerationBodySchema.safeParse({ allowed, expectedAccountId: 'admin-1' })
          .success,
        String(allowed),
      ).toBe(false);
    }
    expect(
      setCategoryAutoGenerationBodySchema.safeParse({ allowed: false }).success,
      'the admin on screen is required',
    ).toBe(false);
    expect(
      setCategoryScopeDescriptionBodySchema.parse({
        scopeDescription: ' AI, 기술 발표 ',
        expectedAccountId: 'admin-1',
      }),
    ).toEqual({ scopeDescription: 'AI, 기술 발표', expectedAccountId: 'admin-1' });
    expect(
      setCategoryScopeDescriptionBodySchema.parse({
        scopeDescription: null,
        expectedAccountId: 'admin-1',
      }),
    ).toEqual({ scopeDescription: null, expectedAccountId: 'admin-1' });
    expect(
      setCategoryScopeDescriptionBodySchema.safeParse({ expectedAccountId: 'admin-1' }).success,
      'the text is always sent, null to clear',
    ).toBe(false);
  });

  it('answers both on the admin row', () => {
    const row = {
      id: 1,
      slug: 'politics',
      nameKo: '정치',
      sortOrder: 10,
      parentId: null,
      isActive: true,
      marketCount: 0,
    };
    expect(adminCategorySchema.safeParse(row).success).toBe(false);
    expect(
      adminCategorySchema.parse({ ...row, autoGenerationAllowed: false, scopeDescription: null }),
    ).toMatchObject({ autoGenerationAllowed: false, scopeDescription: null });
  });

  it('knows sports by slug: the legacy tree’s sports category and every sub-category under it (M15-D1)', () => {
    // The legacy tree's (ADR-0209), the deployed site's until its reset; the seed's has none.
    expect(LEGACY_CATEGORY_SLUGS).toContain(SPORTS_CATEGORY_SLUG);
    expect(CATEGORY_SLUGS).not.toContain(SPORTS_CATEGORY_SLUG);
    expect(isSportsCategory(SPORTS_CATEGORY_SLUG, null)).toBe(true);
    for (const leaf of LEGACY_SUBCATEGORY_SLUGS.sports) {
      expect(isSportsCategory(leaf, SPORTS_CATEGORY_SLUG), leaf).toBe(true);
    }
    // Every other legacy category, on either level, is not.
    for (const top of LEGACY_CATEGORY_SLUGS.filter((slug) => slug !== SPORTS_CATEGORY_SLUG)) {
      expect(isSportsCategory(top, null), top).toBe(false);
      expect(isSportsCategory(top, undefined), top).toBe(false);
      for (const leaf of LEGACY_SUBCATEGORY_SLUGS[top]) {
        expect(isSportsCategory(leaf, top), leaf).toBe(false);
      }
    }
    // Nor is any of the seed's five (ADR-0231).
    for (const slug of CATEGORY_SLUGS) expect(isSportsCategory(slug, null), slug).toBe(false);
  });
});
