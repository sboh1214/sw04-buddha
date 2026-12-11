/**
 * Whether admin alerts leave the service (ADR-0218 결정 7): production sends no SMS or mail until
 * ADMIN_ALERT_OUTBOUND_IN_PRODUCTION is turned on after the owner's answer (결과 5); every other
 * environment sends through its configured (development or in-memory) senders. createTestApp
 * overrides ADMIN_ALERT_OUTBOUND, so this is the only test that resolves the provider production
 * uses — through Nest's injector, from the environment as the API parses it.
 */
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { ADMIN_ALERT_OUTBOUND_IN_PRODUCTION } from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import { type Env, envSchema } from '../config/env.js';
import {
  ADMIN_ALERT_OUTBOUND,
  adminAlertOutbound,
  adminAlertOutboundProvider,
} from './admin-alert-outbound.js';

const base = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/buddha',
  REDIS_URL: 'redis://localhost:6379',
  BETTER_AUTH_SECRET: 'x'.repeat(32),
  // Required in production (#70); what it is does not matter here.
  PHONE_HASH_KEY: 'p'.repeat(32),
} as const;

/** ADMIN_ALERT_OUTBOUND as the module's provider resolves it from `raw`, parsed as at boot. */
async function resolve(raw: Record<string, string>): Promise<boolean> {
  const env = envSchema.parse({ ...base, ...raw });
  const config = { get: (key: keyof Env) => env[key] };
  const moduleRef = await Test.createTestingModule({
    providers: [adminAlertOutboundProvider, { provide: ConfigService, useValue: config }],
  }).compile();
  try {
    return moduleRef.get<boolean>(ADMIN_ALERT_OUTBOUND);
  } finally {
    await moduleRef.close();
  }
}

describe('adminAlertOutbound', () => {
  it('keeps production from sending until the owner answers the privacy question', () => {
    expect(ADMIN_ALERT_OUTBOUND_IN_PRODUCTION).toBe(false);
    expect(adminAlertOutbound('production')).toBe(false);
  });

  it('sends outside production, through the senders the environment configures', () => {
    expect(adminAlertOutbound('development')).toBe(true);
    expect(adminAlertOutbound('test')).toBe(true);
  });
});

describe('adminAlertOutboundProvider', () => {
  it('provides false to a production API, whatever else its environment holds', async () => {
    expect(await resolve({ NODE_ENV: 'production' })).toBe(false);
    expect(
      await resolve({
        NODE_ENV: 'production',
        SMS_PROVIDER: 'aligo',
        ALIGO_API_KEY: 'api-key',
        ALIGO_USER_ID: 'buddha',
        ALIGO_SENDER: '0212345678',
      }),
    ).toBe(false);
  });

  it('provides true outside production', async () => {
    expect(await resolve({ NODE_ENV: 'development' })).toBe(true);
    expect(await resolve({ NODE_ENV: 'test' })).toBe(true);
  });
});
