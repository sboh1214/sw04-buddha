import {
  THEME_DATE_MAX,
  THEME_DATE_MIN,
  featuredThemeShown,
  THEME_DATE_OUT_OF_RANGE,
  THEME_INTRO_MAX,
  THEME_NAME_MAX,
  THEME_NOTICE_BODY_MAX,
  THEME_NOTICE_TITLE_MAX,
  THEME_REFUSALS,
  themeSlugSchema,
} from '@buddha/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { type FieldErrors, type Resolver } from 'react-hook-form';
import * as z from 'zod';
import { copy } from '@/copy';
import { nicknameShown } from './account-closure';
import {
  type AdminFeaturedTheme,
  type AdminTheme,
  type AdminThemeMarket,
  type AdminThemeNotice,
  type CreateThemeFields,
  type UpdateThemeFields,
  isApiError,
  isForAnotherAccount,
  validationField,
  validationMessage,
} from './api';
import { formatKst } from './datetime';
import { formatThemePeriod } from './themes';

/**
 * 테마 (#81, ADR-0088), the admin half: the theme form and the notice form, the bodies they send,
 * and the words for a refusal — kept out of the components so the node test runner reaches them
 * (vitest runs with no DOM here).
 *
 * Owner decisions (ADR-0069 decision 4, the #81 rows, and of 2026-10-19): every field is
 * required; the period is two Korean dates, both in it; the address is the slug the operator
 * chooses at creation and cannot change once the theme has been published; a theme is published
 * with a market in it; a notice is plain text, title up to 100 and body up to 5,000 characters.
 * And of the second round the same day: the dates lie within 2000-01-01 and 2100-12-31, and the
 * market a publish needs is one that is not a draft — since #174 a public one, neither a draft nor
 * in review (ADR-0093 decision 1, item 12). And of M15-D3 (#409, ADR-0230): the period is optional
 * — both dates, or neither for a theme with no period, which reads as 진행 중 (I-1, I-2) — and the
 * screens call a theme 주제.
 */

/** The theme form's values: the strings the inputs hold. Dates are `<input type="date">`'s. */
export interface ThemeFormValues {
  slug: string;
  name: string;
  intro: string;
  /** `YYYY-MM-DD`, a Korean date. */
  startDate: string;
  endDate: string;
}

export const EMPTY_THEME_FORM: ThemeFormValues = {
  slug: '',
  name: '',
  intro: '',
  startDate: '',
  endDate: '',
};

