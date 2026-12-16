import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import { byTestId, renderWithQueries } from '@/test/render';
import { DESIGNS } from '@/theme/designs';
import { GALLERY_SAMPLES } from '../gallery-examples';
import { DesignGallery, GalleryContents } from './design-gallery';

const session = vi.hoisted(() =>
  vi.fn(() => ({ isPending: true, data: null as null | { user: { id: string } } })),
);
vi.mock('@/lib/use-session', () => ({ useSession: session }));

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
    expect(html).not.toMatch(/<h[12]\b/);
    expect(html.match(/<h3\b/g)).toHaveLength(1);
    expect(html.match(/<h4\b/g)).toHaveLength(6);
    expect(html.match(/<h5\b/g)).toHaveLength(18);
    expect(html.match(/aria-labelledby="gallery-\w+ gallery-label-/g)).toHaveLength(18);
  });

  it('withholds the previous admin profile during an account switch', () => {
    session.mockReturnValue({ isPending: false, data: { user: { id: 'current' } } });
    const draw = (id: string, role: string) =>
      renderWithQueries(<DesignGallery />, [[ME_QUERY_KEY, { id, profile: { role } }]]);
    try {
      expect(draw('previous', 'admin')).not.toContain(copy.designSampleTitle);
      expect(draw('current', 'user')).not.toContain(copy.designSampleTitle);
      expect(draw('current', 'admin')).toContain(copy.designSampleTitle);
    } finally {
      session.mockReset();
    }
  });
});
