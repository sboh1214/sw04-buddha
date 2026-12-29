import { Body, Controller, Get, Param, Post, Put, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  INT4_MAX,
  adminAllowedSourceSchema,
  adminInterestKeywordSchema,
  createAllowedSourceBodySchema,
  createInterestKeywordBodySchema,
  setCollectionEnabledBodySchema,
  setInterestKeywordCategoryBodySchema,
  updateAllowedSourceBodySchema,
  type AdminAllowedSource,
  type AdminInterestKeyword,
  type CreateAllowedSourceBody,
  type CreateInterestKeywordBody,
  type SetCollectionEnabledBody,
  type SetInterestKeywordCategoryBody,
  type UpdateAllowedSourceBody,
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
import { CollectionAdminService } from './collection-admin.service.js';

/**
 * A source's or keyword's id in a path: a positive integer within int4 (both are serials), so
 * anything else is malformed (400) and never reaches the database. An id no row has is NOT_FOUND.
 */
const rowIdParamSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,9}$/)
  .refine((id) => Number(id) <= INT4_MAX, 'must be at most 2147483647')
  .transform(Number)
  .describe('A positive integer id');

const WRITE_ERRORS = [
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'ONBOARDING_REQUIRED',
  'NOT_FOUND',
  'VALIDATION_ERROR',
] as const;

/**
 * 허용 출처 (#434, ADR-0233; N07 §1, M15-Q3·D36). Guards in order, as on every admin route:
 * SessionGuard (401; 403 for a foreign Origin on a mutation), AdminGuard (403 for a member),
 * OnboardedGuard (409 before the onboarding, ADR-0072). Every write names the admin on screen
 * (`expectedAccountId`, ADR-0092; a mismatch is 403 naming the field before anything is read) and
 * is recorded in `admin_actions` when it changes something (admin-audit.test.ts's AUDITED). No
 * DELETE: a source is turned off, and on again.
 */
@ApiTags('admin')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@Controller('admin/sources')
@UseGuards(SessionGuard, AdminGuard, OnboardedGuard)
export class AdminSourcesController {
  constructor(private readonly collection: CollectionAdminService) {}

  @Get()
  @ApiOperation({
    operationId: 'adminListAllowedSources',
    summary:
      '허용 출처 (#434): every source, turned-off and suggested ones too, in the order added, ' +
      'each with its kind, domain, feed address, category, night collection, expected ' +
      'update interval (minutes, M15-D36), whether it is on, its collection state and the last ' +
      'time the collector read it: the usable entries, the ones left out, or why it failed',
  })
  @ApiData(adminAllowedSourceSchema.array())
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED')
  adminListAllowedSources(): Promise<AdminAllowedSource[]> {
    return this.collection.listSources();
  }

  @Post()
  @ApiOperation({
    operationId: 'adminCreateAllowedSource',
    summary:
      'Add a source, turned on. The domain is kept as its host (lower-case, www. dropped) and ' +
      'fixed from here; a host holds one source per feed address and one with none, so no ' +
      'address on a host that has a source with none is refused naming domain. A feed address ' +
      'another source has, off that host and the hosts under it, or carrying a key or a ' +
      'password (the key written {key}), is refused naming feedUrl; a wire service while ' +
      'another is on, naming kind (M15-Q3). An unknown category is NOT_FOUND naming categoryId',
  })
  @ApiData(adminAllowedSourceSchema, 201)
  @ApiErrors(...WRITE_ERRORS)
  adminCreateAllowedSource(
    @CurrentUser() admin: SessionUser,
    @Body({ schema: createAllowedSourceBodySchema }) body: CreateAllowedSourceBody,
  ): Promise<AdminAllowedSource> {
    const { expectedAccountId, ...fields } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.collection.createSource(admin.id, fields);
  }

