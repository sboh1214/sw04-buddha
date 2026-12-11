import * as z from 'zod';
import {
  MARKET_BACKGROUND_LINK_MAX,
  MARKET_BACKGROUND_LINKS_MAX,
  MARKET_FALLBACK_SOURCES_MAX,
  MARKET_LONG_DELAY_DAYS_MAX,
  MARKET_LONG_DELAY_DAYS_MIN,
  MARKET_SOURCE_MAX,
  MARKET_SOURCE_URL_MAX,
} from './constants.js';

/**
 * 규칙 항목 (#23, ADR-0097): what a market's rules say, one item per key (ADR-0093 decision 2 #172
 * items 7–10). A key names its item everywhere — the create and update body field, the `Market`
 * field, the open-items check (`OPEN_ITEMS`), the `rules_edited` event's item list and #80's rule
 * versions — and the list is in the admin form's order:
 *
 * - `description` 배경: the column keeps its name and stays nullable for older rows (ADR-0097).
 * - `backgroundLinks` 배경 근거 링크 (#401, ADR-0222; N07 §4.1 '배경 | 확인된 사실 위주 2~4문장,
 *   근거 링크 포함'): the http(s) addresses the background rests on, in the order entered
 *   (`backgroundLinkSchema`). Part of 배경, so a rule item as 배경 is — a rule version and a 내용
 *   버전 item, locked in the review, changed after the open by a supplement that notifies no one
 *   (52-10, SILENT_SUPPLEMENT_ITEMS) — and shown under 배경 on the public detail.
 * - `yesExplanation` YES 쉬운 설명 and `noExplanation` NO 쉬운 설명 (#400, ADR-0221; N07 §4.1
 *   '선택지 | YES/NO와 각각의 쉬운 설명'): what each answer means in plain words. The conditions
 *   below decide the judgement; these restate them for a reader.
 * - `yesCondition` YES 조건 and `noCondition` NO 조건.
 * - `eventDeadline` 사건 기한 (#172 item 8): the instant the event must happen by. None by then is
 *   NO; a source that only publishes late is a judgement delay (#173 item 11), never a NO.
 * - `primarySource` 1차 출처, `fallbackSources` 대체 출처 (0..3, in priority order; none reads
 *   '없음') and `fallbackCondition` 전환 조건, when the judgement moves from the primary to a
 *   fallback (#172 item 9). A market stores its sources as `market_sources` priorities 0..3.
 * - `judgementAsOf` 판정 기준 시점 (#400, ADR-0221; N07 §4.1 '어느 시점의 사실·수치를 사용할지'):
 *   which moment's fact or figure the judgement reads — a text, e.g. '한국은행 보도자료 게시 시점
 *   기준'. Not 사건 기한, the instant the event must happen by.
 * - `longDelayDays` 장기 지연 기한 (whole days after the scheduled judgement) and `delayHandling`
 *   취소·연기·자료 미발표 처리 (M15-D13 widened ADR-0097's 지연·취소·무효 처리 to it) — what an
 *   event cancelled or postponed and data never published mean, what happens at that deadline and
 *   the VOID switch criteria (#172 item 10, N03 §4). '취소' is the event's, never the market's
 *   CANCELLED status. 조기 결과 공개 is no item: one fixed sentence for every market (M15-D13 — the
 *   pause, the early close and the judgement by these rules, ADR-0102), shown by the screens.
 *
 * VOID's 50/50 payout is no item: one rule for every market (#173 item 9, ADR-0093 result 1), shown
 * from `CONTRACT_TERMS`. The title and #22's time items (`TIME_ITEMS`, market-times.ts)
 * join these items in #80's versions (#172 item 7, `RULE_VERSION_ITEMS`) but are not rule items;
 * of the times, the announcement and the judgement time zone join them in the `rules_edited` event
 * too (`RULES_EDITED_ITEMS`, market-edits.ts).
 */
export const RULE_ITEMS = [
  'description',
  'backgroundLinks',
  'yesExplanation',
  'noExplanation',
  'yesCondition',
  'noCondition',
  'eventDeadline',
  'primarySource',
  'fallbackSources',
  'fallbackCondition',
  'judgementAsOf',
  'longDelayDays',
  'delayHandling',
] as const;
export type RuleItem = (typeof RULE_ITEMS)[number];
export const ruleItemSchema = z.enum(RULE_ITEMS);

