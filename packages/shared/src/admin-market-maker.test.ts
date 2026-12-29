import { describe, expect, it } from 'vitest';
import { adminMarketMakerOperationSchema } from './admin-market-maker.js';

describe('the market maker operation an administrator reads', () => {
  const operation = {
    state: null,
    fault: null,
    trialRequired: false,
    trialCapLocked: false,
    incidentKey: null,
    protection: null,
    trial: null,
  };

  it('preserves signed YES quantities and UTC trial times without rounding (#421)', () => {
    const reading = {
      status: 'observing',
      totalQty: '9007199254740993',
      netQty: '-9007199254740993',
      minQty: 10,
      biasBp: 4000,
      windowSeconds: 60,
      startedAt: '2026-12-15T01:00:00.000Z',
      deadline: '2026-12-15T01:01:00.000Z',
    };
    const parse = (observation: unknown) =>
      adminMarketMakerOperationSchema.safeParse({
        ...operation,
        state: 'trial',
        trialCapLocked: true,
        trial: { limitQty: 5, filledQty: 3, liveQty: 1, remainingQty: 1, observation },
      });
    for (const patch of [
      {},
      { status: 'expired' },
      { status: 'waiting', startedAt: null, deadline: null, totalQty: '0', netQty: '0' },
      { status: 'passed', biasBp: 0, totalQty: '10', netQty: '0' },
    ])
      expect(parse({ ...reading, ...patch }).data?.trial?.observation).toEqual({
        ...reading,
        ...patch,
      });
    expect(parse(null).success).toBe(true);
    for (const patch of [
      { netQty: '-0' },
      { netQty: '01' },
      { totalQty: '-1' },
      { netQty: 1 },
      { status: 'expanded' },
      { minQty: 0 },
      { biasBp: 10001 },
      { windowSeconds: 0 },
      { deadline: 'soon' },
    ])
      expect(parse({ ...reading, ...patch }).success).toBe(false);
  });

  it('carries the figures of the entry into protection', () => {
    const protection = {
      reason: 'cumulative_risk',
      enteredAt: '2026-12-15T01:00:03.000Z',
      signal: {
        kind: 'loss',
        since: '2026-12-15T01:00:00.000Z',
        to: '2026-12-15T01:00:03.000Z',
        holdSeconds: 3,
        lossCoin: '3600',
        limitCoin: '3500',
        settings: { 'market_maker.protection_loss_coin': '2026-12-01T00:00:00.000Z' },
      },
    };
    const state = { ...operation, state: 'protected', protection };
    expect(adminMarketMakerOperationSchema.parse(state)).toEqual(state);
    expect(
      adminMarketMakerOperationSchema.safeParse({
        ...state,
        protection: { ...protection, signal: null },
      }).success,
    ).toBe(false);
  });
});
