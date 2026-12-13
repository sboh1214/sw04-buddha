// The seed's category tree (ADR-0231), apart from seed.ts — the CLI entry, which runs at import —
// so a test can read it.
import type { CategorySlug } from '@buddha/shared';

/** One row of the seed's tree: a top-level category with its two ADR-0229 values. */
export interface SeedCategory {
  slug: CategorySlug;
  nameKo: string;
  sortOrder: number;
  /** 자동 생성 허용 (#407): on for each of the five (#408). */
  autoGenerationAllowed: boolean;
  /** 범위 설명 (#407): the 주요 대상 column of N07 §2.1, as written there. */
  scopeDescription: string;
}

/**
 * The tree a fresh or reset database starts with (N07 §2.1, M15-D1; ADR-0231): the plan's five
 * top-level categories in its order, spaced by ten, and no sub-category — weather is the tag 날씨
 * under 사회·교육, and sports is left out. Each one has 자동 생성 허용 on and the plan's 주요 대상 as
 * its 범위 설명: nothing generates markets until the generator's own release setting says so
 * ('Claude 생성 켜기', #432 — 미정 means none, M15-D6). Four slugs are the legacy tree's
 * (`LEGACY_CATEGORY_SLUGS`) — 정치 became 정치·정책, 경제 경제·기업, 테크 과학·IT, 문화 문화·엔터 (with
 * 엔터테인먼트) — and 사회·교육 is new (`society`), so a `?category=` link to one of the four opens
 * the category that took it over. Initial data only: the seed inserts it into a database with no
 * category (`seedCategories` in seed.ts), and from then on the operators keep the tree on
 * `/admin/categories` (#17). Its slugs are CATEGORY_SLUGS in their order, and its names and
 * 범위 설명 the plan's (seed-categories.test.ts, with no database; seed.test.ts reads the tree the
 * seed inserts).
 */
export const SEED_CATEGORIES = [
  {
    slug: 'politics',
    nameKo: '정치·정책',
    sortOrder: 10,
    autoGenerationAllowed: true,
    scopeDescription: '선거, 정책 발표, 법안 처리, 공공기관 결정',
  },
  {
    slug: 'economy',
    nameKo: '경제·기업',
    sortOrder: 20,
    autoGenerationAllowed: true,
    scopeDescription: '경제지표, 기업 실적, 제품·사업 발표, 기업 인사',
  },
  {
    slug: 'society',
    nameKo: '사회·교육',
    sortOrder: 30,
    autoGenerationAllowed: true,
    scopeDescription: '수능, 입시, 교통, 주요 사회 일정',
  },
  {
    slug: 'tech',
    nameKo: '과학·IT',
    sortOrder: 40,
    autoGenerationAllowed: true,
    scopeDescription: 'AI, 기술 발표, 게임·기기 출시',
  },
  {
    slug: 'culture',
    nameKo: '문화·엔터',
    sortOrder: 50,
    autoGenerationAllowed: true,
    scopeDescription: '영화, 음악, 방송, 시상식',
  },
] as const satisfies readonly SeedCategory[];
