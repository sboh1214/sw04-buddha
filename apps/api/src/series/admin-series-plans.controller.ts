import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  decideSeriesPlanInputBodySchema,
  dismissSeriesIdeaBodySchema,
  requestSeriesPlanBodySchema,
  seriesPlanInputSchema,
  seriesPlanSchema,
  seriesPlansSchema,
  uuidParamSchema,
  type DecideSeriesPlanInputBody,
  type DismissSeriesIdeaBody,
  type RequestSeriesPlanBody,
  type SeriesPlan,
  type SeriesPlanInput,
  type SeriesPlans,
} from '@buddha/shared';
import { AdminGuard } from '../auth/admin.guard.js';
import type { SessionUser } from '../auth/auth.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { assertExpectedAccount } from '../auth/expected-account.js';
import { SessionGuard } from '../auth/session.guard.js';
import { ApiData, ApiErrors } from '../common/openapi/api-response.decorators.js';
import { OnboardedGuard } from '../onboarding/onboarded.guard.js';
import { SESSION_SECURITY_SCHEME } from '../openapi/document.js';
import { SeriesPlansService } from './series-plans.service.js';

const READ_ERRORS = ['UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED'] as const;
const WRITE_ERRORS = [...READ_ERRORS, 'NOT_FOUND', 'VALIDATION_ERROR', 'SERIES_CONFLICT'] as const;

@ApiTags('admin')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@Controller('admin/series-plans')
@UseGuards(SessionGuard, AdminGuard, OnboardedGuard)
export class AdminSeriesPlansController {
  constructor(private readonly plans: SeriesPlansService) {}

  @Get()
  @ApiOperation({
    operationId: 'adminListSeriesPlans',
    summary: 'Read the latest weekly plan, recent requests and outstanding suggestions',
  })
  @ApiData(seriesPlansSchema)
  @ApiErrors(...READ_ERRORS)
  adminListSeriesPlans(@CurrentUser() admin: SessionUser): Promise<SeriesPlans> {
    return this.plans.list(admin.id);
  }

  @Post('inputs')
  @ApiOperation({
    operationId: 'adminDecideSeriesPlanInput',
    summary: 'Approve an exact theme name or calendar event for planning, or revoke approval',
  })
  @ApiData(seriesPlanInputSchema, 201)
  @ApiErrors(...WRITE_ERRORS)
  adminDecideSeriesPlanInput(
    @CurrentUser() admin: SessionUser,
    @Body({ schema: decideSeriesPlanInputBodySchema }) body: DecideSeriesPlanInputBody,
  ): Promise<SeriesPlanInput> {
    const { expectedAccountId, ...fields } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.plans.decideInput(admin.id, fields);
  }

  @Post()
  @ApiOperation({
    operationId: 'adminRequestSeriesPlan',
    summary: 'Request suggestions for a theme and category or retry the same request',
  })
  @ApiData(seriesPlanSchema, 201)
  @ApiErrors(...WRITE_ERRORS, 'INTERNAL')
  adminRequestSeriesPlan(
    @CurrentUser() admin: SessionUser,
    @Body({ schema: requestSeriesPlanBodySchema }) body: RequestSeriesPlanBody,
  ): Promise<SeriesPlan> {
    const { expectedAccountId, ...fields } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.plans.request(admin.id, fields);
  }

  @Post('ideas/:id/dismiss')
  @ApiOperation({
    operationId: 'adminDismissSeriesIdea',
    summary: 'Dismiss an undecided series suggestion',
  })
  @ApiData(seriesPlanSchema, 201)
  @ApiErrors(...WRITE_ERRORS)
  adminDismissSeriesIdea(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: dismissSeriesIdeaBodySchema }) body: DismissSeriesIdeaBody,
  ): Promise<SeriesPlan> {
    assertExpectedAccount(admin.id, body.expectedAccountId);
    return this.plans.dismiss(admin.id, id);
  }
}
