import * as z from 'zod';
import { adminAccountActorSchema } from './admin-accounts.js';
import { MARKET_SOURCE_MAX, MARKET_SOURCE_URL_MAX } from './constants.js';
import type { MarketStatus } from './enums.js';
import { expectedAccountIdSchema, namesAFieldBesideAccount } from './expected-account.js';
import { findExcludedText, type ExcludedFeatureId } from './guards/excluded.js';
import type { PublicMarketStatus } from './market.js';
import { marketSourceUrlSchema, storableInstantSchema } from './market-rules.js';
import { codePointLength } from './post-document.js';

/*
 * 관련 소식 (#82, ADR-0184; owner answers 82-1…82-10, #82 comment '오너 답 1'): news items an
 * operator enters by hand on one market (82-2, 82-3) — a title, a source name, a source address
 * and a publish time, nothing else (82-5: no summary, no 보도/공식 flag) — listed on the market's
 * detail newest publish time first under one fixed notice line (82-4, 82-8), in every public
 * status, to visitors too. Never on the chart (82-4), never the market's official source (ADR-0061
 * #60-19: the rules' sources are; news is a table and a type of its own), never a notification
 * (82-9).
 *
 * One admin adds, edits and deletes, recording the actor and the time only — no reason, no second
 * admin (82-6, as 관련 시장 #65) — and only while the market is public and before its close:
 * scheduled, open or paused, the database clock before `close_at` (82-7,
 * MARKET_NEWS_EDITABLE_STATUSES, `marketNewsWriteRefusal`). After the close the items are shown
 * and never changed, so that during judging news cannot read as grounds for the result (82-7).
 *
 * The title may not hold a D21 or D22 word (82-10, `marketNewsExcludedWords`): the server refuses
 * it and the operator rewrites it. The genre name '예측시장' — spaced or not, D22's own example —
 * passes; the source name is not scanned (82-10 names the title only; ADR-0184 구현의 선택).
 */

/**
 * A news title's characters at most, in code points: the post, notice and theme-notice title's
 * 100.
 */
export const MARKET_NEWS_TITLE_MAX = 100;

/**
 * 82-7 "공개된 뒤 마감 전까지 넣고 고친다(개장 예정·거래 중·중단)": the statuses whose news an admin
 * adds, edits and deletes — public and not yet closed. The close itself is a time as well as a
 * status: an open or paused market past `close_at` the worker has not yet closed is refused too.
 */
export const MARKET_NEWS_EDITABLE_STATUSES = [
  'scheduled',
  'open',
  'paused',
] as const satisfies readonly PublicMarketStatus[];
export type MarketNewsEditableStatus = (typeof MARKET_NEWS_EDITABLE_STATUSES)[number];

/** 82-10: D21 and D22, the two screen features a news title may not hold (`findExcludedText`). */
export const MARKET_NEWS_EXCLUDED_FEATURES = [
  'gambling',
  'prediction-word',
] as const satisfies readonly ExcludedFeatureId[];

/**
 * Characters a news title or source name may not hold: a control character (one line: no line
 * feed, tab or NUL), a line or paragraph separator, or a bidi control — what would make the drawn
 * text differ from the stored one, or another line of it.
 */
const UNSHOWABLE = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u;

/** A lone UTF-16 surrogate, which Postgres stores as U+FFFD (the notice and post titles' rule). */
const LONE_SURROGATE = /\p{Cs}/gu;
const replaceLoneSurrogates = (text: string) => text.replace(LONE_SURROGATE, '�');

/**
 * True when something is left to see once every default-ignorable code point (ZWSP, the Hangul
 * fillers, variation selectors …), every white space and the two blank-drawing symbols are gone:
 * "required" means a visible title or source name, not merely a non-empty string. U+2800 BRAILLE
 * PATTERN BLANK and U+1D159 MUSICAL SYMBOL NULL NOTEHEAD are symbols (General Category So), neither
 * default-ignorable nor white space, yet each draws an empty cell — the usual way around a blank-
 * name check — so they count as nothing to see (ADR-0184 I-8). The word scan keeps them: a blank
 * cell draws as a gap, so it still separates words, as a space does (`marketNewsScanText`).
 */
