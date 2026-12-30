import { Body, Controller, Get, Header, Param, Put, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  updatePriceAlertBodySchema,
  updateWatchBodySchema,
  uuidParamSchema,
  watchStateSchema,
  watchStatesQuerySchema,
  watchStatesSchema,
  watchlistItemSchema,
  watchlistPageMetaSchema,
  watchlistQuerySchema,
  type UpdatePriceAlertBody,
  type UpdateWatchBody,
  type WatchState,
  type WatchStates,
  type WatchStatesQuery,
  type WatchlistItem,
  type WatchlistPageMeta,
  type WatchlistQuery,
} from '@buddha/shared';
import { type SessionUser } from '../auth/auth.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { assertExpectedAccount } from '../auth/expected-account.js';
import { SessionGuard } from '../auth/session.guard.js';
import { ApiPage } from '../common/interceptors/response-envelope.interceptor.js';
import {
  ApiData,
  ApiErrors,
  ApiPageWithMetaOf,
} from '../common/openapi/api-response.decorators.js';
import { SESSION_SECURITY_SCHEME } from '../openapi/document.js';
import { WatchlistService } from './watchlist.service.js';

/**
 * `/api/v1/me/watchlist` (#89, ADR-0064): the caller's 관심 시장. Owner-only routes: the session
 * decides whose watchlist is read or written and nothing here takes another account (#37). The
 * server checks the session only, never the account's verification (ADR-0061 decision 3, #57);
 * the web's onboarding gate (ADR-0043, keyed on the verification, ADR-0070) covers the screens.
 * Counted like `PATCH /me`: the per-address bucket every route has, no named one — the 가격 변동
 * 알림 switch too (#146, ADR-0183).
 *
 * Except for the card stars (#454), answers carry the 가격 변동 알림 switch and rule (#146,
 * `WatchState.priceAlert`·`priceAlertRule`; the list's rows and meta): the member's own switch,
 * and the two release settings' values only while both are '승인됨' (146-4, 146-9), else null —
 * the web's '준비 중' line (146-16). Nobody's switch but the caller's, and no count of them.
 *
 * `watchlistQuerySchema` carries no `.meta({ id })`, so swagger expands it into one parameter per
 * field by itself (markets.controller.ts says why no `@ApiQuery` sits beside it).
 */
@ApiTags('watchlist')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@Controller('me')
@UseGuards(SessionGuard)
export class MeWatchlistController {
  constructor(private readonly watchlist: WatchlistService) {}

  @Get('watchlist')
  @ApiOperation({
    operationId: 'getMyWatchlist',
    summary:
      'Markets the account watches, every public status unless status narrows it (an ended ' +
      'market stays until unwatched); category takes either level like GET /markets; sorted ' +
      'watched (most recently watched first, the default) or by the GET /markets orders; each ' +
      'row carries its price alert switch, and the meta the price alert rule in force (null ' +
      'unless both release settings are approved)',
  })
  @ApiPageWithMetaOf(watchlistItemSchema, watchlistPageMetaSchema)
  @ApiErrors('UNAUTHENTICATED', 'VALIDATION_ERROR')
  async getWatchlist(
    @CurrentUser() user: SessionUser,
    @Query({ schema: watchlistQuerySchema }) query: WatchlistQuery,
  ): Promise<ApiPage<WatchlistItem, WatchlistPageMeta>> {
    const { items, nextCursor, priceAlertRule } = await this.watchlist.list(user.id, query);
    return new ApiPage(items, { nextCursor, priceAlertRule });
  }

