import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import { MAX_COIN_AMOUNT, ORDER_QTY_MAX } from './constants.js';
import {
  changeLiquidityPresetBodySchema,
  liquidityPresetChangedGroup,
  liquidityPresetNameSchema,
  marketLiquiditySettingsInputSchema,
  setMarketLiquidityBodySchema,
} from './market-liquidity.js';

const settings = {
  budgetCoin: '10000',
  maxLossCoin: '5000',
  b: 100,
  levels: 3,
  quantity: 10,
  safetyTicks: 1,
};
describe('explicit market liquidity settings (#72)', () => {
  it('parses money exactly, fractional b, and existing integer boundaries', () => {
    expect(
      marketLiquiditySettingsInputSchema.parse({
        ...settings,
        budgetCoin: String(MAX_COIN_AMOUNT),
        maxLossCoin: String(MAX_COIN_AMOUNT),
        b: 0.25,
        levels: Number.MAX_SAFE_INTEGER,
        quantity: ORDER_QTY_MAX,
        safetyTicks: Number.MAX_SAFE_INTEGER,
      }),
    ).toMatchObject({ budgetCoin: MAX_COIN_AMOUNT, maxLossCoin: MAX_COIN_AMOUNT, b: 0.25 });
    expect(
      marketLiquiditySettingsInputSchema.parse({ ...settings, safetyTicks: 0 }).safetyTicks,
    ).toBe(0);
  });
  it.each(['0', '-1', String(MAX_COIN_AMOUNT + 1n), '1.5', '1e3'])(
    'rejects invalid budget %s',
    (budgetCoin) => {
      expect(
        marketLiquiditySettingsInputSchema.safeParse({ ...settings, budgetCoin }).success,
      ).toBe(false);
    },
  );
  it('rejects L>A at maxLossCoin and never accepts a JSON money number or missing field', () => {
    const invalid = marketLiquiditySettingsInputSchema.safeParse({
      ...settings,
      maxLossCoin: '10001',
    });
    expect(invalid.success).toBe(false);
    if (!invalid.success) expect(invalid.error.issues[0]?.path).toEqual(['maxLossCoin']);
    expect(
      marketLiquiditySettingsInputSchema.safeParse({ ...settings, budgetCoin: 10000 }).success,
    ).toBe(false);
    const { b: _b, ...missing } = settings;
    expect(marketLiquiditySettingsInputSchema.safeParse(missing).success).toBe(false);
  });
  it.each([0, -1, NaN, Infinity, Number.MIN_VALUE, Number.MAX_VALUE])(
    'rejects unsafe curve b=%s',
    (b) => {
      expect(marketLiquiditySettingsInputSchema.safeParse({ ...settings, b }).success).toBe(false);
    },
  );
  it.each([
    { levels: 0 },
    { levels: 1.5 },
    { levels: Number.MAX_SAFE_INTEGER + 1 },
    { quantity: 0 },
    { quantity: ORDER_QTY_MAX + 1 },
    { quantity: 1.5 },
    { safetyTicks: -1 },
    { safetyTicks: 0.5 },
    { safetyTicks: Number.MAX_SAFE_INTEGER + 1 },
  ])('rejects invalid ladder fields %o', (changed) => {
    expect(marketLiquiditySettingsInputSchema.safeParse({ ...settings, ...changed }).success).toBe(
      false,
    );
  });
  it('requires the seen version, reason and account, and rejects extra setting keys', () => {
    const body = {
      settings,
      baseVersion: null,
      reason: ' 명시적인 설정 ',
      expectedAccountId: 'admin',
    };
    expect(setMarketLiquidityBodySchema.parse(body)).toMatchObject({
      baseVersion: null,
      reason: '명시적인 설정',
    });
    const { baseVersion: _base, ...missing } = body;
    expect(setMarketLiquidityBodySchema.safeParse(missing).success).toBe(false);
    expect(setMarketLiquidityBodySchema.safeParse({ ...body, reason: ' ' }).success).toBe(false);
    // #420. Trial supply is captured from the server's standard at save time.
    expect(
      setMarketLiquidityBodySchema.safeParse({ ...body, m15Rules: true, trialCap: 5 }).success,
    ).toBe(false);
    expect(
      setMarketLiquidityBodySchema.safeParse({
        ...body,
        m15Rules: true,
        settings: { ...settings, trialCap: 5 },
      }).success,
    ).toBe(false);
    // #404 (ADR-0226 I-10): the release's confirmation is optional and a boolean.
    expect(setMarketLiquidityBodySchema.parse(body)).not.toHaveProperty('releaseApproval');
    expect(
      setMarketLiquidityBodySchema.parse({ ...body, releaseApproval: true }).releaseApproval,
    ).toBe(true);
    expect(
      setMarketLiquidityBodySchema.safeParse({ ...body, releaseApproval: 'yes' }).success,
    ).toBe(false);
    expect(
      setMarketLiquidityBodySchema.safeParse({
        ...body,
        settings: { ...settings, initialProbability: 0.5 },
      }).success,
    ).toBe(false);
  });
});

