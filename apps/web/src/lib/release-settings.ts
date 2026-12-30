import {
  ORDER_ACCEPTING_SETTING,
  RELEASE_SETTING_REASON_MAX_LENGTH,
  RELEASE_SETTING_STATUS_LABELS,
  RELEASE_SETTING_UNCHANGED_MESSAGE,
  RELEASE_SETTINGS,
  type ReleaseSettingRefusal,
  type ReleaseSettingStatus,
  awaitsLaunchValue,
  isReleaseSettingUnchanged,
  releaseSettingNotAllowedDetailsSchema,
  releaseSettingStatusSchema,
} from '@buddha/shared';
import * as z from 'zod';
import { copy } from '@/copy';
import {
  isApiError,
  isForAnotherAccount,
  type ReleaseSetting,
  type ApplyLaunchValuesBody,
  type ReleaseSettingChangeBody,
  type ReleaseSettingState,
  validationField,
  validationMessage,
} from './api';
import { compactJson } from './market-admin';

/**
 * Pure helpers behind 출시 설정 (`/admin/settings`, #170, ADR-0055): the status badge, how a value
 * reads and how it is typed, the change form and its refusals, what the launch values set, and the
 * undecided-only view. The
 * screen knows no item: what an item is (name, unit, meaning, value shape) arrives with it from
 * `GET /admin/release-settings`, and the server checks every value against the item's schema.
 */

/** The settings as their own screen names them. */
export const settingLabels = (keys: readonly string[]): string =>
  keys.map((key) => RELEASE_SETTINGS.get(key)?.label ?? key).join(' · ');

/** The status names, shared with the API docs and docs/SETTINGS.md (`@buddha/shared`). */
export function releaseSettingStatusLabel(status: ReleaseSettingStatus): string {
  return RELEASE_SETTING_STATUS_LABELS[status];
}

/** What each status means, as the screen's legend says it. */
export const RELEASE_SETTING_STATUS_HINT: Readonly<Record<ReleaseSettingStatus, string>> = {
  undecided: copy.adminReleaseSettingUndecidedHint,
  proposal: copy.adminReleaseSettingProposalHint,
  test: copy.adminReleaseSettingTestHint,
  approved: copy.adminReleaseSettingApprovedHint,
};

/**
 * The badge of each status. Only 승인됨 wears brand, the colour of a settled value; 설계 제안 and
 * 시험값 have palettes of their own, so neither reads as the release value (N01 §10, owner
 * decision 2026-10-13: test values shown apart from release values). Brand's hue is the design's
 * (green, clean's blue, 돌맹's orange — ADR-0217), so 시험값 is pink, far from all three; it was
 * blue until clean made brand blue too. 미정 is the solid orange "needs attention" of the 판정 대기
 * badge: it is what #149's launch check looks for. Never colour alone — the label is inside every
 * badge (PLAN 11.2).
 */
export const RELEASE_SETTING_STATUS_BADGE: Readonly<
  Record<ReleaseSettingStatus, { palette: string; variant: 'solid' | 'subtle' }>
> = {
  undecided: { palette: 'orange', variant: 'solid' },
  proposal: { palette: 'purple', variant: 'subtle' },
  test: { palette: 'pink', variant: 'subtle' },
  approved: { palette: 'brand', variant: 'subtle' },
};

/** What a missing value reads as (an `undecided` item). */
export const NO_VALUE = '—';

/**
 * A value as the list and the change log show it: a string as written (an empty one quoted, so it
 * is not a blank), a number grouped for reading (a Coin amount too, which is stored as a string of
 * digits), a flag as 참 or 거짓, anything else as one line of JSON. The unit is shown beside it,
 * never joined to it.
 */
export function formatReleaseSettingValue(value: unknown): string {
  if (value === null || value === undefined) return NO_VALUE;
  if (typeof value === 'string') {
    if (/^\d+$/.test(value)) return BigInt(value).toLocaleString('ko-KR');
    return value === '' ? '""' : value;
  }
  if (typeof value === 'number') {
    const shown = value.toLocaleString('ko-KR', { maximumFractionDigits: 20 });
    // A valid small curve coefficient must not be displayed as zero.
    return value !== 0 && Number(shown.replaceAll(',', '')) === 0 ? String(value) : shown;
  }
  if (typeof value === 'boolean') {
    return value ? copy.adminReleaseSettingTrue : copy.adminReleaseSettingFalse;
  }
  return compactJson(value);
}

