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
 * A source is one address the collector reads (`feedUrl`, none until an admin writes it; on the
 * source's host or under it, with no credential in it but the `{key}` slot; nothing here fetches
 * it) on a host (`domain`, lower-case, `www.` dropped) of an official body, a press outlet or a
 * wire service, read as an RSS or Atom feed (no page crawling, ADR-0233 I-3), with the category its
 * items belong to (or none), whether it is read at night (M15-D7: official items are kept at night)
 * and how often it is expected to publish something new (M15-D36: the monitor #450 calls a source
 * stale past this). A host may hold several sources — a site with several feeds — one per address,
 * and at most one with no address yet (ADR-0233 I-4). The seed puts the suggested list in turned
 * off (M15-Q3: the owner confirms it before collection is turned on).
 *
 * M15-Q3 allows official bodies and one wire service (ADR-0233 I-16): a press outlet is listed but
 * never collected (`outside_q3`), and only one wire source — one feed — is on at a time
 * (`allowed_sources_one_wire_on`).
 *
 * The collector (#436, schedule #438) and the classifier (#441) read the enabled ones
 * through `readCollectionSources` and `readCollectionKeywords` in @buddha/db — enabled, within
 * M15-Q3, and with no category or one the generator may use (`readAutoGenerationCategories`,
 * ADR-0229).
 */

/** How a source is known: 공식 기관, 언론 or 통신사 (#434 '공식·언론·통신'). */
export const ALLOWED_SOURCE_KINDS = ['official', 'press', 'wire'] as const;
export type AllowedSourceKind = (typeof ALLOWED_SOURCE_KINDS)[number];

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
 * beginning `www.`. Mirrored by the CHECK on `allowed_sources.domain` (the same expression and
 * `left(domain, 4) <> 'www.'`).
 */
export const SOURCE_DOMAIN_PATTERN =
  /^(?!www\.)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

/**
 * A domain as the admin types it — 'korea.kr', 'www.Korea.kr' or a whole address
 * 'https://www.korea.kr/briefing' — as its host: lower-case (an IDN in `xn--` form, as `URL`
 * gives it), no scheme, port, path or trailing dot, and one leading `www.` dropped, so www.korea.kr
 * and korea.kr are one source (ADR-0233 I-4). Undefined for anything that is not a host name, and
 * for a host that still begins `www.` ('www.www.korea.kr'), which the CHECK refuses.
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
 * Query parameters that carry an API key or a password in the official APIs the suggested list
 * points at — data.go.kr `serviceKey`, KOSIS `apiKey`, OpenDART `crtfc_key`, KOBIS `key`, KOPIS
 * `service`, law.go.kr `OC` — and the usual others, compared in lower case with `_` and `-`
 * dropped. A name ending in one of FEED_URL_CREDENTIAL_SUFFIXES or holding 'passw' is one too. A
 * 수집 주소 never carries one (ADR-0233 I-8): it is shown to every admin and kept in the admin
 * records, which nothing may change; the key's place holds FEED_URL_KEY_SLOT instead.
 */
export const FEED_URL_CREDENTIAL_PARAMS: readonly string[] = [
  'servicekey',
  'apikey',
  'key',
  'crtfckey',
  'authkey',
  'certkey',
  'appkey',
  'appid',
  'oc',
  'service',
  'token',
  'accesstoken',
  'secret',
  'clientsecret',
  'password',
  'passwd',
  'pwd',
];

/**
 * Endings of a parameter name, as FEED_URL_CREDENTIAL_PARAMS compares it, that mark a credential:
 * `access_key`, `secretKey`, `api_token`, `auth_token`, `sessionKey`, `client_secret`. `keyword`,
 * `type` and `page` end otherwise.
 */
export const FEED_URL_CREDENTIAL_SUFFIXES: readonly string[] = ['key', 'token', 'secret'];

/**
 * The key's place in a 수집 주소 (ADR-0233 I-8): a path segment or a credential parameter's whole
 * value written `{key}` — `https://ecos.bok.or.kr/api/StatisticSearch/{key}/json/kr/1/10`,
 * `https://apis.data.go.kr/…?serviceKey={key}&pageNo=1`. The collector (#438) puts the key from
 * its secrets there when it reads; nothing here does.
 */
export const FEED_URL_KEY_SLOT = '{key}';

/** The body's refusal of a 수집 주소 that carries a credential, naming `feedUrl`. */
export const FEED_URL_CREDENTIAL_REFUSAL = 'must carry no credential';

/** Whether a query parameter's name, as written, names a credential. */
export function isFeedCredentialParam(name: string): boolean {
  const word = name.toLowerCase().replace(/[_-]/g, '');
  return (
    FEED_URL_CREDENTIAL_PARAMS.includes(word) ||
    FEED_URL_CREDENTIAL_SUFFIXES.some((suffix) => word.endsWith(suffix)) ||
    word.includes('passw')
  );
}

// Reject temporary credentials instead of stripping them and recording a different resource.
// Session ids also travel as path parameters (e.g. servlet URL rewriting). Inspect the
// decoded separators as well as the decoded field names before the first request or insert.
export function hasAccessParameters(decoded: string): boolean {
  for (const part of decoded.split(/[?&;/#]/)) {
    const equals = part.indexOf('=');
    if (equals < 1) continue;
    const key = part.slice(0, equals).toLowerCase().replace(/[-_.]/g, '');
    if (
      isFeedCredentialParam(key) ||
      /^(?:(?:xamz|xgoog)?(?:signature|credential)|sig|keypairid|googleaccessid|awsaccesskeyid|authorization|auth|(?:j|aspnet|aspnetcore)?session(?:id)?|(?:php)?sessid|sid)$/.test(
        key,
      )
    )
      return true;
  }
  return false;
}

/**
 * Whether an http(s) address carries a credential this can see: a user or password part, or a
 * credential parameter (isFeedCredentialParam) whose value, as written, is anything but
 * FEED_URL_KEY_SLOT. A key written into the path (ECOS, Seoul's open data) is no part this can
 * tell from a word, so the field's hint asks for `{key}` there.
 */
export function feedUrlCarriesCredential(text: string): boolean {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return false;
  }
  if (url.username !== '' || url.password !== '') return true;
  // `search` keeps the value as written (`{key}` stays, `%7Bkey%7D` too); the name is decoded.
  return url.search
    .slice(1)
    .split('&')
    .filter((pair) => pair !== '')
    .some((pair) => {
      const [name = ''] = new URLSearchParams(pair).keys();
      const equals = pair.indexOf('=');
      const value = equals < 0 ? '' : pair.slice(equals + 1);
      return isFeedCredentialParam(name) && value !== FEED_URL_KEY_SLOT;
    });
}

/**
 * 수집 주소 — the feed's address, an absolute http or https URL as written (trimmed)
 * with no credential in it (feedUrlCarriesCredential), or null for none (a blank one too). Never
 * fetched here: the collector (#436) checks where it leads before it reads it. Its host must be
 * the source's domain or under it (`feedUrlOnDomain`) — the API checks that against the domain.
 */
export const sourceFeedUrlSchema = z
  .string()
  .nullable()
  .transform((text) => (text ?? '').trim())
  .pipe(
    z
      .string()
      .max(ALLOWED_SOURCE_FEED_URL_MAX)
      .refine((url) => url === '' || isHttpUrl(url), 'must be an http(s) URL')
      .refine((url) => url === '' || !feedUrlCarriesCredential(url), FEED_URL_CREDENTIAL_REFUSAL),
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

/**
 * Whether a 수집 주소 reads the source's own host (ADR-0233 I-8, M15-Q3 '닫힌 목록'): its host,
 * as normalizeSourceDomain leaves it, is `domain` or a host under it — 'https://www.korea.kr/rss'
 * and 'https://news.korea.kr/rss' for korea.kr, never 'https://other.example/rss'. A feed on
 * another host is a source of that host: a host holds as many sources as it has addresses (I-4).
 */
export function feedUrlOnDomain(feedUrl: string, domain: string): boolean {
  const host = normalizeSourceDomain(feedUrl);
  return host !== undefined && (host === domain || host.endsWith(`.${domain}`));
}

/**
 * Whether a stored 수집 주소 is one the API would store for a source of `domain`: as
 * sourceFeedUrlSchema leaves it (trimmed, http(s), 500 characters at most, no credential) and on
 * that host (feedUrlOnDomain). The readers of @buddha/db hold every row to it whatever wrote the
 * row (`bad_feed_url`), so a row written around the API is never read.
 */
export function feedUrlAllowed(feedUrl: string, domain: string): boolean {
  const parsed = sourceFeedUrlSchema.safeParse(feedUrl);
  return parsed.success && parsed.data === feedUrl && feedUrlOnDomain(feedUrl, domain);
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
  /**
   * A new source with no 수집 주소 on a host that has one with none already
   * (`allowed_sources_domain_no_feed_key`), turned-off and suggested ones included (I-4).
   */
  domainTaken: { field: 'domain', message: 'already listed with no address' },
  /** One source per 수집 주소 (`allowed_sources_feed_url_key`), turned-off ones included (I-4). */
  feedUrlTaken: { field: 'feedUrl', message: 'already listed' },
  /** An edit emptying the 수집 주소 while another source of the host has none (I-4). */
  feedUrlNeeded: { field: 'feedUrl', message: 'another source of this domain has none' },
  /** One keyword per text, case ignored (`interest_keywords_keyword_key`). */
  keywordTaken: { field: 'keyword', message: 'already listed' },
  /** A 수집 주소 on a host that is not the source's domain or under it (feedUrlOnDomain). */
  feedUrlOffDomain: { field: 'feedUrl', message: 'must be on the source domain' },
  /**
   * M15-Q3 '통신사 1곳': a wire service added, turned on or made one while another wire service is
   * on (`allowed_sources_one_wire_on`, ADR-0233 I-16).
   */
  wireTaken: { field: 'kind', message: 'another wire service is on' },
} as const;

/**
 * M15-Q3 '공식 기관+통신사 1곳' (ADR-0233 I-16): whether a source of this kind may be collected. A
 * press outlet (the option '주요 언론 RSS 추가' the owner did not pick) waits for the owner: listed
 * and recorded, never collected (`outside_q3`).
 */
export function withinQ3(kind: AllowedSourceKind): boolean {
  return kind !== 'press';
}

/**
 * 수집 상태 (#434 AC2, ADR-0233 I-7·I-8·I-16): whether the collector reads a source or keyword now,
 * and why not — turned off; a source outside M15-Q3 (a press outlet: `withinQ3`); a source with
 * no 수집 주소 yet (nothing to read); a source whose 수집 주소 the
 * API would not store (`feedUrlAllowed` — off its host or carrying a credential: only a row written
 * around the API has one); or filed under a category the generator may not use (자동 생성 허용 off,
 * hidden, under a hidden parent, with a shown sub-category, or sports:
 * `readAutoGenerationCategories`, ADR-0229). The admin lists answer it per row and the readers of
 * @buddha/db (`collectionStateOf`) return only the `collected` ones.
 */
export const COLLECTION_STATES = [
  'collected',
  'disabled',
  'outside_q3',
  'no_feed_url',
  'bad_feed_url',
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

/** Why a collection read nothing. Neither the response nor an error's own text is kept. */
export const COLLECTION_FAILURES = [
  'unsafe_url',
  'unavailable',
  'timeout',
  'too_large',
  'invalid_content',
  'missing_key',
  'persistence_error',
] as const;
export type CollectionFailure = (typeof COLLECTION_FAILURES)[number];

/** `disabled`: the source was off, out of scope or without its key by the time it was read. */
export const COLLECTION_RUN_STATUSES = ['succeeded', 'failed', 'disabled'] as const;

/** The last time the collector read a source. */
export const sourceRunSchema = z
  .object({
    at: z.iso.datetime(),
    status: z.enum(COLLECTION_RUN_STATUSES),
    failure: z.enum(COLLECTION_FAILURES).nullable(),
    /** The entries that were usable, those collected before included. */
    itemCount: z.number().int(),
    /** The unusable entries. Those beyond the newest ones a reading takes are not counted. */
    skippedCount: z.number().int(),
  })
  .meta({ id: 'SourceRun' });
export type SourceRun = z.infer<typeof sourceRunSchema>;

/** One row of `GET /admin/sources`: turned-off ones too, in the order they were added. */
export const adminAllowedSourceSchema = z
  .object({
    id: z.number().int(),
    name: z.string(),
    kind: z.enum(ALLOWED_SOURCE_KINDS),
    domain: z.string(),
    feedUrl: z.string().nullable(),
    category: collectionCategorySchema.nullable(),
    /** 야간 수집: read outside 08:00–23:00 KST too (M15-D7). */
    nightCollection: z.boolean(),
    /** 예상 갱신 간격 (M15-D36), in minutes. */
    expectedIntervalMinutes: z.number().int(),
    enabled: z.boolean(),
    /** One of the seed's suggested list (M15-Q3) rather than an admin's own. */
    suggested: z.boolean(),
    /** Null while the collector has never read it. */
    lastRun: sourceRunSchema.nullable(),
    ...changeFields,
  })
  .meta({ id: 'AdminAllowedSource' });
export type AdminAllowedSource = z.infer<typeof adminAllowedSourceSchema>;

const sourceFields = {
  name: allowedSourceNameSchema,
  kind: z.enum(ALLOWED_SOURCE_KINDS),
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