  @Put(':id')
  @ApiOperation({
    operationId: 'adminUpdateAllowedSource',
    summary:
      'Change a source: every field but the domain. Recorded with the fields that changed; the ' +
      'values it has already record nothing. A feed address another source has, off its ' +
      'domain or carrying a key, or none while another source of the domain has none, is ' +
      'refused naming feedUrl; made a wire service while another is on, naming kind (M15-Q3)',
  })
  @ApiData(adminAllowedSourceSchema)
  @ApiErrors(...WRITE_ERRORS)
  adminUpdateAllowedSource(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: rowIdParamSchema }) id: number,
    @Body({ schema: updateAllowedSourceBodySchema }) body: UpdateAllowedSourceBody,
  ): Promise<AdminAllowedSource> {
    const { expectedAccountId, ...fields } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.collection.updateSource(admin.id, id, fields);
  }

  @Put(':id/enabled')
  @ApiOperation({
    operationId: 'adminSetAllowedSourceEnabled',
    summary:
      'Turn a source on or off (never deleted). A suggested one is turned on once the owner ' +
      'confirmed the list (M15-Q3); a wire service while another is on is refused naming kind. ' +
      'The value it has already records nothing',
  })
  @ApiData(adminAllowedSourceSchema)
  @ApiErrors(...WRITE_ERRORS)
  adminSetAllowedSourceEnabled(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: rowIdParamSchema }) id: number,
    @Body({ schema: setCollectionEnabledBodySchema }) body: SetCollectionEnabledBody,
  ): Promise<AdminAllowedSource> {
    assertExpectedAccount(admin.id, body.expectedAccountId);
    return this.collection.setSourceEnabled(admin.id, id, body.enabled);
  }
}

/** 관심 키워드 (#434, ADR-0233; N07 §9): guarded, named and recorded as the sources. */
@ApiTags('admin')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@Controller('admin/interest-keywords')
@UseGuards(SessionGuard, AdminGuard, OnboardedGuard)
export class AdminInterestKeywordsController {
  constructor(private readonly collection: CollectionAdminService) {}

  @Get()
  @ApiOperation({
    operationId: 'adminListInterestKeywords',
    summary:
      '관심 키워드 (#434): every keyword, turned-off ones too, in the order added, each with its ' +
      'category, whether it is on and its collection state',
  })
  @ApiData(adminInterestKeywordSchema.array())
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED')
  adminListInterestKeywords(): Promise<AdminInterestKeyword[]> {
    return this.collection.listKeywords();
  }

  @Post()
  @ApiOperation({
    operationId: 'adminCreateInterestKeyword',
    summary:
      'Add a keyword, turned on, with its category or none. One another keyword has, case ' +
      'ignored, is refused naming keyword; an unknown category is NOT_FOUND naming categoryId',
  })
  @ApiData(adminInterestKeywordSchema, 201)
  @ApiErrors(...WRITE_ERRORS)
  adminCreateInterestKeyword(
    @CurrentUser() admin: SessionUser,
    @Body({ schema: createInterestKeywordBodySchema }) body: CreateInterestKeywordBody,
  ): Promise<AdminInterestKeyword> {
    const { expectedAccountId, ...fields } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.collection.createKeyword(admin.id, fields);
  }

  @Put(':id/category')
  @ApiOperation({
    operationId: 'adminSetInterestKeywordCategory',
    summary:
      'Set a keyword’s category, or none (its text never changes). The value it has already ' +
      'records nothing',
  })
  @ApiData(adminInterestKeywordSchema)
  @ApiErrors(...WRITE_ERRORS)
  adminSetInterestKeywordCategory(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: rowIdParamSchema }) id: number,
    @Body({ schema: setInterestKeywordCategoryBodySchema }) body: SetInterestKeywordCategoryBody,
  ): Promise<AdminInterestKeyword> {
    assertExpectedAccount(admin.id, body.expectedAccountId);
    return this.collection.setKeywordCategory(admin.id, id, body.categoryId);
  }

  @Put(':id/enabled')
  @ApiOperation({
    operationId: 'adminSetInterestKeywordEnabled',
    summary: 'Turn a keyword on or off (never deleted). The value it has already records nothing',
  })
  @ApiData(adminInterestKeywordSchema)
  @ApiErrors(...WRITE_ERRORS)
  adminSetInterestKeywordEnabled(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: rowIdParamSchema }) id: number,
    @Body({ schema: setCollectionEnabledBodySchema }) body: SetCollectionEnabledBody,
  ): Promise<AdminInterestKeyword> {
    assertExpectedAccount(admin.id, body.expectedAccountId);
    return this.collection.setKeywordEnabled(admin.id, id, body.enabled);
  }
}
