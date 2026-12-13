import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DbModule } from '../infra/db/db.module.js';
import { RedisModule } from '../infra/redis/redis.module.js';
import {
  AdminInterestKeywordsController,
  AdminSourcesController,
} from './admin-collection.controller.js';
import { CollectionAdminService } from './collection-admin.service.js';

/**
 * 허용 출처와 관심 키워드 (#434, ADR-0233): the admins' lists the collector (#438) and the
 * classifier (#441) are to read through @buddha/db's readers. DbModule and RedisModule are imported
 * for AdminGuard, which reads the role through the Redis cache and is instantiated in the module
 * that declares the controller.
 */
@Module({
  imports: [DbModule, RedisModule, AuthModule],
  controllers: [AdminSourcesController, AdminInterestKeywordsController],
  providers: [CollectionAdminService],
})
export class SourcesModule {}
