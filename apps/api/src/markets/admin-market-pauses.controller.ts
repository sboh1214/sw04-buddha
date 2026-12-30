import { Body, Controller, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  adminMarketSchema,
  appendPauseNoticeBodySchema,
  pauseDecisionBodySchema,
  pauseMarketBodySchema,
  uuidParamSchema,
  type AdminMarket,
  type AppendPauseNoticeBody,
  type PauseDecisionBody,
  type PauseMarketBody,
} from '@buddha/shared';
import { AdminGuard } from '../auth/admin.guard.js';
import { type SessionUser } from '../auth/auth.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { assertExpectedAccount } from '../auth/expected-account.js';
import { SessionGuard } from '../auth/session.guard.js';
import { ApiData, ApiErrors } from '../common/openapi/api-response.decorators.js';
import { OnboardedGuard } from '../onboarding/onboarded.guard.js';
import { SESSION_SECURITY_SCHEME } from '../openapi/document.js';
import { MarketPauseService } from './market-pause.service.js';

/**
 * 거래 일시 중단·재개·조기 마감 (#114, ADR-0102; ADR-0093 decision 1 #173 items 1–4): one admin
 * pauses an OPEN market with a reason, a public note, a next notice time and, for an early
 * result, its publication time. One admin can post further notices during this pause (#462).
 * One admin takes its next path, 재개 (PAUSED → OPEN) or 조기 마감 (PAUSED → CLOSED, or →
 * CANCELLED when no person filled, #20). An early end of trading is this alone: a market is paused
 * first. Each write answers the admin detail (`AdminMarket`, its `pause` among it). Guards run in
 * order: SessionGuard (401 without a session, 403 for a foreign Origin on a mutation), AdminGuard
 * (403 for a member), OnboardedGuard (409 ONBOARDING_REQUIRED, ADR-0072). Every write names the
 * admin on screen (`expectedAccountId`, ADR-0092), refused before anything is read when it is not
 * the cookie's, and writes its `admin_actions` row (admin-audit.test).
 */
@ApiTags('admin')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@Controller('admin/markets')
@UseGuards(SessionGuard, AdminGuard, OnboardedGuard)
export class AdminMarketPausesController {
  constructor(private readonly pauses: MarketPauseService) {}

  @Post(':id/pause')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminPauseMarket',
    summary:
      'Pause an open market’s trading (거래 일시 중단) by one admin, at once: one of the three ' +
      'reasons, a public note with explicit publicNoticeConfirmed=true, a future nextNoticeAt ' +
      'and, for an early result, when the result was published — not after the pause. The ' +
      'close still comes on schedule',
  })
  @ApiData(adminMarketSchema)
  // VALIDATION_ERROR names, from the body, `publicNoticeConfirmed`, `reason`, `note` or `resultPublishedAt` ('required' for
  // early_result, 'only for early_result' otherwise, or not an instant); then, in this order,
  // `status` 'not open' (a paused market included), `closeAt` 'closed' (its close has come, by the
  // clock too), `resultPublishedAt` 'after the pause' and `nextNoticeAt` 'not after now'.
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  adminPauseMarket(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: pauseMarketBodySchema }) body: PauseMarketBody,
  ): Promise<AdminMarket> {
    const { expectedAccountId, ...pause } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.pauses.pause(admin.id, id, pause);
  }

  @Post(':id/pause-notices')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminAppendPauseNotice',
    summary:
      'Append a confirmed public note and a future nextNoticeAt to the current pause. One admin ' +
      'names the pause and its latest notice revision (0 if none). Trading is unchanged',
  })
  @ApiData(adminMarketSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  adminAppendPauseNotice(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: appendPauseNoticeBodySchema }) body: AppendPauseNoticeBody,
  ): Promise<AdminMarket> {
    const { expectedAccountId, ...notice } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.pauses.appendNotice(admin.id, id, notice);
  }

  @Post(':id/pause-decisions')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminDecideMarketPause',
    summary:
      'Take a paused market’s next path (재개·조기 마감) by one admin, at once: the pause the ' +
      'admin saw (refused once it is no longer the current one), resume or close early (a pause ' +
      'for an early result: close early only), the review result for a pause on a basis change ' +
      '(not judgeable: close early only) and the reason. The market resumes trading (open) or ' +
      'closes early (closed; the scheduled close is kept and the judgement follows — or ' +
      'cancelled, with no result and no judgement, when no person filled), the pause ends, and ' +
      'the status is published. A market held for its ledger ends its pause only when a fresh ' +
      'reconciliation passes',
  })
  @ApiData(adminMarketSchema)
  // VALIDATION_ERROR names `pauseId`, `path`, `reviewResult` or `reason` from the body; then, in
  // this order, `status` 'not paused' (closed at its close, or its pause ended since), `closeAt`
  // 'closed' (its close has come, by the clock too), `pause` 'stale' (the body's pause is not the
  // market's current one: resumed and paused again since), `reviewResult` 'required' (a
  // basis_change pause's) or 'only for basis_change', `path` 'early close only' (resume with
  // not_judgeable, or of an early_result pause — ADR-0223), and `reconciliation` 'not_passed' (a
  // held market whose fresh check found a difference).
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  adminDecideMarketPause(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: pauseDecisionBodySchema }) body: PauseDecisionBody,
  ): Promise<AdminMarket> {
    const { expectedAccountId, ...decision } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.pauses.decide(admin.id, id, decision);
  }
}
