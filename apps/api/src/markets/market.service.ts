import { MarketRankingCursors } from './market-ranking-cursor.js';
import { Inject, Injectable } from '@nestjs/common';
import {
  DAY_AGO,
  activeMarketRecommendationSql,
  clockTimestamp,
  isPublicMarketStatusSql,
  marketPriceAt,
  marketTradingEndedAt,
  readPublicJudgementDelay,
  readPublicBestAsks,
  schema,
  type Db,
} from '@buddha/db';
import {
  ALL_MARKET_STATUSES,
  DISPUTE_WINDOW_SETTING,
  FILLS_RECENT_LIMIT,
  HOME_COMBINED_MARKET_LIMIT,
  HOME_CLOSING_LIMIT,
  HOME_SETTLED_LIMIT,
  TICKS_MAX_POINTS,
  TICKS_SCAN_MAX,
  isDisputeOpen,
  isDisputeUnderReview,
  isJudgementDelayed,
  isPreCloseMarketStatus,
  marketJudgementDelayOf,
  publicFill,
  serializeCoinAmount,
  tagKey,
  tickBucketSeconds,
  uuidParamSchema,
  type Category,
  type FeaturedMarkets,
  type Fill,
  type HomeMarkets,
  type HomeMarketsQuery,
  type JudgementDelayRecord,
  type Market,
  type MarketJudgingRecord,
  type MarketDisplayState,
  type MarketListQuery,
  type MarketRuleItems,
  type MarketRuleVersion,
  type MarketSummary,
  type MarketTimes,
  type PriceSeries,
  type PriceTick,
  type PublicSeries,
  type RepresentativeTheme,
  type TickBucketSeconds,
  type TicksQuery,
} from '@buddha/shared';
import {
  and,
  asc,
  desc,
  eq,
  exists,
  getTableColumns,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  lte,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { AppError } from '../common/errors/app-error.js';
import { DB } from '../infra/db/db.provider.js';
import { ReleaseSettingsService } from '../release-settings/release-settings.service.js';
import { type Page } from '../wallet/wallet.service.js';
import { marketOrder } from './market-order.js';
import { publicMarketSeries, publicRepresentativeTheme } from './market-theme.js';
import { readMarketSources, type MarketSources } from './market-sources.js';
import { readMarketJudgingRecord } from './market-judging-record.js';
import { readPublicRuleVersions } from './market-supplement.js';

export type MarketRow = typeof schema.markets.$inferSelect;

/** A legacy result with no judgement version must never borrow today's window.
 * The admin preview also includes drafts and markets still in review. */
export function usesCurrentDisputeWindow(
  row: Pick<MarketRow, 'judgementVersion' | 'resolvedResult' | 'status'>,
): boolean {
  return (
    row.judgementVersion === null &&
    row.resolvedResult === null &&
    (isPreCloseMarketStatus(row.status) || row.status === 'closed')
  );
}
/** The handle `db.transaction` hands its callback; @buddha/db exports no alias for it. */
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * One row of the bucketed tick query. `tsMs` is epoch millis as text, not a Date: drizzle's
 * node-postgres session installs its own timestamp parsers, so a raw `db.execute` never hands
 * back a Date (the same reason `clockTimestamp` reads the clock as millis, clock.ts).
 */
type SampledRow = {
  fillId: string;
  quantity: number;
  tsMs: string;
  pYesBp: number;
};

/**
 * Every point of the price history is a fill (#121, ADR-0116: the history is the `fills` rows,
 * ADR-0107 결정 1 #177 11항), so every point's trigger is a trade: the open's 50% and a judgement
 * are no point. `'resolve'` stays a reserved value nothing serves.
 */
const FILL_TRIGGER: PriceTick['trigger'] = 'trade';

/**
 * A fill's YES value as a point's basis points (`yes_price_coin × 100`, lossless: a YES value is
 * a whole Coin 1..99).
 */
const fillYesBp = sql<number>`${schema.fills.yesPriceCoin} * 100`;

/** The category half of every market read: the list card shows slug and name only. */
export interface CategoryRef {
  slug: string;
  nameKo: string;
}

type CardMarket = MarketRow & {
  representativeTheme: RepresentativeTheme | null;
  series: PublicSeries | null;
};

/** The market, its public representative and series, and its category (inner join). */
export const marketWithCategory = {
  market: {
    ...getTableColumns(schema.markets),
    representativeTheme: publicRepresentativeTheme(schema.markets.id),
    series: publicMarketSeries(schema.markets.id, schema.markets.status),
  },
  category: { slug: schema.categories.slug, nameKo: schema.categories.nameKo },
};

/**
 * What a market's status displays read of its row (`MarketDisplayState`, market-times.ts): the
 * status, the scheduled judgement, the current judgement's 이의 기한, the 판정 이의 holding it
 * (`dispute_hold_count`, the mirror the @buddha/db dispute helpers keep under the market lock;
 * #175, ADR-0104) and whether a 판정 정정 waits (`correction_pending`, the mirror the judgement
 * writes keep likewise; #176, ADR-0105) — every list's row carries them, so no list joins the
 * disputes or the approval requests.
 */
export function displayStateOf(
  row: Pick<
    MarketRow,
    'status' | 'scheduledJudgementAt' | 'disputeDeadline' | 'disputeHoldCount' | 'correctionPending'
  >,
): MarketDisplayState {
  return {
    status: row.status,
    scheduledJudgementAt: row.scheduledJudgementAt?.toISOString() ?? null,
    disputeDeadline: row.disputeDeadline?.toISOString() ?? null,
    disputeHoldCount: row.disputeHoldCount,
    correctionPending: row.correctionPending,
  };
}

/**
 * A market's card (PLAN 7.1). Its displays are read by `nowMs` — the API host's clock when the
 * answer is built, so no client clock decides them and the server-rendered page and the browser
 * read the same answer. Displays, not statuses: nothing is written at those instants, so unlike the
 * instants a write orders its rows by they need no database clock (clock.ts):
 * - `judgementDelayed` '판정 지연' (#22, ADR-0098; ADR-0093 decision 1 #173 items 11·12): a CLOSED
 *   market whose scheduled judgement has passed, or a PROVISIONAL one a 판정 이의 or a waiting 판정
 *   정정 still holds once its 이의 기한 has come (#175, ADR-0104, owner answer 2026-11-03; #176);
 * - `disputeUnderReview` '이의 검토 중' (#173 item 12): PROVISIONAL with a 판정 이의 holding it;
 * - `disputeOpen`: PROVISIONAL before its 이의 기한 — 판정 이의 are taken (#173 items 5·6);
 * - `judgementVersion` and `disputeDeadline`, the current judgement's, public since #175 (#173
 *   items 6·13: the deadline and the submission link are shown to anonymous visitors).
 */
export function toMarketSummary(
  row: CardMarket,
  category: CategoryRef,
  nowMs: number = Date.now(),
): MarketSummary {
  const display = displayStateOf(row);
  return {
    representativeTheme: row.representativeTheme,
    series: row.series,
    id: row.id,
    slug: row.slug,
    title: row.title,
    category,
    imageUrl: row.imageUrl,
    status: row.status,
    judgementDelayed: isJudgementDelayed(display, nowMs),
    disputeUnderReview: isDisputeUnderReview(display),
    lastPrice: row.lastPrice,
    lastFillAt: row.lastFillAt?.toISOString() ?? null,
    volumeCoin: serializeCoinAmount(row.volumeCoin),
    tradeCount: row.tradeCount,
    traderCount: row.traderCount,
    statsRevision: row.statsRevision.toString(),
    closeAt: row.closeAt.toISOString(),
    openAt: row.openAt?.toISOString() ?? null,
    // The detail's 예정 개장 시각 (`timesOf`), which the card draws while SCHEDULED (#61).
    scheduledOpenAt: row.scheduledOpenAt?.toISOString() ?? null,
    resolvedResult: row.resolvedResult,
    judgementVersion: row.judgementVersion,
    disputeDeadline: display.disputeDeadline,
    disputeOpen: isDisputeOpen(display, nowMs),
    // bigint column read in number mode; on the wire it is a decimal string like every other
    // serial key an event is ordered by (`supersedes`, realtime.ts).
    statusEventId: row.statusEventId === null ? null : String(row.statusEventId),
    createdAt: row.createdAt.toISOString(),
  };
}

/** Only the active label and its public slot. Never project staff or assignment ids. */
async function cardRecommendations(reader: Db | Tx, ids: string[], at?: Date) {
  if (!ids.length) return [];
  const { markets, marketRecommendations: r } = schema;
  return reader
    .select({
      marketId: r.marketId,
      statusEventId: sql<string | null>`${r.statusEventId}::text`,
      expiresAt: r.expiresAt,
      slot: r.slot,
    })
    .from(r)
    .innerJoin(markets, eq(markets.id, r.marketId))
    .where(and(inArray(r.marketId, ids), activeMarketRecommendationSql(at)));
}

/** Batched reads for retained public cards. Admin summaries and full details
 * do not use this projection. Keep ordering and watch flags. */
export async function withCardAsks<T extends MarketSummary>(
  reader: Db | Tx,
  items: T[],
  at?: Date,
): Promise<T[]> {
  const open = items.filter((item) => item.status === 'open').map((item) => item.id);
  const [prices, placements] = await Promise.all([
    readPublicBestAsks(reader, open, at),
    cardRecommendations(reader, open, at),
  ]);
  const byMarket = new Map(placements.map((row) => [row.marketId, row]));
  return items.map((item) => {
    const bestAsks = prices.get(item.id);
    const placement = byMarket.get(item.id);
    const card = bestAsks ? { ...item, bestAsks } : item;
    if (!placement || placement.statusEventId !== item.statusEventId) return card;
    return {
      ...card,
      operatorRecommendation: {
        expiresAt: placement.expiresAt.toISOString(),
        slot: placement.slot,
      },
    };
  });
}

/**
 * A market's rule items (#23, ADR-0097) in RULE_ITEMS order, from its row and its `market_sources`
 * (`readMarketSources`): the DTO's, the open-items check's and the `rules_edited` record's one
 * reading of them. The event deadline is an ISO instant, as every instant on the wire.
 */
export function ruleItemsOf(row: MarketRow, sources: MarketSources): MarketRuleItems {
  return {
    description: row.description,
    backgroundLinks: row.backgroundLinks,
    yesExplanation: row.yesExplanation,
    noExplanation: row.noExplanation,
    yesCondition: row.yesCondition,
    noCondition: row.noCondition,
    eventDeadline: row.eventDeadline?.toISOString() ?? null,
    primarySource: sources.primarySource,
    fallbackSources: sources.fallbackSources,
    fallbackCondition: row.fallbackCondition,
    judgementAsOf: row.judgementAsOf,
    longDelayDays: row.longDelayDays,
    delayHandling: row.delayHandling,
  };
}

/**
 * A market's times beside its close (#22, ADR-0098; `marketTimesSchema`): each instant as ISO and
 * the judgement time zone as its IANA name, null for one not filled in — the announcement's null is
 * '없음'. The DTO's, the open-items check's, the snapshot's and the time rules' one reading of them.
 */
export function timesOf(row: MarketRow): MarketTimes {
  return {
    scheduledOpenAt: row.scheduledOpenAt?.toISOString() ?? null,
    scheduledAnnouncementAt: row.scheduledAnnouncementAt?.toISOString() ?? null,
    scheduledJudgementAt: row.scheduledJudgementAt?.toISOString() ?? null,
    judgementTimeZone: row.judgementTimeZone,
  };
}

/**
 * Public detail (PLAN 7.1): no author, exposure or settlement steps. `tags` are the market's
 * (`marketTagNames`) and `sources` its sources (`readMarketSources`) — the detail's alone, never a
 * card's (#17, #23): the rule items and the times (`timesOf`, #22) are public in every public
 * status, signed in or not (N02 §2, N03 §4). So are its current rule version and `ruleVersions`,
 * the history (#80, ADR-0101; `readPublicRuleVersions`, which names nobody), read by the caller in
 * the same snapshot as the row, and while the market reads '판정 지연' its current 판정 지연 기록
 * (#142, ADR-0106; `judgementDelay`, `marketJudgementDelayOf`): `judgementDelays` are the market's
 * records the newest first, read likewise — the public detail's one current record
 * (`readPublicJudgementDelay`, which names nobody and carries no record time), the admin detail's
 * every record (`readJudgementDelays`). Every display is read at ONE `nowMs`, the card's flags
 * (`toMarketSummary`) and the record's '갱신 대기' alike, so `judgementDelayed` and
 * `judgementDelay` never disagree. `lastPrice24hAgo` is the 시장가격 a day before the answer
 * (`marketPriceAt` at `DAY_AGO`, #121, ADR-0116), read by the caller in the same snapshot as the
 * row: the change badge's baseline, null when no fill came by then, whatever the status.
 */
export function toMarket(
  row: CardMarket,
  category: CategoryRef,
  tags: string[],
  sources: MarketSources,
  ruleVersions: MarketRuleVersion[],
  judgementDelays: readonly JudgementDelayRecord[],
  lastPrice24hAgo: number | null,
  judgingRecord: MarketJudgingRecord,
  nowMs: number = Date.now(),
): Market {
  return {
    ...toMarketSummary(row, category, nowMs),
    ...ruleItemsOf(row, sources),
    ...timesOf(row),
    tags,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    settledAt: row.settledAt?.toISOString() ?? null,
    ruleVersion: row.ruleVersion,
    ruleVersions,
    judgementDelay: marketJudgementDelayOf(
      judgementDelays,
      { ...displayStateOf(row), judgementVersion: row.judgementVersion },
      nowMs,
    ),
    lastPrice24hAgo,
    judgingRecord,
  };
}

/**
 * A market's tag names (#17, ADR-0093 decision 2 #172 item 2) in the order the operator entered
 * them (`market_tags.position`), each its tag's stored spelling — the one it was first made with.
 * Through `executor`, so a write answers with what it wrote.
 */
export async function marketTagNames(executor: Db | Tx, marketId: string): Promise<string[]> {
  const rows = await executor
    .select({ name: schema.tags.name })
    .from(schema.marketTags)
    .innerJoin(schema.tags, eq(schema.tags.id, schema.marketTags.tagId))
    .where(eq(schema.marketTags.marketId, marketId))
    .orderBy(asc(schema.marketTags.position));
  return rows.map((row) => row.name);
}

/**
 * The predicate of every public read of a market (ADR-0093 decision 1 item 12, #174): a status
 * users see (`PUBLIC_MARKET_STATUSES`), so DRAFT and REVIEW — the admin's alone — are on no list
 * and answer NOT_FOUND, the same as an id that does not exist. The detail, the list, the
 * discussion, the watchlist, the themes, the related markets and the proposals all filter by it.
 * The rule itself is packages/db's `isPublicMarketStatusSql`, which the visit writer
 * (`recordMarketVisit`, #151) applies over its own alias: one definition.
 */
export function isPublicMarket(): SQL {
  return isPublicMarketStatusSql(schema.markets.status);
}

/**
 * `%`, `_` and `\` in a search term are literal characters, not LIKE wildcards. The public list's
 * search and the admin list's (`MarketAdminService.list`) take the term the same way.
 */
export function likePattern(q: string): string {
  return `%${q.replaceAll(/[%_\\]/g, (m) => `\\${m}`)}%`;
}

/**
 * The public search (`GET /markets?q=`; ADR-0061 decision 1 item 14, ADR-0066, #17): a title
 * holding the term (`likePattern`, case-insensitive) or a tag named exactly the term — `tagKey`,
 * so case and the spaces around and inside it aside, as two tag names are one tag. Not a partial
 * tag match: the detail's tag links search for the tag's whole name. The tag half is a correlated
 * EXISTS on `market_tags_tag_id_market_id_idx` behind the unique `name_key`; the title half stays
 * a plain `ILIKE` with no index of its own (ADR-0066). The admin list's `q` is the title alone.
 */
export function matchesSearch(db: Db, q: string): SQL | undefined {
  const { markets, marketTags, tags } = schema;
  return or(
    ilike(markets.title, likePattern(q)),
    exists(
      db
        .select({ one: sql`1` })
        .from(marketTags)
        .innerJoin(tags, eq(tags.id, marketTags.tagId))
        .where(and(eq(marketTags.marketId, markets.id), eq(tags.nameKey, tagKey(q)))),
    ),
  );
}

/**
 * `?category=<slug>` on either level of the two-level tree: a top-level slug lists every
 * market filed under any of its sub-categories (and under itself, should an admin file one
 * there), a leaf slug lists its own. A predicate on `markets.category_id` rather than a second
 * join on the aliased parent row, so the card query keeps the exact shape the M3 keyset tests
 * pin and `markets_category_id_status_idx` still applies; the inner selects touch a table of
 * ~30 rows. An unknown slug resolves to an empty set, which is the empty page it always was.
 *
 * A function rather than a method because `GET /me/watchlist` filters by the same resolution
 * (ADR-0064): the 관심 시장 toggle of the home (#63) combines with a category, and the two lists
 * must agree on what a category holds.
 */
export function inCategory(db: Db | Tx, slug: string) {
  const { markets, categories } = schema;
  const named = db.select({ id: categories.id }).from(categories).where(eq(categories.slug, slug));
  return inArray(
    markets.categoryId,
    db
      .select({ id: categories.id })
      .from(categories)
      .where(or(eq(categories.slug, slug), inArray(categories.parentId, named))),
  );
}

/**
 * Public market reads (PLAN 5.2, 7.1; M3). A DRAFT or REVIEW market is invisible on every public
 * route (`isPublicMarket`) — the list never returns one and the detail, fills and ticks routes
 * answer NOT_FOUND for one, the same as for an id that does not exist: only admins know it
 * exists. A SCHEDULED market is public before it opens (ADR-0093 decision 1 item 12).
 */
@Injectable()
export class MarketService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly rankingCursors: MarketRankingCursors,
    private readonly settings: ReleaseSettingsService,
  ) {}

  /**
   * Keyset-paginated per order (`marketOrder`, market-order.ts — the one place the market orders
   * live, ADR-0065): 추천 joins its 24-hour volume laterally and pages on (window end, volume,
   * open time, id), 신규 on (open time, id), 마감 임박 on (close time, id) — or, when the list can
   * hold a closed market, on (not closed yet first, signed close time, id). A cursor that does not
   * decode for the order serves the first page rather than a 500 (see decodeKeyset).
   *
   * `status=all` is every public status (the search screen's '모든 상태', ADR-0066; CANCELLED
   * included, ADR-0093 decision 3): DRAFT and REVIEW are still never listed. The search
   * (`matchesSearch`) is a title partial match — a plain `ILIKE` over the candidate rows, with no
   * index of its own (ADR-0066 says why): the sort reads every candidate anyway — or a tag exact
   * match (#17).
   */
  async list(query: MarketListQuery): Promise<Page<MarketSummary>> {
    if (query.ids !== undefined)
      return { items: await this.listByIds(query.ids), nextCursor: null };
    const { markets, categories } = schema;
    const { limit } = query;
    const order = marketOrder(
      this.db,
      query.sort,
      query.cursor,
      query.status,
      this.rankingCursors.codec,
      query.tradableOnly
        ? JSON.stringify(['tradable', query.category ?? null, query.q ?? null])
        : undefined,
    );
    const filters = [
      query.status === ALL_MARKET_STATUSES ? isPublicMarket() : eq(markets.status, query.status),
      query.tradableOnly ? gt(markets.closeAt, sql`statement_timestamp()`) : undefined,
      query.category ? inCategory(this.db, query.category) : undefined,
      query.q ? matchesSearch(this.db, query.q) : undefined,
    ];

    let select = this.db
      .select({ ...marketWithCategory, order: order.fields })
      .from(markets)
      .innerJoin(categories, eq(categories.id, markets.categoryId))
      .$dynamic();
    if (order.lateral) select = select.crossJoinLateral(order.lateral);
    const rows = await select
      .where(and(...filters, order.after))
      .orderBy(...order.orderBy)
      .limit(limit + 1);

    const hasMore = rows.length > limit;
    const kept = hasMore ? rows.slice(0, limit) : rows;
    const last = kept.at(-1);
    return {
      items: await withCardAsks(
        this.db,
        kept.map((row) => toMarketSummary(row.market, row.category)),
      ),
      nextCursor: hasMore && last ? order.cursorOf(last) : null,
    };
  }

  /**
   * `GET /markets?ids=` (#300, ADR-0147): the public markets among `ids`, in the order named, a
   * repeated id once — primary-key selection and one batch of asks, no order key
   * and no 24-hour volume. A draft, an in-review and an unknown id are all simply absent (never a
   * NOT_FOUND that would say one exists). Each row is `toMarketSummary` at one instant, so the
   * display flags (판정 지연, 이의 검토 중) of every row are read at the same `nowMs`.
   */
  async listByIds(ids: readonly string[]): Promise<MarketSummary[]> {
    const { markets, categories } = schema;
    const wanted = [...new Set(ids)];
    const rows = await this.db
      .select(marketWithCategory)
      .from(markets)
      .innerJoin(categories, eq(categories.id, markets.categoryId))
      .where(and(inArray(markets.id, wanted), isPublicMarket()));
    const nowMs = Date.now();
    const byId = new Map(rows.map((row) => [row.market.id, row]));
    return withCardAsks(
      this.db,
      wanted.flatMap((id) => {
        const row = byId.get(id);
        return row === undefined ? [] : [toMarketSummary(row.market, row.category, nowMs)];
      }),
    );
  }

  /** Select assignments and their public contents in the same statement. */
  private featuredRows(reader: Db | Tx, at?: Date) {
    const { markets, categories, marketRecommendations: r } = schema;
    return reader
      .select({ ...marketWithCategory, slot: r.slot, expiresAt: r.expiresAt })
      .from(r)
      .innerJoin(markets, eq(markets.id, r.marketId))
      .innerJoin(categories, eq(categories.id, markets.categoryId))
      .where(and(isNotNull(r.slot), activeMarketRecommendationSql(at)))
      .orderBy(asc(r.slot))
      .limit(3);
  }

  async featured(): Promise<FeaturedMarkets> {
    const rows = await this.featuredRows(this.db);
    const nowMs = Date.now();
    const prices = await readPublicBestAsks(
      this.db,
      rows.map(({ market }) => market.id),
    );
    return {
      items: rows.map(({ market, category, expiresAt, slot }) => ({
        ...toMarketSummary(market, category, nowMs),
        operatorRecommendation: { slot, expiresAt: expiresAt.toISOString() },
        bestAsks: prices.get(market.id),
      })),
    };
  }

  /**
   * GET /home-markets (#456). A single read-only snapshot and database
   * instant govern the threshold, slot expiry, both windows and all asks.
   * The caller still pages the main list separately with tradableOnly=1.
   */
  home(query: HomeMarketsQuery): Promise<HomeMarkets> {
    return this.db.transaction(
      async (tx) => {
        const { markets, categories } = schema;
        const now = await clockTimestamp(tx);
        const day = 24 * 60 * 60 * 1000;
        const category = query.category ? inCategory(tx, query.category) : undefined;
        const tradable = and(category, eq(markets.status, 'open'), gt(markets.closeAt, now));
        // We only need to know if a seventh market exists in this scope.
        const [extra] = await tx
          .select({ id: markets.id })
          .from(markets)
          .where(tradable)
          .offset(HOME_COMBINED_MARKET_LIMIT)
          .limit(1);

        const featured = extra && !query.category ? await this.featuredRows(tx, now) : [];
        const cards = () =>
          tx
            .select(marketWithCategory)
            .from(markets)
            .innerJoin(categories, eq(categories.id, markets.categoryId));
        const closing = extra
          ? await cards()
              .where(
                and(
                  tradable,
                  lte(markets.closeAt, new Date(now.getTime() + day)),
                  featured.length
                    ? notInArray(
                        markets.id,
                        featured.map((row) => row.market.id),
                      )
                    : undefined,
                ),
              )
              .orderBy(asc(markets.closeAt), asc(markets.id))
              .limit(HOME_CLOSING_LIMIT)
          : [];
        const settled = await cards()
          .where(
            and(
              category,
              eq(markets.status, 'settled'),
              gte(markets.settledAt, new Date(now.getTime() - 7 * day)),
              lte(markets.settledAt, now),
            ),
          )
          .orderBy(desc(markets.settledAt), desc(markets.id))
          .limit(HOME_SETTLED_LIMIT);

        const summary = (row: { market: CardMarket; category: CategoryRef }) =>
          toMarketSummary(row.market, row.category, now.getTime());
        const live = await withCardAsks(tx, [...featured, ...closing].map(summary), now);
        return {
          featured: live.slice(0, featured.length),
          closing: live.slice(featured.length),
          settled: settled.map(summary),
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  /**
   * `GET /markets/:idOrSlug`: a uuid-shaped parameter is an id, anything else a slug (which
   * `marketSlugSchema` keeps from ever looking like a uuid). The slug is NFC-normalised like
   * the stored one, so a decomposed Korean URL still finds the market. The tags and the sources
   * are a statement each (#17, #23), and so are the rule versions (#80), the current 판정 지연
   * 기록 (#142) and the 시장가격 a day ago (#121): the detail alone carries them.
   */
  async getPublic(idOrSlug: string): Promise<Market> {
    const { markets, categories, marketJudgements } = schema;
    // The id branch goes through the schema's value, not just its verdict: lower-cased like
    // every request-supplied uuid (api/uuid.ts), so the row is read by its canonical id. The
    // slug arrives NFC from the route schema already and is normalised again below, so the
    // invariant holds for a caller that bypasses the pipe (an M4 subscription, say).
    const parsedId = uuidParamSchema.safeParse(idOrSlug);
    // One read-only REPEATABLE READ snapshot (Codex review of #78): a SCHEDULED market can go back
    // to a draft (#78's 되돌리기), so the public check and the tags and sources read after it must
    // describe one version — else a revert and a draft edit committing between them would answer
    // 200 with the draft's new tags and sources. The rule versions too (#80): a supplement
    // approved between the reads would otherwise pair the old text with the new history. And the
    // delay record (#142): the current one as of the row, never a newer record beside an older
    // status, reason or '판정 지연' reading. And the price a day ago (#121): never a fill newer
    // than the row's `last_price` beside it.
    return this.db.transaction(
      async (tx) => {
        const [row] = await tx
          .select({
            ...marketWithCategory,
            publishedWindow: marketJudgements.disputeWindowMinutes,
          })
          .from(markets)
          .innerJoin(categories, eq(categories.id, markets.categoryId))
          .leftJoin(
            marketJudgements,
            and(
              eq(marketJudgements.marketId, markets.id),
              eq(marketJudgements.version, markets.judgementVersion),
            ),
          )
          .where(
            and(
              parsedId.success
                ? eq(markets.id, parsedId.data)
                : eq(markets.slug, idOrSlug.normalize('NFC')),
              isPublicMarket(),
            ),
          )
          .limit(1);
        if (!row) throw new AppError('NOT_FOUND', { message: 'Market not found' });
        // #460: use the same transaction as the public check. Never reconstruct a missing
        // historical window (including pre-#152 results) from today's release setting.
        let disputeWindowMinutes = row.publishedWindow;
        if (usesCurrentDisputeWindow(row.market)) {
          const reading = await this.settings.get(DISPUTE_WINDOW_SETTING, tx);
          disputeWindowMinutes = reading.status === 'undecided' ? null : reading.value;
        }
        const tags = await marketTagNames(tx, row.market.id);
        const sources = await readMarketSources(tx, row.market.id);
        const ruleVersions = await readPublicRuleVersions(tx, row.market.id);
        const delay = await readPublicJudgementDelay(tx, row.market);
        const lastPrice24hAgo = await marketPriceAt(tx, row.market.id, DAY_AGO);
        const detail = toMarket(
          row.market,
          row.category,
          tags,
          sources,
          ruleVersions,
          delay === null ? [] : [delay],
          lastPrice24hAgo,
          await readMarketJudgingRecord(tx, row.market),
        );
        return { ...detail, disputeWindowMinutes };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  /**
   * The market row for a public sub-resource (fills, ticks, related markets, themes): NOT_FOUND
   * for an unknown id and for a DRAFT or REVIEW market alike — with the database clock read in
   * the same statement, so a window the caller left open ends on the clock fills are stamped with
   * and not the API host's, at no extra round trip (clock.ts, A-M3-16). Epoch millis as text, like
   * `clockTimestamp`: no driver-side date parser is involved.
   */
  async requirePublicAt(
    marketId: string,
    executor: Db | Tx = this.db,
  ): Promise<{ market: MarketRow; now: Date }> {
    const [row] = await executor
      .select({
        market: schema.markets,
        nowMs: sql<string>`(extract(epoch FROM clock_timestamp()) * 1000)::bigint::text`,
      })
      .from(schema.markets)
      .where(and(eq(schema.markets.id, marketId), isPublicMarket()))
      .limit(1);
    if (!row) throw new AppError('NOT_FOUND', { message: 'Market not found' });
    const ms = Number(row.nowMs);
    if (!Number.isSafeInteger(ms)) {
      throw new AppError('INTERNAL', { message: 'clock_timestamp() returned no value' });
    }
    return { market: row.market, now: new Date(ms) };
  }

  async requirePublic(marketId: string): Promise<MarketRow> {
    return (await this.requirePublicAt(marketId)).market;
  }

  /**
   * 최근 체결: the newest FILLS_RECENT_LIMIT fills, anonymous (PLAN 7.1; ADR-0107 결정 6 '남은
   * 것'의 #60 3·6·17·20항): `publicFill`, the one shape `market:trade` carries too — the contract, its
   * price, the YES value, qty, amount and time; no owner, order, taker direction or account type. A
   * backward walk of `fills_market_id_created_at_id_idx` (#121).
   */
  async listFills(marketId: string): Promise<Fill[]> {
    await this.requirePublic(marketId);
    const rows = await this.db
      .select({
        id: sql<string>`${schema.fills.id}::text`,
        outcome: schema.fills.outcome,
        priceCoin: schema.fills.priceCoin,
        yesPriceCoin: schema.fills.yesPriceCoin,
        qty: schema.fills.qty,
        amountCoin: schema.fills.amountCoin,
        createdAt: schema.fills.createdAt,
      })
      .from(schema.fills)
      .where(eq(schema.fills.marketId, marketId))
      .orderBy(desc(schema.fills.createdAt), desc(schema.fills.id))
      .limit(FILLS_RECENT_LIMIT);
    return rows.map(publicFill);
  }

  /**
   * Price history for the chart (PLAN 7.1, 11.4). At most TICKS_MAX_POINTS points, ascending.
   *
   * The points are the market's fills (#121, ADR-0116): each one's YES value at its server time,
   * read off `fills_market_id_created_at_id_idx` — the key shape `price_ticks` had (0010), which
   * nothing reads or writes any more.
   *
   * `raw` preserves the endpoints and extrema among the newest TICKS_SCAN_MAX
   * rows (A-M3-20) and fills out the sample by the newest-anchored stride (A-M3-25).
   * `truncated` reports whether older fills in the range fell beyond that limit.
   *
   * `1m`/`1h` keep first, minimum, maximum and last actual fills from each UTC
   * bucket. The stride widens so all four can fit, even with partial buckets
   * at both ends. Empty buckets contribute nothing (#451).
   */
  async listTicks(marketId: string, query: TicksQuery): Promise<PriceSeries> {
    // One read-only REPEATABLE READ snapshot (#64 review, ADR-0139 결정 2-6): `tradeCount` and
    // the points must describe the same fills. A fill committing between two snapshots was in
    // the points and not the counter, and the web then drew the row's older price over it.
    return this.db.transaction((tx) => this.readTicks(tx, marketId, query), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
  }

  /** `listTicks` inside its snapshot: every statement reads through `tx`. */
  private async readTicks(tx: Tx, marketId: string, query: TicksQuery): Promise<PriceSeries> {
    // The row and the DB clock in one statement, as every public sub-resource reads them: the
    // window's open end is `now` as the database sees it and its start defaults to the
    // market's own opening, so no probe query is needed. `clock_timestamp()` is read after the
    // snapshot is taken, so every fill it sees has `created_at` (its tx's `now()`) <= `now`.
    const { market, now } = await this.requirePublicAt(marketId, tx);
    // Close the window first, then clamp its start DOWN to it. `ticksQuerySchema` only orders
    // the two bounds when both are given, so a defaulted one can still invert the window — a
    // `to` older than the market's opening (a client paging backwards through history), or a
    // `from` from a clock running fast against an omitted `to`. Restoring the invariant by
    // moving `to` up instead could serve a fill after the requested cutoff.
    //
    // An omitted `to` is `now` while trading goes on and the instant it ended after (#64,
    // ADR-0139; ADR-0135 C4): `close_at`, or an early close's `ended_at` — so `windowSeconds`
    // counts back from the end and a default window is 개장~실제 거래 종료. A `to` the caller
    // named is kept. `asOf` below stays `now`, which is how a client tells the window closed.
    const endedAt = query.to ? null : await marketTradingEndedAt(tx, market, now);
    const to = new Date(query.to ? Date.parse(query.to) : (endedAt ?? now).getTime());
    // A RELATIVE range is opened from `to` — the DATABASE's own instant — so the window a client
    // asked for is the window it gets whatever its clock says. `from` names an absolute instant
    // and is kept for a caller that really means one; a client deriving it from `Date.now()` was
    // measuring one end of the window on its machine and the other on this one, and the span came
    // out wrong by the skew (A-M4-35). The two are mutually exclusive at the schema.
    const requestedFrom = query.from
      ? new Date(query.from)
      : query.windowSeconds !== undefined
        ? new Date(to.getTime() - query.windowSeconds * 1_000)
        : (market.openAt ?? market.createdAt);
    const from = new Date(Math.min(requestedFrom.getTime(), to.getTime()));
    // Both paths filter explicit and relative starts. Raw preserves the
    // historical behavior with no lower bound when neither is supplied.
    const filterFrom =
      query.from !== undefined
        ? new Date(query.from)
        : query.windowSeconds !== undefined
          ? from
          : undefined;
    const bucketSeconds = tickBucketSeconds(query.resolution, to.getTime() - from.getTime());
    if (bucketSeconds === 0) {
      return this.rawSeries(
        tx,
        marketId,
        query.resolution,
        filterFrom,
        from,
        to,
        market.tradeCount,
        now,
      );
    }
    return {
      resolution: query.resolution,
      bucketSeconds,
      from: from.toISOString(),
      to: to.toISOString(),
      truncated: false,
      tradeCount: market.tradeCount,
      asOf: now.toISOString(),
      // An explicit future start with an omitted end collapses the echoed
      // range to now but must still exclude every fill before that start.
      points: await this.sampleTicks(tx, marketId, filterFrom ?? from, to, bucketSeconds),
    };
  }

  private async sampleTicks(
    tx: Tx,
    marketId: string,
    from: Date,
    to: Date,
    bucketSeconds: TickBucketSeconds,
  ): Promise<PriceTick[]> {
    // Read all in-range fills once; applying the raw scan cap would lose older
    // extremes. PostgreSQL compares arrays lexicographically. Each bucket needs
    // just four fixed-size aggregate states, independent of its fill count.
    // Ties on price choose the earliest (millisecond, numeric id) in both
    // directions. The ID lookup restores quantity from the very same fill.
    const result = await tx.execute<SampledRow>(sql`
      with history as (
        select id, yes_price_coin,
               (extract(epoch from created_at) * 1000)::bigint as ms,
               date_bin(make_interval(secs => ${bucketSeconds}::double precision),
                        created_at, timestamptz '1970-01-01 00:00:00+00') as bucket
        from fills
        where market_id = ${marketId}::uuid
          and created_at >= ${from.toISOString()}::timestamptz
          and created_at <= ${to.toISOString()}::timestamptz
      ), picked as (
        select distinct unnest(array[
          (min(array[ms, id]))[2],
          (min(array[yes_price_coin, ms, id]))[3],
          (min(array[-yes_price_coin, ms, id]))[3],
          (max(array[ms, id]))[2]
        ]) as id
        from history
        group by bucket
      )
      select f.id::text as "fillId", f.qty as quantity,
             (extract(epoch from f.created_at) * 1000)::bigint::text as "tsMs",
             f.yes_price_coin * 100 as "pYesBp"
      from picked join fills f on f.id = picked.id
      order by f.created_at, f.id
    `);
    return result.rows.map((row) => ({
      fillId: row.fillId,
      quantity: row.quantity,
      ts: new Date(Number(row.tsMs)).toISOString(),
      pYesBp: row.pYesBp,
      trigger: FILL_TRIGGER,
    }));
  }

  /**
   * `resolution=raw`: apply the window functions to the newest TICKS_SCAN_MAX
   * fills of the range, via a bounded backward scan on (market_id, created_at, id).
   * Keep every fill up to TICKS_MAX_POINTS. Beyond it, pin the first, low, high
   * and last of the scanned fills (#451) and take the remaining points from
   * the regular grid walking back from the newest fill. If the pins are off
   * that grid, the oldest unpinned samples give way to keep the cap exact.
   *
   * The WHERE floors on the window the CALLER named — `filterFrom`, which is `query.from` or the
   * instant `windowSeconds` counts back from — and never on a defaulted one, so a defaulted
   * `from` describes what the answer covers while a requested one bounds it. `listTicks` decides
   * which is which; taking `filterFrom` as a parameter rather than re-reading `query` is what
   * stops this WHERE and the `truncated` probe below drifting apart from it again.
   */
  private async rawSeries(
    tx: Tx,
    marketId: string,
    resolution: TicksQuery['resolution'],
    filterFrom: Date | undefined,
    from: Date,
    to: Date,
    tradeCount: number,
    asOf: Date,
  ): Promise<PriceSeries> {
    const { fills } = schema;
    const recent = tx
      .select({
        id: fills.id,
        quantity: fills.qty,
        ts: fills.createdAt,
        pYesBp: fillYesBp.as('p_yes_bp'),
      })
      .from(fills)
      .where(
        and(
          eq(fills.marketId, marketId),
          filterFrom ? gte(fills.createdAt, filterFrom) : undefined,
          // The window's own end, not `query.to`. `listTicks` closes the window on the database
          // clock when the caller sends no `to`; filtering on the REQUEST let a trade answer
          // with `ts` past the `to` this response echoes, and past the `tradeCount` read with
          // it. The bucketed path filters on the same `to`.
          lte(fills.createdAt, to),
        ),
      )
      .orderBy(desc(fills.createdAt), desc(fills.id))
      .limit(TICKS_SCAN_MAX)
      .as('recent');
    // Use the same price tie-break as the time buckets, without sorting
    // this range twice more by price. The window ends at the raw scan cap.
    const ms = sql`(extract(epoch from ${recent.ts}) * 1000)::bigint`;
    const ranked = tx
      .select({
        id: recent.id,
        quantity: recent.quantity,
        ts: recent.ts,
        pYesBp: recent.pYesBp,
        rn: sql<number>`row_number() over (order by ${recent.ts}, ${recent.id})`.as('rn'),
        cnt: sql<number>`count(*) over ()`.as('cnt'),
        lowId: sql`(min(array[${recent.pYesBp}, ${ms}, ${recent.id}]) over ())[3]`.as('low_id'),
        highId: sql`(min(array[-${recent.pYesBp}, ${ms}, ${recent.id}]) over ())[3]`.as('high_id'),
      })
      .from(recent)
      .as('ranked');
    // `cnt` is cast, not the literal: a `${n}.0` would reach Postgres as `$1.0`.
    const stride = sql`greatest(1, ceil(${ranked.cnt}::numeric / ${TICKS_MAX_POINTS}))::bigint`;
    const pinned = sql`(${ranked.rn} in (1, ${ranked.cnt}) or ${ranked.id} in (${ranked.lowId}, ${ranked.highId}))`;
    const picked = tx
      .select({
        id: ranked.id,
        quantity: ranked.quantity,
        ts: ranked.ts,
        pYesBp: ranked.pYesBp,
        cnt: ranked.cnt,
      })
      .from(ranked)
      .where(sql`${pinned} or (${ranked.cnt} - ${ranked.rn}) % ${stride} = 0`)
      .orderBy(desc(pinned), desc(ranked.rn))
      .limit(TICKS_MAX_POINTS)
      .as('picked');
    const rows = await tx
      .select({
        fillId: sql<string>`${picked.id}::text`,
        quantity: picked.quantity,
        ts: picked.ts,
        pYesBp: picked.pYesBp,
        cnt: picked.cnt,
      })
      .from(picked)
      .orderBy(asc(picked.ts), asc(picked.id));
    const first = rows[0];
    // `cnt >= TICKS_SCAN_MAX` is the cheap pre-filter, not the answer: exactly at the cap the
    // range may hold nothing older. Confirm with one index descent, and only then — the extra
    // statement never runs on a market below the bound.
    const truncated =
      first !== undefined &&
      Number(first.cnt) >= TICKS_SCAN_MAX &&
      (await this.hasOlderFill(tx, marketId, first.ts, first.fillId, filterFrom));
    return {
      resolution,
      bucketSeconds: 0,
      from: from.toISOString(),
      to: to.toISOString(),
      truncated,
      // Handed down from `listTicks`, which read it beside `to` — see the bucketed return.
      tradeCount,
      asOf: asOf.toISOString(),
      points: rows.map((row) => ({
        fillId: row.fillId,
        quantity: row.quantity,
        ts: row.ts.toISOString(),
        pYesBp: row.pYesBp,
        trigger: FILL_TRIGGER,
      })),
    };
  }

  /**
   * Does a fill inside the requested range predate the first served point? One index probe on
   * (market_id, created_at, id) via a row comparison, which is why the served point's id is
   * carried: fills share their intake's instant, and `created_at <` alone would call such a pair
   * truncation.
   */
  private async hasOlderFill(
    tx: Tx,
    marketId: string,
    ts: Date,
    id: string,
    filterFrom: Date | undefined,
  ): Promise<boolean> {
    const { fills } = schema;
    const [row] = await tx
      .select({ one: sql<number>`1` })
      .from(fills)
      .where(
        and(
          eq(fills.marketId, marketId),
          sql`(${fills.createdAt}, ${fills.id}) < (${ts.toISOString()}::timestamptz, ${id}::bigint)`,
          filterFrom ? gte(fills.createdAt, filterFrom) : undefined,
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  /**
   * Active categories, both levels, flat: parents in display order, then their leaves in
   * theirs — `parent_id` NULLS FIRST puts every top-level row ahead of every leaf, and the leaf
   * order within a parent is `sort_order`. A client groups leaves under parents by `parentId`
   * (web `groupCategories`); a leaf whose parent an admin retired is left out here rather than
   * handed over as an orphan the tree could not place.
   */
  async listCategories(): Promise<Category[]> {
    const { categories } = schema;
    const activeParents = this.db
      .select({ id: categories.id })
      .from(categories)
      .where(and(eq(categories.isActive, true), sql`${categories.parentId} is null`));
    const rows = await this.db
      .select({
        id: categories.id,
        slug: categories.slug,
        nameKo: categories.nameKo,
        sortOrder: categories.sortOrder,
        parentId: categories.parentId,
      })
      .from(categories)
      .where(
        and(
          eq(categories.isActive, true),
          or(sql`${categories.parentId} is null`, inArray(categories.parentId, activeParents)),
        ),
      )
      .orderBy(
        sql`${categories.parentId} nulls first`,
        asc(categories.sortOrder),
        asc(categories.id),
      );
    return rows;
  }
}
