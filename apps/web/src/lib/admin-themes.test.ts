import {
  THEME_DATE_OUT_OF_RANGE,
  THEME_NOTICE_BODY_MAX,
  THEME_NOTICE_TITLE_MAX,
  THEME_REFUSALS,
} from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import {
  EMPTY_THEME_FORM,
  FEATURED_VISIBILITY_LABEL,
  type ThemeFormValues,
  canSetRepresentative,
  dateInputIncomplete,
  featuredThemeVisibility,
  featuredWriteErrorMessage,
  formatAdminThemePeriod,
  formatThemeMarketLinked,
  formatThemeMarketRepresentative,
  formatThemeMarketThemeCount,
  moveFeatured,
  representativeWriteErrorMessage,
  formatThemeNoticeByline,
  themeActorName,
  themeFormError,
  themeFormResolver,
  themeFormSchema,
  themeFormValues,
  themeNoticeFormSchema,
  themePickState,
  themeSlugEditable,
  themeWriteErrorMessage,
  toCreateThemeBody,
  toThemeNoticeBody,
  toUpdateThemeBody,
} from './admin-themes';
import { type AdminTheme, ApiError, type ErrorEnvelope } from './api';
import { formatKst } from './datetime';
import { formatThemePeriod } from './themes';

const ID = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';

const theme: AdminTheme = {
  id: ID,
  slug: '2026-election',
  name: '선거 주간',
  startDate: '2026-10-20',
  endDate: '2026-11-03',
  status: 'upcoming',
  publishedAt: null,
  firstPublishedAt: null,
  createdAt: '2026-10-19T00:00:00.000Z',
  updatedAt: '2026-10-19T00:00:00.000Z',
  intro: '소개',
  createdBy: { id: 'admin-1', nickname: '운영자' },
  notices: [],
  featuredPosition: null,
};

const values: ThemeFormValues = {
  slug: ' 2026-election ',
  name: ' 선거 주간 ',
  intro: ' 소개 ',
  startDate: '2026-10-20',
  endDate: '2026-11-03',
};

const refused = (
  field: string,
  message: string,
  code: ErrorEnvelope['error']['code'] = 'VALIDATION_ERROR',
) => new ApiError(400, { code, message: 'refused', details: [{ path: [field], message }] });

describe('themeFormSchema (#81, owner decision 2026-10-19)', () => {
  const issues = (input: ThemeFormValues) =>
    themeFormSchema.safeParse(input).error?.issues.map((issue) => [issue.path[0], issue.message]);

  it('takes every field filled and the end on or after the start', () => {
    expect(themeFormSchema.safeParse(values).success).toBe(true);
    expect(themeFormSchema.safeParse({ ...values, endDate: values.startDate }).success).toBe(true);
  });

  it('requires every field but the period, in the admin’s words', () => {
    expect(issues(EMPTY_THEME_FORM)).toEqual([
      ['slug', copy.errThemeSlug],
      ['name', copy.errThemeName],
      ['intro', copy.errThemeIntro],
    ]);
    // An empty end beside a start asks for the end, not for an order nothing entered can have.
    expect(issues({ ...values, endDate: '' })).toEqual([['endDate', copy.errThemeEndDateRequired]]);
  });

  it('takes both dates or neither, one alone asking for the other (#409, ADR-0230 I-2)', () => {
    expect(themeFormSchema.safeParse({ ...values, startDate: '', endDate: '' }).success).toBe(true);
    expect(issues({ ...values, startDate: '' })).toEqual([['startDate', copy.errThemeStartDate]]);
    expect(issues({ ...values, endDate: '' })).toEqual([['endDate', copy.errThemeEndDateRequired]]);
    // Each says to empty both for a theme with no period.
    for (const message of [copy.errThemeStartDate, copy.errThemeEndDateRequired]) {
      expect(message).toContain('두 날짜를 모두 비웁니다');
    }
  });

  it('takes the dates the API takes, from 2000-01-01 to 2100-12-31, and says the range otherwise (owner decision 2026-10-19, second round)', () => {
    expect(
      themeFormSchema.safeParse({ ...values, startDate: '2000-01-01', endDate: '2100-12-31' })
        .success,
    ).toBe(true);
    expect(issues({ ...values, startDate: '1999-12-31' })).toEqual([
      ['startDate', copy.errThemeDateRange],
    ]);
    expect(issues({ ...values, startDate: '0000-01-01' })).toEqual([
      ['startDate', copy.errThemeDateRange],
    ]);
    expect(issues({ ...values, endDate: '2101-01-01' })).toEqual([
      ['endDate', copy.errThemeDateRange],
    ]);
    // Not a date the API takes at all: the field says the range too.
    expect(issues({ ...values, endDate: '+10000-01-01' })).toEqual([
      ['endDate', copy.errThemeDateRange],
    ]);
  });

  it('reads only an empty input as no date, refusing a five-digit year rather than dropping it (#409)', () => {
    // A date input holds a year past 9999 as five digits: never a period left out — it says the
    // range, and the empty half beside it still asks for itself.
    expect(issues({ ...values, startDate: '10000-01-01', endDate: '10000-01-02' })).toEqual([
      ['startDate', copy.errThemeDateRange],
      ['endDate', copy.errThemeDateRange],
    ]);
    expect(issues({ ...values, startDate: '10000-01-01', endDate: '' })).toEqual([
      ['startDate', copy.errThemeDateRange],
      ['endDate', copy.errThemeEndDateRequired],
    ]);
    expect(issues({ ...values, startDate: '', endDate: '10000-01-01' })).toEqual([
      ['endDate', copy.errThemeDateRange],
      ['startDate', copy.errThemeStartDate],
    ]);
  });

  it("refuses an end before the start, and a slug outside a market slug's alphabet", () => {
    expect(issues({ ...values, endDate: '2026-10-19' })).toEqual([
      ['endDate', copy.errThemeEndDate],
    ]);
    for (const slug of ['ab', 'Upper', 'with space', ID]) {
      expect(issues({ ...values, slug }), slug).toEqual([['slug', copy.errThemeSlug]]);
    }
  });
});

