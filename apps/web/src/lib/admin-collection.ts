import {
  ALLOWED_SOURCE_REFUSALS,
  SOURCE_INTERVAL_MAX_MINUTES,
  SOURCE_INTERVAL_MIN_MINUTES,
  allowedSourceNameSchema,
  interestKeywordSchema,
  normalizeSourceDomain,
  sourceFeedUrlSchema,
  type AllowedSourceKind,
  type AllowedSourceMethod,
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

/**
 * 허용 출처와 관심 키워드 (#434, ADR-0233; N07 §1·§9, M15-Q3·D36), the admin half: the words for a
 * source's kind, method and collection state, its expected update interval in the largest whole
 * unit, the forms' rules and bodies, and the words for a refusal — out of the components so the
 * node test runner reaches them.
 */

export const SOURCE_KIND_LABEL: Readonly<Record<AllowedSourceKind, string>> = {
  official: copy.adminSourceKindOfficial,
  press: copy.adminSourceKindPress,
  wire: copy.adminSourceKindWire,
};

export const SOURCE_METHOD_LABEL: Readonly<Record<AllowedSourceMethod, string>> = {
  rss: copy.adminSourceMethodRss,
  api: copy.adminSourceMethodApi,
};

/** Whether the collector reads it now, and why not (ADR-0233 I-7·I-8). */
export const COLLECTION_STATE_LABEL: Readonly<Record<CollectionState, string>> = {
  collected: copy.adminCollectionCollected,
  disabled: copy.adminCollectionDisabled,
  no_feed_url: copy.adminCollectionNoFeedUrl,
  category_unused: copy.adminCollectionCategoryUnused,
};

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
  method: AllowedSourceMethod;
  feedUrl: string;
  /** '' for none. */
  categoryId: string;
  nightCollection: boolean;
  intervalAmount: string;
  intervalUnit: IntervalUnit;
}

/** A new source's form: an official body read by RSS, by day only, every day. */
export const EMPTY_SOURCE_FORM: SourceFormValues = {
  name: '',
  kind: 'official',
  domain: '',
  method: 'rss',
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
    method: source.method,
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
 * The source form's rules, the API's schemas restated in the admin's words. `editing` leaves the
 * domain out (fixed once added). The API checks everything again; a domain another source has is
 * its alone to refuse (`sourceFormError`).
 */
export function sourceFormSchema(editing: boolean) {
  return z
    .object({
      name: z
        .string()
        .refine((v) => allowedSourceNameSchema.safeParse(v).success, copy.adminSourceErrName),
      kind: z.enum(['official', 'press', 'wire']),
      domain: z
        .string()
        .refine(
          (v) => editing || normalizeSourceDomain(v) !== undefined,
          copy.adminSourceErrDomain,
        ),
      method: z.enum(['rss', 'api']),
      feedUrl: z
        .string()
        .refine((v) => sourceFeedUrlSchema.safeParse(v).success, copy.adminSourceErrFeedUrl),
      categoryId: z.string(),
      nightCollection: z.boolean(),
      intervalAmount: z.string(),
      intervalUnit: z.enum(INTERVAL_UNITS),
    })
    .superRefine((values, ctx) => {
      if (intervalMinutes(values) === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['intervalAmount'],
          message: copy.adminSourceErrInterval,
        });
      }
    });
}

/** `PUT /admin/sources/:id`'s fields (all but the domain), as the API will store them. */
export function toSourceFields(
  values: SourceFormValues,
): Omit<UpdateAllowedSourceBody, 'expectedAccountId'> {
  return {
    name: allowedSourceNameSchema.parse(values.name),
    kind: values.kind,
    method: values.method,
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
    fields.method === source.method &&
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

/** A refusal that belongs on a field: a domain or keyword already listed. */
export function collectionFormError(
  error: unknown,
): { field: 'domain' | 'keyword'; message: string } | undefined {
  if (!isApiError(error, 'VALIDATION_ERROR')) return undefined;
  const field = validationField(error);
  const taken = validationMessage(error) === ALLOWED_SOURCE_REFUSALS.domainTaken.message;
  if (field === 'domain') {
    return { field, message: taken ? copy.adminSourceErrDomainTaken : copy.adminSourceErrDomain };
  }
  if (field === 'keyword') {
    return { field, message: taken ? copy.adminKeywordErrTaken : copy.adminKeywordErr };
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
