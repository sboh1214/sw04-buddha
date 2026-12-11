import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import {
  adminAlertSchema,
  cursorQuerySchema,
  type AdminAlert,
  type CursorQuery,
} from '@buddha/shared';
import { AdminGuard } from '../auth/admin.guard.js';
import { SessionGuard } from '../auth/session.guard.js';
import { ApiPage } from '../common/interceptors/response-envelope.interceptor.js';
import { ApiErrors, ApiPageOf } from '../common/openapi/api-response.decorators.js';
import { CURSOR_QUERY_PARAMS } from '../common/openapi/cursor-query.js';
import { OnboardedGuard } from '../onboarding/onboarded.guard.js';
import { SESSION_SECURITY_SCHEME } from '../openapi/document.js';
import { AdminAlertsService } from './admin-alerts.service.js';

/**
 * 관리자 알림 (#397, ADR-0218) for admins: every alert written to the outbox, newest first, with
 * each admin's delivery — channel, result, the reason it was not sent, attempts — and never a
 * number or an address. The list is where every alert stays, sent or not (M15-Q5 '모두 관리자 화면
 * 목록에도 남김'). Guards run in order: SessionGuard (401), AdminGuard (403 for a member),
 * OnboardedGuard (409 for an admin that has not finished the onboarding, ADR-0072). A read: no
 * admin_actions row (admin-audit.test).
 */
@ApiTags('admin')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@Controller('admin/alerts')
@UseGuards(SessionGuard, AdminGuard, OnboardedGuard)
export class AdminAlertsController {
  constructor(private readonly alerts: AdminAlertsService) {}

  @Get()
  @ApiOperation({
    operationId: 'adminListAlerts',
    summary:
      'The admin alerts, newest first, each with its deliveries: the admin (id, nickname), the ' +
      'channel its urgency gives (urgent by SMS, regular by email), the result (`not_sent` with ' +
      'its reason — `channel_off` while outbound alerts are off), attempts and when it finished. ' +
      'No phone number or email address',
  })
  @ApiQuery(CURSOR_QUERY_PARAMS[0])
  @ApiQuery(CURSOR_QUERY_PARAMS[1])
  @ApiPageOf(adminAlertSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'VALIDATION_ERROR')
  async list(
    @Query({ schema: cursorQuerySchema }) query: CursorQuery,
  ): Promise<ApiPage<AdminAlert>> {
    const { items, nextCursor } = await this.alerts.list(query.cursor, query.limit);
    return new ApiPage(items, { nextCursor });
  }
}
