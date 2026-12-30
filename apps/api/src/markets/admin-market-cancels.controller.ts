import { Body, Controller, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  adminMarketSchema,
  cancelMarketBodySchema,
  uuidParamSchema,
  type AdminMarket,
  type CancelMarketBody,
} from '@buddha/shared';
import { AdminGuard } from '../auth/admin.guard.js';
import { type SessionUser } from '../auth/auth.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { assertExpectedAccount } from '../auth/expected-account.js';
import { SessionGuard } from '../auth/session.guard.js';
import { ApiData, ApiErrors } from '../common/openapi/api-response.decorators.js';
import { OnboardedGuard } from '../onboarding/onboarded.guard.js';
import { SESSION_SECURITY_SCHEME } from '../openapi/document.js';
import { MarketCancelService } from './market-cancel.service.js';

/**
 * 시장 취소 of a SCHEDULED market (#20, ADR-0117; ADR-0107 결정 5 '#20 운영자의 취소 경로'): one
 * admin cancels a market approved for opening, with a reason (the cancel's public reason) —
 * SCHEDULED → CANCELLED, the result type empty. The operator's only path to CANCELLED: an OPEN or
 * PAUSED market ends by its close or a pause's early close, which cancel it when nobody traded. The
 * write answers the admin detail (`AdminMarket`). Guards run in order: SessionGuard (401 without a
 * session, 403 for a foreign Origin on a mutation), AdminGuard (403 for a member), OnboardedGuard
 * (409 ONBOARDING_REQUIRED, ADR-0072). It names the admin on screen (`expectedAccountId`,
 * ADR-0092), refused before anything is read when it is not the cookie's, and writes its
 * `admin_actions` row (admin-audit.test).
 */
@ApiTags('admin')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@Controller('admin/markets')
@UseGuards(SessionGuard, AdminGuard, OnboardedGuard)
export class AdminMarketCancelsController {
  constructor(private readonly cancels: MarketCancelService) {}

  @Post(':id/cancel')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminCancelMarket',
    summary:
      'Cancel a scheduled market (시장 취소) with a reason — the cancel’s public reason: it ends ' +
      'without opening (cancelled; no result, judgement or payout), its open and close jobs are ' +
      'removed, and the status is published',
  })
  @ApiData(adminMarketSchema)
  // VALIDATION_ERROR names `reason` from the body; then, in this order, `status` 'not scheduled'
  // (opened, sent back or cancelled since) and `cancel` 'stale' (sent back to a draft and approved
  // again since the screen read it).
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  adminCancelMarket(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: cancelMarketBodySchema }) body: CancelMarketBody,
  ): Promise<AdminMarket> {
    const { expectedAccountId, ...cancel } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.cancels.cancel(admin.id, id, cancel);
  }
}
