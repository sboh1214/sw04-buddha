import {
  ALLOWED_SOURCE_REFUSALS,
  FEED_URL_CREDENTIAL_REFUSAL,
  SOURCE_INTERVAL_MAX_MINUTES,
  SOURCE_INTERVAL_MIN_MINUTES,
  allowedSourceNameSchema,
  feedUrlCarriesCredential,
  feedUrlOnDomain,
  interestKeywordSchema,
  normalizeSourceDomain,
  sourceFeedUrlSchema,
  type AllowedSourceKind,
  type CollectionFailure,
  type CollectionState,
} from '@buddha/shared';
import * as z from 'zod';
import { copy } from '@/copy';
import {
  type AdminAllowedSource,
  type AdminCategory,
  type CreateAllowedSourceBody,
  type UpdateAllowedSourceBody,
  isApiError,
  isForAnotherAccount,
  validationField,
  validationMessage,
} from './api';
import { formatKst } from './datetime';

/**
 * 허용 출처와 관심 키워드 (#434, ADR-0233; N07 §1·§9, M15-Q3·D36), the admin half: the words for a
 * source's kind, collection state and last reading, its expected update interval in the largest
 * whole unit, the forms' rules and bodies, and the words for a refusal — out of the components so the
 * node test runner reaches them.
 */

export const SOURCE_KIND_LABEL: Readonly<Record<AllowedSourceKind, string>> = {
  official: copy.adminSourceKindOfficial,
  press: copy.adminSourceKindPress,
  wire: copy.adminSourceKindWire,
};

/** Whether the collector reads it now, and why not (ADR-0233 I-7·I-8·I-16). */
export const COLLECTION_STATE_LABEL: Readonly<Record<CollectionState, string>> = {
  collected: copy.adminCollectionCollected,
  disabled: copy.adminCollectionDisabled,
  outside_q3: copy.adminCollectionOutsideQ3,
  no_feed_url: copy.adminCollectionNoFeedUrl,
  bad_feed_url: copy.adminCollectionBadFeedUrl,
  category_unused: copy.adminCollectionCategoryUnused,
};

const COLLECTION_FAILURE_LABEL: Readonly<Record<CollectionFailure, string>> = {
  unsafe_url: copy.adminSourceFailureUnsafeUrl,
  unavailable: copy.adminSourceFailureUnavailable,
  timeout: copy.adminSourceFailureTimeout,
  too_large: copy.adminSourceFailureTooLarge,
  invalid_content: copy.adminSourceFailureInvalidContent,
  missing_key: copy.adminSourceFailureMissingKey,
  persistence_error: copy.adminSourceFailurePersistence,
};

/** 마지막 수집 in words: when, and the articles read and left out or why there are none. */
export function sourceRunText(run: AdminAllowedSource['lastRun']): string {
  if (run === null) return copy.adminSourceNeverRead;
  const reason = run.failure && COLLECTION_FAILURE_LABEL[run.failure];
  const outcome =
    run.status === 'succeeded'
      ? [
          `${copy.adminSourceRunItems} ${run.itemCount.toLocaleString('ko-KR')}${copy.adminSourceRunUnit}`,
          ...(run.skippedCount > 0
            ? [
                `${copy.adminSourceRunSkipped} ${run.skippedCount.toLocaleString('ko-KR')}${copy.adminSourceRunUnit}`,
              ]
            : []),
        ].join(' · ')
      : run.status === 'failed'
        ? `${copy.adminSourceRunFailed}(${reason ?? copy.adminSourceFailureUnavailable})`
        : `${copy.adminSourceRunDisabled}(${reason ?? copy.adminSourceRunIneligible})`;
  return `${formatKst(run.at)} · ${outcome}`;
}

/** The units the interval is entered in, each in minutes. */
export const INTERVAL_UNITS = ['minutes', 'hours', 'days'] as const;
export type IntervalUnit = (typeof INTERVAL_UNITS)[number];
const UNIT_MINUTES: Readonly<Record<IntervalUnit, number>> = {
  minutes: 1,
  hours: 60,
  days: 24 * 60,
};
export const INTERVAL_UNIT_LABEL: Readonly<Record<IntervalUnit, string>> = {
  minutes: copy.adminSourceIntervalMinutes,
  hours: copy.adminSourceIntervalHours,
  days: copy.adminSourceIntervalDays,
};

/** Minutes as the largest unit that divides them: 4320 → 3 days, 90 → 90 minutes. */
export function intervalParts(minutes: number): { amount: number; unit: IntervalUnit } {
  const unit = [...INTERVAL_UNITS].reverse().find((u) => minutes % UNIT_MINUTES[u] === 0)!;
  return { amount: minutes / UNIT_MINUTES[unit], unit };
}