/** A status and its value, one side of a change: `시험값 24`, or `미정` with no value. */
export function formatReleaseSettingState(state: ReleaseSettingState): string {
  const label = releaseSettingStatusLabel(state.status);
  return state.status === 'undecided' || state.value === null
    ? label
    : `${label} ${formatReleaseSettingValue(state.value)}`;
}

/** The JSON Schema `GET /admin/release-settings` sends as `valueSchema`. */
type ValueSchema = ReleaseSetting['valueSchema'];

/**
 * How the value field is filled. An item whose value is a string takes the text as written —
 * no quotes to type; a flag is picked, 참 or 거짓, never typed; every other item (a number, a list,
 * an object) takes JSON, in a multi-line box when it is a list or an object, or when the schema
 * does not say.
 */
export function releaseSettingValueInput(valueSchema: ValueSchema): {
  kind: 'text' | 'flag' | 'json';
  multiline: boolean;
} {
  const { type } = valueSchema;
  if (type === 'string') return { kind: 'text', multiline: false };
  if (type === 'boolean') return { kind: 'flag', multiline: false };
  return { kind: 'json', multiline: !(type === 'number' || type === 'integer') };
}

/**
 * The value field's starting text for a stored value; blank while there is none (or it is ""). A
 * flag's is the 'true' or 'false' its two radios carry.
 */
export function releaseSettingValueText(value: unknown, valueSchema: ValueSchema): string {
  if (value === null || value === undefined) return '';
  const input = releaseSettingValueInput(valueSchema);
  if (input.kind === 'text' && typeof value === 'string') return value;
  return JSON.stringify(value, null, input.multiline ? 2 : undefined);
}

/**
 * The value an admin typed, or why it cannot be one. A string item takes the text exactly as
 * typed, blank included: an empty string is a value its schema may take or refuse. For any other
 * item blank is no value, and so is JSON `null` (null is how the API says "none"); whether the
 * value fits the item is the server's to say.
 */
export function parseReleaseSettingValueText(
  text: string,
  valueSchema: ValueSchema,
): { ok: true; value: unknown } | { ok: false; message: string } {
  if (releaseSettingValueInput(valueSchema).kind === 'text') return { ok: true, value: text };
  if (text.trim() === '') return { ok: false, message: copy.errReleaseSettingValueRequired };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, message: copy.errReleaseSettingValueFormat };
  }
  return value === null
    ? { ok: false, message: copy.errReleaseSettingValueRequired }
    : { ok: true, value };
}

/** The change dialog's fields: the value as typed or picked, parsed only when the form is sent. */
export interface ReleaseSettingFormValues {
  status: ReleaseSettingStatus;
  value: string;
  reason: string;
}

/**
 * The change form's rules (`ReleaseSettingChangeBody`): a reason of 1–500 characters, and a value
 * unless the status is 미정 — which drops whatever the value field holds (a string item's field
 * always reads as one, `parseReleaseSettingValueText`). The value check is on the object, so it
 * runs (and reports) beside a refused reason rather than after it.
 */
export function releaseSettingFormSchema(valueSchema: ValueSchema) {
  return z
    .object({
      status: releaseSettingStatusSchema,
      value: z.string(),
      reason: z
        .string()
        .trim()
        .min(1, copy.errReleaseSettingReason)
        .max(RELEASE_SETTING_REASON_MAX_LENGTH, copy.errReleaseSettingReason),
    })
    .superRefine((values, ctx) => {
      if (values.status === 'undecided') return;
      const parsed = parseReleaseSettingValueText(values.value, valueSchema);
      if (!parsed.ok) ctx.addIssue({ code: 'custom', path: ['value'], message: parsed.message });
    });
}

/** The emergency shortcut only closes an open intake (#429): the value turns to false and the
 * status stays as it is. */
export function intakeCloseForm(item: ReleaseSetting): ReleaseSettingFormValues | null {
  if (
    item.key !== ORDER_ACCEPTING_SETTING.key ||
    item.valueSchema.type !== 'boolean' ||
    item.status === 'undecided' ||
    item.value !== true
  )
    return null;
  return { status: item.status, value: 'false', reason: '' };
}

/** The dialog's starting values: the item as it stands, and no reason yet. */
export function releaseSettingFormDefaults(item: ReleaseSetting): ReleaseSettingFormValues {
  return {
    status: item.status,
    value: releaseSettingValueText(item.value, item.valueSchema),
    reason: '',
  };
}

