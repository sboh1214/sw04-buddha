import { Body, Controller, Get, Param, Put, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  adminMarketRecommendationsQuerySchema,
  adminMarketRecommendationsSchema,
  updateMarketRecommendationBodySchema,
  uuidParamSchema,
  type AdminMarketRecommendations,
  type AdminMarketRecommendationsQuery,
  type ParsedUpdateMarketRecommendationBody,
} from '@buddha/shared';
import { AdminGuard } from '../auth/admin.guard.js';
import { type SessionUser } from '../auth/auth.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { assertExpectedAccount } from '../auth/expected-account.js';
import { SessionGuard } from '../auth/session.guard.js';
import { ApiData, ApiErrors } from '../common/openapi/api-response.decorators.js';
import { OnboardedGuard } from '../onboarding/onboarded.guard.js';
import { SESSION_SECURITY_SCHEME } from '../openapi/document.js';
import { MarketRecommendationsService } from './market-recommendations.service.js';

/** One admin controls a market's recommendation and optional home placement (#455). */
@ApiTags('admin')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@Controller('admin/market-recommendations')
@UseGuards(SessionGuard, AdminGuard, OnboardedGuard)
export class AdminMarketRecommendationsController {
  constructor(private readonly recommendations: MarketRecommendationsService) {}

  @Get()
  @ApiOperation({
    operationId: 'adminGetMarketRecommendations',
    summary: 'Read a market’s active operator recommendation and occupied home slots in order.',
  })
  @ApiData(adminMarketRecommendationsSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  get(
    @Query({ schema: adminMarketRecommendationsQuerySchema })
    query: AdminMarketRecommendationsQuery,
  ): Promise<AdminMarketRecommendations> {
    return this.recommendations.get(query.marketId);
  }

  @Put(':marketId')
  @ApiOperation({
    operationId: 'adminUpdateMarketRecommendation',
    summary:
      'Assign an open market for 1–72 hours (default 24), optionally to a free slot 1–3. ' +
      'A null recommendation clears it. The current placement ID must match the one read.',
  })
  @ApiData(adminMarketRecommendationsSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  update(
    @CurrentUser() admin: SessionUser,
    @Param('marketId', { schema: uuidParamSchema }) marketId: string,
    @Body({ schema: updateMarketRecommendationBodySchema })
    body: ParsedUpdateMarketRecommendationBody,
  ): Promise<AdminMarketRecommendations> {
    const { expectedAccountId, ...change } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.recommendations.update(admin.id, marketId, change);
  }
}
