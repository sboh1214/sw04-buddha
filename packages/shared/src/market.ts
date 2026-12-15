import { statsRevisionSchema } from './market-stats.js';
import { generatedDraftSchema } from './draft-generation.js';
import { adminMarketLiquiditySchema } from './market-liquidity.js';
import { adminAccountIdSchema } from './admin-accounts.js';
import { adminMarketAssignedAdminSchema } from './market-assigned-admin.js';
import { adminMarketOpenReadinessSchema } from './market-open-hold.js';
import type { BotMatchSnapshot } from './market-maker/risk-matching.js';
import * as z from 'zod';
import { marketJudgingRecordSchema } from './market-judging-record.js';
import { cursorQuerySchema } from './api/pagination.js';
import { recentPeriodSchema } from './api/period.js';
import { coinAmountSchema, serializeCoinAmount } from './api/coin-amount.js';
import { uuidParamSchema } from './api/path-param.js';
import { uuidSchema } from './api/uuid.js';
import { serialIdSchema } from './api/serial-id.js';
import {
  BP_MAX,
  INT4_MAX,
  MARKET_IMAGE_URL_MAX,
  MARKET_SEARCH_TERM_MAX,
  MARKET_SLUG_PATTERN,
  MARKET_SLUG_STEM_MAX,
  PAYOUT_PER_CONTRACT_COIN,
  PRICE_MAX,
  PRICE_MIN,
  TICKS_MAX_POINTS,
} from './constants.js';
import { approvalReasonSchema } from './approvals.js';
import { expectedAccountIdSchema, namesAFieldBesideAccount } from './expected-account.js';
import { marketTitleSchema, ruleItemFields, timeItemFields } from './market-fields.js';
import { adminMarketDisputesSchema } from './market-dispute.js';
import {
  adminMarketJudgementStateSchema,
  disputeWindowMinutesSchema,
  judgementVersionSchema,
} from './market-judgement.js';
import { adminMarketJudgementIncidentSchema } from './market-judgement-incident.js';
import { adminJudgementDelaySchema, marketJudgementDelaySchema } from './market-judgement-delay.js';
import { openItemSchema } from './market-open-items.js';
import { MATCH_STOPS, type BookOrder } from './matching.js';
import {
  bookDepth,
  type ContractDepth,
  type MarketTradingFacts,
  type OrderQuoteFigures,
  type SellableFigures,
} from './order-book.js';
import {
  MARKET_STATUS_REJECT_REASONS,
  marketTradingRejectReason,
  priceProtectionTicksSchema,
} from './orders.js';
import { adminMarketCancelStateSchema } from './market-cancel.js';
import { adminMarketPauseStateSchema } from './market-pause.js';
import { adminMarketReviewSchema } from './market-review.js';
import { marketRuleItemsSchema } from './market-rules.js';
import {
  adminMarketSupplementSchema,
  adminRuleVersionSchema,
  marketRuleVersionSchema,
  ruleVersionNumberSchema,
} from './market-supplement.js';
import { marketTimesSchema } from './market-times.js';
import { marketTagsSchema } from './tags.js';
import {
  type MarketStatus,
  type Outcome,
  marketEventTypeSchema,
  marketResultSchema,
  marketStatusSchema,
  orderSideSchema,
  orderCancelReasonSchema,
  orderRejectReasonSchema,
  orderStatusSchema,
  outcomeSchema,
  priceTickTriggerSchema,
  settlementStepSchema,
  settlementStepStatusSchema,
  timeInForceSchema,
} from './enums.js';

/**
 * Market, order, position and tick DTOs (PLAN 7.1–7.3; M3 design 1.5).
 *
 * Composition rules (zod 4): field maps are declared once and every DTO is built from them;
 * an object-level `.refine` always comes last and `.meta({ id })` after it; a refined object
 * is never `.pick`ed/`.partial`ed/`.omit`ted. Query DTOs carry NO `.meta({ id })`: swagger 12
 * expands an id-less `@Query({ schema })` object into one parameter per field by itself,
 * whereas a component id makes it emit no parameters, so only such a DTO (`cursorQuerySchema`)
 * needs `@ApiQuery` in the controller — never both, since openapi-export.ts fails on a
 * duplicate (name, in) pair.
 */

// ---- small reusable pieces ----------------------------------------------------------
const priceSchema = z.number().int().min(PRICE_MIN).max(PRICE_MAX);
const bpSchema = z.number().int().min(0).max(BP_MAX);
const countSchema = z.number().int().min(0);

// ---- categories ---------------------------------------------------------------------
/**
 * One row of the two-level tree `GET /categories` returns flat: a top-level category carries
 * `parentId: null`, a sub-category carries its parent's `id`. Flat rather than nested so the
 * shape is one object whatever the level and a client that only wants the leaves (the admin's
 * category select, a card's label) does not have to walk anything; `groupCategories` on the web
 * side builds the tree once. `sortOrder` orders siblings; the parent's order places the group.
 */
export const categorySchema = z
  .object({
    id: z.number().int(),
    slug: z.string(),
    nameKo: z.string(),
    sortOrder: z.number().int(),
    /** `null` for a top-level category; a sub-category names its parent's `id`. */
    parentId: z.number().int().nullable(),
  })
  .meta({ id: 'Category' });
export type Category = z.infer<typeof categorySchema>;

// ---- public market shapes -----------------------------------------------------------
// #445. Only the public destination is exposed. A hidden representative
// and no representative both render without a theme link.
export const representativeThemeSchema = z
  .object({ id: z.uuid(), slug: z.string(), name: z.string() })
  .meta({ id: 'RepresentativeTheme' });
export type RepresentativeTheme = z.infer<typeof representativeThemeSchema>;

// #447. The name links to the public series list on its parent theme.
// No schedules, template text, audit data or unpublished occurrences.
export const publicSeriesSchema = z
  .object({ id: z.uuid(), name: z.string(), themeSlug: z.string() })
  .meta({ id: 'PublicSeries' });
export type PublicSeries = z.infer<typeof publicSeriesSchema>;

