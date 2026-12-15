import { Body, Controller, Get, Param, Post, Put, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  addSeriesOccurrenceBodySchema,
  changeSeriesStateBodySchema,
  createSeriesBodySchema,
  createSeriesDraftBodySchema,
  reviewSeriesCalendarBodySchema,
  reviewSeriesChangeBodySchema,
  seriesDetailSchema,
  seriesListSchema,
  updateSeriesRuleBodySchema,
  uuidParamSchema,
  type AddSeriesOccurrenceBody,
  type ChangeSeriesStateBody,
  type CreateSeriesBody,
  type CreateSeriesDraftBody,
  type ReviewSeriesCalendarBody,
  type ReviewSeriesChangeBody,
  type SeriesDetail,
  type SeriesList,
  type UpdateSeriesRuleBody,
} from '@buddha/shared';
import { AdminGuard } from '../auth/admin.guard.js';
import type { SessionUser } from '../auth/auth.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { assertExpectedAccount } from '../auth/expected-account.js';
import { SessionGuard } from '../auth/session.guard.js';
import { ApiData, ApiErrors } from '../common/openapi/api-response.decorators.js';
import { OnboardedGuard } from '../onboarding/onboarded.guard.js';
import { SESSION_SECURITY_SCHEME } from '../openapi/document.js';
import { SeriesAdminService } from './series-admin.service.js';

const READ_ERRORS = ['UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED'] as const;
const DETAIL_ERRORS = [...READ_ERRORS, 'NOT_FOUND', 'VALIDATION_ERROR'] as const;
const WRITE_ERRORS = [...DETAIL_ERRORS, 'SERIES_CONFLICT'] as const;

@ApiTags('admin')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@Controller('admin/series')
@UseGuards(SessionGuard, AdminGuard, OnboardedGuard)
export class AdminSeriesController {
  constructor(private readonly series: SeriesAdminService) {}

  @Get()
  @ApiOperation({
    operationId: 'adminListSeries',
    summary: 'List series in most recently updated order',
  })
  @ApiData(seriesListSchema)
  @ApiErrors(...READ_ERRORS)
  adminListSeries(): Promise<SeriesList> {
    return this.series.list();
  }

  @Get(':id')
  @ApiOperation({
    operationId: 'adminGetSeries',
    summary: 'Read a series, its rule versions and calendar occurrences',
  })
  @ApiData(seriesDetailSchema)
  @ApiErrors(...DETAIL_ERRORS)
  adminGetSeries(@Param('id', { schema: uuidParamSchema }) id: string): Promise<SeriesDetail> {
    return this.series.get(id);
  }

  @Post()
  @ApiOperation({
    operationId: 'adminCreateSeries',
    summary: 'Create a draft series with its initial rule',
  })
  @ApiData(seriesDetailSchema, 201)
  @ApiErrors(...DETAIL_ERRORS)
  adminCreateSeries(
    @CurrentUser() admin: SessionUser,
    @Body({ schema: createSeriesBodySchema }) body: CreateSeriesBody,
  ): Promise<SeriesDetail> {
    const { expectedAccountId, ...fields } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.series.create(admin.id, fields);
  }

