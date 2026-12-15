import { afterEach, describe, expect, it, vi } from 'vitest';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';
import { byTestId, renderWithQueries } from '@/test/render';
import { MarketShareButton, shareMarket } from './market-share-button';

vi.mock('@/components/ui/toaster', () => ({ toaster: { create: vi.fn() } }));

const market = { slug: '기준금리-2027', title: '기준금리가 내려갈까요?' };
const origin = 'https://example.org:8443';
const url = origin + '/markets/' + encodeURIComponent(market.slug);

function browser(apis: object) {
  vi.stubGlobal('window', { location: new URL(origin + '/markets/old?view=mine#orders') });
  vi.stubGlobal('navigator', apis);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('MarketShareButton', () => {
  it('renders a named button on the server without reading the visitor’s location', () => {
    const html = renderWithQueries(<MarketShareButton {...market} />);
    expect(html).toContain('<button');
    expect(byTestId(html, 'market-share')?.attributes).toMatchObject({
      type: 'button',
      'aria-label': copy.marketShare,
      title: copy.marketShare,
    });
    expect(html).toContain('aria-hidden="true"');
  });

  it('opens the native sheet immediately with just the title and canonical public link', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    const writeText = vi.fn();
    browser({ share, clipboard: { writeText } });
    const pending = shareMarket(market);
    expect(share).toHaveBeenCalledExactlyOnceWith({ title: market.title, url });
    await pending;
    expect(writeText).not.toHaveBeenCalled();
    expect(toaster.create).not.toHaveBeenCalled();
  });

  it('does not replace the clipboard or show an error after cancellation', async () => {
    const share = vi.fn().mockRejectedValue(new DOMException('Cancelled', 'AbortError'));
    const writeText = vi.fn();
    browser({ share, clipboard: { writeText } });
    await shareMarket(market);
    expect(writeText).not.toHaveBeenCalled();
    expect(toaster.create).not.toHaveBeenCalled();
  });

  it.each(['absent', 'unsupported', 'denied'])(
    'copies only the clean URL when native sharing is %s',
    async (reason) => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      const share = vi.fn().mockRejectedValue(new DOMException('Denied', 'NotAllowedError'));
      browser({
        ...(reason === 'absent' ? {} : { share }),
        canShare: () => reason !== 'unsupported',
        clipboard: { writeText },
      });
      await shareMarket(market);
      expect(share).toHaveBeenCalledTimes(reason === 'denied' ? 1 : 0);
      expect(writeText).toHaveBeenCalledExactlyOnceWith(url);
      expect(toaster.create).toHaveBeenCalledExactlyOnceWith({
        type: 'success',
        title: copy.marketShareCopied,
      });
    },
  );

  it.each(['absent', 'denied'])(
    'explains how to copy manually when the clipboard is %s',
    async (reason) => {
      const writeText = vi.fn().mockRejectedValue(new DOMException('Denied', 'NotAllowedError'));
      browser(reason === 'absent' ? {} : { clipboard: { writeText } });
      await shareMarket(market);
      expect(toaster.create).toHaveBeenCalledExactlyOnceWith({
        type: 'error',
        title: copy.marketShareFailed,
      });
    },
  );
});
