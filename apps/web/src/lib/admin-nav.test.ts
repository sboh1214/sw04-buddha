import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADMIN_ALERTS_PATH, PAID_COIN_SALES_ENABLED } from '@buddha/shared';
import type * as Shared from '@buddha/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import {
  ADMIN_NAV,
  ADMIN_NAV_AREA_KEYS,
  type AdminNavArea,
  type AdminNavAreaKey,
} from './admin-nav';

/**
 * 관리자 메뉴 (#395, ADR-0216, M15-D32): N07 §9's five areas in its order, 기타 관리 below them with
 * D32's ten screens, every admin screen in one area, and no address moved.
 */

const ADMIN_APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'app', 'admin');

/** Every admin page's address as its folder writes it (`/admin/markets/[id]`), sorted. */
function adminPages(): string[] {
  return readdirSync(ADMIN_APP, { recursive: true, encoding: 'utf8' })
    .filter((file) => path.basename(file) === 'page.tsx')
    .map((file) => `/admin/${path.dirname(file).split(path.sep).join('/')}`)
    .sort();
}

const linksOf = (area: AdminNavArea) => area.items.map((item) => item.href as string);
const areaOf = (key: AdminNavAreaKey, nav: readonly AdminNavArea[] = ADMIN_NAV) => {
  const area = nav.find((candidate) => candidate.key === key);
  if (area === undefined) throw new Error(`no area ${key}`);
  return area;
};
const menuLinks = (nav: readonly AdminNavArea[] = ADMIN_NAV) => nav.flatMap(linksOf);

/**
 * The screens the menu does not list, and the listed (or reached) screen each is opened from — a
 * market's detail from 시장, the 신고·조치 area's other lists from its own row of links
 * (ADR-0083 7-12), and so on. Such a screen is in its parent's area.
 */
const REACHED_FROM: Readonly<Record<string, string>> = {
  '/admin/design/gallery': '/admin/design',
  '/admin/fills/[id]': '/admin/fill-classifications',
  '/admin/issues/[id]': '/admin/issues',
  '/admin/markets/[id]': '/admin/markets',
  '/admin/markets/[id]/work-history': '/admin/markets/[id]',
  '/admin/markets/reviews/[id]': '/admin/markets/reviews',
  '/admin/markets/seed-opening': '/admin/markets',
  '/admin/moderation/account-restriction-requests': '/admin/reports',
  '/admin/moderation/actions': '/admin/reports',
  '/admin/moderation/comments/[commentId]': '/admin/reports',
  '/admin/moderation/link-flags': '/admin/reports',
  '/admin/moderation/posts/[postId]': '/admin/reports',
  '/admin/moderation/profiles/[publicId]': '/admin/reports',
  '/admin/moderation/users/[userId]': '/admin/reports',
  '/admin/notices/[noticeId]': '/admin/notices',
  '/admin/notices/[noticeId]/revisions/[revisionId]': '/admin/notices/[noticeId]',
  '/admin/notices/new': '/admin/notices',
  '/admin/proposals/[id]': '/admin/proposals',
  '/admin/series/[id]': '/admin/series',
  '/admin/series/plans': '/admin/series',
  '/admin/themes/[id]': '/admin/themes',
};

/** Paid Coin's admin screens: off the menu while sales are closed, open by address (ADR-0049). */
const PAID_PAGES = ['/admin/charge-packages', '/admin/coupons', '/admin/payments'];

/** The flat menu before #395, in its order (paid Coin's three as they stood). */
const FLAT_MENU = [
  '/admin/markets',
  '/admin/markets/reviews',
  '/admin/themes',
  '/admin/disputes',
  '/admin/operations',
  '/admin/categories',
  '/admin/proposals',
  '/admin/notices',
  '/admin/users',
  '/admin/reports',
  '/admin/admins',
  '/admin/signup-allowlist',
  ...PAID_PAGES,
  '/admin/settings',
  '/admin/retention',
  '/admin/sms',
  '/admin/audit-failures',
  '/admin/treasury',
  '/admin/regrants',
  '/admin/market-makers',
  '/admin/trading-anomalies',
  '/admin/fill-classifications',
  '/admin/observation-metrics',
];

