import { copy } from '@/copy';
import { DEFAULT_DESIGN, type Design, isDesign } from '@/theme/designs';

/**
 * 디자인 미리보기 (#396, ADR-0217; M15-Q10): the design an admin picked on /admin/design, kept in
 * this tab's `sessionStorage` — so it lasts through reloads and links in the tab and ends with it,
 * and no other tab, browser or account sees it. Nothing here decides who sees it: the root takes
 * the design only for an account whose profile says admin (components/ui/design-preview.tsx), so a
 * value a member writes into the storage by hand draws nothing. Members always get
 * `DEFAULT_DESIGN`; picking it clears the preview rather than storing it.
 */

/** The `sessionStorage` key. */
export const DESIGN_PREVIEW_KEY = 'buddha:design-preview';

/** Fired on `window` when this tab's preview changes: `sessionStorage` tells only other tabs. */
const CHANGE_EVENT = 'buddha:design-preview-change';

/** The design kept in `storage`, or null for none or for anything that is not a design. */
export function readDesignPreview(storage: Pick<Storage, 'getItem'> | null): Design | null {
  try {
    const value = storage?.getItem(DESIGN_PREVIEW_KEY) ?? null;
    return isDesign(value) && value !== DEFAULT_DESIGN ? value : null;
  } catch {
    // A browser that refuses storage (a sandboxed frame, a blocked site) has no preview.
    return null;
  }
}

/** The storage of this tab, if the browser lets it be read. */
function tabStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/** This tab's preview (`useSyncExternalStore`'s snapshot). */
export function currentDesignPreview(): Design | null {
  return readDesignPreview(tabStorage());
}

/** Keeps `design` for this tab — or clears it, for null or the default design — and says so. */
export function writeDesignPreview(design: Design | null): void {
  const storage = tabStorage();
  if (storage === null) return;
  try {
    if (design === null || design === DEFAULT_DESIGN) storage.removeItem(DESIGN_PREVIEW_KEY);
    else storage.setItem(DESIGN_PREVIEW_KEY, design);
  } catch {
    return;
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

/** Calls `onChange` whenever this tab's preview changes (`useSyncExternalStore`'s subscribe). */
export function subscribeDesignPreview(onChange: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => window.removeEventListener(CHANGE_EVENT, onChange);
}

/** A design's name as the screens write it. */
export function designName(design: Design): string {
  switch (design) {
    case 'current':
      return copy.designCurrent;
    case 'clean':
      return copy.designClean;
    case 'dolmaeng':
      return copy.designDolmaeng;
  }
}

/** The one line under a design's name on /admin/design. */
export function designHint(design: Design): string {
  switch (design) {
    case 'current':
      return copy.designCurrentHint;
    case 'clean':
      return copy.designCleanHint;
    case 'dolmaeng':
      return copy.designDolmaengHint;
  }
}
