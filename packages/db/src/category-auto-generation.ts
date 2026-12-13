import { SPORTS_CATEGORY_SLUG } from '@buddha/shared';
import { and, asc, eq, isNull, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Db } from './client.js';
import { categories } from './schema/index.js';

/** One category the automatic generator may file questions under (#407, ADR-0229). */
export interface AutoGenerationCategory {
  id: number;
  slug: string;
  nameKo: string;
  /** 범위 설명 (N07 §2.1 주요 대상), or null when the admin wrote none. */
  scopeDescription: string | null;
}

/** A reader on the pool or inside a caller's transaction. */
type Reader = Pick<Db, 'select'>;

/**
 * 자동 생성 허용 카테고리 (#407, ADR-0229; N07 §2.1 "Claude는 기존 분류에서 선택하며 카테고리를
 * 임의로 신설하지 않는다", M15-D1): the categories the automatic generator may use, in the public
 * list's order (top-level first, siblings by `sort_order` then id). A category is one when an admin
 * turned 자동 생성 허용 on AND a new market may be filed under it — shown, under a shown parent or
 * none, and with no shown sub-category (`categoryUnselectableReason` null, as the market writes and
 * readCategorySelectability ask) — so hiding a category, its parent, or giving it a sub-category
 * takes it out without touching its flag. Sports (`isSportsCategory`: the slug `sports` or under
 * it, M15-D1) is never one, whatever its flag says.
 *
 * No generator calls this yet: there is none before #432 (P39). The admin screens of 허용 출처 and
 * 관심 키워드 do (#434, ADR-0233 — `readCollectionCategories` in collection-targets.ts), for each
 * row's 수집 상태, and so do the collection readers `readCollectionSources` and
 * `readCollectionKeywords`, which nothing calls yet either. The generator and its server check
 * (#441, P48 — which also refuses a sports question filed elsewhere, M15-D1) are to read the
 * categories through this and nothing else, and to treat an empty list as nothing to generate.
 * Every category there before migration 0095 starts off (#407 AC1), but the screen does not stop
 * an admin turning one on before the pre-launch reset (M15-Q6): the flag alone does not keep the
 * demo's categories unused. The generator also asks its own switch, 'Claude 생성 켜기' (#432 —
 * off while 미정, an input of the launch check #149), and the operators leave the demo's
 * categories off (docs/OPERATIONS.md; ADR-0229 I-10). A plain read: a generator that files a
 * market checks its category again inside its own write (readCategorySelectability), as every
 * market write does.
 */
export async function readAutoGenerationCategories(db: Reader): Promise<AutoGenerationCategory[]> {
  const parent = alias(categories, 'parent');
  // Qualified by hand: the sub-category's alias is not one drizzle knows in this select.
  const hasShownChild = sql`exists (select 1 from "categories" "child"
    where "child"."parent_id" = ${categories.id} and "child"."is_active")`;
  return db
    .select({
      id: categories.id,
      slug: categories.slug,
      nameKo: categories.nameKo,
      scopeDescription: categories.scopeDescription,
    })
    .from(categories)
    .leftJoin(parent, eq(parent.id, categories.parentId))
    .where(
      and(
        eq(categories.autoGenerationAllowed, true),
        eq(categories.isActive, true),
        or(isNull(categories.parentId), eq(parent.isActive, true)),
        sql`not ${hasShownChild}`,
        // Sports, as isSportsCategory says: the slug itself, or under it.
        ne(categories.slug, SPORTS_CATEGORY_SLUG),
        or(isNull(categories.parentId), ne(parent.slug, SPORTS_CATEGORY_SLUG)),
      ),
    )
    .orderBy(
      sql`${categories.parentId} nulls first`,
      asc(categories.sortOrder),
      asc(categories.id),
    );
}
