import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  signupAllowlistAddBodySchema,
  signupAllowlistAddResultSchema,
  signupAllowlistClearBodySchema,
  signupAllowlistRemoveBodySchema,
  signupAllowlistSchema,
  type SignupAllowlist,
  type SignupAllowlistAddBody,
  type SignupAllowlistAddResult,
  type SignupAllowlistClearBody,
  type SignupAllowlistRemoveBody,
} from '@buddha/shared';
import { AdminGuard } from '../auth/admin.guard.js';
import type { SessionUser } from '../auth/auth.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { assertExpectedAccount } from '../auth/expected-account.js';
import { SessionGuard } from '../auth/session.guard.js';
import { ApiData, ApiErrors } from '../common/openapi/api-response.decorators.js';
import { OnboardedGuard } from '../onboarding/onboarded.guard.js';
import { SESSION_SECURITY_SCHEME } from '../openapi/document.js';
import { SignupAllowlistService } from './signup-allowlist.service.js';

/**
 * 가입 허용 목록 (#330, ADR-0174). Admins only, as every /admin route: SessionGuard, AdminGuard and
 * OnboardedGuard in that order (403 for a member, 409 for an admin who has not finished the
 * onboarding). Every write names the admin on screen (`expectedAccountId`, ADR-0092) and leaves its
 * admin record in the transaction of its effect; a number travels in a POST body only, never in a
 * path or a query (so no request log line carries one).
 */
@ApiTags('admin')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@Controller('admin/signup-allowlist')
@UseGuards(SessionGuard, AdminGuard, OnboardedGuard)
export class SignupAllowlistController {
  constructor(private readonly allowlist: SignupAllowlistService) {}

  @Get()
  @ApiOperation({
    operationId: 'adminGetSignupAllowlist',
    summary:
      'The signup allowlist: its entries (id and time added, never a number), and how many open accounts verified a number off it',
  })
  @ApiData(signupAllowlistSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED')
  get(): Promise<SignupAllowlist> {
    return this.allowlist.get();
  }

  @Post()
  @ApiOperation({
    operationId: 'adminAddSignupAllowlist',
    summary:
      'Add numbers to the signup allowlist with one reason (recorded); a bad number refuses them all, one already on it is skipped',
  })
  @ApiData(signupAllowlistAddResultSchema, 201)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'VALIDATION_ERROR')
  add(
    @CurrentUser() admin: SessionUser,
    @Body({ schema: signupAllowlistAddBodySchema }) body: SignupAllowlistAddBody,
  ): Promise<SignupAllowlistAddResult> {
    assertExpectedAccount(admin.id, body.expectedAccountId);
    return this.allowlist.add(admin.id, body);
  }

  @Post('remove')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminRemoveSignupAllowlist',
    summary:
      'Take one number off the signup allowlist with a reason (recorded); never its last entry, which only a clear removes',
  })
  @ApiData(signupAllowlistSchema)
  // SIGNUP_ALLOWLIST_NOT_ALLOWED: `last_entry`. NOT_FOUND: the number is not on the list.
  @ApiErrors(
    'UNAUTHENTICATED',
    'FORBIDDEN',
    'ONBOARDING_REQUIRED',
    'NOT_FOUND',
    'VALIDATION_ERROR',
    'SIGNUP_ALLOWLIST_NOT_ALLOWED',
  )
  remove(
    @CurrentUser() admin: SessionUser,
    @Body({ schema: signupAllowlistRemoveBodySchema }) body: SignupAllowlistRemoveBody,
  ): Promise<SignupAllowlist> {
    assertExpectedAccount(admin.id, body.expectedAccountId);
    return this.allowlist.remove(admin.id, body);
  }

  @Post('clear')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminClearSignupAllowlist',
    summary:
      'Delete every entry of the signup allowlist the admin saw (public launch: everyone may then sign up), with a reason (recorded) and the typed confirmation',
  })
  @ApiData(signupAllowlistSchema)
  // SIGNUP_ALLOWLIST_NOT_ALLOWED: `empty`; `stale` when the list is not the one the body names.
  @ApiErrors(
    'UNAUTHENTICATED',
    'FORBIDDEN',
    'ONBOARDING_REQUIRED',
    'VALIDATION_ERROR',
    'SIGNUP_ALLOWLIST_NOT_ALLOWED',
  )
  clear(
    @CurrentUser() admin: SessionUser,
    @Body({ schema: signupAllowlistClearBodySchema }) body: SignupAllowlistClearBody,
  ): Promise<SignupAllowlist> {
    assertExpectedAccount(admin.id, body.expectedAccountId);
    return this.allowlist.clear(admin.id, body);
  }
}
