import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import {
  FILLS_RECENT_LIMIT,
  MARKET_SLUG_MAX,
  TICKS_MAX_POINTS,
  TICKS_SCAN_MAX,
  categorySchema,
  cursorQuerySchema,
  featuredMarketsSchema,
  homeMarketsQuerySchema,
  homeMarketsSchema,
  fillSchema,
  marketListQuerySchema,
  marketNewsItemSchema,
  marketSchema,
  marketSuggestionsSchema,
  marketSummarySchema,
  priceSeriesSchema,
  ticksQuerySchema,
  uuidParamSchema,
  type Category,
  type CursorQuery,
  type FeaturedMarkets,
  type HomeMarkets,
  type HomeMarketsQuery,
  type Fill,
  type Market,
  type MarketListQuery,
  type MarketNewsItem,
  type MarketSuggestions,
  type MarketSummary,
  type PriceSeries,
  type TicksQuery,
} from '@buddha/shared';
import * as z from 'zod';
import { ApiPage } from '../common/interceptors/response-envelope.interceptor.js';
import { ApiData, ApiErrors, ApiPageOf } from '../common/openapi/api-response.decorators.js';
import { CURSOR_QUERY_PARAMS } from '../common/openapi/cursor-query.js';
import { MarketNewsService } from './market-news.service.js';
import { MarketService } from './market.service.js';
import { RelatedMarketsService } from './related-markets.service.js';

/**
 * `GET /markets/:idOrSlug` takes either a uuid or a slug. The slug is NFC-normalised before
 * its length is checked — a decomposed (NFD) spelling of a Korean slug carries two or three
 * code units per syllable — so every stored slug (MARKET_SLUG_MAX characters at most, like
 * the column) is reachable in either spelling; anything longer once normalised is malformed,
 * not merely unknown. The router's own parameter bound is raised to match (fastify-options).
 */
const idOrSlugParamSchema = z
  .string()
  .min(1)
  .normalize('NFC')
  .max(MARKET_SLUG_MAX)
  .describe(
    `A market id (uuid) or slug; a slug is NFC-normalised before the ${String(MARKET_SLUG_MAX)}-character bound, so a decomposed spelling may be longer on the wire`,
  );

// Query parameters: `marketListQuerySchema` and `ticksQuerySchema` carry no `.meta({ id })`,
// and @nestjs/swagger 12 expands such a `@Query({ schema })` object into one parameter per
// field by itself (defaults, enums and lengths included). Declaring `@ApiQuery` on top would
// emit every name twice, which OpenAPI 3.0 forbids — only a query DTO WITH a component id
// (`cursorQuerySchema`, `adminUserQuerySchema`) needs the manual declarations.

/**
 * Public market reads (PLAN 7.1, M3). No guard: PLAN 7.1's "정보 조회 (공개)" routes serve
 * anonymous visitors.
 */
@ApiTags('markets')
@Controller('markets')
export class MarketsController {
  constructor(
    private readonly markets: MarketService,
    private readonly related: RelatedMarketsService,
    // Named `news`, never after the table: the AC 6 scan (ADR-0184 I-20) finds the table's
    // drizzle name in the files allowed to hold it only.
    private readonly news: MarketNewsService,
  ) {}

  @Get()
  @ApiOperation({
    operationId: 'listMarkets',
    summary:
      'Markets by status (default open; all is every public status), never draft or in review, ' +
      'optionally by category and a search (q: a title partial match, case-insensitive, or a ' +
      'tag of exactly that name, case and spaces aside); sorted ' +
      'recommended (24-hour volume, then the latest opening; the default), volume (all-time ' +
      'volume, then the latest opening; both sort keys leave out fills approved as abnormal, ' +
      "while each row's volumeCoin still counts them), newest (latest opening) or closing " +
      '(soonest close; with all or an ended status, the ' +
      'markets not closed yet (scheduled, open, paused) first and then the ended ones, latest ' +
      'close first). With ids (repeated, 1 to 50 uuids), those markets instead: every public ' +
      'status, in the order named, a repeated id once, one page with no cursor; a draft, ' +
      'in-review or unknown id is left out, never NOT_FOUND. status, sort and limit do not ' +
      'apply to ids; category, q and cursor beside it are a VALIDATION_ERROR. ' +
      'tradableOnly=1 requires open status and no ids. It excludes markets at or past close.',
  })
  @ApiPageOf(marketSummarySchema)
  @ApiErrors('VALIDATION_ERROR')
  async listMarkets(
    @Query({ schema: marketListQuerySchema }) query: MarketListQuery,
  ): Promise<ApiPage<MarketSummary>> {
    const { items, nextCursor } = await this.markets.list(query);
    return new ApiPage(items, { nextCursor });
  }