/** 예상 갱신 간격 (M15-D36) in words: '3일마다', '1시간마다', '90분마다'. */
export function formatSourceInterval(minutes: number): string {
  const { amount, unit } = intervalParts(minutes);
  return `${amount.toLocaleString('ko-KR')}${INTERVAL_UNIT_LABEL[unit]}${copy.adminSourceIntervalEvery}`;
}

/**
 * A category as a picker option: a sub-category after its parent's name ('경제 › 주식'), a hidden
 * one marked — any may be chosen; whether its items are collected is the row's state.
 */
export function collectionCategoryOptions(
  categories: readonly AdminCategory[],
): { value: string; label: string }[] {
  const byId = new Map(categories.map((category) => [category.id, category]));
  return categories.map((category) => {
    const parent = category.parentId === null ? undefined : byId.get(category.parentId);
    const name = parent ? `${parent.nameKo} › ${category.nameKo}` : category.nameKo;
    return {
      value: String(category.id),
      label: category.isActive ? name : `${name} (${copy.adminCategoryHiddenTag})`,
    };
  });
}

export interface SourceFormValues {
  name: string;
  kind: AllowedSourceKind;
  domain: string;
  feedUrl: string;
  /** '' for none. */
  categoryId: string;
  nightCollection: boolean;
  intervalAmount: string;
  intervalUnit: IntervalUnit;
}

/** A new source's form: an official body, by day only, every day. */
export const EMPTY_SOURCE_FORM: SourceFormValues = {
  name: '',
  kind: 'official',
  domain: '',
  feedUrl: '',
  categoryId: '',
  nightCollection: false,
  intervalAmount: '1',
  intervalUnit: 'days',
};

/** A source's edit form, as it stands. */
export function sourceFormValues(source: AdminAllowedSource): SourceFormValues {
  const { amount, unit } = intervalParts(source.expectedIntervalMinutes);
  return {
    name: source.name,
    kind: source.kind,
    domain: source.domain,
    feedUrl: source.feedUrl ?? '',
    categoryId: source.category === null ? '' : String(source.category.id),
    nightCollection: source.nightCollection,
    intervalAmount: String(amount),
    intervalUnit: unit,
  };
}

/** The interval in minutes, or undefined when it is no whole number within the bounds. */
export function intervalMinutes(values: Pick<SourceFormValues, 'intervalAmount' | 'intervalUnit'>) {
  if (!/^[1-9][0-9]{0,6}$/.test(values.intervalAmount.trim())) return undefined;
  const minutes = Number(values.intervalAmount.trim()) * UNIT_MINUTES[values.intervalUnit];
  return minutes >= SOURCE_INTERVAL_MIN_MINUTES && minutes <= SOURCE_INTERVAL_MAX_MINUTES
    ? minutes
    : undefined;
}

/**
 * The source form's rules, the API's schemas restated in the admin's words. `fixedDomain` is the
 * source's domain on an edit (the field is left out: fixed once added), null on an add (the
 * field's host). The 수집 주소 is an http(s) address with no key or password in it (the key's
 * place written `{key}`), on that domain or a host under it (ADR-0233 I-8). The API checks
 * everything again; an address another source has, a second source of a host with none and a
 * second wire service on are its alone to refuse (`collectionFormError`).
 */
export function sourceFormSchema(fixedDomain: string | null) {
  return z
    .object({
      name: z
        .string()
        .refine((v) => allowedSourceNameSchema.safeParse(v).success, copy.adminSourceErrName),
      kind: z.enum(['official', 'press', 'wire']),
      domain: z
        .string()
        .refine(
          (v) => fixedDomain !== null || normalizeSourceDomain(v) !== undefined,
          copy.adminSourceErrDomain,
        ),
      feedUrl: z.string(),
      categoryId: z.string(),
      nightCollection: z.boolean(),
      intervalAmount: z.string(),
      intervalUnit: z.enum(INTERVAL_UNITS),
    })
    .superRefine((values, ctx) => {
      const feedUrlError = feedUrlFormError(
        values.feedUrl,
        fixedDomain ?? normalizeSourceDomain(values.domain),
      );
      if (feedUrlError !== undefined) {
        ctx.addIssue({ code: 'custom', path: ['feedUrl'], message: feedUrlError });
      }
      if (intervalMinutes(values) === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['intervalAmount'],
          message: copy.adminSourceErrInterval,
        });
      }
    });
}

/**
 * What is wrong with a 수집 주소 as typed, in the admin's words, or undefined: not an http(s)
 * address of 500 characters or less, one carrying a key or a password, or one off the domain
 * (when the domain is known: an add with no valid domain yet is the domain field's to say).
 */
