import {
  ALLOWED_SOURCE_REFUSALS,
  COLLECTION_STATES,
  FEED_URL_CREDENTIAL_REFUSAL,
} from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import {
  COLLECTION_STATE_LABEL,
  EMPTY_SOURCE_FORM,
  changedSourceFields,
  collectionCategoryOptions,
  collectionFormError,
  collectionWriteErrorMessage,
  formatSourceInterval,
  intervalMinutes,
  intervalParts,
  sourceFormSchema,
  sourceFormValues,
  toCreateSourceFields,
} from './admin-collection';
import { type AdminAllowedSource, type AdminCategory, ApiError, type ErrorEnvelope } from './api';

const refused = (
  field: string,
  message: string,
  code: ErrorEnvelope['error']['code'] = 'VALIDATION_ERROR',
  status = 400,
) => new ApiError(status, { code, message: 'refused', details: [{ path: [field], message }] });

const SOURCE: AdminAllowedSource = {
  id: 1,
  name: '한국은행',
  kind: 'official',
  domain: 'bok.or.kr',
  method: 'rss',
  feedUrl: null,
  category: { id: 4, nameKo: '경제·기업' },
  nightCollection: true,
  expectedIntervalMinutes: 3 * 24 * 60,
  enabled: false,
  suggested: true,
  collection: 'disabled',
  updatedAt: '2026-12-14T00:00:00.000Z',
  updatedBy: null,
};

describe('예상 갱신 간격 (M15-D36)', () => {
  it('shows minutes in the largest whole unit (AC4)', () => {
    expect(intervalParts(4320)).toEqual({ amount: 3, unit: 'days' });
    expect(intervalParts(180)).toEqual({ amount: 3, unit: 'hours' });
    expect(intervalParts(90)).toEqual({ amount: 90, unit: 'minutes' });
    expect(formatSourceInterval(4320)).toBe('3일마다');
    expect(formatSourceInterval(60)).toBe('1시간마다');
    expect(formatSourceInterval(15)).toBe('15분마다');
    expect(formatSourceInterval(366 * 24 * 60)).toBe('366일마다');
  });

  it('reads a whole number of a unit within 15 minutes and 366 days', () => {
    expect(intervalMinutes({ intervalAmount: '3', intervalUnit: 'days' })).toBe(4320);
    expect(intervalMinutes({ intervalAmount: ' 15 ', intervalUnit: 'minutes' })).toBe(15);
    for (const [amount, unit] of [
      ['14', 'minutes'],
      ['367', 'days'],
      ['1.5', 'hours'],
      ['0', 'hours'],
      ['', 'days'],
    ] as const) {
      expect(intervalMinutes({ intervalAmount: amount, intervalUnit: unit }), amount).toBe(
        undefined,
      );
    }
  });
});

describe('the source form', () => {
  const valid = {
    ...EMPTY_SOURCE_FORM,
    name: ' 연합뉴스 ',
    kind: 'wire' as const,
    domain: 'https://www.yna.co.kr/',
    feedUrl: '',
    intervalAmount: '1',
    intervalUnit: 'hours' as const,
  };

  it('checks a new source as the API will, the domain as its host', () => {
    expect(sourceFormSchema(null).safeParse(valid).success).toBe(true);
    expect(toCreateSourceFields(valid)).toEqual({
      name: '연합뉴스',
      kind: 'wire',
      domain: 'yna.co.kr',
      method: 'rss',
      feedUrl: null,
      categoryId: null,
      nightCollection: false,
      expectedIntervalMinutes: 60,
    });
    const errors = (values: object, fixedDomain: string | null = null) =>
      sourceFormSchema(fixedDomain)
        .safeParse({ ...valid, ...values })
        .error?.issues.map((issue) => [issue.path.join('.'), issue.message]);
    expect(errors({ domain: 'localhost' })).toEqual([['domain', copy.adminSourceErrDomain]]);
    expect(errors({ feedUrl: 'ftp://yna.co.kr' })).toEqual([
      ['feedUrl', copy.adminSourceErrFeedUrl],
    ]);
    // The address on the domain or a host under it, with no key in it (ADR-0233 I-8).
    expect(errors({ feedUrl: 'https://www.yna.co.kr/rss/news.xml' })).toBeUndefined();
    expect(errors({ feedUrl: 'https://other.example/rss' })).toEqual([
      ['feedUrl', copy.adminSourceErrFeedUrlDomain],
    ]);
    expect(errors({ feedUrl: 'https://yna.co.kr/api?serviceKey=x' })).toEqual([
      ['feedUrl', copy.adminSourceErrFeedUrlCredential],
    ]);
    expect(errors({ feedUrl: 'https://yna.co.kr/api?access_key=x' })).toEqual([
      ['feedUrl', copy.adminSourceErrFeedUrlCredential],
    ]);
    // The key's place written {key}: in the path or as a key parameter's value.
    expect(errors({ feedUrl: 'https://yna.co.kr/api?serviceKey={key}&keyword=a' })).toBe(undefined);
    expect(errors({ feedUrl: 'https://yna.co.kr/api/{key}/json' })).toBeUndefined();
    // An edit holds the address to the source's fixed domain, whatever the domain field holds.
    expect(errors({ domain: '', feedUrl: 'https://news.bok.or.kr/rss' }, 'bok.or.kr')).toBe(
      undefined,
    );
    expect(errors({ domain: '', feedUrl: 'https://www.yna.co.kr/rss' }, 'bok.or.kr')).toEqual([
      ['feedUrl', copy.adminSourceErrFeedUrlDomain],
    ]);
    expect(errors({ intervalAmount: '10', intervalUnit: 'minutes' })).toEqual([
      ['intervalAmount', copy.adminSourceErrInterval],
    ]);
    expect(errors({ name: ' ' })).toEqual([['name', copy.adminSourceErrName]]);
    // An edit carries no domain: whatever the field holds is not checked.
    expect(sourceFormSchema('yna.co.kr').safeParse({ ...valid, domain: '' }).success).toBe(true);
  });

  it('opens an edit as the source stands and sends nothing for the same values', () => {
    const values = sourceFormValues(SOURCE);
    expect(values).toMatchObject({
      categoryId: '4',
      intervalAmount: '3',
      intervalUnit: 'days',
      feedUrl: '',
    });
    expect(changedSourceFields(values, SOURCE)).toBeUndefined();
    expect(
      changedSourceFields(
        { ...values, feedUrl: 'https://www.bok.or.kr/rss', categoryId: '' },
        SOURCE,
      ),
    ).toMatchObject({ feedUrl: 'https://www.bok.or.kr/rss', categoryId: null });
  });

  it('offers every category, a sub-category under its parent and a hidden one marked', () => {
    const category = (id: number, nameKo: string, extra: Partial<AdminCategory> = {}) =>
      ({ id, nameKo, parentId: null, isActive: true, ...extra }) as AdminCategory;
    expect(
      collectionCategoryOptions([
        category(1, '경제'),
        category(2, '주식', { parentId: 1 }),
        category(3, '스포츠', { isActive: false }),
      ]),
    ).toEqual([
      { value: '1', label: '경제' },
      { value: '2', label: '경제 › 주식' },
      { value: '3', label: `스포츠 (${copy.adminCategoryHiddenTag})` },
    ]);
  });
});