/**
 * The rule items N07 §4.1 added: the two 쉬운 설명 and 판정 기준 시점 (#400, ADR-0221), and the 배경
 * 근거 링크 (#401, ADR-0222). Two things set them apart from the others, each because markets and
 * records existed before them:
 *
 * - M15-D40 (the seed data's exception of §4.1): a market held to the open items as they stood
 *   before them (`markets.legacy_open_items` — every market migration 0090 found, and every seed
 *   draft) may leave them blank; the open-items check names them only on a draft made by the new
 *   paths — the admin's form (a proposal's 채택 included), and later the generator and the series
 *   (`missingRuleItems`' `legacyOpenItems`).
 * - A rule version recorded before them (`market_rule_versions.content`) and an admin record's
 *   market snapshot written before them hold no key for them, which reads as blank: so they are
 *   optional in `marketRuleItemsSchema`, and the content CHECK of migration 0053 still holds only
 *   the keys every version has.
 */
export const ADDED_RULE_ITEMS = [
  'backgroundLinks',
  'yesExplanation',
  'noExplanation',
  'judgementAsOf',
] as const satisfies readonly RuleItem[];
export type AddedRuleItem = (typeof ADDED_RULE_ITEMS)[number];

/**
 * A source's address: http or https (ADR-0093 decision 3 '#23 출처 주소'). Exported for the one
 * other address held to the same rule: a market news item's 원문 링크 (#82, owner answer 82-5,
 * ADR-0184 — `marketNewsSourceUrlSchema`, market-news.ts).
 */
export const marketSourceUrlSchema = z.url({ protocol: /^https?$/ });

/**
 * One source of a market's rules (#23): a name and an http(s) address (ADR-0093 decision 3 '#23
 * 출처 주소'), each trimmed and at most 500 characters, stored as entered — the link review
 * normalises the address (`officialSourceLinks`). A draft may hold one half-filled: a blank name or
 * address is a missing item of the open-items check (`isCompleteSource`), not a refusal. Both
 * blank is refused ('empty source'), as `market_sources` refuses it: such a source says nothing.
 */
export const marketSourceSchema = z
  .object({
    name: z.string().trim().max(MARKET_SOURCE_MAX),
    /** '' while not filled in; otherwise an http(s) address. */
    url: z
      .string()
      .trim()
      .max(MARKET_SOURCE_URL_MAX)
      .refine((url) => url === '' || marketSourceUrlSchema.safeParse(url).success, 'Invalid URL'),
  })
  .refine((source) => source.name !== '' || source.url !== '', 'empty source')
  .meta({ id: 'MarketSource' });
export type MarketSource = z.infer<typeof marketSourceSchema>;

/**
 * A character no 배경 근거 링크 may hold: any Unicode space (`White_Space` — U+0020, U+3000 a Korean
 * IME types, U+2028…), control (`Cc` — C0, DEL and C1), format character (`Cf` — the invisible
 * and bidi ones a shown address could hide behind) or lone surrogate (`Cs`, which jsonb refuses).
 * A superset of what `markets_background_links_check`'s `[:space:]` and `[:cntrl:]` match under
 * any database locale — C (ASCII alone), or production's en_US.utf8, where they also take C1,
 * U+2000–U+200A, U+2028/2029, U+205F and U+3000 — so the API refuses (VALIDATION_ERROR) every
 * link the CHECK would (23514, a 500).
 */
const LINK_FORBIDDEN_CHARACTER = /[\p{White_Space}\p{Cc}\p{Cf}\p{Cs}]/u;

/**
 * The scheme and authority a 배경 근거 링크 starts with: http or https, `//`, then a host that holds
 * no `@` (no user name or password) and no `\` (which a browser reads as `/`).
 */
const BACKGROUND_LINK_START = /^https?:\/\/[^/?#@\\]+(?:[/?#]|$)/i;

/**
 * Whether `url` may be a 배경 근거 링크 (#401, ADR-0222): the public detail renders it as a link a
 * visitor opens (`rel="noopener noreferrer nofollow"`, a new tab), and nothing on the server ever
 * fetches it. So only an absolute http or https address with a host — never `javascript:`,
 * `data:` or a relative one — with no credentials, no space, control or format character
 * (LINK_FORBIDDEN_CHARACTER), and at most MARKET_BACKGROUND_LINK_MAX characters.
 * `markets.background_links`' CHECK holds the scheme, the credentials and the spaces and controls
 * too, and refuses no link this takes.
 */
export function isBackgroundLink(url: string): boolean {
  if (url.length === 0 || url.length > MARKET_BACKGROUND_LINK_MAX) return false;
  if (LINK_FORBIDDEN_CHARACTER.test(url) || !BACKGROUND_LINK_START.test(url)) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
    parsed.hostname !== '' &&
    parsed.username === '' &&
    parsed.password === ''
  );
}

/** One 배경 근거 링크 as a body sends it: trimmed, then `isBackgroundLink`. */
export const backgroundLinkSchema = z
  .string()
  .trim()
  .max(MARKET_BACKGROUND_LINK_MAX)
  .refine(isBackgroundLink, 'Invalid URL');

/** The detail of a 배경 근거 링크 given twice, on its later index. */
export const BACKGROUND_LINK_DUPLICATE = 'duplicate';

