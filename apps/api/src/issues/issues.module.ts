import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DbModule } from '../infra/db/db.module.js';
import { RedisModule } from '../infra/redis/redis.module.js';
import { AdminIssuesController } from './admin-issues.controller.js';
import { IssueTriageService } from './issue-triage.service.js';

@Module({
  imports: [DbModule, RedisModule, AuthModule],
  controllers: [AdminIssuesController],
  providers: [IssueTriageService],
})
export class IssuesModule {}
