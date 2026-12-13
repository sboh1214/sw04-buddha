import * as z from 'zod';
import { adminAccountActorSchema } from './admin-accounts.js';
import { INT4_MAX } from './constants.js';
import { expectedAccountIdSchema } from './expected-account.js';

/**
 * 허용 출처와 관심 키워드 (#434, ADR-0233; N07 §1 '허용된 출처에서 자료 수집', §9 주제·시리즈; M15-Q3,
 * M15-D36): the closed list of sources the collector may read and the keywords it looks for. The
 * admins keep both on `/admin/sources` and `/admin/interest-keywords` — add, edit, turn off and on
 * again; nothing is deleted — each write recorded with the actor, the time and the values before
 * and after (`allowed_source_*` and `interest_keyword_*` in ADMIN_ACTION_TYPES), one admin and no
 * reason, as the categories' writes (ADR-0229 I-2). Members never see either.
 *
 * A source is one host (`domain`, lower-case, `www.` dropped) of an official body, a press outlet
 * or a wire service, read by RSS or by an API at its `feedUrl` (none until an admin writes it;
 * nothing here fetches it), with the category its items belong to (or none), whether it is read at
 * night (M15-D7: official items are kept at night) and how often it is expected to publish
 * something new (M15-D36: the monitor #450 calls a source stale past this). The seed puts the
 * suggested list in turned off (M15-Q3: the owner confirms it before collection is turned on).
 *
 * Nothing collects yet: the collector (#438) and the classifier (#441) read the enabled ones
 * through `readCollectionSources` and `readCollectionKeywords` in @buddha/db — enabled, and with no
 * category or one the generator may use (`readAutoGenerationCategories`, ADR-0229).
 */

/** How a source is known: 공식 기관, 언론 or 통신사 (#434 '공식·언론·통신'). */
export const ALLOWED_SOURCE_KINDS = ['official', 'press', 'wire'] as const;
export type AllowedSourceKind = (typeof ALLOWED_SOURCE_KINDS)[number];

/**
 * How the collector reads it: an RSS (or Atom) feed or an official API (M15-Q3 '공식 보도자료
 * RSS/API와 통신사 1곳 RSS'). No page crawling: a source with neither is not one (ADR-0233 I-3).
 */
export const ALLOWED_SOURCE_METHODS = ['rss', 'api'] as const;
export type AllowedSourceMethod = (typeof ALLOWED_SOURCE_METHODS)[number];

/** `allowed_sources.name` is varchar(60): the body's name, '한국은행'. */
export const ALLOWED_SOURCE_NAME_MAX = 60;
/** A host name is at most 253 characters (`allowed_sources.domain` varchar(253)). */
export const ALLOWED_SOURCE_DOMAIN_MAX = 253;
/** `allowed_sources.feed_url` is varchar(500). */
export const ALLOWED_SOURCE_FEED_URL_MAX = 500;

/**
 * 예상 갱신 간격 (M15-D36), in minutes: at least the collection's 15 minutes (N07 §2.3 '15분
 * 간격'), at most 366 days (a yearly release). The CHECK on `allowed_sources` holds the same.
 */
export const SOURCE_INTERVAL_MIN_MINUTES = 15;
export const SOURCE_INTERVAL_MAX_MINUTES = 366 * 24 * 60;

/** `interest_keywords.keyword` is varchar(40). */
export const INTEREST_KEYWORD_MAX = 40;

/**
 * A host name as stored: lower-case ASCII labels (an IDN in its `xn--` form) joined by dots, two
 * or more, the last a top-level domain — so no IP address and no single-label name — and never
 * beginning `www.`. Mirrored by the CHECK on `allowed_sources.domain` (migration 0098).
 */
export const SOURCE_DOMAIN_PATTERN =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

/**
 * A domain as the admin types it — 'korea.kr', 'www.Korea.kr' or a whole address
 * 'https://www.korea.kr/briefing' — as its host: lower-case (an IDN in `xn--` form, as `URL`
 * gives it), no scheme, port, path or trailing dot, and `www.` dropped, so www.korea.kr and
 * korea.kr are one source (ADR-0233 I-4). Undefined for anything that is not a host name.
 */