/**
 * The request body for a form that passed `releaseSettingFormSchema`: no value while 미정. And the
 * admin on screen, who changes it (`useOperatorId`, ADR-0092: the server refuses another account's),
 * from the revision the dialog opened on, even if the list refetches.
 */
export function toReleaseSettingChangeBody(
  values: ReleaseSettingFormValues,
  item: Pick<ReleaseSetting, 'valueSchema' | 'revision'>,
  operatorId: string,
): ReleaseSettingChangeBody {
  const body = {
    status: values.status,
    reason: values.reason,
    expectedAccountId: operatorId,
    expectedRevision: item.revision,
  };
  if (values.status === 'undecided') return body;
  const parsed = parseReleaseSettingValueText(values.value, item.valueSchema);
  if (!parsed.ok) throw new Error('the release setting form was sent with an unreadable value');
  return { ...body, value: parsed.value };
}

/**
 * Whether the dialog, as filled, would leave the item as it stands: the same status and the value
 * it would send (none while 미정) — a change the API refuses (owner decision 2026-10-13~14, #170),
 * so 다음 is off and the dialog says 바뀐 내용이 없습니다. A value that cannot be read yet is not
 * "unchanged": sending it reports why under the field. The server compares what the item's
 * schema makes of the value, against the item as it is by then, so it may still refuse a change
 * this calls one (`releaseSettingChangeRefusal`).
 */
export function releaseSettingFormUnchanged(
  values: Pick<ReleaseSettingFormValues, 'status' | 'value'>,
  item: Pick<ReleaseSetting, 'status' | 'value' | 'valueSchema'>,
): boolean {
  const current = { status: item.status, value: item.value };
  if (values.status === 'undecided') {
    return isReleaseSettingUnchanged(current, { status: values.status, value: null });
  }
  const parsed = parseReleaseSettingValueText(values.value, item.valueSchema);
  return (
    parsed.ok && isReleaseSettingUnchanged(current, { status: values.status, value: parsed.value })
  );
}

/** What each refusal of RELEASE_SETTING_NOT_ALLOWED says. */
const REFUSAL_MESSAGE: Readonly<Record<ReleaseSettingRefusal, string>> = {
  stale: copy.errReleaseSettingStale,
  maker_timing_unavailable: copy.errMakerTimingUnavailable,
  loss_budget_unavailable: copy.errReleaseSettingLossBudgetUnavailable,
};

/**
 * What the dialog does with a refused change.
 * - `field`: the reason or the value was refused; the message goes under that field and the
 *   dialog stays for the fix.
 * - `toast`: anything else, with its `tone` — `info` for a change the API found unchanged
 *   (another admin made it first, or the item's schema made the value the stored one: the item
 *   already is what the admin asked for), `error` otherwise. `keepDialog` only when the request
 *   never came back or found the server busy (nothing was decided, so the admin may send it
 *   again); another answer from the API closes it, and the list is refreshed to what the server now holds — the cookie of another
 *   account too (`copy.sessionChanged`: nothing was changed, and the session is asked again,
 *   whose reset reads everything — ADR-0092).
 */
export type ReleaseSettingChangeRefusal =
  | { field: 'reason' | 'value'; message: string }
  | { toast: string; tone: 'error' | 'info'; keepDialog: boolean };

export function releaseSettingChangeRefusal(error: unknown): ReleaseSettingChangeRefusal {
  if (!isApiError(error)) return { toast: copy.errUnknown, tone: 'error', keepDialog: true };
  // Each code check below narrows `error` away from ApiError once it fails; the details are read
  // from the error as it came.
  const { details: errorDetails } = error;
  if (isApiError(error, 'VALIDATION_ERROR')) {
    const field = validationField(error);
    if (field === 'reason') return { field, message: copy.errReleaseSettingReason };
    if (field === 'value') return { field, message: copy.errReleaseSettingValueInvalid };
    if (validationMessage(error) === RELEASE_SETTING_UNCHANGED_MESSAGE) {
      return { toast: copy.adminReleaseSettingUnchanged, tone: 'info', keepDialog: false };
    }
    return { toast: copy.errUnknown, tone: 'error', keepDialog: true };
  }
  if (isApiError(error, 'NOT_FOUND')) {
    return { toast: copy.errReleaseSettingNotFound, tone: 'error', keepDialog: false };
  }
  // A stale revision, bots that could not be stopped (#426) or an incomplete loss assessment (#415).
  if (isApiError(error, 'RELEASE_SETTING_NOT_ALLOWED')) {
    const details = releaseSettingNotAllowedDetailsSchema.safeParse(errorDetails);
    return {
      toast: details.success ? REFUSAL_MESSAGE[details.data.reason] : copy.errUnknown,
      tone: 'error',
      keepDialog: false,
    };
  }
  if (isApiError(error, 'TRANSACTION_BUSY')) {
    return { toast: copy.errTransactionBusy, tone: 'error', keepDialog: true };
  }
  if (isApiError(error, 'UNAUTHENTICATED')) {
    return { toast: copy.errUnauthenticated, tone: 'error', keepDialog: false };
  }
  if (isForAnotherAccount(error)) {
    return { toast: copy.sessionChanged, tone: 'error', keepDialog: false };
  }
  if (isApiError(error, 'FORBIDDEN')) {
    return { toast: copy.adminOnly, tone: 'error', keepDialog: false };
  }
  return { toast: copy.errUnknown, tone: 'error', keepDialog: false };
}

