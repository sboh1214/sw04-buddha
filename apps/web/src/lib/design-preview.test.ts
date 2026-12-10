import { afterEach, describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { DESIGNS } from '@/theme/designs';
import {
  DESIGN_PREVIEW_KEY,
  clearDesignPreview,
  currentDesignPreview,
  designHint,
  designName,
  designPreviewFor,
  parseDesignPreview,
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
  /** The value `writeDesignPreview` keeps for `design` picked by `account`. */
  const kept = (design: string, account: string) => JSON.stringify({ design, account });

  it('reads only a design other than the default, with the account that picked it', () => {
    const storage = (value: string | null) => ({ getItem: () => value });
    expect(readDesignPreview(storage(kept('dolmaeng', 'admin-1')))).toEqual({
      design: 'dolmaeng',
      account: 'admin-1',
    });
    expect(readDesignPreview(storage(kept('current', 'admin-1')))?.design).toBe('current');
    // The default is no preview; anything else is not a pick.
    expect(readDesignPreview(storage(kept('clean', 'admin-1')))).toBeNull();
    for (const value of [
      null,
      '',
      'dolmaeng',
      'null',
      '[]',
      kept('kalshi', 'admin-1'),
      kept('DOLMAENG', 'admin-1'),
      kept('dolmaeng', ''),
      JSON.stringify({ design: 'dolmaeng' }),
      JSON.stringify({ design: 'dolmaeng', account: 1 }),
      '<script>',
    ]) {
      expect(readDesignPreview(storage(value)), String(value)).toBeNull();
    }
    expect(parseDesignPreview(null)).toBeNull();
    expect(readDesignPreview(null)).toBeNull();
    // A browser that refuses the storage has no preview rather than an error.
    const refusing = {
      getItem: () => {
        throw new Error('SecurityError');
      },
    };
    expect(readDesignPreview(refusing)).toBeNull();
  });

  it('draws a pick only for the admin account that made it', () => {
    const pick = { design: 'dolmaeng', account: 'admin-1' } as const;
    const account = (id: string, role: 'user' | 'admin') => ({ id, profile: { role } });
    expect(designPreviewFor(pick, account('admin-1', 'admin'))).toBe('dolmaeng');
    // A member who wrote the key by hand — their own id in it, or the admin's.
    expect(designPreviewFor({ ...pick, account: 'member-1' }, account('member-1', 'user'))).toBe(
      null,
    );
    expect(designPreviewFor(pick, account('admin-1', 'user'))).toBeNull();
    // Another admin signed in on the same tab, the profile not read yet, signed out.
    expect(designPreviewFor(pick, account('admin-2', 'admin'))).toBeNull();
    expect(designPreviewFor(pick, undefined)).toBeNull();
    expect(designPreviewFor(null, account('admin-1', 'admin'))).toBeNull();
  });

  it('has none on the server, where there is no tab', () => {
    expect(currentDesignPreview()).toBeNull();
    expect(() => {
      writeDesignPreview({ design: 'dolmaeng', account: 'admin-1' });
    }).not.toThrow();
  });

  it('keeps a pick in this tab’s storage, tells the tab, and clears it for the default', () => {
    const { items } = fakeTab();
    const changed = vi.fn();
    const unsubscribe = subscribeDesignPreview(changed);
    const current = () => parseDesignPreview(currentDesignPreview());
    writeDesignPreview({ design: 'dolmaeng', account: 'admin-1' });
    expect(items.get(DESIGN_PREVIEW_KEY)).toBe(kept('dolmaeng', 'admin-1'));
    expect(current()).toEqual({ design: 'dolmaeng', account: 'admin-1' });
    // The snapshot is the string kept, so the same pick reads as the same snapshot.
    expect(currentDesignPreview()).toBe(currentDesignPreview());
    writeDesignPreview({ design: 'current', account: 'admin-1' });
    expect(current()?.design).toBe('current');
    writeDesignPreview({ design: 'clean', account: 'admin-1' });
    expect(items.has(DESIGN_PREVIEW_KEY)).toBe(false);
    writeDesignPreview({ design: 'dolmaeng', account: 'admin-1' });
    writeDesignPreview(null);
    expect(items.has(DESIGN_PREVIEW_KEY)).toBe(false);
    expect(currentDesignPreview()).toBeNull();
    expect(changed).toHaveBeenCalledTimes(5);
    unsubscribe();
    writeDesignPreview({ design: 'dolmaeng', account: 'admin-1' });
    expect(changed).toHaveBeenCalledTimes(5);
  });

  it('ends the tab’s preview on 로그아웃 and 탈퇴, telling the tab only when there was one', () => {
    const { items } = fakeTab();
    const changed = vi.fn();
    subscribeDesignPreview(changed);
    clearDesignPreview();
    expect(changed).not.toHaveBeenCalled();
    writeDesignPreview({ design: 'dolmaeng', account: 'admin-1' });
    clearDesignPreview();
    expect(items.has(DESIGN_PREVIEW_KEY)).toBe(false);
    expect(changed).toHaveBeenCalledTimes(2);
    // A value that is not a pick goes too: it is still the account's leftover.
    items.set(DESIGN_PREVIEW_KEY, 'not-a-pick');
    clearDesignPreview();
    expect(items.has(DESIGN_PREVIEW_KEY)).toBe(false);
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
