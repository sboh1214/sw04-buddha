import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import {
  ADMIN_CALENDAR_KEY,
  applyCalendarChange,
  resetCalendarOnDenial,
} from '@/hooks/use-admin-calendar';
import {
  calendarAdminOptions,
  calendarEditorOptions,
  calendarFormValues,
  calendarSubmission,
  suggestedRespondFrom,
} from './admin-calendar';
import { type AdminCalendarEvent, ApiError } from './api';

const event: AdminCalendarEvent = {
  id: '4bb3d69d-a20b-4024-a714-717808386058',
  title: '발표일',
  category: { id: 4, nameKo: '교육' },
  respondFrom: '2027-11-03T14:30:00.000Z',
  startsAt: '2027-11-17T14:30:00.000Z',
  endsAt: '2027-11-17T15:30:00.000Z',
  keywords: ['교육부', '수능'],
  memo: '발표 확인',
  sources: [{ id: 6, name: '기관', domain: 'example.org', enabled: false }],
  admins: [
    { id: 'duty', nickname: '당직자', active: true },
    { id: 'former', nickname: null, active: false },
  ],
  updatedBy: { id: 'duty', nickname: '당직자' },
  updatedAt: '2027-11-15T14:00:00Z',
};
const values = calendarFormValues(event);

describe('operations calendar (#435)', () => {
  it('edits a window across KST midnight, retaining a disabled source and only current assignees', () => {
    expect(values).toEqual({
      title: '발표일',
      categoryId: '4',
      startsAt: '2027-11-17T23:30',
      endsAt: '2027-11-18T00:30',
      respondFrom: '2027-11-03T23:30',
      keywords: '교육부\n수능',
      memo: '발표 확인',
      sourceIds: [6],
      adminIds: ['duty'],
    });
    expect(
      calendarSubmission(
        { ...values, title: ' 발표일  ', keywords: ' 교육부 \n\n수능 ' },
        'editor',
      ),
    ).toEqual({
      body: {
        title: '발표일',
        categoryId: 4,
        startsAt: event.startsAt,
        endsAt: event.endsAt,
        respondFrom: event.respondFrom,
        memo: event.memo,
        keywords: event.keywords,
        sourceIds: [6],
        adminIds: ['duty'],
        expectedAccountId: 'editor',
      },
    });
  });

  it('suggests a response window two weeks before the start and refuses one that begins later', () => {
    expect(suggestedRespondFrom(values.startsAt)).toBe(values.respondFrom);
    // The seconds of a short event are kept, and a half-typed start suggests nothing.
    expect(suggestedRespondFrom('2027-01-06T12:04:05.006')).toBe('2026-12-23T12:04:05.006');
    expect(suggestedRespondFrom('')).toBe('');
    expect(suggestedRespondFrom('2027-02-30T12:00')).toBe('');
    expect(calendarSubmission({ ...values, respondFrom: values.startsAt }, 'editor')).toMatchObject(
      { body: { respondFrom: event.startsAt } },
    );
    for (const respondFrom of ['', '2027-11-17T23:31'])
      expect(calendarSubmission({ ...values, respondFrom }, 'editor')).toEqual({
        errors: ['respondFrom'],
      });
  });

  it('shows linked options missing from cached directories and keeps richer directory labels', () => {
    const directory = {
      categories: [{ value: '3', label: '경제' }],
      sources: [{ value: 5, label: '경제 뉴스' }],
      admins: [],
    };
    const options = calendarEditorOptions(directory, event);
    expect(options.categories).toEqual([
      ...directory.categories,
      { value: values.categoryId, label: '교육' },
    ]);
    expect(options.sources).toEqual([
      ...directory.sources,
      {
        value: values.sourceIds[0],
        label: `#6 · 기관 · example.org (${copy.adminCollectionDisabled})`,
      },
    ]);
    const fresh = {
      ...options,
      categories: [{ value: '4', label: '사회 › 교육' }],
      sources: [{ value: 6, label: '새 이름' }],
    };
    expect(calendarEditorOptions(fresh, event)).toEqual(fresh);
  });

  it('keeps assignees when the calendar has fresher role information than the directory', () => {
    const directory = [
      { value: 'former', label: '이전 담당자' },
      { value: 'editor', label: '관리자' },
    ];
    const updated = {
      ...event,
      admins: [...event.admins, { id: 'editor', nickname: '관리자', active: true }],
    };
    const edited = { ...calendarFormValues(updated), memo: '추가 메모' };
    expect(calendarAdminOptions(directory, updated.admins, edited.adminIds)).toEqual([
      { value: 'editor', label: '관리자' },
      { value: 'duty', label: '당직자' },
    ]);
    expect(calendarSubmission(edited, 'editor')).toMatchObject({
      body: { adminIds: ['duty', 'editor'] },
    });
  });

  it('keeps a new selection removable if a directory refresh drops it mid-draft', () => {
    const choices = calendarAdminOptions([], [], ['selected']);
    expect(choices).toMatchObject([{ value: 'selected' }]);
    expect(calendarAdminOptions([], [], [])).toEqual([]);
  });

  it('uses refreshed eligibility without changing the open draft or losing other assignees', () => {
    const revoked = [{ id: 'duty', nickname: '당직자', active: false }];
    const draft = { ...values, memo: '작성 중', adminIds: ['duty', 'replacement'] };
    const staleDirectory = [{ value: 'duty', label: '당직자' }];
    const options = calendarAdminOptions(staleDirectory, revoked, draft.adminIds);
    expect(options.map(({ value }) => value)).toEqual(['replacement']);
    expect(calendarSubmission(draft, 'editor', revoked)).toMatchObject({
      body: { memo: '작성 중', adminIds: ['replacement'] },
    });
    expect(calendarSubmission(values, 'editor', revoked)).toEqual({ errors: ['adminIds'] });
    expect(draft.adminIds).toEqual(['duty', 'replacement']);
  });

  it('keeps sub-minute precision on unrelated edits and converts changed endpoints to UTC', () => {
    const startsAt = '2027-11-17T14:30:22.100Z';
    const endsAt = '2027-11-17T14:30:22.101Z';
    const exact = calendarFormValues({ ...event, startsAt, endsAt });
    expect(exact.startsAt).toBe('2027-11-17T23:30:22.100');
    expect(exact.endsAt).toBe('2027-11-17T23:30:22.101');
    expect(calendarSubmission({ ...exact, memo: '메모' }, 'editor')).toMatchObject({
      body: { startsAt, endsAt },
    });
    expect(
      calendarSubmission(
        { ...exact, startsAt: '2027-11-17T23:30:22.1', endsAt: '2027-11-18T01:15' },
        'editor',
      ),
    ).toMatchObject({
      body: { startsAt, endsAt: '2027-11-17T16:15:00.000Z' },
    });
  });

  it('allows optional fields to be blank and accepts several admins with no extra duty flag', () => {
    expect(
      calendarSubmission(
        { ...values, sourceIds: [], keywords: '', memo: '', adminIds: ['a', 'b'] },
        'editor',
      ),
    ).toMatchObject({
      body: { sourceIds: [], keywords: [], memo: '', adminIds: ['a', 'b'] },
    });
  });

  it('reports empty, invalid and duplicate fields before any request', () => {
    expect(calendarSubmission(calendarFormValues(), 'editor')).toEqual({
      errors: ['title', 'startsAt', 'endsAt', 'respondFrom', 'categoryId', 'adminIds'],
    });
    for (const fields of [
      { startsAt: '2027-02-29T02:30' },
      { startsAt: '2027-11-17T23:30:00.0009' },
      { endsAt: values.startsAt },
      { endsAt: '2027-11-17T22:30' },
      { title: '제'.repeat(121) },
      { memo: '설'.repeat(1001) },
      { keywords: 'API\n api ' },
      { keywords: '장'.repeat(41) },
      { keywords: Array.from({ length: 31 }, (_, i) => String(i)).join('\n') },
      { sourceIds: [5, 5] },
      { adminIds: ['same', 'same'] },
    ]) {
      expect(calendarSubmission({ ...values, ...fields }, 'editor')).toEqual({
        errors: Object.keys(fields),
      });
    }
  });

  it('clears private details after denied writes while preserving them on unrelated failures', () => {
    const client = new QueryClient();
    client.setQueryData(ADMIN_CALENDAR_KEY, [event]);
    expect(resetCalendarOnDenial(client, new ApiError(409, undefined))).toBeNull();
    expect(client.getQueryData(ADMIN_CALENDAR_KEY)).toEqual([event]);
    for (const status of [401, 403]) {
      client.setQueryData(ADMIN_CALENDAR_KEY, [event]);
      const refusal = resetCalendarOnDenial(client, new ApiError(status, undefined));
      expect(refusal).toBe(status === 401 ? copy.errUnauthenticated : copy.adminOnly);
      expect(client.getQueryData(ADMIN_CALENDAR_KEY)).toBeUndefined();
    }
    client.clear();
  });

  it('drops calendar data and asks for the profile again after an onboarding refusal', () => {
    const client = new QueryClient();
    client.setQueryData(ADMIN_CALENDAR_KEY, [event]);
    client.setQueryData(['me'], { id: 'admin' });
    const error = new ApiError(409, { code: 'ONBOARDING_REQUIRED', message: 'consent' });
    expect(resetCalendarOnDenial(client, error)).toBe(copy.errPostOnboarding);
    expect(client.getQueryData(ADMIN_CALENDAR_KEY)).toBeUndefined();
    expect(client.getQueryState(['me'])?.isInvalidated).toBe(true);
    client.clear();
  });

  it('keeps the later revision and the latest eligibility when a save arrives late', async () => {
    const client = new QueryClient();
    const latest = { ...event, memo: '새 메모', updatedAt: '2027-11-15T14:00:00.001Z' };
    client.setQueryData(ADMIN_CALENDAR_KEY, [latest]);
    for (const kind of ['create', 'edit'] as const) {
      await applyCalendarChange(client, { kind, event });
      expect(client.getQueryData(ADMIN_CALENDAR_KEY)).toEqual([latest]);
    }
    await applyCalendarChange(client, { kind: 'edit', event: { ...latest, admins: [] } });
    expect(client.getQueryData(ADMIN_CALENDAR_KEY)).toEqual([latest]);
    client.clear();
  });

  it('never restores a cancelled event on a late edit or repopulates private data after reset', async () => {
    const client = new QueryClient();
    client.setQueryData(ADMIN_CALENDAR_KEY, []);
    await applyCalendarChange(client, { kind: 'edit', event });
    expect(client.getQueryData(ADMIN_CALENDAR_KEY)).toEqual([]);
    await client.resetQueries();
    await applyCalendarChange(client, { kind: 'create', event });
    expect(client.getQueryData(ADMIN_CALENDAR_KEY)).toBeUndefined();
    client.clear();
  });

  it('discards a stale read that finishes after a cancellation on an inactive calendar', async () => {
    const client = new QueryClient();
    client.setQueryData(ADMIN_CALENDAR_KEY, [event]);
    let respond!: (rows: AdminCalendarEvent[]) => void;
    const pending = new Promise<AdminCalendarEvent[]>((resolve) => {
      respond = resolve;
    });
    const read = client.prefetchQuery({ queryKey: ADMIN_CALENDAR_KEY, queryFn: () => pending });
    expect(client.getQueryState(ADMIN_CALENDAR_KEY)?.fetchStatus).toBe('fetching');
    await applyCalendarChange(client, { kind: 'cancel', id: event.id });
    respond([event]);
    await read;
    expect(client.getQueryState(ADMIN_CALENDAR_KEY)).toMatchObject({
      data: [],
      fetchStatus: 'idle',
      isInvalidated: true,
    });
    client.clear();
  });

  it('updates, sorts, and removes rows in the private cache even before a reread', async () => {
    const client = new QueryClient();
    const rows = () => client.getQueryData<AdminCalendarEvent[]>(ADMIN_CALENDAR_KEY);
    expect(ADMIN_CALENDAR_KEY[0]).toBe('admin');
    const first = { ...event, id: 'earlier', startsAt: '2027-11-17T13:00:00.000Z' };
    client.setQueryData(ADMIN_CALENDAR_KEY, []);
    await applyCalendarChange(client, { kind: 'create', event });
    await applyCalendarChange(client, { kind: 'create', event: first });
    expect(rows()).toEqual([first, event]);
    const changed = {
      ...event,
      startsAt: '2027-11-17T12:00:00.000Z',
      updatedAt: '2027-11-15T14:00:00.001Z',
    };
    await applyCalendarChange(client, { kind: 'edit', event: changed });
    expect(rows()).toEqual([changed, first]);
    await applyCalendarChange(client, { kind: 'cancel', id: changed.id });
    expect(rows()).toEqual([first]);
    client.clear();
  });
});
