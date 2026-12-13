import { describe, expect, it } from 'vitest';
import { type Category } from './api';
import { cardIconSlug, groupCategories, locateCategory, parentCategorySlug } from './category-tree';

const category = (
  id: number,
  slug: string,
  parentId: number | null,
  sortOrder = id * 10,
): Category => ({ id, slug, nameKo: slug, sortOrder, parentId });

/** The API's own order: parents first in display order, then leaves grouped by parent. */
const FLAT: Category[] = [
  category(1, 'economy', null),
  category(2, 'weather', null),
  category(11, 'housing', 1, 10),
  category(12, 'jobs', 1, 20),
  category(21, 'rain', 2, 10),
];

describe('groupCategories', () => {
  it('nests each leaf under its parent, keeping both orders as the API sent them', () => {
    const tree = groupCategories(FLAT);
    expect(tree.map((node) => node.category.slug)).toEqual(['economy', 'weather']);
    expect(tree[0]?.children.map((leaf) => leaf.slug)).toEqual(['housing', 'jobs']);
    expect(tree[1]?.children.map((leaf) => leaf.slug)).toEqual(['rain']);
    // The rows are the query's own objects, not copies: a component may key on identity.
    expect(tree[0]?.children[0]).toBe(FLAT[2]);
  });

  it('does not depend on parents preceding their leaves in the list', () => {
    const tree = groupCategories([FLAT[2]!, FLAT[0]!]);
    expect(tree).toHaveLength(1);
    expect(tree[0]?.children.map((leaf) => leaf.slug)).toEqual(['housing']);
  });

  it('drops a leaf whose parent is absent and yields an empty tree for an empty list', () => {
    expect(groupCategories([category(11, 'housing', 99)])).toEqual([]);
    expect(groupCategories([])).toEqual([]);
  });

  it('gives a parent with no leaves an empty children list rather than omitting it', () => {
    const tree = groupCategories([category(3, 'culture', null)]);
    expect(tree).toEqual([{ category: category(3, 'culture', null), children: [] }]);
  });
});

describe('locateCategory', () => {
  const tree = groupCategories(FLAT);

  it('finds a top-level slug as its own node with no leaf', () => {
    const found = locateCategory(tree, 'weather');
    expect(found?.parent.category.slug).toBe('weather');
    expect(found?.leaf).toBeUndefined();
  });

  it('finds a leaf slug together with the node it hangs under', () => {
    const found = locateCategory(tree, 'jobs');
    expect(found?.parent.category.slug).toBe('economy');
    expect(found?.leaf?.slug).toBe('jobs');
  });

  it('answers undefined for no slug and for a slug that is not in the tree', () => {
    expect(locateCategory(tree, undefined)).toBeUndefined();
    expect(locateCategory(tree, 'retired')).toBeUndefined();
    expect(locateCategory([], 'economy')).toBeUndefined();
  });
});

describe('parentCategorySlug', () => {
  it('answers a top-level slug with itself and a seeded leaf with its parent', () => {
    expect(parentCategorySlug('economy')).toBe('economy');
    expect(parentCategorySlug('housing')).toBe('economy');
    expect(parentCategorySlug('air-quality')).toBe('weather');
  });

  it("knows the seed's five (ADR-0231) and the legacy seven the deployed site keeps (M15-Q6)", () => {
    for (const slug of ['politics', 'economy', 'society', 'tech', 'culture']) {
      expect(parentCategorySlug(slug), slug).toBe(slug);
    }
    for (const slug of ['entertainment', 'weather', 'sports']) {
      expect(parentCategorySlug(slug), slug).toBe(slug);
    }
    expect(parentCategorySlug('games')).toBe('entertainment');
    expect(parentCategorySlug('baseball')).toBe('sports');
  });

  it('answers undefined for a slug the seeded tree does not know', () => {
    expect(parentCategorySlug('retired')).toBeUndefined();
    expect(parentCategorySlug('')).toBeUndefined();
  });
});

