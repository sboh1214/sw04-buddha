import { describe, expect, it } from 'vitest';
import { adminMarketMakerOperationSchema } from './admin-market-maker.js';
import {
  MARKET_MAKER_CONTROL_REFUSALS,
  approveMarketMakerTrialBodySchema,
  applyMarketMakerSettingsBodySchema,
  marketMakerSettingsGroup,
  expandMarketMakerTrialBodySchema,
  marketMakerControlPayloadSchema,
  requestMarketMakerControlBodySchema,
  switchMarketMakerBodySchema,
} from './market-maker-controls.js';
const body = {
  expectedAccountId: 'admin',
  baseVersion: 1,
  baseControlGeneration: '1',
  reason: '근거',
  change: { action: 'stop' },
};
describe('private fixed maker controls wire', () => {
  it('admits only a complete version delta, never funding or global risk in the settings action (#426)', () => {
    const volume = { quantity: 1, levels: 2, safetyTicks: 1, maxLossCoin: '80' };
    const input = (patch: Record<string, unknown>) => ({
      ...body,
      change: { action: 'settings', settings: { ...volume, ...patch } },
    });
    const caps = { supplyIncreaseCap: 1, supplyDecreaseCap: 2, trialCap: 3 };
    expect(applyMarketMakerSettingsBodySchema.parse(input(caps))).toEqual(input(caps));
    expect(requestMarketMakerControlBodySchema.safeParse(input(caps)).success).toBe(false);
    for (const patch of [
      { supplyIncreaseCap: 1 },
      { supplyDecreaseCap: 2 },
      { trialCap: null },
      { trialCap: 0 },
      { b: 0 },
      { haltAtBp: 8000 },
      { budgetCoin: '500' },
    ]) {
      expect(applyMarketMakerSettingsBodySchema.safeParse(input(patch)).success).toBe(false);
    }
    const before = { ...volume, ...caps, b: 100, maxLossCoin: 80n };
    expect(marketMakerSettingsGroup(before, { ...before })).toBe('unchanged');
    expect(marketMakerSettingsGroup(before, { ...before, b: 101 })).toBe('sensitivity');
    for (const change of [
      { maxLossCoin: 81n },
      { quantity: 2 },
      { levels: 1 },
      { safetyTicks: 2 },
      { supplyIncreaseCap: 2 },
      { supplyDecreaseCap: 1 },
      { trialCap: 1 },
    ]) {
      expect(marketMakerSettingsGroup(before, { ...before, ...change })).toBe('volume');
      expect(marketMakerSettingsGroup(before, { ...before, ...change, b: 101 })).toBe('mixed');
    }
  });
  it('reads later version history without enabling those changes on older write routes (#426)', () => {
    const settings = { maxLossCoin: '100', quantity: 2, levels: 1, safetyTicks: 1 };
    for (const extra of [
      { b: 200 },
      { supplyIncreaseCap: 20, supplyDecreaseCap: 100, trialCap: 5 },
    ]) {
      const change = { action: 'settings', settings: { ...settings, ...extra } };
      const history = {
        change,
        baseVersion: 1,
        baseControlGeneration: '1',
        beforeDesiredEnabled: true,
        beforeConfig: { ...settings, budgetCoin: '1000', b: 100 },
        demandSnapshot: null,
      };
      expect(marketMakerControlPayloadSchema.parse(history)).toEqual(history);
      expect(requestMarketMakerControlBodySchema.safeParse({ ...body, change }).success).toBe(
        false,
      );
      expect(switchMarketMakerBodySchema.safeParse({ ...body, change }).success).toBe(false);
    }
  });
  it('restricts immediate operation to a reviewed stop or resume (#422)', () => {
    for (const action of ['stop', 'resume']) {
      const input = { ...body, change: { action } };
      expect(switchMarketMakerBodySchema.parse({ ...input, reason: ' 근거 ' })).toEqual(input);
    }
    for (const patch of [
      { expectedAccountId: undefined },
      { reason: '   ' },
      { reason: 'x'.repeat(501) },
      { baseVersion: 0 },
      { baseControlGeneration: '9223372036854775807' },
      { change: { action: 'stop', additionalCoin: '1000' } },
      { change: { action: 'resume', trialCap: 10 } },
      {
        change: {
          action: 'settings',
          settings: { maxLossCoin: '100', quantity: 2, levels: 1, safetyTicks: 1 },
        },
      },
      { change: { action: 'increase', additionalCoin: '1000' } },
      { requestId: 'other' },
    ]) {
      expect(switchMarketMakerBodySchema.safeParse({ ...body, ...patch }).success).toBe(false);
    }
  });
  it('accepts only the admin, pinned trial version and expansion reason (#421)', () => {
    const expansion = {
      expectedAccountId: body.expectedAccountId,
      baseVersion: body.baseVersion,
      baseControlGeneration: body.baseControlGeneration,
      reason: '확대 근거',
    };
    expect(expandMarketMakerTrialBodySchema.parse({ ...expansion, reason: ' 확대 근거 ' })).toEqual(
      expansion,
    );
    for (const patch of [
      { expectedAccountId: undefined },
      { reason: ' ' },
      { reason: 'x'.repeat(501) },
      { baseVersion: 0 },
      { baseControlGeneration: undefined },
      { baseControlGeneration: '9223372036854775807' },
      { incidentKey: 'a'.repeat(64) },
      { change: { action: 'resume' } },
      { status: 'passed' },
      { limitQty: 20 },
    ]) {
      expect(expandMarketMakerTrialBodySchema.safeParse({ ...expansion, ...patch }).success).toBe(
        false,
      );
    }
  });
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
        state: 'trial',
        fault: null,
        trialRequired: false,
        trial: { limitQty: 5, filledQty: 3, liveQty: 1, remainingQty: 1, observation },
      });
    expect(parse(reading).data?.trial?.observation).toEqual(reading);
    const expired = { ...reading, status: 'expired' };
    expect(parse(expired).data?.trial?.observation).toEqual(expired);
    expect(
      parse({
        ...reading,
        status: 'waiting',
        startedAt: null,
        deadline: null,
        totalQty: '0',
        netQty: '0',
      }).success,
    ).toBe(true);
    expect(
      parse({ ...reading, status: 'passed', biasBp: 0, totalQty: '10', netQty: '0' }).success,
    ).toBe(true);
    expect(parse(undefined).success).toBe(true);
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
  it('pins one trial to the reviewed incident and rejects caller-selected quantities (#420)', () => {
    const trial = {
      expectedAccountId: body.expectedAccountId,
      baseVersion: body.baseVersion,
      baseControlGeneration: body.baseControlGeneration,
      incidentKey: 'c0'.repeat(32),
      reason: '  근거  ',
    };
    expect(approveMarketMakerTrialBodySchema.parse(trial)).toEqual({ ...trial, reason: '근거' });
    for (const patch of [
      { expectedAccountId: undefined },
      { reason: '  ' },
      { reason: 'x'.repeat(501) },
      { baseControlGeneration: '9223372036854775807' },
      { baseVersion: 0 },
      { incidentKey: undefined },
      { incidentKey: 'a'.repeat(63) },
      { incidentKey: 'z'.repeat(64) },
      { incidentKey: 'a'.repeat(65) },
      { limitQty: 100 },
      { change: { action: 'resume' } },
    ]) {
      expect(approveMarketMakerTrialBodySchema.safeParse({ ...trial, ...patch }).success).toBe(
        false,
      );
    }
  });
  it('only initial funding checks market count and the cumulative loss budget (#413, #415)', () => {
    expect(MARKET_MAKER_CONTROL_REFUSALS).toContain('allocation_limit');
    expect(MARKET_MAKER_CONTROL_REFUSALS).not.toContain('market_count_limit');
    expect(MARKET_MAKER_CONTROL_REFUSALS).not.toContain('loss_budget');
  });
  it('requires explicit account, nonempty bounded reason and a fixed operation generation', () => {
    expect(requestMarketMakerControlBodySchema.safeParse(body).success).toBe(true);
    for (const patch of [
      { expectedAccountId: undefined },
      { reason: '' },
      { reason: 'x'.repeat(501) },
      { baseControlGeneration: '0' },
      { baseVersion: 0 },
      { baseControlGeneration: '9223372036854775807' },
    ])
      expect(requestMarketMakerControlBodySchema.safeParse({ ...body, ...patch }).success).toBe(
        false,
      );
  });
  it.each(['', '0', '-1', '1.2', '1e3', 'Infinity', 'x', '1000000000000001'])(
    'rejects malformed Coin %s without throwing',
    (value) => {
      expect(() =>
        requestMarketMakerControlBodySchema.safeParse({
          ...body,
          change: {
            action: 'settings',
            settings: { maxLossCoin: value, levels: 1, quantity: 1, safetyTicks: 0 },
          },
        }),
      ).not.toThrow();
      expect(
        requestMarketMakerControlBodySchema.safeParse({
          ...body,
          change: {
            action: 'settings',
            settings: { maxLossCoin: value, levels: 1, quantity: 1, safetyTicks: 0 },
          },
        }).success,
      ).toBe(false);
    },
  );
  it.each(['', '0', '-1', '1.2', 'x', '999999999999999999999999'])(
    'rejects malformed generation %s without throwing',
    (baseControlGeneration) => {
      expect(() =>
        requestMarketMakerControlBodySchema.safeParse({ ...body, baseControlGeneration }),
      ).not.toThrow();
      expect(
        requestMarketMakerControlBodySchema.safeParse({ ...body, baseControlGeneration }).success,
      ).toBe(false);
    },
  );
  it('rejects hidden fields, self-selected amounts on stop and missing demand evidence', () => {
    for (const change of [
      { action: 'stop', additionalCoin: '10' },
      { action: 'resume', b: 100 },
      { action: 'increase', additionalCoin: '10' },
      {
        action: 'settings',
        settings: { maxLossCoin: '100', levels: 1, quantity: 1, safetyTicks: 0, b: 123 },
      },
    ])
      expect(requestMarketMakerControlBodySchema.safeParse({ ...body, change }).success).toBe(
        false,
      );
  });
});
