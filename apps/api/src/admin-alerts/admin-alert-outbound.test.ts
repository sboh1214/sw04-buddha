/**
 * Whether admin alerts leave the service (ADR-0218 결과 2): production sends no SMS or mail until
 * ADMIN_ALERT_OUTBOUND_IN_PRODUCTION is turned on after the owner's answer; every other environment
 * sends through its configured (development or in-memory) senders.
 */
import { ADMIN_ALERT_OUTBOUND_IN_PRODUCTION } from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import { adminAlertOutbound } from './admin-alert-outbound.js';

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
