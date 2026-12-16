import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import {
  MARKET_LIQUIDITY_DEFAULT_SETTINGS,
  MARKET_MAKER_SUPPLY_CAP_SETTINGS,
  MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING,
  RELEASE_REASON_REQUIRED,
  SEED_OPENING_BATCH_REVIEW,
} from '@buddha/shared';
import { ApiError, type ReleaseSetting } from './api';
import {
  canEditLiquidity,
  liquidityDraft,
  liquidityFailure,
  liquidityTexts,
  liquidityInitialForm,
  liquidityReleasesApproval,
  liquidityVersionChanged,
  m15RulesText,
  standardSupplyCaps,
  standardTrialCap,
  supplyCapsText,
  trialCapText,
} from './market-liquidity';

const settings = {
  budgetCoin: '10000',
  maxLossCoin: '5000',
  b: 100,
  levels: 3,
  quantity: 10,
  safetyTicks: 1,
};
const reason = '첫 검수에 사용할 예산과 호가 범위입니다.';
const refusal = (path: string[], message: string) =>
  new ApiError(400, {
    code: 'VALIDATION_ERROR',
    message: 'Invalid request',
    details: [{ path, message }],
  });

describe('관리자 유동성 설정', () => {
  it('prefills only explicit valid values, keeps gaps blank and saved market values first', () => {
    const rows: ReleaseSetting[] = Object.values(MARKET_LIQUIDITY_DEFAULT_SETTINGS).map(
      (definition) => ({
        key: definition.key,
        label: definition.label,
        unit: definition.unit,
        description: definition.description,
        valueSchema: {},
        status: 'undecided',
        value: null,
        updatedAt: null,
        updatedBy: null,
        approval: definition.approval,
        pendingRequest: null,
      }),
    );
    const defaults = rows.map((row) =>
      row.key === MARKET_LIQUIDITY_DEFAULT_SETTINGS.budgetCoin.key
        ? { ...row, status: 'test' as const, value: '999999999999999' }
        : row.key === MARKET_LIQUIDITY_DEFAULT_SETTINGS.b.key
          ? { ...row, status: 'proposal' as const, value: 1e-100 }
          : row,
    );
    expect(liquidityInitialForm(null, defaults)).toEqual({
      text: { ...liquidityTexts(null), budgetCoin: '999999999999999', b: '1e-100' },
      sources: { budgetCoin: 'test', b: 'proposal' },
    });
    expect(liquidityDraft(liquidityInitialForm(null, defaults).text, reason, null).ready).toBe(
      false,
    );
    expect(liquidityInitialForm(settings, defaults)).toEqual({
      text: liquidityTexts(settings),
      sources: {},
    });
    expect(
      liquidityInitialForm(
        null,
        defaults.map((row) => ({ ...row, value: 0 })),
      ),
    ).toEqual({ text: liquidityTexts(null), sources: {} });
    const contradictory = { ...liquidityTexts(settings), maxLossCoin: '10001' };
    expect(liquidityDraft(contradictory, reason, null).errors.maxLossCoin).toBe(
      copy.errMarketLiquidityMaxLoss,
    );
  });

  it('edits before the open, and never retargets an open form to a new version or status', () => {
    // #404 (M15-D10): in review a new version; on scheduled the save releases the approval — but
    // not a seed's 개장 예정 market (ADR-0210), which the server refuses.
    for (const status of ['draft', 'review', 'scheduled'] as const) {
      expect(canEditLiquidity(status), status).toBe(true);
      expect(liquidityVersionChanged(status, status, 1, 1), status).toBe(false);
    }
    expect(canEditLiquidity('scheduled', true)).toBe(false);
    expect(canEditLiquidity('review', true)).toBe(true);
    for (const status of ['open', 'paused', 'closed', 'settled', 'cancelled'] as const) {
      expect(canEditLiquidity(status)).toBe(false);
      expect(liquidityVersionChanged(status, status, 1, 1)).toBe(true);
    }
    expect(liquidityVersionChanged('draft', 'draft', null, null)).toBe(false);
    expect(liquidityVersionChanged('draft', 'draft', 1, null)).toBe(true);
    expect(liquidityVersionChanged('draft', 'draft', 2, 1)).toBe(true);
    expect(liquidityVersionChanged('draft', 'draft', 1, 1)).toBe(false);
  });

  it('holds a dialog read in review when the market is approved meanwhile (ADR-0226 I-10)', () => {
    // An approval moves no liquidity version, so the status the dialog opened on is what tells.
    expect(liquidityVersionChanged('review', 'scheduled', 1, 1)).toBe(true);
    expect(liquidityVersionChanged('draft', 'review', 1, 1)).toBe(true);
    expect(liquidityVersionChanged('scheduled', 'review', 1, 1)).toBe(true);
    // Only a dialog opened on a 개장 예정 market says its save releases the approval.
    expect(liquidityReleasesApproval('scheduled')).toBe(true);
    for (const status of ['draft', 'review'] as const) {
      expect(liquidityReleasesApproval(status), status).toBe(false);
    }
    // The server's refusal of an unconfirmed release reads as a stale dialog.
    expect(liquidityFailure(refusal(['releaseApproval'], RELEASE_REASON_REQUIRED))).toEqual({
      kind: 'alert',
      message: copy.marketLiquidityStale,
      refresh: true,
    });
  });

  it('requires explicit values and a reason without silently inventing launch settings', () => {
    const blank = liquidityTexts(null);
    expect(Object.values(blank)).toEqual(['', '', '', '', '', '']);
    expect(liquidityDraft(blank, '', null)).toMatchObject({
      ready: false,
      settings: null,
      errors: {},
    });
    expect(liquidityDraft(liquidityTexts(settings), reason, null)).toMatchObject({
      ready: true,
      settings,
      reason,
    });
    expect(liquidityDraft(liquidityTexts(settings), ' ', null).ready).toBe(false);
    expect(liquidityDraft(liquidityTexts(settings), reason, settings)).toMatchObject({
      ready: false,
      unchanged: true,
    });
  });

  it("counts the 'M15 운영 규칙' 표시 as part of the version: it alone makes a new one (#410)", () => {
    const text = liquidityTexts(settings);
    // A version before migration 0097 has the 표시 false; a missing one reads the same.
    for (const current of [settings, { ...settings, m15Rules: false }]) {
      expect(liquidityDraft(text, reason, current)).toMatchObject({
        unchanged: true,
        ready: false,
      });
      expect(liquidityDraft(text, reason, current, true)).toMatchObject({
        unchanged: false,
        ready: true,
      });
    }
    const marked = { ...settings, m15Rules: true };
    expect(liquidityDraft(text, reason, marked, true)).toMatchObject({ unchanged: true });
    expect(liquidityDraft(text, reason, marked, false)).toMatchObject({ unchanged: false });
    expect(liquidityDraft(text, reason, null, true).ready).toBe(true);
    expect([m15RulesText(true), m15RulesText(false)]).toEqual([
      copy.marketLiquidityM15RulesOn,
      copy.marketLiquidityM15RulesOff,
    ]);
  });

  it('counts the 공급 상한 a marked save would record, as the server does, once they are read (#411)', () => {
    const row = (
      definition: (typeof MARKET_MAKER_SUPPLY_CAP_SETTINGS)[keyof typeof MARKET_MAKER_SUPPLY_CAP_SETTINGS],
      status: ReleaseSetting['status'],
      value: unknown,
    ): ReleaseSetting => ({
      key: definition.key,
      label: definition.label,
      unit: definition.unit,
      description: definition.description,
      valueSchema: {},
      status,
      value,
      updatedAt: null,
      updatedBy: null,
      approval: definition.approval,
      pendingRequest: null,
    });
    const { increase, decrease } = MARKET_MAKER_SUPPLY_CAP_SETTINGS;
    const caps = { increaseQty: 20, decreaseQty: 100 };
    // Any status but 미정 counts; either 미정 is none; not read, missing or invalid is unknown.
    expect(standardSupplyCaps([row(increase, 'test', 20), row(decrease, 'proposal', 100)])).toEqual(
      caps,
    );
    expect(standardSupplyCaps([row(increase, 'test', 20), row(decrease, 'undecided', null)])).toBe(
      null,
    );
    expect(standardSupplyCaps(undefined)).toBeUndefined();
    expect(standardSupplyCaps([row(increase, 'test', 20)])).toBeUndefined();
    expect(standardSupplyCaps([row(increase, 'test', 0), row(decrease, 'test', 100)])).toBe(
      undefined,
    );

    const trial = MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING;
    expect(standardTrialCap([row(trial, 'proposal', 5)])).toBe(5);
    expect(standardTrialCap([row(trial, 'undecided', null)])).toBeNull();
    expect(standardTrialCap([row(trial, 'test', 0)])).toBeUndefined();
    expect(standardTrialCap([row(increase, 'test', 20)])).toBeUndefined();
    expect(trialCapText(null)).toContain('시험 공급 승인 불가');
    expect(trialCapText(1_000)).toBe('승인 1회당 1,000계약');

    const text = liquidityTexts(settings);
    const markedNone = { ...settings, m15Rules: true, supplyCaps: null };
    const markedCaps = { ...markedNone, supplyCaps: caps };
    // A marked version saved while either was 미정: the same values record the caps now.
    expect(liquidityDraft(text, reason, markedNone, true, caps)).toMatchObject({
      unchanged: false,
      ready: true,
    });
    expect(liquidityDraft(text, reason, markedNone, true, null).unchanged).toBe(true);
    expect(liquidityDraft(text, reason, markedCaps, true, caps).unchanged).toBe(true);
    expect(
      liquidityDraft(text, reason, markedCaps, true, { ...caps, decreaseQty: 50 }).unchanged,
    ).toBe(false);
    // Unknown standard values leave the caps out, as before #411.
    expect(liquidityDraft(text, reason, markedNone, true).unchanged).toBe(true);
    // An unmarked save records none, whatever the standard values hold.
    const unmarked = { ...settings, m15Rules: false, supplyCaps: null };
    expect(liquidityDraft(text, reason, unmarked, false, caps, 5).unchanged).toBe(true);
    const markedTrial = { ...markedNone, trialCap: 5 };
    expect(liquidityDraft(text, reason, markedNone, true, null, 5).ready).toBe(true);
    expect(liquidityDraft(text, reason, markedTrial, true, null, 5).unchanged).toBe(true);
    expect(liquidityDraft(text, reason, markedTrial, true, null, null).ready).toBe(true);
    expect(liquidityDraft(text, reason, markedTrial, true, null, 4).ready).toBe(true);
  });

  it('shows the risk-increasing cap as the bot uses it: at most the 기본 물량 (#411)', () => {
    const caps = { increaseQty: 20, decreaseQty: 100 };
    expect(supplyCapsText(null, 10)).toBe(copy.marketLiquiditySupplyCapsNone);
    expect(supplyCapsText(caps, 20)).toBe(
      'YES·NO 쪽마다 위험 증가 20계약 · 위험 감소 100계약, 호가 단계 제한 없음',
    );
    expect(supplyCapsText({ increaseQty: 1_000_000, decreaseQty: 100 }, 20_000)).toBe(
      'YES·NO 쪽마다 위험 증가 20,000계약 · 위험 감소 100계약, 호가 단계 제한 없음 (위험 증가는 기본 물량까지 — 적힌 상한 1,000,000계약)',
    );
  });

  it('preserves exact Coin integers and rejects a loss limit above the budget', () => {
    const large = { ...settings, budgetCoin: '1000000000000000', maxLossCoin: '999999999999999' };
    const draft = liquidityDraft(liquidityTexts(large), reason, null);
    expect(draft).toMatchObject({ ready: true, settings: large });
    expect(draft.settings?.budgetCoin).toBe('1000000000000000');
    expect(
      liquidityDraft({ ...liquidityTexts(settings), maxLossCoin: '10001' }, reason, null),
    ).toMatchObject({
      ready: false,
      settings: null,
      errors: { maxLossCoin: copy.errMarketLiquidityMaxLoss },
    });
    for (const budgetCoin of [
      '0',
      '-1',
      '1.5',
      '1e3',
      'Infinity',
      '1000000000000001',
      '9007199254740993',
    ]) {
      expect(liquidityDraft({ ...liquidityTexts(settings), budgetCoin }, reason, null).ready).toBe(
        false,
      );
    }
  });

  it('uses decimal b and whole quote counts/ticks, retaining zero safety ticks', () => {
    expect(
      liquidityDraft({ ...liquidityTexts(settings), b: '0.5', safetyTicks: '0' }, reason, null),
    ).toMatchObject({ ready: true, settings: { b: 0.5, safetyTicks: 0 } });
    for (const [field, value] of [
      ['b', '0'],
      ['b', 'Infinity'],
      ['levels', '1.5'],
      ['quantity', '0'],
      ['safetyTicks', '-1'],
    ] as const) {
      expect(
        liquidityDraft({ ...liquidityTexts(settings), [field]: value }, reason, null).ready,
      ).toBe(false);
    }
  });

  it('round-trips saved exponent-form b when editing another field, within the shared number domain', () => {
    for (const b of [1e-8, 1e21, 1e-300, 1e300]) {
      const current = { ...settings, b };
      const text = { ...liquidityTexts(current), maxLossCoin: '4000' };
      expect(liquidityDraft(text, reason, current), String(b)).toMatchObject({
        ready: true,
        settings: { ...current, maxLossCoin: '4000' },
      });
    }
    for (const b of ['1e309', '1e-324', '1e-320', '1e', 'Infinity']) {
      expect(liquidityDraft({ ...liquidityTexts(settings), b }, reason, null).ready, b).toBe(false);
    }
  });

  it('shows nested field failures, refreshes a stale version, and handles account changes', () => {
    expect(liquidityFailure(refusal(['settings', 'maxLossCoin'], 'greater than budget'))).toEqual({
      kind: 'field',
      field: 'maxLossCoin',
      message: copy.errMarketLiquidityMaxLoss,
      refresh: false,
    });
    expect(liquidityFailure(refusal(['baseVersion'], 'stale'))).toEqual({
      kind: 'alert',
      message: copy.marketLiquidityStale,
      refresh: true,
    });
    expect(liquidityFailure(refusal(['status'], 'review'))).toEqual({
      kind: 'alert',
      message: copy.errMarketStatus,
      refresh: true,
    });
    // #404 (ADR-0226 I-9): a seed batch's market in review keeps the version its request pins.
    expect(liquidityFailure(refusal(['status'], SEED_OPENING_BATCH_REVIEW))).toEqual({
      kind: 'alert',
      message: copy.errMarketSeedBatchReview,
      refresh: true,
    });
    expect(
      liquidityFailure(
        new ApiError(403, {
          code: 'FORBIDDEN',
          message: 'Mismatch',
          details: [{ path: ['expectedAccountId'], message: 'mismatch' }],
        }),
      ),
    ).toEqual({ kind: 'toast', message: copy.sessionChanged });
    expect(liquidityFailure(new TypeError('Failed to fetch')).kind).toBe('alert');
  });
});
