import { Body, Controller, Get, HttpCode, Inject, Post, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { changeLiquidityPreset, listLiquidityPresets, type Db } from '@buddha/db';
import {
  changeLiquidityPresetBodySchema,
  liquidityPresetListSchema,
  liquidityPresetSchema,
  type ChangeLiquidityPresetBody,
  type LiquidityPreset,
  type ReleaseSettingsRegistry,
} from '@buddha/shared';
import { AdminGuard } from '../auth/admin.guard.js';
import { type SessionUser } from '../auth/auth.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { assertExpectedAccount } from '../auth/expected-account.js';
import { SessionGuard } from '../auth/session.guard.js';
import { ApiData, ApiErrors } from '../common/openapi/api-response.decorators.js';
import { DB } from '../infra/db/db.provider.js';
import { OnboardedGuard } from '../onboarding/onboarded.guard.js';
import { SESSION_SECURITY_SCHEME } from '../openapi/document.js';
import { RELEASE_SETTINGS_REGISTRY } from '../release-settings/release-settings.registry.js';
import { presetRefusal } from './liquidity-preset-error.js';

@ApiTags('admin')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@Controller('admin/liquidity-presets')
@UseGuards(SessionGuard, AdminGuard, OnboardedGuard)
export class AdminLiquidityPresetsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(RELEASE_SETTINGS_REGISTRY) private readonly registry: ReleaseSettingsRegistry,
  ) {}

  @Get()
  @ApiOperation({
    operationId: 'adminListLiquidityPresets',
    summary:
      'Read immutable liquidity presets, standard first and newest version first. Only active heads may be selected.',
  })
  @ApiData(liquidityPresetListSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED')
  async list(): Promise<{ items: LiquidityPreset[] }> {
    return { items: await listLiquidityPresets(this.db, this.registry) };
  }

  @Post()
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminChangeLiquidityPreset',
    summary:
      'One admin creates, revises one settings group or archives a named liquidity preset. No market changes.',
  })
  @ApiData(liquidityPresetSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  change(
    @CurrentUser() admin: SessionUser,
    @Body({ schema: changeLiquidityPresetBodySchema }) body: ChangeLiquidityPresetBody,
  ): Promise<LiquidityPreset> {
    const { expectedAccountId, ...change } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    // The revision insert appends its matching admin_actions entry in this transaction (0125).
    return this.db
      .transaction((tx) => changeLiquidityPreset(tx, admin.id, change))
      .catch(presetRefusal);
  }
}
