import { type AdminDailyOperations } from '@buddha/shared';
import { type QueryClient, type QueryKey } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { dailyOperationsKey, observedDay } from '@/hooks/use-admin-daily-operations';
import { adminOperationsClosingKey } from '@/hooks/use-admin-operations';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import { ApiError } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { byTestId, renderWithQueries, testIdsStartingWith } from '@/test/render';
import { AdminOperations } from './admin-operations';
import { DailyOperations } from './daily-operations';

vi.mock('@/lib/use-session', () => ({
  useSession: () => ({ data: { user: { id: 'admin-a' } }, isPending: false }),
}));

const actor = { id: 'admin-a', profile: { role: 'admin' } };
const key = dailyOperationsKey(actor.id);
const today: AdminDailyOperations = {
  day: '2026-12-17',
  asOf: '2026-12-16T15:10:00.000Z',
  check: null,
  reconciliationHolds: 1,
  settlementRetries: 2,
  unreviewedDrafts: 3,
  pendingReviews: 4,
  openingHolds: 5,
  reconciliationFailures: 6,
  generationFailures: 7,
  makerProtections: 8,
  makerFaults: 1009,
  urgentStops: 10,
};

const failure = (key: QueryKey, error: Error) => (client: QueryClient) => {
  client.getQueryCache().find({ queryKey: key, exact: true })?.setState({ error, status: 'error' });
};

function view(data: AdminDailyOperations = today, prepare?: (client: QueryClient) => void) {
  return renderWithQueries(
    <DailyOperations />,
    [
      [ME_QUERY_KEY, actor],
      [key, observedDay(data, 10)],
    ],
    (client) => {
      client.setDefaultOptions({ queries: { refetchOnMount: false, retry: false } });
      prepare?.(client);
    },
  );
}

describe('daily operations checklist', () => {
  it('links all five backlogs and five KST event counts and makes urgent reasons legible without color', () => {
    const html = view();
    expect(byTestId(html, 'admin-daily-day')?.text).toBe('2026-12-17 · 00:10 기준 (한국 시각)');
    expect(testIdsStartingWith(html, 'admin-daily-count-')).toHaveLength(10);
    const expected = [
      ['reconciliationHolds', '1건', '/admin/audit-failures'],
      ['settlementRetries', '2건', '/admin/operations?list=failures'],
      ['unreviewedDrafts', '3건', '/admin/markets?status=draft#admin-market-list'],
      ['pendingReviews', '4건', '/admin/markets/reviews'],
      ['openingHolds', '5건', '/admin/markets'],
      ['reconciliationFailures', '6건', '/admin/audit-failures'],
      ['generationFailures', '7건', '/admin/alerts?group=generation&day=2026-12-17'],
      ['makerProtections', '8건', '/admin/alerts?group=protection&day=2026-12-17'],
      ['makerFaults', '1,009건', '/admin/alerts?group=fault&day=2026-12-17'],
      ['urgentStops', '10건', '/admin/alerts?group=urgent&day=2026-12-17'],
    ] as const;
    for (const [name, count, href] of expected) {
      expect(byTestId(html, `admin-daily-${name}`)?.attributes.href).toBe(href);
      expect(byTestId(html, `admin-daily-count-${name}`)?.text).toBe(count);
    }
    expect(byTestId(html, 'admin-daily-urgent')?.text).toBe('즉시 확인 필요');
    expect(byTestId(html, 'admin-daily-check')?.text).toBe('오늘 점검 완료');
    expect(byTestId(html, 'admin-daily-check')?.attributes).not.toHaveProperty('disabled');
    expect(byTestId(html, 'admin-daily-checked')).toBeUndefined();
    expect(html).toContain(copy.adminDailyShared);
  });

  it('shows the original administrator and KST time with current counts and no second check', () => {
    const check = { day: today.day, checkedBy: 'admin-b', checkedAt: '2026-12-16T15:04:26.000Z' };
    const html = view({ ...today, check, urgentStops: 0 });
    expect(byTestId(html, 'admin-daily-check')).toBeUndefined();
    const checked = byTestId(html, 'admin-daily-checked');
    expect(checked?.text).toContain(formatKst(check.checkedAt));
    expect(checked?.text).toContain(check.checkedBy);
    expect(byTestId(html, 'admin-daily-urgent')).toBeUndefined();
    expect(byTestId(html, 'admin-daily-count-urgentStops')?.text).toBe('0건');
    expect(byTestId(html, 'admin-daily-refresh')).toBeDefined();
  });

  it('drops cached counts, actor and action on account changes or refusal of either read', () => {
    for (const patch of [
      failure(ME_QUERY_KEY, new ApiError(401, undefined)),
      failure(key, new ApiError(403, undefined)),
      (client: QueryClient) => client.setQueryData(ME_QUERY_KEY, { ...actor, id: 'admin-b' }),
      (client: QueryClient) =>
        client.setQueryData(ME_QUERY_KEY, { ...actor, profile: { role: 'member' } }),
    ]) {
      const html = view(today, patch);
      expect(byTestId(html, 'admin-daily-error')).toBeDefined();
      expect(testIdsStartingWith(html, 'admin-daily-count-')).toHaveLength(0);
      expect(byTestId(html, 'admin-daily-check')).toBeUndefined();
    }
  });

  it('disables checking after a failed refresh', () => {
    const html = view(today, failure(key, new Error('offline')));
    expect(byTestId(html, 'admin-daily-error')?.text).toContain(copy.marketRefreshFailed);
    expect(byTestId(html, 'admin-daily-check')?.attributes).toHaveProperty('disabled');
  });

  it('keeps the existing operations lists when the server has no checklist API', () => {
    const html = renderWithQueries(
      <AdminOperations view={{ list: 'closing', within: '24h', filter: 'all' }} />,
      [
        [ME_QUERY_KEY, actor],
        [
          adminOperationsClosingKey('24h'),
          { pages: [{ items: [], nextCursor: null }], pageParams: [undefined] },
        ],
      ],
      (client) => {
        client.setQueryDefaults(key, { retryOnMount: false });
        client
          .getQueryCache()
          .build(client, { queryKey: key })
          .setState({ status: 'error', error: new ApiError(404, undefined) });
      },
    );
    expect(byTestId(html, 'admin-daily-error')?.text).toContain(copy.adminDailyReadError);
    expect(byTestId(html, 'admin-operations-list-failures')).toBeDefined();
    expect(byTestId(html, 'admin-operations-closing-empty')).toBeDefined();
  });
});