const marketSummaryFields = {
  series: publicSeriesSchema.nullable(),
  representativeTheme: representativeThemeSchema.nullable(),
  id: z.uuid(),
  slug: z.string(),
  title: z.string(),
  category: z.object({ slug: z.string(), nameKo: z.string() }),
  imageUrl: z.string().nullable(),
  status: marketStatusSchema,
  /**
   * Whether the market reads '판정 지연' in place of its status label (ADR-0093 decision 1 #173
   * items 11–12, #22, ADR-0098, ADR-0104; `isJudgementDelayed`): CLOSED with its scheduled
   * judgement passed — in place of '거래 마감' — or PROVISIONAL with a 판정 이의 or a waiting 판정
   * 정정 still holding it once its 이의 기한 has come (#175, owner answer 2026-11-03; #176,
   * ADR-0105) — in place of '잠정 결과' and '이의 검토 중'. On the server's clock at the read, so
   * the card needs no time of its own. A display, not a status: nothing changes at that time, and
   * no public list filters by it (ADR-0095 8-6; the admin 운영 대기열's '지연만' does, #145). The
   * detail adds the operator's reason and next review time (`Market.judgementDelay`, #142).
   */
  judgementDelayed: z.boolean(),
  /**
   * Whether the market reads '이의 검토 중' in place of '잠정 결과' (#173 item 12, #175, ADR-0104;
   * `isDisputeUnderReview`): PROVISIONAL with a 판정 이의 of its current version pending or accepted
   * (`markets.dispute_hold_count`). `judgementDelayed`'s '판정 지연' comes first once the deadline
   * has passed. Never how many, nor whose (#24 publishes the count, #173 item 13).
   */
  disputeUnderReview: z.boolean(),
  /**
   * 시장가격 (ADR-0107 결정 4 #121 '대표 시장가격', #177 11항): the YES value 1..99 of the
   * market's last fill (`fills.yes_price_coin`; a NO fill at 37 reads 63, a pair mint is one fill
   * at 100 − its NO price). Null until the first fill, which a client shows as '체결 없음' (N02
   * §5); the open's 50% is never a price. NO's value is 100 − it (#177 15항).
   */
  lastPrice: priceSchema.nullable(),
  /**
   * 시장가격의 갱신시각 (ADR-0107 결정 4 #121 '대표 시장가격'): the last fill's server time. Null
   * exactly when `lastPrice` is ('체결 없음'). Cards and the detail show '최근 체결 <절대 시각>'
   * (the card since #61, ADR-0136; the detail header is #64's).
   */
  lastFillAt: z.iso.datetime().nullable(),
  /**
   * 누적 거래량 since the open (#177 12항 '기간'): each fill once, at the incoming contract's price
   * × qty — a direct YES sell at 60 and a pair mint against a NO bid at 40 are both 60 — so it is
   * the sum of the public recent fills' `amountCoin`. The 24-hour figure is 추천's alone.
   */
  volumeCoin: coinAmountSchema,
  /** How many fills the market has had (a pair mint is one): the raw price history's points. */
  tradeCount: countSchema,
  /**
   * The 사용자 참여자 the card and the detail header show, 0 included (ADR-0061 decision 1, item
   * 4; #177 13항): the person accounts (the account-type rule, #115 — the 운영 마켓메이커 is out,
   * admins are in) with at least one fill in the market on either side, counted from the first
   * one and never fewer — a full sell or a closure leaves it. The basis of 판정 이의's 자격
   * (`hasMarketFill`, #173 6항): 0 is '사용자 체결 0건' only until #132 leaves abnormal fills out
   * of it (#177 13항) — #20's CANCELLED counts every person's fill from the fills, abnormal or not
   * (#177 14항, ADR-0107 결정 5), never this count.
   */
  traderCount: countSchema,
  statsRevision: statsRevisionSchema,
  closeAt: z.iso.datetime(),
  openAt: z.iso.datetime().nullable(),
  /**
   * 예정 개장 시각 (#22, ADR-0098): the detail's own definition (`marketTimesSchema`), so a card
   * and the detail read one value. Never changed by the open — `market-open.ts` writes `openAt`
   * alone — so it stays the scheduled time after it. Null on a market made before #22 and on a
   * draft saved without the times (a test factory's `blankTimes`). Carried in every public
   * status, as the detail does; the card draws it only while the status is SCHEDULED (ADR-0135
   * decision 2 A3, #61).
   */
  scheduledOpenAt: marketTimesSchema.shape.scheduledOpenAt,
  /**
   * The judgement's result type (YES·NO·VOID, #174): null before a judgement publishes one and
   * on a CANCELLED market (ADR-0093 decision 1 item 10). Set when another admin approves the
   * judgement (CLOSED → PROVISIONAL, #152) — the provisional result is the judged one too
   * (ADR-0095 8-2) — and kept through its confirmation.
   */
  resolvedResult: marketResultSchema.nullable(),
  /**
   * The current judgement's version (#152, ADR-0103; `markets.judgement_version`): 1 from the
   * first approved judgement, one more per approved correction (#176, ADR-0105) — the one the
   * settlement follows (#126) and the one a 판정 이의 names (#175: refused as `stale_version`
   * otherwise). Public since #175 (#173 item 13 makes the versions public). Null until a judgement
   * is approved, and on a market the interim one-admin judgement resolved before #152 (D4: none
   * was recorded for those).
   */
  judgementVersion: judgementVersionSchema.nullable(),
  /**
   * 이의 기한 of the current judgement (#152; ADR-0093 decision 1 #173 items 5·6): fixed when the
   * approval published the provisional result — its instant plus the release setting
   * `market.dispute_window` read then — and never moved by a later change of the value; kept after
   * the confirmation. A correction's approval opens a new one of the same length from its instant
   * (#176, ADR-0105; #173 item 5). 판정 이의 are taken before it (`disputeOpen`), and the worker
   * confirms the result once it has passed with nothing holding (#175, #176). Public, to anonymous
   * visitors too (#173 item 6, ADR-0104). Null until a judgement is approved.
   */
  disputeDeadline: z.iso.datetime().nullable(),
  /**
   * Whether 판정 이의 are taken now (#175, ADR-0104; `isDisputeOpen`): PROVISIONAL and before
   * `disputeDeadline`, on the server's clock at the read. The detail shows the submission link
   * while it holds, and so do the discussion and the write screen (ADR-0093 decision 3 '#175
   * 토론의 이의 안내'); a screen's timer at the deadline takes them away, as nothing is published
   * then.
   */
  disputeOpen: z.boolean(),
  /**
   * `market_events.id` of the transition that produced the current status — or of the
   * `judgement_corrected` event of a correction approved since, which keeps the status (#176,
   * ADR-0105) — as a decimal string: the ordering key of `market:status` (A-M3-19, Q-M3-8 (3)).
   * Drawn while the writer holds the market row FOR UPDATE, so it is the market's commit order: a
   * client compares a snapshot against an event with `statusSupersedes` (realtime.ts) instead of
   * ranking statuses, which are no total order — PAUSED → OPEN goes back, and a correction in
   * PROVISIONAL republishes the same status with a new result. Null only for a row written
   * outside the transition paths (a test factory); the rank order is the fallback.
   */
  statusEventId: z.string().nullable(),
  createdAt: z.iso.datetime(),
};

/**
 * List card: the row of `GET /markets` and of `GET /admin/markets`. No list-only DTO sits
 * beside it any more — the card sparkline that made one (`MarketListItem`, ADR-0030) is gone
 * (ADR-0062). The card (#61, ADR-0136) draws the price with `lastFillAt` ('최근 체결'), the
 * participants, the close and, while SCHEDULED, `scheduledOpenAt`. `volumeCoin` stays although
 * the card no longer shows it: the detail header and the admin screens do.
 */
export const marketSummarySchema = z
  .object({
    ...marketSummaryFields,
    /** Public cards only (#453). Null means this side has no executable ask.
     * An absent pair means there was no actionable public book at the read. */
    bestAsks: z.object({ yes: priceSchema.nullable(), no: priceSchema.nullable() }).optional(),
    /** Active operator selection only. Neither a rank nor a measure of trading activity. */
    operatorRecommendation: z
      .object({ expiresAt: z.iso.datetime(), slot: z.int().min(1).max(3).nullable() })
      .optional(),
  })
  .meta({ id: 'MarketSummary' });
export type MarketSummary = z.infer<typeof marketSummarySchema>;

export const featuredMarketsSchema = z
  .object({ items: z.array(marketSummarySchema).max(3) })
  .meta({ id: 'FeaturedMarkets' });
export type FeaturedMarkets = z.infer<typeof featuredMarketsSchema>;

/** Home sections beside the paged list (#456, M15-D28). */
export const HOME_COMBINED_MARKET_LIMIT = 6;
export const HOME_CLOSING_LIMIT = 6;
export const HOME_SETTLED_LIMIT = 4;
export const homeMarketsSchema = z
  .object({
    featured: featuredMarketsSchema.shape.items,
    closing: z.array(marketSummarySchema).max(HOME_CLOSING_LIMIT),
    settled: z.array(marketSummarySchema).max(HOME_SETTLED_LIMIT),
  })
  .meta({ id: 'HomeMarkets' });
export type HomeMarkets = z.infer<typeof homeMarketsSchema>;

/** One detail section. The operator's paged market links remain available separately. */
export const MARKET_SUGGESTIONS_LIMIT = 3;
export const marketSuggestionsSchema = z
  .object({ items: z.array(marketSummarySchema).max(MARKET_SUGGESTIONS_LIMIT) })
  .meta({ id: 'MarketSuggestions' });
export type MarketSuggestions = z.infer<typeof marketSuggestionsSchema>;

/**
 * `GET /admin/markets` item: the summary and the market's '공개 준비' (#406, ADR-0228) — its '공개
 * 보류' with the reasons, its '결과 선공개 의심' hold and its '공개 준비 경고', which the list shows
 * as badges. Admin-only.
 */
export const adminMarketSummarySchema = marketSummarySchema
  .extend({ openReadiness: adminMarketOpenReadinessSchema })
  .meta({ id: 'AdminMarketSummary' });
export type AdminMarketSummary = z.infer<typeof adminMarketSummarySchema>;

/**
 * Whether the treasury could fund this market's A in isolation (#429). A null reason
 * is a point-in-time budget check. It neither reserves Coin nor replaces the open's
 * rechecks. A hold in openReadiness describes the last attempt, which can differ.
 */
export const adminMarketOpeningBudgetSchema = z
  .object({
    requiredCoin: coinAmountSchema.nullable(),
    availableCoin: coinAmountSchema.nullable(),
    reason: z
      .enum([
        'liquidity_missing',
        'treasury_missing',
        'treasury_inconsistent',
        'funds_inconsistent',
        'loss_budget',
        'market_count_limit',
        'allocation_limit',
        'treasury_insufficient',
      ])
      .nullable(),
  })
  .meta({ id: 'AdminMarketOpeningBudget' });
export type AdminMarketOpeningBudget = z.infer<typeof adminMarketOpeningBudgetSchema>;

/** All scheduled markets in one admin-only snapshot, earliest scheduled open first. */
export const adminMarketOpeningsSchema = z
  .object({
    asOf: z.iso.datetime(),
    markets: z.array(
      adminMarketSummarySchema
        .pick({ id: true, title: true, scheduledOpenAt: true, closeAt: true, openReadiness: true })
        .extend({ budget: adminMarketOpeningBudgetSchema }),
    ),
  })
  .meta({ id: 'AdminMarketOpenings' });
export type AdminMarketOpenings = z.infer<typeof adminMarketOpeningsSchema>;

/**
 * Public detail (PLAN 7.1): no author, exposure or settlement steps — those are
 * `adminMarketSchema` only. The rule items (`marketRuleItemsSchema`, #23) and the market's times
 * and judgement time zone (`marketTimesSchema`, #22: the close is the summary's) are public in
 * every public status, signed in or not (N02 §2, N03 §4); cards carry only the scheduled open
 * (#61) and the close of them.
 */
