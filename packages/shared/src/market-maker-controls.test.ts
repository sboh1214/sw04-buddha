import { describe, expect, it } from 'vitest';
import {
  MARKET_MAKER_CONTROL_REFUSALS,
  approveMarketMakerTrialBodySchema,
  applyMarketMakerSettingsBodySchema,
  marketMakerSettingsGroup,
  expandMarketMakerTrialBodySchema,
  increaseMarketMakerBudgetBodySchema,
  marketMakerControlPayloadSchema,
  switchMarketMakerBodySchema,
} from './market-maker-controls.js';
const body = {
  expectedAccountId: 'admin',
  baseVersion: 1,
  baseControlGeneration: '1',
  reason: '근거',
  change: { action: 'stop' },
};
const settings = {
  b: 100,
  maxLossCoin: '80',
  quantity: 1,
  safetyTicks: 1,
  supplyIncreaseCap: 1,
  supplyDecreaseCap: 2,
  trialCap: 3,
};
const demand = {
  from: '2026-12-01T00:00:00.000Z',
  to: '2026-12-02T00:00:00.000Z',
  independentParticipants: '다른 사람 20명',
  bidirectionalTrading: '양방향 거래',
  actualDemand: '주문이 이어짐',
};
describe('private fixed maker controls wire', () => {
  it('admits only the whole version, never funding or global risk in the settings action (#426)', () => {
    const input = (patch: Record<string, unknown>) => ({
      ...body,
      change: { action: 'settings', settings: { ...settings, ...patch } },
    });
    expect(applyMarketMakerSettingsBodySchema.parse(input({}))).toEqual(input({}));
    for (const patch of [
      ...Object.keys(settings).map((key) => ({ [key]: undefined })),
      { supplyIncreaseCap: null },
      { trialCap: null },
      { trialCap: 0 },
      { b: 0 },
      { levels: 5 },
      { haltAtBp: 8000 },
      { budgetCoin: '500' },
    ]) {
      expect(applyMarketMakerSettingsBodySchema.safeParse(input(patch)).success).toBe(false);
    }
    const before = { ...settings, maxLossCoin: 80n };
    expect(marketMakerSettingsGroup(before, { ...before })).toBe('unchanged');
    expect(marketMakerSettingsGroup(before, { ...before, b: 101 })).toBe('sensitivity');
    for (const change of [
      { maxLossCoin: 81n },
      { quantity: 2 },
      { safetyTicks: 2 },
      { supplyIncreaseCap: 2 },
      { supplyDecreaseCap: 1 },
      { trialCap: 1 },
    ]) {
      expect(marketMakerSettingsGroup(before, { ...before, ...change })).toBe('volume');
      expect(marketMakerSettingsGroup(before, { ...before, ...change, b: 101 })).toBe('mixed');
    }
  });
  it('increases a budget only with an amount and the evidence of its demand', () => {
    const change = { action: 'increase', additionalCoin: '10000', demand };
    const input = { ...body, change };
    expect(increaseMarketMakerBudgetBodySchema.parse({ ...input, reason: ' 근거 ' })).toEqual(
      input,
    );
    for (const patch of [
      { expectedAccountId: undefined },
      { reason: '  ' },
      { baseVersion: 0 },
      { baseControlGeneration: '0' },
      { requestId: 'other' },
      { change: { action: 'increase', additionalCoin: '10000' } },
      { change: { ...change, action: 'stop' } },
      { change: { ...change, b: 100 } },
      { change: { ...change, demand: { ...demand, actualDemand: ' ' } } },
      { change: { ...change, demand: { ...demand, to: demand.from } } },
    ])
      expect(increaseMarketMakerBudgetBodySchema.safeParse({ ...input, ...patch }).success).toBe(
        false,
      );
  });
  it('stores each action with the version it changed', () => {
    const stored = {
      baseVersion: 1,
      baseControlGeneration: '1',
      beforeDesiredEnabled: true,
      beforeConfig: {
        budgetCoin: '1000',
        maxLossCoin: '100',
        b: 100,
        quantity: 2,
        safetyTicks: 1,
      },
      demandSnapshot: null,
    };
    for (const change of [
      { action: 'stop' },
      { action: 'resume' },
      { action: 'settings', settings },
      { action: 'increase', additionalCoin: '10000', demand },
    ])
      expect(marketMakerControlPayloadSchema.parse({ ...stored, change })).toEqual({
        ...stored,
        change,
      });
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
      { change: { action: 'settings', settings } },
      { change: { action: 'increase', additionalCoin: '1000', demand } },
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
  it.each(['', '0', '-1', '1.2', '1e3', 'Infinity', 'x', '1000000000000001'])(
    'rejects malformed Coin %s without throwing',
    (value) => {
      const change = { action: 'settings', settings: { ...settings, maxLossCoin: value } };
      expect(applyMarketMakerSettingsBodySchema.safeParse({ ...body, change }).success).toBe(false);
      const more = { action: 'increase', additionalCoin: value, demand };
      expect(increaseMarketMakerBudgetBodySchema.safeParse({ ...body, change: more }).success).toBe(
        false,
      );
    },
  );
  it.each(['', '0', '-1', '1.2', 'x', '999999999999999999999999'])(
    'rejects malformed generation %s without throwing',
    (baseControlGeneration) => {
      expect(
        switchMarketMakerBodySchema.safeParse({ ...body, baseControlGeneration }).success,
      ).toBe(false);
    },
  );
});