function feedUrlFormError(feedUrl: string, domain: string | undefined): string | undefined {
  const trimmed = feedUrl.trim();
  if (trimmed === '') return undefined;
  if (feedUrlCarriesCredential(trimmed)) return copy.adminSourceErrFeedUrlCredential;
  if (!sourceFeedUrlSchema.safeParse(trimmed).success) return copy.adminSourceErrFeedUrl;
  if (domain !== undefined && !feedUrlOnDomain(trimmed, domain)) {
    return copy.adminSourceErrFeedUrlDomain;
  }
  return undefined;
}

/** `PUT /admin/sources/:id`'s fields (all but the domain), as the API will store them. */
function toSourceFields(
  values: SourceFormValues,
): Omit<UpdateAllowedSourceBody, 'expectedAccountId'> {
  return {
    name: allowedSourceNameSchema.parse(values.name),
    kind: values.kind,
    feedUrl: sourceFeedUrlSchema.parse(values.feedUrl),
    categoryId: values.categoryId === '' ? null : Number(values.categoryId),
    nightCollection: values.nightCollection,
    expectedIntervalMinutes: intervalMinutes(values)!,
  };
}

/** `POST /admin/sources`: the fields and the domain as its host. */
export function toCreateSourceFields(
  values: SourceFormValues,
): Omit<CreateAllowedSourceBody, 'expectedAccountId'> {
  return { ...toSourceFields(values), domain: normalizeSourceDomain(values.domain)! };
}

/**
 * An edit that changes nothing is no request (the API would record nothing): undefined then.
 */
export function changedSourceFields(
  values: SourceFormValues,
  source: AdminAllowedSource,
): Omit<UpdateAllowedSourceBody, 'expectedAccountId'> | undefined {
  const fields = toSourceFields(values);
  const same =
    fields.name === source.name &&
    fields.kind === source.kind &&
    fields.feedUrl === source.feedUrl &&
    fields.categoryId === (source.category?.id ?? null) &&
    fields.nightCollection === source.nightCollection &&
    fields.expectedIntervalMinutes === source.expectedIntervalMinutes;
  return same ? undefined : fields;
}

export const keywordFormSchema = z.object({
  keyword: z
    .string()
    .refine((v) => interestKeywordSchema.safeParse(v).success, copy.adminKeywordErr),
  categoryId: z.string(),
});
export type KeywordFormValues = z.infer<typeof keywordFormSchema>;
export const EMPTY_KEYWORD_FORM: KeywordFormValues = { keyword: '', categoryId: '' };

/**
 * A refusal that belongs on a field: a host with a source with no address already, a keyword or
 * a 수집 주소 already listed, a 수집 주소 off the domain or carrying a key, one emptied while
 * another source of the host has none (ADR-0233 I-4), or a second wire service on (M15-Q3 '통신사
 * 1곳' — the kind field's on a form, the toast's on 켜기).
 */
export function collectionFormError(
  error: unknown,
): { field: 'domain' | 'keyword' | 'feedUrl' | 'kind'; message: string } | undefined {
  if (!isApiError(error, 'VALIDATION_ERROR')) return undefined;
  const field = validationField(error);
  const message = validationMessage(error);
  if (field === 'domain') {
    return {
      field,
      message:
        message === ALLOWED_SOURCE_REFUSALS.domainTaken.message
          ? copy.adminSourceErrDomainTaken
          : copy.adminSourceErrDomain,
    };
  }
  if (field === 'keyword') {
    return {
      field,
      message:
        message === ALLOWED_SOURCE_REFUSALS.keywordTaken.message
          ? copy.adminKeywordErrTaken
          : copy.adminKeywordErr,
    };
  }
  if (field === 'feedUrl') {
    const words = new Map<string | undefined, string>([
      [ALLOWED_SOURCE_REFUSALS.feedUrlOffDomain.message, copy.adminSourceErrFeedUrlDomain],
      [ALLOWED_SOURCE_REFUSALS.feedUrlTaken.message, copy.adminSourceErrFeedUrlTaken],
      [ALLOWED_SOURCE_REFUSALS.feedUrlNeeded.message, copy.adminSourceErrFeedUrlNeeded],
      [FEED_URL_CREDENTIAL_REFUSAL, copy.adminSourceErrFeedUrlCredential],
    ]);
    return { field, message: words.get(message) ?? copy.adminSourceErrFeedUrl };
  }
  if (field === 'kind' && message === ALLOWED_SOURCE_REFUSALS.wireTaken.message) {
    return { field, message: copy.adminSourceErrWireTaken };
  }
  return undefined;
}

/**
 * A refused write in words, for the toast: the cookie of another account (ADR-0092), a category
 * or row that is not there, a field refusal, anything else. The caller reads the list again.
 */
export function collectionWriteErrorMessage(error: unknown): string {
  if (isForAnotherAccount(error)) return copy.sessionChanged;
  const onForm = collectionFormError(error);
  if (onForm !== undefined) return onForm.message;
  if (isApiError(error, 'NOT_FOUND')) return copy.adminCollectionNotFound;
  return copy.errUnknown;
}