/** Screens added to the menu since #395, each with its ADR: not in the flat menu or D32's ten. */
const ADDED_SINCE_395 = [
  // 디자인 미리보기 (#396) and 베타 운영 지표 (#466) precede 관측 지표.
  '/admin/design',
  '/admin/beta-metrics',
  // 관리자 알림 (#397, ADR-0218): in 기타 관리, right after SMS 발송 현황.
  '/admin/alerts',
  // 관심 키워드 and 출처 (#434, ADR-0233): in 주제·시리즈, where ADR-0216 held their places.
  '/admin/interest-keywords',
  '/admin/sources',
  // 운영 캘린더 (#435) takes the schedule slot in 주제·시리즈.
  '/admin/calendar',
  '/admin/issues',
  '/admin/series',
];

describe('ADMIN_NAV', () => {
  it('lists N07 §9’s five areas in its order, then 기타 관리 last and alone secondary (M15-D32)', () => {
    expect(ADMIN_NAV.map((area) => [area.key, area.label, area.secondary])).toEqual([
      ['topics', '주제·시리즈', false],
      ['review', '질문 검토', false],
      ['markets', '공개·시장 운영', false],
      ['bots', '봇 운영', false],
      ['judgement', '판정·정산', false],
      ['other', '기타 관리', true],
    ]);
    expect(ADMIN_NAV.map((area) => area.key)).toEqual([...ADMIN_NAV_AREA_KEYS]);
  });

  it('links the series screen after 이슈 검토 under 주제·시리즈', () => {
    expect(areaOf('topics').items).toEqual([
      { kind: 'link', href: '/admin/themes', label: copy.adminThemes },
      { kind: 'link', href: '/admin/categories', label: copy.adminCategories },
      // #434 (ADR-0233): the two places became their screens, in §9's words.
      { kind: 'link', href: '/admin/interest-keywords', label: '관심 키워드' },
      { kind: 'link', href: '/admin/sources', label: '출처' },
      { kind: 'link', href: '/admin/calendar', label: '운영 캘린더' },
      { kind: 'link', href: '/admin/issues', label: '이슈 검토' },
      { kind: 'link', href: '/admin/series', label: '시리즈' },
    ]);
  });

  it('files every other screen there is under one of the five, as ADR-0216 reads §9', () => {
    expect(linksOf(areaOf('review'))).toEqual(['/admin/markets/reviews', '/admin/proposals']);
    expect(linksOf(areaOf('markets'))).toEqual([
      '/admin/markets',
      '/admin/treasury',
      '/admin/trading-anomalies',
      '/admin/fill-classifications',
    ]);
    expect(linksOf(areaOf('bots'))).toEqual(['/admin/market-makers']);
    expect(linksOf(areaOf('judgement'))).toEqual([
      '/admin/disputes',
      '/admin/operations',
      '/admin/audit-failures',
    ]);
  });

  it('holds D32’s ten in 기타 관리: 가입 허용 목록 after 운영자 계정, 관측 지표 last', () => {
    expect(PAID_COIN_SALES_ENABLED).toBe(false);
    const other = linksOf(areaOf('other'));
    expect(other.filter((href) => !ADDED_SINCE_395.includes(href)).sort()).toEqual(
      [
        '/admin/users',
        '/admin/reports',
        '/admin/notices',
        '/admin/admins',
        '/admin/signup-allowlist',
        '/admin/settings',
        '/admin/retention',
        '/admin/sms',
        '/admin/regrants',
        '/admin/observation-metrics',
      ].sort(),
    );
    // ADR-0174 and ADR-0169 (96-7) placed these two; they keep their places in the menu.
    expect(other[other.indexOf('/admin/admins') + 1]).toBe('/admin/signup-allowlist');
    expect(other.at(-1)).toBe('/admin/observation-metrics');
    expect(menuLinks().at(-1)).toBe('/admin/observation-metrics');
  });

  it('keeps 디자인 미리보기 and both metric pages together in 기타 관리 (#396, #466)', () => {
    const other = linksOf(areaOf('other'));
    expect(other.slice(-3)).toEqual([
      '/admin/design',
      '/admin/beta-metrics',
      '/admin/observation-metrics',
    ]);
    expect(areaOf('other').items).toContainEqual({
      kind: 'link',
      href: '/admin/beta-metrics',
      label: '베타 운영 지표',
    });
    expect(areaOf('other').items).toContainEqual({
      kind: 'link',
      href: '/admin/design',
      label: '디자인 미리보기',
    });
  });

  it('puts 관리자 알림 in 기타 관리, right after SMS 발송 현황 (#397, ADR-0218)', () => {
    const other = linksOf(areaOf('other'));
    expect(other[other.indexOf('/admin/sms') + 1]).toBe('/admin/alerts');
    expect(areaOf('other').items).toContainEqual({
      kind: 'link',
      href: '/admin/alerts',
      label: '관리자 알림',
    });
    // The page every alert mail links to (apps/api's dispatcher builds it from this constant).
    expect(ADMIN_ALERTS_PATH).toBe('/admin/alerts');
  });

  it('keeps each area’s screens in the order the flat menu had them', () => {
    for (const area of ADMIN_NAV) {
      const links = linksOf(area).filter((href) => !ADDED_SINCE_395.includes(href));
      const positions = links.map((href) => FLAT_MENU.indexOf(href));
      expect(
        positions.every((position) => position >= 0),
        area.key,
      ).toBe(true);
      expect(positions, area.key).toEqual([...positions].sort((a, b) => a - b));
    }
  });

  it('lists every screen the flat menu listed, each once, and nothing else but the added', () => {
    const links = menuLinks();
    expect(new Set(links).size).toBe(links.length);
    expect([...links].sort()).toEqual(
      [...FLAT_MENU.filter((href) => !PAID_PAGES.includes(href)), ...ADDED_SINCE_395].sort(),
    );
  });

  it('leaves no admin page without an area, and moves no address', () => {
    const pages = adminPages();
    const listed = new Set(menuLinks());
    // Every link opens a page there is.
    for (const href of listed) expect(pages, href).toContain(href);
    // A page the menu does not list is reached from one that leads, in the end, to a listed one.
    const placed = (page: string, seen: readonly string[] = []): boolean => {
      if (listed.has(page)) return true;
      const parent = REACHED_FROM[page];
      return parent !== undefined && !seen.includes(parent) && placed(parent, [...seen, page]);
    };
    const unplaced = pages.filter((page) => !placed(page) && !PAID_PAGES.includes(page));
    expect(unplaced).toEqual([]);
    // No entry above names a page that is gone.
    for (const page of [...Object.keys(REACHED_FROM), ...PAID_PAGES]) {
      expect(pages, page).toContain(page);
    }
  });

  it('keeps paid Coin’s three off the menu while sales are closed (ADR-0049)', () => {
    for (const href of PAID_PAGES) expect(menuLinks()).not.toContain(href);
  });

  describe('when paid Coin is on sale', () => {
    afterEach(() => {
      vi.doUnmock('@buddha/shared');
      vi.resetModules();
    });

    it('lists 충전 상품·쿠폰·결제 in 기타 관리, after 가입 허용 목록 as the flat menu did', async () => {
      vi.resetModules();
      vi.doMock('@buddha/shared', async (importOriginal) => ({
        ...(await importOriginal<typeof Shared>()),
        PAID_COIN_SALES_ENABLED: true,
      }));
      const { ADMIN_NAV: opened } = await import('./admin-nav');
      const other = linksOf(areaOf('other', opened));
      const at = other.indexOf('/admin/signup-allowlist');
      expect(other.slice(at + 1, at + 4)).toEqual(PAID_PAGES);
      for (const key of ADMIN_NAV_AREA_KEYS.filter((candidate) => candidate !== 'other')) {
        expect(areaOf(key, opened)).toEqual(areaOf(key));
      }
    });
  });
});
