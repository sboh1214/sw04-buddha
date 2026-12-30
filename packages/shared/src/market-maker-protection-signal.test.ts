import { describe, expect, it } from 'vitest';
import {
  MARKET_MAKER_PROTECTION_REASON_OF,
  MARKET_MAKER_PROTECTION_REASONS,
  marketMakerProtectionCountsSchema,
  marketMakerProtectionSignalSchema,
  marketMakerSignalFactsSchema,
} from './market-maker-protection-signal.js';

const settings = { 'market_maker.protection_window_seconds': '2026-12-01T00:00:00.000Z' };
const flow = {
  kind: 'flow',
  from: '2026-12-15T00:59:00.000Z',
  to: '2026-12-15T01:00:00.000Z',
  windowSeconds: 60,
  totalQty: '40',
  netQty: '-34',
  biasBp: 8_500,
  minQty: 30,
  limitBp: 8_000,
  settings,
};
const loss = {
  kind: 'loss',
  since: '2026-12-15T01:00:00.000Z',
  to: '2026-12-15T01:00:03.000Z',
  holdSeconds: 3,
  lossCoin: '9007199254740993',
  limitCoin: '3500',
  settings,
};
const trial = {
  kind: 'trial',
  from: '2026-12-15T00:59:00.000Z',
  to: '2026-12-15T01:00:00.000Z',
  windowSeconds: 60,
  totalQty: '4',
  netQty: '4',
  biasBp: 10_000,
  minQty: 10,
  limitBp: 4_000,
  capQty: 5,
};

describe('the values behind a protection', () => {
  it('gives an alert flat parameters and reads them back beside its own', () => {
    for (const signal of [flow, loss, trial]) {
      const facts = marketMakerSignalFactsSchema.parse(signal);
      const { settings: _, ...flat } = { settings: null, ...signal };
      expect(facts).toEqual(flat);
      expect(marketMakerSignalFactsSchema.parse({ ...facts, eventId: '7' })).toEqual(flat);
    }
    expect(marketMakerSignalFactsSchema.safeParse({ ...flow, biasBp: null }).success).toBe(false);
  });

  it('has one shape for each reason', () => {
    const reasons = [flow, loss, trial].map((signal) => {
      const parsed = marketMakerProtectionSignalSchema.parse(signal);
      expect(parsed).toEqual(signal);
      return MARKET_MAKER_PROTECTION_REASON_OF[parsed.kind];
    });
    expect(reasons).toEqual([...MARKET_MAKER_PROTECTION_REASONS]);
  });

  it.each([
    { ...flow, kind: 'other' },
    { ...flow, totalQty: 40 },
    { ...flow, netQty: '-0' },
    { ...flow, biasBp: 10_001 },
    { ...flow, settings: undefined },
    { ...flow, lossCoin: '1' },
    { ...loss, since: null },
    { ...loss, lossCoin: '-1' },
    { ...trial, capQty: 0 },
    { ...trial, from: null },
    { ...trial, to: 'now' },
  ])('refuses an incomplete or mixed signal %#', (signal) => {
    expect(marketMakerProtectionSignalSchema.safeParse(signal).success).toBe(false);
  });

  it('counts entries for every reason', () => {
    const counts = {
      directional_flow: '2',
      cumulative_risk: '0',
      trial_timeout: '1',
    };
    expect(marketMakerProtectionCountsSchema.parse(counts)).toEqual(counts);
    expect(
      marketMakerProtectionCountsSchema.safeParse({ ...counts, trial_timeout: undefined }).success,
    ).toBe(false);
  });
});
