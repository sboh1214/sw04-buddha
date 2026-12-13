import {
  CATEGORY_SLUGS,
  type CategorySlug,
  LEGACY_CATEGORY_SLUGS,
  LEGACY_SUBCATEGORY_SLUGS,
  type LegacyCategorySlug,
} from '@buddha/shared';
import { type Category } from './api';

/**
 * The two-level category tree the header, the home screen and the admin form all read
 * (Kalshi's "Economics → Housing / Jobs" shape). `GET /categories` answers FLAT — every active
 * row with a `parentId` — and this module is the one place the tree is assembled from it, so the
 * three screens cannot each group it a little differently. No `'use client'`: pure functions of
 * a list, usable from a server component and testable without a DOM.
 */

/** A top-level category with its active sub-categories, in the API's display order. */
export interface CategoryNode {
  category: Category;
  children: Category[];
}

/**
 * Groups the flat list: top-level rows (`parentId === null`) in the order the API sent them, each
 * carrying the leaves whose `parentId` names it, in THEIR order. A leaf whose parent is not in
 * the list is dropped — the API already withholds the children of a retired parent, and a client
 * that received one anyway has nowhere to put it. The result is a new array; the rows are the
 * same objects the query holds.
 */
export function groupCategories(categories: readonly Category[]): CategoryNode[] {
  const nodes = new Map<number, CategoryNode>();
  const roots: CategoryNode[] = [];
  for (const category of categories) {
    if (category.parentId === null) {
      const node = { category, children: [] };
      nodes.set(category.id, node);
      roots.push(node);
    }
  }
  for (const category of categories) {
    if (category.parentId !== null) nodes.get(category.parentId)?.children.push(category);
  }
  return roots;
}

/**
 * Where a `?category=<slug>` sits in the tree: the top-level node it belongs to and, when the
 * slug names a leaf, that leaf. `undefined` for a slug that is not in the tree (a link typed by
 * hand, or a category retired since the link was shared) — the list below still filters on it
 * and answers its own empty state, and the header simply marks nothing as current.
 */
export function locateCategory(
  tree: readonly CategoryNode[],
  slug: string | undefined,
): { parent: CategoryNode; leaf: Category | undefined } | undefined {
  if (slug === undefined) return undefined;
  for (const node of tree) {
    if (node.category.slug === slug) return { parent: node, leaf: undefined };
    const leaf = node.children.find((child) => child.slug === slug);
    if (leaf !== undefined) return { parent: node, leaf };
  }
  return undefined;
}

/**
 * The top-level slug a slug belongs to, from the SEEDED trees in `@buddha/shared` rather than
 * from a query: the seed's five (CATEGORY_SLUGS, ADR-0231), which have no leaf, and the legacy
 * seven with their leaves (LEGACY_CATEGORY_SLUGS, the deployed site's tree until its reset,
 * M15-Q6). A top-level slug is its own answer, a legacy leaf answers its parent, anything else
 * `undefined`. Static on purpose — a card needs the parent to pick its glyph (`CategoryIcon`)
 * inside the server's HTML, where no `['categories']` query has resolved yet. Since #17 admins add
 * categories (/admin/categories), and the glyphs stay keyed to the seeds' slugs: a category added
 * there, or a leaf added under a seeded parent, answers `undefined` here (#17 implementation
 * choice 16), and a legacy leaf's slug answers its legacy parent wherever it now stands.
 * `locateCategory` is the live answer for the screens that hold the query, and `cardIconSlug`
 * below puts the two together for the card, the live one first (#61, ADR-0136).
 */
export function parentCategorySlug(slug: string): CategorySlug | LegacyCategorySlug | undefined {
  for (const top of CATEGORY_SLUGS) if (top === slug) return top;
  for (const parent of LEGACY_CATEGORY_SLUGS) {
    if (parent === slug) return parent;
    if ((LEGACY_SUBCATEGORY_SLUGS[parent] as readonly string[]).includes(slug)) return parent;
  }
  return undefined;
}

/**
 * The legacy tree's top-level slugs that the seed's five lack (엔터테인먼트, 날씨, 스포츠): a public
 * list holding one of them is the deployed site's legacy tree (M15-Q6), not the five's (ADR-0231).
 */
const LEGACY_ONLY_TOP_LEVEL_SLUGS: readonly string[] = LEGACY_CATEGORY_SLUGS.filter(
  (slug) => !(CATEGORY_SLUGS as readonly string[]).includes(slug),
);

/**
 * The slug whose glyph a market card draws (#61, ADR-0136; ADR-0135 결과 4): the top-level
 * category's, which a leaf inherits. Once the card holds the public list (`categories`, `GET
 * /categories`) the live tree answers first: a leaf under any parent draws its parent's glyph —
 * an admin's leaf under a seeded parent, and a legacy leaf's slug made again under another parent
 * after the reset (`movies` under 문화·엔터 draws 문화·엔터's, not 엔터테인먼트's — ADR-0231 결정 6)
 * — and a new top-level one answers itself, which draws the neutral glyph. Before the list has
 * come (the server's HTML) the seeded trees answer (`parentCategorySlug`), so a seeded category
 * is right from the server's HTML on. For a slug the list does not hold — a hidden category, or
 * a leaf of a hidden parent, which the public list leaves out — they answer only while the list
 * is the legacy tree, where a legacy leaf stands under its legacy parent (parents are fixed at
 * creation); under the five's tree such a slug is an operator's hidden category and answers
 * itself, like any other hidden one an admin added: the neutral glyph (ADR-0231 I-18). Neither
 * the server's HTML nor the hydrating render holds the list (the home hands its categories down
 * as a prop, not through the cache — app/page.tsx), so the two agree; a glyph the live tree
 * answers otherwise moves once, when the list comes.
 */
export function cardIconSlug(slug: string, categories: readonly Category[] | undefined): string {
  if (categories === undefined) return parentCategorySlug(slug) ?? slug;
  const tree = groupCategories(categories);
  const live = locateCategory(tree, slug);
  if (live !== undefined) return live.parent.category.slug;
  const legacyTree = tree.some((node) => LEGACY_ONLY_TOP_LEVEL_SLUGS.includes(node.category.slug));
  return (legacyTree ? parentCategorySlug(slug) : undefined) ?? slug;
}
