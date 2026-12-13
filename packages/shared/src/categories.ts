import * as z from 'zod';
import { INT4_MAX } from './constants.js';
import { expectedAccountIdSchema } from './expected-account.js';

/**
 * 카테고리 관리 (#17, ADR-0093 decision 2 #172 item 1 and decision 3's #17 rows): operators keep
 * the two-level tree on `/admin/categories`. They add a category (top-level, or a sub-category of
 * a top-level one), rename it, set its place among its siblings, and hide it or show it again —
 * each write recorded with the actor, the time and the value before and after (`category_*` in
 * ADMIN_ACTION_TYPES), with no reason and no second admin. A category is never deleted: one with
 * markets must not be (#172 item 1), and one without is hidden like any other, so the record of
 * what existed stays whole and no member's interest pick or proposal loses its category.
 *
 * Hidden leaves new-market entry, the explore categories and the interest pick; existing markets
 * keep it. Hiding a top-level category hides its sub-categories with it — `GET /categories` leaves
 * them out and none can be picked (`categoryUnselectableReason`) — without touching their own
 * `is_active`, so showing it again brings back exactly the ones that were showing.
 *
 * 자동 생성 허용 and 범위 설명 (#407, ADR-0229; N07 §2.1, M15-D1·D6·Q6): each category says whether
 * the automatic generator may file questions under it — off for every category there before
 * migration 0095 and for every new one, until an admin turns it on — and what it covers (the
 * plan's 주요 대상, e.g. '선거, 정책 발표, 법안 처리, 공공기관 결정'). The admin toggles the one and
 * edits the other on `/admin/categories`, each change recorded like the others (actor, time, value
 * before and after; no reason, no second admin). Members never see either. Nothing generates
 * markets yet: the generator (#432 onward) reads the categories it may use through
 * `readAutoGenerationCategories` in @buddha/db — on, pickable for a new market, and not sports
 * (`isSportsCategory`, whose flag stays off).
 */

/** Chosen at creation and fixed: `?category=<slug>` links keep working after a rename. */
export const CATEGORY_SLUG_MAX = 32;
/** Lower-case Latin letters and digits in words joined by single hyphens, like the seed's. */
export const CATEGORY_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** `categories.name_ko` is varchar(32). */
export const CATEGORY_NAME_MAX = 32;
/**
 * The most categories one sibling group holds — the top level, or one parent's sub-categories,
 * hidden ones counted. A reorder names the whole group and nothing is ever deleted, so a group
 * the reorder could not name in full could never be reordered again: creation stops here instead
 * (`CATEGORY_REFUSALS.groupFull`). Far above any explore row or picker that still reads well.
 */
export const CATEGORY_GROUP_MAX = 200;

export const newCategorySlugSchema = z
  .string()
  .trim()
  .min(2)
  .max(CATEGORY_SLUG_MAX)
  .regex(CATEGORY_SLUG_PATTERN, 'only a-z, 0-9 and single hyphens between them');

/** Trimmed, inner whitespace one space. Unique among its siblings (`CATEGORY_REFUSALS`). */
export const categoryNameSchema = z
  .string()
  .transform((name) => name.normalize('NFC').trim().replace(/\s+/g, ' '))
  .pipe(z.string().min(1).max(CATEGORY_NAME_MAX));

/** `categories.scope_description` is varchar(200). */
export const CATEGORY_SCOPE_DESCRIPTION_MAX = 200;

/**
 * 범위 설명 as stored: NFC, trimmed, every run of whitespace one space (one line, as the plan's
 * '선거, 정책 발표, …'), at most CATEGORY_SCOPE_DESCRIPTION_MAX characters. A blank one — or
 * `null` — clears it, stored as NULL.
 */
export const categoryScopeDescriptionSchema = z
  .string()
  .nullable()
  .transform((text) => (text ?? '').normalize('NFC').trim().replace(/\s+/g, ' '))
  .pipe(z.string().max(CATEGORY_SCOPE_DESCRIPTION_MAX))
  .transform((text) => (text === '' ? null : text));

/**
 * 스포츠, left out of automatic generation (M15-D1 '생성기는 스포츠를 다루지 않음'; N07 §2.1 '스포츠는
 * 이번 초기 자동 상장 범위에서 제외한다'; ADR-0229 I-4): the legacy seed tree's sports category
 * (ADR-0209; the deployed site's until its reset — the seed's tree since ADR-0231 has none) and
 * every sub-category under it, known by slug — fixed at creation, so a rename keeps it out.
 */
export const SPORTS_CATEGORY_SLUG = 'sports';

/**
 * Whether a category is sports (`SPORTS_CATEGORY_SLUG` itself, or under it), by its slug and its
 * parent's (none for a top-level one). 자동 생성 허용 is not turned on for one
 * (`CATEGORY_REFUSALS.autoGenerationSports`) and readAutoGenerationCategories leaves one out
 * whatever its flag. A sports category an operator makes under another slug is not caught here:
 * the generator's server check (#441) still refuses a sports question.
 */
export function isSportsCategory(slug: string, parentSlug: string | null | undefined): boolean {
  return slug === SPORTS_CATEGORY_SLUG || parentSlug === SPORTS_CATEGORY_SLUG;
}

