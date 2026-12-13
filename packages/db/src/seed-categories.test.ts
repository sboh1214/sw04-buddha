import {
  CATEGORY_SLUGS,
  categoryNameSchema,
  categoryScopeDescriptionSchema,
  isSportsCategory,
  newCategorySlugSchema,
} from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import { SEED_CATEGORIES } from './seed-categories.js';

/**
 * The seed's tree as data (ADR-0231; N07 §2.1, M15-D1), with no database: what the seed puts into
 * an empty tree is checked here on every run, and against a database in seed.test.ts (which skips
 * where no test database is configured). The shared CATEGORY_SLUGS that the seed markets, the web
 * palette and the e2e read is the same five in the same order.
 */
describe('SEED_CATEGORIES', () => {
  it("is CATEGORY_SLUGS one to one, in N07 §2.1's order, spaced by ten", () => {
    expect(SEED_CATEGORIES.map((category) => category.slug)).toEqual([...CATEGORY_SLUGS]);
    expect(SEED_CATEGORIES.map((category) => category.sortOrder)).toEqual([10, 20, 30, 40, 50]);
  });

  it("names each as N07 §2.1 does, with the plan's 주요 대상 as its 범위 설명, and turns it on", () => {
    expect(
      SEED_CATEGORIES.map(({ nameKo, scopeDescription, autoGenerationAllowed }) => ({
        nameKo,
        scopeDescription,
        autoGenerationAllowed,
      })),
    ).toEqual([
      {
        nameKo: '정치·정책',
        scopeDescription: '선거, 정책 발표, 법안 처리, 공공기관 결정',
        autoGenerationAllowed: true,
      },
      {
        nameKo: '경제·기업',
        scopeDescription: '경제지표, 기업 실적, 제품·사업 발표, 기업 인사',
        autoGenerationAllowed: true,
      },
      {
        nameKo: '사회·교육',
        scopeDescription: '수능, 입시, 교통, 주요 사회 일정',
        autoGenerationAllowed: true,
      },
      {
        nameKo: '과학·IT',
        scopeDescription: 'AI, 기술 발표, 게임·기기 출시',
        autoGenerationAllowed: true,
      },
      {
        nameKo: '문화·엔터',
        scopeDescription: '영화, 음악, 방송, 시상식',
        autoGenerationAllowed: true,
      },
    ]);
  });

  it('holds values the admin writes would store unchanged, and no sports or weather category', () => {
    for (const { slug, nameKo, scopeDescription } of SEED_CATEGORIES) {
      expect(newCategorySlugSchema.parse(slug), slug).toBe(slug);
      expect(categoryNameSchema.parse(nameKo), slug).toBe(nameKo);
      expect(categoryScopeDescriptionSchema.parse(scopeDescription), slug).toBe(scopeDescription);
      expect(isSportsCategory(slug, null), slug).toBe(false);
      expect(nameKo, slug).not.toMatch(/스포츠|날씨/);
    }
    expect(SEED_CATEGORIES.map((category) => category.slug)).not.toContain('weather');
  });
});
