import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { ADMIN_NAV } from '@/lib/admin-nav';
import { byId, byTagName, byTestId, renderWithQueries, testIdsStartingWith } from '@/test/render';
import { AdminNav } from './admin-nav';

/**
 * 관리자 메뉴 as drawn (#395, ADR-0216, M15-D32): a `nav` named 관리자 메뉴, one group per area named
 * by its label, the areas' links in order, and a place for a screen not built yet drawn as its name
 * and '준비 중' with no link. lib/admin-nav.test.ts holds what goes where; this, what the menu makes
 * of it.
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
      const entries = area.items.map((item) =>
        item.kind === 'link' ? item.label : `${item.label}${copy.adminNavPending}`,
      );
      expect(group?.text).toBe(`${area.label}${entries.join('')}`);
    }
  });

  it('links every screen in the menu’s order, and nothing for a place not built yet', () => {
    const links = byTagName(html, 'a').map((anchor) => [anchor.attributes.href, anchor.text]);
    expect(links).toEqual(
      ADMIN_NAV.flatMap((area) =>
        area.items.flatMap((item) => (item.kind === 'link' ? [[item.href, item.label]] : [])),
      ),
    );
    for (const key of ['keywords', 'sources', 'schedules', 'series']) {
      const place = byTestId(html, `admin-nav-pending-${key}`);
      expect(place?.text.endsWith(copy.adminNavPending), key).toBe(true);
      const name = place?.text.slice(0, -copy.adminNavPending.length) ?? '';
      expect(
        links.some(([, text]) => text === name),
        key,
      ).toBe(false);
    }
  });
});