export const hasVisibleText = (text: string): boolean =>
  text.replace(/[\p{Default_Ignorable_Code_Point}\s\u2800\u{1D159}]/gu, '') !== '';

/**
 * The text 82-10's check reads: NFC, every default-ignorable code point removed (ZWSP, CGJ,
 * variation selectors, the Hangul fillers — none draws, so none may split a word), and the genre
 * name in either spelling joined ('예측 시장' is D22's own example of the genre name,
 * DECISIONS.md D22), so the 'everywhere' allowance /예측시장/ clears it. Only the check reads it:
 * the stored title is the trimmed, NFC'd input.
 */
export function marketNewsScanText(text: string): string {
  return text
    .normalize('NFC')
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .replace(/예측\s+시장/gu, '예측시장');
}

/**
 * The distinct D21/D22 words in a news title (82-10), past the 'everywhere' allowances of
 * TEXT_ALLOWANCES (예측시장, 상승률): `findExcludedText` with the `gambling` and `prediction-word`
 * features over `marketNewsScanText`. Empty when the title may be stored. In `findExcludedText`'s
 * order, not the reading order: EXCLUDED_FEATURES' order (D22's `prediction-word` before D21's
 * `gambling`), then each feature's word patterns in order, then the position; each word once, at
 * its first. The admin screen names these words back to the operator in this order (ADR-0184 I-25).
 * `findExcludedText`'s allowance check reads the whole text once per hit, so only the title
 * schema's bounded value reaches it on a request (`marketNewsTitleSchema`, I-26).
 */
export function marketNewsExcludedWords(title: string): string[] {
  return [
    ...new Set(
      findExcludedText(marketNewsScanText(title), {
        features: MARKET_NEWS_EXCLUDED_FEATURES,
        scope: 'everywhere',
      }).map((hit) => hit.match),
    ),
  ];
}

/**
 * The refusals of a news write past the body's shape, each a detail on the path it names
 * (VALIDATION_ERROR, or NOT_FOUND for `newsId`), in the order the API checks them after the
 * expected account and the market (ADR-0184 결정 4): the market's status, its close, the item, the
 * publish time. The title's word refusal is the body schema's (`marketNewsTitleSchema`).
 */
export const MARKET_NEWS_REFUSALS = {
  status: { notEditable: 'not editable' },
  closeAt: { closed: 'closed' },
  newsId: { notFound: 'not found' },
  publishedAt: { afterNow: 'after now' },
  title: { excludedWord: 'excluded word' },
} as const;
export type MarketNewsRefusalPath = keyof typeof MARKET_NEWS_REFUSALS;

/** Why a market takes no news write now (82-7): its status, or its close. */
export type MarketNewsWriteRefusal = 'status' | 'closeAt';

/**
 * 82-7 at `nowMs` — the database clock read after the market lock on the server, the market's
 * read time on screen: 'status' when the market is not scheduled, open or paused, else 'closeAt'
 * when its close has come (`close_at <= now`, the order-intake boundary), else null.
 */
export function marketNewsWriteRefusal(
  market: { status: MarketStatus; closeAt: string | Date },
  nowMs: number,
): MarketNewsWriteRefusal | null {
  if (!(MARKET_NEWS_EDITABLE_STATUSES as readonly string[]).includes(market.status)) {
    return 'status';
  }
  const close =
    typeof market.closeAt === 'string' ? Date.parse(market.closeAt) : market.closeAt.getTime();
  return close <= nowMs ? 'closeAt' : null;
}

// ---- fields (82-5) ----------------------------------------------------------------------

/**
 * A news title as a write sends it (82-5, 82-10): trimmed, NFC, a lone surrogate as U+FFFD (what
 * Postgres would store, so a resend is the same value), required and visible, one line — no
 * control character, line or paragraph separator or bidi control — at most MARKET_NEWS_TITLE_MAX
 * code points, and no D21/D22 word (`marketNewsExcludedWords`; 'excluded word').
 *
 * The wire bound (twice the count, in UTF-16 code units) aborts: a string over it gets that one
 * issue and is never counted or scanned. The 82-10 scan's allowance check (guards/excluded.ts
 * `allowed`) costs hits × length, so on a request it only ever reads at most 200 code units — an
 * unbounded title of '예측' repeated up to the body limit would hold the event loop for minutes
 * (ADR-0184 I-26).
 */
