import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  reconciliationHoldDetailSchema,
  reconciliationHoldsQuerySchema,
  reconciliationResultSchema,
  reconciliationResultsQuerySchema,
  reconciliationRunSchema,
  recoverReconciliationHoldBodySchema,
  runReconciliationBodySchema,
  uuidParamSchema,
  type ReconciliationHoldDetail,
  type ReconciliationHoldsQuery,
  type ReconciliationResult,
  type ReconciliationResultsQuery,
  type ReconciliationRun,
  type RecoverReconciliationHoldBody,
  type RunReconciliationBody,
} from '@buddha/shared';
import { AdminGuard } from '../auth/admin.guard.js';
import { type SessionUser } from '../auth/auth.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { assertExpectedAccount } from '../auth/expected-account.js';
import { SessionGuard } from '../auth/session.guard.js';
import { ApiPage } from '../common/interceptors/response-envelope.interceptor.js';
import { ApiData, ApiErrors, ApiPageOf } from '../common/openapi/api-response.decorators.js';
import { OnboardedGuard } from '../onboarding/onboarded.guard.js';
import { SESSION_SECURITY_SCHEME } from '../openapi/document.js';
import { ReconciliationService } from './reconciliation.service.js';

/** Evidence is admin-only. Every mutation records its action with the work it did. */
@ApiTags('admin')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@Controller('admin/reconciliation')
@UseGuards(SessionGuard, AdminGuard, OnboardedGuard)
export class ReconciliationController {
  constructor(private readonly reconciliation: ReconciliationService) {}

  @Get('results')
  @ApiOperation({
    operationId: 'adminListReconciliationResults',
    summary:
      'List immutable reconciliation results, newest first, optionally for one target or one outcome',
  })
  @ApiPageOf(reconciliationResultSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'VALIDATION_ERROR')
  async listResults(
    @Query({ schema: reconciliationResultsQuerySchema }) query: ReconciliationResultsQuery,
  ): Promise<ApiPage<ReconciliationResult>> {
    const page = await this.reconciliation.listResults(query);
    return new ApiPage(page.items, { nextCursor: page.nextCursor });
  }

  @Get('holds')
  @ApiOperation({
    operationId: 'adminListReconciliationHolds',
    summary:
      'List reconciliation holds with their latest evidence and how each ended; active holds by default',
  })
  @ApiPageOf(reconciliationHoldDetailSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'VALIDATION_ERROR')
  async listHolds(
    @Query({ schema: reconciliationHoldsQuerySchema }) query: ReconciliationHoldsQuery,
  ): Promise<ApiPage<ReconciliationHoldDetail>> {
    const page = await this.reconciliation.listHolds(query);
    return new ApiPage(page.items, { nextCursor: page.nextCursor });
  }

  @Get('holds/:holdId')
  @ApiOperation({
    operationId: 'adminGetReconciliationHold',
    summary: 'Read a hold, its latest check, its target and how it ended',
  })
  @ApiData(reconciliationHoldDetailSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  getHold(
    @Param('holdId', { schema: uuidParamSchema }) holdId: string,
  ): Promise<ReconciliationHoldDetail> {
    return this.reconciliation.getHold(holdId);
  }

  @Post('run')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminRunReconciliation',
    summary: 'Recheck a market, account or total supply; a clean check does not release a hold',
  })
  @ApiData(reconciliationRunSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  run(
    @CurrentUser() admin: SessionUser,
    @Body({ schema: runReconciliationBodySchema }) body: RunReconciliationBody,
  ): Promise<ReconciliationRun> {
    assertExpectedAccount(admin.id, body.expectedAccountId);
    return this.reconciliation.run(admin.id, body.target);
  }

  @Post('holds/:holdId/recover')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminRecoverReconciliationHold',
    summary:
      'Recheck and recover an active hold at once, ending deferred orders; a paused market recovers with its resume or early close',
  })
  @ApiData(reconciliationHoldDetailSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  recover(
    @CurrentUser() admin: SessionUser,
    @Param('holdId', { schema: uuidParamSchema }) holdId: string,
    @Body({ schema: recoverReconciliationHoldBodySchema }) body: RecoverReconciliationHoldBody,
  ): Promise<ReconciliationHoldDetail> {
    assertExpectedAccount(admin.id, body.expectedAccountId);
    return this.reconciliation.recover(admin.id, holdId, body.failureResultId, body.reason);
  }
}
