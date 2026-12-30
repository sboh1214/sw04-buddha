import { RELEASE_SETTINGS } from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { idleOperation, marketMaker } from '@/test/market-maker';
import { ApiError } from './api';
import {
  controlBaseChanged,
  controlDraft,
  controlFailure,
  controlForm,
  reviewMakerSettings,
  trialCapLocked,
} from './market-maker-controls';
describe('fixed maker control drafts', () => {
  it.each([
    ['unchanged', copy.makerSettingsUnchanged],
    ['mixed_settings', copy.makerSettingsMixed],
    ['pause_required', copy.makerSettingsPauseRequired],
    ['trial_locked', copy.makerSettingsTrialLocked],
    ['reconciliation', copy.makerSettingsReconciliation],
    ['allocation_limit', copy.makerControlsAllocationLimit],
    ['insufficient_treasury', copy.makerControlsTreasuryWait],
    ['stale', copy.makerSwitchChanged],
    ['close_passed', copy.marketMakerClosePassed],
    ['invalid', copy.makerControlsValues],
    ['settings', copy.makerControlsSettingsMissing],
    ['state', copy.makerControlsInvalid],
    ['constructor', copy.makerControlsInvalid],
  ])('distinguishes the control refusal %s without closing the dialog', (reason, message) => {
    const error = new ApiError(409, {
      code: 'MARKET_MAKER_CONTROL_NOT_ALLOWED',
      message: 'refused',
      details: { reason },
    });
    expect(controlFailure(error)).toEqual({ close: false, message });
  });
  it('names the bot settings to decide before the bot can run', () => {
    const error = new ApiError(409, {
      code: 'MARKET_MAKER_CONTROL_NOT_ALLOWED',
      message: 'refused',
      details: {
        reason: 'settings',
        keys: ['market_maker.halt_at_bp', 'realtime.bot_order_ttl_seconds'],
      },
    });
    const { message } = controlFailure(error);
    expect(message).toContain(copy.makerControlsSettingsMissing);
    for (const key of ['market_maker.halt_at_bp', 'realtime.bot_order_ttl_seconds'])
      expect(message).toContain(RELEASE_SETTINGS.get(key)!.label);
  });
  it('uses current settings and control generation, preserving the original account', () => {
    const form = { ...controlForm(marketMaker), reason: ' 근거 ' };
    expect(controlDraft(marketMaker, 'stop', form, 'admin-a')).toEqual({
      action: 'stop',
      body: {
        expectedAccountId: 'admin-a',
        baseVersion: 1,
        baseControlGeneration: '1',
        reason: '근거',
        change: { action: 'stop' },
      },
    });
    expect(controlDraft(marketMaker, 'stop', form, undefined)).toBeNull();
    expect(controlDraft({ ...marketMaker, runtime: null }, 'stop', form, 'admin-a')).toBeNull();
  });
  it('rejects missing, fractional, overflow and over-budget settings without numeric fallback', () => {
    const form = { ...controlForm(marketMaker), reason: '근거' };
    for (const bad of [
      { safetyTicks: '' },
      { quantity: '999999999999999999' },
      { maxLossCoin: '1001' },
    ])
      expect(controlDraft(marketMaker, 'settings', { ...form, ...bad }, 'admin-a')).toBeNull();
    expect(
      controlDraft(marketMaker, 'settings', { ...form, safetyTicks: '0' }, 'admin-a')?.body.change,
    ).toMatchObject({ action: 'settings', settings: { safetyTicks: 0 } });
  });
  describe('immediate market settings (#426)', () => {
    const maker = {
      ...marketMaker,
      config: {
        ...marketMaker.config!,
        supplyCaps: { increaseQty: 50, decreaseQty: 15 },
        trialCap: 5,
      },
    };
    const form = { ...controlForm(maker), reason: ' 공급량 조정 ' };
    const base = {
      b: 100,
      maxLossCoin: '500',
      quantity: 10,
      safetyTicks: 1,
      supplyIncreaseCap: 50,
      supplyDecreaseCap: 15,
      trialCap: 5,
    };
    it('compares actual changes and permits an isolated sensitivity adjustment only while paused', () => {
      const adjust = { ...form, b: '125.5' };
      expect(reviewMakerSettings(maker, { ...form, b: '100.0' }).issue).toBe(
        copy.makerSettingsUnchanged,
      );
      expect(reviewMakerSettings(maker, adjust).issue).toBe(copy.makerSettingsPauseRequired);
      for (const mixed of [{ quantity: '12' }, { trialCap: '1' }, { supplyIncreaseCap: '40' }])
        expect(reviewMakerSettings(maker, { ...adjust, ...mixed }, 'paused').issue).toBe(
          copy.makerSettingsMixed,
        );
      const paused = reviewMakerSettings(maker, adjust, 'paused');
      expect(controlDraft(maker, 'settings', adjust, 'admin-a', paused)).toEqual({
        action: 'settings',
        body: {
          expectedAccountId: 'admin-a',
          baseVersion: 1,
          baseControlGeneration: '1',
          reason: '공급량 조정',
          change: { action: 'settings', settings: { ...base, b: 125.5 } },
        },
      });
      expect(reviewMakerSettings(maker, adjust, 'closed').change).toBeNull();
      expect(reviewMakerSettings(maker, { ...form, quantity: '' }).issue).toContain(
        copy.marketLiquidityQuantity,
      );
      expect(reviewMakerSettings(maker, { ...form, maxLossCoin: '1001' }).issue).toContain(
        copy.errMarketLiquidityMaxLoss,
      );
    });
    it('sends the whole set, the values it leaves alone included', () => {
      expect(form.supplyIncreaseCap).toBe('50');
      const volume = { ...form, quantity: '12', supplyDecreaseCap: '23', trialCap: '7' };
      expect(controlDraft(maker, 'settings', volume, 'admin-a')?.body.change).toEqual({
        action: 'settings',
        settings: {
          ...base,
          quantity: 12,
          supplyDecreaseCap: 23,
          trialCap: 7,
        },
      });
      expect(controlDraft(maker, 'settings', { ...volume, reason: ' ' }, 'admin-a')).toBeNull();
    });
    it('takes no blank or invalid cap', () => {
      for (const key of ['trialCap', 'supplyIncreaseCap', 'supplyDecreaseCap'])
        for (const value of ['', '0', '1.5', '-2', '1000001'])
          expect(reviewMakerSettings(maker, { ...form, [key]: value }).issue).toBe(
            copy.makerSettingsInvalidCap,
          );
    });
    it('distinguishes first protection from an unexpanded trial that returned to protection', () => {
      const first = { ...idleOperation, state: 'protected', trialRequired: true } as const;
      const returned = { ...first, trialCapLocked: true };
      const changed = { ...form, trialCap: '7' };
      expect(trialCapLocked(first)).toBe(false);
      expect(
        reviewMakerSettings({ ...maker, operation: first }, changed).change?.settings.trialCap,
      ).toBe(7);
      expect(trialCapLocked(first, returned)).toBe(true);
      expect(trialCapLocked(returned, first)).toBe(true);
      const locked = { ...maker, operation: returned };
      expect(reviewMakerSettings(locked, changed).issue).toBe(copy.makerSettingsTrialLocked);
      expect(controlDraft(locked, 'settings', changed, 'admin-a')).toBeNull();
      expect(reviewMakerSettings(locked, { ...form, quantity: '4' }).change?.settings).toEqual({
        ...base,
        quantity: 4,
      });
    });
    it('locks only the trial cap until explicit expansion', () => {
      const trial = {
        ...maker,
        operation: { ...idleOperation, state: 'trial' },
      } as const;
      expect(reviewMakerSettings(trial, { ...form, trialCap: '7' }).issue).toBe(
        copy.makerSettingsTrialLocked,
      );
      expect(reviewMakerSettings(trial, { ...form, quantity: '4' }).change?.settings).toEqual({
        ...base,
        quantity: 4,
      });
    });
  });
  it('requires every independent demand explanation and a valid explicit KST period', () => {
    const form = {
      ...controlForm(marketMaker),
      reason: '근거',
      additionalCoin: '100',
      from: '2026-11-01T10:00',
      to: '2026-11-02T10:00',
      independentParticipants: '독립',
      bidirectionalTrading: '양방향',
      actualDemand: '수요',
    };
    expect(controlDraft(marketMaker, 'increase', form, 'admin-a')?.body.change).toMatchObject({
      action: 'increase',
      additionalCoin: '100',
      demand: { from: '2026-11-01T01:00:00.000Z', to: '2026-11-02T01:00:00.000Z' },
    });
    for (const bad of [
      { actualDemand: '' },
      { from: form.to },
      { additionalCoin: '-1' },
      { additionalCoin: '1.2' },
    ])
      expect(controlDraft(marketMaker, 'increase', { ...form, ...bad }, 'admin-a')).toBeNull();
  });
  it('distinguishes worker generations from stale administrative generations', () => {
    const base = { baseVersion: 1, baseControlGeneration: '1' };
    expect(
      controlBaseChanged(
        { ...marketMaker, runtime: { ...marketMaker.runtime!, generation: '100' } },
        base,
      ),
    ).toBe(false);
    expect(
      controlBaseChanged(
        { ...marketMaker, runtime: { ...marketMaker.runtime!, controlGeneration: '2' } },
        base,
      ),
    ).toBe(true);
  });
});