describe('수집 상태 (ADR-0233 I-15·I-16)', () => {
  it('has words for every state, none of them a claim about the category flag alone', () => {
    expect(Object.keys(COLLECTION_STATE_LABEL).sort()).toEqual([...COLLECTION_STATES].sort());
    expect(COLLECTION_STATE_LABEL.outside_q3).toBe(copy.adminCollectionOutsideQ3);
    // category_unused also covers a hidden category, one with a shown sub-category and sports.
    expect(COLLECTION_STATE_LABEL.category_unused).not.toContain('꺼짐');
  });
});

describe('refusals', () => {
  it('puts a taken domain, address or keyword on its field and the rest in the toast', () => {
    expect(
      collectionFormError(refused('domain', ALLOWED_SOURCE_REFUSALS.domainTaken.message)),
    ).toEqual({ field: 'domain', message: copy.adminSourceErrDomainTaken });
    expect(
      collectionFormError(refused('keyword', ALLOWED_SOURCE_REFUSALS.keywordTaken.message)),
    ).toEqual({ field: 'keyword', message: copy.adminKeywordErrTaken });
    expect(collectionFormError(refused('domain', 'must be a domain'))).toEqual({
      field: 'domain',
      message: copy.adminSourceErrDomain,
    });
    expect(
      collectionFormError(refused('feedUrl', ALLOWED_SOURCE_REFUSALS.feedUrlOffDomain.message)),
    ).toEqual({ field: 'feedUrl', message: copy.adminSourceErrFeedUrlDomain });
    expect(collectionFormError(refused('feedUrl', FEED_URL_CREDENTIAL_REFUSAL))).toEqual({
      field: 'feedUrl',
      message: copy.adminSourceErrFeedUrlCredential,
    });
    // One source per address, and per host one with none (ADR-0233 I-4).
    expect(
      collectionFormError(refused('feedUrl', ALLOWED_SOURCE_REFUSALS.feedUrlTaken.message)),
    ).toEqual({ field: 'feedUrl', message: copy.adminSourceErrFeedUrlTaken });
    expect(
      collectionFormError(refused('feedUrl', ALLOWED_SOURCE_REFUSALS.feedUrlNeeded.message)),
    ).toEqual({ field: 'feedUrl', message: copy.adminSourceErrFeedUrlNeeded });
    expect(collectionFormError(refused('feedUrl', 'must be an http(s) URL'))).toEqual({
      field: 'feedUrl',
      message: copy.adminSourceErrFeedUrl,
    });
    expect(collectionFormError(refused('keyword', 'Too long'))).toEqual({
      field: 'keyword',
      message: copy.adminKeywordErr,
    });
    // M15-Q3 '통신사 1곳': on the kind field of a form, in the toast of 켜기.
    const wire = refused('kind', ALLOWED_SOURCE_REFUSALS.wireTaken.message);
    expect(collectionFormError(wire)).toEqual({
      field: 'kind',
      message: copy.adminSourceErrWireTaken,
    });
    expect(collectionWriteErrorMessage(wire)).toBe(copy.adminSourceErrWireTaken);
    expect(
      collectionWriteErrorMessage(
        refused('expectedAccountId', 'another account', 'FORBIDDEN', 403),
      ),
    ).toBe(copy.sessionChanged);
    expect(collectionWriteErrorMessage(refused('categoryId', 'not found', 'NOT_FOUND', 404))).toBe(
      copy.adminCollectionNotFound,
    );
    expect(collectionWriteErrorMessage(new Error('offline'))).toBe(copy.errUnknown);
  });
});
