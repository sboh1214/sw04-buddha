'use client';

import { type QueryClient, useQuery } from '@tanstack/react-query';
import { calendarAccessError } from '@/lib/admin-calendar';
import { type AdminCalendarEvent, api, isApiError, unwrap } from '@/lib/api';
import { ME_QUERY_KEY } from './use-me';

// Assignments and internal notes stay under the admin-only query root.
export const ADMIN_CALENDAR_KEY = ['admin', 'calendar'] as const;

export function useAdminCalendar(options: { staleTime?: number } = {}) {
  return useQuery({
    ...options,
    queryKey: ADMIN_CALENDAR_KEY,
    queryFn: async ({ signal }): Promise<AdminCalendarEvent[]> =>
      unwrap(await api.GET('/api/v1/admin/calendar', { signal })).data,
  });
}

/** A refused write must not leave private notes in the cache if the operator navigates away. */
export function resetCalendarOnDenial(client: QueryClient, error: unknown) {
  const refusal = calendarAccessError(error);
  if (isApiError(error, 'ONBOARDING_REQUIRED'))
    void client.invalidateQueries({ queryKey: ME_QUERY_KEY, exact: true });
  if (refusal) void client.resetQueries({ queryKey: ADMIN_CALENDAR_KEY, exact: true });
  return refusal;
}

/** Apply the write immediately, even if the next read fails. Cancellation returns just the id. */
export async function applyCalendarChange(
  client: QueryClient,
  change: { kind: 'create' | 'edit'; event: AdminCalendarEvent } | { kind: 'cancel'; id: string },
) {
  // Invalidation alone cannot replace an older in-flight read after leaving the calendar.
  await client.cancelQueries({ queryKey: ADMIN_CALENDAR_KEY, exact: true });
  client.setQueryData<AdminCalendarEvent[]>(ADMIN_CALENDAR_KEY, (events) => {
    // Never restore private rows after an access or session reset.
    if (!events) return undefined;
    if (change.kind === 'cancel') return events.filter((event) => event.id !== change.id);
    // A read can have seen another edit, a cancellation, or fresher eligibility on the same revision.
    const saved = change.event;
    const current = events.find((event) => event.id === saved.id);
    if (!current && change.kind === 'edit') return undefined;
    if (current && Date.parse(current.updatedAt) >= Date.parse(saved.updatedAt)) return undefined;
    return [...events.filter((event) => event.id !== saved.id), saved].sort(
      (a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || a.id.localeCompare(b.id),
    );
  });
  return client.invalidateQueries({ queryKey: ADMIN_CALENDAR_KEY });
}
