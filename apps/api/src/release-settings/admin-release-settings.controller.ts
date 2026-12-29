import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  applyLaunchValuesBodySchema,
  releaseSettingChangeBodySchema,
  releaseSettingChangeListQuerySchema,
  releaseSettingChangeSchema,
  releaseSettingKeySchema,
  releaseSettingListQuerySchema,
  releaseSettingSchema,
  type ApplyLaunchValuesBody,
  type ReleaseSetting,
  type ReleaseSettingChange,
  type ReleaseSettingChangeBody,
  type ReleaseSettingChangeListQuery,
  type ReleaseSettingListQuery,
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
import { ReleaseSettingsService } from './release-settings.service.js';

/**
 * Release settings (#170) for admins: the items with their status and value, one admin's change
 * with a reason, the launch values in one action, and the change records. Guards run in order:
 * SessionGuard fills `request.auth` (401 without a session, 403 for a foreign Origin on a
 * mutation), AdminGuard reads the role (403 for a member) — the records included (N04 §6) — and
 * OnboardedGuard refuses an admin that has not finished the onboarding (409 ONBOARDING_REQUIRED,
 * ADR-0072).
 */
@ApiTags('admin')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@Controller('admin/release-settings')
@UseGuards(SessionGuard, AdminGuard, OnboardedGuard)
export class AdminReleaseSettingsController {
  constructor(private readonly settings: ReleaseSettingsService) {}

  @Get()
  @ApiOperation({
    operationId: 'adminListReleaseSettings',
    summary:
      'Every registered release setting with its status and value, in registry order; `status=undecided` lists the ones with no value',
  })
  // No `@ApiQuery`: the query schema has no component id, so swagger expands it itself.
  @ApiData(releaseSettingSchema.array())
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'VALIDATION_ERROR')
  list(
    @Query({ schema: releaseSettingListQuerySchema }) query: ReleaseSettingListQuery,
  ): Promise<ReleaseSetting[]> {
    return this.settings.list(query.status);
  }

  @Get('changes')
  @ApiOperation({
    operationId: 'adminListReleaseSettingChanges',
    summary:
      'Release setting changes, newest first: before and after, reason, admin and time (of one key with `key`)',
  })
  @ApiPageOf(releaseSettingChangeSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'VALIDATION_ERROR')
  async listChanges(
    @Query({ schema: releaseSettingChangeListQuerySchema }) query: ReleaseSettingChangeListQuery,
  ): Promise<ApiPage<ReleaseSettingChange>> {
    const { items, nextCursor } = await this.settings.listChanges(
      query.key,
      query.cursor,
      query.limit,
    );
    return new ApiPage(items, { nextCursor });
  }

  @Post('launch-values')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminApplyReleaseSettingLaunchValues',
    summary:
      'Set every undecided release setting that has a launch value to it, as approved, in one transaction with one reason and one change record each. `settings` names exactly those items, each with the `revision` and the `launchValue` on screen; a list that no longer matches is refused as `stale`. `order.accepting` has no launch value and is opened on its own.',
  })
  @ApiData(releaseSettingSchema.array())
  // RELEASE_SETTING_NOT_ALLOWED: `stale`, `maker_timing_unavailable` or `loss_budget_unavailable`,
  // as a change of one item; nothing is set. TRANSACTION_BUSY: other work kept the settings or the
  // bots' markets busy; nothing is set, and the same request may be sent again.
  @ApiErrors(
    'UNAUTHENTICATED',
    'FORBIDDEN',
    'ONBOARDING_REQUIRED',
    'VALIDATION_ERROR',
    'RELEASE_SETTING_NOT_ALLOWED',
    'TRANSACTION_BUSY',
  )
  applyLaunchValues(
    @CurrentUser() admin: SessionUser,
    @Body({ schema: applyLaunchValuesBodySchema }) body: ApplyLaunchValuesBody,
  ): Promise<ReleaseSetting[]> {
    const { expectedAccountId, ...launch } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.settings.applyLaunchValues(admin.id, launch);
  }

  @Patch(':key')
  @ApiOperation({
    operationId: 'adminChangeReleaseSetting',
    summary:
      "Change a release setting's status and value with a reason; one admin's change applies at once. Undecided takes no value and every other status requires a valid one. Unchanged settings are refused. `expectedRevision` is the `revision` of the displayed setting; a stale revision requires fresh confirmation.",
  })
  @ApiData(releaseSettingSchema)
  // NOT_FOUND: no registered item has this key. VALIDATION_ERROR: also a value that breaks the
  // status rule or the item's schema (details under `value`), and a change that keeps the
  // current status and value (path `[]`, RELEASE_SETTING_UNCHANGED_MESSAGE). FORBIDDEN: also a
  // body whose `expectedAccountId` is not the cookie's account (details name the field) — refused
  // before the key is looked up or locked (ADR-0092). RELEASE_SETTING_NOT_ALLOWED: `stale`,
  // `maker_timing_unavailable` or `loss_budget_unavailable`. TRANSACTION_BUSY: as for the launch
  // values.
  @ApiErrors(
    'UNAUTHENTICATED',
    'FORBIDDEN',
    'ONBOARDING_REQUIRED',
    'NOT_FOUND',
    'VALIDATION_ERROR',
    'RELEASE_SETTING_NOT_ALLOWED',
    'TRANSACTION_BUSY',
  )
  change(
    @CurrentUser() admin: SessionUser,
    @Param('key', { schema: releaseSettingKeySchema }) key: string,
    @Body({ schema: releaseSettingChangeBodySchema }) body: ReleaseSettingChangeBody,
  ): Promise<ReleaseSetting> {
    const { expectedAccountId, ...change } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.settings.change(admin.id, key, change);
  }
}