export const marketSchema = z
  .object({
    ...marketSummaryFields,
    ...marketRuleItemsSchema.shape,
    ...marketTimesSchema.shape,
    /**
     * The market's tags (#17), in the order the operator entered them, each as its tag's stored
     * spelling — the one it was first made with. The detail shows them, each a link to its
     * exact-match search; cards do not (ADR-0093 decision 2 #172 item 2). 1..5 once the
     * open-items check has passed (the review submission requires them, #78); a draft may have
     * none, and so may a market opened before #17 deployed or a seed market an older seed
     * inserted without them.
     */
    tags: z.array(z.string()),
    /**
     * When the result was confirmed (→ RESOLVED): the worker's, once the dispute deadline passed
     * with no 판정 이의 holding it (#152, #175) — not the provisional result's publication. Null
     * before it.
     */
    resolvedAt: z.iso.datetime().nullable(),
    settledAt: z.iso.datetime().nullable(),
    /**
     * The current rule version (#80, ADR-0101; ADR-0093 decision 2 #172 items 6·7): 1 from the
     * open, one more per approved supplement, and the version the judgement follows. Null before
     * the open and on a market opened before #80 (D4: no versions were made for those).
     */
    ruleVersion: ruleVersionNumberSchema.nullable(),
    /**
     * Every rule version, the newest (the current one) first (decision 3 '#80 보충의 형태'): each
     * with its full text, the items it changed, the reason and the time, and nobody's name. Read in
     * the same snapshot as the rest of the detail; empty while `ruleVersion` is null.
     */
    ruleVersions: z.array(marketRuleVersionSchema),
    /**
     * 판정 지연 기록 (#142, ADR-0106; ADR-0093 decision 1 #173 items 11·13, decision 3 '#142 지연
     * 사유'): while the market reads '판정 지연' (`judgementDelayed`), its current record — the
     * newest an operator made on its current status and judgement version — as its reason, its
     * next review time and whether that has passed ('갱신 대기', owner answer 2026-11-03 (2)), on
     * the server's clock at the read (`marketJudgementDelayOf`). Null while the market does not
     * read '판정 지연', and while it has no such record: past its scheduled judgement it reads so
     * with none. Nobody's name or record time; earlier records are in judgingRecord (#24).
     * Cards carry neither field.
     */
    judgementDelay: marketJudgementDelaySchema.nullable(),
    /**
     * Before publication, the currently configured dispute window. Once published, the
     * current judgement's fixed window. Null when unavailable, absent on older servers (#460).
     */
    disputeWindowMinutes: disputeWindowMinutesSchema.nullable().optional(),
    /** Public judgement, pause, delay and dispute history, read in the detail snapshot (#24). */
    judgingRecord: marketJudgingRecordSchema,
    /**
     * The 시장가격 as of `RECOMMENDED_VOLUME_HOURS` hours before the answer (ADR-0107 결정 4 #121
     * '변화량'): the YES value of the last fill at or before that instant, on the DB clock. Null
     * when there was none — the open's 50% is never a baseline (N02 §5), so a market with no fill
     * by then shows no change. Carried whatever the status; the change badge (`lastPrice` − this,
     * trading markets and the detail only) is the screen's (M11 #60 5항). The same 24 hours as 추천.
     */
    lastPrice24hAgo: priceSchema.nullable(),
  })
  .meta({ id: 'Market' });
export type Market = z.infer<typeof marketSchema>;

/**
 * The statuses a user sees (ADR-0093 decision 1 item 12): every one but DRAFT and REVIEW, which
 * are the admin's alone. A SCHEDULED market's detail is public before it opens. The public list
 * filters by these, and every public route answers NOT_FOUND for a market in any other status.
 */
export const PUBLIC_MARKET_STATUSES = [
  'scheduled',
  'open',
  'paused',
  'closed',
  'provisional',
  'resolved',
  'settling',
  'settled',
  'cancelled',
] as const satisfies readonly Exclude<MarketStatus, 'draft' | 'review'>[];
export type PublicMarketStatus = (typeof PUBLIC_MARKET_STATUSES)[number];
export const publicMarketStatusSchema = z.enum(PUBLIC_MARKET_STATUSES);

/** Whether a user may see a market in `status` (`PUBLIC_MARKET_STATUSES`). */
export function isPublicMarketStatus(status: MarketStatus): status is PublicMarketStatus {
  return (PUBLIC_MARKET_STATUSES as readonly MarketStatus[]).includes(status);
}

/**
 * `GET /markets?status=all`: every public status at once — the search screen's '모든 상태', which
 * it starts on (ADR-0061 decision 1, item 13; ADR-0066). A value of its own rather than an omitted
 * `status`, because omitted is `open` (the home's list, and every caller written before search):
 * the default stays what it was and "all" has to be asked for by name.
 */
export const ALL_MARKET_STATUSES = 'all';
export const MARKET_LIST_STATUSES = [...PUBLIC_MARKET_STATUSES, ALL_MARKET_STATUSES] as const;
export type MarketListStatus = (typeof MARKET_LIST_STATUSES)[number];
export const marketListStatusSchema = z.enum(MARKET_LIST_STATUSES);

/**
 * The public list's orders (ADR-0061 decision 1, items 9–11; ADR-0065), in the order the home's
 * select lists them:
 *
 * - `recommended` (추천, the default): the volume of the last `RECOMMENDED_VOLUME_HOURS` hours,
 *   largest first, ties by the actual open time, latest first. Counted by a rule, never picked by
 *   an operator; approved abnormal fills are excluded (#132, ADR-0131).
 * - `volume` (거래량 순): cumulative normal-fill volume, largest first (#132, ADR-0131).
 * - `newest` (신규): the actual open time (`open_at`), latest first.
 * - `closing` (마감 임박): the close time, soonest first, with no window. On a list that can hold
 *   ended markets (`status=all` or an ended status; MY's 관심 시장), the markets not closed yet
 *   (`PRE_CLOSE_MARKET_STATUSES`: 개장 예정·거래 중·거래 일시 중단, #174) come first, soonest
 *   first, and every other one after them, the most recently closed first — ended by its status,
 *   not by the clock (ADR-0066, owner decision 2026-10-16).
 *
 * Every order ends on the market id. A market with no open time sorts as the earliest open time
 * there is, so where it lands depends on the order: in `newest` after every market that has one;
 * in `recommended`, where the open time only breaks ties, after the opened markets of its own
 * 24-hour volume and nowhere else (a traded one stays ahead of an untraded one); `closing` does
 * not read the open time. The volume order is restored by #132 and excludes approved abnormal
 * fills without changing the raw volume shown on a market.
 */
export const MARKET_SORTS = ['recommended', 'volume', 'newest', 'closing'] as const;
export type MarketSort = (typeof MARKET_SORTS)[number];
export const marketSortSchema = z.enum(MARKET_SORTS);
export const DEFAULT_MARKET_SORT = 'recommended' satisfies MarketSort;

/**
 * The window of 추천 (ADR-0061 decision 1, item 9): the fills of the last 24 hours, counted up to
 * the instant the first page was read (ADR-0065) — Σ `fills.amount_coin` in `(asOf − 24h, asOf]`,
 * which is #177 12항's volume (each match once, at the incoming contract's price × qty; every fill
 * has a person on a side, so the 운영 마켓메이커's fills with members count). The same window is
 * `Market.lastPrice24hAgo`'s (ADR-0107 결정 4 #121 '변화량'): a fill exactly 24 hours old is that
 * baseline and not in the volume.
 */
export const RECOMMENDED_VOLUME_HOURS = 24;

/**
 * A category slug on either level, as a list filter: a top-level slug lists every sub-category
 * under it. `GET /markets` and `GET /me/watchlist` (ADR-0064) take the same one.
 */
export const marketCategoryFilterSchema = z
  .string()
  .trim()
  .min(1)
  .max(50)
  .describe('A category slug on either level; a top-level slug lists every sub-category under it');

export const homeMarketsQuerySchema = z.object({ category: marketCategoryFilterSchema.optional() });
export type HomeMarketsQuery = z.infer<typeof homeMarketsQuerySchema>;

/**
 * A search term (ADR-0061 decision 1, item 14; ADR-0066): trimmed, 1..MARKET_SEARCH_TERM_MAX
 * characters. A market's title holding it (case-insensitive, `%`·`_`·`\` literal) is a match, and
 * so is a market with a tag of that name (an exact match, `tagKey`, #17) — the detail's tag links
 * search for the tag's name.
 * `GET /markets?q=` and the recorded search (`POST /me/search-history`) take the same one, so a
 * term the screen can search is a term it can record. A NUL is refused by the API's global pipe
 * (Postgres text cannot store one).
 */
export const marketSearchTermSchema = z.string().trim().min(1).max(MARKET_SEARCH_TERM_MAX);

/**
 * Batch limit for GET /me/watchlist/states (#454) and GET /markets?ids= (#300). MY's holdings read their
 * markets 50 to a request — one request a reading for up to 50 held markets.
 */
export const MARKET_IDS_MAX = 50;

/**
 * `GET /markets?ids=` (#300, ADR-0147): the markets to read by id, 1..`MARKET_IDS_MAX`, as the
 * query string repeats the key (`ids=a&ids=b`, openapi-fetch's form) — a lone `ids=a` arrives as
 * a string and is read as a list of one. Each a uuid, lower-cased; a repeated id counts once.
 */
