import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import {
  INT4_MAX,
  adminIssueDetailSchema,
  createUrgentIssueBodySchema,
  dismissIssueCandidateBodySchema,
  retryIssueDraftBodySchema,
  urgentIssueListSchema,
  urgentIssueRequestSchema,
  type AdminIssueDetail,
  type CreateUrgentIssueBody,
  type DismissIssueCandidateBody,
  type RetryIssueDraftBody,
  type UrgentIssueList,
  type UrgentIssueRequest,
  adminIssueQueueQuerySchema,
  adminIssueQueueSchema,
  promoteIssueBodySchema,
  setFeedApprovalBodySchema,
  setIssueStageBodySchema,
  uuidParamSchema,
  type AdminIssueQueue,
  type AdminIssueQueueQuery,
  type PromoteIssueBody,
  type SetFeedApprovalBody,
  type SetIssueStageBody,
} from '@buddha/shared';
import * as z from 'zod';
import { AdminGuard } from '../auth/admin.guard.js';
import { type SessionUser } from '../auth/auth.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { assertExpectedAccount } from '../auth/expected-account.js';
import { SessionGuard } from '../auth/session.guard.js';
import { ApiData, ApiErrors } from '../common/openapi/api-response.decorators.js';
import { OnboardedGuard } from '../onboarding/onboarded.guard.js';
import { SESSION_SECURITY_SCHEME } from '../openapi/document.js';
import { IssueTriageService } from './issue-triage.service.js';
import { UrgentIssueService } from './urgent-issue.service.js';

function sourceIdSchema() {
  return z
    .string()
    .regex(/^[1-9][0-9]{0,9}$/)
    .refine((id) => Number(id) <= INT4_MAX)
    .transform(Number)
    .describe('A positive source id');
}
const WRITE_ERRORS = [
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'ONBOARDING_REQUIRED',
  'NOT_FOUND',
  'VALIDATION_ERROR',
  'ISSUE_TRIAGE_CONFLICT',
] as const;

@ApiTags('admin')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@Controller('admin/issues')
@UseGuards(SessionGuard, AdminGuard, OnboardedGuard)
export class AdminIssuesController {
  constructor(
    private readonly issues: IssueTriageService,
    private readonly urgent: UrgentIssueService,
  ) {}

  @Get()
  @ApiOperation({
    operationId: 'adminListIssues',
    summary:
      'Review the latest issue groups by offset, sorted by grade within each page. Stage decisions need fresh confirmation after new reports. Existing Claude permissions remain visible for revocation',
  })
  @ApiData(adminIssueQueueSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'VALIDATION_ERROR')
  adminListIssues(
    @Query({ schema: adminIssueQueueQuerySchema }) query: AdminIssueQueueQuery,
  ): Promise<AdminIssueQueue> {
    return this.issues.list(query.offset);
  }

  @Post('urgent')
  @HttpCode(202)
  @ApiOperation({
    operationId: 'adminCreateUrgentIssue',
    summary:
      'Request immediate collection for a public article link or keyword. Only approved feeds qualify for Claude processing',
  })
  @ApiData(urgentIssueRequestSchema, 202)
  @ApiErrors(...WRITE_ERRORS)
  adminCreateUrgentIssue(
    @CurrentUser() admin: SessionUser,
    @Body({ schema: createUrgentIssueBodySchema }) body: CreateUrgentIssueBody,
  ): Promise<UrgentIssueRequest> {
    const { expectedAccountId, ...input } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.urgent.request(admin.id, input);
  }

