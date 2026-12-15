import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import { byTestId, renderWithQueries } from '@/test/render';
import { DESIGNS } from '@/theme/designs';
import { GALLERY_SAMPLES } from '../gallery-examples';
import { DesignGallery, GalleryContents } from './design-gallery';

describe('admin gallery (#469)', () => {
  it('does not display samples from a cached admin profile before the session is known', () => {
    const html = renderWithQueries(<DesignGallery />, [
      [ME_QUERY_KEY, { id: 'prior', profile: { role: 'admin' } }],
    ]);
    expect(byTestId(html, 'design-gallery')).toBeUndefined();
    expect(html).not.toContain(copy.designSampleTitle);
  });

  it('labels all six comparisons and uses unique DOM ids across all 18 samples', () => {
    const html = renderWithQueries(<GalleryContents />);
    expect(GALLERY_SAMPLES).toHaveLength(6);
    for (const sample of GALLERY_SAMPLES) {
      expect(byTestId(html, `design-gallery-${sample}`)?.attributes).toMatchObject({
        role: 'region',
        'aria-labelledby': `gallery-${sample}`,
      });
      for (const design of DESIGNS) {
        expect(byTestId(html, `gallery-${sample}-${design}`)?.attributes['data-design']).toBe(
          design,
        );
      }
    }
    const ids = Array.from(html.matchAll(/\sid="([^"]+)"/g), (match) => match[1]);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });
});
