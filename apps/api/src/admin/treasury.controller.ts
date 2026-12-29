import { Body, Controller, Get, HttpCode, Post, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import {
  IDEMPOTENCY_KEY_HEADER,
  adminTreasurySchema,
  cursorQuerySchema,
  issueTreasuryBodySchema,
  treasuryIssuanceSchema,
  treasuryIssueWriteSchema,
  type AdminTreasury,
  type CursorQuery,
  type IssueTreasuryBody,
  type TreasuryIssuance,
  type TreasuryIssueWrite,
} from '@buddha/shared';
import { AdminGuard } from '../auth/admin.guard.js';
import type { SessionUser } from '../auth/auth.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { assertExpectedAccount } from '../auth/expected-account.js';
import { SessionGuard } from '../auth/session.guard.js';
import {
  IDEMPOTENCY_KEY_SCHEMA,
  IdempotencyKey,
} from '../common/decorators/idempotency-key.decorator.js';
import { ApiPage } from '../common/interceptors/response-envelope.interceptor.js';
import { ApiData, ApiErrors, ApiPageOf } from '../common/openapi/api-response.decorators.js';
import { CURSOR_QUERY_PARAMS } from '../common/openapi/cursor-query.js';
import { OnboardedGuard } from '../onboarding/onboarded.guard.js';
import { SESSION_SECURITY_SCHEME } from '../openapi/document.js';
import { TreasuryService } from './treasury.service.js';

@ApiTags('admin')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@Controller('admin/treasury')
@UseGuards(SessionGuard, AdminGuard, OnboardedGuard)
export class TreasuryController {
  constructor(private readonly treasury: TreasuryService) {}

  @Get()
  @ApiOperation({
    operationId: 'adminGetTreasury',
    summary: 'Read the operating treasury and total issued Coin',
  })
  @ApiData(adminTreasurySchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED')
  get(): Promise<AdminTreasury> {
    return this.treasury.getTreasury();
  }

  @Get('history')
  @ApiQuery(CURSOR_QUERY_PARAMS[0])
  @ApiQuery(CURSOR_QUERY_PARAMS[1])
  @ApiOperation({
    operationId: 'adminListTreasuryIssuances',
    summary: 'List treasury issuances, newest first',
  })
  @ApiPageOf(treasuryIssuanceSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'VALIDATION_ERROR')
  async history(
    @Query({ schema: cursorQuerySchema }) query: CursorQuery,
  ): Promise<ApiPage<TreasuryIssuance>> {
    const { items, nextCursor } = await this.treasury.history(query);
    return new ApiPage(items, { nextCursor });
  }

  @Post('issuances')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminIssueTreasury',
    summary: 'Issue a fixed Coin amount to the treasury at once; one Idempotency-Key issues once',
  })
  @ApiHeader({
    name: IDEMPOTENCY_KEY_HEADER,
    required: true,
    description:
      'The request id: client-generated, unique per administrator. Re-sending one answers its ' +
      'issuance and issues nothing more; with another amount or reason it is DUPLICATE_REQUEST. ' +
      'A refusal records nothing, so its id may be sent again.',
    schema: IDEMPOTENCY_KEY_SCHEMA,
  })
  @ApiData(treasuryIssueWriteSchema)
  @ApiErrors(
    'UNAUTHENTICATED',
    'FORBIDDEN',
    'ONBOARDING_REQUIRED',
    'VALIDATION_ERROR',
    'DUPLICATE_REQUEST',
  )
  issue(
    @CurrentUser() admin: SessionUser,
    @IdempotencyKey() requestId: string,
    @Body({ schema: issueTreasuryBodySchema }) body: IssueTreasuryBody,
  ): Promise<TreasuryIssueWrite> {
    assertExpectedAccount(admin.id, body.expectedAccountId);
    return this.treasury.issue(admin.id, requestId, body);
  }
}
