import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  adminMarketNewsItemSchema,
  createMarketNewsBodySchema,
  expectedAccountQuerySchema,
  updateMarketNewsBodySchema,
  uuidParamSchema,
  type AdminMarketNewsItem,
  type CreateMarketNewsBody,
  type ExpectedAccountQuery,
  type UpdateMarketNewsBody,
} from '@buddha/shared';
import { AdminGuard } from '../auth/admin.guard.js';
import { type SessionUser } from '../auth/auth.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { assertExpectedAccount } from '../auth/expected-account.js';
import { SessionGuard } from '../auth/session.guard.js';
import { ApiData, ApiErrors } from '../common/openapi/api-response.decorators.js';
import { OnboardedGuard } from '../onboarding/onboarded.guard.js';
import { SESSION_SECURITY_SCHEME } from '../openapi/document.js';
import { MarketNewsService } from './market-news.service.js';

/**
 * 관련 소식 (#82, ADR-0184; owner answers 82-2, 82-3, 82-5, 82-6, 82-7, 82-10): one admin adds,
 * edits and deletes a market's news items by hand — no outside collection (82-2), one market per
 * item, the market from the path alone (82-3: a body's `marketId` is stripped), the actor and the
 * time recorded and nothing else (82-6: no reason, no second admin's approval — `admin_actions`
 * `market_news_create`·`market_news_update`·`market_news_delete`, admin-audit.test), and only while
 * the market is scheduled, open or paused and before its close by the database clock (82-7; a
 * delete too — after the close the items are shown only). Every write answers the market's items
 * as they now stand.
 *
 * Guards run in order: SessionGuard (401 without a session, 403 for a foreign Origin on a
 * mutation), AdminGuard (403 for a member), OnboardedGuard (409 ONBOARDING_REQUIRED, ADR-0072).
 * Every write names the admin on screen (`expectedAccountId` — in the body, or the query of the
 * DELETE, which has no body; ADR-0092), refused before anything is read when it is not the
 * cookie's.
 *
 * The refusal order (ADR-0184 결정 4), each writing nothing:
 *   1. 400 VALIDATION_ERROR from the body: a field's shape — the title required, visible, one line,
 *      at most 100 characters and without a D21/D22 word (`title` 'excluded word', 82-10); the
 *      source name likewise but not scanned; the source URL http/https and at most 500
 *      characters (82-5); the publish time an ISO instant; a PATCH naming no field;
 *   2. 403 FORBIDDEN naming `expectedAccountId`, before any database read;
 *   3. 404 NOT_FOUND for an unknown market;
 *   4. 400 `status` 'not editable': draft, review, and every status from the close on;
 *   5. 400 `closeAt` 'closed': scheduled, open or paused with `close_at` come by the database clock
 *      read after the market lock (before the worker closes it);
 *   6. 404 NOT_FOUND naming `newsId` (PATCH, DELETE): unknown, another market's, or deleted;
 *   7. 400 `publishedAt` 'after now': later than that clock (equal is accepted; a PATCH only when
 *      it changes the publish time).
 */
@ApiTags('admin')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@Controller('admin/markets')
@UseGuards(SessionGuard, AdminGuard, OnboardedGuard)
export class AdminMarketNewsController {
  constructor(private readonly news: MarketNewsService) {}

  @Get(':id/news')
  @ApiOperation({
    operationId: 'adminListMarketNews',
    summary:
      'The news items of a market in any status, newest publish time first, with who added ' +
      'each (nickname null for a closed account) and when, and its last edit',
  })
  @ApiData(adminMarketNewsItemSchema.array())
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  adminListMarketNews(
    @Param('id', { schema: uuidParamSchema }) id: string,
  ): Promise<AdminMarketNewsItem[]> {
    return this.news.listAdmin(id);
  }

  @Post(':id/news')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminCreateMarketNews',
    summary:
      'Add a news item to a scheduled, open or paused market before its close, by one admin: ' +
      'a title (no D21/D22 word), a source name, a source URL (http/https) and a publish time ' +
      'no later than now. Records the actor and the time only; nothing of the market changes ' +
      'and no one is notified. Answers the market’s items as they stand',
  })
  @ApiData(adminMarketNewsItemSchema.array())
  // VALIDATION_ERROR names a field of the body (`title` 'excluded word' for a D21/D22 word), then
  // `status` 'not editable', `closeAt` 'closed' and `publishedAt` 'after now', in that order after
  // the market lock; NOT_FOUND is an unknown market; FORBIDDEN names `expectedAccountId`.
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  adminCreateMarketNews(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: createMarketNewsBodySchema }) body: CreateMarketNewsBody,
  ): Promise<AdminMarketNewsItem[]> {
    const { expectedAccountId, ...fields } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.news.create(admin.id, id, fields);
  }

  @Patch(':id/news/:newsId')
  @ApiOperation({
    operationId: 'adminUpdateMarketNews',
    summary:
      'Edit a news item of a scheduled, open or paused market before its close, by one admin: ' +
      'any of its four fields, under the same rules as an add. Fields equal to the stored ones ' +
      'are no change, and an edit that changes nothing records nothing. Answers the market’s ' +
      'items as they stand',
  })
  @ApiData(adminMarketNewsItemSchema.array())
  // As the add, with NOT_FOUND naming `newsId` (unknown, another market's or deleted) after
  // `closeAt` and before `publishedAt`.
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  adminUpdateMarketNews(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Param('newsId', { schema: uuidParamSchema }) newsId: string,
    @Body({ schema: updateMarketNewsBodySchema }) body: UpdateMarketNewsBody,
  ): Promise<AdminMarketNewsItem[]> {
    const { expectedAccountId, ...fields } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.news.update(admin.id, id, newsId, fields);
  }

  @Delete(':id/news/:newsId')
  @ApiOperation({
    operationId: 'adminDeleteMarketNews',
    summary:
      'Delete a news item of a scheduled, open or paused market before its close, by one ' +
      'admin: gone from the detail at once, its values kept in the record. Answers the ' +
      'market’s items as they stand',
  })
  @ApiData(adminMarketNewsItemSchema.array())
  // `status` 'not editable' and `closeAt` 'closed' as the add (after the close the items are
  // shown only, 82-7), then NOT_FOUND naming `newsId`.
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  adminDeleteMarketNews(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Param('newsId', { schema: uuidParamSchema }) newsId: string,
    @Query({ schema: expectedAccountQuerySchema }) query: ExpectedAccountQuery,
  ): Promise<AdminMarketNewsItem[]> {
    assertExpectedAccount(admin.id, query.expectedAccountId);
    return this.news.remove(admin.id, id, newsId);
  }
}
