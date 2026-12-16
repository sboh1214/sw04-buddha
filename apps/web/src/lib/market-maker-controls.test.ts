import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { marketMaker } from '@/test/market-maker';
import { makerControlRequest } from '@/test/market-maker-control';
import { ApiError } from './api';
import {
  controlBaseChanged,
  controlDraft,
  controlFailure,
  controlForm,
  controlStanding,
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
    ['market_count_limit', copy.makerControlsInvalid],
    ['loss_budget', copy.makerControlsInvalid],
    ['constructor', copy.makerControlsInvalid],
  ])('distinguishes the control refusal %s without closing the dialog', (reason, message) => {
    const error = new ApiError(409, {
      code: 'MARKET_MAKER_CONTROL_NOT_ALLOWED',
      message: 'refused',
      details: { reason },
    });
    expect(controlFailure(error)).toEqual({ close: false, message });
  });
  it('uses current settings and control generation, preserving the original account', () => {
    const form = { ...controlForm(marketMaker), reason: ' 근거 ' };
    expect(controlDraft(marketMaker, 'stop', form, 'admin-a')).toMatchObject({
      expectedAccountId: 'admin-a',
      baseVersion: 1,
      baseControlGeneration: '1',
      reason: '근거',
      change: { action: 'stop' },
    });
    expect(controlDraft(marketMaker, 'stop', form, undefined)).toBeNull();
    expect(controlDraft({ ...marketMaker, runtime: null }, 'stop', form, 'admin-a')).toBeNull();
  });
  it('rejects missing, fractional, overflow and over-budget settings without numeric fallback', () => {
    const form = { ...controlForm(marketMaker), reason: '근거' };
    for (const bad of [
      { safetyTicks: '' },
      { levels: '1.5' },
      { quantity: '999999999999999999' },
      { maxLossCoin: '1001' },
    ])
      expect(controlDraft(marketMaker, 'settings', { ...form, ...bad }, 'admin-a')).toBeNull();
    expect(
      controlDraft(marketMaker, 'settings', { ...form, safetyTicks: '0' }, 'admin-a')?.change,
    ).toMatchObject({ action: 'settings', settings: { safetyTicks: 0 } });
  });
  describe('immediate market settings (#426)', () => {
    const marked = {
      ...marketMaker,
      config: {
        ...marketMaker.config!,
        m15Rules: true,
        supplyCaps: { increaseQty: 50, decreaseQty: 15 },
        trialCap: 5,
      },
    };
    const form = { ...controlForm(marked), reason: ' 공급량 조정 ' };
    const base = { maxLossCoin: '500', levels: 3, quantity: 10, safetyTicks: 1 };
    it('compares actual changes and permits an isolated sensitivity adjustment only while paused', () => {
      const adjust = { ...form, b: '125.5' };
      expect(reviewMakerSettings(marked, { ...form, b: '100.0' }).issue).toBe(
        copy.makerSettingsUnchanged,
      );
      expect(reviewMakerSettings(marked, adjust).issue).toBe(copy.makerSettingsPauseRequired);
      for (const mixed of [{ quantity: '12' }, { trialCap: '1' }, { supplyIncreaseCap: '40' }])
        expect(reviewMakerSettings(marked, { ...adjust, ...mixed }, 'paused').issue).toBe(
          copy.makerSettingsMixed,
        );
      const paused = reviewMakerSettings(marked, adjust, 'paused');
      expect(controlDraft(marked, 'settings', adjust, 'admin-a', paused)).toEqual({
        expectedAccountId: 'admin-a',
        baseVersion: 1,
        baseControlGeneration: '1',
        reason: '공급량 조정',
        change: { action: 'settings', settings: { ...base, b: 125.5 } },
      });
      expect(reviewMakerSettings(marked, adjust, 'closed').change).toBeNull();
      expect(reviewMakerSettings(marked, { ...form, quantity: '' }).issue).toContain(
        copy.marketLiquidityQuantity,
      );
      expect(reviewMakerSettings(marked, { ...form, maxLossCoin: '1001' }).issue).toContain(
        copy.errMarketLiquidityMaxLoss,
      );
    });
    it('preserves the full stored cap and sends its partner only when either changes', () => {
      expect(form.supplyIncreaseCap).toBe('50');
      const volume = { ...form, quantity: '12', supplyDecreaseCap: '23', trialCap: '7' };
      expect(controlDraft(marked, 'settings', volume, 'admin-a')?.change).toEqual({
        action: 'settings',
        settings: {
          ...base,
          quantity: 12,
          supplyIncreaseCap: 50,
          supplyDecreaseCap: 23,
          trialCap: 7,
        },
      });
      expect(controlDraft(marked, 'settings', { ...volume, reason: ' ' }, 'admin-a')).toBeNull();
      expect(
        reviewMakerSettings(marked, { ...form, levels: '4' }, 'paused').change?.settings,
      ).toEqual({
        ...base,
        levels: 4,
      });
    });
    it('blocks clearing, unpaired, invalid and unmarked caps but allows a first independent trial cap', () => {
      const bare = { ...marketMaker, config: { ...marketMaker.config!, m15Rules: true } };
      const empty = controlForm(bare);
      for (const key of ['trialCap', 'supplyIncreaseCap', 'supplyDecreaseCap']) {
        expect(reviewMakerSettings(marked, { ...form, [key]: '' }).issue).toBe(
          copy.makerSettingsNoClear,
        );
        for (const value of ['0', '1.5', '-2', '1000001'])
          expect(reviewMakerSettings(marked, { ...form, [key]: value }).issue).toBe(
            copy.makerSettingsInvalidCap,
          );
      }
      expect(reviewMakerSettings(bare, { ...empty, supplyIncreaseCap: '25' }).issue).toBe(
        copy.makerSettingsPair,
      );
      expect(reviewMakerSettings(bare, { ...empty, trialCap: '5' }).change?.settings).toEqual({
        ...base,
        trialCap: 5,
      });
      expect(reviewMakerSettings(marketMaker, { ...empty, trialCap: '5' }).change).toBeNull();
    });
    it('distinguishes first protection from an unexpanded trial that returned to protection', () => {
      const first = { state: 'protected', fault: null, trialRequired: true } as const;
      const returned = { ...first, trialCapLocked: true };
      const changed = { ...form, trialCap: '7' };
      expect(trialCapLocked(first)).toBe(false);
      expect(
        reviewMakerSettings({ ...marked, operation: first }, changed).change?.settings.trialCap,
      ).toBe(7);
      expect(trialCapLocked(first, returned)).toBe(true);
      expect(trialCapLocked(returned, first)).toBe(true);
      const locked = { ...marked, operation: returned };
      expect(reviewMakerSettings(locked, changed).issue).toBe(copy.makerSettingsTrialLocked);
      expect(controlDraft(locked, 'settings', changed, 'admin-a')).toBeNull();
      expect(reviewMakerSettings(locked, { ...form, levels: '4' }).change?.settings).toEqual({
        ...base,
        levels: 4,
      });
    });
    it('locks only the trial cap until explicit expansion', () => {
      const trial = {
        ...marked,
        operation: { state: 'trial', fault: null, trialRequired: false },
      } as const;
      expect(reviewMakerSettings(trial, { ...form, trialCap: '7' }).issue).toBe(
        copy.makerSettingsTrialLocked,
      );
      expect(reviewMakerSettings(trial, { ...form, levels: '4' }).change?.settings).toEqual({
        ...base,
        levels: 4,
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
    expect(controlDraft(marketMaker, 'increase', form, 'admin-a')?.change).toMatchObject({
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
  it('only authorizes legacy settings for execution, even when a single new field is present', () => {
    const request = (extra: object) => ({
      ...makerControlRequest,
      payload: {
        ...makerControlRequest.payload,
        change: {
          action: 'settings' as const,
          settings: { maxLossCoin: '500', levels: 3, quantity: 10, safetyTicks: 1, ...extra },
        },
      },
    });
    expect(controlStanding(request({}), 'admin-b').approve).toBe(true);
    for (const extra of [
      { b: 110 },
      { supplyIncreaseCap: 20, supplyDecreaseCap: 100 },
      { trialCap: 5 },
    ]) {
      expect(controlStanding(request(extra), 'admin-b')).toEqual({
        approve: false,
        reject: true,
        retract: false,
      });
      expect(controlStanding(request(extra), 'admin-a')).toEqual({
        approve: false,
        reject: false,
        retract: true,
      });
    }
  });
  it('distinguishes worker generations from stale administrative generations and limits cleanup ownership', () => {
    expect(
      controlBaseChanged(
        { ...marketMaker, runtime: { ...marketMaker.runtime!, generation: '100' } },
        makerControlRequest.payload,
      ),
    ).toBe(false);
    expect(
      controlBaseChanged(
        { ...marketMaker, runtime: { ...marketMaker.runtime!, controlGeneration: '2' } },
        makerControlRequest.payload,
      ),
    ).toBe(true);
    expect(controlStanding(makerControlRequest, 'admin-a')).toEqual({
      approve: false,
      reject: false,
      retract: true,
    });
    expect(controlStanding(makerControlRequest, 'admin-b')).toEqual({
      approve: true,
      reject: true,
      retract: false,
    });
    expect(controlStanding({ ...makerControlRequest, status: 'approved' }, 'admin-b')).toEqual({
      approve: false,
      reject: false,
      retract: false,
    });
  });
});
