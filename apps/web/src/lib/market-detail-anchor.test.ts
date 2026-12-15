import { afterEach, describe, expect, it, vi } from 'vitest';
import { revealMarketAnchor } from './market-detail-anchor';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function followFragment() {
  vi.useFakeTimers();
  const browser = Object.assign(new EventTarget(), { scrollY: 0 });
  const root = { scrollHeight: 3200, clientHeight: 812 };
  const page = { activeElement: null as EventTarget | null, scrollingElement: root };
  const layout = { anchorY: 1800 };
  const target = Object.assign(new EventTarget(), {
    focus: vi.fn(() => {
      page.activeElement = target;
    }),
    scrollIntoView: vi.fn(() => {
      browser.scrollY = Math.min(layout.anchorY - 147, root.scrollHeight - root.clientHeight);
    }),
    getBoundingClientRect: () => ({ top: layout.anchorY - browser.scrollY }),
  });
  let resize = () => {};
  vi.stubGlobal('window', browser);
  vi.stubGlobal('document', page);
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => setTimeout(callback, 16));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly notify: () => void) {}
      observe() {
        resize = this.notify;
      }
      disconnect() {
        resize = () => {};
      }
    },
  );
  const stop = revealMarketAnchor(target as unknown as HTMLElement, {} as HTMLElement);
  vi.advanceTimersByTime(16);
  return { browser, root, layout, target, resize: () => resize(), stop };
}

describe('market detail fragment alignment (#458)', () => {
  it('keeps the heading aligned through native anchoring, partial scroll and late fills', () => {
    const { browser, layout, target, resize, stop } = followFragment();
    layout.anchorY += 50;
    browser.scrollY += 50;
    resize();
    expect(target.scrollIntoView).toHaveBeenCalledTimes(1);
    layout.anchorY += 140;
    browser.scrollY += 40;
    browser.dispatchEvent(new Event('scroll'));
    resize();
    expect(target.getBoundingClientRect().top).toBe(147);
    vi.advanceTimersByTime(30_000);
    layout.anchorY += 240;
    resize();
    expect(target.getBoundingClientRect().top).toBe(147);
    expect(target.scrollIntoView).toHaveBeenCalledTimes(3);
    expect(target.focus).toHaveBeenCalledTimes(1);
    stop();
    layout.anchorY += 50;
    resize();
    expect(target.scrollIntoView).toHaveBeenCalledTimes(3);
  });

  it('keeps following a link after the page briefly shrinks below its original scroll offset', () => {
    const { browser, root, layout, target, resize } = followFragment();
    root.scrollHeight = 2200;
    browser.scrollY = root.scrollHeight - root.clientHeight;
    resize();
    layout.anchorY += 850;
    root.scrollHeight += 1600;
    resize();
    expect(target.getBoundingClientRect().top).toBe(147);
  });

  it('respects a scroll away from the bottom while the page is shrinking', () => {
    const { browser, root, layout, target, resize } = followFragment();
    root.scrollHeight = 2200;
    browser.scrollY = 300;
    browser.dispatchEvent(new Event('scroll'));
    layout.anchorY += 700;
    resize();
    expect(target.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it.each(['scroll', 'keydown', 'wheel', 'pointerdown', 'touchstart', 'blur'])(
    'leaves the reader alone after %s even if another panel moves',
    (event) => {
      const { browser, layout, target, resize } = followFragment();
      if (event === 'scroll') browser.scrollY -= 600;
      (event === 'blur' ? target : browser).dispatchEvent(new Event(event));
      layout.anchorY += 700;
      resize();
      expect(target.scrollIntoView).toHaveBeenCalledTimes(1);
      expect(target.focus).toHaveBeenCalledTimes(1);
    },
  );
});
