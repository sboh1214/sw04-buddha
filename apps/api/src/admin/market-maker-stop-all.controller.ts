import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  resumeAllMarketMakersBodySchema,
  resumeAllMarketMakersResultSchema,
  stopAllMarketMakersBodySchema,
  stopAllMarketMakersResultSchema,
  type ResumeAllMarketMakersBody,
  type StopAllMarketMakersBody,
} from '@buddha/shared';
import { AdminGuard } from '../auth/admin.guard.js';
import type { SessionUser } from '../auth/auth.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { assertExpectedAccount } from '../auth/expected-account.js';
import { SessionGuard } from '../auth/session.guard.js';
import { ApiData, ApiErrors } from '../common/openapi/api-response.decorators.js';
import { OnboardedGuard } from '../onboarding/onboarded.guard.js';
import { SESSION_SECURITY_SCHEME } from '../openapi/document.js';
import { MarketMakerStopAllService } from './market-maker-stop-all.service.js';

@ApiTags('admin')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@Controller('admin/market-makers')
@UseGuards(SessionGuard, AdminGuard, OnboardedGuard)
export class MarketMakerStopAllController {
  constructor(private readonly service: MarketMakerStopAllService) {}

  @Post('stop-all')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminStopAllMarketMakers',
    summary: 'Stop all market makers and cancel outstanding bot orders outside ledger holds',
  })
  @ApiData(stopAllMarketMakersResultSchema)
  @ApiErrors(
    'UNAUTHENTICATED',
    'FORBIDDEN',
    'ONBOARDING_REQUIRED',
    'VALIDATION_ERROR',
    'MARKET_MAKER_CONTROL_NOT_ALLOWED',
    'TRANSACTION_BUSY',
  )
  stopAll(
    @CurrentUser() admin: SessionUser,
    @Body({ schema: stopAllMarketMakersBodySchema }) body: StopAllMarketMakersBody,
  ) {
    assertExpectedAccount(admin.id, body.expectedAccountId);
    return this.service.stopAll(admin.id, body.reason);
  }

  @Post('resume-all')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminResumeAllMarketMakers',
    summary:
      'End a stop of all market makers: put back the halt ratio in force before it was set to undecided, or its launch value. Refused as `not_stopped` when the ratio is decided and as `stale` when it changed, or all market makers were stopped again, since `expectedRevision`',
  })
  @ApiData(resumeAllMarketMakersResultSchema)
  @ApiErrors(
    'UNAUTHENTICATED',
    'FORBIDDEN',
    'ONBOARDING_REQUIRED',
    'VALIDATION_ERROR',
    'MARKET_MAKER_CONTROL_NOT_ALLOWED',
    'TRANSACTION_BUSY',
  )
  resumeAll(
    @CurrentUser() admin: SessionUser,
    @Body({ schema: resumeAllMarketMakersBodySchema }) body: ResumeAllMarketMakersBody,
  ) {
    assertExpectedAccount(admin.id, body.expectedAccountId);
    return this.service.resumeAll(admin.id, body.reason, body.expectedRevision);
  }
}
