import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DbModule } from '../infra/db/db.module.js';
import { RedisModule } from '../infra/redis/redis.module.js';
import { AdminCalendarController } from './admin-calendar.controller.js';
import { CalendarAdminService } from './calendar-admin.service.js';

@Module({
  imports: [DbModule, RedisModule, AuthModule],
  controllers: [AdminCalendarController],
  providers: [CalendarAdminService],
})
export class CalendarModule {}