export function normalizeSourceDomain(text: string): string | undefined {
  const raw = text.normalize('NFC').trim();
  if (raw === '' || /\s/.test(raw)) return undefined;
  let host: string;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`).hostname;
  } catch {
    return undefined;
  }
  host = host.replace(/\.$/, '').replace(/^www\./, '');
  return host.length <= ALLOWED_SOURCE_DOMAIN_MAX && SOURCE_DOMAIN_PATTERN.test(host)
    ? host
    : undefined;
}

export const sourceDomainSchema = z.string().transform((text, ctx) => {
  const domain = normalizeSourceDomain(text);
  if (domain === undefined) {
    ctx.addIssue({ code: 'custom', message: 'must be a domain name such as korea.kr' });
    return z.NEVER;
  }
  return domain;
});

/** The body's name: NFC, trimmed, inner whitespace one space, 1..60 characters. */
export const allowedSourceNameSchema = z
  .string()
  .transform((name) => name.normalize('NFC').trim().replace(/\s+/g, ' '))
  .pipe(z.string().min(1).max(ALLOWED_SOURCE_NAME_MAX));

/**
 * 수집 주소 — the feed's or the API's address, an absolute http or https URL as written (trimmed),
 * or null for none (a blank one too). Never fetched here: the collector (#436) checks where it
 * leads before it reads it.
 */
export const sourceFeedUrlSchema = z
  .string()
  .nullable()
  .transform((text) => (text ?? '').trim())
  .pipe(
    z
      .string()
      .max(ALLOWED_SOURCE_FEED_URL_MAX)
      .refine((url) => url === '' || isHttpUrl(url), 'must be an http(s) URL'),
  )
  .transform((url) => (url === '' ? null : url));

/** An absolute http or https address with a host and no whitespace, as `URL` reads it. */
function isHttpUrl(text: string): boolean {
  if (!/^https?:\/\/[^\s/?#]+[^\s]*$/i.test(text)) return false;
  try {
    return ['http:', 'https:'].includes(new URL(text).protocol);
  } catch {
    return false;
  }
}

export const sourceIntervalMinutesSchema = z
  .number()
  .int()
  .min(SOURCE_INTERVAL_MIN_MINUTES)
  .max(SOURCE_INTERVAL_MAX_MINUTES);

/** A keyword as stored: NFC, trimmed, inner whitespace one space, 1..40 characters. */
export const interestKeywordSchema = z
  .string()
  .transform((keyword) => keyword.normalize('NFC').trim().replace(/\s+/g, ' '))
  .pipe(z.string().min(1).max(INTEREST_KEYWORD_MAX));

const categoryIdSchema = z.number().int().positive().max(INT4_MAX);

/**
 * Why a source or keyword write is refused, each a VALIDATION_ERROR naming `field`. An unknown
 * category is NOT_FOUND naming `categoryId`; an unknown source or keyword NOT_FOUND.
 */
export const ALLOWED_SOURCE_REFUSALS = {
  /** One source per host (`allowed_sources_domain_unique`), turned-off ones included. */
  domainTaken: { field: 'domain', message: 'already listed' },
  /** One keyword per text, case ignored (`interest_keywords_keyword_key`). */
  keywordTaken: { field: 'keyword', message: 'already listed' },
} as const;

/**
 * 수집 상태 (#434 AC2, ADR-0233 I-7·I-8): whether the collector reads a source or keyword now, and
 * why not — turned off; a source with no 수집 주소 yet (nothing to read); or filed under a category
 * the generator may not use (자동 생성 허용 off, hidden, not pickable for a new market, or sports:
 * `readAutoGenerationCategories`, ADR-0229). The admin lists answer it per row and the readers of
 * @buddha/db (`collectionStateOf`) return only the `collected` ones.
 */
export const COLLECTION_STATES = [
  'collected',
  'disabled',
  'no_feed_url',
  'category_unused',
] as const;
export type CollectionState = (typeof COLLECTION_STATES)[number];

/** The category a source or keyword is filed under, by its current name. */
export const collectionCategorySchema = z
  .object({ id: z.number().int(), nameKo: z.string() })
  .meta({ id: 'CollectionCategory' });
export type CollectionCategory = z.infer<typeof collectionCategorySchema>;

const changeFields = {
  /** 수집 상태: `collected` when the collector and the classifier read it now (COLLECTION_STATES). */
  collection: z.enum(COLLECTION_STATES),
  /** The last add or change, and the admin who made it; none for a row the seed put in. */
  updatedAt: z.iso.datetime(),
  updatedBy: adminAccountActorSchema.nullable(),
};

/** One row of `GET /admin/sources`: turned-off ones too, in the order they were added. */
export const adminAllowedSourceSchema = z
  .object({
    id: z.number().int(),
    name: z.string(),
    kind: z.enum(ALLOWED_SOURCE_KINDS),
    domain: z.string(),
    method: z.enum(ALLOWED_SOURCE_METHODS),
    feedUrl: z.string().nullable(),
    category: collectionCategorySchema.nullable(),
    /** 야간 수집: read outside 08:00–23:00 KST too (M15-D7). */
    nightCollection: z.boolean(),
    /** 예상 갱신 간격 (M15-D36), in minutes. */
    expectedIntervalMinutes: z.number().int(),
    enabled: z.boolean(),
    /** One of the seed's suggested list (M15-Q3) rather than an admin's own. */
    suggested: z.boolean(),
    ...changeFields,
  })
  .meta({ id: 'AdminAllowedSource' });
export type AdminAllowedSource = z.infer<typeof adminAllowedSourceSchema>;

const sourceFields = {
  name: allowedSourceNameSchema,
  kind: z.enum(ALLOWED_SOURCE_KINDS),
  method: z.enum(ALLOWED_SOURCE_METHODS),
  feedUrl: sourceFeedUrlSchema,
  categoryId: categoryIdSchema.nullable(),
  nightCollection: z.boolean(),
  expectedIntervalMinutes: sourceIntervalMinutesSchema,
};

/** `POST /admin/sources`: a new source, turned on (ADR-0233 I-6). Its domain is fixed from here. */
export const createAllowedSourceBodySchema = z
  .object({
    ...sourceFields,
    domain: sourceDomainSchema,
    expectedAccountId: expectedAccountIdSchema,
  })
  .meta({ id: 'CreateAllowedSourceBody' });
export type CreateAllowedSourceBody = z.infer<typeof createAllowedSourceBodySchema>;

/** `PUT /admin/sources/:id`: every field but the domain, as the edit form holds them. */
export const updateAllowedSourceBodySchema = z
  .object({ ...sourceFields, expectedAccountId: expectedAccountIdSchema })
  .meta({ id: 'UpdateAllowedSourceBody' });
export type UpdateAllowedSourceBody = z.infer<typeof updateAllowedSourceBodySchema>;

/**
 * `PUT /admin/sources/:id/enabled` and `PUT /admin/interest-keywords/:id/enabled`: on or off. The
 * value it has already changes and records nothing.
 */
export const setCollectionEnabledBodySchema = z
  .object({ enabled: z.boolean(), expectedAccountId: expectedAccountIdSchema })
  .meta({ id: 'SetCollectionEnabledBody' });
export type SetCollectionEnabledBody = z.infer<typeof setCollectionEnabledBodySchema>;

/** One row of `GET /admin/interest-keywords`: turned-off ones too, in the order they were added. */
export const adminInterestKeywordSchema = z
  .object({
    id: z.number().int(),
    keyword: z.string(),
    category: collectionCategorySchema.nullable(),
    enabled: z.boolean(),
    ...changeFields,
  })
  .meta({ id: 'AdminInterestKeyword' });
export type AdminInterestKeyword = z.infer<typeof adminInterestKeywordSchema>;

/** `POST /admin/interest-keywords`: a new keyword, turned on, with its category or none. */
export const createInterestKeywordBodySchema = z
  .object({
    keyword: interestKeywordSchema,
    categoryId: categoryIdSchema.nullable(),
    expectedAccountId: expectedAccountIdSchema,
  })
  .meta({ id: 'CreateInterestKeywordBody' });
export type CreateInterestKeywordBody = z.infer<typeof createInterestKeywordBodySchema>;

/** `PUT /admin/interest-keywords/:id/category`: its category, or none. The text never changes. */
export const setInterestKeywordCategoryBodySchema = z
  .object({ categoryId: categoryIdSchema.nullable(), expectedAccountId: expectedAccountIdSchema })
  .meta({ id: 'SetInterestKeywordCategoryBody' });
export type SetInterestKeywordCategoryBody = z.infer<typeof setInterestKeywordCategoryBodySchema>;
