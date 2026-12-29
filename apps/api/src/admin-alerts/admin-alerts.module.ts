import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DbModule } from '../infra/db/db.module.js';
import { RedisModule } from '../infra/redis/redis.module.js';
import { MailModule } from '../mail/mail.module.js';
import { ReleaseSettingsModule } from '../release-settings/release-settings.module.js';
import { SmsModule } from '../sms/sms.module.js';
import { AdminAlertDispatcher } from './admin-alert-dispatcher.js';
import { AdminAlertsController } from './admin-alerts.controller.js';
import { AdminAlertsService } from './admin-alerts.service.js';

/**
 * 관리자 알림 발송함과 전달 기록 (#397, ADR-0218): the one dispatcher of the admin alert outbox
 * (AdminAlertDispatcher, which sends through the SMS and mail senders this process holds) and the
 * admins' list, `GET /admin/alerts`. Producers write through @buddha/db `enqueueAdminAlert`, from
 * the API or the worker. Guards are instantiated in the module that declares the controller, so
 * DbModule and RedisModule are imported for AdminGuard.
 */
@Module({
  imports: [DbModule, RedisModule, AuthModule, MailModule, ReleaseSettingsModule, SmsModule],
  controllers: [AdminAlertsController],
  providers: [AdminAlertsService, AdminAlertDispatcher],
  exports: [AdminAlertDispatcher],
})
export class AdminAlertsModule {}
