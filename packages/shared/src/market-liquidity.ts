import * as z from 'zod';
import { adminAccountActorSchema } from './admin-accounts.js';
import { coinAmountInputSchema, coinAmountSchema } from './api/coin-amount.js';
import { uuidSchema } from './api/uuid.js';
import { approvalReasonSchema } from './approvals.js';
import { INT4_MAX, MAX_COIN_AMOUNT, ORDER_QTY_MAX } from './constants.js';
import { expectedAccountIdSchema } from './expected-account.js';

/** The same double domain as the LMSR curve: both its reciprocal and 100·b are finite. */
export const liquidityCurveBSchema = z
  .number()
  .positive()
  .refine(
    (b) => Number.isFinite(1 / b) && Number.isFinite(100 * b),
    'must have a finite reciprocal and payout product',
  );
const ladderShape = {
  b: liquidityCurveBSchema,
  levels: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  quantity: z.number().int().min(1).max(ORDER_QTY_MAX),
  safetyTicks: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
};
const positiveCoinInput = coinAmountInputSchema.refine(
  (coin) => coin > 0n && coin <= MAX_COIN_AMOUNT,
  'must be positive and no greater than MAX_COIN_AMOUNT',
);

/** Admin-only market terms; no default is inferred for a missing field or an old market. */
export const marketLiquiditySettingsSchema = z
  .object({
    budgetCoin: coinAmountSchema,
    maxLossCoin: coinAmountSchema,
    ...ladderShape,
  })
  .meta({ id: 'MarketLiquiditySettings' });
export type MarketLiquiditySettings = z.infer<typeof marketLiquiditySettingsSchema>;

/** Explicit request input. Coin is parsed as bigint, never through a JSON number. */
export const marketLiquiditySettingsInputSchema = z
  .object({
    budgetCoin: positiveCoinInput,
    maxLossCoin: positiveCoinInput,
    ...ladderShape,
  })
  .strict()
  .refine((settings) => settings.maxLossCoin <= settings.budgetCoin, {
    path: ['maxLossCoin'],
    message: 'must not exceed budgetCoin',
  });
export type MarketLiquiditySettingsInput = z.infer<typeof marketLiquiditySettingsInputSchema>;

/**
 * 공급 상한 (#411, ADR-0235; M15-D19): a marked version's caps on each side's risk-increasing and
 * risk-decreasing bot supply, in contracts. Null when the version has none.
 */
export const marketSupplyCapsSchema = z
  .object({
    increaseQty: z.number().int().min(1).max(ORDER_QTY_MAX),
    decreaseQty: z.number().int().min(1).max(ORDER_QTY_MAX),
  })
  .strict()
  .nullable()
  .meta({
    id: 'MarketSupplyCaps',
    description:
      "공급 상한 (#411, ADR-0235): on a version with the 'M15 운영 규칙' 표시, the most risk-decreasing (`decreaseQty`, ending at neutral) and risk-increasing (`increaseQty` — the bot uses at most `quantity` of it, times the ratio at the reduce stage) contracts the bot keeps on each of YES and NO, every price and pending cancel counted, with no 호가 단계 limit. Copied from the two standard values before opening. A subsequent settings version may explicitly replace the pair (#426). Null — today's quote plan — on an unmarked version, one saved while either standard value was 미정, and every version before migration 0099.",
  });
export type MarketSupplyCaps = z.infer<typeof marketSupplyCapsSchema>;

/** 시험 공급 상한 (#420, ADR-0269). Frozen independently of the directional pair. */
export const marketTrialCapSchema = z.number().int().min(1).max(ORDER_QTY_MAX).nullable().meta({
  description:
    '시험 공급 승인 1회당 위험 증가 방향 누적 체결량과 살아 있는 주문 잔량의 합계 상한(계약). M15 표시가 없거나 상한을 정하지 않은 버전이면 null. 정상 확대 전에는 승인한 상한을 바꿀 수 없다(#426).',
});

/** A preset identifies a version, never an instruction to follow later edits.
 * Coins stay decimal strings inside immutable JSON snapshots too. */
