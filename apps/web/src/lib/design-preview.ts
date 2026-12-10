import { copy } from '@/copy';
import { DEFAULT_DESIGN, type Design, isDesign } from '@/theme/designs';
import type { Me } from './api';

/**
 * 디자인 미리보기 (#396, ADR-0217; M15-Q10): the design an admin picked on /admin/design and the
 * account that picked it, kept in this tab's `sessionStorage` — so it lasts through reloads and
 * links in the tab and ends with it, and no other tab or browser sees it. Nothing here decides who
 * sees it: the root takes the design only while the profile is the picking account's and says
 * admin (`designPreviewFor`, components/ui/design-preview.tsx), so a value a member writes into
 * the storage by hand draws nothing, and neither does another admin's pick left in a tab that
 * signed out and in again. Members always get `DEFAULT_DESIGN`; picking it clears the preview
 * rather than storing it, and so do 로그아웃 and 탈퇴 in this tab (`clearDesignPreview`).
 */

/** The `sessionStorage` key. */
export const DESIGN_PREVIEW_KEY = 'buddha:design-preview';

/** Fired on `window` when this tab's preview changes: `sessionStorage` tells only other tabs. */
const CHANGE_EVENT = 'buddha:design-preview-change';

/** A preview: the design picked, and the account (`Me.id`) that picked it. */
export interface DesignPreviewPick {
  design: Design;
  account: string;
}

/**
 * A kept value read back: the pick, or null for none and for anything that is not one — another
 * shape, the default design, a design that does not exist, no account.
 */
export function parseDesignPreview(raw: string | null): DesignPreviewPick | null {
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const { design, account } = value as Record<string, unknown>;
  return isDesign(design) && design !== DEFAULT_DESIGN && typeof account === 'string' && account
    ? { design, account }
    : null;
}

/** The value kept in `storage`, as written, or null. */
function keptValue(storage: Pick<Storage, 'getItem'> | null): string | null {
  try {
    return storage?.getItem(DESIGN_PREVIEW_KEY) ?? null;
  } catch {
    // A browser that refuses storage (a sandboxed frame, a blocked site) has no preview.
    return null;
  }
}

/** The pick kept in `storage`, or null. */
export function readDesignPreview(
  storage: Pick<Storage, 'getItem'> | null,
): DesignPreviewPick | null {
  return parseDesignPreview(keptValue(storage));
}

/** The storage of this tab, if the browser lets it be read. */
function tabStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * This tab's kept value as written (`useSyncExternalStore`'s snapshot: a string, so the same pick
 * reads as the same snapshot); `parseDesignPreview` makes it a pick.
 */
export function currentDesignPreview(): string | null {
  return keptValue(tabStorage());
}

/**
 * The design this tab draws for the account `me` is: the kept pick's while `me` is the account
 * that picked it and says admin, otherwise none — for a member, a visitor, a profile not read yet,
 * and an admin who is not the one that picked.
 */
export function designPreviewFor(
  pick: DesignPreviewPick | null,
  me: (Pick<Me, 'id'> & { profile: Pick<Me['profile'], 'role'> }) | undefined,
): Design | null {
  return pick !== null && me?.profile.role === 'admin' && me.id === pick.account
    ? pick.design
    : null;
}

/** Keeps `pick` for this tab — or clears it, for null or the default design — and says so. */
export function writeDesignPreview(pick: DesignPreviewPick | null): void {
  const storage = tabStorage();
  if (storage === null) return;
  try {
    if (pick === null || pick.design === DEFAULT_DESIGN) storage.removeItem(DESIGN_PREVIEW_KEY);
    else
      storage.setItem(
        DESIGN_PREVIEW_KEY,
        JSON.stringify({ design: pick.design, account: pick.account }),
      );
  } catch {
    return;
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

/**
 * Ends this tab's preview, if it keeps one: 로그아웃 and 탈퇴 (`forgetAccountInTab`) take it with
 * the rest the account left here. The account binding (`designPreviewFor`) still guards a tab
 * that hears of a sign-out only from SessionCacheGuard.
 */
export function clearDesignPreview(): void {
  if (currentDesignPreview() !== null) writeDesignPreview(null);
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
