import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  integer,
  pgTable,
  serial,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/pg-core';

/**
 * Market categories, two levels deep (Kalshi's "Economics → Housing / Jobs" shape; ADR-0093
 * decision 2 #172 item 1). The seed starts an empty tree with SEED_CATEGORIES (seed-categories.ts,
 * ADR-0231: N07 §2.1's five top-level categories and no sub-category; the legacy tree of seven and
 * their 30 sub-categories before it, LEGACY_CATEGORY_SLUGS); from there the operators keep it on
 * `/admin/categories` (#17) — add, rename, reorder, hide — and any category may be added, sports
 * and politics included (D10). A top-level row has `parent_id` NULL; a sub-category names its
 * parent.
 *
 * Since #407 (ADR-0229, migration 0095) a category also carries 자동 생성 허용
 * (`auto_generation_allowed`, false unless an admin turns it on — every row that was there before
 * 0095 starts off, M15-Q6, and so does a new one) and its 범위 설명 (`scope_description`, the 주요
 * 대상 of N07 §2.1, NULL until an admin writes one). The seed's five alone start on, with their
 * 주요 대상, when the seed puts them into an empty tree (SEED_CATEGORIES, ADR-0231). The admin
 * keeps both on `/admin/categories`, each change recorded like the others. Nothing generates
 * markets yet: the generator (#432 onward) is to read the categories it may use through
 * `readAutoGenerationCategories` (category-auto-generation.ts).
 *
 * The depth is a convention the API keeps (a parent must be a top-level row), not a constraint the
 * database checks: a self-referencing CHECK cannot see the parent row, and a trigger for a table
 * of a few dozen rows that one admin service writes would be more code than the rule it guards.
 * A category is never deleted — `is_active` hides it, and its markets keep it — so `ON DELETE
 * RESTRICT` only backs that up. `slug` is fixed once made; `sort_order` places a row among its
 * siblings (top-level rows among themselves, sub-categories within their parent).
 */
export const categories = pgTable(
  'categories',
  {
    id: serial().primaryKey(),
    slug: varchar({ length: 32 }).notNull().unique(),
    nameKo: varchar({ length: 32 }).notNull(),
    sortOrder: integer().notNull().default(0),
    isActive: boolean().notNull().default(true),
    // The type annotation is what drizzle asks for on a self-reference: without it TypeScript
    // sees `categories` used in its own initializer and infers `any`.
    parentId: integer().references((): AnyPgColumn => categories.id, { onDelete: 'restrict' }),
    // A constant default: adding the column rewrites no row (#407 AC1).
    autoGenerationAllowed: boolean().notNull().default(false),
    // CATEGORY_SCOPE_DESCRIPTION_MAX in @buddha/shared; the API stores a blank one as NULL.
    scopeDescription: varchar({ length: 200 }),
  },
  (t) => [
    // Two siblings never share a name (#17) — the pickers would show two the same. The top level
    // is the group of parent 0, which no row has.
    uniqueIndex('categories_parent_name_ko_unique').on(sql`coalesce(${t.parentId}, 0)`, t.nameKo),
  ],
);