export const marketNewsTitleSchema = z
  .string()
  .trim()
  .normalize('NFC')
  .overwrite(replaceLoneSurrogates)
  .min(1, { error: 'required' })
  .max(MARKET_NEWS_TITLE_MAX * 2, { abort: true })
  .refine((title) => !UNSHOWABLE.test(title), {
    error: 'must be one line, without control characters',
  })
  // '' is the `min`'s one issue, never a second one.
  .refine((title) => title === '' || hasVisibleText(title), { error: 'required' })
  .refine((title) => codePointLength(title) <= MARKET_NEWS_TITLE_MAX, {
    error: `at most ${String(MARKET_NEWS_TITLE_MAX)} characters`,
  })
  .refine((title) => marketNewsExcludedWords(title).length === 0, {
    error: MARKET_NEWS_REFUSALS.title.excludedWord,
  })
  // Not 'Required': the update body takes this schema too, and there the title is optional.
  .describe(
    `One line, not blank, at most ${String(MARKET_NEWS_TITLE_MAX)} characters (code points), ` +
      'no D21/D22 word',
  );

/**
 * A news item's 출처 이름 (82-5): the outlet or body, with the title's hygiene — trimmed, NFC, a lone
 * surrogate as U+FFFD, required and visible, one line — at most MARKET_SOURCE_MAX characters (a
 * rule source's name's bound). Not scanned for words (82-10 names the title only; a rule source's
 * name is not either, GUARDS.md '검사하지 않는 것').
 */
export const marketNewsSourceNameSchema = z
  .string()
  .trim()
  .normalize('NFC')
  .overwrite(replaceLoneSurrogates)
  .min(1, { error: 'required' })
  // Aborts as the title's bound does (I-26): an over-long name is that one issue.
  .max(MARKET_SOURCE_MAX, { abort: true })
  .refine((name) => !UNSHOWABLE.test(name), {
    error: 'must be one line, without control characters',
  })
  .refine((name) => name === '' || hasVisibleText(name), { error: 'required' });

/**
 * A news item's 원문 링크 (82-5 "링크는 규칙 출처와 같은 규칙(http/https, 500자까지)"): the rule
 * source's address schema itself (`marketSourceUrlSchema`), required, trimmed and stored as
 * entered, as a rule source's is. A lone surrogate becomes U+FFFD first, only so a resend matches
 * what Postgres stored.
 */
export const marketNewsSourceUrlSchema = z
  .string()
  .trim()
  .overwrite(replaceLoneSurrogates)
  .min(1, { error: 'required' })
  // Aborts as the title's bound does (I-26): an over-long address is that one issue.
  .max(MARKET_SOURCE_URL_MAX, { abort: true })
  // '' is the `min`'s one issue, never a second one.
  .refine((url) => url === '' || marketSourceUrlSchema.safeParse(url).success, 'Invalid URL');

/**
 * A news item's 게시 시각: the original's publish time, an ISO instant storage keeps (82-5). "미래로
 * 적을 수 없다" is the server's check against the database clock (`publishedAt` 'after now'), and a
 * CHECK holds it on the row (`market_news_published_at_check`).
 */
export const marketNewsPublishedAtSchema = storableInstantSchema;

/** The four fields as a write takes them (the create body without the account). */
const marketNewsInputFields = {
  title: marketNewsTitleSchema,
  sourceName: marketNewsSourceNameSchema,
  sourceUrl: marketNewsSourceUrlSchema,
  publishedAt: marketNewsPublishedAtSchema,
};

/** The four fields of an item, each held to its write rule: what @buddha/db's writers re-check. */
export const marketNewsInputSchema = z.object(marketNewsInputFields);
export type MarketNewsInput = z.infer<typeof marketNewsInputSchema>;