const presetCoin = z
  .string()
  .max(MAX_COIN_AMOUNT.toString().length)
  .regex(/^[1-9]\d*$/)
  .refine((value) => {
    const parsed = positiveCoinInput.safeParse(value);
    return parsed.success;
  });
const presetFields = {
  budgetCoin: presetCoin,
  maxLossCoin: presetCoin,
  ...ladderShape,
  supplyCaps: marketSupplyCapsSchema,
  trialCap: marketTrialCapSchema,
};
const customPresetSettingsSchema = z
  .strictObject(presetFields)
  .refine(
    (v) =>
      v.maxLossCoin.length < v.budgetCoin.length ||
      (v.maxLossCoin.length === v.budgetCoin.length && v.maxLossCoin <= v.budgetCoin),
    { path: ['maxLossCoin'], message: 'must not exceed budgetCoin' },
  )
  .meta({ id: 'CustomLiquidityPresetValues' });

/** The built-in standard can be incomplete. Do not turn an undecided
 * release value into an implicit recommendation. */
export const liquidityPresetValuesSchema = z
  .strictObject({
    budgetCoin: presetCoin.nullable(),
    maxLossCoin: presetCoin.nullable(),
    b: ladderShape.b.nullable(),
    levels: ladderShape.levels.nullable(),
    quantity: ladderShape.quantity.nullable(),
    safetyTicks: ladderShape.safetyTicks.nullable(),
    supplyCaps: marketSupplyCapsSchema,
    trialCap: marketTrialCapSchema,
  })
  .meta({ id: 'LiquidityPresetValues' });
export type LiquidityPresetValues = z.infer<typeof liquidityPresetValuesSchema>;
export const liquidityPresetRefSchema = z
  .strictObject({
    id: uuidSchema,
    version: z.number().int().min(1).max(INT4_MAX),
  })
  .meta({ id: 'LiquidityPresetRef' });
export type LiquidityPresetRef = z.infer<typeof liquidityPresetRefSchema>;
export const liquidityPresetPinSchema = z
  .strictObject({
    ...liquidityPresetRefSchema.shape,
    name: z.string(),
    deviated: z.boolean(),
  })
  .meta({ id: 'LiquidityPresetPin' });
export type LiquidityPresetPin = z.infer<typeof liquidityPresetPinSchema>;
export const liquidityPresetSchema = z
  .strictObject({
    ...liquidityPresetRefSchema.shape,
    name: z.string(),
    standard: z.boolean(),
    archived: z.boolean(),
    settings: liquidityPresetValuesSchema,
    reason: z.string(),
    createdAt: z.iso.datetime().nullable(),
    createdBy: z.string().nullable(),
  })
  .meta({ id: 'LiquidityPreset' });
export type LiquidityPreset = z.infer<typeof liquidityPresetSchema>;
export const liquidityPresetListSchema = z
  .object({ items: z.array(liquidityPresetSchema) })
  .meta({ id: 'LiquidityPresetList' });
const presetWrite = { reason: approvalReasonSchema, expectedAccountId: expectedAccountIdSchema };
export const liquidityPresetNameSchema = z
  .string()
  .normalize('NFC')
  .trim()
  .min(1)
  .max(64)
  .refine(
    // Migration 0125 rejects the same control, format, separator and invisible characters.
    (name) =>
      name !== '표준' &&
      !name.includes('  ') &&
      !/[^\S ]/u.test(name) &&
      !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800\u{1D159}]/u.test(name),
    'must be a single line without invisible characters or the reserved standard name',
  );
export const changeLiquidityPresetBodySchema = z
  .discriminatedUnion('action', [
    z.strictObject({
      ...presetWrite,
      action: z.literal('create'),
      name: liquidityPresetNameSchema,
      settings: customPresetSettingsSchema,
    }),
    z.strictObject({
      ...presetWrite,
      action: z.literal('revise'),
      ...liquidityPresetRefSchema.shape,
      settings: customPresetSettingsSchema,
    }),
    z.strictObject({
      ...presetWrite,
      action: z.literal('archive'),
      ...liquidityPresetRefSchema.shape,
    }),
  ])
  .meta({ id: 'ChangeLiquidityPresetBody' });
