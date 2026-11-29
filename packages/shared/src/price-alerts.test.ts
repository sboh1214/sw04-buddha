import { describe, expect, it } from 'vitest';
import { MARKET_STATUSES, RELEASE_SETTING_STATUSES, type ReleaseSettingStatus } from './enums.js';
import { PUBLIC_MARKET_STATUSES } from './market.js';
import {
  PRICE_ALERT_INTERVAL_MAX_HOURS,
  PRICE_ALERT_MARKET_STATUSES,
  PRICE_ALERT_THRESHOLD_MAX_PP,
  canEnablePriceAlert,
  priceAlertRule,
  priceAlertRuleSchema,
} from './price-alerts.js';
import type { ReleaseSettingReading } from './release-settings.js';

/** A reading of `status`: no value while undecided, `value` otherwise. */
const reading = (status: ReleaseSettingStatus, value: number): ReleaseSettingReading<number> =>
  status === 'undecided' ? { key: 'k', status, value: null } : { key: 'k', status, value };

describe('priceAlertRule (#146, 146-4)', () => {
  it('is the rule only when both readings are 승인됨, and never shows a proposal or test value', () => {
    for (const threshold of RELEASE_SETTING_STATUSES) {
      for (const interval of RELEASE_SETTING_STATUSES) {
        const rule = priceAlertRule(reading(threshold, 5), reading(interval, 6));
        expect(rule, `${threshold}/${interval}`).toEqual(
          threshold === 'approved' && interval === 'approved'
            ? { thresholdPp: 5, intervalHours: 6 }
            : null,
        );
      }
    }
  });
});

describe('priceAlertRuleSchema (#146, 146-9)', () => {
  it('takes the bounds the two settings take, whole numbers only', () => {
    for (const rule of [
      { thresholdPp: 1, intervalHours: 1 },
      { thresholdPp: PRICE_ALERT_THRESHOLD_MAX_PP, intervalHours: PRICE_ALERT_INTERVAL_MAX_HOURS },
    ]) {
      expect(priceAlertRuleSchema.parse(rule)).toEqual(rule);
    }
    for (const rule of [
      { thresholdPp: 0, intervalHours: 1 },
      { thresholdPp: 99, intervalHours: 1 },
      { thresholdPp: 1.5, intervalHours: 1 },
      { thresholdPp: 5, intervalHours: 0 },
      { thresholdPp: 5, intervalHours: 25 },
      { thresholdPp: 5, intervalHours: 1.5 },
      { thresholdPp: '5', intervalHours: 6 },
      { thresholdPp: 5 },
    ]) {
      expect(priceAlertRuleSchema.safeParse(rule).success, JSON.stringify(rule)).toBe(false);
    }
    expect(Object.keys(priceAlertRuleSchema.shape)).toEqual(['thresholdPp', 'intervalHours']);
  });
});

describe('canEnablePriceAlert (#146, 146-8, ADR-0183 I-12)', () => {
  const closeAt = new Date('2026-12-01T00:00:00.000Z');
  const before = new Date(closeAt.getTime() - 1);
  const after = new Date(closeAt.getTime() + 1);

  it('lists the public statuses before the close: 개장 예정, 거래 중, 전체 거래 중단', () => {
    expect(PRICE_ALERT_MARKET_STATUSES).toEqual(['scheduled', 'open', 'paused']);
    for (const status of PRICE_ALERT_MARKET_STATUSES) {
      expect(PUBLIC_MARKET_STATUSES).toContain(status);
    }
  });

  it('is true exactly for scheduled, open and paused before close_at, across every status', () => {
    expect(MARKET_STATUSES).toHaveLength(11);
    for (const status of MARKET_STATUSES) {
      expect(canEnablePriceAlert({ status, closeAt }, before), status).toBe(
        (['scheduled', 'open', 'paused'] as string[]).includes(status),
      );
    }
  });

  it('is false from close_at on, before the worker moves an open or a paused market (the intake’s 마감)', () => {
    for (const status of MARKET_STATUSES) {
      expect(canEnablePriceAlert({ status, closeAt }, closeAt), `${status} at`).toBe(false);
      expect(canEnablePriceAlert({ status, closeAt }, after), `${status} after`).toBe(false);
    }
  });
});
