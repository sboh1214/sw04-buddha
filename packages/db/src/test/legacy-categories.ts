import {
  LEGACY_CATEGORY_SLUGS,
  LEGACY_SUBCATEGORY_SLUGS,
  type LegacyCategorySlug,
} from '@buddha/shared';
import type { Db } from '../client.js';
import { categories } from '../schema/index.js';

/**
 * The names the seed gave the legacy tree (ADR-0096, ADR-0209), the deployed site's until its
 * reset (M15-Q6): seven top-level categories and their 30 sub-categories. Nothing seeds it since
 * ADR-0231; a test builds it to stand for the deployed site's data.
 */
export const LEGACY_CATEGORY_NAMES = {
  economy: '경제',
  culture: '문화',
  entertainment: '엔터테인먼트',
  tech: '테크',
  weather: '날씨',
  politics: '정치',
  sports: '스포츠',
  housing: '주택',
  jobs: '일자리',
  fx: '환율',
  rates: '금리',
  prices: '물가',
  stocks: '증시',
  exports: '수출',
  books: '출판',
  exhibitions: '전시',
  performances: '공연',
  food: '음식',
  movies: '영화',
  music: '음악',
  tv: '방송',
  games: '게임',
  ai: 'AI',
  devices: '기기·통신',
  semiconductors: '반도체',
  space: '우주',
  temperature: '기온',
  rain: '강수',
  typhoons: '태풍',
  'air-quality': '대기질',
  assembly: '국회',
  government: '정부',
  diplomacy: '외교',
  baseball: '야구',
  football: '축구',
  basketball: '농구',
  volleyball: '배구',
} as const satisfies Record<
  LegacyCategorySlug | (typeof LEGACY_SUBCATEGORY_SLUGS)[LegacyCategorySlug][number],
  string
>;

/**
 * Inserts the legacy tree as the seed before ADR-0231 left it: the top level by tens in
 * LEGACY_CATEGORY_SLUGS' order, each parent's sub-categories by tens in theirs, every row shown,
 * 자동 생성 허용 off and no 범위 설명 (migration 0095's defaults). Returns the rows by slug.
 */
export async function insertLegacyCategoryTree(
  db: Db,
): Promise<Map<string, typeof categories.$inferSelect>> {
  const parents = await db
    .insert(categories)
    .values(
      LEGACY_CATEGORY_SLUGS.map((slug, index) => ({
        slug,
        nameKo: LEGACY_CATEGORY_NAMES[slug],
        sortOrder: (index + 1) * 10,
        parentId: null,
      })),
    )
    .returning();
  const bySlug = new Map(parents.map((row) => [row.slug, row]));
  const leaves = await db
    .insert(categories)
    .values(
      LEGACY_CATEGORY_SLUGS.flatMap((parent) =>
        LEGACY_SUBCATEGORY_SLUGS[parent].map((slug, index) => ({
          slug,
          nameKo: LEGACY_CATEGORY_NAMES[slug],
          sortOrder: (index + 1) * 10,
          parentId: bySlug.get(parent)!.id,
        })),
      ),
    )
    .returning();
  for (const row of leaves) bySlug.set(row.slug, row);
  return bySlug;
}