  @Get('urgent')
  @ApiOperation({
    operationId: 'adminListUrgentIssues',
    summary: 'Latest ten requests by this admin and their outcomes, without the submitted text',
  })
  @ApiData(urgentIssueListSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED')
  adminListUrgentIssues(@CurrentUser() admin: SessionUser): Promise<UrgentIssueList> {
    return this.urgent.list(admin.id);
  }

  @Get(':id')
  @ApiOperation({
    operationId: 'adminGetIssue',
    summary:
      'Issue evidence, stage review, active same-question markets, recent collection outcomes and a failed last draft attempt',
  })
  @ApiData(adminIssueDetailSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  adminGetIssue(@Param('id', { schema: uuidParamSchema }) id: string): Promise<AdminIssueDetail> {
    return this.urgent.detail(id);
  }

  @Post(':id/dismiss')
  @HttpCode(204)
  @ApiOperation({
    operationId: 'adminDismissIssueCandidate',
    summary:
      'Dismiss one current same-question candidate with a reason after reviewing the evidence',
  })
  @ApiResponse({ status: 204, description: 'Decision recorded' })
  @ApiErrors(...WRITE_ERRORS)
  adminDismissIssueCandidate(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: dismissIssueCandidateBodySchema }) body: DismissIssueCandidateBody,
  ): Promise<void> {
    const { expectedAccountId, ...fields } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.urgent.dismiss(admin.id, id, fields);
  }

  @Post(':id/draft-retry')
  @HttpCode(204)
  @ApiOperation({
    operationId: 'adminRetryIssueDraft',
    summary:
      'Allow one more draft attempt after the failed run shown on the issue. The next collection of an approved article makes it, within the daily limit and the Claude budget',
  })
  @ApiResponse({ status: 204, description: 'Retry allowed' })
  @ApiErrors(...WRITE_ERRORS)
  adminRetryIssueDraft(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: retryIssueDraftBodySchema }) body: RetryIssueDraftBody,
  ): Promise<void> {
    const { expectedAccountId, ...fields } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.urgent.retryDraft(admin.id, id, fields);
  }

  @Post(':id/promote')
  @HttpCode(204)
  @ApiOperation({
    operationId: 'adminPromoteIssue',
    summary:
      'Promote a grade 4 issue if its report count and eligibility still match the review. This records the decision without creating a draft',
  })
  @ApiResponse({ status: 204, description: 'Promotion recorded' })
  @ApiErrors(...WRITE_ERRORS)
  adminPromoteIssue(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: promoteIssueBodySchema }) body: PromoteIssueBody,
  ): Promise<void> {
    assertExpectedAccount(admin.id, body.expectedAccountId);
    return this.issues.promote(admin.id, id, body.expectedReports, body.reason);
  }

  @Put(':id/stage')
  @HttpCode(204)
  @ApiOperation({
    operationId: 'adminSetIssueStage',
    summary:
      'Confirm the issue stage and whether the result is known for the reviewed reports. A changed report count or prior decision requires a fresh review',
  })
  @ApiResponse({ status: 204, description: 'Stage decision recorded' })
  @ApiErrors(...WRITE_ERRORS)
  adminSetIssueStage(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: setIssueStageBodySchema }) body: SetIssueStageBody,
  ): Promise<void> {
    const { expectedAccountId, ...fields } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.issues.setStage(admin.id, id, fields);
  }

  @Put('feeds/:sourceId')
  @HttpCode(204)
  @ApiOperation({
    operationId: 'adminSetFeedApproval',
    summary:
      'Approve or revoke sending articles from the reviewed HTTPS feed to Claude. Set vetted to true only after a privacy review and false for revocation. Source edits invalidate approval',
  })
  @ApiResponse({ status: 204, description: 'Feed permission matches the requested state' })
  @ApiErrors(...WRITE_ERRORS)
  adminSetFeedApproval(
    @CurrentUser() admin: SessionUser,
    @Param('sourceId', { schema: sourceIdSchema() }) sourceId: number,
    @Body({ schema: setFeedApprovalBodySchema }) body: SetFeedApprovalBody,
  ): Promise<void> {
    const { expectedAccountId, ...fields } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.issues.setFeedApproval(admin.id, sourceId, fields);
  }
}