describe('themeFormResolver (#409, ADR-0230 decision 7)', () => {
  /** A date input as react-hook-form holds it: its value, and whether it is half filled. */
  const dateInput = (name: string, value: string, badInput: boolean) => ({
    name,
    ref: { name, type: 'date', value, validity: { badInput } },
  });
  const resolve = (input: ThemeFormValues, start: boolean, end: boolean) =>
    themeFormResolver(input, undefined, {
      fields: {
        startDate: dateInput('startDate', input.startDate, start),
        endDate: dateInput('endDate', input.endDate, end),
      },
      shouldUseNativeValidation: false,
    });
  const messages = (result: Awaited<ReturnType<typeof resolve>>) =>
    Object.fromEntries(
      Object.entries(result.errors).map(([field, error]) => [field, error?.message]),
    );

  it('refuses a date input left half filled, whose value is as empty as an empty one', async () => {
    const half = { ...values, startDate: '', endDate: '' };
    // Read from the values alone, two half-filled inputs are a theme with no period.
    expect(themeFormSchema.safeParse(half).success).toBe(true);
    const result = await resolve(half, true, true);
    expect(result.values).toEqual({});
    expect(messages(result)).toEqual({
      startDate: copy.errThemeDateIncomplete,
      endDate: copy.errThemeDateIncomplete,
    });
    // One half filled beside a date: that input's own refusal, not 'enter the start'.
    expect(messages(await resolve({ ...values, startDate: '' }, true, false))).toEqual({
      startDate: copy.errThemeDateIncomplete,
    });
    expect(messages(await resolve({ ...values, endDate: '' }, false, true))).toEqual({
      endDate: copy.errThemeDateIncomplete,
    });
  });

  it('takes two empty inputs as no period, and keeps the other fields’ refusals', async () => {
    const none = await resolve({ ...values, startDate: '', endDate: '' }, false, false);
    expect(none.errors).toEqual({});
    expect(none.values).toMatchObject({ slug: '2026-election', startDate: '', endDate: '' });
    expect(messages(await resolve({ ...values, slug: '', startDate: '' }, true, false))).toEqual({
      slug: copy.errThemeSlug,
      startDate: copy.errThemeDateIncomplete,
    });
    // A field with no element is read from its value alone.
    const bare = await themeFormResolver({ ...values, endDate: '' }, undefined, {
      fields: {},
      shouldUseNativeValidation: false,
    });
    expect(bare.errors.endDate?.message).toBe(copy.errThemeEndDateRequired);
  });

  it('reads only an element whose validity says so as half filled', () => {
    expect(dateInputIncomplete({ validity: { badInput: true } })).toBe(true);
    for (const ref of [undefined, null, {}, { validity: {} }, { validity: { badInput: false } }]) {
      expect(dateInputIncomplete(ref), JSON.stringify(ref)).toBe(false);
    }
  });
});

