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
 * The slug whose glyph a market card draws (#61, ADR-0136; ADR-0135 결과 4): the top-level
 * category's, which a leaf inherits. The live tree answers (`categories`, `GET /categories`): a
 * leaf draws its parent's glyph, and a top-level category an admin added answers itself, which
 * draws the neutral glyph. A slug the list does not hold (a hidden category), and any slug before
 * the list has come (the server's HTML), answers itself: a seeded top-level category is right
 * from the server's HTML on. Neither the server's HTML nor the hydrating render holds the list
 * (the home hands its categories down as a prop, not through the cache — app/page.tsx), so the
 * two agree; a leaf's glyph moves once, when the list comes.
 */
export function cardIconSlug(slug: string, categories: readonly Category[] | undefined): string {
  const live = locateCategory(groupCategories(categories ?? []), slug);
  return live?.parent.category.slug ?? slug;
}