  @Get(':idOrSlug')
  @ApiOperation({
    operationId: 'getMarket',
    summary:
      'One market by id or slug, with its tags in order and its rule versions, the current ' +
      'first (each one’s full text, changed items, reason and time, and nobody’s name), and ' +
      'its market price as of 24 hours ago (the last fill by then, null with none). ' +
      'Includes an anonymous judging record: approved versions and grounds, pause and delay ' +
      'history, dispute counts and decision reasons, cancellation and payout delay; no ' +
      'operator identity, unapproved judgement, approval reason or dispute submission. A ' +
      'draft or in-review one is NOT_FOUND to the public',
  })
  @ApiData(marketSchema)
  @ApiErrors('NOT_FOUND', 'VALIDATION_ERROR')
  getMarket(@Param('idOrSlug', { schema: idOrSlugParamSchema }) idOrSlug: string): Promise<Market> {
    return this.markets.getPublic(idOrSlug);
  }

  @Get(':id/fills')
  @ApiOperation({
    operationId: 'listMarketFills',
    summary:
      `Newest ${String(FILLS_RECENT_LIMIT)} fills, anonymous: each one’s contract, price, YES ` +
      'value, quantity, amount and server time — no account, order, taker side or account type',
  })
  @ApiData(fillSchema.array())
  @ApiErrors('NOT_FOUND', 'VALIDATION_ERROR')
  listMarketFills(@Param('id', { schema: uuidParamSchema }) id: string): Promise<Fill[]> {
    return this.markets.listFills(id);
  }

  @Get(':id/suggestions')
  @ApiOperation({
    operationId: 'listMarketSuggestions',
    summary:
      'Up to three other markets with the same public representative theme, open first. ' +
      'Uses manual links only when this market has no public representative theme. ' +
      'Excludes cancelled markets and VOID results.',
  })
  @ApiData(marketSuggestionsSchema)
  @ApiErrors('NOT_FOUND', 'VALIDATION_ERROR')
  listMarketSuggestions(
    @Param('id', { schema: uuidParamSchema }) id: string,
  ): Promise<MarketSuggestions> {
    return this.related.suggestions(id);
  }

  /**
   * 관련 시장 (#65, ADR-0068): the markets an admin linked to this one, from either side of the
   * link, in the public list's row and the home's 추천 order. Public (ADR-0061 decision 1, item
   * 18), like the detail it is a section of. `cursorQuerySchema` carries a component id, so its
   * two parameters are declared by hand (the trades controller does the same).
   */
  @Get(':id/related')
  @ApiOperation({
    operationId: 'listRelatedMarkets',
    summary:
      'Markets linked to this one (links are two-way): every public status but cancelled, ' +
      'never one whose result is VOID, sorted recommended (24-hour volume, then the latest ' +
      'opening); a draft, in-review or unknown market is NOT_FOUND',
  })
  @ApiQuery(CURSOR_QUERY_PARAMS[0])
  @ApiQuery(CURSOR_QUERY_PARAMS[1])
  @ApiPageOf(marketSummarySchema)
  @ApiErrors('NOT_FOUND', 'VALIDATION_ERROR')
  async listRelatedMarkets(
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Query({ schema: cursorQuerySchema }) query: CursorQuery,
  ): Promise<ApiPage<MarketSummary>> {
    const { items, nextCursor } = await this.related.listPublic(id, query.cursor, query.limit);
    return new ApiPage(items, { nextCursor });
  }