export const marketIdsSchema = z.preprocess(
  (raw) => (typeof raw === 'string' ? [raw] : raw),
  z.array(uuidSchema).min(1).max(MARKET_IDS_MAX),
);

/**
 * `GET /markets` (no `.meta`: query DTO). `status` defaults to `open` — the home's list (ADR-0061
 * decision 1, item 13) — and `all` is every public status, which the search screen asks for until
 * a status is picked (ADR-0066).
 *
 * `ids` (#300, ADR-0147) reads those markets instead: every public status (draft, in review and
 * unknown ids are left out alike), in the order named, one page with no cursor. `status`, `sort`
 * and `limit` do not apply to it — they have defaults, so an explicit one cannot be told from
 * none — and `category`, `q` and `cursor`, which have none, are refused beside it.
 */
export const marketListQuerySchema = cursorQuerySchema
  .extend({
    /** A category slug on either level: a top-level slug lists every sub-category under it. */
    category: marketCategoryFilterSchema.optional(),
    status: marketListStatusSchema.default('open'),
    /** Exclude OPEN rows already past close_at before paginating the home list. */
    tradableOnly: z.literal('1').optional(),
    sort: marketSortSchema.default(DEFAULT_MARKET_SORT),
    /**
     * The search screen's (ADR-0066): a title holding it, case-insensitive, or a tag of exactly
     * that name, case and spaces aside (#17).
     */
    q: marketSearchTermSchema.optional(),
    /**
     * These markets by id (#300): every public status, in the order named, one page. `status`,
     * `sort` and `limit` do not apply; `category`, `q` and `cursor` are refused beside it.
     */
    ids: marketIdsSchema.optional(),
  })
  .refine(
    (query) =>
      query.ids === undefined ||
      (query.category === undefined && query.q === undefined && query.cursor === undefined),
    { message: 'ids takes no category, q or cursor', path: ['ids'] },
  )
  .refine(
    (query) =>
      query.tradableOnly === undefined || (query.status === 'open' && query.ids === undefined),
    { message: 'tradableOnly requires open status and no ids', path: ['tradableOnly'] },
  );
export type MarketListQuery = z.infer<typeof marketListQuerySchema>;

// ---- orders, fills, positions ------------------------------------------------------
/**
 * The caller's own order (#119, ADR-0112; `GET /me/orders`, `GET /me/orders/:id`, the request-id
 * lookup, the order route's answer, and the answer of `POST /me/orders/:id/cancel`, #178: the
 * order in its final state). Owner only (N04 §7): no other account reads it. Its terms
 * as sent — `requestId` the `Idempotency-Key`, the confirmed `limitPriceCoin` — and as the server
 * took them: `protectedLimitPriceCoin`, the limit it matched, locked and rests at (an immediate
 * order's narrowed by the market's 가격 보호 폭, #177 2항; a GTC order's its own). `qty` for a
 * quantity order, `budgetCoin` for a budget one. What filled: `filledQty` contracts for
 * `filledAmountCoin` Coin (the average is the one over the other); `cancelledQty` what a 취소 완료
 * or 만료 quantity order left unfilled (0 otherwise; a budget order's rest is `unspentCoin`).
 * The state and its reason (#177 7·8항). Never the reference quote, the width, the counterparties
 * or any account's type (ADR-0107 결정 5 '#179·#119').
 *
 * `marketSlug` and `marketTitle` are null together while the market is not public
 * (`isPublicMarketStatus`): a SCHEDULED market's rejected order (개장 전) stays when #78's 되돌리기
 * sends the market back to a draft, and the draft being fixed — its title and slug among it — is
 * the admin's alone until it is public again (ADR-0099, owner answer 2026-11-01; as
 * `postMarketSchema`). `marketId` stays, so the row still groups by its market.
 */
export const orderSchema = z
  .object({
    id: z.uuid(),
    requestId: z.string(),
    marketId: z.uuid(),
    marketSlug: z.string().nullable(),
    marketTitle: z.string().nullable(),
    outcome: outcomeSchema,
    side: orderSideSchema,
    timeInForce: timeInForceSchema,
    limitPriceCoin: priceSchema,
    protectedLimitPriceCoin: priceSchema,
    qty: countSchema.nullable(),
    budgetCoin: coinAmountSchema.nullable(),
    filledQty: countSchema,
    filledAmountCoin: coinAmountSchema,
    cancelledQty: countSchema,
    /** A budget order's budget minus what it spent, given back; null for a quantity order. */
    unspentCoin: coinAmountSchema.nullable(),
    status: orderStatusSchema,
    /** Set exactly when `status` is `rejected` (거절). */
    rejectReason: orderRejectReasonSchema.nullable(),
    /** Set exactly when `status` is `cancelled` (취소 완료). */
    cancelReason: orderCancelReasonSchema.nullable(),
    createdAt: z.iso.datetime(),
    /** When it left the live states (대기·부분 체결); null while it rests. */
    endedAt: z.iso.datetime().nullable(),
    /**
     * A live order whose market waits for a ledger-failure recovery (`ledgerHeldMarketSql`'s
     * judgment): its lock stays and the owner's cancel is refused until the recovery approval
     * ends it (#123, ADR-0141). Always false for an ended order.
     */
    awaitingRecovery: z.boolean(),
  })
  .meta({ id: 'Order' });
export type Order = z.infer<typeof orderSchema>;

/**
 * `POST /markets/:id/orders`'s answer: the order — taken, or rejected with its reason (a rejected
 * order is an order row, not an error) — and whether the request id had already named it
 * (`replayed`: the order as it stands now, nothing written).
 */
export const placeOrderResultSchema = z
  .object({ order: orderSchema, replayed: z.boolean() })
  .meta({ id: 'PlaceOrderResult' });
export type PlaceOrderResult = z.infer<typeof placeOrderResultSchema>;

/**
 * One of the caller's own fills (#119, `GET /me/fills`), as its own order's side holds it: its
 * order, the market, its order's outcome and side, the quantity, its price per contract
 * (`ownFillPrice`: the YES price, or the payout minus it for NO), the Coin (price × qty) and the
 * recorded YES price (#177 15항), the fee (0, #73 15항). Owner only. The counterparty stays
 * anonymous — no other order, account or account type (ADR-0107 결정 5 '#179·#119') — and so does
 * whether it was a pair mint or a trade (#177 4항).
 *
 * `realizedPnlCoin` (#124, ADR-0143): what this fill realised for the caller — net proceeds minus
 * the cost it released (N02 §8), negative for a sale below cost — on a sell whose record exists.
 * null on a buy, and on a sell with no record (one made before the records that the backfill
 * left out): never the other side's figure, and never a start grant or a regrant (N04 §3).
 */
