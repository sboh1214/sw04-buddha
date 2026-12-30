import { CALENDAR_RESPOND_DAYS, saveCalendarEventBodySchema } from '@buddha/shared';
import { copy } from '@/copy';
import { nicknameShown } from './account-closure';
import { type AdminCalendarEvent, isApiError, type SaveCalendarEventBody } from './api';
import { isoToKstLocal, kstLocalToIso } from './datetime';

export interface CalendarFormValues {
  title: string;
  startsAt: string;
  endsAt: string;
  /** 대응 시작 시각. */
  respondFrom: string;
  categoryId: string;
  keywords: string;
  memo: string;
  sourceIds: number[];
  adminIds: string[];
}

export interface CalendarOptions {
  categories: { value: string; label: string }[];
  admins: { value: string; label: string }[];
  sources: { value: number; label: string }[];
}

export function calendarAccessError(error: unknown) {
  if (!isApiError(error)) return null;
  if (error.code === 'ONBOARDING_REQUIRED') return copy.errPostOnboarding;
  if (error.code === 'UNAUTHENTICATED' || error.status === 401) return copy.errUnauthenticated;
  if (error.code === 'FORBIDDEN' || error.status === 403) return copy.adminOnly;
  return null;
}

export function calendarSourceLabel(source: AdminCalendarEvent['sources'][number]) {
  const state = source.enabled ? copy.adminCalendarEnabled : copy.adminCollectionDisabled;
  return `#${source.id} · ${source.name} · ${source.domain} (${state})`;
}

/** Show every link the form will submit, even when the directories predate the event. */
export function calendarEditorOptions(
  directory: CalendarOptions,
  event: AdminCalendarEvent,
): CalendarOptions {
  const categories = [...directory.categories];
  const categoryId = String(event.category.id);
  if (!categories.some((category) => category.value === categoryId))
    categories.push({ value: categoryId, label: event.category.nameKo });
  const sources = new Map(directory.sources.map((source) => [source.value, source]));
  for (const source of event.sources) {
    if (!sources.has(source.id))
      sources.set(source.id, { value: source.id, label: calendarSourceLabel(source) });
  }
  return { ...directory, categories, sources: [...sources.values()] };
}

// The directory may be stale. Only a confirmed revocation removes a selected assignee.
function eligibleSelections(selected: readonly string[], assignees: AdminCalendarEvent['admins']) {
  const unavailable = new Set(assignees.filter((admin) => !admin.active).map((admin) => admin.id));
  return selected.filter((id) => !unavailable.has(id));
}

/** A calendar refresh can precede the admin list refresh after a grant or revocation. */
export function calendarAdminOptions(
  directory: CalendarOptions['admins'],
  assignees: AdminCalendarEvent['admins'],
  selected: readonly string[],
) {
  const choices = new Map(directory.map((admin) => [admin.value, admin]));
  for (const admin of assignees) {
    if (!admin.active) choices.delete(admin.id);
    else if (!choices.has(admin.id))
      choices.set(admin.id, { value: admin.id, label: nicknameShown(admin.nickname) });
  }
  // A newly picked admin may disappear from the directory while the form is open.
  // Keep the checkbox visible so the operator can remove it if the API rejects that id.
  for (const id of eligibleSelections(selected, assignees)) {
    if (!choices.has(id))
      choices.set(id, { value: id, label: `${copy.adminCalendarUnlisted} · ${id}` });
  }
  return [...choices.values()];
}

/** KST shifts whole hours. Preserve the seconds and milliseconds of shorter duty windows. */
export function calendarLocalTime(iso: string) {
  const minutes = isoToKstLocal(iso);
  if (!minutes) return '';
  const seconds = new Date(iso)
    .toISOString()
    .slice(16, 23)
    .replace(/\.000$/, '');
  return seconds === ':00' ? minutes : minutes + seconds;
}

export function calendarFormValues(event?: AdminCalendarEvent): CalendarFormValues {
  return {
    title: event?.title ?? '',
    startsAt: event ? calendarLocalTime(event.startsAt) : '',
    endsAt: event ? calendarLocalTime(event.endsAt) : '',
    respondFrom: event ? calendarLocalTime(event.respondFrom) : '',
    categoryId: event ? String(event.category.id) : '',
    keywords: event?.keywords.join('\n') ?? '',
    memo: event?.memo ?? '',
    sourceIds: event?.sources.map((source) => source.id) ?? [],
    adminIds: event?.admins.filter((admin) => admin.active).map((admin) => admin.id) ?? [],
  };
}

export const CALENDAR_ERRORS = {
  title: copy.adminCalendarErrTitle,
  startsAt: copy.adminCalendarErrStart,
  endsAt: copy.adminCalendarErrEnd,
  respondFrom: copy.adminCalendarErrRespond,
  categoryId: copy.adminCalendarErrCategory,
  keywords: copy.adminCalendarErrKeywords,
  memo: copy.adminCalendarErrMemo,
  sourceIds: copy.adminCalendarErrSources,
  adminIds: copy.adminCalendarErrAdmins,
} satisfies Record<keyof CalendarFormValues, string>;

// A datetime-local control can shorten .100 to .1. Check the date and minute on the way
// back to reject calendar overflow (e.g. February 30 rolls over into March).
export function calendarUtc(local: string) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?$/.test(local)) return null;
  const iso = kstLocalToIso(local);
  return iso && isoToKstLocal(iso) === local.slice(0, 16) ? iso : null;
}

/** The 대응 시작 시각 the form suggests for a start; '' while the start is not filled in. */
export function suggestedRespondFrom(startsAt: string) {
  const start = calendarUtc(startsAt);
  return start === null
    ? ''
    : calendarLocalTime(
        new Date(Date.parse(start) - CALENDAR_RESPOND_DAYS * 86_400_000).toISOString(),
      );
}

/** Use the API's validation and normalization, mapping nested issues to the form's fields. */
export function calendarSubmission(
  values: CalendarFormValues,
  expectedAccountId: string,
  assignees: AdminCalendarEvent['admins'] = [],
): { body: SaveCalendarEventBody } | { errors: (keyof CalendarFormValues)[] } {
  const result = saveCalendarEventBodySchema.safeParse({
    ...values,
    adminIds: eligibleSelections(values.adminIds, assignees),
    expectedAccountId,
    categoryId: Number(values.categoryId),
    keywords: values.keywords.split('\n').filter((line) => line.trim()),
    startsAt: calendarUtc(values.startsAt),
    endsAt: calendarUtc(values.endsAt),
    respondFrom: calendarUtc(values.respondFrom),
  });
  if (result.success) return { body: result.data };
  const issues = new Set(result.error.issues.map((issue) => issue.path[0]));
  return {
    errors: (Object.keys(CALENDAR_ERRORS) as (keyof CalendarFormValues)[]).filter((field) =>
      issues.has(field),
    ),
  };
}
