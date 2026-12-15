import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DbModule } from '../infra/db/db.module.js';
import { RedisModule } from '../infra/redis/redis.module.js';
import { MarketsModule } from '../markets/markets.module.js';
import { AdminSeriesController } from './admin-series.controller.js';
import { SeriesAdminService } from './series-admin.service.js';

@Module({
  imports: [DbModule, RedisModule, AuthModule, MarketsModule],
  controllers: [AdminSeriesController],
  providers: [SeriesAdminService],
})
export class SeriesModule {}