/** A `YYYY-MM-DD` the date input gives; '' when it holds none. */
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * No date: the input is empty. Only that is a period left out (#409) — any other value, a year of
 * five digits that a date input can hold too, is a date the form refuses. An input half filled
 * gives '' as well: `themeFormResolver` refuses it from the input's own state.
 */
const isEmpty = (value: string) => value === '';
/**
 * A date the API takes (owner decision 2026-10-19, second round): from `THEME_DATE_MIN` to
 * `THEME_DATE_MAX`, which the inputs' `min` and `max` also offer a browser — but a typed year can
 * still fall outside them, so the form says the range.
 */
const isThemeDate = (value: string) =>
  DATE.test(value) && value >= THEME_DATE_MIN && value <= THEME_DATE_MAX;

/**
 * The form's rules, the API's restated in the admin's words: the slug in a market slug's alphabet
 * (`themeSlugSchema`, the API's own), the name and the introduction within their bounds, both
 * dates or neither (#409) — one alone asks for the other, any value but an empty one that is no
 * date in the range says the range — and an end on or after the start. The API checks everything
 * again; a refusal it alone can give (a taken slug, a fixed one, a start after an end another
 * admin just moved) lands on the field through `themeFormError`.
 */
export const themeFormSchema = z
  .object({
    slug: z
      .string()
      .trim()
      .refine((value) => themeSlugSchema.safeParse(value).success, copy.errThemeSlug),
    name: z.string().trim().min(1, copy.errThemeName).max(THEME_NAME_MAX, copy.errThemeName),
    intro: z.string().trim().min(1, copy.errThemeIntro).max(THEME_INTRO_MAX, copy.errThemeIntro),
    startDate: z
      .string()
      .refine((value) => isEmpty(value) || isThemeDate(value), copy.errThemeDateRange),
    endDate: z
      .string()
      .refine((value) => isEmpty(value) || isThemeDate(value), copy.errThemeDateRange),
  })
  // Both dates or neither (#409, ADR-0230 I-2): the empty half asks for itself.
  .refine((values) => !isEmpty(values.startDate) || isEmpty(values.endDate), {
    message: copy.errThemeStartDate,
    path: ['startDate'],
  })
  .refine((values) => !isEmpty(values.endDate) || isEmpty(values.startDate), {
    message: copy.errThemeEndDateRequired,
    path: ['endDate'],
  })
  .refine(
    (values) =>
      !isThemeDate(values.startDate) ||
      !isThemeDate(values.endDate) ||
      values.endDate >= values.startDate,
    { message: copy.errThemeEndDate, path: ['endDate'] },
  );

/**
 * Whether a date input holds a date begun but not finished — a year typed with the month still
 * blank, or a part of a stored date deleted. Such an input gives '' as an empty one does, so the
 * schema alone would read it as no date and a save would drop the period unasked; only the
 * input's own `validity.badInput` tells the two apart (#409, ADR-0230 decision 7). The forms are
 * `noValidate`, so the browser does not stop it either. A field with no element (as in a test
 * without a DOM) is not half filled.
 */
export function dateInputIncomplete(ref: unknown): boolean {
  if (typeof ref !== 'object' || ref === null || !('validity' in ref)) return false;
  const { validity } = ref as { validity?: { badInput?: unknown } };
  return validity?.badInput === true;
}

const THEME_DATE_FIELDS = ['startDate', 'endDate'] as const;
const themeSchemaResolver = zodResolver(themeFormSchema);

/**
 * The theme form's resolver: `themeFormSchema`, and on each date input left half filled
 * (`dateInputIncomplete`) a refusal in place of what the schema read from its '' — so only an
 * input that is really empty is a period left out. The other fields' refusals stay, so one
 * submit shows them all.
 */
export const themeFormResolver: Resolver<ThemeFormValues> = async (values, context, options) => {
  const result = await themeSchemaResolver(values, context, options);
  const incomplete = THEME_DATE_FIELDS.filter((name) =>
    dateInputIncomplete(options.fields[name]?.ref),
  );
  if (incomplete.length === 0) return result;
  const errors: FieldErrors<ThemeFormValues> = { ...result.errors };
  for (const name of incomplete) {
    errors[name] = { type: 'incomplete', message: copy.errThemeDateIncomplete };
  }
  return { values: {}, errors };
};

/**
 * A date input's value as the API takes it: the date, or null for an empty input — no period
 * (#409). Anything else the schema has refused already; were it sent, the API would refuse it.
 */
const dateOrNull = (value: string): string | null => (isEmpty(value) ? null : value);

/**
 * `POST /admin/themes`: every field, trimmed, the dates null when the theme has no period (#409)
 * — the fields alone; the press adds the admin on screen (`useOperatorId`, ADR-0092), as on every
 * theme write.
 */
export function toCreateThemeBody(values: ThemeFormValues): CreateThemeFields {
  return {
    slug: values.slug.trim(),
    name: values.name.trim(),
    intro: values.intro.trim(),
    startDate: dateOrNull(values.startDate),
    endDate: dateOrNull(values.endDate),
  };
}

/** The edit form's starting values: the theme as stored, empty dates for no period. */
export function themeFormValues(theme: AdminTheme): ThemeFormValues {
  return {
    slug: theme.slug,
    name: theme.name,
    intro: theme.intro,
    startDate: theme.startDate ?? '',
    endDate: theme.endDate ?? '',
  };
}

/**
 * A theme's period as the admin screens write it: the period line, or 기간 없음 for a theme with
 * none (#409, ADR-0230 I-1).
 */
export function formatAdminThemePeriod(
  theme: Pick<AdminTheme, 'startDate' | 'endDate'>,
  now: number,
): string {
  return formatThemePeriod(theme, now) ?? copy.adminThemePeriodNone;
}

/**
 * Whether the slug may still change: until the theme is first published (owner decision
 * 2026-10-19). The edit form shows the field read-only from then on.
 */
export function themeSlugEditable(theme: Pick<AdminTheme, 'firstPublishedAt'>): boolean {
  return theme.firstPublishedAt === null;
}

/**
 * `PATCH /admin/themes/:id`: only the fields that differ from the stored theme, or `undefined`
 * when nothing does (the save is then no request). The slug is left out once it is fixed, so a
 * save of the other fields is never refused for it. Emptying both dates sends both nulls: the
 * theme then has no period (#409).
 */
export function toUpdateThemeBody(
  values: ThemeFormValues,
  theme: AdminTheme,
): UpdateThemeFields | undefined {
  const next = toCreateThemeBody(values);
  const body: UpdateThemeFields = {};
  if (themeSlugEditable(theme) && next.slug !== theme.slug) body.slug = next.slug;
  if (next.name !== theme.name) body.name = next.name;
  if (next.intro !== theme.intro) body.intro = next.intro;
  if (next.startDate !== theme.startDate) body.startDate = next.startDate;
  if (next.endDate !== theme.endDate) body.endDate = next.endDate;
  return Object.keys(body).length === 0 ? undefined : body;
}

export type ThemeFormField = keyof ThemeFormValues;

const THEME_FORM_FIELDS: readonly ThemeFormField[] = [
  'slug',
  'name',
  'intro',
  'startDate',
  'endDate',
];

/**
 * Where a refused create or edit lands on the form: the field the API named, with words the admin
 * can act on — a slug another theme has, a slug fixed by the first publish, a malformed one; a
 * period out of order, on the half the request sent (`THEME_REFUSALS`: a start sent alone that is
 * after the stored end, which another admin may have just moved, or an end before the start); a
 * date outside the range (`THEME_DATE_OUT_OF_RANGE`); a half missing beside the other (#409:
 * `startDateWithEnd`, `endDateWithStart`, which another admin's edit may cause too); the other
 * fields' bounds. `undefined` for anything else, which is the toast's.
 */
export function themeFormError(
  error: unknown,
): { field: ThemeFormField; message: string } | undefined {
  if (!isApiError(error, 'VALIDATION_ERROR')) return undefined;
  const named = validationField(error);
  const field = THEME_FORM_FIELDS.find((candidate) => candidate === named);
  if (field === undefined) return undefined;
  const reason = validationMessage(error);
  switch (field) {
    case 'slug':
      if (reason === THEME_REFUSALS.slugTaken.message) {
        return { field, message: copy.errThemeSlugTaken };
      }
      if (reason === THEME_REFUSALS.slugFixed.message) {
        return { field, message: copy.adminThemeSlugFixed };
      }
      return { field, message: copy.errThemeSlug };
    case 'name':
      return { field, message: copy.errThemeName };
    case 'intro':
      return { field, message: copy.errThemeIntro };
    case 'startDate':
      return {
        field,
        message:
          reason === THEME_REFUSALS.startAfterEnd.message
            ? copy.errThemeStartDateOrder
            : reason === THEME_DATE_OUT_OF_RANGE
              ? copy.errThemeDateRange
              : copy.errThemeStartDate,
      };
    case 'endDate':
      return {
        field,
        message:
          reason === THEME_REFUSALS.endBeforeStart.message
            ? copy.errThemeEndDate
            : reason === THEME_DATE_OUT_OF_RANGE
              ? copy.errThemeDateRange
              : copy.errThemeEndDateRequired,
      };
  }
}

/**
 * A refused publish or another theme write, in words: a publish of a theme with no market in it
 * that is public — neither a draft nor in review (owner decisions 2026-10-19, #174) — a theme
 * that is not there, the cookie of
 * another account (`copy.sessionChanged` — every theme write names the admin on screen, and the
 * caller asks for the session again, ADR-0092), or anything else.
 */
export function themeWriteErrorMessage(error: unknown): string {
  if (isForAnotherAccount(error)) return copy.sessionChanged;
  if (
    isApiError(error, 'VALIDATION_ERROR') &&
    validationField(error) === THEME_REFUSALS.noPublicMarket.field
  ) {
    return copy.adminThemePublishNeedsMarket;
  }
  if (isApiError(error, 'NOT_FOUND')) return copy.adminThemeNotFound;
  return copy.errUnknown;
}

/** The notice form: a title and a plain-text body, both required. */
export interface ThemeNoticeFormValues {
  title: string;
  body: string;
}

export const EMPTY_THEME_NOTICE_FORM: ThemeNoticeFormValues = { title: '', body: '' };

export const themeNoticeFormSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, copy.errThemeNoticeTitle)
    .max(THEME_NOTICE_TITLE_MAX, copy.errThemeNoticeTitle),
  body: z
    .string()
    .trim()
    .min(1, copy.errThemeNoticeBody)
    .max(THEME_NOTICE_BODY_MAX, copy.errThemeNoticeBody),
});

