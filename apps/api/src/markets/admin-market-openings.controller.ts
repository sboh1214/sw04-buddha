import { Controller, Get, Inject, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { clockTimestamp, readMarketOpeningBudget, schema, type Db } from '@buddha/db';
import {
  adminMarketOpeningsSchema,
  type AdminMarketOpenings,
  type ReleaseSettingsRegistry,
} from '@buddha/shared';
import { and, asc, eq } from 'drizzle-orm';
import { AdminGuard } from '../auth/admin.guard.js';
import { SessionGuard } from '../auth/session.guard.js';
import { ApiData, ApiErrors } from '../common/openapi/api-response.decorators.js';
import { DB } from '../infra/db/db.provider.js';
import { OnboardedGuard } from '../onboarding/onboarded.guard.js';
import { SESSION_SECURITY_SCHEME } from '../openapi/document.js';
import { RELEASE_SETTINGS_REGISTRY } from '../release-settings/release-settings.registry.js';
import { readAssignedAdmins } from './market-assigned-admin.js';
import { readOpenReadinessOf } from './market-open-readiness.js';

@ApiTags('admin')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@Controller('admin/market-openings')
@UseGuards(SessionGuard, AdminGuard, OnboardedGuard)
export class AdminMarketOpeningsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(RELEASE_SETTINGS_REGISTRY) private readonly registry: ReleaseSettingsRegistry,
  ) {}

  @Get()
  @ApiOperation({
    operationId: 'adminMarketOpenings',
    summary:
      'Scheduled openings and public holds in time order. Each funding check is independent and reserves no Coin.',
  })
  @ApiData(adminMarketOpeningsSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED')
  list(): Promise<AdminMarketOpenings> {
    // The normal list is paged by creation time. Older holds and first-in-line
    // schedules must remain visible even when they fall off that page.
    return this.db.transaction(
      async (tx) => {
        const now = await clockTimestamp(tx);
        const asOf = now.toISOString();
        const { markets: m, marketLiquidityVersions: v } = schema;
        const rows = await tx
          .select({
            market: {
              id: m.id,
              title: m.title,
              scheduledOpenAt: m.scheduledOpenAt,
              closeAt: m.closeAt,
              status: m.status,
              statusEventId: m.statusEventId,
              currentLiquidityVersion: m.currentLiquidityVersion,
              assignedAdminId: m.assignedAdminId,
            },
            budgetCoin: v.budgetCoin,
          })
          .from(m)
          .innerJoin(v, and(eq(v.marketId, m.id), eq(v.version, m.currentLiquidityVersion)))
          .where(eq(m.status, 'scheduled'))
          .orderBy(asc(m.scheduledOpenAt), asc(m.id));
        if (!rows.length) return { asOf, markets: [] };
        const admins = await readAssignedAdmins(
          tx,
          rows.map(({ market }) => market),
        );
        const readiness = await readOpenReadinessOf(
          tx,
          rows.map(({ market: row }) => ({
            row,
            assignedAdmin: admins.get(row.id) ?? null,
          })),
          now,
        );
        const budgetFor = await readMarketOpeningBudget(tx, this.registry);
        return {
          asOf,
          markets: rows.map(({ market, budgetCoin }, i) => ({
            id: market.id,
            title: market.title,
            // `markets_approved_terms_check`: a SCHEDULED market has one.
            scheduledOpenAt: market.scheduledOpenAt!.toISOString(),
            closeAt: market.closeAt.toISOString(),
            openReadiness: readiness[i]!,
            budget: budgetFor(budgetCoin),
          })),
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }
}