/**
 * 배경 근거 링크 as a create, an edit or a supplement sends them (#401): the whole ordered list —
 * an edit with it replaces them, `[]` removes them all (a draft may hold none; the open-items
 * check names it) — at most MARKET_BACKGROUND_LINKS_MAX, a link given twice refused on its later
 * index (BACKGROUND_LINK_DUPLICATE).
 */
export const backgroundLinksSchema = z
  .array(backgroundLinkSchema)
  .max(MARKET_BACKGROUND_LINKS_MAX)
  .superRefine((links, ctx) => {
    links.forEach((link, index) => {
      if (links.indexOf(link) !== index) {
        ctx.addIssue({ code: 'custom', path: [index], message: BACKGROUND_LINK_DUPLICATE });
      }
    });
  });

/**
 * The earliest instant the API stores and reads back unchanged (#23, ADR-0097) — storage's bound,
 * no product rule. `z.iso.datetime()` takes year 0000, which Postgres refuses (22008, a 500 at the
 * write), and drizzle reads a timestamptz back with `new Date(text)`, whose non-ISO parse takes a
 * year below 100 as 19xx or 20xx ('0050-01-01 00:00:00+00' comes back as 1950). There is no upper
 * bound to add: the four-digit year ends at 9999, and `new Date()` drops fractional digits past
 * the millisecond, so the latest instant is 9999-12-31T23:59:59.999Z, stored and read back as is.
 */
export const STORABLE_INSTANT_MIN = '0100-01-01T00:00:00.000Z';
/** The refusal of an instant before STORABLE_INSTANT_MIN, on the field that sent it. */
export const STORABLE_INSTANT_TOO_EARLY = `must be ${STORABLE_INSTANT_MIN} or later`;

const isIsoInstant = (value: string) => z.iso.datetime().safeParse(value).success;

/**
 * An ISO instant in UTC (`z.iso.datetime()`) from STORABLE_INSTANT_MIN on: 사건 기한 and #22's
 * market times (market-times.ts, the close included) as the body sends them and as `Market`
 * carries them. The bound is checked on an ISO instant only, so a malformed value is the format's
 * one issue, never a second one (zod runs the refinement after the format check failed too).
 */
export const storableInstantSchema = z.iso
  .datetime()
  .refine(
    (value) => !isIsoInstant(value) || Date.parse(value) >= Date.parse(STORABLE_INSTANT_MIN),
    STORABLE_INSTANT_TOO_EARLY,
  );

/** 장기 지연 기한 in whole days, N × 24 hours after the scheduled judgement (ADR-0097). */
export const marketLongDelayDaysSchema = z
  .number()
  .int()
  .min(MARKET_LONG_DELAY_DAYS_MIN)
  .max(MARKET_LONG_DELAY_DAYS_MAX);

/**
 * The rule items as a market carries them (`Market`, `AdminMarket`), in RULE_ITEMS order. A blank
 * text, a null and an empty list are items not filled in: a draft may save any of them, and the
 * open-items check names them (`missingRuleItems`). A market opened before #23 has them all blank.
 * ADDED_RULE_ITEMS are optional (#400, #401): the API sends them for every market ('' or [] when
 * not filled in), but a rule version recorded before them has none, and a client may meet an older
 * answer.
 */
export const marketRuleItemsSchema = z.object({
  /** 배경. Null on a row that never had one. */
  description: z.string().nullable(),
  /**
   * 배경 근거 링크 (#401), in order. Empty or absent: none, and the detail shows 배경 without
   * links. Read as stored: `backgroundLinksSchema` checks what a body sends.
   */
  backgroundLinks: z.array(z.string()).optional(),
  /** YES 쉬운 설명 (#400). Blank or absent: none, and the screens hide it. */
  yesExplanation: z.string().optional(),
  /** NO 쉬운 설명 (#400). Blank or absent: none, and the screens hide it. */
  noExplanation: z.string().optional(),
  yesCondition: z.string(),
  noCondition: z.string(),
  eventDeadline: storableInstantSchema.nullable(),
  /** Priority 0 of `market_sources`. */
  primarySource: marketSourceSchema.nullable(),
  /** Priorities 1..3 in order; empty is '없음'. */
  fallbackSources: z.array(marketSourceSchema).max(MARKET_FALLBACK_SOURCES_MAX),
  /** Blank, and not asked for, while there is no fallback. */
  fallbackCondition: z.string(),
  /** 판정 기준 시점 (#400). Blank or absent: none, and the full rules hide its row. */
  judgementAsOf: z.string().optional(),
  longDelayDays: marketLongDelayDaysSchema.nullable(),
  delayHandling: z.string(),
});
export type MarketRuleItems = z.infer<typeof marketRuleItemsSchema>;

