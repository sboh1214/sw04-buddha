import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DbModule } from '../infra/db/db.module.js';
import { RedisModule } from '../infra/redis/redis.module.js';
import { JobsModule } from '../jobs/jobs.module.js';
import { MarketsModule } from '../markets/markets.module.js';
import { AdminSeriesPlansController } from './admin-series-plans.controller.js';
import { AdminSeriesController } from './admin-series.controller.js';
import { SeriesAdminService } from './series-admin.service.js';
import { SeriesPlansService } from './series-plans.service.js';

@Module({
  imports: [DbModule, RedisModule, AuthModule, JobsModule, MarketsModule],
  controllers: [AdminSeriesController, AdminSeriesPlansController],
  providers: [SeriesAdminService, SeriesPlansService],
})
export class SeriesModule {}
