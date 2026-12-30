import {
  APPROVAL_REASON_MAX_LENGTH,
  parseSignupAllowlistLines,
  phoneSchema,
  signupAllowlistNotAllowedDetailsSchema,
  type SignupAllowlistRefusal,
} from '@buddha/shared';
import { copy } from '@/copy';
import { isApiError, isForAnotherAccount, validationField } from './api';

/**
 * Pure helpers behind 가입 허용 목록 (`/admin/signup-allowlist`, #330, ADR-0174): reading the pasted
 * lines of an add (I1 — one bad line sends nothing, and says which), the reason and the typed
 * confirmation, and what a refusal says. The rules are the server's (SignupAllowlistService); the
 * screen states them and shows the refusal it gets.
 */

/** What the add form sends, or why it sends nothing. */
export type SignupAllowlistLines = { phones: string[] } | { error: string };

/** The textarea's lines as the add sends them: every non-blank one a number, or the bad lines. */
export function signupAllowlistLines(text: string): SignupAllowlistLines {
  const parsed = parseSignupAllowlistLines(text);
  if (!parsed.ok) {
    return { error: `${copy.adminSignupAllowlistBadLines} ${parsed.badLines.join(', ')}` };
  }
  if (parsed.phones.length === 0) return { error: copy.adminSignupAllowlistNoPhones };
  return { phones: parsed.phones };
}

/** The reason every write takes: 1–500 characters after trimming, as `approvalReasonSchema`. */
export function signupAllowlistReasonError(reason: string): string | undefined {
  const trimmed = reason.trim();
  return trimmed.length === 0 || trimmed.length > APPROVAL_REASON_MAX_LENGTH
    ? copy.errSignupAllowlistReason
    : undefined;
}

/** The number a removal names, as `phoneSchema` takes it. */
export function signupAllowlistPhoneError(phone: string): string | undefined {
  return phoneSchema.safeParse(phone).success ? undefined : copy.errSignupAllowlistPhone;
}

/** The clear's phrase as typed, and the revision of the list it confirms. */
export interface ClearConfirmation {
  phrase: string;
  revision: string;
}

export const NO_CLEAR_CONFIRMATION: ClearConfirmation = { phrase: '', revision: '' };

/**
 * The phrase confirms the list on screen when its typing began (`revision`), and keeps that one
 * whatever the list is refreshed to: the clear names it, and the server refuses another (`stale`).
 */
export function typedClearConfirmation(
  held: ClearConfirmation,
  phrase: string,
  revision: string,
): ClearConfirmation {
  return { phrase, revision: held.phrase === '' ? revision : held.revision };
}

const REFUSAL_MESSAGE: Readonly<Record<SignupAllowlistRefusal, string>> = {
  last_entry: copy.errSignupAllowlistLastEntry,
  empty: copy.errSignupAllowlistEmpty,
  stale: copy.errSignupAllowlistStale,
};

/**
 * What the screen says of a refused write: under the field the server named (`reason`, `phone`,
 * `phones`, `confirmation`), or one line above the form.
 */
export type SignupAllowlistFailure =
  { field: 'reason' | 'phone' | 'phones' | 'confirmation'; message: string } | { message: string };

export function signupAllowlistFailure(error: unknown): SignupAllowlistFailure {
  if (isApiError(error, 'VALIDATION_ERROR')) {
    const field = validationField(error);
    if (field === 'reason') return { field, message: copy.errSignupAllowlistReason };
    if (field === 'phone') return { field, message: copy.errSignupAllowlistPhone };
    if (field === 'phones') return { field, message: copy.adminSignupAllowlistBadLines };
    if (field === 'confirmation') return { field, message: copy.errSignupAllowlistConfirmation };
    return { message: copy.errUnknown };
  }
  if (isApiError(error, 'SIGNUP_ALLOWLIST_NOT_ALLOWED')) {
    const details = signupAllowlistNotAllowedDetailsSchema.safeParse(error.details);
    return { message: details.success ? REFUSAL_MESSAGE[details.data.reason] : copy.errUnknown };
  }
  if (isApiError(error, 'NOT_FOUND')) return { message: copy.errSignupAllowlistNotFound };
  if (isApiError(error, 'UNAUTHENTICATED')) return { message: copy.errUnauthenticated };
  if (isForAnotherAccount(error)) return { message: copy.sessionChanged };
  if (isApiError(error, 'FORBIDDEN')) return { message: copy.adminOnly };
  return { message: copy.errUnknown };
}
