import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { ADMIN_NAV } from '@/lib/admin-nav';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import { draftQueueKey } from '@/lib/draft-reviews';
import { byId, byTagName, byTestId, renderWithQueries, testIdsStartingWith } from '@/test/render';
import { AdminNav } from './admin-nav';

vi.mock('next/navigation', () => ({ usePathname: () => '/admin/sources' }));

/**
 * 관리자 메뉴 as drawn (#395, ADR-0216, M15-D32): a `nav` named 관리자 메뉴, one group per area named
 * by its label, the areas' links in order, the open screen's marked. lib/admin-nav.test.ts holds
 * what goes where; this, what the menu makes of it.
 */
describe('AdminNav', () => {
  const html = renderWithQueries(<AdminNav />);

  it('is a navigation landmark named 관리자 메뉴 that holds every area', () => {
    expect(html).toMatch(/^<nav\b[^>]*\sdata-testid="admin-nav"/);
    expect(byTestId(html, 'admin-nav')?.attributes['aria-label']).toBe('관리자 메뉴');
    expect(testIdsStartingWith(html, 'admin-nav-area-')).toEqual(
      ADMIN_NAV.map((area) => `admin-nav-area-${area.key}`),
    );
  });

  it('names each area’s group by its label, and draws its entries after it', () => {
    for (const area of ADMIN_NAV) {
      const group = byTestId(html, `admin-nav-area-${area.key}`);
      expect(group?.attributes.role).toBe('group');
      const labelId = group?.attributes['aria-labelledby'] ?? '';
      expect(byId(html, labelId)?.text).toBe(area.label);
      const entries = area.items.map((item) => item.label);
      expect(group?.text).toBe(`${area.label}${entries.join('')}`);
    }
  });

  it('links every screen in the menu’s order', () => {
    const links = byTagName(html, 'a').map((anchor) => [anchor.attributes.href, anchor.text]);
    expect(links).toEqual(
      ADMIN_NAV.flatMap((area) => area.items.map((item) => [item.href, item.label])),
    );
    expect(links).toContainEqual(['/admin/calendar', copy.adminNavSchedules]);
    expect(links).toContainEqual(['/admin/series', copy.adminNavSeries]);
  });

  it('marks the link of the screen on show, and no other', () => {
    const marked = byTagName(html, 'a').filter((anchor) => 'aria-current' in anchor.attributes);
    expect(
      marked.map(({ text, attributes }) => [text, attributes.href, attributes['aria-current']]),
    ).toEqual([[copy.adminNavSources, '/admin/sources', 'page']]);
  });

  it('counts the urgent drafts beside 검수 대기, and draws no number for none', () => {
    const badge = (reviews: number, hasMore = false) =>
      byTestId(
        renderWithQueries(<AdminNav />, [
          [ME_QUERY_KEY, { id: 'admin-a', profile: { role: 'admin' } }],
          [draftQueueKey('admin-a', 'urgent', 0), { reviews: Array(reviews).fill({}), hasMore }],
        ]),
        'admin-nav-urgent-drafts',
      )?.text;
    expect(badge(0)).toBeUndefined();
    expect(badge(2)).toBe('긴급 초안 2건');
    expect(badge(30, true)).toBe('긴급 초안 30+건');
    expect(byTestId(html, 'admin-nav-urgent-drafts')).toBeUndefined();
  });
});