/**
 * Whether a source is filled in: a name and an address, neither blank (ADR-0093 decision 3 '#23 출처
 * 주소': «비면 개설 항목을 채우지 못한 것이다»).
 */
export function isCompleteSource(source: MarketSource): boolean {
  return source.name.trim() !== '' && source.url.trim() !== '';
}

function isBlank(text: string | null | undefined): boolean {
  return text === null || text === undefined || text.trim() === '';
}

/** When each rule item counts as missing (#23). */
const MISSING: { readonly [K in RuleItem]: (items: MarketRuleItems) => boolean } = {
  description: (items) => isBlank(items.description),
  backgroundLinks: (items) => (items.backgroundLinks ?? []).length === 0,
  yesExplanation: (items) => isBlank(items.yesExplanation),
  noExplanation: (items) => isBlank(items.noExplanation),
  yesCondition: (items) => isBlank(items.yesCondition),
  noCondition: (items) => isBlank(items.noCondition),
  eventDeadline: (items) => items.eventDeadline === null,
  primarySource: (items) => items.primarySource === null || !isCompleteSource(items.primarySource),
  // No fallback is fine ('없음'); a listed one must be complete.
  fallbackSources: (items) => !items.fallbackSources.every(isCompleteSource),
  // Asked for only while there is a fallback to switch to.
  fallbackCondition: (items) =>
    items.fallbackSources.length > 0 && isBlank(items.fallbackCondition),
  judgementAsOf: (items) => isBlank(items.judgementAsOf),
  longDelayDays: (items) => items.longDelayDays === null,
  delayHandling: (items) => isBlank(items.delayHandling),
};

/**
 * The rule items `items` misses, in RULE_ITEMS order — the open-items check's share (#23): a blank
 * or null text, no 배경 근거 링크 (#401), no event deadline, no primary source or one with a blank
 * name or address, a listed fallback with either blank, no switch condition while there is a
 * fallback, and no long-delay deadline. An empty fallback list is no missing item. With
 * `legacyOpenItems` (a market held to the open items as they stood before N07 §4.1's additions:
 * `markets.legacy_open_items`, M15-D40) a blank ADDED_RULE_ITEMS item is none either. A
 * supplement's RULES_REQUIRED compares two of these without it: an added item an open market had
 * may not be emptied, and one it never had blocks nothing, as any item missing before.
 */
export function missingRuleItems(items: MarketRuleItems, legacyOpenItems = false): RuleItem[] {
  return RULE_ITEMS.filter(
    (item) =>
      MISSING[item](items) &&
      !(legacyOpenItems && (ADDED_RULE_ITEMS as readonly RuleItem[]).includes(item)),
  );
}

function sameText(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a ?? '').trim() === (b ?? '').trim();
}

function sameSource(a: MarketSource | null, b: MarketSource | null): boolean {
  if (a === null || b === null) return a === b;
  return a.name === b.name && a.url === b.url;
}

/** When two values of each rule item say the same. */
const SAME: {
  readonly [K in RuleItem]: (a: MarketRuleItems[K], b: MarketRuleItems[K]) => boolean;
} = {
  description: sameText,
  // In order, as entered: the detail lists them so.
  backgroundLinks: (a, b) => JSON.stringify(a ?? []) === JSON.stringify(b ?? []),
  yesExplanation: sameText,
  noExplanation: sameText,
  yesCondition: sameText,
  noCondition: sameText,
  // Instants, not strings: '…00Z' and '…00.000Z' are the same moment.
  eventDeadline: (a, b) => (a === null || b === null ? a === b : Date.parse(a) === Date.parse(b)),
  primarySource: sameSource,
  fallbackSources: (a, b) =>
    a.length === b.length && a.every((source, index) => sameSource(source, b[index] ?? null)),
  fallbackCondition: sameText,
  judgementAsOf: sameText,
  longDelayDays: (a, b) => a === b,
  delayHandling: sameText,
};

function sameItem<K extends RuleItem>(item: K, before: MarketRuleItems, after: MarketRuleItems) {
  return SAME[item](before[item], after[item]);
}

/**
 * The rule items whose value an edit changed, in RULE_ITEMS order (#23): a text by its trimmed
 * value, null, absent (an ADDED_RULE_ITEMS item of an older version) and blank alike; the event
 * deadline by its instant; the sources by name and address, in order, so a reordered fallback list
 * is a change; the 배경 근거 링크 in order too, absent and empty alike. The `rules_edited` event lists
 * them (`changedRulesEditedItems`, market-edits.ts), and so does a rule version among its changed
 * items (`changedRuleVersionItems`, market-supplement.ts, #80).
 */
export function changedRuleItems(before: MarketRuleItems, after: MarketRuleItems): RuleItem[] {
  return RULE_ITEMS.filter((item) => !sameItem(item, before, after));
}