describe('the bodies', () => {
  it('creates a theme with no period with both dates null (#409)', () => {
    expect(toCreateThemeBody({ ...values, startDate: '', endDate: '' })).toEqual({
      slug: '2026-election',
      name: '선거 주간',
      intro: '소개',
      startDate: null,
      endDate: null,
    });
  });

  it('empties a period with both nulls, and gives a theme with none one (#409)', () => {
    expect(
      toUpdateThemeBody({ ...themeFormValues(theme), startDate: '', endDate: '' }, theme),
    ).toEqual({ startDate: null, endDate: null });
    const undated: AdminTheme = { ...theme, startDate: null, endDate: null, status: 'ongoing' };
    expect(themeFormValues(undated)).toMatchObject({ startDate: '', endDate: '' });
    expect(toUpdateThemeBody(themeFormValues(undated), undated)).toBeUndefined();
    expect(toUpdateThemeBody(values, undated)).toEqual({
      startDate: '2026-10-20',
      endDate: '2026-11-03',
    });
  });

  it('writes 기간 없음 on the admin screens for a theme with no period', () => {
    const now = Date.parse('2026-10-19T00:00:00Z');
    expect(formatAdminThemePeriod({ startDate: null, endDate: null }, now)).toBe(
      copy.adminThemePeriodNone,
    );
    expect(formatAdminThemePeriod(theme, now)).toBe(formatThemePeriod(theme, now));
  });

  it('creates with every field trimmed', () => {
    expect(toCreateThemeBody(values)).toEqual({
      slug: '2026-election',
      name: '선거 주간',
      intro: '소개',
      startDate: '2026-10-20',
      endDate: '2026-11-03',
    });
  });

  it('edits only what changed, and sends nothing when nothing did', () => {
    expect(toUpdateThemeBody(themeFormValues(theme), theme)).toBeUndefined();
    expect(toUpdateThemeBody(values, theme)).toBeUndefined();
    expect(
      toUpdateThemeBody(
        { ...themeFormValues(theme), name: '새 이름', endDate: '2026-11-04' },
        theme,
      ),
    ).toEqual({ name: '새 이름', endDate: '2026-11-04' });
    expect(toUpdateThemeBody({ ...themeFormValues(theme), slug: 'new-address' }, theme)).toEqual({
      slug: 'new-address',
    });
  });

  it('leaves the slug out once the theme has been published, so the rest still saves', () => {
    const published = { ...theme, firstPublishedAt: '2026-10-19T01:00:00.000Z' };
    expect(themeSlugEditable(theme)).toBe(true);
    expect(themeSlugEditable(published)).toBe(false);
    expect(
      toUpdateThemeBody(
        { ...themeFormValues(published), slug: 'other', name: '새 이름' },
        published,
      ),
    ).toEqual({ name: '새 이름' });
  });
});