/**
 * The list as the screen shows it: every item, or only the 미정 ones (`undecidedOnly`, which #149's
 * launch check reads), in registry order, with the counts beside the toggle and the empty line —
 * 등록된 항목이 없습니다 whenever the registry itself is empty, whichever view is on.
 */
export function releaseSettingsView<T extends Pick<ReleaseSetting, 'status'>>(
  items: readonly T[],
  undecidedOnly: boolean,
): { rows: T[]; count: string; empty: string | null } {
  const undecided = items.filter((item) => item.status === 'undecided');
  const rows = undecidedOnly ? undecided : [...items];
  const unit = copy.adminReleaseSettingsCountUnit;
  const count =
    `${copy.adminReleaseSettingsTotal} ${String(items.length)}${unit} · ` +
    `${releaseSettingStatusLabel('undecided')} ${String(undecided.length)}${unit}`;
  const empty =
    items.length === 0
      ? copy.adminReleaseSettingsEmpty
      : rows.length === 0
        ? copy.adminReleaseSettingsNoUndecided
        : null;
  return { rows, count, empty };
}

/**
 * The changed item as the API answered it, written over its copy in the cached list — the seed
 * that keeps the list honest if the refetch after it fails. An item the list does not hold
 * leaves it as it was.
 */
export function replaceReleaseSetting(
  list: readonly ReleaseSetting[] | undefined,
  fresh: ReleaseSetting,
): readonly ReleaseSetting[] | undefined {
  if (list === undefined || !list.some((item) => item.key === fresh.key)) return list;
  return list.map((item) => (item.key === fresh.key ? fresh : item));
}

/** The JSON Schema of a value, as the dialog's 입력 형식 line: one line, without `$schema`. */
export function releaseSettingSchemaHint(valueSchema: ValueSchema): string {
  const { $schema: _ignored, ...rest } = valueSchema;
  return compactJson(rest);
}

/** A value with its unit, where the two stand in one line: `10 Coin`. */
export function formatReleaseSettingWithUnit(value: unknown, unit: string | null): string {
  const shown = formatReleaseSettingValue(value);
  return unit === null || value === null ? shown : `${shown} ${unit}`;
}

/**
 * What `출시 값 한 번에 적용` does to the list on screen, in registry order: `applied` go from 미정 to
 * their launch value as 승인됨, `left` have none and stay 미정. An item an admin decided, or that has
 * its launch value in force from the start, is in neither.
 */
export function launchValuePlan<T extends Pick<ReleaseSetting, 'status' | 'launchValue'>>(
  items: readonly T[],
): { applied: T[]; left: T[] } {
  const undecided = items.filter((item) => item.status === 'undecided');
  return {
    applied: undecided.filter((item) => awaitsLaunchValue(item)),
    left: undecided.filter((item) => !awaitsLaunchValue(item)),
  };
}

/** The request: exactly the items the dialog lists, each at the revision and value it shows. */
export function toApplyLaunchValuesBody(
  applied: readonly Pick<ReleaseSetting, 'key' | 'revision' | 'launchValue'>[],
  reason: string,
  operatorId: string,
): ApplyLaunchValuesBody {
  return {
    reason: reason.trim(),
    expectedAccountId: operatorId,
    settings: applied.map(({ key, revision, launchValue }) => ({
      key,
      expectedRevision: revision,
      expectedValue: launchValue,
    })),
  };
}
