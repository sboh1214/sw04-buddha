import * as z from 'zod';
import { adminAccountActorSchema } from './admin-accounts.js';
import { coinAmountInputSchema, coinAmountSchema } from './api/coin-amount.js';
import { uuidSchema } from './api/uuid.js';
import { approvalReasonSchema } from './approvals.js';
import { MAX_COIN_AMOUNT, ORDER_QTY_MAX } from './constants.js';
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

export const marketLiquidityVersionSchema = marketLiquiditySettingsSchema
  .extend({
    marketId: uuidSchema,
    version: z.number().int().positive(),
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