/** A notice's fields as sent, trimmed. */
export function toThemeNoticeBody(values: ThemeNoticeFormValues): ThemeNoticeFormValues {
  return { title: values.title.trim(), body: values.body.trim() };
}

/**
 * What the market picker offers for one market it found: `linked` for one already in the theme —
 * the API would change nothing — and `linkable` for the rest, in any status (ADR-0069 decision 4,
 * '편성 규칙': a draft or one in review too, which the public pages show once it is public —
 * 개장 예정 or 거래 중 — and which a publish counts from then, not before; owner decision
 * 2026-10-19, second round; ADR-0093 decision 1, item 12).
 */
export function themePickState(
  candidateId: string,
  linkedIds: ReadonlySet<string>,
): 'linked' | 'linkable' {
  return linkedIds.has(candidateId.toLowerCase()) ? 'linked' : 'linkable';
}

/**
 * The admin who made the theme, put a market in it or wrote a notice, as the theme's admin page
 * names them: the nickname, or '탈퇴한 사용자' once that admin has closed the account. An admin
 * closes only once the role is revoked, and the theme, its markets and its notices stay, so the
 * API sends the account by id with a null nickname then (#140, ADR-0086 — as the base's other
 * admin screens name it).
 */
export function themeActorName(actor: Pick<AdminTheme['createdBy'], 'nickname'>): string {
  return nicknameShown(actor.nickname);
}