  @Post(':id/state')
  @ApiOperation({
    operationId: 'adminChangeSeriesState',
    summary: 'Activate or resume a confirmed series, pause it, or end it permanently',
  })
  @ApiData(seriesDetailSchema, 201)
  @ApiErrors(...WRITE_ERRORS)
  adminChangeSeriesState(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: changeSeriesStateBodySchema }) body: ChangeSeriesStateBody,
  ): Promise<SeriesDetail> {
    const { expectedAccountId, ...fields } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.series.changeState(admin.id, id, fields);
  }

  @Put(':id/rule')
  @ApiOperation({
    operationId: 'adminUpdateSeriesRule',
    summary: 'Version the rule and queue changes to existing drafts for individual review',
  })
  @ApiData(seriesDetailSchema)
  @ApiErrors(...WRITE_ERRORS)
  adminUpdateSeriesRule(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: updateSeriesRuleBodySchema }) body: UpdateSeriesRuleBody,
  ): Promise<SeriesDetail> {
    const { expectedAccountId, ...fields } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.series.updateRule(admin.id, id, fields);
  }

  @Post(':id/occurrences')
  @ApiOperation({
    operationId: 'adminAddSeriesOccurrence',
    summary: 'Reserve a unique target period with a confirmed calendar event',
  })
  @ApiData(seriesDetailSchema, 201)
  @ApiErrors(...WRITE_ERRORS)
  adminAddSeriesOccurrence(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: addSeriesOccurrenceBodySchema }) body: AddSeriesOccurrenceBody,
  ): Promise<SeriesDetail> {
    const { expectedAccountId, ...fields } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.series.saveOccurrence(admin.id, id, fields);
  }

  @Put(':id/occurrences/:occurrenceId')
  @ApiOperation({
    operationId: 'adminUpdateSeriesOccurrence',
    summary: 'Correct an occurrence or confirm a revised event before its draft exists',
  })
  @ApiData(seriesDetailSchema)
  @ApiErrors(...WRITE_ERRORS)
  adminUpdateSeriesOccurrence(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Param('occurrenceId', { schema: uuidParamSchema }) occurrenceId: string,
    @Body({ schema: addSeriesOccurrenceBodySchema }) body: AddSeriesOccurrenceBody,
  ): Promise<SeriesDetail> {
    const { expectedAccountId, ...fields } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.series.saveOccurrence(admin.id, id, fields, occurrenceId);
  }

  @Post(':id/occurrences/:occurrenceId/draft')
  @ApiOperation({
    operationId: 'adminCreateSeriesDraft',
    summary: 'Create a single draft from an active series occurrence without approving it',
  })
  @ApiData(seriesDetailSchema, 201)
  @ApiErrors(...WRITE_ERRORS)
  adminCreateSeriesDraft(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Param('occurrenceId', { schema: uuidParamSchema }) occurrenceId: string,
    @Body({ schema: createSeriesDraftBodySchema }) body: CreateSeriesDraftBody,
  ): Promise<SeriesDetail> {
    assertExpectedAccount(admin.id, body.expectedAccountId);
    return this.series.createDraft(admin.id, id, occurrenceId, body.expectedRevision);
  }

  @Post(':id/occurrences/:occurrenceId/calendar-review')
  @ApiOperation({
    operationId: 'adminReviewSeriesCalendar',
    summary: 'Acknowledge a changed calendar event without replacing confirmed market times',
  })
  @ApiData(seriesDetailSchema, 201)
  @ApiErrors(...WRITE_ERRORS)
  adminReviewSeriesCalendar(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Param('occurrenceId', { schema: uuidParamSchema }) occurrenceId: string,
    @Body({ schema: reviewSeriesCalendarBodySchema }) body: ReviewSeriesCalendarBody,
  ): Promise<SeriesDetail> {
    const { expectedAccountId, ...fields } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.series.reviewCalendar(admin.id, id, occurrenceId, fields);
  }

  @Post(':id/occurrences/:occurrenceId/review')
  @ApiOperation({
    operationId: 'adminReviewSeriesChange',
    summary: 'Apply a pending rule to the same draft or keep the original rule, with a reason',
  })
  @ApiData(seriesDetailSchema, 201)
  @ApiErrors(...WRITE_ERRORS)
  adminReviewSeriesChange(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Param('occurrenceId', { schema: uuidParamSchema }) occurrenceId: string,
    @Body({ schema: reviewSeriesChangeBodySchema }) body: ReviewSeriesChangeBody,
  ): Promise<SeriesDetail> {
    const { expectedAccountId, ...fields } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.series.reviewChange(admin.id, id, occurrenceId, fields);
  }
}