describe('the refusals in words', () => {
  it('lands a taken, a fixed and a malformed slug on the slug field, each in its words', () => {
    expect(themeFormError(refused('slug', THEME_REFUSALS.slugTaken.message))).toEqual({
      field: 'slug',
      message: copy.errThemeSlugTaken,
    });
    expect(themeFormError(refused('slug', THEME_REFUSALS.slugFixed.message))).toEqual({
      field: 'slug',
      message: copy.adminThemeSlugFixed,
    });
    expect(themeFormError(refused('slug', 'Invalid string'))).toEqual({
      field: 'slug',
      message: copy.errThemeSlug,
    });
  });

  it('says which half of a period is out of order, in the words for that half', () => {
    expect(themeFormError(refused('endDate', THEME_REFUSALS.endBeforeStart.message))).toEqual({
      field: 'endDate',
      message: copy.errThemeEndDate,
    });
    // A start sent alone after the stored end (another admin moved it): the start is filled,
    // so the words are the order's, not a request to enter it.
    expect(themeFormError(refused('startDate', THEME_REFUSALS.startAfterEnd.message))).toEqual({
      field: 'startDate',
      message: copy.errThemeStartDateOrder,
    });
    expect(themeFormError(refused('startDate', 'Invalid ISO date'))).toEqual({
      field: 'startDate',
      message: copy.errThemeStartDate,
    });
    expect(themeFormError(refused('endDate', 'Invalid ISO date'))).toEqual({
      field: 'endDate',
      message: copy.errThemeEndDateRequired,
    });
  });

  it('says the range for a date outside it, on the field the API named', () => {
    for (const field of ['startDate', 'endDate'] as const) {
      expect(themeFormError(refused(field, THEME_DATE_OUT_OF_RANGE))).toEqual({
        field,
        message: copy.errThemeDateRange,
      });
    }
  });

  it('lands the other fields on theirs, and anything else on the toast', () => {
    expect(themeFormError(refused('name', 'Too big'))).toEqual({
      field: 'name',
      message: copy.errThemeName,
    });
    expect(
      themeFormError(refused('markets', THEME_REFUSALS.noPublicMarket.message)),
    ).toBeUndefined();
    expect(themeFormError(refused('slug', 'x', 'NOT_FOUND'))).toBeUndefined();
    expect(themeFormError(new Error('network'))).toBeUndefined();
  });

  it('says a publish needs a market that is neither a draft nor in review (2026-10-19, #174)', () => {
    expect(themeWriteErrorMessage(refused('markets', THEME_REFUSALS.noPublicMarket.message))).toBe(
      copy.adminThemePublishNeedsMarket,
    );
    expect(copy.adminThemePublishNeedsMarket).toContain(copy.marketStatusDraft);
    expect(copy.adminThemePublishNeedsMarket).toContain(copy.marketStatusReview);
    expect(themeWriteErrorMessage(new ApiError(404, { code: 'NOT_FOUND', message: 'x' }))).toBe(
      copy.adminThemeNotFound,
    );
    expect(themeWriteErrorMessage(new Error('x'))).toBe(copy.errUnknown);
  });

  it('says the session changed when the cookie is another account’s (ADR-0092)', () => {
    const another = refused('expectedAccountId', 'session belongs to another account', 'FORBIDDEN');
    expect(themeWriteErrorMessage(another)).toBe(copy.sessionChanged);
    // Not a field the form has: the toast, not a field error.
    expect(themeFormError(another)).toBeUndefined();
  });
});

describe('notices and the picker', () => {
  it('takes a notice of a title and a body within their bounds, trimmed', () => {
    expect(themeNoticeFormSchema.safeParse({ title: '안내', body: '내용' }).success).toBe(true);
    for (const input of [
      { title: ' ', body: '내용' },
      { title: '안내', body: '' },
      { title: '가'.repeat(THEME_NOTICE_TITLE_MAX + 1), body: '내용' },
      { title: '안내', body: '가'.repeat(THEME_NOTICE_BODY_MAX + 1) },
    ]) {
      expect(themeNoticeFormSchema.safeParse(input).success).toBe(false);
    }
    expect(toThemeNoticeBody({ title: ' 안내 ', body: ' 첫 줄\n둘째 줄 ' })).toEqual({
      title: '안내',
      body: '첫 줄\n둘째 줄',
    });
  });

  it('offers to put in a market not in the theme yet, in any case', () => {
    const linked = new Set([ID]);
    expect(themePickState(ID.toUpperCase(), linked)).toBe('linked');
    expect(themePickState('9c858901-8a57-4791-81fe-4c455b099bc9', linked)).toBe('linkable');
  });
});

describe('who did it (#140, ADR-0086)', () => {
  const at = '2026-10-20T03:00:00.000Z';
  const edited = '2026-10-21T05:30:00.000Z';
  const admin = { id: 'admin-1', nickname: '운영자' };
  // An admin closes only once the role is revoked; the theme, its markets and its notices stay,
  // and the API names that account by id with a null nickname.
  const former = { id: 'admin-2', nickname: null };

  it('names the theme’s maker, and a former admin who has closed the account as 탈퇴한 사용자', () => {
    expect(themeActorName(theme.createdBy)).toBe('운영자');
    expect(themeActorName(former)).toBe(copy.postAuthorFormer);
  });

  it('says when a market was put in and by whom, a closed account as 탈퇴한 사용자', () => {
    expect(formatThemeMarketLinked({ linkedAt: at, linkedBy: admin })).toBe(
      `${copy.adminThemeMarketLinkedAt} ${formatKst(at)} · 운영자`,
    );
    expect(formatThemeMarketLinked({ linkedAt: at, linkedBy: former })).toBe(
      `${copy.adminThemeMarketLinkedAt} ${formatKst(at)} · ${copy.postAuthorFormer}`,
    );
  });

  it('says when and by whom a notice was written and its last edit, a closed account as 탈퇴한 사용자', () => {
    expect(formatThemeNoticeByline({ createdAt: at, createdBy: admin, editedAt: null })).toBe(
      `${formatKst(at)} · 운영자`,
    );
    expect(formatThemeNoticeByline({ createdAt: at, createdBy: former, editedAt: edited })).toBe(
      `${formatKst(at)} · ${copy.postAuthorFormer} · ${copy.adminThemeNoticeEditedAt} ${formatKst(edited)}`,
    );
  });
});

