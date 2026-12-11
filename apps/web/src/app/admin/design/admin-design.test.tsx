import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import { byTestId, renderWithQueries, testIdsStartingWith } from '@/test/render';
import { AdminDesign } from './admin-design';

describe('AdminDesign (#396, ADR-0217)', () => {
  it('offers the three designs, the default marked and picked before the tab is read', () => {
    const html = renderWithQueries(<AdminDesign />);
    expect(html).toContain(copy.adminDesign);
    expect(html).toContain(copy.adminDesignIntro);
    expect(testIdsStartingWith(html, 'design-option-')).toEqual([
      'design-option-current',
      'design-option-clean',
      'design-option-dolmaeng',
    ]);
    expect(byTestId(html, 'design-option-current')?.text).toContain('기존 디자인');
    expect(byTestId(html, 'design-option-clean')?.text).toContain(`클린${copy.designDefaultBadge}`);
    expect(byTestId(html, 'design-option-dolmaeng')?.text).not.toContain(copy.designDefaultBadge);
    // The server and the first paint know no preview: the default is checked, nothing to end.
    expect(byTestId(html, 'design-option-clean')?.attributes['data-state']).toBe('checked');
    expect(byTestId(html, 'design-option-dolmaeng')?.attributes['data-state']).toBe('unchecked');
    expect(byTestId(html, 'design-preview-off')).toBeUndefined();
    // The pick is kept under the account, so the choice waits for the profile.
    expect(byTestId(html, 'design-option-dolmaeng')?.attributes['data-disabled']).toBe('');
  });

  it('lets the admin pick once the profile is read', () => {
    const html = renderWithQueries(<AdminDesign />, [
      [ME_QUERY_KEY, { id: 'admin-1', profile: { role: 'admin' } }],
    ]);
    expect(byTestId(html, 'design-option-clean')?.attributes['data-state']).toBe('checked');
    expect(byTestId(html, 'design-option-dolmaeng')?.attributes['data-disabled']).toBeUndefined();
  });
});
