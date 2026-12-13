import { type APIResponse } from '@playwright/test';
import type { AdminMarket, AdminMarketSummary, Category } from '@buddha/shared';
import { copy } from '../src/copy';
import { CATEGORY_TRAIL_SEPARATOR } from '../src/lib/category-label';
import { createOpenMarket, E2E_TREE, e2eTreePosition, expect, freshTag, test } from './helpers';

/**
 * 시드 카테고리 (#408, ADR-0231; N07 §2.1, M15-D1·Q6): the e2e database is a fresh one the seed
 * made, so its tree is the seed's — 정치·정책, 경제·기업, 사회·교육, 과학·IT, 문화·엔터 in that order,
 * none with a sub-category, and no 스포츠 or 날씨 category (AC1): the public list and the header's
 * row say so, at both widths. The seed's weather markets are drafts under 사회·교육 with the tag
 * 날씨 first (AC2: one found through the admin list and read in its admin detail, which carries
 * the tags; seed.test.ts holds every one). A market under 사회·교육 shows that name as its
 * detail's 경로 표시, which opens the category (AC4), and a link to a slug the seed no longer
 * makes — the legacy tree's 날씨, 스포츠, 엔터테인먼트 and a sub-category of its — opens the home
 * with no error, its list empty (AC4, the fresh database's side). The deployed site keeps its
 * tree until its reset, every market under a sub-category: a market under the run's own
 * sub-category (E2E_TREE) stands for it — its 경로 표시 is '상위 › 하위' and opens the
 * sub-category, and the parent's list holds it too (AC4, the deployed site's side). AC3 — the
 * deploy's seed changes nothing on the deployed site's data — is the seed's integration tests'
 * (seed.test.ts).
 *
 * Other specs add top-level categories of their own (they go last, and are hidden at their end)
 * and the global setup adds E2E_TREE last too, so the checks read the first five of the tree.
 */

/** The seed's five, in N07 §2.1's order. */
const SEED_FIVE = [
  { slug: 'politics', nameKo: '정치·정책' },
  { slug: 'economy', nameKo: '경제·기업' },
  { slug: 'society', nameKo: '사회·교육' },
  { slug: 'tech', nameKo: '과학·IT' },
  { slug: 'culture', nameKo: '문화·엔터' },
] as const;

/** Slugs the legacy tree had and the seed no longer makes (LEGACY_CATEGORY_SLUGS, a leaf). */
const OLD_SLUGS = ['weather', 'sports', 'entertainment', 'temperature'] as const;

/** `{ data }` out of the success envelope, with the body in the message on a failure. */
async function dataOf<T>(response: APIResponse): Promise<T> {
  const body = await response.text();
  expect(response.ok(), `${response.url()} -> ${String(response.status())} ${body}`).toBe(true);
  return (JSON.parse(body) as { data: T }).data;
}

