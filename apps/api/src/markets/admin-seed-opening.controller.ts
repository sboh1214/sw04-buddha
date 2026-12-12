import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import {
  adminSeedOpeningCandidateSchema,
  adminSeedOpeningReviewSchema,
  adminSeedOpeningSchema,
  approveSeedOpeningBodySchema,
  cursorQuerySchema,
  prepareSeedOpeningBodySchema,
  seedOpeningApproveAnswerSchema,
  seedOpeningCandidatesQuerySchema,
  seedOpeningPrepareAnswerSchema,
  seedOpeningQuerySchema,
  uuidParamSchema,
  type AdminSeedOpening,
  type AdminSeedOpeningCandidate,
  type AdminSeedOpeningReview,
  type ApproveSeedOpeningBody,
  type CursorQuery,
  type PrepareSeedOpeningBody,
  type SeedOpeningApproveAnswer,
  type SeedOpeningCandidatesQuery,
  type SeedOpeningPrepareAnswer,
  type SeedOpeningQuery,
} from '@buddha/shared';
import { AdminGuard } from '../auth/admin.guard.js';
import { type SessionUser } from '../auth/auth.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { assertExpectedAccount } from '../auth/expected-account.js';
import { SessionGuard } from '../auth/session.guard.js';
import { ApiPage } from '../common/interceptors/response-envelope.interceptor.js';
import { ApiData, ApiErrors, ApiPageOf } from '../common/openapi/api-response.decorators.js';
import { CURSOR_QUERY_PARAMS } from '../common/openapi/cursor-query.js';
import { OnboardedGuard } from '../onboarding/onboarded.guard.js';
import { SESSION_SECURITY_SCHEME } from '../openapi/document.js';
import { SeedOpeningService } from './seed-opening.service.js';

/**
 * 시드 시장 일괄 개장 (ADR-0213; the owner's request and answers of 2026-12-08; ADR-0227): the seed's
 * drafts (ADR-0227) and the 개장 예정 markets a seed before it made (ADR-0210) prepared and
 * approved in chunks — by one admin, or two (ADR-0219, M15-D40) — through the single review's own
 * writes and rules (SeedOpeningService). Guards run in order: SessionGuard (401
 * without a session, 403 for a foreign Origin on a mutation), AdminGuard (403 for a member),
 * OnboardedGuard (409 ONBOARDING_REQUIRED for an admin that has not finished the onboarding,
 * ADR-0072). Both writes name the admin on screen (`expectedAccountId`, ADR-0092), refused before
 * anything is read; their records are the single routes' (admin-audit.test): the prepare's
 * `market_revert` (a 개장 예정 market's alone), `market_update` (two) and `market_submit` each carry
 * `bulkBatchId`, as does its
 * `market_review` request's immutable payload; the approval's `market_approve` is the unchanged
 * single approval's and names the batch only through its `approvalId` (that request). No route
 * here opens a market directly: an approval opens one whose scheduled open has come, as the single
 * approval does (#21, ADR-0100).
 */
@ApiTags('admin')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@Controller('admin/seed-opening')
@UseGuards(SessionGuard, AdminGuard, OnboardedGuard)
export class AdminSeedOpeningController {
  constructor(private readonly seedOpening: SeedOpeningService) {}

  @Get()
  @ApiOperation({
    operationId: 'adminGetSeedOpening',
    summary:
      "The seed's unedited drafts and seed-scheduled markets by bulk-opening state (eligible, " +
      'touched, closing within the margin, open items missing, a date that shows the result ' +
      'known, validation warnings; the no-approver state is not counted since ADR-0227), what the ' +
      'excluded ones miss, who created the eligible ones and the latest prepare batches; ' +
      'categoryId narrows it to a category and its sub-categories',
  })
  // No `@ApiQuery`: `seedOpeningQuerySchema` has no component id, so swagger expands it.
  @ApiData(adminSeedOpeningSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'VALIDATION_ERROR')
  adminGetSeedOpening(
    @Query({ schema: seedOpeningQuerySchema }) query: SeedOpeningQuery,
  ): Promise<AdminSeedOpening> {
    return this.seedOpening.summary(query);
  }

