import { Body, Controller, Get, Param, Put, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  changeDraftReviewerBodySchema,
  draftReviewSchema,
  draftReviewsQuerySchema,
  draftReviewsSchema,
  uuidParamSchema,
  type ChangeDraftReviewerBody,
  type DraftReview,
  type DraftReviews,
  type DraftReviewsQuery,
} from '@buddha/shared';
import { AdminGuard } from '../auth/admin.guard.js';
import type { SessionUser } from '../auth/auth.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { assertExpectedAccount } from '../auth/expected-account.js';
import { SessionGuard } from '../auth/session.guard.js';
import { ApiData, ApiErrors } from '../common/openapi/api-response.decorators.js';
import { OnboardedGuard } from '../onboarding/onboarded.guard.js';
import { SESSION_SECURITY_SCHEME } from '../openapi/document.js';
import { DraftReviewsService } from './draft-reviews.service.js';

const ERRORS = ['UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'VALIDATION_ERROR'] as const;

@ApiTags('admin')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@Controller('admin/draft-reviews')
@UseGuards(SessionGuard, AdminGuard, OnboardedGuard)
export class AdminDraftReviewsController {
  constructor(private readonly reviews: DraftReviewsService) {}

  @Get()
  @ApiOperation({
    operationId: 'adminListDraftReviews',
    summary:
      'List the urgent or general review queue of automatic drafts, of issues and of series, in ' +
      'order of entry, oldest first',
  })
  @ApiData(draftReviewsSchema)
  @ApiErrors(...ERRORS)
  adminListDraftReviews(
    @Query({ schema: draftReviewsQuerySchema }) query: DraftReviewsQuery,
  ): Promise<DraftReviews> {
    return this.reviews.list(query);
  }

  @Get(':id')
  @ApiOperation({
    operationId: 'adminGetDraftReview',
    summary: 'Read the current reviewer and target time of a queued draft by its market id',
  })
  @ApiData(draftReviewSchema)
  @ApiErrors(...ERRORS, 'NOT_FOUND')
  adminGetDraftReview(@Param('id', { schema: uuidParamSchema }) id: string): Promise<DraftReview> {
    return this.reviews.detail(id);
  }

  @Put(':id')
  @ApiOperation({
    operationId: 'adminChangeDraftReviewer',
    summary:
      'Start, release or transfer a draft review at its current revision without locking edits or changing publication settings',
  })
  @ApiData(draftReviewSchema)
  @ApiErrors(...ERRORS, 'NOT_FOUND', 'ISSUE_TRIAGE_CONFLICT')
  adminChangeDraftReviewer(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: changeDraftReviewerBodySchema }) body: ChangeDraftReviewerBody,
  ): Promise<DraftReview> {
    assertExpectedAccount(admin.id, body.expectedAccountId);
    return this.reviews.change(admin.id, id, body);
  }
}