  /**
   * 관련 소식 (#82, ADR-0184; 82-4, 82-5, 82-7): the news items an operator entered for this market
   * by hand (82-2), newest publish time first, every item — in every public status, ended,
   * cancelled and VOID-result markets too (82-7 "표시는 늘 한다"). Public (ADR-0061 decision 1, item
   * 18), like the detail it is a section of. Each item is its id and its four fields (82-5): no
   * operator, entry time or edit time (ADR-0184 결정 7, I-2; the PUBLIC_ROUTES reason). Unpaged
   * (ADR-0184 I-1), the default rate bucket, no Cache-Control.
   */
  @Get(':id/news')
  @ApiOperation({
    operationId: 'listMarketNews',
    summary:
      'News items an operator entered for this market — title, source name, source URL and ' +
      'publish time — newest publish time first, every item; every public status (ended, ' +
      'cancelled and VOID-result markets too); a draft, in-review or unknown market is ' +
      'NOT_FOUND; no operator, entry time or edit time',
  })
  @ApiData(marketNewsItemSchema.array())
  @ApiErrors('NOT_FOUND', 'VALIDATION_ERROR')
  listMarketNews(@Param('id', { schema: uuidParamSchema }) id: string): Promise<MarketNewsItem[]> {
    return this.news.listPublic(id);
  }

  @Get(':id/ticks')
  @ApiOperation({
    operationId: 'listMarketTicks',
    summary:
      `Price series, ascending, at most ${String(TICKS_MAX_POINTS)} points. ` +
      'Each point carries a public fill ID, contract quantity, YES value in basis points and ' +
      'the actual fill time. `raw` downsamples the newest ' +
      `${String(TICKS_SCAN_MAX)} fills of the range, retaining endpoints and extrema ` +
      '(`truncated` signals older omissions). ' +
      '`1m` and `1h` keep distinct first, lowest, highest and last fills in each UTC bucket. ' +
      '`bucketSeconds` reports the width after coarsening. Empty buckets add no points. ' +
      'With no `to`, the window ends now while trading goes on and where ' +
      'trading ended after it (`close_at`, or an early close), `windowSeconds` counting back ' +
      'from there; `asOf` is the instant the answer was read, later than such a `to`.',
  })
  @ApiData(priceSeriesSchema)
  @ApiErrors('NOT_FOUND', 'VALIDATION_ERROR')
  listMarketTicks(
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Query({ schema: ticksQuerySchema }) query: TicksQuery,
  ): Promise<PriceSeries> {
    return this.markets.listTicks(id, query);
  }
}

/** `GET /categories`: the active ones on both levels, flat, parents first, in display order. */
@ApiTags('markets')
@Controller('categories')
export class CategoriesController {
  constructor(private readonly markets: MarketService) {}

  @Get()
  @ApiOperation({
    operationId: 'listCategories',
    summary:
      'Active categories in display order: top-level rows (parentId null) first, then their sub-categories',
  })
  @ApiData(categorySchema.array())
  listCategories(): Promise<Category[]> {
    return this.markets.listCategories();
  }
}

@ApiTags('markets')
@Controller('home-markets')
export class HomeMarketsController {
  constructor(private readonly markets: MarketService) {}

  @Get()
  @ApiOperation({
    operationId: 'listHomeMarkets',
    summary:
      'Public home sections in one snapshot. Up to three featured markets (all categories only), ' +
      'six others closing within 24 hours, and four settled within seven days. ' +
      'At most six tradable markets in scope leaves featured and closing empty.',
  })
  @ApiData(homeMarketsSchema)
  @ApiErrors('VALIDATION_ERROR')
  listHomeMarkets(
    @Query({ schema: homeMarketsQuerySchema }) query: HomeMarketsQuery,
  ): Promise<HomeMarkets> {
    return this.markets.home(query);
  }
}

@ApiTags('markets')
@Controller('featured-markets')
export class FeaturedMarketsController {
  constructor(private readonly markets: MarketService) {}

  @Get()
  @ApiOperation({
    operationId: 'listFeaturedMarkets',
    summary: 'Up to three open, operator-selected markets in assigned slot order',
  })
  @ApiData(featuredMarketsSchema)
  listFeaturedMarkets(): Promise<FeaturedMarkets> {
    return this.markets.featured();
  }
}