  @Get('candidates')
  @ApiOperation({
    operationId: 'adminListSeedOpeningCandidates',
    summary:
      "The seed's unedited drafts and seed-scheduled markets in one bulk-opening state, the " +
      'earliest close first; categoryId narrows them to a category and its sub-categories',
  })
  // No `@ApiQuery`: `seedOpeningCandidatesQuerySchema` has no component id (an extension of the
  // cursor query), so swagger expands it into its parameters itself.
  @ApiPageOf(adminSeedOpeningCandidateSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'VALIDATION_ERROR')
  async adminListSeedOpeningCandidates(
    @Query({ schema: seedOpeningCandidatesQuerySchema }) query: SeedOpeningCandidatesQuery,
  ): Promise<ApiPage<AdminSeedOpeningCandidate>> {
    const { items, nextCursor } = await this.seedOpening.candidates(query);
    return new ApiPage(items, { nextCursor });
  }

  @Post('prepare')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminPrepareSeedOpening',
    summary:
      'Prepare up to 25 seed markets of one batch (unedited seed drafts, seed-scheduled ' +
      'markets), each in its own transaction: back to a draft (a seed-scheduled one), the ' +
      'scheduled open, liquidity version 1 and the review submission, or left as it was with ' +
      'why; per-market results in the order sent',
  })
  @ApiData(seedOpeningPrepareAnswerSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'VALIDATION_ERROR')
  adminPrepareSeedOpening(
    @CurrentUser() admin: SessionUser,
    @Body({ schema: prepareSeedOpeningBodySchema }) body: PrepareSeedOpeningBody,
  ): Promise<SeedOpeningPrepareAnswer> {
    assertExpectedAccount(admin.id, body.expectedAccountId);
    return this.seedOpening.prepare(admin.id, body);
  }

  @Get('batches/:batchId/reviews')
  @ApiOperation({
    operationId: 'adminListSeedOpeningReviews',
    summary:
      "A prepare batch's pending reviews, the oldest submission first, with the times, the " +
      'liquidity version, the creator, the submitter and the same-condition count',
  })
  // `cursorQuerySchema` has a component id (CursorQuery), so the parameters are declared here
  // (cursor-query.ts).
  @ApiQuery(CURSOR_QUERY_PARAMS[0])
  @ApiQuery(CURSOR_QUERY_PARAMS[1])
  @ApiPageOf(adminSeedOpeningReviewSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'VALIDATION_ERROR')
  async adminListSeedOpeningReviews(
    @Param('batchId', { schema: uuidParamSchema }) batchId: string,
    @Query({ schema: cursorQuerySchema }) query: CursorQuery,
  ): Promise<ApiPage<AdminSeedOpeningReview>> {
    const { items, nextCursor } = await this.seedOpening.reviews(batchId, query);
    return new ApiPage(items, { nextCursor });
  }

  @Post('batches/:batchId/approve')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminApproveSeedOpening',
    summary:
      "Approve up to 25 of a batch's pending reviews with one confirmed checklist and reason, " +
      'each through the single approval, by any admin, the preparer too (which names the ' +
      'approver the assigned admin of a market storing none and opens a market whose ' +
      'scheduled open has come) ' +
      'with no warningReason, so a market the automatic validation warns on or finds an error ' +
      'in is refused and stays in review; per-market results in the order sent',
  })
  @ApiData(seedOpeningApproveAnswerSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'VALIDATION_ERROR')
  adminApproveSeedOpening(
    @CurrentUser() admin: SessionUser,
    @Param('batchId', { schema: uuidParamSchema }) batchId: string,
    @Body({ schema: approveSeedOpeningBodySchema }) body: ApproveSeedOpeningBody,
  ): Promise<SeedOpeningApproveAnswer> {
    assertExpectedAccount(admin.id, body.expectedAccountId);
    return this.seedOpening.approve(admin.id, batchId, body);
  }
}