/**
 * `POST /admin/markets/:id/news`: a new item on the path's market — the market comes from the
 * path alone (82-3: a body's `marketId` is stripped) — and the admin on screen
 * (`expectedAccountId`, ADR-0092).
 */
export const createMarketNewsBodySchema = z
  .object({ ...marketNewsInputFields, expectedAccountId: expectedAccountIdSchema })
  .meta({ id: 'CreateMarketNewsBody' });
export type CreateMarketNewsBody = z.infer<typeof createMarketNewsBodySchema>;

/**
 * `PATCH /admin/markets/:id/news/:newsId`: any of the four fields, at least one beside the
 * account. A field equal to the stored value is no change; an edit that changes nothing writes
 * nothing.
 */
export const updateMarketNewsBodySchema = z
  .object(marketNewsInputFields)
  .partial()
  .extend({ expectedAccountId: expectedAccountIdSchema })
  .refine(namesAFieldBesideAccount, 'at least one field is required')
  .meta({ id: 'UpdateMarketNewsBody' });
export type UpdateMarketNewsBody = z.infer<typeof updateMarketNewsBodySchema>;

// ---- answers --------------------------------------------------------------------------

/**
 * One item as the detail lists it (`GET /markets/:id/news`): its id and the four fields of 82-5,
 * nothing else — no operator, entry time or edit time (ADR-0184 결정 7 and I-2, the PUBLIC_ROUTES
 * reason; the admin's list and the `admin_actions` record hold those).
 */
export const marketNewsItemSchema = z
  .object({
    id: z.uuid(),
    title: z.string(),
    sourceName: z.string(),
    sourceUrl: z.string(),
    publishedAt: z.iso.datetime(),
  })
  .meta({ id: 'MarketNewsItem' });
export type MarketNewsItem = z.infer<typeof marketNewsItemSchema>;

/**
 * One item for the admin (`GET /admin/markets/:id/news` and the answer of every news write): the
 * public item, who added it (nickname null for a closed account) and when, and its last edit
 * (null while never edited).
 */
export const adminMarketNewsItemSchema = marketNewsItemSchema
  .extend({
    createdBy: adminAccountActorSchema,
    createdAt: z.iso.datetime(),
    editedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'AdminMarketNewsItem' });
export type AdminMarketNewsItem = z.infer<typeof adminMarketNewsItemSchema>;

// ---- admin action payloads (ADMIN_ACTION_TYPES `market_news_*`) -------------------------

/** The four fields in the order the screens show them. */
export const MARKET_NEWS_FIELDS = ['title', 'sourceName', 'sourceUrl', 'publishedAt'] as const;
export type MarketNewsField = (typeof MARKET_NEWS_FIELDS)[number];

/** The four fields as stored and recorded: `publishedAt` an ISO instant. */
export const marketNewsFieldsSchema = z.object({
  title: z.string(),
  sourceName: z.string(),
  sourceUrl: z.string(),
  publishedAt: z.iso.datetime(),
});
export type MarketNewsFields = z.infer<typeof marketNewsFieldsSchema>;

/**
 * `market_news_create` and `market_news_delete`: the item's id and its four values — the added
 * ones, or the deleted ones (82-6: a delete removes the row; the record keeps what it was).
 */
export const marketNewsItemPayloadSchema = z.object({
  newsId: z.uuid(),
  item: marketNewsFieldsSchema,
});
export type MarketNewsItemPayload = z.infer<typeof marketNewsItemPayloadSchema>;

/**
 * `market_news_update`: the changed fields only, before and after. The keys are deliberately not
 * `before`/`after`: the market work history reads an object `after` as a market snapshot
 * (`marketWorkDetailsOf`), and these are the item's fields.
 */
export const marketNewsUpdatePayloadSchema = z.object({
  newsId: z.uuid(),
  previous: marketNewsFieldsSchema.partial(),
  next: marketNewsFieldsSchema.partial(),
});
export type MarketNewsUpdatePayload = z.infer<typeof marketNewsUpdatePayloadSchema>;