export type ChangeLiquidityPresetBody = z.infer<typeof changeLiquidityPresetBodySchema>;

/** M15-D33. A future allocation is a volume setting here. Only a live
 * increase transfers Coin and needs a second approver. */
export function liquidityPresetChangedGroup(
  before: LiquidityPresetValues,
  after: LiquidityPresetValues,
) {
  const sensitivity = before.b !== after.b;
  const volume =
    before.budgetCoin !== after.budgetCoin ||
    before.maxLossCoin !== after.maxLossCoin ||
    before.levels !== after.levels ||
    before.quantity !== after.quantity ||
    before.safetyTicks !== after.safetyTicks ||
    before.trialCap !== after.trialCap ||
    before.supplyCaps?.increaseQty !== after.supplyCaps?.increaseQty ||
    before.supplyCaps?.decreaseQty !== after.supplyCaps?.decreaseQty;
  if (sensitivity) return volume ? 'mixed' : 'sensitivity';
  return volume ? 'volume' : 'unchanged';
}

export const marketLiquidityVersionSchema = marketLiquiditySettingsSchema
  .extend({
    marketId: uuidSchema,
    version: z.number().int().positive(),
    preset: liquidityPresetPinSchema.optional(),
    m15Rules: z.boolean().meta({
      description:
        "'M15 운영 규칙' 표시 (#410, ADR-0232): the version runs M15's per-market and per-quote market maker and realtime rules (`runsM15Rules`). Chosen by an admin with a new version of a draft or a market in review; an OPEN market's control version carries it unchanged. False on every version before migration 0097.",
    }),
    supplyCaps: marketSupplyCapsSchema,
    trialCap: marketTrialCapSchema,
    reason: z.string(),
    createdAt: z.iso.datetime(),
    createdBy: adminAccountActorSchema,
  })
  .meta({ id: 'MarketLiquidityVersion' });
export type MarketLiquidityVersion = z.infer<typeof marketLiquidityVersionSchema>;

export const adminMarketLiquiditySchema = z
  .object({
    current: marketLiquidityVersionSchema.nullable(),
    openedVersion: z.number().int().positive().nullable(),
    history: z.array(marketLiquidityVersionSchema),
  })
  .meta({ id: 'AdminMarketLiquidity' });
export type AdminMarketLiquidity = z.infer<typeof adminMarketLiquiditySchema>;

export const setMarketLiquidityBodySchema = z
  .object({
    settings: marketLiquiditySettingsInputSchema,
    preset: liquidityPresetRefSchema.optional(),
    baseVersion: z.number().int().min(1).max(2_147_483_647).nullable(),
    reason: approvalReasonSchema,
    /**
     * The screen said the save releases the approval (#404, ADR-0226 I-10): required, true, of a
     * save on an approved SCHEDULED market — else refused on `releaseApproval`
     * (RELEASE_REASON_REQUIRED) before anything is written — so a dialog read while the market
     * was in REVIEW never releases an approval given meanwhile. Not read in another status.
     */
    releaseApproval: z.boolean().optional(),
    /**
     * The new version's 'M15 운영 규칙' 표시 (#410, ADR-0232): the admin's choice on screen, which
     * always sends it. Absent, the current version's (unmarked for a first version — today's
     * rules), so a client that does not know it neither adds nor drops it (I-2). A version that
     * changes only this is a new version too.
     */
    m15Rules: z.boolean().optional(),
    expectedAccountId: expectedAccountIdSchema,
  })
  .strict()
  .meta({ id: 'SetMarketLiquidityBody' });
export type SetMarketLiquidityBody = z.infer<typeof setMarketLiquidityBodySchema>;

export const MARKET_LIQUIDITY_REFUSALS = [
  'not_found',
  'forbidden',
  'non_draft',
  'stale',
  'unchanged',
] as const;
export type MarketLiquidityRefusal = (typeof MARKET_LIQUIDITY_REFUSALS)[number];