const categoryIdSchema = z.number().int().positive().max(INT4_MAX);

/**
 * Why a category write is refused, each a VALIDATION_ERROR naming `field`, so the screen says
 * which in words that fit. An unknown category is NOT_FOUND.
 */
export const CATEGORY_REFUSALS = {
  slugTaken: { field: 'slug', message: 'already exists' },
  nameTaken: { field: 'nameKo', message: 'already used by a sibling' },
  /** The tree stays two levels deep: a parent is a top-level category. */
  parentNotTopLevel: { field: 'parentId', message: 'must be a top-level category' },
  parentInactive: { field: 'parentId', message: 'is hidden' },
  /** A reorder names every sibling of the group once, hidden ones included. */
  orderMismatch: { field: 'ids', message: 'must list every category of the group once' },
  /** The group already holds CATEGORY_GROUP_MAX categories, hidden ones included. */
  groupFull: { field: 'parentId', message: 'the group is full' },
  /** 자동 생성 허용 stays off for sports (`isSportsCategory`, M15-D1; #407). */
  autoGenerationSports: { field: 'allowed', message: 'sports is left out of automatic generation' },
} as const;

/** One row of `GET /admin/categories`: hidden ones too, with how many markets it holds. */
export const adminCategorySchema = z
  .object({
    id: z.number().int(),
    slug: z.string(),
    nameKo: z.string(),
    sortOrder: z.number().int(),
    /** `null` for a top-level category; a sub-category names its parent's `id`. */
    parentId: z.number().int().nullable(),
    isActive: z.boolean(),
    /** Markets filed under this category itself, in any status (not its sub-categories'). */
    marketCount: z.number().int(),
    /**
     * 자동 생성 허용 (#407): whether the automatic generator may file questions here. A new
     * category starts off, and so does one there before migration 0095; the seed's five on a fresh
     * or reset database start on (ADR-0231). The generator also skips a category no new market may
     * be filed under (hidden, under a hidden parent, or with a shown sub-category).
     */
    autoGenerationAllowed: z.boolean(),
    /** 범위 설명 (#407): what the category covers (N07 §2.1 주요 대상), or null when none is written. */
    scopeDescription: z.string().nullable(),
  })
  .meta({ id: 'AdminCategory' });
export type AdminCategory = z.infer<typeof adminCategorySchema>;

/**
 * `POST /admin/categories`: a top-level category (`parentId` null) or a sub-category of an active
 * top-level one. It goes last among its siblings.
 */
export const createCategoryBodySchema = z
  .object({
    slug: newCategorySlugSchema,
    nameKo: categoryNameSchema,
    parentId: categoryIdSchema.nullable(),
    expectedAccountId: expectedAccountIdSchema,
  })
  .meta({ id: 'CreateCategoryBody' });
export type CreateCategoryBody = z.infer<typeof createCategoryBodySchema>;

/** `PATCH /admin/categories/:id`: the name, the one thing about a category that changes. */
export const renameCategoryBodySchema = z
  .object({ nameKo: categoryNameSchema, expectedAccountId: expectedAccountIdSchema })
  .meta({ id: 'RenameCategoryBody' });
export type RenameCategoryBody = z.infer<typeof renameCategoryBodySchema>;

/**
 * `PUT /admin/categories/order`: one group's new order — the top-level categories (`parentId`
 * null) or one parent's sub-categories — as every id of the group, hidden ones included, first to
 * last (ADR-0093 decision 3, the #17 '카테고리 순서' row).
 */
export const reorderCategoriesBodySchema = z
  .object({
    parentId: categoryIdSchema.nullable(),
    ids: z
      .array(categoryIdSchema)
      .min(1)
      .max(CATEGORY_GROUP_MAX)
      .refine((ids) => new Set(ids).size === ids.length, 'ids must not repeat'),
    expectedAccountId: expectedAccountIdSchema,
  })
  .meta({ id: 'ReorderCategoriesBody' });
export type ReorderCategoriesBody = z.infer<typeof reorderCategoriesBodySchema>;

/**
 * `PUT /admin/categories/:id/auto-generation` (#407): 자동 생성 허용 on (`allowed` true) or off. The
 * same value again changes and records nothing.
 */
export const setCategoryAutoGenerationBodySchema = z
  .object({ allowed: z.boolean(), expectedAccountId: expectedAccountIdSchema })
  .meta({ id: 'SetCategoryAutoGenerationBody' });
export type SetCategoryAutoGenerationBody = z.infer<typeof setCategoryAutoGenerationBodySchema>;

/**
 * `PUT /admin/categories/:id/scope-description` (#407): the 범위 설명 as a whole —
 * `categoryScopeDescriptionSchema`, a blank one or null clearing it. The same text again changes
 * and records nothing.
 */
export const setCategoryScopeDescriptionBodySchema = z
  .object({
    scopeDescription: categoryScopeDescriptionSchema,
    expectedAccountId: expectedAccountIdSchema,
  })
  .meta({ id: 'SetCategoryScopeDescriptionBody' });
export type SetCategoryScopeDescriptionBody = z.infer<typeof setCategoryScopeDescriptionBodySchema>;
