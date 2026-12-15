import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import { MY_NOTIFICATIONS_PATH } from '@/lib/my';
import { HEADER_HEIGHT_PX } from '@/lib/nav';
import { notificationUnreadKey } from '@/lib/notifications';
import { byId, byTestId, renderWithQueries } from '@/test/render';
import { Nav } from './nav';

const state: { path: string; account: string | null; pending: boolean } = vi.hoisted(() => ({
  path: '/community',
  account: 'reader',
  pending: false,
}));
vi.mock('next/navigation', () => ({
  usePathname: () => state.path,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/lib/use-session', () => ({
  useSession: () => ({
    data: state.account ? { user: { id: state.account } } : null,
    isPending: state.pending,
    refetch: () => Promise.resolve(),
  }),
}));

function renderHeader(unread: number | undefined, account: string | null = 'reader') {
  const seed: [readonly unknown[], unknown][] = [];
  if (account) seed.push([ME_QUERY_KEY, { id: account, balance: { availableCoin: '1000000' } }]);
  // A disabled query can still expose cached data. No account means no dot.
  if (!account) seed.push([notificationUnreadKey(undefined), 3]);
  if (unread !== undefined) seed.push([notificationUnreadKey('reader'), unread]);
  return renderWithQueries(<Nav />, seed);
}

describe('header notifications (#454)', () => {
  beforeEach(() => {
    state.path = '/community';
    state.account = 'reader';
    state.pending = false;
  });

  it('links to the inbox, describing the dot with the same count as MY', () => {
    for (const [n, words] of [
      [1, '안 읽은 알림 1개'],
      [100, '안 읽은 알림 99개 넘게'],
    ] as const) {
      const html = renderHeader(n);
      const link = byTestId(html, 'nav-notifications');
      expect(link?.attributes.href).toBe(MY_NOTIFICATIONS_PATH);
      expect(link?.attributes['aria-label']).toBe(copy.myNotifications);
      expect(link?.attributes['aria-current']).toBeUndefined();
      const description = byId(html, link?.attributes['aria-describedby'] ?? '');
      expect(description?.text).toBe(words);
      expect(description?.attributes).toHaveProperty('hidden', '');
      expect(byId(html, 'nav-primary-my-unread-text')?.text).toBe(words);
      const dot = byTestId(html, 'nav-notifications-unread');
      expect(dot?.attributes['aria-hidden']).toBe('true');
      expect(dot?.text).toBe('');
    }
  });

  it('retains the inbox link while the count loads or is zero, without stale private text', () => {
    state.path = MY_NOTIFICATIONS_PATH;
    for (const html of [
      renderHeader(0),
      renderHeader(undefined),
      renderHeader(3, null),
      renderHeader(3, 'other'),
    ]) {
      expect(byTestId(html, 'nav-notifications')?.attributes['aria-current']).toBe('page');
      expect(byTestId(html, 'nav-notifications')?.attributes['aria-describedby']).toBeUndefined();
      expect(byTestId(html, 'nav-notifications-unread')).toBeUndefined();
      expect(byId(html, 'nav-notifications-unread-text')).toBeUndefined();
      expect(html).not.toContain('안 읽은 알림 3개');
    }
  });

  it('shows neither link nor count while hydrating or signed out, even with cached private data', () => {
    state.account = null;
    for (const pending of [true, false]) {
      state.pending = pending;
      const html = renderHeader(3);
      expect(byTestId(html, 'nav-notifications')).toBeUndefined();
      expect(byTestId(html, 'nav-notifications-unread')).toBeUndefined();
      expect(html).not.toContain('안 읽은 알림 3개');
    }
  });

  it('hides the previous member’s count until the cached profile matches the new session', () => {
    state.account = 'new-account';
    const html = renderHeader(3);
    expect(byTestId(html, 'nav-notifications')?.attributes.href).toBe(MY_NOTIFICATIONS_PATH);
    expect(byTestId(html, 'nav-notifications-unread')).toBeUndefined();
    expect(byId(html, 'nav-primary-my-unread-text')).toBeUndefined();
    expect(html).not.toContain('안 읽은 알림 3개');
  });

  it('shares one read and keeps the same fixed row on mobile and desktop', () => {
    const html = renderHeader(4);
    expect(html.match(/data-testid="nav-notifications"/g)).toHaveLength(1);
    expect(html.indexOf('data-testid="nav-search-toggle"')).toBeLessThan(
      html.indexOf('data-testid="nav-notifications"'),
    );
    expect(html.indexOf('data-testid="nav-notifications"')).toBeLessThan(
      html.indexOf('data-testid="balance-chip"'),
    );
    expect(byTestId(html, 'balance-chip')?.text).toContain('1,000,000 Coin');
    const source = readFileSync(new URL('./nav.tsx', import.meta.url), 'utf8');
    expect(source.match(/useUnreadNotifications\(\)/g)).toHaveLength(1);
    const bell = source.slice(
      source.indexOf('function NotificationLink('),
      source.indexOf('function SearchForm('),
    );
    expect(bell).toContain('prefetch={false}');
    expect(bell).toContain('boxSize="40px"');
    expect(bell).toContain('position="absolute"');
    expect(bell).not.toMatch(/hideBelow|hideFrom|refetchInterval/);
    expect(source).toMatch(/<HStack\s+h="40px"\s+mb="3"/);
    expect(source).toContain("mx={{ base: '-2', sm: '0' }}");
    expect(source).toContain("gap={{ base: '1', md: '2' }}");
    expect(source).toContain('h="46px"');
    expect(HEADER_HEIGHT_PX).toBe(107);
    const auth = readFileSync(new URL('../auth/auth-buttons.tsx', import.meta.url), 'utf8');
    expect(auth).toMatch(/@media \(max-width: 359px\)[\s\S]*flexDirection: 'column'/);
  });
});
