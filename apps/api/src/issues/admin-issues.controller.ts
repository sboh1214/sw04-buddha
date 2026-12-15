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
  constructor(private readonly issues: IssueTriageService) {}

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
