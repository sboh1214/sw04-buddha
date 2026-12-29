import { Body, Controller, Delete, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  adminCalendarEventSchema,
  cancelCalendarEventQuerySchema,
  cancelCalendarEventResultSchema,
  saveCalendarEventBodySchema,
  updateCalendarEventBodySchema,
  uuidParamSchema,
  type AdminCalendarEvent,
  type CancelCalendarEventQuery,
  type CancelCalendarEventResult,
  type SaveCalendarEventBody,
  type UpdateCalendarEventBody,
} from '@buddha/shared';
import { AdminGuard } from '../auth/admin.guard.js';
import { type SessionUser } from '../auth/auth.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { assertExpectedAccount } from '../auth/expected-account.js';
import { SessionGuard } from '../auth/session.guard.js';
import { ApiData, ApiErrors } from '../common/openapi/api-response.decorators.js';
import { OnboardedGuard } from '../onboarding/onboarded.guard.js';
import { SESSION_SECURITY_SCHEME } from '../openapi/document.js';
import { CalendarAdminService } from './calendar-admin.service.js';

const WRITE_ERRORS = [
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'ONBOARDING_REQUIRED',
  'NOT_FOUND',
  'VALIDATION_ERROR',
] as const;

@ApiTags('admin')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@Controller('admin/calendar')
@UseGuards(SessionGuard, AdminGuard, OnboardedGuard)
export class AdminCalendarController {
  constructor(private readonly calendar: CalendarAdminService) {}

  @Get()
  @ApiOperation({
    operationId: 'adminListCalendarEvents',
    summary:
      'List uncancelled operations calendar events in start time and id order, including ' +
      'disabled sources and former admins still named on the event',
  })
  @ApiData(adminCalendarEventSchema.array())
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED')
  adminListCalendarEvents(): Promise<AdminCalendarEvent[]> {
    return this.calendar.list();
  }

  @Post()
  @ApiOperation({
    operationId: 'adminCreateCalendarEvent',
    summary:
      'Create a calendar event with one or more current admins. News that matches a keyword is ' +
      'handled as urgent from respondFrom until endsAt. Without keywords, news that names the ' +
      'title or comes from a linked source is. Linking a source leaves its collection settings ' +
      'unchanged. Unknown categories and sources return NOT_FOUND',
  })
  @ApiData(adminCalendarEventSchema, 201)
  @ApiErrors(...WRITE_ERRORS)
  adminCreateCalendarEvent(
    @CurrentUser() admin: SessionUser,
    @Body({ schema: saveCalendarEventBodySchema }) body: SaveCalendarEventBody,
  ): Promise<AdminCalendarEvent> {
    const { expectedAccountId, ...fields } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.calendar.create(admin.id, fields);
  }

  @Put(':id')
  @ApiOperation({
    operationId: 'adminUpdateCalendarEvent',
    summary:
      'Replace an uncancelled calendar event and its assignments. Only current admins can be ' +
      'assigned. A stale expectedUpdatedAt returns CALENDAR_EDIT_CONFLICT. An unchanged ' +
      'event keeps its last edit time and writes no audit record',
  })
  @ApiData(adminCalendarEventSchema)
  @ApiErrors(...WRITE_ERRORS, 'CALENDAR_EDIT_CONFLICT')
  adminUpdateCalendarEvent(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: updateCalendarEventBodySchema }) body: UpdateCalendarEventBody,
  ): Promise<AdminCalendarEvent> {
    const { expectedAccountId, expectedUpdatedAt, ...fields } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.calendar.update(admin.id, id, expectedUpdatedAt, fields);
  }

  @Delete(':id')
  @ApiOperation({
    operationId: 'adminCancelCalendarEvent',
    summary:
      'Cancel a calendar event and remove it from the list. The event and its links are kept. ' +
      'An unknown or already cancelled event returns NOT_FOUND. A stale expectedUpdatedAt ' +
      'returns CALENDAR_EDIT_CONFLICT',
  })
  @ApiData(cancelCalendarEventResultSchema)
  @ApiErrors(...WRITE_ERRORS, 'CALENDAR_EDIT_CONFLICT')
  adminCancelCalendarEvent(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Query({ schema: cancelCalendarEventQuerySchema }) query: CancelCalendarEventQuery,
  ): Promise<CancelCalendarEventResult> {
    assertExpectedAccount(admin.id, query.expectedAccountId);
    return this.calendar.cancel(admin.id, id, query.expectedUpdatedAt);
  }
}