export const myFillSchema = z
  .object({
    id: z.string(),
    orderId: z.uuid(),
    marketId: z.uuid(),
    marketSlug: z.string(),
    marketTitle: z.string(),
    outcome: outcomeSchema,
    side: orderSideSchema,
    qty: countSchema,
    priceCoin: priceSchema,
    amountCoin: coinAmountSchema,
    yesPriceCoin: priceSchema,
    feeCoin: coinAmountSchema,
    realizedPnlCoin: coinAmountSchema.nullable(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'MyFill' });
export type MyFill = z.infer<typeof myFillSchema>;

/** `GET /me/orders`'s filter: the live ones (대기·부분 체결) or the ended ones; omitted = all. */
export const MY_ORDER_STATES = ['live', 'ended'] as const;
export type MyOrderState = (typeof MY_ORDER_STATES)[number];

/**
 * `GET /me/orders` (no `.meta`: query DTO): newest first by arrival, rejected orders included;
 * one market's, the live or the ended ones, and those taken within `period` (#124: by the time
 * the order came in, the time the list is ordered by).
 */
export const myOrdersQuerySchema = cursorQuerySchema.extend({
  marketId: uuidParamSchema.optional(),
  state: z.enum(MY_ORDER_STATES).optional(),
  period: recentPeriodSchema.optional(),
});
export type MyOrdersQuery = z.infer<typeof myOrdersQuerySchema>;

/**
 * `GET /me/fills` (no `.meta`: query DTO): newest first, one market's when named, one of the
 * caller's own orders' when `orderId` is (#123, ADR-0141: the owner's side of a fill only; another
 * account's order id answers the empty list an unknown id does), those filled within `period`
 * (#124: by the fill's time).
 */
export const myFillsQuerySchema = cursorQuerySchema.extend({
  marketId: uuidParamSchema.optional(),
  orderId: uuidParamSchema.optional(),
  period: recentPeriodSchema.optional(),
});
export type MyFillsQuery = z.infer<typeof myFillsQuerySchema>;

/**
 * One of the caller's own settlement records (#124, ADR-0143; `GET /me/settlements`): what a
 * holding of one contract was when its market settled and what it was paid — a losing contract's
 * zero payout included (N05 §4, ADR-0118). Every figure is the permanent record's
 * (`position_settlements`), so a later change of the market row never changes a line: `result`
 * is the record's, not the market's, and VOID pays 50 per contract — a payout with its own P&L,
 * not the price paid given back (N03 §6). `settlementPnlCoin` is the payout minus the remaining
 * cost (N02 §8); start grants and regrants are in no figure (N04 §3). `settledAt` is when this
 * account's payout completed, the time the list is ordered and filtered by; `resolvedAt` is the
 * market's 결과 확정 (N03 §5: the two are shown apart), the one value read from the market row.
 * `correctedResult` is the market's confirmed 판정 오류 사건's corrected result (#144, ADR-0166;
 * 144-17 "'판정 정정 · 결과 {정정된 결과}' 표시만 — 금액은 더하지 않는다"), null without one: the record's
 * `result` and figures stay what was paid. Owner only: no account, ledger entry id, judgement or
 * rule version, fee or total, and no compensation amount (the wallet and the recap show it).
 */
export const mySettlementSchema = z
  .object({
    marketId: z.uuid(),
    marketSlug: z.string(),
    marketTitle: z.string(),
    outcome: outcomeSchema,
    result: marketResultSchema,
    /** The contracts held at settlement, 1 or more: a holding of none leaves no record. */
    qty: z.number().int().min(1),
    /** The cost remaining at settlement. */
    costBasisCoin: coinAmountSchema,
    /** 100 for the winning contract, 0 for the losing one, 50 for VOID. */
    payoutPerContractCoin: z.number().int().min(0).max(Number(PAYOUT_PER_CONTRACT_COIN)),
    payoutCoin: coinAmountSchema,
    settlementPnlCoin: coinAmountSchema,
    resolvedAt: z.iso.datetime().nullable(),
    settledAt: z.iso.datetime(),
    /** The confirmed 판정 정정's result (#144, 144-17); null when the market has none. */
    correctedResult: marketResultSchema.nullable(),
  })
  .meta({ id: 'MySettlement' });
export type MySettlement = z.infer<typeof mySettlementSchema>;

/**
 * `GET /me/settlements` (no `.meta`: query DTO): newest payout first, one market's when named,
 * those paid within `period`.
 */
export const mySettlementsQuerySchema = cursorQuerySchema.extend({
  marketId: uuidParamSchema.optional(),
  period: recentPeriodSchema.optional(),
});
export type MySettlementsQuery = z.infer<typeof mySettlementsQuerySchema>;

/**
 * 최근 체결 한 건, public and anonymous (ADR-0107 결정 6 '남은 것'의 #60 3·6·17·20항, ADR-0116):
 * the contract, the fill's price in it, its YES value (#177 11·15항), the quantity, the amount (#177
 * 12항: the market's `volumeCoin` is the sum of these) and the server time. No account, order id,
 * taker direction, account type or kind (ADR-0107 결정 5 '#179·#119'). `id` is a bigserial as a
 * decimal string, the `market:trade` key. Built by `publicFill` only.
 */
export const fillSchema = z
  .object({
    id: z.string(),
    outcome: outcomeSchema,
    priceCoin: priceSchema,
    yesPriceCoin: priceSchema,
    qty: countSchema,
    amountCoin: coinAmountSchema,
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'Fill' });
export type Fill = z.infer<typeof fillSchema>;

/** What a public fill is made of: a `fills` row (@buddha/db `FillRow`) satisfies it. */
export interface PublicFillFacts {
  readonly id: number | bigint | string;
  /** Exact bigserial projected beside the legacy number by the order intake. */
  readonly idText?: string;
  readonly outcome: Outcome;
  readonly priceCoin: number;
  readonly yesPriceCoin: number;
  readonly qty: number;
  readonly amountCoin: bigint;
  readonly createdAt: Date;
}

/**
 * The one public shape of a fill, for `GET /markets/:id/fills` and `market:trade`
 * (`marketTradeEvent`): it picks its fields one by one, so an owner, an order or an account type
 * on the input never leaves.
 */
export function publicFill(fill: PublicFillFacts): Fill {
  return {
    id: fill.idText ?? String(fill.id),
    outcome: fill.outcome,
    priceCoin: fill.priceCoin,
    yesPriceCoin: fill.yesPriceCoin,
    qty: fill.qty,
    amountCoin: serializeCoinAmount(fill.amountCoin),
    createdAt: fill.createdAt.toISOString(),
  };
}

export const positionSchema = z
  .object({
    marketId: z.uuid(),
    marketSlug: z.string(),
    marketTitle: z.string(),
    marketStatus: marketStatusSchema,
    /** The market's `lastPrice`: null until its first fill. */
    marketLastPrice: priceSchema.nullable(),
    /**
     * The market's `lastFillAt` (#67, ADR-0142; ADR-0116 결정 16 left it to #67): the server time
     * of the fill `marketLastPrice` is, which a holding row shows as '최근 체결 <절대 시각>' (F3).
     * `marketLastPrice` and `marketLastFillAt` are null together (DB CHECK
     * `markets_last_fill_at_check`). This and the two below are public market values.
     */
    marketLastFillAt: z.iso.datetime().nullable(),
    /**
     * The market's `tradeCount` (`Market.tradeCount`, `applyTick`'s key): what orders the
     * price-and-time pair against a live market row (A-M4-33, ADR-0142) — a live row read before
     * the first fill never covers a holding's real price with '체결 없음'.
     */
    marketTradeCount: countSchema,
    /**
     * The market's `statusEventId` (`Market.statusEventId`, ADR-0112 left the position's to #67):
     * the ordering key a holding's status is compared on against a live row (`statusSupersedes`).
     * Null only for a row written outside the transition paths (a test factory).
     */
    marketStatusEventId: z.string().nullable(),
    /** The market's result type (YES·NO·VOID); null before a judgement and when cancelled. */
    resolvedResult: marketResultSchema.nullable(),
    outcome: outcomeSchema,
    qty: countSchema,
    costBasisCoin: coinAmountSchema,
    realizedPnlCoin: coinAmountSchema,
    settled: z.boolean(),
    /** The row's write count (1 on first buy); `user:position` events carry the same key. */
    version: z.number().int().min(1),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'Position' });
export type Position = z.infer<typeof positionSchema>;

/** open = not yet settled (qty may be 0: the row still carries realised PnL); settled = settled. */
export const POSITION_STATUSES = ['open', 'settled'] as const;
export type PositionStatus = (typeof POSITION_STATUSES)[number];
export const positionStatusSchema = z.enum(POSITION_STATUSES);

/** `GET /me/positions` (no `.meta`: query DTO). Omitted status = every row. */
export const positionsQuerySchema = z.object({ status: positionStatusSchema.optional() });
export type PositionsQuery = z.infer<typeof positionsQuerySchema>;

// ---- the public book, quotes and the sellable figures (#179) -------------------------
/** One price level: its price in the contract and the quantity resting there, summed. */
export const orderBookLevelSchema = z
  .object({ priceCoin: priceSchema, qty: z.number().int().min(1) })
  .meta({ id: 'OrderBookLevel' });
export type OrderBookLevel = z.infer<typeof orderBookLevelSchema>;

/**
 * One contract's book (#177 4항, N02 §2·§5): `asks` what a buyer meets — the direct sells and the
 * converted buys of the other outcome merged into one quantity per price, cheapest first — and
 * `bids` what a seller meets, the direct buys only, highest first. Every level (at most 99 per
 * side; the screen's depth is #122's). `bestAskCoin`/`bestBidCoin` null is '호가 없음'.
 */
export const orderBookContractSchema = z
  .object({
    outcome: outcomeSchema,
    asks: z.array(orderBookLevelSchema).max(PRICE_MAX),
    bids: z.array(orderBookLevelSchema).max(PRICE_MAX),
    bestAskCoin: priceSchema.nullable(),
    bestBidCoin: priceSchema.nullable(),
  })
  .meta({ id: 'OrderBookContract' });
export type OrderBookContract = z.infer<typeof orderBookContractSchema>;

/**
 * `GET /markets/:id/book` (#179, public: the same for every caller): both contracts, YES then NO,
 * price and summed quantity only — no order, account, account type, bot split or order count
 * (ADR-0107 결정 5 '#179·#119'). A market that takes no order now (`marketTradingRejectReason`:
 * 개장 전, 일시 중단, 마감) shows empty sides with the reason: its resting orders, a ledger hold's locked
 * ones among them, cannot trade (ADR-0114).
 */
export const orderBookSchema = z
  .object({
    marketId: z.uuid(),
    /** DB transaction start, before the snapshot. Windows may overlap even on distinct reads. */
    readStartedAt: z.iso.datetime().optional(),
    /** DB clock used for this read's close and expiry checks. Absent on earlier servers. */
    asOf: z.iso.datetime().optional(),
    marketRejectReason: z.enum(MARKET_STATUS_REJECT_REASONS).nullable(),
    contracts: z.array(orderBookContractSchema).length(2),
  })
  .meta({ id: 'OrderBook' });
export type OrderBook = z.infer<typeof orderBookSchema>;

/**
 * The public book of a market from its trading facts and its live book (#179): every level when
 * it takes orders now, empty sides with the reason otherwise (ADR-0114 결정 2) — by the intake's
 * own check (`marketTradingRejectReason`), so an OPEN market past its `close_at` (#120) shows an
 * empty book as the quote and the order are refused. RangeError for a DRAFT or REVIEW market (the
 * caller answers NOT_FOUND) or a malformed book.
 */
export function orderBookOf(
  marketId: string,
  market: MarketTradingFacts,
  book: readonly BookOrder[],
  risk?: BotMatchSnapshot | null,
): OrderBook {
  const reason = marketTradingRejectReason(market);
  const depth: ContractDepth[] = bookDepth(
    reason === null ? book : [],
    reason === null ? risk : null,
  );
  return {
    marketId,
    marketRejectReason: reason,
    contracts: depth.map((contract) => ({
      outcome: contract.outcome,
      asks: contract.asks.map((level) => ({ priceCoin: level.priceCoin, qty: level.qty })),
      bids: contract.bids.map((level) => ({ priceCoin: level.priceCoin, qty: level.qty })),
      bestAskCoin: contract.bestAskCoin,
      bestBidCoin: contract.bestBidCoin,
    })),
  };
}

/**
 * A quote (#179; `POST /markets/:id/quote`, public, and each holding's `Sellable.quote`): the
 * intake's walk on the book as it stands, in the `Order`'s names where it has the field —
 * `protectedLimitPriceCoin` the 최대 매수 단가 or 최소 매도 단가 (#177 2항: send it as the order's
 * limit), `filledQty` contracts filling at once for `filledAmountCoin` (paid by a buy, received
 * by a sell; the average is the one over the other, #177 12항, with none at 0 — its rounding and
 * place are #60·#66's), what is left (`remainingQty`, the matcher's qty − filledQty: a GTC's
 * resting part, an IOC's cancelled rest, all of a refused one — not `Order.cancelledQty`, which
 * stays 0 while a GTC rests and for a rejection; or a budget's `unspentCoin`), a buy's
 * `maxSpendCoin` (the intake's whole lock: limit × qty, or the budget), the fee (always 0, #73
 * 15항), why the walk stopped (null when the market's status refused the order) and the state the
 * order would end its intake in with its reason (IOC: the rest cancelled; GTC: it rests at its
 * limit). Never a fill row, a resting order, the reference or the width (ADR-0111 결과 '#179').
 * No payout: VOID and each result's are `CONTRACT_TERMS` (#66).
 */
export const orderQuoteSchema = z
  .object({
    protectedLimitPriceCoin: priceSchema,
    filledQty: countSchema,
    filledAmountCoin: coinAmountSchema,
    remainingQty: countSchema.nullable(),
    unspentCoin: coinAmountSchema.nullable(),
    maxSpendCoin: coinAmountSchema.nullable(),
    feeCoin: z.literal('0'),
    stop: z.enum(MATCH_STOPS).nullable(),
    status: orderStatusSchema,
    rejectReason: orderRejectReasonSchema.nullable(),
    cancelReason: orderCancelReasonSchema.nullable(),
  })
  .meta({ id: 'OrderQuote' });
export type OrderQuote = z.infer<typeof orderQuoteSchema>;

/** A quote's figures on the wire (`OrderQuote`): Coin as strings and the fee 0. */
export function orderQuoteOf(figures: OrderQuoteFigures): OrderQuote {
  const coin = (value: bigint | null) => (value === null ? null : serializeCoinAmount(value));
  return {
    protectedLimitPriceCoin: figures.protectedLimitPriceCoin,
    filledQty: figures.filledQty,
    filledAmountCoin: serializeCoinAmount(figures.filledAmountCoin),
    remainingQty: figures.remainingQty,
    unspentCoin: coin(figures.unspentCoin),
    maxSpendCoin: coin(figures.maxSpendCoin),
    feeCoin: '0',
    stop: figures.stop,
    status: figures.status,
    rejectReason: figures.rejectReason,
    cancelReason: figures.cancelReason,
  };
}

/**
 * One contract of the caller's holding with its 매도 가능액 (#177 15항): what is held, the part in
 * resting sells (shown apart), the rest, and that rest quoted as an immediate sell with 가격 보호
 * (`quote`: null when nothing is unlocked or the market has no width; 'only part possible' is
 * `quote.filledQty < unlockedQty`).
 */
export const sellableContractSchema = z
  .object({
    outcome: outcomeSchema,
    qty: countSchema,
    restingSellQty: countSchema,
    unlockedQty: countSchema,
    quote: orderQuoteSchema.nullable(),
  })
  .meta({ id: 'SellableContract' });
export type SellableContract = z.infer<typeof sellableContractSchema>;

/**
 * `GET /me/markets/:id/sellable` (#179, owner only): both contracts, YES then NO, zeros when
 * nothing is held, so every caller's answer has one shape. The screen is #67's.
 */
export const sellableSchema = z
  .object({
    accountId: expectedAccountIdSchema,
    marketId: z.uuid(),
    contracts: z.array(sellableContractSchema).length(2),
  })
  .meta({ id: 'Sellable' });
export type Sellable = z.infer<typeof sellableSchema>;

/** One holding's sellable figures on the wire (`SellableContract`). */
export function sellableContractOf(figures: SellableFigures): SellableContract {
  return {
    outcome: figures.outcome,
    qty: figures.qty,
    restingSellQty: figures.restingSellQty,
    unlockedQty: figures.unlockedQty,
    quote: figures.quote === null ? null : orderQuoteOf(figures.quote),
  };
}

// ---- ticks --------------------------------------------------------------------------
/** An actual fill at every resolution (#451). Multiple fills can share a server millisecond. */
export const priceTickSchema = z
  .object({
    fillId: serialIdSchema,
    /** Contracts in this fill only, including when it is a bucket extremum. */
    quantity: z.number().int().positive(),
    ts: z.iso.datetime(),
    pYesBp: bpSchema,
    trigger: priceTickTriggerSchema,
  })
  .meta({ id: 'PriceTick' });
export type PriceTick = z.infer<typeof priceTickSchema>;

export const TICK_RESOLUTIONS = ['raw', '1m', '1h'] as const;
export type TickResolution = (typeof TICK_RESOLUTIONS)[number];
export const tickResolutionSchema = z.enum(TICK_RESOLUTIONS);

/** Relative ranges are limited to ten years. */
export const TICKS_WINDOW_SECONDS_MAX = 315_360_000;

/**
 * `GET /markets/:id/ticks` (no `.meta`: query DTO). `resolution` selects the minimum bucket width.
 *
 * `windowSeconds` is how a RELATIVE range is asked for — "the last day" — and it exists because
 * `from` cannot express one honestly. A client computing `from` from its own clock is naming an
 * INSTANT for a window whose other end the server closes on the database clock, so the two come
 * from different machines and the served span is wrong by the visitor's skew. The same principle
 * A-M4-23 settled for the close gate: ask the browser for a DURATION, which its clock measures
 * correctly, never for an instant to be compared against a server's.
 *
 * Mutually exclusive with `from`, so one request can never name its window twice.
 */
export const ticksQuerySchema = z
  .object({
    from: z.iso.datetime().optional(),
    to: z.iso.datetime().optional(),
    windowSeconds: z.coerce.number().int().positive().max(TICKS_WINDOW_SECONDS_MAX).optional(),
    resolution: tickResolutionSchema.default('raw'),
  })
  .refine((query) => query.from === undefined || query.windowSeconds === undefined, {
    message: 'from and windowSeconds are mutually exclusive',
    path: ['windowSeconds'],
  })
  .refine(
    // Compare instants, not strings: '…00Z' and '…00.000Z' are the same moment.
    (query) =>
      query.from === undefined ||
      query.to === undefined ||
      Date.parse(query.from) <= Date.parse(query.to),
    { message: 'from must not be after to', path: ['from'] },
  );
export type TicksQuery = z.infer<typeof ticksQuerySchema>;

/**
 * `GET /markets/:id/ticks` (PLAN 7.1, M4). An object, not a bare array, so the series says
 * what the server actually served: the stride it picked (`bucketSeconds` — a requested
 * resolution can widen to preserve the extrema within the point limit), the window it
 * covered (`from`/`to`, filled in by the server when a bound is omitted) and whether older
 * points inside that window were left out (`truncated`, Q-M3-8 (1)).
 *
 * Not `meta`: in this API `meta` is cursor pagination and nothing else (api/pagination.ts),
 * and a second meta shape would have to be threaded through ResponseEnvelopeInterceptor,
 * ApiPage and ApiData for one boolean — and could not carry `bucketSeconds`/`from`/`to`.
 */
export const priceSeriesSchema = z
  .object({
    /** The resolution the caller asked for, echoed. */
    resolution: tickResolutionSchema,
    /** The stride actually served, in seconds; 0 for `raw`. */
    bucketSeconds: z.number().int().min(0),
    /**
     * The window the answer describes; equals the request when both bounds were given. An
     * omitted `to` is the read instant while trading goes on and the instant trading ended
     * after it (`close_at`, or an early close's end; #64, ADR-0139).
     */
    from: z.iso.datetime(),
    to: z.iso.datetime(),
    /**
     * The database instant this answer was read at. An open window ends there (`asOf === to`);
     * a closed one ended before it (`asOf > to`): no fill can join it, so a client takes such
     * an answer whole instead of merging it with live points (ADR-0139). The detail page's
     * clock reads this, never `to`, which on an ended market is the end of trading.
     */
    asOf: z.iso.datetime(),
    /** Points older than the served ones exist inside the window but were left out. */
    truncated: z.boolean(),
    /**
     * The market's trade count when this answer was read (its fills: the raw points there are) —
     * the only field here that says what the answer CONTAINS rather than when it was written.
     *
     * A watermark for a LIVE window only, which is the window a client merging `market:tick`
     * events has. Ask for an explicit `to` and this is still the counter at answer time, not
     * the count as of that cutoff: the market row keeps no history, and deriving one from the
     * ticks would make the field mean something the row cannot confirm. A pinned window is
     * history, so nothing merges live events into it — but a client that treated this as an
     * as-of watermark there would over-report and drop events it should have taken.
     *
     * `to` cannot say it. A fill's tick is stamped with `clock_timestamp()` read INSIDE its
     * transaction, before its writes, so the instant is fixed several statements before the
     * row commits — and this route's own clock read takes no lock, so it
     * can pass that instant while the sampling snapshot still cannot see the row. The answer
     * then truthfully names a `to` LATER than a tick it truthfully omits, and no window can
     * tell the two apart. A client merging live `market:tick` events, which carry this same
     * counter, compares this instead.
     *
     * Read in the SAME snapshot as the points (#64, ADR-0139). A count read AFTER them could
     * claim a trade the points predate, and the client would then drop the live tick it is
     * holding, which is the failure this field exists to prevent. A count read BEFORE them
     * could lag a fill they hold, and the web's chart, which takes the row over a series of
     * the same count, then drew the row's older price over that fill.
     */
    tradeCount: z.number().int().min(0),
    /**
     * Ascending by `ts`, then numeric `fillId`; at most TICKS_MAX_POINTS (documented as maxItems only — nothing
     * validates a response at runtime; ApiData is an OpenAPI decorator).
     */
    points: z.array(priceTickSchema).max(TICKS_MAX_POINTS),
  })
  .meta({ id: 'PriceSeries' });
export type PriceSeries = z.infer<typeof priceSeriesSchema>;

// ---- events -------------------------------------------------------------------------
export const marketEventSchema = z
  .object({
    /** bigserial as a decimal string. */
    id: z.string(),
    type: marketEventTypeSchema,
    /** Admin user id, or null for system transitions (worker close/settling/finalize). */
    actorId: z.string().nullable(),
    /**
     * The status change the event made (#174): both set on a transition, only `toStatus` on
     * `created`, both null on an event that changes no status (`rules_edited`,
     * `open_rescheduled`, `rules_supplemented`, `judgement_corrected`,
     * `judgement_delay_recorded`, `price_protection_changed`).
     */
    fromStatus: marketStatusSchema.nullable(),
    toStatus: marketStatusSchema.nullable(),
    payload: z.unknown().nullable(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'MarketEvent' });
export type MarketEvent = z.infer<typeof marketEventSchema>;

// ---- admin --------------------------------------------------------------------------
/** One row of `market_settlement_steps` (ADR-0046), admin-only. */
export const adminSettlementStepSchema = z
  .object({
    step: settlementStepSchema,
    status: settlementStepStatusSchema,
    /** Attempts that ran to a commit or a rollback; 0 while the step has never run. */
    attempts: countSchema,
    completedAt: z.iso.datetime().nullable(),
    /** Message of the last failed attempt (≤ SETTLEMENT_STEP_ERROR_MAX); kept after a success. */
    lastError: z.string().nullable(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'AdminSettlementStep' });
export type AdminSettlementStep = z.infer<typeof adminSettlementStepSchema>;

/** Detail for `/admin/markets/:id`: the public shape plus author, exposure and settlement. */
export const adminMarketSchema = marketSchema
  .omit({ disputeWindowMinutes: true })
  .extend({
    liquidity: adminMarketLiquiditySchema,
    /**
     * 담당 관리자 (#401, ADR-0222; M15-D14): the stored one, else — on a market past its review that
     * stores none, one approved before #401 — its last review's approver (M15-D40, `source`); null
     * for none. With `liquidity` it is the §4.1 운영 설정. Admin-only: no member sees it.
     */
    assignedAdmin: adminMarketAssignedAdminSchema.nullable(),
    /**
     * 공개 준비 (#406, ADR-0228; N07 §4.4, M15-D12·D14): the '공개 보류' of a due SCHEDULED market
     * not open, with its reasons; the active '결과 선공개 의심' hold; the '공개 준비 경고'.
     * Admin-only: members see 개장 예정.
     */
    openReadiness: adminMarketOpenReadinessSchema,
    createdBy: z.string(),
    updatedAt: z.iso.datetime(),
    /** Σ positions.qty per outcome where settled = false. */
    openInterest: z.object({ yes: countSchema, no: countSchema }),
    /**
     * The settlement steps of a market (ADR-0046), in SETTLEMENT_STEPS order: one row per step
     * from the result's confirmation (`resolved`) on, empty before it and on a CANCELLED market.
     * A `settling` market whose step stays `failed` is what the admin's '정산 대기' badge points
     * at (ADR-0093 decision 1 item 14).
     */
    settlementSteps: z.array(adminSettlementStepSchema),
    /** Newest first, at most 100. */
    events: z.array(marketEventSchema),
    /**
     * What the open-items check finds missing (`missingOpenItems`, #17, #23, #22), in OPEN_ITEMS
     * order — on a draft, what the review submission (#78) refuses it for; in REVIEW, what the
     * approval refuses it for; empty once it may go on. The open (#21) does not check it again: the
     * approval was the last gate. Every status reports it, so a market whose category was hidden
     * after its approval shows that too, and so does one opened before #23 or #22 with its rule
     * items or times blank.
     */
    missingOpenItems: z.array(openItemSchema),
    /**
     * The 선행 마감 gap in minutes the check above holds the market to (#22, ADR-0098; #78,
     * ADR-0099): the one its lead close was last checked against (`markets.lead_close_gap_minutes`,
     * which the review submission stores, a 반려 or a 되돌리기 clears, or an open market's first
     * lead check; the open (#21) keeps it as it is) once there is one, else the release setting
     * `market.lead_close_gap`'s current reading; null while that is undecided and the market has
     * none. The admin screen recomputes which time rule is broken from it (`timeRuleViolations`).
     */
    leadCloseGapMinutes: z.number().int().min(0).nullable(),
    /**
     * The 가격 보호 폭 in ticks (#119, ADR-0112; ADR-0107 결정 1 #177 2항): the market's own
     * (`markets.price_protection_ticks` — copied from the release setting
     * `order.price_protection_ticks` at creation, filled at the review submission if it had none,
     * fixed from the review on but for the after-open change) once there is one, else for a draft
     * the setting's current reading; null while that is undecided and the market has none.
     */
    priceProtectionTicks: priceProtectionTicksSchema.nullable(),
    /**
     * 개설 검수 (#78, ADR-0099), in every status: the pending request, the creator and the editors
     * (a record — any one admin decides, ADR-0219), the same-condition markets and the 검수 기록.
     */
    review: adminMarketReviewSchema,
    generatedDraft: generatedDraftSchema.optional(),
    /**
     * The rule versions as the public detail lists them (newest first), each with who asked for it,
     * who made it, its approval request and its 정산 영향 검토 (#80, ADR-0101): the admin's form of
     * `Market.ruleVersions`, in its place.
     */
    ruleVersions: z.array(adminRuleVersionSchema),
    /**
     * 규칙 보충 (#80, ADR-0101), in every status: the waiting request and every request with how it
     * ended — one still waiting at the close is shown for its 반려 or 철회.
     */
    supplement: adminMarketSupplementSchema,
    /**
     * 거래 일시 중단 (#114, ADR-0102), in every status: every pause with how it ended, the
     * next-path request waiting and every request with how it ended — one still waiting at the
     * close is shown for its 반려 or 철회. The public judgingRecord has anonymous pause facts
     * (#24), without these pending requests and decision reasons (#173 item 13).
     */
    pause: adminMarketPauseStateSchema,
    /**
     * 시장 취소 (#20, ADR-0117), in every status: the `market_cancel` request waiting on a
     * SCHEDULED market and every request with how it ended — one still waiting once the market
     * opened or went back to a draft is shown for its 반려 or 철회. The public `Market` carries none
     * of it (#24 shows the cancel's reason).
     */
    cancel: adminMarketCancelStateSchema,
    /**
     * 판정 (#152, ADR-0103), in every status: the current judgement, the versions a 판정 정정
     * replaced (#176, ADR-0105), the registration waiting for another admin's approval — a first
     * judgement or a correction — and every registration with how it ended — one still waiting
     * once the market left the status it needs is shown for its 반려 or 철회 — and whether the
     * dispute window is undecided. The public judgingRecord has the approved versions and grounds,
     * without registrations, approval reasons or identities (#24, #173 item 13).
     */
    judgement: adminMarketJudgementStateSchema,
    /**
     * 판정 이의 (#175, ADR-0104), in every status: the current judgement version's disputes, the
     * oldest first, with who submitted and who decided them, and how many hold the confirmation
     * (an earlier version's, a correction replaced, are in 이의 접수's 처리됨 list, #176).
     * The public judgingRecord has counts, statuses and decision reasons (#24), without the
     * submitter, submission body or deciding operator (#173 item 13).
     */
    disputes: adminMarketDisputesSchema,
    /**
     * 판정 지연 기록 (#142, ADR-0106), in every status: every record of the market, the newest
     * first, with the status and judgement version it was made on, who made it and when, and
     * which one is current — none is edited or withdrawn (owner answer 2026-11-03 (4)). The
     * public `Market` carries the current one's reason and next review time in judgementDelay,
     * and those fields of every previous record in judgingRecord (#24), without recorder or
     * recording time (#173 item 13).
     */
    judgementDelays: z.array(adminJudgementDelaySchema),
    /**
     * 판정 오류 사건 (#144, ADR-0165), in every status: whether one is registrable and confirmable
     * now, the waiting one, the confirmed one (at most one, 144-14) and every registration with
     * how it ended. The public judgingRecord has the confirmed one's 판정 정정 (144-5, #173 item 13)
     * without identities or the reviewer's reason.
     */
    judgementIncident: adminMarketJudgementIncidentSchema,
  })
  .meta({ id: 'AdminMarket' });
export type AdminMarket = z.infer<typeof adminMarketSchema>;

/**
 * A slug is NFC-normalised before matching, then must fit MARKET_SLUG_PATTERN and must not be
 * something `uuidParamSchema` accepts — `GET /markets/:idOrSlug` tries the id first, so a
 * uuid-shaped slug could never be reached.
 */
export const marketSlugSchema = z
  .string()
  .normalize('NFC')
  .regex(MARKET_SLUG_PATTERN, 'only a-z, 0-9, Korean syllables and -, 3..80 characters')
  .refine((slug) => !uuidParamSchema.safeParse(slug).success, 'slug must not look like a uuid');

/**
 * The fields of a create and an edit: the version items as market-fields.ts declares them (the
 * title, the rule items and the times, #80), then the category, the tags, the image and the slug.
 *
 * The rule items (market-rules.ts, #23) are each optional and may be blank, null or empty: a draft
 * saves half-done and the open-items check names what is missing. A create without one starts it
 * blank (null for a nullable one); an edit without one keeps the stored value; null clears a
 * nullable one. A switch condition while the result has no fallback is refused ('no fallback
 * source'), the service's, on the stored values merged with the body.
 *
 * The time items (market-times.ts, #22, ADR-0098) are the same but the close, which a create
 * requires: each instant from STORABLE_INSTANT_MIN on, stored as entered. The service refuses a
 * write whose result breaks an order rule (`timeRuleViolations`, whole minutes) naming both ends;
 * the lead close (선행 마감) is the open-items check's, never refused on a draft.
 *
 * After the open the version items change by a supplement alone (#80, ADR-0101; ADR-0093 decision
 * 2 #172 item 14): an edit of an OPEN or PAUSED (#114) market that changes one is refused, one
 * detail per item (SUPPLEMENT_ONLY_WHILE_OPEN), while its category, tags and image stay editable.
 * A supplement holds the open market's rules (market-supplement.ts): RULES_REQUIRED for an item it
 * newly leaves missing, the close later only and never past the scheduled judgement, with the lead
 * close checked again, and the scheduled open and judgement fixed. Trading ends earlier than the
 * close only by a pause and an approved 조기 마감 (#114, market-pause.ts).
 */
const marketFields = {
  title: marketTitleSchema,
  ...ruleItemFields,
  /**
   * int4 column: an unbounded id would reach Postgres as an out-of-range parameter (500). One a new
   * market may be filed under (`categoryUnselectableReason`), refused naming the field otherwise.
   */
  categoryId: z.number().int().positive().max(INT4_MAX),
  /**
   * The whole set, in order (`marketTagsSchema`): a create without it makes a draft with none, an
   * edit without it keeps the stored ones, an edit with it replaces them. A name no tag has yet
   * makes the tag.
   */
  tags: marketTagsSchema.optional(),
  imageUrl: z
    .url({ protocol: /^https?$/ })
    .max(MARKET_IMAGE_URL_MAX)
    .nullish(),
  ...timeItemFields,
  /**
   * 담당 관리자 (#401, ADR-0222; M15-D14): an account that holds the admin role now, refused naming
   * the field otherwise (ASSIGNED_ADMIN_NOT_ADMIN). A draft's alone: a create without it makes a
   * draft with none, an edit without it keeps it, null clears it. Past the draft — REVIEW included
   * (#404) — it changes with a reason (`changeMarketAssignedAdminBodySchema`); an edit naming
   * another is refused (ASSIGNED_ADMIN_CHANGE_WITH_REASON). Not a version item: it makes no 내용
   * 버전 (M15-D10).
   */
  assignedAdminId: adminAccountIdSchema.nullish(),
  /** Omitted: the server derives one from the title (`slugify` + a random tag). */
  slug: marketSlugSchema.optional(),
};

/**
 * `POST /admin/markets` → a draft, as the admin on screen (`expectedAccountId`, ADR-0092 — every
 * admin write below names it too). The service is handed the fields alone: the account is checked
 * and dropped first, so the `created` event that keeps the body never holds it.
 */
export const createMarketBodySchema = z
  .object({ ...marketFields, expectedAccountId: expectedAccountIdSchema })
  .meta({ id: 'CreateMarketBody' });
export type CreateMarketBody = z.infer<typeof createMarketBodySchema>;

/**
 * `PATCH /admin/markets/:id`: which fields a status admits is the service's decision — a draft's
 * every field, an OPEN or PAUSED market's category, tags and image (its version items by a
 * supplement alone, `requestMarketSupplementBodySchema`, #80; PAUSED since #114, ADR-0102, #172
 * item 14). Since #404 (ADR-0226; M15-D10) a market in REVIEW takes a draft's every field but the
 * 담당 관리자 (its pending review stays) — a change of a 내용 버전 item or of the scheduled open with
 * a reason (REVIEW_CHANGE_REASON_REQUIRED) — and an approved SCHEDULED one takes its 내용 버전
 * items — the edit releases its approval first (SCHEDULED → REVIEW), with a reason and
 * `releaseApproval` — and its category, tags and image, which release nothing; its scheduled open
 * moves by `rescheduleMarketOpenBodySchema`, with a reason (SCHEDULED_OPEN_CHANGE_WITH_REASON),
 * and its slug stays. A seed 개장 예정 market takes none (ADR-0210). At least one field beside the
 * account, the reason and `releaseApproval`.
 */
export const updateMarketBodySchema = z
  .object(marketFields)
  .partial()
  .extend({
    /**
     * Why (#404, ADR-0226 I-10; ADR-0093 decision 3 '#78 검수 제출 뒤의 변경에는 사유가 필수'):
     * required of an edit in REVIEW that makes the next 내용 버전 or moves the scheduled open
     * (REVIEW_CHANGE_REASON_REQUIRED) and of one that releases an approved SCHEDULED market's
     * approval (RELEASE_REASON_REQUIRED), each on `reason`; kept with that release
     * (`approval_released`) and recorded in the edit's `market_update` whenever sent.
     */
    reason: approvalReasonSchema.optional(),
    /**
     * The screen said the save releases the approval (#404, ADR-0226 I-10), as the liquidity
     * setting's: required, true, of an edit that releases an approved SCHEDULED market's
     * approval — else refused on `releaseApproval` (RELEASE_REASON_REQUIRED) before anything is
     * written — so a form read while the market was in REVIEW, whose save names a reason too,
     * never releases an approval given meanwhile. Not read in another status.
     */
    releaseApproval: z.boolean().optional(),
    expectedAccountId: expectedAccountIdSchema,
  })
  .refine(
    ({ reason: _reason, releaseApproval: _release, ...fields }) => namesAFieldBesideAccount(fields),
    'at least one field is required',
  )
  .meta({ id: 'UpdateMarketBody' });
export type UpdateMarketBody = z.infer<typeof updateMarketBodySchema>;

/**
 * `GET /admin/markets` (no `.meta`: query DTO). Any status, DRAFT and REVIEW included; omitted =
 * all. `q` is a title search (a case-insensitive partial match, `%`·`_`·`\` literal; not the public
 * list's tag match), which the admin's 관련 시장 picker finds the market to link with (#65,
 * ADR-0068).
 */
export const adminMarketListQuerySchema = cursorQuerySchema.extend({
  status: marketStatusSchema.optional(),
  q: marketSearchTermSchema.optional(),
});
export type AdminMarketListQuery = z.infer<typeof adminMarketListQuerySchema>;

/**
 * Turns a Korean/ASCII title into a slug stem of at most MARKET_SLUG_STEM_MAX characters of
 * `[a-z0-9가-힣-]`: NFC, lower-case, runs of anything else become one '-', no leading or
 * trailing '-'. Empty when nothing survives (a title of emoji, say); the server then falls
 * back to `market-<tag>`. Hangul syllables are single UTF-16 units, so the cut is safe.
 */
export function slugify(title: string): string {
  const stem = title
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^a-z0-9가-힣]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MARKET_SLUG_STEM_MAX);
  return stem.replace(/-+$/, '');
}
