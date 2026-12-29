import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import {
  adminClassifiableFillSchema,
  classificationFillIdSchema,
  classifyFillBodySchema,
  cursorQuerySchema,
  fillClassificationSchema,
  type ClassifyFillBody,
  type CursorQuery,
} from '@buddha/shared';
import { AdminGuard } from '../auth/admin.guard.js';
import type { SessionUser } from '../auth/auth.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { assertExpectedAccount } from '../auth/expected-account.js';
import { SessionGuard } from '../auth/session.guard.js';
import { ApiPage } from '../common/interceptors/response-envelope.interceptor.js';
import { ApiData, ApiErrors, ApiPageOf } from '../common/openapi/api-response.decorators.js';
import { CURSOR_QUERY_PARAMS } from '../common/openapi/cursor-query.js';
import { OnboardedGuard } from '../onboarding/onboarded.guard.js';
import { SESSION_SECURITY_SCHEME } from '../openapi/document.js';
import { FillClassificationService } from './fill-classification.service.js';

@ApiTags('admin')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@Controller('admin/fills/:fillId')
@UseGuards(SessionGuard, AdminGuard, OnboardedGuard)
export class FillClassificationController {
  constructor(private readonly classifications: FillClassificationService) {}
  @Get()
  @ApiOperation({
    operationId: 'adminGetClassifiableFill',
    summary: 'Read one immutable fill and its internal classification',
  })
  @ApiData(adminClassifiableFillSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'VALIDATION_ERROR', 'NOT_FOUND')
  fill(@Param('fillId', { schema: classificationFillIdSchema }) fillId: string) {
    return this.classifications.fill(fillId);
  }
  @Get('classifications')
  @ApiOperation({
    operationId: 'adminListFillClassifications',
    summary: 'List the immutable classifications of one fill, latest first',
  })
  @ApiQuery(CURSOR_QUERY_PARAMS[0])
  @ApiQuery(CURSOR_QUERY_PARAMS[1])
  @ApiPageOf(fillClassificationSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'VALIDATION_ERROR')
  async list(
    @Param('fillId', { schema: classificationFillIdSchema }) fillId: string,
    @Query({ schema: cursorQuerySchema }) query: CursorQuery,
  ) {
    const page = await this.classifications.list(query, fillId);
    return new ApiPage(page.items, { nextCursor: page.nextCursor });
  }
  @Post('classifications')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminClassifyFill',
    summary:
      'Mark or clear a fill as artificial volume at once, from the classification revision the screen showed',
  })
  @ApiData(adminClassifiableFillSchema)
  @ApiErrors(
    'UNAUTHENTICATED',
    'FORBIDDEN',
    'ONBOARDING_REQUIRED',
    'NOT_FOUND',
    'VALIDATION_ERROR',
    'FILL_CLASSIFICATION_NOT_ALLOWED',
    'TRANSACTION_BUSY',
  )
  classify(
    @CurrentUser() admin: SessionUser,
    @Param('fillId', { schema: classificationFillIdSchema }) fillId: string,
    @Body({ schema: classifyFillBodySchema }) body: ClassifyFillBody,
  ) {
    assertExpectedAccount(admin.id, body.expectedAccountId);
    return this.classifications.classify(admin.id, fillId, body);
  }
}

@ApiTags('admin')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@Controller('admin/fill-classifications')
@UseGuards(SessionGuard, AdminGuard, OnboardedGuard)
export class AllFillClassificationsController {
  constructor(private readonly classifications: FillClassificationService) {}
  @Get()
  @ApiOperation({
    operationId: 'adminListAllFillClassifications',
    summary: 'List the immutable classifications across markets, latest first',
  })
  @ApiQuery(CURSOR_QUERY_PARAMS[0])
  @ApiQuery(CURSOR_QUERY_PARAMS[1])
  @ApiPageOf(fillClassificationSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'VALIDATION_ERROR')
  async list(@Query({ schema: cursorQuerySchema }) query: CursorQuery) {
    const page = await this.classifications.list(query);
    return new ApiPage(page.items, { nextCursor: page.nextCursor });
  }
}
