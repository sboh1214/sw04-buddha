import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import type { ThemeSummary } from '@/lib/api';
import { HOME_THEMES_KEY } from '@/lib/themes';
import { byTagName, byTestId, renderWithQueries } from '@/test/render';
import { HomeThemes } from './home-themes';

describe('HomeThemes (#445)', () => {
  const theme = (id: string, status: ThemeSummary['status']): ThemeSummary => ({
    id,
    slug: `theme-${id}`,
    name: `주제 ${id}`,
    startDate: status === 'ongoing' ? null : '2026-10-20',
    endDate: status === 'ongoing' ? null : '2026-11-03',
    status,
  });

  const row = (page: ThemeSummary[]) =>
    renderWithQueries(<HomeThemes />, [[HOME_THEMES_KEY, page]]);

  it('keeps the complete featured order across ended, undated and upcoming themes', () => {
    const themes = [
      theme('b', 'ended'),
      theme('a', 'ongoing'),
      theme('c', 'upcoming'),
      theme('g', 'ongoing'),
      theme('d', 'upcoming'),
      theme('f', 'ended'),
      theme('e', 'ongoing'),
    ];
    const html = row(themes);
    expect(byTagName(html, 'h2').map((element) => element.text)).toEqual([copy.homeThemesFeatured]);
    expect(byTagName(html, 'a').map(({ attributes, text }) => [attributes.href, text])).toEqual([
      ...themes.map(({ slug, name }) => [`/themes/${slug}`, name]),
      ['/themes', '모든 주제'],
    ]);
  });

  it('keeps the list in reach with no recommendations or while waiting for them', () => {
    for (const html of [row([]), renderWithQueries(<HomeThemes />)]) {
      expect(byTagName(html, 'h2')).toHaveLength(0);
      expect(byTagName(html, 'a')).toHaveLength(1);
      expect(byTestId(html, 'home-themes-all')?.attributes.href).toBe('/themes');
      expect(byTestId(html, 'home-themes-all')?.text).toBe(copy.homeThemesAll);
    }
  });
});