describe('cardIconSlug', () => {
  // As the public list answers once an admin has added to the seed (#17): a leaf under a seeded
  // parent and a new top-level category with a leaf of its own.
  const LIVE: Category[] = [
    category(1, 'economy', null),
    category(2, 'weather', null),
    category(3, 'lifestyle', null),
    category(11, 'housing', 1, 10),
    category(13, 'bonds', 1, 30),
    category(31, 'pets', 3, 10),
  ];

  it('answers a seeded category from the seed alone, before any list', () => {
    expect(cardIconSlug('housing', undefined)).toBe('economy');
    expect(cardIconSlug('economy', undefined)).toBe('economy');
    expect(cardIconSlug('housing', LIVE)).toBe('economy');
  });

  it("draws an admin's leaf under a seeded parent with its parent's glyph, once listed", () => {
    expect(cardIconSlug('bonds', LIVE)).toBe('economy');
    // Before the list has come: the slug itself, the neutral glyph.
    expect(cardIconSlug('bonds', undefined)).toBe('bonds');
  });

  it('answers a new top-level category and its leaves with the new slug: the neutral glyph', () => {
    expect(cardIconSlug('lifestyle', LIVE)).toBe('lifestyle');
    expect(cardIconSlug('pets', LIVE)).toBe('lifestyle');
  });

  it('answers a slug the public list does not hold with itself (a hidden category)', () => {
    expect(cardIconSlug('retired', LIVE)).toBe('retired');
    expect(cardIconSlug('', LIVE)).toBe('');
  });

  it("asks the live tree first: a legacy leaf's slug made again under one of the five (ADR-0231)", () => {
    // After the reset the tree is the five (ADR-0231), and an operator may make `movies` under
    // 문화·엔터 or `games` under 과학·IT: the card draws the parent it stands under.
    const RESET: Category[] = [
      category(1, 'politics', null),
      category(2, 'tech', null),
      category(3, 'culture', null),
      category(21, 'games', 2, 10),
      category(31, 'movies', 3, 10),
      category(32, 'temperature', 3, 20),
    ];
    expect(cardIconSlug('movies', RESET)).toBe('culture');
    expect(cardIconSlug('games', RESET)).toBe('tech');
    expect(cardIconSlug('temperature', RESET)).toBe('culture');
    // Before the list has come, the seeded trees answer: the legacy parent, as on the deployed
    // site, whose tree is the legacy one until its reset (M15-Q6).
    expect(cardIconSlug('movies', undefined)).toBe('entertainment');
    // The deployed site's tree agrees with the seeded one.
    const LEGACY: Category[] = [category(4, 'entertainment', null), category(41, 'games', 4, 40)];
    expect(cardIconSlug('games', LEGACY)).toBe('entertainment');
  });

  it('keeps the legacy parent of a hidden slug only on the legacy tree (I-18)', () => {
    // After the reset (the five, ADR-0231): an operator's hidden `music` under 문화·엔터, or
    // `housing` under 사회·교육, is any hidden category an admin added — the neutral glyph, never
    // a parent that is not in the tree (엔터테인먼트) or one it does not stand under (경제·기업).
    const RESET: Category[] = [
      category(1, 'politics', null),
      category(2, 'economy', null),
      category(3, 'society', null),
      category(4, 'tech', null),
      category(5, 'culture', null),
    ];
    expect(cardIconSlug('music', RESET)).toBe('music');
    expect(cardIconSlug('housing', RESET)).toBe('housing');
    expect(cardIconSlug('retired', RESET)).toBe('retired');
    // A hidden top-level category answers itself either way: its own glyph if it has one.
    expect(cardIconSlug('society', [category(1, 'politics', null)])).toBe('society');
    expect(cardIconSlug('entertainment', RESET)).toBe('entertainment');
    // The deployed site's tree (M15-Q6): a hidden legacy leaf, or a leaf of a hidden legacy
    // parent, keeps its legacy parent's glyph, as before ADR-0231 — even when an admin has added
    // the five's `society` there (OPERATIONS '시드 카테고리 트리').
    const LEGACY: Category[] = [
      category(1, 'economy', null),
      category(2, 'culture', null),
      category(4, 'tech', null),
      category(5, 'weather', null),
      category(6, 'politics', null),
      category(7, 'sports', null),
      category(8, 'society', null),
      category(11, 'housing', 1, 10),
    ];
    expect(cardIconSlug('music', LEGACY)).toBe('entertainment');
    expect(cardIconSlug('jobs', LEGACY)).toBe('economy');
    expect(cardIconSlug('rain', LEGACY)).toBe('weather');
    // An admin's hidden category there is still the neutral glyph.
    expect(cardIconSlug('retired', LEGACY)).toBe('retired');
  });
});
