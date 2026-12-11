import { type FactoryProvider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ADMIN_ALERT_OUTBOUND_IN_PRODUCTION } from '@buddha/shared';
import { type Env } from '../config/env.js';

/**
 * Whether the admin alert dispatcher hands deliveries to the SMS and mail senders (ADR-0218 결정
 * 7): a boolean. createTestApp overrides it per suite (`adminAlertOutbound`), so
 * admin-alert-outbound.test.ts is what runs the factory below.
 */
export const ADMIN_ALERT_OUTBOUND = Symbol('ADMIN_ALERT_OUTBOUND');

/**
 * Production sends only once ADMIN_ALERT_OUTBOUND_IN_PRODUCTION is true — a code change after the
 * owner's answer, never an environment value someone could set by mistake. Every other
 * environment sends through the senders it is configured with: the development SMS sender and
 * Mailpit locally and in the e2e stack (NODE_ENV=production refuses SMS_PROVIDER=dev, and the
 * development sender texts nobody).
 */
export function adminAlertOutbound(nodeEnv: Env['NODE_ENV']): boolean {
  return nodeEnv !== 'production' || ADMIN_ALERT_OUTBOUND_IN_PRODUCTION;
}

export const adminAlertOutboundProvider: FactoryProvider<boolean> = {
  provide: ADMIN_ALERT_OUTBOUND,
  inject: [ConfigService],
  useFactory: (config: ConfigService<Env, true>): boolean =>
    adminAlertOutbound(config.get('NODE_ENV', { infer: true })),
};