describe('대표 주제 (#409, ADR-0230)', () => {
  const OTHER = '3f2504e0-4f89-11d3-9a0c-0305e82c3302';
  const set = {
    themeId: OTHER,
    themeName: '입시',
    setAt: '2026-12-13T01:02:03.000Z',
    setBy: { id: 'admin-2', nickname: null },
  };

  it('says the theme set, when and by whom, or that none is set', () => {
    expect(formatThemeMarketRepresentative({ representative: null })).toBe(
      copy.adminThemeMarketRepresentativeNone,
    );
    expect(formatThemeMarketRepresentative({ representative: set })).toBe(
      `${copy.adminThemeMarketRepresentative}: 입시 · ${formatKst(set.setAt)} · ${themeActorName(set.setBy)}`,
    );
    expect(formatThemeMarketThemeCount({ themeCount: 2 })).toBe('주제 2개에 들어 있음');
  });

  it('offers this theme for a market in two themes or more whose representative is another', () => {
    expect(canSetRepresentative({ themeCount: 1, representative: null }, ID)).toBe(false);
    expect(canSetRepresentative({ themeCount: 2, representative: null }, ID)).toBe(true);
    expect(canSetRepresentative({ themeCount: 3, representative: set }, ID)).toBe(true);
    expect(
      canSetRepresentative(
        { themeCount: 2, representative: { ...set, themeId: ID } },
        ID.toUpperCase(),
      ),
    ).toBe(false);
  });

  it('says a market no longer in the theme in its words, and the rest as every theme write', () => {
    expect(
      representativeWriteErrorMessage(refused('marketId', THEME_REFUSALS.notInTheme.message)),
    ).toBe(copy.adminThemeMarketRepresentativeNotIn);
    expect(
      representativeWriteErrorMessage(
        new ApiError(404, { code: 'NOT_FOUND', message: 'gone', details: [] }),
      ),
    ).toBe(copy.adminThemeNotFound);
  });
});

describe('추천 주제 순서 (#409, ADR-0230)', () => {
  it('says whether the public read shows a theme of the order, and why not', () => {
    const shown = { publishedAt: '2026-12-13T00:00:00.000Z', publicMarketCount: 1 };
    expect(featuredThemeVisibility(shown)).toBe('shown');
    expect(featuredThemeVisibility({ ...shown, publicMarketCount: 0 })).toBe('noMarket');
    expect(featuredThemeVisibility({ publishedAt: null, publicMarketCount: 0 })).toBe(
      'unpublished',
    );
    expect(FEATURED_VISIBILITY_LABEL).toEqual({
      shown: copy.adminThemeFeaturedShown,
      unpublished: copy.adminThemeFeaturedHiddenUnpublished,
      noMarket: copy.adminThemeFeaturedHiddenNoMarket,
    });
  });

  it('moves a theme one place, never off the list', () => {
    const ids = ['a', 'b', 'c'];
    expect(moveFeatured(ids, 1, -1)).toEqual(['b', 'a', 'c']);
    expect(moveFeatured(ids, 1, 1)).toEqual(['a', 'c', 'b']);
    expect(moveFeatured(ids, 0, -1)).toEqual(ids);
    expect(moveFeatured(ids, 2, 1)).toEqual(ids);
    expect(ids).toEqual(['a', 'b', 'c']);
  });

  it('says an order another admin changed in its words, and the rest as every theme write', () => {
    const { field, message } = THEME_REFUSALS.featuredOrderChanged;
    expect(featuredWriteErrorMessage(refused(field, message))).toBe(copy.adminThemeFeaturedChanged);
    expect(featuredWriteErrorMessage(new Error('boom'))).toBe(copy.errUnknown);
  });
});
