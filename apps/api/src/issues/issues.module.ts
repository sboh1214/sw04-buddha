import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DbModule } from '../infra/db/db.module.js';
import { RedisModule } from '../infra/redis/redis.module.js';
import { JobsModule } from '../jobs/jobs.module.js';
import { AdminDraftReviewsController } from './admin-draft-reviews.controller.js';
import { DraftReviewsService } from './draft-reviews.service.js';
import { UrgentIssueService } from './urgent-issue.service.js';
import { AdminIssuesController } from './admin-issues.controller.js';
import { IssueTriageService } from './issue-triage.service.js';

@Module({
  imports: [DbModule, RedisModule, AuthModule, JobsModule],
  controllers: [AdminIssuesController, AdminDraftReviewsController],
  providers: [IssueTriageService, UrgentIssueService, DraftReviewsService],
})
export class IssuesModule {}
