import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { ADMIN_CALENDAR_KEY } from '@/hooks/use-admin-calendar';
import { ADMIN_CATEGORIES_KEY } from '@/hooks/use-admin-categories';
import { ADMIN_SOURCES_KEY } from '@/hooks/use-admin-collection';
import * as calendar from '@/lib/admin-calendar';
import { type AdminCalendarEvent, ApiError } from '@/lib/api';
import { byTestId, renderWithQueries } from '@/test/render';
import { AdminCalendar } from './admin-calendar';

const category = { id: 1, nameKo: '교육', isActive: true, parentId: null };
const source = { id: 4, name: '기관', domain: 'example.org', enabled: false };
const current = { id: 'admin', nickname: '당직자', active: true };
const former = { id: 'other', nickname: '이전 담당자', active: false };
const event: AdminCalendarEvent = {
  id: '9c02e2a6-f3c6-4dde-a201-7736caf9cc65',
  title: '시험 일정',
  category,
  respondFrom: '2027-11-03T14:30:00.000Z',
  startsAt: '2027-11-17T14:30:00.000Z',
  endsAt: '2027-11-17T15:30:00.000Z',
  keywords: ['수능', '교육부'],
  memo: '오전 발표 확인',
  sources: [source],
  admins: [current, former],
  updatedBy: current,
  updatedAt: '2027-11-10T15:30:00Z',
};

function draw(
  rows: AdminCalendarEvent[],
  role: 'admin' | 'user' | null = 'admin',
  prepare?: Parameters<typeof renderWithQueries>[2],
) {
  return renderWithQueries(
    <AdminCalendar />,
    [
      [ADMIN_CALENDAR_KEY, rows],
      [ADMIN_CATEGORIES_KEY, [category]],
      [ADMIN_SOURCES_KEY, [source]],
      [['admin', 'admins', 'list'], [current]],
      [['me'], role ? { ...current, profile: { role } } : null],
    ],
    prepare,
  );
}

describe('AdminCalendar (#435)', () => {
  it('shows both KST dates and unavailable duty admins, keeping disabled sources selectable', () => {
    const html = draw([event]);
    const row = byTestId(html, 'admin-calendar-' + event.id)?.text;
    for (const value of [
      '2027-11-17 23:30',
      '2027-11-18 00:30',
      '대응 시작 시각 · 2027-11-03 23:30',
      'KST',
      event.title,
      category.nameKo,
      source.name,
      copy.adminCollectionDisabled,
      event.memo,
      '수능',
      current.nickname,
      former.nickname,
      copy.adminCalendarDuty,
      copy.adminCalendarUnavailable,
    ])
      expect(row).toContain(value);
    expect(row).not.toContain(copy.adminCalendarNoDuty);
    expect(byTestId(html, 'calendar-form-admin-other-new')).toBeUndefined();
    expect(byTestId(html, 'calendar-form-admin-admin-new')?.text).toBe(current.nickname);
    const checkbox = byTestId(html, 'calendar-form-source-4-new');
    expect(checkbox?.text).toContain(copy.adminCollectionDisabled);
    expect(checkbox?.text).toContain('#4');
    expect(checkbox?.attributes).not.toHaveProperty('data-disabled');
    expect(byTestId(html, 'calendar-form-startsAt-new')?.attributes.type).toBe('datetime-local');
    expect(byTestId(html, 'calendar-form-endsAt-new')?.attributes.type).toBe('datetime-local');
    expect(byTestId(html, 'calendar-form-submit-new')?.attributes).not.toHaveProperty('disabled');
  });

  it('distinguishes matching source labels and the endpoints of a one-millisecond shift', () => {
    const html = draw([
      {
        ...event,
        startsAt: '2027-11-17T14:30:00.001Z',
        endsAt: '2027-11-17T14:30:00.002Z',
        sources: [source, { ...source, id: 9 }],
      },
    ]);
    const row = byTestId(html, 'admin-calendar-' + event.id)?.text;
    expect(row).toContain('2027-11-17 23:30:00.001 – 2027-11-17 23:30:00.002 (KST)');
    expect(row).toContain('#4 · 기관 · example.org');
    expect(row).toContain('#9 · 기관 · example.org');
  });

  it('warns when all assignees lost their role', () => {
    const html = draw([{ ...event, admins: [former] }]);
    expect(byTestId(html, 'admin-calendar-' + event.id)?.text).toContain(copy.adminCalendarNoDuty);
  });

  it('hides cached details and controls from unknown and non-admin accounts', () => {
    for (const role of [null, 'user'] as const) {
      const html = draw([event], role);
      expect(html).not.toContain(event.memo);
      expect(html).not.toContain(current.nickname);
      expect(byTestId(html, 'calendar-form-submit-new')).toBeUndefined();
    }
  });

  it.each([
    [ADMIN_CALENDAR_KEY, new ApiError(401, undefined), copy.errUnauthenticated],
    [
      ADMIN_CALENDAR_KEY,
      new ApiError(409, { code: 'ONBOARDING_REQUIRED', message: 'consent' }),
      copy.errPostOnboarding,
    ],
    [
      ADMIN_SOURCES_KEY,
      new ApiError(403, { code: 'FORBIDDEN', message: 'denied' }),
      copy.adminOnly,
    ],
    [['me'], new ApiError(401, undefined), copy.errUnauthenticated],
  ] as const)(
    'hides cached assignments after an access refusal on %j',
    (queryKey, error, notice) => {
      const html = draw([event], 'admin', (client) => {
        client
          .getQueryCache()
          .find({ queryKey, exact: true })
          ?.setState({ status: 'error', error });
      });
      expect(html).toContain(notice);
      expect(html).toContain(copy.retry);
      expect(html).not.toContain(event.memo);
      expect(html).not.toContain(current.nickname);
      expect(byTestId(html, 'calendar-form-submit-new')).toBeUndefined();
    },
  );

  it('drops the first operator’s access failure after a successful account switch', () => {
    const classify = calendar.calendarAccessError;
    const refusal = new ApiError(403, { code: 'FORBIDDEN', message: 'changed account' });
    // The first refusal triggers a render with the failure held. Between the two renders,
    // simulate the profile and calendar after the session cache has fetched them for B.
    const check = vi.spyOn(calendar, 'calendarAccessError');
    try {
      const html = draw([event], 'admin', (client) => {
        check.mockImplementationOnce(() => {
          client.setQueryData(['me'], { id: 'admin-b', profile: { role: 'admin' } });
          client.setQueryData(ADMIN_CALENDAR_KEY, [{ ...event, memo: '새 당직 메모' }]);
          return classify(refusal);
        });
      });
      expect(html).toContain('새 당직 메모');
      expect(html).not.toContain(copy.adminOnly);
      expect(byTestId(html, 'calendar-form-submit-new')).toBeDefined();
    } finally {
      check.mockRestore();
    }
  });

  it('still warns on an ordinary network failure without hiding the calendar', () => {
    const html = draw([event], 'admin', (client) => {
      client
        .getQueryCache()
        .find({ queryKey: ADMIN_CALENDAR_KEY })
        ?.setState({
          status: 'error',
          error: new Error('network'),
        });
    });
    expect(html).toContain(copy.adminMarketRefreshFailed);
    expect(html).toContain(event.memo);
  });

  it('shows an empty state after the last event is cancelled', () => {
    expect(byTestId(draw([]), 'admin-calendar-empty')?.text).toBe(copy.adminCalendarEmpty);
  });
});
