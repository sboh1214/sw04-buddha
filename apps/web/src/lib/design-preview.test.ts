import { afterEach, describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { DESIGNS } from '@/theme/designs';
import {
  DESIGN_PREVIEW_KEY,
  currentDesignPreview,
  designHint,
  designName,
  readDesignPreview,
  subscribeDesignPreview,
  writeDesignPreview,
} from './design-preview';

/** A tab's `sessionStorage` and the `window` events this module raises, without a browser. */
function fakeTab() {
  const items = new Map<string, string>();
  const listeners = new Map<string, Set<() => void>>();
  const sessionStorage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
  const window = {
    sessionStorage,
    addEventListener: (type: string, listener: () => void) => {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, listener: () => void) =>
      void listeners.get(type)?.delete(listener),
    dispatchEvent: (event: Event) => {
      for (const listener of listeners.get(event.type) ?? []) listener();
      return true;
    },
  };
  vi.stubGlobal('window', window);
  return { items };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('design preview (#396, ADR-0217)', () => {
  it('reads only a design other than the default from the storage', () => {
    const storage = (value: string | null) => ({ getItem: () => value });
    expect(readDesignPreview(storage('dolmaeng'))).toBe('dolmaeng');
    expect(readDesignPreview(storage('current'))).toBe('current');
    // The default is no preview; anything else is not a design.
    expect(readDesignPreview(storage('clean'))).toBeNull();
    for (const value of [null, '', 'kalshi', 'DOLMAENG', '<script>']) {
      expect(readDesignPreview(storage(value))).toBeNull();
    }
    expect(readDesignPreview(null)).toBeNull();
    // A browser that refuses the storage has no preview rather than an error.
    const refusing = {
      getItem: () => {
        throw new Error('SecurityError');
      },
    };
    expect(readDesignPreview(refusing)).toBeNull();
  });

  it('has none on the server, where there is no tab', () => {
    expect(currentDesignPreview()).toBeNull();
    expect(() => writeDesignPreview('dolmaeng')).not.toThrow();
  });

  it('keeps a pick in this tab’s storage, tells the tab, and clears it for the default', () => {
    const { items } = fakeTab();
    const changed = vi.fn();
    const unsubscribe = subscribeDesignPreview(changed);
    writeDesignPreview('dolmaeng');
    expect(items.get(DESIGN_PREVIEW_KEY)).toBe('dolmaeng');
    expect(currentDesignPreview()).toBe('dolmaeng');
    writeDesignPreview('current');
    expect(currentDesignPreview()).toBe('current');
    writeDesignPreview('clean');
    expect(items.has(DESIGN_PREVIEW_KEY)).toBe(false);
    writeDesignPreview('dolmaeng');
    writeDesignPreview(null);
    expect(items.has(DESIGN_PREVIEW_KEY)).toBe(false);
    expect(currentDesignPreview()).toBeNull();
    expect(changed).toHaveBeenCalledTimes(5);
    unsubscribe();
    writeDesignPreview('dolmaeng');
    expect(changed).toHaveBeenCalledTimes(5);
  });

  it('names each design as the screen writes it', () => {
    expect(DESIGNS.map(designName)).toEqual([
      copy.designCurrent,
      copy.designClean,
      copy.designDolmaeng,
    ]);
    expect(DESIGNS.map(designName)).toEqual(['기존 디자인', '클린', '돌맹']);
    expect(DESIGNS.map(designHint)).toEqual([
      copy.designCurrentHint,
      copy.designCleanHint,
      copy.designDolmaengHint,
    ]);
  });
});