/** The line under a market in the theme: when it was put in, and by whom. */
export function formatThemeMarketLinked(
  row: Pick<AdminThemeMarket, 'linkedAt' | 'linkedBy'>,
): string {
  return `${copy.adminThemeMarketLinkedAt} ${formatKst(row.linkedAt)} · ${themeActorName(row.linkedBy)}`;
}

/** The line under a notice's title: when and by whom it was written, and its last edit if any. */
export function formatThemeNoticeByline(
  notice: Pick<AdminThemeNotice, 'createdAt' | 'createdBy' | 'editedAt'>,
): string {
  const edited =
    notice.editedAt === null
      ? ''
      : ` · ${copy.adminThemeNoticeEditedAt} ${formatKst(notice.editedAt)}`;
  return `${formatKst(notice.createdAt)} · ${themeActorName(notice.createdBy)}${edited}`;
}

/**
 * 대표 주제 (#409, ADR-0230; M15-D3), the line under a market in two themes or more: the theme set
 * as its representative, when and by whom — or that none is set yet. A market in one theme has
 * that theme as its representative (I-4) and no line; one set while it was in one theme keeps it.
 */
export function formatThemeMarketRepresentative(
  row: Pick<AdminThemeMarket, 'representative'>,
): string {
  if (row.representative === null) return copy.adminThemeMarketRepresentativeNone;
  const { themeName, setAt, setBy } = row.representative;
  return `${copy.adminThemeMarketRepresentative}: ${themeName} · ${formatKst(setAt)} · ${themeActorName(setBy)}`;
}

/** How many themes a market is in, as the market's row says it: 주제 2개에 들어 있음. */
export function formatThemeMarketThemeCount(row: Pick<AdminThemeMarket, 'themeCount'>): string {
  return `${copy.adminThemeMarketThemeCountPrefix} ${row.themeCount}${copy.adminThemeMarketThemeCountSuffix}`;
}

/**
 * Whether the market's row offers 이 주제를 대표로: for a market in two themes or more whose
 * representative is not this theme (ADR-0230 I-4 lets the API take one in one theme too; the
 * screen does not offer what changes nothing a member can tell apart).
 */
export function canSetRepresentative(
  row: Pick<AdminThemeMarket, 'themeCount' | 'representative'>,
  themeId: string,
): boolean {
  return row.themeCount >= 2 && row.representative?.themeId !== themeId.toLowerCase();
}

/** A refused 대표 주제: a market no longer in this theme, else as every theme write. */
export function representativeWriteErrorMessage(error: unknown): string {
  if (
    isApiError(error, 'VALIDATION_ERROR') &&
    validationMessage(error) === THEME_REFUSALS.notInTheme.message
  ) {
    return copy.adminThemeMarketRepresentativeNotIn;
  }
  return themeWriteErrorMessage(error);
}

/**
 * Whether the public read (`GET /featured-themes`) shows a theme of the recommended order, and if
 * not, why (ADR-0230 I-5): published with a public market, else unpublished, else no public
 * market. The screen says it beside the place, so an admin who orders an unpublished theme knows.
 */
export function featuredThemeVisibility(
  theme: Pick<AdminFeaturedTheme, 'publishedAt' | 'publicMarketCount'>,
): 'shown' | 'unpublished' | 'noMarket' {
  if (featuredThemeShown(theme)) return 'shown';
  return theme.publishedAt === null ? 'unpublished' : 'noMarket';
}

export const FEATURED_VISIBILITY_LABEL: Record<
  ReturnType<typeof featuredThemeVisibility>,
  string
> = {
  shown: copy.adminThemeFeaturedShown,
  unpublished: copy.adminThemeFeaturedHiddenUnpublished,
  noMarket: copy.adminThemeFeaturedHiddenNoMarket,
};

/**
 * The order with the theme at `index` moved one place up (`-1`) or down (`+1`); the same order
 * when it would leave the list.
 */
export function moveFeatured(ids: readonly string[], index: number, step: -1 | 1): string[] {
  const target = index + step;
  if (index < 0 || index >= ids.length || target < 0 || target >= ids.length) return [...ids];
  const next = [...ids];
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}

/**
 * A refused order, in words: one another admin changed since this screen read it
 * (`featuredOrderChanged` — the screen reads it again), a theme that is not there, the cookie of
 * another account, or anything else.
 */
export function featuredWriteErrorMessage(error: unknown): string {
  if (
    isApiError(error, 'VALIDATION_ERROR') &&
    validationField(error) === THEME_REFUSALS.featuredOrderChanged.field
  ) {
    return copy.adminThemeFeaturedChanged;
  }
  return themeWriteErrorMessage(error);
}