test.describe('시드 카테고리 (#408)', () => {
  test('새 DB의 카테고리는 기획 순서의 다섯 개뿐이고 하위·스포츠·날씨 카테고리가 없으며, 헤더도 그 순서다', async ({
    page,
    request,
  }) => {
    // --- AC1 through the public list: the five first, top-level, none with a sub-category.
    const listed = await dataOf<Category[]>(await request.get('/api/v1/categories'));
    const tops = listed.filter((row) => row.parentId === null);
    expect(tops.slice(0, 5).map(({ slug, nameKo }) => ({ slug, nameKo }))).toEqual([...SEED_FIVE]);
    const fiveIds = new Set(tops.slice(0, 5).map((row) => row.id));
    expect(listed.filter((row) => row.parentId !== null && fiveIds.has(row.parentId))).toEqual([]);
    // No 스포츠 or 날씨 category: categories.spec.ts makes a sub-category `sports` under its own
    // category for a moment before hiding both, so the absence is waited for, not read once.
    await expect
      .poll(async () =>
        (await dataOf<Category[]>(await request.get('/api/v1/categories')))
          .filter(
            (row) => ['sports', 'weather'].includes(row.slug) || /스포츠|날씨/.test(row.nameKo),
          )
          .map((row) => row.slug),
      )
      .toEqual([]);

    // --- The header's row: 전체, then the five in that order.
    await page.goto('/');
    const row = page.getByTestId('nav-categories');
    await expect(row.getByTestId('nav-category-culture')).toHaveText(SEED_FIVE[4].nameKo);
    const order = await row
      .getByRole('link')
      .evaluateAll((links) => links.map((link) => link.getAttribute('data-testid')));
    expect(order.slice(0, 6)).toEqual([
      'nav-category-all',
      ...SEED_FIVE.map(({ slug }) => `nav-category-${slug}`),
    ]);
    for (const { slug, nameKo } of SEED_FIVE) {
      await expect(row.getByTestId(`nav-category-${slug}`)).toHaveText(nameKo);
    }
    for (const slug of ['sports', 'weather']) {
      await expect(row.getByTestId(`nav-category-${slug}`)).toHaveCount(0);
    }
  });

  test("시드의 날씨 시장은 사회·교육 아래 '날씨' 태그를 달고, 사회·교육 시장의 경로 표시가 그 카테고리를 연다", async ({
    admin,
    page,
  }) => {
    // --- AC2 on the seed's own data: a weather draft, under 사회·교육, 날씨 first of its tags (the
    // list's rows carry no tags; the detail does).
    const drafts = await dataOf<AdminMarketSummary[]>(
      await admin.get(`/api/v1/admin/markets?status=draft&q=${encodeURIComponent('성탄절')}`),
    );
    const christmas = drafts.find((market) => market.slug === 'seoul-white-christmas-2026');
    expect(christmas, 'the seed inserts its markets as drafts').toBeDefined();
    const detail = await dataOf<AdminMarket>(
      await admin.get(`/api/v1/admin/markets/${christmas!.id}`),
    );
    expect(detail.category).toEqual({ slug: 'society', nameKo: '사회·교육' });
    expect(detail.tags[0]).toBe('날씨');

    // --- AC4 on a fresh database: a market under 사회·교육, tagged 날씨 as the seed's are, shows
    // the category as its 경로 표시, which opens the category's list.
    const tag = freshTag();
    const market = await createOpenMarket(admin, { topLevelCategory: 2, tags: ['날씨', tag] });
    expect(market.categorySlug).toBe('society');
    await page.goto(`/markets/${market.slug}`);
    const trail = page.getByTestId('market-detail-category');
    await expect(trail).toHaveText('사회·교육');
    await expect(trail).toHaveAttribute('href', '/?category=society');
    await expect(page.getByTestId('market-tags').getByRole('link')).toHaveText([
      '#날씨',
      `#${tag}`,
    ]);
    await trail.click();
    await expect(page).toHaveURL('/?category=society');
    await expect(page.getByRole('heading', { level: 2, name: '사회·교육' })).toBeVisible();
  });

  test('시드가 더는 만들지 않는 옛 카테고리 주소(?category=)도 오류 없이 홈을 열고, 그 목록은 비어 있다', async ({
    page,
  }) => {
    for (const slug of OLD_SLUGS) {
      const response = await page.goto(`/?category=${slug}`);
      expect(response?.status(), slug).toBe(200);
      // The home itself: its heading, the screen's own title (no category of that slug), and the
      // open list empty — not an error.
      await expect(
        page.getByRole('heading', { level: 2, name: copy.homeTitle }),
        slug,
      ).toBeVisible();
      await expect(page.getByTestId('markets-empty'), slug).toBeVisible();
      await expect(page.getByTestId('markets-error'), slug).toHaveCount(0);
    }
    // A slug the seed kept (경제 → 경제·기업) opens its category by the same address.
    await page.goto('/?category=economy');
    await expect(page.getByRole('heading', { level: 2, name: '경제·기업' })).toBeVisible();
  });

  test("하위 카테고리에 둔 시장의 경로 표시는 '상위 › 하위'이고 하위를 열며, 상위 카테고리의 목록에도 있다", async ({
    admin,
    page,
  }) => {
    // --- AC4 on the deployed site's shape (its legacy tree files every market under a
    // sub-category until its reset, M15-Q6), through the run's own tree.
    const market = await createOpenMarket(admin, {
      topLevelCategory: await e2eTreePosition(admin),
    });
    expect(market.categorySlug).toBe(E2E_TREE.top.slug);
    await page.goto(`/markets/${market.slug}`);
    const trail = page.getByTestId('market-detail-category');
    await expect(trail).toHaveText(
      `${E2E_TREE.top.nameKo}${CATEGORY_TRAIL_SEPARATOR}${E2E_TREE.sub.nameKo}`,
    );
    await expect(trail).toHaveAttribute('href', `/?category=${E2E_TREE.sub.slug}`);
    await trail.click();
    await expect(page).toHaveURL(`/?category=${E2E_TREE.sub.slug}`);
    // The sub-category's list and its parent's both hold it (newest first: other runs on a kept
    // database left theirs there too).
    for (const slug of [E2E_TREE.sub.slug, E2E_TREE.top.slug]) {
      await page.goto(`/?category=${slug}&sort=newest`);
      await expect(
        page.getByTestId('market-list').getByTestId(`market-card-${market.id}`),
        slug,
      ).toBeVisible();
    }
  });
});