  @Get('watchlist/states')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    operationId: 'getMyWatchStates',
    summary:
      'The session account’s card stars for 1–50 market IDs (repeat ids). One per public ' +
      'market in request order. Omit unknown, draft and review IDs. Reject a different ' +
      'account on screen before reading any watch.',
  })
  @ApiData(watchStatesSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'VALIDATION_ERROR')
  getWatchStates(
    @CurrentUser() user: SessionUser,
    @Query({ schema: watchStatesQuerySchema }) query: WatchStatesQuery,
  ): Promise<WatchStates> {
    assertExpectedAccount(user.id, query.expectedAccountId);
    return this.watchlist.states(user.id, query.ids);
  }

  @Get('watchlist/:marketId')
  @ApiOperation({
    operationId: 'getMyWatch',
    summary:
      'Whether the account watches one market, its price alert switch and the price alert rule ' +
      'in force (null unless both release settings are approved); a draft or in-review one is ' +
      'NOT_FOUND',
  })
  @ApiData(watchStateSchema)
  @ApiErrors('UNAUTHENTICATED', 'NOT_FOUND', 'VALIDATION_ERROR')
  getWatch(
    @CurrentUser() user: SessionUser,
    @Param('marketId', { schema: uuidParamSchema }) marketId: string,
  ): Promise<WatchState> {
    return this.watchlist.state(user.id, marketId);
  }

  /**
   * Watch (`watched: true`) or unwatch (`false`) one market, idempotently; only a change is
   * recorded (#95). One route with the state in the body rather than a PUT and a DELETE: the body
   * carries `expectedAccountId`, and OpenAPI 3.0 leaves a DELETE's body undefined.
   *
   * The body names the account the screen shows (`expectedAccountId`, assertExpectedAccount), as
   * the verification and the time zone do (ADR-0063): the cookie decides whose watchlist is
   * written, and a window still showing account A after another one signed in as B would otherwise
   * put the market on B's list — or take it off — while A's button said it was A's.
   */
  @Put('watchlist/:marketId')
  @ApiOperation({
    operationId: 'updateMyWatch',
    summary:
      'Watch or unwatch one market in any public status; repeating either changes nothing (a ' +
      'draft or in-review one is NOT_FOUND). A new watch starts with its price alert off, a ' +
      'repeated one keeps it, and an unwatch takes it away',
  })
  @ApiData(watchStateSchema)
  // FORBIDDEN: a mutation whose Origin is not ours (SessionGuard's CSRF check), or a body whose
  // `expectedAccountId` is not the cookie's account (details name the field; nothing written).
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'NOT_FOUND', 'VALIDATION_ERROR')
  updateWatch(
    @CurrentUser() user: SessionUser,
    @Param('marketId', { schema: uuidParamSchema }) marketId: string,
    @Body({ schema: updateWatchBodySchema }) body: UpdateWatchBody,
  ): Promise<WatchState> {
    assertExpectedAccount(user.id, body.expectedAccountId);
    return this.watchlist.set(user.id, marketId, body.watched);
  }

  /**
   * 가격 변동 알림 (#146, ADR-0183; 146-2·146-8·146-12): one watched market's switch on
   * (`enabled: true`) or off, idempotently, answered with the watch's state. Turning on needs the
   * watch and a market before its close (146-8: 개장 예정·거래 중·일시 중단, and its `close_at` not
   * reached by the DB clock — ADR-0183 I-12), else 409 PRICE_ALERT_NOT_ALLOWED naming the reason;
   * turning off is never refused. On is stored while the rule is not in force (a setting not
   * '승인됨') and tells nothing until both are (ADR-0183 I-11). No history is kept. Session only,
   * as the watch (no onboarding check, ADR-0061 #89); the body names the account the screen shows
   * (`expectedAccountId`), checked before anything is read or written.
   */
  @Put('watchlist/:marketId/price-alert')
  @ApiOperation({
    operationId: 'updateMyPriceAlert',
    summary:
      'Turn one watched market’s price alert on or off; repeating either changes nothing. On ' +
      'needs the watch and a market before its close (PRICE_ALERT_NOT_ALLOWED otherwise), off ' +
      'is never refused (a draft or in-review one is NOT_FOUND)',
  })
  @ApiData(watchStateSchema)
  // FORBIDDEN: a mutation whose Origin is not ours (SessionGuard's CSRF check), or a body whose
  // `expectedAccountId` is not the cookie's account (details name the field; nothing written).
  // PRICE_ALERT_NOT_ALLOWED: turning on a market not watched (`not_watched`) or past its close
  // (`market_ended`).
  @ApiErrors(
    'UNAUTHENTICATED',
    'FORBIDDEN',
    'NOT_FOUND',
    'VALIDATION_ERROR',
    'PRICE_ALERT_NOT_ALLOWED',
  )
  updatePriceAlert(
    @CurrentUser() user: SessionUser,
    @Param('marketId', { schema: uuidParamSchema }) marketId: string,
    @Body({ schema: updatePriceAlertBodySchema }) body: UpdatePriceAlertBody,
  ): Promise<WatchState> {
    assertExpectedAccount(user.id, body.expectedAccountId);
    return this.watchlist.setPriceAlert(user.id, marketId, body.enabled);
  }
}
