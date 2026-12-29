import { Body, Controller, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  IDEMPOTENCY_KEY_HEADER,
  accountRestrictionBodySchema,
  adminAccountIdSchema,
  adminModerationActionSchema,
  type AdminModerationAction,
  type ParsedAccountRestrictionBody,
} from '@buddha/shared';
import { AdminGuard } from '../auth/admin.guard.js';
import { type SessionUser } from '../auth/auth.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { assertExpectedAccount } from '../auth/expected-account.js';
import { SessionGuard } from '../auth/session.guard.js';
import {
  IDEMPOTENCY_KEY_SCHEMA,
  IdempotencyKey,
} from '../common/decorators/idempotency-key.decorator.js';
import { ApiData, ApiErrors } from '../common/openapi/api-response.decorators.js';
import { OnboardedGuard } from '../onboarding/onboarded.guard.js';
import { SESSION_SECURITY_SCHEME } from '../openapi/document.js';
import { AccountRestrictionService } from './account-restrictions.service.js';

/**
 * 계정 제한 (#139): `/api/v1/admin/moderation` — one operator restricts a member's account at once.
 * A restriction is brought forward, lifted and cancelled at AdminModerationController's
 * `actions/:actionId/…`, as a writing restriction is, and read with every other action. Guards as
 * on every admin route: SessionGuard, AdminGuard, OnboardedGuard. The mutation names the admin the
 * screen shows (`expectedAccountId`).
 */
@ApiTags('admin')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@Controller('admin/moderation')
@UseGuards(SessionGuard, AdminGuard, OnboardedGuard)
export class AdminAccountRestrictionsController {
  constructor(private readonly restrictions: AccountRestrictionService) {}

  @Post('users/:userId/account-restriction')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminRestrictAccount',
    summary:
      'Restrict a member’s account (계정 제한) from now for `days` (1, 3, 7 or 30) or with no end ' +
      '(`null`), with a reason and the explanation the member reads (required): no new order, ' +
      'market proposal, public profile item’s new value or account closing (RESTRICTED, with the ' +
      'end) — writing, likes, reports and the watchlist stay open — and the member’s waiting ' +
      'orders are cancelled in every market. A second restriction never shortens one that stands: ' +
      'the latest end governs. With a subject (the member’s post, comment or profile) its pending ' +
      'reports are resolved (조치함); one not the member’s is `not_theirs`; the acting admin is ' +
      '`own`; an account its member closed (탈퇴) is `closed`. An optional `memo` is for the ' +
      'operators (not the admin it is about), never the member. One Idempotency-Key restricts once',
  })
  @ApiHeader({
    name: IDEMPOTENCY_KEY_HEADER,
    required: true,
    description:
      'The request id: client-generated, unique per administrator. Re-sending one answers the ' +
      'restriction it made, while that stands as asked, and restricts and notifies nothing more; ' +
      'with another member or other terms, or once that restriction was cancelled, lifted, ' +
      'shortened or ran out, it is DUPLICATE_REQUEST. Any other refusal records nothing, so its ' +
      'id may be sent again.',
    schema: IDEMPOTENCY_KEY_SCHEMA,
  })
  @ApiData(adminModerationActionSchema)
  @ApiErrors(
    'UNAUTHENTICATED',
    'FORBIDDEN',
    'ONBOARDING_REQUIRED',
    'NOT_FOUND',
    'VALIDATION_ERROR',
    'MODERATION_NOT_ALLOWED',
    'DUPLICATE_REQUEST',
    'TRANSACTION_BUSY',
  )
  restrict(
    @CurrentUser() admin: SessionUser,
    @Param('userId', { schema: adminAccountIdSchema }) userId: string,
    @IdempotencyKey() requestId: string,
    @Body({ schema: accountRestrictionBodySchema }) body: ParsedAccountRestrictionBody,
  ): Promise<AdminModerationAction> {
    assertExpectedAccount(admin.id, body.expectedAccountId);
    return this.restrictions.restrict(admin.id, userId, requestId, body);
  }
}