describe('immutable liquidity presets (#427)', () => {
  const values = { ...settings, supplyCaps: { increaseQty: 20, decreaseQty: 100 }, trialCap: 5 };
  const create = {
    action: 'create',
    name: ' 첫 시험 ',
    settings: values,
    reason: '첫 기준안',
    expectedAccountId: 'admin',
  };
  const ref = { id: '71bf3323-0224-480e-a394-2344f796653a', version: 1 };
  it('keeps decimal inputs exact and allows a single independent version reference', () => {
    expect(changeLiquidityPresetBodySchema.parse(create)).toEqual({ ...create, name: '첫 시험' });
    expect(
      changeLiquidityPresetBodySchema.safeParse({
        ...create,
        settings: { ...values, budgetCoin: String(MAX_COIN_AMOUNT) },
      }).success,
    ).toBe(true);
    const save = {
      baseVersion: null,
      settings,
      reason: '기준 검토',
      preset: ref,
      expectedAccountId: 'admin',
    };
    expect(setMarketLiquidityBodySchema.parse(save).preset).toEqual(ref);
    for (const forged of [
      { ...ref, version: 0 },
      { ...ref, price: 50 },
      { ...ref, deviated: false },
      { ...ref, name: '표준' },
    ])
      expect(setMarketLiquidityBodySchema.safeParse({ ...save, preset: forged }).success).toBe(
        false,
      );
  });
  it('recognises volume, sensitivity and mixed edits including future allocation and removing caps', () => {
    expect(liquidityPresetChangedGroup(values, { ...values })).toBe('unchanged');
    expect(liquidityPresetChangedGroup(values, { ...values, b: 10 })).toBe('sensitivity');
    for (const update of [
      { budgetCoin: '20000' },
      { maxLossCoin: '4999' },
      { quantity: 9 },
      { supplyCaps: null },
      { trialCap: null },
      { safetyTicks: 2 },
      { levels: 4 },
    ]) {
      expect(liquidityPresetChangedGroup(values, { ...values, ...update })).toBe('volume');
      expect(liquidityPresetChangedGroup(values, { ...values, ...update, b: 10 })).toBe('mixed');
    }
  });
  it('normalizes names before checking the reserved name and keeps OpenAPI string input', () => {
    expect(liquidityPresetNameSchema.parse('기본'.normalize('NFD'))).toBe('기본');
    expect(z.toJSONSchema(liquidityPresetNameSchema, { io: 'input' })).toMatchObject({
      type: 'string',
      minLength: 1,
      maxLength: 64,
    });
    for (const name of [
      '표준'.normalize('NFD'),
      '표준\u200b',
      '표\u200d준',
      '표준\ufe0f',
      '표준\u{e0100}',
      '표준\u3164',
      '표준\u2800',
      '표준\u00ad',
      '가\ufeff나',
    ])
      expect(changeLiquidityPresetBodySchema.safeParse({ ...create, name }).success).toBe(false);
  });

  it('keeps price, M15 activation, ambiguous names and incomplete custom values out of the contract', () => {
    for (const name of ['표준', '   ', '테스트\n다음', '가'.repeat(65), '가\u202e나'])
      expect(changeLiquidityPresetBodySchema.safeParse({ ...create, name }).success).toBe(false);
    for (const patch of [
      { budgetCoin: 5000 },
      { budgetCoin: '4999' },
      { budgetCoin: '0'.repeat(2000) },
      { maxLossCoin: '10001' },
      { b: null },
      { supplyCaps: { increaseQty: 5 } },
      { trialCap: 0 },
      { price: 50 },
      { initialProbability: 0.5 },
      { m15Rules: true },
    ]) {
      expect(
        changeLiquidityPresetBodySchema.safeParse({ ...create, settings: { ...values, ...patch } })
          .success,
      ).toBe(false);
    }
    expect(changeLiquidityPresetBodySchema.safeParse({ ...create, reason: '   ' }).success).toBe(
      false,
    );
    expect(
      changeLiquidityPresetBodySchema.safeParse({ ...create, ...ref, action: 'archive' }).success,
    ).toBe(false);
  });
});
