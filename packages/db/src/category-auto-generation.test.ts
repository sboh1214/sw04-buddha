import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readAutoGenerationCategories } from './category-auto-generation.js';
import { categories } from './schema/index.js';
import { createCategory } from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';

/**
 * 자동 생성 허용 카테고리 (#407, ADR-0229): what the generator is to read — a category with its flag
 * on that a new market may be filed under (shown, its parent shown, no shown sub-category), in the
 * public order, with its 범위 설명. A new category starts off.
 */
describe.skipIf(!hasTestDb())('readAutoGenerationCategories (#407; integration)', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
  });

  it('lists none while every category is off, as a new one is', async () => {
    const made = await createCategory(t.db, { nameKo: '정치·정책' });
    await createCategory(t.db, { nameKo: '선거', parentId: made.id });
    const [row] = await t.db.select().from(categories).where(eq(categories.id, made.id));
    expect(row).toMatchObject({ autoGenerationAllowed: false, scopeDescription: null });
    expect(await readAutoGenerationCategories(t.db)).toEqual([]);
  });

  it('lists the ones turned on that a new market may be filed under, in the public order', async () => {
    const on = { autoGenerationAllowed: true } as const;
    const economy = await createCategory(t.db, {
      ...on,
      nameKo: '경제·기업',
      sortOrder: 20,
      scopeDescription: '경제지표, 기업 실적',
    });
    const politics = await createCategory(t.db, { ...on, nameKo: '정치·정책', sortOrder: 10 });
    // Off: not listed.
    await createCategory(t.db, { nameKo: '사회·교육', sortOrder: 30 });
    // Hidden itself, though on.
    await createCategory(t.db, { ...on, nameKo: '스포츠', sortOrder: 40, isActive: false });
    // On, with a shown sub-category: markets go to the sub-category, so the parent is not one.
    const culture = await createCategory(t.db, { ...on, nameKo: '문화·엔터', sortOrder: 50 });
    const movies = await createCategory(t.db, { ...on, nameKo: '영화', parentId: culture.id });
    // A hidden sub-category does not count against its parent, and is not listed itself.
    const science = await createCategory(t.db, { ...on, nameKo: '과학·IT', sortOrder: 60 });
    await createCategory(t.db, { ...on, nameKo: '게임', parentId: science.id, isActive: false });
    // Shown and on, but under a hidden parent.
    const hidden = await createCategory(t.db, { nameKo: '날씨', sortOrder: 70, isActive: false });
    await createCategory(t.db, { ...on, nameKo: '기온', parentId: hidden.id });

    expect(await readAutoGenerationCategories(t.db)).toEqual([
      { id: politics.id, slug: politics.slug, nameKo: '정치·정책', scopeDescription: null },
      {
        id: economy.id,
        slug: economy.slug,
        nameKo: '경제·기업',
        scopeDescription: '경제지표, 기업 실적',
      },
      { id: science.id, slug: science.slug, nameKo: '과학·IT', scopeDescription: null },
      { id: movies.id, slug: movies.slug, nameKo: '영화', scopeDescription: null },
    ]);

    // Hiding the sub-category gives its parent back; turning a flag off takes it out.
    await t.db.update(categories).set({ isActive: false }).where(eq(categories.id, movies.id));
    await t.db
      .update(categories)
      .set({ autoGenerationAllowed: false })
      .where(eq(categories.id, economy.id));
    expect((await readAutoGenerationCategories(t.db)).map((row) => row.nameKo)).toEqual([
      '정치·정책',
      '문화·엔터',
      '과학·IT',
    ]);
  });
});
